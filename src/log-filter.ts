/**
 * ログフィルター（#748）。ツールとスキルの記録を、den の既定と利用者の選択（`~/.config/den/log.switch`。形は `switch-file.ts`）で出す・出さないを決める。
 * - 既定は den がその場で決める（ファイルに書かない）。読むだけのツールは出さず、ほかのツールとスキルは出す。
 * - den は `log.switch` の inode・更新時刻・大きさを見て読み直す。読めないときは、前に読めた内容を使う。
 * - コンソールのツール（`list_log_filter`・`set_log_filter`）は、一覧を返し、1 つの名前を on・off・既定に戻す。
 */

import { readFileSync, statSync } from "node:fs";
import { DenError } from "./errors.ts";
import { userRulesDir } from "./rules.ts";
import { type Choice as LogChoice, type Choices as LogChoices, parseSwitch, SwitchFile, switchPath } from "./switch-file.ts";
import { type ToolName, type ToolNameKind, toolUseOf, useEvent } from "./uses.ts";

export type { LogChoice, LogChoices };

/** 名前だけで読むだけと決めるツール。 */
const READ_ONLY: ReadonlySet<string> = new Set(["Read", "Grep", "Glob", "ToolSearch", "ListAgents", "ReadNotifications", "TaskList", "TaskGet", "Monitor"]);
/**
 * 名前（MCP のツールはツールの部分）がこれに合うツールは読むだけ。`list`・`get`・`read`・`search` で始まり、次が `_`・`-`・大文字・終わりのどれか
 * （`list_issues`・`get-page`・`getJiraIssue`・`read`。`listing`・`reader` は合わない）。
 */
const READ_ONLY_NAME = /^(list|get|read|search)([_-]|[A-Z]|$)/;

/** ファイルに書く名前。ツールはツールの名前、MCP のツールは `mcp__<サーバー>__<ツール>`、スキルはスキルの名前。 */
export function filterName(name: ToolName): string {
  return name.kind === "mcp" ? `mcp__${name.server}__${name.name}` : name.name;
}

/** den の既定で出すか。読むだけのツールは出さず、ほかのツールとスキルは出す。 */
export function shownByDefault(name: ToolName): boolean {
  if (name.kind === "skill") return true;
  if (name.kind === "tool" && READ_ONLY.has(name.name)) return false;
  return !READ_ONLY_NAME.test(name.name);
}

/** 今出すか。選択があればそれに従い、なければ既定に従う。 */
export function shown(name: ToolName, choices: LogChoices): boolean {
  const choice = choices.get(filterName(name));
  return choice === undefined ? shownByDefault(name) : choice === "on";
}

/** 読んだ `log.switch`。`stamp` は inode と更新時刻と大きさ（ないときは `none`）。コンソールのツールは置き換えて書くので、書くたびに inode が替わる。 */
let current: { path: string; stamp: string; choices: LogChoices } | null = null;

/** 今の選択。`log.switch` の更新時刻を見て、変わっていれば読み直す。ないときは選択なし。読めないときは、前に読めた内容を使う。 */
export function currentLogFilter(dir: string = userRulesDir()): LogChoices {
  const path = switchPath(dir, "log");
  let stamp: string;
  try {
    const info = statSync(path);
    stamp = `${info.ino}:${info.mtimeMs}:${info.size}`;
  } catch (error) {
    if ((error as { code?: unknown }).code !== "ENOENT") return current?.path === path ? current.choices : new Map();
    stamp = "none";
  }
  if (current?.path === path && current.stamp === stamp) return current.choices;
  if (stamp === "none") {
    current = { path, stamp, choices: new Map() };
    return current.choices;
  }
  try {
    current = { path, stamp, choices: parseSwitch(readFileSync(path, "utf8")) };
  } catch {
    // 読めなければ、前に読めた内容を使う（次に呼ばれたときに読み直す）
    return current?.path === path ? current.choices : new Map();
  }
  return current.choices;
}

/** `set_log_filter` で選べる値。`default` は行を消して既定に戻す。 */
const CHOICES = ["on", "off", "default"] as const;

/** `list_log_filter` の 1 行。`toggleable` は切り替えられるか（Bash と SendMessage は false）。 */
export type LogFilterRow = {
  name: string;
  kind: ToolNameKind;
  server: string | null;
  default: LogChoice;
  choice: LogChoice | null;
  shown: boolean;
  example: string;
  toggleable: boolean;
};

