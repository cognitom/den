// 設定の画面（console/StoreView.tsx・MeetingView.tsx。#1357）の開け閉めと履歴（console/history.ts）を、ヘッドレス DOM（happy-dom）で確かめる。
// 場面は記録の詳細を開ける recordScene と、設定のツールの代用品（test/panel/shots-store.mjs の fakeCanon）。撮影（shots-panel2-settings.mjs）は、画面の形を撮り、読み直しの確かめ（本物の page.reload()。store-reload-1440）をする。
import { $, back, key, openConsole, press, resize, settle, until, useConsoleDom } from "./console-dom.tsx";
import { expect, test } from "bun:test";
import { recordScene } from "./panel/scenes.mjs";
import { CANONS, fakeCanon } from "./panel/shots-store.mjs";

useConsoleDom();

/** 設定の様子を「つないで送っている」形にする（時刻は今からのずれを今の時刻に直す。shots-store.mjs の setCanon と同じ）。 */
function setCanon() {
  const c = CANONS.on;
  const now = Date.now();
  const at = (v: number | null) => (v === null ? null : now + v);
  const w = window as unknown as Record<string, unknown>;
  w.__canon = { ...c, push: c.push && { ...c.push, pushed_at: at(c.push.pushed_at), retry_at: at(c.push.retry_at) } };
  w.__canonCalls = [];
  w.__canonFail = null;
}
const fakes = [fakeCanon, setCanon];
const open = (path: string, width = 1440, height = 960) => openConsole({ path, scene: recordScene, width, height, fakes });
const scope = recordScene.scope;

/** 今の様子（設定の画面・記録の詳細・アドレス・履歴の項目）。 */
const state = () => {
  const q = new URLSearchParams(location.search);
  return { store: !!document.getElementById("store"), meeting: !!document.getElementById("meeting"), record: document.getElementById("record")?.dataset.shape ?? null, at: q.has("at"), view: q.get("view"), st: history.state };
};

/** 設定のメニューを開いて、項目 id を押す。並べられない幅では、先に「☰」でドロワーを開く。 */
async function fromMenu(id: string) {
  if (!document.documentElement.classList.contains("den-dock")) await press("#drawerBtn");
  await press("#acctbtn");
  await until(() => document.querySelector("#acctmenu:not([hidden])"), "設定のメニューが開かない");
  await press(`#${id}`);
}

test("固定した記録の詳細の上に開いた設定の画面: Esc でも 1 列に狭めても閉じず、「‹」で閉じると詳細を全面に出し、戻るで詳細を閉じる", async () => {
  await open(`/r/${scope}?view=issues&issue=55`);
  const row = () => $('#issueLogScroll [data-record-seq="913"] [role=button], #issueLogScroll [data-record-seq="913"] button, #issueLogScroll [data-record-seq="913"]');
  await until(() => document.querySelector('#issueLogScroll [data-record-seq="913"]'), "記録の行がない");
  // 固定して開いた詳細（積まない）にする
  await press(row());
  await press(await until(() => document.getElementById("recordPin"), "詳細の固定のボタンがない"));
  await press("#recordClose");
  await until(() => !document.getElementById("record"), "✕ で詳細を閉じない");
  await press(row());
  await until(() => document.querySelector('#record[data-shape="pin"]'), "固定した形で詳細を開かない");
  await fromMenu("openStore");
  await until(() => document.getElementById("store"), "設定の画面が開かない");
  // Esc では見えない詳細を閉じない（Esc はフォーカスのある要素に送るので、設定の画面にフォーカスが移ってから押す）
  await until(() => document.getElementById("store")?.contains(document.activeElement), "設定の画面にフォーカスが移らない");
  await key("Escape");
  await settle(50);
  expect(state()).toMatchObject({ store: true, at: true });
  // 1 列に狭めても、設定の画面を閉じない
  await resize(444, 960);
  expect(state()).toMatchObject({ store: true, at: true });
  // 「‹」で閉じると詳細を全面に出し、戻るで詳細を閉じる
  await press("#storeBack");
  await until(() => !document.getElementById("store") && document.getElementById("record")?.dataset.shape === "full", "「‹」で閉じても、詳細を全面に出さない");
  await back();
  await until(() => !document.getElementById("record") && !document.getElementById("store") && new URLSearchParams(location.search).get("issue") === "55", "全面にした詳細を戻るで閉じない");
});

test("重ねた一覧から開き直した設定の画面からほかの表示へ移っても、戻るで設定の画面を開き直さない", async () => {
  await open(`/r/${scope}?view=issues`);
  await fromMenu("openStore");
  await until(() => document.getElementById("store"), "設定の画面が開かない");
  await press("#drawerMenu");
  await press("#drawerMenu");
  await until(() => history.state?.layer === "drawer", "設定の画面に一覧を重ねられない");
  await fromMenu("openMeeting");
  await until(() => document.getElementById("meeting"), "会議の画面が開かない");
  await press("#nav-home");
  await until(() => !document.getElementById("meeting") && !document.getElementById("store") && new URLSearchParams(location.search).get("view") === "home", "設定の画面からホームへ移れない");
  await back();
  const v = state();
  expect({ store: v.store, meeting: v.meeting, settings: v.st?.settings ?? null, view: v.view }).toEqual({ store: false, meeting: false, settings: null, view: "issues" });
});

test("レールだけを並べる幅（883px）で、設定の画面に重ねた一覧のレールからほかの表示へ移っても、戻るで設定の画面か一覧を開き直さない", async () => {
  await open(`/r/${scope}?view=issues`, 883, 727);
  await fromMenu("openStore");
  await until(() => document.getElementById("store"), "設定の画面が開かない");
  await press("#drawerMenu");
  await until(() => history.state?.layer === "drawer" && history.state?.settings === "store", "883px で設定の画面に一覧を重ねられない");
  await press("#nav-home");
  await until(() => !document.getElementById("store") && new URLSearchParams(location.search).get("view") === "home", "重ねた一覧からホームへ移れない");
  await back();
  const v = state();
  expect({ store: v.store, settings: v.st?.settings ?? null, layer: v.st?.layer ?? null, view: v.view }).toEqual({ store: false, settings: null, layer: null, view: "issues" });
});
