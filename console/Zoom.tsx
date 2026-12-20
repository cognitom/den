// 記録の詳細のタイムライン。押した記録の前後の記録と会話を、時刻の順に縦に並べる（新しいものが下）。置く所は Record.tsx。
// - 押した記録の seq の前後を get_persona の before と after（oldest_first）で ZOOM_OPEN 件ずつ読み、押した項目をペインの真ん中に置く。
//   開いた直後に画面が埋まらなければ、上下の端から ZOOM_NEAR 離れるまで続けて読み足す（埋めている間は、押した項目を真ん中に置き直す。人がスクロールを始めたら止める）。
// - 上の端・下の端に近づいたら、続きを ZOOM_STEP 件ずつ読み足し、見ている項目を画面の同じ高さに保つ。手元に持つのは ZOOM_KEEP 件までで、超えたら読み足したのと反対の端から外す
//   （見ている項目まで外さない）。den が持っている記録だけを返したら、その側に続きはないものとする（zoom-model.ts の readMore）。
// - 記録が変わった知らせ（stream.ts の onRecords）。リポジトリの記録の差分からは、届き方・要約・フラグ・タイトルの書き換えを当て、この人格の新しい記録があれば下の端を読む。
//   ホームでは、読み直したタイムラインとイシューのログから後で書き換わるフィールドを当て、この人格の新しい記録があれば下の端を読む。
//   タイトルのない github・pr の記録は、手元に入ったときとこの人格の記録が届いたときに読み直してタイトルを当てる（1 つの記録につき TITLE_TRIES 回まで）。
// - 会話は、本文を持つメッセージの記録を 1 通 1 件で出し、本文をそのまま出す。送った・受けた・届かず・断られたの事実の記録は項目にせず、届き方を添える。
// 並べ方は zoom.js の zoomBuild。
import { type ReactNode, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { arr, isEvent, isReturned, isTalkMessage, patchEdits, patchRecords, patchTitles, peerLabel } from "./apply.js";
import { ZOOM_KEEP, branchLabel, clockOf, itemEvents, partColors, talkStatus, trimZoom, webTitle, zoomBuild, zoomQueries, zoomTarget } from "./zoom.js";
import { Dots } from "./Bubble.tsx";
import { Button } from "./Button.tsx";
import { usePort } from "./data.ts";
import { type Rec, SUPPORT_REPO } from "./den.ts";
import { type People, knownTags } from "./home-model.ts";
import { CheckIcon, ChevronIcon, CopyIcon, ExtIcon, ReplyIcon, SubagentMark, TagIcon, TagIcons } from "./icons.tsx";
import { ExtLink, Linked, PersonaLink } from "./Linked.tsx";
import { Spin } from "./Spin.tsx";
import { onRecords } from "./stream.ts";
import { useSupportCtl } from "./support-data.ts";
import { toast } from "./Toast.tsx";
import { failedText } from "./work-data.ts";
import { type ZoomPage, belongs, belongsHome, homeFields, metaParts, readAround, readMore, untitledSeqs } from "./zoom-model.ts";
import styles from "./Zoom.module.css";

/** 端からこの距離に入ったら読み足す。端で読み足す件数（画面を埋める読みでは、これより少なく読まない）。画面を埋める読みで一度に読む件数の上限（get_persona の limit の上限）。 */
const ZOOM_NEAR = 600, ZOOM_STEP = 10, ZOOM_FILL_MAX = 100;
/** 読み足しに失敗したら、この間は呼び直さない（ms）。 */
const ZOOM_RETRY = 5e3;
/** タイトルのない記録を読み直すのは、1 つの記録につきこの回数まで。読めなかったときに読み直すまでの間（ms。使い切ったら、次の知らせまで読まない）。 */
const TITLE_TRIES = 3, EDITS_RETRY = [5e3, 15e3, 60e3];
/** タイトルの読み直し 1 回の時間の上限（ms）。 */
const EDITS_TIMEOUT = 70e3;
/** 記録した指摘のフィールドは、これより多ければこの件数で切る。 */
const FINDINGS_FOLD = 5;

/** 詳細の中身。of は人格の id、center は押した記録の seq。open は全文を開いたフィールドの鍵。retry は端ごとの、読み直してよくなる時刻。 */
type Z = {
  of: string;
  center: number;
  events: Rec[];
  ready: boolean;
  error: { message?: string } | null;
  older: boolean;
  newer: boolean;
  loadingOld: boolean;
  loadingNew: boolean;
  retry: { old?: number; new?: number };
  open: Set<string>;
};
type Side = "old" | "new";
type Build = ReturnType<typeof zoomBuild>;
type Item = Build["items"][number];
/** 見えている一番上の項目（鍵 k）と、ペインの上端からの位置。 */
type Anchor = { el: HTMLElement; k: string; off: number };

const items = (el: HTMLElement) => el.querySelectorAll<HTMLElement>(":scope > ol > li[data-zi]");
/** 記録 seq を出している項目。まとめた項目は、どの記録の seq でも見つける（data-seqs。key と data-seq は一番古い記録のもので、上に読み足した記録がまとまると変わる）。 */
const itemOf = (el: HTMLElement, seq: number | string) =>
  el.querySelector<HTMLElement>(`:scope > ol > li[data-zi][data-seq="${seq}"]`) ?? el.querySelector<HTMLElement>(`:scope > ol > li[data-zi][data-seqs~="${seq}"]`);

/** 見えている一番上の項目と、その位置。 */
function anchorOf(el: HTMLElement): Anchor | null {
  const top = el.scrollTop;
  for (const li of items(el)) if (li.offsetTop + li.offsetHeight > top) return { el, k: li.dataset.k!, off: li.offsetTop - top };
  return null;
}
/** anchor の位置へ戻す。まとめた項目の key は上に読み足すと変わるので、key で見つからなければ、その seq をまとめた項目を探す。 */
function restore(el: HTMLElement, a: Anchor) {
  const li = el.querySelector<HTMLElement>(`:scope > ol > li[data-k="${a.k}"]`) ?? (/^e\d+$/.test(a.k) ? itemOf(el, a.k.slice(1)) : null);
  if (!li) return;
  const to = li.offsetTop - a.off;
  if (Math.abs(to - el.scrollTop) >= 1) el.scrollTop = to;
}
/** 真ん中に置く項目。押した項目、なければ（押した記録を外したとき）seq の一番近い項目。 */
function centerLi(el: HTMLElement, center: number): HTMLElement | null {
  const sel = el.querySelector<HTMLElement>(":scope > ol > li[data-sel]");
  if (sel) return sel;
  let best: HTMLElement | null = null;
  for (const x of items(el)) if (!best || Math.abs(Number(x.dataset.seq) - center) < Math.abs(Number(best.dataset.seq) - center)) best = x;
  return best;
}
/** li を真ん中に置くときの scrollTop（ペインより高い項目は、上端を見せる）。 */
const centerTop = (el: HTMLElement, li: HTMLElement) => (li.offsetHeight > el.clientHeight ? li.offsetTop - 8 : li.offsetTop + li.offsetHeight / 2 - el.clientHeight / 2);
/** 真ん中に置く項目を真ん中に置いたとき、上の端・下の端までが ZOOM_NEAR に足りない高さ。内容の高さは最後の子の下端に下の余白を足して測る。 */
function shortOf(el: HTMLElement, center: number): { old: number; new: number } | null {
  const li = centerLi(el, center);
  if (!li) return null;
  const last = el.lastElementChild as HTMLElement | null;
  const height = last ? last.offsetTop + last.offsetHeight + parseFloat(getComputedStyle(el).paddingBottom) : el.scrollHeight;
  const top = centerTop(el, li);
  return { old: Math.max(0, ZOOM_NEAR - top), new: Math.max(0, ZOOM_NEAR - (height - top - el.clientHeight)) };
}
/**
 * 8 行を超えるフィールドに印（data-over）を付ける。まだ測っていないフィールドと、測った後に中身が替わったフィールド（点が要約になったなど）だけ測る
 * （again なら、開いたフィールドも含めて全部を測り直す。幅が変わったときとフォントを読み終えたとき）。
 */
function measure(root: HTMLElement, again = false) {
  for (const blk of root.querySelectorAll<HTMLElement>("[data-clamp]")) {
    const inner = blk.firstElementChild as HTMLElement;
    const sig = `${inner.textContent?.length ?? 0}:${inner.childElementCount}`;
    if (blk.dataset.measured === sig && !again) continue;
    blk.dataset.measured = sig;
    const s = getComputedStyle(inner);
    const limit = 8 * parseFloat(s.lineHeight) + parseFloat(s.paddingTop) + parseFloat(s.paddingBottom);
    if (inner.scrollHeight > limit + 1) blk.dataset.over = "1";
    else delete blk.dataset.over;
  }
}

/**
 * 読み足した側（side）と反対の端を外して ZOOM_KEEP 件までにする。外す所が、見ている位置から外す側の端までの距離より短いときだけ外す（見ている項目まで外さない）。
 * 外せないときは、全部を持つ。
 */
function trimAt(el: HTMLElement | null, merged: Rec[], side: Side): { events: Rec[]; cut: boolean } {
  const t = trimZoom(merged, side, ZOOM_KEEP) as { events: Rec[]; cut: boolean };
  if (!t.cut || !el || !t.events.length) return t;
  const edge = side === "old" ? t.events[t.events.length - 1]! : t.events[0]!;
  // 境の記録が描かれない（会話の事実の記録や通知）ときは、残す側へ向かって、いちばん近い描かれた項目まで寄せる
  let li: HTMLElement | null = null;
  for (let i = 0; i < t.events.length && !li; i++) li = itemOf(el, t.events[side === "old" ? t.events.length - 1 - i : i]!.seq);
  if (!li) return { events: merged, cut: false };
  // 端がまとめた項目の途中なら、切る位置を項目の境目に寄せる（項目の記録を全部残す）
  const seqs = (li.dataset.seqs || li.dataset.seq || "").split(" ").map(Number).filter(Number.isInteger);
  const events = side === "old" ? merged.filter((e) => e.seq <= Math.max(edge.seq, ...seqs)) : merged.filter((e) => e.seq >= Math.min(edge.seq, ...seqs));
  if (events.length >= merged.length) return { events: merged, cut: false };
  const cut = side === "old" ? el.scrollHeight - (li.offsetTop + li.offsetHeight) : li.offsetTop;
  const dist = side === "old" ? el.scrollHeight - el.scrollTop - el.clientHeight : el.scrollTop;
  return cut < dist ? { events, cut: true } : { events: merged, cut: false };
}

export type ZoomProps = {
  /** 詳細の人格の id と、押した記録の seq。 */
  of: string;
  center: number;
  who: People;
  /** ホームの画面か（読み直したホームの記録で、この人格の新しい記録を見る）。 */
  home: boolean;
};

/** 詳細の、中をスクロールさせる箱。読み込み中、読めなかった理由と「読み直す」、記録と会話の並び。 */
export function Zoom({ of, center, who, home }: ZoomProps) {
  const port = usePort();
  const [z, setZ] = useState<Z | null>(null);
  const [round, setRound] = useState(0);
  const [copied, setCopied] = useState<string | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const now = useRef<Z | null>(null);
  const gen = useRef(0);
  const centered = useRef(false);
  const filling = useRef(false);
  const anchor = useRef<Anchor | null>(null);
  const drawn = useRef<Z | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const titling = useRef(false);
  // 記録ごとの、タイトルを読み直した回数。続けて読めなかった回数と、読み直す時計。ホームの記録で見た、この人格の一番新しい記録の seq
  const tries = useRef(new Map<number, number>());
  const titleFails = useRef(0);
  const titleTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const titleStop = useRef<AbortController | null>(null);
  const homeSeen = useRef(-Infinity);
  const client = useQueryClient();

  /** 中身を替える。読み足しで並びが変わっても見ている位置を保つよう、替える前に見えている一番上の項目を覚える（描いた後に戻す）。 */
  const put = useCallback((next: Z | null) => {
    const el = box.current;
    if (el && next && centered.current && !filling.current && !anchor.current) anchor.current = anchorOf(el);
    now.current = next;
    setZ(next);
  }, []);
  const read = useCallback(
    (input: object, signal?: AbortSignal) => port.call<ZoomPage>("get_persona", { id: now.current?.of, events_only: true, ...input }, signal ? { signal } : undefined).then((r) => r.payload ?? null),
    [port],
  );

  // 開く。前（押した記録を含む）と後を同時に読む。どちらかを読めなければ、読めなかった理由と「読み直す」を出す
  useEffect(() => {
    const g = ++gen.current;
    centered.current = filling.current = false;
    anchor.current = drawn.current = null;
    clearTimeout(timer.current);
    put({ of, center, events: [], ready: false, error: null, older: false, newer: false, loadingOld: true, loadingNew: true, retry: {}, open: new Set() });
    void Promise.allSettled(zoomQueries.around(center).map((input: object) => read(input))).then(([o, n]) => {
      const cur = now.current;
      if (g !== gen.current || !cur) return;
      const po = o!.status === "fulfilled" ? o!.value : null, pn = n!.status === "fulfilled" ? n!.value : null;
      if (!po || !pn) {
        const reason = [o!, n!].find((r) => r.status === "rejected") as PromiseRejectedResult | undefined;
        return put({ ...cur, ready: true, error: (reason?.reason as { message?: string }) || {}, loadingOld: false, loadingNew: false });
      }
      put({ ...cur, ...readAround(po, pn), ready: true, loadingOld: false, loadingNew: false });
    });
    return () => {
      gen.current++;
      clearTimeout(timer.current);
    };
  }, [of, center, round, put, read]);

  /** side の端の続きを count 件読み足す。 */
  const more = useCallback(
    async (side: Side, count = ZOOM_STEP) => {
      const cur0 = now.current;
      if (!cur0 || !cur0.ready || cur0.error) return;
      const old = side === "old";
      const loading = old ? "loadingOld" : "loadingNew";
      if (!(old ? cur0.older : cur0.newer) || cur0[loading] || Date.now() < (cur0.retry[side] || 0)) return;
      const g = gen.current;
      // 記録のないまま開いた詳細は、押した記録の seq から読む（後で届いた記録も読む）
      const edgeOf = (z: Z) => (!z.events.length ? (old ? z.center + 1 : z.center - 1) : old ? z.events[0]!.seq : z.events[z.events.length - 1]!.seq);
      const edge = edgeOf(cur0);
      put({ ...cur0, [loading]: true });
      let payload: ZoomPage | null = null;
      try {
        payload = await read(old ? { before: edge, limit: count } : { after: edge, oldest_first: true, limit: count });
      } catch {
        // 下で間をおいて呼び直す
      }
      const cur = now.current;
      if (g !== gen.current || !cur) return;
      const still = edgeOf(cur) === edge && (cur.events.length > 0) === (cur0.events.length > 0);
      // 失敗したときと、読んでいる間に反対の端を外したとき（端が変わった）は、ZOOM_RETRY おいてから読み直す
      const wait = !payload || !still;
      if (!payload) filling.current = false;
      const base: Z = { ...cur, [loading]: false, retry: wait ? { ...cur.retry, [side]: Date.now() + ZOOM_RETRY } : cur.retry };
      if (wait) {
        clearTimeout(timer.current);
        timer.current = setTimeout(() => edgesRef.current(), ZOOM_RETRY + 50);
        return put(base);
      }
      const got = readMore(cur.events, payload!);
      // 反対の端は、見ている項目にかからないときだけ外す。画面を埋めている間は外さない（上下を同時に読むので端を変えない）
      const { events, cut } = filling.current ? { events: got.events, cut: false } : trimAt(box.current, got.events, side);
      put({ ...base, events, older: old ? got.more : cur.older || cut, newer: old ? cur.newer || cut : got.more });
    },
    [put, read],
  );

  /**
   * 端に近づいていれば読み足す。画面を埋めている間は、押した項目を真ん中に置いたときに端まで ZOOM_NEAR に足りない高さを、
   * 今の 1 件の平均の高さで割った件数（ZOOM_STEP〜ZOOM_FILL_MAX）だけ読む。両側が足りたか続きがなくなったら、埋め終える。
   */
  const edges = useCallback(() => {
    const el = box.current, cur = now.current;
    if (!el || !cur || !cur.ready || !centered.current) return;
    if (filling.current) {
      // まだ描いていない中身があれば測らない（描いた後にもう一度呼ぶ）
      if (drawn.current !== cur) return;
      const short = shortOf(el, cur.center);
      const need = short && { old: cur.older && short.old > 0 ? short.old : 0, new: cur.newer && short.new > 0 ? short.new : 0 };
      if (!need || cur.error || (!need.old && !need.new && !cur.loadingOld && !cur.loadingNew)) filling.current = false;
      else {
        const list = el.querySelector<HTMLElement>(":scope > ol");
        const n = items(el).length;
        const avg = list && n ? list.offsetHeight / n : 0;
        const count = (h: number) => (avg > 0 ? Math.min(ZOOM_FILL_MAX, Math.max(ZOOM_STEP, Math.ceil(h / avg))) : ZOOM_STEP);
        if (need.old) void more("old", count(need.old));
        if (need.new) void more("new", count(need.new));
        return;
      }
    }
    if (el.scrollTop < ZOOM_NEAR) void more("old");
    if (el.scrollHeight - el.scrollTop - el.clientHeight < ZOOM_NEAR) void more("new");
  }, [more]);
  const edgesRef = useRef(edges);
  edgesRef.current = edges;

  // 描いた後。初めて読んだ分を描いたら押した項目を真ん中に置き、画面を埋め始める。ほかは、覚えた項目を同じ高さに戻す。長いフィールドを測る
  useLayoutEffect(() => {
    const el = box.current, cur = now.current;
    if (!el || !cur || drawn.current === cur) return;
    drawn.current = cur;
    measure(el);
    if (cur.ready && (!centered.current || filling.current)) {
      if (!centered.current) centered.current = filling.current = true;
      const li = centerLi(el, cur.center);
      if (li) el.scrollTop = centerTop(el, li);
      anchor.current = null;
      queueMicrotask(() => edgesRef.current());
      return;
    }
    if (anchor.current) restore(el, anchor.current);
    anchor.current = null;
    if (centered.current) queueMicrotask(() => edgesRef.current());
  });

  // 幅が変わったら（固定した・外した、ウィンドウの幅）と、フォントを読み終えたら、長いフィールドを測り直す
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    let w = el.clientWidth;
    const o = new ResizeObserver(() => {
      if (el.clientWidth === w) return;
      w = el.clientWidth;
      measure(el, true);
    });
    o.observe(el);
    let live = true;
    void document.fonts?.ready.then(() => {
      if (live) measure(el, true);
    });
    return () => {
      live = false;
      o.disconnect();
    };
  }, []);

  /**
   * タイトルのない github・pr の記録を読み直して、den が書き足したタイトルを当てる。読んでいる間は重ねて読まない。
   * 1 つの記録を読み直すのは TITLE_TRIES 回まで（題の入らない PR で読み続けない）。読めなければ EDITS_RETRY の間をおいて読み直す。
   * 呼ぶのは、タイトルのない記録が手元に入ったときと、この人格の記録が届いた知らせのとき。読んでいる間にまだ読み直していない記録が入ったら、読み終えてから読み直す。
   * 1 回の読み直しは EDITS_TIMEOUT で止め（返らなくても、読み直しを止めたままにしない）、閉じたら止める。
   */
  const titles = useCallback(async () => {
    const cur = now.current;
    const seqs = cur && cur.ready && !cur.error ? untitledSeqs(cur.events).filter((s) => (tries.current.get(s) ?? 0) < TITLE_TRIES) : [];
    if (!seqs.length || titling.current) return;
    titling.current = true;
    const g = gen.current;
    let ok = false;
    const stop = new AbortController();
    titleStop.current = stop;
    const limit = setTimeout(() => stop.abort(), EDITS_TIMEOUT);
    try {
      // 題のない記録の一番新しいものまで、ZOOM_FILL_MAX 件ずつ読む。回数を数えるのは、返事が届いた範囲の記録だけ
      const last = Math.max(...seqs);
      const got: Rec[] = [];
      let after = Math.min(...seqs) - 1;
      let end = -Infinity;
      for (;;) {
        const page = await read({ after, oldest_first: true, limit: ZOOM_FILL_MAX }, stop.signal);
        if (g !== gen.current || !page) break;
        const rows = (Array.isArray(page.events) ? (page.events as Rec[]) : []).filter(isEvent);
        got.push(...rows);
        const tail = rows[rows.length - 1];
        if (page.events_more !== true || !tail) {
          end = Infinity;
          ok = true;
          break;
        }
        end = tail.seq;
        if (end >= last) {
          ok = true;
          break;
        }
        after = end;
      }
      for (const s of seqs) if (s <= end) tries.current.set(s, (tries.current.get(s) ?? 0) + 1);
      const back = now.current;
      if (g !== gen.current || !back || !got.length) return;
      const events = patchTitles(back.events, got) as Rec[] | null;
      if (events) put({ ...back, events });
    } catch {
      // 下で間をおいて読み直す
    } finally {
      clearTimeout(limit);
      if (titleStop.current === stop) titleStop.current = null;
      titling.current = false;
      clearTimeout(titleTimer.current);
      if (ok) {
        titleFails.current = 0;
        // 読んでいる間に入った、まだ読み直していない題のない記録を読む
        const now2 = now.current;
        if (g === gen.current && now2?.ready && untitledSeqs(now2.events).some((s) => !tries.current.has(s))) queueMicrotask(() => void titlesRef.current());
      } else if (g === gen.current && titleFails.current < EDITS_RETRY.length) {
        // 読めなかったか、時間の上限で止めた
        titleTimer.current = setTimeout(() => void titlesRef.current(), EDITS_RETRY[titleFails.current++]);
      }
    }
  }, [put, read]);
  const titlesRef = useRef(titles);
  titlesRef.current = titles;
  // 閉じたら（記録を替えたら作り直すので、それも）、題の読み直しを止める
  useEffect(
    () => () => {
      clearTimeout(titleTimer.current);
      titleStop.current?.abort();
    },
    [],
  );
  // タイトルのない記録が手元に入ったら、読み直す（まだ読み直していない記録だけ）
  const untitledKey = z && z.ready && !z.error ? untitledSeqs(z.events).filter((s) => !tries.current.has(s)).join(",") : "";
  useEffect(() => {
    if (untitledKey) void titlesRef.current();
  }, [untitledKey]);

  /** この人格の記録が届いた。下の端に続きがあることにして、近くにいれば読み、タイトルのない記録を読み直す。events は当てた後の記録。 */
  const arrived = useCallback(
    (cur: Z, events: Rec[]) => {
      put({ ...cur, events, newer: true });
      queueMicrotask(() => edgesRef.current());
      void titlesRef.current();
    },
    [put],
  );
  /** 詳細の人格のリポジトリ。 */
  const repoOfZ = who.byId(of)?.repo ?? of.split("--")[0]!;
  const repoRef = useRef(repoOfZ);
  const homeRef = useRef(home);
  homeRef.current = home;
  repoRef.current = repoOfZ;
  /** 手元の一番新しい記録の seq（記録がなければ、押した記録の手前）。 */
  const lastOf = (z: Z) => z.events[z.events.length - 1]?.seq ?? z.center - 1;

  // 記録が変わった知らせ（stream.ts の onRecords）。repo はリポジトリの記録の差分で、届き方・要約・フラグ・タイトルの書き換え（updated・edits）を当て、
  // この人格の新しい記録があれば下の端を読む。つなぎ直したら、間に届いた分を読む。
  // home はここでは見ず、読み直したホームの記録（下の effect）で見る
  useEffect(
    () =>
      onRecords((note) => {
        const cur = now.current;
        if (!cur || !cur.ready || cur.error) return;
        if (note.type === "reopen") return arrived(cur, cur.events);
        if (note.type !== "repo" || note.repo !== repoRef.current) return;
        const c = (note.data ?? {}) as { after?: number | null; events?: unknown; updated?: unknown; edits?: unknown };
        const held = patchRecords(cur.events, arr(c.updated)) as Rec[];
        const events = (patchEdits(held, c.edits) as Rec[] | null) ?? held;
        const last = lastOf(cur);
        const mine = (arr(c.events) as Rec[]).filter((e) => isEvent(e) && e.seq > last && belongs(e, cur.of));
        if (c.after === null || mine.length) return arrived(cur, events);
        if (events !== cur.events) put({ ...cur, events });
      }),
    [put, arrived],
  );

  // 読み直したホームの記録（タイムラインとイシューのログ。SSE の home の通知で読み直す）から、後から書き換わるフィールド（HOME_FIELDS）を当てる。
  // ホームの画面では、この人格の、手元より新しい記録があれば、下の端を読む（同じ記録では 1 回だけ。リポジトリの画面では repo の通知で見る）
  useEffect(
    () =>
      client.getQueryCache().subscribe((ev) => {
        if (ev.type !== "updated" || ev.action.type !== "success" || ev.query.queryKey[0] !== "home") return;
        const got = (ev.query.state.data as { events?: unknown } | undefined)?.events;
        const cur = now.current;
        if (!Array.isArray(got) || !cur || !cur.ready || cur.error) return;
        const events = patchRecords(cur.events, (got as Rec[]).map(homeFields)) as Rec[];
        const repo = repoRef.current;
        let top = -Infinity;
        if (homeRef.current) for (const e of got as Rec[]) if (isEvent(e) && belongsHome(e, cur.of, repo)) top = Math.max(top, e.seq);
        if (top > Math.max(lastOf(cur), homeSeen.current)) {
          homeSeen.current = top;
          return arrived(cur, events);
        }
        if (events !== cur.events) put({ ...cur, events });
      }),
    [client, put, arrived],
  );

  /** 人がスクロールの操作を始めた。画面を埋めている間なら、埋め終えて、見えている項目で位置を保つ。 */
  const touched = () => {
    filling.current = false;
  };
  /** フィールドの全文を開く・閉じる。開いたら、画面を埋めるのを終える（開いたフィールドを押した項目の位置へ戻さない）。 */
  const toggle = (id: string) => {
    const cur = now.current;
    if (!cur) return;
    filling.current = false;
    const open = new Set(cur.open);
    if (open.has(id)) open.delete(id);
    else open.add(id);
    put({ ...cur, open });
  };

  // コピーした直後の 2 秒はチェックにする
  const copiedTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(copiedTimer.current), []);
  const copy = (id: string, command: string) => {
    const done = () => {
      clearTimeout(copiedTimer.current);
      setCopied(id);
      copiedTimer.current = setTimeout(() => setCopied((c) => (c === id ? null : c)), 2000);
    };
    const failed = () => toast("コマンドをコピーできませんでした");
    try {
      navigator.clipboard.writeText(command).then(done, failed);
    } catch {
      failed();
    }
  };
  /** 「解説」を押した。den に explain_command で頼む（頼むのは記録の seq だけ。コマンドは den が記録から引く）。頼めなければ知らせる。リンクはそのままブラウザが開く。 */
  const explain = (seq: number) => {
    port.call("explain_command", { persona: of, seq }).catch((error: unknown) => toast(failedText(error, "サポートへの解説の依頼")));
  };

  const build = useMemo(() => (z && z.ready && !z.error ? zoomBuild(z.events, Date.now()) : null), [z]);
  const support = who.all.find((p) => p.repo === SUPPORT_REPO) ?? null;
  const self = who.byId(of);
  const canExplain = !!support && of !== support.id && self?.repo !== SUPPORT_REPO;
  const ctx: ItemCtx = { z: z!, build: build!, who, of, copied, toggle, copy, explain, support: canExplain ? support : null };

  let body: ReactNode;
  if (!z || !z.ready) body = <Loading text="読み込んでいます" />;
  else if (z.error) {
    body = (
      <div className={styles.empty}>
        <p className={styles.none}>{`読み込めませんでした。${z.error.message || ""}`}</p>
        <Button small onPress={() => setRound((n) => n + 1)} data-zoom-retry="">
          読み直す
        </Button>
      </div>
    );
  } else if (!build!.items.length) body = <p className={`${styles.none} ${styles.empty}`}>記録はありません</p>;
  else {
    const sel = zoomTarget(build!, z.center) as number | null;
    body = (
      <>
        {z.loadingOld ? <Loading text="前を読み込んでいます" /> : null}
        <ol className={styles.tl}>
          {build!.items.map((it: Item) => (
            <ZoomItem key={it.key} it={it} sel={sel} ctx={ctx} />
          ))}
        </ol>
        {z.loadingNew ? <Loading text="続きを読み込んでいます" /> : null}
      </>
    );
  }
  return (
    <div
      ref={box}
      className={styles.scroll}
      id="zoomScroll"
      data-testid="zoom"
      onScroll={() => edges()}
      onWheel={touched}
      onTouchStart={touched}
      onPointerDown={touched}
      onKeyDown={touched}
      onClick={(e) => {
        // 切ったフィールドと開いたフィールドは、どこを押しても全文を開く・閉じる（字をなぞって選んだ後の click と、リンクとボタンでは開閉しない）
        const blk = (e.target as Element).closest<HTMLElement>("[data-zexp]");
        if (!blk || (e.target as Element).closest("a, button") || (!blk.dataset.over && blk.dataset.open === undefined)) return;
        const picked = window.getSelection();
        if (picked && !picked.isCollapsed && blk.contains(picked.anchorNode)) return;
        toggle(blk.dataset.zexp!);
      }}
    >
      {body}
    </div>
  );
}

