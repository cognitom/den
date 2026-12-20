// 一覧の行（ListRow.tsx）。カードの上の一覧（選んだ行は --fill）と、地の上の一覧（選んだ行は --card）。長い文・空のとき。
import type { Story } from "@ladle/react";
import { useState } from "react";
import { Badge } from "./Badge.tsx";
import { Card } from "./Card.tsx";
import { ExtIcon, IssueDoneIcon, IssueIcon, IssueSkipIcon, KeyIcon, MergedIcon, PrIcon, WorkingIcon } from "./icons.tsx";
import { ListHead, ListRow, RowList } from "./ListRow.tsx";
import { Board } from "./story.tsx";
import styles from "./story.module.css";

const ext = (
  <a href="https://github.com/cognitom/den-dev/issues/1347" target="_blank" rel="noopener" aria-label="GitHub で開く">
    <ExtIcon />
  </a>
);

function Issues() {
  const [sel, setSel] = useState(1347);
  const row = (n: number) => ({ selected: sel === n, onPress: () => setSel(n) });
  return (
    <RowList label="イシューの一覧">
      <ListHead>作業中</ListHead>
      <ListRow pos={1} title="新しいコンソールの、並べる部品を作る" meta={<><span>#1347</span><Badge tone="persona"><span>🦊 den</span><WorkingIcon /></Badge></>} end={ext} {...row(1347)} />
      <ListRow pos={2} title="ホーム（列とタイムライン）" meta={<><span>#1348</span><Badge tone="merge"><span>🐻 kuma</span><KeyIcon /></Badge></>} end={ext} {...row(1348)} />
      <ListHead>キュー</ListHead>
      <ListRow icon={<IssueIcon />} tone="ok" title="リポジトリのイシューの一覧" meta={<span>#1350</span>} end={ext} {...row(1350)} />
      <ListRow
        icon={<PrIcon />}
        tone="ok"
        title="とても長いイシューの名前は、行の幅で折り返す。サブエージェントの記録を読み込んでいる途中で den から応答がないときの知らせを、記録の詳細の列の上に出す"
        meta={<><span>#1351</span><Badge tone="pr">#1366</Badge><Badge tone="maker" title="🐼 とても長い名前の人格のバッジ">🐼 とても長い名前の人格のバッジ</Badge><Badge tone="warn" title="→ release/2026-12">→ release/2026-12</Badge></>}
        end={ext}
        {...row(1351)}
      />
      <ListHead>閉じた</ListHead>
      <ListRow icon={<MergedIcon />} tone="merged" title="操作の部品" meta={<span>#1346</span>} {...row(1346)} />
      <ListRow icon={<IssueDoneIcon />} tone="muted" done title="外枠" meta={<span>#1345</span>} {...row(1345)} />
      <ListRow icon={<IssueSkipIcon />} tone="muted" done title="見送った issue（2 行目なし。押せない）" />
    </RowList>
  );
}

function Repos() {
  const [sel, setSel] = useState("den-dev");
  const repos = [
    ["🦊", "den-dev"],
    ["🐻", "den"],
    ["🐼", "とても長い名前のリポジトリ-with-a-very-long-name-that-does-not-fit"],
  ] as const;
  return (
    <RowList onGround label="リポジトリの一覧">
      {repos.map(([emoji, name]) => (
        <ListRow key={name} icon={<span className={styles.emoji}>{emoji}</span>} title={name} selected={sel === name} onPress={() => setSel(name)} />
      ))}
    </RowList>
  );
}

export const Rows: Story = () => (
  <>
    <Board title="一覧の行（カードの上）" ground>
      <Card label="カードの上の一覧" data-testid="rows-card">
        <div className={styles.listpad}>
          <Issues />
        </div>
      </Card>
    </Board>
    <Board title="一覧の行（地の上）" ground>
      <div data-testid="rows-ground">
        <Repos />
      </div>
    </Board>
    <Board title="空の一覧" ground>
      <Card label="空の一覧">
        <div className={styles.listpad}>
          <RowList label="空の一覧">
            <ListHead>作業中</ListHead>
          </RowList>
          <p className={styles.none}>受け持っている issue はありません</p>
        </div>
      </Card>
    </Board>
  </>
);
Rows.storyName = "一覧の行";
