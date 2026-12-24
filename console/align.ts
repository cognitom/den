// 担当の列の縦の位置。列を並べる幅と 1 人ずつ出す幅で、DOM の印を読んでそろえる。
// 印は、列の並び（root）、縦にスクロールする列の中身（[data-flow]。最初の子が上下の余白を足す箱）、流れの項目（[data-rows] > li[data-k]）、
// 点線（[data-line]）、点線の下に書いた出来事（[data-shared]）、担当の列（[data-col]）。
//
// 列を並べる幅（createMembersAlign）:
// - 動かしている列（lead）の、どの列でも見える高さにある一番上の点線を基準にし、ほかの列の同じ点線を同じ高さに置く。lead はブラウザがスクロールするまま触らない（指の勢いを止めない）。
// - 基準の点線が替わると、点線の間の高さが列ごとに違う分だけ、ほかの列がずれる。そのずれ（rest）は少しずつなくす。
// - どの点線でもそろえられるように、列の中身の上下に余白を足す（measure）。点線が 1 本もなければ、列の終わりを 1 本の点線とみなす。
// - 全部の列の一番新しい記録が見えていれば、新しい記録に追従する。ほかは、lead の見ていた項目を同じ高さに保つ。
// - 最後の点線から下が画面に入りきらない列があり、lead に点線が見えていなければ、点線でそろえず、ほかの列は自分の一番新しい記録を下に見せる（TAIL）。
// 1 人ずつ出す幅（createMembersOne）:
// - 見えている列を人がスクロールしたら、ほかの列を同じ時刻のあたりに置く（follow）。人格を替えただけでは、どの列も動かさない。
// - 点線をそろえるための余白は足さない。どの列も、一番新しい記録がいつも一番下に来る。
/* eslint-disable @typescript-eslint/no-explicit-any */

const FLOW = "[data-flow]";
const ROWS = "[data-rows] > li[data-k]";
const LINE = "[data-line]";

/** html の zoom（大きな画面の den-large）。 */
export const cssZoom = () => (document.documentElement as any).currentCSSZoom || parseFloat(getComputedStyle(document.documentElement).zoom) || 1;
const still = () => matchMedia("(prefers-reduced-motion: reduce)").matches;
const rowsIn = (el: Element) => [...el.querySelectorAll<HTMLElement>(ROWS)];

/** 位置を合わせる受け口。どちらの幅でも同じ形。 */
export type Aligner = {
  take: (el: HTMLElement) => void;
  hold: (el: HTMLElement) => void;
  release: () => void;
  scrolled: (el: HTMLElement) => number | null;
  before: () => any;
  carry: (el: HTMLElement) => Carried | null;
  settle: (was?: any, carried?: Carried | null, from?: HTMLElement | null) => boolean;
  short: () => boolean;
};
export type Carried = { end: boolean; marks: { k: string; off: number }[] };

/**
 * 1 人ずつ出す形と列を並べる形を行き来するときに引き継ぐ目印。使える順に並べる（見えている点線、見えている項目、見えていない点線。どれも中央に近い順）。
 * rows は列の項目、top は見ている位置、high は見えている高さ。
 */
export function carryMarks(rows: { k: string; y: number; tall: number; line: boolean }[], top: number, high: number) {
  const mid = high / 2;
  return rows
    .map(({ k, y, tall, line }) => {
      const off = y - top, seen = off + tall > 0 && off < high;
      return { k, off, rank: seen ? (line ? 0 : 1) : line ? 2 : 3, far: Math.abs(off + tall / 2 - mid) };
    })
    .filter((m) => m.rank < 3)
    .sort((a, b) => a.rank - b.rank || a.far - b.far);
}
export const carryRows = (el: Element) => rowsIn(el).map((li) => ({ k: li.dataset.k!, y: li.offsetTop, tall: li.offsetHeight, line: li.matches(LINE) }));

/* ---------- 列を並べる幅 ---------- */

