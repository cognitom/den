// コンソールのホーム（#624）。人格をまたいだタイムラインと、対応中の issue の列の読み込みと描画。
// 文脈（ctx）を受けて関数を返す。den を呼ぶインターフェース（port）と、ほかのモジュールの関数（絞り込みのボタン、ドロワーの出し方）は、使うときに ctx から読む。
//
// ホームは、表示する人格がいないコンソール（scopedTo が null。アドレスは /）。コンソールを開いた最初の画面で、ドロワーの一番上の「ホーム」の行からも移る。
// - タイムライン（list_timeline）: 全リポジトリの人格（オンラインかによらない）の動きを、ログの流れの形（人格ごとの段、吹き出し、記録の行）で新しいものを上に並べる（timeline.js）。
//   人格の質問のカード（list_questions を全リポジトリで。questions.js）も、質問した人格の段に聞いた時刻の位置で置き、その場で答えられる（#656）。
// - 対応中の issue の列（list_working_issues）: タイムラインの右に、リポジトリごと、番号の順に 1 本ずつ。結んだ記録・質問の間に、レビューの指摘を回ごとに挟む（#625）。
//   その後ろに、直近に閉じた issue（den が 3 件まで返す）を同じ列の形で並べる。見出しのアイコンは、PR をマージしたものはマージ、ほかは閉じた理由で、完了は丸囲みのチェック、見送りは丸に斜線（#657）。
// ペインを並べる幅（2 列以上）では、タイムライン（460px）と issue の列（330px）を横に並べ、画面の幅にはそろえずに横にスクロールする。
// バー（ホーム、オンラインの数、絞り込み）はタイムラインの列だけに付け、絞り込みはタイムラインにだけ効く。
// 1 列では、下のスイッチ（人格のページの「ログ｜イシュー」と同じ形。横にスクロール）で、タイムラインと issue の列を切り替える。
// 読むのはホームにいる間だけで、変化の通知がつながったとき（hello。リビジョンがなくても 1 回）と、den のホームのリビジョン（hello と home）が変わったとき。
// 読み直しは MIN_GAP に 1 回まで。リビジョンが変わったら、タイムラインは一番新しいページを読んで新しい記録を前に足す。
// ドロワーの「対応中 n」は、ホームのリビジョンの working（どのコンソールの変化の通知にも届く）から出す。人格のページでは対応中の issue を読まない。
import { html, nothing } from 'lit-html';
import { repeat } from 'lit-html/directives/repeat.js';
import { arr, mergeOf, mergeRec, peerLabel } from './apply.js';
import { $, REDUCED, baseTag, byId, cssZoom, digestDots, eventsAll, feedHas, fullName, isSupport, knownTags, mainOf, rel, scopedTo, set, stamp, state, talkShown } from './common.js';
import { ISSUE_DONE_SVG, ISSUE_SKIP_SVG, ISSUE_SVG, KEY_SVG, MERGED_SVG, PR_CLOSED_SVG, PR_SVG, UP_SVG, subagentMark, tagIcons, tagSvg } from './icons.js';
import { findingBits } from './findings.js';
import { ownPairs } from './pair.js';
import { actLabel } from './talk-kinds.js';
import { LIAISON_NAME, buildTimeline, homeEvent, isLiaison, isMessageBody, isShared } from './timeline.js';

/** state に足すもの。home は { timeline: { events, more } | null, timelineError, issues: 対応中の issue | null, issuesError }。homeTab は 1 列で見せる列。 */
export const HOME_STATE = { home: { timeline: null, timelineError: null, issues: null, issuesError: null }, homeTab: 'timeline' };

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
/** den の MCP のツール record_findings の呼び出しの記録のツールの名前（mcp__<den で終わるサーバー>__record_findings。src/talk.ts の denToolOf と同じ見方）。 */
const RECORD_FINDINGS = /^mcp__.*den__record_findings$/;

