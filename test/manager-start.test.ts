// manager のテスト: オン・ひと眠り・担当の増やしの起動と、起動に失敗したときの後始末。下ごしらえは manager-harness.ts。
import { expect, test } from "bun:test";
import { appendFile } from "node:fs/promises";
import { join } from "node:path";
import { AGENTS_TIMEOUT } from "../src/claude/claude.ts";
import type { Manager } from "../src/manager.ts";
import { Store } from "../src/state/store.ts";
import { askedOyasumi, code, h, manager, profileDir, repo, settle, stateOf, useManagerHarness, waitChanges, watching } from "./manager-harness.ts";

useManagerHarness();

const heartbeatAt = (id: string, at: number) => appendFile(join(h.dir, "logs", `${id}.log`), `${new Date(at).toISOString()} Heartbeat sent\n`);

test("ひと眠りの最中は、前のセッションのハートビートで起動の終わりとみなさない。替えた後のハートビートで終わる", async () => {
  const den = await manager([repo("a")]);
  await den.powerDesk.turnOn("a");
  await heartbeatAt("a", h.clock);
  expect((await den.eventDesk.get("a")).state).toBe("online");
  const states: string[] = [];
  h.startHook = async () => {
    // 前のセッションが、ひと眠りを始めた後にハートビートを書く
    await heartbeatAt("a", h.clock);
    states.push((await den.personaDesk.list())[0]!.state);
    h.startHook = null;
  };
  await askedOyasumi(den, "a", "引き継ぎ");
  expect(states).toEqual(["starting"]);
  // 前のセッションのハートビートしかないので、まだ接続中
  expect((await den.eventDesk.get("a")).state).toBe("starting");
  await heartbeatAt("a", h.clock + 10);
  expect((await den.eventDesk.get("a")).state).toBe("online");
});

test("ひと眠りの起動に失敗したら、接続中に残さない", async () => {
  const den = await manager([repo("a")]);
  await den.powerDesk.turnOn("a");
  await heartbeatAt("a", h.clock);
  expect((await den.eventDesk.get("a")).state).toBe("online");
  h.startFailure = "起動できません";
  expect(await code(askedOyasumi(den, "a", "引き継ぎ"))).toBe("claude_failed");
  expect((await den.eventDesk.get("a")).state).toBe("online");
});

test("ひと眠りで新しいセッションが見えないまま時間切れになったら、記録のバックグラウンドセッションとプロファイルを前のままにして保存し、起動したバックグラウンドセッションを止める", async () => {
  let group: string | null = null;
  const den = await manager(async () => [repo("a", group)]);
  await den.powerDesk.turnOn("a");
  const store = stateOf(den).core.store;
  const before = { ...store.get("a")! };
  // リポジトリの既定のプロファイルを替える（ひと眠りで g に移ろうとする）
  group = "g";
  await Bun.write(join(profileDir("g"), ".claude.json"), "{}");
  // 次に起動するバックグラウンドセッションを `claude agents` に出さない
  const next = h.nextJob.toString(16).padStart(8, "0");
  h.hiddenJobs.add(next);
  await expect(askedOyasumi(den, "a", "引き継ぎ")).rejects.toThrow(`セッションが見つかりません: ${next}`);
  const after = store.get("a")!;
  expect([after.jobId, after.group, after.sessionId]).toEqual([before.jobId, before.group, before.sessionId]);
  // 保存した記録も前のまま
  const saved = new Store(join(h.dir, "personas.json"));
  await saved.load();
  expect([saved.get("a")!.jobId, saved.get("a")!.group, saved.get("a")!.sessionId]).toEqual([before.jobId, null, before.sessionId]);
  // 起動したバックグラウンドセッションは止め、前のバックグラウンドセッションは止めない
  expect(h.calls.filter((args) => args[0] === "stop")).toEqual([["stop", next]]);
  expect(h.jobs.find((job) => job.id === next)!.pid).toBeNull();
  expect(h.jobs.find((job) => job.id === before.jobId)!.pid).not.toBeNull();
  expect(den.personaDesk.starting.has("a")).toBe(false);
  expect(await napFailures(den)).toEqual([[`ひと眠りの新しいセッションが見えないままタイムアウトした（起動したバックグラウンドセッション ${next} は停止した）`, ["den", "alert"]]]);
});

/** ひと眠りの新しいセッションを確かめられなかった記録の、文とタグ。 */
const napFailures = async (den: Manager) =>
  (await den.eventDesk.get("a")).events.filter((event) => event.text.startsWith("ひと眠りの新しいセッション")).map((event) => [event.text, event.tags]);

