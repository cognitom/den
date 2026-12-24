// コンソールを確かめる場面。データは架空のもの。
// 撮影（playwright.config.mjs）では決まった「今」にし、撮るたびに同じ画像にする
const NOW = Number(process.env.DEN_SHOTS_NOW) || Date.now();
const MIN = 60_000;
const DAY = 24 * 60 * MIN;
// バージョンの時刻。撮るたびに変わらないよう固定する
const BUILT_AT = new Date("2026-11-07T14:20:00+09:00").getTime();
// 書き出し（shots-mock.mjs）の「今」（ページの時計）とタイムゾーン。MOCK_TODAY はそのタイムゾーンでの今日の 0 時
const MOCK_DAY = "2026-11-30";
export const MOCK_NOW = new Date(`${MOCK_DAY}T15:00:00+09:00`).getTime();
const MOCK_TODAY = new Date(`${MOCK_DAY}T00:00:00+09:00`).getTime();
export const MOCK_CLOCK = { timezoneId: "Asia/Tokyo", locale: "ja-JP" };

function persona(id, overrides = {}) {
  const [repo] = id.split("--");
  return {
    id,
    repo,
    repo_full: `example/${repo}`,
    display_name: repo,
    emoji: "🦊",
    role: null,
    group: null,
    repo_group: null,
    workdir: `~/projects/${repo}`,
    origin: null,
    state: "online",
    connection_known: true,
    caffeinate: false,
    session_id: `${id}-session`,
    session_url: "https://claude.ai/code/example",
    last_active: NOW - 3 * MIN,
    context_usage: { tokens: 420_000, ratio: 0.42 },
    compactions: 1,
    events: [{ seq: 1, at: NOW - 3 * MIN, kind: "den", text: "新しいセッションを始めた", tags: ["den"] }],
    merge: { mode: "none", issues: [] },
    ...overrides,
  };
}

function worker(repo, role, overrides = {}) {
  return persona(`${repo}--${role}`, { role, origin: { from: repo, at: NOW - 60 * MIN }, ...overrides });
}

const daemon = { ok: true, caffeinate: 5, max_online: 10 };
const others = [
  persona("lunch", { state: "offline", last_active: NOW - 3000 * MIN, emoji: "🥪" }),
  persona("tatami", { state: "offline", last_active: null, emoji: "📲" }),
  persona("windmill", { state: "offline", last_active: NOW - 900 * MIN, emoji: "⌨️" }),
];

const team = [
  persona("den", { caffeinate: true }),
  worker("den", "調査担当", { caffeinate: true, last_active: NOW - 20 * MIN }),
  worker("den", "デザイン", { state: "offline", last_active: NOW - 200 * MIN }),
  worker("den", "レビュー", { state: "offline", last_active: NOW - 800 * MIN }),
];

// サポート（den が持つ人格。repo は _support）。リポジトリの一覧では、連絡係の上に 1 行で出す
const support = persona("_support", { repo_full: "", display_name: "サポート", emoji: "🛟", workdir: "~/.local/state/den/support", last_active: NOW - 7 * MIN });

/** 記録の種類（den の kind）。コンソールは使わないが、kind のない記録は捨てるので付ける。 */
const kindOf = (tags) =>
  tags.includes("talk") ? "talk" : tags.includes("claude") ? "blocked" : tags.includes("web") ? "web" : tags.includes("tool") ? "tool" : tags.includes("github") ? "github" : "den";
// [seq, 何分前, 文, タグ, url, ほかのフィールド（kind・rule など）]
const event = ([seq, ago, text, tags, url, extra]) => ({ seq, at: NOW - ago * MIN, kind: kindOf(tags), text, tags, ...(url ? { url } : {}), ...extra });
const GH = "https://github.com/example/den";

// list_work の結果。形は src/desk/issue-desk.ts の RepoWorkSummary と同じ。
const issue = (number, title, ago, overrides = {}) => ({ number, title, state: "open", url: `https://github.com/example/den/issues/${number}`, assignees: [], labels: [], updated_at: NOW - ago * MIN, ...overrides });
const pull = (number, title, ago, branch, closes, overrides = {}) => ({
  number,
  title,
  state: "open",
  url: `https://github.com/example/den/pull/${number}`,
  branch,
  closes: closes.map(([repo, n]) => ({ repo, number: n, url: `https://github.com/${repo}/issues/${n}` })),
  updated_at: NOW - ago * MIN,
  merged_at: null,
  ...overrides,
});
const workAt = NOW - 2 * MIN;
const declared = (...ids) => ids.map((id, k) => ({ id, name: id.replace("--", "/"), at: NOW - (30 - k) * MIN }));
const queued = (id, position, extra = {}) => ({ owner: { id, name: id.replace("--", "/") }, position, ...extra });
/** PR の変化量（#1133）。形は den が返す diff と同じ。 */
export const diffLines = (added, removed, kinds, excluded = [0, 0]) => ({ many_files: false, added, removed, kinds: kinds.map(([name, a, r]) => ({ name, added: a, removed: r })), excluded: { added: excluded[0], removed: excluded[1] } });
/** PR のレビューの指摘。形は src/state/findings.ts の FindingRound の 1 件と同じ。 */
const finding = (issue, label, round, at, state, summary, extra = {}) => ({
  label, ref: `#${issue}-${label}`, round, source: "skill", source_name: null, summary, scene: null, state, reason: null, split_to: null, at, updated_at: at, ...extra,
});
/** 人格から利用者への質問（#607）。形は src/state/questions.ts の Question と同じ。 */
const question = (num, persona, ago, text, choices, extra = {}) => ({
  id: `#q${num}`, persona, text, choices, recommend: null, state: "waiting", answer: null, reason: null,
  created_at: NOW - ago * MIN, asked_at: NOW - ago * MIN, updated_at: NOW - ago * MIN, answered_at: null, ...extra,
});

/** 4 人のリポジトリ（den）と、オフラインのリポジトリ 3 つ。設定の画面などの、コンソールを開くだけの場面。 */
export const normalScene = { name: "normal", scope: "den", payloads: { daemon, personas: [...team, ...others] } };
/** 「リポジトリ」の画面（#1204）の場面のリポジトリ 1 つ分の人格。rows は [担当の名前（メインは null）, 状態, 何分前, ほかのフィールド]。 */
const repoPeople = (repo, emoji, rows, extra = {}) => rows.map(([role, state, ago, own]) => {
  const fields = { emoji, state, last_active: ago === null ? null : NOW - ago * MIN, ...extra, ...own };
  return role ? worker(repo, role, fields) : persona(repo, fields);
});
/** 「リポジトリ」の画面の場面。リポジトリの一覧と、人格ごとの直近の記録は shots-repos.mjs の SEED。 */
export const reposScene = {
  name: "repos", scope: "den",
  payloads: {
    daemon,
    personas: [
      ...repoPeople("recipes", "🍳", [[null, "offline", 2000]], { display_name: "レシピ集" }),
      ...repoPeople("momy", "💻", [[null, "offline", null]]),
      ...repoPeople("dotfiles", "🔧", [[null, "offline", 900], ["調査", "offline", 1200]]),
      ...repoPeople("den", "🦊", [
        [null, "online", 3, { awaiting_reply: true, merge: { mode: "issues", issues: [57] } }],
        ["調査担当", "online", 20],
        ["デザイン", "offline", 200],
        ["レビュー", "offline", 800, { merge: { mode: "all", issues: [] } }],
      ]),
      ...repoPeople("api", "🔌", [[null, "online", 12], ["移行", "error", 40]]),
      ...repoPeople("library", "📚", [[null, "starting", 8], ["検索", "offline", 300], ["画像と音声の取り込みとキャッシュの見直し", "online", 1, { awaiting_reply: true, merge: { mode: "all", issues: [] } }]]),
      ...repoPeople("shop", "🛒", [[null, "online", 30], ["決済", "offline", 500], ["在庫", "offline", 600], ["レビュー", "offline", 700]]),
      ...repoPeople("blog", "📝", [[null, "offline", 3000], ["校正", "offline", 3100]]),
      ...repoPeople("web", "🌐", [[null, "offline", 4000], ["画面", "offline", 4100], ["計測", "offline", 4200]]),
      ...repoPeople("notes", "📓", [[null, "offline", 5000]]),
      ...repoPeople("infra", "🧱", [[null, "offline", 6000], ["監視", "offline", 6100], ["費用", "offline", 6200]]),
      ...repoPeople("cli", "⌨️", [[null, "offline", 7000], ["配布", "offline", 7100]]),
      ...repoPeople("docs", "📖", [[null, "offline", 8000], ["翻訳", "offline", 8100]]),
    ],
  },
};
/** サポートと連絡係のいる場面（#483）。den とこのコンソールのバージョンも返す。 */
export const supportScene = {
  name: "support",
  scope: "den",
  client: { commit: "41c65f0", built_at: BUILT_AT },
  payloads: { daemon: { ...daemon, liaison: "running", build: { commit: "9c067a9", built_at: BUILT_AT - 50 * MIN } }, personas: [...team, support, ...others] },
};

// 通知の画面（#1070）。見本（デザインキャンバスの Ib1〜Ib4）と同じ並び。表示中のリポジトリは den。
// 🔌 api の連絡 #q35（2 分前）、🐧 polar の承認 #q34（4 分前）、🦊 den/バグ の質問 #q33（6 分前、1 番目を勧める）が答えを待つ。
// den の答え済みの質問 #q31 と取り下げた質問 #q32 は、通知の画面に出さない。
// order は通知の画面に並ぶカードの質問の id（新しい順）
const inboxPersonas = [
  ...team,
  worker("den", "バグ", { state: "offline", last_active: NOW - 6 * MIN, awaiting_reply: true }),
  persona("polar", { emoji: "🐧", last_active: NOW - 4 * MIN, awaiting_reply: true }),
  persona("api", { emoji: "🔌", last_active: NOW - 2 * MIN }),
  ...others,
];
export const inboxScenes = [undefined, "dark"].map((colorScheme) => ({
  name: `inbox${colorScheme ? "-dark" : ""}`,
  scope: "den",
  colorScheme,
  order: ["#q35", "#q34", "#q33"],
  payloads: {
    daemon: { ...daemon, questions_rev: { den: 2, polar: 1, api: 1 } },
    personas: inboxPersonas,
    questions: [
      question(31, "den", 40, "前の質問", ["はい", "いいえ"], { state: "answered", answer: { choice: "はい", text: null }, answered_at: NOW - 35 * MIN }),
      question(32, "den", 30, "取り下げた質問", ["はい", "いいえ"], { state: "withdrawn", reason: "利用者が取り下げた" }),
      question(33, "den--バグ", 6, "再現した手順では、ログの読み込みが 2 回走っています。先に重複を止めてから、遅い原因を調べますか。", ["重複を止めてから調べる", "このまま原因を調べる"], { recommend: 1 }),
      question(34, "polar", 4, "PR #88 をマージしてよいですか。レビューの指摘はすべて直しました。", ["承認"], { kind: "approval" }),
      question(35, "api", 2, "本番のデプロイが終わりました。エラーは出ていません。", [], { kind: "notice" }),
    ],
  },
}));

// Claude にサインインし直す（#1409。shots-panel2-signin.mjs と test/console-signin.test.tsx）。表示中のリポジトリは den。
// サポートの名前のアカウントの通知 #q51（3 分前。~/.claude-librize のサインインが切れた）が答えを待つ。signin は stub.mjs のサインインの代用品の始めの様子で、
// 済んだら期限は 2/20（撮るたびに替わらないよう、日を決めておく）。fail なら、コードを送ると失敗にする
export const SIGNIN_PROFILE = "~/.claude-librize";
export const SIGNIN_EXPIRES_AT = new Date(2027, 1, 20, 12).getTime();
export const signinScene = {
  name: "signin",
  scope: "den",
  payloads: {
    daemon: { ...daemon, questions_rev: { _support: 1 } },
    personas: [...team, support, ...others],
    questions: [question(51, "_support", 3, `Claude のサインイン（${SIGNIN_PROFILE}）が切れました。`, [], { kind: "account", profile: SIGNIN_PROFILE })],
    signin: { profile: SIGNIN_PROFILE, stage: "expired", expires_at: SIGNIN_EXPIRES_AT },
  },
};

