/**
 * リポジトリの issue と PR の状態を GitHub に問い合わせて持つ。コンソールの一覧と、マージ権の判定の下地にする。
 * 結果はメモリにだけ持つ。den を起動し直したら、最初の問い合わせからやり直す。閉じた PR と閉じた issue だけは `den.db` に残す（`closed-pulls.ts`・`closed-issues.ts`）。
 */

import { Database } from "bun:sqlite";
import { type ClosedIssue, ClosedIssues } from "./closed-issues.ts";
import { ClosedPulls, type ClosedRecord } from "./closed-pulls.ts";
import { CLOSED_SHOWN, type ClosedMark, ClosedSync } from "./closed-sync.ts";
import { type DiffSize, diffSize, FILES_LIMIT, type FileLines, type PullLines } from "../transcript/diff-size.ts";
import type { ClosedPull } from "./queues.ts";

export type GhResult = { code: number; stdout: string; stderr: string };
/** `gh` に渡す引数で呼ぶ。`signal` が中断されたらプロセスを止める。テストで差し替える。 */
export type GhExec = (args: string[], signal?: AbortSignal) => Promise<GhResult>;

export type IssueState = "open" | "closed";
export type PullState = "open" | "merged" | "closed";
/** GitHub の issue の閉じた理由（`stateReason`）。`completed` は完了、`not_planned` は見送り（重複も含む）。 */
export type IssueReason = "completed" | "not_planned";

export type WorkIssue = {
  number: number;
  title: string;
  state: IssueState;
  /** 閉じた理由。open の issue と、理由が分からないものは null。 */
  state_reason: IssueReason | null;
  url: string;
  assignees: string[];
  labels: string[];
  /** 立てた人の GitHub のアカウント。取れなければ（消えたアカウントなど）null。 */
  author: string | null;
  /** 立てた人のプロフィール画像の URL（`AVATAR_ORIGIN` のものだけ）。取れなければ null。 */
  author_avatar: string | null;
  /** 作られた時刻。取れなければ null。 */
  created_at: number | null;
  updated_at: number;
  /** 閉じた時刻。open の issue と、取れなければ持たない。 */
  closed_at?: number;
  /** GitHub の issue の依存関係で、この issue を止めている issue（Blocked by。閉じたものも）。なければ持たない（#1397）。 */
  blocked_by?: IssueBlocker[];
} & IssueEdits;

/** issue を止めている issue。`repo` は `owner/repo`。 */
export type IssueBlocker = { repo: string; number: number; state: IssueState };

/** タイトルか本文の 1 回の変更。`actor` は変えた人の GitHub のアカウント（取れなければ null）。 */
export type IssueChange = { at: number; actor: string | null };

/**
 * issue の本文の編集の履歴（`edits`）とタイトルの変更（`renames`）。どちらも新しい順に `CHANGE_LIMIT` 件まで。
 * `*_more` は、それより古い変更がまだあるか。
 */
export type IssueEdits = {
  edits: IssueChange[];
  edits_more: boolean;
  renames: IssueChange[];
  renames_more: boolean;
};

export type WorkPull = {
  number: number;
  title: string;
  state: PullState;
  url: string;
  branch: string;
  /** PR が閉じる issue。`repo` は `owner/repo`。 */
  closes: Array<{ repo: string; number: number; url: string }>;
  /** fork から出た PR か。 */
  cross_repository: boolean;
  created_at: number;
  updated_at: number;
  merged_at: number | null;
  /** マージした・閉じた時刻。open なら null。 */
  closed_at: number | null;
  /** 向き先がリポジトリのデフォルトブランチ以外なら、その向き先のブランチ。GitHub はマージしても issue を閉じない。デフォルトブランチに向いているか、分からなければ持たない。 */
  non_default_base?: string;
  /** 向き先のブランチ（`baseRefName`）。マージを許すブランチ（`Repo.mergeBranches`）と比べる。分からなければ持たない。 */
  base?: string;
  /** 出したブランチ（`branch`）がリポジトリのデフォルトブランチなら true（`main` から `release` へ向けた PR など）。違うか、分からなければ持たない。 */
  default_head?: true;
  /** 立てた人の GitHub のアカウント。取れなければ（消えたアカウントなど）持たない。 */
  author?: string;
  /** ドラフトの PR なら true。ドラフトでなければ持たない（コンソールのホームの PR のカードの「ドラフト」のバッジ。#725）。 */
  draft?: true;
  /** PR の head のコミットのハッシュ（`headRefOid`）。オールグリーン（#1147）が立てたときから変わったかを見る。取れなければ持たない。 */
  head?: string;
};

/** 閉じた PR や issue の並びの位置。閉じた時刻が `at` より前か、同じ時刻で番号が `number` より小さいものが、その手前。 */
export type ClosedCursor = { at: number; number: number };

/** 閉じた PR（マージ済みと、マージせずに閉じたもの）を、閉じた時刻の新しい順に `limit` 件まで。`more` はその先にまだあるか。 */
export type ClosedPage = { pulls: WorkPull[]; more: boolean };

/** 閉じた issue（`pulls` はそれを閉じる、閉じた PR）か、issue のない閉じた PR。 */
export type ClosedItem = ({ kind: "issue"; pulls: ClosedPull[] } & ClosedIssue) | { kind: "pull"; pull: WorkPull };

/** 1 リポジトリの持っている結果。`*_at` は最後に問い合わせに成功した時刻。まだなければ null。 */
export type RepoWork = {
  issues: WorkIssue[];
  pulls: WorkPull[];
  issues_at: number | null;
  pulls_at: number | null;
  /** 最後に読めた issue の問い合わせで、open な issue を上限（`OPEN_ISSUE_LIMIT`）で読み止めたか。止めたら、持っていない open な issue がある。 */
  issues_capped: boolean;
};

/** issue の作者のプロフィール画像の置き場。これ以外の URL は持たない。コンソールの CSP の `img-src` にも足す。 */
export const AVATAR_ORIGIN = "https://avatars.githubusercontent.com";
/** 作者のプロフィール画像の大きさ（px）。コンソールは 20px で出すので、3 倍の画面に足りる大きさで取る。 */
const AVATAR_SIZE = 60;

/** 同僚（den を動かしている GitHub のアカウント以外の人）が立てた issue の作者。`avatar_url` はプロフィール画像の URL で、取れなければ null。 */
export type Colleague = { login: string; avatar_url: string | null };

/**
 * issue を同僚が立てたなら、その作者を返す。人格が立てた（`byPersona`）、den を動かしているアカウント（`viewer`）が立てた、作者が分からない issue は null。
 * `viewer` が分からなければ見分けられないので null。GitHub のアカウント名は大文字と小文字を区別しないので、区別せずに比べる。
 */
export function colleagueOf(issue: Pick<WorkIssue, "author" | "author_avatar">, byPersona: boolean, viewer: string | null): Colleague | null {
  if (byPersona || issue.author === null || viewer === null) return null;
  if (issue.author.toLowerCase() === viewer.toLowerCase()) return null;
  return { login: issue.author, avatar_url: issue.author_avatar };
}

/**
 * 前の問い合わせで open だった PR が、マージされたか閉じられた（`merged`・`closed`）。
 * または、前の問い合わせになかった PR が open で現れたか（`opened`）、open のまま head が変わった（`pushed`）。`since` は前の問い合わせの時刻。
 */
export type PullChange = { repo: string; pull: WorkPull; state: "merged" | "closed" | "opened" | "pushed"; since: number };

/** 前の問い合わせになかった PR を新しく出たものとみなすのは、作成した時刻が前の問い合わせのこの時間より後のもの。読む件数の上限から外れていた古い PR を、出たものと取り違えないため。 */
const OPENED_MARGIN = 10 * 60_000;

/** 1 回の問い合わせの件数の上限。更新の新しい順に取る。 */
export const WORK_LIMIT = 100;

/** `view` を待つ上限。フックは 5 秒で den をあきらめる。 */
const VIEW_TIMEOUT = 3_000;
/** `issueDetail` を待つ上限。過ぎたらコンソールには `github_failed` を返す。 */
const DETAIL_TIMEOUT = 10_000;
/** 閉じた PR を残すための 1 回の問い合わせを待つ上限。応答がないまま、後の分を止めない。 */
const CLOSED_TIMEOUT = 60_000;
/** GitHub が PR ごとに返すファイルの上限。これを超える PR は、ここまでを全部とみなす。 */
const FILES_MAX = 3_000;

/** issue ごとに取るアサインされた人とラベルの上限。 */
const NAMES_LIMIT = 10;
/** issue ごとに取る、止めている issue の上限。 */
const BLOCKERS_LIMIT = 25;
/** PR ごとに取る閉じる issue の上限。 */
const CLOSING_LIMIT = 25;
/** issue ごとに取る本文の編集とタイトルの変更の上限。新しいものから取る。 */
const CHANGE_LIMIT = 10;
/**
 * issue の本文の編集の履歴とタイトルの変更のフィールド。最後の編集（`lastEditedAt`・`editor`）も、履歴に足して見る。
 * 本文の編集の履歴は新しい順に返るので `first` で、タイムラインは古い順に返るので `last` で、新しい側を取る。
 */
const EDIT_FIELDS = `lastEditedAt editor { login }
  userContentEdits(first: ${CHANGE_LIMIT}) { nodes { editedAt editor { login } } pageInfo { hasNextPage } }
  timelineItems(last: ${CHANGE_LIMIT}, itemTypes: [RENAMED_TITLE_EVENT]) { nodes { ... on RenamedTitleEvent { createdAt actor { login } } } pageInfo { hasPreviousPage } }`;

/** PR の一覧と 1 件で同じフィールドを取る。 */
const PULL_FRAGMENT = `fragment pull on PullRequest {
  number title state isDraft url headRefName headRefOid isCrossRepository createdAt updatedAt mergedAt closedAt author { login }
  body baseRefName baseRepository { nameWithOwner defaultBranchRef { name } }
  closingIssuesReferences(first: ${CLOSING_LIMIT}) { nodes { number url repository { name owner { login } } } }
}`;

