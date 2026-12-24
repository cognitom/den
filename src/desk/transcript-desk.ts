// 人格の記録（トランスクリプト）を読む処理。オンラインの人格の追記分の読み取り、書き込みの見張りと最終活動の配信、`/clear` で替わったセッションの引き継ぎ、タイトルの書き足し。
// 1 人分の読み取りと den.db への書き込みは `TranscriptReader`、人格のプロセスとセッションは `PersonaDesk`、GitHub への問い合わせ直しは `GithubDesk`、番号の分からない作成の結び付けは `Ownership`、お知らせの送信待ちは `NoticeQueue` に任せる。見回りは `TickDesk` が受け持つ。

import type { Analyzer } from "../transcript/analyze.ts";
import type { Changes } from "../state/changes.ts";
import { type Agent, sessionUrl } from "../claude/claude.ts";
import { IMPORTANT } from "../state/core.ts";
import { DenError, messageOf } from "../state/errors.ts";
import type { Events } from "../state/events.ts";
import { workItem } from "../transcript/github.ts";
import type { GithubDesk } from "./github-desk.ts";
import { readFirstTimestamp } from "../transcript/logs.ts";
import type { ManagerOptions } from "../manager-options.ts";
import type { PersonaDesk, PersonaSummary } from "./persona-desk.ts";
import type { QuestionDesk } from "./question-desk.ts";
import type { Repo } from "../config/repos.ts";
import type { State } from "../state/state.ts";
import { forgetNap, type PersonaRecord, type Store } from "../state/store.ts";
import { type Directory, freshMark, READ_FAILURE_LOG, TranscriptReader } from "../transcript/transcript-read.ts";
import { TranscriptWatch } from "../transcript/transcript-watch.ts";
import type { WorkPull } from "../state/work.ts";

/** 見回りでトランスクリプトを読めていない人格。`error` は理由、`since` は失敗が続いている最初の時刻（`Date.now()`）。 */
export type TranscriptFailure = { persona: string; error: string; since: number };

/** 書き込みの見張りで読み直した、人格の最終活動とコンテキストの使用量（`TranscriptDesk.liveActivity`）。`rev` は読み直した回。 */
export type PersonaActivityRow = Pick<PersonaSummary, "session_id" | "last_active" | "context_usage"> & { rev: number };

/** タイトルのない記録にタイトルを書き足すのは、この長さの内に記録したものだけ。 */
export const TITLE_FILL_MS = 24 * 60 * 60 * 1000;
/** 書き込みの見張りで読み直した最終活動とコンテキストの使用量を、コンソールに送る間隔の下限。 */
const ACTIVITY_INTERVAL = 10_000;
/** トランスクリプトの 1 回の読み取り（見回り、書き込みの見張りなど）で解析に使う時間の上限。 */
const TALK_BUDGET = 5_000;

export type TranscriptDeskDeps = {
  state: State;
  analyzer: Analyzer;
  /** den を起動した時刻。 */
  startedAt: number;
  github: GithubDesk;
  questionDesk: Pick<QuestionDesk, "bumpFindingsOf">;
  personas: PersonaDesk;
  options: Pick<ManagerOptions, "liaison" | "messages" | "talkBudget" | "watchTranscripts">;
};