// 設定の「アカウント」の画面（#1425。shots-panel2-account.mjs と test/console-account.test.tsx）。den が見張るプロファイル 3 つを、2 つのアカウントの段にまとめる。
// 個人のアカウント（メールアドレスの段）に ~/.claude（2/14 まで）と ~/.claude-dotfiles（もうすぐ切れる）、Team の librize の段に ~/.claude-librize（切れた）。
// 期限は撮るたびに替わらないよう、日を決めておく（段階は den が決めたものとして持つ）
const ACCOUNT_EMAIL = "tsutomu@example.com";
export const accountSignins = [
  { profile: "~/.claude", repos: 14, logged_in: true, expires_at: new Date(2027, 1, 14, 12).getTime(), stage: null, account: { email: ACCOUNT_EMAIL, org: `${ACCOUNT_EMAIL}'s Organization`, team: false } },
  { profile: "~/.claude-dotfiles", repos: 1, logged_in: true, expires_at: new Date(2027, 0, 20, 9).getTime(), stage: "soon", account: { email: ACCOUNT_EMAIL, org: `${ACCOUNT_EMAIL}'s Organization`, team: false } },
  { profile: SIGNIN_PROFILE, repos: 3, logged_in: true, expires_at: new Date(2026, 11, 1, 9).getTime(), stage: "expired", account: { email: ACCOUNT_EMAIL, org: "librize", team: true } },
];
/** 書き出し（mockScenes の account）のプロファイル。実在の名前を避け、形は accountSignins と同じ。 */
const MOCK_EMAIL = "you@example.com";
const mockSignins = [
  { ...accountSignins[0], account: { email: MOCK_EMAIL, org: `${MOCK_EMAIL}'s Organization`, team: false } },
  { ...accountSignins[1], profile: "~/.claude-side", account: { email: MOCK_EMAIL, org: `${MOCK_EMAIL}'s Organization`, team: false } },
  { ...accountSignins[2], profile: "~/.claude-acme", account: { email: MOCK_EMAIL, org: "Acme", team: true } },
];
export const accountScene = {
  name: "account",
  scope: "den",
  payloads: { ...signinScene.payloads, signins: accountSignins },
};

// リポジトリの画面のレールと一覧（#1152。shots-panel2.mjs と shots-panel2-keys.mjs）。19 のリポジトリのうち、オンラインのいるのは 7 つ、残りは全員オフライン。
// den・polar・web は返事待ちのいるリポジトリ（den は 1 人がエラー）、monorepo は 14 人（状態の丸が折り返す）。並ぶ順は order
const railRepo = (repo, emoji, ago, states = ["offline"], extra = {}) => states.map((state, i) => i === 0
  ? persona(repo, { emoji, state, last_active: NOW - ago * MIN, ...extra })
  : worker(repo, `担当${i}`, { state, last_active: NOW - (ago + i) * MIN }));
export const railScene = {
  name: "rail",
  scope: "den",
  order: ["den", "polar", "api", "web", "monorepo", "dotfiles", "acme", "blog", "lunch", "tatami", "windmill", "garden", "kitchen", "atlas", "bento", "compass", "a-rather-long-repository-name", "ferry", "harbor"],
  payloads: {
    daemon: { ...daemon, liaison: "running", build: { commit: "41c65f0", built_at: BUILT_AT }, questions_rev: { den: 1, polar: 1, web: 1 } },
    personas: [
      ...railRepo("den", "🦊", 1, ["online", "online", "error", "offline"], { awaiting_reply: true }),
      ...railRepo("polar", "🐧", 5, ["online", "offline"], { awaiting_reply: true }),
      ...railRepo("api", "🔌", 10, ["starting", "online"]),
      ...railRepo("web", "🌐", 15, ["online"], { awaiting_reply: true }),
      ...railRepo("monorepo", "🏢", 20, ["online", "online", "online", ...Array(11).fill("offline")]),
      ...railRepo("dotfiles", "🔧", 40, ["online"]),
      ...railRepo("acme", "📚", 50, ["online", "offline"]),
      ...[["blog", "📝", ["offline", "offline"]], ["lunch", "🥪"], ["tatami", "📲"], ["windmill", "⌨️"], ["garden", "🌱"], ["kitchen", "🍳"], ["atlas", "🗺️"], ["bento", "🍱"], ["compass", "🧭"], ["a-rather-long-repository-name", "📦", ["offline", "offline", "offline"]], ["ferry", "⛴️"], ["harbor", "⚓"]]
        .flatMap(([repo, emoji, states], i) => railRepo(repo, emoji, 300 + i * 100, states)),
      support,
    ],
    questions: [
      question(41, "den", 6, "ログの読み込みが 2 回走っています。先に重複を止めますか。", ["重複を止める", "このまま進める"], { recommend: 1 }),
      question(42, "polar", 4, "PR #88 をマージしてよいですか。", ["承認"], { kind: "approval" }),
      question(43, "web", 2, "本番のデプロイが終わりました。", [], { kind: "notice" }),
    ],
  },
};

// リポジトリの画面のメンバーの列（#1159。shots-panel2-members.mjs）。表示中のリポジトリは den。並ぶ順は columns（出来事の列の後に、メンバー。待っている増やしは引き継ぎ元の後ろ）。
// team はリポジトリ 1 つ分の記録（list_repo_timeline の形。新しい順）。memberRows の前に、3 人とリポジトリの古い記録を 240 件置く（1 回では読み切れない）。テストには記録がない。
// リポジトリの記録と全体の記録（担当が「リポジトリ」「全体」）は、左端の出来事の列に出る（#1160）
const memberId = (role) => (role === "メイン" ? "den" : `den--${role}`);
// [何分前, 担当, 文, タグ, url] か、メッセージ [何分前, 送り主, 宛先, 要約（まだなければ null）, 届き方]
const memberRows = [
  [59, "リポジトリ", "issue #55 が開かれた", ["github"], `${GH}/issues/55`],
  [43, "リポジトリ", "PR #95 がマージされた", ["github", "important"], `${GH}/pull/95`],
  [42, "リポジトリ", "issue #51 が閉じられた", ["github"], `${GH}/issues/51`],
  [25, "全体", "den を v1.42.0 に更新した", ["den"]],
  [23, "リポジトリ", "PR #98 の CI が通った", ["github"], `${GH}/pull/98`],
  [5, "リポジトリ", "PR #99 が開かれた", ["github"], `${GH}/pull/99`],
  // レポートの記録は、メンバーの画面に出ない（#1189）
  [13, "全体", "速報（#3）を頼んだ", ["den", "report"]],
  [58, "メイン", "issue #51 を読んだ", ["github"], `${GH}/issues/51`],
  [57, "レビュー", "PR #95 を読んだ", ["github"], `${GH}/pull/95`],
  [55, "レビュー", "メイン", "PR #95 を見たよ。日付が空のときのテストも足してほしい。", "delivered"],
  [52, "メイン", "test/orders.test.ts", ["tool"]],
  [51, "メイン", "npm test test/orders.test.ts", ["shell"]],
  [50, "メイン", "fix/51 に push", ["github"], `${GH}/tree/fix/51`],
  [49, "メイン", "レビュー", "足して push したよ。", "delivered"],
  [47, "レビュー", "メイン", "いいと思う。", "delivered"],
  [45, "デザイン", "issue #55 を作成", ["github"], `${GH}/issues/55`],
  [44, "メイン", "PR #95 をマージ", ["github", "important"], `${GH}/pull/95`],
  [40, "調査担当", "fix/55 に切り替え", ["github"]],
  [34, "調査担当", "デザイン", "#55 の PR #98 のレビューをお願い。", "delivered"],
  [32, "デザイン", "PR #98 を読んだ", ["github"], `${GH}/pull/98`],
  [31, "デザイン", "src/coupon.ts", ["tool"]],
  [30, "デザイン", "npm test test/coupon.test.ts", ["shell"]],
  [28, "調査担当", "レビュースキルを実行", ["tool"]],
  [26, "調査担当", "PR #98 の指摘を 3 件記録", ["github"]],
  [24, "調査担当", "止められた操作: sudo apt install とても長い文の出来事は 1 行で切る", ["shell", "danger"]],
  [20, "メイン", "lunch", "#54 を任せたよ。確認メールに送料の行を足してほしい。", "delivered"],
  [18, "メイン", "src/mail.ts", ["tool"]],
  [14, "lunch", "メイン", "送料の表が古いままだった。直して push したよ。", "delivered"],
  [12, "デザイン", "調査担当", "PR #98 の割引の計算を読んだよ。直す所はなさそう。", "delivered"],
  [9, "メイン", "lunch", "ありがとう。PR を出したら教えて。", "undelivered"],
  [6, "調査担当", "fix/55 に push", ["github"], `${GH}/tree/fix/55`],
  [3, "レビュー", "PR #99 を読んだ", ["github"], `${GH}/pull/99`],
  [2, "デザイン", "メイン", "盤の見本を 2 つ置いたよ。", "delivered"],
  [1, "メイン", "デザイン", null, "delivered"],
];
const memberTeam = (() => {
  const old = Array.from({ length: 240 }, (_, i) => (i % 8 === 7 ? [70 + (240 - i) * 3, "リポジトリ", `古い PR #${i + 1} が開かれた`, ["github"]] : [70 + (240 - i) * 3, ["メイン", "デザイン", "調査担当"][i % 3], `src/old-${i + 1}.ts`, ["tool"]]));
  return [...old, ...memberRows.toSorted((a, b) => b[0] - a[0])].map((r, i) => {
    const head = { seq: i + 1, at: NOW - r[0] * MIN };
    if (r[1] === "リポジトリ" || r[1] === "全体") return { ...head, kind: kindOf(r[3]), text: r[2], tags: r[3], scope: r[1] === "全体" ? "den" : "repo", repo: r[1] === "全体" ? null : "den", persona: null, ...(r[4] ? { url: r[4] } : {}) };
    if (Array.isArray(r[3])) return { ...head, kind: kindOf(r[3]), text: r[2], tags: r[3], scope: "persona", persona: memberId(r[1]), ...(r[4] ? { url: r[4] } : {}) };
    const id = (name) => (name === "lunch" ? name : memberId(name));
    return { ...head, kind: "talk", text: "メッセージ", tags: ["talk"], scope: "den", persona: null, from_persona: id(r[1]), to_persona: id(r[2]), status: r[4], body: r[3] ?? "", ...(r[3] ? { digest: r[3], flaggable: true } : {}) };
  }).reverse();
})();
export const membersScene = {
  name: "members",
  scope: "den",
  // メインだけが、最後の点線の後に画面より長く記録している形の記録（#1160）
  solo: [...Array.from({ length: 60 }, (_, i) => ({ seq: 1060 - i, at: NOW - MIN * (0.1 + i * 0.05), kind: "tool", text: `src/solo-${60 - i}.ts`, tags: ["tool"], scope: "persona", persona: "den" })), ...memberTeam],
  columns: ["den の出来事", "メイン", "デザイン", "ドキュメント", "調査担当", "レビュー", "テスト"],
  payloads: {
    daemon: { ...railScene.payloads.daemon, questions_rev: { den: 1 }, splits: [{ id: "den--ドキュメント", repo: "den", name: "ドキュメント", group: null, from: "den--デザイン", from_name: "den/デザイン", asked_at: NOW - MIN }] },
    personas: [
      persona("den", { caffeinate: true, last_active: NOW - MIN, merge: { mode: "issues", issues: [51, 54] }, sessions: [{ session_id: "s2", url: "https://claude.ai/code/example-s2", started_at: NOW - 30 * 60 * MIN, ended_at: NOW - 20 * 60 * MIN }] }),
      worker("den", "デザイン", { last_active: NOW - 2 * MIN }),
      worker("den", "調査担当", { last_active: NOW - 6 * MIN, merge: { mode: "issues", issues: [55] } }),
      worker("den", "レビュー", { last_active: NOW - 7 * MIN, merge: { mode: "all", issues: [] } }),
      worker("den", "テスト", { state: "offline", last_active: NOW - 900 * MIN }),
      ...railScene.payloads.personas.filter((p) => p.repo !== "den"),
    ],
    questions: [
      question(61, "den--デザイン", 5, "盤の帯の色を、今の茶色のままにしますか。", ["今のままにする", "灰色にする"], { recommend: 1 }),
    ],
    team: { den: memberTeam },
  },
};

