// コンソールのホーム（#624）。人格をまたいだタイムラインと、対応中の issue の列の読み込みと描画。
// 文脈（ctx）を受けて関数を返す。den を呼ぶインターフェース（port）と、ほかのモジュールの関数（絞り込みのボタン、ドロワーの出し方）は、使うときに ctx から読む。
//
// ホームは、表示する人格がいないコンソール（scopedTo が null。アドレスは /）。コンソールを開いた最初の画面で、レールの「ホーム」（view-rail.js）からも移る。
// - タイムライン（list_timeline）: 全リポジトリの人格（オンラインかによらない）の動きを、ログの流れの形（人格ごとの段、吹き出し、記録の行）で新しいものを上に並べる（timeline.js）。
//   人格の質問のカード（list_questions を全リポジトリで。questions.js）も、質問した人格の段に聞いた時刻の位置で置き、その場で答えられる（#656）。
// - 対応中の issue の列（list_working_issues）: タイムラインの右に、リポジトリごと、番号の順に 1 本ずつ。結んだ記録・質問の間に、レビューの指摘を回ごとに挟む（#625）。
//   その後ろに、直近に閉じた issue（den が 3 件まで返す）を同じ列の形で並べる。見出しのアイコンは、PR をマージしたものはマージ、ほかは閉じた理由で、完了は丸囲みのチェック、見送りは丸に斜線（#657）。
// ペインを並べる幅（2 列以上）では、タイムライン（460px）と issue の列（330px）を横に並べ、画面の幅にはそろえずに横にスクロールする。
// バー（ホーム、オンラインの数、絞り込み）はタイムラインの列だけに付け、絞り込みはタイムラインにだけ効く。
// 1 列では、タイムラインと issue の列を画面の幅で横に並べ、左右に払うか下のスイッチ（横にスクロール）で切り替える（#1255）。
// 読むのはホームにいる間だけで、変化の通知がつながったとき（hello。リビジョンがなくても 1 回）と、den のホームのリビジョン（hello と home）が変わったとき。
// 対応中の issue は、リポジトリの画面のイシューの一覧を出している間も読む（対応中の行に最後の記録を添える。lastRecord）。
// 読み直しは MIN_GAP に 1 回まで。リビジョンが変わったら、タイムラインは一番新しいページを読んで新しい記録を前に足す。
import { html, nothing } from 'lit-html';
import { repeat } from 'lit-html/directives/repeat.js';
import { arr, mergeOf, mergeRec, peerLabel } from './apply.js';
import { $, REDUCED, baseTag, byId, cssZoom, digestDots, eventsAll, feedHas, fullName, knownTags, lineItem, mainOf, paneStep, rel, revealTab, scopedTo, set, stamp, state, talkShown, who } from './common.js';
import { ISSUE_DONE_SVG, ISSUE_SKIP_SVG, ISSUE_SVG, KEY_SVG, MERGED_SVG, PR_CLOSED_SVG, PR_SVG, UP_SVG, allGreenMark, subagentMark, tagIcons, tagSvg } from './icons.js';
import { diffHome } from './diff-size.js';
import { findingBits } from './findings.js';
import { ownPairs } from './pair.js';
import { actLabel } from './talk-kinds.js';
import { LIAISON_NAME, buildTimeline, homeEvent, isLiaison, isMessageBody, isShared, withLines } from './timeline.js';
import { daysAgo } from './zoom.js';

/** state に足すもの。home は { timeline: { events, more } | null, read: 最後に読み直したタイムラインの記録（開いている詳細に当てる。view-zoom.js） | null, timelineError, issues: 対応中の issue | null, issuesError }。homeTab は 1 列で見せる列。 */
export const HOME_STATE = { home: { timeline: null, read: null, timelineError: null, issues: null, issuesError: null }, homeTab: 'timeline' };

/** タイムラインを 1 回に読む件数。確かめ（test/panel/shots-home.mjs）では window.DEN_HOME_PAGE で小さくする。 */
const PAGE = Number(window.DEN_HOME_PAGE) || 50;
/** 読めなかったときに読み直すまでの間。読み足しに失敗したときは OLDER_RETRY（確かめでは window.DEN_HOME_OLDER_RETRY で短くする）。 */
const RETRY = 30e3, OLDER_RETRY = Number(window.DEN_HOME_OLDER_RETRY) || 5e3;
/** 読み直しの間隔の下限。リビジョンが続けて変わっても、この間に 1 回まで読む。 */
const MIN_GAP = 3e3;
/** リビジョンが変わったときに、持っている一番新しい記録と重なるまでさかのぼるページの数。届かなければ読み直す。 */
const CATCH_UP = 4;
/** タイムラインの下端からこの距離まで来たら、続きを読む。 */
const OLDER_AT = 600;
/** 届いて上に足した項目を広げる時間（#679）。 */
const GROW_MS = 250;
/** 1 列のスイッチのタイムラインの鍵。issue の列の鍵は issueKey。 */
const TIMELINE = 'timeline';
const issueKey = i => `${i.repo_full}#${i.issue}`;
/** 対応中の後ろに並べる、直近に閉じた issue か（#657）。 */
const isClosed = i => i.closed_at !== null && i.closed_at !== undefined;
/** 作業中に入れて着手した PR の項目か（list_working_issues の kind。#723・#725）。 */
const isPull = i => i.kind === 'pull';
/** PR の状態。バッジの言い方はイシューの一覧と同じ（「マージ」「閉じた」）。open の PR にはバッジを出さない。リポジトリの画面のイシューの詳細（view-issue.js）も使う。 */
export const PR_STATE = { open: { word: null, icon: PR_SVG }, merged: { word: 'マージ', icon: MERGED_SVG }, closed: { word: '閉じた', icon: PR_CLOSED_SVG } };
/** den の MCP のツール record_findings の呼び出しの記録のツールの名前（mcp__<den で終わるサーバー>__record_findings。src/talk.ts の denToolOf と同じ見方）。 */
const RECORD_FINDINGS = /^mcp__.*den__record_findings$/;