export class TranscriptDesk {
  private readonly store: Store;
  private readonly events: Events;
  private readonly now: () => number;
  private readonly changes: Changes;
  private readonly github: GithubDesk;
  private readonly personas: PersonaDesk;
  private readonly options: TranscriptDeskDeps["options"];
  private readonly reader: TranscriptReader;
  private readonly talkBudget: number;
  /** トランスクリプトへの書き込みの見張り。見張らない den では null。 */
  private readonly watch: TranscriptWatch | null;
  /** 最後に見張る先を決めたときの、オンラインの人格とセッション（`syncWatch`）。 */
  private watchKey: string | null = null;
  /** 書き込みの見張りで読み直した最終活動とコンテキストの使用量（`liveActivity`）と、読み直しを待つ人格の id。 */
  private readonly activityRows = new Map<string, PersonaActivityRow>();
  private activityRev = 0;
  private readonly activityPending = new Set<string>();
  private activityTimer: ReturnType<typeof setTimeout> | null = null;
  private activityAt = Number.NEGATIVE_INFINITY;
  /** トランスクリプトを読み始める人格の順番。読み取りごとにずらす（時間を使い切っても、毎回同じ人格だけが進まないように）。 */
  private talkTurn = 0;
  /**
   * 人格の id ごとの、トランスクリプトを（見回りか書き込みの見張りで）読めなかった失敗と、ログに出した時刻と、同じ失敗が続いている最初の時刻（`Date.now()`）。
   * 同じ失敗が続くあいだは `READ_FAILURE_LOG` ごとに出す。マージのフックの返事と `den doctor` に理由を出す。オフラインになった人格の分は、次の読み取りで消す。
   */
  private readonly readFailures = new Map<string, { text: string; logged: number; since: number }>();
  /** 引き継ぎを裏で待っている人格（`adoptLater`）。 */
  private readonly adopting = new Set<string>();

  constructor(private readonly deps: TranscriptDeskDeps) {
    const { core, creators, pullCreators, findings, peers } = deps.state;
    this.store = core.store;
    this.events = core.events;
    this.now = core.now;
    this.changes = core.changes;
    this.github = deps.github;
    this.personas = deps.personas;
    this.options = deps.options;
    this.talkBudget = deps.options.talkBudget ?? TALK_BUDGET;
    this.watch = deps.options.watchTranscripts ? new TranscriptWatch((ids) => this.readWritten(ids), deps.options.watchTranscripts.settleMs) : null;
    this.reader = new TranscriptReader({
      events: this.events,
      creators,
      pullCreators,
      findings,
      peers,
      analyzer: deps.analyzer,
      now: this.now,
      startedAt: deps.startedAt,
      titleLookup: () => this.titleLookup(),
      resolve: (id) => this.deps.state.core.resolve(id),
      noteRewrite: (repo, number, call) => this.github.noteRewrite(repo, number, call),
      bumpFindingsOf: (repoFull, repos) => deps.questionDesk.bumpFindingsOf(repoFull, repos),
    });
  }

  /** 見回りでトランスクリプトを読めていない人格と、その理由と、失敗が続いている最初の時刻。`GET /health` で返し、`den doctor` が見る。いなくなった人格は除く。 */
  transcriptFailures(): TranscriptFailure[] {
    const ids = new Set(this.store.all().map((record) => record.id));
    return [...this.readFailures].filter(([id]) => ids.has(id)).map(([persona, { text, since }]) => ({ persona, error: text, since }));
  }

  /** 人格 `id` のトランスクリプトを読めていない理由。読めていれば null。 */
  readFailure(id: string): string | null {
    return this.readFailures.get(id)?.text ?? null;
  }

  /**
   * セッションの id から、そのセッションで動く人格の id を引く（ロックの外）。ロックの中では、`diary`・`oyasumi` に渡した `session` で確かめ直す。
   * den の知らないセッションなら、`/clear` で替わった人格のものかを確かめ（`clearedOwner`）、そうなら引き継いでから返す。なければ `not_found`（「den の人格ではありません」）。
   */
  async personaOfSession(sessionId: string): Promise<string> {
    const record = this.store.all().find((row) => row.sessionId !== null && row.sessionId === sessionId);
    if (record) return record.id;
    const owner = await this.clearedOwner(sessionId);
    if (!owner) throw new DenError("not_found", "den の人格ではありません");
    await this.adoptNow(owner.id);
    return owner.id;
  }

  /**
   * den の知らないセッション `sessionId` が、`/clear` で替わったばかりの人格のものか、`claude agents` を引き直して確かめる。人格のものでなければ null。
   * ロックは持たず、記録も変えない。見つからず、引けなかったプロファイルがあれば、人格でないとは言えないので投げる（マージの判定は、フックが止める）。
   */
  async clearedOwner(sessionId: string): Promise<PersonaRecord | null> {
    const records = this.store.all().filter((record) => record.sessionId !== null && record.jobId !== null);
    const { byJob, failedGroups } = await this.personas.reachableAgentsOf(records);
    // 引き直す間に、ほかで引き継ぎ終えていることもある
    const owner = records.find((record) => record.sessionId === sessionId || this.personas.clearedSession(record, byJob) === sessionId);
    if (!owner && failedGroups.size > 0) throw new DenError("claude_failed", "claude agents を読めないので、den の人格のセッションかを確かめられません");
    return owner ?? null;
  }

