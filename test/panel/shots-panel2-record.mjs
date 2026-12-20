// コンソールの、押した記録の詳細（#1353。console/Record.tsx・Zoom.tsx）を撮って確かめる。jobs.mjs から呼ぶ。
// 場面は scenes.mjs の recordScene・recordLongScene。/r/shop を開いて操作して撮り、撮るたびに詳細の置き方（位置、影、本文と並ぶか）と、押した項目の印、色を付けた行を確かめる。
// 要素は、クラスの名前でなく id・data-testid・role・data-* で探す。画像は record-<幅>-<明暗>-<形>.png。
//   record（444・852・883・1440）: issues（イシューのログの記録 913 を押した形。883・1440 は右に重ね、444 は全面）。1440 は issues-pin（固定した形）も。
//     閉じると押した行の色が消え、アドレスから詳細が外れることを確かめる。戻る・進む・Esc での開け閉め、
//     戻るで閉じてから開き直すのを繰り返したとき（指で触れる幅では、戻った直後に押す）、詳細の中の番号で移ったとき（どの幅でも詳細を閉じ、戻ると開く前の表示）、
//     開いたまま移ってから ✕ で閉じたとき（移った表示に残る）、一覧と詳細を重ねて Esc を押したとき（一覧だけを閉じる）も確かめる
//   record-long（444）: long（9 行を超えるコマンドの記録 915。下の段の字がボタンに重ならない）と long-open（全文を開いた形）

/** 詳細の中の要素。 */
const SEL = "#zoomScroll > ol > li[data-sel]";
const BLK = "[data-zexp]";
const MORE = "[data-zexp] > button[aria-label=全文表示]";
const ASK = "[data-explain]";
const PICKED = "#view [data-picked]";

/** 詳細の置き方と印を測る。長さは CSS の px（大きな画面の倍率で割る）。 */
const measure = (page) => page.evaluate(({ sel, picked }) => {
  const el = document.getElementById("record"), scroll = document.getElementById("zoomScroll");
  if (!el || !scroll) return null;
  const box = (x) => x.getBoundingClientRect();
  const li = document.querySelector(sel);
  // 押した項目の左端に、橙の縦線（ペインの端から 5px、幅 4px、上下は項目の余白の内側）があって、地は塗らないか
  let bar = null;
  if (li) {
    const probe = document.createElement("i");
    probe.style.background = "var(--accent)";
    li.append(probe);
    const accent = getComputedStyle(probe).backgroundColor;
    probe.remove();
    const st = getComputedStyle(li), b = getComputedStyle(li, "::before");
    bar = st.backgroundColor === "rgba(0, 0, 0, 0)" && b.backgroundColor === accent && b.left === "5px" && b.width === "4px" && b.top === st.paddingTop && b.bottom === st.paddingBottom;
  }
  // 本文（詳細のほか）の右端。固定したら詳細の左端と並ぶ
  const rest = [...el.parentElement.children].filter((x) => x !== el && !x.matches("[data-banner]") && x.getBoundingClientRect().width > 0);
  const right = Math.max(...rest.map((x) => box(x).right));
  const time = li ? [...li.querySelectorAll("*")].filter((x) => !x.children.length && /^\d{1,2}:\d{2}$/.test(x.textContent.trim())) : [];
  return {
    right: Math.round(innerWidth - box(el).right),
    beside: Math.abs(right - box(el).left) <= 1,
    shadow: getComputedStyle(el).boxShadow !== "none",
    bar,
    time: time.length === 1 && li.firstElementChild.contains(time[0]),
    picked: [...document.querySelectorAll(picked)].filter((x) => !el.contains(x)).map((x) => x.closest("[data-record-seq]")?.dataset.recordSeq ?? "?").join(),
    tabs: !!document.querySelector("#statusbar [role=tab]"),
    over: [el, scroll, document.documentElement].some((x) => x.scrollWidth > x.clientWidth + 1),
  };
}, { sel: SEL, picked: PICKED });

/** 押した記録の、下の段の字の行と、枠・全文表示のボタン・「解説」の位置。長さは CSS の px。 */
const longLook = (page) => page.evaluate(({ sel, blk, more, ask }) => {
  const li = document.querySelector(sel), z = document.documentElement.currentCSSZoom ?? 1;
  const q = (s) => li.querySelector(s);
  const a = q(ask), p = a.parentElement.querySelector("p");
  const range = document.createRange();
  range.selectNodeContents(p);
  const text = [...range.getClientRects()].filter((r) => r.width > 0), m = q(more).getBoundingClientRect(), ab = a.getBoundingClientRect();
  const hit = (x, y) => x.left < y.right && y.left < x.right && x.top < y.bottom && y.top < x.bottom;
  return {
    lines: new Set(text.map((r) => Math.round(r.top))).size, button: m.height > 0, ask: Math.round(ab.height / z),
    hit: m.height > 0 && [...text, ab].some((r) => hit(r, m)), gap: Math.round((Math.min(...text.map((r) => r.top)) - q(blk).getBoundingClientRect().bottom) / z),
  };
}, { sel: SEL, blk: BLK, more: MORE, ask: ASK });

