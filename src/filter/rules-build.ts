/**
 * `den filter build`。コマンドフィルターの例の一覧から、den が読むルールのファイル（TOML）を AI（Sonnet の `claude -p`）に作らせる。
 * プロンプトは `rules/convert.md`（作らせる）と `rules/judge.md`（項目ごとに比べさせる）。
 *
 * 作り直すのは、前の build から例が変わった :id のルール（足した・変えた）と、その例に出るコマンドの文法、例の関わる所が変わった剥がし方と `[context]` だけ（差分）。
 * `--all` と、今のバージョンがないときは全体を作らせる。例が変わったかは、例のハッシュ（`source`）で見る。
 * 1 回ごとに、作り直す項目・例の一覧（差分なら関わる所）・例に出るコマンドの `--help` の出力・今のバージョン（差分なら関わる項目）を渡して作らせる。TOML として読めなければ、パーサのエラーを添えて直させる（2 回まで）。
 * 項目（ルールは id ごと、文法はコマンドごと、剥がし方は名前ごと）ごとに今のバージョンと新しいバージョンを比べさせ、新しい方がよいときだけ入れ替える。今のバージョンにない項目はそのまま採る。
 * 最後に、例の一覧にないルールと、どこからも使われない文法を落とし、ハッシュを書く。
 */

import convertGuide from "../../rules/convert.md" with { type: "text" };
import judgeGuide from "../../rules/judge.md" with { type: "text" };
import { type ExecResult, type PrintExec, spawnPrint } from "../claude/claude.ts";
import { basename, readCommands } from "../transcript/github.ts";
import { CHECKS, strings } from "./rule-checks.ts";
import { checkExamples, EXTENSION_HEADING, type ExampleEntry, type ExampleFailure, type ExampleList, HEADING, parseExamples } from "./rules-md.ts";
import { BUNDLED_RULES, commandPaths, isRecord, loadRules, type OffList, type ParsedFile, readRuleFile, type RuleContext, type RuleSet, UNWRAP_KEYS, type Unwrap, unwrapWords } from "./rules.ts";

/** `claude -p` に渡す引数。ツールなし・設定なし・フックなしで、Sonnet に TOML の文だけを出させる。 */
export const BUILD_ARGS = [
  "--model",
  "sonnet",
  "--tools",
  "",
  "--setting-sources",
  "",
  "--strict-mcp-config",
  "--no-session-persistence",
  "--settings",
  JSON.stringify({ disableAllHooks: true }),
  "--output-format",
  "text",
];

/** 作らせる 1 回と、比べさせる 1 回の時間の上限。 */
const CONVERT_TIMEOUT = 20 * 60_000;
const JUDGE_TIMEOUT = 10 * 60_000;
/** 読めないバージョンを直させる回数。 */
const REPAIRS = 2;
/** 1 回に比べさせる項目の数。 */
const JUDGE_BATCH = 25;
/** `--help` の出力を渡す長さの上限（1 つのコマンドごと、字の数）。 */
const HELP_CHARS = 20_000;

/** `<コマンド> --help` を走らせる。走らせられなければ投げる。 */
export type HelpRun = (args: string[]) => Promise<ExecResult>;

export type BuildOptions = {
  /** 例の一覧。 */
  examples: string;
  /** 今のバージョン（なければ null）。 */
  current: string | null;
  /** 利用者のルールを作るか（確かめるときに付いてくるルールと合わせて読む）。 */
  user: boolean;
  /** OFF にした標準フィルターの一覧（`command.switch`）。利用者のルールを確かめるとき、その標準フィルターを除く。 */
  off?: OffList | null;
  rounds: number;
  /** 全体を作り直すか（`--all`）。 */
  all?: boolean;
  print?: PrintExec;
  help?: HelpRun;
  /** 進み具合を 1 行ずつ出す。 */
  log?: (line: string) => void;
};

/** 項目ごとの判定。`choice` は残した方。`reason` は比べる係の理由（比べなかったものは、その訳）。 */
export type Judgment = { round: number; item: string; choice: "old" | "new"; reason: string };

export type BuildResult = { toml: string | null; judgments: Judgment[]; skipped: number[] };

/** 例のハッシュ。ルールは :id ごと、`context` は例の一覧の頭、`unwraps` は剥がし方ごと。 */
export type Sources = { rules: Map<string, string>; context: string; unwraps: Map<string, string> };

/**
 * 差分で作り直す項目。`rules` は :id と訳（足した・変えた・ほかのルールの例で見出しにない文を出す）、`grammars` は作り直す文法の名前（例に出るコマンドの段、ルールの判定が読む文法、`same` の先）、
 * `listed` はプロンプトに挙げる文法（今のバージョンにあるもの）、`ids` は例の一覧から渡す :id、`related` は今のバージョンから渡す項目の名前、`sources` は例のハッシュ。
 */
export type Plan = {
  rules: Map<string, "added" | "changed" | "extra">;
  grammars: Set<string>;
  listed: string[];
  /** 今のバージョンに文法のないラッパー（作り直すときに、その名前の文法を足させる）。 */
  wrapperGrammars: string[];
  unwraps: Set<string>;
  context: boolean;
  ids: Set<string>;
  related: Set<string>;
  sources: Sources;
};

