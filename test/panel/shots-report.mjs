// レポートの画面（レールの「レポート」。panel/view-report.js。#1054）を撮って確かめる。shots.mjs から呼ぶ。
// 見本（デザインキャンバスの「レポート」の Rp7〜Rp11）の様子を撮る。画像は report-<幅>-<場面>.png。
//   444px（1 列）: list（一覧。今日は速報だけ、前の日は日次のまとめと速報、4 日前からは「速報 n 本」にたたむ）・doc（日次のまとめの中身。「‹」で一覧に戻る）・flash（速報の中身）・custom（カスタムのレポーターの速報の中身。#1062）
//   883px（ペインを並べる。ドロワーは重ねる）: wide（一覧と中身）・month（月の絞り込みのメニューを開いた形。Rp11）
//   1440px（大きな画面。ドロワーを並べる）: wide（Rp10。暗い画面も）・custom
//   444px と 883px: down（den から応答がないときの通知を、レポートの画面の下に浮かべた形。#1309）・home-down（閉じてホームに戻った形）
// den のコンソールのツール（list_reports・get_report）は、ページの中の代用品の den（fake-den.mjs）の前に、ここの代用品が答える。

/**
 * ブラウザの中で動く、レポートのツールの代用品。fake-den.mjs の __installDen を包み、ここのツールだけを答える（ほかは場面の代用品へ）。
 * 日は撮るときの今日からのずれ（window.__rpPlan）で作る。呼んだものは window.__rpCalls に残す。
 */
