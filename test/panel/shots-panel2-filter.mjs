// コンソール（console/。#1343）のフィルターの画面（#1358。console/FilterView.tsx）を撮って確かめる。jobs.mjs から呼ぶ。
// 場面は supportScene（カスタムフィルターのバーの「🛟 サポート」も確かめる）と、フィルターのツールの代用品（shots-filter.mjs の fakeFilters とそのデータ）。/r/<短縮名> を開き、
// 設定のメニューからフィルターの画面を開いて操作し、形ごとに撮る。要素は、クラスの名前でなく id・data-testid・role で探す。
// 画像は filter-<幅>-<明暗>-<形>.png。
//   444・1440（明暗とも）: open（カスタムフィルター）・std（標準フィルター）・log（ログフィルター）。std と log は、途中（-mid）と一番下（-end）までスクロールした形も
//   444（明暗とも）: down（つながらないときの帯。保存の段の 12px 上）・failed（作り直しの外れ）・std-open（行を開いた）・std-search（キーワードで探した）・log-learning（覚えている間）
// 標準とログのフィルターは、バーの下がまとめて 1 つのスクロールになっているかを、どの大きさでも測る（scrolled）。
// ほかに確かめること（444 の明るい画面。履歴の積み方は 1440 の明るい画面。historyChecks）:
//   - 保存・標準フィルターのスイッチ・ログフィルターのスイッチを素早く 2 度押しても 1 回だけ送る。den が返さなくても、時間切れで錠が外れて押せるようになる
//   - 一度読めた内容は、読み直しに失敗しても出したまま、den の答えの文で知らせる。初めの読み込みに失敗したら、den の答えの文と「読み直す」を出し、読み直している間は「読み込んでいます…」
//   - ログフィルターの Bash の行からカスタムフィルターへ移り、「‹」で戻ると、探す欄の語とスクロールを残す。「‹」で閉じると、設定の画面の層を外す
import { forwardUntil } from "./clock.mjs";
import { CUSTOM, ENTRIES, IDLE, LOG_TOOLS, fakeFilters } from "./shots-filter.mjs";

/** 撮る大きさ（明暗とも）。 */
const SIZES = [
  { width: 444, height: 858, options: { deviceScaleFactor: 2 } },
  { width: 1440, height: 960, options: { screen: { width: 1440, height: 960 }, deviceScaleFactor: 2, hasTouch: false } },
];
export const PANEL2_FILTER_SIZES = ["light", "dark"].flatMap((colorScheme) => SIZES.map((s) => ({ ...s, colorScheme })));

/** つながらないときの帯。 */
const BANNER = "[data-banner] [role=status]";

/** トーストに出ている文。 */
const toasts = (page) => page.evaluate(() => [...document.querySelectorAll("[role=region][aria-label=操作の結果] [role=alertdialog]")].map((el) => el.textContent.trim()).join(" / "));

/**
 * ブラウザの中で動く、読み込みと送るのを止めたり断ったりする代用品。fakeFilters の前に入れる（fakeFilters の答えを包む）。
 * window.__readFail[tool] があれば、その読み込みをその失敗で断る。window.__hold[tool] を立てている間は、そのツールを返さない（__release(tool) で返す。返さなければ止めたまま）。
 */
function holdFilters() {
  window.__readFail = {};
  window.__hold = {};
  const waits = {};
  window.__release = (tool) => {
    window.__hold[tool] = false;
    for (const f of waits[tool] ?? []) f();
    waits[tool] = [];
  };
  const install = window.__installDen;
  window.__installDen = (den) => install({
    ...den,
    async call(tool, input, signal) {
      if (window.__readFail[tool]) {
        window.__lfCalls?.push({ tool, input });
        throw structuredClone(window.__readFail[tool]);
      }
      if (window.__hold[tool]) {
        // 止めている間も呼んだ数に入れる。返すときは、代用品が残し直すので消す
        const held = { tool, input };
        window.__lfCalls?.push(held);
        const drop = () => window.__lfCalls?.splice(window.__lfCalls.indexOf(held), 1);
        await new Promise((resolve, reject) => {
          (waits[tool] ??= []).push(resolve);
          signal?.addEventListener("abort", () => reject(signal.reason), { once: true });
        });
        drop();
      }
      return den.call(tool, input, signal);
    },
  });
}

