/**
 * 人格が Bash のツールで GitHub にしたことのうち、マージ権の判定と issue・PR の問い合わせ直しに使うものを読む（記録の表示は `rules.ts` のルール）。
 * `gh pr edit`・`gh issue edit` は、コマンドから番号とリポジトリと、本文かタイトルを書き換えるかだけを持ち、コマンドの残りは持たない。
 * コマンドを単純なコマンドに分ける読み方（`readCommands`）と、ラッパーの飛ばし方（`commandHead`）もここに置く。
 */

import { type Assignment, type Command, forEachChild, type ParsedScript, parse, type Redirection, type SyntaxNode, type Word, type WordPart } from "unbash";

/**
 * `gh pr edit`・`gh issue edit`。`kind` は issue か pull、`text` は本文かタイトルを書き換えるか（`TEXT_EDITS`）。
 * PR の番号がなければ（今のブランチ、ブランチ名）結果の URL から取る。issue は番号を指したものだけを持つ。結果が届くまで読み取り位置と一緒に残す。
 * `pr` は `gh pr create`。結果の PR の URL の並びを、同じコマンドの作成と編集の順に当てるためだけに持つ。本文を書き換えない PR の編集も、URL の並びを進めるために持つ。
 * `hidden` はその段の標準出力をファイルに振り向けたか（`SimpleCommand.hidden`）。振り向けた段の URL は結果に出ないので、並びを進めない。
 */
export type GitOp = { op: "edit"; kind: "issue" | "pull"; repo: string | null; number: number | null; text: boolean; hidden: boolean } | { op: "pr"; hidden: boolean };

/** 結果から決まった、本文かタイトルを書き換えた `gh pr edit`・`gh issue edit`。`repo` が null なら、コマンドを走らせた場所のリポジトリ。 */
export type GitAction = { action: "edit"; kind: "issue" | "pull"; repo: string | null; number: number };

/** Bash のコマンドから、`gh pr edit`・`gh issue edit` を順に取り出す。本文かタイトルを書き換えるものがなければ空。 */
export function gitOps(command: string): GitOp[] {
  if (!/\bgh\b/.test(plainText(command))) return [];
  const ops = readCommands(command).commands.flatMap((command) => opOf(command));
  return ops.some((op) => op.op === "edit" && op.text) ? ops : [];
}

/**
 * issue と PR を問い合わせ直す先。`repo` は `-R`・頭の `GH_REPO=`・URL・`gh api repos/<owner>/<repo>/…` で指したリポジトリ（`owner/repo`）、
 * `path` は `git -C <パス>` のパス。どちらも null なら、コマンドを走らせた場所（分からなければ人格）のリポジトリ。
 */
export type WorkTarget = { repo: string | null; path: string | null };

/** issue と PR を読むだけの `gh issue`・`gh pr` のサブコマンド。これだけなら問い合わせ直さない。 */
const READ_SUBCOMMANDS: ReadonlySet<string> = new Set(["list", "view", "status", "diff", "checks"]);

/** 値を取る `gh issue …`・`gh pr …` のオプション（サブコマンドをまたいで値を取るもの）。 */
const WORK_VALUES: ReadonlySet<string> = new Set([
  "-b", "--body", "-F", "--body-file", "-t", "--title", "-T", "--template", "-a", "--assignee", "-l", "--label", "-p", "--project",
  "-B", "--base", "-H", "--head", "-A", "--author-email", "--subject", "--milestone", "--reviewer", "--comment", "--reason", "--match-head-commit",
  "--add-assignee", "--remove-assignee", "--add-label", "--remove-label", "--add-project", "--remove-project", "--add-reviewer", "--remove-reviewer",
  "--json", "-q", "--jq", "--recover",
]);
/** 値を取る `gh api` のオプション。 */
const API_VALUES: ReadonlySet<string> = new Set([
  "-X", "--method", "-f", "--raw-field", "-F", "--field", "-H", "--header", "--input", "-q", "--jq", "-t", "--template", "--cache", "-p", "--preview", "--hostname",
]);
/** `gh api` で、送る値を渡すオプション。あれば（`-X` がなくても POST になる）書き換えとみなす。 */
const API_FIELDS: ReadonlySet<string> = new Set(["-f", "--raw-field", "-F", "--field", "--input"]);

/**
 * Bash のコマンドのうち、issue と PR の状態を変えうるもの（`gh issue …`・`gh pr …`・`gh api …`・`git push`）の問い合わせ直す先を順に返す。
 * 読むだけのサブコマンド（`list`・`view`・`status`・`diff`・`checks`）と、`gh api` の GET（`-X`・`--method` が GET 以外でなく、`-f`・`-F`・`--field`・`--raw-field`・`--input` もない）は除く。
 * 同じ先は 1 つにまとめる。なければ空。
 */
export function workTargets(command: string): WorkTarget[] {
  if (!/\b(?:gh|git)\b/.test(plainText(command))) return [];
  const { commands, readable } = readCommands(command);
  const targets = commands.map(workTargetOf);
  // 読み切れなければ、読めた分に加えて、走らせた場所のリポジトリも問い合わせ直す
  if (!readable) targets.push({ repo: null, path: null });
  const seen = new Set<string>();
  return targets.flatMap((target) => {
    if (target === null) return [];
    const id = `${target.repo?.toLowerCase() ?? ""}\t${target.path ?? ""}`;
    if (seen.has(id)) return [];
    seen.add(id);
    return [target];
  });
}

