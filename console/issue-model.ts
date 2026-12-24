// イシューの画面の中身の決め方。DOM と React に触れない関数（bun test で確かめる）。押した値の決め方は apply.js の laterOf・externalOf・ownerOf と同じ。
import type { ClosedItem, PersonaRef, WorkIssue, WorkingIssue, WorkPull, Work } from "./den.ts";
import type { IssueDetail, IssueLogItem, IssueRounds, Round } from "./issue-data.ts";
import { findingsIssueOf, issueOfPull } from "./issue-data.ts";
import { closedPulls, ownerOf } from "./work.ts";

const arr = <T,>(v: T[] | null | undefined): T[] => (Array.isArray(v) ? v : []);
/** 人格の参照を、ホームの issue の列の部品が読む形（名前がなければ持たない）にする。 */
const refOf = (o: PersonaRef | null | undefined): Part["owner"] => (o ? { id: o.id, ...(o.name ? { name: o.name } : {}) } : null);

/* ---------- 押した値 ---------- */

/**
 * 「要検討」「受け入れる」「キュー」「停止」を押した値。later は要検討か、accepted は受け入れたか、owner は入れた人格（停止したら null）。
 * rev は den が返した list_work のリビジョン（呼んでいる間は null）。届いた list_work のリビジョン（work_rev）が rev に追いつくまで当てる。
 */
export type Over = { later: boolean; rev: number | null; accepted?: boolean; owner?: { id: string; name: string } | null };

/** issue に当てる押した値。list_work のリビジョンが追いついていなければその値、なければ null（apply.js の overOf）。 */
export function overOf(over: Record<number, Over>, work: Work | null | undefined, n: number): Over | null {
  const o = over[n];
  const rev = work?.work_rev;
  return o && (o.rev === null || !Number.isSafeInteger(rev) || (rev as number) < o.rev) ? o : null;
}

/**
 * 押した値を当てた list_work。要検討・外から・受け持ちを押した値にする（受け持ちを押した値にした issue は、キューの末尾に並べる。停止した issue は、受け持ちも対応中も外す）。PR には受け持ちだけを同じように当てる。当てるものがなければ work のまま。
 */
export function overWork(work: Work, over: Record<number, Over>): Work {
  let changed = false;
  const held = (o: Over) => ({ ...(o.owner !== undefined ? { owner: o.owner, position: null } : {}), ...(o.owner === null ? { working: [] } : {}) });
  const issues = arr(work.issues).map((i) => {
    const o = overOf(over, work, i.number);
    if (!o) return i;
    changed = true;
    return { ...i, later: o.later, external: o.accepted ? false : i.external, ...held(o) };
  });
  const pulls = arr(work.pulls).map((pr) => {
    const o = overOf(over, work, pr.number);
    if (!o) return pr;
    changed = true;
    return { ...pr, ...held(o) };
  });
  return changed ? { ...work, issues, pulls } : work;
}

/* ---------- 選んだものの中身 ---------- */

/** 一覧の項目。outside は、どの一覧にもない番号のために作った項目（タイトルや状態は、本文かログを読んでから）。 */
export type Listed = WorkPull & { outside?: boolean };
/** 詳細に出す項目。state は PR なら open・merged・closed、issue なら閉じていれば closed。 */
export type Shown = Listed & { kind?: string; state_reason?: string | null; pull_state?: string | null; pulls?: { number: number; state: string; url?: string; updated_at?: number | null; closed_at?: number | null }[] };

/** 一覧の issue か PR（閉じた PR も）。どれにもない番号は、GitHub の URL だけを持つ項目。 */
export function itemOf(work: Work, n: number): Listed {
  const hit = [...arr(work.issues), ...arr(work.pulls), ...closedPulls(work)].find((x) => x && x.number === n);
  if (hit) return hit as Listed;
  const full = work.repo_full || null;
  return { number: n, title: null as unknown as string, url: full ? `https://github.com/${full}/issues/${n}` : null, updated_at: null, outside: true };
}

/** PR の最後の更新の時刻（なければ閉じた時刻、どちらもなければ null）。 */
const stamp = (pr: { updated_at?: number | null; closed_at?: number | null }) => pr.updated_at ?? pr.closed_at ?? null;
/** 最後に更新した順。時刻が分からなければ番号の大きい順。 */
const newer = (a: { number: number; updated_at?: number | null; closed_at?: number | null }, b: typeof a) => (stamp(b) ?? 0) - (stamp(a) ?? 0) || b.number - a.number;
export { stamp as pullStamp };

