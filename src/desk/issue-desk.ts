// イシューの一覧と段階の処理。リポジトリの issue と PR の一覧、閉じたものの一覧、人格の `list_issues`、「要検討」の付け外しと受け入れ、検討の依頼、ホームの対応中の issue とイシューのログ。
// GitHub の結果の取り直しは `GithubDesk`、受け持ちとオールグリーンは `Ownership`、操作の前の issue の確かめは `QueueDesk`、マージ権は `MergeRights`、記録の読み出しは `EventDesk`、お知らせの送信待ちは `NoticeQueue`、人格のオン・オフは `PowerDesk`、対応中の人格は `PersonaDesk`、トランスクリプトの読み取りは `TranscriptDesk`、レビューのスキルの引数は `QuestionDesk` に任せる。

import { type AllGreenMark, showsAllGreen } from "../state/all-green.ts";
import { type DiffSize, sumDiff } from "../transcript/diff-size.ts";
import { DenError } from "../state/errors.ts";
import type { EventDesk, LinkFocus } from "./event-desk.ts";
import type { Events, PersonaEvent, TalkStatus } from "../state/events.ts";
import type { FindingRound } from "../state/findings.ts";
import { type GithubDesk, pullsClosing } from "./github-desk.ts";
import { textRefs } from "../transcript/links.ts";
import { issueArg, issueUrl, itemUrl, NO_OWNER, type PersonaRef, type WorkingPersona } from "../state/ownership.ts";
import type { PersonaDesk } from "./persona-desk.ts";
import type { PowerDesk } from "./power-desk.ts";
import type { QuestionDesk } from "./question-desk.ts";
import type { Question } from "../state/questions.ts";
import { externalMessage, type QueueDesk } from "./queue-desk.ts";
import type { ClosedPull, PullEnd, QueueKind } from "../state/queues.ts";
import { plainName, type Repo } from "../config/repos.ts";
import type { State } from "../state/state.ts";
import { isSupport, SUPPORT_NO_ISSUES } from "../config/support.ts";
import type { TranscriptDesk } from "./transcript-desk.ts";
import { branchLinkable, type ClosedCursor, type Colleague, colleagueOf, type IssueBlocker, type IssueDetail, type IssueEdits, type IssueReason, withoutEdits, type WorkIssue, type WorkPull } from "../state/work.ts";

/** `list_issues` の issue の状態。`ready` は Ready、`later` は「要検討」、`external` は「外から」。 */
export type IssueStage = "ready" | "later" | "external";
/**
 * `list_issues` の 1 件。「外から」の issue は番号と状態だけ（タイトルは人格に読ませない）。
 * `owner` は受け持ちの人格、`position` はそのキューの中の位置、`working` は対応中か、`pulls` はそれを閉じる open な PR の番号、
 * `merge` はオーナーのマージ権の「イシュー」の許可リストに入っているか（コンソールの PR の枠のスイッチと同じ。「すべて」は含めない）。
 */
export type IssueListItem =
  | { number: number; state: "external" }
  | {
      number: number;
      title: string;
      state: "ready" | "later";
      labels: string[];
      assignees: string[];
      owner: PersonaRef | null;
      position: number | null;
      working: boolean;
      pulls: number[];
      merge: boolean;
    };
/** `list_issues` の絞り込み。どれも省けば絞らない。 */
export type IssueFilter = { state?: IssueStage; owner?: string; issues?: number[] };

/** 対応中の issue（`list_working_issues`）。 */
export type WorkingIssue = {
  repo: string;
  repo_full: string;
  issue: number;
  /** `issue` の番号が issue か PR か（issue を立てずに PR だけで作るもの。#723）。PR なら `url` は PR の URL で、`pulls` は空。 */
  kind: QueueKind;
  title: string | null;
  url: string;
  owner: PersonaRef;
  /** 対応中の人格（直近に閉じた issue では空）。 */
  working: WorkingPersona[];
  /** 直近に閉じた issue なら、den が閉じたと知って並びから外した時刻。対応中なら null。 */
  closed_at: number | null;
  /** 直近に閉じた issue の、GitHub の閉じた理由（完了・見送り）。分からなければ null。対応中と PR の項目なら null。 */
  state_reason: IssueReason | null;
  /** PR の項目（#723）の状態。対応中なら `open`、直近に閉じたものならマージ済み（`merged`）か閉じた（`closed`。分からなければ null）。issue の項目なら null。 */
  pull_state: WorkPull["state"] | null;
  /** 対応中の PR の項目が、ドラフトの PR か（持っている結果から。#725）。直近に閉じたものと issue の項目は false。 */
  draft: boolean;
  /**
   * 閉じる PR。持っている結果から、ブランチの記録も結ぶ PR（`branchLinkable`）は `branch`（#1212）を、マージ先がデフォルトブランチ以外の PR は `non_default_base`（マージ先のブランチ。#734）を、
   * 変化量を取る PR（`diffTargets`）は `diff`（#1133）も持つ。オールグリーン（#1147。`showsAllGreen`）の PR は `all_green` を持つ。
   */
  pulls: Array<{ number: number; state: WorkPull["state"]; url: string; branch?: string; non_default_base?: string; diff?: DiffSize; all_green?: true }>;
  /** PR の項目の、記録も結ぶブランチ（#1212）。ほかは持たない。 */
  branch?: string;
  /** PR の項目のマージ先がデフォルトブランチ以外なら、そのブランチ（持っている結果から。#734）。ほかは持たない。 */
  non_default_base?: string;
  /** PR の項目の変化量（対応中と、マージされたもの。#1133）。取れていない PR と、ほかの項目は持たない。 */
  diff?: DiffSize;
  /** PR の項目がオールグリーンなら true（#1147）。ほかは持たない。 */
  all_green?: true;
  /** open な issue の項目を止めている issue（持っている結果から。閉じたものも。#1397）。ないものと、ほかの項目は持たない。 */
  blocked_by?: IssueBlocker[];
  /** 結んだ記録。リポジトリの記録は `repo`（記録のリポジトリの短縮名）も持つ。 */
  events: Array<PersonaEvent & { persona: string | null; persona_name: string | null; repo?: string; status?: TalkStatus }>;
  events_more: boolean;
  questions: Question[];
  /** レビューの指摘（`list_findings` の `rounds` と同じ形）。新しい `ISSUE_ROUNDS_SHOWN` 回まで、回の古い順。 */
  findings: FindingRound[];
  /** それより古い回があるか（古い回はイシューの詳細で見る）。 */
  findings_more: boolean;
};

