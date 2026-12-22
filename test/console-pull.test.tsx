// イシューの画面の列のカードを下に引いて読み直す（#1430。console/PullReload.tsx）を、ヘッドレス DOM（happy-dom）で引いて確かめる。見た目は撮影（test/panel/shots-panel2-pull.mjs）が撮る。
// 場面は撮影と同じ repoIssueScene。444px（1 列）と 1440px（並べる幅）で、イシューの列を引いて離すと get_issue と get_issue_log を呼び直して本文が変わること、
// PR の列は PR の本文を、一覧の列は refresh_work でそのリポジトリを問い合わせ直して一覧が変わること、読めなければ前の本文のままトーストで知らせること、
// ログだけ読めなければ知らせないこと、引き足りない・横に払った・スクロールしている間・touchcancel・指を上へ戻した・「外から」のシートを開いている間は読み直さないこと、
// ログの列は引けないこと、1440px では px で数えるホイール（トラックパッド）で引けることを確かめる。
import { $, openConsole, settle, until, useConsoleDom } from "./console-dom.tsx";
import { afterEach, describe, expect, test } from "bun:test";
import { repoIssueScene } from "./panel/scenes.mjs";

useConsoleDom();
// 遅らせる・失敗させるツールは、テストが途中で落ちても次のテストに残さない
afterEach(() => {
  window.__slow = {};
  window.__fail = {};
});

declare global {
  interface Window {
    __calls: { tool: string; input: Record<string, unknown> }[];
    __setBody: (n: number, html: string) => void;
    __addIssue: (issue: object) => void;
    __slow?: Record<string, number>;
    __fail?: Record<string, boolean>;
  }
}

const SIZES = [
  { width: 444, height: 858 },
  { width: 1440, height: 960 },
];
const scope = repoIssueScene.scope as string;
const calls = (tool: string) => window.__calls.filter((c) => c.tool === tool).length;

const at = (el: Element, x: number, y: number) => [{ identifier: 1, target: el, clientX: x, clientY: y, pageX: x, pageY: y, screenX: x, screenY: y }];
const send = (el: Element, type: string, touches: unknown[], changed: unknown[]) =>
  el.dispatchEvent(new TouchEvent(type, { bubbles: true, cancelable: true, composed: true, touches, targetTouches: touches, changedTouches: changed } as unknown as TouchEventInit));

/** el の上に指を置き、(dx, dy) だけ動かす。lift なら離す。 */
async function drag(el: Element, dx: number, dy: number, { lift = true } = {}) {
  send(el, "touchstart", at(el, 200, 300), at(el, 200, 300));
  for (let i = 1; i <= 10; i++) send(el, "touchmove", at(el, 200 + (dx * i) / 10, 300 + (dy * i) / 10), at(el, 200 + (dx * i) / 10, 300 + (dy * i) / 10));
  await settle();
  if (lift) await release(el);
}
/** 置いた指を離す。 */
async function release(el: Element) {
  send(el, "touchend", [], at(el, 200, 300));
  await settle();
}

/** sel のカードを包む、引く要素。なければ null。 */
const pullOf = (sel: string) => $(sel).closest("[data-testid=pull]");
const ringOf = (sel: string) => pullOf(sel)?.querySelector<HTMLElement>("[data-testid=pull-ring]") ?? null;

const open = (path: string, size: { width: number; height: number }) => openConsole({ path, scene: repoIssueScene, width: size.width, height: size.height });
const bodyHas = (t: string) => !!document.getElementById("repoIssueBody")?.textContent?.includes(t);

