// ホームの撮影（shots-panel2-home.mjs）とガイド（shots-guide.mjs）と見本の書き出し（shots-mock.mjs）と events.mjs が使う、ホームの場面のデータと代用品の den。
// 場面のデータ（homeData。見本と同じ人格・記録・対応中の issue）と、その変え方（homeMergeData・homeDiffData・homePendingData）。
// 人格の一覧とホームの内容（list_timeline・list_working_issues）は、ページの中の代用品の den（fake-den.mjs）に、ここの代用品（homeStub）が渡す。

const MIN = 60_000;

/** 撮る大きさ。1440 は大きな画面（0.875 倍）、883・852・444 は折りたたみ端末（倍率 2.438）。 */
const SIZES = [
  { width: 1440, height: 960, options: { screen: { width: 1440, height: 960 }, deviceScaleFactor: 2 } },
  { width: 883, height: 727, options: { screen: { width: 883, height: 852 }, deviceScaleFactor: 2.438, hasTouch: true } },
  // 横に持った形の上下の帯の高さは測っていないので、帯を除く前の高さのまま
  { width: 852, height: 883, options: { screen: { width: 852, height: 883 }, deviceScaleFactor: 2.438, hasTouch: true } },
  { width: 444, height: 858, options: { screen: { width: 444, height: 970 }, deviceScaleFactor: 2.438, hasTouch: true } },
];

/** 撮る組（大きさと明暗）。shots.mjs は 1 組を 1 つの仕事にする。 */
export const HOME_SIZES = ["dark", "light"].flatMap((colorScheme) => SIZES.map((s) => ({ ...s, colorScheme })));

/** 長い名前の場面（#635）の、den の外のセッション（担当のセッションの「#<issue> - <タイトル>」）と、polar の長い表示名。 */
const LONG_PEER = { id: "session-635", name: "#635 - 盤のホームで、送り主の名前が長くても表示を崩さない" };
const LONG_POLAR = "polar-とても長いリポジトリの表示名-さらに長く続く名前";

/** PR のマージ先の場面（#734）の、長いマージ先のブランチ名。 */
const HOME_LONG_BASE = "release/2026-q4-hotfix-for-delivery-calendar-and-holiday-table";

/** den の外から届いたメッセージの場面（#640）の、連絡係と、ほかのエージェント（担当のセッション）2 つ。 */
const LIAISON = "🦜 連絡係";
const AGENT = { id: "session-640", name: "💻 #640 - 外から届いたメッセージを送り主の段に出す" };
const AGENT2 = { id: "session-88", name: "💻 祝日の表を作る" };

/**
 * 場面のデータ（見本と同じ人格・記録・対応中の issue）。時刻は now からの分。long なら長い名前の場面（#635）、outside なら den の外から届いたメッセージの場面（#640）、
 * asks ならオフラインの人格の記録と、人格の質問（答えを待つもの・答え済み・取り下げ）の場面（#656）。
 * closed は直近に閉じた issue の場面（#657）。"one" なら対応中は #618 の 1 件、"idle" なら対応中は 0 件で、その後ろに閉じた issue を 3 件（マージ 2 件、マージせずに閉じた 1 件）。
 * "base" なら PR のマージ先の場面（#734）。#621 を閉じる PR #622 のマージ先がデフォルトブランチ以外（release-2.0）。
 * "subagent" ならサブエージェントの場面（#811）。den/サブ の段に、サブエージェントの検索と結果の要約の行を足す。
 * "pulls" なら着手した PR の場面（#725）。対応中はドラフトの PR #617、issue #618・#621、ドラフトでない PR #623 を番号の順に混ぜ、その後ろに閉じた PR（マージした #611、閉じた #609、閉じ方が分からない #607）。
 */
