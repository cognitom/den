// コンソールのキーボードショートカット（#1379。console/keys.ts）を押して、着いた画面を撮る。jobs.mjs から呼ぶ。
// 押した先のアドレスと、移らない所で移らないことは、ヘッドレス DOM（happy-dom）で確かめる（test/console-keys.test.tsx）。ここでは、本物のブラウザで押して着いた形を撮る。
// 場面は scenes.mjs の railScene（リポジトリが 19 個）と repoIssuesScene（「外から」のシート）。
// 画像は keys-<幅>-<明暗>-<形>.png。down（イシューで Alt+↓）・members（続けて Alt+M）・home（続けて Alt+H）・ext（「外から」のシートで Alt+H を押した後）
// 1440 の明るい画面では、ダイアログを Esc で閉じた直後に Alt+R を押して移ることも確かめる（ヘッドレス DOM では閉じ方が違う）
// tab（Tab でレールの「ホーム」まで移った形。移るたびに枠が出ないことと、ダイアログを閉じて戻ったときに枠が出ないことも確かめる。#1435）
import { ringOn } from "./focus.mjs";

/** 押した後の様子。着いたアドレスと、大きな画面の倍率が付いているか。 */
const look = (page) => page.evaluate(() => ({
  url: location.pathname + location.search,
  large: document.documentElement.classList.contains("den-large"),
}));

/** キーボードショートカットを押して撮る。違う点を出し、1 つでもあれば false を返す。 */
export async function panel2KeysShots({ browser, scenes, origin, addStub, shot, size }) {
  const { width, height, colorScheme, options } = size;
  const phone = width < 800;
  const wrong = [];
  const errors = [];
  const name = (what) => `keys-${width}-${colorScheme}-${what}.png`;
  const open = async (scene, path) => {
    const context = await browser.newContext({ viewport: { width, height }, colorScheme, ...options });
    const page = await context.newPage();
    page.on("pageerror", (error) => errors.push(error.message));
    await addStub(page, { scope: scene.scope, payloads: scene.payloads });
    await page.goto(`${origin}${path}`, { waitUntil: "load" });
    await page.waitForFunction(() => document.querySelectorAll("#navRepos [data-nav-repo]").length > 0);
    return { context, page };
  };
  /** key を押し、アドレスが want になるまで待ってから撮る。 */
  const pressShot = async (page, key, want, what) => {
    await page.keyboard.press(key);
    await page.waitForFunction((w) => location.pathname + location.search === w, want, { timeout: 3000 }).catch(async () => wrong.push(`${what}: ${key} で着いた所が違う: ${(await look(page)).url}（${want} のはず）`));
    await page.waitForTimeout(400);
    await page.mouse.move(width - 5, 5);
    await page.evaluate(() => document.fonts.ready);
    await shot(page, name(what));
  };
  {
    const { context, page } = await open(scenes.rail, `/r/${scenes.rail.scope}?view=issues`);
    try {
      const order = await page.$$eval("#navRepos [data-nav-repo]", (els) => els.map((el) => el.dataset.navRepo));
      const start = await look(page);
      if (start.large !== !phone) wrong.push(`大きな画面の倍率が${start.large ? "付いている" : "付いていない"}`);
      await page.waitForTimeout(400);
      await pressShot(page, "Alt+ArrowDown", `/r/${order[1]}?view=issues`, "down");
      await pressShot(page, "Alt+KeyM", `/r/${order[1]}?view=members`, "members");
      await pressShot(page, "Alt+KeyH", `/r/${order[1]}?view=home`, "home");
    } catch (error) {
      wrong.push(error.message.split("\n")[0]);
    }
    await context.close();
  }
  {
    const { context, page } = await open(scenes.issues, `/r/${scenes.issues.scope}?view=issues`);
    try {
      // 「外から」のシートでは移らない
      await page.click("#extOpen");
      await page.waitForSelector("#extSheet");
      await page.waitForTimeout(400);
      await pressShot(page, "Alt+KeyH", `/r/${scenes.issues.scope}?view=issues&ext=1`, "ext");
    } catch (error) {
      wrong.push(error.message.split("\n")[0]);
    }
    await context.close();
  }
  if (!phone) {
    // レールの項目を Tab で移っても、ダイアログを閉じてフォーカスが戻っても、押す所に枠を出さない（#1435）。「ホーム」に着いた形を撮る（レールを並べる幅だけ）
    const { context, page } = await open(scenes.rail, `/r/${scenes.rail.scope}?view=issues`);
    try {
      await page.waitForTimeout(400);
      let at = null;
      for (let i = 0; i < 40 && at !== "nav-home"; i++) {
        await page.keyboard.press("Tab");
        at = await page.evaluate(() => document.activeElement?.id);
        const ring = await ringOn(page);
        if (ring) wrong.push(`Tab で移った所に枠が出ている: ${ring}`);
      }
      if (at !== "nav-home") wrong.push(`Tab で「ホーム」に着かない: ${at}`);
      await page.evaluate(() => document.fonts.ready);
      await shot(page, name("tab"));
      await page.click("#navSupport");
      await page.waitForSelector("#supportDlg");
      await page.waitForTimeout(400);
      await page.keyboard.press("Escape");
      await page.waitForSelector("#supportDlg", { state: "detached" });
      await page.waitForFunction(() => document.activeElement?.id === "navSupport", null, { timeout: 3000 }).catch(() => {});
      const back = await page.evaluate(() => document.activeElement?.id);
      const ring = await ringOn(page);
      if (back !== "navSupport" || ring) wrong.push(`ダイアログを閉じて戻った所が違うか、枠が出ている: ${back} ${ring ?? ""}`);
    } catch (error) {
      wrong.push(error.message.split("\n")[0]);
    }
    await context.close();
  }
  if (width === 1440 && colorScheme === "light") {
    // ダイアログを Esc で閉じた直後（本物のブラウザで、閉じる処理が終わりきる前）に押したキーも受ける。ヘッドレス DOM では閉じ方が違うので、ここで 1 つだけ確かめる（撮らない）
    const { context, page } = await open(scenes.rail, `/r/${scenes.rail.scope}?view=members`);
    try {
      await page.waitForSelector("#navSupport");
      await page.waitForTimeout(400);
      await page.click("#navSupport");
      await page.waitForSelector("#supportDlg");
      await page.waitForTimeout(400);
      await page.keyboard.press("Escape");
      await page.keyboard.press("Alt+KeyR");
      await page.waitForFunction((w) => location.pathname + location.search === w, `/r/${scenes.rail.scope}?view=repos`, { timeout: 3000 })
        .catch(async () => wrong.push(`ダイアログを閉じてすぐ Alt+R を押しても移らない: ${(await look(page)).url}`));
    } catch (error) {
      wrong.push(error.message.split("\n")[0]);
    }
    await context.close();
  }
  const fine = errors.length === 0 && wrong.length === 0;
  console.log(`${fine ? "ok  " : "FAIL"} keys-${width}-${colorScheme}${wrong.length ? ` ${wrong.join("; ")}` : ""}${errors.length ? ` エラー: ${errors.join("; ")}` : ""}`);
  return fine;
}
