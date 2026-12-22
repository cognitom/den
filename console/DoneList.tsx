// リポジトリの画面のイシューの一覧の「完了」。閉じた issue と、issue のない閉じた PR を、閉じた時刻の新しい順に、閉じた日ごとの小見出し（今日、昨日、日付）を挟んで並べる。
// マージした PR の行と、マージした PR で閉じた issue の行には、2 行目の右端に PR の変化量（+/-）を置く。
// 読み足しは work-data.ts の useClosed。
// 探す字を入れている間は（IssuesView.tsx が絞った行を渡す）、日付の小見出しを外して閉じた順に並べる。
import type { ReactNode } from "react";
import { Button } from "react-aria-components";
import type { ClosedItem, Persona } from "./den.ts";
import { CloseIcon, IssueDoneIcon, IssueSkipIcon, MergedIcon, PrClosedIcon, SearchIcon } from "./icons.tsx";
import { Diff, ExtLink, RowTitle } from "./IssueList.tsx";
import { ListHead, ListRow, type RowTone, RowList } from "./ListRow.tsx";
import { isComposing } from "./keys.ts";
import { noAutofill } from "./noAutofill.ts";
import { Spin } from "./Spin.tsx";
import { ago, closedKind, closedOwner, dayLabel } from "./work.ts";
import styles from "./DoneList.module.css";

const KINDS: Record<ReturnType<typeof closedKind>, { icon: ReactNode; tone: RowTone }> = {
  solved: { icon: <IssueDoneIcon />, tone: "merged" },
  skipped: { icon: <IssueSkipIcon />, tone: "muted" },
  merged: { icon: <MergedIcon />, tone: "merged" },
  closed: { icon: <PrClosedIcon />, tone: "muted" },
};

export type DoneListProps = {
  repo: string;
  repoFull: string | null;
  items: ClosedItem[] | null;
  more: boolean;
  failed: boolean;
  personas: Persona[];
  selected: number | null;
  onPick: (n: number) => void;
  /** 探す字で絞っている（items は絞った後）。日付の小見出しを外す。 */
  finding?: boolean;
};

/**
 * 一覧のいちばん上の、探す欄。右端の ✕ か Esc で閉じる。
 * フォーカスは 🔍 を押したときだけ置く（IssuesView.tsx）。一覧を作り直したときに置くと、スマートフォンでキーボードが勝手に出る。
 */
export function DoneFind({ value, onChange, onClose }: { value: string; onChange: (v: string) => void; onClose: () => void }) {
  return (
    <div className={styles.find} data-testid="done-find">
      <SearchIcon />
      <input
        id="doneFind"
        type="search"
        enterKeyHint="search"
        value={value}
        placeholder="件名や番号で探す"
        aria-label="件名や番号で探す"
        {...noAutofill}
        autoCapitalize="off"
        spellCheck={false}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => {
          // 日本語の変換を Esc で取り消すときは閉じない。閉じたら、ほかの受け口（重ねて開いた画面など）に同じ Esc を渡さない
          if (e.key !== "Escape" || e.defaultPrevented || isComposing(e.nativeEvent)) return;
          e.preventDefault();
          onClose();
        }}
      />
      <Button className={styles.close} id="doneFindClose" aria-label="探すのをやめる" onPress={onClose}>
        <CloseIcon />
      </Button>
    </div>
  );
}

export function DoneList({ repo, repoFull, items, more, failed, personas, selected, onPick, finding = false }: DoneListProps) {
  if (!items) return <p className={styles.none}>{failed ? "読み込めませんでした。" : "読み込み中…"}</p>;
  if (!items.length && !(finding && more)) return <p className={styles.none}>{finding ? "見つかりません" : "完了したイシューはありません"}</p>;
  const now = Date.now();
  const rows: ReactNode[] = [];
  let day: string | null = null;
  for (const i of items) {
    const d = dayLabel(i.closed_at, now);
    if (!finding && d !== day) rows.push(<ListHead key={`d:${d}`}>{d}</ListHead>);
    day = d;
    const k = KINDS[closedKind(i)];
    const meta = [closedOwner(i.owner, personas, repo), ...i.pulls.map((pr) => `PR #${pr.number}`), ago(i.closed_at, now)].filter(Boolean).join(" · ");
    const url = repoFull ? `https://github.com/${repoFull}/${i.kind === "pull" ? "pull" : "issues"}/${i.number}` : null;
    rows.push(
      <ListRow
        key={`i${i.number}`}
        icon={k.icon}
        tone={k.tone}
        title={<RowTitle n={i.number} title={i.title} />}
        meta={
          <>
            <span>{meta}</span>
            {i.diff ? (
              <span className={styles.diff}>
                <Diff d={i.diff} />
              </span>
            ) : null}
          </>
        }
        done
        selected={selected === i.number}
        onPress={() => onPick(i.number)}
        end={<ExtLink n={i.number} url={url} />}
      />,
    );
  }
  return (
    <>
      <RowList tight top label="完了">
        {rows}
      </RowList>
      {/* 読み足せなかった後も、間をおいて読み直すので、この行のまま見せる */}
      {more ? (
        <div className={styles.older} role="status">
          <Spin />
          続きを読み込んでいます
        </div>
      ) : null}
    </>
  );
}
