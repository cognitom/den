// トースト。操作の結果（「コピーしました」「ログアウトできませんでした」など）を画面の下に短く出す。React Aria のトーストに見た目を付ける。
// 出すのは toast(文)。並べて出し、それぞれ TOAST_MS で消す。読み上げに知らせるのは React Aria に任せる。
// 出す所（Toasts）は、コンソールに 1 つだけ置く。
import type { ReactNode } from "react";
import { UNSTABLE_Toast as AriaToast, UNSTABLE_ToastContent as ToastContent, UNSTABLE_ToastQueue as ToastQueue, UNSTABLE_ToastRegion as ToastRegion } from "react-aria-components";
import styles from "./Toast.module.css";

export const TOAST_MS = 4200;

/** 出しているトーストの並び。 */
export const toastQueue = new ToastQueue<ReactNode>();

/** トーストを出す。消すまでの時間（ms）を渡さなければ TOAST_MS で、0 なら消さない。返す関数で、待たずに消す。 */
export function toast(text: ReactNode, timeout = TOAST_MS): () => void {
  const key = toastQueue.add(text, { timeout });
  return () => toastQueue.close(key);
}

/** トーストを出す所。画面の下の真ん中に、出した順に下へ並べる。 */
export function Toasts() {
  return (
    <ToastRegion queue={toastQueue} className={styles.region} aria-label="操作の結果">
      {({ toast: t }) => (
        <AriaToast toast={t} className={styles.toast}>
          <ToastContent>{t.content}</ToastContent>
        </AriaToast>
      )}
    </ToastRegion>
  );
}