/** 番号で引いたイシュー 1 件（`get_issue_log`）。`list_working_issues` の 1 件と同じ形で、`owner` は受け持ちがないか分からなければ null（一覧にもういない人格は名前が null）。 */
export type IssueLog = Omit<WorkingIssue, "owner"> & { owner: CreatorPersona | null };

/**
 * `IssueDesk.issueItems` に渡す、イシュー 1 件の分かっていること。`kept` は閉じたときに残した PR（den が持つ PR（新しい）を先に、持っていないものを残した分で足す）。
 * `range` は番号で引くときの、読む記録の範囲。
 */
type IssueItemParts<Owner> = {
  kind: QueueKind;
  owner: Owner;
  title: string | null;
  working?: WorkingPersona[];
  closedAt?: number | null;
  kept?: readonly ClosedPull[];
  reason?: IssueReason | null;
  pullState?: WorkPull["state"] | null;
  draft?: boolean;
  range?: { before?: number; limit: number };
};

/** `list_working_issues` が issue ごとに返す結んだ記録の件数。`get_issue_log` の既定の件数にも使う。 */
export const ISSUE_EVENTS_SHOWN = 20;
/** `get_issue_log` が 1 回に返す記録の件数の上限。 */
export const ISSUE_EVENTS_MAX = 200;
/** `list_working_issues` が issue ごとに読む、番号で取得した記録（結ぶかを確かめる前の候補）の上限。`get_issue_log` は、この件数ずつ読む。 */
const ISSUE_CANDIDATES = ISSUE_EVENTS_SHOWN * 4;
/** `list_working_issues` が issue ごとに返すレビューの指摘の回の数（新しいものから）。 */
export const ISSUE_ROUNDS_SHOWN = 3;

/** `list_work` の結果。issue と PR は持っている結果のうち open なものだけ。`*_at` は最後に問い合わせに成功した時刻で、まだなければ null。 */
export type RepoWorkSummary = {
  repo: string;
  repo_full: string;
  /** 返した結果のリビジョン（`daemon.work_rev` と同じ数）。 */
  work_rev: number;
  issues_at: number | null;
  pulls_at: number | null;
  /**
   * `external` は「外から」か。`later` は「要検討」のフラグか。`owner` は受け持ちの人格、`position` はその並びの中の 1 始まりの位置（受け持ちがなければどちらも null）。
   * `working` は対応中にした受け持ちの人格（対応中でなければ空）。
   * `created_by` は issue を立てた人格（den が記録した作成の記録から。人格が立てたと分からなければ null）。
   * `colleague` は、同僚（den を動かしている GitHub のアカウント以外の人）が立てた issue の作者（`colleagueOf`）。ほかは null。
   */
  issues: Array<
    Omit<WorkIssue, "author_avatar" | "state_reason" | keyof IssueEdits> & {
      external: boolean;
      later: boolean;
      owner: PersonaRef | null;
      position: number | null;
      working: WorkingPersona[];
      created_by: CreatorPersona | null;
      colleague: Colleague | null;
    }
  >;
  /** 人格の id ごとの並び（その人格が受け持つ issue と PR の番号を並びの順に）。一覧にいる人格だけ。PR の番号は `queue_pulls` にもある。 */
  queues: Record<string, number[]>;
  /** 並びに入っている PR の番号（issue を立てずに PR だけで作るもの。#723）。小さい順。 */
  queue_pulls: number[];
  /**
   * open な PR。`owner`・`position`・`working` は issue と同じ（PR を並びに入れていなければ null・null・空）。
   * `trusted` は、信頼するアカウント（den を動かしているアカウントと `trustedAccounts`）が立てた PR か（`trustedAuthor`）。コンソールは、この PR の行にだけマージ権の切り替えを出す（#721）。
   * `created_by` は PR を出した人格（den が記録した PR の作成から。人格が出したと分からなければ null）。issue の `created_by` と同じ形（#1028）。
   * `diff` は変化量で、変化量を取る PR（`diffTargets`）だけが持つ（#1133）。
   * `all_green` は、オールグリーンが立っているか（#1147。`showsAllGreen`。head が変わった印は見回りで外す）。
   */
  pulls: Array<WorkPull & { diff?: DiffSize; owner: PersonaRef | null; position: number | null; working: WorkingPersona[]; trusted: boolean; created_by: CreatorPersona | null; all_green: boolean }>;
  /** 閉じた PR を、閉じた時刻の新しい順に、直近の `CLOSED_SHOWN` 件まで。`diff` は `pulls` と同じ。 */
  closed_pulls: Array<WorkPull & { diff?: DiffSize }>;
  /**
   * 人格が本文かタイトルを書き換えた issue と PR の番号ごとの、最後の書き換えの連番（書き換えるたびに増える。時刻ではない）。直近の `REREAD_SHOWN_MS` の分だけ。
   * コンソールは、開いている本文の番号の値が読んだときから変わったら、本文を GitHub から引き直す（`get_issue`）。
   */
  rereads: Record<string, number>;
};

/** `set_later`・`accept_issue` の結果。`later` は付け外し・受け入れの後のフラグ、`work_rev` はその後の `list_work` のリビジョン。 */
export type LaterResult = { repo: string; repo_full: string; issue: number; later: boolean; work_rev: number };

/** `request_review` の結果。`persona` は検討を頼んだ人格（`name` は絵文字のない名前）。 */
export type ReviewResult = { repo: string; repo_full: string; issue: number; persona: { id: string; name: string } };

/** issue を立てた人格。`name` は絵文字のない名前（`WorkingPersona` と同じ）で、den の一覧にもういない人格なら null。 */
export type CreatorPersona = { id: string; name: string | null };

