/**
 * コマンドフィルターのコマンド。`den filter`（ルールの一覧）、`den filter --check`（例の一覧のすべての例を確かめる）、
 * `den filter build [--user] [--all] [--rounds <n>]`（例の一覧から TOML を作らせる）。
 */

import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import bundledExamples from "../../rules/filter.md" with { type: "text" };
import type { PrintExec } from "../claude/claude.ts";
import { filterPath } from "./filter-files.ts";
import { readOptional as readText } from "../config/fs-util.ts";
import { SWITCH_FILES, switchPath } from "./switch-file.ts";
import { buildRules, type HelpRun } from "./rules-build.ts";
import { checkExamples, type ExampleFailure, type ExampleProblem, exampleProblemText, parseExamples } from "./rules-md.ts";
import { BUNDLED_RULES, errorText, loadRules, type OffList, parseOffList, type RuleContext, type RuleProblem, type RuleSet, type UserRules } from "./rules.ts";

/** 付いてくる例の一覧。 */
export const BUNDLED_EXAMPLES: string = bundledExamples;

export const RULES_USAGE = "den filter [--check]\nden filter build [--user] [--all] [--rounds <n>]";

/**
 * 利用者に見せる呼び名。den に付いてくるルールは「標準フィルター」、利用者の例の一覧から作ったルールは「カスタムフィルター」。
 * ルール 1 件を「フィルター」と数える。
 */
export const FILTER_NAMES = { bundled: "標準フィルター", user: "カスタムフィルター" } as const;

/** ルールのファイルの問題の 1 行（`den filter`・`den doctor` が出す）。 */
export function ruleProblemText(problem: RuleProblem): string {
  return `${FILTER_NAMES[problem.origin === "user" ? "user" : "bundled"]}: ${problem.message}`;
}

/** 標準フィルターとカスタムフィルターの件数の 1 行（`den filter`・`den doctor` が出す）。 */
export function filterCountText(set: RuleSet): string {
  const user = set.rules.filter((rule) => rule.origin === "user").length;
  const off = set.off.size ? `（ほかに OFF ${set.off.size} 件）` : "";
  return `${FILTER_NAMES.bundled} ${set.rules.length - user} 件${off}、${FILTER_NAMES.user} ${user} 件`;
}

export type RulesOptions = {
  /** 利用者のルールのディレクトリ（`~/.config/den`）。 */
  configDir: string;
  /** den のリポジトリ（付いてくるルールを作るときの `rules/` のある場所）。開発中（`DEN_DEV=1`）の `DEN_REPO_DIR`。なければ付いてくるルールは作らない。 */
  repoDir?: string;
  /** 開発中のフラグの問題（`DEN_REPO_DIR` が絶対パスでないなど）。付いてくるルールを作れない理由として出す。 */
  devProblems?: string[];
  out: (text: string) => void;
  err: (text: string) => void;
  print?: PrintExec;
  help?: HelpRun;
};

/**
 * 利用者のルールのファイルを読み、付いてくるルールと合わせる。読めないファイル（権限がないなど）は、ルールの問題にする。
 * `userToml` はルールのファイルがあるか（読めなくても空の字）。
 */
export async function readRuleSet(configDir: string): Promise<{ set: RuleSet; userExamples: string | null; userToml: string | null }> {
  const path = filterPath(configDir, "rules");
  const examplesPath = filterPath(configDir, "examples");
  let user: UserRules | null = null;
  let userToml: string | null = null;
  try {
    userToml = await readText(path);
    if (userToml !== null) user = { source: userToml, path };
  } catch (error) {
    userToml = "";
    user = { path, error: errorText(error) };
  }
  let userExamples: string | null = null;
  let examplesError: string | null = null;
  try {
    userExamples = await readText(examplesPath);
  } catch (error) {
    examplesError = errorText(error);
  }
  const set = loadRules(BUNDLED_RULES, user, await readOffList(configDir));
  if (examplesError !== null) set.problems.push({ origin: "user", message: `${examplesPath} を読めません（${examplesError}）` });
  return { set, userExamples, userToml };
}

/** OFF にした標準フィルターの一覧（`command.switch`）を読む。なければ null。 */
export async function readOffList(configDir: string): Promise<OffList | null> {
  const path = switchPath(configDir, "command");
  try {
    const text = await readText(path);
    return text === null ? null : { ids: parseOffList(text), path };
  } catch (error) {
    return { path, error: errorText(error) };
  }
}

