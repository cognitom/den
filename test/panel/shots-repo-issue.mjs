// リポジトリの画面（/r/<短縮名>）で選んだ issue のイシューの列と PR の列（#1156・#1239。panel/view-issue.js）とログの列（#1157。panel/issue-log.js）を撮って確かめる。shots.mjs から呼ぶ。
// 場面は scenes.mjs の repoIssueScene。画像は repo-issue-<幅>-<明暗>-<場面>.png。大きさと明暗はレールと同じ（shots-rail.mjs の RAIL_SIZES）。
//   fit: PR が 1 本の issue（PR の本文は画像付きで 1/3 で切れ、下に指摘）・open: PR の本文を開いた形・wrap: 行数の多い PR・base: マージ先が違う PR
//   two: PR が 2 本（既定は最後に更新した PR）・two-picked: リストでもう 1 本を選んだ形・pull: イシューのない PR（PR の列だけ）
//   done: 「完了」の issue（指摘は issue の番号で引く）・done-pull: 「完了」の、issue のない PR
//   log: 右端まで横にスクロールした形（883px だけ）・wco: ウィンドウの操作ボタンが右上にある形・old: どの一覧にもない古い issue
// 444px は、一覧の右に並べた列を、下のスイッチで替えて撮る（phone: イシューの列・phone-swipe: PR の列へ払っている途中・phone-pr: PR の列・phone-open: PR の本文を開いた形・phone-log: ログの列・
// phone-two・phone-pull・phone-done・phone-old: PR のリストと状態の違い）。横にスクロールして替えるのは events.mjs で確かめる。
// どの幅も、acts-now（イシューの群のヘッダーの「要検討」「キュー」）・acts-later（要検討の群の「検討する」）・acts-ext（「外から」の「受け入れる」）を撮る。
import { midSwipe } from "./swipe.mjs";

