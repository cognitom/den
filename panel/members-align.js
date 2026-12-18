// リポジトリの画面のメンバーの列（view-members.js）の、縦の位置。全部の列を、同じ時刻の点線（.gline）でそろえる（#1160）。
// - 動かしている列（lead）の一番上に見えている点線を基準にし、ほかの列の同じ点線を同じ高さに置く。lead はブラウザがスクロールするまま触らない（指の勢いを止めない）。
// - 基準の点線が替わると、点線の間の高さが列ごとに違う分だけ、ほかの列がずれる。そのずれ（rest）は少しずつなくす。
// - どの点線でもそろえられるように、列の中身（.mbody）の上下に余白を足す（measure）。点線が 1 本もなければ、列の終わりを 1 本の点線とみなす。
// - 全部の列の一番新しい記録が見えていれば、新しい記録に追従する。ほかは、lead の見ていた項目を同じ高さに保つ。
// - 最後の点線から下が画面に入りきらない列があり、lead に点線が見えていなければ、点線でそろえず、ほかの列は自分の一番新しい記録を下に見せる（TAIL）。
// 高さは、一番高い所にある列の上端からの CSS の px で測る（マージ権の知らせが出た列は、縦にスクロールする箱の上端が下がる）。
import { cssZoom } from './common.js';
import { carryMarks, carryRows } from './members-one.js';

/** 新しい記録に追従する位置からの、ずれの許し（倍率の丸めの分）。 */
const END_AT = 4;
/** 基準が替わったときのずれが 1/e になるまでの時間（ms）。 */
const EASE = 96;
/** 触った列がこの時間（ms）動いていなければ、ほかの列のスクロール（キー）を、その列を動かし始めたとみなす。指を置いている間は、時間によらず渡さない。 */
const CLAIM = 100;
/** 点線でそろえていないときの、基準の点線の代わりの key。 */
const TAIL = 'tail';

const still = window.matchMedia('(prefers-reduced-motion: reduce)');

