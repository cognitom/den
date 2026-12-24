// 人格のオン・オフの処理。オンとオフ、セッションの起動と停止、起動に使うモデルの指定、枠の確かめ、担当の増やし（引き継ぎ元の日記を待つ分も）とおいとま、サポートを起こす。
// マージ権は `MergeRights`、お知らせの送信待ちは `NoticeQueue`、人格の状態と `claude agents` は `PersonaDesk` に任せる。
// 質問、イシュー、キュー、会議の部品が人格をオンにするために呼ぶので、それらの部品は受け取らない。質問のリビジョンは `RepoRevs`、会議中かは `OngoingMeeting` から読む。

import { mkdir, stat, truncate } from "node:fs/promises";
import { join, resolve } from "node:path";
import splitAskTemplate from "../../prompts/split-ask.md" with { type: "text" };
import splitTemplate from "../../prompts/split.md" with { type: "text" };
import { type Agent, AGENTS_TIMEOUT, type Claude, type StartOptions } from "../claude/claude.ts";
import { IMPORTANT } from "../state/core.ts";
import { DenError, messageOf } from "../state/errors.ts";
import { TRUSTED } from "./event-desk.ts";
import { personaLogPath } from "../transcript/logs.ts";
import type { ManagerOptions } from "../manager-options.ts";
import { memoryDirOf, prepareMemory, profileMemoryDir } from "../config/memory.ts";
import { itemLabel } from "../state/ownership.ts";
import type { PersonaDesk, PersonaStatus } from "./persona-desk.ts";
import { groupsOf, type Profile } from "../config/profile.ts";
import { fillPrompt } from "../config/prompts.ts";
import { type QueueKind, workingOf } from "../state/queues.ts";
import { plainName, type Repo, sessionName } from "../config/repos.ts";
import { BUNDLED_DIR, type SharedMemory, sharedDirOf } from "../config/shared-memory.ts";
import type { State } from "../state/state.ts";
import { MODELS, type PersonaRecord, type Store } from "../state/store.ts";
import { isSupport, SUPPORT_HELLO, SUPPORT_ID, SUPPORT_SETTING_SOURCES, supportDenCommand, supportPrompt, writeSupportSettings } from "../config/support.ts";
import { freshMark } from "../transcript/transcript-read.ts";
import { ensureTrusted } from "../config/trust.ts";

/** 担当を増やすとき、引き継ぎ元の日記を待つ長さ。過ぎたら増やすのをやめる。 */
export const SPLIT_DIARY_WAIT = 15 * 60_000;
/** 日記のためにオンにした引き継ぎ元を、日記を受け取ってからオフに戻すまでおく長さ（日記を送った応答が届き、作業の返事を書き終えるように）。 */
const SPLIT_STOP_DELAY = 30_000;
const STOP_TIMEOUT = 15_000;
/** 起動したセッションが `claude agents` に見えるまで待つ長さ。`claude agents` が 1 回時間切れになっても見直せるよう、その上限の 2 回分より長くする。 */
const SESSION_TIMEOUT = 3 * AGENTS_TIMEOUT;
const POLL_INTERVAL = 250;
const MAX_LOG_BYTES = 50 * 1024 * 1024;
const MAX_ROLE_LENGTH = 20;

/**
 * 引き継ぎ元の日記を待っている、担当の増やし（`split` の `from`）。`id` は増やす担当の id（受け取り番号も兼ねる）、`repo` はリポジトリの短縮名、
 * `name` は担当の名前、`from` と `from_name` は引き継ぎ元の人格の id とセッションの名前、`asked_at` は頼んだ時刻。
 */
export type SplitWait = { id: string; repo: string; name: string; group: string | null; from: string; from_name: string; asked_at: number };

/** 日記を待つ増やしの、den の中だけで持つ分。`brief` は最初の指示に添える文。 */
type SplitPending = SplitWait & { brief: string };

/** ロックの中で読んだ人格の一覧と、その `claude agents`（バックグラウンドセッションの ID から）。 */
export type KnownAgents = { entries: Array<[PersonaRecord, Repo]>; byJob: Map<string, Agent> };

/** `backoff` は、見回り（`TickDesk`）と同じものを使う。 */
export type PowerDeskDeps = {
  state: State;
  claude: Claude;
  /** 共有のメモリ。メモリの置き場所を持たない den では null。 */
  shared: SharedMemory | null;
  options: Pick<ManagerOptions, "logDir" | "memoryRoot" | "bundledRules" | "support" | "canon" | "reposFile" | "maxOnline" | "liaison">;
  /** 自動復帰に失敗した人格の id と、次に試す時刻。 */
  backoff: Map<string, { next: number; delay: number }>;
  /** 待つ（`ManagerOptions.delay`）。 */
  delay: (ms: number) => Promise<void>;
  personas: PersonaDesk;
};

export class PowerDesk {
  private readonly claude: Claude;
  private readonly store: Store;
  private readonly now: () => number;
  private readonly options: PowerDeskDeps["options"];
  private readonly personas: PersonaDesk;
  /** 引き継ぎ元の日記を待っている、担当の増やし。増やす担当の id ごと。den の中だけで持つ（起動し直したら、やめたことになる）。 */
  private readonly splits = new Map<string, SplitPending>();
  /**
   * 日記のために den がオンにし、まだオフに戻していない引き継ぎ元の id と、オフに戻してよい時刻（日記を待つ間は Infinity）。
   * 枠には数えない。見回りで、待ちが残らず、会議中でなく、時刻を過ぎていればオフに戻す（`returnLent`）。den の中だけで持つ。
   */
  private readonly lent = new Map<string, number>();

  constructor(private readonly deps: PowerDeskDeps) {
    this.claude = deps.claude;
    this.store = deps.state.core.store;
    this.now = deps.state.core.now;
    this.options = deps.options;
    this.personas = deps.personas;
  }

