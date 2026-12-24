// 「サインイン」の画面（SigninView.tsx）が den から読むものと、操作。
// - 様子は get_signin で読み、den が claude auth login を走らせている間（starting・waiting・checking）は 1 秒ごとに読み直す。
// - 「承認の画面を開く」は、押したその場で空のタブを開いておき（後から開くとブラウザがポップアップとして止める）、start_signin の後に
//   den が受け取った承認の画面のアドレスへ移す。開いたタブからはこのページを触れないようにする（opener を外す）。
// - 承認の画面を開いてからこのページに戻ってきたら（隠れてから見えた・離れてから戻った）、コードの貼り付けの段に進める。
//   開いたときにもう承認を待っていれば（読み直したなど）、初めから貼り付けの段にする。
// - den のアプリ（Android）の中では、画面を開いたら始めておき、「承認の画面を開く」で承認の後に localhost へ戻るアドレス（local_url）を
//   アプリに渡す（openInApp）。アプリがそのポートで待って承認の画面を開き、戻ってきたら den の受け口へ渡すので、コードの貼り付けの段は出さない。
//   アプリへのリンクは押したその場で開かないとブラウザが止めるので、始めておいてアドレスを先に受け取っておく。
// - 貼り付けたコードは、コードの形（src/claude/signin.ts の CODE_SHAPE）のものだけを send_signin_code で送り、ほかはその場ではじく。
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { inApp, openInApp } from "./app.ts";
import { usePort } from "./data.ts";
import { failedText } from "./work-data.ts";

/** サインインし直しの様子（get_signin の答え）。 */
export type Signin = {
  profile: string;
  state: "idle" | "starting" | "waiting" | "checking" | "done" | "failed";
  url: string | null;
  local_url: string | null;
  expires_at: number | null;
  error: string | null;
  stage: "soon" | "expired" | null;
  stage_expires_at: number | null;
};

/** コードの形（src/claude/signin.ts の CODE_SHAPE と同じ）。 */
export const CODE_SHAPE = /^[A-Za-z0-9_-]{8,512}#[A-Za-z0-9_-]{8,512}$/;
/** 走っている間に読み直す間（ms）。 */
const POLL_MS = 1000;
/** 承認の画面のアドレスを待つ上限（ms）。過ぎたら開いておいたタブを閉じて知らせる。 */
const URL_WAIT_MS = 15_000;

const live = (s: Signin["state"] | undefined) => s === "starting" || s === "waiting" || s === "checking";
const signinKey = (profile: string) => ["signin", profile] as const;