/** `list_closed_issues` の読み方。`before` は並びの位置（その手前から読む）。 */
export type ClosedQuery = { before: ClosedCursor | null; limit: number };

/**
 * `list_closed_issues` の 1 件。`kind` は issue か、issue のない閉じた PR（`pull`）。
 * `state_reason` は issue の閉じた理由（PR と、分からなければ null）、`pull_state` は PR の閉じ方（issue なら null）。
 * `owner` は閉じたときの受け持ちの人格（分からなければ null。一覧にもういない人格は名前が null）、`pulls` は issue を閉じる、閉じた PR（番号の順。PR なら空）。
 * `diff` はマージした PR の変化量。issue なら、閉じたマージ済みの PR の分を足したもの（#1375）。マージした PR がない行と、見送りで閉じた issue と、数えられない行にはない。
 */
export type ClosedIssueItem = {
  number: number;
  kind: QueueKind;
  title: string;
  closed_at: number;
  state_reason: IssueReason | null;
  pull_state: PullEnd | null;
  owner: CreatorPersona | null;
  pulls: ClosedPull[];
  diff?: DiffSize;
};

/** `list_closed_issues` の結果。`work_rev` は `list_work` と同じ。`more` はその先（古い側）にまだあるか。 */
export type ClosedIssueList = { repo: string; repo_full: string; work_rev: number; issues: ClosedIssueItem[]; more: boolean };

/** `list_closed_issues` の `limit` の上限。 */
export const CLOSED_MAX = 50;

export type IssueDeskDeps = {
  state: State;
  /** 連絡係を持つ den か。持たなければ検討の依頼を断る。 */
  liaison: boolean;
  github: GithubDesk;
  queue: QueueDesk;
  eventDesk: EventDesk;
  questionDesk: QuestionDesk;
  power: PowerDesk;
  personas: PersonaDesk;
  transcripts: TranscriptDesk;
};

export class IssueDesk {
  private readonly events: Events;
  private readonly now: () => number;
  private readonly github: GithubDesk;
  private readonly desk: QueueDesk;

  constructor(private readonly deps: IssueDeskDeps) {
    this.events = deps.state.core.events;
    this.now = deps.state.core.now;
    this.github = deps.github;
    this.desk = deps.queue;
  }

  /**
   * 持っている結果から、リポジトリの open な issue と PR を、`den.db` に残した分から直近の閉じた PR（`CLOSED_SHOWN` 件）を返す。`repos.json` にないリポジトリは `not_found`。
   * GitHub には問い合わせない。
   */
  async work(repoName: string): Promise<RepoWorkSummary> {
    const { repo, repos } = await this.listed(repoName);
    // サポートはリポジトリを持たないので、issue も PR もない
    if (isSupport(repo)) return { repo: repo.name, repo_full: repo.fullName, work_rev: this.deps.state.workState.rev(repo.fullName), issues_at: null, pulls_at: null, issues: [], queues: {}, queue_pulls: [], pulls: [], closed_pulls: [], rereads: {} };
    const homeRepos = await this.deps.state.core.workingRepos();
    // リビジョンは内容を読む前に読む
    const rev = this.deps.state.workState.rev(repo.fullName);
    const closed = this.deps.state.workState.closedPulls(repo.fullName).pulls;
    const held = this.deps.state.workState.get(repo.fullName);
    const status = this.deps.state.states.of(repo.fullName, this.github.statusContext(repo.fullName));
    const names = this.deps.state.core.personaNames(repos);
    const { owners, queues, pulls: queuedPulls } = this.deps.state.ownership.queuesOf(repo, names);
    const creators = this.deps.state.creators.of(repo.fullName);
    const pullCreators = this.deps.state.pullCreators.of(repo.fullName);
    const viewer = this.deps.state.workState.viewer();
    // PR を立てたのが信頼するアカウントか（`trustedAuthor` と同じ決め方）。手がかりは PR ごとに作らず 1 回だけ作る
    const trusted = this.github.statusContext(repo.fullName, true).trusted;
    const targets = this.github.diffTargets(repo, homeRepos);
    const diffOf = (number: number) => this.diffField(repo, number, targets.get(number));
    const greens = this.deps.state.ownership.greenMarks(repo.fullName);
    return {
      repo: repo.name,
      repo_full: repo.fullName,
      work_rev: rev,
      issues_at: held?.issues_at ?? null,
      pulls_at: held?.pulls_at ?? null,
      issues: (held?.issues ?? [])
        .filter((issue) => issue.state === "open")
        .map((issue) => {
          const { author_avatar, state_reason: _reason, ...rest } = withoutEdits(issue);
          const created_by = creatorOf(creators.get(issue.number)?.persona, names);
          const colleague = colleagueOf({ author: issue.author, author_avatar }, created_by !== null, viewer);
          const { external, later } = status(issue);
          const { owner, position, working } = owners.get(issue.number) ?? NO_OWNER;
          return { ...rest, external, later, owner, position, working, created_by, colleague };
        }),
      queues,
      queue_pulls: queuedPulls,
      pulls: (held?.pulls ?? []).filter((pull) => pull.state === "open").map((pull) => ({ ...pull, ...diffOf(pull.number), ...(owners.get(pull.number) ?? NO_OWNER), trusted: trusted?.(pull.author ?? null) ?? false, created_by: creatorOf(pullCreators.get(pull.number), names), all_green: showsAllGreen(greens, pull) })),
      closed_pulls: closed.map((pull) => ({ ...pull, ...diffOf(pull.number) })),
      rereads: this.github.rereadsOf(repo.fullName),
    };
  }

  /**
   * コンソールで一覧の列を引いたとき（`refresh_work`。#1430）。リポジトリの issue と PR を、見回りを待たずに GitHub から問い合わせ直し、`work` と同じものを返す。
   * オフラインのリポジトリも問い合わせる（見回りは、オンラインの人格のいるリポジトリしか問い合わせ直さない）。
   * 問い合わせ直せなければ `github_failed`（`GithubDesk.refresh`）。`repos.json` にないリポジトリは `not_found`。
   */
  async refreshWork(repoName: string): Promise<RepoWorkSummary> {
    const { repo } = await this.listed(repoName);
    if (!isSupport(repo)) await this.github.refresh(repo);
    return this.work(repoName);
  }