  /**
   * オンにする。オフラインなら同じセッションを再開し（まだセッションがなければ新しく始め）、エラーなら止めてから再開し直す。オンライン・接続中なら何もしない。
   * どの状態からでも、手でオフにしたフラグを外して自動復帰の対象に戻す。
   * `restartError` が false（既定）なら、エラーの人格も止めずに何もしない（質問・イシュー・キューの部品から呼ぶとき。実行中のプロセスを止めない）。
   * `claude agents` は最初の 1 回だけ読み、枠の確かめと起動の要否に使い回す。
   */
  switchOn(id: string, restartError = false): Promise<PersonaStatus> {
    return this.deps.state.core.locked(async () => {
      const [record, repo] = await this.deps.state.core.resolve(id);
      const entries = this.deps.state.core.records(await this.deps.state.core.availableRepos());
      const known = { entries, byJob: await this.personas.agentsOf(entries.map(([entry]) => entry)) };
      if (restartError && this.personas.processOf(record, known.byJob) !== null && (await this.personas.liveState(record, known.byJob)).state === "error") {
        await this.requireRoom(record.id, known); // 止めた後で拒否しない
        await this.stopRecord(record);
        await this.turnOnRecord(record, repo, known); // 記録が変われば中で保存する。止めたプロセスは生きていないので、読んだ一覧のままでよい
        this.deps.state.core.addEvent(record, "den", "オンにし直した");
      } else {
        await this.turnOnRecord(record, repo, known);
      }
      // 会議のためにオンにしたフラグも外す（手でオンにした後の動きは、自動復帰の順位に数える）
      if (record.offByHand || record.meetingQuiet) {
        record.offByHand = false;
        delete record.meetingQuiet;
        await this.deps.state.core.persist(record);
      }
      this.deps.backoff.delete(record.id);
      return this.personas.status(record.id);
    });
  }

  /** 手でオンにする（`turn_on`）。エラーなら止めてから再開し直す。ツール・CLI・コンソールと、サポートを起こすときに呼ぶ。 */
  turnOn(id: string): Promise<PersonaStatus> {
    return this.switchOn(id, true);
  }

  /** オフにする。プロセスを止め、次に手でオンにするまで自動復帰の対象から外す。セッションは残る。 */
  turnOff(id: string): Promise<PersonaStatus> {
    return this.deps.state.core.locked(async () => {
      const [record] = await this.deps.state.core.resolve(id);
      this.deps.backoff.delete(record.id);
      if (!record.offByHand) {
        record.offByHand = true;
        await this.deps.state.core.persist(record); // 止められなくても、自動ではオンにしない
      }
      await this.stopRecord(record);
      // まだ届けていないひと眠りの依頼は捨てる（オンにして同じセッションを再開しても届けない）
      this.deps.state.noticeQueue.drop("nap", record.id);
      this.deps.state.core.addEvent(record, "den", "オフにした");
      this.deps.state.mergeRights.resetAll(record, "オフにしたため");
      return this.personas.status(record.id);
    });
  }

  /**
   * 人格のモデルを替える（コンソールの人格のメニューの「モデル」。`set_model`）。`model` は `MODELS` の別名か、null（プロファイルの既定のモデル）。
   * 保存するだけで、動いているセッションには触らない。新しいセッションを起動するとき（ひと眠りなど）に `--model` で渡すので、次のひと眠りから効く。
   * 同じセッションの再開には渡さない（Claude Code は最初の起動で決めたモデルを保存済みのオプションに持ち、オプションを足すとコピーが起動する）。
   */
  async setModel(id: string, model: unknown): Promise<PersonaStatus> {
    if (model !== null && (typeof model !== "string" || !Object.hasOwn(MODELS, model))) {
      throw new DenError("invalid", `model は ${Object.keys(MODELS).join("、")} のどれかか null です`);
    }
    return this.deps.state.core.locked(async () => {
      const [record] = await this.deps.state.core.resolve(id);
      if ((record.model ?? null) === model) return this.personas.status(record.id);
      if (model === null) delete record.model;
      else record.model = model;
      await this.deps.state.core.persist(record);
      this.deps.state.core.addEvent(record, "den", model === null ? "モデルを既定に戻した" : `モデルを ${MODELS[model]} にした`);
      return this.personas.status(record.id);
    });
  }

  /** 引き継ぎ元の日記を待っている、担当の増やし（`daemon.splits`）。頼んだ順。 */
  splitWaits(): SplitWait[] {
    return [...this.splits.values()].map(splitWaitOf);
  }

  /** 担当の増やし `key` が、まだ引き継ぎ元の日記を待っているか。 */
  splitWaiting(key: string): boolean {
    return this.splits.has(key);
  }

  /**
   * 引き継ぎの日記（`den diary` の本文の `split`）。担当の増やし `key` を頼んだ引き継ぎ元 `record` の日記を、`write` で増やす担当の日記として保存し（`<増やす担当の id>-<日時>.md`）、
   * ロックを出た後に、その日記で担当を起こす（`startWaited`）。引き継ぎ元の保存した日記（ひと眠りに使うもの）には触らない。
   * 待っていない受け取り番号と、ほかの人格が頼まれた番号は `not_found`。日記のために den がオンにした引き継ぎ元は、`SPLIT_STOP_DELAY` おいてからオフに戻す。
   */
  async splitDiary(record: PersonaRecord, key: string, write: (id: string) => Promise<string>): Promise<{ id: string; file: string; canon_file: string | null; usable: boolean; split: string }> {
    const wait = this.splits.get(key);
    if (!wait || wait.from !== record.id) throw new DenError("not_found", `この受け取りキーで日記を待っている担当はいません（タイムアウトか、やめた）: ${key}`);
    // 手元の日記だけを書く。設定の handoffs/ には書かない（起こせなければ持ち主のない日記が残るので）
    const file = await write(wait.id);
    this.splits.delete(key);
    this.deps.state.noticeQueue.dropSplitAsk(key);
    this.deps.state.core.addEvent(record, "den", `「${wait.name}」に渡す日記を受け取った`);
    // ロックの外で起こす（このロックが解けてから、次のロックで）。日記を送った引き継ぎ元は応答を待たずに作業へ戻れる
    void this.startWaited(wait, file);
    this.lentDone(record.id);
    return { id: record.id, file, canon_file: null, usable: false, split: key };
  }

