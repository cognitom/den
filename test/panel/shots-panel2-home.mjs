// コンソール（console/。#1343）のホーム（#1348）を、場面ごとに撮って確かめる。jobs.mjs から呼ぶ。
// 代用品の den（fake-den.mjs の fakeTransport と shots-home.mjs の homeStub・homeData）でホーム（/）を開き、
// タイムラインを読み終えるまで下へ送ってから一番上に戻して撮る。1 列で issue の列を見る場面は、下のタブでその列に替えてから撮る。
// 撮った後に、場面ごとの操作（質問に答える、届いた記録を足す、記録の詳細を開く、マージ権のスイッチ、横に払う）を確かめる。
// 画像は home-<場面>-<幅>-<明暗>.png。1440 は大きな画面（html の den-large。0.875 倍）で撮る。
import { fakeTransport } from "./fake-den.mjs";
import { SCENES_NOW } from "./scenes.mjs";
import { HOME_SIZES, homeData, homeDiffData, homeMergeData, homePendingData, homeStub } from "./shots-home.mjs";
import { cardSwipe, liftDetached, twoSwipes } from "./swipe.mjs";

const MIN = 60_000;
/** 撮る大きさ。1440・883・852・444 を暗い画面で、1440・444 を明るい画面でも。 */
export const PANEL2_HOME_SIZES = HOME_SIZES.filter((s) => s.colorScheme === "dark" || s.width === 1440 || s.width === 444);
/** 場面を撮る大きさ。all の場面は 4 つの幅を明暗とも、widths の場面はその幅だけ。 */
export const panel2HomeSizes = (scene) => {
  const s = PANEL2_HOME_SCENES[scene];
  return (s.all ? HOME_SIZES : PANEL2_HOME_SIZES).filter((x) => !s.widths || s.widths.includes(x.width));
};

/** 質問・承認・連絡のカードが並ぶ場面。 */
function kindsData(now) {
  const data = homeData(now, false, false, true);
  const q = (n, persona, ago, text, choices, extra = {}) => ({
    id: `#q${n}`, persona, text, choices, recommend: null, state: "waiting", answer: null, reason: null,
    created_at: now - ago * MIN, asked_at: now - ago * MIN, updated_at: now - ago * MIN, answered_at: null, ...extra,
  });
  data.questions = [
    q(33, "den--バグ", 6.5, "#650 のテストが 1 件だけ遅いです。どうしますか", ["待ち時間を短くする", "テストを分ける"], { recommend: 1 }),
    q(34, "polar", 4, "#618 の PR #619 をマージしてよいですか。レビューの指摘はすべて直しました。", ["承認"], { kind: "approval" }),
    q(35, "api", 1.5, "祝日の表を 2027 年分に差し替えました。配送日の計算はこのまま動きます。", [], { kind: "notice" }),
  ];
  return data;
}

/** 場面の「今」（SCENES_NOW。ページの時計もここから進む）の前の日の 18:32 を、一番新しい記録にした時刻。 */
function yesterday() {
  const last = new Date(SCENES_NOW);
  last.setDate(last.getDate() - 1);
  last.setHours(18, 32, 0, 0);
  return last.getTime();
}

