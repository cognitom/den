// 1 列で左右に払っている途中を撮る（#1273）。列の間に 10px の地（--ground）があき、隣の列のカードが続いて見えないことを確かめる。
// shots-home.mjs（#hone）、shots-repo-issue.mjs（#repoBody.rione）、shots-members.mjs（#mcols.one）で使う。

/**
 * 並び sel の今止まっている列とその右隣の列の間が画面の真ん中あたりに来るまで送った所で、指を置いたまま撮る（shoot）。撮った後は指を離し、元の列に止まるのを待つ。
 * 指を置いた形は、並びの中の要素に touchstart を送って作る（コンソールは指を置いている間は列に合わせ直さない）。止まる位置（scroll-snap）は撮る間だけ外す。
 * 違う点を wrong に足す。
 */
export async function midSwipe(page, sel, shoot, wrong) {
  const got = await page.evaluate((sel) => {
    const bar = document.querySelector(sel);
    const cols = bar ? [...bar.children].filter((el) => el.offsetWidth) : [];
    const i = cols.findIndex((el) => Math.abs(el.getBoundingClientRect().left - bar.getBoundingClientRect().left) < 1);
    const a = cols[i], b = cols[i + 1];
    if (!a || !b) return { missing: true };
    const touch = new Touch({ identifier: 1, target: a, clientX: 200, clientY: 400 });
    a.dispatchEvent(new TouchEvent("touchstart", { bubbles: true, touches: [touch], targetTouches: [touch], changedTouches: [touch] }));
    window.__swipe = { bar, a, touch };
    bar.style.scrollSnapType = "none";
    // 半分より少し手前（指を離すと 1 列目に戻る所）
    bar.scrollLeft = bar.scrollLeft + (b.offsetLeft - a.offsetLeft) - bar.clientWidth / 2 - 20;
    const z = bar.getBoundingClientRect().width / bar.offsetWidth;
    const ra = a.getBoundingClientRect(), rb = b.getBoundingClientRect();
    const mid = (ra.right + rb.left) / 2, y = (ra.top + ra.bottom) / 2;
    return { gap: (rb.left - ra.right) / z, want: parseFloat(getComputedStyle(bar).columnGap), bare: document.elementFromPoint(mid, y) === bar };
  }, sel);
  if (got.missing) { wrong.push(`払っている途中: ${sel} に列が 2 つない`); return; }
  if (Math.abs(got.gap - 10) > 0.5 || got.want !== 10) wrong.push(`払っている途中: 列の間が 10px でない: ${JSON.stringify(got)}`);
  if (!got.bare) wrong.push(`払っている途中: 列の間に並びの地が見えない（何かが重なる）: ${JSON.stringify(got)}`);
  await shoot();
  await page.evaluate(() => {
    const { bar, a, touch } = window.__swipe;
    bar.style.scrollSnapType = "";
    a.dispatchEvent(new TouchEvent("touchend", { bubbles: true, touches: [], targetTouches: [], changedTouches: [touch] }));
    window.__swiped = { bar, a };
    delete window.__swipe;
  });
  await page.waitForFunction(() => {
    const { bar, a } = window.__swiped;
    return Math.abs(a.getBoundingClientRect().left - bar.getBoundingClientRect().left) < 1 && Math.abs(a.getBoundingClientRect().width - bar.getBoundingClientRect().width) < 1;
  }, null, { timeout: 5000 }).catch(() => wrong.push(`払っている途中: 指を離しても ${sel} が元の列に横いっぱいで止まらない`));
  await page.evaluate(() => { delete window.__swiped; });
}
