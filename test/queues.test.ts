import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { Queues } from "../src/state/queues.ts";

/** den と同じく strict で開く（名前付きの引数を $ なしで渡す）。 */
const memory = () => new Database(":memory:", { strict: true });

test("入れる・並べ替える・渡す。位置は 1 始まりで、省けば末尾。リポジトリは大文字と小文字を区別しない", () => {
  const queues = new Queues(memory());
  expect(queues.place("o/a", 1, "a", null)).toEqual({ from: null, changed: true });
  queues.place("O/A", 2, "a", null);
  queues.place("o/a", 3, "a", 1);
  expect(queues.list("o/a", "a")).toEqual([3, 1, 2]);
  // 同じ位置なら変えない。範囲の外は端に寄せる
  expect(queues.place("o/a", 3, "a", 1)).toEqual({ from: "a", changed: false });
  queues.place("o/a", 3, "a", 99);
  expect(queues.list("o/a", "a")).toEqual([1, 2, 3]);
  // 対応中は並べ替えでは残し、渡すと外れる
  queues.setWorking("o/a", 2, 5);
  queues.place("o/a", 2, "a", 1);
  expect(queues.owner("o/a", 2)).toEqual({ number: 2, persona: "a", position: 1, working_at: 5, kind: "issue" });
  expect(queues.place("o/a", 2, "a--m", null)).toEqual({ from: "a", changed: true });
  expect(queues.owner("o/a", 2)).toEqual({ number: 2, persona: "a--m", position: 1, working_at: null, kind: "issue" });
  expect(queues.list("o/a", "a")).toEqual([1, 3]);
  expect(queues.of("o/a").map((row) => [row.persona, row.number, row.position])).toEqual([["a", 1, 1], ["a", 3, 2], ["a--m", 2, 1]]);
});

test("外す・まとめて外す・人格の並びを移す", () => {
  const queues = new Queues(memory());
  for (const n of [1, 2, 3]) queues.place("o/a", n, "a--m", null);
  queues.place("o/a", 4, "a", null);
  queues.setWorking("o/a", 2, 7);
  expect(queues.remove("o/a", 1)).toMatchObject({ number: 1, persona: "a--m" });
  expect(queues.remove("o/a", 1)).toBeNull();
  expect(queues.list("o/a", "a--m")).toEqual([2, 3]);
  expect(queues.movePersona("o/a", "a--m", "a")).toEqual([2, 3]);
  expect(queues.of("o/a").map((row) => [row.number, row.position, row.working_at])).toEqual([[4, 1, null], [2, 2, null], [3, 3, null]]);
  expect(queues.clear("o/a", [2, 9]).map((row) => row.number)).toEqual([2]);
  expect(queues.clearPersona("a")).toBe(2);
  expect(queues.any()).toBe(false);
});

test("呼び出し側のトランザクションが巻き戻っても、読む値は表とずれない", () => {
  const db = memory();
  const queues = new Queues(db);
  queues.place("o/a", 1, "a", null);
  expect(() =>
    db.transaction(() => {
      queues.remove("o/a", 1);
      queues.place("o/a", 2, "a", null);
      throw new Error("巻き戻す");
    })(),
  ).toThrow("巻き戻す");
  expect(queues.any()).toBe(true);
  expect(queues.list("o/a", "a")).toEqual([1]);
});

test("閉じた issue の受け持ちに閉じた理由を残す。理由が分からなければ null", () => {
  const db = memory();
  const queues = new Queues(db);
  const row = (number: number) => ({ number, persona: "a", position: 1, working_at: null, kind: "issue" as const });
  queues.recordClosed("o/a", [row(1)], new Map([[1, "t"]]), new Map(), 1);
  queues.recordClosed("o/a", [row(2), row(3)], new Map(), new Map(), 2, new Map([[2, "not_planned"]]));
  expect(queues.closed().map((closed) => [closed.number, closed.reason])).toEqual([[3, null], [2, "not_planned"], [1, null]]);
  // 開き直しても残る
  expect(new Queues(db).closed()).toHaveLength(3);
  // PR の行（#723）は種類と閉じ方を残し、閉じた理由は持たない
  queues.recordClosed("o/a", [{ ...row(5), kind: "pull" }], new Map(), new Map(), 3, new Map([[5, "completed"]]), new Map([[5, "merged"]]));
  expect(queues.closed().map((closed) => [closed.number, closed.kind, closed.reason, closed.pull_state])).toEqual([
    [5, "pull", null, "merged"],
    [3, "issue", null, null],
    [2, "issue", "not_planned", null],
    [1, "issue", null, null],
  ]);
});

test("閉じた issue の受け持ちは、直近の 100 件を超えても消さずに、番号で引ける", () => {
  const db = memory();
  const queues = new Queues(db);
  for (let number = 1; number <= 150; number++) queues.recordClosed("o/a", [{ number, persona: `p${number}`, position: 1, working_at: null, kind: "issue" }], new Map(), new Map(), number);
  expect(queues.closed()).toHaveLength(100);
  expect(queues.closed()[0]!.number).toBe(150);
  expect([...queues.closedOwners("O/A", [1, 150, 999])]).toEqual([[1, "p1"], [150, "p150"]]);
  expect(queues.closedOwners("o/b", [1]).size).toBe(0);
});

test("PR の番号も並びに入れ、種類を持つ。渡しても並べ替えても種類はそのまま。省けば issue", () => {
  const db = memory();
  const queues = new Queues(db);
  queues.place("o/a", 1, "a", 1);
  expect(queues.owner("o/a", 1)?.kind).toBe("issue");
  queues.place("o/a", 5, "a", 1, "pull");
  expect(queues.owner("o/a", 5)).toEqual({ number: 5, persona: "a", position: 1, working_at: null, kind: "pull" });
  queues.place("o/a", 5, "a--m", null);
  queues.place("o/a", 5, "a--m", 1);
  expect(queues.owner("o/a", 5)?.kind).toBe("pull");
  expect(queues.clear("o/a", [5])).toEqual([{ number: 5, persona: "a--m", position: 1, working_at: null, kind: "pull" }]);
  expect(new Queues(db).of("o/a")).toHaveLength(1);
});
