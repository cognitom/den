// manager のテスト: リポジトリの緊急停止と再開（#1337）。下ごしらえは manager-harness.ts。
import { expect, test } from "bun:test";
import { appendFile } from "node:fs/promises";
import { join } from "node:path";
import { transcriptPath } from "../src/transcript/logs.ts";
import type { Manager } from "../src/manager.ts";
import { STALL_TEXT } from "../src/desk/notice-desk.ts";
import type { Proc } from "../src/claude/processes.ts";
import { advanceText } from "../src/desk/queue-desk.ts";
import { active, code, day, fakeGh, fakeProcesses, h, issueNode, manager, mergeEventsOf, online, profileDir, repo, settleSplit, transcriptOfA, useManagerHarness } from "./manager-harness.ts";

useManagerHarness();

const texts = async (den: Manager) => (await den.noticeDesk.notices(0)).notices.map((notice) => notice.text);
const repoEvents = async (den: Manager) => (await den.eventDesk.repoTimeline("a")).events.filter((event) => event.text.startsWith("緊急停止")).map(({ text, tags }) => ({ text, tags }));
const proc = (pid: number, name = "sleep"): Proc => ({ pid, ppid: 1, start: "1", name });

/** a の issue #1・#2 を受け入れ、a をオンにした den。 */
async function ready() {
  fakeGh({}, { "o/a": [issueNode(1), issueNode(2)], "o/b": [] });
  h.liaisonOn = true;
  const den = await manager([repo("a"), repo("b")]);
  await online(den, "a");
  await den.githubDesk.pollWork();
  for (const n of [1, 2]) await den.issueDesk.acceptIssue("a", n);
  return den;
}

test("emergency_stop: 裏のコマンドをセッションを止める前に控えて止め、マージ権を外し、同じセッションでオンに戻す。ほかのリポジトリは止めない", async () => {
  const steps: string[] = [];
  const others: number[][] = [];
  h.processes = fakeProcesses({
    under: async (pid, except) => {
      steps.push(`控える ${h.jobs.find((job) => job.pid === pid)?.id}`);
      others.push([...(except ?? [])]);
      return [proc(9_001), proc(9_002, "docker")];
    },
    killDocker: async (held) => void steps.push(`docker ${held.length} ${h.jobs[0]!.pid === null ? "停止後" : "停止前"}`),
    stop: async (held) => {
      steps.push(`止める ${held.map((row) => row.pid).join(",")} ${h.jobs[0]!.pid === null ? "停止後" : "停止前"}`);
      return [];
    },
  });
  const den = await ready();
  await online(den, "b");
  await den.mergeDesk.setMerge("a", undefined, undefined, { add: 1 });
  await den.noticeDesk.notices(0);
  const before = { ...h.jobs[0]! };
  const other = h.jobs[1]!.pid;
  h.calls = [];
  expect(await den.emergencyDesk.emergencyStop("a")).toEqual({ repo: "a", repo_full: "o/a", stopped: true, personas: [{ id: "a", name: "表示A" }], failed: [] });
  expect(steps).toEqual([`控える ${before.id}`, "docker 2 停止前", "止める 9001,9002 停止後"]);
  expect(others[0]).toContain(other!);
  // 指示を付けずに、同じセッションを再開する
  expect(h.calls.map((args) => args[0] === "stop" ? args : args.slice(args.indexOf("--resume"), args.indexOf("--resume") + 2))).toEqual([["stop", before.id], ["--resume", before.sessionId]]);
  expect(h.jobs[0]).toMatchObject({ id: before.id, sessionId: before.sessionId });
  expect(h.jobs[0]!.pid).not.toBeNull();
  expect(h.jobs[1]!.pid).toBe(other);
  expect((await den.eventDesk.get("a")).merge).toMatchObject({ mode: "none", issues: [] });
  expect((await mergeEventsOf(den, "a"))[0]!.text).toBe("マージ権を OFF #1（緊急停止したため）");
  expect(await repoEvents(den)).toEqual([{ text: "緊急停止した", tags: ["den", "important"] }]);
  // マージ権が外れたお知らせで、人格を動かさない
  await online(den, "a");
  expect(await texts(den)).toEqual([]);
  expect((await den.daemon()).emergency_stops).toEqual(["a"]);
});

