import { stat } from "node:fs/promises";

export type Heartbeat = {
  known: boolean;
  failures: number;
  lastSentAt: number | null;
};

const LOG_TAIL = 256 * 1024;
const TRANSCRIPT_TAIL = 1024 * 1024;
const ACTIVITY_TAIL = 64 * 1024;

/** 人格のデバッグログ。ハートビートもここから読む。 */
export function personaLogPath(logDir: string, id: string): string {
  return `${logDir}/${id}.log`;
}

/** デバッグログの末尾から、連続した失敗の回数と最後の成功を求める。 */
export function parseHeartbeat(text: string): Heartbeat {
  const result: Heartbeat = { known: false, failures: 0, lastSentAt: null };
  for (const line of text.split("\n")) {
    if (line.includes("Heartbeat sent")) {
      const at = Date.parse(line.slice(0, 24));
      result.known = true;
      result.failures = 0;
      result.lastSentAt = Number.isNaN(at) ? result.lastSentAt : at;
    } else if (line.includes("Heartbeat failed")) {
      result.known = true;
      result.failures += 1;
    }
  }
  return result;
}

export async function readHeartbeat(path: string): Promise<Heartbeat> {
  return parseHeartbeat((await readTail(path, LOG_TAIL)) ?? "");
}

/** Claude Code がトランスクリプトを置くパス。 */
export function transcriptPath(claudeDir: string, cwd: string, sessionId: string): string {
  return `${claudeDir}/projects/${cwd.replace(/[^A-Za-z0-9]/g, "-")}/${sessionId}.jsonl`;
}

/** 最後のアシスタント応答から、コンテキストのトークン数を求める。 */
export function parseContextTokens(text: string): number | null {
  const lines = text.split("\n");
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i];
    if (!line?.includes('"usage"')) continue;
    try {
      const row = JSON.parse(line) as { type?: string; message?: { usage?: Record<string, unknown> } };
      const usage = row.message?.usage;
      if (row.type !== "assistant" || !usage) continue;
      return count(usage.input_tokens) + count(usage.cache_read_input_tokens) + count(usage.cache_creation_input_tokens);
    } catch {
      continue; // 読み始めの途中の行
    }
  }
  return null;
}

export async function readContextTokens(path: string): Promise<number | null> {
  const text = await readTail(path, TRANSCRIPT_TAIL);
  return text === null ? null : parseContextTokens(text);
}

/** 1 回に読む追記分の上限（バイト）。 */
export const APPENDED_LIMIT = 8 * 1024 * 1024;
/** 上限より長い行を読み足す量（バイト）。 */
const APPENDED_STEP = 1024 * 1024;

/**
 * `offset` から、最後の改行までの追記分をバイトのまま読む。書き込み途中の行は次に回す。1 回に読むのは `limit` バイトまで（1 行がそれより長ければ、その行の終わりまで）。
 * ファイルが `offset` より短ければ、作り直されたものとして頭から読み、`reset` を立てる。ファイルがなければ null。
 * `start` は `bytes` の頭のファイルの位置、`offset` は読んだ所の次、`more` は上限で止めて後ろに残りがあるか。`bytes` は最後の改行を含まない。
 */
export async function readAppendedBytes(
  path: string,
  offset: number,
  limit = APPENDED_LIMIT,
): Promise<{ bytes: Uint8Array; start: number; offset: number; reset: boolean; more: boolean } | null> {
  const size = await fileSize(path);
  if (size === null) return null;
  const reset = size < offset;
  const start = reset ? 0 : offset;
  const empty = { bytes: new Uint8Array(0), start, offset: start, reset, more: false };
  if (size === start) return empty;
  const read = async (from: number, to: number) => new Uint8Array(await Bun.file(path).slice(from, Math.min(size, to)).arrayBuffer());
  const first = await read(start, start + limit);
  let end = first.lastIndexOf(0x0a);
  let length = first.length;
  const chunks = [first];
  // 上限より長い行は、改行が見つかるまで少しずつ読み足す
  while (end < 0 && start + length < size) {
    const chunk = await read(start + length, start + length + APPENDED_STEP);
    const found = chunk.indexOf(0x0a);
    if (found >= 0) end = length + found;
    chunks.push(chunk);
    length += chunk.length;
  }
  if (end < 0) return empty;
  const bytes = chunks.length === 1 ? first : Buffer.concat(chunks, length);
  const next = start + end + 1;
  return { bytes: bytes.subarray(0, end), start, offset: next, reset, more: start + length < size || bytes.indexOf(0x0a, end + 1) >= 0 };
}

