// ホームが den から読むもの。タイムライン（list_timeline）、対応中と直近に閉じた issue（list_working_issues）、全リポジトリの質問（list_questions）と、
// 質問への答えと取り下げ（answer_question・dismiss_question）。
// タイムラインと issue は、SSE の home の通知で読み直す（stream.ts が keys.home をまとめて読み直させる）。質問は、質問のリビジョン（daemon.questions_rev）が変わったら読み直す。
import { useMutation, useMutationState, useQuery, useQueryClient } from "@tanstack/react-query";
import { useMemo, useRef, useState } from "react";
import { applyTeamOlder } from "./apply.js";
import { homeEvent } from "./timeline.js";
import { isQuestion, questionsRev, useLast, usePort } from "./data.ts";
import { type FullQuestion, type PersonaList, type Rec, type WorkingIssue, keys } from "./den.ts";
import { type Timeline, joinPages, mergeTop } from "./home-model.ts";
import { HOME_RETRY, homeFailure, readHome } from "./home-read.ts";
import { limited } from "./limit.ts";
import type { PortError } from "./port.ts";
import { lockSet, useWorking } from "./work-data.ts";

declare global {
  interface Window {
    /** タイムラインを 1 回に読む件数。撮影（test/panel/shots-home.mjs の homeStub）で小さくする。 */
    DEN_HOME_PAGE?: number;
  }
}

/** タイムラインを 1 回に読む件数。 */
const page = () => Number(window.DEN_HOME_PAGE) || 50;

/** 新しい端を読み直すとき、持っている一番新しい記録に届くまでさかのぼるページの数。 */
const CATCH_UP = 4;

/** タイムラインの読み込み。data は読んだ記録（新しい順）と、その先に古い記録があるか。older は古い側へ 1 ページ読み足し、読めたかを返す（読み足している途中、記録がない、前に進まなかった所からは読まずに null）。 */
export type TimelineRead = {
  data: Timeline | undefined;
  isError: boolean;
  error: unknown;
  /** 新しい端を読んでいる間。 */
  isFetching: boolean;
  /** 古い側を読み足している間。 */
  olderBusy: boolean;
  older: () => Promise<boolean | null>;
  /** older() が今読み始めるか（読まないなら older() は null を返す）。 */
  canOlder: () => boolean;
};

/**
 * タイムライン。メッセージの記録は話した側の形に読み替える（timeline.js の homeEvent）。
 * 読み直し（SSE の home の通知）では、新しい端だけを読み、持っている一番新しい記録まで CATCH_UP ページさかのぼって、
 * 新しい記録を前に足し、同じ記録は読んだもので置き換える。読み足した古い側はそのまま残す。届かなければ、読んだ分で置き換える（home-model.ts の mergeTop）。
 */
export function useTimeline(): TimelineRead {
  const port = usePort();
  return useNewestFirst(keys.timeline, true, async (before, signal) => {
    const input = before === null ? { limit: page() } : { before, limit: page() };
    const payload = await readHome<{ events?: Rec[]; more?: boolean }>(port, "list_timeline", input, signal);
    return { events: (Array.isArray(payload?.events) ? payload.events : []).map((e) => homeEvent(e) as Rec), more: !!payload?.more };
  });
}

/**
 * 新しい順の記録を、新しい端から読む問い合わせ（ホームのタイムラインと、担当の画面のリポジトリ 1 つ分の記録）。read は before（null なら一番新しい所）から 1 ページ読む。
 * 読み直しでは新しい端だけを読み、持っている一番新しい記録まで CATCH_UP ページさかのぼって前に足す。読み足した古い側はそのまま残す（mergeTop）。
 * older は古い側へ 1 ページ読み足す。読み足している途中、記録がない、前に進まなかった所からは読まない。
 */
