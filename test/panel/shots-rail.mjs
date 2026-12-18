// リポジトリの画面（/r/<短縮名>。panel/view-rail.js。#1152）のレールとリポジトリの一覧を撮って確かめる。shots.mjs から呼ぶ。
// リポジトリが 19 個の場面（scenes.mjs の railScene）を、明るい画面と暗い画面で撮る。画像は rail-<幅>-<明暗>-<場面>.png。
//   1440px（レールと一覧を並べる）: list（一覧を固定した形）・thin（固定を外して閉じた形）・over（固定を外して ☰ で重ねた形）・menu（設定のメニュー）
//   883px・852px（レールだけを並べる）・444px（重ねる）: body（閉じた形）・open（☰ で開く途中）・list（☰ で重ねた形）・close（外を押して閉じる途中）
//   どの幅でも support（サポートのダイアログ）と inbox（通知）と home（/ で開いたホーム）。1440px では home-over（ホームで ☰ で重ねた形）と home-pin（ホームで一覧を固定した形）も

const SIZES = [
  { width: 444, height: 858, options: { screen: { width: 444, height: 970 }, deviceScaleFactor: 2, hasTouch: true } },
  { width: 883, height: 727, options: { screen: { width: 883, height: 852 }, deviceScaleFactor: 2, hasTouch: true } },
  // 開いた折りたたみ端末を横に持った幅。883 と同じくレールだけを並べる（#1286）。横に持った形の上下の帯の高さは測っていないので、帯を除く前の高さのまま
  { width: 852, height: 883, options: { screen: { width: 852, height: 883 }, deviceScaleFactor: 2, hasTouch: true } },
  { width: 1440, height: 960, options: { screen: { width: 1440, height: 960 }, deviceScaleFactor: 2 } },
];
/** 撮る大きさと明暗（shots.mjs が 1 つずつに分けて同時に撮る）。 */
export const RAIL_SIZES = ["light", "dark"].flatMap((colorScheme) => SIZES.map((s) => ({ ...s, colorScheme })));

