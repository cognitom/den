// コンソールを確かめる場面。データは架空のもの。
const NOW = Date.now();
const MIN = 60_000;
// バージョンの時刻。撮るたびに変わらないよう固定する
const BUILT_AT = new Date("2026-11-07T14:20:00+09:00").getTime();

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

// サポート（den が持つ人格。repo は _support）。ドロワーでは連絡係の上に 1 行で出す
const support = persona("_support", { repo_full: "", display_name: "サポート", emoji: "🛟", workdir: "~/.local/state/den/support", last_active: NOW - 7 * MIN });

// 2 グループ。acme は repos.json の既定が acme で、1 人だけ既定のプロファイルで動いている。
// den は既定のプロファイルのリポジトリで、1 人だけ acme で動いている。
// 別のグループの担当はまっさらで始めている。
const groupsDaemon = { ...daemon, groups: [null, "acme"] };
const acme = { repo_group: "acme", emoji: "📚" };
const fresh = { from: null, at: NOW - 60 * MIN };
const company = [
  persona("acme", { ...acme, group: "acme", last_active: NOW - 1 * MIN }),
  worker("acme", "個人で調査", { ...acme, group: null, origin: fresh, last_active: NOW - 5 * MIN }),
  worker("acme", "レビュー", { ...acme, group: "acme", state: "offline", last_active: NOW - 300 * MIN }),
];
const borrowed = worker("den", "会社で調査", { group: "acme", origin: fresh, last_active: NOW - 10 * MIN });
const twoGroups = [...company, ...team, borrowed, ...others];

/** 返事待ちの人格の文。コンソールには出さない */
export const AWAITING_NEEDS = "PR を分けるかどうか決めてほしい";
/** team と others のうち、ids の人格を返事待ち（awaiting_reply と needs）にした一覧。 */
const awaitingTeam = (ids, extra = []) => [...team, ...others, ...extra].map((p) => ({ ...p, awaiting_reply: ids.includes(p.id), needs: ids.includes(p.id) ? AWAITING_NEEDS : null }));

/**
 * 返事待ちのマークを確かめる場面（#449）。wait は返事待ちの人格。
 * awaiting-both: 表示中のメインもほかの担当も返事待ち（見出しに点）。awaiting-self: 表示中の人格だけ（見出しに点）。
 * awaiting-other: ほかの担当だけ（見出しにも ☰ にも点を付けない。#1070）。awaiting-error: ほかにエラーの人格がいても、☰ に赤い数を出さない
 * awaiting-fold: 全員がオフラインで 1 行に畳んだ tatami の、担当だけが返事待ち（#797。畳んだ tatami の行に「返事待ち」）。
 * shows は「返事待ち」を出す行（data-go の id）。省くと wait と同じ。畳んだ行の data-go はメイン。
 */
export const awaitingScenes = [
  { name: "awaiting-both", scope: "den", wait: ["den", "den--調査担当"] },
  { name: "awaiting-self", scope: "den", wait: ["den"] },
  { name: "awaiting-other", scope: "den", wait: ["den--調査担当"] },
  { name: "awaiting-error", scope: "den", wait: ["den--調査担当"], error: "lunch" },
  { name: "awaiting-fold", scope: "den", wait: ["tatami--調査担当"], shows: ["tatami"], extra: [worker("tatami", "調査担当", { state: "offline", emoji: "📲", last_active: NOW - 400 * MIN })] },
].flatMap((s) => ["light", "dark"].map((colorScheme) => ({
  ...s,
  shows: s.shows ?? s.wait,
  name: `${s.name}${colorScheme === "dark" ? "-dark" : ""}`,
  colorScheme,
  payloads: { daemon, personas: awaitingTeam(s.wait, s.extra).map((p) => (p.id === s.error ? { ...p, state: "error" } : p)) },
})));

const turnOn = (id) => `${id} オンにする`;
const turnOff = (id) => `${id} オフにする`;
const othersRows = [turnOn("windmill"), turnOn("lunch"), turnOn("tatami")];

// ステータスバーの下まで続く、長い最近の記録
const history = [
  ["新しいセッションを始めた", ["den"]],
  ["🔧 dotfiles/テスト にメッセージ", ["talk"]],
  ["「調査担当」を増やした", ["den"]],
  ["#72 の担当からメッセージ", ["talk"]],
  ["オンにし直した", ["den"]],
  ["🔧 dotfiles にメッセージ（断られた）", ["talk", "alert"]],
  ["「デザイン」を増やした", ["den"]],
  ["同じセッションを再開した", ["den"]],
  ["オフにした", ["den"]],
];
/** 記録の種類（den の kind）。コンソールは使わないが、kind のない記録は捨てるので付ける。 */
const kindOf = (tags) =>
  tags.includes("talk") ? "talk" : tags.includes("claude") ? "blocked" : tags.includes("web") ? "web" : tags.includes("tool") ? "tool" : tags.includes("github") ? "github" : "den";
const longFeed = Array.from({ length: 30 }, (_, i) => {
  const [text, tags] = history[i % history.length];
  return { seq: 30 - i, at: NOW - (i * 97 + 3) * MIN, kind: kindOf(tags), text, tags };
});

// タグの付いた記録。「すべて」は全部を、「重要」は den・github・important・alert・danger のどれかが付いたものだけを出す
const tagged = [
  ["PR #78 に指摘が 2 件", ["github", "alert"]],
  ["fix/78 に push", ["github"]],
  ["「bun test の書き方」を検索", ["web"]],
  ["panel/home.js を編集した", ["tool"]],
  // 長いパス（#788）。1 列の幅ではパスの頭の側を「…」で切り、「を編集した」「に書き込んだ」は切らない
  ["src/manager/transcript/summarize-messages.ts を編集した", ["tool"]],
  ["~/.config/den/memory/den/no-delivery-caveat.md に書き込んだ", ["tool"]],
  ["許可待ち: gh issue create", ["claude", "alert"]],
  ["🔧 dotfiles にメッセージ（届かず）", ["talk", "alert"]],
  ["🔧 dotfiles からメッセージ", ["talk"]],
  ["「調査担当」を増やした", ["den"]],
  ["sudo apt install jq", ["shell", "danger"]],
  ["docker exec den-bun-1 bash", ["docker"]],
  ["git push --force", ["shell", "github", "danger"]],
  ["コンテキストの残りが 10%", ["den", "alert"]],
  ["知らないタグだけの出来事", ["mystery"]],
  ["オンにし直した", ["den"]],
];
// tool の記録は、文に合わせて使ったツール（tool）も持つ（パスの記録は Edit・Write のものだけ頭を切る。#788）
const toolOf = (text, tags) => (!tags.includes("tool") ? {} : / を編集した$/.test(text) ? { tool: "Edit" } : / に書き込んだ$/.test(text) ? { tool: "Write" } : {});
const taggedFeed = tagged.map(([text, tags], i) => ({ seq: tagged.length - i, at: NOW - (i * 23 + 4) * MIN, kind: kindOf(tags), text, tags, ...toolOf(text, tags) }));
const MAIN = ["den", "github", "important", "alert", "danger"];
// talk の記録は会話の吹き出しが受け持つので、流れに出さない
const mainTexts = tagged.filter(([, tags]) => tags.some((t) => MAIN.includes(t)) && !tags.includes("talk")).map(([text]) => text);
const allTexts = tagged.filter(([, tags]) => !tags.includes("talk")).map(([text]) => text);
// tool の記録（ツールボックスのアイコン。「重要」には入れない）
const toolTexts = tagged.filter(([, tags]) => tags.includes("tool")).map(([text]) => text);
// 「重要」を保存していたコンソール
const mainSaved = { "den-feed-tags5:den": MAIN };
const feedPersonas = [persona("den", { caffeinate: true, events: taggedFeed }), ...team.slice(1), ...others];

// リンク先のある記録と important の記録。[文, タグ, url]
const GH = "https://github.com/example/den";
const linked = [
  ["PR #87 をマージ", ["github", "important"], `${GH}/pull/87`],
  ["fix/86 に push", ["github"], `${GH}/tree/fix/86`],
  ["PR #87 を作成", ["github"], `${GH}/pull/87`],
  ["example.com/docs/guide を開いた", ["web"], "https://example.com/docs/guide?lang=ja#install"],
  ["分類器が止めた（External System Writes）", ["claude", "alert"], null],
  ["「lit の repeat」を検索", ["web"], null],
  ["issue #86 を作成", ["github"], `${GH}/issues/86`],
  ["「調査担当」を増やした", ["den", "important"], null],
  ["fix/84 に強制 push", ["github", "shell", "danger"], `${GH}/tree/fix/84`],
  ["PR をマージ", ["github", "important"], null],
  ["コンテキストの残りが 10%", ["den", "alert"], null],
  ["javascript: のリンクは付けない", ["den"], "javascript:alert(1)"],
  ["ひと眠りした（前のセッション 1a2b3c4d）", ["den", "important"], null],
  ["toy-blog#12 を作成", ["github"], "https://github.com/example/toy-blog/issues/12"],
];
const linkedFeed = linked.map(([text, tags, url], i) => ({ seq: linked.length - i, at: NOW - (i * 31 + 3) * MIN, kind: kindOf(tags), text, tags, ...(url === null ? {} : { url }) }));
const linkedPersonas = [persona("den", { caffeinate: true, events: linkedFeed }), ...team.slice(1), ...others];
const linkedMain = linked.filter(([, tags]) => tags.some((t) => MAIN.includes(t)));
const linksOf = (rows) => rows.filter(([, , url]) => url?.startsWith("https://")).map(([text, , url]) => [text, url]);
const links = linksOf(linkedMain);
const allLinks = linksOf(linked);
const important = linked.filter(([, tags]) => tags.includes("important")).map(([text]) => text);

// feed: 最近の記録に並ぶ文を上から順に。danger: 太字の --crit にする文。
// links: 行全体をリンクにする記録の [文, url]。important: 星を付け、文をふつうの太さにする文。storage: 開く前に localStorage に入れておく値。pressed: 初めの切り替え（既定は「すべて」）。mainFeed: 「重要」に切り替えたときに並ぶ文。
// web: web の記録（2 件）に地球のアイコンが付くか。tool: ツールボックスのアイコンが付く tool の記録の文。feedName: 絞り込みのボタンの名前（既定は pressed から決める）。
// feedOpen: タグのプルダウンを開いた画面を撮り、位置、押しても開いたままか、Esc・外の押下で閉じるか、保存されるかを確かめる。
// open: 担当を増やすシートを開いて撮る。
// nameCut: 幅ごとの、見出しのバーの名前を「…」で省くか。statusCut: ステータスバーの長いリポジトリ名かディレクトリを省くか。
// tagCut: ドロワーの行に、「…」で切れたグループのタグがあるか。
// rows: ドロワーの行を上から順に「id ずらして出すボタンの読み上げ名」で書いたもの。
// power: ドロワーで左へずらして電源のボタンを確かめる行の id。全部をずらした形も撮る（-power）。
// tagged: ドロワーで、名前のあるグループのバッジが付く行の id。
// pick: 担当を増やすシートの送るボタンに ▾ が出るか。pickOptions: その選択肢。groups: 絞り込みにグループの選択肢が出るか。
// group: ドロワーで選ぶグループ（指定なしは空文字）。split: ▾ のメニューで選ぶグループ（指定なしは空文字）。
// pickOpen: ▾ のメニューを開いた画面を撮り、位置と Esc・外の押下で閉じることを確かめる。
// sent: 名前を入れて split のグループを選んだときに送る split の input（from があれば、その引き継ぎ元を選んでから送る）。
// fromItems: 担当を増やすシートの引き継ぎ元のメニューの人格の [文, 押せるか]。fromMenu: そのメニューを開いた画面も撮る（-from-menu）。
// from・fromName: 引き継ぎ元に選ぶ人格の id と、行と添え書きに出る名前。選んだ画面も撮る（-from）。
// wait・waitSub: ドロワーに出る、日記を待つ行（daemon.splits の 1 件の id・name・from）と、その 2 行目の文。
// menu: 絞り込みのメニューを開いた画面も撮る。
// sheet: 担当を増やすシートを開いた画面も撮る。
// own: 見出しのバーの人格のメニューの、自分の操作の文字。撮った後に押し、自分を操作することを確かめる。
const dotfiles = persona("dotfiles", { emoji: "🔧", caffeinate: true, repo_full: "example/dotfiles-and-a-rather-long-repository-name", workdir: "~/projects/dotfiles-and-a-rather-long-repository-name" });
// セッションのまだない担当。session ID は出さず、状態の点だけを出す
const unstarted = worker("den", "デザイン", { state: "offline", session_id: null, origin: null, last_active: null });
// セッションはあるが、session_url がない担当（オフライン）
const noUrl = { ...team[2], session_url: null };
// 名前の長い担当（オンライン）
const longWorker = worker("den", "ドキュメントの調査担当", { last_active: NOW - 8 * MIN });

// ログの流れ。会話の行の形は src/messages.ts の PersonaMessage と同じ（rev は id と同じにする）。表示中の人格は den。
// [id, 何分前, 向き, 相手の id（den の外は null）, 相手の名前, 要約（まだなければ null）]
const message = ([id, ago, direction, peer, name, digest]) => ({
  id,
  msg_hash: `hash-${id}`,
  sent_seq: direction === "sent" ? id * 10 : null,
  received_seq: direction === "received" ? id * 10 : null,
  from_persona: direction === "sent" ? "den" : peer,
  to_persona: direction === "sent" ? peer : "den",
  at: NOW - ago * MIN,
  status: "delivered",
  digest,
  flagged_at: null,
  flaggable: digest !== null,
  rev: id,
  direction,
  peer,
  peer_name: name,
  summary: null,
});
// [seq, 何分前, 文, タグ, url, ほかのフィールド（kind・rule など）]
const event = ([seq, ago, text, tags, url, extra]) => ({ seq, at: NOW - ago * MIN, kind: kindOf(tags), text, tags, ...(url ? { url } : {}), ...extra });
const REPEAT_LONG = "止められた操作: git push --force-with-lease origin fix/99 は、マージ権のない人格には許していません";
const streamPersonas = (events) => [persona("den", { caffeinate: true, events: events.map(event).sort((a, b) => b.seq - a.seq) }), ...team.slice(1), ...others];
const RESEARCH = ["den--調査担当", "den/調査担当"];
const OUTSIDE = [null, "#143 の担当"];
// 流れの期待。段は「段」（時刻だけ）か「段 <絵文字> <名前>」、吹き出しは受けたものが「←」、送ったものが「→」（要約がまだなければ「…」）、記録は「・」
const mixedMessages = [
  [1, 80, "received", ...RESEARCH, "盤の出来事を SQLite に移す #145 を立てたよ。#148 で欄を埋めて、#147 はそのあと。盤のほうは欄が決まったら知らせるね。"],
  [2, 78, "sent", ...RESEARCH, "了解。欄が決まったら、行を押して開く形を考えるね。"],
  [3, 30, "received", ...OUTSIDE, "直して push しました。撮影もぜんぶ OK です。"],
  [4, 20, "sent", ...OUTSIDE, "マージしたよ。den は再起動済み。"],
  [5, 5, "received", "lunch", "lunch", "お弁当の写真を整理し終わったよ。"],
  // den の外の相手で、絵文字と空白で始まる名前（別の機械のセッション名など）。その絵文字を段に使う
  [6, 1, "received", null, "🛰️ laptop/作業", "手元の機械でも撮り直したよ。"],
];
const mixedEvents = [
  // talk の記録は、alert が付いていても流れに出さない（吹き出しが受け持つ）
  [13, 79, "🦊 den/調査担当 にメッセージ（届かず）", ["talk", "alert"]],
  [14, 60, "「redis cache ttl」を検索", ["web"]],
  [15, 70, "issue #145 を作成", ["github"], `${GH}/issues/145`],
  [16, 40, "コンテキストの残りが 10%", ["den", "alert"]],
  [17, 25, "fix/143 に push", ["github"], `${GH}/tree/fix/143`],
  [18, 15, "sudo を実行する、とても長い文の出来事は 1 行で切って、最後に三点を付けて見せる", ["shell", "danger"]],
  [19, 8, "PR #146 をマージ", ["github", "important"], `${GH}/pull/146`],
  [20, 2, "den を再起動した", ["den"]],
];
const mixedStream = [
  "段 🦊 den/調査担当", `← ${mixedMessages[0][5]}`, `→ ${mixedMessages[1][5]}`, "・issue #145 を作成", "・「redis cache ttl」を検索", "・コンテキストの残りが 10%",
  "段 💻 #143 の担当", `← ${mixedMessages[2][5]}`, "・fix/143 に push", `→ ${mixedMessages[3][5]}`, `・${mixedEvents.find(([seq]) => seq === 18)[2]}`, "・PR #146 をマージ",
  "段 🥪 lunch", `← ${mixedMessages[4][5]}`, "・den を再起動した",
  "段 🛰️ laptop/作業", `← ${mixedMessages[5][5]}`,
];
// 「重要」の流れ。吹き出しと相手の段を出さず、web と talk の記録も出さない。段は先頭の時刻だけ
const mainStream = ["段", ...mixedEvents.filter(([, , , tags]) => tags.some((t) => MAIN.includes(t)) && !tags.includes("talk")).sort((a, b) => b[1] - a[1]).map(([, , text]) => `・${text}`)];
// 長い流れ。3 時間ほどの記録と会話。上へ戻すと見出しを畳む
const longStreamEvents = Array.from({ length: 24 }, (_, i) => {
  const [text, tags] = history[i % history.length];
  return [24 - i, i * 9 + 1, text, tags.includes("talk") ? ["den"] : tags];
});
const longStreamMessages = Array.from({ length: 8 }, (_, i) => [
  i + 1,
  200 - i * 25,
  i % 2 ? "sent" : "received",
  ...RESEARCH,
  i % 2 ? "見たよ。spec の保存の段落が書きすぎなので、今の保存先だけにしてほしい。" : "#143 の PR を出しました。下までスクロールするとタブが矢印になって、押すと戻ります。",
]);

