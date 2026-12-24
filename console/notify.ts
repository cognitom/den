// 通知の画面のバーの歯車から開く「通知の設定」（InboxView.tsx の NotifySheet）が使う、ブラウザの通知（Web Push）。
// - 「ブラウザ通知を有効にする」を初めてオンにしたときにブラウザの許可を求め、購読を den に登録する（set_push）。オフで購読を外す（remove_push）。
// - 種類（質問・承認・連絡）のオン・オフは購読（ブラウザ）ごとに den に残す。登録した種類はブラウザに覚えておき、開いたときにブラウザに購読がないか
//   den が購読を知らなければ、購読し直してその種類で登録する（useNotifyStart の resubscribe）。選んだ種類はオフにしても覚えておき、オンに戻したらその種類で登録する。
// - 答え済み・取り下げの質問のブラウザ通知は、通知の画面の並びを読んだら閉じる（useNotifySweep）。
// - ブラウザ通知を押すと、service worker（src/web/site-page.ts）が開いているコンソールに { den: 'inbox', url } を送るか、通知の url（INBOX_URL の /?inbox）を開く。
//   コンソールは、その知らせと、開いたアドレスの ?inbox を読み、どちらも通知の画面を開く（useNotifyStart）。
//   アカウントの通知の url は「サインイン」の画面（/?signin=<プロファイル>）で、開いているコンソールに届いたら、その画面を開く。
import { useEffect, useRef, useState } from "react";
import { usePort } from "./data.ts";
import type { FullQuestion } from "./den.ts";
import type { Port } from "./port.ts";
import { failedText } from "./work-data.ts";

export type PushKind = "question" | "approval" | "notice" | "account";
/** 種類の並び（カードの見出しと同じ順）。 */
export const PUSH_KINDS: PushKind[] = ["question", "approval", "notice", "account"];
/** 初めてオンにしたときにオンにする種類。答えを待つ質問と承認と、Claude のサインインが切れそうか切れたときのアカウント。連絡は、要るときに利用者がオンにする。 */
const FIRST_KINDS: PushKind[] = ["question", "approval", "account"];
/** 通知を押して開いたページのアドレスの印（src/state/push.ts の INBOX_URL の ?inbox）。 */
export const INBOX_PARAM = "inbox";
/** 最後に den に登録した種類を覚えておく localStorage のキー。「ブラウザ通知を有効にする」をオフにしたら消す（覚えがあれば、開いたときに登録し直す）。 */
const KINDS_KEY = "den-push-kinds";
/** 最後に選んだ種類を覚えておく localStorage のキー。オフにしても消さず、オンに戻したときにこの種類で登録する。 */
const CHOSEN_KEY = "den-push-chosen";

const storage = <T>(f: (ls: Storage) => T): T | null => {
  try {
    return f(localStorage);
  } catch {
    return null;
  }
};
const rememberKinds = (kinds: string[]) =>
  void storage((ls) => {
    ls.setItem(KINDS_KEY, JSON.stringify(kinds));
    ls.setItem(CHOSEN_KEY, JSON.stringify(kinds));
  });
const forgetKinds = () => void storage((ls) => ls.removeItem(KINDS_KEY));
/** key に覚えた種類。覚えがないか読めなければ null。 */
function kindsAt(key: string): PushKind[] | null {
  try {
    const list = JSON.parse(storage((ls) => ls.getItem(key)) ?? "null");
    return Array.isArray(list) ? PUSH_KINDS.filter((k) => list.includes(k)) : null;
  } catch {
    return null;
  }
}
/** 登録した種類（オンの間だけ覚えている）。 */
const rememberedKinds = () => kindsAt(KINDS_KEY);
/** オンにするときの種類。前に選んだ種類があればそれ、なければ（どれも選んでいなかったときも）初めての種類。 */
const chosenKinds = () => {
  const kinds = kindsAt(CHOSEN_KEY);
  return kinds?.length ? kinds : FIRST_KINDS;
};

/** base64url の文字列をバイトの並びにする（applicationServerKey）。 */
function bytesOf(b64: string): Uint8Array<ArrayBuffer> {
  const s = atob(b64.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (b64.length % 4)) % 4));
  return Uint8Array.from(s, (c) => c.charCodeAt(0));
}
/** バイトの並び（ArrayBuffer）を base64url にする。 */
const b64Of = (buf: ArrayBuffer) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

/** 通知を使えるブラウザか。service worker、Push API、通知のどれかがなければ使えない。 */
const pushable = () => "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;

/** 置いた service worker の登録。まだなければ null。 */
async function registration(): Promise<ServiceWorkerRegistration | null> {
  if (!pushable()) return null;
  return (await navigator.serviceWorker.getRegistration()) ?? null;
}
/** 今のこのブラウザの購読。なければ null。 */
async function currentSub(): Promise<PushSubscription | null> {
  const reg = await registration();
  return reg ? await reg.pushManager.getSubscription() : null;
}