  /**
   * 日記のためにオンにした引き継ぎ元 `id` の待ちが 1 つ終わった。待ちが残っていなければ、`SPLIT_STOP_DELAY` おいてからオフに戻す。
   * 終わりは待たない。戻せなかった（会議中など）ときは、見回りでもう一度試す（`expireSplits`）。
   */
  private lentDone(id: string): void {
    if (!this.lent.has(id) || this.waitsFrom(id)) return;
    this.lent.set(id, this.now() + SPLIT_STOP_DELAY);
    void this.deps
      .delay(SPLIT_STOP_DELAY)
      .then(() => this.deps.state.core.locked(() => this.returnLent(id)))
      .catch((error: unknown) => console.error(`split: ${id}: 日記のためにオンにした引き継ぎ元をオフに戻せません:`, error));
  }

  /** 引き継ぎ元 `id` の日記をまだ待っている増やしがあるか。 */
  private waitsFrom(id: string): boolean {
    return [...this.splits.values()].some((wait) => wait.from === id);
  }

  /** 引き継ぎ元の日記で、待っていた担当 `wait` を起こす。ロックの中で、増やすときと同じ確かめ（緊急停止中・名前・枠）をし直す。起こせなければ、リポジトリの記録に残す。 */
  private startWaited(wait: SplitPending, diary: string): Promise<void> {
    return this.deps.state.core.locked(async () => {
      const [main, repo] = await this.deps.state.core.require(wait.repo);
      this.deps.state.stops.requireRunning(repo, "担当を増やせません"); // 日記を待つ間に緊急停止した
      if (this.store.all().some((record) => record.repo === repo.name && record.role === wait.name)) throw new DenError("conflict", `「${wait.name}」はもういます`);
      // 日記のためにオンにした引き継ぎ元は、すぐオフに戻すので数えない
      await this.requireRoom(null, undefined, this.lent.keys());
      const brief = wait.brief.trim();
      const prompt = [splitPrompt(wait.name, wait.from_name, diary), ...(brief ? [brief] : [])].join("\n\n");
      await this.startSplit(main, repo, { id: wait.id, role: wait.name, group: wait.group, from: wait.from, fromName: wait.from_name, prompt, diary });
    }).catch(async (error: unknown) => {
      console.error(`split: ${wait.id}: 担当を起こせません:`, error);
      const repo = (await this.deps.state.core.repos().catch(() => [] as Repo[])).find((row) => row.name === wait.repo);
      if (repo) this.deps.state.core.addRepoEvent(repo, `「${wait.name}」を増やせなかった: ${messageOf(error)}`, ["den", "alert"]);
      this.deps.state.core.bumpPersonas();
    });
  }

  /**
   * 日記のためにオンにした引き継ぎ元を止める（手でオフにしたフラグは付けない）。ロックの中で呼ぶ。手でオンにした（オンにしたフラグが外れた）か、ひと眠りしてセッションが替わったら止めない。
   * 対応中の issue がある（読めないも）間も止めず、オンにしたフラグを外す。ここまでで、日記のためにオンにしたフラグ（`lent`）も外す。
   * 同じ引き継ぎ元の日記をまだ待っている間と会議中は、フラグを残して止めない（待ちが終わったときと、見回りで、もう一度試す）。
   */
  private async returnLent(id: string): Promise<void> {
    if (!this.lent.has(id) || this.waitsFrom(id) || this.deps.state.ongoing.running) return;
    this.lent.delete(id);
    const record = this.store.get(id);
    if (!record?.meetingQuiet || record.meetingQuiet.sessionId !== record.sessionId) return;
    const repo = (await this.deps.state.core.availableRepos()).find((row) => row.name === record.repo);
    const busy = repo ? workingOf(this.deps.state.working, repo, new Map()) : new Set<string>();
    if (busy === null || busy.has(record.id)) {
      delete record.meetingQuiet;
      await this.deps.state.core.persist(record).catch((error: unknown) => console.error(`split: ${record.id}: オンにしたフラグを外せません:`, error));
      this.deps.state.core.addEvent(record, "den", "対応中の issue があるので、日記を書いた後もオンのままにした");
      return;
    }
    try {
      await this.stopRecord(record);
      this.deps.state.noticeQueue.drop("nap", record.id);
      this.deps.state.core.addEvent(record, "den", "日記を書き終えたのでオフに戻した");
      this.deps.state.mergeRights.resetAll(record, "オフにしたため");
    } catch (error) {
      this.deps.state.core.addEvent(record, "den", `日記を書いた後にオフに戻せなかった: ${messageOf(error)}`, ["den", "alert"]);
    }
  }

  /**
   * `SPLIT_DIARY_WAIT` を過ぎても日記の届かない増やしをやめる。ロックの中（見回り）で呼ぶ。引き継ぎ元の記録に残す。
   * 日記のためにオンにしたまま残った引き継ぎ元（やめた増やしの分も、前に戻せなかった分も）は、ここでオフに戻し直す。待ちが残っている・時刻の前・会議中なら、まだ戻さない。
   */
  async expireSplits(): Promise<void> {
    const now = this.now();
    for (const wait of [...this.splits.values()]) {
      if (now - wait.asked_at < SPLIT_DIARY_WAIT) continue;
      this.splits.delete(wait.id);
      this.deps.state.noticeQueue.dropSplitAsk(wait.id);
      const source = this.store.get(wait.from);
      if (source) this.deps.state.core.addEvent(source, "den", `「${wait.name}」に渡す日記が ${SPLIT_DIARY_WAIT / 60_000} 分で届かなかったので、増やすのをやめた`, ["den", "alert"]);
      this.deps.state.core.bumpPersonas();
      // 待ちが残っていなければ、すぐ（下で）オフに戻す
      if (this.lent.has(wait.from) && !this.waitsFrom(wait.from)) this.lent.set(wait.from, now);
    }
    for (const [id, at] of [...this.lent]) if (this.now() >= at) await this.returnLent(id);
  }