/** 読み込み中の行。 */
function Loading({ text }: { text: string }) {
  return (
    <div className={styles.load} role="status">
      <Spin />
      {text}
    </div>
  );
}

type ItemCtx = {
  z: Z;
  build: Build;
  who: People;
  of: string;
  copied: string | null;
  toggle: (id: string) => void;
  copy: (id: string, command: string) => void;
  explain: (seq: number) => void;
  /** 「解説」を頼むサポート。出さないときは null。 */
  support: { session_url?: string | null } | null;
};

/** 並びの 1 項目。日付の区切り、ブランチのバー、記録か会話。 */
function ZoomItem({ it, sel, ctx }: { it: Item; sel: number | null; ctx: ItemCtx }) {
  if (it.kind === "day") return <li className={styles.day} data-k={it.key}>{it.label}</li>;
  if (it.kind === "branch") {
    return (
      <li className={styles.branch} data-k={it.key}>
        <TagIcon tag="github" />
        <span>{branchLabel(it.branch) as string}</span>
      </li>
    );
  }
  const { z, build, who, of } = ctx;
  const e = it.e as Rec;
  const group = itemEvents(it) as Rec[];
  // 1 つのコマンドからできた記録をまとめた項目。見出しを記録の数だけ並べ、それぞれの見出しの字とコマンドの対応する部分を同じ色にする
  const many = group.length > 1;
  const parts = many ? (partColors(group) as { spans: { from: number; to: number; color: number }[]; colors: Map<number, number> }) : null;
  const tags = knownTags(e);
  const talk = e.kind === "talk" || tags.includes("talk");
  const danger = !many && tags.includes("danger");
  // 文の中の番号と、issue・PR の記録の ↗ は den の中のページへのリンク。番号だけのものは詳細の人格のリポジトリ
  const persona = e.persona ?? of;
  const blocks: ReactNode[] = [];
  if (e.kind === "blocked" || typeof e.reason === "string" || typeof e.reason_code === "string") {
    const why = (e.reason || e.category) as string | undefined;
    if (why) blocks.push(<p key="why" className={styles.why}>{why}</p>);
  }
  // 人格が打った Bash のコマンドのフィールドには、右上にコピーを置き、下の段に「🛟 解説 ↗」を置く
  const command = typeof e.command === "string" && e.command ? e.command : null;
  const bash = e.tool === "Bash" && !!command;
  if (command) blocks.push(<Block key="c" ctx={ctx} id={`${e.seq}:c`} kind="code" crit={danger} copy={bash ? command : null}>{parts ? <PartText command={command} spans={parts.spans} /> : command}</Block>);
  // ツールの主な入力は、コマンドと同じフィールドに出す
  if (typeof e.input === "string" && e.input) blocks.push(<Block key="i" ctx={ctx} id={`${e.seq}:i`} kind="code">{e.input}</Block>);
  // record_findings で記録した指摘
  const findings = (Array.isArray(e.findings) ? e.findings : []).filter((f): f is { ref: string; summary: string } => !!f && typeof f.ref === "string" && typeof f.summary === "string");
  if (findings.length) blocks.push(<Findings key="f" z={z} id={`${e.seq}:f`} findings={findings} toggle={ctx.toggle} />);
  if (talk && typeof e.body === "string" && e.body) blocks.push(<Block key="b" ctx={ctx} id={`${e.seq}:b`} kind="body"><Linked text={e.body} persona={persona} who={who} /></Block>);
  // サブエージェントの結果は、要約の全文を本文のフィールドに出す（要約を作っている間は点を明滅させる）
  if (isReturned(e)) blocks.push(<Block key="r" ctx={ctx} id={`${e.seq}:r`} kind="body">{typeof e.summary === "string" ? <Linked text={e.summary} persona={persona} who={who} /> : <Dots />}</Block>);
  const meta = metaParts(e).map((x, i) => (
    <span key={i}>
      {i ? " · " : ""}
      {typeof x === "string" ? x : <code>{x.code}</code>}
    </span>
  ));
  const ask = bash && ctx.support ? <Explain seq={e.seq} url={ctx.support.session_url} onPress={ctx.explain} /> : null;
  // 時刻は見出しの右端（↗ の左）。見出しがいくつかあれば、1 つ目の行だけに出す
  const time = <span className={styles.time}>{clockOf(e.at) as string}</span>;
  const heads = talk ? (
    <div className={styles.hd}>
      <TalkTitle e={e} noticed={(build.notices.get(e.seq) as string | undefined) ?? null} who={who} of={of} />
      {time}
      <ExtLink target={who.extTarget(e, persona)} className={styles.ext} />
    </div>
  ) : (
    group.map((x, i) => <Head key={x.seq} e={x} persona={persona} who={who} time={i ? null : time} many={many} color={parts ? parts.colors.get(x.seq) : undefined} />)
  );
  const picked = group.some((x) => x.seq === sel);
  return (
    <li
      className={styles.item}
      data-zi=""
      data-k={it.key}
      data-seq={e.seq}
      data-seqs={many ? group.map((x) => x.seq).join(" ") : undefined}
      data-sel={picked || undefined}
      data-danger={danger || undefined}
      data-ask={ask ? "" : undefined}
      aria-current={picked || undefined}
    >
      {heads}
      {blocks}
      {ask ? (
        <div className={`${styles.meta} ${styles.ask}`}>
          <p>{meta}</p>
          {ask}
        </div>
      ) : meta.length ? (
        <p className={styles.meta}>{meta}</p>
      ) : null}
    </li>
  );
}

