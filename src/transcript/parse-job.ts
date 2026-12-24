/**
 * トランスクリプトの解析を Worker で走らせるための、Worker の側の処理と、メインとのやりとりの形。
 * Worker は、今読んでいる行の位置と通し番号を共有のメモリに書く。メインはそれを覗いて、1 行が長くかかったら Worker ごと打ち切る。
 * 行ごとには知らせず、一定の行ごとに、それまでの結果と待ち合わせ（区切り）をメインに送る。
 * 本文は、メインが共有のメモリに置いたバイト列を読む（読み直しのたびに送り直さない）。行の位置はバイトで数える。
 */

import { errorHead, type Pending, type TalkItem, type TalkParsers, TalkReader, TALK_PARSERS } from "./talk.ts";

/**
 * 共有のメモリ（`BigInt64Array`）のフィールド。`STAMP` は通し番号、`LINE` は今の行の位置（読んでいなければ -1）。
 * 書くあいだは `STAMP` を奇数にし、書き終えたら偶数に進める（seqlock）。メインは前後で同じ偶数のときだけ `LINE` を使う。
 * `STOP` はメインが立てる止めのフラグ（1 なら、今の行の後で止める）。時刻はスレッドをまたいで比べず、メインの時計だけで測る。
 */
export const STAMP = 0;
export const LINE = 1;
export const STOP = 2;
export const SHARED_SLOTS = 3;

/** 例外で飛ばした行。`at` は行の位置（本文の頭からのバイト数）、`error` は例外の頭。 */
export type SkippedLine = { at: number; error: string };

/** 読み取りの、区切りまでの結果。`next` は次に読む行の位置。`trace` は読んだ行の位置（頼んだときだけ）。 */
export type TalkProgress = { items: TalkItem[]; compactions: number; pending: Pending; next: number; skipped: SkippedLine[]; trace?: number[] };

/**
 * 読み取りのリクエスト。本文は `text` の頭の `length` バイト（行は改行で区切る）。
 * `from` の位置の行から読む。`slow` の行はコマンドを解析せずに読み、`skip` の行は飛ばす。`every` 行ごとに区切りを送る。
 * 行を読み終えるたびに止めのフラグ（`STOP`）を見て、立っていればそこで止める。`trace` なら読んだ行の位置も送る。
 */
export type TalkRequest = {
  type: "talk";
  job: number;
  text: SharedArrayBuffer;
  length: number;
  pending: Pending;
  from: number;
  slow: number[];
  skip: number[];
  every: number;
  trace: boolean;
  /** サブエージェントの記録を読むか（`TalkReader` の `sidechain`）。 */
  sidechain?: boolean;
};

export type JobRequest = { type: "init"; shared: SharedArrayBuffer } | TalkRequest;

export type JobReply =
  | { type: "checkpoint"; job: number; progress: TalkProgress }
  /** `done` は本文の終わりまで読んだか。false なら止めのフラグを見て `progress.next` で止めた。 */
  | { type: "talk"; job: number; progress: TalkProgress; done: boolean }
  /** `line` は失敗した行の位置（行の外なら -1）。 */
  | { type: "failed"; job: number; error: string; line: number };

type Scope = { postMessage(message: JobReply): void; onmessage: ((event: MessageEvent<JobRequest>) => void) | null };

/** Worker の中で呼ぶ。メインからのリクエストを受けて読む。 */
export function serveParser(parsers: TalkParsers = TALK_PARSERS): void {
  const scope = globalThis as unknown as Scope;
  let shared: BigInt64Array<ArrayBufferLike> = new BigInt64Array(SHARED_SLOTS);
  let stamp = 0n;
  let current = -1;
  // seqlock: 通し番号を奇数にしてから行を書き、偶数に進める
  const mark = (line: number) => {
    current = line;
    Atomics.store(shared, STAMP, (stamp += 1n));
    Atomics.store(shared, LINE, BigInt(line));
    Atomics.store(shared, STAMP, (stamp += 1n));
  };

  scope.onmessage = (event) => {
    const request = event.data;
    if (request.type === "init") {
      shared = new BigInt64Array(request.shared);
      stamp = Atomics.load(shared, STAMP);
      return;
    }
    try {
      readTalk(request, parsers, scope, mark, () => Atomics.load(shared, STOP) === 1n);
    } catch (error) {
      // 行の位置は残したまま知らせる（メインがその行を飛ばす）
      scope.postMessage({ type: "failed", job: request.job, error: errorHead(error), line: current });
    }
  };
}

function readTalk(request: TalkRequest, parsers: TalkParsers, scope: Scope, mark: (line: number) => void, stopped: () => boolean): void {
  const bytes = new Uint8Array(request.text, 0, request.length);
  const decoder = new TextDecoder();
  const reader = new TalkReader(request.pending, parsers, undefined, undefined, request.sidechain === true);
  const slow = new Set(request.slow);
  const skip = new Set(request.skip);
  let skipped: SkippedLine[] = [];
  let trace: number[] = [];
  let count = 0;
  const progress = (next: number): TalkProgress => {
    const result: TalkProgress = { ...reader.take(), pending: reader.pending(), next, skipped, ...(request.trace ? { trace } : {}) };
    skipped = [];
    trace = [];
    count = 0;
    return result;
  };
  let at = request.from;
  while (at < bytes.length) {
    // 区切りは `every` 行ごと。区切りの間は行のマークを外す
    if (count >= request.every) {
      mark(-1);
      scope.postMessage({ type: "checkpoint", job: request.job, progress: progress(at) });
    }
    const newline = bytes.indexOf(0x0a, at);
    const end = newline < 0 ? bytes.length : newline;
    const start = at;
    at = end + 1;
    count += 1;
    if (!skip.has(start)) {
      mark(start);
      if (request.trace) trace.push(start);
      // 共有のメモリからコピーして読む
      const failure = reader.read(decoder.decode(bytes.slice(start, end)), slow.has(start));
      if (failure) skipped.push({ at: start, error: errorHead(failure.error) });
    }
    // 止めのフラグが立っていれば、この行の後で止め、そこまでを区切りとして送る
    if (at < bytes.length && stopped()) {
      mark(-1);
      scope.postMessage({ type: "talk", job: request.job, progress: progress(at), done: false });
      return;
    }
  }
  mark(-1);
  scope.postMessage({ type: "talk", job: request.job, progress: progress(bytes.length), done: true });
}
