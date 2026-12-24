// 書き出し（#632）。コンソールの画面を、スクリプトのない静的な HTML のモックアップにする。jobs.mjs（場面ごと）と setup.mjs・teardown.mjs（一覧のページ）から呼ぶ。場面は scenes.mjs の mockScenes。
// 仕様から作り直す Claude が見る参考実装（PoC）で、正本ではない。今の画面から機械的に書き出したもので、整えない。
// 場面ごとに、幅（360px・700px・1440px）ごとにコンソールを開いて操作し、明るい画面と暗い画面を撮る（.shots/mock-<場面>-<幅>-<明暗>.png）。
// 書き出し（--mocks）では、狭い幅（360px）と広い幅（1440px）で開いたときの DOM をコピーし、1 枚の HTML（docs/spec/mocks/<場面>.html）にする。
// コンソールの列の並べ方は JS が幅で決めた DOM に入っているので、幅で形が変わる場面は 2 つの DOM を持ち、画面の幅（MOCK_BREAK 以上なら広い形）で
// どちらを見せるかを CSS で切り替える。幅で形が変わらない場面（つながらないときのページ）は 1 つ。
// CSS はコンソールの CSS（/console.css）を 1 つの docs/spec/mocks/console.css にまとめ、各 HTML は相対パスで読む。明暗は端末の設定（prefers-color-scheme）のまま。
// html に付くフラグ（den-large など）と style（--lfbar-h など）は 2 つの DOM の入れ物に移し、CSS の中の html のフラグの規則は、入れ物のフラグと画面の幅の規則に書き換える（consoleCss）。
// コピーするときは、スクリプトを外し、サイトの中を指すリンクの href を外し、form は送れない形（method="dialog"）にする。
// アイコンの SVG は、内容を body の頭の <symbol> に 1 回ずつ置き、本文の svg は <use> で参照する。
// 書き出す HTML と CSS は、読めるよう Prettier で整形する（要素ごとに改行とタブの字下げ。見た目を変えない htmlWhitespaceSensitivity: "css"）。
// 同じ場面から同じ HTML ができるよう、ページの時計とタイムゾーンを固定し、場面の時刻をその「今」にずらす（MOCK_NOW）。React Aria が開くたびに変える id の数は、出てきた順の番号に替える。
// 書き出した後は、その HTML を file:// で狭い幅と広い幅のウィンドウで開き（外への読み込みは止めて数える）、明暗ごとに撮った画像と画素で比べる。
import { mkdir, readdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { format } from "prettier";
import { fakeTransport } from "./fake-den.mjs";
import { fakeRepos } from "./shots-repos.mjs";
import { fakeCanon } from "./shots-store.mjs";
import { fakeFilters } from "./shots-filter.mjs";
import { MEETINGS, RULES, fakeMeeting } from "./shots-meeting.mjs";
import { homeStub } from "./shots-home.mjs";
import { guideHomeData } from "./shots-guide.mjs";
import { LARGE_SCREEN, MOCK_CLOCK, MOCK_NOW, SCENES_NOW, STANDALONE_PAGES, diffLines, mockDiffs, mockScenes } from "./scenes.mjs";
import { OFFLINE_PAGE, haltPage } from "../../src/web/site-page.ts";
import { MIGRATIONS_URL, haltRequest, haltUrl } from "../../src/maintenance/migrations.ts";

/** 書き出し先。 */
export const MOCK_DIR = resolve("docs/spec/mocks");
/** 書き出す幅。360 はスマホ、700 は幅の広いスマホやタブレットの縦向き（どちらも 1 列）、1440 は大きな画面（0.875 倍、レールと一覧を並べる）。 */
export const MOCK_SIZES = [
  { width: 360, height: 800, options: {} },
  { width: 700, height: 800, options: {} },
  { width: 1440, height: 960, options: { screen: LARGE_SCREEN, hasTouch: false } },
];
const THEMES = ["light", "dark"];
/** コピーする狭い幅と広い幅。 */
const NARROW_W = 360, WIDE_W = 1440;
/** この幅（px）以上の画面では、広い幅の DOM を見せる。コンソールがペインを並べ始める幅（CSS の --two-w、800px）より少し広くする */
const MOCK_BREAK = 900;
/** 書き出しの「今」（ページの時計）とタイムゾーン。場面のデータ（「完了」の一覧の今日）も同じものから作るので、scenes.mjs に置く。 */
export { MOCK_CLOCK };
/** まとめたコンソールの CSS（docs/spec/mocks/ の中の名前）。 */
const CSS_FILE = "console.css";
/** 各場面のページの、一覧へ戻る小さなリンク（.mock-index）の書き方。 */
const INDEX_LINK = "position:fixed;z-index:2147483647;right:2px;bottom:2px;padding:1px 6px;border-radius:4px;background:rgba(127,127,127,.35);color:#fff;font:11px/1.5 system-ui,sans-serif;text-decoration:none";
/** 画素で比べるときに、違ってよい画素の割合（影の縁や字の縁の描き方の揺れ。1px ずれると 2% ほどになる）。 */
const DIFF_LIMIT = 0.005;
/** 書き出したものに残ってはいけない字（実在の名前と、前の言葉）。 */
const FORBIDDEN = ["cognitom", "polar", "lunch", "tatami", "windmill", "dotfiles", "（試し）", "盤", "帯", "札"];

const MIN = 60_000, D = 24 * 60 * MIN;

/** 「リポジトリ」の画面の repos.json と、人格ごとの直近の記録と対応中（shots-repos.mjs の fakeRepos の形）。 */
const MOCK_REPOS = {
  repos: [
    // マージを許すブランチと対象外フォルダを決めたリポジトリ（詳細の欄に出る）
    { name: "shop", repo: "example/shop", path: "~/projects/shop", emoji: "🛒", display_name: "", group: null, merge_branches: ["main", "release/*"], excluded_dirs: ["spec"], present: true },
    { name: "blog", repo: "example/blog", path: "~/projects/blog", emoji: "📝", display_name: "", group: null, present: true },
    { name: "api", repo: "example/api", path: "~/projects/api", emoji: "🔌", display_name: "", group: "work", present: true },
    // ローカルにない（クローンできる）リポジトリと、追加したばかりで絵文字のないリポジトリ
    { name: "inventory", repo: "example/inventory", path: "~/projects/inventory", emoji: "📦", display_name: "在庫", group: null, present: false },
    { name: "notes", repo: "example/notes", path: "~/projects/notes", emoji: "", display_name: "", group: null, present: true },
  ],
  groups: [null, "work"],
  activity: {
    shop: { ago: 5, text: "src/stock.ts を読んだ", working: [54] },
    "shop--調査担当": { ago: 4, text: "「redis cache ttl」を検索", working: [55] },
    "shop--レビュー": { ago: 810, text: "PR #94 の指摘を 2 件記録した" },
    "shop--デザイン": { ago: 25, text: "fix-typo に push" },
    blog: { ago: 60, text: "PR #8 を作成" },
    api: { ago: 190, text: "分類器でブロック（レビューなしのマージ）" },
  },
  // スキャン（~/projects）で見つかるもの。docs と tools は追加でき、shop-old は追加済みの example/shop を指す別の clone なので選べない
  // （一覧にある ~/projects/shop そのものは、den が黙って飛ばすので出ない）
  scan: {
    candidates: [
      { name: "docs", repo: "example/docs", path: "~/projects/docs" },
      { name: "tools", repo: "example/tools", path: "~/projects/tools" },
    ],
    conflicts: [{ name: "shop-old", repo: "example/shop", path: "~/projects/shop-old", existing: { name: "shop", repo: "example/shop", path: "~/projects/shop" } }],
    skipped: [],
  },
};
/** 保存とバックアップの設定（get_backup の形）。バックアップしている。時刻は今からのずれ。 */
const MOCK_CANON = {
  dir: "~/.config/den", account: "example-user", remote: { name: "origin", url: "https://github.com/example-user/den-config.git", repo: "example-user/den-config" },
  sync: true, visibility: "private", push: { state: "pushed", pushed_at: -3 * MIN, error: null, retry_at: null },
};
/** カスタムフィルター（get_custom_filter の text）。shop のチームのルール。 */
const MOCK_FILTER = `# shop の決まり

shop のチームの決まり。書き方は den の \`rules/filter.md\` と同じ。決まりの id は、付いてくる決まりと重ならない名前にする。

## 在庫

### 在庫の数を読み直した [shell] :stock-refresh
\`\`\`
bin/stock refresh
\`\`\`

### 在庫の数を読み直した（全店舗） [shell, important] :stock-refresh
\`\`\`
bin/stock refresh --all
\`\`\`

### 入荷を取り込んだ [shell, important] :stock-import
\`\`\`
bin/stock import arrivals.csv
\`\`\`

#### ~ 取り込む中身を見るだけ
\`\`\`
bin/stock import arrivals.csv --dry-run
\`\`\`

## 本番

### 本番に出した [docker, danger] :deploy
\`\`\`
bin/deploy production
\`\`\`

### 本番のキャッシュを消した [docker, danger] :cache-clear
\`\`\`
bin/cache clear --env production
\`\`\`
`;
/** 検証エラーにする行（「入荷を取り込んだ」の行）と、その理由。 */
const MOCK_FILTER_MISS = { line: 21, text: "「入荷を取り込んだ」になるはずが、記録にならない" };
/** 標準フィルターの一覧（list_filters の entries の形。shots-filter.mjs の ENTRIES と同じ作り）。 */
const c = (command, output = null) => ({ command, output });
const e = (section, id, ext, heading, commands, negatives = []) => ({ id, extends: ext, heading, section, commands, negatives });
const MOCK_STD = [
  e("GitHub", "issue-create", null, "issue #57 を作成", [c("gh issue create --title '在庫の数をキャッシュする' --body-file body.md", "https://github.com/example/shop/issues/57")],
    [{ reason: "読むだけ", commands: [{ command: "gh issue view 57" }] }, { reason: "結果に URL がない（作成できなかった）", commands: [{ command: "gh issue create --title x --body y" }] }]),
  e("GitHub", "create-assign", "issue-create", "issue #58 を作成（example-bot にアサイン）", [c("gh issue create -t x -F a.md --assignee example-bot", "https://github.com/example/shop/issues/58")]),
  e("GitHub", "issue-create", null, "issue blog#12 を作成", [c("gh issue create -R example/blog -t x -b y", "https://github.com/example/blog/issues/12")]),
  e("GitHub", "issue-create", null, "issue を作成", [c("gh issue create -F a.md >/dev/null")],
    [{ reason: "ヘルプを表示するだけ", commands: [{ command: "gh issue create --help | grep -i title" }] }, { reason: "ブラウザで開くだけ", commands: [{ command: "gh issue create --web -t x | cat" }] }]),
  e("GitHub", "pr-create", null, "PR #97 を作成", [c("gh pr create --fill", "https://github.com/example/shop/pull/97")]),
  e("GitHub", "pr-create", null, "PR を作成", [c("gh pr create --fill >/dev/null")]),
  ...["PR #97 をマージ", "PR blog#8 をマージ", "PR をマージ"].map((h, i) => e("GitHub", "pr-merge", null, h, [c(`gh pr merge ${97 + i} --squash`)])),
  e("GitHub", "push", null, "fix/57 に push", [c("git push origin fix/57")]),
  e("GitHub", "push-force", "push", "fix/57 に強制 push", [c("git push -f origin fix/57")]),
  e("GitHub", "push", null, "push", [c("git push")]),
  ...["sudo を実行", "su を実行 / sudo を実行", "doas を実行"].map((h) => e("権限昇格", "elevate", null, h, [c("sudo ls")])),
  e("権限昇格", "docker", null, "docker compose を実行", [c("docker compose ps")]),
  e("権限昇格", "docker-exec", "docker", "docker exec を実行", [c("docker exec -it shop-web-1 sh")]),
  e("ホストと外の操作", "publish", null, "公開（publish）", [c("npm publish")]),
  e("ホストと外の操作", "push-tag", "push", "タグを push", [c("git push --tags")]),
];
/** ログフィルターの一覧（list_log_filter の tools の形）。見つけた順に並べる。 */
const lt = (name, kind, server, def, choice, example, toggleable = true) => ({ name, kind, server, default: def, choice, shown: (choice ?? def) === "on", example, toggleable });
const MOCK_LOG = [
  lt("Bash", "tool", null, "on", null, "PR #97 を作成", false),
  lt("SendMessage", "tool", null, "on", null, "shop/調査担当 に送った", false),
  lt("Write", "tool", null, "on", null, "src/stock.ts に書き込んだ"),
  lt("Read", "tool", null, "off", "on", "Read"),
  lt("Edit", "tool", null, "on", null, "panel/cart.css を編集した"),
  lt("Grep", "tool", null, "off", null, "Grep"),
  lt("Glob", "tool", null, "off", null, "Glob"),
  lt("Agent", "tool", null, "on", null, "サブエージェントに「在庫の読み出しを探す」を頼んだ"),
  lt("AskUserQuestion", "tool", null, "on", null, "「送料をどう出しますか」と聞いた"),
  lt("WebSearch", "tool", null, "on", null, "「redis cache ttl」を検索"),
  lt("mcp__tracker__list_issues", "mcp", "tracker", "off", null, "tracker の list_issues"),
  lt("mcp__tracker__create_issue", "mcp", "tracker", "on", null, "tracker の create_issue"),
  lt("simplify", "skill", null, "on", "off", "simplify を使った"),
  lt("code-review", "skill", null, "on", null, "code-review を使った"),
];

/**
 * 更新が止まったときのページ（マイグレーションの手順が失敗した形）。手順の名前と理由は一般的なもの。
 * 手順書の URL は、本物のリポジトリでなく例のリポジトリにする。
 */
const MOCK_HALT = (() => {
  const halt = { kind: "failed", id: "0004-event-titles", reason: "database is locked" };
  const fake = (s) => s.replaceAll(MIGRATIONS_URL, "https://github.com/example/den");
  return haltPage({ request: fake(haltRequest(halt)), url: fake(haltUrl(halt)), mark: "m1" });
})();

/** リポジトリの一覧が見えているか。 */
const listShown = (page) => page.evaluate(() => {
  const el = document.getElementById("navRepos");
  return !!el && getComputedStyle(el).visibility === "visible";
});

/**
 * レールとリポジトリの一覧を見せる。一覧を並べていれば何もしない。レールを並べる幅（html の den-dock）ではレールの「☰」（#drawerMenu）、
 * 1 列ではヘッダーのバーの「☰」（#drawerBtn）で重ねて開く。
 */
async function openDrawer(page) {
  if (await listShown(page)) return;
  const docked = await page.evaluate(() => document.documentElement.classList.contains("den-dock"));
  await page.click(docked ? "#drawerMenu" : "#drawerBtn");
  await page.waitForFunction(() => getComputedStyle(document.getElementById("navRepos")).visibility === "visible");
  await page.waitForTimeout(350);
}

/** 設定のメニューの項目（id）で画面を開き、ready が出るまで待つ。 */
async function openSetting(page, id, ready) {
  await openDrawer(page);
  await page.click("#acctbtn");
  await page.waitForSelector("#acctmenu:not([hidden])");
  await page.click(`#${id}`);
  await page.waitForSelector(ready);
  await page.waitForTimeout(300);
}

/** 開いているメニュー（role=menu）が出るのを待つ。 */
const menuShown = (page) => page.waitForFunction(() => [...document.querySelectorAll("[role=menu]")].some((el) => el.checkVisibility()), null, { timeout: 5000 });

/** シートかダイアログが出て、動き（終わりのあるもの）が終わるのを待つ。 */
async function dialogShown(page) {
  await page.waitForSelector("[data-testid=dialog], [data-testid=sheet]");
  await page.waitForFunction(() => document.getAnimations().every((a) => a.playState !== "running" || a.effect?.getComputedTiming().iterations === Infinity));
  await page.waitForTimeout(400);
}

/** 「リポジトリ」の画面のカードに、直近の記録が出るのを待つ。 */
async function reposReady(page) {
  await page.waitForFunction(() => document.querySelectorAll("[data-testid=repo-card]").length > 0 && /分前/.test(document.querySelector("[data-testid=repo-list]")?.textContent ?? ""));
  await page.waitForTimeout(400);
}

/** メンバーの列が出るのを待つ（記録のない人格だけを出しているときは、その列）。 */
async function membersReady(page) {
  await page.waitForSelector("#mcols [data-member]");
  await page.waitForTimeout(600);
}

/**
 * 記録の詳細を上の端と下の端までスクロールして、読み足せる記録をすべて読み、押した項目（data-sel）を真ん中に戻す。
 * 端の近くに来ると読み足すので、項目の数が増えなくなるまで繰り返す。
 */
async function zoomAll(page) {
  const count = () => page.evaluate(() => document.querySelectorAll("#zoomScroll [data-zi]").length);
  // 項目の数が 600ms 変わらなくなるまで待つ（読み足しが遅くても、途中で次へ進まない）
  const settle = () => page.waitForFunction(() => {
    const n = document.querySelectorAll("#zoomScroll [data-zi]").length;
    const s = window.__zoomSettle;
    window.__zoomSettle = { n, t: s && s.n === n ? s.t : Date.now() };
    return Date.now() - window.__zoomSettle.t >= 600;
  }, null, { polling: 100, timeout: 15000 });
  for (let i = 0; ; i++) {
    if (i === 20) throw new Error("詳細の記録を 20 回読み足しても、項目の数が落ち着かない");
    const n = await count();
    for (const edge of ["top", "bottom"]) {
      await page.evaluate((edge) => {
        const el = document.getElementById("zoomScroll");
        el.scrollTop = edge === "top" ? 0 : el.scrollHeight;
        el.dispatchEvent(new Event("scroll"));
        window.__zoomSettle = null;
      }, edge);
      await settle();
    }
    if ((await count()) === n) break;
  }
  await page.evaluate(() => {
    document.querySelector("#zoomScroll [data-zi][data-sel]").scrollIntoView({ block: "center" });
  });
  await page.waitForTimeout(600);
}

/** 人格 id（省けばリポジトリのメイン）のメニューを、列の見出しから開く。 */
async function openPersonaMenu(page, { scope, persona = scope }) {
  await membersReady(page);
  await page.click(`[id="personaPick-${persona}"]`);
  await menuShown(page);
  await page.waitForTimeout(300);
}

/** イシューの一覧の行が出るのを待つ（一覧の中の issue と PR の行）。 */
const issuesReady = (page) => page.waitForFunction(() => document.querySelectorAll("#repoIssues li button").length > 0).then(() => page.waitForTimeout(300));

/** 場面の page ごとの、開いてからの操作。 */
const MOCK_STEPS = {
  // タイムラインは 4 件ずつ読むので、下へ送って読み終えさせ、一番上へ戻す
  home: async (page) => {
    await page.waitForSelector("[data-testid=timeline] > li", { timeout: 8000 });
    await page.waitForFunction(() => {
      const el = document.querySelector("[data-testid=home-tl]");
      if (el) el.scrollTop = el.scrollHeight;
      return !!el && !document.querySelector("[data-testid=home-more]");
    }, null, { timeout: 15000, polling: 200 });
    await page.evaluate(() => { for (const el of document.querySelectorAll("[data-testid=home-tl]")) el.scrollTop = 0; });
    await page.waitForTimeout(400);
  },
  offline: async () => {},
  halted: async () => {},
  inbox: async (page) => {
    await page.waitForSelector("[data-testid=inbox-list] ol > li[data-kind=q]");
    await page.waitForTimeout(300);
  },
  signin: async (page) => {
    await page.waitForSelector("#signin[data-state=idle]");
    await page.evaluate(() => document.activeElement?.blur());
    await page.waitForTimeout(300);
  },
  issues: issuesReady,
  "issues-merge": async (page) => {
    await issuesReady(page);
    await page.click("#mergeEdit");
    await page.waitForSelector("#mergeEditDone");
    await page.waitForTimeout(300);
  },
  // 「完了」で 🔍 を押して「送料」と入れ、全部を読み足して絞り終えるまで待つ
  "issues-done-find": async (page) => {
    await issuesReady(page);
    await page.click("#doneFindOpen");
    await page.fill("#doneFind", "送料");
    await page.waitForFunction(() => !document.querySelector("#repoIssues [role=status]") && document.querySelectorAll("#repoIssues li button").length > 0);
    await page.waitForTimeout(300);
  },
  "issues-ext": async (page) => {
    await page.waitForSelector("#extSheet li");
    await page.waitForTimeout(400);
  },
  // 広い幅はイシューと PR の列（PR の本文と指摘まで）、狭い幅はイシューの列
  issue: async (page) => {
    await page.waitForFunction(() => {
      const head = document.querySelector("section[data-pane=issue] [data-testid=issue-head], section[data-pane=pull] [data-testid=pull-head]");
      return head?.textContent.includes("#53") && !document.querySelector("[data-testid=issue-body][data-state=loading]");
    });
    await page.waitForFunction(() => !document.getElementById("pullScroll") || (document.querySelector("#repoPullBody img")?.complete && document.querySelector("#pullScroll [data-ref]")));
    await page.waitForFunction(() => [...document.querySelectorAll("#repoIssueBody img, #repoPullBody img")].every((img) => img.complete));
    await page.waitForTimeout(400);
  },
  members: membersReady,
  record: async (page) => {
    await page.waitForSelector("#record #zoomScroll [data-zi][data-sel]");
    await page.waitForTimeout(400);
    await zoomAll(page);
  },
  drawer: async (page) => {
    await membersReady(page);
    await openDrawer(page);
  },
  // 名前を入れ、引き継ぎ元のメニューで担当を選ぶ（メニューの項目の名前は、担当の名前）
  "team-sheet": async (page, scene) => {
    await membersReady(page);
    await page.locator("#memberAdd").filter({ visible: true }).first().click();
    await dialogShown(page);
    await page.locator("[data-testid=split-form] input").first().fill(scene.split.name);
    await page.click("#splitFrom");
    await menuShown(page);
    await page.getByRole("menuitemradio", { name: scene.split.from.split("--")[1] }).or(page.getByRole("menuitem", { name: scene.split.from.split("--")[1] })).first().click();
    await page.waitForFunction(() => ![...document.querySelectorAll("[role=menu]")].some((el) => el.checkVisibility()));
    await page.waitForTimeout(400);
  },
  "persona-menu": openPersonaMenu,
  // 人格のメニューの「近日の記録」（前のセッションへのリンク）を開く
  session: async (page, scene) => {
    await openPersonaMenu(page, scene);
    await page.getByRole("menuitem", { name: "近日の記録" }).click();
    await page.waitForFunction(() => [...document.querySelectorAll("[role=menu]")].filter((el) => el.checkVisibility()).length >= 2);
    await page.waitForTimeout(400);
  },
  retire: async (page, scene) => {
    await openPersonaMenu(page, scene);
    await page.getByRole("menuitem", { name: "おいとま" }).click();
    await page.waitForSelector("#retireGo");
    await dialogShown(page);
  },
  // リポジトリ。直近の記録が届くまで待つ
  repos: reposReady,
  // shop のカードの「設定」から設定を開く。狭い幅ではシート、広い幅では真ん中のダイアログ
  "repos-edit": async (page) => {
    await reposReady(page);
    await page.click("[data-testid=repo-card][data-repo=shop] [data-testid=repo-edit]");
    await page.getByLabel("マージを許すブランチ").waitFor();
    await dialogShown(page);
  },
  account: (page) => openSetting(page, "openAccount", "#account [data-profile]"),
  store: (page) => openSetting(page, "openStore", "#storeSync"),
  filter: (page) => openSetting(page, "openFilter", "#lfText"),
  "filter-std": async (page, scene) => {
    await openSetting(page, "openFilter", "#lfText");
    await page.click("#lfStd");
    await page.waitForSelector('[data-sf-row="0//issue-create"]');
    await page.fill("#sfQuery", scene.query);
    await page.waitForSelector("#sfCount");
    await page.waitForTimeout(300);
    await page.click('[data-sf-row="0//issue-create"]');
    await page.waitForTimeout(300);
  },
  "filter-failed": async (page) => {
    await openSetting(page, "openFilter", "#lfText");
    await page.evaluate((miss) => {
      window.__lf.build = { state: "failed", started_at: Date.now() - 3 * 60_000, finished_at: Date.now(), error: null, failures: [{ line: miss.line, lines: 1, text: miss.text }] };
    }, MOCK_FILTER_MISS);
    // 読み直すと、外れが届く。読み直すのは「‹」で閉じて開き直したとき
    await page.click("#lfBack");
    await page.waitForFunction(() => !document.getElementById("logFilter"));
    await page.waitForTimeout(200);
    await openSetting(page, "openFilter", "#lfMiss");
  },
  logfilter: (page) => openSetting(page, "openLogFilter", "#lgBody [data-lg-name]"),
  meeting: async (page, scene) => {
    await openSetting(page, "openMeeting", "#smList [data-sm-row]");
    await page.waitForSelector("#meetingFreq");
    await page.click(`[data-sm-row="${scene.memoryOpen}"]`);
    await page.waitForSelector(`[id="smOpen-${scene.memoryOpen}"] b`);
    await page.waitForTimeout(300);
  },
  // リポジトリのスキャン。~/projects を探し、結果の一覧が出たところ（1 列の幅では「⋯」のメニューから開く）
  "repos-scan": async (page) => {
    await reposReady(page);
    if (await page.isVisible("#repoScanOpen")) await page.click("#repoScanOpen");
    else {
      await page.click("#reposMore");
      await page.getByRole("menuitem", { name: "スキャン" }).click();
    }
    await dialogShown(page);
    await page.getByLabel("探す場所（3 階層まで）").fill("~/projects");
    await page.getByTestId("repo-scan-go").click();
    await page.waitForSelector("[data-testid=repo-scan-list]");
    await page.waitForFunction(() => /見つかった/.test(document.body.textContent));
    await page.waitForTimeout(400);
  },
  support: async (page) => {
    await openDrawer(page);
    await page.click("#navSupport");
    await page.waitForSelector("#supportDlg");
    await dialogShown(page);
  },
  banner: async (page) => {
    await issuesReady(page);
    // den からの変化の通知を断り、続けて 3 回つなげなかったら、画面の下に帯を浮かべる
    await page.evaluate(() => {
      window.__mockRefuse = true;
      window.__sseDrop();
    });
    await page.waitForSelector("[data-testid=banner]", { timeout: 25000 });
    await page.waitForTimeout(300);
  },
};

/** den からの変化の通知（/api/events）を、window.__mockRefuse の間は 503 で断る（応答がないときの帯）。代用品の den の入口を包む。 */
function refusable() {
  const inner = window.fetch;
  window.__mockRefuse = false;
  window.fetch = (input, init) => {
    const url = new URL(typeof input === "string" ? input : input.url, location.href);
    if (window.__mockRefuse && url.pathname === "/api/events") return Promise.resolve(new Response(JSON.stringify({ error: "unavailable", message: "止めています" }), { status: 503, headers: { "Content-Type": "application/json" } }));
    return inner(input, init);
  };
}

/** 設定の画面の代用品に渡す値を、ページに置く（時刻は今からのずれを、ページの今の時刻に直す）。 */
function mockSettings({ canon, filter, build, std, log, meeting, memory, memoryText, rules }) {
  const now = Date.now();
  const t = (v) => (v === null || v === undefined ? null : now + v);
  window.__canon = { ...canon, push: canon.push && { ...canon.push, pushed_at: t(canon.push.pushed_at), retry_at: t(canon.push.retry_at) } };
  window.__lf = { text: filter, toml: true, build: { state: build, started_at: null, finished_at: null, failures: [], error: null } };
  window.__sf = { entries: std, off: ["create-assign"], off_error: null };
  window.__lg = { tools: log, learned_at: now - 3 * 86_400_000, learning: false };
  window.__mt = { ...meeting, last_at: t(meeting.last_at), next_at: t(meeting.next_at), running: null, last_result: meeting.last_result && { ...meeting.last_result, finished_at: t(meeting.last_result.finished_at) } };
  window.__sm = memory.map((i) => ({ ...i, created_at: t(i.created_at), updated_at: t(i.updated_at) }));
  window.__smText = memoryText;
  window.__smRules = rules;
}

/**
 * ブラウザの中で、まとめたコンソールの CSS（console.css）を作る。ページに読ませたコンソールの CSS（/console.css）を規則ごとに書き出す。
 * html の要素の選択子（:root・html）にフラグ（クラス）が付いた規則は、2 つの DOM の入れ物（.mock-n が狭い幅、.mock-w が広い幅）に移したフラグを見る規則に書き換え、
 * 画面の幅（brk 未満は狭い幅、以上は広い幅）の @media に入れる。入れ物の中を見る規則（.den-dock .scrim など）は、入れ物にフラグがあるのでそのまま当たる。
 * 最後に、2 つの DOM の切り替えと、遷移と animation を止める規則（撮るときと同じく、有限のものは終わりの形に）を足す。
 */
function consoleCss(brk) {
  // html の要素の選択子（:root か html で始まる複合。括弧は 2 段まで）。書き換えるのは、その中の html に付くフラグ（den- で始まるクラス）だけ
  // （:root:has(.dmenu:not([hidden])) のような、ほかの要素を見るクラスは替えない）
  const ROOT = /^(:root|html)((?:\((?:[^()]|\([^()]*\))*\)|[^\s>+~(])*)/;
  const MARK = /\.(den-[\w-]+)/g;
  const NARROW = `(max-width: ${brk - 0.02}px)`, WIDE = `(min-width: ${brk}px)`;
  // :-webkit-any() は複合の選択子（> を含む :has()）を受けないので、書き換えた所は :is() にする（まとめた CSS には同じ規則の :is() の形もある）
  const moved = (part, box) => {
    const m = ROOT.exec(part);
    return `${m[0].replace(MARK, `:has(> body > .${box}.$1)`).replace(/:-webkit-any\(/g, ":is(")}${part.slice(m[0].length)}`;
  };
  // 書き出した規則（選択子と内容の組）の数。読み直して同じ数だけ読めるかを確かめる（無効な規則は読み飛ばされる）
  let count = 0;
  const ruleText = (rule) => {
    if (rule instanceof CSSStyleRule) {
      const parts = rule.selectorText.split(/,(?![^()]*\))/).map((p) => p.trim());
      const marked = parts.filter((p) => /\.den-[\w-]/.test(ROOT.exec(p)?.[0] ?? ""));
      count += 1;
      if (!marked.length) return rule.cssText;
      const plain = parts.filter((p) => !marked.includes(p));
      const body = rule.style.cssText;
      count += plain.length ? 2 : 1;
      return [
        plain.length ? `${plain.join(", ")} { ${body} }` : "",
        `@media ${NARROW} { ${marked.map((p) => moved(p, "mock-n")).join(", ")} { ${body} } }`,
        `@media ${WIDE} { ${marked.map((p) => moved(p, "mock-w")).join(", ")} { ${body} } }`,
      ].filter(Boolean).join("\n");
    }
    if (rule.cssRules && (rule instanceof CSSMediaRule || rule instanceof CSSSupportsRule || (window.CSSContainerRule && rule instanceof CSSContainerRule))) {
      return `${rule.cssText.slice(0, rule.cssText.indexOf("{")).trim()} {\n${[...rule.cssRules].map(ruleText).join("\n")}\n}`;
    }
    return rule.cssText;
  };
  const css = [...document.styleSheets].map((sheet) => [...sheet.cssRules].map(ruleText).join("\n")).join("\n");
  const mock = [
    "/* 書き出し（docs/spec/mocks/）のための規則。2 つの DOM の切り替えと、遷移と animation を止める */",
    `.mock-n{display:contents}.mock-w{display:none}`,
    `@media ${WIDE} {.mock-n{display:none}.mock-w{display:contents}}`,
    "*,*::before,*::after{animation-duration:0s!important;animation-delay:0s!important;animation-iteration-count:1!important;transition-duration:0s!important;transition-delay:0s!important;caret-color:transparent!important}",
  ].join("\n");
  return { css: `${css}\n${mock}\n`, count: count + 5 };
}

/**
 * ブラウザの中で、今の DOM をコピーする。スクリプトと外への読み込み（link）を外し、入力フィールドの値・選択を属性にコピーする。
 * サイトの中を指すリンク（http・https でない href）は href を外し、form は送れない形（method="dialog"。dialog の外では何もしない）にする。
 * 字の折り返しを詰める所（white-space が normal・nowrap）では、続く空白を 1 つにする（見た目は変わらない）。
 * スクロールした要素は、その位置を返す（mark はそのマークの頭。2 つの DOM で重ならないように）。
 */
function captureDom({ mark }) {
  // 整形（Prettier）が既定で塊（block）とみなす要素
  const BLOCK = new Set(["div", "p", "ul", "ol", "li", "dl", "dt", "dd", "section", "header", "footer", "main", "aside", "nav", "article", "h1", "h2", "h3", "h4", "h5", "h6", "form", "fieldset", "figure", "details", "summary", "dialog", "address", "blockquote", "table", "menu"]);
  const keep = [], hints = [];
  const classes = [...document.documentElement.classList];
  const root = document.documentElement;
  const clone = root.cloneNode(true);
  const src = [root, ...root.querySelectorAll("*")];
  const dst = [clone, ...clone.querySelectorAll("*")];
  const scrolls = [];
  src.forEach((el, i) => {
    const copy = dst[i];
    if (el instanceof HTMLInputElement) {
      if (el.type === "checkbox" || el.type === "radio") el.checked ? copy.setAttribute("checked", "") : copy.removeAttribute("checked");
      else copy.setAttribute("value", el.value);
    } else if (el instanceof HTMLTextAreaElement) copy.textContent = el.value;
    else if (el instanceof HTMLSelectElement) [...el.options].forEach((o, k) => (o.selected ? copy.options[k].setAttribute("selected", "") : copy.options[k].removeAttribute("selected")));
    const st = getComputedStyle(el);
    const top = el.scrollTop, left = el.scrollLeft;
    if ((top || left) && el !== root && el !== document.body) {
      copy.setAttribute("data-mock-scroll", `${mark}${scrolls.length}`);
      // 位置のマークは、この要素を基準に置く
      if (st.position === "static") copy.style.position = "relative";
      // マークは scroll-padding の内側に合わせて見せられるので、その分を足す（メンバーの左に残す列の幅）
      scrolls.push({ id: `${mark}${scrolls.length}`, top, left: left + (left ? parseFloat(st.scrollPaddingLeft) || 0 : 0) });
    }
    const collapse = st.whiteSpaceCollapse ? st.whiteSpaceCollapse === "collapse" : /^(normal|nowrap)$/.test(st.whiteSpace);
    // 整形（Prettier）に向けたマーク。空白をそのまま描く要素は内容を替えさせず、既定では塊の要素が行の中に並ぶなら、その形を伝える
    if (!collapse) keep.push(copy);
    else if (BLOCK.has(el.localName) && /^inline/.test(st.display)) hints.push([copy, st.display]);
    if (collapse && !(el instanceof HTMLTextAreaElement)) {
      el.childNodes.forEach((node, k) => {
        if (node.nodeType === Node.TEXT_NODE) copy.childNodes[k].data = node.data.replace(/[ \t\n\r\f]+/g, " ");
      });
    }
  });
  for (const el of clone.querySelectorAll("script, noscript, template, link, iframe, base")) el.remove();
  // React Aria は head の頭に style を足すので、文字コードの宣言を head の頭に戻す
  const charset = clone.querySelector("head > meta[charset]");
  if (charset) clone.querySelector("head").prepend(charset);
  for (const a of clone.querySelectorAll("a[href]")) if (!/^https?:/i.test(a.getAttribute("href"))) a.removeAttribute("href");
  for (const form of clone.querySelectorAll("form")) {
    form.removeAttribute("action");
    form.setAttribute("method", "dialog");
  }
  // コメントは、見た目にかかわらないので外す
  const comments = document.createTreeWalker(clone, NodeFilter.SHOW_COMMENT);
  const drop = [];
  while (comments.nextNode()) drop.push(comments.currentNode);
  for (const node of drop) node.remove();
  // アイコン（内容のある svg）は、内容を 1 回だけ定義する（mockPage が body の頭に <symbol> で置く）。本文の svg は属性を残し、内容を <use> の参照にする。
  // id は内容のハッシュ（FNV-1a）なので、2 つの DOM で同じ内容は同じ id になり、書き出すたびに同じになる。中に id を持つ svg は替えない
  const symbols = {};
  const hash = (s) => {
    let h = 0x811c9dc5;
    for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193) >>> 0;
    return h.toString(36);
  };
  // 描き方の属性（座標の枠と線・塗り）も symbol に移す（symbol の属性は、use の中の図に受け継がれる）。class・width・height・aria などは本文の svg に残す
  const DRAW = new Set(["viewbox", "preserveaspectratio", "fill", "fill-rule", "clip-rule", "stroke", "stroke-width", "stroke-linecap", "stroke-linejoin", "stroke-miterlimit"]);
  for (const svg of clone.querySelectorAll("body svg")) {
    if (svg.parentElement.closest("svg") || !svg.firstElementChild || svg.querySelector("[id]")) continue;
    const draw = [...svg.attributes].filter((a) => DRAW.has(a.name.toLowerCase())).map((a) => ` ${a.name}="${a.value.replace(/&/g, "&amp;").replace(/"/g, "&quot;")}"`).join("");
    const inner = svg.innerHTML;
    const id = `icon-${hash(draw + inner)}`;
    symbols[id] = { draw, inner };
    for (const a of [...svg.attributes]) if (DRAW.has(a.name.toLowerCase())) svg.removeAttribute(a.name);
    svg.innerHTML = `<use href="#${id}"></use>`;
  }
  // 整形のマークのコメント（見た目にかかわらない）。prettier-ignore は次の要素をそのまま書き、display: … は次の要素の形を伝える
  for (const copy of keep) if (!keep.some((k) => k !== copy && k.contains(copy))) copy.before(document.createComment(" prettier-ignore "));
  for (const [copy, display] of hints) if (!keep.some((k) => k.contains(copy))) copy.before(document.createComment(` display: ${display} `));
  // React Aria の id（react-aria<開くたびに変わる数>-…）は、その数を出てきた順の番号（頭は mark）に替え、書き出すたびに同じにする。
  // 同じ数は同じ番号にするので、id を参照する属性（aria-labelledby など）とのつながりは保たれる。2 つの DOM で重ならないよう、mark を頭に付ける
  const ariaIds = new Map();
  const ariaId = (value) => value.replace(/react-aria(\d+)-/g, (_, n) => {
    if (!ariaIds.has(n)) ariaIds.set(n, `${mark}${ariaIds.size}`);
    return `react-aria-${ariaIds.get(n)}-`;
  });
  for (const el of clone.querySelectorAll("*")) {
    for (const a of [...el.attributes]) {
      if (/^on/i.test(a.name)) el.removeAttribute(a.name);
      else if (a.value.includes("react-aria")) a.value = ariaId(a.value);
    }
  }
  const attrs = (el) => [...el.attributes].map((a) => [a.name, a.value]);
  return {
    scrolls, classes, symbols,
    htmlAttrs: attrs(clone).filter(([n]) => n !== "class"), bodyAttrs: attrs(clone.querySelector("body")),
    head: clone.querySelector("head").outerHTML, body: clone.querySelector("body").innerHTML,
  };
}

