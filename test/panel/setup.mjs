// 撮影（playwright.config.mjs）の前に一度だけ呼ぶ。まとめた JS と CSS が新しいかを確かめ（古ければ、まとめ直し終わるまで待つかまとめ直す。fresh.mjs）、
// 書き出し（DEN_MOCKS=write）では、先に一覧のページとまとめたコンソールの CSS を docs/spec/mocks/ に書く（shots-mock.mjs）。
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { chromium } from "@playwright/test";
import { assertFresh } from "./fresh.mjs";
import { writeMockIndex } from "./shots-mock.mjs";

export default async function setup() {
  await assertFresh();
  if (process.env.DEN_MOCKS !== "write") return;
  const browser = await chromium.launch();
  try {
    if (!(await writeMockIndex(browser, await readFile(resolve("dist/console.css"), "utf8")))) throw new Error("一覧のページか console.css を書き出せない");
  } finally {
    await browser.close();
  }
}
