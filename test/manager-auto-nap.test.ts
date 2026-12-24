// manager のテスト: 手が止まった声かけ・自動のひと眠り・モデル。下ごしらえは manager-harness.ts。
import { expect, test } from "bun:test";
import { appendFile, mkdir, unlink, utimes } from "node:fs/promises";
import { join } from "node:path";
import { transcriptPath } from "../src/transcript/logs.ts";
import { MODEL_CHOICES } from "../console/models.js";
import { Manager } from "../src/manager.ts";
import { MODELS } from "../src/state/store.ts";
import { STALL_TEXT } from "../src/desk/notice-desk.ts";
import { NAP_TEXT } from "../src/state/notice-queue.ts";
import { callTool, PANEL_TOOLS } from "../src/mcp/tools.ts";
import { active, askedOyasumi, code, day, deliverNap, failHeartbeats, fakeGh, h, issueNode, manager, napAsks, napNotices, napReady, online, profileDir, repo, stateOf, transcriptOfA, useManagerHarness } from "./manager-harness.ts";

useManagerHarness();

/** a の今のセッション（000000a0-session）のトランスクリプトの、`at` の行。`text` があれば利用者の入力、なければターンを終えた返事。 */
const rowOfA = (at: number, text?: string) =>
  text === undefined
    ? { type: "assistant", timestamp: new Date(at).toISOString(), message: { role: "assistant", stop_reason: "end_turn", content: [{ type: "text", text: "進めます" }] } }
    : { type: "user", timestamp: new Date(at).toISOString(), message: { role: "user", content: text } };
const appendOfA = (...rows: object[]) => appendFile(transcriptPath(profileDir(null), "/p/a", "000000a0-session"), rows.map((row) => `${JSON.stringify(row)}\n`).join(""));
/** 連絡係が受け取る、手が止まったお知らせの宛先。 */
const stallNotices = async (den: Manager) => (await den.noticeDesk.notices(0)).notices.filter((notice) => notice.text === STALL_TEXT).map((notice) => notice.persona);
/** 「手が止まっていると声をかけた」の記録の数。 */
const stallEvents = async (den: Manager) => (await den.eventDesk.get("a")).events.filter((event) => event.text === "手が止まっていると声をかけた").length;
/** 連絡係が届けたお知らせの、トランスクリプトの入力の文。 */
const relayed = (text: string) => `<cross-session-message from="🦜 連絡係">${text}</cross-session-message>`;

/** 11/16 の 10 時にメイン a をオンにし、10 時にターンを終えた den。`working` なら #1 を対応中にする。`liaison` で連絡係を持つかを変える。 */
async function stallReady(working = true, liaison = true) {
  fakeGh({}, { "o/a": [issueNode(1)] });
  h.liaisonOn = liaison;
  h.clock = day(0, 10);
  const den = await manager([repo("a")]);
  await online(den, "a");
  if (working) {
    await den.githubDesk.pollWork();
    await den.issueDesk.acceptIssue("a", 1);
    await den.queueDesk.setActive("a", 1, true);
  }
  await transcriptOfA([rowOfA(day(0, 10))]);
  return den;
}

