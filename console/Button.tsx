// 押すボタン。React Aria の Button に、ボタンの見た目を付ける。
// 押す・離す・キーで押す・触れたまま外へ出るの扱いは React Aria の押す（usePress）に任せ、押している間は data-pressed、触れている間は data-hovered が付く。
import type { ReactNode } from "react";
import { Button as AriaButton, type ButtonProps as AriaButtonProps } from "react-aria-components";
import styles from "./Button.module.css";

/**
 * ボタンの種類。
 * - fill: --accent で塗る（決める操作。「追加」「保存」）
 * - outline: --float の地に --line の枠（ふつうの操作）
 * - text: 枠と地のない字だけ（脇の操作。「オフにする」）
 * - danger: --crit で塗る（取り返しのつかない操作）
 */
export type ButtonTone = "fill" | "outline" | "text" | "danger";

export type ButtonProps = Omit<AriaButtonProps, "className"> & {
  tone?: ButtonTone;
  /** 低いボタン（36px）。帯の中やカードの行の中で使う。 */
  small?: boolean;
  className?: string;
};

const classOf = (tone: ButtonTone, small: boolean, className?: string) => [styles.btn, styles[tone], small && styles.small, className].filter(Boolean).join(" ");

export function Button({ tone = "outline", small = false, className, ...props }: ButtonProps) {
  return <AriaButton {...props} className={classOf(tone, small, className)} />;
}

/**
 * ボタンの形のリンク（サポートの「開く ↗」）。外のページを新しいタブで開く本物のリンク（<a target="_blank">）にし、押したら（中ボタンも）onOpen を呼ぶ。
 * aux は後ろのタブか別のウィンドウで開いたか（中ボタン、Ctrl・Cmd・Shift を押しながら）。React Aria の押す扱いを通さず、ブラウザにそのまま開かせる（記録の詳細の「解説 ↗」と同じ）。
 */
export function ButtonLink({ tone = "outline", small = false, className, href, onOpen, children, ...rest }: { tone?: ButtonTone; small?: boolean; className?: string; href: string; onOpen?: (aux: boolean) => void; id?: string; children: ReactNode }) {
  return (
    <a {...rest} className={classOf(tone, small, className)} href={href} target="_blank" rel="noopener" onClick={(e) => onOpen?.(e.ctrlKey || e.metaKey || e.shiftKey)} onAuxClick={(e) => e.button === 1 && onOpen?.(true)}>
      {children}
    </a>
  );
}
