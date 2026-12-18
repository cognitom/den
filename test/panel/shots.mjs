// コンソールを HTTP サーバーのページ（手元の serveWeb）と固定のデータで開き、画面を撮って確かめる。場面ごとの操作と確かめは shots-*.mjs が持つ。
// 場面の多くは、コンソールの本物のインターフェースが呼ぶ /api と /api/events に、ページの中の代用品の den が答える（fake-den.mjs）。つながらないときと den が止まったときの場面は、手元のサーバーの /api を呼ぶ。
// 撮る仕事（場面 × 大きさ。job で数える）を、いくつかのブラウザで同時に撮る。同時に撮る数は --jobs <数>（-j <数>）で、既定は CPU の数。
// 引数に場面の名前（撮る画像の名前の先頭。前方一致で、カンマ区切りか空白区切りで複数）を渡すと、その場面だけを撮る（例: rail,members、repos、store）。
// --list は、撮らずに場面の名前の一覧を出して終える。
// --mocks は、書き出しの場面（mock-）だけを撮り、docs/spec/mocks/ に静的な HTML のモックアップと一覧のページを書き出して、撮った画像と比べる（shots-mock.mjs）。
// 書き出しの場面は、--mocks か、名前で mock を選んだときだけ撮る（引数なしでは撮らない）。
// 確かめの結果は、撮り終えた仕事から並べた順に出す（同時に撮っても、1 つずつ撮ったときと同じ順）。
import { AsyncLocalStorage } from "node:async_hooks";
import { chown, mkdir, readFile, readdir, stat } from "node:fs/promises";
import { availableParallelism } from "node:os";
import { resolve } from "node:path";
import { format } from "node:util";
import { chromium } from "playwright";
import { guideScene, inboxScenes, membersScene, mockScenes, normalScene, railScene, recordLongScene, recordScene, repoIssueScene, repoIssuesScene, reposScene, supportScene, touchFirst } from "./scenes.mjs";
import { fakeTransport } from "./fake-den.mjs";
import { NAP_ALL_WIDTHS, REPO_WIDTHS, napAllShots, repoShots } from "./shots-repos.mjs";
import { STORE_WIDTHS, storeShots } from "./shots-store.mjs";
import { FILTER_WIDTHS, filterShots } from "./shots-filter.mjs";
import { MEETING_WIDTHS, meetingShots } from "./shots-meeting.mjs";
import { REPORT_WIDTHS, reportShots } from "./shots-report.mjs";
import { RAIL_SIZES, railShots } from "./shots-rail.mjs";
import { memberShots } from "./shots-members.mjs";
import { recordLongShot, recordShots } from "./shots-record.mjs";
import { repoIssueShots } from "./shots-repo-issue.mjs";
import { repoIssuesShots } from "./shots-repo-issues.mjs";
import { SUPPORT_RUNS, supportShots } from "./shots-support.mjs";
import { NOTIFY_WIDTHS, notifyShots } from "./shots-notify.mjs";
import { HALTS, haltShots } from "./shots-halt.mjs";
import { GUIDE_REPO, guideHome, guideMemory, guideRepo } from "./shots-guide.mjs";
import { MOCK_CLOCK, MOCK_DIR, checkMockIndex, mockShot, openMock, writeMockIndex } from "./shots-mock.mjs";
import { HOME_CLOSED_SIZES, HOME_MERGE_SIZES, HOME_SIZES, HOME_SUBAGENT_SIZES, HOME_VARIANTS, homeBase, homeClosed, homeDiff, homeKinds, homeLong, homeMerge, homeOpen, homeOutside, homePending, homePulls, homeQuestions, homeShots, homeSubagent, homeVariant, homeYesterday } from "./shots-home.mjs";
import { stub } from "./stub.mjs";
import { sceneAnswer, serveWeb } from "./web-page.mjs";

