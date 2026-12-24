// ひと眠りの処理。ひと眠りの依頼（自動と、コンソールから）、日記の保存、新しいセッションへの入れ替え、日記のファイル。
// セッションの起動と停止は `PowerDesk`、お知らせの送信待ちは `NoticeQueue`、マージ権は `MergeRights`、人格の状態は `PersonaDesk`、セッションの引き継ぎは `TranscriptDesk` に任せる。

import { chmod, mkdir, rm, stat } from "node:fs/promises";
import { join, resolve } from "node:path";
import morningText from "../../prompts/morning.md" with { type: "text" };
import oyasumiText from "../../prompts/oyasumi.md" with { type: "text" };
import { trimHandoffs } from "../config/canon.ts";
import { type Agent, sessionUrl } from "../claude/claude.ts";
import { IMPORTANT } from "../state/core.ts";
import { DenError } from "../state/errors.ts";
import { TRUSTED } from "./event-desk.ts";
import { writeAtomic } from "../config/fs-util.ts";
import { localDay } from "../config/liaison.ts";
import { findLastUserInput, readFirstTimestamp } from "../transcript/logs.ts";
import type { ManagerOptions } from "../manager-options.ts";
import type { PersonaDesk, PersonaStatus } from "./persona-desk.ts";
import type { PowerDesk } from "./power-desk.ts";
import { groupLabel } from "../config/profile.ts";
import { fillPrompt } from "../config/prompts.ts";
import { type WorkingCache, workingOf } from "../state/queues.ts";
import { plainName, type Repo } from "../config/repos.ts";
import type { State } from "../state/state.ts";
import { forgetNap, type PersonaRecord } from "../state/store.ts";
import { isSupport, SUPPORT_MORNING, supportDenCommand, supportWakePrompt } from "../config/support.ts";
import type { TranscriptDesk } from "./transcript-desk.ts";
import { freshMark } from "../transcript/transcript-read.ts";
import { ensureTrusted } from "../config/trust.ts";

/** 自動のひと眠りの条件の、動きのない長さ。最終活動からこれだけたっていれば頼む。 */
const NAP_IDLE_MS = 2 * 60 * 60_000;
/** その日（den の手元の日付）のこの時を過ぎたら、ひと眠りが済んでいない人格がいても、その日の設定をコミットする。 */
export const CANON_DEADLINE_HOUR = 2;

/** 人格がひと眠りを持ちかけてよい時刻。`from` 時から `to` 時の前まで（den の手元の時刻）。`from` が `to` より大きければ日をまたぐ。 */
export type NapHours = { from: number; to: number };

/** ひと眠りで読ませる日記。`file` は手元の日記、`canonFile` は設定の `handoffs/<id>.md`（書けなければ null）。 */
type SavedDiary = { file: string; body: string; canonFile: string | null };

export type NapDeskDeps = {
  state: State;
  power: PowerDesk;
  options: Pick<ManagerOptions, "logDir" | "handoffDir" | "canon" | "support" | "liaison">;
  personas: PersonaDesk;
  transcripts: TranscriptDesk;
};

export class NapDesk {
  private readonly now: () => number;
  private readonly power: PowerDesk;
  private readonly options: NapDeskDeps["options"];
  private readonly personas: PersonaDesk;

  constructor(private readonly deps: NapDeskDeps) {
    this.now = deps.state.core.now;
    this.power = deps.power;
    this.options = deps.options;
    this.personas = deps.personas;
  }

  /**
   * コンソールの「ひと眠り」（`ask_nap`）。オンラインの人格に、自動のひと眠りと同じ文（`NAP_TEXT`）を連絡係で送る。人格は作業の切れ目で /den:oyasumi する。`id` は人格の id か `owner/repo`（そのメイン）。
   * 自動のひと眠りの条件（日をまたいだ、動きがない、対応中の issue がない）は見ない（対応中でも頼む）。届ける直前には、頼んだときと同じセッションかだけを見直す（ひと眠りした後なら捨てる）。
   * 記録「おやすみなさいの声をかけた」は、自動のひと眠りと同じく、届けたときに残す。届けたら、そのセッションのひと眠りを受け付ける。
   * まだ届けていない同じセッションへの依頼があれば重ねない。まだ届けていない自動の依頼は、コンソールの依頼に置き換える。
   * オンラインでない人格（オフライン、接続中、エラー、まだセッションがない）と、緊急停止中のリポジトリの人格は `conflict`。連絡係を持たない den（`DEN_LIAISON=false`）では `unavailable`。
   */
  async askNap(id: string): Promise<{ id: string; name: string }> {
    if (!this.options.liaison) throw new DenError("unavailable", "連絡係を起動しない設定（DEN_LIAISON=false）なので、ひと眠りを頼めません");
    // 状態を確かめている間に自動の声かけが届いたら重ねないよう、頼んだ時刻は始めに取る
    const pressed = this.now();
    const [record, repo] = await this.deps.state.core.resolve(id);
    const name = plainName(repo, record.role);
    if (this.deps.state.stops.has(repo.fullName)) throw new DenError("conflict", `${repo.name} は緊急停止中なので、ひと眠りを頼めません`);
    const byJob = await this.personas.agentsOf([record]);
    // `/clear` で替わったばかりなら、引き継いでから新しいセッションに頼む（前のセッションに頼むと、引き継いだときに捨てる）
    if (this.personas.clearedSession(record, byJob) !== null) await this.deps.transcripts.adoptNow(record.id);
    const { state } = await this.personas.liveState(record, byJob);
    const sessionId = record.sessionId;
    if (state !== "online" || !sessionId) throw new DenError("conflict", `${name} はオンラインではないので、ひと眠りを頼めません`);
    await this.deps.state.noticeQueue.queueNap(record, sessionId, pressed);
    this.deps.state.core.changes.notify();
    return { id: record.id, name };
  }

