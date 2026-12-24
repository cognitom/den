// 担当の画面が den から読むものと送るもの。リポジトリ 1 つ分の記録（list_repo_timeline。SSE の repo で読み直す）、人格の前のセッション（get_persona）と、
// 人格の操作（ひと眠り・オンにする・オフにする・おいとま・モデル）、担当を増やす（split）、マージ権の切り替え（set_merge の mode）、要約のフラグ（flag_digest）。
import { type QueryClient, useMutation, useMutationState, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState } from "react";
import { isEvent, settleFlags } from "./apply.js";
import { RECENT_SHOWN } from "./recent.js";
import { usePort } from "./data.ts";
import { type Merge, type Persona, type PersonaList, type Rec, keys } from "./den.ts";
import { useNewestFirst } from "./home-data.ts";
import { readHome } from "./home-read.ts";
import { limited } from "./limit.ts";
import { holdRepoChanges } from "./stream.ts";
import { type Locks, failedText, lockSet, mergeLocks, putMerge } from "./work-data.ts";
import { normMerge } from "./work.ts";

declare global {
  interface Window {
    /** リポジトリ 1 つ分の記録を 1 回に読む件数。撮影で小さくする。 */
    DEN_TEAM_PAGE?: number;
  }
}

/** リポジトリ 1 つ分の記録を 1 回に読む件数（den の上限）。 */
const page = () => Number(window.DEN_TEAM_PAGE) || 200;

/**
 * リポジトリ repo の記録（新しい順）。読み直し（SSE の repo の通知）では新しい端だけを読んで前に足し、古い側の読み足し（older）は前に進まなかった所から読み直さない
 * （ホームのタイムラインと同じ。home-data.ts の useNewestFirst）。読み足している間に届いた書き換えは、読んだページにも当てる。repo が null なら読まない。
 */
export function useTeam(repo: string | null) {
  const port = usePort();
  return useNewestFirst(keys.repo(repo ?? ""), repo !== null, async (before, signal) => {
    const input = before === null ? { repo, limit: page() } : { repo, before, limit: page() };
    const payload = await readHome<{ events?: Rec[]; more?: boolean }>(port, "list_repo_timeline", input, signal);
    // 絞り方は、届いた差分を当てるとき（apply.js の applyTeam・applyTeamOlder の isEvent）とそろえる。読み足しの間に差分が届いても届かなくても、同じ記録が並ぶ
    return { events: Array.isArray(payload?.events) ? (payload.events.filter(isEvent) as Rec[]) : [], more: !!payload?.more };
  }, { hold: () => holdRepoChanges(repo ?? "") });
}

/**
 * 人格 id の前のセッション（人格のメニューの「近日の記録」）。メニューを開いている間（enabled）に読む。キーは人格のままにし、
 * 開き直したときは前に読んだものを出しながら読み直す。失敗は出さない（押せない形のまま）。
 */
export function useSessions(id: string, enabled: boolean) {
  const port = usePort();
  return useQuery({
    queryKey: ["sessions", id],
    queryFn: async ({ signal }) => (await port.call<{ sessions?: unknown[] }>("get_persona", { id, sessions_limit: RECENT_SHOWN }, { signal })).payload?.sessions ?? [],
    enabled,
    staleTime: 0,
  });
}

/**
 * 人格の操作。tool は den のツール、id は人格（送っている間は押せない人格）、input は送るもの。
 * timeout（ms）を付けると、den が返さなくてもその時間で止め、送れたか分からない失敗（server_unavailable。timeout が true）にする（錠を外す。サポートの turn_on）。
 */
export type PersonaRun = { tool: string; id: string; input: object; timeout?: number };
const PERSONA_RUN = ["persona_run"] as const;

/**
 * 人格の操作を送る。送っている人格（busy）は、ほかの操作のボタンを押せない形にする。素早く 2 度押しても、同じ人格には 1 回だけ送る。
 * 結果は返すだけで、変わった内容は den が送ってくる。
 */