/** 本文の PR の URL（`https://github.com/<owner>/<repo>/pull/<n>`）。1 つ目がリポジトリ。 */
const MESSAGE_PULL_URL = /https:\/\/github\.com\/([\w.-]+\/[\w.-]+?)\/pull\/\d+/g;
/** 本文の `#<番号>`（`PR#85` も）。`&#1`・`/#1`・`##1` は除く。 */
const MESSAGE_NUMBER = /(?<![&/#])#\d+\b/;
/** 本文の URL。ASCII の範囲で止める（空白なしで続く日本語を URL に含めない）。 */
const MESSAGE_URL = /https?:\/\/[\x21-\x7e]+/g;

/**
 * ほかのセッションから受けたメッセージの本文の、問い合わせ直す先。PR の URL があればその URL のリポジトリ、
 * `#<番号>` があれば受けた人格のリポジトリ（`{ repo: null, path: null }`）。同じ先は 1 つにまとめる。なければ空。
 */
export function messageTargets(body: string): WorkTarget[] {
  const repos = new Map<string, string>();
  for (const found of body.matchAll(MESSAGE_PULL_URL)) repos.set(found[1]!.toLowerCase(), found[1]!);
  const targets: WorkTarget[] = [...repos.values()].map((repo) => ({ repo, path: null }));
  // URL を除いた残りで `#<番号>` を探す（URL の後ろの `#issuecomment-…` などを取らない）
  if (MESSAGE_NUMBER.test(body.replace(MESSAGE_URL, " "))) targets.push({ repo: null, path: null });
  return targets;
}

function workTargetOf({ words, assigned }: SimpleCommand): WorkTarget | null {
  const head = commandHead(words, 0, BASIC_PREFIXES, assigned);
  const [name, ...args] = words.slice(head.at);
  if (name === undefined) return null;
  if (basename(name) === "git") {
    let at = 0;
    let path: string | null = null;
    while (at < args.length && args[at]!.startsWith("-")) {
      if (args[at] === "-C") path = args[at + 1] ?? null;
      at += ["-C", "-c", "--git-dir", "--work-tree", "--namespace"].includes(args[at]!) ? 2 : 1;
    }
    return args[at] === "push" ? { repo: null, path } : null;
  }
  if (basename(name) !== "gh") return null;
  let repo: string | null = head.assignments.findLast((word) => word.startsWith("GH_REPO="))?.slice("GH_REPO=".length) || null;
  const rest: string[] = [];
  for (let at = 0; at < args.length; at += 1) {
    const arg = args[at]!;
    if (arg === "-R" || arg === "--repo") repo = args[(at += 1)] ?? repo;
    else if (arg.startsWith("--repo=")) repo = arg.slice("--repo=".length);
    else if (/^-R\S/.test(arg)) repo = arg.slice(2);
    else rest.push(arg);
  }
  const sub = rest.find((arg) => !arg.startsWith("-"));
  if (sub !== "issue" && sub !== "pr" && sub !== "api") return null;
  const values = sub === "api" ? API_VALUES : WORK_VALUES;
  // オプションの値（`--body`・`--title` など）は位置の引数にしない。本文に書いた URL をリポジトリと取り違えないため
  const positional: string[] = [];
  let writes = false;
  for (let at = rest.indexOf(sub) + 1; at < rest.length; at += 1) {
    const arg = rest[at]!;
    if (!arg.startsWith("-")) {
      positional.push(arg);
      continue;
    }
    const [key, attached] = optionParts(arg);
    const value = attached ?? (values.has(key) ? rest[(at += 1)] : undefined);
    if (sub !== "api") continue;
    // `gh api` は、GET 以外のメソッドか、送る値があるときだけ書き換えとみなす
    if ((key === "-X" || key === "--method") && value !== undefined && value.toUpperCase() !== "GET") writes = true;
    if (API_FIELDS.has(key)) writes = true;
  }
  const [action] = positional;
  if (sub === "api" ? !writes : action === undefined || READ_SUBCOMMANDS.has(action)) return null;
  // URL は対象の引数（サブコマンドの次の位置の引数）からだけ取る
  const url = sub === "api" ? undefined : WORK_URL.exec(positional[1] ?? "")?.[1];
  const api = sub === "api" ? /^\/?repos\/([\w.-]+\/[\w.-]+?)(?:\/|$|\?)/.exec(action ?? "")?.[1] : undefined;
  const chosen = url ?? (repo !== null && !repo.includes("$") ? repoName(repo) : null) ?? api ?? null;
  return { repo: chosen, path: null };
}

/**
 * マージ権で確かめる `gh pr merge` の 1 つ。`repo` は URL、`-R`（`gh pr -R x merge` も）、頭の `GH_REPO=` の順に取り、なければ null。
 * `explicit` は `repo` をコマンドで指定したか。`number` と `branch` がどちらも null なら、今のブランチの PR。
 */
export type MergeCall = { repo: string | null; explicit: boolean; number: number | null; branch: string | null };

/**
 * マージ権の判定のために、コマンドの `gh pr merge` を読む。迷ったら止める側に倒す。
 * - `merges`: 読めた `gh pr merge`。自動マージの予約（`--auto`）も含め、取り消し（`--disable-auto`）は含めない。
 * - `unclear`: 同じ単純コマンドに `gh` と `merge` があるのに、確かに読めない（シェルや `eval` に渡す、`xargs`・`sudo` などのラッパー、
 *   `gh pr` と `merge` の間の知らないオプション、`gh api` でのマージ）。
 * - `variable`: リポジトリ（`-R`・`GH_REPO`）や PR の番号・ブランチに `$` を含む（変数、`$( … )`）。読めない形の 1 つで、`unclear` も立てる。
 * - `moved`: 同じコマンドに `cd`・`pushd`・`popd`・`git -C` があり、リポジトリや今のブランチがフックの `cwd` と変わりうる。
 */
export function scanMerges(command: string): { merges: MergeCall[]; unclear: boolean; variable: boolean; moved: boolean } {
  const result = { merges: [] as MergeCall[], unclear: false, variable: false, moved: false };
  // 置き換え（`$( … )`）は語に入らないので、`$()` のマークを入れて変数と同じく見分ける
  const { commands, readable } = readCommands(command, "$()");
  for (const simple of commands) {
    const { words, assigned } = simple;
    const first = words[assigned];
    if (first === "cd" || first === "pushd" || first === "popd") result.moved = true;
    if ((first === "git" || first?.endsWith("/git")) && words.includes("-C")) result.moved = true;
    if (!mayMerge(words.join(" "))) continue;
    const call = mergeCallOf(simple);
    if (call === "unclear" || call === "variable") {
      result.unclear = true;
      if (call === "variable") result.variable = true;
    } else if (call !== null) result.merges.push(call);
  }
  // 読み切れないコマンドは、読めた分に加えて、字に gh と merge があれば止める
  if (!readable && mayMerge(plainText(command))) result.unclear = true;
  return result;
}

/**
 * コマンドが `gh pr merge` 1 つだけか。ほかのコマンドとつながず、パイプ・振り向け・置き換え・代入・ラッパー・変数を含まず、オプションが決まった一覧の中にあるもの。
 * マージ権で通すときに、フックが allow を返してよいかの判定。迷ったら false。
 */
export function singleMerge(command: string): boolean {
  const { commands, readable } = readCommands(command, "$()");
  if (!readable || commands.length !== 1) return false;
  const simple = commands[0]!;
  if (simple.assigned !== 0 || simple.expanded.length || simple.writes.length || simple.piped || simple.captured) return false;
  // 語の並びがコマンドの字のすべてなら、振り向け・`&`・括弧・コメントなどがない
  if (command.slice(simple.span[0], simple.span[1]) !== command.trim()) return false;
  if (simple.words[0] !== "gh" || simple.words.some((word) => word.includes("$"))) return false;
  if (!knownMergeOptions(simple.words.slice(1))) return false;
  const scan = scanMerges(command);
  return !scan.unclear && scan.merges.length === 1;
}

/**
 * allow を返してよい `gh pr merge` のオプション（値を取らないもの）。入れないもの: `--body-file`（ファイルを読んで送る）、`--admin`（ブランチ保護を飛ばす）、
 * `--delete-branch`（作業ツリーのブランチを切り替える）、`--auto`（レビューの後に足したコミットも後でマージされる）。
 */
const SINGLE_FLAGS: ReadonlySet<string> = new Set(["--merge", "-m", "--squash", "-s", "--rebase", "-r"]);
/** allow を返してよい `gh pr merge` のオプション（値を取るもの）。長い名前は `--opt=値` の形も読む。 */
const SINGLE_VALUES: ReadonlySet<string> = new Set(["--repo", "-R", "--subject", "-t", "--body", "-b", "--match-head-commit"]);

/** `gh` の後ろの語のオプションが、すべて決まった一覧の中にあるか。知らないもの、短いオプションのまとめ書きや値の付け書き、`--` は false。 */
function knownMergeOptions(args: readonly string[]): boolean {
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i]!;
    if (!arg.startsWith("-")) continue;
    if (SINGLE_FLAGS.has(arg)) continue;
    if (SINGLE_VALUES.has(arg)) {
      if (i + 1 >= args.length) return false;
      i += 1;
      continue;
    }
    const equals = arg.indexOf("=");
    if (arg.startsWith("--") && equals > 0 && SINGLE_VALUES.has(arg.slice(0, equals))) continue;
    return false;
  }
  return true;
}

