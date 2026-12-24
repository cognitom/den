// キューの操作。人格と利用者が issue と PR を並びに入れる・並べ替える・移す・外す、対応中、オールグリーン、コンソールの「進める」「停止」と、その前の確かめ、作られたばかりの PR をキューに入れるかを決める処理。
// 受け持ちの記録は `Ownership`、GitHub の結果の取り直しと信頼するアカウントは `GithubDesk`、マージ権は `MergeRights`、お知らせの送信待ちは `NoticeQueue`、人格のオン・オフは `PowerDesk`、トランスクリプトの読み取りは `TranscriptDesk` に任せる。

import { type LinkIssue, PULL_GIVE_UP_MS } from "../state/creators.ts";
import { DenError } from "../state/errors.ts";
import type { GithubDesk } from "./github-desk.ts";
import type { IssueStatus, StatusIssue } from "../state/issue-state.ts";
import { issueArg, itemLabel, itemUrl, NO_OWNER, type PersonaRef, type WorkingPersona } from "../state/ownership.ts";
import type { PowerDesk } from "./power-desk.ts";
import type { QueueKind } from "../state/queues.ts";
import { plainName, type Repo } from "../config/repos.ts";
import type { State } from "../state/state.ts";
import type { PersonaRecord, Store } from "../state/store.ts";
import { isSupport, SUPPORT_NO_ISSUES } from "../config/support.ts";
import type { TranscriptDesk } from "./transcript-desk.ts";
import type { IssueLookup, WorkPull } from "../state/work.ts";

/** `set_all_green` の結果。`all_green` は立てた・取り下げた後の状態、`head` は立てたときの PR の head（取り下げたら null）、`work_rev` はその後の `list_work` のリビジョン。 */
export type AllGreenResult = { repo: string; repo_full: string; pr: number; all_green: boolean; head: string | null; work_rev: number };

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

/** `stop_issue` の結果。`persona` は受け持っていた人格（知らせる相手）。 */
export type StopResult = { repo: string; repo_full: string; issue: number; persona: PersonaRef; work_rev: number };

export type QueueDeskDeps = {
  state: State;
  /** 連絡係を持つ den か。持たなければ「進める」と「停止」を断る。 */
  liaison: boolean;
  github: GithubDesk;
  power: PowerDesk;
  transcripts: TranscriptDesk;
};

export class QueueDesk {
  private readonly store: Store;
  private readonly now: () => number;

  constructor(private readonly deps: QueueDeskDeps) {
    this.store = deps.state.core.store;
    this.now = deps.state.core.now;
  }

  /**
   * open な issue でなければ投げる。持っている結果にない番号は GitHub で 1 件引いて確かめる（立てたばかりで、まだ問い合わせていない issue もある）。
   * 持っている結果が古いかは見ない。操作の入口で、先に `refreshStale` を呼ぶ。
   * 閉じている issue は `conflict`（`closed` が真なら通す）、issue でない番号（PR、ない番号）は `invalid`、確かめられなければ `github_failed`。返すのは issue とその状態。
   * `catchUp` があり、受け入れていない issue なら、トランスクリプトの読みかけの分を読んでから決め直す（人格が立てたばかりで、作成の記録をまだ読んでいない issue のため）。
   * `catchUp` が人格なら、先にその人格だけを読み、それでも受け入れていなければオンラインの人格すべてを読む（立てたのはその人格とは限らない）。
   * 先に 1 人だけを読むのは、全員を読むと解析の時間（`talkBudget`）を使い切ってその人格まで届かないことがあり、全員を読むのは重いため。`all` ならはじめから全員を読む。
   */
  async requireIssue(
    repo: Repo,
    number: number,
    closed = false,
    catchUp: PersonaRecord | "all" | null = null,
    looked?: IssueLookup,
  ): Promise<{ issue: StatusIssue & LinkIssue; status: IssueStatus }> {
    if (isSupport(repo)) throw new DenError("invalid", SUPPORT_NO_ISSUES);
    const held = this.deps.state.workState.get(repo.fullName)?.issues.find((row) => row.number === number);
    // `looked` は呼び出し側が GitHub で引いたばかりの結果（引き直さない）
    const found = held ?? looked ?? (await this.deps.state.workState.issueState(repo.fullName, number));
    if (found === null) throw new DenError("github_failed", `#${number} を GitHub から取得できませんでした`);
    if (found.state === "gone") throw new DenError("invalid", `#${number} は issue ではありません（PR の番号か、ない番号です）`);
    if (found.state === "closed" && !closed) throw new DenError("conflict", `#${number} は閉じています`);
    const issue = { ...found, state: found.state, number };
    let status = this.deps.state.states.one(repo.fullName, issue, this.deps.github.statusContext(repo.fullName));
    if (catchUp === null || status.accepted_at !== null) return { issue, status };
    for (const only of catchUp === "all" ? [null] : [catchUp, null]) {
      await this.deps.transcripts.catchUpTranscripts(only);
      // URL を出さずに立てた issue は、番号の分からない作成と結び付けてから決める
      this.deps.state.ownership.linkCreations(repo.fullName, [{ ...found, number }]);
      status = this.deps.state.states.one(repo.fullName, issue, this.deps.github.statusContext(repo.fullName));
      if (status.accepted_at !== null) break;
    }
    return { issue, status };
  }

