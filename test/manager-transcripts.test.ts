// manager のテスト: プロファイルと、トランスクリプトから取る記録（メッセージ・ブロック・GitHub・Web・ツール・サブエージェント）。下ごしらえは manager-harness.ts。
import { expect, test } from "bun:test";
import { appendFile } from "node:fs/promises";
import { join } from "node:path";
import { BUILD } from "../src/build.ts";
import { EVENTS_RETAIN_MS } from "../src/events.ts";
import { transcriptPath } from "../src/logs.ts";
import { Manager, TOOLS_QUIET_MS } from "../src/manager.ts";
import { consoleAssets } from "../src/panel.ts";
import { active, append, appendSubagent, askedOyasumi, bash, bashResult, classifier, code, decided, editsOf, fetchOf, githubOf, h, manager, messagesOf, peer, profileDir, readConfig, repo, result, send, talkOf, tool, toolResult, useManagerHarness, webOf } from "./manager-harness.ts";

useManagerHarness();

// プロファイル

const groupConfig = (group: string) => join(profileDir(group), ".claude.json");

async function withGroupProfile(group: string) {
  await Bun.write(groupConfig(group), "{}");
}

test("メインはリポジトリの既定のプロファイルで起動し、trust もそこに記録する", async () => {
  await withGroupProfile("work");
  const den = await manager([repo("a"), repo("w", "work")]);
  await den.turnOn("w");
  await den.turnOn("a");
  expect(h.configDirs).toEqual([profileDir("work"), undefined]);
  expect((await Bun.file(groupConfig("work")).json()).projects["/p/w"].hasTrustDialogAccepted).toBe(true);
  expect((await readConfig()).projects?.["/p/w"]).toBeUndefined();
  expect((await den.get("w")).group).toBe("work");
  expect((await den.get("a")).group).toBe(null);
});

test("オフと再開も人格のプロファイルで行う", async () => {
  await withGroupProfile("work");
  const den = await manager([repo("w", "work")]);
  await den.turnOn("w");
  await den.turnOff("w");
  await den.turnOn("w");
  expect(h.calls.slice(1)).toEqual([["stop", "000000a0"], ["--bg", "--resume", "000000a0-session"]]);
  expect(h.configDirs).toEqual([profileDir("work"), profileDir("work"), profileDir("work")]);
});

test("トランスクリプトとセッションの一覧を人格のプロファイルから読む", async () => {
  await withGroupProfile("work");
  const den = await manager([repo("w", "work")]);
  await den.turnOn("w");
  await active("w", "000000a0-session", 100, "work");
  const detail = await den.get("w");
  expect(detail.last_active).toBe(100_000);
  expect(detail.state).toBe("starting"); // 既定のプロファイルの一覧だけを見ると offline になる
});

test("セッションのある既存の記録は、プロファイルがなければ既定のプロファイルとみなす", async () => {
  const path = join(h.dir, "personas.json");
  await Bun.write(path, JSON.stringify([{ id: "w", repo: "w", role: null, origin: null, offByHand: false, sessionId: "s", jobId: "000000ff", events: [] }]));
  h.jobs.push({ id: "000000ff", sessionId: "s", pid: null });
  const den = await manager([repo("w", "work")]);
  expect((await den.get("w")).group).toBe(null);
  expect((await den.list())[0]!.repo_group).toBe("work");
  await den.turnOn("w");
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
  expect((await den.list()).map((row) => [row.id, row.group])).toEqual([["w", "work"], ["w--x", null]]);
  await den.turnOn("w");
  expect(h.configDirs).toEqual([profileDir("work")]);
  expect((await den.get("w")).group).toBe("work");

  // セッションができた後は、repos.json のプロファイルが変わっても変えない
  const after = await manager([repo("w", "other")]);
  expect((await after.get("w")).group).toBe("work");
  expect((await after.get("w--x")).group).toBe(null);
});

test("split はリポジトリの既定のプロファイルで増やし、指定すれば別のプロファイルで増やす", async () => {
  await withGroupProfile("work");
  const den = await manager([repo("a"), repo("w", "work")]);
  const fallback = await den.split("w", "既定", "", null);
  const personal = await den.split("w", "個人", "", null, null);
  const work = await den.split("a", "会社", "", null, "work");
  expect([fallback.group, personal.group, work.group]).toEqual(["work", null, "work"]);
  expect(h.configDirs).toEqual([profileDir("work"), undefined, profileDir("work")]);
  expect((await Bun.file(groupConfig("work")).json()).projects["/p/a"].hasTrustDialogAccepted).toBe(true);
});

test("split は repos.json に出てこないプロファイルを拒否する。引き継ぎ元と別のプロファイルでも、日記を頼める", async () => {
  await withGroupProfile("work");
  h.liaisonOn = true;
  const den = await manager([repo("a"), repo("w", "work")]);
  expect(await code(den.split("a", "担当", "", null, "other"))).toBe("invalid");
  expect(await code(den.split("a", "担当", "", null, "../x"))).toBe("invalid");
  await den.turnOn("a");
  const wait = await den.split("a", "担当", "", "a", "work");
  expect([wait.group, wait.from]).toEqual(["work", "a"]);
});

test("ひと眠りで、メインは repos.json のプロファイルに移り、前のセッションは前のプロファイルで止める", async () => {
  await withGroupProfile("work");
  const repos = [repo("w")];
  const den = await manager(repos);
  await den.turnOn("w");
  const oldJob = h.jobs[0]!;
  repos[0] = repo("w", "work");
  expect((await den.get("w")).group).toBe(null);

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
  const worker = await den.split("w", "担当", "", null);
  repos[0] = repo("w", "work");

  h.configDirs.length = 0;
  const after = await askedOyasumi(den, worker.id, "引き継ぎ");
  expect(after.group).toBe(null);
  expect(after.events.map((event) => event.text)).not.toContain("プロファイルを 指定なし から work に移した");
  expect(h.configDirs).toEqual([undefined, undefined]);
});

test("ひと眠りで、プロファイルが同じなら記録にプロファイルを残さない", async () => {
  const den = await manager([repo("a")]);
  await den.turnOn("a");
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
  await den.turnOn("a");
  await den.turnOn("w");
  expect(await code(den.turnOn("c"))).toBe("slots_full");
  await active("a", "000000a0-session", 1000);
  await active("w", "000000a1-session", 2000, "work");
  expect((await den.list()).map((row) => [row.id, row.caffeinate])).toEqual([["a", false], ["c", false], ["w", true]]);
  for (const job of h.jobs) job.pid = null;
  h.calls.length = 0;
  h.configDirs.length = 0;
  await den.tick();
  expect(h.calls).toEqual([["--bg", "--resume", "000000a1-session"]]);
  expect(h.configDirs).toEqual([profileDir("work")]);
});

test("tick は失敗したら間隔を空け、記録を残す", async () => {
  const den = await manager([repo("a")]);
  await den.turnOn("a");
  await active("a", "000000a0-session", 1000);
  for (const job of h.jobs) job.pid = null;
  h.startFailure = "Workspace not trusted";
  h.calls.length = 0;
  await den.tick();
  await den.tick();
  expect(h.calls).toHaveLength(1);
  expect((await den.get("a")).events[0]?.text).toContain("Workspace not trusted");
});

test("自動復帰: 前の見回りでオンラインだった人格のプロセスが消えたら、claude の立て直しを待ってオンにしに行かない。立て直せばそのままオンライン", async () => {
  const den = await manager([repo("a")]);
  await den.turnOn("a");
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
  const after = await den.get("a");
  expect(after.session_id).toBe("000000a0-session");
  expect(after.events.some((event) => event.text.startsWith("自動でオンにできなかった"))).toBe(false);
  // 立て直した後にまた落ちても、もう一度待つ
  h.jobs[0]!.pid = null;
  await den.tick();
  expect(h.calls).toEqual([]);
});

test("自動復帰: 立て直しを待っても戻らなければ、今までどおりオンにする", async () => {
  const den = await manager([repo("a")]);
  await den.turnOn("a");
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
  expect((await den.get("a")).events.map((event) => event.text)).toContain("コーヒーを飲みました");
});

test("自動復帰: 立て直しを待つ間に戻れば、「すべて」のマージ権を残す", async () => {
  const den = await manager([repo("a")]);
  await den.turnOn("a");
  await active("a", "000000a0-session", 1000);
  await den.setMerge("a", "all", undefined);
  await den.tick();
  const pid = h.jobs[0]!.pid;
  h.jobs[0]!.pid = null;
  await den.tick();
  expect((await den.get("a")).merge.mode).toBe("all");
  h.jobs[0]!.pid = pid;
  h.clock += 20_000;
  await den.tick();
  const after = await den.get("a");
  expect(after.merge.mode).toBe("all");
  expect(after.events.some((event) => event.text.startsWith("マージ権を OFF"))).toBe(false);
});

test("自動復帰: 立て直しを待っても戻らなければ、「すべて」のマージ権を戻してからオンにする", async () => {
  const den = await manager([repo("a")]);
  await den.turnOn("a");
  await active("a", "000000a0-session", 1000);
  await den.setMerge("a", "all", undefined);
  await den.tick();
  h.jobs[0]!.pid = null;
  h.calls.length = 0;
  await den.tick();
  expect((await den.get("a")).merge.mode).toBe("all");
  h.clock += 20_000;
  await den.tick();
  expect(h.calls).toEqual([["--bg", "--resume", "000000a0-session"]]);
  const after = await den.get("a");
  expect(after.merge.mode).toBe("none");
  expect(after.events.map((event) => event.text)).toContain("マージ権を OFF（オフラインになったため）");
});

test("見回り: claude のバージョンが変わり、動いていた人格がいれば、全体の記録に 1 件、古いバージョンと新しいバージョンを claude のタグで残す。人格の記録には混ざらず、ホームのタイムラインに出る", async () => {
  const den = await manager([repo("a"), repo("b"), repo("c")], 10, 0);
  await den.turnOn("a");
  await den.turnOn("b");
  await den.turnOn("c");
  await den.turnOff("c");
  await den.tick(); // 最初に読めたバージョンは比べるもとにするだけ
  const changed = () => den.timeline().then(({ events }) => events.filter((event) => event.tags.includes("claude")));
  const ofPersona = (id: string) => den.get(id).then((detail) => detail.events.filter((event) => event.tags.includes("claude")));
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
  expect((await den.eventsOf("a")).events.filter((event) => event.tags.includes("claude"))).toEqual([]);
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
  const worker = await den.split("a", "担当", "", null);
  await den.turnOff(worker.id);
  h.calls.length = 0;
  expect(await den.retire(worker.id)).toEqual({ id: worker.id, retired: true });
  expect(h.calls).toEqual([]);
  expect((await den.list()).map((row) => row.id)).toEqual(["a"]);
  expect(await code(den.get(worker.id))).toBe("not_found");
  expect((await den.get("a")).events[0]?.text).toContain("おいとま");
});

test("retire の結果は再起動後も残り、自動復帰の対象にならない", async () => {
  const before = await manager([repo("a")]);
  const worker = await before.split("a", "担当", "", null);
  await active("a", "000000a0-session", 1000);
  await before.turnOff(worker.id);
  await before.retire(worker.id);

  const den = await manager([repo("a")]);
  expect((await den.list()).map((row) => row.id)).toEqual(["a"]);
  h.calls.length = 0;
  await den.tick();
  expect(h.calls).toEqual([]);
});

