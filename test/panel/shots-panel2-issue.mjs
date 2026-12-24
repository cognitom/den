// コンソールのリポジトリの画面で選んだ issue のイシュー・PR・ログの列（#1351）を撮って確かめる。jobs.mjs から呼ぶ。
// 場面は scenes.mjs の repoIssueScene。/r/shop を開いて操作して撮り、撮るたびにログの列にレビューのカードを混ぜないかを確かめる。
// 要素は、クラスの名前でなく id・data-testid・role・data-* で探す。
// 画像は repo-issue-<幅>-<明暗>-<形>.png。
//   列を並べる幅: fit（#55。PR の本文は 1/3 で切れる）・open（PR の本文を開いた形）・two（PR が 2 本の #56）・two-picked（リストで #94 を選んだ形）・pull（イシューのない PR #97）・
//   done（「完了」の #49）・old（どの一覧にもない #12）
//   444: phone（イシューの列）・phone-pr（下のスイッチで PR の列）・phone-open（PR の本文を開いた形）・phone-log（ログの列）
//   どの幅も stopped（#55 の「停止」を押した後。444 では stopped-log（ログの列）も）・acts-now（#90 の「要検討」「キュー」）・acts-later（#74 の「検討する」）・acts-ext（「外から」の #301 の「受け入れる」）・
//   pull-queue（オーナーのない PR #99 の「キュー」）・pull-stop（キューの PR #97 の「停止」）・pull-stopped（#97 の「停止」を押した後）
// 指で触れる幅では、カードの上から横に払うと列の並びが動くことを確かめ、444 では続けて 2 回払うと 2 列先に止まることと、指を置いた要素が外れても下のスイッチで列が動くことと、戻る 1 回でイシューの列に着くことを確かめる。
// 「要検討」を素早く 2 度押しても、set_later を 1 回だけ送ることも確かめる
import { cardSwipe, liftDetached, twoSwipes } from "./swipe.mjs";

/** ログの列に混ざったレビューのカードを数える。 */
const measure = (page) => page.evaluate(() => {
  const log = document.getElementById("issueLogScroll");
  return { logRounds: log ? log.querySelectorAll("[data-round]").length : null };
});