  /**
   * 担当を増やす。`group` を省略したら、リポジトリの既定のプロファイルで増やす。null は既定のプロファイル。
   * `from`（引き継ぎ元。同じリポジトリのメインか担当の id。メインは `owner/repo` も）が null なら、まっさらな状態ですぐ起こし、人格の状態を返す。
   * `from` があれば、連絡係で引き継ぎ元に日記を頼み（オフラインならオンにする）、日記を待つ形（`SplitWait`）をすぐ返す。担当は、日記が届いてから起こす（`splitDiary`）。
   * 引き継ぎ元のプロファイルは問わない。日記を待っている名前も、もういる名前として断る。緊急停止中のリポジトリでは `conflict`。
   */
  split(repoName: string, name: string, brief: string, from: null, group?: string | null): Promise<PersonaStatus>;
  split(repoName: string, name: string, brief: string, from: string, group?: string | null): Promise<SplitWait>;
  split(repoName: string, name: string, brief: string, from: string | null, group?: string | null): Promise<PersonaStatus | SplitWait>;
  split(repoName: string, name: string, brief: string, from: string | null, group?: string | null): Promise<PersonaStatus | SplitWait> {
    return this.deps.state.core.locked(async () => {
      const role = name.trim();
      if (!role) throw new DenError("invalid", "担当の名前を入れてください");
      if ([...role].length > MAX_ROLE_LENGTH) throw new DenError("invalid", `担当の名前は ${MAX_ROLE_LENGTH} 文字までです`);
      if (role.startsWith("-") || /\p{Cc}/u.test(role)) throw new DenError("invalid", "担当の名前に使えない文字があります");
      const [main, repo] = await this.deps.state.core.require(repoName);
      if (isSupport(repo)) throw new DenError("invalid", "サポートは分けられません");
      if (main.role !== null) throw new DenError("invalid", `メインの id を指定してください: ${repoName}`);
      // 新しい担当はすぐ作業を始めるので、緊急停止中は増やさない
      this.deps.state.stops.requireRunning(repo, "担当を増やせません");
      const chosen = group === undefined ? repo.group : group;
      // 選べるのは、既定のプロファイルと、`repos.json` に出てくるもの
      if (!groupsOf(await this.deps.state.core.repos()).includes(chosen)) throw new DenError("invalid", `選べないプロファイルです: ${chosen}`);
      if (this.store.all().some((record) => record.repo === repo.name && record.role === role) || [...this.splits.values()].some((wait) => wait.repo === repo.name && wait.name === role)) {
        throw new DenError("conflict", `「${role}」はもういます`);
      }
      if (from === null) {
        await this.requireRoom(null);
        const prompt = brief.trim() || undefined;
        return this.startSplit(main, repo, { id: `${repo.name}--${randomSuffix()}`, role, group: chosen, from: null, fromName: null, prompt, diary: null });
      }

      if (!this.options.liaison) throw new DenError("unavailable", "連絡係を起動しない設定（DEN_LIAISON=false）なので、引き継ぎ元に日記を頼めません");
      const [source, sourceRepo] = await this.deps.state.core.resolve(from);
      if (sourceRepo.name !== repo.name) throw new DenError("invalid", "引き継ぎ元は、同じリポジトリのメインか担当です");
      const sourceName = sessionName(sourceRepo, source.role);
      if (!source.sessionId) throw new DenError("invalid", `${sourceName} はまだ起動していないので、日記を頼めません`);
      const entries = this.deps.state.core.records(await this.deps.state.core.availableRepos());
      const known = { entries, byJob: await this.personas.agentsOf(entries.map(([record]) => record)) };
      const { pid, state } = await this.personas.liveState(source, known.byJob);
      if (state === "error") throw new DenError("conflict", `${sourceName} はエラーなので、日記を頼めません`);
      // 枠は、増やす担当の分を今見る（日記のためにオンにする引き継ぎ元は、会議と同じく枠を超えてよい。書き終えたらオフに戻すので数えない）
      await this.requireRoom(null, known, this.lent.keys());
      // 接続中（手でオンにした直後など）の引き継ぎ元は起こし直さず、オンラインになってから依頼を届ける
      if (pid === null && state === "offline") {
        const last = await this.personas.lastActive(source, sourceRepo);
        await this.turnOnRecord(source, sourceRepo, known, true);
        // 日記のためにオンにしていた間の動きで、自動復帰の順位を上げない（会議でオンにしたフラグと同じ）
        source.meetingQuiet = { sessionId: source.sessionId!, last };
        await this.deps.state.core.persist(source).catch((error: unknown) => console.error(`split: ${source.id}: 日記のためにオンにしたフラグを保存できません:`, error));
        this.deps.state.core.addEvent(source, "den", "日記を頼むためにオンにした");
        // 日記を受け取るか、やめるまではオフに戻さない
        this.lent.set(source.id, Infinity);
      }
      const id = `${repo.name}--${randomSuffix()}`;
      const wait: SplitPending = { id, repo: repo.name, name: role, group: chosen, from: source.id, from_name: sourceName, asked_at: this.now(), brief };
      this.splits.set(id, wait);
      this.deps.state.noticeQueue.ask("split", source.id, id, splitAskText(role, id));
      this.deps.state.core.addEvent(source, "den", `「${role}」を増やすため、日記を頼んだ`);
      this.deps.state.core.changes.notify();
      return splitWaitOf(wait);
    });
  }

