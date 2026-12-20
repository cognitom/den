// コンソールのキーボードショートカット。受け口はここの 1 つにし、App が 1 度だけ使う。
// - Alt+H・N・R・I・M: どの画面からでも、ホーム・通知・リポジトリ・イシュー・担当へ移る（#1256）。Mac の Option では e.key が別の字になるので、位置（e.code）で受ける。
// - Alt+↑↓: 軸（イシューと担当）で、一覧の 1 つ上か下のリポジトリへ移る。軸はそのまま。端では止まる。一覧にないリポジトリ（サポートなど）からは、↓ で一覧の 1 件目へ移り、↑ では移らない。
// - Esc: 「外から」のシートを閉じる。重ねた一覧（Shell.tsx）と記録の詳細（Record.tsx）が先に受けて preventDefault するので、どちらも受けなかったときだけ。
// 移るときは、レールの項目を押したときと同じに history.ts の go を通す（今の表示と同じなら、重ねた一覧を閉じるだけ）。
// どのキーも、入力欄に打っている間、変換中、押し続けたキー、ダイアログ・メニューを開いている間（閉じる動きの間は除く）、設定の画面を開いている間は受けない。Alt のキーは、「外から」のシートを開いている間も受けない。
import { useEffect, useRef } from "react";
import { type Place, type View, isAxis, urlOf } from "./address.ts";
import { closeLayer, go } from "./history.ts";

/** 日本語の変換中のキーか（変換を Esc で取り消すときは、画面を閉じない）。keyCode 229 は、isComposing を立てずに変換のキーを送るブラウザのもの。 */
export const isComposing = (e: KeyboardEvent) => e.isComposing || e.keyCode === 229;

/** キーの宛先が入力欄（input・textarea・select・編集できる要素）の中か。 */
export const inField = (t: EventTarget | null) => t instanceof Element && !!t.closest('input, textarea, select, [contenteditable]:not([contenteditable="false"])');

/** Alt と押すと画面を移るキーの位置（e.code）。 */
const VIEW_KEYS: Readonly<Record<string, View>> = { KeyH: "home", KeyN: "inbox", KeyR: "repos", KeyI: "issues", KeyM: "members" };

/**
 * 開いているダイアログかメニュー（React Aria の Modal・Popover の中身と、レールの設定のメニュー）。
 * トースト（Toast.tsx。React Aria の useToast は role="alertdialog" と aria-modal="false" を付ける）は、出ている間もキーを受けるので除く。
 */
const OVERLAY = '[role="dialog"]:not([aria-modal="false"]), [role="alertdialog"]:not([aria-modal="false"]), [aria-modal="true"], [role="menu"]:not([hidden])';
/** ダイアログかメニューを開いているか。閉じる動きの間（React Aria が外側に data-exiting を付ける）のものは、閉じたとみなす。 */
const overlayOpen = () => [...document.querySelectorAll(OVERLAY)].some((el) => !el.closest("[data-exiting]"));

export type KeysProps = {
  place: Place;
  /** 軸で出すリポジトリ（レールの軸の項目の行き先）。 */
  axisRepo: string | null;
  /** リポジトリの一覧の並び（左のドロワーと同じ順）。届く前は null。 */
  repos: readonly { repo: string }[] | null;
  /** 設定の画面を開いているか。 */
  settings: boolean;
  /** 「外から」のシートを開いているか（アドレスの ext の印。一覧が届く前と、1 列でイシューの列を上に重ねている間も）。出している間は Alt のキーで移らない。 */
  ext: boolean;
  /** Esc で閉じる「外から」のシート。出していなければ null。1 列でイシューの列を上に出している間も null（見えていないシートを閉じない）。 */
  closeExt: (() => void) | null;
};

/** 受けるかを決めるのに読む、keydown の値。 */
export type Key = Pick<KeyboardEvent, "key" | "code" | "altKey" | "shiftKey" | "ctrlKey" | "metaKey" | "repeat">;

/**
 * keydown の e を、移るキーとして受けるか。受けるなら移る先の表示（null なら端で、移らない）、受けなければ undefined。
 * 入力欄・変換中・ダイアログとメニューは、呼ぶ側（useKeys）が先に除く。
 */
export function railKey(e: Key, p: KeysProps): Place | null | undefined {
  const view = VIEW_KEYS[e.code];
  const step = e.key === "ArrowUp" ? -1 : e.key === "ArrowDown" ? 1 : 0;
  if (!view && !step) return undefined;
  if (!e.altKey || e.shiftKey || e.ctrlKey || e.metaKey || e.repeat || p.settings || p.ext) return undefined;
  if (view) return { repo: isAxis(view) ? p.axisRepo : p.place.repo, view };
  if (!isAxis(p.place.view) || !p.repos?.length) return undefined;
  const at = p.repos.findIndex((r) => r.repo === p.place.repo);
  const to = at < 0 ? (step > 0 ? p.repos[0] : undefined) : p.repos[at + step];
  return to ? { repo: to.repo, view: p.place.view } : null;
}

/** キーボードショートカットを受ける。外枠を描く App で 1 度だけ使う。 */
export function useKeys(props: KeysProps): void {
  const now = useRef(props);
  now.current = props;
  useEffect(() => {
    // document で受ける Shell.tsx・Record.tsx の Esc の後に受けるよう、window で受ける
    const onKey = (e: KeyboardEvent) => {
      const p = now.current;
      if (isComposing(e) || inField(e.target) || overlayOpen()) return;
      if (e.key === "Escape") {
        // 設定の画面を開いている間は、シートが見えていないので閉じない（戻るで設定の画面の層を外さない）
        if (e.defaultPrevented || e.repeat || p.settings || !p.closeExt) return;
        e.preventDefault();
        p.closeExt();
        return;
      }
      const to = railKey(e, p);
      if (to === undefined) return;
      e.preventDefault();
      if (to === null) return;
      if (to.view === p.place.view && to.repo === p.place.repo) closeLayer();
      else go(urlOf(to.repo, to.view));
    };
    addEventListener("keydown", onKey);
    return () => removeEventListener("keydown", onKey);
  }, []);
}