  /**
   * issue（か PR）の受け持ちを、ツールの結果の形で。`kind` は、並びに入っていれば並びの種類、なければ渡した種類（渡さなければ、持っている結果の PR にあれば PR、なければ issue）。
   */
  private ownerResult(repo: Repo, number: number, kind?: QueueKind): WorkingResult {
    const { owners } = this.deps.state.ownership.queuesOf(repo, this.deps.state.core.personaNames([repo]));
    const found = this.deps.state.working.owner(repo.fullName, number)?.kind ?? kind ?? (this.deps.state.workState.get(repo.fullName)?.pulls.some((pull) => pull.number === number) ? "pull" : "issue");
    return { repo: repo.name, repo_full: repo.fullName, issue: number, kind: found, ...(owners.get(number) ?? NO_OWNER), work_rev: this.deps.state.workState.rev(repo.fullName) };
  }

  /**
   * 並びに入れる・対応中にする番号を確かめ、種類を返す。issue なら「イシュー」の issue でなければ投げる（`requireNow`）。
   * PR なら（issue を立てずに PR だけで作るとき。#723）、人格のリポジトリの open な PR でなければ投げる（閉じた・マージした PR は `conflict`）。
   * den を動かしているアカウントが分かっていて、PR を立てたのが信頼するアカウントでなければ `conflict`（`untrusted`。「外から」の issue と同じ扱い）。PR は持っている結果で open なら引き直さず、ほかは GitHub で 1 件引く。
   */
  private async requireItem(repo: Repo, number: number, catchUp: PersonaRecord | "all" | null = null): Promise<QueueKind> {
    if (isSupport(repo)) throw new DenError("invalid", SUPPORT_NO_ISSUES);
    const held = this.deps.state.workState.get(repo.fullName);
    if (held?.issues.some((issue) => issue.number === number)) {
      await this.requireNow(repo, number, catchUp);
      return "issue";
    }
    // 持っている結果で閉じている PR は、開き直したかもしれないので引き直す（引けなければ持っている結果で決める）
    const heldPull = held?.pulls.find((row) => row.number === number);
    let pull: { state: WorkPull["state"]; author?: string } | undefined = heldPull?.state === "open" ? heldPull : undefined;
    if (!pull) {
      const found = await this.deps.state.workState.issueState(repo.fullName, number);
      if (found === null && !heldPull) throw new DenError("github_failed", `#${number} を GitHub から取得できませんでした`);
      if (found && found.state !== "gone") {
        await this.requireNow(repo, number, catchUp, found);
        return "issue";
      }
      pull = found?.pull ?? heldPull;
      if (!pull) throw new DenError("invalid", `#${number} は issue でも PR でもありません（ない番号です）`);
    }
    if (pull.state !== "open") throw new DenError("conflict", `PR #${number} は${pull.state === "merged" ? "マージ済み" : "閉じています"}`);
    if (this.untrusted(repo, pull)) {
      throw new DenError("conflict", `PR #${number} は信頼するアカウントが作成した PR ではないので、キューに入れられません`);
    }
    return "pull";
  }