/** open な issue のページの数の上限。open な issue は `WORK_LIMIT` 件ずつ、この数のページまで読む。 */
const OPEN_ISSUE_PAGES = 5;
/** 持つ open な issue の上限。 */
export const OPEN_ISSUE_LIMIT = WORK_LIMIT * OPEN_ISSUE_PAGES;

/**
 * `$open` なら open な issue を作った新しい順に 1 ページ（`$cursor` を渡すとその続き）、`$closed` なら閉じた issue を更新の新しい順に取る。
 * open な issue を作った順に読むのは、読んでいる間に更新された issue を飛ばさないため。
 */
const ISSUE_QUERY = `query($owner: String!, $name: String!, $limit: Int!, $cursor: String, $open: Boolean!, $closed: Boolean!) {
  repository(owner: $owner, name: $name) {
    open: issues(first: $limit, after: $cursor, orderBy: {field: CREATED_AT, direction: DESC}, states: [OPEN]) @include(if: $open) { nodes { ...issue } pageInfo { hasNextPage endCursor } }
    closed: issues(first: $limit, orderBy: {field: UPDATED_AT, direction: DESC}, states: [CLOSED]) @include(if: $closed) { nodes { ...issue } }
  }
}
fragment issue on Issue { number title state stateReason url author { login avatarUrl(size: ${AVATAR_SIZE}) } createdAt updatedAt closedAt ${EDIT_FIELDS} assignees(first: ${NAMES_LIMIT}) { nodes { login } } labels(first: ${NAMES_LIMIT}) { nodes { name } } blockedBy(first: ${BLOCKERS_LIMIT}) { nodes { number state repository { nameWithOwner } } } }`;

const PULL_QUERY = `query($owner: String!, $name: String!, $limit: Int!) {
  repository(owner: $owner, name: $name) {
    pullRequests(first: $limit, orderBy: {field: UPDATED_AT, direction: DESC}, states: [OPEN, CLOSED, MERGED]) { nodes { ...pull } pageInfo { hasNextPage } }
  }
}
${PULL_FRAGMENT}`;

/** 変化量の元（ファイルの一覧）。重いので `PULL_FRAGMENT` には入れず、要る PR の番号だけを別の問い合わせで取る（`diffArgs`）。 */
const SIZE_FRAGMENT = `fragment size on PullRequest { number additions deletions changedFiles files(first: ${FILES_LIMIT}) { nodes { path additions deletions } pageInfo { hasNextPage endCursor } } }`;

/** PR のファイルの一覧の続きを 1 ページ取る。 */
const FILES_QUERY = `query($owner: String!, $name: String!, $number: Int!, $cursor: String!) {
  repository(owner: $owner, name: $name) { pullRequest(number: $number) { files(first: ${FILES_LIMIT}, after: $cursor) { nodes { path additions deletions } pageInfo { hasNextPage endCursor } } } }
}`;

/** PR の番号と状態だけを、更新の新しい順に 1 ページ取る。残していない閉じた PR を洗い出す（`closed-sync.ts`）。 */
const MARKS_QUERY = `query($owner: String!, $name: String!, $limit: Int!, $cursor: String) {
  repository(owner: $owner, name: $name) {
    pullRequests(first: $limit, after: $cursor, orderBy: {field: UPDATED_AT, direction: DESC}, states: [OPEN, CLOSED, MERGED]) { nodes { number state updatedAt closedAt mergedAt } pageInfo { hasNextPage endCursor } }
  }
}`;

/** `MARKS_QUERY` の issue 版。残していない閉じた issue を洗い出す。 */
const ISSUE_MARKS_QUERY = `query($owner: String!, $name: String!, $limit: Int!, $cursor: String) {
  repository(owner: $owner, name: $name) {
    issues(first: $limit, after: $cursor, orderBy: {field: UPDATED_AT, direction: DESC}, states: [OPEN, CLOSED]) { nodes { number state updatedAt closedAt } pageInfo { hasNextPage endCursor } }
  }
}`;

const PULL_BY_NUMBER_QUERY = `query($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) { pullRequest(number: $number) { ...pull } }
}
${PULL_FRAGMENT}`;

/** ブランチの open な PR を作った新しい順に数件取り、`parseView` で `pickBranchPull` にかける。 */
const PULL_BY_BRANCH_QUERY = `query($owner: String!, $name: String!, $branch: String!) {
  repository(owner: $owner, name: $name) {
    pullRequests(headRefName: $branch, states: [OPEN], first: 30, orderBy: {field: CREATED_AT, direction: DESC}) { nodes { ...pull } }
  }
}
${PULL_FRAGMENT}`;

/** 番号で issue か PR を 1 件引き、種類と状態と、本文の編集とタイトルの変更を取る。 */
const ISSUE_BY_NUMBER_QUERY = `query($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) { issueOrPullRequest(number: $number) { __typename ... on Issue { title state stateReason author { login } createdAt ${EDIT_FIELDS} } ... on PullRequest { title state url author { login } } } }
}`;

/** 番号で issue か PR を 1 件引き、どちらでも本文とタイトルと状態などを取る。 */
const ISSUE_DETAIL_QUERY = `query($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) { issueOrPullRequest(number: $number) { __typename
    ... on Issue { number title body bodyHTML state url author { login } createdAt updatedAt labels(first: ${NAMES_LIMIT}) { nodes { name } } }
    ... on PullRequest { number title body bodyHTML state url author { login } createdAt updatedAt labels(first: ${NAMES_LIMIT}) { nodes { name } } } } }
}`;

/** PR のレビューと、レビューごとの行ごとの指摘を 1 ページに取る件数。 */
const REVIEWS_LIMIT = 50;

/** レビューの行ごとの指摘で取るフィールド。 */
const REVIEW_COMMENT_FRAGMENT = `fragment comment on PullRequestReviewComment { url body path line originalLine replyTo { id } }`;

/** PR の作成者と、レビュー（全体へのコメントと行ごとの指摘）を 1 ページ取る。`$cursor` を渡すとその続き。 */
const REVIEWS_QUERY = `query($owner: String!, $name: String!, $number: Int!, $cursor: String) {
  repository(owner: $owner, name: $name) { pullRequest(number: $number) {
    author { login }
    reviews(first: ${REVIEWS_LIMIT}, after: $cursor) {
      nodes { id state url body author { login } comments(first: ${REVIEWS_LIMIT}) { nodes { ...comment } pageInfo { hasNextPage endCursor } } }
      pageInfo { hasNextPage endCursor }
    }
  } }
}
${REVIEW_COMMENT_FRAGMENT}`;

/** レビューの行ごとの指摘の続きを 1 ページ取る。 */
const REVIEW_COMMENTS_QUERY = `query($id: ID!, $cursor: String!) {
  node(id: $id) { ... on PullRequestReview { comments(first: ${REVIEWS_LIMIT}, after: $cursor) { nodes { ...comment } pageInfo { hasNextPage endCursor } } } }
}
${REVIEW_COMMENT_FRAGMENT}`;

/** `strings` は `-f` で文字列のまま、`numbers` は `-F` で数として渡す。 */
function graphqlArgs(query: string, repo: string, strings: Record<string, string>, numbers: Record<string, number>): string[] {
  const [owner = "", name = ""] = repo.split("/");
  const fields = Object.entries({ owner, name, ...strings }).flatMap(([key, value]) => ["-f", `${key}=${value}`]);
  const ints = Object.entries(numbers).flatMap(([key, value]) => ["-F", `${key}=${value}`]);
  return ["api", "graphql", "-f", `query=${query}`, ...fields, ...ints];
}

/** issue の問い合わせで取るもの。`open` は open な issue の 1 ページ（`cursor` があればその続き）、`closed` は閉じた issue。 */
export type IssuePart = { cursor: string | null; open: boolean; closed: boolean };

/** issue を取る `gh api graphql` の引数。既定は open な issue の最初のページと閉じた issue。`limit` は 1 ページの件数で、閉じた issue の件数でもある。 */
export function issueArgs(repo: string, part: IssuePart = { cursor: null, open: true, closed: true }, limit = WORK_LIMIT): string[] {
  const args = graphqlArgs(ISSUE_QUERY, repo, part.cursor === null ? {} : { cursor: part.cursor }, { limit });
  // gh は -F の true・false を真偽として渡す
  return [...args, "-F", `open=${part.open}`, "-F", `closed=${part.closed}`];
}

/** PR を更新の新しい順に取る `gh api graphql` の引数。 */
export function pullArgs(repo: string, limit = WORK_LIMIT): string[] {
  return graphqlArgs(PULL_QUERY, repo, {}, { limit });
}

/** PR `numbers` の変化量の元を 1 回で取る `gh api graphql` の引数。 */
export function diffArgs(repo: string, numbers: readonly number[]): string[] {
  return numbersArgs(repo, numbers, "...size", SIZE_FRAGMENT);
}

/** 閉じた PR `numbers` の情報と、ファイルの一覧の 1 ページ目を 1 回で取る `gh api graphql` の引数。 */
export function closedArgs(repo: string, numbers: readonly number[]): string[] {
  return numbersArgs(repo, numbers, "...pull ...size", `${PULL_FRAGMENT}\n${SIZE_FRAGMENT}`);
}

/** 閉じた issue `numbers` の残す情報を 1 回で取る `gh api graphql` の引数。 */
export function closedIssueArgs(repo: string, numbers: readonly number[]): string[] {
  const issues = numbers.map((number) => `i${number}: issue(number: ${number}) { number title state stateReason closedAt }`).join(" ");
  return graphqlArgs(`query($owner: String!, $name: String!) { repository(owner: $owner, name: $name) { ${issues} } }`, repo, {}, {});
}

function numbersArgs(repo: string, numbers: readonly number[], fields: string, fragments: string): string[] {
  const pulls = numbers.map((number) => `p${number}: pullRequest(number: ${number}) { ${fields} }`).join(" ");
  return graphqlArgs(`query($owner: String!, $name: String!) { repository(owner: $owner, name: $name) { ${pulls} } }\n${fragments}`, repo, {}, {});
}