test("ひと眠りで時間切れのとき、起動したバックグラウンドセッションを止められなければ、止める手順（人格のプロファイルの claude stop）を記録に添える", async () => {
  const den = await manager([repo("a", "g")]);
  await Bun.write(join(profileDir("g"), ".claude.json"), "{}");
  await den.powerDesk.turnOn("a");
  const next = h.nextJob.toString(16).padStart(8, "0");
  h.hiddenJobs.add(next);
  h.stopFailure = "止められません";
  expect(await code(askedOyasumi(den, "a", "引き継ぎ"))).toBe("claude_failed");
  expect(h.calls.filter((args) => args[0] === "stop")).toEqual([["stop", next]]);
  expect(await napFailures(den)).toEqual([
    [`ひと眠りの新しいセッションが見えないままタイムアウトした（起動したバックグラウンドセッション ${next} を停止できなかった。CLAUDE_CONFIG_DIR=${profileDir("g")} claude stop ${next} で停止してください）`, ["den", "alert"]],
  ]);
});

test("ひと眠りで、時間切れでない理由（claude agents の失敗など）でセッションを確かめられなくても、起動したバックグラウンドセッションを止め、理由を記録に残して失敗を返す", async () => {
  const den = await manager([repo("a")]);
  await den.powerDesk.turnOn("a");
  const before = { ...stateOf(den).core.store.get("a")! };
  const next = h.nextJob.toString(16).padStart(8, "0");
  // 起動を受けた後から `claude agents` が失敗する
  h.startHook = async () => {
    h.agentsFailure = "一時の失敗";
    h.startHook = null;
  };
  expect(await code(askedOyasumi(den, "a", "引き継ぎ"))).toBe("claude_failed");
  h.agentsFailure = null;
  expect(h.calls.filter((args) => args[0] === "stop")).toEqual([["stop", next]]);
  expect(h.jobs.find((job) => job.id === next)!.pid).toBeNull();
  const after = stateOf(den).core.store.get("a")!;
  expect([after.jobId, after.sessionId]).toEqual([before.jobId, before.sessionId]);
  const failures = await napFailures(den);
  expect(failures).toHaveLength(1);
  expect(failures[0]![0]).toStartWith(`ひと眠りの新しいセッションを確かめられなかった（起動したバックグラウンドセッション ${next} は停止した）: `);
  expect(failures[0]![0]).toContain("一時の失敗");
  expect(failures[0]![1]).toEqual(["den", "alert"]);
});

/** 動いているバックグラウンドセッションの ID。 */
const running = () => h.jobs.filter((job) => job.pid !== null).map((job) => job.id);

for (const [reason, fail] of [
  ["セッションが見えないまま時間切れになった", (next: string) => void h.hiddenJobs.add(next)],
  [
    "claude agents が失敗した",
    () => {
      h.startHook = async () => {
        h.agentsFailure = "一時の失敗";
        h.startHook = null;
      };
    },
  ],
] as const) {
  test(`初めてのオンで${reason}ら、起動したセッションを止めてオフラインに戻し、やり直すと 1 つのセッションで始まる`, async () => {
    const den = await manager([repo("a")]);
    const next = h.nextJob.toString(16).padStart(8, "0");
    fail(next);
    expect(await code(den.powerDesk.turnOn("a"))).toBe("claude_failed");
    h.agentsFailure = null;
    h.hiddenJobs.clear(); // 後から見えるようになっても、den の人格とはみなさない
    expect(h.calls.filter((args) => args[0] === "stop")).toEqual([["stop", next]]);
    expect(running()).toEqual([]);
    const failed = await den.eventDesk.get("a");
    expect([failed.state, failed.session_id]).toEqual(["offline", null]);
    // 直近の記録（list_activity）には、失敗の文を出さない
    expect((await den.eventDesk.activity()).personas).toEqual([{ id: "a", working: [], last: null }]);
    expect(failed.events.filter((event) => event.tags.includes("alert") && event.text.includes(`${next} は停止した`))).toHaveLength(1);

    await den.powerDesk.turnOn("a");
    expect(running()).toHaveLength(1);
    expect((await den.eventDesk.get("a")).session_id).toBe(`${running()[0]}-session`);
  });

  test(`担当の増やしで${reason}ら、起動したセッションを止め、やり直すと 1 つのセッションで始まる`, async () => {
    const den = await manager([repo("a")]);
    const next = h.nextJob.toString(16).padStart(8, "0");
    fail(next);
    expect(await code(den.powerDesk.split("a", "担当", "", null))).toBe("claude_failed");
    h.agentsFailure = null;
    h.hiddenJobs.clear();
    expect(h.calls.filter((args) => args[0] === "stop")).toEqual([["stop", next]]);
    expect(running()).toEqual([]);
    expect((await den.personaDesk.list()).map((row) => row.id)).toEqual(["a"]);
    expect((await den.eventDesk.get("a")).events.filter((event) => event.tags.includes("alert") && event.text.startsWith("「担当」の新しいセッション") && event.text.includes(`${next} は停止した`))).toHaveLength(1);

    const worker = await den.powerDesk.split("a", "担当", "", null);
    expect(running()).toHaveLength(1);
    expect((await den.eventDesk.get(worker.id)).session_id).toBe(`${running()[0]}-session`);
  });
}