  /**
   * リポジトリの閉じた issue と、issue のない閉じた PR を、閉じた時刻の新しい順に（`list_closed_issues`。#1151）。`repos.json` にないリポジトリは `not_found`。
   * `den.db` に残した分から返し、GitHub には問い合わせない。
   */
  async closedIssues(repoName: string, { before, limit }: ClosedQuery): Promise<ClosedIssueList> {
    const { repo, repos } = await this.listed(repoName);
    if (isSupport(repo)) return { repo: repo.name, repo_full: repo.fullName, work_rev: this.deps.state.workState.rev(repo.fullName), issues: [], more: false };
    // リビジョンは内容を読む前に読む
    const rev = this.deps.state.workState.rev(repo.fullName);
    const { items, more } = this.deps.state.workState.closedItems(repo.fullName, before, limit);
    const names = this.deps.state.core.personaNames(repos);
    const owners = this.deps.state.working.closedOwners(repo.fullName, items.map((item) => (item.kind === "issue" ? item.number : item.pull.number)));
    const ownerOf = (number: number) => creatorOf(owners.get(number), names);
    // マージした PR の変化量。数えられない PR は足さない
    const diffOf = (numbers: readonly number[]) => {
      const diff = sumDiff(numbers.flatMap((n) => this.deps.state.workState.diff(repo.fullName, n, "merged", repo.excludedDirs) ?? []));
      return diff ? { diff } : {};
    };
    const issues = items.map((item): ClosedIssueItem => {
      if (item.kind === "issue") {
        const { number, title, state_reason, pulls } = item;
        // 見送りで閉じた issue には出さない
        const merged = state_reason === "not_planned" ? [] : pulls.filter((pull) => pull.state === "merged").map((pull) => pull.number);
        return { number, kind: "issue", title, closed_at: item.closed_at!, state_reason, pull_state: null, owner: ownerOf(number), pulls, ...diffOf(merged) };
      }
      const { number, title, state } = item.pull;
      const merged = state === "merged";
      return { number, kind: "pull", title, closed_at: item.pull.closed_at!, state_reason: null, pull_state: merged ? "merged" : "closed", owner: ownerOf(number), pulls: [], ...(merged ? diffOf([number]) : {}) };
    });
    return { repo: repo.name, repo_full: repo.fullName, work_rev: rev, issues, more };
  }

  /** `repos.json` の短縮名のリポジトリ（サポートも。`repos` は空）と、`repos.json` の全リポジトリ。なければ `not_found`。 */
  private async listed(repoName: string): Promise<{ repo: Repo; repos: Repo[] }> {
    const support = this.deps.state.core.supportRepo();
    if (support && repoName === support.name) return { repo: support, repos: [] };
    const repos = await this.deps.state.core.repos();
    const repo = repos.find((row) => row.name === repoName);
    if (!repo) throw new DenError("not_found", `リポジトリが見つかりません: ${repoName}`);
    return { repo, repos };
  }

  /** PR の変化量のフィールド。`state` が null か、変化量を持っていなければ空。 */
  private diffField(repo: Repo, number: number, state: "open" | "merged" | null | undefined): { diff?: DiffSize } {
    const diff = state ? this.deps.state.workState.diff(repo.fullName, number, state, repo.excludedDirs) : null;
    return diff ? { diff } : {};
  }

  /**
   * issue の「要検討」を付け外しする（`set_later`）。`repoName` は `repos.json` の短縮名か `owner/repo`。
   * 変わったら、`list_work` のリビジョンを上げ、リポジトリのメインの記録に「#n を要検討にした」「#n を Ready にした」を残す。
   * 付けるのは open な issue だけ、外すのは閉じた issue も受け付ける。持っている結果にない番号は GitHub で 1 件引いて確かめる。
   * 「外から」の issue と、付けるときの閉じている issue は `conflict`、issue でない番号（PR、ない番号）は `invalid`、確かめられなければ `github_failed`。
   * 「要検討」はアサインの目安で、アサインと担当の issue の検出の仕方は変えない。
   * 「要検討」にしたら、リポジトリの人格の `issues` のマージ権からその issue を外す（`MergeRights.dropRepo`）。Ready に戻しても付け直さない。
   */
  async setLater(repoName: string, issue: unknown, later: unknown): Promise<LaterResult> {
    const number = issueArg(issue);
    if (typeof later !== "boolean") throw new DenError("invalid", "later は true か false です");
    const repo = await this.deps.state.core.repoNamed(repoName);
    await this.github.refreshStale(repo);
    // 呼んだ人格は分からないので、立てたばかりの issue はオンラインの人格すべてのトランスクリプトを読む
    const { status } = await this.desk.requireIssue(repo, number, !later, "all");
    if (status.external || status.accepted_at === null) throw new DenError("conflict", externalMessage(number));
    if (status.later !== later) {
      this.deps.state.states.setLater(repo.fullName, number, later, status.accepted_at, this.now());
      this.deps.state.workState.touch(repo.fullName);
      this.deps.state.core.addRepoEvent(repo, later ? `#${number} を要検討にした` : `#${number} を Ready にした`, ["den"], issueUrl(repo, number));
    }
    // Ready に戻しても付け直さない。並びからも外す
    if (later) {
      await this.deps.state.core.locked(async () => {
        // 並びから外せなくても（den.db）、マージ権の片付けまで進める
        try {
          if (this.deps.state.working.clear(repo.fullName, [number]).length > 0) this.deps.state.workState.touch(repo.fullName);
        } catch (error) {
          console.error(`working: ${repo.fullName}: 要検討にした #${number} をキューから削除できません:`, error);
        }
        if (this.deps.state.mergeRights.dropRepo(repo, [number], "要検討にした")) this.deps.state.core.bumpPersonas();
      }, false);
    }
    return { repo: repo.name, repo_full: repo.fullName, issue: number, later, work_rev: this.deps.state.workState.rev(repo.fullName) };
  }

