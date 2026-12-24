// manager のテスト: プロファイルと、デーモンの状態。下ごしらえは manager-harness.ts。
import { expect, test } from "bun:test";
import { join } from "node:path";
import { BUILD } from "../src/maintenance/build.ts";
import { consoleAssets } from "../src/web/panel.ts";
import { active, askedOyasumi, code, h, manager, profileDir, readConfig, repo, useManagerHarness } from "./manager-harness.ts";

useManagerHarness();

const groupConfig = (group: string) => join(profileDir(group), ".claude.json");

async function withGroupProfile(group: string) {
  await Bun.write(groupConfig(group), "{}");
}

test("メインはリポジトリの既定のプロファイルで起動し、trust もそこに記録する", async () => {
  await withGroupProfile("work");
  const den = await manager([repo("a"), repo("w", "work")]);
  await den.powerDesk.turnOn("w");
  await den.powerDesk.turnOn("a");
  expect(h.configDirs).toEqual([profileDir("work"), undefined]);
  expect((await Bun.file(groupConfig("work")).json()).projects["/p/w"].hasTrustDialogAccepted).toBe(true);
  expect((await readConfig()).projects?.["/p/w"]).toBeUndefined();
  expect((await den.eventDesk.get("w")).group).toBe("work");
  expect((await den.eventDesk.get("a")).group).toBe(null);
});

test("オフと再開も人格のプロファイルで行う", async () => {
  await withGroupProfile("work");
  const den = await manager([repo("w", "work")]);
  await den.powerDesk.turnOn("w");
  await den.powerDesk.turnOff("w");
  await den.powerDesk.turnOn("w");
  expect(h.calls.slice(1)).toEqual([["stop", "000000a0"], ["--bg", "--resume", "000000a0-session"]]);
  expect(h.configDirs).toEqual([profileDir("work"), profileDir("work"), profileDir("work")]);
});

test("トランスクリプトとセッションの一覧を人格のプロファイルから読む", async () => {
  await withGroupProfile("work");
  const den = await manager([repo("w", "work")]);
  await den.powerDesk.turnOn("w");
  await active("w", "000000a0-session", 100, "work");
  const detail = await den.eventDesk.get("w");
  expect(detail.last_active).toBe(100_000);
  expect(detail.state).toBe("starting"); // 既定のプロファイルの一覧だけを見ると offline になる
});

test("セッションのある既存の記録は、プロファイルがなければ既定のプロファイルとみなす", async () => {
  const path = join(h.dir, "personas.json");
  await Bun.write(path, JSON.stringify([{ id: "w", repo: "w", role: null, origin: null, offByHand: false, sessionId: "s", jobId: "000000ff", events: [] }]));
  h.jobs.push({ id: "000000ff", sessionId: "s", pid: null });
  const den = await manager([repo("w", "work")]);
  expect((await den.eventDesk.get("w")).group).toBe(null);
  expect((await den.personaDesk.list())[0]!.repo_group).toBe("work");
  await den.powerDesk.turnOn("w");
  expect(h.calls).toEqual([["--bg", "--resume", "s"]]);
  expect(h.configDirs).toEqual([undefined]);
});

test("セッションのないメインは、プロファイルをリポジトリの既定に合わせる。セッションのない担当（正本から戻した担当）は保つ", async () => {
  await withGroupProfile("work");
  const path = join(h.dir, "personas.json");
  await Bun.write(path, JSON.stringify([
    { id: "w", repo: "w", role: null, origin: null, offByHand: false, sessionId: null, jobId: null, events: [] },
    { id: "w--x", repo: "w", role: "担当", group: null, origin: null, offByHand: false, sessionId: null, jobId: null, events: [] },
  ]));
  const den = await manager([repo("w", "work")]);
  expect((await den.personaDesk.list()).map((row) => [row.id, row.group])).toEqual([["w", "work"], ["w--x", null]]);
  await den.powerDesk.turnOn("w");
  expect(h.configDirs).toEqual([profileDir("work")]);
  expect((await den.eventDesk.get("w")).group).toBe("work");

  // セッションができた後は、repos.json のプロファイルが変わっても変えない
  const after = await manager([repo("w", "other")]);
  expect((await after.eventDesk.get("w")).group).toBe("work");
  expect((await after.eventDesk.get("w--x")).group).toBe(null);
});

test("split はリポジトリの既定のプロファイルで増やし、指定すれば別のプロファイルで増やす", async () => {
  await withGroupProfile("work");
  const den = await manager([repo("a"), repo("w", "work")]);
  const fallback = await den.powerDesk.split("w", "既定", "", null);
  const personal = await den.powerDesk.split("w", "個人", "", null, null);
  const work = await den.powerDesk.split("a", "会社", "", null, "work");
  expect([fallback.group, personal.group, work.group]).toEqual(["work", null, "work"]);
  expect(h.configDirs).toEqual([profileDir("work"), undefined, profileDir("work")]);
  expect((await Bun.file(groupConfig("work")).json()).projects["/p/a"].hasTrustDialogAccepted).toBe(true);
});

