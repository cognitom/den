// コンソールのホーム。人格をまたいだタイムラインと、対応中と直近に閉じた issue の列。
// - 列を並べる幅では、タイムライン（460px）と issue の列（330px）を横に並べ、画面の幅にはそろえずに横にスクロールする。バー（ホーム、オンラインの数、絞り込み）はタイムラインの列だけに付け、
//   絞り込みはタイムラインにだけ効く。issue の列には、その issue の見出しのバーを付ける。
// - 1 列では、タイムラインと issue の列を画面の幅で横に並べ、左右に払うか下のタブで替える（HomeTabs）。払う動きと列の吸着はブラウザに任せ（scroll-snap）、止まった列を選ぶ。
// - タイムラインの下端の近くまで来たら（スクロールできない高さなら描いた後すぐ）、古い記録を読み足す。一番上を離れている間に届いた記録は「新しい記録 n」のバッジで知らせる。
// - 質問・承認・連絡のカードは、その場で答え・取り下げ・片付けられる（home-data.ts の useQuestionSend）。
import { type ReactNode, type UIEvent, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Button } from "react-aria-components";
import type { PersonaList, Rec, WorkingIssue } from "./den.ts";
import { useQuestions, useTimeline, useHomeIssues } from "./home-data.ts";
import { type Item, TAG_ORDER, allGreenOf, freshCount, issueKey, mergeOn, people, shownQuestions, timelineItems } from "./home-model.ts";
import { BoldCheckIcon, IssueIcon, KeyIcon, type Tag, TagIcon, UpIcon } from "./icons.tsx";
import { useMergeSending, useMergeStep } from "./work-data.ts";
import { IssueBody, IssueHead, IssueMark, issueLabel } from "./IssueColumn.tsx";
import { Card } from "./Card.tsx";
import { FeedFilter } from "./FeedFilter.tsx";
import { Head, TabBar, useShell } from "./Shell.tsx";
import { HomeContext, type HomeCtx, Timeline, useAsk } from "./Timeline.tsx";
import { useRecord } from "./Record.tsx";
import { StopBands } from "./StopBand.tsx";
import { toast } from "./Toast.tsx";
import { useDrift, useTouching } from "./touch.ts";
import styles from "./Home.module.css";

/** 1 列の下のタブのタイムラインの鍵。issue の列の鍵は issueKey。 */
export const TIMELINE = "timeline";
/** タイムラインの下端からこの距離まで来たら、続きを読む。 */
const OLDER_AT = 600;
/** 一番上とみなす位置（倍率の丸めの分だけ許す）。 */
const AT_TOP = 0.5;
/** 読み足しに失敗したときに読み直すまでの間（ms）。撮影では window.DEN_HOME_OLDER_RETRY で短くする。 */
const olderRetry = () => Number((window as { DEN_HOME_OLDER_RETRY?: number }).DEN_HOME_OLDER_RETRY) || 5e3;
/** 横の動きが止まったとみなす間（ms）。 */
const SLIDE = 150;

export type HomeProps = {
  list: PersonaList | undefined;
  /** den につながっているか（変化の通知がつながっている）。 */
  linked: boolean;
  /** 1 列で見せる列の鍵と、その替え方。 */
  tab: string;
  setTab: (key: string) => void;
};

/** 記録がないときの並び（毎回作らない）。 */
const NONE: Rec[] = [];

/** 1 列で見せる列。選んだ issue がもう並びになければタイムライン。 */
export const tabNow = (tab: string, issues: WorkingIssue[] | undefined) => (tab !== TIMELINE && issues?.some((i) => issueKey(i) === tab) ? tab : TIMELINE);

