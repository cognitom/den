// 新しいコンソールのホームの並べ方と名前の引き方（console/home-model.ts）。読んだページのつなぎ方と、送れなかったときの知らせも。
import { expect, test } from "bun:test";
import type { FullQuestion, Persona, Rec, WorkingIssue } from "../console/den.ts";
import { TAG_ORDER, allGreenOf, freshCount, mergeOn, issueFeed, joinPages, mergeTop, people, roundHead, sendFailed, sepStamp, shownBy, shownQuestions, timelineItems } from "../console/home-model.ts";

test("通知の画面の段の時刻: 1 時間以内は「n分前」、それより前は日と時刻（今のコンソールの stamp と同じ）", () => {
  const now = new Date(2026, 11, 20, 12, 0).getTime();
  expect(sepStamp(now - 30_000, now)).toBe("たった今");
  expect(sepStamp(now - 2 * 60_000, now)).toBe("2分前");
  expect(sepStamp(now - 59 * 60_000, now)).toBe("59分前");
  expect(sepStamp(new Date(2026, 11, 20, 9, 5).getTime(), now)).toBe("今日 9:05");
  expect(sepStamp(new Date(2026, 11, 19, 18, 32).getTime(), now)).toBe("昨日 18:32");
});

const persona = (id: string, extra: Partial<Persona> = {}): Persona => {
  const [repo, role = null] = id.split("--");
  return { id, repo: repo!, role, display_name: repo!, emoji: "🦊", state: "online", repo_full: `example/${repo}`, ...extra } as Persona;
};
const rec = (seq: number, extra: Partial<Rec> = {}): Rec => ({ seq, at: seq * 1000, kind: "tool", text: `記録 ${seq}`, persona: "den", ...extra }) as Rec;
const question = (id: string, state: string, asked_at: number): FullQuestion => ({ id, persona: "den", state, text: "どうしますか", asked_at });

test("絞り込み: talk のほかを全部選べば絞らず、talk は吹き出しだけに効く", () => {
  const all = shownBy(TAG_ORDER);
  expect(all(rec(1))).toBe(true);
  expect(all(rec(2, { kind: "talk" }))).toBe(true);
  const noTalk = shownBy(TAG_ORDER.filter((t) => t !== "talk"));
  expect(noTalk(rec(1))).toBe(true);
  expect(noTalk(rec(2, { kind: "talk" }))).toBe(false);
  const github = shownBy(["github"]);
  expect(github(rec(1, { tags: ["github"] }))).toBe(true);
  expect(github(rec(2, { tags: ["shell"] }))).toBe(false);
  expect(github(rec(3))).toBe(false);
});

test("質問: 答えを待つものはいつも出し、答え済みは境より後か一度出したものだけ", () => {
  const shown = new Set<string>();
  const list = [question("#q1", "waiting", 100), question("#q2", "answered", 50), question("#q3", "answered", 500)];
  expect(shownQuestions(list, 200, shown).map((q) => q.id)).toEqual(["#q1", "#q3"]);
  // 答えを待っていたカードは、答えた後も消さない
  const answered = [{ ...list[0]!, state: "answered" }, list[1]!, list[2]!];
  expect(shownQuestions(answered, 200, shown).map((q) => q.id)).toEqual(["#q1", "#q3"]);
  expect(shownQuestions(list, -Infinity, new Set()).map((q) => q.id)).toEqual(["#q1", "#q2", "#q3"]);
});

test("新しい記録の数は、ぶら下げた返事の中の記録も数える", () => {
  const items = [
    { kind: "ev", key: "e5", e: rec(5) },
    { kind: "th", key: "t4", root: rec(3), items: [{ kind: "msg", e: rec(4) }, { kind: "ev", e: rec(2) }] },
    { kind: "line", key: "l", at: 0, day: false },
  ] as Parameters<typeof freshCount>[0];
  expect(freshCount(items, 3)).toBe(2);
  expect(freshCount(items, 5)).toBe(0);
});

test("issue の列: 指摘を記録できた呼び出しは外し、記録と質問と回を新しい順に並べる", () => {
  const issue = {
    repo: "den", repo_full: "example/den", issue: 618,
    events: [rec(1), rec(2, { tool: "mcp__den__record_findings" }), rec(3, { tool: "mcp__den__record_findings", failed: 1 })],
    questions: [question("#q9", "waiting", 2500)],
    findings: [{ round: 1, pr: 622, at: 1500, findings: [] }],
  } as unknown as WorkingIssue;
  expect(issueFeed(issue).map((x) => x.key)).toEqual(["e3", "q#q9", "r1", "e1"]);
  expect(roundHead({ round: 1, pr: 622, at: 0, findings: [] })).toBe("レビュー · PR #622 の 1 回目 · 指摘なし");
});