/** PR の番号と状態だけを、更新の新しい順に 1 ページ取る `gh api graphql` の引数。`cursor` があればその続き。 */
export function markArgs(repo: string, cursor: string | null): string[] {
  return graphqlArgs(MARKS_QUERY, repo, cursor === null ? {} : { cursor }, { limit: WORK_LIMIT });
}

/** `markArgs` の issue 版。 */
export function issueMarkArgs(repo: string, cursor: string | null): string[] {
  return graphqlArgs(ISSUE_MARKS_QUERY, repo, cursor === null ? {} : { cursor }, { limit: WORK_LIMIT });
}

/** PR を 1 件取る `gh api graphql` の引数。番号ならその PR、ブランチならそのブランチの open な PR。 */
export function viewArgs(repo: string, target: number | string): string[] {
  return typeof target === "number" ? graphqlArgs(PULL_BY_NUMBER_QUERY, repo, {}, { number: target }) : graphqlArgs(PULL_BY_BRANCH_QUERY, repo, { branch: target }, {});
}

/** 番号で issue か PR を 1 件引く `gh api graphql` の引数。 */
export function issueStateArgs(repo: string, number: number): string[] {
  return graphqlArgs(ISSUE_BY_NUMBER_QUERY, repo, {}, { number });
}

/** PR の作成者とレビューを 1 ページ取る `gh api graphql` の引数。`cursor` があればその続き。 */
export function reviewsArgs(repo: string, number: number, cursor: string | null): string[] {
  return graphqlArgs(REVIEWS_QUERY, repo, cursor === null ? {} : { cursor }, { number });
}

/** レビュー `review`（GraphQL の id）の行ごとの指摘の続きを 1 ページ取る `gh api graphql` の引数。 */
export function reviewCommentsArgs(review: string, cursor: string): string[] {
  return ["api", "graphql", "-f", `query=${REVIEW_COMMENTS_QUERY}`, "-f", `id=${review}`, "-f", `cursor=${cursor}`];
}

/**
 * PR の GitHub のレビューの 1 件。レビュー全体へのコメントか、行ごとの指摘。`url` はその GitHub の URL で、1 件に決まる。
 * `account` は書いたアカウント（消えたアカウントなら null）。`path` と `line` は行ごとの指摘のファイルと行（行が分からなければ null）。
 */
export type PullReviewItem = { url: string; account: string | null; body: string; path: string | null; line: number | null };

/** 本文のない Approve。`url` はそのレビューの URL、`account` は出したアカウント（消えたアカウントなら null）。 */
export type PullApproval = { url: string; account: string | null };

/**
 * PR の GitHub のレビュー。`author` は PR の作成者（取れなければ null）。`items` は、レビューの順に、レビュー全体へのコメントとその行ごとの指摘。
 * `approvals` は本文のない Approve（指摘にはしない）。
 */
export type PullReviews = { author: string | null; items: PullReviewItem[]; approvals: PullApproval[] };

/** 番号で issue か PR を 1 件引き、本文まで取る `gh api graphql` の引数。 */
export function issueDetailArgs(repo: string, number: number): string[] {
  return graphqlArgs(ISSUE_DETAIL_QUERY, repo, {}, { number });
}

/**
 * 番号で引いた issue か PR の内容。`kind` は issue か pull。`body` は GitHub の Markdown のまま。`body_html` は GitHub が描いた本文の HTML（危ないものは GitHub が取り除いたもの）。`author` は立てた人のアカウント（取れなければ null）。
 * `state` は open か closed。マージした PR は merged。時刻はエポックからのミリ秒で、取れなければ null。
 */
export type IssueDetail = {
  number: number;
  kind: "issue" | "pull";
  title: string;
  body: string;
  body_html: string;
  state: IssueState | "merged";
  labels: string[];
  author: string | null;
  created_at: number | null;
  updated_at: number | null;
  url: string;
};

/** issue か PR の状態。マージした PR だけ merged にし、ほかの閉じたものは closed。 */
function detailState(node: Row): IssueDetail["state"] {
  const s = lower(node.state);
  if (s === "open") return "open";
  return node.__typename === "PullRequest" && s === "merged" ? "merged" : "closed";
}

/** `issueDetailArgs` の問い合わせのレスポンスを読む。その番号の issue も PR もない（番号がない・消えた）なら `gone`。ほかの errors は投げる（`parseIssueState` と同じ）。 */
export function parseIssueDetail(stdout: string): IssueDetail | "gone" {
  const node = nodeOf(stdout);
  if (node === null || (node.__typename !== "Issue" && node.__typename !== "PullRequest")) return "gone";
  return {
    number: Number(node.number),
    kind: node.__typename === "PullRequest" ? "pull" : "issue",
    title: String(node.title ?? ""),
    body: typeof node.body === "string" ? node.body : "",
    body_html: typeof node.bodyHTML === "string" ? node.bodyHTML : "",
    state: detailState(node),
    labels: names(node.labels, "name"),
    author: login(node.author),
    created_at: time(node.createdAt),
    updated_at: time(node.updatedAt),
    url: String(node.url ?? ""),
  };
}

/**
 * 番号で引いたレスポンスの `data.repository.issueOrPullRequest` のうち、issue のもの。番号がなければ、GitHub はそれを null にし、`NOT_FOUND` の errors を添える。
 * そのときと PR のときは null。リポジトリが読めないなど、ほかの errors は投げる。
 */
function issueNodeOf(stdout: string): Row | null {
  const node = nodeOf(stdout);
  return node !== null && node.__typename === "Issue" ? node : null;
}

/** 番号で引いたレスポンスの `data.repository.issueOrPullRequest`（issue か PR）。番号がなければ null。ほかの errors は投げる（`issueNodeOf`）。 */
function nodeOf(stdout: string): Row | null {
  const parsed = JSON.parse(stdout) as { data?: { repository?: { issueOrPullRequest?: unknown } | null }; errors?: Array<{ type?: string; message?: string }> } | null;
  const repository = parsed?.data?.repository;
  const errors = parsed?.errors ?? [];
  // リポジトリがない（NOT_FOUND でも repository が null）か、NOT_FOUND でない errors があれば読めない
  if (typeof repository !== "object" || repository === null || errors.some((error) => error.type !== "NOT_FOUND")) {
    throw new Error(errors.map((error) => error.message).join("; ") || "gh の結果にリポジトリがありません");
  }
  const node = repository.issueOrPullRequest;
  return typeof node === "object" && node !== null ? (node as Row) : null;
}

/**
 * 番号で引いた issue の状態と作られた時刻（取れなければ null）と編集。`gone` は、その番号の issue がない（PR か、番号がない・消えた）。
 * `title` はタイトル（取れなければ空）、`author` は立てた人のアカウント（取れなければ null）。
 */
export type IssueLookup = { state: IssueState | "gone"; state_reason: IssueReason | null; created_at: number | null; title: string; author: string | null; pull?: PullLookup } & IssueEdits;

/** 番号で引いたら PR だったときの、その PR の状態とタイトルと URL と立てた人（取れなければ持たない）。`IssueLookup` の `state` は `gone`。 */
export type PullLookup = { state: PullState; title: string; url: string; author?: string };

const NO_EDITS: IssueEdits = { edits: [], edits_more: false, renames: [], renames_more: false };

/** `IssueEdits` のフィールドの名前。 */
const EDIT_KEYS = Object.keys(NO_EDITS) as Array<keyof IssueEdits>;

/** issue から本文の編集とタイトルの変更のフィールド（`IssueEdits`）を除いたもの。 */
export function withoutEdits<T extends IssueEdits>(issue: T): Omit<T, keyof IssueEdits> {
  const rest: Partial<T> = { ...issue };
  for (const key of EDIT_KEYS) delete rest[key];
  return rest as Omit<T, keyof IssueEdits>;
}

/**
 * `issueStateArgs` の問い合わせのレスポンスを読む。番号がなければ、GitHub は `data.repository.issueOrPullRequest` を null にし、`NOT_FOUND` の errors を添える。
 * そのときは `gone`。リポジトリが読めないなど、ほかの errors は投げる。
 */
export function parseIssueState(stdout: string): IssueLookup {
  const row = issueNodeOf(stdout);
  if (row === null) {
    const pull = pullNodeOf(stdout);
    return { state: "gone", state_reason: null, created_at: null, title: "", author: null, ...NO_EDITS, ...(pull ? { pull } : {}) };
  }
  const state = lower(row.state) === "open" ? "open" : "closed";
  return { state, state_reason: reasonOf(state, row.stateReason), created_at: time(row.createdAt), title: String(row.title ?? ""), author: login(row.author), ...editsOf(row) };
}

/** 番号で引いたレスポンスの `data.repository.issueOrPullRequest` が PR なら、その状態など。PR でなければ null（`issueNodeOf` が読めたレスポンスだけに使う）。 */
function pullNodeOf(stdout: string): PullLookup | null {
  const node = (JSON.parse(stdout) as { data?: { repository?: { issueOrPullRequest?: unknown } } } | null)?.data?.repository?.issueOrPullRequest;
  if (typeof node !== "object" || node === null || (node as Row).__typename !== "PullRequest") return null;
  const row = node as Row;
  const state = lower(row.state);
  const author = login(row.author);
  return { state: state === "open" ? "open" : state === "merged" ? "merged" : "closed", title: String(row.title ?? ""), url: String(row.url ?? ""), ...(author === null ? {} : { author }) };
}

/** issue の行の本文の編集の履歴（最後の編集も足す）とタイトルの変更。どちらも新しい順。 */
function editsOf(row: Row): IssueEdits {
  const edits = changes(row.userContentEdits, "editedAt", "editor");
  const last = time(row.lastEditedAt);
  if (last !== null && !edits.some((edit) => edit.at === last)) edits.push({ at: last, actor: login(row.editor) });
  return {
    edits: edits.sort((a, b) => b.at - a.at),
    edits_more: morePages(row.userContentEdits, "hasNextPage"),
    renames: changes(row.timelineItems, "createdAt", "actor").sort((a, b) => b.at - a.at),
    renames_more: morePages(row.timelineItems, "hasPreviousPage"),
  };
}