  /**
   * コンソールの「ひと眠り（全員）」（`ask_nap_all`）。サポートを含む全人格に、`ask_nap` と同じひと眠りの依頼を出す。
   * オンラインと接続中の人格には今すぐ頼む（接続中なら、接続し終わってから届く）。セッションのあるオフラインの人格には依頼を取っておき（`napHeld`。`personas.json` に保存し、den を起動し直しても残る）、
   * 次に手でオンにするか自動復帰で同じセッションを再開したときに頼む。取っておいた印は連絡係が届けたときに外すので、積んだ依頼が届く前に捨てられても（オフにした、会議が終わった）、次にオンにしたときにまた積む。
   * エラーの人格と、セッションのない人格と、緊急停止中のリポジトリの人格には頼まない。
   * `now` は今すぐ頼んだ数、`later` は取っておいた数。連絡係を持たない den では `unavailable`。
   */
  async askNapAll(): Promise<{ now: number; later: number }> {
    if (!this.options.liaison) throw new DenError("unavailable", "連絡係を起動しない設定（DEN_LIAISON=false）なので、ひと眠りを頼めません");
    const pressed = this.now();
    const { asks, later } = await this.deps.state.core.locked(async () => {
      const entries = this.deps.state.core.records(await this.deps.state.core.availableRepos());
      const byJob = await this.personas.agentsOf(entries.map(([record]) => record));
      for (const [record, repo] of entries) await this.deps.transcripts.adoptSession(record, repo, byJob);
      const asks: Array<[PersonaRecord, string]> = [];
      let later = 0;
      let changed = false;
      for (const [record, repo] of entries) {
        const sessionId = record.sessionId;
        if (!sessionId || this.deps.state.stops.has(repo.fullName)) continue;
        const { state } = await this.personas.liveState(record, byJob);
        // 今すぐ頼む人格に前から取っておいた依頼（会議でオンにしている間など）があれば、そのまま残す（届けたときに外す）
        if (state === "online" || state === "starting") asks.push([record, sessionId]);
        else if (state === "offline") {
          later++;
          if (record.napHeld === undefined) {
            record.napHeld = pressed;
            changed = true;
          }
        }
      }
      if (changed) await this.deps.state.core.store.save();
      return { asks, later };
    });
    for (const [record, sessionId] of asks) await this.deps.state.noticeQueue.queueNap(record, sessionId, pressed);
    this.deps.state.core.changes.notify();
    return { now: asks.length, later };
  }

  /**
   * 日記を保存する（`den diary`）。手元の `<id>-<日時>.md` に書き、設定の `handoffs/<id>.md` を上書きする（`saveDiary`）。
   * 保存するときに、ひと眠りのきっかけ（`napTrigger`）を決めて日記と一緒に持つ。きっかけがなければ（利用者の /den:oyasumi も den の声かけもない）、
   * 保存はするが、ひと眠りには使えないマーク（`trigger: null`、返事の `usable: false`）にする。
   * ひと眠り（`oyasumi`）は、使えるマークの日記なら、直近の入力を確かめ直さずに使う（保存とひと眠りの間に、ほかのセッションからのメッセージなどが入っても断らない）。
   */
  diary(id: string, text: string, split?: string, session?: string): Promise<{ id: string; file: string; canon_file: string | null; usable: boolean; split?: string }> {
    return this.deps.state.core.locked(async () => {
      const [record, repo] = await this.deps.state.core.resolve(id);
      // セッションを名乗らない依頼（den のコマンド）でも、`/clear` の後のセッションのものとして扱う
      if (session === undefined) await this.deps.transcripts.adoptCurrent(record, repo);
      sameSession(record, session);
      if (!text.trim()) throw new DenError("invalid", "日記が空です");
      if (!record.sessionId) throw new DenError("invalid", "まだセッションがありません");
      if (split !== undefined) return this.power.splitDiary(record, split, (id) => this.writeLocalDiary(id, text));
      const trigger = await this.napTrigger(record, repo);
      const saved = await this.saveDiary(record, text);
      const at = this.now();
      // きっかけの時刻が分からなければ、保存した時刻をきっかけとする（きっかけは保存より前にあった）
      record.diary = { sessionId: record.sessionId, file: saved.file, at, trigger: trigger === "none" ? null : (trigger ?? at) };
      await this.deps.state.core.persist(record);
      this.deps.state.core.addEvent(record, "den", trigger === "none" ? "日記を保存した（den のひと眠りの通知も、利用者の /den:oyasumi もないので、ひと眠りには使えない）" : "日記を保存した");
      return { id: record.id, file: saved.file, canon_file: saved.canonFile, usable: trigger !== "none" };
    });
  }