/**
 * 会話でない記録の見出し（タグのアイコンと文、github・pr のタイトル、時刻、↗）。
 * まとめた項目（many）では見出しごとに危険の色を付け、color があれば文をその色でハイライトする（コマンドの対応する部分と同じ色）。
 */
function Head({ e, persona, who, time, many, color }: { e: Rec; persona: string; who: People; time: ReactNode; many: boolean; color: number | undefined }) {
  const tags = knownTags(e);
  const text = e.kind === "web" ? (webTitle(e.text ?? "") as string) : <Linked text={e.text} persona={persona} who={who} />;
  const head = <span className={styles.ttl}>{color === undefined ? text : <span className={styles.part} data-c={color}>{text}</span>}</span>;
  // github・pr の記録のタイトルは、見出しのすぐ下に出す（字の左端は見出しの字に揃える）。タイトルがまだなければ出さない
  const title = (e.kind === "github" || e.kind === "pr") && typeof e.title === "string" && e.title ? e.title : "";
  return (
    <div className={styles.hd} data-danger={(many && tags.includes("danger")) || undefined}>
      {typeof e.agent === "string" ? <SubagentMark /> : null}
      <TagIcons tags={tags} />
      {title ? (
        <span className={styles.hw}>
          {head}
          <span className={styles.sub}>
            <Linked text={title} persona={persona} who={who} />
          </span>
        </span>
      ) : (
        head
      )}
      {time}
      <ExtLink target={who.extTarget(e, persona)} className={styles.ext} />
    </div>
  );
}

