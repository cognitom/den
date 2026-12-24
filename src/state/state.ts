// 状態のオブジェクト（`den.db` のテーブルのクラスと記録の部品）のまとまり。`Manager` が 1 つ作り、部品（`desk/`）は同じものを受け取って使う。

import { AllGreens } from "./all-green.ts";
import { ClosedIssues } from "./closed-issues.ts";
import { ClosedPulls } from "./closed-pulls.ts";
import { Core, type CoreDeps } from "./core.ts";
import { IssueCreators, PullCreators } from "./creators.ts";
import { EmergencyStops } from "./emergency-stops.ts";
import { FindingNotices } from "./finding-notices.ts";
import { Findings } from "./findings.ts";
import { IssueStates } from "./issue-state.ts";
import { IssueWaits } from "./issue-waits.ts";
import { LoginNotices } from "./login-expiry.ts";
import { MergeGrants } from "./merge-grants.ts";
import { MergeRights } from "./merge-rights.ts";
import { NoticeQueue } from "./notice-queue.ts";
import { OngoingMeeting } from "./ongoing-meeting.ts";
import { Ownership } from "./ownership.ts";
import { Peers } from "./peers.ts";
import { type PushOptions, Pushes } from "./push.ts";
import { Questions } from "./questions.ts";
import { Queues } from "./queues.ts";
import { RepoRevs } from "./repo-revs.ts";
import { bunGh, Work } from "./work.ts";

export type State = {
  /** ロック、人格とリポジトリの一覧、記録の追加、変化の知らせ。 */
  readonly core: Core;
  /** 受けたメッセージの送り主のアドレスと名前の対応。 */
  readonly peers: Peers;
  /** リポジトリの issue と PR の状態。 */
  readonly workState: Work;
  /** issue の受け持ちと人格ごとの並び（「キュー」）と対応中。 */
  readonly working: Queues;
  /** 人格が立てた issue。 */
  readonly creators: IssueCreators;
  /** 人格が作った PR（#786）。 */
  readonly pullCreators: PullCreators;
  /** PR のオールグリーン（#1147）。 */
  readonly greens: AllGreens;
  /** 止めている issue を待っている issue の印。止めていた issue が閉じたお知らせを届けたら消す。 */
  readonly waits: IssueWaits;
  /** 緊急停止中のリポジトリ（#1337）。 */
  readonly stops: EmergencyStops;
  /** issue の「要検討」のフラグと受け入れた時刻。 */
  readonly states: IssueStates;
  /** issue ごとのレビューの指摘。 */
  readonly findings: Findings;
  readonly questions: Questions;
  /** Claude のサインインの期限を知らせたプロファイル（#1407）。通知の番号から、サインインし直すプロファイルを引く。 */
  readonly loginNotices: LoginNotices;
  /** まだ届けていない、見送りの指摘を採用か別イシューに替えたお知らせ。届けたら消す。 */
  readonly findingNotices: FindingNotices;
  /** 質問のリビジョン（`daemon.questions_rev`）。 */
  readonly questionsRevs: RepoRevs;
  /** 今開いている会議。書くのは `MeetingDesk` だけで、ほかは読むだけにする。 */
  readonly ongoing: OngoingMeeting;
  /** お知らせの送信待ち。 */
  readonly noticeQueue: NoticeQueue;
  /** 人格ごとのマージ権の記録。 */
  readonly mergeRights: MergeRights;
  /** 受け持ちの記録。 */
  readonly ownership: Ownership;
  /** ブラウザの通知の登録と送信。 */
  readonly pushes: Pushes;
};

/** `peers`・`work`・`push` は `ManagerOptions` のもの。`startedAt` は den を起動した時刻。 */
export type StateOptions = CoreDeps & { startedAt: number; peers?: Peers; work?: Work; push?: PushOptions };

/** 状態のオブジェクトを作る。`test/desk-order.test.ts` の並びの順に作り、先に作ったものだけを渡す。 */
export function createState(options: StateOptions): State {
  const { startedAt } = options;
  const db = options.events.database;
  const core = new Core(options);
  const peers = options.peers ?? new Peers();
  const workState = options.work ?? new Work(bunGh, Date.now, new ClosedPulls(db), undefined, new ClosedIssues(db));
  const working = new Queues(db);
  const creators = new IssueCreators(db);
  const pullCreators = new PullCreators(db);
  const greens = new AllGreens(db);
  const waits = new IssueWaits(db);
  const stops = new EmergencyStops(db);
  const states = new IssueStates(db);
  const findings = new Findings(db);
  const questions = new Questions(db);
  const loginNotices = new LoginNotices(db);
  const findingNotices = new FindingNotices(db);
  const questionsRevs = new RepoRevs(core);
  const ongoing = new OngoingMeeting();
  const noticeQueue = new NoticeQueue({ core, questions, findingNotices });
  const mergeRights = new MergeRights({ core, work: workState, grants: new MergeGrants(db), startedAt, noticeQueue });
  const ownership = new Ownership({ core, work: workState, working, greens, creators, pullCreators, merges: mergeRights });
  const pushes = new Pushes(db, options.push);
  return {
    core,
    peers,
    workState,
    working,
    creators,
    pullCreators,
    greens,
    waits,
    stops,
    states,
    findings,
    questions,
    loginNotices,
    findingNotices,
    questionsRevs,
    ongoing,
    noticeQueue,
    mergeRights,
    ownership,
    pushes,
  };
}