test("split は repos.json に出てこないプロファイルを拒否する。引き継ぎ元と別のプロファイルでも、日記を頼める", async () => {
  await withGroupProfile("work");
  h.liaisonOn = true;
  const den = await manager([repo("a"), repo("w", "work")]);
  expect(await code(den.powerDesk.split("a", "担当", "", null, "other"))).toBe("invalid");
  expect(await code(den.powerDesk.split("a", "担当", "", null, "../x"))).toBe("invalid");
  await den.powerDesk.turnOn("a");
  const wait = await den.powerDesk.split("a", "担当", "", "a", "work");
  expect([wait.group, wait.from]).toEqual(["work", "a"]);
});

test("ひと眠りで、メインは repos.json のプロファイルに移り、前のセッションは前のプロファイルで止める", async () => {
  await withGroupProfile("work");
  const repos = [repo("w")];
  const den = await manager(repos);
  await den.powerDesk.turnOn("w");
  const oldJob = h.jobs[0]!;
  repos[0] = repo("w", "work");
  expect((await den.eventDesk.get("w")).group).toBe(null);

  h.calls.length = 0;
  h.configDirs.length = 0;
  const after = await askedOyasumi(den, "w", "引き継ぎ");
  expect(after.group).toBe("work");
  expect(after.events[0]!.text).toBe("プロファイルを 指定なし から work に移した");
  expect((await Bun.file(groupConfig("work")).json()).projects["/p/w"].hasTrustDialogAccepted).toBe(true);
  expect(h.calls.map((call) => call[0])).toEqual(["--bg", "stop"]);
  expect(h.configDirs).toEqual([profileDir("work"), undefined]);
  expect(h.calls[1]).toEqual(["stop", oldJob.id]);
  expect(oldJob.pid).toBeNull();
  expect(h.jobs.find((job) => job.sessionId === after.session_id)!.configDir).toBe(profileDir("work"));
  expect(after.state).toBe("starting"); // 新しいプロファイルの一覧からバックグラウンドセッションを引ける
});

test("ひと眠りで、担当は今のプロファイルのまま移らない", async () => {
  await withGroupProfile("work");
  const repos = [repo("w")];
  const den = await manager(repos);
  const worker = await den.powerDesk.split("w", "担当", "", null);
  repos[0] = repo("w", "work");

  h.configDirs.length = 0;
  const after = await askedOyasumi(den, worker.id, "引き継ぎ");
  expect(after.group).toBe(null);
  expect(after.events.map((event) => event.text)).not.toContain("プロファイルを 指定なし から work に移した");
  expect(h.configDirs).toEqual([undefined, undefined]);
});

test("ひと眠りで、プロファイルが同じなら記録にプロファイルを残さない", async () => {
  const den = await manager([repo("a")]);
  await den.powerDesk.turnOn("a");
  const after = await askedOyasumi(den, "a", "引き継ぎ");
  expect(after.group).toBe(null);
  expect(after.events.some((event) => event.text.startsWith("プロファイルを"))).toBe(false);
});

test("デーモンの状態に選べるプロファイルを返す", async () => {
  const den = await manager([repo("a"), repo("w", "work"), repo("x", "alpha"), repo("y", "work")]);
  expect((await den.daemon()).groups).toEqual([null, "alpha", "work"]);
});

test("デーモンの状態に今動いている den のバージョンと、埋め込んだコンソールの内容のバージョンを返す", async () => {
  const den = await manager([repo("a")]);
  expect((await den.daemon()).build).toEqual({ ...BUILD, panel: consoleAssets.version, console: consoleAssets.version });
  expect(typeof BUILD.commit).toBe("string");
});

test("枠と自動復帰は全プロファイルでまとめて数える", async () => {
  await withGroupProfile("work");
  const den = await manager([repo("a"), repo("w", "work"), repo("c")], 2, 1);
  await den.powerDesk.turnOn("a");
  await den.powerDesk.turnOn("w");
  expect(await code(den.powerDesk.turnOn("c"))).toBe("slots_full");
  await active("a", "000000a0-session", 1000);
  await active("w", "000000a1-session", 2000, "work");
  expect((await den.personaDesk.list()).map((row) => [row.id, row.caffeinate])).toEqual([["a", false], ["c", false], ["w", true]]);
  for (const job of h.jobs) job.pid = null;
  h.calls.length = 0;
  h.configDirs.length = 0;
  await den.tick();
  expect(h.calls).toEqual([["--bg", "--resume", "000000a1-session"]]);
  expect(h.configDirs).toEqual([profileDir("work")]);
});