export function createMembersAlign() {
  let root = null; // 列の並びの要素（#mcols）。出し直したら、引き継いだ位置（settle の carried）か、初めの位置から始める
  let cols = []; // { el, high（測ったときの高さ）, marks（点線の位置）, first・last（中身の初めと終わり）, off（上端の差）, top（最後に置いた位置）, rest }
  let keys = []; // 点線の key。cols の marks と同じ順
  let view = 0; // 列の見えている高さ
  let lead = null; // 動かしている列の要素
  let at = null; // 今の位置 { key（基準の点線か TAIL）, y（その高さ。TAIL なら lead の一番新しい記録の下端）, end（新しい記録に追従するか）, pinned（下に空きがないか）, goal（列ごとの置く位置） }
  let raf = 0, claimed = 0, stepped = 0;
  let held = false; // 列に指を置いている
  let moved = false; // 列を持ち替えた。次に動いたときに基準を選び直す

  const leadCol = () => cols.find(c => c.el === lead) ?? cols[0];
  /** 点線 n から下の記録が、どの列でも見えている一番下の高さ。 */
  const roomOf = n => Math.min(...cols.map(c => view - (c.last - c.marks[n])));
  /** 最後の点線から下が、画面に入りきらない列があるか。 */
  const tall = () => roomOf(keys.length - 1) < 0;
  const stateAt = (n, y) => ({ key: keys[n], y, end: y <= roomOf(n) + END_AT, pinned: Math.abs(y - roomOf(n)) < END_AT, goal: o => o.marks[n] - y });
  const tailAt = y => ({ key: TAIL, y, end: y <= view + END_AT, pinned: true, goal: o => o.last - view });
  /** 列 c の今の位置から決まる、全部の列の位置。基準は一番上に見えている点線。最後の点線を過ぎていれば、その点線か、入りきらない列があれば TAIL。 */
  const spotOf = c => {
    const top = c.el.scrollTop;
    const n = c.marks.findIndex(m => m - top >= c.off - 0.5);
    if (n < 0 && tall()) return tailAt(c.last - top);
    const m = n < 0 ? keys.length - 1 : n;
    return stateAt(m, c.marks[m] - top);
  };
  function put(c, top) {
    if (Math.abs(c.el.scrollTop - top) >= 0.5) c.el.scrollTop = top;
    c.top = c.el.scrollTop;
  }

  /** 列を測り、上下の余白を決める。 */
  function measure() {
    const z = cssZoom();
    const els = [...root.querySelectorAll('.mflow')];
    const was = new Map(cols.map(c => [c.el, c]));
    const boxes = els.map(el => el.getBoundingClientRect());
    const base = Math.min(...boxes.map(b => b.top));
    keys = [...els[0].querySelectorAll('.gline')].map(li => li.dataset.k);
    view = Math.max(...boxes.map(b => b.bottom - base)) / z;
    cols = els.map((el, i) => {
      const body = el.firstElementChild;
      const pad = [parseFloat(body.style.paddingTop) || 0, parseFloat(body.style.paddingBottom) || 0];
      const box = body.getBoundingClientRect();
      const look = getComputedStyle(el);
      const head = parseFloat(look.paddingTop) || 0; // 中身の上の、いつもある余白。この分だけ、中身はスクロールの先頭から下がる
      const foot = parseFloat(look.paddingBottom) || 0; // 中身の下の、いつもある余白
      const from = box.top / z + pad[0];
      const end = box.bottom / z - pad[1] - from;
      const marks = keys.length ? [...body.querySelectorAll('.gline')].map(li => { const r = li.getBoundingClientRect(); return (r.top + r.bottom) / 2 / z - from; }) : [end];
      return { el, high: el.clientHeight, body, pad, head, marks, last: end + foot, off: (boxes[i].top - base) / z, rest: was.get(el)?.rest ?? 0, top: was.get(el)?.top ?? el.scrollTop };
    });
    if (!keys.length) keys = ['end'];
    const tail = keys.length - 1;
    // 初めの点線の位置。どの列を動かしても、ほかの列が同じ高さまで動けるだけ下げる（中身が短ければ、下に寄せる）
    let top = Math.max(roomOf(0), ...cols.map(c => c.marks[0] + c.off));
    for (let n = 1; n <= tail; n++) {
      top = Math.max(top, Math.max(...cols.map(c => c.marks[n] - c.marks[n - 1] + c.off)) - Math.min(...cols.map(c => c.marks[n] - c.marks[0])));
    }
    // 点線でそろえないときは、中身の短い列も、一番新しい記録を下に置けるだけ下げる
    if (tall()) top = Math.max(top, ...cols.map(c => view - (c.last - c.marks[0])));
    top = Math.ceil(top);
    // ここからの高さは、スクロールの先頭からの位置（中身の上の余白 head を足す）
    for (const c of cols) {
      const move = top - c.marks[0];
      c.first = move - c.off + c.head;
      c.marks = c.marks.map(m => m + move + c.head);
      c.last += move + c.head;
    }
    // 一番下は、一番下の点線を上端に置いた所。その点線から下が画面に入りきらない列があれば、その列の一番新しい記録が見える所
    const low = Math.min(0, roomOf(tail));
    for (const c of cols) {
      // 丸めで 0 をわずかに下回ることがある。負の余白は書いても捨てられ、前の余白が残るので、0 で止める
      const next = [c.first - c.head, c.marks[tail] - low + view - c.last].map(h => Math.max(0, h));
      if (Math.abs(next[0] - c.pad[0]) > 0.1) c.body.style.paddingTop = `${next[0]}px`;
      if (Math.abs(next[1] - c.pad[1]) > 0.1) c.body.style.paddingBottom = `${next[1]}px`;
    }
  }

  /** 全部の列を spot（stateAt か tailAt）の位置に置く。ease なら、なくしている途中のずれを残す。 */
  function place(spot, { ease = false } = {}) {
    if (!ease) { cancelAnimationFrame(raf); raf = 0; }
    for (const c of cols) {
      if (!ease) c.rest = 0;
      put(c, spot.goal(c) + c.rest);
    }
    at = spot;
  }
  /** 列 c を top に置き、ほかの列をそれに合わせる。 */
  function holdAt(c, top) {
    c.rest = 0;
    put(c, top);
    const spot = spotOf(c);
    place({ ...spot, goal: o => (o === c ? c.el.scrollTop : spot.goal(o)) }, { ease: true });
  }
  /** 全部の列の一番新しい記録が見える位置。記録が見えるだけ上の点線を、下に空きができない高さに置く。入りきらない列があれば、列ごとに下へ寄せる。 */
  function toEnd() {
    if (tall()) return place(tailAt(view));
    let n = keys.length - 1;
    while (n > 0 && roomOf(n - 1) >= 0) n--;
    place(stateAt(n, roomOf(n)));
  }

  /** lead の位置に、ほかの列を合わせる。 */
  function step(now) {
    const c = leadCol();
    const spot = spotOf(c);
    const fresh = moved || !at || at.key !== spot.key;
    const fade = still.matches ? 0 : Math.exp(-Math.max(0, now - stepped) / EASE);
    stepped = now;
    let more = false;
    moved = false;
    c.rest = 0;
    c.top = c.el.scrollTop;
    for (const o of cols) {
      if (o === c) continue;
      const goal = spot.goal(o);
      // 離れすぎていれば、画面 1 つ分の手前から動かす
      if (fresh && !still.matches) o.rest = Math.max(-view, Math.min(view, o.el.scrollTop - goal));
      else o.rest *= fade;
      if (Math.abs(o.rest) < 0.5) o.rest = 0;
      put(o, goal + o.rest);
      if (o.rest) more = true;
    }
    at = spot;
    if (more && !raf) raf = requestAnimationFrame(t => { raf = 0; if (root?.isConnected) step(t); });
  }

  /** 列 el を動かし始めた（指を置いた、ホイールを回した）。 */
  function take(el) {
    claimed = performance.now();
    if (el === lead) return;
    lead = el;
    moved = true;
  }

  /** 列 el に指を置いた。離すまで（release）、ほかの列に主導を渡さない。 */
  function hold(el) {
    held = true;
    take(el);
  }
  function release() {
    if (held) claimed = performance.now();
    held = false;
  }

  /** 列のスクロール。人が動かしたなら、ほかの列を合わせ、古い側へどれだけ近いか（一番古い記録までの距離）を返す。新しい側へ動いたか、合わせただけなら null。 */
  function scrolled(el) {
    const c = cols.find(x => x.el === el);
    if (!c || Math.abs(el.scrollTop - c.top) < 1) return null;
    // 高さが変わって、ブラウザが位置を詰めた。人の操作ではないので、覚えた位置を残す（この後の settle か carry が使う）
    if (el.clientHeight !== c.high) return null;
    const now = performance.now();
    if (el !== lead && (held || now - claimed < CLAIM)) {
      // 指を別の列に移した後も、前の列が勢いで動いている
      put(c, c.top);
      return null;
    }
    const up = el.scrollTop < c.top;
    take(el);
    step(now);
    return up ? el.scrollTop - Math.min(...cols.map(x => x.first)) : null;
  }

  const rowsIn = el => [...el.querySelectorAll('.stream > li[data-k]')];
  /** 描く前の、位置を保つ目印 { el, k, off（見えている所の上端からの高さ） } の並び。lead に見えている項目を上から、その後に、全部の列の項目を見えている所に近い順に置く。 */
  function before() {
    const c = root?.isConnected ? leadCol() : null;
    if (!c || at?.end) return null;
    const marks = cols.flatMap(({ el }) => {
      const top = el.scrollTop, end = el.clientHeight;
      return rowsIn(el).map(li => {
        const off = li.offsetTop - top;
        const far = Math.max(0, -off - li.offsetHeight, off - end);
        return { el, k: li.dataset.k, off, far: el === c.el && !far ? -1 : far };
      });
    });
    return marks.sort((a, b) => a.far - b.far);
  }

  /** 1 人ずつ出す形（members-one.js）へ引き継ぐ、列 el の位置 { end, marks }。画面の高さはもう変わっているので、変わる前に置いた位置から出す。 */
  function carry(el) {
    const c = root?.isConnected && at ? cols.find(x => x.el === el) : null;
    return c ? { end: at.end, marks: carryMarks(carryRows(el), c.top - c.rest, c.high) } : null;
  }
  /** 引き継いだ位置に置く。点線と項目は、見ていた列 el から先に探す（点線の下に書いていた出来事は、出来事の列にある）。置けなければ false。 */
  function resume({ end, marks }, el) {
    if (end) return false;
    const rows = [...cols].sort((a, b) => (b.el === el) - (a.el === el)).map(c => [c, new Map(rowsIn(c.el).map(li => [li.dataset.k, li]))]);
    for (const { k, off } of marks) {
      const hit = rows.find(([, lis]) => lis.has(k));
      if (!hit) continue;
      const [c, lis] = hit;
      lead = c.el;
      for (const o of cols) o.rest = 0;
      holdAt(c, lis.get(k).offsetTop - off);
      return true;
    }
    return false;
  }

  /**
   * 中身か大きさが変わった後に測り直し、位置を合わせる。was は before の値（なければ、基準の点線を同じ高さに保つ）。一番新しい記録へ移るのは、初めて並べたときと、追従しているときだけ。列を出していなければ false。
   * carried は 1 人ずつ出す形から引き継いだ位置、from は見ていた人格の列の .mflow（初めて並べたときだけ使う）。
   */
  function settle(was = null, carried = null, from = null) {
    const now = document.getElementById('mcols');
    if (!now || !now.querySelector('.mflow')) { root = null; cols = []; at = lead = null; return false; }
    if (now !== root) { root = now; cols = []; at = lead = null; }
    measure();
    if (!cols.some(c => c.el === lead)) lead = null;
    const n = at ? keys.indexOf(at.key) : -1;
    if (!at) { if (!carried || !resume(carried, from)) toEnd(); }
    else if (at.end) {
      // 下に空きがある間は動かさず、新しい記録が入りきらなくなったら送る
      if (n >= 0 && !at.pinned && at.y <= roomOf(n)) place(stateAt(n, at.y), { ease: true });
      else toEnd();
    } else if (!was) {
      // 大きさだけが変わった
      if (n >= 0) place(stateAt(n, at.y), { ease: true });
      else holdAt(leadCol(), leadCol().last - at.y);
    } else {
      const rows = new Map(cols.map(c => [c.el, new Map(rowsIn(c.el).map(li => [li.dataset.k, li]))]));
      const mark = was.find(m => rows.get(m.el)?.has(m.k));
      if (mark) holdAt(cols.find(c => c.el === mark.el), rows.get(mark.el).get(mark.k).offsetTop - mark.off);
      // 見ていた記録がどの列にも残っていない（全部が新しい記録に置き換わった）ので、一番古い所
      else place(stateAt(0, at.y));
    }
    return true;
  }

  /** 記録の高さ（点線は除く）が画面の高さに足りないメンバーの列があるか。 */
  const short = () => cols.some(c => c.el.closest('[data-col]') && rowsIn(c.el).reduce((sum, li) => sum + (li.classList.contains('gline') ? 0 : li.offsetHeight), 0) < c.el.clientHeight);

  return { take, hold, release, scrolled, before, carry, settle, short };
}