  /**
   * issue か PR を 1 件、本文まで返す（`get_issue`）。コンソールから呼ぶ。`repoName` は `repos.json` の短縮名か `owner/repo`。
   * 毎回 GitHub で引く。issue の状態（「外から」「要検討」、閉じたもの）によらず返す。PR も、閉じたものとマージしたものを返す。
   * ない番号は `invalid`、引けなければ `github_failed`。
   */
  async getIssue(repoName: string, issue: unknown): Promise<IssueDetail> {
    const number = issueArg(issue);
    const repo = await this.deps.state.core.repoNamed(repoName);
    if (isSupport(repo)) throw new DenError("invalid", SUPPORT_NO_ISSUES);
    const found = await this.deps.state.workState.issueDetail(repo.fullName, number);
    if (found === null) throw new DenError("github_failed", `#${number} を GitHub から取得できませんでした`);
    if (found === "gone") throw new DenError("invalid", `#${number} は issue でも PR でもありません（ない番号です）`);
    return found;
  }

  /**
   * 「外から」の issue を受け入れ、Ready にする（`accept_issue`）。コンソールから呼ぶ。`repoName` は `repos.json` の短縮名か `owner/repo`。
   * 受け入れた時刻は、呼ばれたときに持っていた結果（なければ GitHub で引いた結果）のその issue の最新の変更の時刻（本文の編集、タイトルの変更、作られた時刻のうち一番新しいもの。どれもなければ今）にし、「要検討」のフラグを外す。
   * コンソールで見ていない後の編集までは受け入れず、den の時計の遅れにも左右されない。`list_work` のリビジョンを上げ、リポジトリのメインの記録に「#n を受け入れた」を残す。
   * 受け入れるのは open な issue だけ。「外から」でない issue と閉じている issue は `conflict`、issue でない番号は `invalid`、確かめられなければ `github_failed`。
   */
  async acceptIssue(repoName: string, issue: unknown): Promise<LaterResult> {
    const number = issueArg(issue);
    const repo = await this.deps.state.core.repoNamed(repoName);
    // 取り直しや見回りで結果が入れ替わっても、押したときにコンソールに出ていた結果の時刻で受け入れる
    const shown = this.deps.state.workState.get(repo.fullName)?.issues.find((row) => row.number === number);
    await this.github.refreshStale(repo);
    const { issue: found, status } = await this.desk.requireIssue(repo, number);
    if (!status.external) throw new DenError("conflict", `#${number} は「外から」の issue ではありません`);
    const seen = shown ?? found;
    const times = [seen.edits[0]?.at, seen.renames[0]?.at, seen.created_at ?? undefined].filter((at): at is number => at !== undefined);
    this.deps.state.states.accept(repo.fullName, number, times.length > 0 ? Math.max(...times) : this.now(), this.now());
    this.deps.state.workState.touch(repo.fullName);
    this.deps.state.core.addRepoEvent(repo, `#${number} を受け入れた`, ["den"], issueUrl(repo, number));
    return { repo: repo.name, repo_full: repo.fullName, issue: number, later: false, work_rev: this.deps.state.workState.rev(repo.fullName) };
  }

  /**
   * 「要検討」の issue の検討を人格に頼む（`request_review`）。コンソールから呼ぶ。`repoName` は `repos.json` の短縮名か `owner/repo`。
   * 頼む先は、その issue を立てた同じリポジトリの人格（ほかのリポジトリの人格が立てたか、一覧にいなければ、リポジトリのメイン）。オフラインならオンにし、連絡係で知らせる（接続し終わってから届く）。
   * 頼む先を決める前に、オンラインの人格のトランスクリプトの読みかけの分を読み、番号の分からない作成を結び付ける（URL を出さずに立てた issue のため）。
   * リポジトリのメインの記録に「#n の検討を <名前> に頼んだ」を残す。issue の状態は変えない。まだ届けていない同じ人格・同じ issue の依頼があれば、重ねない。
   * 頼めるのは open な「要検討」の issue だけ。「要検討」でない issue と閉じている issue は `conflict`、issue でない番号は `invalid`、確かめられなければ `github_failed`。
   * 連絡係を持たない den（`DEN_LIAISON=false`）では届けられないので `unavailable`。
   */
  async requestReview(repoName: string, issue: unknown): Promise<ReviewResult> {
    const number = issueArg(issue);
    const repo = await this.deps.state.core.repoNamed(repoName);
    if (!this.deps.liaison) throw new DenError("unavailable", "連絡係を起動しない設定（DEN_LIAISON=false）なので、検討を頼めません");
    await this.github.refreshStale(repo);
    const { issue: found, status } = await this.desk.requireIssue(repo, number);
    if (status.external || !status.later) throw new DenError("conflict", `#${number} は「要検討」の issue ではありません`);
    // 立てた人格がまだ分からないときだけ、トランスクリプトの読みかけの分を読み、番号の分からない作成と結び付けてから決める。
    // 番号の分からない作成は読んだ後に積まれるので、読む前の hasPending では見分けられない（linkCreations は積まれていなければ何もしない）
    if (!this.deps.state.creators.of(repo.fullName).has(number)) {
      await this.deps.transcripts.catchUpTranscripts(null);
      this.deps.state.ownership.linkCreations(repo.fullName, [found]);
    }
    const creator = this.deps.state.creators.of(repo.fullName).get(number)?.persona;
    const entries = this.deps.state.core.records(await this.deps.state.core.availableRepos());
    // ほかのリポジトリの人格が立てた issue は、その issue のあるリポジトリのメインが受け持つ
    const entry =
      entries.find(([record]) => record.id === creator && record.repo === repo.name) ?? entries.find(([record]) => record.id === repo.name);
    if (!entry) throw new DenError("not_found", `${repo.name} の人格が見つかりません`);
    const [target, home] = entry;
    // オフラインならオンにする（オンライン・接続中・エラーなら何もしない。実行中のプロセスは止めない）。オンにできなければ、お知らせも記録も残さない
    await this.deps.power.switchOn(target.id);
    const name = plainName(home, target.role);
    const url = issueUrl(repo, number);
    // タイトルは持っている結果（古いことも、外から書き換えられることもある）なので、お知らせには入れない
    this.deps.state.noticeQueue.notifyQueue("review", target.id, url, reviewText(number, url));
    this.deps.state.core.addRepoEvent(repo, `#${number} の検討を ${name} に頼んだ`, ["den"], url);
    return { repo: repo.name, repo_full: repo.fullName, issue: number, persona: { id: target.id, name } };
  }

