// リポジトリの画面のイシュー（/r/<短縮名>?view=issues）。一覧（「プラン」と「完了」）と、選んだイシューの列。イシューの列とログの列の中身は、イシューの画面の issue で置く。
// - 列を並べる幅では、一覧の列（400px）の右に、選んだイシューの列とログの列を並べる。何も選んでいなければ、見えている一覧の 1 件目を選んだ形にする（アドレスには載せない）。
// - 1 列では、一覧と、その右のイシューとログの列を横に並べ、横に払うか下のスイッチで替える。行を押すと、イシューの列を履歴に積んで出す（戻ると一覧）。
//   一覧に戻った後も、最後に見ていた番号（なければ一覧の先頭の押せる行）の列を右に並べ、左へ払えばその番号を開く。
//   一覧の最後の「外から」を一番下まで出したら、下のスイッチを下へ隠す。
// - どの幅でも、一覧のカードを下に引くと、そのリポジトリの issue と PR を GitHub から問い合わせ直す（PullReload.tsx。#1430）。
// - 表示はアドレスに載せる（address.ts の issuesOf）。「プラン｜完了」は履歴に積まずに置き換え、「外から」のシートは積む。マージ権の設定は載せない。
import { type ReactNode, type UIEvent, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { Button } from "react-aria-components";
import { type IssuesPlace, issuesOf, issuesUrl } from "./address.ts";
import { usePersonas } from "./data.ts";
import { DoneFind, DoneList } from "./DoneList.tsx";
import { type Pane, goBack, go, pushOpen, replace, repickPane, useEntry } from "./history.ts";
import { KeyIcon, ListIcon, RadarIcon, SearchIcon } from "./icons.tsx";
import { IssueMark } from "./IssueColumn.tsx";
import { BareCol, DetailContext, IssueCol, LogCol, PullCol, useDetail } from "./IssueDetail.tsx";
import { overWork, pullPart } from "./issue-model.ts";
import { ExtSheet, IssueList } from "./IssueList.tsx";
import { Seg, SegItem } from "./Seg.tsx";
import { Head, TabBar, useShell } from "./Shell.tsx";
import { StopBand } from "./StopBand.tsx";
import { toast } from "./Toast.tsx";
import { useDrift, useTouching } from "./touch.ts";
import { CLOSED_NEAR, useClosed, useClosedFind, useIssueActs, useMergeStep, useWork, useWorking, useWorkReload } from "./work-data.ts";
import { PullReload } from "./PullReload.tsx";
import { findClosed, membersOf, pressableRows, sortWork } from "./work.ts";
import styles from "./IssuesView.module.css";

/** 1 列の列。 */
type PaneName = "list" | "issue" | "pull" | "log";

/** 1 列で横に払うのが止まったとみなす時間（ms）と、コードが列へ動かしている間とみなす時間（ms）。 */
const SLIDE = 150, GOING = 1000;

/** イシューの画面の様子と操作。App が 1 回だけ作り、一覧（IssuesView）と下のスイッチ（IssueTabs）に渡す。 */
export type IssuesModel = ReturnType<typeof useIssues>;

/** イシューの画面の様子と操作を作る。repo は表示するリポジトリ（イシューの画面でなければ null）。 */
export function useIssues(repo: string | null, search: string, one: boolean) {
  const entry = useEntry();
  const place = issuesOf(search);
  const list = usePersonas().data;
  const personas = list?.personas ?? null;
  const work = useWork(repo);
  const raw = work.data && work.data.repo === repo ? work.data : null;
  // 「要検討」「受け入れる」「キュー」を押した値を、届いた list_work のリビジョンが追いつくまで当てる
  // メインのいないリポジトリでは送らない（担当の人格に入れない。work.ts の sortWork と同じ）
  const main = personas && repo !== null ? (membersOf(personas, repo).find((p) => !p.role) ?? null) : null;
  const acts = useIssueActs(repo, main, toast);
  const w = useMemo(() => (raw ? overWork(raw, acts.over) : null), [raw, acts.over]);
  const asked = !!w && (w.issues_at != null || w.pulls_at != null);
  const working = useWorking(repo !== null);
  // 「完了」の探す欄（null は閉じている）。アドレスには載せない
  const [find, setFind] = useState<string | null>(null);
  /** 探す字を入れているか。入れている間は、絞った行を出し、残りの古い issue も読み足していく（IssuesBody）。 */
  const finding = place.done && !!find?.trim();
  const closed = useClosed(repo, w?.work_rev, repo !== null && place.done);
  // 探すための読み足しは、ふだんの一覧と別に持ち、欄を閉じたら捨てる
  const closedFind = useClosedFind(repo, w?.work_rev, place.done && find !== null);
  /**
   * ふだんの一覧と探すために読んだ分を、番号で重ねずに 1 つにしたもの（ふだんの一覧が先）。探すときの元で、右の列の中身と押せる行もここから引く
   * （欄の開け閉めで、開いている番号の中身を崩さない）。
   */
  const closedAll = useMemo(() => {
    if (!closedFind.items) return closed.items;
    const seen = new Set((closed.items ?? []).map((i) => i.number));
    return [...(closed.items ?? []), ...closedFind.items.filter((i) => !seen.has(i.number))];
  }, [closed.items, closedFind.items]);
  const merge = useMergeStep(toast);
  const [mergeEdit, setMergeEditState] = useState(false);
  // マージ権の設定と探す欄は、リポジトリか一覧を替えたときに外す。シートを開け閉めしても外さない（シートを開いたまま鍵を押すと、シートを閉じて設定に入る。
  // 設定している間はシートを開けない）
  const key = `${repo}|${place.done}`;
  const [keyWas, setKeyWas] = useState(key);
  if (key !== keyWas) {
    setKeyWas(key);
    if (mergeEdit) setMergeEditState(false);
    if (find !== null) setFind(null);
  }
  // 探している間に探すための分の 1 ページ目を読めなければ、絞った行でなく失敗を出す（待ってから読み直す。work-data.ts の useClosedFind）
  const doneItems = useMemo(
    () => (!finding ? closed.items : closedFind.failed || !closedAll ? null : findClosed(closedAll, find ?? "", personas ?? [], repo ?? "")),
    [finding, closed.items, closedFind.failed, closedAll, find, personas, repo],
  );
  /** 「続きを読み込んでいます」を出すか。探している間は、探すための読み足しが残っているか（1 ページ目が届く前も）。 */
  const doneMore = finding ? (closedFind.items ? closedFind.more : !closedFind.failed) : closed.more;
  /** 「読み込めませんでした。」を出すか。探している間は、探すための読み足しの失敗。 */
  const doneFailed = finding ? closedFind.failed : closed.failed;
  // 設定している間に、進むなどで「外から」のシートに着いたら設定を終える。鍵を押してシートを閉じている途中（closingExt）は終えない
  const closingExt = useRef(false);
  if (!place.ext) closingExt.current = false;
  else if (mergeEdit && !closingExt.current) setMergeEditState(false);
  const editing = mergeEdit && !place.done;
  const groups = useMemo(() => (w && personas && repo !== null ? sortWork(w, personas, repo, merge.sending) : null), [w, personas, repo, merge.sending]);
  const extShown = place.ext && !!groups && groups.outside.length > 0;
  /**
   * 見えている一覧の、押せる行の番号（上から順に）。「完了」は、探して絞っていても絞る前の並び（探すために読んだ分も合わせたもの）で数える
   * （何も選んでいないときに右の列に出す番号を、字を入れるたびに合う行の先頭へ移さない。探して開いた古い番号も、1 列で戻ったときに右に残す）。
   */
  const pressable: number[] = place.done ? (closedAll ?? []).map((i) => i.number) : groups ? pressableRows(groups, { ext: extShown, mergeEdit: editing }).map((i) => i.number) : [];

  // 1 列で最後に選んでいた番号。一覧に戻った後、その列を右に残す
  const last = useRef<{ repo: string | null; n: number } | null>(null);
  if (place.issue !== null) last.current = { repo, n: place.issue };
  else if (last.current && last.current.repo !== repo) last.current = null;
  /** 1 列の一覧の右に並べる番号。最後に選んでいた番号（見えている一覧の押せる行にあれば）か、一覧の先頭の押せる行。 */
  const kept = place.issue !== null ? null : last.current && pressable.includes(last.current.n) ? last.current.n : (pressable[0] ?? null);
  /** 選んだ形にする行。列を並べる幅で何も選んでいなければ、見えている一覧の 1 件目（アドレスには載せない）。 */
  const selected = place.issue ?? (one ? null : (pressable[0] ?? null));
  /** 列に出す番号（1 列では一覧の右に並べる番号）。 */
  const shown = one ? (place.issue ?? kept) : selected;

  // PR のリストで選んだ PR（番号ごと。一覧に戻っても、右に残す列ではその PR を出す）。1 列で積んだ PR かログの列の項目にいれば、項目に載せた PR
  const [pulls, setPulls] = useState<{ repo: string | null; n: number; pr: number } | null>(null);
  const pickOf = (n: number | null) => {
    if (n === null) return null;
    if (one && entry.pane && place.issue === n && entry.pull !== null) return entry.pull;
    return pulls && pulls.repo === repo && pulls.n === n ? pulls.pr : null;
  };
  const detail = useDetail(repo, w, shown, pickOf(shown), closedAll, list);
  const c = detail.c;
  // PR の本文の開け閉め。選んだものか、PR の列に出す PR が替わったら閉じる
  const openKey = c?.shown ? `${repo}#${c.n}:${c.shown.number}` : null;
  const [openAt, setOpenAt] = useState<string | null>(null);
  const pullOpen = openKey !== null && openAt === openKey;
  const setPullOpen = (open: boolean) => setOpenAt(open ? openKey : null);

  /** 最初の列。PR を選んだときは、イシューの列はないので PR の列。 */
  const base: PaneName = c?.pull ? "pull" : "issue";
  /** 1 列で出している列。PR のない issue では PR の列はないのでイシューの列。 */
  const pane: PaneName = place.issue === null ? "list" : entry.pane === "log" ? "log" : c?.pull ? "pull" : entry.pane === "pull" && c?.shown ? "pull" : "issue";

  const urlWith = (p: Partial<IssuesPlace>) => issuesUrl(repo ?? "", { ...place, ...p });
  /**
   * 1 列で列 to に移る。pr は PR のリストで選んだ PR の番号（選び替えないなら null）。
   * 最初の列からほかの列に移ったら積み、PR とログの列の間の切り替えは積んだ項目を置き換える（戻る 1 回で最初の列に着く）。最初の列に移るときは、積んだ項目を戻るで外す。
   */
  const movePane = (to: PaneName, pr: number | null = null) => {
    if (repo === null || place.issue === null || to === "list") return;
    if (pr !== null) setPulls({ repo, n: place.issue, pr });
    const keep = pr ?? pickOf(place.issue);
    if (to === base) {
      if (entry.pane) goBack(1);
    } else if (entry.pane) repickPane(to as Pane, keep);
    else pushOpen(location.pathname + location.search, to as Pane, keep);
  };
  /** PR のリストの行を押した。その PR を PR の列に出す（1 列では PR の列に移る）。 */
  const pickPull = (pr: number) => {
    if (repo === null || shown === null) return;
    if (one) movePane("pull", pr);
    else setPulls({ repo, n: shown, pr });
  };
  /** 行を押した。1 列ではイシューの列を履歴に積んで出す（戻ると一覧）。列を並べる幅では、選んだものを替えて履歴に積む。 */
  const pick = (n: number) => {
    if (repo === null) return;
    if (one) pushOpen(urlWith({ issue: n }));
    else if (n !== place.issue) go(urlWith({ issue: n }));
  };
  /**
   * 1 列で一覧に戻る。行を押して積んだ項目にいれば（ログの列に移って積んだ項目も）戻るで外し、アドレスで開いたならアドレスだけを置き換える。
   */
  const closeIssue = () => {
    const list = urlWith({ issue: null });
    if (entry.pane) {
      if (entry.under) return goBack(2);
      if (!entry.back) return replace(list, true);
      // ログの列の下が、アドレスで開いた項目なら、戻ってからその項目を一覧に置き換える。
      // 戻るが届かなければ（ブラウザが戻さなかったなど）、受け口を 1 秒で外し、後の別の戻るで一覧へ飛ばさない
      const stop = new AbortController();
      addEventListener("popstate", () => (stop.abort(), replace(list, true)), { once: true, signal: stop.signal });
      setTimeout(() => stop.abort(), 1000);
      return goBack(1);
    }
    if (entry.back) goBack(1);
    else replace(list, true);
  };
  /**
   * 一覧から、右に並べた番号の列へ。行を押したときと同じにその番号を選び、最初の列でなければそのまま移る（見ていた PR も戻す）。
   * 選んだ番号の項目を積んだすぐ後なので、移る列は今の項目の上に積む。
   */
  const pickKept = (to: PaneName) => {
    if (kept === null || repo === null) return;
    pick(kept);
    if (to !== "list" && to !== base) pushOpen(location.pathname + location.search, to as Pane, pickOf(kept));
  };
  // 「外から」のシートを開いたまま替えるときは、シートを開いて積んだ印（back）も落とす（後の閉じる・戻るをずらさない）
  const setDone = (done: boolean) => replace(urlWith({ done, ext: false }), place.ext);
  const openExt = () => {
    if (editing) return;
    pushOpen(urlWith({ ext: true }));
  };
  /** シートを閉じる。開いて積んだ項目にいれば戻るで外し、1 件選んだ後などはアドレスだけを置き換える。 */
  const closeExt = () => {
    if (entry.back && place.issue === null) goBack(1);
    else replace(urlWith({ ext: false }), true);
  };
  const setMergeEdit = (on: boolean) => {
    if (on && place.ext) {
      closingExt.current = true;
      closeExt();
    }
    setMergeEditState(on);
  };
  const [away, setAway] = useState(false);
  const reloadWork = useWorkReload(repo);
  return {
    repo,
    reloadWork,
    place,
    personas,
    list,
    raw,
    acts,
    detail,
    base,
    movePane,
    pickPull,
    pullOpen,
    setPullOpen,
    work: w,
    workError: work.isError && !w,
    asked,
    working: working.data,
    closed,
    find,
    setFind,
    finding,
    closedFind,
    doneMore,
    doneFailed,
    doneItems,
    groups,
    merge,
    editing,
    extShown,
    selected,
    kept,
    pane,
    shown,
    one,
    away: away && one && place.issue === null && !extShown,
    setAway,
    pick,
    pickKept,
    closeIssue,
    setDone,
    openExt,
    closeExt,
    setMergeEdit,
  };
}

/**
 * 一覧の列のバー。☰、リポジトリの名前、「プラン｜完了」、マージ権の鍵（「完了」では、同じ所に 🔍）。マージ権を設定している間は「マージ権 ｜ 完了」。
 * 🔍 は、探す欄を開いている間も形を変えない。開いている間に押すと、欄にフォーカスを戻す。
 */
function ListHeadBar({ m, title, live }: { m: IssuesModel; title: ReactNode; live: boolean }) {
  const column = m.one ? undefined : "list";
  if (m.editing)
    return (
      <Head title="マージ権" noMenu strong column={column} testId="list-head">
        <Button className={styles.done} id="mergeEditDone" onPress={() => m.setMergeEdit(false)} autoFocus>
          完了
        </Button>
      </Head>
    );
  return (
    <Head title={title} live={live} column={column} testId="list-head">
      <Seg label="一覧" selected={m.place.done ? "done" : "plan"} onSelect={(k) => m.setDone(k === "done")} className={styles.lists}>
        <SegItem id="plan">プラン</SegItem>
        <SegItem id="done">完了</SegItem>
      </Seg>
      {m.place.done ? (
        // 鍵と別のボタンにする（同じ要素を使い回すと、React Aria が初めの id を持ち続ける）
        <Button key="find" className={styles.key} id="doneFindOpen" aria-label="完了したイシューを探す" onPress={() => {
            // 欄を描いてから、押したこの時にフォーカスを置く（欄が描き直されても置き直さない）
            if (m.find === null) flushSync(() => m.setFind(""));
            document.getElementById("doneFind")?.focus();
          }}>
          <SearchIcon />
        </Button>
      ) : (
        <Button key="merge" className={styles.key} id="mergeEdit" aria-label="マージ権を設定する" onPress={() => m.setMergeEdit(true)}>
          <KeyIcon />
        </Button>
      )}
    </Head>
  );
}

/** 一覧の中身（「プラン」か「完了」）と、「外から」のシート。 */
function ListBody({ m, onScroll, listRef, fits }: { m: IssuesModel; onScroll: (e: UIEvent<HTMLDivElement>) => void; listRef: (el: HTMLDivElement | null) => void; fits: boolean }) {
  const { groups: g } = m;
  let body: ReactNode;
  if (m.place.done) {
    body = (
      <>
        {m.find !== null ? <DoneFind value={m.find} onChange={m.setFind} onClose={() => (m.setFind(null), document.getElementById("doneFindOpen")?.focus())} /> : null}
        <DoneList repo={m.repo ?? ""} repoFull={m.closed.repoFull ?? m.work?.repo_full ?? null} items={m.doneItems} more={m.doneMore} failed={m.doneFailed} personas={m.personas ?? []} selected={m.selected} onPick={m.pick} finding={m.finding} />
      </>
    );
  } else if (!g) {
    body = <p className={styles.none}>{m.workError ? "読み込めませんでした。" : "読み込み中…"}</p>;
  } else {
    body = (
      <IssueList
        repo={m.repo ?? ""}
        groups={g}
        personas={m.personas ?? []}
        working={m.working}
        selected={m.selected}
        onPick={m.pick}
        mergeEdit={m.editing}
        sending={m.merge.sending}
        onMerge={m.merge.step}
        extOpen={m.extShown}
        onOpenExt={m.openExt}
        asked={m.asked}
      />
    );
  }
  // カードを下に引くと、そのリポジトリの issue と PR を GitHub から問い合わせ直す（人格がオフラインのリポジトリも）。「外から」のシートを開いている間は引けない
  return (
    <PullReload key={m.repo} onReload={m.reloadWork} failed="一覧を読み直せませんでした" off={m.extShown}>
      <div className={styles.body} data-testid="pane">
        {/* 一覧を替えたら、スクロールする要素を作り直して一番上から見せる */}
        <div key={m.place.done ? "done" : "plan"} ref={listRef} className={styles.scroll} id="repoIssues" data-testid="issue-list" data-fit={fits || undefined} inert={m.extShown || undefined} onScroll={onScroll}>
          {body}
        </div>
        {m.extShown && g ? <ExtSheet groups={g} selected={m.selected} onPick={m.pick} onClose={m.closeExt} /> : null}
      </div>
    </PullReload>
  );
}

/**
 * 選んだイシュー・PR・ログの列（IssueDetail.tsx）。1 列では、ヘッダーに ☰ と番号。中身がまだない（選んだ番号が一覧に届いていない）ときは、番号だけのイシューの列とログの列。
 * 列を並べる幅では、イシューと PR の列はいつも固定の幅。横にスクロールしない 3 列以上では右端にないので、ウィンドウの操作ボタンの分を空けない（.inner）。
 * ログの列は、2 列か、イシューと PR の 2 つの列を出しているときは、右へはみ出す幅（410px から）にし、横にスクロールして見る（.far）。
 */
function DetailPanes({ m, n }: { m: IssuesModel; n: number }) {
  const cols = useShell().layout.cols;
  const c = m.detail.c;
  const two = !!c && !c.pull && !!c.shown;
  const fixed = cols > 2 ? `${styles.fixed} ${styles.inner}` : styles.fixed;
  const shape = (pane: PaneName) => ({ one: m.one, cls: (m.one ? styles.one : pane === "log" ? (cols > 2 && !two ? styles.log : styles.far) : fixed) ?? "", live: m.one && m.pane === pane, menu: m.one });
  const log = <LogCol d={c ? m.detail : null} work={m.work} n={n} shape={shape("log")} failedList={m.workError} />;
  if (!c || !m.work || !m.raw) {
    if (!m.one)
      return (
        <section className={styles.detail} aria-label="イシュー">
          <Head title="" plain noMenu column="detail" testId="issue-head" />
          <div className={styles.body} data-testid="pane-detail">
            <p className={styles.empty}>{m.workError ? "行を押すと、ここに出します" : "読み込み中…"}</p>
          </div>
        </section>
      );
    return (
      <>
        <BareCol n={n} shape={shape("issue")} repo={m.repo ?? ""} />
        {log}
      </>
    );
  }
  const canAdvance = !(m.list?.daemon && m.list.daemon.liaison === null);
  const props = { d: m.detail, work: m.work, raw: m.raw, personas: m.personas ?? [], acts: m.acts, canAdvance, onPickPull: m.pickPull, pullOpen: m.pullOpen, setPullOpen: m.setPullOpen };
  return (
    <>
      {c.pull ? null : <IssueCol {...props} shape={shape("issue")} />}
      {c.shown ? <PullCol {...props} shape={shape("pull")} /> : null}
      {log}
    </>
  );
}

/** 1 列の並びの列。一覧の右に、イシュー・PR・ログのうち出せるもの（下のスイッチと同じ並び）。一覧にいるときは、中身があるときだけ並べる。 */
function panesOf(m: IssuesModel): PaneName[] {
  if (m.shown === null) return ["list"];
  const c = m.detail.c;
  if (!c) return m.place.issue === null ? ["list"] : ["list", "issue", "log"];
  return ["list", ...(c.pull ? [] : ["issue" as const]), ...(c.shown ? ["pull" as const] : []), "log"];
}

/** イシューの画面。title はリポジトリの名前（見つからなければその文）。 */
export function IssuesView({ m, title }: { m: IssuesModel; title: ReactNode }) {
  return (
    <DetailContext personas={m.personas} merge={m.merge}>
      <IssuesBody m={m} title={title} />
    </DetailContext>
  );
}

function IssuesBody({ m, title }: { m: IssuesModel; title: ReactNode }) {
  const list = useRef<HTMLDivElement | null>(null);
  const strip = useRef<HTMLDivElement | null>(null);
  const [fits, setFits] = useState(false);

  // 一覧の「外から」と下のスイッチの兼ね合いを測る。
  // スクロールする一覧は、一番下まで出したら下のスイッチを隠す。スクロールしない一覧は隠さず、一覧の下にスイッチの分をあける（data-fit）
  const { setAway } = m;
  const measure = useCallback(() => {
    const el = list.current;
    const on = m.one && m.place.issue === null && !m.extShown && !!el;
    const ext = on ? el.querySelector<HTMLElement>("#extOpen") : null;
    if (!el || !ext) {
      setFits(false);
      setAway(false);
      return;
    }
    const bar = document.getElementById("statusbar")?.offsetHeight ?? 0;
    const head = parseFloat(getComputedStyle(el, "::before").height) || 0;
    const content = [...el.children].reduce((h, c) => h + (c as HTMLElement).offsetHeight, head);
    const fit = content <= el.clientHeight - bar + 2;
    setFits(fit);
    setAway(!fit && !m.editing && el.scrollTop + el.clientHeight >= el.scrollHeight - 2);
  }, [m.one, m.place.issue, m.extShown, m.editing, setAway]);
  useLayoutEffect(measure);
  useEffect(() => {
    addEventListener("resize", measure);
    return () => removeEventListener("resize", measure);
  }, [measure]);

  // 「完了」は下の端に近づいたら読み足す。探す字を入れている間は、ふだんの一覧は読み足さない
  const { closed, closedFind } = m;
  const onListScroll = (e: UIEvent<HTMLDivElement>) => {
    measure();
    const el = e.currentTarget;
    if (m.place.done && !m.finding && el.scrollHeight - el.scrollTop - el.clientHeight < CLOSED_NEAR) closed.loadMore();
  };
  // 読み足した後もまだ下の端に近ければ（一覧が短いなど）続けて読む。探す字を入れている間は、まだ読んでいない古い issue からも探すので、
  // 探すための読み足し（useClosedFind）を最後まで読む。読み足せなかった後の待ちの間は、loadMore が送らない
  useEffect(() => {
    const el = list.current;
    if (!m.place.done || !el) return;
    if (m.finding) {
      if (closedFind.items && closedFind.more) closedFind.loadMore();
    } else if (closed.items && closed.more && el.scrollHeight - el.scrollTop - el.clientHeight < CLOSED_NEAR) closed.loadMore();
  });

  // 1 列の横の移動。止まった列を選び、選んだ列がスクロールのほかで替わったら、その列へ横に動かす
  const going = useRef(0);
  const stopWait = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const aligned = useRef<{ n: number | null; pane: PaneName; cols: string } | null>(null);
  const panes = panesOf(m);
  const step = (bar: HTMLElement) => {
    const first = bar.children[0] as HTMLElement | undefined, second = bar.children[1] as HTMLElement | undefined;
    return first && second ? second.offsetLeft - first.offsetLeft : bar.clientWidth;
  };
  const latest = useRef(m);
  latest.current = m;
  // 指を置いたときに選んでいた列。払っている間に列の並びが替わっても（list_work で PR の列が足されるなど）、この列から何列動いたかで止まった列を引く
  const start = useRef<PaneName | null>(null);
  /**
   * 横のスクロールが止まった。指を置いている間は何もしない（指を離したら呼び直す）。
   * 止まった所から、指を置いたときの列（なければ選んでいる列）から 1 列までの隣を選ぶ。選んでいる列のままなら、その列に合わせ直す。
   * 指を置いたときの列は、指を離した後の 1 回の止まりでだけ使う。
   */
  const stopped = () => {
    if (touching.on) return;
    const bar = strip.current, now = latest.current;
    const was = start.current;
    start.current = null;
    if (!bar) return;
    if (going.current && performance.now() < going.current) {
      going.current = 0;
      return;
    }
    going.current = 0;
    const ps = panesOf(now);
    const w = step(bar) || 1;
    const base = was !== null && ps.includes(was) ? was : now.pane;
    const from = ps.indexOf(base);
    // 1 回に動くのは隣の列まで
    const to = ps[Math.max(0, Math.min(ps.length - 1, from + Math.max(-1, Math.min(1, Math.round((bar.scrollLeft - from * w) / w)))))]!;
    if (to === now.pane) {
      const left = ps.indexOf(to) * w;
      if (Math.abs(bar.scrollLeft - left) >= 1) {
        going.current = performance.now() + GOING;
        bar.scrollTo({ left, behavior: "instant" });
      }
      return;
    }
    aligned.current = { n: now.place.issue, pane: to, cols: ps.join() };
    if (now.pane === "list") now.pickKept(to);
    else if (to === "list") now.closeIssue();
    else now.movePane(to);
  };
  const waitStop = () => {
    clearTimeout(stopWait.current);
    stopWait.current = setTimeout(stopped, SLIDE);
  };
  const drift = useDrift();
  const onStripScroll = () => {
    if (strip.current) drift.seen(strip.current.scrollLeft);
    if (!touching.on) waitStop();
  };
  // 触れている間の印（touch.ts）。指を離したら、止まるのを待って列を選ぶ
  const touching = useTouching(waitStop);
  // 指を置いたときの列。前の払いが止まる前（惰性や止まりの待ちの間）なら、前の払いで止まる列にする（続けて 2 回払うと 2 列先に止まる。ホームの OneColumn と同じ）
  const startOf = (): PaneName => {
    const bar = strip.current, now = latest.current, was = start.current;
    const ps = panesOf(now);
    if (!bar || was === null || !ps.includes(was)) return now.pane;
    const w = step(bar) || 1, from = ps.indexOf(was);
    return ps[Math.max(0, Math.min(ps.length - 1, from + drift.ahead((bar.scrollLeft - from * w) / w)))]!;
  };
  const onStripTouch = (e: { target: EventTarget }) => {
    if (!touching.on) start.current = startOf();
    touching.start(e);
    going.current = 0;
    clearTimeout(stopWait.current);
  };
  // 選んだ列へ合わせる。同じ番号の中で列を替えたときと、一覧との行き来は横に動かし、ほかの番号に替えたときと初めて描いたときは動かさずに合わせる
  useLayoutEffect(() => {
    const bar = strip.current;
    if (!bar || !m.one) {
      aligned.current = null;
      return;
    }
    const idx = panes.indexOf(m.pane);
    const left = idx * step(bar);
    const was = aligned.current;
    const cols = panes.join();
    aligned.current = { n: m.place.issue, pane: m.pane, cols };
    if (touching.on || Math.abs(bar.scrollLeft - left) < 1) return;
    // 列の並びが替わっただけ（list_work が届いて PR の列が出たなど）なら、動かさずに合わせ直す
    const slide = !!was && was.cols === cols && (was.n === m.place.issue || was.n === null || m.place.issue === null) && !matchMedia("(prefers-reduced-motion: reduce)").matches;
    going.current = performance.now() + GOING;
    // コードが動かす（下のスイッチなど）ので、指を置いたときの列から数えるのはやめ、指を離したときの止まりの待ちも捨てる
    start.current = null;
    clearTimeout(stopWait.current);
    bar.scrollTo({ left, behavior: slide ? "smooth" : "instant" });
  }, [m.one, m.pane, m.place.issue, m.shown, panes.join()]);

  if (m.one) {
    return (
      <div ref={strip} className={styles.strip} data-testid="issue-strip" onScroll={onStripScroll} onTouchStartCapture={onStripTouch}>
        <section className={styles.one} data-pane="list" aria-label="イシューの一覧">
          <ListHeadBar m={m} title={title} live={m.pane === "list"} />
          <StopBand daemon={m.list?.daemon} repo={m.repo ?? ""} />
          <ListBody m={m} onScroll={onListScroll} listRef={(el) => (list.current = el)} fits={fits} />
        </section>
        {m.shown !== null && panes.length > 1 ? <DetailPanes m={m} n={m.shown} /> : null}
      </div>
    );
  }
  return (
    <div className={styles.cols} data-testid="issue-cols">
      <section className={styles.list} aria-label="イシューの一覧">
        <ListHeadBar m={m} title={title} live />
        <StopBand daemon={m.list?.daemon} repo={m.repo ?? ""} />
        <ListBody m={m} onScroll={onListScroll} listRef={(el) => (list.current = el)} fits={false} />
      </section>
      {m.selected !== null ? (
        <DetailPanes m={m} n={m.selected} />
      ) : (
        <section className={styles.detail} aria-label="イシュー">
          <Head title="" plain noMenu column="detail" testId="issue-head" />
          <div className={styles.body} data-testid="pane-detail">
            <p className={styles.empty}>{m.work || m.workError ? "行を押すと、ここに出します" : "読み込み中…"}</p>
          </div>
        </section>
      )}
    </div>
  );
}

/**
 * 1 列の下のスイッチ。「一覧」「⊙ #53」「#96」「ログ」。一覧にいるときは「一覧」を選び、ほかのタブは右に並べた列のもの。並べる列がなければ「#」と「ログ」を押せないタブにする。
 * 一覧の最後の「外から」を一番下まで出したら、下へ隠す。列を並べる幅では出さない。
 */
export function IssueTabs({ m }: { m: IssuesModel }) {
  const { layout } = useShell();
  if (layout.cols !== 1) return null;
  const n = m.shown;
  const c = m.detail.c;
  const panes = panesOf(m);
  const tabs =
    panes.length < 2 || n === null
      ? [
          { key: "list", icon: <ListIcon />, label: <span>一覧</span> },
          { key: "issue", icon: null, label: <span>#</span>, disabled: true },
          { key: "log", icon: <RadarIcon />, label: <span>ログ</span>, disabled: true },
        ]
      : [
          { key: "list", icon: <ListIcon />, label: <span>一覧</span> },
          ...(c?.pull ? [] : [{ key: "issue", icon: c && c.known ? <IssueMark i={{ ...c.part, pulls: [] }} tab /> : null, label: <span>{`#${n}`}</span> }]),
          ...(c?.shown ? [{ key: "pull", icon: <IssueMark i={c.pull ? c.part : pullPart(c.part, m.detail.full ?? c.shown)} tab />, label: <span>{`#${c.shown.number}`}</span> }] : []),
          { key: "log", icon: <RadarIcon />, label: <span>ログ</span> },
        ];
  const onSelect = (key: string) => {
    if (m.place.issue === null) return key === "list" ? undefined : m.pickKept(key as PaneName);
    if (key === "list") m.closeIssue();
    // 最初の列のタブは、出している列と同じでも外す（PR の列に移った後にその PR が閉じてリストから外れると、積んだまま最初の列を出している）
    else if (key === m.base || key !== m.pane) m.movePane(key as PaneName);
  };
  return <TabBar label="イシュー" id="issueTabs" tabId="issueTab" tabs={tabs} selected={m.pane} onSelect={onSelect} away={m.away} />;
}
