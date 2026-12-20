// フィルターの画面（FilterView.tsx）が den から読むものと、送る操作。カスタムフィルター（get_custom_filter・save_custom_filter）、
// 標準フィルター（list_filters・set_filter_off）、ログフィルター（list_log_filter・set_log_filter）。
// どれも den の変化の通知（SSE）に載らないので、知らせでは読み直さない。画面を開いたときと、ほかのフィルターの画面から移ったときと、
// 操作を断られた後に読み直す。カスタムフィルターは、作り直している間だけ（den が作り直しの終わりを知らせないので）、カスタムフィルターか標準フィルターの画面を開いている間 POLL ごとに読み直す。
// 一度読めたものは、読み直しに失敗しても出したままにする（TanStack Query は失敗しても前の答えを残す）。
import { useIsMutating, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useRef } from "react";
import { usePort } from "./data.ts";
import { type CustomFilter, type FilterBuild, type FilterPage, IDLE, type LogFilter, type StdFilters, applyLogChoice, readCustom, readLog, readStd } from "./filter-model.ts";
import { limited } from "./limit.ts";
import { isPortError } from "./port.ts";
import { lockSet } from "./work-data.ts";

/** 作り直している間に、様子を読み直す間（ms）。保存と切り替えは limit.ts の limited で時間を限る（den が返さなくても、錠を外して押せるようにする）。 */
export const POLL = 4000;

/**
 * 設定の画面の失敗の文。what は「読み込み」「保存」など。
 * den が断ったときは、den の答えの文（web-port.js が error の message か error を入れた message）をそのまま出す。
 */
export function settingsFail(error: unknown, what: string): string {
  const e = isPortError(error) ? error : (error as { code?: unknown; message?: unknown } | null | undefined);
  switch (e?.code) {
    case "needs_reauth":
      return "ログインが切れました。ログインし直してください";
    case "server_unavailable":
    case "upstream_error":
      return `${what}の結果を確かめられませんでした。den に届くかを確かめてください`;
    default:
      return (typeof e?.message === "string" && e.message) || `${what}に失敗しました`;
  }
}

/**
 * 保存の錠と、送っている様子の鍵。画面を閉じて開き直しても同じものを使い、保存を送っている間は開き直した画面でも送らず、送っている様子を出す。
 * 送る呼び出しは limited で時間を限るので、den が返さなくても錠は外れる。
 */
const saveLock = lockSet();
const SAVE = "save";
const SAVE_KEY = ["filter_save"] as const;

/** 問い合わせの鍵。open は画面を開いた回数、round はその画面を前に読んだ内容を捨てて読み直した回数。 */
export const filterKey = (open: number, page: FilterPage, round: number) => ["filter", open, page, round] as const;

/** 読んだ答えと、出す失敗の文。読み直している間は失敗の文を出さない（「読み込んでいます…」か、前の答えを出す）。 */
function shown<T>(q: { data: T | undefined; isError: boolean; isFetching: boolean; error: unknown }) {
  return { data: q.data ?? null, error: q.isError && !q.isFetching ? settingsFail(q.error, "読み込み") : null };
}

/**
 * フィルターの画面で読むものと送るもの。open は画面を開いた回数、page は開いている画面、rounds は画面ごとの読み直しの回数。
 * onToast は、画面を離れた後に断られた保存と、断られた切り替えの知らせ。pageNow は今開いている画面（保存を断られたときに、カスタムフィルターの画面にいるかを見る）。
 */