/** マージ権で読む字か。引用符を外した字（語、または {@link plainText}）に、1 語の `gh` と `merge` があるもの。 */
function mayMerge(text: string): boolean {
  return /\bgh\b/.test(text) && /merge/i.test(text);
}

/** `env`・`sudo` などが環境変数の指定として読む語（`NAME=value`）。 */
export const ENV_ASSIGNMENT = /^[^=-][^=]*=/;
/** 中のコマンドを読まないラッパーとシェル。`gh` と `merge` があれば確かに読めないとみなす。 */
const OPAQUE = new Set(["sudo", "doas", "xargs", "nice", "ionice", "stdbuf", "watch", "parallel", "flock", "setsid", "script", "bash", "sh", "zsh", "dash", "ksh", "fish", "eval", "source", "."]);

/** ラッパーと、値を取るオプション。 */
const PREFIX_VALUES: ReadonlyMap<string, ReadonlySet<string>> = new Map([
  ["env", new Set(["-u", "--unset", "-C", "--chdir", "-S", "--split-string"])],
  ["command", new Set<string>()],
  ["exec", new Set(["-a"])],
  ["nohup", new Set<string>()],
  ["time", new Set(["-f", "--format", "-o", "--output"])],
  ["timeout", new Set(["-s", "--signal", "-k", "--kill-after"])],
]);

