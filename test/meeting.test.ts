import { beforeEach, expect, test } from "bun:test";
import { mkdir, mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Meeting, nextMeetingAt } from "../src/config/meeting.ts";

const DAY = 24 * 60 * 60_000;
let file: string;
let now: number;
let meeting: Meeting;

beforeEach(async () => {
  file = join(await mkdtemp(join(tmpdir(), "den-meeting-")), "meeting.json");
  now = new Date(2026, 10, 1, 9, 0).getTime();
  meeting = new Meeting({ file, now: () => now });
});

test("既定は手動で、まだ開いていない", async () => {
  expect(await meeting.get()).toEqual({ frequency: "manual", last_at: null, next_at: null, running: null, last_result: null, memory_capacity: 80 });
});

test("メモリの容量は既定 80。1 つずつ増やし・減らすと起動し直しても残り、1・-1 のほかは invalid。0 と 999 の間に収める", async () => {
  expect((await meeting.stepCapacity(1)).memory_capacity).toBe(81);
  expect((await meeting.stepCapacity(-1)).memory_capacity).toBe(80);
  await meeting.stepCapacity(-1);
  expect((await new Meeting({ file, now: () => now }).get()).memory_capacity).toBe(79);
  for (const bad of [0, 2, -2, 1.5, "1", null]) await expect(meeting.stepCapacity(bad)).rejects.toMatchObject({ code: "invalid" });
  expect((await meeting.addCapacity(-100)).memory_capacity).toBe(0);
  expect((await meeting.stepCapacity(-1)).memory_capacity).toBe(0);
  expect((await meeting.addCapacity(2000)).memory_capacity).toBe(999);
  // 会議を終えても替えない
  await meeting.begin(now);
  expect((await meeting.finish({ added: 0, restored: 0, removed: 0 })).state.memory_capacity).toBe(999);
});

test("毎週にすると、まだ開いていなければ選んだ日から、開いた後は前に開いた日から 7 日後", async () => {
  expect((await meeting.setFrequency("weekly")).next_at).toBe(now + 7 * DAY);
  const opened = now + 3 * DAY;
  now += 10 * DAY;
  await meeting.record({ last_at: opened, last_result: { finished_at: opened + 1000, added: 1, restored: 0, removed: 2 } });
  const state = await new Meeting({ file, now: () => now }).get();
  expect(state).toEqual({ frequency: "weekly", last_at: opened, next_at: opened + 7 * DAY, running: null, last_result: { finished_at: opened + 1000, added: 1, restored: 0, removed: 2 }, memory_capacity: 80 });
});

test("同じ頻度を選び直しても、選んだ日は動かない。手動なら next_at は null", async () => {
  const chosen = now;
  await meeting.setFrequency("daily");
  now += DAY / 2;
  expect((await meeting.setFrequency("daily")).next_at).toBe(chosen + DAY);
  expect((await meeting.setFrequency("manual")).next_at).toBeNull();
});

test("毎月は暦で 1 か月後。その月にない日なら月末", () => {
  expect(nextMeetingAt("monthly", new Date(2026, 0, 15, 9).getTime())).toBe(new Date(2026, 1, 15, 9).getTime());
  expect(nextMeetingAt("monthly", new Date(2026, 0, 31, 9).getTime())).toBe(new Date(2026, 1, 28, 9).getTime());
  expect(nextMeetingAt("monthly", new Date(2026, 11, 31, 9).getTime())).toBe(new Date(2027, 0, 31, 9).getTime());
});

test("知らない頻度は invalid", async () => {
  await expect(meeting.setFrequency("hourly")).rejects.toMatchObject({ code: "invalid" });
});

test("会議中を書くと running に出る。壊れた meeting.json は既定として読む", async () => {
  expect((await meeting.record({ running: { started_at: now } })).running).toEqual({ started_at: now });
  await Bun.write(file, "{");
  expect((await meeting.get()).frequency).toBe("manual");
});

test("始めると前に開いた日時を返して今を開いた日時にし、終えると結果を書く。参加者とオンにした人格は起動し直しても残り、終えたら外す", async () => {
  await meeting.record({ last_at: now - DAY });
  const { state, since } = await meeting.begin(now);
  expect(since).toBe(now - DAY);
  expect(state).toMatchObject({ last_at: now, running: { started_at: now } });
  await expect(meeting.begin(now + 1)).rejects.toMatchObject({ code: "conflict" });
  await meeting.setParticipants(["a", "b"], ["b"]);
  expect(await new Meeting({ file, now: () => now }).members()).toEqual({ participants: ["a", "b"], turnedOn: ["b"] });
  const ended = await meeting.finish({ added: 2, restored: 1, removed: 0 });
  expect(ended).toEqual({ state: expect.objectContaining({ running: null, last_result: { finished_at: now, added: 2, restored: 1, removed: 0 } }), participants: ["a", "b"], turnedOn: ["b"], small: false });
  expect(await meeting.members()).toEqual({ participants: [], turnedOn: [] });
  await expect(meeting.finish(null)).rejects.toMatchObject({ code: "conflict" });
  // 時間切れで閉じるときは、前の結果のまま
  await meeting.begin(now + 2);
  expect((await meeting.finish(null)).state.last_result).toMatchObject({ added: 2 });
});

test("小さな会議は前に開いた日時と前の結果を替えず、起動し直しても小さな会議として終える", async () => {
  await meeting.setFrequency("weekly");
  await meeting.record({ last_at: now - DAY, last_result: { finished_at: now - DAY, added: 1, restored: 0, removed: 0 } });
  const { state, since } = await meeting.begin(now, true);
  expect(since).toBe(now - DAY);
  expect(state).toMatchObject({ last_at: now - DAY, next_at: now + 6 * DAY, running: { started_at: now } });
  const ended = await new Meeting({ file, now: () => now }).finish({ added: 0, restored: 0, removed: 3 });
  expect(ended.small).toBe(true);
  expect(ended.state).toMatchObject({ running: null, last_at: now - DAY, next_at: now + 6 * DAY, last_result: { added: 1, removed: 0 } });
  // 次の定期の会議は小さな会議でない
  await meeting.begin(now + 1);
  expect((await meeting.finish({ added: 2, restored: 0, removed: 0 })).small).toBe(false);
});

test("ないほかの読めない失敗（ディレクトリなど）は投げる", async () => {
  await mkdir(file);
  await expect(meeting.get()).rejects.toMatchObject({ code: "EISDIR" });
});
