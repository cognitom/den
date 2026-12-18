// コンソールのホーム（#624。panel/home.js）を撮って確かめる。shots.mjs から呼ぶ。
// 見本（デザインキャンバスの「全体の動き（検討）」の Tl1〜Tl4）と同じ大きさで、明暗それぞれ撮る。画像は home-<明暗>-<幅>[-<場面>].png。
//   1440（Tl1。大きな画面の 1440×960、ドロワーを並べる）・883（Tl2。折りたたみ端末を開いた 883×727）・852（それを横に持った 852×883。#1286）・444（Tl3。閉じた 444×858 のタイムライン）・
//   444-swipe（#618 の列へ払っている途中）・444-issue（Tl4。下のスイッチで #621 の列に替えた所）・feed（どの幅も。絞り込みのメニューを開いた所）
// 人格の一覧とホームの内容（list_timeline・list_working_issues）は、ページの中の代用品の den（fake-den.mjs）に、ここの代用品が渡す。
import { fakeTransport } from "./fake-den.mjs";
import { pressedName } from "./press.mjs";
import { midSwipe } from "./swipe.mjs";

const MIN = 60_000;

/** 撮る大きさ。1440 は大きな画面（0.875 倍）、883・852・444 は折りたたみ端末（倍率 2.438）。 */
const SIZES = [
  { width: 1440, height: 960, options: { screen: { width: 1440, height: 960 }, deviceScaleFactor: 2 } },
  { width: 883, height: 727, options: { screen: { width: 883, height: 852 }, deviceScaleFactor: 2.438, hasTouch: true } },
  // 横に持った形の上下の帯の高さは測っていないので、帯を除く前の高さのまま
  { width: 852, height: 883, options: { screen: { width: 852, height: 883 }, deviceScaleFactor: 2.438, hasTouch: true } },
  { width: 444, height: 858, options: { screen: { width: 444, height: 970 }, deviceScaleFactor: 2.438, hasTouch: true } },
];
/** 1 列の下のスイッチで、鍵 key（"timeline" か "example/den#621" など）の列に替える。列の並び（#hone）が横に動いて、その列に止まるまで待つ。 */
async function tabTo(page, key) {
  await page.click(`#hswitch [data-home-tab="${key}"]`);
  await page.waitForFunction((key) => {
    const bar = document.getElementById("hone"), el = bar && [...bar.children].find((c) => c.dataset.homePane === key);
    return !!el && Math.abs(el.getBoundingClientRect().left - bar.getBoundingClientRect().left) < 1;
  }, key, { timeout: 5000 });
}
/**
 * 1 列の下のスイッチの issue のアイコンに重ねた丸。鍵（"key"。マージ権がオン、#1116）か、チェック（"ok"。オールグリーン、#1333）か、なし（""）。
 * 丸の位置・大きさ・縁が鍵の丸と同じで、色が鍵はアクセント、チェックは --ok であることも確かめ、違えば理由を値にする。
 */
function switchBadges(page) {
  return page.evaluate(() => {
    const probe = (v) => {
      const el = document.createElement("span");
      el.style.color = `var(${v})`;
      document.body.append(el);
      const c = getComputedStyle(el).color;
      el.remove();
      return c;
    };
    const color = { key: probe("--accent"), ok: probe("--ok") };
    return Object.fromEntries([...document.querySelectorAll("#hswitch [data-home-tab]")].filter((b) => b.dataset.homeTab !== "timeline").map((b) => {
      const marks = b.querySelectorAll(".hkey");
      if (!marks.length) return [b.dataset.homeTab, ""];
      if (marks.length > 1) return [b.dataset.homeTab, "丸が 2 つ"];
      const m = marks[0], s = getComputedStyle(m);
      const kind = m.querySelector('svg[data-icon="key"]') ? "key" : "ok";
      const r = m.getBoundingClientRect(), icon = m.parentElement.getBoundingClientRect();
      const z = document.documentElement.currentCSSZoom || 1;
      const place = [Math.round((r.right - icon.right) / z), Math.round((r.bottom - icon.bottom) / z), Math.round(r.width / z)].join(",");
      if (place !== "6,5,13") return [b.dataset.homeTab, `${kind} の丸の位置・大きさが違う: ${place}`];
      if (s.backgroundColor !== color[kind] || s.color !== "rgb(255, 255, 255)") return [b.dataset.homeTab, `${kind} の丸の色が違う: ${s.backgroundColor} ${s.color}`];
      return [b.dataset.homeTab, kind];
    }));
  });
}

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
  // 人格の質問（形は src/questions.ts の Question と同じ）。答えを待つものはオフラインの den/バグ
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
  // #621 のレビューの指摘（形は src/manager.ts の listFindings の rounds と同じ）。5 分前に記録した 1 回目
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
  const daemon = { ok: true, caffeinate: 5, max_online: 10, started_at: 1000, versions: { personas: 1 }, liaison: "running" };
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
      throw { code: "tool_error", message: `${tool} はホームの場面にない` };
    },
  });
}

/** 列（sel）の中の、レビューの指摘の回のカード。見出し、置いた位置（点線を除いて、列の何番目の行か）、形が PR の枠と同じか、指摘の行（指し方、マーク、バッジ、出どころ）。 */
function reviewOf(page, sel) {
  return page.evaluate((sel) => {
    const box = document.querySelector(sel);
    const feed = box?.querySelector(".hfeed");
    if (!feed) return null;
    const text = (el) => el?.textContent.replace(/\s+/g, " ").trim() ?? null;
    const rows = [...feed.children].filter((li) => !li.classList.contains("gline"));
    const round = feed.querySelector(".hrv"), card = round?.querySelector(".hrvb"), head = card?.querySelector(".hrvh");
    /** 枠の形（左端、幅、地、枠線、角丸）。 */
    const look = (el) => {
      if (!el) return null;
      const r = el.getBoundingClientRect(), s = getComputedStyle(el);
      return [Math.round(r.left), Math.round(r.width), s.backgroundColor, s.borderTopColor, s.borderTopWidth, s.borderRadius].join(" ");
    };
    return {
      head: text(head),
      bold: head ? Number(getComputedStyle(head).fontWeight) >= 600 : false,
      at: rows.indexOf(round),
      look: look(card),
      frame: look(box.querySelector(".hcard .hprs")),
      lone: card?.children.length === 1,
      rows: [...feed.querySelectorAll(".hfr")].map((r) => [text(r.querySelector(".frf")), r.querySelector(".fmk")?.className, text(r.querySelector(".fst")), text(r.querySelector(".hfo")), text(r.querySelector(".fwhy"))]),
      count: rows.length,
      recorded: feed.textContent.includes("指摘を 3 件記録"),
      inTimeline: !!document.querySelector("#tlStream")?.textContent.includes("指摘を 3 件記録"),
    };
  }, sel);
}

/** #621 の指摘の回を確かめる。初めの形と、状態を替えた後（マークとバッジだけが替わり、行は足さない）。 */
async function checkReview(page, sel, wrong) {
  const r = await reviewOf(page, sel);
  if (!r) return wrong.push(`#621 の列（${sel}）がない`);
  // 一番上の報告（たった今）の次、6 分より前の依頼の前（5 分前に記録した回）
  if (r.head !== "レビュー · PR #622 の 1 回目 · 3 件" || !r.bold || r.at !== 1) wrong.push(`指摘の回の見出しが違う: ${JSON.stringify([r.head, r.bold, r.at])}`);
  if (!r.look || r.look !== r.frame) wrong.push(`指摘の回のカードの形が PR の枠と違う: ${JSON.stringify([r.look, r.frame])}`);
  const want = [
    ["#622-a", "fmk accepted", "採用", "レビュースキル", null],
    ["#622-b", "fmk declined", "見送り", "🦊 den/サブ", "見送り: 選択肢が 1 つなら質問にしない"],
    ["#622-c", "fmk open", "未定", "cognitom", null],
  ];
  if (JSON.stringify(r.rows) !== JSON.stringify(want)) wrong.push(`指摘の行が違う: ${JSON.stringify(r.rows)}`);
  // 指摘を記録したときの記録は、issue の列では回の見出しで代えて出さない（1 列で issue を見ている間は、タイムラインを描かない）
  if (r.recorded) wrong.push("指摘を記録した出来事を issue の列に出している");
  if (sel !== "#hissue" && !r.inTimeline) wrong.push("指摘を記録した出来事をタイムラインから除いた");
  return r;
}

/** 状態が変わったら（set_finding。den は人格の一覧のリビジョンを上げる）、その場でマークとバッジを替える。行は足さない。撮った後に呼ぶ。 */
async function checkReviewChange(page, sel, before, wrong) {
  await page.evaluate(() => window.__homeBump((d) => {
    const f = d.issues.find((i) => i.issue === 621).findings[0].findings[2];
    f.state = "fixed";
    f.updated_at = Date.now();
  }, "personas"));
  await page.waitForFunction((sel) => document.querySelector(`${sel} .hfr[data-ref="#622-c"] .fmk`)?.classList.contains("fixed"), sel, { timeout: 8000 })
    .catch(() => wrong.push("指摘の状態が変わっても、印を替えない"));
  const r = await reviewOf(page, sel);
  if (JSON.stringify(r?.rows[2]) !== JSON.stringify(["#622-c", "fmk fixed", "直した", "cognitom", null])) wrong.push(`状態を替えた指摘の行が違う: ${JSON.stringify(r?.rows[2])}`);
  if (r?.count !== before.count || r?.at !== before.at) wrong.push(`状態を替えたら、行が増えたか動いた: ${JSON.stringify([before.count, before.at, r?.count, r?.at])}`);
}

/**
 * タイムラインから den の中のページへのリンク（#662）。文の中の番号は茶色の字（--accent、下線なし）で、受け持ちの人格のイシューの詳細へ
 * （PR #622 は #621 の PR なので受け持ちの den/サブ、#88 は api、repos.json にない other/lib#7 は GitHub を新しいタブで）。
 * issue・PR の記録の ↗ も den の中のページへ、push の ↗ は今までどおり。人格の名前はログへのリンクで、見た目はそのまま。
 * 番号・↗・名前を押すとそのアドレスへ移り、戻るでホームに戻る。
 */
async function checkLinks(page, wrong) {
  const got = await page.evaluate(() => {
    const s = document.getElementById("tlStream");
    const colorOf = (v) => {
      const probe = document.createElement("span");
      probe.style.color = `var(${v})`;
      s.append(probe);
      const c = getComputedStyle(probe).color;
      probe.remove();
      return c;
    };
    const accent = colorOf("--accent"), fg = colorOf("--fg");
    const links = [...s.querySelectorAll(".tlref")];
    const name = s.querySelector(".sep .bwho");
    // 字の大きさと行の高さは周りの文のまま
    const same = (a) => {
      const me = getComputedStyle(a), around = getComputedStyle(a.parentElement);
      return me.fontSize === around.fontSize && me.lineHeight === around.lineHeight && me.display === "inline";
    };
    return {
      links: [...new Set(links.map((a) => `${a.textContent} ${a.getAttribute("href")}${a.target ? ` ${a.target}` : ""}`))],
      look: links.length > 0 && links.every((a) => getComputedStyle(a).color === accent && getComputedStyle(a).textDecorationLine === "none" && same(a)),
      exts: [...s.querySelectorAll(".evrow .ext")].map((a) => `${a.closest(".evrow").querySelector(".evt").textContent} ${a.getAttribute("href")}${a.target ? ` ${a.target}` : ""}`),
      names: [...new Set([...s.querySelectorAll(".tlp")].map((a) => a.getAttribute("href")))].sort(),
      nameLook: name ? [name.tagName, getComputedStyle(name).color === fg || getComputedStyle(name).color, getComputedStyle(name).textDecorationLine] : null,
    };
  });
  const wantLinks = [
    `PR #622 ${issueUrl("den", 622)}`,
    `#618 ${issueUrl("den", 618)}`,
    `#88 ${issueUrl("api", 88)}`,
    "other/lib#7 https://github.com/other/lib/issues/7 _blank",
    // 列にない issue と PR も、den のリポジトリならイシューの画面
    `PR #91 ${issueUrl("api", 91)}`,
    `#5 ${issueUrl("api", 5)}`,
    `#621 ${issueUrl("den", 621)}`,
  ];
  for (const w of wantLinks) if (!got.links.includes(w)) wrong.push(`文の中の番号のリンクがない: ${w} / ${JSON.stringify(got.links)}`);
  if (!got.look) wrong.push("文の中の番号が茶色の字（下線なし、字の大きさと行の高さは周りの文のまま）でない");
  // 送り先の名前を押したときの地（影）が、送り先の行の中で切れない（名前を詰める要素の外に出る）
  const clip = await page.evaluate(() => {
    const a = document.querySelector("#tlStream > .tlto a.tlp");
    if (!a) return "送り先の名前のリンクがない";
    for (let el = a.parentElement; el && el.id !== "tlStream"; el = el.parentElement) if (getComputedStyle(el).overflow !== "visible") return `${el.className} が切る`;
    return null;
  });
  if (clip) wrong.push(`送り先の名前を押したときの地が切れる: ${clip}`);
  if (!got.exts.includes(`PR #622 を作成 ${issueUrl("den", 622)}`)) wrong.push(`PR の出来事の ↗ が den の中のページを開かない: ${JSON.stringify(got.exts)}`);
  if (!got.exts.includes("polar/618 に push https://github.com/example/den/tree/polar/618 _blank")) wrong.push(`push の ↗ が今までどおりでない: ${JSON.stringify(got.exts)}`);
  for (const id of ["den", "den--サブ", "den--デザイン", "api", "polar"]) if (!got.names.includes(memberUrl(id))) wrong.push(`人格の名前が ${id} の列を見せるメンバーの画面へのリンクでない: ${JSON.stringify(got.names)}`);
  if (got.names.some((h) => h.includes("session-"))) wrong.push(`den の外の送り主をリンクにした: ${JSON.stringify(got.names)}`);
  if (!got.nameLook || got.nameLook[0] !== "A" || got.nameLook[1] !== true || got.nameLook[2] !== "none") wrong.push(`段の見出しの名前の見た目が変わった: ${JSON.stringify(got.nameLook)}`);

  // 押して移り、戻るでホームに戻る
  const go = async (what, sel, path, query) => {
    await page.click(sel).catch(() => {});
    await page.waitForFunction(({ path, query }) => location.pathname === path && location.search.includes(query), { path, query }, { timeout: 5000 })
      .catch(async () => wrong.push(`${what}を押しても ${path}?${query} へ移らない: ${await page.evaluate(() => location.pathname + location.search)}`));
    await page.goBack();
    await page.waitForFunction(() => location.pathname === "/" && document.querySelector("#tlStream > li"), null, { timeout: 5000 })
      .catch(async () => wrong.push(`${what}から戻るでホームに戻らない: ${await page.evaluate(() => location.pathname + location.search)}`));
  };
  await go("吹き出しの PR #622 ", `#tlStream .tlref[href="${issueUrl("den", 622)}"] >> nth=0`, "/r/den", "view=issues&issue=622");
  await go("PR の出来事の ↗ ", `#tlStream .evrow .ext[href="${issueUrl("den", 622)}"] >> nth=0`, "/r/den", "view=issues&issue=622");
  await go("段の見出しの名前 ", `#tlStream .sep a.bwho[href="${memberUrl("den--デザイン")}"] >> nth=0`, "/r/den", "view=members");
}

/** ホームで、人格 id の記録 seq の詳細を開いたアドレス。 */
const recordUrl = ({ id, seq }) => `/?at=${seq}&of=${encodeURIComponent(id)}`;
/** 人格 id の列を見せるメンバーの画面と、リポジトリ repo の issue（か PR）n を選んだイシューの画面のアドレス（view-rail.js と同じ形）。 */
function memberUrl(id) {
  const repo = id.split("--")[0];
  return `/r/${repo}?view=members${id === repo ? "" : `&of=${encodeURIComponent(id)}`}`;
}
function issueUrl(repo, n) {
  return `/r/${repo}?view=issues&issue=${n}`;
}

/**
 * issue の列のリンク（#667）。#621 の列で、投稿と記録の行の文の中の番号はタイムラインと同じ茶色の字のリンク、
 * issue・PR の記録の ↗ は den の中のページ、送り主と宛先の人格の名前はメンバーのその人格の列へのリンク。
 * 列のバーとカードのタイトルと PR の行は、どれも #621 を選んだイシューの画面へのリンク（#683・#1197）。タイトルの見た目は前のまま、押したときに薄い地。
 * 番号・バー・タイトル・PR の行を押すと移り、戻るでホームの同じ列に戻る。
 */
async function checkColumnLinks(page, sel, wrong, shot) {
  // 送り主と宛先の名前を押したときの地が切れない。押した形を撮る（shot は画像の名前の頭）
  for (const [what, name, file] of [["送り主", ".hpm a.hpn", "from"], ["宛先", ".hpm a.to", "to"]]) {
    const bad = await pressedName(page, `${sel} ${name}`, `${shot}-press-${file}.png`);
    if (bad) wrong.push(`issue の列の${what}の名前を押したときの地: ${bad}`);
  }
  const got = await page.evaluate((sel) => {
    const s = document.querySelector(sel);
    if (!s) return null;
    const probe = document.createElement("span");
    probe.style.color = "var(--accent)";
    s.append(probe);
    const accent = getComputedStyle(probe).color;
    probe.remove();
    const links = [...s.querySelectorAll(".tlref")];
    const at = (a) => `${a.textContent} ${a.getAttribute("href")}${a.target ? ` ${a.target}` : ""}`;
    return {
      links: [...new Set(links.map(at))],
      look: links.length > 0 && links.every((a) => getComputedStyle(a).color === accent && getComputedStyle(a).textDecorationLine === "none" && getComputedStyle(a).fontSize === getComputedStyle(a.parentElement).fontSize),
      exts: [...s.querySelectorAll(".hp .ext, .hl .ext")].map((a) => `${a.closest(".hpx, .hl").textContent.trim()} ${a.getAttribute("href")}${a.target ? ` ${a.target}` : ""}`),
      from: [...new Set([...s.querySelectorAll(".hpm a.hpn")].map((a) => a.getAttribute("href")))].sort(),
      to: [...new Set([...s.querySelectorAll(".hpm a.to")].map((a) => a.getAttribute("href")))].sort(),
    };
  }, sel);
  if (!got) return wrong.push(`issue の列がない: ${sel}`);
  for (const w of [`PR #622 ${issueUrl("den", 622)}`, `#621 ${issueUrl("den", 621)}`]) {
    if (!got.links.includes(w)) wrong.push(`issue の列の文の中の番号のリンクがない: ${w} / ${JSON.stringify(got.links)}`);
  }
  if (!got.look) wrong.push("issue の列の文の中の番号が茶色の字（下線なし、字の大きさは周りの文のまま）でない");
  for (const w of [`PR #622 を作成 ${issueUrl("den", 622)}`, `issue #621 を立てました ${issueUrl("den", 621)}`]) {
    if (!got.exts.includes(w)) wrong.push(`issue の列の issue・PR の出来事の ↗ が den の中のページを開かない: ${w} / ${JSON.stringify(got.exts)}`);
  }
  for (const id of ["den--デザイン", "den--サブ", "polar"]) if (!got.from.includes(memberUrl(id))) wrong.push(`issue の列の送り主の名前が ${id} の列へのリンクでない: ${JSON.stringify(got.from)}`);
  if (!got.to.includes(memberUrl("den--サブ"))) wrong.push(`issue の列の宛先の名前がその人格の列へのリンクでない: ${JSON.stringify(got.to)}`);
  // バー・タイトル・PR の行（#683）。バーは、1 列ではページのバー（#hband）、2 列以上では列のバー（.hib）
  const band = sel === "#hissue" ? "#hband .hhead" : `${sel} .hib .hhead`;
  const heads = await page.evaluate(({ band, sel }) => {
    const at = (a) => (a ? `${a.tagName} ${a.getAttribute("href")}${a.target ? ` ${a.target}` : ""}` : null);
    const title = document.querySelector(`${sel} .hcard .htitle`);
    return {
      band: at(document.querySelector(band)),
      title: at(title),
      prs: [...document.querySelectorAll(`${sel} .hcard .hpr`)].map(at),
      // タイトルの色と下線は前のまま（カードの字の色）
      titleLook: title ? [getComputedStyle(title).color === getComputedStyle(title.parentElement).color, getComputedStyle(title).textDecorationLine] : null,
    };
  }, { band, sel });
  const issue621 = `A ${issueUrl("den", 621)}`;
  if (heads.band !== issue621) wrong.push(`issue の列の帯が #621 のイシューの詳細へのリンクでない: ${heads.band}`);
  if (heads.title !== issue621) wrong.push(`issue の列の題が #621 のイシューの詳細へのリンクでない: ${heads.title}`);
  if (JSON.stringify(heads.prs) !== JSON.stringify([issue621])) wrong.push(`issue の列の PR の行が #621 のイシューの詳細へのリンクでない: ${JSON.stringify(heads.prs)}`);
  if (!heads.titleLook || heads.titleLook[0] !== true || heads.titleLook[1] !== "none") wrong.push(`issue の列の題の見た目が変わった: ${JSON.stringify(heads.titleLook)}`);
  // バーとタイトルを押したときの薄い地が切れない。PR の行は枠の中が薄い地になる
  for (const [what, s, file] of [["帯", band, "band"], ["題", `${sel} .hcard .htitle`, "title"]]) {
    const bad = await pressedName(page, s, `${shot}-press-${file}.png`);
    if (bad) wrong.push(`issue の列の${what}を押したときの地: ${bad}`);
  }
  const prPress = await page.evaluate((sel) => {
    const a = document.querySelector(`${sel} .hcard a.hpr`);
    if (!a) return "PR の行がない";
    const probe = document.createElement("span");
    probe.style.background = "var(--surface-2)";
    a.append(probe);
    const want = getComputedStyle(probe).backgroundColor;
    probe.remove();
    return want;
  }, sel);
  {
    const el = await page.$(`${sel} .hcard a.hpr`);
    if (el) {
      await el.scrollIntoViewIfNeeded();
      const box = await el.boundingBox();
      await page.mouse.move(box.x + 20, box.y + box.height / 2);
      await page.mouse.down();
      await page.waitForTimeout(80);
      const bg = await el.evaluate((a) => (a.matches(":active") ? getComputedStyle(a).backgroundColor : null));
      await page.screenshot({ path: `${shot}-press-pr.png`, animations: "disabled" });
      await page.mouse.move(0, 0);
      await page.mouse.up();
      if (bg !== prPress) wrong.push(`issue の列の PR の行を押しても薄い地にならない: ${bg} / ${prPress}`);
    } else wrong.push("issue の列の PR の行がリンクでない");
  }
  // 押して移り、戻るでホームの同じ列に戻る（文の中の番号、バー、タイトル、PR の行）
  for (const [what, s, n] of [
    ["#621 ", `${sel} .tlref[href="${issueUrl("den", 621)}"] >> nth=0`, 621],
    ["帯", band, 621],
    ["題", `${sel} .hcard .htitle`, 621],
    ["PR の行", `${sel} .hcard a.hpr`, 621],
  ]) {
    await page.click(s).catch(() => {});
    await page.waitForFunction((to) => location.pathname + location.search === to, issueUrl("den", n), { timeout: 5000 })
      .catch(async () => wrong.push(`issue の列の${what}を押しても移らない: ${await page.evaluate(() => location.pathname + location.search)}`));
    await page.goBack();
    await page.waitForFunction((sel) => location.pathname === "/" && document.querySelector(`${sel} .hcard`), sel, { timeout: 5000 })
      .catch(async () => wrong.push(`issue の列の${what}から戻るでホームの列に戻らない: ${await page.evaluate(() => location.pathname + location.search)}`));
  }
}

