// 「サインイン」の画面（console/SigninView.tsx・signin-data.ts。#1409）の動きを、仮の DOM で確かめる。
// 場面は signinScene（サポートの名前のアカウントの通知と、stub.mjs のサインインの代用品）。撮影（shots-panel2-signin.mjs）は形ごとの見た目を撮る。
import { $, back, here, openConsole, press, settle, until, useConsoleDom } from "./console-dom.tsx";
import { expect, test } from "bun:test";
import { fireEvent } from "@testing-library/dom";
import { SIGNIN_PROFILE, signinScene } from "./panel/scenes.mjs";
import { fakePush } from "./panel/shots-notify.mjs";

useConsoleDom();

const CODE = "a1b2C3d4e5F6g7h8#9i0J1k2L3m4";
type Tab = { opener: unknown; location: { href: string }; closed: boolean; close(): void; target?: string };
/** 押したその場で開くタブの代用品。開いたタブを window.__tabs に残す。本物と同じく、開くとこのページから離れる（blur）。 */
function fakeOpen() {
  const w = window as unknown as { __tabs: Tab[]; open: (url?: string) => Tab };
  w.__tabs = [];
  w.open = (url?: string, target?: string) => {
    const tab: Tab = { opener: window, location: { href: url || "about:blank" }, closed: false, close() { this.closed = true; }, target };
    w.__tabs.push(tab);
    window.dispatchEvent(new Event("blur"));
    return tab;
  };
}
const tabs = () => (window as unknown as { __tabs: Tab[] }).__tabs;
const calls = () => (window as unknown as { __calls: Array<{ tool: string; input: Record<string, unknown> }> }).__calls.filter((c) => c.tool.includes("signin"));
const sceneWith = (signin: Record<string, unknown>) => ({ ...signinScene, payloads: { ...signinScene.payloads, signin: { ...signinScene.payloads.signin, ...signin } } });
const open = (path: string, scene = signinScene) => openConsole({ path, scene, width: 444, height: 858, fakes: [fakeOpen] });
const stateOf = () => document.getElementById("signin")?.dataset.state ?? null;
const text = () => document.getElementById("signinBody")?.textContent ?? "";
/** 承認の画面から戻ってきた（タブを開いたときに離れていて、ここで戻る）。 */
const comeBack = () => window.dispatchEvent(new Event("focus"));
const OPEN_PAGE = "サインインの画面を開く";
const codeBox = () => document.querySelector<HTMLInputElement>('#signin input[aria-label="コード"]');
const submit = () => [...document.querySelectorAll<HTMLButtonElement>("#signin button")].find((b) => b.textContent?.includes("サインインする"));

