import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LogFilterDesk } from "../src/desk/log-filter-desk.ts";
import { currentLogFilter, exampleText, filterName, shown, shownByDefault } from "../src/filter/log-filter.ts";
import { parseSwitch as parseLogFilter, rewriteSwitch as rewriteLogFilter } from "../src/filter/switch-file.ts";
import type { State } from "../src/state/state.ts";
import { TalkReader } from "../src/transcript/talk.ts";
import type { ToolName } from "../src/transcript/uses.ts";

let dir: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "den-log-filter-"));
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

const tool = (name: string): ToolName => ({ name, kind: "tool", server: null });
const mcp = (server: string, name: string): ToolName => ({ name, kind: "mcp", server });
const skill = (name: string): ToolName => ({ name, kind: "skill", server: null });

test("既定: 読むだけのツールは出さず、ほかのツールとスキルは出す", () => {
  for (const name of ["Read", "Grep", "Glob", "ToolSearch", "ListAgents", "ReadNotifications", "TaskList", "TaskGet", "Monitor", "list_repos", "get_x", "read_file", "search_code", "read", "search"]) {
    expect(shownByDefault(tool(name))).toBe(false);
  }
  for (const name of ["list_issues", "get_issue", "read", "search", "search_docs", "getJiraIssue", "listPages", "readFile", "searchCode", "get-page", "list"]) {
    expect(shownByDefault(mcp("github", name))).toBe(false);
  }
  for (const name of ["Edit", "Write", "Agent", "WebFetch", "Skill", "reader", "listing", "researcher", "getter", "readme", "searchable"]) expect(shownByDefault(tool(name))).toBe(true);
  for (const name of ["create_issue", "send", "GetIssue", "forget_x"]) expect(shownByDefault(mcp("github", name))).toBe(true);
  expect(shownByDefault(mcp("example", "send"))).toBe(true);
  // MCP のツールはツールの部分で見る（サーバーの名前が read_ で始まっても出す）
  expect(shownByDefault(mcp("read_server", "send"))).toBe(true);
  // スキルは名前によらず出す
  expect(shownByDefault(skill("list_things"))).toBe(true);
  expect(shownByDefault(skill("Read"))).toBe(true);
});

test("log.switch は 1 行に on か off と名前。# から後ろと空の行は読まず、同じ名前は後の行を使う", () => {
  const choices = parseLogFilter("# 読むだけだが出す\non Read\n\n# 出さない\noff Edit  # うるさい\noff mcp__example__send\noff engineering:code-review\nmaybe Write\non\non Grep x\noff Read\n");
  expect([...choices]).toEqual([
    ["Read", "off"],
    ["Edit", "off"],
    ["mcp__example__send", "off"],
    ["engineering:code-review", "off"],
  ]);
  expect(filterName(mcp("example", "send"))).toBe("mcp__example__send");
  expect(shown(mcp("example", "send"), choices)).toBe(false);
  expect(shown(skill("engineering:code-review"), choices)).toBe(false);
  expect(shown(tool("Write"), choices)).toBe(true);
  expect(shown(tool("Grep"), choices)).toBe(false);
  // 頭の : を外すのは command.switch だけ
  expect([...parseLogFilter("off :x\non x\n")]).toEqual([[":x", "off"], ["x", "on"]]);
  expect(rewriteLogFilter("off :x\n", "x", "on")).toBe("off :x\non x\n");
});

const call = (id: string, name: string, input: object) => JSON.stringify({ type: "assistant", timestamp: "2026-11-26T00:00:00.000Z", message: { content: [{ type: "tool_use", id, name, input }] } });
const result = (id: string) => JSON.stringify({ type: "user", timestamp: "2026-11-26T00:00:01.000Z", message: { content: [{ type: "tool_result", tool_use_id: id, content: "中身" }] } });

