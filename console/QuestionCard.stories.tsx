// 質問・承認・連絡・アカウントのカード（QuestionCard.tsx）。答えを待つ・答え済み・取り下げ、送っている間と押せないとき、長い文、選択肢やチャットの行き先がないとき。
import type { Story } from "@ladle/react";
import { useState } from "react";
import { Button } from "./Button.tsx";
import { QuestionCard, type QuestionCardData, USER_WITHDRAWN } from "./QuestionCard.tsx";
import { Board, Column, Row } from "./story.tsx";
import styles from "./story.module.css";

const CHAT = "https://claude.ai/code/session_example";
const ASK: QuestionCardData = {
  id: "#q12",
  state: "waiting",
  text: "ホームの列の幅を 460px と 330px のどちらにそろえますか",
  choices: ["460px（タイムラインに合わせる）", "330px（issue の列に合わせる）", "今のまま"],
  recommend: 1,
};
const NOTICE: QuestionCardData = { id: "#q14", kind: "notice", state: "waiting", text: "撮影の代用品の den を立て直しました。続きは明日にします" };
const LONG_TEXT =
  "サブエージェントの記録を読み込んでいる途中で den から応答がないとき、記録の詳細の列の上に知らせを出すか、列の中の空いた所に出すかを決めてください。どちらでも、読み直すボタンを添えます。https://github.com/cognitom/den-dev/issues/1353#issuecomment-0123456789";

/** 押すと答えを送ったことにする質問（送っている間は 1.5 秒）。 */
function Live() {
  const [q, setQ] = useState<QuestionCardData>({ ...ASK, id: "#q20" });
  const [busy, setBusy] = useState(false);
  const send = (next: QuestionCardData) => {
    setBusy(true);
    setTimeout(() => {
      setBusy(false);
      setQ(next);
    }, 1500);
  };
  return (
    <div className={styles.stack}>
      <QuestionCard
        q={q}
        chatUrl={CHAT}
        isBusy={busy}
        onAnswer={(n) => send({ ...q, state: "answered", answer: { choice: q.choices![n - 1] } })}
        onDismiss={() => send({ ...q, state: "withdrawn", reason: USER_WITHDRAWN })}
      />
      <Button tone="text" small onPress={() => setQ({ ...ASK, id: "#q20" })}>
        戻す
      </Button>
    </div>
  );
}

/** ✕ を押すと片付けたことにする連絡（片付けた後は「戻す」で元に戻す）。 */
function Notice() {
  const [q, setQ] = useState<QuestionCardData>(NOTICE);
  if (q.state === "waiting") return <QuestionCard q={q} onDismiss={() => setQ({ ...q, state: "withdrawn", reason: USER_WITHDRAWN })} />;
  return (
    <div className={styles.stack}>
      <QuestionCard q={q} />
      <Button tone="text" small onPress={() => setQ(NOTICE)}>
        戻す
      </Button>
    </div>
  );
}

export const Questions: Story = () => (
  <>
    <Board title="答えを待つ">
      <Row label="質問">
        <Column testId="q-wait">
          <QuestionCard q={ASK} chatUrl={CHAT} />
        </Column>
      </Row>
      <Row label="承認">
        <Column testId="q-approval">
          <QuestionCard q={{ id: "#q13", kind: "approval", state: "waiting", text: "PR #1364 をマージしてよいですか", choices: ["承認"] }} chatUrl={CHAT} />
        </Column>
      </Row>
      <Row label="連絡">
        <Column testId="q-notice">
          <Notice />
        </Column>
      </Row>
      <Row label="アカウント">
        <Column testId="q-account">
          <QuestionCard q={{ id: "#q19", kind: "account", state: "waiting", text: "Claude のサインイン（~/.claude-librize）が切れました。" }} onSignin={() => {}} onDismiss={() => {}} />
        </Column>
      </Row>
      <Row label="取り下げる">
        <Column testId="q-dismissing">
          <QuestionCard q={{ ...ASK, id: "#q15" }} chatUrl={CHAT} defaultDismissing />
        </Column>
      </Row>
      <Row label="送っている">
        <Column testId="q-busy">
          <QuestionCard q={{ ...ASK, id: "#q16" }} chatUrl={CHAT} isBusy />
        </Column>
      </Row>
      <Row label="押せない">
        <Column testId="q-off">
          <QuestionCard q={{ ...ASK, id: "#q17" }} chatUrl={CHAT} isDisabled />
          <QuestionCard q={{ id: "#q18", kind: "approval", state: "waiting", text: "den につながっていない間は押せない", choices: ["承認"] }} isDisabled />
        </Column>
      </Row>
      <Row label="押して答える">
        <Column>
          <Live />
        </Column>
      </Row>
    </Board>
    <Board title="答え済み・取り下げ">
      <Row label="答え済み">
        <Column testId="q-done">
          <QuestionCard q={{ ...ASK, id: "#q21", state: "answered", answer: { choice: ASK.choices![0] } }} />
          <QuestionCard q={{ ...ASK, id: "#q22", state: "answered", answer: { text: "460px にして、狭い画面では 1 列にする" } }} />
          <QuestionCard q={{ id: "#q23", kind: "approval", state: "answered", text: "PR #1364 をマージしてよいですか", choices: ["承認"], answer: { choice: "承認" } }} />
        </Column>
      </Row>
      <Row label="取り下げ">
        <Column testId="q-withdrawn">
          <QuestionCard q={{ ...ASK, id: "#q24", state: "withdrawn", reason: "issue が閉じられた" }} />
          <QuestionCard q={{ id: "#q25", kind: "notice", state: "withdrawn", text: "片付けた連絡（理由は出さない）", reason: USER_WITHDRAWN }} />
          <QuestionCard q={{ id: "#q26", kind: "notice", state: "withdrawn", text: "人格が取り下げた連絡", reason: "人格がおいとました" }} />
        </Column>
      </Row>
    </Board>
    <Board title="長い文・空のとき">
      <Row label="長い文">
        <Column testId="q-long">
          <QuestionCard q={{ id: "#q31", state: "waiting", text: LONG_TEXT, choices: [LONG_TEXT, "短い選択肢"], recommend: 2 }} chatUrl={CHAT} />
        </Column>
      </Row>
      <Row label="選択肢なし">
        <Column testId="q-empty">
          <QuestionCard q={{ id: "#q32", state: "waiting", text: "選択肢のない質問（チャットで答える）" }} />
          <QuestionCard q={{ id: "#q33", state: "answered", text: "答えの中身が届いていない答え済みの質問" }} />
        </Column>
      </Row>
    </Board>
  </>
);
Questions.storyName = "質問のカード";