const OUT = resolve(".shots");
const ARGS = parseArgs(process.argv.slice(2));
const STARTED = Date.now();
const BUNDLE = resolve("dist/panel.js");
await assertFresh(BUNDLE, resolve("panel"));
const ASSETS = { css: await readFile(resolve("panel/panel.css"), "utf8"), js: await readFile(BUNDLE, "utf8") };
// 代用品のエンドポイントで開くコンソールのページ。どのリポジトリでも配る。/api には答えるが、代用品のエンドポイントは呼ばない
const SITE = await serveWeb({ css: ASSETS.css, js: ASSETS.js, answer: sceneAnswer(normalScene.payloads) });
/** 場面のリポジトリのコンソールのページ。 */
const pageOf = (scene) => `${SITE.origin}/r/${encodeURIComponent(scene.scope)}`;

/**
 * 引数を読む。--jobs <数>・--jobs=<数>・-j <数> は同時に撮る数（既定は CPU の数）。--list は撮らずに場面の名前を出して終える。
 * ほかは場面の名前（カンマ区切りで複数）。
 * 読めない引数があれば止める。
 */
function parseArgs(args) {
  let jobs = availableParallelism();
  let list = false;
  let mocks = false;
  const names = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    const m = /^(?:--jobs|-j)(?:=(.*))?$/.exec(arg);
    if (arg === "--list") list = true;
    else if (arg === "--mocks") mocks = true;
    else if (m) {
      const value = m[1] ?? args[++i];
      jobs = Number(value);
      if (!Number.isInteger(jobs) || jobs < 1) {
        console.error(`同時に撮る数が読めない: ${value}（1 以上の整数）`);
        process.exit(2);
      }
    } else if (arg.startsWith("-")) {
      console.error(`知らない引数: ${arg}（--jobs <数>、--list、--mocks と、場面の名前を受ける）`);
      process.exit(2);
    } else names.push(...arg.split(",").map((s) => s.trim()).filter(Boolean));
  }
  // --mocks は書き出しの場面（mock-）だけを撮り、docs/spec/mocks/ に HTML を書き出す。場面の名前を渡せば、そのうちの合うものだけ
  if (mocks && !names.length) names.push("mock-");
  return { jobs, list, mocks, names };
}

/** まとめた JS（just shots が先に just panel で作る）がなければ、または panel/ の JS より古ければ止める。 */
async function assertFresh(bundle, dir) {
  const built = await stat(bundle).catch(() => null);
  const sources = (await readdir(dir, { recursive: true })).filter((n) => n.endsWith(".js"));
  const stale = [];
  for (const name of sources) if (!built || (await stat(resolve(dir, name))).mtimeMs > built.mtimeMs) stale.push(name);
  if (!built || stale.length) {
    console.error(built ? `dist/panel.js が panel/ の ${stale.join(", ")} より古い。just panel でまとめ直してください` : "dist/panel.js がない。just panel でまとめてください");
    process.exit(1);
  }
}

/**
 * ページに代用品の den を入れる。先に本物のインターフェースが呼ぶ入口（fakeTransport）を置き、代用品（stub）がそこに den を入れる。
 * before は入口を置いた後、代用品を入れる前に呼ぶ（入口を包む代用品を足す。shots-repos.mjs）。
 */
async function addStub(page, arg, before) {
  await page.addInitScript(fakeTransport);
  if (before) await before();
  await page.addInitScript(stub, arg);
}

await mkdir(OUT, { recursive: true });
let failed = false;

/**
 * 撮る仕事。name は撮る画像の名前の先頭で、場面の指定はこれに前方一致で合わせる。
 * run(browser) は渡されたブラウザで新しい context を開いて撮り、確かめの結果を console.log で出す（仕事ごとに貯めて、並べた順に出す）。
 * 仕事どうしは同時に走るので、外の変数を書き換えない（failed を立てるのはよい）。
 */
const jobs = [];
const job = (name, run) => jobs.push({ name, run });