/** コマンドの全文のうち、記録を検出した部分（spans）を、その記録の見出しと同じ色でハイライトする。 */
function PartText({ command, spans }: { command: string; spans: { from: number; to: number; color: number }[] }) {
  const out: ReactNode[] = [];
  let at = 0;
  for (const s of spans) {
    if (s.from > at) out.push(command.slice(at, s.from));
    out.push(
      <span key={s.from} className={styles.part} data-c={s.color}>
        {command.slice(s.from, s.to)}
      </span>,
    );
    at = s.to;
  }
  if (at < command.length) out.push(command.slice(at));
  return <>{out}</>;
}

/**
 * 会話の見出し。相手の絵文字と名前だけ。送ったものは前に返信の矢印、届かなかったものは名前の後に「届かず」。
 * メッセージの記録は詳細の人格から見た向きと相手、事実の記録はその記録の向きと相手。届き方はメッセージの記録が持つ status、なければ noticed。
 */
function TalkTitle({ e, noticed, who, of }: { e: Rec; noticed: string | null; who: People; of: string }) {
  const message = isTalkMessage(e);
  const sent = message ? e.from_persona === of : e.direction === "sent";
  const peer = (message ? ((sent ? e.to_persona : e.from_persona) as string | null | undefined) : e.peer) ?? null;
  const label = message ? { peer, peer_name: (sent ? e.to_name : e.from_name) ?? null } : e;
  const { emoji, name } = peerLabel(label, peer ? who.byId(peer) : null) as { emoji: string; name: string };
  const status = sent ? (talkStatus(e, ((message ? e.status : null) as string | null) ?? noticed ?? null) as string | null) : null;
  const miss = status === "undelivered" ? "届かず" : status === "refused" ? "断られた" : "";
  return (
    <span className={`${styles.ttl} ${styles.talk}`}>
      {sent ? (
        <span className={styles.rep} role="img" aria-label="送った">
          <ReplyIcon />
        </span>
      ) : null}
      <PersonaLink id={peer} who={who} className={styles.who}>
        <span aria-hidden="true">{emoji}</span>
        <span>{name}</span>
      </PersonaLink>
      {miss ? <span className={styles.miss}>{miss}</span> : null}
    </span>
  );
}