/**
 * 書き出すものを読める形に整える（Prettier。要素ごとに改行と、タブの字下げを入れる）。parser は "html" か "css"。
 * 見た目を変えないよう、要素の前後の空白は CSS の display に合わせて扱う（htmlWhitespaceSensitivity: "css"）。
 */
const pretty = (source, parser) => format(source, { parser, printWidth: 120, useTabs: true, htmlWhitespaceSensitivity: "css" });

/** 属性（二重引用符で囲む）に使う字を逃がす。 */
const attr = (s) => s.replace(/&/g, "&amp;").replace(/"/g, "&quot;");
const text = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;");

/**
 * 場面の 1 枚の HTML。コピーした文書の head の終わりに、まとめたコンソールの CSS（console.css）を読む link を足す（つながらないときのページは自分の CSS だけ）。
 * 幅で形が変わる場面は、2 つの DOM を、箱を作らない入れ物（.mock-n・.mock-w。display: contents）に入れ、html のフラグをその入れ物に移す。
 * スクロールしていた要素には、その位置を初めに見せるマーク（scroll-initial-target）を置く。
 */
function mockPage(scene, narrow, wide) {
  // スクロールしていた要素の中に、その位置のマークを置く（開いたときにその位置を見せる。scroll-initial-target を持たないブラウザでは一番上から）
  const marked = (cap) => cap.scrolls.reduce((html, s) => html.replace(
    new RegExp(`(<[^>]*data-mock-scroll="${s.id}"[^>]*>)`),
    `$1<i class="mock-at" aria-hidden="true" style="position:absolute;top:${s.top}px;left:${s.left}px;width:1px;height:1px;scroll-initial-target:nearest;scroll-snap-align:start;pointer-events:none"></i>`,
  ), cap.body);
  // html の style（JS が入れる --lfbar-h など）も、フラグと同じく入れ物に移す。幅で値が違っても、狭い幅と広い幅の html の属性の比べ（mockShot）をそろえるために移すだけで、
  // :root で求める値（--vb-low など）からは読まれない（応答がないときの通知を出す場面でなければ、見た目は変わらない）
  const styleOf = (cap) => cap.htmlAttrs.find(([n]) => n === "style")?.[1] ?? "";
  const box = (name, cap) => `<div class="${[name, ...cap.classes].join(" ")}"${styleOf(cap) ? ` style="${attr(styleOf(cap))}"` : ""}>${marked(cap)}</div>`;
  // アイコンの定義。2 つの DOM で使うものを、id の順に 1 回ずつ（見せない svg の中の symbol）
  const symbols = { ...narrow.symbols, ...wide?.symbols };
  const ids = Object.keys(symbols).sort();
  const sprite = ids.length ? `<svg hidden aria-hidden="true" style="display:none">${ids.map((id) => `<symbol id="${id}"${symbols[id].draw}>${symbols[id].inner}</symbol>`).join("")}</svg>` : "";
  const body = sprite + (wide ? `${box("mock-n", narrow)}${box("mock-w", wide)}` : marked(narrow));
  const toAttrs = (list) => list.map(([n, v]) => ` ${n}="${attr(v)}"`).join("");
  const htmlAttrs = toAttrs(wide ? narrow.htmlAttrs.filter(([n]) => n !== "style") : [...narrow.htmlAttrs, ["class", narrow.classes.join(" ")]].filter(([n, v]) => n !== "class" || v));
  const link = STANDALONE_PAGES.includes(scene.page) ? "" : `<link rel="stylesheet" href="${CSS_FILE}">`;
  const title = `<title>${text(scene.title)} — den のモックアップ</title>`;
  const head = narrow.head.replace(/<title>[^<]*<\/title>/, title).replace(/<\/head>$/, `${link}</head>`);
  // 一覧へ戻る小さなリンク。右下の隅に重ねる（コンソールの CSS に左右されないよう、書き方は style 属性に持つ）
  const back = `<a class="mock-index" href="index.html" title="モックアップの一覧" style="${INDEX_LINK}">一覧</a>`;
  return `<!doctype html>\n<html${htmlAttrs}>${head}<body${toAttrs(narrow.bodyAttrs)}>${body}${back}</body></html>\n`;
}

/** 書き出した HTML を並べた一覧のページ（docs/spec/mocks/index.html）。 */
export function mockIndex() {
  const rows = mockScenes.map((s) => `<li><a href="${attr(s.name)}.html"><b>${text(s.title)}</b> <code>${text(s.name)}</code></a><span>${text(s.note)}（${s.wide ? `狭い形と広い形の 2 つ` : `幅で形が変わらない`}）</span></li>`).join("\n");
  return `<!doctype html>
<html lang="ja">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>den のモックアップ</title>
<style>
:root{color-scheme:light dark;--bg:#efefef;--fg:#131313;--muted:#6b6b6b;--line:#e1e1e1;--accent:#c96442}
@media (prefers-color-scheme:dark){:root{--bg:#0b0b0b;--fg:#f9f9f9;--muted:#a3a3a3;--line:#454545;--accent:#d97757}}
body{margin:0 auto;max-width:720px;padding:16px;background:var(--bg);color:var(--fg);font:14px/1.6 system-ui,sans-serif}
h1{font-size:18px;margin:0 0 4px}
p{color:var(--muted);margin:0 0 16px}
ol{margin:0;padding:0;list-style:none;border-top:1px solid var(--line)}
li{display:flex;flex-direction:column;padding:10px 0;border-bottom:1px solid var(--line)}
a{color:var(--accent);text-decoration:none}
a:hover b{text-decoration:underline}
code{color:var(--muted);font-size:12px;margin-left:6px}
span{color:var(--muted)}
</style>
</head>
<body>
<h1>den のモックアップ</h1>
<p>コンソールの画面を、スクリプトのない静的な HTML に書き出したもの（${mockScenes.length} 場面）。仕様から作り直すときの参考実装で、正本ではありません。データはどれも架空のチーム 🛒 shop のもの。どのページも、狭い幅（${NARROW_W}px）で開いたときの画面です。幅で形が変わる場面は広い幅（${WIDE_W}px）の画面も持ち、ウィンドウの幅が ${MOCK_BREAK}px 以上なら広い形を見せます（列の並べ方は書き写した幅のまま）。${NARROW_W}px と ${WIDE_W}px のウィンドウで見ると、撮った画像と同じ見た目になります。明暗は端末の設定に従います。CSS は <code>${CSS_FILE}</code> の 1 つ。書き出し直すのは <code>just mocks</code>。</p>
<ol>
${rows}
</ol>
</body>
</html>
`;
}

/** 2 枚の PNG を、ページの中の canvas で画素ごとに比べ、明るさの違う画素の割合を返す。 */
async function diffRatio(page, a, b) {
  return page.evaluate(async ([a, b]) => {
    const load = (b64) => new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = reject;
      img.src = `data:image/png;base64,${b64}`;
    });
    const [x, y] = await Promise.all([load(a), load(b)]);
    if (x.width !== y.width || x.height !== y.height) return 1;
    const px = (img) => {
      const cv = document.createElement("canvas");
      cv.width = img.width;
      cv.height = img.height;
      const ctx = cv.getContext("2d");
      ctx.drawImage(img, 0, 0);
      return ctx.getImageData(0, 0, img.width, img.height).data;
    };
    const p = px(x), q = px(y);
    let bad = 0;
    // 明るさで比べる（重ねた層の字は灰色の縁、そうでない字は色の付いた縁で描かれ、色だけが違うことがある）
    const luma = (d, i) => 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
    for (let i = 0; i < p.length; i += 4) if (Math.abs(luma(p, i) - luma(q, i)) > 32) bad++;
    return bad / (p.length / 4);
  }, [a.toString("base64"), b.toString("base64")]);
}