/**
 * 最後に（ホームを離れるので）確かめる。#621 に、失敗した record_findings の記録（1 行で出す）と、返さなかった古い回（findings_more）を足す。
 * 一番古い回の下に「古い回はイシューの詳細で」を出し、押すと #621 を選んだイシューの画面へ移る。
 */
async function checkOlderRounds(page, width, wrong) {
  await page.evaluate(() => window.__homeBump((d) => {
    const i = d.issues.find((x) => x.issue === 621);
    const top = i.events[0];
    i.events.splice(1, 0, { ...top, seq: top.seq - 0.5, at: top.at - 1000, kind: "command", text: "指摘の記録に失敗", tags: ["claude"], tool: "mcp__plugin_den_den__record_findings", failed: 1, persona: "den--サブ", persona_name: "den/サブ" });
    // 返すのは 2 回目と 3 回目（1 回目は返さない）
    const second = structuredClone(i.findings[0]);
    i.findings[0].round = 3;
    i.findings.unshift({ ...second, round: 2, at: second.at - 60_000 });
    i.findings_more = true;
  }, "personas"));
  if (width <= 800) await tabTo(page, "example/den#621");
  const sel = width > 800 ? '.hiss[aria-label="den #621"]' : "#hissue";
  await page.waitForSelector(`${sel} .hfopen`, { timeout: 8000 }).catch(() => wrong.push("古い回があるのに「古い回はイシューの詳細で」を出さない"));
  const got = await page.evaluate((sel) => {
    const feed = document.querySelector(`${sel} .hfeed`);
    const rows = [...(feed?.children ?? [])];
    const fold = feed?.querySelector(".hfold");
    // 一番古い回（最後のカード）のすぐ後
    const lastRound = [...(feed?.querySelectorAll(".hrv") ?? [])].at(-1);
    return { failed: !!feed?.textContent.includes("指摘の記録に失敗"), fold: fold?.textContent.trim() ?? null, place: !!fold && lastRound?.nextElementSibling === fold, folds: feed?.querySelectorAll(".hfold").length ?? 0, n: rows.length };
  }, sel);
  if (!got.failed) wrong.push("失敗した record_findings の出来事を issue の列から除いた");
  if (got.fold !== "古い回はイシューの詳細で" || !got.place || got.folds !== 1) wrong.push(`「古い回はイシューの詳細で」の行が違う: ${JSON.stringify(got)}`);
  await page.click(`${sel} .hfopen`).catch(() => {});
  await page.waitForFunction((to) => location.pathname + location.search === to, issueUrl("den", 621), { timeout: 5000 })
    .catch(async () => wrong.push(`「古い回はイシューの詳細で」を押しても、#621 のイシューの詳細を開かない: ${await page.evaluate(() => location.pathname + location.search)}`));
}

/**
 * 2 列以上（#664）: 列の中（タイムラインと issue の列の .hscroll）を横に払っても（指で、指のない画面ではトラックパッドの横の回転で）、列の並び（.hcols）が横にスクロールする。
 * 縦は列の中で止め、端まで回しても列の並びとページへ抜けない。
 * @param {import('playwright').Page} page
 * @param {import('playwright').BrowserContext} context
 * @param {boolean} touch
 * @param {string[]} wrong
 */
async function checkColumnSwipe(page, context, touch, wrong) {
  const cdp = touch ? await context.newCDPSession(page) : null;
  const left = () => page.evaluate(() => document.getElementById("hcols").scrollLeft);
  const reset = () => page.evaluate(() => { document.getElementById("hcols").scrollLeft = 0; });
  /** 列の中のおおよそ真ん中（画面の座標。getBoundingClientRect は拡大の後の値なので、そのまま使う）。 */
  const point = (sel) => page.evaluate((s) => {
    const r = document.querySelector(s).getBoundingClientRect();
    return { x: Math.round(r.left + Math.min(r.width, 200) / 2), y: Math.round(r.top + r.height / 2) };
  }, sel);
  /** 列の並びの scrollLeft が止まるまで待つ（指で払った後の慣性を、次の確かめに残さない）。 */
  const settle = async () => {
    let last = await left();
    for (let i = 0; i < 40; i++) {
      await page.waitForTimeout(100);
      const now = await left();
      if (now === last) return;
      last = now;
    }
    wrong.push("指で払った後、列の並びのスクロールが止まらない");
  };
  const swipe = async ({ x, y }, dx, dy) => {
    await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] });
    for (let i = 1; i <= 10; i++) await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: x + (dx * i) / 10, y: y + (dy * i) / 10 }] });
    await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    await page.waitForTimeout(200);
    await settle();
  };
  const wheel = async ({ x, y }, dx, dy) => {
    await page.mouse.move(x, y);
    await page.mouse.wheel(dx, dy);
    await page.waitForTimeout(400);
  };
  // issue の列は、883 の幅でも初めから見える 1 つ目（タイムラインの右）で確かめる
  const cols = [["タイムライン", "#htl"], ["issue の列", ".hiss .hscroll"]];
  // 列が全部入る幅では、右に空の列を足して横にスクロールさせる（確かめた後に外す）
  await page.evaluate(() => {
    const box = document.getElementById("hcols");
    if (box.scrollWidth <= box.clientWidth) box.insertAdjacentHTML("beforeend", '<div class="__spare" style="flex: 0 0 600px"></div>');
  });
  // 列の中に広いもの（長い URL など）がある場合も確かめる。置いた広いものは確かめた後に外す
  const wide = (sel, on) => page.evaluate(([s, put]) => {
    const el = document.querySelector(s);
    if (put) el.insertAdjacentHTML("afterbegin", '<div class="__wide" style="width: 2000px; height: 1px"></div>');
    else el.querySelector(".__wide")?.remove();
  }, [sel, on]);
  for (const [name, sel] of cols) {
    for (const widen of [false, true]) {
      if (widen) await wide(sel, true);
      for (const [how, move] of touch ? [["指で払って", swipe], ["横に回して", wheel]] : [["横に回して", wheel]]) {
        await reset();
        const at = await point(sel);
        await move(at, how === "指で払って" ? -150 : 150, 0);
        if ((await left()) <= 0) wrong.push(`${name}の中を${how}も、列の並びが横にスクロールしない${widen ? "（列の中に広いものがあるとき）" : ""}`);
      }
      if (widen) await wide(sel, false);
    }
  }
  await reset();
  // 縦: 列の中は縦を止め（contain）、横は列の並びへ渡す（auto）。列の中は横にスクロールさせない
  const styles = await page.evaluate(() => [...document.querySelectorAll("#hcols .hscroll")].map((el) => { const s = getComputedStyle(el); return [s.overscrollBehaviorY, s.overscrollBehaviorX, s.overflowX]; }));
  if (!styles.length || styles.some((s) => JSON.stringify(s) !== JSON.stringify(["contain", "auto", "hidden"]))) wrong.push(`列の中の overscroll-behavior（縦・横）と overflow-x が違う: ${JSON.stringify(styles)}`);
  // タイムラインの中を下の端まで回し、さらに回しても、列の並びもページも動かない
  const at = await point("#htl");
  await page.evaluate(() => { const el = document.getElementById("htl"); el.scrollTop = el.scrollHeight; });
  if (touch) await swipe(at, 0, -300);
  await wheel(at, 0, 600);
  const out = await page.evaluate(() => ({ cols: [document.getElementById("hcols").scrollTop, document.getElementById("hcols").scrollLeft], page: [document.scrollingElement.scrollTop, scrollY] }));
  if (out.cols.some(Boolean) || out.page.some(Boolean)) wrong.push(`タイムラインの中の縦のスクロールが、端で外へ抜ける: ${JSON.stringify(out)}`);
  await page.evaluate(() => { document.getElementById("htl").scrollTop = 0; document.querySelector("#hcols > .__spare")?.remove(); });
  await cdp?.detach();
}

/**
 * ホームを撮る。1 つの大きさを 1 つの仕事にする（shots.mjs）。違う点があれば FAIL を出して false を返す。
 * @param {{ browser: import('playwright').Browser, origin: string, out: string, size: typeof HOME_SIZES[number] }} opts
 */
