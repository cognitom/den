import { afterAll, expect, test } from "bun:test";
import { Analyzer, PARSE_LIMIT_MS } from "../src/transcript/analyze.ts";
import { renderMatch } from "../src/filter/rules.ts";
import type { TalkItem } from "../src/transcript/talk.ts";

/** コマンドのルールで検出した記録の文。ルールの当たりでなければ null。 */
const ruled = (item: TalkItem | undefined) => (item?.kind === "rules" ? item.matches.map((match) => renderMatch(match, { own: "o/a", repos: [] })?.text) : null);
const rulesOf = (items: TalkItem[]) => items.filter((item) => item.kind === "rules").map(ruled);

const slowWorker = new URL("./slow-parse-worker.ts", import.meta.url).href;
const analyzers: Analyzer[] = [];
afterAll(() => {
  for (const analyzer of analyzers) analyzer.close();
});

function analyzer(options: ConstructorParameters<typeof Analyzer>[0] = {}): Analyzer {
  const made = new Analyzer({ worker: slowWorker, ...options });
  analyzers.push(made);
  return made;
}

/** メインのスレッドを `ms` だけ塞ぐ。 */
function block(ms: number): void {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    // 塞ぐ
  }
}

/** 行をつないだ本文と、各行の頭の位置（バイト）。 */
function transcript(lines: string[]): { bytes: Uint8Array; starts: number[] } {
  const starts: number[] = [];
  let at = 0;
  for (const line of lines) {
    starts.push(at);
    at += Buffer.byteLength(line) + 1;
  }
  return { bytes: new TextEncoder().encode(lines.join("\n")), starts };
}

const bash = (id: string, command: string) =>
  JSON.stringify({ type: "assistant", uuid: `u-${id}`, message: { content: [{ type: "tool_use", id, name: "Bash", input: { command } }] } });
const send = (id: string) => ({ type: "tool_use", id, name: "SendMessage", input: { to: "相手", message: "本文" } });
const bashResult = (id: string, text = "") => JSON.stringify({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: id, content: [{ type: "text", text }] }] } });
/** `run` の間の console.error を集める。 */
async function errorsOf(run: () => Promise<unknown>): Promise<string[]> {
  const lines: string[] = [];
  const original = console.error;
  console.error = (...args: unknown[]) => void lines.push(args.map(String).join(" "));
  try {
    await run();
  } finally {
    console.error = original;
  }
  return lines;
}

test("1 秒を超える行は打ち切り、Worker を作り直して、コマンドを解析せずに読み直す", async () => {
  const parser = analyzer();
  const started = Date.now();
  const { bytes } = transcript([bash("s1", "sudo a SLOW5000"), bash("s2", "sudo b"), bashResult("s1"), bashResult("s2")]);
  const read = await parser.talk(bytes);
  expect(Date.now() - started).toBeLessThan(2500);
  expect(rulesOf(read.items)).toEqual([["解析に時間のかかるコマンドを実行"], ["sudo を実行"]]);
  expect(parser.health()).toEqual({ ok: true });
}, 10000);

test("始まらない Worker は 2 秒で投げ、動いていないことを health で返し、ログは一定の間隔で出す。読み込めない Worker はすぐ投げる。読めたら忘れる", async () => {
  const stuck = analyzer({ worker: new URL("./stuck-parse-worker.ts", import.meta.url).href });
  const missing = analyzer({ worker: new URL("./missing-parse-worker.ts", import.meta.url).href });
  const { bytes } = transcript([bash("s1", "sudo a")]);
  const logs = await errorsOf(async () => {
    let started = Date.now();
    await expect(stuck.talk(bytes)).rejects.toThrow("Worker が始まりません");
    expect(Date.now() - started).toBeGreaterThanOrEqual(2000);
    expect(stuck.health()).toMatchObject({ ok: false, error: "Worker が始まりません" });
    started = Date.now();
    await expect(missing.talk(bytes)).rejects.toThrow();
    // 始まるのを待つ上限（2 秒）まで待たない。並列で走らせても収まるよう、上限そのものと比べる
    expect(Date.now() - started).toBeLessThan(2000);
    await expect(missing.talk(bytes)).rejects.toThrow();
  });
  // 同じあいだのログは、すぐには出し直さない
  expect(logs).toHaveLength(2);
  expect(logs[0]).toBe("talk: 解析の Worker が動いていません（Worker が始まりません）");
  const parser = analyzer();
  await parser.talk(bytes);
  expect(parser.health()).toEqual({ ok: true });
}, 15000);