test("手が止まったお知らせ: 対応中の issue を持つ人格が 15 分止まると 1 回届き、お知らせ以外の入力が入るまで重ねない（#1249）", async () => {
  const den = await stallReady();
  h.clock = day(0, 10, 14);
  await den.tick();
  expect(await stallNotices(den)).toEqual([]);
  h.clock = day(0, 10, 16);
  await den.tick();
  expect(await stallEvents(den)).toBe(0);
  expect(await stallNotices(den)).toEqual(["a"]);
  // 届けたら人格の記録に残す。ホームのタイムラインには出さない（#1250-p）
  expect(await stallEvents(den)).toBe(1);
  expect((await den.eventDesk.timeline()).events.some((event) => event.text === "手が止まっていると声をかけた")).toBe(false);
  // お知らせへの返事のターンは入力に数えない。den を起動し直しても重ねない
  await appendOfA(rowOfA(day(0, 10, 17), relayed(STALL_TEXT)), rowOfA(day(0, 10, 18)));
  h.clock = day(0, 11);
  await den.tick();
  expect(await stallNotices(den)).toEqual([]);
  const again = await manager([repo("a")]);
  await again.tick();
  expect(await stallNotices(again)).toEqual([]);
  // ほかの人格からのメッセージが入れば、また 15 分止まったときにもう一度届く
  await appendOfA(rowOfA(day(0, 11, 1), "<cross-session-message from=\"b\">続きをお願い</cross-session-message>"), rowOfA(day(0, 11, 2)));
  h.clock = day(0, 11, 10);
  await again.tick();
  expect(await stallNotices(again)).toEqual([]);
  h.clock = day(0, 11, 20);
  await again.tick();
  expect(await stallNotices(again)).toEqual(["a"]);
});

test("手が止まったお知らせ: 答えを待つ質問がある人格には届かない。答えたら届く（#1249）", async () => {
  const den = await stallReady();
  const { question } = await den.questionDesk.askQuestion("a", "A と B のどちらで進めますか", ["A", "B"], undefined, undefined);
  h.clock = day(0, 11);
  await den.tick();
  expect(await stallNotices(den)).toEqual([]);
  // コンソールから答えたら、答えを届ける前には送らない。届けた後も、渡してから 15 分たつまでは送らない（#1250-k）
  await den.questionDesk.answerQuestion(question.id, "A");
  await den.tick();
  expect(await stallNotices(den)).toEqual([]);
  await den.tick();
  expect(await stallNotices(den)).toEqual([]);
  h.clock = day(0, 11, 16);
  await den.tick();
  expect(await stallNotices(den)).toEqual(["a"]);
});

test("手が止まったお知らせ: 届ける前に入力が入ったら、積んだお知らせも外す（#1250-l）", async () => {
  const den = await stallReady();
  h.clock = day(0, 10, 16);
  await den.tick();
  await appendOfA(rowOfA(day(0, 10, 17), "続けて"), rowOfA(day(0, 10, 18)));
  h.clock = day(0, 10, 20);
  await den.tick();
  expect(await stallNotices(den)).toEqual([]);
  expect(await stallEvents(den)).toBe(0);
  h.clock = day(0, 10, 40);
  await den.tick();
  expect(await stallNotices(den)).toEqual(["a"]);
});

test("手が止まったお知らせ: 答えを待つ連絡がある人格にも届かない（#1250-a）", async () => {
  const den = await stallReady();
  await den.questionDesk.askQuestion("a", "#7 を閉じました", [], undefined, undefined, "notice");
  h.clock = day(0, 11);
  await den.tick();
  expect(await stallNotices(den)).toEqual([]);
});

test("手が止まったお知らせ: ひと眠りの通知を届けたセッションには、通知の後に入力が入るまで届かない（#1250-d）", async () => {
  const den = await stallReady();
  deliverNap(den, "a");
  await appendOfA(rowOfA(day(0, 10, 1), relayed(NAP_TEXT)), rowOfA(day(0, 10, 2)));
  h.clock = day(0, 11);
  await den.tick();
  expect(await stallNotices(den)).toEqual([]);
  // 眠らずに続け、利用者の入力が入った後にまた止まったら届く
  await appendOfA(rowOfA(day(0, 11, 1), "続けて"), rowOfA(day(0, 11, 2)));
  h.clock = day(0, 11, 20);
  await den.tick();
  expect(await stallNotices(den)).toEqual(["a"]);
});

test("手が止まったお知らせ: 対応中の issue も返事をしていない依頼もない人格には届かない（#1249）", async () => {
  const den = await stallReady(false);
  h.clock = day(0, 11);
  await den.tick();
  expect(await stallNotices(den)).toEqual([]);
});