/** アイコンと指摘の行に渡す項目（ホームの issue の列の形。IssueColumn.tsx の IssueMark・RoundCard が読む）。 */
export type Part = WorkingIssue;

/** 選んだものの中身。n は番号、it は詳細に出す項目、listed は一覧の項目、pull は PR か、prs は PR の列に出せる PR、part はアイコンと指摘の行の項目、shown は PR の列に出す PR、known は状態が分かっているか。 */
export type Contents = { n: number; it: Shown; listed: Listed; pull: boolean; prs: Shown[]; part: Part; shown: Shown | null; known: boolean };

/** 中身を決めるのに使う、読んだもの。closed は「完了」の一覧、log はログの列が読んだ項目、body は番号の本文（get_issue）。 */
export type Reads = { closed: ClosedItem[] | null; log: IssueLogItem | null; body: IssueDetail | null };

/**
 * 番号 n の中身。pick は PR の列に出す PR の番号（なければ最後に更新したもの）。
 * どの一覧にもない番号は、「完了」の一覧、ログが読んだ項目、本文（PR と分かったら PR の項目）の順に引き、どれもなければ番号だけの項目。
 */
export function contentsOf(work: Work, n: number, pick: number | null, reads: Reads): Contents {
  const listed = itemOf(work, n);
  const it: Shown = listed.outside ? doneOf(reads.closed, n, work.repo_full) ?? loggedOf(reads.log, n) ?? bodyPullOf(listed, reads.body) ?? listed : listed;
  const pull = it.kind === "pull" || arr(work.pulls).some((x) => x === it) || closedPulls(work).some((x) => x === it);
  const prs = pull ? [it] : pullsOf(work, it);
  const part = partOf(work, it, pull, prs, pull ? null : reads.body);
  // 一覧にある閉じた PR はオーナーを持たないことがあるので、「完了」の行のオーナーで補う
  if (pull && !part.owner && part.closed_at != null) part.owner = refOf(doneOf(reads.closed, n, null)?.owner);
  const shown = pull ? it : (prs.find((pr) => pr.number === pick) ?? prs[0] ?? null);
  const known = !it.outside || !!reads.body;
  return { n, it, listed, pull, prs, part, shown, known };
}

/** 番号 n を「完了」の一覧から引く。まだ読んでいないか、そこにもなければ null。GitHub の URL は、リポジトリ full（owner/name）から作る。 */
function doneOf(closed: ClosedItem[] | null, n: number, full: string | null | undefined): Shown | null {
  const it = closed?.find((i) => i.number === n);
  if (!it) return null;
  const url = full ? `https://github.com/${full}/${it.kind === "pull" ? "pull" : "issues"}/${it.number}` : null;
  return { ...it, url, state: (it.kind === "pull" && it.pull_state) || "closed", owner: it.owner } as unknown as Shown;
}
/** どの一覧にもない番号 n の項目を、ログの列が読んだものから作る。PR の状態が分からなければ、issue と同じく閉じた時刻で決める。 */
function loggedOf(log: IssueLogItem | null, n: number): Shown | null {
  if (!log) return null;
  return { ...(log as unknown as Shown), number: n, state: ((log.kind === "pull" && log.pull_state) || (log.closed_at == null ? "open" : "closed")) as Shown["state"] };
}
/** どの一覧にもない番号の項目 listed が、読んだ本文で PR と分かったら PR の項目にする。get_issue の state は open か closed で、マージした PR は merged。 */
function bodyPullOf(listed: Listed, got: IssueDetail | null): Shown | null {
  if (got?.kind !== "pull") return null;
  const state = got.state === "merged" || got.state === "closed" ? got.state : "open";
  return { ...listed, kind: "pull", title: got.title, url: got.url, state, closed_at: state === "open" ? null : 0 };
}

/** issue の項目 it を閉じる PR（open なものと閉じたもの）。「完了」の項目なら、それが持つ PR も足す。最後に更新した順。 */
function pullsOf(work: Work, it: Shown): Shown[] {
  const full = String(work.repo_full || "").toLowerCase();
  const closes = (pr: WorkPull) => arr(pr.closes).some((c) => c && c.number === it.number && (!c.repo || String(c.repo).toLowerCase() === full));
  const found: Shown[] = [...arr(work.pulls), ...closedPulls(work)].filter(closes);
  const more = arr(it.pulls).filter((pr) => !found.some((f) => f.number === pr.number)) as unknown as Shown[];
  return [...found, ...more].sort(newer);
}

