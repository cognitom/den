// コンソールのキーボードショートカット（#1379。console/keys.ts）を、ヘッドレス DOM（happy-dom）で押して確かめる。見た目は撮影（test/panel/shots-panel2-keys.mjs）が撮る。
// 場面は撮影と同じ railScene（リポジトリが 19 個）と repoIssuesScene（「外から」のシート）。444px（1 列）と 1440px（並べる幅）で、
// Alt+↑↓（一覧の隣のリポジトリ）・Alt+H・N・R・I・M（その画面）を押すたびに、着いたアドレスを確かめる。
// 入力欄・設定の画面・メニュー・「外から」のシート（444 でイシューの列を上に重ねた間も）では移らないことと、Esc で「外から」のシートを閉じ、
// シートの上に開いた設定の画面での Esc では閉じないこと、入力欄からの Esc と押し続けた Esc では「外から」のシートを閉じないこと、
// アドレスに「外から」の印があれば一覧が届く前も移らないこと、1440 でダイアログを閉じた直後とトーストが出ている間もキーを受けることを確かめる。
import { $, here, key, openConsole, press, settle, until, useConsoleDom } from "./console-dom.tsx";
import { describe, expect, test } from "bun:test";
import { railScene, repoIssuesScene } from "./panel/scenes.mjs";

useConsoleDom();

const SIZES = [
  { width: 444, height: 858, phone: true },
  { width: 1440, height: 960, phone: false },
];
const order = railScene.order as string[];
const rail = (path: string, size: { width: number; height: number }) => openConsole({ path, scene: railScene, width: size.width, height: size.height });
const issues = (path: string, size: { width: number; height: number }) => openConsole({ path, scene: repoIssuesScene, width: size.width, height: size.height });

/** 入力欄にフォーカスを置いて fn を呼び、外す。 */
async function inProbe(fn: () => Promise<void>) {
  const el = document.body.appendChild(document.createElement("input"));
  el.focus();
  await fn();
  el.remove();
}

/** 設定のメニューを開く（1 列では、先に「☰」で一覧を重ねる）。 */
async function openMenu(phone: boolean) {
  if (phone) await press("#drawerBtn");
  await press("#acctbtn");
  await until(() => document.querySelector("#acctmenu:not([hidden])"), "設定のメニューが開かない");
}

