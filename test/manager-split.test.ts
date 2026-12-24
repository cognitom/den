// manager のテスト: 担当（split）・引き継ぎ・サポート・古い記録の片付け。下ごしらえは manager-harness.ts。
import { expect, test } from "bun:test";
import { mkdir, stat, unlink } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { Events, EVENTS_RETAIN_MS } from "../src/state/events.ts";
import { transcriptPath } from "../src/transcript/logs.ts";
import { Manager } from "../src/manager.ts";
import { diaryReadRule, SPLIT_DIARY_WAIT, splitFrom } from "../src/desk/power-desk.ts";
import { originOf, Store } from "../src/state/store.ts";
import { SUPPORT_HELLO, SUPPORT_ID, SUPPORT_MORNING, SUPPORT_SKILL, supportNotes, supportPrompt, supportWakePrompt } from "../src/config/support.ts";
import { FakeGit } from "./fake-git.ts";
import { active, append, askedOyasumi, code, errorsOf, failHeartbeats, fetchOf, h, manager, online, peer, profileDir, readConfig, repo, result, send, settleSplit, stateOf, supportSettingsFile, systemPromptOf, talkOf, toolResult, transcriptOf, useManagerHarness, webOf } from "./manager-harness.ts";

useManagerHarness();

test("エラーの人格の turnOn は、止めてから同じセッションを再開し直し、「オンにし直した」を残す", async () => {
  const den = await manager([repo("a")]);
  await online(den, "a");
  expect((await den.eventDesk.get("a")).state).toBe("online");
  await failHeartbeats("a");
  expect((await den.eventDesk.get("a")).state).toBe("error");
  h.calls.length = 0;
  const result = await den.powerDesk.turnOn("a");
  expect(h.calls).toEqual([["stop", "000000a0"], ["--bg", "--resume", "000000a0-session"]]);
  expect(result.state).toBe("starting");
  expect((await den.eventDesk.get("a")).events[0]!.text).toBe("オンにし直した");
  // オンライン・接続中なら止めず、「オンにし直した」も重ねない
  h.calls.length = 0;
  await den.powerDesk.turnOn("a");
  expect(h.calls).toEqual([]);
  expect((await den.eventDesk.get("a")).events.filter((event) => event.text === "オンにし直した")).toHaveLength(1);
});

test("owner/repo でリポジトリのメインをオンにし、オンにし直し、オフにし、取得する", async () => {
  const den = await manager([repo("a"), repo("b")]);
  const on = await den.powerDesk.turnOn("o/a");
  expect(on.id).toBe("a");
  expect(on.role).toBeNull();
  expect(h.calls[0]!.slice(0, 3)).toEqual(["--bg", "--remote-control", "💻 表示A"]);
  await den.powerDesk.split("a", "担当", "", null);
  expect((await den.eventDesk.get("o/a")).id).toBe("a");
  await Bun.write(join(h.dir, "logs", "a.log"), `${new Date(2_000_000).toISOString()} Heartbeat sent\n`);
  expect((await den.eventDesk.get("o/a")).state).toBe("online");
  await failHeartbeats("a");
  h.calls.length = 0;
  await den.powerDesk.turnOn("o/a");
  expect(h.calls).toEqual([["stop", "000000a0"], ["--bg", "--resume", "000000a0-session"]]);
  const off = await den.powerDesk.turnOff("o/a");
  expect([off.id, off.state, off.caffeinate]).toEqual(["a", "offline", false]);
  expect((await den.eventDesk.get("b")).state).toBe("offline");
});

test("答えを待つ質問があれば返事待ちにし、needs は一番新しい質問の番号と文。答え・取り下げで外れ、そのたびに一覧のリビジョンを増やす", async () => {
  const den = await manager([repo("a")]);
  const log = join(h.dir, "logs", "a.log");
  const row = async () => {
    const found = (await den.personaDesk.list())[0]!;
    return [found.awaiting_reply, found.needs];
  };
  const version = async () => (await den.daemon()).versions.personas;
  // デバッグログの判定の行は見ない
  await den.powerDesk.turnOn("a");
  await Bun.write(log, `${new Date(h.clock).toISOString()} Heartbeat sent\n${new Date(h.clock + 10_000).toISOString()} [DEBUG] [classifier] blocked (llm) · 決めて · needs: 決めて\n`);
  expect((await den.personaDesk.list())[0]!.state).toBe("online");
  expect(await row()).toEqual([false, null]);
  let before = await version();
  const first = (await den.questionDesk.askQuestion("a", "A と B のどちらで進めますか", ["A", "B"], undefined, undefined)).question;
  expect(await row()).toEqual([true, `${first.id}: A と B のどちらで進めますか`]);
  expect(await version()).toBeGreaterThan(before);
  const second = (await den.questionDesk.askQuestion("a", "#7 は閉じますか", [], undefined, undefined)).question;
  expect(await row()).toEqual([true, `${second.id}: #7 は閉じますか`]);
  // 聞き直した質問が一番新しくなる
  before = await version();
  await den.questionDesk.askQuestion("a", "A・B・C のどれで進めますか", ["A", "B", "C"], first.id, undefined);
  expect(await row()).toEqual([true, `${first.id}: A・B・C のどれで進めますか`]);
  expect(await version()).toBeGreaterThan(before);
  // 答えると、残った質問が needs になる
  before = await version();
  await den.questionDesk.recordAnswer("a", first.id, 1, "A で");
  expect(await row()).toEqual([true, `${second.id}: #7 は閉じますか`]);
  expect(await version()).toBeGreaterThan(before);
  // 取り下げると、答えを待つ質問がなくなり外れる
  before = await version();
  await den.questionDesk.withdrawQuestion("a", second.id, "自分で決めた");
  expect(await row()).toEqual([false, null]);
  expect(await version()).toBeGreaterThan(before);
});

test("オフラインの人格でも、答えを待つ質問があれば返事待ちにする", async () => {
  const den = await manager([repo("a")]);
  const asked = (await den.questionDesk.askQuestion("a", "どちらにしますか", ["A", "B"], undefined, undefined)).question;
  const found = (await den.personaDesk.list())[0]!;
  expect([found.state, found.awaiting_reply, found.needs]).toEqual(["offline", true, `${asked.id}: どちらにしますか`]);
  expect((await den.eventDesk.get("a")).awaiting_reply).toBe(true);
  await den.questionDesk.withdrawQuestion("a", asked.id, "要らなくなった");
  expect((await den.personaDesk.list())[0]!.awaiting_reply).toBe(false);
});