export async function homeShots({ browser, origin, out, size }) {
  const { width, height, options, colorScheme } = size;
  const context = await browser.newContext({ viewport: { width, height }, colorScheme, ...options });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const data = { ...homeData(Date.now()), pages: true };
  await page.addInitScript(fakeTransport);
  await page.addInitScript(homeStub, data);
  await page.goto(`${origin}/`, { waitUntil: "load" });
  const wrong = [];
  await page.waitForSelector("#tlStream > li", { timeout: 8000 }).catch(() => wrong.push("タイムラインが出ない"));
  await page.waitForSelector("#nav-home", { state: "attached" });
  // 4 件ずつ読ませるので、スクロールできない高さの間は続きを読み足す（初めの読み足しは失敗させ、間をおいて読み直す）。全部（13 件）読み終えるまで待つ
  await page.waitForFunction(() => document.querySelectorAll("#tlStream > li.sep").length >= 9 && !document.querySelector("#htl .hmore"), null, { timeout: 8000 })
    .catch(() => wrong.push("スクロールできない高さのまま、続きを読み足さない（読み足しに失敗した後に読み直さない？）"));
  if (!(await page.evaluate(() => window.__olderFailed))) wrong.push("読み足しを失敗させられなかった（続きを読み足していない）");
  await page.evaluate(() => document.fonts.ready);
  const shoot = async (suffix) => {
    await page.mouse.move(0, 0);
    await page.screenshot({ path: `${out}/${["home", colorScheme, width, suffix].filter(Boolean).join("-")}.png`, animations: "disabled" });
  };

  // 開いたのはホーム（アドレスは /）。変化の通知は id を付けずにつなぐ
  const opened = await page.evaluate(() => ({
    path: location.pathname,
    events: window.__calls.filter((c) => c.tool === "events").map((c) => c.input.id ?? null),
    reads: window.__calls.filter((c) => c.tool === "list_timeline" || c.tool === "list_working_issues").map((c) => c.tool),
    current: [...document.querySelectorAll(".nvrail [aria-current][id], .nvrow[aria-current]")].map((el) => el.id),
  }));
  if (opened.path !== "/") wrong.push(`アドレスが / でない: ${opened.path}`);
  if (!opened.events.length || opened.events.some((id) => id !== null)) wrong.push(`変化の知らせを id なしでつながない: ${JSON.stringify(opened.events)}`);
  if (!opened.reads.includes("list_timeline") || !opened.reads.includes("list_working_issues")) wrong.push(`ホームの中身を読まない: ${JSON.stringify(opened.reads)}`);
  if (opened.current.join() !== "nav-home") wrong.push(`レールで「ホーム」だけを選んだ形でない: ${opened.current.join()}`);

  // タイムライン: 新しいものが上、人格ごとの段。den と polar の会話は、最初の吹き出しの下に返事をぶら下げ（間の polar の push も中に）、最初の吹き出しの送り先は出さない
  const tl = await page.evaluate(() => {
    const items = [...document.querySelectorAll("#tlStream > li")];
    const text = (el) => el?.textContent.replace(/\s+/g, " ").trim() ?? null;
    const th = document.querySelector("#tlStream > .th");
    const stampOf = (li) => li.textContent.trim().split(" ").at(-1);
    return {
      // 点線の下で置き直した、同じ人の段は 1 つに数える（点線の位置は、撮った時刻で変わる）
      seps: items.filter((li) => li.classList.contains("sep")).map((li) => text(li.querySelector(".bwho"))).filter((who, i, all) => who !== all[i - 1]),
      // 点線。一番上には入れず、下には段が続く。刻み（時刻の最後の桁を除いた所）は重ならない
      lines: items.flatMap((li, i) => (li.classList.contains("gline") ? [{ i, next: items[i + 1]?.className, at: stampOf(li) }] : [])),
      // 段の名前は左に寄せる（点線の左端とそろえる）
      left: new Set([...document.querySelectorAll("#tlStream > .sep > .bwho, #tlStream > .gline")].map((el) => Math.round(el.getBoundingClientRect().left))).size,
      times: document.querySelectorAll("#tlStream :is(.btime, .rt), .hiss .hfeed .htm, #hissue .hfeed .htm").length,
      rules: items.filter((li) => parseFloat(getComputedStyle(li).borderTopWidth) || parseFloat(getComputedStyle(li).borderBottomWidth)).length,
      first: text(items[1]?.querySelector(".bub")),
      firstTo: text(items[2]?.classList.contains("tlto") ? items[2] : null),
      thread: th ? [...th.querySelectorAll(".rp")].map((rp) => [text(rp.querySelector(".rw")), rp.querySelectorAll(".bub").length, rp.querySelectorAll(".ev").length]) : null,
      threadPrev: th ? [th.previousElementSibling?.className, text(th.previousElementSibling)] : null,
      tags: document.querySelectorAll("#tlStream .iss").length,
      bubble: (() => { const b = document.querySelector("#tlStream > .msg .bub"); if (!b) return null; const s = getComputedStyle(b); return { tl: s.borderTopLeftRadius, bl: s.borderBottomLeftRadius, max: getComputedStyle(b.parentElement).maxWidth }; })(),
    };
  });
  const wantSeps = ["🦊den/デザイン", "🦊den", "🐧polar", "🦊den/サブ", "🐧polar", "🔌api", "🛟サポート", "🐧polar", "🦊den/サブ"];
  if (JSON.stringify(tl.seps) !== JSON.stringify(wantSeps)) wrong.push(`タイムラインの段が違う: ${JSON.stringify(tl.seps)}`);
  if (!tl.lines.length || tl.lines.some((l) => l.i === 0 || l.next !== "sep who" || !/^\d{1,2}:\d{2}$/.test(l.at)) || new Set(tl.lines.map((l) => l.at.slice(0, -1))).size !== tl.lines.length) wrong.push(`タイムラインの点線が違う: ${JSON.stringify(tl.lines)}`);
  if (tl.left !== 1) wrong.push("段の名前と点線の左端がそろわない");
  if (tl.times || tl.rules) wrong.push(`記録の間に、行ごとの時刻か横線が残っている: ${JSON.stringify([tl.times, tl.rules])}`);
  if (tl.first !== "PR #622 の見た目を撮って見ました。直す点はありません。") wrong.push(`一番上の吹き出しが違う（issue の札は付けない）: ${tl.first}`);
  if (tl.firstTo !== "→ 🦊 den/サブ · 報告") wrong.push(`送り先の行が違う: ${tl.firstTo}`);
  if (JSON.stringify(tl.thread) !== JSON.stringify([["🐧polar返事", 1, 1], ["🦊den返事", 1, 0]])) wrong.push(`ぶら下げた返事が違う: ${JSON.stringify(tl.thread)}`);
  if (tl.threadPrev?.[0] !== "msg tlmsg" || tl.threadPrev?.[1] !== "#618 の bun test が 2 件落ちています。見てもらえますか。") wrong.push(`返事は最初の吹き出し（送り先なし）の下にぶら下げる: ${JSON.stringify(tl.threadPrev)}`);
  // 吹き出しと記録の行には issue のバッジを付けない
  if (tl.tags !== 0) wrong.push(`タイムラインに issue の札が出ている: ${tl.tags}`);
  // パスの書き込み（#788）: パスを頭の側から「…」で切り（右端のファイル名を見せる）、「に書き込んだ」は切らずに行の中に収める。幅が足りればパス全体
  const path = await page.evaluate(() => {
    const evt = document.querySelector("#tlStream .evt.evpath");
    if (!evt) return null;
    const p = evt.querySelector(".evp").getBoundingClientRect();
    const v = evt.querySelector(".evv").getBoundingClientRect();
    const e = evt.getBoundingClientRect();
    const bdi = evt.querySelector(".evp bdi").getBoundingClientRect();
    const cut = evt.querySelector(".evp").scrollWidth > evt.querySelector(".evp").clientWidth;
    return { text: evt.textContent, cut, verb: v.width > 0 && v.right <= e.right + 0.5 && v.left >= p.right - 0.5, head: !cut || (Math.abs(bdi.right - p.right) < 1 && bdi.left < p.left) };
  });
  if (!path || path.text !== "~/.config/den/memory/den/no-delivery-caveat.md に書き込んだ" || !path.verb || !path.head) wrong.push(`パスの書き込みの切り方が違う: ${JSON.stringify(path)}`);
  if (!tl.bubble || tl.bubble.tl !== "6px" || tl.bubble.bl !== "16px" || tl.bubble.max !== "96%") wrong.push(`吹き出しの形が違う（左上をとがらせ、幅の上限は 96%）: ${JSON.stringify(tl.bubble)}`);

  if (width > 800) {
    // 2 列以上: タイムラインは 460px、issue の列は 330px で、リポジトリ、番号の順。画面の幅にはそろえず、横にスクロールする
    const cols = await page.evaluate(() => {
      const box = document.getElementById("hcols");
      return {
        widths: [...box.children].map((c) => Math.round(c.getBoundingClientRect().width / (document.documentElement.currentCSSZoom || 1))),
        heads: [...box.querySelectorAll(".hiss .hib")].map((h) => h.textContent.replace(/\s+/g, " ").trim()),
        scrolls: box.scrollWidth > box.clientWidth,
        beside: document.documentElement.matches(".den-dock:not(.den-thin)"),
        feed: [...box.querySelectorAll(".hiss")].map((c) => !!c.querySelector("#feedPick")),
        band: !!box.querySelector(".htl #feedPick"),
        bandH: Math.round(box.querySelector(".hiss .hib").getBoundingClientRect().height / (document.documentElement.currentCSSZoom || 1)),
        cards: [...box.querySelectorAll(".hiss .hcard")].map((c) => [c.querySelector(".howner")?.textContent, [...c.querySelectorAll(".hpr")].map((p) => p.textContent.replace(/\s+/g, " ").trim())]),
        posts: [...box.querySelectorAll(".hiss")].map((c) => [c.querySelectorAll(".hp").length, c.querySelectorAll(".hl").length]),
      };
    });
    if (JSON.stringify(cols.widths) !== JSON.stringify([460, 330, 330, 330])) wrong.push(`列の幅が違う: ${JSON.stringify(cols.widths)}`);
    if (JSON.stringify(cols.heads) !== JSON.stringify(["🦊 den#618", "🦊 den#621", "🔌 api#88"])) wrong.push(`issue の列の帯が違う: ${JSON.stringify(cols.heads)}`);
    // 1440 ではレールの右に全部の列（1450px）が入る。リポジトリの一覧を固定して並べているとき（初めの形。#1292）は入らず、横にスクロールする
    if (cols.scrolls !== (width < 1440 || cols.beside)) wrong.push(`列の並びの横のスクロールが違う: ${cols.scrolls}`);
    if (!cols.band || cols.feed.some(Boolean)) wrong.push("絞り込みはタイムラインの列の帯だけに置く");
    if (cols.bandH !== 68) wrong.push(`issue の列の帯が 68px でない: ${cols.bandH}`);
    // バーの下の線は、タイムラインのバー、issue の列のバー、（並べているときは）ドロワーの見出しでそろう
    const lines = await page.evaluate(() => [document.getElementById("hband"), document.querySelector(".hiss .hib"), document.querySelector("html.den-dock .dhead")].filter(Boolean).map((el) => Math.round(el.getBoundingClientRect().bottom)));
    if (new Set(lines).size !== 1) wrong.push(`帯の下の線がそろわない: ${JSON.stringify(lines)}`);
    // open の PR には状態のバッジを出さない
    const wantCards = [["オーナー 🦊 den", ["PR はまだ"]], ["オーナー 🦊 den/サブ", ["PR #622"]], ["オーナー 🔌 api", ["PR #90"]]];
    if (JSON.stringify(cols.cards) !== JSON.stringify(wantCards)) wrong.push(`issue のカードが違う: ${JSON.stringify(cols.cards)}`);
    if (JSON.stringify(cols.posts) !== JSON.stringify([[4, 4], [4, 3], [2, 2]])) wrong.push(`issue の列の投稿と 1 行の数が違う: ${JSON.stringify(cols.posts)}`);
    const sel621 = '.hiss[aria-label="den #621"]';
    const review = await checkReview(page, sel621, wrong);
    // 指摘のなかった回は、件数の所を「指摘なし」にした見出しだけ（行は足さない）
    const zero = await reviewOf(page, '.hiss[aria-label="api #88"]');
    if (zero?.head !== "レビュー · PR #90 の 1 回目 · 指摘なし" || !zero.lone || zero.look !== zero.frame || zero.rows.length !== 0) wrong.push(`指摘のなかった回が違う: ${JSON.stringify([zero?.head, zero?.rows])}`);
    await shoot();
    if (review) await checkReviewChange(page, sel621, review, wrong);
    await checkColumnLinks(page, sel621, wrong, `${out}/home-${colorScheme}-${width}`);
    // 絞り込みはタイムラインにだけ効く（「選択解除」では吹き出しを出さない。issue の列はそのまま）
    const before = await page.evaluate(() => [document.querySelectorAll("#tlStream .msg").length, document.querySelectorAll(".hiss .hp, .hiss .hl").length]);
    await page.click("#feedPick");
    const items = await page.$$eval("#feedMenu [role^=menuitem], #feedMenu [role=separator]", (els) => els.map((el) => el.textContent.trim() || "-").slice(0, 4).join());
    if (items !== "選択解除,全選択,-,important") wrong.push(`絞り込みのメニューの並びが違う: ${items}`);
    await shoot("feed");
    await page.click("#feedNone");
    await page.keyboard.press("Escape");
    const after = await page.evaluate(() => [document.querySelectorAll("#tlStream .msg").length, document.querySelectorAll(".hiss .hp, .hiss .hl").length]);
    if (!(before[0] > 0 && after[0] === 0) || before[1] !== after[1]) wrong.push(`絞り込みがタイムラインだけに効かない: ${JSON.stringify([before, after])}`);
    await page.click("#feedPick");
    await page.click("#feedAll");
    await page.keyboard.press("Escape");
    await checkColumnSwipe(page, context, !!options.hasTouch, wrong);
  } else {
    // 1 列: 下のスイッチで切り替える。初めはタイムライン、issue を見ているときはバーに issue を出し、絞り込みは出さない
    const sw = () => page.evaluate(() => {
      const bar = document.getElementById("hswitch");
      const on = bar?.querySelector('[aria-selected="true"]');
      const r = on?.getBoundingClientRect(), b = bar?.getBoundingClientRect();
      return {
        tabs: bar ? [...bar.querySelectorAll("button")].map((x) => x.textContent.replace(/\s+/g, " ").trim()) : null,
        on: on?.textContent.replace(/\s+/g, " ").trim() ?? null,
        visible: !!r && r.left >= b.left - 1 && r.right <= b.right + 1,
        scrolls: !!bar && bar.scrollWidth > bar.clientWidth,
        band: document.getElementById("hband")?.textContent.replace(/\s+/g, " ").trim() ?? null,
        feed: !!document.querySelector("#hband #feedPick"),
        overflow: document.documentElement.scrollWidth > document.documentElement.clientWidth,
      };
    });
    const s1 = await sw();
    if (JSON.stringify(s1.tabs) !== JSON.stringify(["タイムライン", "den #618", "den #621", "api #88"])) wrong.push(`スイッチの並びが違う: ${JSON.stringify(s1.tabs)}`);
    if (s1.on !== "タイムライン" || !s1.feed || !s1.band?.startsWith("ホーム")) wrong.push(`初めはタイムライン（帯にホームと絞り込み）でない: ${JSON.stringify(s1)}`);
    if (!s1.scrolls) wrong.push("スイッチが横にスクロールしない（入りきる幅）");
    if (s1.overflow) wrong.push("ページが横にはみ出す");
    // 1 列の列の中は縦を止め、横の動きは列の並び（#hone）へ渡す。並びは横を止める（横の動きが根元まで抜けて、トラックパッドで履歴の戻る・進むにならないように。#664・#1255）
    const one = await page.evaluate(() => {
      const el = document.querySelector(".hsec > .hscroll"), bar = document.getElementById("hone");
      if (!el || !bar) return null;
      const s = getComputedStyle(el);
      return [s.overscrollBehaviorY, s.overscrollBehaviorX, s.overflowX, getComputedStyle(bar).overscrollBehaviorX];
    });
    if (JSON.stringify(one) !== JSON.stringify(["contain", "auto", "hidden", "contain"])) wrong.push(`1 列の列の中の overscroll-behavior（縦・横）と overflow-x、並びの overscroll-behavior（横）が違う: ${JSON.stringify(one)}`);
    await shoot();
    await page.click("#feedPick");
    await shoot("feed");
    await page.keyboard.press("Escape");
    // 払っている途中。タイムラインと #618 の列の間に 10px の地（#1273）
    await midSwipe(page, "#hone", () => shoot("swipe"), wrong);
    await page.evaluate(() => { document.getElementById("hswitch").scrollLeft = 1000; });
    await tabTo(page, "example/den#621");
    await page.waitForSelector("#hissue .hcard");
    const s2 = await sw();
    if (s2.on !== "den #621" || s2.feed || s2.band !== "🦊 den#621") wrong.push(`#621 に替えた帯が違う（issue を出し、絞り込みは出さない）: ${JSON.stringify(s2)}`);
    if (!s2.visible) wrong.push("選んだスイッチが見える所にない");
    const review = await checkReview(page, "#hissue", wrong);
    await shoot("issue");
    if (review) await checkReviewChange(page, "#hissue", review, wrong);
    await checkColumnLinks(page, "#hissue", wrong, `${out}/home-${colorScheme}-${width}`);
    // issue の並びが変わったら（前に issue が増えた）、選んだ列が見える所までスクロールし直す
    await page.evaluate(() => {
      document.getElementById("hswitch").scrollLeft = 0;
      window.__homeBump((d) => {
        const extra = (n) => ({ ...structuredClone(d.issues[0]), repo: "aaa", repo_full: "example/aaa", issue: n, url: `https://github.com/example/aaa/issues/${n}`, events: [] });
        d.issues.unshift(extra(1), extra(2), extra(3));
      });
    });
    await page.waitForFunction(() => document.querySelectorAll("#hswitch button").length === 7, null, { timeout: 8000 }).catch(() => wrong.push("issue が増えてもスイッチを描き直さない"));
    const s3 = await sw();
    if (s3.on !== "den #621" || !s3.visible) wrong.push(`issue の並びが変わった後に、選んだスイッチが見える所にない: ${JSON.stringify(s3)}`);
  }

  // リビジョンが変わったら、一番新しいページを読んで新しい記録を前に足す（読み足した古い分は捨てない）。読み直しは 3 秒に 1 回まで
  const reads = () => page.evaluate(() => window.__calls.filter((c) => c.tool === "list_timeline" && c.input.before === undefined).length);
  const n0 = await reads();
  const bump = (i) => page.evaluate((i) => window.__homeBump((d) => {
    const top = d.timeline[0];
    d.timeline.unshift({ ...top, seq: top.seq + 1, at: Date.now(), kind: "den", text: `新しい出来事 ${i}`, tags: ["den"], issues: [], persona: "den", persona_name: "den", repo: "den" });
  }), i);
  await tabTo(page, "timeline").catch(() => {});
  await bump(1);
  await page.waitForFunction(() => document.querySelector("#tlStream")?.textContent.includes("新しい出来事 1"), null, { timeout: 5000 }).catch(() => wrong.push("版が変わっても、新しい出来事を読まない"));
  await bump(2);
  await bump(3);
  await page.waitForTimeout(800);
  const n1 = await reads();
  if (n1 - n0 !== 1) wrong.push(`版が続けて変わったときに、3 秒の間に何度も読み直す: ${n1 - n0} 回`);
  await page.waitForFunction(() => document.querySelector("#tlStream")?.textContent.includes("新しい出来事 3"), null, { timeout: 6000 }).catch(() => wrong.push("間をおいた後に、まとめて読み直さない"));
  const kept = await page.evaluate(() => ({ seps: document.querySelectorAll("#tlStream > li.sep").length, top: document.querySelector("#tlStream > li.ev")?.textContent.trim(), oldest: !!document.querySelector("#tlStream")?.textContent.includes("#621 の PR #622 の見た目のレビュー") }));
  if (!kept.oldest) wrong.push("版が変わって読み直したら、読み足した古い出来事を捨てた");
  if (kept.top !== "新しい出来事 3") wrong.push(`新しい出来事が一番上にない: ${kept.top}`);
  await checkFresh(page, wrong, shoot);
  // 人格がオフラインになっても、その記録は消さない。オンラインの人格が増えても、一番新しいページから読み直さない（den はオンラインかによらず記録を返す）
  const n2 = await reads();
  await page.evaluate(() => window.__homeBump((d) => {
    d.personas.find((p) => p.id === "api").state = "offline";
    d.personas.find((p) => p.id === "den--バグ").state = "online";
    const top = d.timeline[0];
    d.timeline.unshift({ ...top, seq: top.seq + 1, at: Date.now(), kind: "den", text: "バグがオンになった", tags: ["den"], issues: [], persona: "den--バグ", persona_name: "den/バグ", repo: "den" });
  }));
  await page.waitForFunction(() => document.querySelector("#tlStream")?.textContent.includes("バグがオンになった"), null, { timeout: 8000 })
    .catch(() => wrong.push("版が変わっても、新しい出来事を読まない"));
  await page.waitForTimeout(400);
  const offline = await page.evaluate(() => ({ text: document.querySelector("#tlStream")?.textContent ?? "" }));
  if (!offline.text.includes("npm run build") || !offline.text.includes("#88 の祝日の表を 2027 年分まで足しました。")) wrong.push("オフラインになった人格の出来事をタイムラインから消した");
  if (!offline.text.includes("#621 の PR #622 の見た目のレビュー")) wrong.push("オンラインの人格が増えたら、読み足した古い出来事を捨てた（一番新しいページから読み直した）");
  if ((await reads()) - n2 !== 1) wrong.push(`オンラインの人格が増えたときの読み直しの数が違う: ${(await reads()) - n2} 回`);
  await checkLinks(page, wrong);
  await checkOlderRounds(page, width, wrong);
  if (errors.length) wrong.push(`ページのエラー: ${errors.join(" / ")}`);
  await context.close();
  const name = `home-${colorScheme}-${width}`;
  if (wrong.length) console.log(`FAIL ${name}\n  ${wrong.join("\n  ")}`);
  else console.log(`ok   ${name}`);
  return !wrong.length;
}

/**
 * 新しい記録のバッジ（#1047）。一番上で届いた記録ではバッジを出さない。一番上から離れた後に記録の行 2 つと吹き出し 1 つが届いたら、
 * バーのすぐ下、タイムラインの列の中央に「新しい記録 3」を出して撮る（fresh）。押すと一番上へ移り、バッジを消す。
 */
async function checkFresh(page, wrong, shoot) {
  const pill = () => page.evaluate(() => {
    const p = document.querySelector("#view .hfresh .freshpill");
    if (!p) return null;
    const r = p.getBoundingClientRect(), col = (document.querySelector(".hc.htl") ?? document.querySelector(".hsec")).getBoundingClientRect(), band = document.getElementById("hband").getBoundingClientRect();
    const z = document.documentElement.currentCSSZoom || 1;
    return { text: p.textContent.replace(/\s+/g, " ").trim(), n: p.querySelector(".tn")?.textContent ?? null, center: Math.round(((r.left + r.right) / 2 - (col.left + col.right) / 2) / z), below: Math.round((r.top - band.bottom) / z), up: !!p.querySelector("svg path[d^='M8 13']") };
  });
  if (await pill()) wrong.push("一番上にいるのに、新しい記録のバッジが出ている");
  // 一番上から下げる。記録はもう全部読んであり（続きなし）、下げても古い記録を読み足さないことを前後で確かめる
  const older = () => page.evaluate(() => window.__calls.filter((c) => c.tool === "list_timeline" && c.input.before !== undefined).length);
  const older0 = await older();
  if (await page.$("#htl .hmore")) wrong.push("下げる前に、まだ古い記録の続きがある（下げると読み足しうる）");
  const down = await page.evaluate(() => {
    const el = document.getElementById("htl");
    el.scrollTop = 320;
    return el.scrollTop;
  });
  if (down < 40) wrong.push(`タイムラインを一番上から下げられない: ${down}px`);
  await page.waitForTimeout(3200);
  await page.evaluate(() => window.__homeBump((d) => {
    const top = d.timeline[0];
    const talk = d.timeline.find((e) => e.kind === "talk" && e.direction === "sent");
    const at = Date.now();
    d.timeline.unshift(
      { ...talk, seq: top.seq + 3, at, msg_hash: "hfresh", body: "見本を撮り直しました。", digest: "見本を撮り直しました。" },
      { ...top, seq: top.seq + 2, at: at - 1000, kind: "den", text: "新しい出来事 5", tags: ["den"], issues: [], persona: "den", persona_name: "den", repo: "den" },
      { ...top, seq: top.seq + 1, at: at - 2000, kind: "den", text: "新しい出来事 4", tags: ["den"], issues: [], persona: "den", persona_name: "den", repo: "den" },
    );
  }));
  await page.waitForSelector("#view .hfresh .freshpill", { timeout: 8000 }).catch(() => {});
  const p = await pill();
  if (!p) wrong.push("一番上から離れた後に記録が届いても、新しい記録のバッジが出ない");
  else {
    if (p.text !== "新しい記録 3" || p.n !== "3") wrong.push(`新しい記録のバッジの数が違う（記録の行 2 つと吹き出し 1 つ）: ${p.text}`);
    if (Math.abs(p.center) > 1) wrong.push(`新しい記録のバッジがタイムラインの列の中央にない: ${p.center}px`);
    if (p.below !== 12) wrong.push(`新しい記録のバッジがバーの 12px 下にない: ${p.below}px`);
    if (!p.up) wrong.push("新しい記録のバッジの矢印が上向きでない");
  }
  if ((await older()) !== older0) wrong.push("下げたときに古い記録を読み足した（撮る場面が変わる）");
  await shoot("fresh");
  // メンバーへ移っている間に届いた記録も、戻って読んでいた位置に戻ったら数える
  await page.evaluate(() => document.getElementById("nav-members").click());
  await page.waitForFunction(() => location.pathname !== "/", null, { timeout: 5000 }).catch(() => wrong.push("レールの「担当」で移れない"));
  await page.evaluate(() => window.__homeBump((d) => {
    const top = d.timeline[0];
    d.timeline.unshift({ ...top, seq: top.seq + 1, at: Date.now(), kind: "den", text: "新しい出来事 6", tags: ["den"], issues: [], persona: "den", persona_name: "den", repo: "den" });
  }));
  await page.goBack();
  await page.waitForFunction(() => document.querySelector("#view .hfresh .freshpill .tn")?.textContent === "4", null, { timeout: 8000 })
    .catch(async () => wrong.push(`メンバーから戻ったら、離れている間に届いた記録を数えない: ${(await pill())?.text ?? "バッジなし"}`));
  await page.click("#view .hfresh .freshpill").catch(() => {});
  await page.waitForFunction(() => document.getElementById("htl")?.scrollTop === 0 && !document.querySelector("#view .hfresh"), null, { timeout: 5000 })
    .catch(() => wrong.push("新しい記録のバッジを押しても、一番上へ移ってバッジを消さない"));
}

/**
 * ホームのタイムラインと issue の列の記録を押すと、ホームのまま、押した記録を中心に詳細を開く（#696・#1190。view-record.js）。
 * 押す前のホーム（open-before）、タイムラインの記録から開いた詳細（open-detail）、issue の列のログから開いた詳細（open-issue）、戻った後のホーム（open-back）を撮る。1440px は固定した形（open-pin）も撮る。
 * 1 列は詳細を全面に、列を並べる幅は右に重ねて開く。開けても、違うリポジトリの記録に替えても、閉じても、列のスクロールの位置は動かない。
 * 吹き出しは話した側の人格の記録として開く。押したときの地は --surface-2。
 */
