// 新しいコンソール（console/）のイシューの一覧の決め方。並び（work.ts の sortWork）、行に添える最後の記録、マージ権の足し外し、アドレス、時刻の書き方。
import { expect, test } from "bun:test";
import { issuesOf, issuesUrl } from "../console/address.ts";
import type { Persona, Work, WorkingItem } from "../console/den.ts";
import { failedText, stepMerge } from "../console/work-data.ts";
import { ago, closedKind, closedOwner, dayLabel, findClosed, lastRecord, pressableRows, sortWork, waitingOn } from "../console/work.ts";
import { repoIssuesScene } from "./panel/scenes.mjs";

const scene = repoIssuesScene as unknown as { scope: string; rows: string[]; payloads: { work: Work; personas: Persona[] } };

test("並びは今のコンソールの撮影の場面（scenes.mjs の repoIssuesScene）の rows と同じ", () => {
  const g = sortWork(scene.payloads.work, scene.payloads.personas, scene.scope);
  const rows: string[] = [];
  const queued = g.queues.reduce((n, q) => n + q.items.length, 0);
  if (queued) rows.push(`キュー ${queued}`);
  for (const q of g.queues) rows.push(`${q.name} ${q.items.length}`, ...q.items.map((i) => `#${i.number}`));
  const part = (name: string, items: { number: number }[]) => items.length && rows.push(`${name} ${items.length}`, ...items.map((i) => `#${i.number}`));
  part("イシュー", g.now);
  part("要検討", g.waiting);
  part("イシューなし PR", g.loose);
  expect(rows).toEqual(scene.rows);
  // 押せる行は、シートを開けば「外から」だけ、マージ権を設定している間はキューの行だけ
  expect(pressableRows(g, { ext: true })).toEqual(g.outside);
  expect(pressableRows(g, { mergeEdit: true }).map((i) => i.number)).toEqual(g.queues.flatMap((q) => q.items.map((i) => i.number)));
});

test("キューはメインを先頭にし、人格の一覧にいない受け持ちは後ろに id の順で並べる", () => {
  const p = (id: string, role: string | null) => ({ id, repo: "shop", role, display_name: id }) as unknown as Persona;
  const personas = [p("shop--b", "レビュー"), p("shop", null), p("shop--a", "調査")];
  const issue = (number: number, id: string, position = 1) => ({ number, title: "", url: "", updated_at: number, owner: { id, name: id }, position });
  const work = { repo: "shop", issues_at: 1, pulls_at: 1, issues: [issue(1, "zz--gone"), issue(2, "shop--a"), issue(3, "shop"), issue(4, "shop--b"), issue(5, "shop", 2), issue(6, "aa--gone")], pulls: [] } as unknown as Work;
  const g = sortWork(work, personas, "shop");
  expect(g.queues.map((q) => [q.name, q.items.map((i) => i.number)])).toEqual([
    ["メイン", [3, 5]],
    ["レビュー", [4]],
    ["調査", [2]],
    ["aa--gone", [6]],
    ["zz--gone", [1]],
  ]);
});

test("issue を閉じる open な PR は、issue の行の番号のピルにして、イシューなし PR に並べない", () => {
  const work = {
    repo: "shop",
    repo_full: "o/shop",
    issues_at: 1,
    pulls_at: 1,
    issues: [{ number: 1, title: "", url: "", updated_at: 1 }],
    pulls: [
      { number: 9, title: "", url: "", updated_at: 2, closes: [{ number: 1 }], all_green: true },
      { number: 7, title: "", url: "", updated_at: 3, closes: [{ repo: "o/other", number: 1 }] },
      { number: 8, title: "", url: "", updated_at: 4, closes: [{ repo: "O/Shop", number: 1 }] },
    ],
  } as unknown as Work;
  const g = sortWork(work, [], "shop");
  expect(g.closers.get(1)).toEqual([8, 9]);
  expect(g.loose.map((pr) => pr.number)).toEqual([7]);
  expect([...g.greens]).toEqual([9]);
});