export function homeData(now, long = false, outside = false, asks = false, closed = null) {
  const base = (id, emoji, extra = {}) => {
    const [repo, role = null] = id.split("--");
    return {
      id, repo, repo_full: repo === "_support" ? "" : `example/${repo}`, display_name: repo === "_support" ? "サポート" : repo, emoji, role, group: null, repo_group: null,
      workdir: `~/projects/${repo}`, origin: null, state: "online", connection_known: true, caffeinate: false, session_id: `${id}-session`,
      session_url: "https://claude.ai/code/example", last_active: now - 3 * MIN, merge: { mode: "none", issues: [] }, ...extra,
    };
  };
  const personas = [
    base("den", "🦊", { last_active: now - 14 * MIN }),
    base("den--サブ", "🦊", { last_active: now - 6 * MIN }),
    base("den--デザイン", "🦊", { last_active: now }),
    base("den--バグ", "🦊", { state: "offline", last_active: now - 120 * MIN }),
    base("polar", "🐧", { last_active: now - 2 * MIN, ...(long ? { display_name: LONG_POLAR } : {}) }),
    base("api", "🔌", { last_active: now - 9 * MIN }),
    base("dotfiles", "🔧", { state: "offline", last_active: now - 3000 * MIN }),
    base("_support", "🛟", { last_active: now - 15 * MIN }),
  ];
  const name = (id) => {
    if (id === LONG_PEER.id) return LONG_PEER.name;
    const p = personas.find((x) => x.id === id);
    return p.role ? `${p.display_name}/${p.role}` : p.display_name;
  };
  let seq = 100;
  const all = [];
  /** 記録。ago は何分前か（同じ分の中は書いた順に進める）。 */
  const ev = (persona, ago, fields) => {
    const e = { seq: 0, at: now - ago * MIN, tags: ["den"], persona, persona_name: name(persona), repo: persona.split("--")[0], issues: [], ...fields };
    all.push(e);
    return e;
  };
  const talk = (from, to, ago, digest, act, issues = []) =>
    ev(from, ago, { kind: "talk", text: `💻 ${name(to)} にメッセージ`, tags: ["talk"], direction: "sent", peer: to, peer_name: name(to), msg_hash: `h${all.length}`, body: digest, digest, act, issues });
  const cmd = (persona, ago, command, extra = {}) => ev(persona, ago, { kind: "command", text: command, command, tags: ["shell"], ...extra });
  const edit = (persona, ago, path, issues = []) => ev(persona, ago, { kind: "command", text: path, path, tool: "Edit", tags: ["claude"], issues });
  const den = "example/den#";

  // 長い名前の場面では、デザインの報告の宛先を den の外のセッションにし、そのセッションから den/サブ への報告を足す
  const d1 = talk("den--デザイン", long ? LONG_PEER.id : "den--サブ", 0, "PR #622 の見た目を撮って見ました。直す点はありません。", "report", [`${den}621`]);
  const dL = !long ? [] : [
    ev("den--サブ", 0.5, {
      kind: "talk", text: `💻 ${LONG_PEER.name} からメッセージ`, tags: ["talk"], direction: "received", peer: LONG_PEER.id, peer_name: `💻 ${LONG_PEER.name}`,
      msg_hash: "hlong", body: "PR #622 を出しました。", digest: "PR #622 を出しました。", act: "report", issues: [`${den}621`],
    }),
  ];
  // den の外から届いたメッセージの場面: 送った側の記録がない（受けた側だけの）talk。
  // 連絡係から den へ、ほかのエージェントから polar へ（polar の返事とエージェントの返事をぶら下げる）、別のエージェントから api へ
  const got = (to, from, ago, digest, act) => ev(to, ago, {
    kind: "talk", text: `${from.name} からメッセージ`, tags: ["talk"], direction: "received", peer: from.id ?? null, peer_name: from.name, msg_hash: `h${all.length}`, body: digest, digest, act,
  });
  const sendTo = (from, to, ago, digest, act) => ev(from, ago, {
    kind: "talk", text: `${to.name} にメッセージ`, tags: ["talk"], direction: "sent", peer: to.id, peer_name: to.name, msg_hash: `h${all.length}`, body: digest, digest, act,
  });
  // 連絡係は同じ den へ続けて知らせ、間に den の記録を挟む（#1103。受け手の段に 1 行ずつ並べ、間の記録をぶら下げない）。要約はさえずり
  const dO = !outside ? [] : [
    got("den", { name: LIAISON }, 0.1, "ピッ♪", "notice"),
    cmd("den", 0.2, "gh pr view 622"),
    got("den", { name: LIAISON }, 0.3, "♪♪", "notice"),
    got("polar", AGENT, 0.8, "#640 の PR を出しました。見てもらえますか。", "report"),
    sendTo("polar", AGENT, 0.6, "見ました。toLine の矢印だけ直してください。", "reply"),
    got("polar", AGENT, 0.4, "直して push しました。", "reply"),
    got("api", AGENT2, 6, "2027 年の祝日の表を置きました。取り込んでください。", "request"),
  ];
  const d2 = talk("den", "polar", 3, "#618 の bun test が 2 件落ちています。見てもらえますか。", "request", [`${den}618`]);
  const d3 = talk("polar", "den", 2.2, "fixture の URL が古いままでした。直して push しました。", "reply", [`${den}618`]);
  const d4 = ev("polar", 2, { kind: "command", text: "polar/618 に push", command: "git push", tags: ["github"], branch: "polar/618", url: "https://github.com/example/den/tree/polar/618", issues: [`${den}618`] });
  const d5 = talk("den", "polar", 1, "ありがとう。PR を出したら知らせてください。", "reply", [`${den}618`]);
  const d6 = cmd("polar", 4, "bun test test/queue.test.ts — 2 件失敗", { tags: ["shell", "danger"], failed: 1, issues: [`${den}618`] });
  // 指摘を記録した（den の record_findings の呼び出し）。issue の列では指摘の回の見出しで代えて出さない
  const d7 = ev("den--サブ", 5, { kind: "command", text: "PR #622 の指摘を 3 件記録", tool: "mcp__plugin_den_den__record_findings", input: "den#621", tags: ["claude"], issues: [`${den}621`] });
  const d8 = ev("polar", 8, { kind: "github", text: "PR #622 を作成", tags: ["github"], url: "https://github.com/example/den/pull/622", title: "質問の選択肢におすすめ", issues: [`${den}621`] });
  const d9 = cmd("api", 9, "npm run build");
  // other/lib は den の repos.json にないリポジトリ（番号は GitHub を新しいタブで開く。#662）
  const d10 = talk("api", "den", 12, "#88 の祝日の表を 2027 年分まで足しました。other/lib#7 の形にそろえています。PR #91 と #5 は閉じました。", "report", ["example/api#88"]);
  const d11 = ev("_support", 15, { kind: "den", text: "オンにした", tags: ["den"] });
  const d12 = edit("polar", 18, "panel/questions.js", [`${den}621`]);
  // 依頼は 30 分より前なので、デザインの報告をぶら下げない
  const d13 = talk("den--サブ", "den--デザイン", 35, "#621 の PR #622 の見た目のレビューをお願いします。", "request", [`${den}621`]);
  // 長いパスの書き込み（#788）。狭い幅ではパスの頭の側を「…」で切り、「に書き込んだ」は切らない
  const d14 = ev("_support", 16, { kind: "tool", text: "~/.config/den/memory/den/no-delivery-caveat.md に書き込んだ", tool: "Write", tags: ["tool"] });
  // issue の列にだけ出す（タイムラインの読み込みより古い）記録
  const i1 = cmd("polar", 4.1, "src/repos.ts", { text: "src/repos.ts", tool: "Edit", tags: ["claude"] });
  const i2 = cmd("polar", 11, "git switch -c polar/618");
  const i3 = talk("den", "polar", 14, "#618 を polar に任せました。SSH の URL からも owner/repo を取ってください。", "request", [`${den}618`]);
  const i4 = cmd("polar", 10, "bun test test/questions.test.ts");
  const i5 = edit("polar", 21, "src/questions.ts");
  const i6 = ev("den--デザイン", 40, { kind: "github", text: "issue #621 を立てました", tags: ["github"], url: "https://github.com/example/den/issues/621" });
  const i7 = cmd("api", 16, "src/holidays.ts", { text: "src/holidays.ts", tool: "Edit", tags: ["claude"] });
  const i8 = ev("api", 30, { kind: "github", text: "PR #90 を出しました", tags: ["github"], url: "https://github.com/example/api/pull/90" });
  // オフラインの人格（den/バグ、dotfiles）の記録
  const dA = !asks ? [] : [
    cmd("den--バグ", 7, "bun test test/home.test.ts"),
    ev("dotfiles", 25, { kind: "github", text: "PR #12 をマージ", tags: ["github"], url: "https://github.com/example/dotfiles/pull/12" }),
  ];
  // サブエージェントの記録（#811）。den/サブ の段に、指摘の記録の前のサブエージェントの検索と結果の要約の行が時刻順に混ざる
  const sub = { agent: "a811", agent_name: "code-review", agent_description: "/code-review medium 781" };
  const dS = closed !== "subagent" ? [] : [
    ev("den--サブ", 5.2, { kind: "web", text: "「lit-html until directive」を検索", tool: "WebSearch", input: "lit-html until directive", tags: ["web"], ...sub }),
    ev("den--サブ", 5.1, { kind: "tool", text: "サブエージェントが返した", tags: ["claude"], ...sub, body: "PR #781 のレビューを終えました。",
      summary: "PR #781 に 5 件の指摘。重いのは、10 件を超える回で指摘の欄が空になること。ほかの 4 件は言い回しと撮影の場面の足りなさ。" }),
  ];
  // 直近に閉じた issue の列にだけ出す記録（#657）
  const cl = !closed || closed === "pulls" || closed === "base" || closed === "subagent" ? null : {
    c1: talk("den--デザイン", "den", 3.5, "PR #654 をマージしました。反映をお願いします。", "request"),
    c2: ev("den--デザイン", 20, { kind: "command", text: "polar/652 に push", command: "git push", tags: ["github"], branch: "polar/652", url: "https://github.com/example/den/tree/polar/652" }),
    c3: talk("den", "den--デザイン", 120, "反映しました（den は aa4ea00）。", "report"),
    c4: ev("den--デザイン", 150, { kind: "github", text: "PR #643 を作成", tags: ["github"], url: "https://github.com/example/den/pull/643" }),
    c5: ev("den--バグ", 300, { kind: "command", text: "PR #636 を閉じた", command: "gh pr close 636", tags: ["github"] }),
    c6: talk("den--バグ", "den--デザイン", 310, "#634 は #633 の直しで出なくなりました。PR は閉じます。", "notice"),
  };
  // seq は時刻の順
  [...all].sort((a, b) => a.at - b.at).forEach((e) => { e.seq = ++seq; });
  const timeline = [d1, ...dL, ...dO, ...dA, d2, d3, d4, d5, d6, d7, ...dS, d8, d9, d10, d11, d12, d13, d14].sort((a, b) => b.seq - a.seq);
  // 人格の質問（形は src/state/questions.ts の Question と同じ）。答えを待つものはオフラインの den/バグ
  const question = (n, persona, ago, text, choices, extra = {}) => ({
    id: `#q${n}`, persona, text, choices, recommend: null, state: "waiting", answer: null, reason: null,
    created_at: now - ago * MIN, asked_at: now - ago * MIN, updated_at: now - ago * MIN, answered_at: null, ...extra,
  });
  const questions = !asks ? [] : [
    question(31, "api", 13, "祝日の表は 2028 年分も足しますか", ["足す", "足さない"], { state: "withdrawn", reason: "2027 年分だけで足りると分かりました", updated_at: now - 11 * MIN }),
    question(32, "polar", 10, "#618 の fixture の URL は SSH の形にもそろえますか", ["そろえる", "HTTPS のまま"], { state: "answered", answer: { choice: "そろえる", text: null }, answered_at: now - 9 * MIN, updated_at: now - 9 * MIN }),
    question(33, "den--バグ", 6.5, "#650 のテストが 1 件だけ遅いです。どうしますか", ["待ち時間を短くする", "テストを分ける"], { recommend: 1 }),
  ];
  const strip = ({ repo: _r, issues: _i, ...e }) => e;
  const byNew = (list) => list.sort((a, b) => b.seq - a.seq).map(strip);
  const owner = (id) => ({ id, name: name(id) });
  const working = (repo, issue, title, ownerId, pulls, events, findings = []) => ({
    repo, repo_full: `example/${repo}`, issue, title, url: `https://github.com/example/${repo}/issues/${issue}`, owner: owner(ownerId),
    working: [{ ...owner(ownerId), at: now - 60 * MIN }], closed_at: null, pulls, events: byNew(events), events_more: false, questions: [], findings,
  });
  // #621 のレビューの指摘（形は src/desk/question-desk.ts の listFindings の rounds と同じ）。5 分前に記録した 1 回目
  const finding = (label, state, source, source_name, summary) => ({
    label, ref: `#622-${label}`, round: 1, source, source_name, summary, scene: null, state, reason: null, split_to: null, at: now - 5 * MIN, updated_at: now - 5 * MIN,
  });
  const review = [{
    round: 1, pr: 622, at: now - 5 * MIN, findings: [
      finding("a", "accepted", "skill", null, "聞き直しで recommend を外すと、前の番号が残る"),
      { ...finding("b", "declined", "persona", "den/サブ", "選択肢が 1 つのとき recommend を付けられる"), reason: "選択肢が 1 つなら質問にしない" },
      finding("c", "open", "user", "cognitom", "おすすめの枠がダークで細く見える"),
    ],
  }];
  let issues = [
    // den の外の場面では、連絡係から den へのお知らせ（#1103）も #618 の列に出す
    working("den", 618, "SSH の形の clone の URL からもリポジトリを owner/repo で取る", "den", [], [...(outside ? [dO[0], dO[2]] : []), d5, d4, d3, d2, d6, i1, i2, i3]),
    // 指摘を記録したときの記録（d7）は den が結んで返すが、コンソールは issue の列では出さない（指摘の回に代える）
    working("den", 621, "質問の選択肢に人格のおすすめを 1 つ付けられるようにし、盤で枠と「おすすめ」で示す", "den--サブ",
      [{ number: 622, state: "open", url: "https://github.com/example/den/pull/622" }], [d1, ...dL, d7, d13, d8, i4, d12, i5, i6], review),
    // api#88 は、指摘のなかった回（PR #90 の 1 回目。20 分前）だけ
    working("api", 88, "配送日の選び方を祝日に合わせる", "api", [{ number: 90, state: "open", url: "https://github.com/example/api/pull/90" }], [d10, d9, i7, i8],
      [{ round: 1, pr: 90, at: now - 20 * MIN, findings: [] }]),
  ];
  if (closed === "base") {
    // #621 を閉じる PR #622 のマージ先は release-2.0（デフォルトブランチ以外。#734）、#624 は長いブランチ名（カードの幅で「…」に詰める）。
    // api#88 の PR #90 はデフォルトブランチ向き
    issues[1].pulls = [
      ...issues[1].pulls.map((pr) => ({ ...pr, non_default_base: "release-2.0" })),
      { number: 624, state: "open", url: "https://github.com/example/den/pull/624", non_default_base: HOME_LONG_BASE },
    ];
  }
  if (closed === "pulls") {
    // 作業中に入れて着手した PR の項目（list_working_issues の kind が pull。url は PR の URL、閉じる PR は空）
    const pull = (number, title, ownerId, events, extra = {}) => ({
      ...working("den", number, title, ownerId, [], events), url: `https://github.com/example/den/pull/${number}`, kind: "pull", pull_state: "open", draft: false, state_reason: null, ...extra,
    });
    const shut = (ago, state) => ({ working: [], closed_at: now - ago * MIN, pull_state: state });
    issues = [
      pull(617, "質問の札で、おすすめの枠を暗い画面でも太くする", "den--サブ", [d13], { draft: true }),
      issues[0],
      issues[1],
      pull(623, "盤の設定の画面の見出しをそろえる", "den--デザイン", []),
      pull(611, "ホームの列の帯の高さをドロワーの見出しとそろえる", "den--デザイン", [], shut(30, "merged")),
      pull(609, "古い盤の読み込みの順を直す", "den--バグ", [], shut(200, "closed")),
      // 閉じ方が分からない（pull_state が null）PR は、閉じた形で出す
      pull(607, "盤のフッターの影を消す", "den--バグ", [], shut(400, null)),
    ];
  }
  if (cl) {
    // 直近に閉じた issue（den は対応中の後ろに、閉じた時刻の新しい順に返す。着手は空、closed_at は閉じた時刻）
    // state_reason は GitHub の閉じた理由。#652 はマージした PR、#684 は PR なしで完了、#634 は閉じた PR だけで見送り
    const done = (issue, title, ownerId, ago, pulls, events, reason) => ({ ...working("den", issue, title, ownerId, pulls, events), working: [], closed_at: now - ago * MIN, state_reason: reason });
    const pr = (number, state) => ({ number, state, url: `https://github.com/example/den/pull/${number}` });
    issues = [
      ...(closed === "one" ? [issues[0]] : []),
      done(652, "盤のホームのタイムラインから、吹き出しと出来事の行の issue の札を外す", "den--デザイン", 3, [pr(654, "merged")], [cl.c1, cl.c2], "completed"),
      done(684, "バイナリで配るときのコンソールの URL の出し方を決める", "den--デザイン", 110, [], [cl.c3, cl.c4], "completed"),
      done(634, "対応中の issue の列で、同じ発言が 2 回ずつ出るのを直す", "den--バグ", 290, [pr(636, "closed")], [cl.c5, cl.c6], "not_planned"),
    ];
  }
  return { personas, timeline, issues, questions, asks };
}