// 例のチーム。表示するリポジトリは 🛒 shop（メインと、調査担当・デザイン・レビューの担当）、ほかのリポジトリは 📝 blog と 🔌 api（絵文字は用途が読めるもの）。
// アプリの den と見分けるため、人格の例に den を使わない。ガイド（docs/guide/）の画像、リポジトリの画面の場面、書き出しの場面（mockScenes）が使う
const GUIDE = "shop";
const GUIDE_GH = `https://github.com/example/${GUIDE}`;
const guidePersona = (id, overrides = {}) => persona(id, { emoji: "🛒", ...overrides });
const guideWorker = (role, overrides = {}) => worker(GUIDE, role, { emoji: "🛒", ...overrides });
const guideTeam = [
  guidePersona(GUIDE, { caffeinate: true, merge: { mode: "issues", issues: [53] } }),
  guideWorker("調査担当", { caffeinate: true, last_active: NOW - 20 * MIN }),
  guideWorker("デザイン", { state: "offline", last_active: NOW - 200 * MIN }),
  guideWorker("レビュー", { state: "offline", last_active: NOW - 800 * MIN }),
  persona("blog", { state: "offline", last_active: NOW - 900 * MIN, emoji: "📝" }),
  persona("api", { state: "offline", last_active: NOW - 3000 * MIN, emoji: "🔌" }),
];
const guideWork = {
  repo: GUIDE,
  repo_full: `example/${GUIDE}`,
  issues_at: workAt,
  pulls_at: workAt,
  issues: [
    issue(53, "商品の一覧に在庫の数を出す", 60, queued(GUIDE, 1, { working: declared(GUIDE) })),
    issue(54, "注文の確認メールに送料を載せる", 2 * 24 * 60, queued(GUIDE, 2)),
    issue(55, "クーポンの割引を合計に反映する", 3 * 60, queued(`${GUIDE}--調査担当`, 1, { working: declared(`${GUIDE}--調査担当`) })),
    issue(56, "商品ページの読み込みを速くする", 6 * 60, queued(`${GUIDE}--レビュー`, 1)),
    issue(90, "カートの画面で数量を変えられるようにする", 10),
    issue(91, "注文の履歴を CSV で書き出す", 2 * 60),
    issue(92, "商品の画像を遅れて読み込む", 26 * 60),
    issue(74, "送料の計算を地域ごとに分けるか検討する", 300, { later: true }),
    issue(301, "README の英語を直しました", 3 * 60, { external: true, author: "someone", colleague: { login: "someone", avatar_url: null } }),
    issue(302, "Windows で起動しない", 24 * 60, { external: true, author: "visitor-42", colleague: null }),
  ],
  pulls: [
    pull(96, "在庫の数を一覧に出す", 20, "fix/53", [[`example/${GUIDE}`, 53]]),
    pull(98, "割引を合計に反映する", 35, "fix/55", [[`example/${GUIDE}`, 55]]),
  ],
  queues: { [GUIDE]: [53, 54], [`${GUIDE}--調査担当`]: [55], [`${GUIDE}--レビュー`]: [56] },
};
// 書き出しの場面（mockScenes）の記録と会話。詳細で全文を読む長いもの（複数行のコマンド、長い会話）を混ぜる
const GH_PR = "gh pr";
const GUIDE_REVIEW = [`${GUIDE}--レビュー`, `🛒 ${GUIDE}/レビュー`];
const GUIDE_RESEARCH = [`${GUIDE}--調査担当`, `🛒 ${GUIDE}/調査担当`];
const reviewLong = [
  "#146 を見たよ。キャッシュの持ち方は #145 のとおりで、大きな問題はなさそう。2 つ直してほしい。",
  "",
  "1. 在庫を直す所が、管理画面と入荷の取り込みの 2 か所あるのに、キャッシュを消してるのは管理画面だけ。入荷のあと 1 分くらい古い数が出る。",
  "2. 1 分が直書きになってる。設定に出して、テストでは短くできるようにしてほしい。",
  "",
  "テストで時計を進めて確かめてるのはいいね。直したら教えて。",
].join("\n");
const researchLong = [
  "#145 の調べがついたよ。",
  "",
  "- 在庫の数は 1 分だけキャッシュすれば、表示が古くなりすぎない",
  "- 売り切れの直前だけは古い数が困るので、残りが 5 個を切ったらキャッシュを使わない",
  "- redis の TTL で持てば、消し忘れても 1 分で戻る",
].join("\n");
// 記録の issue と PR の番号を、イシューの一覧（guideWork）とつながる番号にする（下の行は書いたときの番号 #141〜#147 のまま）。
// 在庫のキャッシュの issue #145 → #57（閉じた）、その PR #146 → #97（マージした）、次に頼む #147 → #54（メインの作業中）。ほかの閉じたものは #49〜#52
const RECORD_NUMBERS = { 141: 49, 142: 50, 143: 51, 144: 52, 145: 57, 146: 97, 147: 54 };
const renumber = (value) => JSON.parse(JSON.stringify(value).replace(/(?<![\w.])(14[1-7])(?![\w.])/g, (n) => String(RECORD_NUMBERS[n])));
const recordRows = renumber([
  { ago: 420, text: "PR #142 をマージ", tags: ["github", "important"], url: `${GUIDE_GH}/pull/142`, extra: { tool: "Bash", command: `${GH_PR} merge 142 -R example/shop --merge`, failed: 0, branch: "fix/141" } },
  { ago: 410, text: "オフにした", tags: ["den"] },
  { ago: 240, text: "同じセッションを再開した", tags: ["den"] },
  { ago: 230, text: "issue #143 を読んだ", tags: ["github"], url: `${GUIDE_GH}/issues/143`, extra: { tool: "Bash", command: "gh issue view 143 -R example/shop", failed: 0, branch: "main" } },
  { ago: 215, text: "fix/143 に push", tags: ["github"], url: `${GUIDE_GH}/tree/fix/143`, extra: { tool: "Bash", command: "git push origin fix/143", failed: 0, branch: "fix/143" } },
  { ago: 200, text: "PR #144 を作成", tags: ["github"], url: `${GUIDE_GH}/pull/144`, extra: {
    tool: "Bash", failed: 0, branch: "fix/143", description: "PR を出す",
    command: ["f=$(mktemp) && cat > $f <<'E'", "売り切れの商品に「売り切れ」と出す。", "", "Closes #143", "E", `${GH_PR} create -R example/shop --title "売り切れの表示を足す" --body-file $f`].join("\n"),
  } },
  { ago: 190, talk: "received", peer: GUIDE_REVIEW, body: "#144 を見たよ。売り切れの商品の場合のテストも足してほしい。" },
  { ago: 185, talk: "sent", peer: GUIDE_REVIEW, body: "足して push したよ。" },
  { ago: 110, talk: "received", peer: GUIDE_RESEARCH, body: researchLong, digest: "#145 の調べがついたよ。在庫の数は 1 分だけキャッシュすれば、表示が古くなりすぎない。" },
  { ago: 105, talk: "sent", peer: GUIDE_RESEARCH, body: "ありがとう。その形で #145 を進めるね。" },
  { ago: 100, text: "issue #145 を作成", tags: ["github"], url: `${GUIDE_GH}/issues/145`, extra: {
    tool: "Bash", failed: 0, branch: "main", description: "issue を立てる",
    command: ["f=$(mktemp) && cat > $f <<'E'", "在庫の数を 1 分だけキャッシュする。", "", "## やること", "", "- 在庫の数の読み出しを 1 か所にまとめる", "- 残りが 5 個を切ったら、キャッシュを使わない", "- 管理画面と入荷の取り込みで直したら、キャッシュを消す", "", "## 確かめ方", "", "在庫を直した商品が、1 分以内に一覧の数に映ること。", "E", `gh issue create -R example/shop --title "在庫の数をキャッシュする" --body-file $f`].join("\n"),
  } },
  { ago: 75, text: "「redis cache ttl」を検索", tags: ["web"], extra: { tool: "WebSearch", branch: "fix/145" } },
  { ago: 60, text: "sudo を実行", tags: ["shell", "danger"], extra: { kind: "command", tool: "Bash", command: "sudo systemctl restart redis", description: "redis を起動し直す", failed: 0, branch: "fix/145" } },
  { ago: 55, text: "作業ディレクトリ外への書き込みをブロック", tags: ["claude", "alert"], extra: { tool: "Edit", path: "/etc/redis/redis.conf", reason_code: "outsideWritesBlocked", failed: 1, branch: "fix/145" } },
  { ago: 50, text: "fix/145 に push", tags: ["github"], url: `${GUIDE_GH}/tree/fix/145`, extra: { tool: "Bash", command: "git push origin fix/145", failed: 0, branch: "fix/145" } },
  { ago: 45, text: "PR #146 を作成", tags: ["github"], url: `${GUIDE_GH}/pull/146`, extra: {
    tool: "Bash", failed: 0, branch: "fix/145", description: "PR を出す",
    command: ["f=$(mktemp) && cat > $f <<'E'", "在庫の数を 1 分だけキャッシュする。", "", "- 在庫の数の読み出しを `stock.ts` にまとめた", "- 残りが 5 個を切ったらキャッシュを使わない", "- 管理画面で直したらキャッシュを消す", "", "Closes #145", "E", `${GH_PR} create -R example/shop --title "在庫の数をキャッシュする" --body-file $f`].join("\n"),
  } },
  { ago: 40, talk: "received", peer: GUIDE_REVIEW, body: reviewLong, digest: "#146 を見たよ。キャッシュを消す所が足りないのと、1 分を設定に出してほしい。" },
  { ago: 30, text: "マージ権を ON #145", tags: ["den", "important"] },
  { ago: 20, text: "コンテキストの残りが 10%", tags: ["den", "alert"] },
  { ago: 12, text: "PR #146 をマージ", tags: ["github", "important"], url: `${GUIDE_GH}/pull/146`, extra: { tool: "Bash", command: `${GH_PR} merge 146 -R example/shop --merge`, failed: 0, branch: "fix/145" } },
  { ago: 11, text: "マージ権を OFF #145（issue が閉じた）", tags: ["den", "important"] },
  { ago: 8, talk: "sent", peer: GUIDE_RESEARCH, body: "#146 をマージしたよ。次は #147 をお願い。" },
]);
// 共有のメモリ（会議の画面）。作業のルールの一般的な例。時刻は撮るときの今からのずれ
const memoryItem = (name, title, description, ago, persona, core = false) => ({ name, title, description, type: "feedback", created_at: -ago * DAY, updated_at: -ago * DAY, from: persona && { repo: GUIDE, persona }, core });
const guideMemory = [
  memoryItem("test-first", "テストは失敗を先に書く", "直す前に、落ちるテストを足して確かめる", 3, `${GUIDE}--レビュー`),
  memoryItem("commit-ja", "コミットの文は日本語で", "1 行目に何を変えたか、issue の番号を添える", 3, GUIDE),
  memoryItem("small-pr", "PR は小さく分ける", "1 つの PR で 1 つのことだけを変える", 10, `${GUIDE}--調査担当`),
  memoryItem("ask-one", "決めてほしいことは 1 つずつ", "相談は選択肢に番号を付けて、1 つに絞る", 10, `${GUIDE}--デザイン`, true),
  memoryItem("no-force", "force push はしない", "履歴を書き換えずに、直しのコミットを足す", 17, null, true),
  memoryItem("links", "URL は Markdown のリンクで", "全角の括弧に URL を直付けするとリンクが壊れる", 17, null),
];
const guideDaemon = { ...daemon, findings_rev: { [GUIDE]: 1 }, questions_rev: { [GUIDE]: 1 } };
/** ガイドの会議の画面の画像（shots-guide.mjs の guideMemory）。memory は共有のメモリ。 */
export const guideScene = { name: "guide-memory", scope: GUIDE, memory: guideMemory, payloads: { daemon: guideDaemon, personas: guideTeam, work: guideWork } };
// issue の本文（GitHub が描いた HTML の形）
const guideBody = (lead, todo, check) => [
  `<p dir="auto">${lead}</p>`,
  '<div class="markdown-heading" dir="auto"><h2 tabindex="-1" class="heading-element" dir="auto">やること</h2></div>',
  '<ul class="contains-task-list">',
  ...todo.map(([done, text]) => `<li class="task-list-item"><input type="checkbox" id="" disabled="" class="task-list-item-checkbox"${done ? ' checked=""' : ""}> ${text}</li>`),
  "</ul>",
  '<div class="markdown-heading" dir="auto"><h2 tabindex="-1" class="heading-element" dir="auto">確かめ方</h2></div>',
  `<p dir="auto">${check}</p>`,
].join("\n");
// PR の本文に貼る画面の画像（#1239）。外へ読みに行かないよう、SVG を data: の URL にする。rows は [名前, 値段, 右端の字（「売り切れ」なら赤いバッジ）, 色]
const shotSvg = (title, rows) => {
  const W = 560, HEAD = 44, ROW = 76;
  const row = ([name, price, side, color], k) => {
    const y = HEAD + k * ROW;
    const right = side === "売り切れ"
      ? `<rect x="${W - 112}" y="${y + 27}" width="76" height="24" rx="12" fill="#c0392b"/><text x="${W - 74}" y="${y + 44}" font-size="13" fill="#fff" text-anchor="middle">${side}</text>`
      : `<text x="${W - 112}" y="${y + 44}" font-size="13" fill="#333">${side}</text>`;
    return `<rect x="0" y="${y}" width="${W}" height="${ROW}" fill="#fff"/><line x1="0" y1="${y + ROW}" x2="${W}" y2="${y + ROW}" stroke="#e6e6e6"/>`
      + `<rect x="20" y="${y + 14}" width="48" height="48" rx="6" fill="${color}"/><text x="86" y="${y + 34}" font-size="14" fill="#222">${name}</text><text x="86" y="${y + 54}" font-size="12" fill="#666">${price}</text>${right}`;
  };
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${HEAD + rows.length * ROW}" font-family="sans-serif"><rect width="100%" height="100%" fill="#fff"/>`
    + `<rect width="${W}" height="${HEAD}" fill="#2b2b2b"/><text x="20" y="28" font-size="15" font-weight="700" fill="#fff">${title}</text>${rows.map(row).join("")}</svg>`;
  return `data:image/svg+xml,${encodeURIComponent(svg)}`;
};
/** PR の本文（GitHub が描いた HTML の形）。文と、画面の画像を 1 枚。 */
const pullBody = (lead, image, alt) => [`<p dir="auto">${lead}</p>`, `<p dir="auto"><img src="${image}" alt="${alt}" style="max-width: 100%;"></p>`].join("\n");
const STOCK_SHOT = shotSvg("商品の一覧", [["深川めし弁当", "¥980", "在庫 12", "#e9dcc6"], ["季節の幕の内", "¥1,280", "在庫 3", "#d6e4d0"], ["いなり詰め合わせ", "¥640", "売り切れ", "#ead2d4"], ["焼き鮭弁当", "¥860", "在庫 27", "#dcdcef"], ["のり弁当", "¥520", "在庫 8", "#e4e0d2"]]);
const CART_SHOT = shotSvg("カート", [["深川めし弁当 × 2", "¥980 × 2", "¥1,960", "#e9dcc6"], ["季節の幕の内", "¥1,280", "¥1,280", "#d6e4d0"], ["いなり詰め合わせ", "¥640", "¥640", "#ead2d4"], ["クーポン 10%", "割引", "−¥388", "#e4e0d2"], ["合計", "割引の後", "¥3,492", "#dcdcef"]]);
// リポジトリの画面のイシューの一覧の列（#1153。shots-panel2-issues.mjs）。データは例のチームに、キューに入った PR（#97）とイシューなし PR（#99）を足したもの。
// payloads.issues は list_working_issues の答え。対応中の #53（最後の記録は失敗したコマンド）、#54（最後の記録はリポジトリの記録で、頭は家のアイコン）、#55（最後の記録はメッセージ）に、結んだ記録を持たせる
const recordOf = (seq, id, ago, extra) => ({ seq, at: NOW - ago * MIN, persona: id, persona_name: id.replace("--", "/"), kind: "talk", tags: ["talk"], ...extra });
const workingIssue = (n, title, id, events) => ({
  repo: GUIDE, repo_full: `example/${GUIDE}`, issue: n, title, url: `${GUIDE_GH}/issues/${n}`, kind: "issue", owner: { id, name: id.replace("--", "/") },
  working: declared(id), closed_at: null, pulls: [], events, events_more: false, questions: [], findings: [],
});
// 「完了」の一覧（#1154。payloads.closed）。今日と昨日に分かれるよう、時刻は今日の 0 時（today）から決める。3 日前より前のものはオーナーが分からない
// ふだんの撮影では、プロセスのタイムゾーンでの今日の 0 時。書き出しでは、書き出しの「今」での今日の 0 時（場面の時刻は後で MOCK_NOW にずらすので、その分を戻す）
const TODAY = new Date(NOW).setHours(0, 0, 0, 0);
const MOCK_SCENE_TODAY = NOW - (MOCK_NOW - MOCK_TODAY);
const closedItem = (number, title, closed_at, role, pulls = [], extra = {}) => ({
  number, kind: "issue", title, closed_at, state_reason: "completed", pull_state: null,
  owner: role === null ? null : { id: role ? `${GUIDE}--${role}` : GUIDE, name: role === "おいとました担当" ? null : role ? `${GUIDE}/${role}` : GUIDE },
  pulls: pulls.map((n) => ({ number: n, state: "merged", url: `${GUIDE_GH}/pull/${n}` })), ...extra,
});
/** 分けた PR の変化量（src/transcript/diff-size.ts の DiffSize）。kinds は [拡張子, +, −]、ex は対象外フォルダの行数。 */
const splitSize = (added, removed, kinds, exAdded, exRemoved) => ({
  many_files: false, added, removed, kinds: kinds.map(([name, a, r]) => ({ name, added: a, removed: r })), excluded: { added: exAdded, removed: exRemoved },
});
const OLD_TITLES = ["商品の画像を遅れて読み込む", "注文の番号を検索できるようにする", "会員の住所を 2 件まで登録できるようにする", "カートの数が更新されないのを直す", "お知らせの一覧にページの切り替えを足す"];
const closedOf = (today) => [
  // diff はマージした PR の変化量（#1375。サーバーの DiffSize の形）。#49 は 2 つの PR を足した分、#47 はファイルが 100 を超える PR、#48 は PR なしで閉じたのでない
  closedItem(51, "注文の一覧を日付で絞り込む", today + (NOW - today) * 0.8, "", [95], { diff: splitSize(128, 34, [[".ts", 110, 30], [".css", 18, 4]], 42, 3) }),
  closedItem(49, "ログインの失敗をまとめて記録する", today + (NOW - today) * 0.5, "調査担当", [94, 93], { diff: splitSize(2310, 1045, [[".ts", 2200, 1000], [".md", 110, 45]], 380, 12) }),
  closedItem(48, "送料の表を CSV から読む（試作）", today + (NOW - today) * 0.2, "デザイン", [], { state_reason: "not_planned" }),
  closedItem(47, "送料の表を 2027 年分に替える", today - 5 * 60 * MIN, "", [92], { diff: { many_files: true, added: 4820, removed: 4796 } }),
  closedItem(85, "README の手順を今の形に直す", today - 7 * 60 * MIN, "デザイン", [], { kind: "pull", state_reason: null, pull_state: "merged", diff: splitSize(12, 9, [[".md", 12, 9]], 0, 0) }),
  closedItem(46, "商品の説明の改行が消えるのを直す", today - 9 * 60 * MIN, "おいとました担当", [89], { diff: splitSize(6, 2, [[".ts", 6, 2]], 14, 0) }),
  ...Array.from({ length: 64 }, (_, k) => closedItem(45 - k > 0 ? 45 - k : 1000 - k, OLD_TITLES[k % OLD_TITLES.length], today - (2 + Math.floor(k / 3)) * DAY - (3 + (k % 3)) * 60 * MIN, null, k % 4 === 3 ? [] : [88 - k > 0 ? 88 - k : 900 - k], k % 4 === 3 ? {} : { diff: splitSize(20 + k * 7, 3 + k * 2, [[".ts", 20 + k * 7, 3 + k * 2]], 10, 0) })),
];
const guideClosed = closedOf(TODAY);
export const repoIssuesScene = {
  name: "repo-issues",
  scope: GUIDE,
  // 「完了」の、日付の小見出しより上の並びと、行の 2 行目（時刻を除く）
  done: ["今日", "#51", "#49", "#48", "昨日", "#47", "#85", "#46"],
  doneMeta: ["メイン · PR #95", "調査担当 · PR #94 · PR #93", "デザイン", "メイン · PR #92", "デザイン", "おいとました担当 · PR #89", "PR #88"],
  doneCount: guideClosed.length,
  // 「完了」の 1 ページ目に入らない古い issue の番号（探すと、残りを読み足して見つける。#1335）
  oldNumber: 940,
  // 見出しと行の並び。queue は人格ごとのまとまり
  rows: ["キュー 5", "メイン 3", "#53", "#54", "#97", "調査担当 1", "#55", "レビュー 1", "#56", "イシュー 3", "#90", "#91", "#92", "要検討 1", "#74", "イシューなし PR 1", "#99"],
  notes: { "#53": "bun test が失敗", "#54": "PR #95 がマージされた", "#55": "PR #98 の割引の計算を読みました。合計の端数の丸め方だけ、ほかの割引とそろえてください。" },
  ext: ["#301 someone", "#302 visitor-42"], // 「外から」のシートの行（#1155）。一覧には並べない
  // マージ権の鍵のバッジを出す行（#1189）。#97 はキューに入った PR。#74（要検討）は、マージ権があっても出さない
  keys: ["#53", "#97", "#56", "#90"],
  // マージ権を設定している間（#1252）の、キューの行のスイッチ（受け持ちの人格のマージ権）と、薄くして押せない行
  mergeSwitches: ["#53:true", "#54:false", "#97:true", "#55:false", "#56:true"],
  mergeOff: ["#90", "#91", "#92", "#74", "#99"],
  payloads: {
    daemon: { ...daemon, liaison: "running" },
    personas: guideTeam.map((p) => (p.id === GUIDE ? { ...p, merge: { mode: "issues", issues: [53, 74, 90, 97] } } : p.id === `${GUIDE}--レビュー` ? { ...p, merge: { mode: "issues", issues: [56] } } : p)),
    closed: guideClosed,
    work: {
      ...guideWork,
      issues: guideWork.issues.map((i) => (i.number === 54 ? { ...i, working: declared(GUIDE) } : i.number === 90 ? { ...i, labels: ["enhancement"] } : i.number === 92 ? { ...i, labels: ["performance"] } : i)),
      // #98 と #97 はオールグリーン（#1147）。一覧の #55 の行のピルが緑の塗りになり、キューの PR の行 #97 に緑のチェックが付く
      pulls: [
        ...guideWork.pulls.map((pr) => (pr.number === 98 ? { ...pr, all_green: true } : pr)),
        pull(97, "注文の画面の見出しをそろえる", 50, "headings", [], { ...queued(GUIDE, 3), trusted: true, all_green: true }),
        pull(99, "README の誤字を直す", 90, "fix-typo", [], { trusted: true }),
      ],
    },
    issues: [
      workingIssue(53, "商品の一覧に在庫の数を出す", GUIDE, [
        recordOf(912, GUIDE, 3, { kind: "command", tags: ["shell"], text: "bun test が失敗", command: "bun test", failed: 1 }),
        recordOf(905, GUIDE, 20, { kind: "github", tags: ["github"], text: "PR #96 を作成", url: `${GUIDE_GH}/pull/96` }),
      ]),
      workingIssue(54, "注文の確認メールに送料を載せる", GUIDE, [
        recordOf(908, GUIDE, 25, { kind: "pr", tags: ["github"], text: "PR #95 がマージされた", url: `${GUIDE_GH}/pull/95`, scope: "repo", repo: GUIDE, persona: null, persona_name: null }),
      ]),
      workingIssue(55, "クーポンの割引を合計に反映する", `${GUIDE}--調査担当`, [
        recordOf(914, GUIDE, 0, { direction: "sent", peer: `${GUIDE}--調査担当`, peer_name: `${GUIDE}/調査担当`, text: "メッセージ", body: "…", digest: "PR #98 の割引の計算を読みました。合計の端数の丸め方だけ、ほかの割引とそろえてください。" }),
        recordOf(910, `${GUIDE}--調査担当`, 35, { kind: "github", tags: ["github"], text: "PR #98 を作成", url: `${GUIDE_GH}/pull/98` }),
      ]),
    ],
  },
};
// リポジトリの画面のイシューの詳細の列（#1156。shots-panel2-issue.mjs）。上の一覧に、PR の枠の 4 つの形と、本文、指摘を足したもの。
// #55 は行数が番号の右に収まる PR、#53 は収まらない PR、#54 はマージ先がデフォルトブランチ以外の PR、#56 は PR が 2 つ（1 つはマージ済み）
const repoPull = (n, title, ago, branch, closes, diff, extra = {}) => ({ ...pull(n, title, ago, branch, [[`example/${GUIDE}`, closes]], { diff, ...extra }), url: `${GUIDE_GH}/pull/${n}` });
const REVIEW55 = NOW - 5 * MIN;
/** 「完了」の #49 のレビュー（today は「完了」の一覧と同じ今日の 0 時）。 */
const findings49 = (today) => [
  { round: 1, pr: 93, at: today - 60 * MIN, findings: [finding(93, "a", 1, today - 60 * MIN, "fixed", "同じ相手の失敗が、日をまたぐとまとまらない")] },
  { round: 2, pr: 94, at: today - 30 * MIN, findings: [finding(94, "a", 2, today - 30 * MIN, "declined", "記録の文に相手の名前を入れる", { reason: "名前は別の列に出している" })] },
];
// ログの列（#1157。payloads.logs は get_issue_log の答え）。#55 は、メッセージ、GitHub、コマンドの記録と答えを待つ質問が混ざり、1 回（30 件）では読み終わらない。
// レビューの指摘（findings）も返るが、列には出さない。#12 はどの一覧にもない、古い閉じた issue
const LOG_ID = `${GUIDE}--調査担当`;
const logTalk = (seq, ago, sent, act, digest) => recordOf(seq, LOG_ID, ago, { direction: sent ? "sent" : "received", peer: GUIDE, peer_name: GUIDE, text: "メッセージ", body: "…", ...(act ? { act } : {}), digest });
const logRun = (seq, ago, command, extra = {}) => recordOf(seq, LOG_ID, ago, { kind: "command", tags: ["shell"], text: command, command, ...extra });
const logEdit = (seq, ago, path) => recordOf(seq, LOG_ID, ago, { kind: "command", tags: ["claude"], text: path, path, tool: "Edit" });
const logs55 = [
  repoIssuesScene.payloads.issues[2].events[0],
  logTalk(913, 4, true, "report", "PR #98 を出したよ。合計から割引を引いて、確認の画面にも割引の行を出した。"),
  repoIssuesScene.payloads.issues[2].events[1],
  // push と 2 回目の bun test は危険の記録（記録の詳細で、コマンドの地が薄い赤になる。#1302）
  logRun(909, 36, "git push", { tags: ["github", "danger"], text: "fix/55 に push" }),
  logRun(907, 41, "bun test", { tags: ["shell", "danger"] }),
  logRun(906, 44, "bun test が失敗", { failed: 1 }),
  logEdit(904, 48, "test/cart.test.ts"),
  logEdit(903, 52, "src/cart/total.ts"),
  logTalk(902, 66, false, "reply", "割引は #41 の順で計算してね。会員の割引より先に引く。"),
  logTalk(901, 70, true, "question", "クーポンと会員の割引、どちらを先に引く？"),
  logTalk(900, 95, false, "request", "#55 をお願い。クーポンの割引が合計に入っていないみたい。"),
  ...Array.from({ length: 30 }, (_, k) => (k % 3 === 2 ? logRun(899 - k, 100 + k * 5, `rg -n discount src/cart/step${k}.ts`) : logEdit(899 - k, 100 + k * 5, `src/cart/step${k}.ts`))),
];
const oldIssue = {
  ...workingIssue(12, "カートの中身を 30 日残す", GUIDE, [
    recordOf(112, GUIDE, 90 * 1440, { kind: "pr", tags: ["github"], text: "PR #14 がマージされた", url: `${GUIDE_GH}/pull/14`, scope: "repo", repo: GUIDE, persona: null, persona_name: null }),
    recordOf(110, GUIDE, 90 * 1440 + 30, { kind: "github", tags: ["github"], text: "PR #14 を作成", url: `${GUIDE_GH}/pull/14` }),
  ]),
  working: [], closed_at: NOW - 90 * DAY, state_reason: "completed", pull_state: null, pulls: [{ number: 14, state: "merged", url: `${GUIDE_GH}/pull/14`, branch: "feat/keep-cart-items-for-thirty-days-after-the-last-visit" }],
};
export const repoIssueScene = {
  ...repoIssuesScene,
  name: "repo-issue",
  payloads: {
    ...repoIssuesScene.payloads,
    daemon: { ...repoIssuesScene.payloads.daemon, findings_rev: { [GUIDE]: 1 } },
    work: {
      ...repoIssuesScene.payloads.work,
      issues: repoIssuesScene.payloads.work.issues.map((i) => ({ ...i, url: `${GUIDE_GH}/issues/${i.number}` })),
      pulls: [
        repoPull(96, "在庫の数を一覧に出す", 20, "fix/53", 53, diffLines(1290, 341, [[".ts", 1124, 302], [".css", 96, 12], [".sql", 48, 0], [".md", 22, 27]], [640, 118])),
        repoPull(98, "割引を合計に反映する", 35, "fix/55", 55, diffLines(37, 14, [[".ts", 37, 14]], [52, 3]), { all_green: true }),
        repoPull(95, "確認メールに送料を載せる", 40, "fix/54", 54, diffLines(24, 6, [[".ts", 18, 4], [".html", 6, 2]], [31, 0]), { non_default_base: "release/winter-sale" }),
        repoPull(101, "商品の画像を小さくする", 15, "fix/56-images", 56, diffLines(46, 9, [[".ts", 46, 9]], [20, 0])),
        ...repoIssuesScene.payloads.work.pulls.filter((pr) => ![96, 98].includes(pr.number)),
      ],
      closed_pulls: [repoPull(94, "商品の説明を後から読み込む", 120, "fix/56", 56, diffLines(64, 22, [[".ts", 58, 20], [".css", 6, 2]], [40, 8]), { state: "merged", merged_at: NOW - 120 * MIN, closed_at: NOW - 120 * MIN })],
    },
    findings: {
      55: [{ round: 1, pr: 98, at: REVIEW55, findings: [
        finding(55, "a", 1, REVIEW55, "open", "割引の端数を切り捨てていて、ほかの割引と 1 円ずれる"),
        finding(55, "b", 1, REVIEW55, "accepted", "割引が合計を超えると、合計がマイナスになる"),
        finding(55, "c", 1, REVIEW55, "fixed", "クーポンを外しても、割引の行が残る"),
      ] }],
      // 「完了」の #49。一覧の PR は閉じる issue を持たないので、issue の番号で引かないと出ない
      49: findings49(TODAY),
    },
    logs: {
      12: oldIssue,
      55: {
        ...repoIssuesScene.payloads.issues[2], events: logs55, findings: [{ round: 1, pr: 98, at: REVIEW55, findings: [] }],
        questions: [{ id: "#q7", persona: LOG_ID, text: "割引が合計を超えたとき、0 円にして残りの割引は捨てていい？", asked_at: NOW - 2 * MIN, state: "waiting" }],
      },
    },
    bodies: {
      12: guideBody("カートに入れた商品を、30 日のあいだ残す。", [[true, "カートの中身を保存する"]], "次の日に開いても、カートに商品が残っていること。"),
      49: guideBody("ログインの失敗を、同じ相手の分でまとめて記録する。", [[true, "失敗を 1 件ずつ記録する"], [true, "同じ相手の分をまとめる"]], "続けて失敗しても、記録が 1 行で増えること。"),
      53: guideBody("商品の一覧で、在庫の残りが分かるようにする。売り切れが近い商品を、買う前に見分けられるようにしたい。", [
        [true, "一覧の各行に、在庫の数を出す"],
        [true, "在庫が 0 の商品は「売り切れ」と出す"],
        [false, "在庫の数は 1 分ごとに読み直す"],
      ], "在庫を直した商品が、1 分以内に一覧の数に映ること。"),
      54: guideBody("注文の確認メールに、送料の行を足す。", [[true, "送料の行を足す"]], "送料のある注文で、メールに送料が出ること。"),
      55: [
        guideBody("クーポンを使ったとき、カートの合計と注文の確認の画面で、割引の後の額をそろえる。いまはカートだけが割引の後の額を出していて、確認の画面に進むと元の額に戻って見える。", [
          [true, "カートの合計から割引を引く"],
          [false, "注文の確認の画面にも割引の行を出す"],
          [false, "割引が合計を超えるときは 0 円にする"],
          [false, "割引の端数は、ほかの割引と同じく四捨五入する"],
        ], "10% のクーポンで、カートと確認の画面の合計が同じになること。"),
        `<p dir="auto">クーポンの計算は <a href="${GUIDE_GH}/issues/41">#41</a> で決めた順（クーポン、会員の割引、送料）に従う。</p>`,
      ].join("\n"),
      56: guideBody("商品ページの画像を早く出す。", [[true, "説明を後から読み込む"], [false, "画像を小さくする"]], "スマホで 2 秒以内に画像が出ること。"),
      // PR の本文（#1239）。#98 は画面の高さの 1/3 を超え、#101 は短い
      98: pullBody("カートの合計から割引を引き、注文の確認の画面にも割引の行を出します。端数はほかの割引と同じく四捨五入にそろえました。Closes #55", CART_SHOT, "カートの画面"),
      101: '<p dir="auto">商品の画像を小さくします。Closes #56</p>',
    },
  },
};
// 止めている issue を待つ issue の「#53 待ち」（#1397。shots-panel2-waiting.mjs）。上の場面に、GitHub の Blocked by を足したもの。
// #53 は open な #41、#91 は open な #90 と #92、#74 は open な #53 が止めている。#55 を止めていた #41・#42 は閉じた（バッジを出さない）。
// #54 は、ほかのリポジトリの #7 と #8 が止めている（番号が長く、狭い幅ではバッジの字を「…」で切る）
const blocker = (number, state = "open", repo = `example/${GUIDE}`) => ({ repo, number, state });
const BLOCKERS = { 53: [blocker(41)], 91: [blocker(90), blocker(92)], 74: [blocker(53)], 55: [blocker(41, "closed"), blocker(42, "closed")], 54: [blocker(7, "open", "example/warehouse"), blocker(8, "open", "example/warehouse")] };
const withBlockers = (i) => (BLOCKERS[i.number ?? i.issue] ? { ...i, blocked_by: BLOCKERS[i.number ?? i.issue] } : i);
export const waitingScene = {
  ...repoIssueScene,
  name: "waiting",
  // 一覧の行の待ちのバッジ（null は出さない）
  waiting: { "#53": "#41 待ち", "#91": "#90 #92 待ち", "#74": "#53 待ち", "#54": "example/warehouse#7 example/warehouse#8 待ち", "#55": null, "#90": null },
  payloads: {
    ...repoIssueScene.payloads,
    work: { ...repoIssueScene.payloads.work, issues: repoIssueScene.payloads.work.issues.map(withBlockers) },
    issues: repoIssueScene.payloads.issues.map(withBlockers),
  },
};
// リポジトリの画面の、押した記録の詳細（#1163。shots-panel2-record.mjs）。上の場面の #55 のログの記録を、メンバーの列と人格の記録にも置く（同じ seq）。
// 913 は本文の長いメッセージ、909 は複数行のコマンド
const recordLogs = logs55.map((e) => (e.seq === 913 ? { ...e, body: [
  "PR #98 を出したよ。",
  "",
  "- 合計から割引を引いて、確認の画面にも割引の行を出した",
  "- 割引が合計を超えるときは 0 円にしている",
  "- 端数は、ほかの割引と同じ四捨五入にそろえた",
  "",
  "10% のクーポンで、カートと確認の画面の合計が同じになるのを確かめたよ。レビューをお願い。",
].join("\n") } : e.seq === 909 ? { ...e, tool: "Bash", command: 'git add src/cart test/cart.test.ts\ngit commit -m "割引を合計に反映する（#55）"\ngit push', failed: 0, branch: "fix/55" } : e.kind === "talk" ? { ...e, body: e.digest } : e));
const recordTeam = [
  ...recordLogs.map(({ persona: id, persona_name, direction, peer, peer_name, ...e }) => (e.kind === "talk"
    ? { ...e, text: "メッセージ", scope: "den", persona: null, from_persona: direction === "sent" ? id : peer, to_persona: direction === "sent" ? peer : id, status: "delivered", flaggable: true }
    : { ...e, scope: e.scope ?? "persona", persona: id, ...(e.kind === "command" && !e.tool ? { tool: "Bash", failed: e.failed ?? 0 } : {}) })),
  { seq: 911, at: NOW - 30 * MIN, kind: "pr", text: "PR #98 が開かれた", tags: ["github"], scope: "repo", repo: GUIDE, persona: null, url: `${GUIDE_GH}/pull/98` },
].sort((a, b) => b.seq - a.seq);
/** get_persona が返す、人格 id の記録（その人格とリポジトリの記録、その人格のメッセージ）。 */
export const eventsOfTeam = (team, id) => team.filter((e) => (e.kind === "talk" && !e.persona ? e.from_persona === id || e.to_persona === id : e.persona ? e.persona === id : e.scope === "repo"));
export const recordScene = {
  ...repoIssueScene,
  name: "record",
  payloads: {
    ...repoIssueScene.payloads,
    personas: repoIssueScene.payloads.personas.map((p) => (p.repo === GUIDE ? { ...p, events: eventsOfTeam(recordTeam, p.id) } : p)),
    logs: { ...repoIssueScene.payloads.logs, 55: { ...repoIssueScene.payloads.logs[55], events: recordLogs } },
    team: { [GUIDE]: recordTeam },
  },
};
// サブエージェントが打った 9 行以上のコマンドで、下の段の字が 3 行以上に折り返す記録（915）。「解説」が出るよう、サポートも一覧に置く（#1216-a）
const recordLongTeam = [{
  seq: 915, at: NOW - MIN, kind: "command", text: "割引の計算をまとめて確かめた", tags: ["shell"], scope: "persona", persona: LOG_ID, tool: "Bash", failed: 0,
  agent: "a1b2c3", agent_name: "general-purpose", agent_description: "割引の計算と端数の丸め方を、カートと確認の画面で見比べる",
  description: "クーポンと会員の割引を合わせたときの合計を、端数の出る値段で順に計算して、2 つの画面の差を出す",
  command: ["for price in 99 101 333; do", ...Array.from({ length: 9 }, (_, i) => `  bun run src/cart/total.ts --price $price --coupon ${i + 1}`), "done"].join("\n"),
}, ...recordTeam];
export const recordLongScene = {
  ...recordScene,
  name: "record-long",
  payloads: {
    ...recordScene.payloads,
    personas: [...recordScene.payloads.personas.map((p) => (p.repo === GUIDE ? { ...p, events: eventsOfTeam(recordLongTeam, p.id) } : p)), support],
    team: { [GUIDE]: recordLongTeam },
  },
};

