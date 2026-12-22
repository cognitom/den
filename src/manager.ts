import { chmod, mkdir, rm, stat, truncate } from "node:fs/promises";
import { writeAtomic } from "./fs-util.ts";
import { join, resolve } from "node:path";
import napText from "../prompts/nap.md" with { type: "text" };
import oyasumiText from "../prompts/oyasumi.md" with { type: "text" };
import stallText from "../prompts/stall.md" with { type: "text" };
import { fillPrompt, promptText } from "./prompts.ts";
import type { PanelBuildInfo } from "./build-info.ts";
import { type Canon, type CanonConnected, CANON_MESSAGE_PREFIX, canonPersonas, CanonPushError, type CanonPushState, type CanonRemote, type CanonVisibility, pruneLocalHandoffs, trimHandoffs } from "./canon.ts";
import { Changes } from "./changes.ts";
import type { Agent, Claude } from "./claude.ts";
import { type Liaison, LIAISON_NAME, type LiaisonState, localDay } from "./liaison.ts";
import { DenError } from "./errors.ts";
import {
  type EventDetail,
  type EventEdit,
  type EventKind,
  type Events,
  type EventView,
  type TeamView,
  EVENTS_RETAIN_MS,
  type NewEvent,
  type OwnedBranch,
  type OwnedRef,
  type PersonaEvent,
  type PersonaSession,
  SUBAGENT_RETURNED_TEXT,
  type TalkStatus,
} from "./events.ts";
import { redact } from "./redact.ts";
import { fileStamp, subagentFiles, subagentMeta, subagentMetaStamp } from "./subagents.ts";
import { type Analyzer, defaultAnalyzer, type ParserHealth, type TalkOutcome, type TalkSkip } from "./analyze.ts";
import { gitActions, type GitOp, gitOps, type MergeCall, messageTargets, scanMerges, singleMerge, workItem, type WorkTarget, workTargets } from "./github.ts";
import { hasIssueRight, hasMergeRight, type MergeRight, type MergeSetting, sameMerge } from "./merge.ts";
import type { FlaggedDigest, Messages } from "./messages.ts";
import { memoryDirOf, prepareMemory, profileMemoryDir, pruneMemory } from "./memory.ts";
import { type BackgroundCache, findLastUserInput, type Heartbeat, readAppendedBytes, readContextTokens, readFirstTimestamp, readHeartbeat, readBackgroundWaiting, readLastActive, readTurnEnded, transcriptPath } from "./logs.ts";
import { Peers } from "./peers.ts";
import { PANEL_BUILD } from "./panel.ts";
import { type Profile, profileModel, profileOf } from "./profile.ts";
import { LOGIN_CHECK_MS, type LoginAccount, LoginNotices, type LoginStage, loginStage, parseLoginAccount, parseLoginStatus } from "./login-expiry.ts";
import { type SigninOptions, Signins, type SigninView } from "./signin.ts";
import { type AddedRepo, type CloningRepo, mergeBranchAllowed, type Repo, type RepoEdit, type RepoRow, repoAt, type ReposFile, type ScanPreview, tilde, trimSlashes } from "./repos.ts";
import { partSpan, renderMatch, type RuleContext, type RulePart } from "./rules.ts";
import { isSupport, MEETING_SKILL, SUPPORT_HELLO, SUPPORT_ID, SUPPORT_MORNING, SUPPORT_NO_ISSUES, SUPPORT_SETTING_SOURCES, SUPPORT_SKILL, supportDenCommand, supportPrompt, supportRepo, supportWakePrompt, writeSupportSettings } from "./support.ts";
import { MODELS, type PersonaOrigin, type PersonaRecord, type Store, type SubagentMark, type TranscriptMark } from "./store.ts";
import {
  addressesIn,
  addressOf,
  errorHead,
  issueOfName,
  refused,
  restOf,
  type RowMeta,
  stripRef,
  TALK_TAIL,
  type TalkItem,
  type TalkRest,
  type ToolInput,
} from "./talk.ts";
import { ensureTrusted } from "./trust.ts";
import { denEvent, foundText, mcpToolOf, REVIEW_SKILL, reviewArgsOf, reviewEvent, useEvent } from "./uses.ts";
import { compareIssues, type IssueRef, linkIssues, textRefs } from "./links.ts";
import { ClosedIssues } from "./closed-issues.ts";
import { ClosedPulls } from "./closed-pulls.ts";
import { CLOSED_SHOWN } from "./closed-sync.ts";
import { createdPull, IssueCreators, type LinkIssue, PULL_CREATE_RULE, PullCreators } from "./creators.ts";
import { IssueStates, type IssueStatus, type StatusContext, type StatusIssue } from "./issue-state.ts";
import { answerChoice, isNoticeKind, kindChoices, parseQuestionRef, QUESTION_TEXT_MAX, type Question, type QuestionKind, questionChoices, questionKind, questionRecommend, Questions, questionText } from "./questions.ts";
import { INBOX_URL, type PushOptions, Pushes, signinUrl } from "./push.ts";
import { type Finding, type FindingRound, findingState, Findings, type GithubApproval, githubFinding, newFindings, optionalText, parseFindingRef, type SkillWindow, splitTarget } from "./findings.ts";
import { type ClosedPull, type ClosedRow, type PullEnd, type QueueKind, type QueueRow, Queues } from "./queues.ts";
import { MergeGrants } from "./merge-grants.ts";
import { type AllGreenMark, AllGreens, showsAllGreen } from "./all-green.ts";
import { IssueWaits } from "./issue-waits.ts";
import { type FindingNotice, FindingNotices } from "./finding-notices.ts";
import type { FilterDesk } from "./filter-desk.ts";
import type { LogChoice, LogFilterDesk, LogFilterRow } from "./log-filter.ts";
import type { Meeting, MeetingEnded, MeetingState } from "./meeting.ts";
import { type AnyJob, buildFlash, dayStart, type FlashTranscript, isDaily, jobLabel, lastLineEnd, type MaterialPersona, REPORT_TAG, REPORT_TIMEOUT, ReplyReader, type ReportCursor, type Reporter } from "./report.ts";
import meetingAskTemplate from "../prompts/meeting-ask.md" with { type: "text" };
import meetingChairTemplate from "../prompts/meeting-chair.md" with { type: "text" };
import meetingSmallAskTemplate from "../prompts/meeting-small-ask.md" with { type: "text" };
import splitAskTemplate from "../prompts/split-ask.md" with { type: "text" };
import splitTemplate from "../prompts/split.md" with { type: "text" };
import { MEETING_REPORT_MAX, type ReportList, type ReportShelf, type ReportText } from "./report-shelf.ts";
import type { CustomReporters } from "./reporters.ts";
import type { BundledRule } from "./bundled-rules.ts";
import { BUNDLED_DIR, type BundledItem, type SharedDetail, type SharedInput, type SharedItem, SharedMemory, sharedDirOf } from "./shared-memory.ts";
import { bunGit, type PullHead, resolvePullHead } from "./head.ts";
import { type DiffSize, sumDiff } from "./diff-size.ts";
import { branchLinkable, branchLinkPull, bunGh, type ClosedCursor, type Colleague, colleagueOf, type IssueDetail, type IssueBlocker, type IssueEdits, type IssueLookup, type IssueReason, type PullChange, waitChanges, withoutEdits, withTimeout, Work, type WorkIssue, type WorkPull } from "./work.ts";

/** `offline` はプロセスがない、`starting` は接続中（起動の終わりを待っている）、`online` は動いている、`error` はハートビートが続けて失敗している。 */
export type PersonaState = "offline" | "starting" | "online" | "error";

export type PersonaSummary = {
  id: string;
  repo: string;
  repo_full: string;
  display_name: string;
  emoji: string;
  role: string | null;
  /** null は既定のプロファイル（`~/.claude`）。 */
  group: string | null;
  /** リポジトリの既定のプロファイル（`repos.json`）。`group` と違えば、既定と別のプロファイルで動いている。 */
  repo_group: string | null;
  /** 作業ディレクトリ。ホームの下は `~/…` で書く。 */
  workdir: string;
  /** 担当を増やしたときの、引き継ぎ元の人格の id（なしは null）と時刻。メインと、設定から戻した担当は null。 */
  origin: PersonaOrigin | null;
  state: PersonaState;
  /** ハートビートを読めないとき false。`online` は不明の意味になる。 */
  connection_known: boolean;
  /** 返事待ち。答えを待つ質問か承認（`ask_question` で登録した `waiting` のもの。連絡は含めない）が 1 つでもある。人格の状態（オフラインも）によらない。 */
  awaiting_reply: boolean;
  /** 返事待ちのとき、答えを待つ質問と承認のうち一番新しいものの「#q<番号>: <文>」。なければ null。 */
  needs: string | null;
  /** 自動復帰の対象。 */
  caffeinate: boolean;
  /** コンソールの「ひと眠り（全員）」の依頼を取っておいている（次にオンにして同じセッションを再開したら頼み、届けたら外す。オンにしてから届けるまでの間も true）。 */
  nap_held: boolean;
  session_id: string | null;
  session_url: string | null;
  /**
   * 今のセッションにメッセージを送るアドレス（連絡係のお知らせと同じ）。プロセスのソケットがあれば `uds:<パス>`、なければ `bridge:session_…`。
   * プロセスがない（オフライン）か、どちらも分からなければ null。オンにし直す・ひと眠りで替わる。
   */
  address: string | null;
  last_active: number | null;
  /** 人格のメニューで選んだモデル（`MODELS` の別名）。null はプロファイルの既定のモデル。 */
  model: string | null;
  /** 人格のプロファイルの既定のモデル（プロファイルの `settings.json` の `model`。`opus` や `claude-opus-…` など）。なければ null。 */
  profile_model: string | null;
  /** マージ権。den を起動し直したら、「イシュー」は残り、「すべて」は `none` に戻る。 */
  merge: MergeRight;
};

/**
 * `POST /merge-check` の判定。`allow` は、コマンドが `gh pr merge` 1 つだけ（{@link singleMerge}）で、マージ権で通すもの。フックが allow を返す。
 * `none` はフックが何もしない（den の人格でない、`gh pr merge` がない、ほかの操作とつないだコマンドをマージ権で通す）。
 */
export type MergeDecision = { decision: "none" } | { decision: "allow" } | { decision: "deny"; reason: string };
/** 見回りでトランスクリプトを読めていない人格。`error` は理由、`since` は失敗が続いている最初の時刻（`Date.now()`）。 */
export type TranscriptFailure = { persona: string; error: string; since: number };

/**
 * `list_merge_rights` の 1 件。`number` は許可リストの番号、`pr` はその番号が PR そのものか（PR をまだ問い合わせていなければ null）、
 * `pulls` はそれを閉じる（PR なら自身の）open な PR の番号。
 */
export type MergeRightItem = { number: number; pr: boolean | null; pulls: number[]; text: string };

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

/**
 * ロックの中の操作（`turn_on`・`turn_off`・`split`・ひと眠り）の結果。一覧の行にコンテキストの使用量と圧縮回数を足したもの。
 * 呼んだ人格のコンテキストに収まるように、記録と前のセッションの記録は持たない（要るときは `get_persona` で読む）。
 */
export type PersonaStatus = PersonaSummary & {
  context_usage: { tokens: number; ratio: number } | null;
  compactions: number | null;
};

export type PersonaDetail = PersonaStatus & {
  /** 新しい順に `limit` 件（既定 `EVENTS_SHOWN`）まで（`oldestFirst` なら古い順、`atOrder` なら `at` の新しい順）。`EventsQuery` で、ある `seq` より新しいもの・古いものに絞る。各要素は null でない列を全部持つ（`persona` は除く）。 */
  events: PersonaEvent[];
  /** `after`・`before` で絞った結果が `events` の後にまだ続くか（返さなかった記録があるか。`oldestFirst` なら新しい側）。 */
  events_more: boolean;
  /** den が持つその人格の記録の一番古い `seq` と一番新しい `seq`。記録がなければどちらも null。 */
  events_range: { oldest: number | null; newest: number | null };
  /** 記録のリビジョン（`PanelVersions` の `events` と `event_edits`）。記録を読む前に読む。 */
  versions: { events: number; event_edits: number };
  /**
   * セッションの記録。`started_at` の新しい順に `sessionsLimit` 件（既定 `SESSIONS_SHOWN`）まで。前のセッションは、セッションが替わるたび（ひと眠り）に 1 件増え、90 日で消える。
   * オフラインの人格は、今の記録のセッション（`ended_at` は null）を先頭に含める。
   */
  sessions: PersonaSession[];
};

/**
 * コンソールに送る内容のリビジョン。コンソールは持っている内容のリビジョンを den に伝え、den はそこからの差分を送る（`stream.ts`）。
 * - `started`: den を起動した時刻（`daemon.started_at`）。違えば、den の中だけで持つリビジョン（`personas`・`work`・`event_edits`）は比べられない。
 * - `personas`: 人格の一覧のリビジョン。den 全体で 1 つ。ロックの中の操作の後と、見回りで人格の状態が変わったときに増える。最終活動とコンテキストの使用量では増やさない。
 * - `events`: その人格の一番新しい記録の `seq`。なければ 0。
 * - `event_edits`: その人格の記録の書き換えのリビジョン（`Events.editRev`）。足した記録にタイトルを書き足す・メッセージの要約が変わるたびに増える。den を起動し直したら 0 から。
 * - `work`: その人格のリポジトリの `work_rev`。
 */
export type PanelVersions = { started: number; personas: number; events: number; event_edits: number; work: number };

/** コンソールのホームのリビジョン（`homeVersions`）。`started` は den を起動した時刻（違えば、`event_edits`・`work`・`personas` は比べられない）。 */
export type HomeVersions = { started: number; events: number; event_edits: number; work: number; personas: number; working: number };

/**
 * タイムラインの記録（`list_timeline`）。人格の id と名前（リポジトリと全体の記録は null）、リポジトリの短縮名（全体の記録は null）、結んだ issue（`owner/repo#<番号>`）を添える。
 * メッセージの記録には、事実の記録から決めた届き方（`status`）も添える。
 */
export type TimelineEvent = PersonaEvent & { persona: string | null; persona_name: string | null; repo: string | null; issues: string[]; status?: TalkStatus };

/**
 * リポジトリ 1 つ分の記録の 1 件（`list_repo_timeline`）。人格の記録は人格の id（リポジトリと全体の記録、メッセージの記録は null）を添える。
 * メッセージの記録は 1 通 1 件で、送り主と宛先（`from_persona`・`to_persona`、den の外なら名前）と、事実の記録から決めた届き方（`status`）を持つ。
 */
export type RepoEvent = PersonaEvent & { persona: string | null; status?: TalkStatus };

/**
 * リポジトリ 1 つ分の記録のリビジョン。`events` は den 全体の一番新しい記録の `seq`、`event_edits` は den 全体の書き換えの数で、どちらも記録と同時に読む
 * （この `versions` より後だけを送れば、抜けも重なりもない）。
 */
export type RepoTimeline = { repo: string; events: RepoEvent[]; more: boolean; versions: Pick<PanelVersions, "started" | "events" | "event_edits"> };

/**
 * リポジトリ 1 つ分の記録の差分（`stream.ts` の `repo`）。`after` は差分の始まり（持っていた `versions.events`）で、null なら差分を出せず、一番新しいものから送り直した
 * （コンソールは持っている記録を置き換える）。`updated` は、`after` 以前のメッセージの記録のうち届き方か送り主が変わったもの、`edits` は書き換え。
 */
export type RepoChanges = RepoTimeline & { after: number | null; updated: RepoEvent[]; edits: EventEdit[] };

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

/** 人格 1 人の、対応中の issue と PR（番号の順）と、直近の記録（`list_activity`）。記録がなければ `last` は null。 */
export type PersonaActivity = { id: string; working: Array<{ number: number; kind: QueueKind }>; last: { seq: number; at: number; text: string } | null };

/** 番号で引いたイシュー 1 件（`get_issue_log`）。`list_working_issues` の 1 件と同じ形で、`owner` は受け持ちがないか分からなければ null（一覧にもういない人格は名前が null）。 */
export type IssueLog = Omit<WorkingIssue, "owner"> & { owner: CreatorPersona | null };

/**
 * `Manager.issueItems` に渡す、イシュー 1 件の分かっていること。`kept` は閉じたときに残した PR（den が持つ PR（新しい）を先に、持っていないものを残した分で足す）。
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

/** 番号で引く 1 件（`Manager.linker`）。`repo` は `owner/repo`、`pulls` は残した閉じた PR のうちその番号に関わるもの、`pull` は番号が PR ならその番号（issue なら null）。 */
type LinkFocus = { repo: string; pulls: readonly WorkPull[]; pull: number | null };

/** `list_timeline` の既定の件数と上限。 */
export const TIMELINE_SHOWN = 50;
export const TIMELINE_MAX = 200;
/** リポジトリ 1 つ分の記録（`list_repo_timeline`）の既定の件数と上限。イベントストリームは上限まで送る。 */
export const REPO_TIMELINE_SHOWN = 100;
export const REPO_TIMELINE_MAX = 200;
/** den がひと眠りの声をかけた記録の文。人格のログには出し、コンソールのホームのタイムライン（`list_timeline`）には出さない。 */
const NAP_EVENT = "おやすみなさいの声をかけた";
/** den が手が止まったお知らせを届けた記録の文。ひと眠りの声かけと同じく、人格のログには出し、ホームのタイムラインには出さない。 */
const STALL_EVENT = "手が止まっていると声をかけた";
const TRUSTED = "ディレクトリを trust した";
/**
 * オン・オフ、ひと眠り、日記と、den がセッションを始める用意（trust、プロファイルの移動）の記録の文（`addEvent` の `den`）。人格が何をしていたかを見せる直近の記録（`list_activity`）では飛ばす。
 * これらの記録の文を足したり変えたりしたら、ここもそろえる。
 */
const ROUTINE_DEN_EVENT = new RegExp(
  [
    "^(?:オンにし直した|オフにした|同じセッションを再開した|新しいセッションを始めた|コーヒーを飲みました)$",
    "^自動でオンにできなかった",
    "^会議(?:のために|の後に|が終わった)",
    "^対応中の issue があるので、",
    "^ひと眠り",
    `^${NAP_EVENT}$`,
    `^${STALL_EVENT}$`,
    "^日記を",
    "^「.+」(?:に渡す|を増やすため、)日記",
    "の日記から始めた$",
    "^まっさらな状態で始めた$",
    `^${TRUSTED}$`,
    // DB に残る古い文も含めて飛ばす
    "^(?:プロファイル|グループ)を .+ から .+ に移した$",
  ].join("|"),
);
/** オフとひと眠りに伴って den がマージ権を外した記録の文（`resetAllMerge`）。 */
const ROUTINE_MERGE_EVENT = /^マージ権を OFF（(?:オフにしたため|ひと眠りのため|オフラインになったため)）$/;
/** 直近の記録（`list_activity`）で飛ばす記録か。上の 2 つと、連絡係から届いたお知らせ（den の人格でない相手なので `peer` を持たない）。 */
const isRoutine = (event: PersonaEvent): boolean =>
  (event.kind === "den" && ROUTINE_DEN_EVENT.test(event.text)) ||
  (event.kind === "merge" && ROUTINE_MERGE_EVENT.test(event.text)) ||
  (event.kind === "talk" && event.direction === "received" && event.peer === undefined && event.peer_name === LIAISON_NAME);
/** 直近の記録を探すときに、1 回に読む件数。 */
const LAST_EVENT_PAGE = 50;
/** `list_working_issues` が issue ごとに返す結んだ記録の件数。`get_issue_log` の既定の件数にも使う。 */
export const ISSUE_EVENTS_SHOWN = 20;
/** `get_issue_log` が 1 回に返す記録の件数の上限。 */
export const ISSUE_EVENTS_MAX = 200;
/** `list_working_issues` が issue ごとに読む、番号で取得した記録（結ぶかを確かめる前の候補）の上限。`get_issue_log` は、この件数ずつ読む。 */
const ISSUE_CANDIDATES = ISSUE_EVENTS_SHOWN * 4;
/** `list_working_issues` が issue ごとに返すレビューの指摘の回の数（新しいものから）。 */
export const ISSUE_ROUNDS_SHOWN = 3;
/** `list_working_issues` が対応中の後ろに返す、直近に閉じた issue の数（全リポジトリで）。 */
export const CLOSED_ISSUES_SHOWN = 3;

/** コンソールに送る内容のリビジョンの名前。 */
export const PANEL_VERSION_KEYS = ["started", "personas", "events", "event_edits", "work"] as const satisfies ReadonlyArray<keyof PanelVersions>;

/** 人格の一覧の `needs` に載せる質問の文の長さの上限（文字）。 */
export const NEEDS_MAX = 200;

/** `needs` に載せる質問の文。最初の行だけにし、`NEEDS_MAX` 字を超えたら切って「…」を付ける。 */
export function needsText(text: string): string {
  const line = text.split(/\r?\n/, 1)[0]!.trimEnd();
  const chars = [...line];
  return chars.length > NEEDS_MAX ? `${chars.slice(0, NEEDS_MAX).join("")}…` : line;
}

/** 連絡係の `GET /notices` が待つ長さの上限。 */
export const NOTICES_WAIT_MS = 50_000;
/** 自動のひと眠りの条件の、動きのない長さ。最終活動からこれだけたっていれば頼む。 */
const NAP_IDLE_MS = 2 * 60 * 60_000;
/** 手が止まったお知らせ（`askStalls`）の、動きのない長さ。最終活動からこれだけたっていれば知らせる。 */
export const STALL_IDLE_MS = 15 * 60_000;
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
/** 担当を増やすとき、引き継ぎ元の日記を待つ長さ。過ぎたら増やすのをやめる。 */
export const SPLIT_DIARY_WAIT = 15 * 60_000;
/** 日記のためにオンにした引き継ぎ元を、日記を受け取ってからオフに戻すまでおく長さ（日記を送った応答が届き、作業の返事を書き終えるように）。 */
const SPLIT_STOP_DELAY = 30_000;
/** 初めての会議（前に開いた日時がない）で、参加者にする人格の動きの長さ。これより前から動いていない人格は呼ばない。 */
const MEETING_FIRST_SPAN = 7 * 24 * 60 * 60_000;
/** その日（den の手元の日付）のこの時を過ぎたら、ひと眠りが済んでいない人格がいても、その日の設定をコミットする。 */
export const CANON_DEADLINE_HOUR = 2;
/** 設定のコミットに失敗したら、やり直すまでおく長さ。 */
const CANON_RETRY_MS = 60 * 60_000;
/** オフラインの人格あてのお知らせだけが残っているとき、オンラインになったかを確かめ直す間。 */
const NOTICE_RECHECK_MS = 60_000;
/** タイトルのない記録にタイトルを書き足すのは、この長さの内に記録したものだけ。 */
export const TITLE_FILL_MS = 24 * 60 * 60 * 1000;
/** 接続中の人格がいて、変化を待っているコンソールがあるあいだ、起動の終わり（接続した）を確かめる間隔。 */
const STARTING_CHECK = 3_000;

/**
 * `get_persona` の記録の絞り込み。`after` はその `seq` より新しいもの、`before` はより古いもの。`seq` は den 全体の通し番号で、人格ごとに見ると飛ぶ。
 * `untilAt` は `at` がその時刻以前のもの。`oldestFirst` なら古い順に返す（`after` の直後から）。どちらもコンソールの詳細が使う。
 * `limit` は返す件数の上限（1〜`EVENTS_SHOWN`、既定 `EVENTS_SHOWN`）。`atOrder` なら `at` の新しい順（同じ `at` なら `seq` の大きい順）に返す（`oldestFirst` とは一緒に使えない）。
 * `sessionsLimit` は、記録ではなくセッションの記録（`sessions`）を返す件数の上限（1〜`SESSIONS_MAX`、既定 `SESSIONS_SHOWN`）。
 */
export type EventsQuery = { after?: number; before?: number; untilAt?: number; oldestFirst?: boolean; atOrder?: boolean; limit?: number; sessionsLimit?: number };

/** `get_persona` の `events_only` の結果。`PersonaDetail` の記録のフィールドと `id` だけ。 */
export type PersonaEvents = Pick<PersonaDetail, "id" | "events" | "events_more" | "events_range" | "versions">;

/** `get_persona` の結果（`lookup`）。`PersonaStatus` に、引数で求めたときだけ記録のフィールドと前のセッションの記録を足したもの。 */
export type PersonaLookup = PersonaStatus & Partial<Omit<PersonaDetail, keyof PersonaStatus>>;

export type ManagerOptions = {
  claude: Claude;
  store: Store;
  /** 記録の表（`den.db`）。 */
  events: Events;
  /** メッセージの要約（`den.db`）。なければ要約を作らず、フラグも付けられない。 */
  messages?: Messages;
  repos: () => Promise<Repo[]>;
  /** den の設定ファイル `repos.json`。コンソールとサポートが使うリポジトリのツール（`list_repos`・`add_repo`・`preview_scan`・`edit_repo`・`clone_repo`）が使う。なければそのツールは `unavailable`。 */
  reposFile?: ReposFile;
  /** 既定のプロファイル。プロファイル `xxxx` は `<claudeDir>-xxxx` を使う。 */
  claudeDir: string;
  /** 作業ディレクトリを返すとき、ここを `~` に縮める。 */
  home?: string;
  /** 既定のプロファイルで Claude の workspace trust を記録する `~/.claude.json`。 */
  claudeConfig: string;
  logDir: string;
  /** ひと眠りの引き継ぎを置く。`<id>-<日時>.md` を書き、新しいセッションに読ませる。人格ごとに新しい `HANDOFF_KEEP` 本まで残す。 */
  handoffDir: string;
  /**
   * 人格のメモリの置き場所（`~/.config/den/memory`）。人格のセッションを新しく起動するとき（新しく起動する、ひと眠り、分ける）、
   * `<memoryRoot>/<短縮名>/` を `autoMemoryDirectory` に渡す。ないか空なら、起動するプロファイルの前の場所のファイルを写してから起動する。
   * なければ渡さない（プロファイルの既定の場所）。
   */
  memoryRoot?: string;
  /** 同梱ルール（#1300。`BUNDLED_RULES`）。メモリの置き場所の `_den/` に置き、各 `MEMORY.md` に共有のメモリと同じ形で並べる。なければ並べない。 */
  bundledRules?: readonly BundledRule[];
  /** 会議（#646）の設定と様子（`meeting.json`）。なければ `get_meeting`・`set_meeting_frequency` は `unavailable`。 */
  meeting?: Meeting;
  /** 速報（#1051）を書くレポートのセッション。なければ速報を作らない。 */
  report?: Reporter;
  /** カスタムのレポーター（#1062）。設定の `reporters/` のスクリプトを回し、Haiku が速報を書く。なければ回さない。 */
  reporters?: CustomReporters;
  /** 速報と日次のまとめの置き場所（設定の `reports/`）を読む棚。コンソールの「レポート」の画面が使う。なければ `list_reports`・`get_report` は `unavailable`。 */
  reports?: ReportShelf;
  /** den の設定（`~/.config/den/`）。ひと眠りで `handoffs/<id>.md` を上書きし、1 日に 1 回コミットする。なければしない。 */
  canon?: Canon;
  /** コンソールの「コマンドフィルター」の画面のツール（`list_filters` など）の内容。なければそのツールは `unavailable`。 */
  filters?: FilterDesk;
  /** ログフィルターのコンソールのツール（`list_log_filter`・`set_log_filter`）の内容。なければそのツールは `unavailable`。 */
  logFilter?: LogFilterDesk;
  /** 自動復帰の対象にする人数（活動の新しい順）。 */
  caffeinate: number;
  /** 同時にオンラインにできる人数（枠）。 */
  maxOnline: number;
  contextLimit: number;
  /** 連絡係。見回りのたびに動いているかを確かめ、止まっていれば起動する。渡さなければ連絡係を持たない。 */
  liaison?: Liaison;
  now?: () => number;
  isAlive?: (pid: number) => boolean;
  dirExists?: (path: string) => Promise<boolean>;
  readBridgeId?: (jobId: string, claudeDir: string) => Promise<string | null>;
  /** プロセスの pid から、そのセッションがメッセージを受けるソケットのパス。なければ null。既定は `$XDG_RUNTIME_DIR/cc-socks/<pid>.sock` があるか見る。 */
  messagingSocket?: (pid: number) => Promise<string | null>;
  /** 待つ。既定は `Bun.sleep`。 */
  delay?: (ms: number) => Promise<void>;
  /** 受けたメッセージの送り主のアドレスと名前の対応（`peers.json`）。なければ保存しない対応を使う。 */
  peers?: Peers;
  /** リポジトリの issue と PR の状態。なければ `gh` を呼ぶものを使う。 */
  work?: Work;
  /** 番号もブランチもない `gh pr merge` が作業ディレクトリでマージする PR の引き先（`resolvePullHead`）。`until` までに決められなければ null。なければ git を呼ぶ。 */
  pullHead?: (cwd: string, until: number) => Promise<PullHead | null>;
  /** トランスクリプトの解析（Worker）。なければ den の中で使い回す既定のもの。テストで解析を差し替える。 */
  analyzer?: Analyzer;
  /** 1 回の見回りでトランスクリプトの解析に使う時間の上限（ミリ秒）。既定は `TALK_BUDGET`。 */
  talkBudget?: number;
  /** den を動かしているアカウントのほかに信頼する GitHub のアカウント（`DEN_TRUSTED_ACCOUNTS`）。このアカウントが変えたタイトル・本文では「外から」にしない。 */
  trustedAccounts?: string[];
  /** 人格がひと眠りを持ちかけてよい時刻（`DEN_NAP_HOURS`、`napHours`）。null か省けば終日。 */
  napHours?: NapHours | null;
  /**
   * 人格「🛟 サポート」（`support.ts`）。どのリポジトリにも属さず、`dir`（den の設定のディレクトリ）で既定のプロファイルで動く。なければ持たない。
   * `denCommands` は、サポートが `den` のほかに確かめずに使える den の実行ファイル。
   * `settingsFile` は、サポートに `--settings` で渡す設定を書くファイル（作業ディレクトリの外に置く）。
   */
  support?: { dir: string; settingsFile: string; denCommands?: string[] };
  /** ブラウザの通知（Web Push）の送り方と VAPID の送り手（`push.ts`）。省くと web-push で送る。 */
  push?: PushOptions;
  /** Claude にサインインし直す `claude auth login` の走らせ方と、`claude` の受け口への回し方（`signin.ts`）。省くと Bun で走らせ、fetch で回す。 */
  signin?: Pick<SigninOptions, "spawn" | "fetch" | "tmp" | "timeout" | "checkTimeout" | "keep" | "env">;
};

export { MODELS };

/** 人格がひと眠りを持ちかけてよい時刻。`from` 時から `to` 時の前まで（den の手元の時刻）。`from` が `to` より大きければ日をまたぐ。 */
export type NapHours = { from: number; to: number };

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

/** `set_all_green` の結果。`all_green` は立てた・取り下げた後の状態、`head` は立てたときの PR の head（取り下げたら null）、`work_rev` はその後の `list_work` のリビジョン。 */
export type AllGreenResult = { repo: string; repo_full: string; pr: number; all_green: boolean; head: string | null; work_rev: number };

/** 質問を登録・聞き直し・答え・取り下げた結果。`repo` は質問した人格のリポジトリの短縮名。 */
export type QuestionResult = { repo: string; question: Question; questions_rev: number };

/** 「サインイン」の画面の様子（`get_signin`）。`state` の `idle` はまだ始めていない。`stage` と `stage_expires_at` は、知らせている期限の段階とその期限。 */
export type SigninResult = Omit<SigninView, "state"> & { profile: string; state: SigninView["state"] | "idle"; stage: LoginStage | null; stage_expires_at: number | null };

/**
 * 設定の「アカウント」の画面の、プロファイル 1 つ分（`list_signins`）。`repos` はそのプロファイルを使うリポジトリの数。
 * `logged_in`・`expires_at`・`account` は `claude auth status` から読んだもので、読めなければ null。`stage` は期限の段階（もうすぐ切れる・切れた。どちらでもなければ null）。
 */
export type SigninProfile = { profile: string; repos: number; logged_in: boolean | null; expires_at: number | null; stage: LoginStage | null; account: LoginAccount | null };

/** `request_review` の結果。`persona` は検討を頼んだ人格（`name` は絵文字のない名前）。 */
export type ReviewResult = { repo: string; repo_full: string; issue: number; persona: { id: string; name: string } };

/** issue を対応中にした人格。`name` は絵文字のない名前（`<表示名>/<担当名>`、メインは `<表示名>`）、`at` は対応中にした時刻。 */
export type WorkingPersona = { id: string; name: string; at: number };

/** 人格の id と絵文字のない名前（`WorkingPersona` と同じ）。 */
export type PersonaRef = { id: string; name: string };

/** issue を立てた人格。`name` は絵文字のない名前（`WorkingPersona` と同じ）で、den の一覧にもういない人格なら null。 */
export type CreatorPersona = { id: string; name: string | null };

/**
 * `set_active`・`queue_issue`・`unqueue_issue` の結果。`owner` は受け持ちの人格、`position` はその並びの中の位置（受け持ちがなければどちらも null）、
 * `working` は対応中にした受け持ちの人格（対応中でなければ空）、`work_rev` はその後の `list_work` のリビジョン。`kind` は `issue` の番号が issue か PR か（#723）。
 */
export type WorkingResult = {
  repo: string;
  repo_full: string;
  issue: number;
  kind: QueueKind;
  owner: PersonaRef | null;
  position: number | null;
  working: WorkingPersona[];
  work_rev: number;
};

/** `advance_issue` の結果。`persona` は並びに入れた人格、`position` はその並びの中の位置。 */
export type AdvanceResult = { repo: string; repo_full: string; issue: number; persona: PersonaRef; position: number; work_rev: number };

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

export { CLOSED_SHOWN };
/** `list_closed_issues` の `limit` の上限。 */
export const CLOSED_MAX = 50;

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
  /** コンソールに送る内容のリビジョン（`PanelVersions`）のうち、人格の一覧のリビジョン。一覧を作る前に読む。`started` と `work` は `started_at` と `work_rev`。 */
  versions: { personas: number };
};

/**
 * 引き継ぎ元の日記を待っている、担当の増やし（`split` の `from`）。`id` は増やす担当の id（受け取り番号も兼ねる）、`repo` はリポジトリの短縮名、
 * `name` は担当の名前、`from` と `from_name` は引き継ぎ元の人格の id とセッションの名前、`asked_at` は頼んだ時刻。
 */
export type SplitWait = { id: string; repo: string; name: string; group: string | null; from: string; from_name: string; asked_at: number };

/** 日記を待つ増やしの、den の中だけで持つ分。`brief` は最初の指示に添える文。 */
type SplitPending = SplitWait & { brief: string };

/** 見回りで読まない、オフラインの人格のハートビート。 */
const NO_HEARTBEAT: Heartbeat = { known: false, failures: 0, lastSentAt: null };
/** ハートビートがこの回数続けて失敗したらエラー。 */
const ERROR_FAILURES = 3;
const STARTING_TIMEOUT = 60_000;
const STOP_TIMEOUT = 15_000;
/** `list_merge_rights` が問い合わせ直しを待つ長さ。過ぎたら問い合わせは走らせたまま、持っている結果で返す。 */
const MERGE_RIGHTS_TIMEOUT = 3_000;
const POLL_INTERVAL = 250;
const MAX_LOG_BYTES = 50 * 1024 * 1024;
/** `get_persona` が返す記録の件数の上限（`limit` の既定と最大）。 */
export const EVENTS_SHOWN = 100;
/** `get_persona` が返す前のセッションの記録の件数の既定（`sessions_limit` を省いたとき）。 */
export const SESSIONS_SHOWN = 6;
/** `get_persona` の `sessions_limit` の最大。 */
export const SESSIONS_MAX = 100;
/** 宛先や送り主を人格の名前に直せなかったとき。 */
const OTHER_SESSION = "ほかのセッション";
/** 人格どうしのメッセージの記録の文の後ろ。相手の名前に続ける。 */
const { received: RECEIVED, sent: SENT, refused: REFUSED, undelivered: UNDELIVERED } = TALK_TAIL;
const MAX_ROLE_LENGTH = 20;
const MIN_BACKOFF = 60_000;
const MAX_BACKOFF = 3_600_000;
/**
 * 前の見回りでオンラインだった人格のプロセスが消えたとき、自動でオンにするまで待つ長さ。claude は自分の更新でセッションを落とし、
 * 同じバックグラウンドセッションのまま数秒で立て直す。その間に `--bg --resume` を打つとコピーが起動する。
 */
const RESPAWN_WAIT = 20_000;
/** 大事な区切りの den の記録のタグ。 */
const IMPORTANT = ["den", "important"];
/** 連絡係で知らせないマージ権の記録のタグ。issue が閉じて外れた分に付ける（たいてい人格が自分で PR をマージした結果で、人格の作業を変えない）。コンソールには出ない。 */
const QUIET = "quiet";
const NO_MERGE_RIGHT = "マージ権がありません。コンソールの持ち主にコンソールでマージ権を付けてもらってください";
const UNCLEAR_MERGE = "マージする PR を確かに読み取れないのでブロックしました。ラッパーやシェルを通さず、gh pr merge <番号> -R <owner/repo> の形で実行してください";
const VARIABLE_MERGE = "コマンドを読み切れないためブロックしました。-R と PR の番号を、変数を使わずに書いてください";
/** 見回りでトランスクリプトを読めない失敗のログを、同じ失敗が続くあいだに出し直す間隔。 */
const READ_FAILURE_LOG = 10 * 60_000;
/** 1 回の見回りでトランスクリプトの解析に使う時間の上限。 */
const TALK_BUDGET = 5_000;
const MOVED_MERGE ="リポジトリかブランチが作業ディレクトリと変わりうるのでブロックしました。gh pr merge <番号> -R <owner/repo> の形で実行してください";
/** 見回りで問い合わせ直すとき、コマンドの結果の時刻よりこれだけ前から後に問い合わせ始めていれば重ねない。結果の行はフックの後に書かれることがある。 */
const REFRESH_MARGIN = 60_000;
/**
 * 人格の書き換えを `list_work` の `rereads` に載せる間。過ぎたら外す（開いている本文は、その前に引き直している）。
 * 記録した書き換え（ツールの呼び出しの id）もこの間だけ覚え、トランスクリプトのこれより古い書き換えは記録しない。
 */
export const REREAD_SHOWN_MS = 10 * 60_000;
/** GitHub の issue と PR を問い合わせる間隔（`pollWork`）。 */
export const WORK_INTERVAL = 5 * 60_000;
/** 持っている issue と PR の結果を古いとみなすまでの間。定期の取得 2 回分。 */
const WORK_STALE_MS = 2 * WORK_INTERVAL;
/** 操作の前に、古い結果の取り直し（`refreshStale`）を待つ間。 */
const REFRESH_TIMEOUT = 10_000;

/** 人格の記録に追記がないときの、読まなかった解析の結果（サブエージェントの記録だけを読む）。 */
const IDLE_OUTCOME: TalkOutcome = { items: [], compactions: 0, skipped: [], done: true, next: 0, slow: [], skip: [], rules: {}, uses: {}, tools: {}, refreshes: {} };
/** ツールとスキルの一覧を作ってから、見つけた名前を記録にしない長さ。den が追っている人格の、ふだんのツールを検出して一覧に入れる間。 */
export const TOOLS_QUIET_MS = 24 * 60 * 60_000;
/** マージ権の判定で、持っている PR を 1 件ずつ問い合わせ直す時間の、1 回の判定での合計の上限。フックは 5 秒で den をあきらめる。 */
const MERGE_REVIEW_BUDGET = 2_000;
/**
 * マージ権の判定で、PR を決める（作業ディレクトリの git を読む、持っていない PR やブランチの PR を引く）時間の、1 回の判定での合計の上限。
 * 判定の始めから数え、問い合わせ直し（MERGE_REVIEW_BUDGET、同じく始めから数える）と合わせても、フックの 5 秒に収まる。
 */
const MERGE_LOOKUP_BUDGET = 3_000;
/**
 * マージの判定で、閉じる issue を引き直し、立てたばかりの issue のためにトランスクリプトを読む時間の、1 回の判定での合計の上限。
 * PR を決める時間（MERGE_LOOKUP_BUDGET）の後に数え始めても、フックの 5 秒に収まる。
 */
const MERGE_ISSUE_BUDGET = 1_500;
/**
 * マージの判定で、レビューの直後のマージのために、マージする人格のトランスクリプトを読む時間の、1 回の判定での合計の上限。
 * 閉じる issue を引き直す時間（MERGE_ISSUE_BUDGET）とは別に持つ。判定の始めから MERGE_TOTAL_BUDGET を過ぎたら読まない（フックの 5 秒に収める）。
 */
const MERGE_READ_BUDGET = 2_000;
const MERGE_TOTAL_BUDGET = 4_500;
/** 採用した指摘の状態。 */
const ADOPTED: ReadonlySet<string> = new Set(["accepted", "fixed", "split"]);

/** ロックの中で読んだ人格の一覧と、その `claude agents`（バックグラウンドセッションの ID から）。 */
type KnownAgents = { entries: Array<[PersonaRecord, Repo]>; byJob: Map<string, Agent> };

/** 人格の状態の判定と操作を受け持つ。 */
export class Manager {
  private readonly starting = new Map<string, number>();
  /** ひと眠りの途中の人格。新しいセッションに替えて前のセッションを止めるまで、起動の終わりとみなさない。 */
  private readonly napping = new Set<string>();
  private readonly backoff = new Map<string, { next: number; delay: number }>();
  /** 前の見回りでオンラインだった人格（id から、そのときのバックグラウンドセッションの ID）。 */
  private readonly seenOnline = new Map<string, string>();
  /** オンラインから落ちたのを見て、立て直しを待っている人格（id から、落ちたのを見た時刻とバックグラウンドセッションの ID）。 */
  private readonly respawning = new Map<string, { since: number; jobId: string }>();
  /** ツールとスキルの一覧を作った時刻（den.db の `tools_state`）。トランスクリプトの読み取りで一度読んだら（なければ書いたら）覚えておく。 */
  private toolsCreated: number | null = null;
  /** ツールとスキルを覚え終えた（`tools_state` の `learned_at` がある）と分かったか。 */
  private toolsLearned = false;
  /** 前の見回りで見た `claude` のバージョン。まだ読めていなければ null（den を起動し直したら、最初に読めたバージョンから比べる）。 */
  private claudeVersion: string | null = null;
  /** バージョンを読んだときの PATH の `claude` の実体（`LocateClaude`）。実体が変わらなければバージョンを読み直さない。辿れなければ null（毎回読む）。 */
  private claudeBinary: string | null = null;
  /** バージョンを読めない状態か。読めなくなったときに 1 回だけ知らせる。 */
  private claudeVersionFailing = false;
  private queue: Promise<unknown> = Promise.resolve();

  private readonly claude: Claude;
  private readonly store: Store;
  private readonly events: Events;
  private readonly now: () => number;
  private readonly isAlive: (pid: number) => boolean;
  private readonly dirExists: (path: string) => Promise<boolean>;
  private readonly readBridgeId: (jobId: string, claudeDir: string) => Promise<string | null>;
  private readonly messagingSocket: (pid: number) => Promise<string | null>;
  private readonly delayFor: (ms: number) => Promise<void>;
  private readonly peers: Peers;
  private readonly workState: Work;
  /** issue の「要検討」のフラグと受け入れた時刻（`den.db`）。 */
  private readonly states: IssueStates;
  /** den を動かしているアカウントのほかに信頼するアカウント（小文字）。 */
  private readonly trustedAccounts: ReadonlySet<string>;
  /** issue の受け持ちと人格ごとの並び（「キュー」）と対応中（`den.db`）。 */
  private readonly working: Queues;
  /** 人格が立てた issue（`den.db`）。 */
  private readonly creators: IssueCreators;
  /** 人格が作った PR（#786）。 */
  private readonly pullCreators: PullCreators;
  /** PR のオールグリーン（#1147。`den.db`）。 */
  private readonly greens: AllGreens;
  /** 止めている issue を待っている issue の印（#1397。`den.db`）。 */
  private readonly waits: IssueWaits;
  /** まだ届けていない、見送りの指摘を採用か別イシューに替えたお知らせ（#1416・#1443。`den.db`）。 */
  private readonly findingNotices: FindingNotices;
  /** issue ごとのレビューの指摘（`den.db`）。 */
  private readonly findings: Findings;
  /** リポジトリ（`owner/repo` の小文字）ごとの指摘のリビジョン（`daemon.findings_rev`）。den の中だけで持つ。 */
  private readonly findingsRevs = new Map<string, number>();
  /** 人格が本文かタイトルを書き換えた issue と PR（`owner/repo` の小文字と番号の `rereadKey` ごと）の、最後の書き換えの連番（`rereadSeq`）と、記録した時刻。den の中だけで持つ。 */
  private readonly rereads = new Map<string, { repo: string; number: number; seq: number; at: number }>();
  /** 記録した書き換え（ツールの呼び出しの id と `rereadKey`）と、記録した時刻。同じ書き換えは 1 度だけ記録する（フックで記録したものを見回りで重ねない）。 */
  private readonly rereadCalls = new Map<string, number>();
  /** 書き換えの連番。den を起動した時刻から 1 ずつ増やす（起動し直しても、前の起動の値と重ならない）。 */
  private rereadSeq: number;
  private readonly questions: Questions;
  /** ブラウザの通知（Web Push）の購読と VAPID の鍵。 */
  private readonly pushes: Pushes;
  /** リポジトリ（`owner/repo` の小文字）ごとの質問のリビジョン（`daemon.questions_rev`）。den の中だけで持つ。 */
  private readonly questionsRevs = new Map<string, number>();
  private readonly pullHead: (cwd: string, until: number) => Promise<PullHead | null>;
  private readonly analyzer: Analyzer;
  private readonly talkBudget: number;
  /** 見回りでトランスクリプトを読み始める人格の順番。見回りごとにずらす（時間を使い切っても、毎回同じ人格だけが進まないように）。 */
  private talkTurn = 0;
  /**
   * 人格の id ごとの、見回りでトランスクリプトを読めなかった失敗と、ログに出した時刻と、同じ失敗が続いている最初の時刻（`Date.now()`）。
   * 同じ失敗が続くあいだは `READ_FAILURE_LOG` ごとに出す。マージのフックの返事と `den doctor` に理由を出す。オフラインになった人格の分は見回りで消す。
   */
  private readonly readFailures = new Map<string, { text: string; logged: number; since: number }>();
  /** 読めないサブエージェントの記録のディレクトリ（ディレクトリと code）ごとの、最後にログに残した時刻。 */
  private readonly subagentDirLogs = new Map<string, number>();
  /** 「イシュー」のマージ権の控え（`den.db`）。起動し直したら `restoreMerges` で戻す。 */
  private readonly grants: MergeGrants;
  /** 共有のメモリ（`<memoryRoot>/_shared/`）。メモリの置き場所を持たない den は null。 */
  private readonly shared: SharedMemory | null;
  /** 共有のメモリをそろえる前にメモリの場所を用意できなかったリポジトリ（短縮名）と、最後にログに出したエラー。同じエラーは続けて出さない。用意できたら外す。 */
  private readonly memoryPrepareErrors = new Map<string, string>();
  /**
   * 会議中なら、その会議を見分ける鍵（始めた時刻）。会議中でなければ null（最後に見た様子）。会議の間は、自動のひと眠りの依頼を届けない。
   * 会議の依頼は開いたときの鍵を持ち、今の鍵と違う（終えた会議の）依頼は届けずに捨てる。
   */
  private meetingKey: string | null = null;
  /** 見回りで期日が来て開いた会議（終わりは見回りで待たない）。 */
  private meetingRun: Promise<void> | null = null;
  /** 会議の後に、会議のためにオンにした人格をオフに戻す処理。 */
  private meetingStop: Promise<void> | null = null;
  /** 走っている速報の見回り（`reportTick`。終わりは見回りで待たない）。重ねて走らせない。 */
  private reportRun: Promise<void> | null = null;
  /** 走っているカスタムのレポーターの見回り（`CustomReporters.tick`。終わりは見回りで待たない）。重ねて走らせない。 */
  private reportersRun: Promise<void> | null = null;
  /** 走っている Claude のサインインの期限の見回り（`loginTick`。終わりは見回りで待たない）。重ねて走らせない。 */
  private loginRun: Promise<void> | null = null;
  /** 最後に Claude のサインインの期限を読みにいった時刻。 */
  private loginCheckedAt = Number.NEGATIVE_INFINITY;
  /** Claude のサインインの期限を知らせたプロファイル（#1407）。 */
  private readonly loginNotices: LoginNotices;
  /** コンソールから Claude にサインインし直す（#1409）。 */
  private readonly signins: Signins;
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
  /**
   * 人格の id ごとのマージ権。人格が `personas.json` を書き換えて付けられないよう、`personas.json` には保存しない。
   * 「イシュー」は `grants` に控え、起動し直したら戻す。「すべて」は控えず、起動し直したら外れる。
   * 一度変えた人格は、`none` に戻しても（おいとました担当も）記録を残し、リビジョンを持ち続ける。一度も変えていない人格は記録がなく、起動時のリビジョンの `none`。
   */
  private readonly merges = new Map<string, MergeRight>();
  /**
   * 人格の id ごとの、今のマージ権を付けた時刻。`all` は「すべて」を付けた時刻（「すべて」でなければ null）、`issues` は許可リストの番号ごと。
   * マージの判定で、PR が作成された後に付けたマージ権かを見る。オーナーと一緒に移したマージ権は、前のオーナーに付けた時刻のまま。
   */
  private readonly granted = new Map<string, { all: number | null; issues: Map<number, number> }>();
  /** den を起動した時刻。 */
  private readonly startedAt: number;
  /** 変えていない人格のマージ権のリビジョン（den を起動した時刻）と、最後に振ったリビジョン。 */
  private readonly mergeBase: number;
  private mergeRev: number;
  private polling = false;
  /** リポジトリ（`owner/repo` を小文字にしたもの）ごとの問い合わせ。`tail` は最後に頼んだ問い合わせ、`waiting` はまだ走り始めていない問い合わせ。 */
  private readonly workPolls = new Map<string, { tail: Promise<void>; waiting: Promise<void> | null }>();
  /** リポジトリごとに、最後に問い合わせを始めた時刻。見回りで、フックが問い合わせ直した後のコマンドを重ねて問い合わせないために使う。 */
  private readonly workPolledAt = new Map<string, number>();
  /** 最後の見回りで引いた、den の人格の id から名前。要約に使う。 */
  private tickNames: ReadonlyMap<string, string> = new Map();
  /** 最後の見回りで、人格たちのひと眠りが済んでいたか（`napsSettled`）と、判定した日。設定のコミットの頃合いに使う。 */
  private napsDone: { day: string; settled: boolean } | null = null;
  /** 設定を最後にコミットした（変わりがなく、しなかったも含む）日。undefined はまだ git から読んでいない。 */
  private canonDay: string | null | undefined;
  /** 走っている設定のコミット（と push）。重ねて走らせない。 */
  private canonRun: Promise<void> | null = null;
  /** まだ push していない（コミットの後で push に失敗した）。フラグはメモリにしかないので、起動して最初の機会にも 1 回 push を試す。 */
  private canonPush = true;
  /** 設定のコミット（最後にコミットした日の読み取りを含む）に失敗したら、この時刻までやり直さない。 */
  private commitRetryAt: number | null = null;
  /** 設定の push に失敗したら、この時刻までやり直さない。 */
  private pushRetryAt: number | null = null;
  /** 記録の送り直す時刻を `pushRetryAt` に戻したか（`restorePushRetry`。起動して最初の 1 回だけ）。 */
  private pushRestored = false;
  /** 変化の通知（連絡係のお知らせと、コンソールへの変化の送り出し）。 */
  private readonly changes = new Changes();
  /** 人格の一覧のリビジョン（`personas`）。一覧を作り直して比べずに、変わる所で直接増やす。 */
  private personasRev = 0;
  /**
   * オフラインの人格の id。見回りで覚え直し（`noteOffline`）、止めたら足し、起動が終わってプロセスがあれば外す（`stateOf`）。ホームの対応中に出すかに使う（`startedRows`）。
   * 接続中の人格は、ここにあっても出す。オンにし損ねたら、ここに残るので隠れる。
   */
  private readonly offline = new Set<string>();
  /** 前の見回りで作った一覧の安定した項目のハッシュ。見回りで変わったら一覧のリビジョンを増やす。 */
  private tickKey: number | bigint | null = null;
  /** 返事待ちを決める答えを待つ質問を読めなかったことを、den のログに残した人格（`awaitingOf`）。 */
  private readonly awaitingWarned = new Set<string>();
  /** 起動の終わりを確かめる見張り（`watchStarting`）。 */
  private startingTimer: ReturnType<typeof setInterval> | null = null;
  private startingCheck = false;
  /** 連絡係が知らせ終えたマージ権の記録の `seq`。人格の id ごと。覚えていない人格は `noticeBase` から数える。 */
  private readonly noticed = new Map<string, number>();
  /** den を起動したときの一番新しい記録の `seq`。起動より前のマージ権の変化は知らせない。 */
  private readonly noticeBase: number;
  /** `pendingNotices` を 1 つずつ走らせる列。 */
  private noticeQueue: Promise<unknown> = Promise.resolve();
  /** 連絡係が最後に `GET /notices` を呼んだ時刻。 */
  private noticePolledAt: number | null = null;
  /** 待っている途中の `GET /notices` の数。 */
  private noticeWaits = 0;
  /** 連絡係を起動し直す間（`holdNotices`）、お知らせを渡さない。 */
  private noticeHeld = false;
  /** お知らせを渡した回数。起動し直すと決めた後に渡していないかを見る。 */
  private noticeHanded = 0;
  /** 人格ごとの、最後にお知らせを連絡係に渡した時刻。渡したお知らせがトランスクリプトに載るまでの間に、手が止まったお知らせを続けて送らないために使う。 */
  private readonly noticeHandedAt = new Map<string, number>();
  /** 手が止まったお知らせで、バックグラウンドの作業を待っているかを見たトランスクリプトの控え（変わっていなければ読み直さない）。 */
  private readonly backgroundCache: BackgroundCache = new Map();
  /** `pendingNotices` で最後に読んだ時刻（`Date.now()`）。 */
  private noticeCheckedAt = 0;
  /** まだ知らせていない検討の依頼（`request_review`）と作業の依頼（`advance_issue`）と、ひと眠りの声かけと、質問の答え（`answer_question`）と取り下げ（`dismiss_question`）。頼んだ順。 */
  private reviews: Request[] = [];
  /** 見回りでトランスクリプトを読み終えた回数。マージされたお知らせを、積んだ後の見回りまで取っておくのに使う（#1037-f）。 */
  private ticksRead = 0;
  /** `pendingNotices` が取り出して届けている途中の依頼（`reviews` から外してある）。重ねない確かめ（`explain_command`）で、`reviews` と一緒に見る。 */
  private delivering: readonly Request[] = [];
  /** 検討の依頼を足すたびに増やす。連絡係の待ちを終わらせる目安。 */
  private reviewRev = 0;
  /** 引き継ぎ元の日記を待っている、担当の増やし。増やす担当の id ごと。den の中だけで持つ（起動し直したら、やめたことになる）。 */
  private readonly splits = new Map<string, SplitPending>();
  /**
   * 日記のために den がオンにし、まだオフに戻していない引き継ぎ元の id と、オフに戻してよい時刻（日記を待つ間は Infinity）。
   * 枠には数えない。見回りで、待ちが残らず、会議中でなく、時刻を過ぎていればオフに戻す（`returnLent`）。den の中だけで持つ。
   */
  private readonly lent = new Map<string, number>();

  constructor(private readonly options: ManagerOptions) {
    this.claude = options.claude;
    this.store = options.store;
    this.events = options.events;
    this.now = options.now ?? Date.now;
    this.isAlive = options.isAlive ?? processAlive;
    this.dirExists = options.dirExists ?? directoryExists;
    this.readBridgeId = options.readBridgeId ?? readBridgeId;
    this.messagingSocket = options.messagingSocket ?? messagingSocket;
    this.delayFor = options.delay ?? Bun.sleep;
    this.peers = options.peers ?? new Peers();
    this.workState = options.work ?? new Work(bunGh, Date.now, new ClosedPulls(options.events.database), undefined, new ClosedIssues(options.events.database));
    this.trustedAccounts = new Set((options.trustedAccounts ?? []).map((login) => login.toLowerCase()));
    this.working = new Queues(options.events.database);
    this.creators = new IssueCreators(options.events.database);
    this.pullCreators = new PullCreators(options.events.database);
    this.greens = new AllGreens(options.events.database);
    this.waits = new IssueWaits(options.events.database);
    this.states = new IssueStates(options.events.database);
    this.findings = new Findings(options.events.database);
    this.questions = new Questions(options.events.database);
    this.loginNotices = new LoginNotices(options.events.database);
    this.signins = new Signins({
      ...options.signin,
      authStatus: (configDir) => this.claude.authStatus(configDir),
      // 済んだら、そのプロファイルの期限を読み直して、サインインの期限の連絡を片付ける
      onDone: (dir) => void this.recheckLogin(dir).catch((error: unknown) => console.error("login:", error)),
    });
    // コンソールから答えたか取り下げて、前の den が人格に届ける前に止まったものは、届け直す
    for (const question of this.questions.undelivered()) this.reviews.push(answerRequest(question));
    // 見送りの指摘を採用か別イシューに替えたお知らせも、前の den が届ける前に止まったものは届け直す
    this.findingNotices = new FindingNotices(options.events.database);
    for (const { key, persona, text } of this.findingNotices.all()) this.reviews.push({ kind: "finding", persona, key, text });
    this.pushes = new Pushes(options.events.database, options.push);
    this.grants = new MergeGrants(options.events.database);
    this.shared = options.memoryRoot ? new SharedMemory(resolve(options.memoryRoot), options.bundledRules) : null;
    this.pullHead = options.pullHead ?? ((cwd, until) => resolvePullHead(bunGit(cwd), until));
    this.analyzer = options.analyzer ?? defaultAnalyzer();
    this.talkBudget = options.talkBudget ?? TALK_BUDGET;
    this.startedAt = this.mergeBase = this.mergeRev = this.now();
    this.rereadSeq = this.startedAt;
    this.noticeBase = options.events.latest();
    options.messages?.onChange(() => this.changes.notify());
    // 見回りの後から残した閉じた PR と、読んだ変化量でリビジョンが上がったときも知らせる。分かったタイトルを、タイトルのない記録に書き足す
    this.workState.onChange((repo) => {
      this.fillTitles(repo);
      this.changes.notify();
    });
    options.messages?.usePeers(this.peers);
  }

  /**
   * 持っている結果から、リポジトリの open な issue と PR を、`den.db` に残した分から直近の閉じた PR（`CLOSED_SHOWN` 件）を返す。`repos.json` にないリポジトリは `not_found`。
   * GitHub には問い合わせない。
   */
  async work(repoName: string): Promise<RepoWorkSummary> {
    const support = this.supportRepo();
    if (support && repoName === support.name) {
      // サポートはリポジトリを持たないので、issue も PR もない
      return { repo: support.name, repo_full: support.fullName, work_rev: this.workState.rev(support.fullName), issues_at: null, pulls_at: null, issues: [], queues: {}, queue_pulls: [], pulls: [], closed_pulls: [], rereads: {} };
    }
    const repos = await this.options.repos();
    const repo = repos.find((row) => row.name === repoName);
    if (!repo) throw new DenError("not_found", `リポジトリが見つかりません: ${repoName}`);
    const homeRepos = await this.workingRepos();
    // リビジョンは内容を読む前に読む
    const rev = this.workState.rev(repo.fullName);
    const closed = this.workState.closedPulls(repo.fullName).pulls;
    const held = this.workState.get(repo.fullName);
    const status = this.states.of(repo.fullName, this.statusContext(repo.fullName));
    const names = this.personaNames(repos);
    const { owners, queues, pulls: queuedPulls } = this.queuesOf(repo, names);
    const creators = this.creatorsOf(repo, names);
    const pullCreators = this.pullCreatorsOf(repo, names);
    const viewer = this.workState.viewer();
    // PR を立てたのが信頼するアカウントか（`trustedAuthor` と同じ決め方）。手がかりは PR ごとに作らず 1 回だけ作る
    const trusted = this.statusContext(repo.fullName, true).trusted;
    const targets = this.diffTargets(repo, homeRepos);
    const diffOf = (number: number) => {
      const state = targets.get(number);
      const diff = state ? this.workState.diff(repo.fullName, number, state, repo.excludedDirs) : null;
      return diff ? { diff } : {};
    };
    const greens = this.greenMarks(repo.fullName);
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
          const created_by = creators.get(issue.number) ?? null;
          const colleague = colleagueOf({ author: issue.author, author_avatar }, created_by !== null, viewer);
          const { external, later } = status(issue);
          const { owner, position, working } = owners.get(issue.number) ?? NO_OWNER;
          return { ...rest, external, later, owner, position, working, created_by, colleague };
        }),
      queues,
      queue_pulls: queuedPulls,
      pulls: (held?.pulls ?? []).filter((pull) => pull.state === "open").map((pull) => ({ ...pull, ...diffOf(pull.number), ...(owners.get(pull.number) ?? NO_OWNER), trusted: trusted?.(pull.author ?? null) ?? false, created_by: pullCreators.get(pull.number) ?? null, all_green: showsAllGreen(greens, pull) })),
      closed_pulls: closed.map((pull) => ({ ...pull, ...diffOf(pull.number) })),
      rereads: this.rereadsOf(repo.fullName),
    };
  }

  /** リポジトリ `repoFull` の、直近の `REREAD_SHOWN_MS` に人格が書き換えた issue と PR の番号ごとの、最後の書き換えの連番（`RepoWorkSummary.rereads`）。 */
  private rereadsOf(repoFull: string): Record<string, number> {
    const id = repoFull.toLowerCase();
    const since = this.now() - REREAD_SHOWN_MS;
    const shown: Record<string, number> = {};
    for (const row of this.rereads.values()) if (row.repo === id && row.at >= since) shown[String(row.number)] = row.seq;
    return shown;
  }

  /**
   * 人格が本文かタイトルを書き換えた issue か PR に、新しい連番を記録し、`list_work` のリビジョンを上げる。コンソールは連番が変わったら本文を GitHub から引き直す（`rereads`）。
   * `call` は書き換えたツールの呼び出しの id。同じ呼び出しの同じ番号は 1 度だけ記録する。
   */
  private noteRewrite(repo: Repo, number: number, call: string): void {
    if (isSupport(repo)) return;
    const id = rereadKey(repo.fullName, number);
    const callKey = `${call}\t${id}`;
    if (this.rereadCalls.has(callKey)) return;
    const now = this.now();
    // コンソールに載せる間を過ぎた書き換えは捨てる
    for (const [key, at] of this.rereadCalls) if (at < now - REREAD_SHOWN_MS) this.rereadCalls.delete(key);
    for (const [key, row] of this.rereads) if (row.at < now - REREAD_SHOWN_MS) this.rereads.delete(key);
    this.rereadCalls.set(callKey, now);
    this.rereads.set(id, { repo: repo.fullName.toLowerCase(), number, seq: ++this.rereadSeq, at: now });
    this.workState.touch(repo.fullName);
  }

  /**
   * コンソールで一覧の列を引いたとき（`refresh_work`。#1430）。リポジトリの issue と PR を、見回りを待たずに GitHub から問い合わせ直し、`work` と同じものを返す。
   * オフラインのリポジトリも問い合わせる（見回りは、オンラインの人格のいるリポジトリしか問い合わせ直さない）。
   * issue か PR のどちらかを問い合わせ直せないか、`REFRESH_TIMEOUT` を過ぎたら `github_failed`（問い合わせは走らせたまま）。`repos.json` にないリポジトリは `not_found`。
   */
  async refreshWork(repoName: string): Promise<RepoWorkSummary> {
    const support = this.supportRepo();
    if (support && repoName === support.name) return this.work(repoName);
    const repo = (await this.options.repos()).find((row) => row.name === repoName);
    if (!repo) throw new DenError("not_found", `リポジトリが見つかりません: ${repoName}`);
    const since = this.now();
    const poll = this.pollRepo(repo).then(
      () => true,
      (error) => {
        console.error("work:", error);
        return null;
      },
    );
    const done = await withTimeout(REFRESH_TIMEOUT, () => poll);
    // 問い合わせに失敗した側は前の結果を持ち続けるので、取得した時刻で見分ける
    const held = this.workState.get(repo.fullName);
    const fresh = (at: number | null | undefined) => at != null && at >= since;
    if (!done || !fresh(held?.issues_at) || !fresh(held?.pulls_at)) throw new DenError("github_failed", `GitHub から ${repo.fullName} の issue と PR を取得できませんでした`);
    return this.work(repoName);
  }

  /**
   * リポジトリの閉じた issue と、issue のない閉じた PR を、閉じた時刻の新しい順に（`list_closed_issues`。#1151）。`repos.json` にないリポジトリは `not_found`。
   * `den.db` に残した分から返し、GitHub には問い合わせない。
   */
  async closedIssues(repoName: string, { before, limit }: ClosedQuery): Promise<ClosedIssueList> {
    const support = this.supportRepo();
    if (support && repoName === support.name) return { repo: support.name, repo_full: support.fullName, work_rev: this.workState.rev(support.fullName), issues: [], more: false };
    const repos = await this.options.repos();
    const repo = repos.find((row) => row.name === repoName);
    if (!repo) throw new DenError("not_found", `リポジトリが見つかりません: ${repoName}`);
    // リビジョンは内容を読む前に読む
    const rev = this.workState.rev(repo.fullName);
    const { items, more } = this.workState.closedItems(repo.fullName, before, limit);
    const names = this.personaNames(repos);
    const owners = this.working.closedOwners(repo.fullName, items.map((item) => (item.kind === "issue" ? item.number : item.pull.number)));
    const ownerOf = (number: number): CreatorPersona | null => {
      const id = owners.get(number);
      return id === undefined ? null : { id, name: names.get(id) ?? null };
    };
    // マージした PR の変化量。数えられない PR は足さない
    const diffOf = (numbers: readonly number[]) => {
      const diff = sumDiff(numbers.flatMap((n) => this.workState.diff(repo.fullName, n, "merged", repo.excludedDirs) ?? []));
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

  /** issue と PR の両方を、den を起動してから 1 度は取れたか。 */
  private workFetched(repo: Repo): boolean {
    const held = this.workState.get(repo.fullName);
    return held !== null && held.issues_at !== null && held.pulls_at !== null;
  }

  /**
   * オンラインの人格のいるリポジトリの issue と PR を問い合わせる。5 分ごとに呼ぶ。問い合わせのしかたは `runPoll`。
   * 結果はメモリにしかなく、起動し直すと消えるので、オフラインのリポジトリも 1 度取れるまでは問い合わせる（#1138）。
   */
  async pollWork(): Promise<void> {
    // 閉じた PR の取得のうち失敗した分は、問い合わせないリポジトリの分もやり直す
    this.workState.resumeClosed();
    if (this.polling) return;
    this.polling = true;
    try {
      const { repos, targets } = await this.locked(async () => {
        const available = await this.availableRepos();
        const entries = this.records(available);
        const byJob = await this.agentsOf(entries.map(([record]) => record));
        const online = new Set<string>();
        for (const [record, repo] of entries) {
          if (this.processOf(record, byJob) !== null) online.add(repo.name);
        }
        // サポートは GitHub のリポジトリを持たないので問い合わせない
        const repos = available.filter((repo) => !isSupport(repo));
        return { repos, targets: repos.filter((repo) => online.has(repo.name) || !this.workFetched(repo)) };
      }, false); // 読むだけ。一覧は変えない
      // den を動かしているアカウントは、取れるまで見回りのたびに、issue の問い合わせの前に 1 回取りにいく。読めなくても issue の見回りは続ける。
      // 初めて取れたら、同僚の issue が変わるので、もう結果を持っているリポジトリのリビジョンを上げる
      if (await this.workState.lookupViewer()) for (const repo of repos) if (this.workState.get(repo.fullName)) this.workState.touch(repo.fullName);
      // 結び付かないまま古くなった番号の分からない作成は、問い合わせないリポジトリの分も消す
      try {
        this.creators.expire(this.now());
      } catch (error) {
        console.error("issue: 古い番号の分からない作成を消せません:", error);
      }
      await Promise.all(targets.map((repo) => this.pollRepo(repo, repos)));
    } finally {
      this.polling = false;
    }
  }

  /**
   * 1 リポジトリの issue と PR を問い合わせる。同じリポジトリの問い合わせは 1 つずつ走らせ、走っている間に頼まれた分は、その後の 1 回にまとめる。
   * ロックの中から待たない（後半でロックを取る）。
   */
  private pollRepo(repo: Repo, repos?: Repo[]): Promise<void> {
    if (isSupport(repo)) return Promise.resolve(); // GitHub のリポジトリを持たない
    const id = repo.fullName.toLowerCase();
    let slot = this.workPolls.get(id);
    if (!slot) this.workPolls.set(id, (slot = { tail: Promise.resolve(), waiting: null }));
    if (slot.waiting) return slot.waiting;
    const own = slot;
    const run = own.tail.then(() => {
      own.waiting = null; // 走り始めた後に頼まれた分は、次の 1 回にする
      return this.runPoll(repo, repos);
    });
    own.waiting = run;
    own.tail = run.catch(() => undefined);
    return run;
  }

  /**
   * 問い合わせの間はロックを持たない。前の問い合わせで open だった PR がマージされたか閉じられたら、そのリポジトリの記録に足す。
   * 人格が自分でマージした PR（「PR #85 をマージ」の記録がある）は重ねて出さない。`issues` のマージ権から、閉じた issue を外す。
   */
  private async runPoll(repo: Repo, repos?: Repo[]): Promise<void> {
    const since = this.now();
    this.workPolledAt.set(repo.fullName.toLowerCase(), since);
    const before = this.workState.rev(repo.fullName);
    // URL を出さずに立てた issue は、結果を持ち替えた後、リビジョンを上げて知らせる前に、番号の分からない作成とタイトルで結び付ける。
    // head が変わった PR と閉じた PR のオールグリーン（#1147）も、そこで外す
    const settle = (fetched: readonly WorkPull[] | null) => {
      const linked = this.linkCreations(repo.fullName, [], false);
      return this.dropStaleGreens(repo, fetched, since) || linked;
    };
    const changes = await this.workState.poll(repo.fullName, settle).finally(() => {
      if (this.workState.rev(repo.fullName) !== before) this.changes.notify();
    });
    // PR のお知らせの宛先は、キューから削除する前のオーナー
    const owners = this.pullOwners(changes);
    const unblocked = this.unblockedOwners(repo, this.settleWaits(repo));
    // 宣言を外す処理が失敗しても（den.db・GitHub）、マージ権の外しと PR の記録は続ける
    if (this.working.any()) {
      await this.clearClosedMarks(repo).catch((error) => console.error(`working: ${repo.fullName}: 閉じた issue の宣言を外せません:`, error));
    }
    // 変化量は切り離して読む（待たず、失敗も見回りに響かせない）。閉じたものを対応中から外した後に、対象を選ぶ
    void this.refreshDiffs(repo);
    let rewritten: Array<{ number: number; status: IssueStatus }> = [];
    try {
      rewritten = this.findRewrites(repo);
    } catch (error) {
      console.error(`issue: ${repo.fullName}: 外から書き換えられた issue を確認できません:`, error);
    }
    const issueRights = [...this.merges.values()].some(hasIssueRight);
    const ended = changes.some((change) => change.state === "merged" || change.state === "closed");
    if (!issueRights && !ended && owners.length === 0 && unblocked.length === 0 && rewritten.length === 0) return;
    // マージ権と記録は den.db に書くので、personas.json は書かない。一覧のリビジョンは、マージ権を外したときだけ増やす
    await this.locked(async () => {
      let dropped = this.resetClosedMerges(repos ?? (await this.availableRepos()));
      const found = rewritten.filter(({ number, status }) => this.states.report(repo.fullName, number, status, this.now()));
      const reported = found.map(({ number }) => number);
      for (const { number, status } of found) {
        const text = status.overflowed ? `#${number} は 10 回を超えて編集されたので、受け入れ直してください` : `#${number} が外から書き換えられた`;
        this.addRepoEvent(repo, text, ["den"], issueUrl(repo, number));
      }
      const overflowed = found.filter(({ status }) => status.overflowed).map(({ number }) => number);
      if (this.dropRepoMerges(repo, reported.filter((number) => !overflowed.includes(number)), "外から書き換えられた")) dropped = true;
      if (this.dropRepoMerges(repo, overflowed, "10 回を超えて編集された")) dropped = true;
      try {
        if (this.working.clear(repo.fullName, reported).length > 0) this.workState.touch(repo.fullName);
      } catch (error) {
        console.error(`working: ${repo.fullName}: 外から書き換えられた issue をキューから削除できません:`, error);
      }
      if (dropped) this.bumpPersonas();
      for (const change of changes) {
        if (change.state !== "merged" && change.state !== "closed") continue;
        if (change.state === "merged" && this.mergedByPersona(change.pull.url)) continue;
        const event = pullEvent({ ...change, state: change.state });
        this.addSharedEvent(repo.fullName, "pr", event.text, event.tags, event.at ?? this.now(), change.pull.url, change.pull.title ? { title: change.pull.title } : {});
      }
      this.noticePulls(owners);
      this.noticeUnblocked(unblocked);
    }, false);
  }

  /**
   * 持っている issue と `den.db` の待っている印（`issue-waits.ts`）を比べ、印を書き直す（#1397）。止めている issue がすべて閉じた issue を返す。
   * その印は、知らせが人格に届いたときに消す（`notices`）。オーナーがいない・連絡係がオフで知らせられない間も残すので、後でオーナーが付けば知らせる。
   * den が止まっている間に閉じた分と、届ける前に den が止まった分も、起動した後の見回りで返す。den.db を読み書きできなければ記録に残して空を返す。
   */
  private settleWaits(repo: Repo): WorkIssue[] {
    const held = this.workState.get(repo.fullName);
    if (held?.issues_at == null) return [];
    try {
      const { add, unblocked, drop } = waitChanges(held.issues, this.waits.of(repo.fullName));
      if (add.length > 0 || drop.length > 0) this.waits.update(repo.fullName, add, drop, this.now());
      return unblocked;
    } catch (error) {
      console.error(`issue: ${repo.fullName}: 待っている issue の印を読み書きできません:`, error);
      return [];
    }
  }

  /** 止めている issue がすべて閉じた issue（`issues`）ごとに、オーナー（キューに入れていた人格）を引く。オーナーのいない issue は返さない。連絡係を持たない den では引かない。 */
  private unblockedOwners(repo: Repo, issues: readonly WorkIssue[]): Array<{ issue: WorkIssue; persona: string }> {
    if (!this.options.liaison) return [];
    return issues.flatMap((issue) => {
      try {
        const persona = this.working.owner(repo.fullName, issue.number)?.persona;
        return persona ? [{ issue, persona }] : [];
      } catch (error) {
        console.error(`working: ${repo.fullName}: #${issue.number} のオーナーを引けません:`, error);
        return [];
      }
    });
  }

  /**
   * 止めている issue がすべて閉じた issue のオーナーに、連絡係で知らせる（#1397）。もういない人格には知らせない。まだ届けていない同じお知らせは重ねない。ロックの中で呼ぶ。
   * 宛先がオフラインなら、ほかのお知らせと同じく、オンラインになってから届ける。
   */
  private noticeUnblocked(found: ReadonlyArray<{ issue: WorkIssue; persona: string }>): void {
    let added = false;
    for (const { issue, persona } of found) {
      if (!this.store.get(persona)) continue;
      const key = issue.url.toLowerCase();
      if ([...this.reviews, ...this.delivering].some((row) => row.kind === "unblocked" && row.persona === persona && row.key === key)) continue;
      this.reviews.push({ kind: "unblocked", persona, key, text: unblockedText(issue) });
      added = true;
    }
    if (!added) return;
    this.reviewRev++;
    this.changes.notify();
  }

  /** 対象の PR（`diffTargets`）のうち open なものの変化量を読み直す。マージされた PR の分は `den.db` に残してある。失敗しても投げない。 */
  private async refreshDiffs(repo: Repo): Promise<void> {
    try {
      const targets = this.diffTargets(repo, await this.workingRepos());
      await this.workState.readDiffs(repo.fullName, [...targets].flatMap(([number, state]) => (state === "open" ? [number] : [])));
    } catch (error) {
      console.error(`work: ${repo.fullName}: PR の変化量を読めません:`, error);
    }
  }

  /**
   * 変化量をコンソールに出す PR の番号と状態（#1133。番号の順）。対応中の open な PR（対応中の issue を閉じる PR と、対応中の PR）と、
   * 最近クローズしたものとして出す、マージされた PR（ホームの列と、イシューのタブの直近の閉じた PR）。`repos` はホームに出すリポジトリ。
   */
  private diffTargets(repo: Repo, repos: Repo[]): Map<number, "open" | "merged"> {
    const known = this.linker([repo]).pullsOf(repo.fullName);
    const targets = new Map<number, "open" | "merged">();
    const add = (wanted: "open" | "merged", number: number, state: WorkPull["state"] | null) => {
      if (state === wanted) targets.set(number, wanted);
    };
    for (const row of this.working.of(repo.fullName)) {
      if (row.working_at === null) continue;
      if (row.kind === "pull") add("open", row.number, known.get(row.number)?.state ?? "open");
      else for (const pull of closingPulls(known, repo.fullName, row.number)) add("open", pull.number, pull.state);
    }
    for (const pull of this.workState.closedPulls(repo.fullName).pulls) add("merged", pull.number, pull.state);
    for (const { row, repo: home } of this.recentlyClosed(repos, this.personaNames(repos))) {
      if (home.fullName.toLowerCase() !== repo.fullName.toLowerCase()) continue;
      if (row.kind === "pull") add("merged", row.number, known.get(row.number)?.state ?? row.pull_state);
      else for (const pull of pullsClosing(known, repo.fullName, row.number, row.pulls)) add("merged", pull.number, pull.state);
    }
    return new Map([...targets].sort(([a], [b]) => a - b));
  }

  /**
   * ホームに出す、直近に閉じた issue と PR の受け持ち（閉じた時刻の新しい順に `CLOSED_ISSUES_SHOWN` 件）。
   * 受け持ちが一覧にいないもの、また受け持たれたもの、持っている結果で開き直したものは除く。
   */
  private recentlyClosed(repos: Repo[], names: ReadonlyMap<string, string>): Array<{ row: ClosedRow; repo: Repo }> {
    const byKey = new Map(repos.map((repo) => [repo.fullName.toLowerCase(), repo]));
    const found: Array<{ row: ClosedRow; repo: Repo }> = [];
    for (const row of this.working.closed()) {
      if (found.length >= CLOSED_ISSUES_SHOWN) break;
      const repo = byKey.get(row.repo);
      if (!repo || !names.has(row.persona) || this.working.owner(repo.fullName, row.number)) continue;
      const held = this.workState.get(repo.fullName);
      const now = (row.kind === "pull" ? held?.pulls : held?.issues)?.find((item) => item.number === row.number);
      if (now?.state !== "open") found.push({ row, repo });
    }
    return found;
  }

  /**
   * マージされた PR、新しく出た PR、push された PR（`changes` の `merged`・`opened`・`pushed`）ごとに、その PR と PR が閉じる issue のオーナー（キューに入れていた人格）を引く。オーナーのいない PR は返さない。
   * PR が閉じた後はキューから削除するので、削除する前に呼ぶ。キューを読めなければ知らせない。
   */
  private pullOwners(changes: readonly PullChange[]): Array<{ change: PullChange & { state: PullNotice }; personas: string[] }> {
    const found: Array<{ change: PullChange & { state: PullNotice }; personas: string[] }> = [];
    // 連絡係を持たない den では知らせないので、引かない（出た・push された PR だけの見回りで、ロックに入らないように）
    if (!this.options.liaison) return found;
    for (const change of changes) {
      // fork から出た PR は知らせない（外からの PR や push で、人格が動く道にしない）
      if (change.state === "closed" || change.pull.cross_repository) continue;
      try {
        const items = [{ repo: change.repo, number: change.pull.number }, ...change.pull.closes];
        const personas = [...new Set(items.flatMap((item) => this.working.owner(item.repo, item.number)?.persona ?? []))];
        if (personas.length > 0) found.push({ change: { ...change, state: change.state }, personas });
      } catch (error) {
        console.error(`working: ${change.repo}: PR #${change.pull.number} のオーナーを引けません:`, error);
      }
    }
    return found;
  }

  /**
   * PR のオーナーに、連絡係で「PR #n がマージされました」（#1036）「PR #n が出ました」「PR #n に push されました」（#1245）を知らせる。その後の片付けは人格に任せる。
   * オーナーが自分でマージした・作成した・push した PR（`pullDoneBy`）と、もういない人格には知らせない。まだ届けていない同じお知らせは重ねない。連絡係を持たない den では知らせない。ロックの中で呼ぶ。
   * push されたお知らせは、まだ届けていない同じお知らせがあれば、その回の push（`rounds`）を足して 1 つにする。届けている最中なら別に積む（外からの push を落とさないよう、重なってもよいとする）。
   */
  private noticePulls(found: ReadonlyArray<{ change: PullChange & { state: PullNotice }; personas: string[] }>): void {
    if (!this.options.liaison) return;
    let added = false;
    for (const { change, personas } of found) {
      const { pull, state: kind } = change;
      const key = pull.url.toLowerCase();
      const pushed = kind === "pushed" ? { rounds: [{ since: change.since, at: this.now() }], branch: branchUrl(change.repo, pull.branch) } : {};
      const request: Omit<Request, "persona"> = { kind, key, text: pullNoticeText(kind, pull), tick: this.ticksRead, ...pushed };
      for (const persona of personas) {
        if (!this.store.get(persona)) continue;
        if (this.pullDoneBy(persona, request)) continue;
        const same = (row: Request) => row.kind === kind && row.persona === persona && row.key === key;
        const waiting = this.reviews.find(same);
        if (waiting && kind === "pushed") {
          waiting.rounds = [...(waiting.rounds ?? []), ...request.rounds!];
          waiting.tick = this.ticksRead;
          continue;
        }
        if (waiting || (kind !== "pushed" && this.delivering.some(same))) continue;
        this.reviews.push({ ...request, persona });
        added = true;
      }
    }
    if (!added) return;
    this.reviewRev++;
    this.changes.notify();
  }

  /**
   * フックからの依頼。人格の Bash のコマンドが issue と PR を変えうる（`gh pr …`・`git push` など）なら、そのリポジトリを問い合わせ直す。
   * 本文かタイトルを書き換えて成功したコマンド（`call` はそのツールの呼び出しの id。フックは成功したときだけ渡す）なら、その issue か PR の書き換えを記録する（`noteRewrite`）。
   * PR の番号を指していなければ、`output`（コマンドの標準出力の URL の行）から決める。
   * 問い合わせの終わりは待たずに、問い合わせ直すリポジトリの短縮名を返す。den の人格でなければ何もしない。
   */
  async workRefresh(sessionId: string, command: string, cwd: string | null, output = "", call: string | null = null): Promise<{ repos: string[] }> {
    const record = this.store.all().find((row) => row.sessionId !== null && row.sessionId === sessionId);
    if (!record) return { repos: [] };
    const targets = workTargets(command);
    if (targets.length === 0) return { repos: [] };
    const repos = await this.options.repos();
    for (const action of call ? gitActions(gitOps(command), output) : []) {
      const repo = workRepo({ repo: action.repo, path: null }, cwd, record, repos);
      if (repo) this.noteRewrite(repo, action.number, call!);
    }
    const chosen = new Map<string, Repo>();
    for (const target of targets) {
      const repo = workRepo(target, cwd, record, repos);
      if (repo) chosen.set(repo.name, repo);
    }
    for (const repo of chosen.values()) this.pollRepo(repo).catch((error) => console.error("work:", error));
    return { repos: [...chosen.keys()] };
  }

  /**
   * `issues` のマージ権から、閉じた issue と、マージされたか閉じた PR（指定に入れた PR の番号）を 1 つずつ外し、外した番号ごとに記録に残す。指定がすべて外れたら `none` に戻す。
   * issue と PR の状態は持っている結果で見る。持っている結果にない番号は、閉じたか分からないので外さない。外したら true。
   */
  private resetClosedMerges(repos: Repo[]): boolean {
    let reset = false;
    for (const [id, right] of this.merges) {
      if (!hasIssueRight(right)) continue;
      const record = this.store.get(id);
      const repo = record && repos.find((row) => row.name === record.repo);
      if (!record || !repo) continue;
      const held = this.workState.get(repo.fullName);
      const issues = held?.issues ?? [];
      const closed = right.issues.filter((number) => issues.some((issue) => issue.number === number && issue.state === "closed"));
      if (closed.length > 0 && this.dropMerges(record, closed, "issue が閉じた", [...IMPORTANT, QUIET])) reset = true;
      // 指定に入れた PR の番号は、その PR がマージされたか閉じたら外す（#720）
      const pulls = held?.pulls ?? [];
      const ended = right.issues.filter((number) => pulls.some((pull) => pull.number === number && pull.state !== "open"));
      if (ended.length > 0 && this.dropMerges(record, ended, "PR が閉じた", [...IMPORTANT, QUIET])) reset = true;
    }
    return reset;
  }

  /**
   * 人格の `issues` のマージ権から `numbers` の issue を外し、外した issue ごとに記録に「マージ権を OFF #n（理由）」を残す。指定がすべて外れたら `none` に戻す。
   * 指定にない issue は飛ばす。記録のタグは `tags`。ロックの中で呼ぶ。外したら true。
   */
  private dropMerges(record: PersonaRecord, numbers: number[], why: string, tags: readonly string[] = IMPORTANT): boolean {
    const right = this.merges.get(record.id);
    if (!right || !hasIssueRight(right)) return false;
    const dropped = right.issues.filter((number) => numbers.includes(number));
    if (dropped.length === 0) return false;
    const rest = right.issues.filter((number) => !dropped.includes(number));
    this.putMerge(record.id, rest.length === 0 ? { mode: "none", issues: [] } : { mode: "issues", issues: rest });
    for (const number of dropped) this.addEvent(record, "merge", `マージ権を OFF #${number}（${why}）`, tags);
    return true;
  }

  /** リポジトリの人格すべての `issues` のマージ権から `numbers` の issue を外す（`dropMerges`）。ロックの中で呼ぶ。外したら true。 */
  private dropRepoMerges(repo: Repo, numbers: number[], why: string): boolean {
    let dropped = false;
    for (const record of this.store.all()) {
      if (record.repo === repo.name && this.dropMerges(record, numbers, why)) dropped = true;
    }
    return dropped;
  }

  /**
   * 閉じた issue と、issue でない番号（PR、ない番号）を並びから外す（受け持ちと対応中も外れる）。外したらリビジョンを上げる。
   * 持っている結果の issue はその状態で決め、持っている結果の open な issue に見当たらない番号は、GitHub に 1 件ずつ問い合わせて決める（問い合わせに失敗したら残す）。
   * open な issue を上限で読み止めていたら、見当たらない番号は上限の外の open な issue でありうるので、問い合わせずに残す。
   * issue の問い合わせに一度も成功していなければ、issue の項目には何もしない。
   * 並びに入れた PR（#723）は、マージされたか閉じたら外す。持っている結果の PR はその状態で決め、持っている結果にない PR は GitHub に 1 件ずつ問い合わせて決める
   * （問い合わせに失敗したら残す。PR でない番号は外す）。PR の問い合わせに一度も成功していなければ、PR の項目には何もしない。
   * 閉じた PR の受け持ちも、閉じた issue と同じくコンソールのホームの直近に閉じたものに残す（閉じ方つき）。
   */
  private async clearClosedMarks(repo: Repo): Promise<void> {
    const held = this.workState.get(repo.fullName);
    const rows = this.working.of(repo.fullName);
    if (!held || rows.length === 0) return;
    const marked = new Set(held.issues_at === null ? [] : rows.filter((row) => row.kind === "issue").map((row) => row.number));
    const state = new Map(held.issues.map((issue) => [issue.number, issue.state]));
    const titles = new Map(held.issues.map((issue) => [issue.number, issue.title]));
    const reasons = new Map(held.issues.flatMap((issue) => (issue.state_reason === null ? [] : [[issue.number, issue.state_reason] as const])));
    const gone = [...marked].filter((number) => state.get(number) === "closed");
    // 閉じた issue（ない番号は除く）の受け持ちは、コンソールのホームの直近に閉じた issue に残す
    const closed = new Set(gone);
    for (const number of held.issues_capped ? [] : [...marked].filter((n) => !state.has(n))) {
      const found = await this.workState.issueState(repo.fullName, number);
      if (found?.state === "closed" || found?.state === "gone") gone.push(number);
      if (found?.state === "closed") {
        closed.add(number);
        if (found.title) titles.set(number, found.title);
        if (found.state_reason) reasons.set(number, found.state_reason);
      }
    }
    // マージされたか閉じた PR の閉じ方（直近に閉じたものに残す）
    const ends = new Map<number, PullEnd>();
    if (held.pulls_at !== null) {
      const pulls = new Map(held.pulls.map((pull) => [pull.number, pull]));
      for (const row of rows) {
        if (row.kind !== "pull") continue;
        let found: { state: WorkPull["state"]; title: string } | undefined = pulls.get(row.number);
        if (!found) {
          const looked = await this.workState.issueState(repo.fullName, row.number);
          // 引けなかったら残す
          if (looked === null) continue;
          // PR でない番号は外す（直近に閉じたものには残さない）
          if (!looked.pull) {
            gone.push(row.number);
            continue;
          }
          found = looked.pull;
        }
        if (found.state === "open") continue;
        gone.push(row.number);
        closed.add(row.number);
        ends.set(row.number, found.state);
        if (found.title) titles.set(row.number, found.title);
      }
    }
    const removed = this.working.clear(repo.fullName, gone);
    if (removed.length === 0) return;
    try {
      const done = removed.filter((row) => closed.has(row.number));
      const { pullsOf } = this.linker([repo]);
      // PR の行（#723）には閉じる PR を残さない
      const pulls = new Map(done.map((row) => [row.number, row.kind === "pull" ? [] : closingPulls(pullsOf(repo.fullName), repo.fullName, row.number)]));
      this.working.recordClosed(repo.fullName, done, titles, pulls, this.now(), reasons, ends);
    } catch (error) {
      console.error(`working: ${repo.fullName}: 閉じた issue のオーナーを残せません:`, error);
    }
    this.workState.touch(repo.fullName);
  }

  /**
   * 持っている open な issue のうち、受け入れた後に外からタイトルか本文を変えられ、まだ知らせていないもの。
   * den を動かしているアカウントが分からない間は、どの issue も編集では「外から」にならないので、見つからない。
   */
  private findRewrites(repo: Repo): Array<{ number: number; status: IssueStatus }> {
    const issues = (this.workState.get(repo.fullName)?.issues ?? []).filter((issue) => issue.state === "open");
    if (issues.length === 0) return [];
    const status = this.states.of(repo.fullName, this.statusContext(repo.fullName));
    return issues.flatMap((issue) => {
      const found = status(issue);
      return found.rewritten && !found.reported ? [{ number: issue.number, status: found }] : [];
    });
  }

  /**
   * issue の状態を決める手がかり。信頼するアカウントは、den を動かしているアカウントと `trustedAccounts`。
   * den を動かしているアカウントが分からない間は、そのアカウントの編集と見分けられないので、編集では「外から」にしない。
   * `strict` なら、分からない間も `trustedAccounts` だけを信頼して編集を見る（マージの判定で「確かめられない」を見分けるため）。
   */
  private statusContext(repoFull: string, strict = false): StatusContext {
    const viewer = this.workState.viewer()?.toLowerCase() ?? null;
    const created = new Map([...this.creators.of(repoFull)].map(([number, creator]) => [number, creator.at]));
    if (viewer === null && !strict) return { created, trusted: null };
    return { created, trusted: (login) => login !== null && (login.toLowerCase() === viewer || this.trustedAccounts.has(login.toLowerCase())) };
  }

  /**
   * 持っている issue か PR の結果が古ければ（`WORK_STALE_MS`）、リポジトリごと取り直すのを待つ。issue か PR を操作する前に呼ぶ（#1141）。
   * オフラインのリポジトリは定期に取り直さないので、その後に閉じられた・マージされた・書き換えられたものを古い結果で決めないため。1 度も取れていなければ何もしない（番号ごとに引いて決める）。
   * 取り直せないか、`REFRESH_TIMEOUT` を過ぎたら、止めずに持っている結果で進める。`pollRepo` がロックを取るので、ロックの中から呼ばない。
   */
  private async refreshStale(repo: Repo): Promise<void> {
    const held = this.workState.get(repo.fullName);
    const stale = (at: number | null | undefined) => at != null && this.now() - at >= WORK_STALE_MS;
    if (!stale(held?.issues_at) && !stale(held?.pulls_at)) return;
    const poll = this.pollRepo(repo).then(
      () => true,
      (error) => {
        console.error("work:", error);
        return null;
      },
    );
    await withTimeout(REFRESH_TIMEOUT, () => poll);
  }

  /**
   * open な issue でなければ投げる。持っている結果にない番号は GitHub で 1 件引いて確かめる（立てたばかりで、まだ問い合わせていない issue もある）。
   * 持っている結果が古いかは見ない。操作の入口で、先に `refreshStale` を呼ぶ。
   * 閉じている issue は `conflict`（`closed` が真なら通す）、issue でない番号（PR、ない番号）は `invalid`、確かめられなければ `github_failed`。返すのは issue とその状態。
   * `catchUp` があり、受け入れていない issue なら、トランスクリプトの読みかけの分を読んでから決め直す（人格が立てたばかりで、作成の記録をまだ読んでいない issue のため）。
   * `catchUp` が人格なら、先にその人格だけを読み、それでも受け入れていなければオンラインの人格すべてを読む（立てたのはその人格とは限らない）。
   * 先に 1 人だけを読むのは、全員を読むと解析の時間（`talkBudget`）を使い切ってその人格まで届かないことがあり、全員を読むのは重いため。`all` ならはじめから全員を読む。
   */
  private async requireIssue(
    repo: Repo,
    number: number,
    closed = false,
    catchUp: PersonaRecord | "all" | null = null,
    looked?: IssueLookup,
  ): Promise<{ issue: StatusIssue & LinkIssue; status: IssueStatus }> {
    if (isSupport(repo)) throw new DenError("invalid", SUPPORT_NO_ISSUES);
    const held = this.workState.get(repo.fullName)?.issues.find((row) => row.number === number);
    // `looked` は呼び出し側が GitHub で引いたばかりの結果（引き直さない）
    const found = held ?? looked ?? (await this.workState.issueState(repo.fullName, number));
    if (found === null) throw new DenError("github_failed", `#${number} を GitHub から取得できませんでした`);
    if (found.state === "gone") throw new DenError("invalid", `#${number} は issue ではありません（PR の番号か、ない番号です）`);
    if (found.state === "closed" && !closed) throw new DenError("conflict", `#${number} は閉じています`);
    const issue = { ...found, state: found.state, number };
    let status = this.states.one(repo.fullName, issue, this.statusContext(repo.fullName));
    if (catchUp === null || status.accepted_at !== null) return { issue, status };
    for (const only of catchUp === "all" ? [null] : [catchUp, null]) {
      await this.catchUpTranscripts(only);
      // URL を出さずに立てた issue は、番号の分からない作成と結び付けてから決める
      this.linkCreations(repo.fullName, [{ ...found, number }]);
      status = this.states.one(repo.fullName, issue, this.statusContext(repo.fullName));
      if (status.accepted_at !== null) break;
    }
    return { issue, status };
  }

  /**
   * 番号の分からない作成を、持っている結果の issue と `extra`（GitHub で 1 件引いた issue）に結び付ける（`IssueCreators.link`）。
   * 結び付けたら true を返し、`touch` なら `list_work` のリビジョンを上げる。書けなくてもログに出すだけ。
   */
  private linkCreations(repoFull: string, extra: readonly LinkIssue[] = [], touch = true): boolean {
    try {
      if (!this.creators.hasPending(repoFull)) return false;
      const byNumber = new Map<number, LinkIssue>();
      for (const issue of this.workState.get(repoFull)?.issues ?? []) byNumber.set(issue.number, issue);
      for (const issue of extra) byNumber.set(issue.number, issue);
      const linked = this.creators.link(repoFull, [...byNumber.values()], this.workState.viewer());
      if (linked && touch) this.workState.touch(repoFull);
      return linked;
    } catch (error) {
      console.error(`issue: ${repoFull}: 番号の分からない作成を結び付けられません:`, error);
      return false;
    }
  }

  /** 人格の id から絵文字のない名前（`plainName`）。`repos` にリポジトリのない人格は除く。 */
  private personaNames(repos: Repo[]): Map<string, string> {
    const byName = new Map(repos.map((repo) => [repo.name, repo]));
    return plainPersonaNames(this.store.all().flatMap((record) => (byName.has(record.repo) ? [[record, byName.get(record.repo)!] as [PersonaRecord, Repo]] : [])));
  }

  /** リポジトリの issue の番号ごとの、その issue を立てた人格。一覧にもういない人格は名前を null に。 */
  private creatorsOf(repo: Repo, names: Map<string, string>): Map<number, CreatorPersona> {
    const result = new Map<number, CreatorPersona>();
    for (const [number, { persona }] of this.creators.of(repo.fullName)) result.set(number, { id: persona, name: names.get(persona) ?? null });
    return result;
  }

  /** リポジトリの PR の番号ごとの、その PR を出した人格（den が記録した PR の作成から）。一覧にもういない人格は名前を null に。 */
  private pullCreatorsOf(repo: Repo, names: Map<string, string>): Map<number, CreatorPersona> {
    const result = new Map<number, CreatorPersona>();
    for (const [number, persona] of this.pullCreators.of(repo.fullName)) result.set(number, { id: persona, name: names.get(persona) ?? null });
    return result;
  }

  /**
   * リポジトリの issue（と PR）の番号ごとの受け持ち（人格、並びの中の位置、対応中）と、人格の id ごとの並びと、並びに入っている PR の番号（小さい順）。
   * 一覧にない人格の受け持ちは除く。
   */
  private queuesOf(repo: Repo, names: Map<string, string>): { owners: Map<number, OwnerInfo>; queues: Record<string, number[]>; pulls: number[] } {
    const owners = new Map<number, OwnerInfo>();
    const queues: Record<string, number[]> = {};
    const pulls: number[] = [];
    for (const row of this.working.of(repo.fullName)) {
      const name = names.get(row.persona);
      if (name === undefined) continue;
      const ref = { id: row.persona, name };
      owners.set(row.number, { owner: ref, position: row.position, working: row.working_at === null ? [] : [{ ...ref, at: row.working_at }] });
      (queues[row.persona] ??= []).push(row.number);
      if (row.kind === "pull") pulls.push(row.number);
    }
    return { owners, queues, pulls: pulls.sort((a, b) => a - b) };
  }

  /**
   * issue（か PR）の受け持ちを、ツールの結果の形で。`kind` は、並びに入っていれば並びの種類、なければ渡した種類（渡さなければ、持っている結果の PR にあれば PR、なければ issue）。
   */
  private ownerResult(repo: Repo, number: number, kind?: QueueKind): WorkingResult {
    const { owners } = this.queuesOf(repo, this.personaNames([repo]));
    const found = this.working.owner(repo.fullName, number)?.kind ?? kind ?? (this.workState.get(repo.fullName)?.pulls.some((pull) => pull.number === number) ? "pull" : "issue");
    return { repo: repo.name, repo_full: repo.fullName, issue: number, kind: found, ...(owners.get(number) ?? NO_OWNER), work_rev: this.workState.rev(repo.fullName) };
  }

  /**
   * 並びに入れる・対応中にする番号を確かめ、種類を返す。issue なら「イシュー」の issue でなければ投げる（`requireNow`）。
   * PR なら（issue を立てずに PR だけで作るとき。#723）、人格のリポジトリの open な PR でなければ投げる（閉じた・マージした PR は `conflict`）。
   * den を動かしているアカウントが分かっていて、PR を立てたのが信頼するアカウント（`trustedAuthor`）でなければ `conflict`（「外から」の issue と同じ扱い）。
   * 分からない間は、そのアカウントの PR と見分けられないので通す。PR は持っている結果で open なら引き直さず、ほかは GitHub で 1 件引く。
   */
  private async requireItem(repo: Repo, number: number, catchUp: PersonaRecord | "all" | null = null): Promise<QueueKind> {
    if (isSupport(repo)) throw new DenError("invalid", SUPPORT_NO_ISSUES);
    const held = this.workState.get(repo.fullName);
    if (held?.issues.some((issue) => issue.number === number)) {
      await this.requireNow(repo, number, catchUp);
      return "issue";
    }
    // 持っている結果で閉じている PR は、開き直したかもしれないので引き直す（引けなければ持っている結果で決める）
    const heldPull = held?.pulls.find((row) => row.number === number);
    let pull: { state: WorkPull["state"]; author?: string } | undefined = heldPull?.state === "open" ? heldPull : undefined;
    if (!pull) {
      const found = await this.workState.issueState(repo.fullName, number);
      if (found === null && !heldPull) throw new DenError("github_failed", `#${number} を GitHub から取得できませんでした`);
      if (found && found.state !== "gone") {
        await this.requireNow(repo, number, catchUp, found);
        return "issue";
      }
      pull = found?.pull ?? heldPull;
      if (!pull) throw new DenError("invalid", `#${number} は issue でも PR でもありません（ない番号です）`);
    }
    if (pull.state !== "open") throw new DenError("conflict", `PR #${number} は${pull.state === "merged" ? "マージ済み" : "閉じています"}`);
    if (this.workState.viewer() !== null && !this.trustedAuthor(repo.fullName, pull)) {
      throw new DenError("conflict", `PR #${number} は信頼するアカウントが作成した PR ではないので、キューに入れられません`);
    }
    return "pull";
  }

  /**
   * 「イシュー」（open で、「外から」でも「要検討」でもない issue）でなければ投げる（`requireIssue` のほか、「外から」と「要検討」は `conflict`）。
   * `catchUp` は `requireIssue` と同じ。
   */
  private async requireNow(repo: Repo, number: number, catchUp: PersonaRecord | "all" | null = null, looked?: IssueLookup): Promise<{ issue: StatusIssue & LinkIssue; status: IssueStatus }> {
    const found = await this.requireIssue(repo, number, false, catchUp, looked);
    if (found.status.external) throw new DenError("conflict", externalMessage(number));
    if (found.status.later) throw new DenError("conflict", `#${number} は「要検討」の issue です。利用者と決めて Ready になってからにしてください`);
    return found;
  }

  /**
   * 人格が issue を対応中にする・対応中を外す（`set_active`）。`id` は人格の id か `owner/repo`（そのメイン）。issue は人格のリポジトリのもの。
   * 対応中にできるのは受け持ちの人格だけ。受け持ちのない issue を対応中にしたら、その人格の並びの先頭に入れて受け持ちにする。ほかの人格の受け持ちなら `conflict`。
   * 変わったら、`list_work` のリビジョンを上げ、人格の記録に「#n を対応中にした」「#n の対応中を解除した」を残す。対応中を外しても、受け持ちと並びはそのまま。
   * 対応中にするのは「イシュー」の issue と、人格のリポジトリの open な PR（issue を立てずに PR だけで作るとき。#723）だけ（`requireItem`）。外すのは、どの番号でも受け付ける。
   * PR の記録は「PR #n を対応中にした」「PR #n の対応中を解除した」。
   */
  async setActive(id: string, issue: unknown, active: unknown): Promise<WorkingResult> {
    if (!Number.isSafeInteger(issue) || (issue as number) < 1) throw new DenError("invalid", "issue は 1 以上の整数です");
    if (typeof active !== "boolean") throw new DenError("invalid", "active は true か false です");
    const number = issue as number;
    const [record, repo] = await this.resolveIssueHolder(id);
    if (!active) {
      return this.locked(async () => {
        const owner = this.liveOwner(repo, number);
        if (owner?.persona === record.id && this.working.setWorking(repo.fullName, number, null)) {
          this.workState.touch(repo.fullName);
          this.addEvent(record, "den", `${itemLabel(number, owner.kind)} の対応中を解除した`, ["den"], this.now(), itemUrl(repo, number, owner.kind));
        }
        return this.ownerResult(repo, number);
      }, false);
    }
    await this.refreshStale(repo);
    // 立てたばかりの issue は、先に呼んだ人格を読み、ほかの人格が立てたものかもしれないので、それで決まらなければオンラインの人格すべてを読む
    const kind = await this.requireItem(repo, number, record);
    return this.locked(async () => {
      // GitHub を引いている間においとました人格には、受け持ちを足さない
      if (!this.store.get(record.id)) throw new DenError("not_found", `人格が見つかりません: ${id}`);
      const owner = this.liveOwner(repo, number);
      if (owner && owner.persona !== record.id) throw new DenError("conflict", `${itemLabel(number, kind)} のオーナーは ${this.nameOf(owner.persona, repo)}。移してもらってから`);
      const entered = !owner && this.working.place(repo.fullName, number, record.id, 1, kind).changed;
      if (this.working.setWorking(repo.fullName, number, this.now()) || entered) {
        this.workState.touch(repo.fullName);
        this.addEvent(record, "den", `${itemLabel(number, kind)} を対応中にした`, ["den"], this.now(), itemUrl(repo, number, kind));
      }
      return this.ownerResult(repo, number, kind);
    }, false);
  }

  /**
   * 人格が PR にオールグリーンを立てる・取り下げる（`set_all_green`。#1147）。`id` は人格の id か `owner/repo`（そのメイン）。PR は人格のリポジトリのもの。
   * 立てるときは、持っている結果は古いことがあるので PR を必ず 1 件引き直し、その head を残す。open でない PR、fork から出た PR、信頼するアカウントが作成していない PR は `conflict`、
   * 引けなければ `github_failed`。取り下げは、どの番号でも受け付ける。
   * 変わったら、`list_work` のリビジョンを上げ、人格の記録に「PR #n をオールグリーンにした」「PR #n のオールグリーンを取り下げた」を残す。
   */
  async setAllGreen(id: string, pr: unknown, allGreen: unknown): Promise<AllGreenResult> {
    if (!Number.isSafeInteger(pr) || (pr as number) < 1) throw new DenError("invalid", "pr は 1 以上の整数です");
    if (typeof allGreen !== "boolean") throw new DenError("invalid", "all_green は true か false です");
    const number = pr as number;
    const [record, repo] = await this.resolveIssueHolder(id);
    const url = itemUrl(repo, number, "pull");
    if (!allGreen) {
      if (this.greens.remove(repo.fullName, number)) {
        this.workState.touch(repo.fullName);
        this.addEvent(record, "den", `PR #${number} のオールグリーンを取り下げた`, ["den"], this.now(), url);
      }
      return { repo: repo.name, repo_full: repo.fullName, pr: number, all_green: false, head: null, work_rev: this.workState.rev(repo.fullName) };
    }
    const pull = await this.workState.view(repo.fullName, number);
    if (!pull) throw new DenError("github_failed", `PR #${number} を GitHub から取得できませんでした（PR でない番号かもしれません）`);
    if (pull.state !== "open") throw new DenError("conflict", `PR #${number} はもう${pull.state === "merged" ? "マージされています" : "閉じています"}`);
    // set_active と同じく、fork から出た PR と、信頼するアカウントが作成していない PR は断る
    if (pull.cross_repository) throw new DenError("conflict", `PR #${number} は fork から出た PR なので、オールグリーンにできません`);
    if (this.workState.viewer() !== null && !this.trustedAuthor(repo.fullName, pull)) {
      throw new DenError("conflict", `PR #${number} は信頼するアカウントが作成した PR ではないので、オールグリーンにできません`);
    }
    if (!pull.head) throw new DenError("github_failed", `PR #${number} の head を取得できませんでした`);
    const before = this.greenMarks(repo.fullName).get(number);
    this.greens.set(repo.fullName, number, pull.head, this.now());
    if (before?.head !== pull.head) {
      this.workState.touch(repo.fullName);
      this.addEvent(record, "den", `PR #${number} をオールグリーンにした`, ["den"], this.now(), url);
    }
    return { repo: repo.name, repo_full: repo.fullName, pr: number, all_green: true, head: pull.head, work_rev: this.workState.rev(repo.fullName) };
  }

  /** リポジトリの立っているオールグリーン。`den.db` を読めなければ、ログに残して空にする（一覧は出す）。 */
  private greenMarks(repoFull: string): Map<number, AllGreenMark> {
    try {
      return this.greens.of(repoFull);
    } catch (error) {
      console.error(`all green: ${repoFull}: 読めません:`, error);
      return new Map();
    }
  }

  /**
   * 見回りで取り直した PR から、オールグリーンを外す（#1147）。立てたときから head が変わった PR と、閉じた・マージされた PR。
   * 見るのは、この回に GitHub から取得できた PR（`fetched`）だけ。取得が欠けて持ち続けた前の PR の head では決めない。取得できなかった PR は分からないので外さない。
   * 外すのは `since`（問い合わせを始めた時刻）より前に立てたものだけ（問い合わせの間に新しい head で立て直したものを、古い結果で外さない）。
   * head が変わって外したら、リポジトリの記録に残す。外したら true。
   */
  private dropStaleGreens(repo: Repo, fetched: readonly WorkPull[] | null, since: number): boolean {
    if (!fetched) return false;
    let dropped = false;
    try {
      for (const [number, mark] of this.greens.of(repo.fullName)) {
        if (mark.at >= since) continue;
        const pull = fetched.find((row) => row.number === number);
        if (!pull) continue;
        const moved = pull.state === "open" && pull.head !== undefined && pull.head !== mark.head;
        if (pull.state === "open" && !moved) continue;
        if (!this.greens.remove(repo.fullName, number)) continue;
        dropped = true;
        if (moved) this.addRepoEvent(repo, `PR #${number} の head が変わったので、オールグリーンを外した`, ["den"], pull.url);
      }
    } catch (error) {
      console.error(`all green: ${repo.fullName}: 外せません:`, error);
    }
    return dropped;
  }

  /**
   * 人格が issue なしで出した PR（人格のリポジトリの、作成の記録のあった `pulls`。番号から作成の記録の時刻）を、その人格のキューの先頭に入れて対応中にする（#786）。
   * `set_active` の呼び忘れの備え。作った直後に本文へ `Closes #n` を足すことがあるので、持っている結果は使わず、PR を必ず 1 件引き直して決める。
   * 引けた PR は、入れるかを決めたときに作った人格の表に書き、二度と決めない。引けなければ書かず、次に作成の記録を読んだときに試し直す。
   * 入れないもの: 受け持ちのある PR（キューにある、ほかの人格の受け持ち）、閉じた・マージした PR、信頼するアカウントが立てていない PR、
   * 閉じる issue のどれかがいずれかの人格のキューにある PR（issue の側で扱う）。入れたら `list_work` のリビジョンを上げ、「PR #n を対応中にした」を残す。
   */
  private async claimCreatedPulls(record: PersonaRecord, repo: Repo, pulls: ReadonlyMap<number, number>): Promise<void> {
    if (isSupport(repo)) return;
    // リポジトリの分からない閉じる issue は、マージの判定と同じく、どのリポジトリの issue ともみなさない
    const queued = (issue: { repo: string; number: number }) => {
      if (issue.repo === "") return false;
      const owner = this.working.owner(issue.repo, issue.number);
      return owner !== null && Boolean(this.store.get(owner.persona));
    };
    for (const [number, at] of pulls) {
      const pull = await this.workState.view(repo.fullName, number);
      if (!pull) continue;
      await this.locked(async () => {
        // ほかの読み取りで先に決めた PR は決め直さない
        if (!this.pullCreators.add(record.id, { repo: repo.fullName.toLowerCase(), number }, at)) return;
        if (pull.state !== "open" || (this.workState.viewer() !== null && !this.trustedAuthor(repo.fullName, pull))) return;
        // 引いている間に、おいとました・受け持ちが決まった・閉じる issue がキューに入ったものは入れない
        if (!this.store.get(record.id) || this.liveOwner(repo, number) || pull.closes.some(queued)) return;
        this.working.place(repo.fullName, number, record.id, 1, "pull");
        this.working.setWorking(repo.fullName, number, this.now());
        this.workState.touch(repo.fullName);
        this.addEvent(record, "den", `${itemLabel(number, "pull")} を対応中にした`, ["den"], this.now(), itemUrl(repo, number, "pull"));
      }, false);
    }
  }

  /** issue の受け持ち。受け持ちの人格が一覧にいなければ（おいとまで移しそこねた）、受け持ちなしとして null。 */
  private liveOwner(repo: Repo, number: number): QueueRow | null {
    const owner = this.working.owner(repo.fullName, number);
    return owner && this.store.get(owner.persona) ? owner : null;
  }

  /** 人格の絵文字のない名前。一覧にいなければ id。 */
  private nameOf(id: string, repo: Repo): string {
    return this.personaNames([repo]).get(id) ?? id;
  }

  /**
   * issue を人格の並びに入れる・並べ替える・渡す（`queue_issue`）。`id` は人格の id か `owner/repo`（そのメイン）。issue は人格のリポジトリのもの。
   * `position` は 1 始まりで、省けば末尾。ほかの人格の受け持ちなら、その人格から外して移し（渡す）、issue 単位のマージ権も移す（`moveMerge`）。
   * 対象は「イシュー」の issue と、人格のリポジトリの open な PR（#723）だけ（`requireItem`）。変わったら `list_work` のリビジョンを上げ、入れたら「#n を <名前> のキューに入れた」、移したら「#n を <前> から <後> に移した」を、
   * 関わった人格の記録に残す（PR は「PR #n を …」）。
   */
  async queueIssue(id: string, issue: unknown, position: unknown): Promise<WorkingResult> {
    if (!Number.isSafeInteger(issue) || (issue as number) < 1) throw new DenError("invalid", "issue は 1 以上の整数です");
    if (position !== undefined && position !== null && (!Number.isSafeInteger(position) || (position as number) < 1)) throw new DenError("invalid", "position は 1 以上の整数です");
    const number = issue as number;
    const [record, repo] = await this.resolveIssueHolder(id);
    await this.refreshStale(repo);
    // 立てたばかりの issue は、先に渡す相手を読み、ほかの人格が立てたものかもしれないので、それで決まらなければオンラインの人格すべてを読む
    const kind = await this.requireItem(repo, number, record);
    return this.locked(async () => {
      if (!this.store.get(record.id)) throw new DenError("not_found", `人格が見つかりません: ${id}`);
      this.enqueue(record, repo, number, (position as number | undefined) ?? null, kind);
      return this.ownerResult(repo, number, kind);
    }, false);
  }

  /**
   * issue（か PR）を人格の並びの `position`（null なら末尾）に入れ、記録を残し、渡したならマージ権を移す。ロックの中で呼ぶ。入れた位置を返す。
   */
  private enqueue(record: PersonaRecord, repo: Repo, number: number, position: number | null, kind: QueueKind = "issue"): number {
    const { from, changed } = this.working.place(repo.fullName, number, record.id, position, kind);
    const row = this.working.owner(repo.fullName, number);
    const at = row?.position ?? 1;
    if (!changed) return at;
    this.workState.touch(repo.fullName);
    const label = itemLabel(number, row?.kind ?? kind);
    const url = itemUrl(repo, number, row?.kind ?? kind);
    const name = this.nameOf(record.id, repo);
    // 一覧にいない人格の受け持ちは、受け持ちなしとして入れる
    const previous = from === null ? undefined : this.store.get(from);
    if (!previous) {
      this.addRepoEvent(repo, `${label} を ${name} のキューに入れた`, ["den"], url);
    } else if (previous.id !== record.id) {
      this.addRepoEvent(repo, `${label} を ${this.nameOf(previous.id, repo)} から ${name} に移した`, ["den"], url);
      if (this.moveMerge(previous, record, number, `${name} に移した`)) this.bumpPersonas();
    }
    return at;
  }

  /**
   * issue 単位のマージ権を `from` から `to` へ移す。`from` の「イシュー」の指定に `number` があるときだけ。外した側に「マージ権を OFF #n（理由）」、足した側に「マージ権を ON #n」を残す。
   * ロックの中で呼ぶ。移したら true。
   */
  private moveMerge(from: PersonaRecord, to: PersonaRecord, number: number, why: string): boolean {
    // 付けた時刻は移しても変えない（移して、PR が作成された後に付けたマージ権にしない）
    const at = this.granted.get(from.id)?.issues.get(number);
    if (!this.dropMerges(from, [number], why)) return false;
    const before = this.mergeOf(to.id);
    const next = mergeStep(before, undefined, undefined, { add: number });
    if (sameMerge(before, next)) return true;
    this.putMerge(to.id, next, at === undefined ? undefined : new Map([[number, at]]));
    for (const text of mergeChanges(before, next)) this.addEvent(to, "merge", text, IMPORTANT);
    return true;
  }

  /**
   * issue を人格の並びから外す（`unqueue_issue`）。受け持ちと対応中も外れ、その人格の issue 単位のマージ権からも外す。
   * 受け持っていなければ何もしない。ほかの人格の受け持ちなら `conflict`。外したら `list_work` のリビジョンを上げ、「#n を <名前> のキューから削除した」を残す。
   */
  async unqueueIssue(id: string, issue: unknown): Promise<WorkingResult> {
    if (!Number.isSafeInteger(issue) || (issue as number) < 1) throw new DenError("invalid", "issue は 1 以上の整数です");
    const number = issue as number;
    const [record, repo] = await this.resolveIssueHolder(id);
    return this.locked(async () => {
      const owner = this.liveOwner(repo, number);
      if (owner && owner.persona !== record.id) throw new DenError("conflict", `${itemLabel(number, owner.kind)} のオーナーは ${this.nameOf(owner.persona, repo)} です`);
      if (owner && this.working.remove(repo.fullName, number)) {
        this.workState.touch(repo.fullName);
        this.addEvent(record, "den", `${itemLabel(number, owner.kind)} を ${this.nameOf(record.id, repo)} のキューから削除した`, ["den"], this.now(), itemUrl(repo, number, owner.kind));
        if (this.dropMerges(record, [number], "受け持ちをやめた")) this.bumpPersonas();
      }
      return this.ownerResult(repo, number, owner?.kind);
    }, false);
  }

  /**
   * コンソールの「進める」（`advance_issue`）。「イシュー」の issue を `personaId` の人格の並びの末尾に入れ、連絡係で知らせる。オフラインならオンにする（オンにできなければ何も変えない）。
   * 受け持ちのある issue は `conflict`。ほかの失敗は `requireNow` と同じ。人格がリポジトリの人格でなければ `invalid`。連絡係を持たない den では `unavailable`。
   */
  async advanceIssue(repoName: string, issue: unknown, personaId: string): Promise<AdvanceResult> {
    if (!Number.isSafeInteger(issue) || (issue as number) < 1) throw new DenError("invalid", "issue は 1 以上の整数です");
    const number = issue as number;
    const repo = await this.repoNamed(repoName);
    if (!this.options.liaison) throw new DenError("unavailable", "連絡係を起動しない設定（DEN_LIAISON=false）なので、作業を頼めません");
    const [target, home] = await this.resolveIssueHolder(personaId);
    if (home.name !== repo.name) throw new DenError("invalid", `${personaId} は ${repo.name} の人格ではありません`);
    await this.refreshStale(repo);
    await this.requireNow(repo, number);
    const owner = this.liveOwner(repo, number);
    if (owner) throw new DenError("conflict", `#${number} はもう ${this.nameOf(owner.persona, repo)} のキューにあります`);
    // オフラインならオンにする（オンライン・接続中・エラーなら何もしない。実行中のプロセスは止めない）。オンにできなければ、並びもお知らせも変えない
    await this.switchOn(target.id, false);
    const position = await this.locked(async () => {
      if (!this.store.get(target.id)) throw new DenError("not_found", `人格が見つかりません: ${personaId}`);
      const now = this.liveOwner(repo, number);
      if (now) throw new DenError("conflict", `#${number} はもう ${this.nameOf(now.persona, repo)} のキューにあります`);
      return this.enqueue(target, repo, number, null);
    }, false);
    const url = issueUrl(repo, number);
    if (!this.reviews.some((row) => row.kind === "advance" && row.persona === target.id && row.key === url)) {
      this.reviews.push({ kind: "advance", persona: target.id, key: url, text: advanceText(number, url) });
      this.reviewRev++;
    }
    this.changes.notify();
    return { repo: repo.name, repo_full: repo.fullName, issue: number, persona: { id: target.id, name: plainName(home, target.role) }, position, work_rev: this.workState.rev(repo.fullName) };
  }

  /**
   * issue の「要検討」を付け外しする（`set_later`）。`repoName` は `repos.json` の短縮名か `owner/repo`。
   * 変わったら、`list_work` のリビジョンを上げ、リポジトリのメインの記録に「#n を要検討にした」「#n を Ready にした」を残す。
   * 付けるのは open な issue だけ、外すのは閉じた issue も受け付ける。持っている結果にない番号は GitHub で 1 件引いて確かめる。
   * 「外から」の issue と、付けるときの閉じている issue は `conflict`、issue でない番号（PR、ない番号）は `invalid`、確かめられなければ `github_failed`。
   * 「要検討」はアサインの目安で、アサインと担当の issue の検出の仕方は変えない。
   * 「要検討」にしたら、リポジトリの人格の `issues` のマージ権からその issue を外す（`dropRepoMerges`）。Ready に戻しても付け直さない。
   */
  async setLater(repoName: string, issue: unknown, later: unknown): Promise<LaterResult> {
    if (!Number.isSafeInteger(issue) || (issue as number) < 1) throw new DenError("invalid", "issue は 1 以上の整数です");
    if (typeof later !== "boolean") throw new DenError("invalid", "later は true か false です");
    const number = issue as number;
    const repo = await this.repoNamed(repoName);
    await this.refreshStale(repo);
    // 呼んだ人格は分からないので、立てたばかりの issue はオンラインの人格すべてのトランスクリプトを読む
    const { status } = await this.requireIssue(repo, number, !later, "all");
    if (status.external || status.accepted_at === null) throw new DenError("conflict", externalMessage(number));
    if (status.later !== later) {
      this.states.setLater(repo.fullName, number, later, status.accepted_at, this.now());
      this.workState.touch(repo.fullName);
      this.addRepoEvent(repo, later ? `#${number} を要検討にした` : `#${number} を Ready にした`, ["den"], issueUrl(repo, number));
    }
    // Ready に戻しても付け直さない。並びからも外す
    if (later) {
      await this.locked(async () => {
        // 並びから外せなくても（den.db）、マージ権の片付けまで進める
        try {
          if (this.working.clear(repo.fullName, [number]).length > 0) this.workState.touch(repo.fullName);
        } catch (error) {
          console.error(`working: ${repo.fullName}: 要検討にした #${number} をキューから削除できません:`, error);
        }
        if (this.dropRepoMerges(repo, [number], "要検討にした")) this.bumpPersonas();
      }, false);
    }
    return { repo: repo.name, repo_full: repo.fullName, issue: number, later, work_rev: this.workState.rev(repo.fullName) };
  }

  /**
   * issue か PR を 1 件、本文まで返す（`get_issue`）。コンソールから呼ぶ。`repoName` は `repos.json` の短縮名か `owner/repo`。
   * 毎回 GitHub で引く。issue の状態（「外から」「要検討」、閉じたもの）によらず返す。PR も、閉じたものとマージしたものを返す。
   * ない番号は `invalid`、引けなければ `github_failed`。
   */
  async getIssue(repoName: string, issue: unknown): Promise<IssueDetail> {
    if (!Number.isSafeInteger(issue) || (issue as number) < 1) throw new DenError("invalid", "issue は 1 以上の整数です");
    const number = issue as number;
    const repo = await this.repoNamed(repoName);
    if (isSupport(repo)) throw new DenError("invalid", SUPPORT_NO_ISSUES);
    const found = await this.workState.issueDetail(repo.fullName, number);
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
    if (!Number.isSafeInteger(issue) || (issue as number) < 1) throw new DenError("invalid", "issue は 1 以上の整数です");
    const number = issue as number;
    const repo = await this.repoNamed(repoName);
    // 取り直しや見回りで結果が入れ替わっても、押したときにコンソールに出ていた結果の時刻で受け入れる
    const shown = this.workState.get(repo.fullName)?.issues.find((row) => row.number === number);
    await this.refreshStale(repo);
    const { issue: found, status } = await this.requireIssue(repo, number);
    if (!status.external) throw new DenError("conflict", `#${number} は「外から」の issue ではありません`);
    const seen = shown ?? found;
    const times = [seen.edits[0]?.at, seen.renames[0]?.at, seen.created_at ?? undefined].filter((at): at is number => at !== undefined);
    this.states.accept(repo.fullName, number, times.length > 0 ? Math.max(...times) : this.now(), this.now());
    this.workState.touch(repo.fullName);
    this.addRepoEvent(repo, `#${number} を受け入れた`, ["den"], issueUrl(repo, number));
    return { repo: repo.name, repo_full: repo.fullName, issue: number, later: false, work_rev: this.workState.rev(repo.fullName) };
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
    if (!Number.isSafeInteger(issue) || (issue as number) < 1) throw new DenError("invalid", "issue は 1 以上の整数です");
    const number = issue as number;
    const repo = await this.repoNamed(repoName);
    if (!this.options.liaison) throw new DenError("unavailable", "連絡係を起動しない設定（DEN_LIAISON=false）なので、検討を頼めません");
    await this.refreshStale(repo);
    const { issue: found, status } = await this.requireIssue(repo, number);
    if (status.external || !status.later) throw new DenError("conflict", `#${number} は「要検討」の issue ではありません`);
    // 立てた人格がまだ分からないときだけ、トランスクリプトの読みかけの分を読み、番号の分からない作成と結び付けてから決める。
    // 番号の分からない作成は読んだ後に積まれるので、読む前の hasPending では見分けられない（linkCreations は積まれていなければ何もしない）
    if (!this.creators.of(repo.fullName).has(number)) {
      await this.catchUpTranscripts(null);
      this.linkCreations(repo.fullName, [found]);
    }
    const creator = this.creators.of(repo.fullName).get(number)?.persona;
    const entries = this.records(await this.availableRepos());
    // ほかのリポジトリの人格が立てた issue は、その issue のあるリポジトリのメインが受け持つ
    const entry =
      entries.find(([record]) => record.id === creator && record.repo === repo.name) ?? entries.find(([record]) => record.id === repo.name);
    if (!entry) throw new DenError("not_found", `${repo.name} の人格が見つかりません`);
    const [target, home] = entry;
    // オフラインならオンにする（オンライン・接続中・エラーなら何もしない。実行中のプロセスは止めない）。オンにできなければ、お知らせも記録も残さない
    await this.switchOn(target.id, false);
    const name = plainName(home, target.role);
    const url = issueUrl(repo, number);
    // タイトルは持っている結果（古いことも、外から書き換えられることもある）なので、お知らせには入れない
    if (!this.reviews.some((review) => review.kind === "review" && review.persona === target.id && review.key === url)) {
      this.reviews.push({ kind: "review", persona: target.id, key: url, text: reviewText(number, url) });
      this.reviewRev++;
    }
    this.addRepoEvent(repo, `#${number} の検討を ${name} に頼んだ`, ["den"], url);
    this.changes.notify();
    return { repo: repo.name, repo_full: repo.fullName, issue: number, persona: { id: target.id, name } };
  }

  /**
   * コンソールの「ひと眠り」（`ask_nap`）。オンラインの人格に、自動のひと眠りと同じ文（`NAP_TEXT`）を連絡係で送る。人格は作業の切れ目で /den:oyasumi する。`id` は人格の id か `owner/repo`（そのメイン）。
   * 自動のひと眠りの条件（日をまたいだ、動きがない、対応中の issue がない）は見ない（対応中でも頼む）。届ける直前には、頼んだときと同じセッションかだけを見直す（ひと眠りした後なら捨てる）。
   * 記録「おやすみなさいの声をかけた」は、自動のひと眠りと同じく、届けたときに残す。届けたら、そのセッションのひと眠りを受け付ける。
   * まだ届けていない同じセッションへの依頼があれば重ねない。まだ届けていない自動の依頼は、コンソールの依頼に置き換える。
   * オンラインでない人格（オフライン、接続中、エラー、まだセッションがない）は `conflict`。連絡係を持たない den（`DEN_LIAISON=false`）では `unavailable`。
   */
  async askNap(id: string): Promise<{ id: string; name: string }> {
    if (!this.options.liaison) throw new DenError("unavailable", "連絡係を起動しない設定（DEN_LIAISON=false）なので、ひと眠りを頼めません");
    const [record, repo] = await this.resolve(id);
    const name = plainName(repo, record.role);
    const { state } = await this.liveState(record, await this.agentsOf([record]));
    const sessionId = record.sessionId;
    if (state !== "online" || !sessionId) throw new DenError("conflict", `${name} はオンラインではないので、ひと眠りを頼めません`);
    await this.queueNap(record, sessionId, this.now());
    this.changes.notify();
    return { id: record.id, name };
  }

  /**
   * 人格のセッションへのひと眠りの依頼を、連絡係で届ける分に積む（`ask_nap` と同じ）。`pressed` は頼んだ時刻。
   * 連絡係がお知らせを読む間（pendingNotices は依頼を取り出して届ける）と重ねないよう、お知らせの読みと同じ順番に並ぶ。
   */
  private queueNap(record: PersonaRecord, sessionId: string, pressed: number): Promise<void> {
    const add = () => {
      // 読む間に同じセッションへ声かけを届けていれば（自動の依頼）、重ねて頼まない
      if (record.napDelivered === sessionId && (record.napDeliveredAt ?? -Infinity) >= pressed) return;
      if (this.reviews.some((row) => row.kind === "nap" && row.persona === record.id && row.key === sessionId)) return;
      this.dropNap(record.id);
      this.reviews.push({ kind: "nap", persona: record.id, key: sessionId, text: NAP_TEXT });
      this.reviewRev++;
    };
    const queued = this.noticeQueue.then(add, add);
    this.noticeQueue = queued;
    return queued;
  }

  /**
   * コンソールの「ひと眠り（全員）」（`ask_nap_all`）。サポートを含む全人格に、`ask_nap` と同じひと眠りの依頼を出す。
   * オンラインと接続中の人格には今すぐ頼む（接続中なら、接続し終わってから届く）。セッションのあるオフラインの人格には依頼を取っておき（`napHeld`。`personas.json` に保存し、den を起動し直しても残る）、
   * 次に手でオンにするか自動復帰で同じセッションを再開したときに頼む。取っておいた印は連絡係が届けたときに外すので、積んだ依頼が届く前に捨てられても（オフにした、会議が終わった）、次にオンにしたときにまた積む。
   * エラーの人格と、セッションのない人格には頼まない。
   * `now` は今すぐ頼んだ数、`later` は取っておいた数。連絡係を持たない den では `unavailable`。
   */
  async askNapAll(): Promise<{ now: number; later: number }> {
    if (!this.options.liaison) throw new DenError("unavailable", "連絡係を起動しない設定（DEN_LIAISON=false）なので、ひと眠りを頼めません");
    const pressed = this.now();
    const { asks, later } = await this.locked(async () => {
      const entries = this.records(await this.availableRepos());
      const byJob = await this.agentsOf(entries.map(([record]) => record));
      const asks: Array<[PersonaRecord, string]> = [];
      let later = 0;
      let changed = false;
      for (const [record] of entries) {
        const sessionId = record.sessionId;
        if (!sessionId) continue;
        const { state } = await this.liveState(record, byJob);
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
      if (changed) await this.store.save();
      return { asks, later };
    });
    for (const [record, sessionId] of asks) await this.queueNap(record, sessionId, pressed);
    this.changes.notify();
    return { now: asks.length, later };
  }

  /**
   * issue のレビューの指摘を 1 つの回として記録する（`record_findings`）。`repoName` は `repos.json` の短縮名か `owner/repo`。
   * `round` を省けば次の回にする。`pr` は回でレビューした PR の番号（`Findings.record`）。issue と PR が GitHub にあるかは確かめない。記録したら `findings_rev` を上げる。
   */
  async recordFindings(
    repoName: string,
    issue: unknown,
    round: unknown,
    pr: unknown,
    findings: unknown,
  ): Promise<{ repo: string; repo_full: string; issue: number; round: number; pr: number | null; findings: Finding[]; findings_rev: number }> {
    const number = issueArg(issue);
    const roundNumber = optionalPositive(round, "round");
    const prNumber = optionalPositive(pr, "pr");
    const rows = newFindings(findings);
    const repo = await this.repoNamed(repoName);
    const recorded = this.findings.record(repo.fullName, number, roundNumber, prNumber, rows, this.now());
    // PR のある回なら、レビューした PR をコンソールに早く出す。終わりは待たない（続けて頼まれたら 1 回にまとまる）
    if (recorded.pr !== null) this.pollRepo(repo).catch((error) => console.error("work:", error));
    return { repo: repo.name, repo_full: repo.fullName, issue: number, ...recorded, findings_rev: this.bumpFindings(repo) };
  }

  /**
   * PR の GitHub のレビュー（行ごとの指摘とレビュー全体へのコメント。PR の会話欄のコメントは除く）のうち、まだ取り込んでいないものを、
   * issue の 1 つの回として取り込む（`import_github_reviews`）。取り込むものがなければ回を作らず、`round` が null。GitHub には書き戻さない。
   * 取得できなければ（ない PR も）`github_failed`。取り込んだら `findings_rev` を上げる。
   */
  async importGithubReviews(
    repoName: string,
    issue: unknown,
    pr: unknown,
  ): Promise<{ repo: string; repo_full: string; issue: number; round: number | null; pr: number; author: string | null; findings: Finding[]; approvals: GithubApproval[]; findings_rev: number }> {
    const number = issueArg(issue);
    const prNumber = optionalPositive(pr, "pr");
    if (prNumber === null) throw new DenError("invalid", "pr は 1 以上の整数です");
    const repo = await this.repoNamed(repoName);
    const reviews = await this.workState.pullReviews(repo.fullName, prNumber);
    if (!reviews) throw new DenError("github_failed", `PR #${prNumber} のレビューを GitHub から取得できませんでした（PR でない番号かもしれません）`);
    const imported = this.findings.importGithub(repo.fullName, number, prNumber, reviews.items.map(githubFinding), reviews.approvals, this.now());
    const base = { repo: repo.name, repo_full: repo.fullName, issue: number, pr: prNumber, author: reviews.author };
    if (!imported) return { ...base, round: null, findings: [], approvals: [], findings_rev: this.findingsRevs.get(repo.fullName.toLowerCase()) ?? 0 };
    this.pollRepo(repo).catch((error) => console.error("work:", error));
    return { ...base, round: imported.round, findings: imported.findings, approvals: imported.approvals, findings_rev: this.bumpFindings(repo) };
  }

  /** issue のレビューの指摘を回ごとに返す（`list_findings`）。`pr` を付ければその PR の回だけ。`findings_rev` は読む前のリビジョン。 */
  async listFindings(repoName: string, issue: unknown, pr: unknown): Promise<{ repo: string; repo_full: string; issue: number; rounds: FindingRound[]; findings_rev: number }> {
    const number = issueArg(issue);
    const prNumber = optionalPositive(pr, "pr");
    const repo = await this.repoNamed(repoName);
    const rev = this.findingsRevs.get(repo.fullName.toLowerCase()) ?? 0;
    const rounds = this.findings.list(repo.fullName, number, prNumber, (window) => this.skillArgsOf(repo.fullName, window));
    return { repo: repo.name, repo_full: repo.fullName, issue: number, rounds, findings_rev: rev };
  }

  /**
   * レビューの指摘の状態を替える（`set_finding`）。`finding` は `#<番号>-<記号>`（番号は PR か、PR のない回の issue）。替えたら `findings_rev` を上げる。
   * 分けた先が指摘のある issue 自身（同じリポジトリの同じ番号）なら `invalid`。返す `issue` は指摘のある issue。
   */
  async setFinding(
    repoName: string,
    finding: unknown,
    state: unknown,
    reason: unknown,
    splitTo: unknown,
  ): Promise<{ repo: string; repo_full: string; issue: number; finding: Finding; findings_rev: number }> {
    const ref = parseFindingRef(finding);
    const next = findingState(state);
    const why = optionalText(reason, "reason");
    const target = splitTarget(splitTo);
    const repo = await this.repoNamed(repoName);
    const changed = this.findings.set(repo.fullName, ref.number, ref.label, next, why, target?.text ?? null, this.now(), (issue) => {
      if (target !== null && target.number === issue && (target.repo === null || target.repo.toLowerCase() === repo.fullName.toLowerCase())) {
        throw new DenError("invalid", `split_to が指摘のある issue（#${issue}）自身です`);
      }
    });
    return { repo: repo.name, repo_full: repo.fullName, issue: changed.issue, finding: changed.finding, findings_rev: this.bumpFindings(repo) };
  }

  /**
   * コンソールから、見送り（`declined`）の指摘を採用（`accepted`）に替える（`accept_finding`）。替えたことを、連絡係でその指摘の回を記録した人格に知らせ、
   * 人格は直しを担当に送る。記録した人格が分からない（PR のない回など）か一覧にいなければ、指摘のある issue のオーナー、それもいなければリポジトリのメインに知らせる。だれもいなければ `conflict`。
   * 理由は「見送りから採用に替えました。<知らせた人格> に知らせました」に置き換える。見送りでない指摘は `conflict`、ない指摘は `not_found`。
   * PR のある回の指摘は、その PR が open だと den が分かるときだけ替え、マージしたか閉じた PR（直しを入れる先がない）と、状態の分からない PR では `conflict`（#1443）。
   * 知らせる人格がオフラインならオンにしに行く（待たない。オンにできなくてもお知らせは取っておき、オンラインになったら届ける）。
   * お知らせは `den.db`（`finding_notices`）にも残し、届ける前に den が止まったら起動した den が届ける。届ける前に宛先の担当がおいとましたら、メインに付け替える。
   * 連絡係を持たない den（`DEN_LIAISON=false`）では `unavailable`。
   */
  acceptFinding(repoName: string, finding: unknown): Promise<DeclinedChange> {
    return this.changeDeclined(repoName, finding, "accepted");
  }

  /**
   * コンソールから、見送り（`declined`）の指摘を別 issue に（`split`）替える（`split_finding`。#1443）。分けた先はまだないので空のまま替え、
   * 知らせる相手と届け方は `acceptFinding` と同じ。人格は issue を立て、`set_finding` で分けた先を入れる。PR の状態は問わない。
   * 理由は、分けた先が入るまで「見送りから別イシューに替えました。<知らせた人格> に知らせました」。
   */
  splitFinding(repoName: string, finding: unknown): Promise<DeclinedChange> {
    return this.changeDeclined(repoName, finding, "split");
  }

  /** 見送りの指摘を `to` に替え、連絡係で人格に知らせる（`acceptFinding`・`splitFinding`）。 */
  private async changeDeclined(repoName: string, finding: unknown, to: "accepted" | "split"): Promise<DeclinedChange> {
    const ref = parseFindingRef(finding);
    const word = to === "accepted" ? "採用" : "別イシュー";
    if (!this.options.liaison) throw new DenError("unavailable", `連絡係を起動しない設定（DEN_LIAISON=false）なので、${word}に替えたことを知らせられません`);
    const repo = await this.repoNamed(repoName);
    const text = `#${ref.number}-${ref.label}`;
    const found = this.findings.get(repo.fullName, ref.number, ref.label);
    if (found === null) throw new DenError("not_found", `${text} の指摘はありません`);
    if (to === "accepted" && found.pr !== null) {
      const pull = this.workState.get(repo.fullName)?.pulls.find((row) => row.number === found.pr);
      if (pull?.state !== "open") throw new DenError("conflict", `${text} の PR #${found.pr} が open だと確かめられないので、採用に替えられません（マージしたか閉じた PR には、直しを入れる先がありません）`);
    }
    // マージして issue が閉じるとキューから外れてオーナーも引けないので、最後はリポジトリのメインに知らせる
    const receiver = [found.recorded_by, this.liveOwner(repo, found.issue)?.persona, repo.name].find((id) => id != null && this.store.get(id));
    if (receiver == null) throw new DenError("conflict", `${text} の回を記録した人格も、#${found.issue} のオーナーも、${repo.name} のメインもいないので、知らせる相手がいません`);
    const [record, home] = await this.require(receiver);
    const name = sessionName(home, record.role);
    // 人格を引く間（await）に替わっていないかを、替える直前に見直す
    const now = this.findings.get(repo.fullName, ref.number, ref.label);
    if (now?.finding.state !== "declined") throw new DenError("conflict", `${text} は見送りの指摘ではありません`);
    const changed = this.findings.set(repo.fullName, ref.number, ref.label, to, `見送りから${word}に替えました。${name} に知らせました`, null, this.now(), undefined, true);
    // お知らせは den.db にも残し、届ける前に den が止まったら起動した den が届ける
    const key = `${repo.fullName.toLowerCase()}${text}`;
    const url = itemUrl(repo, found.issue, "issue");
    const notice = { key, persona: record.id, text: to === "accepted" ? acceptedText(text, found.issue, url) : splitText(text, found.issue, url) };
    this.findingNotices.add(notice, this.now());
    // 同じ指摘のまだ届けていないお知らせがあれば、宛先と文を置き換える（den.db と同じ）
    const queued = this.reviews.findIndex((row) => row.kind === "finding" && row.key === key);
    if (queued >= 0) this.reviews[queued] = { kind: "finding", ...notice };
    else if (!this.delivering.some((row) => row.kind === "finding" && row.persona === record.id && row.key === key && row.text === notice.text)) this.reviews.push({ kind: "finding", ...notice });
    this.reviewRev++;
    const result = { repo: repo.name, repo_full: repo.fullName, issue: changed.issue, finding: changed.finding, findings_rev: this.bumpFindings(repo), persona: { id: record.id, name } };
    this.changes.notify();
    // オンにするのは待たない（オンにできなくてもお知らせは取っておき、オンラインになったら届ける）
    this.switchOn(record.id, false).catch((error: unknown) => console.error(`findings: ${text} を${word}に替えたことを届ける ${record.id} をオンにできません:`, error));
    return result;
  }

  /**
   * 人格から利用者への質問を登録する（`ask_question`）。`question` を付ければ、答えを待つ自分のその質問の文と選択肢を置き換えて聞き直す
   * （答え済み・取り下げとほかの人格の質問は `conflict`、ない番号は `not_found`）。`recommend` は勧める選択肢の 1 始まりの番号で、
   * 聞き直しでは付けた値に置き換え、省けば外す。選択肢のない質問に付けたら `invalid`。`kind` は聞き直しで省けば元の種類のまま、新しく登録するときに省けば質問。`id` は人格の id か `owner/repo`（そのメイン）。登録・聞き直したら `questions_rev` を上げる。
   */
  async askQuestion(id: string, text: unknown, choices: unknown, question: unknown, recommend: unknown, kind?: unknown): Promise<QuestionResult> {
    const num = question === undefined || question === null ? null : parseQuestionRef(question);
    // コアルールの直しの案の承認は、文を替えさせない（承認の文と入れ替わる案がずれないように。聞き直しは propose_core_rule でだけ。#1101）
    if (num !== null && this.shared && (await this.shared.proposalFor(num)) !== null) {
      throw new DenError("conflict", `#q${num} はコアルールの直しの案の承認なので、聞き直しません。案を直すときは propose_core_rule で出し直してください`);
    }
    return this.putQuestion(id, text, choices, num, recommend, kind);
  }

  /** 質問を登録する・聞き直す（`askQuestion` の中身。コアルールの直しの案の承認の聞き直しは `proposeCoreRule` からだけ、ここを直に呼ぶ）。 */
  private async putQuestion(id: string, text: unknown, choices: unknown, num: number | null, recommend: unknown, kind?: unknown): Promise<QuestionResult> {
    const body = questionText(text);
    // アカウントの通知は den が登録して片付ける（人格が文を替えたり、ほかの種類にしたりしない）
    if (num !== null && this.questions.get(num).kind === "account") throw new DenError("conflict", `#q${num} は den のアカウントの通知なので、聞き直しません`);
    // 聞き直しで kind を省いたら、元の種類のまま（承認・連絡が質問に戻らないように）
    const sort = num !== null && (kind === undefined || kind === null) ? this.questions.get(num).kind : questionKind(kind);
    const list = kindChoices(sort, questionChoices(choices), recommend);
    const pick = sort === "question" ? questionRecommend(recommend, list) : null;
    const [record, repo] = await this.resolve(id, true);
    const row =
      num === null ? this.questions.ask(record.id, body, list, pick, this.now(), sort) : this.questions.update(num, record.id, body, list, pick, this.now(), sort);
    // 新しく登録したものだけ知らせる（聞き直しでは知らせない）
    if (num === null) this.pushQuestion(repo, record.role, row, row.text);
    return this.questionResult(repo, row);
  }

  /**
   * 質問・承認・連絡を、その種類をオンにしているブラウザに Web Push で知らせる（`push.ts`）。題は人格の名前、文は `body`。送り終えるのは待たず、失敗はログにだけ出す。
   * 人格の `ask_question` の新しい登録と、急ぎの速報の連絡の登録・追記（`addReportNotice`）から呼ぶ。
   */
  private pushQuestion(repo: Repo, role: string | null, row: Question, body: string, url = INBOX_URL): void {
    // 答えを待つ番号を載せ、受けたブラウザが答え済み・取り下げの質問の通知を閉じられるようにする
    const message = { title: sessionName(repo, role), body, url, tag: row.id, waiting: this.questions.waitingNums() };
    this.pushes.notify(row.kind, message).catch((error: unknown) => console.error(`push: ${row.id} を知らせられません:`, error));
  }

  /**
   * ブラウザの通知（`get_push`）。VAPID の公開鍵と、購読の宛先 `endpoint` がオンにしている種類（登録していなければ null。`endpoint` を省いても null）を返す。
   */
  getPush(endpoint: unknown): { public_key: string; kinds: QuestionKind[] | null } {
    return { public_key: this.pushes.publicKey, kinds: this.pushes.kindsOf(endpoint) };
  }

  /** ブラウザの通知の購読を登録するか、オンにする種類を置き換える（`set_push`）。 */
  setPush(subscription: unknown, kinds: unknown): { kinds: QuestionKind[] } {
    return { kinds: this.pushes.save(subscription, kinds) };
  }

  /** ブラウザの通知の購読を外す（`remove_push`）。 */
  removePush(endpoint: unknown): { removed: boolean } {
    return { removed: this.pushes.remove(endpoint) };
  }

  /** 答えを待つ自分の質問を番号の順に返す（`list_my_questions`）。`questions_rev` は読む前のリビジョン。 */
  async listMyQuestions(id: string): Promise<{ id: string; questions: Question[]; questions_rev: number }> {
    const [record, repo] = await this.resolve(id, true);
    return { id: record.id, questions: this.questions.list([record.id], true), questions_rev: this.questionsRevs.get(repo.fullName.toLowerCase()) ?? 0 };
  }

  /**
   * 人格の質問を、人格ごとに番号の順で返す（`list_questions`）。コンソールから呼ぶ。答え済み・取り下げも返す（記録の保持期間で消える）。
   * `repoName` を付ければ、そのリポジトリ（短縮名か `owner/repo`）の人格だけ。`waiting` が true なら答えを待つものだけ（コンソールの「通知」の画面）。
   * `questions_rev` は読む前の、返したリポジトリのリビジョン。
   */
  async listQuestions(
    repoName: unknown,
    waiting?: unknown,
  ): Promise<{ personas: Array<{ id: string; repo: string; questions: Array<Question & { profile?: string }> }>; questions_rev: Record<string, number> }> {
    if (repoName !== undefined && repoName !== null && typeof repoName !== "string") throw new DenError("invalid", "repo は文字列です");
    if (waiting !== undefined && waiting !== null && typeof waiting !== "boolean") throw new DenError("invalid", "waiting は真偽値です");
    const repos = await this.availableRepos();
    const shown =
      typeof repoName === "string" ? repos.filter((repo) => repo.name === repoName || repo.fullName.toLowerCase() === repoName.toLowerCase()) : repos;
    if (typeof repoName === "string" && shown.length === 0) throw new DenError("not_found", `リポジトリが見つかりません: ${repoName}`);
    const names = new Set(shown.map((repo) => repo.name));
    const questions_rev = Object.fromEntries(shown.map((repo) => [repo.name, this.questionsRevs.get(repo.fullName.toLowerCase()) ?? 0] as const));
    const entries = this.records(repos).filter(([record]) => names.has(record.repo));
    // アカウントの通知には、サインインし直すプロファイル（~/.claude-xxx）を添える（コンソールの「サインインの画面を開く」の行き先）
    const profiles = this.loginNotices.byQuestion();
    const rows = this.questions.list(entries.map(([record]) => record.id), waiting === true).map((row) => {
      const dir = row.kind === "account" ? profiles.get(parseQuestionRef(row.id)) : undefined;
      return dir === undefined ? row : { ...row, profile: tilde(dir, this.options.home) };
    });
    const byPersona = Map.groupBy(rows, (row) => row.persona);
    const personas = entries.flatMap(([record, repo]) => {
      const questions = byPersona.get(record.id);
      return questions ? [{ id: record.id, repo: repo.name, questions }] : [];
    });
    return { personas, questions_rev };
  }

  /**
   * コンソールから質問に答える（`answer_question`）。`choice` は選択肢の文か 1 始まりの番号で、要る。答え済みにして、連絡係で人格に届ける。
   * コンソールから自由な文は受け取らない（「公開の原則」）。選択肢のない質問は、チャットで答えてもらう。
   * 答え済み・取り下げは `conflict`、ない番号は `not_found`。オフラインの人格はオンにしに行く（オンにできなくても答えは残し、オンラインになったら届ける）。
   * 連絡係を持たない den（`DEN_LIAISON=false`）では届けられないので `unavailable`。
   */
  async answerQuestion(question: unknown, choice: unknown): Promise<QuestionResult> {
    const num = parseQuestionRef(question);
    const picked = answerChoice(choice);
    if (picked === null) throw new DenError("invalid", "choice（選択肢の文か 1 始まりの番号）が要ります");
    if (!this.options.liaison) throw new DenError("unavailable", "連絡係を起動しない設定（DEN_LIAISON=false）なので、答えを届けられません");
    const [record, repo] = await this.require(this.questions.personaOf(num));
    const row = this.questions.answer(num, null, picked, null, false, this.now());
    // 利用者がコンソールで承認した、コアルールの直しの案を項目に入れ替える（#1101）
    if (row.kind === "approval" && row.persona === SUPPORT_ID && this.shared) {
      try {
        await this.shared.applyProposal(num, this.now());
      } catch (error) {
        console.error(`memory: #q${num} のコアルールの直しの案を入れ替えられません:`, error);
      }
    }
    this.reviews.push(answerRequest(row));
    this.reviewRev++;
    const result = this.questionResult(repo, row);
    this.changes.notify();
    // オンにするのは待たない（オンにできなくても答えは取っておき、オンラインになったら届ける）
    this.switchOn(record.id, false).catch((error: unknown) => console.error(`questions: #q${num} の答えを届ける ${record.id} をオンにできません:`, error));
    return result;
  }

  /**
   * コンソールから、答えを待つ質問を利用者が取り下げる（`dismiss_question`）。理由は「利用者が取り下げた」。答えと同じく、連絡係で人格に知らせる。
   * 答え済み・取り下げは `conflict`、ない番号は `not_found`。答えと違い、オフラインの人格はオンにせず、お知らせは取っておいて次にオンラインになったら届ける。
   * 連絡係を持たない den（`DEN_LIAISON=false`）では `unavailable`。
   * 連絡（`kind` が `notice`）の取り下げは、利用者が片付けただけなので人格に知らせない（連絡係を持たない den でも取り下げられる）。
   */
  async dismissQuestion(question: unknown): Promise<QuestionResult> {
    const num = parseQuestionRef(question);
    const notice = isNoticeKind(this.questions.get(num).kind);
    if (!notice && !this.options.liaison) throw new DenError("unavailable", "連絡係を起動しない設定（DEN_LIAISON=false）なので、取り下げを知らせられません");
    const [, repo] = await this.require(this.questions.personaOf(num));
    const row = this.questions.withdrawByUser(num, this.now());
    if (row.persona === SUPPORT_ID) await this.dropCoreProposal(num);
    if (!notice) {
      this.reviews.push(answerRequest(row));
      this.reviewRev++;
    }
    const result = this.questionResult(repo, row);
    this.changes.notify();
    return result;
  }

  /**
   * コンソールの詳細の「解説」（`explain_command`）。人格 `persona`（id か `owner/repo`）が打った Bash の記録 `seq`（サブエージェントの記録も、ブロックされたものも）のコマンドの解説を、連絡係でサポートに頼む。
   * 届けるコマンドは、記録に残した伏せたもの。コンソールから自由な文は受け取らない（「公開の原則」）。
   * サポートがオフラインならオンにしに行き（待たない。オンにできなくても依頼は取っておく）、オンラインになったら届ける。まだ届けていない同じ記録の依頼は重ねない。
   * 届けている途中（`pendingNotices` が取り出した分）の同じ依頼にも重ねない。
   * サポートを持たない den と、連絡係を持たない den（`DEN_LIAISON=false`）では `unavailable`。`seq` が 1 以上の整数でないか、記録のコマンドが長すぎるか、サポート自身なら `invalid`、
   * 知らない人格と、記録がない・Bash のコマンドを持たない・その人格の記録でないなら `not_found`。
   */
  async explainCommand(persona: string, seq: unknown): Promise<{ persona: { id: string; name: string }; support: { id: string; name: string } }> {
    if (!Number.isSafeInteger(seq) || (seq as number) < 1) throw new DenError("invalid", "seq は記録の seq（1 以上の整数）です");
    if (!this.options.liaison) throw new DenError("unavailable", "連絡係を起動しない設定（DEN_LIAISON=false）なので、解説を頼めません");
    const support = this.supportRepo();
    if (!support) throw new DenError("unavailable", "サポートのいない den なので、解説を頼めません");
    const [record, repo] = await this.resolve(persona);
    if (isSupport(repo)) throw new DenError("invalid", "サポート自身のコマンドの解説は頼めません");
    const found = this.events.bashCommand(seq as number);
    if (!found || found.persona !== record.id) throw new DenError("not_found", `${record.id} の Bash の記録がありません: ${seq}`);
    const command = found.command;
    if (command.length > EXPLAIN_COMMAND_MAX) throw new DenError("invalid", `記録のコマンドが ${EXPLAIN_COMMAND_MAX} 文字を超えるので、解説を頼めません`);
    const name = sessionName(repo, record.role);
    const key = `${record.id}\n${seq}`;
    // 届けている途中（pendingNotices が取り出した分）の同じ依頼にも重ねない
    if (![...this.reviews, ...this.delivering].some((review) => review.kind === "explain" && review.key === key)) {
      this.reviews.push({ kind: "explain", persona: SUPPORT_ID, key, text: explainText(name, command) });
      this.reviewRev++;
    }
    this.changes.notify();
    // オンにするのは待たない（オンにできなくても依頼は取っておき、オンラインになったら届ける）
    this.switchOn(SUPPORT_ID, false).catch((error: unknown) => console.error("support: コマンドの解説を届けるサポートをオンにできません:", error));
    return { persona: { id: record.id, name }, support: { id: SUPPORT_ID, name: sessionName(support, null) } };
  }

  /** チャットで答えをもらった自分の質問を、答えの要約を付けて答え済みにする（`record_answer`）。答え済み・取り下げとほかの人格の質問は `conflict`。 */
  async recordAnswer(id: string, question: unknown, choice: unknown, text: unknown): Promise<QuestionResult> {
    const num = parseQuestionRef(question);
    const picked = answerChoice(choice);
    const body = questionText(text);
    const [record, repo] = await this.resolve(id, true);
    // コアルールの直しの案は、利用者がコンソールで承認したときだけ入れ替える（議長が自分で答え済みにして入れ替えさせない。#1101）
    if (record.id === SUPPORT_ID && this.shared && (await this.shared.proposalFor(num)) !== null) {
      throw new DenError("conflict", `#q${num} はコアルールの直しの案の承認なので、利用者にコンソールで承認してもらいます`);
    }
    return this.questionResult(repo, this.questions.answer(num, record.id, picked, body, true, this.now()));
  }

  /** 答えを待つ自分の質問を、理由を付けて取り下げる（`withdraw_question`）。答え済み・取り下げとほかの人格の質問は `conflict`。 */
  async withdrawQuestion(id: string, question: unknown, reason: unknown): Promise<QuestionResult> {
    const num = parseQuestionRef(question);
    const why = questionText(reason, "reason");
    const [record, repo] = await this.resolve(id, true);
    // アカウントの通知は、利用者が片付けるか、den がサインインし直したと見て取り下げる
    if (this.questions.get(num).kind === "account") throw new DenError("conflict", `#q${num} は den のアカウントの通知なので、利用者か den が片付けます`);
    const row = this.questions.withdraw(num, record.id, why, this.now());
    if (row.persona === SUPPORT_ID) await this.dropCoreProposal(num);
    return this.questionResult(repo, row);
  }

  /** 取り下げた承認 `num` のコアルールの直しの案を消す。消せなくてもログに残すだけ（案は承認を待つ質問がなければ入れ替わらない）。 */
  private async dropCoreProposal(num: number): Promise<void> {
    if (!this.shared) return;
    try {
      await this.shared.dropProposal(num);
    } catch (error) {
      console.error(`memory: #q${num} のコアルールの直しの案を消せません:`, error);
    }
  }

  /**
   * 人格が自分の失敗や頼まれていない操作を、短い文で自分の記録に残す（`record_slip`）。種類は `slip`。
   * 文は改行と空白の並びを 1 つの空白につぶして 1 行にしてから伏せる（`redact`）。`Authorization:` と値の間が改行でも伏せるため、つぶすのが先。
   * 空と長すぎる文（どちらもつぶした後で見る）は `invalid`。
   * 書けなければ（`addEvent` と違って）失敗を返す。人格が残せたと思い込まないように。
   */
  async recordSlip(id: string, text: unknown): Promise<{ id: string; seq: number; at: number; text: string }> {
    if (typeof text !== "string") throw new DenError("invalid", "text は文字列です");
    const collapsed = text.replace(/\s+/g, " ").trim();
    if (collapsed === "") throw new DenError("invalid", "text は空でない文字列です");
    if (collapsed.length > SLIP_TEXT_MAX) throw new DenError("invalid", `text は ${SLIP_TEXT_MAX} 文字までです`);
    const line = redact(collapsed);
    const [record] = await this.resolve(id, true);
    const event = this.events.add(record.id, { at: this.now(), kind: "slip", text: line, tags: SLIP_TAGS, url: null });
    this.changes.notify();
    return { id: record.id, seq: event.seq, at: event.at, text: event.text };
  }

  /** 質問を替えた結果。リポジトリの質問のリビジョンを上げ、コンソールに知らせる。 */
  private questionResult(repo: Repo, question: Question): QuestionResult {
    return { repo: repo.name, question, questions_rev: this.bumpQuestions(repo) };
  }

  /** リポジトリの質問のリビジョンを上げ、コンソールに知らせる。上げた後のリビジョンを返す。 */
  private bumpQuestions(repo: Repo): number {
    const key = repo.fullName.toLowerCase();
    const rev = (this.questionsRevs.get(key) ?? 0) + 1;
    this.questionsRevs.set(key, rev);
    this.bumpPersonas();
    return rev;
  }

  /** リポジトリの指摘のリビジョンを上げ、コンソールに知らせる（`daemon` を載せた人格の一覧を送り直す）。上げた後のリビジョンを返す。 */
  private bumpFindings(repo: Repo): number {
    const key = repo.fullName.toLowerCase();
    const rev = (this.findingsRevs.get(key) ?? 0) + 1;
    this.findingsRevs.set(key, rev);
    this.bumpPersonas();
    return rev;
  }

  /** `owner/repo` のリポジトリが `repos` にあれば、その指摘のリビジョンを上げる。 */
  private bumpFindingsOf(repoFull: string, repos: readonly Repo[]): void {
    const repo = repos.find((row) => row.fullName.toLowerCase() === repoFull.toLowerCase());
    if (repo) this.bumpFindings(repo);
  }

  /**
   * スキルの回の引数（`Findings.list` の `skillArgs`）。回を記録した人格（とそのサブエージェント）が、その PR を対象に、範囲の中で呼んだ一番新しいレビューのスキルの記録の引数。
   * 失敗した呼び出しは数えない。範囲に呼び出しがないか、引数を残す前の記録なら null。
   */
  private skillArgsOf(repoFull: string, window: SkillWindow): string | null {
    const url = `https://github.com/${repoFull}/pull/${window.pr}`.toLowerCase();
    let found: { at: number; args: string } | null = null;
    for (const event of this.events.withUrl(url, window.persona)) {
      if (event.kind !== "tool" || event.failed === 1 || event.at > window.until || (window.after !== null && event.at <= window.after)) continue;
      const args = reviewArgsOf(event.text);
      if (args !== null && (found === null || event.at >= found.at)) found = { at: event.at, args };
    }
    return found?.args || null;
  }

  /** `repos.json` の短縮名か `owner/repo`（大文字と小文字は区別しない）のリポジトリ。なければ `not_found`。 */
  private async repoNamed(repoName: string): Promise<Repo> {
    if (repoName === SUPPORT_ID) throw new DenError("invalid", SUPPORT_NO_ISSUES);
    const repos = await this.options.repos();
    const repo = repos.find((row) => row.name === repoName) ?? repos.find((row) => row.fullName.toLowerCase() === repoName.toLowerCase());
    if (!repo) throw new DenError("not_found", `リポジトリが見つかりません: ${repoName}`);
    return repo;
  }

  /** `all` のマージ権を `none` に戻して記録に残す。`all` でなければ何もしない。戻したら true。 */
  private resetAllMerge(record: PersonaRecord, why: string): boolean {
    if (this.mergeOf(record.id).mode !== "all") return false;
    this.putMerge(record.id, { mode: "none", issues: [] });
    this.addEvent(record, "merge", `マージ権を OFF（${why}）`, IMPORTANT);
    // オフラインになったりひと眠りしたりして外れた分は、次にオンラインになった（新しい）セッションには関わらないので、連絡係で知らせない
    const newest = this.events.newest(record.id);
    if (newest !== null) this.noticed.set(record.id, newest);
    return true;
  }

  private mergeOf(id: string): MergeRight {
    const right = this.merges.get(id);
    return right ? { ...right, issues: [...right.issues] } : { mode: "none", issues: [], rev: this.mergeBase };
  }

  /** マージ権を変え、新しいリビジョンを付ける。リビジョンは前のリビジョンより大きく、変えた時刻（ミリ秒）より小さくしない。 */
  private putMerge(id: string, setting: MergeSetting, moved: ReadonlyMap<number, number> = new Map()): void {
    const now = this.now();
    this.mergeRev = Math.max(this.mergeRev + 1, now);
    this.merges.set(id, { mode: setting.mode, issues: [...setting.issues], rev: this.mergeRev });
    // 付けた時刻。前からある分は前の時刻のまま、足した分は今。`moved` は、ほかの人格から移した番号の、前の人格に付けた時刻
    const held = this.granted.get(id);
    const numbers = setting.mode === "issues" ? setting.issues : [];
    this.granted.set(id, {
      all: setting.mode === "all" ? (held?.all ?? now) : null,
      issues: new Map(numbers.map((number) => [number, moved.get(number) ?? held?.issues.get(number) ?? now])),
    });
    this.saveGrants();
  }

  /** メモリの「イシュー」のマージ権の全体で、`den.db` の表をまるごと書き直す。 */
  private saveGrants(): void {
    const grants = new Map<string, Map<number, number>>();
    for (const [id, right] of this.merges) {
      if (right.mode !== "issues" || right.issues.length === 0) continue;
      const times = this.granted.get(id)?.issues;
      grants.set(id, new Map(right.issues.map((number) => [number, times?.get(number) ?? 0])));
    }
    this.grants.write(grants);
  }

  /**
   * den の起動時に一度だけ呼ぶ。`den.db` に控えた「イシュー」のマージ権を戻す。
   * 人格がいて、そのリポジトリに展開先があるときだけ戻し、ほかの行は消す。リビジョンは起動の時刻のまま。記録は残さない。
   * 失敗したらログに残し、全部 `none` のまま続ける。
   */
  async restoreMerges(): Promise<void> {
    try {
      const saved = this.grants.load();
      if (saved.size === 0) return;
      const ids = new Set(this.records(await this.availableRepos()).map(([record]) => record.id));
      for (const [id, issues] of saved) {
        if (!ids.has(id)) continue;
        this.merges.set(id, { mode: "issues", issues: [...issues.keys()], rev: this.mergeBase });
        this.granted.set(id, { all: null, issues: new Map(issues) });
      }
      this.saveGrants();
    } catch (error) {
      this.merges.clear();
      this.granted.clear();
      console.error("merge grants: 「イシュー」のマージ権を戻せません:", error);
    }
  }

  /**
   * マージ権を付け外しし、変更後のマージ権を返す。コンソールから HTTP サーバーの `/api/` だけで呼ぶ。Unix ソケットとコマンドには出さない（人格が自分で付けられないように）。
   * `issues` は `mode` が `issues` のときだけ使い、正の整数の並び（空でもよい。空のあいだは何もマージさせない）。オフラインの人格には `all` を付けない（オフラインになったら戻るため）。
   * 記録は、マージできる範囲が変わったときだけ残す。
   * `change` の `add`・`remove` は、`mode` と `issues` の代わりに、今の値に対して issue を 1 件ずつ足す・外す（`mergeStep`）。
   * `add` は、渡した人格によらず、その issue の受け持ちの人格に付ける。受け持ちがなければ、渡した人格の並びの末尾に入れて受け持ちにする。
   * 返すのは、渡した人格の変更後のマージ権（受け持ちがほかの人格なら、渡した人格のマージ権は変わらない）。
   */
  async setMerge(id: string, mode: unknown, issues: unknown, change: { add?: unknown; remove?: unknown } = {}): Promise<MergeRight> {
    const adding = change.add !== undefined && change.remove === undefined && mode === undefined && issues === undefined && Number.isSafeInteger(change.add) && (change.add as number) > 0;
    // 並びに入れられる（「イシュー」の）issue かは、ロックの外で確かめる。入れられなければ並びには入れず、マージ権だけを今までどおり付ける
    let queueable = false;
    // 人格は 1 回だけ引く。ロックを待つ間においとましていたら not_found
    const [asked, repo] = await this.resolve(id);
    // サポートは PR を持たないので、マージ権も持たない
    if (isSupport(repo)) throw new DenError("invalid", SUPPORT_NO_ISSUES);
    // 古い「閉じた」の結果が残っていると、付けたマージ権を次の問い合わせの後に外してしまう（`resetClosedMerges`）
    if (change.add !== undefined || mode === "issues") await this.refreshStale(repo);
    if (adding) {
      queueable = await this.requireNow(repo, change.add as number).then(
        () => true,
        () => false,
      );
    }
    return this.locked(async () => {
      if (this.store.get(asked.id) !== asked) throw new DenError("not_found", `人格が見つかりません: ${id}`);
      let record = asked;
      if (adding) {
        const number = change.add as number;
        const owner = this.liveOwner(repo, number);
        if (owner && owner.persona !== asked.id) record = this.store.get(owner.persona)!;
        else if (!owner && queueable) this.enqueue(asked, repo, number, null);
      }
      const before = this.mergeOf(record.id);
      const next = change.add !== undefined || change.remove !== undefined ? mergeStep(before, mode, issues, change) : parseMerge(mode, issues);
      // 番号で付けられる PR は、信頼するアカウントが立てたものだけ（#720）。持っている結果にない番号と、
      // den を動かしているアカウントが分からない間（そのアカウントの PR と見分けられない）は付けて、マージの判定で確かめる
      if (next.mode === "issues" && this.workState.viewer() !== null) {
        const pulls = this.workState.get(repo.fullName)?.pulls ?? [];
        const was = before.mode === "issues" ? before.issues : [];
        const untrusted = next.issues.filter((n) => !was.includes(n)).find((n) => pulls.some((pull) => pull.number === n && !this.trustedAuthor(repo.fullName, pull)));
        if (untrusted !== undefined) throw new DenError("invalid", `#${untrusted} は信頼するアカウントが作成した PR ではないので、番号でマージ権を付けられません。マージさせるなら「すべて」を付けてください`);
      }
      if (next.mode === "all" && this.processOf(record, await this.agentsOf([record])) === null) {
        throw new DenError("conflict", "オフラインの人格には「すべて」を付けられません。先にオンにしてください");
      }
      if (!sameMerge(before, next)) {
        this.putMerge(record.id, next);
        // マージ権（「イシュー」）と記録は、変えたときに den.db に書く。personas.json は書かない
        for (const text of mergeChanges(before, next)) this.addEvent(record, "merge", text, IMPORTANT);
      }
      return this.mergeOf(asked.id);
    });
  }

  /**
   * 自分に許されているマージを返す（`list_merge_rights`）。`mode` は `none`・`issues`・`all`（指定が空の `issues` は `none`）。
   * `issues` のときだけ `items` に 1 件ずつ、許可リストの番号と、それを閉じる open な PR の番号を den が持つ結果から並べる。
   * 番号が PR そのものなら `pr` が true で、`pulls` はその PR だけ（open で、信頼するアカウントが作成したとき。フックの判定と同じ）。
   * `issues` のときは、出したばかりの PR も並ぶように、返す前にそのリポジトリを問い合わせ直す（見回りと同じ `pollRepo`）。
   * 問い合わせられないか、`MERGE_RIGHTS_TIMEOUT` を過ぎたら、持っている結果で返す（問い合わせは走らせたまま）。
   * `text` は「#1107 → PR #1108」のような 1 行。`pulls_at` は den がそのリポジトリの PR を最後に問い合わせた時刻で、
   * 問い合わせ直せなかったときのために「なし」の文にも添える。まだ問い合わせていなければ null で、PR か issue かを決めない（`pr` も null）。
   * レビューと指摘は見ない。マージを止めるかはフックの判定（`mergeCheck`）が決める。
   */
  async listMergeRights(id: string): Promise<{ id: string; mode: MergeRight["mode"]; pulls_at: number | null; items: MergeRightItem[] }> {
    const [record, repo] = await this.resolve(id, true);
    if (hasIssueRight(this.mergeOf(record.id))) {
      const poll = this.pollRepo(repo).then(
        () => true,
        (error) => {
          console.error("work:", error);
          return null;
        },
      );
      await withTimeout(MERGE_RIGHTS_TIMEOUT, () => poll);
    }
    // 問い合わせで閉じた issue を許可リストから外すことがあるので、問い合わせの後に読む
    const right = this.mergeOf(record.id);
    const mode = hasMergeRight(right) ? right.mode : "none";
    const held = this.workState.get(repo.fullName);
    const pullsAt = held?.pulls_at ?? null;
    if (mode !== "issues") return { id: record.id, mode, pulls_at: pullsAt, items: [] };
    if (pullsAt === null) {
      const items = right.issues.map((number): MergeRightItem => ({ number, pr: null, pulls: [], text: `#${number}（den が PR をまだ問い合わせていないので、PR か issue かと、閉じる PR が分からない）` }));
      return { id: record.id, mode, pulls_at: null, items };
    }
    const pulls = held?.pulls ?? [];
    const full = repo.fullName.toLowerCase();
    const asOf = `${new Date(pullsAt).toISOString()} の問い合わせの時点`;
    const items = right.issues.map((number): MergeRightItem => {
      const self = pulls.find((pull) => pull.number === number);
      if (self) {
        if (self.state !== "open") return { number, pr: true, pulls: [], text: `PR #${number}（open でない）` };
        if (!this.trustedAuthor(repo.fullName, self)) return { number, pr: true, pulls: [], text: `PR #${number}（信頼するアカウントの PR でない）` };
        return { number, pr: true, pulls: [number], text: `PR #${number}` };
      }
      const open = pulls
        .filter((pull) => pull.state === "open" && pull.closes.some((issue) => issue.repo.toLowerCase() === full && issue.number === number))
        .map((pull) => pull.number)
        .sort((a, b) => a - b);
      return { number, pr: false, pulls: open, text: `#${number} → ${open.length > 0 ? open.map((n) => `PR #${n}`).join("、") : `閉じる open な PR なし（${asOf}）`}` };
    });
    return { id: record.id, mode, pulls_at: pullsAt, items };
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
    const [record, own] = await this.resolve(id, true);
    const repo = repoName === undefined ? own : await this.repoNamed(repoName);
    if (isSupport(repo)) throw new DenError("invalid", SUPPORT_NO_ISSUES);
    const held = this.workState.get(repo.fullName);
    // owner は owner/repo（そのメイン）でも渡せるので、人格の id に直してから比べる
    const ownerId = filter.owner === undefined ? undefined : (await this.resolve(filter.owner, true))[0].id;
    const open = (held?.issues ?? []).filter((issue) => issue.state === "open");
    let status = this.states.of(repo.fullName, this.statusContext(repo.fullName));
    // 受け入れていない issue があれば、立てたばかりの自分の issue かもしれないので、呼んだ人格のトランスクリプトの読みかけの分を読み、
    // 番号の分からない作成と結び付けてから決め直す（`requireIssue` と同じ。なければ読まない）
    if (open.some((issue) => status(issue).accepted_at === null)) {
      await this.catchUpTranscripts(record);
      this.linkCreations(repo.fullName);
      status = this.states.of(repo.fullName, this.statusContext(repo.fullName));
    }
    // den を動かしているアカウントが分からない間は、受け入れた後にそのアカウント以外が書き換えたかもしれない issue も「外から」として扱う（`heldBack` と同じ）
    const strict = this.workState.viewer() === null ? this.states.of(repo.fullName, this.statusContext(repo.fullName, true)) : null;
    const { owners } = this.queuesOf(repo, this.personaNames(await this.options.repos()));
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
      const right = owner ? this.mergeOf(owner.id) : null;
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

  /** トランスクリプトの解析（Worker）が動いているか。`GET /health` で返し、`den doctor` が見る。 */
  parserHealth(): ParserHealth {
    return this.analyzer.health();
  }

  /** 見回りでトランスクリプトを読めていない人格と、その理由と、失敗が続いている最初の時刻。`GET /health` で返し、`den doctor` が見る。いなくなった人格は除く。 */
  transcriptFailures(): TranscriptFailure[] {
    const ids = new Set(this.store.all().map((record) => record.id));
    return [...this.readFailures].filter(([id]) => ids.has(id)).map(([persona, { text, since }]) => ({ persona, error: text, since }));
  }

  /** セッションの id から、そのセッションで動く人格の id を引く（ロックの外）。ロックの中では、`diary`・`oyasumi` に渡した `session` で確かめ直す。なければ `not_found`（「den の人格ではありません」）。 */
  personaOfSession(sessionId: string): string {
    const record = this.store.all().find((row) => row.sessionId !== null && row.sessionId === sessionId);
    if (!record) throw new DenError("not_found", "den の人格ではありません");
    return record.id;
  }

  /**
   * フックからの問い合わせ。Bash のコマンドの `gh pr merge` を、人格のマージ権で判定する。
   * ロックは持たない。人格の起動を待つ間も、フックの時間切れ（5 秒）より早く返すため。止めた記録はその場で den.db に書く。
   */
  async mergeCheck(sessionId: string, command: string, cwd: string | null): Promise<MergeDecision> {
    const record = this.store.all().find((row) => row.sessionId !== null && row.sessionId === sessionId);
    if (!record) return { decision: "none" };
    const scan = scanMerges(command);
    if (!scan.unclear && scan.merges.length === 0) return { decision: "none" };
    const repos = await this.options.repos();
    const denied = await this.judgeMerges(record, scan, repos, cwd);
    // 単独の `gh pr merge` なら allow。ほかの操作とつないだものは、同じ行のほかの操作まで素通りさせないため、何も返さず権限の判断（分類器など）に任せる
    if (denied === null) return { decision: singleMerge(command) ? "allow" : "none" };
    this.addEvent(record, "merge", denied.text, ["den", "alert"], this.now(), denied.url);
    return { decision: "deny", reason: denied.reason };
  }

  /** コマンドの `gh pr merge` を判定する。すべて通すなら null、止めるなら理由と記録。迷ったら止める。 */
  private async judgeMerges(
    record: PersonaRecord,
    scan: ReturnType<typeof scanMerges>,
    repos: Repo[],
    cwd: string | null,
  ): Promise<{ reason: string; text: string; url: string | null } | null> {
    const repo = repos.find((row) => row.name === record.repo);
    const right = this.mergeOf(record.id);
    const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
    const stop = (reason: string, pull: { repo: string | null; number: number | null } | null = null, head = "マージ権がないので停止") => {
      if (!pull || pull.number === null || (!pull.repo && !repo)) return { reason, text: head, url: null };
      const full = pull.repo ?? repo!.fullName;
      const label = repo && same(full, repo.fullName) ? "" : (repos.find((row) => same(row.fullName, full))?.name ?? full);
      return { reason, text: `${head}（PR ${label}#${pull.number}）`, url: `https://github.com/${full}/pull/${pull.number}` };
    };
    const first = scan.merges[0] ?? null;
    // 問い合わせ直しは、1 回の判定で合計 MERGE_REVIEW_BUDGET まで（実時間で数える）
    const reviewUntil = Date.now() + MERGE_REVIEW_BUDGET;
    // PR を引く git と gh は、1 回の判定で合計 MERGE_LOOKUP_BUDGET まで
    const lookupUntil = Date.now() + MERGE_LOOKUP_BUDGET;
    // 閉じる issue を引き直し、読みかけのトランスクリプトを読むのは、1 回の判定で最初に見たときから合計 MERGE_ISSUE_BUDGET まで
    let heldUntil: number | null = null;
    // レビューの直後のマージのためにトランスクリプトを読むのは、1 回の判定で最初に見たときから合計 MERGE_READ_BUDGET まで
    let readUntil: number | null = null;
    const started = Date.now();
    if (!hasMergeRight(right) || !repo) return stop(NO_MERGE_RIGHT, first);
    if (scan.unclear) return stop(scan.variable ? VARIABLE_MERGE : UNCLEAR_MERGE, null, "コマンドを読み切れないので停止");
    for (const call of scan.merges) {
      // リポジトリを指定していなければ、gh はコマンドを走らせる場所のリポジトリを使う
      if (!call.explicit && (scan.moved || !within(cwd, repo.path))) return stop(MOVED_MERGE, call);
      // 番号もブランチもなければ、gh はコマンドを走らせる場所の今のブランチを使う
      if (call.number === null && call.branch === null && (scan.moved || !within(cwd, repo.path))) return stop(MOVED_MERGE);
      const full = call.repo ?? repo.fullName;
      if (!same(full, repo.fullName)) return stop(`マージ権は ${repo.fullName} の PR だけです。${full} の PR はマージできません`, call, "ほかのリポジトリなので停止");
      const found = await this.findPull(full, call, cwd, lookupUntil);
      if (!found) return stop("マージする PR を決められないのでブロックしました。PR の番号を指定してください", call);
      let { pull } = found;
      const target = { repo: full, number: pull.number };
      // 閉じる issue のリポジトリが分からないものは、同じリポジトリの issue とみなさない
      const closesRight = (row: WorkPull) => right.mode === "issues" && row.closes.some((issue) => issue.repo !== "" && same(issue.repo, full) && right.issues.includes(issue.number));
      // 「イシュー」の指定に PR の番号があれば、その PR も通す。信頼するアカウントが立てた PR だけ（#720）
      const named = (row: WorkPull) => right.mode === "issues" && right.issues.includes(row.number);
      const pullRight = (row: WorkPull) => closesRight(row) || (named(row) && this.trustedAuthor(full, row));
      // 持っている結果は古いことがある（本文に Closes #n を足した後、閉じた後など）。問い合わせ直して、取れなければ持っている結果で判定する
      // 「すべて」と番号で通る PR でも、閉じる issue の状態を見るので問い合わせ直す（後から本文に足した Closes の「外から」「要検討」を見落とさない）
      // マージを許すブランチがあれば、向き先が替わっていることがあるので問い合わせ直す
      const branches = repo.mergeBranches ?? [];
      const left = reviewUntil - Date.now();
      if ((right.mode === "all" || !closesRight(pull) || pull.state !== "open" || branches.length > 0) && found.held && left > 0) pull = (await this.workState.view(full, pull.number, left)) ?? pull;
      // マージを許すブランチに向いていない PR は、マージ権によらず止める。向き先が分からなければ止める
      if (branches.length > 0 && (pull.base === undefined || !mergeBranchAllowed(branches, pull.base))) {
        const where = pull.base === undefined ? "の向き先のブランチが分からない" : `の向き先 ${pull.base} は、マージを許すブランチ（${branches.join("、")}）にない`;
        return stop(`PR #${pull.number} ${where}のでブロックしました。マージを許すブランチはコンソールの「リポジトリ」で設定します`, target, "マージを許さないブランチなので停止");
      }
      if (right.mode === "issues") {
        // gh がマージするのは open な PR だけ（ブランチから引いた PR は、引いたときに open でそのブランチから出たものを選んでいる）
        if (pull.state !== "open") return stop(`PR #${pull.number} は open ではないのでブロックしました`, target);
        if (!pullRight(pull)) {
          if (named(pull)) return stop(`PR #${pull.number} は信頼するアカウントが作成した PR ではないので、番号のマージ権では通しません`, target);
          return stop(`マージ権は issue ${right.issues.map((n) => `#${n}`).join("、")} を閉じる PR だけです。PR #${pull.number} はどれも閉じません`, target);
        }
      }
      // 「外から」か「要検討」の issue を閉じる PR は、マージ権によらず止める。閉じる issue を引き直す時間は、PR を決める時間と別に持つ
      heldUntil ??= Date.now() + MERGE_ISSUE_BUDGET;
      const held = await this.heldBack(record, repo, pull, heldUntil);
      if (held) return stop(held.reason, target, held.head);
      // レビューのない PR は、マージ権によらず止める。読みかけのトランスクリプトを読む時間は、閉じる issue を引き直す時間と別に持つ
      readUntil ??= Math.min(Date.now() + MERGE_READ_BUDGET, started + MERGE_TOTAL_BUDGET);
      const reviewed = await this.reviewedPull(record, full, pull.number, pull.author ?? null, readUntil);
      // 読めなかったときは、待っても直らないことがあるので、理由を添えて持ち主に知らせるように返す（#1059）
      if (typeof reviewed === "object" && reviewed.error !== null) {
        return stop(
          `PR #${pull.number} のレビューを確かめきれなかったのでブロックしました。トランスクリプトを読めません（${reviewed.error}）。レビュー済みなら、レビューし直さずに、コンソールの持ち主にこの理由を知らせてください`,
          target,
          "トランスクリプトを読めないので停止",
        );
      }
      // 読み切れなかったときは、レビュー済みの人格がレビューし直さないよう、待ってからマージし直すように返す
      if (typeof reviewed === "object") {
        return stop(
          `PR #${pull.number} のレビューを確かめきれなかったのでブロックしました。レビュー済みなら、レビューし直さずに、少し待ってからマージし直してください`,
          target,
          "レビューを確かめきれないので停止",
        );
      }
      if (reviewed === "no") {
        return stop(
          `PR #${pull.number} のレビューがないのでブロックしました。${REVIEW_SKILL} スキルを PR の番号を付けて呼ぶか（/${REVIEW_SKILL} ${pull.number}）、PR を作成していないほかの人格にレビューを頼み、record_findings で pr を付けて記録してもらってください。PR の作成者でないアカウントが GitHub でレビューしていれば、import_github_reviews で取り込んでもかまいません`,
          target,
          "レビューがないので停止",
        );
      }
      // 未定の指摘が残る PR は、マージ権を付けた時刻によらず止める。マージ権は外さない（決めれば通る）
      const states = this.findings.pullStates(full, pull.number);
      const undecided = states.filter((row) => row.state === "open").map((row) => row.ref);
      if (undecided.length > 0) {
        return stop(
          `PR #${pull.number} のレビューに未定の指摘（${undecided.join("、")}）が残っているのでブロックしました。set_finding で採用か見送りなどに決めてから、マージし直してください`,
          target,
          "未定の指摘が残るので停止",
        );
      }
      // PR が作成される前に付けたマージ権は、利用者が PR を見ずに付けている。レビューで何も採用していなければ止め、その PR を通すマージ権を外す
      const times = this.granted.get(record.id);
      const passing = right.mode === "issues" ? right.issues.filter((n) => (n === pull.number ? this.trustedAuthor(full, pull) : pull.closes.some((issue) => same(issue.repo, full) && issue.number === n))) : [];
      const grantedAt = right.mode === "all" ? [times?.all ?? 0] : passing.map((n) => times?.issues.get(n) ?? 0);
      // PR の作成時刻が読めなければ（0）、PR が作成される前に付けたマージ権として扱う
      if (!(pull.created_at > 0 && grantedAt.some((at) => at > pull.created_at))) {
        // 前からある不具合の指摘は、その PR の変更の指摘ではないので、採用（split など）にしても数えない
        const lack = states.length === 0 ? "指摘が 1 件もない" : states.some((row) => ADOPTED.has(row.state) && !row.pre_existing) ? null : "採用した指摘が 1 件もない";
        if (lack !== null) {
          const why = `PR #${pull.number} のレビューに${lack}`;
          this.dropPassing(record, passing, why);
          return stop(
            `${why}のでブロックし、PR #${pull.number} を通すマージ権を外しました。数えるのは、record_findings に pr を付けて記録した回の指摘だけで、前からある不具合の指摘（pre_existing）は採用に数えません。コンソールの持ち主に PR を見てもらい、マージ権を付け直してもらってください`,
            target,
            states.length === 0 ? "レビューに指摘がないので停止" : "採用した指摘がないので停止",
          );
        }
      }
    }
    return null;
  }

  /**
   * PR にレビューが 1 回以上あるか。なければ、マージする人格（とそのサブエージェント）のトランスクリプトの読みかけの分を `until`（`Date.now()` の時刻）まで読んでから見直す
   * （レビューの直後のマージのため）。ほかの人格の `record_findings` は、見回りで読んだ記録で見る。
   * 読んでもなければ `no`。時間が足りずに読み切れなかったか、読めなかったときは、ないとは言えないので `{ error }`。
   * `error` は、マージする人格のトランスクリプトを読めなかった理由（見回りか、ここでの読み込みで読めなかった失敗）。ほかの理由で読み切れなかったなら null。
   */
  private async reviewedPull(merger: PersonaRecord, repo: string, number: number, author: string | null, until: number): Promise<"yes" | "no" | { error: string | null }> {
    if (this.hasReview(merger, repo, number, author)) return "yes";
    const unsure = () => ({ error: this.readFailures.get(merger.id)?.text ?? null });
    const rest = until - Date.now();
    if (rest <= 0) return unsure();
    // ロックを待ちすぎない。間に合わなければ読み終えるのを待たずに決める
    const read = this.catchUpTranscripts(merger).then(
      () => true,
      (error) => {
        console.error("talk:", error);
        return false;
      },
    );
    const done = await Promise.race([read, new Promise<boolean>((resolve) => setTimeout(() => resolve(false), rest))]);
    if (this.hasReview(merger, repo, number, author)) return "yes";
    return done && !this.readFailures.has(merger.id) ? "no" : unsure();
  }

  /**
   * PR のレビューがあるか。次のどれか。
   * - 人格かそのサブエージェントが、その PR を対象にレビューのスキルを呼んだ（トランスクリプトから検出したもの。失敗した呼び出しは数えない。どの人格でも。マージする人格と PR を作成した人格も。利用者がセッションで打ったスラッシュコマンドも）。
   * - PR を作成した人格でもマージする人格でもない人格が、その PR の回を `record_findings` で記録した（同上）。利用者とほかのエージェントの指摘しかない記録は数えない（指摘のない回は数える）。
   * - その PR の回に、PR の作成者 `author`（GitHub のアカウント）でないアカウントの GitHub のレビューを取り込んだ（どの人格が取り込んでも）。
   * サブエージェントの記録は呼んだ人格の記録なので、サブエージェントが作成した PR は呼んだ人格の PR、サブエージェントの `record_findings` は呼んだ人格のものとして見る。
   */
  private hasReview(merger: PersonaRecord, repo: string, number: number, author: string | null): boolean {
    if (this.findings.githubReviewed(repo, number, author)) return true;
    const url = `https://github.com/${repo}/pull/${number}`.toLowerCase();
    const done = (event: PersonaEvent) => event.kind === "tool" && event.failed !== 1;
    if (this.events.withUrl(url).some((event) => done(event) && reviewArgsOf(event.text) !== null)) return true;
    const byReviewer = (event: PersonaEvent) => !event.findings?.length || this.findings.hasReviewerSource(repo, event.findings.map((finding) => finding.ref));
    const recorded = (event: PersonaEvent) => done(event) && event.tool !== undefined && mcpToolOf(event.tool)?.tool === "record_findings" && byReviewer(event);
    return this.store.all().some((row) => row.id !== merger.id && !this.createdPull(row, url) && this.events.withUrl(url, row.id).some(recorded));
  }

  /** PR を通すマージ権を外し、記録に残す。「すべて」は `none` に戻し、「イシュー」は許可リストから `passing`（その PR を通す番号）を外す。止めた理由はフックが人格に返すので、連絡係では知らせない。 */
  private dropPassing(record: PersonaRecord, passing: number[], why: string): void {
    const tags = [...IMPORTANT, QUIET];
    if (this.mergeOf(record.id).mode === "all") {
      this.putMerge(record.id, { mode: "none", issues: [] });
      this.addEvent(record, "merge", `マージ権を OFF（${why}）`, tags);
    } else if (!this.dropMerges(record, passing, why, tags)) return;
    this.bumpPersonas();
  }

  /**
   * PR が閉じる、人格のリポジトリの open な issue のどれかが「外から」か「要検討」なら、止める理由と記録の頭。どれもそうでなければ null。
   * 持っている結果は古いことがある（直前の外からの書き換え）ので、どの issue も `until`（`Date.now()` の時刻）までに GitHub で引き直す（並べて引く）。
   * 引けなければ持っている結果で決め、持っている結果にもなければ止める。閉じた issue と issue でない番号は見ない。
   * den を動かしているアカウントが分からない間は、受け入れた後に `trustedAccounts` 以外がタイトルか本文を変えた issue を「確かめられない」として止める。
   * 受け入れていない issue で止めるときは、マージする人格のトランスクリプトの読みかけの分を `until` まで読んでから決め直す（立てたばかりの issue のため）。
   */
  private async heldBack(record: PersonaRecord, repo: Repo, pull: WorkPull, until: number): Promise<{ reason: string; head: string } | null> {
    const numbers = [...new Set(pull.closes.filter((issue) => issue.repo.toLowerCase() === repo.fullName.toLowerCase()).map((issue) => issue.number))];
    if (numbers.length === 0) return null;
    const issues = this.workState.get(repo.fullName)?.issues ?? [];
    const left = until - Date.now();
    const fresh = await Promise.all(numbers.map((number) => (left > 0 ? this.workState.issueState(repo.fullName, number, left) : Promise.resolve(null))));
    const found = numbers.map((number, index) => fresh[index] ?? issues.find((row) => row.number === number) ?? null);
    const judge = (): { reason: string; head: string; unaccepted: boolean } | null => {
      const status = this.states.of(repo.fullName, this.statusContext(repo.fullName));
      const strict = this.workState.viewer() === null ? this.states.of(repo.fullName, this.statusContext(repo.fullName, true)) : null;
      for (const [index, number] of numbers.entries()) {
        const row = found[index]!;
        const unknown = { reason: `PR #${pull.number} が閉じる #${number} の状態を確認できないのでブロックしました`, head: "issue を確かめられないので停止", unaccepted: false };
        if (row === null) return unknown;
        if (row.state !== "open") continue;
        const issue = { ...row, number };
        if (strict?.(issue).rewritten) return unknown;
        const { external, later, accepted_at, overflowed } = status(issue);
        if (overflowed) return { reason: `PR #${pull.number} が閉じる #${number} は 10 回を超えて編集された issue なのでブロックしました。コンソールで受け入れ直してもらってください`, head: "10 回を超えて編集された issue を閉じるので停止", unaccepted: false };
        if (external) return { reason: `PR #${pull.number} が閉じる #${number} は「外から」の issue なのでブロックしました。コンソールで受け入れてもらってください`, head: "「外から」の issue を閉じるので停止", unaccepted: accepted_at === null };
        if (later) return { reason: `PR #${pull.number} が閉じる #${number} は「要検討」の issue なのでブロックしました。利用者と決めて Ready になるまで待ってください`, head: "「要検討」の issue を閉じるので停止", unaccepted: false };
      }
      return null;
    };
    let held = judge();
    const rest = until - Date.now();
    if (held?.unaccepted && rest > 0) {
      // ロックを待ちすぎない。間に合わなければ読み終えるのを待たずに決める
      const read = this.catchUpTranscripts(record).catch((error) => console.error("talk:", error));
      await Promise.race([read, new Promise((resolve) => setTimeout(resolve, rest))]);
      this.linkCreations(repo.fullName, numbers.flatMap((number, index) => (found[index] ? [{ ...found[index]!, number }] : [])));
      held = judge();
    }
    return held && { reason: held.reason, head: held.head };
  }

  /**
   * `gh pr merge` がマージする PR。番号があればその PR、ブランチの名前があればそのブランチの open な PR、
   * どちらもなければ `cwd` の git の設定から gh と同じく決めた PR（`resolvePullHead`）。
   * 番号は持っている結果から引き、なければ `Work.view` で 1 回引く。ブランチは、持っている一覧の後に新しい PR ができていることがあるので、毎回 `Work.view` で 1 回引く（`pickBranchPull`）。
   * git と `Work.view` は `until`（`Date.now()` の時刻）までに打ち切る。`held` は持っている結果から引いたか。決められない、引けない、時間切れなら null。
   */
  private async findPull(repo: string, call: MergeCall, cwd: string | null, until: number): Promise<{ pull: WorkPull; held: boolean } | null> {
    let target: number | string | null = call.number ?? call.branch;
    if (target === null) {
      const head = cwd ? await this.pullHead(cwd, until).catch(() => null) : null;
      if (!head) return null;
      // head が別のリポジトリ（fork）なら、gh は `owner:branch` で fork の PR を引く。ここでは決めない
      if (head.kind === "branch" && head.repo !== null && head.repo.toLowerCase() !== repo.toLowerCase()) return null;
      target = head.kind === "number" ? head.number : head.branch;
    }
    if (typeof target === "number") {
      const number = target;
      const pull = this.workState.get(repo)?.pulls.find((row) => row.number === number);
      if (pull) return { pull, held: true };
    }
    const left = until - Date.now();
    if (left <= 0) return null;
    const pull = await this.workState.view(repo, target, left);
    return pull ? { pull, held: false } : null;
  }

  /**
   * PR を信頼するアカウント（den を動かしているアカウントと `trustedAccounts`）が立てたか。
   * den を動かしているアカウントが分からない間は `trustedAccounts` だけを信頼する。立てた人が分からなければ信頼しない。
   */
  private trustedAuthor(repoFull: string, pull: Pick<WorkPull, "author">): boolean {
    return this.statusContext(repoFull, true).trusted?.(pull.author ?? null) ?? false;
  }

  /** 人格（かそのサブエージェント）が作成した PR（「PR #n を作成」の記録）か。`url` は PR の URL。 */
  private createdPull(record: PersonaRecord, url: string): boolean {
    return this.events.withUrl(url, record.id).some((event) => event.tags.includes("github") && event.text.startsWith("PR ") && event.text.endsWith("を作成"));
  }

  /** 人格 `persona` の記録に、その PR を自分でマージした記録（「PR … をマージ」）があるか。 */
  private mergedBy(persona: string, url: string): boolean {
    return this.events.withUrl(url, persona).some((event) => event.tags.includes("github") && event.text.endsWith("をマージ"));
  }

  /**
   * PR のお知らせ（`merged`・`opened`・`pushed`）の PR を、人格 `persona` が自分でマージした・作成した・push したか。
   * マージと作成は PR の URL の記録（「PR … をマージ」「PR #n を作成」）で見る。push は、head が変わったと見た回（`rounds`）のすべてに、
   * その回の前の問い合わせ（`since`）の `REFRESH_MARGIN` 前から、変わったと見た時刻（`at`）までの、PR のブランチの URL の push の記録（「… に push」）があるときだけ、自分で push したとみなす
   * （問い合わせの最中に push すると、その問い合わせに間に合わないことがある。ブランチの分からない push の記録は数えない。外からの push を落とさないため）。
   */
  private pullDoneBy(persona: string, request: Pick<Request, "kind" | "key" | "rounds" | "branch">): boolean {
    if (request.key === null) return false;
    if (request.kind === "merged") return this.mergedBy(persona, request.key);
    if (request.kind === "opened") {
      const record = this.store.get(persona);
      return record ? this.createdPull(record, request.key) : false;
    }
    if (request.kind !== "pushed" || !request.branch || !request.rounds?.length) return false;
    const pushes = this.events.withUrl(request.branch, persona).filter((event) => event.tags.includes("github") && event.text.endsWith(" push"));
    return request.rounds.every(({ since, at }) => pushes.some((event) => event.at >= since - REFRESH_MARGIN && event.at <= at));
  }

  /** どれかの人格の記録に、その PR を自分でマージした記録（「PR … をマージ」）があるか。 */
  private mergedByPersona(url: string): boolean {
    return this.events.withUrl(url).some((event) => event.tags.includes("github") && event.text.endsWith("をマージ"));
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
    for (const url of urls) {
      const item = workItem(url);
      if (!item) continue;
      const pull = (await this.workState.view(item.repo, item.number)) ?? this.workState.get(item.repo)?.pulls.find((row) => row.number === item.number);
      if (!pull || pull.state !== "merged" || !pull.non_default_base) continue;
      const closes = pull.closes.filter((issue) => !this.workState.get(issue.repo)?.issues.some((row) => row.number === issue.number && row.state === "closed"));
      if (closes.length === 0) continue;
      const key = url.toLowerCase();
      if ([...this.reviews, ...this.delivering].some((row) => row.kind === "unclosed" && row.persona === record.id && row.key === key)) continue;
      this.reviews.push({ kind: "unclosed", persona: record.id, key, text: unclosedText({ ...pull, closes }, item.repo) });
      this.reviewRev++;
      this.changes.notify();
    }
  }

  /** den の状態。`versions` は呼ばれたときのリビジョン。`list_personas` では一覧を作る前に呼ぶ（作っている間の変化を、コンソールが次のリビジョンで取得できるように）。 */
  async daemon(): Promise<DaemonState> {
    const repos = await this.options.repos();
    // サポートのリビジョンも、コンソールがサポートの issue と PR（空）と比べられるように載せる
    const workRev = Object.fromEntries(this.withSupport(repos).map((repo) => [repo.name, this.workState.rev(repo.fullName)] as const));
    return {
      versions: { personas: this.personasRev },
      ok: true,
      caffeinate: this.options.caffeinate,
      max_online: this.options.maxOnline,
      groups: groupsOf(repos),
      started_at: this.startedAt,
      build: PANEL_BUILD,
      work_rev: workRev,
      findings_rev: Object.fromEntries(this.withSupport(repos).map((repo) => [repo.name, this.findingsRevs.get(repo.fullName.toLowerCase()) ?? 0] as const)),
      questions_rev: Object.fromEntries(this.withSupport(repos).map((repo) => [repo.name, this.questionsRevs.get(repo.fullName.toLowerCase()) ?? 0] as const)),
      liaison: this.options.liaison?.state ?? null,
      nap_hours: napLabel(this.options.napHours ?? null),
      nap_offer: napOffer(this.options.napHours ?? null, this.now()),
      splits: [...this.splits.values()].map(splitWaitOf),
    };
  }

  async list(): Promise<PersonaSummary[]> {
    const repos = await this.availableRepos();
    const entries = this.records(repos);
    const byJob = await this.agentsOf(entries.map(([record]) => record));
    const keep = await this.caffeinatedIds(entries);
    const rows = await Promise.all(entries.map(([record, repo]) => this.summary(record, repo, byJob, keep)));
    return rows.sort((a, b) => a.repo.localeCompare(b.repo) || Number(a.role !== null) - Number(b.role !== null));
  }

  /** `get` と `eventsOf` の記録。`limit` 件（既定 `EVENTS_SHOWN`）まで。`atOrder` と `oldestFirst` を一緒に付けたら `invalid`。 */
  private eventsPage(view: EventView, query: EventsQuery): { events: PersonaEvent[]; more: boolean } {
    if (query.atOrder && query.oldestFirst) throw new DenError("invalid", "at_order は oldest_first と一緒に使えません");
    return this.events.page(view, query, query.limit ?? EVENTS_SHOWN);
  }

  /**
   * 人格の記録に、そのリポジトリ（サポートはなし）の記録と、その人格が送った・受けたメッセージの記録を混ぜる範囲。
   * 全体の記録は混ぜない（ホームのタイムラインで見る。#1105）。
   */
  private viewOf(record: PersonaRecord, repo: Repo | undefined): EventView {
    const registered = repo && !isSupport(repo) ? repo : undefined;
    return { persona: record.id, repo: registered ? registered.fullName : null };
  }

  async get(id: string, query: EventsQuery = {}): Promise<PersonaDetail> {
    const [record, repo] = await this.resolve(id);
    const byJob = await this.agentsOf([record]);
    const keep = await this.caffeinatedIds(this.records(await this.availableRepos()));
    return this.detailOf(record, repo, await this.summary(record, repo, byJob, keep), query);
  }

  /** `get_persona`。`PersonaStatus` に、`parts.events` なら記録のフィールドを、`parts.sessions` なら前のセッションの記録を足す。 */
  async lookup(id: string, query: EventsQuery, parts: { events: boolean; sessions: boolean }): Promise<PersonaLookup> {
    const [record, repo] = await this.resolve(id);
    const byJob = await this.agentsOf([record]);
    const keep = await this.caffeinatedIds(this.records(await this.availableRepos()));
    const summary = await this.summary(record, repo, byJob, keep);
    const status = await this.statusOf(record, repo, summary);
    return {
      ...status,
      ...(parts.events ? this.eventFields(this.viewOf(record, repo), query) : {}),
      ...(parts.sessions ? { sessions: this.sessionsOf(record, summary, query.sessionsLimit ?? SESSIONS_SHOWN) } : {}),
    };
  }

  /** ロックの中の操作の結果（`PersonaStatus`）。`get` から記録と前のセッションの記録を除いたもの。 */
  private async status(id: string): Promise<PersonaStatus> {
    const [record, repo] = await this.resolve(id);
    const byJob = await this.agentsOf([record]);
    const keep = await this.caffeinatedIds(this.records(await this.availableRepos()));
    return this.statusOf(record, repo, await this.summary(record, repo, byJob, keep));
  }

  /** 一覧の行に、コンテキストの使用量と圧縮回数を足す。 */
  private async statusOf(record: PersonaRecord, repo: Repo, summary: PersonaSummary): Promise<PersonaStatus> {
    const path = record.sessionId ? transcriptPath(this.profile(record).dir, repo.path, record.sessionId) : null;
    const tokens = path ? await readContextTokens(path) : null;
    // 圧縮回数と記録は見回りで読む。ここではトランスクリプトを読まない
    const mark = record.transcript?.sessionId === record.sessionId ? record.transcript : null;
    return {
      ...summary,
      context_usage: tokens === null ? null : { tokens, ratio: tokens / this.options.contextLimit },
      compactions: mark ? mark.compactions : null,
    };
  }

  /** 一覧の行と記録の詳細（コンテキストの使用量、圧縮回数、記録）。 */
  private async detailOf(record: PersonaRecord, repo: Repo, summary: PersonaSummary, query: EventsQuery): Promise<PersonaDetail> {
    const status = await this.statusOf(record, repo, summary);
    return {
      ...status,
      ...this.eventFields(this.viewOf(record, repo), query),
      sessions: this.sessionsOf(record, summary, query.sessionsLimit ?? SESSIONS_SHOWN),
    };
  }

  /** 詳細の記録のフィールド（`events`・`events_more`・`events_range`・`versions`）。 */
  private eventFields(view: EventView, query: EventsQuery): Omit<PersonaEvents, "id"> {
    const versions = this.eventVersions(view); // 記録を読む前に読む
    const page = this.eventsPage(view, query);
    return { events: page.events, events_more: page.more, events_range: this.events.range(view), versions };
  }

  /** 記録のリビジョン（`PersonaDetail` の `versions`）。 */
  private eventVersions(view: EventView): PersonaDetail["versions"] {
    return { events: this.events.newest(view) ?? 0, event_edits: this.events.editRev(view) };
  }

  /**
   * `get_persona` の `sessions`。前のセッションの記録を `started_at` の新しい順に `limit` 件まで。
   * 動いていない（オフラインの）人格は、オンにすると今の記録のセッションを再開するので、そのセッションを先頭に含める（`ended_at` は null）。動いている人格では含めない。
   */
  private sessionsOf(record: PersonaRecord, summary: PersonaSummary, limit: number): PersonaSession[] {
    const current: PersonaSession[] =
      summary.state === "offline" && record.sessionId
        ? [{ session_id: record.sessionId, url: summary.session_url, started_at: record.sessionAt ?? null, ended_at: null }]
        : [];
    return [...current, ...this.events.sessions(record.id, limit)].slice(0, limit);
  }

  /**
   * 人格の記録だけを返す（`get_persona` の `events_only`）。絞り方と返すフィールドは `get` の記録と同じ。
   * 一覧の状態、コンテキストの使用量、圧縮回数は作らない（トランスクリプトもプロセスも見ない）。コンソールの詳細のタイムラインが使う。
   */
  async eventsOf(id: string, query: EventsQuery = {}): Promise<PersonaEvents> {
    // 人格の id なら記録から引くだけにする（リポジトリの展開先を確かめない）。owner/repo と、記録にない id は resolve で引く
    const record = (!id.includes("/") && this.store.get(id)) || (await this.resolve(id))[0];
    const view = this.viewOf(record, this.withSupport(await this.options.repos()).find((row) => row.name === record.repo));
    return { id: record.id, ...this.eventFields(view, query) };
  }

  /**
   * 記録を issue に結ぶ手立て（`links.ts`）。人格の id から、その人格のリポジトリを手がかりの既定にする。
   * PR は、持っている結果（open な PR と、直近の閉じた PR）の閉じる issue に解く。持っていないリポジトリの番号は issue とみなす。
   * `linkOwned` は、手がかりを書いた人格ごとに、その人格のリポジトリを既定にして結ぶ（メッセージの記録は、送り主と宛先の手がかりを持つ）。
   * `branches` は記録のブランチ（#724）で、そのリポジトリの持っている PR のうちブランチが同じもの（`branchLinkPull`）の番号の手がかりにして一緒に結ぶ。
   * `focus` は番号で引く 1 件（`get_issue_log`）。直近より古い閉じた PR（`pulls`）も持っている PR に足し、PR（`pull`）ならその PR 自身にも結ぶ。
   */
  private linker(repos: Repo[], focus?: LinkFocus): {
    link: (persona: string | null, refs: readonly IssueRef[], repo?: string | null) => string[];
    linkOwned: (persona: string | null, refs: readonly OwnedRef[], repo?: string | null, branches?: readonly OwnedBranch[]) => string[];
    pullsOf: (repoFull: string) => Map<number, WorkPull>;
  } {
    const byName = new Map(repos.map((repo) => [repo.name, repo]));
    const byFull = new Map(repos.map((repo) => [repo.fullName.toLowerCase(), repo]));
    const homes = new Map(this.store.all().flatMap((record) => (byName.has(record.repo) && !isSupport(byName.get(record.repo)!) ? [[record.id, byName.get(record.repo)!.fullName] as const] : [])));
    const pulls = new Map<string, Map<number, WorkPull>>();
    const pullsOf = (repoFull: string): Map<number, WorkPull> => {
      const key = repoFull.toLowerCase();
      let found = pulls.get(key);
      if (!found) {
        found = new Map();
        if (byFull.has(key)) {
          // 閉じた PR を先に入れ、持っている結果（新しい）で上書きする
          const older = focus?.repo.toLowerCase() === key ? focus.pulls : [];
          for (const pull of [...older, ...this.workState.closedPulls(repoFull).pulls, ...(this.workState.get(repoFull)?.pulls ?? [])]) found.set(pull.number, pull);
        }
        pulls.set(key, found);
      }
      return found;
    };
    const name = (repo: string) => byFull.get(repo.toLowerCase())?.fullName ?? repo;
    const closes = (repo: string, number: number) => pullsOf(repo).get(number)?.closes ?? null;
    // キューに入れた PR と、受け持ちのあった直近に閉じた PR（#723）は、PR 自身にも結ぶ。den.db を読めなければ結ばない
    let owned: Set<string> | null = null;
    const own = (repo: string, number: number) => {
      if (focus?.pull === number && focus.repo.toLowerCase() === repo.toLowerCase()) return true;
      if (owned === null) {
        owned = new Set();
        try {
          for (const row of this.working.closed()) if (row.kind === "pull") owned.add(`${row.repo}#${row.number}`);
          for (const full of byFull.keys()) for (const row of this.working.of(full)) if (row.kind === "pull") owned.add(`${full}#${row.number}`);
        } catch (error) {
          console.error("working: キューの PR を読めません:", error);
        }
      }
      return owned.has(`${repo.toLowerCase()}#${number}`);
    };
    // 人格の記録は人格のリポジトリ、リポジトリの記録はそのリポジトリを手がかりの既定にする
    const home = (persona: string | null, repo: string | null | undefined) => (persona !== null ? homes.get(persona) ?? null : repo ? name(repo) : null);
    const link = (persona: string | null, refs: readonly IssueRef[], repo?: string | null) => linkIssues(refs, { home: home(persona, repo), name, closes, own });
    const linkOwned = (persona: string | null, refs: readonly OwnedRef[], repo?: string | null, branches: readonly OwnedBranch[] = []) => {
      const groups = new Map<string | null, IssueRef[]>();
      for (const { persona: owner, ...ref } of refs) {
        const key = owner ?? persona;
        groups.set(key, [...(groups.get(key) ?? []), ref]);
      }
      // ブランチは、記録の人格のリポジトリ（リポジトリの記録はそのリポジトリ）の、ブランチが同じ PR に結ぶ
      for (const { persona: owner, branch, at } of branches) {
        const key = owner ?? persona;
        const base = home(key, key === persona ? repo : null);
        const pull = base === null ? null : branchLinkPull(pullsOf(base).values(), branch, at);
        if (base !== null && pull) groups.set(key, [...(groups.get(key) ?? []), { repo: base, number: pull.number, pull: true }]);
      }
      const found = [...new Set([...groups].flatMap(([owner, group]) => link(owner, group, owner === persona ? repo : null)))];
      const parse = (key: string) => ({ repo: key.slice(0, key.lastIndexOf("#")), number: Number(key.slice(key.lastIndexOf("#") + 1)) });
      return groups.size > 1 ? found.sort((a, b) => compareIssues(parse(a), parse(b))) : found;
    };
    return { link, linkOwned, pullsOf };
  }

  /**
   * コンソールのホームのタイムライン（`list_timeline`）。全リポジトリの人格（メイン・担当・サポート。オンラインかによらない）の記録（人格どうしのメッセージの `talk` も。ひと眠りの声かけ（`NAP_EVENT`）は除く）と、
   * den にあるリポジトリの記録と、全体の記録（どれかのリポジトリを登録した時刻以後のもの。`denSinceOf`）を、新しい順（`seq` の大きい順）に `limit` 件まで。
   * `before` はその `seq` より古いもの（さかのぼって読む）。記録には人格（`persona`・`persona_name`。リポジトリと全体の記録は null）とリポジトリ（`repo`。全体の記録は null）と、
   * 結んだ issue（`issues`。`owner/repo#<番号>`）を添える。
   * `latest` は読む前の、den 全体の一番新しい記録の `seq`。
   */
  async timeline(before?: number, limit = TIMELINE_SHOWN): Promise<{ events: TimelineEvent[]; more: boolean; latest: number }> {
    const latest = this.events.latest(); // 記録を読む前に読む
    const repos = await this.availableRepos();
    const entries = this.records(repos);
    const repoOf = new Map(entries.map(([record, repo]) => [record.id, repo.name] as const));
    const nameOfRepo = new Map(repos.map((repo) => [repo.fullName.toLowerCase(), repo.name] as const));
    const names = plainPersonaNames(entries);
    // リポジトリの記録は、den にある（repos.json の）リポジトリのものだけ
    // 全体の記録を絞るかは、clone のあるリポジトリでなく repos.json の全件で決める（clone を一時的に外しても切り替わらない）
    const listed = (await this.options.repos()).filter((repo) => !isSupport(repo));
    const page = this.events.across(
      [...repoOf.keys()],
      before,
      limit,
      [NAP_EVENT, STALL_EVENT],
      repos.filter((repo) => !isSupport(repo)).map((repo) => repo.fullName),
      denSinceOf(listed),
    );
    const seqs = page.events.map(({ event }) => event.seq);
    const refs = this.events.refsOf(seqs);
    const branches = this.events.branchesOf(seqs);
    const { linkOwned } = this.linker(repos);
    const events = this.withStatus(
      page.events.map(({ persona, repo, event }) => ({
        ...event,
        persona,
        persona_name: persona === null ? null : names.get(persona) ?? persona,
        repo: persona !== null ? repoOf.get(persona) ?? null : repo === null ? null : nameOfRepo.get(repo.toLowerCase()) ?? repo,
        issues: linkOwned(persona, refs.get(event.seq) ?? [], repo, branches.get(event.seq)),
      })),
    );
    return { events, more: page.more, latest };
  }

  /** 短縮名か `owner/repo` のリポジトリ（サポートも）と、その記録の範囲。展開先は確かめない。なければ `not_found`。 */
  private async teamOf(repoName: string): Promise<{ repo: Repo; view: TeamView }> {
    const support = this.supportRepo();
    const repo = support?.name === repoName ? support : await this.repoNamed(repoName);
    // メインの id は短縮名。一覧をまだ作っていなければ記録にないので、必ず入れる
    const personas = [...new Set([repo.name, ...this.store.all().filter((record) => record.repo === repo.name).map((record) => record.id)])];
    return { repo, view: { personas, repo: isSupport(repo) ? null : repo.fullName, denSince: denSinceOf([repo]) } };
  }

  /** リポジトリ 1 つ分の記録を読む。待たずに、リビジョンと記録を同時に読む。 */
  private readTeam(repo: Repo, view: TeamView, range: { after?: number; before?: number }, limit: number): RepoTimeline {
    const versions = { started: this.startedAt, events: this.events.latest(), event_edits: this.events.editTotal() };
    const { events, more } = this.events.team(view, range, limit);
    return { repo: repo.name, events: this.withStatus(events), more, versions };
  }

  /**
   * リポジトリ 1 つ分の記録（`list_repo_timeline`）。メンバー全員（メインと担当。オンラインかによらない）の記録と、リポジトリの記録と、全体の記録
   * （そのリポジトリを登録した時刻以後のもの）を、新しい順（`seq` の大きい順）に `limit` 件まで。`before` はその `seq` より古いもの。なければ `not_found`。
   */
  async repoTimeline(repoName: string, before?: number, limit = REPO_TIMELINE_SHOWN): Promise<RepoTimeline> {
    const { repo, view } = await this.teamOf(repoName);
    return this.readTeam(repo, view, { before }, limit);
  }

  /**
   * リポジトリ 1 つ分の記録の、`since`（前に返した `versions` のもの）からの差分。`since` がないか、差分を出せなければ
   * （表が `since` より前で終わる、書き換えを覚えていない、新しい記録が `REPO_TIMELINE_MAX` 件を超えた）、`after` を null にして一番新しいものから返す。
   */
  async repoChanges(repoName: string, since: { events: number; event_edits: number } | null): Promise<RepoChanges> {
    const { repo, view } = await this.teamOf(repoName);
    if (since !== null && since.events <= this.events.latest()) {
      const edits = this.events.teamEditsSince(view, since.event_edits);
      const page = edits && this.readTeam(repo, view, { after: since.events }, REPO_TIMELINE_MAX);
      if (page && !page.more) return { ...page, after: since.events, updated: this.withStatus(this.events.talksTouched(view.personas, since.events)), edits };
    }
    return { ...this.readTeam(repo, view, {}, REPO_TIMELINE_MAX), after: null, updated: [], edits: [] };
  }

  /** リポジトリ 1 つ分のイベントストリームの今のリビジョン。`events` と `event_edits` は `RepoTimeline` の `versions` と同じく den 全体のもの。なければ `not_found`。 */
  async repoVersions(repoName: string): Promise<{ repo: string; versions: PanelVersions }> {
    const { repo } = await this.teamOf(repoName);
    return {
      repo: repo.name,
      versions: { ...this.panelHead(), events: this.events.latest(), event_edits: this.events.editTotal(), work: this.workState.rev(repo.fullName) },
    };
  }

  /**
   * コンソールのホームの対応中の issue（`list_working_issues`）。オンラインの人格が対応中にした（`set_active`）issue を、リポジトリの短縮名、番号の順に。
   * issue ごとに、タイトル（持っている結果になければ null）、受け持ち、対応中、閉じる PR（番号、状態、URL。番号の順）、結んだ記録（新しい順に `ISSUE_EVENTS_SHOWN` 件まで）、
   * 結んだ答えを待つ質問（質問の文の手がかり。番号の順）、レビューの指摘（新しい `ISSUE_ROUNDS_SHOWN` 回まで、回の古い順。`findings_more` はそれより古い回があるか）を添える。
   * 指摘を記録したり状態を替えたりすると人格の一覧のリビジョンが上がるので、ホームのリビジョン（`personas`）も変わる。
   * 対応中の後ろに、受け持ちのあった issue のうち直近に閉じたもの（閉じた時刻の新しい順に `CLOSED_ISSUES_SHOWN` 件。全リポジトリで）を同じ形で足す（`working` は空、`closed_at` は閉じた時刻）。
   */
  async workingIssues(): Promise<{ issues: WorkingIssue[] }> {
    const repos = await this.workingRepos();
    const names = this.personaNames(repos);
    // リポジトリごとの、変化量を添える PR の番号
    const targets = new Map<string, ReturnType<Manager["diffTargets"]>>();
    const diffState = (repo: Repo, number: number) => {
      let found = targets.get(repo.fullName);
      if (!found) targets.set(repo.fullName, (found = this.diffTargets(repo, repos)));
      return found.get(number) ?? null;
    };
    const item = this.issueItems(repos, names, diffState);
    const ownerOf = (id: string): PersonaRef => ({ id, name: names.get(id)! });
    const issues: WorkingIssue[] = [];
    for (const repo of repos) {
      const started = this.startedRows(repo, names);
      if (started.length === 0) continue;
      const titles = this.workState.titles(repo.fullName);
      // 対応中の PR の状態は、持っている結果（見回りの前で、閉じたと知る前のこともある）を先に、なければ open。ドラフトかも持っている結果から
      const heldPulls = new Map((this.workState.get(repo.fullName)?.pulls ?? []).map((pull) => [pull.number, pull] as const));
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
    for (const { row, repo } of this.recentlyClosed(repos, names)) {
      const owner = ownerOf(row.persona);
      if (row.kind === "pull") {
        // 閉じた PR（#723）。閉じ方は持っている結果を先に、なければ閉じたときに残したもの
        const pull = this.workState.get(repo.fullName)?.pulls.find((found) => found.number === row.number);
        issues.push(item(repo, row.number, { kind: "pull", owner, title: pull?.title || row.title, closedAt: row.closed_at, pullState: pull?.state ?? row.pull_state }));
        continue;
      }
      // 閉じた理由は、持っている結果（閉じた後に理由を変えたかもしれない）を先に、なければ閉じたときに残したもの
      const held = this.workState.get(repo.fullName)?.issues.find((issue) => issue.number === row.number);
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
    const repo = await this.repoNamed(repoName);
    const repos = (await this.options.repos()).filter((row) => !isSupport(row));
    const names = this.personaNames(repos);
    const held = this.workState.get(repo.fullName);
    const related = this.workState.closedRelated(repo.fullName, number);
    const same = (row: { number: number }) => row.number === number;
    // 持っている結果（新しい）を先に、なければ残した閉じたもので決める
    const pull = held?.pulls.find(same) ?? related.find(same);
    const found = held?.issues.find(same) ?? (pull ? null : this.workState.closedIssue(repo.fullName, number));
    const queued = this.working.owner(repo.fullName, number);
    const ended = this.working.closedRow(repo.fullName, number);
    const row = queued ?? ended;
    const kind: QueueKind | undefined = pull ? "pull" : found ? "issue" : row?.kind;
    if (kind === undefined) throw new DenError("not_found", `#${number} が見つかりません`);
    // 残した閉じた issue は `state` を持たない
    const open = pull ? pull.state === "open" : found ? "state" in found && found.state === "open" : queued !== null;
    // 閉じたときの受け持ちと PR は、開き直したものには使わない
    const last = open ? null : ended;
    const ownerId = queued?.persona ?? last?.persona;
    const owner: CreatorPersona | null = ownerId === undefined ? null : { id: ownerId, name: names.get(ownerId) ?? null };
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
    const { link, linkOwned, pullsOf } = this.linker(repos, focus);
    const shortOf = new Map(repos.map((repo) => [repo.fullName.toLowerCase(), repo.name] as const));
    // リポジトリごとの、人格と答えを待つ質問とオールグリーンの印（#1147）。対応中と閉じた issue で分け合う
    const contexts = new Map<string, { personas: string[]; questions: Question[]; greens: Map<number, AllGreenMark> }>();
    const contextOf = (repo: Repo) => {
      let found = contexts.get(repo.fullName);
      if (!found) {
        const personas = this.store.all().filter((record) => record.repo === repo.name).map((record) => record.id);
        found = { personas, questions: this.questions.list(personas, true), greens: this.greenMarks(repo.fullName) };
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
      const rounds = this.findings.list(repo.fullName, number, null, (window) => this.skillArgsOf(repo.fullName, window));
      // マージ先がデフォルトブランチ以外の PR は、そのブランチ（#734。持っている結果から）
      const baseOf = (at: number) => {
        const base = known.get(at)?.non_default_base;
        return base ? { non_default_base: base } : {};
      };
      const diffOf = (at: number, now: WorkPull["state"] | null) => {
        const state = diffState(repo, at, now);
        const diff = state ? this.workState.diff(repo.fullName, at, state, repo.excludedDirs) : null;
        return diff ? { diff } : {};
      };
      // オールグリーン（#1147）は、持っている結果で open な PR に立っている印（印はリポジトリごとに 1 回だけ読む）
      const greenOf = (at: number) => (showsAllGreen(greens, known.get(at)) ? { all_green: true as const } : {});
      // 止めている issue（#1397）は、持っている結果で open な issue の分だけ
      const blockers = kind === "issue" && closedAt === null ? this.workState.get(repo.fullName)?.issues.find((row) => row.number === number && row.state === "open")?.blocked_by : undefined;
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
        events: this.withStatus(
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

  /**
   * コンソールの「リポジトリ」の画面の行（`list_activity`）。サポートを除く人格ごとに、対応中（ホームと同じく、オフラインの人格のものは出さない）と、
   * 直近の記録（オン・オフ、ひと眠り、日記の記録、連絡係のお知らせと、リポジトリと全体の記録は飛ばす）。
   */
  async activity(): Promise<{ personas: PersonaActivity[] }> {
    const repos = await this.workingRepos();
    const names = this.personaNames(repos);
    const working = new Map<string, PersonaActivity["working"]>();
    for (const repo of repos) {
      for (const row of this.startedRows(repo, names)) working.set(row.persona, [...(working.get(row.persona) ?? []), { number: row.number, kind: row.kind }]);
    }
    return { personas: this.records(repos).map(([record]) => ({ id: record.id, working: working.get(record.id) ?? [], last: this.lastWork(record.id) })) };
  }

  /** 人格 `id` の、決まりきった記録（`isRoutine`）を除いた直近の記録。なければ null。 */
  private lastWork(id: string): PersonaActivity["last"] {
    let before: number | undefined;
    for (;;) {
      const page = this.events.list(id, before === undefined ? {} : { before }, LAST_EVENT_PAGE);
      const found = page.find((event) => !isRoutine(event));
      if (found) return { seq: found.seq, at: found.at, text: found.text === SUBAGENT_RETURNED_TEXT && found.summary ? `${found.text}: ${found.summary}` : found.text };
      if (page.length < LAST_EVENT_PAGE) return null;
      before = page.at(-1)!.seq;
    }
  }

  /** 対応中の issue を見るリポジトリ（サポートを除く、短縮名の順）。 */
  private async workingRepos(): Promise<Repo[]> {
    return (await this.availableRepos()).filter((repo) => !isSupport(repo)).sort((a, b) => a.name.localeCompare(b.name));
  }

  /**
   * リポジトリの、一覧にいる人格が対応中にした issue の行（番号の順）。`names` はリポジトリの人格の名前。
   * オフラインの人格の対応中は外さずに、ホームに出さない。接続中と、claude の立て直しを待つ間の人格は出す。
   */
  private startedRows(repo: Repo, names: ReadonlyMap<string, string>) {
    return this.working
      .of(repo.fullName)
      .filter((row) => row.working_at !== null && names.has(row.persona) && !(this.offline.has(row.persona) && !this.starting.has(row.persona)))
      .sort((a, b) => a.number - b.number);
  }

  /**
   * 見回りで、オフラインの人格（プロセスがなく、claude の立て直しを待ってもいない）を覚え直す。`awaiting` は立て直しを待つ人格。
   * 変わったら、ホームのリビジョン（`working`）が変わるので、変化を知らせる。
   */
  private noteOffline(entries: Array<[PersonaRecord, Repo]>, byJob: Map<string, Agent>, awaiting: ReadonlySet<string>): void {
    const next = entries.flatMap(([record]) => (this.processOf(record, byJob) === null && !awaiting.has(record.id) ? [record.id] : []));
    if (next.length === this.offline.size && next.every((id) => this.offline.has(id))) return;
    this.offline.clear();
    for (const id of next) this.offline.add(id);
    this.changes.notify();
  }

  /** メッセージの記録に、事実の記録から決めた届き方（`status`）を添える（コンソールのホーム）。 */
  private withStatus<T extends PersonaEvent>(events: T[]): Array<T & { status?: TalkStatus }> {
    const status = this.events.statusOf(events.filter((event) => event.kind === "talk" && event.message === undefined && event.direction === undefined).map((event) => event.seq));
    return events.map((event) => {
      const found = status.get(event.seq);
      return found ? { ...event, status: found } : event;
    });
  }

  /** 変化の通知の世代。知らせるたびに増える。コンソールへの送り出しが、通知 1 回につきホームのリビジョンを 1 度だけ作るのに使う。 */
  changeGeneration(): number {
    return this.changes.generation;
  }

  /**
   * コンソールのホーム（タイムラインと対応中の issue）のリビジョン。どれかが変わったら、コンソールはホームを読み直す（`stream.ts` の `home`）。
   * `events` は den 全体の一番新しい記録の `seq`、`event_edits` は記録の書き換えの数、`work` はリポジトリの `work_rev` の和、
   * `personas` は人格の一覧のリビジョン（オンライン・オフラインと質問の変化で増える）、
   * `working` は対応中の issue の数（オフラインの人格の対応中を除く。コンソールはドロワーの「対応中 n」に使い、人格のページでは `list_working_issues` を読まない）。
   */
  async homeVersions(): Promise<HomeVersions> {
    const repos = this.withSupport(await this.options.repos());
    return {
      started: this.startedAt,
      events: this.events.latest(),
      event_edits: this.events.editTotal(),
      work: repos.reduce((sum, repo) => sum + this.workState.rev(repo.fullName), 0),
      personas: this.personasRev,
      working: await this.workingCount(),
    };
  }

  /** 対応中の issue の数（`list_working_issues` が返すうち、直近に閉じた issue を除いた数）。ドロワーの「対応中 n」に使う。 */
  private async workingCount(): Promise<number> {
    const repos = await this.workingRepos();
    const names = this.personaNames(repos);
    return repos.reduce((sum, repo) => sum + this.startedRows(repo, names).length, 0);
  }

  /**
   * メッセージの要約にフラグを付け外しする（`flag_digest`）。コンソールから呼ぶ。`message` はメッセージの記録の `seq`。
   * 付けて `FLAG_DELAY` たつと、den が要約を作り直す（その前に外せば作り直さない）。`rev` はフラグを変えた書き換えのリビジョン。
   * メッセージがなければ `not_found`、要約を作っている間と、作り直せない要約（本文がない・本文の頭や見出しで代えた要約）に付けるのは `conflict`。
   * 要約のない den では `unavailable`。
   */
  flagDigest(message: unknown, flagged: unknown): { message: number; flagged: boolean; flagged_at: number | null; rev: number } {
    if (!Number.isSafeInteger(message) || (message as number) < 1) throw new DenError("invalid", "message はメッセージの記録の seq（1 以上の整数）です");
    if (typeof flagged !== "boolean") throw new DenError("invalid", "flagged は true か false です");
    if (!this.options.messages) throw new DenError("unavailable", "要約がありません");
    const result = this.options.messages.flag(message as number, flagged);
    if (result === null) throw new DenError("not_found", `メッセージがありません: ${message}`);
    if (result === "pending") throw new DenError("conflict", "要約を作っている間はフラグを付けられません");
    if (result === "fixed") throw new DenError("conflict", "作り直せない要約（本文がない・本文の先頭や見出しにフォールバックしたもの）にはフラグを付けられません");
    return { message: result.seq, flagged: result.flagged_at !== null, flagged_at: result.flagged_at, rev: result.rev };
  }

  /** フラグの付いた要約の一覧（`list_flagged_digests`）。名前は den の人格なら今の名前、なければ記録に残した名前。 */
  async flaggedDigests(): Promise<{ digests: FlaggedDigest[] }> {
    if (!this.options.messages) return { digests: [] };
    const names = plainPersonaNames(this.records(await this.availableRepos()));
    return { digests: this.options.messages.flaggedList(names) };
  }

  /**
   * オンにする。オフラインなら同じセッションを再開し（まだセッションがなければ新しく始め）、エラーなら止めてから再開し直す。オンライン・接続中なら何もしない。
   * どの状態からでも、手でオフにしたフラグを外して自動復帰の対象に戻す。ツール・CLI・コンソールから呼ぶ。
   */
  turnOn(id: string): Promise<PersonaStatus> {
    return this.switchOn(id, true);
  }

  /**
   * `turnOn` の内容。`restartError` が false なら、エラーの人格も止めずに何もしない（`request_review`・`advance_issue` の中から呼ぶとき。実行中のプロセスを止めない）。
   * `claude agents` は最初の 1 回だけ読み、枠の確かめと起動の要否に使い回す。
   */
  private switchOn(id: string, restartError: boolean): Promise<PersonaStatus> {
    return this.locked(async () => {
      const [record, repo] = await this.resolve(id);
      const entries = this.records(await this.availableRepos());
      const known = { entries, byJob: await this.agentsOf(entries.map(([entry]) => entry)) };
      const pid = this.processOf(record, known.byJob);
      if (restartError && pid !== null && this.stateOf(record.id, pid, await readHeartbeat(this.logPath(record.id))) === "error") {
        await this.requireRoom(record.id, known); // 止めた後で拒否しない
        await this.stopRecord(record);
        await this.turnOnRecord(record, repo, known); // 記録が変われば中で保存する。止めたプロセスは生きていないので、読んだ一覧のままでよい
        this.addEvent(record, "den", "オンにし直した");
      } else {
        await this.turnOnRecord(record, repo, known);
      }
      // 会議のためにオンにしたフラグも外す（手でオンにした後の動きは、自動復帰の順位に数える）
      if (record.offByHand || record.meetingQuiet) {
        record.offByHand = false;
        delete record.meetingQuiet;
        await this.persist(record);
      }
      this.backoff.delete(record.id);
      return this.status(record.id);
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
    return this.locked(async () => {
      const [record] = await this.resolve(id);
      if ((record.model ?? null) === model) return this.status(record.id);
      if (model === null) delete record.model;
      else record.model = model;
      await this.persist(record);
      this.addEvent(record, "den", model === null ? "モデルを既定に戻した" : `モデルを ${MODELS[model]} にした`);
      return this.status(record.id);
    });
  }

  /** オフにする。プロセスを止め、次に手でオンにするまで自動復帰の対象から外す。セッションは残る。 */
  turnOff(id: string): Promise<PersonaStatus> {
    return this.locked(async () => {
      const [record] = await this.resolve(id);
      this.backoff.delete(record.id);
      if (!record.offByHand) {
        record.offByHand = true;
        await this.persist(record); // 止められなくても、自動ではオンにしない
      }
      await this.stopRecord(record);
      // まだ届けていないひと眠りの依頼は捨てる（オンにして同じセッションを再開しても届けない）
      this.dropNap(record.id);
      this.addEvent(record, "den", "オフにした");
      this.resetAllMerge(record, "オフにしたため");
      return this.status(record.id);
    });
  }

  /**
   * 日記を保存する（`den diary`）。手元の `<id>-<日時>.md` に書き、設定の `handoffs/<id>.md` を上書きする（`saveDiary`）。
   * 保存するときに、ひと眠りのきっかけ（`napTrigger`）を決めて日記と一緒に持つ。きっかけがなければ（利用者の /den:oyasumi も den の声かけもない）、
   * 保存はするが、ひと眠りには使えないマーク（`trigger: null`、返事の `usable: false`）にする。
   * ひと眠り（`oyasumi`）は、使えるマークの日記なら、直近の入力を確かめ直さずに使う（保存とひと眠りの間に、ほかのセッションからのメッセージなどが入っても断らない）。
   */
  diary(id: string, text: string, split?: string, session?: string): Promise<{ id: string; file: string; canon_file: string | null; usable: boolean; split?: string }> {
    return this.locked(async () => {
      const [record, repo] = await this.resolve(id);
      sameSession(record, session);
      if (!text.trim()) throw new DenError("invalid", "日記が空です");
      if (!record.sessionId) throw new DenError("invalid", "まだセッションがありません");
      if (split !== undefined) return this.splitDiary(record, text, split);
      const trigger = await this.napTrigger(record, repo);
      const saved = await this.saveDiary(record, text);
      const at = this.now();
      // きっかけの時刻が分からなければ、保存した時刻をきっかけとする（きっかけは保存より前にあった）
      record.diary = { sessionId: record.sessionId, file: saved.file, at, trigger: trigger === "none" ? null : (trigger ?? at) };
      await this.persist(record);
      this.addEvent(record, "den", trigger === "none" ? "日記を保存した（den のひと眠りの通知も、利用者の /den:oyasumi もないので、ひと眠りには使えない）" : "日記を保存した");
      return { id: record.id, file: saved.file, canon_file: saved.canonFile, usable: trigger !== "none" };
    });
  }

  /**
   * 引き継ぎの日記（`den diary` の本文の `split`）。担当の増やし `key` を頼んだ引き継ぎ元 `record` の日記を、増やす担当の日記として保存し（`<増やす担当の id>-<日時>.md`）、
   * ロックを出た後に、その日記で担当を起こす（`startWaited`）。引き継ぎ元の保存した日記（ひと眠りに使うもの）には触らない。
   * 待っていない受け取り番号と、ほかの人格が頼まれた番号は `not_found`。日記のために den がオンにした引き継ぎ元は、`SPLIT_STOP_DELAY` おいてからオフに戻す。
   */
  private async splitDiary(record: PersonaRecord, text: string, key: string): Promise<{ id: string; file: string; canon_file: string | null; usable: boolean; split: string }> {
    const wait = this.splits.get(key);
    if (!wait || wait.from !== record.id) throw new DenError("not_found", `この受け取りキーで日記を待っている担当はいません（タイムアウトか、やめた）: ${key}`);
    // 手元の日記だけを書く。設定の handoffs/ には書かない（起こせなければ持ち主のない日記が残るので）
    const file = await this.writeLocalDiary(wait.id, text);
    this.splits.delete(key);
    this.dropSplitAsk(key);
    this.addEvent(record, "den", `「${wait.name}」に渡す日記を受け取った`);
    // ロックの外で起こす（このロックが解けてから、次のロックで）。日記を送った引き継ぎ元は応答を待たずに作業へ戻れる
    void this.startWaited(wait, file);
    this.lentDone(record.id);
    return { id: record.id, file, canon_file: null, usable: false, split: key };
  }

  /**
   * 日記のためにオンにした引き継ぎ元 `id` の待ちが 1 つ終わった。待ちが残っていなければ、`SPLIT_STOP_DELAY` おいてからオフに戻す。
   * 戻せなかった（会議中など）ときは、見回りでもう一度試す（`retryLent`）。
   */
  private lentDone(id: string): void {
    if (!this.lent.has(id) || this.waitsFrom(id)) return;
    this.lent.set(id, this.now() + SPLIT_STOP_DELAY);
    this.returnLentLater(id);
  }

  /** 引き継ぎ元 `id` の日記をまだ待っている増やしがあるか。 */
  private waitsFrom(id: string): boolean {
    return [...this.splits.values()].some((wait) => wait.from === id);
  }

  /** 見回りで、日記のためにオンにしたまま残った引き継ぎ元をオフに戻し直す。ロックの中で呼ぶ。待ちが残っている・時刻の前・会議中なら、まだ戻さない。 */
  private async retryLent(): Promise<void> {
    for (const [id, at] of [...this.lent]) {
      if (this.now() >= at) await this.returnLent(id);
    }
  }

  /** 引き継ぎ元の日記で、待っていた担当 `wait` を起こす。ロックの中で、増やすときと同じ確かめ（名前・枠）をし直す。起こせなければ、リポジトリの記録に残す。 */
  private startWaited(wait: SplitPending, diary: string): Promise<void> {
    return this.locked(async () => {
      const [main, repo] = await this.require(wait.repo);
      if (this.store.all().some((record) => record.repo === repo.name && record.role === wait.name)) throw new DenError("conflict", `「${wait.name}」はもういます`);
      // 日記のためにオンにした引き継ぎ元は、すぐオフに戻すので数えない
      await this.requireRoom(null, undefined, this.lent.keys());
      const brief = wait.brief.trim();
      const prompt = [splitPrompt(wait.name, wait.from_name, diary), ...(brief ? [brief] : [])].join("\n\n");
      await this.startSplit(main, repo, { id: wait.id, role: wait.name, group: wait.group, from: wait.from, fromName: wait.from_name, prompt, diary });
    }).catch(async (error: unknown) => {
      console.error(`split: ${wait.id}: 担当を起こせません:`, error);
      const repo = (await this.options.repos().catch(() => [] as Repo[])).find((row) => row.name === wait.repo);
      if (repo) this.addRepoEvent(repo, `「${wait.name}」を増やせなかった: ${messageOf(error)}`, ["den", "alert"]);
      this.bumpPersonas();
    });
  }

  /** 担当の増やし `key` の、まだ届けていない日記の依頼を捨てる。 */
  private dropSplitAsk(key: string): void {
    this.reviews = this.reviews.filter((row) => !(row.kind === "split" && row.key === key));
  }

  /** 日記のためにオンにした引き継ぎ元 `id` を、`SPLIT_STOP_DELAY` おいてからロックの中でオフに戻す（`returnLent`）。終わりは待たない。 */
  private returnLentLater(id: string): void {
    void this.delayFor(SPLIT_STOP_DELAY)
      .then(() => this.locked(() => this.returnLent(id)))
      .catch((error: unknown) => console.error(`split: ${id}: 日記のためにオンにした引き継ぎ元をオフに戻せません:`, error));
  }

  /**
   * 日記のためにオンにした引き継ぎ元を止める（手でオフにしたフラグは付けない）。ロックの中で呼ぶ。手でオンにした（オンにしたフラグが外れた）か、ひと眠りしてセッションが替わったら止めない。
   * 対応中の issue がある（読めないも）間も止めず、オンにしたフラグを外す。ここまでで、日記のためにオンにしたフラグ（`lent`）も外す。
   * 同じ引き継ぎ元の日記をまだ待っている間と会議中は、フラグを残して止めない（待ちが終わったときと、見回りで、もう一度試す）。
   */
  private async returnLent(id: string): Promise<void> {
    if (!this.lent.has(id) || this.waitsFrom(id) || this.meetingKey !== null) return;
    this.lent.delete(id);
    const record = this.store.get(id);
    if (!record?.meetingQuiet || record.meetingQuiet.sessionId !== record.sessionId) return;
    const repo = (await this.availableRepos()).find((row) => row.name === record.repo);
    const busy = repo ? this.workingOf(repo, new Map()) : new Set<string>();
    if (busy === null || busy.has(record.id)) {
      delete record.meetingQuiet;
      await this.persist(record).catch((error: unknown) => console.error(`split: ${record.id}: オンにしたフラグを外せません:`, error));
      this.addEvent(record, "den", "対応中の issue があるので、日記を書いた後もオンのままにした");
      return;
    }
    try {
      await this.stopRecord(record);
      this.dropNap(record.id);
      this.addEvent(record, "den", "日記を書き終えたのでオフに戻した");
      this.resetAllMerge(record, "オフにしたため");
    } catch (error) {
      this.addEvent(record, "den", `日記を書いた後にオフに戻せなかった: ${messageOf(error)}`, ["den", "alert"]);
    }
  }

  /**
   * `SPLIT_DIARY_WAIT` を過ぎても日記の届かない増やしをやめる。ロックの中（見回り）で呼ぶ。引き継ぎ元の記録に残す。
   * 日記のためにオンにしたまま残った引き継ぎ元（やめた増やしの分も、前に戻せなかった分も）は、ここでオフに戻し直す（`retryLent`）。
   */
  private async expireSplits(): Promise<void> {
    const now = this.now();
    for (const wait of [...this.splits.values()]) {
      if (now - wait.asked_at < SPLIT_DIARY_WAIT) continue;
      this.splits.delete(wait.id);
      this.dropSplitAsk(wait.id);
      const source = this.store.get(wait.from);
      if (source) this.addEvent(source, "den", `「${wait.name}」に渡す日記が ${SPLIT_DIARY_WAIT / 60_000} 分で届かなかったので、増やすのをやめた`, ["den", "alert"]);
      this.bumpPersonas();
      // 待ちが残っていなければ、すぐ（見回りの retryLent で）オフに戻す
      if (this.lent.has(wait.from) && !this.waitsFrom(wait.from)) this.lent.set(wait.from, now);
    }
    await this.retryLent();
  }

  /**
   * 今のひと眠りのきっかけの時刻。直近の利用者の入力が /den:oyasumi ならその入力の時刻（残っている声かけより優先する）、
   * そうでなく den の声かけが生きていれば届けた時刻。時刻が分からなければ null。どちらでもなければ `"none"`（ひと眠りは受け付けない）。
   */
  private async napTrigger(record: PersonaRecord, repo: Repo): Promise<number | null | "none"> {
    if (!record.sessionId) return "none";
    const input = await findLastUserInput(transcriptPath(this.profile(record).dir, repo.path, record.sessionId));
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
    return this.locked(async () => {
      const [record, repo] = await this.resolve(id);
      // セッションが替わっていたら、日記を外さずに断る（今のセッションの日記には触らない）
      sameSession(record, session);
      try {
        return await this.napOn(record, repo, text);
      } catch (error) {
        // 新しいセッションに替えた後の失敗（前のセッションを止められないなど）でも、これより前の日記は使わないので害はない
        delete record.diary;
        record.diaryAfter = this.now();
        await this.persist(record).catch((saveError: unknown) => console.error(`handoffs: ${record.id}: 保存した日記を削除したことを保存できません:`, saveError));
        throw error;
      }
    });
  }

  /** `oyasumi` の内容（ロックの中で呼ぶ）。 */
  private async napOn(record: PersonaRecord, repo: Repo, text: string | undefined): Promise<PersonaStatus> {
    if (text !== undefined && !text.trim()) throw new DenError("invalid", "引き継ぎが空です");
    if (!record.sessionId || !record.jobId) throw new DenError("invalid", "まだセッションがありません。ひと眠りではなく turn_on でオンにしてください");
    // 書き込み・指示の文・読む許可で同じ絶対パスを使う
    const { file, body, canonFile } = await this.napDiary(record, repo, text);
    const group = record.role === null ? repo.group : record.group;
    const profile = this.profileOfGroup(group);
    const memoryDir = await this.memoryDir(repo, profile);
    const diary = isSupport(repo) ? await supportDiary(repo.path, canonFile, file, body, memoryDir) : file;
    const supportOptions = await this.supportStart(repo, profile, memoryDir);
    if (await ensureTrusted(profile.config, repo.path)) this.addEvent(record, "den", TRUSTED);
    await mkdir(this.options.logDir, { recursive: true, mode: 0o700 });
    await this.trimLog(record.id);

    // 枠は数えない。前のセッションをすぐ止めるので、オンラインの数は変わらない
    const previous = { sessionId: record.sessionId, jobId: record.jobId, group: record.group };
    // 前のセッションの記録（リンクと始めた時刻）。止める前に、前のバックグラウンドセッションの bridge のセッションを読む
    // 始めた時刻は記録のもの。記録になければトランスクリプトの最初の時刻
    const [bridge, startedAt] = await Promise.all([
      this.readBridgeId(previous.jobId, this.profile(record).dir),
      record.sessionAt ?? readFirstTimestamp(transcriptPath(this.profile(record).dir, repo.path, previous.sessionId)),
    ]);
    const previousUrl = sessionUrl(bridge);
    // 指示の文（md の書き損じで作れなければ投げる）は、接続中にする前に作る
    // サポートには指示をシステムプロンプトで渡し、チャットはあいさつから始める
    const prompts = isSupport(repo)
      ? { appendSystemPrompt: supportWakePrompt(diary, previousUrl, supportDenCommand(this.options.support?.denCommands)), prompt: SUPPORT_MORNING }
      : { prompt: oyasumiPrompt(diary, previousUrl) };
    // 前のセッションも同じデバッグログにハートビートを書くので、新しいセッションに替えて前のセッションを止めるまでは、起動の終わりとみなさない
    this.napping.add(record.id);
    this.markStarting(record.id);
    let started = false;
    try {
      const job = await this.claude.start({
        cwd: repo.path,
        name: sessionName(repo, record.role),
        debugFile: this.logPath(record.id),
        ...prompts,
        // 確認を求める設定でも、その回の日記だけは止まらずに読めるように
        allowedTools: [diaryReadRule(diary), ...DEN_ALLOWED],
        configDir: profile.configDir,
        memoryDir,
        ...(await this.sharedRead(repo)),
        ...supportOptions,
        // 人格のメニューで選んだモデルは、新しいセッションにだけ渡す
        ...(record.model ? { model: record.model } : {}),
      });
      // セッションが見えるまでは、記録のバックグラウンドセッションとプロファイルを前のままにする（失敗したら、前のセッションを記録に残す）
      let sessionId: string;
      try {
        sessionId = await this.waitForSession(job, profile);
      } catch (error) {
        await this.napStartFailed(record, job, profile, error);
        throw error;
      }
      record.jobId = job;
      record.group = group;
      record.sessionId = sessionId;
      record.sessionAt = this.now();
      record.transcript = freshMark(record.sessionId);
      started = true;
      // 前のセッションに頼んだひと眠りは、まだ届けていなければ捨てる。届けた依頼も、保存した日記も終わり
      this.dropNap(record.id);
      delete record.napDelivered;
      delete record.napDeliveredAt;
      // 「ひと眠り（全員）」で取っておいた依頼も、新しいセッションには頼まない（会議でオンにしたまま眠ったときなど）
      delete record.napHeld;
      delete record.diary;
      delete record.diaryAfter;
      this.addEvent(record, "den", `ひと眠りした（前のセッション ${previous.sessionId.slice(0, 8)}）`, IMPORTANT, this.now(), previousUrl);
      if (group !== previous.group) this.addEvent(record, "den", `プロファイルを ${groupLabel(previous.group)} から ${groupLabel(group)} に移した`);
      this.resetAllMerge(record, "ひと眠りのため");
      await this.persist(record);

      // 新しいセッションを保存したら、前のセッションは den の記録から外れるので、止められなくても前のセッションの記録に残す
      try {
        await this.stopJob(previous.group, previous.jobId);
      } finally {
        try {
          this.events.addSession(record.id, { session_id: previous.sessionId, url: previousUrl, started_at: startedAt, ended_at: this.now() });
        } catch (error) {
          // 記録を残せなくても、ひと眠りは済ませる
          console.error(`sessions: ${record.id}: 前のセッションを記録できません:`, error);
        }
      }
    } finally {
      this.napping.delete(record.id);
      // 新しいセッションに替えたら、ここから後のハートビートで起動の終わりを見る。替えられなければ接続中にしない
      if (!started) this.starting.delete(record.id);
      else if (this.starting.has(record.id)) this.starting.set(record.id, this.now());
    }
    return this.status(record.id);
  }

  /**
   * ひと眠りで起動したバックグラウンドセッション `job` を確かめられなかったとき。記録に残す（`den` と `alert`）。
   * セッションが見えないまま時間切れ（`SessionTimeout`）なら、起動したバックグラウンドセッションを止める。見えないバックグラウンドセッションは `claude agents` で pid を引けないので、プロセスが消えるのは待たない。
   * ほかの理由（`claude agents` の一時の失敗など）なら、バックグラウンドセッションは止めずに理由を残す。
   */
  private async napStartFailed(record: PersonaRecord, job: string, profile: Profile, error: unknown): Promise<void> {
    if (!(error instanceof SessionTimeout)) {
      this.addEvent(record, "den", `ひと眠りの新しいセッションを確かめられなかった（起動したバックグラウンドセッション ${job} は停止していない）: ${messageOf(error)}`, ["den", "alert"]);
      return;
    }
    const stopped = await this.claude.stop(job, profile.configDir).then(
      () => true,
      (stopError: unknown) => {
        console.error(`nap: ${record.id}: 起動したバックグラウンドセッション ${job} を止められません:`, stopError);
        return false;
      },
    );
    const command = `${profile.configDir ? `CLAUDE_CONFIG_DIR=${profile.configDir} ` : ""}claude stop ${job}`;
    const result = stopped ? `起動したバックグラウンドセッション ${job} は停止した` : `起動したバックグラウンドセッション ${job} を停止できなかった。${command} で停止してください`;
    this.addEvent(record, "den", `ひと眠りの新しいセッションが見えないままタイムアウトした（${result}）`, ["den", "alert"]);
  }

  /**
   * 担当を増やす。`group` を省略したら、リポジトリの既定のプロファイルで増やす。null は既定のプロファイル。
   * `from`（引き継ぎ元。同じリポジトリのメインか担当の id。メインは `owner/repo` も）が null なら、まっさらな状態ですぐ起こし、人格の状態を返す。
   * `from` があれば、連絡係で引き継ぎ元に日記を頼み（オフラインならオンにする）、日記を待つ形（`SplitWait`）をすぐ返す。担当は、日記が届いてから起こす（`splitDiary`）。
   * 引き継ぎ元のプロファイルは問わない。日記を待っている名前も、もういる名前として断る。
   */
  split(repoName: string, name: string, brief: string, from: null, group?: string | null): Promise<PersonaStatus>;
  split(repoName: string, name: string, brief: string, from: string, group?: string | null): Promise<SplitWait>;
  split(repoName: string, name: string, brief: string, from: string | null, group?: string | null): Promise<PersonaStatus | SplitWait>;
  split(repoName: string, name: string, brief: string, from: string | null, group?: string | null): Promise<PersonaStatus | SplitWait> {
    return this.locked(async () => {
      const role = name.trim();
      if (!role) throw new DenError("invalid", "担当の名前を入れてください");
      if ([...role].length > MAX_ROLE_LENGTH) throw new DenError("invalid", `担当の名前は ${MAX_ROLE_LENGTH} 文字までです`);
      if (role.startsWith("-") || /\p{Cc}/u.test(role)) throw new DenError("invalid", "担当の名前に使えない文字があります");
      const [main, repo] = await this.require(repoName);
      if (isSupport(repo)) throw new DenError("invalid", "サポートは分けられません");
      if (main.role !== null) throw new DenError("invalid", `メインの id を指定してください: ${repoName}`);
      const chosen = group === undefined ? repo.group : group;
      if (!(await this.groups()).includes(chosen)) throw new DenError("invalid", `選べないプロファイルです: ${chosen}`);
      if (this.store.all().some((record) => record.repo === repo.name && record.role === role) || [...this.splits.values()].some((wait) => wait.repo === repo.name && wait.name === role)) {
        throw new DenError("conflict", `「${role}」はもういます`);
      }
      if (from === null) {
        await this.requireRoom(null);
        const prompt = brief.trim() || undefined;
        return this.startSplit(main, repo, { id: `${repo.name}--${randomSuffix()}`, role, group: chosen, from: null, fromName: null, prompt, diary: null });
      }

      if (!this.options.liaison) throw new DenError("unavailable", "連絡係を起動しない設定（DEN_LIAISON=false）なので、引き継ぎ元に日記を頼めません");
      const [source, sourceRepo] = await this.resolve(from);
      if (sourceRepo.name !== repo.name) throw new DenError("invalid", "引き継ぎ元は、同じリポジトリのメインか担当です");
      const sourceName = sessionName(sourceRepo, source.role);
      if (!source.sessionId) throw new DenError("invalid", `${sourceName} はまだ起動していないので、日記を頼めません`);
      const entries = this.records(await this.availableRepos());
      const known = { entries, byJob: await this.agentsOf(entries.map(([record]) => record)) };
      const { pid, state } = await this.liveState(source, known.byJob);
      if (state === "error") throw new DenError("conflict", `${sourceName} はエラーなので、日記を頼めません`);
      // 枠は、増やす担当の分を今見る（日記のためにオンにする引き継ぎ元は、会議と同じく枠を超えてよい。書き終えたらオフに戻すので数えない）
      await this.requireRoom(null, known, this.lent.keys());
      // 接続中（手でオンにした直後など）の引き継ぎ元は起こし直さず、オンラインになってから依頼を届ける
      if (pid === null && state === "offline") {
        const last = await this.lastActive(source, sourceRepo);
        await this.turnOnRecord(source, sourceRepo, known, true);
        // 日記のためにオンにしていた間の動きで、自動復帰の順位を上げない（会議でオンにしたフラグと同じ）
        source.meetingQuiet = { sessionId: source.sessionId!, last };
        await this.persist(source).catch((error: unknown) => console.error(`split: ${source.id}: 日記のためにオンにしたフラグを保存できません:`, error));
        this.addEvent(source, "den", "日記を頼むためにオンにした");
        // 日記を受け取るか、やめるまではオフに戻さない
        this.lent.set(source.id, Infinity);
      }
      const id = `${repo.name}--${randomSuffix()}`;
      const wait: SplitPending = { id, repo: repo.name, name: role, group: chosen, from: source.id, from_name: sourceName, asked_at: this.now(), brief };
      this.splits.set(id, wait);
      this.reviews.push({ kind: "split", persona: source.id, key: id, text: splitAskText(role, id) });
      this.reviewRev++;
      this.addEvent(source, "den", `「${role}」を増やすため、日記を頼んだ`);
      this.changes.notify();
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
    const profile = profileOf(this.options.claudeDir, this.options.claudeConfig, start.group);
    const trusted = await ensureTrusted(profile.config, repo.path);
    const debugFile = this.logPath(id);
    await mkdir(this.options.logDir, { recursive: true, mode: 0o700 });
    const memoryDir = await this.memoryDir(repo, profile);
    this.markStarting(id);
    let job: string, sessionId: string;
    try {
      job = await this.claude.start({
        cwd: repo.path,
        name: sessionName(repo, role),
        debugFile,
        prompt: start.prompt,
        allowedTools: [...(start.diary ? [diaryReadRule(start.diary)] : []), ...DEN_ALLOWED],
        configDir: profile.configDir,
        memoryDir,
        ...(await this.sharedRead(repo)),
      });
      sessionId = await this.waitForSession(job, profile);
    } catch (error) {
      this.starting.delete(id); // 記録のない id を接続中に残さない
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
    if (trusted) this.addEvent(record, "den", TRUSTED);
    this.addEvent(record, "den", start.fromName ? `${start.fromName} の日記から始めた` : "まっさらな状態で始めた");
    this.addRepoEvent(repo, `「${role}」を増やした`, IMPORTANT);
    await this.persist(record);
    return this.status(id);
  }

  /** オフラインの担当を den の記録から消す。Claude のセッションとトランスクリプトには触らない。日記は、設定の次のコミットの後に消す（`pruneRemoved`）。 */
  retire(id: string): Promise<{ id: string; retired: true }> {
    return this.locked(async () => {
      const [record, repo] = await this.require(id);
      if (record.role === null) throw new DenError("invalid", "メインはおいとまできません");
      const pid = this.processOf(record, await this.agentsOf([record]));
      const state = this.stateOf(record.id, pid, await readHeartbeat(this.logPath(record.id)));
      if (state !== "offline") throw new DenError("conflict", `「${record.role}」はオフラインではありません。先にオフにしてください`);

      this.store.delete(record.id);
      // 記録は消さない（同じ id で増やし直したら、続きとして並べる。90 日で消える）。読み取り位置だけ消す
      this.events.putMark(record.id, null);
      // コンソールに送るために覚えた書き換え（書き足したタイトル）も消す
      this.events.forgetEdits(record.id);
      this.backoff.delete(record.id);
      const main = this.store.get(record.repo);
      // 並びをメインの並びの末尾に移し、issue 単位のマージ権もメインへ移す。den.db に書けなくても、おいとまは済ませる（一覧にいない人格の受け持ちは list_work に載せない）
      let moved: number[] = [];
      try {
        moved = main ? this.working.movePersona(repo.fullName, record.id, main.id) : [];
        const cleared = main ? 0 : this.working.clearPersona(record.id);
        if (moved.length > 0 || cleared > 0) this.workState.touch(repo.fullName);
      } catch (error) {
        console.error(`working: ${record.id}: キューを移せません:`, error);
      }
      if (main) for (const number of moved) this.moveMerge(record, main, number, "おいとました");
      // マージ権の記録は消さずに none にしてリビジョンを進める。同じ id で増やし直した担当の rev が、開いているコンソールの持つ rev より小さくならないように
      if (this.merges.has(record.id)) this.putMerge(record.id, { mode: "none", issues: [] });
      // 答えを待つ質問と承認は取り下げ、連絡はメインに付け替えて残し、まだ届けていない答えは捨てる（同じ id で増やし直した担当には届けない）。den.db に書けなくても、おいとまは済ませる
      this.reviews = this.reviews.filter((row) => !(row.kind === "answer" && row.persona === record.id));
      // まだ届けていない、指摘を替えたお知らせは、メインに付け替える（直しを担当に送るのは残った人格に任せる）。メインがいなければ捨てる
      this.reviews = this.reviews.flatMap((row) => (row.kind === "finding" && row.persona === record.id ? (main ? [{ ...row, persona: main.id }] : []) : [row]));
      try {
        this.findingNotices.movePersona(record.id, main ? main.id : null);
      } catch (error) {
        console.error(`findings: ${record.id}: 指摘のお知らせを付け替えられません:`, error);
      }
      try {
        if (this.questions.retirePersona(record.id, RETIRED_REASON, this.now(), main ? main.id : null) > 0) this.bumpQuestions(repo);
      } catch (error) {
        console.error(`questions: ${record.id}: 質問を取り下げられません:`, error);
      }
      this.addRepoEvent(repo, `「${record.role}」がおいとました`);
      if (moved.length > 0) {
        // 移した PR（#723）は「PR #n」。種類を読めなければ issue として書く
        const kindOf = (n: number): QueueKind => {
          try {
            return this.working.owner(repo.fullName, n)?.kind ?? "issue";
          } catch {
            return "issue";
          }
        };
        this.addRepoEvent(repo, `「${record.role}」のキューの ${moved.map((n) => itemLabel(n, kindOf(n))).join("、")} を ${plainName(repo, null)} のキューに移した`);
      }
      await this.store.save();
      return { id: record.id, retired: true as const };
    });
  }

  /**
   * 自動復帰の対象の人格のプロセスがなければオンにする。失敗したら間隔を倍にして再試行する。90 日より古い記録と要約を消す。
   * トランスクリプトを読んだ後、足したメッセージの記録に要約の行を作り、要約のないメッセージの要約をロックの外で作り始める（終わりは待たない）。
   * 人格が issue と PR を変えうるコマンド（`gh pr …`・`git push` など）を使っていたら、ロックの外でそのリポジトリを問い合わせ直し、終わるまで待つ。
   * 同じリポジトリは 1 回にまとめ、コマンドの結果の時刻の `REFRESH_MARGIN` 前より後に（フックなどで）問い合わせ始めていたら問い合わせない。
   * 人格がほかのセッションから PR（URL か `#<番号>`）のあるメッセージを受けていたら、同じく問い合わせ直す（受けた時刻の `REFRESH_MARGIN` 前より後に問い合わせ始めていたら問い合わせない）。
   */
  async tick(): Promise<void> {
    const meeting = await this.meetingTick();
    const { refreshes, openMeeting } = await this.tickLocked(meeting);
    // トランスクリプトを読み終えたので、取っておいたマージされたお知らせを、連絡係に読み直させる（#1037-f）
    this.ticksRead++;
    if (this.reviews.some((row) => row.kind === "merged" || row.kind === "opened" || row.kind === "pushed")) this.changes.notify();
    // 期日の来た会議は、自動のひと眠りの条件が初めてそろった見回りで開く。終わりは待たない
    // 開けなければ（ほかで開いていた conflict のほか）、代わりに自動のひと眠りを頼む（開けないまま、ひと眠りが止まり続けないように）
    if (openMeeting) {
      this.meetingRun = this.openMeeting().then(
        () => undefined,
        async (error: unknown) => {
          console.error("meeting: 会議を開けません:", error);
          if (error instanceof DenError && error.code === "conflict") return;
          await this.askNapsNow().catch((napError: unknown) => console.error("nap:", napError));
        },
      );
    }
    this.options.liaison?.ensure().catch((error) => console.error("liaison:", error));
    // 速報は、トランスクリプトを読み終えた後に見る（遅れて入る記録を取り込んでから区切る）。材料づくりは長くかかりうるので、終わりは待たない
    this.reportRun ??= this.reportTick()
      .catch((error: unknown) => console.error("report:", error))
      .finally(() => {
        this.reportRun = null;
      });
    // カスタムのレポーター（#1062）。スクリプトと Haiku を待つので、終わりは待たない
    // 定義の追加・変更は、盤で目立たせ（important）、定義の中身を入力の欄に載せる。速報の材料にも入れる（📝 レポートが危ないスクリプトに気付けるように）
    // 回したこと・速報を残したこと・失敗は、速報そのものの記録と同じく材料に入れない（report）
    const reporters = this.options.reporters;
    if (reporters) {
      this.reportersRun ??= reporters
        .tick(
          ({ text, level, input }) =>
            level === "change"
              ? this.addSharedEvent(null, "den", text, ["den", "important"], this.now(), null, input === undefined ? {} : { input })
              : this.addSharedEvent(null, "den", text, level === "alert" ? ["den", REPORT_TAG, "alert"] : ["den", REPORT_TAG]),
          ({ reporter, file, point }) => this.addReportNotice(`カスタムのレポーター「${reporter}」`, file, point),
        )
        .catch((error: unknown) => console.error("reporters:", error))
        .finally(() => {
          this.reportersRun = null;
        });
    }
    // Claude のサインインの期限（#1407）。`claude auth status` を待つので、終わりは待たない
    if (this.now() - this.loginCheckedAt >= LOGIN_CHECK_MS) {
      this.loginCheckedAt = this.now();
      this.loginRun ??= this.loginTick()
        .catch((error: unknown) => console.error("login:", error))
        .finally(() => {
          this.loginRun = null;
        });
    }
    this.finishToolsLearning();
    // 設定のコミット（git と push）はロックの外で、待たずに走らせる。できなくても見回りは止めない
    this.commitCanon().catch((error) => console.error("canon:", error));
    // 共有のメモリの項目を足した・消したら、各リポジトリの MEMORY.md の行をそろえる。待たない
    void this.syncShared();
    this.options.messages?.digestPending(() => this.tickNames).catch((error) => console.error("messages:", error));
    // 結果の行はフックの後に書かれることがあるので、結果の時刻の少し前から後に問い合わせ始めていれば重ねない
    const due = [...refreshes.values()].filter(({ repo, since }) => (this.workPolledAt.get(repo.fullName.toLowerCase()) ?? -Infinity) < since);
    await Promise.all(due.map(({ repo }) => this.pollRepo(repo).catch((error) => console.error("work:", error))));
  }

  /**
   * 問い合わせ直すリポジトリ（短縮名ごとに、この時刻より後に問い合わせ始めていれば重ねない時刻 `since` の一番遅いもの）と、会議を開くか（`openMeeting`）を返す。
   * `meeting` は見回りの頭で見た会議の様子（`meetingTick`）。会議中なら自動のひと眠りを頼まず、期日が来ていれば、ひと眠りを頼む代わりに会議を開く。
   */
  private tickLocked(meeting: "running" | "due" | null): Promise<{ refreshes: Map<string, { repo: Repo; since: number }>; openMeeting: boolean }> {
    const refreshes = new Map<string, { repo: Repo; since: number }>();
    const refresh = (repo: Repo, since: number) => {
      const before = refreshes.get(repo.name);
      if (!before || before.since < since) refreshes.set(repo.name, { repo, since });
    };
    return this.locked(async () => {
      const rev = this.personasRev; // この見回りの間に一覧のリビジョンを増やしたら、ハッシュの違いでは重ねて増やさない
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
        this.questions.prune(this.now() - EVENTS_RETAIN_MS);
      } catch (error) {
        console.error("questions:", error);
      }
      await this.expireSplits().catch((error: unknown) => console.error("split:", error));
      const entries = this.records(await this.availableRepos());
      this.tickNames = personaNames(entries);
      const byJob = await this.agentsOf(entries.map(([record]) => record));
      await this.noteClaudeVersion(entries, byJob);
      const keep = await this.caffeinatedIds(entries);
      for (const id of this.backoff.keys()) {
        if (!keep.has(id)) this.backoff.delete(id);
      }
      // オンラインの人格のトランスクリプトの追記分だけを読む
      const directory = this.directory(entries, byJob);
      const repos = await this.options.repos();
      // claude の立て直しを待つ人格。待つかどうかは見回りごとに 1 回だけ決める（待ちを過ぎたら、マージ権を戻し、自動でオンにする）
      const awaiting = new Set<string>();
      for (const [record] of entries) {
        if (keep.has(record.id) && this.processOf(record, byJob) === null && this.awaitingRespawn(record)) awaiting.add(record.id);
      }
      for (const [record] of entries) {
        // 自分で止まった・落ちた人格の「すべて」のマージ権を戻す。立て直しを待つ間は残す。オンにしている途中はロックで待つので、ここには来ない
        if (this.processOf(record, byJob) !== null || awaiting.has(record.id)) continue;
        if (this.resetAllMerge(record, "オフラインになったため")) this.bumpPersonas();
      }
      this.noteOffline(entries, byJob, awaiting);
      await this.readOnline(entries, byJob, directory, repos, refresh);
      // 頼めなくても、自動復帰などの後の処理は続ける
      // 対応中の控えは、ひと眠りの依頼と設定のコミットの頃合いで使い回す
      const working: WorkingCache = new Map();
      const openMeeting = await this.askNaps(entries, byJob, working, meeting).catch((error: unknown) => {
        console.error("nap:", error);
        return false;
      });
      // 会議中と、会議を開く見回りでは、手が止まったお知らせを送らない
      if (meeting === null && !openMeeting) await this.askStalls(entries, byJob, working).catch((error: unknown) => console.error("stall:", error));
      // その日のコミットが済み、push も残っていなければ判定しない
      const today = localDay(this.now());
      if (this.options.canon && !(this.canonDay === today && !this.canonPush)) {
        const settled = await this.napsSettled(entries, byJob, working).catch((error: unknown) => {
          console.error("canon:", error);
          return false;
        });
        this.napsDone = { day: today, settled };
      }
      for (const [record, repo] of entries) {
        if (!keep.has(record.id) || this.processOf(record, byJob) !== null) continue;
        if (awaiting.has(record.id)) continue;
        const waiting = this.backoff.get(record.id);
        if (waiting && waiting.next > this.now()) continue;
        try {
          await this.turnOnRecord(record, repo, undefined, false, true); // 記録が変われば中で保存する
          this.addEvent(record, "den", "コーヒーを飲みました");
          this.backoff.delete(record.id);
        } catch (error) {
          const delay = waiting ? Math.min(waiting.delay * 2, MAX_BACKOFF) : MIN_BACKOFF;
          this.backoff.set(record.id, { next: this.now() + delay, delay });
          this.addEvent(record, "den", `自動でオンにできなかった: ${messageOf(error)}`, ["den", "alert"]);
        } finally {
          // オンにしに行ったら、できなくても（途中で何かを変えたかもしれない）一覧のリビジョンを増やす
          this.bumpPersonas();
        }
      }
      this.noteOnline(entries, byJob);
      // マージ権を戻す・トランスクリプトを読む・自動でオンにするの後に作る（この見回りの変化を、次の見回りで重ねて数えない）
      await this.checkTickKey(entries, byJob, keep, directory, rev);
      return { refreshes, openMeeting };
    }, false); // 一覧のリビジョンは、状態が変わったときとオンにしに行ったときだけ増やす
  }

  /**
   * 自動のひと眠り。オンラインの人格のうち、今のセッションを始めた日から日をまたぎ、最終活動（再開した時刻も数える。`napLast`）から `NAP_IDLE_MS` たち、対応中の issue がない人格に、連絡係でひと眠りを頼む。ロックの中から呼ぶ。
   * 同じセッションには 1 日に 1 回だけ頼む（ひと眠りしないまま次の日をまたいだら、もう一度頼む）。連絡係を持たない den では頼まない。
   * 会議中（`meeting` が `running`）は頼まない。会議の期日が来ていれば（`due`）頼まずに、条件のそろった人格がいれば true を返す（会議を開き、ひと眠りは会議の後にする）。
   */
  private async askNaps(entries: Array<[PersonaRecord, Repo]>, byJob: Map<string, Agent>, working: WorkingCache, meeting: "running" | "due" | null = null): Promise<boolean> {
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
        record.sessionAt = (await readFirstTimestamp(transcriptPath(this.profile(record).dir, repo.path, record.sessionId))) ?? now;
        dirty = true;
      }
      // 安い確かめを先にする。今日もう頼んだ人格は、ハートビートと対応中を読まない（プロセスがなければ依頼は捨てる）
      if (record.napAsked?.sessionId === record.sessionId && record.napAsked.day === today) {
        if (this.processOf(record, byJob) === null) this.dropNap(record.id);
        continue;
      }
      const wait = await this.napWait(record, repo, byJob, working, today);
      // オフラインの人格への依頼は捨てる
      if (wait.wait === "offline") this.dropNap(record.id);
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
      await this.store.save();
    } catch (error) {
      // 覚えられなければ頼まない（den を起動し直したときに重ねて頼まない）
      console.error("nap: 頼んだことを保存できません:", error);
      for (const { record, before } of asked) record.napAsked = before;
      return wanted;
    }
    for (const { record } of asked) {
      if (!this.reviews.some((row) => row.kind === "nap" && row.persona === record.id)) {
        this.reviews.push({ kind: "nap", persona: record.id, key: null, text: NAP_TEXT });
        this.reviewRev++;
      }
    }
    if (asked.length > 0) this.changes.notify();
    return wanted;
  }

  /** 見回りを待たずに、自動のひと眠りを頼む（期日の来た会議を開けなかったとき）。会議の期日は見ない。 */
  private askNapsNow(): Promise<void> {
    return this.locked(async () => {
      const entries = this.records(await this.availableRepos());
      const byJob = await this.agentsOf(entries.map(([record]) => record));
      await this.askNaps(entries, byJob, new Map(), null);
    }, false);
  }

  /**
   * 人格が、その日の自動のひと眠りを待っているか。`waits` は、オンライン（接続中でない）で、今のセッションを前の日までに始め、対応中の issue がなく、最終活動を読める。`last` は、最終活動と今のセッションを再開した時刻の遅いほう（`napLast`）。
   * `offline` はプロセスがないかオフライン、`skip` はそのほか（セッションがない、今日始めた、接続中、対応中の issue がある、対応中を読めない、最終活動を読めない）。
   * 最終活動を読めない人格には頼まないので、待たない。
   * 自動のひと眠りの依頼（`askNaps`）と、設定のコミットの頃合い（`napsSettled`）で同じ判定を使う。`working` は見回りの中で使い回す対応中の控え。
   */
  private async napWait(record: PersonaRecord, repo: Repo, byJob: Map<string, Agent>, working: WorkingCache, today: string): Promise<{ wait: "waits"; last: number } | { wait: "offline" | "skip" }> {
    if (!record.sessionId) return { wait: "skip" };
    if (this.processOf(record, byJob) === null) return { wait: "offline" };
    // 安い確かめを先にする。ハートビート、対応中、最終活動は、まだ候補のときだけ読む
    if (record.sessionAt === undefined || localDay(record.sessionAt) === today) return { wait: "skip" };
    const { state } = await this.liveState(record, byJob);
    if (state === "offline") return { wait: "offline" };
    if (state === "starting") return { wait: "skip" };
    const busy = this.workingOf(repo, working);
    if (busy === null || busy.has(record.id)) return { wait: "skip" };
    const last = await this.napLast(record, repo);
    return last === null ? { wait: "skip" } : { wait: "waits", last };
  }

  /** 自動のひと眠りで見る最終活動。最終活動（`lastActive`）と、今のセッションを再開した時刻の遅いほう。最終活動を読めなければ null。 */
  private async napLast(record: PersonaRecord, repo: Repo): Promise<number | null> {
    const last = await this.lastActive(record, repo);
    if (last === null) return null;
    const resumed = record.resumed?.sessionId === record.sessionId ? record.resumed.at : null;
    return resumed === null ? last : Math.max(last, resumed);
  }

  /**
   * 手を止めたままの人格に、連絡係で手が止まったお知らせ（`STALL_TEXT`）を送る（#1249）。条件は `stallDue`。ロックの中から呼ぶ。
   * 一度送ると決めたら（`stallNoticed`）、同じセッションにお知らせ以外の入力が入るまで重ねない。連絡係を持たない den と、会議中は送らない。
   */
  private async askStalls(entries: Array<[PersonaRecord, Repo]>, byJob: Map<string, Agent>, working: WorkingCache): Promise<void> {
    if (!this.options.liaison || this.meetingKey !== null) return;
    const now = this.now();
    let dirty = false;
    const asked: PersonaRecord[] = [];
    for (const [record, repo] of entries) {
      const sessionId = record.sessionId;
      if (!sessionId || this.processOf(record, byJob) === null) continue;
      const noticed = record.stallNoticed;
      if (noticed !== undefined) {
        if (noticed.sessionId === sessionId && !(await this.inputSince(record, repo, noticed.at))) continue;
        delete record.stallNoticed;
        // まだ届けていない分も外す（印なしで後から届くと、届くたびに重ねて送ることになる）
        this.reviews = this.reviews.filter((row) => !(row.kind === "stall" && row.persona === record.id));
        dirty = true;
      }
      if ([...this.reviews, ...this.delivering].some((row) => row.kind === "stall" && row.persona === record.id)) continue;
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
    for (const record of asked) {
      this.reviews.push({ kind: "stall", persona: record.id, key: record.sessionId, text: STALL_TEXT });
      this.reviewRev++;
    }
    if (asked.length > 0) this.changes.notify();
  }

  /**
   * 人格の手が止まっているか。ひと眠りの最中でなく、ほかのお知らせを届ける前で、答えを待つ質問・承認・連絡がなく、対応中の issue か返事をしていない依頼（`hasUnrepliedRequest`）があり、
   * オンライン（接続中・エラーでない）で、ターンを終えて最終活動（`napLast`）と最後にお知らせを渡した時刻（`noticeHandedAt`）から `STALL_IDLE_MS` たっている。
   * 自動のひと眠りの通知を届けたセッションは、通知の後に入力が入るまで送らない（眠りに向かっている最中とみなす）。
   * 利用者の入力も最終活動に入るので、利用者の最後の入力から `STALL_IDLE_MS` たっていなければ、そろわない。
   * ターンの途中（ツールの結果を待っている）なら、止まっていても、お知らせはターンを終えるまで読まれないので、送らない。
   * ターンを終えていても、バックグラウンドの作業の終わりの知らせを待っている（`readBackgroundWaiting`）なら送らない。
   * 見回りの負荷を抑えるため、トランスクリプトは、対応中の issue か返事をしていない依頼があるときだけ読む。
   */
  private async stallDue(record: PersonaRecord, repo: Repo, byJob: Map<string, Agent>, working: WorkingCache, now: number): Promise<boolean> {
    const sessionId = record.sessionId;
    if (!sessionId || this.napping.has(record.id)) return false;
    // ほかのお知らせ（ひと眠りの通知、質問の答えなど）がこれから届くなら、それで動き出すので送らない
    if ([...this.reviews, ...this.delivering].some((row) => row.kind !== "stall" && row.persona === record.id)) return false;
    try {
      if (this.questions.list([record.id], true).length > 0) return false;
      if (!this.workingOf(repo, working)?.has(record.id) && !this.events.hasUnrepliedRequest(record.id, record.sessionAt ?? 0)) return false;
    } catch (error) {
      console.error(`stall: ${record.id}: 質問かメッセージを読めません:`, error);
      return false;
    }
    const { state } = await this.liveState(record, byJob);
    if (state === "offline" || state === "starting" || state === "error") return false;
    const last = await this.napLast(record, repo);
    if (last === null || now - Math.max(last, this.noticeHandedAt.get(record.id) ?? -Infinity) < STALL_IDLE_MS) return false;
    const transcript = transcriptPath(this.profile(record).dir, repo.path, sessionId);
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
    const input = await findLastUserInput(transcriptPath(this.profile(record).dir, repo.path, record.sessionId));
    return input !== null && input.at !== null && input.at > at && !input.text.includes(notice);
  }

  /** 届ける前に捨てた、手が止まったお知らせの印（`stallNoticed`）を外して保存する。次の見回りで、条件がそろえばもう一度送る。お知らせを待たせないよう、終わりは待たない。 */
  private saveStalls(dropped: Array<{ record: PersonaRecord; key: string | null }>): Promise<void> {
    return this.locked(async () => {
      for (const { record, key } of dropped) if (record.stallNoticed?.sessionId === key) delete record.stallNoticed;
      await this.store.save();
    }, false).catch((error) => console.error("stall: 捨てたことを保存できません:", error));
  }

  /**
   * 人格たちのその日のひと眠りが済んだか。自動のひと眠りを待つ人格（`napWait`）がいなければ済んだとする。
   * 連絡係を持たない den（自動のひと眠りを頼まない）と、`CANON_DEADLINE_HOUR` 時を過ぎたら待たない。ロックの中で、`askNaps` の後に呼ぶ。
   */
  private async napsSettled(entries: Array<[PersonaRecord, Repo]>, byJob: Map<string, Agent>, working: WorkingCache): Promise<boolean> {
    const now = this.now();
    if (!this.options.liaison || new Date(now).getHours() >= CANON_DEADLINE_HOUR) return true;
    const today = localDay(now);
    for (const [record, repo] of entries) {
      if ((await this.napWait(record, repo, byJob, working, today)).wait === "waits") return false;
    }
    return true;
  }

  /**
   * 設定（`~/.config/den/`）を 1 日に 1 回コミットする。その日まだコミットしておらず、最後の見回りで人格たちのひと眠りが済んでいたら、
   * 決まったファイルだけをコミットし（変わりがなければしない）、リモートがあれば push する。コミットが通ればその日は済んだとし、push に失敗したら push だけを 1 時間おいてやり直す。
   * 起動して最初の機会には、コミットの頃合いでなくても push を 1 回試す（前の den が push し損ねたコミットを送る）。ただし、送った記録に送り直す時刻があれば、その時刻まで待つ。
   * 送るのを止めていれば（`Canon.sync`。`setCanonSync`）、コミットはしても push しない。
   * 最後にコミットした日は、起動して初めて見るときに git の den のコミットの件名（`den: <YYYY-MM-DD>`）の日付から読む（起動し直しても同じ日に重ねない）。読めなかったら、コミットに失敗したのと同じく 1 時間おいてやり直す。
   * 走っている間に呼んだら、走っているものを返す（重ねない）。
   */
  commitCanon(): Promise<void> {
    const canon = this.options.canon;
    if (!canon || (!this.napsDone?.settled && !this.canonPush)) return Promise.resolve();
    this.canonRun ??= this.runCanon(canon).finally(() => {
      this.canonRun = null;
    });
    return this.canonRun;
  }

  /**
   * 設定のつなぎ先（`remote`）と、gh の今のアカウント（`account`。つなぐ先の名前を示すのに使う。読めなければ null）と、
   * つなぎ先の GitHub のリポジトリの今の公開範囲（`visibility`。読むたびに GitHub から取る。読めなければ null）と、送った様子（`push`。つないでいなければ null）。
   * `dir` は設定の手元の場所（ホームの下なら `~/…`。コンソールの「保存とバックアップ」の画面に出す）。設定がない den では `unavailable`。
   */
  async canonRemote(): Promise<{ dir: string; remote: CanonRemote | null; sync: boolean | null; account: string | null; visibility: CanonVisibility | null; push: CanonPushState | null }> {
    const canon = this.requireCanon();
    const dir = tilde(canon.dir, this.options.home);
    // gh の問い合わせ（account と visibility）は重ねて待つ。remote を待つ間に account が失敗しても、受け手のない失敗にしない
    const account = canon.account();
    account.catch(() => undefined);
    // 送るか（ON/OFF）を読めなければ null にし、ほかのフィールドは返す
    const readSync = canon.sync().catch((error: unknown) => {
      console.error("canon: push するか（ON/OFF）を読めません:", error);
      return null;
    });
    const [remote, sync] = await Promise.all([canon.remote(), readSync]);
    if (!remote) return { dir, remote, sync, account: await account, visibility: null, push: null };
    const [accountName, visibility, push] = await Promise.all([account, canon.visibility(remote), this.canonPushState(canon, remote, sync)]);
    return { dir, remote, sync, account: accountName, visibility, push };
  }

  /**
   * つなぎ先 `remote` に設定を送った様子（`CanonPushState`）。止めている（`sync` が false）間は、送っていないコミットがあれば（送れなかった失敗があっても）`paused`。
   * 今のコミットか記録を読めなければ null（ログに出す）。
   */
  private async canonPushState(canon: Canon, remote: CanonRemote, sync: boolean | null): Promise<CanonPushState | null> {
    try {
      const [head, record] = await Promise.all([canon.head(), canon.pushRecord(remote)]);
      // 今のコミットまで送れていれば、後の push の失敗は送り直し待ちにしない。止めていれば、送り直し待ちの失敗があっても paused
      const state: CanonPushState["state"] = !head
        ? "no_commits"
        : record?.commit === head
          ? "pushed"
          : sync === false
            ? "paused"
            : record !== null && record.error !== null
              ? "pending"
              : "unsent";
      const pending = state === "pending";
      return { state, pushed_at: record?.at ?? null, error: pending ? record!.error : null, retry_at: pending ? record!.retry_at : null };
    } catch (error) {
      console.error("canon: push のステータスを読めません:", error);
      return null;
    }
  }

  /**
   * 起動して初めて push を考えるときに、記録の送り直す時刻（前の den が送れなかった）を `pushRetryAt` に戻す。表示の時刻と同じに送り直す。
   * 記録を読めなければ戻さない（すぐ送り直す）。
   */
  private async restorePushRetry(canon: Canon): Promise<void> {
    this.pushRestored = true;
    try {
      const remote = await canon.remote();
      const record = remote ? await canon.pushRecord(remote) : null;
      if (record && record.error !== null && record.retry_at !== null && this.pushRetryAt === null) this.pushRetryAt = record.retry_at;
    } catch (error) {
      console.error("canon: リトライする時刻を読めません:", error);
    }
  }

  /** push に失敗した。失敗した時刻から 1 時間おいてやり直す（git push の失敗なら、`Canon.push` が記録に書いた送り直す時刻）。 */
  private pushFailed(error: unknown): void {
    this.pushRestored = true;
    this.canonPush = true;
    this.pushRetryAt = error instanceof CanonPushError ? error.retryAt : this.now() + CANON_RETRY_MS;
  }

  /** 設定を最初のリモートに push する（`Canon.push`）。送れた時刻と送り直す時刻は den の時計で決める。 */
  private pushCanon(canon: Canon): Promise<string | null> {
    return canon.push(() => this.now(), CANON_RETRY_MS);
  }

  /** push が済んだ（つなぎ先かコミットがなく、送らなかったも含む）。 */
  private pushDone(): void {
    this.pushRestored = true;
    this.canonPush = false;
    this.pushRetryAt = null;
  }

  /**
   * つなぎ先を外した後の片付け。送り直し待ちと、送った記録（`.git/den-push.json`）を消す（同じ名前で作り直したリポジトリに古い記録を当てない）。
   * 記録を消せなくてもログに出すだけ（外すのは済んでいる。つなぐときにも消す）。
   */
  private async forgetCanonPush(canon: Canon): Promise<void> {
    this.pushRestored = true;
    this.pushRetryAt = null;
    await canon.forgetPush().catch((error: unknown) => console.error("canon: push のステータスを消せません:", error));
  }

  /**
   * 設定を GitHub のリポジトリ `fullName` につなぎ（なければ `visibility` で作る。`Canon.connect`）、送っていれば（`sync`）すぐ push を試す（送れた様子は `canonRemote` の `push`）。
   * ほかのつなぎ先から替えられるのは、送るのを止めているときだけ（送っていれば `conflict`）。止めていれば push しない（再開したら送る）。
   * push できなくてもつないだままにし、`push_error` に理由を返して、1 時間おいてやり直す。まだコミットがなければ push せず、次のコミットの後に push する。
   * 設定のコミットと push が走っていれば、終わるのを待ってから始める（重ねない）。
   */
  async connectCanon(fullName: string, visibility: unknown): Promise<CanonConnected & { sync: boolean; pushed: boolean; push_error: string | null }> {
    const canon = this.requireCanon();
    return this.exclusiveCanon(async () => {
      const sync = await canon.sync();
      const connected = await canon.connect(fullName, visibility, !sync);
      // 付け替えたら、前のつなぎ先の送り直し待ちを当てない
      if (connected.replaced) this.pushRetryAt = null;
      if (!sync) return { ...connected, sync, pushed: false, push_error: null };
      return { ...connected, sync, ...(await this.pushNow(canon)) };
    });
  }

  /** すぐ push を試す（つないだとき、再開したとき）。送れなくても投げず、`push_error` に理由を返して 1 時間おいてやり直す。 */
  private async pushNow(canon: Canon): Promise<{ pushed: boolean; push_error: string | null }> {
    try {
      const remote = await this.pushCanon(canon);
      this.pushDone();
      if (remote) console.log(`canon: ${remote} に push しました`);
      return { pushed: remote !== null, push_error: null };
    } catch (error) {
      this.pushFailed(error);
      console.error("canon:", error);
      return { pushed: false, push_error: messageOf(error) };
    }
  }

  /**
   * 設定を GitHub に送るのを、つなぎ先を残したまま止める（`sync` が false）・再開する（true）。ON/OFF は設定の `.git/config` に書き、den を起動し直しても残る。
   * 止めている間は、コミットの後も push しない。OFF から ON に変わったら、同じつなぎ先へすぐ push を試す（`connectCanon` と同じく、送れなければ `push_error` に理由を返す）。
   * もう ON なら push しない（送り直し待ちの時刻を飛ばさない）。前の ON/OFF を読めなければ、変わったとする。
   * `changed` は ON/OFF が変わったか、`connected` はつなぎ先があるか。つないでいなくても書ける（後でつないだときに効く）。設定のコミットと push と重ねない。
   */
  async setCanonSync(sync: unknown): Promise<{ sync: boolean; changed: boolean; connected: boolean; pushed: boolean; push_error: string | null }> {
    if (typeof sync !== "boolean") throw new DenError("invalid", "sync は true か false です");
    const canon = this.requireCanon();
    return this.exclusiveCanon(async () => {
      const before = await canon.sync().catch((error: unknown) => {
        console.error("canon: push するか（ON/OFF）を読めません:", error);
        return null;
      });
      await canon.setSync(sync);
      const connected = (await canon.remote()) !== null;
      const changed = before !== sync;
      if (changed) console.log(`canon: GitHub への push を${sync ? "再開" : "一時停止"}しました`);
      if (!sync || !changed) return { sync, changed, connected, pushed: false, push_error: null };
      // 止めている間に覚えた送り直す時刻は待たない
      this.pushRetryAt = null;
      return { sync, changed, connected, ...(await this.pushNow(canon)) };
    });
  }

  /** 設定のつなぎ先を外し、外したつなぎ先（`removed`。なければ null）を返す。GitHub のリポジトリは消さない。送り直し待ちは忘れる。 */
  async disconnectCanon(): Promise<{ removed: CanonRemote | null }> {
    const canon = this.requireCanon();
    return this.exclusiveCanon(async () => {
      const removed = await canon.disconnect();
      if (removed) await this.forgetCanonPush(canon);
      return { removed };
    });
  }

  private requireCanon(): Canon {
    if (!this.options.canon) throw new DenError("unavailable", "この den は設定の git を持ちません");
    return this.options.canon;
  }

  /** コンソールの「コマンドフィルター」の画面のツール（`filter-desk.ts`）。持たない den では `unavailable`。 */
  private requireFilters(): FilterDesk {
    if (!this.options.filters) throw new DenError("unavailable", "この den はコマンドフィルターをコンソールから扱いません");
    return this.options.filters;
  }

  /** 標準フィルターの例の一覧と、OFF にした `:id`（`list_filters`）。 */
  listFilters(): ReturnType<FilterDesk["list"]> {
    return this.requireFilters().list();
  }

  /** 標準フィルターを OFF・ON にする（`set_filter_off`）。 */
  setFilterOff(id: unknown, off: unknown): ReturnType<FilterDesk["setOff"]> {
    return this.requireFilters().setOff(id, off);
  }

  /** ログフィルターのコンソールのツールの内容。持たない den では `unavailable`。 */
  private requireLogFilter(): LogFilterDesk {
    if (!this.options.logFilter) throw new DenError("unavailable", "この den はログフィルターをコンソールから扱いません");
    return this.options.logFilter;
  }

  /**
   * ログフィルターの一覧（`list_log_filter`）。切り替えられない行（Bash・SendMessage）と、ツールとスキルの一覧の名前（見つけた順）。
   * `learned_at` はツールとスキルを覚え終えた時刻（den が残したもの）。まだ覚えている間は覚え終える予定の時刻（一覧の表を作ってから 1 日）で、表をまだ作っていなければ null。
   * `learning` はまだ覚えている（覚え終えていない）か。
   */
  listLogFilter(): { tools: LogFilterRow[]; learned_at: number | null; learning: boolean } {
    const desk = this.requireLogFilter();
    const state = this.events.toolsState();
    const learned = state?.learned_at ?? null;
    return {
      tools: desk.rows(this.events.toolNames()),
      learned_at: learned ?? (state === null ? null : state.created_at + TOOLS_QUIET_MS),
      learning: learned === null,
    };
  }

  /** ログフィルターの 1 つの名前を on・off・既定（`default`）にする（`set_log_filter`）。 */
  setLogFilter(name: unknown, choice: unknown): Promise<{ name: string; choice: LogChoice | null }> {
    return this.requireLogFilter().set(name, choice);
  }

  /** カスタムフィルターの例の一覧と作り直しの様子（`get_custom_filter`）。 */
  customFilter(): ReturnType<FilterDesk["custom"]> {
    return this.requireFilters().custom();
  }

  /** カスタムフィルターの例の一覧を書き、裏で作り直す（`save_custom_filter`）。 */
  saveCustomFilter(text: unknown): ReturnType<FilterDesk["save"]> {
    return this.requireFilters().save(text);
  }

  /** 会議の設定と様子（`get_meeting`）。持たない den では `unavailable`。 */
  getMeeting(): Promise<MeetingState> {
    return this.requireMeeting().get();
  }

  /** 会議の頻度を替える（`set_meeting_frequency`）。 */
  setMeetingFrequency(frequency: unknown): Promise<MeetingState> {
    return this.requireMeeting().setFrequency(frequency);
  }

  /** コンソールの − と ＋ で、メモリの容量を 1 つ増やす・減らす（`step_memory_capacity`。#985）。 */
  stepMemoryCapacity(delta: unknown): Promise<MeetingState> {
    return this.requireMeeting().stepCapacity(delta);
  }

  /**
   * 会議で、共有のメモリの項目を 1 つ書く（`write_shared_memory`。#985）。議長のサポートだけが、会議中に呼ぶ。
   * 新しい項目は、項目の数がメモリの容量に達していれば `conflict`（足す代わりに消す項目を `remove_memory` で消してから足す）。コアルールの項目は `conflict`（`propose_core_rule` で案を出す）。
   */
  async writeSharedMemory(id: string, input: SharedInput): Promise<{ name: string; created: boolean; count: number; capacity: number }> {
    if (id !== SUPPORT_ID) throw new DenError("invalid", "共有のメモリを書くのは議長の 🛟 サポートです");
    const shared = this.requireShared();
    const state = await this.requireMeeting().get();
    if (state.running === null) throw new DenError("conflict", "共有のメモリを書けるのは会議中だけです");
    return shared.write(input, state.memory_capacity, this.now());
  }

  /**
   * コアルールの項目の直しの案を出す（`propose_core_rule`。#1101）。議長のサポートだけが呼ぶ。案を置き、利用者への承認をサポートの名前で登録する
   * （同じ項目の承認を待つ前の案があれば、その承認を聞き直す）。利用者がコンソールで承認すると、den が項目を案に入れ替える（`answerQuestion`）。
   * 会議中だけ呼べる（会議中でなければ `conflict`）。項目がなければ `not_found`、コアルールでなければ `conflict`。
   */
  async proposeCoreRule(id: string, input: SharedInput): Promise<{ name: string; question: string }> {
    if (id !== SUPPORT_ID) throw new DenError("invalid", "コアルールの直しの案を出すのは議長の 🛟 サポートです");
    const shared = this.requireShared();
    const state = await this.requireMeeting().get();
    if (state.running === null) throw new DenError("conflict", "コアルールの直しの案を出せるのは会議中だけです");
    const { name, question } = await shared.propose(input, this.now(), async (previous, item) => {
      const waiting = previous !== null && this.questions.waitingNums().includes(previous) ? previous : null;
      return parseQuestionRef((await this.putQuestion(SUPPORT_ID, coreProposalText(item, input), undefined, waiting, undefined, "approval")).question.id);
    });
    return { name, question: `#q${question}` };
  }

  /**
   * 案がなくなったコアルールの直しの案の承認 `num` を、議長のサポートの名前で取り下げる（項目を消した・コアルールから外した）。
   * 答えを待っていなければ何もしない。取り下げられなくてもログに残すだけ（承認しても、案がなければ入れ替わらない）。
   */
  private async withdrawCoreApproval(num: number | null, why: string): Promise<void> {
    if (num === null || !this.questions.waitingNums().includes(num)) return;
    try {
      const [, repo] = await this.resolve(SUPPORT_ID, true);
      this.questionResult(repo, this.questions.withdraw(num, SUPPORT_ID, why, this.now()));
      this.changes.notify();
    } catch (error) {
      console.error(`memory: #q${num} のコアルールの直しの案の承認を取り下げられません:`, error);
    }
  }

  /** 共有のメモリの項目の一覧と、同梱ルールの一覧（`list_shared_memory`）。 */
  listSharedMemory(): Promise<{ items: SharedItem[]; bundled: BundledItem[] }> {
    return this.requireShared().list();
  }

  /** 共有のメモリの 1 項目（`get_shared_memory`）。 */
  getSharedMemory(name: unknown): Promise<SharedDetail> {
    return this.requireShared().get(name);
  }

  /** 共有のメモリの 1 項目を、各リポジトリの `MEMORY.md` の行ごと消す（`delete_shared_memory`）。 */
  async deleteSharedMemory(name: unknown): Promise<{ name: string; lines_removed: number }> {
    const { dropped, ...result } = await this.requireShared().delete(name);
    await this.withdrawCoreApproval(dropped, "直しの案のコアルールの項目が消えた");
    return result;
  }

  /** 速報と日次のまとめと会議の記録の日ごとの一覧（`list_reports`。#1054・#1046）。 */
  listReports(input: { month?: unknown; before?: unknown; limit?: unknown }): Promise<ReportList> {
    return this.requireReports().list(input, this.now());
  }

  /** 速報か日次のまとめか会議の記録の 1 本（`get_report`）。 */
  getReport(name: unknown): Promise<ReportText> {
    return this.requireReports().get(name);
  }

  /**
   * 会議をすぐ開く（`open_meeting`）。始めた日時を書いてホームのリビジョンを上げ、参加者（前の会議から今までに動いていた人格。サポートを除く）を決めて、
   * オフラインの参加者と議長のサポートを枠を超えてオンにし、連絡係で参加者に持ち寄りを、サポートに会議を頼む（`gatherMeeting`）。`get_meeting` と同じ形で返す。
   * 会議中なら `conflict`。会議・連絡係・サポートを持たない den では `unavailable`。
   */
  async openMeeting(): Promise<MeetingState> {
    const meeting = this.requireMeeting();
    if (!this.options.liaison) throw new DenError("unavailable", "連絡係を起動しない設定（DEN_LIAISON=false）なので、会議を開けません");
    if (!this.options.support) throw new DenError("unavailable", "議長のサポートがいないので、会議を開けません");
    const at = this.now();
    const { since } = await meeting.begin(at);
    const key = this.startMeeting(at);
    try {
      await this.gatherMeeting(meeting, since, key);
    } catch (error) {
      // 頼めなければ、会議を開いたままにせず、前に開いた日時も戻す（期日はそのまま）
      await this.closeMeeting(await meeting.abort(since), `会議を開けなかった: ${messageOf(error)}`, ["den", "alert"]);
      throw error;
    }
    return meeting.get();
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
    if (!this.options.liaison) throw new DenError("unavailable", "連絡係を起動しない設定（DEN_LIAISON=false）なので、会議を開けません");
    if (!this.options.support) throw new DenError("unavailable", "議長のサポートがいないので、会議を開けません");
    const list = participants ?? [];
    if (!Array.isArray(list) || !list.every((one) => typeof one === "string")) throw new DenError("invalid", "participants は参加者の人格の id の並びです");
    const ids = [...new Set(list as string[])];
    if (ids.includes(SUPPORT_ID)) throw new DenError("invalid", "議長のサポートは参加者に入れません");
    if (typeof topic !== "string" || topic.trim() === "") throw new DenError("invalid", "topic（相談の中身）が空です");
    if (item !== undefined && item !== null && typeof item !== "string") throw new DenError("invalid", "item は共有のメモリの項目の名前です");
    const known = new Set(this.records(await this.availableRepos()).map(([record]) => record.id));
    const unknown = ids.filter((one) => !known.has(one));
    if (unknown.length > 0) throw new DenError("not_found", `人格 ${unknown.join("・")} はいません`);
    let found: { name: string; title: string } | null = null;
    if (typeof item === "string" && item !== "") {
      found = (await shared.list()).items.find((row) => row.name === item) ?? null;
      if (!found) throw new DenError("not_found", `共有のメモリ ${item} はありません`);
    }
    const at = this.now();
    const { since } = await meeting.begin(at, true);
    const key = this.startMeeting(at);
    let joined: string[];
    try {
      joined = await this.gatherSmallMeeting(meeting, ids, found, topic.trim(), key);
    } catch (error) {
      await this.closeMeeting(await meeting.abort(since), `小さな会議を開けなかった: ${messageOf(error)}`, ["den", "alert"]);
      throw error;
    }
    return { ...(await meeting.get()), participants: joined };
  }

  /**
   * 会議を始めた後の共通の段取り。会議の鍵を `at` にし、ホームのリビジョンを上げる。会議の間は自動のひと眠りを頼まないので、
   * まだ届けていない自動の依頼は捨て（コンソールから頼んだものは残す）、頼んだフラグも外す（会議の後に、条件がそろえばもう一度頼む）。鍵を返す。
   */
  private startMeeting(at: number): string {
    const key = String(at);
    this.meetingKey = key;
    const dropped = this.reviews.filter((row) => row.kind === "nap" && row.key === null).flatMap((row) => this.store.get(row.persona) ?? []);
    this.reviews = this.reviews.filter((row) => !(row.kind === "nap" && row.key === null));
    if (dropped.length > 0) void this.saveNaps(dropped);
    this.bumpPersonas();
    return key;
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
    if (!this.options.reports) {
      this.addSharedEvent(null, "den", `${label}の記録を置けなかった: レポートの置き場所がありません`, ["den", "alert"]);
      return null;
    }
    try {
      const name = await this.options.reports.writeMeeting({ small: ended.small, startedAt, finishedAt: this.now(), text });
      this.addSharedEvent(null, "den", `${label}の記録を置いた（${name}）`, ["den"]);
      return name;
    } catch (error) {
      this.addSharedEvent(null, "den", `${label}の記録を置けなかった: ${messageOf(error)}`, ["den", "alert"]);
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
    if (id !== SUPPORT_ID) throw new DenError("invalid", "メモリのファイルを消すのは議長の 🛟 サポートです");
    const shared = this.requireShared();
    const meeting = this.requireMeeting();
    const state = await meeting.get();
    if (state.running === null) throw new DenError("conflict", "メモリのファイルを消せるのは会議中だけです");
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
    await this.locked(async () => {
      const entries = this.records(await this.availableRepos());
      const chair = entries.find(([record]) => record.id === SUPPORT_ID);
      if (!chair) throw new DenError("unavailable", "議長のサポートがいません");
      const known = { entries, byJob: await this.agentsOf(entries.map(([record]) => record)) };
      // 初めての会議は、MEETING_FIRST_SPAN 前から動いていた人格を呼ぶ
      const from = since ?? this.now() - MEETING_FIRST_SPAN;
      const candidates: Array<[PersonaRecord, Repo, number | null]> = [];
      for (const [record, repo] of entries) {
        if (isSupport(repo) || !record.sessionId) continue;
        const last = await this.lastActive(record, repo);
        if (last !== null && last >= from) candidates.push([record, repo, last]);
      }
      const members: Array<[PersonaRecord, Repo, number | null]> = [...candidates, [chair[0], chair[1], await this.lastActive(chair[0], chair[1])]];
      const { joined, turnedOn } = await this.joinMeeting(members, known);
      await meeting.setParticipants(
        joined.map(([record]) => record.id),
        turnedOn,
      );
      const chairName = sessionName(chair[1], null);
      for (const [record] of joined) this.reviews.push({ kind: "meeting", persona: record.id, key, text: meetingAskText(chairName) });
      const names = joined.map(([record, repo]) => `${sessionName(repo, record.role)}（${record.id}）`);
      this.reviews.push({ kind: "meeting", persona: SUPPORT_ID, key, text: meetingChairText(names, since, await this.memoryUsage(meeting)) });
      this.reviewRev++;
      this.addSharedEvent(null, "den", joined.length > 0 ? `会議を開いた（参加者 ${joined.length}）` : "会議を開いた（参加者なし）", ["den"]);
    });
    this.changes.notify();
  }

  /**
   * 小さな会議（#1107）の参加者 `ids` に、議題で困る場面を頼む。ロックの中で、オフラインの参加者をオンにし（枠は見ない）、連絡係の依頼を積む。
   * 議長のサポートは相談の途中で開くので、オンにせず、依頼も積まない。オンにできなかった参加者は外し（記録に残す）、呼んだのに 1 人も残らなければ投げる
   * （参加者を呼ばない会議は、そのまま開く）。依頼を送った参加者の id を返す。`item` は議題の項目（決めていなければ null）。
   */
  private async gatherSmallMeeting(meeting: Meeting, ids: readonly string[], item: { name: string; title: string } | null, topic: string, key: string): Promise<string[]> {
    const joinedIds = await this.locked(async () => {
      const entries = this.records(await this.availableRepos());
      const chair = entries.find(([record]) => record.id === SUPPORT_ID);
      if (!chair) throw new DenError("unavailable", "議長のサポートがいません");
      const known = { entries, byJob: await this.agentsOf(entries.map(([record]) => record)) };
      const members: Array<[PersonaRecord, Repo, number | null]> = [];
      for (const [record, repo] of entries) if (ids.includes(record.id)) members.push([record, repo, await this.lastActive(record, repo)]);
      const { joined, turnedOn } = await this.joinMeeting(members, known);
      if (ids.length > 0 && joined.length === 0) throw new DenError("unavailable", "参加者をオンにできませんでした");
      await meeting.setParticipants(
        joined.map(([record]) => record.id),
        turnedOn,
      );
      const text = meetingSmallAskText(sessionName(chair[1], null), item, topic);
      for (const [record] of joined) this.reviews.push({ kind: "meeting", persona: record.id, key, text });
      this.reviewRev++;
      const parts = [joined.length > 0 ? `参加者 ${joined.length}` : "参加者なし", ...(item ? [`議題 ${item.name}`] : [])];
      this.addSharedEvent(null, "den", `小さな会議を開いた（${parts.join("・")}）`, ["den"]);
      return joined.map(([record]) => record.id);
    });
    this.changes.notify();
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
      if (this.processOf(record, known.byJob) === null) {
        try {
          await this.turnOnRecord(record, repo, known, true);
          // 会議でオンにしていた間の動きで、自動復帰の順位を上げない
          if (record.sessionId) {
            record.meetingQuiet = { sessionId: record.sessionId, last };
            await this.persist(record).catch((error: unknown) => console.error(`meeting: ${record.id}: 会議でオンにしたフラグを保存できません:`, error));
          }
          turnedOn.push(record.id);
          this.addEvent(record, "den", "会議のためにオンにした");
        } catch (error) {
          this.addEvent(record, "den", `会議のためにオンにできなかった: ${messageOf(error)}`, ["den", "alert"]);
          if (record.id !== SUPPORT_ID) continue;
        }
      }
      if (record.id !== SUPPORT_ID) joined.push([record, repo]);
    }
    return { joined, turnedOn };
  }

  /**
   * 会議を閉じた後の片付け。まだ届けていない会議の依頼を捨て、全体の記録に `text` を残し、ホームのリビジョンを上げ、共有のメモリの行をそろえる。
   * 会議のためにオンにした人格は、`MEETING_STOP_DELAY` おいてから（サポート自身が `finish_meeting` を呼ぶので、応答が届くように）オフに戻す。
   */
  private async closeMeeting(ended: MeetingEnded, text: string, tags: string[]): Promise<void> {
    this.meetingKey = null;
    this.reviews = this.reviews.filter((row) => row.kind !== "meeting");
    this.addSharedEvent(null, "den", text, tags);
    this.bumpPersonas();
    void this.syncShared();
    if (ended.turnedOn.length === 0) return;
    this.meetingStop = this.delayFor(MEETING_STOP_DELAY)
      .then(() => this.stopMeetingPersonas(ended.turnedOn))
      .catch((error) => console.error("meeting: 会議のためにオンにした人格をオフに戻せません:", error));
  }

  /**
   * 会議のためにオンにした人格を止める（手でオフにしたフラグは付けない）。止められなかった人格は記録に残す。
   * 対応中の issue がある人格（対応中を読めない人格も）は止めず、会議でオンにしたフラグを外す（作業の動きは自動復帰の順位に数える）。
   */
  private stopMeetingPersonas(ids: readonly string[]): Promise<void> {
    return this.locked(async () => {
      const entries = this.records(await this.availableRepos());
      const working: WorkingCache = new Map();
      for (const id of ids) {
        const entry = entries.find(([record]) => record.id === id);
        const record = entry?.[0] ?? this.store.get(id);
        if (!record) continue;
        // 会議中に手でオンにした（作業を頼んだも）か、セッションが替わった（ひと眠りした）人格は止めない
        if (!record.meetingQuiet || record.meetingQuiet.sessionId !== record.sessionId) continue;
        const busy = entry ? this.workingOf(entry[1], working) : new Set<string>();
        if (busy === null || busy.has(record.id)) {
          delete record.meetingQuiet;
          await this.persist(record).catch((error: unknown) => console.error(`meeting: ${record.id}: 会議でオンにしたフラグを外せません:`, error));
          this.addEvent(record, "den", "対応中の issue があるので、会議の後もオンのままにした");
          continue;
        }
        try {
          await this.stopRecord(record);
          this.dropNap(record.id);
          this.addEvent(record, "den", "会議が終わったのでオフに戻した");
          this.resetAllMerge(record, "オフにしたため");
        } catch (error) {
          this.addEvent(record, "den", `会議の後にオフに戻せなかった: ${messageOf(error)}`, ["den", "alert"]);
        }
      }
    });
  }

  /**
   * 見回りの頭で、会議の様子を見る。会議中なら `running`（`MEETING_TIMEOUT` を過ぎていれば閉じる）、期日が来ていれば `due`（連絡係とサポートを持つ den だけ）、ほかは null。
   * 読めなければ null（自動のひと眠りは止めない）。
   */
  private async meetingTick(): Promise<"running" | "due" | null> {
    const meeting = this.options.meeting;
    if (!meeting) return null;
    try {
      const state = await meeting.get();
      if (state.running !== null) {
        if (this.now() - state.running.started_at < MEETING_TIMEOUT) {
          this.meetingKey = String(state.running.started_at);
          return "running";
        }
        const ended = await meeting.finish(null);
        await this.closeMeeting(ended, `${meetingLabel(ended)}が ${MEETING_TIMEOUT / 3_600_000} 時間で終わらなかったので閉じた`, ["den", "alert"]);
        return null;
      }
      // 会議中でないと読めても、鍵は外さない（読んだ後に open_meeting が開いたかもしれない。鍵を外すのは閉じたときだけ）
      if (!this.options.liaison || !this.options.support) return null;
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
    const meeting = this.options.meeting;
    if (!meeting) return false;
    try {
      if ((await meeting.get()).running === null) return false;
      this.records(await this.availableRepos());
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
  private async reportTick(): Promise<void> {
    const reporter = this.options.report;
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
        this.addSharedEvent(null, "den", `${label}ができた`, ["den", REPORT_TAG]);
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
    this.addSharedEvent(null, "den", `${jobLabel(next.job)}を頼んだ`, ["den", REPORT_TAG]);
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
    this.addSharedEvent(null, "den", `${jobLabel({ kind: "daily", day })}を、次の日の速報が済むまでに書けなかったのであきらめた。その日の速報は reports/ に残る`, ["den", REPORT_TAG, "alert"]);
  }

  /**
   * 急ぎの速報（#1071）の要点を、利用者への連絡（`notice`）としてサポートの名前で登録する。速報の書き手は人格ではなく、den 全体の受け持ちはサポートなので。
   * 速報 1 本の段は `<書き手>の急ぎの速報（reports/<ファイル名>）: <要点>`（要点は伏せる）。
   * 書き手（📝 レポート、カスタムのレポーターは名前ごと）につき、答えを待つ連絡は 1 件にする。急ぎが続いて利用者が片付ける前に次の急ぎが来たら、新しく登録せず、
   * その連絡の文の後ろに空行をはさんで今回の段を足す（前の要点を消さない。聞き直しと同じく、新しい位置に移る）。
   * 文全体は質問の文の上限に収める。超えるなら古い段から落とし、今回の段だけでも超えるなら後ろから切る（レポーターの名前が長ければ要点は省かれる）。
   * サポートを持たない den では、連絡を出せないのでログにだけ出す。
   */
  private addReportNotice(writer: string, file: string, point: string): void {
    const head = `${writer}の急ぎの速報（reports/`;
    const support = this.supportRepo();
    if (!support) {
      console.error(`report: サポートのいない den なので、${head}${file}）を連絡に出せません: ${point}`);
      return;
    }
    try {
      const waiting = this.questions.list([SUPPORT_ID], true).find((question) => question.kind === "notice" && question.text.startsWith(head));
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
        ? this.questions.update(parseQuestionRef(waiting.id), SUPPORT_ID, text, [], null, this.now(), "notice")
        : this.questions.ask(SUPPORT_ID, text, [], null, this.now(), "notice");
      // 追記でも知らせる。文は今回の段だけ
      this.pushQuestion(support, null, row, added);
      this.questionResult(support, row);
    } catch (error) {
      console.error(`report: ${head}${file}）を連絡に出せません:`, error);
    }
  }

  /**
   * Claude のサインインの期限（#1407）。既定のプロファイルと、`repos.json` に出てくるプロファイル（ディレクトリがあるもの）ごとに `claude auth status` を読む。
   * 期限が 3 日を切ったか切れていたら、どのプロファイルがいつ切れるかを、サポートの名前のアカウントの通知（`account`）で知らせる（Web Push でも届き、押すと「サインイン」の画面を開く）。
   * 同じプロファイルは、同じ期限のうちは段階（もうすぐ切れる・切れた）ごとに 1 回だけ（利用者が片付けても重ねない）。
   * もうすぐ切れると知らせた後に切れたら、答えを待つ前の通知を取り下げて、もう 1 回知らせる。
   * 期限が知らせたときと変わるか、知らせなくてよくなれば入り直したとみなし、答えを待つ通知を取り下げて記録を消してから、新しい期限で決め直す。
   * 読めなかったプロファイルは何もしない。通知を登録できなければ（サポートを持たない den ではログにだけ出す）記録せず、次の見回りでやり直す。
   * 1 つのプロファイルで投げても、残りのプロファイルは読む。
   */
  private async loginTick(): Promise<void> {
    for (const group of await this.groups()) await this.checkLogin(group);
  }

  /** プロファイル `group` のサインインの期限を読み、知らせるか片付ける（`loginTick` の 1 つ分）。投げない。 */
  private async checkLogin(group: string | null): Promise<void> {
    const profile = this.profileOfGroup(group);
    try {
      if (group !== null && !(await this.dirExists(profile.dir))) return;
      const status = parseLoginStatus(await this.claude.authStatus(profile.configDir));
      if (status === null) return;
      let known = this.loginNotices.get(profile.dir);
      const now = this.now();
      const stage = loginStage(status, now);
      // 期限が知らせたときと違うか、知らせなくてよくなったら入り直したとみなし、古い通知を片付けてから段階を決め直す
      // （入り直しても新しい期限が近いことがあるので、段階だけでは見分けない。期限を返さないサインインもあるので、期限だけでも見分けない）
      if (known !== null && (known.expiresAt !== status.expiresAt || stage === null)) {
        this.loginNotices.drop(profile.dir);
        this.withdrawLoginNotice(known.question, "入り直した");
        known = null;
      }
      if (stage === null) return;
      // 同じ期限では、もうすぐ切れるから切れたに変わったときだけ知らせ直す
      if (known?.stage === stage || known?.stage === "expired") return;
      const question = this.addLoginNotice(profile, stage, status.expiresAt, now);
      if (question === null) return;
      if (known !== null) this.withdrawLoginNotice(known.question, "サインインが切れたので知らせ直した");
      this.loginNotices.set(profile.dir, stage, status.expiresAt, question, now);
    } catch (error) {
      console.error(`login: ${profile.dir} のサインインの期限を見られません:`, error);
    }
  }

  /** コンソールからサインインし直したプロファイル（ディレクトリ `dir`）の期限を、見回りを待たずに読み直す。 */
  private async recheckLogin(dir: string): Promise<void> {
    for (const group of await this.groups()) if (this.profileOfGroup(group).dir === dir) return this.checkLogin(group);
  }

  /** Claude のサインインの期限を、アカウントの通知で知らせる。登録した通知の番号を返す（サポートのいない den と、登録できなかったときは null）。 */
  private addLoginNotice(profile: Profile, stage: LoginStage, expiresAt: number | null, now: number): number | null {
    const where = tilde(profile.dir, this.options.home);
    const when = stage === "expired" || expiresAt === null ? "切れました" : ` ${localTime(expiresAt)} に切れます`;
    const text = `Claude のサインイン（${where}）が${when}。`;
    const support = this.supportRepo();
    if (!support) {
      console.error(`login: サポートのいない den なので、通知に出せません: ${text}`);
      return null;
    }
    try {
      const row = this.questions.ask(SUPPORT_ID, text, [], null, now, "account");
      this.pushQuestion(support, null, row, text, signinUrl(where));
      this.questionResult(support, row);
      this.changes.notify();
      return parseQuestionRef(row.id);
    } catch (error) {
      console.error(`login: ${where} のサインインの期限を通知に出せません:`, error);
      return null;
    }
  }

  /**
   * コンソールの「サインイン」の画面の様子（`get_signin`）。`profile` はプロファイルのディレクトリ（`~/.claude-xxx`）。
   * サインインの様子（始めていなければ `idle`）と、知らせている期限の段階（`stage`。もうすぐ切れる・切れた。知らせていなければ null）とその期限を返す。
   */
  async getSignin(profile: unknown): Promise<SigninResult> {
    const found = await this.profileNamed(profile);
    return this.signinResult(found, this.signins.view(found.dir));
  }

  /**
   * 設定の「アカウント」の画面に出す、den が見張るプロファイル（既定と、`repos.json` で使うプロファイルのうちディレクトリのあるもの）の一覧（`list_signins`）。
   * プロファイルごとに `claude auth status` を読み、使うリポジトリの数、サインインの期限とその段階、使っている Claude のアカウントを返す。読めなかったプロファイルは null を返す。
   */
  async listSignins(): Promise<{ profiles: SigninProfile[] }> {
    const repos = await this.options.repos();
    const now = this.now();
    const rows = await Promise.all(
      groupsOf(repos).map(async (group): Promise<SigninProfile | null> => {
        const profile = this.profileOfGroup(group);
        const unreadable = (error: unknown) => {
          console.error(`login: ${profile.dir} のサインインの様子を読めません:`, error);
          return null;
        };
        // ディレクトリがあるか分からないときは、そのプロファイルだけ読めないことにする
        const exists = group === null ? true : await this.dirExists(profile.dir).catch(unreadable);
        if (exists === false) return null;
        const result = exists === null ? null : await this.claude.authStatus(profile.configDir).catch(unreadable);
        const status = result && parseLoginStatus(result);
        return {
          profile: tilde(profile.dir, this.options.home),
          repos: repos.filter((repo) => repo.group === group).length,
          logged_in: status?.loggedIn ?? null,
          expires_at: status?.expiresAt ?? null,
          stage: status ? loginStage(status, now) : null,
          account: result ? parseLoginAccount(result) : null,
        };
      }),
    );
    return { profiles: rows.filter((row): row is SigninProfile => row !== null) };
  }

  /** サインインし直すのを始める（`start_signin`）。`claude auth login` を走らせ、承認の画面のアドレスは待たずに返す（`get_signin` で読む）。 */
  async startSignin(profile: unknown): Promise<SigninResult> {
    const found = await this.profileNamed(profile);
    return this.signinResult(found, await this.signins.start(found.dir, found.configDir));
  }

  /** 画面に貼り付けた、承認の後のコードを `claude` に渡す（`send_signin_code`）。コードの形のものだけを受ける。 */
  async sendSigninCode(profile: unknown, code: unknown): Promise<SigninResult> {
    const found = await this.profileNamed(profile);
    return this.signinResult(found, this.signins.sendCode(found.dir, code));
  }

  /** den の受け口（`GET /signin/callback`）に届いた `code` と `state` を、`claude` の localhost の受け口へ回す。回したプロファイル（`~/.claude-xxx`）を返す。 */
  async signinCallback(code: unknown, state: unknown): Promise<string> {
    return tilde(await this.signins.callback(code, state), this.options.home);
  }

  private signinResult(profile: Profile, view: SigninView | null): SigninResult {
    const notice = this.loginNotices.get(profile.dir);
    return {
      profile: tilde(profile.dir, this.options.home),
      ...(view ?? { state: "idle", url: null, local_url: null, expires_at: null, error: null }),
      stage: notice?.stage ?? null,
      stage_expires_at: notice?.expiresAt ?? null,
    };
  }

  /** プロファイルのディレクトリ（`~/.claude-xxx` か絶対パス）から、den の知っているプロファイル（既定と、repos.json に出てくるものでディレクトリのあるもの）。知らなければ `not_found`。 */
  private async profileNamed(value: unknown): Promise<Profile> {
    if (typeof value !== "string" || value === "") throw new DenError("invalid", "profile はプロファイルのディレクトリ（~/.claude-xxx）です");
    for (const group of await this.groups()) {
      const profile = this.profileOfGroup(group);
      if (value !== profile.dir && value !== tilde(profile.dir, this.options.home)) continue;
      if (group !== null && !(await this.dirExists(profile.dir))) break;
      return profile;
    }
    throw new DenError("not_found", `知らないプロファイルです: ${value}`);
  }

  /** サインインの期限の通知を、理由 `why` を付けて取り下げる。答えを待っていなければ（利用者が片付けた）何もしない。 */
  private withdrawLoginNotice(num: number, why: string): void {
    const support = this.supportRepo();
    if (!support || !this.questions.waitingNums().includes(num)) return;
    try {
      this.questionResult(support, this.questions.withdraw(num, SUPPORT_ID, why, this.now()));
      this.changes.notify();
    } catch (error) {
      console.error(`login: #q${num} を取り下げられません:`, error);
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
    else this.addSharedEvent(null, "den", line, ["den", REPORT_TAG, "alert"]);
    if (daily) {
      // 同じ日の失敗が続く間は、最初に失敗したときの速報の受け持つ日を持ち続ける
      if (this.dailyFailed?.day !== job.day) this.dailyFailed = { day: job.day, cursorDay: this.options.report?.cursor?.day ?? job.day };
      this.dailyRetryAt = this.now() + REPORT_RETRY_MS;
    } else this.reportFailing = true;
  }

  /**
   * 速報の返事を読むトランスクリプト。人格の一覧の人格の今のセッションと、`since` から後に替えた前のセッションのもの。
   * ロックの外で呼ぶので、人格の一覧は読むだけにする。
   */
  private async reportTranscripts(since: number): Promise<{ personas: MaterialPersona[]; transcripts: Array<{ path: string; persona: string }> }> {
    const byName = new Map((await this.availableRepos()).map((repo) => [repo.name, repo]));
    const personas: MaterialPersona[] = [];
    const transcripts: Array<{ path: string; persona: string }> = [];
    for (const record of this.store.all()) {
      const repo = byName.get(record.repo);
      if (!repo) continue;
      personas.push({ id: record.id, name: sessionName(repo, record.role), repo: repo.fullName || null, path: repo.path });
      const path = (sessionId: string) => transcriptPath(this.profile(record).dir, repo.path, sessionId);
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

  private requireMeeting(): Meeting {
    if (!this.options.meeting) throw new DenError("unavailable", "この den は会議を持ちません");
    return this.options.meeting;
  }

  private requireReports(): ReportShelf {
    if (!this.options.reports) throw new DenError("unavailable", "この den はレポートの置き場所を持ちません");
    return this.options.reports;
  }

  private requireShared(): SharedMemory {
    if (!this.shared) throw new DenError("unavailable", "この den はメモリの置き場所を持ちません");
    return this.shared;
  }

  /** 設定のコミットと push（`canonRun`）と重ねずに `work` を走らせる。走っている間は `canonRun` に載せ、見回りのコミットを待たせる。 */
  private async exclusiveCanon<T>(work: () => Promise<T>): Promise<T> {
    while (this.canonRun) await this.canonRun.catch(() => undefined);
    const run = work();
    const done: Promise<void> = run.then(
      () => undefined,
      () => undefined,
    ).finally(() => {
      if (this.canonRun === done) this.canonRun = null;
    });
    this.canonRun = done;
    return run;
  }

  private async runCanon(canon: Canon): Promise<void> {
    const now = this.now();
    const today = localDay(now);
    // 判定はその日のものだけを使う（日をまたいだ直後に、前の日の判定でコミットしない）
    if (this.napsDone?.settled && this.napsDone.day === today && !(this.commitRetryAt !== null && now < this.commitRetryAt)) {
      try {
        if (this.canonDay === undefined) this.canonDay = await canon.lastCommitDay();
        if (this.canonDay !== today) {
          const result = await canon.commit(canonPersonas(this.store.all()), `${CANON_MESSAGE_PREFIX}${today}`);
          this.canonDay = today;
          this.canonPush = true;
          if (result.committed) console.log(`canon: ${canon.dir} をコミットしました`);
          // コミットに入れてから消す（消したことは次のコミットに入り、git の履歴から戻せる）。消せなくても、コミットは済んだとする
          await this.pruneRemoved().catch((error: unknown) => console.error("canon: 削除したリポジトリのメモリと日記を消せません:", error));
        }
        this.commitRetryAt = null;
      } catch (error) {
        this.commitRetryAt = now + CANON_RETRY_MS;
        throw error;
      }
    }
    if (!this.pushRestored) await this.restorePushRetry(canon);
    if (!this.canonPush || (this.pushRetryAt !== null && now < this.pushRetryAt)) return;
    try {
      // 送るのを止めていれば、push は済んだことにする（再開したときにすぐ送る）。読めなければ push の失敗と同じく 1 時間おいてやり直す
      if (!(await canon.sync())) {
        this.pushDone();
        return;
      }
      const remote = await this.pushCanon(canon);
      this.pushDone();
      if (remote) console.log(`canon: ${remote} に push しました`);
    } catch (error) {
      this.pushFailed(error);
      throw error;
    }
  }

  /**
   * 設定のコミットの直後に、外したものを消す。`repos.json` に書かれていない短縮名のメモリの場所（`<memoryRoot>/<短縮名>/`）と、
   * 人格の記録にいないか、`repos.json` に書かれていないリポジトリの人格の日記（設定の `handoffs/<id>.md` と、手元の日時付きのもの）。人格の記録は残す。
   * 次のときは何も消さない: den の読む `repos.json` が設定の場所（`<設定のディレクトリ>/repos.json`）でない、`repos.json` の短縮名を言い切れない（`listedNames` が null）、
   * セッションを持つ人格が 1 つもない（設定から戻す途中で、人格の記録がまだ揃っていない）。
   */
  private async pruneRemoved(): Promise<void> {
    const file = this.options.reposFile;
    const canon = this.options.canon;
    if (!file || !canon || resolve(file.file) !== resolve(join(canon.dir, "repos.json"))) return;
    const names = await file.listedNames();
    if (!names) return;
    const records = this.store.all();
    if (!records.some((record) => record.sessionId)) return;
    if (this.options.memoryRoot) {
      const removed = await pruneMemory(resolve(this.options.memoryRoot), names);
      if (removed.length > 0) console.log(`memory: 一覧から削除したリポジトリのメモリを消しました: ${removed.join("、")}`);
    }
    // サポートはリポジトリに属さないので、repos.json になくても日記を残す
    const ids = new Set(records.filter((record) => names.has(record.repo) || record.repo === SUPPORT_ID).map((record) => record.id));
    const removed = [...(await canon.pruneHandoffs(ids)), ...(await pruneLocalHandoffs(resolve(this.options.handoffDir), ids))];
    if (removed.length > 0) console.log(`handoffs: 削除した人格の日記を ${removed.length} 本消しました`);
  }

  /**
   * 自動のひと眠りの条件（今のセッションを始めた日から日をまたいだ、最終活動（`napLast`）から `NAP_IDLE_MS` たった、対応中の issue がない）がそろったか。
   * `working` は、リポジトリごとに 1 回だけ読む対応中の控え（`workingOf`）。対応中を読めなければ、そろっていないとする。
   */
  private async napDue(record: PersonaRecord, repo: Repo, working: WorkingCache, now: number): Promise<boolean> {
    if (!record.sessionId) return false;
    if (localDay(record.sessionAt ?? now) === localDay(now)) return false;
    const last = await this.napLast(record, repo);
    if (last === null || now - last < NAP_IDLE_MS) return false;
    const busy = this.workingOf(repo, working);
    return busy !== null && !busy.has(record.id);
  }

  /** リポジトリの、対応中の issue を持つ人格の id。`cache` に控え、リポジトリごとに 1 回だけ読む。den.db を読めなければ null。 */
  private workingOf(repo: Repo, cache: WorkingCache): Set<string> | null {
    const held = cache.get(repo.fullName);
    if (held !== undefined) return held;
    let set: Set<string> | null;
    try {
      set = new Set(this.working.of(repo.fullName).flatMap((row) => (row.working_at === null ? [] : [row.persona])));
    } catch (error) {
      console.error(`nap: ${repo.fullName}: 対応中を読めません:`, error);
      set = null;
    }
    cache.set(repo.fullName, set);
    return set;
  }

  /** まだ届けていない、人格へのひと眠りの依頼を捨てる。 */
  private dropNap(id: string): void {
    this.reviews = this.reviews.filter((row) => !(row.kind === "nap" && row.persona === id));
  }

  /**
   * オンラインの人格のトランスクリプトの追記分を読む。ロックの中から呼ぶ。
   * 記録と読み取り位置は den.db に書く。personas.json は書かない。
   * 作った PR をキューに入れる処理（ロックの外で走る。#786）を返す。ロックの中で待たない。
   */
  private async readOnline(
    entries: Array<[PersonaRecord, Repo]>,
    byJob: Map<string, Agent>,
    directory: Directory,
    repos: Repo[],
    refresh: (repo: Repo, since: number) => void,
  ): Promise<Promise<void>[]> {
    const claims: Promise<void>[] = [];
    // 解析に使う時間は 1 回で合わせて `talkBudget` まで。超えたら読んだ所までにして、続きは次に読む（ロックを長く持たない）
    // 時間を使い切ったら、残りの人格は次に回す。読み始める人格は毎回ずらす（最初の人格は上限の前に読み始めるので、毎回誰かは進む）
    const until = performance.now() + this.talkBudget;
    const online = entries.filter(([record]) => this.processOf(record, byJob) !== null);
    // オフラインの人格は読み直さないので、読めなかった記録を消す（残すと den doctor が要対応を出し続ける）
    for (const [record] of entries) if (!online.some(([row]) => row.id === record.id)) this.readFailures.delete(record.id);
    const turn = online.length ? this.talkTurn++ % online.length : 0;
    for (const [index, [record, repo]] of [...online.slice(turn), ...online.slice(0, turn)].entries()) {
      if (index > 0 && performance.now() > until) break;
      try {
        // 1 回に読む量には上限がある。時間が残っていれば続きも読む
        while (true) {
          const read = await this.readTranscript(record, repo, directory, repos, refresh, until);
          if (read.claim) claims.push(read.claim);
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
    await this.peers.save().catch(() => undefined); // 保存できなくても続ける
    try {
      this.options.messages?.sync();
    } catch (error) {
      console.error("messages:", error); // 作れなくても続ける。次の見回りで続きから読む
    }
    return claims;
  }

  /**
   * 人格のトランスクリプトの読みかけの分を、見回りを待たずに読む（人格が立てたばかりの issue の作成の記録を検出する）。
   * `only` があればその人格だけ、なければオンラインの人格すべてを読む。読んで分かった問い合わせ直しは、見回りと同じく走らせる（終わりは待たない）。
   * 読んで分かった、作った PR をキューに入れる処理（#786）は、ロックを放してから終わりを待つ（呼び出し側の直後の渡しや対応中と競らないように）。
   */
  private async catchUpTranscripts(only: PersonaRecord | null = null): Promise<void> {
    const refreshes = new Map<string, Repo>();
    let claims: Promise<void>[] = [];
    await this.locked(async () => {
      const entries = this.records(await this.availableRepos());
      const targets = only === null ? entries : entries.filter(([record]) => record.id === only.id);
      if (targets.length === 0) return;
      const byJob = await this.agentsOf(entries.map(([record]) => record));
      // 宛先の名前は、読まない人格も含めた一覧で引く
      claims = await this.readOnline(targets, byJob, this.directory(entries, byJob), await this.options.repos(), (repo) => refreshes.set(repo.name, repo));
    }, false);
    for (const repo of refreshes.values()) this.pollRepo(repo).catch((error) => console.error("work:", error));
    await Promise.all(claims);
  }

  /**
   * 一覧の項目（最終活動とコンテキストの使用量を除く。状態、マージ権、session_url、address、自動復帰のフラグ、表示名、絵文字、人格の増減など）のハッシュが前の基準と変われば、一覧のリビジョンを増やす。
   * 見回りが持っている claude agents と自動復帰の対象から作る。session_url は見回りで読んだものを使い、ハートビートはプロセスがあるか接続中の人格だけ読む。
   * 変化を待っている側（コンソールへの送り出し、連絡係のお知らせ）がなければ作らず、前の基準を残す（待ち始めた後の見回りで、残った基準と比べる）。
   * 見回りの間（`rev` の後）に一覧のリビジョンを増やしていれば、ハッシュの違いでは重ねて増やさず、待っている側がなくても基準を作り直す。
   */
  private async checkTickKey(entries: Array<[PersonaRecord, Repo]>, byJob: Map<string, Agent>, keep: Set<string>, directory: Directory, rev: number): Promise<void> {
    if (this.changes.waiting === 0 && this.personasRev === rev) return;
    const rows = await Promise.all(
      entries.map(async ([record, repo]) => {
        const pid = this.processOf(record, byJob);
        const heartbeat = pid === null && !this.starting.has(record.id) ? NO_HEARTBEAT : await readHeartbeat(this.logPath(record.id));
        const bridge = await directory.bridge(record);
        return [
          record.id,
          this.stateOf(record.id, pid, heartbeat),
          this.awaitingOf(record),
          this.mergeOf(record.id),
          bridge,
          pid === null ? null : await this.addressFrom(pid, async () => bridge),
          keep.has(record.id),
          repo.displayName,
          repo.emoji,
          record.role,
          record.group,
          repo.group,
          record.sessionId,
          record.model ?? null,
          await profileModel(this.profile(record).dir),
        ];
      }),
    );
    const key = Bun.hash(JSON.stringify(rows));
    const changed = this.tickKey !== null && this.tickKey !== key;
    this.tickKey = key;
    if (changed && this.personasRev === rev) this.bumpPersonas();
  }

  /**
   * `known` は、ロックの中で読んだばかりの人格の一覧と `claude agents`。渡せば読み直さない。`overRoom` なら枠を見ない（会議のときだけ）。
   * `quietResume` なら、同じセッションを再開しても記録に残さない（自動復帰は「コーヒーを飲みました」だけを残す）。
   */
  private async turnOnRecord(record: PersonaRecord, repo: Repo, known?: KnownAgents, overRoom = false, quietResume = false): Promise<void> {
    if (this.processOf(record, known?.byJob ?? (await this.agentsOf([record]))) !== null) return;
    if (!overRoom) await this.requireRoom(record.id, known);
    const profile = this.profile(record);
    // 再開でも、起動したときのオプション（サポートの設定のファイル）が残るので、サポートなら書き直す
    const memoryDir = isSupport(repo) || !(record.sessionId && record.jobId) ? await this.memoryDir(repo, profile) : undefined;
    const supportOptions = await this.supportStart(repo, profile, memoryDir);
    if (await ensureTrusted(profile.config, repo.path)) this.addEvent(record, "den", TRUSTED);
    await mkdir(this.options.logDir, { recursive: true, mode: 0o700 });
    await this.trimLog(record.id);
    this.markStarting(record.id);
    if (record.sessionId && record.jobId) {
      await this.claude.resume(record.sessionId, record.jobId, repo.path, profile.configDir).catch((error: unknown) => {
        this.starting.delete(record.id); // 起動できなければ接続中に残さない
        throw error;
      });
      // 再開した時刻は、自動のひと眠りで動きとして数える（前の日にオフにした人格を、再開してすぐに眠らせない）
      record.resumed = { sessionId: record.sessionId, at: this.now() };
      // 「ひと眠り（全員）」で取っておいた依頼は、手でオンにしたか自動復帰で再開したときに頼む（会議と引き継ぎの日記のためにオンにしたときは頼まない）。
      // 取っておいた印は届けたときに外す（積んだ依頼が届く前に捨てられても、次にオンにしたときにもう一度積む）。お知らせの読みの順番に並ぶだけで、ロックの中では終わりを待たない
      if (record.napHeld !== undefined && !overRoom) void this.queueNap(record, record.sessionId, this.now());
      await this.persist(record).catch((error: unknown) => console.error(`nap: ${record.id}: 再開した時刻を保存できません:`, error));
      if (!quietResume) this.addEvent(record, "den", "同じセッションを再開した");
    } else {
      try {
        const job = await this.claude.start({
          cwd: repo.path,
          // 設定から戻した担当も、セッションを持たずに始まる
          name: sessionName(repo, record.role),
          debugFile: this.logPath(record.id),
          allowedTools: [...DEN_ALLOWED],
          configDir: profile.configDir,
          memoryDir,
          ...(await this.sharedRead(repo)),
          ...supportOptions,
          // サポートには指示をシステムプロンプトで渡し、チャットはあいさつから始める。再開では、起動のときのシステムプロンプトをそのまま使う
          ...(isSupport(repo) ? { appendSystemPrompt: supportPrompt(supportDenCommand(this.options.support?.denCommands)), prompt: SUPPORT_HELLO } : {}),
          // 人格のメニューで選んだモデル。再開では、起動のときのモデルをそのまま使う
          ...(record.model ? { model: record.model } : {}),
        });
        record.jobId = job;
        record.sessionId = await this.waitForSession(job, profile);
        record.sessionAt = this.now();
      } catch (error) {
        this.starting.delete(record.id); // 起動できなければ接続中に残さない
        throw error;
      }
      record.transcript = freshMark(record.sessionId);
      // 新しいセッションには、取っておいたひと眠りの依頼を頼まない
      delete record.napHeld;
      await this.persist(record);
      this.addEvent(record, "den", "新しいセッションを始めた");
    }
  }

  private async stopRecord(record: PersonaRecord): Promise<void> {
    this.starting.delete(record.id);
    if (record.jobId) await this.stopJob(record.group, record.jobId);
    // 止めたら、次の見回りを待たずにホームの対応中から外す
    if (!this.offline.has(record.id)) {
      this.offline.add(record.id);
      this.changes.notify();
    }
  }

  /** プロファイルのバックグラウンドセッションを止め、プロセスが消えるまで待つ。動いていなければ何もしない。 */
  private async stopJob(group: string | null, jobId: string): Promise<void> {
    const agents = await this.claude.agents(this.profileOfGroup(group).configDir);
    const found = agents.find((agent) => agent.id === jobId)?.pid ?? null;
    const pid = found !== null && this.isAlive(found) ? found : null;
    if (pid === null) return;
    await this.claude.stop(jobId, this.profileOfGroup(group).configDir);
    const deadline = this.now() + STOP_TIMEOUT;
    while (this.isAlive(pid)) {
      if (this.now() >= deadline) throw new DenError("claude_failed", `プロセスが止まりません: ${pid}`);
      await this.delayFor(POLL_INTERVAL);
    }
  }

  /** 枠に空きがなければ拒否する。全プロファイルでまとめて数える。`exceptId` と `others`（日記のためにオンにした引き継ぎ元など）は数えない。他の人格は止めない。 */
  private async requireRoom(exceptId: string | null, known?: KnownAgents, others: Iterable<string> = []): Promise<void> {
    const entries = known?.entries ?? this.records(await this.availableRepos());
    const byJob = known?.byJob ?? (await this.agentsOf(entries.map(([record]) => record)));
    const skip = new Set(others);
    const online = entries.filter(([record]) => record.id !== exceptId && !skip.has(record.id) && this.processOf(record, byJob) !== null);
    if (online.length < this.options.maxOnline) return;
    const rows = await Promise.all(online.map(async ([record, repo]) => ({ record, repo, last: await this.lastActive(record, repo) })));
    rows.sort((a, b) => (a.last ?? 0) - (b.last ?? 0));
    const oldest = rows[0];
    const hint = oldest ? `最終活動が最も古いのは ${sessionName(oldest.repo, oldest.record.role)}（${oldest.record.id}）です` : "どの人格もオンにできません";
    throw new DenError("slots_full", `同時にオンにできるのは ${this.options.maxOnline} 人までです。${hint}`);
  }

  /**
   * 活動のある人格を新しい順に並べて上位を選び、その後で手でオフにした人格を除く。除いた分は繰り上げない。
   * 会議のためにオンにしたセッション（`meetingQuiet`）は、オンにする前の最終活動で並べる。
   */
  private async caffeinatedIds(entries: Array<[PersonaRecord, Repo]>): Promise<Set<string>> {
    const rows = await Promise.all(
      entries.map(async ([record, repo]) => ({
        record,
        last: record.meetingQuiet && record.meetingQuiet.sessionId === record.sessionId ? record.meetingQuiet.last : await this.lastActive(record, repo),
      })),
    );
    const active = rows.flatMap(({ record, last }) => (last === null ? [] : [{ record, last }]));
    active.sort((a, b) => b.last - a.last || a.record.id.localeCompare(b.record.id));
    const top = active.slice(0, this.options.caffeinate).map(({ record }) => record);
    return new Set(top.filter((record) => !record.offByHand).map((record) => record.id));
  }

  private async summary(record: PersonaRecord, repo: Repo, byJob: Map<string, Agent>, keep: Set<string>): Promise<PersonaSummary> {
    const pid = this.processOf(record, byJob);
    const [row, last] = await Promise.all([this.stableRow(record, repo, pid, await readHeartbeat(this.logPath(record.id)), keep), this.lastActive(record, repo)]);
    return { ...row, last_active: last };
  }

  /** 一覧の 1 行のうち、最終活動を除いたもの（見回りで、一覧のリビジョンを増やすかを比べるのにも使う）。 */
  private async stableRow(record: PersonaRecord, repo: Repo, pid: number | null, heartbeat: Heartbeat, keep: Set<string>): Promise<Omit<PersonaSummary, "last_active">> {
    const bridge = record.jobId ? await this.readBridgeId(record.jobId, this.profile(record).dir) : null;
    return {
      id: record.id,
      repo: repo.name,
      repo_full: repo.fullName,
      display_name: repo.displayName,
      emoji: repo.emoji,
      role: record.role,
      group: record.group,
      repo_group: repo.group,
      workdir: tilde(repo.path, this.options.home),
      origin: record.origin,
      state: this.stateOf(record.id, pid, heartbeat),
      connection_known: heartbeat.known,
      ...this.awaitingOf(record),
      caffeinate: keep.has(record.id),
      nap_held: record.napHeld !== undefined,
      session_id: record.sessionId,
      session_url: sessionUrl(bridge),
      address: pid === null ? null : await this.addressFrom(pid, async () => bridge),
      model: record.model ?? null,
      profile_model: await profileModel(this.profile(record).dir),
      merge: this.mergeOf(record.id),
    };
  }

  private stateOf(id: string, pid: number | null, heartbeat: { failures: number; lastSentAt: number | null }): PersonaState {
    const since = this.starting.get(id);
    if (since !== undefined) {
      // ひと眠りの途中は、ログのハートビートが前のセッションのものかもしれないので、終わりとみなさない（ひと眠りの終わりで待ち直す）
      if (this.napping.has(id)) return "starting";
      const reached = pid !== null && heartbeat.lastSentAt !== null && heartbeat.lastSentAt >= since;
      if (!reached && this.now() - since < STARTING_TIMEOUT) return "starting";
      // 起動が終わった（か、待ちきれなくなった）。見回りを待たずに一覧のリビジョンを増やす
      this.starting.delete(id);
      // プロセスがあれば、次の見回りを待たずにホームの対応中に出す（なければオフラインのまま隠す）
      if (pid !== null) this.offline.delete(id);
      this.bumpPersonas();
    }
    if (pid === null) return "offline";
    return heartbeat.failures >= ERROR_FAILURES ? "error" : "online";
  }

  /**
   * 返事待ちか（`awaiting_reply` と `needs`）。答えを待つ質問か承認（`ask_question` で登録した `waiting` のもの。連絡は含めない）が 1 つでもあれば返事待ち。人格の状態（オフラインも）によらない。
   * `needs` は、答えを待つ質問と承認のうち一番新しい（聞き直しも含めて最後に聞いた）ものの「#q<番号>: <文>」。文は最初の行だけで、長ければ切る（`needsText`）。なければ null。
   * den.db を読めなければ返事待ちにせず、den のログに人格ごとに一度だけ残す（一覧と見回りは止めない）。
   */
  private awaitingOf(record: PersonaRecord): { awaiting_reply: boolean; needs: string | null } {
    let latest: Question | null;
    try {
      latest = this.questions.latestWaiting(record.id);
    } catch (error) {
      if (!this.awaitingWarned.has(record.id)) {
        this.awaitingWarned.add(record.id);
        console.error(`questions: ${record.id} の答えを待つ質問を読めません（返事待ちにしません）:`, error);
      }
      return { awaiting_reply: false, needs: null };
    }
    return latest === null ? { awaiting_reply: false, needs: null } : { awaiting_reply: true, needs: `${latest.id}: ${needsText(latest.text)}` };
  }

  /**
   * 自動復帰で、claude の立て直しを待つ間なら true。前の見回りで同じバックグラウンドセッションがオンラインだったのに今プロセスがなければ、落ちたのを見た時刻から
   * `RESPAWN_WAIT` の間は待つ（立て直せば、次の見回りでそのままオンラインに見える）。過ぎても立て直さなければ false（今までどおりオンにする）。
   */
  private awaitingRespawn(record: PersonaRecord): boolean {
    const job = record.jobId;
    if (!job) return false;
    const pending = this.respawning.get(record.id);
    if (pending?.jobId === job) {
      if (this.now() - pending.since < RESPAWN_WAIT) return true;
      this.respawning.delete(record.id);
      return false;
    }
    if (this.seenOnline.get(record.id) !== job) return false;
    this.respawning.set(record.id, { since: this.now(), jobId: job });
    return true;
  }

  /**
   * `claude` のバージョンが前の見回りから変わっていて、動いていた人格（今オンラインか、前の見回りでオンラインで立て直しを待っている人格）がいれば、
   * 全体の記録に 1 件、古いバージョンと新しいバージョンを `claude` のタグで残す。バージョンを読めなければ何もしない（見回りは止めない。知らせるのは読めなくなったときの 1 回だけ）。
   * PATH の `claude` の実体（リンクを辿った先のパスと mtime）が前に読んだときと同じなら、バージョンを読み直さない。ロックの中から、自動でオンにする前に呼ぶ。
   */
  private async noteClaudeVersion(entries: Array<[PersonaRecord, Repo]>, byJob: Map<string, Agent>): Promise<void> {
    const binary = await this.claude.locate().catch(() => null);
    if (binary !== null && binary === this.claudeBinary && this.claudeVersion !== null) return;
    const version = await this.claude.version().catch((error: unknown) => {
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
    const running = entries.some(([record]) => this.processOf(record, byJob) !== null || this.seenOnline.has(record.id) || this.respawning.has(record.id));
    if (running) this.addSharedEvent(null, "den", `claude のバージョンが変わった（${before} → ${version}）`, ["claude"]);
  }

  /** この見回りでオンラインだった人格を覚え直す。オンラインに戻った人格は、立て直しを待つのをやめる。 */
  private noteOnline(entries: Array<[PersonaRecord, Repo]>, byJob: Map<string, Agent>): void {
    this.seenOnline.clear();
    for (const [record] of entries) {
      if (!record.jobId || this.processOf(record, byJob) === null) continue;
      this.seenOnline.set(record.id, record.jobId);
      this.respawning.delete(record.id);
    }
    const ids = new Set(entries.map(([record]) => record.id));
    for (const id of this.respawning.keys()) {
      if (!ids.has(id)) this.respawning.delete(id);
    }
  }

  private processOf(record: PersonaRecord, byJob: Map<string, Agent>): number | null {
    const pid = record.jobId ? byJob.get(jobKey(record.group, record.jobId))?.pid ?? null : null;
    return pid !== null && this.isAlive(pid) ? pid : null;
  }

  /** 人格のプロファイルごとに `claude agents` を呼ぶ。バックグラウンドセッションの ID はプロファイルごとに別なので、プロファイルと組にして引く。 */
  private async agentsOf(records: PersonaRecord[]): Promise<Map<string, Agent>> {
    const groups = [...new Set(records.map((record) => record.group))];
    const lists = await Promise.all(groups.map((group) => this.claude.agents(this.profileOfGroup(group).configDir)));
    return new Map(groups.flatMap((group, index) => lists[index]!.map((agent) => [jobKey(group, agent.id), agent] as const)));
  }

  /**
   * `repos.json` の全項目を、手元に保存先があるかを添えて返す（`list_repos`）。`groups` は編集で選べるプロファイル（null は既定）、
   * `cloning` は追加か clone で `gh repo clone` しているもの。コンソールとサポートから呼ぶ。
   */
  async listRepos(): Promise<{ repos: RepoRow[]; groups: Array<string | null>; cloning: CloningRepo[] }> {
    return this.reposFile().listing();
  }

  /** 載っている項目の保存先がなければ clone する（`clone_repo`）。`repos.json` は書かないが、手元にそろった人格をコンソールに知らせるため一覧のリビジョンを増やす。 */
  async cloneRepo(name: string): Promise<RepoRow> {
    const row = await this.reposFile().cloneMissing(name);
    this.bumpPersonas();
    return row;
  }

  /** `repos.json` に足す（`add_repo`）。`POST /repos` と同じ。一覧のリビジョンは、書いたときに `reposWritten` で増える。 */
  addRepo(fullName: string, dir: string): Promise<AddedRepo> {
    return this.reposFile().add(fullName, dir);
  }

  /** スキャンの下見（`preview_scan`）。`repos.json` には書かない。 */
  previewScan(dir: string): Promise<ScanPreview> {
    return this.reposFile().previewScan(dir);
  }

  /**
   * `repos.json` の項目の絵文字・表示名・プロファイル・マージを許すブランチ・対象外フォルダを書き換える（`edit_repo`）。一覧のリビジョンは、書いたときに `reposWritten` で増える。
   * マージを許すブランチが変わったら、マージ権の変化と同じく、リポジトリの記録に残す。対象外フォルダが変わったら、コンソールに変化量を読み直させる（変化量は読むたびに数える）。
   */
  async editRepo(name: string, changes: RepoEdit): Promise<RepoRow> {
    const before = (await this.reposFile().read()).find((repo) => repo.name === name);
    const row = await this.reposFile().edit(name, changes);
    if (before && row.excluded_dirs.join("\n") !== (before.excludedDirs ?? []).join("\n")) this.workState.touch(before.fullName);
    if (row.merge_branches.join("\n") !== (before?.mergeBranches ?? []).join("\n")) {
      const text = row.merge_branches.length > 0 ? `マージを許すブランチを ${row.merge_branches.join("、")} にした` : "マージを許すブランチを外した（すべてのブランチ）";
      this.addSharedEvent(row.repo, "merge", text, IMPORTANT);
    }
    return row;
  }

  /** `repos.json` を書いた（リポジトリのツール、`den repos add`・`scan`）。人格の顔ぶれ・名前・プロファイルが変わりうるので、一覧のリビジョンを増やしてコンソールに知らせる。 */
  reposWritten(): void {
    this.bumpPersonas();
  }

  private reposFile(): ReposFile {
    if (!this.options.reposFile) throw new DenError("unavailable", "この den は repos.json を書き換えられません");
    return this.options.reposFile;
  }

  /** `split` で選べるプロファイル。既定のプロファイルと、`repos.json` に出てくるもの。 */
  private async groups(): Promise<Array<string | null>> {
    return groupsOf(await this.options.repos());
  }

  private profile(record: PersonaRecord): Profile {
    return this.profileOfGroup(record.group);
  }

  private profileOfGroup(group: string | null): Profile {
    return profileOf(this.options.claudeDir, this.options.claudeConfig, group);
  }

  /**
   * 日記 `text` を手元の `<id>-<日時>.md`（`0600`）に書き、設定の `handoffs/<id>.md` を上書きする。手元の日時付きの日記は人格ごとに新しい `HANDOFF_KEEP` 本まで。
   * 古い日記を消せなくても、設定に書けなくても止めない（ログに出す）。設定に書けなければ `canonFile` は `written`（人格が設定に書いた引き継ぎ。なければ null）。
   */
  private async saveDiary(record: PersonaRecord, text: string, written: string | null = null): Promise<{ file: string; body: string; canonFile: string | null }> {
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
    this.addEvent(record, "den", "ひと眠りを拒否した（den のひと眠りの通知も、利用者の /den:oyasumi もない）", ["den", "alert"]);
    throw new DenError("forbidden", OYASUMI_REFUSED);
  }

  /**
   * ひと眠りで読ませる日記（`oyasumi` の `text` の形ごと）。本文の `text` は、受け付ける場合のルールを今確かめてから保存する。
   * 本文なしは、保存した日記（`usableDiary`）があればルールを確かめ直さずに使い、なければルールを確かめてから、サポートは設定に書いた日記（`writtenDiary`）を探す。
   * サポートは、保存した日記より後に設定に書き直した日記があれば、そちらを使う（内容が同じなら保存した日記）。設定に書いた日記を使うときは、`saveDiary` で手元にも保存する。
   */
  private async napDiary(record: PersonaRecord, repo: Repo, text: string | undefined): Promise<{ file: string; body: string; canonFile: string | null }> {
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
   * サポートが設定の `handoffs/_support.md` に、`since` より後（と、ひと眠りに失敗して外した時刻 `diaryAfter` より後）に書いた日記（`writtenHandoff`）。
   * サポートでない、設定がない、`since` が分からない（null）、書いていない・使えないなら null。
   */
  private async writtenDiary(record: PersonaRecord, repo: Repo, since: number | null): Promise<{ file: string; text: string } | null> {
    if (!isSupport(repo) || !this.options.canon || since === null) return null;
    const written = await this.writtenHandoff(record, repo).catch(() => null);
    const mtime = written ? (await stat(written.file).catch(() => null))?.mtimeMs : undefined;
    if (!written || mtime === undefined || mtime < since) return null;
    if (record.diaryAfter !== undefined && mtime <= record.diaryAfter) return null;
    return written;
  }

  /**
   * 人格が今のセッションで設定に書いた引き継ぎ（`handoffs/<id>.md`）。設定がない、ファイルがない・空、今のセッションを始める前に書かれたもの（前のひと眠りの日記）なら `invalid`。
   * 今のセッションを始めた時刻は記録の `sessionAt`、なければトランスクリプトの最初の時刻。どちらもなければ確かめられないので断る。
   * 人格が Write で書いたファイルは 0644 のことがあるので、読んだらすぐ（断るときも）0600 にする。
   */
  private async writtenHandoff(record: PersonaRecord, repo: Repo): Promise<{ file: string; text: string }> {
    if (!this.options.canon) throw new DenError("invalid", "設定の git がないので、日記を den diary で保存してください");
    const file = resolve(this.options.canon.handoffFile(record.id));
    const info = await stat(file).catch(() => null);
    const text = info?.isFile() ? await Bun.file(file).text().catch(() => "") : "";
    if (info?.isFile()) await chmod(file, 0o600).catch((error: unknown) => console.error(`handoffs: ${record.id}: 日記の権限を 0600 にできません:`, error));
    if (!text.trim()) throw new DenError("invalid", `引き継ぎを ${file} に書いてください`);
    const since = record.sessionAt ?? (record.sessionId ? await readFirstTimestamp(transcriptPath(this.profile(record).dir, repo.path, record.sessionId)) : null);
    if (since === null) throw new DenError("invalid", "今のセッションを始めた時刻が分からないので、設定のディレクトリに書いた引き継ぎを確かめられません");
    if (info!.mtimeMs < since) throw new DenError("invalid", `${file} は今のセッションで書いた引き継ぎではありません。書き直してください`);
    return { file, text };
  }

  /**
   * リポジトリのメモリの場所を用意して返す。場所がないか空なら、起動するプロファイル `profile` の前の場所のファイルを写す（前の場所はそのまま）。
   * 置き場所を持たない den は undefined。
   */
  private async memoryDir(repo: Repo, profile: Profile): Promise<string | undefined> {
    if (!this.options.memoryRoot) return undefined;
    const dir = memoryDirOf(resolve(this.options.memoryRoot), repo.name);
    const from = profileMemoryDir(profile.dir, repo.path);
    // 写した後に、共有のメモリの行をそろえる（足したリポジトリにも並ぶ）。見回りのそろえと重ならないよう、写すのも同じ順番待ちで走らせる
    const { copied } = this.shared ? await this.shared.prepareDir(dir, () => prepareMemory(dir, from)) : await prepareMemory(dir, from);
    if (copied > 0) console.log(`memory: ${repo.name}: 前の場所から ${copied} 件を写しました`);
    return dir;
  }

  /**
   * 各リポジトリの `MEMORY.md` の共有のメモリの行をそろえる。失敗はログに出すだけなので、呼ぶ側は待たなくてよい。
   * そろえる前に、`repos.json` のリポジトリ（サポートは除く）のメモリの場所を用意する（場所がないか空なら、メインのプロファイルの前の場所を写す。`memoryDir` と同じ）。
   * これでメモリの場所のまだないリポジトリにも `MEMORY.md` ができて、共有の行が並ぶ。`repos.json` を読めなければ、前に読めた一覧を使う（`ReposFile.read`）。
   * 用意できないリポジトリは飛ばす。ログには、同じエラーが続くあいだは 1 回だけ出す（見回りのたびに出さない）。
   */
  private syncShared(): Promise<void> {
    const shared = this.shared;
    const memoryRoot = this.options.memoryRoot;
    if (!shared || !memoryRoot) return Promise.resolve();
    const prepare = async () => {
      const repos = (await this.options.repos()).filter((repo) => !isSupport(repo));
      const names = new Set(repos.map((repo) => repo.name));
      for (const name of this.memoryPrepareErrors.keys()) if (!names.has(name)) this.memoryPrepareErrors.delete(name);
      for (const repo of repos) {
        const dir = memoryDirOf(resolve(memoryRoot), repo.name);
        try {
          const { copied } = await prepareMemory(dir, profileMemoryDir(this.profileOfGroup(repo.group).dir, repo.path));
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

  /**
   * 人格のセッションが `MEMORY.md` から共有のメモリ（`../_shared/<名前>.md`）と同梱ルール（`../_den/<名前>.md`）を読めるよう、
   * `--settings` の `permissions.additionalDirectories` に `_shared/` と `_den/` を足す（同梱ルールがなければ `_shared/` だけ）。
   * サポート（メモリの置き場所を読める）と、メモリの置き場所を持たない den には足さない。ディレクトリがなければ作る（`0700`）。
   * `_den/` を作れなければ、ログに残して足さない。
   */
  private async sharedRead(repo: Repo): Promise<{ settings?: Record<string, unknown> }> {
    if (!this.shared || isSupport(repo)) return {};
    const shared = sharedDirOf(this.shared.root);
    await mkdir(shared, { recursive: true, mode: 0o700 });
    const dirs = [shared];
    if ((this.options.bundledRules ?? []).length > 0) {
      // 同梱ルールの場所を作れなくても、起動は止めない（読む場所に足さないだけ）
      const bundled = join(this.shared.root, BUNDLED_DIR);
      try {
        await mkdir(bundled, { recursive: true, mode: 0o700 });
        dirs.push(bundled);
      } catch (error) {
        console.error("memory: 同梱ルールの場所を作れません:", error);
      }
    }
    return { settings: { permissions: { additionalDirectories: dirs } } };
  }

  private async lastActive(record: PersonaRecord, repo: Repo): Promise<number | null> {
    if (!record.sessionId) return null;
    return readLastActive(transcriptPath(this.profile(record).dir, repo.path, record.sessionId));
  }

  /**
   * 展開先があるリポジトリの、メインと担当の記録。メインは初回に、リポジトリの既定のプロファイルで作る。
   * セッションのないメインのプロファイルは、リポジトリの既定に合わせる。セッションのある人格と、セッションのない担当（設定から戻した担当）は変えない。
   */
  private records(repos: Repo[]): Array<[PersonaRecord, Repo]> {
    const byName = new Map(repos.map((repo) => [repo.name, repo]));
    for (const repo of repos) {
      if (!this.store.get(repo.name)) {
        this.store.put({
          id: repo.name,
          repo: repo.name,
          role: null,
          group: repo.group,
          origin: null,
          offByHand: false,
          sessionId: null,
          jobId: null,
          transcript: null,
        });
      }
    }
    return this.store.all().flatMap((record) => {
      const repo = byName.get(record.repo);
      if (!repo) return [];
      // セッションがまだないメインは、アカウントに縛られていないので、リポジトリの既定に合わせる。
      // セッションのない担当（設定から戻した担当）は、前の開発機で動いていたプロファイルを保つ
      if (record.sessionId === null && record.role === null) record.group = repo.group;
      return [[record, repo] as [PersonaRecord, Repo]];
    });
  }

  /** id で人格を引く。`owner/repo` なら、そのリポジトリのメイン。`anyCase` なら `owner/repo` の大文字と小文字を区別しない（`set_active`）。retire には使わない。 */
  private async resolve(id: string, anyCase = false): Promise<[PersonaRecord, Repo]> {
    if (!id.includes("/")) return this.require(id);
    const same = anyCase ? (name: string) => name.toLowerCase() === id.toLowerCase() : (name: string) => name === id;
    const found = this.records(await this.availableRepos()).find(([record, repo]) => record.role === null && same(repo.fullName));
    if (!found) throw new DenError("not_found", `リポジトリが見つかりません: ${id}`);
    return found;
  }

  /** issue を扱うツール（`set_active`・`queue_issue`・`unqueue_issue`・`advance_issue`）の人格。サポートは issue を持たないので `invalid`。 */
  private async resolveIssueHolder(id: string): Promise<[PersonaRecord, Repo]> {
    const found = await this.resolve(id, true);
    if (isSupport(found[1])) throw new DenError("invalid", SUPPORT_NO_ISSUES);
    return found;
  }

  private async require(id: string): Promise<[PersonaRecord, Repo]> {
    const found = this.records(await this.availableRepos()).find(([record]) => record.id === id);
    if (!found) throw new DenError("not_found", `人格が見つかりません: ${id}`);
    return found;
  }

  /** 展開先があるリポジトリと、サポート（あれば末尾に。作業ディレクトリは起動する前に作るので、あるかは確かめない）。 */
  private async availableRepos(): Promise<Repo[]> {
    const repos = await this.options.repos();
    const exists = await Promise.all(repos.map((repo) => this.dirExists(repo.path)));
    return this.withSupport(repos.filter((_, index) => exists[index]));
  }

  /** サポートを持つ den なら、そのリポジトリの形（`supportRepo`）。 */
  private supportRepo(): Repo | null {
    return this.options.support ? supportRepo(this.options.support.dir) : null;
  }

  private withSupport(repos: Repo[]): Repo[] {
    const support = this.supportRepo();
    return support ? [...repos, support] : repos;
  }

  /**
   * サポートのセッションを起動（再開も）する前に、作業ディレクトリと `--settings` の設定のファイルを用意し、起動に足すオプションを返す。
   * 利用者の設定は読まず（`--setting-sources`）、要る分だけを権限と一緒にファイルで渡す（`writeSupportSettings`）。サポートでなければ何もしない。
   */
  private async supportStart(repo: Repo, profile: Profile, memoryDir: string | undefined): Promise<{ settingsFile?: string; settingSources?: string }> {
    const support = this.options.support;
    if (!support || !isSupport(repo)) return {};
    // 書く許可を出す日記は、den がサポートの保存した日記として読むものと同じパス
    const handoffFile = this.options.canon?.handoffFile(SUPPORT_ID);
    // トランスクリプトを読ませるプロファイル。既定のプロファイルと、選べるプロファイル（ディレクトリがあるものも）
    const groups = this.options.reposFile ? await this.options.reposFile.groups() : await this.groups();
    await writeSupportSettings({
      file: support.settingsFile,
      dir: repo.path,
      profileDir: profile.dir,
      denCommands: support.denCommands ?? [],
      ...(memoryDir ? { memoryDir } : {}),
      ...(handoffFile ? { handoffFile } : {}),
      profileDirs: groups.map((group) => this.profileOfGroup(group).dir),
    });
    return { settingsFile: support.settingsFile, settingSources: SUPPORT_SETTING_SOURCES };
  }

  /**
   * den を起動したときに、サポートが手でオフにされておらず、まだ一度も起動していない（セッションがない）なら起こす。起こしたら true。
   * 起こせなければ（サインインがまだなど）、次に den を起動したときにまた試す。サポートを持たない den では何もしない。
   */
  async wakeSupport(): Promise<boolean> {
    if (!this.options.support) return false;
    this.records(await this.availableRepos());
    const record = this.store.get(SUPPORT_ID);
    if (!record || record.offByHand || record.sessionId) return false;
    try {
      await this.turnOn(SUPPORT_ID);
    } catch (error) {
      // コンソールで見えるよう、自動復帰と同じ形で記録に残す
      this.addEvent(record, "den", `自動でオンにできなかった: ${messageOf(error)}`, ["den", "alert"]);
      throw error;
    }
    return true;
  }

  private async waitForSession(job: string, profile: Profile): Promise<string> {
    const deadline = this.now() + STOP_TIMEOUT;
    while (true) {
      const agent = (await this.claude.agents(profile.configDir)).find((row) => row.id === job);
      if (agent) return agent.sessionId;
      if (this.now() >= deadline) throw new SessionTimeout(job);
      await this.delayFor(POLL_INTERVAL);
    }
  }

  private logPath(id: string): string {
    return `${this.options.logDir}/${id}.log`;
  }

  private async trimLog(id: string): Promise<void> {
    const path = this.logPath(id);
    try {
      if ((await stat(path)).size > MAX_LOG_BYTES) await truncate(path, 0);
    } catch {
      // まだログがない
    }
  }

  /** 記録を den.db に足す。その場で書くので、`personas.json` の保存は要らない。書けなくてもログに出すだけで、呼び出し側の操作は止めない。 */
  private addEvent(record: PersonaRecord, kind: EventKind, text: string, tags: readonly string[] = ["den"], at = this.now(), url: string | null = null, detail: EventDetail = {}): void {
    try {
      this.events.add(record.id, { at, kind, text, tags: [...tags], url, ...detail });
      this.changes.notify();
    } catch (error) {
      console.error(`events: ${record.id} の記録を書けませんでした（${text}）:`, error);
    }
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
        if (count !== null) this.changes.notify();
      }
      this.toolsLearned = true;
    } catch (error) {
      console.error("tools: ツールとスキルを収集し終えたことを書けませんでした:", error);
    }
  }

  /** リポジトリ `repo` の記録を den.db に足す（`addSharedEvent`）。サポートは持たない（呼ばない）。 */
  private addRepoEvent(repo: Repo, text: string, tags: readonly string[] = ["den"], url: string | null = null): void {
    this.addSharedEvent(repo.fullName, "den", text, tags, this.now(), url);
  }

  /** リポジトリ `repo`（`owner/repo`）の記録を den.db に足す。`repo` が null なら全体の記録。書けなくてもログに出すだけ。 */
  private addSharedEvent(repo: string | null, kind: EventKind, text: string, tags: readonly string[], at = this.now(), url: string | null = null, detail: EventDetail = {}): void {
    try {
      this.events.addShared(repo, { at, kind, text, tags: [...tags], url, ...detail });
      this.changes.notify();
    } catch (error) {
      console.error(`events: ${repo ?? "全体"} の記録を書けませんでした（${text}）:`, error);
    }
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
      if (!byRepo.has(id)) byRepo.set(id, this.workState.titles(item.repo));
      return byRepo.get(id)!.get(item.number) ?? null;
    };
  }

  /**
   * issue と PR の状態が変わったリポジトリの、タイトルのない `github`・`pr` の記録のうち直近（`TITLE_FILL_MS`）のものに、分かったタイトルを書き足す。
   * 書けなくてもログに出すだけ。
   */
  private fillTitles(repo: string): void {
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


  /**
   * オンラインの人格のトランスクリプトの追記分を読み、圧縮回数と、人格どうしのメッセージ・権限の判断でブロックされた操作・GitHub への操作・権限を越えるコマンド・ツールやスキルの使用（Web の閲覧も）の記録を足す。
   * 読んだ位置は、検出した記録と 1 つのトランザクションで den.db に書くので、起動し直しても続きから読み、記録を重ねない。初めて読む人格は、圧縮回数だけ数えて、過去のやりとりは記録にしない。
   * `repos` は `repos.json` の全リポジトリ。ほかのリポジトリへの操作に短縮名を付けるのに使う。
   * issue と PR を変えうるコマンド（`gh pr …`・`git push` など）の結果が届いたか、PR（URL か `#<番号>`）のあるメッセージを受けたら、
   * 問い合わせ直すリポジトリと、その時刻より後に問い合わせ始めていれば重ねない時刻を `refresh` に渡す。
   * 1 回に読むのは追記分の頭の一定の量（`readAppendedBytes`）まで。`until`（`performance.now()`）を過ぎたら、読んだ行の所までにする。
   * `more` は読み残しがあって続けて読めるか。
   */
  private async readTranscript(
    record: PersonaRecord,
    repo: Repo,
    directory: Directory,
    repos: Repo[],
    refresh: (repo: Repo, since: number) => void = () => undefined,
    until = Infinity,
  ): Promise<{ more: boolean; claim: Promise<void> | null }> {
    const nothing = { more: false, claim: null };
    if (!record.sessionId) return nothing;
    const path = transcriptPath(this.profile(record).dir, repo.path, record.sessionId);
    const before = record.transcript;
    const same = before !== null && before.sessionId === record.sessionId;
    // セッションが替わったら頭から読む
    const mark = same ? before : freshMark(record.sessionId);
    const read = await readAppendedBytes(path, mark.offset);
    if (!read) return nothing;
    // 人格の記録に追記がなければ、人格の記録は読まずに、サブエージェントの記録だけを読む（読み取り位置のほかのフィールドはそのまま）
    const idle = same && !read.reset && read.offset === mark.offset;
    // 位置の記録がない、またはファイルが作り直された。過去のやりとりを記録にしない（途中で止めた読み取りの続きも）
    const fresh = before === null || read.reset;
    const quiet = fresh || (same && before.quiet === true);
    // サブエージェントの記録の読み取り位置。セッションが替わったら頭から読む（人格の記録が作り直されたときも）
    const subMarks = same && !read.reset ? before.subagents : undefined;
    // 初めて読む人格、人格の記録が作り直されたとき、セッションが替わったときは、読んだ時刻を覚え、サブエージェントの記録のそれより前の行を記録にしない。
    // 同じセッションの続きは前に覚えた時刻のまま。den が始めたセッション（freshMark で書いた頭から読む記録）は 0（すべて記録にする）。
    // 同じセッションで時刻を覚えていない位置（覚える前の den が書いた位置）は、今の時刻を覚える
    const since = same && !read.reset ? (before.subagentsSince ?? this.now()) : this.now();
    const sends = quiet ? {} : { ...mark.sends };
    const commands = quiet ? {} : { ...mark.commands };
    // 検出した記録は、読み取り位置と一緒に最後にまとめて書く
    const found: NewEvent[] = [];
    /** URL のない issue の作成の記録の `{repo_full}`。 */
    const pendingRepos = new Map<NewEvent, string>();
    /** PR の作成の記録（ルールの継いだ元が `pr-create` のもの）。 */
    const pullCreates = new Set<NewEvent>();
    /** 使ったツールとスキルの名前（見つけた順）と、名前ごとに一番新しい時刻の呼び出し。 */
    const named = new Map<string, Extract<TalkItem, { kind: "named" }>>();
    /** サブエージェントの記録に足す、どのサブエージェントかのフィールド。人格自身の記録では空。 */
    let agentDetail: EventDetail = {};
    const add = (kind: EventKind, text: string, tags: readonly string[], at: number, url: string | null, detail: EventDetail) => {
      found.push({ kind, text, tags: [...tags], at, url, ...detail, ...agentDetail });
    };
    // 共通のフィールド。記録にセッションがなければ、読んでいるトランスクリプトのセッション
    const common = (meta: RowMeta, toolUseId: string | null = null): EventDetail => ({
      ...meta,
      session_id: meta.session_id ?? record.sessionId ?? undefined,
      ...(toolUseId ? { tool_use_id: toolUseId } : {}),
    });
    // 前に解析を打ち切った、まだ読んでいない行。本文の頭からの位置にする
    const relative = (lines: number[] | undefined) => (fresh ? [] : (lines ?? []).filter((at) => at >= read.start).map((at) => at - read.start));
    // 解析は Worker で走らせる。時間のかかる行・例外の行は飛ばして読み進め、ログに残す。`until` を過ぎたら今の行の後で止め、続きは次の見回りで読む
    // 結果を待っているツールの呼び出しは、途中で止めた記録にしない読み取りの続きでも引き継ぐ
    const parsed = idle
      ? IDLE_OUTCOME
      : await this.analyzer.talk(
      read.bytes,
      {
        sends: new Set(Object.keys(sends)),
        commands,
        rules: fresh ? {} : mark.rules,
        uses: fresh ? {} : mark.uses,
        tools: fresh ? {} : mark.tools,
        refreshes: fresh ? {} : mark.refreshes,
      },
      { until, slow: relative(mark.slow), skip: relative(mark.skip) },
    );
    for (const skip of parsed.skipped) console.error(`talk: ${record.id} のトランスクリプトの ${read.start + skip.at} バイト目の行を${skipText(skip)}`);
    /**
     * 検出したもの 1 つを記録にする。`silent` なら記録にしない（名前は検出して一覧に入れる）。`pendingCommands` は結果を待っている `gh pr edit` の表
     * （人格の記録とサブエージェントの記録で別に持つ）。
     */
    const handle = async (item: TalkItem, silent: boolean, pendingCommands: Record<string, GitOp[]>): Promise<void> => {
      // 送り主のアドレスと名前の対応は、過去のやりとりからも覚える
      if (item.kind === "received" && item.address !== null && item.from) this.peers.learn(item.address, item.from);
      // 使ったツールとスキルの名前は、過去のやりとりからも検出して一覧に入れる
      if (item.kind === "named") {
        const key = JSON.stringify([item.name.kind, item.name.server, item.name.name]);
        const before = named.get(key);
        if (!before || (item.at !== null && (before.at === null || item.at > before.at))) named.set(key, item);
        return;
      }
      // サブエージェントの発言は、読み取り位置に残して結果の要約の元にする（readSubagents）
      if (silent || item.kind === "said") return;
      const commands = pendingCommands;
      const at = item.at ?? this.now();
      if (item.kind === "send") {
        sends[item.id] = {
          to: item.to,
          ...(item.summary !== null ? { summary: item.summary } : {}),
          ...(item.message ? { hash: item.message.hash, body: item.message.body } : {}),
        };
      } else if (item.kind === "received") {
        const from = item.from || item.address;
        const name = from ? await directory.resolve(from) : null;
        // 相手の人格は origin.from で引き、なければ origin.name で引く
        const peer = (item.peerAddress !== null ? await directory.persona(item.peerAddress) : null) ?? (item.from ? await directory.persona(item.from) : null);
        add("talk", talkText(name, RECEIVED), ["talk"], at, null, {
          ...common(item.meta),
          ...talkDetail("received", peer, item.peerAddress, name ?? (item.from || null)),
          ...(item.message ? { msg_hash: item.message.hash, body: item.message.body } : {}),
        });
        // 本文に PR（URL か `#<番号>`）があれば問い合わせ直す。担当のセッションには den のフックがないので、PR を出した通知でコンソールに早く出す
        // コマンドの結果と同じく、受けた時刻の少し前から後に問い合わせ始めていれば重ねない（受けた直後に始まった問い合わせは新しい PR を取りこぼしうる）
        for (const target of item.message ? messageTargets(item.message.body) : []) {
          const found = workRepo(target, null, record, repos);
          if (found) refresh(found, at - REFRESH_MARGIN);
        }
      } else if (item.kind === "result") {
        const send = sends[item.id];
        delete sends[item.id];
        const name = send === undefined ? null : await directory.resolve(send.to);
        const detail: EventDetail = {
          ...common(item.meta, item.id),
          ...(send ? talkDetail("sent", await directory.persona(send.to), stripRef(send.to), name) : { direction: "sent" }),
          ...(send?.hash !== undefined ? { msg_hash: send.hash } : {}),
          ...(send?.summary !== undefined ? { summary: send.summary } : {}),
          ...(send?.body !== undefined ? { body: send.body } : {}),
        };
        if (item.error === null) add("talk", talkText(name, SENT), ["talk"], at, null, detail);
        else add("talk", talkText(name, refused(item.error) ? REFUSED : UNDELIVERED), ["talk", "alert"], at, null, detail);
      } else if (item.kind === "blocked") {
        add("blocked", item.text, ["claude", "alert"], at, null, {
          ...common(item.meta, item.id),
          ...toolDetail(item.tool, item.failed),
          ...(item.detail.reasonCode !== null ? { reason_code: item.detail.reasonCode } : {}),
          ...(item.detail.category !== null ? { category: item.detail.category } : {}),
          ...(item.detail.reason !== null ? { reason: item.detail.reason } : {}),
        });
      } else if (item.kind === "command") {
        commands[item.id] = item.ops;
      } else if (item.kind === "github") {
        delete commands[item.id];
        // 本文かタイトルを書き換えた issue と PR は、書き換えを記録する（フックで記録した呼び出しは重ねない）。
        // den の起動より前と、書き換えを覚える間より古い書き換えは記録しない（トランスクリプトを頭から読み直したときに、古い書き換えをまとめて記録しない）
        // 時刻のない記録は、いつの書き換えか分からないので記録しない
        const recent = item.at !== null && item.at >= this.startedAt && item.at >= this.now() - REREAD_SHOWN_MS;
        for (const action of recent ? item.actions : []) {
          const found = workRepo({ repo: action.repo, path: null }, item.meta.cwd, record, repos);
          if (found) this.noteRewrite(found, action.number, item.id);
        }
      } else if (item.kind === "rules") {
        const context = ruleContext(repo, repos);
        for (const match of item.matches) {
          // 差し込みで例外を投げた記録だけを飛ばし、ほかの記録と読み取り位置は進める
          let event: ReturnType<typeof renderMatch>;
          try {
            event = renderMatch(match, context, true);
          } catch (error) {
            console.error(`talk: ${record.id} の :${match.rule ?? "?"} の記録を作れませんでした（${errorHead(error)}）`);
            continue;
          }
          if (event === null) continue;
          add(event.kind, event.text, event.tags, at, event.url, {
            ...common(item.meta, item.id),
            ...toolDetail(item.tool, item.failed),
            ...partDetail(item.tool, match.part),
            ...(event.rule !== null ? { rule: event.rule } : {}),
            // 取り出したタイトルは、URL のない記録にだけ入れる。URL があれば、GitHub のタイトルを写す・書き足す
            ...(event.title !== undefined && event.url === null ? { title: event.title } : {}),
          });
          // URL のない issue の作成（`gh issue create`。:create-assign で書き換えたものも）のリポジトリ。記録には持たない
          if (event.url === null && event.repo !== undefined && (match.base ?? match.rule) === "issue-create") pendingRepos.set(found.at(-1)!, event.repo);
          if (event.url !== null && (match.base ?? match.rule) === PULL_CREATE_RULE) pullCreates.add(found.at(-1)!);
        }
      } else if (item.kind === "refresh") {
        for (const target of item.targets) {
          const found = workRepo(target, item.meta.cwd, record, repos);
          // 結果の行はフックの後に書かれることがあるので、結果の時刻の少し前から後に問い合わせ始めていれば重ねない
          if (found) refresh(found, at - REFRESH_MARGIN);
        }
      } else if (item.kind === "used") {
        if (item.use.tool === "den") {
          // 相手の呼び名とリポジトリは、記録を書くときの den の人格とリポジトリで決める
          const target = (item.use.op === "turn_on" || item.use.op === "turn_off") && item.use.id !== null ? await this.resolve(item.use.id).catch(() => null) : null;
          const event = denEvent(
            item.use,
            item.failed,
            () => (target ? sessionName(target[1], target[0].role) : null),
            (name) => repos.find((row) => row.name === name || row.fullName.toLowerCase() === name.toLowerCase())?.fullName ?? null,
          );
          add(event.kind, event.text, event.tags, at, event.url, {
            ...common(item.meta, item.id),
            ...toolDetail(item.tool, item.failed),
            ...(event.findings ? { findings: event.findings } : {}),
          });
          // 回を記録した人格と時刻を残す。スキルの回の引数は、これでその人格のレビューのスキルの呼び出しの記録から引く（listFindings）
          const done = item.use.op === "record_findings" && !item.failed ? item.use.done : undefined;
          if (done?.round !== undefined && done.pr !== null && this.findings.noteRecorder(done.repo_full, done.issue, done.round, record.id, at)) this.bumpFindingsOf(done.repo_full, repos);
          return;
        }
        if (item.use.tool === "review") {
          const event = reviewEvent(item.use, item.failed, repo.fullName);
          // サブエージェントの呼び出しは人格の記録より後に読むので、記録済みの回の引数が替わることがある。そのときはコンソールに読み直させる
          const target = item.use.repo ?? repo.fullName;
          if (!item.failed && this.findings.recordedSince(target, item.use.pr, record.id, at)) this.bumpFindingsOf(target, repos);
          add(event.kind, event.text, event.tags, at, event.url, { ...common(item.meta, item.id), ...toolDetail(item.tool, item.failed) });
          return;
        }
        const event = useEvent(item.use, item.failed);
        add(event.kind, event.text, event.tags, at, event.url, { ...common(item.meta, item.id), ...toolDetail(item.tool, item.failed) });
      } else {
        const name = await directory.find(item.text);
        const peer = name === null ? null : await directory.persona(name);
        add("talk", talkText(name, refused(item.text) ? REFUSED : UNDELIVERED), ["talk", "alert"], at, null, {
          ...common(item.meta),
          ...talkDetail("sent", peer, null, name),
        });
      }
    };
    for (const item of parsed.items) await handle(item, quiet, commands);
    // サブエージェントの記録。人格の記録を読み終えたときだけ読む（人格の記録の読み残しを先に読む）
    // 人格の記録を初めて読んだ時刻（since）より前のサブエージェントの行は記録にしない
    const subagents = parsed.done && !read.more ? await this.readSubagents(
            record,
            path,
            subMarks,
            since,
            until,
            handle,
            (detail) => {
              agentDetail = detail;
            },
            (event) => found.push(event),
          )
        : null;
    agentDetail = {};
    // 人格の記録にもサブエージェントの記録にも変わりがなければ書かない。サブエージェントの読み残しがあれば、続けて読ませる
    // 覚えていなかった初めて読んだ時刻は、今の読み取りで書く（次の見回りで時刻が動かないように）
    if (idle && (subagents === null || !subagents.changed) && mark.subagentsSince !== undefined) return { ...nothing, more: subagents?.more === true };
    // 読み残しがあるか（時間で止めた、1 回に読む量で止めた）
    const unfinished = !parsed.done || read.more;
    const absolute = (lines: number[]) => lines.map((at) => read.start + at);
    const subagentMarks = subagents === null ? subMarks : subagents.marks;
    const withSubagents = (base: TranscriptMark): TranscriptMark => {
      const { subagents: _, subagentsSince: __, ...rest } = base;
      return {
        ...rest,
        ...(subagentMarks && Object.keys(subagentMarks).length ? { subagents: subagentMarks } : {}),
        subagentsSince: since,
      };
    };
    // 人格の記録に追記がなければ、読み取り位置はサブエージェントの分だけを変える
    const next: TranscriptMark = idle ? withSubagents(mark) : withSubagents({
      sessionId: record.sessionId,
      // 途中で止めたら、読んだ所までの位置にする
      offset: parsed.done ? read.offset : read.start + parsed.next,
      compactions: (fresh ? 0 : mark.compactions) + parsed.compactions,
      sends,
      commands,
      // 初めて読む人格の過去の呼び出しは、結果が後から届いても記録にしない。読み残しがあるあいだは引き継ぐ
      rules: quiet && !unfinished ? {} : parsed.rules,
      uses: quiet && !unfinished ? {} : parsed.uses,
      tools: parsed.tools,
      refreshes: quiet && !unfinished ? {} : parsed.refreshes,
      ...(quiet && unfinished ? { quiet: true as const } : {}),
      // まだ読んでいない、解析を打ち切った行は、次の読み取りで待たずにそのまま扱う
      ...(parsed.slow.length ? { slow: absolute(parsed.slow) } : {}),
      ...(parsed.skip.length ? { skip: absolute(parsed.skip) } : {}),
    });
    // サブエージェントの記録は、頼んだ人格の記録と時刻の順に混ぜる（同じ時刻なら検出した順）。サブエージェントの記録がなければ検出した順のまま
    if (found.some((event) => event.agent !== undefined)) found.sort((a, b) => a.at - b.at);
    // github の記録のタイトルは書く直前に引く。引いてから書くまでの間に待ちを挟まないので、その間に問い合わせが終わって書き足しを取りこぼすことはない
    const titleOf = this.titleLookup();
    for (const event of found) {
      const title = event.kind === "github" && event.url ? titleOf(event.url) : null;
      if (title !== null) event.title = title;
    }
    // 記録と読み取り位置を 1 つのトランザクションで書く。書けなければ記録も変えず、次の見回りで読み直す
    // 人格が立てた issue も、同じトランザクションで書く
    // ツールとスキルの一覧と、一覧になかった名前の全体の記録も、同じトランザクションで書く
    // 初めて読む人格の過去の分と、一覧を作ってから 1 日の間（時刻の分からないものも）の記録は、検出して一覧に入れるだけで記録にしない
    let created = new Set<string>();
    let discovered: Array<Extract<TalkItem, { kind: "named" }>> = [];
    const now = this.now();
    const uses = [...named.values()];
    const who = sessionName(repo, record.role);
    let toolsCreated = this.toolsCreated;
    let started = false;
    this.events.database.transaction(() => {
      this.events.addFromTranscript(record.id, found, next);
      if (uses.length > 0) {
        // 一覧は、初めて名前を見つけたときに作る。作った時刻を今にし、全体の記録に収集し始めたことを残す
        toolsCreated ??= this.events.toolsState()?.created_at ?? null;
        if (toolsCreated === null) {
          toolsCreated = this.events.putToolsCreatedAt(now);
          this.events.addShared(null, { at: now, kind: "tool", text: "ツールとスキルを収集し始めた（1 日は、見つけても記録しない）", tags: ["tool"], url: null });
          started = true;
        }
        const quietUntil = toolsCreated + TOOLS_QUIET_MS;
        const added = new Set(this.events.addTools(uses.map((use) => use.name), now));
        discovered = uses.filter((use) => added.has(use.name) && !quiet && use.at !== null && use.at >= quietUntil);
        for (const use of discovered) {
          this.events.addShared(null, { at: now, kind: "tool", text: `${foundText(use.name)}（${who}）`, tags: ["tool"], url: null, session_id: common(use.meta).session_id, tool_use_id: use.id });
        }
      }
      created = this.creators.record(record.id, found, (event) => pendingRepos.get(event) ?? null);
    })();
    // 書けたら、一覧を作った時刻を覚えておく
    this.toolsCreated = toolsCreated;
    // 人格が立てた issue は Ready になり、list_work が変わる。repos.json のリポジトリなら、その owner/repo の書き方で知らせる
    for (const key of created) {
      const target = repos.find((row) => row.fullName.toLowerCase() === key);
      if (target) this.workState.touch(target.fullName);
    }
    // 番号の分からない作成は、持っている結果の issue とすぐに比べる（作成の後の問い合わせを、先に済ませていることがある）
    for (const key of new Set(pendingRepos.values())) {
      const target = repos.find((row) => row.fullName.toLowerCase() === key.toLowerCase());
      if (target) this.linkCreations(target.fullName);
    }
    if (found.length > 0 || discovered.length > 0 || started) this.changes.notify();
    // issue なしで出した、人格のリポジトリの PR は、キューに入れて対応中にする（#786）。PR を引くのでロックの外で走らせ、ここでは終わりを待たない
    // 入れるかをまだ決めていない PR（作った人格の表にないもの）だけ。番号ごとに最初の作成の記録の時刻
    const pulls = new Map<number, number>();
    for (const event of found) {
      const pull = pullCreates.has(event) && event.url ? createdPull(event.url) : null;
      if (pull && pull.repo === repo.fullName.toLowerCase() && !pulls.has(pull.number) && !this.pullCreators.has(pull)) pulls.set(pull.number, event.at);
    }
    const claim = pulls.size > 0 ?this.claimCreatedPulls(record, repo, pulls).catch((error) => console.error(`work: ${record.id} の PR をキューに入れられません:`, error)) : null;
    // 自分でマージした PR のうち、GitHub が issue を閉じないもの（向き先がデフォルトブランチ以外）を知らせる
    const merged = found.filter((event) => event.kind === "github" && event.url && event.text.endsWith("をマージ")).map((event) => event.url!);
    if (merged.length > 0) this.noticeUnclosed(record, merged).catch((error) => console.error(`notices: ${record.id} のマージのお知らせを作れません:`, error));
    record.transcript = next;
    return { more: (parsed.done && read.more) || subagents?.more === true, claim };
  }

  /**
   * 人格のセッションのサブエージェントの記録（`subagents.ts`）の追記分を読み、検出したものを `handle` に渡して頼んだ人格の記録にする（#811）。
   * 検出するのは、権限の判断でブロックされた操作・コマンドフィルター・ツールとスキルの使用（Web の閲覧も）。人格どうしのメッセージは検出しない。
   * 記録には `setDetail` で、どのサブエージェントか（id、スキルの名前か種類、頼んだときの説明）を足す。
   * 返し終えた発言（`message.id` ごと）ごとに、その文か `SubagentHandback` の `message` を元に結果の要約の記録を 1 件足す（要約は `messages.ts` が後から書く）。
   * 初めて見るサブエージェントは頭から読む。`since`（人格の記録を初めて読んだ時刻。0 ならなし）より前の行（ツールの使用は呼び出しの行）は記録にせず、結果の要約の記録も出さない。
   * 記録と meta.json は、大きさと更新時刻が前と同じなら開かない。
   * `marks` は新しい読み取り位置（なくなった記録の位置は外す）、`changed` は位置が変わったか、`more` は時間や 1 回に読む量で止めて読み残しがあるか。
   */
  private async readSubagents(
    record: PersonaRecord,
    transcript: string,
    before: Readonly<Record<string, SubagentMark>> | undefined,
    since: number,
    until: number,
    handle: (item: TalkItem, silent: boolean, commands: Record<string, GitOp[]>) => Promise<void>,
    setDetail: (detail: EventDetail) => void,
    emit: (event: NewEvent) => void,
  ): Promise<{ marks: Record<string, SubagentMark>; changed: boolean; more: boolean }> {
    const kept = { ...(before ?? {}) };
    const outOfTime = () => performance.now() > until;
    // 初めて読んだ時刻より前の行か（時刻のない行も前とみなす）
    const past = (at: number | null | undefined) => since > 0 && (at === null || at === undefined || at < since);
    // 時間を使い切っていたら、探すのも次の見回りに回す
    if (outOfTime()) return { marks: kept, changed: false, more: true };
    const listed = await subagentFiles(transcript, undefined, (dir, code) => this.logSubagentDir(dir, code));
    // 一覧を読めなければ、位置はそのまま（なくなった記録と取り違えて、次に頭から読み直さない）
    if (listed === null) return { marks: kept, changed: false, more: false };
    const { files, truncated, failed } = listed;
    const marks: Record<string, SubagentMark> = {};
    const listedKeys = new Set(files.map((file) => file.key));
    // 上限で一覧から外れた記録と、読めなかったディレクトリの下の記録の位置は残す。なくなった記録の位置は外す
    const shielded = (key: string) => truncated || failed.some((prefix) => key.startsWith(prefix));
    let changed = false;
    for (const [key, mark] of Object.entries(kept)) {
      if (listedKeys.has(key)) continue;
      if (shielded(key)) marks[key] = mark;
      else changed = true;
    }
    let more = false;
    for (const file of files) {
      const prev = before?.[file.key];
      // 時間を使い切ったら、残りは次の見回りで読む（後で読んでも、初めて読んだ時刻で過去の分を決める）
      if (outOfTime()) {
        if (prev) marks[file.key] = prev;
        more = true;
        continue;
      }
      // 記録の大きさと更新時刻が前と同じなら開かない（記録が止まっている）
      const stamp = await fileStamp(file.path);
      if (stamp === null) {
        if (prev) marks[file.key] = prev;
        continue;
      }
      const unchanged = prev !== undefined && prev.size === stamp.size && prev.mtime === stamp.mtime;
      const read = unchanged ? null : await readAppendedBytes(file.path, prev?.offset ?? 0);
      if (!unchanged && !read) {
        if (prev) marks[file.key] = prev;
        continue;
      }
      // 作り直された記録は頭から読み、結果を待つものは捨てる
      const base = prev && !read?.reset ? prev : undefined;
      // meta.json（と forked-skill.json）は、更新時刻が前と同じなら読み直さない
      const metaStamp = await subagentMetaStamp(file);
      const meta = base?.meta && base.meta.stamp === metaStamp ? base.meta : { stamp: metaStamp, ...(await subagentMeta(file)) };
      const detail: EventDetail = {
        agent: file.id,
        ...(meta.name !== null ? { agent_name: meta.name } : {}),
        ...(meta.description !== null ? { agent_description: meta.description } : {}),
      };
      const commands: Record<string, GitOp[]> = { ...(base?.commands ?? {}) };
      // 今の発言（message.id ごと）。返し終えた発言の文か handback の message が読めたら、結果の要約の記録を 1 件出す
      let current = base?.last ? { ...base.last } : undefined;
      const give = (said: NonNullable<SubagentMark["last"]>, text: string) => {
        said.returned = true;
        said.text = null; // 出したら本文は捨てる
        // 初めて読んだ時刻より前の発言なら、出したことにだけする
        if (past(said.at)) return;
        // 要約は messages.ts が後から summary に書く。本文（body）は要約の元の、伏せた発言
        emit({
          kind: "tool",
          text: SUBAGENT_RETURNED_TEXT,
          tags: ["claude"],
          at: said.at ?? this.now(),
          url: null,
          ...(record.sessionId ? { session_id: record.sessionId } : {}),
          ...detail,
          body: text,
        });
      };
      let offset = base?.offset ?? 0;
      let rest: TalkRest = { rules: base?.rules ?? {}, uses: base?.uses ?? {}, tools: base?.tools ?? {}, refreshes: base?.refreshes ?? {} };
      let done = true;
      let slow = base?.slow ?? [];
      let skip = base?.skip ?? [];
      if (read !== null && (read.reset || read.offset !== offset)) {
        // 前に解析を打ち切った、まだ読んでいない行。本文の頭からの位置にする
        const relative = (lines: number[]) => lines.filter((at) => at >= read.start).map((at) => at - read.start);
        const parsed = await this.analyzer.talk(read.bytes, { commands, ...rest }, { until, sidechain: true, slow: relative(slow), skip: relative(skip) });
        for (const skip of parsed.skipped) console.error(`talk: ${record.id} のサブエージェント ${file.id} の記録の ${read.start + skip.at} バイト目の行を${skipText(skip)}`);
        setDetail(detail);
        for (const item of parsed.items) {
          if (item.kind === "said") {
            // 発言（伏せて切ったもの）は message.id ごとに覚える。新しい発言の行が来たら前の発言の文は使わない
            // （返し終えた発言に文も handback もなければ、結果の要約の記録は出さない）
            // message.id のない行は、結果の要約の記録を出した後の行から新しい発言とみなす
            if (current && (current.id !== item.id || (item.id === null && current.returned))) current = undefined;
            current ??= { at: item.at, id: item.id, text: null, final: false, returned: false };
            if (item.at !== null) current.at = item.at;
            if (item.text !== null && !current.returned) current.text = item.text;
            if (item.final) current.final = true;
            // 返し終えた発言の文か handback の message が読めたら出す。thinking だけの行では出さず、文の行を待つ
            if (current.final && !current.returned && current.text !== null) give(current, current.text);
            continue;
          }
          // 人格どうしのメッセージは検出しない
          if (item.kind === "send" || item.kind === "result" || item.kind === "received" || item.kind === "notice") continue;
          // 初めて読んだ時刻より前の行は記録にしない。ツールの使用は、結果が後から届いても呼び出しの時刻で決める
          const happened = "tool" in item && item.tool?.at !== undefined ? item.tool.at : item.at;
          await handle(item, past(happened), commands);
        }
        setDetail({});
        offset = parsed.done ? read.offset : read.start + parsed.next;
        rest = restOf(parsed);
        slow = parsed.slow.map((at) => read.start + at);
        skip = parsed.skip.map((at) => read.start + at);
        done = parsed.done && !read.more;
        if (!done) more = true;
      }
      const next: SubagentMark = {
        offset,
        rules: rest.rules,
        uses: rest.uses,
        tools: rest.tools,
        refreshes: rest.refreshes,
        commands,
        // 読み残しがあれば、大きさと更新時刻を覚えない（次の見回りで続きを読む）
        ...(done ? { size: stamp.size, mtime: stamp.mtime } : {}),
        meta,
        ...(current ? { last: current } : {}),
        ...(slow.length ? { slow } : {}),
        ...(skip.length ? { skip } : {}),
      };
      marks[file.key] = next;
      if (!prev || JSON.stringify(prev) !== JSON.stringify(next)) changed = true;
    }
    return { marks, changed, more };
  }

  /** 読めないサブエージェントの記録のディレクトリを den のログに残す。ディレクトリと code ごとに、読めない記録のログと同じ間隔を空ける。 */
  private logSubagentDir(dir: string, code: string): void {
    const key = `${dir}\n${code}`;
    const logged = this.subagentDirLogs.get(key);
    if (logged !== undefined && Date.now() - logged < READ_FAILURE_LOG) return;
    console.error(`talk: サブエージェントの記録のディレクトリ ${dir} を読めません（${code}）。中の記録の位置はそのまま残します`);
    this.subagentDirLogs.set(key, Date.now());
  }

  /** 宛先や送り主のアドレスを、den が知っている人格の名前、なければ受けたメッセージで覚えた送り主の名前に直す。 */
  private directory(entries: Array<[PersonaRecord, Repo]>, byJob: Map<string, Agent>): Directory {
    const people = entries.map(([record, repo]) => ({ record, name: sessionName(repo, record.role) }));
    const bridges = new Map<string, Promise<string | null>>();
    const bridgeOf = (record: PersonaRecord) => {
      if (!record.jobId) return Promise.resolve(null);
      const key = jobKey(record.group, record.jobId);
      if (!bridges.has(key)) bridges.set(key, this.readBridgeId(record.jobId, this.profile(record).dir));
      return bridges.get(key)!;
    };
    // アドレスを den の人格と突き合わせる
    const atAddress = async (to: string): Promise<{ record: PersonaRecord; name: string } | null> => {
      const address = addressOf(to);
      if (address === null) return null;
      for (const person of people) {
        if (address.kind === "uds" && address.pid !== null && this.processOf(person.record, byJob) === address.pid) return person;
        if (address.kind === "bridge" && (await bridgeOf(person.record)) === address.session) return person;
      }
      return null;
    };
    const resolve = async (raw: string): Promise<string | null> => {
      const to = stripRef(raw);
      if (addressOf(to) === null) return to;
      // den の人格でなければ、受けたメッセージで覚えた送り主の名前
      return (await atAddress(to))?.name ?? this.peers.nameOf(to);
    };
    const persona = async (raw: string): Promise<string | null> => {
      const to = stripRef(raw.trim());
      const hit = await atAddress(to);
      if (hit) return hit.record.id;
      // 名前（アドレスなら、受けたメッセージで覚えた送り主の名前）を、den の人格の名前と比べる
      const name = addressOf(to) === null ? to : this.peers.nameOf(to);
      return name === null ? null : (people.find((person) => person.name === name)?.record.id ?? null);
    };
    const find = async (text: string): Promise<string | null> => {
      const byLength = [...people].sort((a, b) => b.name.length - a.name.length);
      const named = byLength.find(({ name }) => text.includes(name));
      if (named) return named.name;
      for (const address of addressesIn(text)) {
        const name = await resolve(address);
        if (name !== null) return name;
      }
      return /#\d+ - /.exec(text)?.[0] ?? null; // issue の担当（名前が `#<番号> - ` で始まる）
    };
    return { resolve, find, persona, bridge: bridgeOf };
  }

  /**
   * 記録を `personas.json` に保存し、読み取り位置を `den.db` に書く。読み取り位置は保存の後に書く。
   * 間で止まっても、記録の新しいセッションと読み取り位置のセッションが食い違うだけで、新しいセッションを頭から読む（den が始めたセッションの読み方と同じ）。
   */
  private async persist(record: PersonaRecord): Promise<void> {
    this.store.put(record);
    await this.store.save();
    this.events.putMark(record.id, record.transcript);
  }

  /**
   * 操作は 1 つずつ実行する。枠の計算と起動の間に別の操作が入らないようにする。
   * `bump` なら、操作が終わったときに一覧のリビジョンを増やす。途中で失敗しても、何かを変えた可能性があるので増やす。
   */
  private locked<T>(run: () => Promise<T>, bump = true): Promise<T> {
    const result = this.queue.then(run, run);
    this.queue = result.catch(() => undefined);
    if (!bump) return result;
    return result.finally(() => this.bumpPersonas());
  }

  /** 人格の一覧のリビジョンを 1 増やし、変化を知らせる。 */
  private bumpPersonas(): void {
    this.personasRev++;
    this.changes.notify();
  }

  /** 人格の起動を待ち始める。変化を待っているコンソールがあれば、起動の終わりを `STARTING_CHECK` ごとに確かめる。 */
  private markStarting(id: string): void {
    this.starting.set(id, this.now());
    this.watchStarting();
  }

  /**
   * 接続中の人格がいて、変化を待っているコンソールがあるあいだ、`STARTING_CHECK` ごとに接続中の人格の状態を確かめる（起動を待つ処理）。
   * 接続したと分かれば `stateOf` が一覧のリビジョンを増やす。起動の終わりを次の見回りまで待たせない。
   */
  private watchStarting(): void {
    if (this.startingTimer || this.starting.size === 0) return;
    this.startingTimer = setInterval(() => {
      if (this.starting.size === 0 || this.changes.waiting === 0) {
        clearInterval(this.startingTimer!);
        this.startingTimer = null;
        return;
      }
      if (this.startingCheck) return;
      this.startingCheck = true;
      this.checkStarting()
        .catch((error) => console.error("personas:", error))
        .finally(() => {
          this.startingCheck = false;
        });
    }, STARTING_CHECK);
    this.startingTimer.unref?.();
  }

  /** 接続中の人格の状態を読む。読むだけで、変われば `stateOf` が一覧のリビジョンを増やす。 */
  private async checkStarting(): Promise<void> {
    // ひと眠りの途中の人格は、終わるまで起動の終わりとみなさないので見ない
    const records = [...this.starting.keys()].flatMap((id) => {
      const record = this.napping.has(id) ? undefined : this.store.get(id);
      return record ? [record] : [];
    });
    if (records.length === 0) return;
    // ハートビートのファイルだけを先に読み、起動の終わりらしい（起動の後にハートビートがある、か待ちきれない）人格がいるときだけ claude agents で確かめる
    const heartbeats = await Promise.all(records.map((record) => readHeartbeat(this.logPath(record.id))));
    const likely = records.flatMap((record, index) => {
      const since = this.starting.get(record.id);
      if (since === undefined) return [];
      const sent = heartbeats[index]!.lastSentAt;
      return (sent !== null && sent >= since) || this.now() - since >= STARTING_TIMEOUT ? [[record, heartbeats[index]!] as const] : [];
    });
    if (likely.length === 0) return;
    const byJob = await this.agentsOf(likely.map(([record]) => record));
    for (const [record, heartbeat] of likely) {
      if (this.starting.has(record.id)) this.stateOf(record.id, this.processOf(record, byJob), heartbeat);
    }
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
    const stop = this.changes.subscribe(() => {
      this.watchStarting();
      listener();
    });
    this.watchStarting();
    return stop;
  }

  /**
   * 連絡係が人格に送るお知らせ。オンラインの人格の、まだ知らせていないマージ権の記録を、人格ごとに 1 通にまとめて返し、知らせたことにする。
   * オフラインの人格の分は、オンラインになるまで取っておく。お知らせがなければ、届くか `maxMs` たつか `signal` が止められるまで待つ（時間切れなら空）。
   */
  async notices(maxMs = NOTICES_WAIT_MS, signal?: AbortSignal, gen: string | null = null): Promise<{ notices: Notice[] }> {
    // 起動し直す前の連絡係の待つコマンドは、ここで終わらせる（お知らせを渡さない）
    if (!this.acceptsNotice(gen)) throw new DenError("gone", "この待機スクリプトは、再起動する前の連絡係のものです");
    this.noticePolledAt = this.now();
    this.noticeWaits++;
    try {
      return await this.waitNotices(maxMs, signal, gen);
    } finally {
      this.noticeWaits--;
    }
  }

  /** 今の連絡係の待ちか（`Liaison.accepts`）。連絡係を持たない den では、どれも受ける。 */
  private acceptsNotice(gen: string | null): boolean {
    return !this.options.liaison || this.options.liaison.accepts(gen);
  }

  private async waitNotices(maxMs: number, signal: AbortSignal | undefined, gen: string | null): Promise<{ notices: Notice[] }> {
    const deadline = Date.now() + maxMs;
    /**
     * お知らせを読む。連絡係を起動し直す間（`holdNotices`）は読まずに空を返す。渡したお知らせを数える。
     * 待っている間に連絡係を起動し直していたら（前の連絡係の待ち）、読まずに `gone`（知らせたことにしない）。
     */
    const read = async (): Promise<{ notices: Notice[]; held: boolean; gone?: true }> => {
      if (!this.acceptsNotice(gen)) return { notices: [], held: false, gone: true };
      if (this.noticeHeld) return { notices: [], held: false };
      const result = await this.pendingNotices();
      if (result.notices.length > 0) this.noticeHanded++;
      for (const notice of result.notices) this.noticeHandedAt.set(notice.persona, this.now());
      return result;
    };
    while (true) {
      // 呼び出しが重なっても（連絡係が 2 つ動いたなど）、同じお知らせを 2 回返さないように 1 つずつ読む
      const { notices, held, gone } = await (this.noticeQueue = this.noticeQueue.then(read, read));
      if (gone) throw new DenError("gone", "この待機スクリプトは、再起動する前の連絡係のものです");
      if (notices.length > 0) return { notices };
      // 次に読み直すのは、マージ権の記録が増えたときか、人格の一覧が変わった（オフラインの人格がオンラインになったかもしれない）とき、起動し直しの間の止めが外れたとき。ほかの記録では読み直さない
      const mark = { merge: this.events.latestOfKind("merge"), personas: this.personasRev, reviews: this.reviewRev, held, hold: this.noticeHeld };
      while (true) {
        const generation = this.changes.generation;
        const left = deadline - Date.now();
        if (left <= 0 || signal?.aborted) return { notices: [] };
        await this.changes.wait(generation, mark.held ? Math.min(left, NOTICE_RECHECK_MS) : left, signal);
        if (this.events.latestOfKind("merge") !== mark.merge || this.personasRev !== mark.personas || this.reviewRev !== mark.reviews || this.noticeHeld !== mark.hold) break;
        if (!this.acceptsNotice(gen)) break; // 起動し直した。読み直して終わらせる
        // オンラインになったことが一覧のリビジョンに出ない間（見回りの前）も取りこぼさないよう、オフラインの人格の分は間をおいて確かめ直す
        if (mark.held && Date.now() - this.noticeCheckedAt >= NOTICE_RECHECK_MS) break;
      }
    }
  }

  /** 連絡係が最後に `GET /notices` を呼んだ時刻。まだなら null。連絡係が待ち続けているかの目安。 */
  get noticePolled(): number | null {
    return this.noticePolledAt;
  }

  /** 人格のプロセスと状態。プロセスがなければ、ハートビートを読まずに `offline`。 */
  private async liveState(record: PersonaRecord, byJob: Map<string, Agent>): Promise<{ pid: number | null; state: PersonaState }> {
    const pid = this.processOf(record, byJob);
    if (pid === null) return { pid, state: this.stateOf(record.id, null, NO_HEARTBEAT) };
    return { pid, state: this.stateOf(record.id, pid, await readHeartbeat(this.logPath(record.id))) };
  }

  /**
   * 連絡係を起動し直す間、お知らせを渡さない（`releaseNotices` まで）。読んでいる途中のお知らせが終わるのを待ち、その間にお知らせを渡したか、連絡係が待っていなければ、止めを外して false（起動し直さない）。
   */
  async holdNotices(): Promise<boolean> {
    const handed = this.noticeHanded;
    this.noticeHeld = true;
    await this.noticeQueue.catch(() => undefined);
    if (this.noticeHanded === handed && this.noticeWaits > 0) return true;
    this.releaseNotices();
    return false;
  }

  /** `holdNotices` の止めを外し、待っている連絡係に読み直させる。 */
  releaseNotices(): void {
    if (!this.noticeHeld) return;
    this.noticeHeld = false;
    this.changes.notify();
  }

  /**
   * まだ知らせていないマージ権の記録と検討の依頼のうち、オンラインの人格の分をお知らせにし、知らせたことにする。`held` はオフライン・接続中の人格の分が残っているか。
   * マージ権の記録は人格ごとに 1 通にまとめ、検討の依頼は 1 件ずつ 1 通にする。
   */
  private async pendingNotices(): Promise<{ notices: Notice[]; held: boolean }> {
    this.noticeCheckedAt = Date.now();
    const from = Math.min(this.noticeBase, ...this.noticed.values());
    const rows = this.events.ofKind("merge", from).filter(({ persona, event }) => event.seq > (this.noticed.get(persona) ?? this.noticeBase));
    /** 知らせる記録。マージを止めた記録（alert）は人格が自分で打ったコマンドのことなので、issue が閉じて外れた分（quiet）は人格の作業を変えないので、知らせない。 */
    const loud = ({ event }: (typeof rows)[number]) => !event.tags.includes("alert") && !event.tags.includes(QUIET);
    /** 人格の分を、最後の記録まで知らせたことにする。 */
    const skip = (persona: string, mine: typeof rows) =>
      this.noticed.set(persona, Math.max(this.noticed.get(persona) ?? this.noticeBase, mine[mine.length - 1]!.event.seq));
    if (!rows.some(loud) && this.reviews.length === 0) {
      for (const [persona, mine] of Map.groupBy(rows, (row) => row.persona)) skip(persona, mine);
      return { notices: [], held: false };
    }
    const entries = this.records(await this.availableRepos());
    const byJob = await this.agentsOf(entries.map(([record]) => record));
    const notices: Notice[] = [];
    let held = false;
    /** お知らせを受け取れる人格のプロセス。接続中とオフラインの人格は null。 */
    const reachable = async (record: PersonaRecord): Promise<number | null> => {
      const { pid, state } = await this.liveState(record, byJob);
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
      // 接続中の人格は、まだ受け取れないので接続し終わるまで取っておく
      const pid = await reachable(record);
      if (pid === null) {
        held = true;
        continue;
      }
      // 読んでいる間にオフラインになって外れた分を飛ばしていたら（resetAllMerge）、その位置より前には戻さない
      const unsent = sending.filter((row) => row.event.seq > (this.noticed.get(persona) ?? this.noticeBase));
      if (unsent.length > 0) {
        const address = await this.noticeAddress(record, pid);
        notices.push({ persona, to: sessionName(repo, record.role), address, text: noticeText(unsent.map((row) => row.event)) });
      }
      skip(persona, mine);
    }
    // 検討の依頼。一覧にいない人格の分は捨て、オフライン・接続中の人格の分はオンラインになるまで取っておく
    // 読んでいる間に足された依頼は、次に読む分として後ろに残す
    // 途中で投げたら、取り出した依頼をすべて戻し、次に読むときに作り直す。マージ権のお知らせはもう知らせたことにしたので、そのまま返す
    const taken = this.reviews;
    this.reviews = [];
    // 届けている間（await をはさむ）に同じ依頼が来ても重ねないよう、取り出した分を見せておく。戻すか届け終えたら外す（間に await はない）
    this.delivering = taken;
    const kept: typeof taken = [];
    const sent: Notice[] = [];
    /** `sent` の中の会議の依頼の位置と、その依頼。 */
    const meetingSent = new Map<number, Request>();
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
          if ((review.tick ?? -1) >= this.ticksRead) {
            kept.push(review);
            continue;
          }
          if (this.pullDoneBy(review.persona, review)) continue;
        }
        const entry = entries.find(([record]) => record.id === review.persona);
        if (review.kind === "nap") {
          // ひと眠りの声かけは、届ける直前に条件を見直す。オフラインの人格への声かけと、条件が外れた声かけは捨てる。接続中なら取っておく
          if (!entry) continue;
          const [record, repo] = entry;
          const { pid, state } = await this.liveState(record, byJob);
          if (state === "offline") continue;
          if (state === "starting") {
            kept.push(review);
            held = true;
            continue;
          }
          // コンソールから頼んだ声かけ（key は頼んだときのセッション）は、自動の条件を見ない。エラーの人格と、届ける前にひと眠りした（セッションが替わった）人格への声かけは捨てる
          if (review.key !== null) {
            if (state === "error" || record.sessionId !== review.key) continue;
          } else if (this.meetingKey !== null || !(await this.napDue(record, repo, working, this.now())) || !record.sessionId) {
            // 会議の間は、自動の声かけを届けない（会議の後に、条件がそろえばもう一度頼む）
            undue.push(record);
            continue;
          }
          const sessionId = record.sessionId!;
          sent.push({ persona: review.persona, to: sessionName(repo, record.role), address: await this.noticeAddress(record, pid!), text: review.text });
          delivered.push({ record, sessionId });
          continue;
        }
        if (review.kind === "stall") {
          // 手が止まったお知らせも、届ける直前に条件を見直す。接続中なら取っておき、外れていれば捨てて、次の見回りでもう一度見る
          if (!entry) continue;
          const [record, repo] = entry;
          const { pid, state } = await this.liveState(record, byJob);
          if (state === "starting") {
            kept.push(review);
            held = true;
            continue;
          }
          // 印を外した（入力が入った）後のお知らせも届けない
          if (record.sessionId !== review.key || record.stallNoticed?.sessionId !== review.key) continue;
          if (this.meetingKey !== null || !(await this.stallDue(record, repo, byJob, working, this.now()))) {
            unstalled.push({ record, key: review.key });
            continue;
          }
          sent.push({ persona: review.persona, to: sessionName(repo, record.role), address: await this.noticeAddress(record, pid!), text: review.text });
          poked.push({ record, sessionId: review.key });
          continue;
        }
        const pid = entry ? await reachable(entry[0]) : null;
        // 質問の答えと、指摘を替えたお知らせは、一覧にいない人格（リポジトリのディレクトリが一時ないなど）の分も捨てずに取っておく
        // （おいとましたら retire で、答えは捨て、指摘を替えたお知らせはメインに付け替える）
        if ((entry && pid === null) || (!entry && (review.kind === "answer" || review.kind === "finding"))) {
          kept.push(review);
          held = true;
        } else if (entry && pid !== null) {
          const [record, repo] = entry;
          const address = await this.noticeAddress(record, pid);
          // 見直しの間（await）に会議が終わっていたら、会議の依頼は届けない
          if (!this.liveRequest(review)) continue;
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
      this.reviews = mergeReviews(taken, this.reviews).filter((row) => this.liveRequest(row));
      return { notices, held: true };
    } finally {
      this.delivering = [];
    }
    // 届けている間に会議が終わっていたら、取っておいた会議の依頼は戻さない
    this.reviews = mergeReviews(kept, this.reviews).filter((row) => this.liveRequest(row));
    // 渡す直前にも、会議の依頼が今の会議のものかを確かめる
    notices.push(...sent.filter((_, index) => !meetingSent.has(index) || this.liveRequest(meetingSent.get(index)!)));
    for (const num of answered) {
      try {
        this.questions.markDelivered(num, this.now());
      } catch (error) {
        console.error(`questions: #q${num} を配信したことにできません:`, error);
      }
    }
    // 止めていた issue が閉じたお知らせは、届けたら待っている印を消す（届ける前に den が止まったら、起動した後の見回りで知らせ直す）
    if (unwaited.length > 0) {
      try {
        this.waits.drop(unwaited);
      } catch (error) {
        console.error("issue: 待っている issue の印を消せません:", error);
      }
    }
    // 指摘を替えたお知らせは、届けたら den.db から消す（den を起動し直しても届け直さない）
    if (noticed.length > 0) {
      try {
        this.findingNotices.drop(noticed);
      } catch (error) {
        console.error("findings: 届けた指摘のお知らせを消せません:", error);
      }
    }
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
      this.addEvent(record, "den", NAP_EVENT);
    }
    for (const record of undue) {
      delete record.napDelivered;
      delete record.napDeliveredAt;
    }
    if (undue.length > 0 || delivered.length > 0) void this.saveNaps(undue);
    if (unstalled.length > 0) void this.saveStalls(unstalled);
    // 届けた手が止まったお知らせは記録に残す（届ける途中でひと眠りしてセッションが替わったら残さない）
    for (const { record, sessionId } of poked) if (record.sessionId === sessionId) this.addEvent(record, "den", STALL_EVENT);
    return { notices, held };
  }

  /** 依頼がまだ生きているか。会議の依頼は、今の会議（`meetingKey`）のものだけ。日記の依頼は、まだ日記を待っている増やしのものだけ。ほかの依頼はいつも。 */
  private liveRequest(row: Request): boolean {
    if (row.kind === "split") return row.key !== null && this.splits.has(row.key);
    return row.kind !== "meeting" || (row.key !== null && row.key === this.meetingKey);
  }

  /**
   * ひと眠りの依頼を届けた・捨てたことを保存する。届ける直前の見直しで捨てた依頼（`undue`）は、頼んだフラグ（`napAsked`）も外す。その日のうちに、条件がそろえばもう一度頼む。
   * お知らせを待たせないよう、終わりは待たない。
   */
  private saveNaps(undue: PersonaRecord[]): Promise<void> {
    return this.locked(async () => {
      for (const record of undue) delete record.napAsked;
      await this.store.save();
    }, false).catch((error) => console.error("nap: ひと眠りの依頼を保存できません:", error));
  }

  /** 人格のセッションのアドレス。プロセスのソケットがあれば `uds:<パス>`、なければ Remote Control のセッション（`bridge:session_…`）、どちらもなければ null。 */
  private async noticeAddress(record: PersonaRecord, pid: number): Promise<string | null> {
    return this.addressFrom(pid, () => (record.jobId ? this.readBridgeId(record.jobId, this.profile(record).dir) : Promise.resolve(null)));
  }

  /** `noticeAddress` の内容。`bridge` はソケットがないときだけ読む。 */
  private async addressFrom(pid: number, bridge: () => Promise<string | null>): Promise<string | null> {
    const socket = await this.messagingSocket(pid);
    if (socket !== null) return `uds:${socket}`;
    const session = await bridge();
    return session === null ? null : `bridge:${session}`;
  }
}

/** 人格のセッションが、プロファイルの設定に許可がなくても確かめずに使える den のスキルとツール（`--allowedTools`）。 */
export const DEN_ALLOWED = ["Skill(den:oyasumi)", "Skill(den:hikitsugi)", "Skill(den:nap)", "mcp__plugin_den_den__*"];

/** ひと眠りで起こすセッションに、その回の日記だけを確かめずに読ませる許可（`--allowedTools`）。`file` は絶対パス。規則では `//` で始まる。 */
export function diaryReadRule(file: string): string {
  return `Read(/${file})`;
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

/** ひと眠りした新しいセッションへの最初の指示（`prompts/oyasumi.md`）。引き継ぎを読ませ、続きから始めさせる。前のセッションの URL があれば、先頭の段落にリンクを添える。指示は文で終える（末尾は「。」）。 */
export function oyasumiPrompt(file: string, previousUrl: string | null = null): string {
  return fillPrompt(oyasumiText, { diary: file, previousUrl });
}

/** bridge のセッション（`session_…`）の URL。なければ null。一覧の `session_url` と前のセッションの記録の `url`。 */
function sessionUrl(bridge: string | null): string | null {
  return bridge ? `https://claude.ai/code/${bridge}` : null;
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

function napLabel(hours: NapHours | null): string | null {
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

/** 自動のひと眠りを頼むお知らせの文（`prompts/nap.md`）。 */
export const NAP_TEXT = promptText(napText);
/** 手を止めたままの人格に送るお知らせの文（`prompts/stall.md`）。届いたかを、トランスクリプトの入力の文で見分けるのにも使う。 */
export const STALL_TEXT = promptText(stallText);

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

type Directory = {
  /** 宛先や送り主（名前かアドレス）を名前に直す。アドレスを直せなければ null。 */
  resolve: (to: string) => Promise<string | null>;
  /** お知らせの文章から、宛先の名前を探す。 */
  find: (text: string) => Promise<string | null>;
  /** 宛先や送り主（名前かアドレス）を、den の人格の id に直す。アドレスは den の人格と突き合わせ、なければ覚えた送り主の名前で比べる。den の外の相手なら null。 */
  persona: (to: string) => Promise<string | null>;
  /** 人格のバックグラウンドセッションの bridge のセッション（`session_url` の元）。見回りの間は 1 回だけ読む。 */
  bridge: (record: PersonaRecord) => Promise<string | null>;
};

/** 飛ばした行のログの文の後ろ。 */
function skipText(skip: TalkSkip): string {
  if (skip.reason === "slow") return "読むのに時間がかかるため、コマンドを解析せずに読み直しました";
  if (skip.reason === "timeout") return "コマンドを解析せずに読み直しても時間がかかるため飛ばしました";
  if (skip.reason === "failed") return `読む途中で解析が落ちたため飛ばしました（${skip.error}）`;
  return `例外のため飛ばしました（${skip.error}）`;
}

/** den が始めたセッションの、まだ読んでいない位置。頭から記録を検出する。 */
/** 頭から読む記録（den が始めたセッション）の読み取り位置。サブエージェントの記録もすべて記録にする（`subagentsSince` は 0）。 */
function freshMark(sessionId: string): TranscriptMark {
  return { sessionId, offset: 0, compactions: 0, sends: {}, commands: {}, rules: {}, uses: {}, tools: {}, refreshes: {}, subagentsSince: 0 };
}

/** 人格どうしのメッセージのフィールド（本文と要約のほか）。 */
function talkDetail(direction: "sent" | "received", peer: string | null, address: string | null, name: string | null): EventDetail {
  return {
    direction,
    ...(peer !== null ? { peer } : {}),
    ...(address !== null ? { peer_address: address } : {}),
    ...(name !== null ? { peer_name: name } : {}),
  };
}

/** ツールのフィールド。`tool` は結果を待っていた呼び出しの伏せた入力（分からなければ null）。 */
function toolDetail(tool: ToolInput | null, failed: boolean): EventDetail {
  return {
    ...(tool ? { tool: tool.tool } : {}),
    ...(tool?.command !== undefined ? { command: tool.command } : {}),
    ...(tool?.description !== undefined ? { description: tool.description } : {}),
    ...(tool?.path !== undefined ? { path: tool.path } : {}),
    ...(tool?.input !== undefined ? { input: tool.input } : {}),
    failed: failed ? 1 : 0,
  };
}

/** コマンドのルールの記録の、伏せたコマンドのうち検出した単純なコマンドの範囲のフィールド（rules.ts の partSpan）。分からなければ空。 */
function partDetail(tool: ToolInput | null, part: RulePart | undefined): EventDetail {
  const span = part !== undefined && tool?.command !== undefined ? partSpan(tool.command, part) : null;
  return span ? { part_from: span[0], part_to: span[1] } : {};
}

/** コマンドのルールの記録に差し込む、人格のリポジトリと repos.json の一覧。 */
function ruleContext(repo: Repo, repos: readonly Repo[]): RuleContext {
  return { own: repo.fullName, repos: repos.map((item) => ({ name: item.name, full: item.fullName, path: item.path })) };
}

/** 問い合わせで見つけた、PR がマージされた・閉じられた記録。`at` はマージした時刻・閉じた時刻（分からなければ null）。 */
export function pullEvent(change: PullChange & { state: "merged" | "closed" }): { text: string; tags: string[]; at: number | null } {
  if (change.state === "merged") return { text: `PR #${change.pull.number} がマージされた`, tags: ["github", "important"], at: change.pull.merged_at };
  return { text: `PR #${change.pull.number} が閉じられた`, tags: ["github"], at: change.pull.closed_at };
}

/** 読み直しの鍵（`owner/repo` の小文字と番号）。 */
function rereadKey(repoFull: string, number: number): string {
  return `${repoFull.toLowerCase()}#${number}`;
}

/**
 * 問い合わせ直す先の、`repos.json` のリポジトリ。コマンドで指したリポジトリ、`git -C` のパスのリポジトリ、コマンドを走らせた場所（`cwd`）のリポジトリ、
 * 人格のリポジトリの順に決める。指したリポジトリが `repos.json` になければ問い合わせない（null）。
 */
function workRepo(target: WorkTarget, cwd: string | null | undefined, record: PersonaRecord, repos: readonly Repo[]): Repo | null {
  if (target.repo !== null) return repos.find((repo) => repo.fullName.toLowerCase() === target.repo!.toLowerCase()) ?? null;
  if (target.path !== null) {
    const found = repoAt(target.path, repos);
    if (found) return found;
  }
  const here = cwd ? repos.filter((repo) => within(cwd, repo.path)).sort((a, b) => b.path.length - a.path.length)[0] : undefined;
  return here ?? repos.find((repo) => repo.name === record.repo) ?? null;
}

/** 人格どうしのメッセージの記録の文。本文は出さない。issue の担当（名前が `#<番号> - ` で始まる相手）は「#72 の担当」、直せなかった相手は「ほかのセッション」。 */
export function talkText(name: string | null, tail: string): string {
  if (name === null) return `${OTHER_SESSION}${tail}`;
  const issue = issueOfName(name);
  return issue === null ? `${name} ${tail}` : `#${issue} の担当${tail}`;
}

/** 任意の 1 以上の整数の引数。なければ（null も）null。 */
function optionalPositive(value: unknown, name: string): number | null {
  if (value === undefined || value === null) return null;
  if (!Number.isSafeInteger(value) || (value as number) < 1) throw new DenError("invalid", `${name} は 1 以上の整数です`);
  return value as number;
}

/** issue の番号の引数。1 以上の整数でなければ `invalid`。 */
function issueArg(issue: unknown): number {
  if (!Number.isSafeInteger(issue) || (issue as number) < 1) throw new DenError("invalid", "issue は 1 以上の整数です");
  return issue as number;
}

/** スキルのエンドポイント（ツール `save_diary`・`POST /oyasumi`）で引いた人格が、ロックの中でもそのセッションのままか。替わっていれば `conflict`。`session` を渡さなければ確かめない。 */
function sameSession(record: PersonaRecord, session: string | undefined): void {
  if (session !== undefined && record.sessionId !== session) throw new DenError("conflict", `${record.id} のセッションが替わりました。このセッションは den の人格ではありません`);
}

/** `pulls`（den が持つリポジトリの PR）のうち、`repoFull` の issue `number` を閉じるもの（番号、状態、URL。番号の順）。 */
function closingPulls(pulls: ReadonlyMap<number, WorkPull>, repoFull: string, number: number): ClosedPull[] {
  return [...pulls.values()]
    .filter((pull) => pull.closes.some((issue) => issue.repo.toLowerCase() === repoFull.toLowerCase() && issue.number === number))
    .sort((a, b) => a.number - b.number)
    .map((pull) => ({ number: pull.number, state: pull.state, url: pull.url }));
}

/** `closingPulls` に、閉じたときに残した PR（`kept`）のうち持っていないものを足す。番号の順。 */
function pullsClosing(pulls: ReadonlyMap<number, WorkPull>, repoFull: string, number: number, kept: readonly ClosedPull[]): ClosedPull[] {
  const live = closingPulls(pulls, repoFull, number);
  return [...live, ...kept.filter((pull) => !live.some((row) => row.number === pull.number))].sort((a, b) => a.number - b.number);
}

/** issue の URL。 */
function issueUrl(repo: Repo, number: number): string {
  return `https://github.com/${repo.fullName}/issues/${number}`;
}

/** 並びの項目の URL。PR なら PR の URL。 */
function itemUrl(repo: Repo, number: number, kind: QueueKind): string {
  return kind === "pull" ? `https://github.com/${repo.fullName}/pull/${number}` : issueUrl(repo, number);
}

/** 並びの項目を記録の文で呼ぶ名前。issue は `#n`、PR は `PR #n`。 */
function itemLabel(number: number, kind: QueueKind): string {
  return kind === "pull" ? `PR #${number}` : `#${number}`;
}

/** 「外から」の issue に手を出そうとしたときの `conflict` の文。 */
function externalMessage(number: number): string {
  return `#${number} は「外から」の issue です。コンソールで受け入れると Ready になります`;
}

/** 人格の絵文字のない名前（`<表示名>/<担当名>`、メインは `<表示名>`）。 */
function plainName(repo: Repo, role: string | null): string {
  return role === null ? repo.displayName : `${repo.displayName}/${role}`;
}

/** `ms` たつか `signal` が止められるまで待つ。 */
function pause(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal?.addEventListener("abort", done, { once: true });
  });
}

/** 連絡係へのお知らせ。`to` は宛先のセッションの名前、`address` はそのアドレス（分からなければ null）。 */
export type Notice = { persona: string; to: string; address: string | null; text: string };

/**
 * マージ権の記録から、人格に送るお知らせの文。各行の頭に、マージ権が変わった時刻（記録の `at`）を付ける。
 * 付け直したときに前と一字一句同じ文になると、連絡係が送り済みと取り違えて送らないことがある（#1202）。
 */
function noticeText(events: ReadonlyArray<{ at: number; text: string }>): string {
  return [`den から、マージ権が変わったお知らせです。`, ...events.map(({ at, text }) => `- ${clockTime(at)} ${text}`)].join("\n");
}

/** リポジトリ（`owner/repo`）ごとの、対応中の issue を持つ人格の id の控え。den.db を読めなかったリポジトリは null。 */
type WorkingCache = Map<string, Set<string> | null>;

/**
 * 連絡係で人格に送る依頼。`kind` は検討の依頼（`request_review`）か作業の依頼（`advance_issue`）かひと眠りの依頼（自動と、コンソールの `ask_nap`）か質問の答え（`answer_question`）か取り下げ（`dismiss_question`。種類は答えと同じ `answer`）か、
 * サポートへのコマンドの解説の依頼（`explain_command`）か会議の依頼か、担当を増やすときの引き継ぎの日記の依頼（`split`）か、
 * デフォルトブランチ以外へのマージで issue が閉じないことのお知らせ（`unclosed`）か、受け持ちの PR がマージされた・出た・push されたお知らせ（`merged`・`opened`・`pushed`）か、
 * 手が止まったお知らせ（`stall`）か、受け持ちの issue を止めていた issue がすべて閉じたお知らせ（`unblocked`）か、見送りの指摘を利用者が採用か別イシューに替えたお知らせ（`finding`。`accept_finding`・`split_finding`）。
 * `key` は同じ依頼を見分ける鍵（指摘を替えたお知らせは小文字の `owner/repo` と指摘の指し方をつないだもの、検討と作業の依頼は issue の URL、質問の答えと取り下げは `#q<番号>`、自動のひと眠りは null、コンソールから頼んだひと眠りは頼んだときのセッション、
 * 手が止まったお知らせは知らせると決めたときのセッション、
 * 解説の依頼は打った人格の id とコマンドを改行でつないだもの、会議の依頼は会議を始めた時刻、引き継ぎの日記の依頼（`split` の `from`）は増やす担当の id、
 * 閉じないお知らせはマージした PR の URL、PR のお知らせはその PR の URL（小文字）、止めていた issue が閉じたお知らせは止められていた issue の URL（小文字））。
 * `tick` は PR のお知らせだけに付け、積んだときに見回りでトランスクリプトを読み終えた回数（`ticksRead`）。これより後の見回りを待って届ける。
 * `rounds`（head が変わったと見た回ごとの、前の問い合わせの時刻 `since` と、変わったと見た時刻 `at`）と `branch`（PR のブランチの URL）は push されたお知らせだけに付け、
 * 本人の push かを見るのに使う（`pullDoneBy`）。
 */
type Request = {
  kind: "review" | "advance" | "nap" | "answer" | "explain" | "meeting" | "split" | "unclosed" | "stall" | "unblocked" | "finding" | PullNotice;
  persona: string;
  key: string | null;
  text: string;
  tick?: number;
  rounds?: Array<{ since: number; at: number }>;
  branch?: string;
};

/** 連絡係で PR のオーナーに送る PR のお知らせの種類。 */
type PullNotice = "merged" | "opened" | "pushed";

/** 受け持ちの PR がマージされた・出た・push されたお知らせの文。タイトルは入れない（外から書き換えられることがある）。 */
export function pullNoticeText(kind: PullNotice, pull: Pick<WorkPull, "number" | "url">): string {
  const what = { merged: "がマージされました", opened: "が出ました", pushed: "に push されました" }[kind];
  return `den から、PR のお知らせです。\nPR #${pull.number}（${pull.url}）${what}。`;
}

/**
 * 受け持ちの issue を止めていた issue（GitHub の依存関係の Blocked by）がすべて閉じたお知らせの文（#1397）。止めていた issue は、同じリポジトリなら `#n`、ほかは `owner/repo#n`。
 * タイトルは入れない（外から書き換えられることがある）。
 */
export function unblockedText(issue: Pick<WorkIssue, "number" | "url" | "blocked_by">): string {
  const repo = workItem(issue.url)?.repo.toLowerCase() ?? null;
  const refs = (issue.blocked_by ?? []).map((blocker) => (blocker.repo.toLowerCase() === repo ? `#${blocker.number}` : `${blocker.repo}#${blocker.number}`));
  return `den から、issue のお知らせです。\n#${issue.number}（${issue.url}）を止めていた ${refs.join("、")} がすべて閉じました。取りかかれるか確かめてください。`;
}

/**
 * 見送りの指摘を利用者がコンソールで採用に替えたお知らせの文（#1416）。指摘の要約とタイトルは入れない（人格が `list_findings` で読む）。
 * `ref` は指摘の指し方（`#622-b`）、`issue` と `url` は指摘のある issue。
 */
export function acceptedText(ref: string, issue: number, url: string): string {
  return `den から、レビューの指摘のお知らせです。\n利用者がコンソールで、見送りにした指摘 ${ref}（#${issue}、${url}）を採用に替えました。list_findings で指摘を読み、直しを担当に送ってください。`;
}

/** 見送りの指摘を利用者がコンソールで別イシューに替えたお知らせの文（#1443）。引数は `acceptedText` と同じ。 */
export function splitText(ref: string, issue: number, url: string): string {
  return `den から、レビューの指摘のお知らせです。\n利用者がコンソールで、見送りにした指摘 ${ref}（#${issue}、${url}）を別イシューに替えました。list_findings で指摘を読んで issue を立て、set_finding で ${ref} の分けた先（split_to）にその issue を入れてください。`;
}

/** 見送りの指摘を替えた答え（`accept_finding`・`split_finding`）。`issue` は指摘のある issue、`persona` は知らせた人格。 */
type DeclinedChange = { repo: string; repo_full: string; issue: number; finding: Finding; findings_rev: number; persona: { id: string; name: string } };

/** PR のブランチの URL（push の記録の URL と同じ形。`owner/repo` の `branch`）。 */
function branchUrl(repo: string, branch: string): string {
  return `https://github.com/${repo}/tree/${branch}`;
}

/**
 * 向き先がデフォルトブランチ以外の PR（`non_default_base`）をマージした人格へのお知らせの文。`repo` は PR のリポジトリ（`owner/repo`）。
 * 閉じる issue は、PR と同じリポジトリなら `#n`、ほかは `owner/repo#n`。タイトルは入れない（外から書き換えられることがある）。
 */
export function unclosedText(pull: Pick<WorkPull, "number" | "url" | "closes" | "non_default_base">, repo: string): string {
  const refs = pull.closes.map((issue) => (issue.repo.toLowerCase() === repo.toLowerCase() ? `#${issue.number}` : `${issue.repo}#${issue.number}`));
  return `den から、マージした PR のお知らせです。\nPR #${pull.number}（${pull.url}）は向き先の ${pull.non_default_base} がデフォルトブランチではないので、${refs.join("、")} は GitHub では閉じません。den も閉じません。`;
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
function localTime(at: number): string {
  const d = new Date(at);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** お知らせに書く時刻（den の手元の時刻、HH:MM:SS）。 */
function clockTime(at: number): string {
  const d = new Date(at);
  return [d.getHours(), d.getMinutes(), d.getSeconds()].map((n) => String(n).padStart(2, "0")).join(":");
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

/** 解説を頼める記録のコマンドの長さの上限（文字）。 */
export const EXPLAIN_COMMAND_MAX = 20_000;

/** 人格が自分で残す記録（`record_slip`）の文の長さの上限（文字）。記録の 1 行に収まる短い文にする。 */
export const SLIP_TEXT_MAX = 200;

/** 人格が自分で残す記録（`record_slip`）のタグ。盤の出来事で目立たせる（ブロックされたツール呼び出しと同じ）。 */
const SLIP_TAGS = ["claude", "alert"];

/**
 * コンソールから頼んだコマンドの解説（`explain_command`）の、サポートに送るお知らせの文。`name` は打った人格のセッションの名前。
 * コマンドは、中のバッククォートの並びより長いフェンスで囲む。
 */
export function explainText(name: string, command: string): string {
  const longest = Math.max(0, ...[...command.matchAll(/`+/g)].map((match) => match[0].length));
  const fence = "`".repeat(Math.max(3, longest + 1));
  return [
    "den から、コマンドの解説の依頼です（利用者がコンソールの詳細から頼みました）。",
    `打った人格: ${name}`,
    "コマンド:",
    fence,
    command,
    fence,
    `${SUPPORT_SKILL} の「コマンドの解説」に沿って、利用者に解説してください。`,
  ].join("\n");
}

/** おいとました担当の、答えを待つ質問を取り下げる理由。 */
export const RETIRED_REASON = "おいとましたため";

/** コンソールから答えた質問の答えか、コンソールから取り下げたことを人格に届ける依頼。 */
function answerRequest(question: Question): Request {
  return { kind: "answer", persona: question.persona, key: question.id, text: question.state === "withdrawn" ? dismissText(question) : answerText(question) };
}

/**
 * コンソールから取り下げた質問と承認（`dismiss_question`）の、人格に送るお知らせの文。
 * 取り下げは、チャットで答えた後の片付けにも使われる。答えをもらっていればそれに従わせ、もらっていなければ、質問でも承認でも、その件は進めずに利用者から話があるまで待たせる。
 */
export function dismissText(question: Question): string {
  const label = question.kind === "approval" ? "承認" : "質問";
  return [
    `den から、${label} ${question.id} を利用者が取り下げました。den で取り下げ済みにしました。この件はチャットで答えをもらっていればそれに従い、もらっていなければ進めず、利用者から話があるまで待ってください（聞き直さない）。`,
    `${label}: ${question.text}`,
  ].join("\n");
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

/** コンソールから答えた質問（`answer_question`）の、人格に送るお知らせの文。 */
export function answerText(question: Question): string {
  if (question.kind === "approval") return [`den から、承認 ${question.id} を利用者が承認しました（答え済みにしました）。`, `承認: ${question.text}`].join("\n");
  const lines = [`den から、質問 ${question.id} への利用者の答えです（答え済みにしました）。`, `質問: ${question.text}`];
  const choice = question.answer?.choice ?? null;
  if (choice !== null) lines.push(`選んだ選択肢: ${question.choices.indexOf(choice) + 1}. ${choice}`);
  return lines.join("\n");
}

/** 起動したバックグラウンドセッションが、`claude agents` に見えないまま時間切れになった（`waitForSession`）。 */
class SessionTimeout extends DenError {
  constructor(job: string) {
    super("claude_failed", `セッションが見つかりません: ${job}`);
  }
}

/**
 * 取っておく依頼に、読んでいる間に足された依頼をつなぐ。同じ種類・同じ人格・同じ issue の依頼は 1 つにする。
 * push されたお知らせは、足された方の回（`rounds`）も取っておく方に足す（外からの push を落とさないため）。
 */
function mergeReviews(first: readonly Request[], added: readonly Request[]): Request[] {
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

/** 検討の依頼（`request_review`）の、人格に送るお知らせの文。 */
export function reviewText(number: number, url: string): string {
  return `den から、検討の依頼です。\n#${number}（${url}）を、利用者と決めることを整理して相談してください。利用者が Ready にすると決めたら、set_later で later: false にしてください。`;
}

/** 作業の依頼（`advance_issue`）の、人格に送るお知らせの文。タイトルは入れない（外から書き換えられることがある）。 */
export function advanceText(number: number, url: string): string {
  return `den から、作業の依頼です。\n#${number}（${url}）をあなたのキューに入れました。受け持ちと順番は、ほかの人格と相談して queue_issue で直してください。`;
}

/** 受け持ちのない issue の、受け持ちのフィールド。 */
const NO_OWNER: OwnerInfo = { owner: null, position: null, working: [] };

/** issue の受け持ちのフィールド（`list_work` とツールの結果）。 */
type OwnerInfo = { owner: PersonaRef | null; position: number | null; working: WorkingPersona[] };

/** 人格のセッションの名前（`<絵文字> <表示名>/<担当名>`、メインは `<絵文字> <表示名>`）。 */
function sessionName(repo: Repo, role: string | null): string {
  return `${repo.emoji} ${plainName(repo, role)}`;
}

/** 人格の id からセッションの名前。 */
function personaNames(entries: Array<[PersonaRecord, Repo]>): Map<string, string> {
  return new Map(entries.map(([record, repo]) => [record.id, sessionName(repo, record.role)] as const));
}

/** 人格の id から絵文字のない名前。 */
function plainPersonaNames(entries: Array<[PersonaRecord, Repo]>): Map<string, string> {
  return new Map(entries.map(([record, repo]) => [record.id, plainName(repo, record.role)] as const));
}

function jobKey(group: string | null, job: string): string {
  return `${group ?? ""}/${job}`;
}

/**
 * コンソールでまとめて見るログ（`timeline`）で全体の記録を絞る時刻（#774）。どのリポジトリも登録した時刻を持てば、一番早いもの
 * （どれかのリポジトリを登録した時刻以後の全体の記録を出す）。時刻のないリポジトリが 1 つでもあるか、リポジトリがなければ null（絞らない）。
 * `repos` は `repos.json` の全件（サポートは除く。clone のないものも）。

 */
function denSinceOf(repos: readonly Repo[]): number | null {
  if (repos.length === 0 || repos.some((repo) => repo.addedAt === undefined)) return null;
  return Math.min(...repos.map((repo) => repo.addedAt!));
}

/** 選べるプロファイル。既定のプロファイル（null）と、`repos.json` に出てくるもの。 */
function groupsOf(repos: readonly Repo[]): Array<string | null> {
  const named = repos.flatMap((repo) => (repo.group === null ? [] : [repo.group]));
  return [null, ...[...new Set(named)].sort()];
}

/** 記録に書くプロファイルの名前。既定のプロファイルは「指定なし」。 */
function groupLabel(group: string | null): string {
  return group === null ? "指定なし" : group;
}

function processAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function directoryExists(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isDirectory();
  } catch {
    return false;
  }
}

/** `cse_xxx` は Web の URL では `session_xxx` になる。 */
async function readBridgeId(job: string, claudeDir: string): Promise<string | null> {
  const file = Bun.file(`${claudeDir}/jobs/${job}/state.json`);
  if (!(await file.exists())) return null;
  try {
    const state = (await file.json()) as { bridgeSessionId?: unknown };
    return typeof state.bridgeSessionId === "string" ? state.bridgeSessionId.replace(/^cse_/, "session_") : null;
  } catch {
    return null;
  }
}

/** Claude Code のセッションがメッセージを受けるソケット（`$XDG_RUNTIME_DIR/cc-socks/<pid>.sock`）。なければ null。 */
async function messagingSocket(pid: number): Promise<string | null> {
  const runtime = process.env.XDG_RUNTIME_DIR;
  if (!runtime) return null;
  const path = `${runtime}/cc-socks/${pid}.sock`;
  try {
    return (await stat(path)).isSocket() ? path : null;
  } catch {
    return null;
  }
}

/** `set_merge` の引数を確かめる。`issues` は重ねずに小さい順にする。`mode` が `issues` なら空でもよい。 */
function parseMerge(mode: unknown, issues: unknown): MergeSetting {
  if (mode === "none" || mode === "all") return { mode, issues: [] };
  if (mode !== "issues") throw new DenError("invalid", "mode は none、issues、all のどれかです");
  if (!Array.isArray(issues) || !issues.every((n) => Number.isSafeInteger(n) && n > 0)) {
    throw new DenError("invalid", "issues は issue の番号（正の整数）の配列です");
  }
  return { mode, issues: [...new Set(issues as number[])].sort((a, b) => a - b) };
}

/**
 * `set_merge` の `add_issue`・`remove_issue`。今の値に対して issue を 1 件足すか外した値を返す。`mode`・`issues` と一緒には使えない。
 * 足すとき: 「イシュー」ならその指定に足し、「なし」「すべて」ならその issue だけの「イシュー」にする。
 * 外すとき: 「イシュー」の指定から外し、外して 0 件になったら「なし」にする。指定にない issue と、「なし」「すべて」は今のまま。
 */
function mergeStep(now: MergeSetting, mode: unknown, issues: unknown, change: { add?: unknown; remove?: unknown }): MergeSetting {
  if (mode !== undefined || issues !== undefined) throw new DenError("invalid", "add_issue・remove_issue は mode・issues と一緒には使えません");
  if (change.add !== undefined && change.remove !== undefined) throw new DenError("invalid", "add_issue と remove_issue は一緒には使えません");
  const n = change.add ?? change.remove;
  if (typeof n !== "number" || !Number.isSafeInteger(n) || n <= 0) throw new DenError("invalid", "add_issue・remove_issue は issue の番号（正の整数）です");
  if (change.add !== undefined) {
    const base = now.mode === "issues" ? now.issues : [];
    return { mode: "issues", issues: [...new Set([...base, n])].sort((a, b) => a - b) };
  }
  if (now.mode !== "issues" || !now.issues.includes(n)) return { mode: now.mode, issues: [...now.issues] };
  const rest = now.issues.filter((x) => x !== n);
  return rest.length ? { mode: "issues", issues: rest } : { mode: "none", issues: [] };
}

/**
 * マージ権を変えたときの記録の文を、古い順に返す。マージできる範囲が変わらなければ空。
 * 「すべて」にしたら「ON（すべて）」、「すべて」から外したら「OFF」。それ以外は、マージできる issue の集合の差を、外した issue、足した issue の順に 1 件ずつ。
 */
function mergeChanges(before: MergeSetting, after: MergeSetting): string[] {
  if (before.mode === "all" && after.mode === "all") return [];
  if (after.mode === "all") return ["マージ権を ON（すべて）"];
  const now = hasIssueRight(after) ? after.issues : [];
  if (before.mode === "all") return ["マージ権を OFF", ...now.map((n) => `マージ権を ON #${n}`)];
  const was = hasIssueRight(before) ? before.issues : [];
  const removed = was.filter((n) => !now.includes(n)).map((n) => `マージ権を OFF #${n}`);
  const added = now.filter((n) => !was.includes(n)).map((n) => `マージ権を ON #${n}`);
  return [...removed, ...added];
}

/** `cwd` が `path` か、その下か。 */
function within(cwd: string | null, path: string): boolean {
  if (cwd === null) return false;
  const dir = trimSlashes(cwd);
  return dir === path || dir.startsWith(`${path}/`);
}

/** 担当の id の末尾に付ける、英小文字と数字の 5 字。 */
function randomSuffix(): string {
  const chars = "abcdefghijklmnopqrstuvwxyz0123456789";
  const bytes = crypto.getRandomValues(new Uint8Array(5));
  return [...bytes].map((byte) => chars[byte % chars.length]).join("");
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
