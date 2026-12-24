import { expect, test } from "bun:test";
import { mkdtemp, utimes } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  BACKGROUND_WAIT_MAX,
  type BackgroundCache,
  findLastUserInput,
  isCompactBoundary,
  parseBackgroundWaiting,
  parseContextTokens,
  parseHeartbeat,
  parseLastActive,
  readAppendedBytes,
  readBackgroundWaiting,
  readLastActive,
} from "../src/transcript/logs.ts";

/** バックグラウンドの作業の、トランスクリプトの行（Claude Code 2.1 の形）。`at` はミリ秒。 */
const bg = {
  call: (id: string, at: number, name: string, input: object) =>
    JSON.stringify({ type: "assistant", timestamp: new Date(at).toISOString(), message: { role: "assistant", stop_reason: "tool_use", content: [{ type: "tool_use", id, name, input }] } }),
  result: (id: string, at: number, toolUseResult: object, isError = false) =>
    JSON.stringify({ type: "user", timestamp: new Date(at).toISOString(), message: { role: "user", content: [{ tool_use_id: id, type: "tool_result", content: "…", is_error: isError }] }, toolUseResult }),
  notice: (id: string, at: number, status: string) =>
    JSON.stringify({
      type: "attachment",
      timestamp: new Date(at).toISOString(),
      attachment: { type: "queued_command", commandMode: "task-notification", prompt: `<task-notification>\n<task-id>t1</task-id>\n<tool-use-id>${id}</tool-use-id>\n<status>${status}</status>\n<summary>…</summary>\n</task-notification>` },
    }),
};

test("バックグラウンドの作業: 控えを渡すと、トランスクリプトの大きさと更新時刻が変わらなければ読み直さない（#1250-x）", async () => {
  const dir = await mkdtemp(join(tmpdir(), "den-bg-"));
  const path = join(dir, "t.jsonl");
  const at = Date.now() - 60_000;
  const cache: BackgroundCache = new Map();
  expect(await readBackgroundWaiting(path, Date.now(), cache)).toBe(false);
  const call = bg.call("b1", at, "Bash", { command: "sleep 600", run_in_background: true });
  await Bun.write(path, `${call}\n`);
  const stamp = new Date(at);
  await utimes(path, stamp, stamp);
  expect(await readBackgroundWaiting(path, Date.now(), cache)).toBe(true);
  // 同じ大きさの中身に書き換えても、更新時刻を戻せば前の結果を使う
  await Bun.write(path, `${call.replace("run_in_background", "xun_in_background")}\n`);
  await utimes(path, stamp, stamp);
  expect(await readBackgroundWaiting(path, Date.now(), cache)).toBe(true);
  // 前の結果でも、始めてから上限を過ぎれば待たない
  expect(await readBackgroundWaiting(path, at + BACKGROUND_WAIT_MAX, cache)).toBe(false);
  // 更新時刻が変われば読み直す。控えを渡さなければいつも読む
  const later = new Date(at + 1000);
  await utimes(path, later, later);
  expect(await readBackgroundWaiting(path, Date.now(), cache)).toBe(false);
  await Bun.write(path, `${call}\n`);
  await utimes(path, later, later);
  expect(await readBackgroundWaiting(path, Date.now())).toBe(true);
});