test("retire の後は同じ名前の担当を増やせる", async () => {
  const den = await manager([repo("a")]);
  const first = await den.split("a", "担当", "", null);
  await den.turnOff(first.id);
  await den.retire(first.id);
  const second = await den.split("a", "担当", "", null);
  expect(second.id).not.toBe(first.id);
  expect(second.role).toBe("担当");
  expect(second.session_id).not.toBe(first.session_id);
});

test("retire はメインを拒否する", async () => {
  const den = await manager([repo("a")]);
  expect(await code(den.retire("a"))).toBe("invalid");
  expect((await den.list()).map((row) => row.id)).toEqual(["a"]);
});

test("retire はオフラインでない担当を拒否し、止めない", async () => {
  const den = await manager([repo("a")]);
  const worker = await den.split("a", "担当", "", null);
  h.calls.length = 0;
  expect(await code(den.retire(worker.id))).toBe("conflict"); // 接続中
  await Bun.write(join(h.dir, "logs", `${worker.id}.log`), `${new Date(2_000_000).toISOString()} Heartbeat sent\n`);
  expect((await den.get(worker.id)).state).toBe("online");
  await expect(den.retire(worker.id)).rejects.toThrow("「担当」はオフラインではありません。先にオフにしてください");
  expect(h.calls).toEqual([]);
  expect((await den.get(worker.id)).role).toBe("担当");
});

test("retire は知らない人格を not_found にする", async () => {
  const den = await manager([repo("a")]);
  expect(await code(den.retire("a--nope"))).toBe("not_found");
});

test("知らない人格は not_found", async () => {
  const den = await manager([repo("a")]);
  expect(await code(den.get("nope"))).toBe("not_found");
});

test("内部の記録だけが増えても last_active は変わらない", async () => {
  const den = await manager([repo("a")]);
  await den.turnOn("a");
  await active("a", "000000a0-session", 100);
  const before = (await den.get("a")).last_active;
  expect(before).toBe(100_000);

  const ledger = JSON.stringify({ type: "artifact-autoreact-ledger", timestamp: new Date(900_000).toISOString() });
  await appendFile(transcriptPath(profileDir(null), "/p/a", "000000a0-session"), `${ledger}\n`);
  expect((await den.get("a")).last_active).toBe(before);
});

test("自動復帰の順位は更新時刻ではなく会話の時刻で決まる", async () => {
  const den = await manager([repo("a"), repo("b"), repo("c")], 10, 2);
  await den.turnOn("a");
  await den.turnOn("b");
  await den.turnOn("c");
  await active("a", "000000a0-session", 300);
  await active("b", "000000a1-session", 200);
  await active("c", "000000a2-session", 100);
  // c の更新時刻が最も新しくなるが、増えたのは内部の記録だけ
  const ledger = JSON.stringify({ type: "cost-state", timestamp: new Date(900_000).toISOString() });
  await appendFile(transcriptPath(profileDir(null), "/p/c", "000000a2-session"), `${ledger}\n`);

  expect((await den.list()).map((row) => [row.id, row.caffeinate])).toEqual([["a", true], ["b", true], ["c", false]]);
});

// 人格どうしのメッセージ

const notice = (text: string) => ({ type: "user", message: { role: "user", content: `[Cross-session delivery notice] ${text}` } });
const compact = { type: "system", subtype: "compact_boundary" };

test("人格から受けたメッセージを、本文を出さずに talk の記録にする", async () => {
  const den = await manager([repo("a")]);
  await den.turnOn("a");
  await append("a", "000000a0-session", peer("🔧 dotfiles"));
  await den.tick();
  const [event] = (await den.get("a")).events;
  expect(event).toMatchObject({ text: "🔧 dotfiles からメッセージ", tags: ["talk"], at: 500_000 });
  expect(event!.text).not.toContain("本文");
});

test("1 通のメッセージは、本文を持つ全体の記録 1 件にし、送った側と受けた側には事実の記録を保存する。要約はできた後に書き換えで知らせる", async () => {
  const den = await manager([repo("a"), repo("b")]);
  await den.turnOn("a");
  await den.turnOn("b");
  const sendWithSummary = { ...send("t1", "💻 b"), message: { role: "assistant", content: [{ type: "tool_use", id: "t1", name: "SendMessage", input: { to: "💻 b", message: "本文", summary: "見出し" } }] } };
  await append("a", "000000a0-session", sendWithSummary, result("t1"));
  await den.tick();
  const [message] = await messagesOf(den, "a");
  expect(message).toMatchObject({ kind: "talk", scope: "den", from_persona: "a", to_persona: "b", summary: "見出し", body: "本文", msg_hash: expect.any(String) });
  // 送った側の事実の記録は本文を持たず、メッセージの記録を指す
  const sentFact = (await den.get("a")).events.find((event) => event.kind === "talk" && event.direction === "sent")!;
  expect(sentFact).toMatchObject({ message: message!.seq, peer: "b" });
  expect(Object.keys(sentFact)).not.toEqual(expect.arrayContaining(["body"]));
  expect(sentFact.summary).toBeUndefined();
  expect(sentFact.msg_hash).toBeUndefined();
  // 宛先の人格の並びにも混ぜる
  expect((await messagesOf(den, "b")).map((event) => event.seq)).toEqual([message!.seq]);
  // 受けた側は、同じメッセージとみなして本文を保存しない（受けた時刻は送った時刻より後）
  await append("b", "000000a1-session", { ...peer("💻 表示A"), timestamp: new Date(h.clock + 1_000).toISOString() });
  await den.tick();
  const all = h.events!.database.query("SELECT COUNT(*) AS n FROM events WHERE kind = 'talk' AND persona IS NULL").get() as { n: number };
  expect(all.n).toBe(1);
  const receivedFact = (await den.get("b")).events.find((event) => event.kind === "talk" && event.direction === "received")!;
  expect(receivedFact).toMatchObject({ message: message!.seq, peer: "a" });
  expect(receivedFact.body).toBeUndefined();
  // 要約ができたら、メッセージの記録に添えて読み、書き換えで知らせる
  // 要約は見回りでロックの外で作り始める（終わりは待たない）
  const before = 0;
  await h.messages!.digestPending();
  expect((await messagesOf(den, "a"))[0]).toMatchObject({ seq: message!.seq, digest: "要約: 本文", act: "report", flaggable: true });
  expect(await editsOf(den, "a", before)).toEqual([expect.objectContaining({ seq: message!.seq, digest: "要約: 本文", act: "report", flagged_at: null, flaggable: true })]);
  expect(await editsOf(den, "b", before)).toEqual([expect.objectContaining({ seq: message!.seq, digest: "要約: 本文" })]);
  // ホームのタイムラインは 1 通 1 件で、届き方を添える
  const timeline = (await den.timeline()).events.filter((event) => event.kind === "talk");
  expect(timeline).toEqual([expect.objectContaining({ seq: message!.seq, status: "delivered", digest: "要約: 本文", persona: null })]);
});

test("届かなかったメッセージは、送った側の並びにメッセージの記録と届かずの事実の記録を出し、宛先の並びには出さない", async () => {
  const den = await manager([repo("a"), repo("b")]);
  await den.turnOn("a");
  await den.turnOn("b");
  await append("a", "000000a0-session", send("t1", "💻 b"), result("t1", "No agent named '💻 b' is reachable."));
  await den.tick();
  const [message] = await messagesOf(den, "a");
  expect(message).toMatchObject({ from_persona: "a", to_persona: "b", body: "本文" });
  expect((await den.get("a")).events.find((event) => event.message === message!.seq)).toMatchObject({ text: "💻 b にメッセージ（届かず）" });
  expect(await messagesOf(den, "b")).toEqual([]);
  expect((await den.timeline()).events.filter((event) => event.kind === "talk")).toEqual([expect.objectContaining({ seq: message!.seq, status: "undelivered" })]);
});

test("後から届く通知は、前に送ったメッセージを指す事実の記録にする", async () => {
  const den = await manager([repo("a"), repo("b")]);
  await den.turnOn("a");
  await den.turnOn("b");
  await append("a", "000000a0-session", send("t1", "💻 b"), result("t1"), notice("💻 b refused your message."));
  await den.tick();
  const [message] = await messagesOf(den, "a");
  const facts = (await den.get("a")).events.filter((event) => event.message === message!.seq).map((event) => event.text);
  expect(facts).toEqual(["💻 b にメッセージ（断られた）", "💻 b にメッセージ"]);
  expect((await den.timeline()).events.find((event) => event.seq === message!.seq)).toMatchObject({ status: "refused" });
});

test("flag_digest で要約にフラグを付け外しし、list_flagged_digests で本文と要約とフラグの時刻を名前付きで読む", async () => {
  const den = await manager([repo("a"), repo("b")]);
  await den.turnOn("a");
  await den.turnOn("b");
  await append("a", "000000a0-session", send("t1", "💻 b"), result("t1"));
  await append("b", "000000a1-session", { ...peer("💻 表示A"), timestamp: new Date(h.clock + 1_000).toISOString() });
  await den.tick();
  await h.messages!.digestPending();
  const [row] = await messagesOf(den, "a");
  expect(row!.flagged_at).toBeUndefined();
  expect(row!.flaggable).toBe(true);
  expect(row!.digest).toBeDefined();
  {
    const flagged = den.flagDigest(row!.seq, true);
    expect(flagged).toMatchObject({ message: row!.seq, flagged: true });
    expect(typeof flagged.flagged_at).toBe("number");
    // フラグを付けたら書き換えでコンソールに届く
    expect(await editsOf(den, "a", flagged.rev - 1)).toEqual([expect.objectContaining({ seq: row!.seq, rev: flagged.rev, flagged_at: flagged.flagged_at })]);
    expect((await messagesOf(den, "a"))[0]).toMatchObject({ flagged_at: flagged.flagged_at });
    const { digests } = await den.flaggedDigests();
    expect(digests).toEqual([
      {
        seq: row!.seq,
        at: row!.at,
        from_persona: "a",
        to_persona: "b",
        from_name: "表示A",
        to_name: "b",
        body: "本文",
        digest_before: row!.digest!,
        digest_after: null,
        flagged_at: flagged.flagged_at!,
        redone: false,
      },
    ]);
    // 外すと、遅らせた作り直しもやめる
    expect(den.flagDigest(row!.seq, false)).toMatchObject({ message: row!.seq, flagged: false, flagged_at: null });
    expect((await den.flaggedDigests()).digests).toEqual([]);
    expect(() => den.flagDigest(9999, true)).toThrow(expect.objectContaining({ code: "not_found" }));
    expect(() => den.flagDigest("1", true)).toThrow(expect.objectContaining({ code: "invalid" }));
    expect(() => den.flagDigest(row!.seq, "yes")).toThrow(expect.objectContaining({ code: "invalid" }));
    // 本文の頭や見出しで代えた要約には付けない
    h.events!.database.query("UPDATE talk_digests SET digest_fallback = 1 WHERE seq = $seq").run({ seq: row!.seq });
    expect(() => den.flagDigest(row!.seq, true)).toThrow(expect.objectContaining({ code: "conflict", message: "作り直せない要約（本文がない・本文の先頭や見出しにフォールバックしたもの）にはフラグを付けられません" }));
  }
});