test("待っているあいだに落ちた Worker は作り直す", async () => {
  // 読み込んでから 300 ms で終わる Worker
  const parser = analyzer({ worker: new URL("./dying-parse-worker.ts", import.meta.url).href });
  const { bytes } = transcript([bash("s1", "sudo a")]);
  expect((await parser.talk(bytes)).done).toBe(true);
  await Bun.sleep(600);
  // 落ちた Worker に頼んだままなら、行を打ち切って飛ばす。かかった時間ではなく、飛ばした行がないことで見る（並列で走らせると時間は揺れる）
  expect(await parser.talk(bytes)).toMatchObject({ done: true, skipped: [] });
}, 10000);

test("解析の時間はメインの時計で測る。メインを 400 ms 塞いでも、読み終えた行を打ち切りと取り違えない", async () => {
  const parser = analyzer();
  // 700 ms かかる行の終わりをまたいで、メインを 400 ms 塞ぐ（頼んでから 1 秒を超えてから結果を受け取る）
  const single = parser.talk(transcript([bash("s0", "sudo ls SLOW700")]).bytes);
  await Bun.sleep(650);
  block(400);
  expect(await single).toMatchObject({ done: true, skipped: [] });
  // 700 ms かかる行が続く間も、メインを 400 ms ずつ塞ぐ
  const { bytes } = transcript([bash("s1", "sudo a SLOW700"), bash("s2", "sudo b SLOW700"), bash("s3", "sudo c SLOW700"), bashResult("s1"), bashResult("s2"), bashResult("s3")]);
  const talk = parser.talk(bytes);
  for (let i = 0; i < 4; i += 1) {
    await Bun.sleep(100);
    block(400);
  }
  const read = await talk;
  expect(read.skipped).toEqual([]);
  expect(rulesOf(read.items)).toEqual([["sudo を実行"], ["sudo を実行"], ["sudo を実行"]]);
}, 10000);

test("打ち切った行はコマンドの解析だけを省いて読み直し、例外の行と Worker が落ちた行は飛ばして、後ろの記録を検出する", async () => {
  const parser = analyzer();
  const lines = [
    // 打ち切った行の、Bash 以外（SendMessage）も読む
    JSON.stringify({ type: "assistant", uuid: "u-s1", message: { content: [send("m1"), { type: "tool_use", id: "s1", name: "Bash", input: { command: "sudo rm -rf / SLOW5000" } }] } }),
    bash("s2", "sudo THROW"),
    bash("s3", "sudo CRASH"),
    bash("s4", "sudo ls"),
    bashResult("s1"),
    bashResult("m1", JSON.stringify({ success: true })),
    bashResult("s4"),
    JSON.stringify({ type: "system", subtype: "compact_boundary" }),
  ];
  const { bytes, starts } = transcript(lines);
  const read = await parser.talk(bytes);
  expect(read.skipped).toEqual([
    { at: starts[0]!, reason: "slow", error: null },
    { at: starts[1]!, reason: "error", error: "Error: 壊れた入力" },
    { at: starts[2]!, reason: "failed", error: "Worker が終わりました" },
  ]);
  expect(read.items.map((item) => [item.kind, "id" in item ? item.id : null])).toEqual([
    ["send", "m1"],
    ["rules", "s1"],
    ["refresh", "s1"],
    ["result", "m1"],
    ["rules", "s4"],
  ]);
  expect(read.items[1]).toMatchObject({ tool: { tool: "Bash", uuid: "u-s1" } });
  expect(ruled(read.items[1])).toEqual(["解析に時間のかかるコマンドを実行"]);
  expect(read.items[4]).toMatchObject({ tool: { tool: "Bash", uuid: "u-s4", command: "sudo ls" } });
  expect(ruled(read.items[4])).toEqual(["sudo を実行"]);
  expect(read).toMatchObject({ done: true, next: bytes.length, compactions: 1, slow: [], skip: [] });
}, 15000);