export function Home({ list, linked, tab, setTab }: HomeProps) {
  const record = useRecord();
  const { layout } = useShell();
  const personas = list?.personas;
  const who = useMemo(() => people(personas ?? []), [personas]);
  const timeline = useTimeline();
  const working = useHomeIssues();
  const questions = useQuestions(list);
  const [tags, setTags] = useState<Tag[]>(TAG_ORDER);

  const ask = useAsk(linked);
  // issue の列のマージ権のスイッチ。押した値を先に出し、失敗したら den の値に戻して知らせる
  const merge = useMergeStep(toast);
  // 記録の行と吹き出しを押すと、記録の詳細を開く（Record.tsx）。詳細に出している行に色を付ける
  const ctx: HomeCtx = { who, onOpen: record.open, picked: record.at, ask, merge };

  // タイムラインの項目。人格の一覧にいない人格の記録と質問は外す（一覧がまだ届いていなければ外さない）
  const events = timeline.data?.events ?? NONE;
  const more = !!timeline.data?.more;
  const since = more && events.length ? events[events.length - 1]!.at : -Infinity;
  const shown = useRef(new Set<string>()).current;
  const qs = useMemo(() => shownQuestions(questions.data ?? [], since, shown), [questions.data, since, shown]);
  const today = new Date().toDateString();
  const items = useMemo(() => {
    const known = (id: string | null | undefined) => !personas || (!!id && personas.some((p) => p.id === id));
    return timelineItems(events, qs, tags, known);
    // 日が替わったら作り直す（一番上の項目が今日のものでなくなると、その上に点線を入れる）
  }, [events, qs, tags, personas, today]);
  const issues = working.data;
  // 1 列で選んでいた issue が並びから外れたら、タイムラインを選び直す（その issue が戻っても、その列へ飛ばない）
  useEffect(() => {
    if (issues && tabNow(tab, issues) !== tab) setTab(TIMELINE);
  }, [issues, tab, setTab]);

  // ---------- 古い記録の読み足し ----------
  const tlRef = useRef<HTMLDivElement | null>(null);
  const [retryAt, setRetryAt] = useState(0);
  const older = useCallback(() => {
    // 新しい端を読んでいる間は読み足さない
    if (!tags.length || !more || timeline.isFetching || timeline.olderBusy || Date.now() < retryAt) return;
    void timeline.older().then((ok) => {
      if (ok === false) setRetryAt(Date.now() + olderRetry());
    });
  }, [tags.length, more, timeline, retryAt]);
  // 待ちが明けたら、もう一度確かめる
  useEffect(() => {
    if (!retryAt) return;
    const t = setTimeout(() => setRetryAt(0), Math.max(0, retryAt - Date.now()) + 10);
    return () => clearTimeout(t);
  }, [retryAt]);
  // 描いたタイムラインがスクロールできない高さで、続きがあれば読み足す
  useLayoutEffect(() => {
    const el = tlRef.current;
    if (el && el.scrollHeight - el.clientHeight < OLDER_AT) older();
  });

  // ---------- 新しい記録のバッジ ----------
  // 一番上にいる間は、一番新しい記録を起点にする。離れている間に届いた記録を数える
  const [seen, setSeen] = useState<number | null>(null);
  const newest = events.length ? events[0]!.seq : 0;
  useLayoutEffect(() => {
    const el = tlRef.current;
    if (timeline.data && (!el || el.scrollTop <= AT_TOP) && seen !== newest) setSeen(newest);
  });
  const fresh = seen === null ? 0 : freshCount(items, seen);
  const onTimelineScroll = (e: UIEvent<HTMLDivElement>) => {
    const el = e.currentTarget;
    if (el.scrollTop <= AT_TOP && seen !== newest) setSeen(newest);
    if (el.scrollHeight - el.scrollTop - el.clientHeight < OLDER_AT) older();
  };
  const toTop = () => tlRef.current?.scrollTo({ top: 0, behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });

  const body = timelineBody(timeline, items, events.length, more);
  const freshPill = fresh > 0 ? <FreshPill n={fresh} onPress={toTop} /> : null;
  const online = (personas ?? []).filter((p) => p.state === "online").length;
  const band = (primary: boolean) => (
    <Head title="ホーム" live={primary} plain={!primary} testId={primary ? "head" : "home-head"} column={layout.wide ? "list" : undefined}>
      <span className={styles.live} title={`オンラインの人格 ${online}`}>
        <i aria-hidden="true" />
        {`オンライン ${online}`}
      </span>
      <span className={styles.pickwrap}>
        <FeedFilter tags={tags} onChange={setTags} id={primary ? "feedPick" : undefined} />
      </span>
    </Head>
  );
  const failed = working.data === undefined && working.isError;
  const failText = `対応中の issue を読み込めませんでした。${(working.error as { message?: string } | null)?.message ?? ""}`;

  let view: ReactNode;
  if (layout.wide) {
    view = (
      <div className={styles.cols} data-testid="home-cols">
        <section className={`${styles.col} ${styles.tl}`} aria-label="タイムライン">
          {band(true)}
          <StopBands list={list} />
          {freshPill}
          <Card scroll className={styles.scroll} data-testid="home-timeline">
            <div ref={tlRef} className={styles.scrollIn} onScroll={onTimelineScroll} data-testid="home-tl">
              {body}
            </div>
          </Card>
        </section>
        {(issues ?? []).map((i) => (
          <section key={issueKey(i)} className={`${styles.col} ${styles.iss}`} aria-label={issueLabel(i, who)}>
            <div className={styles.hib}>
              <IssueHead i={i} />
            </div>
            <Card scroll className={styles.scroll}>
              <div className={styles.scrollIn}>
                <IssueBody i={i} />
              </div>
            </Card>
          </section>
        ))}
        {failed ? (
          <section className={`${styles.col} ${styles.iss}`} aria-label="対応中の issue">
            <div className={styles.hib}>
              <span className={styles.failic} aria-hidden="true">
                <IssueIcon />
              </span>
              <span>対応中の issue</span>
            </div>
            <Card scroll className={styles.scroll}>
              <p className={styles.none} role="status">
                {failText}
              </p>
            </Card>
          </section>
        ) : null}
      </div>
    );
  } else {
    const now = tabNow(tab, issues);
    view = (
      <OneColumn tab={now} setTab={setTab} keys={[TIMELINE, ...(issues ?? []).map(issueKey)]}>
        <section className={styles.sec} data-home-pane={TIMELINE} id={paneId(TIMELINE)} role="tabpanel" aria-label="タイムライン">
          {band(now === TIMELINE)}
          <StopBands list={list} />
          {freshPill}
          <Card shape="top" scroll className={styles.scroll}>
            <div ref={tlRef} className={`${styles.scrollIn} ${styles.oneIn}`} onScroll={onTimelineScroll} data-testid="home-tl">
              {body}
            </div>
          </Card>
        </section>
        {(issues ?? []).map((i) => (
          <section key={issueKey(i)} className={styles.sec} data-home-pane={issueKey(i)} id={paneId(issueKey(i))} role="tabpanel" aria-label={issueLabel(i, who)}>
            <Head title={<span className={styles.issuetitle}><IssueHead i={i} /></span>} live={now === issueKey(i)} plain={now !== issueKey(i)} testId={now === issueKey(i) ? "head" : "home-head"} />
            <Card shape="top" scroll className={styles.scroll}>
              <div className={`${styles.scrollIn} ${styles.oneIn}`}>
                <IssueBody i={i} />
              </div>
            </Card>
          </section>
        ))}
      </OneColumn>
    );
  }
  return <HomeContext.Provider value={ctx}>{view}</HomeContext.Provider>;
}