  /** 人格 `id` の `claude agents` を引き直し、セッションが替わっていれば引き継ぐ（`adoptSession`）。ロックの外から呼ぶ。 */
  adoptNow(id: string): Promise<void> {
    return this.deps.state.core.locked(async () => {
      const [record, repo] = await this.deps.state.core.resolve(id);
      await this.adoptCurrent(record, repo);
    }, false);
  }

  /** 人格 `id` の引き継ぎを裏で始める。もう待っていれば重ねない。 */
  adoptLater(id: string): void {
    if (this.adopting.has(id)) return;
    this.adopting.add(id);
    this.adoptNow(id)
      .catch((error: unknown) => console.error("sessions:", error))
      .finally(() => this.adopting.delete(id));
  }

  /** `adoptNow` の内容（ロックの中で呼ぶ）。`claude agents` を引けなければ、今の記録のまま続ける。 */
  async adoptCurrent(record: PersonaRecord, repo: Repo): Promise<void> {
    const byJob = await this.personas.agentsOf([record]).catch((error: unknown) => {
      console.error(`sessions: ${record.id}: セッションが替わったかを確かめられません:`, error);
      return null;
    });
    if (byJob) await this.adoptSession(record, repo, byJob);
  }

  /**
   * 人格のバックグラウンドセッションの id が同じまま `sessionId` だけが替わっていたら（チャットで `/clear` を打った）、その人格の新しいセッションとして引き継ぐ。ロックの中で呼ぶ。
   * 前のセッションは、読み残しを記録にしてから、前のセッションの一覧に残す。前のセッションに向けたひと眠りの依頼と日記は捨てる。
   * プロセスは同じなので、キュー、対応中、マージ権、質問には触らない。引き継げなくてもログに出すだけで、次の見回りでやり直す。
   */
  async adoptSession(record: PersonaRecord, repo: Repo, byJob: Map<string, Agent>): Promise<void> {
    const previous = record.sessionId;
    const next = this.personas.clearedSession(record, byJob);
    if (!previous || !next) return;
    try {
      await this.readRest(record, repo, byJob);
      const path = (sessionId: string) => this.personas.transcriptOf(record, repo, sessionId);
      const [bridge, before, startedAt] = await Promise.all([
        this.personas.bridgeOf(record),
        record.sessionAt ?? readFirstTimestamp(path(previous)),
        readFirstTimestamp(path(next)),
      ]);
      // 前にいたセッションに戻ったなら、もう記録にしたやりとりを重ねないよう、今の末尾から読む
      const known = this.events.sessionIds(record.id).includes(next);
      record.sessionId = next;
      // 始めた時刻は引き継いだ時刻にしない（引き継ぐ前に書いた日記を、前のセッションのものと取り違えない）。分からなければ持たず、後でトランスクリプトから読む
      if (startedAt === null) delete record.sessionAt;
      else record.sessionAt = startedAt;
      record.transcript = known ? null : freshMark(next);
      this.deps.state.noticeQueue.drop("nap", record.id);
      forgetNap(record);
      const url = sessionUrl(bridge);
      this.deps.state.core.addEvent(record, "den", `/clear で新しいセッションに替わった（前のセッション ${previous.slice(0, 8)}）`, IMPORTANT, this.now(), url);
      this.deps.state.core.bumpPersonas();
      try {
        this.events.addSession(record.id, { session_id: previous, url, started_at: before, ended_at: startedAt ?? this.now() });
      } catch (error) {
        console.error(`sessions: ${record.id}: 前のセッションを記録できません:`, error);
      }
      await this.deps.state.core.persist(record);
    } catch (error) {
      console.error(`sessions: ${record.id}: 替わったセッションを引き継げません:`, error);
    }
  }