/** 場面。data はホームの内容、tab は 1 列で替える列（なければタイムライン）、menu は絞り込みのメニューを開いて撮るか、widths は撮る幅（なければ全部）。 */
export const PANEL2_HOME_SCENES = {
  "home-main": { data: () => ({ ...homeData(SCENES_NOW), pages: true }) },
  "home-long": { data: () => homeData(SCENES_NOW, true) },
  "home-idle": { data: () => homeData(SCENES_NOW, false, false, false, "idle") },
  "home-closed": { data: () => homeData(SCENES_NOW, false, false, false, "one"), tab: "#652" },
  "home-open": { data: () => homeData(SCENES_NOW), tab: "#621" },
  "home-outside": { data: () => homeData(SCENES_NOW, false, true) },
  "home-questions": { data: () => homeData(SCENES_NOW, false, false, true) },
  "home-kinds": { data: () => kindsData(SCENES_NOW) },
  "home-base": { data: () => homeData(SCENES_NOW, false, false, false, "base"), tab: "#621" },
  "home-yesterday": { data: () => homeData(yesterday()) },
  "home-subagent": { data: () => homeData(SCENES_NOW, false, false, false, "subagent") },
  // 緊急停止中の帯（#1456）。1 つと 2 つ停止中
  "home-stopped-one": { data: () => ({ ...homeData(SCENES_NOW), stops: ["den"] }), all: true, widths: [444, 883, 1440] },
  "home-stopped-two": { data: () => ({ ...homeData(SCENES_NOW), stops: ["den", "polar"] }), all: true, widths: [444, 883, 1440] },
  // 絞り込みのメニューを開いた所（444 と 1440 だけ）
  "home-menu": { data: () => homeData(SCENES_NOW), menu: true, widths: [444, 1440] },
  // PR の列とマージの列（#1349）。どれも 4 つの幅を明暗とも撮る。1 列では、PR の枠を見る列に替える
  // 着手した PR の列（ドラフトの #617、open の #623、マージした #611、閉じた #609・#607）
  "home-pulls": { data: () => homeData(SCENES_NOW, false, false, false, "pulls"), tab: "#617", all: true },
  // 変化量とオールグリーン。#621 は PR が 4 つ（閉じた・変化量と長いマージ先とオールグリーン・100+ files・何もなし）
  "home-diff": { data: () => homeDiffData(SCENES_NOW), tab: "#621", all: true },
  // マージ権のスイッチ。#618 はオフ、#621 はオン、api#88 は「すべて」、閉じた #652 には出さない
  "home-merge": { data: () => homeMergeData(SCENES_NOW), tab: "#621", all: true },
  // 要約待ちのメッセージ（点 3 つ）
  "home-pending": { data: () => homePendingData(SCENES_NOW), tab: "#621", all: true },
  // 見送りの指摘（#621 の PR #622 の #622-b）の行を長押し（右クリック）して「採用に替える」「別イシューに」のメニューを開いた所と、選んで採用に替えた後（#1416。444 と 1440 だけ）
  "home-accept": { data: () => homeData(SCENES_NOW), tab: "#621", accept: "menu", widths: [444, 1440] },
  "home-accepted": { data: () => homeData(SCENES_NOW), tab: "#621", accept: "done", widths: [444, 1440] },
  // PR #622 をマージした後に開いたメニュー（「別イシューに」だけ）と、「別イシューに」を選んで替えた後（#1443。444 と 1440 だけ）
  "home-split": { data: () => mergedPull(homeData(SCENES_NOW)), tab: "#621", accept: "menu", widths: [444, 1440] },
  "home-splitted": { data: () => homeData(SCENES_NOW), tab: "#621", accept: "split", widths: [444, 1440] },
};

/** #621 の PR #622 をマージした形にする（#1443）。 */
function mergedPull(data) {
  for (const i of data.issues) if (i.issue === 621) i.pulls = i.pulls.map((pr) => (pr.number === 622 ? { ...pr, state: "merged" } : pr));
  return data;
}

/** タイムラインのスクロールする箱、読み足し中の行、タイムラインの項目。 */
const TL = "[data-testid=home-tl]", MORE = "[data-testid=home-more]", ITEMS = "[data-testid=timeline] > li";

/**
 * 場面ごとの確かめ。失敗は failed に入れ、場面を FAIL にする。
 * - home-questions: 答えを待つ den/バグ の質問の選択肢を押すと answer_question を呼び、カードが答え済みになる
 * - home-kinds: 連絡のカードの ✕ を押すと dismiss_question を呼び、カードが片付け済みになる
 * - home-main（1 列）: 左に払うと（横にスクロールして止まると）隣の issue の列を選び、下のタブも替わる
 * - home-stopped-*: 帯が見出しとカードの間にあり、1 行が 48px。下へ送っても動かず、「新しい記録」のバッジは帯の下に出る
 */