  /**
   * 人格がリポジトリの open な issue の状態とキューを読む（`list_issues`）。`repoName` を省けば `id` の人格のリポジトリ。
   * den の持っている結果（`list_work` と同じ）から返し、GitHub には問い合わせない。本文は返さない。番号の順。
   * 「外から」の issue は、番号と状態だけを返す（タイトルとラベルにも外の人の文が入るので読ませない）。
   * `issues_at` はその issue の一覧を最後に問い合わせた時刻で、まだなければ null（issue は空）。
   */
  async listIssues(
    id: string,
    repoName: string | undefined,
    filter: IssueFilter,
  ): Promise<{ id: string; repo: string; repo_full: string; issues_at: number | null; pulls_at: number | null; issues: IssueListItem[] }> {
    const [record, own] = await this.deps.state.core.resolve(id, true);
    const repo = repoName === undefined ? own : await this.deps.state.core.repoNamed(repoName);
    if (isSupport(repo)) throw new DenError("invalid", SUPPORT_NO_ISSUES);
    const held = this.deps.state.workState.get(repo.fullName);
    // owner は owner/repo（そのメイン）でも渡せるので、人格の id に直してから比べる
    const ownerId = filter.owner === undefined ? undefined : (await this.deps.state.core.resolve(filter.owner, true))[0].id;
    const open = (held?.issues ?? []).filter((issue) => issue.state === "open");
    let status = this.deps.state.states.of(repo.fullName, this.github.statusContext(repo.fullName));
    // 受け入れていない issue があれば、立てたばかりの自分の issue かもしれないので、呼んだ人格のトランスクリプトの読みかけの分を読み、
    // 番号の分からない作成と結び付けてから決め直す（`requireIssue` と同じ。なければ読まない）
    if (open.some((issue) => status(issue).accepted_at === null)) {
      await this.deps.transcripts.catchUpTranscripts(record);
      this.deps.state.ownership.linkCreations(repo.fullName);
      status = this.deps.state.states.of(repo.fullName, this.github.statusContext(repo.fullName));
    }
    // den を動かしているアカウントが分からない間は、受け入れた後にそのアカウント以外が書き換えたかもしれない issue も「外から」として扱う（`MergeDesk` の `heldBack` と同じ）
    const strict = this.deps.state.workState.viewer() === null ? this.deps.state.states.of(repo.fullName, this.github.statusContext(repo.fullName, true)) : null;
    const { owners } = this.deps.state.ownership.queuesOf(repo, this.deps.state.core.personaNames(await this.deps.state.core.repos()));
    const full = repo.fullName.toLowerCase();
    const openPulls = (held?.pulls ?? []).filter((pull) => pull.state === "open");
    const wanted = filter.issues ? new Set(filter.issues) : null;
    const items: IssueListItem[] = [];
    for (const issue of [...open].sort((a, b) => a.number - b.number)) {
      if (wanted && !wanted.has(issue.number)) continue;
      const { external, later } = status(issue);
      const stage: IssueStage = external || strict?.(issue).rewritten ? "external" : later ? "later" : "ready";
      if (filter.state !== undefined && filter.state !== stage) continue;
      const { owner, position, working } = owners.get(issue.number) ?? NO_OWNER;
      if (ownerId !== undefined && owner?.id !== ownerId) continue;
      if (stage === "external") {
        items.push({ number: issue.number, state: "external" });
        continue;
      }
      const right = owner ? this.deps.state.mergeRights.of(owner.id) : null;
      items.push({
        number: issue.number,
        title: issue.title,
        state: stage,
        labels: issue.labels,
        assignees: issue.assignees,
        owner,
        position,
        working: working.length > 0,
        pulls: openPulls
          .filter((pull) => pull.closes.some((ref) => ref.repo.toLowerCase() === full && ref.number === issue.number))
          .map((pull) => pull.number)
          .sort((a, b) => a - b),
        merge: right !== null && right.mode === "issues" && right.issues.includes(issue.number),
      });
    }
    return { id: record.id, repo: repo.name, repo_full: repo.fullName, issues_at: held?.issues_at ?? null, pulls_at: held?.pulls_at ?? null, issues: items };
  }

