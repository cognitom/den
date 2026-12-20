// 止めている issue を待つ issue の「#53 待ち」のバッジ（#1397）を撮って確かめる。jobs.mjs から呼ぶ。
// 場面は scenes.mjs の waitingScene（repoIssueScene に、止めている issue を足したもの）。
//   #53（キュー・対応中）は open な #41 が止めていて「#41 待ち」、#91（イシュー）は #90 と #92 が止めていて「#90 #92 待ち」、#74（要検討）は #53 が止めていて「#53 待ち」。
//   #55（キュー・対応中）を止めていた #41・#42 はどちらも閉じたので、バッジを出さない。
// 一覧の行では、対応中・PR のバッジの後、時刻の前に置く。イシューの詳細とホームの issue の列のカードでは、オーナーの行の右に置く。
// 要素は、クラスの名前でなく id・data-testid・role で探す。
// 画像は waiting-<幅>-<明暗>-<形>.png。list（一覧。列を並べる幅では #53 の詳細も）・detail（444 で #91 の詳細）・home（ホームの #53 の列）

/** 一覧の行ごとの「待ち」のバッジの字と、その行のバッジの並び（対応中・PR・待ち・時刻の順か）。 */
const measure = (page) => page.evaluate(() => {
  const rows = {};
  for (const li of document.querySelectorAll("#repoIssues li")) {
    const n = /#\d+/.exec(li.querySelector("button, [data-static]")?.textContent ?? "")?.[0];
    if (!n) continue;
    const badge = [...li.querySelectorAll("span[title$='が閉じるのを待っています']")][0];
    rows[n] = badge ? badge.textContent.trim() : null;
  }
  const owners = [...document.querySelectorAll("[data-testid=owner]")].filter((el) => el.checkVisibility()).map((el) => el.textContent.replace(/\s+/g, " ").trim());
  return { rows, owners };
});

