// den の中のページへのリンク。ホームのタイムラインと issue の列で使う。
// - 文の中の「#621」「PR #622」「owner/repo#12」を茶色の字のリンクにし、den のリポジトリなら押すとそのリポジトリのイシューで、その issue か PR を選ぶ。ほかは GitHub を新しいタブで開く
// - 人格の名前を、メンバーのその人格の列へのリンクにする。den の外の相手はリンクにしない
// den の中のリンクは、ページを読み直さずに移る（新しいタブで開く操作はブラウザに任せる）。
import type { MouseEvent, ReactNode } from "react";
import { go, goFromRecord } from "./history.ts";
import { ExtIcon } from "./icons.tsx";
import { type People, memberUrl } from "./home-model.ts";
import styles from "./Linked.module.css";

/** den の中のリンクを押した。修飾キーと中ボタンはブラウザに任せる。記録の詳細の中のリンクなら、詳細を閉じて移る（history.ts の goFromRecord）。 */
export function goInside(e: MouseEvent<HTMLAnchorElement>): void {
  if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
  e.preventDefault();
  e.stopPropagation();
  const href = e.currentTarget.getAttribute("href")!;
  if (e.currentTarget.closest("#record")) goFromRecord(href);
  else go(href);
}

/** 行き先へのリンク。den の中ならその場で移り、ほかは新しいタブ。 */
export function To({ href, inside, className, title, label, children }: { href: string; inside: boolean; className?: string; title?: string; label?: string; children: ReactNode }) {
  return inside ? (
    <a className={className} href={href} title={title} aria-label={label} onClick={goInside}>
      {children}
    </a>
  ) : (
    <a className={className} href={href} title={title} aria-label={label} target="_blank" rel="noopener" onClick={(e) => e.stopPropagation()}>
      {children}
    </a>
  );
}

/** 文。番号はリンクにする（番号だけのものは persona のリポジトリ）。 */
export function Linked({ text, persona, who }: { text: string | null | undefined; persona: string | null; who: People }) {
  if (typeof text !== "string" || !text) return <>{text ?? ""}</>;
  const parts = who.refsOf(text, persona);
  return (
    <>
      {parts.map((p, i) =>
        typeof p === "string" ? (
          p
        ) : (
          <To key={i} href={p.href} inside={p.inside} className={styles.ref}>
            {p.text}
          </To>
        ),
      )}
    </>
  );
}

/**
 * 人格の名前（内容 children）を、メンバーのその人格の列へのリンクにする。den の外の相手はリンクにせず、className があれば同じ class の span、なければ内容のまま。
 * title は詰めた名前の全体。
 */
export function PersonaLink({ id, who, className, title, children }: { id: string | null | undefined; who: People; className?: string; title?: string; children: ReactNode }) {
  if (id && who.byId(id)) {
    return (
      <a className={[className, styles.who].filter(Boolean).join(" ")} href={memberUrl(id)} title={title} onClick={goInside}>
        {children}
      </a>
    );
  }
  return className ? (
    <span className={className} title={title}>
      {children}
    </span>
  ) : (
    <>{children}</>
  );
}

/** 記録の右端の ↗。issue・PR の記録は、den のリポジトリなら文の中の番号と同じ den の中のページを開く。リンク先がなければ何も出さない。 */
export function ExtLink({ target, className }: { target: { href: string; inside: boolean; label: string } | null; className?: string }) {
  if (!target) return null;
  return (
    <To href={target.href} inside={target.inside} className={className ?? styles.ext} label={target.label}>
      <ExtIcon />
    </To>
  );
}