export function useNewestFirst(
  queryKey: readonly unknown[],
  enabled: boolean,
  read: (before: number | null, signal?: AbortSignal) => Promise<Timeline>,
  { hold }: {
    /** 古い側を読み足す間、届いた変化の通知（差分）をためる。返した関数で止めて、ためた差分を返す（stream.ts の holdRepoChanges）。 */
    hold?: () => () => unknown[];
  } = {},
): TimelineRead {
  const client = useQueryClient();
  // 読み足しているキー（JSON の文字）。守りは ref で持つ（同じ描画の中で 2 回呼ばれても、同じページを 2 回読まない）。state は表示だけに使う。
  // どちらもキーに結び付け、読み足しの途中で替えたキー（ほかのリポジトリ）では待たずに読み足せるようにする
  const olderNow = useRef<string | null>(null);
  // 読み足して前に進まなかった所（その時の一番古い記録の seq と、置き換えた回数 gen）。キーか一番古い seq が替わるか、記録を置き換えたら忘れる
  const stuck = useRef<{ key: string; seq: number; gen: number } | null>(null);
  const keyText = JSON.stringify(queryKey);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const olderBusy = busyKey === keyText;
  const query = useQuery({
    queryKey,
    queryFn: async ({ signal }) => {
      const held = client.getQueryData<Timeline>(queryKey);
      const top = held?.events[0]?.seq ?? null;
      const pages: Rec[][] = [];
      let more = false;
      for (let i = 0; i < (top === null ? 1 : CATCH_UP); i++) {
        const last = pages[pages.length - 1];
        const got = await read(last?.length ? last[last.length - 1]!.seq : null, signal);
        pages.push(got.events);
        more = got.more;
        if (top === null || !more || !got.events.length || got.events[got.events.length - 1]!.seq <= top) break;
      }
      // 読んでいる間に古い側を読み足していたら、その分も残す
      return mergeTop(client.getQueryData<Timeline>(queryKey), pages.flat(), more);
    },
    enabled,
    staleTime: Infinity,
    ...HOME_RETRY,
  });
  /** 古い側を今読み始めるか。読み足している途中、記録がまだない（空のタイムライン）、前に進まなかった所からは読まない。 */
  const canOlder = () => {
    const t = client.getQueryData<Timeline>(queryKey);
    const before = t?.events[t.events.length - 1]?.seq;
    return olderNow.current !== keyText && !!t?.more && before !== undefined && !(stuck.current?.key === keyText && before === stuck.current.seq && (t.gen ?? 0) === stuck.current.gen);
  };
  const older = async () => {
    const t = client.getQueryData<Timeline>(queryKey);
    const before = t?.events[t.events.length - 1]?.seq;
    if (!canOlder() || !t || before === undefined) return null;
    const key = keyText;
    olderNow.current = key;
    setBusyKey(key);
    let stop = hold?.();
    try {
      const read0 = await read(before);
      // 読んでいる間に届いた書き換えは、読んだページの記録にも当てる（apply.js の applyTeamOlder）
      const missed = stop?.() ?? [];
      stop = undefined;
      const got: Timeline = missed.length ? { events: applyTeamOlder({ events: [] }, read0, missed).events, more: read0.more } : read0;
      client.setQueryData<Timeline>(queryKey, (now) => {
        if (!now || now.events[now.events.length - 1]?.seq !== before) return now;
        const events = joinPages([now, got]);
        // den が古い分を返さなかった（進まない）ときは、同じ所では読み直さない
        if (events.length === now.events.length) stuck.current = { key, seq: before, gen: now.gen ?? 0 };
        return { events, more: got.more, gen: now.gen };
      });
      return true;
    } catch {
      return false;
    } finally {
      stop?.();
      if (olderNow.current === key) olderNow.current = null;
      setBusyKey((k) => (k === key ? null : k));
    }
  };
  return { data: query.data, ...homeFailure(query), isFetching: query.isFetching, olderBusy, older, canOlder };
}

/**
 * ホームの列の、対応中と直近に閉じた issue。問い合わせはイシューの一覧と同じもの（work-data.ts の useWorking）を使い、記録を話した側の形に読み替える。
 */
export function useHomeIssues(): { data: WorkingIssue[] | undefined; isError: boolean; error: unknown } {
  const working = useWorking(true);
  const raw = working.data as unknown as WorkingIssue[] | undefined;
  const data = useMemo(
    () => (Array.isArray(raw) ? raw.map((i) => (i && Array.isArray(i.events) ? { ...i, events: i.events.map((e) => homeEvent(e) as Rec) } : i)) : undefined),
    [raw],
  );
  return { data, ...homeFailure(working) };
}

/** 最後に読めた質問の並びを預ける鍵（useLast）。keys.questions と同じ頭なので、答えと取り下げの結果はここにも当たる。 */
const QUESTIONS_LAST = ["questions", "*last"] as const;

/** 全リポジトリの質問（答え済み・取り下げも）。質問を持たない den（questions_rev がない）なら読まない。リビジョンが変わって読み直す間と読めない間は、画面を移って戻っても、前の並びを出しておく。 */
export function useQuestions(list: PersonaList | undefined): { data: FullQuestion[] | undefined } {
  const port = usePort();
  const rev = questionsRev(list);
  const query = useQuery({
    queryKey: keys.questions(rev ?? ""),
    queryFn: async ({ signal }) => {
      const payload = await readHome<{ personas?: { questions?: FullQuestion[] }[] }>(port, "list_questions", {}, signal);
      return (Array.isArray(payload?.personas) ? payload.personas : []).flatMap((p) => (Array.isArray(p?.questions) ? p.questions : [])).filter(isQuestion);
    },
    enabled: rev !== null,
    staleTime: Infinity,
    ...HOME_RETRY,
  });
  return { data: useLast(QUESTIONS_LAST, query.data) };
}

