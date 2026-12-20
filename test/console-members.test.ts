// 新しいコンソールの担当の画面の並べ方と流れの組み立て（console/members-model.ts）。
import { expect, test } from "bun:test";
import type { FullQuestion, Persona, Rec } from "../console/den.ts";
import { TAG_ORDER } from "../console/home-model.ts";
import { keepOrder, memberQuestions, memberRows, noneText, rowId, splitProblem, splitTeam, streamItems, waitText, weave } from "../console/members-model.ts";

const persona = (id: string, extra: Partial<Persona> = {}): Persona => {
  const [repo, role = null] = id.split("--");
  return { id, repo: repo!, role, display_name: repo!, emoji: "🦊", state: "online", ...extra } as Persona;
};
const rec = (seq: number, extra: Partial<Rec> = {}): Rec => ({ seq, at: seq * 60_000, kind: "tool", text: `記録 ${seq}`, persona: "den", scope: "persona", ...extra }) as Rec;

test("列の並び: メイン、オンラインの担当、オフラインの担当。待っている増やしは引き継ぎ元の後ろ", () => {
  const personas = [persona("den--テスト", { state: "offline", last_active: 9 }), persona("den--デザイン", { last_active: 5 }), persona("den"), persona("den--レビュー", { last_active: 7 }), persona("api")];
  const splits = [{ id: "den--ドキュメント", repo: "den", name: "ドキュメント", from: "den--デザイン" }, { id: "den--レビュー", repo: "den", name: "レビュー" }, { bad: true }];
  expect(memberRows(personas, splits, "den").map(rowId)).toEqual(["den", "den--レビュー", "den--デザイン", "den--ドキュメント", "den--テスト"]);
});

test("列の並び: 出している間は保ち、増えた列は最後に足す", () => {
  const ids: string[] = [];
  const first = memberRows([persona("den"), persona("den--a", { last_active: 2 }), persona("den--b", { last_active: 1 })], [], "den");
  expect(keepOrder(ids, first).map(rowId)).toEqual(["den", "den--a", "den--b"]);
  const later = memberRows([persona("den"), persona("den--a", { last_active: 1 }), persona("den--b", { last_active: 3 }), persona("den--c", { last_active: 9 })], [], "den");
  expect(keepOrder(ids, later).map(rowId)).toEqual(["den", "den--a", "den--b", "den--c"]);
});

test("流れ: 点線は全部の列に入れ、点線の下に出来事の列の記録を書ける", () => {
  const events = [rec(40, { scope: "repo", repo: "den", persona: null }), rec(30), rec(10, { scope: "repo", repo: "den", persona: null })].map((e) => e);
  const split = splitTeam(events, null);
  expect(split.by.get("den")?.map((e) => e.seq)).toEqual([30]);
  expect(split.shared.map((e) => e.seq)).toEqual([40, 10]);
  const own = streamItems("den", split.by.get("den")!, [], split.lines, TAG_ORDER);
  const said = streamItems("log:den", split.shared, [], split.lines, TAG_ORDER);
  const woven = weave(own, said);
  expect(woven.filter((it) => it.kind === "line").length).toBe(split.lines.length);
  expect(woven.filter((it) => it.kind === "ev" && it.shared).map((it) => (it.kind === "ev" ? it.e.seq : 0)).sort()).toEqual([10, 40]);
  // 点線が同じなら、前の並びを使う
  expect(splitTeam([...events], split).lines).toBe(split.lines);
});

test("記録のない列の文と、待っている増やしの文", () => {
  expect(noneText(null, [], TAG_ORDER)).toBe("読み込み中…");
  expect(noneText({ more: false }, [], TAG_ORDER)).toBe("まだ記録がありません。");
  expect(noneText({ more: true }, [], TAG_ORDER)).toBe("最近の記録はありません。");
  expect(noneText({ more: false }, [rec(1)], ["github"])).toBe("選んだタグの記録はありません");
  const personas = [persona("den--デザイン")];
  expect(waitText({ id: "den--x", repo: "den", name: "x", from: "den--デザイン" }, personas)).toBe("デザイン の日記を待っています");
  expect(waitText({ id: "den--x", repo: "den", name: "x", from: "gone", from_name: "前の担当" }, personas)).toBe("前の担当 の日記を待っています");
});

test("質問: 答えを待つものはいつも出し、答え済みは境より後か一度出したものだけ", () => {
  const q = (id: string, state: string, asked_at: number, p = "den"): FullQuestion => ({ id, persona: p, state, text: "?", asked_at });
  const shown = new Set<string>();
  const list = [q("#q1", "waiting", 1), q("#q2", "answered", 1), q("#q3", "answered", 9), q("#q4", "waiting", 1, "api")];
  expect(memberQuestions(list, "den", 5, shown).map((x) => x.id)).toEqual(["#q1", "#q3"]);
  expect(memberQuestions([q("#q1", "answered", 1)], "den", 5, shown).map((x) => x.id)).toEqual(["#q1"]);
});

test("担当を増やす: 名前が空か、もういる名前は送らない", () => {
  const personas = [persona("den"), persona("den--デザイン", { role: "デザイン" })];
  expect(splitProblem("", personas, [], "den")).toBe("担当の名前を入れてください");
  expect(splitProblem("デザイン", personas, [], "den")).toBe("「デザイン」はもういます。別の名前にしてください");
  expect(splitProblem("ドキュメント", personas, [{ id: "den--d", repo: "den", name: "ドキュメント" }], "den")).toBe("「ドキュメント」はもういます。別の名前にしてください");
  expect(splitProblem("テスト", personas, [], "den")).toBeNull();
});
