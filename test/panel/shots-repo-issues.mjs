// リポジトリの画面（/r/<短縮名>）のイシューの一覧の列（#1153。panel/view-work.js の issueList）を撮って確かめる。shots.mjs から呼ぶ。
// 場面は scenes.mjs の repoIssuesScene。画像は repo-issues-<幅>-<明暗>-<場面>.png。大きさと明暗はレールと同じ（shots-rail.mjs の RAIL_SIZES）。
//   list: 開いた形（#55 を選んでいる。1 列の 444px では選ぶと一覧が隠れるので、選んでいない）・merge: ヘッダーの鍵でマージ権を設定している形（#1252）・end: 一番下までスクロールした形・done: 「完了」に切り替えた形（#1154。panel/done.js）
//   ext: 「外から」のシートを開いた形（#1155）・short: 一覧が短く、「外から」の行を列の一番下に置いた形
//   accept: シートの #301 を選び、イシューの列のヘッダーに「受け入れる」を出した形・accepted: 受け入れて「イシュー」へ移った形（444px では、accept は一覧に重ねた画面。#1158）

/** 列を撮って確かめる。違う点を出し、1 つでもあれば false を返す。 */
export async function repoIssuesShots({ browser, scene, origin, addStub, out, size }) {
  const { width, height, colorScheme, options } = size;
  const context = await browser.newContext({ viewport: { width, height }, colorScheme, ...options });
  const page = await context.newPage();
  const errors = [];
  const wrong = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await addStub(page, { scope: scene.scope, payloads: scene.payloads });
  const shoot = async (what) => {
    // 行に重ねない（地の色が変わる）
    await page.mouse.move(width - 5, 5);
    await page.screenshot({ path: `${out}/repo-issues-${width}-${colorScheme}-${what}.png`, animations: "disabled" });
  };
  // 1 列では、選んだイシューの画面が一覧に重なる。一覧を見るときは選ばずに開く
  const one = width === 444;
  const picked = one ? "" : "&issue=55";
  const ROW = (n) => `#repoIssues .wrow:has([data-issue="${n}"])`;

  try {
    await page.goto(`${origin}/r/${scene.scope}?view=issues${picked}`, { waitUntil: "load" });
    await page.waitForSelector("#repoIssues .winow");
    await page.evaluate(() => document.fonts.ready);
    const v = await page.evaluate(() => {
      const text = (el) => el.textContent.replace(/\s+/g, " ").trim();
      const z = document.documentElement.currentCSSZoom;
      const list = document.getElementById("repoIssues");
      const rows = [...list.querySelectorAll(".wrow")];
      const color = (v) => { const d = document.createElement("i"); d.style.color = `var(${v})`; document.body.append(d); const c = getComputedStyle(d).color; d.remove(); return c; };
      return {
        title: text(document.querySelector("#repoBody .rtitle")),
        rows: [...list.querySelectorAll(".work > li")].map((li) => (li.classList.contains("whead") ? [...li.children].filter((c) => !c.matches(".dot")).map(text).join(" ") : li.querySelector(".wn").textContent)),
        nested: list.querySelectorAll(".wprs").length,
        working: rows.filter((r) => r.querySelector(".wwho:not(.merge)")).map((r) => `${r.querySelector(".wn").textContent} ${text(r.querySelector(".wwho:not(.merge)"))}`),
        keys: rows.filter((r) => r.querySelector(".wwho.merge")).map((r) => r.querySelector(".wn").textContent),
        // 鍵だけのバッジで、タイトルの下の行の左端（「対応中」より前）にある。地は --accent、鍵は白
        keyLook: [...list.querySelectorAll(".wwho.merge")].every((b) => {
          return text(b) === "" && !b.previousElementSibling && getComputedStyle(b).backgroundColor === color("--accent") && getComputedStyle(b.querySelector("svg[data-icon='key']")).color === "rgb(255, 255, 255)";
        }),
        // オールグリーンの PR のピル（#1147）。地は --ok、字は白で、番号の後ろにチェック
        greens: [...list.querySelectorAll(".wwho.pr.green")].map((b) => [text(b), getComputedStyle(b).backgroundColor === color("--ok"), getComputedStyle(b).color === "rgb(255, 255, 255)", b.lastElementChild.localName].join()),
        pills: [...list.querySelectorAll(".wwho.pr")].map(text),
        // PR そのものの行は、緑の丸のチェック（#1222）
        rowGreens: rows.filter((r) => r.querySelector(".agreen svg")).map((r) => r.querySelector(".wn").textContent),
        notes: Object.fromEntries(rows.filter((r) => r.querySelector(".winow")).map((r) => [r.querySelector(".wn").textContent, text(r.querySelector(".winx"))])),
        lines: rows.filter((r) => r.querySelector(".winow")).map((r) => Math.round(r.querySelector(".winow").getBoundingClientRect().height / z)),
        icons: [...list.querySelectorAll(".winow svg")].map((el) => { const r = el.getBoundingClientRect(), em = parseFloat(getComputedStyle(el).fontSize); return [r.width, r.height].map((n) => Math.round((n / z / em) * 10) / 10).join("x"); }),
        bad: [...list.querySelectorAll(".winow.bad .winx")].map((el) => getComputedStyle(el).color === color("--crit")),
        // 見出しと行の間に横線を引かず、見出しはカードの色のまま
        ruled: [...list.querySelectorAll(".work > li")].filter((li) => ["borderTopWidth", "borderBottomWidth"].some((k) => getComputedStyle(li)[k] !== "0px")).length,
        heads: [...list.querySelectorAll(".wsect")].map((li) => [Math.round(li.getBoundingClientRect().height / z), getComputedStyle(li).backgroundColor === color("--card")].join()),
        sel: rows.filter((r) => r.classList.contains("sel")).map((r) => r.querySelector(".wn").textContent),
        width: document.querySelector(".rilist").getBoundingClientRect().width / z,
        bottom: list.getBoundingClientRect().bottom, zoom: z,
        detail: document.querySelector(".ricol.fixed")?.getBoundingClientRect().right ?? null,
        over: [document.documentElement, list].some((el) => el.scrollWidth > el.clientWidth),
      };
    });
    if (v.title !== "🛒shop") wrong.push(`見出しが違う: ${v.title}`);
    if (v.rows.join("|") !== scene.rows.join("|")) wrong.push(`並びが違う: ${v.rows.join("|")}`);
    if (v.nested) wrong.push("PR をイシューの下に並べている");
    if (v.working.join() !== "#53 対応中,#54 対応中,#55 対応中") wrong.push(`対応中のバッジが違う: ${v.working.join()}`);
    if (v.keys.join() !== scene.keys.join() || !v.keyLook) wrong.push(`マージ権の鍵のバッジが違う: ${v.keys.join()} ${v.keyLook}`);
    if (v.pills.join() !== "#96,#98" || v.greens.join("|") !== "#98,true,true,svg") wrong.push(`PR のピルが違う: ${v.pills.join()} / ${v.greens.join("|")}`);
    if (v.rowGreens.join() !== "#97") wrong.push(`オールグリーンの PR の行が違う: ${v.rowGreens.join()}`);
    if (JSON.stringify(v.notes) !== JSON.stringify(scene.notes)) wrong.push(`最後の記録が違う: ${JSON.stringify(v.notes)}`);
    if (v.lines.some((h) => h > 24)) wrong.push(`最後の記録が 1 行でない: ${v.lines.join()}`);
    if (v.icons.join() !== "1x1") wrong.push(`リポジトリの記録のアイコンが 1em でない: ${v.icons.join()}`);
    if (v.bad.join() !== "true") wrong.push(`失敗した記録の色が違う: ${v.bad.join()}`);
    if (v.ruled) wrong.push(`一覧に横線が残る: ${v.ruled}`);
    if (v.heads.some((h) => h !== "40,true")) wrong.push(`まとまりの見出しの高さか地の色が違う: ${v.heads.join(" ")}`);
    if (v.sel.join() !== (one ? "" : "#55")) wrong.push(`選んだ行が違う: ${v.sel.join()}`);
    if (Math.abs(v.width - (width === 444 ? 444 : 400)) > 1) wrong.push(`列の幅が違う: ${v.width}`);
    // 列を並べる幅では、カードの下に 12px の地を残す
    const floorAt = one ? height : height - 12 * v.zoom;
    if (Math.abs(v.bottom - floorAt) > 1) wrong.push(`一覧が画面の下端まで届かない: ${v.bottom}`);
    if (v.over) wrong.push("横にあふれる");
    // 852px（横に持った開いた Fold）はレールを並べた残りが 772px で、一覧（400px）と詳細（400px から）は収まらず、横にスクロールする（#1286）
    if (!one && width !== 852 && !(v.detail <= width + 1)) wrong.push(`一覧と詳細の 2 列が画面に収まらない: ${v.detail}`);
    await shoot("list");

    // 行を横にずらしても、ボタンは出ない（#1252）
    await page.locator(ROW(90)).scrollIntoViewIfNeeded();
    const box = await page.locator(ROW(90)).boundingBox();
    const y = box.y + box.height / 2, x = box.x + box.width - 60;
    await page.mouse.move(x, y);
    await page.mouse.down();
    for (let i = 1; i <= 6; i++) await page.mouse.move(x - i * 35, y);
    await page.mouse.up();
    await page.waitForTimeout(300);
    const shifted = await page.evaluate(() => [...document.querySelectorAll("#repoIssues .wrow")].some((r) => getComputedStyle(r).transform !== "none" || r.closest("li").querySelector("button:not(.wopen)")));
    if (shifted) wrong.push("行をずらすとボタンが出る");
    // 離したところで行を押したことになり、#90 を選ぶ。一覧と #55 に戻す
    if (one) await page.click("#issueTab-list");
    else await page.click(`${ROW(55)} .wopen`);
    await page.$eval("#repoIssues", (el) => { el.scrollTop = 0; });

    // ヘッダーの鍵で、マージ権の設定に入る。キューの行の右端にスイッチ、ほかの行は薄くして押せない。行の鍵のバッジは出さない
    await page.click("#mergeEdit");
    await page.waitForSelector(".rhead.rmedit");
    const m = await page.evaluate(() => {
      const list = document.getElementById("repoIssues");
      const rows = [...list.querySelectorAll(".work > li:not(.whead)")];
      const head = document.querySelector(".rilist > .rhead");
      return {
        head: [...head.children].map((el) => el.textContent.trim()).join("|"),
        // 「マージ権」と「完了」の縦の真ん中がそろう
        // ボタンは字の箱で測る（ボタンの箱がそろっても、中の字が上に寄ることがある）
        level: (() => {
          const mid = (el) => { const r = document.createRange(); r.selectNodeContents(el); const b = r.getBoundingClientRect(); return b.top + b.height / 2; };
          const mids = [...head.children].map(mid);
          return Math.max(...mids) - Math.min(...mids) <= 1 ? 1 : mids.map(Math.round).join(",");
        })(),
        switches: rows.filter((li) => li.querySelector(".wrow > .hmc [role='switch']")).map((li) => `${li.querySelector(".wn").textContent}:${li.querySelector("[role='switch']").getAttribute("aria-checked")}`),
        off: rows.filter((li) => li.inert).map((li) => li.querySelector(".wn").textContent),
        keys: list.querySelectorAll(".wwho.merge").length,
        links: rows.filter((li) => !li.inert && li.querySelector("a.ext")).length,
        ext: document.getElementById("extOpen")?.inert ?? null,
      };
    });
    if (m.head !== "マージ権|完了" || m.level !== 1) wrong.push(`設定中のヘッダーが違う: ${m.head} ${m.level}`);
    if (m.switches.join() !== scene.mergeSwitches.join()) wrong.push(`キューの行のスイッチが違う: ${m.switches.join()}`);
    if (m.off.join() !== scene.mergeOff.join()) wrong.push(`押せない行が違う: ${m.off.join()}`);
    if (m.keys || m.links) wrong.push(`設定中に鍵のバッジか ↗ が残る: ${m.keys} ${m.links}`);
    if (m.ext !== true) wrong.push("設定中に「外から」を押せる");
    await shoot("merge");
    // スイッチを押すと、受け持ちの人格のマージ権にその場で足す（set_merge の add_issue）。行は開かない
    await page.click('#repoIssues li:has([data-issue="54"]) [role="switch"]');
    await page.waitForTimeout(200);
    const sent = await page.evaluate(() => [JSON.stringify(window.__calls.filter((c) => c.tool === "set_merge").map((c) => c.input)), document.querySelector("#repoIssues .wrow.sel .wn")?.textContent ?? ""].join(" "));
    if (sent !== `[{"id":"${scene.scope}","add_issue":54}] ${one ? "" : "#55"}`) wrong.push(`スイッチで送った set_merge が違う: ${sent}`);
    await page.click("#mergeEditDone");
    await page.waitForSelector("#mergeEdit");

    await page.$eval("#repoIssues", (el) => { el.scrollTop = el.scrollHeight; });
    await page.waitForTimeout(100);
    await shoot("end");

    // 「外から」の行は一覧の最後にあり、一番下まで送ると列の下端に着く。押すとシートが一覧を覆う
    const row = () => page.$eval("#extOpen", (el) => ({ text: el.textContent.trim(), last: el === el.parentElement.lastElementChild, bottom: el.getBoundingClientRect().bottom }));
    const end = await row();
    if (end.text !== "外から2" || !end.last) wrong.push(`最後の行が違う: ${end.text}`);
    if (Math.abs(end.bottom - floorAt) > 1) wrong.push(`最後の行が下端にない: ${end.bottom}`);
    await page.click("#extOpen");
    await page.waitForSelector("#extSheet");
    await page.waitForTimeout(300);
    const s = await page.evaluate(() => {
      const box = (el) => { const r = el.getBoundingClientRect(); return [r.left, r.top, r.right, r.bottom].map(Math.round).join(); };
      const look = (el) => { const c = getComputedStyle(el); return [c.backgroundColor, c.height, c.borderBottomWidth].join(); };
      const sheet = document.getElementById("extSheet");
      return {
        rows: [...sheet.querySelectorAll(".wrow")].map((r) => `${r.querySelector(".wn").textContent} ${r.querySelector(".wan").textContent}`).join("|"),
        covers: box(sheet) === box(document.getElementById("repoIssues")),
        head: look(sheet.querySelector(".wxhead")) === look(document.querySelector("#repoIssues .wsect")),
        inert: document.getElementById("repoIssues").inert,
        over: sheet.scrollWidth > sheet.clientWidth,
      };
    });
    if (s.rows !== scene.ext.join("|")) wrong.push(`シートの行が違う: ${s.rows}`);
    if (!s.covers) wrong.push("シートが一覧を覆っていない");
    if (!s.head) wrong.push("シートの見出しが一覧の見出しと違う");
    if (!s.inert) wrong.push("シートの下の一覧を押せる");
    if (s.over) wrong.push("シートが横にあふれる");
    await shoot("ext");

    // 一覧が短ければ、行を列の一番下に置く
    const few = await context.newPage();
    few.on("pageerror", (error) => errors.push(error.message));
    const { work } = scene.payloads;
    await addStub(few, { scope: scene.scope, payloads: { ...scene.payloads, work: { ...work, issues: work.issues.filter((i) => i.external || i.number >= 90), pulls: [], closed_pulls: [] } } });
    await few.goto(`${origin}/r/${scene.scope}?view=issues`, { waitUntil: "load" });
    await few.waitForSelector("#extOpen");
    // 1 列では、下のスイッチを隠さず、そのすぐ上に置く
    const low = await few.evaluate(() => ({ gap: document.getElementById("extOpen").getBoundingClientRect().top - document.querySelector("#repoIssues .work").getBoundingClientRect().bottom, bottom: document.getElementById("extOpen").getBoundingClientRect().bottom, tabs: document.querySelector("#statusbar .sb:not(.away) #issueTabs")?.getBoundingClientRect().top ?? null }));
    const floor = one ? low.tabs : height;
    if (low.gap < 50 || floor === null || low.bottom > floor || low.bottom < floor - 120) wrong.push(`短い一覧の最後の行が下端にない: ${JSON.stringify(low)}`);
    // 何も選んでいなければ、列を並べる幅では一覧の 1 件目の詳細とログを出す（#1189）。1 列では選ばずに、1 件目の列を一覧の右に並べる（#1260）
    if (!one) await few.waitForFunction(() => document.querySelector(".ricol .hno") && !document.querySelector("#issueScroll .iload"));
    const auto = await few.evaluate(() => [document.querySelector(".ricol .hno")?.textContent ?? null, document.querySelector("#repoIssues .wrow.sel .wn")?.textContent ?? null, location.search].join());
    if (auto !== (one ? "#90,,?view=issues" : "#90,#90,?view=issues")) wrong.push(`何も選んでいないときの詳細が違う: ${auto}`);
    await few.mouse.move(width - 5, 5);
    await few.screenshot({ path: `${out}/repo-issues-${width}-${colorScheme}-short.png`, animations: "disabled" });
    await few.close();

    // 1 件選ぶと、内容の列（1 列では重ねた画面）に「受け入れる」を出す。受け入れると「イシュー」へ移る
    {
      const take = await context.newPage();
      take.on("pageerror", (error) => errors.push(error.message));
      await addStub(take, { scope: scene.scope, payloads: scene.payloads });
      await take.goto(`${origin}/r/${scene.scope}?view=issues`, { waitUntil: "load" });
      await take.click("#extOpen");
      await take.click('#extSheet [data-issue="301"]');
      // 「受け入れる」は、イシューの列のヘッダーの右端（#1252）
      await take.waitForSelector(".ricol .rittl #issueAct-accept[data-n='301']");
      await take.waitForFunction(() => !document.querySelector("#issueScroll .iload"));
      await take.waitForTimeout(300);
      await take.mouse.move(width - 5, 5);
      await take.screenshot({ path: `${out}/repo-issues-${width}-${colorScheme}-accept.png`, animations: "disabled" });
      await take.click("#issueAct-accept");
      await take.waitForFunction(() => !document.getElementById("issueAct-accept") && document.getElementById("issueAct-later") && !document.querySelector('#extSheet [data-issue="301"]'));
      if (one) await take.click("#issueTab-list");
      await take.click("#extClose");
      await take.waitForFunction(() => !document.getElementById("extSheet"));
      const moved = await take.evaluate(() => {
        const row = document.querySelector('#repoIssues [data-issue="301"]')?.closest("li");
        row?.scrollIntoView({ block: "center" });
        let head = row;
        while (head && !head.classList.contains("wsect")) head = head.previousElementSibling;
        return [head?.querySelector(".wsname")?.textContent, document.querySelector("#extOpen .wqc")?.textContent].join();
      });
      if (moved !== "イシュー,1") wrong.push(`受け入れた後の置き場所と「外から」の件数が違う: ${moved}`);
      await take.waitForTimeout(200);
      await take.screenshot({ path: `${out}/repo-issues-${width}-${colorScheme}-accepted.png`, animations: "disabled" });
      await take.close();
    }

    // 「完了」（#1154。panel/done.js）。選んだ #55 はそのままで、アドレスに一覧を載せる。開いていた「外から」のシートは閉じ、最後の行も出さない
    await page.click("#list-done");
    await page.waitForSelector('#repoIssues [data-issue="51"]');
    if (await page.$("#extSheet, #extOpen")) wrong.push("「完了」に「外から」が残る");
    const done = await page.evaluate(() => {
      const list = document.getElementById("repoIssues");
      const box = (el) => el.getBoundingClientRect();
      const rows = [...list.querySelectorAll(".wrow")];
      return {
        rows: [...list.querySelectorAll(".work > li")].slice(0, 8).map((li) => li.querySelector(".wn")?.textContent ?? li.textContent),
        meta: rows.slice(0, 7).map((r) => r.querySelector(".wm").textContent.replace(/(?: · )?[^ ]+$/, "")),
        icons: rows.slice(0, 5).map((r) => r.querySelector(".wic").classList[1]).join(),
        links: [...list.querySelectorAll("a.ext")].slice(3, 5).map((a) => a.getAttribute("href")),
        top: list.scrollTop,
        search: location.search,
        over: [document.documentElement, list, document.querySelector(".rhead")].some((el) => el.scrollWidth > el.clientWidth),
        gap: box(document.querySelector(".rilist")).right - box(document.querySelector(".rhead .bswitch")).right,
        // 一覧の行の中身の右の余白（--pr。行の ↗ の右の余白に使う）。画面の px に直す
        pr: parseFloat(getComputedStyle(list.querySelector(".wrow > .ext")).paddingRight) * (document.documentElement.currentCSSZoom ?? 1),
      };
    });
    if (done.rows.join("|") !== scene.done.join("|")) wrong.push(`「完了」の並びが違う: ${done.rows.join("|")}`);
    if (done.meta.join("|") !== scene.doneMeta.join("|")) wrong.push(`「完了」の 2 行目が違う: ${done.meta.join("|")}`);
    if (done.icons !== "solved,solved,skipped,solved,merged") wrong.push(`「完了」のアイコンが違う: ${done.icons}`);
    if (done.links.join() !== "https://github.com/example/shop/issues/47,https://github.com/example/shop/pull/85") wrong.push(`「完了」のリンクが違う: ${done.links.join()}`);
    if (done.top !== 0) wrong.push(`「完了」が一番上から始まらない: ${done.top}`);
    if (done.search !== `?view=issues&list=done${picked}`) wrong.push(`「完了」のアドレスが違う: ${done.search}`);
    if (done.over) wrong.push("「完了」で横にあふれる");
    // スイッチは見出しの右端に置き、列の右端からの距離が、一覧の行の中身の右の余白（--pr）より内に入らない。
    // 距離は列の外側から測るので、カードの右の地（列を並べる幅では 6px）も含む。1 列では --pr が 16px で、地はない
    if (done.gap > done.pr) wrong.push(`スイッチが見出しの右端にない: ${done.gap}（${done.pr} まで）`);
    await shoot("done");

    // 行を選んで読み直しても、同じイシューを選んだ「完了」が開く。戻ると前に選んだものに戻る
    const selected = () => page.$$eval("#repoIssues .wrow.sel .wn", (els) => els.map((el) => el.textContent).join());
    await page.click('#repoIssues [data-issue="49"]');
    await page.reload({ waitUntil: "load" });
    await page.waitForSelector('#repoIssues [data-issue="49"]', { state: "attached" }); // 1 列では、重ねた画面の下に隠れている
    if ((await selected()) !== "#49" || (await page.evaluate(() => location.search)) !== "?view=issues&list=done&issue=49") wrong.push("読み直すと、選んだイシューが開かない");
    await page.goBack();
    await page.waitForFunction((to) => location.search === to, `?view=issues&list=done${picked}`);
    // #55 は「完了」の一覧にないので、選んだ行はない
    if (await selected()) wrong.push("戻っても、前に選んだイシューに戻らない");

    // 下端に近づくたびに読み足し、全部読んだら止まる。開き直された issue は、読み足した分を残したまま外れる
    const count = () => page.$$eval("#repoIssues .wrow", (els) => els.length);
    const first = await count();
    if (first !== 30) wrong.push(`初めに読む件数が違う: ${first}`);
    for (let i = 0; i < 5 && (await count()) < scene.doneCount; i++) {
      const was = await count();
      await page.$eval("#repoIssues", (el) => { el.scrollTop = el.scrollHeight; });
      await page.waitForFunction((n) => document.querySelectorAll("#repoIssues .wrow").length > n, was, { timeout: 5000 });
    }
    if ((await count()) !== scene.doneCount || (await page.$("#repoIssues .wolder"))) wrong.push(`最後まで読み足せない: ${await count()}`);
    await page.evaluate(() => window.__reopen(47));
    await page.waitForFunction(() => !document.querySelector('#repoIssues [data-issue="47"]'), null, { timeout: 5000 });
    if ((await count()) !== scene.doneCount - 1) wrong.push(`開き直された後の件数が違う: ${await count()}`);

    await page.click("#list-plan");
    await page.waitForSelector("#repoIssues .wsect");
    if ((await page.evaluate(() => location.search)) !== `?view=issues${picked}`) wrong.push("「プラン」に戻しても、アドレスに一覧が残る");
  } catch (error) {
    wrong.push(`途中で止まった: ${error.message.split("\n")[0]}`);
  }

  const fine = errors.length === 0 && wrong.length === 0;
  console.log(`${fine ? "ok  " : "FAIL"} repo-issues-${width}-${colorScheme}${wrong.length ? ` ${wrong.join("; ")}` : ""}${errors.length ? ` エラー: ${errors.join("; ")}` : ""}`);
  await context.close();
  return fine;
}