// つながらないとき。コンソールを開いて service worker が付いたら den を止め、読み直すと「つながりません」のページを出す（web-offline-<明暗>-360）。
// 502 のときと、接続を受けたまま答えないとき（上限の後）も「つながりません」。den を立て直して「読み直す」を押すか、アプリに戻るとコンソールに戻る。service worker はコンソールのページを毎回 den から取り、キャッシュしない
for (const colorScheme of ["light", "dark"]) job(`web-offline-${colorScheme}`, async (browser) => {
  const wrong = [];
  // den を止めても、サーバーは閉じずにポートを持ったまま接続を切る（同時に撮るほかの仕事にポートを取られない）
  const web = await serveWeb({ css: ASSETS.css, js: ASSETS.js, answer: sceneAnswer(normalScene.payloads) });
  const context = await browser.newContext({ viewport: { width: 360, height: 800 }, deviceScaleFactor: 2, colorScheme });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto(`${web.origin}/r/${normalScene.scope}`, { waitUntil: "load" });
  await page.waitForSelector("#repoBody");
  await page.evaluate(() => navigator.serviceWorker.ready);
  // 付いた service worker の下で読み直しても、コンソールのページは den から取る
  await page.reload({ waitUntil: "load" });
  await page.waitForSelector("#repoBody");
  if (!(await page.evaluate(() => !!navigator.serviceWorker.controller))) wrong.push("service worker がコンソールのページを受け持っていない");
  if (web.control.pages !== 2) wrong.push(`コンソールのページを den から取っていない（${web.control.pages} 回）`);
  const caches = await page.evaluate(() => caches.keys());
  if (caches.length) wrong.push(`キャッシュを持っている: ${caches.join(", ")}`);
  web.stop();
  await page.reload({ waitUntil: "load" });
  const offline = await page.evaluate(() => ({ title: document.querySelector("h1")?.textContent, retry: !!document.getElementById("retry") }));
  if (offline.title !== "つながりません" || !offline.retry) wrong.push(`届かないときに「つながりません」のページを出さない: ${JSON.stringify(offline)}`);
  await page.mouse.move(0, 0);
  await page.screenshot({ path: `${OUT}/web-offline-${colorScheme}-360.png` });
  // 届かないまま押しても、同じページのまま
  await Promise.all([page.waitForNavigation(), page.click("#retry")]);
  if ((await page.textContent("h1")) !== "つながりません") wrong.push("届かないまま読み直すと、つながりませんのページが出ない");
  web.control.down = false;
  // den だけが止まり、tailscale serve が 502 を返すときも「つながりません」
  web.control.gateway = true;
  await Promise.all([page.waitForNavigation(), page.click("#retry")]);
  if ((await page.textContent("h1")) !== "つながりません") wrong.push("502 のときに、つながりませんのページが出ない");
  web.control.gateway = false;
  // 接続を受けたまま答えないときは、上限（8 秒）の後に「つながりません」
  web.control.silent = true;
  const asked = Date.now();
  // 上は遅いコンテナでも外れないよう余裕を持たせ、上限より前に出ないことだけを見る
  await Promise.all([page.waitForNavigation({ timeout: 30000 }), page.click("#retry")]);
  const waited = Date.now() - asked;
  if ((await page.textContent("h1")) !== "つながりません") wrong.push("答えないときに、つながりませんのページが出ない");
  if (waited < 7500) wrong.push(`答えないときに、上限（8 秒）より前に「つながりません」を出す（${waited}ms）`);
  web.control.silent = false;
  await Promise.all([page.waitForNavigation(), page.click("#retry")]);
  await page.waitForSelector("#repoBody", { timeout: 5000 }).catch(() => wrong.push("den を立て直して読み直しても、コンソールに戻らない"));
  // 「つながりません」のページは、アプリに戻ってページが見えたときにも読み直す（Wi-Fi のまま tailnet だけがつながり直すと online は来ない）
  web.control.gateway = true;
  await page.reload({ waitUntil: "load" });
  if ((await page.textContent("h1")) !== "つながりません") wrong.push("502 のときに、つながりませんのページが出ない");
  web.control.gateway = false;
  await Promise.all([page.waitForNavigation(), page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")))]);
  await page.waitForSelector("#repoBody", { timeout: 5000 }).catch(() => wrong.push("アプリに戻っても、コンソールに戻らない"));
  const ok = errors.length === 0 && wrong.length === 0;
  if (!ok) failed = true;
  console.log(`${ok ? "ok  " : "FAIL"} web-offline-${colorScheme}${wrong.length ? ` ${wrong.join("; ")}` : ""}${errors.length ? ` エラー: ${errors.join("; ")}` : ""}`);
  await context.close();
  await web.close();
});

// den のマイグレーションが止まったときのページ（shots-halt.mjs。#815）。手順の失敗と記録が古すぎるときを、明暗と 360px・1440px で撮る（halt-<failed|old>-<明暗>-<幅>）。
// failed の明るい画面では、コピーのボタンと、den が起動し直したらいつものコンソールに戻ることも確かめる。場面の名前は halt
for (const kind of ["failed", "old"]) for (const colorScheme of ["light", "dark"]) job(`halt-${kind}-${colorScheme}`, async (browser) => {
  if (!(await haltShots({ browser, out: OUT, kind, colorScheme, check: kind === "failed" && colorScheme === "light" }))) failed = true;
});
// 開いたままのコンソール。den が止まった状態で起動し直したら（つなぎ直した /api/events が 503 の halted）、読み直して止まったページに切り替わる。
// 止まった den が直って起動し直したら、止まったページからいつものコンソールに戻る
job("halt-open", async (browser) => {
  const wrong = [];
  const web = await serveWeb({ css: ASSETS.css, js: ASSETS.js, answer: sceneAnswer(normalScene.payloads) });
  const context = await browser.newContext({ viewport: { width: 360, height: 800 }, deviceScaleFactor: 2 });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto(`${web.origin}/r/${normalScene.scope}`, { waitUntil: "load" });
  await page.waitForSelector("#repoBody");
  // den が止まった状態で起動し直す（今の接続を切ってから、止まった den として答える）
  web.stop();
  web.control.halted = { ...HALTS.failed, mark: "m1" };
  web.control.down = false;
  await page.waitForFunction(() => document.querySelector("h1")?.textContent === "den の更新が止まっています", null, { timeout: 20000 }).catch(() => wrong.push("開いたままのコンソールが、止まったページに切り替わらない"));
  // 直って起動し直したら、いつものコンソールに戻る
  web.control.halted = null;
  await page.waitForSelector("#repoBody", { timeout: 15000 }).catch(() => wrong.push("den が直っても、止まったページからコンソールに戻らない"));
  const ok = errors.length === 0 && wrong.length === 0;
  if (!ok) failed = true;
  console.log(`${ok ? "ok  " : "FAIL"} halt-open${wrong.length ? ` ${wrong.join("; ")}` : ""}${errors.length ? ` エラー: ${errors.join("; ")}` : ""}`);
  await context.close();
  await web.close();
});

// 「リポジトリ」の画面（#1204。shots-repos.mjs）。360px・444px・883px・1440px のカードの一覧・設定・追加（クローンしている間も）・スキャンの結果。
// 保存とバックアップの画面（shots-store.mjs）。見本の Store0〜7 の 8 つの様子を 360px で、バックアップしている形を 1440px でも撮る。
// サポートの開き方（shots-support.mjs）。見本の SupOpen1〜7（ダイアログの動いている・オフ・待っている・開けなかった、保存とバックアップの画面の右上のボタン）を 360px と 1440px（動いているときとオフのダイアログは暗い画面も）で撮る。
// コマンドフィルターの画面（shots-filter.mjs）。見本の Lf1〜Lf4・Lf7（カスタムフィルター）と Sf1〜Sf3（標準フィルター）を 444px で、開いた形と標準フィルターの一覧を 1440px でも撮る。
// 会議と共有のメモリの画面（shots-meeting.mjs）。見本の Mt1〜Mt5（メニュー・毎週・項目を開いた・手動・会議の間・オフにした後）を 444px で、毎週の形を 1440px でも撮る。
// 場面の名前は repos と store と logfilter と meeting と support
for (const width of REPO_WIDTHS) job("repos", async (browser) => {
  if (!(await repoShots({ browser, scene: reposScene, pageOf, addStub, out: OUT, width }))) failed = true;
});
// 「リポジトリ」の画面のヘッダーの「⋯」の「ひと眠り（全員）」（#1074。shots-repos.mjs の napAllShots）。444px と 1440px で撮る。場面の名前は nap-all
for (const width of NAP_ALL_WIDTHS) job("nap-all", async (browser) => {
  if (!(await napAllShots({ browser, scene: supportScene, pageOf, addStub, out: OUT, width }))) failed = true;
});
for (const width of STORE_WIDTHS) job("store", async (browser) => {
  if (!(await storeShots({ browser, scene: normalScene, pageOf, addStub, out: OUT, width }))) failed = true;
});
for (const width of FILTER_WIDTHS) job("logfilter", async (browser) => {
  if (!(await filterShots({ browser, scene: normalScene, pageOf, addStub, out: OUT, width }))) failed = true;
});
for (const width of MEETING_WIDTHS) job("meeting", async (browser) => {
  if (!(await meetingShots({ browser, scene: normalScene, pageOf, addStub, out: OUT, width }))) failed = true;
});
// レポートの画面（shots-report.mjs）。見本の Rp7〜Rp11（一覧・中身・月の絞り込み）を 444px・883px・1440px で撮る。場面の名前は report
for (const width of REPORT_WIDTHS) job("report", async (browser) => {
  if (!(await reportShots({ browser, scene: normalScene, pageOf, addStub, out: OUT, width }))) failed = true;
});
// リポジトリの画面のメンバーの列（#1159。shots-members.mjs）。大きさと明暗は rail と同じ。場面の名前は members
for (const size of RAIL_SIZES) job("members", async (browser) => {
  if (!(await memberShots({ browser, scene: membersScene, origin: SITE.origin, addStub, out: OUT, size }))) failed = true;
});
// リポジトリの画面（/r/<短縮名>）のレールとリポジトリの一覧（#1152。shots-rail.mjs）。444px・883px・1440px を明暗で撮る。場面の名前は rail
for (const size of RAIL_SIZES) job("rail", async (browser) => {
  if (!(await railShots({ browser, scene: railScene, origin: SITE.origin, addStub, out: OUT, size }))) failed = true;
});
// リポジトリの画面のイシューの一覧の列（#1153。shots-repo-issues.mjs）。レールと同じ大きさと明暗で撮る。場面の名前は repo-issues
for (const size of RAIL_SIZES) job("repo-issues", async (browser) => {
  if (!(await repoIssuesShots({ browser, scene: repoIssuesScene, origin: SITE.origin, addStub, out: OUT, size }))) failed = true;
});
// リポジトリの画面のイシューの詳細の列（#1156。shots-repo-issue.mjs）。大きさと明暗は同じ。場面の名前は repo-issue
for (const size of RAIL_SIZES) job("repo-issue", async (browser) => {
  if (!(await repoIssueShots({ browser, scene: repoIssueScene, origin: SITE.origin, addStub, out: OUT, size }))) failed = true;
});
// リポジトリの画面の、押した記録の詳細（#1163。shots-record.mjs）。大きさと明暗は同じ。場面の名前は record
for (const size of RAIL_SIZES) job("record", async (browser) => {
  if (!(await recordShots({ browser, scene: recordScene, origin: SITE.origin, addStub, out: OUT, size }))) failed = true;
});
// 長いコマンドの下の段の字が 3 行以上に折り返す記録（#1216-a）。444 の明るい画面だけ
for (const size of RAIL_SIZES.filter((s) => s.width === 444 && s.colorScheme === "light")) job("record-long", async (browser) => {
  if (!(await recordLongShot({ browser, scene: recordLongScene, origin: SITE.origin, addStub, out: OUT, size }))) failed = true;
});
for (const run of SUPPORT_RUNS) job("support", async (browser) => {
  if (!(await supportShots({ browser, scene: supportScene, pageOf, addStub, out: OUT, run }))) failed = true;
});
// 通知の画面の歯車から開く「通知の設定」のシート（#1083。shots-notify.mjs）。見本の Wp1〜Wp3（444px のオフ・オン、883px と 1440px のダイアログ）を明暗で撮る。場面の名前は notify
for (const scene of inboxScenes) {
  for (const width of NOTIFY_WIDTHS) job("notify", async (browser) => {
    if (!(await notifyShots({ browser, scene, pageOf, addStub, out: OUT, width }))) failed = true;
  });
}
// ガイド（docs/guide/）の画像（#677・#689。shots-guide.mjs）。明るい画面で guide-<ページ>.png に撮る。場面の名前は guide
job(guideScene.name, async (browser) => {
  if (!(await guideMemory({ browser, scene: guideScene, pageOf, addStub, out: OUT }))) failed = true;
});
job("guide-home", async (browser) => {
  if (!(await guideHome({ browser, origin: SITE.origin, out: OUT }))) failed = true;
});
for (const shot of GUIDE_REPO) job(shot.name, async (browser) => {
  if (!(await guideRepo({ browser, shot, origin: SITE.origin, addStub, open: openMock, clock: MOCK_CLOCK, out: OUT }))) failed = true;
});
// 書き出し（#632。shots-mock.mjs）の場面。360px・700px・1440px を明暗で mock-<場面>-<幅>-<明暗>.png に撮る。--mocks なら狭い幅と広い幅の DOM を
// docs/spec/mocks/ に HTML で書き出して、撮った画像と比べる。場面の名前は mock。引数なしの just shots では撮らず、--mocks か、名前で mock を選んだときだけ撮る
if (ARGS.mocks || ARGS.names.some((n) => n.startsWith("mock"))) {
  for (const scene of mockScenes) job(`mock-${scene.name}`, async (browser) => {
    if (!(await mockShot({ browser, scene, origin: SITE.origin, addStub, out: OUT, write: ARGS.mocks }))) failed = true;
  });
}
// コンソールのホーム（#624。shots-home.mjs）。見本の Tl1〜Tl4 と同じ 1440px・883px・444px（タイムラインと issue の列）を暗い画面で撮る。場面の名前は home
for (const size of HOME_SIZES) job("home", async (browser) => {
  if (!(await homeShots({ browser, origin: SITE.origin, out: OUT, size }))) failed = true;
});
for (const size of HOME_VARIANTS) job("home", async (browser) => {
  if (!(await homeVariant({ browser, origin: SITE.origin, size }))) failed = true;
});
// タイムラインと issue の列の記録を押して、ホームのまま詳細を開く場面（#696・#1190）。押す前・詳細・固定・戻った後を撮る
for (const size of HOME_SIZES) job("home-open", async (browser) => {
  if (!(await homeOpen({ browser, origin: SITE.origin, out: OUT, size }))) failed = true;
});
// 送り主・宛先の名前が長い場面（#635）
for (const size of HOME_SIZES) job("home", async (browser) => {
  if (!(await homeLong({ browser, origin: SITE.origin, out: OUT, size }))) failed = true;
});
// den の外（連絡係、ほかのエージェント）から届いたメッセージの場面（#640。連絡係のメッセージは受け手の段の行。#1103）
for (const size of HOME_SIZES) job("home-outside", async (browser) => {
  if (!(await homeOutside({ browser, origin: SITE.origin, out: OUT, size }))) failed = true;
});
// オフラインの人格の記録と、人格の質問のカードの場面（#656）
for (const size of HOME_SIZES) job("home-questions", async (browser) => {
  if (!(await homeQuestions({ browser, origin: SITE.origin, out: OUT, size }))) failed = true;
});
// 質問・承認・連絡のカードを並べたホーム（#1070。見本は Ib4）
for (const size of HOME_SIZES) job("home-kinds", async (browser) => {
  if (!(await homeKinds({ browser, origin: SITE.origin, out: OUT, size }))) failed = true;
});
// 対応中の後ろに直近に閉じた issue を並べる場面（#657）。対応中 1 件と閉じた 3 件、対応中 0 件と閉じた 3 件
for (const size of HOME_CLOSED_SIZES) job("home", async (browser) => {
  if (!(await homeClosed({ browser, origin: SITE.origin, out: OUT, size }))) failed = true;
});
// 着手した PR の列を issue の列と混ぜて並べる場面（#725）。ドラフト・open・マージした・閉じた PR
for (const size of HOME_SIZES) job("home-pulls", async (browser) => {
  if (!(await homePulls({ browser, origin: SITE.origin, out: OUT, size }))) failed = true;
});
// カードの PR の行に、マージ先がデフォルトブランチ以外の PR だけ「→ <ブランチ名>」のバッジを出す場面（#734）
for (const size of HOME_SIZES) job("home-base", async (browser) => {
  if (!(await homeBase({ browser, origin: SITE.origin, out: OUT, size }))) failed = true;
});
// カードの PR の行の番号の後ろに、open な PR の変化量を出す場面（#1133）
for (const size of HOME_SIZES) job("home-diff", async (browser) => {
  if (!(await homeDiff({ browser, origin: SITE.origin, out: OUT, size }))) failed = true;
});
// 要約がまだないメッセージを、タイムラインの吹き出しと issue の列で点 3 つの明滅にする場面（#740）
for (const size of HOME_SIZES) job("home-pending", async (browser) => {
  if (!(await homePending({ browser, origin: SITE.origin, out: OUT, size }))) failed = true;
});
// 一番新しい記録が昨日のもので、タイムラインの一番上に日付きの点線を入れる場面（#1214-a）。444 の明るい画面だけ
job("home-yesterday", async (browser) => {
  if (!(await homeYesterday({ browser, origin: SITE.origin, out: OUT }))) failed = true;
});
// サブエージェントの記録の行頭のマークと、結果の要約の行の場面（#811）。見本はキャンバスのサブエージェントの段の Sa3（444）・Sa4（1440 の暗い画面）
for (const size of HOME_SUBAGENT_SIZES) job("home-subagent", async (browser) => {
  if (!(await homeSubagent({ browser, origin: SITE.origin, out: OUT, size }))) failed = true;
});
// issue の列の PR の枠の右に、マージ権を付け外しするスイッチを置く場面（#1022）。見本はキャンバスの「ホームのマージ権」の Hm22〜Hm25・Hm29・Hm30
for (const size of HOME_MERGE_SIZES) job("home-merge", async (browser) => {
  if (!(await homeMerge({ browser, origin: SITE.origin, out: OUT, size }))) failed = true;
});

// --list は、場面の名前を 1 行に 1 つずつ並べた順に出して終える（場面の名前を渡せば、それに合う名前だけ）
if (ARGS.list) {
  const shown = new Set(jobs.map((j) => j.name).filter((name) => !ARGS.names.length || ARGS.names.some((n) => name.startsWith(n))));
  for (const name of shown) console.log(name);
  await SITE.close();
  process.exit(0);
}
const picked = ARGS.names.length ? jobs.filter((j) => ARGS.names.some((n) => j.name.startsWith(n))) : jobs;
const missed = ARGS.names.filter((n) => !jobs.some((j) => j.name.startsWith(n)));
if (missed.length) {
  console.error(`撮る場面が見つからない: ${missed.join(", ")}（場面の名前: ${[...new Set(jobs.map((j) => j.name))].join(", ")}）`);
  await SITE.close();
  process.exit(2);
}
// 書き出しでは、先に一覧のページとまとめたコンソールの CSS（console.css）を書く
if (ARGS.mocks) {
  const browser = await chromium.launch();
  if (!(await writeMockIndex(browser, ASSETS.css))) failed = true;
  await browser.close();
}
await runJobs(picked, ARGS.jobs);
// 書き出した後は、一覧のページからどの場面も開けるかを確かめる
if (ARGS.mocks) {
  const browser = await chromium.launch();
  if (!(await checkMockIndex(browser))) failed = true;
  await browser.close();
}
await finish(picked.length);

/**
 * 仕事を size 個のブラウザで同時に撮る。ブラウザは手の空いた順に次の仕事を取り、仕事ごとに新しい context を開く。
 * 仕事の console.log は仕事ごとに貯め、並べた順に出す（先の仕事が終わるまで、後の仕事の結果は出さない）。
 * 仕事が投げたら FAIL にして、残りの仕事を続ける（落ちたブラウザは起動し直す）。
 */
async function runJobs(list, size) {
  const store = new AsyncLocalStorage();
  const print = console.log.bind(console);
  console.log = (...args) => {
    const lines = store.getStore();
    if (lines) lines.push(format(...args));
    else print(...args);
  };
  const done = [];
  let next = 0;
  let shown = 0;
  const flush = () => {
    for (; shown < list.length && done[shown]; shown++) for (const line of done[shown]) print(line);
  };
  const worker = async () => {
    let browser = null;
    try {
      while (next < list.length) {
        const i = next++;
        const lines = [];
        try {
          if (!browser?.isConnected()) browser = touchFirst(await chromium.launch());
          await store.run(lines, () => list[i].run(browser));
        } catch (error) {
          failed = true;
          lines.push(`FAIL ${list[i].name} 撮る途中で止まった: ${error?.stack ?? error}`);
        }
        done[i] = lines;
        flush();
      }
    } finally {
      await browser?.close();
    }
  };
  await Promise.all(Array.from({ length: Math.min(size, list.length) }, worker));
  console.log = print;
}

/**
 * 書いたファイルをマウントの所有者に渡す。root で動いたときだけ渡す（root でなければ、書いたファイルはもう自分のもので、ほかの人には渡せない）。
 * 持ち主が同じなら飛ばす。
 */
async function own(path, { uid, gid }) {
  if (process.getuid?.() !== 0) return;
  const now = await stat(path);
  if (now.uid !== uid || now.gid !== gid) await chown(path, uid, gid);
}

/** 片付け、画像をマウントの所有者に渡し、かかった時間と撮った枚数を出して終える。 */
async function finish(count) {
  await SITE.close();
  const owner = await stat(".");
  await own(OUT, owner);
  let shots = 0;
  for (const name of await readdir(OUT)) {
    const path = `${OUT}/${name}`;
    await own(path, owner);
    if (name.endsWith(".png") && (await stat(path)).mtimeMs >= STARTED) shots++;
  }
  if (ARGS.mocks) {
    await own(MOCK_DIR, owner);
    for (const name of await readdir(MOCK_DIR)) await own(`${MOCK_DIR}/${name}`, owner);
    console.log(`書き出し: ${MOCK_DIR}`);
  }
  const sec = Math.round((Date.now() - STARTED) / 1000);
  console.log(`画像: ${OUT}（${shots} 枚、${count} の仕事を同時に ${Math.min(ARGS.jobs, count)}、${Math.floor(sec / 60)} 分 ${sec % 60} 秒）`);
  process.exit(failed ? 1 : 0);
}
