// お知らせの送信待ち。連絡係で人格に送る依頼とお知らせを積む・捨てる・持っておくだけを受け持ち、`Core` と den.db の表だけを使う。ほかの `*-desk.ts` の処理は呼ばない（型も import しない）。
// 届ける直前の見直しと連絡係への受け渡しは `NoticeDesk` が、`NoticeQueue` を読んで行う。

import napText from "../../prompts/nap.md" with { type: "text" };
import type { Core } from "./core.ts";
import type { Events, PersonaEvent } from "./events.ts";
import type { FindingNotices } from "./finding-notices.ts";
import { promptText } from "../config/prompts.ts";
import { answerRequest, type QuestionNotice } from "./question-notice.ts";
import type { Questions } from "./questions.ts";
import type { PersonaRecord, Store } from "./store.ts";

/** 自動のひと眠りを頼むお知らせの文（`prompts/nap.md`）。 */
export const NAP_TEXT = promptText(napText);

/** 連絡係で PR のオーナーに送る PR のお知らせの種類。 */
export type PullNotice = "merged" | "opened" | "pushed";

/**
 * 連絡係で人格に送る、GitHub の変化のお知らせ。`kind` は PR のお知らせか、受け持ちの issue を止めていた issue がすべて閉じたお知らせ（`unblocked`）。
 * `key` は PR か、止められていた issue の URL（小文字）。`rounds`（head が変わったと見た回ごとの、前の問い合わせの時刻と、変わったと見た時刻）と `branch`（PR のブランチの URL）は `pushed` だけが持つ。
 */
export type WorkNotice = { kind: PullNotice | "unblocked"; persona: string; key: string; text: string; rounds?: Array<{ since: number; at: number }>; branch?: string };

/**
 * 連絡係で人格に送る依頼。`kind` は検討の依頼（`request_review`）か作業の依頼（`advance_issue`）か停止のお知らせ（`stop_issue`）かひと眠りの依頼（自動と、コンソールの `ask_nap`）か質問の答え（`answer_question`）か取り下げ（`dismiss_question`。種類は答えと同じ `answer`）か、
 * サポートへのコマンドの解説の依頼（`explain_command`）か会議の依頼か、担当を増やすときの引き継ぎの日記の依頼（`split`）か、
 * デフォルトブランチ以外へのマージで issue が閉じないことのお知らせ（`unclosed`）か、受け持ちの PR がマージされた・出た・push されたお知らせ（`merged`・`opened`・`pushed`）か、
 * 手が止まったお知らせ（`stall`）か、受け持ちの issue を止めていた issue がすべて閉じたお知らせ（`unblocked`）か、見送りの指摘を利用者が採用か別イシューに替えたお知らせ（`finding`。`accept_finding`・`split_finding`）。
 * `key` は同じ依頼を見分ける鍵（指摘を替えたお知らせは小文字の `owner/repo` と指摘の指し方をつないだもの、検討と作業の依頼と停止のお知らせは issue（か PR）の URL、質問の答えと取り下げは `#q<番号>`、自動のひと眠りは null、コンソールから頼んだひと眠りは頼んだときのセッション、
 * 手が止まったお知らせは知らせると決めたときのセッション、
 * 解説の依頼は打った人格の id とコマンドを改行でつないだもの、会議の依頼は会議を始めた時刻、引き継ぎの日記の依頼（`split` の `from`）は増やす担当の id、
 * 閉じないお知らせはマージした PR の URL、PR のお知らせはその PR の URL（小文字）、止めていた issue が閉じたお知らせは止められていた issue の URL（小文字））。
 * `tick` は PR のお知らせだけに付け、積んだときに見回りでトランスクリプトを読み終えた回数（`ticksRead`）。これより後の見回りを待って届ける。
 * `rounds`（head が変わったと見た回ごとの、前の問い合わせの時刻 `since` と、変わったと見た時刻 `at`）と `branch`（PR のブランチの URL）は push されたお知らせだけに付け、
 * 本人の push かを見るのに使う（`GithubDesk.pullDoneBy`）。
 */
export type NoticeRequest = {
  kind: "review" | "advance" | "stop" | "nap" | "answer" | "explain" | "meeting" | "split" | "unclosed" | "stall" | "finding" | WorkNotice["kind"];
  persona: string;
  key: string | null;
  text: string;
  tick?: number;
  rounds?: Array<{ since: number; at: number }>;
  branch?: string;
};

export type NoticeQueueDeps = {
  core: Core;
  questions: Questions;
  /** まだ届けていない、見送りの指摘を採用か別イシューに替えたお知らせ。 */
  findingNotices: FindingNotices;
};

