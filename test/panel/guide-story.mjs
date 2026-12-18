// ガイド（docs/guide/）の画像だけが使う見本のデータ（#1167）。shots-guide.mjs から呼ぶ。書き出し（docs/spec/mocks/）の場面は変えない。
// 例のチーム（🛒 shop のメインと担当 3 人、📝 blog、🔌 api）の半日の仕事を 1 本の流れ（story）で書き、そこから
// ホームのタイムラインとイシューの列（guideHomeStory）、「イシュー」の画面のログと「担当」の画面の列（guideRepoPayloads）を作る。
// 同じ流れから作るので、どの画像でも issue と PR の番号と話が合う。番号は、イシューの一覧（scenes.mjs の guideWork）のもの。
// - shop#53 商品の一覧に在庫の数を出す: メインが PR #96 を出し、レビューが 3 回見た。出す場所はデザインが案を作り、利用者に質問している
// - shop#55 クーポンの割引を合計に反映する: 調査担当が PR #98 を出し、レビューの 1 回目の指摘を直している
// - shop の PR #99 README の誤字を直す: デザインがドラフトで出した
// - blog#22 セールの記事に在庫の数を載せる（PR #23）、api#12 配送日の選び方を祝日に合わせる（PR #13）
import { SCENES_NOW, eventsOfTeam, mockDiffs, mockScenes } from "./scenes.mjs";

const MIN = 60_000;
const S = "shop", R = "shop--調査担当", D = "shop--デザイン", V = "shop--レビュー", B = "blog", A = "api", HELP = "_support";
const EMOJI = { shop: "🛒", blog: "📝", api: "🔌", _support: "🛟" };
const repoOf = (id) => id.split("--")[0];
const nameOf = (id) => (id === HELP ? "サポート" : id.replace("--", "/"));
const gh = (repo) => `https://github.com/example/${repo}`;
const ref = (repo, n) => `example/${repo}#${n}`;
const I53 = ref("shop", 53), I55 = ref("shop", 55), I56 = ref("shop", 56), P99 = ref("shop", 99), I22 = ref("blog", 22), I12 = ref("api", 12);

/**
 * 半日の流れ（古い順。seq は時刻の順）。1 件は { seq, at, who（人格の id。リポジトリの記録は null）, repo, issues（結ぶ issue と PR）, ...記録のフィールド }。
 * メッセージは { kind: "talk", from, to, act, body, digest }。時刻は now から何分前か。
 */