type GetPush = { public_key: string; kinds: PushKind[] | null };
const getPush = async (port: Port, input: { endpoint?: string }) => (await port.call<GetPush>("get_push", input)).payload;
const setPush = async (port: Port, sub: PushSubscription, kinds: string[]) => (await port.call<{ kinds: PushKind[] }>("set_push", { subscription: sub.toJSON(), kinds })).payload.kinds;

/** このブラウザの通知の様子。supported は通知を使えるブラウザか、on は購読を den に登録しているか、kinds はオンにしている種類。 */
export type Push = { supported: boolean; on: boolean; kinds: PushKind[] };

/** 切り替えの失敗の知らせの文。 */
const toggleFailed = (error: unknown) => (error && typeof error === "object" && "code" in error ? failedText(error, "通知の切り替え") : "通知を切り替えられませんでした");

/**
 * 「通知の設定」の様子と切り替え。open で開き（開くたびに、このブラウザの様子を読み直す）、close で閉じる。
 * busy は呼んでいる間のスイッチ（'main' か種類）。押した直後に掛ける錠（ref）で、素早く 2 度押しても 1 回だけ送る。
 */
export function useNotify(onToast: (text: string) => void) {
  const port = usePort();
  const [open, setOpen] = useState(false);
  // 読むまでは null。前に開いたときの様子は捨て、読み終えるまでスイッチを押せない形にする（読み終えた古い値で、切り替えた後の値を上書きしない）
  const [push, setPushState] = useState<Push | null>(null);
  const [busy, setBusy] = useState<"main" | PushKind | null>(null);
  const now = useRef<Push | null>(null);
  const lock = useRef(false);
  const put = (p: Push | null) => {
    now.current = p;
    setPushState(p);
  };
  // 読めなかったか。読めなかったら様子は null のまま（スイッチは押せない形）にし、オフと決めつけない（オンにし直して、選んでいた種類を既定に戻さない）
  const [failed, setFailed] = useState(false);
  // 開くたびに読む。読んでいる間に閉じて開き直したら、前の読みは当てない
  const reading = useRef(0);
  async function readPush() {
    const mine = ++reading.current;
    const done = (p: Push) => mine === reading.current && put(p);
    if (!pushable()) return done({ supported: false, on: false, kinds: [] });
    try {
      const sub = Notification.permission === "granted" ? await currentSub() : null;
      const kinds = sub ? (await getPush(port, { endpoint: sub.endpoint }))?.kinds ?? null : null;
      // 覚える前にオンにしたブラウザも、den に残した種類を覚えておく
      if (kinds) rememberKinds(kinds);
      done({ supported: true, on: !!kinds, kinds: kinds ?? [] });
    } catch (error) {
      if (mine !== reading.current) return;
      setFailed(true);
      onToast(error && typeof error === "object" && "code" in error ? failedText(error, "通知の設定の読み込み") : "通知の設定を読み込めませんでした");
    }
  }
  const show = () => {
    put(null);
    setFailed(false);
    setOpen(true);
    void readPush();
  };
  const hide = () => setOpen(false);

  /**
   * 「ブラウザ通知を有効にする」。オンにするときは、ブラウザの許可を求め（初めてのとき）、den の鍵で購読して den に登録する。
   * 前の鍵で購読していれば（den が鍵を作り直した）、外してから購読し直す。オフにするときは、den から外してから購読を外す。
   */
  async function toggleMain() {
    const p = now.current;
    if (lock.current || !p || !p.supported) return;
    lock.current = true;
    const on = !p.on;
    setBusy("main");
    try {
      if (on) {
        const permission = Notification.permission === "granted" ? "granted" : await Notification.requestPermission();
        if (permission !== "granted") return onToast("ブラウザで通知が許可されていません");
        // service worker を置けていなければ（ready は待ち続けるので使わない）、購読できない
        const reg = await registration();
        if (!reg) return onToast("通知を受ける準備ができていません。ページを読み直してから、もう一度試してください");
        const key = (await getPush(port, {})).public_key;
        let sub = await reg.pushManager.getSubscription();
        const was = sub?.options?.applicationServerKey;
        if (sub && (!was || b64Of(was) !== key)) {
          await sub.unsubscribe();
          sub = null;
        }
        sub ??= await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: bytesOf(key) });
        const kinds = await setPush(port, sub, chosenKinds());
        rememberKinds(kinds);
        put({ supported: true, on: true, kinds });
      } else {
        // 覚えた種類は、den から外せた後に消す（外せなかったら、次に開いたときに登録し直せるよう残す）
        const sub = await currentSub();
        if (sub) {
          await port.call("remove_push", { endpoint: sub.endpoint });
          await sub.unsubscribe().catch(() => {});
        }
        forgetKinds();
        put({ supported: true, on: false, kinds: [] });
      }
    } catch (error) {
      onToast(toggleFailed(error));
    } finally {
      lock.current = false;
      setBusy(null);
    }
  }

  /** 種類のスイッチ。オンにしている種類を置き換えて den に残す。押せなかったら、前の形に戻す。 */
  async function toggleKind(kind: PushKind) {
    const p = now.current;
    if (lock.current || !p || !p.on) return;
    lock.current = true;
    const kinds = p.kinds.includes(kind) ? p.kinds.filter((k) => k !== kind) : PUSH_KINDS.filter((k) => k === kind || p.kinds.includes(k));
    const mine = { ...p, kinds };
    setBusy(kind);
    put(mine);
    // 返事を待つ間にシートを閉じて開き直したら（様子を捨てたか読み直した）、その様子に重ねて書かない
    const same = () => now.current === mine;
    try {
      const sub = await currentSub();
      if (!sub) throw { code: "tool_error", message: "このブラウザの購読がありません。「ブラウザ通知を有効にする」をオンにし直してください" };
      const saved = await setPush(port, sub, kinds);
      rememberKinds(saved);
      if (same()) put({ ...mine, kinds: saved });
    } catch (error) {
      if (same()) put(p);
      onToast(toggleFailed(error));
    } finally {
      lock.current = false;
      setBusy(null);
    }
  }

  return { open, push, failed, busy, show, hide, toggleMain, toggleKind };
}
export type NotifyState = ReturnType<typeof useNotify>;

