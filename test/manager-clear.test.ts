// manager のテスト: チャットの `/clear` で `sessionId` だけが替わった人格の引き継ぎ（#1465）。下ごしらえは manager-harness.ts。
import { expect, test } from "bun:test";
import type { Manager } from "../src/manager.ts";
import { callTool } from "../src/mcp/tools.ts";
import { append, bash, bashResult, closing, code, deliverNap, fakeGh, fakeProcesses, githubOf, h, iso, issueNode, manager, napNotices, online, quietly, repo, reviewed, stateOf, useManagerHarness } from "./manager-harness.ts";

useManagerHarness();

const OLD = "000000a0-session";
const NEW = "cleared0-session";
const DENIED = { decision: "deny", reason: "マージ権がありません。コンソールの持ち主にコンソールでマージ権を付けてもらってください" } as const;

const recordOf = (den: Manager) => stateOf(den).core.store.get("a")!;
/** 利用者の入力の行。時刻は今。 */
const typed = (text: string) => ({ type: "user", timestamp: iso(h.clock), message: { role: "user", content: text } });
/** 利用者が打った /den:oyasumi の行。 */
const oyasumiTyped = () => typed("<command-message>den:oyasumi</command-message>\n<command-name>/den:oyasumi</command-name>");
/** 人格 a のチャットで `/clear` を打つ。`id` と `pid` は同じまま、`sessionId` だけが替わる。 */
async function clear(next = NEW) {
  h.jobs.find((job) => job.id === "000000a0")!.sessionId = next;
  await append("a", next, typed("続けて"));
}
/** スキル den:oyasumi と同じく、セッションを名乗って日記を保存し、ひと眠りを頼む。 */
async function nap(den: Manager, session: string) {
  const saved = (await callTool(den, "mcp", "save_diary", { id: "a", session, text: "## 進行中の作業\n続き" })) as { usable: boolean };
  expect(saved.usable).toBe(true);
  return den.napDesk.oyasumi(await den.transcriptDesk.personaOfSession(session), undefined, session);
}

test("/clear の後の見回りで新しいセッションを引き継ぎ、前のセッションの読み残しも新しいセッションも記録にし、前のセッションを一覧に残す", async () => {
  const den = await manager([repo("a")]);
  await online(den, "a");
  await append("a", OLD, typed("はじめ"));
  await den.tick();
  // 見回りの後、/clear の前に使ったコマンド
  await append("a", OLD, bash("t1", "gh issue close 1"), bashResult("t1", ""));
  await clear();
  await append("a", NEW, bash("t2", "gh issue close 2"), bashResult("t2", ""));
  await den.tick();
  const after = await den.eventDesk.get("a");
  expect(after).toMatchObject({ session_id: NEW, state: "online" });
  expect((await githubOf(den, "a")).map((event) => event.url).sort()).toEqual(["https://github.com/o/a/issues/1", "https://github.com/o/a/issues/2"]);
  expect(after.events.filter((event) => event.text.startsWith("/clear で")).map((event) => event.text)).toEqual(["/clear で新しいセッションに替わった（前のセッション 000000a0）"]);
  expect(h.events!.sessions("a", 10).map((session) => session.session_id)).toEqual([OLD]);
  // 止めも起こしもしない。もう一度見回っても重ねない
  expect(h.calls.filter((args) => args[0] === "stop" || args.includes("--resume"))).toEqual([]);
  await den.tick();
  expect(h.events!.sessions("a", 10).length).toBe(1);
  expect((await githubOf(den, "a")).length).toBe(2);
  // 起動し直しても、新しいセッションの続きから読む
  const again = await manager([repo("a")]);
  await again.tick();
  expect((await again.eventDesk.get("a")).session_id).toBe(NEW);
  expect((await githubOf(again, "a")).length).toBe(2);
});

test("/clear の後も、キュー、対応中、マージ権、質問はそのまま残る", async () => {
  fakeGh({ "o/a": [closing(85, [])] }, { "o/a": [issueNode(1)] });
  const den = await manager([repo("a")]);
  await online(den, "a");
  await den.githubDesk.pollWork();
  await den.issueDesk.acceptIssue("a", 1);
  await den.queueDesk.setActive("a", 1, true);
  await den.mergeDesk.setMerge("a", "all", undefined);
  await den.questionDesk.askQuestion("a", "A と B のどちらで進めますか", ["A", "B"], undefined, undefined);
  reviewed(85);
  const work = async () => (await den.issueDesk.work("a")).issues.map((issue) => [issue.number, issue.working.map((row) => row.id)]);
  const before = await work();
  expect(before).toEqual([[1, ["a"]]]);
  await clear();
  await den.tick();
  expect(await work()).toEqual(before);
  expect((await den.eventDesk.get("a")).merge.mode).toBe("all");
  expect((await den.questionDesk.listMyQuestions("a")).questions.length).toBe(1);
  expect(await den.mergeDesk.mergeCheck(NEW, "gh pr merge 85", "/p/a")).toEqual({ decision: "allow" });
});

