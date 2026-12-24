// リポジトリの画面が den から読むものと、押した操作。リポジトリの一覧（list_repos）、人格ごとの対応中と直近の記録（list_activity）、
// 追加・スキャン・設定・クローン・オン・オフ・ひと眠り（全員）・緊急停止。
// - 一覧は画面を開いたときと、人格の顔ぶれ（repos-model.ts の rosterKey）が変わったとき・つなぎ直したとき（stream.ts）にだけ読み直す。人格の状態と記録では読まない。
// - 対応中と直近の記録は SSE の home の通知で読み直す（keys.activity は keys.home の下）。
// - 追加の下書き・探す場所・スキャンの結果と、送っている間の様子は、画面を閉じても残す（App が 1 回だけ作る）。設定の下書きは、閉じたら捨てる。追加とスキャンからの追加は、閉じた後も続け、終わったら知らせる。
// - 押した操作は、送る前に ref の錠を掛け（useMergeStep の locked と同じ）、素早く 2 度押しても 1 回だけ送る。
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState } from "react";
import { usePort } from "./data.ts";
import { type Persona, keys } from "./den.ts";
import { HOME_RETRY, homeFailure, readHome } from "./home-read.ts";
import { useMergeModeSending, usePersonaRun } from "./members-data.ts";
import { PERSONA_ACTS, STATE_ACT, fullName } from "./members-model.ts";
import { isPortError } from "./port.ts";
import { type Activity, type Draft, type RepoItem, type RepoList, type Scan, FULL_NAME, dirFor, draftChanged, draftOf, editInput, napAllDone, normRepo, repoTitle, rosterKey, scanDoneToast } from "./repos-model.ts";
import { failedText, mergeLocks, useMergeSending } from "./work-data.ts";

const arr = <T>(v: T[] | null | undefined): T[] => (Array.isArray(v) ? v : []);

/** 設定の画面の失敗の文。 */
export function settingsFailed(error: unknown, what: string): string {
  const e = isPortError(error) ? error : null;
  switch (e?.code) {
    case "needs_reauth":
      return "ログインが切れました。ログインし直してください";
    case "server_unavailable":
    case "upstream_error":
      return `${what}の結果を確かめられませんでした。den に届くかを確かめてください`;
    default:
      return e?.result?.message || e?.message || `${what}に失敗しました`;
  }
}

/**
 * リポジトリの一覧。画面を開くたび（部品を置くたび）と、人格の顔ぶれが変わったときに読み直す。読み直す間は前の一覧を出したまま。
 * personas は人格の一覧（まだ届いていなければ null）。
 */
export function useRepoList(personas: Persona[] | null) {
  const port = usePort();
  const query = useQuery({
    queryKey: keys.repos,
    queryFn: async ({ signal }): Promise<RepoList> => {
      const p = (await port.call<Partial<RepoList>>("list_repos", {}, { signal })).payload ?? {};
      return { repos: arr(p.repos), groups: arr(p.groups) };
    },
    staleTime: Infinity,
    refetchOnMount: "always",
  });
  // 顔ぶれが変わったら読み直す。初めて届いたとき（開いたときの読みと重なる）は読まない
  const roster = personas ? rosterKey(personas) : null;
  const seen = useRef(roster);
  const { refetch } = query;
  useEffect(() => {
    if (roster === null || seen.current === roster) return;
    const first = seen.current === null;
    seen.current = roster;
    if (!first) void refetch();
  }, [roster, refetch]);
  return query;
}

/** 人格ごとの対応中と直近の記録（人格の id ごと）。SSE の home で読み直す。読めなければ、前に読めた分を出したまま（やり直し方は home-read.ts の HOME_RETRY。一覧の「読み直す」を押したらすぐ読むが、一度も読めていないままやり直している間は、次のやり直しを待つ）。 */
export function useActivity() {
  const port = usePort();
  const query = useQuery({
    queryKey: keys.activity,
    queryFn: async ({ signal }) => {
      const p = await readHome<{ personas?: Activity[] }>(port, "list_activity", {}, signal);
      return Object.fromEntries(arr(p?.personas).map((x) => [x.id, x])) as Record<string, Activity>;
    },
    staleTime: Infinity,
    ...HOME_RETRY,
  });
  return { data: query.data, isError: homeFailure(query).isError, refetch: query.refetch };
}

