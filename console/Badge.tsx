// バッジ。行や見出しに添える小さな印。
import { Children, type ReactNode } from "react";
import styles from "./Badge.module.css";

/**
 * バッジの種類。
 * - line: --line の枠に --fg の字（「指摘 3」）
 * - pill: --line の枠に --muted の小さな字（番号の後ろの「PR」、見出しの「ドラフト」）
 * - persona: --accent の枠と字（issue に関わっている人格。対応中の旗を添える）
 * - merge: --accent の地に --on-accent の字（マージ権のある人格。鍵を添える）
 * - pr: --ok の枠と字（issue を閉じる open な PR の番号）
 * - green: --ok の地に白い字（オールグリーンの PR）
 * - maker: --line の枠に --muted の字（issue を立てた人格。長い名前は「…」で切る）
 * - warn: --warn-soft の地に --warn の等幅の字（デフォルト以外のマージ先「→ ブランチ」。長い名前は「…」で切る）
 * - kind: --line の枠に --muted の小さな字の、角 6 の札（レポートの種類「日次」「速報」）
 * - wait: --warn-soft の地に --warn の字とアイコン。形は人格・PR のバッジと同じ（止めている issue を待つ「#53 待ち」）
 */
export type BadgeTone = "line" | "pill" | "persona" | "merge" | "pr" | "green" | "maker" | "warn" | "kind" | "wait";

export type BadgeProps = {
  tone?: BadgeTone;
  /** 全体の字（省いた長い名前を見せる）。 */
  title?: string;
  /** 読み上げの名前（鍵だけのバッジなど、字のないバッジに付ける）。付けると role="img" にする。 */
  label?: string;
  children: ReactNode;
};

export function Badge({ tone = "line", title, label, children }: BadgeProps) {
  // 立てた人格は全体を包んで「…」で切る。人格とマージ権と待ちは名前（字と、アイコンでない要素）を「…」で切り、アイコンは残す。
  // 字をそのまま渡されても包むので、鍵だけのバッジ（.merge で中が svg だけ）は CSS で見分けられる
  const cut =
    tone === "maker" ? (
      <span className={styles.cut}>{children}</span>
    ) : tone === "persona" || tone === "merge" || tone === "wait" ? (
      Children.map(children, (c) => (typeof c === "string" || typeof c === "number" ? <span>{c}</span> : c))
    ) : (
      children
    );
  return (
    <span className={`${styles.badge} ${styles[tone]}`} title={title} role={label ? "img" : undefined} aria-label={label}>
      {cut}
    </span>
  );
}

/** 数のバッジ（通知の数）。--accent の丸に --on-accent の数。99 を超えたら「99+」、0 なら出さない。 */
export function Count({ n, label }: { n: number; /** 読み上げの名前。付けなければ読み上げない（呼ぶ側がボタンの名前に足す）。 */ label?: string }) {
  if (!n) return null;
  return (
    <span className={styles.count} aria-hidden={label ? undefined : true} aria-label={label} role={label ? "img" : undefined}>
      {n > 99 ? "99+" : n}
    </span>
  );
}
