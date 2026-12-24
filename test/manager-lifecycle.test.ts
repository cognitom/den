// manager のテスト: 見回りの自動復帰と claude のバージョン・担当のおいとま（retire）・最後の会話の時刻。下ごしらえは manager-harness.ts。
import { expect, test } from "bun:test";
import { appendFile } from "node:fs/promises";
import { join } from "node:path";
import { transcriptPath } from "../src/transcript/logs.ts";
import { active, code, h, manager, profileDir, repo, useManagerHarness } from "./manager-harness.ts";

useManagerHarness();

test("tick は失敗したら間隔を空け、記録を残す", async () => {
  const den = await manager([repo("a")]);
  await den.powerDesk.turnOn("a");
  await active("a", "000000a0-session", 1000);
  for (const job of h.jobs) job.pid = null;
  h.startFailure = "Workspace not trusted";
  h.calls.length = 0;
  await den.tick();
  await den.tick();
  expect(h.calls).toHaveLength(1);
  expect((await den.eventDesk.get("a")).events[0]?.text).toContain("Workspace not trusted");
});

test("自動復帰: 前の見回りでオンラインだった人格のプロセスが消えたら、claude の立て直しを待ってオンにしに行かない。立て直せばそのままオンライン", async () => {
  const den = await manager([repo("a")]);
  await den.powerDesk.turnOn("a");
  await active("a", "000000a0-session", 1000);
  await den.tick(); // オンラインのまま見る
  const pid = h.jobs[0]!.pid;
  h.jobs[0]!.pid = null; // claude が自分の更新でセッションを落とした
  h.calls.length = 0;
  await den.tick();
  expect(h.calls).toEqual([]);
  h.jobs[0]!.pid = pid; // 同じバックグラウンドセッションのまま立て直した
  h.clock += 20_000;
  await den.tick();
  expect(h.calls).toEqual([]);
  const after = await den.eventDesk.get("a");
  expect(after.session_id).toBe("000000a0-session");
  expect(after.events.some((event) => event.text.startsWith("自動でオンにできなかった"))).toBe(false);
  // 立て直した後にまた落ちても、もう一度待つ
  h.jobs[0]!.pid = null;
  await den.tick();
  expect(h.calls).toEqual([]);
});

test("自動復帰: 立て直しを待っても戻らなければ、今までどおりオンにする", async () => {
  const den = await manager([repo("a")]);
  await den.powerDesk.turnOn("a");
  await active("a", "000000a0-session", 1000);
  await den.tick();
  h.jobs[0]!.pid = null;
  h.calls.length = 0;
  await den.tick();
  h.clock += 10_000;
  await den.tick();
  expect(h.calls).toEqual([]);
  h.clock += 10_000;
  await den.tick();
  expect(h.calls).toEqual([["--bg", "--resume", "000000a0-session"]]);
  expect((await den.eventDesk.get("a")).events.map((event) => event.text)).toContain("コーヒーを飲みました");
});

test("自動復帰: 立て直しを待つ間に戻れば、「すべて」のマージ権を残す", async () => {
  const den = await manager([repo("a")]);
  await den.powerDesk.turnOn("a");
  await active("a", "000000a0-session", 1000);
  await den.mergeDesk.setMerge("a", "all", undefined);
  await den.tick();
  const pid = h.jobs[0]!.pid;
  h.jobs[0]!.pid = null;
  await den.tick();
  expect((await den.eventDesk.get("a")).merge.mode).toBe("all");
  h.jobs[0]!.pid = pid;
  h.clock += 20_000;
  await den.tick();
  const after = await den.eventDesk.get("a");
  expect(after.merge.mode).toBe("all");
  expect(after.events.some((event) => event.text.startsWith("マージ権を OFF"))).toBe(false);
});

