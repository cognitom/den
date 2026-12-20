// 記録の行（RecordRow.tsx）。タグと重さ、サブエージェント、まとめた数、パス、詳細に出している行、↗ のリンク、長い文、タグのないとき、押せない行。
import type { Story } from "@ladle/react";
import { useState } from "react";
import { RecordRow } from "./RecordRow.tsx";
import { Board, Column, Row } from "./story.tsx";

const LONG = "とても長い記録の文は 1 行で「…」に切る。bun test console panel を回して、console/ と管理盤のテストだけを確かめた";

function Pick() {
  const [at, setAt] = useState(2);
  return (
    <Column testId="records-pick">
      {[1, 2, 3].map((n) => (
        // 2 行目は危険・警告の印。選んだ行（--fill）でも「!」を行の地で抜く
        <RecordRow key={n} tags={n === 2 ? ["shell", "alert", "danger"] : ["claude"]} text={`押すと詳細を開く記録 ${n}`} picked={at === n} onPress={() => setAt(n)} />
      ))}
    </Column>
  );
}

export const Records: Story = () => (
  <>
    <Board title="記録の行">
      <Row label="タグと重さ">
        <Column testId="records">
          <RecordRow tags={["github"]} text="PR #1364 を作った" onPress={() => {}} href="https://github.com/cognitom/den-dev/pull/1364" />
          <RecordRow tags={["shell"]} text="bun test console panel" onPress={() => {}} />
          <RecordRow tags={["github", "important"]} text="PR #1364 をマージした" onPress={() => {}} />
          <RecordRow tags={["docker", "alert"]} text="コンテナが止まった" onPress={() => {}} />
          <RecordRow tags={["shell", "danger"]} text="git push --force" onPress={() => {}} />
        </Column>
      </Row>
      <Row label="印と数">
        <Column testId="records-marks">
          <RecordRow subagent tags={["claude"]} text="サブエージェントが調べた" onPress={() => {}} />
          <RecordRow tags={["web"]} text="ページを読んだ" count={3} onPress={() => {}} />
          <RecordRow tags={["tool"]} path={{ path: "console/components/very/deep/directory/QuestionCard.module.css", verb: " を編集した" }} onPress={() => {}} />
          <RecordRow tags={["tool"]} path={{ path: "console/Card.tsx", verb: " を編集した" }} onPress={() => {}} />
        </Column>
      </Row>
      <Row label="選んだ行">
        <Pick />
      </Row>
    </Board>
    <Board title="長い文・空のとき">
      <Row label="長い文">
        <Column testId="records-long">
          <RecordRow tags={["den", "github", "talk", "claude"]} text={LONG} count={12} onPress={() => {}} href="https://github.com/cognitom/den-dev/issues/1347" />
          <RecordRow tags={["shell", "danger"]} text={LONG} onPress={() => {}} />
        </Column>
      </Row>
      <Row label="タグなし">
        <Column testId="records-empty">
          <RecordRow text="タグのない記録" onPress={() => {}} />
          <RecordRow tags={["den"]} text="押せない行（人格が一覧にいない）" />
          <RecordRow tags={["den"]} text="" />
        </Column>
      </Row>
    </Board>
  </>
);
Records.storyName = "記録の行";