test("手が止まったお知らせ: ターンの途中（ツールの結果を待っている）の人格には届かない（#1249）", async () => {
  const den = await stallReady();
  await transcriptOfA([{ type: "assistant", timestamp: new Date(day(0, 10)).toISOString(), message: { role: "assistant", stop_reason: "tool_use", content: [] } }]);
  h.clock = day(0, 11);
  await den.tick();
  expect(await stallNotices(den)).toEqual([]);
});

test("手が止まったお知らせ: バックグラウンドの作業の終わりを待っている人格には届かない。終わりの知らせが入ったら届く（#1250-j）", async () => {
  const den = await stallReady();
  const at = new Date(day(0, 10)).toISOString();
  await transcriptOfA([
    { type: "assistant", timestamp: at, message: { role: "assistant", stop_reason: "tool_use", content: [{ type: "tool_use", id: "toolu_bg", name: "Bash", input: { command: "gh pr checks --watch", run_in_background: true } }] } },
    { type: "user", timestamp: at, message: { role: "user", content: [{ tool_use_id: "toolu_bg", type: "tool_result", content: "Command running in background", is_error: false }] }, toolUseResult: { backgroundTaskId: "t1" } },
    rowOfA(day(0, 10)),
  ]);
  h.clock = day(0, 11);
  await den.tick();
  expect(await stallNotices(den)).toEqual([]);
  await appendOfA(
    { type: "attachment", timestamp: new Date(day(0, 11)).toISOString(), attachment: { type: "queued_command", commandMode: "task-notification", prompt: "<task-notification>\n<task-id>t1</task-id>\n<tool-use-id>toolu_bg</tool-use-id>\n<status>completed</status>\n</task-notification>" } },
  );
  await den.tick();
  expect(await stallNotices(den)).toEqual(["a"]);
});

test("手が止まったお知らせ: 連絡係を持たない den では送らない（#1249）", async () => {
  const den = await stallReady(true, false);
  h.clock = day(0, 11);
  await den.tick();
  expect(await stallNotices(den)).toEqual([]);
});

test("自動のひと眠りは止められない。人格ごとに止めるツールとフィールドはない", async () => {
  const den = await napReady();
  expect(await den.eventDesk.get("a")).not.toHaveProperty("auto_nap");
  expect((den as unknown as Record<string, unknown>).setAutoNap).toBeUndefined();
  expect(PANEL_TOOLS.map((tool) => tool.name)).not.toContain("set_auto_nap");
  await den.tick();
  expect(await napNotices(den)).toEqual(["a"]);
});

test("自動のひと眠り: オフラインの人格と、まだセッションのない人格には頼まない", async () => {
  const den = await napReady();
  await den.powerDesk.turnOff("a");
  await den.tick();
  expect(await napNotices(den)).toEqual([]);
  // b はまだセッションがない（自動復帰の対象でもない）
  const two = await manager([repo("a"), repo("b")]);
  h.clock = day(3, 9);
  await two.tick();
  expect(await napNotices(two)).toEqual([]);
});

test("自動のひと眠り: 連絡係を持たない den では頼まない", async () => {
  const den = await napReady({ liaison: false });
  await den.tick();
  expect(await napNotices(den)).toEqual([]);
});

test("自動のひと眠り: 頼んだ通知を届ける前にひと眠りしたら、その通知は捨てる。記録は残さない。ひと眠りした日のうちは頼まない", async () => {
  const den = await napReady();
  await den.tick();
  await askedOyasumi(den, "a", "## 人柄\n僕。\n");
  await Bun.write(join(h.dir, "logs", "a.log"), `${new Date(day(1, 9, 30)).toISOString()} Heartbeat sent\n`);
  h.clock = day(1, 23);
  await active("a", "000000a1-session", day(1, 10) / 1000);
  expect(await napNotices(den)).toEqual([]);
  await den.tick();
  expect(await napNotices(den)).toEqual([]);
  expect(await napAsks(den)).toBe(0);
});