/** 読み手で、Read と Edit を呼んで結果を返したときの、ツールの記録の文と、結果を待っている呼び出し。 */
function readWith(text: string | null): { used: string[]; pending: string[] } {
  const reader = new TalkReader(undefined, undefined, undefined, parseLogFilter(text ?? ""));
  reader.read(call("t1", "Read", { file_path: "/w/a.ts" }));
  reader.read(call("t2", "Edit", { file_path: "/w/a.ts" }));
  const pending = Object.keys(reader.pending().uses);
  reader.read(result("t1"));
  reader.read(result("t2"));
  const items = reader.take().items;
  return {
    used: items.flatMap((item) => (item.kind === "used" && item.use.tool === "use" ? [item.use.text] : [])),
    pending: [...pending, ...items.flatMap((item) => (item.kind === "named" ? [`named:${item.name.name}`] : []))],
  };
}

test("既定で Read は出ず Edit が出る。log.switch に on Read・off Edit を書くと逆になる。出さない呼び出しは結果を待たず、名前は取得し続ける", () => {
  expect(readWith(null)).toEqual({ used: ["/w/a.ts を編集した"], pending: ["t2", "named:Read", "named:Edit"] });
  expect(readWith("on Read\noff Edit\n")).toEqual({ used: ["Read"], pending: ["t1", "named:Read", "named:Edit"] });
  expect(readWith("on Read\r\noff Edit\r\n")).toEqual({ used: ["Read"], pending: ["t1", "named:Read", "named:Edit"] });
});

test("一覧に取得できない名前（200 字を超えるツールの名前）の呼び出しは、記録にせず、結果も待たない", () => {
  const reader = new TalkReader(undefined, undefined, undefined, new Map());
  const long = `X${"y".repeat(200)}`;
  reader.read(call("t1", long, {}));
  expect(Object.keys(reader.pending().uses)).toEqual([]);
  reader.read(result("t1"));
  expect(reader.take().items).toEqual([]);
});

test("CRLF の log.switch は、CRLF のまま書き戻す", () => {
  expect([...parseLogFilter("on Read\r\n# メモ\r\noff Edit # うるさい\r\n")]).toEqual([
    ["Read", "on"],
    ["Edit", "off"],
  ]);
  expect(rewriteLogFilter("on Read\r\noff Edit # うるさい\r\n", "Edit", "on")).toBe("on Read\r\non Edit # うるさい\r\n");
  expect(rewriteLogFilter("on Read\r\n", "Grep", "off")).toBe("on Read\r\noff Grep\r\n");
  expect(rewriteLogFilter("on Read\r\noff Edit\r\n", "Read", null)).toBe("off Edit\r\n");
});

test("den は log.switch の更新時刻を見て読み直す。ないときは選択なし、読めないときは前に読めた内容を使う", async () => {
  const path = join(dir, "log.switch");
  expect([...currentLogFilter(dir)]).toEqual([]);
  await writeFile(path, "on Read\n");
  expect([...currentLogFilter(dir)]).toEqual([["Read", "on"]]);
  await writeFile(path, "off Edit\n");
  await utimes(path, new Date(), new Date(Date.now() + 5_000));
  expect([...currentLogFilter(dir)]).toEqual([["Edit", "off"]]);
  // 読めない（ディレクトリ）なら前の内容
  await rm(path);
  await mkdir(path);
  expect([...currentLogFilter(dir)]).toEqual([["Edit", "off"]]);
  await rm(path, { recursive: true });
  expect([...currentLogFilter(dir)]).toEqual([]);
});

test("その名前の行を 1 行だけにし、既定に戻すと行を消す。ほかの行とコメントは残す", () => {
  const text = "# 読むだけだが出す\non Read\n# 出さない\noff Edit\non Edit # 後の行\n";
  expect(rewriteLogFilter(text, "Edit", "off")).toBe("# 読むだけだが出す\non Read\n# 出さない\noff Edit\n");
  expect(rewriteLogFilter(text, "Edit", null)).toBe("# 読むだけだが出す\non Read\n# 出さない\n");
  expect(rewriteLogFilter(text, "Grep", "on")).toBe(`${text}on Grep\n`);
  expect(rewriteLogFilter("", "Read", "on")).toBe("on Read\n");
  expect(rewriteLogFilter("on Read", "Read", null)).toBe("");
  expect(rewriteLogFilter("# だけ", "Read", "off")).toBe("# だけ\noff Read\n");
  // 書き換える行の # から後ろは残す
  expect(rewriteLogFilter("off Edit  # うるさい\non Read\n", "Edit", "on")).toBe("on Edit  # うるさい\non Read\n");
  expect(rewriteLogFilter("off Edit#うるさい\n", "Edit", "off")).toBe("off Edit#うるさい\n");
});