  /**
   * コンソールのホームの対応中の issue（`list_working_issues`）。オンラインの人格が対応中にした（`set_active`）issue を、リポジトリの短縮名、番号の順に。
   * issue ごとに、タイトル（持っている結果になければ null）、受け持ち、対応中、閉じる PR（番号、状態、URL。番号の順）、結んだ記録（新しい順に `ISSUE_EVENTS_SHOWN` 件まで）、
   * 結んだ答えを待つ質問（質問の文の手がかり。番号の順）、レビューの指摘（新しい `ISSUE_ROUNDS_SHOWN` 回まで、回の古い順。`findings_more` はそれより古い回があるか）を添える。
   * 指摘を記録したり状態を替えたりすると人格の一覧のリビジョンが上がるので、ホームのリビジョン（`personas`）も変わる。
   * 対応中の後ろに、受け持ちのあった issue のうち直近に閉じたもの（閉じた時刻の新しい順に `CLOSED_ISSUES_SHOWN` 件。全リポジトリで）を同じ形で足す（`working` は空、`closed_at` は閉じた時刻）。
   */
  async workingIssues(): Promise<{ issues: WorkingIssue[] }> {
    const repos = await this.deps.state.core.workingRepos();
    const names = this.deps.state.core.personaNames(repos);
    // リポジトリごとの、変化量を添える PR の番号
    const targets = new Map<string, ReturnType<GithubDesk["diffTargets"]>>();
    const diffState = (repo: Repo, number: number) => {
      let found = targets.get(repo.fullName);
      if (!found) targets.set(repo.fullName, (found = this.github.diffTargets(repo, repos)));
      return found.get(number) ?? null;
    };
    const item = this.issueItems(repos, names, diffState);
    const ownerOf = (id: string): PersonaRef => ({ id, name: names.get(id)! });
    const issues: WorkingIssue[] = [];
    for (const repo of repos) {
      const started = this.deps.personas.startedRows(repo, names);
      if (started.length === 0) continue;
      const titles = this.deps.state.workState.titles(repo.fullName);
      // 対応中の PR の状態は、持っている結果（見回りの前で、閉じたと知る前のこともある）を先に、なければ open。ドラフトかも持っている結果から
      const heldPulls = new Map((this.deps.state.workState.get(repo.fullName)?.pulls ?? []).map((pull) => [pull.number, pull] as const));
      for (const row of started) {
        const pull = row.kind === "pull" ? heldPulls.get(row.number) : undefined;
        const owner = ownerOf(row.persona);
        issues.push(
          item(repo, row.number, {
            kind: row.kind,
            owner,
            title: titles.get(row.number) ?? null,
            working: [{ ...owner, at: row.working_at! }],
            pullState: pull?.state ?? "open",
            draft: pull?.draft === true,
          }),
        );
      }
    }
    for (const { row, repo } of this.github.recentlyClosed(repos, names)) {
      const owner = ownerOf(row.persona);
      if (row.kind === "pull") {
        // 閉じた PR（#723）。閉じ方は持っている結果を先に、なければ閉じたときに残したもの
        const pull = this.deps.state.workState.get(repo.fullName)?.pulls.find((found) => found.number === row.number);
        issues.push(item(repo, row.number, { kind: "pull", owner, title: pull?.title || row.title, closedAt: row.closed_at, pullState: pull?.state ?? row.pull_state }));
        continue;
      }
      // 閉じた理由は、持っている結果（閉じた後に理由を変えたかもしれない）を先に、なければ閉じたときに残したもの
      const held = this.deps.state.workState.get(repo.fullName)?.issues.find((issue) => issue.number === row.number);
      issues.push(item(repo, row.number, { kind: "issue", owner, title: held?.title ?? row.title, closedAt: row.closed_at, kept: row.pulls, reason: held?.state_reason ?? row.reason }));
    }
    return { issues };
  }

  /**
   * 番号で引いたイシュー 1 件（`get_issue_log`。#1150）。対応中か、キューにあるか、段階（Ready・要検討・外から）、閉じたかによらず、`list_working_issues` の 1 件と同じ形で返す。
   * PR の番号も受け、PR 自身の項目（`kind` が `pull`）にする。`repoName` は `repos.json` の短縮名か `owner/repo`。
   * 持っている結果と `den.db` に残した分から返し、GitHub には問い合わせない。どちらにもない番号は `not_found`。
   * 記録は `limit` 件まで。`before` はその `seq` より古いもの（さかのぼって読む）。
   */
  async issueLog(repoName: string, issue: unknown, before?: number, limit = ISSUE_EVENTS_SHOWN): Promise<IssueLog> {
    const number = issueArg(issue);
    const repo = await this.deps.state.core.repoNamed(repoName);
    const repos = (await this.deps.state.core.repos()).filter((row) => !isSupport(row));
    const names = this.deps.state.core.personaNames(repos);
    const held = this.deps.state.workState.get(repo.fullName);
    const related = this.deps.state.workState.closedRelated(repo.fullName, number);
    const same = (row: { number: number }) => row.number === number;
    // 持っている結果（新しい）を先に、なければ残した閉じたもので決める
    const pull = held?.pulls.find(same) ?? related.find(same);
    const found = held?.issues.find(same) ?? (pull ? null : this.deps.state.workState.closedIssue(repo.fullName, number));
    const queued = this.deps.state.working.owner(repo.fullName, number);
    const ended = this.deps.state.working.closedRow(repo.fullName, number);
    const row = queued ?? ended;
    const kind: QueueKind | undefined = pull ? "pull" : found ? "issue" : row?.kind;
    if (kind === undefined) throw new DenError("not_found", `#${number} が見つかりません`);
    // 残した閉じた issue は `state` を持たない
    const open = pull ? pull.state === "open" : found ? "state" in found && found.state === "open" : queued !== null;
    // 閉じたときの受け持ちと PR は、開き直したものには使わない
    const last = open ? null : ended;
    const owner = creatorOf(queued?.persona ?? last?.persona, names);
    const item = this.issueItems(repos, names, (_repo, _number, state) => (state === "closed" ? null : state), { repo: repo.fullName, pulls: related, pull: kind === "pull" ? number : null });
    const shown = pull ?? found;
    return item(repo, number, {
      kind,
      owner,
      title: shown?.title || last?.title || null,
      working: open && queued && queued.working_at !== null && owner?.name ? [{ id: owner.id, name: owner.name, at: queued.working_at }] : [],
      closedAt: open ? null : (shown?.closed_at ?? last?.closed_at ?? (shown && "updated_at" in shown ? shown.updated_at : null)),
      kept: last?.pulls,
      reason: open ? null : (found?.state_reason ?? last?.reason ?? null),
      pullState: pull?.state ?? (open ? "open" : (last?.pull_state ?? null)),
      draft: pull?.draft === true,
      range: { before, limit },
    });
  }

