// 記録のタグの絞り込み（FeedFilter.tsx）。押してメニューを開き、タグを選ぶ。名前は「すべて」「タグ n」「なし」に替わる。
import type { Story } from "@ladle/react";
import { useState } from "react";
import { FeedFilter } from "./FeedFilter.tsx";
import { TAGS, type Tag } from "./icons.tsx";
import { Board, Cell, Row } from "./story.tsx";
import styles from "./story.module.css";

function Live({ start, id }: { start: Tag[]; id: string }) {
  const [tags, setTags] = useState<Tag[]>(start);
  return (
    <div className={styles.stack}>
      <div>
        <FeedFilter tags={tags} onChange={setTags} id={id} />
      </div>
      <div className={styles.state} data-testid="feed-tags">
        {tags.join(" ") || "（なし）"}
      </div>
    </div>
  );
}

export const FeedFilters: Story = () => (
  <Board title="記録の絞り込み">
    <Row label="押して選ぶ">
      <Cell label="すべて">
        <Live start={[...TAGS]} id="feedPick-all" />
      </Cell>
      <Cell label="一部">
        <Live start={["github", "important", "danger"]} id="feedPick-some" />
      </Cell>
      <Cell label="なし">
        <Live start={[]} id="feedPick-none" />
      </Cell>
    </Row>
  </Board>
);
FeedFilters.storyName = "記録の絞り込み";