for (const size of SIZES) describe(`${size.width}px`, () => {
  test("Alt+↑↓ と Alt+H・N・R・I・M で移り、移らない所では移らない", async () => {
    await rail(`/r/${railScene.scope}?view=issues`, size);
    // 一覧の先頭では Alt+↑ で移らない。Alt+↓ で隣へ、Alt+M で担当へ（リポジトリのまま）、担当で Alt+↑ で戻る
    await key("Alt+ArrowUp");
    expect(here()).toBe(`/r/${order[0]}?view=issues`);
    await key("Alt+ArrowDown");
    expect(here()).toBe(`/r/${order[1]}?view=issues`);
    await key("Alt+KeyM");
    expect(here()).toBe(`/r/${order[1]}?view=members`);
    await key("Alt+ArrowUp");
    expect(here()).toBe(`/r/${order[0]}?view=members`);
    // Alt+R・N・H で、リポジトリ・通知・ホームへ。ホームでは Alt+↑↓ で移らない。Shift と一緒では移らない
    await key("Alt+KeyR");
    expect(here()).toBe(`/r/${order[0]}?view=repos`);
    await key("Alt+KeyN");
    expect(here()).toBe(`/r/${order[0]}?view=inbox`);
    await key("Alt+KeyH");
    expect(here()).toBe(`/r/${order[0]}?view=home`);
    await key("Alt+ArrowDown");
    expect(here()).toBe(`/r/${order[0]}?view=home`);
    await key("Alt+Shift+KeyI");
    expect(here()).toBe(`/r/${order[0]}?view=home`);
    await key("Alt+KeyI");
    expect(here()).toBe(`/r/${order[0]}?view=issues`);
    // 入力欄では移らない
    await inProbe(() => key("Alt+KeyH"));
    expect(here()).toBe(`/r/${order[0]}?view=issues`);
    // 設定のメニューを開いている間は移らず、メニューも閉じない
    await openMenu(size.phone);
    await key("Alt+KeyH");
    expect(here()).toBe(`/r/${order[0]}?view=issues`);
    expect(document.querySelector("#acctmenu:not([hidden])")).not.toBeNull();
    // 設定の画面では移らない
    await press("#openStore");
    await until(() => document.getElementById("store"), "設定の画面が開かない");
    await key("Alt+KeyH");
    await key("Alt+ArrowDown");
    expect(here()).toBe(`/r/${order[0]}?view=issues`);
  });

  test("アドレスに「外から」の印があれば、一覧が届く前（シートを出す前）も移らない", async () => {
    // この場面には「外から」のイシューがなく、シートは出ない
    await rail(`/r/${railScene.scope}?view=issues&ext=1`, size);
    await settle(100);
    expect(here()).toBe(`/r/${railScene.scope}?view=issues&ext=1`);
    await key("Alt+ArrowDown");
    expect(here()).toBe(`/r/${railScene.scope}?view=issues&ext=1`);
  });

  test("「外から」のシートでは移らず、Esc で閉じる。入力欄からの Esc では閉じない", async () => {
    const base = `/r/${repoIssuesScene.scope}?view=issues`;
    await issues(base, size);
    await press(await until(() => document.getElementById("extOpen"), "「外から」がない"));
    await until(() => document.getElementById("extSheet"), "「外から」のシートが開かない");
    await key("Alt+KeyH");
    expect(here()).toBe(`${base}&ext=1`);
    await inProbe(() => key("Escape"));
    expect(document.getElementById("extSheet")).not.toBeNull();
    expect(here()).toBe(`${base}&ext=1`);
    await key("Escape");
    await until(() => !document.getElementById("extSheet"), "Esc で「外から」のシートが閉じない");
    expect(here()).toBe(base);
  });

  test("「外から」のシートの上に開いた設定の画面では、Esc で見えていないシートも設定の画面も閉じない", async () => {
    await issues(`/r/${repoIssuesScene.scope}?view=issues`, size);
    await press(await until(() => document.getElementById("extOpen"), "「外から」がない"));
    await until(() => document.getElementById("extSheet"), "「外から」のシートが開かない");
    await openMenu(size.phone);
    await press("#openStore");
    await until(() => document.getElementById("store"), "設定の画面が開かない");
    const at = here();
    await key("Escape");
    expect(document.getElementById("store")).not.toBeNull();
    expect(here()).toBe(at);
  });

  if (size.phone) {
    test("1 列で「外から」のシートの行からイシューの列を上に重ねても、シートを開いている間は移らない", async () => {
      await issues(`/r/${repoIssuesScene.scope}?view=issues`, size);
      await press(await until(() => document.getElementById("extOpen"), "「外から」がない"));
      const row = await until(() => document.querySelector("#extSheet li button"), "「外から」のシートに行がない");
      await press(row);
      await until(() => new URLSearchParams(location.search).has("issue"), "行を押してもイシューの列を重ねない");
      const at = here();
      await key("Alt+ArrowDown");
      await key("Alt+KeyH");
      expect(here()).toBe(at);
    });

    test("Esc を押し続けても、閉じるのは 1 つだけ（重ねた一覧の後に「外から」のシートを閉じない）", async () => {
      await issues(`/r/${repoIssuesScene.scope}?view=issues`, size);
      await press(await until(() => document.getElementById("extOpen"), "「外から」がない"));
      await until(() => document.getElementById("extSheet"), "「外から」のシートが開かない");
      await press("#drawerBtn");
      await until(() => document.querySelector("#drawer[data-open]"), "一覧を重ねない");
      await key("Escape");
      await until(() => !document.querySelector("#drawer[data-open]"), "Esc で重ねた一覧が閉じない");
      await key("Escape", { repeat: true });
      expect(document.getElementById("extSheet")).not.toBeNull();
    });
  } else {
    // ヘッドレス DOM では閉じ終えた後のキーを受けるかだけを見る。閉じた直後のキーは、本物のブラウザの撮影で確かめる（shots-panel2-keys.mjs の 1440 の明るい画面）
    test("ダイアログを閉じてすぐ、キーを受ける", async () => {
      await rail(`/r/${railScene.scope}?view=members`, size);
      await press(await until(() => document.getElementById("navSupport"), "サポートがない"));
      // Esc はフォーカスのある要素に送るので、ダイアログにフォーカスが移ってから押す
      await until(() => document.getElementById("supportDlg")?.contains(document.activeElement), "サポートのダイアログが開かない");
      await key("Escape");
      await until(() => !document.getElementById("supportDlg"), "Esc でダイアログが閉じない");
      await key("Alt+KeyR");
      expect(here()).toBe(`/r/${railScene.scope}?view=repos`);
    });

    test("トースト（role=alertdialog・aria-modal=false）が出ている間も、キーを受ける", async () => {
      await rail("/r/polar?view=members", size);
      // 質問のカードの「チャットで答える」で、コピーの知らせを出す（開く先のタブは開かない）
      // 差し替えた window.open は、テストの後で戻す
      const open = window.open;
      window.open = () => null;
      try {
        const answer = await until(() => [...document.querySelectorAll<HTMLElement>("button, a, [role=button]")].find((el) => el.textContent?.includes("チャットで答える")), "「チャットで答える」がない");
        await press(answer);
        await until(() => document.querySelector('[role="alertdialog"][aria-modal="false"]'), "トーストが出ない");
        await key("Alt+KeyR");
        expect(here()).toBe("/r/polar?view=repos");
        expect(document.querySelector('[role="alertdialog"][aria-modal="false"]')).not.toBeNull();
      } finally {
        window.open = open;
      }
    });
  }
});