/**
 * ブラウザの中で動く、ホームの代用品の den。fake-den.mjs の __installDen に渡す。data は homeData の結果。events.mjs の確かめ（#679）でも使う。
 * タイムラインは 4 件ずつ読ませ（window.DEN_HOME_PAGE）、読み足しの初めの 1 回は失敗させる（読み直せるか）。
 * window.__homeBump(change) は、data を change で書き換え、ホームのリビジョンを上げて知らせる（den の変化の通知）。
 */
export function homeStub(data) {
  window.__calls = [];
  // 代用品の den が持つデータ（マージ権の足し外しの確かめで、人格のマージ権を読む）
  window.__homeData = data;
  window.DEN_HOME_PAGE = 4;
  window.DEN_HOME_OLDER_RETRY = 300;
  let olderFail = 1;
  const daemon = { ok: true, caffeinate: 5, max_online: 10, started_at: 1000, versions: { personas: 1 }, liaison: "running", emergency_stops: data.stops ?? [] };
  // 質問の場面（asks）では、den は質問を持つ（questions_rev。リポジトリごと）
  const repoOf = (id) => id.split("--")[0];
  if (data.asks) daemon.questions_rev = Object.fromEntries([...new Set(data.personas.map((p) => p.repo))].map((r) => [r, 1]));
  window.__answers = [];
  // working は対応中の数（直近に閉じた issue は数えない）
  const workingOf = () => data.issues.filter((i) => i.closed_at === null).length;
  const homeVersions = { started: 1000, events: Math.max(...data.timeline.map((e) => e.seq)), event_edits: 0, work: 1, personas: 1, working: workingOf() };
  // key は上げるホームのリビジョン。personas なら、人格の一覧のリビジョンも上げる（den は指摘を記録したり状態を替えたりすると、指摘のリビジョンと人格の一覧のリビジョンを上げる）
  window.__homeBump = (change, key = "work") => {
    change(data);
    if (key === "personas") {
      daemon.versions.personas += 1;
      daemon.findings_rev = { ...daemon.findings_rev, den: (daemon.findings_rev?.den ?? 0) + 1 };
    }
    homeVersions.events = Math.max(...data.timeline.map((e) => e.seq));
    homeVersions[key] += 1;
    homeVersions.working = workingOf();
    window.__push();
  };
  const opts = data.opts ?? {};
  // pages: 人格のページも開ける（#696）。人格の記録はタイムラインのその人格の分（新しい順）。会話の行、issue と PR はない
  const personaOf = (input) => {
    const p = data.personas.find((x) => x.id === input.id);
    if (!p) return null;
    const all = data.timeline.filter((e) => e.persona === p.id).map(({ persona: _p, persona_name: _n, repo: _r, issues: _i, ...e }) => e).sort((a, b) => b.seq - a.seq);
    const range = { oldest: all.length ? all[all.length - 1].seq : null, newest: all.length ? all[0].seq : null };
    const matched = all
      .filter((e) => (input.after === undefined || e.seq > input.after) && (input.before === undefined || e.seq < input.before) && (input.until_at === undefined || e.at <= input.until_at))
      .sort((a, b) => (input.oldest_first ? a.seq - b.seq : input.at_order ? b.at - a.at || b.seq - a.seq : b.seq - a.seq));
    const limit = input.limit ?? 100;
    const page = { events: structuredClone(matched.slice(0, limit)), events_more: matched.length > limit, events_range: range, versions: { events: range.newest ?? 0 } };
    return input.events_only ? { id: p.id, ...page } : { ...structuredClone(p), sessions: [], ...page };
  };
  const pageRead = (tool, input) => {
    if (tool === "get_persona") return personaOf(input);
    // リポジトリ 1 つ分の記録（メンバーの列）。タイムラインのそのリポジトリの分を、list_repo_timeline の形にする
    if (tool === "list_repo_timeline") {
      const all = data.timeline.filter((e) => e.persona && repoOf(e.persona) === input.repo).map(({ persona, persona_name: _n, repo: _r, issues: _i, direction: _d, peer, peer_name: _p, ...e }) => (e.kind === "talk"
        ? { ...e, scope: "den", persona: null, from_persona: persona, to_persona: peer, status: "delivered" } : { ...e, scope: "persona", persona })).sort((a, b) => b.seq - a.seq);
      const matched = all.filter((e) => input.before === undefined || e.seq < input.before), limit = input.limit ?? 100;
      return structuredClone({ repo: input.repo, events: matched.slice(0, limit), more: matched.length > limit, versions: { started: 1000, events: all[0]?.seq ?? 0, event_edits: 0 } });
    }
    if (tool === "list_work") {
      const repo = input.repo ?? input.id?.split("--")[0];
      return { repo, repo_full: `example/${repo}`, issues_at: null, pulls_at: null, issues: [], pulls: [] };
    }
    return undefined;
  };
  window.__installDen({
    beat: 1000,
    log: (entry) => window.__calls.push(entry),
    // homeNull: ホームのリビジョンを返さない den（hello の home が null）
    home: () => (opts.homeNull ? null : { ...homeVersions }),
    read: (tool, input) => (tool === "list_personas" ? structuredClone({ daemon, personas: data.personas }) : data.pages ? pageRead(tool, input) ?? null : null),
    versions: () => ({ started: 1000, personas: 1, events: homeVersions.events, event_edits: 0, work: 1 }),
    call(tool, input) {
      window.__calls.push({ tool, input });
      if (tool === "list_personas") return structuredClone({ daemon, personas: data.personas });
      if (data.pages) {
        const got = pageRead(tool, input);
        if (got !== undefined) {
          if (got === null) throw { code: "not_found", message: `${input.id} はいません` };
          return got;
        }
      }
      if (tool === "list_timeline") {
        // window.__olderGate（Promise）があれば、読み足しの答えをそれが済むまで待たせる（events.mjs の確かめ）
        if (input.before !== undefined && window.__olderGate) return window.__olderGate.then(() => this.call(tool, input));
        if (input.before !== undefined && olderFail > 0) {
          olderFail--;
          window.__olderFailed = true;
          throw { code: "server_unavailable", message: "den に届きません（試し）" };
        }
        const rows = data.timeline.filter((e) => input.before === undefined || e.seq < input.before);
        const limit = input.limit ?? 50;
        return structuredClone({ events: rows.slice(0, limit), more: rows.length > limit, latest: homeVersions.events });
      }
      // issuesFail: 対応中の issue を読めない
      if (tool === "list_working_issues") {
        if (opts.issuesFail) throw { code: "server_unavailable", message: "den に届きません（試し）" };
        return structuredClone({ issues: data.issues });
      }
      // 質問（asks の場面だけ）。repo を省けば全リポジトリ、waiting なら答えを待つものだけ
      if (tool === "list_questions" && data.asks) {
        const shown = data.questions.filter((q) => (input.repo === undefined || repoOf(q.persona) === input.repo) && (!input.waiting || q.state === "waiting"));
        const personas = [...new Set(shown.map((q) => q.persona))].map((id) => ({ id, repo: repoOf(id), questions: shown.filter((q) => q.persona === id) }));
        const revs = input.repo === undefined ? daemon.questions_rev : { [input.repo]: daemon.questions_rev[input.repo] ?? 0 };
        return structuredClone({ personas, questions_rev: revs });
      }
      // 答える。オフラインの人格の質問でも、den が人格をオンにして届ける（ここでは答え済みにして、リビジョンを上げて知らせる）
      if (tool === "answer_question" && data.asks) {
        const q = data.questions.find((x) => x.id === input.id);
        if (!q) throw { code: "not_found", message: `${input.id} の質問はありません` };
        if (q.state !== "waiting") throw { code: "conflict", message: `${input.id} は答え済みです` };
        window.__answers.push({ ...input, online: data.personas.find((p) => p.id === q.persona)?.state });
        const choice = typeof input.choice === "number" ? q.choices[input.choice - 1] : input.choice;
        Object.assign(q, { state: "answered", answer: { choice: choice ?? null, text: input.text ?? null }, answered_at: Date.now(), updated_at: Date.now() });
        const repo = repoOf(q.persona);
        daemon.questions_rev = { ...daemon.questions_rev, [repo]: daemon.questions_rev[repo] + 1 };
        setTimeout(() => window.__push(), 0);
        return structuredClone({ repo, question: q, questions_rev: daemon.questions_rev[repo] });
      }
      // 取り下げる・片付ける（利用者が取り下げた理由で取り下げにして、リビジョンを上げて知らせる）
      if (tool === "dismiss_question" && data.asks) {
        const q = data.questions.find((x) => x.id === input.id);
        if (!q) throw { code: "not_found", message: `${input.id} の質問はありません` };
        if (q.state !== "waiting") throw { code: "conflict", message: `${input.id} は${q.state === "withdrawn" ? "取り下げ済み" : "答え済み"}です` };
        window.__answers.push({ ...input, dismiss: true });
        Object.assign(q, { state: "withdrawn", reason: "利用者が取り下げた", updated_at: Date.now() });
        const repo = repoOf(q.persona);
        daemon.questions_rev = { ...daemon.questions_rev, [repo]: daemon.questions_rev[repo] + 1 };
        setTimeout(() => window.__push(), 0);
        return structuredClone({ repo, question: q, questions_rev: daemon.questions_rev[repo] });
      }
      // マージ権の足し外し（#1022。den の set_merge の add_issue・remove_issue と同じルール）。id の人格のマージ権を変えて返す
      if (tool === "set_merge" && (input.add_issue !== undefined || input.remove_issue !== undefined)) {
        const p = data.personas.find((x) => x.id === input.id);
        if (!p) throw { code: "not_found", message: `${input.id} はいません` };
        const m = p.merge ?? { mode: "none", issues: [] };
        const now = m.mode === "issues" ? m.issues : [];
        const issues = input.add_issue !== undefined ? [...new Set([...now, input.add_issue])].sort((a, b) => a - b) : now.filter((n) => n !== input.remove_issue);
        // 「なし」「すべて」から外すときは変えない。ほかは、残りがあれば「イシュー」、なければ「なし」
        p.merge = input.add_issue === undefined && m.mode !== "issues" ? { ...m, rev: (m.rev ?? 0) + 1 } : { mode: issues.length ? "issues" : "none", issues, rev: (m.rev ?? 0) + 1 };
        daemon.versions.personas += 1;
        return structuredClone(p.merge);
      }
      // 見送りの指摘を採用か別イシューに替える（#1416・#1443。den の accept_finding・split_finding と同じルール）。知らせる人格は、この場面では issue のオーナー（回を記録した人格を持たない）。
      // 替えたら指摘のリビジョンと人格の一覧のリビジョンを上げて知らせる
      if (tool === "accept_finding" || tool === "split_finding") {
        const i = data.issues.find((x) => (x.findings ?? []).some((r) => r.findings.some((f) => f.ref === input.finding)));
        const f = i?.findings.flatMap((r) => r.findings).find((x) => x.ref === input.finding);
        if (!i || !f) throw { code: "not_found", message: `${input.finding} の指摘はありません` };
        if (f.state !== "declined") throw { code: "conflict", message: `${input.finding} は見送りの指摘ではありません` };
        const p = data.personas.find((x) => x.id === i.owner.id);
        const persona = { id: p.id, name: `${p.emoji} ${p.role ? `${p.display_name}/${p.role}` : p.display_name}` };
        const [state, word] = tool === "split_finding" ? ["split", "別イシュー"] : ["accepted", "採用"];
        Object.assign(f, { state, reason: `見送りから${word}に替えました。${persona.name} に知らせました`, split_to: null, updated_at: Date.now() });
        setTimeout(() => window.__homeBump(() => {}, "personas"), 0);
        return structuredClone({ repo: i.repo, repo_full: i.repo_full, issue: i.issue, finding: f, findings_rev: daemon.findings_rev?.den ?? 1, persona });
      }
      throw { code: "tool_error", message: `${tool} はホームの場面にない` };
    },
  });
}