/** イシューの画面の列を撮る。違う点を出し、1 つでもあれば false を返す。 */
export async function panel2IssueShots({ browser, scene, origin, addStub, shot, size }) {
  const { width, height, colorScheme, options } = size;
  const one = width === 444;
  const wrong = [];
  const errors = [];
  const name = (what) => `repo-issue-${width}-${colorScheme}-${what}.png`;
  const base = `/r/${scene.scope}`;
  const context = await browser.newContext({ viewport: { width, height }, colorScheme, ...options });
  const page = await context.newPage();
  page.on("pageerror", (error) => errors.push(error.message));
  await addStub(page, { scope: scene.scope, payloads: scene.payloads });
  const got = {};
  const shoot = async (what) => {
    await page.mouse.move(width - 5, 5);
    await page.evaluate(() => document.fonts.ready);
    got[what] = await measure(page);
    await shot(page, name(what));
  };
  /** 番号 n を出し、本文（PR の列があれば PR の本文も）と画像を読み終えるまで待つ。 */
  const ready = async (n) => {
    await page.waitForFunction((n) => {
      const head = document.querySelector("section[data-pane=issue] [data-testid=issue-head], section[data-pane=pull] [data-testid=pull-head]");
      const loading = document.querySelector("[data-testid=issue-body][data-state=loading]");
      return head?.textContent.includes(`#${n}`) && !loading;
    }, n);
    await page.waitForFunction(() => [...document.querySelectorAll("#repoIssueBody img, #repoPullBody img")].every((img) => img.complete));
    await page.waitForTimeout(250);
  };
  const open = async (n, list = "") => {
    await page.goto(`${origin}${base}?view=issues${list}&issue=${n}`, { waitUntil: "load" });
    await page.evaluate(() => document.fonts.ready);
    await ready(n);
  };
  const moreBtn = "[data-testid=pull-more]";
  const strip = "[data-testid=issue-strip]";
  try {
    await open(55);
    await page.waitForSelector("#issueLogScroll ul > li");
    if (one) {
      const tab = async (key) => {
        await page.click(`#issueTab-${key}`);
        await page.waitForFunction(({ key, strip }) => { const b = document.querySelector(strip), el = b?.querySelector(`:scope > [data-pane="${key}"]`); return !!el && Math.abs(el.getBoundingClientRect().left - b.getBoundingClientRect().left) < 1; }, { key, strip });
        await page.waitForTimeout(300);
      };
      await page.waitForTimeout(300);
      await shoot("phone");
      // カードの上から横に払っても、列の並びが横に動く
      const moved = await cardSwipe(page, strip);
      if (moved === null || moved < 100) wrong.push(`カードの上から横に払っても、列の並びが動かない: ${moved}`);
      await tab("pull");
      await shoot("phone-pr");
      await page.click(moreBtn);
      await page.waitForTimeout(200);
      await shoot("phone-open");
      await tab("log");
      await shoot("phone-log");
      // 戻る 1 回でイシューの列に着く（PR とログの列の間の切り替えは積んだ項目を置き換える）
      await page.goBack();
      await page.waitForFunction(() => document.querySelector("#issueTab-issue")?.getAttribute("aria-selected") === "true", null, { timeout: 3000 }).catch(() => wrong.push("戻る 1 回でイシューの列に着かない"));
      // 指を置いた要素が外れてから指を離しても、触れている印は外れ、下のスイッチで列が動く。撮るのを終えてから、イシューの列に止まるのを待って確かめる
      await tab("issue");
      // 1 回目の払いが止まる前に 2 回目を払うと、イシューの列から 2 列先のログの列に止まり、下のスイッチもそこを指す。確かめたらイシューの列に戻す
      const two = await twoSwipes(page, strip, "data-pane");
      const picked = two.missing ? null : await page.evaluate((key) => document.getElementById(`issueTab-${key}`)?.getAttribute("aria-selected"), two.key);
      if (two.missing) wrong.push(two.missing);
      else if (two.to !== two.from + 2 || picked !== "true") wrong.push(`続けて 2 回払うと、2 列先に止まらない: ${two.from} 番目から ${two.to} 番目（${two.key}、スイッチ ${picked}）`);
      await tab("issue");
      // イシューの列から 2 列離れたログの列
      if (!(await liftDetached(page, strip, { tab: "#issueTab-log", pane: ":scope > [data-pane=log]" }))) wrong.push("指を置いた要素が外れてから指を離して下のスイッチを押すと、その列にそろわない");
    } else {
      await page.waitForSelector("#pullScroll [data-ref]");
      await shoot("fit");
      // カードの上から横に払っても、列の並びが横に動く（指で触れる端末の大きさ）
      if (options.hasTouch) {
        const moved = await cardSwipe(page, "[data-testid=issue-cols]");
        if (moved === null || moved < 100) wrong.push(`カードの上から横に払っても、列の並びが動かない: ${moved}`);
      }
      await page.click(moreBtn);
      await page.waitForTimeout(200);
      await shoot("open");
      // 一覧の行を押す。行は、字の番号で探す
      const row = (n) => page.locator("#repoIssues li button").filter({ hasText: new RegExp(`#${n}(?!\\d)`) }).first();
      const pick = async (n) => {
        await row(n).click();
        await ready(n);
      };
      await pick(56);
      await shoot("two");
      await page.click('#issueScroll [data-pull-pick="94"]');
      await page.waitForFunction(() => document.getElementById("pullScroll")?.closest("section")?.textContent.includes("#94"));
      await page.waitForTimeout(250);
      await shoot("two-picked");
      await pick(97);
      await shoot("pull");
      await page.getByRole("radio", { name: "完了" }).click();
      await row(49).waitFor();
      await pick(49);
      await shoot("done");
      await open(12);
      await page.waitForSelector("#issueLogScroll ul > li");
      await page.waitForTimeout(150);
      await shoot("old");
    }
    // 「停止」を押した後。ボタンが「要検討」「キュー」に替わり、オーナーが外れ、トーストで知らせ、ログの先頭に「#55 を停止した」が出る
    // 同じアドレスを開き直すと、前に積んだログの列の項目が残るので、別の issue を挟む
    await open(90);
    await open(55);
    await page.click("#issueAct-stop");
    await page.waitForSelector("#issueAct-advance", { timeout: 3000 }).catch(() => wrong.push("「停止」を押しても「キュー」に替わらない"));
    await page.getByText("#55 の停止を").waitFor({ timeout: 3000 }).catch(() => wrong.push("「停止」を押しても知らせない"));
    await page.waitForFunction(() => document.getElementById("issueLogScroll")?.textContent.includes("#55 を停止した"), null, { timeout: 3000 }).catch(() => wrong.push("ログに「#55 を停止した」が出ない"));
    await page.waitForTimeout(300);
    await shoot("stopped");
    if (one) {
      if ((await page.getAttribute("#issueTab-issue", "aria-selected")) !== "true") wrong.push("「停止」を押すと、イシューの列から動く");
      await page.click("#issueTab-log");
      await page.waitForTimeout(600);
      await shoot("stopped-log");
    }
    for (const [what, n, list] of [["acts-now", 90], ["acts-later", 74], ["acts-ext", 301, "&ext=1"]]) {
      await open(n, list);
      await shoot(what);
    }
    // イシューのない PR。オーナーのない #99 は「キュー」、キューの #97 は「停止」とマージ権のスイッチ。#97 の「停止」を押すと「キュー」に替わり、オーナーとスイッチが外れる
    await open(99);
    await shoot("pull-queue");
    await open(97);
    await shoot("pull-stop");
    await page.click("#issueAct-stop");
    await page.waitForSelector("#issueAct-advance", { timeout: 3000 }).catch(() => wrong.push("PR の「停止」を押しても「キュー」に替わらない"));
    await page.getByText("PR #97 の停止を").waitFor({ timeout: 3000 }).catch(() => wrong.push("PR の「停止」を押しても知らせない"));
    await page.waitForTimeout(300);
    await shoot("pull-stopped");
    // 「要検討」を押すと、den の返事を待つ間から「検討する」に替わり、返ったリビジョンの一覧が届くまでそのまま。素早く 2 度押しても 1 回だけ送る
    await open(90);
    await page.evaluate(() => { const b = document.getElementById("issueAct-later"); b.click(); b.click(); });
    await page.waitForSelector("#issueAct-review", { timeout: 3000 }).catch(() => wrong.push("「要検討」を押しても「検討する」に替わらない"));
    const sent = await page.evaluate(() => JSON.stringify(window.__calls.filter((c) => c.tool === "set_later").map((c) => c.input)));
    if (sent !== `[{"repo":"${scene.scope}","issue":90,"later":true}]`) wrong.push(`「要検討」で送った set_later が違う: ${sent}`);
  } catch (error) {
    wrong.push(error.message.split("\n").slice(0, 3).join(" "));
  }
  await context.close();
  for (const [what, v] of Object.entries(got)) if (v.logRounds) wrong.push(`${what}: ログにレビューのカードを混ぜる`);
  const fine = errors.length === 0 && wrong.length === 0;
  console.log(`${fine ? "ok  " : "FAIL"} repo-issue-${width}-${colorScheme}${wrong.length ? ` ${wrong.join("; ")}` : ""}${errors.length ? ` エラー: ${errors.join("; ")}` : ""}`);
  return fine;
}