async function check(page, scene, width, failed) {
  if (scene.startsWith("home-stopped-")) {
    await page.evaluate((tl) => { document.querySelector(tl).scrollTop = 200; }, TL);
    await page.evaluate(() => window.__homeBump((d) => {
      const seq = Math.max(...d.timeline.map((e) => e.seq)) + 1;
      d.timeline.unshift({ seq, at: Date.now(), kind: "command", text: "届いた出来事", command: "echo", tags: ["shell"], persona: "api", persona_name: "api" });
    }));
    const pill = page.getByRole("button", { name: /^新しい記録/ });
    await pill.waitFor({ timeout: 5000 });
    const got = await pill.evaluate((el) => {
      const z = document.documentElement.currentCSSZoom || 1;
      const px = (n) => Math.round(n / z);
      const box = document.querySelector("[data-testid=stop-bands]"), b = box.getBoundingClientRect();
      const card = document.querySelector("[data-testid=home-tl]").parentElement.getBoundingClientRect();
      return {
        rows: [...box.children].map((r) => px(r.getBoundingClientRect().height)), above: px(b.top - box.previousElementSibling.getBoundingClientRect().bottom),
        gap: px(card.top - b.bottom), left: px(b.left - card.left), right: px(card.right - b.right), pill: px(el.getBoundingClientRect().top - b.bottom),
      };
    });
    const side = width < 800 ? 16 : 0;
    const want = { rows: scene === "home-stopped-two" ? [48, 48] : [48], above: 0, gap: width < 800 ? 10 : 8, left: side, right: side, pill: 12 + (width < 800 ? 10 : 8) };
    if (JSON.stringify(got) !== JSON.stringify(want)) failed.push(`帯の位置が違う: ${JSON.stringify(got)}`);
  }
  if (scene === "home-questions") {
    await page.getByRole("button", { name: "テストを分ける" }).first().click();
    const ok = await page.waitForFunction(() => window.__answers.length === 1 && window.__answers[0].id === "#q33" && window.__answers[0].choice === 2, null, { timeout: 5000 }).then(() => true, () => false);
    if (!ok) failed.push(`選択肢を押しても答えを送らない: ${await page.evaluate(() => JSON.stringify(window.__answers))}`);
    const done = await page.getByText("テストを分ける", { exact: false }).count();
    if (!done) failed.push("答えた後にカードが消えた");
  }
  if (scene === "home-kinds") {
    // 連絡のカードの見出しの ✕ を押すとすぐ片付け（dismiss_question）、答えを待つカードでなくなって「・片付け済み」になる（#1391）。
    const x = page.locator('[data-testid=timeline] [data-qid="#q35"]').getByRole("button", { name: "連絡を片付ける", exact: true }).first();
    await x.click({ timeout: 3000 }).catch((e) => failed.push(`連絡の ✕ を押せない: ${e.message.split("\n")[0]}`));
    const sent = await page.waitForFunction(() => window.__answers.length === 1, null, { timeout: 5000 }).then(() => true, () => false);
    const calls = await page.evaluate(() => JSON.stringify(window.__answers));
    if (!sent || calls !== JSON.stringify([{ id: "#q35", dismiss: true }])) failed.push(`連絡の ✕ で片付けの送り方が違う: ${calls}`);
    const done = await page.waitForFunction(() => {
      const cards = [...document.querySelectorAll('[data-testid=timeline] [data-qid="#q35"]')];
      return cards.length > 0 && cards.every((el) => el.dataset.state === "done" && el.textContent.includes("・片付け済み") && !el.querySelector("button"));
    }, null, { timeout: 5000 }).then(() => true, () => false);
    if (!done) failed.push("片付けた連絡のカードが、答えを待つカードのまま残る");
  }
  if (scene === "home-main" && width > 1000) {
    // 記録が 1 件届いたら、新しい端だけを読み直して前に足し、読み足した古い記録は残す（list_timeline を before なしで読むのは 1 回）
    const before = await page.evaluate(() => ({ n: document.querySelectorAll("[data-testid=timeline] > li").length, calls: window.__calls.filter((c) => c.tool === "list_timeline").length }));
    await page.evaluate(() => window.__homeBump((d) => {
      const seq = Math.max(...d.timeline.map((e) => e.seq)) + 1;
      d.timeline.unshift({ seq, at: Date.now(), kind: "command", text: "届いた出来事", command: "echo", tags: ["shell"], persona: "api", persona_name: "api" });
    }));
    const came = await page.waitForFunction(() => document.querySelector("[data-testid=timeline]")?.textContent.includes("届いた出来事"), null, { timeout: 5000 }).then(() => true, () => false);
    const after = await page.evaluate(() => ({ n: document.querySelectorAll("[data-testid=timeline] > li").length, reads: window.__calls.filter((c) => c.tool === "list_timeline").map((c) => c.input) }));
    const reread = after.reads.slice(before.calls);
    if (!came) failed.push("届いた記録をタイムラインに足さない");
    else if (after.n <= before.n || reread.length !== 1 || reread[0].before !== undefined) failed.push(`届いた記録で、読み足した古い側まで読み直す: 項目 ${before.n} → ${after.n}、読んだもの ${JSON.stringify(reread)}`);
    // 吹き出しを押すと、話した人格の記録の詳細を右に重ねて開き、吹き出しに印を付ける。✕ で閉じる（#1353）
    await page.locator("[data-testid=timeline] [role=button]").first().click({ position: { x: 8, y: 8 } });
    const opened = await page.waitForFunction(() => document.querySelector("#record #zoomScroll li[data-sel]") && document.querySelector("[data-testid=timeline] [data-picked]") && new URLSearchParams(location.search).get("of"), null, { timeout: 5000 }).then(() => true, () => false);
    if (!opened) failed.push(`タイムラインの吹き出しを押しても記録の詳細を開かない: ${await page.evaluate(() => location.search)}`);
    await page.click("#recordClose").catch(() => {});
    const shut = await page.waitForFunction(() => !document.getElementById("record") && !document.querySelector("[data-picked]"), null, { timeout: 3000 }).then(() => true, () => false);
    if (!shut) failed.push("✕ で記録の詳細を閉じない");
    // 開いた後に記録が書き換わったら（要約・届き方など）、読み直したホームの記録から当てる（get_persona を読み直さずに）
    await page.locator("[data-testid=timeline] [role=button]").first().click({ position: { x: 8, y: 8 } });
    const sent = await page.waitForFunction(() => Number(document.querySelector("#record #zoomScroll li[data-sel]")?.dataset.seq) || null, null, { timeout: 5000 }).then((h) => h.jsonValue(), () => null);
    if (sent === null) failed.push("吹き出しを押しても記録の詳細を開かない");
    else {
      const reads = await page.evaluate(() => window.__calls.filter((c) => c.tool === "get_persona").length);
      const found = await page.evaluate((seq) => window.__homeData.timeline.some((x) => x.seq === seq), sent);
      if (!found) failed.push(`詳細で選んだ記録 ${sent} が、代用品のタイムラインにない`);
      else await page.evaluate((seq) => window.__homeBump((d) => {
        d.timeline.find((x) => x.seq === seq).text = "書き換えた文";
      }), sent);
      const marked = found && await page.waitForFunction(() => document.querySelector("#record #zoomScroll li[data-sel]")?.textContent.includes("書き換えた文"), null, { timeout: 5000 }).then(() => true, () => false);
      if (found && !marked) failed.push(`開いた後に記録が書き換わっても、記録の詳細に当てない: ${await page.evaluate(() => document.querySelector("#record #zoomScroll li[data-sel]")?.textContent)}`);
      const more = await page.evaluate((n) => window.__calls.filter((c) => c.tool === "get_persona").length - n, reads);
      if (more > 2) failed.push(`知らせ 1 つで get_persona を ${more} 回読む`);
    }
    await page.click("#recordClose").catch(() => {});
    await page.waitForFunction(() => !document.getElementById("record"), null, { timeout: 3000 }).catch(() => {});
    // 吹き出しの文の中の番号のリンクを押すと、そのイシューへ移る（吹き出しの押下にしない）
    await page.locator("[data-testid=timeline] [role=button] a", { hasText: "#622" }).first().click();
    const moved = await page.waitForFunction(() => location.search.includes("issue=622"), null, { timeout: 3000 }).then(() => true, () => false);
    if (!moved) failed.push(`押せる吹き出しの中のリンクを押しても移らない: ${await page.evaluate(() => location.href)}`);
  }
  if (scene === "home-merge") await checkMerge(page, width, failed);
  if (scene === "home-main" && width < 800) {
    await page.getByTestId("home-one").evaluate((el) => el.scrollTo({ left: el.clientWidth + 10, behavior: "instant" }));
    const ok = await page.waitForFunction(() => document.querySelector("[role=tab][aria-selected=true]")?.textContent.includes("#618"), null, { timeout: 3000 }).then(() => true, () => false);
    if (!ok) failed.push(`払っても隣の列を選ばない: ${await page.evaluate(() => document.querySelector("[role=tab][aria-selected=true]")?.textContent)}`);
  }
}

