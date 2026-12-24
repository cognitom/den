// マージ権の記録（MergeRights）だけを、Manager を作らずに動かすテスト。付け外しの条件とマージの判定（MergeDesk）は manager-*.test.ts で確かめる。
import { expect, test } from "bun:test";
import { Core } from "../src/state/core.ts";
import { Events } from "../src/state/events.ts";
import { FindingNotices } from "../src/state/finding-notices.ts";
import { MergeGrants } from "../src/state/merge-grants.ts";
import { MergeRights } from "../src/state/merge-rights.ts";
import { NoticeQueue } from "../src/state/notice-queue.ts";
import { Questions } from "../src/state/questions.ts";
import type { Repo } from "../src/config/repos.ts";
import { type PersonaRecord, Store } from "../src/state/store.ts";
import { Work } from "../src/state/work.ts";

test("記録だけで、マージ権を付ける・外す・移す・戻す・起動し直した後に戻す", () => {
  let clock = 100;
  const events = new Events(":memory:");
  const main = { id: "a", repo: "a", role: null } as PersonaRecord;
  const worker = { id: "a--1", repo: "a", role: "担当" } as PersonaRecord;
  const other = { id: "b", repo: "b", role: null } as PersonaRecord;
  const store = new Store("/dev/null");
  for (const record of [main, worker, other]) store.put(record);
  const core = new Core({ store, events, now: () => clock, repos: async () => [], supportDir: null, dirExists: async () => true });
  const noticeQueue = new NoticeQueue({ core, questions: new Questions(events.database), findingNotices: new FindingNotices(events.database) });
  const work = new Work(async () => {
    throw new Error("GitHub には問い合わせない");
  });
  const create = (startedAt: number) => new MergeRights({ core, work, grants: new MergeGrants(events.database), startedAt, noticeQueue });
  const rights = create(clock);
  /** 人格の、マージ権の記録の文。古い順。 */
  const texts = (record: PersonaRecord) =>
    events
      .list(record.id)
      .filter((event) => event.kind === "merge")
      .sort((a, b) => a.seq - b.seq)
      .map((event) => event.text);

  // 一度も変えていない人格は、起動した時刻のリビジョンの「なし」
  expect(rights.of("a")).toEqual({ mode: "none", issues: [], rev: 100 });
  expect(rights.hasIssues()).toBe(false);

  // 付けると、リビジョンが進み、記録が残る。同じ値なら何もしない
  clock = 200;
  rights.set(main, { mode: "issues", issues: [1, 2, 3] });
  expect(rights.of("a")).toEqual({ mode: "issues", issues: [1, 2, 3], rev: 200 });
  rights.set(main, { mode: "issues", issues: [1, 2, 3] });
  expect(rights.of("a").rev).toBe(200);
  expect(rights.hasIssues()).toBe(true);
  expect(texts(main)).toEqual(["マージ権を ON #1", "マージ権を ON #2", "マージ権を ON #3"]);

  // 外すのは指定にある番号だけ。リポジトリで外すときは、ほかのリポジトリの人格に触らない
  rights.set(other, { mode: "issues", issues: [1] });
  expect(rights.drop(main, [9], "閉じた")).toBe(false);
  expect(rights.dropRepo({ name: "a", fullName: "o/a" } as Repo, [1], "要検討にした")).toBe(true);
  expect(rights.of("a").issues).toEqual([2, 3]);
  expect(rights.of("b").issues).toEqual([1]);

  // 移しても、付けた時刻は変わらない。持っていない番号は移さない
  clock = 300;
  expect(rights.move(main, worker, 2, "担当に移した")).toBe(true);
  expect(rights.move(main, worker, 2, "担当に移した")).toBe(false);
  expect(rights.of("a").issues).toEqual([3]);
  expect(rights.of("a--1").issues).toEqual([2]);
  expect(rights.grantedAt("a--1")).toEqual({ all: null, issues: new Map([[2, 200]]) });
  expect(texts(main).slice(3)).toEqual(["マージ権を OFF #1（要検討にした）", "マージ権を OFF #2（担当に移した）"]);
  expect(texts(worker)).toEqual(["マージ権を ON #2"]);

  // オフラインで戻すのは「すべて」だけ。緊急停止では「イシュー」も外す
  expect(rights.resetAll(main, "オフにしたため")).toBe(false);
  rights.set(other, { mode: "all", issues: [] });
  expect(rights.resetAll(other, "オフにしたため")).toBe(true);
  expect(rights.of("b").mode).toBe("none");
  rights.reset(main, "緊急停止したため");
  expect(rights.of("a").mode).toBe("none");

  // 「イシュー」は den.db に残るので、作り直した記録に、いる人格の分だけを戻せる
  rights.set(main, { mode: "issues", issues: [5] });
  const restarted = create(400);
  restarted.restore(restarted.saved(), new Set(["a--1"]));
  expect(restarted.of("a--1")).toEqual({ mode: "issues", issues: [2], rev: 400 });
  expect(restarted.grantedAt("a--1")?.issues.get(2)).toBe(200);
  expect(restarted.of("a").mode).toBe("none");
  expect([...restarted.saved().keys()]).toEqual(["a--1"]);
  events.close();
});
