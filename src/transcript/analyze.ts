/**
 * トランスクリプトの解析を Worker で走らせ、メインのスレッドを塞がない。重い入力・壊れた入力で den を止めないため。
 * 1 行が `limitMs` を超えたら Worker ごと打ち切り、作り直す。
 * Worker は共有のメモリに今の行と通し番号だけを書く（seqlock）。時間はメインの時計（`performance.now()`）だけで測る: 覗いたときにその通し番号を初めて見た時刻を覚え、
 * 同じ通し番号のまま `limitMs` を超えていたら打ち切る。メインが詰まっても、読み終えた行を打ち切りと取り違えない。
 */

import { type JobReply, type JobRequest, LINE, SHARED_SLOTS, STAMP, STOP, type TalkProgress, type TalkRequest } from "./parse-job.ts";
import { type Pending, restOf, type TalkItem, type TalkRest } from "./talk.ts";

/** 1 行の解析の上限。 */
export const PARSE_LIMIT_MS = 1_000;
/** 解析を覗く間隔。 */
const PEEK_MS = 250;
/** 結果と待ち合わせを受け取る行の間隔。 */
const CHECKPOINT_LINES = 200;
/** Worker がリクエストを読み始めるまでを待つ上限（Worker を作れない、読み込めないとき）。 */
const START_LIMIT_MS = 2_000;
/** Worker が動かないことのログを出し直す間隔。 */
const TROUBLE_LOG_MS = 10 * 60_000;

/** Worker の入口。まとめた実行ファイル（`/$bunfs/` の中）では、`import.meta.url` が `src/cli.ts` のものになるので、`src/` から数える。 */
const PARSE_WORKER = new URL(import.meta.url.includes("/$bunfs/") ? "./transcript/parse-worker.ts" : "./parse-worker.ts", import.meta.url).href;

export type AnalyzerOptions = {
  /** Worker の入口。既定は `parse-worker.ts`。テストで解析を差し替える。 */
  worker?: string | URL;
  limitMs?: number;
  peekMs?: number;
  checkpointLines?: number;
};

/**
 * 飛ばした行。`at` は行の位置（本文の頭からのバイト数）。`reason` は、`error` なら例外で飛ばした、`slow` なら解析を打ち切ってコマンドを解析せずに読み直した、
 * `timeout` なら読み直しも打ち切って飛ばした、`failed` なら Worker が落ちたので飛ばした。
 */
export type TalkSkip = { at: number; reason: "error" | "slow" | "timeout" | "failed"; error: string | null };

/**
 * 読み取りの結果。`done` は本文の終わりまで読んだか。false なら `next`（バイト）の行から後は、次の読み取りに回す。
 * `compactions` は読んだ分の圧縮の区切りの数。`skipped` はログに残す行（`next` より後で飛ばすと決めた行も含む）。
 * `slow`・`skip` は `next` より後の、解析を打ち切った行（次の読み取りに渡す）。`trace` は読んだ行の位置（頼んだときだけ）。
 */
export type TalkOutcome = {
  items: TalkItem[];
  compactions: number;
  skipped: TalkSkip[];
  done: boolean;
  next: number;
  slow: number[];
  skip: number[];
  trace?: number[];
} & TalkRest;

/**
 * 読み取りの指定。`until` は止める時刻（`performance.now()`）。過ぎたら今の行の後で止め、行の打ち切りの後は読み直さずに返す。
 * `slow`・`skip` は前の読み取りで解析を打ち切った行の位置。
 */
/** `sidechain` はサブエージェントの記録を読むか（`TalkReader` の `sidechain`）。 */
export type TalkOptions = { until?: number; slow?: readonly number[]; skip?: readonly number[]; trace?: boolean; sidechain?: boolean };

/** Worker が動いているか。`since` は動かなくなった時刻（`Date.now()`）。 */
export type ParserHealth = { ok: true } | { ok: false; error: string; since: number };

type Outcome = JobReply | { type: "timeout"; line: number } | { type: "crashed"; line: number; started: boolean; error: string };

/** 解析の Worker を 1 つ持ち、リクエストを 1 つずつ走らせる。Worker は使い回し、打ち切ったとき・落ちたときだけ作り直す。 */
export class Analyzer {
  private worker: Worker | null = null;
  private shared: BigInt64Array<ArrayBufferLike> = new BigInt64Array(SHARED_SLOTS);
  private queue: Promise<unknown> = Promise.resolve();
  private job = 0;
  private trouble: { error: string; since: number; logged: number } | null = null;
  private readonly url: string | URL;
  private readonly limitMs: number;
  private readonly peekMs: number;
  private readonly every: number;