/** 送るもの。answer は選択肢か「承認」（n は 1 始まり）、dismiss は取り下げと連絡の片付け。what は失敗の知らせに出す名前。 */
export type QuestionSend = { id: string; what: string } & ({ type: "answer"; choice: number } | { type: "dismiss" });

/** 答えか取り下げを送っている間の問い合わせの鍵（送っている質問を、どの画面からも読む）。 */
const QUESTION_SEND = ["question_send"] as const;
/**
 * 答えか取り下げを送っている間の錠。どの画面（ホーム・担当・通知）のカードも同じ 1 つを使い、送っている間はほかのカードも送らない。
 * 描いた後に入る「送っている間」を待たないので、素早く 2 度押しても 1 回だけ送る。
 */
export const questionLocks = lockSet();
export const QUESTION_LOCK = "send";

/** 答えか取り下げを送っている質問の id（送っていなければ null）。押した画面のほかでも読める。 */
export function useQuestionBusy(): string | null {
  const pending = useMutationState({ filters: { mutationKey: QUESTION_SEND, status: "pending" }, select: (m) => (m.state.variables as QuestionSend).id });
  return pending[0] ?? null;
}

/**
 * 答えと取り下げ。返った質問を、預かった質問の並び（ホームと通知の画面・通知の数）に当てる（リビジョンが上がって読み直すのを待たない）。
 * 通知の画面の並びは答えを待つものだけなので、答えを待たなくなったものを外す。送る前に questionLocks を掛け、終わったら外す。
 */
export function useQuestionSend(onError: (error: PortError | Error, send: QuestionSend) => void) {
  const port = usePort();
  const client = useQueryClient();
  return useMutation({
    mutationKey: QUESTION_SEND,
    // オフラインでも待たずに送る（待たせると onSettled が来ず、錠が外れないまま、どの画面のカードも押せなくなる）
    networkMode: "always",
    onSettled: () => questionLocks.free(QUESTION_LOCK),
    mutationFn: async (send: QuestionSend) => {
      const input = send.type === "answer" ? { id: send.id, choice: send.choice } : { id: send.id };
      // den が返さなくても錠を外せるよう、時間を限る（limit.ts）。止めたら、送れたか分からない失敗（server_unavailable）として知らせる
      return limited(async (signal) => {
        const { payload } = await port.call<{ question?: FullQuestion }>(send.type === "answer" ? "answer_question" : "dismiss_question", input, { signal });
        return payload?.question ?? null;
      });
    },
    onSuccess: (q) => {
      if (!isQuestion(q)) return;
      client.setQueriesData<FullQuestion[]>({ queryKey: ["questions"] }, (old) => old?.map((x) => (x.id === q.id ? q : x)));
      client.setQueriesData<{ personas: { questions?: FullQuestion[] }[] }>({ queryKey: ["inbox"] }, (old) =>
        Array.isArray(old?.personas) ? { ...old, personas: old.personas.map((p) => ({ ...p, questions: Array.isArray(p.questions) ? p.questions.filter((x) => x.id !== q.id || q.state === "waiting") : p.questions })) } : old,
      );
      // 送る前に読み始めた今のリビジョンの並びは古い（カードを待ちに戻す）ので、読み直す（読んでいる途中なら止めて読み直す）。
      // 答えで上がった新しいリビジョンの問い合わせは取り消さない
      const rev = questionsRev(client.getQueryData<PersonaList>(keys.personas));
      if (rev !== null) void client.refetchQueries({ queryKey: keys.questions(rev), exact: true });
      // 通知の画面の並びも、今のリビジョンを読んでいる途中なら、その古い答えでカードとバッジを戻さないよう、止めて読み直す。読んでいなければ、外した並びのままにする（den を読まない）
      if (rev !== null && client.isFetching({ queryKey: keys.inbox(rev), exact: true })) void client.refetchQueries({ queryKey: keys.inbox(rev), exact: true });
    },
    onError,
  });
}

/** den につながっていないときの知らせ。 */
export const notLinked = (what: string) => `den につながっていないので、${what}を送れませんでした。時間をおいて、もう一度試してください`;
