import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { parseQuestionRef, questionRecommend, Questions, USER_WITHDRAWN_REASON } from "../src/state/questions.ts";

test("答え済み・取り下げは保持期間で消し、答えを待つ質問と、まだ届けていないコンソールの答えは残す", () => {
  const questions = new Questions(new Database(":memory:", { strict: true }));
  const waiting = questions.ask("a", "待つ", [], null, 1);
  const chat = questions.ask("a", "チャットで答えた", [], null, 1);
  const panel = questions.ask("a", "盤で答えた", ["x"], null, 1);
  const withdrawn = questions.ask("a", "取り下げた", [], null, 1);
  const late = questions.ask("a", "後で取り下げた", [], null, 1);
  const num = (id: string) => parseQuestionRef(id);
  questions.answer(num(chat.id), "a", null, "要約", true, 10);
  questions.answer(num(panel.id), null, 1, null, false, 10);
  questions.withdraw(num(withdrawn.id), "a", "要らない", 10);
  questions.withdraw(num(late.id), "a", "要らない", 30);
  expect(questions.prune(20)).toBe(2);
  expect(questions.list(["a"]).map((row) => row.id)).toEqual([waiting.id, panel.id, late.id]);
  // 届けたら消せる
  questions.markDelivered(num(panel.id), 40);
  expect(questions.undelivered()).toEqual([]);
  expect(questions.prune(20)).toBe(1);
  expect(questions.list(["a"]).map((row) => row.id)).toEqual([waiting.id, late.id]);
});

test("コンソールから取り下げた質問は、届けるまで保持期間でも消さない。人格が取り下げたもの（理由が同じでも）と、おいとまの取り下げは届けない", () => {
  const db = new Database(":memory:", { strict: true });
  const questions = new Questions(db);
  questions.ask("a", "盤で取り下げる", [], null, 1);
  questions.ask("a", "人格が同じ理由で取り下げる", [], null, 1);
  questions.ask("b", "おいとまで取り下げる", [], null, 1);
  expect(questions.withdrawByUser(1, 10)).toMatchObject({ state: "withdrawn", reason: USER_WITHDRAWN_REASON });
  questions.withdraw(2, "a", USER_WITHDRAWN_REASON, 10);
  expect(questions.retirePersona("b", "おいとましたため", 10)).toBe(1);
  expect(() => questions.withdrawByUser(1, 15)).toThrow("取り下げ済み");
  expect(questions.undelivered().map((row) => row.id)).toEqual(["#q1"]);
  expect(questions.prune(20)).toBe(2);
  questions.markDelivered(1, 30);
  expect(questions.undelivered()).toEqual([]);
  expect(questions.prune(20)).toBe(1);
});

test("勧める選択肢は、登録と聞き直しで付けられ、省けば null", () => {
  const db = new Database(":memory:", { strict: true });
  const questions = new Questions(db);
  questions.ask("a", "前の質問", ["x", "y"], null, 1);
  expect(questions.get(1).recommend).toBeNull();
  expect(questions.ask("a", "新しい質問", ["x", "y"], 2, 2).recommend).toBe(2);
  expect(questions.update(1, "a", "聞き直し", ["x", "y"], 1, 3).recommend).toBe(1);
});

test("勧める選択肢は選択肢の 1 始まりの番号。選択肢のない質問には付けられない", () => {
  expect(questionRecommend(undefined, ["x"])).toBeNull();
  expect(questionRecommend(null, [])).toBeNull();
  expect(questionRecommend(2, ["x", "y"])).toBe(2);
  for (const bad of [0, 3, 1.5, "1", true]) expect(() => questionRecommend(bad, ["x", "y"])).toThrow();
  expect(() => questionRecommend(1, [])).toThrow("選択肢のない質問");
});

test("質問の番号は #q12 か q12 の形", () => {
  expect(parseQuestionRef("#q12")).toBe(12);
  expect(parseQuestionRef(" Q3 ")).toBe(3);
  for (const bad of ["12", "#12", "#q0", "#q", 12, null]) expect(() => parseQuestionRef(bad)).toThrow();
});
