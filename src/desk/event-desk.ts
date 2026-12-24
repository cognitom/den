// 記録の読み出しの処理。人格の一覧に添える記録と詳細、ホームとリポジトリのタイムライン、記録を issue に結ぶ手立て、直近の動き、コンソールのリビジョン、メッセージの要約のフラグ。
// 人格の状態の判定（一覧の行と、対応中を出すか）は `PersonaDesk` に任せる。

import { plainPersonaNames } from "../state/core.ts";
import { DenError } from "../state/errors.ts";
import {
  type EventEdit,
  type Events,
  type EventView,
  type OwnedBranch,
  type OwnedRef,
  type PersonaEvent,
  type PersonaSession,
  SUBAGENT_RETURNED_TEXT,
  type TalkStatus,
  type TeamView,
} from "../state/events.ts";
import type { GithubDesk } from "./github-desk.ts";
import { LIAISON_NAME } from "../config/liaison.ts";
import { compareIssues, type IssueRef, linkIssues } from "../transcript/links.ts";
import type { FlaggedDigest, Messages } from "../state/messages.ts";
import type { PersonaDesk, PersonaStatus } from "./persona-desk.ts";
import type { QueueKind } from "../state/queues.ts";
import type { Repo } from "../config/repos.ts";
import type { State } from "../state/state.ts";
import type { PersonaRecord } from "../state/store.ts";
import { isSupport } from "../config/support.ts";
import { branchLinkPull, type WorkPull } from "../state/work.ts";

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

/** 人格 1 人の、対応中の issue と PR（番号の順）と、直近の記録（`list_activity`）。記録がなければ `last` は null。 */
export type PersonaActivity = { id: string; working: Array<{ number: number; kind: QueueKind }>; last: { seq: number; at: number; text: string } | null };

/** 番号で引く 1 件（`EventDesk.linker`）。`repo` は `owner/repo`、`pulls` は残した閉じた PR のうちその番号に関わるもの、`pull` は番号が PR ならその番号（issue なら null）。 */
export type LinkFocus = { repo: string; pulls: readonly WorkPull[]; pull: number | null };

/** 記録を issue に結ぶ手立て（`EventDesk.linker`）。 */
export type Linker = {
  link: (persona: string | null, refs: readonly IssueRef[], repo?: string | null) => string[];
  linkOwned: (persona: string | null, refs: readonly OwnedRef[], repo?: string | null, branches?: readonly OwnedBranch[]) => string[];
  pullsOf: (repoFull: string) => Map<number, WorkPull>;
};

/** `list_timeline` の既定の件数と上限。 */
export const TIMELINE_SHOWN = 50;
export const TIMELINE_MAX = 200;
/** リポジトリ 1 つ分の記録（`list_repo_timeline`）の既定の件数と上限。イベントストリームは上限まで送る。 */
export const REPO_TIMELINE_SHOWN = 100;
export const REPO_TIMELINE_MAX = 200;
/** den がひと眠りの声をかけた記録の文。人格のログには出し、コンソールのホームのタイムライン（`list_timeline`）には出さない。 */
export const NAP_EVENT = "おやすみなさいの声をかけた";
/** den が手が止まったお知らせを届けた記録の文。ひと眠りの声かけと同じく、人格のログには出し、ホームのタイムラインには出さない。 */
export const STALL_EVENT = "手が止まっていると声をかけた";
export const TRUSTED = "ディレクトリを trust した";
/**
 * オン・オフ、ひと眠り、日記と、den がセッションを始める用意（trust、プロファイルの移動）の記録の文（`addEvent` の `den`）。人格が何をしていたかを見せる直近の記録（`list_activity`）では飛ばす。
 * これらの記録の文を足したり変えたりしたら、ここもそろえる。
 */
