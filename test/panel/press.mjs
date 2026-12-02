// 人格の名前のリンク（.tlp）を押したときの地（:active の影。panel.css の .tlp:active）を確かめて撮る（#667）。
// shots.mjs（人格のログと詳細）と shots-home.mjs（issue の列）で使う。

/**
 * sel の最初の要素の上でボタンを押したまま撮り（path）、押したときの地が切れていないかを返す（切れていなければ null）。
 * 地は影で外へ 5px 広げるので、要素からスクロールする箱までの祖先が切らない（overflow が visible）こと、影の外形がスクロールする箱の中に収まることを見る。
 * 撮った後は要素の外で離す（押したことにしない）。
 */
export async function pressedName(page, sel, path) {
  const el = await page.$(sel);
  if (!el) return `${sel} がない`;
  await el.scrollIntoViewIfNeeded();
  const box = await el.boundingBox();
  await page.mouse.move(box.x + Math.min(8, box.width / 2), box.y + box.height / 2);
  await page.mouse.down();
  await page.waitForTimeout(80);
  const got = await el.evaluate((a) => {
    const css = getComputedStyle(a);
    if (!a.matches(":active") || css.boxShadow === "none") return `押しても地が付かない: ${css.boxShadow}`;
    const r = a.getBoundingClientRect();
    for (let p = a.parentElement; p; p = p.parentElement) {
      // スクロールする箱の中にない（1 列のホームのバーなど）ときは、画面に収まるかを見る（body と html の overflow は画面の端）
      if (p === document.body || p === document.documentElement) {
        const pad = 5 * (document.documentElement.currentCSSZoom || 1) - 0.5;
        if (r.left - pad < 0 || r.right + pad > innerWidth || r.top - pad < 0 || r.bottom + pad > innerHeight) return "地が画面の外にはみ出す";
        return null;
      }
      const s = getComputedStyle(p);
      const scrolls = /(auto|scroll)/.test(s.overflowY) || /(auto|scroll)/.test(s.overflowX);
      if (scrolls) {
        const c = p.getBoundingClientRect();
        const z = document.documentElement.currentCSSZoom || 1;
        const pad = 5 * z - 0.5;
        if (r.left - pad < c.left || r.right + pad > c.right || r.top - pad < c.top || r.bottom + pad > c.bottom) return `地がスクロールする箱（${p.className || p.id}）の外にはみ出す`;
        return null;
      }
      if (s.overflow !== "visible" || s.overflowX !== "visible" || s.overflowY !== "visible" || s.contain.includes("paint")) return `${p.className || p.tagName} が地を切る（overflow ${s.overflow}）`;
    }
    return null;
  });
  await page.screenshot({ path, animations: "disabled" });
  await page.mouse.move(0, 0);
  await page.mouse.up();
  return got;
}