test("緊急停止中は対応中にできず、作業の依頼を取っておく。den を起動し直しても続き、再開すると元に戻る", async () => {
  const first = await ready();
  await first.queueDesk.setActive("a", 2, true);
  await first.emergencyDesk.emergencyStop("a");
  const den = await manager([repo("a"), repo("b")]);
  await den.githubDesk.pollWork();
  await online(den, "a");
  expect((await den.daemon()).emergency_stops).toEqual(["a"]);
  expect(await code(den.queueDesk.setActive("a", 1, true))).toBe("conflict");
  await expect(den.queueDesk.setActive("a", 1, true)).rejects.toThrow("緊急停止中");
  // 外すのはできる
  await den.queueDesk.setActive("a", 2, false);
  await den.queueDesk.advanceIssue("a", 1, "a");
  expect(await texts(den)).toEqual([]);
  // ほかのお知らせ（停止）は届く
  await den.queueDesk.stopIssue("a", 2);
  expect((await texts(den)).length).toBe(1);
  expect(await den.emergencyDesk.emergencyResume("o/a")).toEqual({ repo: "a", repo_full: "o/a", stopped: false });
  expect(await texts(den)).toEqual([advanceText(1, "https://github.com/o/a/issues/1")]);
  expect((await den.daemon()).emergency_stops).toEqual([]);
  await den.queueDesk.setActive("a", 1, true);
  // もう一度再開しても、記録を重ねない
  await den.emergencyDesk.emergencyResume("a");
  expect((await repoEvents(den)).map((event) => event.text)).toEqual(["緊急停止から再開した", "緊急停止した"]);
});

test("緊急停止中は手が止まったお知らせを送らず、再開すると届く", async () => {
  h.clock = day(0, 10);
  const den = await ready();
  await den.queueDesk.setActive("a", 1, true);
  await transcriptOfA([]);
  await den.emergencyDesk.emergencyStop("a");
  await online(den, "a");
  const at = new Date(h.clock).toISOString();
  await appendFile(transcriptPath(profileDir(null), "/p/a", "000000a0-session"), `${JSON.stringify({ type: "assistant", timestamp: at, message: { role: "assistant", stop_reason: "end_turn", content: [{ type: "text", text: "はい" }] } })}\n`);
  h.clock = day(0, 11);
  await den.tick();
  expect(await texts(den)).toEqual([]);
  await den.emergencyDesk.emergencyResume("a");
  await den.tick();
  expect(await texts(den)).toEqual([STALL_TEXT]);
});

test("emergency_stop: 止めきれないコマンドが残っても、オンに戻して停止中にし、失敗を返して記録に残す。停止中にもう一度呼べる", async () => {
  let left = [proc(9_001, "server")];
  h.processes = fakeProcesses({ under: async () => [proc(9_001, "server")], stop: async () => left });
  const den = await ready();
  const message = "裏のコマンドが止まりません: server（9001）";
  expect((await den.emergencyDesk.emergencyStop("a")).failed).toEqual([{ id: "a", name: "表示A", message }]);
  expect(h.jobs[0]!.pid).not.toBeNull();
  expect((await den.eventDesk.get("a")).events.find((event) => event.text === `緊急停止に失敗した: ${message}`)?.tags).toContain("alert");
  expect((await den.daemon()).emergency_stops).toEqual(["a"]);
  left = [];
  expect((await den.emergencyDesk.emergencyStop("a")).failed).toEqual([]);
});

/** 裏のコマンドを止めるときに渡したもの（呼んだ順）。 */
function recordStops() {
  const stops: Array<{ held: number[]; except: number[]; ids: string[]; keep: number[] }> = [];
  h.processes = fakeProcesses({
    under: async () => [proc(9_001)],
    stop: async (held, except, sessions) => {
      stops.push({ held: held.map((row) => row.pid), except: [...(except ?? [])], ids: [...(sessions?.ids ?? [])], keep: [...(sessions?.keep ?? [])] });
      return [];
    },
  });
  return stops;
}

test("emergency_stop: セッションを止められなくても、裏のコマンドは止める。その人格のセッションの下は除かず、セッション自身とほかの人格は除く", async () => {
  const stops = recordStops();
  const den = await ready();
  await online(den, "b");
  const [own, other] = h.jobs.map((job) => job.pid!);
  h.stopFailure = "止められません";
  const result = await den.emergencyDesk.emergencyStop("a");
  h.stopFailure = null;
  expect(result.failed[0]!.message).toContain("止められません");
  expect(stops).toEqual([{ held: [9_001], except: [other!], ids: [h.jobs[0]!.sessionId], keep: [own!, other!] }]);
});