// list_work の結果。形は src/manager.ts の RepoWorkSummary と同じ。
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
// 並びは更新の新しい順にしていない。コンソールが並べ直す
const work = {
  repo: "den",
  repo_full: "example/den",
  issues_at: workAt,
  pulls_at: workAt,
  issues: [
    issue(74, "repos.json の表示名の付け方を検討する", 300),
    issue(53, "管理盤に、そのリポジトリの open な issue と PR を出す", 60, { assignees: ["example-bot"], labels: ["enhancement"] }),
    issue(90, "最近の出来事で、リンクを行全体にし、important のタグを見せる", 10, { assignees: ["example-bot", "alice"] }),
    issue(54, "危険なコマンドの実行を管理盤に残す", 2 * 24 * 60, { labels: ["enhancement", "panel"] }),
  ],
  pulls: [
    // 2 つの issue を閉じる PR は、並びで先の #90 の下にだけ置く
    pull(96, "issue と PR の一覧を盤に出す", 20, "fix/53", [["example/den", 53], ["Example/Den", 90]]),
    pull(91, "最近の出来事で、リンクを行全体にする", 8, "fix/90", [["example/den", 90]]),
    // 別のリポジトリの #53 を閉じる PR と、何も閉じない PR は、issue の後ろにまとめる
    pull(98, "README の誤字を直す", 2 * 24 * 60, "fix-typo", []),
    pull(97, "別のリポジトリの issue を閉じる", 30, "fix/other-53", [["example/other", 53]]),
  ],
};
// work: 上から順の行（# 番号）。nested: issue の下に字下げされる PR。count: タブの数。
const workRows = ["#90", "#91", "#96", "#53", "#74", "#54", "#97", "#98"];
// 「要検討」のフラグ。#90（下に PR #91）と #74 は、イシューの後ろの見出し「要検討（2）」の下に並ぶ。どの issue も閉じない PR は一番下の「イシューなし PR（2）」の下。
// #53 と #90 を閉じる PR #96 は、フラグのない #53 の下に置く
const workLater = { ...work, issues: work.issues.map((i) => ({ ...i, later: i.number === 90 || i.number === 74 })) };
const laterRows = ["#53", "#96", "#54", "#90", "#91", "#74", "#97", "#98"];
// 「外から」の issue。#301（同僚 someone が立てた）と #302（visitor-42 が立てた）は、「要検討（2）」の下、「イシューなし PR（2）」の上の見出し「外から（2）」の下に並ぶ
const workExternal = {
  ...workLater,
  issues: [
    ...workLater.issues,
    issue(301, "README の英語を直しました", 3 * 60, { external: true, author: "someone", colleague: { login: "someone", avatar_url: null } }),
    issue(302, "Windows で起動しない", 24 * 60, { external: true, author: "visitor-42", colleague: null }),
  ],
};
const externalRows = ["#53", "#96", "#54", "#90", "#91", "#74", "#301", "#302", "#97", "#98"];
// 見出しの初めの形（「外から」と「イシューなし PR」をたたみ、「要検討」は開く）で見える行
const foldedRows = ["#53", "#96", "#54", "#90", "#91", "#74"];
// 作業中の宣言（宣言した順）。#53 はメインが作業中でマージ権もある、#74 はレビューとメインが作業中でデザインがマージ権、#54 は調査担当だけが作業中
const declared = (...ids) => ids.map((id, k) => ({ id, name: id.replace("--", "/"), at: NOW - (30 - k) * MIN }));
const workWorking = {
  ...work,
  issues: work.issues.map((i) => ({ ...i, working: { 53: declared("den"), 74: declared("den--レビュー", "den"), 54: declared("den--調査担当") }[i.number] ?? [] })),
};
// 作業中の並び。表示中の人格（den）の作業中は #53（着手していて、下に PR #96）と #54（着手していない）と #61（着手している）。調査担当の作業中は #74 と #99、レビューの作業中は #100。#90（下に PR #91）はイシュー
const queued = (id, position, extra = {}) => ({ owner: { id, name: id.replace("--", "/") }, position, ...extra });
const workQueued = {
  ...work,
  issues: [
    ...work.issues.map((i) => ({ ...i, owner: null, position: null, ...{ 53: queued("den", 1, { working: declared("den") }), 54: queued("den", 2), 74: queued("den--調査担当", 1) }[i.number] })),
    issue(61, "作業中を畳んだ札で、着手していない issue を灰の地にする", 90, queued("den", 3, { working: declared("den") })),
    issue(99, "連絡係の状態を見出しに出す", 3 * 60, queued("den--調査担当", 2)),
    issue(100, "盤のページに最初の表示の中身を埋め込む", 24 * 60, queued("den--レビュー", 1)),
  ],
  queues: { den: [53, 54, 61], "den--調査担当": [74, 99], "den--レビュー": [100] },
};
// 一覧（.worksec）の行と、固定の枠（#wmine）の行。ほかの人格のまとまりは人格の一覧の並び（メイン、担当を最後の活動の新しい順）
const queuedRows = ["#74", "#99", "#100", "#90", "#91", "#97", "#98"];
// 作業中に入った PR（#721）。PR #120 は信頼するアカウントの PR で、表示中の人格（den）の作業中の 4 番目（着手していて、den がマージ権を持つ）。
// PR #121 は信頼しないアカウントの PR で、調査担当の作業中の 3 番目。
// 出した人格（created_by）は、#96 が調査担当、#120 がデザイン。#121 は人格が出していない（#1028）
const workQueuedPulls = {
  ...workQueued,
  pulls: [
    ...workQueued.pulls.map((pr) => ({ ...pr, created_by: pr.number === 96 ? { id: "den--調査担当", name: "den/調査担当" } : null })),
    pull(120, "盤の作業中に PR の行を出す", 15, "feat/queued-pulls", [], { ...queued("den", 4, { working: declared("den") }), trusted: true, created_by: { id: "den--デザイン", name: "den/デザイン" } }),
    pull(121, "外の人の PR を試す", 4 * 60, "contrib/try", [], { ...queued("den--調査担当", 3), working: [], trusted: false }),
  ],
  queues: { den: [53, 54, 61, 120], "den--調査担当": [74, 99, 121], "den--レビュー": [100] },
  queue_pulls: [120, 121],
};
const queuedPullRows = ["#74", "#99", "#121", "#100", "#90", "#91", "#97", "#98"];
const queuedPullMine = { rows: ["#53", "#96", "#54", "#61", "#120"], ids: ["#53", "#54", "#61", "#120"], merge: ["#53", "#120"], hand: ["#61"], groups: ["🦊 / 調査担当 3", "🦊 / レビュー 1"], issues: 1 };
// merge は折りたたんだバッジのうち、この人格がマージ権を持つ（--accent の地の）バッジ。hand はマージ権がなく着手しているバッジ（--accent の枠と字）。
// ほか（#54）はマージ権がなく着手もしていないバッジ（枠なし、地 --surface-2、字 --fg）
const queuedMine = { rows: ["#53", "#96", "#54", "#61"], ids: ["#53", "#54", "#61"], merge: ["#53"], hand: ["#61"], groups: ["🦊 / 調査担当 2", "🦊 / レビュー 1"], issues: 1 };
// 誰が立てた issue か。同僚（den を動かしている GitHub のアカウント以外の人）の issue にだけ作者を出す。
// #74 は同僚 alice（画像を読み込める）、#54 は同僚 bob（画像の URL がない）、#99 は同僚 carol（画像を読み込めない。長い名前は「…」で切る）。
// #53 は人格が立てた（created_by）、#90 は den を動かしているアカウントが立てた。どちらにも作者を出さない
const AVATAR = "https://avatars.githubusercontent.com/u/";
const LONG_LOGIN = "carol-from-the-infrastructure-team";
const colleague = (login, id) => ({ login, avatar_url: id === null ? null : `${AVATAR}${id}?v=4&s=60` });
const workAuthors = {
  ...work,
  issues: [
    ...work.issues.map((i) => ({
      ...i,
      author: { 74: "alice", 54: "bob" }[i.number] ?? "example-bot",
      created_by: i.number === 53 ? { id: "den", name: "den" } : null,
      colleague: { 74: colleague("alice", 1), 54: colleague("bob", null) }[i.number] ?? null,
    })),
    issue(99, "連絡係の状態を見出しに出す", 3 * 60, { author: LONG_LOGIN, created_by: null, colleague: colleague(LONG_LOGIN, 3) }),
  ],
};
const authorRows = ["#90", "#91", "#96", "#53", "#99", "#74", "#54", "#97", "#98"];
// 立てた人格のバッジ。ほかのリポジトリ（dotfiles）のメインと担当、同じリポジトリのメイン（バッジを出さない）と担当、一覧にいない人格が立てた issue。
// #99（イシュー）は dotfiles、#54（イシュー。調査担当が作業中）はデザイン、#53（イシュー）はメイン、#90（要検討）は dotfiles/テスト、#74（要検討）は一覧にいない人格、
// #100（調査担当の作業中）は dotfiles が立てた。バッジは「イシュー」と「要検討」の行だけに出し、作業中の行とメインが立てた行には出さない
// #102（イシュー）は、メインにも担当にも絵文字がない（引けない）acme/レビューが立てた（絵文字を出さない）。
// #74 の人格は一覧にいないので、den は name を null で返す（コンソールは id の「--」を「/」にして出し、長い名前は「…」で切る）
const dotfilesTeam = [
  persona("dotfiles", { emoji: "🔧", state: "offline", last_active: NOW - 400 * MIN }),
  worker("dotfiles", "テスト", { state: "offline", last_active: NOW - 500 * MIN }),
  persona("acme", { emoji: null, state: "offline", last_active: NOW - 600 * MIN }),
  worker("acme", "レビュー", { emoji: null, state: "offline", last_active: NOW - 700 * MIN }),
];
const GONE = "gone--一覧からもう外れてしまった、とても長い名前の調査担当";
const madeBy = (id) => ({ id, name: id === GONE ? null : id.replace("--", "/") });
const workCreators = {
  ...work,
  issues: [
    ...work.issues.map((i) => ({
      ...i,
      later: i.number === 90 || i.number === 74,
      created_by: { 53: madeBy("den"), 54: madeBy("den--デザイン"), 90: madeBy("dotfiles--テスト"), 74: madeBy(GONE) }[i.number] ?? null,
      working: i.number === 54 ? declared("den--調査担当") : [],
    })),
    issue(99, "連絡係の状態を見出しに出す", 3 * 60, { created_by: madeBy("dotfiles") }),
    issue(100, "盤のページに最初の表示の中身を埋め込む", 24 * 60, { created_by: madeBy("dotfiles"), ...queued("den--調査担当", 1) }),
    issue(102, "設定の読み込みを速くする", 4 * 24 * 60, { created_by: madeBy("acme--レビュー") }),
  ],
  queues: { "den--調査担当": [100] },
};
const creatorRows = ["#100", "#53", "#96", "#99", "#54", "#102", "#90", "#91", "#74", "#97", "#98"];
const creatorNames = { "#99": "🔧 dotfiles", "#54": "🦊 / デザイン", "#102": "acme/レビュー", "#90": "🔧 dotfiles/テスト", "#74": GONE.replace("--", "/") };
// 撮影で返すプロフィール画像（avatars.githubusercontent.com の /u/<番号>）。ここにない番号は 404
const avatars = { 1: "#3d7cc9" };
// 直近の閉じた PR（閉じた時刻の新しい順）。その先にもまだある。コンソールは古いものを上にして、今の一覧の上に並べる
const closedPull = (number, title, ago, branch, state) => pull(number, title, ago, branch, [], { state, closed_at: NOW - ago * MIN, merged_at: state === "merged" ? NOW - ago * MIN : null });
const workClosed = {
  ...work,
  closed_pulls: [
    closedPull(89, "イシューのタブの行を番号に結び付ける", 40, "fix/88", "merged"),
    closedPull(87, "ログの流れの段を相手ごとに分ける（試し）", 6 * 60, "try/stream-sep", "closed"),
    closedPull(86, "見出しの畳み方をタブで共通にする", 26 * 60, "fix/84", "merged"),
  ],
  closed_more: true,
};
const closedRows = ["#86", "#87", "#89"];

// マージ権。merge: 表示中の人格のマージ権の行の期待（mode と「イシュー」のバッジの数）。
// badges: イシューのタブでバッジの付く issue（mine はこの人格の「マージ権」、ほかは持ち主の名前）。swipe: 行をずらして出すボタンの内容（add・remove・take）を撮る issue。
// later: 「要検討」のフラグのある issue（一覧の下のまとまりの並び）。laterNested: その下に並ぶ PR。laterSwipe: 行をずらして出す「要検討」「検討」のボタン（later・review）を撮る issue。
// mergeOp: 撮った後の操作（shots.mjs の mergeOperate）。mergeErrorText: 失敗したときに行に出る理由。
// payloads.mergeDelay: set_merge が返るまでの時間。payloads.actDelay: オンにする・オフにするなどが返るまでの時間。payloads.hold: list_personas と get_persona の読み直しを止めておく。
// 詳細のタイムライン。den.db の記録の全種類（den、web、talk、blocked、command、github、pr）とフィールド（#148）を持つ。表示中の人格は den。
// 昨日から今日にまたがり、ブランチが main → fix/198 → HEAD と変わる。PR #200 は自分のマージ（github）と、10 分以内の「マージされた」（pr）が並ぶ。
const H = 60;
const zoomEv = (seq, ago, kind, text, tags, extra = {}) => ({ seq, at: NOW - ago * MIN, kind, text, tags, session_id: "den-session", cwd: "~/projects/den", ...extra });
const zoomReview = [
  "PR #200 をレビューしました。値は #198 どおりで、重い不具合はありませんでした。次を直してください。",
  "",
  "1. フッターの境目は、見えている帯（.sb のタブと一覧のボタン）の上端にする。今は statusbar の箱の上端（帯より 4px 上）で 60% になっていて、見えている帯の上端では約 70% になる。",
  "2. 開閉の間は、見出しの中身を段の下端で切る。",
  "3. 撮影はフッターを見えている帯の上端から測る。",
  "4. spec の箇条のつながりを分ける。",
  "",
  "直したら知らせてください。",
].join("\n");
const zoomEvents = [
  zoomEv(101, 26 * H, "den", "同じセッションを再開した", ["den"]),
  zoomEv(102, 26 * H - 10, "web", "docs.anthropic.com/en/docs/claude-code/hooks を開いた", ["web"], { url: "https://docs.anthropic.com/en/docs/claude-code/hooks", tool: "WebFetch", branch: "main", tool_use_id: "t102" }),
  zoomEv(103, 26 * H - 12, "web", "「git-bug github bridge import issues edit history」を検索", ["web"], { tool: "WebSearch", branch: "main", tool_use_id: "t103" }),
  zoomEv(104, 300, "talk", "🦊 den/調査担当 からメッセージ", ["talk"], { direction: "received", peer: "den--調査担当", peer_name: "🦊 den/調査担当", msg_hash: "h104", body: zoomReview, branch: "fix/198" }),
  zoomEv(105, 290, "talk", "🦊 den/調査担当 にメッセージ", ["talk"], { direction: "sent", peer: "den--調査担当", peer_name: "🦊 den/調査担当", msg_hash: "h105", summary: "直した", body: "直して push しました。\nhttps://github.com/example/den/pull/200", branch: "fix/198", tool_use_id: "t105" }),
  zoomEv(106, 280, "blocked", "分類器でブロック（レビューなしのマージ）", ["claude", "alert"], {
    tool: "Bash", reason_code: "classifier:auto-mode", category: "merge_without_review", reason: "Merge Without Review", branch: "fix/198", tool_use_id: "t106",
    command: "cd ~/projects/den && gh api repos/example/den/commits/e55067d --jq '.files[] | \"\\(.filename) +\\(.additions)\"'; git status -sb | head -1 && gh pr merge 200 -R example/den --merge",
  }),
  zoomEv(107, 270, "command", "sudo を実行", ["shell", "danger"], { tool: "Bash", command: "sudo apt install -y jq", description: "jq を入れる", failed: 0, branch: "fix/198", tool_use_id: "t107" }),
  zoomEv(108, 260, "github", "PR #200 をマージ", ["github", "important"], { url: `${GH}/pull/200`, tool: "Bash", command: "gh pr merge 200 -R example/den --merge", failed: 0, branch: "fix/198", tool_use_id: "t108" }),
  zoomEv(109, 255, "pr", "PR #200 がマージされた", ["github", "important"], { url: `${GH}/pull/200` }),
  zoomEv(110, 250, "den", "マージ権を OFF #198（issue が閉じた）", ["den", "important"]),
  // den の外へ送ったメッセージ（メッセージの記録）の後に「届かず」の通知が届いた。通知（事実の記録）は項目にせず、メッセージの届き方にする
  zoomEv(111, 200, "talk", "メッセージ", ["talk"], { scope: "den", from_persona: "den", to_name: "💻 #143 - 盤の札", msg_hash: "h111", body: "#143 はどうなっていますか？" }),
  zoomEv(1111, 198, "talk", "#143 の担当にメッセージ（届かず）", ["talk", "alert"], { direction: "sent", peer_name: "💻 #143 - 盤の札", branch: "HEAD", message: 111 }),
  zoomEv(112, 120, "github", "issue #205 を作成", ["github"], {
    url: `${GH}/issues/205`, tool: "Bash", failed: 0, branch: "HEAD", tool_use_id: "t112", description: "issue を立てる",
    command: ["f=$(mktemp) && cat > $f <<'E'", "## ログから押して開く詳細のタイムライン", "", "ログの行や吹き出しを押すと、その前後の詳しい出来事を開く。", "", "## 開き方", "", "- 押した項目を中心にして開く。", "- 吹き出しは要約の前の本文を出す。", "- ↗ だけがリンク。", "E", "gh issue create -R example/den --title '詳細のタイムライン' --body-file $f"].join("\n"),
  }),
  zoomEv(113, 60, "blocked", "作業ディレクトリ外への書き込みをブロック", ["claude", "alert"], { tool: "Edit", path: "/etc/hosts", reason_code: "outsideWritesBlocked", failed: 1, branch: "HEAD", tool_use_id: "t113" }),
  zoomEv(114, 3, "den", "den を再起動した", ["den"]),
].sort((a, b) => b.seq - a.seq);
const zoomMessage = (id, seq, direction, status, extra = {}) => ({
  id, msg_hash: `h${seq}`, sent_seq: direction === "sent" ? seq : null, received_seq: direction === "received" ? seq : null,
  from_persona: direction === "sent" ? "den" : "den--調査担当", to_persona: direction === "sent" ? "den--調査担当" : "den",
  at: zoomEvents.find((e) => e.seq === seq).at, status, digest: `要約 ${id}`, rev: id, direction, peer: "den--調査担当", peer_name: "den/調査担当", summary: null, flagged_at: null, flaggable: true, ...extra,
});
const zoomMessages = [
  zoomMessage(41, 104, "received", "delivered"),
  zoomMessage(42, 105, "sent", "delivered"),
];

// 詳細のタイムラインのツールの主な入力（input、#206）と、PR・issue のタイトル（title、#207）。押すのは 205（短い入力）。
// 長い入力（頭 512 バイト）は 1 行の JSON なので、8 行を超えるのは幅 360px のときだけ
// 表の形のないツールの入力は、入力の JSON（頭 512 バイトまで）
const longInput = JSON.stringify({
  channel_id: "C0123456789", thread_ts: "1762990000.000100",
  text: "PR #210 をマージしました。詳細のタイムラインに、ツールの主な入力と PR・issue の題を出します。撮影の場面も足したので、幅 360px の明暗で見てください。",
  reply_broadcast: true, unfurl_links: false, blocks: [{ type: "section", text: { type: "mrkdwn", text: "<https://github.com/example/den/pull/210|PR #210>" } }],
});
const inputEvents = [
  zoomEv(201, 60, "den", "同じセッションを再開した", ["den"]),
  zoomEv(202, 55, "github", "PR #200 をマージ", ["github", "important"], { url: `${GH}/pull/200`, tool: "Bash", command: "gh pr merge 200 -R example/den --merge", failed: 0, branch: "fix/198", tool_use_id: "t202", title: "詳細のタイムラインで、ツールの主な入力と PR・issue の題を見せる。入力はコマンドと同じ欄に出し、長ければ 8 行で切る。題は見出しのすぐ下に出し、長い題は 2 行まで出して、残りを「…」で切る。den が題を書き足したら、開いている詳細に差し込む" }),
  zoomEv(203, 50, "github", "issue #205 を作成", ["github"], { url: `${GH}/issues/205`, tool: "Bash", command: "gh issue create -R example/den --title 詳細 --body-file f", failed: 0, branch: "fix/198", tool_use_id: "t203", title: "詳細のタイムライン" }),
  zoomEv(204, 45, "github", "PR #206 を作成", ["github"], { url: `${GH}/pull/206`, tool: "Bash", command: "gh pr create -R example/den --fill", failed: 0, branch: "fix/198", tool_use_id: "t204" }),
  zoomEv(205, 40, "blocked", "分類器でブロック（マージ権の変更）", ["claude", "alert"], { tool: "mcp__plugin_den_den__set_merge", input: "den issues 90,91", reason_code: "classifier:auto-mode", category: "merge_grant_change", reason: "Merge Grant Change", branch: "fix/198", tool_use_id: "t205" }),
  zoomEv(206, 35, "blocked", "分類器でブロック（外部への送信）", ["claude", "alert"], { tool: "mcp__claude_ai_Slack__send_message", input: longInput, reason_code: "classifier:auto-mode", category: "external_send", reason: "External Send", branch: "fix/198", tool_use_id: "t206" }),
  zoomEv(207, 30, "web", "「lit-html repeat directive keyed」を検索", ["web"], { tool: "WebSearch", input: "lit-html repeat directive keyed", branch: "fix/198", tool_use_id: "t207" }),
  zoomEv(208, 25, "pr", "PR #210 がマージされた", ["github", "important"], { url: `${GH}/pull/210`, title: "撮影に詳細の場面を足す" }),
  zoomEv(209, 20, "den", "den を再起動した", ["den"]),
].sort((a, b) => b.seq - a.seq);