/** つながりの項目の、時刻（`timeKey`）と変えた人（`actorKey`）。時刻のない項目は除く。 */
function changes(value: unknown, timeKey: string, actorKey: string): IssueChange[] {
  return (nodesOf(value) ?? []).flatMap((item) => {
    if (typeof item !== "object" || item === null) return [];
    const at = time((item as Row)[timeKey]);
    return at === null ? [] : [{ at, actor: login((item as Row)[actorKey]) }];
  });
}

/** つながりの `pageInfo` の `key`（取った分の先にまだ項目があるか）。 */
function morePages(value: unknown, key: "hasNextPage" | "hasPreviousPage"): boolean {
  const info = typeof value === "object" && value !== null ? (value as Row).pageInfo : undefined;
  return typeof info === "object" && info !== null && (info as Row)[key] === true;
}

export const bunGh: GhExec = async (args, signal) => {
  const proc = Bun.spawn(["gh", ...args], { stdin: "ignore", stdout: "pipe", stderr: "pipe", signal });
  const [stdout, stderr, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
  return { code, stdout, stderr };
};

type Row = Record<string, unknown>;

/** 一覧のレスポンス。`complete` は、GitHub が返せなかった項目（null）が 1 つもないか。 */
export type Listed<T> = { items: T[]; complete: boolean };

/** 見回りで読んだ issue。`capped` は open な issue を上限で読み止めたか、`closed_whole` は閉じた issue を全部読めたか。 */
type ListedIssues = Listed<WorkIssue> & { capped: boolean; closed_whole: boolean };

/** `issueArgs` の問い合わせのレスポンス。問い合わせなかった側は空。`next` は open な issue の続きのページのカーソル。続きがなければ null。 */
export type IssuesReply = { open: WorkIssue[]; closed: WorkIssue[]; complete: boolean; next: string | null };

/**
 * `issueArgs` の問い合わせのレスポンスを読む。
 * 続きのページがあるのにカーソルがなければ、続きを読めないので、返せなかった項目があったとみなす（`complete` を false に）。
 */
export function parseIssues(stdout: string): IssuesReply {
  const repository = repositoryOf(stdout);
  const none = { rows: [], complete: true };
  const open = repository.open === undefined ? none : list(repository, "open");
  const closed = repository.closed === undefined ? none : list(repository, "closed");
  const info = ((repository.open as Row | undefined)?.pageInfo ?? {}) as Row;
  const more = info.hasNextPage === true;
  const next = more && typeof info.endCursor === "string" ? info.endCursor : null;
  return { open: open.rows.map(toIssue), closed: closed.rows.map(toIssue), complete: open.complete && closed.complete && (!more || next !== null), next };
}

/** 閉じた issue の `stateReason` を読む。完了は `completed`、見送りと重複は `not_planned`。open の issue と、ほかの値（無い・`REOPENED` など）は null。 */
function reasonOf(state: IssueState, value: unknown): IssueReason | null {
  if (state === "open") return null;
  const reason = lower(value);
  if (reason === "completed") return "completed";
  if (reason === "not_planned" || reason === "duplicate") return "not_planned";
  return null;
}

function toIssue(row: Row): WorkIssue {
  const state = lower(row.state) === "open" ? "open" : "closed";
  const closedAt = state === "open" ? null : time(row.closedAt);
  const blockers = blockersOf(row.blockedBy);
  return {
    number: Number(row.number),
    title: String(row.title ?? ""),
    state,
    state_reason: reasonOf(state, row.stateReason),
    url: String(row.url ?? ""),
    assignees: names(row.assignees, "login"),
    labels: names(row.labels, "name"),
    author: login(row.author),
    author_avatar: avatar(row.author),
    created_at: time(row.createdAt),
    updated_at: time(row.updatedAt) ?? 0,
    ...(closedAt === null ? {} : { closed_at: closedAt }),
    ...(blockers.length === 0 ? {} : { blocked_by: blockers }),
    ...editsOf(row),
  };
}

/** `blockedBy { nodes { number state repository { nameWithOwner } } }` の、止めている issue。リポジトリか番号の分からないものは除く。 */
function blockersOf(value: unknown): IssueBlocker[] {
  return (nodesOf(value) ?? []).flatMap((item) => {
    if (typeof item !== "object" || item === null) return [];
    const row = item as Row;
    const repo = ((row.repository ?? {}) as Row).nameWithOwner;
    const number = Number(row.number);
    if (typeof repo !== "string" || repo === "" || !Number.isInteger(number)) return [];
    return [{ repo, number, state: lower(row.state) === "open" ? "open" : "closed" }];
  });
}

/**
 * 持っている issue と、待っている印（`waiting`。issue の URL の小文字。`issue-waits.ts`）を比べる（#1397）。
 * - `add`: open な止めている issue のある open な issue で、まだ印のないもの。印を書く。
 * - `unblocked`: 印のある open な issue で、止めている issue が 1 つ以上あり、すべて閉じたもの。オーナーに知らせる。印は、知らせが届いてから消す（ここでは消さない）。
 * - `drop`: 消す印（止めている issue を外した issue と、閉じた issue の分）。持っている結果にない issue の印は残す。
 */
export function waitChanges(issues: readonly WorkIssue[], waiting: ReadonlySet<string>): { add: WorkIssue[]; unblocked: WorkIssue[]; drop: string[] } {
  const add: WorkIssue[] = [];
  const unblocked: WorkIssue[] = [];
  const drop: string[] = [];
  for (const issue of issues) {
    const url = issue.url.toLowerCase();
    const blockers = issue.blocked_by ?? [];
    const marked = waiting.has(url);
    if (issue.state === "open" && blockers.some((blocker) => blocker.state === "open")) {
      if (!marked) add.push(issue);
    } else if (marked) {
      if (issue.state === "open" && blockers.length > 0) unblocked.push(issue);
      else drop.push(url);
    }
  }
  return { add, unblocked, drop };
}

/** `author { login }` の login。なければ null。 */
function login(value: unknown): string | null {
  const name = typeof value === "object" && value !== null ? (value as Row).login : undefined;
  return typeof name === "string" && name !== "" ? name : null;
}

/** `gh api user` のレスポンスの login。なければ投げる。 */
export function parseViewer(stdout: string): string {
  const name = login(JSON.parse(stdout));
  if (name === null) throw new Error("gh の結果に login がありません");
  return name;
}

/** `author { avatarUrl }` の URL。`AVATAR_ORIGIN` の https の URL でなければ null。 */
function avatar(value: unknown): string | null {
  const url = typeof value === "object" && value !== null ? (value as Row).avatarUrl : undefined;
  return typeof url === "string" && url.startsWith(`${AVATAR_ORIGIN}/`) ? url : null;
}

/** `pullArgs` の問い合わせのレスポンスを読む。 */
export function parsePulls(stdout: string): Listed<WorkPull> & { whole: boolean } {
  const repository = repositoryOf(stdout);
  const { rows, complete } = list(repository, "pullRequests");
  // 続きのページがなければ、リポジトリの PR を全部取れた
  const info = ((repository.pullRequests as Row).pageInfo ?? {}) as Row;
  return { items: rows.map(toPull), complete, whole: info.hasNextPage !== true };
}

/**
 * `diffArgs` の問い合わせのレスポンスを、PR の番号ごとの変化量の元にする。ファイルの一覧を取れなかった PR は入れない。
 * ファイルが `FILES_LIMIT` を超える PR は、変化量を分けないので、ファイルを持たない。
 */
export function parseDiffs(stdout: string): Map<number, PullLines> {
  const diffs = new Map<number, PullLines>();
  for (const row of numberedRows(stdout)) {
    const page = filePage(row.files);
    if (Number(row.changedFiles) > FILES_LIMIT) diffs.set(Number(row.number), linesOf(row, []));
    // 一部のファイルが欠けた数は、正しい数に見えてしまうので出さない
    else if (page && page.files.length === Number(row.changedFiles)) diffs.set(Number(row.number), linesOf(row, page.files));
  }
  return diffs;
}

/** `closedArgs` の問い合わせのレスポンスの PR。`next` はファイルの一覧の続きのカーソル（なければ null）。ファイルの一覧を取れなかった PR は入れない。 */
export function parseClosed(stdout: string): Array<ClosedRecord & { next: string | null }> {
  return numberedRows(stdout).flatMap((row) => {
    const page = filePage(row.files);
    return page ? [{ pull: toPull(row), lines: linesOf(row, page.files), next: page.next }] : [];
  });
}

/** 番号を指して引いた PR（`numbersArgs`）か issue（`closedIssueArgs`）。見つからないものは null で届くので除く。 */
function numberedRows(stdout: string): Row[] {
  return Object.values(repositoryOf(stdout)).filter((node): node is Row => typeof node === "object" && node !== null);
}

function linesOf(row: Row, files: FileLines[]): PullLines {
  return { changed_files: Number(row.changedFiles), added: Number(row.additions ?? 0), removed: Number(row.deletions ?? 0), files };
}

/** PR のファイルの一覧の 1 ページ。返せなかった項目があるか、続きがあるのにカーソルがなければ null。 */
function filePage(value: unknown): { files: FileLines[]; next: string | null } | null {
  const nodes = nodesOf(value);
  if (!nodes || nodes.includes(null)) return null;
  const more = morePages(value, "hasNextPage");
  const cursor = more ? ((value as Row).pageInfo as Row).endCursor : null;
  if (more && typeof cursor !== "string") return null;
  const files = (nodes as Row[]).map((file): FileLines => ({ path: String(file.path), added: Number(file.additions), removed: Number(file.deletions) }));
  return { files, next: cursor as string | null };
}

/** PR のファイルの一覧の続き（`FILES_QUERY`）のレスポンスを読む。欠けていれば投げる。 */
function parseFiles(stdout: string): { files: FileLines[]; next: string | null } {
  const page = filePage((repositoryOf(stdout).pullRequest as Row | null | undefined)?.files);
  if (!page) throw new Error("gh の結果に PR のファイルの一覧がそろっていません");
  return page;
}

/**
 * レビューの 1 件（`reviewsArgs` の 1 ページの中）。`id` は GraphQL の id、`account` は書いたアカウント、`review` はレビュー全体へのコメント（空なら null）、
 * `approval` は本文のない Approve のときのそのレビュー（ほかは null）、`next` は行ごとの指摘の続きのカーソル（なければ null）。
 */
type ReviewNode = { id: string; account: string | null; review: PullReviewItem | null; approval: PullApproval | null; comments: PullReviewItem[]; next: string | null };

/** 行ごとの指摘の続きを読む `next` を持つ 1 ページ。 */
type ReviewCommentPage = { comments: PullReviewItem[]; next: string | null };

/** `reviewsArgs` の問い合わせのレスポンスを読む。PR がないか、返せなかった項目があれば投げる。書きかけ（PENDING）のレビューは除く。 */
export function parseReviews(stdout: string): { author: string | null; reviews: ReviewNode[]; next: string | null } {
  const pull = repositoryOf(stdout).pullRequest;
  if (typeof pull !== "object" || pull === null) throw new Error("gh の結果に PR がありません");
  const connection = (pull as Row).reviews;
  const nodes = nodesOf(connection);
  if (!nodes || nodes.includes(null)) throw new Error("gh の結果に PR のレビューがそろっていません");
  const reviews = (nodes as Row[]).flatMap((node): ReviewNode[] => {
    if (lower(node.state) === "pending") return [];
    if (typeof node.id !== "string" || typeof node.url !== "string") throw new Error("gh の結果のレビューに id か URL がありません");
    const account = login(node.author);
    const body = typeof node.body === "string" ? node.body.trim() : "";
    const page = commentPage(node.comments, account);
    const approval = body === "" && lower(node.state) === "approved" ? { url: node.url, account } : null;
    return [{ id: node.id, account, review: body === "" ? null : { url: node.url, account, body, path: null, line: null }, approval, ...page }];
  });
  return { author: login((pull as Row).author), reviews, next: nextCursor(connection) };
}

/** `reviewCommentsArgs` の問い合わせのレスポンスを読む。`account` はレビューを書いたアカウント。欠けていれば投げる。 */
function parseReviewComments(stdout: string, account: string | null): ReviewCommentPage {
  const parsed = JSON.parse(stdout) as { data?: { node?: Row | null }; errors?: Array<{ message?: string }> } | null;
  const node = parsed?.data?.node;
  if (typeof node !== "object" || node === null) throw new Error(parsed?.errors?.map((error) => error.message).join("; ") || "gh の結果にレビューがありません");
  return commentPage(node.comments, account);
}

/** 行ごとの指摘の 1 ページ。返事（ほかの指摘への返信）と空の指摘は除く。返せなかった項目があれば投げる。 */
function commentPage(value: unknown, account: string | null): ReviewCommentPage {
  const nodes = nodesOf(value);
  if (!nodes || nodes.includes(null)) throw new Error("gh の結果にレビューの行ごとの指摘がそろっていません");
  const comments = (nodes as Row[]).flatMap((node): PullReviewItem[] => {
    const body = typeof node.body === "string" ? node.body.trim() : "";
    if (body === "" || (typeof node.replyTo === "object" && node.replyTo !== null)) return [];
    if (typeof node.url !== "string") throw new Error("gh の結果の行ごとの指摘に URL がありません");
    const line = Number.isInteger(node.line) ? (node.line as number) : Number.isInteger(node.originalLine) ? (node.originalLine as number) : null;
    return [{ url: node.url, account, body, path: typeof node.path === "string" && node.path !== "" ? node.path : null, line }];
  });
  return { comments, next: nextCursor(value) };
}

/** つながりの続きのカーソル。続きがなければ null。続きがあるのにカーソルがなければ投げる。 */
function nextCursor(value: unknown): string | null {
  if (!morePages(value, "hasNextPage")) return null;
  const cursor = ((value as Row).pageInfo as Row).endCursor;
  if (typeof cursor !== "string") throw new Error("gh の結果に続きのカーソルがありません");
  return cursor;
}

/** `closedIssueArgs` の問い合わせのレスポンスを読む。open な issue は null にする。 */
function parseClosedIssues(stdout: string): Map<number, ClosedIssue | null> {
  return new Map(
    numberedRows(stdout).map((row) => {
      const { number, title, state, state_reason, closed_at } = toIssue(row);
      return [number, state === "open" ? null : { number, title, state_reason, closed_at: closed_at ?? null }];
    }),
  );
}

/** `markArgs`（`field` が `issues` なら `issueMarkArgs`）の問い合わせのレスポンスを読む。続きがあるのにカーソルがなければ、`complete` を false にする。 */
export function parseMarks(stdout: string, field: "pullRequests" | "issues" = "pullRequests"): Listed<ClosedMark> & { next: string | null } {
  const repository = repositoryOf(stdout);
  const { rows, complete } = list(repository, field);
  const more = morePages(repository[field], "hasNextPage");
  const cursor = more ? ((repository[field] as Row).pageInfo as Row).endCursor : null;
  const next = typeof cursor === "string" ? cursor : null;
  const items = rows.map((row) => toMark(field === "issues" ? toIssue(row) : toPull(row)));
  return { items, complete: complete && (!more || next !== null), next };
}

function toMark({ number, state, updated_at, closed_at }: WorkIssue | WorkPull): ClosedMark {
  return { number, state, updated_at, closed_at: closed_at ?? null };
}

/**
 * `viewArgs(repo, target)` の問い合わせのレスポンスを読む。番号で引いたときはその PR、ブランチで引いたときは `pickBranchPull` で選んだ PR。
 * 見つからなければ null。
 */
export function parseView(stdout: string, target: number | string): WorkPull | null {
  const repository = repositoryOf(stdout);
  if (typeof target === "string") return pickBranchPull(list(repository, "pullRequests").rows.map(toPull), target);
  const node = repository.pullRequest;
  return typeof node === "object" && node !== null && Number.isInteger((node as Row).number) ? toPull(node as Row) : null;
}

/** `gh pr merge <branch>` がマージする PR: そのブランチの、このリポジトリから出た open な PR のうち、作ったのが新しいもの。なければ null。 */
export function pickBranchPull(pulls: WorkPull[], branch: string): WorkPull | null {
  const candidates = pulls.filter((pull) => pull.branch === branch && pull.state === "open" && !pull.cross_repository);
  return candidates.sort((a, b) => b.created_at - a.created_at)[0] ?? null;
}

/**
 * 時刻 `at` の記録のブランチを結ぶ PR（#724）: そのブランチの、このリポジトリから出た PR のうち、open なものを先に、作ったのが新しいもの。なければ null。
 * 閉じた PR も対象にするが、閉じた時刻（`closed_at`）より後の記録は結ばない（同じブランチで出し直したら、新しい PR に結ぶ）。
 * デフォルトブランチから出た PR（`default_head`）は結ばない（デフォルトブランチの記録がすべて結んでしまう）。
 */
export function branchLinkPull(pulls: Iterable<WorkPull>, branch: string, at: number): WorkPull | null {
  let found: WorkPull | null = null;
  for (const pull of pulls) {
    if (pull.branch !== branch || !branchLinkable(pull)) continue;
    if (pull.state !== "open" && (pull.closed_at === null || at > pull.closed_at)) continue;
    if (found === null) found = pull;
    else if ((pull.state === "open") !== (found.state === "open")) found = pull.state === "open" ? pull : found;
    else if (pull.created_at > found.created_at || (pull.created_at === found.created_at && pull.number > found.number)) found = pull;
  }
  return found;
}

/** ブランチで記録を結べる PR か（#724）: このリポジトリから、デフォルトブランチ以外のブランチで出したもの。 */
export function branchLinkable(pull: WorkPull): boolean {
  return pull.branch !== "" && !pull.cross_repository && pull.default_head !== true;
}

function toPull(row: Row): WorkPull {
  const state = lower(row.state);
  const base = nonDefaultBase(row);
  const author = login(row.author);
  return {
    number: Number(row.number),
    title: String(row.title ?? ""),
    state: state === "open" ? "open" : state === "merged" ? "merged" : "closed",
    url: String(row.url ?? ""),
    branch: String(row.headRefName ?? ""),
    closes: base === null ? closing(row.closingIssuesReferences) : withBodyCloses(closing(row.closingIssuesReferences), row),
    cross_repository: row.isCrossRepository === true,
    created_at: time(row.createdAt) ?? 0,
    updated_at: time(row.updatedAt) ?? 0,
    merged_at: time(row.mergedAt),
    closed_at: state === "open" ? null : (time(row.closedAt) ?? time(row.mergedAt)),
    ...(base === null ? {} : { non_default_base: base }),
    ...(typeof row.baseRefName === "string" && row.baseRefName !== "" ? { base: row.baseRefName } : {}),
    ...(defaultHead(row) ? { default_head: true as const } : {}),
    ...(author === null ? {} : { author }),
    ...(row.isDraft === true ? { draft: true as const } : {}),
    ...(typeof row.headRefOid === "string" && row.headRefOid !== "" ? { head: row.headRefOid } : {}),
  };
}

/** graphql のレスポンスの `data.repository`。なければ `errors` を投げる。 */
function repositoryOf(stdout: string): Row {
  const parsed = JSON.parse(stdout) as { data?: { repository?: unknown }; errors?: Array<{ message?: string }> } | null;
  const repository = parsed?.data?.repository;
  if (typeof repository === "object" && repository !== null) return repository as Row;
  throw new Error(parsed?.errors?.map((error) => error.message).join("; ") || "gh の結果にリポジトリがありません");
}

/** つながり（`{ nodes: [...] }`）の `nodes`。なければ null。返せなかった項目は null で届く。 */
function nodesOf(value: unknown): unknown[] | null {
  const nodes = typeof value === "object" && value !== null ? (value as Row).nodes : undefined;
  return Array.isArray(nodes) ? nodes : null;
}

/** 一覧（`repository.<field>`）の項目。返せなかった項目は除き、`complete` を false にする。一覧がなければ投げる。 */
function list(repository: Row, field: string): { rows: Row[]; complete: boolean } {
  const nodes = nodesOf(repository[field]);
  if (!nodes) throw new Error(`gh の結果に ${field} がありません`);
  const rows = nodes.filter((row): row is Row => typeof row === "object" && row !== null && Number.isInteger((row as Row).number));
  return { rows, complete: !nodes.includes(null) };
}

function lower(value: unknown): string {
  return typeof value === "string" ? value.toLowerCase() : "";
}

function names(value: unknown, key: string): string[] {
  return (nodesOf(value) ?? []).flatMap((item) => (typeof item === "object" && item !== null && typeof (item as Row)[key] === "string" ? [(item as Row)[key] as string] : []));
}

function time(value: unknown): number | null {
  if (typeof value !== "string" || !value) return null;
  const at = Date.parse(value);
  return Number.isNaN(at) ? null : at;
}

function closing(value: unknown): WorkPull["closes"] {
  return (nodesOf(value) ?? []).flatMap((item) => {
    if (typeof item !== "object" || item === null) return [];
    const ref = item as Row;
    const number = Number(ref.number);
    if (!Number.isInteger(number)) return [];
    const repository = (ref.repository ?? {}) as Row;
    const owner = ((repository.owner ?? {}) as Row).login;
    const fromUrl = typeof ref.url === "string" ? /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/issues\/\d+/.exec(ref.url)?.[1] : undefined;
    const repo = typeof owner === "string" && typeof repository.name === "string" ? `${owner}/${repository.name}` : fromUrl ?? "";
    const url = typeof ref.url === "string" ? ref.url : `https://github.com/${repo}/issues/${number}`;
    return [{ repo, number, url }];
  });
}

/** 本文の閉じる言葉と、その後の参照（`#n`・`owner/repo#n`・issue の URL）。GitHub と同じく大文字と小文字を区別せず、言葉の後に「:」を置いてもよい。 */
const CLOSING_KEYWORD = /(?<![\w-])(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?):?[ \t]+(?:https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/issues\/(\d+)|(?:([\w.-]+\/[\w.-]+))?#(\d+))(?![\w-])/gi;

/**
 * PR の本文の閉じる言葉が閉じる issue。`repo` は `#n` のときの PR のリポジトリ（`owner/repo`）。
 * コードブロック・インラインのコード・HTML のコメントの中は読まない。
 */
export function bodyCloses(body: string, repo: string): WorkPull["closes"] {
  const text = body.replace(/```[\s\S]*?(?:```|$)/g, " ").replace(/~~~[\s\S]*?(?:~~~|$)/g, " ").replace(/`[^`\n]*`/g, " ").replace(/<!--[\s\S]*?(?:-->|$)/g, " ");
  const found: WorkPull["closes"] = [];
  for (const match of text.matchAll(CLOSING_KEYWORD)) {
    const target = match[1] ?? match[3] ?? repo;
    const number = Number(match[2] ?? match[4]);
    if (target === "" || !Number.isInteger(number) || number <= 0) continue;
    found.push({ repo: target, number, url: `https://github.com/${target}/issues/${number}` });
  }
  return found;
}