/** 項目 it を、ホームの issue の列の部品が読む形にする。got は読んだ本文（一覧にない issue の状態はここから）。 */
function partOf(work: Work, it: Shown, pull: boolean, pulls: Shown[], got: IssueDetail | null): Part {
  const shut = pull ? it.state === "merged" || it.state === "closed" : (it.outside ? got?.state : it.state) === "closed";
  return {
    repo: work.repo,
    repo_full: work.repo_full ?? "",
    issue: it.number,
    kind: pull ? "pull" : "issue",
    owner: refOf(ownerOf(it as WorkIssue)),
    pulls: pulls.map((pr) => ({ number: pr.number, state: pr.state ?? "open", url: pr.url ?? undefined })),
    closed_at: shut ? (it.closed_at ?? 0) : null,
    state_reason: it.state_reason ?? null,
    pull_state: pull ? (it.state ?? null) : null,
    draft: it.draft === true,
    // 止めている issue（#1397）は、open な issue の分だけ
    ...(pull || shut || !Array.isArray(it.blocked_by) ? {} : { blocked_by: it.blocked_by }),
  };
}

/** PR pr の、アイコンに渡す形。 */
export const pullPart = (base: Part, pr: Shown): Part => ({
  ...base,
  issue: pr.number,
  kind: "pull",
  pull_state: pr.state ?? "open",
  closed_at: pr.state === "merged" || pr.state === "closed" ? (pr.closed_at ?? 0) : null,
  draft: pr.draft === true,
  pulls: [],
});

/** ログを引く番号。PR なら、閉じる issue の番号（なければ PR の番号）。 */
export function logNumber(work: Work, n: number): number {
  const it = itemOf(work, n);
  return (!it.outside && issueOfPull(it, work.repo_full)) || n;
}

/* ---------- 指摘 ---------- */

/** 並べる回。key は issue と回の番号（同じ issue の同じ回は 1 つにする）。 */
export type RoundAt = { key: string; at: number; r: Round };
export type RoundList = { rounds: RoundAt[]; failed: boolean };

/** issue の番号 issue の回のうち keep が true のもの。 */
function roundsIn(issue: number, f: IssueRounds | null, keep: (r: Round) => boolean): RoundList {
  if (!f) return { rounds: [], failed: false };
  return { rounds: f.rounds.filter(keep).map((r) => ({ key: `r${issue}:${r.round}`, at: r.at, r })), failed: f.failed };
}
/** 回の並びを、同じ issue の同じ回を 1 つにして、新しい順にまとめる。 */
function mergeRounds(lists: RoundList[]): RoundList {
  const rounds = new Map(lists.flatMap((l) => l.rounds).map((x) => [x.key, x]));
  return { rounds: [...rounds.values()].sort((a, b) => b.at - a.at), failed: lists.some((l) => l.failed) };
}

/** 指摘を読む issue の番号（選んだ番号と、PR の列に出せる PR の指摘の issue）。 */
export function findingsIssues(c: Contents, repoFull: string | null | undefined): number[] {
  return [...new Set([c.n, ...c.prs.map((pr) => findingsIssueOf(pr, repoFull))])];
}

/** PR pr の指摘（その PR が閉じる issue、なければ PR の番号で引いた回のうち、その PR のもの）。 */
const pullOwn = (pr: Shown, of: (issue: number) => IssueRounds | null, repoFull: string | null | undefined) => {
  const issue = findingsIssueOf(pr, repoFull);
  return roundsIn(issue, of(issue), (r) => r.pr === pr.number);
};

/**
 * イシューの列の指摘。issue の回のうち、PR の列に出している PR を指さないものと、PR の列に出していない PR の回（別の issue を先に閉じる PR の回も）。
 */
export function issueRounds(c: Contents, of: (issue: number) => IssueRounds | null, repoFull: string | null | undefined): RoundList {
  const shown = c.shown ? c.shown.number : null;
  const rest = c.prs.filter((pr) => pr.number !== shown).map((pr) => pullOwn(pr, of, repoFull));
  return mergeRounds([roundsIn(c.n, of(c.n), (r) => shown === null || r.pr !== shown), ...rest]);
}

/**
 * PR の列の指摘。その PR が閉じる issue（なければ PR の番号）の回のうち、その PR のものと、選んだ issue に記録した、その PR の回。同じ issue の同じ回は 1 つにする。
 */
export function pullRounds(c: Contents, pr: Shown, of: (issue: number) => IssueRounds | null, repoFull: string | null | undefined): RoundList {
  const own = c.pull ? { rounds: [], failed: false } : roundsIn(c.n, of(c.n), (r) => r.pr === pr.number);
  return mergeRounds([pullOwn(pr, of, repoFull), own]);
}
