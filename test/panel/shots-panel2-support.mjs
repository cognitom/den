// コンソール（console/。#1343）のサポートの開き方（#1359。console/Support.tsx・support-data.ts）を撮って確かめる。jobs.mjs から呼ぶ。
// 場面は supportScene と、サポートの代用品（shots-support.mjs の fakeSupport）。/r/<短縮名> を開いて操作し、形ごとに撮る。
// 画像は support-<幅>-<明暗>-<形>.png。360px と 1440px（大きな画面。html の den-large）を明暗で撮る。
//   dialog（動いている）・dialog-off（オフ）・dialog-new（session_url がまだない）・dialog-wait（オンにして待つ間）・dialog-fail（開けなかった）・
//   store（保存とバックアップの画面の右上の「🛟 サポート」）・store-busy（オフで押して turn_on している間）
// 確かめること:
//   - 撮った形で、ページとダイアログが横にスクロールしない
//   - 「開く」と右上のボタンを素早く 2 度押しても、turn_on を 1 回だけ送る
//   - turn_on が返らなくても、時間切れで「オンにしています…」を外して知らせる。den で続いているかもしれないので、サポートの状態が替わるまでは送り直さない
//   - ダイアログの中で待っている間に時間切れになっても、あきらめずに待ち続け、送り直さない
//   - 「開く ↗」を Ctrl を押しながら押すと（後ろのタブで開く）、ダイアログを閉じない
//   - バーの見出しは右上のボタンの手前で止める（ボタンの下に潜らない）
//   - 待つ間は den を読みに行かない（人格の一覧は den の知らせで替わるのを見るだけ）
//   - 1 列で重ねた一覧の上に出したダイアログは、Esc でダイアログだけを閉じ、「サポート」にフォーカスを戻す
import { NEW, OFF, SIZES, URL, fakeSupport } from "./shots-support.mjs";

/** 撮る大きさと明暗。 */
export const PANEL2_SUPPORT_SIZES = ["light", "dark"].flatMap((colorScheme) => SIZES.map((s) => ({ ...s, colorScheme })));

/**
 * 画面を測る。横にスクロールする所（ページとダイアログ）と、保存とバックアップの画面のバーの見出しの字の右端から右上のボタンの左端まで（CSS の px。大きな画面の倍率で割る）。
 */
const measure = (page) => page.evaluate(() => {
  const z = document.documentElement.currentCSSZoom || 1;
  const own = (el) => [...el.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent).join("").replace(/\s+/g, " ").trim();
  const dlg = document.querySelector("[data-testid=dialog]");
  const head = document.querySelector("[data-testid=store-head]");
  const btn = document.getElementById("supportOpen");
  const title = head ? [...head.querySelectorAll("*")].find((el) => own(el) === "保存とバックアップ") : null;
  return {
    gap: title && btn ? Math.round((btn.getBoundingClientRect().left - title.getBoundingClientRect().right) / z) : null,
    over: [document.documentElement, dlg].filter((el) => el && el.scrollWidth - el.clientWidth > 1).map((el) => el.id || el.tagName).join(),
  };
});