  /**
   * 今のひと眠りのきっかけの時刻。直近の利用者の入力が /den:oyasumi ならその入力の時刻（残っている声かけより優先する）、
   * そうでなく den の声かけが生きていれば届けた時刻。時刻が分からなければ null。どちらでもなければ `"none"`（ひと眠りは受け付けない）。
   */
  private async napTrigger(record: PersonaRecord, repo: Repo): Promise<number | null | "none"> {
    if (!record.sessionId) return "none";
    const input = await findLastUserInput(this.personas.transcriptOf(record, repo, record.sessionId));
    if (isOyasumiCommand(input?.text ?? null)) return input!.at;
    if (record.napDelivered === record.sessionId) return record.napDeliveredAt ?? null;
    return "none";
  }

  /**
   * ひと眠り。保存した日記を新しいセッションに読ませ、記録の `session_id` を替えて、前のセッションを止める。
   * 新しいセッションは、日記の `## 人柄` に沿って振る舞う。
   * `id`、担当の名前、コンソールは保つ。前のセッションは止めて残し、den の記録からは外す。
   * メインは `repos.json` の既定のプロファイルに移る。担当は今のプロファイルのまま。
   * 前のセッション自身が頼むので、前のセッションは新しいセッションを記録した後で、前のプロファイルで止める。止めると頼んだ側の応答は届かない。
   * `text` を省くと、保存した日記で起こす。使うのは、今のセッションで保存し、保存したときにきっかけ（`diary` の `napTrigger`）があった最新の日記で、
   * そのときは直近の入力を確かめ直さない。なければ、受け付ける場合のルールを今確かめ、サポートは設定の `handoffs/_support.md` に、そのきっかけより後に
   * 自分で書いた日記を使う。どれもなければ断る。ひと眠りに失敗して日記を外した時刻（`diaryAfter`）より前の日記は使わない。
   * 本文の `text` も受け付ける。`text` があれば、それを日記として保存してから眠る。
   * ひと眠りできなければ（断ったときも）、保存した日記を外し、外した時刻を `diaryAfter` に持つ（古い日記で起きないように、次は書き直してから頼む）。
   */
  oyasumi(id: string, text?: string, session?: string): Promise<PersonaStatus> {
    return this.deps.state.core.locked(async () => {
      const [record, repo] = await this.deps.state.core.resolve(id);
      if (session === undefined) await this.deps.transcripts.adoptCurrent(record, repo);
      // セッションが替わっていたら、日記を外さずに断る（今のセッションの日記には触らない）
      sameSession(record, session);
      // 新しいセッションは作業の続きから始めるので、緊急停止中は眠らせない。日記は残す
      this.deps.state.stops.requireRunning(repo, "ひと眠りできません");
      try {
        return await this.napOn(record, repo, text);
      } catch (error) {
        // 新しいセッションに替えた後の失敗（前のセッションを止められないなど）でも、これより前の日記は使わないので害はない
        delete record.diary;
        record.diaryAfter = this.now();
        await this.deps.state.core.persist(record).catch((saveError: unknown) => console.error(`handoffs: ${record.id}: 保存した日記を削除したことを保存できません:`, saveError));
        throw error;
      }
    });
  }