  /**
   * 担当を起こし、記録を作る。ロックの中で呼ぶ。`from` は引き継ぎ元の id（なしは null）、`diary` は最初に読ませる引き継ぎ元の日記（絶対パス。なしは null）、
   * `prompt` は最初の指示。日記は、確認を求める設定でも止まらずに読めるように許す。
   */
  private async startSplit(
    main: PersonaRecord,
    repo: Repo,
    start: { id: string; role: string; group: string | null; from: string | null; fromName: string | null; prompt: string | undefined; diary: string | null },
  ): Promise<PersonaStatus> {
    const { id, role } = start;
    const profile = this.personas.profileOfGroup(start.group);
    const trusted = await ensureTrusted(profile.config, repo.path);
    await mkdir(this.options.logDir, { recursive: true, mode: 0o700 });
    const memoryDir = await this.memoryDir(repo, profile);
    this.personas.markStarting(id);
    let job: string, sessionId: string;
    try {
      // 人格の記録はまだないので、失敗はリポジトリの記録に残す
      ({ job, sessionId } = await this.startSession(repo, { id, role }, profile, start.diary, { memoryDir, prompt: start.prompt }, (reason) =>
        this.deps.state.core.addRepoEvent(repo, `「${role}」の${reason}`, ["den", "alert"]),
      ));
    } catch (error) {
      this.personas.starting.delete(id); // 記録のない id を接続中に残さない
      throw error;
    }
    const record: PersonaRecord = {
      id,
      repo: repo.name,
      role,
      group: start.group,
      origin: { from: start.from, at: this.now() },
      offByHand: false,
      jobId: job,
      sessionId,
      sessionAt: this.now(),
      transcript: freshMark(sessionId),
    };
    if (trusted) this.deps.state.core.addEvent(record, "den", TRUSTED);
    this.deps.state.core.addEvent(record, "den", start.fromName ? `${start.fromName} の日記から始めた` : "まっさらな状態で始めた");
    this.deps.state.core.addRepoEvent(repo, `「${role}」を増やした`, IMPORTANT);
    await this.deps.state.core.persist(record);
    return this.personas.status(id);
  }

  /** オフラインの担当を den の記録から消す。Claude のセッションとトランスクリプトには触らない。日記は、設定の次のコミットの後に消す（`CanonDesk.pruneRemoved`）。 */
  retire(id: string): Promise<{ id: string; retired: true }> {
    return this.deps.state.core.locked(async () => {
      const { questions, working, workState } = this.deps.state;
      const [record, repo] = await this.deps.state.core.require(id);
      if (record.role === null) throw new DenError("invalid", "メインはおいとまできません");
      const { state } = await this.personas.liveState(record, await this.personas.agentsOf([record]));
      if (state !== "offline") throw new DenError("conflict", `「${record.role}」はオフラインではありません。先にオフにしてください`);

      this.store.delete(record.id);
      // 記録は消さない（同じ id で増やし直したら、続きとして並べる。90 日で消える）。読み取り位置だけ消す
      this.deps.state.core.events.putMark(record.id, null);
      // コンソールに送るために覚えた書き換え（書き足したタイトル）も消す
      this.deps.state.core.events.forgetEdits(record.id);
      this.deps.backoff.delete(record.id);
      const main = this.store.get(record.repo);
      // 並びをメインの並びの末尾に移し、issue 単位のマージ権もメインへ移す。den.db に書けなくても、おいとまは済ませる（一覧にいない人格の受け持ちは list_work に載せない）
      let moved: number[] = [];
      try {
        moved = main ? working.movePersona(repo.fullName, record.id, main.id) : [];
        const cleared = main ? 0 : working.clearPersona(record.id);
        if (moved.length > 0 || cleared > 0) workState.touch(repo.fullName);
      } catch (error) {
        console.error(`working: ${record.id}: キューを移せません:`, error);
      }
      if (main) for (const number of moved) this.deps.state.mergeRights.move(record, main, number, "おいとました");
      // マージ権の記録は消さずに none にしてリビジョンを進める。同じ id で増やし直した担当の rev が、開いているコンソールの持つ rev より小さくならないように
      this.deps.state.mergeRights.retire(record.id);
      this.deps.state.noticeQueue.retire(record.id, main ? main.id : null);
      // 答えを待つ質問と承認は取り下げ、連絡はメインに付け替えて残す。den.db に書けなくても、おいとまは済ませる
      try {
        if (questions.retirePersona(record.id, RETIRED_REASON, this.now(), main ? main.id : null) > 0) this.deps.state.questionsRevs.bump(repo);
      } catch (error) {
        console.error(`questions: ${record.id}: 質問を取り下げられません:`, error);
      }
      this.deps.state.core.addRepoEvent(repo, `「${record.role}」がおいとました`);
      if (moved.length > 0) {
        // 移した PR（#723）は「PR #n」。種類を読めなければ issue として書く
        const kindOf = (n: number): QueueKind => {
          try {
            return working.owner(repo.fullName, n)?.kind ?? "issue";
          } catch {
            return "issue";
          }
        };
        this.deps.state.core.addRepoEvent(repo, `「${record.role}」のキューの ${moved.map((n) => itemLabel(n, kindOf(n))).join("、")} を ${plainName(repo, null)} のキューに移した`);
      }
      await this.store.save();
      return { id: record.id, retired: true as const };
    });
  }