// 記録した指摘のフィールド（record_findings の記録）。3 件の回、指摘なしの回、10 件の回（5 件で切る）
const FINDING_SUMMARIES = [
  "指摘の行を開いたとき、記号の順でなく記録の順に並ぶ",
  "要約が長いと、2 行目が記号の下に回り込んで、どこからが次の指摘か分かりにくい",
  "指摘なしの回にも空の欄が出る",
  "失敗した記録にも件数が出る",
  "PR のない回で、行のリンク先が issue にならない",
  "暗い画面で記号の字が地に沈む",
  "同じ回を記録し直すと、行が 2 つ並ぶ",
  "起こした相手の名前が、担当名だけになる",
  "オフにした行に、相手の絵文字が付かない",
  "den:nap の行が、ほかのスキルと違う印になる",
];
const findingsOf = (pr, n) => FINDING_SUMMARIES.slice(0, n).map((summary, i) => ({ ref: `#${pr}-${String.fromCharCode(97 + i)}`, summary }));
const RECORD = "mcp__plugin_den_den__record_findings";
const findingEvents = [
  zoomEv(301, 60, "web", "「lit-html repeat directive keyed」を検索", ["web"], { tool: "WebSearch", input: "lit-html repeat directive keyed", tool_use_id: "t301" }),
  zoomEv(302, 55, "tool", "PR #570 の指摘を 3 件記録した", ["tool"], { url: `${GH}/pull/570`, tool: RECORD, failed: 0, tool_use_id: "t302", findings: findingsOf(570, 3) }),
  zoomEv(303, 50, "tool", "PR #571 の指摘なしを記録した", ["tool"], { url: `${GH}/pull/571`, tool: RECORD, failed: 0, tool_use_id: "t303" }),
  zoomEv(304, 45, "tool", "PR #572 の指摘を 10 件記録した", ["tool"], { url: `${GH}/pull/572`, tool: RECORD, failed: 0, tool_use_id: "t304", findings: findingsOf(572, 10) }),
  zoomEv(305, 40, "tool", "🦊 den/サブ を起こした", ["tool"], { tool: "mcp__plugin_den_den__turn_on", input: "den-sub", failed: 0, tool_use_id: "t305" }),
  zoomEv(306, 35, "tool", "den:nap を使った", ["tool"], { tool: "Skill", failed: 0, tool_use_id: "t306" }),
].sort((a, b) => b.seq - a.seq);

const withMerge = (merge, overrides = {}) => [persona("den", { caffeinate: true, merge, ...overrides }), ...team.slice(1), ...others];
const twoIssues = { mode: "issues", issues: [53, 90] };
// マージ権のバッジ。メイン（den）が #53・#90、デザインが #74 を持つ。badgeTeamAll ではデザインがオンラインで「すべて」
const badgeTeam = [persona("den", { caffeinate: true, merge: twoIssues }), team[1], { ...team[2], merge: { mode: "issues", issues: [74] } }, team[3], ...others];
// 作業中の場面のマージ権（#397 のルール: issue 単位のマージ権は受け持ちの人格にだけ付く）。メイン（den）が受け持ちの #53、調査担当が受け持ちの #74 を持つ
const queuedTeam = [persona("den", { caffeinate: true, merge: { mode: "issues", issues: [53] } }), { ...team[1], merge: { mode: "issues", issues: [74] } }, team[2], team[3], ...others];
// den が PR #120 のマージ権も持つ（#721）
const queuedPullTeam = [persona("den", { caffeinate: true, merge: { mode: "issues", issues: [53, 120] } }), ...queuedTeam.slice(1)];
const badgeTeamAll =[persona("den", { caffeinate: true, merge: twoIssues }), team[1], { ...team[2], state: "online", merge: { mode: "all", issues: [] } }, team[3], ...others];