/** トランスクリプトの圧縮の区切りの行か。 */
export function isCompactBoundary(line: string): boolean {
  if (!line.includes('"compact_boundary"')) return false;
  try {
    return (JSON.parse(line) as { subtype?: unknown }).subtype === "compact_boundary";
  } catch {
    return false;
  }
}

/** 会話の記録のうち、最後の時刻を求める。ツールの結果と他のセッションからのメッセージは user の記録に含まれる。 */
export function parseLastActive(text: string): number | null {
  const lines = text.split("\n");
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i];
    if (!line?.includes('"timestamp"')) continue;
    try {
      const row = JSON.parse(line) as { type?: string; timestamp?: unknown };
      if ((row.type !== "user" && row.type !== "assistant") || typeof row.timestamp !== "string") continue;
      const at = Date.parse(row.timestamp);
      if (!Number.isNaN(at)) return at;
    } catch {
      continue; // 書き込み途中の行
    }
  }
  return null;
}

/** 直近の利用者の入力を探すとき、末尾から読む長さの上限。 */
const USER_INPUT_TAIL_MAX = 8 * 1024 * 1024;

/**
 * トランスクリプトの直近の利用者の入力（`user` の記録のうち、ツールの結果だけのものと、Claude Code が足した `isMeta` のものを除いた、最後の 1 つ）の本文。
 * ほかのセッションからのメッセージや通知も、利用者の入力の記録に入るので数える（それより前の入力は直近でない）。本文が文字列でなければ、文字の部分をつなぐ。
 */
export function parseLastUserInput(text: string): string | null {
  return lastUserInput(text)?.text ?? null;
}

function lastUserInput(text: string): { text: string; at: number | null } | null {
  const lines = text.split("\n");
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i];
    if (!line?.includes('"user"')) continue;
    let row: { type?: unknown; isMeta?: unknown; timestamp?: unknown; message?: { content?: unknown } };
    try {
      row = JSON.parse(line);
    } catch {
      continue; // 書き込み途中の行
    }
    if (row.type !== "user" || row.isMeta === true) continue;
    const parsed = typeof row.timestamp === "string" ? Date.parse(row.timestamp) : NaN;
    const at = Number.isNaN(parsed) ? null : parsed;
    const content = row.message?.content;
    if (typeof content === "string") return { text: content, at };
    if (!Array.isArray(content)) continue;
    const parts = content as Array<{ type?: unknown; text?: unknown }>;
    if (parts.every((part) => part?.type === "tool_result")) continue;
    return { text: parts.flatMap((part) => (part?.type === "text" && typeof part.text === "string" ? [part.text] : [])).join("\n"), at };
  }
  return null;
}

/** 末尾から読む範囲を倍にしていき、直近の利用者の入力（`parseLastUserInput`）を探す。`USER_INPUT_TAIL_MAX` まで読んで見つからなければ null。 */
export async function readLastUserInput(path: string): Promise<string | null> {
  return (await findLastUserInput(path))?.text ?? null;
}

/** 直近の利用者の入力とその時刻（時刻がなければ null）。見つからないときは null。 */
export async function findLastUserInput(path: string): Promise<{ text: string; at: number | null } | null> {
  const size = await fileSize(path);
  if (size === null) return null;
  for (let bytes = ACTIVITY_TAIL; ; bytes *= 2) {
    const start = Math.max(0, size - bytes);
    const text = await Bun.file(path).slice(start, size).text();
    const found = lastUserInput(start === 0 ? text : text.slice(text.indexOf("\n") + 1));
    if (found !== null || start === 0 || bytes >= USER_INPUT_TAIL_MAX) return found;
  }
}

/** 末尾から読む範囲を倍にしていき、会話の記録が見つかったら止める。 */
export async function readLastActive(path: string): Promise<number | null> {
  const size = await fileSize(path);
  if (size === null) return null;
  for (let bytes = ACTIVITY_TAIL; ; bytes *= 2) {
    const start = Math.max(0, size - bytes);
    const text = await Bun.file(path).slice(start, size).text();
    const at = parseLastActive(start === 0 ? text : text.slice(text.indexOf("\n") + 1)); // 読み始めの途中の行を除く
    if (at !== null || start === 0) return at;
  }
}

