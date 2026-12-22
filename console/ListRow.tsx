// 一覧の行（イシューの一覧、レポートの一覧、地の上のリポジトリの一覧）。
// 行を押すと詳細を開く（onPress）。右端の操作（↗ のリンク、マージ権のスイッチ）は end に置き、行の押す所とは分ける。
// 押したときと選んだ行の地は、行の左右 6px（列を並べる幅では 8px）内側に角 --row-r で敷き、字の位置はほかの行のまま。
import type { ReactNode } from "react";
import { Button } from "react-aria-components";
import styles from "./ListRow.module.css";

export type RowListProps = {
  /** 地の上に並べる一覧（リポジトリの一覧）。選んだ行を --card にし、押したときはそれより淡くする。カードの上の一覧は --fill。 */
  onGround?: boolean;
  /** 読み上げの名前。 */
  label?: string;
  /** 行の間をあけない（イシューの一覧）。 */
  tight?: boolean;
  /** 列のカードの一番上に置く一覧（イシューの一覧）。最初の見出しの字を、列が上にあけた 16px の所に置く。 */
  top?: boolean;
  children: ReactNode;
};

/** 行を並べる一覧。行の地は、一覧の左右の余白の外まで（置いた所の端まで）広げる。中身の左右の余白（--pl・--pr）はここで決める。 */
export function RowList({ onGround = false, label, tight = false, top = false, children }: RowListProps) {
  return (
    <ul className={[styles.list, onGround && styles.ground, tight && styles.tight, top && styles.top].filter(Boolean).join(" ")} aria-label={label}>
      {children}
    </ul>
  );
}

/**
 * まとまりの見出し。
 * - plain: --muted の小さな字（「完了」の日付）
 * - section: 一覧のまとまり（「キュー」「イシュー」）。高さ 40px で、スクロールしても上に残す。名前（太字）と件数（count）
 * - queue: キューの中の人格ごとのまとまり。頭に状態の丸（lead）、名前と件数
 */
export function ListHead({ kind = "plain", count, lead, children }: { kind?: "plain" | "section" | "queue"; count?: number; lead?: ReactNode; children: ReactNode }) {
  if (kind === "plain") return <li className={styles.head}>{children}</li>;
  return (
    <li className={kind === "section" ? styles.section : styles.queue}>
      {lead}
      <span className={styles.name}>{children}</span>
      {count !== undefined ? <span className={styles.count}>{count}</span> : null}
    </li>
  );
}

/** 行の頭の色。ok は開いた issue と PR、merged はマージ済み・解決済み、muted は閉じた・見送り。 */
export type RowTone = "ok" | "merged" | "muted";

export type ListRowProps = {
  /** 行の頭のアイコン（17px）。pos を渡したら、アイコンの代わりに順番の丸。 */
  icon?: ReactNode;
  tone?: RowTone;
  /** 並びの順番（作業中の行）。丸の中に数を出す。 */
  pos?: number;
  /** 1 行目。長ければ折り返す。 */
  title: ReactNode;
  /** 2 行目（番号、ラベル、バッジなど）。--muted の小さな字で、入らなければ折り返す。 */
  meta?: ReactNode;
  /** 3 行目（対応中の issue の最後の記録）。 */
  note?: ReactNode;
  /** 薄くして押せない行（マージ権を設定している間の、キューでない行）。 */
  off?: boolean;
  /** 選んだ行（詳細に出している行）。 */
  selected?: boolean;
  /** 済んだ行（閉じた issue）。1 行目を --muted にする。 */
  done?: boolean;
  /** 行を押した（詳細を開く）。 */
  onPress?: () => void;
  /** 右端の操作。行の押す所の外に置く。 */
  end?: ReactNode;
  /** 行の読み上げの名前（なければ中の字）。 */
  "aria-label"?: string;
};

export function ListRow({ icon, tone, pos, title, meta, note, off = false, selected = false, done = false, onPress, end, ...rest }: ListRowProps) {
  const head =
    pos !== undefined ? (
      <span className={`${styles.ic} ${styles.pos}`} aria-hidden="true">
        <span>{pos}</span>
      </span>
    ) : (
      <span className={styles.ic} data-tone={tone} aria-hidden="true">
        {icon}
      </span>
    );
  const body = (
    <>
      {head}
      <span className={styles.body}>
        <span className={styles.title}>{title}</span>
        {meta ? <span className={styles.meta}>{meta}</span> : null}
        {note ?? null}
      </span>
    </>
  );
  return (
    <li className={styles.item} data-off={off || undefined} inert={off || undefined}>
      <div className={styles.row} data-selected={selected || undefined} data-done={done || undefined}>
        {onPress ? (
          <Button className={styles.open} onPress={onPress} aria-current={selected || undefined} aria-label={rest["aria-label"]}>
            {body}
          </Button>
        ) : (
          // 押せない行（RecordRow と同じ）。押した色も付けない
          <span className={styles.open} data-static aria-current={selected || undefined}>
            {body}
          </span>
        )}
        {end ? <span className={styles.end}>{end}</span> : null}
      </div>
    </li>
  );
}