/**
 * コマンドか会話の本文のフィールド。8 行を超えたら切り、下端の中央に全文を開くボタンを重ねる。押すとその場で全文を開く（もう一度押すと閉じる）。
 * copy（コマンド）があれば、右上にアイコンだけのコピーのボタンを置く（コピーした直後の 2 秒はチェック）。
 */
function Block({ ctx, id, kind, crit = false, copy = null, children }: { ctx: ItemCtx; id: string; kind: "code" | "body"; crit?: boolean; copy?: string | null; children: ReactNode }) {
  const open = ctx.z.open.has(id);
  const copied = !!copy && ctx.copied === id;
  return (
    <div className={styles.blk} data-kind={kind} data-crit={crit || undefined} data-open={open || undefined} data-copy={copy ? "" : undefined} data-clamp="" data-zexp={id}>
      <div className={styles.in}>{children}</div>
      {copy ? (
        <button type="button" className={styles.copy} data-ok={copied || undefined} aria-label={copied ? "コピーしました" : "コピー"} onClick={() => ctx.copy(id, copy)}>
          {copied ? <CheckIcon /> : <CopyIcon />}
        </button>
      ) : null}
      <button type="button" className={styles.more} aria-label="全文表示" onClick={() => ctx.toggle(id)}>
        <ChevronIcon />
      </button>
    </div>
  );
}

