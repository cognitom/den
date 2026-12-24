// 会議・共有のメモリ・レポートの処理。会議の開け閉めと参加者のオン・オフ、共有のメモリの項目の書き・直しの案・消し、各リポジトリの `MEMORY.md` の行のそろえ、速報と日次のまとめの見回りと一覧。
// 質問の登録は `QuestionDesk`、マージ権は `MergeRights`、お知らせの送信待ちは `NoticeQueue`、`claude agents` と最終活動は `PersonaDesk`、人格のオン・オフは `PowerDesk`、対応中の issue は `Queues` に任せる。

import { rm, stat } from "node:fs/promises";
import { join } from "node:path";
import meetingAskTemplate from "../../prompts/meeting-ask.md" with { type: "text" };
import meetingChairTemplate from "../../prompts/meeting-chair.md" with { type: "text" };
import meetingSmallAskTemplate from "../../prompts/meeting-small-ask.md" with { type: "text" };
import { DenError, messageOf } from "../state/errors.ts";
import type { Events } from "../state/events.ts";
import type { Meeting, MeetingEnded, MeetingState } from "../config/meeting.ts";
import { memoryDirOf, prepareMemory, profileMemoryDir } from "../config/memory.ts";
import type { PersonaDesk } from "./persona-desk.ts";
import type { KnownAgents, PowerDesk } from "./power-desk.ts";
import { fillPrompt } from "../config/prompts.ts";
import type { QuestionDesk } from "./question-desk.ts";
import { parseQuestionRef, QUESTION_TEXT_MAX } from "../state/questions.ts";
import { type WorkingCache, workingOf } from "../state/queues.ts";
import { redact } from "../transcript/redact.ts";
import { type AnyJob, buildFlash, dayStart, type FlashTranscript, isDaily, jobLabel, lastLineEnd, type MaterialPersona, REPORT_TAG, REPORT_TIMEOUT, ReplyReader, type ReportCursor, type Reporter } from "../report/report.ts";
import { MEETING_REPORT_MAX, type ReportShelf } from "../report/report-shelf.ts";
import { type Repo, sessionName } from "../config/repos.ts";
import type { SharedInput, SharedMemory } from "../config/shared-memory.ts";
import type { State } from "../state/state.ts";
import type { PersonaRecord } from "../state/store.ts";
import { isSupport, MEETING_SKILL, SUPPORT_ID } from "../config/support.ts";

/** 会議（#646）を開いてから、議長が終えないまま den が閉じるまでの長さ。 */
export const MEETING_TIMEOUT = 6 * 60 * 60_000;
/** 会議を終えてから、会議のためにオンにした人格をオフに戻すまでおく長さ（議長の `finish_meeting` の応答が届くように）。 */
const MEETING_STOP_DELAY = 30_000;
/** 速報（#1051）の材料を数えにいく間。前の速報から後の材料が上限に達したか・日が替わったかを、この間をおいて見る。 */
const REPORT_MEASURE_MS = 10 * 60_000;
/** 書いている途中の速報を確かめにいく間（セッションの一覧を見回りごとに読まないように）。 */
const REPORT_CHECK_MS = 60_000;
/** 速報の失敗が続いている間の、材料を数えにいく間（必ず失敗する状態で、セッションを起動し続けないように）。 */
const REPORT_RETRY_MS = 60 * 60_000;
/** 速報か日次のまとめが失敗したときの、記録の文の終わり（範囲をどうするか）。`job` が分からなければ速報のもの。 */
function retryTail(job: AnyJob | null): string {
  return job && isDaily(job) ? "。次の計測で頼み直す" : "。この範囲は次の速報に含める";
}
/** 初めての会議（前に開いた日時がない）で、参加者にする人格の動きの長さ。これより前から動いていない人格は呼ばない。 */
const MEETING_FIRST_SPAN = 7 * 24 * 60 * 60_000;

export type MeetingDeskDeps = {
  state: State;
  /** 会議の設定と様子。会議を持たない den では null。 */
  meeting: Meeting | null;
  /** 共有のメモリ。メモリの置き場所を持たない den では null。 */
  shared: SharedMemory | null;
  /** 速報を書くレポートのセッション。速報を作らない den では null。 */
  report: Reporter | null;
  /** 速報と日次のまとめと会議の記録の置き場所。持たない den では null。 */
  reports: ReportShelf | null;
  /** 連絡係を持つ den か。持たなければ、会議を開けない。 */
  liaison: boolean;
  questionDesk: QuestionDesk;
  /** 待つ（`ManagerOptions.delay`）。 */
  delay: (ms: number) => Promise<void>;
  personas: Pick<PersonaDesk, "agentsOf" | "lastActive" | "processOf" | "profileOfGroup" | "transcriptOf">;
  power: PowerDesk;
};

export class MeetingDesk {
  private readonly events: Events;
  private readonly now: () => number;
  private readonly shared: SharedMemory | null;
  /** 共有のメモリをそろえる前にメモリの場所を用意できなかったリポジトリ（短縮名）と、最後にログに出したエラー。同じエラーは続けて出さない。用意できたら外す。 */
  private readonly memoryPrepareErrors = new Map<string, string>();
  /** 会議の後に、会議のためにオンにした人格をオフに戻す処理。 */
  private meetingStop: Promise<void> | null = null;
  /** 最後に速報の材料を数えにいった時刻。 */
  private reportMeasuredAt = Number.NEGATIVE_INFINITY;
  /** 速報の失敗が続いているか。続く間は、最初の 1 回だけ `alert` の記録を残す。速報ができたら戻す。 */
  private reportFailing = false;
  /**
   * 日次のまとめの失敗が続いている日（`day`）と、最初に失敗したときの速報の受け持つ日（`cursorDay`）。null なら続いていない。
   * 続く間は、最初の 1 回だけ `alert` の記録を残す。日次のまとめができたか、あきらめたら戻す。
   */
  private dailyFailed: { day: number; cursorDay: number } | null = null;
  /** 日次のまとめを、次に頼んでよい時刻（失敗したら間をおく）。 */
  private dailyRetryAt = Number.NEGATIVE_INFINITY;
  /** 頼んでいる途中の速報を、次に確かめてよい時刻（確かめそこねたら、間をおく）。 */
  private reportCheckAfter = Number.NEGATIVE_INFINITY;
  /** 速報の材料の返事を、トランスクリプトの続きだけ読む読み手。 */
  private readonly replyReader = new ReplyReader();

  constructor(private readonly deps: MeetingDeskDeps) {
    this.events = deps.state.core.events;
    this.now = deps.state.core.now;
    this.shared = deps.shared;
  }

  /** 会議の設定と様子。持たない den では `unavailable`。 */
  requireMeeting(): Meeting {
    if (!this.deps.meeting) throw new DenError("unavailable", "この den は会議を持ちません");
    return this.deps.meeting;
  }