  /** `oyasumi` の内容（ロックの中で呼ぶ）。 */
  private async napOn(record: PersonaRecord, repo: Repo, text: string | undefined): Promise<PersonaStatus> {
    if (text !== undefined && !text.trim()) throw new DenError("invalid", "引き継ぎが空です");
    if (!record.sessionId || !record.jobId) throw new DenError("invalid", "まだセッションがありません。ひと眠りではなく turn_on でオンにしてください");
    const { napping, starting } = this.personas;
    // 書き込み・指示の文・読む許可で同じ絶対パスを使う
    const { file, body, canonFile } = await this.napDiary(record, repo, text);
    const group = record.role === null ? repo.group : record.group;
    const profile = this.personas.profileOfGroup(group);
    const memoryDir = await this.power.memoryDir(repo, profile);
    const diary = isSupport(repo) ? await supportDiary(repo.path, canonFile, file, body, memoryDir) : file;
    const supportOptions = await this.power.supportStart(repo, profile, memoryDir);
    if (await ensureTrusted(profile.config, repo.path)) this.deps.state.core.addEvent(record, "den", TRUSTED);
    await mkdir(this.options.logDir, { recursive: true, mode: 0o700 });
    await this.power.trimLog(record.id);

    // 枠は数えない。前のセッションをすぐ止めるので、オンラインの数は変わらない
    const previous = { sessionId: record.sessionId, jobId: record.jobId, group: record.group };
    // 前のセッションの記録（リンクと始めた時刻）。止める前に、前のバックグラウンドセッションの bridge のセッションを読む
    // 始めた時刻は記録のもの。記録になければトランスクリプトの最初の時刻
    const [bridge, startedAt] = await Promise.all([
      this.personas.bridgeOf(record),
      record.sessionAt ?? readFirstTimestamp(this.personas.transcriptOf(record, repo, previous.sessionId)),
    ]);
    const previousUrl = sessionUrl(bridge);
    // 指示の文（md の書き損じで作れなければ投げる）は、接続中にする前に作る
    // 指示はシステムプロンプトで渡し、チャットはあいさつから始める
    const prompts = isSupport(repo)
      ? { appendSystemPrompt: supportWakePrompt(diary, previousUrl, supportDenCommand(this.options.support?.denCommands)), prompt: SUPPORT_MORNING }
      : { appendSystemPrompt: oyasumiPrompt(diary), prompt: morningPrompt(previousUrl) };
    // 前のセッションも同じデバッグログにハートビートを書くので、新しいセッションに替えて前のセッションを止めるまでは、起動の終わりとみなさない
    napping.add(record.id);
    this.personas.markStarting(record.id);
    let started = false;
    try {
      // セッションが見えるまでは、記録のバックグラウンドセッションとプロファイルを前のままにする（失敗したら、前のセッションを記録に残す）
      const { job, sessionId } = await this.power.startSession(repo, record, profile, diary, { memoryDir, ...supportOptions, ...prompts }, (reason) =>
        this.deps.state.core.addEvent(record, "den", `ひと眠りの${reason}`, ["den", "alert"]),
      );
      record.jobId = job;
      record.group = group;
      record.sessionId = sessionId;
      record.sessionAt = this.now();
      record.transcript = freshMark(record.sessionId);
      started = true;
      // 前のセッションに頼んだひと眠りは、まだ届けていなければ捨てる
      this.deps.state.noticeQueue.drop("nap", record.id);
      forgetNap(record);
      this.deps.state.core.addEvent(record, "den", `ひと眠りした（前のセッション ${previous.sessionId.slice(0, 8)}）`, IMPORTANT, this.now(), previousUrl);
      if (group !== previous.group) this.deps.state.core.addEvent(record, "den", `プロファイルを ${groupLabel(previous.group)} から ${groupLabel(group)} に移した`);
      this.deps.state.mergeRights.resetAll(record, "ひと眠りのため");
      await this.deps.state.core.persist(record);

      // 新しいセッションを保存したら、前のセッションは den の記録から外れるので、止められなくても前のセッションの記録に残す
      try {
        await this.power.stopJob(previous.group, previous.jobId);
      } finally {
        try {
          this.deps.state.core.events.addSession(record.id, { session_id: previous.sessionId, url: previousUrl, started_at: startedAt, ended_at: this.now() });
        } catch (error) {
          // 記録を残せなくても、ひと眠りは済ませる
          console.error(`sessions: ${record.id}: 前のセッションを記録できません:`, error);
        }
      }
    } finally {
      napping.delete(record.id);
      // 新しいセッションに替えたら、ここから後のハートビートで起動の終わりを見る。替えられなければ接続中にしない
      if (!started) starting.delete(record.id);
      else if (starting.has(record.id)) starting.set(record.id, this.now());
    }
    return this.personas.status(record.id);
  }