for (const size of SIZES) describe(`${size.width}px`, () => {
  test("イシューの列を引いて離すと、get_issue と get_issue_log を呼び直して本文を差し替え、カードを戻す。読んでいる間は回る輪を出す", async () => {
    await open(`/r/${scope}?view=issues&issue=55`, size);
    await until(() => bodyHas("クーポンを使ったとき"), "#55 の本文が出ない");
    await until(() => calls("get_issue_log") > 0, "ログを読まない");
    await settle(100);
    const issues = calls("get_issue"), logs = calls("get_issue_log");
    window.__setBody(55, '<p dir="auto">書き換えた本文</p>');
    window.__slow = { get_issue: 200 };
    // 引いている間は丸の中の矢、離したら回る輪（読んでいる間はカードをずらしたまま）
    await drag($("#issueScroll"), 0, 200, { lift: false });
    expect(pullOf("#issueScroll")?.getAttribute("data-pull")).toBe("pull");
    expect(ringOf("#issueScroll")?.querySelector("svg")).not.toBeNull();
    await release($("#issueScroll"));
    await until(() => pullOf("#issueScroll")?.getAttribute("data-pull") === "busy", "離しても読み直さない");
    expect(ringOf("#issueScroll")?.getAttribute("role")).toBe("status");
    await until(() => bodyHas("書き換えた本文"), "引いて離しても本文が変わらない");
    await until(() => !pullOf("#issueScroll")?.hasAttribute("data-pull"), "読み終えてもカードが戻らない");
    expect(calls("get_issue")).toBeGreaterThan(issues);
    expect(window.__calls.filter((c) => c.tool === "get_issue").at(-1)?.input).toEqual({ repo: scope, issue: 55 });
    expect(calls("get_issue_log")).toBeGreaterThan(logs);
  });

  test("読めなければ、前の本文のままカードを戻してトーストで知らせる", async () => {
    await open(`/r/${scope}?view=issues&issue=55`, size);
    await until(() => bodyHas("クーポンを使ったとき"), "#55 の本文が出ない");
    window.__setBody(55, '<p dir="auto">書き換えた本文</p>');
    window.__fail = { get_issue: true };
    await drag($("#issueScroll"), 0, 200);
    await until(() => document.body.textContent?.includes("#55 を読み直せませんでした"), "読めなかったことを知らせない");
    await until(() => !pullOf("#issueScroll")?.hasAttribute("data-pull"), "読めなくてもカードが戻らない");
    expect(bodyHas("クーポンを使ったとき")).toBe(true);
    // 読めなかった 1 回で終え、読み直しを繰り返さない。もう一度引けば読み直す
    const sent = calls("get_issue");
    await settle(200);
    expect(calls("get_issue")).toBe(sent);
    window.__fail = {};
    await drag($("#issueScroll"), 0, 200);
    await until(() => bodyHas("書き換えた本文"), "もう一度引いても本文が変わらない");
  });

  test("ログだけ読めなくても、本文を差し替えて知らせない", async () => {
    await open(`/r/${scope}?view=issues&issue=55`, size);
    await until(() => bodyHas("クーポンを使ったとき"), "#55 の本文が出ない");
    await until(() => calls("get_issue_log") > 0, "ログを読まない");
    window.__setBody(55, '<p dir="auto">書き換えた本文</p>');
    window.__fail = { get_issue_log: true };
    // 前のテストのトーストが残っていることがあるので、増えないことを見る
    const toasts = () => (document.body.textContent ?? "").split("読み直せませんでした").length;
    const was = toasts();
    await drag($("#issueScroll"), 0, 200);
    await until(() => bodyHas("書き換えた本文"), "ログが読めないと本文も変わらない");
    await until(() => !pullOf("#issueScroll")?.hasAttribute("data-pull"), "読み終えてもカードが戻らない");
    await settle(100);
    expect(toasts()).toBe(was);
  });

  test("指の動きを取り上げられたら（touchcancel）、読み直さずにカードを戻す", async () => {
    await open(`/r/${scope}?view=issues&issue=55`, size);
    await until(() => bodyHas("クーポンを使ったとき"), "#55 の本文が出ない");
    await settle(100);
    const issues = calls("get_issue");
    const el = $("#issueScroll");
    await drag(el, 0, 200, { lift: false });
    expect(pullOf("#issueScroll")?.getAttribute("data-pull")).toBe("pull");
    send(el, "touchcancel", [], at(el, 200, 500));
    await settle(100);
    expect(pullOf("#issueScroll")?.hasAttribute("data-pull")).toBe(false);
    expect(calls("get_issue")).toBe(issues);
  });

  test("引き始めた後に指を始めの位置より上へ戻したら、引くのをやめ、離しても読み直さない", async () => {
    await open(`/r/${scope}?view=issues&issue=55`, size);
    await until(() => bodyHas("クーポンを使ったとき"), "#55 の本文が出ない");
    await settle(100);
    const issues = calls("get_issue");
    const el = $("#issueScroll");
    await drag(el, 0, 200, { lift: false });
    expect(pullOf("#issueScroll")?.getAttribute("data-pull")).toBe("pull");
    // 上へ戻した後に、もう一度下げても引かない（その指はふだんのスクロール）
    for (const y of [400, 300, 280, 400]) send(el, "touchmove", at(el, 200, y), at(el, 200, y));
    await settle();
    expect(pullOf("#issueScroll")?.hasAttribute("data-pull")).toBe(false);
    await release(el);
    await settle(100);
    expect(calls("get_issue")).toBe(issues);
  });

  test("引き足りない・横に払った・スクロールしている間は読み直さない。ログの列は引けない", async () => {
    await open(`/r/${scope}?view=issues&issue=55`, size);
    await until(() => bodyHas("クーポンを使ったとき"), "#55 の本文が出ない");
    await settle(100);
    const issues = calls("get_issue");
    await drag($("#issueScroll"), 0, 100);
    await drag($("#issueScroll"), 160, 120);
    $("#issueScroll").scrollTop = 40;
    await drag($("#issueScroll"), 0, 200);
    $("#issueScroll").scrollTop = 0;
    await settle(100);
    expect(calls("get_issue")).toBe(issues);
    expect(pullOf("#issueScroll")?.hasAttribute("data-pull")).toBe(false);
    const log = (await until(() => document.getElementById("issueLogScroll"), "ログの列がない"))!;
    expect(log.closest("section")?.querySelector("[data-testid=pull-ring]")).toBeNull();
  });

  test("PR の列を引くと、PR の本文を読み直す", async () => {
    await open(`/r/${scope}?view=issues&issue=55`, size);
    if (size.width === 444) {
      const tab = (await until(() => document.getElementById("issueTab-pull"), "PR のタブがない"))!;
      tab.click();
    }
    const scroll = (await until(() => document.getElementById("pullScroll"), "PR の列がない"))!;
    await until(() => scroll.textContent?.includes("カートの合計から割引を引き"), "PR の本文が出ない");
    window.__setBody(98, '<p dir="auto">書き換えた PR の本文</p>');
    await drag(scroll, 0, 200);
    await until(() => document.getElementById("pullScroll")?.textContent?.includes("書き換えた PR の本文"), "引いて離しても PR の本文が変わらない");
    expect(window.__calls.filter((c) => c.tool === "get_issue").at(-1)?.input).toEqual({ repo: scope, issue: 98 });
  });

  test("一覧の列を引くと、refresh_work でそのリポジトリを問い合わせ直し、一覧が変わる", async () => {
    await open(`/r/${scope}?view=issues`, size);
    const list = (await until(() => (document.getElementById("repoIssues")?.textContent?.includes("#90") ? document.getElementById("repoIssues") : null), "一覧が出ない"))!;
    window.__addIssue({ ...repoIssueScene.payloads.work.issues.find((i: { number: number }) => i.number === 90), number: 120, title: "GitHub で立てたばかりの issue", url: `https://github.com/example/${scope}/issues/120` });
    await drag(list, 0, 200);
    await until(() => document.getElementById("repoIssues")?.textContent?.includes("GitHub で立てたばかりの issue"), "引いて離しても一覧が変わらない");
    expect(window.__calls.filter((c) => c.tool === "refresh_work").map((c) => c.input)).toEqual([{ repo: scope }]);
  });

  test("「外から」のシートを開いている間は、一覧の列を引けない", async () => {
    await open(`/r/${scope}?view=issues&ext=1`, size);
    await until(() => document.getElementById("extSheet"), "「外から」のシートが出ない");
    await drag($("#repoIssues"), 0, 200);
    await drag($("#extSheet"), 0, 200);
    await settle(100);
    expect(calls("refresh_work")).toBe(0);
  });
});