  /** 速報と日次のまとめと会議の記録の置き場所。持たない den では `unavailable`。 */
  requireReports(): ReportShelf {
    if (!this.deps.reports) throw new DenError("unavailable", "この den はレポートの置き場所を持ちません");
    return this.deps.reports;
  }

  /** 速報と日次のまとめと会議の記録の日ごとの一覧（`list_reports`。#1054・#1046）。 */
  listReports(input: { month?: unknown; before?: unknown; limit?: unknown }): ReturnType<ReportShelf["list"]> {
    return this.requireReports().list(input, this.now());
  }

  /** 共有のメモリ。メモリの置き場所を持たない den では `unavailable`。 */
  requireShared(): SharedMemory {
    if (!this.shared) throw new DenError("unavailable", "この den はメモリの置き場所を持ちません");
    return this.shared;
  }

  /** 議長のサポートが会議中に呼んだか。サポートでなければ `invalid`、会議中でなければ `conflict`。`act` はすること、`can` は会議中ならできること（断る文に書く）。 */
  private async requireChair(id: string, act: string, can: string): Promise<{ shared: SharedMemory; meeting: Meeting; state: MeetingState }> {
    if (id !== SUPPORT_ID) throw new DenError("invalid", `${act}のは議長の 🛟 サポートです`);
    const shared = this.requireShared();
    const meeting = this.requireMeeting();
    const state = await meeting.get();
    if (state.running === null) throw new DenError("conflict", `${can}のは会議中だけです`);
    return { shared, meeting, state };
  }

  /**
   * 会議で、共有のメモリの項目を 1 つ書く（`write_shared_memory`。#985）。議長のサポートだけが、会議中に呼ぶ。
   * 新しい項目は、項目の数がメモリの容量に達していれば `conflict`（足す代わりに消す項目を `remove_memory` で消してから足す）。コアルールの項目は `conflict`（`propose_core_rule` で案を出す）。
   */
  async writeSharedMemory(id: string, input: SharedInput): Promise<{ name: string; created: boolean; count: number; capacity: number }> {
    const { shared, state } = await this.requireChair(id, "共有のメモリを書く", "共有のメモリを書ける");
    return shared.write(input, state.memory_capacity, this.now());
  }

  /**
   * コアルールの項目の直しの案を出す（`propose_core_rule`。#1101）。議長のサポートだけが呼ぶ。案を置き、利用者への承認をサポートの名前で登録する
   * （同じ項目の承認を待つ前の案があれば、その承認を聞き直す）。利用者がコンソールで承認すると、den が項目を案に入れ替える（`QuestionDesk.answerQuestion`）。
   * 会議中だけ呼べる（会議中でなければ `conflict`）。項目がなければ `not_found`、コアルールでなければ `conflict`。
   */
  async proposeCoreRule(id: string, input: SharedInput): Promise<{ name: string; question: string }> {
    const { shared } = await this.requireChair(id, "コアルールの直しの案を出す", "コアルールの直しの案を出せる");
    const { name, question } = await shared.propose(input, this.now(), async (previous, item) => {
      const waiting = previous !== null && this.deps.state.questions.waitingNums().includes(previous) ? previous : null;
      return parseQuestionRef((await this.deps.questionDesk.putQuestion(SUPPORT_ID, coreProposalText(item, input), undefined, waiting, undefined, "approval")).question.id);
    });
    return { name, question: `#q${question}` };
  }

  /**
   * 案がなくなったコアルールの直しの案の承認 `num` を、議長のサポートの名前で取り下げる（項目を消した・コアルールから外した）。
   * 答えを待っていなければ何もしない。取り下げられなくてもログに残すだけ（承認しても、案がなければ入れ替わらない）。
   */
  private async withdrawCoreApproval(num: number | null, why: string): Promise<void> {
    if (num === null || !this.deps.state.questions.waitingNums().includes(num)) return;
    try {
      const [, repo] = await this.deps.state.core.resolve(SUPPORT_ID, true);
      this.deps.questionDesk.questionResult(repo, this.deps.state.questions.withdraw(num, SUPPORT_ID, why, this.now()));
      this.deps.state.core.changes.notify();
    } catch (error) {
      console.error(`memory: #q${num} のコアルールの直しの案の承認を取り下げられません:`, error);
    }
  }

  /** 共有のメモリの 1 項目を、各リポジトリの `MEMORY.md` の行ごと消す（`delete_shared_memory`）。 */
  async deleteSharedMemory(name: unknown): Promise<{ name: string; lines_removed: number }> {
    const { dropped, ...result } = await this.requireShared().delete(name);
    await this.withdrawCoreApproval(dropped, "直しの案のコアルールの項目が消えた");
    return result;
  }

  /**
   * 会議をすぐ開く（`open_meeting`）。始めた日時を書いてホームのリビジョンを上げ、参加者（前の会議から今までに動いていた人格。サポートを除く）を決めて、
   * オフラインの参加者と議長のサポートを枠を超えてオンにし、連絡係で参加者に持ち寄りを、サポートに会議を頼む（`gatherMeeting`）。`get_meeting` と同じ形で返す。
   * 会議中なら `conflict`。会議・連絡係・サポートを持たない den では `unavailable`。
   */
  async openMeeting(): Promise<MeetingState> {
    const meeting = this.requireMeeting();
    this.requireOpenable();
    await this.startMeeting(meeting, false, (since, key) => this.gatherMeeting(meeting, since, key));
    return meeting.get();
  }

  /** 会議を開ける den か。連絡係かサポートを持たなければ `unavailable`。 */
  private requireOpenable(): void {
    if (!this.deps.liaison) throw new DenError("unavailable", "連絡係を起動しない設定（DEN_LIAISON=false）なので、会議を開けません");
    if (!this.deps.state.core.supportRepo()) throw new DenError("unavailable", "議長のサポートがいないので、会議を開けません");
  }

