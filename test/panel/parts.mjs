// コンソールの部品の一覧（Ladle。console/*.stories.tsx）を撮る。先に bun run parts:build で dist/ladle/ に書き出す。
// 撮る: node test/panel/parts.mjs [部品の名前…]       どの部品も、ライトとダークで 444・1440 の幅に撮り、.shots/parts-<部品>-<明暗>-<幅>.png に書く。
//       名前（button-buttons など。前方一致）を渡すと、その部品だけを撮る。--list は名前の一覧を出して終える。
// 撮りながら、長押しで開くメニューの動き（短く押すと押したことになり、長押しで開いて、続く click を押したことにしない）と、
// 大きな画面（1440。html の den-large で縮めて描く）でのメニュー・ダイアログ・シートの位置を確かめる。
import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import { chromium } from "playwright";
import { ladleStories, serveLadle } from "./ladle-site.mjs";

const OUT = resolve(".shots");
/** 撮る幅と、その幅の端末の高さ（live.mjs と同じ）。 */
const SIZES = [
  { w: 444, h: 858, scale: 2.438, touch: true },
  { w: 1440, h: 960, scale: 2, touch: false },
];
const THEMES = ["light", "dark"];

const STORIES = await ladleStories();
const args = process.argv.slice(2);
if (args.includes("--list")) {
  for (const s of STORIES) console.log(s.name);
  process.exit(0);
}
const picked = args.length ? STORIES.filter((s) => args.some((a) => s.name.startsWith(a))) : STORIES;
if (!picked.length) {
  console.error(`合う部品がない: ${args.join(" ")}（--list で一覧）`);
  process.exit(2);
}

const site = await serveLadle();
await mkdir(OUT, { recursive: true });
const browser = await chromium.launch();
let failed = 0;
try {
  for (const size of SIZES) {
    const context = await browser.newContext({ viewport: { width: size.w, height: size.h }, deviceScaleFactor: size.scale, hasTouch: size.touch, reducedMotion: "reduce" });
    const page = await context.newPage();
    for (const s of picked) {
      for (const theme of THEMES) {
        await page.goto(site.urlOf(s.id, theme));
        await page.locator(".den-parts").waitFor();
        // 開いて出すもの（ダイアログ、トースト）は、出るまで待つ
        if (s.name.startsWith("dialog")) await page.getByRole("dialog").waitFor();
        if (s.name.startsWith("toast")) await page.getByRole("alertdialog").nth(1).waitFor();
        await page.evaluate(() => document.fonts.ready);
        const file = resolve(OUT, `parts-${s.name}-${theme}-${size.w}.png`);
        // 画面に浮かべるもの（ダイアログ、シート、トースト）は画面の大きさで撮る。ページ全体（fullPage）で撮ると、大きな画面の zoom の中の固定の層が縮んだ大きさで描かれる
        const floating = s.name.startsWith("dialog") || s.name.startsWith("toast");
        await page.screenshot({ path: file, fullPage: !floating });
        console.log(file);
      }
      if (s.name.startsWith("toast") && !size.touch) failed += await checkToast(page, site.urlOf(s.id, "light"));
      if (s.name.startsWith("menu")) failed += size.touch ? await checkTouchPress(page, site.urlOf(s.id, "light")) : await checkLongPress(page, site.urlOf(s.id, "light"));
    }
    failed += await checkPlacement(page, size);
    await context.close();
  }
} finally {
  await browser.close();
  site.close();
}
if (failed) process.exit(1);

/**
 * 大きな画面の印（den-large。1440 では付け、444 では付けない）と、その印で縮めて描いたときの、浮かべるものの位置。
 * メニューは開いたボタンの下 4px（縮めた分を掛ける）に右端をそろえて出し、ダイアログは画面の真ん中、シートは画面の下の真ん中に出す。確かめられなかった数を返す。
 */
