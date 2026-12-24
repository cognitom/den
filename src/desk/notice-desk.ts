// 連絡係で送るお知らせの配信。連絡係の `GET /notices` の待ちと配信、届ける直前の見直し、届けた後の記録、連絡係を起動し直す間の止め、手が止まったかの判定。
// お知らせの送信待ちは `NoticeQueue` が持つ。PR のお知らせの見直しは `GithubDesk`、会議中かは `OngoingMeeting`、日記を待つ担当の増やしは `PowerDesk`、ひと眠りの判定は `NapDesk`、人格の状態とアドレスは `PersonaDesk` に任せる。
// ほかの部品を呼ぶ側なので、受け取るのは見回り（`TickDesk`）と `Manager` だけにする。お知らせを積むだけの部品は `NoticeQueue` を使う。

import stallText from "../../prompts/stall.md" with { type: "text" };
import type { Agent } from "../claude/claude.ts";
import { DenError } from "../state/errors.ts";
import { NAP_EVENT, STALL_EVENT } from "./event-desk.ts";
import type { Events } from "../state/events.ts";
import type { FindingNotice } from "../state/finding-notices.ts";
import { workItem } from "../transcript/github.ts";
import type { GithubDesk } from "./github-desk.ts";
import { type Liaison, localDay } from "../config/liaison.ts";
import { type BackgroundCache, findLastUserInput, readBackgroundWaiting, readTurnEnded } from "../transcript/logs.ts";
import { QUIET } from "../state/merge-rights.ts";
import type { NapDesk } from "./nap-desk.ts";
import { attempt, NAP_TEXT, type NoticeRequest } from "../state/notice-queue.ts";
import type { PersonaDesk } from "./persona-desk.ts";
import type { PowerDesk } from "./power-desk.ts";
import { groupLabel } from "../config/profile.ts";
import { promptText } from "../config/prompts.ts";
import { parseQuestionRef } from "../state/questions.ts";
import { type WorkingCache, workingOf } from "../state/queues.ts";
import { type Repo, sessionName } from "../config/repos.ts";
import type { State } from "../state/state.ts";
import type { PersonaRecord, Store } from "../state/store.ts";

/** 連絡係の `GET /notices` が待つ長さの上限。 */
export const NOTICES_WAIT_MS = 50_000;
/** オフラインの人格あてのお知らせだけが残っているとき、オンラインになったかを確かめ直す間。 */
const NOTICE_RECHECK_MS = 60_000;
/** `claude agents` が失敗したプロファイルの人格あてのお知らせが残っているとき、読み直す間。 */
const NOTICE_RETRY_MS = 5_000;
/** 手が止まったお知らせ（`askStalls`）の、動きのない長さ。最終活動からこれだけたっていれば知らせる。 */
const STALL_IDLE_MS = 15 * 60_000;

/** 手を止めたままの人格に送るお知らせの文（`prompts/stall.md`）。届いたかを、トランスクリプトの入力の文で見分けるのにも使う。 */
export const STALL_TEXT = promptText(stallText);

/** 連絡係へのお知らせ。`to` は宛先のセッションの名前、`address` はそのアドレス（分からなければ null）。 */
export type Notice = { persona: string; to: string; address: string | null; text: string };

export type NoticeDeskDeps = {
  state: State;
  /** 連絡係。持たない den では null。 */
  liaison: Pick<Liaison, "accepts"> | null;
  github: Pick<GithubDesk, "pullDoneBy">;
  power: Pick<PowerDesk, "splitWaiting">;
  personas: Pick<PersonaDesk, "agentsOf" | "liveState" | "napping" | "noticeAddress" | "processOf" | "transcriptOf">;
  naps: Pick<NapDesk, "napDue" | "napLast">;
};