/**
 * 人格のオン・オフ（turn_on・turn_off）。担当の画面と同じ送り方（members-data.ts の usePersonaRun）で、同じ人格に重ねて送らない。
 * 呼んでいる間は押した先の形を出し、終わったら結果を知らせる（変わった状態は den が SSE の personas で送ってくる）。エラーの人格も turn_on で戻す（STATE_ACT）。
 */
export function usePersonaAct(onToast: (text: string) => void) {
  const persona = usePersonaRun();
  // マージ権を送っている人格も押せない。足し外し（useMergeStep）と担当の画面の切り替え（useMergeMode）の両方を見る
  const merging = useMergeSending();
  const moding = useMergeModeSending();
  /** スイッチの形。送っている間は押した先の形。 */
  const isOnNow = (p: Persona) => {
    const tool = persona.tools[p.id];
    return tool === "turn_on" ? true : tool === "turn_off" ? false : p.state === "online" || p.state === "starting";
  };
  /** 押せないか。人格の操作かマージ権を送っている間と、接続中の人格。 */
  const isLocked = (p: Persona) => persona.busy.has(p.id) || p.id in merging || moding.has(p.id) || p.state === "starting";
  const flip = (p: Persona) => {
    const a = STATE_ACT[p.state];
    const done = a && PERSONA_ACTS[a.act];
    if (!a || !done || isLocked(p) || mergeLocks.has(p.id)) return;
    const call = persona.run({ tool: a.act, id: p.id, input: { id: p.id } });
    if (!call) return;
    const text = done.done(fullName(p), p);
    call.then(() => onToast(text), (error) => onToast(failedText(error, done.what)));
  };
  return { isOnNow, isLocked, flip };
}

/** 開いているシート。edit は設定（name のリポジトリ）、napAll は「ひと眠り（全員）」の確かめ、stop は緊急停止（name のリポジトリ）の確かめ。 */
export type Sheet = { kind: "add" } | { kind: "scan" } | { kind: "edit"; name: string } | { kind: "napAll" } | { kind: "stop"; name: string } | null;

/** 追加の下書き。auto の間は、保存先をリポジトリ名から入れる。 */
export type AddDraft = { repo: string; dir: string; auto: boolean };
const EMPTY_ADD: AddDraft = { repo: "", dir: "", auto: true };

/** 「追加（n）」の結果。「閉じる」を押すか探し直すまで、スキャンを開くたびに出す。 */
export type ScanDone = { added: string[]; failed: { name: string; why: string }[] };

type State = {
  sheet: Sheet;
  draft: Draft | null;
  saving: boolean;
  editErr: string;
  add: AddDraft;
  addBusy: boolean;
  addErr: string;
  scanDir: string;
  scan: Scan | null;
  picked: string[];
  scanBusy: boolean;
  scanAdding: boolean;
  scanErr: string;
  scanDone: ScanDone | null;
  cloning: string[];
  napBusy: boolean;
  /** 緊急停止を送っているリポジトリ（短縮名）。 */
  stopping: string[];
};

const INITIAL: State = {
  sheet: null, draft: null, saving: false, editErr: "",
  add: EMPTY_ADD, addBusy: false, addErr: "",
  scanDir: "~/", scan: null, picked: [], scanBusy: false, scanAdding: false, scanErr: "", scanDone: null,
  cloning: [], napBusy: false, stopping: [],
};

/**
 * リポジトリの画面の下書きと、押した操作。open はリポジトリの画面を開いているか。閉じたら上に出したもの（シートと誤りの文）を閉じて設定の下書きを捨て、追加の下書きは残す。
 * onToast は知らせの出し方。
 */
