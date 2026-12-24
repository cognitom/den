// GitHub への問い合わせの処理。issue と PR の定期の問い合わせと取り直し、待っている issue の解決、PR の変化のお知らせ、変化量の取得、閉じた印の片付け、書き換えの検出。
// マージ権は `MergeRights`、受け持ちとオールグリーンは `Ownership`、お知らせの送信待ちは `NoticeQueue`、人格のプロセスは `PersonaDesk` に任せる。

import { DenError } from "../state/errors.ts";
import type { Events } from "../state/events.ts";
import { gitActions, gitOps, workItem, workTargets } from "../transcript/github.ts";
import type { IssueStatus, StatusContext } from "../state/issue-state.ts";
import type { PullNotice, WorkNotice } from "../state/notice-queue.ts";
import { issueUrl } from "../state/ownership.ts";
import type { PersonaDesk } from "./persona-desk.ts";
import type { ClosedPull, ClosedRow, PullEnd } from "../state/queues.ts";
import { type Repo, workRepo } from "../config/repos.ts";
import type { State } from "../state/state.ts";
import type { Store } from "../state/store.ts";
import { isSupport } from "../config/support.ts";
import { REFRESH_MARGIN, REREAD_SHOWN_MS } from "../transcript/transcript-read.ts";
import { type PullChange, waitChanges, withTimeout, type WorkIssue, type WorkPull } from "../state/work.ts";

/** GitHub の issue と PR を問い合わせる間隔（`pollWork`）。 */
export const WORK_INTERVAL = 5 * 60_000;
/** 持っている issue と PR の結果を古いとみなすまでの間。定期の取得 2 回分。 */
const WORK_STALE_MS = 2 * WORK_INTERVAL;
/** 操作の前に、古い結果の取り直し（`refreshStale`）を待つ間。 */
const REFRESH_TIMEOUT = 10_000;
/** `list_working_issues` が対応中の後ろに返す、直近に閉じた issue の数（全リポジトリで）。 */
export const CLOSED_ISSUES_SHOWN = 3;

/** お知らせする PR の変化と、その PR のオーナー。 */
type OwnedPull = { change: PullChange & { state: PullNotice }; personas: string[] };

/** 止めている issue がすべて閉じた issue と、そのオーナー。 */
type UnblockedIssue = { issue: WorkIssue; persona: string };

export type GithubDeskDeps = {
  state: State;
  /** den を動かしているアカウントのほかに信頼するアカウント。 */
  trustedAccounts: readonly string[];
  /** 連絡係を持つ den か。持たなければお知らせの宛先を引かない。 */
  liaison: boolean;
  /** den を起動した時刻。 */
  startedAt: number;
  personas: PersonaDesk;
};

export class GithubDesk {
  private readonly store: Store;
  private readonly events: Events;
  private readonly now: () => number;
  /** den を動かしているアカウントのほかに信頼するアカウント（小文字）。 */
  private readonly trustedAccounts: ReadonlySet<string>;
  /** 人格が本文かタイトルを書き換えた issue と PR（`owner/repo` の小文字と番号の `rereadKey` ごと）の、最後の書き換えの連番（`rereadSeq`）と、記録した時刻。den の中だけで持つ。 */
  private readonly rereads = new Map<string, { repo: string; number: number; seq: number; at: number }>();
  /** 記録した書き換え（ツールの呼び出しの id と `rereadKey`）と、記録した時刻。同じ書き換えは 1 度だけ記録する（フックで記録したものを見回りで重ねない）。 */
  private readonly rereadCalls = new Map<string, number>();
  /** 書き換えの連番。den を起動した時刻から 1 ずつ増やす（起動し直しても、前の起動の値と重ならない）。 */
  private rereadSeq: number;
  private polling = false;
  /** リポジトリ（`owner/repo` を小文字にしたもの）ごとの問い合わせ。`tail` は最後に頼んだ問い合わせ、`waiting` はまだ走り始めていない問い合わせ。 */
  private readonly workPolls = new Map<string, { tail: Promise<void>; waiting: Promise<void> | null }>();
  /** リポジトリごとに、最後に問い合わせを始めた時刻。見回りで、もう結果に入っているコマンドを重ねて問い合わせないために使う。 */
  private readonly workPolledAt = new Map<string, number>();
  /** リポジトリごとに、最後にフックが問い合わせ直しを頼んだ時刻。見回りで、同じコマンドを重ねて問い合わせないために使う。 */
  private readonly workHookedAt = new Map<string, number>();