export async function homeOpen({ browser, origin, out, size }) {
  const { width, height, options, colorScheme } = size;
  const context = await browser.newContext({ viewport: { width, height }, colorScheme, ...options });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const data = { ...homeData(Date.now()), pages: true };
  await page.addInitScript(fakeTransport);
  await page.addInitScript(homeStub, data);
  await page.goto(`${origin}/`, { waitUntil: "load" });
  const wrong = [];
  const one = width < 800;
  await page.waitForFunction(() => document.querySelectorAll("#tlStream > li.sep").length >= 9 && !document.querySelector("#htl .hmore"), null, { timeout: 8000 })
    .catch(() => wrong.push("タイムラインを読み終えない"));
  await page.evaluate(() => document.fonts.ready);
  const shoot = async (suffix) => {
    await page.mouse.move(0, 0);
    await page.waitForTimeout(150);
    await page.screenshot({ path: `${out}/${["home-open", colorScheme, width, suffix].join("-")}.png`, animations: "disabled" });
  };

  // 押す行は、タイムラインの一番下の記録の行（polar の「panel/questions.js」）。見える所の真ん中までタイムラインをスクロールする
  const target = await page.evaluate(() => {
    const btn = [...document.querySelectorAll("#tlStream > li.ev button.evopen[data-tl-open]")].at(-1);
    if (!btn) return null;
    btn.scrollIntoView({ block: "center" });
    return { id: btn.dataset.tlOpen, seq: Number(btn.dataset.tlSeq), k: btn.closest("li").dataset.k };
  });
  if (!target) {
    wrong.push("タイムラインに押せる出来事の行（button.evopen[data-tl-open]）がない");
  } else {
    const sel = `#tlStream > li[data-k="${target.k}"] button.evopen`;
    const where = () => page.evaluate((k) => {
      const el = document.getElementById("htl");
      const li = document.querySelector(`#tlStream > li[data-k="${k}"]`);
      return el && li ? { top: el.scrollTop, y: Math.round(li.getBoundingClientRect().top - el.getBoundingClientRect().top), scrolls: el.scrollHeight > el.clientHeight } : null;
    }, target.k);
    await page.waitForTimeout(100);
    const before = await where();
    if (before?.scrolls && before.top <= 0) wrong.push("押す行の所までタイムラインをスクロールできない");
    await shoot("before");

    // 押したときの地は --surface-2
    const look = await page.evaluate((sel) => {
      const row = document.querySelector(sel)?.closest(".evrow");
      if (!row) return null;
      const probe = document.createElement("span");
      probe.style.background = "var(--surface-2)";
      row.append(probe);
      const want = getComputedStyle(probe).backgroundColor;
      probe.remove();
      return want;
    }, sel);
    await page.hover(sel);
    const got = await page.evaluate((sel) => { const r = document.querySelector(sel)?.closest(".evrow"); return r ? getComputedStyle(r).backgroundColor : null; }, sel);
    if (!look || got !== look) wrong.push(`押したときの行の地が違う:${got} / ${look}`);
    await page.mouse.move(0, 0);

    /** 記録 seq の詳細を開いたか。見出しは「🦊 den/デザイン」の形の名前。列を並べる幅では、押した行に色が付く。 */
    const opened = async (what, to) => {
      const url = recordUrl(to);
      await page.waitForFunction((want) => location.pathname + location.search === want, url, { timeout: 5000 })
        .catch(async () => wrong.push(`${what}: 押しても ${url} にならない: ${await page.evaluate(() => location.pathname + location.search)}`));
      await page.waitForSelector(`#record #zoomScroll li.zi.sel[data-seq="${to.seq}"]`, { timeout: 5000 }).catch(() => wrong.push(`${what}: 押した出来事を詳細の中心（印）にしない`));
      const now = await page.evaluate(() => ({
        name: document.querySelector("#record .rcname")?.textContent, pin: !!document.getElementById("recordPin"), tabs: !!document.getElementById("hswitch"),
        picked: [...document.querySelectorAll("#homeBody .picked")].map((x) => Number(x.dataset.tlSeq ?? x.closest("[data-record]").dataset.recordSeq)),
      }));
      const name = `${data.personas.find((p) => p.id === to.id).emoji} ${to.id.replace("--", "/")}`;
      if (now.name !== name || now.pin !== (width === 1440) || now.tabs) wrong.push(`${what}: 見出しの名前（${name}）か、ピンか、下のスイッチの出し方が違う: ${JSON.stringify(now)}`);
      if (!now.picked.length || now.picked.some((seq) => seq !== to.seq)) wrong.push(`${what}: 色の付いた行が押した記録でない: ${JSON.stringify(now.picked)}`);
    };
    /** 行を押して、押した記録を中心に詳細を開く。 */
    const open = async (what) => {
      await page.click(sel);
      await opened(what, target);
      await page.waitForTimeout(300);
      return page.evaluate((seq) => {
        const z = document.getElementById("zoomScroll");
        const r = z?.querySelector(`li.zi.sel[data-seq="${seq}"]`)?.getBoundingClientRect(), b = z?.getBoundingClientRect();
        return { full: !!document.querySelector("#record.full"), inView: !!r && r.top >= b.top - 1 && r.bottom <= b.bottom + 1 };
      }, target.seq);
    };
    /** タイムラインが読んでいた位置のままか。 */
    const kept = async (what) => {
      const now = await where();
      if (!now || !before || Math.abs(now.top - before.top) > 1 || Math.abs(now.y - before.y) > 1) wrong.push(`${what}: タイムラインの位置が動いた: ${JSON.stringify([before, now])}`);
    };
    /** 詳細を閉じて、ホームの読んでいた位置のままか。 */
    const closed = async (what) => {
      await page.waitForFunction(() => location.pathname + location.search === "/" && !document.getElementById("record"), null, { timeout: 5000 })
        .catch(async () => wrong.push(`${what}: 詳細を閉じたホームにならない: ${await page.evaluate(() => location.pathname + location.search)}`));
      await page.waitForTimeout(200);
      if (await page.$("#homeBody .picked")) wrong.push(`${what}: 押した行の色が残る`);
    };

    const d1 = await open("行");
    if (d1.full !== one) wrong.push(`詳細の出し方が違う（1 列は全面、ほかは重ねる）: ${JSON.stringify(d1)}`);
    if (!d1.inView) wrong.push("押した出来事が詳細の見える所にない");
    await kept("詳細を開いた");
    const box = await page.locator("#record").boundingBox();
    if (one ? box.x !== 0 || box.y !== 0 || box.width !== width || box.height !== height : Math.abs(box.x + box.width - width) > 1) wrong.push(`詳細の置き場所が違う（1 列は全面、ほかは右端）: ${JSON.stringify(box)}`);
    await shoot("detail");
    await page.goBack();
    await closed("ブラウザの戻る");
    await kept("ブラウザの戻る");
    await shoot("back");
    await page.goForward();
    await opened("進む", target);
    await kept("進む");

    if (!one) {
      // 違うリポジトリの記録を続けて押すと、詳細だけを替える。固定しても外しても、列は縦にも横にも動かない。重ねた詳細に隠れない左端を押す
      await page.evaluate(() => { document.querySelectorAll(".hiss .hscroll").forEach((el) => { el.scrollTop = 40; }); });
      const spots = () => page.evaluate(() => [...document.querySelectorAll("#hcols, #hcols .hscroll")].map((el) => [el.scrollLeft, el.scrollTop].map(Math.round)).join(" "));
      const was = await spots();
      const other = await page.evaluate((id) => {
        const view = document.getElementById("htl").getBoundingClientRect();
        const el = [...document.querySelectorAll("#tlStream [data-tl-open]")].find((x) => { const r = x.getBoundingClientRect(); return x.dataset.tlOpen.split("--")[0] !== id.split("--")[0] && r.top > view.top + 20 && r.bottom < view.bottom - 20; });
        return el ? { id: el.dataset.tlOpen, seq: Number(el.dataset.tlSeq) } : null;
      }, target.id);
      if (!other) wrong.push("見える所に、ほかのリポジトリの記録がない");
      else {
        await page.evaluate(() => { window.__same = document.getElementById("record"); });
        const steps = await page.evaluate(() => history.length);
        await page.locator(`#tlStream [data-tl-seq="${other.seq}"]`).click({ position: { x: 4, y: 8 } });
        await opened("ほかのリポジトリの記録", other);
        if (!(await page.evaluate((n) => window.__same === document.getElementById("record") && history.length === n, steps))) wrong.push("ほかの記録を押すと、詳細の要素を作り直すか、履歴に積む");
        if (await page.$("#recordPin")) {
          await page.click("#recordPin");
          await page.waitForSelector("#record.pin");
          await page.waitForTimeout(200);
          const side = await page.evaluate(() => [document.getElementById("hcols").getBoundingClientRect().right, document.getElementById("record").getBoundingClientRect().left]);
          if (Math.abs(side[0] - side[1]) > 1) wrong.push(`固定した詳細が列の右に並ばない: ${side}`);
          await shoot("pin");
          await page.click(sel);
          await opened("固定したまま別の記録", target);
          if ((await spots()) !== was) wrong.push(`固定すると列の位置が動く: ${was} → ${await spots()}`);
          await page.click("#recordPin");
          await page.waitForSelector("#record:not(.pin)");
        }
        if ((await spots()) !== was) wrong.push(`詳細を替えると列の位置が動く: ${was} → ${await spots()}`);
      }
      // ✕ で閉じると、フォーカスは押した行に戻る
      await page.click("#recordClose");
      await closed("✕");
      if ((await spots()) !== was) wrong.push(`閉じると列の位置が動く: ${was} → ${await spots()}`);
      await page.evaluate(() => { document.querySelectorAll(".hiss .hscroll").forEach((el) => { el.scrollTop = 0; }); });
    } else {
      await page.click("#recordClose");
      await closed("✕");
      await tabTo(page, "example/den#618");
      await page.waitForSelector("#hissue .hfeed");
    }

    // issue の列のログ（投稿と 1 行の記録）。名前と番号を避けて、行頭の絵文字の所を押す
    const column = one ? "#hissue" : '.hiss[aria-label="den #618"]';
    for (const [what, row] of [["issue の列の投稿", ".hp[data-record]"], ["issue の列の記録", ".hl[data-record]"]]) {
      const li = page.locator(`${column} ${row}`).first();
      const to = await li.evaluate((el) => ({ id: el.dataset.record, seq: Number(el.dataset.recordSeq) }));
      await li.locator(".hav, .hle").click();
      await opened(what, to);
      if (row.startsWith(".hl")) await shoot("issue");
      await page.keyboard.press("Escape");
      await closed(`${what}を開いて Esc`);
    }
    if (one) {
      await tabTo(page, "timeline");
      await page.waitForSelector("#tlStream > li");
    }

    // 吹き出しは話した側の人格の記録として開く（一番上の吹き出しは den/デザイン が送ったもの）。
    // 長押しで字を選べるよう、button にせず div の role="button"（フォーカスでき、字を選べる）
    const BUB = "#tlStream > li.msg > .bub[data-tl-open]";
    const bub = await page.evaluate((BUB) => {
      const b = document.querySelector(BUB);
      return b ? { id: b.dataset.tlOpen, seq: Number(b.dataset.tlSeq), tag: b.tagName, role: b.getAttribute("role"), tab: b.tabIndex, select: getComputedStyle(b).userSelect } : null;
    }, BUB);
    if (bub?.id !== "den--デザイン") wrong.push(`吹き出しを話した側の人格のページで開かない: ${JSON.stringify(bub)}`);
    else {
      if (bub.tag !== "DIV" || bub.role !== "button" || bub.tab !== 0 || bub.select !== "text") wrong.push(`吹き出しが、字を選べてフォーカスできる div の role="button" でない: ${JSON.stringify(bub)}`);
      const arrived = async (what) => {
        await opened(what, bub);
        await page.goBack();
        await closed(`${what}、戻る`);
      };
      // 番号（PR #622）のリンクを避け、文の字（リンクでない最後の字）を押す
      await page.evaluate(() => { document.getElementById("htl").scrollTop = 0; });
      await page.waitForTimeout(100);
      const at = await page.evaluate((BUB) => {
        const b = document.querySelector(BUB);
        const walker = document.createTreeWalker(b, NodeFilter.SHOW_TEXT);
        let last = null;
        for (let n = walker.nextNode(); n; n = walker.nextNode()) if (!n.parentElement.closest("a") && n.textContent.trim().length >= 2) last = n;
        if (!last) return null;
        const t = last.textContent.trimEnd();
        const r = document.createRange();
        r.setStart(last, t.length - 2);
        r.setEnd(last, t.length - 1);
        const box = r.getBoundingClientRect();
        return { x: box.left + box.width / 2, y: box.top + box.height / 2 };
      }, BUB);
      if (!at) wrong.push("吹き出しにリンクでない字がない（押すのを飛ばした）");
      else {
        await page.mouse.click(at.x, at.y);
        await arrived("吹き出しを押す");
      }
      // フォーカスして Enter・Space でも開く
      for (const key of ["Enter", "Space"]) {
        await page.evaluate(() => { document.getElementById("htl").scrollTop = 0; });
        await page.focus(BUB);
        await page.keyboard.press(key);
        await arrived(`吹き出しで ${key}`);
      }
      // 開いたまま読み直しても、開いたまま
      await page.focus(BUB);
      await page.keyboard.press("Enter");
      await opened("読み直す前", bub);
      await page.reload({ waitUntil: "load" });
      await opened("読み直した", bub);
    }
  }
  if (errors.length) wrong.push(`ページのエラー: ${errors.join(" / ")}`);
  await context.close();
  const name = `home-open-${colorScheme}-${width}`;
  if (wrong.length) console.log(`FAIL ${name}\n  ${wrong.join("\n  ")}`);
  else console.log(`ok   ${name}`);
  return !wrong.length;
}

/**
 * 見出しの行（sel に合う要素）が 1 行に収まり、はみ出さず、バッジと時刻（fixed に合う子）を縮めていないか。名前（names に合う子）には全体のツールチップ（title）。
 * 返すのは違う点の一覧と、名前を「…」で詰めた数。
 */
function headLines(page, scope) {
  return page.evaluate(({ scope }) => {
    const rules = [
      { sel: ".hp .hpm", fixed: ".ta, .tg", names: ".hpn, .to" },
      { sel: "#tlStream > .sep.who", fixed: ".bem", names: ".bname" },
      { sel: "#tlStream .th .rw", fixed: ".ra, .bem", names: ".rn" },
      { sel: "#tlStream > .tlto", fixed: ".tk", names: ".tn" },
    ];
    const bad = [];
    let cut = 0;
    const text = (el) => el.textContent.replace(/\s+/g, " ").trim();
    for (const r of rules) {
      for (const el of document.querySelectorAll(`${scope} ${r.sel}`)) {
        const box = el.getBoundingClientRect();
        if (!el.querySelector(r.names)) bad.push(`${r.sel} に名前の要素がない: ${text(el)}`);
        const kids = [...el.children].filter((k) => k.getClientRects().length);
        const top = Math.max(...kids.map((k) => k.getBoundingClientRect().top));
        const bottom = Math.min(...kids.map((k) => k.getBoundingClientRect().bottom));
        if (top >= bottom || el.getClientRects().length !== 1) bad.push(`${r.sel} が 1 行でない: ${text(el)}`);
        const col = el.closest(".hscroll")?.getBoundingClientRect();
        if (kids.some((k) => k.getBoundingClientRect().right > box.right + 0.5 || k.getBoundingClientRect().left < box.left - 0.5) || (col && box.right > col.right + 0.5)) bad.push(`${r.sel} がはみ出す: ${text(el)}`);
        for (const k of el.querySelectorAll(r.fixed)) if (k.scrollWidth > k.clientWidth + 0.5 || !k.getBoundingClientRect().width) bad.push(`${r.sel} の ${k.className} を縮めた: ${text(el)}`);
        for (const k of el.querySelectorAll(r.names)) {
          const full = k.getAttribute("title");
          if (!full || !text(k).includes(full)) bad.push(`${r.sel} の名前に全体のツールチップがない: ${text(k)} / ${full}`);
          if (k.scrollWidth > k.clientWidth + 0.5) cut++;
        }
        // 投稿の見出しの名前。下限（宛先は 3.5em、送り主は 2em。短い名前はその長さ）より縮めず、名前の後ろを空けない。
        // 縮めるのは宛先から。送り主を詰めたなら、宛先は下限まで縮めてある
        const from = el.querySelector(":scope > b"), to = el.querySelector(":scope > .to");
        if (!from || !to) continue;
        // 内容の幅。縮め方も下限も効かない複製（位置を外して見えなくしたもの）で測る
        const natural = (k) => {
          const c = k.cloneNode(true);
          Object.assign(c.style, { position: "absolute", visibility: "hidden", flex: "none", width: "auto", minWidth: "0", maxWidth: "none", margin: "0" });
          el.append(c);
          const w = c.getBoundingClientRect().width;
          c.remove();
          return w;
        };
        // 大きな画面は 0.875 倍（zoom）。測った幅は倍率がかかるので、em と gap にも掛ける
        const zoom = document.documentElement.currentCSSZoom || 1;
        const em = parseFloat(getComputedStyle(el).fontSize) * zoom;
        const part = (k, floor) => {
          const w = k.getBoundingClientRect().width, n = natural(k);
          return { w, n, floor: Math.min(n, floor * em), cut: w < n - 0.01 };
        };
        const f = part(from, 2), t = part(to, 3.5);
        for (const [p, who] of [[f, "送り主"], [t, "宛先"]]) {
          if (p.w > p.n + 0.5) bad.push(`${r.sel} の${who}の名前の後ろが空く（${p.w.toFixed(1)} > ${p.n.toFixed(1)}）: ${text(el)}`);
          if (p.w < p.floor - 0.5) bad.push(`${r.sel} の${who}の名前を下限より縮めた（${p.w.toFixed(1)} < ${p.floor.toFixed(1)}）: ${text(el)}`);
        }
        if (f.cut && t.w > t.floor + 1) bad.push(`${r.sel} で宛先より先に送り主を詰めた: ${text(el)}`);
        // 「→」は送り主の名前のすぐ後（間は gap だけ）、宛先の名前は絵文字の 1 字分の空きの後
        const ta = el.querySelector(":scope > .ta");
        const gapOf = (a, b) => b.getBoundingClientRect().left - a.getBoundingClientRect().right;
        if (ta && gapOf(from, ta) > parseFloat(getComputedStyle(el).columnGap) * zoom + 0.5) bad.push(`${r.sel} の送り主と「→」の間が空く: ${text(el)}`);
        if (ta && Math.abs(gapOf(ta, to) - 0.25 * em) > 0.5) bad.push(`${r.sel} の絵文字と宛先の名前の間が 1 字分でない（${gapOf(ta, to).toFixed(1)}）: ${text(el)}`);
      }
    }
    return { bad, cut };
  }, { scope });
}

/** 長い名前の場面（#635）。送り主・宛先の名前が長くても、見出しを 1 行に収め、名前を「…」で詰め、バッジと時刻を残す。撮る（home-long-<明暗>-<幅>[-<列>].png）。 */
export async function homeLong({ browser, origin, out, size }) {
  const { width, height, options, colorScheme } = size;
  const context = await browser.newContext({ viewport: { width, height }, colorScheme, ...options });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.addInitScript(fakeTransport);
  await page.addInitScript(homeStub, homeData(Date.now(), true));
  await page.goto(`${origin}/`, { waitUntil: "load" });
  const wrong = [];
  // 画面が埋まると読み足さないので、下へスクロールして読み終えさせる。撮る前に一番上へ戻す
  await page.waitForFunction(() => {
    const el = document.getElementById("htl");
    if (el) el.scrollTop = el.scrollHeight;
    return document.querySelectorAll("#tlStream > li.sep").length >= 9 && !document.querySelector("#htl .hmore");
  }, null, { timeout: 8000, polling: 200 }).catch(() => wrong.push("タイムラインを読み終えない"));
  // 上へ戻したスクロールの処理が済んでから撮る
  await page.evaluate(async () => {
    const el = document.getElementById("htl");
    if (el) el.scrollTop = 0;
    await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
  });
  await page.evaluate(() => document.fonts.ready);
  const shoot = async (suffix) => {
    await page.mouse.move(0, 0);
    await page.screenshot({ path: `${out}/${["home-long", colorScheme, width, suffix].filter(Boolean).join("-")}.png`, animations: "disabled" });
  };
  let cut = 0;
  const check = async (scope, what) => {
    const r = await headLines(page, scope);
    cut += r.cut;
    for (const b of r.bad) wrong.push(`${what}: ${b}`);
  };
  // タイムラインに、長い名前の段（den の外のセッション）と送り先の行、ぶら下げた返事（polar の長い名前）がある
  const seen = await page.evaluate((names) => {
    const tl = document.getElementById("tlStream")?.textContent ?? "";
    return names.filter((n) => !tl.includes(n));
  }, [LONG_PEER.name, LONG_POLAR]);
  if (seen.length) wrong.push(`タイムラインに長い名前がない: ${JSON.stringify(seen)}`);
  if (width > 800) {
    await check("#hcols", "列");
    await shoot();
  } else {
    await check("#htl", "タイムライン");
    await shoot();
    for (const n of [618, 621]) {
      await tabTo(page, `example/den#${n}`);
      await page.waitForSelector(`#hissue .hcard`);
      await page.waitForFunction((n) => document.getElementById("hband")?.textContent.includes(`#${n}`), n);
      await check("#hissue", `#${n} の列`);
      await shoot(String(n));
    }
    // 送り主も宛先も長い投稿が、宛先の下限を越えて送り主まで縮める狭い列（290px）。撮った後に戻す
    await page.evaluate(() => { document.getElementById("hissue").style.width = "290px"; });
    const squeezed = await page.evaluate(() => [...document.querySelectorAll("#hissue .hpm > .hpn")].some((b) => b.scrollWidth > b.clientWidth + 0.5 && b.textContent.startsWith("#635")));
    if (!squeezed) wrong.push("狭い列で、長い送り主の名前を詰めていない（場面が狭くない）");
    await check("#hissue", "#621 の狭い列");
    await shoot("621-narrow");
    await page.evaluate(() => { document.getElementById("hissue").style.width = ""; });
  }
  if (!cut) wrong.push("名前を「…」で詰めた見出しがない（場面の名前が短い）");
  if (await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth)) wrong.push("ページが横にはみ出す");
  if (errors.length) wrong.push(`ページのエラー: ${errors.join(" / ")}`);
  await context.close();
  const name = `home-long-${colorScheme}-${width}`;
  if (wrong.length) console.log(`FAIL ${name}\n  ${wrong.join("\n  ")}`);
  else console.log(`ok   ${name}`);
  return !wrong.length;
}