  /**
   * 自動のひと眠り。オンラインの人格のうち、今のセッションを始めた日から日をまたぎ、最終活動（再開した時刻も数える。`napLast`）から `NAP_IDLE_MS` たち、対応中の issue がない人格に、連絡係でひと眠りを頼む。ロックの中から呼ぶ。
   * 同じセッションには 1 日に 1 回だけ頼む（ひと眠りしないまま次の日をまたいだら、もう一度頼む）。連絡係を持たない den では頼まない。
   * 会議中（`meeting` が `running`）は頼まない。会議の期日が来ていれば（`due`）頼まずに、条件のそろった人格がいれば true を返す（会議を開き、ひと眠りは会議の後にする）。
   */
  async askNaps(entries: Array<[PersonaRecord, Repo]>, byJob: Map<string, Agent>, working: WorkingCache, meeting: "running" | "due" | null = null): Promise<boolean> {
    if (!this.options.liaison) return false;
    let wanted = false;
    const now = this.now();
    const today = localDay(now);
    let dirty = false;
    const asked: Array<{ record: PersonaRecord; before: PersonaRecord["napAsked"] }> = [];
    for (const [record, repo] of entries) {
      if (!record.sessionId) continue;
      // 始めた時刻を持たない（フィールドを足す前に始めた）セッションは、初めて見たときに、トランスクリプトの最初の時刻（取れなければ今）を書く
      if (record.sessionAt === undefined) {
        record.sessionAt = (await readFirstTimestamp(this.personas.transcriptOf(record, repo, record.sessionId))) ?? now;
        dirty = true;
      }
      // 安い確かめを先にする。今日もう頼んだ人格は、ハートビートと対応中を読まない（プロセスがなければ依頼は捨てる）
      if (record.napAsked?.sessionId === record.sessionId && record.napAsked.day === today) {
        if (this.personas.processOf(record, byJob) === null) this.deps.state.noticeQueue.drop("nap", record.id);
        continue;
      }
      const wait = await this.napWait(record, repo, byJob, working, today);
      // オフラインの人格への依頼は捨てる
      if (wait.wait === "offline") this.deps.state.noticeQueue.drop("nap", record.id);
      if (wait.wait !== "waits" || now - wait.last < NAP_IDLE_MS) continue;
      if (meeting !== null) {
        if (meeting === "due") wanted = true;
        continue;
      }
      asked.push({ record, before: record.napAsked });
      record.napAsked = { sessionId: record.sessionId, day: today };
      dirty = true;
    }
    if (!dirty) return wanted;
    try {
      await this.deps.state.core.store.save();
    } catch (error) {
      // 覚えられなければ頼まない（den を起動し直したときに重ねて頼まない）
      console.error("nap: 頼んだことを保存できません:", error);
      for (const { record, before } of asked) record.napAsked = before;
      return wanted;
    }
    for (const { record } of asked) this.deps.state.noticeQueue.askAutoNap(record.id);
    if (asked.length > 0) this.deps.state.core.changes.notify();
    return wanted;
  }

  /** 見回りを待たずに、自動のひと眠りを頼む（期日の来た会議を開けなかったとき）。会議の期日は見ない。 */
  askNapsNow(): Promise<void> {
    return this.deps.state.core.locked(async () => {
      const entries = this.deps.state.core.records(await this.deps.state.core.availableRepos());
      const byJob = await this.personas.agentsOf(entries.map(([record]) => record));
      await this.askNaps(entries, byJob, new Map(), null);
    }, false);
  }

  /**
   * 人格が、その日の自動のひと眠りを待っているか。`waits` は、オンライン（接続中でない）で、今のセッションを前の日までに始め、対応中の issue がなく、最終活動を読める。`last` は、最終活動と今のセッションを再開した時刻の遅いほう（`napLast`）。
   * `offline` はプロセスがないかオフライン、`skip` はそのほか（緊急停止中、セッションがない、今日始めた、接続中、対応中の issue がある、対応中を読めない、最終活動を読めない）。
   * 最終活動を読めない人格には頼まないので、待たない。
   * 自動のひと眠りの依頼（`askNaps`）と、設定のコミットの頃合い（`napsSettled`）で同じ判定を使う。`working` は見回りの中で使い回す対応中の控え。
   */
  private async napWait(record: PersonaRecord, repo: Repo, byJob: Map<string, Agent>, working: WorkingCache, today: string): Promise<{ wait: "waits"; last: number } | { wait: "offline" | "skip" }> {
    // 起きた人格は作業の続きから始めるので、緊急停止中は眠らせない
    if (!record.sessionId || this.deps.state.stops.has(repo.fullName)) return { wait: "skip" };
    if (this.personas.processOf(record, byJob) === null) return { wait: "offline" };
    // 安い確かめを先にする。ハートビート、対応中、最終活動は、まだ候補のときだけ読む
    if (record.sessionAt === undefined || localDay(record.sessionAt) === today) return { wait: "skip" };
    const { state } = await this.personas.liveState(record, byJob);
    if (state === "offline") return { wait: "offline" };
    if (state === "starting") return { wait: "skip" };
    const busy = workingOf(this.deps.state.working, repo, working);
    if (busy === null || busy.has(record.id)) return { wait: "skip" };
    const last = await this.napLast(record, repo);
    return last === null ? { wait: "skip" } : { wait: "waits", last };
  }