/**
 * home-merge: マージ権のスイッチを押すと、オーナーの人格の許可リストに足す・外す（set_merge の add_issue・remove_issue）。「すべて」の api#88 は押しても送らない。
 * 素早く 2 度押しても 1 回だけ送る。送れなかったら、押した値から den の値に戻す。1 列では、選んだ #621 のスイッチで外すと、下のタブの鍵の丸がオールグリーンのチェックの丸に替わり、画面全体は横にずれない。
 */
async function checkMerge(page, width, failed) {
  const cell = (label) => `section[aria-label="${label}"] [data-testid=home-merge]`;
  const on = (label) => page.evaluate((sel) => document.querySelector(`${sel} input[role=switch]`)?.checked ?? null, cell(label));
  const sent = () => page.evaluate(() => window.__calls.filter((c) => c.tool === "set_merge").map((c) => c.input));
  /** 押して、送った set_merge とスイッチの値を確かめる。 */
  const press = async (label, input, want) => {
    const before = (await sent()).length;
    await page[width > 800 ? "click" : "tap"](`${cell(label)} label`, { force: true });
    const done = await page.waitForFunction(({ sel, want, before }) => document.querySelector(`${sel} input[role=switch]`)?.checked === want && !document.querySelector(`${sel} [data-readonly]`) && window.__calls.filter((c) => c.tool === "set_merge").length > before,
      { sel: cell(label), want, before }, { timeout: 5000 }).then(() => true, () => false);
    const calls = await sent();
    if (!done) failed.push(`${label} のスイッチを押しても ${want ? "オン" : "オフ"} にならない: ${await on(label)} ${JSON.stringify(calls)}`);
    else if (input && JSON.stringify(calls.at(-1)) !== JSON.stringify(input)) failed.push(`${label} のスイッチで送った set_merge が違う: ${JSON.stringify(calls)}`);
  };
  const badge = (key) => page.evaluate((key) => {
    const tab = [...document.querySelectorAll("[role=tablist][aria-label=ホーム] [role=tab]")].find((t) => t.textContent.replace(/\s+/g, " ").includes(key));
    const b = tab?.querySelector("[data-testid=tab-badge]");
    return b ? b.dataset.tone : "";
  }, key);
  if (width > 800) {
    await page.click(`${cell("api #88")} label`, { force: true });
    await page.waitForTimeout(200);
    if ((await sent()).length) failed.push("「すべて」のスイッチを押すと set_merge を送る");
    await press("den #618", { id: "den", add_issue: 618 }, true);
    // 描き直す前に 2 度押しても（同じ処理の中で 2 回）、set_merge は 1 回だけ送る
    const twice = (await sent()).length;
    await page.evaluate((sel) => { const l = document.querySelector(`${sel} input[role=switch]`); l.click(); l.click(); }, cell("den #618"));
    await page.waitForFunction((sel) => !document.querySelector(`${sel} [data-readonly]`), cell("den #618"), { timeout: 5000 }).catch(() => {});
    await page.waitForTimeout(200);
    const after = await sent();
    if (after.length - twice !== 1 || JSON.stringify(after.at(-1)) !== JSON.stringify({ id: "den", remove_issue: 618 })) failed.push(`素早く 2 度押すと set_merge を 1 回だけ送らない: ${JSON.stringify(after.slice(twice))}`);
    // den が人格を見つけられない（not_found）と、オンのままに戻して知らせる
    await page.evaluate(() => { window.__homeData.personas.find((p) => p.id === "den--サブ").id = "den--いない"; });
    await press("den #621", { id: "den--サブ", remove_issue: 621 }, true);
    await page.evaluate(() => { window.__homeData.personas.find((p) => p.id === "den--いない").id = "den--サブ"; });
    const told = await page.getByText("den--サブ はいません").first().waitFor({ timeout: 3000 }).then(() => true, () => false);
    if (!told) failed.push("送れなかったことを知らせない");
  } else {
    if ((await badge("#621")) !== "key") failed.push(`#621 の下のタブに鍵の丸がない: ${await badge("#621")}`);
    await press("den #621", { id: "den--サブ", remove_issue: 621 }, false);
    // スイッチの隠れた入力欄にフォーカスが移っても、画面全体は横にずれない
    const left = await page.evaluate(() => document.body.scrollLeft);
    if (left !== 0) failed.push(`#621 のスイッチをタップすると、画面が横にずれる: ${left}`);
    // 外すと、開いた PR #622 がオールグリーンなので、鍵の代わりにチェックの丸
    if ((await badge("#621")) !== "ok") failed.push(`外した #621 の下のタブの丸がチェックに替わらない: ${await badge("#621")}`);
  }
}