/**
 * den の外から届いたメッセージの場面（#640）。受けた側だけの talk は送り主の段（ほかのエージェント）に出し、吹き出しの下は「→ 受けた人格 · 種類」。
 * ぶら下げた返事の見出しも送り主。連絡係のメッセージは、受け手の段の記録の行にする（#1103）。撮る（home-outside-<明暗>-<幅>.png）。
 */
export async function homeOutside({ browser, origin, out, size }) {
  const { width, height, options, colorScheme } = size;
  const context = await browser.newContext({ viewport: { width, height }, colorScheme, ...options });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.addInitScript(fakeTransport);
  await page.addInitScript(homeStub, homeData(Date.now(), false, true));
  await page.goto(`${origin}/`, { waitUntil: "load" });
  const wrong = [];
  // 4 件ずつ読ませるので、別のエージェントのメッセージ（6 分前）まで、下へスクロールして読み足させる。撮る前に一番上へ戻す
  await page.waitForFunction(() => {
    const el = document.getElementById("htl");
    if (el) el.scrollTop = el.scrollHeight;
    return document.querySelector("#tlStream")?.textContent.includes("2027 年の祝日の表を置きました") && !document.querySelector("#htl .hmore");
  }, null, { timeout: 8000, polling: 200 }).catch(() => wrong.push("タイムラインを読み終えない"));
  await page.evaluate(() => { document.getElementById("htl").scrollTop = 0; });
  await page.evaluate(() => document.fonts.ready);
  const tl = await page.evaluate(() => {
    const text = (el) => el?.textContent.replace(/\s+/g, " ").trim() ?? null;
    const items = [...document.querySelectorAll("#tlStream > li")];
    // 段ごとに、見出しと、段の中の吹き出しと送り先の行
    const seps = [];
    for (const li of items) {
      if (li.classList.contains("sep")) {
        // 点線の下で置き直した、同じ人の段は、上の段の続きとみなす（点線の位置は、撮った時刻で変わる）
        const who = text(li.querySelector(".bwho"));
        if (seps.at(-1)?.who !== who) seps.push({ who, bubs: [], tos: [], th: [], evs: [] });
      } else if (li.classList.contains("ev")) {
        const open = li.querySelector("button.evopen");
        seps.at(-1)?.evs.push({ text: text(li.querySelector(".evopen")), open: open ? open.dataset.tlOpen : null, color: getComputedStyle(li.querySelector(".evt")).color });
      } else if (li.classList.contains("msg")) seps.at(-1)?.bubs.push(text(li.querySelector(".bub")));
      else if (li.classList.contains("tlto")) seps.at(-1)?.tos.push(text(li));
      else if (li.classList.contains("th")) seps.at(-1)?.th.push(...[...li.querySelectorAll(".rw")].map(text));
    }
    const muted = getComputedStyle(document.documentElement).getPropertyValue("--muted").trim();
    const probe = document.createElement("span");
    probe.style.color = muted;
    document.body.append(probe);
    const mutedColor = getComputedStyle(probe).color;
    probe.remove();
    const threads = [...document.querySelectorAll("#tlStream .th")].map(text);
    return { seps, threads, mutedColor, arrows: items.filter((li) => li.classList.contains("tlto")).map(text).filter((t) => !t.startsWith("→")) };
  });
  const find = (who) => tl.seps.find((s) => s.who === who);
  // 連絡係のメッセージ（#1103）。連絡係の段と送り先の行は出さず、受け手（den）の段に「🦜 連絡係から」とさえずりの行を時刻の順に 1 行ずつ並べる。
  // 間の den の記録は、連絡係のメッセージの下にぶら下げない。行を押すと den のページで開く
  if (find(LIAISON.replace(" ", ""))) wrong.push("連絡係の段がある");
  const den = tl.seps.find((s) => s.who === "🦊den" && s.evs.some((x) => x.text.includes("連絡係から")));
  const rows = den?.evs.slice(0, 3).map((x) => x.text);
  if (JSON.stringify(rows) !== JSON.stringify([`${LIAISON}から ピッ♪`, "gh pr view 622", `${LIAISON}から ♪♪`])) wrong.push(`den の段の連絡係の行が違う: ${JSON.stringify(den ?? tl.seps.map((s) => s.who))}`);
  else {
    for (const x of den.evs.slice(0, 3)) if (x.open !== "den") wrong.push(`行を押して den のページで開かない: ${JSON.stringify(x)}`);
    for (const x of [den.evs[0], den.evs[2]]) if (x.color !== tl.mutedColor) wrong.push(`連絡係の行が薄い色（--muted）でない: ${x.color} / ${tl.mutedColor}`);
  }
  if (tl.threads.some((t) => t.includes("連絡係"))) wrong.push(`連絡係のメッセージに返事をぶら下げた: ${JSON.stringify(tl.threads)}`);
  const agent = find(AGENT.name.replace(" ", ""));
  if (!agent || agent.bubs[0] !== "#640 の PR を出しました。見てもらえますか。" || agent.tos.length || !/^🐧polar返事/.test(agent.th[0] ?? "") || !agent.th[1]?.startsWith(`${AGENT.name.replace(" ", "")}返事`)) {
    wrong.push(`ほかのエージェントの段かぶら下げた返事が違う: ${JSON.stringify(agent ?? tl.seps.map((s) => s.who))}`);
  }
  const agent2 = find(AGENT2.name.replace(" ", ""));
  if (!agent2 || JSON.stringify(agent2.tos) !== JSON.stringify(["→ 🔌 api · 依頼"])) wrong.push(`別のエージェントの段か送り先の行が違う: ${JSON.stringify(agent2 ?? tl.seps.map((s) => s.who))}`);
  if (tl.arrows.length) wrong.push(`送り先の行が「→」で始まらない: ${JSON.stringify(tl.arrows)}`);
  const lines = await headLines(page, "#htl");
  for (const b of lines.bad) wrong.push(`タイムライン: ${b}`);
  await page.mouse.move(0, 0);
  await page.screenshot({ path: `${out}/home-outside-${colorScheme}-${width}.png`, animations: "disabled" });
  // issue の列でも、連絡係のメッセージは「🦜 連絡係から」とさえずりの 1 行（#1103）。吹き出しの投稿（「→ 🦊 den · 通知」）にしない
  if (width < 800) {
    await tabTo(page, "example/den#618");
    await page.waitForSelector("#hissue .hcard");
  }
  const col = await page.evaluate((wide) => {
    const el = wide ? document.querySelector('#hcols [data-hk="example/den#618"]') : document.getElementById("hissue");
    const text = (x) => x.textContent.replace(/\s+/g, " ").trim();
    return {
      lines: [...(el?.querySelectorAll(".hfeed > li.hl") ?? [])].map((li) => ({ emoji: text(li.querySelector(".hle")), text: text(li.querySelector(".hlt")) })).filter((x) => x.text.includes("連絡係")),
      posts: [...(el?.querySelectorAll(".hfeed > li") ?? [])].filter((li) => !li.classList.contains("hl")).map(text).filter((t) => t.includes("通知") || t.includes("連絡係")),
    };
  }, width >= 800);
  if (JSON.stringify(col.lines) !== JSON.stringify([{ emoji: "🦊", text: `${LIAISON}から ピッ♪` }, { emoji: "🦊", text: `${LIAISON}から ♪♪` }])) wrong.push(`#618 の列の連絡係の行が違う: ${JSON.stringify(col.lines)}`);
  if (col.posts.length) wrong.push(`#618 の列に連絡係の投稿が残る: ${JSON.stringify(col.posts)}`);
  if (width < 800) {
    await page.mouse.move(0, 0);
    await page.screenshot({ path: `${out}/home-outside-${colorScheme}-${width}-618.png`, animations: "disabled" });
  }
  if (await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth)) wrong.push("ページが横にはみ出す");
  if (errors.length) wrong.push(`ページのエラー: ${errors.join(" / ")}`);
  await context.close();
  const name = `home-outside-${colorScheme}-${width}`;
  if (wrong.length) console.log(`FAIL ${name}\n  ${wrong.join("\n  ")}`);
  else console.log(`ok   ${name}`);
  return !wrong.length;
}

/**
 * 一番新しい記録が昨日のものの場面（#1214-a）。タイムラインの一番上に「昨日 18:32」の点線を入れる。444 の明るい画面だけを撮る（home-yesterday-light-444.png）。
 * 今日の記録が上に届いても、点線は同じ要素のまま、文も下の段との並びも変わらない。
 */
export async function homeYesterday({ browser, origin, out }) {
  const { width, height, options, colorScheme } = HOME_SIZES.find((s) => s.width === 444 && s.colorScheme === "light");
  const context = await browser.newContext({ viewport: { width, height }, colorScheme, ...options });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const last = new Date();
  last.setDate(last.getDate() - 1);
  last.setHours(18, 32, 0, 0);
  await page.addInitScript(fakeTransport);
  await page.addInitScript(homeStub, homeData(last.getTime()));
  await page.goto(`${origin}/`, { waitUntil: "load" });
  const wrong = [];
  // 4 件ずつ読ませるので、画面が埋まるまで続きを読み足すのを待つ
  await page.waitForFunction(() => { const el = document.getElementById("htl"); return document.querySelector("#tlStream > li") && el.scrollHeight > el.clientHeight + 100; }, null, { timeout: 8000 }).catch(() => wrong.push("タイムラインが画面を埋めるまで出ない"));
  await page.evaluate(() => document.fonts.ready);
  const first = await page.evaluate(() => {
    const li = document.querySelector("#tlStream > li");
    window.__line = li;
    return { cls: li?.className, text: li?.textContent.trim(), next: li?.nextElementSibling?.dataset.k };
  });
  if (first.cls !== "gline" || first.text !== "昨日 18:32") wrong.push(`一番上に「昨日 18:32」の点線がない: ${JSON.stringify(first)}`);
  await page.mouse.move(0, 0);
  await page.screenshot({ path: `${out}/home-yesterday-${colorScheme}-${width}.png`, animations: "disabled" });
  await page.evaluate(() => window.__homeBump((d) => {
    const top = d.timeline[0];
    d.timeline.unshift({ ...top, seq: top.seq + 1, at: Date.now(), kind: "den", text: "今日の出来事", tags: ["den"], issues: [], persona: "den", persona_name: "den", repo: "den" });
  }));
  await page.waitForFunction(() => document.querySelector("#tlStream")?.textContent.includes("今日の出来事"), null, { timeout: 8000 }).catch(() => wrong.push("今日の記録が届かない"));
  const after = await page.evaluate(() => {
    const items = [...document.querySelectorAll("#tlStream > li")];
    const i = items.indexOf(window.__line);
    return { above: items.slice(0, i).map((li) => li.className.split(" ")[0]), text: items[i]?.textContent.trim(), next: items[i + 1]?.dataset.k };
  });
  if (after.above.join() !== "sep,ev" || after.text !== first.text || after.next !== first.next) wrong.push(`今日の記録が届いたら、昨日の点線が変わった: ${JSON.stringify([first, after])}`);
  if (errors.length) wrong.push(`ページのエラー: ${errors.join(" / ")}`);
  await context.close();
  const name = `home-yesterday-${colorScheme}-${width}`;
  if (wrong.length) console.log(`FAIL ${name}\n  ${wrong.join("\n  ")}`);
  else console.log(`ok   ${name}`);
  return !wrong.length;
}

/** サブエージェントの場面（#811）を撮る大きさ。見本（キャンバスのサブエージェントの段の Sa3・Sa4）と同じ、444 の明るい画面と 1440 の暗い画面。 */
export const HOME_SUBAGENT_SIZES = HOME_SIZES.filter((s) => (s.width === 444 && s.colorScheme === "light") || (s.width === 1440 && s.colorScheme === "dark"));

/**
 * サブエージェントの場面（#811）。den/サブ の段に、サブエージェントの記録（検索と結果の要約）が時刻順に混ざり、行頭（タグのアイコンの前）にマークが付く。
 * 結果の要約の行は「サブエージェントが返した: <要約>」を 1 行で、あふれたら「…」で切る。撮る（home-subagent-<明暗>-<幅>.png）。
 */
export async function homeSubagent({ browser, origin, out, size }) {
  const { width, height, options, colorScheme } = size;
  const context = await browser.newContext({ viewport: { width, height }, colorScheme, ...options });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.addInitScript(fakeTransport);
  await page.addInitScript(homeStub, homeData(Date.now(), false, false, false, "subagent"));
  await page.goto(`${origin}/`, { waitUntil: "load" });
  const wrong = [];
  // 4 件ずつ読ませるので、サブエージェントの行まで下へスクロールして読み足させる。撮る前に一番上へ戻す
  await page.waitForFunction(() => {
    const el = document.getElementById("htl");
    if (el) el.scrollTop = el.scrollHeight;
    return [...document.querySelectorAll("#tlStream .submark")].length >= 2;
  }, null, { timeout: 8000, polling: 200 }).catch(() => wrong.push("サブエージェントの行を読み終えない"));
  await page.evaluate(() => { document.getElementById("htl").scrollTop = 0; });
  await page.evaluate(() => document.fonts.ready);
  const rows = await page.evaluate(() => [...document.querySelectorAll("#tlStream .evopen")].map((row) => {
    const mark = row.querySelector(":scope > .submark");
    const ics = row.querySelector(":scope > .ics");
    const evt = row.querySelector(".evt");
    const mr = mark?.getBoundingClientRect();
    const ir = ics?.getBoundingClientRect();
    const tr = ics?.querySelector("svg")?.getBoundingClientRect();
    return {
      // タグのアイコンと同じ枠か（大きな画面は 0.875 倍に縮むので、アイコンと比べる）
      same: !!(mr && tr && Math.abs(mr.width - tr.width) < 0.5 && Math.abs(mr.height - tr.height) < 0.5),
      text: evt?.textContent.replace(/\s+/g, " ").trim() ?? "",
      mark: !!mark, label: mark?.getAttribute("aria-label") ?? null,
      first: !!mark && row.firstElementChild === mark,
      size: mr ? [Math.round(mr.width), Math.round(mr.height)] : null,
      opacity: mark ? getComputedStyle(mark).opacity : null,
      before: !!(mr && ir && mr.right <= ir.left + 0.5),
      oneLine: evt ? evt.getBoundingClientRect().height < 30 && getComputedStyle(evt).whiteSpace === "nowrap" : false,
      cut: evt ? evt.scrollWidth > evt.clientWidth : false,
    };
  }));
  const subs = rows.filter((r) => r.mark);
  const want = ["「lit-html until directive」を検索", "サブエージェントが返した: PR #781 に 5 件の指摘。重いのは、10 件を超える回で指摘の欄が空になること。ほかの 4 件は言い回しと撮影の場面の足りなさ。"];
  if (JSON.stringify(subs.map((r) => r.text).sort()) !== JSON.stringify([...want].sort())) wrong.push(`印の付いた行が違う: ${JSON.stringify(subs.map((r) => r.text))}`);
  for (const r of subs) {
    if (r.label !== "サブエージェント" || !r.first || !r.before) wrong.push(`印が行頭（タグのアイコンの前）にないか、読み上げ名が違う: ${JSON.stringify(r)}`);
    if (!r.same || (width === 444 && JSON.stringify(r.size) !== "[15,15]") || r.opacity !== "0.75") wrong.push(`印の大きさか不透明度が違う: ${JSON.stringify(r)}`);
  }
  const returned = subs.find((r) => r.text.startsWith("サブエージェントが返した"));
  if (!returned?.oneLine) wrong.push("結果の要約の行が 1 行でない");
  if (width === 444 && !returned?.cut) wrong.push("444 で、結果の要約の行があふれても「…」で切っていない");
  if (rows.some((r) => !r.mark && r.text.startsWith("サブエージェント"))) wrong.push("サブエージェントの行に印のないものがある");
  await page.mouse.move(0, 0);
  await page.screenshot({ path: `${out}/home-subagent-${colorScheme}-${width}.png`, animations: "disabled" });
  if (await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth)) wrong.push("ページが横にはみ出す");
  if (errors.length) wrong.push(`ページのエラー: ${errors.join(" / ")}`);
  await context.close();
  const name = `home-subagent-${colorScheme}-${width}`;
  if (wrong.length) console.log(`FAIL ${name}\n  ${wrong.join("\n  ")}`);
  else console.log(`ok   ${name}`);
  return !wrong.length;
}

/**
 * オフラインの人格の記録と、人格の質問のカードの場面（#656）。オフラインの den/バグ・dotfiles の記録をタイムラインに出し、
 * 質問（den/バグの答えを待つもの、polar の答え済み、api の取り下げ）を、質問した人格の段に聞いた時刻の位置で出す。
 * 質問は list_questions を repo なしで読む。den/バグ（オフライン）の質問の選択肢を押すと answer_question を呼び、カードが答え済みになる。
 * 撮る（home-questions-<明暗>-<幅>.png と、答えた後の -answered）。
 */