async function checkPlacement(page, size) {
  const c = checker();
  const idOf = (name) => STORIES.find((s) => s.name === name)?.id;
  const near = (a, b, d = 1.5) => Math.abs(a - b) <= d;
  const at = `（${size.w}）`;
  if (idOf("menu-menus")) {
    await page.goto(site.urlOf(idOf("menu-menus"), "light"));
    const large = await page.evaluate(() => document.documentElement.classList.contains("den-large"));
    c.expect(large === size.w >= 1200, `${size.w >= 1200 ? "大きな画面では html に den-large を付ける" : "スマホの幅では den-large を付けない"}${at}`);
    const z = large ? 0.875 : 1;
    const button = page.getByRole("button", { name: "設定" });
    await button.click();
    const menu = page.getByRole("menu", { name: "設定" }).locator("xpath=..");
    await menu.waitFor();
    const [b, m] = [await button.boundingBox(), await menu.boundingBox()];
    // 右端をそろえると画面の左端（React Aria があける 12px）からはみ出すときは、左端に寄せる
    const clamped = b.x + b.width - m.width < 12 && near(m.x, 12);
    c.expect(near(m.y, b.y + b.height + 4 * z) && (near(m.x + m.width, b.x + b.width) || clamped), `ボタンで開くメニューは、ボタンの下 4px に右端をそろえて出す（入らなければ画面の中に寄せる）${at}`);
    await page.keyboard.press("Escape");
    // 長押しで開くメニューは、吹き出しの下 4px に左端をそろえて出す
    const bubble = page.getByLabel("吹き出し");
    await bubble.click({ button: "right" });
    const flags = page.getByRole("menu", { name: "要約のフラグ" }).locator("xpath=..");
    await flags.waitFor();
    const [t, f] = [await bubble.boundingBox(), await flags.boundingBox()];
    c.expect(near(f.y, t.y + t.height + 4 * z) && near(f.x, t.x), `長押しで開くメニューは、吹き出しの下 4px に左端をそろえて出す${at}`);
    await page.keyboard.press("Escape");
  }
  // 吹き出しの部品（Bubble）から長押しで開くメニューも、吹き出しの下 4px に左端をそろえて出す
  if (idOf("bubble-bubbles")) {
    await page.goto(site.urlOf(idOf("bubble-bubbles"), "light"));
    const z = (await page.evaluate(() => document.documentElement.classList.contains("den-large"))) ? 0.875 : 1;
    const bubble = page.getByLabel("長押しでフラグのメニューを開く吹き出し");
    // 画面の下の端にあると、下に入らないメニューは上へ返して開く。下に開く所を見るため、吹き出しを画面の真ん中へ送る
    await bubble.evaluate((el) => el.scrollIntoView({ block: "center" }));
    await bubble.click({ button: "right" });
    const flags = page.getByRole("menu", { name: "要約のフラグ" }).locator("xpath=..");
    await flags.waitFor();
    const [t, f] = [await bubble.boundingBox(), await flags.boundingBox()];
    c.expect(near(f.y, t.y + t.height + 4 * z) && near(f.x, t.x), `吹き出しの部品から長押しで開くメニューは、吹き出しの下 4px に左端をそろえて出す${at}`);
    await page.keyboard.press("Escape");
    // タイムラインの吹き出しは字を選べるが、長押しでメニューを開く吹き出しは選ばせない（長押しを字の選択に取られない）
    const tl = page.getByTestId("bubbles-timeline");
    const select = (loc) => loc.evaluate((el) => getComputedStyle(el).userSelect);
    const plain = await select(tl.getByRole("button", { name: /タイムラインの吹き出しは/ }));
    const menued = await select(tl.locator("[aria-haspopup]"));
    c.expect(plain === "text" && menued === "none", `タイムラインの吹き出しは字を選べ、メニューのある吹き出しは選ばせない（${plain}・${menued}）${at}`);
  }
  const vp = page.viewportSize();
  if (idOf("dialog-centered")) {
    await page.goto(site.urlOf(idOf("dialog-centered"), "light"));
    const d = await page.getByTestId("dialog").boundingBox();
    c.expect(near(d.x + d.width / 2, vp.width / 2) && near(d.y + d.height / 2, vp.height / 2), `ダイアログは画面の真ん中に出す${at}`);
  }
  if (idOf("dialog-sheet")) {
    await page.goto(site.urlOf(idOf("dialog-sheet"), "light"));
    const s = await page.getByTestId("sheet").boundingBox();
    c.expect(near(s.y + s.height, vp.height) && near(s.x + s.width / 2, vp.width / 2), `シートは画面の下の真ん中に出す${at}`);
  }
  return c.bad;
}

/** トーストは 4.2 秒（TOAST_MS）で消える（React Aria が下限の長さに切り上げない）。確かめられなかった数を返す。 */
async function checkToast(page, url) {
  const c = checker();
  await page.goto(url);
  await page.getByRole("button", { name: "トーストを出す" }).click();
  const shown = page.getByRole("alertdialog").filter({ hasText: "保存しました" });
  await shown.waitFor();
  const start = Date.now();
  await shown.waitFor({ state: "detached", timeout: 8000 }).catch(() => {});
  const ms = Date.now() - start;
  c.expect(ms > 3700 && ms < 4900, `トーストは 4.2 秒で消える（${ms}ms）`);
  return c.bad;
}

/** 確かめの結果を出し、確かめられなかった数を数える。 */
function checker() {
  const c = { bad: 0 };
  c.expect = (ok, what) => {
    if (ok) console.log(`ok: ${what}`);
    else {
      c.bad++;
      console.error(`NG: ${what}`);
    }
  };
  return c;
}

/**
 * 指での長押し（タッチの画面）。軽く触れると押したことになり、長押しで開いて、指を離した後の押下と click を押したことにしない。
 * 触れるのは CDP のタッチの入力で送る（ブラウザが pointer・contextmenu・click を作る）。確かめられなかった数を返す。
 */