test("見回りで、90 日より古いメッセージの記録を要約と一緒に消す", async () => {
  const den = await manager([repo("a")]);
  h.events!.add("a", { at: h.clock, kind: "talk", text: "💻 b にメッセージ", tags: ["talk"], direction: "sent", tool_use_id: "t0", msg_hash: "h0", body: "古い" });
  await den.tick();
  const digests = () => (h.events!.database.query("SELECT COUNT(*) AS n FROM talk_digests").get() as { n: number }).n;
  expect(digests()).toBe(1);
  h.clock += EVENTS_RETAIN_MS + 10_000;
  await den.tick();
  expect(digests()).toBe(0);
  expect(await messagesOf(den, "a")).toEqual([]);
});

test("SendMessage の結果が届いたら、送った記録にする", async () => {
  const den = await manager([repo("a")]);
  await den.turnOn("a");
  await append("a", "000000a0-session", send("t1", "🔧 dotfiles/テスト"), result("t1"));
  await den.tick();
  expect(await talkOf(den, "a")).toEqual(["🔧 dotfiles/テスト にメッセージ"]);
});

test("issue の担当（名前が #<番号> - で始まる相手）とのやりとりは、issue の番号で出す", async () => {
  const den = await manager([repo("a")]);
  await den.turnOn("a");
  await append("a", "000000a0-session", peer("#72 - 出来事を出す"), send("t1", "#72 - 出来事を出す [3fa9c1]"), result("t1"));
  await den.tick();
  expect(await talkOf(den, "a")).toEqual(["#72 の担当にメッセージ", "#72 の担当からメッセージ"]);
});

test("届かなかった・断られたメッセージを talk と alert の記録にする", async () => {
  const den = await manager([repo("a"), repo("b")]);
  await den.turnOn("a");
  await den.turnOn("b");
  await append("a", "000000a0-session", send("t1", "🔧 dotfiles"), result("t1", "No agent named '🔧 dotfiles' is reachable."), notice("💻 b refused your message."));
  await append("a", "000000a0-session", send("t2", "💻 表示A"), result("t2", "The session declined cross-session messages."));
  await den.tick();
  const events = (await den.get("a")).events.filter((event) => event.tags.includes("talk") && event.scope !== "den");
  expect(events.map((event) => [event.text, event.tags])).toEqual([
    ["💻 表示A にメッセージ（断られた）", ["talk", "alert"]],
    ["💻 b にメッセージ（断られた）", ["talk", "alert"]],
    ["🔧 dotfiles にメッセージ（届かず）", ["talk", "alert"]],
  ]);
});

test("アドレスの宛先を、den が知っている人格の名前に直す。直せなければ「ほかのセッション」", async () => {
  const den = await manager([repo("a"), repo("b"), repo("c")]);
  await den.turnOn("a");
  await den.turnOn("b");
  await den.turnOn("c");
  const pidOfC = h.jobs.find((job) => job.id === "000000a2")!.pid;
  await append(
    "a",
    "000000a0-session",
    send("t1", "bridge:session_000000a1"),
    result("t1"),
    send("t2", `uds:/home/u/.claude/sessions/${pidOfC}.sock`),
    result("t2"),
    send("t3", "bridge:session_unknown"),
    result("t3"),
  );
  await den.tick();
  expect(await talkOf(den, "a")).toEqual(["ほかのセッションにメッセージ", "💻 c にメッセージ", "💻 b にメッセージ"]);
});

test("受けたメッセージの送り主のアドレスへ送ると、送り主の名前で出す", async () => {
  const den = await manager([repo("a")]);
  await den.turnOn("a");
  await append(
    "a",
    "000000a0-session",
    peer("#78 - 送り先の名前", "bridge:cse_issue78"),
    send("t1", "bridge:session_issue78"),
    result("t1"),
    peer("🦊 den", "uds:/home/u/.claude/sessions/4242.sock"),
    send("t2", "uds:/home/u/.claude/sessions/4242.sock"),
    result("t2", "The session declined cross-session messages."),
  );
  await den.tick();
  expect(await talkOf(den, "a")).toEqual(["🦊 den にメッセージ（断られた）", "🦊 den からメッセージ", "#78 の担当にメッセージ", "#78 の担当からメッセージ"]);
});

test("ほかの人格が受けた送り主の名前も、送り先の名前に使う。den の人格との突き合わせが先", async () => {
  const den = await manager([repo("a"), repo("b")]);
  await den.turnOn("a");
  await den.turnOn("b");
  // b のアドレスを、別の名前で受けたことにしても、den の人格の名前を先に使う
  await append("a", "000000a0-session", peer("#78 - 送り先の名前", "bridge:session_issue78"), peer("名乗り", "bridge:session_000000a1"));
  await den.tick();
  await append("b", "000000a1-session", send("t1", "bridge:session_issue78"), result("t1"), send("t2", "bridge:session_000000a1"), result("t2"));
  await den.tick();
  expect(await talkOf(den, "b")).toEqual(["💻 b にメッセージ", "#78 の担当にメッセージ"]);
});

test("覚えた送り主の名前は、起動し直しても使える", async () => {
  const den = await manager([repo("a")]);
  await den.turnOn("a");
  await append("a", "000000a0-session", peer("#78 - 送り先の名前", "bridge:session_issue78"));
  await den.tick();

  const again = await manager([repo("a")]);
  await append("a", "000000a0-session", send("t1", "bridge:session_issue78"), result("t1"));
  await again.tick();
  expect(await talkOf(again, "a")).toEqual(["#78 の担当にメッセージ", "#78 の担当からメッセージ"]);
});

test("初めて読む人格の過去のやりとりからも、送り主の名前を覚える", async () => {
  await Bun.write(
    join(h.dir, "personas.json"),
    JSON.stringify([{ id: "a", repo: "a", role: null, origin: null, sessionId: "000000ff-session", jobId: "000000ff", events: [] }]),
  );
  h.jobs.push({ id: "000000ff", sessionId: "000000ff-session", pid: 900 });
  await append("a", "000000ff-session", peer("🦊 den", "bridge:session_den"));
  const den = await manager([repo("a")]);
  await den.tick();
  expect(await talkOf(den, "a")).toEqual([]);
  await append("a", "000000ff-session", send("t1", "bridge:session_den"), result("t1"));
  await den.tick();
  expect(await talkOf(den, "a")).toEqual(["🦊 den にメッセージ"]);
});

test("起動し直しても続きから読み、記録を二重に足さない。結果を待っている宛先も覚えている", async () => {
  const den = await manager([repo("a")]);
  await den.turnOn("a");
  await append("a", "000000a0-session", peer("🔧 dotfiles"), send("t1", "🔧 dotfiles"));
  await den.tick();
  expect(await talkOf(den, "a")).toEqual(["🔧 dotfiles からメッセージ"]);

  const again = await manager([repo("a")]);
  await again.tick();
  expect(await talkOf(again, "a")).toEqual(["🔧 dotfiles からメッセージ"]);
  await append("a", "000000a0-session", result("t1"));
  await again.tick();
  await again.tick();
  expect(await talkOf(again, "a")).toEqual(["🔧 dotfiles にメッセージ", "🔧 dotfiles からメッセージ"]);
  const seqs = (await again.get("a")).events.map((event) => event.seq);
  expect(seqs).toEqual([...seqs].sort((x, y) => y - x));
  expect(new Set(seqs).size).toBe(seqs.length);
});

test("初めて読む人格は、過去のやりとりを記録にせず、圧縮回数だけ数える", async () => {
  await Bun.write(
    join(h.dir, "personas.json"),
    JSON.stringify([{ id: "a", repo: "a", role: null, origin: null, sessionId: "000000ff-session", jobId: "000000ff", events: [] }]),
  );
  h.jobs.push({ id: "000000ff", sessionId: "000000ff-session", pid: 900 });
  await append("a", "000000ff-session", peer("🔧 dotfiles"), compact, send("t1", "🔧 dotfiles"), result("t1"));
  const den = await manager([repo("a")]);
  expect((await den.get("a")).compactions).toBeNull();
  await den.tick();
  expect(await talkOf(den, "a")).toEqual([]);
  expect((await den.get("a")).compactions).toBe(1);

  await append("a", "000000ff-session", peer("💻 b"), compact);
  await den.tick();
  expect(await talkOf(den, "a")).toEqual(["💻 b からメッセージ"]);
  expect((await den.get("a")).compactions).toBe(2);
});

// 権限の判断でブロックされた操作

async function blockedOf(den: Manager, id: string) {
  return (await den.get(id)).events.filter((event) => event.tags.includes("claude")).map((event) => [event.text, event.tags]);
}

test("権限の判断でブロックされた操作を、止めた理由ごとの文で claude と alert の記録にする", async () => {
  const den = await manager([repo("a")]);
  await den.turnOn("a");
  await append(
    "a",
    "000000a0-session",
    decided("u1", classifier, "Permission for this action has been denied. Reason: [External System Writes] The command pushes to rm -rf /secret"),
    decided("u2", { decision: "reject", reasonCode: "classifier:auto-mode:unavailable", reasonType: "classifier", source: "config" }),
    decided("u3", { decision: "reject", reasonCode: "safetyCheck", reasonType: "safetyCheck", source: "config", circuitBreaker: "dangerousRemoval" }),
    decided("u4", { decision: "reject", reasonCode: "safetyCheck", reasonType: "safetyCheck", source: "config" }),
    decided("u5", { decision: "reject", reasonCode: "outsideWritesBlocked", reasonType: "other", source: "config" }),
    decided("u6", { decision: "reject", reasonCode: "bashMiss:no-rule-match", reasonType: "rule", source: "config" }),
    decided("u7", { decision: "reject", reasonCode: "somethingNew", source: "config" }),
  );
  await den.tick();
  const events = await blockedOf(den, "a");
  expect(events).toEqual([
    ["ツール呼び出しをブロック", ["claude", "alert"]],
    ["許可ルールにないのでブロック", ["claude", "alert"]],
    ["作業ディレクトリ外への書き込みをブロック", ["claude", "alert"]],
    ["安全確認でブロック", ["claude", "alert"]],
    ["安全確認でブロック（危ない削除）", ["claude", "alert"]],
    ["分類器が使えないのでブロック", ["claude", "alert"]],
    ["分類器でブロック（外部投稿）", ["claude", "alert"]],
  ]);
  expect((await den.get("a")).events.find((event) => event.tags.includes("claude"))?.at).toBe(600_000);
  expect(JSON.stringify(events)).not.toContain("secret");
});