export class NoticeDesk {
  private readonly store: Store;
  private readonly events: Events;
  private readonly now: () => number;
  /** 連絡係が最後に `GET /notices` を呼んだ時刻。まだなら null。連絡係が待ち続けているかの目安。 */
  noticePolled: number | null = null;
  /** 待っている途中の `GET /notices` の数。 */
  private noticeWaits = 0;
  /** 連絡係を起動し直す間（`holdNotices`）、お知らせを渡さない。 */
  private noticeHeld = false;
  /** お知らせを渡した回数。起動し直すと決めた後に渡していないかを見る。 */
  private noticeHanded = 0;
  /** 人格ごとの、最後にお知らせを連絡係に渡した時刻。渡したお知らせがトランスクリプトに載るまでの間に、手が止まったお知らせを続けて送らないために使う。 */
  private readonly noticeHandedAt = new Map<string, number>();
  /** 最後に `pendingNotices` を読み終えた時刻（`Date.now()`）。 */
  private noticeCheckedAt = 0;
  /** 手が止まったお知らせで、バックグラウンドの作業を待っているかを見たトランスクリプトの控え（変わっていなければ読み直さない）。 */
  private readonly backgroundCache: BackgroundCache = new Map();

  constructor(private readonly deps: NoticeDeskDeps) {
    this.store = deps.state.core.store;
    this.events = deps.state.core.events;
    this.now = deps.state.core.now;
  }

  /** 手が止まったお知らせを積む。変化は、呼び出し側が知らせる。 */
  private askStall(record: PersonaRecord): void {
    this.deps.state.noticeQueue.add({ kind: "stall", persona: record.id, key: record.sessionId, text: STALL_TEXT });
  }

  /** 人格への手が止まったお知らせが、まだ届けていないか、届けている途中か。 */
  private hasStall(id: string): boolean {
    return this.deps.state.noticeQueue.pending((row) => row.kind === "stall" && row.persona === id);
  }

  /** 人格への、手が止まったお知らせのほかのお知らせが、まだ届けていないか、届けている途中か。 */
  private hasOther(id: string): boolean {
    return this.deps.state.noticeQueue.pending((row) => row.kind !== "stall" && row.persona === id);
  }

  /** 人格に最後にお知らせを渡した時刻。まだなら `-Infinity`。 */
  private handedAt(id: string): number {
    return this.noticeHandedAt.get(id) ?? -Infinity;
  }

  /**
   * 手を止めたままの人格に、連絡係で手が止まったお知らせ（`STALL_TEXT`）を送る（#1249）。条件は `stallDue`。ロックの中から呼ぶ。
   * 一度送ると決めたら（`stallNoticed`）、同じセッションにお知らせ以外の入力が入るまで重ねない。連絡係を持たない den と、会議中は送らない。
   */
  async askStalls(entries: Array<[PersonaRecord, Repo]>, byJob: Map<string, Agent>, working: WorkingCache): Promise<void> {
    if (!this.deps.liaison || this.deps.state.ongoing.running) return;
    const now = this.now();
    let dirty = false;
    const asked: PersonaRecord[] = [];
    for (const [record, repo] of entries) {
      const sessionId = record.sessionId;
      if (!sessionId || this.deps.personas.processOf(record, byJob) === null) continue;
      const noticed = record.stallNoticed;
      if (noticed !== undefined) {
        if (noticed.sessionId === sessionId && !(await this.inputSince(record, repo, noticed.at))) continue;
        delete record.stallNoticed;
        // まだ届けていない分も外す（印なしで後から届くと、届くたびに重ねて送ることになる）
        this.deps.state.noticeQueue.drop("stall", record.id);
        dirty = true;
      }
      if (this.hasStall(record.id)) continue;
      if (!(await this.stallDue(record, repo, byJob, working, now))) continue;
      record.stallNoticed = { sessionId, at: now };
      asked.push(record);
      dirty = true;
    }
    if (!dirty) return;
    try {
      await this.store.save();
    } catch (error) {
      // 覚えられなければ送らない（den を起動し直したときに重ねて送らない）
      console.error("stall: 知らせたことを保存できません:", error);
      for (const record of asked) delete record.stallNoticed;
      return;
    }
    for (const record of asked) this.askStall(record);
    if (asked.length > 0) this.deps.state.core.changes.notify();
  }

