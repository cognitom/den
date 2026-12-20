// 会議と共有のメモリの画面が den から読むものと、押した操作。
// - 会議の様子（get_meeting）と共有のメモリの一覧（list_shared_memory）は、画面を開くたびに読み直す。項目の本文（get_shared_memory）は、開いた項目だけを読む。
// - 開いている間の読み直しは、den の知らせで要るものだけにする。会議の始まりと終わりで den は人格の一覧のリビジョンを上げて送る（SSE の personas）ので、リビジョンが変わったら会議の様子だけを読み直し、
//   会議が終わったと分かったら（会議の結果で項目が替わる）一覧も読み直す。頻度を替えている間・会議を開いている間に届いたら、終わってから 1 回読み直す。
// - 頻度・会議を開く・コアルールの印は、送る前に錠を掛け（work-data.ts の lockSet）、素早く 2 度押しても 1 回だけ送る。容量は押した数だけ順に送る。
// - 開いた項目は、幅を替えても保つ（App が 1 回だけ作る）。開き直したら閉じる。
import { useEffect, useRef, useState } from "react";
import { usePersonas, usePort } from "./data.ts";
import { settingsFailed } from "./repos-data.ts";
import { type Frequency, type Meeting, type MemoryItem, CAPACITY_MAX, meetingOf, memoryOf } from "./settings-model.ts";
import { denCode } from "./store-data.ts";
import { lockSet } from "./work-data.ts";

/** 項目の本文。at は読んだときの updated_at。読んでいる間は loading。 */
export type Body = { at: number | undefined; text?: string; error?: string; loading?: boolean };

type State = {
  meeting: Meeting | null;
  meetingErr: string;
  meetingLoading: boolean;
  /** − と ＋ で押した、den からまだ返事のない増減の合計。 */
  cap: number;
  /** 頻度を替えている間は { frequency }（替えた先）、会議を開いている間は { open: true }。 */
  busy: { frequency: Frequency } | { open: true } | null;
  items: MemoryItem[] | null;
  rules: MemoryItem[];
  listErr: string;
  listLoading: boolean;
  /** 開いた項目の key。 */
  opened: string | null;
  /** コアルールの印を替えている項目の name。 */
  coreBusy: string | null;
  bodies: ReadonlyMap<string, Body>;
};
const INITIAL: State = { meeting: null, meetingErr: "", meetingLoading: false, cap: 0, busy: null, items: null, rules: [], listErr: "", listLoading: false, opened: null, coreBusy: null, bodies: new Map() };

/** 送っている間の錠。画面を開き直しても（部品を置き直しても）同じ錠を使う。 */
const locks = lockSet();

