/**
 * 人格が使ったツールとスキルを、ツールごとの文で検出する。Bash、SendMessage は検出しない（ほかの仕組みが出す）。
 * den のツールは `turn_on`・`turn_off`・`record_findings`・`import_github_reviews` だけ、den のスキルは `den:nap` だけを検出する。
 * PR を対象にしたレビューのスキル（`code-review`）の呼び出しは、マージの判定のために、リンク先を PR にして検出する。
 * WebFetch・WebSearch は Web の閲覧（`web.ts`）として検出する。
 */

import { homedir } from "node:os";
import { basename, isAbsolute, relative, sep } from "node:path";
import { redact } from "./redact.ts";
import { tilde } from "../config/repos.ts";
import { clipChars, oneLine, type WebVisit, webEvent, webVisit, withoutCredentials } from "./web.ts";

/** 記録したレビューの指摘（`record_findings` の結果から）。`ref` は `#570-a` の形の指し方、`summary` は伏せて 1 行にした要約。 */
export type RecordedFinding = { ref: string; summary: string };

/**
 * 結果を待っている den のツールの使用。`turn_on`・`turn_off` は相手の `id`（入力のまま。なければ null）。
 * `record_findings`・`import_github_reviews` は入力の `repo`・`issue`・`pr` と指摘の数（失敗したときの文に使う。取り込みは呼ぶまで分からないので null）と、
 * 結果が届いて読めたら `done`（結果のリポジトリ・issue・PR と記録した指摘。`round` は記録した回で、取り込むものがなかった取り込みにはない）。
 */
export type DenUse =
  | { tool: "den"; op: "turn_on" | "turn_off"; id: string | null }
  | {
      tool: "den";
      op: FindingsOp;
      repo: string | null;
      issue: number | null;
      pr: number | null;
      count: number | null;
      done?: { repo_full: string; issue: number; round?: number; pr: number | null; findings: RecordedFinding[] };
    };

/** 指摘を回に記録する den のツール。記録した指摘を記録に添える。 */
export type FindingsOp = "record_findings" | "import_github_reviews";

/** 指摘を回に記録する den のツールの使用。 */
export type FindingsUse = Exclude<DenUse, { op: "turn_on" | "turn_off" }>;

/** 指摘を回に記録する den のツールの使用か。 */
export const isFindingsUse = (use: DenUse): use is FindingsUse => use.op === "record_findings" || use.op === "import_github_reviews";

/** den のツールのほかの使用。Web の閲覧か、記録の文（伏せて切ったもの）。 */
export type PlainUse = WebVisit | { tool: "use"; text: string };

/**
 * PR を対象にしたレビューのスキル（`code-review`）の呼び出し。マージの判定が、その PR のレビューとして見る。
 * `repo` は対象の `owner/repo`（番号だけで呼んだら null で、呼んだ人格のリポジトリ）、`pr` は PR の番号。
 * `args` は呼び出しの引数（段階とオプション。1 行にして伏せ、切ったもの）。引数を持つ前に読みかけで残した呼び出しにはない。
 */
export type ReviewUse = { tool: "review"; skill: string; repo: string | null; pr: number; args?: string };

/** 結果を待っているツールの使用。Web の閲覧か、記録の文か、den のツールか、PR のレビュー。結果が届くまでトランスクリプトの読み取り位置と一緒に残す。 */
export type ToolUse = PlainUse | DenUse | ReviewUse;

/** 文に出す語の長さ（字数）の上限。 */
export const MAX_WORD_LENGTH = 100;

/** この仕組みで検出しないツール。 */
const SKIPPED: ReadonlySet<string> = new Set(["Bash", "SendMessage"]);

/** 出すスキルの名前の形。 */
const SKILL_NAME = /^[A-Za-z0-9:._-]{1,100}$/;

/** den のスキルのうち、ほかのスキルと同じく出すもの。 */
const SHOWN_DEN_SKILLS: ReadonlySet<string> = new Set(["den:nap"]);

/** 出さない den のスキル（名前が `den:` で始まるもの。`den:nap` は出す）。 */
const hiddenSkill = (skill: string): boolean => skill.startsWith("den:") && !SHOWN_DEN_SKILLS.has(skill);