export function usePersonaRun() {
  const port = usePort();
  const client = useQueryClient();
  const pending = useMutationState({ filters: { mutationKey: PERSONA_RUN, status: "pending" }, select: (m) => m.state.variables as PersonaRun });
  const busy = useMemo(() => new Set(pending.map((v) => v.id)), [pending]);
  // 送っている人格 id → 送ったツール（リポジトリの画面のスイッチは、送っている間は押した先の形を出す）
  const tools = useMemo(() => Object.fromEntries(pending.map((v) => [v.id, v.tool])) as Record<string, string>, [pending]);
  const mutation = useMutation({
    mutationKey: PERSONA_RUN,
    // オフラインでも待たずに送る（待たせると onSettled が来ず、錠が外れないまま、その人格を押せなくなる）
    networkMode: "always",
    mutationFn: async ({ tool, id, input, timeout }: PersonaRun) => {
      const limit = timeout ? AbortSignal.timeout(timeout) : undefined;
      try {
        return (await port.call<unknown>(tool, input, { signal: limit })).payload ?? {};
      } catch (error) {
        if (limit?.aborted) {
          // den では続いているかもしれないので、人格の状態が替わるまで同じ操作を送らない（late）
          late.set(id, { tool, state: stateOf(id), at: Date.now() });
          watchLate(client);
          throw Object.assign(new Error("時間内に返事がありませんでした"), { code: "server_unavailable", timeout: true });
        }
        throw error;
      }
    },
    onSettled: (_d, _e, { id }) => {
      personaLocks.free(id);
      running.delete(id);
    },
  });
  /** 人格 id の、人格の一覧での今の状態（一覧にいなければ null）。 */
  const stateOf = (id: string) => client.getQueryData<PersonaList>(keys.personas)?.personas.find((p) => p.id === id)?.state ?? null;
  /**
   * 送る。同じ人格で送っている間は送らずに null。起動中の人格には turn_on を送らない（den でも何もしない）。
   * 時間切れにした操作は、den で続いているかもしれないので、その人格の状態が替わるか LATE_HOLD が過ぎるまで、同じ操作を送らない。
   */
  const run = (r: PersonaRun): Promise<unknown> | null => {
    const state = stateOf(r.id);
    if (r.tool === "turn_on" && state === "starting") return null;
    const was = late.get(r.id);
    if (was && (was.state !== state || Date.now() - was.at >= LATE_HOLD)) late.delete(r.id);
    else if (was && was.tool === r.tool) return null;
    if (!personaLocks.take(r.id)) return null;
    const call = mutation.mutateAsync(r);
    running.set(r.id, { tool: r.tool, call });
    return call;
  };
  return { busy, tools, run };
}

/** 人格の操作を送っている人格の id。描いた後に入る busy を待たない、その場で効く錠（lockSet）。担当の画面とリポジトリの画面で共有し、同じ人格に重ねて送らない。 */
const personaLocks = lockSet();
/** 時間切れにした操作（人格の id → ツール、そのときの人格の状態、時刻）。人格の状態が替わるか、LATE_HOLD が過ぎたら外す。 */
const late = new Map<string, { tool: string; state: string | null; at: number }>();
/** 時間切れにした操作を送り直さない長さ（ms）。サポートの待ち（support-data.ts）と同じ 1 分。 */
const LATE_HOLD = 60e3;
/** late を見張る購読を外す関数（見張っていなければ null）。 */
let lateWatch: (() => void) | null = null;
/** 人格の一覧が替わるたびに、状態の替わった人格と LATE_HOLD の過ぎた操作を late から外す。late が空になったら見張りをやめる。 */
function watchLate(client: QueryClient): void {
  if (lateWatch) return;
  const key = JSON.stringify(keys.personas);
  lateWatch = client.getQueryCache().subscribe((e) => {
    if (e.type !== "updated" || JSON.stringify(e.query.queryKey) !== key) return;
    const list = e.query.state.data as PersonaList | undefined;
    for (const [id, l] of late) {
      const state = list?.personas.find((p) => p.id === id)?.state ?? null;
      if (state !== l.state || Date.now() - l.at >= LATE_HOLD) late.delete(id);
    }
    if (!late.size && lateWatch) {
      lateWatch();
      lateWatch = null;
    }
  });
}
/** 送っている人格の操作（人格の id → ツールと約束）。ほかの所（サポートの開き方。support-data.ts）が、同じ操作の終わりを待てるように持つ。 */
const running = new Map<string, { tool: string; call: Promise<unknown> }>();
/** 人格 id に送っている tool の操作の約束。送っていなければ null。 */
export const personaRunning = (id: string, tool: string): Promise<unknown> | null => {
  const r = running.get(id);
  return r && r.tool === tool ? r.call : null;
};

type ModeSend = { id: string; next: Merge };
const MERGE_MODE = ["set_merge_mode"] as const;

/** マージ権の切り替え（useMergeMode）を送っている人格の id。終えたら描き直す（リポジトリの画面のスイッチの錠）。 */
export function useMergeModeSending(): Set<string> {
  const pending = useMutationState({ filters: { mutationKey: MERGE_MODE, status: "pending" }, select: (m) => (m.state.variables as ModeSend).id });
  return useMemo(() => new Set(pending), [pending]);
}

/**
 * 担当の列の見出しのマージ権の切り替え（「なし」「イシュー」「すべて」）。mode だけを見て、同じなら送らない。
 * 「なし」「すべて」は issues を空で、「イシュー」に切り替えるときも空で送る。送っている間は送った値を出し、終わったら den が返した値を人格の一覧に入れる。
 * 失敗の理由は、その列の見出しの下に出す（errorOf。成功するか、マージ権が替わるまで）。素早く 2 度押しても 1 回だけ送る。
 */