export class NoticeQueue {
  private readonly core: Core;
  private readonly store: Store;
  private readonly events: Events;
  /** 連絡係が知らせ終えたマージ権の記録の `seq`。人格の id ごと。覚えていない人格は `noticeBase` から数える。 */
  private readonly noticed = new Map<string, number>();
  /** den を起動したときの一番新しい記録の `seq`。起動より前のマージ権の変化は知らせない。 */
  private readonly noticeBase: number;
  /** お知らせの読み（`NoticeDesk.pendingNotices`）と、ひと眠りの依頼を積むのを、1 つずつ走らせる順番。 */
  private turn: Promise<unknown> = Promise.resolve();
  /** まだ知らせていない検討の依頼（`request_review`）と作業の依頼（`advance_issue`）と停止のお知らせ（`stop_issue`）と、ひと眠りの声かけと、質問の答え（`answer_question`）と取り下げ（`dismiss_question`）。頼んだ順。 */
  private reviews: NoticeRequest[] = [];
  /** 見回りでトランスクリプトを読み終えた回数。マージされたお知らせを、積んだ後の見回りまで取っておくのに使う（#1037-f）。 */
  private ticks = 0;
  /** `take` で取り出して届けている途中の依頼（`reviews` から外してある）。重ねない確かめ（`explain_command`）で、`reviews` と一緒に見る。 */
  private delivering: readonly NoticeRequest[] = [];
  /** 検討の依頼を足すたびに増やす。連絡係の待ちを終わらせる目安。 */
  private reviewRev = 0;

  constructor(private readonly deps: NoticeQueueDeps) {
    this.core = deps.core;
    this.store = deps.core.store;
    this.events = deps.core.events;
    // コンソールから答えたか取り下げて、前の den が人格に届ける前に止まったものは、届け直す
    for (const question of deps.questions.undelivered()) this.reviews.push(answerRequest(question));
    // 見送りの指摘を採用か別イシューに替えたお知らせも、前の den が届ける前に止まったものは届け直す
    for (const { key, persona, text } of deps.findingNotices.all()) this.reviews.push({ kind: "finding", persona, key, text });
    this.noticeBase = this.events.latest();
  }

  /** `NoticeQueue` のリビジョン。依頼を足すか、読み直させるたびに増える。 */
  get rev(): number {
    return this.reviewRev;
  }

  /** 見回りでトランスクリプトを読み終えた回数。 */
  get ticksRead(): number {
    return this.ticks;
  }

  /** まだ届けていない依頼がないか。 */
  get empty(): boolean {
    return this.reviews.length === 0;
  }

  /** 依頼を送信待ちの最後に積む。変化は、呼び出し側が知らせる。 */
  add(row: NoticeRequest): void {
    this.reviews.push(row);
    this.reviewRev++;
  }

  /** まだ届けていない依頼と、届けている途中（`take` で取り出した分）の依頼に、`match` に合うものがあるか。 */
  pending(match: (row: NoticeRequest) => boolean): boolean {
    return this.reviews.some(match) || this.delivering.some(match);
  }

  /** まだ届けていない `kind` の依頼を捨てる。`persona` を渡せば、その人格あてのものだけ。 */
  drop(kind: NoticeRequest["kind"], persona?: string): void {
    this.reviews = this.reviews.filter((row) => !(row.kind === kind && (persona === undefined || row.persona === persona)));
  }

  /**
   * GitHub の変化のお知らせ（`GithubDesk`）を、お知らせの送信待ちに積む。まだ届けていない同じお知らせは重ねない。ロックの中で呼ぶ。
   * push されたお知らせは、まだ届けていない同じお知らせがあれば、その回の push（`rounds`）を足して 1 つにする。届けている最中なら別に積む（外からの push を落とさないよう、重なってもよいとする）。
   */
  addWorkNotices(notices: readonly WorkNotice[]): void {
    let added = false;
    for (const notice of notices) {
      const same = (row: NoticeRequest) => row.kind === notice.kind && row.persona === notice.persona && row.key === notice.key;
      const waiting = this.reviews.find(same);
      if (waiting && notice.kind === "pushed") {
        waiting.rounds = [...(waiting.rounds ?? []), ...(notice.rounds ?? [])];
        waiting.tick = this.ticks;
        continue;
      }
      if (waiting || (notice.kind !== "pushed" && this.delivering.some(same))) continue;
      this.reviews.push(notice.kind === "unblocked" ? notice : { ...notice, tick: this.ticks });
      added = true;
    }
    if (!added) return;
    this.reviewRev++;
    this.core.changes.notify();
  }