test("1440px では、一番上で px で数えるホイール（トラックパッド）を上へ回すと引いた形になり、止めると読み直す。行で数えるホイールと、スクロールして一番上に着いた勢いでは引かない", async () => {
  await open(`/r/${scope}?view=issues&issue=55`, SIZES[1]!);
  await until(() => bodyHas("クーポンを使ったとき"), "#55 の本文が出ない");
  await settle(100);
  const scroll = $("#issueScroll");
  const wheel = (dy: number, deltaMode = 0) => scroll.dispatchEvent(new WheelEvent("wheel", { bubbles: true, cancelable: true, deltaY: dy, deltaMode }));
  // 行で数えるホイール（deltaMode 1）では引かない
  wheel(-3, 1);
  wheel(-3, 1);
  await settle(300);
  expect(pullOf("#issueScroll")?.hasAttribute("data-pull")).toBe(false);
  // 下にスクロールした所から上へ回し、一番上に着いても回し続けた分では引かない
  scroll.scrollTop = 50;
  wheel(-50);
  scroll.scrollTop = 0;
  wheel(-100);
  wheel(-100);
  await settle(300);
  expect(pullOf("#issueScroll")?.hasAttribute("data-pull")).toBe(false);
  const issues = calls("get_issue");
  window.__setBody(55, '<p dir="auto">ホイールで読み直した本文</p>');
  wheel(-100);
  wheel(-100);
  await settle();
  expect(pullOf("#issueScroll")?.getAttribute("data-pull")).toBe("pull");
  await until(() => bodyHas("ホイールで読み直した本文"), "ホイールで引いても本文が変わらない");
  expect(calls("get_issue")).toBeGreaterThan(issues);
});
