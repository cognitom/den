// 見回りの処理。自動復帰、古い記録の片付け、トランスクリプトの追記分の読み取り、ひと眠りと会議の頃合い、`claude` のバージョンの変化の記録を順に行い、待たずに走らせる処理（速報、サインインの期限、設定のコミットなど）を始める。
// それぞれの中身は、切り出した処理（`TranscriptDesk`・`NapDesk`・`MeetingDesk`・`PowerDesk` など）に任せる。

import type { CanonDesk } from "./canon-desk.ts";
import type { Agent, Claude } from "../claude/claude.ts";
import { DenError, messageOf } from "../state/errors.ts";
import { type Events, EVENTS_RETAIN_MS } from "../state/events.ts";
import type { GithubDesk } from "./github-desk.ts";
import { localDay } from "../config/liaison.ts";
import { LOGIN_CHECK_MS } from "../state/login-expiry.ts";
import type { ManagerOptions } from "../manager-options.ts";
import type { MeetingDesk } from "./meeting-desk.ts";
import type { NapDesk } from "./nap-desk.ts";
import type { NoticeDesk } from "./notice-desk.ts";
import type { PersonaDesk } from "./persona-desk.ts";
import type { PowerDesk, PowerDeskDeps } from "./power-desk.ts";
import type { QueueDesk } from "./queue-desk.ts";
import type { WorkingCache } from "../state/queues.ts";
import { REPORT_TAG } from "../report/report.ts";
import { type Repo, sessionName } from "../config/repos.ts";
import type { SigninDesk } from "./signin-desk.ts";
import type { State } from "../state/state.ts";
import type { PersonaRecord } from "../state/store.ts";
import { refreshInto, type Refreshes, type TranscriptDesk } from "./transcript-desk.ts";
import { TOOLS_QUIET_MS } from "../transcript/transcript-read.ts";

/** 自動復帰に失敗した人格を、次に試すまでの間。失敗するたびに倍にし、`MAX_BACKOFF` で止める。 */
const MIN_BACKOFF = 60_000;
const MAX_BACKOFF = 3_600_000;

/** `backoff` は、`PowerDesk`・`EmergencyDesk` と同じものを使う。 */
export type TickDeskDeps = {
  state: State;
  claude: Claude;
  github: GithubDesk;
  queue: QueueDesk;
  meetings: MeetingDesk;
  canonDesk: CanonDesk;
  signinDesk: SigninDesk;
  noticeDesk: NoticeDesk;
  power: PowerDesk;
  naps: NapDesk;
  transcripts: TranscriptDesk;
  personas: PersonaDesk;
  backoff: PowerDeskDeps["backoff"];
  options: Pick<ManagerOptions, "liaison" | "messages" | "reporters" | "repos">;
};

export class TickDesk {
  private readonly events: Events;
  private readonly now: () => number;
  private readonly meetings: MeetingDesk;
  private readonly personas: PersonaDesk;
  /** ツールとスキルを覚え終えた（`tools_state` の `learned_at` がある）と分かったか。 */
  private toolsLearned = false;
  /** 前の見回りで見た `claude` のバージョン。まだ読めていなければ null（den を起動し直したら、最初に読めたバージョンから比べる）。 */
  private claudeVersion: string | null = null;
  /** バージョンを読んだときの PATH の `claude` の実体（`LocateClaude`）。実体が変わらなければバージョンを読み直さない。辿れなければ null（毎回読む）。 */
  private claudeBinary: string | null = null;
  /** バージョンを読めない状態か。読めなくなったときに 1 回だけ知らせる。 */
  private claudeVersionFailing = false;
  /** 見回りで期日が来て開いた会議（終わりは見回りで待たない）。 */
  private meetingRun: Promise<void> | null = null;
  /** 走っている、作った PR をキューに入れるかを決める処理（`QueueDesk.claimCreatedPulls`。終わりは見回りで待たない）。重ねて走らせない。 */
  private claimRun: Promise<void> | null = null;
  /** 走っている速報の見回り（`MeetingDesk.reportTick`。終わりは見回りで待たない）。重ねて走らせない。 */
  private reportRun: Promise<void> | null = null;
  /** 走っているカスタムのレポーターの見回り（`CustomReporters.tick`。終わりは見回りで待たない）。重ねて走らせない。 */
  private reportersRun: Promise<void> | null = null;
  /** 走っている Claude のサインインの期限の見回り（`SigninDesk.loginTick`。終わりは見回りで待たない）。重ねて走らせない。 */
  private loginRun: Promise<void> | null = null;
  /** 最後に Claude のサインインの期限を読みにいった時刻。 */
  private loginCheckedAt = Number.NEGATIVE_INFINITY;
  /** 最後の見回りで引いた、den の人格の id から名前。要約に使う。 */
  private tickNames: ReadonlyMap<string, string> = new Map();