  constructor(options: AnalyzerOptions = {}) {
    this.url = options.worker ?? PARSE_WORKER;
    this.limitMs = options.limitMs ?? PARSE_LIMIT_MS;
    this.peekMs = options.peekMs ?? PEEK_MS;
    this.every = options.checkpointLines ?? CHECKPOINT_LINES;
  }

  /** Worker が動いているか。動かなくなってから、まだ 1 度も読めていなければ `ok: false`。 */
  health(): ParserHealth {
    return this.trouble ? { ok: false, error: this.trouble.error, since: this.trouble.since } : { ok: true };
  }

  /**
   * トランスクリプトの追記分（`bytes`。行は改行で区切る）を読む。行を打ち切ったら、最後に受け取った区切りから読み直す。
   * 打ち切った行は、1 回目はコマンドを解析せずに読み、2 回目は飛ばす。Worker が行の途中で落ちたら、その行を飛ばす。
   * `until` を過ぎたら、今の行の後で止めて `done: false` を返す。行の外で落ちた・Worker が動かないときは投げる。
   */
  async talk(bytes: Uint8Array, pending: Pending = {}, options: TalkOptions = {}): Promise<TalkOutcome> {
    const text = new SharedArrayBuffer(Math.max(1, bytes.length));
    new Uint8Array(text).set(bytes);
    const until = options.until ?? Infinity;
    const slow = new Set<number>(options.slow ?? []);
    const skip = new Set<number>(options.skip ?? []);
    const items: TalkItem[] = [];
    const skipped: TalkSkip[] = [];
    const trace: number[] = [];
    let compactions = 0;
    let from = 0;
    let state = pending;
    const accept = (progress: TalkProgress) => {
      items.push(...progress.items);
      compactions += progress.compactions;
      skipped.push(...progress.skipped.map(({ at, error }) => ({ at, reason: "error" as const, error })));
      trace.push(...(progress.trace ?? []));
      from = progress.next;
      state = progress.pending;
    };
    const finish = (done: boolean): TalkOutcome => {
      const next = done ? bytes.length : from;
      // 読んだ行の扱いをログに残す。飛ばすと決めた行は、まだ読んでいなくても今ログに残す
      for (const at of slow) {
        if (at < next && !skip.has(at)) skipped.push({ at, reason: "slow", error: null });
      }
      return {
        items,
        compactions,
        skipped: skipped.sort((a, b) => a.at - b.at),
        done,
        next,
        slow: [...slow].filter((at) => at >= next && !skip.has(at)),
        skip: [...skip].filter((at) => at >= next),
        ...(options.trace ? { trace } : {}),
        ...restOf(state),
      };
    };
    while (true) {
      const request = (job: number): TalkRequest => ({
        type: "talk",
        job,
        text,
        length: bytes.length,
        pending: state,
        from,
        slow: [...slow],
        skip: [...skip],
        every: this.every,
        trace: options.trace === true,
        ...(options.sidechain ? { sidechain: true } : {}),
      });
      const outcome = await this.run(request, accept, until);
      if (outcome.type === "talk") {
        accept(outcome.progress);
        return finish(outcome.done);
      }
      // 行の途中で落ちたものは、時間切れと同じくその行を読み直すか飛ばす。行の外で落ちた・始まらないものは、位置を保って投げる（次の読み取りでやり直す）
      const line = outcome.type === "checkpoint" ? -1 : outcome.line;
      if (line < 0) throw new Error(`トランスクリプトを解析できません: ${"error" in outcome ? outcome.error : outcome.type}`);
      if (outcome.type === "timeout" && !slow.has(line)) slow.add(line);
      else {
        skip.add(line);
        skipped.push({ at: line, reason: outcome.type === "timeout" ? "timeout" : "failed", error: "error" in outcome ? outcome.error : null });
      }
      // 時間を使い切っていれば、読み直しは次の読み取りに回す
      if (performance.now() > until) return finish(false);
    }
  }

  /** Worker を止める。次のリクエストで作り直す。 */
  close(): void {
    this.worker?.terminate();
    this.worker = null;
  }

  private ensure(): Worker {
    if (this.worker) return this.worker;
    const memory = new SharedArrayBuffer(SHARED_SLOTS * BigInt64Array.BYTES_PER_ELEMENT);
    this.shared = new BigInt64Array(memory);
    Atomics.store(this.shared, LINE, -1n);
    const worker = new Worker(this.url);
    // 待っているあいだに落ちた Worker も捨てて、次のリクエストで作り直す
    const gone = () => {
      if (this.worker === worker) this.worker = null;
    };
    worker.addEventListener("close", gone);
    worker.addEventListener("error", gone);
    worker.unref();
    worker.postMessage({ type: "init", shared: memory } satisfies JobRequest);
    this.worker = worker;
    return worker;
  }