test("emergency_stop: ひと眠りの前のセッションが残したコマンドも、前のセッションの ID で探して止める", async () => {
  const stops = recordStops();
  const den = await ready();
  const before = h.jobs[0]!.sessionId;
  await den.napDesk.askNap("a");
  await den.noticeDesk.notices(0);
  const after = (await den.napDesk.oyasumi("a", "## 人柄\n僕。\n")).session_id!;
  await den.emergencyDesk.emergencyStop("a");
  expect(after).not.toBe(before);
  expect(stops.map((row) => row.ids)).toEqual([[after, before]]);
});

test("emergency_stop: オフラインの人格は、オンにせずに裏のコマンドだけを止める。止めきれなければ failed で返す", async () => {
  h.processes = fakeProcesses({ stop: async (_held, _except, sessions) => (sessions!.ids.includes(h.jobs[0]!.sessionId) ? [proc(9_001)] : []) });
  const den = await ready();
  const worker = await den.powerDesk.split("a", "担当", "", null);
  await online(den, worker.id);
  await den.powerDesk.turnOff("a");
  const result = await den.emergencyDesk.emergencyStop("a");
  expect(result.personas.map((row) => row.id)).toEqual([worker.id]);
  expect(result.failed).toEqual([{ id: "a", name: "表示A", message: "裏のコマンドが止まりません: sleep（9001）" }]);
  expect(h.jobs[0]!.pid).toBeNull();
  expect(h.jobs[1]!.pid).not.toBeNull();
});

for (const [what, caffeinate] of [["対象の", 5], ["対象でない", 0]] as const) test(`emergency_stop: 立て直しを待つ、自動復帰の${what}人格は、オンラインと同じに止めてからオンに戻す。手でオフにした人格は待っているとみなさない`, async () => {
  const den = await manager([repo("a")], 10, caffeinate);
  await online(den, "a");
  await active("a", h.jobs[0]!.sessionId, 900); // 最終活動があれば、自動復帰の対象を選ぶ相手になる
  await den.tick(); // オンラインだったのを見る
  h.jobs[0]!.pid = null; // 落ちた
  h.calls = [];
  expect(await den.emergencyDesk.emergencyStop("a")).toMatchObject({ personas: [{ id: "a" }], failed: [] });
  expect(h.calls.map((args) => (args[0] === "stop" ? "stop" : args.includes("--resume") ? "resume" : args[0]))).toEqual(["stop", "resume"]);
  expect(h.jobs[0]!.pid).not.toBeNull();
  await den.emergencyDesk.emergencyResume("a");
  await online(den, "a");
  await den.tick();
  await den.powerDesk.turnOff("a");
  expect(await code(den.emergencyDesk.emergencyStop("a"))).toBe("conflict");
});

test("緊急停止中は担当を増やすのを断り、再開するとできる。日記を待つ間に停止したら、届いても起こさず、理由を記録に残す", async () => {
  const den = await ready();
  const wait = await den.powerDesk.split("a", "設計係", "", "a");
  await den.emergencyDesk.emergencyStop("a");
  await online(den, "a");
  expect(await code(den.powerDesk.split("a", "担当", "", null))).toBe("conflict");
  expect(await code(den.powerDesk.split("a", "担当", "", "a"))).toBe("conflict");
  await den.napDesk.diary("a", "## 人柄\n僕。\n", wait.id);
  await settleSplit(den);
  expect(h.jobs.length).toBe(1);
  expect((await den.eventDesk.repoTimeline("a")).events.find((event) => event.text.startsWith("「設計係」を増やせなかった"))?.text).toContain("緊急停止中");
  await den.emergencyDesk.emergencyResume("a");
  expect((await den.powerDesk.split("a", "設計係", "", null)).role).toBe("設計係");
});

test("emergency_stop: 停止中にもう一度呼ぶと、オンラインの人格がいなくても、残ったコマンドを止める", async () => {
  const stops = recordStops();
  const den = await ready();
  await den.emergencyDesk.emergencyStop("a");
  await den.powerDesk.turnOff("a");
  expect(await den.emergencyDesk.emergencyStop("a")).toMatchObject({ stopped: true, personas: [], failed: [] });
  expect(stops.map((row) => row.ids)).toEqual([[h.jobs[0]!.sessionId], [h.jobs[0]!.sessionId]]);
  expect(h.jobs[0]!.pid).toBeNull();
  expect((await den.daemon()).emergency_stops).toEqual(["a"]);
});

