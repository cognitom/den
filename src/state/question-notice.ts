// 質問の答えと取り下げを人格に知らせるお知らせの形と文。`QuestionDesk` が積むときと、`NoticeQueue` が den の起動の後に積み直すときに使う。

import type { Question } from "./questions.ts";

/** 連絡係で人格に送る、質問の答えか取り下げ（`answer`）、コマンドの解説の依頼（`explain`）、見送りの指摘を替えたお知らせ（`finding`）。`key` は同じ依頼を見分ける鍵。 */
export type QuestionNotice = { kind: "answer" | "explain" | "finding"; persona: string; key: string; text: string };

/** コンソールから答えた質問の答えか、コンソールから取り下げたことを人格に届ける依頼。 */
export function answerRequest(question: Question): QuestionNotice {
  return { kind: "answer", persona: question.persona, key: question.id, text: question.state === "withdrawn" ? dismissText(question) : answerText(question) };
}

/**
 * コンソールから取り下げた質問と承認（`dismiss_question`）の、人格に送るお知らせの文。
 * 取り下げは、チャットで答えた後の片付けにも使われる。答えをもらっていればそれに従わせ、もらっていなければ、質問でも承認でも、その件は進めずに利用者から話があるまで待たせる。
 */
function dismissText(question: Question): string {
  const label = question.kind === "approval" ? "承認" : "質問";
  return [
    `den から、${label} ${question.id} を利用者が取り下げました。den で取り下げ済みにしました。この件はチャットで答えをもらっていればそれに従い、もらっていなければ進めず、利用者から話があるまで待ってください（聞き直さない）。`,
    `${label}: ${question.text}`,
  ].join("\n");
}

/** コンソールから答えた質問（`answer_question`）の、人格に送るお知らせの文。 */
function answerText(question: Question): string {
  if (question.kind === "approval") return [`den から、承認 ${question.id} を利用者が承認しました（答え済みにしました）。`, `承認: ${question.text}`].join("\n");
  const lines = [`den から、質問 ${question.id} への利用者の答えです（答え済みにしました）。`, `質問: ${question.text}`];
  const choice = question.answer?.choice ?? null;
  if (choice !== null) lines.push(`選んだ選択肢: ${question.choices.indexOf(choice) + 1}. ${choice}`);
  return lines.join("\n");
}