test("バックグラウンドの作業: 始めた記録に終わりの知らせがなければ待っている。終わった知らせか失敗した結果で外し、上限を過ぎたら待たない（#1250-j）", () => {
  const now = 10 * BACKGROUND_WAIT_MAX;
  const at = now - 60_000;
  const lines = (...rows: string[]) => rows.join("\n");
  expect(parseBackgroundWaiting("", now)).toBe(false);
  // run_in_background の Bash
  const bash = [bg.call("b1", at, "Bash", { command: "sleep 600", run_in_background: true }), bg.result("b1", at, { stdout: "", backgroundTaskId: "t1" })];
  expect(parseBackgroundWaiting(lines(...bash), now)).toBe(true);
  expect(parseBackgroundWaiting(lines(...bash, bg.notice("b1", at + 1, "completed")), now)).toBe(false);
  // 途中の知らせは終わりとみなさない
  expect(parseBackgroundWaiting(lines(...bash, bg.notice("b1", at + 1, "running")), now)).toBe(true);
  // ほかの作業の知らせでは外れない
  expect(parseBackgroundWaiting(lines(...bash, bg.notice("x9", at + 1, "completed")), now)).toBe(true);
  // 失敗した呼び出しは始まっていない
  expect(parseBackgroundWaiting(lines(bash[0]!, bg.result("b1", at, { stdout: "" }, true)), now)).toBe(false);
  // 途中で背景に回った Bash（結果に backgroundTaskId）、Monitor、バックグラウンドのサブエージェント
  expect(parseBackgroundWaiting(bg.result("b2", at, { backgroundTaskId: "t2" }), now)).toBe(true);
  expect(parseBackgroundWaiting(bg.call("m1", at, "Monitor", { command: "tail -f log" }), now)).toBe(true);
  expect(parseBackgroundWaiting(bg.result("a1", at, { status: "async_launched", agentId: "x" }), now)).toBe(true);
  // バックグラウンドで動く Skill（forked）。終わりの知らせで外れる
  const skill = bg.result("s1", at, { success: true, commandName: "code-review", status: "forked", background: true, agentId: "x", result: "Running in the background as @code-review" });
  expect(parseBackgroundWaiting(lines(bg.call("s1", at, "Skill", { skill: "code-review" }), skill), now)).toBe(true);
  expect(parseBackgroundWaiting(lines(skill, bg.notice("s1", at + 1, "completed")), now)).toBe(false);
  expect(parseBackgroundWaiting(bg.result("s2", at, { status: "forked" }), now)).toBe(true);
  expect(parseBackgroundWaiting(bg.result("s3", at, { background: true }), now)).toBe(true);
  // 前景のツールは数えない
  expect(parseBackgroundWaiting(lines(bg.call("f1", at, "Bash", { command: "ls" }), bg.result("f1", at, { stdout: "" })), now)).toBe(false);
  // 始めてから上限を過ぎたら、知らせがなくても待たない
  expect(parseBackgroundWaiting(lines(...bash), at + BACKGROUND_WAIT_MAX)).toBe(false);
});

test("直近の利用者の入力の時刻を読む", async () => {
  const dir = await mkdtemp(join(tmpdir(), "den-input-"));
  const path = join(dir, "t.jsonl");
  expect(await findLastUserInput(path)).toBeNull();
  const rows = [
    { type: "user", timestamp: "2026-11-17T20:00:00.000Z", message: { content: "決めました" } },
    { type: "user", timestamp: "2026-11-17T20:01:00.000Z", message: { content: [{ type: "tool_result", content: "ok" }] } },
    { type: "assistant", timestamp: "2026-11-17T20:02:00.000Z", message: { content: [] } },
  ];
  await Bun.write(path, rows.map((row) => JSON.stringify(row)).join("\n") + "\n");
  expect((await findLastUserInput(path))?.at).toBe(Date.parse("2026-11-17T20:00:00.000Z"));
});

const SENT = "2026-11-01T11:14:07.904Z [DEBUG] CCRClient: Heartbeat sent";
const FAILED = "2026-11-01T11:13:25.489Z [WARN] CCRClient: Heartbeat failed: ECONNREFUSED";

test("失敗の連続を数える", () => {
  expect(parseHeartbeat([SENT, FAILED, FAILED, FAILED].join("\n"))).toMatchObject({ known: true, failures: 3 });
});

test("成功で失敗の数を戻し、時刻を返す", () => {
  const result = parseHeartbeat([FAILED, FAILED, SENT].join("\n"));
  expect(result.failures).toBe(0);
  expect(result.lastSentAt).toBe(Date.parse("2026-11-01T11:14:07.904Z"));
});

test("ハートビートの行がなければ不明", () => {
  expect(parseHeartbeat("other\nlines").known).toBe(false);
});

test("最後のアシスタント応答からトークン数を足す", () => {
  const text = [
    'broken {"usage"',
    JSON.stringify({ type: "assistant", message: { usage: { input_tokens: 1 } } }),
    JSON.stringify({ type: "assistant", message: { usage: { input_tokens: 2, cache_read_input_tokens: 30, cache_creation_input_tokens: 400, output_tokens: 9 } } }),
    JSON.stringify({ type: "user", message: {} }),
  ].join("\n");
  expect(parseContextTokens(text)).toBe(432);
});

test("圧縮の行だけを圧縮の区切りとみなす", () => {
  expect(isCompactBoundary(JSON.stringify({ type: "system", subtype: "compact_boundary" }))).toBe(true);
  expect(isCompactBoundary(JSON.stringify({ type: "user", text: "compact_boundary の話" }))).toBe(false);
  expect(isCompactBoundary('{"subtype":"compact_boundary"')).toBe(false);
});