function story(now) {
  const rows = [];
  const add = (ago, who, repo, issue, fields) => rows.push({ at: now - ago * MIN, who, repo, issues: issue ? [issue] : [], ...fields });
  const talk = (ago, from, to, act, digest, issue, body = digest) => add(ago, from, repoOf(from), issue, { kind: "talk", from, to, act, digest, body });
  const run = (ago, who, command, issue, extra = {}) => add(ago, who, repoOf(who), issue, { kind: "command", text: command, command, tags: ["shell"], tool: "Bash", failed: 0, ...extra });
  const fail = (ago, who, command, issue) => run(ago, who, command, issue, { text: `${command.split(" ").slice(0, 2).join(" ")} が失敗`, failed: 1 });
  const edit = (ago, who, path, issue) => add(ago, who, repoOf(who), issue, { kind: "command", text: path, path, tool: "Edit", tags: ["claude"] });
  const push = (ago, who, branch, issue, command = `git push origin ${branch}`) =>
    run(ago, who, command, issue, { text: `${branch} に push`, tags: ["github"], branch, url: `${gh(repoOf(who))}/tree/${branch}` });
  const hub = (ago, who, text, path, issue, extra = {}) => add(ago, who, repoOf(who), issue, { kind: "github", text, tags: ["github"], url: `${gh(repoOf(who))}/${path}`, ...extra });
  const den = (ago, who, text, issue = null, tags = ["den"]) => add(ago, who, repoOf(who), issue, { kind: "den", text, tags });
  const noted = (ago, who, pr, count, issue) =>
    add(ago, who, repoOf(who), issue, { kind: "command", text: `PR #${pr} の指摘を ${count} 件記録`, tool: "mcp__plugin_den_den__record_findings", tags: ["claude"], url: `${gh(repoOf(who))}/pull/${pr}` });
  // リポジトリの記録（「担当」の画面の左端の列。間が 10 分あくごとに、全部の列に時刻の点線が入る）
  const repo = (ago, name, text, issue, path, extra = {}) => add(ago, null, name, issue, { kind: "den", text, tags: ["den"], ...(path ? { url: `${gh(name)}/${path}` } : {}), ...extra });

  // ---- shop#53: メインが在庫の数を一覧に出す
  repo(238, "shop", "#53 を shop のキューに入れた", I53, "issues/53");
  den(236, S, "同じセッションを再開した");
  run(234, S, "gh issue view 53 -R example/shop", I53);
  talk(232, S, R, "question", "在庫の数は、入荷の予定も足して出す？ それとも今ある数だけ？", I53);
  talk(229, R, S, "reply", "今ある数だけでいいよ。stock テーブルの quantity を読めば足りる。", I53);
  run(226, S, "git switch -c fix/53", I53);
  edit(222, S, "src/products/list.ts", I53);
  edit(217, S, "src/stock.ts", I53);
  edit(212, S, "test/products.test.ts", I53);
  run(208, S, "bun test test/products.test.ts", I53);
  push(204, S, "fix/53", I53);
  hub(201, S, "PR #96 を作成", "pull/96", I53, { title: "在庫の数を一覧に出す" });
  talk(199, S, V, "request", "#53 の PR #96 を出したよ。レビューをお願い。", I53);
  repo(197, "shop", "#56 を shop/レビュー のキューに入れた", I56, "issues/56");
  run(195, V, "gh pr diff 96 -R example/shop", I53);
  noted(181, V, 96, 2, I53);
  talk(180, V, S, "report", "#96 を見たよ。指摘は 2 件。在庫が 0 のとき「0 個」と出るのと、在庫の数を商品ごとに読み直してる所。", I53);
  edit(174, S, "src/products/list.ts", I53);
  edit(168, S, "src/stock.ts", I53);
  run(162, S, "bun test test/products.test.ts", I53);
  push(158, S, "fix/53", I53);
  talk(156, S, V, "reply", "2 件とも直したよ。0 のときは「売り切れ」と出して、在庫は 1 回でまとめて読むようにした。", I53);

  // ---- shop#55: 調査担当がクーポンの割引を合計に入れる
  repo(150, "shop", "#55 を shop/調査担当 のキューに入れた", I55, "issues/55");
  talk(149, S, R, "request", "#55 をお願い。クーポンの割引が合計に入っていないみたい。", I55);
  run(146, R, "gh issue view 55 -R example/shop", I55);
  run(143, R, "rg -n coupon src/cart", I55);
  talk(138, R, S, "question", "クーポンと会員の割引、どちらを先に引く？", I55);
  talk(135, S, R, "reply", "クーポンが先。#41 で決めた順（クーポン、会員の割引、送料）に合わせて。", I55);
  run(130, R, "git switch -c fix/55", I55);
  edit(124, R, "src/cart/total.ts", I55);
  edit(117, R, "src/cart/coupon.ts", I55);
  edit(110, R, "test/cart.test.ts", I55);
  fail(104, R, "bun test test/cart.test.ts", I55);
  edit(98, R, "src/cart/total.ts", I55);
  run(93, R, "bun test test/cart.test.ts", I55);
  edit(60, R, "src/checkout/confirm.ts", I55);
  edit(54, R, "test/checkout.test.ts", I55);
  run(48, R, "bun test test/checkout.test.ts", I55);
  push(41, R, "fix/55", I55, 'git add src/cart src/checkout test\ngit commit -m "割引を合計に反映する（#55）"\ngit push origin fix/55');
  hub(35, R, "PR #98 を作成", "pull/98", I55, { title: "割引を合計に反映する" });
  talk(34, R, V, "request", "#55 の PR #98 を出したよ。レビューをお願い。", I55);
  run(30, V, "gh pr view 98 -R example/shop", I55);
  run(21, R, "gh pr checks 98 -R example/shop", I55);
  talk(20, R, D, "question", "確認の画面の割引の行、色はカートと同じでいい？", I55);
  talk(18, D, R, "reply", "同じでいいよ。マイナスの額だけ赤にして。", I55);
  run(11, R, "gh issue view 54 -R example/shop", null);
  talk(10, R, A, "question", "クーポンの割引、API の合計にも同じ順で入ってる？", I55);
  talk(9, A, R, "reply", "入ってるよ。順は #41 と同じ。", I55);
  edit(8, R, "test/cart.test.ts", I55);
  talk(7, R, D, "report", "割引の行、マイナスの額だけ赤にしたよ。", I55);
  talk(12, B, V, "request", "blog の PR #23 も、手が空いたら見てもらえる？", I22);
  talk(11, V, B, "reply", "#98 の後で見るね。", I22);
  run(3, V, "gh pr view 23 -R example/blog", I22);
  talk(33, R, S, "report", "PR #98 を出したよ。合計から割引を引いて、確認の画面にも割引の行を出した。", I55, [
    "PR #98 を出したよ。",
    "",
    "- 合計から割引を引いて、確認の画面にも割引の行を出した",
    "- 割引が合計を超えるときは 0 円にしている",
    "- 引く順は #41 のとおり（クーポン、会員の割引、送料）",
    "",
    "10% のクーポンで、カートと確認の画面の合計が同じになるのを確かめたよ。",
  ].join("\n"));
  run(9, V, "gh pr diff 98 -R example/shop", I55);
  noted(6, V, 98, 3, I55);
  talk(5, V, R, "report", "#98 を見たよ。指摘は 3 件。端数の切り捨てで、ほかの割引と 1 円ずれるのがいちばん大きい。", I55);
  edit(3, R, "src/cart/total.ts", I55);
  talk(1, R, V, "reply", "端数は四捨五入にそろえるね。ほかの 2 件も直す。", I55);

  // ---- shop#56: レビューが商品ページの読み込みを速くする（PR #94 をマージし、続きの PR #101 を出す）
  hub(123, V, "PR #94 をマージ", "pull/94", I56, { tags: ["github", "important"], tool: "Bash", command: "gh pr merge 94 -R example/shop --merge", failed: 0, title: "商品の説明を後から読み込む" });
  repo(121, "shop", "PR #94 がマージされた", I56, "pull/94", { kind: "pr", tags: ["github", "important"], title: "商品の説明を後から読み込む" });
  edit(114, V, "src/products/image.ts", I56);
  run(106, V, "bun test test/image.test.ts", I56);
  push(97, V, "fix/56-images", I56);
  hub(95, V, "PR #101 を作成", "pull/101", I56, { title: "商品の画像を小さくする" });

  // ---- blog と api から、在庫の数の相談
  talk(112, B, S, "question", "セールの記事に在庫の数を載せたい。一覧と同じ数を、記事からも読める？", I22);
  talk(108, S, B, "reply", "#53 が入ったら /api/stock で読めるよ。今日のうちに PR #96 をマージできそう。", I22);
  talk(105, S, A, "request", "在庫の API の応答に、残りの数を足してもらえる？ blog の記事からも読みたい。", I53);
  talk(101, A, S, "reply", "足せるよ。いまの #12 が済んだら、すぐやる。", I53);

  // ---- shop#53: 出す場所の案をデザインが作る
  // 案ができたらすぐ、メインが利用者に質問する（guideRepoPayloads の質問 #q22。5 分前）
  repo(93, "shop", "「デザイン」を増やした", null, null, { tags: ["den", "important"] });
  den(89, D, "オンにした");
  talk(42, S, D, "request", "#53 の在庫の数、一覧のどこに出すのがいいか、案を出してもらえる？", I53);
  run(39, D, "gh pr view 96 -R example/shop", I53);
  edit(34, D, "docs/design/stock-badge.md", I53);
  edit(27, D, "src/products/list.css", I53);
  run(19, D, "bun run shots products", I53);
  talk(9, D, S, "report", "案を 3 つ作ったよ。スマホでは、価格の下がいちばん崩れない。", I53);
  talk(7, S, D, "reply", "ありがとう。どれにするかは、利用者に聞いてみる。", I53);
  repo(48, "shop", "#302 が外から書き換えられた", null, "issues/302");

  // ---- shop#53: レビューの 2 回目と 3 回目
  repo(36, "shop", "#92 を Ready にした", null, "issues/92");
  run(45, V, "gh pr diff 96 -R example/shop", I53);
  noted(41, V, 96, 3, I53);
  talk(40, V, S, "report", "#96 の 2 回目を見たよ。3 件。管理画面で在庫を直した直後に、古い数がキャッシュから出るのは直してほしい。", I53, [
    "#96 の 2 回目を見たよ。3 件。",
    "",
    "1. 管理画面で在庫を直した直後に、古い数がキャッシュから出る。直したときにキャッシュを消してほしい。",
    "2. 在庫の表示を部品に分けると、注文の画面でも使える。急がないので任せる。",
    "3. スマホで数字が折り返す、という example-user さんの指摘が未定のまま。",
    "",
    "1 回目の 2 件は、直っているのを確かめたよ。",
  ].join("\n"));
  talk(37, S, V, "reply", "キャッシュの件は直す。部品に分けるのは、今回は見送るね。", I53);
  edit(33, S, "src/stock.ts", I53);
  edit(28, S, "test/stock.test.ts", I53);
  run(25, S, "bun test test/stock.test.ts", I53);
  den(22, S, "マージ権を ON #53", I53, ["den", "important"]);
  push(20, S, "fix/53", I53, 'git add src/stock.ts test/stock.test.ts\ngit commit -m "在庫を直したらキャッシュを消す（#53）"\ngit push origin fix/53');
  talk(19, S, V, "request", "直して push したよ。もう一度見てもらえる？", I53);
  run(32, V, "gh pr checks 98 -R example/shop", I55);
  run(17, V, "git fetch origin fix/53", I53);
  run(16, S, "gh pr checks 96 -R example/shop", I53);
  run(15, V, "gh pr diff 96 -R example/shop", I53);
  run(14, V, "bun test test/stock.test.ts", I53);
  edit(2, S, "test/products.test.ts", I53);
  // いちばん新しい点線（13 分前）の後ろは、間をあけずに続く
  repo(13, "shop", "#90 を Ready にした", null, "issues/90");
  repo(12, "shop", "PR #95 がマージされた", null, "pull/95", { kind: "pr", tags: ["github", "important"], title: "注文の一覧を日付で絞り込む" });
  repo(10, "shop", "PR #99 を shop/デザイン のキューに入れた", P99, "pull/99");
  repo(8, "shop", "#54 を shop のキューに入れた", null, "issues/54");
  repo(7, "shop", "PR #93 が閉じられた", null, "pull/93", { kind: "pr", tags: ["github"], title: "送料の表を CSV で持つ" });
  repo(5, "shop", "PR #89 がマージされた", null, "pull/89", { kind: "pr", tags: ["github", "important"], title: "商品の説明の改行が消えるのを直す" });
  repo(4, "shop", "#74 を要検討にした", null, "issues/74");
  repo(2, "shop", "PR #97 がマージされた", null, "pull/97", { kind: "pr", tags: ["github", "important"], title: "在庫の数をキャッシュする" });
  talk(10, V, S, "report", "#96 の 3 回目は指摘なし。スマホで数字が折り返す件だけ残ってる。", I53);
  fail(3, S, "bun test test/products.test.ts", I53);

  // ---- shop の PR #99: デザインが README の誤字を直す
  run(62, D, "git switch -c fix-typo", P99);
  edit(60, D, "README.md", P99);
  push(57, D, "fix-typo", P99);
  hub(55, D, "PR #99 を作成", "pull/99", P99, { title: "README の誤字を直す" });
  edit(50, D, "docs/setup.md", P99);
  push(47, D, "fix-typo", P99);
  repo(24, "shop", "#91 を受け入れた", null, "issues/91");

  // ---- blog#22: セールの記事に在庫の数を載せる
  run(118, B, "gh issue view 22 -R example/blog", I22);
  run(98, B, "git switch -c fix/22", I22);
  edit(94, B, "src/components/stock.tsx", I22);
  edit(86, B, "src/posts/winter-sale.md", I22);
  run(80, B, "npm run build", I22);
  edit(72, B, "src/lib/stock.ts", I22);
  run(67, B, "npm test", I22);
  edit(52, B, "test/stock.test.tsx", I22);
  fail(46, B, "npm test", I22);
  edit(42, B, "src/components/stock.tsx", I22);
  run(38, B, "npm test", I22);
  talk(56, B, S, "question", "在庫が 0 の商品は、記事でも「売り切れ」と出せばいい？", I22);
  talk(54, S, B, "reply", "うん、一覧と同じ「売り切れ」でそろえて。", I22);
  push(15, B, "fix/22", I22);
  hub(13, B, "PR #23 を作成", "pull/23", I22, { title: "セールの記事に在庫の数を載せる" });
  run(7, B, "npm run build", I22);
  edit(4, B, "src/posts/winter-sale.md", I22);

  // ---- api#12: 配送日の選び方を祝日に合わせる
  run(170, A, "gh issue view 12 -R example/api", I12);
  edit(163, A, "src/holidays.ts", I12);
  edit(152, A, "test/holidays.test.ts", I12);
  run(144, A, "npm test", I12);
  edit(139, A, "src/delivery.ts", I12);
  push(133, A, "fix/12", I12);
  hub(131, A, "PR #13 を作成", "pull/13", I12, { title: "配送日を祝日に合わせる" });
  talk(129, A, V, "request", "#12 の PR #13 を出したよ。祝日の表の読み方を見てもらえる？", I12);
  talk(64, V, A, "report", "#13 を見たよ。振替休日が祝日に入っていないのだけ直してほしい。", I12);
  edit(57, A, "src/holidays.ts", I12);
  edit(51, A, "test/holidays.test.ts", I12);
  run(47, A, "npm test", I12);
  talk(43, A, S, "report", "#12 が済んだら、在庫の API に残りの数を足すね。あと少し。", I12);
  push(33, A, "fix/12", I12);
  run(29, A, "npm test", I12);
  talk(27, V, A, "report", "#13 の 2 回目は指摘なし。", I12);
  edit(17, A, "src/delivery.ts", I12);
  run(9, A, "npm run build", I12);

  // ---- サポート
  den(15, HELP, "オンにした");
  add(14.5, HELP, HELP, null, { kind: "tool", text: "~/.config/den/memory/shop/test-first.md に書き込んだ", tool: "Write", tags: ["tool"] });

  // 同じ時刻のものは書いた順
  return rows.map((r, i) => ({ ...r, i })).sort((a, b) => a.at - b.at || a.i - b.i).map(({ i: _i, ...r }, k) => ({ ...r, seq: 1001 + k }));
}