  /**
   * 小さな会議を開く（`open_small_meeting`。#1107・#1298）。サポートが利用者との相談から、相談の中身 `topic` と、要るときだけ参加者（人格の id）と議題の項目の名前 `item` を決めて呼ぶ。
   * 参加者は 0 人でもよく、項目は決めなくてもよい。会議の間は、定期の会議と同じツールで、いくつの項目でも書き換え・削除・追加できる（容量とコアルールの扱いも同じ）。
   * 提出を集めず、参加者に議題で困る場面を頼む（オフラインの参加者は枠を超えてオンにする）。進め方と書き方は定期の会議と同じで、`finish_meeting` で終える。
   * 定期の会議の「前回」に数えない（前に開いた日時と前の会議の結果を替えない）。`get_meeting` の形に、依頼を送った参加者の id（`participants`）を足して返す。
   * サポートでない `id`、id の並びでない参加者・サポートを含む参加者・空の `topic`・文字列でない `item` は `invalid`、知らない参加者とない項目は `not_found`、会議中なら `conflict`。
   * 会議・連絡係・サポート・共有のメモリを持たない den では `unavailable`。
   */
  async openSmallMeeting(id: string, participants: unknown, item: unknown, topic: unknown): Promise<MeetingState & { participants: string[] }> {
    if (id !== SUPPORT_ID) throw new DenError("invalid", "小さな会議を開くのは議長の 🛟 サポートです");
    const meeting = this.requireMeeting();
    const shared = this.requireShared();
    this.requireOpenable();
    const list = participants ?? [];
    if (!Array.isArray(list) || !list.every((one) => typeof one === "string")) throw new DenError("invalid", "participants は参加者の人格の id の並びです");
    const ids = [...new Set(list as string[])];
    if (ids.includes(SUPPORT_ID)) throw new DenError("invalid", "議長のサポートは参加者に入れません");
    if (typeof topic !== "string" || topic.trim() === "") throw new DenError("invalid", "topic（相談の中身）が空です");
    if (item !== undefined && item !== null && typeof item !== "string") throw new DenError("invalid", "item は共有のメモリの項目の名前です");
    const known = new Set(this.deps.state.core.records(await this.deps.state.core.availableRepos()).map(([record]) => record.id));
    const unknown = ids.filter((one) => !known.has(one));
    if (unknown.length > 0) throw new DenError("not_found", `人格 ${unknown.join("・")} はいません`);
    let found: { name: string; title: string } | null = null;
    if (typeof item === "string" && item !== "") {
      found = (await shared.list()).items.find((row) => row.name === item) ?? null;
      if (!found) throw new DenError("not_found", `共有のメモリ ${item} はありません`);
    }
    const joined = await this.startMeeting(meeting, true, (_, key) => this.gatherSmallMeeting(meeting, ids, found, topic.trim(), key));
    return { ...(await meeting.get()), participants: joined };
  }

  /**
   * 会議を始め、`gather`（前に開いた日時と会議の鍵を渡す）で参加者を集める。会議の鍵を始めた時刻にし、ホームのリビジョンを上げる。会議の間は自動のひと眠りを頼まないので、
   * まだ届けていない自動の依頼は捨て（コンソールから頼んだものは残す）、頼んだフラグも外す（会議の後に、条件がそろえばもう一度頼む）。
   * 集められなければ、会議を開いたままにせず、前に開いた日時も戻す（期日はそのまま）。
   */
  private async startMeeting<T>(meeting: Meeting, small: boolean, gather: (since: number | null, key: string) => Promise<T>): Promise<T> {
    const at = this.now();
    const { since } = await meeting.begin(at, small);
    const key = String(at);
    this.deps.state.ongoing.key = key;
    this.deps.state.noticeQueue.dropAutoNaps();
    this.deps.state.core.bumpPersonas();
    try {
      return await gather(since, key);
    } catch (error) {
      await this.closeMeeting(await meeting.abort(since), `${small ? "小さな会議" : "会議"}を開けなかった: ${messageOf(error)}`, ["den", "alert"]);
      throw error;
    }
  }

  /**
   * 会議を終える（`finish_meeting`）。議長のサポートが、足した数・戻した数・消した数を付けて呼ぶ。前の会議の結果に書き（小さな会議では書かない）、ホームのリビジョンを上げ、
   * 共有のメモリの行を各 `MEMORY.md` にそろえ、会議のためにオンにした人格をオフに戻す。`get_meeting` と同じ形で返す。
   * `report` は議長が書いた会議の記録の本文（md。#1046）。あれば、レポートの置き場所（設定の `reports/`）に、フロントマターを付けて置く（置けなくても会議は終え、記録に残す）。
   * サポートでない `id`、0 以上の整数でない数、文字列でないか空白だけか長すぎる `report` は `invalid`（会議は終えない）、会議中でなければ `conflict`。
   */
  async finishMeeting(id: string, added: unknown, restored: unknown, removed: unknown, report?: unknown): Promise<MeetingState & { report?: string }> {
    const meeting = this.requireMeeting();
    if (id !== SUPPORT_ID) throw new DenError("invalid", "会議を終えるのは議長の 🛟 サポートです");
    const result = { added: countArg(added, "added"), restored: countArg(restored, "restored"), removed: countArg(removed, "removed") };
    if (report !== undefined && report !== null && typeof report !== "string") throw new DenError("invalid", "report は会議の記録の本文（md）です");
    if (typeof report === "string" && report.trim() === "") throw new DenError("invalid", "report（会議の記録の本文）が空です");
    if (typeof report === "string" && report.length > MEETING_REPORT_MAX) throw new DenError("invalid", `report は ${MEETING_REPORT_MAX} 文字までです`);
    const startedAt = (await meeting.get()).running?.started_at ?? null;
    const ended = await meeting.finish(result);
    await this.closeMeeting(ended, `${meetingLabel(ended)}を終えた（足した ${result.added}・戻した ${result.restored}・消した ${result.removed}）`, ["den"]);
    const name = typeof report === "string" ? await this.writeMeetingReport(ended, startedAt, report) : null;
    return name ? { ...ended.state, report: name } : ended.state;
  }

  /** 会議の記録をレポートの置き場所に置き、ファイル名を返す。置き場所がないか置けなければ、記録に残して null。 */
  private async writeMeetingReport(ended: MeetingEnded, startedAt: number | null, text: string): Promise<string | null> {
    const label = meetingLabel(ended);
    try {
      if (!this.deps.reports) throw new Error("レポートの置き場所がありません");
      const name = await this.deps.reports.writeMeeting({ small: ended.small, startedAt, finishedAt: this.now(), text });
      this.deps.state.core.addSharedEvent(null, "den", `${label}の記録を置いた（${name}）`, ["den"]);
      return name;
    } catch (error) {
      this.deps.state.core.addSharedEvent(null, "den", `${label}の記録を置けなかった: ${messageOf(error)}`, ["den", "alert"]);
      return null;
    }
  }

