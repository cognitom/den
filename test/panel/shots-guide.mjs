// ガイド（docs/guide/）の画像を撮る（#677・#689）。shots.mjs から呼ぶ。場面は scenes.mjs の guideScenes。
// PC の幅（1440×960）の明るい画面で撮り、guide-<ページ>.png に書く。説明する所は、青い太い枠と白い縁の囲みで示す（見どころが離れていれば、見どころごとに囲む）。撮った画像は docs/guide/images/ に同じ名前でコピーして commit する。
// memory は、会議の画面（shots-meeting.mjs の代用品）を毎週の会議と場面の共有のメモリ（scene.memory）で開く。
// home は、コンソールのホーム（shots-home.mjs の場面）を例のチーム（🛒 shop がメイン、📝 blog・🔌 api）に替えて、タイムラインを撮る（guide-home.png。#675 のひと巡り）。
import { MEETINGS, fakeMeeting } from "./shots-meeting.mjs";
import { fakeTransport } from "./fake-den.mjs";
import { homeData, homeStub } from "./shots-home.mjs";
import { LARGE_SCREEN } from "./scenes.mjs";

// den 自身の話の文を、例のチーム（🛒 shop・📝 blog・🔌 api）の話に替える。issue と PR の番号は、ガイドとモックアップのイシューのタブ
// （scenes.mjs の guideWork）にそろえる: den#618 → shop#54（注文の確認メールに送料を載せる）、den#621 → shop#55（クーポンの割引）とその PR #622 → #98。
// api#88 と PR #90・#91 は api の #12 と PR #13・#14 にする（shop の #90・#91 と重ねない）。テストのコマンドは npm test
export const GUIDE_HOME_TEXT = [
  ["SSH の形の clone の URL からもリポジトリを owner/repo で取る", "注文の確認メールに送料を載せる"],
  // 人格どうしのメッセージは、ほかのガイドの画像と同じ普段の調子にする（#1018）
  ["#618 を polar に任せました。SSH の URL からも owner/repo を取ってください。", "#618 を polar に任せたよ。確認メールに送料の行を足してほしい。"],
  ["#618 の bun test が 2 件落ちています。見てもらえますか。", "#618 の npm test が 2 件落ちてる。見てもらえる？"],
  ["ありがとう。PR を出したら知らせてください。", "ありがとう。PR を出したら教えて。"],
  ["#88 の祝日の表を 2027 年分まで足しました。other/lib#7 の形にそろえています。PR #91 と #5 は閉じました。", "#88 の祝日の表を 2027 年分まで足したよ。other/lib#7 の形にそろえてある。PR #91 と #5 は閉じた。"],
  ["質問の選択肢に人格のおすすめを 1 つ付けられるようにし、盤で枠と「おすすめ」で示す", "クーポンの割引を合計に反映する"],
  ["聞き直しで recommend を外すと、前の番号が残る", "割引の後の額が、カートと確認の画面で違う"],
  ["選択肢が 1 つのとき recommend を付けられる", "割引の計算を部品に分ける"],
  ["選択肢が 1 つなら質問にしない", "今回の範囲で十分"],
  ["おすすめの枠がダークで細く見える", "スマホで割引の行が折り返す"],
  ["#618 の fixture の URL は SSH の形にもそろえますか", "#618 の送料は、税込みで出しますか"],
  ["\"そろえる\"", "\"税込みで出す\""],
  ["\"HTTPS のまま\"", "\"税抜きで出す\""],
  ["fixture の URL が古いままでした。直して push しました。", "送料の表が古いままだった。直して push したよ。"],
  ["PR #622 の見た目を撮って見ました。直す点はありません。", "PR #622 の割引の計算を読んだよ。直す所はなさそう。"],
  ["#621 の PR #622 の見た目のレビューをお願いします。", "#621 の PR #622 のレビューをお願い。"],
  ["panel/questions.js", "src/coupon.ts"],
  ["test/questions.test.ts", "test/coupon.test.ts"],
  ["src/questions.ts", "src/cart.ts"],
  ["src/repos.ts", "src/shipping.ts"],
  ["test/queue.test.ts", "test/shipping.test.ts"],
  ["bun test", "npm test"],
  // サポートが書いたメモリのファイル名（den の実在のメモリの名前を、例のメモリの名前にする）
  ["no-delivery-caveat.md", "test-first.md"],
];
/** issue と PR の番号の置き換え（[元, 先]）。 */
const GUIDE_HOME_NUMBERS = [[618, 54], [621, 55], [622, 98], [88, 12], [90, 13], [91, 14]];