/** 記録にする den のツール。 */
const DEN_OPS: ReadonlySet<string> = new Set(["turn_on", "turn_off", "record_findings", "import_github_reviews"]);

/** den の MCP サーバー（`plugin_den_den` など、名前が `den` で終わるもの）。 */
const isDenServer = (server: string): boolean => /(^|_)den$/.test(server);

/** 相手の id の長さ（字数）の上限。 */
const MAX_ID_LENGTH = 200;

type Fields = Readonly<Record<string, unknown>>;

/** 文に出す語。1 行にまとめて幅のない空白などを外し、伏せてから `MAX_WORD_LENGTH` 字で切る。空なら null。 */
export function word(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const text = oneLine(raw);
  return text ? clipChars(redact(text), MAX_WORD_LENGTH) : null;
}

/** MCP のツールの名前（`mcp__<サーバー>__<ツール>`）を、`mcp__` の後の最初の `__` でサーバーとツールに分ける。MCP のツールでなければ null。 */
export function mcpToolOf(name: string): { server: string; tool: string } | null {
  if (!name.startsWith("mcp__")) return null;
  const rest = name.slice("mcp__".length);
  const at = rest.indexOf("__");
  if (at <= 0 || at + 2 >= rest.length) return null;
  return { server: rest.slice(0, at), tool: rest.slice(at + 2) };
}

/**
 * パスは作業ディレクトリからの相対。外のパスは、ホームの下なら `~/` から始め（ホームそのものは `~`）、ほかは書かれたまま。
 * 相対で書かれたパスは書かれたまま。作業ディレクトリが分からないときも、ホームの下なら `~/` から始める。
 */
function pathText(raw: unknown, cwd: string | undefined, home: string | undefined): string | null {
  if (typeof raw !== "string" || !raw.trim()) return null;
  if (cwd && isAbsolute(raw) && isAbsolute(cwd)) {
    const inside = relative(cwd, raw);
    const outside = inside === ".." || inside.startsWith(`..${sep}`) || isAbsolute(inside);
    if (inside && !outside) return word(inside);
  }
  return word(home && isAbsolute(home) ? tilde(raw, home.replace(/\/+$/, "")) : raw);
}

/** ファイル名（パスの最後の名前）。 */
function fileName(raw: unknown): string | null {
  return typeof raw === "string" && raw.trim() ? word(basename(raw.trim())) : null;
}

/** アーティファクトのタイトル。`title`、なければ `file_path` のファイル名、なければ `url`（利用者名とパスワードを外したもの）。 */
function artifactTitle(fields: Fields): string | null {
  const title = word(fields.title) ?? fileName(fields.file_path);
  if (title !== null) return title;
  if (typeof fields.url !== "string" || !fields.url.trim()) return null;
  return word(withoutCredentials(fields.url.trim()) ?? fields.url);
}

/** ファイル名の並び。1 つなら「<名前> 」（後ろに空白）、2 つ以上なら「<1 つ目> ほか <n> 件」。後ろに「を…」を続ける。 */
function filesText(files: string[]): string {
  return files.length === 1 ? `${files[0]} ` : `${files[0]} ほか ${files.length - 1} 件`;
}

/** ツールの名前の文。MCP のツールは「<サーバー> の <ツール>」。 */
function nameText(name: string): string | null {
  const mcp = mcpToolOf(name);
  if (mcp === null) return word(name);
  const server = word(mcp.server);
  const tool = word(mcp.tool);
  return server !== null && tool !== null ? `${server} の ${tool}` : word(name);
}