  /**
   * 会議で、メモリのファイルを 1 つ消す（`remove_memory`）。サポート（dontAsk で Edit と den だけを使う）が、スキルの「元のファイルを消す」「共有の項目を消す」に使う。
   * `path` はメモリの置き場所からの相対で、`_shared/<名前>.md`（各 `MEMORY.md` のその行も消す。`delete_shared_memory` と同じ）か、
   * `<短縮名>/<名前>.md`（リポジトリのメモリの項目のファイル。`MEMORY.md` の行はサポートが Edit で消す）。`MEMORY.md` と、ほかの形は `invalid`、ないファイルは `not_found`。
   * `moved` は共有の項目をほかの場所に移したというフラグ（`_shared/` の項目のときだけ。ほかの path に付けると `invalid`）。付いていれば、
   * その場でメモリの容量を 1 下げる（#985。移した項目の枠には足せない）。`memory_capacity` は消した後の容量。コアルールの共有の項目は消さない（`conflict`。#1101）。
   * 下げ損ねても項目はもう消えているので、ログに残して消した結果を返す（`memory_capacity` は消す前の容量）。
   * サポートでない `id` は `invalid`。メモリの置き場所を持たない den では `unavailable`。
   */
  async removeMemory(id: string, path: unknown, moved: unknown = false): Promise<{ path: string; lines_removed: number; memory_capacity: number }> {
    const { shared, meeting, state } = await this.requireChair(id, "メモリのファイルを消す", "メモリのファイルを消せる");
    if (moved !== undefined && moved !== null && typeof moved !== "boolean") throw new DenError("invalid", "moved は true か false です");
    const match = typeof path === "string" ? /^([a-z0-9-]+|_shared)\/([A-Za-z0-9][A-Za-z0-9_-]*)\.md$/.exec(path) : null;
    if (!match || match[2] === "MEMORY") throw new DenError("invalid", "path は _shared/<名前>.md か <短縮名>/<名前>.md です（MEMORY.md は除く）");
    const [, dir, name] = match as unknown as [string, string, string];
    if (moved === true && dir !== "_shared") throw new DenError("invalid", "moved を付けられるのは共有の項目（_shared/<名前>.md）だけです");
    if (dir === "_shared") {
      const had = (await shared.list()).items.find((item) => item.name === name);
      if (had?.core) throw new DenError("conflict", `共有のメモリ ${name} はコアルールなので、消せません。利用者がコンソールでコアルールから外すまで残します`);
      const { lines_removed, dropped } = await shared.delete(name);
      await this.withdrawCoreApproval(dropped, "直しの案のコアルールの項目が消えた");
      let capacity = state.memory_capacity;
      if (moved === true && had) {
        try {
          capacity = (await meeting.addCapacity(-1)).memory_capacity;
        } catch (error) {
          console.error(`memory: 共有のメモリ ${name} を消しましたが、メモリの容量を下げられません:`, error);
        }
      }
      return { path: path as string, lines_removed, memory_capacity: capacity };
    }
    try {
      await rm(join(shared.root, dir, `${name}.md`));
    } catch {
      throw new DenError("not_found", `メモリのファイル ${path as string} はありません`);
    }
    return { path: path as string, lines_removed: 0, memory_capacity: state.memory_capacity };
  }

  /**
   * 参加者を決めて、会議を頼む。ロックの中で、オフラインの参加者と議長をオンにし（枠は見ない）、連絡係の依頼を積む。
   * オンにできなかった参加者は外す（記録に残す）。議長をオンにできなくても、依頼は積んでおき、オンラインになったら届ける。
   */
  private async gatherMeeting(meeting: Meeting, since: number | null, key: string): Promise<void> {
    const { personas } = this.deps;
    await this.deps.state.core.locked(async () => {
      const entries = this.deps.state.core.records(await this.deps.state.core.availableRepos());
      const chair = entries.find(([record]) => record.id === SUPPORT_ID);
      if (!chair) throw new DenError("unavailable", "議長のサポートがいません");
      const known = { entries, byJob: await personas.agentsOf(entries.map(([record]) => record)) };
      // 初めての会議は、MEETING_FIRST_SPAN 前から動いていた人格を呼ぶ
      const from = since ?? this.now() - MEETING_FIRST_SPAN;
      const candidates: Array<[PersonaRecord, Repo, number | null]> = [];
      for (const [record, repo] of entries) {
        if (isSupport(repo) || !record.sessionId) continue;
        const last = await personas.lastActive(record, repo);
        if (last !== null && last >= from) candidates.push([record, repo, last]);
      }
      const members: Array<[PersonaRecord, Repo, number | null]> = [...candidates, [chair[0], chair[1], await personas.lastActive(chair[0], chair[1])]];
      const { joined, turnedOn } = await this.joinMeeting(members, known);
      await meeting.setParticipants(
        joined.map(([record]) => record.id),
        turnedOn,
      );
      const chairName = sessionName(chair[1], null);
      for (const [record] of joined) this.deps.state.noticeQueue.ask("meeting", record.id, key, meetingAskText(chairName));
      const names = joined.map(([record, repo]) => `${sessionName(repo, record.role)}（${record.id}）`);
      this.deps.state.noticeQueue.ask("meeting", SUPPORT_ID, key, meetingChairText(names, since, await this.memoryUsage(meeting)));
      this.deps.state.core.addSharedEvent(null, "den", joined.length > 0 ? `会議を開いた（参加者 ${joined.length}）` : "会議を開いた（参加者なし）", ["den"]);
    });
    this.deps.state.core.changes.notify();
  }

  /**
   * 小さな会議（#1107）の参加者 `ids` に、議題で困る場面を頼む。ロックの中で、オフラインの参加者をオンにし（枠は見ない）、連絡係の依頼を積む。
   * 議長のサポートは相談の途中で開くので、オンにせず、依頼も積まない。オンにできなかった参加者は外し（記録に残す）、呼んだのに 1 人も残らなければ投げる
   * （参加者を呼ばない会議は、そのまま開く）。依頼を送った参加者の id を返す。`item` は議題の項目（決めていなければ null）。
   */
  private async gatherSmallMeeting(meeting: Meeting, ids: readonly string[], item: { name: string; title: string } | null, topic: string, key: string): Promise<string[]> {
    const { personas } = this.deps;
    const joinedIds = await this.deps.state.core.locked(async () => {
      const entries = this.deps.state.core.records(await this.deps.state.core.availableRepos());
      const chair = entries.find(([record]) => record.id === SUPPORT_ID);
      if (!chair) throw new DenError("unavailable", "議長のサポートがいません");
      const known = { entries, byJob: await personas.agentsOf(entries.map(([record]) => record)) };
      const members: Array<[PersonaRecord, Repo, number | null]> = [];
      for (const [record, repo] of entries) if (ids.includes(record.id)) members.push([record, repo, await personas.lastActive(record, repo)]);
      const { joined, turnedOn } = await this.joinMeeting(members, known);
      if (ids.length > 0 && joined.length === 0) throw new DenError("unavailable", "参加者をオンにできませんでした");
      await meeting.setParticipants(
        joined.map(([record]) => record.id),
        turnedOn,
      );
      const text = meetingSmallAskText(sessionName(chair[1], null), item, topic);
      for (const [record] of joined) this.deps.state.noticeQueue.ask("meeting", record.id, key, text);
      const parts = [joined.length > 0 ? `参加者 ${joined.length}` : "参加者なし", ...(item ? [`議題 ${item.name}`] : [])];
      this.deps.state.core.addSharedEvent(null, "den", `小さな会議を開いた（${parts.join("・")}）`, ["den"]);
      return joined.map(([record]) => record.id);
    });
    this.deps.state.core.changes.notify();
    return joinedIds;
  }

