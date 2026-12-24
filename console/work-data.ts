// イシューの一覧が den から読むもの。issue と PR（SSE の work が中身を入れ替える）、対応中のイシュー（SSE の home で読み直す）、「完了」の一覧（読み足す）と、マージ権の付け外し。
import { type InfiniteData, type QueryClient, useInfiniteQuery, useMutation, useMutationState, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState } from "react";
import { type ClosedItem, type ClosedPage, type Merge, type PersonaList, type Work, type WorkingItem, keys } from "./den.ts";
import { usePort } from "./data.ts";
import { HOME_RETRY, readHome } from "./home-read.ts";
import type { Over } from "./issue-model.ts";
import { limited } from "./limit.ts";
import { normMerge } from "./work.ts";
import { isPortError } from "./port.ts";

/** 操作の失敗の知らせの文。what は「マージ権の変更」など。 */
export function failedText(error: unknown, what: string): string {
  const e = isPortError(error) ? error : null;
  switch (e?.code) {
    case "server_unavailable":
    case "upstream_error":
      return `${what}の結果を確かめられませんでした。一覧で状態を確認してください`;
    case "needs_reauth":
      return "ログインが切れました。ログインし直してください";
    default:
      return e?.result?.message || e?.message || `${what}に失敗しました`;
  }
}

/** リポジトリ repo の issue と PR（`list_work`）。SSE の work が中身を入れ替えるので、自分からは読み直さない。repo が null なら読まない。 */
export function useWork(repo: string | null) {
  const port = usePort();
  return useQuery({
    queryKey: keys.work(repo ?? ""),
    queryFn: async ({ signal }) => (await port.call<Work>("list_work", { repo }, { signal })).payload,
    enabled: repo !== null,
    staleTime: Infinity,
  });
}

/** 一覧を引いて読み直すのをあきらめる時間（den は GitHub を 10 秒であきらめる）。 */
export const WORK_RELOAD_TIMEOUT = 15_000;

/**
 * 一覧の列を引いて読み直す（PullReload.tsx。#1430）。den に GitHub から問い合わせ直させ（`refresh_work`）、返った一覧に差し替える。読めなければ投げ、前の一覧のまま。
 */
export function useWorkReload(repo: string | null) {
  const port = usePort();
  const client = useQueryClient();
  return async (): Promise<void> => {
    if (repo === null) return;
    const { payload } = await port.call<Work>("refresh_work", { repo }, { signal: AbortSignal.timeout(WORK_RELOAD_TIMEOUT) });
    if (!payload || typeof payload !== "object" || !Array.isArray(payload.issues)) throw new Error("refresh_work の答えがありません");
    // 走っている list_work の古い答えで、問い合わせ直した一覧を上書きさせない
    await client.cancelQueries({ queryKey: keys.work(repo) });
    client.setQueryData<Work>(keys.work(repo), payload);
  };
}

/** 対応中のイシュー（`list_working_issues`）。行に最後の記録を添える。SSE の home で読み直す。 */
export function useWorking(enabled: boolean) {
  const port = usePort();
  return useQuery({
    queryKey: keys.working,
    // issues がない答えは空の並びとして読む
    queryFn: async ({ signal }) => {
      const issues = (await readHome<{ issues?: WorkingItem[] }>(port, "list_working_issues", {}, signal))?.issues;
      return Array.isArray(issues) ? issues : [];
    },
    enabled,
    staleTime: Infinity,
    ...HOME_RETRY,
  });
}

/** 「完了」を 1 回に読む件数と、下の端からこの距離（px）以内に入ったら読み足す距離。 */
export const CLOSED_PAGE = 30;
/** 探している間に 1 回に読む件数。`list_closed_issues` の `limit` の上限（src/desk/issue-desk.ts の CLOSED_MAX）。 */
export const CLOSED_MAX = 50;
export const CLOSED_NEAR = 600;
type Cursor = { before: number; before_number: number } | null;

/**
 * 「完了」の一覧（`list_closed_issues`）。閉じた時刻の新しい順に CLOSED_PAGE 件ずつ読み足す（fetchNextPage）。
 * issue と PR のリビジョン（rev。list_work の work_rev）が変わったら、読み足した分も含めて上から読み直す（開き直された issue が途中から抜けるので、継ぎ足さない）。
 */