export function useSignin(profile: string, onToast: (text: string) => void) {
  const port = usePort();
  const client = useQueryClient();
  const key = signinKey(profile);
  const query = useQuery({
    queryKey: key,
    queryFn: async ({ signal }) => (await port.call<Signin>("get_signin", { profile }, { signal })).payload,
    refetchInterval: (q) => (live(q.state.data?.state) ? POLL_MS : false),
    staleTime: 0,
    // 済んだ・失敗した形は、画面を閉じるまで出したままにする（den はしばらくしたらその回を消すので、読み直すと始めの形に戻る）
    refetchOnWindowFocus: (q) => live(q.state.data?.state) || q.state.data === undefined,
    retry: false,
  });
  // 画面を閉じたら、読んだ様子を捨てる（次に開いたときに、前の「サインインしました」を出さない）
  useEffect(() => () => client.removeQueries({ queryKey: signinKey(profile), exact: true }), [client, profile]);
  const s = query.data ?? null;
  // サインインし直せたら、「アカウント」の画面の期限を読み直させる（戻ったときに古い期限を出さない）
  const done = s?.state === "done";
  useEffect(() => {
    if (done) void client.invalidateQueries({ queryKey: ["signins"], exact: true });
  }, [client, done]);
  const put = (next: Signin) => client.setQueryData(key, next);
  const [busy, setBusy] = useState<"start" | "code" | null>(null);
  const [app] = useState(inApp);
  // アプリの中で、承認の画面をアプリに渡したか（渡すまでは ① を「今」の段にする）
  const [handed, setHanded] = useState(false);
  // アプリの中でも、コードの貼り付けに切り替えたか（localhost へ戻るアドレスがなかった）
  const [pasteInApp, setPasteInApp] = useState(false);
  const [draft, setDraft] = useState("");
  const [bad, setBad] = useState(false);

  // 承認の画面を開いてから、このページに戻ってきたか（貼り付けの段に進める）
  const [back, setBack] = useState(false);
  const away = useRef(false);
  const seenWaiting = useRef(false);
  if (s && !seenWaiting.current) {
    seenWaiting.current = true;
    // 開いたときにもう承認を待っていれば、初めから貼り付けの段にする
    if (s.state === "waiting" && !back) setBack(true);
  }
  useEffect(() => {
    const leave = () => {
      away.current = true;
    };
    const come = () => {
      if (away.current && !document.hidden) setBack(true);
    };
    const vis = () => (document.hidden ? leave() : come());
    addEventListener("blur", leave);
    addEventListener("focus", come);
    document.addEventListener("visibilitychange", vis);
    return () => {
      removeEventListener("blur", leave);
      removeEventListener("focus", come);
      document.removeEventListener("visibilitychange", vis);
    };
  }, []);

  // アプリの中では、開いたら始めておく（アプリへのリンクは押したその場で開くので、アドレスを先に受け取っておく）
  const started = useRef(false);
  useEffect(() => {
    if (!app || started.current || s?.state !== "idle") return;
    started.current = true;
    port.call<Signin>("start_signin", { profile }).then(
      (r) => put(r.payload),
      (error) => onToast(failedText(error, "サインイン")),
    );
  });

  /** 「承認の画面を開く」「やり直す」。アプリの中ならアプリに渡し、ほかは押したその場で空のタブを開き、den が承認の画面のアドレスを受け取ったら移す。 */
  async function open() {
    if (busy) return;
    if (app && !pasteInApp) return openApp();
    return openTab();
  }

  /** 押したその場で空のタブを開き、den が承認の画面のアドレスを受け取ったら移す（ブラウザの道）。 */
  async function openTab() {
    // 戻ってきたかの印は、タブを開く前に戻す（開いたときの blur を消さない）
    away.current = false;
    setBack(false);
    let tab: Window | null = null;
    try {
      tab = window.open("", "_blank");
      if (tab) tab.opener = null;
    } catch {
      tab = null;
    }
    setBusy("start");
    try {
      let now = (await port.call<Signin>("start_signin", { profile })).payload;
      put(now);
      const until = Date.now() + URL_WAIT_MS;
      while (now.state === "starting" && Date.now() < until) {
        await new Promise((r) => setTimeout(r, 300));
        now = (await port.call<Signin>("get_signin", { profile })).payload;
        put(now);
      }
      if (now.state !== "waiting" || !now.url) {
        tab?.close();
        if (now.state === "starting") onToast("承認の画面を開けませんでした。もう一度押してください");
        return;
      }
      if (tab) tab.location.href = now.url;
    } catch (error) {
      tab?.close();
      onToast(failedText(error, "サインイン"));
    } finally {
      setBusy(null);
    }
  }

  /** アプリの中の「承認の画面を開く」。始めておいたアドレスがあれば、押したその場でアプリに渡す（待ってから渡すと、ブラウザが止める）。まだなら始めて、押し直してもらう。 */
  async function openApp() {
    if (s?.state === "waiting" && s.local_url) {
      setHanded(true);
      openInApp(s.local_url);
      return;
    }
    // den が localhost へ戻るアドレスを受け取れていなければ、ブラウザと同じく、出てきたコードを貼り付けてもらう
    if (s?.state === "waiting") {
      setPasteInApp(true);
      return openTab();
    }
    setBusy("start");
    try {
      put((await port.call<Signin>("start_signin", { profile })).payload);
      onToast("承認の画面を用意しました。もう一度押してください");
    } catch (error) {
      onToast(failedText(error, "サインイン"));
    } finally {
      setBusy(null);
    }
  }

  /** 「サインインする」。コードの形でなければ送らずにはじく。 */
  async function send() {
    if (busy || !s) return;
    const code = draft.trim();
    if (!CODE_SHAPE.test(code)) return setBad(true);
    setBad(false);
    setBusy("code");
    try {
      put((await port.call<Signin>("send_signin_code", { profile, code })).payload);
      setDraft("");
    } catch (error) {
      onToast(failedText(error, "サインイン"));
      void query.refetch();
    } finally {
      setBusy(null);
    }
  }

  const edit = (v: string) => {
    setDraft(v);
    if (bad) setBad(false);
  };

  return { s, loading: query.isPending, failed: query.isError ? failedText(query.error, "サインインの様子の読み込み") : null, retry: () => void query.refetch(), busy, app: app && !pasteInApp, handed, back: app && !pasteInApp ? false : back, draft, bad, edit, open, send };
}
export type SigninState = ReturnType<typeof useSignin>;