test("自動のひと眠り: 届ける直前に条件を見直し、動きがあった・対応中にした・オフになった人格への通知は捨てる", async () => {
  fakeGh({}, { "o/a": [issueNode(1)] });
  const den = await napReady();
  await den.tick();
  // 頼んだ後に動きがあった。捨てた通知は、その日のうちに条件がそろえばもう一度頼む
  await active("a", "000000a0-session", day(1, 9, 30) / 1000);
  expect(await napNotices(den)).toEqual([]);
  expect(await napAsks(den)).toBe(0);
  await Bun.sleep(10); // 頼んだフラグを外すのを待つ
  await den.tick();
  expect(await napNotices(den)).toEqual([]);
  h.clock = day(1, 11, 31);
  await den.tick();
  expect(await napNotices(den)).toEqual(["a"]);
  expect(await napAsks(den)).toBe(1);
  // 次の日にもう一度頼んだが、届ける前に対応中にした
  h.clock = day(3, 12);
  await den.tick();
  await den.githubDesk.pollWork();
  await den.issueDesk.acceptIssue("a", 1);
  await den.queueDesk.setActive("a", 1, true);
  expect(await napNotices(den)).toEqual([]);
  await den.queueDesk.setActive("a", 1, false);
  expect(await napNotices(den)).toEqual([]);
  // その次の日にもう一度頼んだが、届ける前にオフにした。オンにしても届かない
  h.clock = day(4, 12);
  await den.tick();
  await den.powerDesk.turnOff("a");
  expect(await napNotices(den)).toEqual([]);
  await den.powerDesk.turnOn("a");
  h.clock += 120_000;
  await Bun.write(join(h.dir, "logs", "a.log"), `${new Date(h.clock).toISOString()} Heartbeat sent\n`);
  expect(await napNotices(den)).toEqual([]);
  // 捨てた分は、記録を残さない
  expect(await napAsks(den)).toBe(1);
});

test("自動のひと眠り: 始めた時刻を持たない古いセッションは、初めて見たときにトランスクリプトの最初の時刻を書く（den を起動し直しても日をまたぐ）", async () => {
  const den = await napReady();
  const store = stateOf(den).core.store;
  delete store.get("a")!.sessionAt;
  await store.save();
  // トランスクリプトの最初の時刻は 11/17 の 6 時。今（11/17 の 9 時）と同じ日なので頼まない
  await den.tick();
  expect(await napNotices(den)).toEqual([]);
  const saved = (await Bun.file(join(h.dir, "personas.json")).json()) as Array<{ id: string; sessionAt?: number }>;
  expect(saved.find((row) => row.id === "a")?.sessionAt).toBe(day(1, 6));
  // 次の日に den を起動し直しても、書いた時刻から数える
  h.clock = day(2, 9);
  const again = await manager([repo("a")]);
  await again.tick();
  expect(await napNotices(again)).toEqual(["a"]);

  // トランスクリプトがなければ今
  const other = await manager([repo("a")]);
  const otherStore = stateOf(other).core.store;
  delete otherStore.get("a")!.sessionAt;
  await unlink(transcriptPath(profileDir(null), "/p/a", "000000a0-session"));
  const at = h.clock;
  await other.tick();
  expect(otherStore.get("a")!.sessionAt).toBeGreaterThan(at);
});

test("自動のひと眠り: 頼めなくても、自動復帰などの見回りの後の処理は続ける", async () => {
  const den = await napReady();
  den.napDesk.askNaps = async () => {
    throw new Error("想定外");
  };
  h.jobs[0]!.pid = null; // 自分で止まった
  const original = console.error;
  console.error = () => {};
  try {
    await den.tick();
  } finally {
    console.error = original;
  }
  expect((await den.eventDesk.get("a")).events.map((event) => event.text)).toContain("コーヒーを飲みました");
});