/** 記録の文の例の、作業ディレクトリ。 */
const EXAMPLE_CWD = "/work";

/** 記録の文の例の、ホームディレクトリ（den を動かす利用者のホームによらず、例を同じにする）。 */
const EXAMPLE_HOME = "/home/me";

/** 表のツールの、例の入力。 */
const EXAMPLE_INPUTS: Readonly<Record<string, Record<string, unknown>>> = {
  Agent: { description: "テストを直す" },
  Task: { description: "テストを直す" },
  Artifact: { title: "週の報告" },
  SendUserFile: { files: ["report.md"] },
  AskUserQuestion: { questions: [{ question: "どちらで進めますか" }] },
  Edit: { file_path: `${EXAMPLE_CWD}/panel/home.js` },
  NotebookEdit: { notebook_path: `${EXAMPLE_CWD}/notes/plan.ipynb` },
  Write: { file_path: `${EXAMPLE_CWD}/panel/home.js` },
  Monitor: { description: "CI の結果" },
  WebFetch: { url: "https://example.com/docs" },
  WebSearch: { query: "bun test" },
};

/** 記録の文の例（表の文に例の値を入れたもの）。 */
export function exampleText(name: ToolName): string {
  const tool = name.kind === "skill" ? "Skill" : filterName(name);
  const input = name.kind === "skill" ? { skill: name.name } : (EXAMPLE_INPUTS[tool] ?? {});
  const use = toolUseOf(tool, input, EXAMPLE_CWD, EXAMPLE_HOME);
  return use === null ? filterName(name) : useEvent(use, false).text;
}

/** 切り替えられない行（ほかの仕組みが出すツール）。 */
const FIXED_ROWS: readonly LogFilterRow[] = [
  { name: "Bash", kind: "tool", server: null, default: "on", choice: null, shown: true, example: "PR #85 を作成", toggleable: false },
  { name: "SendMessage", kind: "tool", server: null, default: "on", choice: null, shown: true, example: "den にメッセージ", toggleable: false },
];

/** 一覧の 1 行。 */
export function filterRow(name: ToolName, choices: LogChoices): LogFilterRow {
  const key = filterName(name);
  return {
    name: key,
    kind: name.kind,
    server: name.server,
    default: shownByDefault(name) ? "on" : "off",
    choice: choices.get(key) ?? null,
    shown: shown(name, choices),
    example: exampleText(name),
    toggleable: true,
  };
}

export type LogFilterDeskOptions = {
  /** 設定のディレクトリ（`~/.config/den`）。 */
  configDir: string;
};

/** コンソールのツール（`list_log_filter`・`set_log_filter`）の内容。 */
export class LogFilterDesk {
  readonly configDir: string;
  private readonly file: SwitchFile;

  constructor(options: LogFilterDeskOptions) {
    this.configDir = options.configDir;
    this.file = new SwitchFile(switchPath(this.configDir, "log"));
  }

  /** 今の選択。 */
  choices(): LogChoices {
    return currentLogFilter(this.configDir);
  }

  /** 一覧（切り替えられない行、見つけた順のツールとスキル）。 */
  rows(names: readonly ToolName[]): LogFilterRow[] {
    const choices = this.choices();
    return [...FIXED_ROWS, ...names.map((name) => filterRow(name, choices))];
  }

  /** 名前 `name` を on・off・既定（`default`）にする。Bash と SendMessage は invalid。 */
  async set(name: unknown, choice: unknown): Promise<{ name: string; choice: LogChoice | null }> {
    if (typeof name !== "string" || !/^[A-Za-z0-9_.:-]{1,200}$/.test(name)) throw new DenError("invalid", "name はツールかスキルの名前です");
    if (typeof choice !== "string" || !(CHOICES as readonly string[]).includes(choice)) throw new DenError("invalid", "choice は on・off・default のどれかです");
    if (FIXED_ROWS.some((row) => row.name === name)) throw new DenError("invalid", `${name} は切り替えられません`);
    const next = choice === "default" ? null : (choice as LogChoice);
    await this.file.set(name, next);
    return { name, choice: next };
  }
}