export function useClosed(repo: string | null, rev: number | undefined, enabled: boolean) {
  return useClosedPages(keys.closed(repo ?? ""), repo, rev, enabled, CLOSED_PAGE);
}

/**
 * 「完了」を探すための読み足し。ふだんの一覧（useClosed）とは別のキーで持ち、探すための分をふだんの一覧に入れない。
 * 探す欄が開いている間（open。字を消しても開いている間は残す）だけ読み、1 回に CLOSED_MAX 件ずつ読む。
 * 欄を閉じたとき・リポジトリを替えたとき・画面を離れたとき（イシューの画面でなければ repo は null で、欄も閉じる）に捨てる。
 */
export function useClosedFind(repo: string | null, rev: number | undefined, open: boolean) {
  const client = useQueryClient();
  const on = open && repo !== null;
  useEffect(() => {
    if (!on) return;
    return () => client.removeQueries({ queryKey: keys.closedFind(repo ?? ""), exact: true });
  }, [on, repo, client]);
  return useClosedPages(keys.closedFind(repo ?? ""), repo, rev, on, CLOSED_MAX, { gcTime: 0, search: true });
}

/**
 * 「完了」の読み足し。search は探すための読み足し（useClosedFind）で、リビジョンが変わったら 1 ページ目だけにして読み直し（続きは探している間の読み足しで読む）、
 * 1 ページ目を読めなかったら CLOSED_WAIT の後に読み直す。
 */
function useClosedPages(queryKey: readonly unknown[], repo: string | null, rev: number | undefined, enabled: boolean, limit: number, { gcTime, search = false }: { gcTime?: number; search?: boolean } = {}) {
  const port = usePort();
  const client = useQueryClient();
  const query = useInfiniteQuery<ClosedPage, unknown, InfiniteData<ClosedPage, Cursor>, readonly unknown[], Cursor>({
    queryKey,
    queryFn: async ({ pageParam, signal }) => {
      const { payload } = await port.call<ClosedPage>("list_closed_issues", { repo, limit, ...(pageParam ?? {}) }, { signal });
      return payload;
    },
    initialPageParam: null,
    getNextPageParam: (last) => {
      const end = last.issues.at(-1);
      return last.more && end ? { before: end.closed_at, before_number: end.number } : undefined;
    },
    enabled: enabled && repo !== null,
    staleTime: Infinity,
    ...(gcTime !== undefined ? { gcTime } : {}),
  });
  // 読んだ内容のリビジョン（1 ページ目の work_rev）が、届いた issue と PR のリビジョンと違えば読み直す。
  // 読み直しても違うままなら（den が古いリビジョンを返した）、同じ組では繰り返さない
  const loaded = query.data?.pages[0]?.work_rev;
  const tried = useRef<string | null>(null);
  const { refetch, isFetching } = query;
  useEffect(() => {
    if (!enabled || isFetching || rev === undefined || loaded === undefined || loaded === rev) return;
    const at = `${repo}|${loaded}|${rev}`;
    if (tried.current === at) return;
    tried.current = at;
    // 探すための分は、読んだ全ページを読み直さず、1 ページ目だけにして読み直す（読んでいる途中はここに来ない）
    if (search) client.setQueryData<InfiniteData<ClosedPage, Cursor>>(queryKey, (d) => (d && d.pages.length > 1 ? { pages: d.pages.slice(0, 1), pageParams: d.pageParams.slice(0, 1) } : d));
    void refetch();
  }, [repo, rev, loaded, enabled, isFetching, refetch, search, client, queryKey]);
  // 探すための分の 1 ページ目を読めなかったら、CLOSED_WAIT の後に読み直す
  const firstFailed = search && query.isError && !query.data;
  const firstErrorAt = query.errorUpdatedAt;
  useEffect(() => {
    if (!enabled || !firstFailed) return;
    const timer = setTimeout(() => void refetch(), Math.max(0, firstErrorAt + CLOSED_WAIT - Date.now()));
    return () => clearTimeout(timer);
  }, [enabled, firstFailed, firstErrorAt, refetch]);
  // 続きを読み足せなかったら、CLOSED_WAIT の間は読まず（スクロールしても送らない）、過ぎたら黙って読み直す。
  // 待っている間も「続きを読み込んでいます」の行のまま見せる
  const { isFetchNextPageError, errorUpdatedAt, fetchNextPage } = query;
  const waitUntil = isFetchNextPageError ? errorUpdatedAt + CLOSED_WAIT : 0;
  useEffect(() => {
    if (!enabled || !waitUntil) return;
    const timer = setTimeout(() => void fetchNextPage(), Math.max(0, waitUntil - Date.now()));
    return () => clearTimeout(timer);
  }, [enabled, waitUntil, fetchNextPage]);
  const items: ClosedItem[] | null = query.data ? query.data.pages.flatMap((p) => p.issues) : null;
  return {
    items,
    /** list_closed_issues が返した owner/name（list_work を読めなくても行の ↗ を作れる）。 */
    repoFull: query.data?.pages[0]?.repo_full ?? null,
    more: !!query.hasNextPage,
    failed: query.isError && !query.data,
    /** 下の端に近づいたら呼ぶ。読んでいる間と、読み足せなかった後の待ちの間は送らない。 */
    loadMore: () => !query.isFetching && query.hasNextPage && Date.now() >= waitUntil && void query.fetchNextPage(),
  };
}