test("引き継いだ後は、新しいセッションからひと眠りでき、マージ権のないマージが止まる", async () => {
  const den = await manager([repo("a")]);
  await online(den, "a");
  await clear();
  await den.tick();
  expect(await den.mergeDesk.mergeCheck(NEW, "gh pr merge 85", "/p/a")).toEqual(DENIED);
  await append("a", NEW, oyasumiTyped());
  await nap(den, NEW);
  expect((await den.eventDesk.get("a")).session_id).toBe("000000a1-session");
  expect(h.events!.sessionIds("a").sort()).toEqual([OLD, NEW].sort());
});

test("引き継ぐ前のマージの判定は、その場で一覧を引き直して止め、引き継ぐ", async () => {
  const den = await manager([repo("a")]);
  await online(den, "a");
  await clear();
  expect(await den.mergeDesk.mergeCheck(NEW, "gh pr merge 85", "/p/a")).toEqual(DENIED);
  // gh pr merge のないコマンドと、人格でないセッションは止めない
  expect(await den.mergeDesk.mergeCheck("other-session", "gh pr merge 85", "/p/a")).toEqual({ decision: "none" });
  const calls = h.agentsCalls;
  expect(await den.mergeDesk.mergeCheck("other-session", "gh pr view 85 && echo merge", "/p/a")).toEqual({ decision: "none" });
  expect(h.agentsCalls).toBe(calls);
  await den.transcriptDesk.personaOfSession(NEW);
  expect(recordOf(den).sessionId).toBe(NEW);
});

test("引き継ぐ前のマージの判定で一覧を引けなければ、素通りさせずに失敗する", async () => {
  const den = await manager([repo("a")]);
  await online(den, "a");
  await clear();
  h.agentsFailure = "落ちた";
  await quietly(async () => {
    expect(await code(den.mergeDesk.mergeCheck(NEW, "gh pr merge 85", "/p/a"))).toBe("claude_failed");
  });
});

test("引き継ぐ前でも、新しいセッションから日記を保存してひと眠りできる", async () => {
  const den = await manager([repo("a")]);
  await online(den, "a");
  await clear();
  await append("a", NEW, oyasumiTyped());
  await nap(den, NEW);
  expect((await den.eventDesk.get("a")).session_id).toBe("000000a1-session");
  expect(await den.transcriptDesk.personaOfSession("other-session").then(() => null, (error) => error.code)).toBe("not_found");
});

test("引き継ぐ前でも、セッションを名乗らない den のコマンドから日記を保存してひと眠りできる", async () => {
  const den = await manager([repo("a")]);
  await online(den, "a");
  await clear();
  await append("a", NEW, oyasumiTyped());
  expect((await den.napDesk.diary("a", "## 進行中の作業\n続き")).usable).toBe(true);
  await den.napDesk.oyasumi("a");
  expect((await den.eventDesk.get("a")).session_id).toBe("000000a1-session");
});

test("前のセッションに向けたひと眠りの依頼と日記は、引き継いだ後のひと眠りに使わない", async () => {
  h.liaisonOn = true;
  const den = await manager([repo("a")]);
  await online(den, "a");
  await append("a", OLD, oyasumiTyped());
  expect((await den.napDesk.diary("a", "## 古い日記")).usable).toBe(true);
  deliverNap(den, "a");
  await den.napDesk.askNap("a");
  await clear();
  await den.tick();
  expect(await napNotices(den)).toEqual([]);
  const record = recordOf(den);
  expect([record.napDelivered, record.napDeliveredAt, record.diary]).toEqual([undefined, undefined, undefined]);
  expect(await code(den.napDesk.oyasumi("a", undefined, NEW))).toBe("forbidden");
  expect((await den.eventDesk.get("a")).session_id).toBe(NEW);
});

test("引き継ぐ前にコンソールから頼んだひと眠りは、新しいセッションに届き、ひと眠りできる", async () => {
  for (const ask of [(den: Manager) => den.napDesk.askNap("a"), (den: Manager) => den.napDesk.askNapAll()]) {
    h.liaisonOn = true;
    const den = await manager([repo("a")]);
    await online(den, "a");
    const old = recordOf(den);
    const [job, next] = [old.jobId, `${old.jobId}-cleared`];
    h.jobs.find((row) => row.id === job)!.sessionId = next;
    await append("a", next, typed("続けて"));
    await ask(den);
    await den.tick();
    expect(await napNotices(den)).toEqual(["a"]);
    // 利用者は /den:oyasumi を打っていない。届いた依頼だけで受け付ける
    await nap(den, next);
    expect(recordOf(den).jobId).not.toBe(job);
  }
});