export const scenes = [
  {
    // マージ権なし。「イシュー」に切り替えるときは、空の指定で送る
    name: "merge-none",
    scope: "den",
    merge: { mode: "none" },
    mergeOp: "toIssues",
    payloads: { daemon, personas: withMerge({ mode: "none", issues: [] }) },
  },
  {
    // issue を 2 件指定。「イシュー」の横に数を丸いバッジで出し、ボタンを --accent の細い枠にする
    name: "merge-issues",
    scope: "den",
    merge: { mode: "issues", count: "2" },
    payloads: { daemon, personas: withMerge(twoIssues) },
  },
  {
    // すべて。注意の色にし、戻るときの注意を出す。「なし」を押すと、呼んでいる間は押せない
    name: "merge-all",
    scope: "den",
    merge: { mode: "all" },
    mergeOp: "toNone",
    payloads: { daemon, personas: withMerge({ mode: "all", issues: [] }), mergeDelay: 300 },
  },
  {
    name: "merge-all-dark",
    scope: "den",
    colorScheme: "dark",
    merge: { mode: "all" },
    payloads: { daemon, personas: withMerge({ mode: "all", issues: [] }) },
  },
  {
    // オフラインの担当に「すべて」を付けようとすると、den の conflict の理由を行に出す
    name: "merge-offline",
    scope: "den--デザイン",
    merge: { mode: "none" },
    mergeOp: "conflict",
    mergeErrorText: "オフラインの人格には「すべて」を付けられません。先にオンにしてください",
    payloads: { daemon, personas: [...team, ...others] },
  },
  {
    // 時計が戻った後に den が起動し直す。リビジョンは前より小さいが、起動時刻が変わったので den の値（なし）を当てる
    name: "merge-restart",
    scope: "den",
    merge: { mode: "issues", count: "1" },
    mergeOp: "restart",
    payloads: { daemon, personas: withMerge({ mode: "issues", issues: [90] }) },
  },
  {
    // 変更の前に den が返した結果が、変更の後に届く。届いても「イシュー（#90）」には戻さない
    name: "merge-stale",
    scope: "den",
    merge: { mode: "issues", count: "1" },
    mergeOp: "stale",
    payloads: { daemon, personas: withMerge({ mode: "issues", issues: [90] }), hold: true },
  },
  {
    // イシューのタブ。issue を更新の新しい順に並べ、閉じる PR をその下に字下げする。選んだタブはコンソールごとに覚える。
    name: "issues",
    scope: "den",
    tab: "issues",
    work: workRows,
    nested: ["#91", "#96"],
    count: "8",
    meta: { "#90": "example-bot, alice · 10分", "#53": "example-bot · 1時間 enhancement", "#91": "fix/90 · 8分" },
    payloads: { daemon, personas: [...team, ...others], work },
  },
  {
    name: "issues-dark",
    scope: "den",
    colorScheme: "dark",
    tab: "issues",
    work: workRows,
    nested: ["#91", "#96"],
    count: "8",
    payloads: { daemon, personas: [...team, ...others], work },
  },
  {
    // 一覧の上に直近の閉じた PR を 3 件並べ、その上に「前を読み込んでいます」のマークを置く。一番古い閉じた PR が見出しのすぐ下に来て、マークは見出しの下に隠れる。
    // 撮った後に人が上へスクロールして、読み足している途中（-loading）も撮る。読み足しには答えない（payloads.closedHold）
    name: "issues-closed",
    scope: "den",
    tab: "issues",
    work: [...closedRows, ...workRows],
    nested: ["#91", "#96"],
    count: "8",
    closed: true,
    meta: { "#89": "fix/88 · マージ · 40分", "#87": "try/stream-sep · 閉じた · 6時間", "#86": "fix/84 · マージ · 1日" },
    payloads: { daemon, personas: [...team, ...others], work: workClosed, closedHold: true },
  },
  {
    name: "issues-closed-dark",
    scope: "den",
    colorScheme: "dark",
    tab: "issues",
    work: [...closedRows, ...workRows],
    nested: ["#91", "#96"],
    count: "8",
    closed: true,
    payloads: { daemon, personas: [...team, ...others], work: workClosed, closedHold: true },
  },
  {
    // 何もない。den は問い合わせ済み
    name: "issues-none",
    scope: "den",
    tab: "issues",
    work: [],
    count: "0",
    none: "open な issue と PR はありません",
    payloads: { daemon, personas: [...team, ...others], work: { ...work, issues: [], pulls: [] } },
  },
  {
    // den が起動した直後で、まだ GitHub に問い合わせていない。数は出さない
    name: "issues-unasked",
    scope: "den",
    tab: "issues",
    work: [],
    count: null,
    none: "den がまだ GitHub から取得していません。しばらくしてから見てください。",
    payloads: { daemon, personas: [...team, ...others] },
  },
  { name: "dark", scope: "den", colorScheme: "dark", payloads: { daemon, personas: [...team, ...others] } },
  { name: "info", scope: "dotfiles", sheet: true, payloads: { daemon, personas: [dotfiles, ...team] } },
  {
    name: "no-session",
    scope: "den--デザイン",
    sheet: true,
    payloads: { daemon, personas: [team[0], team[1], unstarted, team[3], ...others] },
  },
  // 見出しのセッション名。session_url があれば、名前と ↗ をまとめてセッションを開くリンクにする
  { name: "session-link", scope: "den", payloads: { daemon, personas: [...team, ...others] } },
  { name: "session-link-dark", scope: "den", colorScheme: "dark", payloads: { daemon, personas: [...team, ...others] } },
  // session_url がない（オフラインで bridge のセッションがない）。セッション名だけを出し、リンクにしない
  { name: "session-nourl", scope: "den--デザイン", payloads: { daemon, personas: [team[0], team[1], noUrl, team[3], ...others] } },
  { name: "session-nourl-dark", scope: "den--デザイン", colorScheme: "dark", payloads: { daemon, personas: [team[0], team[1], noUrl, team[3], ...others] } },
  {
    // 名前の長い担当。幅 360px では、見出しのバーの名前を先に「…」で省き、右端の絞り込みのボタンは形を保つ（700px は省かない）。
    // 2 列（HTTP サーバーの 883px・900px）は、絞り込みを右に寄せて名前に幅を回すので省かない
    name: "name-long",
    scope: "den--ドキュメントの調査担当",
    nameCut: { 360: true, 700: false, 883: false, 900: false },
    payloads: { daemon, personas: [...team, longWorker, ...others] },
  },
  {
    name: "name-long-dark",
    scope: "den--ドキュメントの調査担当",
    colorScheme: "dark",
    nameCut: { 360: true, 700: false, 883: false, 900: false },
    payloads: { daemon, personas: [...team, longWorker, ...others] },
  },
  {
    // 1 行に入らない長いグループ名。ドロワーの行で、グループ名のタグを名前より先に「…」で切る
    name: "chips-long",
    scope: "den",
    tagCut: true,
    payloads: { daemon: { ...daemon, groups: [null, "acme-research-and-development-long-group"] }, personas: [{ ...team[0], group: "acme-research-and-development-long-group" }, ...team.slice(1), ...others] },
  },
  {
    name: "normal",
    scope: "den",
    sheet: true,
    own: "オフにする",
    // ドロワーの一番下の段とアカウントのメニューを確かめて撮る
    account: true,
    rows: [turnOff("den"), turnOff("den--調査担当"), turnOn("den--デザイン"), turnOn("den--レビュー"), ...othersRows],
    payloads: { daemon, personas: [...team, ...others] },
  },
  {
    // 人格のメニューの「ひと眠り」（オンラインの人格だけ。「オフにする」の上）。メニューを開いたところ（-nap-menu）と、
    // 押して通知が出て、ログに「おやすみなさいの声をかけた」（den の家のアイコン）が足されたところ（-nap-asked）を撮る。見本は Doze1・Doze2
    name: "nap",
    scope: "den--調査担当",
    nap: true,
    payloads: { daemon, personas: [...team, ...others] },
  },
  {
    name: "nap-dark",
    scope: "den--調査担当",
    colorScheme: "dark",
    nap: true,
    payloads: { daemon, personas: [...team, ...others] },
  },
  // 人格のメニューの「おいとま」（オフラインの担当だけ）。押すと確認を出す（1 列は下からのシート、ペインを並べる幅は真ん中のダイアログ）。
  // 確認を出したところ（-retire-ask）を撮る。「キャンセル」で何も呼ばず、「おいとま」で retire を呼ぶことを確かめる。見本は Doze3・Doze4
  ...["light", "dark"].map((colorScheme) => ({
    name: `retire${colorScheme === "dark" ? "-dark" : ""}`,
    scope: "den--デザイン",
    colorScheme,
    retire: true,
    payloads: { daemon, personas: [...team, ...others] },
  })),
  {
    // メインがオンラインで担当が全員オフラインのリポジトリは、オフラインの担当の行もメインの行の後に出す。
    name: "workers-offline",
    scope: "den",
    rows: [turnOff("den"), turnOn("den--調査担当"), turnOn("den--デザイン"), turnOn("den--レビュー"), ...othersRows],
    payloads: { daemon, personas: [team[0], ...team.slice(1).map((member) => ({ ...member, state: "offline", caffeinate: false })), ...others] },
  },
  {
    // 担当を増やすシートを開いたところ（担当の画面から開いても、タイトルはメインの名前）。名前のフィールドの下に「引き継ぎ元」の行が 1 つで、最初は「なし」。
    // 行を押すと引き継ぎ元のメニュー（-from-menu）。メインを先頭に、オフラインでない担当、オフラインの担当。オフラインには「オンにして頼む」。
    // エラーの担当（バグ）とセッションのない担当（下書き）は押せない。デザインを選ぶと、添え書きが替わる（-from）。見本は Sp1〜Sp3
    name: "team-sheet",
    scope: "den--調査担当",
    open: true,
    fromMenu: true,
    fromItems: [["🦊 メイン", true], ["🦊 調査担当", true], ["🦊 バグ", false], ["🦊 デザイン オンにして頼む", true], ["🦊 レビュー オンにして頼む", true], ["🦊 下書き", false]],
    from: "den--デザイン",
    fromName: "🦊 デザイン",
    payloads: {
      daemon,
      personas: [...team, worker("den", "バグ", { state: "error", last_active: NOW - 30 * MIN }), worker("den", "下書き", { state: "offline", session_id: null, session_url: null, last_active: null }), ...others],
    },
  },
  {
    // 引き継ぎ元から増やして、日記を待っている間（daemon.splits）。ドロワーの den の並びの、引き継ぎ元（調査担当）の行のすぐ後ろに、
    // 回るアイコンと「テスト担当」、その下に「調査担当 の日記を待っています」の 2 行の行を出す（押せない）。担当が一覧に出たら、ふつうの行に替わる。見本は Sp4
    name: "team-sheet-wait",
    scope: "den",
    wait: { id: "den--テスト担当", name: "テスト担当", from: "den--調査担当" },
    waitSub: "調査担当 の日記を待っています",
    payloads: {
      daemon: { ...daemon, splits: [{ id: "den--テスト担当", repo: "den", name: "テスト担当", group: null, from: "den--調査担当", from_name: "den/調査担当", asked_at: NOW - MIN }] },
      personas: [...team, ...others],
    },
  },
  {
    // 最近の記録が、透明なバーとグラデーションのステータスバーの下まで続く。
    name: "feed-long",
    scope: "den",
    payloads: { daemon, personas: [persona("den", { caffeinate: true, events: longFeed }), ...team.slice(1), ...others] },
  },
  {
    // タグの付いた記録。文の頭にアイコンを並べ、danger の文は太字の --crit にする。「重要」の絞り込みで、web・talk・claude・docker・shell だけの記録と知らないタグは出さない。
    name: "feed-tags",
    scope: "den",
    storage: mainSaved,
    pressed: "重要",
    feed: mainTexts,
    danger: ["sudo apt install jq", "git push --force"],
    payloads: { daemon, personas: feedPersonas },
  },
  {
    // タグのプルダウンを開く。初めは「すべて」で、talk の記録のほかは全部出す。
    name: "feed-pulldown",
    scope: "den",
    feedOpen: true,
    feed: allTexts,
    mainFeed: mainTexts,
    tool: toolTexts,
    payloads: { daemon, personas: feedPersonas },
  },
  {
    // 「すべて」を保存していたコンソール。tool の記録はツールボックスのアイコン
    name: "feed-tool",
    scope: "den",
    storage: { "den-feed-tags5:den": ["important", "alert", "danger", "den", "github", "web", "tool", "talk", "claude", "docker", "shell"] },
    pressed: "すべて",
    feed: allTexts,
    tool: toolTexts,
    payloads: { daemon, personas: feedPersonas },
  },
  {
    // 記録はすべて出し、吹き出しは隠していたコンソール（talk のほかを全部）。talk は吹き出しの出し入れだけなので、記録はすべて出す
    name: "feed-tool-notalk",
    scope: "den",
    storage: { "den-feed-tags5:den": ["important", "alert", "danger", "den", "github", "web", "tool", "claude", "docker", "shell"] },
    pressed: "",
    feedName: "タグ 10",
    feed: allTexts,
    tool: toolTexts,
    payloads: { daemon, personas: feedPersonas },
  },
  {
    // 「重要」を保存していたコンソール。tool の記録は出さない
    name: "feed-tool-main",
    scope: "den",
    storage: mainSaved,
    pressed: "重要",
    feed: mainTexts,
    payloads: { daemon, personas: feedPersonas },
  },
  {
    // リンク先のある記録は行全体をリンクにし、右端に外部リンクのアイコンを置く。important は星（--mark）で、文はふつうの太さ。
    name: "feed-links",
    scope: "den",
    storage: mainSaved,
    pressed: "重要",
    feed: linkedMain.map(([text]) => text),
    links,
    important,
    payloads: { daemon, personas: linkedPersonas },
  },
  {
    // 「すべて」を保存していたコンソール（暗い色）
    name: "feed-links-dark",
    scope: "den",
    colorScheme: "dark",
    storage: { "den-feed-tags5:den": ["important", "alert", "danger", "den", "github", "web", "tool", "talk", "claude", "docker", "shell"] },
    pressed: "すべて",
    feed: linked.map(([text]) => text),
    links: allLinks,
    web: true,
    important,
    payloads: { daemon, personas: linkedPersonas },
  },
  {
    // 「すべて」を保存していたコンソール。web の記録は地球のアイコンで、リンク先は den が渡す url のまま
    name: "feed-web",
    scope: "den",
    storage: { "den-feed-tags5:den": ["important", "alert", "danger", "den", "github", "web", "tool", "talk", "claude", "docker", "shell"] },
    pressed: "すべて",
    feed: linked.map(([text]) => text),
    links: allLinks,
    web: true,
    important,
    payloads: { daemon, personas: linkedPersonas },
  },
  {
    // 「重要」と talk を保存していたコンソール。web の記録は出さない。切り替えはどちらも選ばない
    name: "feed-web-main",
    scope: "den",
    storage: { "den-feed-tags5:den": [...MAIN, "talk"] },
    pressed: "",
    feed: linkedMain.map(([text]) => text),
    links,
    payloads: { daemon, personas: linkedPersonas },
  },
  {
    // ログの流れ。会話と記録を時刻の順に混ぜ、新しいものを下に並べる。相手が変わると段を出し、記録をはさんでも同じ相手で 1 時間以内なら続ける。
    // 初めは「すべて」で、吹き出しも出す（talk の記録は吹き出しが受け持つので出さない）
    name: "stream-mixed",
    scope: "den",
    stream: mixedStream,
    payloads: { daemon, personas: streamPersonas(mixedEvents), messages: mixedMessages.map(message) },
  },
  {
    // 「重要」と talk を保存していたコンソール。吹き出しを出し、web の記録は出さない
    name: "stream-old-main",
    scope: "den",
    storage: { "den-feed-tags5:den": [...MAIN, "talk"] },
    pressed: "",
    stream: mixedStream.filter((s) => s !== "・「redis cache ttl」を検索"),
    payloads: { daemon, personas: streamPersonas(mixedEvents), messages: mixedMessages.map(message) },
  },
  {
    // 「重要」を保存していたコンソール。talk を選んでいないので、吹き出しと相手の段を出さない
    name: "stream-main",
    scope: "den",
    storage: mainSaved,
    pressed: "重要",
    stream: mainStream,
    payloads: { daemon, personas: streamPersonas(mixedEvents), messages: mixedMessages.map(message) },
  },
  {
    name: "stream-mixed-dark",
    scope: "den",
    colorScheme: "dark",
    stream: mixedStream,
    payloads: { daemon, personas: streamPersonas(mixedEvents), messages: mixedMessages.map(message) },
  },
  {
    // 要約がまだない行は、吹き出しの中に点を 3 つ並べて明滅させる。流れの先頭が記録なら、段は時刻だけ
    name: "stream-pending",
    scope: "den",
    stream: ["段", "・新しいセッションを始めた", "段 🦊 den/調査担当", "← #155 を拾ったよ。担当のセッションを立てて始めます。", "・PR #150 を作成", "→ …", "← …"],
    pending: 2,
    payloads: {
      daemon,
      personas: streamPersonas([[2, 50, "新しいセッションを始めた", ["den"]], [3, 12, "PR #150 を作成", ["github"], `${GH}/pull/150`]]),
      messages: [[1, 40, "received", ...RESEARCH, "#155 を拾ったよ。担当のセッションを立てて始めます。"], [2, 3, "sent", ...RESEARCH, null], [3, 2, "received", ...RESEARCH, null]].map(message),
    },
  },
  // 要約のフラグ（#452）。フラグの付いた吹き出しの外側（受けたものは右、送ったものは左）に旗を出す。フラグで作り直している間（3）は点を明滅させ、旗も添える。
  // フラグのない吹き出し（1）を長押しして「要約がおかしい」のメニュー（-menu-flag）、選んで旗の出た形（-flagged）、フラグの付いた吹き出し（2）を長押しして「フラグを外す」（-menu-unflag）、
  // 一番下の吹き出し（4）を長押ししたメニュー（-menu-last。下のタブのバーの上に見せる）を撮る（shots.mjs の flagChecks）
  ...["light", "dark"].map((colorScheme) => ({
    name: `stream-flag${colorScheme === "dark" ? "-dark" : ""}`,
    scope: "den",
    colorScheme,
    stream: ["段", "・新しいセッションを始めた", "段 🦊 den/調査担当", "← PR #150 を作ったので、レビューをお願いします。", "→ 見ておきます。気になる所は PR に書きます。", "← …", "← レビューの指摘を直して、もう一度出しました。"],
    pending: 1,
    flagOp: { flag: 1, unflag: 2, last: 4, flagged: [2, 3, 4] },
    payloads: {
      daemon,
      personas: streamPersonas([[2, 50, "新しいセッションを始めた", ["den"]]]),
      messages: [
        [1, 40, "received", ...RESEARCH, "PR #150 を作ったので、レビューをお願いします。"],
        [2, 30, "sent", ...RESEARCH, "見ておきます。気になる所は PR に書きます。"],
        [3, 4, "received", ...RESEARCH, null],
        [4, 2, "received", ...RESEARCH, "レビューの指摘を直して、もう一度出しました。"],
      ].map(message).map((m) => (m.id === 1 ? m : { ...m, flagged_at: NOW - 60_000, flaggable: true })),
    },
  })),
  {
    // 同じ相手でも、前の項目から 1 時間以上あいたら、段を出し直す
    name: "stream-gap",
    scope: "den",
    stream: ["段 🥪 lunch", "← お弁当の写真、どこに置けばいい？", "→ ~/photos/lunch に置いてね。", "・オフにした", "段 🥪 lunch", "← 置いたよ。", "→ ありがとう。"],
    payloads: {
      daemon,
      personas: streamPersonas([[1, 190, "オフにした", ["den"]]]),
      messages: [
        [1, 200, "received", "lunch", "lunch", "お弁当の写真、どこに置けばいい？"],
        [2, 195, "sent", "lunch", "lunch", "~/photos/lunch に置いてね。"],
        [3, 120, "received", "lunch", "lunch", "置いたよ。"],
        [4, 118, "sent", "lunch", "lunch", "ありがとう。"],
      ].map(message),
    },
  },
  {
    // 記録をはさんでも、同じ相手で 1 時間以内なら段を出さずに続ける
    name: "stream-between",
    scope: "den",
    stream: ["段 🦊 den/調査担当", "← 調べ終わったので push するね。", "・fix/150 に push", "・PR #151 を作成", "→ 見たよ。マージしておく。", "・PR #151 をマージ", "← ありがとう。"],
    payloads: {
      daemon,
      personas: streamPersonas([
        [1, 25, "fix/150 に push", ["github"], `${GH}/tree/fix/150`],
        [2, 20, "PR #151 を作成", ["github"], `${GH}/pull/151`],
        [3, 10, "PR #151 をマージ", ["github", "important"], `${GH}/pull/151`],
      ]),
      messages: [[1, 30, "received", ...RESEARCH, "調べ終わったので push するね。"], [2, 15, "sent", ...RESEARCH, "見たよ。マージしておく。"], [3, 5, "received", ...RESEARCH, "ありがとう。"]].map(message),
    },
  },
  ...["", "-dark"].map((suffix) => ({
    // 続けて起きた同じ記録（同じルールか種類で、文が同じ）は 1 行にまとめ、文の後ろに数を添える。間に別の記録か会話があればまとめない。
    // 長い文は「…」で切り、数は残す。段の時刻は、まとめた中で一番新しい記録のもの
    name: `stream-repeat${suffix}`,
    scope: "den",
    ...(suffix ? { colorScheme: "dark" } : {}),
    stream: [
      "段", "・docker compose を実行 (3)", "・fix/99 に push", "・docker compose を実行",
      "段 🦊 den/調査担当", "← まとめた行を撮ったよ。", "・bun test を実行 (2)",
      `・${REPEAT_LONG} (12)`,
    ],
    repeat: true,
    repeatAt: NOW - 45 * MIN,
    payloads: {
      daemon,
      personas: streamPersonas([
        [1, 50, "docker compose を実行", ["docker"], null, { kind: "command", rule: "docker-compose" }],
        [2, 48, "docker compose を実行", ["docker"], null, { kind: "command", rule: "docker-compose" }],
        [3, 45, "docker compose を実行", ["docker"], null, { kind: "command", rule: "docker-compose" }],
        [4, 40, "fix/99 に push", ["github"], `${GH}/tree/fix/99`],
        [5, 35, "docker compose を実行", ["docker"], null, { kind: "command", rule: "docker-compose" }],
        [6, 25, "bun test を実行", ["shell"], null, { kind: "command", rule: "bun-test" }],
        [7, 20, "bun test を実行", ["shell"], null, { kind: "command", rule: "bun-test" }],
        ...Array.from({ length: 12 }, (_, i) => [8 + i, 15 - i, REPEAT_LONG, ["claude", "alert"], null, { kind: "blocked" }]),
      ]),
      messages: [[1, 30, "received", ...RESEARCH, "まとめた行を撮ったよ。"]].map(message),
    },
  })),
  {
    // 詳細のタイムライン。zoom.row の記録の行を押して開いた画面と、zoom.bubble の吹き出しを押して開いた画面を撮る（shots.mjs の zoomChecks）
    name: "zoom",
    scope: "den",
    zoom: { row: 107, bubble: 42, bubbleSeq: 105, long: 112 },
    payloads: { daemon, personas: [persona("den", { caffeinate: true, events: zoomEvents }), ...team.slice(1), ...others], messages: zoomMessages },
  },
  {
    name: "zoom-dark",
    scope: "den",
    colorScheme: "dark",
    zoom: { row: 107, bubble: 42, bubbleSeq: 105, long: 112 },
    payloads: { daemon, personas: [persona("den", { caffeinate: true, events: zoomEvents }), ...team.slice(1), ...others], messages: zoomMessages },
  },
  {
    // 詳細のタイムラインのツールの主な入力と、PR・issue のタイトル。zoomInput.row の記録の行を押して開いた画面を撮る（shots.mjs の zoomInputChecks）
    name: "zoom-input",
    scope: "den",
    zoomInput: { row: 205, short: [205, 207], long: 206, titled: { 202: true, 203: false, 208: false }, untitled: 204 },
    payloads: { daemon, personas: [persona("den", { caffeinate: true, events: inputEvents }), ...team.slice(1), ...others] },
  },
  {
    name: "zoom-input-dark",
    scope: "den",
    colorScheme: "dark",
    zoomInput: { row: 205, short: [205, 207], long: 206, titled: { 202: true, 203: false, 208: false }, untitled: 204 },
    payloads: { daemon, personas: [persona("den", { caffeinate: true, events: inputEvents }), ...team.slice(1), ...others] },
  },
  // 詳細のタイムラインの、記録した指摘のフィールド。zoomFindings.row の記録の行を押して開き、3 件・指摘なし・10 件（切った形と開いた形）を撮る（shots.mjs の zoomFindingsChecks）
  ...["light", "dark"].map((colorScheme) => ({
    name: `zoom-findings${colorScheme === "dark" ? "-dark" : ""}`,
    scope: "den",
    colorScheme,
    zoomFindings: { row: 302, three: 302, none: 303, ten: 304 },
    payloads: { daemon, personas: [persona("den", { caffeinate: true, events: findingEvents }), ...team.slice(1), ...others] },
  })),
  {
    // 流れを一番下から上へ戻しても、見出しのバーは動かず、流れだけがスクロールする（畳む形はない）。上へ戻した形も撮る（-up）
    name: "stream-scroll",
    scope: "den",
    scroll: true,
    payloads: { daemon, personas: streamPersonas(longStreamEvents), messages: longStreamMessages.map(message) },
  },
  {
    name: "error",
    scope: "den",
    own: "オンにする",
    payloads: { daemon, personas: [persona("den", { state: "error", caffeinate: true }), ...team.slice(1), ...others] },
  },
  // ドロワーの行をずらして出す電源のボタン。エラー（メイン。表示中）・オンライン・オフラインの行を 1 つずつずらし、全部をずらした形を明暗で撮る
  ...["light", "dark"].map((colorScheme) => ({
    name: `power${colorScheme === "dark" ? "-dark" : ""}`,
    scope: "den",
    colorScheme,
    power: ["den", "den--調査担当", "den--デザイン"],
    rows: [turnOn("den"), turnOff("den--調査担当"), turnOn("den--デザイン"), turnOn("den--レビュー"), ...othersRows],
    payloads: { daemon, personas: [persona("den", { state: "error", caffeinate: true }), ...team.slice(1), ...others] },
  })),
  {
    name: "offline-worker",
    scope: "den--デザイン",
    own: "オンにする",
    rows: [turnOff("den"), turnOff("den--調査担当"), turnOn("den--デザイン"), turnOn("den--レビュー"), ...othersRows],
    payloads: { daemon, personas: [...team, ...others] },
  },
  {
    // 幅に余裕がない場面。
    name: "tight",
    scope: "den",
    state: "オンライン（未確認）",
    payloads: {
      daemon,
      personas: [
        persona("den", { connection_known: false, last_active: NOW - 720 * MIN, context_usage: { tokens: 800_000, ratio: 0.8 } }),
        ...team.slice(1),
        persona("penguin",{ state: "error", emoji: "🐧" }),
        persona("dotfiles", { state: "error", emoji: "🔧" }),
        ...others,
      ],
    },
  },
  {
    // 全員がオフラインのリポジトリは、担当がいてもメインの 1 行にする。
    name: "all-offline",
    scope: "den",
    rows: [turnOn("den"), ...othersRows],
    payloads: {
      daemon,
      personas: [
        persona("den", { state: "offline", last_active: NOW - 100 * MIN }),
        ...team.slice(1).map((member) => ({ ...member, state: "offline", caffeinate: false })),
        ...others,
      ],
    },
  },
  {
    // 担当だけがオンラインのリポジトリは、メインの行に「オンにする」を出す。
    name: "main-offline",
    scope: "den",
    own: "オンにする",
    rows: [turnOn("den"), turnOff("den--調査担当"), turnOn("den--デザイン"), turnOn("den--レビュー"), ...othersRows],
    payloads: { daemon, personas: [persona("den", { state: "offline", last_active: NOW - 100 * MIN }), ...team.slice(1), ...others] },
  },
  {
    // 絞り込みに当たった担当は、オフラインでも行を出す。
    name: "filter-offline",
    scope: "den",
    filter: "offline",
    rows: [turnOn("den--デザイン"), turnOn("den--レビュー"), ...othersRows],
    payloads: { daemon, personas: [...team, ...others] },
  },
  {
    // 「オンライン」の絞り込みにエラーの人格（den）は当たらない（「すべて」と「エラー」にだけ出る）。
    name: "filter-online",
    scope: "den",
    filter: "online",
    rows: [turnOff("den--調査担当")],
    payloads: { daemon, personas: [persona("den", { state: "error", caffeinate: true }), ...team.slice(1), ...others] },
  },
  {
    // 2 グループ。名前のあるグループの人格には、リポジトリの既定と同じでもバッジを出す（acme）。
    // 既定のプロファイルの人格（acme--個人で調査）には、リポジトリの既定が acme でも出さない。
    name: "groups",
    scope: "den",
    tagged: ["acme", "acme--レビュー", "den--会社で調査"],
    chip: false,
    pick: true,
    pickOptions: ["指定なし", "acme"],
    menu: true,
    rows: [
      turnOff("acme"), turnOff("acme--個人で調査"), turnOn("acme--レビュー"),
      turnOff("den"), turnOff("den--会社で調査"), turnOff("den--調査担当"), turnOn("den--デザイン"), turnOn("den--レビュー"),
      ...othersRows,
    ],
    payloads: { daemon: groupsDaemon, personas: twoGroups },
  },
  {
    // 既定と別の、名前のあるグループの担当は、本文の見出しにもバッジを出す。
    name: "groups-worker",
    scope: "den--会社で調査",
    chip: true,
    payloads: { daemon: groupsDaemon, personas: twoGroups },
  },
  {
    // リポジトリの既定と同じ、名前のあるグループのメインにも、見出しと行にバッジを出す。
    name: "groups-main",
    scope: "acme",
    chip: true,
    tagged: ["acme", "acme--レビュー", "den--会社で調査"],
    payloads: { daemon: groupsDaemon, personas: twoGroups },
  },
  {
    // 既定のプロファイルの担当には、見出しにもバッジを出さない。
    name: "groups-default-worker",
    scope: "acme--個人で調査",
    chip: false,
    payloads: { daemon: groupsDaemon, personas: twoGroups },
  },
  {
    // グループで絞り込む。当たった担当は、オフラインでも行を出す。
    name: "groups-filter",
    scope: "acme",
    group: "acme",
    tagged: ["acme", "acme--レビュー", "den--会社で調査"],
    rows: [turnOff("acme"), turnOn("acme--レビュー"), turnOff("den--会社で調査")],
    payloads: { daemon: groupsDaemon, personas: twoGroups },
  },
  {
    // 「指定なし」で絞ると、既定のプロファイルの人格だけが残る。
    name: "groups-filter-none",
    scope: "den",
    group: "",
    tagged: [],
    rows: [turnOff("acme--個人で調査"), turnOff("den"), turnOff("den--調査担当"), turnOn("den--デザイン"), turnOn("den--レビュー"), ...othersRows],
    payloads: { daemon: groupsDaemon, personas: twoGroups },
  },
  {
    // リポジトリの既定が acme で、メインも acme。▾ は引き継ぎ元によらず押せる。引き継ぎ元が「なし」で ▾ の「指定なし」を選ぶと、すぐ標準のプロファイルにまっさらで増やす。
    name: "groups-split",
    scope: "acme",
    split: "",
    sent: { repo: "acme", name: "テスト担当", group: "" },
    payloads: { daemon: groupsDaemon, personas: twoGroups },
  },
  {
    // リポジトリの既定は標準のプロファイル。引き継ぎ元に調査担当を選び、▾ で acme を選ぶと、すぐ acme で、調査担当の日記から増やす（from を送る）。
    name: "groups-split-named",
    scope: "den",
    split: "acme",
    sent: { repo: "den", name: "テスト担当", from: "den--調査担当", group: "acme" },
    payloads: { daemon: groupsDaemon, personas: twoGroups },
  },
  {
    // メインがリポジトリの既定（acme）と別のグループ（標準のプロファイル）で動いている。日記を頼むのでグループは問わず、メインを引き継ぎ元に選べる。
    // ▾ で「指定なし」を選ぶと、メインの日記から増やす。
    name: "groups-split-main-elsewhere",
    scope: "acme",
    split: "",
    sent: { repo: "acme", name: "テスト担当", from: "acme", group: "" },
    payloads: { daemon: groupsDaemon, personas: [{ ...company[0], group: null }, ...company.slice(1), ...team, borrowed, ...others] },
  },
  {
    // シートの「担当を増やす」の分割ボタンの ▾ を押すと、ボタンの真上にメニューを開き、右端を揃える。
    name: "groups-pick",
    scope: "den",
    pickOpen: true,
    payloads: { daemon: groupsDaemon, personas: twoGroups },
  },
  {
    // グループが 1 つだけなら、絞り込みのグループと、送るボタンの ▾ を出さない。
    name: "one-group",
    scope: "den",
    pick: false,
    groups: false,
    payloads: { daemon: { ...daemon, groups: [null] }, personas: [...team, ...others] },
  },
  {
    // ドロワーの一覧の最後に、den（雲）とこのコンソール（PC）のバージョンを出す。このコンソールの行の右端に読み直すアイコン。
    name: "build",
    scope: "den",
    client: { commit: "41c65f0", built_at: BUILT_AT },
    builds: [
      { side: "server", commit: "9c067a9", built_at: BUILT_AT - 50 * MIN },
      { side: "client", commit: "41c65f0", built_at: BUILT_AT },
    ],
    payloads: { daemon: { ...daemon, build: { commit: "9c067a9", built_at: BUILT_AT - 50 * MIN } }, personas: [...team, ...others] },
  },
  {
    // バージョンのない側（den）は行ごと出さない。built_at がなければ番号だけ。
    name: "build-one",
    scope: "den",
    client: { commit: "dev" },
    builds: [{ side: "client", commit: "dev" }],
    payloads: { daemon, personas: [...team, ...others] },
  },
  // ドロワーの人格の一覧の一番最後（バージョンの表の上）に、区切り線と連絡係の行。点は daemon.liaison（running はオンラインの点、starting は接続中の点、stopped はオフラインの点）。
  // 右端の「常時起動」は時刻と同じ字。枠の数（オンライン n/m）には数えない。liaison は点の状態
  ...[
    ["running", "online"],
    ["starting", "starting"],
    ["stopped", "offline"],
  ].flatMap(([state, dot]) =>
    [undefined, "dark"].map((colorScheme) => ({
      name: `liaison-${state}${colorScheme ? "-dark" : ""}`,
      scope: "den",
      colorScheme,
      liaison: dot,
      client: { commit: "41c65f0", built_at: BUILT_AT },
      builds: [
        { side: "server", commit: "9c067a9", built_at: BUILT_AT - 50 * MIN },
        { side: "client", commit: "41c65f0", built_at: BUILT_AT },
      ],
      payloads: { daemon: { ...daemon, liaison: state, build: { commit: "9c067a9", built_at: BUILT_AT - 50 * MIN } }, personas: [...team, ...others] },
    })),
  ),
  // サポート（_support）は、リポジトリのまとまりにせず、連絡係のすぐ上に `● 🛟 サポート　7分前` の 1 行で出す（#483）。
  // 人格の一覧から 14px あけ、サポートと連絡係を同じ区切り（上下の線）の中に並べる。support は確かめる形（shots.mjs の supportChecks）
  ...[undefined, "dark"].map((colorScheme) => ({
    name: `liaison-support${colorScheme ? "-dark" : ""}`,
    scope: "den",
    colorScheme,
    liaison: "online",
    support: { dot: "online" },
    client: { commit: "41c65f0", built_at: BUILT_AT },
    builds: [
      { side: "server", commit: "9c067a9", built_at: BUILT_AT - 50 * MIN },
      { side: "client", commit: "41c65f0", built_at: BUILT_AT },
    ],
    payloads: { daemon: { ...daemon, liaison: "running", build: { commit: "9c067a9", built_at: BUILT_AT - 50 * MIN } }, personas: [...team, support, ...others] },
  })),
  {
    // 連絡係を持たない den（daemon.liaison が null）では、連絡係の行を出さない
    name: "liaison-none",
    scope: "den",
    client: { commit: "41c65f0", built_at: BUILT_AT },
    builds: [
      { side: "server", commit: "9c067a9", built_at: BUILT_AT - 50 * MIN },
      { side: "client", commit: "41c65f0", built_at: BUILT_AT },
    ],
    payloads: { daemon: { ...daemon, liaison: null, build: { commit: "9c067a9", built_at: BUILT_AT - 50 * MIN } }, personas: [...team, ...others] },
  },
  // マージ権のバッジと、行をずらして出すボタン。ずらして撮るので時間がかかる。相対時刻（「10分」）を確かめる場面より後に置く
  {
    // 一番上に固定した、この人格の作業中（#53・#54。順番の番号）と、その下の調査担当とレビューの作業中のまとまり、見出し「イシュー（1）」の下のイシュー（#90）。
    // 開いた形を -working に、見出しの段を押して折りたたんだ形を -working-folded に撮る（mine）。
    // 「イシュー」でイシューのタブを開くと、マージ権の付いた issue の meta 行の頭にバッジを出す。マージ権は受け持ちの人格だけが持つ（#397）。この人格の #53 と、調査担当の #74。
    // 作業中の行を左へずらすと「マージ権」のボタンが出る。付ける相手は受け持ちの人格。誰も持っていない #54 は「マージ権」、受け持ち（この人格）が持つ #53 は「外す」。
    // イシューの #90 は「要検討」と「進める」（-swipe-<内容> で撮る）。「引き継ぐ」は events-check で確かめる
    name: "merge-issues-tab",
    scope: "den",
    tab: "issues",
    work: queuedRows,
    nested: ["#91"],
    count: "11",
    merge: { mode: "issues", count: "1" },
    badges: { "#53": ["🦊 den 🚩🔑"], "#61": ["🦊 den 🚩"], "#74": ["🦊 / 調査担当 🔑"] },
    swipe: { "#54": "add", "#53": "remove" },
    advanceSwipe: { "#90": "advance" },
    mine: queuedMine,
    mergeOp: "lock",
    payloads: { daemon, personas: queuedTeam, work: workQueued, actDelay: 300 },
  },
  {
    name: "merge-issues-tab-dark",
    scope: "den",
    colorScheme: "dark",
    tab: "issues",
    work: queuedRows,
    nested: ["#91"],
    count: "11",
    merge: { mode: "issues", count: "1" },
    badges: { "#53": ["🦊 den 🚩🔑"], "#61": ["🦊 den 🚩"], "#74": ["🦊 / 調査担当 🔑"] },
    swipe: { "#54": "add", "#53": "remove" },
    advanceSwipe: { "#90": "advance" },
    mine: queuedMine,
    payloads: { daemon, personas: queuedTeam, work: workQueued },
  },
  // 作業中に入った PR の行（#721）。PR #120（信頼するアカウント、den の作業中、マージ権あり・着手）は番号の後ろに「PR」のバッジ、2 行目の頭に「🦊 den 🚩🔑」、
  // ずらすとマージ権のボタン（den が持つので「外す」。-swipe-remove で撮る）。PR #121（信頼しないアカウント、調査担当の作業中）はバッジ「PR」だけで、ずらさない
  ...[undefined, "dark"].map((colorScheme) => ({
    name: `queued-pulls-issues-tab${colorScheme ? "-dark" : ""}`,
    scope: "den",
    colorScheme,
    tab: "issues",
    work: queuedPullRows,
    nested: ["#91"],
    count: "13",
    merge: { mode: "issues", count: "2" },
    badges: { "#53": ["🦊 den 🚩🔑"], "#61": ["🦊 den 🚩"], "#74": ["🦊 / 調査担当 🔑"], "#120": ["🦊 den 🚩🔑"] },
    swipe: { "#120": "remove" },
    queuedPulls: { pill: ["#120", "#121"], swipe: ["#120"] },
    // 出した人格のバッジ（#1028）。#53 の下の PR #96 は行の頭、作業中の PR #120 は人格のバッジの後ろ。どちらもブランチの前
    creators: { "#96": "🦊 / 調査担当", "#120": "🦊 / デザイン" },
    mine: queuedPullMine,
    payloads: { daemon, personas: queuedPullTeam, work: workQueuedPulls },
  })),
  {
    // 「要検討」のフラグのある #90（下に PR #91）と #74 を、イシューの下の見出し「要検討（2）」の下にまとめ、バッジを出して薄くする。
    // 「要検討」の行には、マージ権のバッジ（#90 の den、#74 のデザイン）を出さない。
    // 行をずらすと、フラグのない #54 はマージ権のボタンの左に「要検討」、フラグのある #74 は「検討」だけ（-swipe-later・-swipe-review で撮る）
    name: "later-issues-tab",
    scope: "den",
    tab: "issues",
    work: laterRows,
    nested: ["#96", "#91"],
    count: "8",
    merge: { mode: "issues", count: "2" },
    badges: { "#53": ["🦊 den 🔑"] },
    later: ["#90", "#74"],
    laterNested: ["#91"],
    laterSwipe: { "#54": "later", "#74": "review" },
    payloads: { daemon, personas: badgeTeam, work: workLater },
  },
  {
    name: "later-issues-tab-dark",
    scope: "den",
    colorScheme: "dark",
    tab: "issues",
    work: laterRows,
    nested: ["#96", "#91"],
    count: "8",
    merge: { mode: "issues", count: "2" },
    badges: { "#53": ["🦊 den 🔑"] },
    later: ["#90", "#74"],
    laterNested: ["#91"],
    laterSwipe: { "#54": "later", "#74": "review" },
    payloads: { daemon, personas: badgeTeam, work: workLater },
  },
  {
    // 「外から」の #301 と #302 を、「要検討（2）」の下の見出し「外から（2）」の下にまとめ、バッジ「外から」と立てた人と時間を出して薄くする。
    // 行をずらすと「受け入れ」だけが出る（-swipe-accept で撮る）。押すと accept_issue を呼び、Ready へ移る（externalOperate）
    name: "external-issues-tab",
    scope: "den",
    tab: "issues",
    work: externalRows,
    nested: ["#96", "#91"],
    count: "10",
    merge: { mode: "issues", count: "2" },
    badges: { "#53": ["🦊 den 🔑"] },
    later: ["#90", "#74"],
    laterNested: ["#91"],
    external: { "#301": "someone", "#302": "visitor-42" },
    acceptSwipe: { "#301": "accept" },
    laterSwipe: { "#74": "review" },
    acceptOp: "#301",
    payloads: { daemon, personas: badgeTeam, work: workExternal },
  },
  {
    name: "external-issues-tab-dark",
    scope: "den",
    colorScheme: "dark",
    tab: "issues",
    work: externalRows,
    nested: ["#96", "#91"],
    count: "10",
    merge: { mode: "issues", count: "2" },
    badges: { "#53": ["🦊 den 🔑"] },
    later: ["#90", "#74"],
    laterNested: ["#91"],
    external: { "#301": "someone", "#302": "visitor-42" },
    acceptSwipe: { "#301": "accept" },
    payloads: { daemon, personas: badgeTeam, work: workExternal },
  },
  {
    // 見出しの初めの形。「要検討（2）」は開き、「外から（2）」と「イシューなし PR（2）」はたたむ。
    // 見出しを押して全部開いた形（-open。一番下まで送った形は -open-bottom）も撮り、読み直しても形が残るかを確かめる（shots.mjs の foldChecks）
    name: "folds-issues-tab",
    scope: "den",
    tab: "issues",
    folds: "default",
    work: foldedRows,
    nested: ["#96", "#91"],
    count: "10",
    merge: { mode: "issues", count: "2" },
    badges: { "#53": ["🦊 den 🔑"] },
    later: ["#90", "#74"],
    laterNested: ["#91"],
    foldRows: externalRows,
    payloads: { daemon, personas: badgeTeam, work: workExternal },
  },
  {
    name: "folds-issues-tab-dark",
    scope: "den",
    colorScheme: "dark",
    tab: "issues",
    folds: "default",
    work: foldedRows,
    nested: ["#96", "#91"],
    count: "10",
    merge: { mode: "issues", count: "2" },
    badges: { "#53": ["🦊 den 🔑"] },
    later: ["#90", "#74"],
    laterNested: ["#91"],
    foldRows: externalRows,
    payloads: { daemon, personas: badgeTeam, work: workExternal },
  },
  {
    // 担当（デザイン）のコンソール。メインの持つ issue のバッジは「🦊 den 🔑」。この人格は「すべて」なので、バッジの対象に入れない
    name: "merge-issues-tab-worker",
    scope: "den--デザイン",
    tab: "issues",
    work: workRows,
    nested: ["#91", "#96"],
    count: "8",
    merge: { mode: "all" },
    badges: { "#53": ["🦊 den 🔑"], "#90": ["🦊 den 🔑"] },
    payloads: { daemon, personas: badgeTeamAll, work },
  },
  // 作業中とマージ権を、人格ごとに 1 つのバッジで見せる。マージ権のある人格を先に、作業中だけの人格を宣言した順に並べる
  {
    // メインのコンソール。#53 はメインが両方（🚩🔑）、#90 はマージ権だけ、#74 はデザインのマージ権の後にレビュー・メインの作業中、#54 は調査担当の作業中だけ
    name: "people-issues-tab",
    scope: "den",
    tab: "issues",
    work: workRows,
    nested: ["#91", "#96"],
    count: "8",
    merge: { mode: "issues", count: "2" },
    badges: { "#53": ["🦊 den 🚩🔑"], "#90": ["🦊 den 🔑"], "#74": ["🦊 / デザイン 🔑", "🦊 / レビュー 🚩", "🦊 den 🚩"], "#54": ["🦊 / 調査担当 🚩"] },
    payloads: { daemon, personas: badgeTeam, work: workWorking },
  },
  {
    name: "people-issues-tab-dark",
    scope: "den",
    colorScheme: "dark",
    tab: "issues",
    work: workRows,
    nested: ["#91", "#96"],
    count: "8",
    merge: { mode: "issues", count: "2" },
    badges: { "#53": ["🦊 den 🚩🔑"], "#90": ["🦊 den 🔑"], "#74": ["🦊 / デザイン 🔑", "🦊 / レビュー 🚩", "🦊 den 🚩"], "#54": ["🦊 / 調査担当 🚩"] },
    payloads: { daemon, personas: badgeTeam, work: workWorking },
  },
  {
    // 担当（デザイン）のコンソール。デザインは「すべて」なので、作業中を宣言していなくてもバッジを出さない。メインのバッジはほかの人格と同じ形
    name: "people-issues-tab-worker",
    scope: "den--デザイン",
    tab: "issues",
    work: workRows,
    nested: ["#91", "#96"],
    count: "8",
    merge: { mode: "all" },
    badges: { "#53": ["🦊 den 🚩🔑"], "#90": ["🦊 den 🔑"], "#74": ["🦊 / レビュー 🚩", "🦊 den 🚩"], "#54": ["🦊 / 調査担当 🚩"] },
    payloads: { daemon, personas: badgeTeamAll, work: workWorking },
  },
  // 同僚が立てた issue に、作者のプロフィール画像と名前を、人格のバッジの後、時間の前に出す（authors。image は画像を見せるか）
  {
    name: "authors-issues-tab",
    scope: "den",
    tab: "issues",
    work: authorRows,
    nested: ["#91", "#96"],
    count: "9",
    merge: { mode: "issues", count: "2" },
    badges: { "#53": ["🦊 den 🔑"], "#90": ["🦊 den 🔑"], "#74": ["🦊 / デザイン 🔑"] },
    authors: { "#74": { login: "alice", image: true }, "#54": { login: "bob", image: false }, "#99": { login: LONG_LOGIN, image: false } },
    avatars,
    payloads: { daemon, personas: badgeTeam, work: workAuthors },
  },
  {
    name: "authors-issues-tab-dark",
    scope: "den",
    colorScheme: "dark",
    tab: "issues",
    work: authorRows,
    nested: ["#91", "#96"],
    count: "9",
    merge: { mode: "issues", count: "2" },
    badges: { "#53": ["🦊 den 🔑"], "#90": ["🦊 den 🔑"], "#74": ["🦊 / デザイン 🔑"] },
    authors: { "#74": { login: "alice", image: true }, "#54": { login: "bob", image: false }, "#99": { login: LONG_LOGIN, image: false } },
    avatars,
    payloads: { daemon, personas: badgeTeam, work: workAuthors },
  },
  // 立てた人格のバッジ。人格のバッジの後、時間の前に、人格のバッジと同じピル（--line の枠、--muted の字）で出す（creators。番号 → 名前）
  ...[undefined, "dark"].map((colorScheme) => ({
    name: `creators-issues-tab${colorScheme ? "-dark" : ""}`,
    scope: "den",
    ...(colorScheme ? { colorScheme } : {}),
    tab: "issues",
    work: creatorRows,
    nested: ["#96", "#91"],
    count: "11",
    merge: { mode: "issues", count: "2" },
    badges: { "#53": ["🦊 den 🔑"], "#54": ["🦊 / 調査担当 🚩"] },
    later: ["#90", "#74"],
    laterNested: ["#91"],
    creators: creatorNames,
    creatorCut: ["#74"],
    payloads: { daemon, personas: [...badgeTeam, ...dotfilesTeam], work: workCreators },
  })),
];