const ROUTINE_DEN_EVENT = new RegExp(
  [
    "^(?:オンにし直した|オフにした|同じセッションを再開した|新しいセッションを始めた|コーヒーを飲みました)$",
    "^自動でオンにできなかった",
    "^新しいセッション(?:が見えないまま|を確かめられなかった)",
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
/** オフとひと眠りに伴って den がマージ権を外した記録の文（`MergeRights.resetAll`）。 */
const ROUTINE_MERGE_EVENT = /^マージ権を OFF(?:（(?:オフにしたため|ひと眠りのため|オフラインになったため)）|(?: #\d+)?（緊急停止したため）)$/;
/** 直近の記録（`list_activity`）で飛ばす記録か。上の 2 つと、連絡係から届いたお知らせ（den の人格でない相手なので `peer` を持たない）。 */
const isRoutine = (event: PersonaEvent): boolean =>
  (event.kind === "den" && ROUTINE_DEN_EVENT.test(event.text)) ||
  (event.kind === "merge" && ROUTINE_MERGE_EVENT.test(event.text)) ||
  (event.kind === "talk" && event.direction === "received" && event.peer === undefined && event.peer_name === LIAISON_NAME);
/** 直近の記録を探すときに、1 回に読む件数。 */
const LAST_EVENT_PAGE = 50;

/** コンソールに送る内容のリビジョンの名前。 */
export const PANEL_VERSION_KEYS = ["started", "personas", "events", "event_edits", "work"] as const satisfies ReadonlyArray<keyof PanelVersions>;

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

/** `get_persona` が返す記録の件数の上限（`limit` の既定と最大）。 */
export const EVENTS_SHOWN = 100;
/** `get_persona` が返す前のセッションの記録の件数の既定（`sessions_limit` を省いたとき）。 */
export const SESSIONS_SHOWN = 6;
/** `get_persona` の `sessions_limit` の最大。 */
export const SESSIONS_MAX = 100;

export type EventDeskDeps = {
  state: State;
  github: GithubDesk;
  /** メッセージの要約。要約のない den では null。 */
  messages: Messages | null;
  /** den を起動した時刻。 */
  startedAt: number;
  personas: Pick<PersonaDesk, "statusOf" | "startedRows">;
};

export class EventDesk {
  private readonly events: Events;

  constructor(private readonly deps: EventDeskDeps) {
    this.events = deps.state.core.events;
  }

  /**
   * 人格の記録に、そのリポジトリ（サポートはなし）の記録と、その人格が送った・受けたメッセージの記録を混ぜる範囲。
   * 全体の記録は混ぜない（ホームのタイムラインで見る。#1105）。
   */
  private viewOf(record: PersonaRecord, repo: Repo | undefined): EventView {
    const registered = repo && !isSupport(repo) ? repo : undefined;
    return { persona: record.id, repo: registered ? registered.fullName : null };
  }

  /** 人格の今の状態と、記録と前のセッションの記録。 */
  async get(id: string, query: EventsQuery = {}): Promise<PersonaDetail> {
    const { record, repo, status } = await this.deps.personas.statusOf(id);
    return { ...status, ...this.eventFields(this.viewOf(record, repo), query), sessions: this.sessionsOf(record, status, query.sessionsLimit) };
  }

  /** `get_persona`。`PersonaStatus` に、`parts.events` なら記録のフィールドを、`parts.sessions` なら前のセッションの記録を足す。 */
  async lookup(id: string, query: EventsQuery, parts: { events: boolean; sessions: boolean }): Promise<PersonaLookup> {
    const { record, repo, status } = await this.deps.personas.statusOf(id);
    return {
      ...status,
      ...(parts.events ? this.eventFields(this.viewOf(record, repo), query) : {}),
      ...(parts.sessions ? { sessions: this.sessionsOf(record, status, query.sessionsLimit) } : {}),
    };
  }

  /** 詳細の記録のフィールド（`events`・`events_more`・`events_range`・`versions`）。`limit` 件（既定 `EVENTS_SHOWN`）まで。`atOrder` と `oldestFirst` を一緒に付けたら `invalid`。 */
  private eventFields(view: EventView, query: EventsQuery): Omit<PersonaEvents, "id"> {
    if (query.atOrder && query.oldestFirst) throw new DenError("invalid", "at_order は oldest_first と一緒に使えません");
    const versions = { events: this.events.newest(view) ?? 0, event_edits: this.events.editRev(view) }; // 記録を読む前に読む
    const page = this.events.page(view, query, query.limit ?? EVENTS_SHOWN);
    return { events: page.events, events_more: page.more, events_range: this.events.range(view), versions };
  }

  /**
   * `get_persona` の `sessions`。前のセッションの記録を `started_at` の新しい順に `limit` 件まで。
   * 動いていない（オフラインの）人格は、オンにすると今の記録のセッションを再開するので、そのセッションを先頭に含める（`ended_at` は null）。動いている人格では含めない。
   */
  private sessionsOf(record: PersonaRecord, status: PersonaStatus, limit = SESSIONS_SHOWN): PersonaSession[] {
    const current: PersonaSession[] =
      status.state === "offline" && record.sessionId
        ? [{ session_id: record.sessionId, url: status.session_url, started_at: record.sessionAt ?? null, ended_at: null }]
        : [];
    return [...current, ...this.events.sessions(record.id, limit)].slice(0, limit);
  }

  /**
   * 人格の記録だけを返す（`get_persona` の `events_only`）。絞り方と返すフィールドは `get` の記録と同じ。
   * 一覧の状態、コンテキストの使用量、圧縮回数は作らない（トランスクリプトもプロセスも見ない）。コンソールの詳細のタイムラインが使う。
   */
  async eventsOf(id: string, query: EventsQuery = {}): Promise<PersonaEvents> {
    // 人格の id なら記録から引くだけにする（リポジトリの展開先を確かめない）。owner/repo と、記録にない id は resolve で引く
    const record = (!id.includes("/") && this.deps.state.core.store.get(id)) || (await this.deps.state.core.resolve(id))[0];
    const view = this.viewOf(record, this.deps.state.core.withSupport(await this.deps.state.core.repos()).find((row) => row.name === record.repo));
    return { id: record.id, ...this.eventFields(view, query) };
  }

  /**
   * 記録を issue に結ぶ手立て（`links.ts`）。人格の id から、その人格のリポジトリを手がかりの既定にする。
   * PR は、持っている結果（open な PR と、直近の閉じた PR）の閉じる issue に解く。持っていないリポジトリの番号は issue とみなす。
   * `linkOwned` は、手がかりを書いた人格ごとに、その人格のリポジトリを既定にして結ぶ（メッセージの記録は、送り主と宛先の手がかりを持つ）。
   * `branches` は記録のブランチ（#724）で、そのリポジトリの持っている PR のうちブランチが同じもの（`branchLinkPull`）の番号の手がかりにして一緒に結ぶ。
   * `focus` は番号で引く 1 件（`get_issue_log`）。直近より古い閉じた PR（`pulls`）も持っている PR に足し、PR（`pull`）ならその PR 自身にも結ぶ。
   */
  linker(repos: Repo[], focus?: LinkFocus): Linker {
    const byName = new Map(repos.map((repo) => [repo.name, repo]));
    const byFull = new Map(repos.map((repo) => [repo.fullName.toLowerCase(), repo]));
    const homes = new Map(this.deps.state.core.store.all().flatMap((record) => (byName.has(record.repo) && !isSupport(byName.get(record.repo)!) ? [[record.id, byName.get(record.repo)!.fullName] as const] : [])));
    const pulls = new Map<string, Map<number, WorkPull>>();
    const pullsOf = (repoFull: string): Map<number, WorkPull> => {
      const key = repoFull.toLowerCase();
      let found = pulls.get(key);
      if (!found) {
        // 直近より古い閉じた PR を先に入れ、新しいもので上書きする
        const older = focus?.repo.toLowerCase() === key ? focus.pulls : [];
        found = new Map(byFull.has(key) ? [...older.map((pull) => [pull.number, pull] as const), ...this.deps.github.pullsOf(repoFull)] : []);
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
          for (const row of this.deps.state.working.closed()) if (row.kind === "pull") owned.add(`${row.repo}#${row.number}`);
          for (const full of byFull.keys()) for (const row of this.deps.state.working.of(full)) if (row.kind === "pull") owned.add(`${full}#${row.number}`);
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
    const repos = await this.deps.state.core.availableRepos();
    const entries = this.deps.state.core.records(repos);
    const repoOf = new Map(entries.map(([record, repo]) => [record.id, repo.name] as const));
    const nameOfRepo = new Map(repos.map((repo) => [repo.fullName.toLowerCase(), repo.name] as const));
    const names = plainPersonaNames(entries);
    // リポジトリの記録は、den にある（repos.json の）リポジトリのものだけ
    // 全体の記録を絞るかは、clone のあるリポジトリでなく repos.json の全件で決める（clone を一時的に外しても切り替わらない）
    const listed = (await this.deps.state.core.repos()).filter((repo) => !isSupport(repo));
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
    const support = this.deps.state.core.supportRepo();
    const repo = support?.name === repoName ? support : await this.deps.state.core.repoNamed(repoName);
    // メインの id は短縮名。一覧をまだ作っていなければ記録にないので、必ず入れる
    const personas = [...new Set([repo.name, ...this.deps.state.core.store.all().filter((record) => record.repo === repo.name).map((record) => record.id)])];
    return { repo, view: { personas, repo: isSupport(repo) ? null : repo.fullName, denSince: denSinceOf([repo]) } };
  }

  /** リポジトリ 1 つ分の記録を読む。待たずに、リビジョンと記録を同時に読む。 */
  private readTeam(repo: Repo, view: TeamView, range: { after?: number; before?: number }, limit: number): RepoTimeline {
    const versions = { started: this.deps.startedAt, events: this.events.latest(), event_edits: this.events.editTotal() };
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
      versions: { started: this.deps.startedAt, personas: this.deps.state.core.personasRev, events: this.events.latest(), event_edits: this.events.editTotal(), work: this.deps.state.workState.rev(repo.fullName) },
    };
  }

  /**
   * コンソールの「リポジトリ」の画面の行（`list_activity`）。サポートを除く人格ごとに、対応中（ホームと同じく、オフラインの人格のものは出さない）と、
   * 直近の記録（オン・オフ、ひと眠り、日記の記録、連絡係のお知らせと、リポジトリと全体の記録は飛ばす）。
   */
  async activity(): Promise<{ personas: PersonaActivity[] }> {
    const repos = await this.deps.state.core.workingRepos();
    const names = this.deps.state.core.personaNames(repos);
    const working = new Map<string, PersonaActivity["working"]>();
    for (const repo of repos) {
      for (const row of this.deps.personas.startedRows(repo, names)) working.set(row.persona, [...(working.get(row.persona) ?? []), { number: row.number, kind: row.kind }]);
    }
    return { personas: this.deps.state.core.records(repos).map(([record]) => ({ id: record.id, working: working.get(record.id) ?? [], last: this.lastWork(record.id) })) };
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

  /** メッセージの記録に、事実の記録から決めた届き方（`status`）を添える（コンソールのホーム）。 */
  withStatus<T extends PersonaEvent>(events: T[]): Array<T & { status?: TalkStatus }> {
    const status = this.events.statusOf(events.filter((event) => event.kind === "talk" && event.message === undefined && event.direction === undefined).map((event) => event.seq));
    return events.map((event) => {
      const found = status.get(event.seq);
      return found ? { ...event, status: found } : event;
    });
  }

  /**
   * コンソールのホーム（タイムラインと対応中の issue）のリビジョン。どれかが変わったら、コンソールはホームを読み直す（`stream.ts` の `home`）。
   * `events` は den 全体の一番新しい記録の `seq`、`event_edits` は記録の書き換えの数、`work` はリポジトリの `work_rev` の和、
   * `personas` は人格の一覧のリビジョン（オンライン・オフラインと質問の変化で増える）、
   * `working` は対応中の issue の数（オフラインの人格の対応中を除く。コンソールはドロワーの「対応中 n」に使い、人格のページでは `list_working_issues` を読まない）。
   */
  async homeVersions(): Promise<HomeVersions> {
    const repos = this.deps.state.core.withSupport(await this.deps.state.core.repos());
    return {
      started: this.deps.startedAt,
      events: this.events.latest(),
      event_edits: this.events.editTotal(),
      work: repos.reduce((sum, repo) => sum + this.deps.state.workState.rev(repo.fullName), 0),
      personas: this.deps.state.core.personasRev,
      working: await this.workingCount(),
    };
  }

  /** 対応中の issue の数（`list_working_issues` が返すうち、直近に閉じた issue を除いた数）。ドロワーの「対応中 n」に使う。 */
  private async workingCount(): Promise<number> {
    const repos = await this.deps.state.core.workingRepos();
    const names = this.deps.state.core.personaNames(repos);
    return repos.reduce((sum, repo) => sum + this.deps.personas.startedRows(repo, names).length, 0);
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
    if (!this.deps.messages) throw new DenError("unavailable", "要約がありません");
    const result = this.deps.messages.flag(message as number, flagged);
    if (result === null) throw new DenError("not_found", `メッセージがありません: ${message}`);
    if (result === "pending") throw new DenError("conflict", "要約を作っている間はフラグを付けられません");
    if (result === "fixed") throw new DenError("conflict", "作り直せない要約（本文がない・本文の先頭や見出しにフォールバックしたもの）にはフラグを付けられません");
    return { message: result.seq, flagged: result.flagged_at !== null, flagged_at: result.flagged_at, rev: result.rev };
  }

  /** フラグの付いた要約の一覧（`list_flagged_digests`）。名前は den の人格なら今の名前、なければ記録に残した名前。 */
  async flaggedDigests(): Promise<{ digests: FlaggedDigest[] }> {
    if (!this.deps.messages) return { digests: [] };
    const names = plainPersonaNames(this.deps.state.core.records(await this.deps.state.core.availableRepos()));
    return { digests: this.deps.messages.flaggedList(names) };
  }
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