/** ツールごとの文。出さないものは null。 */
function useText(name: string, fields: Fields, cwd: string | undefined, home: string | undefined): string | null {
  switch (name) {
    case "Skill": {
      const skill = typeof fields.skill === "string" ? fields.skill.trim().replace(/^\//, "") : "";
      if (!SKILL_NAME.test(skill) || hiddenSkill(skill)) return null;
      return `${skill} を使った`;
    }
    case "Agent":
    case "Task": {
      const description = word(fields.description);
      return description !== null ? `サブエージェントに「${description}」を頼んだ` : "サブエージェントを頼んだ";
    }
    case "Artifact": {
      const action = fields.action ?? "publish";
      if (action === "list" || action === "quickstart") return null;
      if (action !== "publish" && action !== "read") return nameText(name);
      if (action === "publish" && fields.asset === true) {
        const paths = Array.isArray(fields.file_paths) ? fields.file_paths : [fields.file_path];
        const files = paths.map(fileName).filter((file) => file !== null);
        if (!files.length) return "アーティファクトに上げた";
        return `アーティファクトに ${filesText(files)}を上げた`;
      }
      const title = artifactTitle(fields);
      const verb = action === "publish" ? "出した" : "読んだ";
      return title !== null ? `アーティファクト ${title} を${verb}` : `アーティファクトを${verb}`;
    }
    case "SendUserFile": {
      const files = Array.isArray(fields.files) ? fields.files.map(fileName).filter((file) => file !== null) : [];
      return files.length ? `${filesText(files)}を送った` : nameText(name);
    }
    case "AskUserQuestion": {
      const first = Array.isArray(fields.questions) ? (fields.questions[0] as { question?: unknown } | undefined) : undefined;
      const question = typeof first === "object" && first !== null ? word(first.question) : null;
      return question !== null ? `「${question}」と聞いた` : nameText(name);
    }
    case "Edit":
    case "NotebookEdit": {
      const path = pathText(fields.file_path ?? fields.notebook_path, cwd, home);
      return path !== null ? `${path} を編集した` : nameText(name);
    }
    case "Write": {
      const path = pathText(fields.file_path, cwd, home);
      return path !== null ? `${path} に書き込んだ` : nameText(name);
    }
    case "Monitor": {
      const description = word(fields.description);
      return description !== null ? `「${description}」を見張った` : nameText(name);
    }
    case "TaskStop":
      return "バックグラウンドタスクを止めた";
    default:
      return nameText(name);
  }
}

/**
 * ツールの呼び出しから、検出するツールの使用。検出しないもの（Bash、SendMessage、den のツールとスキル、文の作れないもの）は null。
 * `cwd` は呼び出しを書いた記録の作業ディレクトリ（パスを相対にする）。`home` はホームディレクトリ（外のパスを `~/` から始める。既定は den を動かす利用者のホーム）。
 */
export function toolUseOf(name: unknown, input: unknown, cwd?: string, home: string = homedir()): PlainUse | null {
  if (typeof name !== "string" || !name || SKIPPED.has(name)) return null;
  const mcp = mcpToolOf(name);
  if (mcp !== null && isDenServer(mcp.server)) return null;
  if (name === "WebFetch" || name === "WebSearch") return webVisit(name, input);
  const fields = (typeof input === "object" && input !== null && !Array.isArray(input) ? input : {}) as Fields;
  const text = useText(name, fields, cwd, home);
  return text === null ? null : { tool: "use", text };
}

/** 1 以上の整数。ほかは null。 */
const positive = (value: unknown): number | null => (typeof value === "number" && Number.isInteger(value) && value >= 1 ? value : null);

/** 空でない文字列（前後の空白を外したもの）。ほかは null。 */
const trimmed = (value: unknown): string | null => (typeof value === "string" && value.trim() ? value.trim() : null);

/**
 * den のツールの呼び出しから、記録にする使用（`turn_on`・`turn_off`・`record_findings`・`import_github_reviews`）。ほかは null。ログフィルターでは外さない（一覧に取得しない）。
 * 相手の id とリポジトリは入力のまま持ち、記録を書くときに den が呼び名と `owner/repo` に直す。
 */
export function denUseOf(name: unknown, input: unknown): DenUse | null {
  if (typeof name !== "string") return null;
  const mcp = mcpToolOf(name);
  if (mcp === null || !isDenServer(mcp.server) || !DEN_OPS.has(mcp.tool)) return null;
  const fields = (typeof input === "object" && input !== null && !Array.isArray(input) ? input : {}) as Fields;
  if (mcp.tool === "turn_on" || mcp.tool === "turn_off") {
    const id = trimmed(fields.id);
    return { tool: "den", op: mcp.tool, id: id === null ? null : [...id].slice(0, MAX_ID_LENGTH).join("") };
  }
  const repo = trimmed(fields.repo);
  const op = mcp.tool === "import_github_reviews" ? "import_github_reviews" : "record_findings";
  return {
    tool: "den",
    op,
    repo: repo === null ? null : [...repo].slice(0, MAX_ID_LENGTH).join(""),
    issue: positive(fields.issue),
    pr: positive(fields.pr),
    count: op === "record_findings" && Array.isArray(fields.findings) ? fields.findings.length : null,
  };
}

/** レビューのスキル。マージの判定が、PR のレビューとして見る。 */
export const REVIEW_SKILL = "code-review";

/** 利用者が打ったレビューのスラッシュコマンドを、Claude Code が記録する形。トランスクリプトの行の安い絞り込みにも使う（JSON でもそのままの字面）。 */
export const REVIEW_COMMAND = `<command-name>/${REVIEW_SKILL}</command-name>`;

/** スキルの引数のうち、次の語を値に取るもの（値の数字を PR の番号と取り違えない）。 */
const REVIEW_VALUE_FLAGS: ReadonlySet<string> = new Set(["--max-findings"]);

/** PR の URL。 */
const PULL_URL = /^https?:\/\/github\.com\/([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)\/pull\/([1-9]\d{0,14})(?:[/?#].*)?$/;

/**
 * `Skill` の呼び出しから、PR を対象にしたレビューのスキル（`code-review`）の呼び出し。ログフィルターでは外さない（マージの判定が見る）。
 * 対象は引数（`args`）の最初の PR の番号（`123`・`#123`）か PR の URL。対象が PR と読めない呼び出し（今の差分、ブランチ、パス）は null で、ほかのスキルと同じく扱う。
 */
export function reviewUseOf(name: unknown, input: unknown): ReviewUse | null {
  if (name !== "Skill" || typeof input !== "object" || input === null) return null;
  const { skill: raw, args } = input as { skill?: unknown; args?: unknown };
  const skill = typeof raw === "string" ? raw.trim().replace(/^\//, "") : "";
  return skill === REVIEW_SKILL && typeof args === "string" ? reviewTarget(args) : null;
}

/**
 * 利用者がセッションで打ったスラッシュコマンド（Claude Code が記録する `<command-name>/code-review</command-name>` と `<command-args>…</command-args>`）から、
 * PR を対象にしたレビューのスキルの呼び出し。対象の決め方は `reviewUseOf` と同じ。ほかの入力は null。
 */
export function reviewCommandOf(text: string): ReviewUse | null {
  if (!text.includes(REVIEW_COMMAND)) return null;
  const args = /<command-args>([\s\S]*?)<\/command-args>/.exec(text);
  return args ? reviewTarget(args[1]!) : null;
}

/** 回に残すスキルの引数の長さ（字数）の上限。 */
const MAX_ARGS_LENGTH = 200;

/** レビューのスキルの引数から、対象の PR。引数は 1 行にして伏せ、切って持つ。 */
function reviewTarget(args: string): ReviewUse | null {
  const words = args.trim().split(/\s+/);
  const kept = clipChars(redact(oneLine(args)), MAX_ARGS_LENGTH);
  for (const [index, text] of words.entries()) {
    if (index > 0 && REVIEW_VALUE_FLAGS.has(words[index - 1]!)) continue;
    const url = PULL_URL.exec(text);
    if (url) return { tool: "review", skill: REVIEW_SKILL, repo: url[1]!, pr: Number(url[2]), args: kept };
    const number = /^#?([1-9]\d{0,14})$/.exec(text);
    if (number) return { tool: "review", skill: REVIEW_SKILL, repo: null, pr: Number(number[1]), args: kept };
  }
  return null;
}

/** PR のレビューの記録の文の頭。後ろに引数（「（high 85）」）と失敗の印が続く。 */
const REVIEW_TEXT = `${REVIEW_SKILL} を使った`;

/**
 * PR のレビューの記録。ほかのスキルと同じ文の後ろに引数（段階とオプション）を括弧で添え、リンク先を PR にする。`own` は呼んだ人格のリポジトリ（`owner/repo`）。
 * 引数は、その人格がその後に記録したスキルの回の引数になる（`reviewArgsOf` で読み戻す）。
 */
export function reviewEvent(use: ReviewUse, failed: boolean, own: string): { kind: "tool"; text: string; tags: string[]; url: string } {
  const args = use.args ? `（${use.args}）` : "";
  return { kind: "tool", text: `${REVIEW_TEXT}${args}${failed ? "（失敗）" : ""}`, tags: ["tool"], url: `https://github.com/${use.repo ?? own}/pull/${use.pr}` };
}

/**
 * 記録の文が成功した PR のレビューの記録（`reviewEvent` の `failed` が false のもの）の文なら、その引数（引数を残す前の記録は空文字列）。ほかの文は null。
 * 失敗した記録は文の印では見分けない（引数そのものが「失敗」のこともある）。呼ぶ側が記録の `failed` で外す。
 */
export function reviewArgsOf(text: string): string | null {
  if (text === REVIEW_TEXT) return "";
  if (!text.startsWith(`${REVIEW_TEXT}（`) || !text.endsWith("）")) return null;
  return text.slice(REVIEW_TEXT.length + 1, -1);
}

/** `owner/repo` の形。 */
const REPO_FULL = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;

/** 指し方（`#570-a`）の形。 */
const FINDING_REF = /^#\d+-[a-z]+$/;

/** 記録した指摘の要約に残す長さ（字数）の上限（`record_findings` の要約の上限と同じ）。 */
const MAX_SUMMARY_LENGTH = 300;

/**
 * den のツールの結果が届いた。`record_findings`・`import_github_reviews` は結果（`{repo_full, issue, round, pr, findings}` の JSON）を読み、記録した指摘を `done` に持つ。
 * 失敗したもの、読めない結果は、呼び出しのときの使用のまま。
 */
export function finishDenUse(use: DenUse, result: string, failed: boolean): DenUse {
  if (!isFindingsUse(use) || failed) return use;
  let body: unknown;
  try {
    body = JSON.parse(result);
  } catch {
    return use;
  }
  if (typeof body !== "object" || body === null) return use;
  const { repo_full: repoFull, issue, round, pr, findings } = body as Record<string, unknown>;
  const number = positive(issue);
  if (typeof repoFull !== "string" || !REPO_FULL.test(repoFull) || number === null || !Array.isArray(findings)) return use;
  const prNumber = positive(pr);
  if (pr !== null && prNumber === null) return use;
  const rows: RecordedFinding[] = [];
  for (const finding of findings) {
    const { ref, summary } = (typeof finding === "object" && finding !== null ? finding : {}) as Record<string, unknown>;
    if (typeof ref !== "string" || !FINDING_REF.test(ref)) return use;
    const text = typeof summary === "string" ? oneLine(summary) : "";
    rows.push({ ref, summary: clipChars(redact(text), MAX_SUMMARY_LENGTH) });
  }
  const roundNumber = positive(round);
  return { ...use, done: { repo_full: repoFull, issue: number, ...(roundNumber !== null ? { round: roundNumber } : {}), pr: prNumber, findings: rows } };
}

/** den のツールの記録。`findings` は記録した指摘（指摘のある `record_findings`・`import_github_reviews` だけ）。 */
export type DenEvent = { kind: "tool"; text: string; tags: string[]; url: string | null; findings?: RecordedFinding[] };

/**
 * den のツールの使用の記録。失敗したものは文の後ろに「（失敗）」を付ける。
 * `nameOf` は人格の id（メインは `owner/repo` も）からコンソールと同じ呼び名（絵文字と名前）、`repoOf` は入力のリポジトリから `owner/repo`。分からなければ null。
 */
export function denEvent(use: DenUse, failed: boolean, nameOf: (id: string) => string | null, repoOf: (repo: string) => string | null): DenEvent {
  const mark = failed ? "（失敗）" : "";
  if (!isFindingsUse(use)) {
    const name = use.id === null ? null : (nameOf(use.id) ?? word(use.id));
    const verb = use.op === "turn_on" ? "起こした" : "オフにした";
    return { kind: "tool", text: `${name ?? "人格"} を${verb}${mark}`, tags: ["tool"], url: null };
  }
  const done = use.done;
  const repo = done ? done.repo_full : use.repo === null ? null : repoOf(use.repo);
  const issue = done ? done.issue : use.issue;
  const pr = done ? done.pr : use.pr;
  const count = done ? done.findings.length : use.count;
  const subject = pr !== null ? `PR #${pr} の` : issue !== null ? `#${issue} の` : "";
  const what =
    use.op === "import_github_reviews"
      ? !done
        ? "GitHub のレビューを取り込んだ"
        : done.round === undefined
          ? "GitHub のレビューに新しいものはなかった"
          : count === 0
            ? "GitHub のレビューを取り込んだ（指摘なし）"
            : `GitHub のレビューから指摘を ${count} 件取り込んだ`
      : count === null
        ? "指摘を記録した"
        : count === 0
          ? "指摘なしを記録した"
          : `指摘を ${count} 件記録した`;
  const url = repo === null ? null : pr !== null ? `https://github.com/${repo}/pull/${pr}` : issue !== null ? `https://github.com/${repo}/issues/${issue}` : null;
  return {
    kind: "tool",
    // 英字で始まる文（GitHub の…）は、主語の「の」との間を空ける
    text: `${subject}${subject !== "" && /^[A-Za-z]/.test(what) ? " " : ""}${what}${mark}`,
    tags: ["tool"],
    url,
    ...(done && done.findings.length > 0 ? { findings: done.findings } : {}),
  };
}

/** 一覧に取得するツールとスキルの種類。Claude Code のツール（`tool`）、MCP のツール（`mcp`）、スキル（`skill`）。 */
export type ToolNameKind = "tool" | "mcp" | "skill";

/** 一覧に取得する名前。MCP のツールは `name` にツールの名前、`server` に MCP サーバーの名前を持つ。ほかは `server` が null。 */
export type ToolName = { name: string; kind: ToolNameKind; server: string | null };

/** 一覧に取得するツールの名前の形。 */
const TOOL_NAME = /^[A-Za-z0-9_.:-]{1,200}$/;

/**
 * ツールの呼び出しから、一覧に取得する名前。ツールとスキルの記録で扱う名前（Bash、SendMessage、den のツールとスキルを除く）を、文を作れるかによらずに取得する。
 * `Skill` はスキルの名前を取得する。形に合わない名前は null。
 */
export function toolNameOf(name: unknown, input: unknown): ToolName | null {
  if (typeof name !== "string" || SKIPPED.has(name) || !TOOL_NAME.test(name)) return null;
  if (name === "Skill") {
    const raw = typeof input === "object" && input !== null ? (input as { skill?: unknown }).skill : undefined;
    const skill = typeof raw === "string" ? raw.trim().replace(/^\//, "") : "";
    return SKILL_NAME.test(skill) && !hiddenSkill(skill) ? { name: skill, kind: "skill", server: null } : null;
  }
  const mcp = mcpToolOf(name);
  if (mcp === null) return name.startsWith("mcp__") ? null : { name, kind: "tool", server: null };
  if (isDenServer(mcp.server)) return null;
  return { name: mcp.tool, kind: "mcp", server: mcp.server };
}

/** 一覧になかった名前の、全体の記録の文。名前は文に出す語（`word`）にする。 */
export function foundText(found: ToolName): string {
  const name = word(found.name) ?? "";
  if (found.kind === "skill") return `新しいスキル ${name} が見つかった`;
  return `新しいツール ${found.server !== null ? `${word(found.server) ?? ""} の ${name}` : name} が見つかった`;
}

/** ツールの使用の記録。失敗したものは文の後ろに「（失敗）」を付ける。 */
export function useEvent(use: PlainUse, failed: boolean): { kind: "web" | "tool"; text: string; tags: string[]; url: string | null } {
  const mark = failed ? "（失敗）" : "";
  if (use.tool !== "use") {
    const event = webEvent(use);
    return { kind: "web", ...event, text: `${event.text}${mark}` };
  }
  return { kind: "tool", text: `${use.text}${mark}`, tags: ["tool"], url: null };
}
