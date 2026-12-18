// リポジトリの画面のメンバー（view-members.js）を 1 人ずつ出す幅（スマホ）の、列の縦の位置（#1162）。受け口は members-align.js と同じ。
// - 見えている列を人がスクロールしたら、ほかの列を同じ時刻のあたりに置く（follow）。人格を替えただけでは、どの列も動かさない（戻ると同じ所が見える）。
// - 点線をそろえるための余白は足さない。どの列も、一番新しい記録がいつも一番下に来る。列の端を越える位置には置けないので、端で止める。
// - 一番新しい記録を見ている列は、新しい記録に追従する。ほかは、列ごとに見ていた項目を同じ高さに保つ。

/** 一番下とみなす、一番下からの距離（px）。 */
const END_AT = 4;

/**
 * 1 人ずつ出す形と列を並べる形を行き来するときに引き継ぐ目印 [{ k, off（見えている所の上端からの高さ） }]。使える順に並べる（見えている点線、見えている項目、見えていない点線。どれも中央に近い順）。
 * rows は列の項目 [{ k, y, tall, line（点線か） }]、top は見ている位置、high は見えている高さ。
 */
export function carryMarks(rows, top, high) {
  const mid = high / 2;
  return rows.map(({ k, y, tall, line }) => {
    const off = y - top, seen = off + tall > 0 && off < high;
    return { k, off, rank: seen ? (line ? 0 : 1) : line ? 2 : 3, far: Math.abs(off + tall / 2 - mid) };
  }).filter(m => m.rank < 3).sort((a, b) => a.rank - b.rank || a.far - b.far);
}
export const carryRows = el => [...el.querySelectorAll('.stream > li[data-k]')].map(li => ({ k: li.dataset.k, y: li.offsetTop, tall: li.offsetHeight, line: li.classList.contains('gline') }));