test("例外の行は、その行で足した待ち合わせも残さない", async () => {
  const parser = analyzer();
  const lines = [
    JSON.stringify({ type: "assistant", message: { content: [send("m1"), { type: "tool_use", id: "s1", name: "Bash", input: { command: "sudo THROW" } }] } }),
    bashResult("m1", JSON.stringify({ success: true })),
    bashResult("s1"),
  ];
  const read = await parser.talk(transcript(lines).bytes);
  expect(read.items).toEqual([]);
  expect(read.tools).toEqual({});
  expect(read.skipped).toMatchObject([{ reason: "error" }]);
}, 10000);

test("行を打ち切ったら、最後に受け取った区切りから読み直す（頭から読み直さない）", async () => {
  const parser = analyzer({ checkpointLines: 4 });
  const lines = Array.from({ length: 10 }, (_, index) => (index === 6 ? bash("s6", "sudo x SLOW5000") : bash(`s${index}`, "ls")));
  lines.push(bashResult("s6"));
  const { bytes, starts } = transcript(lines);
  const read = await parser.talk(bytes, {}, { trace: true });
  // 1 回目は 0〜3 を区切りで受け取り、4〜6 を読んだところで打ち切る。2 回目は 4 から読む
  expect(read.trace?.map((at) => starts.indexOf(at))).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  expect(read.skipped).toEqual([{ at: starts[6]!, reason: "slow", error: null }]);
  expect(read.items.find((item) => item.kind === "rules")).toMatchObject({ id: "s6" });
  expect(ruled(read.items.find((item) => item.kind === "rules"))).toEqual(["解析に時間のかかるコマンドを実行"]);
  // 頼まなければ読んだ行の位置は送らない
  expect((await parser.talk(transcript([bash("s1", "ls")]).bytes)).trace).toBeUndefined();
}, 10000);

test("時間の上限を過ぎたら、行ごとに見て今の行の後で止め、続きの位置と、まだ読んでいない打ち切った行を返す", async () => {
  const parser = analyzer();
  // 上限を過ぎていても 1 行は読む。区切り（200 行）を待たずに止める
  const quick = transcript([bash("s0", "sudo a SLOW300"), bash("s1", "sudo b"), bash("s2", "sudo c")]);
  expect(await parser.talk(quick.bytes, {}, { until: performance.now() })).toMatchObject({ done: false, next: quick.starts[1]!, slow: [], skip: [] });
  // 打ち切った行は、上限を過ぎていれば区切りから 1 行読んで止める。打ち切った行の位置は返して、次の読み取りに渡す
  const { bytes, starts } = transcript([bash("s0", "ls"), bash("s1", "sudo SLOW5000"), bash("s2", "sudo a"), bashResult("s1")]);
  const first = await parser.talk(bytes, {}, { until: performance.now() + 300 });
  // 打ち切ったときに上限を過ぎていれば、読み直さずに返す（区切りの前まで）
  expect(first).toMatchObject({ done: false, next: 0, slow: [starts[1]!], skip: [], skipped: [] });
  // 次の読み取りは、打ち切った行を 1 秒待たずに、コマンドを解析せずに読む
  const started = Date.now();
  const second = await parser.talk(bytes, {}, { slow: first.slow });
  // 打ち切りの上限（1 秒）まで待たない。並列で走らせても収まるよう、上限そのものと比べる
  expect(Date.now() - started).toBeLessThan(PARSE_LIMIT_MS);
  expect(second).toMatchObject({ done: true, skipped: [{ at: starts[1]!, reason: "slow", error: null }] });
  expect(second.items.find((item) => item.kind === "rules")).toMatchObject({ id: "s1" });
  expect(ruled(second.items.find((item) => item.kind === "rules"))).toEqual(["解析に時間のかかるコマンドを実行"]);
}, 10000);

test("止めた位置より後ろで飛ばすと決めた行も、決めたときにログに残し、次の読み取りに渡す", async () => {
  const parser = analyzer();
  const { bytes, starts } = transcript([bash("s0", "sudo CRASH"), bash("s1", "sudo a")]);
  const first = await parser.talk(bytes, {}, { until: performance.now() });
  expect(first).toMatchObject({ done: false, next: 0, skip: [starts[0]!], skipped: [{ at: starts[0]!, reason: "failed", error: "Worker が終わりました" }] });
  // 次の読み取りでは黙って飛ばす（ログは重ねない）
  const second = await parser.talk(bytes, {}, { skip: first.skip });
  expect(second).toMatchObject({ done: true, skipped: [] });
  expect(second.items).toEqual([]);
}, 10000);
