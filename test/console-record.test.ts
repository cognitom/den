// 新しいコンソールの記録の詳細（#1353）の、アドレスの読み書き（console/address.ts）、タイムラインの読み足し（console/zoom-model.ts）と、記録が変わった知らせ（console/stream.ts の onRecords）。
import { expect, test } from "bun:test";
import { QueryClient } from "@tanstack/react-query";
import { placeOf, recordOf, withRecord } from "../console/address.ts";
import type { Rec } from "../console/den.ts";
import { applyEvent, onRecords } from "../console/stream.ts";
import { belongs, belongsHome, homeFields, metaParts, readAround, readMore } from "../console/zoom-model.ts";

const rec = (seq: number, more: Partial<Rec> = {}) => ({ seq, at: seq * 1000, kind: "command", text: `#${seq}`, ...more }) as Rec;
const at = (path: string, search: string) => recordOf(path, search, placeOf(path, search, "issues"));

test("アドレスの at と of で記録を指し、of がなければリポジトリのメインを指す", () => {
  expect(at("/r/shop", "?view=issues&at=913")).toEqual({ id: "shop", seq: 913 });
  expect(at("/r/shop", "?view=members&at=915&of=shop--調査担当")).toEqual({ id: "shop--調査担当", seq: 915 });
  expect(at("/", "?at=12&of=api")).toEqual({ id: "api", seq: 12 });
  // ホームは of がなければ人格が決まらない。軸でない画面と、読めない at は詳細を開かない
  expect(at("/", "?at=12")).toBeNull();
  expect(at("/r/shop", "?view=report&at=913")).toBeNull();
  expect(at("/r/shop", "?view=issues&at=x")).toBeNull();
});

test("詳細を開くと at と of を書き、ほかの引数は残す。of はリポジトリのメインなら書かない", () => {
  expect(withRecord("/r/shop?view=issues&issue=55", { id: "shop", seq: 913 })).toBe("/r/shop?view=issues&issue=55&at=913");
  expect(withRecord("/r/shop?view=issues&at=1&of=x", { id: "shop--調査担当", seq: 915 })).toBe(`/r/shop?view=issues&at=915&of=${encodeURIComponent("shop--調査担当")}`);
  expect(withRecord("/r/shop?view=issues&issue=55&at=913", null)).toBe("/r/shop?view=issues&issue=55");
  expect(withRecord("/?at=3&of=api", null)).toBe("/");
});

test("端の続きは、den が続きがあると言い、しかも記録が増えたときだけある", () => {
  const had = [rec(10), rec(11)];
  expect(readMore(had, { events: [rec(8), rec(9)], events_more: true })).toEqual({ events: [rec(8), rec(9), rec(10), rec(11)], more: true });
  // 手元にある記録だけが返ったら、続きはないものとする
  expect(readMore(had, { events: [rec(10)], events_more: true }).more).toBe(false);
  expect(readMore(had, { events: [rec(9)], events_more: false }).more).toBe(false);
  expect(readAround({ events: [rec(4), rec(5)], events_more: true }, { events: [rec(5), rec(6)] })).toEqual({ events: [rec(4), rec(5), rec(6)], older: true, newer: false });
});

test("下の段は、サブエージェント・ツール・説明・パス・失敗の順に並べる", () => {
  expect(metaParts(rec(1, { agent: "a1", agent_name: "general-purpose", agent_description: "調べる", tool: "Bash", description: "試す", failed: 1 }))).toEqual([
    "サブエージェント（general-purpose）「調べる」", "Bash", "「試す」", "失敗",
  ]);
  expect(metaParts(rec(2, { tool: "Edit", path: "src/a.ts" }))).toEqual(["Edit", { code: "src/a.ts" }]);
});

test("記録が変わった知らせは、SSE の home・repo の通知で届き、personas と work では届かない", () => {
  const client = new QueryClient();
  let n = 0;
  const off = onRecords(() => n++);
  applyEvent(client, "shop", "personas", { personas: [] });
  applyEvent(client, "shop", "work", {});
  expect(n).toBe(0);
  applyEvent(client, null, "home", {});
  applyEvent(client, "shop", "repo", {});
  expect(n).toBe(2);
  off();
  applyEvent(client, null, "home", {});
  expect(n).toBe(2);
});

test("詳細を替えても、ほかのクエリは書いてあるとおりに写す", () => {
  expect(withRecord("/r/shop?view=issues&q=a+b%21&at=1", { id: "shop", seq: 2 })).toBe("/r/shop?view=issues&q=a+b%21&at=2");
  expect(withRecord("/r/shop?view=issues&q=a+b%21&%61t=1", null)).toBe("/r/shop?view=issues&q=a+b%21");
});

test("詳細に出す記録は、その人格の記録・リポジトリの記録・その人格のメッセージで、ホームの記録からは後で書き換わるフィールドだけを当てる", () => {
  expect(belongs(rec(1, { persona: "shop--a" }), "shop--a")).toBe(true);
  expect(belongs(rec(2, { persona: "shop--b" }), "shop--a")).toBe(false);
  expect(belongs(rec(3, { scope: "repo" }), "shop--a")).toBe(true);
  expect(belongs(rec(4, { kind: "talk", scope: "den", from_persona: "shop--b", to_persona: "shop--a" }), "shop--a")).toBe(true);
  expect(homeFields(rec(5, { persona: "x", direction: "sent", summary: "要約", status: "refused" }))).toEqual({ seq: 5, at: 5000, text: "#5", summary: "要約", status: "refused" } as unknown as Rec);
});

test("ホームの記録では、メッセージは送り主か宛先がその人格のもの、ほかはその人格とリポジトリの記録を、詳細に出す記録とする", () => {
  const sent = rec(6, { kind: "talk", persona: "shop--b", peer: "shop--a", from_persona: "shop--b", to_persona: "shop--a", direction: "sent" });
  expect(belongsHome(sent, "shop--a", "shop")).toBe(true);
  expect(belongsHome(sent, "shop--c", "shop")).toBe(false);
  expect(belongsHome(rec(7, { persona: "shop--a" }), "shop--a", "shop")).toBe(true);
  expect(belongsHome(rec(8, { scope: "repo", repo: "shop" }), "shop--a", "shop")).toBe(true);
  expect(belongsHome(rec(9, { scope: "repo", repo: "blog" }), "shop--a", "shop")).toBe(false);
});