/** マージ権の判定と問い合わせ直しで読むラッパー。 */
export const BASIC_PREFIXES: ReadonlySet<string> = new Set(["env", "command", "exec", "nohup", "time", "timeout"]);

/**
 * 単純コマンドの頭の、代入（`FOO=bar`）・読めるラッパー（`prefixes`）を飛ばしたところ。
 * `assigned` は `from` からの、シェルの代入の語の数（構文木から決めたもの）。`env` の後ろの `NAME=value` も代入として飛ばす。
 * - `at`: コマンドの名前の位置（なければ語の数）。
 * - `assignments`: 飛ばした代入（頭と `env` の後ろ）。
 * - `optioned`: オプションの付いていたラッパーの名前。
 * - `split`: `env -S` の文字列（コマンドとして読み直すもの）。あれば `at` は語の数。
 * - `query`: `command -v`・`command -V` のように、コマンドを実行しないもの。
 */
export type CommandHead = { at: number; assignments: string[]; optioned: Set<string>; split: string | null; query: boolean };

export function commandHead(words: readonly string[], from = 0, prefixes: ReadonlySet<string> = BASIC_PREFIXES, assigned = 0): CommandHead {
  const head: CommandHead = { at: from, assignments: [], optioned: new Set(), split: null, query: false };
  let at = from;
  let env = false;
  while (at < words.length) {
    const word = words[at]!;
    if (at < from + assigned || (env && ENV_ASSIGNMENT.test(word))) {
      head.assignments.push(word);
      at += 1;
      continue;
    }
    env = false;
    const name = basename(word);
    if (!prefixes.has(name)) break;
    const values = PREFIX_VALUES.get(name)!;
    at += 1;
    while (at < words.length && words[at]!.startsWith("-") && words[at] !== "-") {
      const option = words[at]!;
      head.optioned.add(name);
      if (option === "--") {
        at += 1;
        break;
      }
      if (name === "command" && /^-[a-zA-Z]*[vV]/.test(option)) return { ...head, at: words.length, query: true };
      const [key, attached] = optionParts(option);
      if (name === "env" && (key === "-S" || key === "--split-string")) {
        const split = attached ?? words[at + 1] ?? "";
        return { ...head, at: words.length, split: [split, ...words.slice(at + (attached === null ? 2 : 1))].join(" ") };
      }
      at += attached === null && values.has(key) ? 2 : 1;
    }
    if (name === "env" && words[at] === "-") at += 1;
    if (name === "env") env = true;
    if (name === "timeout") at += 1; // 時間
  }
  head.at = at;
  return head;
}

/** オプションの名前と、くっつけた値（`--name=value`、`-xvalue`）。値がなければ null。短いオプションの組（`-it`）は頭の 1 字を名前とする。 */
export function optionParts(option: string): [string, string | null] {
  if (option.startsWith("--")) {
    const eq = option.indexOf("=");
    return eq < 0 ? [option, null] : [option.slice(0, eq), option.slice(eq + 1)];
  }
  return option.length > 2 ? [option.slice(0, 2), option.slice(2).replace(/^=/, "")] : [option, null];
}

/** `gh api` の引数のうち、マージするもの。GraphQL のミューテーションか、`/merge`・`/merges` で終わる REST のパス（後ろの `?…` は除く）。メソッドは見分けない。 */
const API_MERGE = /mergePullRequest|mergeBranch|enablePullRequestAutoMerge|\/merges?(?:\?.*)?$/;

