import { stat } from "node:fs/promises";
import { resolve } from "node:path";
import type { PanelBuildInfo } from "./maintenance/build-info.ts";
import { CanonDesk } from "./desk/canon-desk.ts";
import type { Claude } from "./claude/claude.ts";
import type { LiaisonState } from "./config/liaison.ts";
import { EventDesk } from "./desk/event-desk.ts";
import { type Analyzer, defaultAnalyzer, type ParserHealth } from "./transcript/analyze.ts";
import { GithubDesk } from "./desk/github-desk.ts";
import type { ManagerOptions } from "./manager-options.ts";
import { PANEL_BUILD } from "./web/panel.ts";
import { groupsOf } from "./config/profile.ts";
import { SigninDesk } from "./desk/signin-desk.ts";
import { RepoDesk } from "./desk/repo-desk.ts";
import { createState, type State } from "./state/state.ts";
import { TickDesk } from "./desk/tick-desk.ts";
import { TranscriptDesk } from "./desk/transcript-desk.ts";
import { QuestionDesk } from "./desk/question-desk.ts";
import { QueueDesk } from "./desk/queue-desk.ts";
import { MergeDesk } from "./desk/merge-desk.ts";
import { IssueDesk } from "./desk/issue-desk.ts";
import { EmergencyDesk } from "./desk/emergency-desk.ts";
import { processes } from "./claude/processes.ts";
import { NoticeDesk } from "./desk/notice-desk.ts";
import type { FilterDesk } from "./desk/filter-desk.ts";
import { LogFilterDesk } from "./desk/log-filter-desk.ts";
import { MeetingDesk } from "./desk/meeting-desk.ts";
import { NapDesk, napLabel, napOffer } from "./desk/nap-desk.ts";
import { PersonaDesk } from "./desk/persona-desk.ts";
import { PowerDesk, type PowerDeskDeps, type SplitWait } from "./desk/power-desk.ts";
import { SharedMemory } from "./config/shared-memory.ts";

export type DaemonState = {
  ok: true;
  /** 自動復帰の対象にする人数（`DEN_CAFFEINATE`）。 */
  caffeinate: number;
  /** 同時にオンラインにできる人数（`DEN_MAX_ONLINE`）。 */
  max_online: number;
  /** `split` で選べるプロファイル。null は既定のプロファイル。 */
  groups: Array<string | null>;
  /** den を起動した時刻（ミリ秒）。コンソールは、これが変わったら den が起動し直したとみなす。 */
  started_at: number;
  /** 今動いている den のバージョンと、埋め込んだコンソールの内容のバージョン（panel）。 */
  build: PanelBuildInfo;
  /**
   * リポジトリ（`repos.json` の短縮名）ごとの、den が持つ issue と PR のリビジョン。問い合わせて結果が変わるたびに増える。まだ持っていなければ 0。
   * コンソールは、表示中のリポジトリの値が変わったら `list_work` を読み直す。den を起動し直したら 0 から数え直す。
   */
  work_rev: Record<string, number>;
  /**
   * リポジトリ（`repos.json` の短縮名）ごとの、レビューの指摘のリビジョン。記録したり状態を替えたりするたびに増える。まだなければ 0。
   * コンソールは、表示中のリポジトリの値が変わったら `list_findings` を読み直す。den を起動し直したら 0 から数え直す。
   */
  findings_rev: Record<string, number>;
  /**
   * リポジトリ（`repos.json` の短縮名）ごとの、人格から利用者への質問のリビジョン。登録・聞き直し・答え・取り下げのたびに増える。まだなければ 0。
   * コンソールは、表示中のリポジトリの値が変わったら `list_questions` を読み直す。den を起動し直したら 0 から数え直す。
   */
  questions_rev: Record<string, number>;
  /** 連絡係（`liaison.ts`）の状態。連絡係を持たない den（テストなど）では null。 */
  liaison: LiaisonState | null;
  /** 人格がひと眠りを持ちかけてよい時刻（`DEN_NAP_HOURS`。例 `9-18`）。終日なら null。 */
  nap_hours: string | null;
  /** 今、人格がひと眠りを持ちかけてよいか（`nap_hours` の中か）。 */
  nap_offer: boolean;
  /** 引き継ぎ元の日記を待っている、担当の増やし（`split` の `from`）。頼んだ順。日記が届いて起こし始めるか、やめたら外れる。 */
  splits: SplitWait[];
  /** 緊急停止中のリポジトリ（`repos.json` の短縮名）。 */
  emergency_stops: string[];
  /** コンソールに送る内容のリビジョン（`PanelVersions`）のうち、人格の一覧のリビジョン。一覧を作る前に読む。`started` と `work` は `started_at` と `work_rev`。 */
  versions: { personas: number };
};