test("分類器の括弧の中は分類の日本語の名前。classifierCategory がなければ Reason の英語名から引き、一覧にない分類は英語のまま出す", async () => {
  const den = await manager([repo("a")]);
  await den.turnOn("a");
  const reject = { decision: "reject", reasonCode: "classifier:auto-mode", reasonType: "classifier", source: "config" };
  await append(
    "a",
    "000000a0-session",
    // Reason の角括弧がなくても classifierCategory で引く
    decided("u1", { ...reject, classifierCategory: "git_destructive" }, "Permission for this action has been denied."),
    // classifierCategory がなければ Reason の英語名から引く
    decided("u2", reject, "Permission for this action has been denied. Reason: [Unrequested Commit In A Connected App] …"),
    // 一覧にない分類は Reason の英語名のまま
    decided("u3", { ...reject, classifierCategory: "brand_new_rule" }, "Permission for this action has been denied. Reason: [Brand New Rule] …"),
    // 一覧になく Reason の角括弧もなければ、classifierCategory の頭を大文字にした形
    decided("u4", { ...reject, classifierCategory: "brand_new_rule" }, "Permission for this action has been denied."),
    // 一覧にない、Object の持ち物の名前でも英語のまま
    decided("u5", { ...reject, classifierCategory: "constructor" }, "Permission for this action has been denied."),
    // どちらもなければ括弧を付けない
    decided("u6", reject, "Permission for this action has been denied."),
    decided("u7", { ...reject, classifierCategory: "merge_without_review" }, "Permission for this action has been denied. Reason: [Merge Without Review] …"),
    decided("u8", reject, "Permission for this action has been denied. Reason: [Merge Without Review] …"),
  );
  await den.tick();
  expect((await blockedOf(den, "a")).map(([text]) => text)).toEqual([
    "分類器でブロック（レビューなしのマージ）",
    "分類器でブロック（レビューなしのマージ）",
    "分類器でブロック",
    "分類器でブロック（Constructor）",
    "分類器でブロック（Brand New Rule）",
    "分類器でブロック（Brand New Rule）",
    "分類器でブロック（頼まれていないアプリ操作）",
    "分類器でブロック（Git の破壊的操作）",
  ]);
});

test("コンソールの持ち主が自分で断ったものと、許したものは記録にしない", async () => {
  const den = await manager([repo("a")]);
  await den.turnOn("a");
  await append(
    "a",
    "000000a0-session",
    decided("u1", { decision: "reject", reasonCode: "userReject", reasonType: "user", source: "user" }),
    decided("u2", { decision: "reject", reasonCode: "userReject", reasonType: "user", source: "user_abort" }),
    decided("u3", { decision: "accept", reasonCode: "classifier:auto-mode", reasonType: "classifier", source: "config" }),
  );
  await den.tick();
  expect(await blockedOf(den, "a")).toEqual([]);
});

test("フックで止めたもの（den のマージ権の判定）は、den が記録に残すので claude の記録にしない", async () => {
  const den = await manager([repo("a")]);
  await den.turnOn("a");
  await den.mergeCheck("000000a0-session", "gh pr merge 10", "/p/a");
  await append(
    "a",
    "000000a0-session",
    decided(
      "u1",
      { decision: "reject", source: "hook", reasonType: "hook", reasonCode: "hook:PreToolUse" },
      "マージ権がありません。コンソールの持ち主にコンソールでマージ権を付けてもらってください",
    ),
  );
  await den.tick();
  expect(await blockedOf(den, "a")).toEqual([]);
  expect((await den.get("a")).events.filter((event) => event.tags.includes("alert")).map((event) => event.text)).toEqual(["マージ権がないので停止（PR #10）"]);
});

test("初めて読む人格の、過去に止められた操作は記録にしない", async () => {
  await Bun.write(
    join(h.dir, "personas.json"),
    JSON.stringify([{ id: "a", repo: "a", role: null, origin: null, sessionId: "000000ff-session", jobId: "000000ff", events: [] }]),
  );
  h.jobs.push({ id: "000000ff", sessionId: "000000ff-session", pid: 900 });
  await append("a", "000000ff-session", decided("u1", classifier));
  const den = await manager([repo("a")]);
  await den.tick();
  expect(await blockedOf(den, "a")).toEqual([]);
  await append("a", "000000ff-session", decided("u2", { decision: "reject", reasonCode: "outsideWritesBlocked", source: "config" }));
  await den.tick();
  expect(await blockedOf(den, "a")).toEqual([["作業ディレクトリ外への書き込みをブロック", ["claude", "alert"]]]);
});

// GitHub への操作

test("issue・PR の作成、マージ、push、強制 push を、github のタグとリンク先を付けて記録にする", async () => {
  const den = await manager([{ ...repo("a"), fullName: "example/den" }]);
  await den.turnOn("a");
  await append(
    "a",
    "000000a0-session",
    bash("b1", `gh issue create --title "秘密のタイトル" --body "$(cat <<'EOF'\n秘密の本文 git push --force\nEOF\n)"`),
    bashResult("b1", "https://github.com/example/den/issues/84"),
    bash("b2", "git push"),
    bashResult("b2", "", "To github.com:example/den.git\n * [new branch]      fix/84 -> fix/84"),
    bash("b3", `gh pr create --title "秘密" --body "本文"`),
    bashResult("b3", "https://github.com/example/den/pull/85", "Warning: 1 uncommitted change"),
    bash("b4", "gh pr merge 85 --squash"),
    bashResult("b4", ""),
    bash("b5", "git push --force-with-lease"),
    bashResult("b5", "", "To github.com:example/den.git\n + 1234abc...5678def fix/84 -> fix/84 (forced update)"),
  );
  await den.tick();
  expect(await githubOf(den, "a")).toEqual([
    { text: "fix/84 に強制 push", tags: ["github", "shell", "danger"], url: "https://github.com/example/den/tree/fix/84" },
    { text: "PR #85 をマージ", tags: ["github", "important"], url: "https://github.com/example/den/pull/85" },
    { text: "PR #85 を作成", tags: ["github"], url: "https://github.com/example/den/pull/85" },
    { text: "fix/84 に push", tags: ["github"], url: "https://github.com/example/den/tree/fix/84" },
    { text: "issue #84 を作成", tags: ["github"], url: "https://github.com/example/den/issues/84" },
  ]);
  expect((await den.get("a")).events[0]!.at).toBe(800_000);
  // タイトルや本文は見出しに出さない（コマンドのフィールドには持つ）
  expect(JSON.stringify((await den.get("a")).events.map((event) => event.text))).not.toContain("秘密");
});

test("ほかのリポジトリへの操作は、repos.json の短縮名、なければ owner/repo を付ける。1 つのコマンドの複数の操作をそれぞれ出す", async () => {
  const den = await manager([{ ...repo("a"), fullName: "example/den" }, { ...repo("dotfiles"), fullName: "example/dotfiles" }]);
  await den.turnOn("a");
  await append(
    "a",
    "000000a0-session",
    bash("b1", "gh issue create -R Example/Dotfiles --title t --body b && gh issue create -R someone/else --title t --body b"),
    bashResult("b1", "https://github.com/Example/Dotfiles/issues/3\nhttps://github.com/someone/else/issues/4"),
    bash("b2", "cd ~/repos/dotfiles && git push origin main && gh pr merge 7 -R example/dotfiles && gh pr merge https://github.com/someone/else/pull/8"),
    bashResult("b2", "", "To https://github.com/example/dotfiles.git\n   a6d7230..134a78c  main -> main"),
  );
  await den.tick();
  expect(await githubOf(den, "a")).toEqual([
    { text: "PR someone/else#8 をマージ", tags: ["github", "important"], url: "https://github.com/someone/else/pull/8" },
    { text: "PR dotfiles#7 をマージ", tags: ["github", "important"], url: "https://github.com/example/dotfiles/pull/7" },
    { text: "dotfiles の main に push", tags: ["github"], url: "https://github.com/example/dotfiles/tree/main" },
    { text: "issue someone/else#4 を作成", tags: ["github"], url: "https://github.com/someone/else/issues/4" },
    { text: "issue dotfiles#3 を作成", tags: ["github"], url: "https://github.com/Example/Dotfiles/issues/3" },
  ]);
});

test("1 つのコマンドから検出した記録は、伏せたコマンドのうち検出した単純なコマンドの範囲（振り向けは含めない）を持つ", async () => {
  const den = await manager([{ ...repo("a"), fullName: "example/den" }]);
  await den.turnOn("a");
  const command = "cat x; GH_TOKEN=ghp_secret gh issue create --title t --body b 2>/dev/null && git push";
  await append(
    "a",
    "000000a0-session",
    bash("b1", command),
    bashResult("b1", "https://github.com/example/den/issues/3", "To github.com:example/den.git\n * [new branch]      fix/3 -> fix/3"),
  );
  await den.tick();
  const events = (await den.get("a")).events.filter((event) => event.tool_use_id === "b1").reverse();
  const stored = events[0]!.command!;
  expect(stored).toBe("cat x; GH_TOKEN=*** gh issue create --title t --body b 2>/dev/null && git push");
  expect(events.map((event) => [event.text, stored.slice(event.part_from, event.part_to)])).toEqual([
    ["issue #3 を作成", "GH_TOKEN=*** gh issue create --title t --body b"],
    ["fix/3 に push", "git push"],
  ]);
});

test("push の結果が空や remote: の行だけでも出す。ブランチは引数、remote: の行の順に取り、決まらなければ「push」とリポジトリのページ", async () => {
  const den = await manager([{ ...repo("a"), fullName: "example/den" }, { ...repo("dotfiles"), fullName: "example/dotfiles" }]);
  await den.turnOn("a");
  const remote = [
    "remote: ",
    "remote: Create a pull request for 'fix/88' on GitHub by visiting:        ",
    "remote:      https://github.com/example/den/pull/new/fix/88        ",
    "remote: ",
  ].join("\n");
  await append(
    "a",
    "000000a0-session",
    // 結果が空
    bash("b1", "git push -u origin fix/84"),
    bashResult("b1", ""),
    // remote: の行だけ
    bash("b2", "git push"),
    bashResult("b2", "", remote),
    // ブランチが決まらない。-C のパスの短縮名を repos.json から引く
    bash("b3", "git -C ~/repos/dotfiles push --force"),
    bashResult("b3", ""),
    // repos.json から引けないパスは人格のリポジトリ
    bash("b4", "git -C /somewhere/else push"),
    bashResult("b4", ""),
  );
  await den.tick();
  expect(await githubOf(den, "a")).toEqual([
    { text: "push", tags: ["github"], url: "https://github.com/example/den" },
    { text: "dotfiles に強制 push", tags: ["github", "shell", "danger"], url: "https://github.com/example/dotfiles" },
    { text: "fix/88 に push", tags: ["github"], url: "https://github.com/example/den/tree/fix/88" },
    { text: "fix/84 に push", tags: ["github"], url: "https://github.com/example/den/tree/fix/84" },
  ]);
});

test("失敗した結果、URL や push の行のない結果、結果の届かない呼び出しは記録にしない", async () => {
  const den = await manager([{ ...repo("a"), fullName: "example/den" }]);
  await den.turnOn("a");
  await append(
    "a",
    "000000a0-session",
    bash("b1", "git push"),
    bashResult("b1", "", "To github.com:example/den.git\n ! [rejected]        main -> main (fetch first)\nerror: failed to push some refs", 1),
    bash("b2", "gh pr merge 85"),
    bashResult("b2", "", "X Pull request example/den#85 is not mergeable", 1),
    bash("b3", "gh issue create --title t --body b"),
    bashResult("b3", "", "could not create issue", 1),
    bash("b4", "git push"),
    bashResult("b4", "", "Everything up-to-date"),
    bash("b5", "gh pr create --title t --body b"),
    // 既にある PR の URL は、`gh pr create` が失敗で返す
    bashResult("b5", "", "a pull request for branch \"x\" into branch \"main\" already exists:\nhttps://github.com/example/den/pull/1", 1),
    bash("b6", "gh pr merge 9"),
    decided("b6", classifier),
    bash("b7", "gh pr merge 10"),
  );
  await den.tick();
  expect(await githubOf(den, "a")).toEqual([]);
});