  /**
   * 作業の依頼（`advance`）か検討の依頼（`review`）か停止のお知らせ（`stop`）を、お知らせの送信待ちに積む。`url` は issue か PR の URL。
   * まだ届けていない同じ依頼があれば重ねない。前の停止のお知らせは、最後に積み直す（間に入れ直した依頼より後に届ける）。
   */
  notifyQueue(kind: "advance" | "review" | "stop", persona: string, url: string, text: string): void {
    const same = (row: NoticeRequest) => row.kind === kind && row.persona === persona && row.key === url;
    if (kind === "stop") this.reviews = this.reviews.filter((row) => !same(row));
    if (!this.reviews.some(same)) this.add({ kind, persona, key: url, text });
    this.core.changes.notify();
  }

  /**
   * `QuestionDesk` のお知らせを、お知らせの送信待ちに積む。同じ解説の依頼は、まだ届けていないものにも、届けている途中（`take` で取り出した分）のものにも重ねない。
   * 同じ指摘のまだ届けていないお知らせがあれば、宛先と文を置き換える（den.db と同じ）。質問の答えと取り下げはいつも積む。
   */
  notifyQuestion(notice: QuestionNotice): void {
    const same = (row: NoticeRequest) => row.kind === notice.kind && row.key === notice.key;
    if (notice.kind === "explain" && this.pending(same)) return;
    const queued = notice.kind === "finding" ? this.reviews.findIndex(same) : -1;
    if (queued >= 0) this.reviews[queued] = notice;
    else if (notice.kind !== "finding" || !this.delivering.some((row) => same(row) && row.persona === notice.persona && row.text === notice.text)) this.reviews.push(notice);
    this.reviewRev++;
  }

  /** 会議の依頼（`key` は会議の鍵 `OngoingMeeting.key`）か、引き継ぎの日記の依頼（`key` は増やす担当の id）を積む。変化は、呼び出し側が知らせる。 */
  ask(kind: "meeting" | "split", persona: string, key: string, text: string): void {
    this.add({ kind, persona, key, text });
  }

  /** まだ届けていない自動のひと眠りの依頼を捨て（コンソールから頼んだものは残す）、頼んだフラグも外す。 */
  dropAutoNaps(): void {
    const dropped = this.reviews.filter((row) => row.kind === "nap" && row.key === null).flatMap((row) => this.store.get(row.persona) ?? []);
    this.reviews = this.reviews.filter((row) => !(row.kind === "nap" && row.key === null));
    if (dropped.length > 0) void this.saveNaps(dropped);
  }

  /** 担当の増やし `key` の、まだ届けていない日記の依頼を捨てる。 */
  dropSplitAsk(key: string): void {
    this.reviews = this.reviews.filter((row) => !(row.kind === "split" && row.key === key));
  }

  /**
   * 人格のセッションへのひと眠りの依頼を、連絡係で届ける分に積む（`ask_nap` と同じ）。`pressed` は頼んだ時刻。
   * 連絡係がお知らせを読む間（`NoticeDesk.pendingNotices` は依頼を取り出して届ける）と重ねないよう、お知らせの読みと同じ順番に並ぶ。
   */
  queueNap(record: PersonaRecord, sessionId: string, pressed: number): Promise<void> {
    return this.inTurn(() => {
      // 読む間に同じセッションへ声かけを届けていれば（自動の依頼）、重ねて頼まない
      if (record.napDelivered === sessionId && (record.napDeliveredAt ?? -Infinity) >= pressed) return;
      if (this.reviews.some((row) => row.kind === "nap" && row.persona === record.id && row.key === sessionId)) return;
      this.drop("nap", record.id);
      this.add({ kind: "nap", persona: record.id, key: sessionId, text: NAP_TEXT });
    });
  }

  /** 自動のひと眠りの依頼を積む。まだ届けていないひと眠りの依頼があれば重ねない。変化は、呼び出し側が知らせる。 */
  askAutoNap(persona: string): void {
    if (!this.reviews.some((row) => row.kind === "nap" && row.persona === persona)) this.add({ kind: "nap", persona, key: null, text: NAP_TEXT });
  }

  /** おいとました人格あてのお知らせを片付ける。`main` は残ったメインの id（いなければ null）。den.db に書けなくても投げない。 */
  retire(id: string, main: string | null): void {
    // まだ届けていない答えは捨てる（同じ id で増やし直した担当には届けない）
    this.drop("answer", id);
    // まだ届けていない、指摘を替えたお知らせは、メインに付け替える（直しを担当に送るのは残った人格に任せる）。メインがいなければ捨てる
    this.reviews = this.reviews.flatMap((row) => (row.kind === "finding" && row.persona === id ? (main !== null ? [{ ...row, persona: main }] : []) : [row]));
    attempt(() => this.deps.findingNotices.movePersona(id, main), `findings: ${id}: 指摘のお知らせを付け替えられません:`);
  }