test("初めてのオンと担当の増やしで、起動したセッションを止められなければ、その ID と止める手順を記録に残す", async () => {
  const den = await manager([repo("a")]);
  const ids = [0, 1].map((n) => (h.nextJob + n).toString(16).padStart(8, "0"));
  for (const id of ids) h.hiddenJobs.add(id);
  h.stopFailure = "止められません";
  expect(await code(den.powerDesk.turnOn("a"))).toBe("claude_failed");
  expect(await code(den.powerDesk.split("a", "担当", "", null))).toBe("claude_failed");
  const { state, events } = await den.eventDesk.get("a");
  expect(state).toBe("offline");
  for (const id of ids) expect(events.filter((event) => event.tags.includes("alert") && event.text.includes(`claude stop ${id} で停止してください`))).toHaveLength(1);
});

test("起動の後に claude agents が一度時間切れになっても、期限まで見直し、起動したセッションを止めずに続ける", async () => {
  const den = await manager([repo("a")]);
  const { claude } = den as unknown as { claude: { agents: (dir?: string) => Promise<unknown> } };
  const agents = claude.agents.bind(claude);
  h.startHook = async () => {
    h.startHook = null;
    claude.agents = async () => {
      claude.agents = agents;
      h.clock += AGENTS_TIMEOUT;
      throw new Error("時間切れ");
    };
  };
  await den.powerDesk.turnOn("a");
  expect(claude.agents).toBe(agents);
  expect(h.calls.filter((args) => args[0] === "stop")).toEqual([]);
  expect((await den.eventDesk.get("a")).session_id).toBe(`${running()[0]}-session`);
});

test("split の起動に失敗したら、記録のない id を接続中に残さない", async () => {
  const den = await manager([repo("a")]);
  h.startFailure = "起動できません";
  expect(await code(den.powerDesk.split("a", "担当", "", null))).toBe("claude_failed");
  expect(den.personaDesk.starting.size).toBe(0);
});

test("見回りは、一覧の安定した項目（表示名・絵文字・自動復帰のフラグなど）が前の見回りと変われば一覧のリビジョンを増やす。オフラインの人格のハートビートは読まない", async () => {
  const repos = [repo("a"), repo("b")];
  const den = await manager(repos, 10, 0);
  await den.powerDesk.turnOn("a");
  await heartbeatAt("a", h.clock);
  await den.personaDesk.list();
  const stop = await watching(den, "a");
  const tick = async () => {
    await settle();
    await den.tick();
  };
  await tick();
  const version = async () => (await waitChanges(den, "a")).personas;
  let before = await version();
  await tick();
  expect(await version()).toBe(before);
  // 絵文字が変わる（repos.json を書き換えた）
  repos[0]!.emoji = "🦊";
  await tick();
  expect(await version()).toBe(before + 1);
  // オフラインの b のログが変わっても読まないので、増やさない
  before = await version();
  await appendFile(join(h.dir, "logs", "b.log"), "x Heartbeat failed\n");
  await tick();
  expect(await version()).toBe(before);
  stop();
});

test("オンにするときに再開・起動に失敗したら、接続中に残さない", async () => {
  const den = await manager([repo("a")]);
  h.startFailure = "起動できません";
  expect(await code(den.powerDesk.turnOn("a"))).toBe("claude_failed");
  expect(den.personaDesk.starting.size).toBe(0);
  h.startFailure = null;
  await den.powerDesk.turnOn("a");
  await den.powerDesk.turnOff("a");
  h.startFailure = "起動できません";
  expect(await code(den.powerDesk.turnOn("a"))).toBe("claude_failed");
  expect(den.personaDesk.starting.size).toBe(0);
});