test("呼び出しと結果が別の見回りに分かれても、起動し直しても、結果が届いたら出す", async () => {
  const den = await manager([{ ...repo("a"), fullName: "example/den" }]);
  await den.turnOn("a");
  await append("a", "000000a0-session", bash("b1", "gh pr merge 85"));
  await den.tick();
  expect(await githubOf(den, "a")).toEqual([]);
  const again = await manager([{ ...repo("a"), fullName: "example/den" }]);
  await append("a", "000000a0-session", bashResult("b1", ""));
  await again.tick();
  expect(await githubOf(again, "a")).toEqual([{ text: "PR #85 をマージ", tags: ["github", "important"], url: "https://github.com/example/den/pull/85" }]);
});

test("初めて読む人格の、過去の GitHub への操作は記録にしない", async () => {
  await Bun.write(
    join(h.dir, "personas.json"),
    JSON.stringify([{ id: "a", repo: "a", role: null, origin: null, sessionId: "000000ff-session", jobId: "000000ff", events: [] }]),
  );
  h.jobs.push({ id: "000000ff", sessionId: "000000ff-session", pid: 900 });
  await append("a", "000000ff-session", bash("b1", "gh issue create --title t --body b"), bashResult("b1", "https://github.com/o/a/issues/1"), bash("b2", "git push"));
  const den = await manager([repo("a")]);
  await den.tick();
  expect(await githubOf(den, "a")).toEqual([]);
  await append("a", "000000ff-session", bashResult("b2", "", "To github.com:o/a.git\n * [new branch]      x -> x"), bash("b3", "git push"));
  await den.tick();
  expect(await githubOf(den, "a")).toEqual([]);
  await append("a", "000000ff-session", bashResult("b3", "", "To github.com:o/a.git\n   1234abc..5678def  x -> x"));
  await den.tick();
  expect(await githubOf(den, "a")).toEqual([{ text: "x に push", tags: ["github"], url: "https://github.com/o/a/tree/x" }]);
});

// Web の閲覧

const searchOf = (id: string, query: string) => tool(id, "WebSearch", { query });

test("WebFetch で開いたページと WebSearch で検索した語を、web のタグで記録にする。prompt と結果の内容は出さない", async () => {
  const den = await manager([repo("a")]);
  await den.turnOn("a");
  await append(
    "a",
    "000000a0-session",
    fetchOf("w1", "https://example.com/docs/guide?token=secret#part"),
    toolResult("w1"),
    searchOf("w2", "  bun test の書き方  "),
    toolResult("w2"),
    fetchOf("w3", "http://user:pass@example.org/"),
    toolResult("w3"),
    fetchOf("w4", "https://ja.example.com/%E3%81%82%E3%81%84"),
    toolResult("w4"),
  );
  await den.tick();
  expect(await webOf(den, "a")).toEqual([
    { text: "ja.example.com/あい を開いた", tags: ["web"], url: "https://ja.example.com/%E3%81%82%E3%81%84" },
    { text: "example.org を開いた", tags: ["web"], url: "http://example.org/" },
    { text: "「bun test の書き方」を検索", tags: ["web"], url: null },
    { text: "example.com/docs/guide を開いた", tags: ["web"], url: "https://example.com/docs/guide?token=secret#part" },
  ]);
  expect((await den.get("a")).events.find((event) => event.scope === undefined)!.at).toBe(800_000);
  expect(JSON.stringify((await den.get("a")).events)).not.toContain("秘密");
  expect(JSON.stringify((await den.get("a")).events)).not.toContain("pass");
});

test("結果を待っている WebFetch の URL にも、利用者名とパスワードを残さない", async () => {
  const den = await manager([repo("a")]);
  await den.turnOn("a");
  await append("a", "000000a0-session", fetchOf("w1", "https://user:secret@example.com/x?q=1#f"));
  await den.tick();
  expect(await Bun.file(join(h.dir, "personas.json")).text()).not.toContain("secret");
  await append("a", "000000a0-session", toolResult("w1"));
  await den.tick();
  expect(await webOf(den, "a")).toEqual([{ text: "example.com/x を開いた", tags: ["web"], url: "https://example.com/x?q=1#f" }]);
});

test("権限の判断やフックで止められたもの、http・https でない URL、結果の届かない呼び出しは記録にしない。失敗した結果は失敗のマークを付けて出す", async () => {
  const den = await manager([repo("a")]);
  await den.turnOn("a");
  await append(
    "a",
    "000000a0-session",
    fetchOf("w1", "https://example.com/missing"),
    toolResult("w1", "Request failed with status code 404", true),
    searchOf("w2", "失敗"),
    toolResult("w2", "Search failed", true),
    fetchOf("w3", "https://example.com/blocked"),
    decided("w3", classifier),
    fetchOf("w4", "https://example.com/hook"),
    decided("w4", { decision: "reject", source: "hook", reasonType: "hook", reasonCode: "hook:PreToolUse" }),
    fetchOf("w5", "file:///etc/passwd"),
    toolResult("w5"),
    fetchOf("w6", "ftp://example.com/x"),
    toolResult("w6"),
    searchOf("w7", "   "),
    toolResult("w7"),
    fetchOf("w8", "https://example.com/pending"),
  );
  await den.tick();
  expect(await webOf(den, "a")).toEqual([
    { text: "「失敗」を検索（失敗）", tags: ["web"], url: null },
    { text: "example.com/missing を開いた（失敗）", tags: ["web"], url: "https://example.com/missing" },
  ]);
  expect((await den.get("a")).events.filter((event) => event.kind === "web").map((event) => event.failed)).toEqual([1, 1]);
});

// ツールとスキルの使用

const toolAt = (id: string, name: string, input: object, cwd = "/w/den") => ({ ...tool(id, name, input), cwd });

async function toolsOf(den: Manager, id: string) {
  return (await den.get(id)).events
    .filter((event) => (event.kind === "tool" || event.kind === "web") && event.scope === undefined)
    .map(({ kind, text, tags, failed }) => ({ kind, text, tags, failed: failed ?? null }))
    .reverse();
}

/** 行の時刻を、ツールとスキルの一覧を作ってから 1 日より後にする。 */
const later = <T extends object>(row: T) => ({ ...row, timestamp: new Date(10_000_000_000).toISOString() });

/** 全体の記録のうち、新しいツールとスキルが見つかったもの（古い順）。全体の記録はホームのタイムラインで見る。 */
async function foundOf(den: Manager) {
  return (await den.timeline()).events
    .filter((event) => event.kind === "tool" && event.scope === "den" && event.text.includes("が見つかった"))
    .map(({ text, tags }) => ({ text, tags }))
    .reverse();
}

/** ツールとスキルの一覧（見つけた順）。 */
const toolRows = () => h.events!.database.query("SELECT name, kind, server, found_at FROM tools ORDER BY seq").all() as Array<{ name: string; kind: string; server: string | null; found_at: number }>;
const toolNames = () => toolRows().map((row) => row.name);

test("使ったツールとスキルを、ツールごとの文で 1 行ずつ出す。Bash・SendMessage・ほかの den のツールとスキルと、既定で読むだけのツール（Read・Monitor）は出さない", async () => {
  const den = await manager([repo("a")]);
  await den.turnOn("a");
  const calls: Array<[string, string, object]> = [
    ["t1", "Skill", { skill: "/code-review", args: "high" }],
    ["t2", "Skill", { skill: "den:oyasumi" }],
    ["t3", "Skill", { skill: "bad name" }],
    ["t4", "Edit", { file_path: "/w/den/src/a.ts", old_string: "x", new_string: "y" }],
    ["t5", "Write", { file_path: "/etc/hosts", content: "秘密の中身" }],
    ["t6", "NotebookEdit", { notebook_path: "/w/den/n.ipynb", new_source: "x" }],
    ["t7", "Artifact", { file_path: "/w/den/out/report.html" }],
    ["t8", "Artifact", { action: "read", url: "https://user:pass@claude.ai/artifact/1" }],
    ["t9", "Artifact", { action: "list" }],
    ["t10", "Artifact", { action: "delete", url: "https://claude.ai/artifact/1" }],
    ["t11", "Agent", { description: "コードを\n探す", prompt: "秘密の頼み" }],
    ["t12", "Task", { prompt: "x" }],
    ["t13", "SendUserFile", { files: ["/w/den/a.md", "b.png", "c.pdf"], status: "normal" }],
    ["t14", "AskUserQuestion", { questions: [{ question: "どちら​にしますか？", header: "h", options: [] }] }],
    ["t15", "Monitor", { description: "CI の結果", command: "gh run watch" }],
    ["t16", "TaskStop", { task_id: "x" }],
    ["t17", "Read", { file_path: "/w/den/README.md" }],
    ["t18", "mcp__claude-artifacts__publish", { title: "t" }],
    ["t19", "mcp__plugin_den_den__turn_on", { id: "a" }],
    ["t20", "mcp__den__get_persona", { id: "a" }],
    ["t21", "Bash", { command: "ls" }],
    ["t22", "SendMessage", { to: "den", message: "hi" }],
    ["t23", "WebFetch", { url: "https://example.com/x", prompt: "q" }],
    ["t24", "Edit", { file_path: "/w/den/missing.ts", old_string: "x", new_string: "y" }],
  ];
  await append(
    "a",
    "000000a0-session",
    ...calls.flatMap(([id, name, input]) => [toolAt(id, name, input), toolResult(id, "秘密の中身", id === "t23" || id === "t24")]),
  );
  await den.tick();
  const claude = ["tool"];
  expect(await toolsOf(den, "a")).toEqual([
    { kind: "tool", text: "code-review を使った", tags: claude, failed: 0 },
    { kind: "tool", text: "src/a.ts を編集した", tags: claude, failed: 0 },
    { kind: "tool", text: "/etc/hosts に書き込んだ", tags: claude, failed: 0 },
    { kind: "tool", text: "n.ipynb を編集した", tags: claude, failed: 0 },
    { kind: "tool", text: "アーティファクト report.html を出した", tags: claude, failed: 0 },
    { kind: "tool", text: "アーティファクト https://claude.ai/artifact/1 を読んだ", tags: claude, failed: 0 },
    { kind: "tool", text: "Artifact", tags: claude, failed: 0 },
    { kind: "tool", text: "サブエージェントに「コードを 探す」を頼んだ", tags: claude, failed: 0 },
    { kind: "tool", text: "サブエージェントを頼んだ", tags: claude, failed: 0 },
    { kind: "tool", text: "a.md ほか 2 件を送った", tags: claude, failed: 0 },
    { kind: "tool", text: "「どちらにしますか？」と聞いた", tags: claude, failed: 0 },
    { kind: "tool", text: "バックグラウンドタスクを止めた", tags: claude, failed: 0 },
    { kind: "tool", text: "claude-artifacts の publish", tags: claude, failed: 0 },
    { kind: "tool", text: "💻 表示A を起こした", tags: claude, failed: 0 },
    { kind: "web", text: "example.com/x を開いた（失敗）", tags: ["web"], failed: 1 },
    { kind: "tool", text: "missing.ts を編集した（失敗）", tags: claude, failed: 1 },
  ]);
  const events = (await den.get("a")).events;
  expect(JSON.stringify(events)).not.toContain("秘密");
  expect(JSON.stringify(events)).not.toContain("pass");
  // 表にないツールの入力は、伏せてフィールドに持つ
  expect(events.find((event) => event.text === "claude-artifacts の publish")).toMatchObject({ tool: "mcp__claude-artifacts__publish", input: '{"title":"t"}' });
});

