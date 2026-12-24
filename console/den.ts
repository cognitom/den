// den のツールと SSE の通知が返す形のうち、コンソールが使うところ。形は src/manager.ts と src/desk/persona-desk.ts と src/desk/event-desk.ts と src/desk/issue-desk.ts と src/desk/question-desk.ts と src/web/stream.ts のもの。

/** 人格の一覧（`list_personas` の結果と、SSE の `personas`）の 1 人。 */
export type Persona = {
  id: string;
  repo: string;
  display_name: string;
  emoji: string;
  role: string | null;
  state: string;
  /** 利用者への返事を待っているか。 */
  awaiting_reply?: boolean;
  /** 最後に動いた時刻（ms）。まだ何もしていなければ null。 */
  last_active?: number | null;
  /** GitHub のリポジトリ（`owner/repo`）。サポートは空。 */
  repo_full?: string;
  /** 人格のセッションの URL（「チャットで答える ↗」の行き先）。 */
  session_url?: string | null;
  /** マージ権。mode は none・issues・all で、issues なら許した issue の番号。rev は den のリビジョン。 */
  merge?: Merge;
  /** 今のセッション。一度も起動していなければ null（担当を増やすときの引き継ぎ元に選べず、「ひと眠り（全員）」も頼まない）。 */
  session_id?: string | null;
  /** リポジトリの既定の Claude のプロファイル。 */
  repo_group?: string | null;
  /** 指定したモデル（den のモデルの別名）。指定なしは null。 */
  model?: string | null;
  /** プロファイルの既定のモデル（settings.json の model）。なければ null。 */
  profile_model?: string | null;
};

/** 人格のマージ権（`list_personas` の `merge` と、`set_merge` の結果）。 */
export type Merge = { mode: "none" | "issues" | "all"; issues: number[]; rev?: number };

/** issue と PR の受け持ちや、作った人格（`list_work` の owner・created_by）。name は一覧にいない人格なら null のことがある。 */
export type PersonaRef = { id: string; name: string | null };

/** PR の変化量（src/transcript/diff-size.ts の DiffSize）。 */
export type DiffSize = { many_files: boolean; added: number; removed: number };

/** `list_work` の open な issue 1 件。 */
export type WorkIssue = {
  number: number;
  title: string;
  url?: string | null;
  updated_at?: number | null;
  labels?: string[];
  /** 「外から」（人格以外が立て、まだ受け入れていない）。 */
  external?: boolean;
  /** 「要検討」。 */
  later?: boolean;
  owner?: PersonaRef | null;
  /** 受け持ちのキューの中の 1 始まりの位置。 */
  position?: number | null;
  /** 対応中にした人格（0 か 1 件）。 */
  working?: { id: string; name: string; at: number }[];
  author?: string | null;
  colleague?: { login: string; avatar_url: string | null } | null;
  /** この issue を止めている issue（GitHub の Blocked by。閉じたものも）。 */
  blocked_by?: Blocker[];
};

/** issue を止めている issue（repo は owner/name）。 */
export type Blocker = { repo: string; number: number; state: "open" | "closed" };

/** `list_work` の PR 1 件（open なものと、閉じたもの）。 */
export type WorkPull = WorkIssue & {
  state?: "open" | "merged" | "closed";
  closed_at?: number | null;
  branch?: string;
  draft?: boolean;
  non_default_base?: string;
  diff?: DiffSize;
  all_green?: boolean;
  /** 信頼するアカウントが立てた PR（キューに入れてマージ権を付けられる）。 */
  trusted?: boolean;
  created_by?: PersonaRef | null;
  /** 閉じる issue（repo は owner/name。なければ同じリポジトリ）。 */
  closes?: { repo?: string; number: number }[];
};

/** `list_work` の結果（SSE の `work` も同じ形）。issues_at・pulls_at は den が GitHub から取得した時刻（まだなら null）。 */
export type Work = {
  repo: string;
  repo_full?: string;
  work_rev?: number;
  issues_at: number | null;
  pulls_at: number | null;
  issues: WorkIssue[];
  pulls: WorkPull[];
  closed_pulls?: WorkPull[];
  /** 人格が本文かタイトルを書き換えた issue と PR の番号ごとの、最後の書き換えの連番。変わったら開いている本文を読み直す。 */
  rereads?: Record<string, number>;
};

