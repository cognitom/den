// マージ権の付け外しとマージの判定の処理。利用者と人格からの付け外し・起動のときの復元・一覧と、人格の Bash のコマンドの `gh pr merge` を通すかの判定。
// マージ権の記録は `MergeRights`、GitHub の結果の取り直しは `GithubDesk`、受け持ちは `Ownership`、キューに入れられる issue かの確かめは `QueueDesk`、人格のプロセスは `PersonaDesk`、セッションの引き継ぎとトランスクリプトは `TranscriptDesk` に任せる。
// ほかの部品を呼ぶ側なので、受け取るのは道具と API の入口と `Manager` だけにする。マージ権を読む・外すだけの部品は `MergeRights` を使う。

import { DenError } from "../state/errors.ts";
import type { Events, PersonaEvent } from "../state/events.ts";
import { type MergeCall, scanMerges, singleMerge } from "../transcript/github.ts";
import type { GithubDesk } from "./github-desk.ts";
import { bunGit, type PullHead, resolvePullHead } from "../transcript/head.ts";
import { hasIssueRight, hasMergeRight, type MergeRight, type MergeSetting } from "../state/merge.ts";
import { mergeStep } from "../state/merge-rights.ts";
import type { PersonaDesk } from "./persona-desk.ts";
import type { QueueDesk } from "./queue-desk.ts";
import { mergeBranchAllowed, type Repo, within } from "../config/repos.ts";
import type { State } from "../state/state.ts";
import type { PersonaRecord, Store } from "../state/store.ts";
import { isSupport, SUPPORT_NO_ISSUES } from "../config/support.ts";
import type { TranscriptDesk } from "./transcript-desk.ts";
import { mcpToolOf, REVIEW_SKILL, reviewArgsOf } from "../transcript/uses.ts";
import type { WorkPull } from "../state/work.ts";

/**
 * `POST /merge-check` の判定。`allow` は、コマンドが `gh pr merge` 1 つだけ（{@link singleMerge}）で、マージ権で通すもの。フックが allow を返す。
 * `none` はフックが何もしない（den の人格でない、`gh pr merge` がない、ほかの操作とつないだコマンドをマージ権で通す）。
 */
export type MergeDecision = { decision: "none" } | { decision: "allow" } | { decision: "deny"; reason: string };

/**
 * `list_merge_rights` の 1 件。`number` は許可リストの番号、`pr` はその番号が PR そのものか（PR をまだ問い合わせていなければ null）、
 * `pulls` はそれを閉じる（PR なら自身の）open な PR の番号。
 */
export type MergeRightItem = { number: number; pr: boolean | null; pulls: number[]; text: string };

/** `list_merge_rights` が問い合わせ直しを待つ長さ。過ぎたら問い合わせは走らせたまま、持っている結果で返す。 */
const MERGE_RIGHTS_TIMEOUT = 3_000;
const NO_MERGE_RIGHT = "マージ権がありません。コンソールの持ち主にコンソールでマージ権を付けてもらってください";
const UNCLEAR_MERGE = "マージする PR を確かに読み取れないのでブロックしました。ラッパーやシェルを通さず、gh pr merge <番号> -R <owner/repo> の形で実行してください";
const VARIABLE_MERGE = "コマンドを読み切れないためブロックしました。-R と PR の番号を、変数を使わずに書いてください";
const MOVED_MERGE = "リポジトリかブランチが作業ディレクトリと変わりうるのでブロックしました。gh pr merge <番号> -R <owner/repo> の形で実行してください";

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

export type MergeDeskDeps = {
  state: State;
  github: GithubDesk;
  queue: QueueDesk;
  /** 番号もブランチもない `gh pr merge` が作業ディレクトリでマージする PR の引き先（`ManagerOptions.pullHead`）。なければ git を呼ぶ。 */
  pullHead?: (cwd: string, until: number) => Promise<PullHead | null>;
  personas: PersonaDesk;
  transcripts: TranscriptDesk;
};

export class MergeDesk {
  private readonly store: Store;
  private readonly events: Events;
  private readonly now: () => number;
  private readonly github: GithubDesk;
  private readonly desk: QueueDesk;
  private readonly pullHead: (cwd: string, until: number) => Promise<PullHead | null>;