// 書き出し（docs/spec/mocks/）の場面（#632。shots-mock.mjs が、スクリプトのない静的な HTML に書き出す）。撮影の場面とは別に選ぶ。
// どれも例のチーム 1 つ（🛒 shop と担当 3 人、📝 blog・🔌 api、サポートと連絡係）で描く。足りない分をここで足す。
// page は開いてからの操作（shots-mock.mjs の MOCK_STEPS）。at は開くアドレスの、リポジトリの画面の ? から後ろ（省けばイシュー）。title は一覧のページに出す名前、note はその説明。
// wide は、幅で形が変わる（狭い幅 360px と広い幅 1440px の 2 つの DOM をコピーする）場面。コンソールの画面はどれも変わる（レールと一覧を並べ、列を増やす）ので既定は true。
// 書き出しのときに、2 つの DOM が本当に違うかを確かめる（違えば NG）。
const MOCK_BUILD = { commit: "a1b2c3d", built_at: BUILT_AT };
// プロファイルは 2 つ（既定と work）。🔌 api は work で動く（担当を増やすシートの分割ボタン）
const MOCK_GROUP = "work";
const mockDaemon = { ...guideDaemon, liaison: "running", build: { commit: "e4f5a6b", built_at: BUILT_AT - 50 * MIN }, groups: [null, MOCK_GROUP] };
// issue と PR のリンク先は shop のリポジトリにする（issue と pull の既定は example/den）
const mockIssue = (i) => ({ ...i, url: `${GUIDE_GH}/issues/${i.number}` });
const mockPull = (p) => ({ ...p, url: `${GUIDE_GH}/pull/${p.number}` });
// イシューに足すもの: ラベル（#90・#92）、同僚の作者（#91。画像の URL がないので頭文字）、担当が立てた issue（#92 はデザイン）、
// マージ先がデフォルトブランチ以外の PR（#96 は release/winter-sale へ）、2 つの issue を閉じる PR（#103 は #90 と #91）、
// 作業中に入った PR（#99。ホームの着手した PR の列と同じく、デザインのドラフトの PR）、どの issue も閉じない PR（#104）、
// PR の変化量（作業中の open な PR と、直近にマージされた PR。#94 はファイルが 100 を超える PR）
const DESIGN = `${GUIDE}--デザイン`;
const mockIssueExtra = {
  90: { labels: ["enhancement"] },
  91: { author: "hana-kobayashi", colleague: { login: "hana-kobayashi", avatar_url: null } },
  92: { labels: ["performance"], created_by: { id: DESIGN, name: `${GUIDE}/デザイン` } },
};
export const mockDiffs = {
  96: diffLines(38, 15, [[".ts", 37, 14], [".md", 1, 1]], [51, 7]),
  98: diffLines(19, 4, [[".ts", 19, 4]], [22, 0]),
  99: diffLines(1, 1, [[".md", 1, 1]]),
  95: diffLines(6, 6, [[".ts", 6, 6]], [14, 2]),
  94: { many_files: true, added: 1996, removed: 249 },
};
const mockWork = {
  ...guideWork,
  issues: guideWork.issues.map((i) => mockIssue({ ...i, ...mockIssueExtra[i.number] })),
  pulls: [
    // #98 はオールグリーン（#1147）
    ...guideWork.pulls.map((p) => (p.number === 96 ? { ...p, non_default_base: "release/winter-sale" } : p.number === 98 ? { ...p, all_green: true } : p)),
    pull(99, "README の誤字を直す", 25, "fix-typo", [], { ...queued(DESIGN, 1, { working: declared(DESIGN) }), trusted: true, draft: true }),
    pull(103, "カートと注文の履歴の画面を作り直す", 50, "feat/cart-history", [[`example/${GUIDE}`, 90], [`example/${GUIDE}`, 91]]),
    pull(104, "依存パッケージを更新する", 5 * 60, "deps/update", []),
  ].map((p) => mockPull({ ...p, diff: mockDiffs[p.number], ...(p.number === 96 ? { created_by: { id: GUIDE, name: GUIDE } } : {}) })),
  // #53 の前の PR。マージせずに閉じた（イシューの列の PR のリストに、閉じた PR も並ぶ）
  closed_pulls: [mockPull(pull(94, "在庫の数を商品の行に出す（試作）", 2 * DAY / MIN, "try/53", [[`example/${GUIDE}`, 53]], { state: "closed", closed_at: NOW - 2 * DAY }))],
  queues: { ...guideWork.queues, [DESIGN]: [99] },
  queue_pulls: [99],
};
// PR の本文（#1239）。#96 は画面の画像を貼り、画面の高さの 1/3 を超える
const mockPullBodies = {
  96: pullBody("商品の一覧の各行に在庫の数を出し、0 のときは「売り切れ」と出します。在庫の数は 1 分ごとに読み直します。Closes #53", STOCK_SHOT, "商品の一覧"),
  94: '<p dir="auto">在庫の数を商品の行に出す試作です。#96 で作り直したので閉じます。</p>',
  104: '<p dir="auto">依存パッケージを今の版に上げます。テストは通っています。</p>',
};
// 記録の並び。recordRows に次を足す（時刻の順に並べる。seq は並びの順）:
// 3 日前と昨日の記録（段と詳細の区切りの日付）、web でページを開いた記録、同じ記録の続き（3 回）、失敗した記録、分類器でブロックした記録、
// 届かなかった・断られたメッセージ（status。直後に届き方の事実の記録を足す）、記録した指摘（6 件。詳細では 5 件で切る）、
// タイトルの付いた github・pr の記録、detached HEAD に切り替えた後の記録、要約を作っている間の会話（pending）。調査担当の長い会話には要約のフラグ（flagged）
const API = ["api", "🔌 api"];
const BLOG = ["blog", "📝 blog"];
const DAYS3 = 3 * 24 * 60;
const MOCK_FINDINGS_97 = [
  "入荷の取り込みでキャッシュを消していない",
  "1 分の値がコードに直書きされている",
  "キャッシュの鍵に店舗の id が入っていない",
  "残りが 5 個を切ったときのテストがない",
  "在庫の数の読み出しで、エラーを握りつぶしている",
  "stock.ts の関数名が、ほかのファイルとそろっていない",
].map((summary, i) => ({ ref: `#97-${String.fromCharCode(97 + i)}`, summary }));
const STOCK_REFRESH = { kind: "command", tool: "Bash", command: "bin/stock refresh", rule: "stock-refresh", failed: 0, branch: "fix/57" };
const mockRecordRows = [
  { ago: DAYS3 + 120, text: "同じセッションを再開した", tags: ["den"] },
  { ago: DAYS3 + 100, text: "issue #49 を読んだ", tags: ["github"], url: `${GUIDE_GH}/issues/49`, extra: { tool: "Bash", command: "gh issue view 49 -R example/shop", failed: 0, branch: "main" } },
  { ago: 22 * 60, text: "fix/49 に push", tags: ["github"], url: `${GUIDE_GH}/tree/fix/49`, extra: { tool: "Bash", command: "git push origin fix/49", failed: 0, branch: "fix/49" } },
  { ago: 21 * 60 + 50, text: "オフにした", tags: ["den"] },
  ...recordRows.slice(0, 9).map((r) => (r.talk === "received" && r.peer[0] === GUIDE_RESEARCH[0] ? { ...r, flagged: true } : r)),
  ...recordRows.slice(9, 11),
  { ago: 76, text: "redis.io/docs/latest/develop/use/keyspace を開いた", tags: ["web"], url: "https://redis.io/docs/latest/develop/use/keyspace/", extra: { tool: "WebFetch", branch: "fix/57" } },
  ...recordRows.slice(11, 12),
  { ago: 70, text: "在庫の数を読み直した", tags: ["shell"], extra: STOCK_REFRESH },
  { ago: 68, text: "在庫の数を読み直した", tags: ["shell"], extra: STOCK_REFRESH },
  { ago: 66, text: "在庫の数を読み直した", tags: ["shell"], extra: STOCK_REFRESH },
  ...recordRows.slice(12, 14),
  { ago: 53, text: "src/stock.ts を編集した", tags: ["tool"], extra: { tool: "Edit", path: "src/stock.ts", failed: 1, branch: "fix/57" } },
  ...recordRows.slice(14, 15),
  {
    ago: 47, text: "分類器でブロック（レビューなしのマージ）", tags: ["claude", "alert"], extra: {
      kind: "blocked", tool: "Bash", command: `${GH_PR} merge 97 -R example/shop --merge`, reason_code: "classifier:auto-mode", category: "merge_without_review", reason: "Merge Without Review", branch: "fix/57",
    },
  },
  ...recordRows.slice(15, 17),
  { ago: 38, text: "PR #97 の指摘を 6 件記録した", tags: ["tool"], url: `${GUIDE_GH}/pull/97`, extra: { tool: "mcp__plugin_den_den__record_findings", failed: 0, findings: MOCK_FINDINGS_97 } },
  { ago: 33, talk: "sent", peer: API, body: "在庫の API の応答に、残りの数を足してもらえますか。", status: "undelivered" },
  ...recordRows.slice(17, 18),
  { ago: 26, talk: "sent", peer: BLOG, body: "セールの記事に在庫の数を載せたいので、相談させてください。", status: "refused" },
  ...recordRows.slice(18, 20).map((r) => (r.text === "PR #97 をマージ" ? { ...r, extra: { ...r.extra, title: "在庫の数をキャッシュする" } } : r)),
  { ago: 11, text: "PR #97 がマージされた", tags: ["github", "important"], url: `${GUIDE_GH}/pull/97`, extra: { kind: "pr", title: "在庫の数をキャッシュする" } },
  ...recordRows.slice(20),
  { ago: 5, text: "src/stock.ts を読んだ", tags: ["tool"], extra: { tool: "Read", input: "src/stock.ts", failed: 0, branch: "HEAD" } },
  { ago: 2, talk: "received", peer: GUIDE_REVIEW, body: "#97 のマージの後で確かめました。入荷を取り込んだ商品も、1 分以内に一覧の数に映っています。", pending: true },
].flatMap((r) => (r.status ? [r, { ago: r.ago - 1, fact: r.status, peer: r.peer }] : [r]));
const MISS_TAIL = { undelivered: "（届かず）", refused: "（断られた）" };
const recordsOf = (rows) => rows.map((r, i) => {
  const seq = i + 1;
  // 届き方の事実の記録（直前の送ったメッセージを指す）
  if (r.fact) {
    const [peer, name] = r.peer;
    return { seq, at: NOW - r.ago * MIN, kind: "talk", text: `${name} にメッセージ${MISS_TAIL[r.fact]}`, tags: ["talk", "alert"], direction: "sent", peer, peer_name: name, message: seq - 1 };
  }
  if (!r.talk) return event([seq, r.ago, r.text, r.tags, r.url, { cwd: "~/projects/shop", ...r.extra }]);
  const [peer, name] = r.peer;
  const text = r.talk === "received" ? `${name} からメッセージ` : `${name} にメッセージ`;
  return { seq, at: NOW - r.ago * MIN, kind: "talk", text, tags: ["talk"], direction: r.talk, peer, peer_name: name, msg_hash: `g${seq}`, body: r.body, branch: "fix/57" };
}).sort((a, b) => b.seq - a.seq);
const messagesOf = (rows) => rows.flatMap((r, i) => {
  if (!r.talk) return [];
  const seq = i + 1;
  const [peer, name] = r.peer;
  return [{
    id: seq, msg_hash: `g${seq}`, sent_seq: r.talk === "sent" ? seq : null, received_seq: r.talk === "received" ? seq : null,
    from_persona: r.talk === "sent" ? GUIDE : peer, to_persona: r.talk === "sent" ? peer : GUIDE,
    at: NOW - r.ago * MIN, status: r.status ?? "delivered", digest: r.pending ? null : r.digest ?? r.body, flagged_at: r.flagged ? NOW - (r.ago - 5) * MIN : null, flaggable: true, rev: seq,
    direction: r.talk, peer, peer_name: name.replace(/^🛒 /, ""), summary: null, body: r.body,
  }];
});
// 担当の記録。デザインはオフラインで、おいとまの確認を出す
// 25 分前ごろに起きて、作業中の PR #99（README の誤字）を編集して push し、またオフにした（ホームの着手した PR の列と同じ話）
const DESIGN_LAST = 20;
const designEvents = [
  event([1, 260, "panel/cart.css を編集した", ["tool"], null, { tool: "Edit" }]),
  event([2, 250, "fix/90 に push", ["github"], `${GUIDE_GH}/tree/fix/90`]),
  event([3, 240, "オフにした", ["den"]]),
  event([4, 30, "同じセッションを再開した", ["den"]]),
  event([5, 27, "README.md を編集した", ["tool"], null, { tool: "Edit", branch: "fix-typo" }]),
  event([6, 25, "fix-typo に push", ["github"], `${GUIDE_GH}/tree/fix-typo`, { branch: "fix-typo" }]),
  event([7, DESIGN_LAST, "オフにした", ["den"]]),
].sort((a, b) => b.seq - a.seq);
// リポジトリ 1 つ分の記録（list_repo_timeline の形。新しい順）。人格ごとの記録とメッセージを時刻の順に 1 本にし、seq を振り直す。PR の変化はリポジトリの記録（出来事の列）。
// 届き方の事実の記録は、メッセージの status と同じことなので置かない
const teamLog = (byPersona, messages = []) => [
  ...Object.entries(byPersona).flatMap(([id, events]) => events.filter((e) => e.kind !== "talk").map((e) => (e.kind === "pr" ? { ...e, scope: "repo", repo: GUIDE, persona: null } : { ...e, scope: "persona", persona: id }))),
  ...messages.map((m) => ({
    at: m.at, kind: "talk", text: "メッセージ", tags: ["talk"], scope: "den", persona: null, from_persona: m.from_persona, to_persona: m.to_persona, status: m.status, body: m.body,
    ...(m.digest ? { digest: m.digest } : {}), ...(m.flagged_at ? { flagged_at: m.flagged_at } : {}), flaggable: true,
  })),
].sort((a, b) => a.at - b.at).map((e, i) => ({ ...e, seq: i + 1 })).reverse();
const mockLog = teamLog({ [GUIDE]: recordsOf(mockRecordRows), [DESIGN]: designEvents }, messagesOf(mockRecordRows));
/** 記録を条件か文で引いた seq（詳細を開いておく記録）。 */
const seqOf = (want) => mockLog.find(typeof want === "string" ? (e) => e.text === want : want).seq;
const mockSupport = { ...support, session_id: "support-session" };
// メインは #53 と、レビューの作業中の #56 のマージ権を持つ。🔌 api は work のプロファイルで動く
// メインは人格のメニューでモデルに Fable を選んでいる
const mockTeam = [
  ...[
    { ...guideTeam[0], session_id: "shop-7f3a2c", merge: { mode: "issues", issues: [53, 56] }, model: "fable" },
    { ...guideTeam[1], session_id: "shop-2b9e41" },
    { ...guideTeam[2], session_id: "shop-5d1c08", last_active: NOW - DESIGN_LAST * MIN },
    { ...guideTeam[3], session_id: "shop-9a4f6e" },
  ].map((p) => ({ ...p, events: eventsOfTeam(mockLog, p.id) })),
  mockSupport,
  ...guideTeam.slice(4).map((p) => ({ ...p, session_id: `${p.id}-4c2d`, ...(p.id === "api" ? { group: MOCK_GROUP, repo_group: MOCK_GROUP } : {}) })),
];
// 答え済みの質問と、答えを待つ質問（選択肢 3 つ、2 番目がおすすめ）。列の一番下の近くに出るよう、聞いたのは 4 分前
const mockQuestions = [
  question(20, GUIDE, 380, "在庫の数は、残りが少ないときだけ出しますか。", ["いつも出す", "少ないときだけ出す"], { state: "answered", answer: { choice: "少ないときだけ出す", text: null }, answered_at: NOW - 370 * MIN }),
  question(22, GUIDE, 4, "在庫の数は、商品の一覧のどこに出しますか。", [
    "商品名の右に出す。一覧の幅が狭いスマホでも、名前と一緒に目に入る",
    "価格の下に小さく出す。今の並びを変えずに足せる",
    "在庫が少ない商品にだけ、印を付けて出す。ふだんの一覧はすっきりしたまま",
  ], { recommend: 2 }),
];
// 取り下げた質問と、チャットで答えた質問（メンバーの質問の場面）
const mockQuestionsMore = [
  question(23, GUIDE, 30, "送料の表は、地域ごとに分けますか。", ["地域ごとに分ける", "全国で 1 つにする"], { state: "withdrawn", reason: "#74 で検討することにした", updated_at: NOW - 28 * MIN }),
  question(24, GUIDE, 18, "在庫が 0 の商品は、一覧の最後に回しますか。", ["最後に回す", "今の並びのまま"], { state: "answered", answer: { choice: null, text: "一覧の最後に回し、「売り切れ」と出す" }, answered_at: NOW - 15 * MIN, updated_at: NOW - 15 * MIN }),
];
// PR #96 のレビュー。1 回目 2 件、2 回目 3 件、指摘なしの 3 回目
const GR1 = NOW - 180 * MIN, GR2 = NOW - 40 * MIN;
const mockFindings53 = [
  { round: 1, pr: 96, at: GR1, findings: [
    finding(53, "a", 1, GR1, "fixed", "在庫が 0 のとき「0 個」と出る", { scene: "売り切れの商品の一覧" }),
    finding(53, "b", 1, GR1, "fixed", "在庫の数を商品ごとに読み直している"),
  ] },
  { round: 2, pr: 96, at: GR2, findings: [
    finding(53, "c", 2, GR2, "accepted", "在庫の数がキャッシュで古いまま出る", { scene: "管理画面で在庫を直した直後" }),
    finding(53, "d", 2, GR2, "declined", "在庫の表示を部品に分ける", { reason: "今回の範囲で十分" }),
    finding(53, "e", 2, GR2, "open", "スマホで数字が折り返す", { source: "user", source_name: "example-user" }),
  ] },
  { round: 3, pr: 96, at: NOW - 10 * MIN, findings: [] },
];
const mockRich = {
  daemon: mockDaemon, personas: mockTeam, work: mockWork, questions: mockQuestions.slice(0, 1), team: { [GUIDE]: mockLog },
  // 「完了」の一覧と #49 のレビューは、書き出しの「今」での今日の 0 時から決める（書き出した時刻とタイムゾーンによらず同じ HTML にする）
  issues: repoIssueScene.payloads.issues, closed: closedOf(MOCK_SCENE_TODAY), logs: repoIssueScene.payloads.logs, bodies: { ...repoIssueScene.payloads.bodies, ...mockPullBodies },
  findings: { ...repoIssueScene.payloads.findings, 49: findings49(MOCK_SCENE_TODAY), 53: mockFindings53 },
};
// サブエージェントの記録（code-review のスキルを別のエージェントで動かした分と、general-purpose のサブエージェントが push した分）
const shopEv = (seq, ago, kind, text, tags, extra = {}) => ({ seq, at: NOW - ago * MIN, kind, text, tags, session_id: "shop-7f3a2c", cwd: "~/projects/shop", ...extra });
const SHOP_REVIEW = { agent: "a1", agent_name: "code-review", agent_description: "/code-review medium 146" };
const SHOP_PUSH = { agent: "a2", agent_name: "general-purpose", agent_description: "fix/145 を push する" };
const subagentRecords = renumber([
  shopEv(1, 70, "den", "同じセッションを再開した", ["den"]),
  shopEv(2, 52, "tool", "code-review を使った", ["tool"], { tool: "Skill", input: "medium 146", branch: "fix/145", tool_use_id: "s2" }),
  shopEv(3, 50, "web", "「redis cache invalidation」を検索", ["web"], { tool: "WebSearch", input: "redis cache invalidation", branch: "fix/145", tool_use_id: "s3", ...SHOP_REVIEW }),
  shopEv(4, 49, "tool", "src/stock.ts を読んだ", ["tool"], { tool: "Read", input: "src/stock.ts", branch: "fix/145", tool_use_id: "s4", ...SHOP_REVIEW }),
  shopEv(5, 46, "tool", "サブエージェントが返した", ["claude"], { body: "PR #146 のレビューを終えました。指摘は 3 件です。", summary: "PR #146 に 3 件の指摘。重いのは、入荷の取り込みでキャッシュを消していないこと。ほかの 2 件は設定の名前とテストの足りなさ。", ...SHOP_REVIEW }),
  shopEv(6, 42, "github", "fix/145 に push", ["github"], { url: `${GUIDE_GH}/tree/fix/145`, tool: "Bash", command: "git push origin fix/145", description: "push する", failed: 0, branch: "fix/145", tool_use_id: "s6", ...SHOP_PUSH }),
  shopEv(7, 41, "tool", "サブエージェントが返した", ["claude"], { body: "fix/145 を push しました。", summary: "fix/145 を push した。", ...SHOP_PUSH }),
  shopEv(8, 30, "github", "PR #146 をマージ", ["github", "important"], { url: `${GUIDE_GH}/pull/146`, tool: "Bash", command: `${GH_PR} merge 146 -R example/shop --merge`, failed: 0, branch: "fix/145", tool_use_id: "s8" }),
  shopEv(9, 11, "den", "マージ権を OFF #145（issue が閉じた）", ["den", "important"]),
].sort((a, b) => b.seq - a.seq));
const subagentLog = teamLog({ [GUIDE]: subagentRecords });
// メンバーとリポジトリの一覧の場面（#913）。ほかの状態と同時に出るものを足す: 返事待ちの調査担当、長い名前の接続中の担当、
// 調査担当の日記を待つ増やし（在庫担当）、エラーの api
const mockCrowd = {
  ...mockRich,
  daemon: {
    // den のバージョンを返さない（バージョンの表はこのコンソールの行だけ）
    ...mockDaemon, build: null,
    splits: [{ id: `${GUIDE}--在庫担当`, repo: GUIDE, name: "在庫担当", group: null, from: `${GUIDE}--調査担当`, from_name: `${GUIDE}/調査担当`, asked_at: NOW - MIN }],
  },
  personas: [
    mockTeam[0],
    { ...mockTeam[1], awaiting_reply: true },
    guideWorker("入荷の取り込みとキャッシュの見直し", { state: "starting", session_id: "shop-3e7b52", last_active: NOW - MIN }),
    ...mockTeam.slice(2).map((p) => (p.id === "api" ? { ...p, state: "error" } : p)),
  ],
};
const withMain = (payloads, main) => ({ ...payloads, personas: payloads.personas.map((p) => (p.id === GUIDE ? { ...p, ...main } : p)) });
// 前のセッション（get_persona の sessions。新しい順）。人格のメニューの「近日の記録」に並ぶ
const mockSession = (id, startAgo, endAgo) => ({ session_id: id, url: `https://claude.ai/code/example-${id}`, started_at: NOW - startAgo * MIN, ended_at: endAgo === null ? null : NOW - endAgo * MIN });
const mockSessions = [
  mockSession("shop-7f3a2c", 245, null),
  mockSession("shop-1e8d90", 26 * 60, 25 * 60),
  mockSession("shop-6a2f17", 2 * 24 * 60, 2 * 24 * 60 - 90),
  mockSession("shop-c40b5e", 5 * 24 * 60, 5 * 24 * 60 - 200),
];
/** コンソールでない、自分の CSS だけを持つページ（幅で形が変わらない）。つながらないときと、更新が止まったとき。 */
export const STANDALONE_PAGES = ["offline", "halted"];
export const mockScenes = [
  // 代表（画面ごとに 1 枚）
  { name: "home", title: "ホーム", note: "タイムラインに 3 つのリポジトリの記録（届かず・断られたメッセージ）、右にイシューの列（対応中、ドラフトの PR、最近クローズした 3 本。api #12 にレビューの古い回の行）。広い幅ではレールだけを並べる", page: "home" },
  { name: "inbox", title: "通知", note: "答えを待つ質問のカード。選択肢 3 つと、おすすめのバッジ。レールの「通知」と、狭い幅の ☰ に数のバッジ", page: "inbox", at: "?view=inbox", scope: GUIDE, payloads: { ...mockRich, questions: mockQuestions } },
  {
    name: "issues", title: "イシュー",
    note: "リポジトリのイシューの「プラン」の一覧。人格ごとのキュー、イシュー #90・#91（同僚の作者）・#92（デザインが作成、ラベル）、要検討 #74、イシューなしの PR #104。最後に「外から」のシートを開く行。広い幅では、まだイシューを選んでいない右の列。狭い幅では、下のスイッチが「一覧」を選び、「#番号」は一覧の先頭のイシュー",
    page: "issues", scope: GUIDE, payloads: mockRich,
  },
  { name: "issues-merge", title: "イシュー（マージ権）", note: "一覧のヘッダーの鍵を押したところ。キューの行の右端にマージ権のスイッチ、ほかのまとまりの行は薄くして押せない", page: "issues-merge", scope: GUIDE, payloads: mockRich },
  { name: "issue", title: "イシューと PR とログ", note: "#53 を選んだところ。ヘッダーの右端にマージ権のスイッチ、イシューの列に本文と PR のリスト（閉じた #94 と、選んだ #96）、PR の列に #96 の本文（画像付き。1/3 で切る。マージ先は release/winter-sale）とレビューの指摘（指摘なしの 3 回目と、状態が混ざった 5 件）、右にそのイシューのログ。狭い幅ではイシューの列を出し、下のスイッチで一覧・PR・ログに替える", page: "issue", at: "?view=issues&issue=53", scope: GUIDE, payloads: mockRich },
  { name: "issues-done", title: "イシュー（完了）", note: "一覧を「完了」に替えたところ。閉じた issue と PR が日付ごとに並ぶ", page: "issues", at: "?view=issues&list=done", scope: GUIDE, payloads: mockRich },
  { name: "issues-done-find", title: "イシュー（完了を探す）", note: "「完了」でヘッダーの 🔍 を押し、一覧の上の欄に「送料」と入れたところ。日付の小見出しを外し、合う行だけを閉じた順に並べる", page: "issues-done-find", at: "?view=issues&list=done", scope: GUIDE, payloads: mockRich },
  { name: "issues-ext", title: "イシュー（外から）", note: "「外から」のシートを一覧の上に開いたところ", page: "issues-ext", at: "?view=issues&ext=1", scope: GUIDE, payloads: mockRich },
  {
    name: "members", title: "担当",
    note: "広い幅では、左端にリポジトリの出来事、その右に 1 人 1 列の記録。日記を待つ増やし（在庫担当）、返事待ちの調査担当、長い名前の接続中の担当。狭い幅では 1 人ずつ出し、下のタブで移る",
    page: "members", at: "?view=members", scope: GUIDE, payloads: mockCrowd,
  },
  { name: "drawer", title: "レールとリポジトリの一覧", note: "左端のレール（下端にサポートと設定）と、その右のリポジトリの一覧。shop・blog・エラーの api の状態の丸（1 人 1 点）と返事待ちのベル。広い幅では見出しのピンで固定し、狭い幅では ☰ で重ねて出す。一番下のバージョンは、den が返さないのでこのコンソールの行だけ", page: "drawer", at: "?view=members", scope: GUIDE, payloads: mockCrowd },
  { name: "record", title: "記録の詳細", note: "コマンドの記録を押したところ。コマンドの本文、ツールの名前、コピーのボタン。上と下には、3 日前・昨日の区切り、失敗した記録、記録した指摘（6 件のうち 5 件）、届かず・断られたメッセージ、detached HEAD への切り替え。広い幅では右に重ね、狭い幅では全面に出す", page: "record", at: `?view=members&at=${seqOf("PR #97 を作成")}`, scope: GUIDE, payloads: mockRich },
  { name: "team-sheet", title: "担当を増やすシート", note: "名前と引き継ぎ元を入れたところ", page: "team-sheet", at: "?view=members", split: { name: "在庫担当", from: `${GUIDE}--調査担当` }, scope: GUIDE, payloads: mockRich },
  { name: "persona-menu", title: "人格のメニュー", note: "列の見出しの「⌄」で開くメニュー。ひと眠り・オフにするの並び。狭い幅では記録の絞り込みも入る", page: "persona-menu", at: "?view=members", scope: GUIDE, payloads: mockRich },
  { name: "session", title: "近日の記録", note: "人格のメニューの「近日の記録」で、日ごとに並べた前のセッションへのリンクのメニューを開いたところ", page: "session", at: "?view=members", scope: GUIDE, payloads: withMain(mockRich, { sessions: mockSessions }) },
  { name: "repos", title: "リポジトリ", note: "全リポジトリのカードと、1 人ずつのスイッチ。shop は 4 人で、対応中のイシュー・マージ権・返事待ち・直近の記録が見える。api はエラー、ローカルにない inventory には「クローン」", page: "repos", at: "?view=repos", scope: GUIDE, payloads: mockCrowd },
  { name: "repos-stopped", title: "リポジトリ（緊急停止中）", note: "shop を緊急停止した形。カードの中に「緊急停止中」の帯と「再開」", page: "repos", at: "?view=repos", scope: GUIDE, payloads: { ...mockCrowd, daemon: { ...mockCrowd.daemon, emergency_stops: [GUIDE] }, personas: mockCrowd.personas.map((p) => (p.repo === GUIDE ? { ...p, merge: { mode: "none", issues: [] } } : p)) } },
  { name: "repos-edit", title: "リポジトリの設定", note: "カードの「設定」から shop の設定を開いたところ。マージを許すブランチと対象外フォルダは 1 行に 1 つ。広い幅では中央のダイアログ、狭い幅では下からのシート", page: "repos-edit", at: "?view=repos", scope: GUIDE, payloads: mockRich },
  { name: "account", title: "アカウントの画面", note: "den が見張る Claude のプロファイルを、使っているアカウントごとの段に並べたところ。個人のアカウントに 2 つ（1 つはもうすぐ切れる）、Team の段に切れた 1 つ。下に den のログアウト", page: "account", scope: GUIDE, payloads: { ...mockRich, signins: mockSignins } },
  { name: "store", title: "保存とバックアップの画面", note: "バックアップが ON の状態", page: "store", scope: GUIDE, payloads: mockRich },
  { name: "filter", title: "コマンドフィルターの画面", note: "カスタムフィルターを開いて、書き換える前。filter.md がまだ作り直されていない（stale）", page: "filter", lfBuild: "stale", scope: GUIDE, payloads: mockRich },
  { name: "filter-std", title: "標準フィルターの画面", note: "「issue」で探し、件数と当たった字の印が出たところ。1 行を開いて、言い換えとマッチしない例が見える", page: "filter-std", query: "issue", scope: GUIDE, payloads: mockRich },
  { name: "logfilter", title: "ログフィルターの画面", note: "記録の種類（ツール・スキル）ごとの ON・OFF", page: "logfilter", scope: GUIDE, payloads: mockRich },
  {
    name: "meeting", title: "会議と共有のメモリの画面", note: "会議の頻度と、共有のメモリの項目。1 行を開いて本文を出し、★（コアルール）の項目がある。下に den のルール（同梱ルール）を鍵のアイコンで並べる", page: "meeting",
    memory: guideMemory.slice(0, 5), memoryText: { "test-first": "直す前に、落ちるテストを足して確かめる。\n\n**Why:** 直したつもりで直っていないことを、レビューの前に見つけられる。\n\n**How to apply:** テストを足して落ちるのを見てから、直してもう一度走らせる。" }, memoryOpen: "test-first",
    scope: GUIDE, payloads: mockRich,
  },
  { name: "support", title: "サポート", note: "レールの「サポート」から開いた紹介。頼めることの並び", page: "support", scope: GUIDE, payloads: mockRich },
  {
    name: "signin", title: "サインイン", note: "アカウントの通知の「サインインの画面を開く」で開いた、Claude のプロファイル 1 つにサインインし直す画面の始め。承認の画面を開いて戻ってきたら、コードを貼り付ける段が出る",
    page: "signin", at: `?view=inbox&signin=${encodeURIComponent(SIGNIN_PROFILE)}`, scope: GUIDE, payloads: { ...mockRich, signin: { profile: SIGNIN_PROFILE, stage: "expired" } },
  },
  { name: "offline", title: "つながらないときのページ", note: "den に届かないときに service worker が出すページ", page: "offline" },
  // 補足（大きく変わる画面だけ）
  { name: "members-question", title: "担当（質問）", note: "答えを待つ質問のカード。選択肢 3 つと、おすすめのバッジ。上に取り下げのカードと、チャットで答えた答え済みのカード", page: "members", at: "?view=members", scope: GUIDE, payloads: { ...mockRich, questions: [...mockQuestions, ...mockQuestionsMore] } },
  { name: "members-subagent", title: "担当（サブエージェント）", note: "サブエージェントの記録の行がまとまった列", page: "members", at: "?view=members", scope: GUIDE, payloads: withMain({ ...mockRich, questions: [], team: { [GUIDE]: subagentLog } }, { events: eventsOfTeam(subagentLog, GUIDE) }) },
  { name: "record-talk", title: "メッセージの詳細", note: "吹き出しを押したところ。メッセージの本文と要約", page: "record", at: `?view=members&at=${seqOf((e) => e.kind === "talk" && e.body === renumber(reviewLong))}`, scope: GUIDE, payloads: mockRich },
  { name: "record-blocked", title: "ブロックした記録の詳細", note: "分類器でブロックした記録を押したところ。分類の名前のバッジ", page: "record", at: `?view=members&at=${seqOf("分類器でブロック（レビューなしのマージ）")}`, scope: GUIDE, payloads: mockRich },
  { name: "retire", title: "おいとまの確認", note: "オフラインの担当（デザイン）の人格のメニューから「おいとま」を押したところ", page: "retire", at: `?view=members&of=${encodeURIComponent(DESIGN)}`, persona: DESIGN, scope: GUIDE, payloads: mockRich },
  { name: "filter-failed", title: "コマンドフィルター（検証エラー）", note: "作り直したら検証エラーがあり、外れた行に色が付いたところ", page: "filter-failed", scope: GUIDE, payloads: mockRich },
  { name: "repos-scan", title: "リポジトリのスキャン", note: "~/projects を探した結果。docs・tools を選び、追加済みの example/shop を指す別の clone（shop-old）は選べない", page: "repos-scan", at: "?view=repos", scope: GUIDE, payloads: mockRich },
  { name: "banner", title: "応答がないときのバナー", note: "den から応答がないときに、画面の下に浮かべるバナー", page: "banner", scope: GUIDE, payloads: mockRich },
  {
    name: "no-session", title: "セッションのない担当の列", note: "増やしたばかりで、まだセッションも記録もない担当（下書き）", page: "members", at: `?view=members&of=${encodeURIComponent(`${GUIDE}--下書き`)}`, scope: GUIDE,
    payloads: { ...mockRich, personas: [...mockTeam.slice(0, 4), guideWorker("下書き", { state: "offline", session_id: null, session_url: null, origin: null, last_active: null, events: [] }), ...mockTeam.slice(4)] },
  },
  { name: "halted", title: "更新が止まったときのページ", note: "マイグレーションの手順が失敗して止まった den が、コンソールの代わりに返すページ。Claude Code に渡す頼み文とコピーのボタン", page: "halted" },
].map((s) => ({ client: MOCK_BUILD, wide: !STANDALONE_PAGES.includes(s.page), ...s }));