  /** 替わる前のセッションのトランスクリプトの読み残しを記録にする。時間の上限（`talkBudget`）までで、読めなくても投げない。 */
  private async readRest(record: PersonaRecord, repo: Repo, byJob: Map<string, Agent>): Promise<void> {
    const refreshes: Refreshes = new Map();
    const until = performance.now() + this.talkBudget;
    try {
      const directory = this.personas.directory(this.deps.state.core.records(await this.deps.state.core.availableRepos()), new Map([...this.personas.lastAgents(), ...byJob]));
      const repos = await this.deps.state.core.repos();
      while ((await this.readTranscript(record, repo, directory, repos, refreshInto(refreshes), until)).more && performance.now() <= until);
    } catch (error) {
      console.error(`talk: ${record.id} の前のセッションの読み残しを読めませんでした:`, messageOf(error));
    }
    void this.github.pollRefreshes(refreshes);
  }

  /**
   * オンラインの人格のトランスクリプトの追記分を読む。ロックの中から呼ぶ。
   * 記録と読み取り位置は den.db に書く。personas.json は書かない。
   */
  async readOnline(
    entries: Array<[PersonaRecord, Repo]>,
    byJob: Map<string, Agent>,
    directory: Directory,
    repos: Repo[],
    refresh: (repo: Repo, at: number) => void,
  ): Promise<void> {
    // 解析に使う時間は 1 回で合わせて `talkBudget` まで。超えたら読んだ所までにして、続きは次に読む（ロックを長く持たない）
    // 時間を使い切ったら、残りの人格は次に回す。読み始める人格は毎回ずらす（最初の人格は上限の前に読み始めるので、毎回誰かは進む）
    const until = performance.now() + this.talkBudget;
    const online = entries.filter(([record]) => this.personas.processOf(record, byJob) !== null);
    // オフラインの人格は読み直さないので、読めなかった記録を消す（残すと den doctor が要対応を出し続ける）
    for (const [record] of entries) if (!online.some(([row]) => row.id === record.id)) this.readFailures.delete(record.id);
    const turn = online.length ? this.talkTurn++ % online.length : 0;
    for (const [index, [record, repo]] of [...online.slice(turn), ...online.slice(0, turn)].entries()) {
      if (index > 0 && performance.now() > until) break;
      try {
        // 1 回に読む量には上限がある。時間が残っていれば続きも読む
        while (true) {
          const read = await this.readTranscript(record, repo, directory, repos, refresh, until);
          if (!read.more || performance.now() > until) break;
        }
        this.readFailures.delete(record.id);
      } catch (error) {
        // 読めなければ次の見回りで読み直す。自動復帰は止めない。同じ失敗が続くあいだは、ログは一定の間隔で出す
        const text = messageOf(error);
        const before = this.readFailures.get(record.id);
        if (before?.text === text && Date.now() - before.logged < READ_FAILURE_LOG) continue;
        console.error(`talk: ${record.id} のトランスクリプトを読めませんでした:`, text);
        // 理由が変わったら、始まった時刻も今にし直す
        this.readFailures.set(record.id, { text, logged: Date.now(), since: before?.text === text ? before.since : Date.now() });
      }
    }
    await this.deps.state.peers.save().catch(() => undefined); // 保存できなくても続ける
    try {
      this.options.messages?.sync();
    } catch (error) {
      console.error("messages:", error); // 作れなくても続ける。次の見回りで続きから読む
    }
  }

  /**
   * 人格のトランスクリプトの読みかけの分を、見回りを待たずに読む（人格が立てたばかりの issue の作成の記録を検出する）。
   * `only` があればその人格だけ、なければオンラインの人格すべてを読む。読んで分かった問い合わせ直しは、見回りと同じく走らせる（終わりは待たない）。
   */
  async catchUpTranscripts(only: PersonaRecord | null = null): Promise<void> {
    const refreshes = new Map<string, Repo>();
    await this.deps.state.core.locked(async () => {
      const entries = this.deps.state.core.records(await this.deps.state.core.availableRepos());
      const targets = only === null ? entries : entries.filter(([record]) => record.id === only.id);
      if (targets.length === 0) return;
      const byJob = await this.personas.agentsOf(entries.map(([record]) => record));
      for (const [record, repo] of targets) await this.adoptSession(record, repo, byJob);
      // 宛先の名前は、読まない人格も含めた一覧で引く
      await this.readOnline(targets, byJob, this.personas.directory(entries, byJob), await this.deps.state.core.repos(), (repo) => refreshes.set(repo.name, repo));
    }, false);
    for (const repo of refreshes.values()) this.github.pollRepo(repo).catch((error) => console.error("work:", error));
  }