  /** 自動のひと眠りで見る最終活動。最終活動（`lastActive`）と、今のセッションを再開した時刻の遅いほう。最終活動を読めなければ null。 */
  async napLast(record: PersonaRecord, repo: Repo): Promise<number | null> {
    const last = await this.personas.lastActive(record, repo);
    if (last === null) return null;
    const resumed = record.resumed?.sessionId === record.sessionId ? record.resumed.at : null;
    return resumed === null ? last : Math.max(last, resumed);
  }

  /**
   * 人格たちのその日のひと眠りが済んだか。自動のひと眠りを待つ人格（`napWait`）がいなければ済んだとする。
   * 連絡係を持たない den（自動のひと眠りを頼まない）と、`CANON_DEADLINE_HOUR` 時を過ぎたら待たない。ロックの中で、`askNaps` の後に呼ぶ。
   */
  async napsSettled(entries: Array<[PersonaRecord, Repo]>, byJob: Map<string, Agent>, working: WorkingCache): Promise<boolean> {
    const now = this.now();
    if (!this.options.liaison || new Date(now).getHours() >= CANON_DEADLINE_HOUR) return true;
    const today = localDay(now);
    for (const [record, repo] of entries) {
      if ((await this.napWait(record, repo, byJob, working, today)).wait === "waits") return false;
    }
    return true;
  }

  /**
   * 自動のひと眠りの条件（今のセッションを始めた日から日をまたいだ、最終活動（`napLast`）から `NAP_IDLE_MS` たった、対応中の issue がない）がそろったか。
   * `working` は、リポジトリごとに 1 回だけ読む対応中の控え（`workingOf`）。対応中を読めなければ、そろっていないとする。
   */
  async napDue(record: PersonaRecord, repo: Repo, working: WorkingCache, now: number): Promise<boolean> {
    if (!record.sessionId || this.deps.state.stops.has(repo.fullName)) return false;
    if (localDay(record.sessionAt ?? now) === localDay(now)) return false;
    const last = await this.napLast(record, repo);
    if (last === null || now - last < NAP_IDLE_MS) return false;
    const busy = workingOf(this.deps.state.working, repo, working);
    return busy !== null && !busy.has(record.id);
  }

  /**
   * 日記 `text` を手元の `<id>-<日時>.md`（`0600`）に書き、設定の `handoffs/<id>.md` を上書きする。手元の日時付きの日記は人格ごとに新しい `HANDOFF_KEEP` 本まで。
   * 古い日記を消せなくても、設定に書けなくても止めない（ログに出す）。設定に書けなければ `canonFile` は `written`（人格が設定に書いた引き継ぎ。なければ null）。
   */
  private async saveDiary(record: PersonaRecord, text: string, written: string | null = null): Promise<SavedDiary> {
    const body = withNewline(text);
    const file = await this.writeLocalDiary(record.id, body);
    // 人格が設定に書いた引き継ぎを使うときは、den が書き直せなくても、人格が書いたものがそこにある
    return { file, body, canonFile: (await this.writeCanonDiary(record, body)) ?? written };
  }

  /** 日記 `text` を手元の `<id>-<日時>.md`（`0600`）にだけ書き、そのパス（絶対パス）を返す。手元の日時付きの日記は人格ごとに新しい `HANDOFF_KEEP` 本まで。 */
  private async writeLocalDiary(id: string, text: string): Promise<string> {
    const handoffDir = resolve(this.options.handoffDir);
    await mkdir(handoffDir, { recursive: true, mode: 0o700 });
    const file = `${handoffDir}/${id}-${stamp(this.now())}.md`;
    await Bun.write(file, withNewline(text));
    await chmod(file, 0o600);
    await trimHandoffs(handoffDir, id).catch((error: unknown) => console.error(`handoffs: ${id}: 古い日記を消せません:`, error));
    return file;
  }

  /** 設定の `handoffs/<id>.md` を日記 `body` で上書きする。設定がないか書けなければ null（書けなければログに出す）。 */
  private async writeCanonDiary(record: PersonaRecord, body: string): Promise<string | null> {
    return (
      (await this.options.canon?.writeHandoff(record.id, body).catch((error: unknown) => {
        console.error(`canon: ${record.id}: 日記を書けません:`, error);
        return null;
      })) ?? null
    );
  }

  /** 受け付ける場合のルール（den の声かけか、利用者の /den:oyasumi）を今確かめ、きっかけの時刻（分からなければ null）を返す。どちらもなければ断り、記録に残す。 */
  private async allowNap(record: PersonaRecord, repo: Repo): Promise<number | null> {
    const trigger = await this.napTrigger(record, repo);
    if (trigger !== "none") return trigger;
    this.deps.state.core.addEvent(record, "den", "ひと眠りを拒否した（den のひと眠りの通知も、利用者の /den:oyasumi もない）", ["den", "alert"]);
    throw new DenError("forbidden", OYASUMI_REFUSED);
  }