  /**
   * 人格の手が止まっているか。緊急停止中でもひと眠りの最中でもなく、ほかのお知らせを届ける前で、答えを待つ質問・承認・連絡がなく、対応中の issue か返事をしていない依頼（`hasUnrepliedRequest`）があり、
   * オンライン（接続中・エラーでない）で、ターンを終えて最終活動（`NapDesk.napLast`）と最後にお知らせを渡した時刻（`handedAt`）から `STALL_IDLE_MS` たっている。
   * 自動のひと眠りの通知を届けたセッションは、通知の後に入力が入るまで送らない（眠りに向かっている最中とみなす）。
   * 利用者の入力も最終活動に入るので、利用者の最後の入力から `STALL_IDLE_MS` たっていなければ、そろわない。
   * ターンの途中（ツールの結果を待っている）なら、止まっていても、お知らせはターンを終えるまで読まれないので、送らない。
   * ターンを終えていても、バックグラウンドの作業の終わりの知らせを待っている（`readBackgroundWaiting`）なら送らない。
   * 見回りの負荷を抑えるため、トランスクリプトは、対応中の issue か返事をしていない依頼があるときだけ読む。
   */
  private async stallDue(record: PersonaRecord, repo: Repo, byJob: Map<string, Agent>, working: WorkingCache, now: number): Promise<boolean> {
    const { personas } = this.deps;
    const sessionId = record.sessionId;
    if (!sessionId || personas.napping.has(record.id) || this.deps.state.stops.has(repo.fullName)) return false;
    // ほかのお知らせ（ひと眠りの通知、質問の答えなど）がこれから届くなら、それで動き出すので送らない
    if (this.hasOther(record.id)) return false;
    try {
      if (this.deps.state.questions.list([record.id], true).length > 0) return false;
      if (!workingOf(this.deps.state.working, repo, working)?.has(record.id) && !this.events.hasUnrepliedRequest(record.id, record.sessionAt ?? 0)) return false;
    } catch (error) {
      console.error(`stall: ${record.id}: 質問かメッセージを読めません:`, error);
      return false;
    }
    const { state } = await personas.liveState(record, byJob);
    if (state === "offline" || state === "starting" || state === "error") return false;
    const last = await this.deps.naps.napLast(record, repo);
    if (last === null || now - Math.max(last, this.handedAt(record.id)) < STALL_IDLE_MS) return false;
    const transcript = personas.transcriptOf(record, repo, sessionId);
    if (!(await readTurnEnded(transcript))) return false;
    // バックグラウンドの作業（Bash、Monitor、サブエージェント）の終わりの知らせを待っているなら、止まっていない
    if (await readBackgroundWaiting(transcript, now, this.backgroundCache)) return false;
    if (record.napDelivered === sessionId && !(await this.inputSince(record, repo, record.napDeliveredAt ?? 0, NAP_TEXT))) return false;
    return true;
  }

  /**
   * 人格の今のセッションに、`at` より後に、den が送ったお知らせ `notice`（省くと手が止まったお知らせ）以外の入力（利用者の入力、ほかの人格からのメッセージ、連絡係のほかのお知らせ）が入ったか。
   */
  private async inputSince(record: PersonaRecord, repo: Repo, at: number, notice = STALL_TEXT): Promise<boolean> {
    if (!record.sessionId) return false;
    const input = await findLastUserInput(this.deps.personas.transcriptOf(record, repo, record.sessionId));
    return input !== null && input.at !== null && input.at > at && !input.text.includes(notice);
  }

  /**
   * 連絡係が人格に送るお知らせ。オンラインの人格の、まだ知らせていないマージ権の記録を、人格ごとに 1 通にまとめて返し、知らせたことにする。
   * オフラインの人格の分は、オンラインになるまで取っておく。お知らせがなければ、届くか `maxMs` たつか `signal` が止められるまで待つ（時間切れなら空）。
   */
  async notices(maxMs = NOTICES_WAIT_MS, signal?: AbortSignal, gen: string | null = null): Promise<{ notices: Notice[] }> {
    // 起動し直す前の連絡係の待つコマンドは、ここで終わらせる（お知らせを渡さない）
    if (!this.acceptsNotice(gen)) throw new DenError("gone", "この待機スクリプトは、再起動する前の連絡係のものです");
    this.noticePolled = this.now();
    this.noticeWaits++;
    try {
      return await this.waitNotices(maxMs, signal, gen);
    } finally {
      this.noticeWaits--;
    }
  }

  /** 今の連絡係の待ちか（`Liaison.accepts`）。連絡係を持たない den では、どれも受ける。 */
  private acceptsNotice(gen: string | null): boolean {
    return !this.deps.liaison || this.deps.liaison.accepts(gen);
  }