/** 詳細を撮る。違う点を出し、1 つでもあれば false を返す。 */
export async function panel2RecordShots({ browser, scene, origin, addStub, shot, size }) {
  const { width, height, colorScheme, options } = size;
  const wide = width === 1440, phone = width === 444;
  const wrong = [];
  const errors = [];
  const name = (what) => `record-${width}-${colorScheme}-${what}.png`;
  const base = `/r/${scene.scope}`;
  const context = await browser.newContext({ viewport: { width, height }, colorScheme, ...options });
  const page = await context.newPage();
  page.on("pageerror", (error) => errors.push(error.message));
  await addStub(page, { scope: scene.scope, payloads: scene.payloads });
  const got = {};
  const shoot = async (what, seq) => {
    await page.waitForFunction((sel) => document.querySelector(sel)?.dataset.seq, `${SEL}[data-seq="${seq}"]`, { timeout: 5000 }).catch(() => wrong.push(`${what}: 記録 ${seq} を詳細の中心（印）にしない`));
    await page.waitForTimeout(300);
    await page.mouse.move(width - 5, height - 5);
    await page.evaluate(() => document.fonts.ready);
    got[what] = await measure(page);
    await shot(page, name(what));
  };
  try {
    await page.goto(`${origin}${base}?view=issues&issue=55`, { waitUntil: "load" });
    const row = page.locator('#issueLogScroll [data-record-seq="913"]');
    await row.waitFor({ state: "attached" });
    await page.evaluate(() => document.fonts.ready);
    // 1 列では、下のタブでログの列に替えてから押す
    if (phone) {
      await page.click("#issueTab-log");
      await page.waitForTimeout(600);
    }
    await row.evaluate((el) => el.scrollIntoView({ block: "center", inline: "nearest" }));
    // 文の中の番号と名前はリンクなので、行頭の絵文字（アバター）の所を押す
    await row.click({ position: { x: 12, y: 12 } });
    await shoot("issues", 913);
    if (wide) {
      await page.click("#recordPin");
      await shoot("issues-pin", 913);
      await page.click("#recordPin");
      await page.waitForTimeout(200);
    }
    // ✕ で閉じると、押した行の色が消え、アドレスから詳細が外れる
    await page.click("#recordClose");
    await page.waitForTimeout(200);
    const left = await page.evaluate((sel) => ({ open: !!document.getElementById("record"), picked: document.querySelectorAll(sel).length, at: new URLSearchParams(location.search).has("at") }), PICKED);
    if (left.open || left.picked || left.at) wrong.push(`✕ で閉じないか、押した行の色かアドレスの詳細が残る: ${JSON.stringify(left)}`);
    // 重ねて開いた詳細は戻るで閉じる。進むで開き直す
    await row.click({ position: { x: 12, y: 12 } });
    await page.waitForSelector("#record");
    await page.goBack();
    await page.waitForFunction(() => !document.getElementById("record"), null, { timeout: 3000 }).catch(() => wrong.push("戻るで詳細を閉じない"));
    await page.goForward();
    await page.waitForSelector(`${SEL}[data-seq="913"]`, { timeout: 3000 }).catch(() => wrong.push("進むで詳細を開き直さない"));
    // Esc でも閉じる
    await page.keyboard.press("Escape");
    await page.waitForFunction(() => !document.getElementById("record"), null, { timeout: 3000 }).catch(() => wrong.push("Esc で詳細を閉じない"));
    // 戻る（history.back）で閉じた後も、行を押せばまた開く。何度繰り返しても、戻るは詳細を閉じるだけで、履歴がずれない（#1387）。
    // 指で触れる幅では、戻るの popstate が届いたら、閉じるのを待たずに行を指で押す（実機で、戻った直後に押した形）
    const len0 = await page.evaluate(() => history.length);
    // 押す所は毎回測り直す（詳細の開け閉めで列が動いても、行を押す）
    let box = null;
    const where = () => page.evaluate(([x, y]) => `${document.elementFromPoint(x, y)?.closest("[data-record-seq]")?.dataset.recordSeq ?? "行でない所"} ${location.search} ${JSON.stringify(history.state)}`, [box.x + 12, box.y + 12]);
    for (let i = 0; i < 3; i++) {
      await row.evaluate((el) => el.scrollIntoView({ block: "center", inline: "nearest" }));
      box = await row.boundingBox();
      if (options.hasTouch) await page.touchscreen.tap(box.x + 12, box.y + 12);
      else await row.click({ position: { x: 12, y: 12 } });
      const opened = await page.waitForSelector(`${SEL}[data-seq="913"]`, { timeout: 3000 }).then(() => true, () => false);
      if (!opened) {
        wrong.push(`戻るで閉じた後、行を押しても詳細を開き直さない（${i + 1} 回目）: ${await where()}`);
        break;
      }
      await page.evaluate(() => new Promise((r) => {
        addEventListener("popstate", () => r(), { once: true });
        history.back();
      }));
      if (options.hasTouch) continue;
      const st = await page.waitForFunction(() => !document.getElementById("record") && location.search, null, { timeout: 3000 }).then((h) => h.jsonValue(), () => null);
      if (!st || new URLSearchParams(st).get("issue") !== "55" || new URLSearchParams(st).has("at")) {
        wrong.push(`戻るで詳細を閉じないか、閉じた後の表示がずれる（${i + 1} 回目）: ${await where()}`);
        break;
      }
    }
    const shut = await page.waitForFunction(() => !document.getElementById("record") && new URLSearchParams(location.search).get("issue") === "55" && !location.search.includes("at="), null, { timeout: 3000 }).then(() => true, () => false);
    if (!shut) wrong.push(`戻るで詳細を閉じないか、閉じた後の表示がずれる: ${await where()}`);
    if ((await page.evaluate(() => history.length)) > len0 + 1) wrong.push(`戻るで閉じて開き直すたびに、履歴が増える: ${len0} → ${await page.evaluate(() => history.length)}`);
    // 詳細の中の PR の番号で移ると、どの幅でも詳細を閉じて移った先を見せる。戻ると詳細を開く前の表示（issue 55）に着き、進むと移った先に戻る。
    // 何度繰り返しても同じ所に着く（#1387）。2 回目は、戻っている途中にもう一度押す（移るのは 1 回だけ）
    for (let i = 0; i < 2; i++) {
      await row.click({ position: { x: 12, y: 12 } });
      const link = page.locator("#record a", { hasText: "#98" }).first();
      if (i === 0) await link.click();
      else await link.evaluate((a) => (a.click(), a.click()));
      const at = (issue) => page.waitForFunction((n) => {
        const q = new URLSearchParams(location.search);
        return q.get("issue") === n && !q.has("at") && !history.state?.record && !document.getElementById("record");
      }, issue, { timeout: 3000 }).then(() => true, () => false);
      const where = () => page.evaluate(() => `${location.search} ${JSON.stringify(history.state)} 詳細${document.getElementById("record") ? "あり" : "なし"}`);
      if (!(await at("98"))) {
        wrong.push(`詳細の中の番号で移っても、詳細を閉じないか移らない（${i + 1} 回目）: ${await where()}`);
        break;
      }
      await page.goBack();
      if (!(await at("55"))) {
        wrong.push(`番号で移った後に戻ると、詳細を開く前の表示に着かない（${i + 1} 回目）: ${await where()}`);
        break;
      }
      if (phone && !(await page.evaluate(() => history.state?.pane === "log"))) wrong.push(`1 列で番号で移った後に戻ると、ログの列に着かない: ${await where()}`);
      await page.goForward();
      if (!(await at("98"))) {
        wrong.push(`番号で移って戻った後、進むと移った先に着かない（${i + 1} 回目）: ${await where()}`);
        break;
      }
      // 続く確かめのために、どの周の後も issue 55（ログの行 913 のある表示）に戻す
      await page.goBack();
      if (!(await at("55"))) {
        wrong.push(`番号で移った先から戻ると、詳細を開く前の表示に着かない（${i + 1} 回目）: ${await where()}`);
        break;
      }
    }
    if (!phone) {
      // Esc は、重ねた一覧を開いていれば一覧だけを閉じる（詳細は開いたまま）。1440 は一覧を並べるので重ねない
      await row.click({ position: { x: 12, y: 12 } });
      await page.waitForSelector("#record");
      await page.click("button[aria-controls=drawer], button[aria-controls=navRepos]", { timeout: 3000 }).catch(() => {});
      const drawn = await page.waitForFunction(() => history.state?.layer === "drawer", null, { timeout: 3000 }).then(() => true, () => false);
      if (drawn) {
        await page.keyboard.press("Escape");
        await page.waitForTimeout(400);
        const st = await page.evaluate(() => ({ layer: history.state?.layer ?? null, record: !!document.getElementById("record") }));
        if (st.layer || !st.record) wrong.push(`一覧と詳細を開いて Esc を押すと、両方を閉じるか一覧を閉じない: ${JSON.stringify(st)}`);
        // 詳細の上に一覧を重ねたまま、詳細の中の番号で移っても、詳細を閉じて移り、戻ると詳細を開く前の表示に着く
        await page.click("button[aria-controls=drawer], button[aria-controls=navRepos]");
        await page.waitForFunction(() => history.state?.layer === "drawer", null, { timeout: 3000 }).catch(() => {});
        await page.locator("#record a", { hasText: "#98" }).first().evaluate((a) => a.click());
        const over = await page.waitForFunction(() => new URLSearchParams(location.search).get("issue") === "98" && !location.search.includes("at=") && !document.getElementById("record") && !history.state?.layer, null, { timeout: 3000 }).then(() => true, () => false);
        await page.goBack();
        const under = over && await page.waitForFunction(() => new URLSearchParams(location.search).get("issue") === "55" && !location.search.includes("at=") && !document.getElementById("record") && !history.state?.layer && !history.state?.record, null, { timeout: 3000 }).then(() => true, () => false);
        if (!over || !under) wrong.push(`一覧を重ねたまま詳細の中の番号で移ると、詳細を閉じないか、戻ると詳細か一覧を開き直す: ${await page.evaluate(() => location.search + " " + JSON.stringify(history.state))}`);
      } else if (width < 1440) wrong.push(`☰ で一覧を重ねて開かない: ${await page.evaluate(() => JSON.stringify(history.state))}`);
      // 開いたままレールで軸を移ってから ✕ で閉じると、移った表示のまま詳細を外し、記録の印を残さない
      await page.goto(`${origin}${base}?view=issues&issue=55`, { waitUntil: "load" });
      await row.waitFor({ state: "attached" });
      await row.evaluate((el) => el.scrollIntoView({ block: "center", inline: "nearest" }));
      await row.click({ position: { x: 12, y: 12 } });
      await page.waitForSelector("#record");
      await page.click("#nav-members");
      const kept = await page.waitForFunction(() => new URLSearchParams(location.search).get("view") === "members" && document.getElementById("record") && history.state?.record === 2, null, { timeout: 3000 }).then(() => true, () => false);
      if (!kept) wrong.push(`開いたまま軸を移ると、詳細を引き継がない: ${await page.evaluate(() => location.search + " " + JSON.stringify(history.state))}`);
      await page.click("#recordClose");
      const left = await page.waitForFunction(() => {
        const q = new URLSearchParams(location.search);
        return !document.getElementById("record") && q.get("view") === "members" && !q.has("at") && !history.state?.record;
      }, null, { timeout: 3000 }).then(() => true, () => false);
      if (!left) wrong.push(`引き継いだ詳細を ✕ で閉じると、移った表示に残らないか、記録の印が残る: ${await page.evaluate(() => location.search + " " + JSON.stringify(history.state))}`);
    }
    if (wide) {
      // 固定して開いた詳細（積まない）を、1 列に狭めて全面にしたら、戻るで詳細を閉じる（前の画面へ行かない）
      await page.goto(`${origin}${base}?view=issues&issue=55`, { waitUntil: "load" });
      await row.waitFor({ state: "attached" });
      await row.evaluate((el) => el.scrollIntoView({ block: "center", inline: "nearest" }));
      // 固定して開いた詳細（積まない）でも、中の番号で移ると詳細を閉じ、戻ると詳細のない元の表示に着く。先に固定して閉じてから開き、積んでいないことを確かめる
      await row.click({ position: { x: 12, y: 12 } });
      await page.click("#recordPin");
      await page.click("#recordClose");
      await page.waitForFunction(() => !document.getElementById("record"), null, { timeout: 3000 }).catch(() => wrong.push("固定した詳細を ✕ で閉じない"));
      await row.click({ position: { x: 12, y: 12 } });
      await page.waitForSelector('#record[data-shape="pin"]', { timeout: 3000 }).catch(() => wrong.push("固定の値があっても、固定して開かない"));
      if (await page.evaluate(() => !!history.state?.record)) wrong.push(`固定して開いた詳細を積む: ${await page.evaluate(() => JSON.stringify(history.state))}`);
      await page.locator("#record a", { hasText: "#98" }).first().click();
      const pinMoved = await page.waitForFunction(() => new URLSearchParams(location.search).get("issue") === "98" && !location.search.includes("at=") && !document.getElementById("record"), null, { timeout: 3000 }).then(() => true, () => false);
      await page.goBack();
      const pinBack = await page.waitForFunction(() => new URLSearchParams(location.search).get("issue") === "55" && !location.search.includes("at=") && !document.getElementById("record"), null, { timeout: 3000 }).then(() => true, () => false);
      if (!pinMoved || !pinBack) wrong.push(`固定した詳細の中の番号で移ると、詳細を閉じないか、戻ると詳細を開き直す: ${await page.evaluate(() => location.search)}`);
      await row.click({ position: { x: 12, y: 12 } });
      await page.waitForSelector('#record[data-shape="pin"]', { timeout: 3000 }).catch(() => wrong.push("固定の値があっても、固定して開かない（狭める前）"));
      await page.setViewportSize({ width: 444, height });
      await page.waitForSelector('#record[data-shape="full"]', { timeout: 3000 }).catch(() => wrong.push("1 列に狭めても、固定した詳細を全面にしない"));
      await page.goBack();
      const back = await page.waitForFunction(() => !document.getElementById("record") && new URLSearchParams(location.search).get("issue") === "55", null, { timeout: 3000 }).then(() => true, () => false);
      if (!back) wrong.push(`固定して開いた詳細を全面にした後、戻るで詳細を閉じない: ${await page.evaluate(() => location.href)}`);
      await page.evaluate(() => localStorage.removeItem("den-record-pinned"));
    }
  } catch (error) {
    wrong.push(error.message.split("\n").slice(0, 3).join(" "));
  }
  await context.close();
  for (const [what, v] of Object.entries(got)) {
    // 1 列は全面で下のタブを出さず、ほかは右端に重ねる。固定したら本文と並び、影を付けない
    const pin = what.endsWith("-pin");
    if (!v || v.right !== 0 || v.bar !== true || v.time !== true || v.over || v.tabs !== false && phone || v.beside !== pin || v.shadow !== (!pin && !phone) || v.picked !== "913") wrong.push(`${what}: 置き方か印が違う: ${JSON.stringify(v)}`);
  }
  const fine = errors.length === 0 && wrong.length === 0;
  console.log(`${fine ? "ok  " : "FAIL"} record-${width}-${colorScheme}${wrong.length ? ` ${wrong.join("; ")}` : ""}${errors.length ? ` エラー: ${errors.join("; ")}` : ""}`);
  return fine;
}