/** 新しい記録に追従する位置からの、ずれの許し（倍率の丸めの分）。 */
const END_AT = 4;
/** 基準が替わったときのずれが 1/e になるまでの時間（ms）。 */
const EASE = 96;
/** 触った列がこの時間（ms）動いていなければ、ほかの列のスクロール（キー）を、その列を動かし始めたとみなす。 */
const CLAIM = 100;
/** 点線でそろえていないときの、基準の点線の代わりの key。 */
const TAIL = "tail";

/** rootOf は列の並びの要素を返す（出していなければ null）。 */
export function createMembersAlign(rootOf: () => HTMLElement | null): Aligner {
  let root: HTMLElement | null = null;
  let cols: any[] = [];
  let keys: string[] = [];
  let view = 0;
  /** どの列でも見える一番上の高さ。左端の列だけに帯（緊急停止中）があると、その下になる。 */
  let floor = 0;
  let lead: HTMLElement | null = null;
  let at: any = null;
  let raf = 0, claimed = 0, stepped = 0;
  let held = false;
  let moved = false;

  const leadCol = () => cols.find((c) => c.el === lead) ?? cols[0];
  const roomOf = (n: number) => Math.min(...cols.map((c) => view - (c.last - c.marks[n])));
  const tall = () => roomOf(keys.length - 1) < 0;
  const stateAt = (n: number, y: number) => ({ key: keys[n], y, end: y <= roomOf(n) + END_AT, pinned: Math.abs(y - roomOf(n)) < END_AT, goal: (o: any) => o.marks[n] - y });
  const tailAt = (y: number) => ({ key: TAIL, y, end: y <= view + END_AT, pinned: true, goal: (o: any) => o.last - view });
  const spotOf = (c: any) => {
    const top = c.el.scrollTop;
    const n = c.marks.findIndex((m: number) => m - top >= floor - 0.5);
    if (n < 0 && tall()) return tailAt(c.last - top);
    const m = n < 0 ? keys.length - 1 : n;
    return stateAt(m, c.marks[m] - top);
  };
  function put(c: any, top: number) {
    if (Math.abs(c.el.scrollTop - top) >= 0.5) c.el.scrollTop = top;
    c.top = c.el.scrollTop;
  }

  function measure() {
    const z = cssZoom();
    const els = [...root!.querySelectorAll<HTMLElement>(FLOW)];
    const was = new Map(cols.map((c) => [c.el, c]));
    const boxes = els.map((el) => el.getBoundingClientRect());
    const base = Math.min(...boxes.map((b) => b.top));
    keys = [...els[0]!.querySelectorAll<HTMLElement>(LINE)].map((li) => li.dataset.k!);
    view = Math.max(...boxes.map((b) => b.bottom - base)) / z;
    cols = els.map((el, i) => {
      const body = el.firstElementChild as HTMLElement;
      const pad = [parseFloat(body.style.paddingTop) || 0, parseFloat(body.style.paddingBottom) || 0];
      const box = body.getBoundingClientRect();
      const look = getComputedStyle(el);
      const head = parseFloat(look.paddingTop) || 0;
      const foot = parseFloat(look.paddingBottom) || 0;
      const from = box.top / z + pad[0]!;
      const end = box.bottom / z - pad[1]! - from;
      const marks = keys.length ? [...body.querySelectorAll(LINE)].map((li) => { const r = li.getBoundingClientRect(); return (r.top + r.bottom) / 2 / z - from; }) : [end];
      return { el, high: el.clientHeight, body, pad, head, marks, last: end + foot, off: (boxes[i]!.top - base) / z, rest: was.get(el)?.rest ?? 0, top: was.get(el)?.top ?? el.scrollTop };
    });
    if (!keys.length) keys = ["end"];
    const last = keys.length - 1;
    floor = Math.max(...cols.map((c) => c.off));
    let top = Math.max(roomOf(0), ...cols.map((c) => c.marks[0] + floor));
    for (let n = 1; n <= last; n++) {
      top = Math.max(top, Math.max(...cols.map((c) => c.marks[n] - c.marks[n - 1] + floor)) - Math.min(...cols.map((c) => c.marks[n] - c.marks[0])));
    }
    if (tall()) top = Math.max(top, ...cols.map((c) => view - (c.last - c.marks[0])));
    top = Math.ceil(top);
    for (const c of cols) {
      const move = top - c.marks[0];
      c.first = move - c.off + c.head;
      c.marks = c.marks.map((m: number) => m + move + c.head);
      c.last += move + c.head;
    }
    const low = Math.min(0, roomOf(last));
    for (const c of cols) {
      const next = [c.first - c.head, c.marks[last] - low + view - c.last].map((h) => Math.max(0, h));
      if (Math.abs(next[0]! - c.pad[0]) > 0.1) c.body.style.paddingTop = `${next[0]}px`;
      if (Math.abs(next[1]! - c.pad[1]) > 0.1) c.body.style.paddingBottom = `${next[1]}px`;
    }
  }

  function place(spot: any, { ease = false } = {}) {
    if (!ease) { cancelAnimationFrame(raf); raf = 0; }
    for (const c of cols) {
      if (!ease) c.rest = 0;
      put(c, spot.goal(c) + c.rest);
    }
    at = spot;
  }
  function holdAt(c: any, top: number) {
    c.rest = 0;
    put(c, top);
    const spot = spotOf(c);
    place({ ...spot, goal: (o: any) => (o === c ? c.el.scrollTop : spot.goal(o)) }, { ease: true });
  }
  function toEnd() {
    if (tall()) return place(tailAt(view));
    let n = keys.length - 1;
    while (n > 0 && roomOf(n - 1) >= floor) n--;
    place(stateAt(n, roomOf(n)));
  }

  function step(now: number) {
    const c = leadCol();
    const spot = spotOf(c);
    const fresh = moved || !at || at.key !== spot.key;
    const fade = still() ? 0 : Math.exp(-Math.max(0, now - stepped) / EASE);
    stepped = now;
    let more = false;
    moved = false;
    c.rest = 0;
    c.top = c.el.scrollTop;
    for (const o of cols) {
      if (o === c) continue;
      const goal = spot.goal(o);
      if (fresh && !still()) o.rest = Math.max(-view, Math.min(view, o.el.scrollTop - goal));
      else o.rest *= fade;
      if (Math.abs(o.rest) < 0.5) o.rest = 0;
      put(o, goal + o.rest);
      if (o.rest) more = true;
    }
    at = spot;
    if (more && !raf) raf = requestAnimationFrame((t) => { raf = 0; if (root?.isConnected) step(t); });
  }

  function take(el: HTMLElement) {
    claimed = performance.now();
    if (el === lead) return;
    lead = el;
    moved = true;
  }
  function hold(el: HTMLElement) {
    held = true;
    take(el);
  }
  function release() {
    if (held) claimed = performance.now();
    held = false;
  }

  function scrolled(el: HTMLElement) {
    const c = cols.find((x) => x.el === el);
    if (!c || Math.abs(el.scrollTop - c.top) < 1) return null;
    if (el.clientHeight !== c.high) return null;
    const now = performance.now();
    if (el !== lead && (held || now - claimed < CLAIM)) {
      put(c, c.top);
      return null;
    }
    const up = el.scrollTop < c.top;
    take(el);
    step(now);
    return up ? el.scrollTop - Math.min(...cols.map((x) => x.first)) : null;
  }

  function before() {
    const c = root?.isConnected ? leadCol() : null;
    if (!c || at?.end) return null;
    const marks = cols.flatMap(({ el }) => {
      const top = el.scrollTop, end = el.clientHeight;
      return rowsIn(el).map((li) => {
        const off = li.offsetTop - top;
        const far = Math.max(0, -off - li.offsetHeight, off - end);
        return { el, k: li.dataset.k!, off, far: el === c.el && !far ? -1 : far };
      });
    });
    return marks.sort((a, b) => a.far - b.far);
  }

  function carry(el: HTMLElement): Carried | null {
    const c = root?.isConnected && at ? cols.find((x) => x.el === el) : null;
    return c ? { end: at.end, marks: carryMarks(carryRows(el), c.top - c.rest, c.high) } : null;
  }
  function resume({ end, marks }: Carried, el: HTMLElement | null) {
    if (end) return false;
    const rows = [...cols].sort((a, b) => Number(b.el === el) - Number(a.el === el)).map((c) => [c, new Map(rowsIn(c.el).map((li) => [li.dataset.k!, li]))] as const);
    for (const { k, off } of marks) {
      const hit = rows.find(([, lis]) => lis.has(k));
      if (!hit) continue;
      const [c, lis] = hit;
      lead = c.el;
      for (const o of cols) o.rest = 0;
      holdAt(c, lis.get(k)!.offsetTop - off);
      return true;
    }
    return false;
  }

  function settle(was: any = null, carried: Carried | null = null, from: HTMLElement | null = null) {
    const now = rootOf();
    if (!now || !now.querySelector(FLOW)) { root = null; cols = []; at = lead = null; return false; }
    if (now !== root) { root = now; cols = []; at = lead = null; }
    measure();
    if (!cols.some((c) => c.el === lead)) lead = null;
    const n = at ? keys.indexOf(at.key) : -1;
    if (!at) { if (!carried || !resume(carried, from)) toEnd(); }
    else if (at.end) {
      if (n >= 0 && !at.pinned && at.y <= roomOf(n)) place(stateAt(n, at.y), { ease: true });
      else toEnd();
    } else if (!was) {
      if (n >= 0) place(stateAt(n, at.y), { ease: true });
      else holdAt(leadCol(), leadCol().last - at.y);
    } else {
      const rows = new Map(cols.map((c) => [c.el, new Map(rowsIn(c.el).map((li) => [li.dataset.k!, li]))]));
      const mark = (was as any[]).find((m) => rows.get(m.el)?.has(m.k));
      if (mark) holdAt(cols.find((c) => c.el === mark.el), rows.get(mark.el)!.get(mark.k)!.offsetTop - mark.off);
      else place(stateAt(0, at.y));
    }
    return true;
  }

  const short = () => cols.some((c) => c.el.closest("[data-col]") && rowsIn(c.el).reduce((sum, li) => sum + (li.matches(LINE) ? 0 : li.offsetHeight), 0) < c.el.clientHeight);

  return { take, hold, release, scrolled, before, carry, settle, short };
}