  /**
   * `known` は、ロックの中で読んだばかりの人格の一覧と `claude agents`。渡せば読み直さない。`overRoom` なら枠を見ない（会議のときだけ）。
   * `quietResume` なら、同じセッションを再開しても記録に残さない（自動復帰は「コーヒーを飲みました」だけを残す）。
   */
  async turnOnRecord(record: PersonaRecord, repo: Repo, known?: KnownAgents, overRoom = false, quietResume = false): Promise<void> {
    const byJob = known?.byJob ?? (await this.personas.agentsOf([record]));
    if (this.personas.processOf(record, byJob) !== null) return;
    if (!overRoom) await this.requireRoom(record.id, known);
    const profile = this.personas.profileOfGroup(record.group);
    // 再開でも、起動したときのオプション（サポートの設定のファイル）が残るので、サポートなら書き直す
    const memoryDir = isSupport(repo) || !(record.sessionId && record.jobId) ? await this.memoryDir(repo, profile) : undefined;
    const supportOptions = await this.supportStart(repo, profile, memoryDir);
    if (await ensureTrusted(profile.config, repo.path)) this.deps.state.core.addEvent(record, "den", TRUSTED);
    await mkdir(this.options.logDir, { recursive: true, mode: 0o700 });
    await this.trimLog(record.id);
    this.personas.markStarting(record.id);
    if (record.sessionId && record.jobId) {
      // `/clear` の後でも、止まっているジョブの `sessionId`（起動したときのもの）を渡せば、同じジョブが `/clear` の後の会話で起きる。
      // 替わった後の id（`record.sessionId`）を渡すと、起動のときのオプションを持たない別のジョブになる
      const resumeId = this.personas.agentOf(record, byJob)?.sessionId || record.sessionId;
      await this.claude.resume(resumeId, record.jobId, repo.path, profile.configDir).catch((error: unknown) => {
        this.personas.starting.delete(record.id); // 起動できなければ接続中に残さない
        throw error;
      });
      // 再開した時刻は、自動のひと眠りで動きとして数える（前の日にオフにした人格を、再開してすぐに眠らせない）
      record.resumed = { sessionId: record.sessionId, at: this.now() };
      // 「ひと眠り（全員）」で取っておいた依頼は、手でオンにしたか自動復帰で再開したときに頼む（会議と引き継ぎの日記のためにオンにしたときは頼まない）。
      // 取っておいた印は届けたときに外す（積んだ依頼が届く前に捨てられても、次にオンにしたときにもう一度積む）。お知らせの読みの順番に並ぶだけで、ロックの中では終わりを待たない
      if (record.napHeld !== undefined && !overRoom) void this.deps.state.noticeQueue.queueNap(record, record.sessionId, this.now());
      await this.deps.state.core.persist(record).catch((error: unknown) => console.error(`nap: ${record.id}: 再開した時刻を保存できません:`, error));
      if (!quietResume) this.deps.state.core.addEvent(record, "den", "同じセッションを再開した");
    } else {
      try {
        // サポートには指示をシステムプロンプトで渡し、チャットはあいさつから始める。再開では、起動のときのシステムプロンプトをそのまま使う
        const prompts = isSupport(repo) ? { appendSystemPrompt: supportPrompt(supportDenCommand(this.options.support?.denCommands)), prompt: SUPPORT_HELLO } : {};
        // 設定から戻した担当も、セッションを持たずに始まる
        // セッションが見えるまでは記録を替えない（失敗したらオフラインのままで、次のオンでまた新しく始める）
        const { job, sessionId } = await this.startSession(repo, record, profile, null, { memoryDir, ...supportOptions, ...prompts }, (reason) =>
          this.deps.state.core.addEvent(record, "den", reason, ["den", "alert"]),
        );
        record.jobId = job;
        record.sessionId = sessionId;
        record.sessionAt = this.now();
      } catch (error) {
        this.personas.starting.delete(record.id); // 起動できなければ接続中に残さない
        throw error;
      }
      record.transcript = freshMark(record.sessionId);
      // 新しいセッションには、取っておいたひと眠りの依頼を頼まない
      delete record.napHeld;
      await this.deps.state.core.persist(record);
      this.deps.state.core.addEvent(record, "den", "新しいセッションを始めた");
    }
  }

  /**
   * 人格の新しいセッションを起動し、`claude agents` に見えるまで待つ。引数は `launch` と同じ。
   * 確かめられなければ、起動したバックグラウンドセッションを止めて（`stopUnconfirmed`）投げる。`note` は、確かめられなかった理由と止めた結果の文を記録に残す。
   */
  async startSession(
    repo: Repo,
    persona: Pick<PersonaRecord, "id" | "role" | "model">,
    profile: Profile,
    diary: string | null,
    extra: Partial<StartOptions>,
    note: (reason: string) => void,
  ): Promise<{ job: string; sessionId: string }> {
    const job = await this.launch(repo, persona, profile, diary, extra);
    try {
      return { job, sessionId: await this.waitForSession(job, profile) };
    } catch (error) {
      const result = await this.stopUnconfirmed(persona.id, job, profile);
      note(error instanceof SessionTimeout ? `新しいセッションが見えないままタイムアウトした（${result}）` : `新しいセッションを確かめられなかった（${result}）: ${messageOf(error)}`);
      throw error;
    }
  }

  /**
   * 起動を確かめられなかったバックグラウンドセッション `job` を止め、結果の文を返す。残すと、den の知らないセッションが動き続け、やり直したときに 2 つになる。
   * `claude agents` で pid を引けないので、プロセスが消えるのは待たない。止められなければ、den は追いかけず、止める手順を文に添える。
   */
  private async stopUnconfirmed(id: string, job: string, profile: Profile): Promise<string> {
    try {
      await this.claude.stop(job, profile.configDir);
      return `起動したバックグラウンドセッション ${job} は停止した`;
    } catch (error) {
      console.error(`start: ${id}: 起動したバックグラウンドセッション ${job} を止められません:`, error);
      const command = `${profile.configDir ? `CLAUDE_CONFIG_DIR=${profile.configDir} ` : ""}claude stop ${job}`;
      return `起動したバックグラウンドセッション ${job} を停止できなかった。${command} で停止してください`;
    }
  }