  /**
   * 会議の参加者 `members`（人格・リポジトリ・オンにする前の最終活動）のうち、オフラインの人格を枠を超えてオンにする。
   * オンにした人格には会議でオンにしたフラグを付け（会議の間の動きで自動復帰の順位を上げない）、記録に残す。
   * オンにできなかった参加者は外す（議長のサポートは、依頼がオンラインになってから届くので外さない）。サポートを除いた参加者と、オンにした人格の id を返す。
   */
  private async joinMeeting(
    members: ReadonlyArray<[PersonaRecord, Repo, number | null]>,
    known: KnownAgents,
  ): Promise<{ joined: Array<[PersonaRecord, Repo]>; turnedOn: string[] }> {
    const joined: Array<[PersonaRecord, Repo]> = [];
    const turnedOn: string[] = [];
    for (const [record, repo, last] of members) {
      try {
        if (await this.turnOn(record, repo, known)) {
          // 会議でオンにしていた間の動きで、自動復帰の順位を上げない
          if (record.sessionId) {
            record.meetingQuiet = { sessionId: record.sessionId, last };
            await this.deps.state.core.persist(record).catch((error: unknown) => console.error(`meeting: ${record.id}: 会議でオンにしたフラグを保存できません:`, error));
          }
          turnedOn.push(record.id);
          this.deps.state.core.addEvent(record, "den", "会議のためにオンにした");
        }
      } catch (error) {
        this.deps.state.core.addEvent(record, "den", `会議のためにオンにできなかった: ${messageOf(error)}`, ["den", "alert"]);
        if (record.id !== SUPPORT_ID) continue;
      }
      if (record.id !== SUPPORT_ID) joined.push([record, repo]);
    }
    return { joined, turnedOn };
  }

  /** オフラインの人格を、枠を見ずにオンにする。もうプロセスがあれば何もせずに false。ロックの中から呼ぶ。 */
  private async turnOn(record: PersonaRecord, repo: Repo, known: KnownAgents): Promise<boolean> {
    if (this.deps.personas.processOf(record, known.byJob) !== null) return false;
    await this.deps.power.turnOnRecord(record, repo, known, true);
    return true;
  }

  /** 人格を止め、まだ届けていないひと眠りの依頼を捨てる。ロックの中から呼ぶ。 */
  private async stop(record: PersonaRecord): Promise<void> {
    await this.deps.power.stopRecord(record);
    this.deps.state.noticeQueue.drop("nap", record.id);
  }

  /**
   * 会議を閉じた後の片付け。まだ届けていない会議の依頼を捨て、全体の記録に `text` を残し、ホームのリビジョンを上げ、共有のメモリの行をそろえる。
   * 会議のためにオンにした人格は、`MEETING_STOP_DELAY` おいてから（サポート自身が `finish_meeting` を呼ぶので、応答が届くように）オフに戻す。
   */
  private async closeMeeting(ended: MeetingEnded, text: string, tags: string[]): Promise<void> {
    this.deps.state.ongoing.key = null;
    this.deps.state.noticeQueue.drop("meeting");
    this.deps.state.core.addSharedEvent(null, "den", text, tags);
    this.deps.state.core.bumpPersonas();
    void this.syncShared();
    if (ended.turnedOn.length === 0) return;
    this.meetingStop = this.deps
      .delay(MEETING_STOP_DELAY)
      .then(() => this.stopMeetingPersonas(ended.turnedOn))
      .catch((error) => console.error("meeting: 会議のためにオンにした人格をオフに戻せません:", error));
  }

  /**
   * 会議のためにオンにした人格を止める（手でオフにしたフラグは付けない）。止められなかった人格は記録に残す。
   * 対応中の issue がある人格（対応中を読めない人格も）は止めず、会議でオンにしたフラグを外す（作業の動きは自動復帰の順位に数える）。
   */
  private stopMeetingPersonas(ids: readonly string[]): Promise<void> {
    return this.deps.state.core.locked(async () => {
      const entries = this.deps.state.core.records(await this.deps.state.core.availableRepos());
      const working: WorkingCache = new Map();
      for (const id of ids) {
        const entry = entries.find(([record]) => record.id === id);
        const record = entry?.[0] ?? this.deps.state.core.store.get(id);
        if (!record) continue;
        // 会議中に手でオンにした（作業を頼んだも）か、セッションが替わった（ひと眠りした）人格は止めない
        if (!record.meetingQuiet || record.meetingQuiet.sessionId !== record.sessionId) continue;
        const busy = entry ? workingOf(this.deps.state.working, entry[1], working) : new Set<string>();
        if (busy === null || busy.has(record.id)) {
          delete record.meetingQuiet;
          await this.deps.state.core.persist(record).catch((error: unknown) => console.error(`meeting: ${record.id}: 会議でオンにしたフラグを外せません:`, error));
          this.deps.state.core.addEvent(record, "den", "対応中の issue があるので、会議の後もオンのままにした");
          continue;
        }
        try {
          await this.stop(record);
          this.deps.state.core.addEvent(record, "den", "会議が終わったのでオフに戻した");
          this.deps.state.mergeRights.resetAll(record, "オフにしたため");
        } catch (error) {
          this.deps.state.core.addEvent(record, "den", `会議の後にオフに戻せなかった: ${messageOf(error)}`, ["den", "alert"]);
        }
      }
    });
  }

  /**
   * 見回りの頭で、会議の様子を見る。会議中なら `running`（`MEETING_TIMEOUT` を過ぎていれば閉じる）、期日が来ていれば `due`（連絡係とサポートを持つ den だけ）、ほかは null。
   * 読めなければ null（自動のひと眠りは止めない）。
   */
  async meetingTick(): Promise<"running" | "due" | null> {
    const { meeting } = this.deps;
    if (!meeting) return null;
    try {
      const state = await meeting.get();
      if (state.running !== null) {
        if (this.now() - state.running.started_at < MEETING_TIMEOUT) {
          this.deps.state.ongoing.key = String(state.running.started_at);
          return "running";
        }
        const ended = await meeting.finish(null);
        await this.closeMeeting(ended, `${meetingLabel(ended)}が ${MEETING_TIMEOUT / 3_600_000} 時間で終わらなかったので閉じた`, ["den", "alert"]);
        return null;
      }
      // 会議中でないと読めても、鍵は外さない（読んだ後に open_meeting が開いたかもしれない。鍵を外すのは閉じたときだけ）
      if (!this.deps.liaison || !this.deps.state.core.supportRepo()) return null;
      return state.next_at !== null && state.next_at <= this.now() ? "due" : null;
    } catch (error) {
      console.error("meeting:", error);
      return null;
    }
  }