test("needs の質問の文は最初の行だけにし、200 字を超えたら切って「…」を付ける", async () => {
  const den = await manager([repo("a")]);
  const multi = (await den.questionDesk.askQuestion("a", "一行目です\n二行目は載せない", [], undefined, undefined)).question;
  expect((await den.personaDesk.list())[0]!.needs).toBe(`${multi.id}: 一行目です`);
  const long = (await den.questionDesk.askQuestion("a", "あ".repeat(201), [], undefined, undefined)).question;
  expect((await den.personaDesk.list())[0]!.needs).toBe(`${long.id}: ${"あ".repeat(200)}…`);
  const just = (await den.questionDesk.askQuestion("a", "い".repeat(200), [], undefined, undefined)).question;
  expect((await den.personaDesk.list())[0]!.needs).toBe(`${just.id}: ${"い".repeat(200)}`);
});

test("答えを待つ質問を読めなければ返事待ちにせず、一覧は返し、den のログには人格ごとに一度だけ残す", async () => {
  const den = await manager([repo("a")]);
  await den.questionDesk.askQuestion("a", "どちらにしますか", [], undefined, undefined);
  const { questions } = stateOf(den);
  const latestWaiting = questions.latestWaiting.bind(questions);
  questions.latestWaiting = () => {
    throw new Error("読めない");
  };
  const errors: string[] = [];
  const original = console.error;
  console.error = (...args: unknown[]) => void errors.push(args.join(" "));
  try {
    const found = (await den.personaDesk.list())[0]!;
    expect([found.awaiting_reply, found.needs]).toEqual([false, null]);
    await den.personaDesk.list();
    expect(errors.filter((line) => line.startsWith("questions: a の答えを待つ質問を読めません"))).toHaveLength(1);
  } finally {
    console.error = original;
    questions.latestWaiting = latestWaiting;
  }
  expect((await den.personaDesk.list())[0]!.awaiting_reply).toBe(true);
});

test("答えを待つ質問を持つ担当がおいとますると、返事待ちが外れて一覧のリビジョンが増える", async () => {
  const den = await manager([repo("a")]);
  const worker = await den.powerDesk.split("a", "担当", "", null);
  await den.powerDesk.turnOff(worker.id);
  await den.questionDesk.askQuestion(worker.id, "待つ質問", [], undefined, undefined);
  expect((await den.personaDesk.list()).find((row) => row.id === worker.id)?.awaiting_reply).toBe(true);
  const before = (await den.daemon()).versions.personas;
  await den.powerDesk.retire(worker.id);
  expect((await den.daemon()).versions.personas).toBeGreaterThan(before);
  expect((await den.personaDesk.list()).map((row) => [row.id, row.awaiting_reply])).toEqual([["a", false]]);
  // 答えを待つ質問は取り下げてあり、返事待ちのもとが残らない
  const { questions } = stateOf(den);
  expect(questions.latestWaiting(worker.id)).toBeNull();
});

test("repos.json にないリポジトリや展開先のないリポジトリの owner/repo は not_found", async () => {
  const den = await manager([repo("a"), repo("missing")]);
  for (const id of ["o/nope", "x/a", "o/missing", "o/a/extra", "/"]) {
    expect(await code(den.powerDesk.turnOn(id))).toBe("not_found");
    expect(await code(den.powerDesk.turnOff(id))).toBe("not_found");
    expect(await code(den.eventDesk.get(id))).toBe("not_found");
  }
  expect(h.calls).toEqual([]);
});

test("retire は owner/repo を受け付けない", async () => {
  const den = await manager([repo("a")]);
  expect(await code(den.powerDesk.retire("o/a"))).toBe("not_found");
});

test("引き継ぎ元なしの split は、まっさらなセッションを担当名を含む名前と指示で起こす", async () => {
  const den = await manager([repo("a")]);
  const worker = await den.powerDesk.split("a", "デザイン担当", "余白を整える", null);
  expect(worker.id).toMatch(/^a--[a-z0-9]{5}$/);
  expect(worker.role).toBe("デザイン担当");
  expect(worker.origin).toEqual({ from: null, at: expect.any(Number) });
  const call = h.calls.at(-1)!;
  expect(call).not.toContain("--resume");
  expect(call).not.toContain("--fork-session");
  expect(call).toContain("💻 表示A/デザイン担当");
  expect(call.slice(-2)).toEqual(["--", "余白を整える"]);
  expect((await den.eventDesk.get(worker.id)).events.map(({ text }) => text)).toContain("まっさらな状態で始めた");
});

test("引き継ぎ元を選んだ split は、引き継ぎ元に日記を頼み、届いた日記を最初の指示に添えて担当を起こす。引き継ぎ元は動き続ける", async () => {
  h.liaisonOn = true;
  const den = await manager([repo("a")]);
  await online(den, "a");
  h.calls.length = 0;
  const wait = await den.powerDesk.split("a", "デザイン担当", "余白を整える", "o/a");
  expect(wait).toEqual({ id: expect.stringMatching(/^a--[a-z0-9]{5}$/), repo: "a", name: "デザイン担当", group: null, from: "a", from_name: "💻 表示A", asked_at: expect.any(Number) });
  // 日記が届くまでは起こさず、一覧にも出さない。待っている分は daemon.splits に出す
  expect(h.calls).toEqual([]);
  expect((await den.personaDesk.list()).map((row) => row.id)).toEqual(["a"]);
  expect((await den.daemon()).splits).toEqual([wait]);
  // 同じ名前は、日記を待っている間も重ねない
  expect(await code(den.powerDesk.split("a", "デザイン担当", "", null))).toBe("conflict");

  const { notices } = await den.noticeDesk.notices(0);
  expect(notices).toHaveLength(1);
  expect(notices[0]!.to).toBe("💻 表示A");
  expect(notices[0]!.text).toContain("引き継ぎの日記の依頼です");
  expect(notices[0]!.text).toContain(wait.id);
  expect(notices[0]!.text).toContain("den:hikitsugi");
  // 一度届けたら重ねない
  expect((await den.noticeDesk.notices(0)).notices).toEqual([]);

  // 待っていない受け取り番号は受け取らない
  expect(await code(den.napDesk.diary("a", "日記", "a--zzzzz"))).toBe("not_found");
  const saved = await den.napDesk.diary("a", "## 人柄\n僕。\n", wait.id);
  expect(saved).toMatchObject({ id: "a", split: wait.id, usable: false });
  expect(saved.file).toBe(join(h.dir, "handoffs", basename(saved.file)));
  expect(basename(saved.file).startsWith(`${wait.id}-`)).toBe(true);
  expect(await Bun.file(saved.file).text()).toBe("## 人柄\n僕。\n");
  // 同じ番号で 2 度は受け取らない
  expect(await code(den.napDesk.diary("a", "日記", wait.id))).toBe("not_found");
  await settleSplit(den);

  const worker = await den.eventDesk.get(wait.id);
  expect([worker.role, worker.origin?.from]).toEqual(["デザイン担当", "a"]);
  expect(worker.events.map(({ text }) => text)).toContain("💻 表示A の日記から始めた");
  const call = h.calls.find((args) => args[0] === "--bg")!;
  expect(call).not.toContain("--fork-session");
  expect(call).toContain("💻 表示A/デザイン担当");
  expect(call).toContain(`Read(/${saved.file})`);
  const prompt = call.at(-1)!;
  expect(prompt).toContain(saved.file);
  expect(prompt).toContain("💻 表示A");
  expect(prompt.endsWith("余白を整える")).toBe(true);
  // 引き継ぎ元は止めず、ひと眠りの日記にもしない
  expect(h.calls.some((args) => args[0] === "stop")).toBe(false);
  expect(stateOf(den).core.store.get("a")?.diary).toBeUndefined();
  const main = (await den.eventDesk.get("a")).events.map(({ text }) => text);
  expect(main).toContain("「デザイン担当」を増やすため、日記を頼んだ");
  expect(main).toContain("「デザイン担当」に渡す日記を受け取った");
  expect(main).toContain("「デザイン担当」を増やした");
  expect((await den.daemon()).splits).toEqual([]);
});