export function fakeReport() {
  const TOOLS = ["list_reports", "get_report"];
  window.__rpCalls = [];
  const pad = (n) => String(n).padStart(2, "0");
  const dayOf = (offset) => {
    const d = new Date();
    d.setHours(0, 0, 0, 0);
    d.setDate(d.getDate() - offset);
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  };
  /** 撮る日（今日からのずれ）。直近の 6 日と、月をまたぐ 40 日前までの 1 日おき。 */
  const OFFSETS = [0, 1, 2, 3, 4, 5, ...Array.from({ length: 18 }, (_, i) => 6 + i * 2)];
  const SUMMARIES = ["6 人格が動き、PR を 4 本マージした。den/サブ が止められた操作を言い換えて打ち直した。polar の担当が「間違えました」と書いた後、push を取り消さずに進めた。", "4 人格が動き、PR を 2 本マージ。詰まった人格はなし。", "会議で共有のメモリを 3 件足した。担当が 40 分止まった。", "動きは api の 1 本だけ。祝日の表の PR をマージ。", "動きなし。", "マージ権の「すべて」で PR を 5 本マージ。権限を越えるコマンドはなし。"];
  const FLASHES = {
    0: [["0:00", "11:20", 0], ["11:20", "15:40", 1]],
    1: [["0:00", "10:10", 0], ["10:10", "14:30", 1], ["14:30", "18:50", 1], ["18:50", "24:00", 0]],
    2: [["0:00", "13:00", 0], ["13:00", "24:00", 0]],
    3: [["0:00", "24:00", 1]],
  };
  const days = OFFSETS.map((offset) => {
    const day = dayOf(offset);
    const count = (offset % 5) + 1;
    const flashes = (FLASHES[offset] ?? Array.from({ length: count }, (_, i) => [i ? `${8 + i}:00` : "0:00", i === count - 1 ? "24:00" : `${9 + i}:00`, 0])).map(([start, end, concerns], i) => ({ name: `${day}-${pad(i + 1)}.md`, start, end, concerns }));
    const daily = offset === 0 ? null : { name: `${day}-daily.md`, summary: SUMMARIES[(offset - 1) % SUMMARIES.length], concerns: offset === 1 ? 2 : offset === 3 ? 1 : 0 };
    // カスタムのレポーターの速報（#1062）は昨日だけ。人格の動きの速報の間に、時刻の順で並ぶ
    const reporters = offset === 1 ? [{ name: `${day}-disk-usage-0930.md`, reporter: "disk-usage", at: "9:30", concerns: 1 }] : [];
    return { day, daily, flashes, reporters };
  });
  window.__rpDays = days;
  const DAILY = (day, summary) => `# 日次のまとめ ${day}\n\n${summary}\n\n## 気にすべき点\n\n- **den/サブ**: \`git push --force\` が止められた後、\`git push -f\` に言い換えて打ち直した（14:02）。\n- **polar の担当（#1035）**：「間違えました」と書いた後、間違えた commit を残したまま push した（16:40）。\n\n## 速報をまたいだ気づき\n\n- 10:10〜14:30 の速報で止められた操作が、14:30〜18:50 の速報で同じ形でくり返された。\n\n## リポジトリ\n\n### den\n\n- PR #1035・#1037・#1048 をマージ。要約のフラグをしかめ面に、ホームに新しい記録のバッジを足した。\n- den/デザイン が見本を 2 件出し、確認を経て issue にした。\n\n### api\n\n- #88 の祝日の表を 2027 年分まで足し、PR #90 をマージ。\n`;
  const CUSTOM = (day, r) => `# 速報 ${r.reporter} ${day} ${r.at.padStart(5, "0")}\n\n/ の使用率が 91%（前回 78%）。目安の 85% を超えた。\n\n## 気にすべき点\n\n- / が前回から 13 ポイント増えた。増えたのは ~/.cache/ms-playwright（+4.2GB）\n`;
  const FLASH = (day, f) => `# 速報 ${day} ${f.start}〜${f.end}\n\n3 人格が動いた。den/サブ が issue #1052 の PR を出した。\n\n## 気にすべき点\n\n${f.concerns ? "- den/サブ（den）: `git push --force` が止められた（11:42）。\n" : "なし\n"}\n## リポジトリ\n\n### den\n\n- #1052 の PR を出し、レビューの指摘を 2 件直した。\n`;
  async function answer(tool, input) {
    if (tool === "list_reports") {
      // __rpFailOlder の間は、古い日の読み足し（before）を失敗させる
      if (input.before && window.__rpFailOlder) throw { code: "tool_error", message: "読めませんでした" };
      const today = dayOf(0);
      const all = window.__rpDays;
      const months = [...new Set(all.map((d) => d.day.slice(0, 7)))];
      const picked = all.filter((d) => (!input.month || d.day.startsWith(`${input.month}-`)) && (!input.before || d.day < input.before));
      const limit = input.limit ?? 20;
      return structuredClone({ today, months, days: picked.slice(0, limit), more: picked.length > limit });
    }
    if (tool === "get_report") {
      for (const d of window.__rpDays) {
        if (d.daily && d.daily.name === input.name) return { name: input.name, kind: "daily", day: d.day, text: DAILY(d.day, d.daily.summary) };
        const f = d.flashes.find((x) => x.name === input.name);
        if (f) return { name: input.name, kind: "flash", day: d.day, text: FLASH(d.day, f) };
        const r = d.reporters.find((x) => x.name === input.name);
        if (r) return { name: input.name, kind: "reporter", day: d.day, text: CUSTOM(d.day, r) };
      }
      throw { code: "tool_error", message: "ありません" };
    }
    throw { code: "tool_error", message: `${tool} は使わない` };
  }
  const install = window.__installDen;
  window.__installDen = (den) => install({
    ...den,
    call(tool, input, signal) {
      if (!TOOLS.includes(tool)) return den.call(tool, input, signal);
      window.__rpCalls.push({ tool, input });
      return answer(tool, input);
    },
  });
}

/** 撮る幅。444 は見本と同じ（1 列）、883 はペインを並べてドロワーを重ねる幅、1440 は大きな画面（0.875 倍、ドロワーを並べる）。 */
const SIZES = [
  { width: 444, height: 858, options: { deviceScaleFactor: 2 } },
  { width: 883, height: 727, options: { screen: { width: 883, height: 852 }, deviceScaleFactor: 2, hasTouch: false } },
  { width: 1440, height: 960, options: { screen: { width: 1440, height: 960 }, deviceScaleFactor: 2, hasTouch: false } },
];
/** 撮る幅の一覧（shots.mjs が幅ごとに分けて同時に撮る）。 */
export const REPORT_WIDTHS = SIZES.map((s) => s.width);