test("アカウントの通知のカードの「サインインの画面を開く」で、そのプロファイルの「サインイン」の画面を開く。承認の画面を開き、戻ってきたらコードを貼り付けて済ませ、「閉じる」で通知の画面に戻る", async () => {
  await open("/r/den?view=inbox");
  const card = (await until(() => document.querySelector('[data-kind="account"][data-qid="#q51"]'), "アカウントの通知のカードがない"))!;
  expect(card.textContent).toContain("アカウント");
  expect(card.textContent).toContain(`Claude のサインイン（${SIGNIN_PROFILE}）が切れました。`);
  const inbox = here();
  await press([...card.querySelectorAll("button")].find((b) => b.textContent?.includes(OPEN_PAGE)));
  await until(() => stateOf() === "idle", "「サインイン」の画面が開かない");
  expect(new URLSearchParams(location.search).get("signin")).toBe(SIGNIN_PROFILE);
  expect(text()).toContain("Claude にサインインし直す");
  expect(text()).toContain(`${SIGNIN_PROFILE} のサインインが切れました。`);
  expect(codeBox()).toBeNull();

  // 始める: 押したその場でタブを開き、den が受け取った承認の画面のアドレスへ移す。開いたタブからはこのページを触れない
  await press([...document.querySelectorAll("#signin button")].find((b) => b.textContent?.includes("承認の画面を開く")));
  await until(() => stateOf() === "waiting", "承認を待つ形にならない");
  expect(tabs()).toHaveLength(1);
  expect({ href: tabs()[0]!.location.href, opener: tabs()[0]!.opener }).toEqual({ href: "https://claude.ai/oauth/authorize?code=true&state=fake", opener: null });
  expect(text()).toContain("承認を待っています");
  expect(document.querySelector<HTMLAnchorElement>("#signin a[href^='https://claude.ai/']")?.textContent).toContain("承認の画面を開き直す");
  expect(codeBox()).toBeNull();

  // 戻ってきたら貼り付けの段。欄にはパスワードマネージャーの自動入力を出させない。コードの形でないものは送らずにはじく
  comeBack();
  const box = (await until(codeBox, "戻ってきても貼り付けの欄が出ない"))!;
  expect({ auto: box.getAttribute("autocomplete"), op: box.getAttribute("data-1p-ignore"), lp: box.getAttribute("data-lpignore") }).toEqual({ auto: "off", op: "true", lp: "true" });
  fireEvent.change(box, { target: { value: "ちょっと待って" } });
  await settle();
  await press(submit());
  await until(() => text().includes("承認の画面に出たコードをそのまま貼り付けてください"), "形の違うコードをはじかない");
  expect(calls().filter((c) => c.tool === "send_signin_code")).toEqual([]);
  fireEvent.change(codeBox()!, { target: { value: ` ${CODE} ` } });
  await settle();
  await press(submit());
  await until(() => stateOf() === "done", "済んだ形にならない");
  expect(calls().filter((c) => c.tool === "send_signin_code").map((c) => c.input)).toEqual([{ profile: SIGNIN_PROFILE, code: CODE }]);
  expect(text()).toContain("サインインしました");
  expect(text()).toContain(`${SIGNIN_PROFILE} は 2/20 まで使えます。`);

  // 「閉じる」で、開いた通知の画面に戻る（積んだ項目を戻る）
  await press([...document.querySelectorAll("#signin button")].find((b) => b.textContent === "閉じる"));
  await until(() => !document.getElementById("signin"), "「閉じる」で閉じない");
  expect(here()).toBe(inbox);
});

test("ブラウザ通知から開いた画面（/?signin=…）: 承認を待っていれば初めから貼り付けの段で、失敗したらわけとプロファイルの今の様子と、始めと同じ「承認の画面を開く」を出し、押すと承認を待つ形に戻る。「‹」はアドレスから外す", async () => {
  await open(`/?signin=${encodeURIComponent(SIGNIN_PROFILE)}`, sceneWith({ state: "waiting", fail: true }));
  await until(() => stateOf() === "waiting", "承認を待つ形で開かない");
  fireEvent.change((await until(codeBox, "初めから貼り付けの段にならない"))!, { target: { value: CODE } });
  await settle();
  await press(submit());
  await until(() => stateOf() === "failed", "失敗の形にならない");
  expect(document.querySelector("#signinBody h2")?.textContent).toBe("サインインできませんでした");
  expect(document.querySelector("#signinBody p")?.textContent).toBe(`コードが合いませんでした。${SIGNIN_PROFILE} はまだ切れたままです。`);
  expect(document.querySelector("#signinBody p code")?.textContent).toBe(SIGNIN_PROFILE);
  expect([...document.querySelectorAll("#signin button")].map((b) => b.textContent).filter((t) => t !== "")).toEqual(["承認の画面を開く"]);
  await press([...document.querySelectorAll("#signin button")].find((b) => b.textContent?.includes("承認の画面を開く")));
  await until(() => stateOf() === "waiting", "やり直しても承認を待つ形にならない");
  expect(calls().filter((c) => c.tool === "start_signin")).toHaveLength(1);
  expect(tabs()).toHaveLength(1);
  // ブラウザ通知から開いた（積んでいない）ので、「‹」はアドレスから外す
  await press("#signinBack");
  await until(() => !document.getElementById("signin"), "「‹」で閉じない");
  expect(new URLSearchParams(location.search).has("signin")).toBe(false);
});

