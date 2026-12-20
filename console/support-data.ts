// サポートの開き方の様子と操作。SupportProvider（App の中に 1 つ）が作り、SupportContext で渡す。
// - レールの「サポート」で紹介のダイアログを出す。保存とバックアップの画面の右上の「🛟 サポート」は、session_url へのリンクにしてすぐ開く。
// - リンクを押したとき、サポートがオフ（とエラー）なら、同時に turn_on でオンにする（PWA からでもアプリに切り替わるよう、空のタブを先に開いて後から移す作りにはしない）。
// - まだ一度も動いておらず session_url がないときだけ、ダイアログの中で turn_on して待ち、URL が出たら「開く ↗」をリンクに替えて、もう一度押してもらう。
// - 待つ間は den を読みに行かず、den の知らせ（SSE の personas）で替わる人格の一覧を見るだけにする。
// - turn_on は担当の画面と同じ送り方（members-data.ts の usePersonaRun）で、同じ人格に重ねて送らない。返らなくても 15 秒（sendMs）で止めて錠を外す。
//   待っている間に時間切れになったら、あきらめずに一覧の変化を待ち続け（1 分）、同じ待ちの間は turn_on を送り直さない。
import { createContext, createElement, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { Persona } from "./den.ts";
import { personaRunning, usePersonaRun } from "./members-data.ts";
import { usePersonaAct } from "./repos-data.ts";
import { failedText } from "./work-data.ts";

declare global {
  interface Window {
    /** session_url が出るのを待つ長さ（ms）。撮影で短くする。 */
    DEN_SUPPORT_WAIT?: number;
    /** turn_on の 1 回の時間の上限（ms）。撮影で短くする。 */
    DEN_SUPPORT_SEND?: number;
  }
}

/** session_url が出るのを待つ長さ（1 分）。 */
const waitMs = () => Number(window.DEN_SUPPORT_WAIT) || 60e3;
/** turn_on の 1 回の時間の上限（ms）。答えと取り下げ（home-data.ts の SEND_TIMEOUT）と同じ 15 秒。 */
const sendMs = () => Number(window.DEN_SUPPORT_SEND) || 15_000;
export const FAIL_TEXT = "1 分待ってもサポートが開けませんでした。もう一度試すか、時間をおいてください。";

/** オンにしないと話せないか（オフとエラー）。 */
const needsOn = (p: Persona) => p.state === "offline" || p.state === "error";
/** サポートのセッションの URL。オフでも有効。まだ一度も動いていなければ null。 */
export const supportUrl = (p: Persona | null): string | null => (p && typeof p.session_url === "string" && /^https?:\/\//i.test(p.session_url) ? p.session_url : null);

export type SupportCtl = ReturnType<typeof useSupport>;
export const SupportContext = createContext<SupportCtl | null>(null);

/** サポートの開き方（SupportProvider が渡す）。外ではサポートを出さない（null）。 */
export const useSupportCtl = (): SupportCtl | null => useContext(SupportContext);

/**
 * サポートの開き方を作って下へ渡す。送っている操作の購読（useMutationState）をここに閉じ込め、人格の操作のたびにコンソール全体を描き直さない
 * （children は App が作ったままなので、描き直すのは useSupportCtl で読む所だけ）。
 */
export function SupportProvider({ support, linked, listAt, onToast, children }: {
  support: Persona | null;
  /** den につながっているか、人格の一覧を最後に読めた時刻。待つ間は、つなぎ直したときと一覧を読み直したときにも見直す（知らせを取りこぼしても待ち続けない）。 */
  linked: boolean;
  listAt: number;
  onToast: (text: string) => void;
  children: ReactNode;
}) {
  return createElement(SupportContext.Provider, { value: useSupport(support, linked, listAt, onToast) }, children);
}

/** 時間切れで止めた turn_on の失敗か（members-data.ts の usePersonaRun の timeout）。den が断ったのではないので、待ち続ける。 */
const timedOut = (error: unknown) => (error as { timeout?: unknown } | null)?.timeout === true;

/** サポートの開き方。support はサポートの人格（一覧にいなければ null）、onToast は知らせの出し方。 */
function useSupport(support: Persona | null, linked: boolean, listAt: number, onToast: (text: string) => void) {
  const persona = usePersonaRun();
  const acts = usePersonaAct(onToast);
  const [s, setS] = useState({ dialog: false, wait: false, failed: "" });
  /** 待っている間の手元の値（seenOn はオンになったのを一覧で見たか）。待っていなければ null。 */
  const wait = useRef<{ timer: ReturnType<typeof setTimeout>; seenOn: boolean } | null>(null);
  const now = useRef(support);
  now.current = support;

  /** turn_on の約束。送っていればその約束を、ほかの操作を送っていなければ新しく送った約束を返す。ほかの操作を送っていれば null。 */
  const turnOn = (id: string) => (personaRunning(id, "turn_on") as Promise<unknown> | null) ?? persona.run({ tool: "turn_on", id, input: { id }, timeout: sendMs() });
  const turnFailed = (error: unknown) => failedText(error, "サポートをオンにする操作");

  const stop = () => {
    if (!wait.current) return;
    clearTimeout(wait.current.timer);
    wait.current = null;
  };
  /** 開けなかった。待つのをやめ、ダイアログに理由と「もう一度」を出す。w は始めた待ち（ほかの待ちに替わっていれば何もしない）。 */
  const fail = (w: typeof wait.current, text = FAIL_TEXT) => {
    if (!w || wait.current !== w) return;
    stop();
    setS((x) => ({ ...x, wait: false, failed: text }));
  };
  /** 一覧を見直す。URL が出たら待つのをやめる。オンになった（接続中かオンラインを見た）後に、オフかエラーに戻ったらあきらめる。 */
  const check = () => {
    const w = wait.current;
    const p = now.current;
    if (!w || !p) return;
    if (supportUrl(p)) {
      stop();
      setS((x) => ({ ...x, wait: false, failed: "" }));
      return;
    }
    if (p.state === "starting" || p.state === "online") w.seenOn = true;
    else if (w.seenOn && needsOn(p)) fail(w);
  };
  // 待つ間は、den の知らせで替わったサポートの状態と URL を見る（自分からは読まない）。つなぎ直したときと、一覧を読み直したときにも 1 度見直す
  const state = support?.state, url = supportUrl(support);
  useEffect(check, [state, url, linked, listAt]);
  // サポートが一覧から外れたら、ダイアログを閉じる
  useEffect(() => {
    if (!support && s.dialog) close();
  });
  useEffect(() => stop, []);

  /**
   * session_url がない（まだ一度も動いていない）サポートを、ダイアログの中でオンにして待つ。den が turn_on を断ったら、待たずにあきらめる。
   * 返事が時間切れになったら（送れたか分からない）、あきらめずに一覧の変化を待ち続ける（1 分のタイマーは残す）。待っている間は送り直さない。
   * send が false なら turn_on を送らず、一覧を見て待つだけにする（「解説」。explain_command で den が自分でオンにする）。
   */
  async function startWait({ send = true }: { send?: boolean } = {}) {
    const p = now.current;
    if (!p || wait.current || supportUrl(p)) return;
    const w = { timer: setTimeout(() => fail(w), waitMs()), seenOn: !needsOn(p) };
    wait.current = w;
    setS((x) => ({ ...x, wait: true, failed: "" }));
    // 送っている turn_on があれば、その終わりを待つ。ほかの操作（オフにするなど）を送っていれば、一覧を見て待つだけ
    const call = send && needsOn(p) ? turnOn(p.id) : null;
    if (call) {
      try {
        await call;
      } catch (error) {
        if (!timedOut(error)) return fail(w, turnFailed(error));
      }
    }
    check();
  }

  /** 紹介のダイアログを出す。start なら、出してすぐ待ち始める（URL のないときの右上のボタンと「解説」）。send は startWait のもの。 */
  function open({ start = false, send = true }: { start?: boolean; send?: boolean } = {}) {
    if (!now.current) return;
    setS((x) => ({ ...x, dialog: true, failed: "" }));
    if (start) void startWait({ send });
  }

  /** ダイアログを閉じる。待っていれば、待つのをやめる（turn_on は den の中で続く）。開いた要素が消えていたら、見えているサポートのボタンにフォーカスを戻す。 */
  function close() {
    stop();
    setS({ dialog: false, wait: false, failed: "" });
    requestAnimationFrame(() => {
      if (document.activeElement && document.activeElement !== document.body) return;
      for (const id of ["supportOpen", "navSupport"]) {
        const el = document.getElementById(id);
        if (!el) continue;
        el.focus({ preventScroll: true });
        if (document.activeElement === el) return;
      }
    });
  }

  /**
   * リンクを押した（ダイアログの「開く ↗」か右上の「🛟 サポート」。中ボタンも）。リンクはそのままブラウザが開く。
   * オフ（とエラー）なら同時に turn_on でオンにし（送っている間と、ダイアログの中で待っている間は送り直さない）、失敗したら知らせる。
   * close ならダイアログを閉じる（後ろのタブで開いたときは閉じない）。
   */
  function linkPressed({ close: closing = true }: { close?: boolean } = {}) {
    const p = now.current;
    const call = p && needsOn(p) && !wait.current && !personaRunning(p.id, "turn_on") ? turnOn(p.id) : null;
    if (call) call.catch((error: unknown) => onToast(turnFailed(error)));
    if (closing && s.dialog) close();
  }

  /** ダイアログの「オフにする」。確かめずに、ダイアログを閉じてオフにする。結果は人格のメニューの「オフにする」と同じく知らせに出す。 */
  function turnOff() {
    const p = now.current;
    close();
    if (p && p.state === "online") acts.flip(p);
  }

  // 操作は、描くたびに作り直さない入口から、今の描画の関数を呼ぶ（渡す値を、様子が替わったときだけ作り直す）
  const impl = useRef({ open, close, startWait, linkPressed, turnOff });
  impl.current = { open, close, startWait, linkPressed, turnOff };
  const actions = useMemo(() => ({
    open: (o?: { start?: boolean; send?: boolean }) => impl.current.open(o),
    close: () => impl.current.close(),
    startWait: () => void impl.current.startWait(),
    linkPressed: (o?: { close?: boolean }) => impl.current.linkPressed(o),
    turnOff: () => impl.current.turnOff(),
  }), []);

  const has = !!support;
  const sending = has && persona.tools[support.id] === "turn_on";
  const offLocked = has && acts.isLocked(support);
  return useMemo(() => ({
    /** サポートが一覧にいるか（いなければ、右上のボタンを出さない）。 */
    has,
    url,
    dialog: s.dialog && has,
    wait: s.wait,
    /** 開けなかった理由（待っている間と URL があるときは出さない）。 */
    failed: !s.wait && !url ? s.failed : "",
    /** 右上のボタンを「オンにしています…」にするか（turn_on を送っている間と、待っている間）。 */
    busy: sending || s.wait,
    /** 「オフにする」を出すか（オンのときだけ。オンにしている途中は出さない）と、押せないか（ほかの操作を送っている間）。 */
    canOff: has && state === "online" && !s.wait && !sending,
    offLocked,
    off: has && (state === "offline" || state === "error") && !s.wait,
    ...actions,
  }), [has, url, s, sending, state, offLocked, actions]);
}