/** 切り出した処理を組み立ててつなぐ。公開のフィールドの処理は使う側が直に呼び、そこへ渡すだけのメソッドは持たない。 */
export class Manager {
  /** 状態のオブジェクト。切り出した処理と同じものを使う。 */
  private readonly state: State;
  private readonly claude: Claude;
  private readonly now: () => number;
  private readonly dirExists: (path: string) => Promise<boolean>;
  private readonly delayFor: (ms: number) => Promise<void>;
  /** 人格の様子を読む処理（`claude agents` とプロセス、状態と一覧の行、自動復帰の対象、起動の終わりの見張り、宛先のアドレスと名前）。 */
  readonly personaDesk: PersonaDesk;
  /** GitHub への問い合わせの処理（issue と PR の問い合わせと取り直し、変化量、書き換えの検出）。 */
  readonly githubDesk: GithubDesk;
  /** キューの操作（並び、対応中、オールグリーン、「進める」「停止」）。 */
  readonly queueDesk: QueueDesk;
  /** マージ権の付け外しとマージの判定の処理（付け外し、復元、一覧、`gh pr merge` の判定）。 */
  readonly mergeDesk: MergeDesk;
  /** イシューの一覧と段階の処理（一覧、「要検討」と受け入れ、検討の依頼、ホームの対応中の issue とイシューのログ）。 */
  readonly issueDesk: IssueDesk;
  /** 記録の読み出しの処理（人格の詳細の記録、タイムライン、記録を issue に結ぶ手立て、直近の動き、ホームのリビジョン、要約のフラグ）。 */
  readonly eventDesk: EventDesk;
  /** 質問と指摘の処理（指摘の記録と状態、質問・承認・連絡、コマンドの解説の依頼、失敗の記録、ブラウザの通知の登録）。 */
  readonly questionDesk: QuestionDesk;
  /** 会議・共有のメモリ・レポートの処理（会議の開け閉め、共有のメモリの項目、速報と日次のまとめ）。 */
  readonly meetingDesk: MeetingDesk;
  /** 設定のバックアップの処理（1 日 1 回のコミットと push、つなぎ先の付け外し、push の一時停止と再開）。 */
  readonly canonDesk: CanonDesk;
  /** リポジトリの一覧（`repos.json`）の処理（一覧、追加、スキャンの下見、編集、clone）。 */
  readonly repoDesk: RepoDesk;
  /** Claude のサインインの処理（期限の見回りと通知、コンソールからの入り直し、アカウントの一覧）。 */
  readonly signinDesk: SigninDesk;
  /** 連絡係で送るお知らせの配信（`GET /notices` の待ちと配信、届ける直前の見直し、届けた後の記録）。 */
  readonly noticeDesk: NoticeDesk;
  /** 人格のオン・オフの処理（オンとオフ、セッションの起動と停止、モデルの指定、担当の増やしとおいとま、サポートを起こす）。 */
  readonly powerDesk: PowerDesk;
  /** 緊急停止と再開の処理（人格と裏のコマンドを止めて、同じセッションでオンに戻す）。 */
  readonly emergencyDesk: EmergencyDesk;
  /** ひと眠りの処理（ひと眠りの依頼、日記の保存、新しいセッションへの入れ替え）。 */
  readonly napDesk: NapDesk;
  /** 人格の記録（トランスクリプト）を読む処理（追記分の読み取り、書き込みの見張りと最終活動の配信、替わったセッションの引き継ぎ）。 */
  readonly transcriptDesk: TranscriptDesk;
  /** ログフィルターの一覧と切り替えの処理。 */
  readonly logFilterDesk: LogFilterDesk;
  /** コマンドフィルターの処理（標準フィルターの一覧と ON/OFF、カスタムフィルターの読み書きと作り直し）。 */
  readonly filterDesk: FilterDesk;
  private readonly analyzer: Analyzer;
  /** 共有のメモリ（`<memoryRoot>/_shared/`）。メモリの置き場所を持たない den は null。 */
  private readonly shared: SharedMemory | null;
  /** 見回りの処理（自動復帰、古い記録の片付け、`claude` のバージョンの変化の記録、待たずに走らせる処理の始まり）。 */
  private readonly tickDesk: TickDesk;
  /** den を起動した時刻。 */
  private readonly startedAt: number;