/** PR の向き先（`baseRefName`）がリポジトリのデフォルトブランチ以外なら、その向き先。デフォルトブランチに向いているか、向き先かデフォルトブランチが分からなければ null。 */
function nonDefaultBase(row: Row): string | null {
  const base = row.baseRefName;
  const defaultBranch = ((((row.baseRepository ?? {}) as Row).defaultBranchRef ?? {}) as Row).name;
  if (typeof base !== "string" || base === "" || typeof defaultBranch !== "string" || defaultBranch === "" || base === defaultBranch) return null;
  return base;
}

/** PR を出したブランチ（`headRefName`）が、向き先のリポジトリのデフォルトブランチか。fork から出た PR と、分からないときは false。 */
function defaultHead(row: Row): boolean {
  const defaultBranch = ((((row.baseRepository ?? {}) as Row).defaultBranchRef ?? {}) as Row).name;
  return row.isCrossRepository !== true && typeof defaultBranch === "string" && defaultBranch !== "" && row.headRefName === defaultBranch;
}

/**
 * 向き先がデフォルトブランチ以外の PR（`nonDefaultBase`）は、GitHub が `closingIssuesReferences` を空にするので、本文の閉じる言葉で閉じる issue を足す。
 * 同じ issue（リポジトリは大文字と小文字を区別しない）は 1 つにまとめる。
 */