// 幅の広い画面で列を並べる（shots.mjs の wideChecks）。ログは詳細のタイムラインの記録、イシューは閉じた PR のある一覧。
// 幅 1100px は 2 列（ログ、イシュー）、1600px は 3 列（ログ、詳細、イシュー）。詳細の列は、何も押していなければ一番新しい記録（newest）を一番下に見せ、row の行を押すとその記録を真ん中にする
// issue の本文（get_issue の body_html。GitHub が描いた HTML で、形は GitHub の Markdown の API が返すもの）。#90 は段落・リスト・行内のコード、
// #53 は見出し・チェックボックス・コード・引用・表。#54 は GitHub で引けない（本文のフィールドは、その旨だけ）。#74 は本文がない
const issueLink = (n) => `<a class="issue-link js-issue-link" data-error-text="Failed to load title" data-id="62153317${n}" data-permission-text="Title is private" data-url="https://github.com/example/den/issues/${n}" data-hovercard-type="issue" data-hovercard-url="/example/den/issues/${n}/hovercard" href="https://github.com/example/den/issues/${n}">#${n}</a>`;
export const issueBodies = {
  90: [
    '<p dir="auto">最近の出来事の行で、↗ だけでなく行全体を押せるようにする。important のタグの付いた出来事は、行の頭に印を出して見分けやすくする。</p>',
    '<ul dir="auto">',
    '<li>行全体を <code class="notranslate">&lt;a&gt;</code> にし、↗ は飾りにする。</li>',
    '<li>important のタグは <strong>--accent</strong> の色で、ほかのタグより前に置く。</li>',
    "<li>押したときの色を、ほかの行と同じにする。</li>",
    "</ul>",
    `<p dir="auto">確かめ方: <code class="notranslate">node test/panel/shots.mjs --recent</code> で見本と見比べる。${issueLink(53)} の一覧と同じ形にそろえる。</p>`,
  ].join("\n"),
  53: [
    '<p dir="auto">管理盤に、表示している人格のリポジトリの open な issue と PR を出す。den が <a href="https://github.com">GitHub</a> に問い合わせた結果を読む。</p>',
    // GitHub の画面の形の見出し（リンクのアイコン a.anchor 付き）。コンソールはアイコンを外す
    '<div class="markdown-heading" dir="auto"><h2 tabindex="-1" class="heading-element" dir="auto">やること</h2><a id="user-content-やること" class="anchor" aria-label="Permalink: やること" href="#やること"><svg class="octicon octicon-link" viewBox="0 0 16 16" version="1.1" width="16" height="16" aria-hidden="true"><path d="m7.775 3.275 1.25-1.25a3.5 3.5 0 1 1 4.95 4.95l-2.5 2.5a3.5 3.5 0 0 1-4.95 0 .751.751 0 0 1 .018-1.042.751.751 0 0 1 1.042-.018 1.998 1.998 0 0 0 2.83 0l2.5-2.5a2.002 2.002 0 0 0-2.83-2.83l-1.25 1.25a.751.751 0 0 1-1.042-.018.751.751 0 0 1-.018-1.042Z"></path></svg></a></div>',
    '<ul class="contains-task-list">',
    '<li class="task-list-item"><input type="checkbox" id="" disabled="" class="task-list-item-checkbox" aria-label="Completed task" checked=""> den が 5 分ごとに issue と PR を問い合わせる</li>',
    '<li class="task-list-item"><input type="checkbox" id="" disabled="" class="task-list-item-checkbox" aria-label="Incomplete task"> 盤のタブに一覧を出す',
    '<ul dir="auto">',
    "<li>PR は、それが閉じる issue の下に字下げして並べる</li>",
    "</ul>",
    "</li>",
    "</ul>",
    // GitHub の画面の形のコード（コピーのボタン付き。ボタンの中の済みのアイコンは .d-none で隠してある）。コンソールはボタンを外す
    '<div class="highlight highlight-source-shell notranslate position-relative overflow-auto" dir="auto" data-snippet-clipboard-copy-content="gh issue list --state open --json number,title"><pre>gh issue list <span class="pl-k">--state</span> open <span class="pl-k">--json</span> number,title</pre><div class="zeroclipboard-container position-absolute right-0 top-0">',
    '    <clipboard-copy aria-label="Copy" class="ClipboardButton btn js-clipboard-copy m-2 p-0" data-copy-feedback="Copied!" data-tooltip-direction="w" value="gh issue list --state open --json number,title" tabindex="0" role="button">',
    '      <svg aria-hidden="true" height="16" viewBox="0 0 16 16" version="1.1" width="16" class="octicon octicon-copy js-clipboard-copy-icon"><path d="M0 6.75C0 5.784.784 5 1.75 5h1.5a.75.75 0 0 1 0 1.5h-1.5a.25.25 0 0 0-.25.25v7.5c0 .138.112.25.25.25h7.5a.25.25 0 0 0 .25-.25v-1.5a.75.75 0 0 1 1.5 0v1.5A1.75 1.75 0 0 1 9.25 16h-7.5A1.75 1.75 0 0 1 0 14.25Z"></path></svg>',
    '      <svg aria-hidden="true" height="16" viewBox="0 0 16 16" version="1.1" width="16" class="octicon octicon-check js-clipboard-check-icon color-fg-success d-none"><path d="M13.78 4.22a.75.75 0 0 1 0 1.06l-7.25 7.25a.75.75 0 0 1-1.06 0L2.22 9.28a.751.751 0 0 1 .018-1.042.751.751 0 0 1 1.042-.018L6 10.94l6.72-6.72a.75.75 0 0 1 1.06 0Z"></path></svg>',
    "    </clipboard-copy>",
    "  </div></div>",
    "<blockquote>",
    '<p dir="auto">閉じた PR は、直近の 10 件だけを出す。</p>',
    "</blockquote>",
    '<markdown-accessiblity-table><table role="table">',
    "<thead>",
    "<tr>",
    "<th>まとまり</th>",
    "<th>並び</th>",
    "</tr>",
    "</thead>",
    "<tbody>",
    "<tr>",
    "<td>作業中</td>",
    "<td>並びの順</td>",
    "</tr>",
    "<tr>",
    "<td>イシュー</td>",
    "<td>更新の新しい順</td>",
    "</tr>",
    "</tbody>",
    "</table></markdown-accessiblity-table>",
  ].join("\n"),
  54: false,
  74: "",
};
// 画像のある本文（shots.mjs の imageShots）。#90 は読める画像（非公開のリポジトリの幅の広い添付、幅と高さの付いた <img> の添付、
// 外の置き場の画像を GitHub の中継 camo で読むもの、リンクの中のバッジ）。#53 は読み込めない画像と動画（消えた添付、camo が読めない外の画像、
// リンクの中の消えたバッジ、消えた添付の動画）。#74 は見出しへのリンク・絵文字・相対のリンク・図の埋め込み・非公開のリポジトリの添付の動画。
// GitHub は画像を、画像を開くリンクで包む（camo は中継の URL へのリンク）。
// 画像の内容は shots.mjs の routeAttachments が返す
const attached = (src, img, rel = "noopener noreferrer") => `<a target="_blank" rel="${rel}" href="${src}">${img}</a>`;
const PRIVATE = "https://private-user-images.githubusercontent.com/1234567/501234567-0a1b2c3d-wide.png?jwt=eyJhbGciOiJIUzI1NiJ9.eyJleHAiOjE3OTUyMTAwMDB9.c2lnbmF0dXJl";
const SMALL = "https://github.com/user-attachments/assets/4e5f6a7b-small";
const LOST = "https://github.com/user-attachments/assets/deadbeef-gone";
const LOST_VIDEO = "https://github.com/user-attachments/assets/deadbeef-video";
/** 非公開のリポジトリの添付の動画。routeAttachments が撮影の動画を返す。 */
const PRIVATE_VIDEO = "https://private-user-images.githubusercontent.com/1234567/501234568-0a1b2c3d-clip.webm?jwt=eyJhbGciOiJIUzI1NiJ9.eyJleHAiOjE3OTUyMTAwMDB9.c2lnbmF0dXJl";
/** camo の URL（中継の署名と、元の URL の 16 進）。元の URL の名前が sample.png なら routeAttachments が画像を返す。 */
const camo = (url) => `https://camo.githubusercontent.com/5d0e3f1c9a7b2d4e6f8091a2b3c4d5e6f7081920a1b2c3d4e5f60718293a4b5c/${Buffer.from(url).toString("hex")}`;
const camoImage = (url, alt) => attached(camo(url), `<img src="${camo(url)}" alt="${alt}" data-canonical-src="${url}" style="max-width: 100%;">`, "noopener noreferrer nofollow");
export const imageBodies = {
  90: [
    '<p dir="auto">見本の画面です。押しても開きません。</p>',
    `<p dir="auto">${attached(PRIVATE, `<img src="${PRIVATE}" alt="右上のボタン（SupOpen1〜3）" style="max-width: 100%;">`)}</p>`,
    `<p dir="auto">${attached(SMALL, `<img width="320" height="200" alt="ダイアログ（SupOpen4〜7）" src="${SMALL}" style="max-width: 100%; height: auto; max-height: 200px;; aspect-ratio: 320 / 200; background-color: var(--bgColor-muted); border-radius: 6px" class="js-gh-image-fallback">`)}</p>`,
    `<p dir="auto">${camoImage("https://example.com/sample.png", "外の置き場の画像")}</p>`,
    '<p dir="auto">CI: <a href="https://github.com/example/den/actions"><img src="https://github.com/example/den/actions/workflows/ci.yml/badge.svg" alt="build" style="max-width: 100%;"></a></p>',
  ].join("\n"),
  53: [
    '<p dir="auto">読み込めない画像は、「画像: 説明」の字に戻します。</p>',
    `<p dir="auto">${attached(LOST, `<img src="${LOST}" alt="消えた見本" style="max-width: 100%;">`)}</p>`,
    `<p dir="auto">${camoImage("https://example.com/gone.png", "外の置き場の画像")}</p>`,
    '<p dir="auto">CI: <a href="https://github.com/example/den/actions"><img src="https://github.com/example/den/actions/workflows/gone.yml/badge.svg" alt="build" style="max-width: 100%;"></a></p>',
    // GitHub の添付の動画の形（名前の付いた details の中の video）
    '<details open="" class="details-reset border rounded-2">',
    '  <summary class="px-3 py-2">',
    '    <svg aria-hidden="true" height="16" viewBox="0 0 16 16" version="1.1" width="16" data-view-component="true" class="octicon octicon-device-camera-video"><path d="M16 3.75v8.5a.75.75 0 0 1-1.136.643L11 10.575v.675A1.75 1.75 0 0 1 9.25 13h-7.5A1.75 1.75 0 0 1 0 11.25v-6.5C0 3.784.784 3 1.75 3h7.5c.966 0 1.75.784 1.75 1.75v.675l3.864-2.318A.75.75 0 0 1 16 3.75Z"></path></svg>',
    '    <span aria-label="Video description demo.mp4" class="m-1">demo.mp4</span>',
    '    <span class="dropdown-caret"></span>',
    "  </summary>",
    `  <video src="${LOST_VIDEO}" data-canonical-src="${LOST_VIDEO}" controls="controls" muted="muted" class="d-block rounded-bottom-2 border-top width-fit" style="max-height:640px; min-height: 200px">`,
    "  </video>",
    "</details>",
  ].join("\n"),
  // 期限のない画像（絵文字と camo）だけの本文（shots.mjs の videoExpiryChecks）。4 分を過ぎても読み直さず、画像が読めなければすぐ字に戻す
  54: [
    '<p dir="auto">期限のない画像だけの本文です <img class="emoji" title=":shipit:" alt=":shipit:" src="https://github.githubassets.com/images/icons/emoji/shipit.png" height="20" width="20" align="absmiddle"></p>',
    `<p dir="auto">${camoImage("https://example.com/sample.png", "外の置き場の画像")}</p>`,
  ].join("\n"),
  // 見出しへのリンク・絵文字・相対のリンク・図の埋め込み・非公開のリポジトリの添付の動画のある本文（shots.mjs の richChecks・videoExpiryChecks）。
  // コンソールは見出しへのリンク（#やること）で下の見出しを見せ、相対のリンクを issue の URL を起点に解き、図の埋め込みを元のコードだけにする
  74: [
    '<p dir="auto">先に <a href="#やること">やること</a> を読んでください <img class="emoji" title=":shipit:" alt=":shipit:" src="https://github.githubassets.com/images/icons/emoji/shipit.png" height="20" width="20" align="absmiddle"> <g-emoji class="g-emoji" alias="rocket">🚀</g-emoji></p>',
    '<p dir="auto">決まりは <a href="docs/spec/README.md">docs/spec/README.md</a>、前の話は <a href="/example/den/issues/53">管理盤の issue と PR</a> にあります。</p>',
    '<div class="markdown-heading" dir="auto"><h2 tabindex="-1" class="heading-element" dir="auto">流れ</h2><a id="user-content-流れ" class="anchor" aria-label="Permalink: 流れ" href="#流れ"><svg class="octicon octicon-link" viewBox="0 0 16 16" version="1.1" width="16" height="16" aria-hidden="true"><path d="M0 0h16v16H0z"></path></svg></a></div>',
    // GitHub の画面の形の mermaid の図（スクリプトで描く。回るアイコンと、その空き）
    '<section class="js-render-needs-enrichment render-needs-enrichment position-relative" data-identity="0c1d2e3f" data-host="https://viewscreen.githubusercontent.com" data-src="https://viewscreen.githubusercontent.com/markdown/mermaid?docs_host=https%3A%2F%2Fdocs.github.com" data-type="mermaid" aria-label="mermaid rendered output container">',
    '  <div class="js-render-enrichment-target" data-json="{&quot;data&quot;:&quot;graph LR\\n  repos.json --&gt; 表示名\\n&quot;}" data-plain="graph LR\n  repos.json --> 表示名\n" dir="auto">',
    '    <div class="render-plaintext-hidden" dir="auto">',
    '      <pre lang="mermaid" aria-label="Raw mermaid code">graph LR\n  repos.json --&gt; 表示名\n</pre>',
    "    </div>",
    "  </div>",
    '  <span class="js-render-enrichment-loader d-flex flex-justify-center flex-items-center width-full" style="min-height:100px" role="presentation">',
    '    <svg style="box-sizing: content-box; color: var(--color-icon-primary);" width="16" height="16" viewBox="0 0 16 16" fill="none" class="octospinner mx-auto anim-rotate"><circle cx="8" cy="8" r="7" stroke="currentColor" stroke-opacity="0.25" stroke-width="2" vector-effect="non-scaling-stroke" fill="none"></circle></svg>',
    "  </span>",
    "</section>",
    '<p dir="auto">表示名を変えたときの画面です。</p>',
    '<details open="" class="details-reset border rounded-2">',
    '  <summary class="px-3 py-2">',
    '    <span aria-label="Video description rename.webm" class="m-1">rename.webm</span>',
    '    <span class="dropdown-caret"></span>',
    "  </summary>",
    `  <video src="${PRIVATE_VIDEO}" data-canonical-src="${PRIVATE_VIDEO}" controls="controls" muted="muted" class="d-block rounded-bottom-2 border-top width-fit" style="max-height:640px; min-height: 200px">`,
    "  </video>",
    "</details>",
    '<p dir="auto">名前は repos.json に書きます。ディレクトリの名前とは別に付けられます。</p>',
    '<p dir="auto">付けなければ、リポジトリの名前をそのまま使います。</p>',
    '<p dir="auto">同じ名前が 2 つあるときは、後から足したほうに番号を付けます。</p>',
    '<p dir="auto">名前を変えても、ログとイシューの持ち主は変わりません。盤の帯と、ドロワーの行の名前だけが替わります。</p>',
    '<p dir="auto">名前に使えない字はありません。長い名前は、帯の幅に合わせて末尾を省きます。</p>',
    '<div class="markdown-heading" dir="auto"><h2 tabindex="-1" class="heading-element" dir="auto">やること</h2><a id="user-content-やること" class="anchor" aria-label="Permalink: やること" href="#やること"><svg class="octicon octicon-link" viewBox="0 0 16 16" version="1.1" width="16" height="16" aria-hidden="true"><path d="M0 0h16v16H0z"></path></svg></a></div>',
    '<ul dir="auto">',
    "<li>表示名の付け方を決める</li>",
    "<li>盤の帯に表示名を出す</li>",
    "</ul>",
  ].join("\n"),
};
const widePayloads = { daemon, personas: [persona("den", { caffeinate: true, events: zoomEvents }), ...team.slice(1), ...others], messages: zoomMessages, work: workClosed, closedHold: true, bodies: issueBodies };
export const wideScenes = [
  // first: 何も選んでいないときにイシューの詳細に出す issue（「イシュー」の先頭）。pick: 押して差し替える issue
  { name: "wide", scope: "den", wide: { row: 108, newest: 114, count: "8", first: 90, pick: 53 }, payloads: widePayloads },
  { name: "wide-dark", scope: "den", colorScheme: "dark", wide: { row: 108, newest: 114, count: "8", first: 90, pick: 53 }, payloads: widePayloads },
];
// 4 列（1920×1080。ドロワーを並べる）で絞り込みのメニューを開いた形（shots.mjs の feedWideShot。#753）。ログはタグの付いた記録（tool も含む）
export const feedWideScenes = [undefined, "dark"].map((colorScheme) => ({
  name: `feed-pulldown-wide${colorScheme ? "-dark" : ""}`,
  scope: "den",
  colorScheme,
  feed: allTexts,
  tool: toolTexts,
  payloads: { ...widePayloads, personas: [persona("den", { caffeinate: true, events: taggedFeed }), ...team.slice(1), ...others], messages: [] },
}));
// 3 列のイシューの列の作業中（shots.mjs の workingWide）。固定の枠、ほかの人格のまとまり、ずらしたボタン（「マージ権」「進める」）、折りたたんだ形
export const workingScenes = [undefined, "dark"].map((colorScheme) => ({
  name: `wide-working${colorScheme ? "-dark" : ""}`,
  scope: "den",
  colorScheme,
  mine: queuedMine,
  // #54 はこの人格の作業中で誰も持たない（「マージ権」）、#74 は調査担当の作業中で調査担当が持つ（「外す」）
  swipe: { "#54": "add", "#74": "remove" },
  advanceSwipe: { "#90": "advance" },
  payloads: { daemon, personas: queuedTeam, work: workQueued },
}));

