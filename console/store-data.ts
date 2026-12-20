// 保存とバックアップの画面が den から読むものと、押した操作。設定のバックアップ先と送った様子（get_backup）、ON/OFF（connect_backup・set_backup_sync）。
// - 読むのは画面を開いたときと「読み直す」と、ON/OFF を替えた後だけ（設定のバックアップは den の変化の通知に載らないので、知らせでは読み直さない）。
// - 前に開いたときの様子は、読み直すまで出すだけにし、スイッチを押せない（古い ON/OFF とつなぎ先で替えない）。
// - ON/OFF を替えている間は、画面を閉じても続ける。断られたら、次に開いたときに打ったバックアップ先と理由を出す（App が 1 回だけ作る）。
// - 送る前に錠を掛け（work-data.ts の lockSet）、素早く 2 度押しても 1 回だけ送る。
import { useEffect, useRef, useState } from "react";
import { usePort } from "./data.ts";
import { isPortError } from "./port.ts";
import { settingsFailed } from "./repos-data.ts";
import { type Canon, canonOf, draftOf, githubRepo, remoteName, sameRemote, syncing } from "./settings-model.ts";
import { lockSet } from "./work-data.ts";

/** den の失敗の種類。den の答えの error（HTTP サーバーでは tool_error のボディの error）、なければ失敗の code。 */
export function denCode(error: unknown): string | null {
  if (isPortError(error) && typeof error.result?.error === "string") return error.result.error;
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === "string" ? code : null;
}

/** ON/OFF を替えている間。on は替えた先、repo はバックアップ先、connect は connect_backup でつなぐか。 */
export type StoreBusy = { on: boolean; repo: string; connect: boolean };

type State = {
  /** get_backup の結果。まだ読んでいなければ null。 */
  canon: Canon | null;
  /** canon が開いてから読んだ今の様子か。読み直すまでは、スイッチを押せない。 */
  ready: boolean;
  /** 読んでいる間（「読み直す」で読み直している間も）。 */
  loading: boolean;
  /** 読めなかった理由。 */
  err: string;
  /** バックアップ先の下書き。null なら、つなぎ先か `<gh のアカウント>/den-config`。 */
  draft: string | null;
  busy: StoreBusy | null;
  /** ON にして断られた理由。バックアップ先の下に出す。 */
  fail: string;
};
const INITIAL: State = { canon: null, ready: false, loading: false, err: "", draft: null, busy: null, fail: "" };

/** ON/OFF を送っている間の錠。画面を開き直しても（部品を置き直しても）同じ錠を使う。 */
const locks = lockSet();

/**
 * 保存とバックアップの画面の様子と操作。open は画面を開いているか。開くたびに読み直し、閉じたら打ちかけのバックアップ先と断られた理由を捨てる
 * （ON/OFF を替えている間は残す）。onToast は知らせの出し方。
 */
