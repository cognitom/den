// 列の並びを指で払う確かめ（#1378）。カードの上から払って列の並びが横に動くか（cardSwipe）と、指を置いた要素が外れても触れている印が外れるか（liftDetached）、
// 続けて 2 回払うと 2 列先に止まるか（twoSwipes）。
// shots-panel2-home.mjs・shots-panel2-issue.mjs・shots-panel2-members.mjs で使う。

/**
 * 並び sel のカードの上に指を置き、左へ 160px 払う（ブラウザの指の動き。指で触れる端末の大きさで使う）。指を離す直前に並びが横に動いた量を返す。
 * 払った後は指を離し、並びを元の位置に戻す。指を置いた所が並びの中のカードでなければ null。
 * 元の位置に戻らないか、選んでいるタブが払う前と違えば、そう書いた Error を投げる。
 */
export async function cardSwipe(page, sel) {
  const at = await page.evaluate((sel) => {
    const bar = document.querySelector(sel);
    if (!bar) return null;
    const r = bar.getBoundingClientRect();
    const x = Math.round(r.left + r.width * 0.6), y = Math.round(r.top + r.height * 0.5);
    const el = document.elementFromPoint(x, y);
    if (!el || el === bar || !bar.contains(el)) return null;
    return { x, y, left: bar.scrollLeft };
  }, sel);
  const picked = () => page.evaluate(() => [...document.querySelectorAll("[role=tab][aria-selected=true]")].map((t) => t.textContent.trim()).join("|"));
  const tabs = await picked();
  if (!at) return null;
  const cdp = await page.context().newCDPSession(page);
  const touch = (type, x) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints: x === null ? [] : [{ x, y: at.y, id: 1 }] });
  await touch("touchStart", at.x);
  for (let i = 1; i <= 20; i++) {
    await touch("touchMove", at.x - i * 8);
    await page.waitForTimeout(16);
  }
  const moved = await page.$eval(sel, (bar, left) => bar.scrollLeft - left, at.left);
  // 指を止めてから離す（勢いで隣の列へ送らない）
  await page.waitForTimeout(200);
  await touch("touchEnd", null);
  await cdp.detach();
  await settled(page, sel);
  await page.$eval(sel, (bar, left) => bar.scrollTo({ left, behavior: "instant" }), at.left);
  await settled(page, sel);
  const back = await page.waitForFunction(({ sel, left }) => Math.abs(document.querySelector(sel).scrollLeft - left) < 1, { sel, left: at.left }, { timeout: 3000 }).then(() => true, () => false);
  if (!back) throw new Error(`カードの上から払った後、${sel} が元の位置（${at.left}）に戻らない: ${await page.$eval(sel, (bar) => bar.scrollLeft)}`);
  const now = await picked();
  if (now !== tabs) throw new Error(`カードの上から払って戻した後、選んでいるタブが替わった: ${tabs} → ${now}`);
  return moved;
}

/**
 * 並び sel の今見えている列から、左へ 2 回続けて払う（#1386）。1 回目は指を止めずに離し、止まるのを待たずに 2 回目の指を置く。
 * 止まるのを待ち、払う前と後に左端にそろった列（並びの子のうち属性 attr を持つもの）を返す: { from, to, key }。from と to は何番目か、key は後の列の attr の値。
 * 払う前か後に左端にそろった列がなければ、{ missing: 理由 } を返す（呼ぶ側で違う点に積み、場面の残りの確かめは続ける）。並びは元の位置に戻さない。
 */
