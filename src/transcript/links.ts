/**
 * 記録を issue に結ぶ（#623）。
 *
 * 手がかりは 3 つで、見つかったものすべてに結ぶ。
 * - 記録の URL（`https://github.com/<owner>/<repo>/(issues|pull)/<n>`）。PR は、その PR が閉じる issue（本文の「Closes #n」）に結ぶ。
 * - 記録のブランチ名の、最後の `/` の後の番号（`polar/618`、`fix/143`）。人格のリポジトリの issue。
 * - メッセージの本文・要約と質問の文に出る `#<番号>`・`<owner>/<repo>#<番号>` と、issue・PR の URL。`#<番号>` だけなら人格のリポジトリ。
 *
 * 記録を足すときに手がかり（`IssueRef`）を den.db に控え、読むときに、持っている PR の閉じる issue で issue に解く（`linkIssues`）。
 * PR が後から出ても、読むときに解くので結べる。
 * 記録のブランチがそのまま PR のブランチと同じなら、その PR に結ぶ（#724）。これは控えず、読むときに記録の `branch` から解く（`event-desk.ts` の `linker`）。
 */

/** 記録の手がかり。`repo` は `owner/repo`（書かれたまま）で、null なら人格のリポジトリ。`pull` は PR と分かっている番号（PR の URL）。 */
export type IssueRef = { repo: string | null; number: number; pull: boolean };

/** 手がかりを取得する記録のフィールド。 */
/** `agent` はサブエージェントの記録の id。サブエージェントの記録の `body`（結果の要約の元の、最後の発言の全文）からは手がかりを取得しない（#811）。 */
export type RefSource = { url?: string | null; branch?: string | null; body?: string | null; summary?: string | null; agent?: string | null };

/** issue・PR の URL。後ろに `#…`・`/files` などがあってもよい。 */
const ITEM_URL = /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/(pull|issues)\/([1-9]\d*)(?!\d)/i;
/** 文の中の URL（`github.ts` の `MESSAGE_URL` と同じ形）。`#<番号>` は URL を除いた残りで探す（`#issuecomment-…` などを取らない）。 */
const TEXT_URL = /https?:\/\/[\x21-\x7e]+/g;
/**
 * 文の中の `#<番号>` と `<owner>/<repo>#<番号>`。`&#1`・`a/#1`・`##1` は取らない（`github.ts` の `MESSAGE_NUMBER` と同じ）。
 * `PR#85` は取る。`#q12`（質問）は数字でないので取らない。
 */
const TEXT_NUMBER = /(?<![&/#])(?:(?<![\w./-])([A-Za-z0-9][\w.-]*\/[\w.-]+))?#([1-9]\d*)\b/g;
/** ブランチ名の末尾の番号。最後の `/` の後が数字だけのもの（`polar/618`、`fix/143`）。`renovate/node-22`・`fix-143` は取らない。 */
const BRANCH_NUMBER = /\/([1-9]\d*)$/;

/** issue・PR の URL の手がかり。URL でなければ null。 */
export function urlRef(url: string): IssueRef | null {
  const found = ITEM_URL.exec(url);
  if (!found) return null;
  return { repo: found[1]!, number: Number(found[3]), pull: found[2]!.toLowerCase() === "pull" };
}

/** ブランチ名の末尾の番号の手がかり。なければ null。 */
export function branchRef(branch: string): IssueRef | null {
  const found = BRANCH_NUMBER.exec(branch);
  return found ? { repo: null, number: Number(found[1]), pull: false } : null;
}

/** 文（メッセージの本文・要約、質問の文）の中の手がかり。 */
export function textRefs(text: string): IssueRef[] {
  const refs: IssueRef[] = [];
  for (const [url] of text.matchAll(TEXT_URL)) {
    const ref = urlRef(url);
    if (ref) refs.push(ref);
  }
  for (const found of text.replace(TEXT_URL, " ").matchAll(TEXT_NUMBER)) {
    refs.push({ repo: found[1] ?? null, number: Number(found[2]), pull: false });
  }
  return uniqueRefs(refs);
}

/** 記録の手がかり。URL、ブランチ名、本文・要約の順に取得し、同じものは 1 つにまとめる。 */
export function eventRefs(event: RefSource): IssueRef[] {
  const refs: IssueRef[] = [];
  const url = event.url ? urlRef(event.url) : null;
  if (url) refs.push(url);
  const branch = event.branch ? branchRef(event.branch) : null;
  if (branch) refs.push(branch);
  for (const text of [event.agent ? null : event.body, event.summary]) if (text) refs.push(...textRefs(text));
  return uniqueRefs(refs);
}

function uniqueRefs(refs: readonly IssueRef[]): IssueRef[] {
  const seen = new Map<string, IssueRef>();
  for (const ref of refs) {
    const key = `${ref.repo?.toLowerCase() ?? ""}#${ref.number}#${ref.pull}`;
    if (!seen.has(key)) seen.set(key, ref);
  }
  return [...seen.values()];
}

/** PR が閉じる issue。`repo` は `owner/repo`。 */
export type ClosedIssue = { repo: string; number: number };

/**
 * 手がかりを解く手立て。`home` は人格のリポジトリ（`owner/repo`。分からなければ null で、リポジトリのない手がかりは捨てる）。
 * `name` は `owner/repo` を返す形にそろえる（den のリポジトリなら repos.json の書き方）。
 * `closes` はリポジトリの番号が持っている PR なら、その PR が閉じる issue（なければ空）を、PR と分からなければ null を返す。
 * `own` は、PR 自身にも結ぶ番号（キューに入れた PR。#723）なら true。なければ PR 自身には結ばない。
 */
export type LinkContext = {
  home: string | null;
  name: (repo: string) => string;
  closes: (repo: string, number: number) => readonly ClosedIssue[] | null;
  own?: (repo: string, number: number) => boolean;
};

/**
 * 手がかりを、結ぶ issue（`owner/repo#<番号>`）の並びにする。リポジトリ、番号の順。
 * 持っている PR の番号はその PR が閉じる issue に、PR と分かっているが持っていない番号は捨て、ほかは issue の番号とみなす。
 * `own` が true の番号（キューに入れた PR）は、閉じる issue に加えて PR 自身（`owner/repo#<PR の番号>`）にも結ぶ。
 */
export function linkIssues(refs: readonly IssueRef[], context: LinkContext): string[] {
  const found = new Map<string, { repo: string; number: number }>();
  const add = (repo: string, number: number) => {
    const name = context.name(repo);
    found.set(`${name.toLowerCase()}#${number}`, { repo: name, number });
  };
  for (const ref of refs) {
    const repo = ref.repo ?? context.home;
    if (repo === null) continue;
    const closes = context.closes(repo, ref.number);
    if (context.own?.(repo, ref.number)) add(repo, ref.number);
    if (closes) for (const issue of closes) add(issue.repo, issue.number);
    else if (!ref.pull) add(repo, ref.number);
  }
  return [...found.values()].sort(compareIssues).map(({ repo, number }) => `${repo}#${number}`);
}

/** issue をリポジトリ（大文字と小文字は区別しない）、番号の順に並べる。 */
export function compareIssues(a: { repo: string; number: number }, b: { repo: string; number: number }): number {
  const left = a.repo.toLowerCase();
  const right = b.repo.toLowerCase();
  return left < right ? -1 : left > right ? 1 : a.number - b.number;
}