  private async waitNotices(maxMs: number, signal: AbortSignal | undefined, gen: string | null): Promise<{ notices: Notice[] }> {
    const deadline = Date.now() + maxMs;
    /** 変わったら読み直すリビジョンと、起動し直しの間の止め。 */
    const revs = () => ({ merge: this.events.latestOfKind("merge"), personas: this.deps.state.core.personasRev, reviews: this.deps.state.noticeQueue.rev, hold: this.noticeHeld });
    /**
     * お知らせを読む。連絡係を起動し直す間（`holdNotices`）は読まずに空を返す。渡したお知らせを数える。
     * 待っている間に連絡係を起動し直していたら（前の連絡係の待ち）、読まずに `gone`（知らせたことにしない）。
     */
    const read = async (): Promise<{ notices: Notice[]; held: boolean; failed?: true; gone?: true; before: ReturnType<typeof revs> }> => {
      // 読んでいる間のマージ権と人格の一覧の変化、積まれた依頼、済んだ見回り、外れた止めを見落とさないよう、読む前の値と比べる
      const before = revs();
      if (!this.acceptsNotice(gen)) return { notices: [], held: false, gone: true, before };
      if (this.noticeHeld) return { notices: [], held: false, before };
      const result = await this.pendingNotices();
      this.noticeCheckedAt = Date.now();
      if (result.notices.length > 0) this.noticeHanded++;
      for (const notice of result.notices) this.noticeHandedAt.set(notice.persona, this.now());
      return { ...result, before };
    };
    while (true) {
      // 呼び出しが重なっても（連絡係が 2 つ動いたなど）、同じお知らせを 2 回返さないように 1 つずつ読む
      const { notices, held, failed, gone, before } = await this.deps.state.noticeQueue.inTurn(read);
      if (gone) throw new DenError("gone", "この待機スクリプトは、再起動する前の連絡係のものです");
      if (notices.length > 0) return { notices };
      // 次に読み直すのは、マージ権の記録が増えたときか、依頼が積まれたか見回りを待っていた PR のお知らせを届けられるようになったとき、人格の一覧が変わった（オフラインの人格がオンラインになったかもしれない）とき、起動し直しの間の止めが外れたとき。ほかの記録では読み直さない
      // オンラインになったことが一覧のリビジョンに出ない間（見回りの前）も取りこぼさないよう、オフラインの人格の分は間をおいて確かめ直す。`claude agents` が失敗した分は、早めに読み直す
      const recheck = failed ? NOTICE_RETRY_MS : held ? NOTICE_RECHECK_MS : Infinity;
      while (true) {
        const generation = this.deps.state.core.changes.generation;
        if (signal?.aborted) return { notices: [] };
        // 期限を過ぎたら、何が変わっていても読み直さない（読むのに時間がかかり、連絡係の curl が切れた後にお知らせを渡したことにしないように）。変化は次の `GET /notices` が拾う
        const now = Date.now();
        if (now >= deadline) return { notices: [] };
        const current = revs();
        if (current.merge !== before.merge || current.personas !== before.personas || current.reviews !== before.reviews || current.hold !== before.hold) break;
        if (!this.acceptsNotice(gen)) break; // 起動し直した。読み直して終わらせる
        const next = this.noticeCheckedAt + recheck;
        if (now >= next) break;
        await this.deps.state.core.changes.wait(generation, Math.min(deadline, next) - now, signal);
      }
    }
  }

  /**
   * 連絡係を起動し直す間、お知らせを渡さない（`releaseNotices` まで）。読んでいる途中のお知らせが終わるのを待ち、その間にお知らせを渡したか、連絡係が待っていなければ、止めを外して false（起動し直さない）。
   */
  async holdNotices(): Promise<boolean> {
    const handed = this.noticeHanded;
    this.noticeHeld = true;
    await this.deps.state.noticeQueue.settled();
    if (this.noticeHanded === handed && this.noticeWaits > 0) return true;
    this.releaseNotices();
    return false;
  }

  /** `holdNotices` の止めを外し、待っている連絡係に読み直させる。 */
  releaseNotices(): void {
    if (!this.noticeHeld) return;
    this.noticeHeld = false;
    this.deps.state.core.changes.notify();
  }