/** 1 列の列の要素の id（下のタブの aria-controls）。 */
export const paneId = (key: string) => `hpane-${key}`;

/** タイムラインの中身。読み込み中、読めなかった理由、記録のないとき、並び。続きがあれば下に読み込み中の行。 */
function timelineBody(timeline: ReturnType<typeof useTimeline>, items: Item[], count: number, more: boolean): ReactNode {
  if (!timeline.data) {
    return <p className={styles.none}>{timeline.isError ? `読み込めませんでした。${(timeline.error as { message?: string } | null)?.message ?? ""}` : "読み込み中…"}</p>;
  }
  if (!items.length) return <p className={styles.none}>{count ? "選んだタグの記録はありません" : "人格の動きはまだありません。"}</p>;
  return (
    <>
      <Timeline items={items} flush />
      {more ? <p className={`${styles.none} ${styles.more}`} data-testid="home-more">{timeline.olderBusy ? "読み込み中…" : ""}</p> : null}
    </>
  );
}

/** 「↑ 新しい記録 n」。バー（緊急停止中の帯があれば帯）のすぐ下、列の中央に重ねる。押すと一番上へ移る。 */
function FreshPill({ n, onPress }: { n: number; onPress: () => void }) {
  return (
    <div className={styles.fresh}>
      <Button className={styles.pill} onPress={onPress} aria-label={`新しい記録 ${n} 件。一番上へ移る`}>
        <UpIcon />
        <span>
          新しい記録 <span className={styles.pn}>{n}</span>
        </span>
      </Button>
    </div>
  );
}