/** 会議と共有のメモリの画面の様子と操作。open は画面を開いているか。onToast は知らせの出し方。 */
export function useMeeting(open: boolean, onToast: (text: string) => void) {
  const port = usePort();
  const personas = usePersonas();
  const [s, setState] = useState(INITIAL);
  const now = useRef(s);
  now.current = s;
  const set = (patch: Partial<State> | ((s: State) => Partial<State>)) => setState((was) => {
    const next = { ...was, ...(typeof patch === "function" ? patch(was) : patch) };
    now.current = next;
    return next;
  });

  const openNowRef = useRef(open);
  openNowRef.current = open;
  /** 読み込みの番号。替える操作の前と後にも上げ、走っている読み込みを古いものにする（替える前の様子で上書きしない）。 */
  const meetingRound = useRef(0);
  const listRound = useRef(0);
  /** 容量を順に送る鎖と、その世代（断られたら上げて、積んである残りを捨てる。閉じて開き直しても上げず、送り続ける）。 */
  const capChain = useRef(Promise.resolve());
  const capGen = useRef(0);
  /** 替えている間に知らせが届いたか（終わったら 1 回読み直す）。 */
  const waiting = useRef(false);

  /** 一番後に始めた読み込みの番号。替える操作で番号が上がって古くなった読み込みでも、それが一番後の読み込みなら読んでいる印を下ろす（「読み直す」を効かせる）。 */
  const meetingLast = useRef(0);
  const listLast = useRef(0);

  /**
   * den の返した会議の様子 p を当てる（読み込み・頻度を替える・会議を開く・容量を替える、のどれの答えでも）。patch はいっしょに当てるもの。
   * 会議が終わったら（running が消えたら）、その結果で項目が替わるので一覧も読み直す。
   */
  const applyMeeting = (p: Record<string, unknown> | undefined, patch: (x: State) => Partial<State> = () => ({})) => {
    const was = now.current.meeting;
    const next = meetingOf(p);
    set((x) => ({ ...patch(x), meeting: next }));
    if (was?.running && !next.running) void loadList();
  };

  const loadMeeting = async () => {
    const mine = ++meetingRound.current;
    meetingLast.current = mine;
    set({ meetingErr: "", meetingLoading: true });
    /** 古くなった。一番後の読み込みなら、読んでいる印だけを下ろす。 */
    const stale = () => {
      if (mine !== meetingRound.current) {
        if (meetingLast.current === mine) set({ meetingLoading: false });
        return true;
      }
      return false;
    };
    try {
      const p = (await port.call<Record<string, unknown>>("get_meeting", {})).payload;
      if (stale()) return;
      applyMeeting(p, () => ({ meetingLoading: false }));
    } catch (error) {
      if (stale()) return;
      set({ meetingLoading: false, meetingErr: denCode(error) === "unavailable" ? "この den は会議を持っていません" : settingsFailed(error, "読み込み") });
    }
  };

  /** 項目の本文を読む（まだ読んでいないか、書き換わったか、読めなかったときだけ）。 */
  const loadBody = async (item: MemoryItem | undefined) => {
    if (!item) return;
    const had = now.current.bodies.get(item.key);
    if (had && had.at === item.updated_at && !had.error) return;
    const mine: Body = { at: item.updated_at, loading: true };
    const put = (b: Body) => set((x) => ({ bodies: new Map(x.bodies).set(item.key, b) }));
    put(mine);
    let next: Body;
    try {
      const p = (await port.call<{ text?: unknown }>("get_shared_memory", { name: item.name })).payload;
      next = { at: item.updated_at, text: typeof p?.text === "string" ? p.text : "" };
    } catch (error) {
      next = { at: item.updated_at, error: settingsFailed(error, "読み込み") };
    }
    // 読んでいる間に開き直した（読み直した）ら、後の読み込みに任せる
    if (now.current.bodies.get(item.key) !== mine) return;
    put(next);
  };
  const itemOf = (key: string | null) => (key === null ? undefined : [...(now.current.items ?? []), ...now.current.rules].find((i) => i.key === key));

  const loadList = async () => {
    const mine = ++listRound.current;
    listLast.current = mine;
    set({ listErr: "", listLoading: true });
    const stale = () => {
      if (mine !== listRound.current) {
        if (listLast.current === mine) set({ listLoading: false });
        return true;
      }
      return false;
    };
    try {
      const p = (await port.call<{ items?: unknown; bundled?: unknown }>("list_shared_memory", {})).payload;
      if (stale()) return;
      const { items, rules } = memoryOf(p);
      const all = [...items, ...rules];
      set((x) => {
        // 書き換わった項目の本文は読み直す（den のルールは updated_at を持たず、den の版と一緒にしか変わらない）。開いた項目が一覧からなくなったら閉じる
        const bodies = new Map([...x.bodies].filter(([key, b]) => all.some((i) => i.key === key && i.updated_at === b.at)));
        return { items, rules, bodies, listLoading: false, opened: x.opened && all.some((i) => i.key === x.opened) ? x.opened : null };
      });
      void loadBody(itemOf(now.current.opened));
    } catch (error) {
      if (stale()) return;
      set({ listLoading: false, listErr: settingsFailed(error, "読み込み") });
    }
  };

  // 開いたら読み直す（前に開いたときの様子は出さない。頻度・スイッチ・「今すぐ開く」は読むまで押せない）。描く前に戻す
  const [openWas, setOpenWas] = useState(false);
  if (open !== openWas) {
    setOpenWas(open);
    if (open) {
      // 閉じた後も送っている容量（capChain）は捨てない。送り終えていない分（cap）も残し、読み直した容量に足して出す
      waiting.current = false;
      setState((x) => (now.current = { ...INITIAL, busy: x.busy, coreBusy: x.coreBusy, cap: x.cap }));
    }
  }
  useEffect(() => {
    if (!open) return;
    void loadMeeting();
    void loadList();
    // 読むのは開いたときだけ
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  // 会議の始まりと終わりで、den は人格の一覧のリビジョン（daemon.versions.personas）を上げる。開いている間だけ、den の起動時刻かこのリビジョンが変わったら会議の様子を読み直す。
  // 人格の状態が替わっただけの一覧では読まない。開いたときの一覧（初めの描画で見たもの）でも読まない
  const daemon = personas.data?.daemon;
  const versions = daemon?.versions as { personas?: unknown } | undefined;
  const listKey = daemon ? `${String(daemon.started_at)}/${String(versions?.personas)}` : null;
  const seenKey = useRef<string | null>(null);
  useEffect(() => {
    const was = seenKey.current;
    seenKey.current = listKey;
    if (!open || was === null || was === listKey || !listKey) return;
    if (now.current.busy) waiting.current = true;
    else void loadMeeting();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [listKey, open]);
  /** 替え終えた。その間に知らせが届いていたら、1 回読み直す。 */
  const settled = () => {
    if (!waiting.current) return;
    waiting.current = false;
    if (openNowRef.current) void loadMeeting();
  };

  /** 会議の様子を替えるツール tool を呼ぶ（頻度を替える・会議を開く）。busy は替えている間の印、failText は断られたときの文。 */
  const change = async (tool: string, input: object, busy: State["busy"], failText: (error: unknown) => string) => {
    if (!locks.take("meeting")) return;
    set({ busy });
    meetingRound.current += 1;
    try {
      const p = (await port.call<Record<string, unknown>>(tool, input)).payload;
      meetingRound.current += 1;
      applyMeeting(p, () => ({ busy: null, meetingLoading: false }));
    } catch (error) {
      set({ busy: null });
      onToast(failText(error));
      void loadMeeting();
    } finally {
      locks.free("meeting");
    }
    settled();
  };

  /** 頻度を替える。替えている間は選んだ先を出し、ほかのボタンを押せない。断られたら知らせ、読み直す。 */
  const setFrequency = (frequency: Frequency) => {
    const m = now.current.meeting;
    if (!m || m.running || now.current.busy || m.frequency === frequency) return;
    void change("set_meeting_frequency", { frequency }, { frequency }, (error) => settingsFailed(error, "頻度の切り替え"));
  };

  /** 会議をすぐ開く（頻度が手動のとき）。断られたら（会議中、会議を持たない den）知らせ、読み直す。 */
  const openNow = () => {
    const m = now.current.meeting;
    if (!m || m.running || m.frequency !== "manual" || now.current.busy) return;
    void change("open_meeting", {}, { open: true }, (error) => (denCode(error) === "unavailable" ? "この den では会議を開けません（連絡係かサポートがありません）" : settingsFailed(error, "会議の開始")));
  };

  /**
   * メモリの容量を delta（1 か -1）だけ替える。1 回押すごとに 1 回、増減を den に送る（den が同じ間に上げた容量を打ち消さない）。
   * 送り終えていない分は cap に足しておき、画面の数は den の返した容量にそれを足して出す。断られたか、返事に容量がなければ、そこでやめて知らせ、読み直す。
   */
  const stepCapacity = (delta: 1 | -1) => {
    const m = now.current.meeting;
    if (!m || m.memory_capacity === null) return;
    const shown = m.memory_capacity + now.current.cap;
    if (shown + delta < 0 || shown + delta > CAPACITY_MAX) return;
    set({ cap: now.current.cap + delta });
    const gen = capGen.current;
    capChain.current = capChain.current.then(async () => {
      if (gen !== capGen.current) return;
      try {
        meetingRound.current += 1;
        const p = (await port.call<Record<string, unknown>>("step_memory_capacity", { delta })).payload;
        // 送っている間に前のものが断られたら、残りは捨てる
        if (gen !== capGen.current) return;
        if (typeof p?.memory_capacity !== "number" || !Number.isFinite(p.memory_capacity)) throw new Error("den の返事にメモリの容量がありません");
        meetingRound.current += 1;
        applyMeeting(p, (x) => ({ cap: x.cap - delta }));
      } catch (error) {
        if (gen !== capGen.current) return;
        capGen.current += 1;
        set({ cap: 0 });
        onToast(settingsFailed(error, "メモリの容量の変更"));
        void loadMeeting();
      }
    });
  };

  /** 項目 name をコアルールに入れる・外す（set_shared_memory_core）。替えている間は星を押せない。断られたら知らせ、一覧を読み直す。 */
  const toggleCore = async (name: string) => {
    const item = now.current.items?.find((i) => i.name === name);
    if (!item || now.current.coreBusy || !locks.take("core")) return;
    const core = !item.core;
    set({ coreBusy: name });
    listRound.current += 1;
    try {
      const p = (await port.call<{ core?: unknown }>("set_shared_memory_core", { name, core })).payload;
      listRound.current += 1;
      const got = typeof p?.core === "boolean" ? p.core : core;
      set((x) => ({ coreBusy: null, listLoading: false, items: x.items && x.items.map((i) => (i.name === name ? { ...i, core: got } : i)) }));
      onToast(`「${item.title || name}」を${got ? "コアルールにしました" : "コアルールから外しました"}`);
    } catch (error) {
      set({ coreBusy: null });
      onToast(settingsFailed(error, "コアルールの切り替え"));
      void loadList();
    } finally {
      locks.free("core");
    }
  };

  /** 行を押した。開いていれば閉じ、閉じていれば開いて本文を読む。 */
  const toggleOpen = (key: string) => {
    if (now.current.opened === key) return set({ opened: null });
    set({ opened: key });
    void loadBody(itemOf(key));
  };

  return {
    ...s,
    setFrequency,
    openNow,
    stepCapacity,
    toggleCore: (name: string) => void toggleCore(name),
    toggleOpen,
    /** 会議の様子を読めなかったときの「読み直す」。 */
    retryMeeting: () => {
      if (!now.current.meetingLoading) void loadMeeting();
    },
    /** 一覧を読めなかったときの「読み直す」。 */
    retryList: () => {
      if (!now.current.listLoading) void loadList();
    },
    /** 本文を読めなかったときの「読み直す」。 */
    retryBody: (key: string) => void loadBody(itemOf(key)),
  };
}
export type MeetingState = ReturnType<typeof useMeeting>;
