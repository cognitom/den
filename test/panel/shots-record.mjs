// リポジトリの画面（/r/<短縮名>）の、押した記録の詳細（#1163。panel/view-record.js）を撮って確かめる。shots.mjs から呼ぶ。
// 場面は scenes.mjs の recordScene。大きさと明暗は shots-rail.mjs の RAIL_SIZES。画像は record-<幅>-<明暗>-<場面>.png。
//   issues・members: イシューのログとメンバーの列で記録を押した形（883px・1440px は重ね、444px は全面）
//   1440px だけ: issues-pin・members-pin（固定した形）・wco（固定したまま、右上にウィンドウの操作ボタンがある形）。ライトだけ submenu（固定したまま、すぐ左の列で人格のサブメニューを開いた形）
import { lineLook } from "./shots-members.mjs";

/** ページの中で、詳細の置き方を測る。長さは CSS の px。 */
export const recordLook = () => {
  /** 押した記録の左端に、橙の縦線（ペインの端から 5px、幅 4px、上下は項目の余白の内側）があって地は塗らないか（bar）と、中身の枠が見出しの左端（左右 16px）にそろうか（frame）、時刻が見出しの行にあるか（time）。 */
  const selLook = (li, box, z) => {
    const list = li?.closest("#zoomScroll"), blk = li?.querySelector(".zblk"), head = li?.querySelector(".zhd"), time = li?.querySelectorAll(".ztime") ?? [];
    if (!li) return {};
    const r = box(li), probe = document.createElement("i");
    probe.style.background = "var(--accent)";
    li.append(probe);
    const accent = getComputedStyle(probe).backgroundColor;
    probe.remove();
    const s = getComputedStyle(li), b = getComputedStyle(li, "::before");
    return {
      bar: s.backgroundColor === "rgba(0, 0, 0, 0)" && b.backgroundColor === accent && b.left === "5px" && b.width === "4px" && b.top === s.paddingTop && b.bottom === s.paddingBottom
        && Math.abs(r.left - box(list).left) <= 1 && Math.abs(r.width / z - list.clientWidth) <= 1,
      frame: !blk || [box(blk).left - r.left, r.right - box(blk).right].every((x) => Math.abs(x / z - 16) <= 1),
      time: time.length === 1 && head.contains(time[0]),
    };
  };
  const el = document.getElementById("record");
  if (!el) return null;
  const z = document.documentElement.currentCSSZoom ?? 1;
  const box = (x) => x.getBoundingClientRect();
  const body = document.getElementById("repoBody");
  const picked = [...document.querySelectorAll("#repoBody .picked")];
  return {
    head: [...el.querySelector(".rchead").children].map((x) => x.getAttribute("aria-label") ?? x.textContent),
    pinned: el.querySelector("[data-record-pin]")?.getAttribute("aria-pressed") ?? null,
    width: Math.round(box(el).width / z), right: Math.round(innerWidth - box(el).right), left: Math.round(box(el).left),
    // 中身の右端が詳細の左端で止まっているか（固定）、下に潜っているか（重ねる）
    beside: Math.abs(box(body).right - box(el).left) <= 1,
    shadow: getComputedStyle(el).boxShadow !== "none",
    sel: Number(el.querySelector(".zi.sel")?.dataset.seq ?? NaN),
    picked: picked.map((x) => Number(x.dataset.zoom ?? x.dataset.msg ?? x.closest("[data-record]").dataset.recordSeq)),
    // 押した行が、詳細に隠れずに見えているか
    seen: picked.some((x) => { const r = box(x); return r.width > 0 && document.elementFromPoint(r.left + 4, r.top + r.height / 2)?.closest("#repoBody") === body; }),
    ...selLook(el.querySelector(".zi.sel"), box, z),
    over: [el, el.querySelector("#zoomScroll"), document.documentElement].some((x) => x.scrollWidth > x.clientWidth + 1),
  };
};

/**
 * 長いコマンドで、下の段の字が 3 行以上に折り返す記録（scenes.mjs の recordLongScene）を撮り、全文表示のボタンに字が重ならないことを確かめる（#1216-a）。
 * 画像は record-long-<幅>-<明暗>.png。
 */