function withBodyCloses(closes: WorkPull["closes"], row: Row): WorkPull["closes"] {
  const repository = (row.baseRepository ?? {}) as Row;
  if (typeof row.body !== "string") return closes;
  const fromUrl = typeof row.url === "string" ? /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/pull\/\d+/.exec(row.url)?.[1] : undefined;
  const repo = typeof repository.nameWithOwner === "string" && repository.nameWithOwner !== "" ? repository.nameWithOwner : (fromUrl ?? "");
  const merged = [...closes];
  for (const issue of bodyCloses(row.body, repo)) {
    if (!merged.some((known) => known.number === issue.number && known.repo.toLowerCase() === issue.repo.toLowerCase())) merged.push(issue);
  }
  return merged;
}

/** 持っている結果。問い合わせと、前の結果との比べを受け持つ。 */
export class Work {
  private readonly byRepo = new Map<string, RepoWork>();
  private readonly revs = new Map<string, number>();
  /** 問い合わせの `label` ごとの、読めない・一部が欠けた状態。errors なしで読めたら消す。 */
  private readonly failing = new Map<string, FailureState>();
  /** 閉じた PR を取って `closed` に残す。 */
  private readonly sync: ClosedSync<ClosedRecord>;
  /** 閉じた issue を取って `closedIssues` に残す。 */
  private readonly issueSync: ClosedSync<ClosedIssue>;
  /** リポジトリごとの、`readDiffs` で読んだ open な PR の変化量の元（PR の番号ごと）。 */
  private readonly diffs = new Map<string, ReadonlyMap<number, PullLines>>();
  /** リポジトリごとの、一番新しい `readDiffs` のしるし。前の読みが後から終わっても使わない。 */
  private readonly diffTurns = new Map<string, symbol>();
  private readonly listeners: Array<(repo: string) => void> = [];
  /** den を動かしている GitHub のアカウント（`gh api user` の login）。den 全体で 1 つ。まだ取れていなければ null。 */
  private viewerLogin: string | null = null;
  /** 走っている `lookupViewer` の読み。 */
  private viewerRun: Promise<boolean> | null = null;

  /** `closed` は閉じた PR の表、`closedIssues` は閉じた issue の表。渡さなければメモリに持つ。`closedPause` は過去の閉じた PR と issue を 1 回取るごとに空ける間。 */
  constructor(
    private readonly gh: GhExec = bunGh,
    private readonly now: () => number = Date.now,
    private readonly closed: ClosedPulls = new ClosedPulls(new Database(":memory:", { strict: true })),
    closedPause?: number,
    private readonly closedIssues: ClosedIssues = new ClosedIssues(new Database(":memory:", { strict: true })),
  ) {
    const source = { list: (repo: string, cursor: string | null) => this.listMarks(repo, cursor), read: (repo: string, numbers: readonly number[]) => this.readClosed(repo, numbers) };
    this.sync = new ClosedSync(closed, source, (repo) => this.touch(repo), now, closedPause);
    const issueSource = { list: (repo: string, cursor: string | null) => this.listIssueMarks(repo, cursor), read: (repo: string, numbers: readonly number[]) => this.readClosedIssues(repo, numbers) };
    this.issueSync = new ClosedSync(closedIssues, issueSource, (repo) => this.touch(repo), now, closedPause);
  }

  /** 持っている結果。まだ問い合わせていなければ null。`repo` は `owner/repo`。 */
  get(repo: string): RepoWork | null {
    return this.byRepo.get(key(repo)) ?? null;
  }

  /** den を動かしている GitHub のアカウント。まだ取れていなければ null。 */
  viewer(): string | null {
    return this.viewerLogin;
  }

  /**
   * den を動かしている GitHub のアカウントを `gh api user` で取る。取れていれば問い合わせない。読みが走っていれば、それを待つ。
   * このときに初めて取れたら true。取れなければ false で、次に呼んだときにやり直す。
   */
  lookupViewer(): Promise<boolean> {
    if (this.viewerLogin !== null) return Promise.resolve(false);
    this.viewerRun ??= this.query("gh api user", ["api", "user"], parseViewer)
      .then((login) => {
        if (login === null || this.viewerLogin !== null) return false;
        this.viewerLogin = login;
        return true;
      })
      .finally(() => {
        this.viewerRun = null;
      });
    return this.viewerRun;
  }

  /** 持っている結果のリビジョン。問い合わせて issue か PR が変わるたびと、`touch` で 1 ずつ増える。まだ持っていなければ 0。den を起動し直したら 0 から。 */
  rev(repo: string): number {
    return this.revs.get(key(repo)) ?? 0;
  }

  /**
   * 1 リポジトリの issue と PR を 1 回ずつ問い合わせ、結果を持ち替える。失敗した側は前の結果を持ち続ける。
   * 前の結果で open だった PR が、マージされたか閉じられたら返す。新しく open で現れた PR と、open のまま head が変わった PR も返す（`PullChange`）。前の結果がなければ（起動直後）返さない。
   * `settle` は、結果を持ち替えた後、リビジョンを上げて知らせる前に呼ぶ。持っている結果の外でコンソールに返す内容を変えたら true を返す（リビジョンを上げる）。
   * `settle` には、この回に GitHub から取得できた PR を渡す（取得が欠けたときに持ち続ける前の PR は含めない。PR を取得できなければ null）。
   */
  async poll(repo: string, settle: (fetched: readonly WorkPull[] | null) => boolean = () => false): Promise<PullChange[]> {
    const incomplete = (listed: Listed<unknown>) => !listed.complete;
    const [issuesListed, pullsListed] = await Promise.all([
      this.listIssues(repo),
      this.query(`gh api graphql pullRequests ${repo}`, pullArgs(repo), parsePulls, undefined, incomplete),
    ]);
    const before = this.get(repo);
    const at = this.now();
    const next: RepoWork = before ? { ...before } : { issues: [], pulls: [], issues_at: null, pulls_at: null, issues_capped: false };
    if (issuesListed) {
      const issues = mergeIssues(next.issues, issuesListed);
      Object.assign(next, { issues: issues.kept, issues_at: at, issues_capped: issuesListed.capped || issues.capped });
    }
    let changes: PullChange[] = [];
    if (pullsListed) {
      const pulls = merge(next.pulls, pullsListed, WORK_LIMIT);
      if (before?.pulls_at != null) changes = changed(repo, before.pulls, pulls, before.pulls_at);
      Object.assign(next, { pulls, pulls_at: at });
    }
    this.byRepo.set(key(repo), next);
    if (pullsListed) {
      try {
        this.sync.observe(repo, pullsListed.items, pullsListed.complete, pullsListed.whole);
      } catch (error) {
        console.error(`work: ${repo}: 残した閉じた PR を読めません:`, error);
      }
    }
    if (issuesListed) {
      try {
        this.observeIssues(repo, issuesListed);
      } catch (error) {
        console.error(`work: ${repo}: 残した閉じた issue を読めません:`, error);
      }
    }
    const differs = (side: "issues" | "pulls") => next[`${side}_at`] !== null && (before?.[`${side}_at`] == null || JSON.stringify(before[side]) !== JSON.stringify(next[side]));
    const settled = settle(pullsListed ? pullsListed.items : null);
    if (differs("issues") || differs("pulls") || settled) this.touch(repo);
    return changes;
  }

