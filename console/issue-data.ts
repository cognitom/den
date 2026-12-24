// イシューの画面が den から読むもの。issue と PR の本文（get_issue）、イシューのログ（get_issue_log。古い記録を読み足す）、レビューの指摘（list_findings）。
// - 本文は、一覧の updated_at が読んだときから変わったら読み直す（PR は push のたびに変わるので見ない）。人格が本文かタイトルを書き換えたら（一覧の rereads の連番が変わったら）、PR の本文も読み直す。期限のある添付のある本文と PR の本文は、BODY_FRESH を過ぎてから出し直すときに読み直す。
// - ログは SSE の home で読み直す（鍵を keys.home の下に置く）。読み直しは、ホームのタイムライン（home-data.ts の useTimeline）と同じく新しい端だけを読んで重ね（home-model.ts の mergeTop）、
//   下の端に近づいたら、古い記録を手で読み足す。
// - 列を下に引いたら（PullReload.tsx）、本文とログを待たずに 1 回だけ読み直す（reload。#1430）。読めなければ前のまま出す。
// - 指摘は、表示中のリポジトリの指摘のリビジョン（daemon.findings_rev）が変わったら読み直す。リビジョンを返さない den（指摘を持たない den）では読まない。
import { type QueryClient, type QueryKey, useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { bodyHtml, expiringMedia } from "./issue-body.js";
import { homeEvent } from "./timeline.js";
import { usePort } from "./data.ts";
import { type Daemon, type Rec, type WorkingIssue, type WorkPull, keys } from "./den.ts";
import { joinPages, mergeTop } from "./home-model.ts";
import { HOME_RETRY, isRefused, readHome } from "./home-read.ts";
import { isPortError } from "./port.ts";

declare global {
  interface Window {
    /** 指摘を読めなかった後、読み直すまで待つ時間（ms）。撮影で小さくする。 */
    DEN_FINDINGS_RETRY?: number;
  }
}

/** イシューの画面が預かる結果の鍵。ログは home の下に置き、SSE の home で一緒に読み直す。 */
export const issueKeys = {
  /** issue か PR の本文（`get_issue`）。 */
  body: (repo: string, n: number) => ["body", repo, n] as const,
  /** イシューのログ（`get_issue_log`）。 */
  log: (repo: string, n: number) => [...keys.home, "issueLog", repo, n] as const,
  /** issue のレビューの指摘（`list_findings`）。rev は指摘のリビジョンの鍵（findingsRev）。 */
  findings: (repo: string, issue: number, rev: string) => ["findings", repo, issue, rev] as const,
};

/* ---------- 列を引いたときの読み直し ---------- */

/**
 * 鍵 key の結果を、列を引いたときに 1 回だけ読み直す（PullReload.tsx。#1430）。走っている読み（読み直しの待ちも）を止めてから、待たずに失敗する読みで読む。
 * 読めなければ投げる。前に読めた中身があれば出したまま、失敗の数を戻す（読み直している印を出さない）。
 * 前に読めた中身がなければ、止めた読み直しを resume（フックの useQuery が返す refetch）で走らせ直す。フックの読み方（読めるまで読み直す）で読むため、
 * fetchQuery に渡した読み方（失敗しても読み直さない）を引き継がせない。
 */
async function reloadOnce<T>(client: QueryClient, key: QueryKey, read: (signal: AbortSignal) => Promise<T>, resume: () => unknown): Promise<void> {
  await client.cancelQueries({ queryKey: key, exact: true });
  try {
    await client.fetchQuery({ queryKey: key, queryFn: ({ signal }) => read(signal), retry: false, staleTime: 0 });
  } catch (error) {
    const q = client.getQueryCache().find({ queryKey: key, exact: true });
    if (q?.state.data !== undefined) q.setState({ status: "success", error: null, fetchFailureCount: 0, fetchFailureReason: null });
    // 失敗と同時に始まった読み直し（stream.ts の rereadHome）は、失敗してもやり直さない読み方を引き継いでいるので、止めてから走らせ直す
    else void client.cancelQueries({ queryKey: key, exact: true }).then(resume);
    throw error;
  }
}

/* ---------- 本文 ---------- */

/** `get_issue` の結果のうち、イシューの画面が使うところ。state は open か closed で、マージした PR は merged。 */
export type IssueDetail = { number: number; kind: "issue" | "pull"; title: string; body_html?: string; state: "open" | "closed" | "merged"; url?: string };
/**
 * 読んだ本文。html は整えた本文（issue-body.js の bodyHtml）、media は期限のある添付があるか、seen は読んだときの一覧の updated_at、
 * reread は読んだときの書き換えの連番（一覧の rereads）、readAt は読み始めた時刻。
 */
export type BodyRead = { issue: IssueDetail; html: string; media: boolean; seen: number | null; reread: number | null; readAt: number };

/** 読めなかった後、読み直すまで待つ時間。読みをあきらめる時間（den は GitHub を 10 秒であきらめる）。期限のある添付のある本文と PR の本文を、出し直すときに読み直すまでの時間（添付の URL は 5 分で切れる）。 */
export const BODY_RETRY = 30_000, BODY_TIMEOUT = 15_000, BODY_FRESH = 4 * 60_000;

/**
 * 本文を読む項目。number は番号、url は相対のリンクを解く起点（get_issue が返さないとき）、seen は一覧の updated_at（一覧にない項目は null）、pull は PR か、
 * reread は一覧の rereads のその番号の連番（人格が本文かタイトルを書き換えるたびに増える。なければ null）。
 */
export type BodyOf = { number: number; url?: string | null; seen: number | null; pull: boolean; reread?: number | null };

/**
 * issue か PR の本文。status は loading（初めて読んでいる）・failed（読めず、BODY_RETRY ごとに読み直している）・ok。
 * 読み直している間と読み直せなかったときは、前に読めた本文を出したまま。refresh は、読み込めなかった画像のために読み直す（読み直すなら true）。
 */
export function useIssueBody(repo: string | null, it: BodyOf | null) {
  const port = usePort();
  const client = useQueryClient();
  const n = it?.number ?? 0;
  const key = issueKeys.body(repo ?? "", n);
  const read = async (signal?: AbortSignal): Promise<BodyRead> => {
    const readAt = Date.now();
    const timeout = AbortSignal.timeout(BODY_TIMEOUT);
    const { payload } = await port.call<IssueDetail>("get_issue", { repo, issue: n }, { signal: signal ? AbortSignal.any([signal, timeout]) : timeout });
    if (!payload || typeof payload !== "object") throw new Error("get_issue の答えがありません");
    // 相対のリンクは issue か PR の URL（get_issue になければ一覧のもの）を起点に解く
    const base = (typeof payload.url === "string" && payload.url) || it?.url || null;
    const html = bodyHtml(payload.body_html ?? "", base) as string;
    return { issue: payload, html, media: expiringMedia(html) as boolean, seen: it?.seen ?? null, reread: it?.reread ?? null, readAt };
  };
  const query = useQuery({
    queryKey: key,
    queryFn: ({ signal }) => read(signal),
    enabled: repo !== null && it !== null,
    // 期限のある添付のない issue の本文は、期限で読み直さない
    staleTime: (q) => (q.state.data && (q.state.data.media || it?.pull) ? BODY_FRESH : Infinity),
    retry: Infinity,
    retryDelay: BODY_RETRY,
  });
  // 一覧の updated_at が読んだときから変わったら読み直す（PR は見ない）。人格が書き換えたら（rereads の連番が変わったら）、PR も読み直す
  const { data, refetch, isFetching } = query;
  const reread = it?.reread ?? null;
  const moved = !!data && !!it && ((!it.pull && data.seen !== it.seen) || (reread !== null && data.reread !== reread));
  useEffect(() => {
    if (moved && !isFetching) void refetch();
  }, [moved, isFetching, refetch]);
  const status: "loading" | "failed" | "ok" = data ? "ok" : query.failureCount > 0 || query.isError ? "failed" : "loading";
  return {
    status,
    data: data ?? null,
    /** 列を引いて読み直す（PullReload.tsx）。1 回だけ読み、読めたら本文を差し替える。読めなければ投げ、前の本文のまま。 */
    reload: (): Promise<void> => (repo === null || it === null ? Promise.resolve() : reloadOnce(client, key, read, refetch)),
    /** 読めた本文を読み直そうとして、読めなかった（BODY_RETRY ごとに読み直している）。 */
    retrying: !!data && query.failureCount > 0,
    /**
     * 画像が読み込めなかった。期限のある添付のある本文で、読み直している最中か、本文が BODY_FRESH より古ければ（読み直して）true を返す（URL の期限が切れただけなら、読み直した本文で出る）。
     * 期限のある添付のない本文は読み直さない（読み直しても同じ URL なので、すぐ字に戻す）。
     */
    refresh: (): boolean => {
      if (!data?.media) return false;
      if (isFetching) return true;
      if (Date.now() - data.readAt <= BODY_FRESH) return false;
      void refetch();
      return true;
    },
  };
}

/* ---------- ログ ---------- */

/**
 * `get_issue_log` の結果（`list_working_issues` の 1 件と同じ形）。ログの列のヘッダーには、引いた番号、閉じる PR の番号、ブランチ名を出す。
 * fork から出た PR のように、den がブランチの記録を集めない PR は branch を持たない。
 */
export type IssueLogItem = Omit<WorkingIssue, "pulls"> & { url?: string | null; branch?: string; pulls?: (NonNullable<WorkingIssue["pulls"]>[number] & { branch?: string })[]; events_more?: boolean };
/** 読んだログ。item は den が返した項目（記録のほか。den が知らない番号なら null）、events は記録（新しい順）、more はその先に古い記録があるか。 */
export type IssueLog = { item: IssueLogItem | null; events: Rec[]; more: boolean };

/** ログを 1 回に読む件数と、下の端からこの距離（px）以内に入ったら読み足す距離、読めなかった後に読み直すまで待つ時間。 */
export const LOG_PAGE = 30, LOG_NEAR = 600, LOG_WAIT = 10e3;
/** 新しい端を読み直すとき、持っている一番新しい記録に届くまでさかのぼるページの数。 */
const CATCH_UP = 4;

/** den の失敗の種類（tool_error のボディの error）。 */
const denCode = (error: unknown) => (isPortError(error) ? (error.result?.error ?? error.code) : null);

/**
 * 番号 n のイシューのログ（`get_issue_log`）。メッセージの記録は話した側の形に読み替える（timeline.js の homeEvent）。den が知らない番号（not_found）は、項目なしの空のログ。
 * 読み直し（SSE の home）は、新しい端だけを読み、持っている一番新しい記録まで CATCH_UP ページさかのぼって重ねる（読み足した古い側は残す）。
 * 返事がなければ時間を限って止め（home-read.ts の readHome）、読めなかったら LOG_WAIT ごとに読み直す（その間も前に読めた分は出したまま）。ログインが切れたときと den が断ったときは、次の変化の通知まで読み直さない（isRefused）。
 * older は古い側へ 1 ページ読み足す。読み足している途中、続きがない、読み足せなかった後の LOG_WAIT の間は読まない。den が古い分を返さなければ（記録が増えなければ）、続きはないものとする。待ちが明けたら描き直す（下の端にいれば、また呼ばれる）。
 */
export function useIssueLog(repo: string | null, n: number | null) {
  const port = usePort();
  const client = useQueryClient();
  const key = issueKeys.log(repo ?? "", n ?? 0);
  const read = async (before: number | null, signal?: AbortSignal) => {
    const payload = await readHome<IssueLogItem>(port, "get_issue_log", { repo, issue: n, limit: LOG_PAGE, ...(before === null ? {} : { before }) }, signal);
    if (!payload || payload.issue !== n) throw new Error("get_issue_log の結果がありません");
    const events = (Array.isArray(payload.events) ? payload.events : []).map((e) => homeEvent(e) as Rec);
    const { events: _, ...item } = payload;
    return { item: item as IssueLogItem, events, more: payload.events_more === true };
  };
  /** 新しい端を読み、持っている記録に重ねたもの（読み直しと、列を引いたときの reload）。 */
  const fresh = async (signal?: AbortSignal): Promise<IssueLog> => {
    const held = client.getQueryData<IssueLog>(key);
    const top = held?.events[0]?.seq ?? null;
    const pages: Rec[][] = [];
    let more = false;
    let item: IssueLogItem | null = null;
    for (let i = 0; i < (top === null ? 1 : CATCH_UP); i++) {
      const last = pages[pages.length - 1];
      let got;
      try {
        got = await read(last?.length ? last[last.length - 1]!.seq : null, signal);
      } catch (error) {
        if (i === 0 && denCode(error) === "not_found") return { item: null, events: [], more: false };
        throw error;
      }
      if (i === 0) item = got.item;
      // さかのぼった先で den が古い分を返さなければ（空か、読んだ seq だけ）、続きはないものとする
      const edge = last?.length ? last[last.length - 1]!.seq : null;
      const grew = edge === null ? got.events.length > 0 : got.events.some((e) => e.seq < edge);
      pages.push(got.events);
      more = got.more && grew;
      if (!grew) break;
      if (top === null || !more || !got.events.length || got.events[got.events.length - 1]!.seq <= top) break;
    }
    // 新しい端を読めたので、断られて止めた読み足しも、また読めるようにする
    if (waitUntil.current?.until === Infinity) waitUntil.current = null;
    // 読んでいる間に古い側を読み足していたら、その分も残す
    const now = client.getQueryData<IssueLog>(key);
    const merged = mergeTop(now && now.item ? now : undefined, pages.flat(), more);
    return { item, ...merged };
  };
  const query = useQuery({
    queryKey: key,
    queryFn: ({ signal }) => fresh(signal),
    enabled: repo !== null && n !== null,
    staleTime: Infinity,
    retry: HOME_RETRY.retry,
    retryDelay: LOG_WAIT,
  });
  // 読み足している番号（同じ描画の中で 2 回呼ばれても、同じページを 2 回読まない）と、読み足せなかった後の待ち。
  // どちらも repo#n に結び付け、番号を替えたら前の番号のものでは止めない
  const olderNow = useRef<string | null>(null);
  const waitUntil = useRef<{ of: string; until: number } | null>(null);
  const [, wake] = useState(0);
  const older = async () => {
    const t = client.getQueryData<IssueLog>(key);
    const before = t?.events[t.events.length - 1]?.seq;
    const of = `${repo}#${n}`;
    const waiting = waitUntil.current?.of === of && Date.now() < waitUntil.current.until;
    if (olderNow.current === of || !t || !t.more || waiting) return;
    // 記録が 1 つもなければ、続きはないものとする
    if (before === undefined) {
      client.setQueryData<IssueLog>(key, (now) => (now && !now.events.length ? { ...now, more: false } : now));
      return;
    }
    olderNow.current = of;
    try {
      const got = await read(before);
      client.setQueryData<IssueLog>(key, (now) => {
        if (!now || now.events[now.events.length - 1]?.seq !== before) return now;
        const events = joinPages([now, got]);
        // den が古い分を返さなかった（空か、持っている seq だけ）ときは、続きはないものとする（同じ所を読み続けない）
        return { ...now, events, more: got.more && events.length > now.events.length };
      });
    } catch (error) {
      // やり直しても通らない失敗なら、新しい端を読めるまで（fresh）読み足さない
      const refused = isRefused(error);
      waitUntil.current = { of, until: refused ? Infinity : Date.now() + LOG_WAIT };
      if (!refused) setTimeout(() => wake((x) => x + 1), LOG_WAIT + 10);
    } finally {
      if (olderNow.current === of) olderNow.current = null;
    }
  };
  return {
    data: query.data ?? null,
    failed: !query.data && (query.failureCount > 0 || query.isError),
    older,
    /** 列を引いて読み直す（PullReload.tsx）。1 回だけ新しい端を読んで重ねる。読めなければ投げ、前のログのまま。 */
    reload: (): Promise<void> => (repo === null || n === null ? Promise.resolve() : reloadOnce(client, key, fresh, query.refetch)),
  };
}

/* ---------- 指摘 ---------- */

/** レビューの 1 回（`list_findings` の rounds の 1 件）。pr はレビューした PR の番号。 */
export type Round = NonNullable<WorkingIssue["findings"]>[number];

/** 指摘のリビジョンの鍵。den を起動し直したら 0 から数え直すので、起動した時刻も付ける。den が指摘を持たなければ（findings_rev がない）null。 */
export function findingsRev(daemon: Daemon | null | undefined, repo: string): string | null {
  const revs = daemon?.findings_rev;
  if (!revs || typeof revs !== "object") return null;
  const r = (revs as Record<string, unknown>)[repo];
  return `${daemon?.started_at}:${Number.isSafeInteger(r) ? r : 0}`;
}

/** PR が閉じる issue のうち、同じリポジトリ（repoFull）の最初のもの（repo のない参照は数えない。den と同じ）。なければ null。 */
export function issueOfPull(pr: Pick<WorkPull, "closes"> | null | undefined, repoFull: string | null | undefined): number | null {
  const full = String(repoFull || "").toLowerCase();
  const hit = (Array.isArray(pr?.closes) ? pr.closes : []).find((c) => c && Number.isSafeInteger(c.number) && typeof c.repo === "string" && c.repo && c.repo.toLowerCase() === full);
  return hit ? hit.number : null;
}
/** PR の指摘を読む issue の番号。閉じる issue があればそれ、なければ PR の番号（den は閉じる issue のない PR の指摘を issue = PR の番号で記録する）。 */
export const findingsIssueOf = (pr: Pick<WorkPull, "closes" | "number">, repoFull: string | null | undefined): number => issueOfPull(pr, repoFull) ?? pr.number;

/** 指摘を読めなかった後、読み直すまで待つ時間。bun test（DOM の型のない tsc）からも読み込むので、window でなく globalThis から読む。 */
const findingsRetry = () => Number((globalThis as Pick<Window, "DEN_FINDINGS_RETRY">).DEN_FINDINGS_RETRY) || 30e3;

/** issue ごとの指摘。rounds は回の新しい順（指摘の配列を持つ回だけ）、failed はまだ読めず、読めなかったか。 */
export type IssueRounds = { rounds: Round[]; failed: boolean };
/** 番号ごとの指摘を引く。den が指摘を持たなければ null を返す。 */
export type FindingsOf = (issue: number) => IssueRounds | null;

/**
 * issue の番号 issues のレビューの指摘（`list_findings`）。1 つの issue に 1 回読み、その issue を閉じる PR のすべてで分け合う。
 * リビジョンが変わって読み直す間と読み直せなかったときは、前に読めた指摘を出したまま。まだ読めていなければ、読めなかったら failed（findingsRetry ごとに読み直す）。
 */
export function useFindings(repo: string | null, issues: number[], daemon: Daemon | null | undefined): FindingsOf {
  const port = usePort();
  const client = useQueryClient();
  const rev = repo === null ? null : findingsRev(daemon, repo);
  const list = [...new Set(issues)];
  const results = useQueries({
    queries: list.map((issue) => ({
      queryKey: issueKeys.findings(repo ?? "", issue, rev ?? ""),
      queryFn: async ({ signal }: { signal: AbortSignal }) => {
        const { payload } = await port.call<{ rounds?: Round[] }>("list_findings", { repo, issue }, { signal });
        if (!payload || !Array.isArray(payload.rounds)) throw new Error("list_findings の結果がありません");
        return payload.rounds.filter((r) => r && Number.isSafeInteger(r.round) && Array.isArray(r.findings)).slice().sort((a, b) => b.round - a.round);
      },
      enabled: repo !== null && rev !== null,
      staleTime: Infinity,
      retry: Infinity,
      retryDelay: findingsRetry,
    })),
  });
  return (issue) => {
    if (rev === null || repo === null) return null;
    const i = list.indexOf(issue);
    const r = i < 0 ? null : results[i]!;
    if (r?.data) return { rounds: r.data, failed: false };
    // 読み直している間と読み直せなかったときは、前のリビジョンで読めた指摘のうち、一番新しく読んだものを出す
    let prev: { at: number; data: Round[] } | null = null;
    for (const q of client.getQueryCache().findAll({ queryKey: ["findings", repo, issue] })) {
      const data = q.state.data as Round[] | undefined;
      if (data && (!prev || q.state.dataUpdatedAt > prev.at)) prev = { at: q.state.dataUpdatedAt, data };
    }
    if (prev) return { rounds: prev.data, failed: false };
    return { rounds: [], failed: !!r && (r.failureCount > 0 || r.isError) };
  };
}
