// コンソールの、ログの流れのスクロールと、一番下（最新）に戻る。panel/panel.js から分けた。
// 文脈（ctx）を受けて関数を返す。開いた後に決まるインターフェース（port）と、ほかのモジュールの関数は、使うときに ctx から読む。
// ここの値を変えるのは、ここの関数だけ（バッジの数の起点を捨てる、タブを替えた）。
import { html } from 'lit-html';
import { arr, closedList, newestSeq, oldestSeq } from './apply.js';
import { $, HAS_SCROLLEND, REDUCED, colsShown, cssZoom, logShown, scopedTo, set, state, talkShown } from './common.js';
import { DOWN_SVG } from './icons.js';
import { kindOf } from './questions.js';

export function createFlow(ctx) {

  /* ---------- ログの流れのスクロール ----------
     「ログ」のタブでは、ヘッダーのバーの下で流れ（#flow）だけをスクロールさせる。新しいものは下。
     「イシュー」のタブも、ヘッダーのバーの下で issue と PR の一覧（#wpane）だけをスクロールさせる。
     列を並べる幅の広い画面では、流れはログの列で、issue と PR の一覧はイシューの列（#wcol）でスクロールさせる（syncCol）。
     stuck は流れの一番下に付いているか。開いたとき（流れの要素が新しくなったとき）は一番下に付け、描き直しても一番下を見せ続ける。
     人が上へ戻したら（scroll で一番下を離れたら）外れ、描き直しの前後で、見えている一番上の項目を画面の同じ高さに保つ
     （古い分を上に足したとき）。 */
  let stuck = true;
  let flowSeen = null; // 前に描いた流れの要素
  const flowEl = () => $('flow');
  /**
   * ヘッダーのバーの下でスクロールさせる領域。「ログ」のタブでは流れ（#flow）、「イシュー」のタブでは issue と PR の一覧（#wpane）。
   * 列を並べる幅の広い画面では流れ。issue と PR の一覧はイシューの列（#wcol）に置く（syncCol）。
   */
  const paneEl = () => $('flow') || $('wpane');
  /** issue と PR の一覧の要素。「イシュー」のタブ（#wpane）か、イシューの列（#wcol）。 */
  const workEl = () => $('wpane') || $('wcol');
  const distBottom = el => el.scrollHeight - el.scrollTop - el.clientHeight;
  const atBottomNow = () => { const el = flowEl(); return !el || distBottom(el) < 2; };

  /**
   * 流れの項目を key（data-k）で探す。記録の key（e<seq>）で見つからなければ、その seq をまとめた行（data-seqs）を探す
   * （まとめた行の key は一番古い記録のもので、上に読み足した記録がまとまると変わる）。
   */
  function streamRow(el, k) {
    const li = el.querySelector(`.stream > li[data-k="${k}"]`);
    if (li || !/^e\d+$/.test(k)) return li;
    return el.querySelector(`.stream > li[data-seqs~="${k.slice(1)}"]`);
  }

  /**
   * 描き直しの前に、見えている一番上の項目（会話か記録。段は前後の項目で付け外しされるので使わない）と、流れの中のその位置を覚える。
   * 項目がなくなったときのために、一番下からの距離も覚える。一番下に付いているときは覚えない。
   */
  function flowBefore() {
    const el = flowEl();
    if (!el || el !== flowSeen || stuck) return null;
    const items = el.querySelectorAll('.stream > li.ev, .stream > li.msg, .stream > li.q');
    const top = el.scrollTop;
    // offsetTop は流れの中の位置（.flow は position: relative）。二分探索で、下端が見える範囲にかかる最初の項目を探す
    let lo = 0, hi = items.length - 1, hit = null;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      const li = items[mid];
      if (li.offsetTop + li.offsetHeight > top) { hit = li; hi = mid - 1; } else lo = mid + 1;
    }
    return { k: hit ? hit.dataset.k : null, off: hit ? hit.offsetTop : 0, top, dist: distBottom(el) };
  }

  /**
   * 描き直しの後に、一番下に付けるか、覚えた項目を画面の同じ高さに戻す。流れの要素が新しくなったら（開いた、タブを替えた）一番下に付ける。
   * 上に足した分はまずブラウザのスクロールアンカーに任せ、合わせきれなかった分だけを書く。
   * 流れが動いている間（慣性スクロールの途中も）は scrollTop を書かず（書くと慣性が止まる）、その分（pendingShift）は止まってから書く。
   */
  let pendingShift = 0;
  function flowAfter(anchor) {
    const el = flowEl();
    if (el !== flowSeen) {
      flowSeen = el;
      stuck = true;
      scrolling = olderHeld = false;
      pendingShift = 0;
      // 列の数が変わって作り直した流れと、詳細のタブから戻って作り直した流れは、覚えた項目を流れの箱の同じ高さに戻す（一番下にいたときは一番下）。
      // 流れがなくなった（ほかのタブに替えた）ときは、次に作るまで覚えておく
      const carry = flowCarried;
      if (el) flowCarried = null;
      // 質問のカードへ移るのを待っていれば、覚えた位置に戻すより先に移る（詳細のタブから戻ったときも）
      if (el && qJump && questionJump(el)) return;
      const li = el && carry && streamRow(el, carry.k);
      if (li) {
        stuck = false;
        setTop(el, li.offsetTop - carry.off);
        return;
      }
    }
    if (!el) return;
    if (qJump && questionJump(el)) return;
    if (stuck) {
      if (distBottom(el) >= 1) setTop(el, el.scrollHeight);
      return;
    }
    if (!anchor) return;
    const li = anchor.k && streamRow(el, anchor.k);
    // 覚えた項目の上で増えた高さから、ブラウザがもう合わせた分（描く前後の scrollTop の差）を引いた残り
    const shift = li ? (li.offsetTop - anchor.off) - (el.scrollTop - anchor.top) : 0;
    if (scrolling) {
      pendingShift += shift;
      return;
    }
    // 覚えた項目がなくなっていたら（記録を置き換えた）、一番下からの距離を保つ
    const to = li ? el.scrollTop + shift : el.scrollHeight - el.clientHeight - anchor.dist;
    // 位置が変わらないときは書かない（書くと滑らかなスクロールが止まる）
    if (Math.abs(to - el.scrollTop) >= 1) setTop(el, to);
  }

  /*
   * 返事待ちの人格の行を押して開いた（#821）。答えを待つ質問のうち一番新しい（聞いた時刻が一番遅い）カードの上端を、ヘッダーのバー（#bhead）の
   * QUESTION_GAP 下に置く（カードが画面より高くても上端で止める。下の記録は「新しい記録」のバッジのルールのまま）。
   * den から記録が届くまでと、カードがまだ流れにない（質問を読んでいる途中）間は、届くまで待つ（qJump）。待つのは、置けたとき、今のリビジョンの質問を読み終えても
   * カードがないとき、記録を読めなかったとき、押してから QUESTION_WAIT たったとき、人がログの中でスクロールの操作をしたとき、一番下へ移ったとき、人格を差し替えたときまで。
   */
  const QUESTION_GAP = 16;
  const QUESTION_WAIT = 10e3;
  let qJump = false, qTimer = null;
  /** 待つのをやめる。 */
  function dropJump() {
    qJump = false;
    if (qTimer) clearTimeout(qTimer);
    qTimer = null;
  }
  /** 一番新しい答えを待つ質問のカードへ移る。次の描き直しでカードがあれば移り、なければ届くまで待つ（人格を差し替えた後に呼ぶ）。 */
  function toQuestion() {
    dropJump();
    qJump = true;
    qTimer = setTimeout(dropJump, QUESTION_WAIT);
    set({});
  }
  /** 待っている間か（流れの位置を合わせ直すために、描き直しのたびに flowAfter を呼ぶ）。 */
  const questionPending = () => qJump;
  /** カードへ移れたら true。カードがなく、待つのもやめたら qJump を下ろす。 */
  function questionJump(el) {
    // den から記録が届くまでは待つ（届いた記録で流れが伸びると、一番下に付いたままになる）。読めなかったら待つのをやめる
    if (!ctx.streamRange().eventsLive) {
      if (state.detailError) dropJump();
      return false;
    }
    let newest = null;
    for (const it of ctx.streamItems()) {
      // 連絡は返事を待たない（返事待ちにしない）ので、移る先にしない
      if (it.kind === 'q' && it.q.state === 'waiting' && kindOf(it.q) !== 'notice' && (!newest || it.q.asked_at >= newest.asked_at)) newest = it.q;
    }
    const li = newest && el.querySelector(`.stream > li.q[data-qid="${CSS.escape(newest.id)}"]`);
    if (!li) {
      if (ctx.questionsLoaded()) dropJump();
      return false;
    }
    dropJump();
    const bar = $('bhead');
    // ヘッダーのバーと流れの間に通知のバーなどがあれば、流れの上端から測る
    const top = Math.max(bar ? bar.getBoundingClientRect().bottom : -Infinity, el.getBoundingClientRect().top);
    const to = el.scrollTop + (li.getBoundingClientRect().top - top) / cssZoom() - QUESTION_GAP;
    setTop(el, Math.max(0, to));
    stuck = distBottom(el) < 2;
    return true;
  }

  /**
   * 列の数が変わって流れを作り直す前に、見えている一番上の項目と、流れの箱の中のその高さを覚える（flowAfter が戻す）。
   * 一番下に付いていれば覚えない（作り直した流れは一番下に付く）。
   */
  let flowCarried = null;
  function flowCarry() {
    // ログが画面にない（詳細やイシューのタブ）ときは、前に覚えた位置を残す
    if (!flowEl()) return;
    const a = flowBefore();
    // 離れたときの矢印（away）と一番下か（atBottom）も覚える（詳細のタブから戻ったときに使う）
    flowCarried = a && a.k ? { k: a.k, off: a.off - a.top, away: state.away, atBottom: state.atBottom } : null;
  }
  /** 覚えた位置を捨てる（次に作る流れは一番下に付ける）。 */
  const flowUncarry = () => { flowCarried = null; };
  /** 覚えた位置で離れたときの { away, atBottom }。覚えていなければ（一番下にいた）null。 */
  const flowCarriedState = () => (flowCarried ? { away: flowCarried.away, atBottom: flowCarried.atBottom } : null);

  /*
   * コンソールが流れの位置を動かしたか（selfScroll）。scrollTop を書いたときと、描き直しや余白の変更でブラウザが位置を合わせたときに立て、
   * 次の scroll で下ろす。フラグのない scroll は人のスクロールとみなす。
   * 一番下へ滑らかに移る間（toBottom）は、止まるか一番下に着くまでフラグを立て続ける（selfSmooth）。
   * フラグは動かした要素を持つ。タブを替えて要素が新しくなったら、前の要素のフラグは替えた先の scroll に当たらない。
   */
  // フラグは要素ごとに持つ（幅の広い画面では、流れとイシューの列を同じ描き直しで動かすことがある）。作り直されて外れた要素のフラグは残さない（WeakSet）
  const selfScroll = new WeakSet();
  let selfSmooth = null;
  /** from（前の scrollTop）から位置が変わっていればフラグを立てる。変わらなければ scroll は来ないので立てない。 */
  function selfMoved(el, from) {
    if (el && el.scrollTop !== from) selfScroll.add(el);
  }
  function setTop(el, to) {
    const from = el.scrollTop;
    el.scrollTop = to;
    selfMoved(el, from);
  }

  /**
   * スクロールさせる領域（流れか一覧）の箱の大きさ。画面の大きさが変わったとき（window の resize の有無によらず。折りたたみ端末を開いた・閉じた、向きを変えた、
   * 通知のバーが出た）に、流れは、一番下に付いていれば一番下に付け直す。一覧はスクロールの位置をそのまま保つ。
   */
  let paneSeen = null;
  const boxObserver = typeof ResizeObserver === 'function' ? new ResizeObserver(() => {
    const el = flowEl();
    if (el && stuck && distBottom(el) >= 1) setTop(el, el.scrollHeight);
  }) : null;
  /**
   * スクロールさせる領域（流れか一覧）の要素が新しくなったら（タブを替えた、人格を差し替えた）、大きさの見張りと動きのフラグを始め直す。
   * 新しい一覧は初めの位置（startTop）から見せる。issue と PR がまだ届いていなくても、人がスクロールするまでは、初めの位置が決まり直すたびに合わせ直す（toStart）。
   */
  function syncPane() {
    const el = paneEl();
    if (el === paneSeen) return;
    if (boxObserver) {
      boxObserver.disconnect();
      if (el) boxObserver.observe(el);
    }
    paneSeen = el;
    // 流れは flowAfter が始め直す
    if (el && el !== flowEl()) {
      scrolling = false;
      pendingShift = 0;
    }
    // 一覧の読み足しと初めの位置のフラグは、一覧のもの。イシューの列（#wcol）があるときは syncCol が受け持ち、流れの作り直しでは触れない
    if (!colSeen) {
      closedArmed = false;
      paneTopWas = null;
      startPending = null;
      heldSeen = state.closedHeld;
    }
    measureRest(el);
    if (el && el !== flowEl()) {
      // イシューの詳細から戻って作り直した一覧は、覚えた行を一覧の箱の同じ高さに戻す（見つからなければ初めの位置）
      const carry = workCarried;
      workCarried = null;
      const li = carry && el.querySelector(`:scope > .worksec > .work > li[data-k="${carry.k}"]`);
      if (li) {
        setTop(el, li.offsetTop - carry.off);
        return;
      }
      startPending = el;
      toStart(el);
    }
  }

  /**
   * 1 列でイシューの一覧からイシューの詳細に替える前に、一覧の見えている一番上の行と、一覧の箱の中のその高さを覚える（戻ったら syncPane が戻す）。
   * 一覧が画面になければ、前に覚えた位置を残す。
   */
  let workCarried = null;
  function workCarry() {
    const el = $('wpane');
    if (!el) return;
    const top = el.scrollTop;
    const hit = [...el.querySelectorAll(':scope > .worksec > .work > li[data-k]')].find(li => li.offsetTop + li.offsetHeight > top);
    workCarried = hit ? { k: hit.dataset.k, off: hit.offsetTop - top } : null;
  }
  /** 覚えた一覧の位置を捨てる（次に作る一覧は初めの位置から見せる）。 */
  const workUncarry = () => { workCarried = null; };

  /** 新しく見せた一覧を、初めの位置（startTop）に置く。人がスクロールするまで（startPending）、描き直しのたびに合わせ直す。 */
  let startPending = null;
  function toStart(el) {
    const to = startTop(el);
    if (Math.abs(el.scrollTop - to) >= 1) setTop(el, to);
  }

  /** 前に合わせたときから、スクロールさせる内容の要素が新しくなったか。 */
  const paneMoved = () => flowEl() !== flowSeen || paneEl() !== paneSeen;

  /**
   * 前に描いたときから、流れの内容か形が変わりうる state が変わったか。state の配列は、変わるときに新しい配列に置き換わる。
   * 記録・会話・絞り込み・タブ・読み込みの状態（「読み込み中」などの文）を見る。
   */
  let flowState = null;
  const FLOW_KEYS = ['events', 'feedTags', 'tab', 'cols', 'phase', 'detail', 'detailError', 'eventsRange', 'trouble', 'questions'];
  const flowDirty = () => !flowState || FLOW_KEYS.some(k => flowState[k] !== state[k]);
  const flowMark = () => { flowState = Object.fromEntries(FLOW_KEYS.map(k => [k, state[k]])); };
  /** 前に描いたときから、issue と PR の一覧の内容か形が変わりうる state（一覧、マージ権、PR の指摘のバッジ、タブ）が変わったか。 */
  let workState = null;
  const WORK_KEYS = ['work', 'workError', 'closedHeld', 'merges', 'findings', 'tab', 'cols', 'side', 'issuePick', 'phase', 'trouble'];
  const workDirty = () => !workState || WORK_KEYS.some(k => workState[k] !== state[k]);
  const workMark = () => { workState = Object.fromEntries(WORK_KEYS.map(k => [k, state[k]])); };

  /*
   * 一覧の一番上。閉じた PR の先（古い側）にまだあれば、一覧の先頭に「前を読み込んでいます」のマーク（.wolder）を置き、
   * 閉じた PR の一番古い行の上端が一覧の上端（見出しの線の下）に来る位置を一番上とする（restTop）。マークはその上に隠れ、上へスクロールすると見える。マークがなければ 0。
   * タブを替えて見せる位置は、下の初めの位置（読み足した閉じた PR がなければ一番上と同じ）。
   * 測るのは一覧を描き直したときと一覧の要素が新しくなったときだけ（measureRest）で、スクロールのたびには測らない。
   *
   * 一覧の初めの位置（startTop）。直近の閉じた PR（list_work の closed_pulls）の一番古い行の上端が、一番上と同じ高さに来る位置。
   * 読み足した閉じた PR があれば、その分だけ下（読み足した分とマークは上へスクロールすれば見える）。なければ一番上と同じ。
   * 出し直すのは、一覧の要素、読み足した分、直近の閉じた PR、一番上の位置のどれかが変わったときだけ（startKey）。
   * タブを替えたときと、表示する人格を差し替えたときに、新しい一覧をここから見せる（人がスクロールするまで、決まり直したら合わせ直す。startPending）。
   * 初めの位置は一覧の要素の --start にも書き、CSS が一覧の内容の min-height に足す（一覧が短くても初めの位置までスクロールできる）。
   */
  let restNow = 0, startNow = 0, restPane = null, startKey = null;
  const restTop = el => (el && el === restPane ? restNow : 0);
  const startTop = el => (el && el === restPane ? startNow : 0);
  function measureRest(el) {
    if (!el || el === flowEl()) return;
    const sec = el.querySelector(':scope > .worksec');
    const mark = sec && sec.querySelector(':scope > .wolder');
    const first = mark && sec.querySelector(':scope > .work > li');
    restNow = first ? rowAt(sec, first) : 0;
    const key = [el, state.closedHeld, state.work && state.work.closed_pulls, restNow];
    if (!startKey || key.some((v, i) => v !== startKey[i])) {
      startKey = key;
      startNow = sec ? startOf(sec) : restNow;
    }
    restPane = el;
    const v = `${startNow}px`;
    if (el.style.getPropertyValue('--start') !== v) el.style.setProperty('--start', v);
  }
  /** 行 li の上端が一覧の上端に来るスクロールの位置。 */
  const rowAt = (sec, li) => Math.max(0, Math.round((li.getBoundingClientRect().top - sec.getBoundingClientRect().top) / cssZoom()));
  /**
   * 初めの位置を今の一覧から出す。直近の閉じた PR の一番古い行が、一覧の上端に来る位置（読み足した閉じた PR がなければ一番上）。
   */
  function startOf(sec) {
    if (!state.closedHeld || !state.work) return restNow;
    const { items } = closedList(state);
    const recent = new Set(arr(state.work.closed_pulls).map(pr => pr && pr.number));
    const oldest = items[items.length - 1];
    const first = items.findLast(pr => recent.has(pr.number));
    if (!oldest || !first || first === oldest) return restNow;
    const row = n => sec.querySelector(`:scope > .work > li[data-k="c${n}"]`);
    const at = row(first.number);
    if (!at) return restNow;
    return Math.max(restNow, rowAt(sec, at));
  }

  /**
   * 描き直しの前に、一覧の位置を覚える。一番上にいれば { rest: true }。ほかは、見えている一番上の行（.work > li の data-k）と、一覧の中のその位置。
   * 読み足した閉じた PR が届いたときは、一番上にいても見えている一番上の行で覚える（一番上へ戻すと、読み足した分だけ見た目がずれ、また端に近いとみなして読み続ける）。
   * 一覧の要素が前に合わせたものでなければ（タブを替えた）覚えない（新しい要素は syncPane が初めの位置に置く）。
   * heldSeen は前に見た読み足しの分。一覧の要素が新しくなったときにも合わせる（ほかのタブにいる間に届いた読み足しを、戻った後に届いたものとみなさない）。
   */
  let heldSeen = null;
  function workBefore(el) {
    const loaded = state.closedHeld !== heldSeen;
    heldSeen = state.closedHeld;
    if (!el || (el !== paneSeen && el !== colSeen)) return null;
    const top = el.scrollTop;
    if (!loaded && Math.abs(top - restTop(el)) < 1) return { rest: true };
    const hit = [...el.querySelectorAll(':scope > .worksec > .work > li[data-k]')].find(li => li.offsetTop + li.offsetHeight > top);
    // 一覧の箱の上端（画面の座標）。上のバー（マージ権の注意、通知のバー）の出入りで箱が動いた分も合わせる
    return hit ? { k: hit.dataset.k, off: hit.offsetTop, top, box: el.getBoundingClientRect().top } : null;
  }

  /**
   * 描き直しの後に、一番上にいたなら新しい一番上へ、ほかは覚えた行を画面の同じ高さに戻す。
   * 一覧の上のバー（マージ権の注意、通知のバー）が出入りして一覧の箱が上下に動いたときも、その分だけ動かし、行を画面の同じ高さに保つ。
   * ブラウザのスクロールアンカーが合わせた分（描く前後の scrollTop の差）を引いた残りだけを書く。動いている間は止まってから書く。
   */
  function workAfter(el, anchor) {
    if (el === startPending) return toStart(el);
    if (!anchor || (el !== paneSeen && el !== colSeen)) return;
    const col = el === colSeen;
    const moving = col ? colScrolling : scrolling;
    if (anchor.rest) {
      const to = restTop(el);
      if (Math.abs(el.scrollTop - to) >= 1 && !moving) setTop(el, to);
      return;
    }
    const li = el.querySelector(`:scope > .worksec > .work > li[data-k="${anchor.k}"]`);
    if (!li) return;
    // 箱が下へ動いた分（画面の座標をコンソールの px に直す）だけ、内容を上へ送る
    const moved = (el.getBoundingClientRect().top - anchor.box) / cssZoom();
    const shift = (li.offsetTop - anchor.off) - (el.scrollTop - anchor.top) + moved;
    if (Math.abs(shift) < 1) return;
    if (!moving) setTop(el, el.scrollTop + shift);
    else if (col) colShift += shift;
    else pendingShift += shift;
  }

  /*
   * イシューの列（幅の広い画面の #wcol）。
   * 要素が新しくなったら（列を並べ始めた、人格を差し替えた）一番上（restTop）から見せ、閉じた PR の読み足しのフラグを始め直す。
   * 動いている間のフラグ（colScrolling）と、止まってから書く分（colShift）は、流れのもの（scrolling、pendingShift）とは別に持つ。
   */
  let colSeen = null, colScrolling = false, colShift = 0, colIdle = null;
  function syncCol() {
    const el = $('wcol');
    if (el === colSeen) return;
    colSeen = el;
    colScrolling = false;
    colShift = 0;
    clearTimeout(colIdle);
    if (!el) return;
    closedArmed = false;
    paneTopWas = null;
    heldSeen = state.closedHeld;
    measureRest(el);
    // 初めの位置から見せ、人がスクロールするまで合わせ直す（toStart）
    startPending = el;
    toStart(el);
  }
  function colStopped() {
    clearTimeout(colIdle);
    colIdle = null;
    if (!colScrolling) return;
    colScrolling = false;
    const el = colSeen;
    if (el && Math.abs(colShift) >= 1) setTop(el, el.scrollTop + colShift);
    colShift = 0;
  }
  /** イシューの列の scroll。人が上へスクロールしたら閉じた PR を読み足し始め、上の端に近づいたら読み足す。 */
  function onColScroll(el) {
    colScrolling = true;
    clearTimeout(colIdle);
    colIdle = setTimeout(colStopped, SCROLL_IDLE);
    const byHand = !selfScroll.has(el);
    selfScroll.delete(el);
    if (byHand && el === startPending) startPending = null;
    if (byHand && paneTopWas !== null && el.scrollTop < paneTopWas) closedArmed = true;
    paneTopWas = el.scrollTop;
    closedIfNear();
  }

  /*
   * 閉じた PR の読み足し。人が一覧を上へスクロールしたら（closedArmed）、上の端から CLOSED_NEAR 以内に入るたびに 10 件ずつ読み足す（load.js の loadClosed）。
   * タブを替えて見せた初めの位置では読まない。タブを替えたら、人がまた上へスクロールするまで読まない。
   */
  const CLOSED_NEAR = 300;
  let closedArmed = false, paneTopWas = null;
  function closedIfNear() {
    const pane = workEl();
    if (!pane || !closedArmed || !restTop(pane)) return;
    // 動いている間に読み足した分は、止まってから位置を合わせる（pendingShift、イシューの列では colShift）。合わせた後の位置で比べる
    if (pane.scrollTop + (pane === colSeen ? colShift : pendingShift) < CLOSED_NEAR) ctx.loadClosed();
  }
  /** 閉じた PR の並びが変わったら（読み足しが届いた）、まだ上の端の近くにいれば続きを読む。 */
  let closedKey = null;
  function closedIfChanged() {
    const key = `${state.tab}\t${state.cols}\t${state.side}\t${closedList(state).items.length}\t${ctx.workOlder()}`;
    if (key === closedKey) return;
    closedKey = key;
    closedIfNear();
  }

  /** 流れの一番上の近くまで戻しているか。流れが短くてスクロールしないときも一番上とみなす。 */
  const nearTop = () => { const el = flowEl(); return !!el && el.scrollTop < 300; };
  /** 「ログ」のタブで流れの一番上の近くにいれば、続きを読む。 */
  function olderIfAtTop() {
    // 高さを読む nearTop は最後に見る
    if (scopedTo && logShown() && !olderHeld && ctx.canLoadOlder() && nearTop()) ctx.loadOlder();
  }
  /*
   * 上へ戻している間に手元の記録を届いた分で置き換えたら（手元の一番古い seq が進んだ）、流れが縮んで一番上の近くに入っても、
   * 人がスクロールするか一番下に戻るまで続きを読まない（olderHeld）。人が上へ戻したところで読み足す。
   */
  let olderHeld = false, oldestSeen = null;
  /** 描き直しで流れの長さが変わりうるとき（記録、会話、タブ、タグ）だけ、位置を見る。高さを読むので、描き直すたびには見ない。 */
  let topKey = null;
  function olderIfChanged() {
    const oldest = oldestSeq(state.events);
    if (logShown() && oldest != null && oldestSeen != null && oldest > oldestSeen && !stuck) olderHeld = true;
    oldestSeen = oldest;
    const key = `${state.tab}\t${state.cols}\t${state.feedTags.join()}\t${oldest}\t${state.events.length}\t${state.eventsRange ? state.eventsRange.oldest : ''}`;
    if (key === topKey) return;
    topKey = key;
    // 内容が変わったときとタブを替えたときは、scroll が来ないことがある
    syncScroll();
    olderIfAtTop();
  }

  /* ---------- 一番下（最新）に戻る ----------
     流れの一番下にいるか（atBottom）と、画面 1 つ分より上まで戻したか（away）を見る。away は一番下に戻るまで残す。
     タブを替えたら、away は人がスクロールの操作（指を動かす、ホイール、キー、スクロールバー）をするまで立てない（awayHeld）。
     seenSeq はバッジの数の起点。開いて初めて den から今の結果が届いたときに決め、一番下にいる間は手元の一番新しい seq に進める。
     記録がまだないときの起点は 0。それより新しい記録（会話の吹き出しも記録）の数をバッジに出す。 */
  let seenSeq = null;
  let awayHeld = false;

  /**
   * バッジの数の起点を進める。進めるところはここだけ。
   * how が 'start' なら、起点がまだなければ決める。'tab' なら（タブを替えた）位置によらず進める。ほかは一番下にいるときだけ進める。起点がまだなければ進めない。
   */
  function markSeen(how) {
    const go = how === 'tab' || atBottomNow();
    if (seenSeq === null ? how === 'start' : go) seenSeq = newestSeq(state.events) ?? 0;
    if (go) markSeenQuestions();
  }
  /*
   * 答えを待つ質問のカードの起点。見たカードの鍵（id と聞いた時刻。聞き直したら新しいカードとして数える）の集まり。一番下にいるとき・タブを替えたときに、流れにあるカードで置き換える。
   * まだなければ（開いた後、人格を差し替えた後）、初めて数えるときのカードを見たものとする。
   */
  let seenQ = null;
  const waitingKeys = () => ctx.streamItems().filter(it => it.kind === 'q' && it.q.state === 'waiting').map(it => `${it.q.id}@${it.q.asked_at}`);
  const markSeenQuestions = () => { seenQ = new Set(waitingKeys()); };
  /** 手元の記録を捨てた。記録の起点も捨て、den から今の結果が届いたら決め直す。 */
  const forgetSeenEvents = () => { seenSeq = null; };

  /**
   * タブを替えた。バッジの起点を進め（seen が false なら進めない。詳細のタブから覚えた位置のログに戻ったとき）、
   * 替えた先で人がスクロールの操作をするまで、矢印を変えない。
   */
  function tabChanged({ seen = true } = {}) {
    if (seen) markSeen('tab');
    awayHeld = true;
  }

  /** 今のスクロール位置で atBottom と away を決め直す。「ログ」の流れを出しているときだけ決める。 */
  function syncScroll() {
    if ($('wpane')) return;
    const el = flowEl();
    const atBottom = !el || distBottom(el) < 2;
    const away = !atBottom && (state.away || (!awayHeld && distBottom(el) > el.clientHeight));
    if (atBottom) {
      markSeen();
      selfSmooth = null;
    }
    if (atBottom === state.atBottom && away === state.away) return;
    set({ atBottom, away });
  }

  /*
   * 流れのスクロールが止まったか。scrollend のあるブラウザではそれを待つ。ないブラウザでは scroll が SCROLL_IDLE だけ途切れたら止まったとみなす。
   * 内容が縮んで位置が詰まったときやアンカーで合わせたときの scroll には scrollend が来ないので、scrollend のあるブラウザでも 1 秒途切れたら止まったとみなす。
   * 指が画面に触れている間は止まったとみなさない（指で押さえて止めているだけ）。指を離した後に止まったとみなす。
   * 止まったら、上に足した分のうちブラウザが合わせきれなかった分（pendingShift）を書く。
   * 流れの要素が替わったら（タブを替えたなど）、止まったものとして始め直す（flowAfter）。
   */
  const SCROLL_IDLE = HAS_SCROLLEND ? 1000 : 150;
  let scrolling = false, scrollIdle = null, touching = false, endPending = false;
  function scrollStopped() {
    if (scrollIdle) { clearTimeout(scrollIdle); scrollIdle = null; }
    if (!scrolling) return;
    if (touching) { endPending = true; return; }
    scrolling = false;
    endPending = false;
    // 一番下へ移っている間に流れが伸びて、止まったところが一番下でなければ、もう一度一番下へ移る
    const flow = flowEl();
    if (flow && selfSmooth === flow && distBottom(flow) >= 2 && flow.scrollHeight > smoothTo) {
      pendingShift = 0;
      toBottom();
      return;
    }
    selfSmooth = null;
    const el = paneEl();
    if (el && Math.abs(pendingShift) >= 1) setTop(el, el.scrollTop + pendingShift);
    pendingShift = 0;
    syncScroll();
  }
  function onScroll(e) {
    keyScrolled(e.target);
    if (e.target && e.target.id === 'zoomScroll') { ctx.zoomEdges(); ctx.zoomScrolled(false); return; }
    if (e.target && e.target === colSeen) { onColScroll(colSeen); return; }
    const el = paneEl();
    if (!el || e.target !== el) return;
    const flow = el === flowEl();
    if (flow) stuck = distBottom(el) < 2;
    scrolling = true;
    // 指を置いたまま止めた後に、また動き出した。指を離しても、止まるのを待ち直す
    endPending = false;
    if (scrollIdle) clearTimeout(scrollIdle);
    scrollIdle = setTimeout(scrollStopped, SCROLL_IDLE);
    // コンソールが動かしたフラグのない scroll は、人のスクロール
    const byHand = !selfScroll.has(el) && selfSmooth !== el;
    selfScroll.delete(el);
    if (flow && (byHand || stuck)) olderHeld = false;
    // 人が一覧を上へスクロールしたら、閉じた PR を読み足し始める
    if (!flow) {
      // 人がスクロールしたら、初めの位置へ合わせ直すのをやめる
      if (byHand) startPending = null;
      if (byHand && paneTopWas !== null && el.scrollTop < paneTopWas) closedArmed = true;
      paneTopWas = el.scrollTop;
    }
    syncScroll();
    if (flow) olderIfAtTop();
    else closedIfNear();
  }
  function onScrollEnd(e) {
    if (e.target && e.target.id === 'zoomScroll') { ctx.zoomScrolled(true); return; }
    if (e.target && e.target === colSeen) { colStopped(); return; }
    const el = paneEl();
    if (el && e.target === el) scrollStopped();
  }
  function onTouchStart() { touching = true; }
  /** 指を離した。止まるのを待っていたら（指を離す前に止まった）止まったとみなす。まだ動いていれば、途切れるのを待ち直す。 */
  function onTouchEnd(e) {
    touching = e.touches.length > 0;
    if (touching || !scrolling) return;
    if (endPending) return scrollStopped();
    if (scrollIdle) clearTimeout(scrollIdle);
    scrollIdle = setTimeout(scrollStopped, SCROLL_IDLE);
  }
  /**
   * 人がスクロールの操作を始めた（e は操作のイベント）。タブを替えた後の矢印の判定を始め、新しく見せた一覧を初めの位置へ合わせ直すのをやめる。
   * 詳細のペインで画面を埋めている間なら、埋め終えて、見えている項目で位置を保つ。
   * 3 列では、詳細の列の上の操作は詳細の列だけに効かせ、ほかの列の上の操作は詳細の列に効かせない。
   */
  let zoomTouched = null; // 作ったあとに変わらないので、初めて呼ぶときに文脈から読んで持つ（wheel と touchmove のたびに読まない）
  /**
   * 列を並べているときは、操作した列のものだけを下ろす。ログの列は矢印の判定（awayHeld）、イシューの列は初めの位置への合わせ直し（startPending）、
   * 詳細（列かシート）は画面を埋める読み足し（zoomTouched）。ドロワーの操作は、どれも下ろさない。
   */
  function releaseFor(el, e) {
    if (!el || !el.closest) return;
    if (el.closest('#zoomScroll')) zoomTouched(e);
    else if (el.closest('#wcol')) startPending = null;
    else if (el.closest('#flow')) awayHeld = false;
  }
  /** 質問のカードへ移るのを待っている間に、ログ（#flow）の中で人がスクロールの操作をしたら、待つのをやめる（ドロワーやシートの中の操作ではやめない）。 */
  function jumpReleased(el) {
    if (qJump && el && el.closest && el.closest('#flow')) dropJump();
  }
  // キーのスクロールは、押した後に scroll が来た要素で振り分ける（onScroll）
  const KEY_MS = 1000;
  let keyAt = 0;
  const releaseAway = e => {
    zoomTouched ??= ctx.zoomTouched;
    if (e && e.type === 'keydown') keyAt = Date.now();
    else jumpReleased(e && e.target);
    if (!colsShown()) {
      awayHeld = false;
      startPending = null;
      zoomTouched(e);
      return;
    }
    if (!e || e.type !== 'keydown') releaseFor(e && e.target, e);
  };
  /** キーを押した直後の scroll なら、その要素の列のものを下ろす。 */
  function keyScrolled(el) {
    if (!keyAt || Date.now() - keyAt > KEY_MS) return;
    jumpReleased(el);
    if (!colsShown()) return;
    zoomTouched ??= ctx.zoomTouched;
    releaseFor(el);
  }
  /**
   * 画面の大きさが変わったら、詳細のフィールドを測り直し、近日の記録のサブメニューを置き直し、幅が変わったとき（画面を回したときも）は判定し直す。
   * 流れを一番下に付け直すのは、スクロール領域の箱を見る boxObserver が受け持つ。
   */
  let lastWidth = window.innerWidth;
  function onResize() {
    const zs = $('zoomScroll');
    if (zs) ctx.measureZoomBlocks(zs, true);
    ctx.placeRecent();
    if (window.innerWidth === lastWidth) return;
    lastWidth = window.innerWidth;
    syncScroll();
  }
  /**
   * 一番下へ移る（バッジと、ログのタブの矢印）。移る間はコンソールの動き（selfSmooth）とする。
   * 移る間に流れが伸びたら（記録が届いた）、止まったところで一番下へ移り直す（scrollStopped。smoothTo は目標にした高さ）。
   */
  let smoothTo = 0;
  const toBottom = () => {
    dropJump();
    const el = flowEl();
    if (!el || distBottom(el) < 1) return;
    selfSmooth = el;
    smoothTo = el.scrollHeight;
    el.scrollTo({ top: el.scrollHeight, behavior: REDUCED.matches ? 'auto' : 'smooth' });
  };

  /**
   * バッジに出す数。流れの記録の行のうち、seenSeq より後に加わった行（まとめた行は、一番古い記録が seenSeq より新しいもの）と、seenSeq より後に加わった会話の吹き出しと、
   * 一番下を離れてから加わった答えを待つ質問のカード（seenQ にないもの）。
   * まとめた行の数が増えただけなら数えない。
   * 差分に抜けがあって手元を置き換えた（手元に seenSeq の続きがない）ときは数えられないので、gap にする。
   */
  function freshCount() {
    if (state.atBottom || seenQ === null) markSeenQuestions();
    if (state.atBottom) return { n: 0, gap: false };
    // 一番下を離れてから流れに加わった、答えを待つ質問のカード
    let n = waitingKeys().filter(k => !seenQ.has(k)).length, gap = false;
    if (seenSeq !== null) {
      const shows = ctx.streamShows();
      let k = 0;
      for (const e of state.events) {
        if (e.seq <= seenSeq) break;
        if (shows(e)) k++;
      }
      // seq は通し番号で飛ぶので、手元に起点（seenSeq）以前の記録が残っていなければ抜けとみなす。起点が 0（記録がなかった）ときは抜けとみなさない
      gap = k > 0 && seenSeq > 0 && oldestSeq(state.events) > seenSeq;
      if (k) n += ctx.streamItems().filter(it => it.kind === 'ev' && it.seqs[0] > seenSeq).length;
    }
    if (seenSeq !== null && talkShown()) n += ctx.streamItems().filter(it => it.kind === 'msg' && it.m.seq > seenSeq).length;
    return { n, gap };
  }

  /**
   * 「ログ」のタブで一番下にいないときに新しい記録が届いたら、フッターのすぐ上の中央に出すバッジ。押すと一番下へ移る。
   */
  function freshPill() {
    if (!logShown()) return '';
    const { n, gap } = freshCount();
    if (!n && !gap) return '';
    if (gap) return html`<button type="button" class="freshpill" data-to-bottom aria-label="新しい記録があります。一番下へ移る">${DOWN_SVG}<span>新しい記録</span></button>`;
    return html`<button type="button" class="freshpill" data-to-bottom aria-label="${`新しい記録 ${n} 件。一番下へ移る`}">${DOWN_SVG}<span>新しい記録 <span class="tn">${n}</span></span></button>`;
  }

  /** 手で読み直す（通知のバーの「読み直す」）。den からの変化の通知を、待たずにつなぎ直す。 */
  function refresh() {
    ctx.relink();
  }

  /** 読み込めなかった一覧を読み直す（「もう一度試す」）。つなぎ直し、届いた一覧で描く。 */
  function retryList() {
    set({ phase: 'loading', blocked: null });
    ctx.relink();
  }

  /**
   * 表示する人格を差し替えた。バッジの起点、タブを替えた後のフラグ、読み足しのフラグを始め直す。
   * 流れと一覧の要素は新しくなるので（view-shell.js の keyed）、一番下に付けるのと動きのフラグは flowAfter と syncPane が始め直す。
   */
  function flowScope() {
    seenSeq = seenQ = null;
    awayHeld = olderHeld = closedArmed = false;
    dropJump();
    oldestSeen = topKey = closedKey = heldSeen = paneTopWas = startPending = startKey = null;
    // 前の人格のログの位置（と矢印、一番下か）は、次の人格に持ち越さない
    flowCarried = workCarried = null;
    pendingShift = 0;
  }

  return {
    flowScope, flowEl, paneEl, workEl, syncCol, flowCarry, flowUncarry, flowCarriedState, workCarry, workUncarry, atBottomNow, flowBefore, flowAfter, selfMoved, syncPane, paneMoved, flowDirty, flowMark, workDirty, workMark, workBefore, workAfter,
    olderIfChanged, closedIfChanged, closedIfNear, measureRest, markSeen, forgetSeenEvents, tabChanged, onScroll, onScrollEnd, onTouchStart, onTouchEnd, releaseAway, onResize, toBottom, toQuestion, questionPending,
    freshPill, refresh, retryList,
  };
}
