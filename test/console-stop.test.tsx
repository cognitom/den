// イシューの列のヘッダーの「停止」（#1451。console/IssueDetail.tsx の Acts）を、ヘッドレス DOM（happy-dom）で確かめる。見た目は撮影（test/panel/shots-panel2-issue.mjs）が撮る。
// キューか対応中の issue にだけ出ること、押すと確かめを挟まずに stop_issue を 1 回だけ送り、「要検討」「キュー」に替わってオーナーが外れ、知らせた人格をトーストで知らせ、ログに記録が出ること、
// 失敗したら「停止」に戻して知らせること、連絡係を起動しない den では出さないことを確かめる。PR の列の「停止」と「キュー」（#1461）も確かめる。
import { $, openConsole, press, settle, until, useConsoleDom } from "./console-dom.tsx";
import { afterEach, expect, test } from "bun:test";
import { repoIssueScene } from "./panel/scenes.mjs";

useConsoleDom();
afterEach(() => {
  window.__slow = {};
  window.__fail = {};
});

declare global {
  interface Window {
    __calls: { tool: string; input: Record<string, unknown> }[];
    __slow?: Record<string, number>;
    __fail?: Record<string, boolean>;
  }
}

const scope = repoIssueScene.scope as string;
const open = async (n: number, scene: typeof repoIssueScene = repoIssueScene) => {
  await openConsole({ path: `/r/${scope}?view=issues&issue=${n}`, scene });
  await until(() => document.querySelector("[data-testid=issue-head]")?.textContent?.includes(`#${n}`), `#${n} が出ない`);
};
const acts = () => [...document.querySelectorAll("[data-issue-act]")].map((el) => el.getAttribute("data-issue-act"));
const stops = () => window.__calls.filter((c) => c.tool === "stop_issue").map((c) => c.input);
const advances = () => window.__calls.filter((c) => c.tool === "advance_issue").map((c) => c.input);
const owner = () => document.querySelector("[data-testid=issue-col] [data-testid=owner]");

test("キューか対応中の issue を停止すると、「要検討」「キュー」に替わり、オーナーが外れ、知らせた人格とログの記録を出す", async () => {
  await open(55);
  await until(() => acts().join() === "stop", "「停止」が出ない");
  expect($("#issueAct-stop").getAttribute("aria-label")).toBe("#55 を停止する");
  await until(() => $("#issueLogScroll").querySelector("li"), "ログが出ない");
  window.__slow = { stop_issue: 100 };
  // 返事を待つ間から替わり、素早く 2 度押しても 1 回だけ送る
  const button = $("#issueAct-stop");
  button.click();
  button.click();
  await until(() => acts().join() === "later,advance", "押しても「要検討」「キュー」に替わらない");
  await until(() => document.body.textContent?.includes(`#55 の停止を ${scope}/調査担当 に知らせました`), "知らせた人格を知らせない");
  expect(stops()).toEqual([{ repo: scope, issue: 55 }]);
  await until(() => $("#issueLogScroll").textContent?.includes("#55 を停止した"), "ログに記録が出ない");
  expect(acts()).toEqual(["later", "advance"]);
  expect(owner()).toBeNull();
  // 「キュー」で入れ直せる（停止の直後は効かないので、少し待つ）
  await settle(700);
  await press("#issueAct-advance");
  await until(() => advances().length === 1, "「キュー」で advance_issue を送らない");
  expect(advances()[0]).toMatchObject({ issue: 55 });
});

test("停止の返事がすぐ届いても、続けて押した「キュー」は効かない", async () => {
  await open(55);
  await until(() => acts().join() === "stop", "「停止」が出ない");
  await press("#issueAct-stop");
  await until(() => document.body.textContent?.includes("#55 の停止を"), "停止が通らない");
  // 返事が届いた後（押せない見た目でない）に、替わったボタンに当たった 2 度目のタップ
  expect($("#issueAct-advance").getAttribute("aria-disabled")).toBeNull();
  await press("#issueAct-advance");
  await settle(100);
  expect(advances()).toEqual([]);
  expect(acts()).toEqual(["later", "advance"]);
});

