/**
 * リポジトリの issue と PR の状態を GitHub に問い合わせて持つ。コンソールの一覧と、マージ権の判定の下地にする。
 * 結果はメモリにだけ持つ。den を起動し直したら、最初の問い合わせからやり直す。
 */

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
} & IssueEdits;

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
};

/** 閉じた PR の並びの位置。閉じた時刻が `at` より前か、同じ時刻で番号が `number` より小さいものが、その手前。 */
export type ClosedCursor = { at: number; number: number };

/** 閉じた PR（マージ済みと、マージせずに閉じたもの）を、閉じた時刻の新しい順に `limit` 件まで。`more` はその先にまだあるか。 */
export type ClosedPage = { pulls: WorkPull[]; more: boolean };

/** 1 リポジトリの持っている結果。`*_at` は最後に問い合わせに成功した時刻。まだなければ null。 */
export type RepoWork = {
  issues: WorkIssue[];
  pulls: WorkPull[];
  issues_at: number | null;
  pulls_at: number | null;
  /** 最後に読めた issue の問い合わせで、open な issue を上限（`OPEN_ISSUE_LIMIT`）で読み止めたか。止めたら、持っていない open な issue がある。 */
  issues_capped: boolean;
  /** 最後の PR の問い合わせで、返せなかった項目がなく、リポジトリの PR を全部取れたか（続きのページがない）。 */
  pulls_whole: boolean;
  /** 最後の PR の問い合わせで、返せなかった項目がなかったか。 */
  pulls_complete: boolean;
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

/** 前の問い合わせで open だった PR が、マージされたか閉じられた。 */
export type PullChange = { repo: string; pull: WorkPull; state: "merged" | "closed" };

/** 1 回の問い合わせの件数の上限。更新の新しい順に取る。 */
export const WORK_LIMIT = 100;

/** `view` を待つ上限。フックは 5 秒で den をあきらめる。 */
const VIEW_TIMEOUT = 3_000;
/** `issueDetail` を待つ上限。過ぎたらコンソールには `github_failed` を返す。 */
const DETAIL_TIMEOUT = 10_000;

/** issue ごとに取るアサインされた人とラベルの上限。 */
const NAMES_LIMIT = 10;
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
  number title state isDraft url headRefName isCrossRepository createdAt updatedAt mergedAt closedAt author { login }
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
fragment issue on Issue { number title state stateReason url author { login avatarUrl(size: ${AVATAR_SIZE}) } createdAt updatedAt ${EDIT_FIELDS} assignees(first: ${NAMES_LIMIT}) { nodes { login } } labels(first: ${NAMES_LIMIT}) { nodes { name } } }`;

const PULL_QUERY = `query($owner: String!, $name: String!, $limit: Int!) {
  repository(owner: $owner, name: $name) {
    pullRequests(first: $limit, orderBy: {field: UPDATED_AT, direction: DESC}, states: [OPEN, CLOSED, MERGED]) { nodes { ...pull } pageInfo { hasNextPage } }
  }
}
${PULL_FRAGMENT}`;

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

/** 番号で issue か PR を 1 件引き、issue なら本文とタイトルと状態などを取る。 */
const ISSUE_DETAIL_QUERY = `query($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) { issueOrPullRequest(number: $number) { __typename ... on Issue { number title body bodyHTML state url author { login } createdAt updatedAt labels(first: ${NAMES_LIMIT}) { nodes { name } } } } }
}`;

/** 検索の語（`$q`）で、閉じた PR を更新の新しい順に 1 ページ取る。`$cursor` を渡すと、その続きから。 */
const CLOSED_PULLS_QUERY = `query($q: String!, $limit: Int!, $cursor: String) {
  search(query: $q, type: ISSUE, first: $limit, after: $cursor) {
    nodes { ... on PullRequest { ...pull } }
    pageInfo { hasNextPage endCursor }
  }
}
${PULL_FRAGMENT}`;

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

/** PR を 1 件取る `gh api graphql` の引数。番号ならその PR、ブランチならそのブランチの open な PR。 */
export function viewArgs(repo: string, target: number | string): string[] {
  return typeof target === "number" ? graphqlArgs(PULL_BY_NUMBER_QUERY, repo, {}, { number: target }) : graphqlArgs(PULL_BY_BRANCH_QUERY, repo, { branch: target }, {});
}

/** 番号で issue か PR を 1 件引く `gh api graphql` の引数。 */
export function issueStateArgs(repo: string, number: number): string[] {
  return graphqlArgs(ISSUE_BY_NUMBER_QUERY, repo, {}, { number });
}

/** 番号で issue を 1 件引き、本文まで取る `gh api graphql` の引数。 */
export function issueDetailArgs(repo: string, number: number): string[] {
  return graphqlArgs(ISSUE_DETAIL_QUERY, repo, {}, { number });
}

/**
 * 番号で引いた issue の内容。`body` は GitHub の Markdown のまま。`body_html` は GitHub が描いた本文の HTML（危ないものは GitHub が取り除いたもの）。`author` は立てた人のアカウント（取れなければ null）。
 * 時刻はエポックからのミリ秒で、取れなければ null。
 */
export type IssueDetail = {
  number: number;
  title: string;
  body: string;
  body_html: string;
  state: IssueState;
  labels: string[];
  author: string | null;
  created_at: number | null;
  updated_at: number | null;
  url: string;
};

/** `issueDetailArgs` の問い合わせのレスポンスを読む。その番号の issue がない（PR か、番号がない・消えた）なら `gone`。ほかの errors は投げる（`parseIssueState` と同じ）。 */
export function parseIssueDetail(stdout: string): IssueDetail | "gone" {
  const node = issueNodeOf(stdout);
  if (node === null) return "gone";
  return {
    number: Number(node.number),
    title: String(node.title ?? ""),
    body: typeof node.body === "string" ? node.body : "",
    body_html: typeof node.bodyHTML === "string" ? node.bodyHTML : "",
    state: lower(node.state) === "open" ? "open" : "closed",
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
  const parsed = JSON.parse(stdout) as { data?: { repository?: { issueOrPullRequest?: unknown } | null }; errors?: Array<{ type?: string; message?: string }> } | null;
  const repository = parsed?.data?.repository;
  const errors = parsed?.errors ?? [];
  // リポジトリがない（NOT_FOUND でも repository が null）か、NOT_FOUND でない errors があれば読めない
  if (typeof repository !== "object" || repository === null || errors.some((error) => error.type !== "NOT_FOUND")) {
    throw new Error(errors.map((error) => error.message).join("; ") || "gh の結果にリポジトリがありません");
  }
  const node = repository.issueOrPullRequest;
  if (typeof node !== "object" || node === null) return null;
  return (node as Row).__typename === "Issue" ? (node as Row) : null;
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

/**
 * 閉じた PR（マージ済みを含む）を更新の新しい順に `limit` 件取る `gh api graphql` の引数。
 * `until` があれば、更新がその時刻（秒に切り上げる）以前のものから。`cursor` があればその続きから。
 */
export function closedPullArgs(repo: string, limit: number, until: number | null, cursor: string | null): string[] {
  const bound = until === null ? "" : ` updated:<=${new Date(Math.ceil(until / 1000) * 1000).toISOString().replace(".000Z", "Z")}`;
  const q = `repo:${repo} is:pr is:closed sort:updated-desc${bound}`;
  const strings = Object.entries({ q, ...(cursor === null ? {} : { cursor }) }).flatMap(([key, value]) => ["-f", `${key}=${value}`]);
  return ["api", "graphql", "-f", `query=${CLOSED_PULLS_QUERY}`, ...strings, "-F", `limit=${limit}`];
}

export const bunGh: GhExec = async (args, signal) => {
  const proc = Bun.spawn(["gh", ...args], { stdin: "ignore", stdout: "pipe", stderr: "pipe", signal });
  const [stdout, stderr, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
  return { code, stdout, stderr };
};

type Row = Record<string, unknown>;

/** 一覧のレスポンス。`complete` は、GitHub が返せなかった項目（null）が 1 つもないか。 */
export type Listed<T> = { items: T[]; complete: boolean };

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
    ...editsOf(row),
  };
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
  };
}

/** `closedPullArgs` の問い合わせのレスポンスを読む。`next` は続きのページのカーソル。続きがなければ null。 */
export function parseClosedPulls(stdout: string): Listed<WorkPull> & { next: string | null } {
  const parsed = JSON.parse(stdout) as { data?: { search?: unknown }; errors?: Array<{ message?: string }> } | null;
  const search = parsed?.data?.search;
  if (typeof search !== "object" || search === null) throw new Error(parsed?.errors?.map((error) => error.message).join("; ") || "gh の結果に search がありません");
  const { rows, complete } = list({ search }, "search");
  const info = ((search as Row).pageInfo ?? {}) as Row;
  const next = info.hasNextPage === true && typeof info.endCursor === "string" ? info.endCursor : null;
  return { items: rows.map(toPull), complete, next };
}

/** 閉じた PR の並び（閉じた時刻の新しい順、同じ時刻なら番号の大きい順）で、a が b より前（新しい）なら負。 */
function closedOrder(a: WorkPull, b: WorkPull): number {
  return (b.closed_at ?? 0) - (a.closed_at ?? 0) || b.number - a.number;
}

/** 閉じた PR が、並びで `before` の手前（古い側）にあるか。`before` がなければ全部。 */
function beforeCursor(pull: WorkPull, before: ClosedCursor | null): boolean {
  if (!before) return true;
  const at = pull.closed_at ?? 0;
  return at < before.at || (at === before.at && pull.number < before.number);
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
  /** リポジトリごとの、閉じた PR を問い合わせて読んだページ（`closedPulls`）と、最後に頼んだ問い合わせ。 */
  private readonly scans = new Map<string, ClosedScan>();
  private readonly closedRuns = new Map<string, Promise<unknown>>();
  /** リポジトリごとの、頼まれてまだ終わっていない閉じた PR の問い合わせの数。 */
  private readonly closedPending = new Map<string, number>();
  /** リポジトリごとの、見回りで読んだ直近の閉じた PR（`refreshRecent`）と、最後に読もうとした時刻。 */
  private readonly recent = new Map<string, { page: ClosedPage | null; tried: number }>();
  /** リポジトリごとの、最後の見回りで切り離した直近の閉じた PR の読み。 */
  private readonly recentRuns = new Map<string, Promise<void>>();
  /** リポジトリごとの、持っている PR の一覧のリビジョン。PR の一覧が変わるたびに増える。閉じた PR の読んだ分を作り直すかに使う。 */
  private readonly pullRevs = new Map<string, number>();
  private readonly listeners: Array<(repo: string) => void> = [];
  /** den を動かしている GitHub のアカウント（`gh api user` の login）。den 全体で 1 つ。まだ取れていなければ null。 */
  private viewerLogin: string | null = null;
  /** 走っている `lookupViewer` の読み。 */
  private viewerRun: Promise<boolean> | null = null;

  constructor(private readonly gh: GhExec = bunGh, private readonly now: () => number = Date.now) {}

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
   * 前の結果で open だった PR が、マージされたか閉じられたら返す。前の結果がなければ（起動直後）返さない。
   * `settle` は、結果を持ち替えた後、リビジョンを上げて知らせる前に呼ぶ。持っている結果の外でコンソールに返す内容を変えたら true を返す（リビジョンを上げる）。
   */
  async poll(repo: string, settle: () => boolean = () => false): Promise<PullChange[]> {
    this.sweepScans();
    const incomplete = (listed: Listed<unknown>) => !listed.complete;
    const [issuesListed, pullsListed] = await Promise.all([
      this.listIssues(repo),
      this.query(`gh api graphql pullRequests ${repo}`, pullArgs(repo), parsePulls, undefined, incomplete),
    ]);
    const before = this.get(repo);
    const at = this.now();
    const next: RepoWork = before ? { ...before } : { issues: [], pulls: [], issues_at: null, pulls_at: null, issues_capped: false, pulls_whole: false, pulls_complete: false };
    if (issuesListed) {
      const issues = mergeIssues(next.issues, issuesListed);
      Object.assign(next, { issues: issues.kept, issues_at: at, issues_capped: issuesListed.capped || issues.capped });
    }
    let changes: PullChange[] = [];
    if (pullsListed) {
      const pulls = merge(next.pulls, pullsListed, WORK_LIMIT);
      if (before?.pulls_at != null) changes = changed(repo, before.pulls, pulls);
      Object.assign(next, { pulls, pulls_at: at, pulls_whole: pullsListed.whole && pullsListed.complete, pulls_complete: pullsListed.complete });
    }
    this.byRepo.set(key(repo), next);
    const differs = (side: "issues" | "pulls") => next[`${side}_at`] !== null && (before?.[`${side}_at`] == null || JSON.stringify(before[side]) !== JSON.stringify(next[side]));
    if (differs("pulls")) this.pullRevs.set(key(repo), (this.pullRevs.get(key(repo)) ?? 0) + 1);
    const settled = settle();
    if (differs("issues") || differs("pulls") || settled) this.touch(repo);
    // 直近の閉じた PR は、この結果と通知を出した後に切り離して読む（読み終えるのを待たず、失敗も poll に響かせない）
    const run = this.refreshRecent(repo).then(
      (changed) => {
        if (changed) this.touch(repo);
      },
      (error) => console.error(`work: ${repo}: ${error instanceof Error ? error.message : String(error)}`),
    );
    this.recentRuns.set(key(repo), run);
    return changes;
  }

  /**
   * issue を読む。open な issue は続きのページを `OPEN_ISSUE_LIMIT` 件まで進めて全部、閉じた issue は更新の新しい順に `WORK_LIMIT` 件。
   * 最初のページで閉じた issue も読む。open な issue が 2 ページ以上あれば、読み終えた後に閉じた issue を読み直す（読んでいる間に閉じた issue も入れる）。
   * どれかを読めなければ null。返せなかった項目があれば `complete` を false にする。並びは更新の新しい順。
   * 記録はページごとの `label` で書く（ページごとに読めた・読めないが違っても、同じ記録を繰り返さない）。
   */
  private async listIssues(repo: string): Promise<(Listed<WorkIssue> & { capped: boolean }) | null> {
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
    return { items: [...byNumber.values()].sort((a, b) => b.updated_at - a.updated_at), complete, capped };
  }

  /** 持っている PR の一覧のリビジョン。 */
  private pullRev(repo: string): number {
    return this.pullRevs.get(key(repo)) ?? 0;
  }

  /** リビジョンを 1 つ上げ、変わったことを知らせる。問い合わせの結果が変わったときと、持っている結果の外でコンソールに返す内容が変わったとき（issue の「要検討」）に呼ぶ。 */
  touch(repo: string): void {
    this.revs.set(key(repo), this.rev(repo) + 1);
    for (const listener of this.listeners) listener(repo);
  }

  /** 持っている結果のリビジョンが上がったときに呼ぶ。見回りの後から読んだ直近の閉じた PR で上がったときも呼ぶ。 */
  onChange(listener: (repo: string) => void): void {
    this.listeners.push(listener);
  }

  /** 最後の見回りで切り離した、直近の閉じた PR の読みが終わるのを待つ（確かめ用）。 */
  async recentSettled(repo: string): Promise<void> {
    await this.recentRuns.get(key(repo));
  }

  /**
   * 直近の閉じた PR（`CLOSED_SHOWN` 件）が持っている結果でそろわなければ、GitHub から読んで持つ（`recentClosed`）。
   * 読むのは見回り（`poll`）のときだけで、前に読もうとしてから `RECENT_RETRY` の間は読まない（失敗したときも）。読んだ分が変わったら true。
   */
  private async refreshRecent(repo: string): Promise<boolean> {
    const id = key(repo);
    if (this.get(repo)?.pulls_at == null || this.heldClosed(repo, null, CLOSED_SHOWN).enough) return false;
    const was = this.recent.get(id);
    if (was && this.now() - was.tried < RECENT_RETRY) return false;
    this.recent.set(id, { page: was?.page ?? null, tried: this.now() });
    const page = await this.closedPulls(repo, null, CLOSED_SHOWN);
    if (!page) return false;
    this.recent.set(id, { page, tried: this.now() });
    return JSON.stringify(page) !== JSON.stringify(was?.page ?? null);
  }

  /**
   * 直近の閉じた PR を `limit` 件まで返す。GitHub には問い合わせない。持っている結果でそろわなければ、見回りで読んだ分（`refreshRecent`）と合わせる。
   * 合わせるとき、持っている結果で open になっている（開き直した）PR は除く。
   */
  recentClosed(repo: string, limit = CLOSED_SHOWN): ClosedPage {
    const held = this.heldClosed(repo, null, limit);
    const cached = this.recent.get(key(repo))?.page;
    if (held.enough || !cached) return { pulls: held.pulls, more: held.more };
    const open = new Set((this.get(repo)?.pulls ?? []).filter((pull) => pull.state === "open").map((pull) => pull.number));
    const both = [...cached.pulls, ...held.pulls].filter((pull) => !open.has(pull.number));
    const merged = closedFrom(new Map(both.map((pull) => [pull.number, pull])).values(), -Infinity, null);
    return { pulls: merged.slice(0, limit), more: merged.length > limit || cached.more };
  }

  /** 持っている結果（見回りで読んだ直近の閉じた PR も）の、番号から issue・PR のタイトルへの表。空のタイトルは持たない。GitHub には問い合わせない。 */
  titles(repo: string): Map<number, string> {
    const held = this.get(repo);
    const titles = new Map<number, string>();
    for (const item of [...(this.recent.get(key(repo))?.page?.pulls ?? []), ...(held?.pulls ?? []), ...(held?.issues ?? [])]) {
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
   * 番号で issue を 1 件引き、本文まで返す（持っている結果は変えない）。その番号の issue がなければ `gone`。
   * 失敗したか、`timeout` ミリ秒を過ぎたら null。
   */
  issueDetail(repo: string, number: number, timeout = DETAIL_TIMEOUT): Promise<IssueDetail | "gone" | null> {
    return withTimeout(timeout, (signal) => this.query(`gh api graphql issue ${repo}`, issueDetailArgs(repo, number), parseIssueDetail, signal));
  }

  /**
   * 持っている結果から、閉じた PR を並びで `before` の手前から `limit` 件返す。GitHub には問い合わせない。
   * 持っている結果は更新の新しい順に `WORK_LIMIT` 件まで。PR は閉じたときに更新されるので、一番古い更新より後に閉じた PR は全部持っている
   * （返せなかった項目があった結果では、そう見なさない）。
   * `enough` は、持っている結果だけで答えられたか（`limit` 件以上あるか、リポジトリの PR を全部持っている）。
   */
  heldClosed(repo: string, before: ClosedCursor | null, limit: number): ClosedPage & { enough: boolean } {
    const seed = this.seed(repo);
    if (!seed) return { pulls: [], more: false, enough: false };
    const found = closedFrom(seed.items.values(), seed.floor, before);
    return { pulls: found.slice(0, limit), more: found.length > limit || !seed.done, enough: seed.done || found.length >= limit };
  }

  /**
   * 閉じた PR を、並びで `before` の手前から `limit` 件返す。持っている結果で足りなければ、GitHub に問い合わせる。
   * 問い合わせは、読んだ所までで一番古い更新（`floor`）以前の閉じた PR を、更新の新しい順に 1 ページ読み、`floor` を下げて繰り返す。
   * 読んだ所までで `floor` より後に閉じた PR を並べる。読んだ分はリポジトリごとに持ち、最後に使ってから `CLOSED_TTL` を過ぎたら捨てる。
   * 見回りで持っている PR の一覧が変わったら、読んだ分を捨てて読み直す。
   * 同じリポジトリの問い合わせは 1 つずつ走らせる。問い合わせに失敗したら null。持っている結果は変えない。
   */
  closedPulls(repo: string, before: ClosedCursor | null, limit: number): Promise<ClosedPage | null> {
    const held = this.heldClosed(repo, before, limit);
    if (held.enough) return Promise.resolve({ pulls: held.pulls, more: held.more });
    const id = key(repo);
    this.closedPending.set(id, (this.closedPending.get(id) ?? 0) + 1);
    const run = (this.closedRuns.get(id) ?? Promise.resolve()).then(() => this.scanClosed(repo, before, limit)).finally(() => {
      const left = (this.closedPending.get(id) ?? 1) - 1;
      if (left > 0) this.closedPending.set(id, left);
      else this.closedPending.delete(id);
    });
    this.closedRuns.set(id, run.catch(() => undefined));
    return run;
  }

  /**
   * 読み終えるか、`limit` 件より多く並ぶまで読む。毎回カーソルを使わず、`floor` 以前を初めから読む（読んでいる間に更新された PR を飛ばさず、検索の件数の上限にも当たらない）。
   * 境の同じ時刻の PR は重ねて届くので、番号でまとめる。1 ページがまるごと同じ時刻で進まなければ、その時刻の 1 秒前から読む。
   * 返せなかった項目のあるページでは `floor` を進めず、読み終えたとも見なさない。そのときは並べられた分を返し、なければ null。
   */
  private async scanClosed(repo: string, before: ClosedCursor | null, limit: number): Promise<ClosedPage | null> {
    const id = key(repo);
    let scan = this.scans.get(id);
    if (!scan || this.now() - scan.used > CLOSED_TTL || scan.rev !== this.pullRev(repo)) {
      this.scans.set(id, (scan = this.seed(repo) ?? { rev: this.pullRev(repo), used: 0, items: new Map(), until: null, floor: Infinity, done: false }));
    }
    scan.used = this.now();
    for (;;) {
      const found = closedFrom(scan.items.values(), scan.floor, before);
      if (found.length > limit || scan.done) return { pulls: found.slice(0, limit), more: found.length > limit || !scan.done };
      const page = await this.query(`gh api graphql closedPullRequests ${repo}`, closedPullArgs(repo, CLOSED_PAGE, scan.until, null), parseClosedPulls);
      scan.used = this.now();
      if (!page) return null;
      const known = scan.items.size;
      for (const pull of page.items) if (pull.state !== "open") scan.items.set(pull.number, pull);
      if (!page.complete) {
        const partial = closedFrom(scan.items.values(), scan.floor, before);
        return partial.length ? { pulls: partial.slice(0, limit), more: true } : null;
      }
      // 続きがないか、1 件も返らなかったページで読み終える
      if (page.next === null || page.items.length === 0) {
        Object.assign(scan, { done: true, floor: -Infinity });
        continue;
      }
      const low = Math.min(...page.items.map((pull) => pull.updated_at));
      const stuck = scan.until !== null && low >= scan.until - 1000 && scan.items.size === known;
      Object.assign(scan, { floor: Math.min(scan.floor, low), until: stuck ? (scan.until as number) - 1000 : low });
    }
  }

  /**
   * 持っている結果（5 分ごとの問い合わせの結果）から作る、閉じた PR の読み始め。まだ持っていなければ null。
   * リポジトリの PR を全部持っていれば読み終えた形にし、ほかは一番古い更新から先を問い合わせる形にする。
   * 返せなかった項目があった結果では、持っている閉じた PR を並べる候補にだけ使い、初めから問い合わせる形にする。
   */
  private seed(repo: string): ClosedScan | null {
    const held = this.get(repo);
    if (!held || held.pulls_at === null) return null;
    const items = new Map(held.pulls.filter((pull) => pull.state !== "open").map((pull) => [pull.number, pull]));
    const base = { rev: this.pullRev(repo), used: this.now(), items };
    if (!held.pulls_complete) return { ...base, until: null, floor: Infinity, done: false };
    if (held.pulls_whole) return { ...base, until: null, floor: -Infinity, done: true };
    const floor = Math.min(...held.pulls.map((pull) => pull.updated_at));
    return { ...base, until: floor, floor, done: false };
  }

  /** 最後に使ってから `CLOSED_TTL` を過ぎた、閉じた PR の読んだ分を捨てる。読んでいる途中のものは残す。 */
  private sweepScans(): void {
    for (const [id, scan] of this.scans) {
      if (this.now() - scan.used <= CLOSED_TTL || this.closedPending.has(id)) continue;
      this.scans.delete(id);
      this.closedRuns.delete(id);
    }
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
async function withTimeout<T>(timeout: number, run: (signal: AbortSignal) => Promise<T | null>): Promise<T | null> {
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
 * 閉じた PR を読んだ所。`rev` は作ったときの持っている PR の一覧のリビジョン（issue だけの変化や、直近の閉じた PR の読みでは変わらない）、`used` は最後に使った時刻、`items` は読んだ閉じた PR（番号ごと）。
 * `until` は次に問い合わせる更新の上限（なければ null で、一番新しいものから）。
 * `floor` は読んだ所までで一番古い更新の時刻で、これより後に閉じた PR は全部読んである。全部読んだら（`done`）-Infinity。
 */
type ClosedScan = { rev: number; used: number; items: Map<number, WorkPull>; until: number | null; floor: number; done: boolean };

/** 閉じた PR の読んだ分を、最後に使ってから持つ長さ。 */
const CLOSED_TTL = 60_000;
/** 直近の閉じた PR の件数（`list_work` が読む位置を指定されないときに返す）。 */
export const CLOSED_SHOWN = 3;
/** 見回りで直近の閉じた PR を読もうとしてから、次に読むまでの間。 */
const RECENT_RETRY = 5 * 60_000;
/** 閉じた PR を問い合わせる 1 ページの件数。 */
const CLOSED_PAGE = 50;

/** 閉じた PR のうち、`floor` より後に閉じ、並びで `before` の手前にあるものを並びの順に。閉じた時刻のない PR は除く。 */
function closedFrom(pulls: Iterable<WorkPull>, floor: number, before: ClosedCursor | null): WorkPull[] {
  return [...pulls].filter((pull) => pull.closed_at !== null && pull.closed_at > floor && beforeCursor(pull, before)).sort(closedOrder);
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

/** 前の結果で open だった PR のうち、今の結果で merged か closed のもの。今の結果にない PR は分からないので出さない。 */
function changed(repo: string, before: WorkPull[], after: WorkPull[]): PullChange[] {
  const open = new Set(before.filter((pull) => pull.state === "open").map((pull) => pull.number));
  return after.flatMap((pull) => (open.has(pull.number) && pull.state !== "open" ? [{ repo, pull, state: pull.state }] : []));
}

/** GitHub のリポジトリの名前は大文字と小文字を区別しない。 */
function key(repo: string): string {
  return repo.toLowerCase();
}
