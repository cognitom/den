// 受け持ちの記録（Ownership）だけを、Manager を作らずに動かすテスト。人格と利用者からの操作（QueueDesk）は manager-queues.test.ts で確かめる。
import { expect, test } from "bun:test";
import { AllGreens } from "../src/state/all-green.ts";
import { Core } from "../src/state/core.ts";
import { IssueCreators, PullCreators } from "../src/state/creators.ts";
import { Events } from "../src/state/events.ts";
import { FindingNotices } from "../src/state/finding-notices.ts";
import { MergeGrants } from "../src/state/merge-grants.ts";
import { MergeRights } from "../src/state/merge-rights.ts";
import { NoticeQueue } from "../src/state/notice-queue.ts";
import { Ownership } from "../src/state/ownership.ts";
import { Questions } from "../src/state/questions.ts";
import { Queues } from "../src/state/queues.ts";
import type { Repo } from "../src/config/repos.ts";
import { type PersonaRecord, Store } from "../src/state/store.ts";
import { Work, type WorkPull } from "../src/state/work.ts";

const repo = { name: "a", fullName: "o/a", displayName: "表示A" } as Repo;
const main = { id: "a", repo: "a", role: null } as PersonaRecord;
const worker = { id: "a--1", repo: "a", role: "担当" } as PersonaRecord;

function create() {
  const events = new Events(":memory:");
  const db = events.database;
  const store = new Store("/dev/null");
  for (const record of [main, worker]) store.put(record);
  const core = new Core({ store, events, now: () => 1000, repos: async () => [repo], supportDir: null, dirExists: async () => true });
  // 答えるのは den を動かしているアカウントだけ
  const work = new Work(async (args) => {
    if (args.join(" ") !== "api user") throw new Error("GitHub には問い合わせない");
    return { code: 0, stdout: JSON.stringify({ login: "den-bot", id: 1 }), stderr: "" };
  });
  const noticeQueue = new NoticeQueue({ core, questions: new Questions(db), findingNotices: new FindingNotices(db) });
  const merges = new MergeRights({ core, work, grants: new MergeGrants(db), startedAt: 100, noticeQueue });
  const working = new Queues(db);
  const greens = new AllGreens(db);
  const creators = new IssueCreators(db);
  const pullCreators = new PullCreators(db);
  const ownership = new Ownership({ core, work, working, greens, creators, pullCreators, merges });
  /** リポジトリの記録の文。古い順。 */
  const texts = () =>
    (db.query("SELECT text FROM events WHERE persona IS NULL ORDER BY seq").all() as Array<{ text: string }>).map((row) => row.text);
  return { events, store, core, work, merges, greens, creators, pullCreators, ownership, texts };
}

test("記録だけで、並びに入れる・渡す・外す", () => {
  const { events, store, core, work, merges, pullCreators, ownership, texts } = create();
  const nameOf = (record: PersonaRecord) => ownership.nameOf(record.id, repo);

  // 入れると、位置を返し、リビジョンが上がり、記録が残る。同じ位置に入れ直しても何もしない
  const rev = work.rev("o/a");
  expect(ownership.enqueue(main, repo, 1, null)).toBe(1);
  expect(ownership.enqueue(main, repo, 5, null, "pull")).toBe(2);
  expect(work.rev("o/a")).toBe(rev + 2);
  expect(ownership.enqueue(main, repo, 5, null, "pull")).toBe(2);
  expect(work.rev("o/a")).toBe(rev + 2);
  expect(texts()).toEqual([`#1 を ${nameOf(main)} のキューに入れた`, `PR #5 を ${nameOf(main)} のキューに入れた`]);
  const read = ownership.queuesOf(repo, core.personaNames([repo]));
  expect(read.queues).toEqual({ a: [1, 5] });
  expect(read.pulls).toEqual([5]);
  expect(read.owners.get(1)).toEqual({ owner: { id: "a", name: nameOf(main) }, position: 1, working: [] });

  // 渡すと、番号のマージ権も移る
  merges.set(main, { mode: "issues", issues: [1] });
  expect(ownership.enqueue(worker, repo, 1, null)).toBe(1);
  expect(ownership.liveOwner(repo, 1)?.persona).toBe("a--1");
  expect(merges.of("a").mode).toBe("none");
  expect(merges.of("a--1").issues).toEqual([1]);
  expect(texts().at(-1)).toBe(`#1 を ${nameOf(main)} から ${nameOf(worker)} に移した`);

  // 外すと受け持ちがなくなる。作ったばかりの PR は、決め終えたものになる
  pullCreators.hold("a", { repo: "o/a", number: 5 }, 0);
  expect(ownership.takeOff(repo, 5)).toBe(true);
  expect(ownership.takeOff(repo, 5)).toBe(false);
  expect(ownership.liveOwner(repo, 5)).toBeNull();
  expect(pullCreators.due(1_000_000)).toEqual([]);
  expect(pullCreators.has({ repo: "o/a", number: 5 })).toBe(true);

  // 一覧にいない人格の受け持ちは、受け持ちなしとみなす
  store.delete(worker.id);
  expect(ownership.liveOwner(repo, 1)).toBeNull();
  events.close();
});

test("記録だけで、番号の分からない作成を結び付け、古いオールグリーンを外す", async () => {
  const { events, work, greens, creators, ownership, texts } = create();
  await work.lookupViewer();
  const issue = { number: 7, title: "直す", state: "open", author: "den-bot", created_at: 1000 };
  expect(ownership.linkCreations("o/a", [issue])).toBe(false);
  creators.record("a--1", [{ at: 1000, kind: "github", text: "issue を作成", tags: [], url: null, rule: "issue-create", title: "直す" }], () => "o/a");
  const rev = work.rev("o/a");
  expect(ownership.linkCreations("o/a", [issue])).toBe(true);
  expect(work.rev("o/a")).toBe(rev + 1);
  expect(creators.of("o/a").get(7)?.persona).toBe("a--1");

  // head が変わった PR だけを外す。取得できなかった PR と、問い合わせの後に立てたものは外さない
  greens.set("o/a", 1, "old", 10);
  greens.set("o/a", 2, "same", 10);
  greens.set("o/a", 3, "old", 10);
  greens.set("o/a", 4, "old", 30);
  const pull = (number: number, head: string) => ({ number, state: "open", head, url: `u${number}` }) as WorkPull;
  expect(ownership.dropStaleGreens(repo, null, 20)).toBe(false);
  expect(ownership.dropStaleGreens(repo, [pull(1, "new"), pull(2, "same"), pull(4, "new")], 20)).toBe(true);
  expect([...ownership.greenMarks("o/a").keys()].sort()).toEqual([2, 3, 4]);
  expect(texts()).toEqual(["PR #1 の head が変わったので、オールグリーンを外した"]);

  // 閉じた・マージされた PR は、head が変わっていても、記録を残さずに外す
  expect(ownership.dropStaleGreens(repo, [{ ...pull(2, "same"), state: "merged" }, { ...pull(3, "new"), state: "closed" }], 20)).toBe(true);
  expect([...ownership.greenMarks("o/a").keys()]).toEqual([4]);
  expect(texts()).toHaveLength(1);
  events.close();
});
