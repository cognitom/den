// 受け持ちの記録。どの issue と PR を誰が受け持つかと、オールグリーンを、読む・結び付ける・入れる・外すだけを受け持つ。`Core`、den.db の表、GitHub の結果（`Work`）、マージ権の記録（`MergeRights`）だけを使い、`*-desk.ts` の処理は呼ばない（型も import しない）。
// 人格と利用者からの操作と、その前の確かめは `QueueDesk` が、この記録を使って行う。den.db の並びの表そのものは `Queues`。

import type { AllGreenMark, AllGreens } from "./all-green.ts";
import type { Core } from "./core.ts";
import type { IssueCreators, LinkIssue, PullCreators } from "./creators.ts";
import { DenError } from "./errors.ts";
import type { MergeRights } from "./merge-rights.ts";
import type { QueueKind, QueueRow, Queues } from "./queues.ts";
import type { Repo } from "../config/repos.ts";
import type { PersonaRecord, Store } from "./store.ts";
import type { Work, WorkPull } from "./work.ts";

/** issue を対応中にした人格。`name` は絵文字のない名前（`<表示名>/<担当名>`、メインは `<表示名>`）、`at` は対応中にした時刻。 */
export type WorkingPersona = { id: string; name: string; at: number };

/** 人格の id と絵文字のない名前（`WorkingPersona` と同じ）。 */
export type PersonaRef = { id: string; name: string };

/** issue の受け持ちのフィールド（`list_work` とツールの結果）。 */
type OwnerInfo = { owner: PersonaRef | null; position: number | null; working: WorkingPersona[] };

/** 受け持ちのない issue の、受け持ちのフィールド。 */
export const NO_OWNER: OwnerInfo = { owner: null, position: null, working: [] };

export type OwnershipDeps = {
  core: Core;
  work: Work;
  working: Queues;
  greens: AllGreens;
  creators: IssueCreators;
  pullCreators: PullCreators;
  /** マージ権の記録。 */
  merges: MergeRights;
};

export class Ownership {
  private readonly core: Core;
  private readonly store: Store;
  private readonly workState: Work;
  private readonly working: Queues;
  private readonly greens: AllGreens;
  private readonly creators: IssueCreators;
  private readonly pullCreators: PullCreators;

  constructor(private readonly deps: OwnershipDeps) {
    this.core = deps.core;
    this.store = deps.core.store;
    this.workState = deps.work;
    this.working = deps.working;
    this.greens = deps.greens;
    this.creators = deps.creators;
    this.pullCreators = deps.pullCreators;
  }

  /**
   * 番号の分からない作成を、持っている結果の issue と `extra`（GitHub で 1 件引いた issue）に結び付ける（`IssueCreators.link`）。
   * 結び付けたら true を返し、`touch` なら `list_work` のリビジョンを上げる。書けなくてもログに出すだけ。
   */
  linkCreations(repoFull: string, extra: readonly LinkIssue[] = [], touch = true): boolean {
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

  /**
   * リポジトリの issue（と PR）の番号ごとの受け持ち（人格、並びの中の位置、対応中）と、人格の id ごとの並びと、並びに入っている PR の番号（小さい順）。
   * 一覧にない人格の受け持ちは除く。
   */
  queuesOf(repo: Repo, names: Map<string, string>): { owners: Map<number, OwnerInfo>; queues: Record<string, number[]>; pulls: number[] } {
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

  /** リポジトリの立っているオールグリーン。`den.db` を読めなければ、ログに残して空にする（一覧は出す）。 */
  greenMarks(repoFull: string): Map<number, AllGreenMark> {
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
  dropStaleGreens(repo: Repo, fetched: readonly WorkPull[] | null, since: number): boolean {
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
        if (moved) this.core.addRepoEvent(repo, `PR #${number} の head が変わったので、オールグリーンを外した`, ["den"], pull.url);
      }
    } catch (error) {
      console.error(`all green: ${repo.fullName}: 外せません:`, error);
    }
    return dropped;
  }

  /** issue の受け持ち。受け持ちの人格が一覧にいなければ（おいとまで移しそこねた）、受け持ちなしとして null。 */
  liveOwner(repo: Repo, number: number): QueueRow | null {
    const owner = this.working.owner(repo.fullName, number);
    return owner && this.store.get(owner.persona) ? owner : null;
  }

  /** 人格の絵文字のない名前。一覧にいなければ id。 */
  nameOf(id: string, repo: Repo): string {
    return this.core.personaNames([repo]).get(id) ?? id;
  }

  /**
   * issue（か PR）を人格の並びの `position`（null なら末尾）に入れ、記録を残し、渡したならマージ権を移す。ロックの中で呼ぶ。入れた位置を返す。
   */
  enqueue(record: PersonaRecord, repo: Repo, number: number, position: number | null, kind: QueueKind = "issue"): number {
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
      this.core.addRepoEvent(repo, `${label} を ${name} のキューに入れた`, ["den"], url);
    } else if (previous.id !== record.id) {
      this.core.addRepoEvent(repo, `${label} を ${this.nameOf(previous.id, repo)} から ${name} に移した`, ["den"], url);
      if (this.deps.merges.move(previous, record, number, `${name} に移した`)) this.core.bumpPersonas();
    }
    return at;
  }

  /**
   * 人格か利用者が外した issue か PR を、キューから外す（`unqueue_issue`・`stop_issue`）。外したら true。
   * 作ったばかりで、キューに入れるかをまだ決めていない PR なら、決め終えたものにする（後の見回りで `claimCreatedPulls` が入れ直さない）。
   */
  takeOff(repo: Repo, number: number): boolean {
    return this.core.events.database.transaction(() => {
      this.pullCreators.settle({ repo: repo.fullName.toLowerCase(), number });
      return this.working.remove(repo.fullName, number) !== null;
    })();
  }
}

/** issue の番号の引数。1 以上の整数でなければ `invalid`。 */
export function issueArg(issue: unknown): number {
  if (!Number.isSafeInteger(issue) || (issue as number) < 1) throw new DenError("invalid", "issue は 1 以上の整数です");
  return issue as number;
}

/** issue の URL。 */
export function issueUrl(repo: Repo, number: number): string {
  return `https://github.com/${repo.fullName}/issues/${number}`;
}

/** 並びの項目の URL。PR なら PR の URL。 */
export function itemUrl(repo: Repo, number: number, kind: QueueKind): string {
  return kind === "pull" ? `https://github.com/${repo.fullName}/pull/${number}` : issueUrl(repo, number);
}

/** 並びの項目を記録の文で呼ぶ名前。issue は `#n`、PR は `PR #n`。 */
export function itemLabel(number: number, kind: QueueKind): string {
  return kind === "pull" ? `PR #${number}` : `#${number}`;
}
