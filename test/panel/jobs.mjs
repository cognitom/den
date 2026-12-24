// 撮る仕事の一覧。shots.playwright.mjs が 1 つずつを @playwright/test のテストにする（仕事どうしは別のワーカーで同時に走る）。
// 仕事は { name, title, run } で、name は場面の名前（画像の名前の先頭。shots.mjs の絞り込みはこれに前方一致で合わせる）、title はテストの名前（場面の名前と大きさ。同じものはない）。
// run(ctx) は撮って確かめ、確かめの結果を console.log で出して、通ったかを返す。ctx は shots.playwright.mjs の shotContext:
//   browser（新しい context を開いて撮る）、origin（代用品のエンドポイントで開くコンソールのページ）、addStub、pageOf、
//   shot(page, name)（画像を前に撮ったものと比べる。toHaveScreenshot）、save(page, name)（比べずに .shots/ に書く。ガイドの画像）、out（比べない画像と止まったときの画像の置き場）、serve(payloads)（den の代わりのサーバーを新しく立てる）
// 書き出しの場面（mock-）は、mocks が真のときだけ入れる（write が真なら docs/spec/mocks/ に書き出す）。
import { accountScene, inboxScenes, membersScene, mockScenes, normalScene, railScene, recordLongScene, recordScene, repoIssueScene, repoIssuesScene, reposScene, signinScene, supportScene, guideScene, waitingScene } from "./scenes.mjs";
import { HALTS, haltShots } from "./shots-halt.mjs";
import { GUIDE_REPO, guideHome, guideMemory, guideRepo } from "./shots-guide.mjs";
import { MOCK_CLOCK, mockShot, openMock } from "./shots-mock.mjs";
import { PANEL2_RAIL_SIZES, panel2OfflineShots, panel2RailShots } from "./shots-panel2.mjs";
import { PANEL2_HOME_SCENES, panel2HomeShots, panel2HomeSizes } from "./shots-panel2-home.mjs";
import { panel2IssuesShots } from "./shots-panel2-issues.mjs";
import { panel2MembersShots } from "./shots-panel2-members.mjs";
import { panel2IssueShots } from "./shots-panel2-issue.mjs";
import { panel2PullShots } from "./shots-panel2-pull.mjs";
import { panel2WaitingShots } from "./shots-panel2-waiting.mjs";
import { panel2RecordLongShots, panel2RecordShots } from "./shots-panel2-record.mjs";
import { PANEL2_REPORT_SIZES, panel2ReportShots } from "./shots-panel2-report.mjs";
import { PANEL2_MEETING_SIZES, PANEL2_STORE_SIZES, panel2MeetingShots, panel2SettingsReload, panel2StoreShots } from "./shots-panel2-settings.mjs";
import { PANEL2_SUPPORT_SIZES, panel2SupportShots } from "./shots-panel2-support.mjs";
import { PANEL2_NAP_ALL_SIZES, PANEL2_REPO_SIZES, panel2NapAllShots, panel2ReposShots } from "./shots-panel2-repos.mjs";
import { PANEL2_STOP_SIZES, panel2StopShots } from "./shots-panel2-stop.mjs";
import { PANEL2_INBOX_SIZES, panel2InboxShots } from "./shots-panel2-inbox.mjs";
import { PANEL2_SIGNIN_SIZES, panel2SigninShots } from "./shots-panel2-signin.mjs";
import { panel2AccountShots } from "./shots-panel2-account.mjs";
import { PANEL2_FILTER_SIZES, panel2FilterShots } from "./shots-panel2-filter.mjs";
import { panel2KeysShots } from "./shots-panel2-keys.mjs";
import { webOffline, haltOpen } from "./shots-web.mjs";

/** 大きさの名前（幅と明暗）。 */
const sized = (size) => `${size.width}-${size.colorScheme}`;