test("オフラインの引き継ぎ元は、日記のためにオンにし、書き終えたらオフに戻す。担当からも引き継げる", async () => {
  h.liaisonOn = true;
  const den = await manager([repo("a")]);
  const helper = await den.powerDesk.split("a", "調査係", "", null);
  await den.powerDesk.turnOff(helper.id);
  h.calls.length = 0;
  const wait = await den.powerDesk.split("a", "設計係", "", helper.id);
  expect(wait.from_name).toBe("💻 表示A/調査係");
  expect(h.calls).toEqual([["--bg", "--resume", helper.session_id!]]);
  expect((await den.eventDesk.get(helper.id)).events.map(({ text }) => text)).toContain("日記を頼むためにオンにした");
  await den.napDesk.diary(helper.id, "## 人柄\n私。\n", wait.id);
  await settleSplit(den);
  expect((await den.eventDesk.get(wait.id)).origin?.from).toBe(helper.id);
  const after = await den.eventDesk.get(helper.id);
  expect(after.state).toBe("offline");
  expect(after.events.map(({ text }) => text)).toContain("日記を書き終えたのでオフに戻した");
  // 手でオフにしたフラグは付けない
  expect(after.caffeinate).toBe(false);
});

test("手でオンにし直した引き継ぎ元は、日記を書いた後もオフに戻さない", async () => {
  h.liaisonOn = true;
  const den = await manager([repo("a")]);
  await den.powerDesk.turnOn("a");
  await den.powerDesk.turnOff("a");
  const wait = await den.powerDesk.split("a", "設計係", "", "a");
  await den.powerDesk.turnOn("a");
  await den.napDesk.diary("a", "日記", wait.id);
  await settleSplit(den);
  expect((await den.eventDesk.get("a")).state).not.toBe("offline");
});

test("日記が SPLIT_DIARY_WAIT で届かなければ増やすのをやめ、依頼も捨てる", async () => {
  h.liaisonOn = true;
  const den = await manager([repo("a")]);
  await den.powerDesk.turnOn("a");
  const wait = await den.powerDesk.split("a", "設計係", "", "a");
  h.clock += SPLIT_DIARY_WAIT;
  await den.tick();
  expect((await den.daemon()).splits).toEqual([]);
  const events = (await den.eventDesk.get("a")).events;
  expect(events.find(({ text }) => text.startsWith("「設計係」に渡す日記が"))?.tags).toEqual(["den", "alert"]);
  expect(await code(den.napDesk.diary("a", "日記", wait.id))).toBe("not_found");
  await Bun.write(join(h.dir, "logs", "a.log"), `${new Date(h.clock).toISOString()} Heartbeat sent\n`);
  expect((await den.noticeDesk.notices(0)).notices).toEqual([]);
  // やめた名前は使える
  expect((await den.powerDesk.split("a", "設計係", "", null)).role).toBe("設計係");
});

test("日記のためにオンにした引き継ぎ元は枠に数えない。空きが 1 つでも、日記が届けば担当を起こせる", async () => {
  h.liaisonOn = true;
  const den = await manager([repo("a")], 2);
  await den.powerDesk.turnOn("a");
  const helper = await den.powerDesk.split("a", "調査係", "", null);
  await den.powerDesk.turnOff(helper.id);
  const wait = await den.powerDesk.split("a", "設計係", "", helper.id);
  await den.napDesk.diary(helper.id, "日記", wait.id);
  await settleSplit(den);
  expect((await den.eventDesk.get(wait.id)).role).toBe("設計係");
  expect((await den.eventDesk.get("a")).events.some(({ text }) => text.startsWith("「設計係」を増やせなかった"))).toBe(false);
});

test("同じ引き継ぎ元に 2 件頼んだら、2 件とも日記が届くまでオフに戻さない", async () => {
  h.liaisonOn = true;
  const den = await manager([repo("a")]);
  const helper = await den.powerDesk.split("a", "調査係", "", null);
  await den.powerDesk.turnOff(helper.id);
  const first = await den.powerDesk.split("a", "設計係", "", helper.id);
  const second = await den.powerDesk.split("a", "試験係", "", helper.id);
  await den.napDesk.diary(helper.id, "日記 1", first.id);
  await settleSplit(den);
  expect((await den.eventDesk.get(helper.id)).state).not.toBe("offline");
  await den.napDesk.diary(helper.id, "日記 2", second.id);
  await settleSplit(den);
  expect((await den.eventDesk.get(helper.id)).state).toBe("offline");
  expect([(await den.eventDesk.get(first.id)).role, (await den.eventDesk.get(second.id)).role]).toEqual(["設計係", "試験係"]);
});

test("会議中で日記のためにオンにした引き継ぎ元をオフに戻せなかったら、会議の後の見回りで戻す", async () => {
  h.liaisonOn = true;
  const den = await manager([repo("a")]);
  const helper = await den.powerDesk.split("a", "調査係", "", null);
  await den.powerDesk.turnOff(helper.id);
  const wait = await den.powerDesk.split("a", "設計係", "", helper.id);
  const { ongoing } = stateOf(den);
  ongoing.key = "1";
  await den.napDesk.diary(helper.id, "日記", wait.id);
  await settleSplit(den);
  expect((await den.eventDesk.get(helper.id)).state).not.toBe("offline");
  ongoing.key = null;
  h.clock += 30_000;
  await den.tick();
  expect((await den.eventDesk.get(helper.id)).events.map(({ text }) => text)).toContain("日記を書き終えたのでオフに戻した");
  expect((await den.eventDesk.get(helper.id)).state).toBe("offline");
});

