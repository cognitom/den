// 撮影で、時間のたつのを待つ所（つなぎ直しの間、時間切れなど）を縮める。ページの時計は shots.playwright.mjs が入れておく。
// 時計は前へ進めるだけで、後ろへは戻さない（console/ は Date.now() に待ちを足して期限を覚えるので、戻すと期限が延びて後の待ちが明けない）。
// 送った分だけページの時刻が進むので、1 つの context の中で、送りと実際の時間を合わせて 1 分を超えないようにする（shot() が見張る）。

/**
 * until（セレクタか、ページで評価する関数）が真になるまで、ページの時計を step ずつ先へ送る（実際には待たない）。
 * max 回送っても真にならなければ false を返す。送った時計がページの読み直しを起こしたら、読み終えるのを待ってから確かめ直す
 * （読み直しの間に確かめると "Execution context was destroyed" で投げるので、その時は真でないとみなす）。
 */
export async function forwardUntil(page, until, { step = 1000, max = 40 } = {}) {
  const check = typeof until === "string" ? async () => !!(await page.$(until)) : () => page.evaluate(until);
  const met = async () => {
    await settled(page);
    return check().catch((error) => {
      if (/Execution context was destroyed|navigat/i.test(String(error?.message))) return false;
      throw error;
    });
  };
  for (let i = 0; i <= max; i++) {
    if (await met()) return true;
    if (i === max) break;
    await page.clock.fastForward(step);
    await page.waitForTimeout(50);
  }
  return false;
}

/** 読み直しの最中なら、新しいページを読み終えるまで待つ。 */
async function settled(page) {
  await page.waitForLoadState("load").catch(() => {});
}

/** 知らせ（トースト）が自然に消えるまで、ページの時計を進めて待つ。消えなければ投げる。 */
export async function toastsGone(page) {
  if (!(await forwardUntil(page, () => !document.querySelector("[role=region][aria-label=操作の結果] [role=alertdialog]"), { max: 10 }))) throw new Error("知らせが消えない");
}
