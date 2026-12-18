// リポジトリの画面のメンバーの列（/r/<短縮名>?view=members。panel/view-members.js。#1159）を撮って確かめる。shots.mjs から呼ぶ。
// 場面は scenes.mjs の membersScene。大きさと明暗は shots-rail.mjs の RAIL_SIZES。画像は members-<幅>-<明暗>-<場面>.png。
//   cols（開いた形）・back（さかのぼった形）・menu（デザインの人格のメニューとモデルのサブメニュー）・merge（メインのマージ権のメニュー）・filter（絞り込みのメニュー。444px は人格のメニューのサブメニュー）・filtered（絞り込んだ形）・end（右の端まで送った形）
//   444px は 1 人ずつ出す形（oneShots。#1162）: cols（メイン）・swipe（隣のデザインへ払っている途中）・back（さかのぼった形）・tab（タブで調査担当に移った形）・wait（待っている増やし）・empty（記録のない人格）・add（タブを右端まで送り、「＋」が見える形）・menu・merge・filter・filtered
//   883px のライトだけ: long（長いリポジトリ名を「…」で省いた形）
//   1440px だけ: wco（右上にウィンドウの操作ボタンがある形）・down（den から応答がない通知と、操作ボタン、ステータスバー）・solo（メインだけ記録が画面より長い形）
import { midSwipe } from "./swipe.mjs";

/**
 * ページの中で、列ごとに点線（.gline）の中央の高さ（CSS の px）を測る。lead は動かしている列のセレクタで、その列の一番上に見えている点線を基準にする。
 * lead がなければ（開いたとき）、ずれの一番小さい列を lead とみなす。返すのは、基準の点線の key（k）と高さ（y）、その点線の列ごとのずれの一番大きいもの（gap）、
 * 点線の並びが全部の列で同じか（same）、点線の数（n）、一番新しい記録の下端が見えている所より下にある列の数（hidden）。
 */
export const lineLook = (lead = null) => {
  const z = document.documentElement.currentCSSZoom ?? 1;
  const flows = [...document.querySelectorAll("#mcols .mflow")];
  const top = Math.min(...flows.map((el) => el.getBoundingClientRect().top));
  const cols = flows.map((el) => [...el.querySelectorAll(".gline")].map((li) => { const r = li.getBoundingClientRect(); return { k: li.dataset.k, y: (r.top + r.bottom) / 2 }; }));
  const keys = cols.map((c) => c.map((l) => l.k).join());
  const looks = cols.filter((_, i) => !lead || flows[i].closest(lead)).map((c) => {
    const n = c.findIndex((l) => l.y >= top - 0.5 * z);
    const ys = cols.map((o) => o[n]?.y ?? NaN);
    return { k: c[n]?.k, y: (c[n]?.y - top) / z, gap: (Math.max(...ys) - Math.min(...ys)) / z };
  }).filter((l) => !Number.isNaN(l.gap)).sort((a, b) => a.gap - b.gap);
  return {
    k: looks[0]?.k, y: looks[0]?.y, gap: looks[0]?.gap ?? Infinity, same: new Set(keys).size === 1, n: cols[0].length,
    hidden: flows.filter((el) => { const last = el.querySelector(".stream > li:last-child"); return last && last.getBoundingClientRect().bottom > el.getBoundingClientRect().bottom + 1; }).length,
  };
};

/** ページの中で、列ごとに、中身の下端から見えている所の下端までの距離（CSS の px）を測る。 */
export const tailLook = () => [...document.querySelectorAll("#mcols .mflow")].map((el) => {
  const last = el.querySelector(".mbody").lastElementChild;
  return (el.getBoundingClientRect().bottom - last.getBoundingClientRect().bottom) / (document.documentElement.currentCSSZoom ?? 1);
});

/**
 * ページの中で、1 人ずつ出す形の見え方を読む（#1162）。on は画面の左端に来ている人格の名前、tab は選ばれているタブの名前、shown はそのタブが見えているか、
 * stamp は見えている所の中央に一番近い点線 { k, y（流れの上端からの高さ） }、lines は点線ごとの高さ、low は一番新しい項目の下端からタブの上端まで、lows は列ごとの、一番新しい所までの残り。
 */