  constructor(private readonly options: ManagerOptions) {
    this.claude = options.claude;
    this.now = options.now ?? Date.now;
    this.dirExists = options.dirExists ?? directoryExists;
    this.delayFor = options.delay ?? Bun.sleep;
    this.startedAt = this.now();
    const state = createState({
      store: options.store,
      events: options.events,
      now: this.now,
      repos: () => options.repos(),
      supportDir: options.support?.dir ?? null,
      dirExists: this.dirExists,
      startedAt: this.startedAt,
      peers: options.peers,
      work: options.work,
      push: options.push,
    });
    this.state = state;
    const backoff: PowerDeskDeps["backoff"] = new Map();
    this.shared = options.memoryRoot ? new SharedMemory(resolve(options.memoryRoot), options.bundledRules) : null;
    this.analyzer = options.analyzer ?? defaultAnalyzer();
    // 部品は `test/desk-order.test.ts` の並びの順に作り、先に作った部品だけを直に渡す
    this.personaDesk = new PersonaDesk({
      state,
      claude: this.claude,
      options,
    });
    this.githubDesk = new GithubDesk({
      state,
      trustedAccounts: options.trustedAccounts ?? [],
      liaison: options.liaison !== undefined,
      startedAt: this.startedAt,
      personas: this.personaDesk,
    });
    this.eventDesk = new EventDesk({
      state,
      github: this.githubDesk,
      messages: options.messages ?? null,
      startedAt: this.startedAt,
      personas: this.personaDesk,
    });
    this.powerDesk = new PowerDesk({
      state,
      claude: this.claude,
      shared: this.shared,
      options,
      backoff,
      delay: this.delayFor,
      personas: this.personaDesk,
    });
    this.questionDesk = new QuestionDesk({
      state,
      shared: this.shared,
      home: options.home,
      liaison: options.liaison !== undefined,
      github: this.githubDesk,
      power: this.powerDesk,
    });
    this.transcriptDesk = new TranscriptDesk({
      state,
      analyzer: this.analyzer,
      startedAt: this.startedAt,
      github: this.githubDesk,
      questionDesk: this.questionDesk,
      personas: this.personaDesk,
      options,
    });
    this.queueDesk = new QueueDesk({
      state,
      liaison: options.liaison !== undefined,
      github: this.githubDesk,
      power: this.powerDesk,
      transcripts: this.transcriptDesk,
    });
    this.mergeDesk = new MergeDesk({
      state,
      github: this.githubDesk,
      queue: this.queueDesk,
      pullHead: options.pullHead,
      personas: this.personaDesk,
      transcripts: this.transcriptDesk,
    });
    this.issueDesk = new IssueDesk({
      state,
      liaison: options.liaison !== undefined,
      github: this.githubDesk,
      queue: this.queueDesk,
      eventDesk: this.eventDesk,
      questionDesk: this.questionDesk,
      power: this.powerDesk,
      personas: this.personaDesk,
      transcripts: this.transcriptDesk,
    });
    this.meetingDesk = new MeetingDesk({
      state,
      meeting: options.meeting ?? null,
      shared: this.shared,
      report: options.report ?? null,
      reports: options.reports ?? null,
      liaison: options.liaison !== undefined,
      questionDesk: this.questionDesk,
      delay: this.delayFor,
      personas: this.personaDesk,
      power: this.powerDesk,
    });
    this.canonDesk = new CanonDesk({
      state,
      canon: options.canon ?? null,
      reposFile: options.reposFile ?? null,
      memoryRoot: options.memoryRoot ?? null,
      handoffDir: options.handoffDir,
      home: options.home,
    });
    this.repoDesk = new RepoDesk({ state, reposFile: options.reposFile ?? null });
    this.signinDesk = new SigninDesk({
      state,
      claude: this.claude,
      questionDesk: this.questionDesk,
      signin: options.signin,
      home: options.home,
      dirExists: this.dirExists,
      personas: this.personaDesk,
    });
    this.emergencyDesk = new EmergencyDesk({
      state,
      claude: this.claude,
      processes: options.processes ?? processes,
      power: this.powerDesk,
      backoff,
      personas: this.personaDesk,
    });
    this.napDesk = new NapDesk({
      state,
      power: this.powerDesk,
      options,
      personas: this.personaDesk,
      transcripts: this.transcriptDesk,
    });
    this.noticeDesk = new NoticeDesk({
      state,
      liaison: options.liaison ?? null,
      github: this.githubDesk,
      power: this.powerDesk,
      personas: this.personaDesk,
      naps: this.napDesk,
    });
    this.tickDesk = new TickDesk({
      state,
      claude: this.claude,
      github: this.githubDesk,
      queue: this.queueDesk,
      meetings: this.meetingDesk,
      canonDesk: this.canonDesk,
      signinDesk: this.signinDesk,
      noticeDesk: this.noticeDesk,
      power: this.powerDesk,
      naps: this.napDesk,
      transcripts: this.transcriptDesk,
      personas: this.personaDesk,
      backoff,
      options,
    });
    this.logFilterDesk = new LogFilterDesk({ state, configDir: options.configDir });
    this.filterDesk = options.filters;
    // 部品のイベント（`Signal`）の受け手は、ここでまとめて登録する
    // オン・オフやひと眠りで替わったセッションに、次の操作の前に見張る先を合わせる（イベントと違い、終わりを待つ）
    if (options.watchTranscripts) state.core.afterLocked(() => this.transcriptDesk.syncWatch());
    this.personaDesk.sessionCleared.on((id) => this.transcriptDesk.adoptLater(id));
    this.personaDesk.agentsRead.on(() => void this.transcriptDesk.syncWatch());
    options.messages?.onChange(() => state.core.changes.notify());
    // 見回りの後から残した閉じた PR と、読んだ変化量でリビジョンが上がったときも知らせる。分かったタイトルを、タイトルのない記録に書き足す
    state.workState.onChange((repo) => {
      this.transcriptDesk.fillTitles(repo);
      state.core.changes.notify();
    });
    options.messages?.usePeers(state.peers);
  }

