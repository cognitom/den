// オン・オフのスイッチ（マージ権・担当・保存とバックアップ・通知・フィルター）。React Aria の Switch に見た目を付ける。
// React Aria の Switch は、読み上げに role="switch" の入力を隠して置き、スイッチの全体（つまみと children の名前）を押せる所にする。
import type { ReactNode } from "react";
import { Switch as AriaSwitch, type SwitchProps as AriaSwitchProps } from "react-aria-components";
import styles from "./Switch.module.css";

export type SwitchProps = Omit<AriaSwitchProps, "className" | "children"> & {
  /** オンの地の色。accent（--accent）がふつうで、ok（--ok）は「リポジトリ」の画面のオン・オフ。 */
  tone?: "accent" | "ok";
  /** つまみの中のアイコン（マージ権の鍵など）。オフは --muted、オンは --accent で描く。 */
  icon?: ReactNode;
  className?: string;
  /** スイッチの右に置く名前。置かないときは aria-label を渡す。 */
  children?: ReactNode;
};

export function Switch({ tone = "accent", icon, className, children, ...props }: SwitchProps) {
  return (
    <AriaSwitch {...props} className={[styles.switch, tone === "ok" && styles.ok, className].filter(Boolean).join(" ")}>
      <span className={styles.track} aria-hidden="true">
        <span className={styles.knob}>{icon}</span>
      </span>
      {children}
    </AriaSwitch>
  );
}