export function useRepoSheets(open: boolean, onToast: (text: string) => void) {
  const port = usePort();
  const client = useQueryClient();
  const [s, setState] = useState(INITIAL);
  const now = useRef(s);
  now.current = s;
  const set = (patch: Partial<State> | ((s: State) => Partial<State>)) => setState((was) => {
    const next = { ...was, ...(typeof patch === "function" ? patch(was) : patch) };
    now.current = next;
    return next;
  });
  const openNow = useRef(open);
  openNow.current = open;
  // 閉じたら、出していたシートと誤りの文を閉じる（設定の下書きは捨て、追加の下書き・探す場所・スキャンの結果は残す）
  const [openWas, setOpenWas] = useState(open);
  if (open !== openWas) {
    setOpenWas(open);
    if (!open && (s.sheet || s.editErr || s.addErr || s.scanErr)) setState({ ...s, sheet: null, draft: null, editErr: "", addErr: "", scanErr: "" });
  }
  // 送る前に掛ける錠（素早く 2 度押しても 1 回だけ送る）
  const locked = useRef(new Set<string>());
  const take = (key: string) => {
    if (locked.current.has(key)) return false;
    locked.current.add(key);
    return true;
  };
  const free = (key: string) => void locked.current.delete(key);

  const list = () => client.getQueryData<RepoList>(keys.repos) ?? null;
  const rowByName = (name: string | null) => (name === null ? null : (list()?.repos.find((r) => r.name === name) ?? null));
  /** 一覧の 1 件を、ツールが返した行に差し替える。 */
  const putRow = (row: Partial<RepoItem> | null | undefined) => {
    if (!row?.name) return;
    client.setQueryData<RepoList>(keys.repos, (l) => l && { ...l, repos: l.repos.map((r) => (r.name === row.name ? { ...r, ...row } : r)) });
  };
  const reload = () => void client.invalidateQueries({ queryKey: keys.repos });
  const sheetKind = () => (openNow.current ? now.current.sheet?.kind ?? null : null);

  /* ---------- シートの開け閉め ---------- */
  const openAdd = () => set({ sheet: { kind: "add" }, addErr: "", scanErr: "" });
  const openScan = () => set({ sheet: { kind: "scan" }, addErr: "", scanErr: "" });
  const openEdit = (name: string) => {
    const r = rowByName(name);
    if (r) set({ sheet: { kind: "edit", name }, draft: draftOf(r), editErr: "" });
  };
  const openNapAll = () => {
    if (!now.current.napBusy) set({ sheet: { kind: "napAll" } });
  };
  const openStop = (name: string) => {
    if (!now.current.stopping.includes(name)) set({ sheet: { kind: "stop", name } });
  };
  /**
   * シートを閉じる。clear なら（スキャンの「閉じる」）、出していた結果を片付ける。スキャンから追加している間は閉じない
   * （戻る・レールで画面ごと閉じたときは、追加を裏で続け、結果は次に開いたときに出す）。追加のフィールドは、追加している間に閉じても追加を続け、終わったら知らせる。
   */
  const close = ({ clear = false } = {}) => {
    const st = now.current;
    if (st.scanAdding && st.sheet?.kind === "scan") return;
    set({ sheet: null, draft: null, editErr: "", ...(clear ? { scanDone: null } : {}) });
  };

  /* ---------- 設定 ---------- */
  const setDraft = (patch: Partial<Draft>) => {
    const st = now.current;
    if (st.draft && !st.saving) set({ draft: { ...st.draft, ...patch }, editErr: "" });
  };
  /** 保存して閉じる。変わっていなければ書かない。待つ間に閉じていたら、失敗は知らせに出す。 */
  const save = async () => {
    const st = now.current;
    const name = st.sheet?.kind === "edit" ? st.sheet.name : null;
    const r = rowByName(name), d = st.draft;
    if (!r || !d || st.saving || !take("save")) return;
    if (!draftChanged(r, d)) {
      free("save");
      return close();
    }
    set({ saving: true, editErr: "" });
    try {
      const row = (await port.call<Partial<RepoItem>>("edit_repo", editInput(r, d))).payload ?? {};
      const next = { ...r, ...row };
      putRow(next);
      set((x) => ({ saving: false, ...(x.sheet?.kind === "edit" && x.sheet.name === r.name ? { sheet: null, draft: null } : {}) }));
      onToast(`${repoTitle(next)} を保存しました`);
    } catch (error) {
      const text = settingsFailed(error, "保存");
      const shown = sheetKind() === "edit" && (now.current.sheet as { name: string }).name === r.name;
      set(shown ? { saving: false, editErr: text } : { saving: false });
      if (!shown) onToast(text);
    } finally {
      free("save");
    }
  };

  /* ---------- 追加 ---------- */
  const addInput = (field: "repo" | "dir", value: string) => {
    const a = { ...now.current.add, [field]: value };
    if (field === "repo" && a.auto) a.dir = dirFor(value);
    // 保存先を手で書いたら、リポジトリ名に合わせて書き換えない（消したら、また合わせる）
    if (field === "dir") a.auto = value.trim() === "";
    set({ add: a, addErr: "" });
  };
  const submitAdd = async () => {
    const st = now.current;
    if (st.addBusy) return;
    const repo = normRepo(st.add.repo), dir = st.add.dir.trim();
    if (!FULL_NAME.test(repo)) return set({ addErr: "GitHub のリポジトリを owner/repo の形で書いてください" });
    if (!dir) return set({ addErr: "保存先を書いてください" });
    if (!take("add")) return;
    set({ addBusy: true, addErr: "" });
    try {
      const r = (await port.call<{ name?: string; cloned?: boolean }>("add_repo", { repo, dir })).payload ?? {};
      set((x) => ({ addBusy: false, add: EMPTY_ADD, ...(x.sheet?.kind === "add" ? { sheet: null } : {}) }));
      onToast(`${r.name || repo} を追加しました${r.cloned ? "（クローンしました）" : ""}`);
      reload();
    } catch (error) {
      const text = settingsFailed(error, "追加");
      const shown = sheetKind() === "add";
      set({ addBusy: false, addErr: text });
      if (!shown) onToast(text);
    } finally {
      free("add");
    }
  };

  /* ---------- スキャン ---------- */
  const runScan = async () => {
    const st = now.current;
    if (st.scanBusy || st.scanAdding || !take("scan")) return;
    const dir = st.scanDir.trim() || "~/";
    set({ scanBusy: true, scanErr: "", scanDone: null });
    try {
      const p = (await port.call<Partial<Scan>>("preview_scan", { dir })).payload ?? {};
      const scan = { candidates: arr(p.candidates), conflicts: arr(p.conflicts), skipped: arr(p.skipped) };
      // 追加できるものには、初めからチェックを入れておく
      set({ scanBusy: false, scan, picked: scan.candidates.map((c) => c.path) });
    } catch (error) {
      set({ scanBusy: false, scan: null, picked: [], scanErr: settingsFailed(error, "スキャン") });
    } finally {
      free("scan");
    }
  };
  const pick = (path: string, on: boolean) => set((x) => ({ picked: [...x.picked.filter((p) => p !== path), ...(on ? [path] : [])] }));
  /**
   * チェックを入れた候補を 1 つずつ追加する。している間は、スキャンを開いたままにする。終わったら、追加できたもの（add_repo が返した名前）と、できなかったもの（理由を添える）を出す。
   * 候補から外すのは追加できたものだけ。スキャンを開いていなければ（戻る・レールで離れた後）、知らせに出す。
   */
  const addPicked = async () => {
    const st = now.current;
    const scan = st.scan;
    if (!scan || st.scanAdding || st.scanBusy) return;
    const picks = scan.candidates.filter((c) => st.picked.includes(c.path));
    if (!picks.length || !take("scanAdd")) return;
    set({ scanAdding: true, scanErr: "", scanDone: null });
    const added = new Set<string>(), names: string[] = [], failed: ScanDone["failed"] = [];
    for (const c of picks) {
      try {
        const r = (await port.call<{ name?: string }>("add_repo", { repo: c.repo, dir: c.path })).payload ?? {};
        added.add(c.path);
        names.push(r.name || c.name);
      } catch (error) {
        failed.push({ name: c.name, why: settingsFailed(error, "追加") });
      }
    }
    free("scanAdd");
    set((x) => ({
      scanAdding: false,
      scan: x.scan && { ...x.scan, candidates: x.scan.candidates.filter((c) => !added.has(c.path)) },
      picked: x.picked.filter((p) => !added.has(p)),
      scanDone: { added: names, failed },
    }));
    if (added.size) reload();
    if (sheetKind() !== "scan") onToast(scanDoneToast(names.length, failed.length));
  };

  /* ---------- クローン ---------- */
  const clone = async (name: string) => {
    if (!take(`clone:${name}`)) return;
    set((x) => ({ cloning: [...x.cloning, name] }));
    try {
      const row = (await port.call<Partial<RepoItem>>("clone_repo", { name })).payload ?? {};
      putRow(row);
      const r = rowByName(name);
      onToast(`${r ? repoTitle(r) : name} をクローンしました`);
    } catch (error) {
      onToast(settingsFailed(error, "クローン"));
      reload();
    } finally {
      free(`clone:${name}`);
      set((x) => ({ cloning: x.cloning.filter((n) => n !== name) }));
    }
  };

  /* ---------- ひと眠り（全員） ---------- */
  /** 確かめの「ひと眠りを頼む」。確かめを閉じて ask_nap_all を呼び、頼んだ数を知らせに出す。 */
  const napAll = async () => {
    if (now.current.napBusy || !take("nap")) return;
    set({ sheet: null, napBusy: true });
    try {
      const r = (await port.call<{ now?: number; later?: number }>("ask_nap_all", {})).payload ?? {};
      onToast(napAllDone(r));
    } catch (error) {
      onToast(failedText(error, "ひと眠りの声かけ"));
    } finally {
      free("nap");
      set({ napBusy: false });
    }
  };

  /* ---------- 緊急停止 ---------- */
  /** 確かめの「緊急停止」。確かめを閉じて emergency_stop を呼び、止め終わったら知らせる（帯は、den が SSE で送ってくる様子で先に出る）。止めきれなかった人格があれば、名前と理由を出す。 */
  const stop = async (name: string) => {
    if (!take(`stop:${name}`)) return;
    const r = rowByName(name);
    set((x) => ({ sheet: null, stopping: [...x.stopping, name] }));
    try {
      const failed = arr((await port.call<{ failed?: { name: string; message: string }[] }>("emergency_stop", { repo: name })).payload?.failed);
      onToast(failed.length ? `緊急停止に失敗した人格があります。${failed.map((f) => `${f.name}: ${f.message}`).join("、")}` : `${r ? repoTitle(r) : name} を緊急停止しました`);
    } catch (error) {
      onToast(failedText(error, "緊急停止"));
    } finally {
      free(`stop:${name}`);
      set((x) => ({ stopping: x.stopping.filter((n) => n !== name) }));
    }
  };

  return {
    ...s,
    sheet: open ? s.sheet : null,
    openAdd,
    openScan,
    openEdit,
    openNapAll,
    openStop,
    close,
    setDraft,
    save,
    addInput,
    submitAdd,
    setScanDir: (scanDir: string) => set({ scanDir }),
    runScan,
    pick,
    addPicked,
    clone,
    napAll,
    stop,
  };
}
export type RepoSheets = ReturnType<typeof useRepoSheets>;