/** 列を撮って確かめる。違う点を出し、1 つでもあれば false を返す。 */
export async function repoIssueShots({ browser, scene, origin, addStub, out, size }) {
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
    await page.screenshot({ path: `${out}/repo-issue-${width}-${colorScheme}-${what}.png`, animations: "disabled" });
  };
  const expect = (what, got, want) => { if (JSON.stringify(got) !== JSON.stringify(want)) wrong.push(`${what}: ${JSON.stringify(got)}（${JSON.stringify(want)} のはず）`); };
  /** 番号 n を開き、本文（PR の列があれば PR の本文も）を読み終えるまで待つ。 */
  const ready = async (n) => {
    await page.waitForFunction((n) => document.querySelector(".ricol .hno")?.textContent === `#${n}` && !document.querySelector(".iload"), n);
    await page.waitForFunction(() => [...document.querySelectorAll(".ibody.md img")].every((img) => img.complete));
    await page.waitForTimeout(150);
  };
  const open = async (n, list = "") => {
    await page.goto(`${origin}/r/${scene.scope}?view=issues${list}&issue=${n}`, { waitUntil: "load" });
    await page.evaluate(() => document.fonts.ready);
    await ready(n);
  };
  const look = () => page.evaluate(() => {
    const text = (el) => el?.textContent.replace(/\s+/g, " ").trim() ?? null;
    const box = (el) => el.getBoundingClientRect();
    const issue = document.getElementById("issueScroll"), pull = document.getElementById("pullScroll");
    const edges = (pane) => [...new Set([...(pane?.querySelectorAll(".hprs, .hrvb") ?? [])].map((el) => [box(el).left, box(el).right].map(Math.round).join()))].length;
    const body = document.getElementById("repoPullBody");
    const more = pull?.querySelector(".rimore");
    return {
      cols: [...document.querySelectorAll("#repoBody > section")].map((el) => el.getAttribute("aria-label")),
      bars: [...document.querySelectorAll(".ricol > .rittl")].map(text),
      // 隣の列のヘッダーと、下の線の高さがそろっている
      level: new Set([...document.querySelectorAll(".rilist > .rhead, .ricol > .rittl, .rilog > .rlhead")].map((el) => box(el).bottom)).size,
      title: text(issue?.querySelector(".rititle > .htitle")),
      link: issue?.querySelector(".rititle > .ext")?.getAttribute("href") ?? null,
      owner: text(issue?.querySelector(".howner")),
      // PR のリストの行（* は選んでいる行）
      picks: [...(issue?.querySelectorAll(".ripick") ?? [])].map((el) => `${text(el.querySelector(".rpno"))}${el.getAttribute("aria-current") === "true" ? "*" : ""}`),
      // リストの行の時刻と矢印
      pickParts: [...(issue?.querySelectorAll(".ripick") ?? [])].every((el) => el.querySelector(".htm") && el.lastElementChild.matches("svg")),
      switches: document.querySelectorAll(".ricol > .rittl .hmsw").length,
      greens: [...document.querySelectorAll(".ricol .agreen")].map((el) => text(el.closest(".rpno, .rittl"))),
      issueRounds: [...(issue?.querySelectorAll(".hrvt") ?? [])].map(text),
      pull: pull && {
        title: text(pull.querySelector(".rititle > .htitle")),
        link: pull.querySelector(".rititle > .ext")?.getAttribute("href") ?? null,
        meta: text(pull.querySelector(".ripmeta")),
        diff: !!pull.querySelector(".rihd > .idiff"),
        owner: text(pull.querySelector(".howner:not(.ripmeta)")),
        image: !!pull.querySelector(".ibody.md img"),
        rounds: [...pull.querySelectorAll(".hrvt")].map(text),
        times: [...pull.querySelectorAll(".hrv .htm")].map(text),
        findings: [...pull.querySelectorAll(".hfr")].map((el) => el.dataset.ref),
      },
      body: body ? Math.round(box(body).height) : null,
      more: more?.offsetHeight ? text(more) : null,
      // レビューのカードと PR のリストの左右が、列ごとにそろう
      cards: [edges(issue), edges(pull)].filter(Boolean),
      ruled: [...document.querySelectorAll(".rihd, .rireview, .hrv, .hfr")].filter((el) => ["borderTopWidth", "borderBottomWidth"].some((k) => getComputedStyle(el)[k] !== "0px")).length,
      over: [document.documentElement, issue, pull, ...document.querySelectorAll(".rihd")].filter(Boolean).some((el) => el.scrollWidth > el.clientWidth + 1),
    };
  });

  try {
    await open(55);
    if (width === 444) {
      // 1 列。下のスイッチで、イシュー・PR・ログの列を替える。見えている列は、並び（#repoBody）の左端に置いた列
      const see = () => page.evaluate(() => {
        const text = (el) => el?.textContent.replace(/\s+/g, " ").trim() ?? null;
        const box = (el) => el.getBoundingClientRect(), strip = document.getElementById("repoBody");
        const over = [...strip.children].find((el) => el.dataset.pane && el.dataset.pane !== "list" && Math.abs(box(el).left - box(strip).left) < 1) ?? null;
        const tabs = document.getElementById("issueTabs");
        return {
          pane: over?.getAttribute("aria-label") ?? null,
          bar: text(over?.querySelector(".rittl, .rlhead")),
          tabs: [...(tabs?.querySelectorAll("[role=tab]") ?? [])].map((el) => `${text(el)}${el.getAttribute("aria-selected") === "true" ? "*" : ""}`),
          back: !!document.querySelector("[data-issue-back], #issueBack"),
          cover: over ? [box(over).left, box(over).top, box(over).right, box(over).bottom].map(Math.round) : null,
          // 列の下の端は、スイッチに隠れない所まで送れる
          clear: (() => { const s = over?.querySelector(".iscroll, .hscroll"); return !!s && !!tabs && parseFloat(getComputedStyle(s).paddingBottom) >= box(document.getElementById("statusbar")).height; })(),
          rounds: [...(over?.querySelectorAll(".hrv") ?? [])].length,
          // ヘッダーの左端の ☰（#1260）。id は見えている列のものだけ
          menu: [over?.querySelector(".rittl, .rlhead")?.firstElementChild?.matches(".bmenu") ?? false, document.getElementById("drawerBtn")?.closest("[data-pane]") === over],
          over: [document.documentElement, over, ...(over?.querySelectorAll(".rittl, .rihd, .rlhead") ?? [])].filter(Boolean).some((el) => el.scrollWidth > el.clientWidth + 1),
        };
      });
      /** スイッチを押し、その列へ動き終えるまで待つ（一覧なら、一覧に戻るまで）。 */
      const tab = async (key) => {
        await page.click(`#issueTab-${key}`);
        if (key === "list") await page.waitForSelector('#issueTab-list[aria-selected="true"]');
        else await page.waitForFunction((key) => { const b = document.getElementById("repoBody"), el = b.querySelector(`:scope > [data-pane="${key}"]`); return !!el && Math.abs(el.getBoundingClientRect().left - b.getBoundingClientRect().left) < 1; }, key);
        await page.waitForTimeout(200);
        await page.waitForFunction(() => [...document.querySelectorAll(".ibody.md img")].every((img) => img.complete));
      };
      const v = await see();
      expect("イシューの列", [v.pane, v.bar], ["イシュー", "#55"]);
      expect("下のスイッチ", v.tabs, ["一覧", "#55*", "#98", "ログ"]);
      expect("戻るボタンを出さない", v.back, false);
      expect("イシューの列の ☰", v.menu, [true, true]);
      expect("画面を覆う", v.cover, [0, 0, width, height]);
      expect("スイッチに隠れない", v.clear, true);
      const i = await look();
      expect("PR のリスト", [i.picks, i.pickParts], [["PR #98*"], true]);
      expect("タイトルとリンク", [i.title, /\/issues\/55$/.test(i.link ?? "")], ["クーポンの割引を合計に反映する", true]);
      if (v.over || i.over) wrong.push("イシューの列が横にあふれる");
      await shoot("phone");
      // 払っている途中。イシューと PR の列の間に 10px の地（#1273）
      await midSwipe(page, "#repoBody", () => shoot("phone-swipe"), wrong);

      await tab("pull");
      const p = await see(), pv = await look();
      expect("PR の列", [p.pane, p.bar, p.tabs], ["PR", "#98", ["一覧", "#55", "#98*", "ログ"]]);
      expect("PR の本文（画面の 1/3）と続きを表示", [Math.abs(pv.body - height / 3) <= 1, pv.more], [true, "続きを表示"]);
      expect("PR の指摘", pv.pull?.findings, ["#55-a", "#55-b", "#55-c"]);
      if (p.over || pv.over) wrong.push("PR の列が横にあふれる");
      await shoot("phone-pr");
      await page.click("#pullScroll .rimore");
      await page.waitForTimeout(150);
      expect("開いたボタン", (await look()).more, "折りたたむ");
      await shoot("phone-open");

      await tab("log");
      await page.waitForSelector("#issueLogScroll .hfeed > li");
      const l = await see();
      expect("ログの列", [l.pane, l.bar, l.tabs], ["イシューのログ", "#55#98fix/55", ["一覧", "#55", "#98", "ログ*"]]);
      expect("ログにレビューのカードを混ぜない", l.rounds, 0);
      expect("ログの列の ☰", l.menu, [true, true]);
      expect("ログもスイッチに隠れない", l.clear, true);
      if (l.over) wrong.push("ログの列が横にあふれる");
      await shoot("phone-log");

      // 「一覧」で一覧に戻る。見ていた番号の列は右に残す
      await tab("list");
      expect("一覧に戻る", await page.evaluate(() => [location.search, [...document.querySelectorAll("#repoBody > [data-pane]")].map((el) => el.dataset.pane).join(), document.querySelector("#issueTabs [aria-selected=true]")?.textContent.trim()]), ["?view=issues", "list,issue,pull,log", "一覧"]);

      for (const [what, n, list, tabs] of [
        ["two", 56, "", ["一覧", "#56*", "#101", "ログ"]],
        ["pull", 97, "", ["一覧", "#97*", "ログ"]],
        ["done", 49, "&list=done", ["一覧", "#49*", "#94", "ログ"]],
        ["old", 12, "", ["一覧", "#12*", "#14", "ログ"]],
      ]) {
        await open(n, list);
        const w = await see();
        expect(`${what} のスイッチ`, w.tabs, tabs);
        if (w.over) wrong.push(`${what}: 横にあふれる`);
        await shoot(`phone-${what}`);
      }
    } else {
      await page.waitForSelector("#pullScroll .hfr");
      const fit = await look();
      expect("列の並び", fit.cols, ["イシューの一覧", "イシュー", "PR", "イシューのログ"]);
      expect("ヘッダー", fit.bars, ["#55", "#98"]);
      expect("ヘッダーの高さの種類、残った横線", [fit.level, fit.ruled], [1, 0]);
      expect("カードと PR のリストの左右の種類（列ごと）", fit.cards, [1, 1]);
      expect("タイトルとリンク", [fit.title, /\/issues\/55$/.test(fit.link ?? "")], ["クーポンの割引を合計に反映する", true]);
      expect("オーナー", fit.owner, "オーナー 🛒 shop/調査担当");
      expect("PR のリスト", [fit.picks, fit.pickParts], [["PR #98*"], true]);
      expect("スイッチはイシューの列のヘッダーにだけ", fit.switches, 1);
      expect("オールグリーンの PR", fit.greens, ["PR #98", "#98"]);
      expect("PR の列", fit.pull && [fit.pull.title, /\/pull\/98$/.test(fit.pull.link ?? ""), fit.pull.meta, fit.pull.diff, fit.pull.image], ["割引を合計に反映する", true, "fix/55", true, true]);
      expect("PR の本文の高さ（画面の 1/3）", Math.abs(fit.body - height / 3) <= 1, true);
      expect("続きを表示", fit.more, "続きを表示");
      expect("指摘は PR の列に", [fit.issueRounds, fit.pull?.rounds, fit.pull?.findings], [[], ["レビュー · PR #98 の 1 回目 · 3 件"], ["#55-a", "#55-b", "#55-c"]]);
      expect("カードの時刻", fit.pull?.times, ["5分前"]);
      if (fit.over) wrong.push("横にあふれる");
      await page.waitForSelector("#issueLogScroll .hfeed > li");
      const log = () => page.evaluate(() => {
        const el = document.getElementById("issueLogScroll"), box = el.getBoundingClientRect(), row = el.closest(".ricols"), bar = document.querySelector(".rlhead");
        return {
          pills: [...bar.querySelectorAll(".rlpill")].map((x) => x.textContent),
          // ピルはヘッダーの中に収まる（長いブランチ名は「…」で切る）
          fit: [...bar.querySelectorAll(".rlpill")].every((x) => x.getBoundingClientRect().right <= bar.getBoundingClientRect().right - 20 * (document.documentElement.currentCSSZoom ?? 1) + 1),
          cut: [...bar.querySelectorAll(".rlpill")].filter((x) => x.scrollWidth > x.clientWidth).length,
          top: el.querySelector(".hfeed > li").matches(".gline"), topText: el.querySelector(".hfeed > li").textContent.trim(), times: el.querySelectorAll(".htm").length,
          head: [...el.querySelectorAll(".hfeed > li:not(.gline)")].slice(0, 5).map((li) => li.querySelector(".tg")?.textContent ?? li.querySelector(".hlt")?.textContent ?? ""),
          rounds: el.querySelectorAll(".hrv").length,
          // 幅と、画面の右端までの残り（カードの右の地。コンソールの px）
          width: Math.round(box.width), right: Math.round((innerWidth - box.right) / (document.documentElement.currentCSSZoom ?? 1)),
          row: row.scrollWidth - row.clientWidth, over: el.scrollWidth > el.clientWidth + 1,
        };
      });
      const first = await log();
      expect("ログの並び", first.head, ["", "質問", "報告", "GitHub", "fix/55 に push"]);
      expect("ログに指摘を出さない", first.rounds, 0);
      expect("ログのヘッダー", [first.pills, first.fit, first.cut], [["#55", "#98", "fix/55"], true, 0]);
      expect("ログの一番上の点線と、行の時刻を出さない", [first.top, first.times], [false, 0]);
      if (first.over) wrong.push("ログが横にあふれる");
      // 4 つの列は入らないので、横にスクロールするとログが見える（883px では、ログの列を 410px より狭めない。カードは列の左右の 6px を除いた 398px）
      if (width === 883) expect("ログの幅", first.width, 398);
      if (first.row <= 0) wrong.push("列を横にスクロールできない");
      await shoot("fit");
      await page.evaluate(() => document.querySelector(".ricols").scrollTo({ left: 9999, behavior: "instant" }));
      await page.waitForTimeout(100);
      // カードの右には、列の 6px と並びの 6px の地を残す
      expect("右端まで送ったログの右", Math.abs((await log()).right - 12) <= 1, true);
      await shoot("log");
      // ウィンドウの操作ボタンが右上にあるとき（Windows のアプリ。138×33px）
      const WCO = { w: 138, h: 33 };
      const style = await page.addStyleTag({ content: `:root { --tb-x: 0px; --tb-w: ${width - WCO.w}px; }` });
      await page.waitForTimeout(100);
      const pill = await page.evaluate(() => document.querySelector(".rlpills").getBoundingClientRect().right);
      if (pill > width - WCO.w) wrong.push(`ログのヘッダーが操作ボタンに隠れる: ${pill}`);
      await page.evaluate(({ w, h }) => {
        const el = document.createElement("div");
        el.id = "wcoMark";
        el.style.cssText = `position:fixed;z-index:99;pointer-events:none;right:0;top:0;width:${w}px;height:${h}px;display:flex;align-items:center;justify-content:space-around;font:14px system-ui;color:rgba(128,128,128,.9);outline:1px dashed rgba(128,128,128,.6);zoom:${1 / (document.documentElement.currentCSSZoom || 1)}`;
        for (const g of ["─", "☐", "✕"]) el.append(Object.assign(document.createElement("span"), { textContent: g }));
        document.body.append(el);
      }, WCO);
      await shoot("wco");
      await style.evaluate((el) => el.remove());
      await page.evaluate(() => { document.getElementById("wcoMark").remove(); document.querySelector(".ricols").scrollTo({ left: 0, behavior: "instant" }); });
      await page.waitForTimeout(100);

      await page.click("#pullScroll .rimore");
      await page.waitForTimeout(100);
      const opened = await look();
      expect("開いたボタン", opened.more, "折りたたむ");
      if (opened.body <= fit.body) wrong.push(`本文が開かない: ${opened.body}`);
      await shoot("open");
      await page.click("#pullScroll .rimore");
      await page.waitForTimeout(100);
      const shut = await look();
      expect("閉じ直した本文", [shut.body, shut.more], [fit.body, "続きを表示"]);

      const pick = async (n) => {
        await page.locator(`#repoIssues [data-issue="${n}"]`).click();
        await ready(n);
      };
      for (const [what, n, picks, bars, meta] of [
        ["wrap", 53, ["PR #96*"], ["#53", "#96"], "fix/53"],
        ["base", 54, ["PR #95*"], ["#54", "#95"], "fix/54 → release/winter-sale"],
        // 既定は最後に更新した PR（#101）。マージした #94 も並ぶ
        ["two", 56, ["PR #101*", "PR #94（マージ）"], ["#56", "#101"], "fix/56-images"],
      ]) {
        await pick(n);
        const v = await look();
        expect(`${what} の PR のリスト`, v.picks, picks);
        expect(`${what} のヘッダー`, v.bars, bars);
        expect(`${what} のブランチ`, v.pull?.meta, meta);
        if (v.over) wrong.push(`${what}: 横にあふれる`);
        await shoot(what);
      }
      // リストでもう 1 本を選ぶと、PR の列が替わる
      await page.click('#issueScroll [data-pull-pick="94"]');
      await page.waitForFunction(() => document.querySelectorAll(".ricol .hno")[1]?.textContent === "#94" && !document.querySelector(".iload"));
      await page.waitForTimeout(150);
      const two = await look();
      expect("選び直した PR", [two.picks, two.bars, two.pull?.title], [["PR #101", "PR #94（マージ）*"], ["#56", "#94"], "商品の説明を後から読み込む"]);
      await shoot("two-picked");
      expect("短い本文のボタン", (await look()).more, null);

      // イシューのない PR。PR の列だけを出し、ヘッダーにマージ権のスイッチ
      await pick(97);
      const alone = await look();
      expect("イシューのない PR", [alone.cols, alone.bars, alone.switches, alone.picks], [["イシューの一覧", "PR", "イシューのログ"], ["#97"], 1, []]);
      expect("イシューのない PR のオーナー", alone.pull?.owner, "オーナー 🛒 shop");
      await shoot("pull");

      await page.click("#list-done");
      const brief = () => page.evaluate(() => {
        const t = (el) => el?.textContent.replace(/\s+/g, " ").trim() ?? null;
        return [t(document.querySelector("#issueScroll .htitle") ?? document.querySelector("#pullScroll .htitle")), t(document.querySelector(".ricol .howner:not(.ripmeta)")), [...document.querySelectorAll("#issueScroll .ripick .rpno")].map(t).join(" ")];
      });
      for (const [what, n, want, refs] of [
        ["done", 49, ["ログインの失敗をまとめて記録する", "オーナー 🛒 shop/調査担当", "PR #94（マージ） PR #93（マージ）"], ["#93-a", "#94-a"]],
        ["done-pull", 85, ["README の手順を今の形に直す", "オーナー 🛒 shop/デザイン", ""], []],
      ]) {
        await page.locator(`#repoIssues [data-issue="${n}"]`).click();
        await ready(n);
        expect(what, await brief(), want);
        // PR の列に出していない PR（#93）の回は、イシューの列に出す
        expect(`${what} の指摘`, await page.$$eval(".ricol .hfr", (els) => els.map((el) => el.dataset.ref)), refs);
        // 完了で閉じた issue は、PR をマージしていても一覧の行と同じチェックにする
        const same = await page.evaluate((n) => {
          const [pane, row] = [document.querySelector(".ricol > .rittl .hic svg"), document.querySelector(`#repoIssues .wrow:has([data-issue="${n}"]) .wic svg`)];
          return !!pane && !!row && pane.innerHTML === row.innerHTML;
        }, n);
        expect(`${what} のアイコンが一覧の行と同じ`, same, true);
        await shoot(what);
      }

      // どの一覧にもない古い issue。タイトルのほかも、ログと一緒に読んだ内容から出す
      await open(12);
      await page.waitForSelector("#issueLogScroll .hfeed > li");
      await page.waitForTimeout(100);
      expect("old", await brief(), ["カートの中身を 30 日残す", "オーナー 🛒 shop", "PR #14（マージ）"]);
      const old = await log();
      expect("長いブランチ名のヘッダー", [old.pills.length, old.fit, old.cut], [3, true, 1]);
      // 一番新しい記録が今日のものでないときだけ、一番上に日付きの点線を入れる（#1215-a。今日のものは上の fit）
      expect("old のログの一番上の日付きの点線", [old.top, /^(\d{4}\/)?\d{1,2}\/\d{1,2} \d{1,2}:\d{2}$/.test(old.topText) || old.topText], [true, true]);
      await shoot("old");
    }

    // ヘッダーの右端の、群ごとのボタン（#1252）。イシューは「要検討」「キュー」、要検討は「検討する」。白い地に枠線のピルで、高さは 34px（大きな画面は html の zoom で縮むので、縮める前の大きさで測る）
    const acts = () => page.evaluate(() => [...document.querySelectorAll(".ricol > .rittl .ipill")].map((b) => `${b.textContent.trim()}:${b.offsetHeight}`));
    for (const [what, n, want, list] of [["acts-now", 90, ["要検討:34", "キュー:34"]], ["acts-later", 74, ["検討する:34"]], ["acts-ext", 301, ["受け入れる:34"], "&ext=1"]]) {
      await open(n, list);
      expect(`${what} のヘッダーのボタン`, await acts(), want);
      if ((await look()).over) wrong.push(`${what}: 横にあふれる`);
      await shoot(what);
    }
  } catch (error) {
    wrong.push(`途中で止まった: ${error.message.split("\n")[0]}`);
  }

  const fine = errors.length === 0 && wrong.length === 0;
  console.log(`${fine ? "ok  " : "FAIL"} repo-issue-${width}-${colorScheme}${wrong.length ? ` ${wrong.join("; ")}` : ""}${errors.length ? ` エラー: ${errors.join("; ")}` : ""}`);
  await context.close();
  return fine;
}