test("マージ権の足し外しは den と同じ決まり（足せば「イシュー」、外して 0 件なら「なし」）", () => {
  expect(stepMerge({ mode: "none", issues: [] }, 5, true)).toEqual({ mode: "issues", issues: [5], rev: undefined });
  expect(stepMerge({ mode: "all", issues: [] }, 5, true)).toEqual({ mode: "issues", issues: [5], rev: undefined });
  expect(stepMerge({ mode: "issues", issues: [7, 3] }, 5, true).issues).toEqual([3, 5, 7]);
  expect(stepMerge({ mode: "issues", issues: [5] }, 5, false)).toEqual({ mode: "none", issues: [], rev: undefined });
  expect(stepMerge({ mode: "issues", issues: [3, 5] }, 5, false).issues).toEqual([3]);
  expect(stepMerge({ mode: "all", issues: [] }, 5, false)).toEqual({ mode: "all", issues: [] });
});

test("操作の失敗の知らせは、今のコンソールと同じ文（den の理由、確かめられない、ログイン、ほか）", () => {
  expect(failedText({ code: "tool_error", message: "x", result: { error: "e", message: "この人格は止まっています" } }, "マージ権の変更")).toBe("この人格は止まっています");
  expect(failedText({ code: "server_unavailable", message: "" }, "マージ権の変更")).toBe("マージ権の変更の結果を確かめられませんでした。一覧で状態を確認してください");
  expect(failedText({ code: "needs_reauth", message: "" }, "マージ権の変更")).toBe("ログインが切れました。ログインし直してください");
  expect(failedText(new Error(), "マージ権の変更")).toBe("マージ権の変更に失敗しました");
});

test("行に添える最後の記録は、記録・質問・レビューの回のうち一番新しいもの", () => {
  const item = {
    repo: "shop",
    issue: 4,
    closed_at: null,
    owner: { id: "shop", name: "shop" },
    events: [
      { seq: 1, at: 10, kind: "tool", text: "長い文", digest: "要約", persona: "shop" },
      { seq: 2, at: 30, kind: "talk", direction: "received", peer: "blog", text: "届いた", persona: "shop" },
      { seq: 3, at: 20, kind: "github", scope: "repo", text: "PR がマージされた", persona: "shop", failed: 1 },
    ],
    questions: [{ id: 1, persona: "shop--a", text: "質問", asked_at: 25 }],
    findings: [],
  } as unknown as WorkingItem;
  expect(lastRecord([item], "shop", 4)).toEqual({ who: "blog", text: "届いた", at: 30, bad: false });
  const older = { ...item, events: item.events!.slice(0, 1).concat(item.events![2]!) } as WorkingItem;
  expect(lastRecord([older], "shop", 4)).toEqual({ who: "shop--a", text: "質問", at: 25, bad: false });
  const noQ = { ...older, questions: [] } as unknown as WorkingItem;
  expect(lastRecord([noQ], "shop", 4)).toEqual({ who: null, text: "PR がマージされた", at: 20, bad: true });
  const review = { ...noQ, findings: [{ pr: 12, round: 2, at: 40, findings: [{}, {}] }] } as unknown as WorkingItem;
  expect(lastRecord([review], "shop", 4)?.text).toBe("レビュー · PR #12 の 2 回目 · 2 件");
  expect(lastRecord([item], "shop", 5)).toBeNull();
  expect(lastRecord([{ ...item, closed_at: 1 } as WorkingItem], "shop", 4)).toBeNull();
});