const record = (type: string, iso: string, extra: object = {}) => JSON.stringify({ type, timestamp: iso, ...extra });
const T1 = "2026-11-02T20:09:00.000Z";
const T2 = "2026-11-03T05:36:00.000Z";

test("会話の記録のうち最後の時刻を返す", () => {
  const text = [record("user", T1), record("assistant", T2), record("artifact-autoreact-ledger", "2026-11-03T06:00:00.000Z"), record("cost-state", "2026-11-03T06:00:00.000Z"), record("system", "2026-11-03T06:00:00.000Z"), ""].join("\n");
  expect(parseLastActive(text)).toBe(Date.parse(T2));
});

test("ツールの結果と他のセッションからのメッセージも活動に数える", () => {
  const result = record("user", T2, { message: { role: "user", content: [{ type: "tool_result", tool_use_id: "t", content: "ok" }] } });
  const message = record("user", T2, { message: { role: "user", content: '<cross-session-message from="x">hi</cross-session-message>' } });
  expect(parseLastActive([record("assistant", T1), result].join("\n"))).toBe(Date.parse(T2));
  expect(parseLastActive([record("assistant", T1), message].join("\n"))).toBe(Date.parse(T2));
});

test("会話の記録がなければ null", () => {
  expect(parseLastActive([record("system", T1), "", '{"type":"user","timestamp"'].join("\n"))).toBeNull();
});

test("会話の記録が末尾の読み始めより前にあっても見つける", async () => {
  const path = join(await mkdtemp(join(tmpdir(), "den-test-")), "t.jsonl");
  const noise = `${record("cost-state", T2, { note: "あ".repeat(100) })}\n`.repeat(5000);
  await Bun.write(path, `${record("user", T1)}\n${noise}`);
  expect(await readLastActive(path)).toBe(Date.parse(T1));
});

test("書き込み途中の行は飛ばし、読めないファイルは null", async () => {
  const path = join(await mkdtemp(join(tmpdir(), "den-test-")), "t.jsonl");
  await Bun.write(path, `${record("user", T1)}\n{"type":"user","timestamp":"${T2}`);
  expect(await readLastActive(path)).toBe(Date.parse(T1));
  expect(await readLastActive(`${path}.missing`)).toBeNull();
});

test("追記分を最後の改行まで読み、書き込み途中の行は次に回す。縮んだら頭から読む", async () => {
  const path = join(await mkdtemp(join(tmpdir(), "den-test-")), "t.jsonl");
  const text = (read: { bytes: Uint8Array } | null) => new TextDecoder().decode(read!.bytes);
  await Bun.write(path, `{"a":"受け"}\n{"b":`);
  const first = await readAppendedBytes(path, 0);
  expect(text(first)).toBe(`{"a":"受け"}`);
  expect(first).toMatchObject({ start: 0, offset: Buffer.byteLength(`{"a":"受け"}\n`), reset: false, more: false });
  await Bun.write(path, `{"a":"受け"}\n{"b":1}\n`);
  const second = await readAppendedBytes(path, first!.offset);
  expect(text(second)).toBe(`{"b":1}`);
  expect(second).toMatchObject({ start: first!.offset, reset: false });
  await Bun.write(path, `{}\n`);
  const reset = await readAppendedBytes(path, first!.offset + 8);
  expect(text(reset)).toBe("{}");
  expect(reset).toMatchObject({ start: 0, offset: 3, reset: true, more: false });
  expect(await readAppendedBytes(`${path}.missing`, 0)).toBeNull();
});

test("追記分は 1 回に上限のバイト数まで、最後の改行まで読む。上限より長い行は、その行の終わりまで読む", async () => {
  const path = join(await mkdtemp(join(tmpdir(), "den-test-")), "t.jsonl");
  await Bun.write(path, "aaaa\nbbbb\ncccccccccccc\ndd\n");
  const first = await readAppendedBytes(path, 0, 12);
  expect(new TextDecoder().decode(first!.bytes)).toBe("aaaa\nbbbb");
  expect(first).toMatchObject({ offset: 10, more: true });
  const long = await readAppendedBytes(path, 10, 4);
  expect(new TextDecoder().decode(long!.bytes)).toBe("cccccccccccc");
  expect(long).toMatchObject({ offset: 23, more: true });
  const last = await readAppendedBytes(path, 23, 12);
  expect(new TextDecoder().decode(last!.bytes)).toBe("dd");
  expect(last).toMatchObject({ offset: 26, more: false });
});