/** 記録した指摘のフィールド。1 件 1 行。FINDINGS_FOLD 件を超える回は FINDINGS_FOLD 件まで出し、全文表示のボタンを置く（押すと全件）。 */
function Findings({ z, id, findings, toggle }: { z: Z; id: string; findings: { ref: string; summary: string }[]; toggle: (id: string) => void }) {
  const many = findings.length > FINDINGS_FOLD;
  const open = z.open.has(id);
  const rows = many && !open ? findings.slice(0, FINDINGS_FOLD) : findings;
  return (
    <div className={styles.blk} data-kind="findings" data-open={open || undefined} data-over={many ? "1" : undefined} data-zexp={id}>
      <div className={styles.in}>
        <ol className={styles.fd}>
          {rows.map((f, i) => {
            const cut = f.ref.lastIndexOf("-");
            return (
              // 同じ ref の指摘が 2 件あっても別の項目にする
              <li key={`${i}:${f.ref}`}>
                <span className={styles.frf}>
                  {f.ref.slice(0, cut + 1)}
                  <b>{f.ref.slice(cut + 1)}</b>
                </span>
                <span className={styles.fs}>{f.summary}</span>
              </li>
            );
          })}
        </ol>
      </div>
      {many ? (
        <button type="button" className={styles.more} aria-label="全文表示" onClick={() => toggle(id)}>
          <ChevronIcon />
        </button>
      ) : null}
    </div>
  );
}