  /** 見回りでトランスクリプトを読み終えたので、この見回りを待っていた PR のお知らせ（届けている途中のものも）を、連絡係に読み直させる（#1037-f）。 */
  noteTick(): void {
    const waited = this.pending((row) => row.tick === this.ticks);
    this.ticks++;
    if (!waited) return;
    this.reviewRev++;
    this.core.changes.notify();
  }

  /** 取っておいた依頼を、連絡係の次の問い合わせを待たずに届ける（緊急停止からの再開）。変化は、呼び出し側が知らせる。 */
  recheck(): void {
    this.reviewRev++;
  }

  /** ここまでのマージ権の記録を、連絡係で知らせたことにする。 */
  skipMergeNotice(record: PersonaRecord): void {
    const newest = this.events.newest(record.id);
    if (newest !== null) this.noticed.set(record.id, newest);
  }

  /** 人格に、どのマージ権の記録（`seq`）まで知らせたか。 */
  mergeSeen(persona: string): number {
    return this.noticed.get(persona) ?? this.noticeBase;
  }

  /** 人格に、`seq` までのマージ権の記録を知らせたことにする（前には戻さない）。 */
  markMerge(persona: string, seq: number): void {
    this.noticed.set(persona, Math.max(this.mergeSeen(persona), seq));
  }

  /** まだ知らせていないマージ権の記録。 */
  mergeRows(): Array<{ persona: string; event: PersonaEvent }> {
    const from = Math.min(this.noticeBase, ...this.noticed.values());
    return this.events.ofKind("merge", from).filter(({ persona, event }) => event.seq > this.mergeSeen(persona));
  }

  /** `run` を、前に並んだものが（失敗しても）終わってから走らせる。 */
  inTurn<T>(run: () => T | Promise<T>): Promise<T> {
    const queued = this.turn.then(run, run);
    this.turn = queued;
    return queued;
  }

  /** 並んでいるもの（`inTurn`）が終わるのを待つ。失敗しても投げない。 */
  async settled(): Promise<void> {
    await this.turn.catch(() => undefined);
  }

  /** まだ届けていない依頼をすべて取り出す。`delivered` を呼ぶまで、届けている途中の依頼として見せておく（同じ依頼が来ても重ねない）。 */
  take(): readonly NoticeRequest[] {
    const taken = this.reviews;
    this.reviews = [];
    this.delivering = taken;
    return taken;
  }

  /** 取り出した依頼（`take`）を届け終えたか、戻した。 */
  delivered(): void {
    this.delivering = [];
  }

  /** 取り出した依頼のうち取っておく `kept` を送信待ちの先頭に戻し、`live` でない依頼を捨てる。取り出した後に足された同じ依頼は 1 つにする。 */
  putBack(kept: readonly NoticeRequest[], live: (row: NoticeRequest) => boolean): void {
    this.reviews = mergeReviews(kept, this.reviews).filter(live);
  }

  /**
   * ひと眠りの依頼を届けた・捨てたことを保存する。捨てた依頼（`undue`）は、頼んだフラグ（`napAsked`）も外す。その日のうちに、条件がそろえばもう一度頼む。
   * お知らせを待たせないよう、終わりは待たない。
   */
  saveNaps(undue: PersonaRecord[]): Promise<void> {
    return this.core.locked(async () => {
      for (const record of undue) delete record.napAsked;
      await this.store.save();
    }, false).catch((error) => console.error("nap: ひと眠りの依頼を保存できません:", error));
  }
}

/** den.db に書く。書けなくても、`failed` を添えてログに出すだけで続ける。 */
export function attempt(write: () => unknown, failed: string): void {
  try {
    write();
  } catch (error) {
    console.error(failed, error);
  }
}

/**
 * 取っておく依頼に、読んでいる間に足された依頼をつなぐ。同じ種類・同じ人格・同じ issue の依頼は 1 つにする。
 * push されたお知らせは、足された方の回（`rounds`）も取っておく方に足す（外からの push を落とさないため）。
 */
function mergeReviews(first: readonly NoticeRequest[], added: readonly NoticeRequest[]): NoticeRequest[] {
  const merged = first.map((row) => ({ ...row }));
  for (const review of added) {
    const same = merged.find((row) => row.kind === review.kind && row.persona === review.persona && row.key === review.key);
    if (!same) merged.push(review);
    // 指摘を替えたお知らせは、後から替え直した文にする（採用に替えた後に人格が見送りに戻し、利用者が別イシューに替えたなど）
    else if (review.kind === "finding") same.text = review.text;
    else if (review.kind === "pushed") {
      same.rounds = [...(same.rounds ?? []), ...(review.rounds ?? [])];
      same.tick = Math.max(same.tick ?? -1, review.tick ?? -1);
    }
  }
  return merged;
}