  /**
   * 書き込みのあった人格 `ids` のトランスクリプトの追記分を読む（`TranscriptWatch` から）。見回りと同じロックの中で、同じ読み取り位置から読むので、記録は重ならない。
   * `claude agents` は呼ばず、最後に読んだ結果でオンラインかを見る。読み残しと、読めなかった分は見回りで読む。
   */
  private async readWritten(ids: ReadonlySet<string>): Promise<void> {
    const refreshes: Refreshes = new Map();
    await this.deps.state.core.locked(async () => {
      const entries = this.deps.state.core.records(await this.deps.state.core.availableRepos());
      const targets = entries.filter(([record]) => ids.has(record.id));
      if (targets.length === 0) return;
      const byJob = this.personas.lastAgents();
      // 宛先の名前は、読まない人格も含めた一覧で引く
      await this.readOnline(targets, byJob, this.personas.directory(entries, byJob), await this.deps.state.core.repos(), refreshInto(refreshes));
    }, false);
    void this.github.pollRefreshes(refreshes);
    for (const id of ids) this.activityPending.add(id);
    this.scheduleActivity();
  }

  /**
   * オンラインの人格（最後に読んだ `claude agents` による）のトランスクリプトを見張る。ロックの中の操作のたび（オン・オフ、ひと眠り、セッションの入れ替わり）と、`claude agents` を読んだときに呼ぶ。
   * 顔ぶれとセッションが前と同じなら何もしない。`force`（見回り）なら、同じでも見張りを確かめ直す。できなくても投げない（見回りで読む）。
   */
  async syncWatch(force = false): Promise<void> {
    if (!this.watch) return;
    const look = () => {
      const byJob = this.personas.lastAgents();
      const online = this.store.all().filter((record) => record.sessionId !== null && this.personas.processOf(record, byJob) !== null);
      return { online, key: JSON.stringify(online.map((record) => [record.id, record.group, record.sessionId])) };
    };
    try {
      if (!force && look().key === this.watchKey) return;
      const repos = new Map((await this.deps.state.core.availableRepos()).map((repo) => [repo.name, repo]));
      // 待つ間に替わっていることがあるので、見張る直前に見直す
      const { online, key } = look();
      this.watch.set(
        new Map(
          online.flatMap((record) => {
            const repo = repos.get(record.repo);
            return repo ? [[record.id, this.personas.transcriptOf(record, repo, record.sessionId!)] as const] : [];
          }),
        ),
      );
      this.watchKey = key;
    } catch (error) {
      console.error("watch: 見張る先を替えられません（見回りでやり直します）:", error);
    }
  }

  /** 書き込みの見張りをやめる（テストの片付け）。 */
  stopWatching(): void {
    this.watch?.close();
    if (this.activityTimer) clearTimeout(this.activityTimer);
    this.activityTimer = null;
    this.activityPending.clear();
  }

  /**
   * 書き込みの見張りで読み直した、最終活動とコンテキストの使用量。`rev` は読み直すたびに増える。
   * コンソールへの送り出しが、一覧を作り直さずに（`claude agents` を呼ばずに）、作ってある一覧に重ねる。
   */
  liveActivity(): { rev: number; rows: ReadonlyMap<string, PersonaActivityRow> } {
    return { rev: this.activityRev, rows: this.activityRows };
  }