/**
 * カードの上から横に払うと、列の並びが横に動く（指で触れる端末の大きさの home-main）。
 * 1 列では、1 回目の払いが止まる前に 2 回目を払うと 2 列先に止まることと、指を置いた要素が外れてから指を離しても、下のタブで列が動くことも確かめる。
 */
async function swipes(page, one, errors) {
  const strip = one ? "[data-testid=home-one]" : "[data-testid=home-cols]";
  const moved = await cardSwipe(page, strip);
  if (moved === null || moved < 100) errors.push(`カードの上から横に払っても、列の並びが動かない: ${moved}`);
  if (!one) return;
  // 押すのは、今の列から 2 列以上離れたタブ（指を置いたときの列が残って、その隣に戻るのも拾う）。タブと列は同じ順に並ぶ
  const tabs = "[role=tablist][aria-label=ホーム] [role=tab]";
  const picked = () => page.$$eval(tabs, (els) => els.findIndex((t) => t.getAttribute("aria-selected") === "true"));
  const n = await page.$$eval(tabs, (els) => els.length);
  if (n < 3) return errors.push(`2 列以上離れたタブがない: ${n} 本`);
  // 1 回目の払いが止まる前に 2 回目を払うと、2 列先に止まり、下のタブもそこを指す。右に 2 列ある 0 列目から払う
  await page.$eval(strip, (el) => { el.scrollLeft = 0; });
  const home = await page.waitForFunction((tabs) => document.querySelector(tabs)?.getAttribute("aria-selected") === "true", tabs, { timeout: 3000 }).then(() => true, () => false);
  await page.waitForTimeout(300);
  if (!home) errors.push("続けて 2 回払うのを確かめる前に、0 列目に戻らない");
  else {
    const two = await twoSwipes(page, strip, "data-home-pane");
    const tab = await picked();
    if (two.missing) errors.push(two.missing);
    else if (two.to !== two.from + 2 || tab !== two.to) errors.push(`続けて 2 回払うと、2 列先に止まらない: ${two.from} 番目から ${two.to} 番目（タブは ${tab} 番目）`);
  }
  const at = await picked();
  const to = at >= 2 ? 0 : n - 1;
  if (Math.abs(to - at) < 2) return errors.push(`2 列以上離れたタブがない: ${n} 本の ${at} 番目`);
  if (!(await liftDetached(page, strip, { tab: `${tabs}:nth-child(${to + 1})`, pane: `:scope > [data-home-pane]:nth-child(${to + 1})` }))) errors.push("指を置いた要素が外れてから指を離して下のタブを押すと、その列にそろわない");
}