/** トランスクリプトの頭から読んで、最初の `timestamp`（ミリ秒）。頭の 64KB に見つからない、読めないときは null。 */
export async function readFirstTimestamp(path: string): Promise<number | null> {
  try {
    const text = await Bun.file(path).slice(0, 64 * 1024).text();
    for (const line of text.split("\n")) {
      if (!line.includes('"timestamp"')) continue;
      try {
        const at = Date.parse((JSON.parse(line) as { timestamp?: unknown }).timestamp as string);
        if (Number.isFinite(at)) return at;
      } catch {
        // 途中で切れた行など
      }
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * セッションがターンを終えたか。トランスクリプトの末尾の会話の行（サブエージェントのものを除く `user` か `assistant`）が、返し終えたアシスタントの発言
 * （`message.stop_reason` が `tool_use` でも null でもない。`talk.ts` の返し終えた行と同じ見方）なら true。読めない・見つからなければ false。
 */
export function parseTurnEnded(text: string): boolean {
  const lines = text.split("\n");
  for (let index = lines.length - 1; index >= 0; index--) {
    const line = lines[index]!;
    if (!line.includes('"user"') && !line.includes('"assistant"')) continue;
    let row: { type?: unknown; isSidechain?: unknown; isMeta?: unknown; message?: { stop_reason?: unknown; content?: unknown } };
    try {
      row = JSON.parse(line);
    } catch {
      continue; // 書き込み途中の行、読み始めの途中の行
    }
    if (row.isSidechain === true || (row.type !== "user" && row.type !== "assistant")) continue;
    // ターンの後に Claude Code が足す、meta やシステムの user 行（`<command-name>`・`<system-reminder>` など）は見ない
    if (row.type === "user" && (row.isMeta === true || systemText(row.message?.content))) continue;
    const stop = row.message?.stop_reason;
    return row.type === "assistant" && stop !== null && stop !== undefined && stop !== "tool_use";
  }
  return false;
}

/** user 行の中身が、`<` で始まるシステムの文だけか（利用者の文やツールの結果ではない）。 */
function systemText(content: unknown): boolean {
  const texts =
    typeof content === "string"
      ? [content]
      : Array.isArray(content) && content.every((part) => (part as { type?: unknown })?.type === "text")
        ? content.map((part) => String((part as { text?: unknown }).text ?? ""))
        : null;
  return texts !== null && texts.length > 0 && texts.every((text) => text.trimStart().startsWith("<"));
}

/** トランスクリプトの末尾を読んで、セッションがターンを終えたか（`parseTurnEnded`）。 */
export async function readTurnEnded(path: string): Promise<boolean> {
  return parseTurnEnded((await readTail(path, ACTIVITY_TAIL)) ?? "");
}

/** バックグラウンドの作業を待っているとみなす上限。始めてからこれより長くたった作業は、終わりの知らせがなくても待っていないとみなす（知らせの形が変わった・取りこぼしたときに、ずっと待たない）。 */
export const BACKGROUND_WAIT_MAX = 2 * 60 * 60_000;
/** バックグラウンドの作業を探すとき、末尾から読む長さ。 */
const BACKGROUND_TAIL = 4 * 1024 * 1024;
/** 終わりの知らせ（`<task-notification>`）のうち、作業が終わったことを示す状態。途中の知らせ（Monitor のイベントなど）は終わりとみなさない。 */
const BACKGROUND_ENDED = /<status>\s*(?:completed|failed|killed|stopped|cancelled|canceled|error)\s*<\/status>/;

/**
 * セッションが、始めてから `BACKGROUND_WAIT_MAX` たっていないバックグラウンドの作業の終わりを待っているか。
 * 始めた記録は、`run_in_background` を付けたツールの呼び出し（Bash、サブエージェントなど）、Monitor の呼び出し、
 * 結果の `toolUseResult` に `backgroundTaskId` か `status: "async_launched"` か `background: true`（バックグラウンドで動く Skill。`status: "forked"` も）があるツールの結果。結果が失敗なら始まっていない。
 * 終わりの知らせは、同じ `<tool-use-id>` を持ち、終わった状態の `<task-notification>`。サブエージェントの記録（`isSidechain`）は見ない。
 */
export function parseBackgroundWaiting(text: string, now: number): boolean {
  return waitingAt(backgroundStarts(text), now);
}

/** `starts`（終わりの知らせのない作業を始めた時刻）のうち、始めてから `BACKGROUND_WAIT_MAX` たっていないものがあるか。 */
function waitingAt(starts: readonly number[], now: number): boolean {
  return starts.some((at) => now - at < BACKGROUND_WAIT_MAX);
}

/** 終わりの知らせのないバックグラウンドの作業を始めた時刻（見分け方は `parseBackgroundWaiting`）。 */
function backgroundStarts(text: string): number[] {
  const started = new Map<string, number>();
  for (const line of text.split("\n")) {
    if (line.includes("<task-notification>")) {
      for (const chunk of line.split("<task-notification>").slice(1)) {
        const id = /<tool-use-id>\s*([^<\s]+)\s*<\/tool-use-id>/.exec(chunk)?.[1];
        if (id !== undefined && BACKGROUND_ENDED.test(chunk)) started.delete(id);
      }
      continue;
    }
    if (!/run_in_background|"Monitor"|backgroundTaskId|async_launched|"background":true|"forked"|"is_error":true/.test(line)) continue;
    let row: { type?: unknown; isSidechain?: unknown; timestamp?: unknown; message?: { content?: unknown }; toolUseResult?: unknown };
    try {
      row = JSON.parse(line);
    } catch {
      continue; // 書き込み途中の行、読み始めの途中の行
    }
    if (row.isSidechain === true || !Array.isArray(row.message?.content)) continue;
    const at = typeof row.timestamp === "string" ? Date.parse(row.timestamp) : NaN;
    if (Number.isNaN(at)) continue;
    for (const part of row.message.content as Array<Record<string, unknown>>) {
      if (row.type === "assistant" && part?.type === "tool_use" && typeof part.id === "string") {
        const input = part.input as { run_in_background?: unknown } | undefined;
        if (part.name === "Monitor" || input?.run_in_background === true) started.set(part.id, at);
      } else if (row.type === "user" && part?.type === "tool_result" && typeof part.tool_use_id === "string") {
        const result = row.toolUseResult as { backgroundTaskId?: unknown; status?: unknown; background?: unknown } | undefined;
        if (part.is_error === true) started.delete(part.tool_use_id);
        else if (typeof result === "object" && result !== null && (typeof result.backgroundTaskId === "string" || result.status === "async_launched" || result.status === "forked" || result.background === true))
          started.set(part.tool_use_id, at);
      }
    }
  }
  return [...started.values()];
}

/** `readBackgroundWaiting` の控え。トランスクリプトのパスごとに、読んだときの大きさと更新時刻と、終わりの知らせのない作業を始めた時刻。 */
export type BackgroundCache = Map<string, { size: number; mtimeMs: number; starts: number[] }>;
/** 控えに持つトランスクリプトの数の上限。超えたら控えを空にする（ひと眠りで替わった前のセッションの分を溜めない）。 */
const BACKGROUND_CACHE_MAX = 200;

/**
 * トランスクリプトの末尾を読んで、バックグラウンドの作業の終わりを待っているか（`parseBackgroundWaiting`）。
 * `cache` を渡すと、大きさと更新時刻が前に読んだときと同じなら読み直さず、前に読んだ始めた時刻で決める。
 */
export async function readBackgroundWaiting(path: string, now: number, cache?: BackgroundCache): Promise<boolean> {
  let info: { size: number; mtimeMs: number };
  try {
    info = await stat(path);
  } catch {
    cache?.delete(path);
    return false;
  }
  const held = cache?.get(path);
  if (held && held.size === info.size && held.mtimeMs === info.mtimeMs) return waitingAt(held.starts, now);
  const text = await Bun.file(path).slice(Math.max(0, info.size - BACKGROUND_TAIL), info.size).text();
  const starts = backgroundStarts(text);
  if (cache) {
    if (!cache.has(path) && cache.size >= BACKGROUND_CACHE_MAX) cache.clear();
    cache.set(path, { size: info.size, mtimeMs: info.mtimeMs, starts });
  }
  return waitingAt(starts, now);
}

async function fileSize(path: string): Promise<number | null> {
  try {
    return (await stat(path)).size;
  } catch {
    return null;
  }
}

async function readTail(path: string, bytes: number): Promise<string | null> {
  const size = await fileSize(path);
  if (size === null) return null;
  return Bun.file(path).slice(Math.max(0, size - bytes), size).text();
}

function count(value: unknown): number {
  return typeof value === "number" ? value : 0;
}
