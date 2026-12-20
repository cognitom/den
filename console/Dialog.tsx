// ダイアログとシート。後ろを暗くして、画面の真ん中（dialog）か下から（sheet）出す。React Aria の ModalOverlay・Modal・Dialog に、ダイアログとシートの見た目を付ける。
// 狭い幅ではシート、ペインを並べる幅ではダイアログにする（どちらにするかは使う画面が決めて shape で渡す）。
// 後ろのスクロールを止めること、フォーカスを中に閉じ込めて閉じたら戻すこと、外を押したときと Esc で閉じることは React Aria に任せる。
import type { CSSProperties, ReactNode } from "react";
import { Dialog as AriaDialog, Heading, Modal, ModalOverlay } from "react-aria-components";
import styles from "./Dialog.module.css";

export type DialogProps = {
  isOpen: boolean;
  onOpenChange: (open: boolean) => void;
  /** dialog は真ん中、sheet は下から。 */
  shape?: "dialog" | "sheet";
  /** 見出し。なければ aria-label を渡す。 */
  title?: ReactNode;
  "aria-label"?: string;
  /** ダイアログの幅の上限（px）。既定は 480（追加・スキャン・設定）。サポートの紹介は 400。 */
  width?: number;
  /** シートの上のつまみ。担当を増やすシートは置かない。 */
  grab?: boolean;
  /** 外を押したときと Esc で閉じない（送っている間など）。 */
  isLocked?: boolean;
  /** 確かめ（「ひと眠り（全員）」など）。読み上げでは alertdialog にし、中身の間を 10px に詰める。 */
  ask?: boolean;
  /** 中身（role="dialog" の要素）の id。 */
  id?: string;
  children: ReactNode;
};

export function Dialog({ isOpen, onOpenChange, shape = "dialog", title, width, grab = true, isLocked = false, ask = false, id, children, ...rest }: DialogProps) {
  const style = width ? ({ "--dialog-w": `${width}px` } as CSSProperties) : undefined;
  return (
    <ModalOverlay isOpen={isOpen} onOpenChange={onOpenChange} isDismissable={!isLocked} isKeyboardDismissDisabled={isLocked} className={styles.back}>
      <Modal className={shape === "sheet" ? styles.sheet : styles.dialog} style={style} data-testid={shape}>
        <AriaDialog className={ask ? `${styles.body} ${styles.ask}` : styles.body} role={ask ? "alertdialog" : "dialog"} aria-label={rest["aria-label"]} id={id}>
          {shape === "sheet" && grab ? <div className={styles.grab} aria-hidden="true" /> : null}
          {title ? (
            <Heading slot="title" className={styles.title}>
              {title}
            </Heading>
          ) : null}
          {children}
        </AriaDialog>
      </Modal>
    </ModalOverlay>
  );
}

/** 一言（見出しの下の文）。 */
export function DialogLead({ children }: { children: ReactNode }) {
  return <p className={styles.lead}>{children}</p>;
}

/** 下のボタンの段。children を右に寄せて並べ、start（「オフにする」などの字だけのボタン）は左端に置く。 */
export function DialogActions({ start, children }: { start?: ReactNode; children: ReactNode }) {
  return (
    <div className={styles.actions}>
      {start ? <div className={styles.start}>{start}</div> : null}
      {children}
    </div>
  );
}
