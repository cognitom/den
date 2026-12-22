// 設定の「アカウント」の画面（console/AccountView.tsx。#1425）の動きを、仮の DOM で確かめる。
// 場面は accountScene（stub.mjs の list_signins とサインインの代用品）。撮影（shots-panel2-account.mjs）は見た目を撮る。
import { $, back, here, openConsole, press, settle, until, useConsoleDom } from "./console-dom.tsx";
import { expect, test } from "bun:test";
import { SIGNIN_PROFILE, accountScene } from "./panel/scenes.mjs";

useConsoleDom();

/** /logout の POST を残し、断る（4xx。コンソールはログインの画面へ移らない）。 */
function fakeLogout() {
  type Fetch = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
  const w = window as unknown as { __logouts: string[]; fetch: Fetch };
  w.__logouts = [];
  const inner = w.fetch;
  w.fetch = async (input, init) => {
    const url = new URL(typeof input === "string" ? input : (input as Request).url, location.href);
    if (url.pathname !== "/logout") return inner(input, init);
    w.__logouts.push(init?.method ?? "GET");
    await new Promise((r) => setTimeout(r, 50));
    return new Response(JSON.stringify({ error: "forbidden", message: "断りました" }), { status: 403, headers: { "Content-Type": "application/json" } });
  };
}
const logouts = () => (window as unknown as { __logouts: string[] }).__logouts;
const open = (path: string, width = 444) => openConsole({ path, scene: accountScene, width, height: 858, fakes: [fakeLogout] });

/** 設定のメニューを開いて、項目 id を押す。並べられない幅では、先に「☰」でドロワーを開く。 */
async function fromMenu(id: string) {
  if (!document.documentElement.classList.contains("den-dock")) await press("#drawerBtn");
  await press("#acctbtn");
  await until(() => document.querySelector("#acctmenu:not([hidden])"), "設定のメニューが開かない");
  await press(`#${id}`);
}
const rows = () => [...document.querySelectorAll<HTMLElement>("#account [data-profile]")];

test("設定のメニューは「アカウント」から並び、ログアウトと区切りの線を持たない", async () => {
  await open("/r/den?view=inbox", 1440);
  await press("#acctbtn");
  const menu = (await until(() => document.querySelector("#acctmenu:not([hidden])"), "設定のメニューが開かない"))!;
  expect([...menu.querySelectorAll("[role=menuitem]")].map((el) => el.textContent)).toEqual(["アカウント", "保存とバックアップ", "ログフィルター", "コマンドフィルター", "会議と共有のメモリ"]);
  expect(menu.querySelector("[role=separator]")).toBeNull();
  expect(menu.querySelector("#logout")).toBeNull();
});

test("「アカウント」の画面: プロファイルをアカウントごとの段にまとめ、行を押すとそのプロファイルの「サインイン」の画面を重ね、戻るでこの画面に戻る", async () => {
  await open("/r/den?view=inbox");
  await fromMenu("openAccount");
  await until(() => rows().length === 3, "プロファイルの行が出ない");
  // 段の見出しはメールアドレスか組織の名前で、Team の段だけ右端に「Team」
  const heads = [...document.querySelectorAll("#account section h3")].map((h) => h.textContent);
  expect(heads).toEqual(["tsutomu@example.com", "librizeTeam"]);
  expect(rows().map((r) => r.textContent)).toEqual([
    "~/.claudeリポジトリ 142/14 まで",
    "~/.claude-dotfilesリポジトリ 11/20 09:00 に切れます",
    "~/.claude-librizeリポジトリ 3切れました",
  ]);
  expect([...document.querySelectorAll("#accountBody h2")].map((h) => h.textContent)).toEqual(["Claude", "den"]);
  const before = here();
  const was = history.state;
  await press(rows().find((r) => r.dataset.profile === SIGNIN_PROFILE));
  await until(() => document.getElementById("signin"), "「サインイン」の画面が開かない");
  expect(new URLSearchParams(location.search).get("signin")).toBe(SIGNIN_PROFILE);
  expect(document.getElementById("account")).toBeNull();
  await back();
  await until(() => document.getElementById("account") && !document.getElementById("signin"), "戻るで「アカウント」の画面に戻らない");
  expect(here()).toBe(before);
  expect(history.state).toEqual(was);
});

test("「アカウント」の画面: 読んでから 60 秒の間は開き直しても読み直さないが、「サインイン」の画面で済んだら、戻ったときに読み直す", async () => {
  const lists = () => (window as unknown as { __calls: Array<{ tool: string }> }).__calls.filter((c) => c.tool === "list_signins").length;
  const roundTrip = async () => {
    await press(rows().find((r) => r.dataset.profile === SIGNIN_PROFILE));
    await until(() => document.getElementById("signin")?.dataset.state, "「サインイン」の画面が開かない");
    await back();
    await until(() => rows().length === 3, "戻るで「アカウント」の画面に戻らない");
    await settle(50);
  };
  // 済んでいない「サインイン」の画面から戻っても読み直さない
  await openConsole({ path: "/r/den?view=inbox", scene: accountScene, width: 444, height: 858 });
  await fromMenu("openAccount");
  await until(() => rows().length === 3, "プロファイルの行が出ない");
  await settle(50);
  const first = lists();
  await roundTrip();
  expect(lists()).toBe(first);
  // 済んだ「サインイン」の画面から戻ったら読み直す
  const done = { ...accountScene, payloads: { ...accountScene.payloads, signin: { ...accountScene.payloads.signin, state: "done", expires_at: Date.now() + 30 * 864e5 } } };
  await openConsole({ path: "/r/den?view=inbox", scene: done, width: 444, height: 858 });
  await fromMenu("openAccount");
  await until(() => rows().length === 3, "プロファイルの行が出ない");
  await settle(50);
  const before = lists();
  await roundTrip();
  expect(lists()).toBeGreaterThan(before);
});

test("「アカウント」の画面のログアウトの行で、この端末をログアウトする（送っている間に押し直しても 1 回だけ）", async () => {
  await open("/r/den?view=inbox");
  await fromMenu("openAccount");
  await until(() => rows().length === 3, "プロファイルの行が出ない");
  expect($("#logoutNote").textContent).toContain("人格のセッションは止まりません");
  await press("#logout");
  // 送っている間は、行を消さずに押せない形にする
  expect($("#logout").hasAttribute("disabled")).toBe(true);
  await press("#logout");
  await settle(120);
  expect(logouts()).toEqual(["POST"]);
  expect($("#logout").hasAttribute("disabled")).toBe(false);
});