/** 狭い幅と広い幅で形が変わるか（html のフラグ、DOM、スクロールの位置のどれかが違う）。 */
function mockTwo(narrow, wide) {
  // スクロールの位置と React Aria の id に付けた、2 つの DOM を分ける頭（n・w）は外して比べる
  const plain = (cap) => cap.body.replace(/data-mock-scroll="[nw](\d+)"/g, 'data-mock-scroll="$1"').replace(/react-aria-[nw](\d+)-/g, "react-aria-$1-");
  const at = (cap) => JSON.stringify(cap.scrolls.map((s) => [s.top, s.left]));
  return narrow.classes.join() !== wide.classes.join() || plain(narrow) !== plain(wide) || at(narrow) !== at(wide);
}

/** 場面のデータの時刻（キーが at・<何か>_at・last_active の数。バージョンの時刻 built_at は除く）を、書き出しの「今」にずらす。 */
const SHIFT = MOCK_NOW - SCENES_NOW;
const TIME_KEY = /(^|_)at$|^last_active$/;
function shiftTimes(value, key = "") {
  if (Array.isArray(value)) return value.map((v) => shiftTimes(v));
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, shiftTimes(v, k)]));
  return typeof value === "number" && TIME_KEY.test(key) && key !== "built_at" ? value + SHIFT : value;
}