// PR のレビューの指摘（shots.mjs の findingsShots）。形は src/findings.ts の FindingRound と同じ。
// #53 の指摘は、PR #96 の 2 回（1 回目 2 件、2 回目 5 種類の状態の 6 件）と、前の PR #80 の 1 回（#96 には出さない）。#90 には指摘がない（PR #91 は「まだ指摘はありません」）
const finding = (issue, label, round, at, state, summary, extra = {}) => ({
  label, ref: `#${issue}-${label}`, round, source: "skill", source_name: null, summary, scene: null, state, reason: null, split_to: null, at, updated_at: at, ...extra,
});
const R1 = NOW - 50 * MIN, R2 = NOW - 25 * MIN, R0 = NOW - 3 * 24 * 60 * MIN;
const findings53 = [
  { round: 1, pr: 80, at: R0, findings: [finding(53, "a", 1, R0, "fixed", "前の PR の指摘（#96 には出さない）")] },
  {
    round: 2, pr: 96, at: R1, findings: [
      finding(53, "b", 2, R1, "fixed", "ON/OFF の直後にスイッチが一瞬跳ね戻る", { scene: "set_canon_sync の後、読み直すまで古い canon で描く" }),
      finding(53, "c", 2, R1, "fixed", "GitHub でないつなぎ先を再開すると、つなぎ直そうとする"),
    ],
  },
  {
    round: 3, pr: 96, at: R2, findings: [
      finding(53, "d", 3, R2, "accepted", "同期先の確かめが GitHub でない URL を通す", { scene: "https://gitlab.com/me/cfg が owner/repo の形になって connect に渡る" }),
      finding(53, "e", 3, R2, "fixed", "開き直したとき、古い ON/OFF のまま動く", { scene: "読み直す前に押すと connect を選んで conflict になる" }),
      finding(53, "f", 3, R2, "fixed", "打った同期先が、断られると正規化した値に替わる", { source: "persona", source_name: "🦊 den/デザイン" }),
      finding(53, "g", 3, R2, "declined", "normRepo を common.js に移す", { reason: "小さな整理。今回の範囲で十分" }),
      finding(53, "h", 3, R2, "split", "「保存場所」と「リポジトリ」の開け閉めを 1 つの状態にまとめる", { split_to: "#540" }),
      finding(53, "i", 3, R2, "open", "送り直しの時刻が 30 秒先でも「次の見回り」と出る", { scene: "retry_at が 25 秒先のとき", source: "user", source_name: "example-user" }),
    ],
  },
];
// #54 を閉じる PR #92 は、指摘のなかった回（1 回目）だけ（#739）
const workZero = { ...work, pulls: [...work.pulls, pull(92, "危険なコマンドを盤に残す", 15, "fix/54", [["example/den", 54]])] };
const findings54 = [{ round: 1, pr: 92, at: R2, findings: [] }];
// 閉じる issue のない PR #98 の指摘は、issue = PR の番号（98）で記録してある（#793）。#97 は別のリポジトリの issue だけを閉じ、指摘はない
const findings98 = [
  { round: 1, pr: 98, at: R1, findings: [finding(98, "a", 1, R1, "fixed", "「レポジトリ」の表記が残っている"), finding(98, "b", 1, R1, "open", "同じ誤字が docs/spec/README.md にもある")] },
];
export const findingsScenes = [undefined, "dark"].map((colorScheme) => ({
  name: `findings${colorScheme ? "-dark" : ""}`,
  scope: "den",
  colorScheme,
  // pick: 指摘のある PR（rounds は見出しの並び、refs は 1 件ずつの参照の並び、states はその状態）。none: 回のない PR。zero: 指摘のなかった回だけの PR
  findings: {
    pick: 96, count: 8, issue: 53, branch: "fix/53",
    rounds: ["3 回目· 6 件", "2 回目· 2 件"],
    refs: ["#53-d", "#53-e", "#53-f", "#53-g", "#53-h", "#53-i", "#53-b", "#53-c"],
    states: ["accepted", "fixed", "fixed", "declined", "split", "open", "fixed", "fixed"],
    none: 91, noneIssue: 90,
    zero: 92, zeroIssue: 54,
    // 閉じる issue のない PR（#793）。PR の番号を issue として読む
    bare: { pr: 98, count: 2, branch: "fix-typo", rounds: ["1 回目· 2 件"], refs: ["#98-a", "#98-b"] },
  },
  payloads: { daemon: { ...daemon, findings_rev: { den: 3 } }, personas: [...team, ...others], work: workZero, findings: { 53: findings53, 54: findings54, 90: [], 98: findings98 } },
}));

// PR のマージ先（#734。shots.mjs の baseShot）。マージ先がデフォルトブランチ以外の PR（non_default_base）は、#53 を閉じる #96（release-2.0）と、
// イシューなし PR の #97（next）と #98（長いブランチ名。行の幅で「…」に詰める）と、閉じた PR の #89（release-2.0）。ほかの PR（#91・#87・#86）にはバッジを出さない。
// 見本はキャンバスの「PR のマージ先」の Bs1・Bs3・Bs4
const LONG_BASE = "release/2026-q4-hotfix-for-delivery-calendar-and-holiday-table-in-every-region";
const BASES = { 96: "release-2.0", 97: "next", 98: LONG_BASE, 89: "release-2.0" };
// #98 は updated_at もなくし、2 行目に時間のない行でもバッジの位置を確かめる
const withBase = (pr) => (BASES[pr.number] ? { ...pr, non_default_base: BASES[pr.number], ...(pr.number === 98 ? { updated_at: null } : {}) } : pr);
export const baseScenes = [undefined, "dark"].map((colorScheme) => ({
  name: `base${colorScheme ? "-dark" : ""}`,
  scope: "den",
  colorScheme,
  bases: BASES,
  payloads: {
    daemon: { ...daemon, findings_rev: { den: 3 } }, personas: [...team, ...others],
    work: { ...workClosed, closed_more: false, pulls: workClosed.pulls.map(withBase), closed_pulls: workClosed.closed_pulls.map(withBase) },
    findings: { 53: findings53, 90: [] },
  },
}));

// 人格から利用者への質問（#607。shots.mjs の questionsShot）。形は src/questions.ts の Question と同じ。表示中の人格は den。
// #q12 は答えを待つ質問（選択肢 3 つ）。#q11 は den の答え済みの質問で、聞いた時刻が流れの範囲より前なので出さない。#q13 は調査担当の質問で、den の流れには出さない
const question = (num, persona, ago, text, choices, extra = {}) => ({
  id: `#q${num}`, persona, text, choices, recommend: null, state: "waiting", answer: null, reason: null,
  created_at: NOW - ago * MIN, asked_at: NOW - ago * MIN, updated_at: NOW - ago * MIN, answered_at: null, ...extra,
});
const Q12_CHOICES = [
  "今の茶色のままにする。ライトとダークで同じ色になり、見分けやすさは今と変わらない",
  "ダークだけ少し明るい茶色にする。暗い背景でも文字が読みやすくなるが、色の数が 1 つ増える",
  "灰色にする。帯が目立たなくなり、ログの中身に目が行きやすくなる",
];
export const questionsScenes = [undefined, "dark"].map((colorScheme) => ({
  name: `questions${colorScheme ? "-dark" : ""}`,
  scope: "den",
  colorScheme,
  // カードの並び（ログの流れの項目の順。段は除く）。カードは聞いた時刻（12 分前）の位置で、前の記録の段の中に置く
  // 会話は m<メッセージの記録の seq>
  order: ["e2", "m10", "e3", "q12", "e4", "m20"],
  payloads: {
    daemon: { ...daemon, questions_rev: { den: 1 } },
    // den の記録は seq 1 からあるが、コンソールには 2 から（流れの範囲は 50 分前から）
    personas: streamPersonas([[2, 50, "新しいセッションを始めた", ["den"]], [3, 14, "PR #603 をレビュー", ["github"], `${GH}/pull/603`], [4, 8, "issue #605 を作成", ["github"], `${GH}/issues/605`]])
      .map((p) => (p.id === "den" ? { ...p, events_range: { oldest: 1, newest: 4 } } : p)),
    messages: [[1, 20, "received", ...RESEARCH, "見本をキャンバスに置きました。"], [2, 2, "received", ...RESEARCH, "#604 の詳細を直しました。"]].map(message),
    questions: [
      question(11, "den", 24 * 60, "前の質問", ["はい", "いいえ"], { state: "answered", answer: { choice: "はい", text: null }, answered_at: NOW - 23 * 60 * MIN }),
      question(12, "den", 12, "盤の帯の色を、ダークモードでも今の茶色のままにしますか。", Q12_CHOICES),
      question(13, "den--調査担当", 6, "調査担当の質問", []),
    ],
  },
}));

// 返事待ちの人格を一覧で押したら、答えを待つ一番新しい質問のカードへ移る（#821。shots.mjs の awaitingJumpShot）。表示中の人格は den（返事待ちでない）。
// 調査担当（den と同じリポジトリ。質問は読んである）と lunch（別のリポジトリ。質問は移る直前に届き、移ってから読み終える）が返事待ち。どちらも長い流れの途中に、
// 答えを待つ質問が 2 つ（新しいほうへ移る）と、それより新しい答え済みの質問がある。jumps は押す人格と、移る先のカードの質問の id
const jumpFeed = longFeed.map((e) => ({ ...e, seq: e.seq + 100 }));
const jumpQuestions = (persona, base) => [
  question(base, persona, 2500, "前に聞いた、答えを待つ質問", ["はい", "いいえ"]),
  question(base + 1, persona, 1500, "盤の帯の色を、ダークモードでも今の茶色のままにしますか。", Q12_CHOICES),
  question(base + 2, persona, 600, "答え済みの質問", ["はい", "いいえ"], { state: "answered", answer: { choice: "はい", text: null }, answered_at: NOW - 500 * MIN }),
];
export const awaitingJumpScenes = [undefined, "dark"].map((colorScheme) => ({
  name: `awaiting-jump${colorScheme ? "-dark" : ""}`,
  scope: "den",
  colorScheme,
  jumps: [{ id: "den--調査担当", q: "#q31" }, { id: "lunch", q: "#q41" }],
  payloads: {
    daemon: { ...daemon, questions_rev: { den: 1, lunch: 1 } },
    personas: awaitingTeam(["den--調査担当", "lunch"]).map((p) => (p.id === "den--調査担当" || p.id === "lunch" || p.id === "den" ? { ...p, events: jumpFeed } : p)),
    questions: [...jumpQuestions("den--調査担当", 30), ...jumpQuestions("lunch", 40)],
  },
}));

