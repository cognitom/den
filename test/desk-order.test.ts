// src/ の部品の並び順（#1533）。部品は、並びで自分より前の部品だけを import し、受け取る。
import { expect, test } from "bun:test";
import { readdir } from "node:fs/promises";
import { basename, join, posix } from "node:path";

/**
 * 部品のファイル（`src/desk/` の `*-desk.ts` と、`src/state/` の記録の部品）を、使われる側から順に並べたもの。`Manager` の組み立ても、この順に作る。
 * 部品を足したら、使う部品より後、使われる部品より前に入れる。
 * `manager.ts` は入れない。部品から `manager.ts` への import は、ディレクトリの向き（`FORBIDDEN`）で禁じる。
 */
const ORDER = [
  "core.ts",
  "repo-revs.ts",
  "ongoing-meeting.ts",
  "question-notice.ts",
  "notice-queue.ts",
  "merge-rights.ts",
  "ownership.ts",
  // `state/` の部品をまとめた `State`。`desk/` の部品だけが受け取る
  "state.ts",
  "persona-desk.ts",
  "github-desk.ts",
  "event-desk.ts",
  "power-desk.ts",
  "question-desk.ts",
  "transcript-desk.ts",
  "queue-desk.ts",
  "merge-desk.ts",
  "issue-desk.ts",
  "meeting-desk.ts",
  "canon-desk.ts",
  "repo-desk.ts",
  "signin-desk.ts",
  "emergency-desk.ts",
  "nap-desk.ts",
  "notice-desk.ts",
  "tick-desk.ts",
  "log-filter-desk.ts",
  // コンソールの「コマンドフィルター」の画面のツール。ほかの部品を使わず、`cli.ts` が作る
  "filter-desk.ts",
];

/** ディレクトリの向き（#1536）。それぞれのディレクトリのファイルが import しない、ディレクトリと直下のファイル。`desk/` が使う設定の型 `ManagerOptions` は、`manager-options.ts` から読む（#1540）。 */
const FORBIDDEN: Record<string, string[]> = {
  state: ["desk", "mcp", "api", "web", "manager.ts", "manager-options.ts", "cli.ts"],
  desk: ["mcp", "api", "web", "manager.ts"],
  claude: ["desk", "mcp", "api", "web", "manager.ts", "manager-options.ts", "cli.ts"],
};

const SRC = join(import.meta.dir, "../src");
/** `manager.ts` と部品のファイルのあるディレクトリ。 */
const dirOf = (file: string) => (file === "manager.ts" ? "." : file.endsWith("-desk.ts") ? "desk" : "state");
const read = (file: string) => Bun.file(join(SRC, dirOf(file), file)).text();