test("番号の行き先: den のリポジトリはイシューの画面、ほかは GitHub", () => {
  const who = people([persona("den"), persona("den--サブ"), persona("api")]);
  expect(who.refTarget({ repo: null, number: 621 }, "den--サブ")).toEqual({ href: "/r/den?view=issues&issue=621", inside: true });
  expect(who.refTarget({ repo: "other/x", number: 3, pr: true }, "den")).toEqual({ href: "https://github.com/other/x/pull/3", inside: false });
  expect(who.refTarget({ repo: null, number: 1 }, null)).toBeNull();
  // 人格の絵文字はリポジトリのメインのもの、名前は「den/サブ」
  expect(who.who("den--サブ")).toEqual({ emoji: "🦊", name: "den/サブ", online: true });
});

test("読んだページをつなぐと、重なった記録は 1 つにする", () => {
  expect(joinPages([{ events: [rec(5), rec(4)], more: true }, { events: [rec(4), rec(3)], more: false }]).map((e) => e.seq)).toEqual([5, 4, 3]);
  expect(joinPages(undefined)).toEqual([]);
});

test("送れなかったときの知らせ", () => {
  expect(sendFailed({ code: "needs_reauth" }, "答え")).toBe("ログインが切れました。ログインし直してください");
  expect(sendFailed({ code: "tool_error", message: "もう答えてあります" }, "答え")).toBe("答えを送れませんでした。もう答えてあります");
});

test("新しい端の読み直し: 持っている先頭まで届けば前に足して古い側を残し、届かなければ置き換える", () => {
  const held = { events: [rec(5), rec(4), rec(3), rec(2)], more: true };
  const merged = mergeTop(held, [rec(7), rec(6), { ...rec(5), text: "書き換わった" }], true);
  expect(merged.events.map((e) => e.seq)).toEqual([7, 6, 5, 4, 3, 2]);
  expect(merged.events[2]!.text).toBe("書き換わった");
  expect(merged.more).toBe(true);
  // 前に足したときは置き換えた回数を替えず、置き換えたら 1 つ増やす（前に進まなかった所と、自分から読み足した回数を忘れる印）
  expect(merged.gen).toBe(0);
  expect(mergeTop(held, [rec(9), rec(8)], true)).toEqual({ events: [rec(9), rec(8)], more: true, gen: 1 });
  expect(mergeTop(undefined, [rec(1)], false)).toEqual({ events: [rec(1)], more: false, gen: 1 });
});

test("人格の段は、段の先頭の記録に残った人格の名前を持つ", () => {
  const items = timelineItems([rec(2, { persona: "den--去った", persona_name: "den/去った" })], [], TAG_ORDER, () => true, 2000);
  expect(items.find((it) => it.kind === "sep")).toMatchObject({ name: "den/去った" });
});

test("issue の列のマージ権: 送っている間は送った値、閉じた issue と一覧にいないオーナーには出さない", () => {
  const who = people([persona("den", { merge: { mode: "issues", issues: [618], rev: 1 } }), persona("api", { merge: { mode: "all", issues: [], rev: 1 } })]);
  const issue = (n: number, owner: string, extra: Partial<WorkingIssue> = {}): WorkingIssue => ({ repo: owner.split("--")[0]!, repo_full: `example/${owner}`, issue: n, owner: { id: owner }, ...extra });
  expect(mergeOn(issue(618, "den"), who, {})).toMatchObject({ on: true, all: false });
  expect(mergeOn(issue(621, "den"), who, {})).toMatchObject({ on: false, all: false });
  // 送っている間は、押した値を先に出す
  expect(mergeOn(issue(621, "den"), who, { den: { mode: "issues", issues: [618, 621] } })).toMatchObject({ on: true });
  // 「すべて」はどの issue もオン
  expect(mergeOn(issue(88, "api"), who, {})).toMatchObject({ on: true, all: true });
  expect(mergeOn(issue(652, "den", { closed_at: 1 }), who, {})).toBeNull();
  expect(mergeOn(issue(9, "去った"), who, {})).toBeNull();
});

test("オールグリーン: 開いた issue の開いた PR か、着手した PR そのもの。閉じたものは数えない", () => {
  const base = { repo: "den", repo_full: "example/den", issue: 1 };
  expect(allGreenOf({ ...base, pulls: [{ number: 2, state: "open", all_green: true }] })).toBe(true);
  expect(allGreenOf({ ...base, pulls: [{ number: 2, state: "merged", all_green: true }] })).toBe(false);
  expect(allGreenOf({ ...base, kind: "pull", all_green: true })).toBe(true);
  expect(allGreenOf({ ...base, kind: "pull", all_green: true, closed_at: 5 })).toBe(false);
});