test("最後の記録から、指摘を記録した道具の記録と、自分の操作と組になる見回りの記録を除き、連絡係のメッセージは受け手と「連絡係から」にする", () => {
  const ev = (seq: number, at: number, rest: object) => ({ seq, at, persona: "shop", ...rest });
  const url = "https://github.com/o/shop/pull/9";
  const item = (events: object[]) => ({ repo: "shop", issue: 4, owner: null, events }) as unknown as WorkingItem;
  // closed_at のない項目は開いているもの
  expect(lastRecord([item([ev(1, 10, { kind: "tool", text: "読んだ" })])], "shop", 4)?.text).toBe("読んだ");
  // record_findings の道具の記録は除き、失敗したものは残す
  const tool = "mcp__plugin_den__record_findings";
  expect(lastRecord([item([ev(1, 10, { kind: "tool", text: "読んだ" }), ev(2, 20, { kind: "tool", tool, text: "記録した" })])], "shop", 4)?.text).toBe("読んだ");
  expect(lastRecord([item([ev(1, 10, { kind: "tool", text: "読んだ" }), ev(2, 20, { kind: "tool", tool, text: "記録できなかった", failed: 1 })])], "shop", 4)?.text).toBe("記録できなかった");
  // 自分のマージと、10 分以内の見回りの「マージされた」は、見回りの記録を除く
  const own = ev(1, 10, { kind: "github", text: "PR #9 をマージ", url });
  const seen = ev(2, 10 + 60_000, { kind: "pr", scope: "repo", text: "PR #9 がマージされた", url: url.toUpperCase() });
  expect(lastRecord([item([own, seen])], "shop", 4)?.text).toBe("PR #9 をマージ");
  const late = { ...seen, at: 10 + 11 * 60_000 };
  expect(lastRecord([item([own, late])], "shop", 4)?.text).toBe("PR #9 がマージされた");
  // 連絡係から届いたメッセージ
  const liaison = ev(3, 30, { kind: "talk", direction: "received", from_persona: null, peer: "liaison", peer_name: "🦜 連絡係", text: "届いた" });
  expect(lastRecord([item([liaison])], "shop", 4)).toEqual({ who: "shop", text: "🦜 連絡係から 届いた", at: 30, bad: false });
});

test("イシューの画面のアドレスは、一覧（完了）・外から・選んだ番号を載せ、読み戻せる", () => {
  expect(issuesUrl("shop", { done: false, ext: false, issue: null })).toBe("/r/shop?view=issues");
  expect(issuesUrl("shop", { done: true, ext: false, issue: 47 })).toBe("/r/shop?view=issues&list=done&issue=47");
  expect(issuesUrl("shop", { done: false, ext: true, issue: 301 })).toBe("/r/shop?view=issues&ext=1&issue=301");
  for (const p of [
    { done: false, ext: false, issue: null },
    { done: true, ext: false, issue: 3 },
    { done: false, ext: true, issue: null },
  ]) expect(issuesOf(new URL(issuesUrl("shop", p), "http://x").search)).toEqual(p);
  // 「完了」では「外から」を開かない。番号でないものは読まない
  expect(issuesOf("?view=issues&list=done&ext=1&issue=abc")).toEqual({ done: true, ext: false, issue: null });
});

