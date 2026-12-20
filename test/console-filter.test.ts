// 新しいコンソールのフィルターの画面の、読み方と並べ方と保存の段の文（console/filter-model.ts）、送る時間の上限（console/limit.ts）。
import { expect, test } from "bun:test";
import {
  IDLE, applyLogChoice, badLines, barMessage, buildingText, canSave, finder, groupFilters, groupLogFilter, hoursLeft, lineStart, logList, logRowState, marked, readCustom, readLog, readStd, stdList,
} from "../console/filter-model.ts";
import { limited } from "../console/limit.ts";

const custom = (build = IDLE, text: string | null = "a\nb\nc") => readCustom({ text, toml: false, build }, IDLE);

test("保存は、書き換えたか古いか作り直せなかったときだけ押せ、送っている間と作り直している間は押せない", () => {
  const d = custom();
  expect(canSave(d, null, false)).toBe(false);
  expect(canSave(d, "x", false)).toBe(true);
  expect(canSave(d, "x", true)).toBe(false);
  expect(canSave(custom({ ...IDLE, state: "building", started_at: 0 }), "x", false)).toBe(false);
  expect(canSave(custom({ ...IDLE, state: "stale" }), null, false)).toBe(true);
  expect(canSave(custom({ ...IDLE, state: "failed", error: "時間切れ" }), null, false)).toBe(true);
  expect(canSave(readCustom({ text: null, toml: true, build: IDLE }, IDLE), "x", false)).toBe(false);
});

test("外れた行は、保存した内容のままのときだけ色を付ける", () => {
  const d = custom({ ...IDLE, state: "failed", failures: [{ line: 2, lines: 2, text: "x" }] });
  expect([...badLines(d, null)]).toEqual([2, 3]);
  expect([...badLines(d, "書き換えた")]).toEqual([]);
  expect(lineStart("a\nbb\nc", 3)).toBe(5);
});

test("保存の段の文は、今のコンソールと同じ順に決める", () => {
  const failed = custom({ ...IDLE, state: "failed", failures: [{ line: 2, lines: 1, text: "x" }] });
  expect(barMessage(failed, null, false, "断られた")).toEqual({ kind: "saveErr", text: "断られた" });
  expect(barMessage(failed, null, true, "")).toEqual({ kind: "saving" });
  expect(barMessage(failed, "x", false, "")).toMatchObject({ kind: "miss", jump: false });
  expect(barMessage(custom({ ...IDLE, state: "failed", error: "時間切れ" }), null, false, "")).toEqual({ kind: "unbuilt", text: "時間切れ。前のフィルターのままです。保存すると作り直します" });
  expect(barMessage(custom({ ...IDLE, state: "ok" }), null, false, "")).toEqual({ kind: "done" });
  expect(barMessage(custom({ ...IDLE, state: "ok" }), "x", false, "")).toBeNull();
  expect(buildingText({ ...IDLE, state: "building", started_at: 0 }, 30_000)).toStartWith("作り直しています（1 分たらず。");
  expect(buildingText({ ...IDLE, state: "building", started_at: 1_000 }, 151_000)).toStartWith("作り直しています（2 分。");
});

test("キーワードは大文字と小文字を区別せず、頭の : を外して探し、当たった所で分ける", () => {
  const re = finder(":Push");
  expect(marked("git push / PUSH", re)).toEqual([{ text: "git ", mark: false }, { text: "push", mark: true }, { text: " / ", mark: false }, { text: "PUSH", mark: true }]);
  expect(finder("  ")).toBeNull();
  expect(marked("a.b", finder("."))).toEqual([{ text: "a", mark: false }, { text: ".", mark: true }, { text: "b", mark: false }]);
});

const e = (section: string, id: string, ext: string | null, heading: string, command = `${id} x`) => ({ id, extends: ext, heading, section, commands: [{ command }] });
const std = readStd({
  entries: [
    e("GitHub", "push", null, "push を実行した"),
    e("GitHub", "push", null, "push"),
    e("GitHub", "push-force", "push", "強制 push", "git push --force"),
    e("権限昇格", "docker", null, "docker を実行", "docker run x\ndocker exec y"),
    e("GitHub", "pr", null, "PR を作成", "gh pr create"),
  ],
  off: ["push"],
});

test("標準フィルターを節と行にまとめ、オーバーライドは親の下に置き、見出しは一番短い文", () => {
  const s = groupFilters(std.entries);
  expect(s.map((x) => x.name)).toEqual(["GitHub", "権限昇格"]);
  expect(s[0]!.rows.map((r) => [r.key, r.title])).toEqual([["0//push", "push"], ["0//pr", "PR を作成"]]);
  expect(s[0]!.rows[0]!.exts.map((r) => r.key)).toEqual(["0/push/push-force"]);
});