  /**
   * den を起動したときに会議中なら、会議を閉じる（前の結果のまま）。den の中で持っていた依頼は消えているので続けない。
   * サポートの記録に残し、会議のためにオンにした人格をオフに戻す。閉じたら true。会議を持たない den と、読めないときは何もしない（ログに出す）。
   */
  async closeStaleMeeting(): Promise<boolean> {
    const { meeting } = this.deps;
    if (!meeting) return false;
    try {
      if ((await meeting.get()).running === null) return false;
      this.deps.state.core.records(await this.deps.state.core.availableRepos());
      const ended = await meeting.finish(null);
      await this.closeMeeting(ended, `den を再起動したので、${meetingLabel(ended)}を閉じた`, ["den", "alert"]);
      return true;
    } catch (error) {
      console.error("meeting: 起動したときに会議を閉じられません:", error);
      return false;
    }
  }

  /**
   * 共有のメモリの 1 項目に、コアルールの印を付ける・外す（`set_shared_memory_core`。#1101）。コンソールからだけ呼ぶ。
   * 外すと、承認を待つ直しの案を消し、その承認も取り下げる。
   */
  async setSharedMemoryCore(name: unknown, core: unknown): Promise<{ name: string; core: boolean }> {
    const { dropped, ...result } = await this.requireShared().setCore(name, core);
    await this.withdrawCoreApproval(dropped, "利用者が項目をコアルールから外した");
    return result;
  }

  /**
   * 速報（#1051）を見る。見回りでトランスクリプトを読んだ後に呼び、終わりは待たない。ひと眠りや会議とは関わらせない。
   * 頼んでいる途中なら、書き終えたか・時間切れか・セッションが止まったかを確かめ、済んでいれば片付ける。その間は次を頼まない。
   * 頼んでいなければ、`REPORT_MEASURE_MS` おきに、前の速報の後に入った記録（`seq` の順）と返事を、上限か日の替わり目まで数え、どちらかに達していれば区切って頼む（`buildFlash`）。
   * 頼めなかった・書き終わらなかったときは、範囲を進めずに次の計測を待つ（その範囲は次の速報に含める）。頼み直しの回数は持たない。
   * 失敗が続いている間は、計測の間を `REPORT_RETRY_MS` に延ばし、`alert` の記録は最初の 1 回だけ残す（`reportFailed`）。
   * 日次のまとめ（#1052）も同じセッションに 1 本ずつ頼む。日を閉じる速報が済んだ後の計測で、頼む速報がなければ頼む（`Reporter.nextDaily`）。
   * 日次のまとめの失敗は速報と別に持ち、次の日を閉じる速報が済んでも書けなければあきらめる（`giveUpDaily`）。
   */
  async reportTick(): Promise<void> {
    const reporter = this.deps.report;
    if (!reporter) return;
    const running = reporter.running;
    if (running) {
      const label = jobLabel(running.job);
      if (this.now() < this.reportCheckAfter) return;
      // 書いて範囲を進めた後に止めそこねたものは、止め直すだけ
      let result: Awaited<ReturnType<Reporter["check"]>> = "done";
      if (!running.written) {
        try {
          result = await reporter.check();
        } catch (error) {
          // 一時的な失敗かもしれないので、ログに出して間をおいて確かめ直すだけにする（時間切れで止める）
          console.error(`report: ${label}を確かめられません:`, error);
          this.reportCheckAfter = this.now() + REPORT_MEASURE_MS;
          return;
        }
      }
      if (result === "running") {
        // 書いている間は、見回りごとに一覧を読まない
        this.reportCheckAfter = this.now() + REPORT_CHECK_MS;
        return;
      }
      let finished: Awaited<ReturnType<Reporter["finish"]>>;
      try {
        finished = await reporter.finish(result === "done", ({ name, point }) => this.addReportNotice("📝 レポート", name, point));
      } catch (error) {
        this.reportFailed(running.job, `${label}を片付けられなかった: ${messageOf(error)}`, "。次の見回りで片付け直す");
        this.reportCheckAfter = this.now() + REPORT_MEASURE_MS;
        return;
      }
      if (finished?.written) {
        if (isDaily(running.job)) {
          this.dailyFailed = null;
          this.dailyRetryAt = Number.NEGATIVE_INFINITY;
        } else this.reportFailing = false;
        this.deps.state.core.addSharedEvent(null, "den", `${label}ができた`, ["den", REPORT_TAG]);
        return;
      }
      this.reportFailed(
        running.job,
        result === "timeout"
          ? `${label}が ${REPORT_TIMEOUT / 60_000} 分で書き終わらなかったので止めた`
          : result === "exited"
            ? `${label}のセッションが、書き終えないまま止まった`
            : `${label}の下書きがなかった`,
      );
      this.reportMeasuredAt = this.now();
      return;
    }
    const now = this.now();
    // 失敗が続いている間は、間を延ばす
    if (now - this.reportMeasuredAt < (this.reportFailing ? REPORT_RETRY_MS : REPORT_MEASURE_MS)) return;
    this.reportMeasuredAt = now;
    // 初めての den は、今から後に入った記録と書かれた返事から数える（今日終わった前のセッションのトランスクリプトも末尾から）
    if (reporter.cursor === null) {
      const { transcripts } = await this.reportTranscripts(dayStart(now));
      const replies = Object.fromEntries(await Promise.all(transcripts.map(async ({ path }) => [path, await lastLineEnd(path)] as const)));
      await reporter.initCursor({ seq: this.events.latest(), day: dayStart(now), replies });
    }
    const cursor = reporter.cursor;
    if (!cursor) return;
    // 日次のまとめ（#1052）は、速報の受け持つ日から数える（それより前の日は頼まない）
    await reporter.initDaily(cursor.day);
    let next: { job: AnyJob; material: string } | null = null;
    let dailyTried = false;
    try {
      // 速報を先に見る（日次のまとめが失敗し続けても、速報は止めない）。頼む速報がなければ、速報の済んだ日の日次のまとめを頼む
      next = await this.flashOf(cursor, now);
      if (!next) {
        dailyTried = true;
        await this.giveUpDaily(reporter, cursor.day);
        // 日次のまとめの失敗が続いている間は、間を延ばす（速報の計測の間は変えない）
        if (now >= this.dailyRetryAt) next = await reporter.nextDaily();
      }
      if (!next) return;
      await reporter.start(next.job, next.material);
    } catch (error) {
      // 日次のまとめは、速報のない日を飛ばした後の、失敗した日で記録する
      const job: AnyJob | null = next?.job ?? (dailyTried && reporter.daily !== null ? { kind: "daily", day: reporter.daily } : null);
      this.reportFailed(job, `${job ? jobLabel(job) : "速報"}を頼めなかった: ${messageOf(error)}`);
      return;
    }
    this.deps.state.core.addSharedEvent(null, "den", `${jobLabel(next.job)}を頼んだ`, ["den", REPORT_TAG]);
  }

