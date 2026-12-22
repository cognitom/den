// コンソールのレポートの画面（#1355。console/ReportView.tsx）を撮って確かめる。jobs.mjs から呼ぶ。
// 場面は normalScene と、レポートのツールの代用品（shots-report.mjs の fakeReport）。/r/<短縮名> を開いてレールの「レポート」から開き、操作して撮る。
// 撮るたびに、横にスクロールしないかを確かめる。
// 要素は、クラスの名前でなく id・data-testid・role・aria で探す。画像は report-<幅>-<明暗>-<形>.png。
//   444・883・1440（明暗とも）: list（開いた形。列を並べる幅では一番新しい日次のまとめを並べる）・month（月の絞り込みのメニュー）・custom（カスタムのレポーターの速報）・meeting（会議の記録。#1046）
//   444: doc（日次のまとめの中身）。883・1440: flash（速報を押して右の中身を替えた形）
// 確かめること:
//   - 1 列で中身に移ると「‹」にフォーカスし、「‹」で一覧に戻ると読んでいた位置と開いていた行に戻る。戻る・進むでも一覧と中身を行き来し、広げても選んだものを保つ
//   - 古い日を読み足せなかったら、やり直しのボタンを出して自動で頼み直さない。やり直しを素早く 2 度押しても 1 回だけ送る
//   - 「速報 n 本 ⌄」で開いた日は、1 列で中身に移って戻っても、幅を替えても開いたまま
//   - 月を選ぶとその月を読み、月の見出しを出さず、一覧の一番上から見せる。開き直すと、選んだ月のまま一覧を読み直す
import { RAIL_SIZES } from "./shots-rail.mjs";
import { fakeReport } from "./shots-report.mjs";

/** 撮る大きさと明暗。 */
export const PANEL2_REPORT_SIZES = RAIL_SIZES.filter((s) => [444, 883, 1440].includes(s.width));

/** 画面の要素。 */
const DAY = "#rpList [data-testid=report-day]";
const DOC_HEAD = "[data-testid=report-doc-head]";
const MD = "#rpDoc > article";
const MENU = "[role=menu][aria-label=月]";
/** 日のカードの速報の行と、会議の記録の行（#1046。ファイル名で見分ける）。 */
const FLASH_ROW = "li [data-rp-pick]:not([data-rp-pick$='-meeting.md'])";
const MEETING_ROW = "li [data-rp-pick$='-meeting.md']";

/** 横にスクロールする要素を並べる（なければ空）。 */
const measure = (page) => page.evaluate(() => {
  const list = [...document.querySelectorAll("#rpList")].find((el) => el.checkVisibility()) ?? null;
  return { over: [document.documentElement, list, document.getElementById("rpDoc")].filter((el) => el && el.scrollWidth - el.clientWidth > 1).map((el) => el.id || el.tagName).join() };
});