/** shownFlow は、見えている列の .mflow を返す関数。 */
export function createMembersOne(shownFlow) {
  let root = null; // 列の並びの要素（#mcols）。出し直したら、引き継いだ位置（settle の carried）か、一番新しい記録から始める
  let cols = []; // { el, wide・high（測ったときの大きさ）, rows（項目の位置）, marks（点線の位置。古い順。どの列も同じ数）, first・last（中身の初めと終わり）, top（最後に置いた位置）, end（一番新しい記録を見ているか）, ref（目印の点線） }

  const rowsIn = el => [...el.querySelectorAll('.stream > li[data-k]')];
  const atEnd = el => el.scrollHeight - el.clientHeight - el.scrollTop < END_AT;
  function note(c) {
    const { scrollTop, clientHeight } = c.el;
    c.top = scrollTop;
    c.end = atEnd(c.el);
    // 大きさだけが変わったときに位置を保つ目印。見えている所の中央に一番近い点線
    const mid = scrollTop + clientHeight / 2;
    c.ref = null;
    for (const [key, y] of c.marks) if (!c.ref || Math.abs(y - mid) < Math.abs(c.ref.at - mid)) c.ref = { key, at: y };
  }
  function put(c, top) {
    if (Math.abs(c.el.scrollTop - top) >= 0.5) c.el.scrollTop = top;
    note(c);
  }
  const toEnd = c => put(c, c.el.scrollHeight);

  function measure() {
    const was = new Map(cols.map(c => [c.el, c]));
    cols = [...root.querySelectorAll('.mflow')].map(el => {
      const body = el.firstElementChild;
      const rows = carryRows(el);
      const marks = rows.filter(r => r.line).map(r => [r.k, r.y + r.tall / 2]);
      const old = was.get(el);
      return { el, wide: el.clientWidth, high: el.clientHeight, rows, marks, first: body.offsetTop, last: body.offsetTop + body.offsetHeight, top: el.scrollTop, end: old ? old.end : true, ref: old ? old.ref : null, fresh: !old };
    });
  }

  /** 列 o を、列 c で見えている時刻のあたりに置く。点線が見えていれば同じ高さに置き、見えていなければ、前後の点線の間の同じ割合の所に置く。 */
  function follow(c, o) {
    if (c.end) return toEnd(o);
    const high = c.el.clientHeight, mid = c.top + high / 2;
    let near = -1;
    c.marks.forEach(([, y], n) => {
      if (y >= c.top && y <= c.top + high && (near < 0 || Math.abs(y - mid) < Math.abs(c.marks[near][1] - mid))) near = n;
    });
    if (near >= 0) return put(o, o.marks[near][1] - (c.marks[near][1] - c.top));
    const next = c.marks.findIndex(([, y]) => y > mid);
    const n = next < 0 ? c.marks.length : next;
    const span = x => [n ? x.marks[n - 1][1] : x.first, n < x.marks.length ? x.marks[n][1] : x.last];
    const [from, to] = span(c), [start, end] = span(o);
    put(o, start + (end - start) * (to > from ? (mid - from) / (to - from) : 0) - o.el.clientHeight / 2);
  }

  /** 列のスクロール。見えている列を人が動かしたなら、ほかの列を合わせ、古い側へどれだけ近いか（一番古い記録までの距離）を返す。新しい側へ動いたか、合わせただけなら null。 */
  function scrolled(el) {
    const c = cols.find(x => x.el === el);
    if (!c || Math.abs(el.scrollTop - c.top) < 1) return null;
    // 大きさが変わって、ブラウザが位置を詰めた。人の操作ではないので、覚えた位置を残す（この後の settle か carry が使う）
    if (el.clientWidth !== c.wide || el.clientHeight !== c.high) return null;
    // 勢いで動いている間にタブで人格を替えた。見えなくなった列は、そこで止める
    if (el !== shownFlow()) { put(c, c.top); return null; }
    const up = el.scrollTop < c.top;
    note(c);
    for (const o of cols) if (o !== c) follow(c, o);
    return up ? c.top - c.first : null;
  }

  /** 描く前の、列ごとの目印 [{ k, off（見えている所の上端からの高さ） }]。見えている 1 つ目の項目から下へ、その後に上へ並べる。 */
  function before() {
    if (!root?.isConnected) return null;
    // 動かした直後で、まだ scroll が来ていないことがある。
    // 大きさが変わった後（Fold を開いた）は、ブラウザが位置を詰めただけなら覚えた値を残す（scrolled と同じ）。詰めた位置より動いていれば、人が動かしたので取り直す
    for (const c of cols) {
      if (!c.end) continue;
      const { el } = c;
      const resized = el.clientWidth !== c.wide || el.clientHeight !== c.high;
      if (!resized || Math.abs(el.scrollTop - Math.min(c.top, el.scrollHeight - el.clientHeight)) >= 1) c.end = atEnd(el);
    }
    return new Map(cols.filter(c => !c.end).map(({ el }) => {
      const top = el.scrollTop;
      const rows = rowsIn(el).map(li => ({ k: li.dataset.k, off: li.offsetTop - top, high: li.offsetHeight }));
      const n = rows.findIndex(r => r.off + r.high > 0);
      return [el, n < 0 ? rows.reverse() : [...rows.slice(n), ...rows.slice(0, n).reverse()]];
    }));
  }

  /** 列を並べる形へ引き継ぐ、列 el の位置 { end, marks }。画面の幅はもう変わっているので、変わる前に測った位置から出す。 */
  function carry(el) {
    const c = root?.isConnected && cols.find(x => x.el === el);
    return c ? { end: c.end, marks: carryMarks(c.rows, c.top, c.high) } : null;
  }

  /** 中身か大きさが変わった後に測り直し、位置を合わせる。was は before の値（なければ、大きさだけが変わった）、carried は列を並べる形から引き継いだ位置（出し直したときだけ使う）。列を出していなければ false。 */
  function settle(was = null, carried = null) {
    const now = document.getElementById('mcols');
    if (!now || !now.querySelector('.mflow')) { root = null; cols = []; return false; }
    const anew = now !== root;
    if (anew) { root = now; cols = []; }
    measure();
    for (const c of cols) {
      if (c.end) { toEnd(c); continue; }
      const marks = was?.get(c.el);
      if (marks) {
        const rows = new Map(rowsIn(c.el).map(li => [li.dataset.k, li]));
        const mark = marks.find(m => rows.has(m.k));
        // 見ていた記録が残っていない（全部が新しい記録に置き換わった）なら、一番古い所
        put(c, mark ? rows.get(mark.k).offsetTop - mark.off : 0);
      } else {
        const y = c.ref && c.marks.find(([key]) => key === c.ref.key)?.[1];
        put(c, y === undefined || y === null ? c.top : c.top + y - c.ref.at);
      }
    }
    const c = cols.find(x => x.el === shownFlow());
    if (c && anew && carried && !carried.end) {
      const at = new Map(c.rows.map(r => [r.k, r.y]));
      const mark = carried.marks.find(m => at.has(m.k));
      if (mark) {
        put(c, at.get(mark.k) - mark.off);
        for (const o of cols) if (o !== c) follow(c, o);
      }
    }
    // 後から増えた列は、見えている列に合わせる
    if (c && !c.fresh) for (const o of cols) if (o.fresh) follow(c, o);
    return true;
  }

  /** 記録の高さ（点線と、その下の出来事は除く）が画面の高さに足りない列があるか。 */
  const short = () => cols.some(c => c.el.closest('[data-col]') && rowsIn(c.el).reduce((sum, li) => sum + (li.matches('.gline, .gev') ? 0 : li.offsetHeight), 0) < c.el.clientHeight);

  // 動かす列はいつも見えている列なので、指の置き場所（take・hold・release）は見ない
  const none = () => {};
  return { take: none, hold: none, release: none, scrolled, before, carry, settle, short };
}
