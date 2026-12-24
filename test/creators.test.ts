import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { createdPull, IssueCreators, PullCreators } from "../src/state/creators.ts";

const created = (title: string, url: string | null = null) => ({ at: 1_000, kind: "github" as const, text: "issue を作成", tags: ["github"], url, rule: "issue-create", title });

test("外のトランザクションが巻き戻ったら、書いた作成は数にも残らない", () => {
  const db = new Database(":memory:", { strict: true });
  const creators = new IssueCreators(db);
  expect(() =>
    db.transaction(() => {
      creators.record("a", [created("x"), created("y", "https://github.com/o/a/issues/1")], () => "o/a");
      throw new Error("書けない");
    })(),
  ).toThrow("書けない");
  expect(creators.hasPending("o/a")).toBe(false);
  expect(creators.of("o/a").size).toBe(0);
  // 通ったトランザクションの分は数える
  db.transaction(() => creators.record("a", [created("x"), created("y", "https://github.com/o/a/issues/1")], () => "o/a"))();
  expect(creators.hasPending("o/a")).toBe(true);
  expect([...creators.of("o/a").keys()]).toEqual([1]);
  // 起動し直しても残る
  const again = new IssueCreators(db);
  expect(again.hasPending("O/A")).toBe(true);
  expect([...again.of("o/a").keys()]).toEqual([1]);
});

test("作った PR は、初めて書いたときだけ true（#786）", () => {
  const db = new Database(":memory:", { strict: true });
  const pulls = new PullCreators(db);
  const pull = (number: number) => ({ repo: "o/a", number });
  expect(pulls.has(pull(7))).toBe(false);
  expect(pulls.add("a", pull(7), 10)).toBe(true);
  expect(pulls.add("b", pull(7), 10)).toBe(false);
  // 起動し直しても残る
  const again = new PullCreators(db);
  expect(again.has(pull(7))).toBe(true);
  expect(again.add("a", pull(9), 10)).toBe(true);
  // PR の URL だけを読む
  expect(createdPull("https://github.com/O/A/pull/6")).toEqual({ repo: "o/a", number: 6 });
  expect(createdPull("https://github.com/o/a/issues/8")).toBeNull();
});