  /**
   * 人格の新しいセッションを起動し、バックグラウンドセッションの ID を返す。`extra` は、その起動だけのオプション。
   * `diary` は最初に読ませる日記（なしは null）。確認を求める設定でも止まらずに読めるように、その日記だけを許す。
   */
  private async launch(repo: Repo, persona: Pick<PersonaRecord, "id" | "role" | "model">, profile: Profile, diary: string | null, extra: Partial<StartOptions>): Promise<string> {
    return this.claude.start({
      cwd: repo.path,
      name: sessionName(repo, persona.role),
      debugFile: personaLogPath(this.options.logDir, persona.id),
      allowedTools: [...(diary ? [diaryReadRule(diary)] : []), ...DEN_ALLOWED],
      configDir: profile.configDir,
      ...(await this.sharedRead(repo)),
      // 人格のメニューで選んだモデル。新しいセッションにだけ渡す（再開では、起動のときのモデルをそのまま使う）
      ...(persona.model ? { model: persona.model } : {}),
      ...extra,
    });
  }

  async stopRecord(record: PersonaRecord): Promise<void> {
    const { starting, offline } = this.personas;
    starting.delete(record.id);
    if (record.jobId) await this.stopJob(record.group, record.jobId);
    // 止めたら、次の見回りを待たずにホームの対応中から外す
    if (!offline.has(record.id)) {
      offline.add(record.id);
      this.deps.state.core.changes.notify();
    }
  }

  /** プロファイルのバックグラウンドセッションを止め、プロセスが消えるまで待つ。動いていなければ何もしない。 */
  async stopJob(group: string | null, jobId: string): Promise<void> {
    const { isAlive } = this.personas;
    const { configDir } = this.personas.profileOfGroup(group);
    const agents = await this.claude.agents(configDir);
    const found = agents.find((agent) => agent.id === jobId)?.pid ?? null;
    const pid = found !== null && isAlive(found) ? found : null;
    if (pid === null) return;
    await this.claude.stop(jobId, configDir);
    const deadline = this.now() + STOP_TIMEOUT;
    while (isAlive(pid)) {
      if (this.now() >= deadline) throw new DenError("claude_failed", `プロセスが止まりません: ${pid}`);
      await this.deps.delay(POLL_INTERVAL);
    }
  }

  /** 枠に空きがなければ拒否する。全プロファイルでまとめて数える。`exceptId` と `others`（日記のためにオンにした引き継ぎ元など）は数えない。他の人格は止めない。 */
  private async requireRoom(exceptId: string | null, known?: KnownAgents, others: Iterable<string> = []): Promise<void> {
    const entries = known?.entries ?? this.deps.state.core.records(await this.deps.state.core.availableRepos());
    const byJob = known?.byJob ?? (await this.personas.agentsOf(entries.map(([record]) => record)));
    const skip = new Set(others);
    const online = entries.filter(([record]) => record.id !== exceptId && !skip.has(record.id) && this.personas.processOf(record, byJob) !== null);
    if (online.length < this.options.maxOnline) return;
    const rows = await Promise.all(online.map(async ([record, repo]) => ({ record, repo, last: await this.personas.lastActive(record, repo) })));
    rows.sort((a, b) => (a.last ?? 0) - (b.last ?? 0));
    const oldest = rows[0];
    const hint = oldest ? `最終活動が最も古いのは ${sessionName(oldest.repo, oldest.record.role)}（${oldest.record.id}）です` : "どの人格もオンにできません";
    throw new DenError("slots_full", `同時にオンにできるのは ${this.options.maxOnline} 人までです。${hint}`);
  }

  /**
   * リポジトリのメモリの場所を用意して返す。場所がないか空なら、起動するプロファイル `profile` の前の場所のファイルを写す（前の場所はそのまま）。
   * 置き場所を持たない den は undefined。
   */
  async memoryDir(repo: Repo, profile: Profile): Promise<string | undefined> {
    if (!this.options.memoryRoot) return undefined;
    const { shared } = this.deps;
    const dir = memoryDirOf(resolve(this.options.memoryRoot), repo.name);
    const from = profileMemoryDir(profile.dir, repo.path);
    // 写した後に、共有のメモリの行をそろえる（足したリポジトリにも並ぶ）。見回りのそろえと重ならないよう、写すのも同じ順番待ちで走らせる
    const { copied } = shared ? await shared.prepareDir(dir, () => prepareMemory(dir, from)) : await prepareMemory(dir, from);
    if (copied > 0) console.log(`memory: ${repo.name}: 前の場所から ${copied} 件を写しました`);
    return dir;
  }

  /**
   * 人格のセッションが `MEMORY.md` から共有のメモリ（`../_shared/<名前>.md`）と同梱ルール（`../_den/<名前>.md`）を読めるよう、
   * `--settings` の `permissions.additionalDirectories` に `_shared/` と `_den/` を足す（同梱ルールがなければ `_shared/` だけ）。
   * サポート（メモリの置き場所を読める）と、メモリの置き場所を持たない den には足さない。ディレクトリがなければ作る（`0700`）。
   * `_den/` を作れなければ、ログに残して足さない。
   */
  private async sharedRead(repo: Repo): Promise<{ settings?: Record<string, unknown> }> {
    if (!this.deps.shared || isSupport(repo)) return {};
    const { root } = this.deps.shared;
    const shared = sharedDirOf(root);
    await mkdir(shared, { recursive: true, mode: 0o700 });
    const dirs = [shared];
    if ((this.options.bundledRules ?? []).length > 0) {
      // 同梱ルールの場所を作れなくても、起動は止めない（読む場所に足さないだけ）
      const bundled = join(root, BUNDLED_DIR);
      try {
        await mkdir(bundled, { recursive: true, mode: 0o700 });
        dirs.push(bundled);
      } catch (error) {
        console.error("memory: 同梱ルールの場所を作れません:", error);
      }
    }
    return { settings: { permissions: { additionalDirectories: dirs } } };
  }