test("接続中の引き継ぎ元は起こし直さず、オンにしたフラグも付けない", async () => {
  h.liaisonOn = true;
  const den = await manager([repo("a")]);
  await den.powerDesk.turnOn("a");
  await den.powerDesk.turnOff("a");
  den.personaDesk.markStarting("a");
  h.calls.length = 0;
  const wait = await den.powerDesk.split("a", "設計係", "", "a");
  expect(h.calls).toEqual([]);
  expect(stateOf(den).core.store.get("a")?.meetingQuiet).toBeUndefined();
  expect((await den.daemon()).splits.map(({ id }) => id)).toEqual([wait.id]);
});

test("引き継ぎの日記は手元にだけ書き、設定の handoffs/ には書かない", async () => {
  h.liaisonOn = true;
  h.canonGit = new FakeGit(() => h.clock);
  const den = await manager([repo("a")]);
  await den.powerDesk.turnOn("a");
  const wait = await den.powerDesk.split("a", "設計係", "", "a");
  const saved = await den.napDesk.diary("a", "日記", wait.id);
  expect(saved.canon_file).toBeNull();
  expect(await Bun.file(join(h.dir, "config", "handoffs", `${wait.id}.md`)).exists()).toBe(false);
  expect(await Bun.file(saved.file).text()).toBe("日記\n");
});

test("split の引き継ぎ元は、同じリポジトリの起動したメインか担当。連絡係のない den では頼めない", async () => {
  h.liaisonOn = true;
  const den = await manager([repo("a"), repo("b")]);
  expect(await code(den.powerDesk.split("a", "担当", "", "a"))).toBe("invalid"); // まだ起動していない
  await den.powerDesk.turnOn("b");
  expect(await code(den.powerDesk.split("a", "担当", "", "b"))).toBe("invalid");
  expect(await code(den.powerDesk.split("a", "担当", "", "a--nope"))).toBe("not_found");
  await online(den, "a");
  expect((await den.eventDesk.get("a")).state).toBe("online");
  await failHeartbeats("a");
  expect(await code(den.powerDesk.split("a", "担当", "", "a"))).toBe("conflict");
  expect((await den.daemon()).splits).toEqual([]);
  h.liaisonOn = false;
  const plain = await manager([repo("a")]);
  expect(await code(plain.powerDesk.split("a", "別", "", "a"))).toBe("unavailable");
  expect([splitFrom({}), splitFrom({ from: null }), splitFrom({ from: "" }), splitFrom({ from: "a" })]).toEqual([null, null, null, "a"]);
});

test("保存した origin は引き継ぎ元の形だけを読む。分裂の fork の形は読まない", () => {
  expect(originOf({ from: "a--x", at: 1 })).toEqual({ from: "a--x", at: 1 });
  expect(originOf({ from: null, at: 1 })).toEqual({ from: null, at: 1 });
  for (const saved of [null, undefined, {}, { fork: true }, { fork: true, at: 2 }, { fork: false, at: 2 }, { from: 1, at: 1 }]) expect(originOf(saved)).toBeNull();
});

test("split は同名の担当を拒否する", async () => {
  const den = await manager([repo("a")]);
  await den.powerDesk.split("a", "担当", "", null);
  expect(await code(den.powerDesk.split("a", "担当", "", null))).toBe("conflict");
  expect(await code(den.powerDesk.split("a", " ", "", null))).toBe("invalid");
});

test("split は長い名前と、オプションに見える名前を拒否する", async () => {
  const den = await manager([repo("a")]);
  expect(await code(den.powerDesk.split("a", "あ".repeat(21), "", null))).toBe("invalid");
  expect(await code(den.powerDesk.split("a", "--dangerously-skip-permissions", "", null))).toBe("invalid");
  expect(await code(den.powerDesk.split("a", "担当\n指示", "", null))).toBe("invalid");
  expect(h.calls).toEqual([]);
});

test("tick は最終活動が新しい順に、DEN_CAFFEINATE 人だけをオンにする", async () => {
  const den = await manager([repo("a"), repo("b"), repo("c")], 10, 2);
  for (const name of ["a", "b", "c"]) await den.powerDesk.turnOn(name);
  await active("a", "000000a0-session", 1000);
  await active("b", "000000a1-session", 3000);
  await active("c", "000000a2-session", 2000);
  expect((await den.personaDesk.list()).map((row) => [row.id, row.caffeinate])).toEqual([["a", false], ["b", true], ["c", true]]);
  for (const job of h.jobs) job.pid = null; // Claude Code が止めた
  h.calls.length = 0;
  await den.tick();
  expect(h.calls).toEqual([["--bg", "--resume", "000000a1-session"], ["--bg", "--resume", "000000a2-session"]]);
  expect((await den.eventDesk.get("b")).events[0]?.text).toBe("コーヒーを飲みました");
});

test("tick は対象外の人格を止めない", async () => {
  const den = await manager([repo("a"), repo("b")], 10, 1);
  await den.powerDesk.turnOn("a");
  await den.powerDesk.turnOn("b");
  await active("a", "000000a0-session", 1000);
  await active("b", "000000a1-session", 2000);
  h.calls.length = 0;
  await den.tick();
  expect(h.calls).toEqual([]);
});

test("tick は活動のない人格をオンにしない", async () => {
  const den = await manager([repo("a")]);
  await den.tick();
  expect(h.calls).toEqual([]);
  expect((await den.eventDesk.get("a")).caffeinate).toBe(false);
});

test("手でオフにした人格は、den を起動し直しても次に手でオンにするまで対象から外れる", async () => {
  const before = await manager([repo("a"), repo("b")], 10, 1);
  await before.powerDesk.turnOn("a");
  await before.powerDesk.turnOn("b");
  await active("a", "000000a0-session", 2000);
  await active("b", "000000a1-session", 1000);
  await before.powerDesk.turnOff("a");
  h.jobs[1]!.pid = null;

  const den = await manager([repo("a"), repo("b")], 10, 1);
  expect((await den.personaDesk.list()).map((row) => row.caffeinate)).toEqual([false, false]);
  h.calls.length = 0;
  await den.tick();
  expect(h.calls).toEqual([]);

  await den.powerDesk.turnOn("a");
  expect((await den.eventDesk.get("a")).caffeinate).toBe(true);
});