test("開いているコンソールにアカウントの通知のブラウザ通知が届いたら（service worker の知らせ）、今の画面の上に「サインイン」の画面を重ね、戻るで元の画面に戻る。ほかの通知は通知の画面を開く", async () => {
  await openConsole({ path: "/r/den?view=issues", scene: signinScene, width: 444, height: 858, fakes: [fakeOpen, fakePush] });
  const before = here();
  const sw = (data: unknown) => (window as unknown as { __swMessage: (d: unknown) => void }).__swMessage(data);
  await settle(50);
  sw({ den: "inbox", url: `/?signin=${encodeURIComponent(SIGNIN_PROFILE)}` });
  await until(() => document.getElementById("signin"), "「サインイン」の画面を重ねない");
  expect(new URLSearchParams(location.search).get("view")).toBe("issues");
  await back();
  await until(() => !document.getElementById("signin"), "戻るで閉じない");
  expect(here()).toBe(before);
  sw({ den: "inbox", url: "/?inbox" });
  await until(() => new URLSearchParams(location.search).get("view") === "inbox", "ほかの通知で通知の画面を開かない");
});

test("「サインイン」の画面は戻るで閉じ、知らないプロファイルは読み込めなかった形にする", async () => {
  await open("/r/den?view=inbox");
  const card = (await until(() => document.querySelector('[data-kind="account"]'), "アカウントの通知のカードがない"))!;
  await press([...card.querySelectorAll("button")].find((b) => b.textContent?.includes(OPEN_PAGE)));
  await until(() => document.getElementById("signin"), "「サインイン」の画面が開かない");
  await back();
  await until(() => !document.getElementById("signin") && new URLSearchParams(location.search).get("view") === "inbox", "戻るで閉じない");

  await open(`/r/den?signin=${encodeURIComponent("~/.claude-nope")}`);
  await until(() => stateOf() === "error", "知らないプロファイルで、読み込めなかった形にならない");
  expect(text()).toContain("プロファイルが見つかりません");
  expect($("#signinBack")).toBeTruthy();
});

/** den のアプリ（TWA）の中で開いた印（console/app.ts）。 */
function fakeApp() {
  sessionStorage.setItem("den:app", "1");
}

test("den のアプリの中では、画面を開いたら始めておき、「承認の画面を開く」で localhost へ戻るアドレスをアプリへのリンクで渡す。コードの貼り付けの段は出さない", async () => {
  await openConsole({ path: `/r/den?view=inbox&signin=${encodeURIComponent(SIGNIN_PROFILE)}`, scene: signinScene, width: 444, height: 858, fakes: [fakeOpen, fakeApp] });
  // 開いたら始めておく（押す前に、アプリに渡すアドレスを受け取っておく）
  await until(() => stateOf() === "waiting", "開いても始めない");
  expect(calls().map((c) => c.tool)).toContain("start_signin");
  // 始めておいても、アプリに渡すまでは ① が今の段で、ボタンは「承認の画面を開く」
  expect(text()).not.toContain("承認すると、ここへ戻ります");
  await press([...document.querySelectorAll("#signin button")].find((b) => b.textContent === "承認の画面を開く"));
  await settle(50);
  // 新しいタブは開かず、このタブのまま、アプリへのリンク（localhost へ戻るアドレスを添える）へ移る
  const local = "https://claude.ai/oauth/authorize?code=true&redirect_uri=http%3A%2F%2Flocalhost%3A54545%2Fcallback&state=fake";
  expect(tabs().map((t) => ({ href: t.location.href, target: t.target }))).toEqual([{ href: `intent://open?url=${encodeURIComponent(local)}#Intent;scheme=den-signin;package=io.github.cognitom.den;end`, target: "_self" }]);
  expect(text()).toContain("承認すると、ここへ戻ります");
  comeBack();
  await settle(50);
  expect(codeBox()).toBeNull();
});

test("den のアプリの中でも、localhost へ戻るアドレスがなければ、ブラウザと同じくタブで開いてコードを貼り付けてもらう", async () => {
  await openConsole({ path: `/r/den?view=inbox&signin=${encodeURIComponent(SIGNIN_PROFILE)}`, scene: sceneWith({ noLocal: true }), width: 444, height: 858, fakes: [fakeOpen, fakeApp] });
  await until(() => stateOf() === "waiting", "開いても始めない");
  await press([...document.querySelectorAll("#signin button")].find((b) => b.textContent === "承認の画面を開く"));
  await until(() => tabs().length === 1 && tabs()[0]!.location.href.startsWith("https://claude.ai/"), "タブで開かない");
  expect(tabs()[0]!.target).toBe("_blank");
  comeBack();
  await until(codeBox, "戻ってきても貼り付けの欄が出ない");
});