export function createHome(ctx) {
  let versions = null; // den のホームのリビジョン（最後に届いたもの）
  // タイムラインを読んだリビジョンの鍵、読んでいるか、世代、次に読んでよい時刻（読めなかったときの待ちと、間隔の下限）
  let tlKey = null, tlBusy = false, tlGen = 0, tlWait = 0;
  let isKey = null, isBusy = false, isGen = 0, isWait = 0; // issue の列
  let olderBusy = false, olderStuck = null, olderWait = 0;
  let switchShown = null; // 1 列のスイッチで、見える所までスクロールした形（スイッチの要素、選んだ列、列の並び）
  let wake = null; // 待ちが明けたときに描き直す予定

  const atHome = () => !scopedTo;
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

  /**
   * 描き直すたびに呼ぶ。ホームにいてリビジョンが変わっていれば読み直す。初めは、変化の通知がつながる（hello。ホームのリビジョンがなくても）か、切れたと分かるまで待つ。
   * den はオンラインかによらず全人格の記録を返すので、オンラインの人格が増えても読み直さない。
   */
  function syncHome() {
    if (atHome()) {
      carryBack();
      freshAfter();
      growNew();
    }
    if (!ctx.port || !atHome()) return;
    const ready = versions !== null || ctx.linkReady || state.link === 'down';
    const now = Date.now();
    if (ready && !isBusy && isKey !== fullKey()) {
      if (now >= isWait) loadIssues();
      else wakeAt(isWait);
    }
    if (ready && !tlBusy && tlKey !== fullKey()) {
      if (now >= tlWait) loadTimeline();
      else wakeAt(tlWait);
    }
    fillShort();
    if (state.cols === 1) keepSwitch();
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
    for (const el of document.querySelectorAll('#view .hscroll')) {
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
    for (const el of document.querySelectorAll('#view .hscroll')) {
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
   */
  function closeGone(el, s, rows, pairs) {
    const now = new Set(rows);
    const old = s.rows;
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
        patch({ timeline: { events: got, more }, timelineError: null });
        return;
      }
      const fresh = new Map(got.map(e => [e.seq, e]));
      const newer = got.filter(e => e.seq > top);
      const kept = held.events.map(e => fresh.get(e.seq) ?? e);
      patch({ timeline: { events: [...newer, ...kept], more: held.more }, timelineError: null });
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

  /** タイムラインの下端の近くまで来たら、一番古い記録より前を読み足す。読めなければ OLDER_RETRY おいて読み直せるようにする。 */
  async function loadOlder() {
    const t = homeOf().timeline;
    if (olderBusy || tlBusy || !t || !t.more || !t.events.length) return;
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
     タイムラインの一番上（最新）にいないときに記録が届いたら、バーのすぐ下の中央に「↑ 新しい記録 n」を出す。形は人格のログのバッジ（.freshpill）と同じ。
     数えるのは、絞り込みで見えている記録の行と吹き出し（ぶら下げた返事の中のものも）のうち、一番上にいた最後の描き直しの、一番新しい記録より新しいもの。
     起点（freshSeen）を進めるのは、描いた後（読んでいた位置を戻した後）のタイムラインの列（#htl）が一番上にあるときだけ（freshAfter）。
     列がない間（人格のページ、1 列で issue を見ている）は進めないので、戻って読んでいた位置に戻ったら、その間に届いた分も数える。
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
     人格のページへ移るとき（panel.js の switchTo）に、列（.hscroll）ごとに、見えている一番上の行（data-k）と、列の中のその高さを覚える（homeCarry）。
     ホームへ戻ると列の要素は作り直されるので、描いた後に、同じ行を同じ高さに戻す（carryBack）。行が見つからなければ（行の鍵がない issue の列）、同じスクロールの位置にする。
     一番上にいたら一番上のまま（届いた項目を上に足して見せる）。戻すのは、戻って初めて描き終えたときだけで、そのときに描かなかった列（1 列で替えたスイッチの列など）の分は捨てる。 */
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
  /** 人格の絵文字と名前。絵文字はリポジトリのメインのもの（サポートは自分の絵文字）、名前は「den/デザイン」。一覧にいなければ null。 */
  function who(id) {
    const p = id && byId(id);
    if (!p) return null;
    const main = isSupport(p) ? p : mainOf(p.repo) || p;
    return { emoji: main.emoji || '💻', name: fullName(p), online: p.state === 'online' };
  }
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
    if (memo && memo.events === t.events && memo.tags === state.feedTags && memo.questions === questions && memo.personas === state.personas) return memo.items;
    const items = buildTimeline(shownEvents(), { questions: questions.filter(q => known(q.persona)) });
    memo = { events: t.events, tags: state.feedTags, questions, personas: state.personas, items };
    return items;
  }

  function timelineBlock() {
    const { timeline, timelineError } = homeOf();
    if (!timeline) return html`<p class="none">${timelineError ? `読み込めませんでした。${timelineError.message || ''}` : '読み込み中…'}</p>`;
    const items = timelineItems();
    if (!items.length) return html`<p class="none">${timeline.events.length ? '選んだタグの記録はありません' : '人格の動きはまだありません。'}</p>`;
    return html`<ol class="stream tl" id="tlStream">${repeat(items, it => it.key, tlItem)}</ol>${timeline.more ? html`<p class="none hmore">${olderBusy ? '読み込み中…' : ''}</p>` : ''}`;
  }

  /**
   * インボックスの並び（view-inbox.js）。答えを待つ質問・承認・連絡のカードを、タイムラインと同じ形（人格と時刻の段の下にカード）で新しいものを上に並べる。
   * 記録は混ぜない。
   */
  let inboxMemo = null;
  function inboxStream(questions) {
    if (!inboxMemo || inboxMemo.questions !== questions) inboxMemo = { questions, items: buildTimeline([], { questions }) };
    return html`<ol class="stream tl" id="ibStream">${repeat(inboxMemo.items, it => it.key, tlItem)}</ol>`;
  }

  function tlItem(it) {
    if (it.kind === 'sep') {
      // 受けた側だけの talk の段は送り主（den の外の相手なら peer_name と頭の絵文字。なければ 💻）。
      // リポジトリと全体の記録の段は家のアイコン。リポジトリの記録の段の名前は、そのリポジトリのメインへのリンク（全体の記録はリンクにしない）
      const w = it.from ? peerOf(it.from) : it.shared ? sharedWho(it.shared) : ownerOf({ persona: it.persona, persona_name: null });
      const id = it.from ? it.from.peer : it.shared ? w.main : it.persona;
      const inner = html`<span class="bem" aria-hidden="true">${w.emoji}</span><span class="bname" title="${w.name}">${w.name}</span>`;
      return html`<li class="sep who" data-k="${it.key}">${ctx.personaLink(id, inner, 'bwho')}<span class="btime">${stamp(it.at)}</span></li>`;
    }
    if (it.kind === 'ev') return html`<li class="${evClass(it.e)}" data-k="${it.key}">${evRow(it.e)}</li>`;
    if (it.kind === 'q') return ctx.questionItem(it);
    if (it.kind === 'msg') {
      return html`<li class="msg tlmsg" data-k="${it.key}">${bubble(it.e)}</li>${it.to ? html`<li class="tlto" data-k="${`${it.key}-to`}">${toLine(it.e)}</li>` : ''}`;
    }
    return html`<li class="th" data-k="${it.key}">${threadBlocks(it.items).map(b => html`<div class="rp">
        <div class="rw">${ctx.personaLink(b.persona,html`<span class="bem" aria-hidden="true">${b.who.emoji}</span><span class="rn" title="${b.who.name}">${b.who.name}</span>`)}${b.act ? html`<span class="ra">${b.act}</span>` : ''}<span class="rt">${stamp(b.at)}</span></div>
        ${b.entries.map(x => (x.kind === 'msg' ? bubble(x.e) : html`<div class="${evClass(x.e)}">${evRow(x.e)}</div>`))}
      </div>`)}</li>`;
  }

  /**
   * 記録の行か吹き出しを押したときに開く所（#696）。{ id, seq }（その人格の、その記録）か { id, at }（その人格の、その時刻の辺り）。開けなければ null。
   * リポジトリの記録は、そのリポジトリのメインのページのその記録。全体の記録は開かない（null）。
   * 吹き出しは話した側の人格のページで、そのメッセージの記録を開く。送り主が den の外なら、受けた人格のページで開く。
   */
  function openOf(e) {
    // リポジトリの記録は、そのリポジトリのメインのページ（メインの記録にも混ざる）。全体の記録は開かない
    const id = isShared(e) ? refPersona(e) : e.persona;
    return id && byId(id) && Number.isSafeInteger(e.seq) ? { id, seq: e.seq } : null;
  }
  /** 押すと開く所のマーク（data-tl-open と、data-tl-seq か data-tl-at）。 */
  const openAttrs = t => ({ id: t.id, seq: t.seq ?? nothing, at: t.at ?? nothing });

  /**
   * 吹き出し。押すと、話した側の人格のページで、その記録を中心に詳細を開く（openOf）。開けなければ字だけ。
   * 長押しで字を選べるよう（Android・Firefox は button の中の字を選ばせない）、button にせず div に role と tabindex を付ける。Enter・Space は homeKey で受ける。
   * 内容は digestOf。要約を待つ間は点 3 つの明滅で、吹き出しは点に合わせて小さくなる。
   */
  function bubble(e) {
    const text = digestOf(e);
    const cls = digestPending(e) ? 'bub pending' : 'bub';
    const t = openOf(e);
    if (!t) return html`<div class="${cls}">${text}</div>`;
    const a = openAttrs(t);
    return html`<div class="${cls}" role="button" tabindex="0" data-tl-open="${a.id}" data-tl-seq="${a.seq}" data-tl-at="${a.at}">${text}</div>`;
  }
  /** 要約を待っているメッセージ本体の記録か（要約がまだない）。 */
  const digestPending = e => typeof e.digest !== 'string' && isMessageBody(e);
  /**
   * 吹き出しと issue の列の投稿の文（番号はリンク）。要約（digest）があれば要約、メッセージ本体の記録で要約がまだなければ人格のログと同じ点 3 つの明滅（#740）。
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
      blocks.push({ persona: x.kind === 'msg' && x.e.direction === 'received' ? x.e.peer : x.e.persona, who: w, act: x.kind === 'msg' ? actLabel(x.e.act) || actLabel('reply') : null, at: x.e.at, entries: [x] });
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
   * 行を押すと、その人格のページで、その記録を中心に詳細を開く（#696。番号と ↗ は今の行き先のまま）。
   */
  function evRow(e) {
    // 連絡係から届いたメッセージは、受け手の段に「🦜 連絡係から」と要約（さえずり）の 1 行（#1103）
    const inner = isLiaison(e)
      ? html`<span class="evt">${`${LIAISON_NAME}から`} ${digestOf(e)}</span>`
      : html`${subagentMark(e)}${tagIcons(knownTags(e))}${ctx.eventText(e, refPersona(e))}`;
    const t = openOf(e);
    const a = t && openAttrs(t);
    const open = a ? html`<button type="button" class="evopen" data-tl-open="${a.id}" data-tl-seq="${a.seq}" data-tl-at="${a.at}">${inner}</button>` : html`<span class="evopen">${inner}</span>`;
    return html`<div class="evrow">${open}${ctx.extLink(e, refPersona(e))}</div>`;
  }

  /* ---------- issue の列 ---------- */
  /** PR の状態。バッジの言い方はイシューのタブと同じ（「マージ」「閉じた」）。open の PR にはバッジを出さない。 */
  const PR_STATE = { open: { word: null, icon: PR_SVG }, merged: { word: 'マージ', icon: MERGED_SVG }, closed: { word: '閉じた', icon: PR_CLOSED_SVG } };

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
   * 着手した PR の列（#725）のアイコン。対応中は PR のアイコンで、open は --accent、ドラフトは --muted。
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
   * 着手した PR の列のカードの PR の行（#725）。issue のカードの PR の行と同じ形で「PR #617」を 1 つ。ドラフトなら右端に「ドラフト」のバッジ、閉じたものは「マージ」「閉じた」のバッジ。ブランチ名は出さない。
   */
  function pullRow(i) {
    // 閉じ方が分からない閉じた PR は、バーのアイコン（pullIcon）とそろえて閉じた形にする
    const state = i.pull_state ?? (isClosed(i) ? 'closed' : 'open');
    const s = PR_STATE[state] || PR_STATE.open;
    const tag = s.word ? html`<span class="hst st-${state}">${s.word}</span>` : i.draft === true ? html`<span class="hst st-draft">ドラフト</span>` : '';
    return ctx.refLink(refOf(i, i.issue, true), html`${s.icon}<span>${`PR #${i.issue}`}</span>${baseTag(i)}${tag}`, 'hpr');
  }

  /**
   * PR の枠の右の欄のスイッチ（#1022）。オンは、issue がオーナーの人格のマージ権（「イシュー」の許可リスト）に入っているとき。
   * 押すと、その許可リストに足す・外す（actions.js の homeMerge）。字は添えず、鍵はつまみの中に描く。
   * 閉じた issue と、オーナーを人格の一覧で引けない issue には出さない。
   * オーナーのマージ権が「すべて」なら、オンで押せない形にする（足すと、その issue だけの「イシュー」に狭まってしまう）。
   */
  function mergeSwitch(i) {
    const p = !isClosed(i) && i.owner && byId(i.owner.id);
    if (!p) return '';
    const m = mergeOf(state.merges, p);
    const all = m.mode === 'all';
    const on = all || (m.mode === 'issues' && m.issues.includes(i.issue));
    const sending = !!mergeRec(state.merges, p.id).sending;
    return html`<div class="hmc"><button type="button" class="${all ? 'sswitch hmsw all' : 'sswitch hmsw'}" role="switch" aria-checked="${on}" aria-label="${`#${i.issue} のマージ権（${fullName(p)}${all ? '・すべて' : ''}）`}" aria-disabled=${all || ctx.mergeLocked(p.id) ? 'true' : nothing} aria-busy=${sending ? 'true' : nothing} data-home-merge="${i.issue}" data-owner="${p.id}"><span class="sknob" aria-hidden="true">${KEY_SVG}</span></button></div>`;
  }

  /** issue の列の内容。カード（タイトル、受け持ち、PR の枠）と、結んだ記録（新しい順）。PR の枠は、左に PR の行を縦に並べ、右にマージ権のスイッチ。 */
  function issueBody(i) {
    const owner = who(i.owner && i.owner.id) ?? { emoji: '💻', name: (i.owner && i.owner.name) || '' };
    const pulls = arr(i.pulls);
    const prs = isPull(i) ? pullRow(i) : pulls.length
      ? pulls.map(pr => {
        const s = PR_STATE[pr.state] || PR_STATE.open;
        // その PR をイシューの詳細に出す（#683）。マージ先がデフォルトブランチ以外なら番号の後ろに「→ <ブランチ名>」のバッジ（#734）
        return ctx.refLink(refOf(i, pr.number, true), html`${s.icon}<span>${`PR #${pr.number}`}</span>${baseTag(pr)}${s.word ? html`<span class="hst st-${pr.state}">${s.word}</span>` : ''}`, 'hpr');
      })
      : html`<div class="hpr none">PR はまだ</div>`;
    const feed = issueFeed(i);
    return html`<div class="hcard">
        ${ctx.refLink(refOf(i, i.issue, isPull(i)), i.title || `#${i.issue}`, 'htitle tlp')}
        <div class="howner">${`オーナー ${label(owner)}`}</div>
        <div class="hprs"><div class="hprl">${prs}</div>${mergeSwitch(i)}</div>
      </div>
      ${feed.length ? html`<ul class="hfeed">${repeat(feed, x => x.key, x => feedItem(x, i))}</ul>` : html`<p class="none hnone">結んだ動きはまだありません。</p>`}`;
  }

  /**
   * 結んだ記録と、答えを待つ質問と、レビューの指摘の回を新しい順に。回は記録した時刻の位置に置く。
   * 指摘を記録できた記録（den の record_findings の呼び出しが成功したもの）は、回の見出しで代えるので出さない（タイムラインには残す）。
   * 失敗したもの（failed）と止められたもの（blocked）は、回ができていないので 1 行で出す。
   * 人格の操作と組になる見回りの記録（pair.js の ownPairs）は出さない（タイムラインと同じ）。
   */
  function issueFeed(i) {
    const recorded = e => RECORD_FINDINGS.test(e.tool || '') && !e.failed && e.kind !== 'blocked';
    const pairs = ownPairs(arr(i.events));
    const events = arr(i.events).filter(e => !recorded(e) && !pairs.has(e.seq)).map(e => ({ key: `e${e.seq}`, at: e.at, e }));
    const questions = arr(i.questions).map(q => ({ key: `q${q.id}`, at: q.asked_at, q }));
    const rounds = arr(i.findings).filter(r => r && Number.isSafeInteger(r.round) && Number.isFinite(r.at)).map(r => ({ key: `r${r.round}`, at: r.at, r }));
    return [...events, ...questions, ...rounds].sort((a, b) => b.at - a.at);
  }

  /** 投稿（アバター付き）にする記録。メッセージと GitHub の記録。ほかは 1 行。 */
  const isPost = e => e.kind === 'talk' || e.kind === 'github' || e.kind === 'pr';

  function feedItem(x, i) {
    if (x.r) return roundItems(x.r, i);
    if (x.q) {
      const w = who(x.q.persona) ?? { emoji: '💻', name: x.q.persona, online: false };
      return post(w, x.q.persona, html`<span class="tg">質問</span>`, x.at, ctx.linked(x.q.text, x.q.persona));
    }
    const e = x.e;
    // 連絡係から届いたメッセージは、タイムラインと同じく、受け手の「🦜 連絡係から」とさえずりの 1 行（#1103）
    if (isLiaison(e)) return html`<li class="hl"><span class="hle" aria-hidden="true">${ownerOf(e).emoji}</span><span class="hlt">${`${LIAISON_NAME}から`} ${digestOf(e)}</span><span class="htm">${rel(e.at)}</span></li>`;
    // リポジトリの記録は、列のリポジトリの記録
    const w = e.kind === 'talk' ? speakerOf(e) : ownerOf(e, i.repo);
    // リポジトリの記録の名前は、そのリポジトリのメインへのリンク
    const from = e.kind === 'talk' && e.direction === 'received' ? e.peer : isShared(e) ? w.main : e.persona;
    if (isPost(e)) {
      if (e.kind === 'talk') {
        const toId = e.direction === 'received' ? e.persona : e.peer;
        const to = e.direction === 'received' ? ownerOf(e) : peerOf(e);
        const act = actLabel(e.act);
        return post(w, from, html`<span class="ta">${`→ ${to.emoji}`}</span> ${ctx.personaLink(toId, to.name, 'to', to.name)}${act ? html`<span class="tg">${act}</span>` : ''}`, e.at, digestOf(e));
      }
      return post(w, from, html`<span class="tg">GitHub</span>`, e.at, linked(e.text, e, i.repo), ctx.extLink(e, refPersona(e, i.repo)));
    }
    return html`<li class="hl ${evClass(e).replace('ev', '').trim()}"><span class="hle" aria-hidden="true">${w.emoji}</span>${tagIcons(knownTags(e))}<span class="${e.kind === 'command' ? 'hlt mono' : 'hlt'}">${linked(e.text, e, i.repo)}</span>${ctx.extLink(e, refPersona(e, i.repo))}<span class="htm">${rel(e.at)}</span></li>`;
  }

  /**
   * レビューの 1 回。列の幅いっぱいの見出しの行（「レビュー · PR #622 の 1 回目 · 3 件」と時刻）と、指摘を 1 件ずつ（記号の順）。
   * 指摘の行は、イシューの詳細（findings.js）と同じ状態のマーク、指し方（#622-a）、要約、状態のバッジに、出どころを添える。
   * 状態が変わったら、読み直した回でマークとバッジが替わる（行は足さない）。
   */
  function roundItems(r, i) {
    const list = arr(r.findings);
    // 指摘のない回は件数の所を「指摘なし」にする（行は足さない）
    const head = `レビュー · ${Number.isSafeInteger(r.pr) ? `PR #${r.pr} の ` : ''}${r.round} 回目 · ${list.length ? `${list.length} 件` : '指摘なし'}`;
    // den が返さなかった古い回があれば、列の一番古い回の下に、イシューの詳細を開く 1 行を出す
    const oldest = i.findings_more === true && r.round === Math.min(...arr(i.findings).map(x => x.round));
    return html`<li class="hrh" data-round="${r.round}"><span class="hrht">${head}</span><span class="htm">${rel(r.at)}</span></li>${list.map(f => findingRow(f, i))}${oldest ? olderRounds(i) : ''}`;
  }

  /** 「古い回はイシューの詳細で」。押すと、受け持ちの人格のページへ移り、その issue をイシューの詳細に出す。受け持ちが一覧にいなければ字だけ。 */
  function olderRounds(i) {
    const owner = i.owner && byId(i.owner.id) ? i.owner.id : null;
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

  /** 投稿。w は話した人格（id は名前のリンクの先。den の外の相手なら字のまま）、ext は文の後ろの ↗。 */
  function post(w, id, meta, at, text, ext = '') {
    return html`<li class="hp"><span class="hav" aria-hidden="true">${w.emoji}${w.online ? html`<i></i>` : ''}</span><div class="hpb">
        <div class="hpm">${ctx.personaLink(id, w.name, 'hpn', w.name)}${meta}<span class="htm">${rel(at)}</span></div>
        <div class="hpx">${text}${ext ? html` ${ext}` : ''}</div>
      </div></li>`;
  }

  /* ---------- バー ---------- */
  /** ☰（ドロワーを出していないとき）。本文のヘッダーのバーの「☰」と同じ（view-shell.js の drawerButton）。 */
  const menuButton = () => ctx.drawerButton();

  /** ホームのバー。タイムラインでは「⌂ ホーム」「● オンライン n」と絞り込み、1 列で issue を見ているときは「⊙ 🦊 den #621」（絞り込みは出さない）。 */
  function homeBand(issue) {
    if (issue) return html`<div class="bhead hband" id="hband"><div class="bleft">${menuButton()}<h1 class="hname hissue">${issueHead(issue)}</h1></div></div>`;
    const online = state.personas.filter(p => p.state === 'online').length;
    return html`<div class="bhead hband" id="hband">
      <div class="bleft">${menuButton()}<h1 class="hname"><span class="hic" aria-hidden="true">${tagSvg('den')}</span>ホーム</h1><span class="hlive" title="${`オンラインの人格 ${online}`}"><i aria-hidden="true"></i>${`オンライン ${online}`}</span></div>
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

  function homeView() {
    const issues = issuesNow();
    if (state.cols > 1) {
      return html`<div class="hcols" id="hcols">
        <section class="hc htl" aria-label="タイムライン">${homeBand(null)}${freshPill()}<div class="hscroll" id="htl" data-hk="${TIMELINE}">${timelineBlock()}</div></section>
        ${repeat(issues, issueKey, i => html`<section class="hc hiss" aria-label="${issueLabel(i)}"><div class="hib">${issueHead(i)}</div><div class="hscroll" data-hk="${issueKey(i)}">${issueBody(i)}</div></section>`)}
        ${issuesFailed() ? html`<section class="hc hiss" id="hissFail" aria-label="対応中の issue"><div class="hib"><span class="hic" aria-hidden="true">${ISSUE_SVG}</span><span class="hrepo">対応中の issue</span></div><div class="hscroll"><p class="none" role="status">${failText()}</p></div></section>` : ''}
      </div>`;
    }
    const tab = tabNow();
    const issue = tab === TIMELINE ? null : issues.find(i => issueKey(i) === tab);
    if (issue) freshShown = false;
    return html`${homeBand(issue)}<section class="hsec" id="hpanel" role="tabpanel" aria-label="${issue ? issueLabel(issue) : 'タイムライン'}">
        ${issue ? '' : freshPill()}<div class="hscroll" id="${issue ? 'hissue' : 'htl'}" data-hk="${issue ? issueKey(issue) : TIMELINE}">${issue ? issueBody(issue) : timelineBlock()}</div>
      </section>`;
  }
  const issueLabel = i => `${repoName(i).name}${isPull(i) ? ' PR' : ''} #${i.issue}`;
  /** 対応中の issue を一度も読めていない（読めなかった）。列（1 列ではスイッチの代わり）に読めなかったことを出す。 */
  const issuesFailed = () => homeOf().issues === null && !!homeOf().issuesError;
  const failText = () => `対応中の issue を読み込めませんでした。${homeOf().issuesError.message || ''}`;

  /** 1 列のフッターのスイッチ。「⌂ タイムライン」「⊙ den #618」…。横にスクロールする。読めなかったときは、スイッチの代わりに読めなかったことを出す。 */
  function homeStatus() {
    if (state.cols > 1) return nothing;
    if (issuesFailed()) return html`<div class="sb"><div class="tablist hswitch hfail" id="hswitch" role="status">${ISSUE_SVG}<span>${failText()}</span></div></div>`;
    const tab = tabNow();
    const btn = (key, icon, text) => html`<button type="button" role="tab" data-home-tab="${key}" aria-selected="${key === tab}" aria-controls="hpanel">${icon}${text}</button>`;
    return html`<div class="sb"><div class="tablist hswitch" id="hswitch" role="tablist" aria-label="ホーム">
      ${btn(TIMELINE, tagSvg('den'), html`<span>タイムライン</span>`)}
      ${repeat(issuesNow(), issueKey, i => btn(issueKey(i), issueIcon(i), html`<span><small>${i.repo}</small>${` #${i.issue}`}</span>`))}
    </div></div>`;
  }

  /** 選んだスイッチが見える所まで、スイッチを横にスクロールする（選んだときと、初めて描いたとき）。 */
  function keepSwitch() {
    const bar = $('hswitch');
    const on = bar && bar.querySelector('[aria-selected="true"]');
    if (!on) return;
    // スイッチの要素が替わったとき（1 列に戻った、人格から戻った）と、issue の並びが変わったときも、選んだ列が見える所まで動かし直す
    const shape = { bar, tab: tabNow(), keys: issuesNow().map(issueKey).join(' ') };
    if (switchShown && switchShown.bar === shape.bar && switchShown.tab === shape.tab && switchShown.keys === shape.keys) return;
    switchShown = shape;
    const left = on.offsetLeft - 4, right = on.offsetLeft + on.offsetWidth + 4;
    if (left < bar.scrollLeft) bar.scrollLeft = left;
    else if (right > bar.scrollLeft + bar.clientWidth) bar.scrollLeft = right - bar.clientWidth;
  }

  /** ドロワーの一番上の「ホーム」の行。den の家のアイコンと、対応中の件数。 */
  function homeRow() {
    // 件数はホームのリビジョンの working（人格のページでは対応中の issue を読まない）。リビジョンを持たない den なら、読んだ issue の数
    const n = versions && Number.isSafeInteger(versions.working) ? versions.working : homeOf().issues ? homeOf().issues.filter(i => !isClosed(i)).length : null;
    // 人格の行（.row）と同じ形だが、人格の行として数えないよう別の名前にする
    // レポートとインボックスの画面を開いている間は、その行を選んだ形にする（view-report.js・view-inbox.js）
    const here = atHome() && !state.reportOpen && !state.inboxOpen;
    return html`<ul class="members dhome" id="dhome"><li class="${here ? 'cur' : ''}" aria-label="${`ホーム${n !== null ? `（対応中 ${n}）` : ''}`}"><div class="hrow" data-home aria-current="${here}">
      <a class="plink" href="/"><span class="hic" aria-hidden="true">${tagSvg('den')}</span><span class="id">ホーム</span></a>
      ${n !== null ? html`<span class="sub">${`対応中 ${n}`}</span>` : ''}
    </div></li></ul>`;
  }

  /** 押せる行か吹き出し（data-tl-open）の所を開く（panel.js の openZoomOf）。 */
  function openTl(go) {
    const { tlOpen: id, tlSeq: seq, tlAt: at } = go.dataset;
    ctx.openZoomOf(id, seq !== undefined ? { seq: Number(seq) } : { at: Number(at) });
  }
  /** 吹き出し（div の role="button"）にフォーカスして Enter・Space を押したら開く。中のリンクにフォーカスしているときはリンクに任せる。 */
  document.addEventListener('keydown', e => {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    if (e.repeat || e.altKey || e.ctrlKey || e.metaKey || e.isComposing) return;
    const go = e.target instanceof Element && e.target.matches('#view .bub[role="button"][data-tl-open]') ? e.target : null;
    if (!go) return;
    e.preventDefault();
    openTl(go);
  });

  /** ホームの押下（スイッチ、ドロワーの「ホーム」の行）。受けたら true。 */
  function homeClick(e) {
    const tab = e.target.closest('[data-home-tab]');
    if (tab) { set({ homeTab: tab.dataset.homeTab }); return true; }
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
    const row = e.target.closest('[data-home]');
    if (row) {
      // 名前のリンクを新しいタブで開く操作（修飾キー）はブラウザに任せる
      if (e.target.closest('a') && (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey)) return true;
      if (ctx.port) {
        e.preventDefault();
        ctx.switchTo(null);
      }
      return true;
    }
    return false;
  }

  return { onHomeVersions, homeBefore, homeCarry, syncHome, homeView, homeStatus, homeRow, homeClick, inboxStream };
}