export const oneLook = () => {
  const box = (el) => el.getBoundingClientRect();
  const col = [...document.querySelectorAll("#mcols > .mcol")].find((c) => Math.abs(box(c).left) < 1);
  const bar = document.getElementById("memberTabs"), tab = bar?.querySelector('[aria-selected="true"]');
  const flow = col?.querySelector(".mflow"), mid = flow && box(flow).top + flow.clientHeight / 2;
  const marks = flow ? [...flow.querySelectorAll(".gline")].map((li) => ({ k: li.dataset.k, y: (box(li).top + box(li).bottom) / 2 })) : [];
  const near = marks.sort((a, b) => Math.abs(a.y - mid) - Math.abs(b.y - mid))[0];
  return {
    on: col?.getAttribute("aria-label") ?? null,
    tab: tab?.textContent.trim().replace(/（.*）$/, "") ?? null,
    shown: !!tab && box(tab).left >= box(bar).left - 1 && box(tab).right <= box(bar).right + 1,
    stamp: near ? { k: near.k, y: near.y - box(flow).top } : null,
    lines: Object.fromEntries(marks.map((m) => [m.k, m.y - box(flow).top])),
    low: flow && bar ? box(bar).top - box(flow.querySelector(".mbody").lastElementChild.matches(".none") ? flow.querySelector(".none") : flow.querySelector(".stream > li:last-child")).bottom : null,
    lows: [...document.querySelectorAll("#mcols .mflow")].map((el) => el.scrollHeight - el.clientHeight - el.scrollTop),
  };
};

/** 「＋」を押すと担当を増やすシートが開き、閉じるとフォーカスが「＋」に戻るか（#1196）。 */
async function addSheet(page, wrong) {
  await page.click("#memberAdd");
  await page.waitForSelector("#splitSheet #splitForm");
  await page.keyboard.press("Escape");
  await page.waitForSelector("#splitSheet", { state: "detached" });
  await page.waitForTimeout(100);
  const focused = await page.evaluate(() => document.activeElement?.id);
  if (focused !== "memberAdd") wrong.push(`担当を増やすシートを閉じた後、「＋」にフォーカスが戻らない: ${focused}`);
}