  /** プロファイルごとに `claude agents` を読む。失敗したプロファイルは飛ばし、`failedGroups` で返す（ほかのプロファイルの人格へのお知らせを止めない）。 */
  private async readAgents(records: PersonaRecord[]): Promise<{ byJob: Map<string, Agent>; failedGroups: Set<string | null> }> {
    const byJob = new Map<string, Agent>();
    const failedGroups = new Set<string | null>();
    await Promise.all(
      [...Map.groupBy(records, (record) => record.group)].map(async ([group, mine]) => {
        try {
          for (const [job, agent] of await this.deps.personas.agentsOf(mine)) byJob.set(job, agent);
        } catch (error) {
          failedGroups.add(group);
          console.error(`notices: ${groupLabel(group)} の claude agents が失敗したので、お知らせを取っておきます:`, error);
        }
      }),
    );
    return { byJob, failedGroups };
  }

  /**
   * まだ知らせていないマージ権の記録と検討の依頼のうち、オンラインの人格の分をお知らせにし、知らせたことにする。`held` はオフライン・接続中の人格か、`claude agents` が失敗したプロファイルの人格の分が残っているか（失敗した分が残っていれば `failed` も付ける）。
   * マージ権の記録は人格ごとに 1 通にまとめ、検討の依頼は 1 件ずつ 1 通にする。
   */
  private async pendingNotices(): Promise<{ notices: Notice[]; held: boolean; failed?: true }> {
    const { github, naps, personas } = this.deps;
    const { ongoing, stops } = this.deps.state;
    const rows = this.deps.state.noticeQueue.mergeRows();
    /** 知らせる記録。マージを止めた記録（alert）は人格が自分で打ったコマンドのことなので、issue が閉じて外れた分（quiet）は人格の作業を変えないので、知らせない。 */
    const loud = ({ event }: (typeof rows)[number]) => !event.tags.includes("alert") && !event.tags.includes(QUIET);
    /** 人格の分を、最後の記録まで知らせたことにする。 */
    const skip = (persona: string, mine: typeof rows) => this.deps.state.noticeQueue.markMerge(persona, mine[mine.length - 1]!.event.seq);
    if (!rows.some(loud) && this.deps.state.noticeQueue.empty) {
      for (const [persona, mine] of Map.groupBy(rows, (row) => row.persona)) skip(persona, mine);
      return { notices: [], held: false };
    }
    const entries = this.deps.state.core.records(await this.deps.state.core.availableRepos());
    const { byJob, failedGroups } = await this.readAgents(entries.map(([record]) => record));
    const notices: Notice[] = [];
    let held = false;
    let failed = false;
    /** お知らせを受け取れる人格のプロセス。接続中とオフラインの人格は null。 */
    const reachable = async (record: PersonaRecord): Promise<number | null> => {
      const { pid, state } = await personas.liveState(record, byJob);
      return state === "offline" || state === "starting" ? null : pid;
    };
    for (const [persona, mine] of Map.groupBy(rows, (row) => row.persona)) {
      const entry = entries.find(([record]) => record.id === persona);
      const sending = mine.filter(loud);
      // 一覧にいない人格（おいとました担当、展開先のないリポジトリ）の分と、知らせる記録のない分は捨てる
      if (!entry || sending.length === 0) {
        skip(persona, mine);
        continue;
      }
      const [record, repo] = entry;
      if (failedGroups.has(record.group)) {
        held = failed = true;
        continue;
      }
      // 接続中の人格は、まだ受け取れないので接続し終わるまで取っておく
      const pid = await reachable(record);
      if (pid === null) {
        held = true;
        continue;
      }
      // 読んでいる間にオフラインになって外れた分を飛ばしていたら（`skipMergeNotice`）、その位置より前には戻さない
      const unsent = sending.filter((row) => row.event.seq > this.deps.state.noticeQueue.mergeSeen(persona));
      if (unsent.length > 0) {
        const address = await personas.noticeAddress(record, pid);
        notices.push({ persona, to: sessionName(repo, record.role), address, text: noticeText(unsent.map((row) => row.event)) });
      }
      skip(persona, mine);
    }
    // 検討の依頼。一覧にいない人格の分は捨て、オフライン・接続中の人格の分はオンラインになるまで取っておく
    // 読んでいる間に足された依頼は、次に読む分として後ろに残す
    // 途中で投げたら、取り出した依頼をすべて戻し、次に読むときに作り直す。マージ権のお知らせはもう知らせたことにしたので、そのまま返す
    // 届けている間（await をはさむ）に同じ依頼が来ても重ねないよう、取り出した分は `NoticeQueue` が見せておく。戻すか届け終えたら外す（`delivered`。間に await はない）
    const taken = this.deps.state.noticeQueue.take();
    const kept: NoticeRequest[] = [];
    const sent: Notice[] = [];
    /** `sent` の中の会議の依頼の位置と、その依頼。 */
    const meetingSent = new Map<number, NoticeRequest>();
    const working: WorkingCache = new Map();
    /** 届ける直前の見直しで捨てた声かけの人格。その日のうちにもう一度声をかけられるよう、声をかけたフラグを外す。 */
    const undue: PersonaRecord[] = [];
    /** ひと眠りの声かけを届けた人格と、見直しを通ったときのセッション。ひと眠りを受け付けるよう、届けたセッションを覚える。 */
    const delivered: Array<{ record: PersonaRecord; sessionId: string }> = [];
    /** 届ける直前の見直しで捨てた、手が止まったお知らせの人格と、知らせると決めたセッション。 */
    const unstalled: Array<{ record: PersonaRecord; key: string | null }> = [];
    /** 手が止まったお知らせを届けた人格と、そのセッション。 */
    const poked: Array<{ record: PersonaRecord; sessionId: string }> = [];
    /** 届けた質問の答えの番号。 */
    const answered: number[] = [];
    /** 届けた、止めていた issue が閉じたお知らせの issue の URL。待っている印を消す（#1397）。 */
    const unwaited: string[] = [];
    /** 届けた、見送りの指摘を替えたお知らせの鍵と文。den.db から消す（#1416）。届ける間に同じ指摘を替え直したお知らせ（文が違う）は消さない。 */
    const noticed: FindingNotice[] = [];
    try {
      for (const review of taken) {
        // 終えた会議の依頼は届けない（届ける途中で会議が終わったものも）
        if (!this.liveRequest(review)) continue;
        // PR のお知らせは、積んだ後に見回りでトランスクリプトを 1 回読み終えるまで取っておき、その後で記録を見直す。
        // フックの問い合わせがトランスクリプトの読み取りより先に終わると、本人のマージ・作成・push の記録が後から来る（#1037-a・#1037-f）
        if (review.kind === "merged" || review.kind === "opened" || review.kind === "pushed") {
          if ((review.tick ?? -1) >= this.deps.state.noticeQueue.ticksRead) {
            kept.push(review);
            continue;
          }
          if (github.pullDoneBy(review)) continue;
        }
        const entry = entries.find(([record]) => record.id === review.persona);
        // 状態の分からない人格の分は、オフラインとみなして捨てたりせず、どの依頼も取っておく
        if (entry && failedGroups.has(entry[0].group)) {
          kept.push(review);
          held = failed = true;
          continue;
        }
        if (review.kind === "nap" || review.kind === "stall") {
          // ひと眠りの声かけと手が止まったお知らせは、届ける直前に条件を見直す。接続中なら取っておき、条件が外れていれば捨てる
          if (!entry) continue;
          const [record, repo] = entry;
          const { pid, state } = await personas.liveState(record, byJob);
          if (state === "starting") {
            kept.push(review);
            held = true;
            continue;
          }
          const send = async () => sent.push({ persona: review.persona, to: sessionName(repo, record.role), address: await personas.noticeAddress(record, pid!), text: review.text });
          if (review.kind === "stall") {
            // 印を外した（入力が入った）後のお知らせも届けない。条件が外れて捨てた分は、次の見回りでもう一度見る
            if (record.sessionId !== review.key || record.stallNoticed?.sessionId !== review.key) continue;
            if (ongoing.running || !(await this.stallDue(record, repo, byJob, working, this.now()))) {
              unstalled.push({ record, key: review.key });
              continue;
            }
            await send();
            poked.push({ record, sessionId: review.key });
            continue;
          }
          // オフラインの人格への声かけは捨てる
          if (state === "offline") continue;
          // コンソールから頼んだ声かけ（key は頼んだときのセッション）は、自動の条件を見ない。エラーの人格と、届ける前にひと眠りした（セッションが替わった）人格への声かけは捨てる
          if (review.key !== null) {
            // 緊急停止中の人格への声かけも捨てる（取っておいた印は残るので、再開した後にオンにしたときにまた積む）
            if (state === "error" || record.sessionId !== review.key || stops.has(repo.fullName)) continue;
          } else if (ongoing.running || !(await naps.napDue(record, repo, working, this.now())) || !record.sessionId) {
            // 会議の間は、自動の声かけを届けない（会議の後に、条件がそろえばもう一度頼む）
            undue.push(record);
            continue;
          }
          const sessionId = record.sessionId!;
          await send();
          delivered.push({ record, sessionId });
          continue;
        }
        /** 作業を始めさせるお知らせは、緊急停止中は再開するまで取っておく。 */
        const paused = () => entry !== undefined && (review.kind === "advance" || review.kind === "unblocked") && stops.has(entry[1].fullName);
        if (paused()) {
          kept.push(review);
          held = true;
          continue;
        }
        const pid = entry ? await reachable(entry[0]) : null;
        // 質問の答えと、指摘を替えたお知らせは、一覧にいない人格（リポジトリのディレクトリが一時ないなど）の分も捨てずに取っておく
        // （おいとましたら `retire` で、答えは捨て、指摘を替えたお知らせはメインに付け替える）
        if ((entry && pid === null) || (!entry && (review.kind === "answer" || review.kind === "finding"))) {
          kept.push(review);
          held = true;
        } else if (entry && pid !== null) {
          const [record, repo] = entry;
          const address = await personas.noticeAddress(record, pid);
          // 見直しの間（await）に会議が終わっていたら、会議の依頼は届けない
          if (!this.liveRequest(review)) continue;
          if (paused()) {
            kept.push(review);
            held = true;
            continue;
          }
          sent.push({ persona: review.persona, to: sessionName(repo, record.role), address, text: review.text });
          if (review.kind === "meeting") meetingSent.set(sent.length - 1, review);
          // 届けた答えは、den を起動し直しても届け直さない
          if (review.kind === "answer" && review.key !== null) answered.push(parseQuestionRef(review.key));
          if (review.kind === "unblocked" && review.key !== null) unwaited.push(review.key);
          if (review.kind === "finding" && review.key !== null) noticed.push({ key: review.key, persona: review.persona, text: review.text });
        }
      }
    } catch (error) {
      console.error("notices: 検討の依頼をお知らせにできません:", error);
      this.deps.state.noticeQueue.putBack(taken, (row) => this.liveRequest(row));
      return failed ? { notices, held: true, failed } : { notices, held: true };
    } finally {
      this.deps.state.noticeQueue.delivered();
    }
    // 届けている間に会議が終わっていたら、取っておいた会議の依頼は戻さない
    this.deps.state.noticeQueue.putBack(kept, (row) => this.liveRequest(row));
    // 渡す直前にも、会議の依頼が今の会議のものかを確かめる
    notices.push(...sent.filter((_, index) => !meetingSent.has(index) || this.liveRequest(meetingSent.get(index)!)));
    for (const num of answered) attempt(() => this.deps.state.questions.markDelivered(num, this.now()), `questions: #q${num} を配信したことにできません:`);
    // 止めていた issue が閉じたお知らせは、届けたら待っている印を消す（届ける前に den が止まったら、起動した後の見回りで知らせ直す）
    if (unwaited.length > 0) attempt(() => this.deps.state.waits.drop(unwaited), "issue: 待っている issue の印を消せません:");
    // 指摘を替えたお知らせは、届けたら den.db から消す（den を起動し直しても届け直さない）
    if (noticed.length > 0) attempt(() => this.deps.state.findingNotices.drop(noticed), "findings: 届けた指摘のお知らせを消せません:");
    // 届けた声かけは、すぐにひと眠りを受け付け（保存は後で）、記録を残す。捨てた声かけは、受け付けず、記録も残さない
    // 届ける途中でひと眠りが終わってセッションが替わったら、新しいセッションにはフラグも記録も付けない
    for (const { record, sessionId } of delivered) {
      if (record.sessionId !== sessionId) continue;
      record.napDelivered = sessionId;
      record.napDeliveredAt = this.now();
      // コンソールから頼んだ声かけも、その日はもう自動では頼まない（同じセッションに同じ日に重ねない）
      record.napAsked = { sessionId, day: localDay(this.now()) };
      // 「ひと眠り（全員）」で取っておいた依頼は、届けたときに外す（積んだ依頼がオフにする・会議の終わりなどで捨てられても、次にオンにしたときにもう一度積む）
      delete record.napHeld;
      this.deps.state.core.addEvent(record, "den", NAP_EVENT);
    }
    for (const record of undue) {
      delete record.napDelivered;
      delete record.napDeliveredAt;
    }
    if (undue.length > 0 || delivered.length > 0) void this.deps.state.noticeQueue.saveNaps(undue);
    if (unstalled.length > 0) void this.saveStalls(unstalled);
    // 届けた手が止まったお知らせは記録に残す（届ける途中でひと眠りしてセッションが替わったら残さない）
    for (const { record, sessionId } of poked) if (record.sessionId === sessionId) this.deps.state.core.addEvent(record, "den", STALL_EVENT);
    return failed ? { notices, held, failed } : { notices, held };
  }