/** 待ちのバッジの場面を撮る。違う点を出し、1 つでもあれば false を返す。 */
export async function panel2WaitingShots({ browser, scene, origin, addStub, shot, size }) {
  const { width, height, colorScheme, options } = size;
  const one = width === 444;
  const wrong = [];
  const errors = [];
  const name = (what) => `waiting-${width}-${colorScheme}-${what}.png`;
  const base = `/r/${scene.scope}`;
  const context = await browser.newContext({ viewport: { width, height }, colorScheme, ...options });
  const page = await context.newPage();
  page.on("pageerror", (error) => errors.push(error.message));
  await addStub(page, { scope: scene.scope, payloads: scene.payloads });
  const shoot = async (what) => {
    await page.mouse.move(width - 5, 5);
    await page.evaluate(() => document.fonts.ready);
    await page.waitForTimeout(250);
    await shot(page, name(what));
    return measure(page);
  };
  const ownerHas = (got, text) => got.owners.some((o) => o.endsWith(text));
  try {
    await page.goto(`${origin}${base}?view=issues${one ? "" : "&issue=53"}`, { waitUntil: "load" });
    await page.waitForFunction(() => document.getElementById("repoIssues")?.textContent.includes("待ち"));
    if (!one) await page.waitForFunction(() => document.querySelector("[data-testid=issue-col] [data-testid=owner]"));
    const list = await shoot("list");
    for (const [n, want] of Object.entries(scene.waiting)) if (list.rows[n] !== want) wrong.push(`一覧の ${n} の待ちのバッジが違う: ${list.rows[n]}（${want}）`);
    // 並び: 対応中、PR、待ち、時刻
    const order = await page.evaluate(() => {
      const li = [...document.querySelectorAll("#repoIssues li")].find((el) => /#53(?!\d)/.test(el.querySelector("button")?.textContent ?? ""));
      const badge = li?.querySelector("span[title$='が閉じるのを待っています']");
      const meta = badge?.parentElement;
      if (!meta) return null;
      const kind = (el) => {
        const t = el.textContent.trim();
        if (el === badge) return "待ち";
        if (el.getAttribute("aria-label") === "マージ権") return "鍵";
        if (t.includes("対応中")) return "対応中";
        if (/^#\d+$/.test(t)) return "PR";
        if (/^(今|\d+(分|時間|日))$/.test(t)) return "時刻";
        return "?";
      };
      return [...meta.children].map(kind).join(",");
    });
    if (order !== "鍵,対応中,PR,待ち,時刻") wrong.push(`#53 の行のバッジの並びが違う: ${order}`);
    if (!one && !ownerHas(list, "#41 待ち")) wrong.push(`#53 の詳細のオーナーの行に「#41 待ち」がない: ${list.owners.join(" / ")}`);
    if (one) {
      // 1 列: #91 の詳細（止めている issue が 2 つ）
      await page.goto(`${origin}${base}?view=issues&issue=91`, { waitUntil: "load" });
      await page.waitForFunction(() => document.querySelector("[data-testid=issue-col] [data-testid=owner]") || document.querySelector("[data-testid=issue-col]")?.textContent.includes("#91"));
      const detail = await shoot("detail");
      // #91 はオーナーがいないので、オーナーの行を出さない（バッジは一覧の行だけ）
      if (detail.owners.some((o) => o.includes("待ち"))) wrong.push(`オーナーのいない #91 の詳細に、オーナーの行の待ちのバッジがある: ${detail.owners.join(" / ")}`);
    }
    // 止めていた issue がすべて閉じた #55 の詳細には出さない
    await page.goto(`${origin}${base}?view=issues&issue=55`, { waitUntil: "load" });
    await page.waitForFunction(() => document.querySelector("[data-testid=issue-col] [data-testid=owner]"));
    const closed = await measure(page);
    if (closed.owners.some((o) => o.includes("待ち"))) wrong.push(`止めていた issue が閉じた #55 に待ちのバッジがある: ${closed.owners.join(" / ")}`);
    // ホームの #53 の列のカード
    await page.goto(`${origin}/`, { waitUntil: "load" });
    await page.waitForSelector("[data-testid=home-prs]");
    if (one) {
      await page.getByRole("tab", { name: /#53/ }).first().click();
      await page.waitForTimeout(900);
    }
    const home = await shoot("home");
    if (!ownerHas(home, "#41 待ち")) wrong.push(`ホームの #53 のカードのオーナーの行に「#41 待ち」がない: ${home.owners.join(" / ")}`);
    if (!one && home.owners.filter((o) => o.includes("待ち")).length !== 2) wrong.push(`ホームで待ちのバッジを出すカードが #53 と #54 でない: ${home.owners.join(" / ")}`);
    if (one) {
      // ほかのリポジトリの番号が並ぶ #54。バッジはカードの外にはみ出さず、字を「…」で切る
      await page.getByRole("tab", { name: /#54/ }).first().click();
      await page.waitForTimeout(900);
      await shoot("home-long");
      const out = await page.evaluate(() => {
        const row = [...document.querySelectorAll("[data-testid=owner]")].find((el) => el.checkVisibility() && el.textContent.includes("warehouse"));
        const badge = row?.lastElementChild;
        if (!row || !badge) return "見つからない";
        const r = badge.getBoundingClientRect(), box = row.getBoundingClientRect();
        return r.right > box.right + 0.5 ? `はみ出す（${Math.round(r.right)} > ${Math.round(box.right)}）` : null;
      });
      if (out) wrong.push(`#54 のカードの待ちのバッジ: ${out}`);
    }
  } catch (error) {
    wrong.push(error.message.split("\n").slice(0, 3).join(" "));
  }
  await context.close();
  const fine = errors.length === 0 && wrong.length === 0;
  console.log(`${fine ? "ok  " : "FAIL"} waiting-${width}-${colorScheme}${wrong.length ? ` ${wrong.join("; ")}` : ""}${errors.length ? ` エラー: ${errors.join("; ")}` : ""}`);
  return fine;
}