/** den からの変化の通知（/api/events）を、window.__refuse の間は 503 で断る（den に届かない。shots-panel2.mjs の offline と同じ）。 */
function refuseEvents() {
  const inner = window.fetch;
  window.__refuse = false;
  window.fetch = (input, init) => {
    const url = new URL(typeof input === "string" ? input : input.url, location.href);
    if (window.__refuse && url.pathname === "/api/events") return Promise.resolve(new Response(JSON.stringify({ error: "unavailable", message: "止めています" }), { status: 503, headers: { "Content-Type": "application/json" } }));
    return inner(input, init);
  };
}

/** 1 つの大きさを撮って確かめる。違う点を出し、1 つでもあれば false を返す。 */
export async function panel2FilterShots({ browser, scene, origin, addStub, out, shot, size }) {
  const { width, height, colorScheme, options } = size;
  const phone = width === 444;
  const wrong = [];
  const errors = [];
  const name = (what) => `filter-${width}-${colorScheme}-${what}.png`;
  const context = await browser.newContext({ viewport: { width, height }, colorScheme, ...options });
  const page = await context.newPage();
  page.on("pageerror", (error) => errors.push(error.message));
  await page.addInitScript(({ text, idle, entries, tools }) => {
    window.__lf = { text, toml: true, build: idle };
    window.__sf = { entries, off: ["create-assign"], off_error: null };
    window.__lg = { tools, learned_at: Date.now() - 3 * 86_400_000, learning: false };
  }, { text: CUSTOM, idle: IDLE, entries: ENTRIES, tools: LOG_TOOLS });
  await addStub(page, { scope: scene.scope, payloads: structuredClone(scene.payloads), storage: scene.storage, client: scene.client }, async () => {
    // 包む順は、後から入れた方が内側（受けた den を包んで渡す）。止める代用品が、フィルターの代用品より先に呼びを受ける
    await page.addInitScript(holdFilters);
    await page.addInitScript(fakeFilters);
  });
  await page.addInitScript(refuseEvents);
  let last = null;
  const shoot = async (what) => {
    await page.mouse.move(width - 5, 5);
    await page.evaluate(() => document.fonts.ready);
    await page.waitForTimeout(150);
    await shot(page, name(what));
    last = what;
  };
  const docked = () => page.evaluate(() => document.documentElement.classList.contains("den-dock"));
  /** 設定のメニューの項目 id を押す。並べられない幅では、先に「☰」でドロワーを開く。 */
  const pick = async (id) => {
    if (!(await docked())) {
      await page.click("#drawerBtn");
      await page.waitForFunction(() => getComputedStyle(document.getElementById("navRepos")).visibility === "visible");
      await page.waitForTimeout(350);
    }
    await page.click("#acctbtn");
    await page.waitForSelector("#acctmenu:not([hidden])");
    await page.click(`#${id}`);
  };
  const gone = (id) => page.waitForFunction((i) => !document.getElementById(i), id, { timeout: 5000 });
  const openCustom = async () => {
    await pick("openFilter");
    await page.waitForSelector("#lfText");
    await page.waitForTimeout(300);
  };
  const openLog = async () => {
    await pick("openLogFilter");
    await page.waitForSelector("#lgBody [data-lg-name]");
    await page.waitForTimeout(300);
  };
  /** 一覧の箱 body を途中と一番下までスクロールして撮り、探す欄 find が流れ、添え書き note が最後のカードの 12px 下・箱の下端の 16px 上にあり、箱が画面の下端まであるかを測る。終わったら上に戻す。 */
  const scrolled = async (what, body, find, note) => {
    await page.evaluate((b) => { document.getElementById(b).scrollTop = 200; }, body);
    await shoot(`${what}-mid`);
    await page.evaluate((b) => { const el = document.getElementById(b); el.scrollTop = el.scrollHeight; }, body);
    await shoot(`${what}-end`);
    const m = await page.evaluate(([b, q, n]) => {
      const el = document.getElementById(b);
      const box = el.getBoundingClientRect();
      const text = document.createRange();
      text.selectNodeContents(document.getElementById(n));
      const t = text.getBoundingClientRect();
      const cards = el.querySelectorAll("[data-testid=filter-card]");
      // 1440 は大きな画面の倍率が掛かるので、箱の倍率で割って CSS の px に戻す
      const k = box.height / el.offsetHeight;
      return {
        hidden: document.getElementById(q).getBoundingClientRect().bottom <= box.top,
        above: Math.round((t.top - cards[cards.length - 1].getBoundingClientRect().bottom) / k),
        below: Math.round((box.bottom - t.bottom) / k),
        rest: Math.round(innerHeight - box.bottom),
      };
    }, [body, find, note]);
    if (!m.hidden || Math.abs(m.above - 12) > 1 || Math.abs(m.below - 16) > 1 || Math.abs(m.rest) > 1) wrong.push(`${what} の一番下の並びが違う: ${JSON.stringify(m)}`);
    await page.evaluate((b) => { document.getElementById(b).scrollTop = 0; }, body);
  };
  const calls = (tool) => page.evaluate((t) => window.__lfCalls.filter((x) => x.tool === t).map((x) => x.input), tool);
  try {
    await page.goto(`${origin}/r/${scene.scope}`, { waitUntil: "load" });
    await page.waitForFunction(() => document.querySelectorAll("#navRepos [data-nav-repo]").length > 0);
    await page.waitForTimeout(300);
    // 1440 は大きな画面（html の den-large）で撮る
    const large = await page.evaluate(() => document.documentElement.classList.contains("den-large"));
    if (large !== !phone) wrong.push(`大きな画面の倍率が${large ? "付いている" : "付いていない"}`);

    // カスタムフィルター
    await openCustom();
    await shoot("open");
    const f = await page.evaluate(() => document.activeElement?.id);
    if (f !== "lfBack") wrong.push(`開いたら「‹」にフォーカスしない: ${f}`);
    if (await page.$("#statusbar")) wrong.push("フィルターの画面で下のタブを出す");
    // バーの右端に「🛟 サポート」
    if (!(await page.$("[data-testid=filter-head] #supportOpen"))) wrong.push("カスタムフィルターのバーに「🛟 サポート」がない");
    if (phone) {
      // つながらないときの帯。変化の通知を断って出し、保存の段の 12px 上に浮かべる
      await page.evaluate(() => { window.__refuse = true; window.__sseDrop(); });
      if (!(await forwardUntil(page, BANNER))) throw new Error("つながらないときの帯が出ない");
      await page.waitForTimeout(400);
      await shoot("down");
      await page.evaluate(() => { window.__refuse = false; });
      await page.click(`${BANNER} button`);
      await page.waitForSelector(BANNER, { state: "detached", timeout: 20000 }).catch(() => wrong.push("読み直しても帯が消えない"));
      // 作り直しの外れ。開き直して読む
      await page.evaluate(() => {
        window.__lf.build = { state: "failed", started_at: Date.now() - 3 * 60_000, finished_at: Date.now(), error: null, failures: [{ line: 21, lines: 1, text: "「polar でエージェントを起こした」になるはずが、記録にならない" }] };
      });
      await page.click("#lfBack");
      await gone("logFilter");
      await page.waitForTimeout(200);
      await openCustom();
      await page.waitForSelector("#lfMiss");
      await shoot("failed");
      await page.click("[data-lf-line='21']");
      const sel = await page.evaluate(() => ({ at: document.getElementById("lfText").selectionStart, focused: document.activeElement?.id, value: document.getElementById("lfText").value }));
      const want = sel.value.split("\n").slice(0, 20).reduce((n, l) => n + l.length + 1, 0);
      if (sel.focused !== "lfText" || sel.at !== want) wrong.push(`「21 行」を押しても 21 行目に移らない ${JSON.stringify({ at: sel.at, want, focused: sel.focused })}`);
      await page.evaluate((idle) => { window.__lf.build = idle; }, IDLE);
    }

    // 標準フィルター
    await page.click("#lfStd");
    await page.waitForSelector("#sfBody [data-sf-key]");
    await page.waitForTimeout(300);
    await shoot("std");
    await scrolled("std", "sfBody", "sfQuery", "sfRo");
    if (phone) {
      await page.click('[data-sf-row="0//issue-create"]');
      await page.waitForTimeout(200);
      await shoot("std-open");
      await page.click('[data-sf-row="0//issue-create"]');
      await page.fill("#sfQuery", "docker");
      await page.waitForTimeout(200);
      await shoot("std-search");
      await page.fill("#sfQuery", "");
    }
    // 「‹」で戻ってカスタムフィルター、もう 1 回で閉じる
    await page.click("#sfBack");
    await page.waitForSelector("#lfText");
    await page.waitForTimeout(200);
    await page.click("#lfBack");
    await gone("logFilter");
    await page.waitForTimeout(300);
    const st = await page.evaluate(() => history.state);
    if (st?.settings) wrong.push(`「‹」で閉じても設定の画面の層が残る: ${JSON.stringify(st)}`);

    // ログフィルター
    await openLog();
    await shoot("log");
    await scrolled("log", "lgBody", "lgQuery", "lgRo");
    if (phone) {
      await page.evaluate(() => { window.__lg = { ...window.__lg, learned_at: Date.now() + 17.5 * 3_600_000, learning: true }; });
      await page.click("#lgBack");
      await gone("lgFilter");
      await page.waitForTimeout(200);
      await openLog();
      await shoot("log-learning");
      await page.evaluate(() => { window.__lg = { ...window.__lg, learned_at: Date.now() - 3_600_000, learning: false }; });
    }

    if (phone && colorScheme === "light") await newChecks(page, wrong, calls);
    // 履歴の積み方は、一覧をフィルターの画面に重ねられる 1440 で確かめる（444 はバーに「☰」がない）
    if (!phone && colorScheme === "light") await historyChecks(page, wrong, `${origin}/r/${scene.scope}?view=issues`, origin, pick);
  } catch (error) {
    await page.screenshot({ path: `${out}/${name("stuck")}` }).catch(() => {});
    wrong.push(`${last ?? "開く"} の後: ${error.message.split("\n")[0]}`);
  }
  const bad = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth).catch(() => 0);
  if (bad > 0) wrong.push(`横スクロール ${bad}px`);
  await context.close();
  const fine = errors.length === 0 && wrong.length === 0;
  console.log(`${fine ? "ok  " : "FAIL"} filter-${width}-${colorScheme}${wrong.length ? ` ${wrong.join("; ")}` : ""}${errors.length ? ` エラー: ${errors.join("; ")}` : ""}`);
  return fine;
}