  /** 書き込みのあった人格の最終活動とコンテキストの使用量を読み直す。前に読み直してから間隔がたっていなければ、たつまで待ってまとめる。 */
  private scheduleActivity(): void {
    if (this.activityTimer || this.activityPending.size === 0) return;
    const interval = this.options.watchTranscripts?.activityMs ?? ACTIVITY_INTERVAL;
    this.activityTimer = setTimeout(
      () => {
        this.activityAt = performance.now();
        this.activityTimer = null;
        this.publishActivity().catch((error: unknown) => console.error("watch: 最終活動を読めません:", error));
      },
      Math.max(0, this.activityAt + interval - performance.now()),
    );
    this.activityTimer.unref?.();
  }

  private async publishActivity(): Promise<void> {
    const ids = new Set(this.activityPending);
    this.activityPending.clear();
    const entries = this.deps.state.core.records(await this.deps.state.core.availableRepos()).filter(([record]) => ids.has(record.id));
    const rows = await Promise.all(
      entries.map(async ([record, repo]) => {
        const session_id = record.sessionId;
        const [last_active, context_usage] = await Promise.all([this.personas.lastActive(record, repo), this.personas.contextUsage(record, repo)]);
        // 読む間にセッションが替わっていれば捨てる
        return record.sessionId === session_id ? [{ id: record.id, session_id, last_active, context_usage }] : [];
      }),
    );
    const rev = this.activityRev + 1;
    for (const { id, ...row } of rows.flat()) this.activityRows.set(id, { ...row, rev });
    this.activityRev = rev;
    this.changes.notify();
  }

  /**
   * issue・PR の URL（`https://github.com/<owner>/<repo>/(pull|issues)/<n>`、後ろに `#…` があっても）から、持っている issue と PR の状態（仕様 issues.md の「イシューとは」）のタイトルを引く関数。持っていなければ null。
   * 番号からタイトルへの表は、リポジトリごとに 1 回だけ作る（作った後の状態の変化は見ない。1 回の読み取りや書き足しの中で使う）。
   */
  private titleLookup(): (url: string) => string | null {
    const byRepo = new Map<string, Map<number, string>>();
    return (url) => {
      const item = workItem(url);
      if (!item) return null;
      const id = item.repo.toLowerCase();
      if (!byRepo.has(id)) byRepo.set(id, this.deps.state.workState.titles(item.repo));
      return byRepo.get(id)!.get(item.number) ?? null;
    };
  }

  /**
   * issue と PR の状態が変わったリポジトリの、タイトルのない `github`・`pr` の記録のうち直近（`TITLE_FILL_MS`）のものに、分かったタイトルを書き足す。
   * 書けなくてもログに出すだけ。
   */
  fillTitles(repo: string): void {
    try {
      const events = this.events.untitled(repo, this.now() - TITLE_FILL_MS);
      if (events.length === 0) return;
      const titleOf = this.titleLookup();
      for (const event of events) {
        const title = titleOf(event.url);
        if (title !== null) this.events.putTitle(event.seq, title);
      }
    } catch (error) {
      console.error(`events: ${repo} の記録にタイトルを書き足せませんでした:`, error);
    }
  }

  /** オンラインの人格のトランスクリプトの追記分を読んで記録にし（`TranscriptReader`）、書いた記録を受けて、一覧の見直しとお知らせをする。`more` は読み残しがあって続けて読めるか。 */
  private async readTranscript(
    record: PersonaRecord,
    repo: Repo,
    directory: Directory,
    repos: Repo[],
    refresh: (repo: Repo, at: number) => void = () => undefined,
    until = Infinity,
  ): Promise<{ more: boolean }> {
    if (!record.sessionId) return { more: false };
    const path = this.personas.transcriptOf(record, repo, record.sessionId);
    const { more, written } = await this.reader.readTranscript({ record, repo, path, directory, repos, refresh }, until);
    if (!written) return { more };
    // 人格が立てた issue は Ready になり、list_work が変わる。repos.json のリポジトリなら、その owner/repo の書き方で知らせる
    for (const key of written.created) {
      const target = repos.find((row) => row.fullName.toLowerCase() === key);
      if (target) this.deps.state.workState.touch(target.fullName);
    }
    // 番号の分からない作成は、持っている結果の issue とすぐに比べる（作成の後の問い合わせを、先に済ませていることがある）
    for (const key of written.pendingRepos) {
      const target = repos.find((row) => row.fullName.toLowerCase() === key.toLowerCase());
      if (target) this.deps.state.ownership.linkCreations(target.fullName);
    }
    if (written.changed) this.changes.notify();
    // 自分でマージした PR のうち、GitHub が issue を閉じないもの（向き先がデフォルトブランチ以外）を知らせる
    const merged = written.found.filter((event) => event.kind === "github" && event.url && event.text.endsWith("をマージ")).map((event) => event.url!);
    if (merged.length > 0) this.noticeUnclosed(record, merged).catch((error) => console.error(`notices: ${record.id} のマージのお知らせを作れません:`, error));
    record.transcript = written.next;
    return { more };
  }