  /**
   * 依頼がまだ生きているか。会議の依頼は、今の会議（`OngoingMeeting.key`）のものだけ。日記の依頼は、まだ日記を待っている増やしのものだけ。
   * 作業の依頼は、その人格がまだ受け持っているものだけ、停止のお知らせは、その人格が受け持ち直していないものだけ（届く前に停止した・入れ直したとき、逆のことを伝えない）。ほかの依頼はいつも。
   */
  private liveRequest(row: NoticeRequest): boolean {
    if (row.kind === "split") return row.key !== null && this.deps.power.splitWaiting(row.key);
    if (row.kind === "advance" || row.kind === "stop") return this.holdsIssue(row) === (row.kind === "advance");
    return row.kind !== "meeting" || (row.key !== null && row.key === this.deps.state.ongoing.key);
  }

  /** 依頼の issue（`key` の URL）を、依頼の人格が今受け持っているか。`den.db` を読めなければ、依頼を捨てないよう、作業の依頼なら受け持っている、停止のお知らせなら受け持っていないとみなす。 */
  private holdsIssue(row: NoticeRequest): boolean {
    try {
      const item = row.key === null ? null : workItem(row.key);
      if (item) return this.deps.state.working.owner(item.repo, item.number)?.persona === row.persona;
    } catch (error) {
      console.error(`notices: ${row.key} のオーナーを読めません:`, error);
    }
    return row.kind === "advance";
  }

