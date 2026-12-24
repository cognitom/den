// マージ権の記録。人格ごとのマージ権を持ち、読む・付ける・外す・移す・戻す・保存するだけを受け持つ。`Core`、den.db の表、GitHub の結果（`Work`）、お知らせの送信待ち（`NoticeQueue`）だけを使い、ほかの `*-desk.ts` の処理は呼ばない（型も import しない）。
// 利用者と人格からの付け外しの条件と、`gh pr merge` を通すかの判定は `MergeDesk` が、この記録を使って行う。

import { type Core, IMPORTANT } from "./core.ts";
import { DenError } from "./errors.ts";
import { hasIssueRight, type MergeRight, type MergeSetting, sameMerge } from "./merge.ts";
import type { MergeGrants } from "./merge-grants.ts";
import type { NoticeQueue } from "./notice-queue.ts";
import type { Repo } from "../config/repos.ts";
import type { PersonaRecord, Store } from "./store.ts";
import type { Work } from "./work.ts";

/** 連絡係で知らせないマージ権の記録のタグ。issue が閉じて外れた分に付ける（たいてい人格が自分で PR をマージした結果で、人格の作業を変えない）。コンソールには出ない。 */
export const QUIET = "quiet";

export type MergeRightsDeps = {
  core: Core;
  work: Work;
  /** 「イシュー」のマージ権の控え（`den.db`）。起動し直したら `MergeDesk.restoreMerges` で戻す。 */
  grants: MergeGrants;
  /** den を起動した時刻。 */
  startedAt: number;
  noticeQueue: NoticeQueue;
};

export class MergeRights {
  private readonly core: Core;
  private readonly store: Store;
  private readonly now: () => number;
  private readonly workState: Work;
  private readonly grants: MergeGrants;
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
  /** 変えていない人格のマージ権のリビジョン（den を起動した時刻）と、最後に振ったリビジョン。 */
  private readonly mergeBase: number;
  private mergeRev: number;

  constructor(private readonly deps: MergeRightsDeps) {
    this.core = deps.core;
    this.store = deps.core.store;
    this.now = deps.core.now;
    this.workState = deps.work;
    this.grants = deps.grants;
    this.mergeBase = this.mergeRev = deps.startedAt;
  }

  /** 「イシュー」のマージ権を持つ人格がいるか。 */
  hasIssues(): boolean {
    return [...this.merges.values()].some(hasIssueRight);
  }

  /**
   * `issues` のマージ権から、閉じた issue と、マージされたか閉じた PR（指定に入れた PR の番号）を 1 つずつ外し、外した番号ごとに記録に残す。指定がすべて外れたら `none` に戻す。
   * issue と PR の状態は持っている結果で見る。持っている結果にない番号は、閉じたか分からないので外さない。外したら true。
   */
  resetClosed(repos: Repo[]): boolean {
    let reset = false;
    for (const [id, right] of this.merges) {
      if (!hasIssueRight(right)) continue;
      const record = this.store.get(id);
      const repo = record && repos.find((row) => row.name === record.repo);
      if (!record || !repo) continue;
      const held = this.workState.get(repo.fullName);
      const issues = held?.issues ?? [];
      const closed = right.issues.filter((number) => issues.some((issue) => issue.number === number && issue.state === "closed"));
      if (closed.length > 0 && this.drop(record, closed, "issue が閉じた", [...IMPORTANT, QUIET])) reset = true;
      // 指定に入れた PR の番号は、その PR がマージされたか閉じたら外す（#720）
      const pulls = held?.pulls ?? [];
      const ended = right.issues.filter((number) => pulls.some((pull) => pull.number === number && pull.state !== "open"));
      if (ended.length > 0 && this.drop(record, ended, "PR が閉じた", [...IMPORTANT, QUIET])) reset = true;
    }
    return reset;
  }

  /**
   * 人格の `issues` のマージ権から `numbers` の issue を外し、外した issue ごとに記録に「マージ権を OFF #n（理由）」を残す。指定がすべて外れたら `none` に戻す。
   * 指定にない issue は飛ばす。記録のタグは `tags`。ロックの中で呼ぶ。外したら true。
   */
  drop(record: PersonaRecord, numbers: number[], why: string, tags: readonly string[] = IMPORTANT): boolean {
    const right = this.merges.get(record.id);
    if (!right || !hasIssueRight(right)) return false;
    const dropped = right.issues.filter((number) => numbers.includes(number));
    if (dropped.length === 0) return false;
    const rest = right.issues.filter((number) => !dropped.includes(number));
    this.put(record.id, rest.length === 0 ? { mode: "none", issues: [] } : { mode: "issues", issues: rest });
    for (const number of dropped) this.core.addEvent(record, "merge", `マージ権を OFF #${number}（${why}）`, tags);
    return true;
  }

  /** リポジトリの人格すべての `issues` のマージ権から `numbers` の issue を外す（`drop`）。ロックの中で呼ぶ。外したら true。 */
  dropRepo(repo: Repo, numbers: number[], why: string): boolean {
    let dropped = false;
    for (const record of this.store.all()) {
      if (record.repo === repo.name && this.drop(record, numbers, why)) dropped = true;
    }
    return dropped;
  }

  /**
   * issue 単位のマージ権を `from` から `to` へ移す。`from` の「イシュー」の指定に `number` があるときだけ。外した側に「マージ権を OFF #n（理由）」、足した側に「マージ権を ON #n」を残す。
   * ロックの中で呼ぶ。移したら true。
   */
  move(from: PersonaRecord, to: PersonaRecord, number: number, why: string): boolean {
    // 付けた時刻は移しても変えない（移して、PR が作成された後に付けたマージ権にしない）
    const at = this.granted.get(from.id)?.issues.get(number);
    if (!this.drop(from, [number], why)) return false;
    this.set(to, mergeStep(this.of(to.id), undefined, undefined, { add: number }), at === undefined ? undefined : new Map([[number, at]]));
    return true;
  }

