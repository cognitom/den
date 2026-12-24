// お知らせの送信待ち（NoticeQueue）だけを、Manager を作らずに動かすテスト。届ける側（NoticeDesk）は manager-*.test.ts で確かめる。
import { expect, test } from "bun:test";
import { Core } from "../src/state/core.ts";
import { Events } from "../src/state/events.ts";
import { FindingNotices } from "../src/state/finding-notices.ts";
import { NoticeQueue } from "../src/state/notice-queue.ts";
import { Questions } from "../src/state/questions.ts";
import { Store } from "../src/state/store.ts";

test("NoticeQueue だけで、依頼を積む・重ねない・捨てる・取り出して戻す・起動し直した後に積み直す", () => {
  const events = new Events(":memory:");
  const core = new Core({ store: new Store("/dev/null"), events, now: () => 1, repos: async () => [], supportDir: null, dirExists: async () => true });
  const questions = new Questions(events.database);
  const findingNotices = new FindingNotices(events.database);
  const create = () => new NoticeQueue({ core, questions, findingNotices });
  const queue = create();
  /** 今ある依頼の種類・宛先・鍵。取り出して、そのまま戻す。 */
  const rows = (from: NoticeQueue) => {
    const taken = from.take();
    from.delivered();
    from.putBack(taken, () => true);
    return taken.map((row) => [row.kind, row.persona, row.key]);
  };
  expect(queue.empty).toBe(true);

  // 積むと、リビジョンが増える。まだ届けていない同じ依頼は重ねず、停止のお知らせは最後に積み直す
  const url = "https://github.com/o/a/issues/1";
  const before = queue.rev;
  queue.notifyQueue("stop", "a", url, "止める");
  expect(queue.rev).toBeGreaterThan(before);
  queue.notifyQueue("advance", "a", url, "進める");
  queue.notifyQueue("advance", "a", url, "進める");
  queue.notifyQueue("stop", "a", url, "止める");
  queue.askAutoNap("a");
  queue.askAutoNap("a");
  queue.ask("split", "a", "a--1", "日記");
  expect(rows(queue)).toEqual([
    ["advance", "a", url],
    ["stop", "a", url],
    ["nap", "a", null],
    ["split", "a", "a--1"],
  ]);

  // 捨てるのは、種類と宛先（日記の依頼は鍵）の合うものだけ
  queue.drop("nap", "b");
  queue.dropSplitAsk("a--2");
  expect(rows(queue)).toHaveLength(4);
  queue.drop("nap", "a");
  queue.dropSplitAsk("a--1");
  queue.drop("stop");
  expect(rows(queue)).toEqual([["advance", "a", url]]);

  // 取り出して届けている途中の依頼も、あるものとして見える。戻すときに、生きていない依頼は捨てる
  const taken = queue.take();
  expect(queue.empty).toBe(true);
  expect(queue.pending((row) => row.kind === "advance")).toBe(true);
  queue.ask("meeting", "a", "1", "会議");
  queue.delivered();
  queue.putBack(taken, (row) => row.kind !== "meeting");
  expect(rows(queue)).toEqual([["advance", "a", url]]);

  // まだ届けていない答えと、指摘を替えたお知らせは den.db に残るので、作り直した `NoticeQueue` に積み直す。おいとましたら、答えは捨て、指摘のお知らせはメインに付け替える
  questions.ask("a--1", "どれ？", ["x"], null, 1);
  questions.answer(1, null, 1, null, false, 2);
  findingNotices.add({ key: "o/a#1-a", persona: "a--1", text: "採用" }, 2);
  const restarted = create();
  expect(rows(restarted)).toEqual([
    ["answer", "a--1", "#q1"],
    ["finding", "a--1", "o/a#1-a"],
  ]);
  restarted.retire("a--1", "a");
  expect(rows(restarted)).toEqual([["finding", "a", "o/a#1-a"]]);
  expect(findingNotices.all()).toEqual([{ key: "o/a#1-a", persona: "a", text: "採用" }]);
  events.close();
});