  /** トランスクリプトの解析（Worker）が動いているか。`GET /health` で返し、`den doctor` が見る。 */
  parserHealth(): ParserHealth {
    return this.analyzer.health();
  }

  /** den の状態。`versions` は呼ばれたときのリビジョン。`list_personas` では一覧を作る前に呼ぶ（作っている間の変化を、コンソールが次のリビジョンで取得できるように）。 */
  async daemon(): Promise<DaemonState> {
    const repos = await this.options.repos();
    // サポートのリビジョンも、コンソールがサポートの issue と PR（空）と比べられるように載せる
    const workRev = Object.fromEntries(this.state.core.withSupport(repos).map((repo) => [repo.name, this.state.workState.rev(repo.fullName)] as const));
    return {
      versions: { personas: this.personasRev },
      ok: true,
      caffeinate: this.options.caffeinate,
      max_online: this.options.maxOnline,
      groups: groupsOf(repos),
      started_at: this.startedAt,
      build: PANEL_BUILD,
      work_rev: workRev,
      findings_rev: Object.fromEntries(this.state.core.withSupport(repos).map((repo) => [repo.name, this.questionDesk.findingsRevs.of(repo)] as const)),
      questions_rev: Object.fromEntries(this.state.core.withSupport(repos).map((repo) => [repo.name, this.state.questionsRevs.of(repo)] as const)),
      liaison: this.options.liaison?.state ?? null,
      nap_hours: napLabel(this.options.napHours ?? null),
      nap_offer: napOffer(this.options.napHours ?? null, this.now()),
      splits: this.powerDesk.splitWaits(),
      emergency_stops: repos.filter((repo) => this.state.stops.has(repo.fullName)).map((repo) => repo.name),
    };
  }

  /** 変化の通知の世代。知らせるたびに増える。コンソールへの送り出しが、通知 1 回につきホームのリビジョンを 1 度だけ作るのに使う。 */
  changeGeneration(): number {
    return this.state.core.changes.generation;
  }

  /** 見回りをする（`TickDesk.tick`）。 */
  tick(): Promise<void> {
    return this.tickDesk.tick();
  }

  /** 人格の一覧のリビジョン（`Core.personasRev`）。 */
  private get personasRev(): number {
    return this.state.core.personasRev;
  }

  /** den 全体のリビジョン（起動した時刻と人格の一覧のリビジョン）。コンソールへの送り出しが、人格の一覧を作り直すかを決める。 */
  panelHead(): { started: number; personas: number } {
    return { started: this.startedAt, personas: this.personasRev };
  }

  /**
   * 変化を知らせるたびに `listener` を呼ぶ（コンソールへの変化の送り出し）。購読している間は、見回りが一覧の項目の変化を確かめ、接続中の人格の起動の終わりを確かめる。
   * 返す関数で止める。
   */
  subscribe(listener: () => void): () => void {
    const stop = this.state.core.changes.subscribe(() => {
      this.personaDesk.watchStarting();
      listener();
    });
    this.personaDesk.watchStarting();
    return stop;
  }
}

async function directoryExists(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isDirectory();
  } catch {
    return false;
  }
}