  /** 見回りで読んだ issue を、閉じた issue の取得に渡す。open な issue を上限で読み止めたら、開き直された issue を見落とさないよう、足りない一覧として渡す。 */
  private observeIssues(repo: string, { items, complete, capped, closed_whole }: ListedIssues): void {
    const closed = items.filter((issue) => issue.state === "closed");
    const open = items.filter((issue) => issue.state === "open");
    this.closedIssues.refresh(repo, closed);
    this.issueSync.observe(repo, closed.map(toMark), complete && !capped, closed_whole, open.map(toMark));
  }

  /**
   * PR の変化量（#1133）。open なら `readDiffs` で読んだ分、マージされていれば残した閉じた PR から出す（open の間に読んだ分は、マージの直前の push で古くなりうるので使わない）。なければ null。
   * `excludedDirs` はリポジトリの対象外フォルダ（`Repo.excludedDirs`）。読むたびに数えるので、変えたらすぐ効く。
   */
  diff(repo: string, number: number, state: "open" | "merged", excludedDirs: readonly string[] = []): DiffSize | null {
    if (state === "merged") return this.closed.diff(repo, number, excludedDirs);
    const lines = this.diffs.get(key(repo))?.get(number);
    return lines ? diffSize(lines, () => lines.files, excludedDirs) : null;
  }

  /**
   * open な PR `numbers` の変化量の元を読んで持ち替える。ほかの PR と、読めなかった PR の分は捨てる。変わったらリビジョンを上げる。
   * 読み終えるまでは前の分を持っておく（見回りのたびにコンソールの数が消えないように）。
   */
  async readDiffs(repo: string, numbers: readonly number[]): Promise<void> {
    const id = key(repo);
    const turn = Symbol(id);
    this.diffTurns.set(id, turn);
    const before = this.diffs.get(id) ?? new Map<number, PullLines>();
    const read = numbers.length === 0 ? null : await this.query(`gh api graphql pullRequestFiles ${repo}`, diffArgs(repo, numbers), parseDiffs);
    if (this.diffTurns.get(id) !== turn) return;
    const next = new Map(numbers.flatMap((number) => (read?.has(number) ? [[number, read.get(number)!] as const] : [])));
    this.diffs.set(id, next);
    if (JSON.stringify([...before]) !== JSON.stringify([...next])) this.touch(repo);
  }

  /**
   * issue を読む。open な issue は続きのページを `OPEN_ISSUE_LIMIT` 件まで進めて全部、閉じた issue は更新の新しい順に `WORK_LIMIT` 件。
   * 最初のページで閉じた issue も読む。open な issue が 2 ページ以上あれば、読み終えた後に閉じた issue を読み直す（読んでいる間に閉じた issue も入れる）。
   * どれかを読めなければ null。返せなかった項目があれば `complete` を false にする。並びは更新の新しい順。
   * 記録はページごとの `label` で書く（ページごとに読めた・読めないが違っても、同じ記録を繰り返さない）。
   */
  private async listIssues(repo: string): Promise<ListedIssues | null> {
    const incomplete = (value: IssuesReply) => !value.complete;
    const open: WorkIssue[] = [];
    let closed: WorkIssue[] = [];
    let complete = true;
    let capped = false;
    let cursor: string | null = null;
    let page = 1;
    for (;; page++) {
      const label = page === 1 ? `gh api graphql issues ${repo}` : `gh api graphql issues ${repo} page ${page}`;
      const listed: IssuesReply | null = await this.query(label, issueArgs(repo, { cursor, open: true, closed: page === 1 }), parseIssues, undefined, incomplete);
      if (!listed) return null;
      open.push(...listed.open);
      if (page === 1) closed = listed.closed;
      complete &&= listed.complete;
      if (listed.next === null) break;
      if (page === OPEN_ISSUE_PAGES) {
        capped = true;
        break;
      }
      cursor = listed.next;
    }
    if (page > 1) {
      const listed = await this.query(`gh api graphql closedIssues ${repo}`, issueArgs(repo, { cursor: null, open: false, closed: true }), parseIssues, undefined, incomplete);
      if (!listed) return null;
      closed = listed.closed;
      complete &&= listed.complete;
    }
    // 読んでいる間に閉じた issue は、open と閉じたの両方に届きうる。番号ごとに更新の新しいほうを、同じ時刻なら閉じたほうを持つ
    const byNumber = new Map<number, WorkIssue>();
    for (const issue of [...open, ...closed]) {
      const was = byNumber.get(issue.number);
      if (!was || issue.updated_at > was.updated_at || (issue.updated_at === was.updated_at && issue.state === "closed")) byNumber.set(issue.number, issue);
    }
    return { items: [...byNumber.values()].sort((a, b) => b.updated_at - a.updated_at), complete, capped, closed_whole: closed.length < WORK_LIMIT };
  }

  /** リビジョンを 1 つ上げ、変わったことを知らせる。問い合わせの結果が変わったときと、持っている結果の外でコンソールに返す内容が変わったとき（issue の「要検討」）に呼ぶ。 */
  touch(repo: string): void {
    this.revs.set(key(repo), this.rev(repo) + 1);
    for (const listener of this.listeners) listener(repo);
  }

  /** 持っている結果のリビジョンが上がったときに呼ぶ。見回りの後から残した閉じた PR と、読んだ変化量で上がったときも呼ぶ。 */
  onChange(listener: (repo: string) => void): void {
    this.listeners.push(listener);
  }

  /** 残した閉じた PR を、並びで `before` の手前から `limit` 件返す。GitHub には問い合わせない。過去の分を取り終えるまでは、残した分だけを返す。 */
  closedPulls(repo: string, before: ClosedCursor | null = null, limit = CLOSED_SHOWN): ClosedPage {
    return this.closed.page(repo, before, limit);
  }

  /**
   * 残した閉じた issue と、issue のない閉じた PR を合わせて、閉じた時刻の新しい順（同じ時刻なら番号の大きい順）に、並びで `before` の手前から `limit` 件返す。
   * GitHub には問い合わせない。過去の分を取り終えるまでは、残した分だけを返す。
   */
  closedItems(repo: string, before: ClosedCursor | null, limit: number): { items: ClosedItem[]; more: boolean } {
    const issues = this.closedIssues.page(repo, before, limit);
    const pulls = this.closed.page(repo, before, limit, true);
    const closing = this.closed.closing(repo, issues.issues.map((issue) => issue.number));
    const at = (item: ClosedItem): ClosedCursor => (item.kind === "issue" ? { at: item.closed_at!, number: item.number } : { at: item.pull.closed_at!, number: item.pull.number });
    const items = [
      ...issues.issues.map((issue): ClosedItem => ({ kind: "issue", ...issue, pulls: closing.get(issue.number) ?? [] })),
      ...pulls.pulls.map((pull): ClosedItem => ({ kind: "pull", pull })),
    ].sort((a, b) => at(b).at - at(a).at || at(b).number - at(a).number);
    return { items: items.slice(0, limit), more: issues.more || pulls.more || items.length > limit };
  }

  /** 残した閉じた issue を 1 件。なければ null。GitHub には問い合わせない。 */
  closedIssue(repo: string, number: number): ClosedIssue | null {
    return this.closedIssues.find(repo, number);
  }

  /** 残した閉じた PR のうち、番号 `number` の PR と、issue `number` を閉じる PR。GitHub には問い合わせない。 */
  closedRelated(repo: string, number: number): WorkPull[] {
    return this.closed.related(repo, number);
  }

  /** 失敗して間を空けている閉じた PR と issue の取得を、時刻が来ていればやり直す。待たない。 */
  resumeClosed(): void {
    this.sync.resume();
    this.issueSync.resume();
  }

  /** 閉じた PR と issue の取得が落ち着くまで待つ（確かめ用）。 */
  async closedIdle(): Promise<void> {
    await Promise.all([this.sync.idle(), this.issueSync.idle()]);
  }

  /** issue の番号と状態の一覧を 1 ページ読む（`ClosedSource.list`）。 */
  private listIssueMarks(repo: string, cursor: string | null) {
    return withTimeout(CLOSED_TIMEOUT, (signal) => this.query(`gh api graphql issueNumbers ${repo}`, issueMarkArgs(repo, cursor), (stdout) => parseMarks(stdout, "issues"), signal));
  }

  /** 閉じた issue の残す情報を読む（`ClosedSource.read`）。 */
  private readClosedIssues(repo: string, numbers: readonly number[]) {
    return withTimeout(CLOSED_TIMEOUT, (signal) => this.query(`gh api graphql closedIssueDetails ${repo}`, closedIssueArgs(repo, numbers), parseClosedIssues, signal));
  }

  /** PR の番号と状態の一覧を 1 ページ読む（`ClosedSource.list`）。 */
  private listMarks(repo: string, cursor: string | null) {
    return withTimeout(CLOSED_TIMEOUT, (signal) => this.query(`gh api graphql pullRequestNumbers ${repo}`, markArgs(repo, cursor), parseMarks, signal));
  }