  /**
   * ひと眠りで読ませる日記（`oyasumi` の `text` の形ごと）。本文の `text` は、受け付ける場合のルールを今確かめてから保存する。
   * 本文なしは、保存した日記（`usableDiary`）があればルールを確かめ直さずに使い、なければルールを確かめてから、サポートは設定に書いた日記（`writtenDiary`）を探す。
   * サポートは、保存した日記より後に設定に書き直した日記があれば、そちらを使う（内容が同じなら保存した日記）。設定に書いた日記を使うときは、`saveDiary` で手元にも保存する。
   */
  private async napDiary(record: PersonaRecord, repo: Repo, text: string | undefined): Promise<SavedDiary> {
    if (text !== undefined) {
      await this.allowNap(record, repo);
      return this.saveDiary(record, text);
    }
    const saved = await this.usableDiary(record);
    const written = await this.writtenDiary(record, repo, saved ? saved.mtime : await this.allowNap(record, repo));
    if (written && withNewline(written.text) !== saved?.body) return this.saveDiary(record, written.text, written.file);
    if (saved) {
      // 設定の handoffs/<id>.md は保存した日記と同じものにする（保存のときに書けなかったかもしれない）
      return { file: saved.file, body: saved.body, canonFile: written ? written.file : await this.writeCanonDiary(record, saved.body) };
    }
    const how = isSupport(repo) && this.options.canon ? ` den diary で保存するか、${resolve(this.options.canon.handoffFile(record.id))} に書いて` : " den diary で保存して";
    throw new DenError("invalid", `このひと眠りを頼まれた後に保存した日記がありません。日記を${how}から、ひと眠りしてください`);
  }

  /**
   * ひと眠りに使える、保存した日記（`record.diary`）。今のセッションで保存し、保存したときにきっかけがあり（`trigger`）、きっかけより後で、
   * ひと眠りに失敗して外した時刻（`diaryAfter`）より後に保存した、空でないもの。なければ null。`mtime` は手元の日記の更新時刻。
   */
  private async usableDiary(record: PersonaRecord): Promise<{ file: string; body: string; mtime: number } | null> {
    const diary = record.diary;
    if (!diary || diary.sessionId !== record.sessionId || diary.trigger === null || diary.at < diary.trigger) return null;
    if (record.diaryAfter !== undefined && diary.at <= record.diaryAfter) return null;
    const info = await stat(diary.file).catch(() => null);
    const body = info?.isFile() ? await Bun.file(diary.file).text().catch(() => "") : "";
    return body.trim() ? { file: diary.file, body, mtime: info!.mtimeMs } : null;
  }

  /**
   * サポートが今のセッションで設定の `handoffs/_support.md` に、`since` より後（と、ひと眠りに失敗して外した時刻 `diaryAfter` より後）に書いた日記。
   * サポートでない、設定がない、`since` が分からない（null）、書いていない・空、今のセッションを始める前に書かれたもの（前のひと眠りの日記）なら null。
   * 今のセッションを始めた時刻は記録の `sessionAt`、なければトランスクリプトの最初の時刻。どちらもなければ確かめられないので null。
   * 人格が Write で書いたファイルは 0644 のことがあるので、読んだらすぐ（使わないときも）0600 にする。
   */
  private async writtenDiary(record: PersonaRecord, repo: Repo, since: number | null): Promise<{ file: string; text: string } | null> {
    if (!isSupport(repo) || !this.options.canon || since === null) return null;
    const file = resolve(this.options.canon.handoffFile(record.id));
    const info = await stat(file).catch(() => null);
    if (!info?.isFile()) return null;
    const text = await Bun.file(file).text().catch(() => "");
    await chmod(file, 0o600).catch((error: unknown) => console.error(`handoffs: ${record.id}: 日記の権限を 0600 にできません:`, error));
    if (!text.trim() || !record.sessionId) return null;
    const started = record.sessionAt ?? (await readFirstTimestamp(this.personas.transcriptOf(record, repo, record.sessionId)).catch(() => null));
    if (started === null || info.mtimeMs < Math.max(started, since)) return null;
    return record.diaryAfter !== undefined && info.mtimeMs <= record.diaryAfter ? null : { file, text };
  }
}

/** 設定に日記を書けなかったとき、サポートに読ませるその回の日記の写しの名前。サポートのメモリの場所に置く。 */
export const SUPPORT_DIARY = "oyasumi-diary.md";