/** `command.switch` で off にあるのに標準フィルターにない `:id` の 1 行（`den filter`・`den doctor` が出す）。なければ null。 */
export function unknownOffText(set: RuleSet, path: string = set.offPath ?? SWITCH_FILES.command): string | null {
  if (!set.unknownOff.length) return null;
  return `${path} の ${set.unknownOff.map((id) => `:${id}`).join("、")} は${FILTER_NAMES.bundled}にありません`;
}

/** 例の一覧ごとの、確かめた結果。`problems` は例の一覧の問題（読めない見出しなど）。 */
export type CheckReport = { list: (typeof FILTER_NAMES)[keyof typeof FILTER_NAMES]; count: number; failures: ExampleFailure[]; problems: ExampleProblem[] };

/** 1 つの例の一覧を読み、すべての例を確かめる。 */
export function checkList(list: CheckReport["list"], markdown: string, set: RuleSet, context: RuleContext): CheckReport {
  const parsed = parseExamples(markdown);
  return { list, ...checkExamples(parsed, set, context), problems: parsed.problems };
}

let bundledOnly: RuleSet | null = null;

/** 付いてくる例の一覧は付いてくるルールだけで、利用者の例の一覧（あれば）は `set` のルールのすべてで、すべての例を確かめる。 */
export function checkAll(set: RuleSet, userExamples: string | null): CheckReport[] {
  bundledOnly ??= loadRules(BUNDLED_RULES, null);
  const reports: CheckReport[] = [checkList(FILTER_NAMES.bundled, BUNDLED_EXAMPLES, bundledOnly, bundledOnly.context)];
  if (userExamples !== null) reports.push(checkList(FILTER_NAMES.user, userExamples, set, set.userContext ?? set.context));
  return reports;
}

/** 例の一覧の問題を、一覧ごとに 1 行で出す。 */
function reportProblems(reports: readonly CheckReport[], err: (text: string) => void): boolean {
  for (const report of reports) if (report.problems.length) err(`${report.list}のフィルター定義: ${exampleProblemText(report.problems)}`);
  return reports.some((report) => report.problems.length > 0);
}

/** 表のセルの字（縦棒と改行を逃がす）。 */
function cell(text: string): string {
  return text.replaceAll("|", "\\|").replaceAll("\n", "⏎");
}

function table(head: readonly string[], rows: ReadonlyArray<readonly string[]>): string {
  return [`| ${head.join(" | ")} |`, `|${head.map(() => "---").join("|")}|`, ...rows.map((row) => `| ${row.map(cell).join(" | ")} |`)].join("\n");
}

/** ルールの一覧の表（種類（標準・カスタム）、:id、記録の文、タグ）。 */
export function rulesTable(set: RuleSet): string {
  const rows = set.rules.map((rule) => {
    const text = rule.text.length ? rule.text.join(" / ") : rule.suffix ? `（${rule.extends.map((id) => `:${id}`).join("・")} の文）${rule.suffix}` : "";
    return [rule.origin === "bundled" ? "標準" : "カスタム", `:${rule.id}`, text, rule.tags.join(", ")];
  });
  return table(["種類", ":id", "記録のテキスト", "タグ"], rows);
}

/** 外れた例の表。 */
export function failuresTable(reports: readonly CheckReport[]): string {
  const rows = reports.flatMap((report) =>
    report.failures.map((failure) => [report.list, String(failure.line), failure.wrapper ? `ラッパー ${failure.id}` : `:${failure.id}`, failure.command, failure.expected.join(" / ") || "（マッチしない）", failure.actual.join(" / ") || "（なし）", failure.reason]),
  );
  return table(["一覧", "行", ":id", "コマンド", "見出しのテキスト", "出力したテキスト", "理由"], rows);
}

function summary(reports: readonly CheckReport[]): string {
  return reports.map((report) => `${report.list}の例 ${report.count} 件のうち、検証エラー ${report.failures.length} 件`).join("、");
}