/** 1 人ずつ出す形（444px。#1162）を撮って確かめる。 */
async function oneShots({ page, scene, shoot, check, onTop, wrong }) {
  const same = (what, got, want) => { if (JSON.stringify(got) !== JSON.stringify(want)) wrong.push(`${what}が違う: ${JSON.stringify(got)}`); };
  const names = scene.columns.slice(1);
  const go = async (id) => {
    await page.click(`[data-member-tab="${id}"]`);
    await page.waitForTimeout(900);
    return page.evaluate(oneLook);
  };
  /** 出している列の、点線ごとの、その下の出来事の文。 */
  const under = (id) => page.$$eval(`[data-member="${id}"] .stream > li`, (els) => els.reduce((all, li) => {
    if (li.matches(".gline")) all.push([li.textContent.trim().replace(/^.* /, "")]);
    else if (li.matches(".gev")) all.at(-1)?.push(li.textContent.trim());
    return all;
  }, []).slice(-3).map((l) => l.slice(1)));

  await check("1 人ずつ", async () => {
    const v = await page.evaluate(() => ({
      names: [...document.querySelectorAll("#mcols > .mcol")].map((c) => c.getAttribute("aria-label")),
      heads: [...document.querySelectorAll("#mcols > .mcol .mhead h2")].map((h) => h.textContent.replace(/\s+|（.*）/g, "")),
      tabs: [...document.querySelectorAll("#memberTabs [role=tab]")].map((b) => [b.textContent.trim().replace(/（.*）$/, ""), b.firstElementChild.className]),
      widths: [...document.querySelectorAll("#mcols > .mcol")].every((c) => c.offsetWidth === document.getElementById("mcols").clientWidth),
      shared: document.querySelectorAll(".mlog, .mtail").length,
      menus: document.querySelectorAll("#mcols .mhead > .bmenu").length,
      menuIn: document.getElementById("drawerBtn")?.closest(".mcol")?.getAttribute("aria-label"),
      wide: [...document.querySelectorAll(".mflow")].filter((el) => el.scrollWidth > el.clientWidth).length,
      page: document.documentElement.scrollWidth > document.documentElement.clientWidth,
      ids: [...document.querySelectorAll("[id]")].map((el) => el.id).filter((id, i, all) => all.indexOf(id) !== i),
    }));
    same("列の並び", v.names, names);
    same("見出し（メインだけリポジトリの絵文字と名前）", v.heads, ["🦊den", ...names.slice(1)]);
    same("タブ", v.tabs, names.map((n) => [n, n === "ドキュメント" ? "zspin" : `dot ${n === "テスト" ? "offline" : "online"}`]));
    same("列の幅が画面の幅か、出来事の列と余白の数", [v.widths, v.shared], [true, 0]);
    same("☰ の数と、id を付けた列", [v.menus, v.menuIn], [names.length, "メイン"]);
    same("横にあふれる列とページ", [v.wide, v.page], [0, false]);
    same("重なった id", v.ids, []);
    same("点線の下の出来事", await under("den"), [["PR #95 がマージされた", "issue #51 が閉じられた"], ["den を v1.42.0 に更新した", "PR #98 の CI が通った"], ["PR #99 が開かれた"]]);
    const l = await page.evaluate(oneLook);
    same("開いたときの人格とタブ", [l.on, l.tab, l.shown], ["メイン", "メイン", true]);
    if (!(l.low >= 4 && l.low <= 24)) wrong.push(`一番新しい記録がタブのすぐ上にない: ${l.low}px`);
    await shoot("cols");
  });

  // 払っている途中。メインとデザインの列の間に 10px の地（#1273）
  await check("払っている途中", () => midSwipe(page, "#mcols", () => shoot("swipe"), wrong));

  await check("人格を替える", async () => {
    const l = await go("den--調査担当");
    same("タブで移った先", [l.on, l.tab, l.shown], ["調査担当", "調査担当", true]);
    if (!(l.low >= 4 && l.low <= 24)) wrong.push(`移った先で、一番新しい記録がタブのすぐ上にない: ${l.low}px`);
    same("☰ の id を付けた列", await page.evaluate(() => document.getElementById("drawerBtn")?.closest(".mcol")?.getAttribute("aria-label")), "調査担当");
    await shoot("tab");
    await go("den--ドキュメント");
    same("待っている人格の文", await page.textContent("#wait-den--ドキュメント .none"), "デザイン の日記を待っています");
    await shoot("wait");
    await go("den--テスト");
    same("記録のない人格の文", await page.textContent('[data-col="den--テスト"] .none'), "まだ記録がありません。");
    await shoot("empty");
    await go("den");
  });

  // 「＋」はタブと一緒に横へ送り、右端まで送ると見える
  await check("タブの右端の「＋」", async () => {
    const right = () => page.evaluate(() => document.getElementById("memberTabs").getBoundingClientRect().right - document.getElementById("memberAdd").getBoundingClientRect().right);
    const was = await right();
    await page.$eval("#memberTabs", (el) => { el.scrollLeft = el.scrollWidth; });
    await page.waitForTimeout(100);
    const end = await right();
    if (was >= 0 || end < 0 || end > 8) wrong.push(`「＋」がタブと一緒に横へ動かないか、右端に来ない: ${was} → ${end}`);
    await shoot("add");
    await addSheet(page, wrong);
    same("シートを開け閉めした後の人格", (await page.evaluate(oneLook)).on, "メイン");
  });

  await check("時刻を保つ", async () => {
    await page.$eval('[data-col="den"] .mflow', (el) => { el.scrollTop -= 1000; });
    await page.waitForTimeout(500);
    const was = await page.evaluate(oneLook);
    await shoot("back");
    const there = await go("den--調査担当");
    const near = (what, l) => { if (!(Math.abs(l.lines[was.stamp?.k] - was.stamp?.y) <= 1)) wrong.push(`${what}、見ていた時刻のあたりにない: ${JSON.stringify([was.stamp, l.lines[was.stamp?.k]])}`); };
    near("移った先で", there);
    near("戻ると", await go("den"));
    await page.$eval('[data-col="den"] .mflow', (el) => { el.scrollTop = el.scrollHeight; });
    await page.waitForTimeout(500);
    same("一番下まで戻したときの、列ごとの残り", (await page.evaluate(oneLook)).lows.map(Math.round), names.map(() => 0));
  });

  await check("マージ権のメニュー", async () => {
    await page.click("#mergePick-den");
    await page.waitForSelector("#mergeMenu");
    await page.waitForTimeout(100);
    if (!(await onTop("mergeMenu"))) wrong.push("マージ権のメニューが隠れている");
    await shoot("merge");
    await page.keyboard.press("Escape");
  });

  await check("人格のメニュー", async () => {
    await go("den--デザイン");
    await page.click('[id="personaPick-den--デザイン"]');
    await page.waitForSelector("#personaMenu");
    await page.click("#pact-model");
    await page.waitForSelector("#modelMenu:not([hidden])");
    await page.waitForTimeout(100);
    if (!(await onTop("modelMenu"))) wrong.push("モデルのサブメニューが隠れている");
    await shoot("menu");
    await page.keyboard.press("Escape");
    await page.keyboard.press("Escape");
  });

  // 絞り込みは、出しているどの人格のメニューからでも開けて、全部の人格と、点線の下の出来事に効く
  await check("絞り込み", async () => {
    const name = () => page.$eval("#pact-feed .pmv", (el) => el.textContent);
    const open = async (id) => {
      await page.click(`[id="personaPick-${id}"]`);
      await page.waitForSelector("#personaMenu");
      await page.click("#pact-feed");
      await page.waitForSelector("#feedMenu:not([hidden])");
      await page.waitForTimeout(100);
    };
    const close = async () => {
      await page.keyboard.press("Escape");
      await page.waitForSelector("#feedMenu", { state: "hidden" });
      if (!(await page.isVisible("#personaMenu"))) wrong.push("Esc で、サブメニューより先に人格のメニューが閉じる");
      await page.keyboard.press("Escape");
      await page.waitForSelector("#personaMenu", { state: "detached" });
    };
    const rest = () => page.$$eval("#mcols .stream > li:not(.gline):not(.q)", (els) => els.length);
    await open("den--デザイン");
    same("絞り込みの行の上の行", await page.$eval("#pact-feed", (el) => el.previousElementSibling.id), "pact-model");
    if (!(await onTop("feedMenu"))) wrong.push("絞り込みのメニューが隠れているか、画面からはみ出す");
    same("絞り込みのメニューの並び", await page.$$eval("#feedMenu > *", (els) => els.map((el) => (el.matches("button") ? el.textContent : el.getAttribute("role")))), ["選択解除", "全選択", "separator", "group"]);
    await shoot("filter");
    await page.click("#feedNone");
    await page.waitForTimeout(300);
    same("何も選ばないときの、絞り込みの名前と残る行の数（質問のカードのほか）", [await name(), await rest()], ["なし", 0]);
    same("何も選ばないときのメインの文", await page.textContent('[data-col="den"] .none'), "選んだタグの記録はありません");
    await close();
    await go("den");
    await open("den");
    same("別の人格のメニューの絞り込みの名前", await name(), "なし");
    for (const tag of ["den", "talk"]) await page.click(`#feedTag-${tag}`);
    await page.waitForTimeout(800);
    same("2 つ選んだときの絞り込みの名前", await name(), "タグ 2");
    await close();
    same("絞り込んだときの点線の下の出来事", (await under("den")).flat(), ["den を v1.42.0 に更新した"]);
    await shoot("filtered");
    await open("den");
    await page.click("#feedAll");
    same("全選択の後の絞り込みの名前", await name(), "すべて");
    await close();
  });
}