/** 人格の記録の形（list_timeline、list_working_issues の events）。メッセージは送った側の記録 1 件。 */
function recordOf({ who, repo: _repo, issues: _issues, from, to, ...r }) {
  if (r.kind === "talk") {
    return { ...r, text: `💻 ${nameOf(to)} にメッセージ`, tags: ["talk"], persona: from, persona_name: nameOf(from), direction: "sent", peer: to, peer_name: nameOf(to), msg_hash: `s${r.seq}` };
  }
  return who === null ? { ...r, scope: "repo", repo: _repo, persona: null, persona_name: null } : { ...r, persona: who, persona_name: nameOf(who) };
}
/** リポジトリ 1 つ分の記録の形（list_repo_timeline）。メッセージは全体の記録、人格の記録は scope が persona、リポジトリの記録は scope が repo。 */
function teamOf({ who, repo, issues: _issues, from, to, ...r }) {
  if (r.kind === "talk") return { ...r, text: "メッセージ", tags: ["talk"], scope: "den", persona: null, from_persona: from, to_persona: to, status: "delivered", flaggable: true };
  return who === null ? { ...r, scope: "repo", repo, persona: null } : { ...r, scope: "persona", persona: who };
}
const byNew = (list) => [...list].sort((a, b) => b.seq - a.seq);
/** issue（か PR）に結んだ記録。新しい順。 */
const eventsOf = (rows, issue) => byNew(rows.filter((r) => r.issues.includes(issue)).map(recordOf));