export async function homeQuestions({ browser, origin, out, size }) {
  const { width, height, options, colorScheme } = size;
  const context = await browser.newContext({ viewport: { width, height }, colorScheme, ...options });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.addInitScript(fakeTransport);
  await page.addInitScript(homeStub, homeData(Date.now(), false, false, true));
  await page.goto(`${origin}/`, { waitUntil: "load" });
  const wrong = [];
  // 4 件ずつ読ませるので、一番古い記録まで下へスクロールして読み足させる
  await page.waitForFunction(() => {
    const el = document.getElementById("htl");
    if (el) el.scrollTop = el.scrollHeight;
    return document.querySelector("#tlStream")?.textContent.includes("#621 の PR #622 の見た目のレビュー") && !document.querySelector("#htl .hmore") && document.querySelectorAll("#tlStream > .q").length === 3;
  }, null, { timeout: 10000, polling: 200 }).catch(() => wrong.push("タイムラインを読み終えないか、質問の札が 3 枚出ない"));
  const reads = await page.evaluate(() => window.__calls.filter((c) => c.tool === "list_questions").map((c) => c.input));
  if (!reads.length || reads.some((i) => i.repo !== undefined)) wrong.push(`質問を repo なしで読まない: ${JSON.stringify(reads)}`);
  const look = () => page.evaluate(() => {
    const text = (el) => el?.textContent.replace(/\s+/g, " ").trim() ?? null;
    const items = [...document.querySelectorAll("#tlStream > li")];
    // カードごとに、id、状態の形、直前の段の人格（カードは質問した人格の段に入る）
    const cards = items.filter((li) => li.classList.contains("q")).map((li) => {
      let sep = li.previousElementSibling;
      while (sep && !sep.classList.contains("sep")) sep = sep.previousElementSibling;
      return { id: li.dataset.qid, cls: li.className, who: text(sep?.querySelector(".bwho")), head: text(li.querySelector(".qh")), choices: li.querySelectorAll(".qch button").length, ans: text(li.querySelector(".qans")), why: text(li.querySelector(".qwhy")) };
    });
    // カードと記録の並び（新しいものが上）。聞いた時刻の位置
    const order = items.filter((li) => li.classList.contains("q") || li.textContent.includes("bun test test/home.test.ts") || li.textContent.includes("npm run build") || li.textContent.includes("PR #12 をマージ"))
      .map((li) => (li.classList.contains("q") ? li.dataset.qid : text(li.querySelector(".evt")) ?? text(li)));
    const tl = text(document.getElementById("tlStream")) ?? "";
    return { cards, order, offline: ["bun test test/home.test.ts", "PR #12 をマージ"].filter((t) => !tl.includes(t)) };
  });
  const r = await look();
  if (r.offline.length) wrong.push(`オフラインの人格の出来事がタイムラインにない: ${JSON.stringify(r.offline)}`);
  const want = [
    { id: "#q33", cls: "q wait question", who: "🦊den/バグ", head: "質問 #q33", choices: 2, ans: null, why: null },
    { id: "#q32", cls: "q done question", who: "🐧polar", head: "質問 #q32・答え済み", choices: 0, ans: "1.そろえる", why: null },
    { id: "#q31", cls: "q done question", who: "🔌api", head: "質問 #q31・取り下げ", choices: 0, ans: null, why: "取り下げ: 2027 年分だけで足りると分かりました" },
  ];
  if (JSON.stringify(r.cards) !== JSON.stringify(want)) wrong.push(`質問の札が違う: ${JSON.stringify(r.cards)}`);
  // 6.5 分前の質問は、7 分前の den/バグの記録の上、9 分前の api の記録の上に。13 分前の取り下げは 12 分前の報告より下
  const wantOrder = ["#q33", "bun test test/home.test.ts", "npm run build", "#q32", "#q31", "PR #12 をマージ"];
  if (JSON.stringify(r.order) !== JSON.stringify(wantOrder)) wrong.push(`札と出来事の並びが違う（聞いた時刻の位置に置く）: ${JSON.stringify(r.order)}`);
  // 撮るのは、答えを待つカードが見える所
  await page.evaluate(() => document.querySelector('#tlStream > .q[data-qid="#q33"]')?.scrollIntoView({ block: "center" }));
  await page.evaluate(() => document.fonts.ready);
  const shoot = async (suffix) => {
    await page.mouse.move(0, 0);
    await page.screenshot({ path: `${out}/${["home-questions", colorScheme, width, suffix].filter(Boolean).join("-")}.png`, animations: "disabled" });
  };
  await shoot();
  // オフラインの den/バグの質問の選択肢（1. 待ち時間を短くする）を押すと、answer_question を呼び、カードが答え済みになる
  await page.click('#tlStream > .q[data-qid="#q33"] [data-q-choice="1"]');
  await page.waitForFunction(() => document.querySelector('#tlStream > .q[data-qid="#q33"]')?.classList.contains("done"), null, { timeout: 5000 })
    .catch(() => wrong.push("選択肢を押しても、札が答え済みにならない"));
  const answers = await page.evaluate(() => ({ calls: window.__calls.filter((c) => c.tool === "answer_question").map((c) => c.input), answers: window.__answers }));
  if (JSON.stringify(answers.calls) !== JSON.stringify([{ id: "#q33", choice: 1 }]) || answers.answers[0]?.online !== "offline") wrong.push(`オフラインの人格の質問に answer_question で答えない: ${JSON.stringify(answers)}`);
  // リビジョンが上がったら読み直し、答えたカードは答え済みのまま残る
  await page.waitForFunction(() => window.__calls.filter((c) => c.tool === "list_questions").length >= 2, null, { timeout: 5000 }).catch(() => wrong.push("daemon.questions_rev が上がっても、質問を読み直さない"));
  await page.waitForTimeout(300);
  const after = (await look()).cards.find((c) => c.id === "#q33");
  if (after?.ans !== "1.待ち時間を短くする" || after?.cls !== "q done question") wrong.push(`答えた札が違う: ${JSON.stringify(after)}`);
  await shoot("answered");
  // おいとました人格（dotfiles、api）の記録と質問のカードは、人格の一覧から外れたら、タイムラインを読み直すのを待たずに外す。
  // ここでは den の返す記録と質問は変えず、人格の一覧だけを替える（コンソールが手元で外すか）
  await page.evaluate(() => window.__homeBump((d) => { d.personas = d.personas.filter((p) => p.id !== "dotfiles" && p.id !== "api"); }, "personas"));
  await page.waitForFunction(() => !document.querySelector("#tlStream")?.textContent.includes("PR #12 をマージ"), null, { timeout: 5000 })
    .catch(() => wrong.push("おいとました人格の出来事がタイムラインに残る"));
  const gone = await page.evaluate(() => {
    const tl = document.querySelector("#tlStream")?.textContent ?? "";
    return { build: tl.includes("npm run build"), q31: !!document.querySelector('#tlStream > .q[data-qid="#q31"]'), bug: tl.includes("bun test test/home.test.ts") };
  });
  if (gone.build || gone.q31) wrong.push(`おいとました人格の出来事か質問の札が残る: ${JSON.stringify(gone)}`);
  if (!gone.bug) wrong.push("一覧にいるオフラインの人格の出来事まで外した");
  if (await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth)) wrong.push("ページが横にはみ出す");
  if (errors.length) wrong.push(`ページのエラー: ${errors.join(" / ")}`);
  await context.close();
  const name = `home-questions-${colorScheme}-${width}`;
  if (wrong.length) console.log(`FAIL ${name}\n  ${wrong.join("\n  ")}`);
  else console.log(`ok   ${name}`);
  return !wrong.length;
}

/**
 * 質問・承認・連絡のカードが並ぶホーム（#1070。見本はキャンバスの Ib4）。homeQuestions と同じタイムラインに、答えを待つ den/バグ の質問 #q33、
 * polar の承認 #q34、api の連絡 #q35 を、質問した人格の段に聞いた時刻の位置で出す。ドロワーを並べない幅では「☰」に通知の数（3）。
 * 撮る（home-kinds-<明暗>-<幅>.png）。
 */
export async function homeKinds({ browser, origin, out, size }) {
  const { width, height, options, colorScheme } = size;
  const context = await browser.newContext({ viewport: { width, height }, colorScheme, ...options });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const now = Date.now();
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
  await page.addInitScript(fakeTransport);
  await page.addInitScript(homeStub, data);
  await page.goto(`${origin}/`, { waitUntil: "load" });
  const wrong = [];
  await page.waitForFunction(() => document.querySelectorAll("#tlStream > .q").length === 3, null, { timeout: 10000 }).catch(() => wrong.push("カードが 3 枚出ない"));
  const r = await page.evaluate(() => ({
    cards: [...document.querySelectorAll("#tlStream > .q")].map((li) => [li.dataset.qid, li.className]),
    badge: document.querySelector("#drawerBtn .ibadge")?.textContent ?? null,
    menu: !!document.getElementById("drawerBtn"),
    full: [...document.querySelectorAll("#hcols > *")].filter((el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.left >= 0 && r.right <= innerWidth + 1; }).length,
  }));
  // レールを並べても、ホームは 2 列以上が切れずに並ぶ（#1189）
  if (width === 883 && (r.menu || r.full < 2)) wrong.push(`開いた Fold の見出しに「☰」があるか、2 列以上で並ばない: ${r.menu} ${r.full}`);
  // 横に持った開いた Fold（852）でも、レールを並べる（#1286）
  if (width === 852 && r.menu) wrong.push("横に持った開いた Fold の見出しに「☰」がある（レールを並べていない）");
  const want = [["#q35", "q wait notice"], ["#q34", "q wait approval"], ["#q33", "q wait question"]];
  if (JSON.stringify(r.cards) !== JSON.stringify(want)) wrong.push(`カードが違う: ${JSON.stringify(r.cards)}`);
  if (r.menu && r.badge !== "3") wrong.push(`「☰」の通知の数が違う: ${r.badge}`);
  await page.evaluate(() => document.fonts.ready);
  await page.mouse.move(0, 0);
  await page.screenshot({ path: `${out}/home-kinds-${colorScheme}-${width}.png`, animations: "disabled" });
  if (await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth)) wrong.push("ページが横にはみ出す");
  if (errors.length) wrong.push(`ページのエラー: ${errors.join(" / ")}`);
  await context.close();
  const name = `home-kinds-${colorScheme}-${width}`;
  if (wrong.length) console.log(`FAIL ${name}\n  ${wrong.join("\n  ")}`);
  else console.log(`ok   ${name}`);
  return !wrong.length;
}

/**
 * 直近に閉じた issue の場面（#657。見本はキャンバスの Cl1〜Cl3）。対応中の後ろに、閉じた issue を同じ列の形で並べる。
 * バーのアイコンは、PR をマージしたものはマージのアイコン（--merged）、ほかは閉じた理由で、完了は丸囲みのチェック（--merged）、見送りは丸に斜線（--muted）（見本は Ic1〜Ic3）。
 * カードの PR には「マージ」「閉じた」のバッジ。
 * 1 列では、下のスイッチにも対応中の後ろに同じアイコンで並べる。
 * closed は "one"（対応中 1 件と閉じた 3 件）か "idle"（対応中 0 件と閉じた 3 件）。撮る（home-closed|home-idle-<明暗>-<幅>[-issue].png）。
 */
export async function homeClosed({ browser, origin, out, size }) {
  const { width, height, options, colorScheme, closed } = size;
  const scene = closed === "one" ? "home-closed" : "home-idle";
  const context = await browser.newContext({ viewport: { width, height }, colorScheme, ...options });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.addInitScript(fakeTransport);
  await page.addInitScript(homeStub, homeData(Date.now(), false, false, false, closed));
  await page.goto(`${origin}/`, { waitUntil: "load" });
  const wrong = [];
  await page.waitForFunction(() => document.querySelectorAll("#tlStream > li.sep").length >= 9 && !document.querySelector("#htl .hmore"), null, { timeout: 8000 })
    .catch(() => wrong.push("タイムラインを読み終えない"));
  await page.evaluate(() => document.fonts.ready);
  const shoot = async (suffix) => {
    await page.mouse.move(0, 0);
    await page.screenshot({ path: `${out}/${[scene,colorScheme, width, suffix].filter(Boolean).join("-")}.png`, animations: "disabled" });
  };
  const working = closed === "one" ? 1 : 0;
  // アイコンの色（文字の色）。比べる色は、その場に置いた見本の要素で測る
  const colors = () => page.evaluate(() => {
    const probe = (v) => {
      const el = document.createElement("span");
      el.style.color = `var(${v})`;
      document.body.append(el);
      const c = getComputedStyle(el).color;
      el.remove();
      return c;
    };
    return { ok: probe("--ok"), merged: probe("--merged"), muted: probe("--muted") };
  });
  const want = await colors();
  // [class, 色, 形（svg の data-icon。マージと対応中のアイコンは持たない）]
  const wantIcons = [...(working ? [["hic", want.ok, null]] : []), ["hic merged", want.merged, null], ["hic merged", want.merged, "issue-done"], ["hic shut", want.muted, "issue-skip"]];
  const wantNos = [...(working ? ["#618"] : []), "#652", "#684", "#634"];
  if (width > 800) {
    const cols = await page.evaluate(() => {
      const text = (el) => el.textContent.replace(/\s+/g, " ").trim();
      const box = document.getElementById("hcols");
      return {
        widths: [...box.children].map((c) => Math.round(c.getBoundingClientRect().width / (document.documentElement.currentCSSZoom || 1))),
        nos: [...box.querySelectorAll(".hiss .hib .hno")].map(text),
        icons: [...box.querySelectorAll(".hiss .hib .hic")].map((ic) => [ic.className, getComputedStyle(ic).color, ic.querySelector("svg")?.dataset.icon ?? null]),
        cards: [...box.querySelectorAll(".hiss .hcard")].map((c) => [text(c.querySelector(".howner")), [...c.querySelectorAll(".hpr")].map(text)]),
        badges: [...box.querySelectorAll(".hiss .hcard .hst")].map((b) => b.className),
      };
    });
    if (JSON.stringify(cols.widths) !== JSON.stringify([460, ...wantNos.map(() => 330)])) wrong.push(`列の幅が違う: ${JSON.stringify(cols.widths)}`);
    if (JSON.stringify(cols.nos) !== JSON.stringify(wantNos)) wrong.push(`閉じた issue を対応中の後ろに並べない: ${JSON.stringify(cols.nos)}`);
    if (JSON.stringify(cols.icons) !== JSON.stringify(wantIcons)) wrong.push(`帯の印が違う: ${JSON.stringify(cols.icons)} / ${JSON.stringify(wantIcons)}`);
    const wantCards = [
      ...(working ? [["オーナー 🦊 den", ["PR はまだ"]]] : []),
      ["オーナー 🦊 den/デザイン", ["PR #654マージ"]],
      ["オーナー 🦊 den/デザイン", ["PR はまだ"]],
      ["オーナー 🦊 den/バグ", ["PR #636閉じた"]],
    ];
    if (JSON.stringify(cols.cards) !== JSON.stringify(wantCards)) wrong.push(`閉じた issue のカードが違う: ${JSON.stringify(cols.cards)}`);
    if (JSON.stringify(cols.badges) !== JSON.stringify(["hst st-merged", "hst st-closed"])) wrong.push(`PR の札が違う: ${JSON.stringify(cols.badges)}`);
    await shoot();
  } else {
    const sw = () => page.evaluate(() => {
      const bar = document.getElementById("hswitch");
      return {
        tabs: bar ? [...bar.querySelectorAll("button")].map((x) => x.textContent.replace(/\s+/g, " ").trim()) : null,
        icons: bar ? [...bar.querySelectorAll("button[data-home-tab] .hic")].map((ic) => [ic.className, getComputedStyle(ic).color, ic.querySelector("svg")?.dataset.icon ?? null]) : null,
        band: document.getElementById("hband")?.textContent.replace(/\s+/g, " ").trim() ?? null,
        bandIcon: (() => { const ic = document.querySelector("#hband .hic.merged, #hband .hic.shut"); return ic ? [ic.className, getComputedStyle(ic).color] : null; })(),
        overflow: document.documentElement.scrollWidth > document.documentElement.clientWidth,
      };
    });
    const s1 = await sw();
    const wantTabs = ["タイムライン", ...wantNos.map((n) => `den ${n}`)];
    if (JSON.stringify(s1.tabs) !== JSON.stringify(wantTabs)) wrong.push(`スイッチの並びが違う: ${JSON.stringify(s1.tabs)}`);
    // スイッチの対応中のアイコンは、ほかの文字と同じ色（今までどおり）。閉じた issue だけ色を付ける
    const wantSwitch = wantIcons.map(([cls, color, icon]) => [cls, cls === "hic" ? null : color, icon]);
    const gotSwitch = (s1.icons ?? []).map(([cls, color, icon]) => [cls, cls === "hic" ? null : color, icon]);
    if (JSON.stringify(gotSwitch) !== JSON.stringify(wantSwitch)) wrong.push(`スイッチの印が違う: ${JSON.stringify(s1.icons)}`);
    if (s1.overflow) wrong.push("ページが横にはみ出す");
    await shoot();
    // マージした #652 に替える。バーにもマージのアイコンを出す
    await tabTo(page, "example/den#652");
    await page.waitForSelector("#hissue .hcard");
    const s2 = await sw();
    if (s2.band !== "🦊 den#652" || JSON.stringify(s2.bandIcon) !== JSON.stringify(["hic merged", want.merged])) wrong.push(`#652 に替えた帯が違う: ${JSON.stringify(s2)}`);
    const card = await page.evaluate(() => [...document.querySelectorAll("#hissue .hcard .hpr")].map((p) => p.textContent.replace(/\s+/g, " ").trim()));
    if (JSON.stringify(card) !== JSON.stringify(["PR #654マージ"])) wrong.push(`#652 のカードの PR が違う: ${JSON.stringify(card)}`);
    await shoot("issue");
  }
  if (errors.length) wrong.push(`ページのエラー: ${errors.join(" / ")}`);
  await context.close();
  const name = `${scene}-${colorScheme}-${width}`;
  if (wrong.length) console.log(`FAIL ${name}\n  ${wrong.join("\n  ")}`);
  else console.log(`ok   ${name}`);
  return !wrong.length;
}

/** 直近に閉じた issue の場面（homeClosed）の組。対応中 1 件と閉じた 3 件（one）、対応中 0 件と閉じた 3 件（idle）。 */
export const HOME_CLOSED_SIZES = ["one", "idle"].flatMap((closed) => HOME_SIZES.map((s) => ({ ...s, closed })));

/** マージ権のスイッチの場面（homeMerge）を撮る大きさ。見本（キャンバスの「ホームのマージ権」の Hm22〜Hm25・Hm29・Hm30）と同じ 1440 と 444 を明暗で。 */
export const HOME_MERGE_SIZES = HOME_SIZES.filter((s) => s.width !== 883 && s.width !== 852);

/**
 * マージ権のスイッチの場面（#1022）。issue の列の PR の枠の右の欄に、オーナーの人格のマージ権（「イシュー」の許可リスト）に issue が入っているかのスイッチ。
 * #618 は PR がまだでオフ、#621 は PR が 2 つ（閉じた #619 と #622）でオン、api#88 は PR が 1 つでオフ、閉じた #652 は右の欄を出さない。
 * スイッチを押すと、オーナーの人格の許可リストに足す・外す（set_merge の add_issue・remove_issue）。撮る（home-merge-<明暗>-<幅>[-<場面>].png）。
 */
