// 読み込みの回転。読み込み中の字と、日記を待っている担当（担当の列の見出しと下のタブ）に添える。色は字の色。
// className は置く所での大きさと色（担当の列の見出しでは 10px の --accent）。
import styles from "./Spin.module.css";

export function Spin({ className }: { className?: string }) {
  return <span className={className ? `${styles.spin} ${className}` : styles.spin} aria-hidden="true" />;
}