test("サポートはどのリポジトリにも属さない人格として一覧に入る", async () => {
  h.support = { dir: join(h.dir, "config") };
  const den = await manager([repo("a"), repo("den")]);
  const rows = await den.personaDesk.list();
  expect(rows.find((row) => row.id === SUPPORT_ID)).toMatchObject({ repo: SUPPORT_ID, repo_full: "", emoji: "🛟", display_name: "サポート", role: null, group: null, repo_group: null, state: "offline" });
  // サポートは分けられない
  expect(await code(den.powerDesk.split(SUPPORT_ID, "担当", "", null))).toBe("invalid");
});

test("サポートは利用者の設定を読まずに起動し、利用者の設定から許可・sandbox・フックを除いたものに、権限とメモリの場所を足して渡す", async () => {
  h.support = { dir: join(h.dir, "config"), denCommands: ["/opt/den/dist/den"] };
  h.memoryRoot = join(h.dir, "config", "memory");
  await Bun.write(
    join(h.dir, ".claude", "settings.json"),
    JSON.stringify({
      permissions: { allow: ["Bash(git *)", "WebFetch"] },
      sandbox: { enabled: false },
      hooks: { PreToolUse: [] },
      enableAllProjectMcpServers: true,
      enabledMcpjsonServers: ["x"],
      enabledPlugins: { "den@den": true },
      remoteControlAtStartup: true,
      env: { TOKEN: "x" },
    }),
  );
  const den = await manager([repo("a")]);
  await den.powerDesk.wakeSupport();
  expect(h.calls).toHaveLength(1);
  const start = h.calls[0]!;
  expect(start).toContain("🛟 サポート");
  // 指示はシステムプロンプトで渡し、チャットの最初はあいさつだけ。den の実行ファイルの絶対パスを伝える（den のスキルはそれで den を打つ）
  expect(start.slice(-2)).toEqual(["--", SUPPORT_HELLO]);
  expect(systemPromptOf(start)).toBe(supportPrompt("/opt/den/dist/den"));
  // 指示は、今できることの名前と、サポートのスキルを使うことと den の実行ファイルの打ち方だけ（進め方はスキルに書く）。スキルがなければ診断してプラグインの更新を頼ませる
  expect(supportPrompt("/opt/den/dist/den")).toContain("`/opt/den/dist/den doctor --json`");
  expect(supportPrompt("/opt/den/dist/den")).toContain("`/opt/den/dist/den`");
  expect(supportPrompt("/opt/den/dist/den")).toContain(`\`${SUPPORT_SKILL}\``);
  expect(start.slice(start.indexOf("--setting-sources"), start.indexOf("--setting-sources") + 4)).toEqual(["--setting-sources", "project,local", "--settings", supportSettingsFile()]);
  expect(start.filter((arg) => arg === "--settings")).toHaveLength(1);
  expect(h.configDirs).toEqual([undefined]);
  expect((await readConfig()).projects?.[join(h.dir, "config")]?.hasTrustDialogAccepted).toBe(true);
  const root = `/${join(h.dir, "config")}`;
  expect(await Bun.file(supportSettingsFile()).json()).toEqual({
    enabledPlugins: { "den@den": true },
    remoteControlAtStartup: true,
    env: { TOKEN: "x" },
    autoMemoryDirectory: join(h.dir, "config", "memory", SUPPORT_ID),
    permissions: {
      defaultMode: "dontAsk",
      allow: [
        `Read(${root}/**)`,
        // コマンドフィルターの調整で、人格の打った Bash のコマンドを読む（各プロファイルのトランスクリプト。書く許可は足さない）
        `Read(/${join(h.dir, ".claude", "projects")}/**)`,
        // 会議の議長として、各リポジトリのメモリの元のファイルを書く（メモリの置き場所の下）
        `Edit(${root}/memory/**)`,
        // コマンドフィルターの調整で、利用者の例の一覧だけを直す（ルールのファイルは den filter build --user が書く）
        `Edit(${root}/filter.md)`,
        "Bash(den *)",
        "Bash(/opt/den/dist/den *)",
        // dontAsk でも den のプラグインのスキルは確かめずに使う
        "Skill(den:support)",
        "Skill(den:oyasumi)",
        "Skill(den:den)",
        "Skill(den:nap)",
        "Skill(den:meeting)",
        "mcp__plugin_den_den__*",
      ],
      // 共有のメモリは、容量を確かめる den のツールでだけ書く
      deny: [`Edit(${root}/memory/_shared/**)`, `Edit(${root}/memory/_den/**)`],
      additionalDirectories: [join(h.dir, ".claude", "projects")],
      blockReadsOutsideWorkingDirectories: true,
    },
  });
  expect((await stat(supportSettingsFile())).mode & 0o777).toBe(0o600);
  // 作業ディレクトリには Claude の設定を書かない
  expect(await Bun.file(join(h.dir, "config", ".claude", "settings.json")).exists()).toBe(false);
  expect((await den.eventDesk.get(SUPPORT_ID)).state).not.toBe("offline");

  // 同じセッションを再開する前にも、利用者の設定の変わった分を書き直す（起動したときのオプションのファイルを読むため）
  await den.powerDesk.turnOff(SUPPORT_ID);
  await Bun.write(join(h.dir, ".claude", "settings.json"), JSON.stringify({ enabledPlugins: { "den@den": false } }));
  h.calls.length = 0;
  await den.powerDesk.turnOn(SUPPORT_ID);
  // システムプロンプトの指示は再開でも引き継がれるので、渡し直さない（あいさつも送らない）
  expect(h.calls[0]).toEqual(["--bg", "--resume", expect.any(String)]);
  expect((await Bun.file(supportSettingsFile()).json()).enabledPlugins).toEqual({ "den@den": false });
});

test("コンソールからサポートをオフにすると、den を起動し直しても起こさない", async () => {
  h.support = { dir: join(h.dir, "config") };
  const before = await manager([repo("a")]);
  await before.powerDesk.wakeSupport();
  const path = transcriptPath(profileDir(null), join(h.dir, "config"), (await before.eventDesk.get(SUPPORT_ID)).session_id!);
  await mkdir(dirname(path), { recursive: true });
  await Bun.write(path, `${JSON.stringify({ type: "assistant", timestamp: new Date(1000_000).toISOString() })}\n`);
  expect((await before.eventDesk.get(SUPPORT_ID)).caffeinate).toBe(true);
  await before.powerDesk.turnOff(SUPPORT_ID);

  const den = await manager([repo("a")]);
  h.calls.length = 0;
  expect(await den.powerDesk.wakeSupport()).toBe(false);
  await den.tick();
  expect(h.calls).toEqual([]);
  expect((await den.eventDesk.get(SUPPORT_ID)).state).toBe("offline");
});