/** `list_closed_issues` の 1 件。 */
export type ClosedItem = {
  number: number;
  kind: "issue" | "pull";
  title: string;
  closed_at: number;
  state_reason: "completed" | "not_planned" | null;
  pull_state: "merged" | "closed" | null;
  owner: PersonaRef | null;
  pulls: { number: number; state: string; url?: string }[];
  /** マージした PR の変化量（issue は、閉じたマージ済みの PR の分を足したもの）。 */
  diff?: DiffSize;
};

/** `list_closed_issues` の結果。 */
export type ClosedPage = { repo: string; repo_full: string; work_rev?: number; issues: ClosedItem[]; more: boolean };

/** 記録 1 件のうち、一覧の行に添える最後の記録に使うところ（`list_working_issues` の events）。 */
export type IssueEvent = {
  seq: number;
  at: number;
  kind?: string;
  text?: string;
  digest?: string;
  persona: string | null;
  persona_name?: string | null;
  scope?: string;
  direction?: "sent" | "received";
  peer?: string;
  peer_name?: string;
  /** メッセージを送った den の人格（den の外からなら null）。 */
  from_persona?: string | null;
  /** 道具の記録の道具の名前。 */
  tool?: string;
  url?: string;
  failed?: number;
};

/** `list_working_issues` の 1 件のうち、一覧が使うところ。 */
export type WorkingItem = {
  repo: string;
  issue: number;
  owner: PersonaRef | null;
  closed_at?: number | null;
  events?: IssueEvent[];
  questions?: { id: string; persona: string; text: string; asked_at: number }[];
  findings?: { round: number; pr?: number; at: number; findings: unknown[] }[];
};

/**
 * 記録（`list_timeline` と `list_working_issues` の events の 1 件。メッセージの記録は timeline.js の homeEvent で話した側の形に読み替えたもの）。
 * 形は記録の種類で替わるので、使うフィールドだけを書く。
 */
export type Rec = {
  seq: number;
  at: number;
  kind: string;
  text?: string;
  tags?: string[];
  persona?: string | null;
  persona_name?: string | null;
  scope?: string;
  repo?: string;
  direction?: "sent" | "received";
  peer?: string | null;
  peer_name?: string | null;
  from_persona?: string | null;
  digest?: string;
  act?: string;
  status?: string;
  url?: string;
  tool?: string;
  failed?: number;
  agent?: string;
  summary?: string;
  [key: string]: unknown;
};

/** 人格の質問・承認・連絡と、den のアカウントの通知（`list_questions` の 1 件）。profile はアカウントの通知の、サインインし直すプロファイル（~/.claude-xxx）。 */
export type FullQuestion = Question & {
  kind?: "question" | "approval" | "notice" | "account";
  profile?: string;
  text: string;
  choices?: string[];
  recommend?: number | null;
  asked_at: number;
  answer?: { choice?: string | null; text?: string | null } | null;
  reason?: string | null;
};

/** レビューの指摘の 1 件（`list_working_issues` の findings の回の findings）。 */
export type Finding = { ref: string; state: string; summary: string; source?: string; source_name?: string | null; reason?: string | null; split_to?: string | null; updated_at?: number };

/** 開いた PR（`list_working_issues` の pulls の 1 件）。 */
export type Pull = { number: number; state: string; url?: string; non_default_base?: string | null; diff?: DiffSize; all_green?: boolean };

/** 対応中か直近に閉じた issue（`list_working_issues` の issues の 1 件）。kind が pull なら着手した PR。 */
export type WorkingIssue = {
  repo: string;
  repo_full: string;
  issue: number;
  title?: string;
  kind?: string;
  owner?: { id: string; name?: string } | null;
  closed_at?: number | null;
  state_reason?: string | null;
  pull_state?: string | null;
  draft?: boolean;
  non_default_base?: string | null;
  /** 着手した PR の変化量とオールグリーン。 */
  diff?: DiffSize;
  all_green?: boolean;
  /** open な issue を止めている issue（閉じたものも）。 */
  blocked_by?: Blocker[];
  pulls?: Pull[];
  events?: Rec[];
  questions?: FullQuestion[];
  findings?: { round: number; pr?: number | null; at: number; findings?: Finding[] }[];
  findings_more?: boolean;
};