/** ファイルの中身から、import している（型だけのもの、`export … from`、`import()` も）ファイルの相対パス。 */
function pathsOf(text: string): string[] {
  return [...text.matchAll(/\b(?:from|import)\s*\(?\s*["'](\.{1,2}\/[\w./-]+\.ts)["']/g)].map((match) => match[1]!);
}

/** ファイルの中身から、import している `src/` のファイルの名前。 */
const importsOf = (text: string) => pathsOf(text).map((path) => basename(path));

/** `src/` の `file`（`desk/nap-desk.ts` など）の、向きに合わない import。 */
function crossing(file: string, text: string): string[] {
  const banned = FORBIDDEN[file.split("/")[0]!] ?? [];
  return pathsOf(text)
    .map((path) => posix.join(posix.dirname(file), path))
    .filter((target) => banned.includes(target.split("/")[0]!))
    .map((target) => `${file} が、向きに合わない ${target} を import しています`);
}

/** `file` の、並びで後ろの部品への import。 */
function backward(file: string, text: string): string[] {
  const at = ORDER.indexOf(file);
  return importsOf(text)
    .filter((target) => ORDER.indexOf(target) > at)
    .map((target) => `${file} が、並びで後ろの ${target} を import しています`);
}

test("部品は、並びで後ろの部品を import しない（型も）", async () => {
  const found: string[] = [];
  let seen = 0;
  for (const file of ORDER) {
    const text = await read(file);
    seen += importsOf(text).filter((target) => ORDER.includes(target)).length;
    found.push(...backward(file, text));
  }
  expect(found).toEqual([]);
  // 読み取りが壊れて、何も見ないまま通ることがないように
  expect(seen).toBeGreaterThan(ORDER.length);
});

test("src/ の *-desk.ts は、すべて並びに入っている", async () => {
  const desks = (await readdir(SRC, { recursive: true })).map((file) => basename(file)).filter((file) => file.endsWith("-desk.ts"));
  expect(desks.filter((file) => !ORDER.includes(file))).toEqual([]);
});

test("state/ は desk/・mcp/・api/・web/ と manager.ts・manager-options.ts・cli.ts を、desk/ は mcp/・api/・web/ と manager.ts を、claude/ は desk/・mcp/・api/・web/ と manager.ts・manager-options.ts・cli.ts を import しない（型も）", async () => {
  const found: string[] = [];
  for (const dir of Object.keys(FORBIDDEN)) {
    const files = (await readdir(join(SRC, dir), { recursive: true })).filter((file) => file.endsWith(".ts"));
    expect(files.length).toBeGreaterThan(0);
    for (const file of files) found.push(...crossing(`${dir}/${file}`, await Bun.file(join(SRC, dir, file)).text()));
  }
  expect(found).toEqual([]);
});

test("ディレクトリの向きに合わない import を見つける。合うものと、desk/ から manager-options.ts への import は通す", () => {
  expect(crossing("state/store.ts", 'import type { Manager } from "../manager.ts";\nimport "../cli.ts";\nimport { Claude } from "../claude/claude.ts";')).toEqual([
    "state/store.ts が、向きに合わない manager.ts を import しています",
    "state/store.ts が、向きに合わない cli.ts を import しています",
  ]);
  expect(crossing("state/store.ts", 'import type { NapDesk } from "../desk/nap-desk.ts";')).toEqual(["state/store.ts が、向きに合わない desk/nap-desk.ts を import しています"]);
  expect(crossing("desk/nap-desk.ts", 'export { callTool } from "../mcp/tools.ts";')).toEqual(["desk/nap-desk.ts が、向きに合わない mcp/tools.ts を import しています"]);
  expect(crossing("desk/nap-desk.ts", 'import type { Manager } from "../manager.ts";')).toEqual(["desk/nap-desk.ts が、向きに合わない manager.ts を import しています"]);
  expect(crossing("claude/signin.ts", 'import type { ManagerOptions } from "../manager-options.ts";\nimport { claudeEnv } from "./claude.ts";\nimport { DenError } from "../state/errors.ts";')).toEqual([
    "claude/signin.ts が、向きに合わない manager-options.ts を import しています",
  ]);
  expect(crossing("desk/nap-desk.ts", 'import { Store } from "../state/store.ts";\nimport type { ManagerOptions } from "../manager-options.ts";\nimport { TRUSTED } from "./event-desk.ts";')).toEqual([]);
});

test("逆向きの import は、どの書き方でも見つける。前の部品と、並びにないファイルへの import は通す", () => {
  const why = ["persona-desk.ts が、並びで後ろの tick-desk.ts を import しています"];
  for (const line of [
    'import { TickDesk } from "./tick-desk.ts";',
    'import type { TickDesk } from "./tick-desk.ts";',
    'import {\n  type TickDesk,\n} from "./tick-desk.ts";',
    'import "./tick-desk.ts";',
    'export { TickDesk } from "./tick-desk.ts";',
    'type Tick = import("./tick-desk.ts").TickDesk;',
  ]) {
    expect(backward("persona-desk.ts", line)).toEqual(why);
  }
  expect(backward("persona-desk.ts", 'import type { Core } from "./core.ts";\nimport type { ManagerOptions } from "../manager-options.ts";\nimport { Signal } from "./signal.ts";')).toEqual([]);
});

test("Manager は部品を並びの順に作り、作る前の部品をどこにも渡さない（関数で包んだものも）", async () => {
  const manager = await read("manager.ts");
  // `Manager` は、`state/` の部品を `createState` で先にまとめて作る
  const state = await read("state.ts");
  const body = state.slice(state.indexOf("export function createState(")) + manager.slice(manager.indexOf("  constructor("), manager.indexOf("\n  }\n", manager.indexOf("  constructor(")));
  const made: Array<{ file: string; at: number }> = [];
  const early: string[] = [];
  for (const file of ORDER) {
    for (const [, name] of (await read(file)).matchAll(/^export class (\w+)/gm)) {
      const found = new RegExp(`(this\\.\\w+|const \\w+) = new ${name}\\(`).exec(body);
      if (!found) continue;
      made.push({ file, at: found.index });
      const first = body.search(new RegExp(`\\b${found[1]!.replace("const ", "").replace(".", "\\.")}\\b`));
      if (first < found.index) early.push(`${name} を、作る前に使っています`);
    }
  }
  expect(made.toSorted((a, b) => a.at - b.at).map((row) => row.file)).toEqual(made.map((row) => row.file));
  expect(early).toEqual([]);
  // `question-notice.ts` は関数だけ、`state.ts` は型と関数だけ、`filter-desk.ts` は `cli.ts` が作る
  expect(ORDER.filter((file) => !made.some((row) => row.file === file))).toEqual(["question-notice.ts", "state.ts", "filter-desk.ts"]);
});
