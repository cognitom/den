// コンソールの撮影（test/panel/shots.playwright.mjs）の設定。test/panel/shots.mjs が場面の名前を --grep に直して呼ぶ（直に bunx playwright test でも撮れる）。
// 画像は toHaveScreenshot で .shots/<名前>.png と比べる（ないものは書く）。違ったときの実際の画像と違いは .shots/results/ に出る。入れ替えるなら -u（--update-snapshots）。
// 撮る前に、まとめた JS と CSS（dist/console.*）が console/ より新しいかを確かめる（globalSetup。test/panel/fresh.mjs）。
import { availableParallelism } from "node:os";
import { defineConfig } from "@playwright/test";

// 画像を前のものと比べるので、撮るときのタイムゾーンと「今」を決めておく。ワーカーとブラウザは、この環境変数を受け継ぐ。
// 場面のデータの時刻は、この今からのずれで作り（scenes.mjs）、ページの時計はテストごとにこの今から進める（shots.playwright.mjs）
process.env.TZ = "Asia/Tokyo";
process.env.DEN_SHOTS_NOW ??= String(Date.parse("2026-11-30T15:00:00+09:00"));

export default defineConfig({
  testDir: "test/panel",
  testMatch: "shots.playwright.mjs",
  outputDir: ".shots/results",
  snapshotPathTemplate: ".shots/{arg}{ext}",
  fullyParallel: true,
  workers: availableParallelism(),
  // 場面の中で何度も待つので、1 つの仕事の上限は長めにする（いまの一番長い仕事でも 1 分かからない）
  timeout: 120_000,
  reporter: [["list"]],
  globalSetup: "./test/panel/setup.mjs",
  globalTeardown: "./test/panel/teardown.mjs",
  expect: {
    toHaveScreenshot: {
      // 端末の倍率のまま撮る（CSS の px に縮めない）。動きは止めて撮る
      scale: "device",
      animations: "disabled",
    },
  },
  use: {
    headless: true,
    // 待つ操作の上限は、素の playwright と同じ 30 秒（@playwright/test の既定は上限なしで、止まった所が分からなくなる）
    actionTimeout: 30_000,
    navigationTimeout: 30_000,
  },
});