  constructor(private readonly deps: GithubDeskDeps) {
    this.store = deps.state.core.store;
    this.events = deps.state.core.events;
    this.now = deps.state.core.now;
    this.trustedAccounts = new Set(deps.trustedAccounts.map((login) => login.toLowerCase()));
    this.rereadSeq = deps.startedAt;
  }

  /** リポジトリ `repoFull` の、直近の `REREAD_SHOWN_MS` に人格が書き換えた issue と PR の番号ごとの、最後の書き換えの連番（`RepoWorkSummary.rereads`）。 */
  rereadsOf(repoFull: string): Record<string, number> {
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
  noteRewrite(repo: Repo, number: number, call: string): void {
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
    this.deps.state.workState.touch(repo.fullName);
  }

  /**
   * リポジトリの issue と PR を、見回りを待たずに GitHub から問い合わせ直す（`refresh_work`）。
   * issue か PR のどちらかを問い合わせ直せないか、`REFRESH_TIMEOUT` を過ぎたら `github_failed`（問い合わせは走らせたまま）。
   */
  async refresh(repo: Repo): Promise<void> {
    const since = this.now();
    const done = await this.pollWithin(repo, REFRESH_TIMEOUT);
    // 問い合わせに失敗した側は前の結果を持ち続けるので、取得した時刻で見分ける
    const held = this.deps.state.workState.get(repo.fullName);
    const fresh = (at: number | null | undefined) => at != null && at >= since;
    if (!done || !fresh(held?.issues_at) || !fresh(held?.pulls_at)) throw new DenError("github_failed", `GitHub から ${repo.fullName} の issue と PR を取得できませんでした`);
  }

  /** issue と PR の両方を、den を起動してから 1 度は取れたか。 */
  private workFetched(repo: Repo): boolean {
    const held = this.deps.state.workState.get(repo.fullName);
    return held !== null && held.issues_at !== null && held.pulls_at !== null;
  }

  /**
   * オンラインの人格のいるリポジトリの issue と PR を問い合わせる。5 分ごとに呼ぶ。問い合わせのしかたは `runPoll`。
   * 結果はメモリにしかなく、起動し直すと消えるので、オフラインのリポジトリも 1 度取れるまでは問い合わせる（#1138）。
   */
  async pollWork(): Promise<void> {
    // 閉じた PR の取得のうち失敗した分は、問い合わせないリポジトリの分もやり直す
    this.deps.state.workState.resumeClosed();
    if (this.polling) return;
    this.polling = true;
    try {
      const { repos, targets } = await this.deps.state.core.locked(async () => {
        const available = await this.deps.state.core.availableRepos();
        const entries = this.deps.state.core.records(available);
        const byJob = await this.deps.personas.agentsOf(entries.map(([record]) => record));
        const online = new Set(entries.flatMap(([record, repo]) => (this.deps.personas.processOf(record, byJob) !== null ? [repo.name] : [])));
        // サポートは GitHub のリポジトリを持たないので問い合わせない
        const repos = available.filter((repo) => !isSupport(repo));
        return { repos, targets: repos.filter((repo) => online.has(repo.name) || !this.workFetched(repo)) };
      }, false); // 読むだけ。一覧は変えない
      // den を動かしているアカウントは、取れるまで見回りのたびに、issue の問い合わせの前に 1 回取りにいく。読めなくても issue の見回りは続ける。
      // 初めて取れたら、同僚の issue が変わるので、もう結果を持っているリポジトリのリビジョンを上げる
      if (await this.deps.state.workState.lookupViewer()) for (const repo of repos) if (this.deps.state.workState.get(repo.fullName)) this.deps.state.workState.touch(repo.fullName);
      // 結び付かないまま古くなった番号の分からない作成は、問い合わせないリポジトリの分も消す
      try {
        this.deps.state.creators.expire(this.now());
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
  pollRepo(repo: Repo, repos?: Repo[]): Promise<void> {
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

  /** 問い合わせ直すのを `timeout` まで待つ（`pollRepo`）。終わったら true、失敗したか過ぎたら false（過ぎたら問い合わせは走らせたまま）。ロックの中から呼ばない。 */
  async pollWithin(repo: Repo, timeout: number): Promise<boolean> {
    const poll = this.pollRepo(repo).then(
      () => true,
      (error) => {
        console.error("work:", error);
        return false;
      },
    );
    return (await withTimeout(timeout, () => poll)) ?? false;
  }

  /**
   * 問い合わせの間はロックを持たない。前の問い合わせで open だった PR がマージされたか閉じられたら、そのリポジトリの記録に足す。
   * 人格が自分でマージした PR（「PR #85 をマージ」の記録がある）は重ねて出さない。`issues` のマージ権から、閉じた issue を外す。
   */
  private async runPoll(repo: Repo, repos?: Repo[]): Promise<void> {
    const since = this.now();
    this.workPolledAt.set(repo.fullName.toLowerCase(), since);
    const before = this.deps.state.workState.rev(repo.fullName);
    // URL を出さずに立てた issue は、結果を持ち替えた後、リビジョンを上げて知らせる前に、番号の分からない作成とタイトルで結び付ける。
    // head が変わった PR と閉じた PR のオールグリーン（#1147）も、そこで外す
    const settle = (fetched: readonly WorkPull[] | null) => {
      const linked = this.deps.state.ownership.linkCreations(repo.fullName, [], false);
      return this.deps.state.ownership.dropStaleGreens(repo, fetched, since) || linked;
    };
    const changes = await this.deps.state.workState.poll(repo.fullName, settle).finally(() => {
      if (this.deps.state.workState.rev(repo.fullName) !== before) this.deps.state.core.changes.notify();
    });
    // PR のお知らせの宛先は、キューから削除する前のオーナー
    const owners = this.pullOwners(changes);
    const unblocked = this.unblockedOwners(repo, this.settleWaits(repo));
    // 宣言を外す処理が失敗しても（den.db・GitHub）、マージ権の外しと PR の記録は続ける
    if (this.deps.state.working.any()) {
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
    const issueRights = this.deps.state.mergeRights.hasIssues();
    const ended = changes.some((change) => change.state === "merged" || change.state === "closed");
    if (!issueRights && !ended && owners.length === 0 && unblocked.length === 0 && rewritten.length === 0) return;
    // マージ権と記録は den.db に書くので、personas.json は書かない。一覧のリビジョンは、マージ権を外したときだけ増やす
    await this.deps.state.core.locked(async () => {
      let dropped = this.deps.state.mergeRights.resetClosed(repos ?? (await this.deps.state.core.availableRepos()));
      const found = rewritten.filter(({ number, status }) => this.deps.state.states.report(repo.fullName, number, status, this.now()));
      const reported = found.map(({ number }) => number);
      for (const { number, status } of found) {
        const text = status.overflowed ? `#${number} は 10 回を超えて編集されたので、受け入れ直してください` : `#${number} が外から書き換えられた`;
        this.deps.state.core.addRepoEvent(repo, text, ["den"], issueUrl(repo, number));
      }
      const overflowed = found.filter(({ status }) => status.overflowed).map(({ number }) => number);
      if (this.deps.state.mergeRights.dropRepo(repo, reported.filter((number) => !overflowed.includes(number)), "外から書き換えられた")) dropped = true;
      if (this.deps.state.mergeRights.dropRepo(repo, overflowed, "10 回を超えて編集された")) dropped = true;
      try {
        if (this.deps.state.working.clear(repo.fullName, reported).length > 0) this.deps.state.workState.touch(repo.fullName);
      } catch (error) {
        console.error(`working: ${repo.fullName}: 外から書き換えられた issue をキューから削除できません:`, error);
      }
      if (dropped) this.deps.state.core.bumpPersonas();
      for (const change of changes) {
        if (change.state !== "merged" && change.state !== "closed") continue;
        if (change.state === "merged" && this.mergedBy(change.pull.url)) continue;
        const event = pullEvent({ ...change, state: change.state });
        this.deps.state.core.addSharedEvent(repo.fullName, "pr", event.text, event.tags, event.at ?? this.now(), change.pull.url, change.pull.title ? { title: change.pull.title } : {});
      }
      this.deps.state.noticeQueue.addWorkNotices([...this.pullNotices(owners), ...this.unblockedNotices(unblocked)]);
    }, false);
  }

  /**
   * 持っている issue と `den.db` の待っている印（`issue-waits.ts`）を比べ、印を書き直す（#1397）。止めている issue がすべて閉じた issue を返す。
   * その印は、知らせが人格に届いたときに消す（`NoticeDesk.pendingNotices`）。オーナーがいない・連絡係がオフで知らせられない間も残すので、後でオーナーが付けば知らせる。
   * den が止まっている間に閉じた分と、届ける前に den が止まった分も、起動した後の見回りで返す。den.db を読み書きできなければ記録に残して空を返す。
   */
  private settleWaits(repo: Repo): WorkIssue[] {
    const held = this.deps.state.workState.get(repo.fullName);
    if (held?.issues_at == null) return [];
    try {
      const { add, unblocked, drop } = waitChanges(held.issues, this.deps.state.waits.of(repo.fullName));
      if (add.length > 0 || drop.length > 0) this.deps.state.waits.update(repo.fullName, add, drop, this.now());
      return unblocked;
    } catch (error) {
      console.error(`issue: ${repo.fullName}: 待っている issue の印を読み書きできません:`, error);
      return [];
    }
  }

  /** 止めている issue がすべて閉じた issue（`issues`）ごとに、オーナー（キューに入れていた人格）を引く。オーナーのいない issue は返さない。連絡係を持たない den では引かない。 */
  private unblockedOwners(repo: Repo, issues: readonly WorkIssue[]): UnblockedIssue[] {
    if (!this.deps.liaison) return [];
    return issues.flatMap((issue) => {
      try {
        const persona = this.deps.state.working.owner(repo.fullName, issue.number)?.persona;
        return persona ? [{ issue, persona }] : [];
      } catch (error) {
        console.error(`working: ${repo.fullName}: #${issue.number} のオーナーを引けません:`, error);
        return [];
      }
    });
  }

  /** 止めている issue がすべて閉じた issue のオーナーへのお知らせ（#1397）。もういない人格には知らせない。宛先がオフラインなら、ほかのお知らせと同じく、オンラインになってから届く。 */
  private unblockedNotices(found: readonly UnblockedIssue[]): WorkNotice[] {
    return found.flatMap(({ issue, persona }) => (this.store.get(persona) ? [{ kind: "unblocked", persona, key: issue.url.toLowerCase(), text: unblockedText(issue) }] : []));
  }

  /** リポジトリの持っている PR（番号ごと）。直近の閉じた PR も入れ、持っている結果（新しい）で上書きする。 */
  pullsOf(repoFull: string): Map<number, WorkPull> {
    return new Map([...this.deps.state.workState.closedPulls(repoFull).pulls, ...(this.deps.state.workState.get(repoFull)?.pulls ?? [])].map((pull) => [pull.number, pull]));
  }

  /** 対象の PR（`diffTargets`）のうち open なものの変化量を読み直す。マージされた PR の分は `den.db` に残してある。失敗しても投げない。 */
  private async refreshDiffs(repo: Repo): Promise<void> {
    try {
      const targets = this.diffTargets(repo, await this.deps.state.core.workingRepos());
      await this.deps.state.workState.readDiffs(repo.fullName, [...targets].flatMap(([number, state]) => (state === "open" ? [number] : [])));
    } catch (error) {
      console.error(`work: ${repo.fullName}: PR の変化量を読めません:`, error);
    }
  }

  /**
   * 変化量をコンソールに出す PR の番号と状態（#1133。番号の順）。対応中の open な PR（対応中の issue を閉じる PR と、対応中の PR）と、
   * 最近クローズしたものとして出す、マージされた PR（ホームの列と、イシューのタブの直近の閉じた PR）。`repos` はホームに出すリポジトリ。
   */
  diffTargets(repo: Repo, repos: Repo[]): Map<number, "open" | "merged"> {
    const known = this.pullsOf(repo.fullName);
    const targets = new Map<number, "open" | "merged">();
    const add = (wanted: "open" | "merged", number: number, state: WorkPull["state"] | null) => {
      if (state === wanted) targets.set(number, wanted);
    };
    for (const row of this.deps.state.working.of(repo.fullName)) {
      if (row.working_at === null) continue;
      if (row.kind === "pull") add("open", row.number, known.get(row.number)?.state ?? "open");
      else for (const pull of closingPulls(known, repo.fullName, row.number)) add("open", pull.number, pull.state);
    }
    for (const pull of this.deps.state.workState.closedPulls(repo.fullName).pulls) add("merged", pull.number, pull.state);
    for (const { row, repo: home } of this.recentlyClosed(repos, this.deps.state.core.personaNames(repos))) {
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
  recentlyClosed(repos: Repo[], names: ReadonlyMap<string, string>): Array<{ row: ClosedRow; repo: Repo }> {
    const byKey = new Map(repos.map((repo) => [repo.fullName.toLowerCase(), repo]));
    const found: Array<{ row: ClosedRow; repo: Repo }> = [];
    for (const row of this.deps.state.working.closed()) {
      if (found.length >= CLOSED_ISSUES_SHOWN) break;
      const repo = byKey.get(row.repo);
      if (!repo || !names.has(row.persona) || this.deps.state.working.owner(repo.fullName, row.number)) continue;
      const held = this.deps.state.workState.get(repo.fullName);
      const now = (row.kind === "pull" ? held?.pulls : held?.issues)?.find((item) => item.number === row.number);
      if (now?.state !== "open") found.push({ row, repo });
    }
    return found;
  }

  /**
   * マージされた PR、新しく出た PR、push された PR（`changes` の `merged`・`opened`・`pushed`）ごとに、その PR と PR が閉じる issue のオーナー（キューに入れていた人格）を引く。オーナーのいない PR は返さない。
   * PR が閉じた後はキューから削除するので、削除する前に呼ぶ。キューを読めなければ知らせない。
   */
  private pullOwners(changes: readonly PullChange[]): OwnedPull[] {
    const found: OwnedPull[] = [];
    // 連絡係を持たない den では知らせないので、引かない（出た・push された PR だけの見回りで、ロックに入らないように）
    if (!this.deps.liaison) return found;
    for (const change of changes) {
      // fork から出た PR は知らせない（外からの PR や push で、人格が動く道にしない）
      if (change.state === "closed" || change.pull.cross_repository) continue;
      try {
        const items = [{ repo: change.repo, number: change.pull.number }, ...change.pull.closes];
        const personas = [...new Set(items.flatMap((item) => this.deps.state.working.owner(item.repo, item.number)?.persona ?? []))];
        if (personas.length > 0) found.push({ change: { ...change, state: change.state }, personas });
      } catch (error) {
        console.error(`working: ${change.repo}: PR #${change.pull.number} のオーナーを引けません:`, error);
      }
    }
    return found;
  }

  /**
   * PR のオーナーへの「PR #n がマージされました」（#1036）「PR #n が出ました」「PR #n に push されました」（#1245）のお知らせ。その後の片付けは人格に任せる。
   * オーナーが自分でマージした・作成した・push した PR（`pullDoneBy`）と、もういない人格には知らせない。
   */
  private pullNotices(found: readonly OwnedPull[]): WorkNotice[] {
    return found.flatMap(({ change, personas }) => {
      const { pull, state: kind } = change;
      const pushed = kind === "pushed" ? { rounds: [{ since: change.since, at: this.now() }], branch: branchUrl(change.repo, pull.branch) } : {};
      return personas
        .filter((persona) => this.store.get(persona))
        .map((persona) => ({ kind, persona, key: pull.url.toLowerCase(), text: pullNoticeText(kind, pull), ...pushed }))
        .filter((notice) => !this.pullDoneBy(notice));
    });
  }

  /** 人格（かそのサブエージェント）が作成した PR（「PR #n を作成」の記録）か。`url` は PR の URL。 */
  createdPull(persona: string, url: string): boolean {
    return this.events.withUrl(url, persona).some((event) => event.tags.includes("github") && event.text.startsWith("PR ") && event.text.endsWith("を作成"));
  }

  /** 人格 `persona`（省けばどれかの人格）の記録に、その PR を自分でマージした記録（「PR … をマージ」）があるか。 */
  private mergedBy(url: string, persona?: string): boolean {
    return this.events.withUrl(url, persona).some((event) => event.tags.includes("github") && event.text.endsWith("をマージ"));
  }

  /**
   * PR のお知らせ（`merged`・`opened`・`pushed`）の PR を、宛先の人格が自分でマージした・作成した・push したか。
   * マージと作成は PR の URL の記録（「PR … をマージ」「PR #n を作成」）で見る。push は、head が変わったと見た回（`rounds`）のすべてに、
   * その回の前の問い合わせ（`since`）の `REFRESH_MARGIN` 前から、変わったと見た時刻（`at`）までの、PR のブランチの URL の push の記録（「… に push」）があるときだけ、自分で push したとみなす
   * （問い合わせの最中に push すると、その問い合わせに間に合わないことがある。ブランチの分からない push の記録は数えない。外からの push を落とさないため）。
   */
  pullDoneBy({ kind, persona, key, rounds, branch }: Pick<WorkNotice, "persona" | "rounds" | "branch"> & { kind: string; key: string | null }): boolean {
    if (key === null) return false;
    if (kind === "merged") return this.mergedBy(key, persona);
    if (kind === "opened") return this.store.get(persona) !== undefined && this.createdPull(persona, key);
    if (kind !== "pushed" || !branch || !rounds?.length) return false;
    const pushes = this.events.withUrl(branch, persona).filter((event) => event.tags.includes("github") && event.text.endsWith(" push"));
    return rounds.every(({ since, at }) => pushes.some((event) => event.at >= since - REFRESH_MARGIN && event.at <= at));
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
    const repos = await this.deps.state.core.repos();
    for (const action of call ? gitActions(gitOps(command), output) : []) {
      const repo = workRepo({ repo: action.repo, path: null }, cwd, record, repos);
      if (repo) this.noteRewrite(repo, action.number, call!);
    }
    const chosen = new Map<string, Repo>();
    for (const target of targets) {
      const repo = workRepo(target, cwd, record, repos);
      if (repo) chosen.set(repo.name, repo);
    }
    for (const repo of chosen.values()) {
      this.workHookedAt.set(repo.fullName.toLowerCase(), this.now());
      this.pollRepo(repo).catch((error) => console.error("work:", error));
    }
    return { repos: [...chosen.keys()] };
  }

  /**
   * トランスクリプトを読んで分かったリポジトリを問い合わせ直し、終わるまで待つ。`at` はきっかけ（コマンドの結果か、受けたメッセージ）の時刻。
   * `at` 以後に問い合わせ始めていれば重ねない。`at` より前に始めた定期の問い合わせは、コマンドの変更を取りこぼしうるので数えない。
   * フックの依頼だけは、結果の行がフックの後に書かれることがあるので、`at` の `REFRESH_MARGIN` 前から後に頼まれていれば重ねない。
   */
  async pollRefreshes(refreshes: ReadonlyMap<string, { repo: Repo; at: number }>): Promise<void> {
    const due = [...refreshes.values()].filter(({ repo, at }) => {
      const id = repo.fullName.toLowerCase();
      return (this.workPolledAt.get(id) ?? -Infinity) < at && (this.workHookedAt.get(id) ?? -Infinity) < at - REFRESH_MARGIN;
    });
    await Promise.all(due.map(({ repo }) => this.pollRepo(repo).catch((error) => console.error("work:", error))));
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
    const held = this.deps.state.workState.get(repo.fullName);
    const rows = this.deps.state.working.of(repo.fullName);
    if (!held || rows.length === 0) return;
    const marked = new Set(held.issues_at === null ? [] : rows.filter((row) => row.kind === "issue").map((row) => row.number));
    const state = new Map(held.issues.map((issue) => [issue.number, issue.state]));
    const titles = new Map(held.issues.map((issue) => [issue.number, issue.title]));
    const reasons = new Map(held.issues.flatMap((issue) => (issue.state_reason === null ? [] : [[issue.number, issue.state_reason] as const])));
    const gone = [...marked].filter((number) => state.get(number) === "closed");
    // 閉じた issue（ない番号は除く）の受け持ちは、コンソールのホームの直近に閉じた issue に残す
    const closed = new Set(gone);
    for (const number of held.issues_capped ? [] : [...marked].filter((n) => !state.has(n))) {
      const found = await this.deps.state.workState.issueState(repo.fullName, number);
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
          const looked = await this.deps.state.workState.issueState(repo.fullName, row.number);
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
    const removed = this.deps.state.working.clear(repo.fullName, gone);
    if (removed.length === 0) return;
    try {
      const done = removed.filter((row) => closed.has(row.number));
      const known = this.pullsOf(repo.fullName);
      // PR の行（#723）には閉じる PR を残さない
      const pulls = new Map(done.map((row) => [row.number, row.kind === "pull" ? [] : closingPulls(known, repo.fullName, row.number)]));
      this.deps.state.working.recordClosed(repo.fullName, done, titles, pulls, this.now(), reasons, ends);
    } catch (error) {
      console.error(`working: ${repo.fullName}: 閉じた issue のオーナーを残せません:`, error);
    }
    this.deps.state.workState.touch(repo.fullName);
  }

  /**
   * 持っている open な issue のうち、受け入れた後に外からタイトルか本文を変えられ、まだ知らせていないもの。
   * den を動かしているアカウントが分からない間は、どの issue も編集では「外から」にならないので、見つからない。
   */
  private findRewrites(repo: Repo): Array<{ number: number; status: IssueStatus }> {
    const issues = (this.deps.state.workState.get(repo.fullName)?.issues ?? []).filter((issue) => issue.state === "open");
    if (issues.length === 0) return [];
    const status = this.deps.state.states.of(repo.fullName, this.statusContext(repo.fullName));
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
  statusContext(repoFull: string, strict = false): StatusContext {
    const viewer = this.deps.state.workState.viewer()?.toLowerCase() ?? null;
    const created = new Map([...this.deps.state.creators.of(repoFull)].map(([number, creator]) => [number, creator.at]));
    if (viewer === null && !strict) return { created, trusted: null };
    return { created, trusted: (login) => login !== null && (login.toLowerCase() === viewer || this.trustedAccounts.has(login.toLowerCase())) };
  }

  /**
   * PR を信頼するアカウント（den を動かしているアカウントと `trustedAccounts`）が立てたか。
   * den を動かしているアカウントが分からない間は `trustedAccounts` だけを信頼する。立てた人が分からなければ信頼しない。
   */
  trustedAuthor(repoFull: string, pull: Pick<WorkPull, "author">): boolean {
    return this.statusContext(repoFull, true).trusted?.(pull.author ?? null) ?? false;
  }

  /**
   * 持っている issue か PR の結果が古ければ（`WORK_STALE_MS`）、リポジトリごと取り直すのを待つ。issue か PR を操作する前に呼ぶ（#1141）。
   * オフラインのリポジトリは定期に取り直さないので、その後に閉じられた・マージされた・書き換えられたものを古い結果で決めないため。1 度も取れていなければ何もしない（番号ごとに引いて決める）。
   * 取り直せないか、`REFRESH_TIMEOUT` を過ぎたら、止めずに持っている結果で進める。`pollRepo` がロックを取るので、ロックの中から呼ばない。
   */
  async refreshStale(repo: Repo): Promise<void> {
    const held = this.deps.state.workState.get(repo.fullName);
    const stale = (at: number | null | undefined) => at != null && this.now() - at >= WORK_STALE_MS;
    if (!stale(held?.issues_at) && !stale(held?.pulls_at)) return;
    await this.pollWithin(repo, REFRESH_TIMEOUT);
  }
}

/** 問い合わせで見つけた、PR がマージされた・閉じられた記録。`at` はマージした時刻・閉じた時刻（分からなければ null）。 */
function pullEvent(change: PullChange & { state: "merged" | "closed" }): { text: string; tags: string[]; at: number | null } {
  if (change.state === "merged") return { text: `PR #${change.pull.number} がマージされた`, tags: ["github", "important"], at: change.pull.merged_at };
  return { text: `PR #${change.pull.number} が閉じられた`, tags: ["github"], at: change.pull.closed_at };
}

/** 受け持ちの PR がマージされた・出た・push されたお知らせの文。タイトルは入れない（外から書き換えられることがある）。 */
function pullNoticeText(kind: PullNotice, pull: Pick<WorkPull, "number" | "url">): string {
  const what = { merged: "がマージされました", opened: "が出ました", pushed: "に push されました" }[kind];
  return `den から、PR のお知らせです。\nPR #${pull.number}（${pull.url}）${what}。`;
}

/**
 * 受け持ちの issue を止めていた issue（GitHub の依存関係の Blocked by）がすべて閉じたお知らせの文（#1397）。止めていた issue は、同じリポジトリなら `#n`、ほかは `owner/repo#n`。
 * タイトルは入れない（外から書き換えられることがある）。
 */
function unblockedText(issue: Pick<WorkIssue, "number" | "url" | "blocked_by">): string {
  const repo = workItem(issue.url)?.repo.toLowerCase() ?? null;
  const refs = (issue.blocked_by ?? []).map((blocker) => (blocker.repo.toLowerCase() === repo ? `#${blocker.number}` : `${blocker.repo}#${blocker.number}`));
  return `den から、issue のお知らせです。\n#${issue.number}（${issue.url}）を止めていた ${refs.join("、")} がすべて閉じました。取りかかれるか確かめてください。`;
}

/** PR のブランチの URL（push の記録の URL と同じ形。`owner/repo` の `branch`）。 */
function branchUrl(repo: string, branch: string): string {
  return `https://github.com/${repo}/tree/${branch}`;
}

/** 読み直しの鍵（`owner/repo` の小文字と番号）。 */
function rereadKey(repoFull: string, number: number): string {
  return `${repoFull.toLowerCase()}#${number}`;
}

/** `pulls`（den が持つリポジトリの PR）のうち、`repoFull` の issue `number` を閉じるもの（番号、状態、URL。番号の順）。 */
function closingPulls(pulls: ReadonlyMap<number, WorkPull>, repoFull: string, number: number): ClosedPull[] {
  return [...pulls.values()]
    .filter((pull) => pull.closes.some((issue) => issue.repo.toLowerCase() === repoFull.toLowerCase() && issue.number === number))
    .sort((a, b) => a.number - b.number)
    .map((pull) => ({ number: pull.number, state: pull.state, url: pull.url }));
}

/** `closingPulls` に、閉じたときに残した PR（`kept`）のうち持っていないものを足す。番号の順。 */
export function pullsClosing(pulls: ReadonlyMap<number, WorkPull>, repoFull: string, number: number, kept: readonly ClosedPull[]): ClosedPull[] {
  const live = closingPulls(pulls, repoFull, number);
  return [...live, ...kept.filter((pull) => !live.some((row) => row.number === pull.number))].sort((a, b) => a.number - b.number);
}