/**
 * 開いたときに 1 回。アドレスに通知を押して開いた印（?inbox）があれば、印を外して通知の画面を開く（openInbox）。開いているコンソールには
 * service worker が { den: 'inbox' } を送るので、受けたら通知の画面を開く。通知を許可していて種類を覚えているのに購読が外れていれば、
 * 開いた直後と、den につながるたび（linked が true になるたび）に登録し直す。
 */
export function useNotifyStart(openInbox: (replace: boolean, url: string | null) => void, linked: boolean) {
  const port = usePort();
  const opener = useRef(openInbox);
  opener.current = openInbox;
  useEffect(() => {
    const q = new URLSearchParams(location.search);
    if (q.has(INBOX_PARAM)) opener.current(true, null);
    if (!("serviceWorker" in navigator)) return;
    const onMessage = (e: MessageEvent) => {
      if (e.data && e.data.den === "inbox") opener.current(false, typeof e.data.url === "string" ? e.data.url : null);
    };
    navigator.serviceWorker.addEventListener("message", onMessage);
    return () => navigator.serviceWorker.removeEventListener("message", onMessage);
  }, []);
  // 開いた直後と、den につながるたびに登録し直す（つながる前の読みの失敗で、登録し直しを次に開くまで抜かさない）。
  // 登録し直している間は重ねない（StrictMode の 2 度目と、開いた直後につながったときに 2 回呼ばない）
  const running = useRef(false);
  const ran = useRef(false);
  useEffect(() => {
    // 開いた直後の 1 回のほかは、つながったときだけ
    if (running.current || (ran.current && !linked)) return;
    ran.current = true;
    running.current = true;
    void resubscribe(port).finally(() => {
      running.current = false;
    });
  }, [port, linked]);
}

/**
 * 通知を許可していて種類を覚えているのに、ブラウザに購読がないか、den がその購読を知らなければ（送り先が外したか、ブラウザが購読を消したか、
 * service worker が購読の替わりを登録し直せなかった）、覚えておいた種類で登録し直す。覚えがなければ何もしない。
 * 今の購読は送り先が失効させたものか、den の前の鍵のものかもしれず、そのまま登録しても届かない。外してから den の今の鍵で購読し直し、新しい購読を登録する。
 */
async function resubscribe(port: Port) {
  const kinds = rememberedKinds();
  if (!kinds || !pushable() || Notification.permission !== "granted") return;
  try {
    const reg = await registration();
    if (!reg) return;
    const old = await reg.pushManager.getSubscription();
    const { public_key: key, kinds: known } = await getPush(port, old ? { endpoint: old.endpoint } : {});
    if (old && known) return;
    if (old) await old.unsubscribe();
    const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: bytesOf(key) });
    rememberKinds(await setPush(port, sub, kinds));
  } catch {
    // 次に開いたときにやり直す
  }
}

/**
 * 答え済み・取り下げの質問のブラウザ通知を閉じる。通知の画面の並び（答えを待つもの）を新しく読んだら、このブラウザに出ている通知のうち、
 * 質問の番号（tag の #q12）が並びにない通知を閉じる。読み始めた（at）後に出た通知は、まだ並びにない新しい質問のものかもしれないので閉じない。
 * 同じ並びでは見比べ直さない（登録が取れないか、通知を読めなかったときは、次に並びが替わったときに見比べ直す）。
 */
export function useNotifySweep(items: FullQuestion[], read: boolean, at: number | null) {
  useEffect(() => {
    if (!read || !pushable()) return;
    const open = new Set(items.map((q) => q.id));
    void (async () => {
      const reg = await registration();
      if (!reg || typeof reg.getNotifications !== "function") return;
      for (const n of await reg.getNotifications()) {
        if (!/^#q\d+$/.test(n.tag) || open.has(n.tag)) continue;
        const ts = (n as Notification & { timestamp?: number }).timestamp;
        if (typeof ts === "number" && typeof at === "number" && ts >= at) continue;
        n.close();
      }
    })().catch(() => {});
  }, [items, read, at]);
}