export async function homeMerge({ browser, origin, out, size }) {
  const { width, height, options, colorScheme } = size;
  const context = await browser.newContext({ viewport: { width, height }, colorScheme, ...options });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const now = Date.now();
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
  await page.addInitScript(fakeTransport);
  await page.addInitScript(homeStub, data);
  await page.goto(`${origin}/`, { waitUntil: "load" });
  const wrong = [];
  await page.waitForSelector(width > 800 ? "#view .hcard" : '#hswitch [data-home-tab="example/den#652"]', { timeout: 8000 }).catch(() => wrong.push("issue の列が出ない"));
  await page.evaluate(() => document.fonts.ready);
  const shoot = async (suffix) => {
    await page.mouse.move(0, 0);
    await page.screenshot({ path: `${out}/${["home-merge", colorScheme, width, suffix].filter(Boolean).join("-")}.png`, animations: "disabled" });
  };
  // 枠ごとに、PR の行、スイッチ（オンか、名前）、右の欄の形（左右の余白、高さが枠いっぱいか、縦の中ほどか）、つまみの鍵の色
  const cards = () => page.evaluate(() => {
    const text = (el) => el.textContent.replace(/\s+/g, " ").trim();
    const probe = (v) => {
      const el = document.createElement("span");
      el.style.color = `var(${v})`;
      document.body.append(el);
      const c = getComputedStyle(el).color;
      el.remove();
      return c;
    };
    const accent = probe("--accent"), muted = probe("--muted");
    const z = document.documentElement.currentCSSZoom || 1;
    return [...document.querySelectorAll("#view .hcard")].map((c) => {
      const frame = c.querySelector(".hprs");
      const cell = c.querySelector(".hmc");
      const sw = cell?.querySelector("[data-home-merge]");
      const f = frame?.getBoundingClientRect(), r = cell?.getBoundingClientRect(), s = sw?.getBoundingClientRect();
      const knob = sw?.querySelector(".sknob");
      return {
        no: c.closest(".hiss, .hsec")?.querySelector(".hno")?.textContent ?? null,
        prs: [...c.querySelectorAll(".hprl > .hpr")].map(text),
        on: sw ? sw.getAttribute("aria-checked") : null,
        label: sw ? sw.getAttribute("aria-label") : null,
        // 押せない形（aria-disabled と薄さ）
        off: sw ? [sw.getAttribute("aria-disabled") === "true", getComputedStyle(sw).opacity !== "1"] : null,
        text: sw ? text(sw) : null,
        key: !!knob?.querySelector('svg[data-icon="key"]'),
        keyColor: knob ? (getComputedStyle(knob).color === accent ? "accent" : getComputedStyle(knob).color === muted ? "muted" : getComputedStyle(knob).color) : null,
        // 右の欄の中の余白（左の線の内側から。コンソールの px）
        pad: r ? [Math.round((s.left - r.left) / z - cell.clientLeft), Math.round((r.right - s.right) / z)] : null,
        full: r ? Math.abs(r.top - f.top - 1) <= 1 && Math.abs(f.bottom - r.bottom - 1) <= 1 : null,
        middle: r ? Math.abs((s.top + s.bottom) / 2 - (r.top + r.bottom) / 2) <= 1 : null,
      };
    });
  });
  const want = {
    "#618": { prs: ["PR はまだ"], on: "false", label: "#618 のマージ権（den）" },
    "#621": { prs: ["PR #619閉じた", "PR #622"], on: "true", label: "#621 のマージ権（den/サブ）" },
    "#88": { prs: ["PR #90"], on: "true", label: "#88 のマージ権（api・すべて）", all: true },
    "#652": { prs: ["PR #654マージ"], on: null, label: null },
  };
  const check = (got, where, change = {}) => {
    for (const c of got) {
      const w = { ...want[c.no], ...(change[c.no] ?? {}) };
      if (!w.prs) { wrong.push(`${where}: 知らない列 ${c.no}`); continue; }
      if (JSON.stringify(c.prs) !== JSON.stringify(w.prs)) wrong.push(`${where}: ${c.no} の PR の行が違う: ${JSON.stringify(c.prs)}`);
      if (c.on !== w.on || c.label !== w.label) wrong.push(`${where}: ${c.no} のスイッチが違う: ${c.on} ${c.label}`);
      if (w.on === null) continue;
      if (JSON.stringify(c.off) !== JSON.stringify([!!w.all, !!w.all])) wrong.push(`${where}: ${c.no} の押せる形が違う（「すべて」だけ押せず薄い）: ${JSON.stringify(c.off)}`);
      if (c.text !== "" || !c.key) wrong.push(`${where}: ${c.no} のスイッチに字がある・鍵がない: ${JSON.stringify(c.text)} ${c.key}`);
      if (c.keyColor !== (w.on === "true" ? "accent" : "muted")) wrong.push(`${where}: ${c.no} の鍵の色が違う: ${c.keyColor}`);
      if (!c.pad || c.pad[0] !== 12 || c.pad[1] !== 12) wrong.push(`${where}: ${c.no} のスイッチの左右の余白がそろわない: ${JSON.stringify(c.pad)}`);
      if (!c.full || !c.middle) wrong.push(`${where}: ${c.no} の右の欄が枠の高さいっぱいでない・スイッチが縦の中ほどにない: ${c.full} ${c.middle}`);
    }
  };
  /** 押して、den に送った set_merge と、スイッチの変わり方を確かめる。 */
  const press = async (n, input) => {
    await page.click(`#view [data-home-merge="${n}"]`);
    await page.waitForFunction(({ n, on }) => document.querySelector(`#view [data-home-merge="${n}"]`)?.getAttribute("aria-checked") === on && !document.querySelector(`#view [data-home-merge="${n}"][aria-busy]`),
      { n, on: input.add_issue !== undefined ? "true" : "false" }, { timeout: 5000 }).catch(() => wrong.push(`#${n} のスイッチを押しても変わらない`));
    const calls = await page.evaluate(() => window.__calls.filter((c) => c.tool === "set_merge").map((c) => c.input));
    if (JSON.stringify(calls.at(-1)) !== JSON.stringify(input)) wrong.push(`#${n} のスイッチで送った set_merge が違う: ${JSON.stringify(calls)}`);
  };
  /** 「すべて」の api#88 のスイッチは、押しても送らない。 */
  const pressAll = async () => {
    // aria-disabled の要素は playwright が押さずに待つので、押せないことを確かめるために force で押す
    await page.click('#view [data-home-merge="88"]', { force: true });
    await page.waitForTimeout(200);
    if (await page.evaluate(() => window.__calls.some((c) => c.tool === "set_merge"))) wrong.push("「すべて」のスイッチを押すと set_merge を送る");
  };
  if (width > 800) {
    const got = await cards();
    if (got.length !== 4) wrong.push(`列の数が違う: ${got.map((c) => c.no)}`);
    check(got, "初め");
    await shoot();
    await pressAll();
    // #618 を付け、#621 を外す
    await press(618, { id: "den", add_issue: 618 });
    await press(621, { id: "den--サブ", remove_issue: 621 });
    check(await cards(), "押した後", { "#618": { on: "true" }, "#621": { on: "false" } });
    // 代用品の den の人格のマージ権が変わった
    const merges = await page.evaluate(() => ["den", "den--サブ"].map((id) => window.__homeData.personas.find((p) => p.id === id).merge).map((m) => [m.mode, m.issues]));
    if (JSON.stringify(merges) !== JSON.stringify([["issues", [618]], ["none", []]])) wrong.push(`人格のマージ権が変わらない: ${JSON.stringify(merges)}`);
    await shoot("toggled");
  } else {
    for (const [repo, n] of [["den", "621"], ["den", "618"], ["den", "652"], ["api", "88"]]) {
      await tabTo(page, `example/${repo}#${n}`);
      await page.waitForFunction((n) => document.querySelector("#hband .hno")?.textContent === `#${n}` && document.querySelector("#hissue .hcard"), n, { timeout: 5000 })
        .catch(() => wrong.push(`#${n} の列に替わらない`));
      check(await cards(), `#${n}`);
      await shoot(`issue-${n}`);
    }
    // 下のスイッチの丸（#1116・#1333）。#621 は PR #622 がオールグリーンでも、マージ権がオンなので鍵だけ
    const badges = (where, want) => switchBadges(page).then((got) => {
      if (JSON.stringify(got) !== JSON.stringify(want)) wrong.push(`${where}: 下のスイッチの丸が違う: ${JSON.stringify(got)}`);
    });
    await badges("初め", { "example/den#618": "", "example/den#621": "key", "example/api#88": "key", "example/den#652": "" });
    await pressAll();
    await tabTo(page, "example/den#618");
    await page.waitForFunction(() => document.querySelector("#hband .hno")?.textContent === "#618", null, { timeout: 5000 }).catch(() => {});
    await press(618, { id: "den", add_issue: 618 });
    check(await cards(), "押した後", { "#618": { on: "true" } });
    await badges("押した後", { "example/den#618": "key", "example/den#621": "key", "example/api#88": "key", "example/den#652": "" });
    await shoot("issue-618-on");
  }
  if (await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth)) wrong.push("ページが横にはみ出す");
  if (errors.length) wrong.push(`ページのエラー: ${errors.join(" / ")}`);
  await context.close();
  const name = `home-merge-${colorScheme}-${width}`;
  if (wrong.length) console.log(`FAIL ${name}\n  ${wrong.join("\n  ")}`);
  else console.log(`ok   ${name}`);
  return !wrong.length;
}

/**
 * 着手した PR の場面（#725。見本はキャンバスの「ホームの PR の列（#725）」の Pc1〜Pc3）。作業中に入れて着手した PR を、issue の列と混ぜて番号の順に並べる。
 * バーは PR のアイコン（open は --ok、ドラフトは --muted）と「🦊 den #617」と「PR」のピル。カードはタイトル・受け持ちと「PR #617」の行（ドラフトなら「ドラフト」のバッジ）。ブランチ名は出さない。
 * 直近に閉じた PR は、マージしたらマージのアイコン（--merged）、閉じたら閉じた PR のアイコン（--muted）。1 列の下のスイッチは PR のアイコンと「den #617」だけ（ピルは付けない）。
 * 撮る（home-pulls-<明暗>-<幅>.png。1 列では PR の列を開いた -pr（ドラフト）・-pr-open・-pr-merged・-pr-closed も）。
 */
export async function homePulls({ browser, origin, out, size }) {
  const { width, height, options, colorScheme } = size;
  const context = await browser.newContext({ viewport: { width, height }, colorScheme, ...options });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.addInitScript(fakeTransport);
  await page.addInitScript(homeStub, homeData(Date.now(), false, false, false, "pulls"));
  await page.goto(`${origin}/`, { waitUntil: "load" });
  const wrong = [];
  await page.waitForFunction(() => document.querySelectorAll("#tlStream > li.sep").length >= 9 && !document.querySelector("#htl .hmore"), null, { timeout: 8000 })
    .catch(() => wrong.push("タイムラインを読み終えない"));
  await page.evaluate(() => document.fonts.ready);
  const shoot = async (suffix) => {
    await page.mouse.move(0, 0);
    await page.screenshot({ path: `${out}/${["home-pulls", colorScheme, width, suffix].filter(Boolean).join("-")}.png`, animations: "disabled" });
  };
  const want = await page.evaluate(() => {
    const probe = (v) => {
      const el = document.createElement("span");
      el.style.color = `var(${v})`;
      document.body.append(el);
      const c = getComputedStyle(el).color;
      el.remove();
      return c;
    };
    return { ok: probe("--ok"), merged: probe("--merged"), muted: probe("--muted") };
  });
  const wantNos = ["#617", "#618", "#621", "#623", "#611", "#609", "#607"];
  // [class, 色]。#617 はドラフト、#623 は open、#611 はマージ、#609 は閉じた、#607 は閉じ方が分からない（閉じた形）
  const wantIcons = [["hic shut", want.muted], ["hic", want.ok], ["hic", want.ok], ["hic pr", want.ok], ["hic merged", want.merged], ["hic shut", want.muted], ["hic shut", want.muted]];
  if (width > 800) {
    const cols = await page.evaluate(() => {
      const text = (el) => el.textContent.replace(/\s+/g, " ").trim();
      const box = document.getElementById("hcols");
      const pill = document.querySelector(".hiss .hib .hpill");
      const ps = pill && getComputedStyle(pill);
      const draft = document.querySelector(".hiss .hcard .hst.st-draft");
      const ds = draft && getComputedStyle(draft);
      return {
        nos: [...box.querySelectorAll(".hiss .hib .hno")].map(text),
        heads: [...box.querySelectorAll(".hiss .hib")].map(text),
        icons: [...box.querySelectorAll(".hiss .hib .hic")].map((ic) => [ic.className, getComputedStyle(ic).color]),
        cards: [...box.querySelectorAll(".hiss .hcard")].map((c) => [text(c.querySelector(".howner")), [...c.querySelectorAll(".hpr")].map(text)]),
        hrefs: [...box.querySelectorAll(".hiss .hib a.hhead")].map((a) => a.getAttribute("href")),
        // 枠の太さは倍率（大きな画面は 0.875 倍）で割り戻して 1px
        pill: ps && { border: `${Math.round(parseFloat(ps.borderTopWidth) * (document.documentElement.currentCSSZoom || 1) * 100) / 100}px ${ps.borderTopStyle}`, radius: ps.borderTopLeftRadius, size: ps.fontSize, color: ps.color },
        draft: ds && { color: ds.color, bg: ds.backgroundColor },
        branch: box.textContent.includes("feat/") || box.textContent.includes("polar/617"),
      };
    });
    const surface2 = await page.evaluate(() => { const el = document.createElement("span"); el.style.background = "var(--surface-2)"; document.body.append(el); const c = getComputedStyle(el).backgroundColor; el.remove(); return c; });
    if (JSON.stringify(cols.nos) !== JSON.stringify(wantNos)) wrong.push(`PR と issue を番号の順に混ぜない: ${JSON.stringify(cols.nos)}`);
    if (JSON.stringify(cols.icons) !== JSON.stringify(wantIcons)) wrong.push(`帯の印が違う: ${JSON.stringify(cols.icons)} / ${JSON.stringify(wantIcons)}`);
    const wantHeads = ["🦊 den#617PR", "🦊 den#618", "🦊 den#621", "🦊 den#623PR", "🦊 den#611PR", "🦊 den#609PR", "🦊 den#607PR"];
    if (JSON.stringify(cols.heads) !== JSON.stringify(wantHeads)) wrong.push(`帯の字とピルが違う: ${JSON.stringify(cols.heads)}`);
    const wantCards = [
      ["オーナー 🦊 den/サブ", ["PR #617ドラフト"]],
      ["オーナー 🦊 den", ["PR はまだ"]],
      ["オーナー 🦊 den/サブ", ["PR #622"]],
      ["オーナー 🦊 den/デザイン", ["PR #623"]],
      ["オーナー 🦊 den/デザイン", ["PR #611マージ"]],
      ["オーナー 🦊 den/バグ", ["PR #609閉じた"]],
      ["オーナー 🦊 den/バグ", ["PR #607閉じた"]],
    ];
    if (JSON.stringify(cols.cards) !== JSON.stringify(wantCards)) wrong.push(`カードが違う: ${JSON.stringify(cols.cards)}`);
    if (!cols.hrefs[0]?.includes("issue=617")) wrong.push(`PR の帯がその PR のイシューの詳細へのリンクでない: ${cols.hrefs[0]}`);
    if (JSON.stringify(cols.pill) !== JSON.stringify({ border: "1px solid", radius: "999px", size: "11px", color: want.muted })) wrong.push(`ピルの形が違う: ${JSON.stringify(cols.pill)}`);
    if (JSON.stringify(cols.draft) !== JSON.stringify({ color: want.muted, bg: surface2 })) wrong.push(`「ドラフト」の札の色が違う: ${JSON.stringify(cols.draft)}`);
    if (cols.branch) wrong.push("ブランチ名を出している");
    await shoot();
  } else {
    const sw = () => page.evaluate(() => {
      const bar = document.getElementById("hswitch");
      return {
        tabs: bar ? [...bar.querySelectorAll("button")].map((x) => x.textContent.replace(/\s+/g, " ").trim()) : null,
        pills: bar ? bar.querySelectorAll(".hpill").length : null,
        icons: bar ? [...bar.querySelectorAll("button[data-home-tab] .hic")].map((ic) => [ic.className, getComputedStyle(ic).color]) : null,
        band: document.getElementById("hband")?.textContent.replace(/\s+/g, " ").trim() ?? null,
        bandIcon: (() => { const ic = document.querySelector("#hband .hic"); return ic ? [ic.className, getComputedStyle(ic).color] : null; })(),
        overflow: document.documentElement.scrollWidth > document.documentElement.clientWidth,
      };
    });
    const s1 = await sw();
    const wantTabs = ["タイムライン", ...wantNos.map((n) => `den ${n}`)];
    if (JSON.stringify(s1.tabs) !== JSON.stringify(wantTabs)) wrong.push(`スイッチの並びが違う: ${JSON.stringify(s1.tabs)}`);
    if (s1.pills !== 0) wrong.push("スイッチにピルを付けている");
    // スイッチのアイコンもバーと同じ色（対応中の issue のアイコンは、今までどおりほかの文字と同じ色なので比べない）
    const plain = (list) => list.map(([cls, color]) => [cls, cls === "hic" ? null : color]);
    if (JSON.stringify(plain(s1.icons ?? [])) !== JSON.stringify(plain(wantIcons))) wrong.push(`スイッチの印が違う: ${JSON.stringify(s1.icons)}`);
    if (s1.overflow) wrong.push("ページが横にはみ出す");
    await shoot();
    // PR の列をそれぞれ開いて撮る。ドラフト（-pr）、open（-pr-open）、マージした（-pr-merged）、閉じた（-pr-closed）
    const opens = [
      { n: 617, suffix: "pr", icon: ["hic shut", want.muted], card: "PR #617ドラフト" },
      { n: 623, suffix: "pr-open", icon: ["hic pr", want.ok], card: "PR #623" },
      { n: 611, suffix: "pr-merged", icon: ["hic merged", want.merged], card: "PR #611マージ" },
      { n: 609, suffix: "pr-closed", icon: ["hic shut", want.muted], card: "PR #609閉じた" },
    ];
    for (const o of opens) {
      await tabTo(page, `example/den#${o.n}`);
      await page.waitForFunction((n) => document.getElementById("hissue")?.dataset.hk === `example/den#${n}` && document.querySelector("#hissue .hcard"), o.n);
      const s = await sw();
      if (s.band !== `🦊 den#${o.n}PR`) wrong.push(`#${o.n} に替えた帯が違う: ${s.band}`);
      if (JSON.stringify(s.bandIcon) !== JSON.stringify(o.icon)) wrong.push(`#${o.n} の帯の印が違う: ${JSON.stringify(s.bandIcon)} / ${JSON.stringify(o.icon)}`);
      const card = await page.evaluate(() => [...document.querySelectorAll("#hissue .hcard .hpr")].map((p) => p.textContent.replace(/\s+/g, " ").trim()));
      if (JSON.stringify(card) !== JSON.stringify([o.card])) wrong.push(`#${o.n} のカードの PR が違う: ${JSON.stringify(card)}`);
      await shoot(o.suffix);
    }
  }
  if (errors.length) wrong.push(`ページのエラー: ${errors.join(" / ")}`);
  await context.close();
  const name = `home-pulls-${colorScheme}-${width}`;
  if (wrong.length) console.log(`FAIL ${name}\n  ${wrong.join("\n  ")}`);
  else console.log(`ok   ${name}`);
  return !wrong.length;
}

/**
 * PR のマージ先の場面（#734。見本はキャンバスの「PR のマージ先」の Bs5）。カードの PR の行の番号の後ろに、マージ先がデフォルトブランチ以外の PR（non_default_base）だけ
 * 「→ <ブランチ名>」のバッジ（--warn の字、--warn-soft の地、等幅、角丸）を出す。#621 の PR #622（release-2.0）に付き、api#88 の PR #90 には付かない。
 * 撮る（home-base-<明暗>-<幅>.png。1 列では #621 の列に替えた所）。
 */
export async function homeBase({ browser, origin, out, size }) {
  const { width, height, options, colorScheme } = size;
  const context = await browser.newContext({ viewport: { width, height }, colorScheme, ...options });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.addInitScript(fakeTransport);
  await page.addInitScript(homeStub, homeData(Date.now(), false, false, false, "base"));
  await page.goto(`${origin}/`, { waitUntil: "load" });
  const wrong = [];
  await page.waitForFunction(() => document.querySelectorAll("#tlStream > li.sep").length >= 9 && !document.querySelector("#htl .hmore"), null, { timeout: 8000 })
    .catch(() => wrong.push("タイムラインを読み終えない"));
  await page.evaluate(() => document.fonts.ready);
  if (width < 800) {
    await tabTo(page, "example/den#621");
    await page.waitForFunction(() => document.getElementById("hissue")?.dataset.hk === "example/den#621" && document.querySelector("#hissue .hcard"));
  }
  const got = await page.evaluate(() => {
    const probe = (prop, v) => {
      const el = document.createElement("span");
      el.style[prop] = `var(${v})`;
      el.style.fontFamily = "var(--font-mono)";
      document.body.append(el);
      const s = getComputedStyle(el);
      const c = prop === "color" ? s.color : s.backgroundColor;
      const mono = s.fontFamily;
      el.remove();
      return [c, mono];
    };
    const [warn, mono] = probe("color", "--warn");
    const [warnSoft] = probe("background", "--warn-soft");
    return {
      // 1 列では、選んだ #621 の列だけ（ほかの列も横に並べて描いてある）
      rows: [...document.querySelectorAll(document.getElementById("hissue") ? "#hissue .hcard .hpr" : ".hcard .hpr")].map((p) => {
        const tag = p.querySelector(".wbase");
        const s = tag && getComputedStyle(tag);
        const t = tag?.getBoundingClientRect(), b = p.getBoundingClientRect();
        return {
          text: p.textContent.replace(/\s+/g, " ").trim(),
          // バッジは番号（「PR #622」）のすぐ後ろ。長いブランチ名も PR の行の枠からはみ出さない
          afterNo: !!tag && /^PR #\d+$/.test(tag.previousElementSibling?.textContent ?? ""),
          // 番号は 1 行のまま（バッジに押されて折り返さない）
          noOneLine: (() => { const n = tag?.previousElementSibling; return !n || n.getClientRects().length === 1 && n.getBoundingClientRect().height < 30; })(),
          fits: !tag || (t.left >= b.left - 0.5 && t.right <= b.right + 0.5),
          cut: !!tag && tag.scrollWidth > tag.clientWidth,
          look: s && { color: s.color === warn, bg: s.backgroundColor === warnSoft, mono: s.fontFamily === mono, round: parseFloat(s.borderTopLeftRadius) > 0 },
        };
      }),
      overflow: document.documentElement.scrollWidth > document.documentElement.clientWidth,
    };
  });
  const mine = ["PR #622→ release-2.0", `PR #624→ ${HOME_LONG_BASE}`];
  const want = width < 800 ? mine : ["PR はまだ", ...mine, "PR #90"];
  if (JSON.stringify(got.rows.map((r) => r.text)) !== JSON.stringify(want)) wrong.push(`カードの PR の行が違う: ${JSON.stringify(got.rows.map((r) => r.text))}`);
  for (const r of got.rows) {
    if (!r.fits) wrong.push(`${r.text} の札が PR の行からはみ出す`);
    if (!r.noOneLine) wrong.push(`${r.text} の番号が札に押されて折り返す`);
  }
  if (!got.rows.find((r) => r.text.startsWith("PR #624"))?.cut) wrong.push("長いブランチ名を「…」に詰めていない");
  for (const r of got.rows.filter((x) => x.look)) {
    if (!r.afterNo) wrong.push(`${r.text} の札が番号の後ろにない`);
    if (!Object.values(r.look).every(Boolean)) wrong.push(`${r.text} の札の形が違う: ${JSON.stringify(r.look)}`);
  }
  if (got.overflow) wrong.push("ページが横にはみ出す");
  await page.mouse.move(0, 0);
  await page.screenshot({ path: `${out}/home-base-${colorScheme}-${width}.png`, animations: "disabled" });
  if (errors.length) wrong.push(`ページのエラー: ${errors.join(" / ")}`);
  await context.close();
  const name = `home-base-${colorScheme}-${width}`;
  if (wrong.length) console.log(`FAIL ${name}\n  ${wrong.join("\n  ")}`);
  else console.log(`ok   ${name}`);
  return !wrong.length;
}