test("den の turn_on・turn_off・record_findings と den:nap を、呼んだ人格の記録にする。相手はコンソールと同じ呼び名、record_findings の url は PR で、指摘をフィールドに持つ", async () => {
  const den = await manager([repo("a"), repo("b")]);
  await den.turnOn("a");
  const worker = await den.split("a", "サブ", "", null);
  const recorded = (pr: number | null, findings: Array<{ ref: string; summary: string }>, issue = 776) =>
    JSON.stringify({ repo: "a", repo_full: "o/a", issue, round: 1, pr, findings: findings.map((f) => ({ ...f, state: "open", source: "skill" })), findings_rev: 3 });
  const calls: Array<[string, string, object, string, boolean?]> = [
    ["d1", "mcp__plugin_den_den__turn_on", { id: worker.id }, "{}"],
    ["d2", "mcp__plugin_den_den__turn_off", { id: "o/b" }, "{}"],
    [
      "d3",
      "mcp__plugin_den_den__record_findings",
      { repo: "a", issue: 776, pr: 570, findings: [{}, {}, {}] },
      recorded(570, [
        { ref: "#570-a", summary: "一つ目\nの指摘" },
        { ref: "#570-b", summary: "token=ghp_0123456789abcdefghijklmnopqrstuvwxyz を含む" },
        { ref: "#570-c", summary: "三つ目" },
      ]),
    ],
    ["d4", "mcp__plugin_den_den__record_findings", { repo: "a", issue: 776, pr: 571, findings: [] }, recorded(571, [])],
    ["d5", "mcp__plugin_den_den__record_findings", { repo: "a", issue: 777, findings: [] }, recorded(null, [], 777)],
    ["d6", "mcp__plugin_den_den__record_findings", { repo: "a", issue: 776, pr: 572, findings: [{}, {}] }, "invalid", true],
    ["d7", "mcp__plugin_den_den__turn_on", { id: "nobody" }, "not_found", true],
    ["d8", "Skill", { skill: "den:nap" }, "ok"],
    ["d9", "Skill", { skill: "den:nap" }, "失敗", true],
    ["d10", "Skill", { skill: "den:oyasumi" }, "ok"],
    ["d11", "mcp__plugin_den_den__retire", { id: worker.id }, "{}"],
  ];
  await append("a", "000000a0-session", ...calls.flatMap(([id, name, input, result, error]) => [toolAt(id, name, input), toolResult(id, result, error === true)]));
  // 止められた den:nap は出さない
  await append("a", "000000a0-session", toolAt("d12", "Skill", { skill: "den:nap" }), decided("d12", classifier));
  await den.tick();
  const rows = (await den.get("a")).events.filter((event) => event.kind === "tool" && event.scope === undefined).reverse();
  expect(rows.map(({ text, url, failed }) => ({ text, url: url ?? null, failed }))).toEqual([
    { text: "💻 表示A/サブ を起こした", url: null, failed: 0 },
    { text: "💻 b をオフにした", url: null, failed: 0 },
    { text: "PR #570 の指摘を 3 件記録した", url: "https://github.com/o/a/pull/570", failed: 0 },
    { text: "PR #571 の指摘なしを記録した", url: "https://github.com/o/a/pull/571", failed: 0 },
    { text: "#777 の指摘なしを記録した", url: "https://github.com/o/a/issues/777", failed: 0 },
    { text: "PR #572 の指摘を 2 件記録した（失敗）", url: "https://github.com/o/a/pull/572", failed: 1 },
    { text: "nobody を起こした（失敗）", url: null, failed: 1 },
    { text: "den:nap を使った", url: null, failed: 0 },
    { text: "den:nap を使った（失敗）", url: null, failed: 1 },
  ]);
  const findings = rows.find((event) => event.text.startsWith("PR #570"));
  // 指摘は記号の順に、要約を伏せて 1 行にしたもの。record_findings の入力はフィールドに持たない
  expect(findings).toMatchObject({ tool: "mcp__plugin_den_den__record_findings", tool_use_id: "d3" });
  expect(findings!.input).toBeUndefined();
  expect(findings!.findings!.map((f) => f.ref)).toEqual(["#570-a", "#570-b", "#570-c"]);
  expect(findings!.findings![0]!.summary).toBe("一つ目 の指摘");
  expect(findings!.findings![1]!.summary).not.toContain("ghp_");
  // 指摘なしの回はフィールドを持たない
  expect(rows.find((event) => event.text.startsWith("PR #571"))!.findings).toBeUndefined();
});

test("ツールの使用は、権限の判断やフックで止められたら出さない。止められたことは権限の判断の記録で出る", async () => {
  const den = await manager([repo("a")]);
  await den.turnOn("a");
  await append("a", "000000a0-session", toolAt("t1", "Edit", { file_path: "/w/den/a.ts" }), decided("t1", classifier), toolAt("t2", "Skill", { skill: "x" }), decided("t2", { decision: "reject", source: "hook", reasonType: "hook", reasonCode: "hook:PreToolUse" }));
  await den.tick();
  expect(await toolsOf(den, "a")).toEqual([]);
  expect((await den.get("a")).events.filter((event) => event.kind === "blocked")).toHaveLength(1);
});

test("ツールの使用の呼び出しと結果が別の見回りに分かれても、起動し直しても、結果が届いたら出す。人格の記録に混ざったサブエージェントの行（isSidechain）は出さない", async () => {
  const den = await manager([repo("a")]);
  await den.turnOn("a");
  await append("a", "000000a0-session", toolAt("t1", "Write", { file_path: "/w/den/a.md" }), { ...toolAt("t2", "Skill", { skill: "x" }), isSidechain: true }, { ...toolResult("t2"), isSidechain: true });
  await den.tick();
  expect(await toolsOf(den, "a")).toEqual([]);
  const again = await manager([repo("a")]);
  await append("a", "000000a0-session", toolResult("t1"));
  await again.tick();
  expect(await toolsOf(again, "a")).toEqual([{ kind: "tool", text: "a.md に書き込んだ", tags: ["tool"], failed: 0 }]);
});

test("人格の記録に混ざったサブエージェントの行（isSidechain）の Web の閲覧は記録にしない", async () => {
  const den = await manager([repo("a")]);
  await den.turnOn("a");
  await append("a", "000000a0-session", fetchOf("w1", "https://example.com/side", true), toolResult("w1", "中身", false, true));
  await den.tick();
  expect(await webOf(den, "a")).toEqual([]);
});

// サブエージェントの記録（#811）

/** サブエージェントの発言（assistant の文）。返し終えた発言（`stop_reason` が `end_turn`）。 */
const said = (text: string, at = 900_000, stop = "end_turn") => ({
  type: "assistant",
  timestamp: new Date(at).toISOString(),
  message: { role: "assistant", content: [{ type: "text", text }], stop_reason: stop },
});

/** 初めて読む時刻（den の時計は 1,000,000 から）より後の時刻。 */
const LATER = 2_000_000;
/** 行の時刻を、初めて読む時刻より後にする。 */
const afterSince = <T extends object>(row: T, at = LATER): T => ({ ...row, timestamp: new Date(at).toISOString() });

async function subagentEventsOf(den: Manager, id: string) {
  return (await den.get(id)).events
    .filter((event) => event.agent !== undefined)
    .map(({ kind, text, tags, agent, agent_name, agent_description, summary, body }) => ({ kind, text, tags, agent, agent_name, agent_description, summary: summary ?? null, body: body ?? null }))
    .reverse();
}

test("サブエージェントのトランスクリプトから、コマンドフィルターの当たりとツールの使用を、どのサブエージェントかを付けて頼んだ人格の記録にし、終わったら結果の要約の記録を足す", async () => {
  const den = await manager([repo("a")]);
  await den.turnOn("a");
  await append("a", "000000a0-session", said("頼んだ"));
  await den.tick();
  const agent = { agentType: "general-purpose", description: "掃除して token=秘密 を消す", toolUseId: "toolu_1", spawnDepth: 1 };
  await appendSubagent("a", "000000a0-session", "abc", agent, [bash("s1", "sudo rm -rf /tmp/x"), bashResult("s1", ""), searchOf("w1", "掃除のしかた"), toolResult("w1")]);
  await den.tick();
  expect(await subagentEventsOf(den, "a")).toEqual([
    { kind: "command", text: "sudo を実行", tags: ["shell", "danger"], agent: "abc", agent_name: "general-purpose", agent_description: "掃除して token=*** を消す", summary: null, body: null },
    { kind: "web", text: "「掃除のしかた」を検索", tags: ["web"], agent: "abc", agent_name: "general-purpose", agent_description: "掃除して token=*** を消す", summary: null, body: null },
  ]);
  // 終わったら、最後の発言（伏せたもの）を元に結果の要約の記録を足す。要約は後から書く
  await appendSubagent("a", "000000a0-session", "abc", { ...agent, finished: true }, [said("途中の発言", 850_000, "tool_use"), said("掃除した。--token=abc は伏せる", 900_000)]);
  await den.tick();
  const returned = (await subagentEventsOf(den, "a")).at(-1)!;
  expect(returned).toMatchObject({ kind: "tool", text: "サブエージェントが返した", tags: ["claude"], agent: "abc", body: "掃除した。--token=*** は伏せる" });
  await h.messages!.digestPending();
  expect((await subagentEventsOf(den, "a")).at(-1)!.summary).toBe("結果の要約: 掃除した。--token=*** は伏せる");
  // 読み直しても重ねない
  await den.tick();
  expect((await subagentEventsOf(den, "a")).filter((event) => event.text === "サブエージェントが返した")).toHaveLength(1);
});