/**
 * マージ権のスイッチの場面（#1022）の内容。issue の列の PR の枠の右の欄に、オーナーの人格のマージ権（「イシュー」の許可リスト）に issue が入っているかのスイッチ。
 * #618 は PR がまだでオフ、#621 は PR が 2 つ（閉じた #619 と #622）でオン、api#88 は「すべて」、閉じた #652 は右の欄を出さない。
 */
export function homeMergeData(now) {
  const data = homeData(now);
  data.personas.find((p) => p.id === "den--サブ").merge = { mode: "issues", issues: [621], rev: 1 };
  // api は「すべて」。api#88 のスイッチはオンで押せない
  data.personas.find((p) => p.id === "api").merge = { mode: "all", issues: [], rev: 1 };
  // #621 の PR #622 はオールグリーン（#1333。マージ権がオンなので、下のスイッチには鍵だけ）
  const i621 = data.issues.find((i) => i.issue === 621);
  i621.pulls = [{ number: 619, state: "closed", url: "https://github.com/example/den/pull/619" }, ...i621.pulls.map((pr) => (pr.number === 622 ? { ...pr, all_green: true } : pr))];
  data.issues.push({ ...data.issues[0], issue: 652, title: "盤のホームのタイムラインから、吹き出しと出来事の行の issue の札を外す", owner: { id: "den--デザイン", name: "den/デザイン" },
    url: "https://github.com/example/den/issues/652", working: [], closed_at: now - 3 * MIN, state_reason: "completed", events: [],
    pulls: [{ number: 654, state: "merged", url: "https://github.com/example/den/pull/654" }] });
  return data;
}