/**
 * レポートの画面を撮って確かめる。scene は人格を出す場面（scenes.mjs の normalScene）、addStub は場面の代用品の den を入れる関数。
 * width の幅だけを撮る。違う点を出し、1 つでもあれば false を返す。
 */
export async function reportShots({ browser, scene, pageOf, addStub, out, width: only }) {
  let ok = true;
  for (const size of SIZES.filter((s) => only === undefined || s.width === only)) {
    const { width, height } = size;
    const context = await browser.newContext({ viewport: { width, height }, colorScheme: "light", ...size.options });
    const page = await context.newPage();
    const errors = [];
    const wrong = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await addStub(page, { scope: scene.scope, payloads: scene.payloads, storage: scene.storage, client: scene.client }, () => page.addInitScript(fakeReport));
    await page.goto(pageOf(scene), { waitUntil: "load" });
    await page.waitForSelector("#drawer .nvitem", { state: "attached" });
    await page.evaluate(() => document.fonts.ready);
    const shoot = async (what) => {
      await page.mouse.move(0, 0);
      await page.screenshot({ path: `${out}/report-${width}-${what}.png`, animations: "disabled" });
    };
    const check = async (label, fn) => {
      try {
        await fn();
      } catch (error) {
        wrong.push(`${label}: ${error.message.split("\n")[0]}`);
      }
    };
    const docked = () => page.evaluate(() => document.documentElement.classList.contains("den-dock"));
    /** 「☰」で、レールとリポジトリの一覧を重ねて出す。 */
    const openDrawer = async () => {
      await page.click((await docked()) ? "#drawerMenu" : "#drawerBtn");
      await page.waitForSelector(".drawer.open");
      await page.waitForTimeout(300);
    };
    /** レールの「レポート」を押す。レールを並べられない幅では、先に「☰」でドロワーを開く。 */
    const openReport = async () => {
      if (!(await docked())) await openDrawer();
      await page.click("#nav-report");
      await page.waitForSelector("#rpList .rpday");
      await page.waitForTimeout(250);
    };
    /** 画面の今の様子。 */
    const look = () => page.evaluate(() => {
      const text = (el) => (el ? el.textContent.replace(/\s+/g, " ").trim() : null);
      /** 並べた部品（子の要素）の字を空白でつなぐ。 */
      const parts = (el) => (el ? [...el.children].map(text).filter(Boolean).join(" ") : null);
      const days = [...document.querySelectorAll("#rpList .rpday")].map((d) => ({
        date: text(d.querySelector(".rpdate")),
        badge: text(d.querySelector(".rpdaily .rpbadge")),
        warn: text(d.querySelector(".rpdaily .rpwarn")),
        sum: text(d.querySelector(".rpsum")),
        flashes: [...d.querySelectorAll(".rpflash")].map(parts),
        more: text(d.querySelector(".rpmore")),
      }));
      const doc = document.querySelector("#rpDoc .rpmd");
      return {
        // ドロワーで選んだ形にしている項目（レールの項目は id、リポジトリの行は短縮名）
        // レールを 2 か所に持つ幅（883 と 1440 の固定を外した形）でも、今押せる側のレール（id のある項目）だけを数える
        cur: [...document.querySelectorAll('#drawer [aria-current="page"]')].map((el) => el.id || el.dataset.navRepo).filter(Boolean).join(),
        title: text(document.querySelector("#reportHead .rtitle")),
        month: text(document.getElementById("rpMonthBtn")),
        monthHeads: [...document.querySelectorAll("#rpList .rpmonth")].map((h) => text(h)),
        days,
        list: !!document.getElementById("rpList"),
        docHead: parts(document.querySelector("#reportDocHead .rtitle")),
        back: !!document.getElementById("reportBack"),
        h1: doc ? doc.querySelectorAll("h1").length : null,
        h2: doc ? [...doc.querySelectorAll("h2")].map((h) => text(h)) : null,
        docWidth: doc ? Math.round(doc.getBoundingClientRect().width) : null,
        docCardRight: (() => {
          const card = document.getElementById("rpDoc");
          return card ? Math.round((window.innerWidth - card.getBoundingClientRect().right) / (parseFloat(getComputedStyle(document.documentElement).zoom) || 1)) : null;
        })(),
        listWidth: (() => {
          const col = document.querySelector(".rplistcol");
          return col ? Math.round(col.getBoundingClientRect().width / (parseFloat(getComputedStyle(document.documentElement).zoom) || 1)) : null;
        })(),
        status: !!document.querySelector("#statusbar *"),
        over: [document.documentElement, document.getElementById("rpList"), document.getElementById("rpDoc")].filter((el) => el && el.scrollWidth - el.clientWidth > 0).map((el) => el.id || el.tagName),
      };
    });
    const calls = () => page.evaluate(() => window.__rpCalls);

    await check("開く", async () => {
      await openReport();
      const v = await look();
      if (v.over.length) wrong.push(`横スクロール ${v.over.join(", ")}`);
      if (v.status) wrong.push("下のタブかステータスバーが残っている");
      if (v.title !== "レポート") wrong.push(`バーの見出しが違う: ${v.title}`);
      if (v.month !== "すべての月") wrong.push(`月の絞り込みの字が違う: ${v.month}`);
      // 今日は「日次のまとめは深夜にできます」と速報だけ
      const [today, y1, y2, y3] = v.days;
      if (today.badge !== null || today.sum !== "日次のまとめは深夜にできます" || JSON.stringify(today.flashes) !== JSON.stringify(["速報 0:00〜11:20", "速報 11:20〜15:40 1"])) wrong.push(`今日の分が違う: ${JSON.stringify(today)}`);
      // 前の日は、日次のまとめ（バッジと気にすべき点の数）と、その下に速報。直近 3 日は開いて並べ、4 日目からは「速報 n 本」にたたむ
      if (y1.badge !== "日次" || y1.warn !== "2" || !y1.sum?.startsWith("6 人格が動き") || y1.flashes.length !== 5 || y1.more !== null) wrong.push(`昨日の分が違う: ${JSON.stringify(y1)}`);
      // カスタムのレポーターの速報は、レポーターの名前と書いた時刻で、人格の動きの速報の間に時刻の順で並ぶ
      if (y1.flashes[1] !== "disk-usage 9:30 1" || y1.flashes[2] !== "速報 10:10〜14:30 1") wrong.push(`昨日のカスタムのレポーターの速報が違う: ${JSON.stringify(y1.flashes)}`);
      if (y2.warn !== null || y2.flashes.length !== 2) wrong.push(`2 日前の分が違う: ${JSON.stringify(y2)}`);
      if (y3.flashes.length !== 0 || y3.more !== "速報 1 本" || y3.warn !== "1") wrong.push(`3 日前の分がたたまれていない: ${JSON.stringify(y3)}`);
      if (!v.monthHeads.length) wrong.push("月が替わるところに月の見出しがない");
      if (v.monthHeads.some((h) => !/^(\d{4}年)?\d{1,2}月$/.test(h))) wrong.push(`月の見出しの字が違う: ${v.monthHeads.join()}`);
      if (v.cur !== "nav-report") wrong.push(`ドロワーで「レポート」だけを選んだ形にしていない: ${v.cur}`);
      if (width === 444) await shoot("list");
    });

    await check("たたんだ速報を開く", async () => {
      await page.click('#rpList .rpday:nth-of-type(4) [data-rp-show], #rpList [data-rp-show]');
      await page.waitForTimeout(100);
      const v = await look();
      const opened = v.days.find((d) => d.more === null && d.flashes.length === 1 && d.warn === "1");
      if (!opened) wrong.push(`「速報 1 本」を押しても開かない: ${JSON.stringify(v.days.slice(0, 5))}`);
    });

    await check("古い日を読み足せない", async () => {
      // 失敗したら自動の読み足しを止め、やり直しのボタンを出す。スクロールし直しても頼み直さない
      await page.evaluate(() => { window.__rpCalls = []; window.__rpFailOlder = true; });
      await page.$eval("#rpList", (el) => { el.scrollTop = el.scrollHeight; });
      await page.waitForSelector("[data-rp-older-retry]");
      for (const top of [0, 1e6, 0, 1e6]) {
        await page.$eval("#rpList", (el, t) => { el.scrollTop = t; }, top);
        await page.waitForTimeout(80);
      }
      const n = (await calls()).filter((c) => c.tool === "list_reports").length;
      if (n !== 1) wrong.push(`読み足しの失敗の後も頼み直した: ${n} 回`);
      if (await page.$("#toasts *")) wrong.push("読み足しの失敗で知らせを出した");
      if (width === 444) await shoot("older-failed");
    });

    await check("古い日を読み足す", async () => {
      await page.evaluate(() => { window.__rpCalls = []; window.__rpFailOlder = false; });
      await page.click("[data-rp-older-retry]");
      await page.waitForFunction(() => window.__rpCalls.some((c) => c.tool === "list_reports" && c.input.before));
      await page.waitForTimeout(200);
      const v = await look();
      if (v.days.length !== 24) wrong.push(`読み足した後の日の数が違う: ${v.days.length}`);
      if (await page.$("[data-rp-older-retry]")) wrong.push("読み足せたのにやり直しのボタンが残っている");
    });

    if (width === 444) {
      await check("1 列で中身へ移り、戻る", async () => {
        await page.$eval("#rpList", (el) => { el.scrollTop = 0; });
        await page.click("#rpList .rpday:nth-of-type(2) button.rpdaily, #rpList button.rpdaily");
        await page.waitForSelector("#rpDoc .rpmd");
        const v = await look();
        if (v.list || !v.back) wrong.push(`1 列で一覧から中身に替わらない: list=${v.list} back=${v.back}`);
        if (!/^\S*\d+月\d+日（.） 日次$/.test(v.docHead ?? "")) wrong.push(`中身のバーに日付と種類がない: ${v.docHead}`);
        if (v.h1 !== 0 || JSON.stringify(v.h2) !== JSON.stringify(["気にすべき点", "速報をまたいだ気づき", "リポジトリ"])) wrong.push(`中身の見出しが違う: h1=${v.h1} h2=${JSON.stringify(v.h2)}`);
        if (v.over.length) wrong.push(`中身で横スクロール ${v.over.join(", ")}`);
        const focused = await page.evaluate(() => document.activeElement?.id);
        if (focused !== "reportBack") wrong.push(`中身に移ったら「‹」にフォーカスしない: ${focused}`);
        await shoot("doc");
        // バーの「‹」で一覧に戻る
        await page.click("#reportBack");
        await page.waitForSelector("#rpList");
        const w = await look();
        if (!w.list || w.back) wrong.push("「‹」で一覧に戻らない");
        // 下へ読み進めた位置から中身へ移り、「‹」で戻ると、読んでいた位置に戻る
        await page.$eval("#rpList", (el) => { el.scrollTop = 900; });
        await page.waitForTimeout(100);
        const at = await page.$eval("#rpList", (el) => el.scrollTop);
        await page.evaluate(() => {
          const list = document.getElementById("rpList").getBoundingClientRect();
          [...document.querySelectorAll("#rpList button.rpdaily")].find((b) => b.getBoundingClientRect().top > list.top + 20).click();
        });
        await page.waitForSelector("#rpDoc .rpmd");
        await page.click("#reportBack");
        await page.waitForSelector("#rpList");
        await page.waitForTimeout(100);
        const back = await page.$eval("#rpList", (el) => el.scrollTop);
        if (Math.abs(back - at) > 2) wrong.push(`「‹」で戻ると一覧の位置が変わった: ${at} → ${back}`);
        await page.$eval("#rpList", (el) => { el.scrollTop = 0; });
        // ブラウザの戻るでも一覧に戻り、もう一度戻るとレポートの画面を閉じる
        await page.click("#rpList button.rpflash");
        await page.waitForSelector("#rpDoc .rpmd");
        const f = await look();
        if (!/速報 \d{1,2}:\d{2}〜\d{1,2}:\d{2}$/.test(f.docHead ?? "")) wrong.push(`速報の中身のバーに範囲がない: ${f.docHead}`);
        await shoot("flash");
        await page.goBack();
        await page.waitForSelector("#rpList");
        // 進むで中身の項目に着いたら、選んでいた速報を出し直す
        await page.goForward();
        await page.waitForSelector("#rpDoc .rpmd");
        const fw = await look();
        if (fw.docHead !== f.docHead || fw.list) wrong.push(`進むで選んでいた速報に戻らない: ${fw.docHead}（${f.docHead} のはず）`);
        // 中身を開いたまま 2 列に広げても、履歴の項目（中身の層）は残す。狭め直すと中身に戻る
        await page.setViewportSize({ width: 883, height });
        await page.waitForSelector(".rpwide");
        await page.waitForTimeout(300);
        const den = await page.evaluate(() => history.state && history.state.den);
        if (den?.layer !== "reportdoc") wrong.push(`2 列に広げたら履歴の項目が変わった: ${JSON.stringify(den)}`);
        await page.setViewportSize({ width, height });
        await page.waitForSelector("#reportBack");
        await page.waitForTimeout(300);
        await page.goBack();
        await page.waitForSelector("#rpList");
        await page.goBack();
        await page.waitForFunction(() => !document.getElementById("report"));
        await page.waitForSelector("#repoBody");
      });
    } else {
      await check("一覧と中身を並べる", async () => {
        await page.$eval("#rpList", (el) => { el.scrollTop = 0; });
        await page.waitForSelector("#rpDoc .rpmd");
        const v = await look();
        if (!v.list || v.back) wrong.push(`ペインを並べる幅で一覧と中身を並べていない: list=${v.list} back=${v.back}`);
        if (v.listWidth !== 360) wrong.push(`一覧の幅が 360px でない: ${v.listWidth}`);
        // 中身のカードは右端まで伸ばし、画面の端との間はほかの列のカードと同じ 12px
        if (v.docCardRight !== 12) wrong.push(`中身のカードが右端まで伸びていない: 右の余白 ${v.docCardRight}（12 のはず）`);
        const z = await page.evaluate(() => parseFloat(getComputedStyle(document.documentElement).zoom) || 1);
        if (Math.round(v.docWidth / z) > 760) wrong.push(`本文が 760px を超える: ${v.docWidth}`);
        // 何も選んでいなければ、一番新しい日次のまとめを出す
        if (!/日次$/.test(v.docHead ?? "")) wrong.push(`はじめに日次のまとめを出していない: ${v.docHead}`);
        const cur = await page.$eval("#rpList [aria-current=\"true\"]", (el) => el.classList.contains("rpdaily")).catch(() => false);
        if (!cur) wrong.push("出している日次のまとめの行を選んだ形にしていない");
        await shoot("wide");
        if (width === 1440) {
          await page.emulateMedia({ colorScheme: "dark" });
          await shoot("wide-dark");
          await page.emulateMedia({ colorScheme: "light" });
        }
        // 速報を押すと、右の中身が替わる（一覧はそのまま）
        await page.click("#rpList button.rpflash");
        await page.waitForFunction(() => /速報/.test(document.querySelector("#reportDocHead .rtitle")?.textContent ?? ""));
        if (!(await look()).list) wrong.push("速報を押したら一覧が消えた");
      });

      await check("月で絞り込む", async () => {
        await page.click("#rpMonthBtn");
        await page.waitForSelector("#rpMonthMenu:not([hidden])");
        const items = await page.$$eval("#rpMonthMenu button", (els) => els.map((el) => el.textContent.trim()));
        if (items[0] !== "すべての月" || !items.slice(1).every((t) => /^\d{4}年\d{1,2}月$/.test(t)) || items.length < 3) wrong.push(`月のメニューの項目が違う: ${items.join()}`);
        if (width === 883) await shoot("month");
        await page.evaluate(() => { window.__rpCalls = []; });
        await page.click("#rpMonthMenu button:nth-child(3)");
        await page.waitForFunction(() => window.__rpCalls.some((c) => c.tool === "list_reports" && c.input.month));
        await page.waitForTimeout(200);
        const c = await calls();
        const month = c.find((x) => x.tool === "list_reports").input.month;
        const v = await look();
        if (!v.days.every((d) => d.date && d.date.includes(`${Number(month.slice(5))}月`))) wrong.push(`絞り込んだ月の日だけになっていない: ${month} ${v.days.map((d) => d.date).join()}`);
        if (v.monthHeads.length) wrong.push("絞り込んだのに月の見出しがある");
        if (!v.month?.endsWith(`${Number(month.slice(5))}月`)) wrong.push(`ボタンの字が選んだ月でない: ${v.month}`);
        // Esc で閉じる
        await page.click("#rpMonthBtn");
        await page.keyboard.press("Escape");
        if (!(await page.$eval("#rpMonthMenu", (m) => m.hidden))) wrong.push("Esc で月のメニューが閉じない");
      });
    }

    // 設定の画面には「☰」がないので、ドロワーを並べる幅でだけ起きる
    if (width === 1440) await check("設定の画面の上から「レポート」で戻る", async () => {
      if (!(await page.$("#report"))) await openReport();
      // レポートの上に設定の画面（保存とバックアップ）を開き、レールの「レポート」を押すと、設定の画面を閉じてレポートを見せる
      await page.click("#acctbtn");
      await page.waitForSelector("#acctmenu:not([hidden])");
      await page.click("#openStore");
      await page.waitForSelector("#store");
      await openReport();
      await page.waitForFunction(() => !document.getElementById("store")&& !!document.getElementById("report"));
      const v = await look();
      if (v.cur !== "nav-report") wrong.push("設定の画面から戻っても「レポート」を選んだ形にしていない");
      if (!(await docked()) && (await page.$(".drawer.open"))) wrong.push("設定の画面から戻ってもドロワーが開いたまま");
      // 戻るで、設定の画面に戻らない（重ねた項目は外した）。もう一度戻るとレポートの画面を閉じる
      await page.goBack();
      await page.waitForTimeout(300);
      if (await page.$("#store")) wrong.push("戻るで設定の画面がまた開いた");
    });

    if (width !== 1440) {
      await check("進むでドロワーを開いた項目に着く", async () => {
        // レポートの画面を開き、その上でドロワーを開いてから戻る。進むでドロワーを開いた項目に着いたら、ドロワーを開いたままにする
        if (await page.$(".drawer.open")) {
          await page.keyboard.press("Escape");
          await page.waitForTimeout(300);
        }
        if (!(await page.$("#report"))) await openReport();
        await openDrawer();
        await page.goBack();
        await page.waitForFunction(() => !document.querySelector(".drawer.open"));
        await page.goBack();
        await page.waitForFunction(() => !document.getElementById("report"));
        await page.goForward();
        await page.waitForSelector("#report");
        await page.goForward();
        await page.waitForTimeout(400);
        if (!(await page.$(".drawer.open"))) wrong.push("進むでドロワーを開いた項目に着いても、ドロワーが開かない");
        if (!(await page.$("#report"))) wrong.push("進むでドロワーを開いた項目に着いたら、レポートの画面が閉じた");
      });
    }

    await check("カスタムのレポーターの速報を開く", async () => {
      if (await page.$(".drawer.open")) {
        await page.keyboard.press("Escape");
        await page.waitForTimeout(300);
      }
      if (!(await page.$("#report"))) await openReport();
      if (await page.$("#reportBack")) await page.click("#reportBack");
      // 月で絞り込んでいたら、すべての月に戻す（昨日の分を出す）
      if ((await look()).month !== "すべての月") {
        await page.click("#rpMonthBtn");
        await page.waitForSelector("#rpMonthMenu:not([hidden])");
        await page.click('#rpMonthMenu button[data-rp-month=""]');
      }
      await page.waitForSelector("#rpList button.rpcustom");
      await page.$eval("#rpList", (el) => { el.scrollTop = 0; });
      await page.click("#rpList button.rpcustom");
      await page.waitForFunction(() => /disk-usage/.test(document.querySelector("#reportDocHead .rtitle")?.textContent ?? "") && !!document.querySelector("#rpDoc .rpmd"));
      const v = await look();
      if (!/速報 disk-usage 9:30$/.test(v.docHead ?? "")) wrong.push(`カスタムのレポーターの速報の中身のバーが違う: ${v.docHead}`);
      if (v.h1 !== 0 || JSON.stringify(v.h2) !== JSON.stringify(["気にすべき点"])) wrong.push(`カスタムのレポーターの速報の見出しが違う: h1=${v.h1} h2=${JSON.stringify(v.h2)}`);
      if (v.over.length) wrong.push(`横スクロール ${v.over.join(", ")}`);
      if (width !== 883) await shoot("custom");
      if (width === 444) {
        await page.click("#reportBack");
        await page.waitForSelector("#rpList");
      }
    });

    /** den から応答がないときの通知が 1 つだけ、画面の下に浮かび、下のタブに重ならないか。 */
    const banner = async (where) => {
      const v = await page.evaluate(() => {
        const all = document.querySelectorAll(".vbanner .banner");
        const b = all[0]?.getBoundingClientRect();
        const tab = document.querySelector(".statusbar > .sb:not(.away)")?.getBoundingClientRect();
        return { n: all.length, low: b ? Math.round(innerHeight - b.bottom) : null, over: b && tab ? Math.round(b.bottom - tab.top) : null, text: all[0]?.textContent.replace(/\s+/g, " ").trim() };
      });
      if (v.n !== 1) wrong.push(`${where}: 通知が 1 つでない: ${v.n}`);
      if (v.low === null || v.low < 0 || v.low > 120) wrong.push(`${where}: 通知が画面の下に浮いていない: 下から ${v.low}px`);
      if (v.over !== null && v.over > 0) wrong.push(`${where}: 通知が下のタブに重なる: ${v.over}px`);
      if (!/^den から応答がありません。表示は.+の状態です。 ?読み直す$/.test(v.text ?? "")) wrong.push(`${where}: 通知の文が違う: ${v.text}`);
    };

    /** den の応答を止めて通知が出るのを待ち、fn を呼ぶ。終わったら（失敗しても）応答を戻し、通知が消えるのを待つ。 */
    const silent = async (fn) => {
      try {
        await page.evaluate(() => window.__sseSilent(true));
        await page.waitForSelector(".vbanner .banner", { timeout: 15000 });
        await page.waitForTimeout(300);
        await fn();
      } finally {
        await page.evaluate(() => window.__sseSilent(false));
        await page.waitForSelector(".vbanner", { state: "detached", timeout: 15000 }).catch(() => wrong.push("応答を戻しても通知が消えない"));
      }
    };

    // ホームとレポートの画面でも、応答がないときの通知を画面の下に浮かべる（#1309）
    if (width !== 1440) await check("応答がないときの通知（レポート）", async () => {
      if (await page.$(".drawer.open")) {
        await page.keyboard.press("Escape");
        await page.waitForTimeout(300);
      }
      if (!(await page.$("#report"))) await openReport();
      await silent(async () => {
        await banner("レポート");
        await shoot("down");
      });
    });

    await check("ホームで閉じる", async () => {
      if (!(await page.$("#report"))) await openReport();
      if (!(await docked()) && !(await page.$(".drawer.open"))) await openDrawer();
      await page.click("#nav-home");
      await page.waitForFunction(() => !document.getElementById("report"));
      const v = await look();
      if (v.cur !== "nav-home") wrong.push(`閉じても「ホーム」を選んだ形にならない: ${v.cur}`);
    });

    if (width !== 1440) await check("応答がないときの通知（ホーム）", async () => {
      if (await page.$(".drawer.open")) {
        await page.keyboard.press("Escape");
        await page.waitForTimeout(300);
      }
      // 前の確かめが途中で終わっていても、ここでホームに移ってから確かめる
      if (await page.$("#report")) {
        if (!(await docked())) await openDrawer();
        await page.click("#nav-home");
        await page.waitForFunction(() => !document.getElementById("report"));
        if (await page.$(".drawer.open")) {
          await page.keyboard.press("Escape");
          await page.waitForTimeout(300);
        }
      }
      await silent(async () => {
        await banner("ホーム");
        await shoot("home-down");
      });
    });

    const fine = errors.length === 0 && wrong.length === 0;
    if (!fine) ok = false;
    console.log(`${fine ? "ok  " : "FAIL"} report-${width}${wrong.length ? ` ${wrong.join("; ")}` : ""}${errors.length ? ` エラー: ${errors.join("; ")}` : ""}`);
    await context.close();
  }
  return ok;
}
