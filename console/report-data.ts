// レポートの画面が den から読むもの。速報と日次のまとめと会議の記録の日ごとの一覧（list_reports。古い日を読み足す）と、
// 1 本の中身（get_report。会議の記録なら、定期の会議か小さな会議かも）。
// レポートは den の変化の通知（SSE）に載らないので、知らせでは読み直さない。画面を開くたびと、月を選び直すたびに一覧を上から読み、
// 中身は開いている間だけ預かる（開き直したら読み直す）。
import { type InfiniteData, useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { usePort } from "./data.ts";
import { isPortError } from "./port.ts";
import { type ReportPage, joinPages, readPage } from "./report-model.ts";
import { lockSet } from "./work-data.ts";

/** 一覧で 1 回に読む日の数。 */
export const PAGE_DAYS = 20;
/** 一覧の下端からこの距離（px）まで読み進めたら、古い日を読み足す。 */
export const NEAR_END = 480;

/** 画面を開いた回数。預かる鍵に入れ、開くたびに読み直す（前に開いたときの結果は使わない）。 */
let opens = 0;
/** 最後に選んだ月（すべての月なら null）。ページを開いている間は、画面を開き直しても保つ。 */
let lastMonth: string | null = null;

/**
 * 読めなかった理由の文。
 * den の答えの error が文字ならそれを、なければ失敗の code を見て、unavailable ならレポートを持たない den の文にする。ほかは失敗の message。
 */
export function readFailed(error: unknown): string {
  const e = error as { code?: unknown; message?: unknown; result?: { error?: unknown } } | null | undefined;
  const code = isPortError(error) && typeof error.result?.error === "string" ? error.result.error : e?.code;
  if (code === "unavailable") return "この den はレポートを持っていません";
  switch (code) {
    case "needs_reauth":
      return "ログインが切れました。ログインし直してください";
    case "server_unavailable":
    case "upstream_error":
      return "読み込みの結果を確かめられませんでした。den に届くかを確かめてください";
    default:
      return (typeof e?.message === "string" && e.message) || "読み込みに失敗しました";
  }
}

/**
 * レポートの画面で読むもの。画面を開いている間に 1 つ作る。month は絞り込んだ月（すべての月なら null）。開き直しても、前に選んだ月のまま。
 * list は読んだ一覧（まだなら null）、listError は一覧を読めなかった理由、older は古い日を読み足している間、olderFailed は読み足せなかった（自動の読み足しを止める）。
 * months は最後に読めた md のある月（月を選び直して読んでいる間と、読めない間も、月のメニューに出す）。opened は「速報 n 本 ⌄」を押して開いた日。
 */
export function useReports() {
  const port = usePort();
  const [open] = useState(() => ++opens);
  // 絞り込んだ月と、選び直した回数と、開いた日。選び直すたびに上から読み直し（前に読んだ月に戻っても、預かった結果を使わない）、開いた日は閉じる
  const [{ month, round, opened }, setPick] = useState<{ month: string | null; round: number; opened: ReadonlySet<string> }>(() => ({ month: lastMonth, round: 0, opened: new Set() }));
  const query = useInfiniteQuery<ReportPage, unknown, InfiniteData<ReportPage, string | null>, readonly unknown[], string | null>({
    queryKey: ["reports", open, "list", month ?? "", round],
    queryFn: async ({ pageParam, signal }) => {
      const input = { limit: PAGE_DAYS, ...(month ? { month } : {}), ...(pageParam ? { before: pageParam } : {}) };
      return readPage((await port.call("list_reports", input, { signal })).payload);
    },
    initialPageParam: null,
    getNextPageParam: (last) => (last.more && last.days.length ? last.days.at(-1)!.day : undefined),
    staleTime: Infinity,
    // 読めなければ待たずに理由を出し、やり直しは「読み直す」に任せる
    retry: false,
  });
  // 送っている間の錠。描いた後に入る isFetching を待たないので、素早く 2 度押しても（スクロールが続けて届いても）1 回だけ送る
  const locks = useRef<ReturnType<typeof lockSet> | null>(null);
  locks.current ??= lockSet();
  const once = (key: string, run: () => Promise<unknown>) => {
    if (!locks.current!.take(key)) return;
    void run().finally(() => locks.current!.free(key));
  };
  const olderFailed = query.isFetchNextPageError;
  const list = query.data ? joinPages(query.data.pages) : null;
  const months = useRef<string[]>([]);
  if (list) months.current = list.months;
  return {
    list,
    months: list?.months ?? months.current,
    opened,
    /** 「速報 n 本 ⌄」を押した日 day を開く。 */
    openDay: (day: string) => setPick((p) => ({ ...p, opened: new Set([...p.opened, day]) })),
    // 「読み直す」で読んでいる間は、失敗の文でなく「読み込んでいます…」を出す
    listError: query.isError && !query.data && !query.isFetching ? readFailed(query.error) : null,
    older: query.isFetchingNextPage,
    olderFailed,
    /** 一覧を上から読み直す（読めなかったときの「読み直す」）。 */
    retry: () => once("list", () => query.refetch()),
    month,
    /** 月 m（すべての月なら null）で絞り込む。今と同じ月なら何もしない。 */
    chooseMonth: (m: string | null) => {
      if (m === month) return;
      lastMonth = m;
      setPick((p) => ({ month: m, round: p.round + 1, opened: new Set() }));
    },
    /** 古い日を読み足す。force でなければ、読み足せなかった後は読み足さない（「読み直す」を押すまで）。 */
    loadOlder: (force = false) => {
      if (!query.hasNextPage || query.isFetching || (olderFailed && !force)) return;
      once("older", () => query.fetchNextPage());
    },
    open,
  };
}
export type Reports = ReturnType<typeof useReports>;

/**
 * レポート name の中身（`get_report` の text）と、会議の記録なら小さな会議か（small。会議の記録でなければ null）。画面を開いている間だけ預かる。name が null なら読まない。
 */
export function useReportDoc(open: number, name: string | null) {
  const port = usePort();
  const query = useQuery({
    queryKey: ["reports", open, "doc", name ?? ""],
    queryFn: async ({ signal }) => {
      const p = (await port.call<{ text?: unknown; kind?: unknown; small?: unknown }>("get_report", { name }, { signal })).payload;
      return { text: typeof p?.text === "string" ? p.text : "", small: p?.kind === "meeting" ? p.small === true : null };
    },
    enabled: name !== null,
    staleTime: Infinity,
    retry: false,
  });
  const locks = useRef<ReturnType<typeof lockSet> | null>(null);
  locks.current ??= lockSet();
  return {
    // 「読み直す」で読んでいる間は、失敗の文でなく「読み込んでいます…」を出す
    error: query.isError && !query.isFetching ? readFailed(query.error) : null,
    text: query.data?.text ?? null,
    small: query.data?.small ?? null,
    retry: () => {
      if (!locks.current!.take("doc")) return;
      void query.refetch().finally(() => locks.current!.free("doc"));
    },
  };
}