  constructor(private readonly deps: TickDeskDeps) {
    this.events = deps.state.core.events;
    this.now = deps.state.core.now;
    this.meetings = deps.meetings;
    this.personas = deps.personas;
  }

  /**
   * 自動復帰の対象の人格のプロセスがなければオンにする。失敗したら間隔を倍にして再試行する。90 日より古い記録と要約を消す。
   * トランスクリプトを読んだ後、足したメッセージの記録に要約の行を作り、要約のないメッセージの要約をロックの外で作り始める（終わりは待たない）。
   * 人格が issue と PR を変えうるコマンド（`gh pr …`・`git push` など）を使っていたら、ロックの外でそのリポジトリを問い合わせ直し、終わるまで待つ。
   * 同じリポジトリは 1 回にまとめ、コマンドの結果より後に問い合わせ始めていたか、結果の時刻の `REFRESH_MARGIN` 前より後にフックが頼んでいたら問い合わせない（`GithubDesk.pollRefreshes`）。
   * 人格がほかのセッションから PR（URL か `#<番号>`）のあるメッセージを受けていたら、受けた時刻で同じく決めて問い合わせ直す。
   */
  async tick(): Promise<void> {
    const meeting = await this.meetings.meetingTick();
    const { refreshes, openMeeting } = await this.tickLocked(meeting);
    this.deps.state.noticeQueue.noteTick();
    // 期日の来た会議は、自動のひと眠りの条件が初めてそろった見回りで開く。終わりは待たない
    // 開けなければ（ほかで開いていた conflict のほか）、代わりに自動のひと眠りを頼む（開けないまま、ひと眠りが止まり続けないように）
    if (openMeeting) {
      this.meetingRun = this.meetings.openMeeting().then(
        () => undefined,
        async (error: unknown) => {
          console.error("meeting: 会議を開けません:", error);
          if (error instanceof DenError && error.code === "conflict") return;
          await this.deps.naps.askNapsNow().catch((napError: unknown) => console.error("nap:", napError));
        },
      );
    }
    this.deps.options.liaison?.ensure().catch((error) => console.error("liaison:", error));
    // 作ってから少したった PR をキューに入れるかを決める。PR を引くので、終わりは待たない
    this.claimRun ??= this.deps.queue
      .claimCreatedPulls()
      .catch((error: unknown) => console.error("work: 作った PR をキューに入れられません:", error))
      .finally(() => {
        this.claimRun = null;
      });
    // 速報は、トランスクリプトを読み終えた後に見る（遅れて入る記録を取り込んでから区切る）。材料づくりは長くかかりうるので、終わりは待たない
    this.reportRun ??= this.meetings
      .reportTick()
      .catch((error: unknown) => console.error("report:", error))
      .finally(() => {
        this.reportRun = null;
      });
    // カスタムのレポーター（#1062）。スクリプトと Haiku を待つので、終わりは待たない
    // 定義の追加・変更は、盤で目立たせ（important）、定義の中身を入力の欄に載せる。速報の材料にも入れる（📝 レポートが危ないスクリプトに気付けるように）
    // 回したこと・速報を残したこと・失敗は、速報そのものの記録と同じく材料に入れない（report）
    const { reporters } = this.deps.options;
    if (reporters) {
      this.reportersRun ??= reporters
        .tick(
          ({ text, level, input }) =>
            level === "change"
              ? this.deps.state.core.addSharedEvent(null, "den", text, ["den", "important"], this.now(), null, input === undefined ? {} : { input })
              : this.deps.state.core.addSharedEvent(null, "den", text, level === "alert" ? ["den", REPORT_TAG, "alert"] : ["den", REPORT_TAG]),
          ({ reporter, file, point }) => this.meetings.addReportNotice(`カスタムのレポーター「${reporter}」`, file, point),
        )
        .catch((error: unknown) => console.error("reporters:", error))
        .finally(() => {
          this.reportersRun = null;
        });
    }
    // Claude のサインインの期限（#1407）。`claude auth status` を待つので、終わりは待たない
    if (this.now() - this.loginCheckedAt >= LOGIN_CHECK_MS) {
      this.loginCheckedAt = this.now();
      this.loginRun ??= this.deps.signinDesk
        .loginTick()
        .catch((error: unknown) => console.error("login:", error))
        .finally(() => {
          this.loginRun = null;
        });
    }
    this.finishToolsLearning();
    // 設定のコミット（git と push）はロックの外で、待たずに走らせる。できなくても見回りは止めない
    this.deps.canonDesk.commitCanon().catch((error) => console.error("canon:", error));
    // 共有のメモリの項目を足した・消したら、各リポジトリの MEMORY.md の行をそろえる。待たない
    void this.meetings.syncShared();
    this.deps.options.messages?.digestPending(() => this.tickNames).catch((error) => console.error("messages:", error));
    await this.deps.github.pollRefreshes(refreshes);
  }