test("emergency_stop: プロセスのない人格からもマージ権を外す。番号付きの記録も、直近の記録に出さない", async () => {
  const den = await ready();
  const worker = await den.powerDesk.split("a", "担当", "", null);
  await online(den, worker.id);
  await den.mergeDesk.setMerge("a", undefined, undefined, { add: 1 });
  h.jobs[0]!.pid = null; // 落ちて、戻るのを待っている
  const result = await den.emergencyDesk.emergencyStop("a");
  expect(result.personas.map((row) => row.id)).toEqual([worker.id]);
  expect((await den.eventDesk.get("a")).merge).toMatchObject({ mode: "none", issues: [] });
  expect((await mergeEventsOf(den, "a"))[0]!.text).toBe("マージ権を OFF #1（緊急停止したため）");
  expect(JSON.stringify((await den.eventDesk.activity()).personas)).not.toContain("緊急停止したため");
});

test("emergency_stop: ロックと claude agents を待たずに、停止中にしてマージ権を外す", async () => {
  const den = await ready();
  await den.mergeDesk.setMerge("a", undefined, undefined, { add: 1 });
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  h.startHook = () => {
    entered.resolve();
    return release.promise;
  };
  const busy = den.powerDesk.turnOn("b"); // ロックを持ったまま待つ
  await entered.promise;
  const stopping = den.emergencyDesk.emergencyStop("a");
  await Bun.sleep(20);
  expect((await den.daemon()).emergency_stops).toEqual(["a"]);
  expect((await den.eventDesk.get("a")).merge.mode).toBe("none");
  expect(h.jobs[0]!.pid).not.toBeNull();
  h.startHook = null;
  release.resolve();
  await busy;
  expect((await stopping).failed).toEqual([]);
});

test("emergency_stop: ほかのプロファイルの claude agents が失敗しても止める。そのリポジトリのプロファイルが失敗したら、止めにいって failed で返す", async () => {
  await Bun.write(join(profileDir("acme"), ".claude.json"), "{}");
  const den = await manager([repo("a"), repo("b", "acme")]);
  await online(den, "a");
  await online(den, "b");
  h.agentsFailureDir = profileDir("acme");
  expect(await den.emergencyDesk.emergencyStop("a")).toMatchObject({ personas: [{ id: "a" }], failed: [] });
  const result = await den.emergencyDesk.emergencyStop("b");
  expect(result.failed.map((row) => row.id)).toEqual(["b"]);
  expect((await den.daemon()).emergency_stops).toEqual(["a", "b"]);
});

test("緊急停止中はひと眠りを断って日記を残し、コンソールのひと眠りも送らない。前に頼んだ分も届けない", async () => {
  const den = await ready();
  await online(den, "b");
  await den.napDesk.askNap("a");
  await den.emergencyDesk.emergencyStop("a");
  await online(den, "a");
  expect(await texts(den)).toEqual([]);
  expect(await code(den.napDesk.oyasumi("a", "## 人柄\n僕。\n"))).toBe("conflict");
  expect(await code(den.napDesk.askNap("a"))).toBe("conflict");
  expect(await den.napDesk.askNapAll()).toEqual({ now: 1, later: 0 });
  expect((await den.noticeDesk.notices(0)).notices.map((notice) => notice.persona)).toEqual(["b"]);
  await den.emergencyDesk.emergencyResume("a");
  await den.napDesk.askNap("a");
  expect((await den.noticeDesk.notices(0)).notices.map((notice) => notice.persona)).toEqual(["a"]);
});

test("emergency_stop: オンラインの人格がいなければ conflict で、停止中にもしない。サポートは invalid、ないリポジトリは not_found", async () => {
  const den = await ready();
  expect(await code(den.emergencyDesk.emergencyStop("b"))).toBe("conflict");
  expect((await den.daemon()).emergency_stops).toEqual([]);
  expect(await repoEvents(den)).toEqual([]);
  expect(await code(den.emergencyDesk.emergencyStop("_support"))).toBe("invalid");
  expect(await code(den.emergencyDesk.emergencyStop("nope"))).toBe("not_found");
});