test("サポートは、まだ一度も起動していなければ den を起動するたびに起こし、起こせなかったら次にまた試す。起動したことがあれば起こさない", async () => {
  h.support = { dir: join(h.dir, "config") };
  // 人格の一覧がもうあっても、サポートがまだ起動していなければ起こす
  await (await manager([repo("a")])).powerDesk.turnOn("a");
  h.startFailure = "サインインしていません";
  const failed = await manager([repo("a")]);
  expect(await code(failed.powerDesk.wakeSupport())).toBe("claude_failed");
  // 起こせなかった理由は、コンソールで見える記録に残す
  expect((await failed.eventDesk.get(SUPPORT_ID)).events[0]).toMatchObject({ text: expect.stringContaining("自動でオンにできなかった: "), tags: ["den", "alert"] });
  h.startFailure = null;
  const retried = await manager([repo("a")]);
  h.calls.length = 0;
  expect(await retried.powerDesk.wakeSupport()).toBe(true);
  expect(h.calls).toHaveLength(1);
  // 起動したことがあれば、止まっていても起こさない（自動復帰に任せる）
  for (const job of h.jobs) job.pid = null;
  const again = await manager([repo("a")]);
  h.calls.length = 0;
  expect(await again.powerDesk.wakeSupport()).toBe(false);
  expect(h.calls).toEqual([]);
});

test("一度も起動しないまま手でオフにしたサポートは、den を起動しても起こさない", async () => {
  h.support = { dir: join(h.dir, "config") };
  await (await manager([])).powerDesk.turnOff(SUPPORT_ID);
  const den = await manager([]);
  h.calls.length = 0;
  expect(await den.powerDesk.wakeSupport()).toBe(false);
  expect(h.calls).toEqual([]);
});

test("サポートの issue と PR は空で返し、オンラインでも GitHub に問い合わせない", async () => {
  h.support = { dir: join(h.dir, "config") };
  const den = await manager([]);
  await den.powerDesk.wakeSupport();
  const asked: string[][] = [];
  h.gh = async (args) => {
    asked.push(args);
    return { code: 0, stdout: "[]", stderr: "" };
  };
  await den.githubDesk.pollWork();
  expect(asked).toEqual([]);
  expect(await den.issueDesk.work(SUPPORT_ID)).toMatchObject({ repo: SUPPORT_ID, repo_full: "", issues: [], queues: {}, pulls: [], closed_pulls: [] });
  // issue を扱うツールは断り、GitHub に問い合わせない
  expect(await code(den.queueDesk.setActive(SUPPORT_ID, 1, true))).toBe("invalid");
  expect(await code(den.queueDesk.queueIssue(SUPPORT_ID, 1, undefined))).toBe("invalid");
  expect(await code(den.queueDesk.unqueueIssue(SUPPORT_ID, 1))).toBe("invalid");
  expect(await code(den.queueDesk.advanceIssue(SUPPORT_ID, 1, SUPPORT_ID))).toBe("invalid");
  expect(await code(den.issueDesk.setLater(SUPPORT_ID, 1, true))).toBe("invalid");
  expect(await code(den.issueDesk.acceptIssue(SUPPORT_ID, 1))).toBe("invalid");
  expect(await code(den.issueDesk.requestReview(SUPPORT_ID, 1))).toBe("invalid");
  expect(await code(den.mergeDesk.setMerge(SUPPORT_ID, "all", undefined))).toBe("invalid");
  expect(await code(den.mergeDesk.setMerge(SUPPORT_ID, undefined, undefined, { add: 1 }))).toBe("invalid");
  expect(asked).toEqual([]);
  // コンソールがサポートの issue と PR のリビジョンを比べられる
  expect((await den.daemon()).work_rev[SUPPORT_ID]).toBe((await den.issueDesk.work(SUPPORT_ID)).work_rev);
});

test("サポートのひと眠りでは、作業ディレクトリ（正本）の中の日記を読ませる", async () => {
  h.canonGit = new FakeGit(() => h.clock);
  h.support = { dir: join(h.dir, "config") };
  const den = await manager([]);
  await den.powerDesk.wakeSupport();
  const previous = h.jobs.at(-1)!.id;
  await askedOyasumi(den, SUPPORT_ID, "## 人柄\n落ち着いて話す。");
  const file = join(h.dir, "config", "handoffs", `${SUPPORT_ID}.md`);
  const start = h.calls.findLast((args) => args.includes("--allowedTools"))!;
  expect(start).toContain(diaryReadRule(file));
  // ひと眠りの指示もシステムプロンプトで渡し、チャットの最初はあいさつだけ
  expect(start.slice(-2)).toEqual(["--", SUPPORT_MORNING]);
  const system = systemPromptOf(start);
  expect(system).toBe(supportWakePrompt(file, `https://claude.ai/code/session_${previous}`, "den"));
  // ひと眠りでも、利用者の設定を読まずに、サポートの設定のファイルで起動する
  expect(start.slice(start.indexOf("--setting-sources"), start.indexOf("--setting-sources") + 4)).toEqual(["--setting-sources", "project,local", "--settings", supportSettingsFile()]);
  // ひと眠りの指示でも、サポートのスキルを使うことと den の実行ファイルを伝える
  expect(system.endsWith(`\n\n${supportNotes("den")}`)).toBe(true);
  // 書く許可を出す日記は、den がサポートの保存した日記として読むものと同じパス
  const allow = ((await Bun.file(supportSettingsFile()).json()) as { permissions: { allow: string[] } }).permissions.allow;
  expect(allow).toContain(`Edit(/${file})`);
});

test("正本に書けなかったサポートのひと眠りは、その回の日記 1 本だけをメモリの場所にコピーして読ませ、正本に書けたらコピーを消す", async () => {
  h.canonGit = new FakeGit(() => h.clock);
  h.support = { dir: join(h.dir, "config") };
  h.memoryRoot = join(h.dir, "config", "memory");
  const den = await manager([]);
  await den.powerDesk.wakeSupport();
  // 正本の handoffs/ をファイルにして、正本に書けなくする
  await Bun.write(join(h.dir, "config", "handoffs"), "");
  h.calls.length = 0;
  await askedOyasumi(den, SUPPORT_ID, "## 人柄\n落ち着いて話す。");
  const copy = join(h.dir, "config", "memory", SUPPORT_ID, "oyasumi-diary.md");
  const start = h.calls.find((args) => args.includes("--allowedTools"))!;
  expect(start).toContain(diaryReadRule(copy));
  expect(systemPromptOf(start)).toContain(copy);
  expect(start).not.toContain("--add-dir");
  expect(await Bun.file(copy).text()).toBe("## 人柄\n落ち着いて話す。\n");
  expect((await stat(copy)).mode & 0o777).toBe(0o600);

  await unlink(join(h.dir, "config", "handoffs"));
  h.calls.length = 0;
  await askedOyasumi(den, SUPPORT_ID, "## 人柄\n次の日記。");
  expect(h.calls.find((args) => args.includes("--allowedTools"))).toContain(diaryReadRule(join(h.dir, "config", "handoffs", `${SUPPORT_ID}.md`)));
  expect(await Bun.file(copy).exists()).toBe(false);
});