  /** PR を立てたのが、信頼するアカウントでないと分かっているか。den を動かしているアカウントが分からない間は、そのアカウントの PR と見分けられないので false。 */
  private untrusted(repo: Repo, pull: Pick<WorkPull, "author">): boolean {
    return this.deps.state.workState.viewer() !== null && !this.deps.github.statusContext(repo.fullName).trusted?.(pull.author ?? null);
  }

  /**
   * 「イシュー」（open で、「外から」でも「要検討」でもない issue）でなければ投げる（`requireIssue` のほか、「外から」と「要検討」は `conflict`）。
   * `catchUp` は `requireIssue` と同じ。
   */
  async requireNow(repo: Repo, number: number, catchUp: PersonaRecord | "all" | null = null, looked?: IssueLookup): Promise<{ issue: StatusIssue & LinkIssue; status: IssueStatus }> {
    const found = await this.requireIssue(repo, number, false, catchUp, looked);
    if (found.status.external) throw new DenError("conflict", externalMessage(number));
    if (found.status.later) throw new DenError("conflict", `#${number} は「要検討」の issue です。利用者と決めて Ready になってからにしてください`);
    return found;
  }

  /** issue を扱うツール（`set_active`・`queue_issue`・`unqueue_issue`・`advance_issue`）の人格。サポートは issue を持たないので `invalid`。 */
  private async resolveIssueHolder(id: string): Promise<[PersonaRecord, Repo]> {
    const found = await this.deps.state.core.resolve(id, true);
    if (isSupport(found[1])) throw new DenError("invalid", SUPPORT_NO_ISSUES);
    return found;
  }