test("スキルのサブエージェントはスキルの名前、入れ子のサブエージェントも読む。人格を初めて読むときにあったサブエージェントの過去の分は記録にしない", async () => {
  await Bun.write(
    join(h.dir, "personas.json"),
    JSON.stringify([{ id: "a", repo: "a", role: null, origin: null, sessionId: "000000a0-session", jobId: "000000a0", events: [] }]),
  );
  h.jobs.push({ id: "000000a0", sessionId: "000000a0-session", pid: 900 });
  await append("a", "000000a0-session", said("頼んだ"));
  // 初めて読む時刻（den の時計で 1,000,000 の辺り）より前の行
  await appendSubagent("a", "000000a0-session", "old", { agentType: "general-purpose", finished: true }, [bash("o1", "sudo ls"), bashResult("o1", ""), said("前の結果")]);
  await appendSubagent("a", "000000a0-session", "run", { agentType: "general-purpose" }, [bash("r1", "sudo ls")]);
  const den = await manager([repo("a")]);
  await den.tick();
  expect(await subagentEventsOf(den, "a")).toEqual([]);
  expect(h.events!.mark("a")?.subagentsSince).toBeNumber();
  // 初めて読んだ時刻より前の呼び出しは、結果が後から届いても出さない。その後の分は出す
  await appendSubagent("a", "000000a0-session", "run", { agentType: "general-purpose" }, [afterSince(bashResult("r1", "")), afterSince(bash("r2", "sudo id")), afterSince(bashResult("r2", ""))]);
  await den.tick();
  expect((await subagentEventsOf(den, "a")).map(({ text, agent }) => [text, agent])).toEqual([["sudo を実行", "run"]]);
  await appendSubagent(
    "a",
    "000000a0-session",
    "sk",
    { agentType: "general-purpose", description: "/code-review medium 781", name: "code-review", finished: true },
    [afterSince(bash("k1", "sudo ls")), afterSince(bashResult("k1", "")), said("PR #781 に 5 件の指摘", LATER + 1000)],
    { skill: { skillName: "code-review" } },
  );
  await appendSubagent("a", "000000a0-session", "inner", { agentType: "Explore", description: "探す" }, [afterSince(bash("i1", "sudo ls")), afterSince(bashResult("i1", ""))], { dir: "workflows/run1" });
  await den.tick();
  expect((await subagentEventsOf(den, "a")).slice(1).map(({ text, agent, agent_name }) => [text, agent, agent_name])).toEqual([
    ["sudo を実行", "sk", "code-review"],
    ["sudo を実行", "inner", "Explore"],
    ["サブエージェントが返した", "sk", "code-review"],
  ]);
});

test("結果の要約の記録は、meta.json の finished によらず、返し終えた発言ごとに 1 件出す。出したら発言の本文を読み取り位置から捨てる", async () => {
  const den = await manager([repo("a")]);
  await den.turnOn("a");
  await append("a", "000000a0-session", said("頼んだ"));
  await den.tick();
  // 前面で動かしたサブエージェント（finished が付かない）
  const agent = { agentType: "general-purpose" };
  const row = (id: string, content: object[], stop: string | null, at: number) => ({ type: "assistant", timestamp: new Date(at).toISOString(), message: { id, role: "assistant", content, stop_reason: stop } });
  // 1 つの発言は別々の行（text・tool_use）に分かれ、どの行にも同じ stop_reason が付く。tool_use で止まった発言では出さない
  await appendSubagent("a", "000000a0-session", "f1", agent, [
    row("m1", [{ type: "text", text: "途中まで調べた #123" }], "tool_use", 850_000),
    row("m1", [{ type: "tool_use", id: "x1", name: "Read", input: { file_path: "/w/a.ts" } }], "tool_use", 850_000),
  ]);
  await den.tick();
  expect((await subagentEventsOf(den, "a")).filter((event) => event.text === "サブエージェントが返した")).toEqual([]);
  // SubagentHandback で返したら、その message で出す
  await appendSubagent("a", "000000a0-session", "f1", agent, [toolResult("x1"), row("m2", [{ type: "tool_use", id: "h1", name: "SubagentHandback", input: { message: "調べ終えた。#781 を直せばよい" } }], "tool_use", 950_000)]);
  await den.tick();
  const returnedOf = async () => (await subagentEventsOf(den, "a")).filter((event) => event.text === "サブエージェントが返した").map(({ body }) => body);
  expect(await returnedOf()).toEqual(["調べ終えた。#781 を直せばよい"]);
  // SubagentHandback はツールの使用に出さない
  expect((await subagentEventsOf(den, "a")).some((event) => event.text.includes("SubagentHandback"))).toBe(false);
  expect(h.events!.mark("a")?.subagents?.["agent-f1.jsonl"]?.last).toMatchObject({ id: "m2", returned: true, text: null });
  // 同じ id の後の行では出さない。続きを頼まれて別の発言で返したら、それも 1 件。thinking だけの行では出さず、文の行を待つ
  await appendSubagent("a", "000000a0-session", "f1", agent, [
    row("m2", [{ type: "text", text: "同じ発言の続き" }], "tool_use", 960_000),
    row("m3", [{ type: "thinking", thinking: "まとめる" }], "end_turn", 980_000),
  ]);
  await den.tick();
  expect(await returnedOf()).toEqual(["調べ終えた。#781 を直せばよい"]);
  await appendSubagent("a", "000000a0-session", "f1", agent, [row("m3", [{ type: "text", text: "続きも終えた" }], "end_turn", 990_000)]);
  await den.tick();
  expect(await returnedOf()).toEqual(["調べ終えた。#781 を直せばよい", "続きも終えた"]);
});

test("初めて読む見回りで時間を使い切ってサブエージェントのトランスクリプトを読めなくても、後で読んだときに、初めて読んだ時刻より前の行は記録にしない", async () => {
  await Bun.write(
    join(h.dir, "personas.json"),
    JSON.stringify([{ id: "a", repo: "a", role: null, origin: null, sessionId: "000000a0-session", jobId: "000000a0", events: [] }]),
  );
  h.jobs.push({ id: "000000a0", sessionId: "000000a0-session", pid: 900 });
  await append("a", "000000a0-session", said("頼んだ"));
  await appendSubagent("a", "000000a0-session", "old", { agentType: "general-purpose", finished: true }, [bash("o1", "sudo ls"), bashResult("o1", ""), said("前の結果")]);
  h.talkBudget = 0;
  await (await manager([repo("a")])).tick();
  expect(h.events!.mark("a")?.subagents).toBeUndefined();
  const since = h.events!.mark("a")?.subagentsSince;
  expect(since).toBeNumber();
  h.talkBudget = undefined;
  const den = await manager([repo("a")]);
  await den.tick();
  expect(await subagentEventsOf(den, "a")).toEqual([]);
  // 初めて読んだ時刻は、続きの見回りでも変えない
  expect(h.events!.mark("a")?.subagentsSince).toBe(since!);
  await appendSubagent("a", "000000a0-session", "old", { agentType: "general-purpose", finished: true }, [afterSince(bash("o2", "sudo id")), afterSince(bashResult("o2", "")), said("後の結果", LATER + 1000)]);
  await den.tick();
  expect((await subagentEventsOf(den, "a")).map(({ text, body }) => [text, body])).toEqual([
    ["sudo を実行", null],
    ["サブエージェントが返した", "後の結果"],
  ]);
});

test("同じセッションの読み取り位置に初めて読んだ時刻がなければ、そのときの時刻を覚え、それより前のサブエージェントの行は記録にしない。den が始めたセッションは 0", async () => {
  const den = await manager([repo("a")]);
  await den.turnOn("a");
  await append("a", "000000a0-session", said("頼んだ"));
  await den.tick();
  // den が始めたセッションは 0（すべて記録にする）
  expect(h.events!.mark("a")?.subagentsSince).toBe(0);
  // 時刻を覚える前の den が書いた位置
  const { subagentsSince: _, ...mark } = h.events!.mark("a")!;
  h.events!.putMark("a", mark);
  const again = await manager([repo("a")]);
  await appendSubagent("a", "000000a0-session", "old", { agentType: "general-purpose" }, [bash("o1", "sudo ls"), bashResult("o1", "")]);
  await again.tick();
  const since = h.events!.mark("a")?.subagentsSince;
  expect(since).toBeGreaterThan(0);
  expect(await subagentEventsOf(again, "a")).toEqual([]);
  await appendSubagent("a", "000000a0-session", "old", { agentType: "general-purpose" }, [afterSince(bash("o2", "sudo id")), afterSince(bashResult("o2", ""))]);
  await again.tick();
  expect((await subagentEventsOf(again, "a")).map(({ text }) => text)).toEqual(["sudo を実行"]);
  expect(h.events!.mark("a")?.subagentsSince).toBe(since!);
});

test("返し終えた発言に文も handback もなければ、前の発言の文を結果にせず、結果の要約の記録を出さない。後で同じ発言の文が届けば出す", async () => {
  const den = await manager([repo("a")]);
  await den.turnOn("a");
  await append("a", "000000a0-session", said("頼んだ"));
  await den.tick();
  const row = (id: string, content: object[], stop: string | null, at: number) => ({ type: "assistant", timestamp: new Date(at).toISOString(), message: { id, role: "assistant", content, stop_reason: stop } });
  await appendSubagent("a", "000000a0-session", "nb", { agentType: "general-purpose", finished: true }, [
    row("m1", [{ type: "text", text: "調べる" }], "tool_use", 800_000),
    row("m1", [{ type: "tool_use", id: "r1", name: "Read", input: { file_path: "/a" } }], "tool_use", 800_000),
    toolResult("r1"),
    row("m2", [{ type: "thinking", thinking: "終わり" }], "max_tokens", 900_000),
  ]);
  const returnedOf = async () => (await subagentEventsOf(den, "a")).filter((event) => event.text === "サブエージェントが返した").map(({ body }) => body);
  await den.tick();
  // トランスクリプトが止まっていても（次の見回りで追記がない）、本文なしでは出さない
  await den.tick();
  expect(await returnedOf()).toEqual([]);
  // 書き込みが遅れた同じ発言の文の行が届いたら、その文で出す
  await appendSubagent("a", "000000a0-session", "nb", { agentType: "general-purpose" }, [row("m2", [{ type: "text", text: "終えた" }], "max_tokens", 910_000)]);
  await den.tick();
  expect(await returnedOf()).toEqual(["終えた"]);
  // 文のないまま次の発言が始まったら、その発言は数えない
  await appendSubagent("a", "000000a0-session", "nb", { agentType: "general-purpose" }, [
    row("m3", [{ type: "thinking", thinking: "考えた" }], "end_turn", 920_000),
    row("m4", [{ type: "text", text: "次の発言" }], "tool_use", 930_000),
  ]);
  await den.tick();
  expect(await returnedOf()).toEqual(["終えた"]);
});

test("人格のセッションが替わったら（den が始めたセッションでなければ）、読んだ時刻を覚え、それより前のサブエージェントの行は記録にしない", async () => {
  const den = await manager([repo("a")]);
  await den.turnOn("a");
  await append("a", "000000a0-session", said("頼んだ"));
  await den.tick();
  expect(h.events!.mark("a")?.subagentsSince).toBe(0);
  // den の外でセッションが替わった（記録のセッションと読み取り位置のセッションが違う）
  const record = JSON.parse(await Bun.file(join(h.dir, "personas.json")).text()) as Array<{ id: string; sessionId: string }>;
  await Bun.write(join(h.dir, "personas.json"), JSON.stringify(record.map((row) => (row.id === "a" ? { ...row, sessionId: "000000b0-session" } : row))));
  h.jobs.push({ id: "000000b0", sessionId: "000000b0-session", pid: 901 });
  await append("a", "000000b0-session", said("新しいセッション"));
  await appendSubagent("a", "000000b0-session", "old", { agentType: "general-purpose" }, [bash("o1", "sudo ls"), bashResult("o1", "")]);
  const again = await manager([repo("a")]);
  await again.tick();
  expect(h.events!.mark("a")?.sessionId).toBe("000000b0-session");
  expect(h.events!.mark("a")?.subagentsSince).toBeGreaterThan(0);
  expect(await subagentEventsOf(again, "a")).toEqual([]);
});

