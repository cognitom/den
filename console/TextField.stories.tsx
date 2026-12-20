// 入力欄と複数行の入力欄（TextField.tsx）の状態。入っている形は、React Aria が入っている間だけ付ける印を初めから付けて見せる。
import type { Story } from "@ladle/react";
import { Input, Label, TextArea, TextField as AriaTextField } from "react-aria-components";
import { TextField } from "./TextField.tsx";
import { Board, Cell, Row, focusedArea, focusedInput } from "./story.tsx";
import styles from "./TextField.module.css";
import story from "./story.module.css";

const LINES = "cognitom/den\ncognitom/den-dev";

/** 入っている形。TextField と同じ組み立てに、入っている印を付けた入力を置く。 */
function Focused({ multiline = false }: { multiline?: boolean }) {
  return (
    <AriaTextField className={styles.field} defaultValue={multiline ? LINES : "den"}>
      <Label className={styles.label}>{multiline ? "リポジトリ" : "名前"}</Label>
      {multiline ? <TextArea className={styles.area} rows={3} render={focusedArea} /> : <Input className={styles.input} render={focusedInput} />}
    </AriaTextField>
  );
}

export const Fields: Story = () => (
  <Board title="入力欄">
    <Row label="1 行">
      <Cell label="ふつう">
        <div className={story.field}>
          <TextField label="名前" placeholder="例: 🦊 den" />
        </div>
      </Cell>
      <Cell label="入っている">
        <div className={story.field}>
          <Focused />
        </div>
      </Cell>
      <Cell label="使えない">
        <div className={story.field}>
          <TextField label="名前" defaultValue="den" isDisabled />
        </div>
      </Cell>
      <Cell label="誤り">
        <div className={story.field}>
          <TextField label="名前" defaultValue="den" isInvalid errorMessage="同じ名前の担当がいます" />
        </div>
      </Cell>
    </Row>
    <Row label="複数行">
      <Cell label="ふつう">
        <div className={story.field}>
          <TextField label="リポジトリ" multiline placeholder="owner/repo" />
        </div>
      </Cell>
      <Cell label="入っている">
        <div className={story.field}>
          <Focused multiline />
        </div>
      </Cell>
      <Cell label="使えない">
        <div className={story.field}>
          <TextField label="リポジトリ" multiline defaultValue={LINES} isDisabled />
        </div>
      </Cell>
      <Cell label="誤り">
        <div className={story.field}>
          <TextField label="リポジトリ" multiline defaultValue={LINES} isInvalid errorMessage="読めない行があります" />
        </div>
      </Cell>
    </Row>
  </Board>
);
Fields.storyName = "入力欄";