/** `den filter …` を走らせる。外れた例や読めないファイルがあれば 1、使い方の誤りは 2。 */
export async function runRules(args: string[], options: RulesOptions): Promise<number> {
  if (args[0] === "build") return runBuild(args.slice(1), options);
  const unknown = args.find((arg) => arg !== "--check");
  if (unknown) {
    options.err(`知らないオプションです: ${unknown}\n使い方:\n${RULES_USAGE}`);
    return 2;
  }
  const { set, userExamples } = await readRuleSet(options.configDir);
  for (const problem of set.problems) options.err(ruleProblemText(problem));
  const unknownOff = unknownOffText(set);
  if (unknownOff !== null) options.err(`${FILTER_NAMES.bundled}: ${unknownOff}`);
  const broken = set.problems.length > 0 || unknownOff !== null;
  if (!args.includes("--check")) {
    options.out(rulesTable(set));
    options.out(filterCountText(set));
    if (set.off.size) options.out(`OFF: ${[...set.off].map((id) => `:${id}`).join("、")}`);
    return broken ? 1 : 0;
  }
  const reports = checkAll(set, userExamples);
  const listBroken = reportProblems(reports, options.err);
  const failed = reports.some((report) => report.failures.length > 0);
  if (failed) options.out(failuresTable(reports));
  options.out(summary(reports));
  return failed || listBroken || broken ? 1 : 0;
}

async function runBuild(args: string[], options: RulesOptions): Promise<number> {
  let user = false;
  let all = false;
  let rounds = 1;
  for (let at = 0; at < args.length; at += 1) {
    const arg = args[at]!;
    if (arg === "--user") user = true;
    else if (arg === "--all") all = true;
    else if (arg === "--rounds" || arg.startsWith("--rounds=")) {
      const value = arg.includes("=") ? arg.slice("--rounds=".length) : args[(at += 1)];
      rounds = Number(value);
      if (!Number.isInteger(rounds) || rounds < 1) {
        options.err(`--rounds は 1 以上の整数です: ${value ?? ""}`);
        return 2;
      }
    } else {
      options.err(`知らないオプションです: ${arg}\n使い方:\n${RULES_USAGE}`);
      return 2;
    }
  }
  const dir = user ? options.configDir : options.repoDir ? join(options.repoDir, "rules") : null;
  if (dir === null) {
    const problems = options.devProblems ?? [];
    options.err(
      problems.length
        ? `${FILTER_NAMES.bundled}を作れません: ${problems.join("; ")}`
        : `${FILTER_NAMES.bundled}を作るのは開発中だけです。DEN_DEV=1 と DEN_REPO_DIR（den のリポジトリ）を付けて実行してください。${FILTER_NAMES.user}なら --user を付けます`,
    );
    return 1;
  }
  const examplesPath = filterPath(dir, "examples");
  const tomlPath = filterPath(dir, "rules");
  const examples = await readText(examplesPath);
  if (examples === null) {
    options.err(`フィルター定義がありません: ${examplesPath}`);
    return 1;
  }
  // 読めない見出しがあれば、その見出しのルールを落とさないよう、何も作らずに止める
  const { problems } = parseExamples(examples);
  if (problems.length) {
    options.err(`${examplesPath}: ${exampleProblemText(problems)}\nフィルター定義を直してから実行し直してください。何も書き出していません`);
    return 1;
  }
  const off = user ? await readOffList(dir) : null;
  const result = await buildRules({ examples, current: await readText(tomlPath), user, off, all, rounds, print: options.print, help: options.help, log: options.err });
  if (result.toml === null) {
    options.err("読めるルールを作れませんでした。何も書き出していません");
    return 1;
  }
  await mkdir(dir, { recursive: true });
  await Bun.write(tomlPath, result.toml);
  // 判定の理由を、ルールのファイルの隣に残す（最後に作ったときの分）
  await Bun.write(filterPath(dir, "judge"), result.judgments.map((judgment) => JSON.stringify(judgment)).join("\n") + (result.judgments.length ? "\n" : ""));
  options.err(`書き出しました: ${tomlPath}`);
  const set = user ? loadRules(BUNDLED_RULES, { source: result.toml, path: tomlPath }, off) : loadRules(result.toml, null);
  for (const problem of set.problems) options.err(ruleProblemText(problem));
  const unknownOff = unknownOffText(set);
  if (unknownOff !== null) options.err(`${FILTER_NAMES.bundled}: ${unknownOff}`);
  const reports = [user ? checkList(FILTER_NAMES.user, examples, set, set.userContext ?? set.context) : checkList(FILTER_NAMES.bundled, examples, set, set.context)];
  const failed = reports.some((report) => report.failures.length > 0);
  if (failed) options.out(failuresTable(reports));
  options.out(summary(reports));
  return failed || unknownOff !== null ? 1 : 0;
}