export function createHome(ctx) {
  let versions = null; // den のホームのリビジョン（最後に届いたもの）
  // タイムラインを読んだリビジョンの鍵、読んでいるか、世代、次に読んでよい時刻（読めなかったときの待ちと、間隔の下限）
  let tlKey = null, tlBusy = false, tlGen = 0, tlWait = 0;
  let isKey = null, isBusy = false, isGen = 0, isWait = 0; // issue の列
  let olderBusy = false, olderStuck = null, olderWait = 0;
  let wake = null; // 待ちが明けたときに描き直す予定

  const atHome = () => !scopedTo;
  /** リポジトリの画面のイシューの一覧を出しているか。対応中の行に最後の記録を添えるので（lastRecord）、対応中の issue を読む。 */
  const listsIssues = () => state.repoView === 'issues';
  const homeOf = () => state.home;
  const patch = p => set({ home: { ...state.home, ...p } });

  /** den のホームのリビジョン（hello の home と、home の通知）。 */
  function onHomeVersions(v) {
    if (!v || typeof v !== 'object') return;
    versions = v;
    // 会議の始まりと終わりでもリビジョンが上がるので、会議と共有のメモリの画面を開いていれば読み直す（view-meeting.js）
    ctx.meetingVersions(v);
    set({});
  }

  /** リビジョンの鍵。リビジョンがまだ届いていなければ（つながる前、つながらない）、初めの 1 回だけ読む鍵。 */
  const fullKey = () => (versions ? JSON.stringify(versions) : 'none');
  /** 読んでよいか。変化の通知がつながる（hello。ホームのリビジョンがなくても）か、切れたと分かるまで待つ。 */
  const homeReady = () => versions !== null || ctx.linkReady || state.link === 'down';
  /** ホームのリビジョンの鍵。まだ読まずに待つなら null（issue-log.js）。 */
  const homeRev = () => (homeReady() ? fullKey() : null);

  /**
   * 描き直すたびに呼ぶ。ホームにいてリビジョンが変わっていれば読み直す。初めは、変化の通知がつながる（hello。ホームのリビジョンがなくても）か、切れたと分かるまで待つ。
   * den はオンラインかによらず全人格の記録を返すので、オンラインの人格が増えても読み直さない。
   */
  function syncHome() {
    paneAfter();
    if (atHome()) {
      carryBack();
      freshAfter();
      growNew();
    }
    if (!ctx.port || !(atHome() || listsIssues())) return;
    const ready = homeReady();
    const now = Date.now();
    if (ready && !isBusy && isKey !== fullKey()) {
      if (now >= isWait) loadIssues();
      else wakeAt(isWait);
    }
    if (!atHome()) return;
    if (ready && !tlBusy && tlKey !== fullKey()) {
      if (now >= tlWait) loadTimeline();
      else wakeAt(tlWait);
    }
    fillShort();
    if (state.cols === 1) revealTab($('hswitch'));
  }

  /* ---------- 届いた項目をなめらかに出す（#679） ----------
     タイムラインと issue の列（.hscroll）で、届いて上に足した項目（前に描いた項目より上に新しくできた行）は、高さを 0 から広げつつ薄い色から出す。
     下の項目は、その分なめらかに押し下がる。動かすのは、描く前も後もその列の一番上（scrollTop が 0。倍率の丸めの分だけ許す）にいたときだけ。
     下の方を読んでいれば、ブラウザのスクロールアンカーが位置を保つ。動かしている間は、列のスクロールアンカーを止める（overflow-anchor: none）。
     列の要素が新しくなったとき（開いた、人格から戻った、列の数を替えた）、1 列でスイッチを替えたとき（data-hk）、前に描いた行がないとき（初めの読み込み）、
     タイムラインの絞り込みを替えたとき、さかのぼって読み足したとき（手元の一番古い記録が替わった）、reduced motion のときは動かさない。
     ただし、さかのぼって読み足して抜けた行（組の相手が届いた見回りの記録）は、読んでいる位置によらず縮めて消し、下の行をなめらかに上げる（closeGone）。
     行は lit-html の repeat が鍵ごとに使い回すので、前に描いた行の要素にないものを新しい行とみなす。前に描いた行のうち、並びの順を保つ一番長い組（stable）から
     外れた行は、順番が上へ移った行（ぶら下げた返事が届いた会話など）とみなし、新しい行と同じく広げる。一番下の stable の行より下にできた行は広げない。
     元の場所から消えた行（移った行、なくなった行）は、描く前に取ったコピー（data-ghost）を元の場所に重ねて縮めて消す。コピーは並びの外（列の上に重ねる箱）に置き、
     描く前の余白と線をそのまま当てるので、隣の行の選び方を崩さず、消したときにも跳ばない。コピーは、元の場所の次の前からある行についていく。
     前からある行（stable）は、描く前に見えていた位置を覚え（homeBefore）、描いた後の位置との差を transform で打ち消してから戻す（FLIP）。
     隣の行の選び方（.ev + .ev、.sep:first-child など）で余白や線が替わった分と、grid の並びの間（gap）が増えた分も、これで元の位置から動かす。
     測るのは、ホームの内容（タイムライン、issue の列、質問、人格の一覧、絞り込み）が前の描き直しから変わったときだけ。
     動いている途中で一番上を離れたら（下へ読み進めた）、その列の動きを終え、スクロールアンカーを戻す。 */
  const lists = new WeakMap(); // 列の要素 → { hk, rows: 前に描いた行（順）, top: 描く前のスクロールの位置, pos: 描く前に見えていた行の位置とコピー }
  const flips = new WeakMap(); // 行 → 位置を打ち消す動き
  let tagsSeen = null, oldestSeen = null, newestSeen = null, contentSeen = null;
  const GROW = { duration: GROW_MS, easing: 'ease-out' };
  const AT_TOP = 0.5;
  const rowsOf = el => [...el.querySelectorAll(':scope > .stream > li, :scope > .hfeed > li')];
  /**
   * 測る列（.hscroll）。列を並べる幅では全部。1 列では全部の列を横に並べて描くので、見えている列と選んだ列と、それぞれの両隣だけ。
   */
  function measuredLists() {
    const all = [...document.querySelectorAll('#view .hscroll')];
    const bar = strip();
    if (!bar) return all;
    const els = paneEls(bar), keep = new Set();
    const seen = Math.round(bar.scrollLeft / (paneStep(bar) || 1)), chosen = els.findIndex(el => el.dataset.homePane === tabNow());
    for (const i of [seen, chosen]) if (i >= 0) for (const el of els.slice(Math.max(0, i - 1), i + 2)) keep.add(el);
    return all.filter(el => keep.has(el.closest('[data-home-pane]')));
  }
  /** 列の行を変えうるホームの内容。前の描き直しから変わったときだけ測る。 */
  const contentKey = () => [homeOf().timeline, homeOf().issues, state.questions, state.personas, state.feedTags];
  const contentMoved = () => !contentSeen || contentKey().some((v, i) => v !== contentSeen[i]);
  /** コピーに当てる、描く前の箱の形（隣の行の選び方で替わる値も、描く前のまま当てる）。 */
  const LOOK = ['paddingTop', 'paddingRight', 'paddingBottom', 'paddingLeft', 'borderTopWidth', 'borderTopStyle', 'borderTopColor', 'borderBottomWidth', 'borderBottomStyle', 'borderBottomColor', 'borderRadius'];
  /**
   * 描く前に呼ぶ（panel.js の render）。列ごとに、描く前のスクロールの位置を覚え、一番上を離れていればその列の動きを終える。
   * ホームの内容が変わっていて一番上にいれば、見えている行の位置と大きさ（列の中の、コンソールの px）と、コピー（描く前の内容と箱の形）を取る。
   */
  function homeBefore() {
    if (!atHome()) return;
    const moved = contentMoved();
    for (const el of measuredLists()) {
      const s = lists.get(el);
      if (!s) continue;
      s.top = el.scrollTop;
      s.pos = null;
      // 下の方を読んでいるタイムラインも、読み足しで抜けた行を縮めて消すために測る（closeGone）
      if (s.top > AT_TOP) { stopList(el); if (s.hk !== TIMELINE) continue; }
      if (!moved || REDUCED.matches) continue;
      const z = cssZoom(), b = el.getBoundingClientRect(), from = s.top - 200, limit = s.top + el.clientHeight + 200;
      s.pos = new Map();
      for (const li of s.rows) {
        if (!li.isConnected) continue;
        const r = li.getBoundingClientRect();
        const y = (r.top - b.top) / z + el.scrollTop;
        if (y > limit) break;
        if (y + r.height / z < from) continue;
        const cs = getComputedStyle(li);
        s.pos.set(li, { y, x: (r.left - b.left) / z, w: r.width / z, h: r.height / z, look: Object.fromEntries(LOOK.map(k => [k, cs[k]])), copy: li.cloneNode(true) });
      }
    }
  }
  function growNew() {
    const moved = contentMoved();
    contentSeen = contentKey();
    const tagsMoved = tagsSeen !== null && tagsSeen !== state.feedTags;
    tagsSeen = state.feedTags;
    const t = homeOf().timeline;
    const oldest = t && t.events.length ? t.events[t.events.length - 1].seq : null;
    const newest = t && t.events.length ? t.events[0].seq : null;
    const olderMoved = oldestSeen !== null && oldest !== oldestSeen;
    // さかのぼって読み足しただけ（一番新しい記録はそのままで、一番古い記録がより古くなった）
    const olderOnly = olderMoved && oldest !== null && oldest < oldestSeen && newest === newestSeen;
    oldestSeen = oldest;
    newestSeen = newest;
    const near = new Set(measuredLists());
    for (const el of document.querySelectorAll('#view .hscroll')) {
      // 測らない列（1 列で、見えている列から離れた列）は、前に描いた行を忘れる。近づいたら、その次の描き直しから測る
      if (!near.has(el)) { lists.delete(el); continue; }
      const hk = el.dataset.hk;
      const s = lists.get(el);
      // 内容が変わらなければ、行も変わらない
      if (s && s.hk === hk && !moved) continue;
      const rows = rowsOf(el);
      const still = hk !== TIMELINE || (!tagsMoved && !olderMoved);
      if (s && s.hk === hk && s.pos && still && !REDUCED.matches && s.top <= AT_TOP && el.scrollTop <= AT_TOP) animateList(el, s, rows);
      // 読み足しで抜けた行（組の相手が届いた見回りの記録など）は、読んでいる位置によらず縮めて消す。スクロールアンカーが位置を直したときは、もう跳んでいない
      else if (s && s.hk === hk && s.pos && hk === TIMELINE && olderOnly && !tagsMoved && !REDUCED.matches && Math.abs(el.scrollTop - s.top) <= AT_TOP) closeGone(el, s, rows, ownPairs(t.events));
      lists.set(el, { hk, rows, top: el.scrollTop, pos: null });
    }
  }

  /** 列（el）の描いた後の行（rows。前に描いた行の要素を使い回したものと新しい行）を、描く前（s）の見た目から動かす。 */
  function animateList(el, s, rows) {
    const oldIndex = new Map(s.rows.map((li, i) => [li, i]));
    const kept = rows.filter(li => oldIndex.has(li));
    const stable = new Set(longestRun(kept.map(li => oldIndex.get(li))).map(i => s.rows[i]));
    if (!stable.size) return;
    const lastStable = rows.findLastIndex(li => stable.has(li));
    const grows = rows.slice(0, lastStable).filter(li => !stable.has(li));
    // 見えていた行のうち、元の場所から消えた行（なくなった行と、順番が移った行）
    const gone = s.rows.filter(li => !stable.has(li) && s.pos.has(li));
    if (!grows.length && !gone.length) return;
    // 前の動きを止めてから測る（動いている途中の値を読まない）。位置の打ち消しは描く前の見た目（s.pos）に入っている
    for (const li of rows) {
      const f = flips.get(li);
      if (f) { f.cancel(); flips.delete(li); }
    }
    for (const li of grows) for (const a of li.getAnimations()) a.cancel();
    const z = cssZoom();
    const boxTop = () => el.getBoundingClientRect().top;
    const yOf = (li, top) => (li.getBoundingClientRect().top - top) / z + el.scrollTop;
    // 広げきった後の、前からある行の位置（コピーを、元の場所の次の前からある行につけて動かす）
    const top0 = boxTop();
    const final = new Map(rows.filter(li => stable.has(li) && s.pos.has(li)).map(li => [li, yOf(li, top0)]));
    // 広げる行の、動きのない値を先に読む
    const plans = grows.map(li => {
      const cs = getComputedStyle(li);
      const full = {
        height: `${li.getBoundingClientRect().height / z}px`, paddingTop: cs.paddingTop, paddingBottom: cs.paddingBottom,
        borderTopWidth: cs.borderTopWidth, borderBottomWidth: cs.borderBottomWidth, marginTop: cs.marginTop, marginBottom: cs.marginBottom, opacity: 1,
      };
      return { li, full };
    });
    const box = { boxSizing: 'border-box', overflow: 'hidden', minHeight: '0px' };
    const none = { height: '0px', paddingTop: '0px', paddingBottom: '0px', borderTopWidth: '0px', borderBottomWidth: '0px', marginTop: '0px', marginBottom: '0px', opacity: 0 };
    const started = [];
    for (const { li, full } of plans) started.push(li.animate([{ ...box, ...none }, { ...box, ...full }], GROW));
    started.push(...ghostsOf(el, s, stable, gone, final));
    // 前からある行を、描く前に見えていた位置から動かす
    const top1 = boxTop();
    for (const li of final.keys()) {
      const dy = s.pos.get(li).y - yOf(li, top1);
      if (Math.abs(dy) < 0.5) continue;
      const f = li.animate([{ transform: `translateY(${dy}px)` }, { transform: 'none' }], GROW);
      started.push(f);
      flips.set(li, f);
      f.onfinish = f.oncancel = () => { if (flips.get(li) === f) flips.delete(li); };
    }
    holdAnchor(el, started);
  }

  /**
   * さかのぼって読み足したタイムライン（el）で、元の場所から抜けた行（読み足した人格の操作と組になった見回りの記録と、まとまって消えた段の見出し）を縮めて消す。
   * 読み足しでは読んでいる位置によらず、届いた行は広げない。抜けた行の続き（前に描いた行の並びで、抜けた行のひと続き）ごとに、その下の行が上がる分（d）を求め、
   * 前からある行のうちひと続きの上の行の次に描いた行の上の余白を d から元へ戻して、下の行をなめらかに上げ、抜けた行はコピーを縮めて消す（ghostsOf）。
   * 段の見出しの鍵が替わっただけ（同じ場所で作り直した）なら、下の行は上がらないので何もしない。
   * 動かすのは、組になった見回りの記録の行（pairs。pair.js の ownPairs）を含むひと続きだけ（ほかの読み足しの変わり方は今までどおり動かさない）。
   * 抜けた行の上下の段が 1 つにまとまると、まとまった段は下の段の見出しの鍵を引き継ぎ、その要素が消えた上の段の見出しの場所へ移る。
   * 消えた見出しの場所へ移った見出しは、元の場所から抜けた行に数える（並びの順を保つ一番長い組から外れ、前の、順を保つ行が消えた見出しと同じもの）。
   * 消えた見出し 1 つにつき組にするのは移った見出し 1 つで、前に順を保つ行がない見出しは組にしない。
   */
  function closeGone(el, s, rows, pairs) {
    const old = s.rows;
    const oldIndex = new Map(old.map((li, i) => [li, i]));
    const kept = rows.filter(li => oldIndex.has(li));
    const stable = new Set(longestRun(kept.map(li => oldIndex.get(li))).map(i => old[i]));
    const stableAbove = (list, li) => list.slice(0, list.indexOf(li)).findLast(x => stable.has(x)) ?? null;
    const isSep = li => li.classList.contains('sep');
    const keptSet = new Set(kept);
    const vanished = old.filter(li => isSep(li) && !keptSet.has(li));
    // 消えた見出しは、移った見出しの 1 つとだけ組にする。前に順を保つ行がない（先頭の）見出しどうしは、組にしない
    const moved = new Set();
    for (const li of kept) {
      if (!isSep(li) || stable.has(li)) continue;
      const above = stableAbove(rows, li);
      const at = above === null ? -1 : vanished.findIndex(g => stableAbove(old, g) === above);
      if (at < 0) continue;
      vanished.splice(at, 1);
      moved.add(li);
    }
    const now = new Set(kept.filter(li => !moved.has(li)));
    // 抜けた行のひと続き（測った行だけ）のうち、組になった見回りの記録の行を含むもの
    const all = [];
    let cur = null;
    for (const li of old) {
      if (!now.has(li) && s.pos.has(li)) {
        if (!cur) all.push(cur = []);
        cur.push(li);
      } else cur = null;
    }
    const paired = li => li.classList.contains('ev') && /^e\d+$/.test(li.dataset.k || '') && pairs.has(Number(li.dataset.k.slice(1)));
    const runs = all.filter(run => run.some(paired));
    if (!runs.length) return;
    for (const li of rows) {
      const f = flips.get(li);
      if (f) { f.cancel(); flips.delete(li); }
    }
    const z = cssZoom();
    const top = el.getBoundingClientRect().top;
    const yOf = li => (li.getBoundingClientRect().top - top) / z + el.scrollTop;
    const final = new Map(old.filter(li => now.has(li) && s.pos.has(li)).map(li => [li, yOf(li)]));
    const list = el.querySelector(':scope > .stream');
    const gap = list ? parseFloat(getComputedStyle(list).rowGap) || 0 : 0;
    const plans = [];
    for (const run of runs) {
      const first = old.indexOf(run[0]), last = old.indexOf(run[run.length - 1]);
      const next = old.slice(last + 1).find(li => final.has(li));
      // 下の行が上がる分。下に前からある行がなければ、抜けた行の高さと並びの間
      const d = next ? s.pos.get(next).y - final.get(next) : run.reduce((n, li) => n + s.pos.get(li).h + gap, 0);
      if (d < 0.5) continue;
      // 上の余白を戻す行。ひと続きの上の、前からある行の次に描いた行（なければ先頭の行）
      const prev = old.slice(0, first).findLast(li => now.has(li));
      const target = prev ? rows[rows.indexOf(prev) + 1] : rows[0];
      if (!target) continue;
      // 下の段の見出しを作り直しただけ（鍵が替わった）なら、作り直した見出しが元の場所に来るので、コピーを重ねない
      const tail = run[run.length - 1];
      const ghosts = !final.has(target) && target.classList.contains('sep') && tail.classList.contains('sep') ? run.slice(0, -1) : run;
      plans.push({ ghosts, d, target, margin: parseFloat(getComputedStyle(target).marginTop) || 0 });
    }
    if (!plans.length) return;
    const started = [];
    for (const { d, target, margin } of plans) {
      for (const a of target.getAnimations()) a.cancel();
      started.push(target.animate([{ marginTop: `${margin + d}px` }, { marginTop: `${margin}px` }], GROW));
    }
    started.push(...ghostsOf(el, s, null, plans.flatMap(p => p.ghosts), final));
    holdAnchor(el, started);
  }

  /**
   * 元の場所から消えた行（gone。前に描いた順）のコピーを、列の上に重ねる箱（並びの外）の、描く前の位置に置いて縮めて消す。始めた動きを返す。
   * コピーは、元の場所の次の前からある行（なければ前の行）について動く。次の行の動き（広げきった後の位置 final との差）から、コピーが縮む分を引き戻して動かす。
   */
  function ghostsOf(el, s, stable, gone, final) {
    if (!gone.length) return [];
    const list = el.querySelector(':scope > .stream, :scope > .hfeed');
    const gap = list ? parseFloat(getComputedStyle(list).rowGap) || 0 : 0;
    let layer = el.querySelector(':scope > [data-ghosts]');
    if (!layer) {
      layer = document.createElement('div');
      layer.setAttribute('data-ghosts', '');
      layer.setAttribute('aria-hidden', 'true');
      layer.inert = true;
      Object.assign(layer.style, { position: 'absolute', left: '0', top: '0', width: '100%', height: '0', pointerEvents: 'none' });
      el.append(layer);
    }
    const goneSet = new Set(gone);
    const old = s.rows;
    const anchorOf = i => {
      // 次の前からある行。間のコピーが縮む分（高さと並びの間）を足し戻す
      let back = 0;
      for (let j = i; j < old.length; j++) {
        const li = old[j];
        if (final.has(li)) return final.get(li) - s.pos.get(li).y + back;
        if (goneSet.has(li)) back += s.pos.get(li).h + gap;
      }
      // 次がなければ前の前からある行。間のコピーが縮む分を引く
      back = 0;
      for (let j = i - 1; j >= 0; j--) {
        const li = old[j];
        if (final.has(li)) return final.get(li) - s.pos.get(li).y - back;
        if (goneSet.has(li)) back += s.pos.get(li).h + gap;
      }
      return 0;
    };
    const started = [];
    for (const li of gone) {
      const was = s.pos.get(li);
      const shift = anchorOf(old.indexOf(li));
      // 並びの中と同じ字と地にするため、並びと同じ名前の箱に入れる
      const wrap = document.createElement(list ? list.tagName : 'ol');
      if (list) wrap.className = list.className;
      Object.assign(wrap.style, { position: 'absolute', left: '0', top: '0', width: '100%', margin: '0', padding: '0', display: 'block', listStyle: 'none' });
      const g = was.copy;
      g.setAttribute('data-ghost', '');
      g.removeAttribute('data-k');
      Object.assign(g.style, { ...was.look, position: 'absolute', top: `${was.y}px`, left: `${was.x}px`, width: `${was.w}px`, maxWidth: 'none', margin: '0', boxSizing: 'border-box', overflow: 'hidden' });
      wrap.append(g);
      layer.append(wrap);
      const full = { height: `${was.h}px`, paddingTop: was.look.paddingTop, paddingBottom: was.look.paddingBottom, borderTopWidth: was.look.borderTopWidth, borderBottomWidth: was.look.borderBottomWidth, opacity: 1, transform: 'none' };
      const none = { height: '0px', paddingTop: '0px', paddingBottom: '0px', borderTopWidth: '0px', borderBottomWidth: '0px', opacity: 0, transform: `translateY(${shift}px)` };
      // 縮めきった形のまま消す（消すまでの間に元の高さに戻さない）
      const a = g.animate([full, none], { ...GROW, fill: 'forwards' });
      a.onfinish = a.oncancel = () => {
        wrap.remove();
        if (!layer.childElementCount) layer.remove();
      };
      started.push(a);
    }
    return started;
  }

  /** 列の動きを終え、スクロールアンカーを戻す（動いている途中で一番上を離れた）。 */
  function stopList(el) {
    const run = anchorRuns.get(el);
    if (!run) return;
    anchorRuns.delete(el);
    el.style.overflowAnchor = '';
    for (const a of [...run]) a.finish();
  }

  /** 動かしている間（started が終わるか止まるまで）は、列のスクロールアンカーを止める。続けて動かしたら、全部が終わるまで止める。 */
  const anchorRuns = new WeakMap(); // 列 → 動いているもの
  function holdAnchor(el, started) {
    let run = anchorRuns.get(el);
    if (!run) anchorRuns.set(el, run = new Set());
    el.style.overflowAnchor = 'none';
    for (const a of started) {
      run.add(a);
      const done = () => {
        run.delete(a);
        if (!run.size && anchorRuns.get(el) === run) { anchorRuns.delete(el); el.style.overflowAnchor = ''; }
      };
      a.finished.then(done, done);
    }
  }

  /** 数の並びの、順が増えていく一番長い組（の値）。 */
  function longestRun(xs) {
    const tails = [], tailAt = [], prev = new Array(xs.length);
    xs.forEach((x, i) => {
      let lo = 0, hi = tails.length;
      while (lo < hi) { const mid = (lo + hi) >> 1; if (tails[mid] < x) lo = mid + 1; else hi = mid; }
      tails[lo] = x;
      tailAt[lo] = i;
      prev[i] = lo ? tailAt[lo - 1] : -1;
    });
    const out = [];
    for (let i = tails.length ? tailAt[tails.length - 1] : -1; i >= 0; i = prev[i]) out.push(xs[i]);
    return out.reverse();
  }

  /** t に描き直す（待ちが明けたら読む）。早い予定があれば、それに任せる。 */
  function wakeAt(t) {
    if (wake && wake.at <= t) return;
    if (wake) clearTimeout(wake.timer);
    wake = { at: t, timer: setTimeout(() => { wake = null; set({}); }, Math.max(0, t - Date.now()) + 10) };
  }

  /**
   * タイムラインを読む。まだ持っていなければ一番新しいページを読む。持っていれば、一番新しいページを読んで、持っている一番新しい記録より
   * 新しいものを前に足し、同じ記録は読んだもので置き換える（書き足したタイトル、要約）。重ならなければ CATCH_UP ページまでさかのぼり、
   * それでも届かなければ、読んだ分で置き換える（読み足した古い分は捨てる）。
   */
  async function loadTimeline() {
    const key = fullKey();
    const gen = ++tlGen;
    tlBusy = true;
    tlWait = Date.now() + MIN_GAP;
    const held = homeOf().timeline;
    const top = held && held.events.length ? held.events[0].seq : null;
    try {
      const pages = [];
      let more = false;
      for (let i = 0; i < (top === null ? 1 : CATCH_UP); i++) {
        const last = pages.length ? pages[pages.length - 1].events : null;
        const input = last && last.length ? { before: last[last.length - 1].seq, limit: PAGE } : { limit: PAGE };
        const { payload } = await ctx.port.call('list_timeline', input);
        if (gen !== tlGen) return;
        const events = arr(payload && payload.events).map(homeEvent);
        pages.push({ events });
        more = !!(payload && payload.more);
        if (top === null || !more || !events.length || events[events.length - 1].seq <= top) break;
      }
      const got = pages.flatMap(p => p.events);
      const reached = top === null || !more || (got.length && got[got.length - 1].seq <= top);
      tlKey = key;
      if (!held || !reached) {
        olderStuck = null;
        patch({ timeline: { events: got, more }, read: got, timelineError: null });
        return;
      }
      const fresh = new Map(got.map(e => [e.seq, e]));
      const newer = got.filter(e => e.seq > top);
      const kept = held.events.map(e => fresh.get(e.seq) ?? e);
      patch({ timeline: { events: [...newer, ...kept], more: held.more }, read: got, timelineError: null });
    } catch (error) {
      if (gen !== tlGen) return;
      tlWait = Date.now() + RETRY;
      patch({ timelineError: error || {} });
    } finally {
      if (gen === tlGen) tlBusy = false;
    }
  }

  async function loadIssues() {
    const key = fullKey();
    const gen = ++isGen;
    isBusy = true;
    isWait = Date.now() + MIN_GAP;
    try {
      const { payload } = await ctx.port.call('list_working_issues', {});
      if (gen !== isGen) return;
      isKey = key;
      patch({ issues: arr(payload && payload.issues).map(i => (i && Array.isArray(i.events) ? { ...i, events: i.events.map(homeEvent) } : i)), issuesError: null });
    } catch (error) {
      if (gen !== isGen) return;
      isWait = Date.now() + RETRY;
      patch({ issuesError: error || {} });
    } finally {
      if (gen === isGen) isBusy = false;
    }
  }

  /** タイムラインの下端の近くまで来たら、一番古い記録より前を読み足す。読めなければ OLDER_RETRY おいて読み直せるようにする。タグを何も選んでいなければ、読んでも増えないので読まない。 */
  async function loadOlder() {
    const t = homeOf().timeline;
    if (!state.feedTags.length || olderBusy || tlBusy || !t || !t.more || !t.events.length) return;
    const before = t.events[t.events.length - 1].seq;
    if (before === olderStuck) return;
    if (Date.now() < olderWait) return wakeAt(olderWait);
    olderBusy = true;
    const gen = tlGen;
    set({});
    let payload = null;
    try {
      ({ payload } = await ctx.port.call('list_timeline', { before, limit: PAGE }));
    } catch {
      // 下で待ってから読み直す
    }
    olderBusy = false;
    if (gen !== tlGen) return set({});
    const now = homeOf().timeline;
    if (!now) return set({});
    if (!payload) {
      olderWait = Date.now() + OLDER_RETRY;
      wakeAt(olderWait);
      return set({});
    }
    const seen = new Set(now.events.map(e => e.seq));
    const add = arr(payload.events).map(homeEvent).filter(e => !seen.has(e.seq));
    // den が古い分を返さなかった（進まない）ときは、同じところでは読み直さない
    if (!add.length) olderStuck = before;
    patch({ timeline: { events: [...now.events, ...add], more: !!payload.more } });
  }

  /** 描いたタイムラインがスクロールできない高さで、続きがあれば読み足す。 */
  function fillShort() {
    const el = $('htl');
    if (!el || !homeOf().timeline || !homeOf().timeline.more) return;
    if (el.scrollHeight - el.clientHeight < OLDER_AT) loadOlder();
  }

  /** ホームの列のスクロール。一番上を離れたら動きを終える。タイムラインは、下端の近くまで来たら続きを読む。 */
  function onHomeScroll(e) {
    const el = e.target;
    // 動いている途中で一番上を離れたら（下へ読み進めた）、その列の動きを終え、スクロールアンカーを戻す
    if (el && el.classList && el.classList.contains('hscroll') && el.scrollTop > AT_TOP) stopList(el);
    if (!el || el.id !== 'htl') return;
    // 一番上に戻ったら、新しい記録のバッジを消す（描き直して数を 0 に戻す）
    if (freshShown && el.scrollTop <= AT_TOP) set({});
    if (el.scrollHeight - el.scrollTop - el.clientHeight < OLDER_AT) loadOlder();
  }
  document.addEventListener('scroll', onHomeScroll, { passive: true, capture: true });

  /* ---------- 新しい記録のバッジ（#1047） ----------
     タイムラインの一番上（最新）にいないときに記録が届いたら、バーのすぐ下の中央に「↑ 新しい記録 n」を出す。
     数えるのは、絞り込みで見えている記録の行と吹き出し（ぶら下げた返事の中のものも）のうち、一番上にいた最後の描き直しの、一番新しい記録より新しいもの。
     起点（freshSeen）を進めるのは、描いた後（読んでいた位置を戻した後）のタイムラインの列（#htl）が一番上にあるときだけ（freshAfter）。
     列がない間（リポジトリの画面）は進めないので、戻って読んでいた位置に戻ったら、その間に届いた分も数える。
     描く前の列が一番上なら、バッジは出さない。描いた後に一番上なのにバッジを出していたら（幅を替えて列を作り直した、押したときにもう一番上だった）、描き直して消す。
     押すと一番上へ移り、一番上に着いたら（onHomeScroll）描き直してバッジを消す。 */
  let freshSeen = null; // 一番上にいた最後の描き直しの、一番新しい記録の seq
  let freshShown = false; // 前に描いたときにバッジを出したか
  function freshCount() {
    const t = homeOf().timeline;
    if (!t || freshSeen === null) return 0;
    const el = $('htl');
    if (el && el.scrollTop <= AT_TOP) return 0;
    let n = 0;
    for (const it of timelineItems()) {
      if (it.kind === 'ev' || it.kind === 'msg') { if (it.e.seq > freshSeen) n++; }
      else if (it.kind === 'th') n += it.items.filter(x => x.e.seq > freshSeen).length;
    }
    return n;
  }
  function freshPill() {
    const n = freshCount();
    freshShown = n > 0;
    if (!n) return '';
    return html`<div class="hfresh"><button type="button" class="freshpill" data-home-top aria-label="${`新しい記録 ${n} 件。一番上へ移る`}">${UP_SVG}<span>新しい記録 <span class="tn">${n}</span></span></button></div>`;
  }
  /** 描いた後（読んでいた位置を戻した後）に呼ぶ。タイムラインの列が一番上にあれば起点を一番新しい記録に進め、バッジを出していれば描き直して消す。 */
  function freshAfter() {
    const t = homeOf().timeline;
    const el = $('htl');
    if (!t || !el || el.scrollTop > AT_TOP) return;
    freshSeen = t.events.length ? t.events[0].seq : 0;
    if (freshShown) set({});
  }
  /** タイムラインの一番上へ移る（バッジ）。もう一番上なら、描き直してバッジを消す。 */
  function toTop() {
    const el = $('htl');
    if (!el) return;
    if (el.scrollTop <= AT_TOP) return set({});
    el.scrollTo({ top: 0, behavior: REDUCED.matches ? 'auto' : 'smooth' });
  }

  /* ---------- 読んでいた位置（#696） ----------
     リポジトリの画面へ移るとき（panel.js の switchTo）に、列（.hscroll）ごとに、見えている一番上の行（data-k）と、列の中のその高さを覚える（homeCarry）。
     ホームへ戻ると列の要素は作り直されるので、描いた後に、同じ行を同じ高さに戻す（carryBack）。行が見つからなければ（行の鍵がない issue の列）、同じスクロールの位置にする。
     一番上にいたら一番上のまま（届いた項目を上に足して見せる）。戻すのは、戻って初めて描き終えたときだけ。1 列でも全部の列を横に並べて描くので、どの列も戻す。そのときにない列（離れている間に対応中から外れた issue の列）の分は捨てる。 */
  let carried = null; // 列の鍵（data-hk）→ { k, y, top }
  function homeCarry() {
    carried = new Map();
    const z = cssZoom();
    for (const el of document.querySelectorAll('#view .hscroll[data-hk]')) {
      const top = el.scrollTop;
      if (top <= AT_TOP) { carried.set(el.dataset.hk, { k: null, y: 0, top: 0 }); continue; }
      const b = el.getBoundingClientRect().top;
      const li = rowsOf(el).find(x => x.dataset.k && x.getBoundingClientRect().bottom > b);
      carried.set(el.dataset.hk, { k: li ? li.dataset.k : null, y: li ? (li.getBoundingClientRect().top - b) / z : 0, top });
    }
  }
  function carryBack() {
    if (!carried) return;
    const held = carried;
    carried = null;
    const z = cssZoom();
    for (const el of document.querySelectorAll('#view .hscroll[data-hk]')) {
      const c = held.get(el.dataset.hk);
      if (!c) continue;
      const li = c.k && el.querySelector(`:scope > .stream > li[data-k="${CSS.escape(c.k)}"]`);
      if (li) el.scrollTop += (li.getBoundingClientRect().top - el.getBoundingClientRect().top) / z - c.y;
      else el.scrollTop = c.top;
    }
  }

  /* ---------- 名前 ---------- */
  /** リポジトリの記録のリポジトリ（短縮名）。記録が持つ repo、なければ fallback（issue の列のリポジトリ）。リポジトリの記録でなければ null。 */
  const sharedRepo = (e, fallback) => (e && e.scope === 'repo' ? e.repo || fallback || null : null);
  /** リポジトリの記録の、リポジトリのメイン（一覧にいなければ null）。 */
  const sharedMain = (e, fallback) => {
    const repo = sharedRepo(e, fallback);
    return repo ? mainOf(repo) || null : null;
  };
  /**
   * リポジトリと全体の記録の持ち主（#698）。den の記録と同じ家のアイコンで、名前はリポジトリのメインの表示名（なければ短縮名）か「den」。
   * `main` は、リポジトリの記録ならそのメインの id（名前をそのページへのリンクにする）。全体の記録は null。
   */
  function sharedWho(e, fallback) {
    const repo = sharedRepo(e, fallback);
    const main = sharedMain(e, fallback);
    return { emoji: tagSvg('den'), name: e.scope === 'repo' ? (main ? main.display_name : repo || 'den') : 'den', online: false, main: main ? main.id : null };
  }
  /** 記録の人格。一覧にいなければ、名前（persona_name）か id。リポジトリと全体の記録は sharedWho。 */
  const ownerOf = (e, fallback) => (isShared(e) ? sharedWho(e, fallback) : who(e.persona) ?? { emoji: '💻', name: e.persona_name || e.persona, online: false });
  /** メッセージの相手。den の人格なら一覧から、den の外なら名前（頭の絵文字を外す）。 */
  const peerOf = e => who(e.peer) ?? peerLabel(e, null);
  /** 話した人。送った記録なら記録の人格、受けた記録（送った側がいない）なら相手。 */
  const speakerOf = e => (e.direction === 'received' ? peerOf(e) : ownerOf(e));
  const label = w => `${w.emoji} ${w.name}`;
  /**
   * 送り先の行。「→ 🦊 den/サブ · 報告」。受けた記録（送り主の段に出す）は「→ 受けた人格」。1 行に収め、名前を「…」で詰める（種類は詰めない）。
   * 届かなかった・断られたメッセージ（事実の記録から den が添えた status）は「· 届かず」「· 断られた」を添える。
   */
  function toLine(e) {
    const id = e.direction === 'received' ? e.persona : e.peer;
    const to = label(e.direction === 'received' ? ownerOf(e) : peerOf(e));
    const miss = MISS[e.status];
    const act = actLabel(e.act);
    // 名前の地が切れないよう、詰めるのは名前（.tnx）の中だけにする（.tn は切らない）
    return html`<span class="tn" title="${to}"><span class="tar">→ </span>${ctx.personaLink(id, to, 'tnx')}</span> ${act ? html`<span class="tk">${`· ${act}`}</span>` : ''}${miss ? html`<span class="tk tmiss">${` · ${miss}`}</span>` : ''}`;
  }
  const MISS = { undelivered: '届かず', refused: '断られた' };

  /* ---------- den の中のページへのリンク（#662。部品は links.js） ---------- */
  /**
   * 番号だけのものを読むときの人格。記録の人格。リポジトリの記録は、記録のリポジトリ（なければ fallback）のメイン。全体の記録は null。
   */
  const refPersona = (e, fallback) => {
    if (!isShared(e)) return e.persona;
    const main = sharedMain(e, fallback);
    return main ? main.id : null;
  };
  /** 文の中の番号をリンクにする。番号だけのものは記録の人格のリポジトリ。 */
  const linked = (text, e, fallback) => ctx.linked(text, refPersona(e, fallback));
  /** リポジトリのメインの絵文字と表示名（issue の列のバー）。 */
  function repoName(i) {
    const main = mainOf(i.repo);
    return { emoji: main ? main.emoji : '💻', name: main ? main.display_name : i.repo };
  }

  /* ---------- タイムライン ---------- */
  /**
   * 人格の一覧にいるか。おいとました人格の記録と質問は、den が返さなくなるが、手元に残った分も読み直すのを待たずに外す。
   * 人格の一覧がまだ届いていなければ（読み込み中）外さない。
   */
  const known = id => state.phase !== 'ready' || !!byId(id);
  /** タイムラインに出す記録。talk は吹き出しを出すとき（talk を選んでいる）だけ、ほかはタグの絞り込みで決める。人格がオフラインでも出す。 */
  function shownEvents() {
    const all = eventsAll();
    return homeOf().timeline.events.filter(e => (isShared(e) || known(e.persona)) && (e.kind === 'talk' ? talkShown() : all || knownTags(e).some(feedHas)));
  }
  /** 答え済み・取り下げの質問のカードを出す境。読んだ一番古い記録の時刻。den の一番古い記録まで読んだら境はない。 */
  function questionsSince() {
    const t = homeOf().timeline;
    return t.more && t.events.length ? t.events[t.events.length - 1].at : -Infinity;
  }
  let memo = null;
  function timelineItems() {
    const t = homeOf().timeline;
    // 質問のカード（questions.js）。タグの絞り込みによらず出す
    const questions = ctx.homeQuestions(questionsSince());
    // 日が替わったら作り直す（一番上の項目が今日のものでなくなると、その上に点線を入れる）
    const today = new Date().toDateString();
    if (memo && memo.events === t.events && memo.tags === state.feedTags && memo.questions === questions && memo.personas === state.personas && memo.today === today) return memo.items;
    const items = buildTimeline(shownEvents(), { questions: questions.filter(q => known(q.persona)), lines: true });
    memo = { events: t.events, tags: state.feedTags, questions, personas: state.personas, today, items };
    return items;
  }

  function timelineBlock() {
    const { timeline, timelineError } = homeOf();
    if (!timeline) return html`<p class="none">${timelineError ? `読み込めませんでした。${timelineError.message || ''}` : '読み込み中…'}</p>`;
    const items = timelineItems();
    if (!items.length) return html`<p class="none">${timeline.events.length ? '選んだタグの記録はありません' : '人格の動きはまだありません。'}</p>`;
    return html`<ol class="stream tl timed" id="tlStream">${repeat(items, it => it.key, it => tlItem(it))}</ol>${timeline.more ? html`<p class="none hmore">${olderBusy ? '読み込み中…' : ''}</p>` : ''}`;
  }

  /**
   * 通知の画面の並び（view-inbox.js）。答えを待つ質問・承認・連絡のカードを、タイムラインと同じ形（人格と時刻の段の下にカード）で新しいものを上に並べる。
   * 記録は混ぜない。
   */
  let inboxMemo = null;
  function inboxStream(questions) {
    if (!inboxMemo || inboxMemo.questions !== questions) inboxMemo = { questions, items: buildTimeline([], { questions }) };
    return html`<ol class="stream tl" id="ibStream">${repeat(inboxMemo.items, it => it.key, it => tlItem(it, true))}</ol>`;
  }

  /** 並びの項目。stamped は、段の見出しに時刻を出すか（点線を入れない通知の画面）。 */
  function tlItem(it, stamped = false) {
    if (it.kind === 'line') return lineItem(it);
    if (it.kind === 'sep') {
      // 受けた側だけの talk の段は送り主（den の外の相手なら peer_name と頭の絵文字。なければ 💻）。
      // リポジトリと全体の記録の段は家のアイコン。リポジトリの記録の段の名前は、そのリポジトリのメインへのリンク（全体の記録はリンクにしない）
      const w = it.from ? peerOf(it.from) : it.shared ? sharedWho(it.shared) : ownerOf({ persona: it.persona, persona_name: null });
      const id = it.from ? it.from.peer : it.shared ? w.main : it.persona;
      const inner = html`<span class="bem" aria-hidden="true">${w.emoji}</span><span class="bname" title="${w.name}">${w.name}</span>`;
      return html`<li class="sep who" data-k="${it.key}">${ctx.personaLink(id, inner, 'bwho')}${stamped ? html`<span class="btime">${stamp(it.at)}</span>` : ''}</li>`;
    }
    if (it.kind === 'ev') return html`<li class="${evClass(it.e)}" data-k="${it.key}">${evRow(it.e)}</li>`;
    if (it.kind === 'q') return ctx.questionItem(it);
    if (it.kind === 'msg') {
      return html`<li class="msg tlmsg" data-k="${it.key}">${bubble(it.e)}</li>${it.to ? html`<li class="tlto" data-k="${`${it.key}-to`}">${toLine(it.e)}</li>` : ''}`;
    }
    return html`<li class="th" data-k="${it.key}">${threadBlocks(it.items).map(b => html`<div class="rp">
        <div class="rw">${ctx.personaLink(b.persona,html`<span class="bem" aria-hidden="true">${b.who.emoji}</span><span class="rn" title="${b.who.name}">${b.who.name}</span>`)}${b.act ? html`<span class="ra">${b.act}</span>` : ''}</div>
        ${b.entries.map(x => (x.kind === 'msg' ? bubble(x.e) : html`<div class="${evClass(x.e)}">${evRow(x.e)}</div>`))}
      </div>`)}</li>`;
  }

  /**
   * 記録の行か吹き出しを押したときに開く詳細（#696）。{ id, seq }（その人格の、その記録）と、その詳細を開いているか（here。view-record.js）。開けなければ null。
   * リポジトリの記録は、そのリポジトリのメインのその記録（メインの記録にも混ざる）。全体の記録は開かない（null）。
   * 吹き出しは話した側の人格の、そのメッセージの記録を開く。送り主が den の外なら、受けた人格のものを開く。
   */
  function openOf(e) {
    const id = isShared(e) ? refPersona(e) : e.persona;
    return id && byId(id) && Number.isSafeInteger(e.seq) ? { id, seq: e.seq, here: ctx.recordOf(id) === e.seq } : null;
  }

  /**
   * 吹き出し。押すと、ホームのまま、話した側の人格のその記録を中心に詳細を開く（openOf）。開けなければ字だけ。
   * 長押しで字を選べるよう（Android・Firefox は button の中の字を選ばせない）、button にせず div に role と tabindex を付ける。Enter・Space は homeKey で受ける。
   * 内容は digestOf。要約を待つ間は点 3 つの明滅で、吹き出しは点に合わせて小さくなる。
   */
  function bubble(e) {
    const text = digestOf(e);
    const cls = digestPending(e) ? 'bub pending' : 'bub';
    const t = openOf(e);
    if (!t) return html`<div class="${cls}">${text}</div>`;
    return html`<div class="${cls}${t.here ? ' picked' : ''}" role="button" tabindex="0" data-tl-open="${t.id}" data-tl-seq="${t.seq}" aria-current=${t.here ? 'true' : nothing}>${text}</div>`;
  }
  /** 要約を待っているメッセージ本体の記録か（要約がまだない）。 */
  const digestPending = e => typeof e.digest !== 'string' && isMessageBody(e);
  /**
   * 吹き出しと issue の列の投稿の文（番号はリンク）。要約（digest）があれば要約、メッセージ本体の記録で要約がまだなければ点 3 つの明滅（#740）。
   * メッセージ本体と結び付かない人格の talk の記録（要約が付かない）は、記録の文。
   */
  const digestOf = e => (typeof e.digest === 'string' ? linked(e.digest, e) : digestPending(e) ? digestDots() : linked(e.text ?? '', e));

  /** ぶら下げた返事を、話した人ごとの塊にする。メッセージは塊を始め（「返事」のバッジ）、記録は同じ人格の塊に続ける（違えば名前だけの塊を始める）。 */
  function threadBlocks(items) {
    const blocks = [];
    for (const x of items) {
      const w = x.kind === 'msg' ? speakerOf(x.e) : ownerOf(x.e);
      const last = blocks[blocks.length - 1];
      if (x.kind === 'ev' && last && last.persona === x.e.persona) { last.entries.push(x); continue; }
      blocks.push({ persona: x.kind === 'msg' && x.e.direction === 'received' ? x.e.peer : x.e.persona, who: w, act: x.kind === 'msg' ? actLabel(x.e.act) || actLabel('reply') : null, entries: [x] });
    }
    return blocks;
  }

  function evClass(e) {
    const tags = knownTags(e);
    const weight = tags.includes('danger') ? 'danger' : tags.includes('important') ? 'imp' : tags.includes('alert') ? 'alert' : '';
    return ['ev', weight].filter(Boolean).join(' ');
  }
  /**
   * 記録の 1 行。行頭にタグのアイコン、文（番号はリンク）。リンク先があれば右端の ↗。
   * issue・PR の記録の ↗ は、den のリポジトリなら文の中の番号と同じ den の中のページを開く。ほか（push など、repos.json にないリポジトリ）は今までどおりそのリンク。
   * 行を押すと、ホームのまま、その記録を中心に詳細を開く（#696。番号と ↗ は今の行き先のまま）。
   */
  function evRow(e) {
    // 連絡係から届いたメッセージは、受け手の段に「🦜 連絡係から」と要約（さえずり）の 1 行（#1103）
    const inner = isLiaison(e)
      ? html`<span class="evt">${`${LIAISON_NAME}から`} ${digestOf(e)}</span>`
      : html`${subagentMark(e)}${tagIcons(knownTags(e))}${ctx.eventText(e, refPersona(e))}`;
    const t = openOf(e);
    const open = t ? html`<button type="button" class="evopen${t.here ? ' picked' : ''}" data-tl-open="${t.id}" data-tl-seq="${t.seq}" aria-current=${t.here ? 'true' : nothing}>${inner}</button>` : html`<span class="evopen">${inner}</span>`;
    return html`<div class="evrow">${open}${ctx.extLink(e, refPersona(e))}</div>`;
  }

  /* ---------- issue の列 ---------- */
  /** 受け持ちの人格の行の文。「オーナー 🛒 shop/調査担当」。人格の一覧で引けなければ、渡された名前。 */
  const ownerLine = owner => `オーナー ${label(who(owner && owner.id) ?? { emoji: '💻', name: (owner && owner.name) || '' })}`;

  /**
   * issue の列のアイコン（バーと、1 列の下のスイッチ）。対応中は issue のアイコン（--ok）。
   * 直近に閉じたものは、PR をマージしたものはマージのアイコン（--merged）、ほかは GitHub の閉じた理由（state_reason）で、
   * 見送り（not_planned）は丸に斜線（--muted）、完了と理由が分からないものは丸囲みのチェック（--merged）。
   */
  function issueIcon(i) {
    if (isPull(i)) return pullIcon(i);
    if (!isClosed(i)) return html`<span class="hic" aria-hidden="true">${ISSUE_SVG}</span>`;
    if (arr(i.pulls).some(pr => pr.state === 'merged')) return html`<span class="hic merged" aria-hidden="true">${MERGED_SVG}</span>`;
    if (i.state_reason === 'not_planned') return html`<span class="hic shut" aria-hidden="true">${ISSUE_SKIP_SVG}</span>`;
    return html`<span class="hic merged" aria-hidden="true">${ISSUE_DONE_SVG}</span>`;
  }

  /**
   * 着手した PR の列（#725）のアイコン。対応中は PR のアイコンで、open は --ok、ドラフトは --muted。
   * 直近に閉じたものは issue と同じルールで、マージしたらマージのアイコン（--merged）、マージせずに閉じたら閉じた PR のアイコン（--muted）。
   */
  function pullIcon(i) {
    if (i.pull_state === 'merged') return html`<span class="hic merged" aria-hidden="true">${MERGED_SVG}</span>`;
    if (isClosed(i) || i.pull_state === 'closed') return html`<span class="hic shut" aria-hidden="true">${PR_CLOSED_SVG}</span>`;
    return html`<span class="${i.draft === true ? 'hic shut' : 'hic pr'}" aria-hidden="true">${PR_SVG}</span>`;
  }

  /** issue の番号（PR なら pr を true）の行き先。受け持ちの人格のイシューの詳細（links.js）。 */
  const refOf = (i, number, pr = false) => ({ repo: i.repo_full, number, pr });
  /** issue のバーの内容。「⊙ 🦊 den #618」。着手した PR の列は「🦊 den #617」の後ろに「PR」のピル（#725）。押すと、その issue（PR）のイシューの詳細を開く（#683）。 */
  function issueHead(i) {
    const r = repoName(i);
    const pill = isPull(i) ? html`<span class="hpill">PR</span>` : '';
    return ctx.refLink(refOf(i, i.issue, isPull(i)), html`${issueIcon(i)}<span class="hrepo">${`${r.emoji} ${r.name}`}</span><span class="hno">${`#${i.issue}`}</span>${pill}`, 'hhead tlp');
  }

  /**
   * 着手した PR の列のカードの PR の行（#725）。issue のカードの PR の行と同じ形で「PR #617」を 1 つ。番号の後ろに、オールグリーンなら緑の丸のチェック（#1147）、変化量（diff-size.js）。ドラフトなら右端に「ドラフト」のバッジ、閉じたものは「マージ」「閉じた」のバッジ。ブランチ名は出さない。
   */
  function pullRow(i) {
    // 閉じ方が分からない閉じた PR は、バーのアイコン（pullIcon）とそろえて閉じた形にする
    const state = i.pull_state ?? (isClosed(i) ? 'closed' : 'open');
    const s = PR_STATE[state] || PR_STATE.open;
    const tag = s.word ? html`<span class="hst st-${state}">${s.word}</span>` : i.draft === true ? html`<span class="hst st-draft">ドラフト</span>` : '';
    return ctx.refLink(refOf(i, i.issue, true), html`${s.icon}<span>${`PR #${i.issue}`}</span>${allGreenMark(i)}${diffHome(i)}${baseTag(i)}${tag}`, 'hpr');
  }

  /** issue のマージ権。閉じた issue と、オーナーを人格の一覧で引けない issue は null。オンは「すべて」か、「イシュー」の許可リストに入っているとき。 */
  function mergeOn(i) {
    const p = !isClosed(i) && i.owner && byId(i.owner.id);
    if (!p) return null;
    const m = mergeOf(state.merges, p);
    const all = m.mode === 'all';
    return { p, all, on: all || (m.mode === 'issues' && m.issues.includes(i.issue)) };
  }

  /**
   * PR の枠の右の欄のスイッチ（#1022）。オンは、issue がオーナーの人格のマージ権（「イシュー」の許可リスト）に入っているとき。
   * 押すと、その許可リストに足す・外す（actions.js の homeMerge）。字は添えず、鍵はつまみの中に描く。
   * 閉じた issue と、オーナーを人格の一覧で引けない issue には出さない。
   * オーナーのマージ権が「すべて」なら、オンで押せない形にする（足すと、その issue だけの「イシュー」に狭まってしまう）。
   */
  function mergeSwitch(i) {
    const o = mergeOn(i);
    if (!o) return '';
    const { p, all, on } = o;
    const sending = !!mergeRec(state.merges, p.id).sending;
    return html`<div class="hmc"><button type="button" class="${all ? 'sswitch hmsw all' : 'sswitch hmsw'}" role="switch" aria-checked="${on}" aria-label="${`#${i.issue} のマージ権（${fullName(p)}${all ? '・すべて' : ''}）`}" aria-disabled=${all || ctx.mergeLocked(p.id) ? 'true' : nothing} aria-busy=${sending ? 'true' : nothing} data-home-merge="${i.issue}" data-owner="${p.id}"><span class="sknob" aria-hidden="true">${KEY_SVG}</span></button></div>`;
  }

  /** issue の列の内容。カード（タイトル、受け持ち、PR の枠）と、結んだ記録（新しい順）。PR の枠は、左に PR の行を縦に並べ、右にマージ権のスイッチ。 */
  function issueBody(i) {
    const pulls = arr(i.pulls);
    const prs = isPull(i) ? pullRow(i) : pulls.length
      ? pulls.map(pr => {
        const s = PR_STATE[pr.state] || PR_STATE.open;
        // 押すと、PR ではなく、この列の issue の詳細を開く（#1197）。番号の後ろに変化量（diff-size.js）、マージ先がデフォルトブランチ以外ならその後ろに「→ <ブランチ名>」のバッジ（#734）
        return ctx.refLink(refOf(i, i.issue), html`${s.icon}<span>${`PR #${pr.number}`}</span>${allGreenMark(pr)}${diffHome(pr)}${baseTag(pr)}${s.word ? html`<span class="hst st-${pr.state}">${s.word}</span>` : ''}`, 'hpr');
      })
      : html`<div class="hpr none">PR はまだ</div>`;
    return html`<div class="hcard">
        ${ctx.refLink(refOf(i, i.issue, isPull(i)), i.title || `#${i.issue}`, 'htitle tlp')}
        <div class="howner">${ownerLine(i.owner)}</div>
        <div class="hprs"><div class="hprl">${prs}</div>${mergeSwitch(i)}</div>
      </div>
      ${feedList(i)}`;
  }
  const NO_FEED = html`<p class="none hnone">結んだ動きはまだありません。</p>`;
  /** issue の列の並び。時間が空いた所に点線と時刻（1 つ目の上は、PR の枠との境目になる）を入れ、レビューは 1 回ずつカードにする。 */
  const feedList = i => feedItems(withLines(issueFeed(i)), i);
  const feedItems = (feed, i) => (feed.length ? html`<ul class="hfeed">${repeat(feed, x => x.key, x => (x.kind === 'line' ? lineItem(x) : feedItem(x, i)))}</ul>` : NO_FEED);
  /**
   * リポジトリの画面のイシューのログ（issue-log.js）の並び。形は issue の列と同じ。指摘は、den が記録と一緒に返したものではなく、渡された回（{ key, at, r }）を並べる。
   * topLine は、1 つ目の上にもいつも点線を入れるか（詳細の下に続ける 1 列）。列では上にヘッダーがあるので、タイムラインと同じく、1 つ目が今日のものでないときだけ日付きで入れる。
   */
  function issueLogFeed(i, rounds, topLine) {
    const only = { ...i, findings: [], findings_more: false };
    const feed = withLines(issueFeed(only, rounds));
    return feedItems(topLine || (feed.length && daysAgo(feed[0].at) !== 0) ? feed : feed.slice(1), only);
  }
  /** 記録 e の行を押すと開く詳細（view-record.js） { id, seq } と、その詳細を開いているか（here）。開けない記録（全体の記録、一覧にいない人格）は null。 */
  function pressOf(e, i) {
    const id = e.scope !== 'den' || e.kind === 'talk' ? refPersona(e, i.repo) : null;
    return id && byId(id) && Number.isSafeInteger(e.seq) ? { id, seq: e.seq, here: ctx.recordOf(id) === e.seq } : null;
  }
  /** 行の文の属性。行（li）のどこを押しても開くが、フォーカスと読み上げは文が受ける（view-record.js の keydown）。 */
  const pressText = (cls, t, text) => (t
    ? html`<span class="${cls}${t.here ? ' picked' : ''}" role="button" tabindex="0" aria-current=${t.here ? 'true' : nothing}>${text}</span>`
    : html`<span class="${cls}">${text}</span>`);

  /**
   * 結んだ記録と、答えを待つ質問と、レビューの指摘の回を新しい順に。回は記録した時刻の位置に置く。
   * 指摘を記録できた記録（den の record_findings の呼び出しが成功したもの）は、回の見出しで代えるので出さない（タイムラインには残す）。
   * 失敗したもの（failed）と止められたもの（blocked）は、回ができていないので 1 行で出す。
   * 人格の操作と組になる見回りの記録（pair.js の ownPairs）は出さない（タイムラインと同じ）。
   * more は、i が持つ回のほかに並べる回。
   */
  function issueFeed(i, more = []) {
    const recorded = e => RECORD_FINDINGS.test(e.tool || '') && !e.failed && e.kind !== 'blocked';
    const pairs = ownPairs(arr(i.events));
    const events = arr(i.events).filter(e => !recorded(e) && !pairs.has(e.seq)).map(e => ({ key: `e${e.seq}`, at: e.at, e }));
    const questions = arr(i.questions).map(q => ({ key: `q${q.id}`, at: q.asked_at, q }));
    const rounds = arr(i.findings).filter(r => r && Number.isSafeInteger(r.round) && Number.isFinite(r.at)).map(r => ({ key: `r${r.round}`, at: r.at, r }));
    return [...events, ...questions, ...rounds, ...more].sort((a, b) => b.at - a.at);
  }

  /**
   * リポジトリの画面の一覧の行に添える、対応中の issue（か PR）n の最後の記録（view-work.js）。{ emoji, text, at, bad }。まだ読めていないか、記録がなければ null。
   * 行はボタンなので、文の中の番号はリンクにしない。bad は、失敗したか止められた記録。
   */
  function lastRecord(repo, n) {
    const i = issuesNow().find(x => x.repo === repo && x.issue === n && !isClosed(x));
    const x = i && issueFeed(i)[0];
    if (!x) return null;
    const emojiOf = id => (who(id) ?? { emoji: '💻' }).emoji;
    if (x.r) return { emoji: emojiOf(i.owner && i.owner.id), text: roundHead(x.r), at: x.at, bad: false };
    if (x.q) return { emoji: emojiOf(x.q.persona), text: x.q.text, at: x.at, bad: false };
    const { e } = x;
    const w = e.kind === 'talk' && !isLiaison(e) ? speakerOf(e) : ownerOf(e, repo);
    const text = typeof e.digest === 'string' ? e.digest : digestPending(e) ? digestDots() : e.text ?? '';
    return { emoji: w.emoji, text: isLiaison(e) ? html`${`${LIAISON_NAME}から`} ${text}` : text, at: e.at, bad: e.failed === 1 || e.kind === 'blocked' };
  }

  /** 投稿（アバター付き）にする記録。メッセージと GitHub の記録。ほかは 1 行。 */
  const isPost = e => e.kind === 'talk' || e.kind === 'github' || e.kind === 'pr';

  /** 並びの 1 件。 */
  function feedItem(x, i) {
    if (x.r) return html`${roundCard(x.r, i)}${isOldest(x.r, i) ? olderRounds(i) : ''}`;
    if (x.q) {
      const w = who(x.q.persona) ?? { emoji: '💻', name: x.q.persona, online: false };
      return post(w, x.q.persona, html`<span class="tg">質問</span>`, ctx.linked(x.q.text, x.q.persona));
    }
    const e = x.e;
    const t = pressOf(e, i);
    const at = { id: t?.id ?? nothing, seq: t?.seq ?? nothing };
    // 連絡係から届いたメッセージは、タイムラインと同じく、受け手の「🦜 連絡係から」とさえずりの 1 行（#1103）
    if (isLiaison(e)) return html`<li class="hl" data-record=${at.id} data-record-seq=${at.seq}><span class="hle" aria-hidden="true">${ownerOf(e).emoji}</span>${pressText('hlt', t, html`${`${LIAISON_NAME}から`} ${digestOf(e)}`)}</li>`;
    // リポジトリの記録は、列のリポジトリの記録
    const w = e.kind === 'talk' ? speakerOf(e) : ownerOf(e, i.repo);
    // リポジトリの記録の名前は、そのリポジトリのメインへのリンク
    const from = e.kind === 'talk' && e.direction === 'received' ? e.peer : isShared(e) ? w.main : e.persona;
    if (isPost(e)) {
      if (e.kind === 'talk') {
        const toId = e.direction === 'received' ? e.persona : e.peer;
        const to = e.direction === 'received' ? ownerOf(e) : peerOf(e);
        const act = actLabel(e.act);
        return post(w, from, html`<span class="ta">${`→ ${to.emoji}`}</span> ${ctx.personaLink(toId, to.name, 'to', to.name)}${act ? html`<span class="tg">${act}</span>` : ''}`, digestOf(e), '', t);
      }
      return post(w, from, html`<span class="tg">GitHub</span>`, linked(e.text, e, i.repo), ctx.extLink(e, refPersona(e, i.repo)), t);
    }
    return html`<li class="hl ${evClass(e).replace('ev', '').trim()}" data-record=${at.id} data-record-seq=${at.seq}><span class="hle" aria-hidden="true">${w.emoji}</span>${tagIcons(knownTags(e))}${pressText(e.kind === 'command' ? 'hlt mono' : 'hlt', t, linked(e.text, e, i.repo))}${ctx.extLink(e, refPersona(e, i.repo))}</li>`;
  }

  /** 指摘の回の見出しの文。指摘のない回は件数の所を「指摘なし」にする（行は足さない）。 */
  const roundHead = r => `レビュー · ${Number.isSafeInteger(r.pr) ? `PR #${r.pr} の ` : ''}${r.round} 回目 · ${arr(r.findings).length ? `${r.findings.length} 件` : '指摘なし'}`;
  /**
   * レビューの 1 回のカード。太字の見出し（「レビュー · PR #622 の 1 回目 · 3 件」）と、指摘を 1 件ずつ（記号の順）。指摘がなければ見出しだけ。
   * 指摘の行は、状態のマーク、指し方（#622-a）、要約、状態のバッジ（findings.js）に、出どころを添える。
   * 状態が変わったら、読み直した回でマークとバッジが替わる（行は足さない）。
   * timed なら、見出しの右端に記録した時刻を出す（点線を入れない、イシューの詳細の列）。
   */
  function roundCard(r, i, timed = false) {
    const list = arr(r.findings);
    return html`<li class="hrv" data-round="${r.round}"><div class="hrvb"><p class="hrvh"><span class="hrvt">${roundHead(r)}</span>${timed ? html`<span class="htm">${rel(r.at)}</span>` : ''}</p>${list.length ? html`<ul class="hrvl">${list.map(f => findingRow(f, i))}</ul>` : ''}</div></li>`;
  }
  /** den が返さなかった古い回があるときの、列の一番古い回か。その下に olderRounds の 1 行を出す。 */
  const isOldest = (r, i) => i.findings_more === true && r.round === Math.min(...arr(i.findings).map(x => x.round));

  /** 「古い回はイシューの詳細で」。押すと、その issue をリポジトリの画面のイシューで選ぶ。リポジトリの人格が一覧にいなければ字だけ。 */
  function olderRounds(i) {
    const owner = mainOf(i.repo)?.id ?? null;
    const text = '古い回はイシューの詳細で';
    return html`<li class="hfold">${owner ? html`<button type="button" class="hfopen" data-go-issue="${i.issue}" data-go-owner="${owner}">${text}</button>` : html`<span>${text}</span>`}</li>`;
  }

  /** 指摘の 1 件。マーク・指し方・状態のバッジ・見送りの理由と分けた先は、イシューの詳細と同じ部品（findings.js の findingBits）。 */
  function findingRow(f, i) {
    const b = findingBits(f, i.repo_full);
    return html`<li class="hfr" data-ref="${b.ref}">${b.mark}<div class="hfb">
        <p class="hfs">${b.refHtml}${f.summary}</p>${b.why}
        <p class="hfm">${b.tag}<span class="hfo">${sourceOf(f, i)}</span></p>
      </div></li>`;
  }

  /**
   * 指摘の出どころ。レビュースキル、人格は絵文字と名前（issue のリポジトリの人格から名前で引き、なければ全体から。いなければ名前）、利用者は名前。
   */
  function sourceOf(f, i) {
    if (f.source === 'skill') return 'レビュースキル';
    if (f.source === 'persona') {
      const named = x => fullName(x) === f.source_name;
      const p = f.source_name && (state.personas.find(x => x.repo === i.repo && named(x)) || state.personas.find(named));
      const w = p && who(p.id);
      return w ? label(w) : f.source_name || '人格';
    }
    return f.source_name || '利用者';
  }

  /** 投稿。w は話した人格（id は名前のリンクの先。den の外の相手なら字のまま）、ext は文の後ろの ↗、t は押すと開く詳細（pressOf）。 */
  function post(w, id, meta, text, ext = '', t = null) {
    return html`<li class="hp" data-record=${t?.id ?? nothing} data-record-seq=${t?.seq ?? nothing}><span class="hav" aria-hidden="true">${w.emoji}${w.online ? html`<i></i>` : ''}</span><div class="hpb">
        <div class="hpm">${ctx.personaLink(id, w.name, 'hpn', w.name)}${meta}</div>
        <div class="hpx">${t ? pressText('hpt', t, text) : text}${ext ? html` ${ext}` : ''}</div>
      </div></li>`;
  }

  /* ---------- バー ---------- */
  /**
   * ホームのバー。タイムラインでは「⌂ ホーム」「● オンライン n」と絞り込み、1 列の issue の列では「⊙ 🦊 den #621」（絞り込みは出さない）。
   * id（hband）は、列を並べる幅ではタイムラインのバーに、1 列では選んだ列のバーに付ける。
   */
  function homeBand(issue, shown = true) {
    const id = shown ? 'hband' : nothing, menu = ctx.drawerButton(shown ? 'drawerBtn' : nothing);
    if (issue) return html`<div class="bhead hband" id=${id}><div class="bleft">${menu}<h1 class="hname hissue">${issueHead(issue)}</h1></div></div>`;
    const online = state.personas.filter(p => p.state === 'online').length;
    return html`<div class="bhead hband" id=${id}>
      <div class="bleft">${menu}<h1 class="hname hhome">ホーム</h1><span class="hlive" title="${`オンラインの人格 ${online}`}"><i aria-hidden="true"></i>${`オンライン ${online}`}</span></div>
      <div class="bright">${ctx.feedPick()}</div>
    </div>`;
  }

  /* ---------- 本文 ---------- */
  const issuesNow = () => arr(homeOf().issues);
  /** 1 列で見せる列。選んだ issue がもう対応中でなければタイムライン。 */
  function tabNow() {
    const t = state.homeTab;
    return t !== TIMELINE && issuesNow().some(i => issueKey(i) === t) ? t : TIMELINE;
  }

  /** ホームの本文と、押した記録の詳細（view-record.js の recordPane）。詳細は右端に重ねるか、固定すると右に並べる。1 列では全面に出す。 */
  const homeView = () => html`<div class="rshell hshell" id="homeBody">${homeCols()}${ctx.recordPane()}</div>`;
  function homeCols() {
    const issues = issuesNow();
    if (state.cols > 1) {
      return html`<div class="hcols" id="hcols">
        <section class="hc htl" aria-label="タイムライン">${homeBand(null)}${freshPill()}<div class="hscroll" id="htl" data-hk="${TIMELINE}">${timelineBlock()}</div></section>
        ${repeat(issues, issueKey, i => html`<section class="hc hiss" aria-label="${issueLabel(i)}"><div class="hib">${issueHead(i)}</div><div class="hscroll" data-hk="${issueKey(i)}">${issueBody(i)}</div></section>`)}
        ${issuesFailed() ? html`<section class="hc hiss" id="hissFail" aria-label="対応中の issue"><div class="hib"><span class="hic" aria-hidden="true">${ISSUE_SVG}</span><span class="hrepo">対応中の issue</span></div><div class="hscroll"><p class="none" role="status">${failText()}</p></div></section>` : ''}
      </div>`;
    }
    // 1 列では、タイムラインと issue の列を同じ幅で横に並べ（下の「1 列の横の移動」）、選んだ列のバーと issue の列の中身に id を付ける
    const tab = tabNow();
    const pane = (key, label, band, body, fresh = '') => html`<section class="hsec" id="${paneId(key)}" data-home-pane="${key}" role="tabpanel" aria-label="${label}">
        ${band}${fresh}<div class="hscroll" id=${key === TIMELINE ? 'htl' : key === tab ? 'hissue' : nothing} data-hk="${key}">${body}</div>
      </section>`;
    return html`<div class="hone" id="hone" @scroll=${paneScroll}>
      ${pane(TIMELINE, 'タイムライン', homeBand(null, tab === TIMELINE), timelineBlock(), freshPill())}
      ${repeat(issues, issueKey, i => pane(issueKey(i), issueLabel(i), homeBand(i, issueKey(i) === tab), issueBody(i)))}
    </div>`;
  }
  /** 1 列の列の要素の id（下のスイッチの aria-controls）。 */
  const paneId = key => `hpane-${key}`;
  const issueLabel = i => `${repoName(i).name}${isPull(i) ? ' PR' : ''} #${i.issue}`;
  /** 対応中の issue を一度も読めていない（読めなかった）。列（1 列ではスイッチの代わり）に読めなかったことを出す。 */
  const issuesFailed = () => homeOf().issues === null && !!homeOf().issuesError;
  const failText = () => `対応中の issue を読み込めませんでした。${homeOf().issuesError.message || ''}`;

  /** 1 列のフッターのスイッチ。「⌂ タイムライン」「⊙ den #618」…。横にスクロールする。読めなかったときは、スイッチの代わりに読めなかったことを出す。記録の詳細を全面に出している間は出さない。 */
  function homeStatus() {
    if (state.cols > 1 || state.recordAt) return nothing;
    if (issuesFailed()) return html`<div class="sb"><div class="tablist hswitch hfail" id="hswitch" role="status">${ISSUE_SVG}<span>${failText()}</span></div></div>`;
    const tab = tabNow();
    const btn = (key, icon, text) => html`<button type="button" role="tab" data-home-tab="${key}" aria-selected="${key === tab}" aria-controls="${paneId(key)}">${icon}${text}</button>`;
    return html`<div class="sb"><div class="tablist hswitch" id="hswitch" role="tablist" aria-label="ホーム">
      ${btn(TIMELINE, tagSvg('den'), html`<span>タイムライン</span>`)}
      ${repeat(issuesNow(), issueKey, i => btn(issueKey(i), switchIcon(i), html`<span><small>${i.repo}</small>${` #${i.issue}`}</span>`))}
    </div></div>`;
  }

  /**
   * 下のスイッチの issue のアイコン。マージ権がオン（PR の枠のスイッチと同じ判定。「すべて」も含む）なら、右下に鍵の丸を重ねる（#1116）。
   * マージ権がオフで、結んだ開いた PR（PR そのものの項目なら、その PR）がオールグリーンなら、同じ所に緑の丸のチェックを重ねる（#1333）。
   */
  function switchIcon(i) {
    const o = mergeOn(i);
    const badge = o?.on ? html`<span class="hkey" aria-hidden="true">${KEY_SVG}</span>` : allGreenOf(i) ? html`<span class="hkey ok" aria-hidden="true">${OK_CHECK_SVG}</span>` : '';
    return badge ? html`<span class="hkeyed">${issueIcon(i)}${badge}</span>` : issueIcon(i);
  }
  /** 下のスイッチのチェックの丸の中の白いチェック。9px でも細く見えないよう線を 2 にする（PR のピルのチェックと同じ）。見本の sprite でも効くよう、CSS ではなく属性で指す。 */
  const OK_CHECK_SVG = html`<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3.5 8.5l3 3 6-7"/></svg>`;
  /** 開いた issue か PR の、結んだ開いた PR（PR そのものの項目なら、その PR）にオールグリーンがあるか。 */
  const allGreenOf = i => !isClosed(i) && (isPull(i) ? i.all_green === true : arr(i.pulls).some(pr => pr.state === 'open' && pr.all_green === true));

  /* ---------- 1 列の横の移動（#1255） ----------
     1 列では、タイムラインと issue の列（homeCols）を横に並べ（#hone）、横にスクロールして替える。作りはイシューの画面（view-issue.js の「1 列の横の移動」）と同じ。
     払う動きと列の吸着はブラウザに任せ（panel.css の .hone）、止まった列を選ぶ（homeTab）。
     選んだ列がスクロールのほかで替わったら（下のスイッチ）、その列へ横に動かす。幅が変わったときと、選んだ列が並びから外れたときは、動かさずに合わせる。 */
  /** 横の動きが続いているとみなす時間（ms）。スクロールがこの間来なければ止まったとみなす。GOING は、選んだ列へ動かしている間。 */
  const SLIDE = 150, GOING = 1000;
  let touching = false; // 列の並びに指を置いている
  let lifts = new Set(); // 指を離したことを受ける要素（paneTouch で付けた受け手を、指を全部離したらまとめて外す）
  let start = null; // 指を置いたときに見えていた列の鍵。払っている間に列の並びが替わっても、この列から何列動いたかで止まった列を引く
  let slide = { bar: null, until: 0 }; // 横に動いている列の並びの要素と、動きが続いているとみなす時刻の終わり
  let going = null; // 動かしている先 { key, until }
  let stopWait = null; // 止まったとみなす予定
  let aligned = null; // 最後に合わせた形 { w: 並びの幅, key: 選んだ列の鍵 }。key が null なら、次は選んだ列へ動かす
  let observed = null; // 大きさを見張っている並びの要素
  const strip = () => $('hone');
  const paneEls = bar => [...bar.children].filter(el => el.dataset.homePane);
  const paneEl = (bar, key) => paneEls(bar).find(el => el.dataset.homePane === key) ?? null;
  /** 列を左端に置く、並びのスクロールの位置。 */
  const leftOf = el => el.offsetLeft - el.parentElement.firstElementChild.offsetLeft;
  /** 指を置いていないことにする。指を離したことが届かなかったとき（下のスイッチを押した、画面が隠れた）にも、並びを動かせるようにする。 */
  function touchesDone() {
    for (const el of lifts) for (const type of ['touchend', 'touchcancel']) el.removeEventListener(type, paneLift);
    lifts = new Set();
    touching = false;
    start = null;
  }
  document.addEventListener('visibilitychange', () => { if (document.hidden) touchesDone(); });

  /**
   * 並びのスクロールが止まった。そこにある列を選ぶ（下のスイッチを押したときと同じ）。指を置いている間は選ばない。
   * 指で払ったときは、指を置いたときの列から 1 列までの隣を引き（払っている間に列が増えたり減ったりしても、違う列を選ばない）、その列に合わせ直す。
   * コードが動かしたとき（going。下のスイッチ）は、その制限をかけない。
   */
  function stopped(bar) {
    stopWait = null;
    const code = going;
    going = null;
    const from = code ? null : start;
    start = null;
    if (touching || bar !== strip() || bar.clientWidth !== aligned?.w) return;
    const w = paneStep(bar), els = paneEls(bar), was = from && paneEl(bar, from);
    const at = was ? els.indexOf(was) + Math.max(-1, Math.min(1, Math.round((bar.scrollLeft - leftOf(was)) / w))) : Math.round(bar.scrollLeft / w);
    const el = els[Math.max(0, Math.min(els.length - 1, at))];
    if (!el) return;
    const to = el.dataset.homePane;
    if (Math.abs(bar.scrollLeft - leftOf(el)) >= 1) {
      bar.scrollTo({ left: leftOf(el), behavior: REDUCED.matches ? 'instant' : 'smooth' });
      // 合わせている途中に描き直しても、keepPane が instant に置き換えて跳ばないようにする
      if (!REDUCED.matches) going = { key: to, until: performance.now() + GOING };
    }
    if (to === tabNow()) return;
    aligned = { ...aligned, key: to };
    set({ homeTab: to });
  }
  const waitStop = bar => {
    clearTimeout(stopWait);
    stopWait = setTimeout(() => stopped(bar), SLIDE);
  };

  /** 並び（#hone）のスクロール。幅が変わってブラウザが位置を合わせたとき（keepPane が合わせ直す）は受けない。 */
  function paneScroll(e) {
    const bar = e.currentTarget;
    if (bar.clientWidth !== aligned?.w) return;
    slide = { bar, until: performance.now() + SLIDE };
    if (!touching) waitStop(bar);
  }
  /** 指を離した。止まるのを待って選ぶ（指を離した要素で受ける。描き直しで外れた要素の touchend は、window に届かない）。 */
  function paneLift(e) {
    if (e.touches.length) return;
    const from = start;
    touchesDone();
    start = from;
    const bar = strip();
    if (!bar) return;
    slide = { bar, until: performance.now() + SLIDE };
    waitStop(bar);
  }
  /** 並びに指を置いた。動かしている途中なら、止まった所から払う。2 本目の指は、1 本目の指を置いたときの列を基準のままにする。 */
  function paneTouch(e) {
    const bar = e.target.closest?.('#hone');
    if (!bar) return;
    if (!touching) start = paneEls(bar)[Math.round(bar.scrollLeft / (paneStep(bar) || 1))]?.dataset.homePane ?? null;
    touching = true;
    going = null;
    clearTimeout(stopWait);
    stopWait = null;
    lifts.add(e.target);
    for (const type of ['touchend', 'touchcancel']) e.target.addEventListener(type, paneLift, { passive: true });
  }
  window.addEventListener('touchstart', paneTouch, { passive: true });

  /** 下のスイッチを押した。その列へ横に動かす（keepPane）。払った指を離した直後でも、指を離したことが届かなかったときも動かす。 */
  function tabClick(key) {
    touchesDone();
    going = null;
    slide = { bar: null, until: 0 };
    if (aligned) aligned = { ...aligned, key: null };
    set({ homeTab: key });
  }

  /**
   * 選んだ列を画面に合わせる（描いた後と、並びの大きさが変わったとき）。指を置いているか、払った後に動いている間は触らない。
   * 選んだ列がスクロールのほかで替わったら、横に動かす。幅が変わったとき、初めて描いたとき、前に合わせた列が並びから外れたときは動かさない。
   * 動かしている途中に、別の列を選んだら、その列へ向かい直す。
   */
  function keepPane(bar) {
    const w = bar.clientWidth;
    if (!w) return;
    const key = tabNow(), el = paneEl(bar, key);
    if (!el) return;
    const was = aligned;
    const moved = !was || was.key !== key || was.w !== w;
    aligned = { w, key };
    const now = performance.now();
    if (touching || (going && now < going.until && going.key === key)) return;
    if (!moved && slide.bar === bar && now < slide.until) return;
    const left = leftOf(el);
    if (Math.abs(bar.scrollLeft - left) < 1) return;
    // 前に合わせた列が並びから外れた（見ていた issue が対応中でなくなった）ときは、幅が変わったときと同じく動かさずに合わせる（何列も滑らない）
    const gone = !!was?.key && !paneEl(bar, was.key);
    const slideTo = moved && !!was && was.w === w && !gone && !REDUCED.matches;
    going = slideTo ? { key, until: now + GOING } : null;
    // 指を置いたときの列は、コードが動かした後の止まり方には使わない（タップの後に動かしたときに、違う列に止めない）
    start = null;
    bar.scrollTo({ left, behavior: slideTo ? 'smooth' : 'instant' });
  }
  const sizes = new ResizeObserver(() => { const bar = strip(); if (bar) keepPane(bar); });
  /** 描いた後に呼ぶ（syncHome）。1 列のホームでなければ、合わせた形を忘れる。 */
  function paneAfter() {
    const bar = atHome() ? strip() : null;
    if (bar !== observed) {
      sizes.disconnect();
      observed = bar;
      if (bar) sizes.observe(bar);
    }
    if (!bar) { aligned = going = null; return; }
    keepPane(bar);
  }

  /** 押せる行か吹き出し（data-tl-open）の詳細を開く（view-record.js）。 */
  const openTl = go => ctx.openRecord(go.dataset.tlOpen, Number(go.dataset.tlSeq), go);
  /** 吹き出し（div の role="button"）にフォーカスして Enter・Space を押したら開く。中のリンクにフォーカスしているときはリンクに任せる。 */
  document.addEventListener('keydown', e => {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    if (e.repeat || e.altKey || e.ctrlKey || e.metaKey || e.isComposing) return;
    const go = e.target instanceof Element && e.target.matches('#view .bub[role="button"][data-tl-open]') ? e.target : null;
    if (!go) return;
    e.preventDefault();
    openTl(go);
  });

  /** ホームの押下（スイッチ、タイムラインの行など）。受けたら true。 */
  function homeClick(e) {
    const tab = e.target.closest('[data-home-tab]');
    if (tab) { tabClick(tab.dataset.homeTab); return true; }
    if (e.target.closest('#view [data-home-top]')) { toTop(); return true; }
    // issue の列の PR の枠のスイッチ（#1022）。変えている間（aria-disabled）は押しても何もしない
    const sw = e.target.closest('#view [data-home-merge]');
    if (sw) {
      if (sw.getAttribute('aria-disabled') !== 'true') ctx.homeMerge(sw.dataset.owner, Number(sw.dataset.homeMerge));
      return true;
    }
    // タイムラインの記録の行と吹き出し（#696）。番号・人格の名前・↗ は links.js の linkClick が先に受ける
    const go = e.target.closest('#view [data-tl-open]');
    if (go) {
      // 吹き出しの字をなぞって選んだ後の click では開かない
      const picked = window.getSelection();
      if (picked && !picked.isCollapsed && go.contains(picked.anchorNode)) return true;
      openTl(go);
      return true;
    }
    // 「古い回はイシューの詳細で」、番号と ↗、人格の名前は links.js の linkClick（panel.js が先に受ける）
    return false;
  }

  return { onHomeVersions, homeBefore, homeCarry, syncHome, homeView, homeStatus, homeClick, inboxStream, lastRecord, issueIcon, ownerLine, mergeSwitch, roundCard, issueLogFeed, homeRev };
}