export async function recordLongShot({ browser, scene, origin, addStub, out, size }) {
  const { width, height, colorScheme, options } = size;
  const context = await browser.newContext({ viewport: { width, height }, colorScheme, ...options });
  const page = await context.newPage();
  const wrong = [];
  page.on("pageerror", (error) => wrong.push(`エラー: ${error.message}`));
  await addStub(page, { scope: scene.scope, payloads: scene.payloads });
  /** 押した記録の、下の段の字の行と、枠・全文表示のボタン・「解説」の位置。長さは CSS の px。 */
  const look = () => page.evaluate(() => {
    const li = document.querySelector("#record .zi.sel"), z = document.documentElement.currentCSSZoom ?? 1;
    const box = (sel) => li.querySelector(sel).getBoundingClientRect();
    const range = document.createRange();
    range.selectNodeContents(li.querySelector(".zask > p"));
    const text = [...range.getClientRects()].filter((r) => r.width > 0), more = box(".zmore"), ask = box(".zexplain");
    const hit = (a, b) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
    return {
      lines: new Set(text.map((r) => Math.round(r.top))).size, button: more.height > 0, ask: Math.round(ask.height / z),
      hit: more.height > 0 && [...text, ask].some((r) => hit(r, more)), gap: Math.round((Math.min(...text.map((r) => r.top)) - box(".zblk").bottom) / z),
    };
  });
  try {
    await page.goto(`${origin}/r/${scene.scope}?view=members&at=915&of=${encodeURIComponent("shop--調査担当")}`, { waitUntil: "load" });
    await page.waitForSelector('#record .zi.sel[data-seq="915"] .zexplain');
    await page.evaluate(() => document.fonts.ready);
    await page.waitForTimeout(300);
    const cut = await look();
    if (cut.lines < 3 || !cut.button || cut.hit || cut.ask !== 44) wrong.push(`下の段の字がボタンに重なるか、場面が違う: ${JSON.stringify(cut)}`);
    await page.screenshot({ path: `${out}/record-long-${width}-${colorScheme}.png`, animations: "disabled" });
    // 全文を開くとボタンが消える。短いコマンドと同じく、字は枠のすぐ下まで寄らない
    await page.click("#record .zi.sel .zmore");
    await page.waitForTimeout(200);
    const open = await look();
    if (open.button || open.gap < 8) wrong.push(`全文を開いたとき、下の段の字が枠に寄りすぎる: ${JSON.stringify(open)}`);
  } catch (error) {
    wrong.push(`途中で止まった: ${error.message.split("\n")[0]}`);
  }
  console.log(`${wrong.length ? "FAIL" : "ok  "} record-long-${width}-${colorScheme}${wrong.length ? ` ${wrong.join("; ")}` : ""}`);
  await context.close();
  return wrong.length === 0;
}