  /**
   * 問い合わせ直すリポジトリ（短縮名ごとに、きっかけの時刻 `at` の一番遅いもの）と、会議を開くか（`openMeeting`）を返す。
   * `meeting` は見回りの頭で見た会議の様子（`MeetingDesk.meetingTick`）。会議中なら自動のひと眠りを頼まず、期日が来ていれば、ひと眠りを頼む代わりに会議を開く。
   */
  private tickLocked(meeting: "running" | "due" | null): Promise<{ refreshes: Refreshes; openMeeting: boolean }> {
    const { backoff, canonDesk, naps, noticeDesk, options, power, state, transcripts } = this.deps;
    const refreshes: Refreshes = new Map();
    const refresh = refreshInto(refreshes);
    return this.deps.state.core.locked(async () => {
      const rev = this.deps.state.core.personasRev; // この見回りの間に一覧のリビジョンを増やしたら、ハッシュの違いでは重ねて増やさない
      try {
        this.events.prune(this.now() - EVENTS_RETAIN_MS);
      } catch (error) {
        console.error("events:", error); // 消せなくても見回りは止めない
      }
      // 前のセッションの記録は別に消す。片方を消せなくても、もう片方は消す
      try {
        this.events.pruneSessions(this.now() - EVENTS_RETAIN_MS);
      } catch (error) {
        console.error("sessions:", error);
      }
      // 答え済みと取り下げの質問も、記録と同じ期間で消す（コンソールはリビジョンを見て読み直すので、消したときはリビジョンを上げない）
      try {
        state.questions.prune(this.now() - EVENTS_RETAIN_MS);
      } catch (error) {
        console.error("questions:", error);
      }
      await power.expireSplits().catch((error: unknown) => console.error("split:", error));
      const entries = this.deps.state.core.records(await this.deps.state.core.availableRepos());
      this.tickNames = personaNames(entries);
      const byJob = await this.personas.agentsOf(entries.map(([record]) => record));
      await this.noteClaudeVersion(entries, byJob);
      for (const [record, repo] of entries) await transcripts.adoptSession(record, repo, byJob);
      const keep = await this.personas.caffeinatedIds(entries);
      for (const id of backoff.keys()) {
        if (!keep.has(id)) backoff.delete(id);
      }
      // オンラインの人格のトランスクリプトの追記分だけを読む
      const directory = this.personas.directory(entries, byJob);
      const repos = await options.repos();
      // claude の立て直しを待つ人格。待つかどうかは見回りごとに 1 回だけ決める（待ちを過ぎたら、マージ権を戻し、自動でオンにする）
      const awaiting = new Set<string>();
      for (const [record] of entries) {
        if (keep.has(record.id) && this.personas.processOf(record, byJob) === null && this.personas.awaitingRespawn(record)) awaiting.add(record.id);
      }
      for (const [record] of entries) {
        // 自分で止まった・落ちた人格の「すべて」のマージ権を戻す。立て直しを待つ間は残す。オンにしている途中はロックで待つので、ここには来ない
        if (this.personas.processOf(record, byJob) !== null || awaiting.has(record.id)) continue;
        if (state.mergeRights.resetAll(record, "オフラインになったため")) this.deps.state.core.bumpPersonas();
      }
      this.personas.noteOffline(entries, byJob, awaiting);
      await transcripts.readOnline(entries, byJob, directory, repos, refresh);
      // 頼めなくても、自動復帰などの後の処理は続ける
      // 対応中の控えは、ひと眠りの依頼と設定のコミットの頃合いで使い回す
      const working: WorkingCache = new Map();
      const openMeeting = await naps.askNaps(entries, byJob, working, meeting).catch((error: unknown) => {
        console.error("nap:", error);
        return false;
      });
      // 会議中と、会議を開く見回りでは、手が止まったお知らせを送らない
      if (meeting === null && !openMeeting) await noticeDesk.askStalls(entries, byJob, working).catch((error: unknown) => console.error("stall:", error));
      // その日のコミットが済み、push も残っていなければ判定しない
      const today = localDay(this.now());
      if (canonDesk.needsNaps(today)) {
        const settled = await naps.napsSettled(entries, byJob, working).catch((error: unknown) => {
          console.error("canon:", error);
          return false;
        });
        canonDesk.napsDone = { day: today, settled };
      }
      for (const [record, repo] of entries) {
        if (!keep.has(record.id) || this.personas.processOf(record, byJob) !== null) continue;
        if (awaiting.has(record.id)) continue;
        const waiting = backoff.get(record.id);
        if (waiting && waiting.next > this.now()) continue;
        try {
          await power.turnOnRecord(record, repo, undefined, false, true); // 記録が変われば中で保存する
          this.deps.state.core.addEvent(record, "den", "コーヒーを飲みました");
          backoff.delete(record.id);
        } catch (error) {
          const delay = waiting ? Math.min(waiting.delay * 2, MAX_BACKOFF) : MIN_BACKOFF;
          backoff.set(record.id, { next: this.now() + delay, delay });
          this.deps.state.core.addEvent(record, "den", `自動でオンにできなかった: ${messageOf(error)}`, ["den", "alert"]);
        } finally {
          // オンにしに行ったら、できなくても（途中で何かを変えたかもしれない）一覧のリビジョンを増やす
          this.deps.state.core.bumpPersonas();
        }
      }
      this.personas.noteOnline(entries, byJob);
      // マージ権を戻す・トランスクリプトを読む・自動でオンにするの後に作る（この見回りの変化を、次の見回りで重ねて数えない）
      await this.personas.checkTickKey(entries, byJob, keep, directory, rev);
      // 見張れていないディレクトリ（まだなかった、消えた）も見張り直す
      await transcripts.syncWatch(true);
      return { refreshes, openMeeting };
    }, false); // 一覧のリビジョンは、状態が変わったときとオンにしに行ったときだけ増やす
  }

