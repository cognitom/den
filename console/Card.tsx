// カード。地（--ground）の上に並べる列のカード（Card）と、カードの中の囲み（Box。PR の枠とレビューのカード）。
import type { ReactNode } from "react";
import styles from "./Card.module.css";

export type CardProps = {
  /**
   * 角の丸め方。
   * - round: 4 つの角を --card-r（28px。大きな画面では 8px）で丸める（列を並べる幅のカード、設定の段のカード）
   * - top: 上の角だけ 28px 丸める（1 列の、画面の横いっぱいのカード）
   */
  shape?: "round" | "top";
  /** カードの中をスクロールさせる（列のカード）。させなければ、中身の高さのカード。 */
  scroll?: boolean;
  className?: string;
  /** 読み上げの名前。付ければ region にする。 */
  label?: string;
  "data-testid"?: string;
  children?: ReactNode;
};

/**
 * 列のカード。--card の地で、枠は引かない。カードの中では --match-enclosing-surface をカードの色に替え、
 * それで塗る部品（固定の見出し、薄くするグラデーション）と、状態の色を混ぜた地（--q-wait など）をカードの色に合わせる。
 */
export function Card({ shape = "round", scroll = false, className, label, children, ...rest }: CardProps) {
  return (
    <div
      className={[styles.card, shape === "top" && styles.top, scroll && styles.scroll, className].filter(Boolean).join(" ")}
      role={label ? "region" : undefined}
      aria-label={label}
      data-testid={rest["data-testid"]}
    >
      {children}
    </div>
  );
}

export type BoxProps = {
  /** 中身を 12px あけて置く（レビューのカード）。PR の枠は、中の行が自分で余白を持つので付けない。 */
  padded?: boolean;
  className?: string;
  "data-testid"?: string;
  children?: ReactNode;
};

/** カードの中の囲み。--float の地に --line の枠で、角は --box-r（10px。大きな画面では 6px）。はみ出す中身は角で切る。 */
export function Box({ padded = false, className, children, ...rest }: BoxProps) {
  return (
    <div className={[styles.box, padded && styles.padded, className].filter(Boolean).join(" ")} data-testid={rest["data-testid"]}>
      {children}
    </div>
  );
}