test("personas.json の offByHand は、den を起動し直しても残り、手でオフにした人格は対象から外れたまま。前の名前の sleptByHand は読まない", async () => {
  const path = join(h.dir, "personas.json");
  const row = (id: string, extra: Record<string, unknown>) => ({ id, repo: id, role: null, group: null, origin: null, sessionId: `${id}-session`, jobId: `${id}-job`, edited: [], ...extra });
  await Bun.write(path, JSON.stringify([row("a", { offByHand: true }), row("b", { offByHand: false }), row("c", { offByHand: false, sleptByHand: true })]));
  await active("a", "a-session", 3000);
  await active("b", "b-session", 2000);
  await active("c", "c-session", 1000);

  // 枠は 3 人分あるので、a が外れるのは手でオフにしたフラグのため
  const den = await manager([repo("a"), repo("b"), repo("c")], 10, 3);
  expect((await den.personaDesk.list()).map((row) => [row.id, row.state, row.caffeinate])).toEqual([["a", "offline", false], ["b", "offline", true], ["c", "offline", true]]);

  // 見回りでは、b と c をオンにする
  h.calls.length = 0;
  await den.tick();
  expect(h.calls).toEqual([["--bg", "--resume", "b-session"], ["--bg", "--resume", "c-session"]]);
});

test("手でオフにしても次の人格がオンにならない", async () => {
  const den = await manager([repo("a"), repo("b"), repo("c")], 10, 2);
  for (const name of ["a", "b", "c"]) await den.powerDesk.turnOn(name);
  await active("a", "000000a0-session", 3000);
  await active("b", "000000a1-session", 2000);
  await active("c", "000000a2-session", 1000);
  await den.powerDesk.turnOff("a");
  expect((await den.personaDesk.list()).map((row) => row.caffeinate)).toEqual([false, true, false]);
  for (const job of h.jobs) job.pid = null;
  h.calls.length = 0;
  await den.tick();
  expect(h.calls).toEqual([["--bg", "--resume", "000000a1-session"]]);
});

test("turnOn が枠で拒否されたら、手でオフにした状態を保つ", async () => {
  const den = await manager([repo("a"), repo("b")], 1);
  await den.powerDesk.turnOn("a");
  await active("a", "000000a0-session", 1000);
  await den.powerDesk.turnOff("a");
  await den.powerDesk.turnOn("b");
  expect(await code(den.powerDesk.turnOn("a"))).toBe("slots_full");
  expect((await den.eventDesk.get("a")).caffeinate).toBe(false);
});

test("エラーの人格の turnOn は、上限を超えているとき、止める前に拒否する", async () => {
  const den = await manager([repo("a"), repo("b")], 1);
  await den.powerDesk.turnOn("a");
  await den.powerDesk.turnOff("a");
  await den.powerDesk.turnOn("b");
  h.jobs[0]!.pid = 998; // 枠の外で a が動いている
  await failHeartbeats("a");
  expect((await den.eventDesk.get("a")).state).toBe("error");
  h.calls.length = 0;
  expect(await code(den.powerDesk.turnOn("a"))).toBe("slots_full");
  expect(h.calls).toEqual([]);
});

test("personas.json の知らないフィールド（pinned・events など）は読まず、欠けたフィールドは既定にする", async () => {
  const path = join(h.dir, "personas.json");
  await Bun.write(path, JSON.stringify([{ id: "a", repo: "a", role: null, origin: null, pinned: true, sessionId: null, jobId: null, events: [] }]));
  const store = new Store(path);
  await store.load();
  expect(store.get("a")).toEqual({ id: "a", repo: "a", role: null, group: null, origin: null, offByHand: false, sessionId: null, jobId: null, transcript: null });
});

test("90 日より古い記録を見回りで消す。件数の上限はない", async () => {
  const den = await manager([repo("a")]);
  await den.personaDesk.list();
  const base = h.clock;
  for (let i = 0; i < 600; i++) h.events!.add("a", { at: base + i * 1000, kind: "den", text: `e${i}`, tags: ["den"] });
  h.events!.add("a", { at: 1, kind: "den", text: "古い", tags: ["den"] });
  h.clock = base + EVENTS_RETAIN_MS - 100;
  await den.tick();
  const detail = await den.eventDesk.get("a");
  expect(detail.events.length).toBe(100);
  expect(detail.events_range).toEqual({ oldest: 1, newest: 600 }); // 「古い」（seq 601）は消え、600 件は残る
  h.clock = base + EVENTS_RETAIN_MS + 99_500;
  await den.tick();
  expect((await den.eventDesk.get("a")).events_range).toEqual({ oldest: 101, newest: 600 }); // 消すのは時刻で見る
});

test("退かせた人格の記録は消さず、同じ id で作り直したら続きとして並べる。90 日で消える", async () => {
  const den = await manager([repo("a")]);
  await den.powerDesk.turnOn("a");
  const worker = await den.powerDesk.split("a", "サブ", "", null);
  await den.powerDesk.turnOff(worker.id);
  const before = (await den.eventDesk.get(worker.id)).events;
  expect(before.length).toBeGreaterThan(0);
  await den.powerDesk.retire(worker.id);
  expect((await den.eventDesk.get("a")).events[0]!.text).toBe("「サブ」がおいとました");
  // 人格の記録は残る（リポジトリの記録「「サブ」を増やした」は担当のものではない）
  expect(h.events!.list(worker.id)).toEqual(before.filter((event) => event.scope === undefined));
  expect(h.events!.mark(worker.id)).toBeNull(); // 読み取り位置は消す

  // 同じ id の担当がまた den の記録に入ったら、前の記録の続きとして並べる
  const path = join(h.dir, "personas.json");
  const rows = (await Bun.file(path).json()) as object[];
  await Bun.write(path, JSON.stringify([...rows, { id: worker.id, repo: "a", role: "サブ", origin: null, sessionId: null, jobId: null }]));
  const again = await manager([repo("a")]);
  await again.powerDesk.turnOff(worker.id);
  const after = (await again.eventDesk.get(worker.id)).events;
  // 間に、リポジトリの記録「「サブ」がおいとました」が混ざる
  expect(after.slice(0, 2).map((event) => event.text)).toEqual(["オフにした", "「サブ」がおいとました"]);
  expect(after.slice(2)).toEqual(before);

  // 90 日たてば消える
  h.clock += EVENTS_RETAIN_MS + 1000;
  await again.tick();
  expect(h.events!.range(worker.id)).toEqual({ oldest: null, newest: null });
});