/**
 * ホームの場面のデータ（#913）。ガイドのホーム（guideHomeData）に、ガイドの画像には出さない要素を足す。
 * 着手した PR の列（ドラフトの PR #99）、最近クローズした issue の列 3 本（PR をマージした shop#94、PR なしで完了した blog#21、閉じた PR だけで見送った shop#85）、
 * 届かなかった・断られたメッセージ、4 回以上のレビューのある api#12（den が返すのは新しい 3 回で、古い回はイシューの詳細で）、返事待ちの blog。
 * 足す issue の番号は、ほかの画面（イシューのタブなど）で使っていないものにする（同じ番号で別の issue を指さないように）。
 * 足す記録の seq は、時刻の順に合うよう、その時刻より前の一番新しい記録の次にする（元の seq は 10 倍にして間をあける）。
 */
function mockHomeData(now) {
  const data = guideHomeData(now);
  const at = (ago) => now - ago * MIN;
  const all = [...data.timeline, ...data.issues.flatMap((i) => i.events)];
  for (const e of new Set(all)) e.seq *= 10;
  const used = new Set(all.map((e) => e.seq));
  const seqAt = (t) => {
    let seq = Math.max(0, ...all.filter((e) => e.at <= t).map((e) => e.seq)) + 1;
    while (used.has(seq)) seq++;
    used.add(seq);
    return seq;
  };
  const name = (id) => {
    const p = data.personas.find((x) => x.id === id);
    return p.role ? `${p.display_name}/${p.role}` : p.display_name;
  };
  /** 記録（タイムラインのものは persona_name を持つ。issue の列のものも同じ形にする）。 */
  const ev = (persona, ago, fields) => {
    const e = { seq: seqAt(at(ago)), at: at(ago), tags: ["den"], persona, persona_name: name(persona), ...fields };
    all.push(e);
    return e;
  };
  const talk = (from, to, ago, digest, act, extra = {}) =>
    ev(from, ago, { kind: "talk", text: `💻 ${name(to)} にメッセージ`, tags: ["talk"], direction: "sent", peer: to, peer_name: name(to), msg_hash: `m${all.length}`, body: digest, digest, act, ...extra });
  const push = (persona, ago, branch) => ev(persona, ago, { kind: "command", text: `${branch} に push`, command: "git push", tags: ["github"], branch, url: `https://github.com/example/${persona.split("--")[0]}/tree/${branch}` });
  const edit = (persona, ago, path) => ev(persona, ago, { kind: "command", text: path, path, tool: "Edit", tags: ["claude"] });

  // 届かなかったメッセージと、断られたメッセージ（タイムラインに出す）。返事としてぶら下がると「· 届かず」が出ないので、近くで話していない二人にする
  const miss = [
    talk("shop", "shop--レビュー", 7, "#55 の割引の計算を、もう一度見てもらえる？", "request", { status: "undelivered" }),
    talk("blog", "shop--レビュー", 11, "記事の一覧の PR のレビューをお願い。", "request", { status: "refused" }),
  ];
  data.timeline = [...data.timeline, ...miss].sort((a, b) => b.seq - a.seq);

  // 返事待ちの人格（リポジトリの一覧の行にベル）
  data.personas = data.personas.map((p) => (p.id === "blog" ? { ...p, awaiting_reply: true } : p));

  const owner = (id) => ({ id, name: name(id) });
  const byNew = (list) => list.sort((a, b) => b.seq - a.seq);
  const item = (repo, issue, title, ownerId, fields) => ({
    repo, repo_full: `example/${repo}`, kind: "issue", issue, title, url: `https://github.com/example/${repo}/issues/${issue}`, owner: owner(ownerId),
    working: [{ ...owner(ownerId), at: at(60) }], closed_at: null, state_reason: null, pull_state: null, draft: false, pulls: [], events: [], events_more: false, questions: [], findings: [], findings_more: false, ...fields,
  });
  const pr = (repo, number, state) => ({ number, state, url: `https://github.com/example/${repo}/pull/${number}` });
  const closed = (ago, reason) => ({ working: [], closed_at: at(ago), state_reason: reason });

  // 着手した PR の列（issue を作らずに作業中に入れたドラフトの PR）
  const draft = item("shop", 99, "README の誤字を直す", "shop--デザイン", {
    kind: "pull", url: "https://github.com/example/shop/pull/99", pull_state: "open", draft: true,
    events: byNew([edit("shop--デザイン", 26, "README.md"), push("shop--デザイン", 25, "fix-typo")]),
  });

  // api#12 のレビュー。1 回目（PR #13 の指摘 a・b）は返さず、2〜4 回目を古い順に
  const finding = (label, round, ago, state, summary, extra = {}) => ({
    label, ref: `#13-${label}`, round, source: "skill", source_name: null, summary, scene: null, state, reason: null, split_to: null, at: at(ago), updated_at: at(ago), ...extra,
  });
  const rounds = [
    { round: 2, pr: 13, at: at(180), findings: [
      finding("c", 2, 180, "fixed", "振替休日を祝日に数えていない"),
      finding("d", 2, 180, "declined", "祝日の表を年ごとのファイルに分ける", { reason: "今回の範囲で十分" }),
    ] },
    { round: 3, pr: 13, at: at(90), findings: [finding("e", 3, 90, "fixed", "2027 年の表にテストがない", { source: "persona", source_name: "shop/レビュー" })] },
    { round: 4, pr: 13, at: at(20), findings: [] },
  ];
  const issues = data.issues.map((i) => (i.repo === "api" && i.issue === 12 ? { ...i, findings: rounds, findings_more: true } : i));

  // 最近クローズした issue（クローズした時刻の新しい順）
  const recent = [
    item("shop", 94, "注文の確認メールの件名を直す", "shop--調査担当", {
      ...closed(45, "completed"), pulls: [pr("shop", 95, "merged")],
      events: byNew([push("shop--調査担当", 70, "fix/94"), ev("shop--調査担当", 46, { kind: "github", text: "PR #95 をマージ", tags: ["github", "important"], url: "https://github.com/example/shop/pull/95" })]),
    }),
    item("blog", 21, "記事の一覧に下書きを出さない", "blog", {
      ...closed(130, "completed"),
      events: byNew([edit("blog", 140, "src/posts.ts"), talk("blog", "shop", 132, "下書きは前の直しで出なくなってた。#21 は閉じるね。", "notice")]),
    }),
    item("shop", 85, "送料の表を CSV で持つ", "shop--調査担当", {
      ...closed(300, "not_planned"), pulls: [pr("shop", 93, "closed")],
      events: byNew([talk("shop", "shop--調査担当", 310, "送料の表は今のままにする。PR #93 は閉じて。", "request"), ev("shop--調査担当", 301, { kind: "command", text: "PR #93 を閉じた", command: "gh pr close 93", tags: ["github"] })]),
    }),
  ];
  // PR の変化量（マージせずに閉じた PR にはない）。shop の PR はイシューのタブの場面と同じ数にする
  draft.diff = mockDiffs[99];
  for (const i of [...issues, ...recent]) i.pulls = i.pulls.map((p) => (p.state !== "closed" ?{ ...p, diff: i.repo === "shop" ? mockDiffs[p.number] : diffLines(212, 8, [[".ts", 212, 8]], [96, 0]) } : p));
  // shop#55 の PR #98 はオールグリーン（#1147）。1 列の下のスイッチでは、#55 のアイコンにチェックの丸を重ねる（#1333）
  for (const i of issues) if (i.repo === "shop" && i.issue === 55) i.pulls = i.pulls.map((p) => (p.number === 98 ? { ...p, all_green: true } : p));
  // 対応中（リポジトリ、番号の順）の後ろに、最近クローズしたもの
  data.issues = [...issues.filter((i) => i.repo === "shop"), draft, ...issues.filter((i) => i.repo !== "shop"), ...recent];
  return data;
}

