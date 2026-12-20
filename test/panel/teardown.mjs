// 撮影（playwright.config.mjs）の後に一度だけ呼ぶ。書き出し（DEN_MOCKS=write）では、一覧のページからどの場面も開けるかを確かめる（shots-mock.mjs）。
// root で動いたとき（コンテナの中）は、書いたファイル（.shots/ と docs/spec/mocks/）をマウントの所有者に渡す。
import { chown, readdir, stat } from "node:fs/promises";
import { resolve } from "node:path";
import { chromium } from "@playwright/test";
import { MOCK_DIR, checkMockIndex } from "./shots-mock.mjs";

/** dir と、その中のファイルを owner に渡す（持ち主が同じなら飛ばす）。 */
async function own(dir, { uid, gid }) {
  const names = await readdir(dir, { recursive: true }).catch(() => null);
  if (!names) return;
  for (const path of [dir, ...names.map((n) => `${dir}/${n}`)]) {
    const now = await stat(path);
    if (now.uid !== uid || now.gid !== gid) await chown(path, uid, gid);
  }
}

export default async function teardown() {
  const write = process.env.DEN_MOCKS === "write";
  if (write) {
    const browser = await chromium.launch();
    try {
      if (!(await checkMockIndex(browser))) throw new Error("書き出した一覧のページから開けない場面がある");
    } finally {
      await browser.close();
    }
    console.log(`書き出し: ${MOCK_DIR}`);
  }
  if (process.getuid?.() !== 0) return;
  const owner = await stat(".");
  await own(resolve(".shots"), owner);
  if (write) await own(MOCK_DIR, owner);
}