/** リポジトリの画面を撮って確かめる。違う点を出し、1 つでもあれば false を返す。 */
export async function railShots({ browser, scene, origin, addStub, out, size }) {
  const { width, height, colorScheme, options } = size;
  const docked = width === 1440, rail = width === 883 || width === 852;
  const MENU = rail || docked ? "#drawerMenu" : "#drawerBtn";
  const context = await browser.newContext({ viewport: { width, height }, colorScheme, ...options });
  const page = await context.newPage();
  const errors = [];
  const wrong = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await addStub(page, { scope: scene.scope, payloads: scene.payloads });
  const shoot = async (what) => {
    await page.mouse.move(width - 5, height - 5);
    await page.screenshot({ path: `${out}/rail-${width}-${colorScheme}-${what}.png`, animations: "disabled" });
  };
  /**
   * 重ねて出すドロワーを開くか閉じる途中を撮る（rail-<幅>-<明暗>-<open・close>.png）。アニメーションを 1/10 の速さにして act を呼び、半ばで撮る。
   * 途中でも、一覧が板（レールだけを並べる幅では .nvsheet、ほかはドロワー）の外に出ず、板の地が透けず、ドロワーと暗い幕がその場で消えていないかを確かめる。
   */
  const slide = async (what, act) => {
    const cdp = await context.newCDPSession(page);
    await cdp.send("Animation.enable");
    let v;
    try {
      await cdp.send("Animation.setPlaybackRate", { playbackRate: 0.1 });
      await act();
      await page.waitForTimeout(1100);
      v = await page.evaluate(() => {
        const drawer = document.getElementById("drawer");
        const sheet = document.documentElement.classList.contains("den-thin") ? drawer.querySelector(".nvsheet") : drawer;
        const list = document.getElementById("navRepos").getBoundingClientRect(), box = sheet.getBoundingClientRect();
        const scrim = getComputedStyle(document.getElementById("scrim"));
        return { out: list.right - box.right, left: box.left, bg: getComputedStyle(sheet).backgroundColor, shown: getComputedStyle(sheet).visibility, scrim: [scrim.visibility, Number(scrim.opacity)], through: scrim.pointerEvents };
      });
      await page.screenshot({ path: `${out}/rail-${width}-${colorScheme}-${what}.png` });
    } finally {
      await cdp.send("Animation.setPlaybackRate", { playbackRate: 1 });
      await cdp.detach();
    }
    await page.waitForTimeout(400);
    if (v.out > 0.5) wrong.push(`${what} の途中で一覧が板の外に出る: ${v.out}`);
    if (!/^rgb\(/.test(v.bg)) wrong.push(`${what} の途中で板の地が透ける: ${v.bg}`);
    if (v.shown !== "visible" || v.left >= -1 || v.left < -420) wrong.push(`${what} の途中でドロワーが滑っていない: ${v.shown} ${v.left}`);
    if (v.scrim[0] !== "visible" || !(v.scrim[1] > 0 && v.scrim[1] < 1)) wrong.push(`${what} の途中で暗い幕が薄れていない: ${v.scrim.join()}`);
    // 閉じて薄れていく幕は、押下を後ろの本文へ通す
    if (what === "close" && v.through !== "none") wrong.push(`閉じる途中の暗い幕が押下を受ける: ${v.through}`);
  };
  const check = async (label, fn) => {
    try {
      await fn();
    } catch (error) {
      wrong.push(`${label}: ${error.message.split("\n")[0]}`);
    }
  };
  const look = () => page.evaluate(() => {
    const box = (el) => el.getBoundingClientRect();
    const list = document.querySelector("#navRepos .dlist");
    const rows = [...document.querySelectorAll(".nvrow")];
    return {
      rows: rows.map((r) => r.dataset.navRepo),
      off: rows.filter((r) => r.classList.contains("off")).length,
      bells: rows.filter((r) => r.querySelector(".nvwait")).map((r) => r.dataset.navRepo),
      dots: rows.slice(0, 5).map((r) => r.querySelectorAll(".dot").length),
      seen: list ? rows.filter((r) => box(r).top >= box(list).top - 1 && box(r).bottom <= box(list).bottom + 1).length : 0,
      items: [...document.querySelectorAll(".nvsheet .nvitem .nvlb")].map((el) => el.textContent),
      cur: [...document.querySelectorAll(".nvsheet .nvrail [aria-current], .nvrow[aria-current]")].map((el) => el.dataset.navView ?? el.dataset.navRepo),
      errors: rows.filter((r) => r.querySelector(".dot.error")).map((r) => r.dataset.navRepo),
      red: [...document.querySelectorAll(".nvrow .dot.error")].every((el) => {
        const probe = document.body.appendChild(Object.assign(document.createElement("i"), { style: "background: var(--crit)" }));
        const same = getComputedStyle(el).backgroundColor === getComputedStyle(probe).backgroundColor;
        probe.remove();
        return same;
      }),
      badge: document.querySelector("#nav-inbox .ibadge")?.textContent ?? null,
      foot: [document.getElementById("navSupport"), document.getElementById("acctbtn")].map((el) => Math.round(box(el).top)),
      // レポートの上と下の隙間（担当の下端からと、サポートの上端まで）
      low: [box(document.getElementById("nav-report")).top - box(document.getElementById("nav-members")).bottom, box(document.getElementById("navSupport")).top - box(document.getElementById("nav-report")).bottom].map((d) => Math.round(d / document.documentElement.currentCSSZoom)),
      pin: document.getElementById("reposPin")?.getAttribute("aria-pressed") ?? null,
      head: document.querySelector(".nvh h2")?.textContent ?? null,
      height: rows.length ? Math.round(box(rows[0]).height / document.documentElement.currentCSSZoom) : 0,
      gap: rows.length ? Math.round((box(rows[0]).top - box(list).top) / document.documentElement.currentCSSZoom) : 0,
      build: !!document.querySelector("#dlist #dbuild"),
      // 一覧の下端から画面の下端まで
      foot8: list ? Math.round((document.documentElement.clientHeight * document.documentElement.currentCSSZoom - box(list).bottom) / document.documentElement.currentCSSZoom) : null,
      over: [document.documentElement, list].filter((el) => el && el.scrollWidth > el.clientWidth).map((el) => el.id || el.tagName),
      spill: rows.filter((r) => r.scrollWidth > r.clientWidth).map((r) => r.dataset.navRepo),
    };
  });

  await page.goto(`${origin}/r/den`, { waitUntil: "load" });
  await page.waitForSelector("#repoBody");
  await page.waitForSelector("#nav-inbox .ibadge", { state: "attached" });
  await page.evaluate(() => document.fonts.ready);

  await check("一覧", async () => {
    if (!docked) {
      const { badge, left, shown } = await page.evaluate(() => ({
        badge: document.querySelector("#drawerBtn .ibadge")?.textContent ?? null,
        left: document.getElementById("repoBody").getBoundingClientRect().left,
        shown: getComputedStyle(document.getElementById("navRepos")).visibility,
      }));
      if (badge !== (rail ? null : "3")) wrong.push(`見出しの ☰ のバッジが違う: ${badge}`);
      if (left !== (rail ? 80 : 0) || shown !== "hidden") wrong.push(`中身の左端か、閉じた一覧が違う: ${left} ${shown}`);
      await shoot("body");
      await slide("open", () => page.click(MENU));
      await page.waitForSelector(".drawer.open");
      await page.waitForTimeout(300);
    }
    const v = await look();
    if (v.errors.join() !== "den" || !v.red) wrong.push(`エラーの人格の丸が赤くない: ${v.errors.join()} ${v.red}`);
    if (v.items.join() !== "ホーム,通知,リポジトリ,イシュー,担当,レポート,サポート") wrong.push(`レールの項目が違う: ${v.items.join()}`);
    if (v.cur.join() !== "issues,den") wrong.push(`選んだ形が違う: ${v.cur.join()}`);
    if (v.badge !== "3") wrong.push(`通知のバッジが違う: ${v.badge}`);
    if (v.rows.join() !== scene.order.join()) wrong.push(`行の並びが違う: ${v.rows.join()}`);
    if (v.off !== 12) wrong.push(`薄い行の数が違う: ${v.off}`);
    if (v.bells.join() !== "den,polar,web") wrong.push(`返事待ちのベルが違う: ${v.bells.join()}`);
    if (v.dots.join() !== "4,2,2,1,10") wrong.push(`状態の丸の数が違う: ${v.dots.join()}`);
    if (v.foot[0] >= v.foot[1]) wrong.push(`サポートが設定の上にない: ${v.foot.join()}`);
    if (v.low[0] < 40 || v.low[1] < 0 || v.low[1] > 4) wrong.push(`レポートが上の組から離れてサポートのすぐ上にない: ${v.low.join()}`);
    if (v.head !== "den" || v.pin !== (docked ? "true" : null)) wrong.push(`一覧の見出しかピンが違う: ${v.head} ${v.pin}`);
    // 1 列の幅で重ねて出すときは、1 列のヘッダーとそろえて行を高くする。上の余白は、並べた一覧（カード）で 16 + 6、重ねた一覧（地のまま）で 4 + 6
    if (v.height !== (docked || rail ? 46 : 52) || v.gap !== (docked ? 22 : 10)) wrong.push(`行の高さか一覧の上の余白が違う: ${v.height} ${v.gap}`);
    if (!v.build) wrong.push("バージョンが一覧の最後にない");
    if (!docked && v.foot8 !== 8) wrong.push(`一覧の下に 8px あいていない: ${v.foot8}`);
    if (v.over.length || v.spill.length) wrong.push(`横にあふれる: ${[...v.over, ...v.spill].join()}`);
    if (docked && v.seen !== 19) wrong.push(`19 のリポジトリの行が全部は見えない: ${v.seen}`);
    await shoot("list");
    // レールを 2 か所に持つ幅でも、id は 1 つずつ。開いている間、並べたレールは押せない（板のレールが覆う）
    const twin = await page.evaluate(() => ({
      dup: ["drawerMenu", "nav-home", "navSupport", "acctbtn"].filter((id) => document.querySelectorAll(`#${id}`).length !== 1),
      dock: document.querySelector(".nvdock")?.inert ?? null,
      menu: !!document.getElementById("drawerMenu")?.closest(".nvsheet"),
    }));
    if (twin.dup.length || twin.dock !== (rail ? true : null) || !twin.menu) wrong.push(`開いた形のレールが違う: ${JSON.stringify(twin)}`);
    if (docked) return;
    // 一覧を送ってから、外を押して閉じる途中。閉じ終えたら、並べたレールだけの形（883）か、何も重ねていない形（444）に戻る
    await page.$eval("#dlist", (el) => { el.scrollTop = 120; });
    await slide("close", () => page.mouse.click(width - 20, height / 2));
    const after = await page.evaluate(() => ({
      cls: document.getElementById("drawer").className,
      rail: Math.round(document.querySelector("#drawer .nvrail").getBoundingClientRect().left),
      list: getComputedStyle(document.getElementById("navRepos")).visibility,
    }));
    if (after.cls !== "drawer" || after.list !== "hidden" || (rail && after.rail !== 0)) wrong.push(`閉じ終えた形が違う: ${JSON.stringify(after)}`);
    await page.click(MENU);
    await page.waitForSelector(".drawer.open");
    await page.waitForTimeout(300);
    const top = await page.$eval("#dlist", (el) => el.scrollTop);
    if (top !== 120) wrong.push(`閉じて開き直すと一覧のスクロールの位置が戻る: ${top}`);
    // 開く途中で閉じ直すと、端から始めず、今の位置から戻る
    await page.mouse.click(width - 20, height / 2);
    await page.waitForTimeout(400);
    const cdp = await context.newCDPSession(page);
    await cdp.send("Animation.enable");
    let mid, back;
    try {
      await cdp.send("Animation.setPlaybackRate", { playbackRate: 0.1 });
      const left = () => page.evaluate(() => {
        const drawer = document.getElementById("drawer");
        return (document.documentElement.classList.contains("den-thin") ? drawer.querySelector(".nvsheet") : drawer).getBoundingClientRect().left;
      });
      await page.click(MENU);
      await page.waitForTimeout(1100);
      mid = await left();
      await page.evaluate(() => document.getElementById("drawerMenu").click());
      await page.waitForTimeout(150);
      back = await left();
    } finally {
      await cdp.send("Animation.setPlaybackRate", { playbackRate: 1 });
      await cdp.detach();
    }
    if (!(back <= mid + 1 && back > mid - 60)) wrong.push(`開く途中で閉じ直すと跳ぶ: ${Math.round(mid)} → ${Math.round(back)}`);
    await page.waitForTimeout(400);
    await page.click(MENU);
    await page.waitForSelector(".drawer.open");
    await page.waitForTimeout(300);
  });

  await check("サポートのダイアログ", async () => {
    await page.click("#navSupport");
    await page.waitForSelector("#supportDlg");
    await page.waitForTimeout(300);
    await shoot("support");
    await page.click("#supportCancel");
    await page.waitForSelector("#supportDlg", { state: "detached" });
    const focused = await page.evaluate(() => document.activeElement?.id);
    if (focused !== "navSupport") wrong.push(`ダイアログを閉じても「サポート」にフォーカスが戻らない: ${focused}`);
  });

  if (docked) await check("設定のメニューと、固定を外した形", async () => {
    await page.click("#acctbtn");
    await page.waitForSelector("#acctmenu:not([hidden])");
    const hits = await page.evaluate(() => {
      const menu = document.getElementById("acctmenu");
      const r = menu.getBoundingClientRect();
      return [[r.left + 6, r.top + 6], [r.right - 6, r.top + 6], [r.right - 6, r.bottom - 6]].map(([x, y]) => menu.contains(document.elementFromPoint(x, y)));
    });
    if (hits.some((h) => !h)) wrong.push(`設定のメニューの上に重なるものがある: ${hits.join()}`);
    if (await page.$("#openNew")) wrong.push("新しい画面のメニューに「新しい画面」の行がある");
    await shoot("menu");
    await page.keyboard.press("Escape");
    await page.click("#drawerMenu");
    await page.waitForFunction(() => getComputedStyle(document.getElementById("navRepos")).visibility === "hidden");
    const w = await page.$eval("#drawer", (el) => el.getBoundingClientRect().width / document.documentElement.currentCSSZoom);
    if (Math.abs(w - 72) > 1) wrong.push(`固定を外した幅が 72px でない: ${w}`);
    await shoot("thin");
    await page.click("#drawerMenu");
    await page.waitForSelector(".drawer.open");
    await page.waitForTimeout(300);
    await shoot("over");
  });

  await check("通知", async () => {
    await page.click("#nav-inbox");
    await page.waitForSelector("#inbox .q");
    await page.waitForTimeout(300);
    if (await page.$(".drawer.open")) wrong.push("通知を押しても、重ねたレールと一覧が閉じない");
    await shoot("inbox");
  });

  await check("ホーム", async () => {
    await page.goto(`${origin}/`, { waitUntil: "load" });
    await page.waitForSelector(".nvitem", { state: "attached" });
    await page.waitForTimeout(500);
    const v = await look();
    if (v.cur.join() !== "home") wrong.push(`/ でホームを選んだ形でない: ${v.cur.join()}`);
    await shoot("home");
    await page.click(MENU);
    await page.waitForSelector(".drawer.open");
    await page.waitForTimeout(300);
    const rows = (await look()).rows.length;
    if (rows !== 19) wrong.push(`/ の ☰ にリポジトリの一覧が出ない: ${rows}`);
    if (!docked) return;
    // 並べられる幅のホームでも、固定を外していれば ☰ で一覧を重ねて出し、ピンで固定できる（#1292）
    await shoot("home-over");
    await page.click("#reposPin");
    await page.waitForFunction(() => !document.querySelector(".drawer.open"));
    await page.waitForTimeout(300);
    const fixed = await page.evaluate(() => ({
      pin: document.getElementById("reposPin").getAttribute("aria-pressed"),
      list: getComputedStyle(document.getElementById("navRepos")).visibility,
      width: Math.round(document.getElementById("drawer").getBoundingClientRect().width / document.documentElement.currentCSSZoom),
    }));
    if (fixed.pin !== "true" || fixed.list !== "visible" || fixed.width !== 340) wrong.push(`ホームでピンを押した形が違う: ${JSON.stringify(fixed)}`);
    await shoot("home-pin");
  });

  // 閉じたまま、レールを並べる幅から重ねる幅に狭めても（Fold を閉じた）、ドロワーは本文の上を滑って出ていかない
  if (rail) await check("並べる幅から重ねる幅へ", async () => {
    await page.goto(`${origin}/r/den`, { waitUntil: "load" });
    await page.waitForSelector("#repoBody");
    await page.waitForTimeout(300);
    await page.setViewportSize({ width: 444, height: 858 });
    await page.waitForTimeout(60);
    const shown = await page.$eval("#drawer", (el) => getComputedStyle(el).visibility);
    if (shown !== "hidden") wrong.push(`閉じたドロワーが、狭めた後も見えている: ${shown}`);
  });

  const fine = errors.length === 0 && wrong.length === 0;
  console.log(`${fine ? "ok  " : "FAIL"} rail-${width}-${colorScheme}${wrong.length ? ` ${wrong.join("; ")}` : ""}${errors.length ? ` エラー: ${errors.join("; ")}` : ""}`);
  await context.close();
  return fine;
}