test("読み取り位置は personas.json に書かず den.db に持ち、起動し直しても den.db の位置から続きを読む。personas.json の transcript・events は読まない", async () => {
  const path = join(h.dir, "personas.json");
  // personas.json の読み取り位置と記録のフィールドは読まない
  const old = { sessionId: "000000ff-session", offset: 0, compactions: 2, sends: { t1: "🔧 dotfiles" }, webs: {} };
  const legacy = [{ seq: 1, at: 10, text: "コーヒーを飲みました", tags: ["den"], url: null }];
  await Bun.write(path, JSON.stringify([{ id: "a", repo: "a", role: null, origin: null, sessionId: "000000ff-session", jobId: "000000ff", transcript: old, events: legacy, eventSeq: 1 }]));
  h.jobs.push({ id: "000000ff", sessionId: "000000ff-session", pid: h.nextPid++ });
  const den = await manager([repo("a")]);
  expect(h.events!.mark("a")).toBeNull();
  expect(h.events!.list("a")).toEqual([]);
  // 位置がないので初めて読む人格として、過去のやりとりは記録にしない
  await append("a", "000000ff-session", result("t1"));
  await den.tick();
  expect(await talkOf(den, "a")).toEqual([]);
  const saved = h.events!.mark("a");
  expect(saved?.sessionId).toBe("000000ff-session");
  // 次に personas.json を書くときに、古いフィールドは残らない
  const store = new Store(path);
  await store.load();
  await store.save();
  expect(((await Bun.file(path).json()) as Array<Record<string, unknown>>).some((row) => "transcript" in row || "events" in row || "eventSeq" in row)).toBe(false);
  // 起動し直しても den.db の位置から続きを読み、重ねない
  const again = await manager([repo("a")]);
  expect(h.events!.mark("a")).toEqual(saved);
  await append("a", "000000ff-session", peer("💻 b"));
  await again.tick();
  expect(await talkOf(again, "a")).toEqual(["💻 b からメッセージ"]);
});

test("den.db の読み取り位置が前の形（結果を待つフィールドが欠けている）なら、位置は残して続きから読み、前の形の結果待ちは捨てる", async () => {
  // 起動する前に読んだところ: 結果を待っている WebFetch の呼び出しまで
  await append("a", "000000ff-session", fetchOf("w1", "https://example.com/"));
  const offset = Bun.file(transcriptOf("a", "000000ff-session")).size;
  expect(offset).toBeGreaterThan(0);
  // 前の形の位置: `webs`（`uses` の前の名前）があって `uses` がなく、`rules`・`refreshes` がない
  const old = { sessionId: "000000ff-session", offset, compactions: 2, sends: {}, commands: {}, webs: { w1: { kind: "web", url: "https://example.com/" } }, tools: {} };
  const before = new Events(join(h.dir, "den.db"));
  before.database.query("INSERT INTO transcripts (persona, mark) VALUES ('a', $mark)").run({ mark: JSON.stringify(old) });
  expect(before.mark("a")).toEqual({ sessionId: "000000ff-session", offset, compactions: 2, sends: {}, commands: {}, rules: {}, uses: {}, tools: {}, refreshes: {} });
  before.close();
  await Bun.write(join(h.dir, "personas.json"), JSON.stringify([{ id: "a", repo: "a", role: null, origin: null, sessionId: "000000ff-session", jobId: "000000ff" }]));
  h.jobs.push({ id: "000000ff", sessionId: "000000ff-session", pid: h.nextPid++ });
  const den = await manager([repo("a")]);
  // 起動の後の追記は取得し、前の形で待っていた WebFetch の結果は記録にしない
  await append("a", "000000ff-session", toolResult("w1"), peer("💻 b"));
  await den.tick();
  expect(await talkOf(den, "a")).toEqual(["💻 b からメッセージ"]);
  expect(await webOf(den, "a")).toEqual([]);
  expect((await den.eventDesk.get("a")).compactions).toBe(2);
});

test("den.db の読み取り位置が JSON として読めない（途中で切れている）なら、起動は止めず、位置の記録がない人格と同じく読む", async () => {
  await append("a", "000000ff-session", peer("💻 b"));
  const before = new Events(join(h.dir, "den.db"));
  before.database.query("INSERT INTO transcripts (persona, mark) VALUES ('a', $mark)").run({ mark: '{"sessionId":"000000ff-sess' });
  before.close();
  await Bun.write(join(h.dir, "personas.json"), JSON.stringify([{ id: "a", repo: "a", role: null, origin: null, sessionId: "000000ff-session", jobId: "000000ff" }]));
  h.jobs.push({ id: "000000ff", sessionId: "000000ff-session", pid: h.nextPid++ });
  // 起動は止めず、人格と、位置の記録がない人格として読むことを den のログに 1 行残す
  let den!: Manager;
  const logs = await errorsOf(async () => {
    den = await manager([repo("a")]);
  });
  expect(logs).toEqual(["talk: a のカーソルを読めないので、カーソルの記録がない人格として読みます（SyntaxError: JSON Parse error: Unterminated string）"]);
  // 位置がないので初めて読む人格として、過去のやりとりは記録にせず、位置を書き直す
  await den.tick();
  expect(await talkOf(den, "a")).toEqual([]);
  expect(h.events!.mark("a")).toMatchObject({ sessionId: "000000ff-session", offset: Bun.file(transcriptOf("a", "000000ff-session")).size });
  // その後の追記は取得する
  await append("a", "000000ff-session", peer("🔧 dotfiles"));
  await den.tick();
  expect(await talkOf(den, "a")).toEqual(["🔧 dotfiles からメッセージ"]);
});

test("トランスクリプトから検出した記録と読み取り位置は 1 つのトランザクションで書く。書けなければどちらも残さず、次の見回りで 1 回だけ足す", async () => {
  const den = await manager([repo("a")]);
  await den.powerDesk.turnOn("a");
  await append("a", "000000a0-session", peer("🔧 dotfiles"), send("t1", "💻 b"), result("t1"));
  const putMark = h.events!.putMark.bind(h.events!);
  h.events!.putMark = () => {
    throw new Error("書けない");
  };
  await den.tick();
  h.events!.putMark = putMark;
  expect(await talkOf(den, "a")).toEqual([]);
  await den.tick();
  expect(await talkOf(den, "a")).toEqual(["💻 b にメッセージ", "🔧 dotfiles からメッセージ"]);
  // 起動し直しても重ねない
  const again = await manager([repo("a")]);
  await again.tick();
  expect(await talkOf(again, "a")).toEqual(["💻 b にメッセージ", "🔧 dotfiles からメッセージ"]);
});
