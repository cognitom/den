// 会話の吹き出し。届いたもの（received）を左、送ったもの（sent）を右に置く。
// 中身は要約で、まだなければ点を 3 つ明滅させる（pending）。押すと記録の詳細を開き（onPress）、メニュー（menu）があれば長押しで開く（Menu.tsx の LongPressMenu）。
import type { ReactNode } from "react";
import type { Placement } from "react-aria-components";
import { Pressable } from "./Pressable.tsx";
import { FlagIcon } from "./icons.tsx";
import { LongPressMenu, type MenuSurface } from "./Menu.tsx";
import styles from "./Bubble.module.css";

export type BubbleProps = {
  /** 届いた（左、--fill の地）か、送った（右、--bub-out の地）か。 */
  side: "received" | "sent";
  /**
   * 置く所。stream はメンバーの列（流れの 86% まで。下の角を 1 つ詰める）、timeline はホームのタイムラインと通知の画面（どちらも左に、
   * 流れの 96% まで、--fill の地で上の左の角を詰め、字を選べる）。
   */
  place?: "stream" | "timeline";
  /** 要約がまだない（点を 3 つ明滅させる）。 */
  pending?: boolean;
  /** 要約にフラグが付いている。吹き出しの外側（届いたものは右、送ったものは左）に小さなしかめ面を添える。 */
  flagged?: boolean;
  /** 送ったものが届かなかった・断られた（「届かず」「断られた」）。吹き出しの外側に添える。 */
  miss?: string;
  /** 記録の詳細に出している吹き出し。縁を --accent にする。 */
  picked?: boolean;
  /** 押した（記録の詳細を開く）。 */
  onPress?: () => void;
  /** 長押しで開くメニューの項目（MenuItem）。なければ長押しでは開かない。 */
  menu?: ReactNode;
  /** メニューの読み上げの名前。 */
  menuLabel?: string;
  onMenuAction?: (key: string | number) => void;
  /** メニューの面の形（Menu の surface）。 */
  menuSurface?: MenuSurface;
  /** メニューを開く直前（Menu.tsx の LongPressMenu の onOpening）。 */
  onMenuOpening?: (target: HTMLElement) => (() => void) | void;
  /** メニューを出す所（Menu.tsx の LongPressMenu の placement。省けば吹き出しの左下）。 */
  menuPlacement?: Placement;
  children?: ReactNode;
};

export function Bubble({ side, place = "stream", pending = false, flagged = false, miss, picked = false, onPress, menu, menuLabel = "要約のフラグ", onMenuAction, menuSurface, onMenuOpening, menuPlacement, children }: BubbleProps) {
  const cls = [styles.bub, picked && styles.picked].filter(Boolean).join(" ");
  const content = pending ? <Dots /> : children;
  const said = typeof children === "string" ? children : undefined;
  let bub: ReactNode;
  if (menu && !pending) {
    bub = (
      <LongPressMenu label={menuLabel} target={content} targetLabel={said} className={cls} onPress={onPress} onAction={onMenuAction} surface={menuSurface} onOpening={onMenuOpening} placement={menuPlacement}>
        {menu}
      </LongPressMenu>
    );
  } else if (onPress) {
    bub = (
      <Pressable className={cls} onPress={onPress} aria-current={picked}>
        {content}
      </Pressable>
    );
  } else {
    bub = <div className={cls}>{content}</div>;
  }
  return (
    <div className={styles.msg} data-side={side} data-place={place} data-picked={picked || undefined}>
      {bub}
      {flagged ? (
        <span className={styles.mark} role="img" aria-label="要約のフラグ">
          <FlagIcon filled />
        </span>
      ) : null}
      {miss && side === "sent" ? <span className={styles.miss}>{miss}</span> : null}
    </div>
  );
}

/** 要約がまだない吹き出しの、順に明滅する 3 つの点。記録の行の要約を待つ間（サブエージェントの結果）にも使う。 */
export function Dots() {
  return (
    <span className={styles.dots} role="img" aria-label="要約を作っています">
      <i />
      <i />
      <i />
    </span>
  );
}