export function useFilterData({ open, page, rounds, onToast, pageNow, draftNow, setDraft, setSaveErr }: {
  open: number;
  page: FilterPage;
  rounds: Record<FilterPage, number>;
  onToast: (text: string) => void;
  pageNow: () => FilterPage | null;
  /** 今の打ちかけ（保存の答えが届いたときに、送った後も打ち続けていたかを見る）と、その書き方。 */
  draftNow: () => string | null;
  setDraft: (draft: string | null) => void;
  /** 保存を断られた理由（保存の段の上に出す）の書き方。 */
  setSaveErr: (text: string) => void;
}) {
  const port = usePort();
  const client = useQueryClient();
  const customKey = filterKey(open, "custom", rounds.custom);
  const stdKey = filterKey(open, "std", rounds.std);
  const logKey = filterKey(open, "log", rounds.log);
  const custom = useQuery({
    queryKey: customKey,
    queryFn: async ({ signal }) => readCustom((await port.call("get_custom_filter", {}, { signal })).payload, IDLE),
    // 標準フィルターの画面でも読み続ける（カスタムフィルターに戻ったときに、作り直しの様子を待たずに出す）
    enabled: page === "custom" || page === "std",
    staleTime: Infinity,
    retry: false,
    refetchInterval: (q) => (q.state.data?.build.state === "building" ? POLL : false),
  });
  const std = useQuery({
    queryKey: stdKey,
    queryFn: async ({ signal }) => readStd((await port.call("list_filters", {}, { signal })).payload),
    enabled: page === "std",
    staleTime: Infinity,
    retry: false,
  });
  const log = useQuery({
    queryKey: logKey,
    queryFn: async ({ signal }) => readLog((await port.call("list_log_filter", {}, { signal })).payload),
    enabled: page === "log",
    staleTime: Infinity,
    retry: false,
  });

  // 送っている間と「読み直す」の錠。描いた後に入る「送っている間」を待たないので、素早く 2 度押しても 1 回だけ送る。
  // 送る呼び出しは limited で時間を限るので、den が返さなくても錠は外れる
  const locks = useRef<ReturnType<typeof lockSet> | null>(null);
  locks.current ??= lockSet();
  const lock = locks.current;
  const reread = (key: readonly unknown[]) => void client.invalidateQueries({ queryKey: key, exact: true });
  const retry = (name: FilterPage, key: readonly unknown[]) => {
    if (!lock.take(`read-${name}`)) return;
    void client.refetchQueries({ queryKey: key, exact: true }).finally(() => lock.free(`read-${name}`));
  };

  // カスタムフィルターの、ほかに開いた画面の問い合わせ（保存を送った後に閉じて開き直した画面）
  const otherCustom = (q: { queryKey: readonly unknown[] }) => q.queryKey[0] === "filter" && q.queryKey[2] === "custom" && q.queryKey[1] !== open;
  const save = useMutation({
    mutationKey: SAVE_KEY,
    networkMode: "always",
    mutationFn: (text: string) => limited(async (signal) => ({ text, got: readCustom((await port.call("save_custom_filter", { text }, { signal })).payload, { state: "building", started_at: Date.now(), failures: [] } satisfies FilterBuild) })),
    onSuccess: ({ text, got }) => {
      client.setQueryData<CustomFilter>(customKey, { ...got, text: got.text ?? text });
      // 送った後に閉じて開き直した画面は、作り直しの様子を読み直す
      void client.invalidateQueries({ predicate: otherCustom });
      // 保存した後も打ち続けていれば、その分は打ちかけに残す
      const left = draftNow();
      setDraft(left !== null && left !== text ? left : null);
    },
    onError: (error) => {
      // カスタムフィルターの画面を離れていれば（閉じた、ログフィルターに戻った）、知らせで伝える
      setSaveErr(settingsFail(error, "保存"));
      if (pageNow() !== "custom") onToast(settingsFail(error, "保存"));
      reread(customKey);
      void client.invalidateQueries({ predicate: otherCustom });
    },
    onSettled: () => saveLock.free(SAVE),
  });
  // 保存を送っている間（閉じて開き直した画面でも）
  const saving = useIsMutating({ mutationKey: SAVE_KEY }) > 0;

  const toggle = useMutation({
    networkMode: "always",
    mutationFn: ({ id, off }: { id: string; off: boolean }) => limited(async (signal) => (await port.call<{ off_ids?: unknown }>("set_filter_off", { id, off }, { signal })).payload),
    onSuccess: (p, { id, off }) => {
      client.setQueryData<StdFilters>(stdKey, (d) => {
        if (!d) return d;
        const ids = Array.isArray(p?.off_ids) ? (p.off_ids as string[]) : off ? [...d.off.filter((x) => x !== id), id] : d.off.filter((x) => x !== id);
        return { ...d, off: ids };
      });
    },
    onError: (error) => {
      onToast(settingsFail(error, "フィルターの切り替え"));
      // どこまで替わったか分からないので、OFF の一覧（と読めない理由）を読み直す
      reread(stdKey);
    },
    onSettled: () => lock.free("std"),
  });

  const setLog = useMutation({
    networkMode: "always",
    mutationFn: ({ name, choice }: { name: string; choice: "on" | "off" | "default" }) => limited(async (signal) => (await port.call("set_log_filter", { name, choice }, { signal })).payload),
    onSuccess: (p, { name, choice }) => client.setQueryData<LogFilter>(logKey, (d) => d && applyLogChoice(d, name, choice, p)),
    onError: (error) => {
      onToast(settingsFail(error, "ログフィルターの切り替え"));
      reread(logKey);
    },
    onSettled: () => lock.free("log"),
  });

  return {
    custom: shown(custom),
    std: shown(std),
    log: shown(log),
    retryCustom: () => retry("custom", customKey),
    retryStd: () => retry("std", stdKey),
    retryLog: () => retry("log", logKey),
    /**
     * 前に読んだ内容を残したまま、裏で読み直す（標準フィルターとカスタムフィルターの行き来、ログフィルターに戻ったとき）。
     * まだ読んでいなければ何もしない（初めて開いた画面の読み込みを取り消して、2 度送らない）。
     */
    reread: (p: FilterPage) => {
      const key = p === "custom" ? customKey : p === "std" ? stdKey : logKey;
      if (client.getQueryData(key) !== undefined) reread(key);
    },
    saving,
    /** text を保存する。送っている間は（閉じて開き直した画面でも）送らない。 */
    save: (text: string) => {
      if (!saveLock.take(SAVE)) return;
      setSaveErr("");
      save.mutate(text);
    },
    /** 標準フィルター id を OFF・ON にする（command.switch に書き、すぐ効く）。替えている間は、どのスイッチも送らない。 */
    stdBusy: toggle.isPending ? toggle.variables.id : null,
    toggleStd: (id: string, off: boolean) => {
      if (!lock.take("std")) return;
      toggle.mutate({ id, off });
    },
    /** 名前 name を on・off・既定（default）にする（log.switch に書き、すぐ効く）。替えている間は、どのスイッチも送らない。 */
    logBusy: setLog.isPending ? setLog.variables.name : null,
    setLog: (name: string, choice: "on" | "off" | "default") => {
      if (!lock.take("log")) return;
      setLog.mutate({ name, choice });
    },
  };
}
export type FilterData = ReturnType<typeof useFilterData>;