/** 起動の引数の `--model` の値。付けていなければ null。 */
const modelOf = (args: string[]) => (args.includes("--model") ? args[args.indexOf("--model") + 1]! : null);

test("モデル（set_model）: 保存して記録に残すだけで、オンラインのセッションには触らない。次のひと眠りの新しいセッションから --model で渡し、その後も続く", async () => {
  const den = await manager([repo("a")]);
  await online(den, "a");
  expect(modelOf(h.calls[0]!)).toBeNull();
  const session = (await den.eventDesk.get("a")).session_id;
  const before = h.calls.length;
  const status = await callTool(den, "panel", "set_model", { id: "a", model: "opus" });
  expect(status).toMatchObject({ id: "a", model: "opus", session_id: session });
  expect(h.calls.length).toBe(before);
  expect((await den.eventDesk.get("a")).events.map((event) => event.text)).toContain("モデルを Opus にした");
  // ひと眠りの新しいセッションに渡す
  await askedOyasumi(den, "a", "## 人柄\n僕。\n");
  const nap = h.calls.slice(before).find((call) => call[0] === "--bg" && !call.includes("--resume"))!;
  expect(modelOf(nap)).toBe("opus");
  // 同じ指定なら何もしない
  const events = (await den.eventDesk.get("a")).events.length;
  await den.powerDesk.setModel("a", "opus");
  expect((await den.eventDesk.get("a")).events.length).toBe(events);
  // 既定に戻すと、次の新しいセッションには付けない
  await den.powerDesk.setModel("a", null);
  expect((await den.eventDesk.get("a")).model).toBeNull();
  const reset = h.calls.length;
  await askedOyasumi(den, "a", "## 人柄\n僕。\n");
  expect(modelOf(h.calls.slice(reset).find((call) => call[0] === "--bg" && !call.includes("--resume"))!)).toBeNull();
});

test("モデル（set_model）: 同じセッションの再開（オンにする）には --model を付けない。選べないモデルは invalid で、MCP からは呼べない", async () => {
  const den = await manager([repo("a")]);
  await online(den, "a");
  await den.powerDesk.turnOff("a");
  await den.powerDesk.setModel("a", "haiku");
  await den.powerDesk.turnOn("a");
  expect(h.calls.at(-1)).toEqual(["--bg", "--resume", (await den.eventDesk.get("a")).session_id!]);
  expect(await code(den.powerDesk.setModel("a", "gpt"))).toBe("invalid");
  // model のない呼び出しは、既定に戻さずに invalid
  expect(await code(callTool(den, "panel", "set_model", { id: "a" }))).toBe("invalid");
  expect((await den.eventDesk.get("a")).model).toBe("haiku");
  expect(await code(callTool(den, "mcp", "set_model", { id: "a", model: "opus" }))).toBe("unknown_tool");
});

test("モデル: まだセッションのない人格を初めてオンにするときは、指定のモデルを --model で渡す", async () => {
  const den = await manager([repo("a")]);
  await den.powerDesk.setModel("a", "fable");
  await den.powerDesk.turnOn("a");
  expect(modelOf(h.calls[0]!)).toBe("fable");
});

test("モデル: 一覧の profile_model は、人格のプロファイルの settings.json の model。なければ null で、書き換えれば読み直す", async () => {
  const den = await manager([repo("a"), repo("w", "work")]);
  await mkdir(profileDir(null), { recursive: true });
  await Bun.write(join(profileDir(null), "settings.json"), JSON.stringify({ model: "opus", theme: "dark" }));
  const rows = async () => Object.fromEntries((await den.personaDesk.list()).map((row) => [row.id, row.profile_model]));
  expect(await rows()).toEqual({ a: "opus", w: null });
  // 更新の時刻が変われば読み直す
  await Bun.write(join(profileDir(null), "settings.json"), JSON.stringify({ model: "claude-sonnet-5-5" }));
  await utimes(join(profileDir(null), "settings.json"), new Date(), new Date(Date.now() + 5000));
  expect((await rows()).a).toBe("claude-sonnet-5-5");
  // 読めない・model が文字列でなければ null
  await Bun.write(join(profileDir(null), "settings.json"), "{");
  await utimes(join(profileDir(null), "settings.json"), new Date(), new Date(Date.now() + 10000));
  expect((await rows()).a).toBeNull();
});