/**
 * ホームの場面のデータ（shots-home.mjs の homeData）を、ガイドとモックアップのチームにする。den → 🛒 shop（担当のサブ → 調査担当、バグ → レビュー）、
 * polar → 📝 blog（🔌 api はそのまま）。枝の名前は fix/<番号>。アプリの den（「den を再起動した」など）、記録のタグ（"den"）、
 * den の設定の置き場（~/.config/den/）は替えない。dotfiles は外す。モックアップ（shots-mock.mjs）も同じものを使う。
 */
export function guideHomeData(now) {
  let text = JSON.stringify(homeData(now));
  for (const [from, to] of GUIDE_HOME_TEXT) text = text.replaceAll(from, to);
  for (const [from, to] of GUIDE_HOME_NUMBERS) text = text.replace(new RegExp(`(?<![\\w.])${from}(?![\\w.])`, "g"), String(to));
  const KEEP = "\u0000config";
  text = text
    .replaceAll(".config/den/", `.${KEEP}/`)
    .replaceAll("polar/", "fix/")
    .replaceAll("polar", "blog")
    .replaceAll("cognitom", "example-user")
    .replaceAll("🐧", "📝")
    .replaceAll("🦊", "🛒")
    .replaceAll("den--サブ", "shop--調査担当")
    .replaceAll("den--バグ", "shop--レビュー")
    .replaceAll('"role":"サブ"', '"role":"調査担当"')
    .replaceAll('"role":"バグ"', '"role":"レビュー"')
    .replaceAll("den/サブ", "shop/調査担当")
    .replaceAll("den/バグ", "shop/レビュー")
    .replaceAll('"den--', '"shop--')
    .replace(/"(id|repo|display_name|from|to|peer|persona|from_persona|to_persona|owner)":"den"/g, '"$1":"shop"')
    .replaceAll("example/den", "example/shop")
    .replaceAll("~/projects/den", "~/projects/shop")
    .replace(/(^|[^a-z])den\//g, "$1shop/")
    .replaceAll(`.${KEEP}/`, ".config/den/");
  const data = JSON.parse(text);
  data.personas = data.personas.filter((p) => p.id !== "dotfiles");
  return data;
}

/** ガイドのホーム（guide-home.png）を撮る。origin はコンソールのページのサーバー。 */
export async function guideHome({ browser, origin, out }) {
  const context = await browser.newContext(GUIDE_CONTEXT);
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.addInitScript(fakeTransport);
  await page.addInitScript(homeStub, guideHomeData(Date.now()));
  const wrong = [];
  try {
    await page.goto(`${origin}/`, { waitUntil: "load" });
    await page.waitForSelector("#tlStream > li", { timeout: 8000 });
    // 4 件ずつ読むので、画面が埋まるまで読み足すのを待つ（初めの読み足しは代用品が失敗させ、間をおいて読み直す）
    await page.waitForFunction(() => document.querySelectorAll("#tlStream > li.sep").length >= 8, null, { timeout: 8000 });
    await page.evaluate(() => document.fonts.ready);
    await page.waitForTimeout(250);
    const names = await page.evaluate(() => document.body.innerText);
    for (const n of ["polar", "cognitom", "🦊"]) if (names.includes(n)) wrong.push(`例の名前でない名前が残っている: ${n}`);
    await page.mouse.move(0, 0);
    await page.screenshot({ path: `${out}/guide-home.png`, animations: "disabled" });
  } catch (error) {
    wrong.push(error.message.split("\n")[0]);
  }
  await context.close();
  const bad = [...wrong, ...errors.map((e) => `ページのエラー: ${e}`)];
  console.log(`${bad.length ? "NG" : "ok"}   guide-home${bad.map((w) => `\n     ${w}`).join("")}`);
  return bad.length === 0;
}

/** ガイドの画面の大きさ。PC（1440×960）の明るい画面で、コンソールは 0.875 倍で描かれる。 */
const GUIDE_CONTEXT = { viewport: LARGE_SCREEN, screen: LARGE_SCREEN, deviceScaleFactor: 2, colorScheme: "light", hasTouch: false };
/** 設定の画面は本文の幅（680px）が決まっていて右が余るので、その幅に合う狭い画面（720×900）で撮る。 */
const NARROW = { width: 720, height: 900 };
const GUIDE_NARROW = { ...GUIDE_CONTEXT, viewport: NARROW, screen: NARROW };
/** 一覧（ドロワー）を並べたまま撮る場面。ホームのほか、一覧の中を見せるサポートの場面。人格の画面は一覧をたたんで撮る。 */
const DOCKED = new Set(["support"]);

/**
 * 強調の囲み（青い太い枠と白い縁）を、sel に合う要素をまとめて囲む形で重ねる。コンソールの色に青と白い縁はないので、UI の部品と見分けられる。
 * コンソールは html の zoom で縮めて描くので、画面の px をコンソールの px に直して置く。
 */
async function highlight(page, sel) {
  const ok = await page.evaluate((sel) => {
    const els = [...document.querySelectorAll(sel)].filter((el) => el.getBoundingClientRect().width > 0);
    if (!els.length) return false;
    const z = document.documentElement.currentCSSZoom || 1;
    const rs = els.map((el) => el.getBoundingClientRect());
    const pad = 6;
    // 画面の端に接する要素は、囲みが画面の外へはみ出さないよう、端の内側に収める
    const edge = 8;
    const left = Math.max(Math.min(...rs.map((r) => r.left)) / z - pad, edge), top = Math.max(Math.min(...rs.map((r) => r.top)) / z - pad, edge);
    const right = Math.min(Math.max(...rs.map((r) => r.right)) / z + pad, innerWidth / z - edge), bottom = Math.min(Math.max(...rs.map((r) => r.bottom)) / z + pad, innerHeight / z - edge);
    const box = document.createElement("div");
    Object.assign(box.style, {
      position: "fixed", left: `${left}px`, top: `${top}px`, width: `${right - left}px`, height: `${bottom - top}px`,
      border: "4px solid #1a73e8", borderRadius: "14px", boxShadow: "0 0 0 3px #ffffff, 0 2px 12px 3px rgba(0, 0, 0, .18)",
      boxSizing: "border-box", pointerEvents: "none", zIndex: "2147483647",
    });
    document.body.append(box);
    return true;
  }, sel);
  if (!ok) throw new Error(`囲む要素がない: ${sel}`);
}

/** 作業中の issue の行をマウスで左へずらし、行の後ろのボタンを出す。 */
async function swipeOpen(page, n) {
  const slide = `.wsw[data-swipe="${n}"] > .wslide`;
  await page.waitForSelector(slide);
  const box = await page.locator(slide).boundingBox();
  const y = box.y + box.height / 2;
  await page.mouse.move(box.x + box.width - 20, y);
  await page.mouse.down();
  for (let i = 1; i <= 6; i++) await page.mouse.move(box.x + box.width - 20 - i * 25, y);
  await page.mouse.up();
  await page.waitForFunction((n) => document.querySelector(`.wsw[data-swipe="${n}"]`)?.classList.contains("open"), n);
  await page.waitForTimeout(300);
}

/**
 * ガイドの場面を 1 つ撮る。scene は guideScenes の 1 つ、addStub は場面の代用品の den を入れる関数。
 * 撮るまでの操作が失敗すれば、その点を出して false を返す。
 */
export async function guideShot({ browser, scene, pageOf, addStub, out }) {
  const context = await browser.newContext(scene.page === "memory" ? GUIDE_NARROW : GUIDE_CONTEXT);
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await addStub(page, { scope: scene.scope, payloads: scene.payloads, storage: scene.storage, client: scene.client }, scene.memory && (() => page.addInitScript(fakeMeeting)));
  if (scene.memory) {
    // 時刻は今からのずれなので、ページの今の時刻に直す
    await page.addInitScript(({ m, items }) => {
      const now = Date.now();
      const t = (v) => (v === null ? null : now + v);
      window.__mt = { ...m, last_at: t(m.last_at), next_at: t(m.next_at), running: null, last_result: m.last_result && { ...m.last_result, finished_at: t(m.last_result.finished_at) } };
      window.__sm = items.map((i) => ({ ...i, created_at: t(i.created_at), updated_at: t(i.updated_at) }));
      window.__smText = {};
    }, { m: MEETINGS.weekly, items: scene.memory });
  }
  const wrong = [];
  try {
    await page.goto(pageOf(scene), { waitUntil: "load" });
    await page.waitForSelector("#dlist .row", { state: "attached" });
    await page.evaluate(() => document.fonts.ready);
    // PC の幅ではイシューの列が並ぶ。読み込みが終わるのを待つ（設定の画面は狭い画面で撮るので待たない）
    if (scene.page !== "memory") await page.waitForFunction(() => {
      const sec = document.querySelector(".worksec");
      return !!sec && !sec.textContent.includes("読み込み中");
    });
    // 人格の画面は、一覧（ドロワー）の見出しの「☰」でたたみ、本文の列を広げて撮る
    if (scene.page !== "memory" && !DOCKED.has(scene.page) && (await page.evaluate(() => document.documentElement.classList.contains("den-dock")))) {
      await page.click("#drawerMenu");
      await page.waitForFunction(() => !document.documentElement.classList.contains("den-dock"));
      await page.waitForTimeout(300);
    }
    // 人格の画面は、右端に PR #96 のレビューの指摘を開いて撮る（設定とサポートの画面は除く）
    if (!["memory", "support"].includes(scene.page)) {
      // 指摘を読み終えると、PR の行に「指摘 n」のバッジが付く
      await page.waitForSelector('.wopen[data-issue="96"] .wfc');
      await page.$eval('.wopen[data-issue="96"]', (el) => el.click());
      await page.waitForSelector(".frounds");
      await page.waitForTimeout(300);
    }
    // issue の流れの 2 枚は、説明する所を囲んで見分けられるようにする。作業中の枠と、PR のレビューの指摘
    if (scene.page === "issues") await highlight(page, "#wmine");
    if (scene.page === "review") await highlight(page, "#issueScroll .frounds");
    if (scene.page === "merge") {
      // マージ権の付いていない #54 をずらし、「マージ権」のボタンを出す
      await swipeOpen(page, 54);
      await highlight(page, '.wsw[data-swipe="54"]');
    }
    if (scene.page === "records") await page.waitForFunction(() => [...document.querySelectorAll(".ev .evt")].some((el) => el.textContent.includes("マージ権を OFF")));
    if (scene.page === "memory") {
      // 狭い画面では一覧を並べないので、開いてから設定を押す
      if (!(await page.isVisible("#acctbtn"))) {
        await page.click("#drawerBtn");
        await page.waitForFunction(() => document.getElementById("drawer").classList.contains("open"));
        await page.waitForTimeout(300);
      }
      await page.click("#acctbtn");
      await page.waitForSelector("#acctmenu:not([hidden])");
      await page.click("#openMeeting");
      await page.waitForSelector("#meetingFreq");
      await page.waitForSelector("#smList .smrow");
      await page.waitForTimeout(250);
    }
    if (scene.page === "support") {
      // 見どころごとに囲む。一覧のサポートと連絡係の行、ログの連絡係から届いた行（段の名前と「ピッ♪」の吹き出し）、詳細の「解説」
      const { liaison, explain } = scene.support;
      await page.waitForSelector("#drawer .dtail");
      await highlight(page, "#drawer .dtail");
      const bubble = `.bub[data-msg="${liaison}"]`;
      await page.waitForSelector(bubble);
      await page.$eval(bubble, (el) => {
        const li = el.closest("li");
        li.dataset.guideMark = "liaison";
        const sep = li.previousElementSibling;
        if (sep?.matches(".sep.who")) sep.dataset.guideMark = "liaison";
      });
      if ((await page.textContent(bubble)).trim() !== "ピッ♪") wrong.push(`連絡係の行の要約が「ピッ♪」でない: ${await page.textContent(bubble)}`);
      await highlight(page, '[data-guide-mark="liaison"]');
      const button = `.zexplain[data-explain="${explain}"]`;
      await page.waitForSelector(button);
      await highlight(page, button);
    }
    const names = await page.evaluate(() => document.body.innerText);
    for (const n of ["polar", "lunch", "tatami", "windmill", "cognitom", "🦊"]) if (names.includes(n)) wrong.push(`例の名前でない名前が残っている: ${n}`);
    await page.mouse.move(0, 0);
    await page.screenshot({ path: `${out}/${scene.name}.png`, animations: "disabled" });
  } catch (error) {
    wrong.push(error.message.split("\n")[0]);
  }
  await context.close();
  const bad = [...wrong, ...errors.map((e) => `ページのエラー: ${e}`)];
  console.log(`${bad.length ? "NG" : "ok"}   ${scene.name}${bad.map((w) => `\n     ${w}`).join("")}`);
  return bad.length === 0;
}