export function useMergeMode() {
  const port = usePort();
  const client = useQueryClient();
  const pending = useMutationState({ filters: { mutationKey: MERGE_MODE, status: "pending" }, select: (m) => m.state.variables as ModeSend });
  const sending = useMemo(() => Object.fromEntries(pending.map((v) => [v.id, v.next])) as Record<string, Merge>, [pending]);
  // 失敗の文と、送ったときのマージ権のリビジョン。リビジョンが替わったら（ホームやイシューの画面で変えた、den が送り直した）出さない
  const [errors, setErrors] = useState<Record<string, { text: string; rev: unknown }>>({});
  const clear = (id: string) => setErrors(({ [id]: _, ...rest }) => rest);
  // 送っている人格は、ホームとイシューの画面の足し外し（work-data.ts の useMergeStep）と同じ錠（mergeLocks）で守る。同じ人格に set_merge を重ねて送らない
  const mutation = useMutation({
    mutationKey: MERGE_MODE,
    // offline の合図では待たずに送り、den が返さなくても時間を限って止める（useMergeStep と同じ）
    networkMode: "always",
    mutationFn: ({ id, next }: ModeSend) => limited(async (signal) => (await port.call<Merge>("set_merge", { id, mode: next.mode, issues: next.issues }, { signal })).payload),
    onSuccess: (got, { id, next }) => {
      putMerge(client, id, got, next);
      clear(id);
    },
    onError: (error, { id, next }) => setErrors((e) => ({ ...e, [id]: { text: failedText(error, "マージ権の変更"), rev: next.rev } })),
    onSettled: (_d, _e, { id }) => mergeLocks.free(id),
  });
  /** 人格 p のマージ権を mode に切り替える。blocked は、ほかの操作を送っている間など、変えられないとき。 */
  const choose = (p: Persona, mode: Merge["mode"], blocked: boolean) => {
    if (blocked || mergeLocks.has(p.id)) return;
    const now = normMerge(sending[p.id] ?? p.merge);
    clear(p.id);
    if (now.mode === mode || !mergeLocks.take(p.id)) return;
    mutation.mutate({ id: p.id, next: { mode, issues: [], rev: now.rev } });
  };
  /** 人格 p の見出しの下に出す失敗の文（なければ null）。 */
  const errorOf = (p: Persona): string | null => {
    const e = errors[p.id];
    return e && e.rev === normMerge(p.merge).rev ? e.text : null;
  };
  return { sending, errorOf, choose, isLocked: (id: string) => mergeLocks.has(id) || !!sending[id] };
}

/** 押した要約のフラグ（メッセージの seq → { flagged, rev }。rev は flag_digest が返した書き換えのリビジョンで、送っている間は null）。 */
export type FlagOver = Record<string, { flagged: boolean; rev: number | null }>;

/**
 * 吹き出しの長押しのメニューの、要約のフラグの付け外し。送っている間から選んだ値を出し、
 * den が返したリビジョンの書き換えが届くまで当てる。届いたら外す（apply.js の settleFlags）。今の値と同じなら送らない。送っている間に同じメッセージで選び直しても送らない。
 * 失敗したら選ぶ前の値に戻し、知らせる（onFailed）。events は持っている記録。
 */
export function useFlags(events: Rec[], onFailed: (text: string) => void) {
  const port = usePort();
  const [over, setOver] = useState<FlagOver>({});
  const now = useRef(over);
  now.current = over;
  const held = useRef(events);
  held.current = events;
  // 記録が届いたら、届いた書き換えのリビジョン以上になったものを外す
  useEffect(() => setOver((o) => settleFlags(o, events) as FlagOver), [events]);
  const flag = async (seq: number, flagged: boolean, was: boolean) => {
    const prev = now.current[seq];
    if ((prev && prev.rev === null) || flagged === was) return;
    setOver((o) => (now.current = { ...o, [seq]: { flagged, rev: null } }));
    try {
      const r = ((await port.call<{ flagged?: boolean; rev?: number }>("flag_digest", { message: seq, flagged })).payload ?? {}) as { flagged?: boolean; rev?: number };
      setOver((o) => settleFlags({ ...o, [seq]: { flagged: typeof r.flagged === "boolean" ? r.flagged : flagged, rev: Number.isSafeInteger(r.rev) ? r.rev! : 0 } }, held.current) as FlagOver);
    } catch (error) {
      setOver(({ [seq]: _, ...rest }) => (prev ? { ...rest, [seq]: prev } : rest));
      onFailed(failedText(error, "要約のフラグの変更"));
    }
  };
  return { over, flag };
}