test("Web の閲覧の呼び出しと結果が別の見回りに分かれても、起動し直しても、結果が届いたら出す", async () => {
  const den = await manager([repo("a")]);
  await den.turnOn("a");
  await append("a", "000000a0-session", searchOf("w1", "den"));
  await den.tick();
  expect(await webOf(den, "a")).toEqual([]);
  const again = await manager([repo("a")]);
  await append("a", "000000a0-session", toolResult("w1"));
  await again.tick();
  expect(await webOf(again, "a")).toEqual([{ text: "「den」を検索", tags: ["web"], url: null }]);
});

test("使ったツールとスキルの名前を、呼び出しを読んだときに見つけた順で一覧に加え、一覧になかった名前を全体の記録に 1 件ずつ残す", async () => {
  const den = await manager([repo("a")]);
  await den.turnOn("a");
  await append(
    "a",
    "000000a0-session",
    ...[
      toolAt("n1", "Read", { file_path: "/w/den/a.ts" }),
      toolAt("n2", "mcp__claude-artifacts__publish", { title: "t" }),
      toolAt("n3", "Skill", { skill: "/code-review" }),
      toolAt("n4", "Read", { file_path: "/w/den/b.ts" }),
      toolAt("n5", "Bash", { command: "ls" }),
      toolAt("n6", "SendMessage", { to: "den", message: "hi" }),
      toolAt("n7", "mcp__den__get_persona", { id: "a" }),
      toolAt("n8", "Skill", { skill: "den:oyasumi" }),
      toolAt("n9", "Artifact", { action: "list" }),
    ].map(later),
  );
  await den.tick();
  // 結果を待たずに一覧に加える
  expect(toolRows().map(({ name, kind, server }) => ({ name, kind, server }))).toEqual([
    { name: "Read", kind: "tool", server: null },
    { name: "publish", kind: "mcp", server: "claude-artifacts" },
    { name: "code-review", kind: "skill", server: null },
    { name: "Artifact", kind: "tool", server: null },
  ]);
  expect(toolRows().every((row) => typeof row.found_at === "number")).toBe(true);
  const found = [
    { text: "新しいツール Read が見つかった（💻 表示A）", tags: ["tool"] },
    { text: "新しいツール claude-artifacts の publish が見つかった（💻 表示A）", tags: ["tool"] },
    { text: "新しいスキル code-review が見つかった（💻 表示A）", tags: ["tool"] },
    { text: "新しいツール Artifact が見つかった（💻 表示A）", tags: ["tool"] },
  ];
  expect(await foundOf(den)).toEqual(found);
  // 使ったセッションと呼び出しを持つ
  expect((await den.timeline()).events.find((event) => event.text.startsWith("新しいツール Read "))).toMatchObject({ scope: "den", session_id: "000000a0-session", tool_use_id: "n1" });
  // 同じ名前を 2 度目に使っても、記録は増えない
  await append(
    "a",
    "000000a0-session",
    ...[toolAt("n10", "Read", { file_path: "/w/den/c.ts" }), toolAt("n11", "Skill", { skill: "code-review" }), toolAt("n12", "Edit", { file_path: "/w/den/a.ts" })].map(later),
  );
  await den.tick();
  expect(await foundOf(den)).toEqual([...found, { text: "新しいツール Edit が見つかった（💻 表示A）", tags: ["tool"] }]);
  expect(toolNames()).toEqual(["Read", "publish", "code-review", "Artifact", "Edit"]);
});

test("一覧を作ってから 1 日の間（前も、時刻のない行も）に見つけた名前は、どの人格のものも一覧に加えるだけで記録にしない", async () => {
  const den = await manager([repo("a"), repo("b")]);
  await den.turnOn("a");
  await den.turnOn("b");
  await append("a", "000000a0-session", toolAt("n1", "Read", { file_path: "/w/den/a.ts" }), toolAt("n2", "Skill", { skill: "code-review" }));
  await den.tick();
  const createdAt = h.events!.toolsState()!.created_at;
  expect(createdAt).toBeGreaterThan(700_000);
  // 後から読む人格のツールも、1 日の間は出さない
  const within = new Date(createdAt + TOOLS_QUIET_MS - 1).toISOString();
  await append(
    "b",
    "000000a1-session",
    toolAt("m1", "Grep", { pattern: "x" }),
    { ...toolAt("m2", "Glob", { pattern: "x" }), timestamp: undefined },
    { ...toolAt("m3", "Write", { file_path: "/w/den/a.ts" }), timestamp: within },
  );
  await den.tick();
  expect(toolNames()).toEqual(["Read", "code-review", "Grep", "Glob", "Write"]);
  expect(await foundOf(den)).toEqual([]);
  // 1 日より後の行で見つけた名前は出す。作った時刻は変わらない
  await append("b", "000000a1-session", later(toolAt("m4", "Edit", { file_path: "/w/den/a.ts" })), later(toolAt("m5", "Read", { file_path: "/w/den/a.ts" })));
  await den.tick();
  expect(await foundOf(den)).toEqual([{ text: "新しいツール Edit が見つかった（💻 b）", tags: ["tool"] }]);
  expect(h.events!.toolsState()!.created_at).toBe(createdAt);
});

test("一覧を作ったら覚え始めたことを、1 日たった見回りで覚え終えたこと（一覧の件数）を、全体の記録に 1 度だけ残す。den を止めていても次に起きたときに残す", async () => {
  const learning = async (den: Manager) =>
    (await den.timeline()).events
      .filter((event) => event.scope === "den" && event.text.startsWith("ツールとスキルを収集し"))
      .map(({ kind, text, tags }) => ({ kind, text, tags }))
      .reverse();
  const den = await manager([repo("a")]);
  await den.turnOn("a");
  await den.tick();
  expect(h.events!.toolsState()).toBeNull();
  expect(den.listLogFilter()).toMatchObject({ learned_at: null, learning: true });
  await append("a", "000000a0-session", toolAt("n1", "Read", { file_path: "/w/den/a.ts" }), toolAt("n2", "Grep", { pattern: "x" }));
  await den.tick();
  const createdAt = h.events!.toolsState()!.created_at;
  // 覚えている間は、覚え終える予定の時刻
  expect(den.listLogFilter()).toMatchObject({ learned_at: createdAt + TOOLS_QUIET_MS, learning: true });
  expect(den.listLogFilter().tools.map((row) => [row.name, row.shown])).toEqual([
    ["Bash", true],
    ["SendMessage", true],
    ["Read", false],
    ["Grep", false],
  ]);
  const begun = { kind: "tool" as const, text: "ツールとスキルを収集し始めた（1 日は、見つけても記録しない）", tags: ["tool"] };
  expect(await learning(den)).toEqual([begun]);
  await append("a", "000000a0-session", toolAt("n3", "Edit", { file_path: "/w/den/a.ts" }));
  await den.tick();
  expect(await learning(den)).toEqual([begun]);
  // den を止めている間に 1 日を過ぎたら、次に起きたときの見回りで残す
  h.clock = createdAt + TOOLS_QUIET_MS + 60_000;
  const next = await manager([repo("a")]);
  await next.tick();
  const done = { kind: "tool" as const, text: "ツールとスキルを収集し終えた（3 件）", tags: ["tool"] };
  expect(await learning(next)).toEqual([begun, done]);
  expect(h.events!.toolsState()!.learned_at).toEqual(expect.any(Number));
  // 覚え終えたら、den が残した覚え終えた時刻
  expect(next.listLogFilter()).toMatchObject({ learned_at: h.events!.toolsState()!.learned_at, learning: false });
  expect(h.events!.toolsState()!.learned_at).not.toBe(createdAt + TOOLS_QUIET_MS);
  // 1 度だけ残す
  await next.tick();
  const again = await manager([repo("a")]);
  await again.tick();
  expect(await learning(again)).toEqual([begun, done]);
});

test("1 回の読み取りで同じ名前を何度か使ったら、一番新しい呼び出しの時刻で記録にするかを決める", async () => {
  const den = await manager([repo("a")]);
  await den.turnOn("a");
  h.events!.putToolsCreatedAt(0);
  // 1 日の間の呼び出しの後に、1 日より後の呼び出しがある
  await append("a", "000000a0-session", toolAt("n1", "Grep", { pattern: "x" }), later(toolAt("n2", "Grep", { pattern: "y" })), toolAt("n3", "Grep", { pattern: "z" }));
  await den.tick();
  expect(toolNames()).toEqual(["Grep"]);
  expect(await foundOf(den)).toEqual([{ text: "新しいツール Grep が見つかった（💻 表示A）", tags: ["tool"] }]);
  expect((await den.timeline()).events.find((event) => event.scope === "den" && event.kind === "tool")).toMatchObject({ tool_use_id: "n2" });
});

test("初めて読む人格の過去の分も、ツールとスキルの名前は一覧に加える。過去の分は記録にしない", async () => {
  await Bun.write(
    join(h.dir, "personas.json"),
    JSON.stringify([{ id: "a", repo: "a", role: null, origin: null, sessionId: "000000ff-session", jobId: "000000ff", events: [] }]),
  );
  h.jobs.push({ id: "000000ff", sessionId: "000000ff-session", pid: 900 });
  // 一覧を作ってから 1 日より後の行でも、初めて読む人格の過去の分は出さない
  await append("a", "000000ff-session", later(toolAt("p1", "Grep", { pattern: "x" })), toolResult("p1"));
  const den = await manager([repo("a")]);
  h.events!.putToolsCreatedAt(0);
  await den.tick();
  expect(toolNames()).toEqual(["Grep"]);
  expect(await foundOf(den)).toEqual([]);
  expect(await toolsOf(den, "a")).toEqual([]);
  // 次の読み取りからは出す
  await append("a", "000000ff-session", later(toolAt("p2", "Edit", { file_path: "/w/den/a.ts" })));
  await den.tick();
  expect(await foundOf(den)).toEqual([{ text: "新しいツール Edit が見つかった（💻 表示A）", tags: ["tool"] }]);
});

test("初めて読む人格の、過去の Web の閲覧は記録にしない", async () => {
  await Bun.write(
    join(h.dir, "personas.json"),
    JSON.stringify([{ id: "a", repo: "a", role: null, origin: null, sessionId: "000000ff-session", jobId: "000000ff", events: [] }]),
  );
  h.jobs.push({ id: "000000ff", sessionId: "000000ff-session", pid: 900 });
  await append("a", "000000ff-session", searchOf("w1", "過去"), toolResult("w1"), fetchOf("w2", "https://example.com/old"));
  const den = await manager([repo("a")]);
  await den.tick();
  expect(await webOf(den, "a")).toEqual([]);
  await append("a", "000000ff-session", toolResult("w2"), fetchOf("w3", "https://example.com/new"));
  await den.tick();
  expect(await webOf(den, "a")).toEqual([]);
  await append("a", "000000ff-session", toolResult("w3"));
  await den.tick();
  expect(await webOf(den, "a")).toEqual([{ text: "example.com/new を開いた", tags: ["web"], url: "https://example.com/new" }]);
});