/**
 * ひと眠りでサポートに読ませる日記。サポートは作業ディレクトリ `dir` の外を読めない（Claude の設定で絞る）ので、作業ディレクトリ（設定）の中の日記 `canonFile` を読ませる。
 * 設定に書けなかったら、その回の日記 1 本だけをメモリの場所（`memoryDir`）の `SUPPORT_DIARY` に写して読ませる（ほかの人格の日記は読ませない）。
 * 設定に書けたら、前に写した日記は消す。写せなければ、手元の日記 `local` を返す（ログに出す）。
 */
async function supportDiary(dir: string, canonFile: string | null, local: string, body: string, memoryDir: string | undefined): Promise<string> {
  const inside = (path: string) => resolve(path).startsWith(`${resolve(dir)}/`);
  const copy = memoryDir ? join(resolve(memoryDir), SUPPORT_DIARY) : null;
  if (canonFile !== null && inside(canonFile)) {
    if (copy) await rm(copy, { force: true }).catch((error: unknown) => console.error("handoffs: 前に写した日記を消せません:", error));
    return canonFile;
  }
  if (copy && inside(copy)) {
    try {
      await writeAtomic(copy, body, 0o600);
      return copy;
    } catch (error) {
      console.error("handoffs: サポートの日記をメモリの場所に写せません:", error);
    }
  }
  console.error(`handoffs: サポートが読める場所に日記を置けないので、ローカルの日記を読ませます: ${local}`);
  return local;
}

/**
 * ひと眠りした新しいセッションへの指示（システムプロンプトに足す。`prompts/oyasumi.md`）。会話の始まりに日記を読ませ、最初のメッセージがあいさつのときだけ、日記の作業の続きから始めさせる。
 * システムプロンプトは再開・コンテキストの圧縮・`/clear` の後も残るので、それ以外では、日記から人柄と経緯だけを引き継がせ、書かれた作業は始めさせない（日記は `/clear` の前の会話より古く、もう済んだ作業が書かれていることがある）。
 */
export function oyasumiPrompt(file: string): string {
  return fillPrompt(oyasumiText, { diary: file });
}

/** ひと眠りした新しいセッションのチャットの最初に送るあいさつ（`prompts/morning.md`）。前のセッションの URL があれば、上にリンクの行を添える。 */
export function morningPrompt(previousUrl: string | null): string {
  return fillPrompt(morningText, { previousUrl });
}

/** `DEN_NAP_HOURS` を読む。`<始めの時>-<終わりの時>`（0〜24 の整数）。空かなければ終日（null）。読めなければログに出して終日。始めと終わりが同じなら終日。 */
export function napHours(value: string | undefined): NapHours | null {
  const text = value?.trim() ?? "";
  if (!text) return null;
  const match = /^(\d{1,2})\s*-\s*(\d{1,2})$/.exec(text);
  const from = match ? Number(match[1]) : NaN;
  const to = match ? Number(match[2]) : NaN;
  if (!(from >= 0 && from <= 24 && to >= 0 && to <= 24)) {
    console.error(`den: DEN_NAP_HOURS を読めないので終日にします: ${text}`);
    return null;
  }
  return from % 24 === to % 24 ? null : { from: from % 24, to: to % 24 };
}

export function napLabel(hours: NapHours | null): string | null {
  return hours === null ? null : `${hours.from}-${hours.to}`;
}

/** `at` に、人格がひと眠りを持ちかけてよいか。 */
export function napOffer(hours: NapHours | null, at: number): boolean {
  if (hours === null) return true;
  const hour = new Date(at).getHours();
  return hours.from < hours.to ? hour >= hours.from && hour < hours.to : hour >= hours.from || hour < hours.to;
}

/** ひと眠りを断るときの理由。 */
export const OYASUMI_REFUSED = "ひと眠りは、den のひと眠りの通知か、利用者の /den:oyasumi で行います";

/**
 * 利用者の入力が、Claude Code が記録するスラッシュコマンド `/den:oyasumi` の形か（`<command-name>/den:oyasumi</command-name>`）。
 */
export function isOyasumiCommand(input: string | null): boolean {
  return input !== null && /<command-name>\s*\/den:oyasumi\s*<\/command-name>/.test(input);
}

/** 日記の末尾を改行 1 つでそろえる（末尾に改行がなければ足す）。 */
function withNewline(text: string): string {
  return text.endsWith("\n") ? text : `${text}\n`;
}

/** 引き継ぎのファイル名に使う日時（ローカル時刻、YYYYMMDD-HHMMSS）。 */
function stamp(at: number): string {
  const d = new Date(at);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
}

/** スキルのエンドポイント（ツール `save_diary`・`POST /oyasumi`）で引いた人格が、ロックの中でもそのセッションのままか。替わっていれば `conflict`。`session` を渡さなければ確かめない。 */
function sameSession(record: PersonaRecord, session: string | undefined): void {
  if (session !== undefined && record.sessionId !== session) throw new DenError("conflict", `${record.id} のセッションが替わりました。このセッションは den の人格ではありません`);
}
