// コンソールを HTTP サーバーのページ（手元の serveWeb）と固定のデータで開き、画面を撮って確かめる。仕事の一覧は jobs.mjs、場面ごとの操作と確かめは shots-*.mjs が持つ。
// 場面の多くは、コンソールの本物のインターフェースが呼ぶ /api と /api/events に、ページの中の代用品の den が答える（fake-den.mjs）。
// つながらないときと den が止まったときの場面は、手元のサーバーの /api を呼ぶ。
// 仕事 1 つが 1 つのテストで、@playwright/test がワーカーに分けて同時に走らせる（playwright.config.mjs）。画像は toHaveScreenshot で前に撮ったもの（.shots/）と比べる。
// 動きだけを確かめる所は、bun の中のヘッドレス DOM（happy-dom）で確かめる（test/console-*.test.tsx）。ここでは、本物のブラウザでしか分からない見た目と測りを確かめる。
import { existsSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { expect, test as base } from "@playwright/test";
import { shotJobs } from "./jobs.mjs";
import { fakeTransport } from "./fake-den.mjs";
import { SCENES_NOW, normalScene, touchFirst } from "./scenes.mjs";
import { stub } from "./stub.mjs";
import { sceneAnswer, serveWeb } from "./web-page.mjs";

const MOCKS = process.env.DEN_MOCKS ?? "";
/** 前に撮った画像の置き場（playwright.config.mjs の snapshotPathTemplate と同じ）。 */
const SHOTS = resolve(".shots");

/**
 * ページに代用品の den を入れる。先に本物のインターフェースが呼ぶ入口（fakeTransport）を置き、代用品（stub）がそこに den を入れる。
 * before は入口を置いた後、代用品を入れる前に呼ぶ（入口を包む代用品を足す。shots-panel2-repos.mjs）。
 */
async function addStub(page, arg, before) {
  await page.addInitScript(fakeTransport);
  if (before) await before();
  await page.addInitScript(stub, arg);
}

const test = base.extend({
  // コンソール（console/）をまとめた CSS と JS。ワーカーごとに 1 回読む（まとめ直しは playwright.config.mjs の globalSetup が待つ）
  assets: [async ({}, use) => {
    await use({ css: await readFile(resolve("dist/console.css"), "utf8"), js: await readFile(resolve("dist/console.js"), "utf8") });
  }, { scope: "worker" }],
  // 代用品のエンドポイントで開くコンソールのページ。どのリポジトリでも配る。/api には答えるが、代用品のエンドポイントは呼ばない。ワーカーごとに 1 つ立てる
  site: [async ({ assets }, use) => {
    const site = await serveWeb({ ...assets, answer: sceneAnswer(normalScene.payloads) });
    await use(site);
    await site.close();
  }, { scope: "worker" }],
  // 開く context は、指定がなければ触れる小さな画面にする（scenes.mjs の touchFirst）。
  // ページの時計は、場面のデータと同じ決まった「今」（playwright.config.mjs）から、ふつうに進める。同じ画像になるよう、撮るコマは分の単位の時刻が替わる前（1 分以内）にする
  // 時計は前へ進むだけなので、送りと実際の時間が 1 分を超える長い場面は context を分ける。撮るたびに確かめ、またいでいたら失敗にする。
  // node の Date.now はずらさない（playwright の時計の仕組みが node の時刻で動くので、ずらすとページの時計が合わなくなる）
  shotBrowser: [async ({ browser }, use) => {
    const shotBrowser = touchFirst(browser);
    const newContext = shotBrowser.newContext.bind(shotBrowser);
    shotBrowser.newContext = async (options) => {
      const context = await newContext(options);
      await context.clock.install({ time: SCENES_NOW });
      await context.clock.resume();
      return context;
    };
    await use(shotBrowser);
  }, { scope: "worker" }],
});

/** 撮るコマの時刻が、場面の「今」から 1 分をまたいでいないかを見張る（時計は前へ進むだけなので、長い場面は context を分ける）。 */
async function watchMinute(page, name) {
  const at = await page.evaluate(() => Date.now());
  expect.soft(at - SCENES_NOW, `${name}: 撮るコマの時刻が場面の「今」から 1 分をまたいだ（context を分ける）`).toBeLessThan(60_000);
}

/** toHaveScreenshot と同じく、続けて撮った 2 枚が同じになる（落ち着く）まで撮り直してから、.shots/<名前> に書く。 */
async function settledShot(page, name) {
  const options = { animations: "disabled", caret: "hide", scale: "device" };
  let last = await page.screenshot(options);
  let settled = false;
  for (let i = 0; i < 20 && !settled; i++) {
    await page.waitForTimeout(100);
    const next = await page.screenshot(options);
    settled = next.equals(last);
    last = next;
  }
  expect.soft(settled, `${name}: 画面が落ち着かない`).toBe(true);
  await writeFile(resolve(SHOTS, name), last);
}

for (const { title, run } of shotJobs({ mocks: !!MOCKS, write: MOCKS === "write" })) {
  test(title, async ({ shotBrowser, site, assets }, testInfo) => {
    // 場面の確かめは console.log に「ok」か「FAIL」の行を出す。行を貯めて、通らなければ失敗の文に添える
    const lines = [];
    const print = console.log;
    console.log = (...args) => {
      lines.push(args.join(" "));
      print(...args);
    };
    const ctx = {
      browser: shotBrowser,
      origin: site.origin,
      addStub,
      pageOf: (scene) => `${site.origin}/r/${encodeURIComponent(scene.scope)}`,
      out: testInfo.outputDir,
      // 画像は前に撮ったもの（.shots/<名前>）と比べる。違っても止めずに続け、テストを失敗にする（違いは .shots/results/ に出る）。
      // 前に撮ったものがなければ（新しい作業ツリーなど）、比べずに、落ち着くのを待って撮って置く（toHaveScreenshot は、ないものを書いた上で失敗にする）
      shot: async (page, name) => {
        await watchMinute(page, name);
        if (!existsSync(resolve(SHOTS, name))) return void (await settledShot(page, name));
        await expect.soft(page, name).toHaveScreenshot(name);
      },
      // 比べずに、落ち着くのを待って .shots/<名前> に書く（ガイドの画像。docs/guide/images/ に写すので、毎回今の形にする）
      save: async (page, name) => {
        await watchMinute(page, name);
        await settledShot(page, name);
      },
      serve: (payloads) => serveWeb({ ...assets, answer: sceneAnswer(payloads) }),
    };
    let ok;
    try {
      ok = await run(ctx);
    } finally {
      console.log = print;
    }
    expect(ok, lines.filter((l) => !l.startsWith("ok ")).join("\n") || "確かめが通らない").toBe(true);
  });
}