  /**
   * `claude` のバージョンが前の見回りから変わっていて、動いていた人格（今オンラインか、前の見回りでオンラインで立て直しを待っている人格）がいれば、
   * 全体の記録に 1 件、古いバージョンと新しいバージョンを `claude` のタグで残す。バージョンを読めなければ何もしない（見回りは止めない。知らせるのは読めなくなったときの 1 回だけ）。
   * PATH の `claude` の実体（リンクを辿った先のパスと mtime）が前に読んだときと同じなら、バージョンを読み直さない。ロックの中から、自動でオンにする前に呼ぶ。
   */
  private async noteClaudeVersion(entries: Array<[PersonaRecord, Repo]>, byJob: Map<string, Agent>): Promise<void> {
    const { claude } = this.deps;
    const binary = await claude.locate().catch(() => null);
    if (binary !== null && binary === this.claudeBinary && this.claudeVersion !== null) return;
    const version = await claude.version().catch((error: unknown) => {
      if (!this.claudeVersionFailing) console.error("claude: バージョンを読めません（読めるまで比べません）:", error);
      this.claudeVersionFailing = true;
      return null;
    });
    if (version === null) return;
    this.claudeVersionFailing = false;
    this.claudeBinary = binary;
    const before = this.claudeVersion;
    this.claudeVersion = version;
    if (before === null || before === version) return;
    const running = entries.some(([record]) => this.personas.processOf(record, byJob) !== null || this.personas.seenOnline.has(record.id) || this.personas.respawning.has(record.id));
    if (running) this.deps.state.core.addSharedEvent(null, "den", `claude のバージョンが変わった（${before} → ${version}）`, ["claude"]);
  }

  /**
   * ツールとスキルの一覧を作ってから `TOOLS_QUIET_MS` たっていたら、覚え終えた時刻を書き、全体の記録に「ツールとスキルを収集し終えた（<n> 件）」を 1 度だけ残す。
   * 同じトランザクションで書く。書けなくてもログに出すだけ（次の見回りでやり直す）。覚え終えたと分かったら、それからは den.db を見ない。
   */
  private finishToolsLearning(): void {
    if (this.toolsLearned) return;
    try {
      const state = this.events.toolsState();
      const now = this.now();
      if (state === null || now < state.created_at + TOOLS_QUIET_MS) return;
      if (state.learned_at === null) {
        const count = this.events.database.transaction(() => {
          const count = this.events.finishToolsLearning(now);
          if (count !== null) this.events.addShared(null, { at: now, kind: "tool", text: `ツールとスキルを収集し終えた（${count} 件）`, tags: ["tool"], url: null });
          return count;
        })();
        if (count !== null) this.deps.state.core.changes.notify();
      }
      this.toolsLearned = true;
    } catch (error) {
      console.error("tools: ツールとスキルを収集し終えたことを書けませんでした:", error);
    }
  }
}

/** 人格の id からセッションの名前。 */
function personaNames(entries: Array<[PersonaRecord, Repo]>): Map<string, string> {
  return new Map(entries.map(([record, repo]) => [record.id, sessionName(repo, record.role)] as const));
}