  /**
   * コンソールに出すイシュー 1 件（`list_working_issues` と `get_issue_log`）を組み立てる関数を作る。`names` は人格の id ごとの名前。
   * `diffState` は、変化量を添える PR なら、どちらの状態の変化量を読むかを返す。`focus` は `linker` に渡す。
   */
  private issueItems(
    repos: Repo[],
    names: ReadonlyMap<string, string>,
    diffState: (repo: Repo, number: number, state: WorkPull["state"] | null) => "open" | "merged" | null,
    focus?: LinkFocus,
  ) {
    const { link, linkOwned, pullsOf } = this.deps.eventDesk.linker(repos, focus);
    const shortOf = new Map(repos.map((repo) => [repo.fullName.toLowerCase(), repo.name] as const));
    // リポジトリごとの、人格と答えを待つ質問とオールグリーンの印（#1147）。対応中と閉じた issue で分け合う
    const contexts = new Map<string, { personas: string[]; questions: Question[]; greens: Map<number, AllGreenMark> }>();
    const contextOf = (repo: Repo) => {
      let found = contexts.get(repo.fullName);
      if (!found) {
        const personas = this.deps.state.core.store.all().filter((record) => record.repo === repo.name).map((record) => record.id);
        found = { personas, questions: this.deps.state.questions.list(personas, true), greens: this.deps.state.ownership.greenMarks(repo.fullName) };
        contexts.set(repo.fullName, found);
      }
      return found;
    };
    return <Owner extends CreatorPersona | null>(
      repo: Repo,
      number: number,
      { kind, owner, title, working = [], closedAt = null, kept = [], reason = null, pullState = null, draft = false, range }: IssueItemParts<Owner>,
    ): Omit<WorkingIssue, "owner"> & { owner: Owner } => {
      const { personas, questions, greens } = contextOf(repo);
      const key = `${repo.fullName}#${number}`;
      // PR の項目（#723）には閉じる PR を並べない
      const pulls = kind === "pull" ? [] : pullsClosing(pullsOf(repo.fullName), repo.fullName, number, kept);
      // 番号で取得した記録のうち、結んだ issue にこの issue があるものだけ（番号が同じ PR と取り違えない）
      // PR（PR の項目は自身、issue の項目は閉じる PR）のブランチの記録も取得する（#724）。fork から出た PR と、デフォルトブランチから出た PR のブランチは取得しない
      const known = pullsOf(repo.fullName);
      const branchOf = (at: number) => {
        const pull = known.get(at);
        return pull && branchLinkable(pull) ? { branch: pull.branch } : {};
      };
      const branchesOfPulls = [...new Set([...(kind === "pull" ? [number] : []), ...pulls.map((pull) => pull.number)].flatMap((at) => branchOf(at).branch ?? []))];
      const shown = range?.limit ?? ISSUE_EVENTS_SHOWN;
      const numbers = [number, ...pulls.map((pull) => pull.number)];
      const linked: ReturnType<Events["referring"]> = [];
      let before = range?.before;
      let unread: boolean;
      do {
        const candidates = this.events.referring(repo.fullName, numbers, personas, ISSUE_CANDIDATES, branchesOfPulls, before);
        const seqs = candidates.map(({ event }) => event.seq);
        const refs = this.events.refsOf(seqs);
        const branches = this.events.branchesOf(seqs);
        // 人格どうしのメッセージは、メッセージの記録で 1 通 1 件（list_timeline と同じ）
        linked.push(...candidates.filter(({ persona, repo, event }) => linkOwned(persona, refs.get(event.seq) ?? [], repo, branches.get(event.seq)).includes(key)));
        unread = candidates.length >= ISSUE_CANDIDATES;
        before = seqs.at(-1);
        // 番号で引くときは、結ばない候補が続いても続きを読めるよう、件数がそろうか候補が尽きるまで読む
      } while (range && unread && linked.length <= shown);
      const rounds = this.deps.state.findings.list(repo.fullName, number, null, (window) => this.deps.questionDesk.skillArgsOf(repo.fullName, window));
      // マージ先がデフォルトブランチ以外の PR は、そのブランチ（#734。持っている結果から）
      const baseOf = (at: number) => {
        const base = known.get(at)?.non_default_base;
        return base ? { non_default_base: base } : {};
      };
      const diffOf = (at: number, now: WorkPull["state"] | null) => this.diffField(repo, at, diffState(repo, at, now));
      // オールグリーン（#1147）は、持っている結果で open な PR に立っている印（印はリポジトリごとに 1 回だけ読む）
      const greenOf = (at: number) => (showsAllGreen(greens, known.get(at)) ? { all_green: true as const } : {});
      // 止めている issue（#1397）は、持っている結果で open な issue の分だけ
      const blockers = kind === "issue" && closedAt === null ? this.deps.state.workState.get(repo.fullName)?.issues.find((row) => row.number === number && row.state === "open")?.blocked_by : undefined;
      return {
        repo: repo.name,
        repo_full: repo.fullName,
        issue: number,
        kind,
        title,
        url: itemUrl(repo, number, kind),
        owner,
        working,
        closed_at: closedAt,
        state_reason: reason,
        pull_state: kind === "pull" ? pullState : null,
        draft: kind === "pull" && closedAt === null && draft,
        pulls: pulls.map((pull) => ({ number: pull.number, state: pull.state, url: pull.url, ...branchOf(pull.number), ...baseOf(pull.number), ...diffOf(pull.number, pull.state), ...greenOf(pull.number) })),
        ...(kind === "pull" ? { ...branchOf(number), ...baseOf(number), ...diffOf(number, pullState), ...greenOf(number) } : {}),
        ...(blockers ? { blocked_by: blockers } : {}),
        events: this.deps.eventDesk.withStatus(
          linked.slice(0, shown).map(({ persona, repo: owner, event }) => ({
            ...event,
            persona,
            persona_name: persona === null ? null : names.get(persona) ?? persona,
            // リポジトリの記録は、記録のリポジトリ（列のリポジトリと違うことがある）
            ...(owner === null ? {} : { repo: shortOf.get(owner.toLowerCase()) ?? owner }),
          })),
        ),
        // 候補を上限まで読んだら、その先に結んだ記録が残っているかもしれない
        events_more: linked.length > shown || unread,
        questions: questions.filter((question) => link(question.persona, textRefs(question.text)).includes(key)),
        findings: rounds.slice(-ISSUE_ROUNDS_SHOWN),
        findings_more: rounds.length > ISSUE_ROUNDS_SHOWN,
      };
    };
  }
}

/** 人格の id に名前を添える。id がなければ null、一覧（`names`）にもういない人格は名前を null に。 */
function creatorOf(id: string | undefined, names: ReadonlyMap<string, string>): CreatorPersona | null {
  return id === undefined ? null : { id, name: names.get(id) ?? null };
}

/** 検討の依頼（`request_review`）の、人格に送るお知らせの文。 */
export function reviewText(number: number, url: string): string {
  return `den から、検討の依頼です。\n#${number}（${url}）を、利用者と決めることを整理して相談してください。利用者が Ready にすると決めたら、set_later で later: false にしてください。`;
}