  /**
   * 人格が issue を対応中にする・対応中を外す（`set_active`）。`id` は人格の id か `owner/repo`（そのメイン）。issue は人格のリポジトリのもの。
   * 対応中にできるのは受け持ちの人格だけ。受け持ちのない issue を対応中にしたら、その人格の並びの先頭に入れて受け持ちにする。ほかの人格の受け持ちなら `conflict`。
   * 変わったら、`list_work` のリビジョンを上げ、人格の記録に「#n を対応中にした」「#n の対応中を解除した」を残す。対応中を外しても、受け持ちと並びはそのまま。
   * 対応中にするのは「イシュー」の issue と、人格のリポジトリの open な PR（issue を立てずに PR だけで作るとき。#723）だけ（`requireItem`）。外すのは、どの番号でも受け付ける。
   * PR の記録は「PR #n を対応中にした」「PR #n の対応中を解除した」。緊急停止中のリポジトリでは、対応中にするのを `conflict` で断る（外すのは受け付ける）。
   */
  async setActive(id: string, issue: unknown, active: unknown): Promise<WorkingResult> {
    const number = issueArg(issue);
    if (typeof active !== "boolean") throw new DenError("invalid", "active は true か false です");
    const [record, repo] = await this.resolveIssueHolder(id);
    if (!active) {
      return this.deps.state.core.locked(async () => {
        const owner = this.deps.state.ownership.liveOwner(repo, number);
        if (owner?.persona === record.id && this.deps.state.working.setWorking(repo.fullName, number, null)) {
          this.deps.state.workState.touch(repo.fullName);
          this.deps.state.core.addEvent(record, "den", `${itemLabel(number, owner.kind)} の対応中を解除した`, ["den"], this.now(), itemUrl(repo, number, owner.kind));
        }
        return this.ownerResult(repo, number);
      }, false);
    }
    this.deps.state.stops.requireRunning(repo, "対応中にできません");
    await this.deps.github.refreshStale(repo);
    // 立てたばかりの issue は、先に呼んだ人格を読み、ほかの人格が立てたものかもしれないので、それで決まらなければオンラインの人格すべてを読む
    const kind = await this.requireItem(repo, number, record);
    return this.deps.state.core.locked(async () => {
      this.deps.state.stops.requireRunning(repo, "対応中にできません"); // GitHub を引いている間に緊急停止した
      // GitHub を引いている間においとました人格には、受け持ちを足さない
      if (!this.store.get(record.id)) throw new DenError("not_found", `人格が見つかりません: ${id}`);
      const owner = this.deps.state.ownership.liveOwner(repo, number);
      if (owner && owner.persona !== record.id) throw new DenError("conflict", `${itemLabel(number, kind)} のオーナーは ${this.deps.state.ownership.nameOf(owner.persona, repo)}。移してもらってから`);
      const entered = !owner && this.deps.state.working.place(repo.fullName, number, record.id, 1, kind).changed;
      if (this.deps.state.working.setWorking(repo.fullName, number, this.now()) || entered) {
        this.deps.state.workState.touch(repo.fullName);
        this.deps.state.core.addEvent(record, "den", `${itemLabel(number, kind)} を対応中にした`, ["den"], this.now(), itemUrl(repo, number, kind));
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
      if (this.deps.state.greens.remove(repo.fullName, number)) {
        this.deps.state.workState.touch(repo.fullName);
        this.deps.state.core.addEvent(record, "den", `PR #${number} のオールグリーンを取り下げた`, ["den"], this.now(), url);
      }
      return { repo: repo.name, repo_full: repo.fullName, pr: number, all_green: false, head: null, work_rev: this.deps.state.workState.rev(repo.fullName) };
    }
    const pull = await this.deps.state.workState.view(repo.fullName, number);
    if (!pull) throw new DenError("github_failed", `PR #${number} を GitHub から取得できませんでした（PR でない番号かもしれません）`);
    if (pull.state !== "open") throw new DenError("conflict", `PR #${number} はもう${pull.state === "merged" ? "マージされています" : "閉じています"}`);
    // set_active と同じく、fork から出た PR と、信頼するアカウントが作成していない PR は断る
    if (pull.cross_repository) throw new DenError("conflict", `PR #${number} は fork から出た PR なので、オールグリーンにできません`);
    if (this.untrusted(repo, pull)) {
      throw new DenError("conflict", `PR #${number} は信頼するアカウントが作成した PR ではないので、オールグリーンにできません`);
    }
    if (!pull.head) throw new DenError("github_failed", `PR #${number} の head を取得できませんでした`);
    const before = this.deps.state.ownership.greenMarks(repo.fullName).get(number);
    this.deps.state.greens.set(repo.fullName, number, pull.head, this.now());
    if (before?.head !== pull.head) {
      this.deps.state.workState.touch(repo.fullName);
      this.deps.state.core.addEvent(record, "den", `PR #${number} をオールグリーンにした`, ["den"], this.now(), url);
    }
    return { repo: repo.name, repo_full: repo.fullName, pr: number, all_green: true, head: pull.head, work_rev: this.deps.state.workState.rev(repo.fullName) };
  }

  /**
   * 人格が issue なしで出した PR（人格のリポジトリの、作成の記録のあったもの）を、その人格のキューの先頭に入れて対応中にする（#786）。見回りから、ロックの外で呼ぶ。
   * `set_active` の呼び忘れの備え。作った直後に本文へ `Closes #n` を足すことがあるので、作成の記録から `PULL_DECIDE_MS` 置き、持っている結果は使わず、PR を必ず 1 件引き直して決める。
   * 決めるまでの PR は den.db に持つので、待つ間に den が止まっても、起動した後の見回りで決める。
   * 引けた PR は、入れるかを決めたときに作った人格の表に書き、二度と決めない。引けなければ次の見回りで試し直し、`PULL_GIVE_UP_MS` を過ぎたらあきらめる。
   * 入れないもの: 受け持ちのある PR（キューにある、ほかの人格の受け持ち）、閉じた・マージした PR、信頼するアカウントが立てていない PR、
   * 閉じる issue のどれかがいずれかの人格のキューにある PR（issue の側で扱う）。入れたら `list_work` のリビジョンを上げ、「PR #n を対応中にした」を残す。
   */
  async claimCreatedPulls(): Promise<void> {
    const due = this.deps.state.pullCreators.due(this.now());
    if (due.length === 0) return;
    const repos = await this.deps.state.core.repos();
    // リポジトリの分からない閉じる issue は、マージの判定と同じく、どのリポジトリの issue ともみなさない
    const queued = (issue: { repo: string; number: number }) => {
      if (issue.repo === "") return false;
      const owner = this.deps.state.working.owner(issue.repo, issue.number);
      return owner !== null && Boolean(this.store.get(owner.persona));
    };
    for (const created of due) {
      const { number, at } = created;
      const record = this.store.get(created.persona);
      const repo = repos.find((row) => row.fullName.toLowerCase() === created.repo);
      const pull = record && repo ? await this.deps.state.workState.view(repo.fullName, number) : null;
      if (!record || !repo || !pull) {
        if (this.now() - at >= PULL_GIVE_UP_MS) this.deps.state.pullCreators.drop(created);
        continue;
      }
      await this.deps.state.core.locked(async () => {
        const first = this.deps.state.pullCreators.add(record.id, created, at);
        this.deps.state.pullCreators.drop(created);
        if (!first) return;
        if (pull.state !== "open" || this.untrusted(repo, pull)) return;
        // 引いている間に、おいとました・受け持ちが決まった・閉じる issue がキューに入ったものは入れない
        if (!this.store.get(record.id) || this.deps.state.ownership.liveOwner(repo, number) || pull.closes.some(queued)) return;
        this.deps.state.working.place(repo.fullName, number, record.id, 1, "pull");
        // 緊急停止中は、キューに入れるだけで対応中にしない
        const stopped = this.deps.state.stops.has(repo.fullName);
        if (!stopped) this.deps.state.working.setWorking(repo.fullName, number, this.now());
        this.deps.state.workState.touch(repo.fullName);
        this.deps.state.core.addEvent(record, "den", `${itemLabel(number, "pull")} を${stopped ? "キューに入れた" : "対応中にした"}`, ["den"], this.now(), itemUrl(repo, number, "pull"));
      }, false);
    }
  }

  /**
   * issue を人格の並びに入れる・並べ替える・渡す（`queue_issue`）。`id` は人格の id か `owner/repo`（そのメイン）。issue は人格のリポジトリのもの。
   * `position` は 1 始まりで、省けば末尾。ほかの人格の受け持ちなら、その人格から外して移し（渡す）、issue 単位のマージ権も移す（`merges.move`）。
   * 対象は「イシュー」の issue と、人格のリポジトリの open な PR（#723）だけ（`requireItem`）。変わったら `list_work` のリビジョンを上げ、入れたら「#n を <名前> のキューに入れた」、移したら「#n を <前> から <後> に移した」を、
   * 関わった人格の記録に残す（PR は「PR #n を …」）。
   */
  async queueIssue(id: string, issue: unknown, position: unknown): Promise<WorkingResult> {
    const number = issueArg(issue);
    if (position !== undefined && position !== null && (!Number.isSafeInteger(position) || (position as number) < 1)) throw new DenError("invalid", "position は 1 以上の整数です");
    const [record, repo] = await this.resolveIssueHolder(id);
    await this.deps.github.refreshStale(repo);
    // 立てたばかりの issue は、先に渡す相手を読み、ほかの人格が立てたものかもしれないので、それで決まらなければオンラインの人格すべてを読む
    const kind = await this.requireItem(repo, number, record);
    return this.deps.state.core.locked(async () => {
      if (!this.store.get(record.id)) throw new DenError("not_found", `人格が見つかりません: ${id}`);
      this.deps.state.ownership.enqueue(record, repo, number, (position as number | undefined) ?? null, kind);
      return this.ownerResult(repo, number, kind);
    }, false);
  }

  /**
   * issue を人格の並びから外す（`unqueue_issue`）。受け持ちと対応中も外れ、その人格の issue 単位のマージ権からも外す。
   * 受け持っていなければ何もしない。ほかの人格の受け持ちなら `conflict`。外したら `list_work` のリビジョンを上げ、「#n を <名前> のキューから削除した」を残す。
   */
  async unqueueIssue(id: string, issue: unknown): Promise<WorkingResult> {
    const number = issueArg(issue);
    const [record, repo] = await this.resolveIssueHolder(id);
    return this.deps.state.core.locked(async () => {
      const owner = this.deps.state.ownership.liveOwner(repo, number);
      if (owner && owner.persona !== record.id) throw new DenError("conflict", `${itemLabel(number, owner.kind)} のオーナーは ${this.deps.state.ownership.nameOf(owner.persona, repo)} です`);
      if (owner && this.deps.state.ownership.takeOff(repo, number)) {
        this.deps.state.workState.touch(repo.fullName);
        this.deps.state.core.addEvent(record, "den", `${itemLabel(number, owner.kind)} を ${this.deps.state.ownership.nameOf(record.id, repo)} のキューから削除した`, ["den"], this.now(), itemUrl(repo, number, owner.kind));
        if (this.deps.state.mergeRights.drop(record, [number], "受け持ちをやめた")) this.deps.state.core.bumpPersonas();
      }
      return this.ownerResult(repo, number, owner?.kind);
    }, false);
  }

  /**
   * コンソールの「進める」（`advance_issue`）。「イシュー」の issue か、信頼するアカウントが作成した open な PR を `personaId` の人格の並びの末尾に入れ、連絡係で知らせる。オフラインならオンにする（オンにできなければ何も変えない）。
   * 受け持ちのあるものは `conflict`。ほかの失敗は `requireItem` と同じ。人格がリポジトリの人格でなければ `invalid`。連絡係を持たない den では `unavailable`。
   */
  async advanceIssue(repoName: string, issue: unknown, personaId: string): Promise<AdvanceResult> {
    const number = issueArg(issue);
    const repo = await this.deps.state.core.repoNamed(repoName);
    if (!this.deps.liaison) throw new DenError("unavailable", "連絡係を起動しない設定（DEN_LIAISON=false）なので、作業を頼めません");
    const [target, home] = await this.resolveIssueHolder(personaId);
    if (home.name !== repo.name) throw new DenError("invalid", `${personaId} は ${repo.name} の人格ではありません`);
    await this.deps.github.refreshStale(repo);
    const kind = await this.requireItem(repo, number);
    const owner = this.deps.state.ownership.liveOwner(repo, number);
    if (owner) throw new DenError("conflict", `${itemLabel(number, kind)} はもう ${this.deps.state.ownership.nameOf(owner.persona, repo)} のキューにあります`);
    // オフラインならオンにする（オンライン・接続中・エラーなら何もしない。実行中のプロセスは止めない）。オンにできなければ、並びもお知らせも変えない
    await this.deps.power.switchOn(target.id);
    const position = await this.deps.state.core.locked(async () => {
      if (!this.store.get(target.id)) throw new DenError("not_found", `人格が見つかりません: ${personaId}`);
      const now = this.deps.state.ownership.liveOwner(repo, number);
      if (now) throw new DenError("conflict", `${itemLabel(number, kind)} はもう ${this.deps.state.ownership.nameOf(now.persona, repo)} のキューにあります`);
      return this.deps.state.ownership.enqueue(target, repo, number, null, kind);
    }, false);
    const url = itemUrl(repo, number, kind);
    this.deps.state.noticeQueue.notifyQueue("advance", target.id, url, advanceText(number, url, kind));
    return { repo: repo.name, repo_full: repo.fullName, issue: number, persona: { id: target.id, name: plainName(home, target.role) }, position, work_rev: this.deps.state.workState.rev(repo.fullName) };
  }

  /**
   * コンソールの「停止」（`stop_issue`）。受け持ちのある issue か PR を並びから外して（対応中も外れる。issue は Ready に戻り、PR は開いたまま）、その番号のマージ権も外し、受け持っていた人格に連絡係で手を止めるように知らせる。
   * 人格の状態は変えない。オフライン・接続中なら、オンラインになってから届く。リポジトリの記録に「#n を停止した」（PR は「PR #n を停止した」）を残し、`list_work` のリビジョンを上げる。
   * 持っている受け持ちだけで決め、GitHub には問い合わせない（引けなくても止められるように）。
   * 受け持ちのないものは `conflict`。連絡係を持たない den では、手を止めさせられないので `unavailable`。
   */
  async stopIssue(repoName: string, issue: unknown): Promise<StopResult> {
    const number = issueArg(issue);
    const repo = await this.deps.state.core.repoNamed(repoName);
    if (isSupport(repo)) throw new DenError("invalid", SUPPORT_NO_ISSUES);
    if (!this.deps.liaison) throw new DenError("unavailable", "連絡係を起動しない設定（DEN_LIAISON=false）なので、停止を知らせられません");
    return this.deps.state.core.locked(async () => {
      const owner = this.deps.state.ownership.liveOwner(repo, number);
      if (!owner) throw new DenError("conflict", `#${number} はどのキューにもありません`);
      const url = itemUrl(repo, number, owner.kind);
      const persona = { id: owner.persona, name: this.deps.state.ownership.nameOf(owner.persona, repo) };
      this.deps.state.ownership.takeOff(repo, number);
      this.deps.state.workState.touch(repo.fullName);
      this.deps.state.core.addRepoEvent(repo, `${itemLabel(number, owner.kind)} を停止した`, ["den"], url);
      if (this.deps.state.mergeRights.dropRepo(repo, [number], "停止した")) this.deps.state.core.bumpPersonas();
      this.deps.state.noticeQueue.notifyQueue("stop", persona.id, url, stopText(number, url, owner.kind));
      return { repo: repo.name, repo_full: repo.fullName, issue: number, persona, work_rev: this.deps.state.workState.rev(repo.fullName) };
    }, false);
  }
}

/** 「外から」の issue に手を出そうとしたときの `conflict` の文。 */
export function externalMessage(number: number): string {
  return `#${number} は「外から」の issue です。コンソールで受け入れると Ready になります`;
}

/** 作業の依頼（`advance_issue`）の、人格に送るお知らせの文。タイトルは入れない（外から書き換えられることがある）。 */
export function advanceText(number: number, url: string, kind: QueueKind = "issue"): string {
  return `den から、作業の依頼です。\n${itemLabel(number, kind)}（${url}）をあなたのキューに入れました。受け持ちと順番は、ほかの人格と相談して queue_issue で直してください。`;
}

/** 停止（`stop_issue`）の、受け持っていた人格に送るお知らせの文。PR なら、クローズするかを利用者に聞かせる（den はクローズしない）。タイトルは入れない（外から書き換えられることがある）。 */
export function stopText(number: number, url: string, kind: QueueKind = "issue"): string {
  if (kind === "pull") {
    return [
      "den から、停止のお知らせです。",
      `利用者がコンソールで PR #${number}（${url}）を停止し、den があなたのキューから削除しました。`,
      "この PR の手を止め、バックグラウンドのコマンドと、ほかのエージェントに任せた作業も止めてください。止めたら、どこまで進んだかをチャットに書き、この PR をクローズするかを利用者に聞いてください。クローズは、利用者がそう答えてから、あなたがしてください。",
      "利用者がコンソールの「キュー」で戻すか、続けるよう頼むまで、この PR を進めず、キューにも入れないでください。",
      "ほかの作業は、そのまま続けてください。",
    ].join("\n");
  }
  return [
    "den から、停止のお知らせです。",
    `利用者がコンソールで #${number}（${url}）を停止し、den があなたのキューから削除しました。`,
    "この issue の手を止め、バックグラウンドのコマンドと、ほかのエージェントに任せた作業も止めてください。途中のブランチと PR は残し、どこまで進んだかをチャットに書いて待ってください。利用者に頼まれるまで、キューに入れないでください。",
    "ほかの issue の作業は、そのまま続けてください。",
  ].join("\n");
}