test("オーバーライドが親より先に出てきても、別の節の親の下に置き、空の親の行を作らない", () => {
  const s = groupFilters([e("Git", "push-tag", "push", "タグを push"), e("GitHub", "push", null, "push")]);
  expect(s.map((x) => [x.name, x.rows.map((r) => [r.id, r.exts.map((y) => y.id)])])).toEqual([["Git", []], ["GitHub", [["push", ["push-tag"]]]]]);
  expect(stdList(s, [], null).sections.map((x) => x.name)).toEqual(["GitHub"]);
});

test("送る呼び出しは時間で止め、決着した後は時計を止める", async () => {
  const late: unknown[] = [];
  const catchLate = (e: unknown) => late.push(e);
  process.on("unhandledRejection", catchLate);
  try {
    expect(await limited(async () => "ok", 20)).toBe("ok");
    await expect(limited(() => new Promise(() => {}), 20)).rejects.toMatchObject({ code: "server_unavailable" });
    await expect(limited(async () => { throw new Error("断った"); }, 20)).rejects.toThrow("断った");
    await new Promise((r) => setTimeout(r, 60));
    expect(late).toEqual([]);
  } finally {
    process.off("unhandledRejection", catchLate);
  }
});

test("標準フィルターを探すと、オーバーライドだけ当たった親は薄く添えて数えず、当たったコマンドの行を返す", () => {
  const s = groupFilters(std.entries);
  const forced = stdList(s, std.off, finder("force"));
  expect(forced.count).toBe(1);
  expect(forced.sections[0]!.lines.map((l) => [l.row.id, l.near, l.parentOff, l.hit.line])).toEqual([["push", true, false, null], ["push-force", false, true, "git push --force"]]);
  const exec = stdList(s, std.off, finder("exec"));
  expect(exec.sections[0]!.lines[0]!.hit).toEqual({ heading: null, line: "docker exec y" });
  expect(stdList(s, std.off, finder("実行した")).sections[0]!.lines[0]!.hit.heading).toBe("push を実行した");
  expect(stdList(s, std.off, null).count).toBe(4);
});

const lt = (name: string, kind = "tool", server: string | null = null, extra = {}) => ({ name, kind, server, default: "on" as const, choice: null, shown: true, example: null, ...extra });
const log = readLog({
  tools: [lt("mcp__zeta__run", "mcp", "zeta"), lt("Write"), lt("review", "skill"), lt("bash"), lt("mcp__alpha__go", "mcp", "alpha", { example: "go した" }), { bad: 1 }],
  learned_at: 7_200_000,
  learning: true,
});

test("ログフィルターを枠と小見出しに分け、名前の順に並べ、MCP は名前からサーバーを外す", () => {
  const s = groupLogFilter(log.tools);
  expect(s.map((x) => [x.name, x.groups.map((g) => [g.name, g.rows.map((r) => r.name)])])).toEqual([
    ["ツール", [["Claude Code", ["bash", "Write"]], ["alpha", ["mcp__alpha__go"]], ["zeta", ["mcp__zeta__run"]]]],
    ["スキル", [[null, ["review"]]]],
  ]);
  expect(logList(s, finder("alpha")).count).toBe(1);
  expect(logList(s, finder("した")).sections[0]!.groups.map((g) => g.name)).toEqual(["alpha"]);
  expect(logList(s, finder("mcp")).count).toBe(0);
});

test("ログフィルターの行の形と、送った値の当て方", () => {
  expect(logRowState(lt("SendMessage", "tool", null, { toggleable: false, shown: false }))).toEqual({ fixed: true, on: true, custom: false });
  expect(logRowState(lt("Glob", "tool", null, { choice: "off", shown: false }))).toEqual({ fixed: false, on: false, custom: true });
  const d = applyLogChoice(log, "Write", "off", {});
  expect(d.tools.find((r) => r.name === "Write")).toMatchObject({ choice: "off", shown: false });
  expect(applyLogChoice(d, "Write", "default", {}).tools.find((r) => r.name === "Write")).toMatchObject({ choice: null, shown: true });
  expect(hoursLeft(log.learnedAt, 0)).toBe(2);
  expect(hoursLeft(log.learnedAt, 7_000_000)).toBe(1);
  expect(hoursLeft(null)).toBeNull();
});