test("引き継ぐ前の一覧は、ロックを待たずに新しいセッションの id を返し、裏で引き継ぐ", async () => {
  const den = await manager([repo("a")]);
  await online(den, "a");
  await clear();
  // 起動や停止でロックが長く取られている
  let release = () => {};
  const held = stateOf(den).core.locked(() => new Promise<void>((resolve) => (release = resolve)));
  expect((await den.personaDesk.list()).map((row) => row.session_id)).toEqual([NEW]);
  expect((await den.personaDesk.list()).map((row) => row.session_id)).toEqual([NEW]);
  expect(recordOf(den).sessionId).toBe(OLD);
  release();
  await held;
  // 裏の引き継ぎは 1 回だけ積む。その後のロックの中の操作の前に終わる
  await den.transcriptDesk.personaOfSession(NEW);
  expect(recordOf(den).sessionId).toBe(NEW);
  expect(h.events!.sessionIds("a")).toEqual([OLD]);
  // 一覧で自分の人格を引いてから、日記を保存してひと眠りする
  await append("a", NEW, oyasumiTyped());
  await nap(den, NEW);
});

test("引き継いだ後にオフにしても、セッションは替わったとみなさず、日記を残し、オンにすると同じジョブで起きる", async () => {
  const den = await manager([repo("a")]);
  await online(den, "a");
  await clear();
  await den.tick();
  await append("a", NEW, oyasumiTyped());
  expect((await den.napDesk.diary("a", "## 進行中の作業\n続き")).usable).toBe(true);
  const { diary } = recordOf(den);
  await den.powerDesk.turnOff("a");
  // 止めると、claude agents の sessionId は起動したときのものに戻る
  expect(h.jobs.map((job) => [job.sessionId, job.pid])).toEqual([[OLD, null]]);
  await den.tick();
  expect((await den.personaDesk.list()).map((row) => row.session_id)).toEqual([NEW]);
  await den.powerDesk.turnOn("a");
  expect(h.calls.findLast((args) => args.includes("--resume"))).toEqual(["--bg", "--resume", OLD]);
  await den.tick();
  expect(h.jobs.map((job) => [job.id, job.sessionId])).toEqual([["000000a0", NEW]]);
  expect(recordOf(den)).toMatchObject({ sessionId: NEW, jobId: "000000a0", diary });
  expect(h.events!.sessions("a", 10).map((session) => session.session_id)).toEqual([OLD]);
  expect((await den.eventDesk.get("a")).events.filter((event) => event.text.startsWith("/clear で")).length).toBe(1);
  // 残った日記でひと眠りできる
  await den.napDesk.oyasumi("a");
  expect(recordOf(den).sessionId).toBe("000000a1-session");
});

test("引き継ぐ前に止まった人格は、再開した後の見回りで引き継ぐ", async () => {
  const den = await manager([repo("a")]);
  await online(den, "a");
  await clear();
  await den.powerDesk.turnOff("a");
  await den.tick();
  expect(recordOf(den).sessionId).toBe(OLD);
  await den.powerDesk.turnOn("a");
  await den.tick();
  expect(h.jobs.map((job) => job.id)).toEqual(["000000a0"]);
  expect(recordOf(den).sessionId).toBe(NEW);
  expect(h.events!.sessionIds("a")).toEqual([OLD]);
});

test("引き継ぐ前に緊急停止しても、新しいセッションが残したコマンドを探して止める", async () => {
  const ids: string[][] = [];
  h.processes = fakeProcesses({
    stop: async (_held, _others, by) => {
      ids.push([...(by?.ids ?? [])]);
      return [];
    },
  });
  const den = await manager([repo("a")]);
  await online(den, "a");
  await clear();
  await den.emergencyDesk.emergencyStop("a");
  expect(ids[0]).toContain(NEW);
  await den.tick();
  expect((await den.eventDesk.get("a")).session_id).toBe(NEW);
});

test("前にいたセッションに戻っても、もう記録にしたやりとりを重ねない", async () => {
  const den = await manager([repo("a")]);
  await online(den, "a");
  await append("a", OLD, bash("t1", "gh issue close 1"), bashResult("t1", ""));
  await den.tick();
  await clear();
  await den.tick();
  h.jobs[0]!.sessionId = OLD;
  await den.tick();
  expect((await den.eventDesk.get("a")).session_id).toBe(OLD);
  expect((await githubOf(den, "a")).length).toBe(1);
});