/* ---------- 1 人ずつ出す幅 ---------- */

/** shownFlow は、見えている列の中身（[data-flow]）を返す関数。 */
export function createMembersOne(rootOf: () => HTMLElement | null, shownFlow: () => HTMLElement | null): Aligner {
  let root: HTMLElement | null = null;
  let cols: any[] = [];

  const atEnd = (el: HTMLElement) => el.scrollHeight - el.clientHeight - el.scrollTop < END_AT;
  function note(c: any) {
    const { scrollTop, clientHeight } = c.el;
    c.top = scrollTop;
    c.end = atEnd(c.el);
    const mid = scrollTop + clientHeight / 2;
    c.ref = null;
    for (const [key, y] of c.marks) if (!c.ref || Math.abs(y - mid) < Math.abs(c.ref.at - mid)) c.ref = { key, at: y };
  }
  function put(c: any, top: number) {
    if (Math.abs(c.el.scrollTop - top) >= 0.5) c.el.scrollTop = top;
    note(c);
  }
  const toEnd = (c: any) => put(c, c.el.scrollHeight);

  function measure() {
    const was = new Map(cols.map((c) => [c.el, c]));
    cols = [...root!.querySelectorAll<HTMLElement>(FLOW)].map((el) => {
      const body = el.firstElementChild as HTMLElement;
      const rows = carryRows(el);
      const marks = rows.filter((r) => r.line).map((r) => [r.k, r.y + r.tall / 2] as [string, number]);
      const old = was.get(el);
      return { el, wide: el.clientWidth, high: el.clientHeight, rows, marks, first: body.offsetTop, last: body.offsetTop + body.offsetHeight, top: el.scrollTop, end: old ? old.end : true, ref: old ? old.ref : null, fresh: !old };
    });
  }

  function follow(c: any, o: any) {
    if (c.end) return toEnd(o);
    const high = c.el.clientHeight, mid = c.top + high / 2;
    let near = -1;
    c.marks.forEach(([, y]: [string, number], n: number) => {
      if (y >= c.top && y <= c.top + high && (near < 0 || Math.abs(y - mid) < Math.abs(c.marks[near][1] - mid))) near = n;
    });
    if (near >= 0 && o.marks[near]) return put(o, o.marks[near][1] - (c.marks[near][1] - c.top));
    const next = c.marks.findIndex(([, y]: [string, number]) => y > mid);
    const n = next < 0 ? c.marks.length : next;
    const span = (x: any) => [n ? x.marks[n - 1]?.[1] ?? x.first : x.first, n < x.marks.length ? x.marks[n][1] : x.last];
    const [from, to] = span(c), [start, end] = span(o);
    put(o, start + (end - start) * (to > from ? (mid - from) / (to - from) : 0) - o.el.clientHeight / 2);
  }

  function scrolled(el: HTMLElement) {
    const c = cols.find((x) => x.el === el);
    if (!c || Math.abs(el.scrollTop - c.top) < 1) return null;
    if (el.clientWidth !== c.wide || el.clientHeight !== c.high) return null;
    if (el !== shownFlow()) { put(c, c.top); return null; }
    const up = el.scrollTop < c.top;
    note(c);
    for (const o of cols) if (o !== c) follow(c, o);
    return up ? c.top - c.first : null;
  }

  function before() {
    if (!root?.isConnected) return null;
    for (const c of cols) {
      if (!c.end) continue;
      const { el } = c;
      const resized = el.clientWidth !== c.wide || el.clientHeight !== c.high;
      if (!resized || Math.abs(el.scrollTop - Math.min(c.top, el.scrollHeight - el.clientHeight)) >= 1) c.end = atEnd(el);
    }
    return new Map(cols.filter((c) => !c.end).map(({ el }) => {
      const top = el.scrollTop;
      const rows = rowsIn(el).map((li) => ({ k: li.dataset.k!, off: li.offsetTop - top, high: li.offsetHeight }));
      const n = rows.findIndex((r) => r.off + r.high > 0);
      return [el, n < 0 ? rows.reverse() : [...rows.slice(n), ...rows.slice(0, n).reverse()]];
    }));
  }

  function carry(el: HTMLElement): Carried | null {
    const c = root?.isConnected && cols.find((x) => x.el === el);
    return c ? { end: c.end, marks: carryMarks(c.rows, c.top, c.high) } : null;
  }

  function settle(was: any = null, carried: Carried | null = null) {
    const now = rootOf();
    if (!now || !now.querySelector(FLOW)) { root = null; cols = []; return false; }
    const anew = now !== root;
    if (anew) { root = now; cols = []; }
    measure();
    for (const c of cols) {
      if (c.end) { toEnd(c); continue; }
      const marks = was?.get(c.el);
      if (marks) {
        const rows = new Map(rowsIn(c.el).map((li) => [li.dataset.k!, li]));
        const mark = marks.find((m: { k: string }) => rows.has(m.k));
        put(c, mark ? rows.get(mark.k)!.offsetTop - mark.off : 0);
      } else {
        const y = c.ref && c.marks.find(([key]: [string]) => key === c.ref.key)?.[1];
        put(c, y === undefined || y === null ? c.top : c.top + y - c.ref.at);
      }
    }
    const c = cols.find((x) => x.el === shownFlow());
    if (c && anew && carried && !carried.end) {
      const at = new Map<string, number>(c.rows.map((r: { k: string; y: number }) => [r.k, r.y]));
      const mark = carried.marks.find((m) => at.has(m.k));
      if (mark) {
        put(c, at.get(mark.k)! - mark.off);
        for (const o of cols) if (o !== c) follow(c, o);
      }
    }
    if (c && !c.fresh) for (const o of cols) if (o.fresh) follow(c, o);
    return true;
  }

  const short = () => cols.some((c) => c.el.closest("[data-col]") && rowsIn(c.el).reduce((sum, li) => sum + (li.matches(`${LINE}, [data-shared]`) ? 0 : li.offsetHeight), 0) < c.el.clientHeight);

  const none = () => {};
  return { take: none, hold: none, release: none, scrolled, before, carry, settle, short };
}