export async function twoSwipes(page, sel, attr) {
  const seen = () => page.evaluate(({ sel, attr }) => {
    const bar = document.querySelector(sel);
    if (!bar) return null;
    const panes = [...bar.children].filter((el) => el.hasAttribute(attr));
    const at = panes.findIndex((el) => Math.abs(el.getBoundingClientRect().left - bar.getBoundingClientRect().left) < 1);
    const r = bar.getBoundingClientRect();
    return at < 0 ? null : { at, key: panes[at].getAttribute(attr), x: r.left + r.width, w: r.width, y: Math.round(r.top + r.height * 0.5) };
  }, { sel, attr });
  const was = await seen();
  if (!was) return { missing: `続けて 2 回払うのを確かめられない: ${sel} に左端にそろった列がない` };
  const cdp = await page.context().newCDPSession(page);
  const touch = (type, x) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints: x === null ? [] : [{ x, y: was.y, id: 1 }] });
  // 並びの右の端の近くから左の端の近くまで払う。1 回で 0.9 列ほど動く
  const swipe = async () => {
    const x0 = Math.round(was.x - was.w * 0.05), d = was.w * 0.9;
    await touch("touchStart", x0);
    for (let i = 1; i <= 10; i++) {
      await touch("touchMove", Math.round(x0 - (d * i) / 10));
      await page.waitForTimeout(16);
    }
    await touch("touchEnd", null);
  };
  try {
    await swipe();
    await page.waitForTimeout(30);
    await swipe();
  } finally {
    await cdp.detach();
  }
  await settled(page, sel);
  await page.waitForTimeout(300);
  await settled(page, sel);
  const now = await seen();
  if (!now) return { missing: `続けて 2 回払った後、${sel} に左端にそろった列がない` };
  return { from: was.at, to: now.at, key: now.key };
}

/** 並びの横の位置が 300ms 動かなくなるまで待つ。 */
async function settled(page, sel) {
  let was = null;
  for (let i = 0; i < 20; i++) {
    await page.waitForTimeout(300);
    const now = await page.$eval(sel, (bar) => bar.scrollLeft);
    if (now === was) return;
    was = now;
  }
}

/**
 * 並び sel の今見えている列に指を置いた形を作り、指を置いた要素を外してから指を離す（描き直しで差し替わった要素の touchend は、並びへ届かない）。
 * その後に下のタブ tab を押し、止まるのを待って、押したタブが選ばれ、その列（並びの中の pane）が並びの左端にそろったかを見る。そろったら true。
 * 触れている印が残ると、並びは指の下の列を動かさない。指を置いたときの列が残ると、押したタブの列でなく、その隣に戻る（2 列以上離れたタブで確かめる）。
 * 並びか、今見えている列が見つからなければ、そう書いた Error を投げる。
 */
export async function liftDetached(page, sel, { tab, pane }) {
  const was = await page.evaluate((sel) => {
    const bar = document.querySelector(sel);
    if (!bar) return { missing: "並び" };
    const pane = [...bar.children].find((el) => el.offsetWidth && Math.abs(el.getBoundingClientRect().left - bar.getBoundingClientRect().left) < 1);
    if (!pane) return { missing: "今見えている列" };
    const el = document.createElement("i");
    pane.append(el);
    const touch = new Touch({ identifier: 9, target: el, clientX: 200, clientY: 400 });
    el.dispatchEvent(new TouchEvent("touchstart", { bubbles: true, touches: [touch], targetTouches: [touch], changedTouches: [touch] }));
    el.remove();
    el.dispatchEvent(new TouchEvent("touchend", { bubbles: true, touches: [], targetTouches: [], changedTouches: [touch] }));
    return {};
  }, sel);
  if (was.missing) throw new Error(`指を置いた要素が外れても印が外れるかを確かめられない: ${sel} に${was.missing}がない`);
  await page.click(tab);
  await page.waitForTimeout(300);
  await settled(page, sel);
  return page.waitForFunction(({ sel, tab, pane }) => {
    const bar = document.querySelector(sel), el = bar?.querySelector(pane);
    return document.querySelector(tab)?.getAttribute("aria-selected") === "true" && !!el && Math.abs(el.getBoundingClientRect().left - bar.getBoundingClientRect().left) < 1;
  }, { sel, tab, pane }, { timeout: 3000 }).then(() => true, () => false);
}