/** 長いコマンドの記録（915）を撮る。下の段の字が全文表示のボタンに重ならず、全文を開くとボタンが消えて、字が枠に寄りすぎない。 */
export async function panel2RecordLongShots({ browser, scene, origin, addStub, shot, size }) {
  const { width, height, colorScheme, options } = size;
  const wrong = [];
  const errors = [];
  const name = (what) => `record-long-${width}-${colorScheme}-${what}.png`;
  const context = await browser.newContext({ viewport: { width, height }, colorScheme, ...options });
  const page = await context.newPage();
  page.on("pageerror", (error) => errors.push(error.message));
  await addStub(page, { scope: scene.scope, payloads: scene.payloads });
  let cut, open;
  try {
    await page.goto(`${origin}/r/${scene.scope}?view=issues&at=915&of=${encodeURIComponent("shop--調査担当")}`, { waitUntil: "load" });
    await page.waitForSelector(`${SEL}[data-seq="915"] ${ASK}`);
    await page.evaluate(() => document.fonts.ready);
    await page.waitForTimeout(300);
    cut = await longLook(page);
    await shot(page, name("long"));
    await page.click(`${SEL} ${MORE}`);
    await page.waitForTimeout(200);
    open = await longLook(page);
    await shot(page, name("long-open"));
  } catch (error) {
    wrong.push(error.message.split("\n").slice(0, 3).join(" "));
  }
  await context.close();
  if (cut && (cut.lines < 3 || !cut.button || cut.hit || cut.ask !== 44)) wrong.push(`下の段の字がボタンに重なるか、場面が違う: ${JSON.stringify(cut)}`);
  if (open && (open.button || open.gap < 8)) wrong.push(`全文を開いたとき、下の段の字が枠に寄りすぎる: ${JSON.stringify(open)}`);
  const fine = errors.length === 0 && wrong.length === 0;
  console.log(`${fine ? "ok  " : "FAIL"} record-long-${width}-${colorScheme}${wrong.length ? ` ${wrong.join("; ")}` : ""}${errors.length ? ` エラー: ${errors.join("; ")}` : ""}`);
  return fine;
}
