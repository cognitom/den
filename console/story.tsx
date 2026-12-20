// 部品の一覧（Ladle。console/*.stories.tsx）で、部品を状態ごとに並べる枠。コンソールには入れない。
// 押した・触れた形は、React Aria が触れている間だけ付ける印（data-pressed など）を、render で初めから付けて見せる。
import type { JSX, ReactElement, ReactNode } from "react";
import styles from "./story.module.css";

/** 地（--ground）の上のカード（--card）。部品はカードの上に置いて見せる。ground なら、カードを敷かずに地の上に置く（カードそのものと、地の上の一覧）。 */
export function Board({ title, ground = false, children }: { title: string; ground?: boolean; children: ReactNode }) {
  return (
    <section className={styles.board} aria-label={title}>
      <h2 className={styles.title}>{title}</h2>
      <div className={ground ? styles.ground : styles.card}>{children}</div>
    </section>
  );
}

/** 列の幅（メンバーの列の 358px。狭い画面では幅いっぱい）の流れ。吹き出し・記録の行・質問のカードを、流れと同じ間で縦に並べる。 */
export function Column({ children, testId }: { children: ReactNode; testId?: string }) {
  return (
    <div className={styles.column} data-testid={testId}>
      {children}
    </div>
  );
}

/** 1 つの種類を、状態ごとに横に並べる段。 */
export function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className={styles.row}>
      <div className={styles.label}>{label}</div>
      <div className={styles.cells}>{children}</div>
    </div>
  );
}

/** 状態の 1 つ。下に状態の名前を置く。 */
export function Cell({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className={styles.cell}>
      <div className={styles.thing}>{children}</div>
      <div className={styles.state}>{label}</div>
    </div>
  );
}

/** 押している形のボタン（React Aria の render に渡す）。 */
export const pressedButton = (props: JSX.IntrinsicElements["button"]): ReactElement => <button {...props} data-pressed="true" data-hovered="true" />;
/** 触れている形のメニューの項目。 */
export const focusedItem = (props: JSX.IntrinsicElements["div"] | JSX.IntrinsicElements["a"]): ReactElement =>
  "href" in props ? <a {...(props as JSX.IntrinsicElements["a"])} data-focused="true" data-hovered="true" /> : <div {...(props as JSX.IntrinsicElements["div"])} data-focused="true" data-hovered="true" />;
/** 入っている形の入力欄。 */
export const focusedInput = (props: JSX.IntrinsicElements["input"]): ReactElement => <input {...props} data-focused="true" />;
export const focusedArea = (props: JSX.IntrinsicElements["textarea"]): ReactElement => <textarea {...props} data-focused="true" />;