export function useBackup(open: boolean, onToast: (text: string) => void) {
  const port = usePort();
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

  /** 一番新しい読み込みの番号と、その読み込み（追い越されたら、それが終わるのを待てる。settle）。 */
  const round = useRef(0);
  const last = useRef<Promise<"ok" | "failed" | "stale">>(Promise.resolve("failed"));
  /** 設定のバックアップ先と送った様子を読む。置けたら ok、読めなければ failed、後から始まった読み込みに追い越されたら（何も置かずに）stale。 */
  const load = () => {
    const mine = ++round.current;
    set({ err: "", loading: true });
    last.current = (async () => {
      try {
        const p = (await port.call<Partial<Canon>>("get_backup", {})).payload;
        if (mine !== round.current) return "stale";
        set({ canon: canonOf(p), ready: true, loading: false });
        return "ok";
      } catch (error) {
        if (mine !== round.current) return "stale";
        set({ loading: false, err: denCode(error) === "unavailable" ? "この den は設定を git に置いていないので、GitHub にバックアップできません" : settingsFailed(error, "読み込み") });
        return "failed";
      }
    })();
    return last.current;
  };

  // 開いたら読み直す（前に開いたときの様子は出すだけ）。閉じたら、打ちかけと断られた理由を捨てる（替えている間は残す）。描く前に替える
  const [openWas, setOpenWas] = useState(false);
  if (open !== openWas) {
    setOpenWas(open);
    if (open) setState((x) => (now.current = { ...x, ready: false }));
    else if (!s.busy) setState((x) => (now.current = { ...x, draft: null, fail: "" }));
  }
  useEffect(() => {
    if (open) void load();
    // load は描くたびに作り直すが、読むのは開いたときだけ
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  /**
   * 替え終えた。読み直しが終わるまで「替えている間」の形のままにし（古い様子でスイッチを前の位置に戻さない）、読み直した様子で出す。
   * 後から始まった読み込みに追い越されたら、それが終わるまで待つ。読み直せなければ、替えた分を今の様子に当て、分からないフィールドは null にする。
   */
  const settle = async (patch: Partial<Canon>) => {
    let result = await load();
    while (result === "stale") result = await last.current;
    const c = now.current.canon;
    if (result === "failed" && c) set({ canon: { ...c, ...patch }, ready: true });
    set({ busy: null, draft: null });
  };
  /** 替えられなかった。どこまで替わったか分からないので、読み直すまでスイッチを押せなくする。underRepo なら理由をバックアップ先の下に出し、ほかは知らせる。閉じていれば知らせる。 */
  const failed = (text: string, underRepo: boolean) => {
    set({ busy: null, ready: false, ...(underRepo ? { fail: text } : {}) });
    if (!underRepo || !openNow.current) onToast(text);
    void load();
  };

  /**
   * GitHub にバックアップする（ON）。バックアップ先が今のつなぎ先でなければ connect_backup でつなぎ（なければ非公開で作る）、止めていれば set_backup_sync で再開する。
   * 断られたら、スイッチを OFF に戻し、バックアップ先の下に理由を出す。
   */
  const turnOn = async () => {
    const st = now.current, c = st.canon;
    if (!c || !st.ready || st.busy || syncing(c)) return;
    const draft = draftOf(c, st.draft);
    // 今のつなぎ先（GitHub でないものも）なら、つなぎ直さずに再開だけを頼む。ほかは GitHub の owner/repo だけを受ける
    const same = sameRemote(c, draft);
    const repo = same ? remoteName(c.remote!) : githubRepo(draft);
    if (!repo) return set({ fail: "バックアップ先を owner/repo の形で書いてください" });
    if (!locks.take("sync")) return;
    // 打った字は書き換えない（断られたら、打ったまま残す）
    set({ busy: { on: true, repo, connect: !same }, fail: "" });
    try {
      let connected: { remote?: Canon["remote"]; visibility?: string | null } | null = null;
      try {
        if (!same) connected = (await port.call<typeof connected>("connect_backup", { repo, visibility: "private" })).payload ?? {};
        // つないだ後も止めたまま（den.sync が false）なら、再開する。送っていればつないだときに送っている
        if (c.sync !== true) await port.call("set_backup_sync", { sync: true });
      } catch (error) {
        failed(settingsFailed(error, "バックアップ"), true);
        return;
      }
      // 替えた分のほか、送った様子と（つなぎ替えたら）公開範囲は、読み直せなければ分からない
      const remote = connected?.remote;
      await settle({ sync: true, push: null, ...(remote ? { remote, visibility: connected?.visibility ?? null } : {}) });
      if (!openNow.current) onToast(`${repo} にバックアップしました`);
    } finally {
      locks.free("sync");
    }
  };

  /** GitHub へのバックアップを止める（OFF）。つなぎ先は残す。止めている間だけ、バックアップ先を替えられる。 */
  const turnOff = async () => {
    const st = now.current, c = st.canon;
    if (!c || !st.ready || st.busy || !syncing(c) || !locks.take("sync")) return;
    set({ busy: { on: false, repo: remoteName(c.remote!), connect: false }, fail: "" });
    try {
      try {
        await port.call("set_backup_sync", { sync: false });
      } catch (error) {
        failed(settingsFailed(error, "バックアップの切り替え"), false);
        return;
      }
      await settle({ sync: false, push: null });
    } finally {
      locks.free("sync");
    }
  };

  return {
    ...s,
    /** スイッチを押した。 */
    flip: () => void (syncing(now.current.canon) ? turnOff() : turnOn()),
    /** バックアップ先で Enter を押した。 */
    submit: () => void turnOn(),
    /** バックアップ先を打った。打ち直したら、断られた理由を消す。 */
    setDraft: (draft: string) => set({ draft, fail: "" }),
    /** 読めなかったときの「読み直す」。 */
    retry: () => {
      if (!now.current.loading) void load();
    },
  };
}
export type Backup = ReturnType<typeof useBackup>;