test("停止できなければ、「停止」に戻して知らせる", async () => {
  await open(53);
  await until(() => acts().join() === "stop", "「停止」が出ない");
  window.__fail = { stop_issue: true };
  await press("#issueAct-stop");
  await until(() => document.body.textContent?.includes("停止の結果を確かめられませんでした"), "失敗を知らせない");
  await until(() => acts().join() === "stop", "「停止」に戻らない");
  expect(document.body.textContent).not.toContain("#53 の停止を");
});

test("オーナーのいない issue と、連絡係を起動しない den では「停止」を出さない", async () => {
  await open(90);
  await until(() => acts().join() === "later,advance", "Ready の issue のボタンが違う");
  const { payloads } = repoIssueScene;
  const quiet = { ...repoIssueScene, payloads: { ...payloads, daemon: { ...payloads.daemon, liaison: null } } } as unknown as typeof repoIssueScene;
  await open(55, quiet);
  await settle(100);
  expect(acts()).toEqual([]);
  await openPull(97, quiet);
  await settle(100);
  expect(acts()).toEqual([]);
});

const openPull = async (n: number, scene: typeof repoIssueScene = repoIssueScene) => {
  await openConsole({ path: `/r/${scope}?view=issues&issue=${n}`, scene });
  await until(() => document.querySelector("[data-testid=pull-head]")?.textContent?.includes(`#${n}`), `PR #${n} が出ない`);
};
/** 一覧の見出しと行を上から並べた字。 */
const list = () => $("#repoIssues").textContent ?? "";

test("キューの PR を停止すると「キュー」に替わって「イシューなし PR」に移り、「キュー」で戻る", async () => {
  await openPull(97);
  await until(() => acts().join() === "stop", "PR に「停止」が出ない");
  expect($("#issueAct-stop").getAttribute("aria-label")).toBe("PR #97 を停止する");
  expect(list().indexOf("#97")).toBeLessThan(list().indexOf("イシューなし PR"));
  const button = $("#issueAct-stop");
  button.click();
  button.click();
  await until(() => acts().join() === "advance", "押しても「キュー」に替わらない");
  await until(() => document.body.textContent?.includes(`PR #97 の停止を ${scope} に知らせました`), "知らせた人格を知らせない");
  expect(stops()).toEqual([{ repo: scope, issue: 97 }]);
  expect(document.querySelector("[data-testid=pull-col] [data-testid=owner]")).toBeNull();
  expect(document.querySelector("[data-testid=pull-head] [role=switch]")).toBeNull();
  expect(list().indexOf("#97")).toBeGreaterThan(list().indexOf("イシューなし PR"));
  await settle(700);
  await press("#issueAct-advance");
  await until(() => acts().join() === "stop", "「キュー」を押しても「停止」に戻らない");
  expect(advances()).toEqual([{ repo: scope, issue: 97, persona: scope }]);
  // den の返した一覧が届いた後も、キューに残る
  await settle(200);
  expect(acts()).toEqual(["stop"]);
  expect(list().indexOf("#97")).toBeLessThan(list().indexOf("イシューなし PR"));
});

test("オーナーのない PR には「キュー」を出し、信頼するアカウントが作成していない PR と、閉じた PR と、issue の PR の列には出さない", async () => {
  await openPull(99);
  await until(() => acts().join() === "advance", "オーナーのない PR に「キュー」が出ない");
  const { payloads } = repoIssueScene;
  const pulls = payloads.work.pulls.map((pr: { number: number }) => (pr.number === 99 ? { ...pr, trusted: false } : pr));
  await openPull(99, { ...repoIssueScene, payloads: { ...payloads, work: { ...payloads.work, pulls } } } as unknown as typeof repoIssueScene);
  await settle(100);
  expect(acts()).toEqual([]);
  await openPull(94);
  await settle(100);
  expect(acts()).toEqual([]);
  // issue を選んだときの PR の列のヘッダー
  await open(55);
  await until(() => acts().join() === "stop", "「停止」が出ない");
  expect(document.querySelector("[data-testid=pull-head] [data-issue-act]")).toBeNull();
});