/**
 * 1 列の列の並び。列を画面の幅で横に並べ、横にスクロールして替える。止まった列を選び（setTab）、選んだ列がスクロールのほかで替わったら（下のタブ）、その列へ横に動かす。
 * 幅が変わったときと、初めて描いたときは、動かさずに合わせる。
 */
function OneColumn({ tab, setTab, keys, children }: { tab: string; setTab: (key: string) => void; keys: string[]; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const aligned = useRef<{ w: number; key: string } | null>(null);
  const stop = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const going = useRef<string | null>(null);
  // 指を置いたときに選んでいた列。払っている間に列の並びが替わっても、この列から何列動いたかで止まった列を引く
  const start = useRef<string | null>(null);
  // 触れている間の印（touch.ts）。指を置いている間は列に合わせ直さず、止まった列も選ばない。指を離したら、止まるのを待って選ぶ
  const touching = useTouching(() => waitStop());
  const drift = useDrift();
  const step = (el: HTMLElement) => el.clientWidth + (parseFloat(getComputedStyle(el).columnGap) || 0);
  const leftOf = (el: HTMLElement, key: string) => {
    const pane = [...el.children].find((c) => (c as HTMLElement).dataset.homePane === key) as HTMLElement | undefined;
    return pane ? pane.offsetLeft - (el.firstElementChild as HTMLElement).offsetLeft : null;
  };
  // 選んだ列に合わせる。選んだ列が替わったら横に動かし、幅が変わったとき・初めては動かさずに合わせる
  const keep = useCallback(() => {
    const el = ref.current;
    if (!el || !el.clientWidth) return;
    const left = leftOf(el, tab);
    if (left === null) return;
    const was = aligned.current;
    aligned.current = { w: el.clientWidth, key: tab };
    if (Math.abs(el.scrollLeft - left) < 1 || going.current === tab || touching.on) return;
    const slide = !!was && was.w === el.clientWidth && was.key !== tab && !matchMedia("(prefers-reduced-motion: reduce)").matches;
    going.current = slide ? tab : null;
    // コードが動かす（下のタブなど）ので、指を置いたときの列から数えるのはやめ、指を離したときの止まりの待ちも捨てる（動き始める前に鳴ると、動き始めの位置で選ぶ）
    start.current = null;
    clearTimeout(stop.current);
    el.scrollTo({ left, behavior: slide ? "smooth" : "instant" });
  }, [tab, touching]);
  useLayoutEffect(keep, [keep, keys.join()]);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const o = new ResizeObserver(() => keep());
    o.observe(el);
    return () => o.disconnect();
  }, [keep]);
  // 止まるのを待つ間に描き直しても、今の値で選ぶ
  const latest = useRef({ tab, keys, setTab, keep });
  latest.current = { tab, keys, setTab, keep };
  /**
   * 横のスクロールが止まった。指を置いている間は何もしない（指を離したら呼び直す）。
   * 指で払ったときは、指を置いたときの列から 1 列までの隣を選ぶ。選んだ列のままなら、その列に合わせ直す（指を置いている間に列の並びが替わったときも、帯と下のタブをそろえる）。
   * 指を置いたときの列は、指を離した後の 1 回の止まりでだけ使う。
   */
  const stopped = () => {
    if (touching.on) return;
    const el = ref.current, now = latest.current;
    const from = start.current;
    start.current = null;
    if (!el || el.clientWidth !== aligned.current?.w) return;
    going.current = null;
    const w = step(el) || 1;
    const fromLeft = from === null ? null : leftOf(el, from);
    const at = from !== null && fromLeft !== null ? now.keys.indexOf(from) + Math.max(-1, Math.min(1, Math.round((el.scrollLeft - fromLeft) / w))) : Math.round(el.scrollLeft / w);
    const key = now.keys[Math.max(0, Math.min(now.keys.length - 1, at))]!;
    if (key !== now.tab) {
      aligned.current = { w: el.clientWidth, key };
      now.setTab(key);
    } else now.keep();
  };
  const waitStop = () => {
    clearTimeout(stop.current);
    stop.current = setTimeout(stopped, SLIDE);
  };
  // 指を置いたときの列。前の払いが止まる前（惰性や止まりの待ちの間）なら、前の払いで止まる列にする（続けて 2 回払うと 2 列先に止まる）
  const startOf = (el: HTMLElement) => {
    const from = start.current, now = latest.current;
    const fromLeft = from === null ? null : leftOf(el, from);
    if (from === null || fromLeft === null || el.clientWidth !== aligned.current?.w) return now.tab;
    const at = now.keys.indexOf(from) + drift.ahead((el.scrollLeft - fromLeft) / (step(el) || 1));
    return now.keys[Math.max(0, Math.min(now.keys.length - 1, at))]!;
  };
  useEffect(() => () => clearTimeout(stop.current), []);
  return (
    <div
      className={styles.one}
      ref={ref}
      onScroll={(e) => {
        drift.seen(e.currentTarget.scrollLeft);
        waitStop();
      }}
      onTouchStartCapture={(e) => {
        if (!touching.on) start.current = startOf(e.currentTarget);
        touching.start(e);
        going.current = null;
        clearTimeout(stop.current);
      }}
      data-testid="home-one"
    >
      {children}
    </div>
  );
}