/** 見つけた名前が `names` の、コンソールのツールの部品。 */
const deskOf = (configDir: string, names: ToolName[] = []) =>
  new LogFilterDesk({ state: { core: { events: { toolsState: () => null, toolNames: () => names } } } as unknown as State, configDir });

test("同じ大きさ・同じ更新時刻に書き換えても、コンソールのツールで置き換えれば読み直す", async () => {
  const desk = deskOf(dir);
  const path = join(dir, "log.switch");
  await desk.set("Read", "on");
  const at = new Date("2026-11-26T00:00:00Z");
  await utimes(path, at, at);
  expect([...currentLogFilter(dir)]).toEqual([["Read", "on"]]);
  await desk.set("Read", "off");
  await utimes(path, at, at);
  expect([...currentLogFilter(dir)]).toEqual([["Read", "off"]]);
});

test("コンソールのツールで切り替えると、log.switch の行が書き換わり、一覧の選択と今出すかも変わる", async () => {
  const desk = deskOf(join(dir, "config"), [tool("Read"), tool("Edit"), mcp("example", "send"), skill("engineering:code-review")]);
  const rowsOf = () => desk.list().tools.map(({ name, default: base, choice, shown, toggleable }) => [name, base, choice, shown, toggleable]);
  expect(rowsOf()).toEqual([
    ["Bash", "on", null, true, false],
    ["SendMessage", "on", null, true, false],
    ["Read", "off", null, false, true],
    ["Edit", "on", null, true, true],
    ["mcp__example__send", "on", null, true, true],
    ["engineering:code-review", "on", null, true, true],
  ]);
  expect(await desk.set("Read", "on")).toEqual({ name: "Read", choice: "on" });
  expect(await desk.set("Edit", "off")).toEqual({ name: "Edit", choice: "off" });
  const path = join(dir, "config", "log.switch");
  expect(await readFile(path, "utf8")).toBe("on Read\noff Edit\n");
  expect(rowsOf().slice(2, 4)).toEqual([
    ["Read", "off", "on", true, true],
    ["Edit", "on", "off", false, true],
  ]);
  await writeFile(path, "# メモ\non Read\noff Edit\n");
  expect(await desk.set("Read", "default")).toEqual({ name: "Read", choice: null });
  expect(await readFile(path, "utf8")).toBe("# メモ\noff Edit\n");
  await expect(desk.set("Bash", "off")).rejects.toMatchObject({ code: "invalid" });
  await expect(desk.set("Read", "maybe")).rejects.toMatchObject({ code: "invalid" });
  await expect(desk.set("bad name", "on")).rejects.toMatchObject({ code: "invalid" });
});

test("記録の文の例は、表の文に例の値を入れたもの", () => {
  expect(exampleText(tool("Edit"))).toBe("panel/home.js を編集した");
  expect(exampleText(tool("Write"))).toBe("panel/home.js に書き込んだ");
  expect(exampleText(tool("Agent"))).toBe("サブエージェントに「テストを直す」を頼んだ");
  expect(exampleText(tool("WebFetch"))).toBe("example.com/docs を開いた");
  expect(exampleText(tool("WebSearch"))).toBe("「bun test」を検索");
  expect(exampleText(tool("Read"))).toBe("Read");
  expect(exampleText(mcp("example", "send"))).toBe("example の send");
  expect(exampleText(skill("engineering:code-review"))).toBe("engineering:code-review を使った");
});