  /**
   * 人格が自分でマージした PR（`urls`。トランスクリプトの「PR … をマージ」）のうち、向き先がデフォルトブランチ以外で閉じる issue のあるものを、
   * マージした人格に連絡係で知らせる（#719）。GitHub はこうしたマージで issue を閉じず、den も閉じない。
   * PR はマージの直前に向き先や本文が替わりうるので毎回 1 回引き直し、引けなかったときだけ持っている結果を使う。PR が `merged` でなければ（マージに失敗した）知らせない。
   * 閉じる issue のうち、持っている結果で閉じているものは並べず、並べるものがなければ知らせない（持っている結果にない issue は、閉じたとみなさない）。
   * まだ届けていない同じ PR のお知らせは重ねない。連絡係を持たない den では知らせない。
   */
  private async noticeUnclosed(record: PersonaRecord, urls: readonly string[]): Promise<void> {
    if (!this.options.liaison) return;
    const work = this.deps.state.workState;
    for (const url of urls) {
      const item = workItem(url);
      if (!item) continue;
      const pull = (await work.view(item.repo, item.number)) ?? work.get(item.repo)?.pulls.find((row) => row.number === item.number);
      if (!pull || pull.state !== "merged" || !pull.non_default_base) continue;
      const closes = pull.closes.filter((issue) => !work.get(issue.repo)?.issues.some((row) => row.number === issue.number && row.state === "closed"));
      if (closes.length === 0) continue;
      const key = url.toLowerCase();
      if (this.deps.state.noticeQueue.pending((row) => row.kind === "unclosed" && row.persona === record.id && row.key === key)) continue;
      this.deps.state.noticeQueue.add({ kind: "unclosed", persona: record.id, key, text: unclosedText({ ...pull, closes }, item.repo) });
      this.changes.notify();
    }
  }
}

/**
 * 向き先がデフォルトブランチ以外の PR（`non_default_base`）をマージした人格へのお知らせの文。`repo` は PR のリポジトリ（`owner/repo`）。
 * 閉じる issue は、PR と同じリポジトリなら `#n`、ほかは `owner/repo#n`。タイトルは入れない（外から書き換えられることがある）。
 */
function unclosedText(pull: Pick<WorkPull, "number" | "url" | "closes" | "non_default_base">, repo: string): string {
  const refs = pull.closes.map((issue) => (issue.repo.toLowerCase() === repo.toLowerCase() ? `#${issue.number}` : `${issue.repo}#${issue.number}`));
  return `den から、マージした PR のお知らせです。\nPR #${pull.number}（${pull.url}）は向き先の ${pull.non_default_base} がデフォルトブランチではないので、${refs.join("、")} は GitHub では閉じません。den も閉じません。`;
}

/** トランスクリプトを読んで分かった、問い合わせ直すリポジトリ（短縮名ごと）と、きっかけ（コマンドの結果か、受けたメッセージ）の時刻 `at`。 */
export type Refreshes = Map<string, { repo: Repo; at: number }>;
/** 問い合わせ直すリポジトリを `refreshes` に足す関数。同じリポジトリは一番遅い時刻にまとめる。 */
export function refreshInto(refreshes: Refreshes): (repo: Repo, at: number) => void {
  return (repo, at) => {
    const before = refreshes.get(repo.name);
    if (!before || before.at < at) refreshes.set(repo.name, { repo, at });
  };
}