/** 続きを読み足せなかった後、読み直すまで待つ時間（ms）。 */
export const CLOSED_WAIT = 10e3;

/** その場で効く錠（キーごと）。送る前に take で掛け（掛かっていれば false で、送らない）、終わったら free で外す。描いた後に入る「送っている間」を待たないので、素早く 2 度押しても 1 回だけ送る。 */
export function lockSet() {
  const held = new Set<string>();
  return {
    take: (key: string) => (held.has(key) ? false : (held.add(key), true)),
    free: (key: string) => void held.delete(key),
    has: (key: string) => held.has(key),
  };
}
export type Locks = ReturnType<typeof lockSet>;

/** 人格のマージ権（set_merge）を送っている間の錠。足し外し（useMergeStep）と切り替え（members-data.ts の useMergeMode）で共有し、同じ人格に重ねて送らない。 */
export const mergeLocks = lockSet();

/**
 * den が返したマージ権 got を人格 id に当てる。形の違う答え（merge のない答え）なら、手元で当てた値 next を残す。
 * 遅れて届いた古い返事（持っている rev のほうが新しい）は当てない（apply.js の settle）。
 */
export function putMerge(client: QueryClient, id: string, got: unknown, next: Merge): void {
  const merge = got && typeof got === "object" && "mode" in got ? (got as Merge) : next;
  const older = (p: { merge?: Merge }) => typeof merge.rev === "number" && typeof p.merge?.rev === "number" && p.merge.rev > merge.rev;
  client.setQueryData<PersonaList>(keys.personas, (list) => list && { ...list, personas: list.personas.map((p) => (p.id === id && !older(p) ? { ...p, merge } : p)) });
}

type MergeStep = { id: string; n: number; add: boolean; next: Merge };
/** マージ権の足し外しの問い合わせの鍵（送っている間の値を、どの画面からも読む）。 */
const MERGE_STEP = ["set_merge"] as const;

/** 送っている間のマージ権（人格の id ごとに、送った値）。押した画面のほかでも読める（1 列のホームの下のタブの鍵）。 */
export function useMergeSending(): Record<string, Merge> {
  const pending = useMutationState({ filters: { mutationKey: MERGE_STEP, status: "pending" }, select: (m) => m.state.variables as MergeStep });
  return useMemo(() => Object.fromEntries(pending.map((v) => [v.id, v.next])), [pending]);
}

/**
 * 人格 id のマージ権に issue を足す・外す（`set_merge` の add_issue・remove_issue）。呼んでいる間は押した値を先に出し（sending）、終わったら den が返した値を人格の一覧に入れる。
 * 足し外しの決まりは den と同じ（apply.js の stepMerge）。失敗したら、スイッチは den の値に戻し、理由の文を onFailed に渡す（知らせに出す）。
 */