  /**
   * 日次のまとめが失敗し続けている日（`dailyFailed`）について、最初に失敗した後に次の日を閉じる速報が済んでいたら（速報の受け持つ日が進んでいたら）、
   * その日の日次のまとめはあきらめ、`alert` を 1 件残して次の日へ進める。日がたまっていても、1 回の失敗ではあきらめない。
   * 頼み直しの回数は持たない。速報は `reports/` に残るので、日次のまとめを飛ばしても材料は失われない。
   */
  private async giveUpDaily(reporter: Reporter, cursorDay: number): Promise<void> {
    const failed = this.dailyFailed;
    if (failed === null || reporter.daily !== failed.day || cursorDay <= failed.cursorDay) return;
    const { day } = failed;
    await reporter.skipDaily(day);
    this.dailyFailed = null;
    this.dailyRetryAt = Number.NEGATIVE_INFINITY;
    this.deps.state.core.addSharedEvent(null, "den", `${jobLabel({ kind: "daily", day })}を、次の日の速報が済むまでに書けなかったのであきらめた。その日の速報は reports/ に残る`, ["den", REPORT_TAG, "alert"]);
  }

  /**
   * 急ぎの速報（#1071）の要点を、利用者への連絡（`notice`）としてサポートの名前で登録する。速報の書き手は人格ではなく、den 全体の受け持ちはサポートなので。
   * 速報 1 本の段は `<書き手>の急ぎの速報（reports/<ファイル名>）: <要点>`（要点は伏せる）。
   * 書き手（📝 レポート、カスタムのレポーターは名前ごと）につき、答えを待つ連絡は 1 件にする。急ぎが続いて利用者が片付ける前に次の急ぎが来たら、新しく登録せず、
   * その連絡の文の後ろに空行をはさんで今回の段を足す（前の要点を消さない。聞き直しと同じく、新しい位置に移る）。
   * 文全体は質問の文の上限に収める。超えるなら古い段から落とし、今回の段だけでも超えるなら後ろから切る（レポーターの名前が長ければ要点は省かれる）。
   * サポートを持たない den では、連絡を出せないのでログにだけ出す。
   */
  addReportNotice(writer: string, file: string, point: string): void {
    const head = `${writer}の急ぎの速報（reports/`;
    const support = this.deps.state.core.supportRepo();
    if (!support) {
      console.error(`report: サポートのいない den なので、${head}${file}）を連絡に出せません: ${point}`);
      return;
    }
    try {
      const waiting = this.deps.state.questions.list([SUPPORT_ID], true).find((question) => question.kind === "notice" && question.text.startsWith(head));
      // 前の段は、空行の後ろが同じ書き手の頭で始まるところで分ける
      const sections = waiting ? waiting.text.split(`\n\n${head}`).map((section, index) => (index === 0 ? section : `${head}${section}`)) : [];
      const added = `${head}${file}）: ${redact(point)}`;
      sections.push(added);
      while (sections.length > 1 && sections.join("\n\n").length > QUESTION_TEXT_MAX) sections.shift();
      const full = sections.join("\n\n");
      let end = QUESTION_TEXT_MAX - 1;
      if (/[\uD800-\uDBFF]/.test(full.charAt(end - 1))) end--;
      const text = full.length > QUESTION_TEXT_MAX ? `${full.slice(0, end)}…` : full;
      const row = waiting
        ? this.deps.state.questions.update(parseQuestionRef(waiting.id), SUPPORT_ID, text, [], null, this.now(), "notice")
        : this.deps.state.questions.ask(SUPPORT_ID, text, [], null, this.now(), "notice");
      // 追記でも知らせる。文は今回の段だけ
      this.deps.questionDesk.pushQuestion(support, null, row, added);
      this.deps.questionDesk.questionResult(support, row);
    } catch (error) {
      console.error(`report: ${head}${file}）を連絡に出せません:`, error);
    }
  }

  /**
   * 速報か日次のまとめの失敗を記録に残す。失敗が続く間は、最初の 1 回だけ `alert` の記録にし、ほかはログにだけ出す。`tail` は文の終わり（範囲をどうするか）。
   * 日次のまとめの失敗は速報と別に持ち（`dailyFailed`）、速報の計測の間と `alert` の抑えに混ぜない。日次のまとめは `REPORT_RETRY_MS` おいてから頼み直す。
   */
  private reportFailed(job: AnyJob | null, text: string, tail = retryTail(job)): void {
    const line = `${text}${tail}`;
    const daily = job !== null && isDaily(job);
    if (daily ? this.dailyFailed !== null : this.reportFailing) console.error(`report: ${line}`);
    else this.deps.state.core.addSharedEvent(null, "den", line, ["den", REPORT_TAG, "alert"]);
    if (daily) {
      // 同じ日の失敗が続く間は、最初に失敗したときの速報の受け持つ日を持ち続ける
      if (this.dailyFailed?.day !== job.day) this.dailyFailed = { day: job.day, cursorDay: this.deps.report?.cursor?.day ?? job.day };
      this.dailyRetryAt = this.now() + REPORT_RETRY_MS;
    } else this.reportFailing = true;
  }

  /**
   * 速報の返事を読むトランスクリプト。人格の一覧の人格の今のセッションと、`since` から後に替えた前のセッションのもの。
   * ロックの外で呼ぶので、人格の一覧は読むだけにする。
   */
  private async reportTranscripts(since: number): Promise<{ personas: MaterialPersona[]; transcripts: Array<{ path: string; persona: string }> }> {
    const byName = new Map((await this.deps.state.core.availableRepos()).map((repo) => [repo.name, repo]));
    const personas: MaterialPersona[] = [];
    const transcripts: Array<{ path: string; persona: string }> = [];
    for (const record of this.deps.state.core.store.all()) {
      const repo = byName.get(record.repo);
      if (!repo) continue;
      personas.push({ id: record.id, name: sessionName(repo, record.role), repo: repo.fullName || null, path: repo.path });
      const path = (sessionId: string) => this.deps.personas.transcriptOf(record, repo, sessionId);
      if (record.sessionId) transcripts.push({ path: path(record.sessionId), persona: record.id });
      for (const sessionId of this.events.sessionsEndedSince(record.id, since)) {
        if (sessionId !== record.sessionId) transcripts.push({ path: path(sessionId), persona: record.id });
      }
    }
    return { personas, transcripts };
  }

