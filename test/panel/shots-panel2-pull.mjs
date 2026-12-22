// イシューの列のカードを下に引いて読み直す（#1430。console/PullReload.tsx）を撮って確かめる。jobs.mjs から呼ぶ。
// 場面は scenes.mjs の repoIssueScene。/r/shop?view=issues&issue=55 を開き、#55 の本文のカードを指で下に引いたまま（pulling）と、離して読んでいる間（reading）を撮る。
// 読んでいる間は get_issue の答えを遅らせる（stub.mjs の __slow）。引く動きと読み直しの中身は、ヘッドレス DOM で確かめる（test/console-pull.test.tsx）。
// 確かめるのは、引いた列のカードだけが下にずれ（ほかの列は動かない。1 列では下のスイッチを覆わない）、丸（40px）が空いたところの横の中央と縦の中央にあり、読んでいる間はカードが PULL_REST だけずれたまま止まること。
// 画像は pull-<幅>-<明暗>-<形>.png。

/** 指で引いた量に対して、カードがずれる量（PullReload.tsx の PULL_RATE と PULL_REST）。 */
const RATE = 0.5, REST = 64;

/** #55 のカード、丸、ほかの列のカードの位置を測る。座標はコンソールの CSS の px（大きな画面の倍率で割る）。 */
const measure = (page) => page.evaluate(() => {
  const z = document.documentElement.currentCSSZoom || 1;
  const box = (el) => {
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { left: r.left / z, top: r.top / z, width: r.width / z, height: r.height / z };
  };
  const scroll = document.getElementById("issueScroll");
  const pull = scroll?.closest("[data-testid=pull]");
  const card = scroll?.parentElement;
  const ring = pull?.querySelector("[data-testid=pull-ring]");
  const others = ["repoIssues", "issueLogScroll"].map((id) => box(document.getElementById(id)?.parentElement)).filter(Boolean);
  // 下のスイッチ（1 列だけ）の中央に、スイッチが見えているか（ずらしたカードが覆わないか）
  const tabs = document.getElementById("issueTabs");
  const t = tabs?.getBoundingClientRect();
  const tabsShown = t ? tabs.contains(document.elementFromPoint(t.left + t.width / 2, t.top + t.height / 2)) : null;
  return { pull: box(pull), card: box(card), ring: box(ring), others, tabsShown, ringOpacity: ring ? getComputedStyle(ring).opacity : null };
});

/** 引いて読み直す形を撮る。違う点を出し、1 つでもあれば false を返す。 */
export async function panel2PullShots({ browser, scene, origin, addStub, shot, size }) {
  const { width, height, colorScheme, options } = size;
  const wrong = [];
  const errors = [];
  const name = (what) => `pull-${width}-${colorScheme}-${what}.png`;
  const context = await browser.newContext({ viewport: { width, height }, colorScheme, ...options, hasTouch: true });
  const page = await context.newPage();
  page.on("pageerror", (error) => errors.push(error.message));
  await addStub(page, { scope: scene.scope, payloads: scene.payloads });
  const near = (a, b, what) => {
    if (Math.abs(a - b) > 1.5) wrong.push(`${what}: ${a.toFixed(1)}（${b.toFixed(1)} のはず）`);
  };
  try {
    await page.goto(`${origin}/r/${scene.scope}?view=issues&issue=55`, { waitUntil: "load" });
    await page.waitForFunction(() => document.getElementById("repoIssueBody")?.textContent.includes("クーポンを使ったとき"));
    await page.waitForTimeout(500);
    await page.evaluate(() => document.fonts.ready);
    const rest = await measure(page);
    if (rest.ringOpacity !== "0") wrong.push(`引く前から丸が見える: ${rest.ringOpacity}`);
    // 読んでいる間を撮るため、get_issue の答えを遅らせる
    await page.evaluate(() => { window.__slow = { get_issue: 60_000 }; });
    const cdp = await context.newCDPSession(page);
    const x = Math.round(rest.card.left + rest.card.width / 2), y0 = Math.round(rest.card.top + 120), dy = 200;
    const touch = (type, y) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints: y === null ? [] : [{ x, y, id: 1 }] });
    await touch("touchStart", y0);
    for (let i = 1; i <= 20; i++) {
      await touch("touchMove", Math.round(y0 + (dy * i) / 20));
      await page.waitForTimeout(16);
    }
    await page.waitForTimeout(200);
    const pulling = await measure(page);
    await shot(page, name("pulling"));
    await touch("touchEnd", null);
    await cdp.detach();
    await page.waitForTimeout(500);
    const reading = await measure(page);
    await shot(page, name("reading"));

    const check = (got, shift, what) => {
      near(got.card.top - rest.card.top, shift, `${what}のカードのずれ`);
      if (!got.ring) return wrong.push(`${what}の丸がない`);
      near(got.ring.width, 40, `${what}の丸の幅`);
      near(got.ring.left + got.ring.width / 2, got.card.left + got.card.width / 2, `${what}の丸の横の中央`);
      near(got.ring.top + got.ring.height / 2, rest.card.top + shift / 2, `${what}の丸の縦の中央`);
      if (got.ringOpacity !== "1") wrong.push(`${what}の丸が薄い: ${got.ringOpacity}`);
      got.others.forEach((o, i) => near(o.top, rest.others[i].top, `${what}のほかの列のカードの上端`));
      if (got.tabsShown === false) wrong.push(`${what}に、ずらしたカードが下のスイッチを覆う`);
    };
    check(pulling, Math.min(120, dy * RATE), "引いている間");
    check(reading, REST, "読んでいる間");
  } catch (error) {
    wrong.push(error.message.split("\n")[0]);
  }
  await context.close();
  const fine = errors.length === 0 && wrong.length === 0;
  console.log(`${fine ? "ok  " : "FAIL"} pull-${width}-${colorScheme}${wrong.length ? ` ${wrong.join("; ")}` : ""}${errors.length ? ` エラー: ${errors.join("; ")}` : ""}`);
  return fine;
}