const ROWS = story(SCENES_NOW);
const mock = (name) => mockScenes.find((s) => s.name === name);
const BASE = mock("issue").payloads;

/**
 * 「イシュー」「担当」の画面の場面のデータ。書き出しの場面のデータ（scenes.mjs の mockRich）の、記録・ログ・質問を story のものに替える。
 * 質問は、メインが利用者に聞いている 1 件（#53 の在庫の数を出す場所）。
 */
function repoPayloads() {
  const shop = ROWS.filter((r) => r.repo === "shop" || (r.kind === "talk" && (repoOf(r.from) === "shop" || repoOf(r.to) === "shop")));
  const team = byNew(shop.map(teamOf));
  const last = (id) => Math.max(...ROWS.filter((r) => r.who === id || r.from === id).map((r) => r.at));
  const log = (n, issue, extra = {}) => ({ ...BASE.issues.find((i) => i.issue === n), ...extra, events: eventsOf(ROWS, issue), events_more: false });
  // デザインの案を受けて、すぐに聞いた
  const asked = SCENES_NOW - 5 * MIN;
  return {
    ...BASE,
    personas: BASE.personas.map((p) => ([S, R, D, V].includes(p.id) ? { ...p, state: "online", last_active: last(p.id), events: eventsOfTeam(team, p.id) } : [B, A].includes(p.id) ? { ...p, state: "online", last_active: last(p.id) } : p)),
    team: { shop: team },
    // 一覧の行の 2 行目に出る、いちばん新しい記録
    issues: BASE.issues.map((i) => (i.issue === 53 ? { ...i, events: eventsOf(ROWS, I53).slice(0, 2) } : i.issue === 55 ? { ...i, events: eventsOf(ROWS, I55).slice(0, 2) } : i)),
    logs: { ...BASE.logs, 53: log(53, I53), 55: log(55, I55, { questions: BASE.logs[55].questions, findings: BASE.logs[55].findings }) },
    questions: [{
      id: "#q22", persona: S, text: "在庫の数は、商品の一覧のどこに出しますか。", choices: ["商品名の右に出す", "価格の下に小さく出す", "在庫が少ない商品にだけ印を付ける"], recommend: 2,
      state: "waiting", answer: null, reason: null, created_at: asked, asked_at: asked, updated_at: asked, answered_at: null,
    }],
  };
}
const REPO_PAYLOADS = repoPayloads();
/** 詳細を開いておく記録（メインが #53 の直しを push したところ。コマンドが複数行）。 */
const RECORD_SEQ = ROWS.find((r) => r.who === S && r.branch === "fix/53" && r.command.includes("git commit")).seq;