/** 例の一覧からルールのファイルを作る。作れたバージョンがなければ `toml` は null。 */
export async function buildRules(options: BuildOptions): Promise<BuildResult> {
  const print = options.print ?? spawnPrint();
  const log = options.log ?? (() => undefined);
  // OFF の一覧は利用者のルールを作るときだけ（付いてくるルールは、すべての標準フィルターで確かめる）
  const off = options.user ? (options.off ?? null) : null;
  const list = parseExamples(options.examples);
  // ラッパーは AI に作らせず、例の一覧の「## ラッパー」から書く（今のバージョンにも、作らせたバージョンにも）
  const wrappers = list.wrappers.map((wrapper) => wrapper.name);
  let current = options.current === null ? null : withWrappers(options.current, wrappers);
  const judgments: Judgment[] = [];
  const skipped: number[] = [];
  /** 新しいバージョンを見た項目（採ったもの、比べて今のバージョンを残したもの、新旧が同じもの）。`context` は頭（`[context]`）。 */
  const seen = new Set<string>();
  let plan: Plan | null = null;
  if (current !== null && !options.all) {
    const file = parseError(current) === null ? readRuleFile(current) : null;
    const set = file ? ruleSetOf(current, options.user, off) : null;
    if (file === null || set === null) log("今のバージョンを読めないので、全体を作り直します");
    else plan = planOf(options.examples, list, splitItems(current), file, set, options.user ? (set.userContext ?? set.context) : set.context);
  }
  let rounds = 0;
  if (plan !== null && isEmpty(plan)) log("例の変わったフィルターのルールはありません");
  else {
    if (plan !== null) log(`作り直す項目: ${planSummary(plan)}`);
    const examples = plan === null ? options.examples : excerptOf(options.examples, plan.ids);
    const helps = await collectHelp(examples, options.help ?? runHelp, wrappers);
    log(`--help の出力 ${helps.length} 件`);
    const partial = plan !== null;
    for (let round = 1; round <= options.rounds; round += 1) {
      rounds = round;
      const prompt = plan === null ? convertPrompt(examples, helps, current) : partialPrompt(plan, examples, helps, relatedText(current!, plan));
      const generated = await generate(prompt, print, log, partial);
      const made = generated === null ? null : withWrappers(generated, wrappers);
      if (made === null) {
        log(`回 ${round}: TOML として読めないので飛ばしました`);
        skipped.push(round);
        continue;
      }
      if (current === null) {
        for (const name of splitItems(made).order) {
          judgments.push({ round, item: name, choice: "new", reason: "今のバージョンがないので採った" });
          seen.add(name);
        }
        seen.add("context");
        current = made;
        log(`回 ${round}: 最初のバージョンを作りました`);
        continue;
      }
      const merged = await ratchet(current, made, examples, helps, print, round, plan, list, options.user, off);
      judgments.push(...merged.judgments);
      for (const name of merged.seen) seen.add(name);
      current = merged.toml;
      log(`回 ${round}: 変わった項目 ${merged.changed}、入れ替えた項目 ${merged.replaced}`);
    }
  }
  if (current === null) return { toml: null, judgments, skipped };
  const finished = finish(current, options.examples, list, options.user, off, seen, judgments, rounds, plan?.sources ?? null);
  // 仕上げで読めなくなった（ルールの問題が増えた）バージョンは書き出さない
  const before = problemCount(current, options.user, off);
  const after = problemCount(finished, options.user, off);
  if (after === null || (before !== null && after > before)) {
    log("仕上げたバージョンがフィルターのルールとして読めないので、書き出しません");
    return { toml: null, judgments, skipped };
  }
  return { toml: finished, judgments, skipped };
}

/** ルールのファイルの問題の数（利用者のルールは利用者の分）。読めなければ null。 */
function problemCount(toml: string, user: boolean, off: OffList | null): number | null {
  if (parseError(toml) !== null) return null;
  const set = ruleSetOf(toml, user, off);
  if (set === null || (user && !set.userLoaded)) return null;
  return set.problems.filter((problem) => problem.origin === (user ? "user" : "bundled")).length;
}

/** すべての例を確かめ、外れた例の鍵（`<id>:<行>`）と :id。読めなければ null。 */
function failuresOf(toml: string, list: ExampleList, user: boolean, off: OffList | null): { keys: Set<string>; ids: Set<string> } | null {
  if (parseError(toml) !== null) return null;
  const set = ruleSetOf(toml, user, off);
  if (set === null || (user && !set.userLoaded)) return null;
  return failureSummary(checkExamples(list, set, user ? (set.userContext ?? set.context) : set.context).failures);
}

/** 外れた例の鍵と :id。:id は、見出しの :id と、見出しにない文を出したほかのルールの :id（ラッパーの例は :id に入れない）。 */
function failureSummary(failures: readonly ExampleFailure[]): { keys: Set<string>; ids: Set<string> } {
  return {
    keys: new Set(failures.map((failure) => `${failure.id}:${failure.line}`)),
    ids: new Set(failures.flatMap((failure) => (failure.wrapper ? [] : [failure.id, ...(failure.extra ?? [])]))),
  };
}

/** プロンプトのファイルの「プロンプト」の節（`## プロンプト` から終わりまで）。作らせるプロンプトは、全体と差分の節のうち、その時の方だけ。 */
function requestOf(guide: string, partial?: boolean): string {
  const at = guide.indexOf("\n## プロンプト\n");
  let text = (at < 0 ? guide : guide.slice(at + 1)).trim();
  if (partial === undefined) return text;
  const other = text.indexOf(`\n### ${partial ? "全体を作るとき" : "差分で作るとき"}\n`);
  if (other >= 0) {
    const end = text.indexOf("\n### ", other + 1);
    text = `${text.slice(0, other)}${end < 0 ? "" : text.slice(end)}`.trim();
  }
  return text;
}

type Help = { command: string; text: string };

function helpSection(helps: readonly Help[]): string {
  if (!helps.length) return "（なし）";
  return helps.map((help) => `### ${help.command}\n\n\`\`\`\n${help.text}\n\`\`\``).join("\n\n");
}

function convertPrompt(examples: string, helps: readonly Help[], current: string | null): string {
  const parts = [requestOf(convertGuide, false), "## フィルター定義", examples.trim(), "## 例に出るコマンドの --help の出力", helpSection(helps)];
  if (current !== null) parts.push("## 今のバージョン", `\`\`\`toml\n${current.trim()}\n\`\`\``);
  return parts.join("\n\n");
}

/** 差分で作らせるプロンプト。作り直す項目、例の一覧の関わる所、`--help` の出力、今のバージョンの関わる項目を渡す。 */
function partialPrompt(plan: Plan, examples: string, helps: readonly Help[], related: string): string {
  return [
    requestOf(convertGuide, true),
    "## 作り直す項目",
    planList(plan),
    "## フィルター定義（作り直す項目に関わる所）",
    examples.trim(),
    "## 例に出るコマンドの --help の出力",
    helpSection(helps),
    "## 今のバージョン（作り直す項目と、それに関わる項目）",
    `\`\`\`toml\n${related.trim()}\n\`\`\``,
  ].join("\n\n");
}

function planList(plan: Plan): string {
  const why = { added: "新しいフィルターのルール", changed: "例が変わった", extra: "ほかのフィルターのルールの例で、見出しにないテキストを記録する" };
  const lines = [...plan.rules].map(([id, how]) => `- rule ${id}（${why[how]}）`);
  for (const name of plan.unwraps) lines.push(`- unwrap ${name}`);
  if (plan.context) lines.push("- [context]");
  if (plan.listed.length) lines.push(`- 例に出るコマンドの文法: ${plan.listed.join("、")}`);
  if (plan.wrapperGrammars.length) lines.push(`- ラッパーの文法（今のバージョンにないので足す）: ${plan.wrapperGrammars.join("、")}`);
  return lines.join("\n");
}