/** 撮る仕事の一覧を作る。 */
export function shotJobs({ mocks = false, write = false } = {}) {
  const jobs = [];
  const job = (name, title, run) => jobs.push({ name, title, run });

  // つながらないとき（service worker。shots-web.mjs）。明暗で web-offline-<明暗>-360 を撮る
  for (const colorScheme of ["light", "dark"]) job("web-offline", `web-offline-${colorScheme}`, (ctx) => webOffline(ctx, colorScheme));
  // den のマイグレーションが止まったときのページ（shots-halt.mjs。#815）。手順の失敗と記録が古すぎるときを、明暗と 360px・1440px で撮る（halt-<failed|old>-<明暗>-<幅>）。
  // failed の明るい画面では、コピーのボタンと、den が起動し直したらいつものコンソールに戻ることも確かめる
  for (const kind of ["failed", "old"]) for (const colorScheme of ["light", "dark"]) {
    job("halt", `halt-${kind}-${colorScheme}`, (ctx) => haltShots({ ...ctx, kind, colorScheme, check: kind === "failed" && colorScheme === "light" }));
  }
  // 開いたままのコンソールが、den が止まったら止まったページに切り替わり、直ったら戻る（shots-web.mjs）
  job("halt", "halt-open", (ctx) => haltOpen(ctx, HALTS.failed));

  // ガイド（docs/guide/）の画像（#677・#689。shots-guide.mjs）。明るい画面で guide-<ページ>.png に撮る
  job(guideScene.name, guideScene.name, (ctx) => guideMemory({ ...ctx, scene: guideScene }));
  job("guide-home", "guide-home", (ctx) => guideHome(ctx));
  for (const entry of GUIDE_REPO) job(entry.name, entry.name, (ctx) => guideRepo({ ...ctx, entry, open: openMock, clock: MOCK_CLOCK }));
  // 書き出し（#632。shots-mock.mjs）の場面。360px・700px・1440px を明暗で .shots/mock-<場面>-<幅>-<明暗>.png に撮る。
  // 画像は前のものと比べず、書き出した HTML を開き直して撮ったものと比べる
  if (mocks) for (const scene of mockScenes) job(`mock-${scene.name}`, `mock-${scene.name}`, (ctx) => mockShot({ ...ctx, scene, write, out: ".shots" }));

  // 外枠（#1345。shots-panel2.mjs）。rail（444px・852px・883px・1440px を明暗で）と offline（444px のつながらないときの帯と「つながりません」のページを明暗で）
  for (const size of PANEL2_RAIL_SIZES) job("rail", `rail-${sized(size)}`, (ctx) => panel2RailShots({ ...ctx, scene: railScene, size }));
  for (const colorScheme of ["light", "dark"]) job("offline", `offline-${colorScheme}`, (ctx) => panel2OfflineShots({ ...ctx, scene: railScene, serve: () => ctx.serve(railScene.payloads), colorScheme }));
  // イシューの一覧（#1350）・担当の画面（#1352）・選んだ issue の列（#1351）・押した記録の詳細（#1353）
  for (const size of PANEL2_RAIL_SIZES) job("issues", `issues-${sized(size)}`, (ctx) => panel2IssuesShots({ ...ctx, scene: repoIssuesScene, size }));
  for (const size of PANEL2_RAIL_SIZES) job("members", `members-${sized(size)}`, (ctx) => panel2MembersShots({ ...ctx, scene: membersScene, size }));
  for (const size of PANEL2_RAIL_SIZES) job("repo-issue", `repo-issue-${sized(size)}`, (ctx) => panel2IssueShots({ ...ctx, scene: repoIssueScene, size }));
  // イシューの列のカードを下に引いて読み直す（#1430）。444px・883px・1440px を明るい画面で
  for (const size of PANEL2_RAIL_SIZES.filter((s) => [444, 883, 1440].includes(s.width) && s.colorScheme === "light")) job("pull", `pull-${sized(size)}`, (ctx) => panel2PullShots({ ...ctx, scene: repoIssueScene, size }));
  // 止めている issue を待つ issue の「#53 待ち」（#1397）。444px・1440px を明暗で
  for (const size of PANEL2_RAIL_SIZES.filter((s) => s.width === 444 || s.width === 1440)) job("waiting", `waiting-${sized(size)}`, (ctx) => panel2WaitingShots({ ...ctx, scene: waitingScene, size }));
  for (const size of PANEL2_RAIL_SIZES) job("record", `record-${sized(size)}`, (ctx) => panel2RecordShots({ ...ctx, scene: recordScene, size }));
  for (const size of PANEL2_RAIL_SIZES.filter((s) => s.width === 444)) job("record-long", `record-long-${sized(size)}`, (ctx) => panel2RecordLongShots({ ...ctx, scene: recordLongScene, size }));
  // レポートの画面（#1355）。444px・883px・1440px を明暗で
  for (const size of PANEL2_REPORT_SIZES) job("report", `report-${sized(size)}`, (ctx) => panel2ReportShots({ ...ctx, scene: normalScene, size }));
  // 保存とバックアップの画面（360px・1440px）と会議と共有のメモリの画面（444px・1440px）を明暗で（#1357）。
  // 設定の画面の開け閉めと履歴は、撮らないのでヘッドレス DOM（happy-dom）で確かめる（test/console-settings-history.test.tsx）
  for (const size of PANEL2_STORE_SIZES) job("store", `store-${sized(size)}`, (ctx) => panel2StoreShots({ ...ctx, scene: normalScene, size }));
  // 設定の画面に一覧を重ねて読み直す確かめは、本物の読み直しで、1440px の明るい画面だけ（撮らない）
  for (const size of PANEL2_STORE_SIZES.filter((s) => s.width === 1440 && s.colorScheme === "light")) job("store", "store-reload-1440", (ctx) => panel2SettingsReload({ ...ctx, scene: recordScene, size }));
  for (const size of PANEL2_MEETING_SIZES) job("meeting", `meeting-${sized(size)}`, (ctx) => panel2MeetingShots({ ...ctx, scene: normalScene, size }));
  // サポートの開き方（#1359）。360px・1440px を明暗で
  for (const size of PANEL2_SUPPORT_SIZES) job("support", `support-${sized(size)}`, (ctx) => panel2SupportShots({ ...ctx, scene: supportScene, size }));
  // リポジトリの画面（#1354）。repos（360px・444px・883px・1440px を明暗で）と nap-all（444px・1440px を明暗で）
  for (const size of PANEL2_REPO_SIZES) job("repos", `repos-${sized(size)}`, (ctx) => panel2ReposShots({ ...ctx, scene: reposScene, size }));
  // 緊急停止（#1337）。確かめと、停止中のリポジトリ・イシュー・担当の画面（444px・883px・1440px を明暗で）
  for (const size of PANEL2_STOP_SIZES) job("stop", `stop-${sized(size)}`, (ctx) => panel2StopShots({ ...ctx, scenes: { repos: reposScene, issues: repoIssuesScene, members: membersScene }, size }));
  for (const size of PANEL2_NAP_ALL_SIZES) job("nap-all", `nap-all-${sized(size)}`, (ctx) => panel2NapAllShots({ ...ctx, scene: supportScene, size }));
  // 通知の画面と「通知の設定」（#1356）。444px・883px・1440px を明暗で
  for (const size of PANEL2_INBOX_SIZES) job("notify", `notify-${sized(size)}`, (ctx) => panel2InboxShots({ ...ctx, scene: inboxScenes[0], size }));
  // 「サインイン」の画面とアカウントの通知のカード（#1409）。444px・1440px を明暗で
  for (const size of PANEL2_SIGNIN_SIZES) job("signin", `signin-${sized(size)}`, (ctx) => panel2SigninShots({ ...ctx, scene: signinScene, size }));
  // 設定の「アカウント」の画面（#1425）。444px・883px・1440px を明暗で
  for (const size of PANEL2_RAIL_SIZES.filter((s) => [444, 883, 1440].includes(s.width))) job("account", `account-${sized(size)}`, (ctx) => panel2AccountShots({ ...ctx, scene: accountScene, size }));
  // フィルターの画面（#1358）。444px・1440px を明暗で。場面は、カスタムフィルターのバーの「🛟 サポート」も確かめるよう、サポートのいる supportScene
  for (const size of PANEL2_FILTER_SIZES) job("filter", `filter-${sized(size)}`, (ctx) => panel2FilterShots({ ...ctx, scene: supportScene, size }));
  // キーボードショートカット（#1379）。444px・1440px を明暗で
  for (const size of PANEL2_RAIL_SIZES.filter((s) => s.width === 444 || s.width === 1440)) {
    job("keys", `keys-${sized(size)}`, (ctx) => panel2KeysShots({ ...ctx, scenes: { rail: railScene, issues: repoIssuesScene }, size }));
  }
  // ホーム（#1348）と PR とマージの列（#1349）。場面の名前は home-<場面>（shots-panel2-home.mjs の PANEL2_HOME_SCENES）
  for (const scene of Object.keys(PANEL2_HOME_SCENES)) for (const size of panel2HomeSizes(scene)) {
    job(scene, `${scene}-${sized(size)}`, (ctx) => panel2HomeShots({ ...ctx, size, scene }));
  }

  const titles = new Set();
  for (const { title } of jobs) {
    if (titles.has(title)) throw new Error(`仕事の名前が重なっている: ${title}`);
    titles.add(title);
  }
  return jobs;
}