/** ガイドの画像の場面。書き出しの場面（開き方と操作は同じ）の、データだけを story のものに替えたもの。 */
export const guideStoryScenes = {
  issue: { ...mock("issue"), payloads: REPO_PAYLOADS },
  members: { ...mock("members-question"), payloads: REPO_PAYLOADS },
  record: { ...mock("record"), at: `?view=members&at=${RECORD_SEQ}`, payloads: REPO_PAYLOADS },
};

/**
 * ホームの場面のデータ（shots-home.mjs の homeStub に渡す形）。タイムラインは全員の記録、イシューの列は対応中の 5 本
 * （リポジトリの短縮名、番号の順。api#12、blog#22、shop#53、shop#55、shop の PR #99）。
 */
export function guideHomeStory() {
  const now = SCENES_NOW;
  const persona = (id, extra = {}) => {
    const [repo, role = null] = id.split("--");
    return {
      id, repo, repo_full: id === HELP ? "" : `example/${repo}`, display_name: id === HELP ? "サポート" : repo, emoji: EMOJI[repo], role, group: null, repo_group: null,
      workdir: `~/projects/${repo}`, origin: null, state: "online", connection_known: true, caffeinate: false, session_id: `${id}-session`,
      session_url: "https://claude.ai/code/example", last_active: Math.max(...ROWS.filter((r) => r.who === id || r.from === id).map((r) => r.at)), merge: { mode: "none", issues: [] }, ...extra,
    };
  };
  const personas = [persona(S, { merge: { mode: "issues", issues: [53] } }), persona(R), persona(D), persona(V), persona(B), persona(A), persona(HELP)];
  const timeline = byNew(ROWS.filter((r) => r.who !== null).map((r) => ({ ...recordOf(r), repo: r.repo, issues: r.issues })));
  const owner = (id) => ({ id, name: nameOf(id) });
  const pull = (repo, number, extra = {}) => ({ number, state: "open", url: `${gh(repo)}/pull/${number}`, ...extra });
  // 列に出す記録は、新しい 20 件
  const item = (repo, issue, title, id, pulls, findings, extra = {}) => ({
    repo, repo_full: `example/${repo}`, issue, kind: "issue", title, url: `${gh(repo)}/issues/${issue}`, owner: owner(id), working: [{ ...owner(id), at: now - 60 * MIN }],
    closed_at: null, state_reason: null, pull_state: null, draft: false, pulls, events: eventsOf(ROWS, ref(repo, issue)).slice(0, 20), events_more: false, questions: [], findings, findings_more: false, ...extra,
  });
  const round = (n, pr, ago, findings = []) => ({ round: n, pr, at: now - ago * MIN, findings });
  const issues = [
    item("api", 12, "配送日の選び方を祝日に合わせる", A, [pull("api", 13)], [round(2, 13, 27)]),
    item("blog", 22, "セールの記事に在庫の数を載せる", B, [pull("blog", 23)], []),
    item("shop", 53, "商品の一覧に在庫の数を出す", S, [pull("shop", 96, { non_default_base: "release/winter-sale", diff: mockDiffs[96] })], BASE.findings[53]),
    item("shop", 55, "クーポンの割引を合計に反映する", R, [pull("shop", 98, { diff: mockDiffs[98] })], BASE.findings[55]),
    item("shop", 99, "README の誤字を直す", D, [], [], { kind: "pull", url: `${gh("shop")}/pull/99`, pull_state: "open", draft: true, diff: mockDiffs[99] }),
  ];
  return { personas, timeline, issues, questions: [], asks: false };
}