/**
 * PR の変化量の場面（#1133）の内容。カードの PR の行の番号のすぐ後ろ、マージ先のバッジの前に「+38 −15」を、ファイルが 100 を超える PR は「100+ files」だけを出す。
 * マージされた PR（#611 と、直近に閉じた #652 の PR #654）にも出し、マージせずに閉じた PR には出さない。着手した PR の列（#617・#623）も同じ形。
 */
export function homeDiffData(now) {
  const data = { ...homeData(now, false, false, false, "pulls"), pages: true };
  const lines = (added, removed) => ({ many_files: false, added, removed, kinds: [], excluded: { added: 51, removed: 7 } });
  const many = { many_files: true, added: 1996, removed: 249 };
  const of = (n) => data.issues.find((i) => i.issue === n);
  const url = (n) => `https://github.com/example/den/pull/${n}`;
  Object.assign(of(617), { diff: lines(1204, 386), non_default_base: HOME_LONG_BASE });
  // #623（着手した PR の列）と #622 はオールグリーン（#1147）。番号の後ろに緑の丸のチェックを出す
  Object.assign(of(623), { diff: many, all_green: true });
  of(611).diff = lines(212, 8);
  // 直近に閉じた issue を、マージされた #611 の隣に
  data.issues.splice(data.issues.indexOf(of(611)) + 1, 0, {
    ...of(621), issue: 652, title: "ホームのタイムラインから、出来事の行の issue の札を外す", url: "https://github.com/example/den/issues/652",
    working: [], closed_at: now - 40 * 60_000, state_reason: "completed", events: [], questions: [], findings: [],
    pulls: [{ number: 653, state: "closed", url: url(653) }, { number: 654, state: "merged", url: url(654), diff: lines(64, 120) }],
  });
  of(621).pulls = [
    { number: 619, state: "closed", url: url(619) },
    { number: 622, state: "open", url: url(622), diff: lines(38, 15), non_default_base: HOME_LONG_BASE, all_green: true },
    { number: 624, state: "open", url: url(624), diff: many, non_default_base: "release-2.0" },
    { number: 625, state: "open", url: url(625) },
  ];
  return data;
}