/**
 * 1 列のホームの下のタブ。「⌂ タイムライン」「⊙ den #618」…。横にスクロールする。対応中の issue を読めなかったときは、タブの代わりに読めなかったことを出す。
 * 列を並べる幅では出さない。
 */
export function HomeTabs({ list, tab, setTab }: { list: PersonaList | undefined; tab: string; setTab: (key: string) => void }) {
  const { layout } = useShell();
  const working = useHomeIssues();
  const personas = list?.personas;
  const who = useMemo(() => people(personas ?? []), [personas]);
  const sending = useMergeSending();
  if (layout.cols !== 1) return null;
  if (working.data === undefined && working.isError) {
    return (
      <div className={styles.tabfail} role="status">
        <IssueIcon />
        <span>{`対応中の issue を読み込めませんでした。${(working.error as { message?: string } | null)?.message ?? ""}`}</span>
      </div>
    );
  }
  const issues = working.data ?? [];
  const tabs = [
    { key: TIMELINE, icon: <TagIcon tag="den" />, label: <span>タイムライン</span> },
    ...issues.map((i) => ({
      key: issueKey(i),
      icon: <TabMark i={i} badge={mergeOn(i, who, sending)?.on ? "key" : allGreenOf(i) ? "ok" : null} />,
      label: (
        <span>
          <small className={styles.tabrepo}>{i.repo}</small>
          {` #${i.issue}`}
        </span>
      ),
    })),
  ];
  return <TabBar label="ホーム" tabs={tabs} selected={tabNow(tab, issues)} onSelect={setTab} />;
}

/**
 * 下のタブの issue のアイコン。マージ権がオン（PR の枠のスイッチと同じ判定。「すべて」も含む）なら、右下に鍵の丸を重ねる。
 * マージ権がオフで、結んだ開いた PR（PR そのものの項目なら、その PR）がオールグリーンなら、同じ所に緑の丸のチェックを重ねる。
 */
function TabMark({ i, badge }: { i: WorkingIssue; badge: "key" | "ok" | null }) {
  if (!badge) return <IssueMark i={i} tab />;
  return (
    <span className={styles.keyed}>
      <IssueMark i={i} tab />
      <span className={styles.key} data-tone={badge} data-testid="tab-badge" aria-hidden="true">
        {badge === "key" ? <KeyIcon /> : <BoldCheckIcon />}
      </span>
    </span>
  );
}