function planSummary(plan: Plan): string {
  const parts = [...plan.rules.keys()].map((id) => `:${id}`);
  for (const name of plan.unwraps) parts.push(`unwrap ${name}`);
  if (plan.context) parts.push("[context]");
  parts.push(`文法 ${plan.listed.length} 件`);
  return parts.join("、");
}

function repairPrompt(toml: string, error: string, partial: boolean): string {
  return [requestOf(convertGuide, partial), "## パースできなかったバージョン", `パーサのエラー: ${error}`, `\`\`\`toml\n${toml.trim()}\n\`\`\``, "TOML としてパースできるように修正したものを出力してください。"].join("\n\n");
}

/** 返事から TOML の文を取り出す（囲みを付けて返したときは、囲みの中）。 */
export function tomlOf(reply: string): string {
  const text = reply.trim();
  // 前置きや後書きが付いても、最初の ```toml（なければ最初の ```）の囲みの中を読む。囲みがなければ全体を読む
  const fenced = /^```toml[ \t]*\n([\s\S]*?)\n```[ \t]*$/m.exec(text) ?? /^```[\w-]*[ \t]*\n([\s\S]*?)\n```[ \t]*$/m.exec(text);
  return `${(fenced ? fenced[1]! : text).trim()}\n`;
}

/** TOML として読めなければ、パーサのエラー。 */
function parseError(toml: string): string | null {
  try {
    Bun.TOML.parse(toml);
    return null;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

/** 作らせ、読めなければ直させる。直させても読めなければ null。 */
async function generate(prompt: string, print: PrintExec, log: (line: string) => void, partial: boolean): Promise<string | null> {
  const first = await print(BUILD_ARGS, prompt, { timeout: CONVERT_TIMEOUT });
  if (first.code !== 0) {
    log(`claude -p に失敗しました（${first.code}）: ${first.stderr.trim().slice(0, 300)}`);
    return null;
  }
  let toml = tomlOf(first.stdout);
  for (let attempt = 0; ; attempt += 1) {
    const error = parseError(toml);
    if (error === null) return toml;
    if (attempt >= REPAIRS) return null;
    log(`TOML としてパースできないので修正させます（${error}）`);
    const fixed = await print(BUILD_ARGS, repairPrompt(toml, error, partial), { timeout: CONVERT_TIMEOUT });
    if (fixed.code !== 0) return null;
    toml = tomlOf(fixed.stdout);
  }
}

/** ルールのファイルを読む（利用者の分は付いてくる分と合わせる）。付いてくる分として読めなければ null。 */
function ruleSetOf(toml: string, user: boolean, off: OffList | null = null): RuleSet | null {
  try {
    return user ? loadRules(BUNDLED_RULES, { source: toml, path: "filter.toml" }, off) : loadRules(toml, null);
  } catch {
    return null;
  }
}

// 項目

/**
 * ルールのファイルを項目に分けたもの。`header` は項目でない部分（`version`・`source`・`[context]`）。`order` は項目の名前の並び。
 * `value` は比べるための内容（`source` を除く）、`source` は項目に書いた例のハッシュ（なければ null）。
 */
export type Items = { header: string; items: Map<string, { text: string; value: string; source: string | null }>; order: string[] };

/** 鍵の引用符を外す（`"gh pr"` → `gh pr`）。 */
function unquote(key: string): string {
  const trimmed = key.trim();
  if (trimmed.startsWith('"') && trimmed.endsWith('"')) {
    try {
      return JSON.parse(trimmed) as string;
    } catch {
      return trimmed.slice(1, -1);
    }
  }
  return trimmed;
}

/** 並びを揃えた JSON（比べるため）。 */
function stable(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stable).join(",")}]`;
  if (typeof value === "object" && value !== null) {
    return `{${Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${stable((value as Record<string, unknown>)[key])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value);
}

/** 表から `source` を外したものと、`source` の値。 */
function withoutSource(table: Record<string, unknown>): [Record<string, unknown>, string | null] {
  const { source, ...rest } = table;
  return [rest, typeof source === "string" ? source : null];
}

/** ルールのファイルを項目に分ける。ルールは `rule <id>`、文法は `grammar <コマンド>`、剥がし方は `unwrap <名前>`。 */
export function splitItems(toml: string): Items {
  const chunks: Array<{ name: string | null; lines: string[] }> = [{ name: null, lines: [] }];
  const header: string[] = [];
  let rules = 0;
  for (const line of toml.split("\n")) {
    const table = /^\s*\[(grammar|unwrap)\.(.+?)\]\s*(?:#.*)?$/.exec(line);
    if (/^\s*\[\[rule\]\]\s*(?:#.*)?$/.test(line)) {
      chunks.push({ name: `rule ?${(rules += 1)}`, lines: [line] });
      continue;
    }
    if (table) {
      chunks.push({ name: `${table[1]} ${unquote(table[2]!)}`, lines: [line] });
      continue;
    }
    if (TABLE_HEADER.test(line) && !/^\s*\[\[?rule[.\]]/.test(line)) {
      // ほかの表（`[context]` など）は項目でない部分
      chunks.push({ name: null, lines: [line] });
      continue;
    }
    chunks.at(-1)!.lines.push(line);
  }
  const items = new Map<string, { text: string; value: string; source: string | null }>();
  const order: string[] = [];
  for (const chunk of chunks) {
    const text = chunk.lines.join("\n").trim();
    if (chunk.name === null) {
      if (text) header.push(text);
      continue;
    }
    let name = chunk.name;
    let value = text;
    let source: string | null = null;
    try {
      const parsed = Bun.TOML.parse(text) as Record<string, unknown>;
      if (name.startsWith("rule ")) {
        const rule = (parsed.rule as Array<Record<string, unknown>> | undefined)?.[0];
        if (typeof rule?.id === "string") name = `rule ${rule.id.replace(/^:/, "")}`;
        const [rest, found] = rule ? withoutSource(rule) : [parsed, null];
        value = stable(rest);
        source = found;
      } else if (name.startsWith("unwrap ") && isRecord(parsed.unwrap)) {
        const [key, table] = Object.entries(parsed.unwrap)[0] ?? [];
        const [rest, found] = isRecord(table) ? withoutSource(table) : [{}, null];
        value = stable({ unwrap: key === undefined ? {} : { [key]: rest } });
        source = found;
      } else value = stable(parsed);
    } catch {
      // 読めない項目は字のまま比べる
    }
    if (items.has(name)) continue;
    items.set(name, { text, value, source });
    order.push(name);
  }
  return { header: header.join("\n\n"), items, order };
}

/** 項目の種類の並び（剥がし方、文法、ルール）。 */
const KINDS = ["unwrap", "grammar", "rule"];

/** 項目を種類ごとに並べ（種類の中は渡した順）、1 つのファイルにする。 */
function joinItems(header: string, names: readonly string[], text: (name: string) => string): string {
  const rank = (name: string) => {
    const at = KINDS.indexOf(name.slice(0, name.indexOf(" ")));
    return at < 0 ? KINDS.length : at;
  };
  const sorted = names.map((name, at) => ({ name, at })).sort((a, b) => rank(a.name) - rank(b.name) || a.at - b.at);
  return `${[header, ...sorted.map((item) => text(item.name))].filter(Boolean).join("\n\n")}\n`;
}

function judgePrompt(examples: string, helps: readonly Help[], pairs: ReadonlyArray<{ name: string; old: string; next: string }>, partial: boolean): string {
  const items = pairs.map((pair) => `### ${pair.name}\n\n#### old\n\n\`\`\`toml\n${pair.old}\n\`\`\`\n\n#### new\n\n\`\`\`toml\n${pair.next}\n\`\`\``);
  return [
    requestOf(judgeGuide),
    "## フィルターのルールのファイルのフォーマット（rules/convert.md のプロンプト）",
    requestOf(convertGuide, partial),
    "## フィルター定義",
    examples.trim(),
    "## 例に出るコマンドの --help の出力",
    helpSection(helps),
    "## 比べる項目",
    ...items,
  ].join("\n\n");
}

/** 比べる係の返事（1 行 1 項目の JSON）。 */
function verdicts(reply: string): Map<string, { choice: "old" | "new"; reason: string }> {
  const found = new Map<string, { choice: "old" | "new"; reason: string }>();
  for (const line of reply.split("\n")) {
    const text = line.trim();
    if (!text.startsWith("{")) continue;
    try {
      const parsed = JSON.parse(text) as { item?: unknown; choice?: unknown; reason?: unknown };
      if (typeof parsed.item !== "string" || (parsed.choice !== "old" && parsed.choice !== "new")) continue;
      found.set(parsed.item.trim(), { choice: parsed.choice, reason: typeof parsed.reason === "string" ? parsed.reason : "" });
    } catch {
      // JSON でない行
    }
  }
  return found;
}

/** 新しいバージョンの項目のうち、採ってよいもの。差分なら、作り直すルール、作り直す文法と剥がし方、今のバージョンにない文法と剥がし方。 */
function accepts(plan: Plan | null, name: string, old: Items): boolean {
  if (plan === null) return true;
  const kind = name.slice(0, name.indexOf(" "));
  const key = name.slice(kind.length + 1);
  if (kind === "rule") return plan.rules.has(key);
  if (!old.items.has(name)) return true;
  if (kind === "grammar") return plan.grammars.has(key);
  return kind === "unwrap" && plan.unwraps.has(key);
}

/** 頭の `[context]` に `own` と `repos` の両方があるか。 */
function fullContext(header: string): boolean {
  try {
    const context = (Bun.TOML.parse(header) as Record<string, unknown>).context;
    return isRecord(context) && typeof context.own === "string" && Array.isArray(context.repos);
  } catch {
    return false;
  }
}

/**
 * 今のバージョンと新しいバージョンを項目ごとに比べ、新しい方がよいときだけ入れ替える。今のバージョンにない項目は新しいバージョンを採り、新しいバージョンにない項目は今のバージョンを残す。
 * 差分なら、新しいバージョンのうち作り直す項目（と今のバージョンにない文法・剥がし方）だけを見る。頭は、全体か `[context]` を作り直すときに、新しいバージョンの `[context]` に `own` と `repos` があれば採る。
 * 変わった項目は `JUDGE_BATCH` ずつまとめて比べさせる。返事のない項目は今のバージョンを残す。
 * 組み合わせたバージョンで例の一覧のすべての例を確かめ、今のバージョンで合っていた例を外す文法の変更は採らない（今のバージョンに戻す）。
 * `seen` は、新しいバージョンを見た項目（採ったもの、比べて今のバージョンを残したもの、新旧が同じもの。比べられなかったものは入らない）。
 */
async function ratchet(
  current: string,
  made: string,
  examples: string,
  helps: readonly Help[],
  print: PrintExec,
  round: number,
  plan: Plan | null,
  list: ExampleList,
  user: boolean,
  off: OffList | null,
): Promise<{ toml: string; judgments: Judgment[]; changed: number; replaced: number; seen: Set<string> }> {
  const old = splitItems(current);
  const next = splitItems(made);
  const judgments: Judgment[] = [];
  const chosen = new Map<string, string>();
  const changed: Array<{ name: string; old: string; next: string }> = [];
  const seen = new Set<string>();
  const accepted = next.order.filter((name) => accepts(plan, name, old));
  for (const name of accepted) {
    const fresh = next.items.get(name)!;
    const before = old.items.get(name);
    if (!before) {
      chosen.set(name, fresh.text);
      seen.add(name);
      judgments.push({ round, item: name, choice: "new", reason: "今のバージョンにないので採った" });
    } else if (before.value === fresh.value) seen.add(name);
    else changed.push({ name, old: before.text, next: fresh.text });
  }
  let replaced = 0;
  for (let at = 0; at < changed.length; at += JUDGE_BATCH) {
    const batch = changed.slice(at, at + JUDGE_BATCH);
    const reply = await print(BUILD_ARGS, judgePrompt(examples, helps, batch, plan !== null), { timeout: JUDGE_TIMEOUT });
    const found = reply.code === 0 ? verdicts(reply.stdout) : new Map();
    for (const pair of batch) {
      const verdict = found.get(pair.name);
      const choice = verdict?.choice ?? "old";
      if (verdict) seen.add(pair.name);
      if (choice === "new") {
        replaced += 1;
        chosen.set(pair.name, pair.next);
      }
      judgments.push({ round, item: pair.name, choice, reason: verdict?.reason ?? (reply.code === 0 ? "判定がないので今のバージョンを残した" : `比べられないので今のバージョンを残した（claude -p ${reply.code}）`) });
    }
  }
  const takeHeader = (plan === null || plan.context) && fullContext(next.header);
  if (takeHeader) seen.add("context");
  const added = accepted.filter((name) => !old.items.has(name));
  const compose = () => joinItems(takeHeader ? next.header : old.header, [...old.order, ...added.filter((name) => chosen.has(name))], (name) => chosen.get(name) ?? old.items.get(name)!.text);
  let toml = compose();
  // 組み合わせたバージョンが読めなければ、今のバージョンを残す
  if (parseError(toml) !== null) {
    const kept = judgments.map((item) => ({ ...item, choice: "old" as const, reason: `組み合わせたバージョンが読めないので今のバージョンを残した（${item.reason}）` }));
    return { toml: current, judgments: kept, changed: changed.length, replaced: 0, seen: new Set() };
  }
  // 今のバージョンで合っていた例を外す文法の変更は、1 つずつ今のバージョンに戻す
  const before = failuresOf(current, list, user, off);
  const broken = (toml: string) => {
    const after = failuresOf(toml, list, user, off);
    return before === null || after === null ? 0 : [...after.keys].filter((key) => !before.keys.has(key)).length;
  };
  let breaks = broken(toml);
  for (const name of [...chosen.keys()].filter((name) => name.startsWith("grammar "))) {
    if (breaks === 0) break;
    const text = chosen.get(name)!;
    chosen.delete(name);
    const trial = compose();
    const count = broken(trial);
    if (count < breaks) {
      toml = trial;
      breaks = count;
      if (old.items.has(name)) replaced -= 1;
      const at = judgments.findIndex((item) => item.item === name);
      if (at >= 0) judgments[at] = { ...judgments[at]!, choice: "old", reason: `今のバージョンで通っていた例が検証エラーになるので今のバージョンに戻した（${judgments[at]!.reason}）` };
    } else chosen.set(name, text);
  }
  return { toml, judgments, changed: changed.length, replaced, seen };
}

// 差分

function digest(value: unknown): string {
  return new Bun.CryptoHasher("sha256").update(JSON.stringify(value)).digest("hex").slice(0, 16);
}

function entryCommands(entry: ExampleEntry): string[] {
  return [...entry.commands, ...entry.negatives.flatMap((negative) => negative.commands)].map((example) => example.command);
}

/** :id ごとの例のハッシュ。種類（`## <見出し>`）・見出し・コードブロック・引用・検出しない例から決まる。 */
export function exampleSources(list: ExampleList): Map<string, string> {
  const groups = new Map<string, unknown[]>();
  for (const entry of list.entries) {
    const group = groups.get(entry.id) ?? [];
    const commands = (items: ExampleEntry["commands"]) => items.map((item) => [item.command, item.output]);
    const item: unknown[] = [entry.section, entry.heading, entry.tags, commands(entry.commands), entry.negatives.map((negative) => [negative.reason, commands(negative.commands)])];
    if (entry.extends !== null) item.push(entry.extends);
    group.push(item);
    groups.set(entry.id, group);
  }
  return new Map([...groups].map(([id, group]) => [id, digest(group)]));
}

/** 例の一覧の頭（最初の `## ` より前。人格のリポジトリと den のリポジトリの一覧）のハッシュ。`[context]` に関わる所。 */
export function contextSource(examples: string): string {
  const lines = examples.split("\n");
  const end = lines.findIndex((line) => line.startsWith("## "));
  return digest((end < 0 ? lines : lines.slice(0, end)).join("\n").trim());
}

/** コマンドが、剥がし方の剥がす語で始まる単純なコマンドを含むか。 */
function wraps(command: string, words: ReadonlySet<string>): boolean {
  return readCommands(command).commands.some((simple) => {
    const word = simple.words[simple.assigned];
    return word !== undefined && words.has(basename(word));
  });
}

/** 剥がし方に関わる例（剥がす語で始まるコマンド）のハッシュ。 */
export function unwrapSource(list: ExampleList, unwrap: Unwrap): string {
  const words = unwrapWords(unwrap);
  return digest(list.entries.flatMap(entryCommands).filter((command) => wraps(command, words)));
}

/** 例のハッシュ。剥がし方は `set` の剥がし方ごと。 */
function sourcesOf(examples: string, list: ExampleList, set: RuleSet | null): Sources {
  const unwraps = new Map<string, string>();
  for (const [name, unwrap] of set?.unwraps ?? []) unwraps.set(name, unwrapSource(list, unwrap));
  return { rules: exampleSources(list), context: contextSource(examples), unwraps };
}

/** 頭に書いたハッシュ（上の階の `source`）。 */
function headerSource(header: string): string | null {
  return readRuleFile(header)?.source ?? null;
}

/** ルールが使うコードの判定の名前（条件の `check`、取り出しの `check`・`output`、`each`）。 */
function ruleChecks(rule: Record<string, unknown>): string[] {
  const names: unknown[] = [rule.each];
  for (const when of Array.isArray(rule.when) ? rule.when.filter(isRecord) : []) names.push(when.check);
  for (const sources of Object.values(isRecord(rule.take) ? rule.take : {})) {
    for (const source of (Array.isArray(sources) ? sources : [sources]).filter(isRecord)) names.push(source.check, source.output);
  }
  return names.filter((name): name is string => typeof name === "string");
}

/** ルールが使うコードの判定が読む文法の名前。 */
function checkGrammars(rule: Record<string, unknown>): string[] {
  return ruleChecks(rule).flatMap((name) => CHECKS[name]?.grammars ?? []);
}

/** 文法の名前に、`same` の先を（たどれるだけ）足す。 */
function withSame(names: Iterable<string>, specs: ParsedFile["grammar"]): Set<string> {
  const found = new Set(names);
  const queue = [...found];
  while (queue.length) {
    const same = specs[queue.pop()!]?.same;
    if (typeof same === "string" && !found.has(same)) {
      found.add(same);
      queue.push(same);
    }
  }
  return found;
}

/**
 * 前の build からの差分。ハッシュのない項目は変わっていないとみなす。
 * 今のバージョンで、ほかの :id の例に見出しにない文を出すルールも作り直し、その例の :id の記録も渡す。
 */
export function planOf(examples: string, list: ExampleList, current: Items, file: ParsedFile, set: RuleSet, ruleContext: RuleContext): Plan {
  const sources = sourcesOf(examples, list, set);
  const rules = new Map<string, "added" | "changed" | "extra">();
  for (const [id, source] of sources.rules) {
    const item = current.items.get(`rule ${id}`);
    if (!item) rules.set(id, "added");
    else if (item.source !== null && item.source !== source) rules.set(id, "changed");
  }
  /** 見出しにない文を出すルールの、外れた例の :id。 */
  const blamed = new Set<string>();
  for (const failure of checkExamples(list, set, ruleContext).failures) {
    for (const id of failure.extra ?? []) {
      if (!current.items.has(`rule ${id}`)) continue;
      if (!rules.has(id)) rules.set(id, "extra");
      blamed.add(failure.id);
    }
  }
  const unwraps = new Set<string>();
  for (const name of current.order) {
    if (!name.startsWith("unwrap ")) continue;
    const key = name.slice("unwrap ".length);
    const source = current.items.get(name)!.source;
    const wanted = sources.unwraps.get(key);
    if (wanted !== undefined && source !== null && source !== wanted) unwraps.add(key);
  }
  const written = headerSource(current.header);
  // [context] のないファイルは、頭を作り直さない
  const context = file.context !== null && written !== null && written !== sources.context;
  const ids = new Set([...rules.keys(), ...blamed]);
  for (const key of unwraps) {
    const words = unwrapWords(set.unwraps.get(key)!);
    for (const entry of list.entries) if (entryCommands(entry).some((command) => wraps(command, words))) ids.add(entry.id);
  }
  // 作り直す文法: 渡す例（元の記録の下のオーバーライドの記録も）に出るコマンドの段（とその上の段）、作り直すルールの判定が読む文法、それらの `same` の先
  const commands = list.entries.filter((entry) => ids.has(entry.id) || (entry.extends !== null && ids.has(entry.extends))).flatMap(entryCommands);
  const changedRules = file.rule.filter((rule) => typeof rule.id === "string" && rules.has(rule.id.replace(/^:/, "")));
  const grammars = withSame([...commandPrefixes(commands, set).map((words) => words.join(" ")), ...changedRules.flatMap(checkGrammars)], file.grammar);
  const related = new Set<string>();
  for (const id of [...rules.keys(), ...blamed]) if (rules.has(id) || current.items.has(`rule ${id}`)) related.add(`rule ${id}`);
  for (const key of unwraps) related.add(`unwrap ${key}`);
  for (const rule of set.rules) {
    if (rules.has(rule.id)) {
      for (const parent of rule.extends) related.add(`rule ${parent}`);
      related.add(`unwrap ${rule.unwrap}`);
    }
    if (rule.extends.some((parent) => rules.has(parent))) related.add(`rule ${rule.id}`);
  }
  for (const name of grammars) related.add(`grammar ${name}`);
  const listed = [...grammars].filter((name) => current.items.has(`grammar ${name}`)).sort();
  // 今のバージョンにないラッパーの文法は、作り直すときに足させる（ラッパーだけでは作り直さない）
  const wrapperGrammars = list.wrappers.map((wrapper) => wrapper.name).filter((name) => !current.items.has(`grammar ${name}`));
  for (const name of wrapperGrammars) grammars.add(name);
  return { rules, grammars, listed, wrapperGrammars, unwraps, context, ids, related, sources };
}

function isEmpty(plan: Plan): boolean {
  return plan.rules.size === 0 && plan.unwraps.size === 0 && !plan.context;
}

/**
 * 例の一覧のうち、頭と、`ids` の :id の記録（とその種類の見出し）。
 * オーバーライドの記録（`####`）には、元の記録の見出しを添える。元の記録を渡すときは、その下のオーバーライドの記録も渡す。
 */
export function excerptOf(markdown: string, ids: ReadonlySet<string>): string {
  const out: string[] = [];
  let section: string | null = null;
  /** すぐ上の `###` の見出し、その記録を渡すか、見出しを出したか。 */
  let base: string | null = null;
  let baseWanted = false;
  let baseShown = false;
  let keep = true;
  let fence = false;
  for (const line of markdown.split("\n")) {
    let atBase = false;
    if (line.startsWith("```")) fence = !fence;
    else if (!fence && line.startsWith("## ")) {
      section = line;
      base = null;
      keep = false;
      continue;
    } else if (!fence && line.startsWith("### ")) {
      const heading = HEADING.exec(line);
      keep = baseWanted = heading !== null && ids.has(heading[3]!);
      base = heading ? line : null;
      baseShown = false;
      atBase = true;
    } else if (!fence && base !== null) {
      const extension = EXTENSION_HEADING.exec(line);
      if (extension) keep = baseWanted || ids.has(extension[3]!);
    }
    if (!keep) continue;
    if (section !== null) {
      out.push(section, "");
      section = null;
    }
    if (base !== null && !baseShown) {
      baseShown = true;
      // オーバーライドの記録だけを渡すときは、元の記録の見出しを添える
      if (!atBase) out.push(base, "");
    }
    out.push(line);
  }
  return `${out.join("\n").trim()}\n`;
}

/** 差分のプロンプトに渡す今のバージョン。頭と、作り直す項目とそれに関わる項目（`plan.related`）。 */
function relatedText(current: string, plan: Plan): string {
  const items = splitItems(current);
  return joinItems(
    items.header,
    items.order.filter((name) => plan.related.has(name)),
    (name) => items.items.get(name)!.text,
  );
}

// 仕上げ

/**
 * 使われている文法の名前。ルールの条件の `command`、取り出しの `of`、剥がし方の語、ルールが使うコードの判定が読む文法を頭のコマンドとし、その下の段の文法（文法は深い段まで読むので）と、それらの `same` の先。
 * 利用者のルールは、付いてくる剥がし方の語も数える。
 */
export function usedGrammars(file: ParsedFile, user: boolean): Set<string> {
  const used = new Set<string>();
  const unwraps = [...Object.values(file.unwrap), ...(user ? Object.values(readRuleFile(BUNDLED_RULES)?.unwrap ?? {}) : [])];
  for (const unwrap of unwraps) for (const key of UNWRAP_KEYS) for (const name of strings(unwrap[key])) used.add(name);
  for (const name of file.wrappers) used.add(name);
  for (const rule of file.rule) {
    for (const when of Array.isArray(rule.when) ? rule.when.filter(isRecord) : []) for (const command of strings(when.command)) used.add(command);
    for (const sources of Object.values(isRecord(rule.take) ? rule.take : {})) {
      for (const source of (Array.isArray(sources) ? sources : [sources]).filter(isRecord)) if (typeof source.of === "string") used.add(source.of);
    }
    for (const name of checkGrammars(rule)) used.add(name);
  }
  const heads = new Set([...used].map((name) => name.split(" ")[0]!));
  for (const name of Object.keys(file.grammar)) if (heads.has(name.split(" ")[0]!)) used.add(name);
  return withSame(used, file.grammar);
}

/** 表の見出しの行（`[x]`・`[[x]]`・`[grammar."gh pr"]`）。 */
const TABLE_HEADER = /^\s*\[\[?\s*(?:[A-Za-z0-9_-]+|"[^"]*")(?:\s*\.\s*(?:[A-Za-z0-9_-]+|"[^"]*"))*\s*\]\]?\s*(?:#.*)?$/;

/** TOML として読んだもの。読めなければ null。 */
function tomlData(text: string): Record<string, unknown> | null {
  try {
    return Bun.TOML.parse(text) as Record<string, unknown>;
  } catch {
    return null;
  }
}

/**
 * 上の階の `wrappers` を、例の一覧の「## ラッパー」のラッパーの並びに書き直す（AI には書かせない）。なければ消す。
 * TOML として読んで確かめる。消すのは、消しても残りが同じに読める行の範囲（何行かに分けた並び、コメントの `]` も）。表の中の `wrappers` には触らない。
 * 書く所は `version`・`source` の後、なければ頭。読めないバージョンと、書き直せないバージョンは、そのまま返す。
 */
export function withWrappers(toml: string, names: readonly string[]): string {
  const data = tomlData(toml);
  if (data === null) return toml;
  const { wrappers: _, ...rest } = data;
  const without = stable(rest);
  let lines = toml.split("\n");
  if (data.wrappers !== undefined) {
    let removed: string[] | null = null;
    for (let start = 0; start < lines.length && removed === null; start += 1) {
      if (!/^\s*wrappers\s*=/.test(lines[start]!)) continue;
      for (let end = start; end < lines.length; end += 1) {
        const trial = [...lines.slice(0, start), ...lines.slice(end + 1)];
        const read = tomlData(trial.join("\n"));
        if (read !== null && stable(read) === without) {
          removed = trial;
          break;
        }
      }
    }
    if (removed === null) return toml;
    lines = removed;
  }
  if (!names.length) return lines.join("\n");
  const want = stable({ ...rest, wrappers: [...names] });
  const line = `wrappers = ${JSON.stringify(names)}`;
  // 頭の `version`・`source` の後（最初の表より前）、なければ頭に書き、読んで確かめる
  const head = lines.findIndex((text) => TABLE_HEADER.test(text));
  let anchor = -1;
  for (let at = 0; at < (head < 0 ? lines.length : head); at += 1) if (/^\s*(?:version|source)\s*=/.test(lines[at]!)) anchor = at;
  const places = anchor >= 0 ? [anchor + 1, 0] : [0];
  for (const at of places) {
    const trial = [...lines.slice(0, at), line, ...(at === 0 && lines.length && lines[0] !== "" && head === 0 ? [""] : []), ...lines.slice(at)];
    const read = tomlData(trial.join("\n"));
    if (read !== null && stable(read) === want) return trial.join("\n");
  }
  return toml;
}

/**
 * 表の頭に `source = "<hash>"` を書く。`start` は表の見出しの行（上の階なら -1）。
 * あれば書き換え、なければ `after` に合う行（`id`・`version`）の後、なければ表の見出しの後（上の階なら最初の表の前）。
 */
function writeSource(text: string, hash: string, start: number, after: RegExp): string {
  const line = `source = "${hash}"`;
  if (!text) return line;
  const lines = text.split("\n");
  let end = lines.findIndex((text, at) => at > start && TABLE_HEADER.test(text));
  if (end < 0) end = lines.length;
  const within = (pattern: RegExp) => lines.findIndex((text, at) => at > start && at < end && pattern.test(text));
  const written = within(/^\s*source\s*=/);
  if (written >= 0) lines[written] = line;
  else {
    const anchor = within(after);
    lines.splice(anchor >= 0 ? anchor + 1 : start >= 0 ? start + 1 : end, 0, line);
  }
  return lines.join("\n");
}

/**
 * 仕上げ。例の一覧にない :id のルールと、どこからも使われない文法（利用者のルールは、付いてくる分にある名前も）を落とし、ハッシュを書く。
 * ハッシュを書くのは、新しいバージョンを見た項目とハッシュのない項目のうち、例がすべて合うもの（ルールはその :id の例、剥がし方はその剥がし方で剥がす例の :id、頭はすべての例）。
 * 新しいバージョンを見たが例の外れる項目は、ハッシュを古いまま（なければ空）にし、次の build でまた作り直す。`sources` は差分で求めた例のハッシュ（全体なら null で、ここで求める）。
 */
function finish(toml: string, examples: string, list: ExampleList, user: boolean, off: OffList | null, seen: ReadonlySet<string>, judgments: Judgment[], round: number, sources: Sources | null): string {
  const items = splitItems(toml);
  const ids = new Set(list.entries.map((entry) => entry.id));
  const drop = new Set<string>();
  for (const name of items.order) {
    if (name.startsWith("rule ") && !ids.has(name.slice("rule ".length))) {
      drop.add(name);
      judgments.push({ round, item: name, choice: "new", reason: "フィルター定義にないフィルターのルールなので落とした" });
    }
  }
  const file = readRuleFile(joinItems(items.header, items.order.filter((name) => !drop.has(name)), (name) => items.items.get(name)!.text));
  const bundled = new Set(user ? Object.keys(readRuleFile(BUNDLED_RULES)?.grammar ?? {}) : []);
  if (file !== null) {
    const used = usedGrammars(file, user);
    for (const name of items.order) {
      if (!name.startsWith("grammar ") || drop.has(name)) continue;
      const key = name.slice("grammar ".length);
      if (used.has(key) && !bundled.has(key)) continue;
      drop.add(name);
      judgments.push({ round, item: name, choice: "new", reason: bundled.has(key) ? "付いてくる文法と同じ名前なので落とした" : "どこからも使われないので落とした" });
    }
  }
  const names = items.order.filter((name) => !drop.has(name));
  const pruned = joinItems(items.header, names, (name) => items.items.get(name)!.text);
  const failures = failuresOf(pruned, list, user, off);
  const set = ruleSetOf(pruned, user, off);
  const rules = sources?.rules ?? exampleSources(list);
  /** 剥がし方のハッシュと、その剥がし方で剥がす例の :id がすべて合うか。新しいバージョンを見た剥がし方は、今の語で求め直す。 */
  const unwrapOf = (key: string): { hash: string | undefined; ok: boolean } => {
    const unwrap = set?.unwraps.get(key);
    if (!unwrap) return { hash: undefined, ok: false };
    const hash = sources !== null && !seen.has(`unwrap ${key}`) && sources.unwraps.has(key) ? sources.unwraps.get(key) : unwrapSource(list, unwrap);
    const words = unwrapWords(unwrap);
    const ok = failures !== null && list.entries.every((entry) => !failures.ids.has(entry.id) || !entryCommands(entry).some((command) => wraps(command, words)));
    return { hash, ok };
  };
  /** ハッシュを書く（例が合えば新しいハッシュ、外れれば古いまま。古いものがなく新しいバージョンを見たなら空）。 */
  const stamp = (text: string, name: string, source: string | null, found: { hash: string | undefined; ok: boolean }, write: (text: string, hash: string) => string): string => {
    if (!seen.has(name) && source !== null) return text;
    if (found.hash !== undefined && found.ok) return write(text, found.hash);
    return seen.has(name) && source === null ? write(text, "") : text;
  };
  const item = (text: string, hash: string) => writeSource(text, hash, 0, /^\s*id\s*=/);
  const text = (name: string): string => {
    const { text, source } = items.items.get(name)!;
    if (name.startsWith("rule ")) {
      const id = name.slice("rule ".length);
      return stamp(text, name, source, { hash: rules.get(id), ok: failures !== null && !failures.ids.has(id) }, item);
    }
    if (name.startsWith("unwrap ")) return stamp(text, name, source, unwrapOf(name.slice("unwrap ".length)), item);
    return text;
  };
  const context = { hash: sources?.context ?? contextSource(examples), ok: failures !== null && failures.keys.size === 0 };
  const header = stamp(items.header, "context", headerSource(items.header), context, (text, hash) => writeSource(text, hash, -1, /^\s*version\s*=/));
  return joinItems(header, names, text);
}

// --help

/** `--help` を集める語（コマンドとサブコマンドの名前らしいもの）。 */
const HELP_WORD = /^[a-z][a-z0-9-]*$/;

/** 後ろの語を、別のホストやコマンドとして走らせるコマンド（サブコマンドを付けない）。剥がし方のラッパー（prefixes）・elevators・shells・reread の語も同じ。 */
const RUNS_OTHERS: readonly string[] = ["ssh", "scp", "rsync", "sftp", "mosh"];

/**
 * コマンドの段ごとの、コマンドの名前とサブコマンドらしい語の並び（頭から 1〜3 語。すべての剥がし方で剥がした段）。重なりは除く。
 * 後ろの語を別のホストやコマンドとして走らせるコマンドには、サブコマンドを付けない。
 */
export function commandPrefixes(commands: readonly string[], set: RuleSet): string[][] {
  const others = new Set(RUNS_OTHERS);
  for (const unwrap of set.unwraps.values()) for (const word of unwrapWords(unwrap)) others.add(word);
  const found = new Map<string, string[]>();
  for (const command of commands) {
    if (!readCommands(command).commands.length) continue;
    for (const unwrap of set.unwraps.keys()) {
      for (const path of commandPaths(command, set, unwrap)) {
        const words = others.has(path[0]!) ? path.slice(0, 1) : path;
        for (let depth = 1; depth <= words.length; depth += 1) found.set(words.slice(0, depth).join(" "), words.slice(0, depth));
      }
    }
  }
  return [...found.values()];
}

/**
 * 例に出るコマンドの `--help` の出力を集める。コマンドの名前と、例の一覧に出る続く語（サブコマンド）で、1 つ上の `--help` に名前が出るものだけ、2 段まで。
 * 走らせられないもの、出力のないものは入れない。
 */
export async function collectHelp(examples: string, run: HelpRun, wrappers: readonly string[] = parseExamples(examples).wrappers.map((wrapper) => wrapper.name)): Promise<Help[]> {
  // ラッパーも剥がして段に分ける（`toolbox run npm …` の `npm` を `toolbox run` のサブコマンドにしない）
  const set = loadRules(BUNDLED_RULES, wrappers.length ? { source: `wrappers = ${JSON.stringify(wrappers)}\n`, path: "wrappers" } : null);
  const commands = parseExamples(examples).entries.flatMap(entryCommands);
  // ラッパーの名前（とその上の段）も集める。ラッパーの文法（`[grammar."toolbox run"]`）を書かせるため
  const found = new Map<string, string[]>();
  for (const words of [...commandPrefixes(commands, set), ...wrappers.flatMap((name) => name.split(" ").map((_, at, words) => words.slice(0, at + 1)))]) found.set(words.join(" "), words);
  // 語は名前の形（`/` を含まない）だけ。パスで書いたコマンドは走らせない（`runHelp` も PATH から引く）
  const paths = [...found.values()].filter((words) => words.every((word) => HELP_WORD.test(word)));
  const helps: Help[] = [];
  const texts = new Map<string, string | null>();
  for (const words of paths.sort((a, b) => a.length - b.length || a.join(" ").localeCompare(b.join(" ")))) {
    const key = words.join(" ");
    // サブコマンドは、1 つ上の --help に名前が出るときだけ走らせる
    if (words.length > 1) {
      const parent = texts.get(words.slice(0, -1).join(" "));
      if (!parent || !new RegExp(`(?:^|[^a-z0-9-])${words.at(-1)}(?:[^a-z0-9-]|$)`).test(parent)) continue;
    }
    const text = await helpOf(words, run);
    texts.set(key, text);
    if (text !== null) helps.push({ command: `${key} --help`, text: text.length > HELP_CHARS ? `${text.slice(0, HELP_CHARS)}\n…` : text });
  }
  return helps;
}

async function helpOf(words: readonly string[], run: HelpRun): Promise<string | null> {
  try {
    const result = await run([...words, "--help"]);
    const text = `${result.stdout}${result.stderr ? `\n${result.stderr}` : ""}`.trim();
    return text.length >= 20 ? text : null;
  } catch {
    return null;
  }
}

/**
 * `--help` を走らせる。ページャを使わせず、標準入力は閉じ、10 秒で止める。
 * 走らせるのは名前の形（`HELP_WORD`。`/` を含まない）のコマンドだけで、PATH から引かせる。例の一覧に書いたパス（サポートが書けるメモリの場所のスクリプトなど）を den の権限で走らせない。
 * 名前のまま走らせる（絶対パスにすると、使い方の行にパスが出て、作るルールが変わる）。
 */
export const runHelp: HelpRun = async (args) => {
  const [name, ...rest] = args;
  if (!name || name.includes("/") || !HELP_WORD.test(name)) throw new Error(`名前のパターンでないコマンドは実行しません: ${name ?? ""}`);
  const env = { ...process.env, PAGER: "cat", MANPAGER: "cat", GIT_PAGER: "cat", GH_PAGER: "cat", NO_COLOR: "1", TERM: "dumb" };
  const proc = Bun.spawn([name, ...rest], { env, stdin: "ignore", stdout: "pipe", stderr: "pipe", timeout: 10_000 });
  const [stdout, stderr, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
  return { code, stdout, stderr };
};