  /** 届ける前に捨てた、手が止まったお知らせの印（`stallNoticed`）を外して保存する。次の見回りで、条件がそろえばもう一度送る。お知らせを待たせないよう、終わりは待たない。 */
  private saveStalls(dropped: Array<{ record: PersonaRecord; key: string | null }>): Promise<void> {
    return this.deps.state.core.locked(async () => {
      for (const { record, key } of dropped) if (record.stallNoticed?.sessionId === key) delete record.stallNoticed;
      await this.store.save();
    }, false).catch((error) => console.error("stall: 捨てたことを保存できません:", error));
  }
}

/**
 * マージ権の記録から、人格に送るお知らせの文。各行の頭に、マージ権が変わった時刻（記録の `at`）を付ける。
 * 付け直したときに前と一字一句同じ文になると、連絡係が送り済みと取り違えて送らないことがある（#1202）。
 */
function noticeText(events: ReadonlyArray<{ at: number; text: string }>): string {
  return [`den から、マージ権が変わったお知らせです。`, ...events.map(({ at, text }) => `- ${clockTime(at)} ${text}`)].join("\n");
}

/** お知らせに書く時刻（den の手元の時刻、HH:MM:SS）。 */
function clockTime(at: number): string {
  const d = new Date(at);
  return [d.getHours(), d.getMinutes(), d.getSeconds()].map((n) => String(n).padStart(2, "0")).join(":");
}