test("モデル: 選べるモデルの一覧は、den とコンソールで同じ", async () => {
  expect(MODEL_CHOICES.map((choice) => [choice.key, choice.label])).toEqual(Object.entries(MODELS));
});

test("コンソールのひと眠り（ask_nap）: 自動の条件を見ずに（対応中でも、始めた日のうちでも）連絡係で頼み、届けたら記録に残して、ひと眠りを受け付ける", async () => {
  h.liaisonOn = true;
  fakeGh({}, { "o/a": [issueNode(1)] });
  const den = await manager([repo("a")]);
  await online(den, "a");
  await den.githubDesk.pollWork();
  await den.issueDesk.acceptIssue("a", 1);
  await den.queueDesk.setActive("a", 1, true);
  const panel = (name: string, args: Record<string, unknown>) => callTool(den, "panel", name, args);
  expect(await panel("ask_nap", { id: "a" })).toMatchObject({ id: "a" });
  // 届けるまでは記録を残さない。続けて頼んでも 1 通
  await panel("ask_nap", { id: "a" });
  expect(await napAsks(den)).toBe(0);
  expect(await napNotices(den)).toEqual(["a"]);
  expect((await den.eventDesk.get("a")).events.find((event) => event.text === "おやすみなさいの声をかけた")?.tags).toEqual(["den"]);
  expect(await napAsks(den)).toBe(1);
  expect(await napNotices(den)).toEqual([]);
  // 声かけを届けたので、人格の /den:oyasumi を受け付ける
  const before = (await den.eventDesk.get("a")).session_id;
  expect((await den.napDesk.oyasumi("a", "## 人柄\n僕。\n")).session_id).not.toBe(before);
});

test("コンソールのひと眠り（ask_nap）: オンラインでない人格は conflict。連絡係を持たない den では unavailable。MCP のエンドポイントには出さない", async () => {
  h.liaisonOn = true;
  const den = await manager([repo("a")]);
  expect(await code(callTool(den, "panel", "ask_nap", { id: "a" }))).toBe("conflict");
  expect(await code(callTool(den, "mcp", "ask_nap", { id: "a" }))).toBe("unknown_tool");
  h.liaisonOn = false;
  const off = await manager([repo("a")]);
  await online(off, "a");
  expect(await code(callTool(off, "panel", "ask_nap", { id: "a" }))).toBe("unavailable");
});

test("コンソールのひと眠り（ask_nap）: 届ける前にひと眠りした・オフにした・エラーになった人格への通知は捨て、記録を残さない", async () => {
  h.liaisonOn = true;
  const den = await manager([repo("a")]);
  await online(den, "a");
  await den.napDesk.askNap("a");
  await askedOyasumi(den, "a", "## 人柄\n僕。\n");
  await Bun.write(join(h.dir, "logs", "a.log"), `${new Date(2_000_000).toISOString()} Heartbeat sent\n`);
  expect(await napNotices(den)).toEqual([]);
  // オフにしてから、届ける前にオンにして同じセッションを再開しても届けない
  await den.napDesk.askNap("a");
  const session = (await den.eventDesk.get("a")).session_id;
  await den.powerDesk.turnOff("a");
  await online(den, "a");
  expect((await den.eventDesk.get("a")).session_id).toBe(session);
  expect(await napNotices(den)).toEqual([]);
  // エラーになった人格への通知も捨てる
  await den.napDesk.askNap("a");
  await failHeartbeats("a");
  expect(await napNotices(den)).toEqual([]);
  expect(await napAsks(den)).toBe(0);
});