async function checkTouchPress(page, url) {
  const c = checker();
  await page.goto(url);
  const bubble = page.getByLabel("吹き出し");
  const log = page.getByTestId("press-log");
  const menu = page.getByRole("menu", { name: "要約のフラグ" });
  const box = await bubble.boundingBox();
  const point = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  const cdp = await page.context().newCDPSession(page);
  /** 指で触れて ms 待って離す。context を渡すと、触れてから context ms で contextmenu を送る（Android の Chrome が長押しの 400ms ほどで出すもの）。contextmenu を止めたか（defaultPrevented）を返す。 */
  const touch = async (ms, context) => {
    let prevented = null;
    await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [point] });
    if (context !== undefined) {
      await page.waitForTimeout(context);
      prevented = await bubble.evaluate((el, p) => !el.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: p.x, clientY: p.y })), point);
    }
    await page.waitForTimeout(ms - (context ?? 0));
    await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    await page.waitForTimeout(300);
    return prevented;
  };
  const fresh = async () => {
    await page.reload();
    await bubble.waitFor();
  };
  await touch(50);
  c.expect((await log.textContent()) === "押しました（詳細を開く）" && !(await menu.isVisible()), "指で軽く触れると押したことになり、メニューは開かない");
  await fresh();
  await touch(800);
  c.expect(await menu.isVisible(), "指の長押しでメニューが開き、指を離しても開いたまま");
  c.expect((await log.textContent()) === "まだ押していません", "指の長押しの後に離しても、押したことにならない");
  await fresh();
  const stopped = await touch(450, 400);
  c.expect(stopped === true, "指の長押しで来た contextmenu では、ブラウザのメニューを出さない");
  c.expect(!(await menu.isVisible()) && (await log.textContent()) === "押しました（詳細を開く）", "contextmenu の後、500ms より前に離すと、メニューは開かずに押したことになる（開いて押したことにもなる、にはならない）");
  await fresh();
  await touch(800, 400);
  c.expect(await menu.isVisible() && (await log.textContent()) === "まだ押していません", "contextmenu の後も離さずにいると、500ms でメニューが開き、離しても押したことにならない");
  await cdp.detach();
  return c.bad;
}

/**
 * 長押しで開くメニューの動き。短く押すと押したことになり、長押しで開いて押したことにならず、項目を選ぶと閉じ、右クリックでも開く。
 * 確かめられなかった数を返す。
 */
async function checkLongPress(page, url) {
  const c = checker();
  const expect = c.expect;
  await page.goto(url);
  const bubble = page.getByLabel("吹き出し");
  const log = page.getByTestId("press-log");
  const menu = page.getByRole("menu", { name: "要約のフラグ" });
  const box = await bubble.boundingBox();
  const x = box.x + box.width / 2, y = box.y + box.height / 2;

  await page.mouse.click(x, y);
  expect((await log.textContent()) === "押しました（詳細を開く）" && !(await menu.isVisible()), "短く押すと押したことになり、メニューは開かない");

  await page.reload();
  await bubble.waitFor();
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.waitForTimeout(700);
  await page.mouse.up();
  await page.waitForTimeout(100);
  expect(await menu.isVisible(), "長押しでメニューが開く");
  expect((await log.textContent()) === "まだ押していません", "長押しの後に指を離しても、押したことにならない");

  await menu.getByRole("menuitem", { name: "フラグを外す" }).click();
  expect(!(await menu.isVisible()) && (await log.textContent()) === "メニューの「フラグを外す」を選びました", "項目を選ぶとメニューが閉じる");
  expect((await page.getByTestId("close-log").textContent()) === "閉じた: 1 回", "呼ぶ側の onClose を渡しても閉じ、onClose も呼ぶ");

  await bubble.click({ button: "right" });
  expect(await menu.isVisible(), "右クリックでも開く");
  await page.keyboard.press("Escape");
  expect(!(await menu.isVisible()), "Esc で閉じる");

  // 外のメニューを開いて閉じた後（浮かべる層ができた後）にダイアログを開いても、中のメニューを開いて項目を押せる
  await page.reload();
  await bubble.waitFor();
  await page.getByRole("button", { name: "設定" }).click();
  await page.getByRole("menu", { name: "設定" }).waitFor();
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "ダイアログを開く" }).click();
  const dialog = page.getByRole("dialog", { name: "並べ方を選ぶ" });
  await dialog.getByRole("button", { name: "並べ方" }).click();
  const inner = page.getByRole("menu", { name: "並べ方" });
  await inner.waitFor({ timeout: 2000 }).catch(() => {});
  expect(await inner.isVisible(), "外のメニューを閉じた後に開いたダイアログの中でも、メニューが開く");
  if (await inner.isVisible()) await inner.getByRole("menuitem", { name: "名前の順" }).click({ timeout: 2000 }).catch(() => {});
  await page.waitForTimeout(100);
  expect((await page.getByTestId("dialog-menu-log").textContent()) === "ダイアログの中で「名前の順」を選びました", "ダイアログの中のメニューの項目を押せる");
  expect(await dialog.isVisible(), "ダイアログの中のメニューを押しても、ダイアログは閉じない");
  return c.bad;
}