/**
 * 場面を開き、撮る形にするまで操作する。ガイドの画像（shots-guide.mjs）も、同じ場面をこれで開く。
 * ページの時計を決まった時刻（MOCK_NOW）に合わせる（同じ場面から同じ HTML と画像ができるように）。時計は shots.playwright.mjs が context に入れたもので、2 度は入れない。
 * 時計はそこからふつうに進む（読み足しの間隔などが進むように）。
 * コピーするまでは数秒なので、分の単位で出す時刻は変わらない。context は MOCK_CLOCK のタイムゾーンで開いておく。
 */
export async function openMock(page, scene, { origin, addStub }) {
  await page.clock.setSystemTime(MOCK_NOW);
  if (scene.page === "offline") await page.setContent(OFFLINE_PAGE, { waitUntil: "load" });
  else if (scene.page === "halted") await page.setContent(MOCK_HALT, { waitUntil: "load" });
  else if (scene.page === "home") {
    await page.addInitScript(fakeTransport);
    await page.addInitScript(homeStub, mockHomeData(MOCK_NOW));
    await page.goto(`${origin}/`, { waitUntil: "load" });
  } else {
    await page.addInitScript(mockSettings, {
      canon: MOCK_CANON, filter: MOCK_FILTER, build: scene.lfBuild ?? "idle", std: MOCK_STD, log: MOCK_LOG, meeting: MEETINGS.weekly, memory: scene.memory ?? [], memoryText: scene.memoryText ?? {}, rules: RULES,
    });
    await addStub(page, { scope: scene.scope, payloads: shiftTimes(scene.payloads), storage: scene.storage, client: scene.client }, async () => {
      await page.addInitScript(fakeRepos, MOCK_REPOS);
      await page.addInitScript(fakeCanon);
      await page.addInitScript(fakeFilters);
      await page.addInitScript(fakeMeeting);
    });
    // 変化の通知を断る包みは、代用品の den が入口（fetch）を置いた後に包む
    await page.addInitScript(refusable);
    await page.goto(`${origin}/r/${encodeURIComponent(scene.scope)}${scene.at ?? "?view=issues"}`, { waitUntil: "load" });
    await page.waitForSelector("#navRepos [data-nav-repo]", { state: "attached" });
  }
  await page.evaluate(() => document.fonts.ready);
  await MOCK_STEPS[scene.page](page, scene);
}