test("コンソールのひと眠り（ask_nap）: 連絡係が自動の通知を届けている間に頼んでも、重ねて届けない", async () => {
  const den = await napReady();
  await den.tick();
  // 読みを先に始め（自動の通知を取り出して届ける）、その間にコンソールから頼む
  const reading = den.noticeDesk.notices(0);
  await den.napDesk.askNap("a");
  expect((await reading).notices.filter((notice) => notice.text === NAP_TEXT).map((notice) => notice.persona)).toEqual(["a"]);
  expect(await napNotices(den)).toEqual([]);
  expect(await napAsks(den)).toBe(1);
});

test("コンソールのひと眠り（ask_nap）: 頼んでから人格の状態を確かめている間に自動の通知が届いても、重ねて届けない（#1506）", async () => {
  const den = await napReady();
  await den.tick();
  // 状態を確かめ終える前に、自動の通知を届け終える
  const personas = den.personaDesk;
  const liveState = personas.liveState;
  const during: string[][] = [];
  personas.liveState = async (...args) => {
    // お知らせの側も同じ liveState を通るので、先に戻す（戻さないと、自分の読みの順番を待って止まる）
    personas.liveState = liveState;
    during.push(await napNotices(den));
    return personas.liveState(...args);
  };
  await den.napDesk.askNap("a");
  expect(during).toEqual([["a"]]);
  expect(await napNotices(den)).toEqual([]);
  expect(await napAsks(den)).toBe(1);
});

test("コンソールのひと眠り（ask_nap）: 届けたら、その日は同じセッションに自動では頼まない", async () => {
  const den = await napReady();
  await den.napDesk.askNap("a");
  expect(await napNotices(den)).toEqual(["a"]);
  await Bun.sleep(10); // 届けたフラグの保存を待つ
  await den.tick();
  expect(await napNotices(den)).toEqual([]);
  // den を起動し直しても重ねない
  const again = await manager([repo("a")]);
  await again.tick();
  expect(await napNotices(again)).toEqual([]);
  expect(await napAsks(again)).toBe(1);
});

test("コンソールのひと眠り（ask_nap）: まだ届けていない自動の通知は、コンソールの通知に置き換える（届ける直前の自動の条件で捨てない）", async () => {
  const den = await napReady();
  await den.tick();
  // 頼んだ後に動きがあっても、コンソールから頼み直せば届ける
  await active("a", "000000a0-session", day(1, 8, 59) / 1000);
  await den.napDesk.askNap("a");
  expect(await napNotices(den)).toEqual(["a"]);
  expect(await napAsks(den)).toBe(1);
});

test("ひと眠り（全員）（ask_nap_all）: オンラインの人格には今すぐ頼み、オフラインの人格には取っておいて、次にオンにして同じセッションを再開したら頼む。取っておいた印は一覧の nap_held", async () => {
  h.liaisonOn = true;
  const den = await manager([repo("a"), repo("b"), repo("c")]);
  await online(den, "a");
  await online(den, "b");
  await den.powerDesk.turnOff("b");
  // c はまだセッションがないので頼まない
  expect(await callTool(den, "panel", "ask_nap_all", {})).toEqual({ now: 1, later: 1 });
  const held = async () => Object.fromEntries((await den.personaDesk.list()).map((row) => [row.id, row.nap_held]));
  expect(await held()).toEqual({ a: false, b: true, c: false });
  expect(await napNotices(den)).toEqual(["a"]);
  // 取っておいた依頼は den を起動し直しても残る
  const again = await manager([repo("a"), repo("b"), repo("c")]);
  expect((await again.personaDesk.list()).find((row) => row.id === "b")!.nap_held).toBe(true);
  const session = (await again.eventDesk.get("b")).session_id;
  await online(again, "b");
  expect((await again.eventDesk.get("b")).session_id).toBe(session);
  // 取っておいた印は、届けたときに外す
  expect((await again.personaDesk.list()).find((row) => row.id === "b")!.nap_held).toBe(true);
  expect(await napNotices(again)).toEqual(["b"]);
  expect((await again.personaDesk.list()).find((row) => row.id === "b")!.nap_held).toBe(false);
  expect(await napAsks(again, "b")).toBe(1);
  // 届けた後は、オンにし直しても重ねて頼まない
  await again.powerDesk.turnOff("b");
  await online(again, "b");
  expect(await napNotices(again)).toEqual([]);
  expect(await code(callTool(den, "mcp", "ask_nap_all", {}))).toBe("unknown_tool");
});