/** メンバーの列を撮って確かめる。違う点を出し、1 つでもあれば false を返す。 */
export async function memberShots({ browser, scene, origin, addStub, out, size }) {
  const { width, height, colorScheme, options } = size;
  const context = await browser.newContext({ viewport: { width, height }, colorScheme, ...options });
  const page = await context.newPage();
  const errors = [];
  const wrong = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await addStub(page, { scope: scene.scope, payloads: scene.payloads });
  const shoot = async (what) => {
    await page.mouse.move(width - 5, height - 5);
    await page.screenshot({ path: `${out}/members-${width}-${colorScheme}-${what}.png`, animations: "disabled" });
  };
  const check = async (label, fn) => {
    try {
      await fn();
    } catch (error) {
      wrong.push(`${label}: ${error.message.split("\n")[0]}`);
    }
  };
  /** メニュー（id）の四隅が、ほかのものに隠れず画面の中にあるか。 */
  const onTop = (id) => page.evaluate((id) => {
    const menu = document.getElementById(id);
    const r = menu.getBoundingClientRect();
    return [[r.left + 8, r.top + 8], [r.right - 8, r.top + 8], [r.left + 8, r.bottom - 8], [r.right - 8, r.bottom - 8]].every(([x, y]) => menu.contains(document.elementFromPoint(x, y)));
  }, id);

  await page.goto(`${origin}/r/den?view=members`, { waitUntil: "load" });
  await page.waitForSelector("#mcols .q");
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(300);

  const finish = async () => {
    const fine = errors.length === 0 && wrong.length === 0;
    console.log(`${fine ? "ok  " : "FAIL"} members-${width}-${colorScheme}${wrong.length ? ` ${wrong.join("; ")}` : ""}${errors.length ? ` エラー: ${errors.join("; ")}` : ""}`);
    await context.close();
    return fine;
  };
  if (width === 444) {
    await oneShots({ page, scene, shoot, check, onTop, wrong });
    return finish();
  }

  await check("列", async () => {
    const v = await page.evaluate(() => {
      const cols = [...document.querySelectorAll(".mcol")];
      const text = (el) => el?.textContent.trim() ?? null;
      return {
        names: cols.map((c) => c.getAttribute("aria-label")),
        states: cols.map((c) => c.querySelector(".mhead .dot")?.className ?? (c.querySelector(".mhead .zspin") ? "wait" : null)),
        feed: text(document.querySelector(".mlog #feedPick .bpl")),
        merges: cols.map((c) => { const b = c.querySelector(".bpick:not(#feedPick)"); return b && `${text(b.querySelector(".bpl")) ?? ""}${text(b.querySelector(".mcount")) ?? ""}`; }),
        wait: text(document.querySelector("#wait-den--ドキュメント .none")),
        empty: text(document.querySelector('[data-col="den--テスト"] .none')),
        head: text(document.querySelector(".mlog .mhead h1")),
        menu: !!document.getElementById("drawerBtn"),
        all: (() => { const b = document.querySelector(".bpick.mode-all"), probe = document.body.appendChild(Object.assign(document.createElement("i"), { style: "background: var(--accent)" })); const same = getComputedStyle(b).backgroundColor === getComputedStyle(probe).backgroundColor; probe.remove(); return [same, ...[b, ...b.querySelectorAll("svg")].map((el) => getComputedStyle(el).color === "rgb(255, 255, 255)")].every(Boolean); })(),
        strips: document.querySelectorAll(".mstrip").length,
        full: cols.filter((c) => { const r = c.getBoundingClientRect(), box = document.getElementById("mcols").getBoundingClientRect(); return r.left >= box.left - 1 && r.right <= box.right + 1; }).length,
        bars: document.querySelectorAll("#repoBody .rhead").length,
        log: [...document.querySelectorAll(".mlog .ev")].slice(-6).map(text),
        stamps: [...document.querySelectorAll(".mcol")].map((c) => [...c.querySelectorAll(".gline")].map(text)),
        question: !!document.querySelector('[data-col="den--デザイン"] .q'),
        times: document.querySelectorAll(".mflow .btime").length,
        lines: [...document.querySelectorAll(".mflow .sep")].filter((s) => parseFloat(getComputedStyle(s).borderTopWidth) > 0).length,
        peers: [...document.querySelectorAll('[data-col="den"] .sep')].map(text),
        miss: [...document.querySelectorAll(".bmiss")].map(text),
        wide: [...document.querySelectorAll(".mflow")].filter((el) => el.scrollWidth > el.clientWidth).length,
        page: document.documentElement.scrollWidth > document.documentElement.clientWidth,
        log_w: cols[0].offsetWidth, col: cols[1].offsetWidth, tail: document.querySelector(".mtail").offsetWidth,
        ids: [...document.querySelectorAll("[id]")].map((el) => el.id).filter((id, i, all) => all.indexOf(id) !== i),
      };
    });
    const same = (what, got, want) => { if (JSON.stringify(got) !== JSON.stringify(want)) wrong.push(`${what}が違う: ${JSON.stringify(got)}`); };
    same("列の並び", v.names, scene.columns);
    same("状態の丸", v.states, [null, "dot online", "dot online", "wait", "dot online", "dot online", "dot offline"]);
    same("マージ権", v.merges, [null, "2", "なし", null, "1", "すべて", "なし"]);
    same("出来事の列の見出しの絞り込み", v.feed, "すべて");
    same("出来事の列の見出し（☰、上のバー）", [v.head.endsWith("den"), v.menu, v.bars], [true, false, 0]);
    same("「すべて」のマージ権のボタンが --accent の地に白か、見出しの下の帯の数", [v.all, v.strips], [true, 0]);
    if (v.full < 2) wrong.push(`初めから全体が見える列が 2 つない: ${v.full}`);
    same("出来事の列の記録", v.log, ["issue #55 が開かれた", "PR #95 がマージされた", "issue #51 が閉じられた", "den を v1.42.0 に更新した", "PR #98 の CI が通った", "PR #99 が開かれた"]);
    same("点線の時刻（「今日」は付けない）のうち、形が違うもの", v.stamps[0].filter((s) => !/^(昨日 |(\d+\/)?\d+\/\d+ )?\d+:\d\d$/.test(s)), []);
    same("出来事の列と点線の時刻が違う列の数", v.stamps.filter((s) => s.join() !== v.stamps[0].join()).length, 0);
    same("待っている列", v.wait, "デザイン の日記を待っています");
    same("記録のない列", v.empty, "まだ記録がありません。"); // 点線は数えず、読み切るまで読み足す
    same("質問のカード", v.question, true);
    same("時刻と水平線の数", [v.times, v.lines], [0, 0]);
    same("メインの列の相手", v.peers, ["🦊den/レビュー", "🥪lunch", "🦊den/デザイン"]); // 点線をはさんだ所では出し直す
    same("届き方", v.miss, ["届かず"]);
    const l = await page.evaluate(lineLook);
    if (!l.same || l.n < 5 || l.gap > 1 || l.hidden) wrong.push(`開いたときの点線がそろわないか、一番新しい記録が見えていない: ${JSON.stringify(l)}`);
    if (v.log_w !== 300) wrong.push(`出来事の列の幅が 300px でない: ${v.log_w}`);
    if (v.wide || v.page) wrong.push(`横にあふれる: 列 ${v.wide}、ページ ${v.page}`);
    if (v.tail !== v.col / 2) wrong.push(`右の余白が列の半分でない: ${v.tail} / ${v.col}`);
    same("重なった id", v.ids, []);
    await shoot("cols");
  });

  await check("さかのぼる", async () => {
    await page.$eval('[data-col="den"] .mflow', (el) => { el.scrollTop -= 700; });
    await page.waitForTimeout(800);
    const l = await page.evaluate(lineLook, '[data-col="den"]');
    if (!l.same || l.gap > 1) wrong.push(`さかのぼった後の点線がそろわない: ${JSON.stringify(l)}`);
    await shoot("back");
    await page.$eval('[data-col="den"] .mflow', (el) => { el.scrollTop = el.scrollHeight; });
    await page.waitForTimeout(800);
  });

  await check("人格のメニュー", async () => {
    await page.click('[id="personaPick-den--デザイン"]');
    await page.waitForSelector("#personaMenu");
    await page.click("#pact-model");
    await page.waitForSelector("#modelMenu:not([hidden])");
    await page.waitForTimeout(100);
    if (!(await onTop("modelMenu"))) wrong.push("モデルのサブメニューが隠れている");
    const ids = await page.$$eval("#personaMenu [data-id]", (els) => [...new Set(els.map((el) => el.dataset.id))]);
    if (ids.join() !== "den--デザイン") wrong.push(`メニューの人格が違う: ${ids.join()}`);
    await shoot("menu");
    await page.keyboard.press("Escape");
    await page.waitForSelector("#modelMenu", { state: "hidden" });
    if (!(await onTop("personaMenu"))) wrong.push("人格のメニューが隠れている");
    await page.keyboard.press("Escape");
    await page.waitForSelector("#personaMenu", { state: "detached" });
  });

  await check("マージ権のメニュー", async () => {
    await page.click("#mergePick-den");
    await page.waitForSelector("#mergeMenu");
    await page.waitForTimeout(100);
    if (!(await onTop("mergeMenu"))) wrong.push("マージ権のメニューが隠れている");
    await shoot("merge");
    await page.keyboard.press("Escape");
  });

  await check("絞り込み", async () => {
    const same = (what, got, want) => { if (JSON.stringify(got) !== JSON.stringify(want)) wrong.push(`${what}が違う: ${JSON.stringify(got)}`); };
    const name = () => page.$eval("#feedPick .bpl", (el) => el.textContent);
    // 一番新しい記録が見えている、開いたときの位置から始める
    await page.reload({ waitUntil: "load" });
    await page.waitForSelector("#mcols .q");
    await page.waitForTimeout(500);
    await page.click("#feedPick");
    await page.waitForSelector("#feedMenu:not([hidden])");
    await page.waitForTimeout(100);
    if (!(await onTop("feedMenu"))) wrong.push("絞り込みのメニューが隠れているか、画面からはみ出す");
    same("絞り込みのメニューの並び", await page.$$eval("#feedMenu > *", (els) => els.map((el) => (el.matches("button") ? el.textContent : el.getAttribute("role")))), ["選択解除", "全選択", "separator", "group"]);
    await shoot("filter");
    const lines = () => page.evaluate(lineLook);
    const was = await lines();
    await page.click("#feedNone");
    await page.waitForTimeout(300);
    same("何も選ばないときの、絞り込みの名前と残る行の数（質問のカードだけ）", [await name(), await page.$$eval("#mcols .stream > li:not(.gline)", (els) => els.map((el) => el.className.split(" ")[0]).filter((c) => c !== "q").length)], ["なし", 0]);
    for (const tag of ["den", "github", "talk"]) await page.click(`#feedTag-${tag}`);
    await page.waitForTimeout(800);
    same("3 つ選んだときの絞り込みの名前", await name(), "タグ 3");
    if (!(await page.isVisible("#feedMenu"))) wrong.push("タグを選ぶと絞り込みのメニューが閉じる");
    await page.keyboard.press("Escape");
    await page.waitForSelector("#feedMenu", { state: "hidden" });
    const l = await lines();
    if (!l.same || l.gap > 1 || l.n !== was.n) wrong.push(`絞り込んだ後の点線がそろわないか、数が変わった: ${JSON.stringify([was, l])}`);
    await shoot("filtered");
    await page.click("#feedPick");
    await page.click("#feedAll");
    same("全選択の後の絞り込みの名前", await name(), "すべて");
    await page.keyboard.press("Escape");
    await page.waitForTimeout(500);
  });

  await check("右の端", async () => {
    await page.$eval("#mcols", (el) => { el.scrollLeft = el.scrollWidth; });
    await page.waitForTimeout(100);
    const gap = await page.evaluate(() => {
      const z = document.documentElement.currentCSSZoom ?? 1;
      const right = (el) => el.getBoundingClientRect().right;
      return (right(document.getElementById("mcols")) - right([...document.querySelectorAll(".mcol")].at(-1))) / z;
    });
    // 列の幅（358px）の半分
    if (Math.abs(gap - 179) > 1) wrong.push(`右の端の余白が 179px でない: ${gap}`);
    const left = await page.evaluate(() => document.querySelector(".mlog").getBoundingClientRect().left - document.getElementById("mcols").getBoundingClientRect().left);
    // リポジトリの一覧を並べられる幅（1440px）だけ、左に固定する
    if (width === 1440 ? Math.abs(left) > 1 : left > -300) wrong.push(`出来事の列が${width === 1440 ? "左に残らない" : "一緒に横へ動かない"}: ${left}`);
    // 余白の中央の「＋」。担当を増やすシートを開き、閉じるとフォーカスが戻る
    const add = await page.evaluate(() => {
      const z = document.documentElement.currentCSSZoom ?? 1;
      const b = document.getElementById("memberAdd").getBoundingClientRect(), t = document.querySelector(".mtail").getBoundingClientRect();
      return { size: [b.width / z, b.height / z].map(Math.round), off: [b.left + b.right - t.left - t.right, b.top + b.bottom - t.top - t.bottom].map((d) => Math.abs(d / 2 / z)) };
    });
    if (add.size.join() !== "48,48" || add.off.some((d) => d > 1)) wrong.push(`「＋」が余白の中央の 48px の丸でない: ${JSON.stringify(add)}`);
    await shoot("end");
    await addSheet(page, wrong);
  });

  if (width === 883 && colorScheme === "light") {
    await check("長いリポジトリ名", async () => {
      const long = await context.newPage();
      long.on("pageerror", (error) => errors.push(error.message));
      const size = (el) => { const r = el.getBoundingClientRect(); return [Math.round(r.width), Math.round(r.height)].join("×"); };
      const was = await page.$eval("#feedPick", size);
      const wasIcon = await page.$eval(".mlog .rtitle > [aria-hidden]", size);
      const personas = scene.payloads.personas.map((p) => (p.id === "den" ? { ...p, display_name: "a-rather-long-repository-name" } : p));
      await addStub(long, { scope: scene.scope, payloads: { ...scene.payloads, personas } });
      await long.goto(`${origin}/r/den?view=members`, { waitUntil: "load" });
      await long.waitForSelector("#mcols .q");
      await long.evaluate(() => document.fonts.ready);
      await long.waitForTimeout(300);
      const v = await long.evaluate(() => {
        const head = document.querySelector(".mlog .mhead"), name = head.querySelector(".rtitle > :last-child");
        return { cut: name.scrollWidth > name.clientWidth, lines: name.getClientRects().length === 1 && name.offsetHeight < 30, over: head.scrollWidth > head.clientWidth || head.scrollHeight > head.clientHeight };
      });
      if (!v.cut || !v.lines || v.over) wrong.push(`長い名前を 1 行にして省いていないか、バーからあふれる: ${JSON.stringify(v)}`);
      const now = [await long.$eval("#feedPick", size), await long.$eval(".mlog .rtitle > [aria-hidden]", size)];
      if (now.join() !== [was, wasIcon].join()) wrong.push(`長い名前で、絞り込みのボタンか絵文字が縮む: ${[was, wasIcon].join()} → ${now.join()}`);
      await long.screenshot({ path: `${out}/members-${width}-${colorScheme}-long.png`, animations: "disabled" });
      await long.close();
    });
  }

  if (width === 1440) {
    // Windows のアプリの、右上の操作ボタン（幅 138px、高さ 33px）
    const WIN = { w: 138, h: 33 };
    const mark = (on) => page.evaluate(([on, w, h]) => {
      document.getElementById("wcoMark")?.remove();
      if (!on) return;
      const el = Object.assign(document.createElement("div"), { id: "wcoMark", textContent: "─　☐　✕" });
      el.style.cssText = `position:fixed;z-index:99;pointer-events:none;right:0;top:0;width:${w}px;height:${h}px;line-height:${h}px;text-align:center;font-size:14px;color:gray;outline:1px dashed gray;zoom:${1 / (document.documentElement.currentCSSZoom || 1)}`;
      document.body.append(el);
    }, [on, WIN.w, WIN.h]);
    /** 操作ボタンの場所（上の sat px はステータスバー）に重なる、文字か押せるもの。heads が false なら、スクロールの途中でボタンと重なってよい列の見出し（.mhead）を外す。 */
    const covered = (sat = 0, heads = true) => page.evaluate(([w, h, sat, heads]) => [...document.querySelectorAll("#repoBody button, #repoBody h1, #repoBody h2, .vbanner .banner")].filter((el) => {
      const r = el.getBoundingClientRect();
      return !el.closest(heads ? ".mflow" : ".mflow, .mhead") && r.width && r.left < innerWidth && (r.top < sat || (r.right > innerWidth - w && r.top < h));
    }).map((el) => el.id || el.className), [WIN.w, WIN.h, sat, heads]);
    /** 右端まで送り、1 フレーム待ってから、最後の列の見出しの見えているボタンと文字の右端を測る。 */
    const lastRight = async () => {
      await page.$eval("#mcols", (el) => { el.scrollLeft = el.scrollWidth; });
      await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
      return page.evaluate(() => {
        const head = [...document.querySelectorAll("#mcols .mhead")].at(-1);
        const seen = (r) => r.width > 0 && r.height > 0;
        const buttons = [...head.querySelectorAll("button")].filter((b) => getComputedStyle(b).visibility !== "hidden").map((b) => b.getBoundingClientRect()).filter(seen);
        const texts = [];
        const walk = document.createTreeWalker(head, NodeFilter.SHOW_TEXT);
        for (let n = walk.nextNode(); n; n = walk.nextNode()) {
          if (!n.textContent.trim() || getComputedStyle(n.parentElement).visibility === "hidden") continue;
          const range = document.createRange();
          range.selectNodeContents(n);
          texts.push(...[...range.getClientRects()].filter(seen));
        }
        return Math.round(Math.max(...[...buttons, ...texts].map((r) => r.right)));
      });
    };
    /** 右端まで送ると、最後の列の見出し（鍵の切り替えも）は幅 w の操作ボタンの左に収まる。 */
    const fits = async (w) => {
      const right = await lastRight();
      if (!Number.isFinite(right) || right > width - w) wrong.push(`操作ボタンの幅が ${w}px のとき、右端まで送っても最後の列の見出しがボタンにかかる: ${right}（${width - w} まで）`);
    };
    const headTop = () => page.evaluate(() => Math.round(document.querySelector(".mhead").getBoundingClientRect().top));
    const headHigh = () => page.evaluate(() => document.querySelector(".mhead").offsetHeight);

    await check("操作ボタン", async () => {
      await page.reload({ waitUntil: "load" });
      await page.waitForSelector("#mcols .q");
      await page.waitForTimeout(500);
      await page.$eval("#mcols", (el) => { el.scrollLeft = el.scrollWidth; });
      if ((await headTop()) !== 0) wrong.push("操作ボタンがないのに、列の上を空けている");
      const high = await headHigh();
      // 一番右の列の後ろの余白（--wco-r + 12px）が列の幅の半分を超える、広い操作ボタン（200px）でも、右端まで送れば最後の列の見出しが収まる
      const wide = await page.addStyleTag({ content: `:root { --tb-x: 0px; --tb-w: ${width - 200}px; }` });
      await page.waitForTimeout(200);
      await fits(200);
      await wide.evaluate((el) => el.remove());
      const style = await page.addStyleTag({ content: `:root { --tb-x: 0px; --tb-w: ${width - WIN.w}px; }` });
      await page.waitForTimeout(200);
      // 列の見出しは一覧の見出し（.nvh）と同じ高さに並べ、操作ボタンの下に来る列の見出しはボタンと重なってよい
      const rows = await page.evaluate(() => [".mhead", ".nvh"].map((s) => { const r = document.querySelector(s).getBoundingClientRect(); return [Math.round(r.top), Math.round(r.bottom)].join("-"); }));
      if ((await headTop()) !== 0 || rows[0] !== rows[1]) wrong.push(`操作ボタンがあるとき、列の見出しが一覧の見出しと同じ高さに並ばない: ${rows.join(" / ")}`);
      if ((await covered(0, false)).length) wrong.push(`操作ボタンに重なる: ${(await covered(0, false)).join()}`);
      await fits(WIN.w);
      await mark(true);
      await shoot("wco");
      // 応答がないときの通知は画面の下に浮かべ、列の見出しを下げない
      await page.evaluate(() => window.__sseSilent(true));
      await page.waitForSelector(".vbanner .banner", { timeout: 15000 });
      await page.waitForTimeout(200);
      if ((await headTop()) !== 0 || (await headHigh()) !== high) wrong.push(`通知を出したら、列の見出しが動いた: 上 ${await headTop()}・高さ ${await headHigh()}（0・${high} のはず）`);
      const low = await page.evaluate(() => innerHeight - document.querySelector(".vbanner .banner").getBoundingClientRect().bottom);
      if (low < 0 || low > 40) wrong.push(`通知が画面の下に浮いていない: 下から ${low}px`);
      await shoot("down");
      await mark(false);
      await style.evaluate((el) => el.remove());
    });

    await check("1 人だけ記録が多い", async () => {
      const solo = await context.newPage();
      solo.on("pageerror", (error) => errors.push(error.message));
      await addStub(solo, { scope: scene.scope, payloads: { ...scene.payloads, team: { den: scene.solo } } });
      await solo.goto(`${origin}/r/den?view=members`, { waitUntil: "load" });
      await solo.waitForSelector("#mcols .q");
      await solo.evaluate(() => document.fonts.ready);
      await solo.waitForTimeout(500);
      const low = await solo.evaluate(tailLook);
      if (low.some((n) => Math.abs(n - low[0]) > 1) || low[0] < 0 || low[0] > 40) wrong.push(`どの列も一番新しい記録が下に見える形でない: ${low.join()}`);
      await solo.screenshot({ path: `${out}/members-${width}-${colorScheme}-solo.png`, animations: "disabled" });
    });
  }

  return finish();
}