/** コンソールを 1 倍で描く画面の大きさ（長い辺が 1200px 未満）。touchFirst の既定。 */
const SMALL_SCREEN = { width: 1024, height: 768 };
/** 場面のデータの「今」（時刻は、これからのずれで作る）。書き出し（shots-mock.mjs）は、これを決まった時刻にずらす。 */
export const SCENES_NOW = NOW;
/** コンソールを 0.875 倍で描く画面の大きさ（長い辺が 1200px 以上）。 */
export const LARGE_SCREEN = { width: 1440, height: 960 };

/**
 * 確かめのブラウザで作る画面を、既定でタッチだけ（hasTouch: true。pointer: coarse、any-pointer: coarse）の、小さな画面（SMALL_SCREEN）にする。
 * 大きな画面（画面の長い辺が 1200px 以上）ではコンソールを 0.875 倍で描くので、大きさと位置を px で確かめる場面は、1 倍で描く小さな画面で開く。
 * 画面の大きさ（screen）はウィンドウの大きさ（viewport）と別に渡す。Playwright は screen を渡さないとウィンドウの大きさを画面の大きさにするので、幅 1200px 以上のウィンドウでも 0.875 倍になる。
 * コンソールは開いたときの画面の大きさで倍率を決めるので、開いたあとに setViewportSize（画面の大きさもウィンドウに合わせる）で広げても 1 倍のまま。
 * 大きな画面を確かめるときは screen: LARGE_SCREEN を渡す。
 */
export function touchFirst(browser) {
  const newContext = browser.newContext.bind(browser);
  browser.newContext = (options = {}) => newContext({ hasTouch: true, screen: SMALL_SCREEN, ...options });
  return browser;
}