  /**
   * サポートのセッションを起動（再開も）する前に、作業ディレクトリと `--settings` の設定のファイルを用意し、起動に足すオプションを返す。
   * 利用者の設定は読まず（`--setting-sources`）、要る分だけを権限と一緒にファイルで渡す（`writeSupportSettings`）。サポートでなければ何もしない。
   */
  async supportStart(repo: Repo, profile: Profile, memoryDir: string | undefined): Promise<{ settingsFile?: string; settingSources?: string }> {
    const support = this.options.support;
    if (!support || !isSupport(repo)) return {};
    // 書く許可を出す日記は、den がサポートの保存した日記として読むものと同じパス
    const handoffFile = this.options.canon?.handoffFile(SUPPORT_ID);
    // トランスクリプトを読ませるプロファイル。既定のプロファイルと、選べるプロファイル（ディレクトリがあるものも）
    const groups = this.options.reposFile ? await this.options.reposFile.groups() : groupsOf(await this.deps.state.core.repos());
    await writeSupportSettings({
      file: support.settingsFile,
      dir: repo.path,
      profileDir: profile.dir,
      denCommands: support.denCommands ?? [],
      ...(memoryDir ? { memoryDir } : {}),
      ...(handoffFile ? { handoffFile } : {}),
      profileDirs: groups.map((group) => this.personas.profileOfGroup(group).dir),
    });
    return { settingsFile: support.settingsFile, settingSources: SUPPORT_SETTING_SOURCES };
  }

  /**
   * den を起動したときに、サポートが手でオフにされておらず、まだ一度も起動していない（セッションがない）なら起こす。起こしたら true。
   * 起こせなければ（サインインがまだなど）、次に den を起動したときにまた試す。サポートを持たない den では何もしない。
   */
  async wakeSupport(): Promise<boolean> {
    if (!this.options.support) return false;
    this.deps.state.core.records(await this.deps.state.core.availableRepos());
    const record = this.store.get(SUPPORT_ID);
    if (!record || record.offByHand || record.sessionId) return false;
    try {
      await this.turnOn(SUPPORT_ID);
    } catch (error) {
      // コンソールで見えるよう、自動復帰と同じ形で記録に残す
      this.deps.state.core.addEvent(record, "den", `自動でオンにできなかった: ${messageOf(error)}`, ["den", "alert"]);
      throw error;
    }
    return true;
  }

  /** 起動したバックグラウンドセッションが `claude agents` に見えるまで待つ。`claude agents` の失敗は期限まで見直し、期限の最後の回も失敗ならそのエラーを投げる。 */
  private async waitForSession(job: string, profile: Profile): Promise<string> {
    const deadline = this.now() + SESSION_TIMEOUT;
    while (true) {
      let failure: unknown = null;
      try {
        const agent = (await this.claude.agents(profile.configDir)).find((row) => row.id === job);
        if (agent?.sessionId) return agent.sessionId;
      } catch (error) {
        failure = error;
      }
      if (this.now() >= deadline) throw failure ?? new SessionTimeout(job);
      await this.deps.delay(POLL_INTERVAL);
    }
  }

  async trimLog(id: string): Promise<void> {
    const path = personaLogPath(this.options.logDir, id);
    try {
      if ((await stat(path)).size > MAX_LOG_BYTES) await truncate(path, 0);
    } catch {
      // まだログがない
    }
  }
}

/** 人格のセッションが、プロファイルの設定に許可がなくても確かめずに使える den のスキルとツール（`--allowedTools`）。 */
export const DEN_ALLOWED = ["Skill(den:oyasumi)", "Skill(den:hikitsugi)", "Skill(den:nap)", "mcp__plugin_den_den__*"];

/** ひと眠りで起こすセッションに、その回の日記だけを確かめずに読ませる許可（`--allowedTools`）。`file` は絶対パス。規則では `//` で始まる。 */
export function diaryReadRule(file: string): string {
  return `Read(/${file})`;
}

/** 担当を増やすとき、引き継ぎ元に日記を頼むお知らせの文（`prompts/split-ask.md`）。`name` は増やす担当の名前、`key` は受け取り番号（増やす担当の id）。 */
export function splitAskText(name: string, key: string): string {
  return fillPrompt(splitAskTemplate, { name, key });
}

/** 引き継ぎ元の日記から始める担当への最初の指示（`prompts/split.md`）。`from` は引き継ぎ元のセッションの名前、`diary` は日記の絶対パス。 */
export function splitPrompt(name: string, from: string, diary: string): string {
  return fillPrompt(splitTemplate, { name, from, diary });
}

/** `split` の引き継ぎ元（`from`）。省くか null か空文字なら、なし（null）。 */
export function splitFrom(args: Record<string, unknown>): string | null {
  const from = args.from;
  if (from === undefined || from === null || from === "") return null;
  if (typeof from !== "string") throw new DenError("invalid", "from は人格の id か null です");
  return from;
}

/** 日記を待つ増やしの、外に見せる形（`daemon.splits` と `split` の返事）。 */
function splitWaitOf({ id, repo, name, group, from, from_name, asked_at }: SplitWait): SplitWait {
  return { id, repo, name, group, from, from_name, asked_at };
}

/** おいとました担当の、答えを待つ質問を取り下げる理由。 */
export const RETIRED_REASON = "おいとましたため";

/** 起動したバックグラウンドセッションが、`claude agents` に見えないまま時間切れになった（`waitForSession`）。 */
class SessionTimeout extends DenError {
  constructor(job: string) {
    super("claude_failed", `セッションが見つかりません: ${job}`);
  }
}

/** 担当の id の末尾に付ける、英小文字と数字の 5 字。 */
function randomSuffix(): string {
  const chars = "abcdefghijklmnopqrstuvwxyz0123456789";
  const bytes = crypto.getRandomValues(new Uint8Array(5));
  return [...bytes].map((byte) => chars[byte % chars.length]).join("");
}