test("ひと眠り（全員）（ask_nap_all）: 取っておいた依頼は、新しいセッションを始めたら捨てる。連絡係を持たない den では unavailable", async () => {
  h.liaisonOn = true;
  const den = await manager([repo("a")]);
  await online(den, "a");
  await den.powerDesk.turnOff("a");
  expect(await den.napDesk.askNapAll()).toEqual({ now: 0, later: 1 });
  const store = stateOf(den).core.store;
  store.get("a")!.sessionId = null;
  store.get("a")!.jobId = null;
  await online(den, "a");
  expect((await den.personaDesk.list())[0]!.nap_held).toBe(false);
  expect(await napNotices(den)).toEqual([]);
  h.liaisonOn = false;
  const off = await manager([repo("a")]);
  expect(await code(off.napDesk.askNapAll())).toBe("unavailable");
});

test("ひと眠り（全員）（ask_nap_all）: 積んだ依頼を届ける前にオフにされても、次にオンにしたときに届く", async () => {
  h.liaisonOn = true;
  const den = await manager([repo("a")]);
  await online(den, "a");
  await den.powerDesk.turnOff("a");
  await den.napDesk.askNapAll();
  await online(den, "a");
  // 届ける前にオフにすると、積んだ依頼は捨てるが、取っておいた印は残る
  await den.powerDesk.turnOff("a");
  expect((await den.personaDesk.list())[0]!.nap_held).toBe(true);
  await online(den, "a");
  expect(await napNotices(den)).toEqual(["a"]);
  expect((await den.personaDesk.list())[0]!.nap_held).toBe(false);
  expect(await napAsks(den)).toBe(1);
});

test("ひと眠り（全員）（ask_nap_all）: 取っておいた依頼は、今すぐ頼んで届けたときと、ひと眠りで新しいセッションに替わったときに外す", async () => {
  h.liaisonOn = true;
  const den = await manager([repo("a")]);
  await online(den, "a");
  const store = stateOf(den).core.store;
  // 会議でオンにしている間など、オンラインのまま取っておいた依頼が残っている。今すぐ頼んで、届けたら外す（1 通だけ）
  store.get("a")!.napHeld = 1;
  expect(await den.napDesk.askNapAll()).toEqual({ now: 1, later: 0 });
  expect(store.get("a")!.napHeld).toBe(1);
  expect(await napNotices(den)).toEqual(["a"]);
  expect(store.get("a")!.napHeld).toBeUndefined();
  await Bun.sleep(10); // 届けたことの保存を待つ
  const saved = (await Bun.file(join(h.dir, "personas.json")).json()) as Array<{ id: string; napHeld?: number }>;
  expect(saved.find((row) => row.id === "a")?.napHeld).toBeUndefined();
  // ひと眠りで新しいセッションに替わったら、取っておいた依頼を捨てる
  store.get("a")!.napHeld = 1;
  await askedOyasumi(den, "a", "## 人柄\n僕。\n");
  expect(store.get("a")!.napHeld).toBeUndefined();
});