test("自動復帰: 立て直しを待っても戻らなければ、「すべて」のマージ権を戻してからオンにする", async () => {
  const den = await manager([repo("a")]);
  await den.powerDesk.turnOn("a");
  await active("a", "000000a0-session", 1000);
  await den.mergeDesk.setMerge("a", "all", undefined);
  await den.tick();
  h.jobs[0]!.pid = null;
  h.calls.length = 0;
  await den.tick();
  expect((await den.eventDesk.get("a")).merge.mode).toBe("all");
  h.clock += 20_000;
  await den.tick();
  expect(h.calls).toEqual([["--bg", "--resume", "000000a0-session"]]);
  const after = await den.eventDesk.get("a");
  expect(after.merge.mode).toBe("none");
  expect(after.events.map((event) => event.text)).toContain("マージ権を OFF（オフラインになったため）");
});

test("見回り: claude のバージョンが変わり、動いていた人格がいれば、全体の記録に 1 件、古いバージョンと新しいバージョンを claude のタグで残す。人格の記録には混ざらず、ホームのタイムラインに出る", async () => {
  const den = await manager([repo("a"), repo("b"), repo("c")], 10, 0);
  await den.powerDesk.turnOn("a");
  await den.powerDesk.turnOn("b");
  await den.powerDesk.turnOn("c");
  await den.powerDesk.turnOff("c");
  await den.tick(); // 最初に読めたバージョンは比べるもとにするだけ
  const changed = () => den.eventDesk.timeline().then(({ events }) => events.filter((event) => event.tags.includes("claude")));
  const ofPersona = (id: string) => den.eventDesk.get(id).then((detail) => detail.events.filter((event) => event.tags.includes("claude")));
  expect(await changed()).toEqual([]);
  expect(h.versionCalls).toBe(1);
  await den.tick(); // 実体が変わらなければ、バージョンを読み直さない
  expect(h.versionCalls).toBe(1);
  h.claudeBinary = "/v/2.1.4@2";
  h.claudeVersion = null; // 読めなくても、前のバージョンは覚えたまま（次の見回りでまた読む）
  await den.tick();
  expect(h.versionCalls).toBe(2);
  h.claudeVersion = "2.1.4";
  h.jobs[1]!.pid = null; // b は更新でセッションを落とし、立て直している途中
  await den.tick();
  expect(h.versionCalls).toBe(3);
  // ホームのタイムラインには 1 行だけ。人格は null
  const rows = await changed();
  expect(rows.map(({ kind, text, tags, scope, persona, persona_name, repo }) => ({ kind, text, tags, scope, persona, persona_name, repo }))).toEqual([
    { kind: "den", text: "claude のバージョンが変わった（2.1.3 → 2.1.4）", tags: ["claude"], scope: "den", persona: null, persona_name: null, repo: null },
  ]);
  // 人格のタイムライン（get_persona）には混ざらない（#1105）
  for (const id of ["a", "b", "c"]) expect(await ofPersona(id)).toEqual([]);
  expect((await den.eventDesk.eventsOf("a")).events.filter((event) => event.tags.includes("claude"))).toEqual([]);
  await den.tick(); // 同じバージョンのままなら重ねて残さない
  expect(await changed()).toHaveLength(1);
});

test("見回り: claude のバージョンを読めない間は、読めなくなったときに 1 回だけ知らせる。実体を辿れなければ毎回読む", async () => {
  h.claudeBinary = null;
  const den = await manager([repo("a")]);
  const logged: unknown[][] = [];
  const original = console.error;
  console.error = (...args: unknown[]) => void logged.push(args);
  try {
    await den.tick();
    h.claudeVersion = null;
    await den.tick();
    await den.tick();
    h.claudeVersion = "2.1.3";
    await den.tick();
    h.claudeVersion = null;
    await den.tick();
  } finally {
    console.error = original;
  }
  expect(h.versionCalls).toBe(5);
  expect(logged.filter(([head]) => String(head).startsWith("claude: バージョンを読めません"))).toHaveLength(2);
});

test("retire はオフラインの担当を一覧から消し、Claude には触らない", async () => {
  const den = await manager([repo("a")]);
  const worker = await den.powerDesk.split("a", "担当", "", null);
  await den.powerDesk.turnOff(worker.id);
  h.calls.length = 0;
  expect(await den.powerDesk.retire(worker.id)).toEqual({ id: worker.id, retired: true });
  expect(h.calls).toEqual([]);
  expect((await den.personaDesk.list()).map((row) => row.id)).toEqual(["a"]);
  expect(await code(den.eventDesk.get(worker.id))).toBe("not_found");
  expect((await den.eventDesk.get("a")).events[0]?.text).toContain("おいとま");
});