export function useMergeStep(onFailed: (text: string) => void) {
  const port = usePort();
  const client = useQueryClient();
  const sending = useMergeSending();
  // 送っている人格の id は、mutate の前に掛けて onSettled で外す（mergeLocks。担当の画面の切り替えと共有する）
  const mutation = useMutation({
    mutationKey: MERGE_STEP,
    // offline の合図では待たずに送り、den が返さなくても時間を限って止める（onSettled が来ないと、錠が外れない）
    networkMode: "always",
    mutationFn: ({ id, n, add }: MergeStep) => limited(async (signal) => (await port.call<Merge>("set_merge", { id, [add ? "add_issue" : "remove_issue"]: n }, { signal })).payload),
    onSuccess: (got, { id, next }) => putMerge(client, id, got, next),
    onError: (error) => onFailed(failedText(error, "マージ権の変更")),
    onSettled: (_d, _e, { id }) => mergeLocks.free(id),
  });
  /**
   * 足す・外す。送っている人格は送らない。
   * 「すべて」からも足し外ししない（足すと、その issue だけの「イシュー」に狭まる）。
   */
  const step = (id: string, now: Merge, n: number, add: boolean) => {
    if (normMerge(now).mode === "all" || !mergeLocks.take(id)) return;
    mutation.mutate({ id, n, add, next: stepMerge(now, n, add) });
  };
  return { sending, step };
}

/** add_issue・remove_issue を手元の値に当てた値。足すときは「イシュー」に足し（「なし」「すべて」ならその issue だけ）、外すときは外して 0 件なら「なし」。 */
export function stepMerge(m: Merge, n: number, add: boolean): Merge {
  if (add) return { mode: "issues", issues: [...new Set([...(m.mode === "issues" ? m.issues : []), n])].sort((a, b) => a - b), rev: m.rev };
  if (m.mode !== "issues" || !m.issues.includes(n)) return m;
  const rest = m.issues.filter((x) => x !== n);
  return rest.length ? { mode: "issues", issues: rest, rev: m.rev } : { mode: "none", issues: [], rev: m.rev };
}

/** 「要検討」「受け入れる」「キュー」「停止」の den の返事（set_later・accept_issue・advance_issue・stop_issue）。work_rev はその後の list_work のリビジョン、persona は知らせた人格。 */
type ActResult = { later?: boolean; work_rev?: number; persona?: { name?: string } };
/** 返事の人格の名前。なければ「人格」。 */
const toldName = (r: ActResult) => (typeof r.persona?.name === "string" && r.persona.name ? r.persona.name : "人格");

/** 「停止」が通った後、どのボタンも効かないままにする時間（ミリ秒）。素早い 2 度押しの 2 度目が、替わった「キュー」に当たって戻さないように。ホームの帯の「再開」（StopBand.tsx）も使う。 */
export const STOP_HOLD_MS = 600;

/**
 * イシューの列のヘッダーの、まとまりごとのボタンと、PR の列のヘッダーの「停止」「キュー」。
 * 押している間（busy）は、どのボタンも押せない。「要検討」「受け入れる」「キュー」「停止」は、呼んでいる間から押した値を出し（一覧では別のまとまりへ移る）、
 * den が返した list_work のリビジョンに、届いた list_work（SSE の work）が追いつくまで当てる（issue-model.ts の overOf。古い返事で新しい値を上書きしない）。
 * 失敗したら押した値を外し（押す前の値があれば戻し）、知らせに出す。「停止」は、できたときも知らせた人格を知らせに出す。「検討する」は issue の状態を変えず、頼んだ人格か失敗の理由を知らせに出す。
 * main は表示中のリポジトリのメイン。リポジトリを替えたら、押した値と押している間を捨てる。
 */
