// 選ぶ部品。並べた中から 1 つを選ぶ（「プラン | 完了」、会議の頻度、リポジトリのプロファイル）。React Aria の ToggleButtonGroup に見た目を付ける。
// 選んだものは外せない（いつも 1 つを選んでいる）。矢印のキーで選ぶものを移すのは React Aria に任せる。
import type { ReactNode } from "react";
import { ToggleButton, ToggleButtonGroup, type ToggleButtonProps } from "react-aria-components";
import styles from "./Seg.module.css";

export type SegProps<K extends string> = {
  /** 読み上げの名前。 */
  label: string;
  selected: K;
  onSelect: (key: K) => void;
  isDisabled?: boolean;
  className?: string;
  children: ReactNode;
};

export function Seg<K extends string>({ label, selected, onSelect, isDisabled, className, children }: SegProps<K>) {
  return (
    <ToggleButtonGroup
      aria-label={label}
      className={[styles.seg, className].filter(Boolean).join(" ")}
      selectionMode="single"
      disallowEmptySelection
      selectedKeys={[selected]}
      onSelectionChange={(keys) => {
        const [key] = keys;
        if (key !== undefined) onSelect(String(key) as K);
      }}
      isDisabled={isDisabled}
    >
      {children}
    </ToggleButtonGroup>
  );
}

/** 選ぶ部品の 1 つ。id は Seg の selected と onSelect で受け渡す値。 */
export function SegItem({ id, ...props }: Omit<ToggleButtonProps, "className" | "id"> & { id: string }) {
  return <ToggleButton {...props} id={id} className={styles.item} />;
}