  constructor(private readonly deps: MergeDeskDeps) {
    this.store = deps.state.core.store;
    this.events = deps.state.core.events;
    this.now = deps.state.core.now;
    this.github = deps.github;
    this.desk = deps.queue;
    this.pullHead = deps.pullHead ?? ((cwd, until) => resolvePullHead(bunGit(cwd), until));
  }

  /**
   * den の起動時に一度だけ呼ぶ。`den.db` に控えた「イシュー」のマージ権を戻す。
   * 人格がいて、そのリポジトリに展開先があるときだけ戻し、ほかの行は消す。リビジョンは起動の時刻のまま。記録は残さない。
   * 失敗したらログに残し、全部 `none` のまま続ける。
   */
  async restoreMerges(): Promise<void> {
    try {
      const saved = this.deps.state.mergeRights.saved();
      if (saved.size === 0) return;
      const ids = new Set(this.deps.state.core.records(await this.deps.state.core.availableRepos()).map(([record]) => record.id));
      this.deps.state.mergeRights.restore(saved, ids);
    } catch (error) {
      this.deps.state.mergeRights.clear();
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
    const [asked, repo] = await this.deps.state.core.resolve(id);
    // サポートは PR を持たないので、マージ権も持たない
    if (isSupport(repo)) throw new DenError("invalid", SUPPORT_NO_ISSUES);
    // 古い「閉じた」の結果が残っていると、付けたマージ権を次の問い合わせの後に外してしまう（`resetClosed`）
    if (change.add !== undefined || mode === "issues") await this.github.refreshStale(repo);
    if (adding) {
      queueable = await this.desk.requireNow(repo, change.add as number).then(
        () => true,
        () => false,
      );
    }
    return this.deps.state.core.locked(async () => {
      if (this.store.get(asked.id) !== asked) throw new DenError("not_found", `人格が見つかりません: ${id}`);
      let record = asked;
      if (adding) {
        const number = change.add as number;
        const owner = this.deps.state.ownership.liveOwner(repo, number);
        if (owner && owner.persona !== asked.id) record = this.store.get(owner.persona)!;
        else if (!owner && queueable) this.deps.state.ownership.enqueue(asked, repo, number, null);
      }
      const before = this.deps.state.mergeRights.of(record.id);
      const next = change.add !== undefined || change.remove !== undefined ? mergeStep(before, mode, issues, change) : parseMerge(mode, issues);
      // 番号で付けられる PR は、信頼するアカウントが立てたものだけ（#720）。持っている結果にない番号と、
      // den を動かしているアカウントが分からない間（そのアカウントの PR と見分けられない）は付けて、マージの判定で確かめる
      if (next.mode === "issues" && this.deps.state.workState.viewer() !== null) {
        const pulls = this.deps.state.workState.get(repo.fullName)?.pulls ?? [];
        const was = before.mode === "issues" ? before.issues : [];
        const untrusted = next.issues.filter((n) => !was.includes(n)).find((n) => pulls.some((pull) => pull.number === n && !this.github.trustedAuthor(repo.fullName, pull)));
        if (untrusted !== undefined) throw new DenError("invalid", `#${untrusted} は信頼するアカウントが作成した PR ではないので、番号でマージ権を付けられません。マージさせるなら「すべて」を付けてください`);
      }
      const { personas } = this.deps;
      if (next.mode === "all" && personas.processOf(record, await personas.agentsOf([record])) === null) {
        throw new DenError("conflict", "オフラインの人格には「すべて」を付けられません。先にオンにしてください");
      }
      this.deps.state.mergeRights.set(record, next);
      return this.deps.state.mergeRights.of(asked.id);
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
    const [record, repo] = await this.deps.state.core.resolve(id, true);
    if (hasIssueRight(this.deps.state.mergeRights.of(record.id))) {
      await this.github.pollWithin(repo, MERGE_RIGHTS_TIMEOUT);
    }
    // 問い合わせで閉じた issue を許可リストから外すことがあるので、問い合わせの後に読む
    const right = this.deps.state.mergeRights.of(record.id);
    const mode = hasMergeRight(right) ? right.mode : "none";
    const held = this.deps.state.workState.get(repo.fullName);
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
        if (!this.github.trustedAuthor(repo.fullName, self)) return { number, pr: true, pulls: [], text: `PR #${number}（信頼するアカウントの PR でない）` };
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
   * フックからの問い合わせ。Bash のコマンドの `gh pr merge` を、人格のマージ権で判定する。
   * ロックは持たない。人格の起動を待つ間も、フックの時間切れ（5 秒）より早く返すため。止めた記録はその場で den.db に書く。
   * den の知らないセッションなら、`/clear` で替わった人格のものかを確かめてから決める（`clearedOwner`）。引き継ぎはロックが要るので、終わりを待たない。
   */
  async mergeCheck(sessionId: string, command: string, cwd: string | null): Promise<MergeDecision> {
    const scan = scanMerges(command);
    if (!scan.unclear && scan.merges.length === 0) return { decision: "none" };
    let record = this.store.all().find((row) => row.sessionId !== null && row.sessionId === sessionId) ?? null;
    if (!record) {
      record = await this.deps.transcripts.clearedOwner(sessionId);
      if (!record) return { decision: "none" };
      this.deps.transcripts.adoptLater(record.id);
    }
    const repos = await this.deps.state.core.repos();
    const denied = await this.judgeMerges(record, scan, repos, cwd);
    // 単独の `gh pr merge` なら allow。ほかの操作とつないだものは、同じ行のほかの操作まで素通りさせないため、何も返さず権限の判断（分類器など）に任せる
    if (denied === null) return { decision: singleMerge(command) ? "allow" : "none" };
    this.deps.state.core.addEvent(record, "merge", denied.text, ["den", "alert"], this.now(), denied.url);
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
    const right = this.deps.state.mergeRights.of(record.id);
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
      const pullRight = (row: WorkPull) => closesRight(row) || (named(row) && this.github.trustedAuthor(full, row));
      // 持っている結果は古いことがある（本文に Closes #n を足した後、閉じた後など）。問い合わせ直して、取れなければ持っている結果で判定する
      // 「すべて」と番号で通る PR でも、閉じる issue の状態を見るので問い合わせ直す（後から本文に足した Closes の「外から」「要検討」を見落とさない）
      // マージを許すブランチがあれば、向き先が替わっていることがあるので問い合わせ直す
      const branches = repo.mergeBranches ?? [];
      const left = reviewUntil - Date.now();
      if ((right.mode === "all" || !closesRight(pull) || pull.state !== "open" || branches.length > 0) && found.held && left > 0) pull = (await this.deps.state.workState.view(full, pull.number, left)) ?? pull;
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
      const states = this.deps.state.findings.pullStates(full, pull.number);
      const undecided = states.filter((row) => row.state === "open").map((row) => row.ref);
      if (undecided.length > 0) {
        return stop(
          `PR #${pull.number} のレビューに未定の指摘（${undecided.join("、")}）が残っているのでブロックしました。set_finding で採用か見送りなどに決めてから、マージし直してください`,
          target,
          "未定の指摘が残るので停止",
        );
      }
      // PR が作成される前に付けたマージ権は、利用者が PR を見ずに付けている。レビューで何も採用していなければ止め、その PR を通すマージ権を外す
      const times = this.deps.state.mergeRights.grantedAt(record.id);
      const passing = right.mode === "issues" ? right.issues.filter((n) => (n === pull.number ? this.github.trustedAuthor(full, pull) : pull.closes.some((issue) => same(issue.repo, full) && issue.number === n))) : [];
      const grantedAt = right.mode === "all" ? [times?.all ?? 0] : passing.map((n) => times?.issues.get(n) ?? 0);
      // PR の作成時刻が読めなければ（0）、PR が作成される前に付けたマージ権として扱う
      if (!(pull.created_at > 0 && grantedAt.some((at) => at > pull.created_at))) {
        // 前からある不具合の指摘は、その PR の変更の指摘ではないので、採用（split など）にしても数えない
        const lack = states.length === 0 ? "指摘が 1 件もない" : states.some((row) => ADOPTED.has(row.state) && !row.pre_existing) ? null : "採用した指摘が 1 件もない";
        if (lack !== null) {
          const why = `PR #${pull.number} のレビューに${lack}`;
          this.deps.state.mergeRights.dropPassing(record, passing, why);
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
    const unsure = () => ({ error: this.deps.transcripts.readFailure(merger.id) });
    const rest = until - Date.now();
    if (rest <= 0) return unsure();
    // ロックを待ちすぎない。間に合わなければ読み終えるのを待たずに決める
    const read = this.deps.transcripts.catchUpTranscripts(merger).then(
      () => true,
      (error) => {
        console.error("talk:", error);
        return false;
      },
    );
    const done = await Promise.race([read, new Promise<boolean>((resolve) => setTimeout(() => resolve(false), rest))]);
    if (this.hasReview(merger, repo, number, author)) return "yes";
    return done && this.deps.transcripts.readFailure(merger.id) === null ? "no" : unsure();
  }

  /**
   * PR のレビューがあるか。次のどれか。
   * - 人格かそのサブエージェントが、その PR を対象にレビューのスキルを呼んだ（トランスクリプトから検出したもの。失敗した呼び出しは数えない。どの人格でも。マージする人格と PR を作成した人格も。利用者がセッションで打ったスラッシュコマンドも）。
   * - PR を作成した人格でもマージする人格でもない人格が、その PR の回を `record_findings` で記録した（同上）。利用者とほかのエージェントの指摘しかない記録は数えない（指摘のない回は数える）。
   * - その PR の回に、PR の作成者 `author`（GitHub のアカウント）でないアカウントの GitHub のレビューを取り込んだ（どの人格が取り込んでも）。
   * サブエージェントの記録は呼んだ人格の記録なので、サブエージェントが作成した PR は呼んだ人格の PR、サブエージェントの `record_findings` は呼んだ人格のものとして見る。
   */
  private hasReview(merger: PersonaRecord, repo: string, number: number, author: string | null): boolean {
    if (this.deps.state.findings.githubReviewed(repo, number, author)) return true;
    const url = `https://github.com/${repo}/pull/${number}`.toLowerCase();
    const done = (event: PersonaEvent) => event.kind === "tool" && event.failed !== 1;
    if (this.events.withUrl(url).some((event) => done(event) && reviewArgsOf(event.text) !== null)) return true;
    const byReviewer = (event: PersonaEvent) => !event.findings?.length || this.deps.state.findings.hasReviewerSource(repo, event.findings.map((finding) => finding.ref));
    const recorded = (event: PersonaEvent) => done(event) && event.tool !== undefined && mcpToolOf(event.tool)?.tool === "record_findings" && byReviewer(event);
    return this.store.all().some((row) => row.id !== merger.id && !this.github.createdPull(row.id, url) && this.events.withUrl(url, row.id).some(recorded));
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
    const issues = this.deps.state.workState.get(repo.fullName)?.issues ?? [];
    const left = until - Date.now();
    const fresh = await Promise.all(numbers.map((number) => (left > 0 ? this.deps.state.workState.issueState(repo.fullName, number, left) : Promise.resolve(null))));
    const found = numbers.map((number, index) => fresh[index] ?? issues.find((row) => row.number === number) ?? null);
    const judge = (): { reason: string; head: string; unaccepted: boolean } | null => {
      const status = this.deps.state.states.of(repo.fullName, this.github.statusContext(repo.fullName));
      const strict = this.deps.state.workState.viewer() === null ? this.deps.state.states.of(repo.fullName, this.github.statusContext(repo.fullName, true)) : null;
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
      const read = this.deps.transcripts.catchUpTranscripts(record).catch((error) => console.error("talk:", error));
      await Promise.race([read, new Promise((resolve) => setTimeout(resolve, rest))]);
      this.deps.state.ownership.linkCreations(repo.fullName, numbers.flatMap((number, index) => (found[index] ? [{ ...found[index]!, number }] : [])));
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
      const pull = this.deps.state.workState.get(repo)?.pulls.find((row) => row.number === number);
      if (pull) return { pull, held: true };
    }
    const left = until - Date.now();
    if (left <= 0) return null;
    const pull = await this.deps.state.workState.view(repo, target, left);
    return pull ? { pull, held: false } : null;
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