/** 詳細を撮って確かめる。違う点を出し、1 つでもあれば false を返す。 */
export async function recordShots({ browser, scene, origin, addStub, out, size }) {
  const { width, height, colorScheme, options } = size;
  const context = await browser.newContext({ viewport: { width, height }, colorScheme, ...options });
  const page = await context.newPage();
  const errors = [];
  const wrong = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await addStub(page, { scope: scene.scope, payloads: scene.payloads });
  const shoot = async (what) => {
    await page.mouse.move(width - 5, height - 5);
    await page.screenshot({ path: `${out}/record-${width}-${colorScheme}-${what}.png`, animations: "disabled" });
  };
  const wide = width === 1440, phone = width === 444;
  /** 開いた詳細を確かめる。pin は固定しているか。 */
  const check = async (what, seq, name, pin = false) => {
    await page.waitForFunction((seq) => document.querySelector("#record .zi.sel")?.dataset.seq === String(seq), seq);
    await page.waitForTimeout(300);
    const v = await page.evaluate(recordLook);
    const want = {
      head: ["閉じる", name, ...(wide ? ["固定する"] : [])], pinned: wide ? String(pin) : null,
      width: phone ? width : 455, right: 0, beside: pin, shadow: !pin && !phone, sel: seq, picked: [seq], bar: true, frame: true, time: true, over: false, ...(phone ? { left: 0 } : pin ? { seen: true } : {}),
    };
    for (const [k, w] of Object.entries(want)) if (JSON.stringify(v?.[k]) !== JSON.stringify(w)) wrong.push(`${what}: ${k} が ${JSON.stringify(v?.[k])}（${JSON.stringify(w)} のはず）`);
  };
  const aligned = async (what) => {
    const l = await page.evaluate(lineLook);
    if (!l.same || !l.n || !(l.gap <= 1)) wrong.push(`${what}: 点線がそろわない: ${JSON.stringify(l)}`);
  };

  try {
    await page.goto(`${origin}/r/${scene.scope}?view=issues&issue=55`, { waitUntil: "load" });
    const row = page.locator('[data-record-seq="913"]');
    await row.waitFor({ state: "attached" });
    await page.evaluate(() => document.fonts.ready);
    await row.evaluate((el) => el.scrollIntoView({ block: "center", inline: "nearest" }));
    // 文の中の番号と名前はリンクなので、種類のバッジを押す
    await row.locator(".tg").click();
    await check("イシューのログ", 913, "🛒 shop/調査担当");
    await shoot("issues");
    if (wide) {
      await page.click("#recordPin");
      await check("イシューのログで固定", 913, "🛒 shop/調査担当", true);
      await shoot("issues-pin");
      await page.click("#nav-members");
      await page.waitForSelector("#mcols .ev");
      await check("固定したままメンバーへ", 913, "🛒 shop/調査担当", true);
      await aligned("固定したままメンバーへ");
    }
    await page.goto(`${origin}/r/${scene.scope}?view=members`, { waitUntil: "load" });
    const command = page.locator('[data-col="shop--調査担当"] [data-zoom="909"]');
    await command.waitFor();
    await page.waitForTimeout(500);
    await command.evaluate((el) => el.click());
    await check("メンバーの列", 909, "🛒 shop/調査担当", wide);
    // 1 人ずつ出す幅では、点線をそろえない（members-one.js）
    if (!phone) await aligned("メンバーの列");
    if (wide) {
      await shoot("members-pin");
      if (colorScheme === "light") {
        // 固定した詳細のすぐ左の列で、人格のサブメニューを開いた形
        await page.click('[data-col="shop--調査担当"] [data-persona-toggle]');
        await page.click("#pact-model");
        await page.waitForSelector("#modelMenu:not([hidden])");
        await shoot("submenu");
        await page.keyboard.press("Escape");
        await page.keyboard.press("Escape");
      }
      // Windows のアプリの、右上の操作ボタン（幅 138px、高さ 33px。shots-members.mjs と同じ）
      const style = await page.addStyleTag({ content: `:root { --tb-x: 0px; --tb-w: ${width - 138}px; }` });
      await page.waitForTimeout(200);
      const tops = await page.evaluate(() => [document.querySelector(".rchead"), document.querySelector(".mhead")].map((el) => Math.round(el.getBoundingClientRect().top)));
      if (tops.join() !== "0,0") wrong.push(`操作ボタンがあるとき、詳細と列の見出しの上が空いている: ${tops.join()}`);
      const head = await page.evaluate(() => document.querySelector(".rchead").lastElementChild.getBoundingClientRect().right);
      if (head > width - 138) wrong.push(`見出しが操作ボタンに重なる: ${head}`);
      await shoot("wco");
      await style.evaluate((el) => el.remove());
      await page.click("#recordPin");
      await check("固定を外す", 909, "🛒 shop/調査担当");
      await aligned("固定を外す");
    }
    await shoot("members");
    await page.click("#recordClose");
    await page.waitForTimeout(200);
    if (await page.evaluate(() => !!document.querySelector("#record, #repoBody .picked"))) wrong.push("✕ で閉じないか、押した行の色が残る");
  } catch (error) {
    wrong.push(`途中で止まった: ${error.message.split("\n")[0]}`);
  }

  const fine = errors.length === 0 && wrong.length === 0;
  console.log(`${fine ? "ok  " : "FAIL"} record-${width}-${colorScheme}${wrong.length ? ` ${wrong.join("; ")}` : ""}${errors.length ? ` エラー: ${errors.join("; ")}` : ""}`);
  await context.close();
  return fine;
}