/** 操作の確かめ（444 の明るい画面）。ログフィルターを開いた形から始める。 */
async function newChecks(page, wrong, calls) {
  const wait = (fn, arg, label, timeout = 3000) => page.waitForFunction(fn, arg, { timeout }).catch(() => wrong.push(label));

  // ログフィルターのスイッチを素早く 2 度押しても 1 回だけ送る。送っている間は、どのスイッチも送らない
  await page.evaluate(() => { window.__hold.set_log_filter = true; });
  await page.locator('[data-lg-switch="Glob"]').dblclick();
  await page.click('[data-lg-switch="Grep"]');
  await page.waitForTimeout(200);
  const lg = await calls("set_log_filter");
  if (JSON.stringify(lg) !== JSON.stringify([{ name: "Glob", choice: "on" }])) wrong.push(`ログフィルターのスイッチの送り方が違う: ${JSON.stringify(lg)}`);
  await page.evaluate(() => window.__release("set_log_filter"));
  await wait(() => document.querySelector('[data-lg-name="Glob"] input').checked && !!document.querySelector('[data-lg-reset="Glob"]'), null, "ON にした Glob に「既定に戻す」が出ない");
  await page.click('[data-lg-reset="Glob"]');
  await wait(() => !document.querySelector('[data-lg-name="Glob"] input').checked && !document.querySelector('[data-lg-reset="Glob"]'), null, "既定に戻しても Glob が戻らない");
  // ON のまま押せない SendMessage は送らない
  await page.click('[data-lg-name="SendMessage"] label', { force: true, timeout: 1000 }).catch(() => {});
  if ((await calls("set_log_filter")).length !== 2) wrong.push("SendMessage を切り替えた");

  // Bash の行からカスタムフィルターへ移り、「‹」で戻ると、探す欄の語とスクロールを残す
  await page.fill("#lgQuery", "a");
  await page.waitForTimeout(100);
  // 押す行が隠れていると、押すときに撮影の道具がスクロールして位置がずれる。行が箱の上端の 8px 下に見える所までスクロールしてから押す。
  // 比べるのは、スクロールの量でなく行の見えている位置（戻って読み直すと「学習中…」の行が消え、見えている行を動かさないように、ブラウザがその分だけ量を減らす）
  const at = () => page.evaluate(() => {
    const b = document.getElementById("lgBody");
    return { q: document.getElementById("lgQuery").value, top: b.scrollTop, row: document.querySelector("[data-lg-cmd]").getBoundingClientRect().top - b.getBoundingClientRect().top };
  });
  await page.evaluate((by) => { document.getElementById("lgBody").scrollTop += by; }, (await at()).row - 8);
  const left = await at();
  if (!(left.top > 0)) wrong.push("ログフィルターがスクロールしないので、戻ったときの位置を確かめられない");
  await page.click("[data-lg-cmd]");
  await page.waitForSelector("#lfText");
  await page.waitForTimeout(200);
  await page.click("#lfBack");
  await page.waitForSelector("#lgBody [data-lg-name]");
  await page.waitForTimeout(200);
  const back = await at();
  if (back.q !== "a" || Math.abs(back.row - left.row) > 1) wrong.push(`ログフィルターに戻ると語かスクロールが替わる: ${JSON.stringify(back)}（${JSON.stringify(left)} のはず）`);
  await page.fill("#lgQuery", "");

  // カスタムフィルター。保存を素早く 2 度押しても 1 回だけ送る。den が返さなくても、時間切れで錠が外れ、結果を確かめられない旨を出して押せるようになる
  await page.click("[data-lg-cmd]");
  await page.waitForSelector("#lfText");
  await page.focus("#lfText");
  await page.keyboard.press("Control+End");
  await page.keyboard.type("# 足した");
  await page.evaluate(() => { window.__hold.save_custom_filter = true; });
  await page.locator("#lfSave").dblclick();
  await page.waitForTimeout(200);
  if ((await calls("save_custom_filter")).length !== 1) wrong.push(`保存を 2 度押すと ${(await calls("save_custom_filter")).length} 回送る`);
  await wait(() => document.getElementById("lfBusy")?.textContent.includes("保存しています"), null, "保存している間の文が出ない");
  // 時間切れは、ページの時計を進めて待つ
  if (!(await forwardUntil(page, () => document.getElementById("lfSaveErr")?.textContent === "保存の結果を確かめられませんでした。den に届くかを確かめてください" && !document.getElementById("lfSave").disabled))) wrong.push("返らない保存が時間切れで外れない");
  await page.evaluate(() => { window.__hold.save_custom_filter = false; });
  // 断られたら、den の答えの文を出す
  await page.evaluate(() => { window.__lfSaveFail = { code: "tool_error", message: "filter.md を書けません", result: { error: "conflict", message: "filter.md を書けません" } }; });
  await page.click("#lfSave");
  await wait(() => document.getElementById("lfSaveErr")?.textContent === "filter.md を書けません", null, "断られた保存の文が den の答えでない");
  await page.evaluate(() => { window.__lfSaveFail = null; });
  await page.click("#lfSave");
  await wait(() => document.getElementById("lfBusy")?.textContent.includes("作り直しています"), null, "保存しても作り直しの文が出ない");
  await page.evaluate((text) => { window.__lf = { ...window.__lf, text, build: { state: "idle", started_at: null, finished_at: null, failures: [], error: null } }; }, (await page.evaluate(() => window.__lf.text)));

  // 標準フィルター。スイッチを素早く 2 度押しても 1 回だけ送る
  await page.click("#lfStd");
  await page.waitForSelector("#sfBody [data-sf-key]");
  await page.evaluate(() => { window.__hold.set_filter_off = true; });
  await page.locator('[data-sf-key="0//push"] label').dblclick();
  await page.click('[data-sf-key="0//pr-merge"] label');
  await page.waitForTimeout(200);
  const sf = await calls("set_filter_off");
  if (JSON.stringify(sf) !== JSON.stringify([{ id: "push", off: true }])) wrong.push(`標準フィルターのスイッチの送り方が違う: ${JSON.stringify(sf)}`);
  await page.evaluate(() => window.__release("set_filter_off"));
  await wait(() => !document.querySelector('[data-sf-key="0//push"] input').checked, null, "標準フィルターのスイッチが替わらない");
  await page.click('[data-sf-key="0//push"] label');
  await wait(() => document.querySelector('[data-sf-key="0//push"] input').checked, null, "標準フィルターのスイッチが戻らない");
  // 切り替えを断られたら、den の答えの文を知らせる
  await page.evaluate(() => { window.__sfFail = { code: "tool_error", message: "command.switch を書けません", result: { error: "conflict", message: "command.switch を書けません" } }; });
  await page.click('[data-sf-key="0//push"] label');
  await wait(() => document.querySelector("[role=region][aria-label=操作の結果]")?.textContent.includes("command.switch を書けません"), null, "断られた切り替えを知らせない");
  await page.evaluate(() => { window.__sfFail = null; });

  // 一度読めた内容は、読み直しに失敗しても出したまま、den の答えの文で知らせる
  await page.evaluate(() => { window.__readFail.get_custom_filter = { code: "tool_error", message: "filter.md を読めません", result: { error: "internal", message: "filter.md を読めません" } }; });
  await page.click("#sfBack");
  await page.waitForSelector("#lfText");
  await wait(() => document.querySelector("[data-testid=filter-error]")?.textContent.includes("filter.md を読めません"), null, "読み直しの失敗を den の答えの文で知らせない");
  if (!(await page.$("#lfText"))) wrong.push("読み直しに失敗したら入力欄を消す");
  await page.evaluate(() => { window.__readFail.get_custom_filter = null; });
  await page.locator("[data-testid=filter-error] button").dblclick();
  await wait(() => !document.querySelector("[data-testid=filter-error]"), null, "読み直しても失敗の知らせが消えない");

  // 初めの読み込みに失敗したら、den の答えの文と「読み直す」。読み直している間は「読み込んでいます…」
  // カスタムフィルターはログフィルターの Bash の行から開いたので、「‹」でログフィルターに戻り、もう 1 回で閉じる
  await page.click("#lfBack");
  await page.waitForSelector("#lgBack");
  await page.click("#lgBack");
  await page.waitForFunction(() => !document.getElementById("lgFilter"));
  await page.waitForTimeout(200);
  await page.evaluate(() => { window.__readFail.list_log_filter = { code: "tool_error", message: "log.switch を読めません", result: { error: "internal", message: "log.switch を読めません" } }; });
  await page.evaluate(() => { const b = document.getElementById("drawerBtn"); if (b) b.click(); });
  await page.waitForTimeout(350);
  await page.click("#acctbtn");
  await page.click("#openLogFilter");
  await wait(() => document.querySelector("[data-testid=filter-error]")?.textContent.includes("log.switch を読めません") && !document.querySelector("#lgBody [data-lg-name]"), null, "初めの読み込みの失敗を den の答えの文で出さない");
  await page.evaluate(() => { window.__readFail.list_log_filter = null; window.__hold.list_log_filter = true; });
  await page.click("[data-testid=filter-error] button");
  await wait(() => !document.querySelector("[data-testid=filter-error]") && document.getElementById("lgBody")?.textContent.includes("読み込んでいます…"), null, "読み直している間に「読み込んでいます…」を出さない");
  await page.evaluate(() => window.__release("list_log_filter"));
  await wait(() => !!document.querySelector("#lgBody [data-lg-name]"), null, "読み直してもログフィルターが出ない");
  const t = await toasts(page);
  if (t && !t.includes("command.switch")) wrong.push(`思わない知らせ: ${t}`);
}