// 人格が勧める選択肢の付いた質問（#621。shots.mjs の recommendShot）。questionsScenes と同じ流れで、#q12 は 2 番目の選択肢を勧める。
// #q11 は答え済みで勧める選択肢を持つ（流れの範囲に入れて、答え済みのカードには「おすすめ」を出さないことを確かめる）。#q14 は勧める選択肢のない質問
export const recommendScenes = questionsScenes.map((scene) => ({
  ...scene,
  name: scene.name.replace(/^questions/, "questions-recommend"),
  order: ["e2", "q11", "m10", "e3", "q12", "e4", "m20", "q14"],
  payloads: {
    ...scene.payloads,
    questions: [
      question(11, "den", 30, "前の質問", ["はい", "いいえ"], { recommend: 1, state: "answered", answer: { choice: "いいえ", text: null }, answered_at: NOW - 25 * MIN }),
      question(12, "den", 12, "盤の帯の色を、ダークモードでも今の茶色のままにしますか。", Q12_CHOICES, { recommend: 2 }),
      question(13, "den--調査担当", 6, "調査担当の質問", []),
      question(14, "den", 1, "勧める選択肢のない質問", ["はい", "いいえ"]),
    ],
  },
}));

// 質問のほかの種類、承認と連絡のカード（#1069・#1070。shots.mjs の kindsShot）。questionsScenes と同じ流れに、答えを待つ承認 #q15 と連絡 #q16、
// 答え済みの承認 #q17（流れの範囲の中）と、人格が取り下げた連絡 #q18 を置く。質問のカード #q12 も残し、並べたときの見分けを撮る
export const kindsScenes = questionsScenes.map((scene) => ({
  ...scene,
  name: scene.name.replace(/^questions/, "questions-kinds"),
  order: ["e2", "q17", "m10", "e3", "q12", "e4", "q15", "m20", "q16", "q18"],
  payloads: {
    ...scene.payloads,
    questions: [
      question(12, "den", 12, "盤の帯の色を、ダークモードでも今の茶色のままにしますか。", Q12_CHOICES),
      question(15, "den", 4, "PR #612 をマージしてよいですか。レビューの指摘はすべて直しました。", ["承認"], { kind: "approval" }),
      question(16, "den", 1, "GitHub のトークンが切れたので、手を止めました。gh auth login でログインし直してください。", [], { kind: "notice" }),
      question(17, "den", 30, "ブランチ fix/598 を消してよいですか。", ["承認"], { kind: "approval", state: "answered", answer: { choice: "承認", text: null }, answered_at: NOW - 25 * MIN }),
      question(18, "den", 0.5, "CI が混んでいるので、テストの結果は 20 分ほど遅れます。", [], { kind: "notice", state: "withdrawn", reason: "CI が空いて結果が出た" }),
    ],
  },
}));

// インボックス（#1070。shots.mjs の inboxShot）。見本（デザインキャンバスの Ib1〜Ib4）と同じ並び。表示中の人格は den（ホームでは scope なし）。
// 🔌 api の連絡 #q35（2 分前）、🐧 polar の承認 #q34（4 分前）、🦊 den/バグ の質問 #q33（6 分前、1 番目を勧める）が答えを待つ。
// den の答え済みの質問 #q31 と取り下げた質問 #q32 は、インボックスに出さない。polar と den/バグ は返事待ち（ドロワーの行に「返事待ち」）。
// order はインボックスに並ぶカードの質問の id（新しい順）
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

// 詳細の Bash のコマンドの解説とコピー（#481。shots.mjs の explainShot）。見本（デザインキャンバスの Ex5・Ex6）と同じ記録。表示中の人格は den。
// 301・302 は Bash のコマンド（右上にコピー、下の段に「🛟 解説 ↗」）。303 はツールの入力（コマンドでない）で、どちらも出さない。
// サポートは一覧にいる（session_url はリンクの先）
const explainCommand = "cd ~/projects/den && gh api repos/example/den/commits/e55067d --jq '.files[] | \"\\(.filename) +\\(.additions)\"'; git status -sb | head -1";
const explainEvents = [
  zoomEv(300, 70, "den", "同じセッションを再開した", ["den"]),
  zoomEv(301, 60, "github", "コミットの中身を見た", ["github"], { tool: "Bash", command: explainCommand, failed: 0, branch: "fix/198", tool_use_id: "t301" }),
  zoomEv(302, 40, "github", "PR #200 をマージ", ["github", "important"], { url: `${GH}/pull/200`, tool: "Bash", command: "gh pr merge 200 -R example/den --merge", description: "PR をマージする", failed: 0, branch: "fix/198", tool_use_id: "t302" }),
  zoomEv(303, 30, "web", "「lit-html repeat directive keyed」を検索", ["web"], { tool: "WebSearch", input: "lit-html repeat directive keyed", branch: "fix/198", tool_use_id: "t303" }),
].sort((a, b) => b.seq - a.seq);
export const explainScenes = [undefined, "dark"].map((colorScheme) => ({
  name: `explain${colorScheme ? "-dark" : ""}`,
  scope: "den",
  colorScheme,
  // row: 押して詳細を開く記録。bash: コピーと解説を出す記録（command はそのコマンド）。other: どちらも出さない記録
  explain: { row: 302, bash: { 301: explainCommand, 302: "gh pr merge 200 -R example/den --merge" }, other: 303, url: "https://claude.ai/code/example" },
  payloads: { daemon, personas: [persona("den", { caffeinate: true, events: explainEvents }), ...team.slice(1), ...others, support] },
}));

// 1 つのコマンドからできた記録（#1064。shots.mjs の partsShot）。見本はキャンバスの「1 つのコマンドの複数の記録」の Mc4（ライト）・Mc5（ダーク）。
// 401〜403 は 1 つの Bash のコマンドから検出した 3 件で、詳細で 1 つの項目にまとめ、見出しの字とコマンドの対応する部分を青・緑・オレンジにする。
// 406〜410 は 5 件で、5 件目は青に戻る。part_from・part_to は、den が保存するコマンドのうち検出した単純なコマンドの範囲
const PARTS_COMMAND = 'cat ~/.docker/config.json; docker logout ghcr.io 2>/dev/null; docker pull -q ghcr.io/example/playwright-ja:latest && docker run --rm -v "$PWD:/work" ghcr.io/example/playwright-ja:latest npm test';
const PARTS_PIECES = ["docker logout ghcr.io", "docker pull -q ghcr.io/example/playwright-ja:latest", 'docker run --rm -v "$PWD:/work" ghcr.io/example/playwright-ja:latest npm test'];
const FIVE_COMMAND = "docker compose up -d; docker ps; docker logs app; docker stop app; docker rm app";
const FIVE_PIECES = FIVE_COMMAND.split("; ");
/** command の中の pieces の範囲を、前から順に引く。 */
const partsOf = (command, pieces) => {
  let at = 0;
  return pieces.map((piece) => {
    const from = command.indexOf(piece, at);
    at = from + piece.length;
    return { part_from: from, part_to: at };
  });
};
const partEvents = (first, ago, command, pieces, texts, id) => {
  const ranges = partsOf(command, pieces);
  return texts.map((text, i) => zoomEv(first + i, ago, "command", text, ["docker"], { tool: "Bash", command, failed: 0, branch: "fix/198", tool_use_id: id, rule: "docker", ...ranges[i] }));
};
const partsEvents = [
  zoomEv(400, 70, "den", "同じセッションを再開した", ["den"]),
  ...partEvents(401, 60, PARTS_COMMAND, PARTS_PIECES, ["docker logout を実行", "docker pull を実行", "docker run を実行"], "t401"),
  zoomEv(404, 40, "github", "PR #200 をマージ", ["github", "important"], { url: `${GH}/pull/200`, tool: "Bash", command: "gh pr merge 200 -R example/den --merge", description: "PR をマージする", failed: 0, branch: "fix/198", tool_use_id: "t404" }),
  zoomEv(405, 30, "web", "「lit-html repeat directive keyed」を検索", ["web"], { tool: "WebSearch", input: "lit-html repeat directive keyed", branch: "fix/198", tool_use_id: "t405" }),
  ...partEvents(406, 20, FIVE_COMMAND, FIVE_PIECES, ["docker compose を実行", "docker ps を実行", "docker logs を実行", "docker stop を実行", "docker rm を実行"], "t406"),
].sort((a, b) => b.seq - a.seq);
export const partsScenes = [undefined, "dark"].map((colorScheme) => ({
  name: `zoom-parts${colorScheme ? "-dark" : ""}`,
  scope: "den",
  colorScheme,
  // row: 押して詳細を開く記録。groups: まとめる記録の seq と、それぞれの部分の字と色（0 青、1 緑、2 オレンジ、3 紫）。alone: まとめない記録
  parts: {
    row: 404,
    groups: [
      { seqs: [401, 402, 403], pieces: PARTS_PIECES, colors: [0, 1, 2], command: PARTS_COMMAND },
      { seqs: [406, 407, 408, 409, 410], pieces: FIVE_PIECES, colors: [0, 1, 2, 3, 0], command: FIVE_COMMAND },
    ],
    alone: [400, 404, 405],
  },
  payloads: { daemon, personas: [persona("den", { caffeinate: true, events: partsEvents }), ...team.slice(1), ...others, support] },
}));

// サブエージェントの記録（#811。shots.mjs の subagentShot）。見本はキャンバスのサブエージェントの段の Sa1（人格のログ 360px）・Sa2（詳細 360px）。
// code-review のスキルを別のエージェントで動かしたもの（検索と結果）と、general-purpose のサブエージェント（push と結果）。
// returned: 結果の要約の記録。pending: 要約がまだない結果の記録（点を明滅させる）。row: 押して詳細を開く記録
const SA_REVIEW = { agent: "a1", agent_name: "code-review", agent_description: "/code-review medium 781" };
const SA_PUSH = { agent: "a2", agent_name: "general-purpose", agent_description: "main を push する" };
const SA_SUMMARY = "PR #781 に 5 件の指摘。重いのは、10 件を超える回で指摘の欄が空になること。ほかの 4 件は言い回しと撮影の場面の足りなさ。";
const subagentEvents = [
  zoomEv(400, 70, "den", "同じセッションを再開した", ["den"]),
  zoomEv(401, 52, "tool", "code-review を使った", ["tool"], { tool: "Skill", input: "medium 781", branch: "main", tool_use_id: "t401" }),
  zoomEv(402, 50, "web", "「lit-html until directive」を検索", ["web"], { tool: "WebSearch", input: "lit-html until directive", branch: "main", tool_use_id: "t402", ...SA_REVIEW }),
  zoomEv(403, 46, "tool", "サブエージェントが返した", ["claude"], { body: "PR #781 のレビューを終えました。指摘は 5 件です。", summary: SA_SUMMARY, ...SA_REVIEW }),
  zoomEv(404, 42, "github", "main に push", ["github"], { url: `${GH}/tree/main`, tool: "Bash", command: "git push origin main", description: "push する", failed: 0, branch: "main", tool_use_id: "t404", ...SA_PUSH }),
  zoomEv(405, 41, "tool", "サブエージェントが返した", ["claude"], { body: "main に push しました。", ...SA_PUSH }),
  zoomEv(406, 30, "den", "den を再起動した", ["den"]),
].sort((a, b) => b.seq - a.seq);
export const subagentScenes = [{
  name: "subagent",
  scope: "den",
  subagent: { rows: [402, 403, 404, 405], returned: 403, pending: 405, row: 403, summary: SA_SUMMARY },
  payloads: { daemon, personas: [persona("den", { caffeinate: true, events: subagentEvents }), ...team.slice(1), ...others, support] },
}];