test("retire の結果は再起動後も残り、自動復帰の対象にならない", async () => {
  const before = await manager([repo("a")]);
  const worker = await before.powerDesk.split("a", "担当", "", null);
  await active("a", "000000a0-session", 1000);
  await before.powerDesk.turnOff(worker.id);
  await before.powerDesk.retire(worker.id);

  const den = await manager([repo("a")]);
  expect((await den.personaDesk.list()).map((row) => row.id)).toEqual(["a"]);
  h.calls.length = 0;
  await den.tick();
  expect(h.calls).toEqual([]);
});

test("retire の後は同じ名前の担当を増やせる", async () => {
  const den = await manager([repo("a")]);
  const first = await den.powerDesk.split("a", "担当", "", null);
  await den.powerDesk.turnOff(first.id);
  await den.powerDesk.retire(first.id);
  const second = await den.powerDesk.split("a", "担当", "", null);
  expect(second.id).not.toBe(first.id);
  expect(second.role).toBe("担当");
  expect(second.session_id).not.toBe(first.session_id);
});

test("retire はメインを拒否する", async () => {
  const den = await manager([repo("a")]);
  expect(await code(den.powerDesk.retire("a"))).toBe("invalid");
  expect((await den.personaDesk.list()).map((row) => row.id)).toEqual(["a"]);
});

test("retire はオフラインでない担当を拒否し、止めない", async () => {
  const den = await manager([repo("a")]);
  const worker = await den.powerDesk.split("a", "担当", "", null);
  h.calls.length = 0;
  expect(await code(den.powerDesk.retire(worker.id))).toBe("conflict"); // 接続中
  await Bun.write(join(h.dir, "logs", `${worker.id}.log`), `${new Date(2_000_000).toISOString()} Heartbeat sent\n`);
  expect((await den.eventDesk.get(worker.id)).state).toBe("online");
  await expect(den.powerDesk.retire(worker.id)).rejects.toThrow("「担当」はオフラインではありません。先にオフにしてください");
  expect(h.calls).toEqual([]);
  expect((await den.eventDesk.get(worker.id)).role).toBe("担当");
});

test("retire は知らない人格を not_found にする", async () => {
  const den = await manager([repo("a")]);
  expect(await code(den.powerDesk.retire("a--nope"))).toBe("not_found");
});

test("知らない人格は not_found", async () => {
  const den = await manager([repo("a")]);
  expect(await code(den.eventDesk.get("nope"))).toBe("not_found");
});

test("内部の記録だけが増えても last_active は変わらない", async () => {
  const den = await manager([repo("a")]);
  await den.powerDesk.turnOn("a");
  await active("a", "000000a0-session", 100);
  const before = (await den.eventDesk.get("a")).last_active;
  expect(before).toBe(100_000);

  const ledger = JSON.stringify({ type: "artifact-autoreact-ledger", timestamp: new Date(900_000).toISOString() });
  await appendFile(transcriptPath(profileDir(null), "/p/a", "000000a0-session"), `${ledger}\n`);
  expect((await den.eventDesk.get("a")).last_active).toBe(before);
});

test("自動復帰の順位は更新時刻ではなく会話の時刻で決まる", async () => {
  const den = await manager([repo("a"), repo("b"), repo("c")], 10, 2);
  await den.powerDesk.turnOn("a");
  await den.powerDesk.turnOn("b");
  await den.powerDesk.turnOn("c");
  await active("a", "000000a0-session", 300);
  await active("b", "000000a1-session", 200);
  await active("c", "000000a2-session", 100);
  // c の更新時刻が最も新しくなるが、増えたのは内部の記録だけ
  const ledger = JSON.stringify({ type: "cost-state", timestamp: new Date(900_000).toISOString() });
  await appendFile(transcriptPath(profileDir(null), "/p/c", "000000a2-session"), `${ledger}\n`);

  expect((await den.personaDesk.list()).map((row) => [row.id, row.caffeinate])).toEqual([["a", true], ["b", true], ["c", false]]);
});
