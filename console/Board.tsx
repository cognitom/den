// 設定の画面のカードの盤。保存とバックアップ（StoreView.tsx）と会議と共有のメモリ（MeetingView.tsx）が使う。
// 上にヘッダーのバー（「‹」と見出し）、その下をスクロールさせ、地（--ground）の上に段の見出しと、段ごとの行の束を枠のない --card のカードにして置く。
// 本文の左右に 12px（切り欠きがあればその分）をあけて最大 720px。カードの中の行どうしに線は引かない。
import { type ReactNode, useLayoutEffect } from "react";
import { Button as AriaButton } from "react-aria-components";
import { Button } from "./Button.tsx";
import { closeSettings } from "./history.ts";
import { LeftIcon } from "./icons.tsx";
import { Head } from "./Shell.tsx";
import styles from "./Board.module.css";

export { styles as boardStyles };

/** 盤。id は画面の id、backId は「‹」の id（開いたらフォーカスする）、end はバーの右端に置くもの（「🛟 サポート」）。「‹」で設定の画面を閉じる。 */
export function Board({ id, title, backId, testId, end, children }: { id: string; title: string; backId: string; testId: string; end?: ReactNode; children: ReactNode }) {
  // 開いたら「‹」にフォーカスする
  useLayoutEffect(() => {
    document.getElementById(backId)?.focus({ preventScroll: true });
  }, [backId]);
  const back = (
    <AriaButton className={styles.back} id={backId} aria-label="戻る" onPress={closeSettings}>
      <LeftIcon />
    </AriaButton>
  );
  return (
    <div className={styles.view} id={id} data-testid={testId}>
      <Head title={title} lead={back} edge testId={`${testId}-head`}>
        {end}
      </Head>
      <div className={styles.body} id={`${id}Body`}>
        {children}
      </div>
    </div>
  );
}

/** 段の見出し。end は右端に置くもの（共有のメモリの字数と数）。 */
export function Sec({ id, children, end }: { id?: string; children: ReactNode; end?: ReactNode }) {
  return (
    <h2 className={styles.sec} id={id}>
      {children}
      {end ? <span className={styles.secEnd}>{end}</span> : null}
    </h2>
  );
}

/** 段の行の束（カード）。 */
export function Group({ id, children }: { id?: string; children: ReactNode }) {
  return (
    <div className={styles.group} id={id} data-testid="card">
      {children}
    </div>
  );
}

/**
 * 1 行。左にアイコンと名前、右に値。sub は値の下の小さな字（行を折り返す）。tone は値の色（warn は公開になっている、muted は分からない）。
 * fill なら、値を右寄せにせず残りの幅いっぱいに置く（バックアップ先のフィールド）。
 */
export function Row({ id, icon, name, nameId, valId, children, sub, tone, fill = false, className }: { id?: string; icon: ReactNode; name: ReactNode; nameId?: string; valId?: string; children?: ReactNode; sub?: ReactNode; tone?: "warn" | "muted"; fill?: boolean; className?: string }) {
  return (
    <div className={[styles.row, sub ? styles.tall : null, tone === "warn" && styles.warn, tone === "muted" && styles.muted, className].filter(Boolean).join(" ")} id={id}>
      <span className={styles.icon} aria-hidden="true">
        {icon}
      </span>
      <span className={styles.name} id={nameId}>
        {name}
      </span>
      {children !== undefined ? <span className={fill ? `${styles.val} ${styles.fill}` : styles.val} id={valId}>{children}</span> : null}
      {sub ? <span className={styles.sub}>{sub}</span> : null}
    </div>
  );
}

/** 行の束の下の添え書き。tone は warn（注意）か err（断られた理由）か busy（回るアイコンを添えた、している間の文）。 */
export function Note({ id, tone, role, children }: { id?: string; tone?: "warn" | "err" | "busy"; role?: "alert" | "status"; children: ReactNode }) {
  return (
    <p className={[styles.note, tone && styles[`note-${tone}`]].filter(Boolean).join(" ")} id={id} role={role}>
      {children}
    </p>
  );
}

/** 読めなかった知らせ。den の答えの文と「読み直す」。 */
export function Failed({ text, onRetry }: { text: string; onRetry: () => void }) {
  return (
    <div className={styles.err} role="alert">
      <span>{text}</span>
      <Button small onPress={onRetry}>
        読み直す
      </Button>
    </div>
  );
}

/** 読んでいる間と、空の知らせ。 */
export function Empty({ id, children }: { id?: string; children: ReactNode }) {
  return (
    <p className={styles.empty} id={id} role="status">
      {children}
    </p>
  );
}