/** 要約待ちの場面（#740）で、要約（digest）をまだ持たないメッセージの本文。一番上の den/デザイン の報告（#621）と、#618 でぶら下げた den の返事。 */
const PENDING_BODIES = ["PR #622 の見た目を撮って見ました。直す点はありません。", "ありがとう。PR を出したら知らせてください。"];
/** 要約待ちの場面の、メッセージ本体と結び付かない人格の talk の記録（届かずの通知）の文。 */
const UNLINKED_TEXT = "💻 polar にメッセージ（届かず）";

/**
 * 要約待ちの場面（#740）の内容。要約がまだないメッセージ本体の記録は、人格のログと同じ点 3 つの明滅だけを出し、送った側の見出し（summary）は出さない。
 * メッセージ本体と結び付かない人格の talk の記録（api の届かずの通知。タイムラインと api#88 の列）は要約が付かないので、記録の文を出す。
 */
export function homePendingData(now) {
  const data = { ...homeData(now), pages: true };
  // メッセージ本体の記録（送り主と宛先の人格を持つ）にして要約を外し、送った側の見出しを付ける（出さないことを確かめる）
  const pend = (e) => {
    if (e.kind !== "talk" || !PENDING_BODIES.includes(e.body)) return;
    delete e.digest;
    e.summary = "仮の見出し";
    e.from_persona = e.persona;
    e.to_persona = e.peer;
  };
  data.timeline.forEach(pend);
  for (const i of data.issues) i.events.forEach(pend);
  // メッセージ本体と結び付かない人格の talk の記録。api の段（9 分前と 12 分前の間）に入れ、api#88 の列にも結ぶ
  const unlinked = {
    seq: Math.max(...data.timeline.map((e) => e.seq)) + 1, at: now - 10 * MIN, kind: "talk", text: UNLINKED_TEXT, tags: ["talk"], persona: "api", persona_name: "api",
    direction: "sent", peer: "polar", peer_name: "polar",
  };
  data.timeline.unshift({ ...unlinked, repo: "api", issues: ["example/api#88"] });
  data.issues.find((i) => i.issue === 88).events.unshift(unlinked);
  return data;
}