  /**
   * マージ権を `next` に変え、記録に残す。今と同じなら何もしない。記録は、マージできる範囲が変わったときだけ残す。付けてよいかは確かめない（`MergeDesk.setMerge` が確かめる）。
   * `moved` は、ほかの人格から移した番号の、前の人格に付けた時刻。ロックの中で呼ぶ。
   */
  set(record: PersonaRecord, next: MergeSetting, moved?: ReadonlyMap<number, number>): void {
    const before = this.of(record.id);
    if (sameMerge(before, next)) return;
    // マージ権（「イシュー」）と記録は、変えたときに den.db に書く。personas.json は書かない
    this.put(record.id, next, moved);
    for (const text of mergeChanges(before, next)) this.core.addEvent(record, "merge", text, IMPORTANT);
  }

  /** `all` のマージ権を `none` に戻して記録に残す。`all` でなければ何もしない。戻したら true。 */
  private dropAll(record: PersonaRecord, why: string, tags: readonly string[] = IMPORTANT): boolean {
    if (this.of(record.id).mode !== "all") return false;
    this.put(record.id, { mode: "none", issues: [] });
    this.core.addEvent(record, "merge", `マージ権を OFF（${why}）`, tags);
    return true;
  }

  /** `dropAll` と同じで、連絡係では知らせない（オフラインになったりひと眠りしたりして外れた分は、次にオンラインになった（新しい）セッションには関わらない）。 */
  resetAll(record: PersonaRecord, why: string): boolean {
    const dropped = this.dropAll(record, why);
    if (dropped) this.deps.noticeQueue.skipMergeNotice(record);
    return dropped;
  }

  /** `all` も `issues` もまとめて `none` に戻して記録に残す（緊急停止）。お知らせで人格を動かさないよう、連絡係では知らせない。 */
  reset(record: PersonaRecord, why: string): void {
    if (this.dropAll(record, why) || this.drop(record, this.of(record.id).issues, why)) this.deps.noticeQueue.skipMergeNotice(record);
  }

  /** PR を通すマージ権を外し、記録に残す。「すべて」は `none` に戻し、「イシュー」は許可リストから `passing`（その PR を通す番号）を外す。止めた理由はフックが人格に返すので、連絡係では知らせない。 */
  dropPassing(record: PersonaRecord, passing: number[], why: string): void {
    const tags = [...IMPORTANT, QUIET];
    if (this.dropAll(record, why, tags) || this.drop(record, passing, why, tags)) this.core.bumpPersonas();
  }

  /** おいとました担当のマージ権を、記録を残さずに `none` にしてリビジョンを進める。一度も変えていない人格には何もしない。 */
  retire(id: string): void {
    if (this.merges.has(id)) this.put(id, { mode: "none", issues: [] });
  }

  /** 人格の今のマージ権（写し）。 */
  of(id: string): MergeRight {
    const right = this.merges.get(id);
    return right ? { ...right, issues: [...right.issues] } : { mode: "none", issues: [], rev: this.mergeBase };
  }

  /** 人格の今のマージ権を付けた時刻。`all` は「すべて」（「すべて」でなければ null）、`issues` は番号ごと。一度も変えていない人格は undefined。 */
  grantedAt(id: string): { readonly all: number | null; readonly issues: ReadonlyMap<number, number> } | undefined {
    return this.granted.get(id);
  }

  /** マージ権を変え、新しいリビジョンを付ける。リビジョンは前のリビジョンより大きく、変えた時刻（ミリ秒）より小さくしない。 */
  private put(id: string, setting: MergeSetting, moved: ReadonlyMap<number, number> = new Map()): void {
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

  /** `den.db` に控えた「イシュー」のマージ権（人格の id ごとの、issue の番号と付けた時刻）。 */
  saved(): Map<string, Map<number, number>> {
    return this.grants.load();
  }

  /** `saved` のうち `ids` の人格の分を戻し、ほかの行は `den.db` から消す。リビジョンは起動の時刻のまま。記録は残さない。 */
  restore(saved: ReadonlyMap<string, ReadonlyMap<number, number>>, ids: ReadonlySet<string>): void {
    for (const [id, issues] of saved) {
      if (!ids.has(id)) continue;
      this.merges.set(id, { mode: "issues", issues: [...issues.keys()], rev: this.mergeBase });
      this.granted.set(id, { all: null, issues: new Map(issues) });
    }
    this.saveGrants();
  }

  /** 全部 `none` にする（戻すのに失敗したとき）。`den.db` の表には触らない。 */
  clear(): void {
    this.merges.clear();
    this.granted.clear();
  }
}

/**
 * `set_merge` の `add_issue`・`remove_issue`。今の値に対して issue を 1 件足すか外した値を返す。`mode`・`issues` と一緒には使えない。
 * 足すとき: 「イシュー」ならその指定に足し、「なし」「すべて」ならその issue だけの「イシュー」にする。
 * 外すとき: 「イシュー」の指定から外し、外して 0 件になったら「なし」にする。指定にない issue と、「なし」「すべて」は今のまま。
 */
export function mergeStep(now: MergeSetting, mode: unknown, issues: unknown, change: { add?: unknown; remove?: unknown }): MergeSetting {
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
