// リポジトリの緊急停止（#1337。console/ReposView.tsx・console/StopBand.tsx）を撮って確かめる。jobs.mjs から呼ぶ。
// 場面は scenes.mjs の reposScene・repoIssuesScene・membersScene。画像は stop-<幅>-<明暗>-<形>.png（444・883・1440）。
//   ask（den のカードの「緊急停止」の確かめ）・repos（停止中のカード）・issues（イシューの画面）・members（担当の画面）
// 確かめること: 帯が見出しとカードの間（リポジトリの画面では人格の行の上）にあり、下のカードと左右がそろう。担当の画面で左端の列だけに帯を出しても、時刻の点線が同じ高さにそろう。
// 押した後に送るものと帯の出し入れは test/console-emergency.test.tsx で見る。
import { REPO_SIZES, SEED, fakeRepos } from "./shots-repos.mjs";

/** 撮る大きさ（明暗とも）。 */
export const PANEL2_STOP_SIZES = ["light", "dark"].flatMap((colorScheme) => REPO_SIZES.filter((s) => s.width !== 360).map((s) => ({ ...s, colorScheme })));

const BAND = "[data-testid=stop-band]";

/** 場面のリポジトリを緊急停止中にする。止めた人格にはマージ権がない。 */
const stopped = (scene) => ({
  ...scene.payloads,
  daemon: { ...scene.payloads.daemon, emergency_stops: [scene.scope] },
  personas: scene.payloads.personas.map((p) => (p.repo === scene.scope ? { ...p, merge: { mode: "none", issues: [] } } : p)),
});

/** 緊急停止の形を撮る。違う点を出し、1 つでもあれば false を返す。 */
export async function panel2StopShots({ browser, scenes, origin, addStub, shot, size }) {
  const { width, height, colorScheme, options, wide } = size;
  const wrong = [];
  const view = async (what, scene, payloads, query, ready, steps, init) => {
    const context = await browser.newContext({ viewport: { width, height }, colorScheme, ...options });
    const page = await context.newPage();
    page.on("pageerror", (error) => wrong.push(`${what} のエラー: ${error.message}`));
    const shoot = async (name) => {
      await page.mouse.move(width - 5, height - 5);
      await page.evaluate(() => document.fonts.ready);
      await shot(page, `stop-${width}-${colorScheme}-${name}.png`);
    };
    try {
      await addStub(page, { scope: scene.scope, payloads }, init && (() => init(page)));
      await page.goto(`${origin}/r/${scene.scope}?view=${query}`, { waitUntil: "load" });
      await page.waitForSelector(ready);
      await page.waitForTimeout(600);
      await steps(page, shoot);
    } catch (error) {
      wrong.push(`${what}: ${error.message.split("\n")[0]}`);
    }
    await context.close();
  };
  /** 見えている帯と、すぐ下の要素の位置（コンソールの CSS の px）。 */
  const bands = (page) => page.evaluate((sel) => {
    const z = document.documentElement.currentCSSZoom || 1;
    const px = (n) => Math.round(n / z);
    return [...document.querySelectorAll(sel)].map((el) => ({ el, b: el.getBoundingClientRect() })).filter(({ b }) => b.left >= 0 && b.right <= innerWidth).map(({ el, b }) => {
      const next = el.nextElementSibling.getBoundingClientRect(), head = el.previousElementSibling.getBoundingClientRect();
      return { height: px(b.height), above: px(b.top - head.bottom), gap: px(next.top - b.bottom), left: px(b.left - next.left), right: px(next.right - b.right) };
    });
  }, BAND);
  const expectBand = async (page, what, want) => {
    const got = await bands(page);
    if (JSON.stringify(got) !== JSON.stringify([want])) wrong.push(`${what} の帯の位置が違う: ${JSON.stringify(got)}`);
  };

  const card = "[data-testid=repo-card][data-repo=den]";
  const fakes = (page) => page.addInitScript(fakeRepos, SEED);
  await view("確かめ", scenes.repos, scenes.repos.payloads, "repos", card, async (page, shoot) => {
    await page.locator(`${card} [data-testid=repo-stop]`).scrollIntoViewIfNeeded();
    await page.click(`${card} [data-testid=repo-stop]`);
    await page.waitForSelector("[role=alertdialog]");
    await page.waitForTimeout(400);
    await shoot("ask");
  }, fakes);
  await view("リポジトリ", scenes.repos, stopped(scenes.repos), "repos", BAND, async (page, shoot) => {
    // 並びの箱だけを送る（scrollIntoView は、画面の外の枠まで動かす）
    await page.$eval(card, (el) => {
      const box = el.parentElement, a = el.getBoundingClientRect(), b = box.getBoundingClientRect();
      box.scrollTop += a.top - b.top - 16;
      if (a.right > b.right) box.scrollLeft += a.right - b.right + 12;
    });
    await page.waitForTimeout(200);
    await shoot("repos");
    await expectBand(page, "カード", { height: 48, above: 0, gap: 0, left: 8, right: 8 });
  }, fakes);
  const plain = wide ? { height: 48, above: 0, gap: 8, left: 0, right: 0 } : { height: 48, above: 0, gap: 10, left: 16, right: 16 };
  await view("イシュー", scenes.issues, stopped(scenes.issues), wide ? "issues&issue=55" : "issues", BAND, async (page, shoot) => {
    await shoot("issues");
    await expectBand(page, "イシュー", plain);
  });
  await view("担当", scenes.members, stopped(scenes.members), "members", BAND, async (page, shoot) => {
    await shoot("members");
    await expectBand(page, "担当", plain);
    if (!wide) return;
    // どの列でも中身の上端より下に見えている点線（線は li の真ん中）のうち、1 本以上が画面の同じ高さにある
    const ys = await page.evaluate(() => {
      const z = document.documentElement.currentCSSZoom || 1;
      const cols = [...document.querySelectorAll("#mcols > section")].filter((c) => { const b = c.getBoundingClientRect(); return b.left < innerWidth && b.right > 0; });
      return cols.map((c) => {
        const flow = c.querySelector("[data-flow]").getBoundingClientRect();
        const lines = [...c.querySelectorAll("[data-rows] > li[data-line]")].map((li) => { const b = li.getBoundingClientRect(); return [li.dataset.k, (b.top + b.bottom) / 2]; });
        return Object.fromEntries(lines.filter(([, y]) => y > flow.top && y < flow.bottom).map(([k, y]) => [k, Math.round(y / z)]));
      });
    });
    const [first, ...rest] = ys;
    const even = Object.keys(first).filter((k) => rest.every((r) => k in r && Math.abs(r[k] - first[k]) <= 1));
    if (rest.length && !even.length) wrong.push(`左端の列に帯を出すと、点線の高さがそろわない: ${JSON.stringify(ys)}`);
  });
  console.log(`${wrong.length ? "FAIL" : "ok  "} stop-${width}-${colorScheme}${wrong.length ? ` ${wrong.join("; ")}` : ""}`);
  return wrong.length === 0;
}