/** サポートの開き方を撮って確かめる。違う点を出し、1 つでもあれば false を返す。 */
export async function panel2SupportShots({ browser, scene, origin, addStub, out, shot, size }) {
  const { width, height, colorScheme, options } = size;
  const wrong = [];
  const errors = [];
  const name = (what) => `support-${width}-${colorScheme}-${what}.png`;
  const context = await browser.newContext({ viewport: { width, height }, colorScheme, ...options });
  const page = await context.newPage();
  page.on("pageerror", (error) => errors.push(error.message));
  await addStub(page, { scope: scene.scope, payloads: scene.payloads, storage: scene.storage, client: scene.client }, () => page.addInitScript(fakeSupport));
  let last = null;
  const shoot = async (what) => {
    await page.mouse.move(width - 5, height - 5);
    // 2 度押しで選ばれた字の色を写さない
    await page.evaluate(() => getSelection()?.removeAllRanges());
    await page.evaluate(() => document.fonts.ready);
    await page.waitForTimeout(250);
    const got = await measure(page);
    if (got.over) wrong.push(`${what}: 横スクロール ${got.over}`);
    if (got.gap !== null && got.gap < 0) wrong.push(`${what}: バーの見出しが右上のボタンの下に潜る（${got.gap}px）`);
    await shot(page, name(what));
    last = what;
  };
  /** サポートの状態を変える（一覧に当て、den が変わったことを知らせる）。止めている turn_on は断って片付ける。 */
  const setSup = async (sup, turnOn = "hold") => {
    await page.evaluate(([sup, turnOn]) => { window.__turnOnFlush(); window.__sup = sup; window.__turnOn = turnOn; window.__poll(); }, [sup, turnOn]);
    await page.waitForTimeout(400);
  };
  const docked = () => page.evaluate(() => document.documentElement.classList.contains("den-dock"));
  const drawerOpen = () => page.evaluate(() => !!document.querySelector("#drawer[data-open]"));
  const openDrawer = async () => {
    if ((await docked()) || (await drawerOpen())) return;
    await page.click("#drawerBtn");
    await page.waitForFunction(() => !!document.querySelector("#drawer[data-open]"));
    await page.waitForTimeout(400);
  };
  const openDialog = async () => {
    await openDrawer();
    await page.click("#navSupport");
    await page.waitForSelector("#supportDlg");
    await page.waitForTimeout(250);
  };
  const closeDialog = async () => {
    if (await page.$("#supportCancel")) await page.click("#supportCancel");
    await page.waitForFunction(() => !document.getElementById("supportDlg"));
    await page.waitForTimeout(200);
    if (!(await docked()) && (await drawerOpen())) {
      await page.keyboard.press("Escape");
      await page.waitForTimeout(400);
    }
  };
  try {
    await page.goto(`${origin}/r/${scene.scope}`, { waitUntil: "load" });
    await page.waitForSelector("#navSupport", { state: "attached" });
    await page.evaluate(() => document.fonts.ready);

    // 動いているとき。「オフにする」「キャンセル」「開く ↗」（session_url へのリンク）
    await openDialog();
    await shoot("dialog");
    const link = await page.getAttribute("#supportGo", "href");
    if (link !== URL) wrong.push(`「開く」が session_url へのリンクでない: ${link}`);
    await closeDialog();
    // オフのとき。ボタンの上に「今はオフです。…」
    await setSup(OFF);
    await openDialog();
    await shoot("dialog-off");
    await closeDialog();
    // session_url がまだないとき。「開く」を押すとオンにして待つ（回るアイコンと「オンにしています…」）
    await setSup(NEW);
    await openDialog();
    await shoot("dialog-new");
    const reads = await page.evaluate(() => [window.__turnOns, window.__listReads]);
    await page.dblclick("#supportGo");
    await page.waitForTimeout(200);
    await shoot("dialog-wait");
    await page.waitForTimeout(600);
    const now = await page.evaluate(() => [window.__turnOns, window.__listReads]);
    if (now[0] - reads[0] !== 1) wrong.push(`「開く」を 2 度押すと、turn_on を ${now[0] - reads[0]} 回送る`);
    if (now[1] !== reads[1]) wrong.push(`待つ間に人格の一覧を den から読む（${now[1] - reads[1]} 回）`);
    await closeDialog();
    // 開けなかった（待っても session_url が出ない）。--crit の理由と「もう一度」
    await setSup(NEW);
    await openDialog();
    await page.click("#supportGo");
    await page.waitForSelector("#supportFail", { timeout: 5000 });
    await shoot("dialog-fail");
    await closeDialog();
    // 待っている間に turn_on の返事が時間切れになっても、あきらめずに待ち続け（1 分の待ちの後に「1 分待っても…」）、送り直さない
    await setSup(NEW);
    await page.evaluate(() => { window.DEN_SUPPORT_SEND = 300; });
    const at = await page.evaluate(() => window.__turnOns);
    await openDialog();
    await page.click("#supportGo");
    await page.waitForTimeout(800);
    const mid = await page.evaluate(() => ({ fail: document.getElementById("supportFail")?.textContent ?? null, go: document.getElementById("supportGo")?.textContent ?? null, calls: window.__turnOns }));
    if (mid.fail || mid.go !== "オンにしています…") wrong.push(`時間切れの後に待ち続けない: ${JSON.stringify(mid)}`);
    const fail = await page.waitForSelector("#supportFail", { timeout: 5000 }).then((el) => el.textContent(), () => null);
    if (fail !== "1 分待ってもサポートが開けませんでした。もう一度試すか、時間をおいてください。") wrong.push(`時間切れの後の待ちの終わりが違う: ${fail}`);
    const calls = await page.evaluate(() => window.__turnOns);
    if (calls - at !== 1) wrong.push(`待っている間に turn_on を ${calls - at} 回送る`);
    await page.evaluate(() => { window.DEN_SUPPORT_SEND = 0; });
    await closeDialog();
    // 「開く ↗」を Ctrl を押しながら押すと、後ろのタブで開くので、ダイアログを閉じない
    await setSup(OFF);
    await openDialog();
    await page.click("#supportGo", { modifiers: ["Control"] });
    await page.waitForTimeout(300);
    if (!(await page.$("#supportDlg"))) wrong.push("Ctrl を押しながら「開く」を押すと、ダイアログを閉じる");
    await closeDialog();
    if (!(await docked())) {
      // 重ねた一覧の上のダイアログは、Esc でダイアログだけを閉じ、「サポート」にフォーカスを戻す
      await setSup(null);
      await openDialog();
      await page.keyboard.press("Escape");
      await page.waitForTimeout(400);
      const v = await page.evaluate(() => ({ dlg: !!document.getElementById("supportDlg"), drawer: !!document.querySelector("#drawer[data-open]"), focus: document.activeElement?.id }));
      if (v.dlg || !v.drawer || v.focus !== "navSupport") wrong.push(`Esc でダイアログだけを閉じない: ${JSON.stringify(v)}`);
      await page.keyboard.press("Escape");
      await page.waitForTimeout(400);
    }

    // 保存とバックアップの画面の右上
    await setSup(null);
    await openDrawer();
    await page.click("#acctbtn");
    await page.waitForSelector("#acctmenu:not([hidden])");
    await page.click("#openStore");
    await page.waitForSelector("#store");
    await page.waitForTimeout(300);
    await shoot("store");
    const href = await page.getAttribute("#supportOpen", "href");
    if (href !== URL) wrong.push(`右上のボタンが session_url へのリンクでない: ${href}`);
    // オフで押すと、すぐ開き（リンク）、turn_on を送っている間は回るアイコンと「オンにしています…」（ダイアログは出さない）
    await setSup(OFF);
    const before = await page.evaluate(() => window.__turnOns);
    await page.dblclick("#supportOpen");
    await page.waitForTimeout(200);
    await shoot("store-busy");
    const v = await page.evaluate(() => ({ calls: window.__turnOns, links: window.__links.length, dlg: !!document.getElementById("supportDlg") }));
    if (v.calls - before !== 1 || v.dlg) wrong.push(`右上のボタンを 2 度押すと、turn_on を ${v.calls - before} 回送るか、ダイアログを出す（${v.dlg}）`);
    // turn_on が返らなくても、時間切れで「オンにしています…」を外して知らせ、もう一度押せる
    await setSup(OFF);
    await page.evaluate(() => { window.DEN_SUPPORT_SEND = 600; });
    const at2 = await page.evaluate(() => window.__turnOns);
    await page.click("#supportOpen");
    await page.waitForTimeout(150);
    const busy = await page.getAttribute("#supportOpen", "aria-busy");
    const freed = await page.waitForFunction(() => !document.getElementById("supportOpen")?.hasAttribute("aria-busy"), null, { timeout: 3000 }).then(() => true, () => false);
    const toast = await page.evaluate(() => document.querySelector("[role=region][aria-label=操作の結果]")?.textContent ?? "");
    if (busy !== "true" || !freed) wrong.push(`返らない turn_on で「オンにしています…」が外れない: ${busy} ${freed}`);
    if (!/サポートをオンにする操作の結果を確かめられませんでした/.test(toast)) wrong.push(`時間切れを知らせない: ${toast}`);
    // den では続いているかもしれないので、サポートの状態が替わるまでは送り直さない
    await page.click("#supportOpen");
    await page.waitForTimeout(150);
    const held = await page.evaluate(() => window.__turnOns);
    if (held - at2 !== 1) wrong.push(`時間切れの後、状態が替わる前にもう一度押すと送る（${held - at2} 回）`);
    // 状態が替わったら（エラーになった）、また送れる
    await page.evaluate(() => { window.__sup = { state: "error" }; window.__poll(); });
    await page.waitForTimeout(400);
    await page.click("#supportOpen");
    await page.waitForTimeout(150);
    const again = await page.evaluate(() => window.__turnOns);
    if (again - at2 !== 2) wrong.push(`時間切れの後に状態が替わっても送らない（${again - at2} 回）`);
    await page.evaluate(() => { window.DEN_SUPPORT_SEND = 0; });
  } catch (error) {
    await page.screenshot({ path: `${out}/${name("stuck")}` }).catch(() => {});
    wrong.push(`${last ?? "開く"} の後: ${error.message.split("\n").slice(0, 3).join(" ")}`);
  }
  await context.close();
  const fine = errors.length === 0 && wrong.length === 0;
  console.log(`${fine ? "ok  " : "FAIL"} support-${width}-${colorScheme}${wrong.length ? ` ${wrong.join("; ")}` : ""}${errors.length ? ` エラー: ${errors.join("; ")}` : ""}`);
  return fine;
}