  /** 閉じた PR の情報とファイルの全部を読む（`ClosedSource.read`）。ファイルが 1 ページに収まらない PR は、続きのページを読む。 */
  private async readClosed(repo: string, numbers: readonly number[]): Promise<Map<number, ClosedRecord | null> | null> {
    const label = `gh api graphql closedPullRequests ${repo}`;
    const rows = await withTimeout(CLOSED_TIMEOUT, (signal) => this.query(label, closedArgs(repo, numbers), parseClosed, signal));
    if (!rows) return null;
    const read = new Map<number, ClosedRecord | null>();
    for (const { pull, lines, next } of rows) {
      if (pull.state === "open") {
        read.set(pull.number, null);
        continue;
      }
      let cursor = next;
      while (cursor !== null) {
        const args = graphqlArgs(FILES_QUERY, repo, { cursor }, { number: pull.number });
        const page: ReturnType<typeof filePage> = await withTimeout(CLOSED_TIMEOUT, (signal) => this.query(`${label} files`, args, parseFiles, signal));
        if (!page) break;
        lines.files.push(...page.files);
        cursor = page.next;
      }
      if (cursor === null && lines.files.length === Math.min(lines.changed_files, FILES_MAX)) read.set(pull.number, { pull, lines });
    }
    for (const number of numbers) if (!read.has(number)) this.report(`${label} #${number}`, "partial", "PR の情報とファイルがそろいません");
    return read;
  }

  /** 持っている結果（直近の閉じた PR も）の、番号から issue・PR のタイトルへの表。空のタイトルは持たない。GitHub には問い合わせない。 */
  titles(repo: string): Map<number, string> {
    const held = this.get(repo);
    const titles = new Map<number, string>();
    for (const item of [...this.closedPulls(repo).pulls, ...(held?.pulls ?? []), ...(held?.issues ?? [])]) {
      if (item.title !== "") titles.set(item.number, item.title);
    }
    return titles;
  }

  /**
   * PR を 1 件引く。持っている結果にない PR の閉じる issue を調べるのに使う。持っている結果は変えない。
   * `target` は番号かブランチ（そのブランチの open な PR）。見つからない、失敗した、`timeout` ミリ秒を過ぎたら null。
   */
  view(repo: string, target: number | string, timeout = VIEW_TIMEOUT): Promise<WorkPull | null> {
    return withTimeout(timeout, (signal) => this.query(`gh api graphql pullRequest ${repo}`, viewArgs(repo, target), (stdout) => parseView(stdout, target), signal));
  }

  /**
   * 番号で issue を 1 件引き、状態と作られた時刻と編集を返す（持っている結果は変えない）。その番号の issue がなければ状態が `gone`。
   * 失敗したか、`timeout` ミリ秒（渡したときだけ）を過ぎたら null。
   */
  issueState(repo: string, number: number, timeout?: number): Promise<IssueLookup | null> {
    const run = (signal?: AbortSignal) => this.query(`gh api graphql issueOrPullRequest ${repo}`, issueStateArgs(repo, number), parseIssueState, signal);
    return timeout === undefined ? run() : withTimeout(timeout, run);
  }

  /**
   * 番号で issue か PR を 1 件引き、本文まで返す（持っている結果は変えない）。その番号の issue も PR もなければ `gone`。
   * 失敗したか、`timeout` ミリ秒を過ぎたら null。
   */
  issueDetail(repo: string, number: number, timeout = DETAIL_TIMEOUT): Promise<IssueDetail | "gone" | null> {
    return withTimeout(timeout, (signal) => this.query(`gh api graphql issue ${repo}`, issueDetailArgs(repo, number), parseIssueDetail, signal));
  }

  /**
   * PR の GitHub のレビュー（全体へのコメントと行ごとの指摘。書きかけのレビュー、返事、空のものは除く）を全部読む（持っている結果は変えない）。
   * PR の会話欄のコメントは読まない。ない PR か、どこかを読めないか、合わせて `timeout` ミリ秒を過ぎたら null。
   */
  async pullReviews(repo: string, number: number, timeout = DETAIL_TIMEOUT): Promise<PullReviews | null> {
    const until = Date.now() + timeout;
    const read = <T>(label: string, args: string[], parse: (stdout: string) => T) => {
      const left = until - Date.now();
      return left > 0 ? withTimeout(left, (signal) => this.query(label, args, parse, signal)) : Promise.resolve(null);
    };
    let author: string | null = null;
    const items: PullReviewItem[] = [];
    const approvals: PullApproval[] = [];
    let cursor: string | null = null;
    do {
      const page: ReturnType<typeof parseReviews> | null = await read(`gh api graphql pullRequestReviews ${repo}`, reviewsArgs(repo, number, cursor), parseReviews);
      if (!page) return null;
      author = page.author;
      for (const review of page.reviews) {
        if (review.review) items.push(review.review);
        if (review.approval) approvals.push(review.approval);
        items.push(...review.comments);
        for (let next = review.next; next !== null; ) {
          const more: ReviewCommentPage | null = await read(`gh api graphql pullRequestReviewComments ${repo}`, reviewCommentsArgs(review.id, next), (stdout) => parseReviewComments(stdout, review.account));
          if (!more) return null;
          items.push(...more.comments);
          next = more.next;
        }
      }
      cursor = page.next;
    } while (cursor !== null);
    return { author, items, approvals };
  }

  /**
   * 結果を `parse` で読む。読めなければ（`unreadable`）null。
   * `gh api graphql` は errors が 1 つでもあると 0 以外で終わる。そのときも読めれば読んだ結果を使う。0 以外で終わったか、`partial` が真なら一部が欠けた（`partial`）とみなす。
   * 記録は `label`（`gh api graphql issues o/a` のような操作とリポジトリ）を頭に付けて書く。`label` ごとに状態を持ち、状態が変わったときだけ書く。errors なしで読めたら状態を消す。
   */
  private async query<T>(label: string, args: string[], parse: (stdout: string) => T, signal?: AbortSignal, partial?: (value: T) => boolean): Promise<T | null> {
    let result: GhResult;
    try {
      result = await this.gh(args, signal);
    } catch (error) {
      this.report(label, "unreadable", error instanceof Error ? error.message : String(error));
      return null;
    }
    if (signal?.aborted) return null;
    const failure = (result.stderr || result.stdout).trim();
    try {
      const value = parse(result.stdout);
      if (result.code !== 0 || partial?.(value)) this.report(label, "partial", failure || "返せなかった項目があります");
      else this.failing.delete(label);
      return value;
    } catch (error) {
      this.report(label, "unreadable", result.code !== 0 ? failure : error instanceof Error ? error.message : String(error));
      return null;
    }
  }

  private report(label: string, state: FailureState, message: string): void {
    if (this.failing.get(label) !== state) console.error(`${label}: ${message}`);
    this.failing.set(label, state);
  }
}

type FailureState = "unreadable" | "partial";

/** `run` を `timeout` ミリ秒まで待つ。過ぎたら `run` に渡した signal を止め、止めたプロセスが終わるのを待たずに null を返す。 */
export async function withTimeout<T>(timeout: number, run: (signal: AbortSignal) => Promise<T | null>): Promise<T | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeout);
  const late = new Promise<null>((resolve) => controller.signal.addEventListener("abort", () => resolve(null)));
  try {
    return (await Promise.race([run(controller.signal), late])) ?? null;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * 一覧を持ち替える。返せなかった項目がなければ丸ごと持ち替える。
 * あれば、返った項目で前の項目を上書きし、返らなかった前の項目は持ち続ける。並びは更新の新しい順、件数は `limit` まで。
 */
function merge<T extends { number: number; updated_at: number }>(before: T[], listed: Listed<T>, limit: number): T[] {
  if (listed.complete) return listed.items;
  const returned = new Set(listed.items.map((item) => item.number));
  const kept = before.filter((item) => !returned.has(item.number));
  return [...listed.items, ...kept].sort((a, b) => b.updated_at - a.updated_at).slice(0, limit);
}

/**
 * issue の一覧を `merge` で持ち替える（`listed` は更新の新しい順）。並びは更新の新しい順。open な issue は `OPEN_ISSUE_LIMIT` 件まで、閉じた issue は `WORK_LIMIT` 件まで持つ。
 * `capped` は、open な issue を上限で切ったか。
 */
function mergeIssues(before: WorkIssue[], listed: Listed<WorkIssue>): { kept: WorkIssue[]; capped: boolean } {
  const all = merge(before, listed, Infinity);
  const open = all.filter((issue) => issue.state === "open");
  const kept = new Set([...open.slice(0, OPEN_ISSUE_LIMIT), ...all.filter((issue) => issue.state !== "open").slice(0, WORK_LIMIT)]);
  return { kept: all.filter((issue) => kept.has(issue)), capped: open.length > OPEN_ISSUE_LIMIT };
}

/**
 * 前の結果で open だった PR のうち、今の結果で merged か closed のもの。今の結果にない PR は分からないので出さない。
 * 前の結果になく、前の問い合わせ（`since`）の `OPENED_MARGIN` 前より後に作成された open な PR は `opened`、
 * 前の結果でも今の結果でも open で、head のハッシュが両方あって違う PR は `pushed`。
 */
function changed(repo: string, before: WorkPull[], after: WorkPull[], since: number): PullChange[] {
  const previous = new Map(before.map((pull) => [pull.number, pull]));
  return after.flatMap((pull): PullChange[] => {
    const old = previous.get(pull.number);
    if (!old) return pull.state === "open" && pull.created_at >= since - OPENED_MARGIN ? [{ repo, pull, state: "opened", since }] : [];
    if (old.state !== "open") return [];
    if (pull.state !== "open") return [{ repo, pull, state: pull.state, since }];
    return old.head && pull.head && old.head !== pull.head ? [{ repo, pull, state: "pushed", since }] : [];
  });
}

/** GitHub のリポジトリの名前は大文字と小文字を区別しない。 */
function key(repo: string): string {
  return repo.toLowerCase();
}