  /**
   * 前の速報の後の材料を区切って、頼む速報と材料を作る（`buildFlash`）。まだ頼まなければ null。
   * 返事は、受け持つ日から後のトランスクリプト（`reportTranscripts`）を、前の速報に入れた続きの位置から読む。
   */
  private async flashOf(saved: ReportCursor, now: number): Promise<{ job: Parameters<Reporter["start"]>[0]; material: string } | null> {
    const { personas, transcripts } = await this.reportTranscripts(saved.day);
    // 位置を覚えたトランスクリプトのうち、残すのは今回読むものと、受け持つ日から後に書かれたファイルのものだけ（ファイルがなければ落とす）
    const reading = new Set(transcripts.map(({ path }) => path));
    const kept = await Promise.all(
      Object.entries(saved.replies).map(async ([path, offset]) => {
        if (reading.has(path)) return [[path, offset] as const];
        const mtime = await stat(path).then(
          (info) => info.mtimeMs,
          () => null,
        );
        return mtime !== null && mtime >= saved.day ? [[path, offset] as const] : [];
      }),
    );
    const cursor = { ...saved, replies: Object.fromEntries(kept.flat()) };
    const read: FlashTranscript[] = [];
    for (const { path, persona } of transcripts) {
      const replies = await this.replyReader.read(path, cursor.replies[path] ?? 0, cursor.day).catch((error: unknown) => {
        console.error(`report: ${persona}: トランスクリプトを読めません:`, error);
        return [];
      });
      read.push({ path, persona, replies });
    }
    this.replyReader.retain(new Set(transcripts.map(({ path }) => path)));
    return buildFlash({ cursor, now, personas, transcripts: read, page: (after, limit) => this.events.after(after, limit) });
  }

  /** メモリの容量と、今の共有の項目の数（議長への依頼に書く）。メモリの置き場所を持たないか読めなければ null。 */
  private async memoryUsage(meeting: Meeting): Promise<{ capacity: number; count: number } | null> {
    if (!this.shared) return null;
    try {
      const [{ memory_capacity }, { items }] = await Promise.all([meeting.get(), this.shared.list()]);
      return { capacity: memory_capacity, count: items.length };
    } catch (error) {
      console.error("meeting: メモリの容量を読めません:", error);
      return null;
    }
  }

  /**
   * 各リポジトリの `MEMORY.md` の共有のメモリの行をそろえる。失敗はログに出すだけなので、呼ぶ側は待たなくてよい。
   * そろえる前に、`repos.json` のリポジトリ（サポートは除く）のメモリの場所を用意する（場所がないか空なら、メインのプロファイルの前の場所を写す。`PowerDesk.memoryDir` と同じ）。
   * これでメモリの場所のまだないリポジトリにも `MEMORY.md` ができて、共有の行が並ぶ。`repos.json` を読めなければ、前に読めた一覧を使う（`ReposFile.read`）。
   * 用意できないリポジトリは飛ばす。ログには、同じエラーが続くあいだは 1 回だけ出す（見回りのたびに出さない）。
   */
  syncShared(): Promise<void> {
    const shared = this.shared;
    if (!shared) return Promise.resolve();
    const prepare = async () => {
      const repos = (await this.deps.state.core.repos()).filter((repo) => !isSupport(repo));
      const names = new Set(repos.map((repo) => repo.name));
      for (const name of this.memoryPrepareErrors.keys()) if (!names.has(name)) this.memoryPrepareErrors.delete(name);
      for (const repo of repos) {
        const dir = memoryDirOf(shared.root, repo.name);
        try {
          const { copied } = await prepareMemory(dir, profileMemoryDir(this.deps.personas.profileOfGroup(repo.group).dir, repo.path));
          this.memoryPrepareErrors.delete(repo.name);
          if (copied > 0) console.log(`memory: ${repo.name}: 前の場所から ${copied} 件を写しました`);
        } catch (error) {
          const reason = String(error);
          if (this.memoryPrepareErrors.get(repo.name) === reason) continue;
          this.memoryPrepareErrors.set(repo.name, reason);
          console.error(`memory: ${repo.name}: メモリの場所を用意できません:`, error);
        }
      }
    };
    return shared.sync(prepare).catch((error) => console.error("memory: 共有のメモリの行をそろえられません:", error));
  }
}

/** 会議（#646）の参加者に、持ち寄りを頼むお知らせの文（`prompts/meeting-ask.md`）。`chair` は議長（サポート）のセッションの名前。 */
export function meetingAskText(chair: string): string {
  return fillPrompt(meetingAskTemplate, { chair });
}

/**
 * 小さな会議（#1107）の参加者に、議題の項目で困る場面を頼むお知らせの文（`prompts/meeting-small-ask.md`）。`chair` は議長（サポート）のセッションの名前、
 * `item` は議題の共有のメモリの項目（決めていなければ null で、その段落を落とす）、`topic` は利用者とサポートの相談の中身。提出と片付けは頼まない。
 */
export function meetingSmallAskText(chair: string, item: { name: string; title: string } | null, topic: string): string {
  return fillPrompt(meetingSmallAskTemplate, { chair, name: item?.name ?? null, title: item?.title ?? null, topic });
}

/**
 * 会議の議長（サポート）に、会議を頼むお知らせの文（`prompts/meeting-chair.md`）。`participants` は参加者の名前（`<名前>（<id>）`）、
 * `since` は前に開いた日時（まだなければ null）。参加者がいなければ、持ち寄りを待たずに前の会議の項目の始末だけをさせる。
 * `memory` はメモリの容量と、今の共有の項目の数（#985。読めなければ null で、その段落を落とす）。
 */
export function meetingChairText(participants: readonly string[], since: number | null, memory: { capacity: number; count: number } | null = null): string {
  return fillPrompt(meetingChairTemplate, {
    skill: MEETING_SKILL,
    participants: participants.length > 0 ? participants.join("\n- ") : null,
    since: since === null ? "まだ開いていません" : localTime(since),
    alone: participants.length > 0 ? null : "",
    capacity: memory ? String(memory.capacity) : null,
    count: memory ? String(memory.count) : null,
  });
}

/** お知らせに書く日時（den の手元の時刻、YYYY-MM-DD HH:MM）。 */
export function localTime(at: number): string {
  const d = new Date(at);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** 閉じた会議を記録に書くときの呼び名。小さな会議（#1107）なら「小さな会議」、定期の会議なら「会議」。 */
function meetingLabel(ended: MeetingEnded): string {
  return ended.small ? "小さな会議" : "会議";
}

/** 数の引数（`finish_meeting`）。0 以上の整数でなければ `invalid`。 */
function countArg(value: unknown, name: string): number {
  if (!Number.isSafeInteger(value) || (value as number) < 0) throw new DenError("invalid", `${name} は 0 以上の整数です`);
  return value as number;
}

/** コアルールの直しの案（`propose_core_rule`）の、利用者への承認の文。案のタイトル・要点・本文をそのまま載せる。 */
export function coreProposalText(item: { name: string; title: string }, input: SharedInput): string {
  const title = String(input.title ?? "").trim();
  const description = String(input.description ?? "").trim();
  return [
    `コアルール「${item.title}」（${item.name}）を、次の案に替えます。承認すると den が入れ替えます。`,
    "",
    `タイトル: ${title}`,
    ...(description ? [`要点: ${description}`] : []),
    "",
    String(input.text ?? "").trim(),
  ].join("\n");
}