/**
 * 設定の画面の層（history.ts の settings・sdepth・sunder）での積み方と、打ちかけの残し方。home はリポジトリのイシューの画面のアドレス、pick は設定のメニューの項目を押す。
 * - カスタム→標準→「‹」で、戻る 1 回で開く前の表示に戻る（カスタムフィルターを 2 つ積まない）
 * - 重ねた一覧を読み直しても、積んだ下の画面の印を落とさない。重ねた一覧からほかの表示へ移って戻っても、フィルターの画面を開き直さない
 * - レールで今の表示を押すと、積まずに閉じる
 * - ほかの設定の画面やレールで移った後に開き直すと、打ちかけの続きから書ける。「‹」で閉じたら捨てる
 * - リポジトリのないアドレスで開いたフィルターの画面は、先頭のリポジトリに移っても閉じない
 */
async function historyChecks(page, wrong, home, origin, pick) {
  const state = () => page.evaluate(() => ({
    custom: !!document.getElementById("logFilter"), std: !!document.getElementById("stdFilter"), log: !!document.getElementById("lgFilter"), store: !!document.getElementById("store"),
    at: location.pathname + location.search, st: history.state, n: history.length,
  }));
  const until = (fn, what, arg = null) => page.waitForFunction(fn, arg, { timeout: 3000 }).then(() => true, async () => (wrong.push(`${what}: ${JSON.stringify(await state())}`), false));
  const closed = () => !document.getElementById("logFilter") && !document.getElementById("stdFilter") && !document.getElementById("lgFilter") && !history.state?.settings;
  const start = async (href) => {
    await page.goto(href, { waitUntil: "load" });
    await page.waitForFunction(() => document.querySelectorAll("#navRepos [data-nav-repo]").length > 0);
    await page.waitForTimeout(300);
  };
  const openStd = async () => {
    await pick("openFilter");
    await page.waitForSelector("#lfText");
    await page.click("#lfStd");
    await page.waitForSelector("#sfBody [data-sf-key]");
  };
  /** 一覧を重ねる。固定して並べていれば、外して閉じてから、もう 1 度押して重ねる。 */
  const drawer = async () => {
    await page.click("#drawerMenu");
    await page.waitForTimeout(400);
    if (!(await page.evaluate(() => history.state?.layer === "drawer"))) {
      await page.click("#drawerMenu");
      await page.waitForTimeout(400);
    }
    return until(() => history.state?.layer === "drawer", "フィルターの画面に一覧を重ねられない");
  };
  try {
    // カスタム→標準→「‹」で、戻る 1 回で開く前の表示に戻る
    await start(home);
    await openStd();
    await page.click("#sfBack");
    if (await until(() => !!document.getElementById("lfText") && history.state?.settings === "custom" && !history.state?.sunder, "標準フィルターの「‹」でカスタムフィルターに戻らない")) {
      await page.goBack();
      await until(closed, "カスタム→標準→「‹」の後の戻る 1 回で、開く前の表示に戻らない");
    }

    // 重ねた一覧を読み直しても、積んだ下の画面の印（sunder）を落とさない
    await openStd();
    if (await drawer()) {
      await page.reload({ waitUntil: "load" });
      await page.waitForSelector("#sfBody [data-sf-key]");
      if (await until(() => !history.state?.layer && history.state?.settings === "std" && history.state?.sunder === "custom", "重ねた一覧を読み直すと、積んだ下の画面の印を落とす")) {
        await page.click("#sfBack");
        await until(() => !!document.getElementById("lfText") && history.state?.settings === "custom", "読み直した後の標準フィルターの「‹」で、カスタムフィルターに戻らない");
        await page.click("#lfBack");
        await until(closed, "読み直した後のカスタムフィルターの「‹」で閉じない");
      }
    }

    // 重ねた一覧からほかの表示へ移って戻っても、フィルターの画面を開き直さない
    await openStd();
    if (await drawer()) {
      await page.click("#nav-home");
      if (await until(() => new URLSearchParams(location.search).get("view") === "home" && !document.getElementById("stdFilter"), "重ねた一覧からホームへ移れない")) {
        await page.goBack();
        await page.waitForTimeout(500);
        await until(() => !document.getElementById("logFilter") && !document.getElementById("stdFilter") && !history.state?.settings && new URLSearchParams(location.search).get("view") === "issues", "ホームから戻ると、フィルターの画面を開き直すか、開く前の表示に戻らない");
      }
    }

    // レールで今の表示を押すと、積まずに閉じる（戻る数だけ戻るので、進むでフィルターの画面に着く。積んでいたら進めない）
    await openStd();
    if (await drawer()) {
      await page.click("#nav-issues");
      if (await until(closed, "レールで今の表示を押しても、フィルターの画面を閉じない")) {
        await page.goForward();
        if (await until(() => !!document.getElementById("lfText") && history.state?.settings === "custom", "レールで今の表示を押すと、閉じずに履歴に積む")) {
          await page.goBack();
          await until(closed, "進んだカスタムフィルターから戻ると、閉じない");
        }
      }
    }

    // ほかの設定の画面やレールで移った後に開き直すと、打ちかけの続きから書ける。「‹」で閉じたら捨てる
    const type = async () => {
      await pick("openFilter");
      await page.waitForSelector("#lfText");
      await page.focus("#lfText");
      await page.keyboard.press("Control+End");
      await page.keyboard.type("# 残す");
    };
    const kept = () => !!document.getElementById("lfText")?.value.endsWith("# 残す");
    await type();
    await pick("openStore");
    await page.waitForSelector("#store");
    await pick("openFilter");
    await until(kept, "保存とバックアップの画面から開き直すと、打ちかけを捨てる");
    await page.click("#nav-home");
    await page.waitForFunction(() => !document.getElementById("logFilter"));
    await pick("openFilter");
    await until(kept, "レールでホームに移った後に開き直すと、打ちかけを捨てる");
    await page.click("#lfBack");
    await page.waitForFunction(() => !document.getElementById("logFilter"));
    await pick("openFilter");
    await page.waitForSelector("#lfText");
    await page.waitForTimeout(300);
    if (await page.evaluate(() => document.getElementById("lfText").value.includes("# 残す"))) wrong.push("「‹」で閉じても、打ちかけを残す");

    // 残した打ちかけは、開き直して読んだ filter.md が違えば捨てる。ログフィルターへ移ったら捨てる
    await type();
    await pick("openStore");
    await page.waitForSelector("#store");
    const changed = await page.evaluate(() => (window.__lf = { ...window.__lf, text: `${window.__lf.text}# 別の画面で書いた\n` }).text);
    await pick("openFilter");
    await until((t) => document.getElementById("lfText")?.value === t, "filter.md が替わっても、残した古い打ちかけを出す", changed);
    await page.focus("#lfText");
    await page.keyboard.press("Control+End");
    await page.keyboard.type("# 残す");
    await pick("openLogFilter");
    await page.waitForSelector("#lgBody [data-lg-name]");
    await pick("openFilter");
    await until((t) => document.getElementById("lfText")?.value === t, "ログフィルターへ移っても、打ちかけを捨てない", changed);

    // 積んだ標準フィルターに一覧を重ねてコマンドフィルターを選ぶと、標準フィルターと一覧の分だけ戻る（カスタムフィルターを 2 つ積まない）
    // （メニューでログフィルターの上に積んだカスタムフィルターなので、「‹」でログフィルターに戻り、もう 1 回で閉じる）
    await page.click("#lfBack");
    await page.waitForSelector("#lgBack");
    await page.click("#lgBack");
    await page.waitForFunction(() => !document.getElementById("lgFilter"));
    await openStd();
    if (await drawer()) {
      await pick("openFilter");
      if (await until(() => !!document.getElementById("lfText") && history.state?.settings === "custom" && !history.state?.sunder && !history.state?.layer, "一覧を重ねた標準フィルターからコマンドフィルターを選ぶと、下のカスタムフィルターに戻らない")) {
        await page.goBack();
        await until(closed, "一覧を重ねた標準フィルターからコマンドフィルターを選んだ後の戻る 1 回で、開く前の表示に戻らない");
      }
    }

    // 標準フィルターへの初めての移りで、list_filters を 1 回だけ送る
    const reads = () => page.evaluate(() => window.__lfCalls.filter((x) => x.tool === "list_filters").length);
    const r0 = await reads();
    await openStd();
    await page.waitForTimeout(500);
    if ((await reads()) - r0 !== 1) wrong.push(`標準フィルターへの初めての移りで、list_filters を ${(await reads()) - r0} 回送る`);
    await page.click("#sfBack");
    await page.waitForSelector("#lfText");
    await page.click("#lfBack");
    await page.waitForFunction(() => !document.getElementById("logFilter"));

    // ログフィルターの上に積んだカスタムフィルターから、メニューでログフィルターを選ぶと開き直す（探す欄の語を残さない）
    await pick("openLogFilter");
    await page.waitForSelector("#lgBody [data-lg-name]");
    await page.fill("#lgQuery", "a");
    await page.click("[data-lg-cmd]");
    await page.waitForSelector("#lfText");
    await pick("openLogFilter");
    await until(() => document.getElementById("lgQuery")?.value === "" && !!document.querySelector("#lgBody [data-lg-name]"), "カスタムフィルターからメニューでログフィルターを選ぶと、前の探す欄の語を残す");
    await page.click("#lgBack");
    await page.waitForFunction(() => !document.getElementById("lgFilter"));

    // 保存を送っている間に閉じて開き直しても、2 度目を送らず、送っている様子を出し、終わったら作り直しの様子を出す
    const saves = () => page.evaluate(() => window.__lfCalls.filter((x) => x.tool === "save_custom_filter").length);
    await type();
    const s0 = await saves();
    await page.evaluate(() => { window.__lfSaveHold = true; });
    await page.click("#lfSave");
    await page.click("#lfBack");
    await page.waitForFunction(() => !document.getElementById("logFilter"));
    await pick("openFilter");
    await page.waitForSelector("#lfText");
    await until(() => document.getElementById("lfBusy")?.textContent.includes("保存しています") && document.getElementById("lfSave").disabled, "保存を送っている間に開き直すと、送っている様子を出さない");
    await page.click("#lfSave", { force: true, timeout: 1000 }).catch(() => {});
    if ((await saves()) - s0 !== 1) wrong.push(`保存を送っている間に開き直すと、${(await saves()) - s0} 回送る`);
    await page.evaluate(() => window.__lfSaveRelease());
    await until(() => document.getElementById("lfBusy")?.textContent.includes("作り直しています"), "保存を送っている間に開き直した画面に、作り直しの様子が出ない");
    await page.evaluate((idle) => { window.__lf = { ...window.__lf, build: idle }; }, { state: "idle", started_at: null, finished_at: null, failures: [], error: null });
    await page.click("#lfBack");
    await page.waitForFunction(() => !document.getElementById("logFilter"));

    // リポジトリのないアドレスで開いたフィルターの画面は、先頭のリポジトリに移っても閉じない
    await page.goto(`${origin}/?view=issues`, { waitUntil: "load" });
    await page.evaluate(() => history.replaceState({ settings: "log", sdepth: 0 }, "", location.pathname + location.search));
    await page.reload({ waitUntil: "load" });
    await until(() => location.pathname.includes("/r/") && history.state?.settings === "log" && !!document.querySelector("#lgBody [data-lg-name]"), "リポジトリのないアドレスから先頭のリポジトリに移ると、ログフィルターを閉じる");
  } catch (error) {
    wrong.push(`履歴: ${error.message.split("\n").slice(0, 2).join(" ")} ${JSON.stringify(await state().catch(() => null))}`);
  }
}