/**
 * PR の変化量の場面（#1133）。カードの PR の行の番号のすぐ後ろ、マージ先のバッジの前に「+38 −15」を、ファイルが 100 を超える PR は「100+ files」だけを出す。
 * マージされた PR（#611 と、直近に閉じた #652 の PR #654）にも出し、マージせずに閉じた PR には出さない。幅が足りなければ、変化量は縮めずにマージ先のバッジを「…」に詰め、それでも入らなければバッジを次の行に折り返す。着手した PR の列（#617・#623）も同じ形。
 * 撮る（home-diff-<明暗>-<幅>.png と、#621・#623 の列まで横に送った -issue、#611・#652 の列まで送った -merged。1 列では、PR が複数の issue の列 -issue、着手した PR の列 -pr・-pr-many、マージされた PR の列 -pr-merged・-merged）。
 */
export async function homeDiff({ browser, origin, out, size }) {
  const { width, height, options, colorScheme } = size;
  const context = await browser.newContext({ viewport: { width, height }, colorScheme, ...options });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const data = { ...homeData(Date.now(), false, false, false, "pulls"), pages: true };
  const lines = (added, removed) => ({ many_files: false, added, removed, kinds: [], excluded: { added: 51, removed: 7 } });
  const many = { many_files: true, added: 1996, removed: 249 };
  const of = (n) => data.issues.find((i) => i.issue === n);
  const url = (n) => `https://github.com/example/den/pull/${n}`;
  Object.assign(of(617), { diff: lines(1204, 386), non_default_base: HOME_LONG_BASE });
  // #623（着手した PR の列）と #622 はオールグリーン（#1147）。番号の後ろに緑の丸のチェックを出す（want では ✓）
  Object.assign(of(623), { diff: many, all_green: true });
  of(611).diff = lines(212, 8);
  // 直近に閉じた issue を、マージされた #611 の隣に
  data.issues.splice(data.issues.indexOf(of(611)) + 1, 0, {
    ...of(621), issue: 652, title: "ホームのタイムラインから、出来事の行の issue の札を外す", url: "https://github.com/example/den/issues/652",
    working: [], closed_at: Date.now() - 40 * 60_000, state_reason: "completed", events: [], questions: [], findings: [],
    pulls: [{ number: 653, state: "closed", url: url(653) }, { number: 654, state: "merged", url: url(654), diff: lines(64, 120) }],
  });
  of(621).pulls = [
    { number: 619, state: "closed", url: url(619) },
    { number: 622, state: "open", url: url(622), diff: lines(38, 15), non_default_base: HOME_LONG_BASE, all_green: true },
    { number: 624, state: "open", url: url(624), diff: many, non_default_base: "release-2.0" },
    { number: 625, state: "open", url: url(625) },
  ];
  await page.addInitScript(fakeTransport);
  await page.addInitScript(homeStub, data);
  await page.goto(`${origin}/`, { waitUntil: "load" });
  const wrong = [];
  await page.waitForFunction(() => document.querySelectorAll("#tlStream > li.sep").length >= 9 && !document.querySelector("#htl .hmore"), null, { timeout: 8000 })
    .catch(() => wrong.push("タイムラインを読み終えない"));
  await page.evaluate(() => document.fonts.ready);
  const want = {
    617: [`PR #617|+1,204 −386|→ ${HOME_LONG_BASE}|ドラフト`],
    621: ["PR #619|閉じた", `PR #622|✓|+38 −15|→ ${HOME_LONG_BASE}`, "PR #624|100+ files|→ release-2.0", "PR #625"],
    623: ["PR #623|✓|100+ files"],
    611: ["PR #611|+212 −8|マージ"],
    652: ["PR #653|閉じた", "PR #654|+64 −120|マージ"],
    609: ["PR #609|閉じた"],
  };
  /** root の中のカードの PR の行が want のとおりか。 */
  const check = async (n, root) => {
    const rows = await page.evaluate(([n, root]) => {
      const col = [...document.querySelectorAll(root)].find((c) => !n || c.querySelector(".hno")?.textContent === `#${n}`);
      return [...(col?.querySelectorAll(".hcard .hpr") ?? [])].map((p) => {
        const b = p.getBoundingClientRect();
        const diff = p.querySelector(".wdiff"), base = p.querySelector(".wbase");
        const inside = [...p.children].every((x) => x.getBoundingClientRect().right <= b.right + 0.5);
        return {
          // オールグリーンの印（.agreen。字のない緑の丸のチェック）は ✓ と書く
          text: [...p.children].filter((x) => x.localName === "span").map((x) => (x === diff ? [...x.children].map((y) => y.textContent.trim()).join(" ") : x.classList.contains("agreen") ? "✓" : x.textContent.trim())).join("|"),
          href: p.getAttribute("href"), inside, whole: !diff || (diff.scrollWidth <= diff.clientWidth + 1 && diff.getBoundingClientRect().height < 30), cut: !!base && base.scrollWidth > base.clientWidth,
        };
      });
    }, [n, root]);
    if (JSON.stringify(rows.map((r) => r.text)) !== JSON.stringify(want[n ?? ""] ?? want[current])) wrong.push(`#${n ?? current} の PR の行が違う: ${JSON.stringify(rows.map((r) => r.text))}`);
    for (const r of rows) {
      // issue の列は、PR が複数でも直近に閉じたものでも、どの行もその issue。着手した PR の列は、その PR（#1197）
      if (r.href !== issueUrl("den", n ?? current)) wrong.push(`${r.text} が #${n ?? current} のイシューの詳細へのリンクでない: ${r.href}`);
      if (!r.inside) wrong.push(`${r.text} が枠からはみ出す`);
      if (!r.whole) wrong.push(`${r.text} の変化量が縮むか折り返す`);
      if (r.text.includes(HOME_LONG_BASE) && !r.cut) wrong.push(`${r.text} のマージ先を「…」に詰めていない`);
    }
  };
  let current = null;
  const shoot = async (suffix) => {
    await page.mouse.move(0, 0);
    await page.screenshot({ path: `${out}/${["home-diff", colorScheme, width, suffix].filter(Boolean).join("-")}.png`, animations: "disabled" });
  };
  if (width > 800) {
    for (const n of Object.keys(want)) await check(n, ".hiss");
    await shoot();
    // #621 と #623、#611 と #652 の列が見える所まで横に送る
    for (const [n, suffix] of [[623, "issue"], [652, "merged"]]) {
      await page.evaluate((n) => [...document.querySelectorAll(".hiss")].find((c) => c.querySelector(".hno")?.textContent === `#${n}`).scrollIntoView({ inline: "end", block: "nearest", behavior: "instant" }), n);
      await shoot(suffix);
    }
  } else {
    // 下のスイッチの丸（#1333）。マージ権がオフで、開いた PR #622 がオールグリーンの #621 と、オールグリーンの着手した PR #623 にチェック
    const got = await switchBadges(page);
    const wantBadges = Object.fromEntries(Object.keys(got).map((k) => [k, ["example/den#621", "example/den#623"].includes(k) ? "ok" : ""]));
    if (JSON.stringify(got) !== JSON.stringify(wantBadges)) wrong.push(`下のスイッチの丸が違う: ${JSON.stringify(got)}`);
    for (const [n, suffix] of [[621, "issue"], [617, "pr"], [623, "pr-many"], [611, "pr-merged"], [652, "merged"], [609, null]]) {
      current = n;
      await tabTo(page, `example/den#${n}`);
      await page.waitForFunction((k) => document.getElementById("hissue")?.dataset.hk === `example/den#${k}` && document.querySelector("#hissue .hcard"), n);
      await check(null, "#hissue");
      if (suffix) await shoot(suffix);
    }
  }
  if (await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth)) wrong.push("ページが横にはみ出す");
  // 着手した PR の列の PR の行を押すと、その PR を開く（1 列では、最後に開いた #609 の列）
  const pull = issueUrl("den", width > 800 ? 617 : 609);
  await page.click(`.hcard a.hpr[href="${pull}"]`, { timeout: 5000 }).catch(() => {});
  await page.waitForFunction((to) => location.pathname + location.search === to, pull, { timeout: 5000 })
    .catch(async () => wrong.push(`着手した PR の列の PR の行を押しても ${pull} へ移らない: ${await page.evaluate(() => location.pathname + location.search)}`));
  if (errors.length) wrong.push(`ページのエラー: ${errors.join(" / ")}`);
  await context.close();
  const name = `home-diff-${colorScheme}-${width}`;
  if (wrong.length) console.log(`FAIL ${name}\n  ${wrong.join("\n  ")}`);
  else console.log(`ok   ${name}`);
  return !wrong.length;
}

/** 要約待ちの場面（#740）で、要約（digest）をまだ持たないメッセージの本文。一番上の den/デザイン の報告（#621）と、#618 でぶら下げた den の返事。 */
const PENDING_BODIES = ["PR #622 の見た目を撮って見ました。直す点はありません。", "ありがとう。PR を出したら知らせてください。"];
/** 要約待ちの場面の、メッセージ本体と結び付かない人格の talk の記録（届かずの通知）の文。 */
const UNLINKED_TEXT = "💻 polar にメッセージ（届かず）";

/**
 * 要約待ちの場面（#740。見本はキャンバスの「ホームの要約待ち」の Dt1・Dt2）。要約がまだないメッセージ本体の記録は、人格のログと同じ点 3 つの明滅だけを出し、
 * 送った側の見出し（summary）は出さない。タイムラインの吹き出し（最初の吹き出しとぶら下げた返事）は点に合わせて小さくなり、issue の列の投稿は枠がないので点だけ。
 * 吹き出しを押すと、話した側の人格の記録として詳細を開く。
 * メッセージ本体と結び付かない人格の talk の記録（api の届かずの通知。タイムラインと api#88 の列）は要約が付かないので、記録の文を出す。
 * 撮る（home-pending-<明暗>-<幅>.png。1 列では #621 の列に替えた所も -issue で撮る）。
 */
export async function homePending({ browser, origin, out, size }) {
  const { width, height, options, colorScheme } = size;
  const context = await browser.newContext({ viewport: { width, height }, colorScheme, ...options });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const data = { ...homeData(Date.now()), pages: true };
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
  const now = Date.now();
  const unlinked = {
    seq: Math.max(...data.timeline.map((e) => e.seq)) + 1, at: now - 10 * MIN, kind: "talk", text: UNLINKED_TEXT, tags: ["talk"], persona: "api", persona_name: "api",
    direction: "sent", peer: "polar", peer_name: "polar",
  };
  data.timeline.unshift({ ...unlinked, repo: "api", issues: ["example/api#88"] });
  data.issues.find((i) => i.issue === 88).events.unshift(unlinked);
  await page.addInitScript(fakeTransport);
  await page.addInitScript(homeStub, data);
  await page.goto(`${origin}/`, { waitUntil: "load" });
  const wrong = [];
  const one = width < 800;
  await page.waitForFunction(() => document.querySelectorAll("#tlStream > li.sep").length >= 9 && !document.querySelector("#htl .hmore"), null, { timeout: 8000 })
    .catch(() => wrong.push("タイムラインを読み終えない"));
  await page.evaluate(() => document.fonts.ready);
  const shoot = async (suffix) => {
    await page.mouse.move(0, 0);
    await page.waitForTimeout(150);
    await page.screenshot({ path: `${out}/${["home-pending", colorScheme, width, suffix].filter(Boolean).join("-")}.png`, animations: "disabled" });
  };
  /** 点 3 つの形（人格のログと同じ .dots、role="img"、「要約を作っています」、点が 3 つ）。 */
  const dotsOk = (el) => {
    const d = el?.querySelector(".dots");
    return !!d && d.getAttribute("role") === "img" && d.getAttribute("aria-label") === "要約を作っています" && d.querySelectorAll("i").length === 3 && el.textContent.trim() === "";
  };
  const tl = await page.evaluate(({ dotsOk, text }) => {
    const ok = new Function(`return ${dotsOk}`)();
    const s = document.getElementById("tlStream");
    const bubs = [...s.querySelectorAll(".bub")];
    const pending = bubs.filter((b) => b.querySelector(".dots"));
    const done = bubs.find((b) => !b.querySelector(".dots"));
    const w = (el) => el.getBoundingClientRect().width;
    return {
      top: pending.filter((b) => b.parentElement.matches("#tlStream > li.msg")).length,
      reply: pending.filter((b) => b.closest(".th")).length,
      shapes: pending.every(ok),
      // 吹き出しは点に合わせて小さくなる（点の幅に、左右の余白と枠を足しただけ）
      small: pending.map((b) => Math.round(w(b) - w(b.querySelector(".dots")))),
      doneWidth: done ? Math.round(w(done)) : null,
      summary: s.textContent.includes("仮の見出し"),
      open: pending.map((b) => [b.dataset.tlOpen ?? null, b.getAttribute("role")]),
      unlinked: bubs.filter((b) => b.textContent.trim() === text).length,
    };
  }, { dotsOk: dotsOk.toString(), text: UNLINKED_TEXT });
  if (tl.top !== 1 || tl.reply !== 1) wrong.push(`タイムラインの要約待ちの吹き出しの数が違う（最初の吹き出し 1・ぶら下げた返事 1）: ${JSON.stringify([tl.top, tl.reply])}`);
  if (!tl.shapes) wrong.push("要約待ちの吹き出しの中身が、人格のログと同じ点 3 つ（「要約を作っています」）だけでない");
  if (tl.small.some((d) => d > 40)) wrong.push(`要約待ちの吹き出しが点に合わせて小さくならない（点の幅との差）: ${JSON.stringify(tl.small)}`);
  if (tl.summary) wrong.push("要約待ちのメッセージに、送った側の見出しを出している");
  if (tl.unlinked !== 1) wrong.push(`メッセージ本体と結び付かない talk の出来事の吹き出しに、出来事の文を出していない: ${tl.unlinked}`);
  if (JSON.stringify(tl.open) !== JSON.stringify([["den--デザイン", "button"], ["den", "button"]])) wrong.push(`要約待ちの吹き出しを押して開く所が違う: ${JSON.stringify(tl.open)}`);
  // issue の列の #621 の投稿（den/デザイン の報告）は、枠がないので点だけ
  if (one) {
    await shoot("");
    await tabTo(page, "example/den#621");
    await page.waitForFunction(() => document.getElementById("hissue")?.dataset.hk === "example/den#621" && document.querySelector("#hissue .hcard"));
  }
  const sel = one ? "#hissue" : '.hiss[aria-label="den #621"]';
  const col = await page.evaluate(({ sel, dotsOk }) => {
    const ok = new Function(`return ${dotsOk}`)();
    const box = document.querySelector(sel);
    if (!box) return null;
    const posts = [...box.querySelectorAll(".hp .hpx")].filter((x) => x.querySelector(".dots"));
    const dots = posts[0]?.querySelector(".dots");
    const s = dots && getComputedStyle(posts[0]);
    return {
      n: posts.length,
      shape: posts.every(ok),
      bare: posts.every((x) => !x.querySelector(".bub")) && !!s && s.borderTopStyle === "none" && s.backgroundColor === "rgba(0, 0, 0, 0)",
      summary: box.textContent.includes("仮の見出し"),
    };
  }, { sel, dotsOk: dotsOk.toString() });
  if (!col) wrong.push(`#621 の列がない: ${sel}`);
  else {
    if (col.n !== 1 || !col.shape) wrong.push(`#621 の列の要約待ちの投稿が、点 3 つだけでない: ${JSON.stringify(col)}`);
    if (!col.bare) wrong.push("#621 の列の要約待ちの投稿に枠か地がある");
    if (col.summary) wrong.push("#621 の列で、要約待ちのメッセージに送った側の見出しを出している");
  }
  await shoot(one ? "issue" : "");
  // api#88 の列の、メッセージ本体と結び付かない talk の記録の投稿は、記録の文
  if (one) {
    await tabTo(page, "example/api#88");
    await page.waitForFunction(() => document.getElementById("hissue")?.dataset.hk === "example/api#88" && document.querySelector("#hissue .hcard"));
  }
  const plain = await page.evaluate(({ sel, text }) => {
    const box = document.querySelector(sel);
    return box ? [...box.querySelectorAll(".hp .hpx")].filter((x) => x.textContent.trim() === text && !x.querySelector(".dots")).length : null;
  }, { sel: one ? "#hissue" : '.hiss[aria-label="api #88"]', text: UNLINKED_TEXT });
  if (plain !== 1) wrong.push(`api#88 の列で、メッセージ本体と結び付かない talk の出来事に出来事の文を出していない: ${plain}`);
  // 押すと、話した側の人格の、そのメッセージを中心に詳細を開く
  if (one) {
    await tabTo(page, "timeline").catch(() => {});
    await page.waitForSelector("#tlStream .bub .dots", { timeout: 5000 }).catch(() => wrong.push("タイムラインに戻せない"));
  }
  const target = await page.evaluate(() => {
    const b = document.querySelector("#tlStream > li.msg > .bub[data-tl-open]:has(.dots)");
    return b ? { id: b.dataset.tlOpen, seq: Number(b.dataset.tlSeq) } : null;
  });
  if (!target) wrong.push("押せる要約待ちの吹き出しがない");
  else {
    await page.click("#tlStream > li.msg > .bub[data-tl-open]:has(.dots)");
    await page.waitForFunction((url) => location.pathname + location.search === url && document.getElementById("record"), recordUrl(target), { timeout: 5000 })
      .catch(async () => wrong.push(`要約待ちの吹き出しを押しても、話した側の人格の記録の詳細を開かない: ${await page.evaluate(() => location.pathname + location.search)}`));
  }
  if (errors.length) wrong.push(`ページのエラー: ${errors.join(" / ")}`);
  await context.close();
  const name = `home-pending-${colorScheme}-${width}`;
  if (wrong.length) console.log(`FAIL ${name}\n  ${wrong.join("\n  ")}`);
  else console.log(`ok   ${name}`);
  return !wrong.length;
}

/**
 * ホームの崩れた形（撮らずに確かめる）。variant は:
 * - homeNull: den がホームのリビジョンを返さない（hello の home が null）。つながった時点で 1 回読む（「読み込み中…」で止まらない）
 * - issuesFail: 対応中の issue を読めない。列（1 列ではスイッチの代わり）に読めなかったことを出す
 */
export const HOME_VARIANTS = ["homeNull", "issuesFail"].flatMap((variant) => [SIZES[1], SIZES[2]].map((s) => ({ ...s, colorScheme: "dark", variant })));

export async function homeVariant({ browser, origin, size }) {
  const { width, height, options, colorScheme, variant } = size;
  const context = await browser.newContext({ viewport: { width, height }, colorScheme, ...options });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const data = { ...homeData(Date.now()), opts: { [variant]: true } };
  await page.addInitScript(fakeTransport);
  await page.addInitScript(homeStub, data);
  await page.goto(`${origin}/`, { waitUntil: "load" });
  const wrong = [];
  if (variant === "homeNull") {
    await page.waitForSelector("#tlStream > li", { timeout: 8000 }).catch(() => wrong.push("ホームの版がない den で、タイムラインを読まない（読み込み中のまま）"));
    const issues = await page.evaluate(() => window.__calls.filter((c) => c.tool === "list_working_issues").length);
    if (!issues) wrong.push("ホームの版がない den で、対応中の issue を読まない");
  } else {
    const sel = width > 800 ? "#hissFail" : "#hswitch.hfail";
    await page.waitForSelector(sel, { timeout: 8000 }).catch(() => wrong.push(`対応中の issue を読めないときに、読めなかったことを出さない（${sel}）`));
    const text = await page.evaluate((sel) => document.querySelector(sel)?.textContent.replace(/\s+/g, " ").trim() ?? null, sel);
    if (!text?.includes("対応中の issue を読み込めませんでした")) wrong.push(`読めなかったときの文が違う: ${text}`);
    if (await page.$("#hswitch [data-home-tab]")) wrong.push("読めなかったのに、スイッチを出している");
  }
  if (errors.length) wrong.push(`ページのエラー: ${errors.join(" / ")}`);
  await context.close();
  const name = `home-${variant}-${width}`;
  if (wrong.length) console.log(`FAIL ${name}\n  ${wrong.join("\n  ")}`);
  else console.log(`ok   ${name}`);
  return !wrong.length;
}
