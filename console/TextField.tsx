// 入力欄と複数行の入力欄。上に小さな名前、下に誤りの文を置く。React Aria の TextField に見た目を付ける。
// 複数行の入力欄は、1 行に 1 つずつ書く（リポジトリの追加）。
import type { CSSProperties, ReactNode } from "react";
import { FieldError, Input, Label, TextArea, TextField as AriaTextField, type TextFieldProps as AriaTextFieldProps } from "react-aria-components";
import { noAutofill } from "./noAutofill.ts";
import styles from "./TextField.module.css";

export type TextFieldProps = Omit<AriaTextFieldProps, "className" | "children"> & {
  /** 上の名前。なければ aria-label を渡す。 */
  label?: ReactNode;
  /** 複数行にする。等幅の字で 1 行 24px にし、書いた行の数に合わせて高くなる（rows は低いときの行の数）。 */
  multiline?: boolean;
  rows?: number;
  placeholder?: string;
  /** 誤りの文。isInvalid のときだけ出す。 */
  errorMessage?: ReactNode;
  /** 自動入力の候補を出させない（noAutofill.ts）。パスワードマネージャーに埋めさせたくない欄（サインインのコード）に付ける。 */
  noAutofill?: boolean;
  className?: string;
};

export function TextField({ label, multiline = false, rows = 3, placeholder, errorMessage, noAutofill: off = false, className, ...props }: TextFieldProps) {
  const fill = off ? noAutofill : {};
  return (
    <AriaTextField {...props} className={[styles.field, className].filter(Boolean).join(" ")}>
      {label ? <Label className={styles.label}>{label}</Label> : null}
      {multiline ? <TextArea className={styles.area} rows={rows} placeholder={placeholder} style={{ "--rows": rows } as CSSProperties} {...fill} /> : <Input className={styles.input} placeholder={placeholder} {...fill} />}
      <FieldError className={styles.error}>{errorMessage}</FieldError>
    </AriaTextField>
  );
}
