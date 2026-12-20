// 記録の 1 行。行頭にサブエージェントの印とタグのアイコン、続けて文。長い文は 1 行で「…」に切る。
// 行を押すと記録の詳細を開く（onPress）。リンク先があれば、右端の ↗（href）だけをリンクにする。
// 重さはタグで決める。danger は文を --crit の太字に、important と alert は文を --fg にする（ほかは --muted）。
import type { ReactNode } from "react";
import { Pressable } from "./Pressable.tsx";
import { ExtIcon, SubagentMark, type Tag, TagIcons } from "./icons.tsx";
import styles from "./RecordRow.module.css";

export type RecordRowProps = {
  tags?: Tag[];
  /** サブエージェントの記録（行頭に印を置く）。 */
  subagent?: boolean;
  /** 文。 */
  text?: ReactNode;
  /** パスの記録（「…を編集した」）。パスは頭の側から「…」で切り、後ろの verb は切らない。text の代わりに渡す。 */
  path?: { path: string; verb: string };
  /** 続けて起きた同じ記録をまとめた数。2 以上なら文の後ろに「(n)」を添える（文を切っても残す）。 */
  count?: number;
  /** 記録の詳細に出している行。地を --fill にする。 */
  picked?: boolean;
  /** 行を押した（記録の詳細を開く）。なければ押せない行（地も付けない）。 */
  onPress?: () => void;
  /** 右端の ↗ のリンク先。 */
  href?: string;
  /** 右端の ↗ を自分で描くとき（den の中のページへのリンクなど）。描く部品に extClass を付けさせる。href の代わりに渡す。 */
  ext?: (extClass: string) => ReactNode;
};

/** 右端の ↗ の見た目（ext で自分で描くとき）。 */
export const extClass = styles.ext ?? "";

const weightOf = (tags: Tag[]) => (tags.includes("danger") ? "danger" : tags.includes("important") ? "imp" : tags.includes("alert") ? "alert" : undefined);

export function RecordRow({ tags = [], subagent = false, text, path, count, picked = false, onPress, href, ext }: RecordRowProps) {
  const body = (
    <>
      {subagent ? <SubagentMark /> : null}
      <TagIcons tags={tags} />
      {path ? (
        <span className={`${styles.text} ${styles.path}`}>
          <span className={styles.p}>
            <bdi dir="ltr">{path.path}</bdi>
          </span>
          <span className={styles.v}>{path.verb}</span>
        </span>
      ) : (
        <span className={styles.text}>{text}</span>
      )}
      {(count ?? 0) > 1 ? <span className={styles.n}>({count})</span> : null}
    </>
  );
  return (
    <div className={styles.row} data-weight={weightOf(tags)} data-picked={picked || undefined} data-open={onPress ? true : undefined}>
      {onPress ? (
        <Pressable className={styles.open} onPress={onPress} aria-current={picked}>
          {body}
        </Pressable>
      ) : (
        <span className={styles.open}>{body}</span>
      )}
      {href ? (
        <a className={styles.ext} href={href} target="_blank" rel="noopener" aria-label="GitHub で開く">
          <ExtIcon />
        </a>
      ) : ext ? (
        ext(extClass)
      ) : null}
    </div>
  );
}