/** den とコンソールのバージョン（src/maintenance/build-info.ts の PanelBuildInfo）。`daemon.build` と、コンソールの `window.DEN_BUILD`。 */
export type Build = {
  commit?: string;
  built_at?: number;
  /** console と同じ値。前のコンソール（panel/）を開いたままのページが比べる。 */
  panel?: string;
  /** コンソールの内容のバージョン。 */
  console?: string;
};

/** den の様子（`list_personas` の `daemon`）のうち、コンソールが使うところ。 */
export type Daemon = {
  build?: Build;
  /** リポジトリごとの質問のリビジョン。質問を持たない den にはない。 */
  questions_rev?: Record<string, number>;
  /** 緊急停止中のリポジトリ（短縮名）。 */
  emergency_stops?: string[];
  [key: string]: unknown;
};

/** 人格の一覧（`list_personas` の結果と、SSE の `personas`）。 */
export type PersonaList = { daemon: Daemon; personas: Persona[] };

/** 人格から利用者への質問・承認・連絡（`list_questions` の 1 件）のうち、数えるのに使うところ。 */
export type Question = { id: string; persona: string; state: string };

/** `list_questions` の結果。 */
export type QuestionList = { personas: { questions?: Question[] }[] };

/** SSE の `hello`。heartbeat は合図の間隔（ms）。 */
export type Hello = { heartbeat: number };

/** 預かった結果の鍵。SSE の通知で入れ替える・読み直すものは、ここで決めた鍵で預かる。 */
export const keys = {
  personas: ["personas"] as const,
  /** リポジトリの issue と PR（`list_work`）。 */
  work: (repo: string) => ["work", repo] as const,
  /** コンソールのホーム（タイムラインと対応中のイシュー）。読み直させるときはこの鍵でまとめて。 */
  home: ["home"] as const,
  /** ホームのタイムライン（`list_timeline`）。 */
  timeline: ["home", "timeline"] as const,
  /** 対応中と直近に閉じた issue（`list_working_issues`）。ホームの列とイシューの一覧が、同じ問い合わせ（work-data.ts の useWorking）を使う。home の下に置き、home を読み直させると一緒に読み直す。 */
  working: ["home", "working"] as const,
  /** 全リポジトリの質問（`list_questions`。答え済み・取り下げも）。rev は質問のリビジョン。 */
  questions: (rev: string) => ["questions", rev] as const,
  /** リポジトリの「完了」の一覧（`list_closed_issues`）。 */
  closed: (repo: string) => ["closed", repo] as const,
  /** 「完了」を探すための読み足し（`list_closed_issues`）。探す欄を閉じたら捨てる。 */
  closedFind: (repo: string) => ["closedFind", repo] as const,
  /** リポジトリ 1 つ分の記録（`list_repo_timeline`）。 */
  repo: (repo: string) => ["repo", repo] as const,
  /** 全リポジトリの答えを待つ質問（`list_questions` の waiting）。rev は質問のリビジョン（daemon.questions_rev）。 */
  inbox: (rev: string) => ["inbox", rev] as const,
  /** リポジトリの一覧（`list_repos`）。リポジトリの画面を開いたときと、人格の顔ぶれが変わったとき・つなぎ直したときに読み直す。 */
  repos: ["repos"] as const,
  /** 人格ごとの対応中と直近の記録（`list_activity`）。home の下に置き、SSE の home で一緒に読み直す。 */
  activity: ["home", "activity"] as const,
};

/** サポートのリポジトリの名前（src/config/support.ts の SUPPORT_ID）。リポジトリの一覧に入れず、レールに置く。 */
export const SUPPORT_REPO = "_support";

/** 状態の名前（読み上げ）。 */
export const STATE_LABEL: Record<string, string> = { online: "オンライン", error: "エラー", offline: "オフライン", starting: "起動中" };

/** オフラインでないか。 */
export const isOn = (p: Persona): boolean => p.state !== "offline";
