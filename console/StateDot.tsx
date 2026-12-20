// 人格の状態の点（オンラインは --ok、エラーは --crit、オフラインは --muted の輪、起動中は --accent で点滅）。
// label を渡せば状態を読み上げる（role="img"）。渡さなければ読み上げない（状態は隣の文で伝える）。
import styles from "./StateDot.module.css";

export function StateDot({ state, label, className }: { state: string; label?: string; className?: string }) {
  const cls = className ? `${styles.dot} ${className}` : styles.dot;
  return label ? <span className={cls} data-state={state} role="img" aria-label={label} /> : <span className={cls} data-state={state} aria-hidden="true" />;
}