export function useIssueActs(repo: string | null, main: { id: string; repo: string; display_name: string; role: string | null } | null, onToast: (text: string) => void) {
  const port = usePort();
  const [state, setState] = useState<{ repo: string | null; over: Record<number, Over>; busy: number | null }>({ repo, over: {}, busy: null });
  const now = state.repo === repo ? state : { repo, over: {}, busy: null };
  if (now !== state) setState(now);
  // 呼んでいる間に別のリポジトリへ移ったら、返った値を書かない（移った先の issue に当てない）
  const latest = useRef(repo);
  latest.current = repo;
  const write = (at: string | null, f: (s: typeof now) => typeof now) => setState((s) => (s.repo === at && latest.current === at ? f(s) : s));
  // 押しているリポジトリ。呼ぶ前に掛けて finally で外す、その場で効く錠（lockSet）。
  // リポジトリごとなので、替えた先では掛かっていない
  const locked = useRef<Locks | null>(null);
  locked.current ??= lockSet();
  const take = () => {
    const at = `${repo}`;
    return main && locked.current!.take(at) ? at : null;
  };
  const free = (at: string) => locked.current!.free(at);
  async function act(n: number, over: Over, tool: string, input: object, what: string, done?: (r: ActResult) => string) {
    const held = take();
    if (held === null) return;
    const at = repo;
    const prev = now.over[n];
    setState((s) => ({ ...s, busy: n, over: { ...s.over, [n]: over } }));
    let text = "";
    let hold = 0;
    try {
      const r = (await port.call<ActResult>(tool, input)).payload ?? {};
      text = done?.(r) ?? "";
      if (tool === "stop_issue") hold = STOP_HOLD_MS;
      write(at, (s) => ({ ...s, over: { ...s.over, [n]: { ...over, later: typeof r.later === "boolean" ? r.later : over.later, rev: Number.isSafeInteger(r.work_rev) ? (r.work_rev as number) : 0 } } }));
    } catch (e) {
      write(at, (s) => {
        const { [n]: _, ...rest } = s.over;
        return { ...s, over: prev ? { ...rest, [n]: prev } : rest };
      });
      text = failedText(e, what);
    } finally {
      if (hold) setTimeout(() => free(held), hold);
      else free(held);
      write(at, (s) => ({ ...s, busy: null }));
    }
    if (text) onToast(text);
  }
  return {
    /** 押せるか。メインのいないリポジトリと、人格の一覧を読む前は押せないので、ボタンを出さない。 */
    ready: !!main,
    over: now.over,
    busy: now.busy,
    /** 「要検討」。受け入れた値が list_work に届く前なら、受け入れた値を引き継ぐ（外すと行が「外から」へ跳ね戻る）。 */
    later: (n: number, accepted: boolean) => act(n, { later: true, rev: null, ...(accepted ? { accepted } : {}) }, "set_later", { repo: main?.repo, issue: n, later: true }, "「要検討」の変更"),
    /** 「外から」の「受け入れる」。 */
    accept: (n: number) => act(n, { later: false, rev: null, accepted: true }, "accept_issue", { repo: main?.repo, issue: n }, "受け入れ"),
    /** 「キュー」。表示中のリポジトリのメインのキューの末尾に入れる。 */
    advance: (n: number, accepted: boolean) =>
      main && act(n, { later: false, rev: null, owner: { id: main.id, name: main.role ? `${main.display_name}/${main.role}` : main.display_name }, ...(accepted ? { accepted } : {}) }, "advance_issue", { repo: main.repo, issue: n, persona: main.id }, "キューに入れるの"),
    /** 「停止」。キューと対応中から外し、受け持っていた人格に手を止めるよう知らせる。label は知らせの文での呼び方（PR なら「PR #n」）。 */
    stop: (n: number, accepted: boolean, label = `#${n}`) =>
      act(n, { later: false, rev: null, owner: null, ...(accepted ? { accepted } : {}) }, "stop_issue", { repo: main?.repo, issue: n }, "停止", (r) => `${label} の停止を ${toldName(r)} に知らせました`),
    /** 「検討する」。 */
    review: async (n: number) => {
      const held = take();
      if (held === null || !main) return;
      const at = repo;
      setState((s) => ({ ...s, busy: n }));
      let text: string;
      try {
        const r = (await port.call<ActResult>("request_review", { repo: main.repo, issue: n })).payload ?? {};
        text = `#${n} の検討を ${toldName(r)} に頼みました`;
      } catch (e) {
        text = failedText(e, "検討の依頼");
      } finally {
        free(held);
        write(at, (s) => ({ ...s, busy: null }));
      }
      onToast(text);
    },
  };
}
export type IssueActs = ReturnType<typeof useIssueActs>;