/**
 * 下の段の「🛟 解説 ↗」。サポートのセッションへの本物のリンクにし、押したら（中ボタンも）explain_command で頼む。
 * まだ一度も動いておらず session_url がなければボタンにし、押すと頼み、サポートの紹介のダイアログを開いてオンになるのを待つ（support-data.ts。den が頼みを受けてオンにするので、turn_on は送らない）。見た目は押しても変わらず、何度でも押せる。
 */
function Explain({ seq, url, onPress }: { seq: number; url?: string | null; onPress: (seq: number) => void }) {
  const support = useSupportCtl();
  const body = (
    <>
      <span className={styles.supe} aria-hidden="true">
        🛟
      </span>
      解説
      <span className={styles.exx}>
        <ExtIcon />
      </span>
    </>
  );
  const href = typeof url === "string" && /^https?:\/\//i.test(url) ? url : null;
  return href ? (
    <a className={styles.explain} href={href} target="_blank" rel="noopener" data-explain={seq} aria-label="サポートに解説を頼む" onClick={() => onPress(seq)} onAuxClick={(e) => e.button === 1 && onPress(seq)}>
      {body}
    </a>
  ) : (
    <button type="button" className={styles.explain} data-explain={seq} aria-haspopup="dialog" aria-label="サポートに解説を頼む" onClick={() => { support?.open({ start: true, send: false }); onPress(seq); }}>
      {body}
    </button>
  );
}