/** レポートの画面を撮る。違う点を出し、1 つでもあれば false を返す。 */
export async function panel2ReportShots({ browser, scene, origin, addStub, shot, size }) {
  const { width, height, colorScheme, options } = size;
  const phone = width === 444;
  const wrong = [];
  const errors = [];
  const name = (what) => `report-${width}-${colorScheme}-${what}.png`;
  const context = await browser.newContext({ viewport: { width, height }, colorScheme, ...options });
  const page = await context.newPage();
  page.on("pageerror", (error) => errors.push(error.message));
  await addStub(page, { scope: scene.scope, payloads: scene.payloads, storage: scene.storage, client: scene.client }, () => page.addInitScript(fakeReport));
  const got = {};
  const shoot = async (what) => {
    await page.mouse.move(width - 5, height - 5);
    await page.evaluate(() => document.fonts.ready);
    await page.waitForTimeout(200);
    got[what] = await measure(page);
    await shot(page, name(what));
  };
  const calls = () => page.evaluate(() => window.__rpCalls);
  const docked = () => page.evaluate(() => document.documentElement.classList.contains("den-dock"));
  /** レールの「レポート」を押す。レールを並べられない幅では、先に「☰」でドロワーを開く。 */
  const openReport = async () => {
    if (!(await docked())) {
      await page.click("#drawerBtn");
      await page.waitForTimeout(400);
    }
    await page.click("#nav-report");
    await page.waitForSelector(DAY);
    await page.waitForTimeout(400);
  };
  try {
    await page.goto(`${origin}/r/${scene.scope}`, { waitUntil: "load" });
    await page.waitForSelector("#nav-report", { state: "attached" });
    await page.evaluate(() => document.fonts.ready);
    await openReport();
    if (!phone) await page.waitForSelector(`${MD} h2`);
    await shoot("list");
    // 月の絞り込みのメニュー
    await page.click("#rpMonthBtn");
    await page.waitForSelector(MENU);
    await page.waitForTimeout(300);
    await shoot("month");
    await page.keyboard.press("Escape");
    await page.waitForTimeout(300);
    if (phone) {
      // 2 日目（昨日）の日次のまとめの中身
      await page.locator(DAY).nth(1).locator("button").first().click();
      await page.waitForSelector(`${MD} h2`);
      await shoot("doc");
      await page.click("#reportBack");
      await page.waitForSelector(DAY);
    } else {
      // 昨日の最初の速報を押すと、右の中身が替わる
      await page.locator(DAY).nth(1).locator(FLASH_ROW).first().click();
      await page.waitForFunction((sel) => /速報/.test(document.querySelector(sel)?.textContent ?? ""), DOC_HEAD);
      await page.waitForSelector(`${MD} h2`);
      await shoot("flash");
    }
    // カスタムのレポーターの速報（昨日の 2 本目）
    await page.locator(DAY).nth(1).locator(FLASH_ROW).nth(1).click();
    await page.waitForFunction((sel) => /disk-usage/.test(document.querySelector(sel)?.textContent ?? ""), DOC_HEAD);
    await page.waitForSelector(`${MD} h2`);
    await shoot("custom");
    // 会議の記録（昨日の定期の会議）。1 列では一覧に戻ってから押す
    if (phone) {
      await page.click("#reportBack");
      await page.waitForSelector(DAY);
    }
    await page.locator(DAY).nth(1).locator(MEETING_ROW).first().click();
    await page.waitForFunction((sel) => /会議/.test(document.querySelector(sel)?.textContent ?? ""), DOC_HEAD);
    await page.waitForSelector(`${MD} h2`);
    await shoot("meeting");
    if (phone) {
      // 「‹」へのフォーカスの確かめは、下のカスタムのレポーターの速報を開き直して行う
      await page.click("#reportBack");
      await page.waitForSelector(DAY);
      await page.locator(DAY).nth(1).locator(FLASH_ROW).nth(1).click();
      await page.waitForSelector(`${MD} h2`);
    }

    if (phone) {
      // 1 列: 「‹」にフォーカスし、「‹」で一覧に戻ると、読んでいた位置と開いていた行に戻る
      const focused = await page.evaluate(() => document.activeElement?.id);
      if (focused !== "reportBack") wrong.push(`中身に移っても「‹」にフォーカスしない: ${focused}`);
      await page.click("#reportBack");
      await page.waitForSelector("#rpList");
      // 「速報 n 本 ⌄」で開いた日は、中身に移って戻っても、幅を替えても開いたまま
      const folded = () => page.locator("#rpList button[aria-expanded=false]").count();
      const was = await folded();
      await page.locator("#rpList button[aria-expanded=false]").first().click();
      const opened = await folded();
      if (opened !== was - 1) wrong.push(`「速報 n 本」を押しても開かない: ${was} → ${opened}`);
      await page.$eval("#rpList", (el) => { el.scrollTop = 900; });
      await page.waitForTimeout(150);
      const at = await page.$eval("#rpList", (el) => el.scrollTop);
      await page.evaluate(() => {
        const list = document.getElementById("rpList").getBoundingClientRect();
        [...document.querySelectorAll("#rpList [data-rp-pick]")].find((b) => b.getBoundingClientRect().top > list.top + 20).click();
      });
      await page.waitForSelector("#rpDoc article");
      const picked = await page.evaluate(() => new URLSearchParams(location.search).get("report"));
      await page.click("#reportBack");
      await page.waitForSelector("#rpList");
      await page.waitForTimeout(150);
      const back = await page.evaluate(() => ({ top: document.getElementById("rpList").scrollTop, focus: document.activeElement?.dataset?.rpPick ?? null }));
      if (Math.abs(back.top - at) > 2 || back.focus !== picked) wrong.push(`「‹」で戻ると、一覧の位置か開いていた行が戻らない: ${at} → ${back.top}、${picked} → ${back.focus}`);
      if ((await folded()) !== opened) wrong.push("中身に移って戻ると、開いた日が閉じる");
      // 戻るで一覧、進むで中身に戻る。中身を開いたまま広げても選んだものを出し、狭め直すと中身に戻る
      await page.$eval("#rpList", (el) => { el.scrollTop = 0; });
      await page.locator(DAY).first().locator("li button").first().click();
      await page.waitForSelector("#rpDoc article");
      await page.goBack();
      await page.waitForSelector("#rpList", { timeout: 3000 }).catch(() => wrong.push("戻るで一覧に戻らない"));
      await page.goForward();
      await page.waitForSelector("#reportBack", { timeout: 3000 }).catch(() => wrong.push("進むで中身に戻らない"));
      const head = await page.textContent(DOC_HEAD);
      await page.setViewportSize({ width: 883, height });
      await page.waitForSelector("#rpList");
      await page.waitForTimeout(300);
      const wideHead = await page.textContent(DOC_HEAD);
      if (wideHead !== head) wrong.push(`広げると選んだレポートを出さない: ${head} → ${wideHead}`);
      if ((await folded()) !== opened) wrong.push("広げると、開いた日が閉じる");
      await page.setViewportSize({ width, height });
      await page.waitForSelector("#reportBack", { timeout: 3000 }).catch(() => wrong.push("狭め直すと中身に戻らない"));
      await page.goBack();
      await page.waitForSelector("#rpList");
    }
    // 古い日を読み足せなかったら、やり直しのボタンを出し、スクロールし直しても頼み直さない
    await page.evaluate(() => { window.__rpCalls = []; window.__rpFailOlder = true; });
    await page.$eval("#rpList", (el) => { el.scrollTop = el.scrollHeight; });
    const retry = page.locator("#rpList [role=alert] button");
    await retry.waitFor({ timeout: 5000 }).catch(() => wrong.push("読み足せなかったときに、やり直しのボタンを出さない"));
    for (const top of [0, 1e6, 0, 1e6]) {
      await page.$eval("#rpList", (el, t) => { el.scrollTop = t; }, top);
      await page.waitForTimeout(80);
    }
    const failedCalls = (await calls()).filter((c) => c.tool === "list_reports").length;
    if (failedCalls !== 1) wrong.push(`読み足しの失敗の後も頼み直した: ${failedCalls} 回`);
    // やり直しを素早く 2 度押しても、1 回だけ送る
    await page.evaluate(() => { window.__rpCalls = []; window.__rpFailOlder = false; });
    await retry.dblclick();
    await page.waitForFunction(() => document.querySelectorAll("#rpList [data-testid=report-day]").length === 24, null, { timeout: 5000 }).catch(() => wrong.push("やり直しで古い日を読み足さない"));
    const olderCalls = (await calls()).filter((c) => c.tool === "list_reports" && c.input.before).length;
    if (olderCalls !== 1) wrong.push(`やり直しを 2 度押すと ${olderCalls} 回送った`);
    // 月を選ぶと、その月を読み、月の見出しを出さず、一覧の一番上から見せる
    await page.$eval("#rpList", (el) => { el.scrollTop = 300; });
    await page.evaluate(() => { window.__rpCalls = []; });
    await page.click("#rpMonthBtn");
    await page.locator(`${MENU} [role^=menuitem]`).last().click();
    await page.waitForFunction(() => window.__rpCalls.some((c) => c.tool === "list_reports" && c.input.month), null, { timeout: 3000 }).catch(() => wrong.push("月を選んでも、その月を読まない"));
    await page.waitForTimeout(300);
    const month = (await calls()).find((c) => c.input.month)?.input.month ?? "";
    const v = await page.evaluate(() => ({ heads: document.querySelectorAll("#rpList > h2").length, label: document.getElementById("rpMonthBtn")?.textContent.trim(), top: document.getElementById("rpList").scrollTop }));
    if (v.heads || !v.label?.endsWith(`${Number(month.slice(5))}月`) || v.top !== 0) wrong.push(`月で絞り込んだ形が違う: ${JSON.stringify(v)} ${month}`);
    // ホームに移ってから開き直すと、選んだ月のまま読み直す
    await page.evaluate(() => { window.__rpCalls = []; });
    if (!(await docked())) {
      await page.click("#drawerBtn");
      await page.waitForTimeout(400);
    }
    await page.click("#nav-home");
    await page.waitForFunction(() => !document.getElementById("report"));
    await page.waitForTimeout(300);
    await openReport();
    const again = (await calls()).filter((c) => c.tool === "list_reports");
    if (again.length !== 1 || again[0].input.month !== month || again[0].input.before) wrong.push(`開き直しても、選んだ月の一覧を読み直さない: ${JSON.stringify(again)}`);
    const label = await page.evaluate(() => document.getElementById("rpMonthBtn")?.textContent.trim());
    if (!label?.endsWith(`${Number(month.slice(5))}月`)) wrong.push(`開き直すと月の絞り込みが戻る: ${label}`);
    // 低いウィンドウでメニューがスクロールするとき、開いたら選んだ月（一番下）が見える所まで送る
    const size = page.viewportSize();
    await page.setViewportSize({ width: size.width, height: 280 });
    await page.waitForTimeout(300);
    await page.click("#rpMonthBtn");
    await page.waitForSelector(MENU);
    await page.waitForTimeout(300);
    const seen = await page.$eval(MENU, (menu) => {
      const box = menu.parentElement;
      const item = menu.querySelector("[aria-checked=true]");
      const [b, i] = [box.getBoundingClientRect(), item?.getBoundingClientRect()];
      return { scrolls: box.scrollHeight > box.clientHeight, inside: !!i && i.top >= b.top - 0.5 && i.bottom <= b.bottom + 0.5, top: box.scrollTop };
    });
    if (!seen.scrolls) wrong.push("低いウィンドウで月のメニューがスクロールしない（確かめられない）");
    else if (!seen.inside) wrong.push(`開いた月のメニューで、選んだ月が見えない: ${JSON.stringify(seen)}`);
    await page.keyboard.press("Escape");
    await page.setViewportSize(size);
  } catch (error) {
    wrong.push(error.message.split("\n").slice(0, 3).join(" "));
  }
  await context.close();
  for (const [what, v] of Object.entries(got)) if (v.over) wrong.push(`${what}: 横スクロール ${v.over}`);
  const fine = errors.length === 0 && wrong.length === 0;
  console.log(`${fine ? "ok  " : "FAIL"} report-${width}-${colorScheme}${wrong.length ? ` ${wrong.join("; ")}` : ""}${errors.length ? ` エラー: ${errors.join("; ")}` : ""}`);
  return fine;
}