/** 1 つの単純コマンドを読む。マージでなければ null。リポジトリや PR に `$` を含めば `variable`。 */
function mergeCallOf({ words, assigned }: SimpleCommand): MergeCall | "unclear" | "variable" | null {
  const head = commandHead(words, 0, BASIC_PREFIXES, assigned);
  // `env` にオプションがあれば、確かには読まない
  if (head.optioned.has("env") || head.split !== null) return "unclear";
  const at = head.at;
  const ghRepo = head.assignments.findLast((word) => word.startsWith("GH_REPO="))?.slice("GH_REPO=".length) ?? null;
  const name = words[at];
  if (name === undefined) return null;
  if (OPAQUE.has(basename(name))) return "unclear";
  if (basename(name) !== "gh") return null;

  const args = words.slice(at + 1);
  let i = 0;
  let repo: string | null = null;
  const repoFlag = (): boolean => {
    const arg = args[i]!;
    if (arg === "-R" || arg === "--repo") repo = args[(i += 1)] ?? null;
    else if (arg.startsWith("--repo=")) repo = arg.slice("--repo=".length);
    else if (/^-R\S/.test(arg)) repo = arg.slice(2);
    else return false;
    i += 1;
    return true;
  };
  while (i < args.length && args[i]!.startsWith("-")) if (!repoFlag()) return "unclear";
  const sub = args[i];
  if (sub === "api") return args.slice(i + 1).some((arg) => API_MERGE.test(arg)) ? "unclear" : null;
  if (sub !== "pr") return null;
  i += 1;
  while (i < args.length && args[i]!.startsWith("-")) if (!repoFlag()) return "unclear";
  if (args[i] !== "merge") return null;
  i += 1;

  let target: string | null = null;
  for (; i < args.length; i += 1) {
    const arg = args[i]!;
    if (arg === "--disable-auto") return null;
    if (repoFlag()) {
      i -= 1;
      continue;
    }
    if (MERGE_VALUES.has(arg)) i += 1;
    else if (!arg.startsWith("-") && target === null) target = arg;
  }
  // 変数や置き換え（`$`）を含めば、リポジトリや PR が確かに決まらない
  const variable = (value: string | null) => value !== null && value.includes("$");
  if (variable(target)) return "variable";
  const url = target === null ? null : /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/pull\/(\d+)/.exec(target);
  if (url) return { repo: url[1]!, explicit: true, number: Number(url[2]), branch: null };
  const chosen = repo ?? ghRepo;
  if (variable(chosen)) return "variable";
  const base = { repo: chosen === null ? null : repoName(chosen), explicit: chosen !== null };
  if (target === null) return { ...base, number: null, branch: null };
  if (/^#?\d+$/.test(target)) return { ...base, number: Number(target.replace("#", "")), branch: null };
  return { ...base, number: null, branch: target };
}

/** パスで書いたコマンドの最後の名前。 */
export function basename(word: string): string {
  return word.split("/").at(-1) ?? word;
}

/** 結果の文から、本文かタイトルを書き換えた `gh pr edit`・`gh issue edit` の番号とリポジトリを決める。番号もなく、結果に URL もなければ出さない。 */
export function gitActions(ops: readonly GitOp[], output: string): GitAction[] {
  const actions: GitAction[] = [];
  const seen = new Set<string>();
  const pulls = output.split("\n").flatMap((raw) => {
    const line = raw.trim();
    const match = /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/pull\/(\d+)$/.exec(line);
    if (!match || seen.has(line)) return [];
    seen.add(line);
    return [{ repo: match[1]!, number: Number(match[2]) }];
  });
  // コマンドのルールの created-url（`rule-checks.ts`）と同じ当て方にする
  for (const op of ops) {
    // 標準出力をファイルに振り向けた段の URL は、結果に出ない。並びを進めない
    const { hidden } = op;
    if (op.op === "pr") {
      if (!hidden) pulls.shift();
      continue;
    }
    // issue の URL は PR の並びに入らない。issue の編集は番号を指したものだけ
    if (op.kind === "issue") {
      if (op.text && op.number !== null) actions.push({ action: "edit", kind: "issue", repo: op.repo, number: op.number });
      continue;
    }
    if (op.number !== null) {
      // 番号を指していれば、その番号（とリポジトリ）の URL だけを取る。合う URL がなければ並びを進めない
      const repo = op.repo?.toLowerCase() ?? null;
      const index = hidden ? -1 : pulls.findIndex((pull) => pull.number === op.number && (repo === null || pull.repo.toLowerCase() === repo));
      const found = index < 0 ? undefined : pulls.splice(index, 1)[0];
      if (op.text) actions.push({ action: "edit", kind: "pull", repo: op.repo ?? found?.repo ?? null, number: op.number });
      continue;
    }
    const found = hidden ? undefined : pulls.shift();
    if (found && op.text) actions.push({ action: "edit", kind: "pull", ...found });
  }
  return actions;
}

function opOf({ words, assigned, hidden }: SimpleCommand): GitOp[] {
  // 頭の `FOO=bar`、`time`、読めるラッパーは飛ばす
  const head = commandHead(words, 0, BASIC_PREFIXES, assigned);
  const [name, ...args] = words.slice(head.at);
  if (!(name === "gh" || name?.endsWith("/gh")) || (args[0] !== "pr" && args[0] !== "issue")) return [];
  // `new` は `create` の別名
  if (args[0] === "pr" && (args[1] === "create" || args[1] === "new")) return [{ op: "pr", hidden }];
  if (args[1] !== "edit") return [];
  const ghRepo = head.assignments.findLast((word) => word.startsWith("GH_REPO="))?.slice("GH_REPO=".length) || null;
  return editOf(args[0] === "pr" ? "pull" : "issue", args.slice(2), hidden, ghRepo);
}

/** 値を取る `gh pr merge` のオプション。 */
const MERGE_VALUES = new Set(["-R", "--repo", "-t", "--subject", "-b", "--body", "-F", "--body-file", "-A", "--author-email", "--match-head-commit"]);

/** 値を取る `gh pr edit`・`gh issue edit` のオプション。`--attach` は本文に画像を貼るオプション。 */
const EDIT_VALUES = new Set([
  "-R", "--repo", "-t", "--title", "-b", "--body", "-F", "--body-file", "-B", "--base", "-m", "--milestone", "--attach",
  "--add-assignee", "--remove-assignee", "--add-label", "--remove-label", "--add-project", "--remove-project", "--add-reviewer", "--remove-reviewer",
  "--add-sub-issue", "--remove-sub-issue", "--set-parent", "--type",
]);

/** 本文かタイトルを書き換える `gh pr edit`・`gh issue edit` のオプション。 */
const TEXT_EDITS: ReadonlySet<string> = new Set(["-t", "--title", "-b", "--body", "-F", "--body-file", "--attach"]);

/**
 * `gh pr edit`・`gh issue edit` の引数を読む。`ghRepo` は頭の `GH_REPO=` の値。PR の編集は 1 つ目の対象だけ、issue の編集は番号を指した対象をすべて返す。
 * 対象の URL（`/pull/<n>`・`/issues/<n>`）は、そのリポジトリと番号にする。
 */
function editOf(kind: "issue" | "pull", args: string[], hidden: boolean, ghRepo: string | null): GitOp[] {
  let repo: string | null = ghRepo;
  let text = false;
  const targets: string[] = [];
  for (let at = 0; at < args.length; at += 1) {
    const arg = args[at]!;
    if (arg === "-R" || arg === "--repo") repo = args[at + 1] ?? null;
    else if (arg.startsWith("--repo=")) repo = arg.slice("--repo=".length);
    else if (/^-R\S/.test(arg)) repo = arg.slice(2);
    if (arg.startsWith("-") && TEXT_EDITS.has(optionParts(arg)[0])) text = true;
    if (EDIT_VALUES.has(arg)) at += 1;
    else if (!arg.startsWith("-")) targets.push(arg);
  }
  // 値が変数（`-R "$R"`）だと、置き換えは語に入らず空や欠けた名前になる（`--repo=…` の形では `$` が残る）。`owner/repo` に決まらなければ分からない扱い
  const name = repo === null || repo.includes("$") ? null : repoName(repo);
  const chosen = name !== null && name.includes("/") ? name : null;
  const opOfTarget = (target: string | undefined): GitOp | null => {
    const url = target === undefined ? null : WORK_URL.exec(target);
    if (url) return { op: "edit", kind, repo: url[1]!, number: Number(url[2]), text, hidden };
    const number = target !== undefined && /^#?\d+$/.test(target) ? Number(target.replace("#", "")) : null;
    return kind === "issue" && number === null ? null : { op: "edit", kind, repo: chosen, number, text, hidden };
  };
  const ops = (kind === "pull" ? [targets[0]] : targets).map(opOfTarget);
  return ops.filter((op): op is GitOp => op !== null);
}

/** `-R` の値（`owner/repo`、`host/owner/repo`、URL、SSH の形の `git@host:owner/repo`・`host:owner/repo`）を `owner/repo` にする。 */
export function repoName(value: string): string {
  // SSH の形の頭（`[user@]host:`）は、`:` が最初の `/` より前にあり、後ろが `/` でないときだけ外す（`ssh://…` は残す）
  const parts = value
    .replace(/^https?:\/\//, "")
    .replace(/^(?:[\w.-]+@)?[\w.-]+:(?!\/)/, "")
    .replace(/\.git$/, "")
    .split("/")
    .filter(Boolean);
  return parts.slice(-2).join("/");
}

/** issue・PR の URL（`https://github.com/<owner>/<repo>/(pull|issues)/<n>`）の頭。後ろに続く部分は見ない。1 つ目がリポジトリ（`owner/repo`）、2 つ目が番号。 */
export const WORK_URL = /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/(?:pull|issues)\/(\d+)/;

/** issue・PR の URL のリポジトリ（`owner/repo`）と番号。番号の後ろは `#…`（コメントへのリンクなど）だけを許す。ほかの形なら null。 */
export function workItem(url: string): { repo: string; number: number } | null {
  const found = WORK_URL.exec(url);
  if (!found) return null;
  const rest = url.slice(found[0].length);
  const number = Number(found[2]);
  return (rest === "" || rest.startsWith("#")) && number >= 1 ? { repo: found[1]!, number } : null;
}

/** 読むコマンドの長さの上限（UTF-8 のバイト数）。超えたものは読めない扱いにする。 */
const MAX_COMMAND_BYTES = 1 << 18;

/** 置き換えの場所に仮に入れる字。読み終えてから `mark` に替える。 */
const SLOT = "\u0000";

/**
 * シェルのコマンドを構文木にし、単純なコマンド（語の並び）を実行される順に並べる。
 * 語は引用符を外した値。引用符の中、ヒアドキュメントの内容と終わりのマーク、コメントは語にも操作にもしない。本文に `git push` と書いた issue を、push と取り違えないため。
 * 振り向け（`2>&1`、`> file`、ヒアストリング）は番号も行き先も語にしない。`gh pr merge 2>&1` の 2 を PR の番号と取り違えないため。
 * `$( … )`・`` ` … ` ``・`<( … )` の中は、それぞれ別のコマンドとして外のコマンドの前に並べる（振り向けの行き先の中も）。
 * 置き換えは語に入れない。`mark` を渡せば、置き換えのあった場所に `mark` を入れる（置き換えを含む語を見分けるため）。
 * `readable` は、構文の誤りも欠けもなく読み切れたか。読み切れなければ `commands` は読めたところまで。
 * `cache` が false なら、直前のコマンドの結果を使わず、上書きもしない（コマンドの中の文字列を読み直すとき）。
 */
export function readCommands(source: string, mark = "", cache = true): ReadResult {
  if (!cache || source.includes(SLOT)) return readOnce(source, mark);
  // 同じコマンドを続けて読む（gitOps・shellOps・workTargets・scanMerges）ので、直前のコマンドの結果を持つ。構文木は持たない
  const entry = lastEntry(source);
  entry.base ??= readOnce(source, SLOT);
  let result = entry.results.get(mark);
  if (!result) {
    const { commands, readable } = entry.base;
    const replace = (word: string) => word.replaceAll(SLOT, mark);
    result = { readable, commands: commands.map(({ words, assigned, writes, piped, hidden, captured, expanded, span }) => ({ assigned, words: words.map(replace), writes: writes.map(replace), piped, hidden, captured, expanded, span })) };
    entry.results.set(mark, result);
  }
  return result;
}

/**
 * 単純なコマンド。`assigned` は頭の代入（`FOO=bar`・`x+=1`・`a[0]=1`）の語の数。
 * `writes` は書き出す振り向け（`>`・`>>`・`>|`・`&>`・`&>>`）の行き先、`piped` は出力をパイプで次のコマンドに渡すか。
 * `hidden` は標準出力をファイルに振り向けたか（`>/dev/null`・`> file`・`&>`。`2>/dev/null` は入らない）。ツールの結果に、そのコマンドの出力が出ない。
 * `captured` は置き換え（`$( … )`・`` ` … ` ``・`<( … )`）の中のコマンドか。出力は外のコマンドが受け取るので、ツールの結果に出るとは限らない。
 * `expanded` は、置き換え・展開（`$(…)`・`$VAR` など）を含む語の、`words` での位置。語の値からは、展開した後の字が分からない。
 * `span` は、語（代入・名前・引数）が並ぶコマンドの字の範囲 `[始め, 終わり)`（UTF-16 の位置。振り向けは含めない）。
 */
export type SimpleCommand = {
  readonly words: readonly string[];
  readonly assigned: number;
  readonly writes: readonly string[];
  readonly piped: boolean;
  readonly hidden: boolean;
  readonly captured: boolean;
  readonly expanded: readonly number[];
  readonly span: readonly [number, number];
};
type ReadResult = { readonly commands: readonly SimpleCommand[]; readonly readable: boolean };
type LastRead = { source: string; plain: string | null; base: ReadResult | null; results: Map<string, ReadResult> };
let lastRead: LastRead | null = null;

function lastEntry(source: string): LastRead {
  if (lastRead?.source !== source) lastRead = { source, plain: null, base: null, results: new Map() };
  return lastRead;
}

/**
 * 引用符とバックスラッシュ（行の続きも）を外した字。読む前の安い絞り込みと、読み切れないコマンドの判定に使う。
 * `cache` が true なら、直前のコマンドの分を使い回す。
 */
export function plainText(source: string, cache = true): string {
  const plain = () => source.replace(/\\\n/g, "").replace(/['"\\]/g, "");
  if (!cache) return plain();
  const entry = lastEntry(source);
  entry.plain ??= plain();
  return entry.plain;
}

/** コマンドを読み、構文木は手放して結果だけを返す。 */
function readOnce(source: string, mark: string): ReadResult {
  const script = parseCommand(source);
  return script === null ? { commands: [], readable: false } : walkCommands(script, mark);
}

/** コマンドの構文木。長さの上限を超えたもの、解析で例外を投げたものは null。 */
function parseCommand(source: string): ParsedScript | null {
  if (source.length > MAX_COMMAND_BYTES || Buffer.byteLength(source, "utf8") > MAX_COMMAND_BYTES) return null;
  try {
    return parse(source);
  } catch {
    return null;
  }
}

function walkCommands(script: ParsedScript, mark: string): ReadResult {
  const commands: SimpleCommand[] = [];
  let readable = true;
  // パイプの最後でないコマンド（出力を次に渡すもの）
  const piped = new Set<SyntaxNode>();
  // 再帰せずに深さ優先でたどる。コマンドは、子（語の中の置き換え）を読んだ後に並べる。`captured` は置き換え（`$( … )`・`<( … )`）の中か
  const stack: Array<{ node: SyntaxNode; captured: boolean } | { emit: Command; captured: boolean }> = [{ node: script, captured: false }];
  try {
    while (stack.length) {
      const item = stack.pop()!;
      if ("emit" in item) {
        const command = commandWords(item.emit, mark, piped.has(item.emit), item.captured);
        if (command.words.length) commands.push(command);
        continue;
      }
      const { node } = item;
      if (node.type === "Pipeline") for (const part of node.commands.slice(0, -1)) piped.add(part);
      // ヒアドキュメントの終わりのマークと、引用符で囲んだマークのヒアドキュメントの内容は読まない。囲まないマークなら、内容の置き換えだけを読む
      if (node.type === "HereDoc") {
        if (node.delimiter && !node.delimiter.quoted) stack.push({ node: node.body, captured: item.captured });
        continue;
      }
      if ((node.type === "CommandExpansion" || node.type === "ProcessSubstitution" || node.type === "ArithmeticCommandExpansion") && node.script === undefined) {
        readable = false;
        continue;
      }
      // 誤りのある入れ子の中へは進まない（深い入れ子を読み続けないため）
      if (node.type === "Script" && node.errors?.length) {
        readable = false;
        if (node !== script) continue;
      }
      if (node.type === "Command") stack.push({ emit: node, captured: item.captured });
      const captured = item.captured || node.type === "CommandExpansion" || node.type === "ProcessSubstitution";
      const children: SyntaxNode[] = [];
      forEachChild(node, (child) => children.push(child));
      for (let i = children.length - 1; i >= 0; i -= 1) stack.push({ node: children[i]!, captured });
    }
  } catch {
    readable = false;
  }
  return { commands, readable };
}

/** 振り向けてもツールの結果に出る行き先。 */
const VISIBLE_TARGETS: ReadonlySet<string> = new Set(["/dev/stdout", "/dev/stderr", "/dev/fd/1", "/dev/fd/2", "/dev/tty"]);

/** 書き出す振り向け。 */
const WRITE_OPERATORS: ReadonlySet<string> = new Set([">", ">>", ">|", "&>", "&>>"]);

/** 単純なコマンドの語（代入・名前・引数）。振り向けは語に入れず、書き出す行き先だけを `writes` に持つ。 */
function commandWords(command: Command, mark: string, piped: boolean, captured: boolean): SimpleCommand {
  const words: string[] = [];
  const writes: string[] = [];
  const expanded: number[] = [];
  let hidden = false;
  let from = -1;
  let to = -1;
  const add = (item: Assignment | Redirection | Word) => {
    if (item.type !== "Redirect") {
      if (from < 0) from = item.pos;
      to = item.end;
    }
    if (item.type === "Word") {
      if (expands(item)) expanded.push(words.length);
      words.push(wordText(item, mark));
    } else if (item.type === "Assignment") words.push(assignmentText(item, mark));
    else if (item.type === "Redirect" && WRITE_OPERATORS.has(item.operator) && item.target) {
      const target = wordText(item.target, mark);
      writes.push(target);
      // 番号のない `>`（標準出力）、`1>`、`&>`（両方）。`2>` などは標準出力を残す。端末や標準の出力・エラーへの振り向けは隠さない
      const stdout = item.operator.startsWith("&") || item.descriptor === undefined || (item.descriptor.type === "FileDescriptor" && item.descriptor.value === 1);
      if (stdout && !VISIBLE_TARGETS.has(target)) hidden = true;
    }
  };
  command.prefix.forEach(add);
  const assigned = words.length;
  if (command.name) add(command.name);
  command.suffix.forEach(add);
  return { words, assigned, writes, piped, hidden, captured, expanded, span: [Math.max(from, 0), Math.max(to, 0)] };
}

function assignmentText(assignment: Assignment, mark: string): string {
  const index = assignment.index ? `[${wordText(assignment.index, mark)}]` : "";
  const value = assignment.value.type === "Word" ? wordText(assignment.value, mark) : `(${assignment.value.elements.map((word) => wordText(word, mark)).join(" ")})`;
  return `${assignment.name}${index}${assignment.append ? "+" : ""}=${value}`;
}

/** 語の、引用符を外した値。置き換えの場所には `mark` を入れる。 */
function wordText(word: Word, mark: string): string {
  return word.parts ? partsText(word.parts, mark) : word.value;
}

/** 語が置き換え・展開（`$(…)`・`` `…` ``・`$VAR`・`${X}`・`$((…))` など）を含むか。 */
function expands(word: Word): boolean {
  const walk = (parts: readonly WordPart[]): boolean =>
    parts.some((part) => {
      if (part.type === "DoubleQuoted" || part.type === "LocaleString") return walk(part.parts);
      return !(part.type === "Literal" || part.type === "SingleQuoted" || part.type === "AnsiCQuoted" || part.type === "Glob");
    });
  return word.parts !== undefined && walk(word.parts);
}

function partsText(parts: readonly WordPart[], mark: string): string {
  let text = "";
  for (const part of parts) {
    if (part.type === "CommandExpansion" || part.type === "ProcessSubstitution") text += mark;
    else if (part.type === "DoubleQuoted" || part.type === "LocaleString") text += partsText(part.parts, mark);
    else if (part.type === "Literal" || part.type === "SingleQuoted" || part.type === "AnsiCQuoted" || part.type === "Glob") text += part.value;
    else text += part.text;
  }
  return text;
}