/**
 * 場面を 1 つ、どの幅でも開いて撮り、狭い幅と広い幅の DOM をコピーする。write なら docs/spec/mocks/<場面>.html に書き出し、file:// で開き直して撮った画像と比べる。
 * origin はコンソールのページのサーバー、addStub は場面の代用品の den を入れる関数（shots.mjs）。違う点を出し、1 つでもあれば false を返す。
 */
export async function mockShot({ browser, scene, origin, addStub, out, write }) {
  const wrong = [];
  const errors = [];
  const caps = {};
  const shots = {};
  for (const size of MOCK_SIZES) {
    const { width, height } = size;
    const context = await browser.newContext({ viewport: { width, height }, colorScheme: "light", deviceScaleFactor: 1, ...MOCK_CLOCK, ...size.options });
    const page = await context.newPage();
    page.on("pageerror", (error) => errors.push(`${width}px: ${error.message}`));
    try {
      await openMock(page, scene, { origin, addStub });
      await page.mouse.move(0, 0);
      await page.waitForTimeout(200);
      const seen = await page.evaluate(() => document.body.innerText);
      for (const word of FORBIDDEN) if (seen.includes(word)) wrong.push(`${width}px: 残ってはいけない字が画面にある: ${word}`);
      shots[width] = {};
      for (const theme of THEMES) {
        await page.emulateMedia({ colorScheme: theme });
        await page.waitForTimeout(100);
        shots[width][theme] = await page.screenshot({ path: `${out}/mock-${scene.name}-${width}-${theme}.png`, animations: "disabled" });
      }
      await page.emulateMedia({ colorScheme: "light" });
      if (width === NARROW_W) caps.narrow = await page.evaluate(captureDom, { mark: "n" });
      if (width === WIDE_W) caps.wide = await page.evaluate(captureDom, { mark: "w" });
    } catch (error) {
      wrong.push(`${width}px: ${error.message.split("\n")[0]}`);
    }
    await context.close();
  }
  if (write && caps.narrow && caps.wide) {
    await mkdir(MOCK_DIR, { recursive: true });
    const file = resolve(MOCK_DIR, `${scene.name}.html`);
    const two = mockTwo(caps.narrow, caps.wide);
    if (two !== Boolean(scene.wide)) wrong.push(`幅で形が${two ? "変わる" : "変わらない"}のに、場面の wide が ${Boolean(scene.wide)}（一覧の添え書きと合わない）`);
    // コンソールの画面は、まとめた CSS が html のフラグを入れ物で見るので、形が変わらなくても 2 つの入れ物に入れる
    const html = await pretty(mockPage(scene, caps.narrow, two ? caps.wide : STANDALONE_PAGES.includes(scene.page) ? null : caps.narrow), "html");
    await writeFile(file, html);
    for (const word of FORBIDDEN) if (html.includes(word)) wrong.push(`書き出した HTML に残ってはいけない字がある: ${word}`);
    if (/<head[^>]*>(?!\s*<meta charset)/i.test(html)) wrong.push("head の先頭が meta charset でない");
    if (/<a\s(?![^>]*class="mock-index")[^>]*href="(?!https?:)/i.test(html)) wrong.push("サイトの中を指すリンクが残っている");
    if (/<form(?![^>]*method="dialog")/i.test(html)) wrong.push("送れる form が残っている");
    for (const [id, sym] of Object.entries(caps.wide.symbols)) if (id in caps.narrow.symbols && JSON.stringify(caps.narrow.symbols[id]) !== JSON.stringify(sym)) wrong.push(`アイコンの id が重なった: ${id}`);
    const htmlRest = (cap) => JSON.stringify(cap.htmlAttrs.filter(([n]) => n !== "style"));
    if (two && htmlRest(caps.narrow) !== htmlRest(caps.wide)) wrong.push("狭い幅と広い幅で、html の属性（class と style のほか）が違う");
    if (two && JSON.stringify(caps.narrow.bodyAttrs) !== JSON.stringify(caps.wide.bodyAttrs)) wrong.push("狭い幅と広い幅で、body の属性が違う");
    const sizeOf = (w) => MOCK_SIZES.find((s) => s.width === w);
    wrong.push(...(await mockCheck(browser, file, shots[NARROW_W], sizeOf(NARROW_W))));
    if (two) wrong.push(...(await mockCheck(browser, file, shots[WIDE_W], sizeOf(WIDE_W))));
  }
  const bad = [...wrong, ...errors.map((e) => `ページのエラー: ${e}`)];
  console.log(`${bad.length ? "NG" : "ok"}   mock-${scene.name}${bad.map((w) => `\n     ${w}`).join("")}`);
  return bad.length === 0;
}

/**
 * 書き出した HTML を file:// で size の大きさのウィンドウで開き、端末の明暗（prefers-color-scheme）を替えて、撮った画像（shots の明暗ごと）と比べる。
 * 外への読み込み（console.css のほか）とスクリプトがあれば違う点にする。違う点を返す。
 */
async function mockCheck(browser, file, shots, size) {
  const wrong = [];
  const context = await browser.newContext({ viewport: { width: size.width, height: size.height }, deviceScaleFactor: 1, colorScheme: "light", hasTouch: false });
  const outside = [];
  await context.route(/^(?!file:|about:|data:)/, (route) => {
    outside.push(route.request().url());
    return route.abort();
  });
  const page = await context.newPage();
  await page.goto(pathToFileURL(file).href, { waitUntil: "load" });
  await page.evaluate(() => document.fonts.ready);
  const scripts = await page.evaluate(() => document.querySelectorAll("script").length);
  if (scripts) wrong.push(`スクリプトが残っている（${scripts} 個）`);
  // 一覧へ戻るリンクがあり、一覧を指すか。比べるときは隠す
  const back = await page.evaluate(() => document.querySelector("a.mock-index")?.getAttribute("href") ?? null);
  if (back !== "index.html") wrong.push(`一覧へ戻るリンクがない: ${back}`);
  await page.addStyleTag({ content: ".mock-index{visibility:hidden!important}" });
  for (const theme of THEMES) {
    await page.emulateMedia({ colorScheme: theme });
    await page.mouse.move(0, 0);
    await page.waitForTimeout(150);
    const got = await page.screenshot({ animations: "disabled" });
    const ratio = await diffRatio(page, got, shots[theme]);
    if (ratio > DIFF_LIMIT) {
      await writeFile(`${resolve(".shots")}/mock-${file.split("/").pop().replace(/\.html$/, "")}-${size.width}-${theme}-html.png`, got);
      wrong.push(`${size.width}px・${theme}: 撮った画像と ${(ratio * 100).toFixed(2)}% の画素が違う`);
    }
  }
  if (outside.length) wrong.push(`外へ読みに行く: ${[...new Set(outside)].join(", ")}`);
  await context.close();
  return wrong;
}

/** 一覧のページと、まとめたコンソールの CSS（css はコンソールの CSS、/console.css の内容）を書き出す。違う点を出し、なければ true。 */
export async function writeMockIndex(browser, css) {
  await mkdir(MOCK_DIR, { recursive: true });
  await writeFile(resolve(MOCK_DIR, "index.html"), await pretty(mockIndex(), "html"));
  const context = await browser.newContext({ hasTouch: false });
  const page = await context.newPage();
  await page.setContent(`<!doctype html><html><head><style>${css}</style></head><body></body></html>`);
  const made = await page.evaluate(consoleCss, MOCK_BREAK);
  const out = await pretty(made.css, "css");
  const count = made.count;
  // 書き換えで無効な規則ができていないか。整形して書き出す CSS を読み直し、書き出した規則と同じ数だけ読めるかを比べる（無効な規則は読み飛ばされる）
  await page.setContent(`<!doctype html><html><head><style>${out}</style></head><body></body></html>`);
  const read = await page.evaluate(() => {
    const walk = (rules) => [...rules].reduce((n, r) => n + (r instanceof CSSStyleRule ? 1 : r.cssRules ? walk(r.cssRules) : 0), 0);
    return walk(document.styleSheets[0].cssRules);
  });
  await context.close();
  await writeFile(resolve(MOCK_DIR, CSS_FILE), out);
  const wrong = FORBIDDEN.filter((word) => out.includes(word)).map((word) => `${CSS_FILE} に残ってはいけない字がある: ${word}`);
  if (read !== count) wrong.push(`${CSS_FILE} に読めない規則がある（書き出した ${count}、読めた ${read}）`);
  console.log(`${wrong.length ? "NG" : "ok"}   mock-css${wrong.map((w) => `\n     ${w}`).join("")}`);
  return wrong.length === 0;
}

/**
 * 一覧のページを file:// で開き、どの場面のリンクも書き出した HTML を開けるか、一覧にない HTML が残っていないかを確かめる。違う点を出し、なければ true。
 */
export async function checkMockIndex(browser) {
  const wrong = [];
  const context = await browser.newContext({ hasTouch: false });
  const page = await context.newPage();
  await page.goto(pathToFileURL(resolve(MOCK_DIR, "index.html")).href, { waitUntil: "load" });
  const links = await page.$$eval("a[href]", (as) => as.map((a) => a.getAttribute("href")));
  const want = mockScenes.map((s) => `${s.name}.html`);
  if (links.join() !== want.join()) wrong.push(`一覧のリンクが場面と合わない: ${links.join(", ")}`);
  for (const href of links) {
    const res = await page.goto(pathToFileURL(resolve(MOCK_DIR, href)).href, { waitUntil: "load" }).catch(() => null);
    const title = res && (await page.title()).endsWith("den のモックアップ");
    if (!title) wrong.push(`一覧から開けない: ${href}`);
  }
  const extra = (await readdir(MOCK_DIR)).filter((n) => n !== "index.html" && n !== CSS_FILE && !want.includes(n));
  if (extra.length) wrong.push(`一覧にない書き出しが残っている: ${extra.join(", ")}`);
  await context.close();
  console.log(`${wrong.length ? "NG" : "ok"}   mock-index${wrong.map((w) => `\n     ${w}`).join("")}`);
  return wrong.length === 0;
}