test("時刻と「完了」の行の書き方", () => {
  const now = new Date(2026, 11, 20, 12).getTime();
  expect(ago(now - 30_000, now)).toBe("今");
  expect(ago(now - 5 * 60_000, now)).toBe("5分");
  expect(ago(now - 3 * 3600_000, now)).toBe("3時間");
  expect(ago(now - 2 * 86400_000, now)).toBe("2日");
  expect(dayLabel(new Date(2026, 11, 20, 1).getTime(), now)).toBe("今日");
  expect(dayLabel(new Date(2026, 11, 19, 23).getTime(), now)).toBe("昨日");
  expect(dayLabel(new Date(2026, 10, 8).getTime(), now)).toBe("11 月 8 日");
  expect(dayLabel(new Date(2025, 10, 8).getTime(), now)).toBe("2025 年 11 月 8 日");
  const personas = [{ id: "shop--a", repo: "shop", role: "調査", display_name: "shop" }, { id: "blog", repo: "blog", role: null, display_name: "blog" }] as unknown as Persona[];
  expect(closedOwner({ id: "shop--a", name: "" }, personas, "shop")).toBe("調査");
  expect(closedOwner({ id: "blog", name: "" }, personas, "shop")).toBe("blog");
  expect(closedOwner({ id: "shop--gone", name: "" }, personas, "shop")).toBe("gone");
  expect(closedOwner({ id: "shop", name: "" }, [], "shop")).toBe("メイン");
  expect(closedOwner(null, personas, "shop")).toBe("");
  const c = { number: 1, title: "", closed_at: 1, owner: null, pulls: [] };
  expect(closedKind({ ...c, kind: "issue", state_reason: "not_planned", pull_state: null })).toBe("skipped");
  expect(closedKind({ ...c, kind: "issue", state_reason: "completed", pull_state: null })).toBe("solved");
  expect(closedKind({ ...c, kind: "pull", state_reason: null, pull_state: "closed" })).toBe("closed");
  expect(closedKind({ ...c, kind: "pull", state_reason: null, pull_state: "merged" })).toBe("merged");
});

test("「完了」を探す字で絞る。行に出ている件名・番号・オーナー・PR の番号を見て、番号の形の語は番号に完全一致で当て（「#」のない数字は件名の中の数字の並びとも）、全角と大文字小文字を区別しない（#1335）", () => {
  const personas = [{ id: "shop--a", repo: "shop", role: "調査", display_name: "shop" }] as unknown as Persona[];
  const row = (number: number, title: string, owner: { id: string; name: string } | null, pulls: number[]) => ({ number, kind: "issue" as const, title, closed_at: 1, state_reason: "completed" as const, pull_state: null, owner, pulls: pulls.map((n) => ({ number: n, state: "merged", url: "" })) });
  const items = [row(51, "注文の一覧を Date で絞る", { id: "shop", name: "" }, [95]), row(49, "ログインの失敗", { id: "shop--a", name: "" }, [94, 93]), row(940, "送料の表を 2027 年分に", null, [])];
  const numbers = (find: string) => findClosed(items as never, find, personas, "shop").map((i) => i.number);
  expect(numbers("")).toEqual([51, 49, 940]);
  expect(numbers("  ")).toEqual([51, 49, 940]);
  expect(numbers("一覧")).toEqual([51]);
  expect(numbers("date")).toEqual([51]);
  expect(numbers("９４０")).toEqual([940]);
  expect(numbers("#49")).toEqual([49]);
  expect(numbers("49")).toEqual([49]);
  expect(numbers("#4")).toEqual([]);
  expect(numbers("94")).toEqual([49]);
  expect(numbers("2027")).toEqual([940]);
  expect(numbers("202")).toEqual([]);
  expect(numbers("027")).toEqual([]);
  expect(numbers("#2027")).toEqual([]);
  expect(numbers("PR #93")).toEqual([49]);
  expect(numbers("調査")).toEqual([49]);
  expect(numbers("メイン 注文")).toEqual([51]);
  expect(numbers("メイン 送料")).toEqual([]);
});

test("「#53 待ち」に並べるのは、止めている issue のうち open なもの。ほかのリポジトリは owner/name を付け、すべて閉じたら空（#1397）", () => {
  const open = (number: number, repo = "o/a") => ({ repo, number, state: "open" as const });
  expect(waitingOn([open(53)], "O/A")).toEqual(["#53"]);
  expect(waitingOn([open(90), { ...open(91), state: "closed" }, open(92), open(7, "o/b")], "o/a")).toEqual(["#90", "#92", "o/b#7"]);
  expect(waitingOn([{ ...open(53), state: "closed" }], "o/a")).toEqual([]);
  expect(waitingOn(undefined, "o/a")).toEqual([]);
});