  /** リクエストを順に走らせる。 */
  private run(make: (job: number) => JobRequest, onCheckpoint: (progress: TalkProgress) => void, until: number): Promise<Outcome> {
    const result = this.queue.then(() => this.runNow(make, onCheckpoint, until));
    this.queue = result.catch(() => undefined);
    return result;
  }

  private runNow(make: (job: number) => JobRequest, onCheckpoint: (progress: TalkProgress) => void, until: number): Promise<Outcome> {
    return new Promise<Outcome>((resolve) => {
      const worker = this.ensure();
      const shared = this.shared;
      const job = (this.job += 1);
      const posted = performance.now();
      const first = Atomics.load(shared, STAMP);
      // 通し番号を初めて見たメインの時刻
      let seen = { stamp: first, at: posted };
      /** seqlock で読む。書いている途中（奇数）や、読むあいだに変わったときは null。 */
      const peek = (): { stamp: bigint; line: bigint } | null => {
        const stamp = Atomics.load(shared, STAMP);
        if (stamp % 2n === 1n) return null;
        const line = Atomics.load(shared, LINE);
        return Atomics.load(shared, STAMP) === stamp ? { stamp, line } : null;
      };
      const finish = (outcome: Outcome, broken: boolean) => {
        clearInterval(timer);
        worker.onmessage = null;
        worker.onerror = null;
        worker.removeEventListener("close", closed);
        if (broken) {
          // 打ち切った・落ちた Worker は捨てて、次のリクエストで作り直す
          worker.terminate();
          if (this.worker === worker) this.worker = null;
        } else worker.unref();
        this.note(outcome);
        resolve(outcome);
      };
      // 落ちた行は、共有のメモリに残った行の位置で決める。読めなければ行の外とみなす
      const crashed = (error: string) => {
        const state = peek();
        const started = Atomics.load(shared, STAMP) !== first;
        finish({ type: "crashed", line: started && state ? Number(state.line) : -1, started, error }, true);
      };
      const closed = () => crashed("Worker が終わりました");
      const stopIfLate = (now: number) => {
        if (now > until) Atomics.store(shared, STOP, 1n);
      };
      const timer = setInterval(() => {
        const now = performance.now();
        stopIfLate(now);
        const state = peek();
        if (!state) return;
        if (state.stamp === first) {
          if (now - posted > START_LIMIT_MS) crashed("Worker が始まりません");
          return;
        }
        if (state.stamp !== seen.stamp) {
          seen = { stamp: state.stamp, at: now };
          return;
        }
        if (state.line >= 0n && now - seen.at > this.limitMs) finish({ type: "timeout", line: Number(state.line) }, true);
      }, this.peekMs);
      worker.onmessage = (event: MessageEvent<JobReply>) => {
        const reply = event.data;
        if (reply.job !== job) return;
        if (reply.type === "checkpoint") onCheckpoint(reply.progress);
        else finish(reply, reply.type === "failed");
      };
      worker.onerror = (event) => crashed(String(event.message ?? event));
      worker.addEventListener("close", closed);
      worker.ref();
      Atomics.store(shared, STOP, 0n);
      stopIfLate(posted);
      worker.postMessage(make(job));
    });
  }

  /** Worker が動かない（始まらない、行の外で落ちた）ことを覚え、ログに出す。同じあいだは `TROUBLE_LOG_MS` ごとに出し直す。読めたら忘れる。 */
  private note(outcome: Outcome): void {
    const unstarted = outcome.type === "crashed" && !outcome.started;
    const outside = (outcome.type === "crashed" || outcome.type === "failed") && outcome.line < 0;
    if (!unstarted && !outside) {
      if (outcome.type === "talk") this.trouble = null;
      return;
    }
    const error = "error" in outcome ? outcome.error : "解析が落ちました";
    const now = Date.now();
    this.trouble ??= { error, since: now, logged: -Infinity };
    this.trouble.error = error;
    if (now - this.trouble.logged >= TROUBLE_LOG_MS) {
      console.error(`talk: 解析の Worker が動いていません（${error}）`);
      this.trouble.logged = now;
    }
  }
}

let shared: Analyzer | null = null;

/** 既定の解析器。den の中で 1 つを使い回す。 */
export function defaultAnalyzer(): Analyzer {
  shared ??= new Analyzer();
  return shared;
}