// ガイド（docs/guide/）の画像の場面（#677・#689。shots-guide.mjs が PC の幅 1440px の明るい画面で撮る）。データは例の名前だけ。
// 表示する人格は 🛒 shop（メインと、調査担当・デザイン・レビューの担当）、ほかのリポジトリは 📝 blog と 🔌 api（絵文字は用途が読めるもの）。
// アプリの den と見分けるため、人格の例に den を使わない。
// issues: イシューの列に、作業中（#53・#54）・イシュー（Ready の #90）・要検討（#74）・外から（#301・#302）が並ぶ。#53 にはマージ権のバッジ。
// merge: 同じ一覧で、作業中の #54（マージ権なし）の行をずらしてマージ権のボタンを出し、行を囲む。
// support: 一覧の下の、サポートと連絡係。records: 会話と記録が時刻順に流れ、重要のマークが付いている。
const GUIDE = "shop";
const GUIDE_GH = `https://github.com/example/${GUIDE}`;
const guidePersona = (id, overrides = {}) => persona(id, { emoji: "🛒", ...overrides });
const guideWorker = (role, overrides = {}) => worker(GUIDE, role, { emoji: "🛒", ...overrides });
const guideBase = [
  guidePersona(GUIDE, { caffeinate: true }),
  guideWorker("調査担当", { caffeinate: true, last_active: NOW - 20 * MIN }),
  guideWorker("デザイン", { state: "offline", last_active: NOW - 200 * MIN }),
  guideWorker("レビュー", { state: "offline", last_active: NOW - 800 * MIN }),
];
const guideOthers = [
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
const guideTeamPlain = [{ ...guideBase[0], merge: { mode: "issues", issues: [53] } }, ...guideBase.slice(1), ...guideOthers];
// 会話と記録が、画面の上から下まで流れる
const GH_PR = "gh pr";
// 記録の画面の記録と会話。詳細の列で全文を読む長いもの（複数行のコマンド、長い会話）を混ぜる。
// 会話は記録（talk）と会話の行を同じ番号（seq と received_seq・sent_seq、msg_hash）で結ぶ。番号は時刻の順に振る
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
// 記録の issue と PR の番号を、イシューのタブ（guideWork）とつながる番号にする（下の行は書いたときの番号 #141〜#147 のまま）。
// 在庫のキャッシュの issue #145 → #57（閉じた）、その PR #146 → #97（マージした）、次に頼む #147 → #54（メインの作業中）。ほかの閉じたものは #49〜#52。
// ガイドの場面と書き出しの場面（mockScenes）で同じ番号にする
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
const recordEvents = recordRows.map((r, i) => {
  const seq = i + 1;
  if (!r.talk) return event([seq, r.ago, r.text, r.tags, r.url, r.extra]);
  const [peer, name] = r.peer;
  const text = r.talk === "received" ? `${name} からメッセージ` : `${name} にメッセージ`;
  return { seq, at: NOW - r.ago * MIN, kind: "talk", text, tags: ["talk"], direction: r.talk, peer, peer_name: name, msg_hash: `g${seq}`, body: r.body, branch: "fix/57" };
}).sort((a, b) => b.seq - a.seq);
const recordMessages = recordRows.flatMap((r, i) => {
  if (!r.talk) return [];
  const seq = i + 1;
  const [peer, name] = r.peer;
  return [{
    id: seq, msg_hash: `g${seq}`, sent_seq: r.talk === "sent" ? seq : null, received_seq: r.talk === "received" ? seq : null,
    from_persona: r.talk === "sent" ? GUIDE : peer, to_persona: r.talk === "sent" ? peer : GUIDE,
    at: NOW - r.ago * MIN, status: "delivered", digest: r.digest ?? r.body, flagged_at: null, flaggable: true, rev: seq,
    direction: r.talk, peer, peer_name: name.replace(/^🛒 /, ""), summary: null,
  }];
});
// 共有のメモリ（会議の画面）。作業のルールの一般的な例。時刻は撮るときの今からのずれ
const DAY = 24 * 60 * MIN;
const memoryItem = (name, title, description, ago, persona, core = false) => ({ name, title, description, type: "feedback", created_at: -ago * DAY, updated_at: -ago * DAY, from: persona && { repo: GUIDE, persona }, core });
const guideMemory = [
  memoryItem("test-first", "テストは失敗を先に書く", "直す前に、落ちるテストを足して確かめる", 3, `${GUIDE}--レビュー`),
  memoryItem("commit-ja", "コミットの文は日本語で", "1 行目に何を変えたか、issue の番号を添える", 3, GUIDE),
  memoryItem("small-pr", "PR は小さく分ける", "1 つの PR で 1 つのことだけを変える", 10, `${GUIDE}--調査担当`),
  memoryItem("ask-one", "決めてほしいことは 1 つずつ", "相談は選択肢に番号を付けて、1 つに絞る", 10, `${GUIDE}--デザイン`, true),
  memoryItem("no-force", "force push はしない", "履歴を書き換えずに、直しのコミットを足す", 17, null, true),
  memoryItem("links", "URL は Markdown のリンクで", "全角の括弧に URL を直付けするとリンクが壊れる", 17, null),
];
// 表示中のメインには、記録・会話・答えを待つ質問・レビューの指摘を一通り流す
const guideTeam = [{ ...guideTeamPlain[0], events: recordEvents }, ...guideTeamPlain.slice(1)];
const guideQuestions = [
  question(20, GUIDE, 380, "在庫の数は、残りが少ないときだけ出しますか。", ["いつも出す", "少ないときだけ出す"], { state: "answered", answer: { choice: "少ないときだけ出す", text: null }, answered_at: NOW - 370 * MIN }),
  question(21, GUIDE, 60, "送料は、税込みと税抜きのどちらで表示しますか。", ["税込みで表示する。支払う額がそのまま分かる", "税抜きで表示する。商品の価格の表示とそろう"], { recommend: 1 }),
];
const GR1 = NOW - 180 * MIN, GR2 = NOW - 40 * MIN;
const guideFindings53 = [
  { round: 1, pr: 96, at: GR1, findings: [
    finding(53, "a", 1, GR1, "fixed", "在庫が 0 のとき「0 個」と出る", { scene: "売り切れの商品の一覧" }),
    finding(53, "b", 1, GR1, "fixed", "在庫の数を商品ごとに読み直している"),
  ] },
  { round: 2, pr: 96, at: GR2, findings: [
    finding(53, "c", 2, GR2, "accepted", "在庫の数がキャッシュで古いまま出る", { scene: "管理画面で在庫を直した直後" }),
    finding(53, "d", 2, GR2, "declined", "在庫の表示を部品に分ける", { reason: "今回の範囲で十分" }),
    finding(53, "e", 2, GR2, "open", "スマホで数字が折り返す", { source: "user", source_name: "example-user" }),
  ] },
];
// issue の本文（GitHub が描いた HTML の形）。4 列の画面の右端（issue の詳細）を埋める
const guideBody = (lead, todo, check) => [
  `<p dir="auto">${lead}</p>`,
  '<div class="markdown-heading" dir="auto"><h2 tabindex="-1" class="heading-element" dir="auto">やること</h2></div>',
  '<ul class="contains-task-list">',
  ...todo.map(([done, text]) => `<li class="task-list-item"><input type="checkbox" id="" disabled="" class="task-list-item-checkbox"${done ? ' checked=""' : ""}> ${text}</li>`),
  "</ul>",
  '<div class="markdown-heading" dir="auto"><h2 tabindex="-1" class="heading-element" dir="auto">確かめ方</h2></div>',
  `<p dir="auto">${check}</p>`,
].join("\n");
const guideBodies = {
  53: guideBody("商品の一覧で、在庫の残りが分かるようにする。売り切れが近い商品を、買う前に見分けられるようにしたい。", [
    [true, "一覧の各行に、在庫の数を出す"],
    [true, "在庫が 0 の商品は「売り切れ」と出す"],
    [false, "在庫の数は 1 分ごとに読み直す"],
  ], "在庫を直した商品が、1 分以内に一覧の数に映ること。"),
  55: guideBody("クーポンを使ったとき、カートの合計と注文の確認の画面で、割引の後の額をそろえる。", [
    [true, "カートの合計から割引を引く"],
    [false, "注文の確認の画面にも割引の行を出す"],
    [false, "割引が合計を超えるときは 0 円にする"],
  ], "10% のクーポンで、カートと確認の画面の合計が同じになること。"),
};
// サポートの場面だけに足す、連絡係から届いたお知らせ（マージ権を OFF にしたこと）。要約は連絡係のさえずり（src/liaison.ts の LIAISON_CHIRPS）。
// 番号も時刻も記録のどれより新しくし、ログと詳細の一番下に出す
const GUIDE_LIAISON = (() => {
  const seq = recordRows.length + 1;
  const at = NOW - 7 * MIN;
  const name = "🦜 連絡係";
  const body = "den から、マージ権が変わったお知らせです。\n- マージ権を OFF #57（issue が閉じた）";
  return {
    seq,
    event: { seq, at, kind: "talk", text: `${name} からメッセージ`, tags: ["talk"], direction: "received", peer: null, peer_name: name, msg_hash: `g${seq}`, body, branch: "fix/57" },
    message: {
      id: seq, msg_hash: `g${seq}`, sent_seq: null, received_seq: seq, from_persona: null, to_persona: GUIDE, at, status: "delivered", digest: "ピッ♪", flagged_at: null, flaggable: false, rev: seq,
      direction: "received", peer: null, peer_name: name, summary: null,
    },
  };
})();
// サポートの場面で「解説」を囲む記録（PR #97 のマージ）の番号
const GUIDE_EXPLAIN = recordRows.findIndex((r) => r.text === "PR #97 をマージ") + 1;
const guideRich = { daemon: { ...daemon, findings_rev: { [GUIDE]: 1 }, questions_rev: { [GUIDE]: 1 } }, personas: guideTeam, work: guideWork, messages: recordMessages, questions: guideQuestions, findings: { 53: guideFindings53, 55: [] }, bodies: guideBodies };
export const guideScenes = [
  { name: "guide-issues", page: "issues", scope: GUIDE, payloads: guideRich },
  { name: "guide-merge", page: "merge", scope: GUIDE, payloads: guideRich },
  // 人格の画面のひと巡り。PR #96 の行を押し、イシューの詳細にレビューの指摘を出す
  { name: "guide-persona", page: "persona", scope: GUIDE, payloads: guideRich },
  // issue の流れのレビューの結果。人格の画面と同じ形で、右端の指摘を囲む
  { name: "guide-review", page: "review", scope: GUIDE, payloads: guideRich },
  { name: "guide-memory", page: "memory", scope: GUIDE, memory: guideMemory, payloads: guideRich },
  // サポートと連絡係。一覧の 2 行、ログの連絡係から届いた行（要約は「ピッ♪」）、詳細の PR #97 のマージの「解説」を囲む（shots-guide.mjs）
  {
    name: "guide-support",
    page: "support",
    scope: GUIDE,
    client: { commit: "41c65f0", built_at: BUILT_AT },
    support: { liaison: GUIDE_LIAISON.seq, explain: GUIDE_EXPLAIN },
    payloads: {
      ...guideRich,
      daemon: { ...guideRich.daemon, liaison: "running", build: { commit: "9c067a9", built_at: BUILT_AT - 50 * MIN } },
      personas: [{ ...guideTeam[0], events: [GUIDE_LIAISON.event, ...recordEvents] }, ...guideTeam.slice(1, 4), support, ...guideTeam.slice(4)],
      messages: [...recordMessages, GUIDE_LIAISON.message],
    },
  },
  { name: "guide-records", page: "records", scope: GUIDE, payloads: guideRich },
];

// 書き出し（docs/spec/mocks/）の場面（#632。shots-mock.mjs が、スクリプトのない静的な HTML に書き出す）。撮影の場面とは別に選ぶ。
// どれもガイドと同じ架空のチーム 1 つ（🛒 shop と担当 3 人、📝 blog・🔌 api、サポートと連絡係）で描く。ガイドの場面のデータは変えずに、足りない分をここで足す。
// page は開いてからの操作（shots-mock.mjs の MOCK_STEPS）。title は一覧のページに出す名前、note はその説明。
// wide は、幅で形が変わる（狭い幅 360px と広い幅 1440px の 2 つの DOM をコピーする）場面。コンソールの画面はどれも変わる（ドロワーを並べ、列を増やす）ので既定は true。
// 書き出しのときに、2 つの DOM が本当に違うかを確かめる（違えば NG）。
const MOCK_BUILD = { commit: "a1b2c3d", built_at: BUILT_AT };
// グループは 2 つ（既定のプロファイルと work）。🔌 api は work で動く（ドロワーの行のバッジ、絞り込みの選択肢、担当を増やすシートの分割ボタン、リポジトリの画面のバッジ）
const MOCK_GROUP = "work";
const mockDaemon = { ...guideRich.daemon, liaison: "running", build: { commit: "e4f5a6b", built_at: BUILT_AT - 50 * MIN }, groups: [null, MOCK_GROUP] };
// issue と PR のリンク先は shop のリポジトリにする（issue と pull の既定は example/den）
const mockIssue = (i) => ({ ...i, url: `${GUIDE_GH}/issues/${i.number}` });
const mockPull = (p) => ({ ...p, url: `${GUIDE_GH}/pull/${p.number}` });
// イシューのタブに足すもの: ラベル（#90・#92）、同僚の作者（#91。画像の URL がないので頭文字）、担当が立てた issue（#92 はデザイン）、
// マージ先がデフォルトブランチ以外の PR（#96 は release/winter-sale へ）、2 つの issue を閉じる PR（#103 は #90 と #91）、
// 作業中に入った PR（#99。ホームの着手した PR の列と同じく、デザインのドラフトの PR）、どの issue も閉じない PR（#104）
const DESIGN = `${GUIDE}--デザイン`;
const mockIssueExtra = {
  90: { labels: ["enhancement"] },
  91: { author: "hana-kobayashi", colleague: { login: "hana-kobayashi", avatar_url: null } },
  92: { labels: ["performance"], created_by: { id: DESIGN, name: `${GUIDE}/デザイン` } },
};
const mockWork = {
  ...guideWork,
  issues: guideWork.issues.map((i) => mockIssue({ ...i, ...mockIssueExtra[i.number] })),
  pulls: [
    ...guideWork.pulls.map((p) => (p.number === 96 ? { ...p, non_default_base: "release/winter-sale" } : p)),
    pull(99, "README の誤字を直す", 25, "fix-typo", [], { ...queued(DESIGN, 1, { working: declared(DESIGN) }), trusted: true, draft: true }),
    pull(103, "カートと注文の履歴の画面を作り直す", 50, "feat/cart-history", [[`example/${GUIDE}`, 90], [`example/${GUIDE}`, 91]]),
    pull(104, "依存パッケージを更新する", 5 * 60, "deps/update", []),
  ].map(mockPull),
  queues: { ...guideWork.queues, [DESIGN]: [99] },
  queue_pulls: [99],
};
// 直近の閉じた PR（PR の並びの補足）。古いものから一覧の上に並ぶ
const mockClosedPull = (number, title, ago, branch, state) => mockPull(pull(number, title, ago, branch, [], { state, closed_at: NOW - ago * MIN, merged_at: state === "merged" ? NOW - ago * MIN : null }));
const mockWorkClosed = {
  ...mockWork,
  closed_pulls: [
    mockClosedPull(95, "注文の確認メールの件名を直す", 45, "fix/94", "merged"),
    mockClosedPull(93, "送料の表を CSV から読む（試作）", 5 * 60, "try/shipping-csv", "closed"),
    mockClosedPull(94, "カートの合計の丸め方をそろえる", 26 * 60, "fix/89", "merged"),
  ],
  closed_more: false,
};
// 記録の並び（ガイドの recordRows と同じ形）。ガイドに出さない記録を足す（時刻の順に並べる。seq は並びの順）:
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
  { ago: 38, text: "PR #97 の指摘を 6 件記録した", tags: ["tool"], url: `${GUIDE_GH}/pull/97`, extra: { tool: RECORD, failed: 0, findings: MOCK_FINDINGS_97 } },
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
const mockRecords = recordsOf(mockRecordRows);
const mockMessages = messagesOf(mockRecordRows);
/** 記録の文で引く記録の seq（押して詳細を開く行）。 */
const seqOf = (text) => mockRecords.find((e) => e.text === text).seq;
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
const mockSupport = { ...support, session_id: "support-session" };
// メインは #53 と、レビューの作業中の #56 のマージ権を持つ（#56 の行をずらすと「引き継ぐ」）。🔌 api は work のグループで動く
// メインは人格のメニューでモデルに Fable を選んでいる
const mockTeam = [
  { ...guideTeam[0], events: mockRecords, session_id: "shop-7f3a2c", merge: { mode: "issues", issues: [53, 56] }, model: "fable" },
  { ...guideTeam[1], session_id: "shop-2b9e41" },
  { ...guideTeam[2], events: designEvents, session_id: "shop-5d1c08", last_active: NOW - DESIGN_LAST * MIN },
  { ...guideTeam[3], session_id: "shop-9a4f6e" },
  mockSupport,
  ...guideTeam.slice(4).map((p) => ({ ...p, session_id: `${p.id}-4c2d`, ...(p.id === "api" ? { group: MOCK_GROUP, repo_group: MOCK_GROUP } : {}) })),
];
// 答えを待つ質問（選択肢 3 つ、2 番目がおすすめ）。ログの一番下の近くに出るよう、聞いたのは 4 分前
const mockQuestions = [
  guideQuestions[0],
  question(22, GUIDE, 4, "在庫の数は、商品の一覧のどこに出しますか。", [
    "商品名の右に出す。一覧の幅が狭いスマホでも、名前と一緒に目に入る",
    "価格の下に小さく出す。今の並びを変えずに足せる",
    "在庫が少ない商品にだけ、印を付けて出す。ふだんの一覧はすっきりしたまま",
  ], { recommend: 2 }),
];
// 取り下げた質問と、チャットで答えた質問（ログの質問の場面）
const mockQuestionsMore = [
  question(23, GUIDE, 30, "送料の表は、地域ごとに分けますか。", ["地域ごとに分ける", "全国で 1 つにする"], { state: "withdrawn", reason: "#74 で検討することにした", updated_at: NOW - 28 * MIN }),
  question(24, GUIDE, 18, "在庫が 0 の商品は、一覧の最後に回しますか。", ["最後に回す", "今の並びのまま"], { state: "answered", answer: { choice: null, text: "一覧の最後に回し、「売り切れ」と出す" }, answered_at: NOW - 15 * MIN, updated_at: NOW - 15 * MIN }),
];
// PR #96 のレビューに、指摘なしの 3 回目を足す
const mockFindings53 = [...guideFindings53, { round: 3, pr: 96, at: NOW - 10 * MIN, findings: [] }];
const mockRich = {
  ...guideRich, daemon: mockDaemon, personas: mockTeam, work: mockWork, messages: mockMessages, questions: mockQuestions.slice(0, 1),
  findings: { 53: mockFindings53, 55: [] },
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
// ドロワーの場面（#913）。ほかの状態と同時に出るものを足す: 返事待ちの調査担当、長い名前の接続中の担当、
// 調査担当の日記を待つ増やし（在庫担当）、起動中の連絡係
const mockDrawer = {
  ...mockRich,
  daemon: {
    // den のバージョンを返さない（バージョンの表はこのコンソールの行だけ）
    ...mockDaemon, liaison: "starting", build: null,
    splits: [{ id: `${GUIDE}--在庫担当`, repo: GUIDE, name: "在庫担当", group: null, from: `${GUIDE}--調査担当`, from_name: `${GUIDE}/調査担当`, asked_at: NOW - MIN }],
  },
  personas: [
    mockTeam[0],
    { ...mockTeam[1], awaiting_reply: true },
    guideWorker("入荷の取り込みとキャッシュの見直し", { state: "starting", session_id: "shop-3e7b52", last_active: NOW - MIN }),
    ...mockTeam.slice(2),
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
  { name: "home", title: "ホーム", note: "タイムラインに 3 つのリポジトリの記録（届かず・断られたメッセージ）、右にイシューの列（対応中、ドラフトの PR、最近クローズした 3 本。api #12 にレビューの古い回の行）。広い幅のドロワーに返事待ちの blog", page: "home" },
  {
    name: "log", title: "人格のログ",
    note: "🛒 shop の会話の吹き出しと記録が時刻順に混ざる。重要の印付き。3 日前・昨日・今日の段、同じ記録の続き（3 回）、届かず・断られた・要約を作っている間の吹き出し、要約のフラグ。見出しの shop に返事待ちの点。少し上へ戻した後に記録が届き、「新しい記録」のバッジと「たった今」の段",
    page: "log", fresh: true, scope: GUIDE, payloads: withMain(mockRich, { awaiting_reply: true, needs: "在庫の数の出し方を決めてほしい" }),
  },
  { name: "zoom", title: "記録の詳細", note: "コマンドの記録を開いたところ。コマンドの本文、ツールの名前、コピーのボタン。上と下には、3 日前・昨日の区切り、ページを開いた記録、失敗した記録、記録した指摘（6 件のうち 5 件）、届かず・断られたメッセージ、題の付いた PR の記録、detached HEAD への切り替え", page: "zoom", zoom: seqOf("PR #97 を作成"), scope: GUIDE, payloads: mockRich },
  {
    name: "issues", title: "イシューのタブ",
    note: "作業中 #53・#54 とデザインの作業中の PR #99、イシュー #90（2 つの issue を閉じる PR #103）・#91（同僚の作者）・#92（デザインが作成、ラベル）、要検討 #74、外から（たたんだ見出し）。#53 にマージ権のバッジ。#96 はマージ先が release/winter-sale。#56 の行の後ろに「引き継ぐ」",
    page: "issues", storage: { [`den-work-folds:${GUIDE}`]: { later: false, ext: true, loose: false } }, scope: GUIDE, payloads: mockRich,
  },
  { name: "drawer", title: "ドロワー", note: "shop と担当 4 人（返事待ち、長い名前の接続中）と日記を待つ増やし、blog・api、下にサポートと起動中の連絡係。一番下の版の表は、den が版を返さないのでこのコンソールの行だけ", page: "drawer", scope: GUIDE, payloads: mockDrawer },
  { name: "team-sheet", title: "担当を増やすシート", note: "名前と引き継ぎ元を入れたところ", page: "team-sheet", split: { name: "在庫担当", from: `${GUIDE}--調査担当` }, scope: GUIDE, payloads: mockRich },
  { name: "persona-menu", title: "人格のメニュー", note: "見出しの人格の名前を押して開くメニュー。ひと眠り・オフにする・担当を増やすの並び", page: "persona-menu", scope: GUIDE, payloads: mockRich },
  { name: "session", title: "セッションの情報", note: "人格のメニューの「近日の記録」で、前のセッションへのリンクを開いたところ。広い幅では下のステータスバーに今のセッション", page: "session", scope: GUIDE, payloads: withMain(mockRich, { sessions: mockSessions }) },
  { name: "repos", title: "リポジトリの画面", note: "shop・blog・api（グループ work）と、ローカルにない inventory（クローン）、絵文字のない notes", page: "repos", scope: GUIDE, payloads: mockRich },
  { name: "store", title: "保存とバックアップの画面", note: "バックアップが ON の状態", page: "store", scope: GUIDE, payloads: mockRich },
  { name: "filter", title: "コマンドフィルターの画面", note: "カスタムフィルターを開いて、書き換える前。filter.md がまだ作り直されていない（stale）", page: "filter", lfBuild: "stale", scope: GUIDE, payloads: mockRich },
  { name: "filter-std", title: "標準フィルターの画面", note: "「issue」で探し、件数と当たった字の印が出たところ。1 行を開いて、言い換えとマッチしない例が見える", page: "filter-std", query: "issue", scope: GUIDE, payloads: mockRich },
  { name: "logfilter", title: "ログフィルターの画面", note: "記録の種類（ツール・スキル）ごとの ON・OFF", page: "logfilter", scope: GUIDE, payloads: mockRich },
  {
    name: "meeting", title: "会議と共有のメモリの画面", note: "会議の頻度と、共有のメモリの項目。1 行を開いて本文を出し、★（コアルール）の項目がある", page: "meeting",
    memory: guideMemory.slice(0, 5), memoryText: { "test-first": "直す前に、落ちるテストを足して確かめる。\n\n**Why:** 直したつもりで直っていないことを、レビューの前に見つけられる。\n\n**How to apply:** テストを足して落ちるのを見てから、直してもう一度走らせる。" }, memoryOpen: "test-first",
    scope: GUIDE, payloads: mockRich,
  },
  { name: "support", title: "サポート", note: "ドロワーのサポートの行から開いた紹介。頼めることの並び", page: "support", scope: GUIDE, payloads: mockRich },
  { name: "offline", title: "つながらないときのページ", note: "den に届かないときに service worker が出すページ", page: "offline" },
  // 補足（大きく変わる画面だけ）
  { name: "log-question", title: "人格のログ（質問）", note: "答えを待つ質問のカード。選択肢 3 つと、おすすめのバッジ。上に取り下げのカードと、チャットで答えた答え済みのカード", page: "log", scope: GUIDE, payloads: { ...mockRich, questions: [...mockQuestions, ...mockQuestionsMore] } },
  { name: "log-subagent", title: "人格のログ（サブエージェント）", note: "サブエージェントの記録の行がまとまったログ", page: "log", scope: GUIDE, payloads: withMain({ ...mockRich, messages: [], questions: [] }, { events: subagentRecords }) },
  { name: "zoom-talk", title: "会話の詳細", note: "吹き出しを開いたところ。メッセージの本文と要約", page: "zoom-talk", bubble: mockRecords.find((e) => e.kind === "talk" && e.body === renumber(reviewLong)).seq, scope: GUIDE, payloads: mockRich },
  { name: "zoom-blocked", title: "ブロックした記録の詳細", note: "分類器でブロックした記録を開いたところ。分類の名前のバッジ", page: "zoom", zoom: seqOf("分類器でブロック（レビューなしのマージ）"), scope: GUIDE, payloads: mockRich },
  { name: "findings", title: "レビューの指摘", note: "PR #96 のレビューの指摘の一覧。指摘なしの 3 回目と、状態が混ざった 5 件。PR のマージ先のバッジ", page: "findings", scope: GUIDE, payloads: mockRich },
  { name: "issues-merge", title: "イシューのタブ（マージ権）", note: "作業中の #54 の行をずらして、マージ権のボタンを出したところ", page: "issues-merge", scope: GUIDE, payloads: mockRich },
  {
    name: "issues-pulls", title: "イシューのタブ（PR）", note: "PR の並び。上に直近の閉じた PR、下にイシューなしの PR。マージ権は「すべて」で、その注意の文。狭い幅ではマージ権のメニューを開いたところ",
    page: "issues-all", scope: GUIDE, payloads: withMain({ ...mockRich, work: mockWorkClosed }, { merge: { mode: "all", issues: [] } }),
  },
  {
    // ステータスバーの長いリポジトリ名とディレクトリ（worktree）は、末尾を「…」で省く
    name: "retire", title: "おいとまの確認", note: "オフラインの担当（デザイン）の人格のメニューから「おいとま」を押したところ。広い幅のステータスバーで、長いリポジトリ名とディレクトリを省く", page: "retire", scope: DESIGN,
    payloads: { ...mockRich, personas: mockRich.personas.map((p) => (p.id === DESIGN ? { ...p, repo_full: "example/shop-storefront-and-checkout-for-the-winter-sale", workdir: "~/projects/shop/.claude/worktrees/design-cart-quantity-stepper-and-checkout-summary-for-small-screens" } : p)) },
  },
  { name: "filter-failed", title: "コマンドフィルター（検証エラー）", note: "作り直したら検証エラーがあり、外れた行に色が付いたところ", page: "filter-failed", scope: GUIDE, payloads: mockRich },
  { name: "repos-scan", title: "リポジトリのスキャン", note: "~/projects を探した結果。docs・tools を選び、追加済みの example/shop を指す別の clone（shop-old）は選べない", page: "repos-scan", scope: GUIDE, payloads: mockRich },
  { name: "banner", title: "応答がないときのバナー", note: "den から応答がないときに、見出しのすぐ下に出すバナー", page: "banner", scope: GUIDE, payloads: mockRich },
  {
    name: "no-session", title: "セッションのない担当の画面", note: "増やしたばかりで、まだセッションも記録もない担当（下書き）", page: "empty", scope: `${GUIDE}--下書き`,
    payloads: { ...mockRich, personas: [...mockTeam.slice(0, 4), guideWorker("下書き", { state: "offline", session_id: null, session_url: null, origin: null, last_active: null, events: [] }), ...mockTeam.slice(4)] },
  },
  { name: "halted", title: "更新が止まったときのページ", note: "マイグレーションの手順が失敗して止まった den が、コンソールの代わりに返すページ。Claude Code に渡す頼み文とコピーのボタン", page: "halted" },
  // 記録は den と同じく新しい順で返す（eventsSorted。shots.mjs の stub）
].map((s) => ({ client: MOCK_BUILD, wide: !STANDALONE_PAGES.includes(s.page), ...s, ...(s.payloads ? { payloads: { ...s.payloads, eventsSorted: true } } : {}) }));

/** コンソールを 1 倍で描く画面の大きさ（長い辺が 1200px 未満）。touchFirst の既定。 */
export const SMALL_SCREEN = { width: 1024, height: 768 };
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