/** 1 つの場面を 1 つの大きさで撮って確かめる。撮れないか確かめに失敗すれば false を返す。 */
export async function panel2HomeShots({ browser, origin, shot: snap, size, scene }) {
  const { width, height, options, colorScheme } = size;
  const { data, tab, menu, accept } = PANEL2_HOME_SCENES[scene];
  const one = width < 800;
  const errors = [];
  const name = `${scene}-${width}-${colorScheme}.png`;
  const started = Date.now();
  const context = await browser.newContext({ viewport: { width, height }, colorScheme, ...options });
  const page = await context.newPage();
  page.on("pageerror", (error) => errors.push(`${error.message}（${(error.stack ?? "").split("\n")[1]?.trim() ?? ""}）`));
  await page.addInitScript(fakeTransport);
  await page.addInitScript(homeStub, data());
  let shot = false;
  try {
    await page.goto(`${origin}/`, { waitUntil: "load" });
    await page.waitForSelector(ITEMS, { timeout: 8000 });
    // 4 件ずつ読ませるので、下へ送って読み終えさせる。撮る前に一番上へ戻す
    await page.waitForFunction(({ tl, more }) => {
      const el = document.querySelector(tl);
      if (el) el.scrollTop = el.scrollHeight;
      return !!el && !document.querySelector(more);
    }, { tl: TL, more: MORE }, { timeout: 15000, polling: 200 });
    await page.evaluate((tl) => { document.querySelector(tl).scrollTop = 0; }, TL);
    if (one && tab) {
      await page.getByRole("tab", { name: new RegExp(tab) }).first().click();
      await page.waitForTimeout(900);
    }
    await page.waitForTimeout(400);
    await page.evaluate(() => document.fonts.ready);
    await page.mouse.move(width - 5, height - 5);
    if (menu) {
      // 絞り込みのボタン（#feedPick）を押し、開いたメニュー（role=menu）が出るまで待つ
      await page.click("#feedPick");
      await page.waitForFunction(() => [...document.querySelectorAll("[role=menu]")].some((el) => el.checkVisibility()), null, { timeout: 5000 });
      await page.waitForTimeout(400);
    }
    if (accept) {
      // 見送りの指摘の行を右クリックして（長押しと同じメニュー）開く。done なら「採用に替える」、split なら「別イシューに」を選び、行が替わるのを待つ
      const row = page.locator('[data-ref="#622-b"] [aria-haspopup=menu]').first();
      await row.scrollIntoViewIfNeeded();
      await row.click({ button: "right" });
      await page.waitForFunction(() => [...document.querySelectorAll("[role=menu]")].some((el) => el.checkVisibility()), null, { timeout: 5000 });
      if (accept === "done" || accept === "split") {
        const [label, state] = accept === "done" ? ["採用に替える", "accepted"] : ["別イシューに", "split"];
        await page.getByRole("menuitem", { name: label }).click();
        await page.waitForSelector(`[data-ref="#622-b"] [data-state=${state}][role=img]`, { timeout: 5000 });
        await page.mouse.move(width - 5, height - 5);
      }
      await page.waitForTimeout(400);
    }
    await snap(page, name);
    shot = true;
    await check(page, scene, width, errors);
    if (scene === "home-main" && options.hasTouch) await swipes(page, one, errors);
  } catch (error) {
    errors.push(error.message.split("\n")[0]);
  }
  await context.close();
  const fine = errors.length === 0 && shot;
  const sec = ((Date.now() - started) / 1000).toFixed(1);
  console.log(`${fine ? "ok  " : "FAIL"} ${scene}-${width}-${colorScheme} ${sec}s${errors.length ? ` エラー: ${errors.join("; ")}` : ""}`);
  return fine;
}
