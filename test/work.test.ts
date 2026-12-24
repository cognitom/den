import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { ClosedIssues } from "../src/state/closed-issues.ts";
import { ClosedPulls } from "../src/state/closed-pulls.ts";
import { bodyCloses, closedArgs, type ClosedCursor, type ClosedItem, type ClosedPage, colleagueOf, diffArgs, issueArgs, issueDetailArgs, issueStateArgs, markArgs, parseDiffs, parseIssueDetail, parseIssues, parseIssueState, parsePulls, parseView, parseViewer, pickBranchPull, pullArgs, viewArgs, withoutEdits, Work } from "../src/state/work.ts";

/** 本文の編集もタイトルの変更もない issue のフィールド。 */
const NO_EDITS = { edits: [], edits_more: false, renames: [], renames_more: false };

/** graphql のレスポンスの形にする。issue は、open なもの（`state` が OPEN）を `open` に、ほかを `closed` に分ける。 */
const reply = (field: "issues" | "pullRequests", nodes: Array<object | null>) =>
  JSON.stringify({ data: { repository: field === "issues" ? issueRepository(nodes) : { [field]: { nodes } } } });
const isOpenNode = (node: object | null) => node === null || (node as { state?: string }).state === "OPEN";
const issueRepository = (nodes: Array<object | null>) => ({ open: { nodes: nodes.filter(isOpenNode) }, closed: { nodes: nodes.filter((node) => !isOpenNode(node)) } });
const isPulls = (args: string[]) => args.some((arg) => arg.includes("pullRequests(first"));
/** 閉じた issue を den.db に残すための問い合わせ（洗い出しか、番号での読み）か。 */
const isClosedIssues = (args: string[]) => args.some((arg) => arg.includes("states: [OPEN, CLOSED]) { nodes { number state updatedAt closedAt }") || /issue\(number: \d+\)/.test(arg));
/** 変化量の問い合わせか。 */
const isDiffs = (args: string[]) => args.some((arg) => arg.includes("changedFiles"));
const queryOf = (args: string[]) => args[args.indexOf("-f") + 1]!;
const pull = (number: number, state = "OPEN", closes: number[] = []) => ({
  number,
  title: `PR ${number}`,
  state,
  url: `https://github.com/o/a/pull/${number}`,
  headRefName: `fix/${number}`,
  closingIssuesReferences: { nodes: closes.map((n) => ({ number: n, url: `https://github.com/o/a/issues/${n}`, repository: { name: "a", owner: { login: "o" } } })) },
  isCrossRepository: false,
  createdAt: "2026-11-05T00:00:00Z",
  updatedAt: "2026-11-06T00:00:00Z",
  mergedAt: null,
});

test("issue と PR の問い合わせは、graphql で件数の上限を付けて取る。issue は open なものをページで、閉じたものを更新の新しい順に取る", () => {
  const issues = issueArgs("example/den");
  expect(issues.slice(0, 3)).toEqual(["api", "graphql", "-f"]);
  // owner と name は -f で文字列のまま渡し、数と真偽は -F で渡す。既定は open な issue の最初のページと閉じた issue
  expect(issues.slice(4)).toEqual(["-f", "owner=example", "-f", "name=den", "-F", "limit=100", "-F", "open=true", "-F", "closed=true"]);
  // 続きのページは open な issue だけ、読み直しは閉じた issue だけ
  expect(issueArgs("example/den", { cursor: "Y3Vyc29y", open: true, closed: false }).slice(4)).toEqual(["-f", "owner=example", "-f", "name=den", "-f", "cursor=Y3Vyc29y", "-F", "limit=100", "-F", "open=true", "-F", "closed=false"]);
  expect(issueArgs("example/den", { cursor: null, open: false, closed: true }).slice(4)).toEqual(["-f", "owner=example", "-f", "name=den", "-F", "limit=100", "-F", "open=false", "-F", "closed=true"]);
  const issueQuery = queryOf(issues);
  expect(issueQuery).toContain("open: issues(first: $limit, after: $cursor, orderBy: {field: CREATED_AT, direction: DESC}, states: [OPEN]) @include(if: $open) { nodes { ...issue } pageInfo { hasNextPage endCursor } }");
  expect(issueQuery).toContain("closed: issues(first: $limit, orderBy: {field: UPDATED_AT, direction: DESC}, states: [CLOSED]) @include(if: $closed)");
  for (const field of ["number", "title", "state", "url", "updatedAt", "assignees(first: 10)", "labels(first: 10)"]) expect(issueQuery).toContain(field);
  const pulls = pullArgs("example/2048", 20);
  expect(pulls.slice(4)).toEqual(["-f", "owner=example", "-f", "name=2048", "-F", "limit=20"]);
  const pullQuery = queryOf(pulls);
  expect(pullQuery).toContain("pullRequests(first: $limit, orderBy: {field: UPDATED_AT, direction: DESC}, states: [OPEN, CLOSED, MERGED])");
  for (const field of ["headRefName", "isCrossRepository", "createdAt", "mergedAt", "closingIssuesReferences(first: 25)"]) expect(pullQuery).toContain(field);
});

test("本文の閉じる言葉は、#n・owner/repo#n・issue の URL を読み、コードとコメントの中は読まない", () => {
  const body = [
    "Closes #1, fixes: #2 and Resolved x/y#3",
    "FIXES https://github.com/x/z/issues/4",
    "closing #5 / prefixes #6 / Closes #7a / Closes PR#8",
    "`Closes #9`",
    "```\nCloses #10\n```",
    "<!-- Closes #11 -->",
  ].join("\n");
  expect(bodyCloses(body, "o/a").map(({ repo, number }) => `${repo}#${number}`)).toEqual(["o/a#1", "o/a#2", "x/y#3", "x/z#4"]);
  expect(bodyCloses("Closes #1", "")).toEqual([]);
  // 言葉と参照の間は空白とタブだけ。改行をまたぐと数えない
  expect(bodyCloses("Closes\t#1\nwe need a fix\n#12 is related\nFixes:\n#13", "o/a").map(({ number }) => number)).toEqual([1]);
  expect(bodyCloses("Closes #1", "o/a")).toEqual([{ repo: "o/a", number: 1, url: "https://github.com/o/a/issues/1" }]);
});

test("デフォルトブランチ以外に向いた PR は、本文の閉じる言葉で閉じる issue を足す", () => {
  const based = (number: number, baseRefName: string, closes: number[], body: string) => ({ ...pull(number, "OPEN", closes), body, baseRefName, baseRepository: { nameWithOwner: "o/a", defaultBranchRef: { name: "main" } } });
  const { items } = parsePulls(reply("pullRequests", [based(1, "feature", [], "Closes #5"), based(2, "main", [], "Closes #5"), based(3, "feature", [5], "Fixes #5\nfixes O/A#5\nFixes #6")]));
  expect(items.map((item) => item.closes.map(({ repo, number }) => `${repo}#${number}`))).toEqual([["o/a#5"], [], ["o/a#5", "o/a#6"]]);
  for (const field of ["body", "baseRefName", "baseRepository { nameWithOwner defaultBranchRef { name } }"]) expect(queryOf(pullArgs("o/a"))).toContain(field);
});

test("PR を 1 件引く問い合わせは、一覧と同じフィールドを、番号ならその PR、ブランチならその open な PR で取る", () => {
  const fragment = (query: string) => query.slice(query.indexOf("fragment pull"));
  const byNumber = viewArgs("o/a", 85);
  expect(byNumber.slice(4)).toEqual(["-f", "owner=o", "-f", "name=a", "-F", "number=85"]);
  expect(queryOf(byNumber)).toContain("pullRequest(number: $number) { ...pull }");
  const byBranch = viewArgs("o/a", "true");
  expect(byBranch.slice(4)).toEqual(["-f", "owner=o", "-f", "name=a", "-f", "branch=true"]);
  expect(queryOf(byBranch)).toContain("pullRequests(headRefName: $branch, states: [OPEN], first: 30, orderBy: {field: CREATED_AT, direction: DESC}) { nodes { ...pull } }");
  expect(fragment(queryOf(byNumber))).toBe(fragment(queryOf(pullArgs("o/a"))));
  expect(fragment(queryOf(byBranch))).toBe(fragment(queryOf(pullArgs("o/a"))));
  // レスポンスを読む
  expect(parseView(JSON.stringify({ data: { repository: { pullRequest: pull(85, "OPEN", [90]) } } }), 85)?.closes.map((ref) => ref.number)).toEqual([90]);
  expect(parseView(reply("pullRequests", [pull(86)]), "fix/86")?.number).toBe(86);
  expect(parseView(reply("pullRequests", []), "fix/86")).toBeNull();
  expect(parseView(JSON.stringify({ data: { repository: { pullRequest: null } }, errors: [{ message: "Could not resolve to a PullRequest" }] }), 85)).toBeNull();
});

test("ブランチで引いた PR は、そのブランチの、このリポジトリから出た open な PR のうち、作ったのが新しいものを選ぶ", () => {
  // fork から同じ名前のブランチで出た PR が一番新しく、同じリポジトリから base 違いの PR が 2 つある。返せなかった項目（null）は捨てる
  const stdout = reply("pullRequests", [
    { ...pull(92, "OPEN", [90]), headRefName: "fix/85", isCrossRepository: true, createdAt: "2026-11-06T03:00:00Z" },
    null,
    { ...pull(85, "OPEN", [90]), headRefName: "fix/85", createdAt: "2026-11-06T01:00:00Z" },
    { ...pull(91), headRefName: "fix/85", createdAt: "2026-11-06T02:00:00Z" },
  ]);
  expect(parseView(stdout, "fix/85")?.number).toBe(91);
  // fork から出た PR しかないか、全部 null なら見つからない
  expect(parseView(reply("pullRequests", [{ ...pull(92, "OPEN", [90]), headRefName: "fix/85", isCrossRepository: true }]), "fix/85")).toBeNull();
  expect(parseView(reply("pullRequests", [null]), "fix/85")).toBeNull();
});

test("pickBranchPull は、ブランチの違うもの、open でないもの、fork から出たものを除く", () => {
  const pulls = parsePulls(reply("pullRequests", [
    { ...pull(1, "MERGED"), headRefName: "b", createdAt: "2026-11-06T05:00:00Z" },
    { ...pull(2), headRefName: "c", createdAt: "2026-11-06T04:00:00Z" },
    { ...pull(3), headRefName: "b", isCrossRepository: true, createdAt: "2026-11-06T03:00:00Z" },
    { ...pull(4), headRefName: "b", createdAt: "2026-11-06T01:00:00Z" },
    { ...pull(5), headRefName: "b", createdAt: "2026-11-06T02:00:00Z" },
  ])).items;
  expect(pickBranchPull(pulls, "b")?.number).toBe(5);
  expect(pickBranchPull(pulls, "d")).toBeNull();
});

test("番号で引いた PR は、fork から出たものでもその PR を返す", () => {
  const found = parseView(JSON.stringify({ data: { repository: { pullRequest: { ...pull(92, "OPEN", [90]), isCrossRepository: true } } } }), 92);
  expect(found?.number).toBe(92);
  expect(found?.cross_repository).toBe(true);
});

test("PR の結果を、状態を小文字に、閉じる issue を owner/repo と番号にして持つ", () => {
  const stdout = reply("pullRequests", [
    {
      number: 89,
      title: "t",
      state: "MERGED",
      url: "https://github.com/example/den/pull/89",
      headRefName: "fix/88",
      closingIssuesReferences: {
        nodes: [
          { number: 88, repository: { name: "den", owner: { login: "example" } }, url: "https://github.com/example/den/issues/88" },
          { number: 3, url: "https://github.com/example/dotfiles/issues/3" },
        ],
      },
      isCrossRepository: false,
      createdAt: "2026-11-06T07:00:00Z",
      updatedAt: "2026-11-06T07:31:29Z",
      mergedAt: "2026-11-06T07:31:28Z",
    },
    { number: 90, title: "u", state: "OPEN", url: "https://github.com/example/den/pull/90", headRefName: "fix/53", closingIssuesReferences: { nodes: [] }, isCrossRepository: true, isDraft: true, createdAt: "2026-11-06T07:50:00Z", updatedAt: "2026-11-06T08:00:00Z", mergedAt: null },
  ]);
  expect(parsePulls(stdout).complete).toBe(true);
  expect(parsePulls(stdout).items).toEqual([
    {
      number: 89,
      title: "t",
      state: "merged",
      url: "https://github.com/example/den/pull/89",
      branch: "fix/88",
      closes: [
        { repo: "example/den", number: 88, url: "https://github.com/example/den/issues/88" },
        { repo: "example/dotfiles", number: 3, url: "https://github.com/example/dotfiles/issues/3" },
      ],
      cross_repository: false,
      created_at: Date.parse("2026-11-06T07:00:00Z"),
      updated_at: Date.parse("2026-11-06T07:31:29Z"),
      merged_at: Date.parse("2026-11-06T07:31:28Z"),
      // closedAt がなければ mergedAt
      closed_at: Date.parse("2026-11-06T07:31:28Z"),
    },
    {
      number: 90,
      title: "u",
      state: "open",
      url: "https://github.com/example/den/pull/90",
      branch: "fix/53",
      closes: [],
      cross_repository: true,
      created_at: Date.parse("2026-11-06T07:50:00Z"),
      updated_at: Date.parse("2026-11-06T08:00:00Z"),
      merged_at: null,
      closed_at: null,
      // ドラフトの PR だけ draft を持つ（#725）
      draft: true,
    },
  ]);
});

/** `diffArgs` のレスポンスの形。null は見つからない PR。 */
const sizes = (rows: Array<object | null>) => JSON.stringify({ data: { repository: Object.fromEntries(rows.map((row, i) => [`p${i}`, row])) } });

test("変化量の元は、PR の一覧とは別の問い合わせで、番号を指した PR だけを取る。ファイルが 100 を超える PR は全体の行数だけで、一覧が欠けた PR は入れない", () => {
  const query = queryOf(diffArgs("o/a", [3, 12]));
  expect(query).toContain("{ p3: pullRequest(number: 3) { ...size } p12: pullRequest(number: 12) { ...size } }");
  expect(query).toContain("additions deletions changedFiles files(first: 100) { nodes { path additions deletions }");
  expect(queryOf(pullArgs("o/a"))).not.toContain("files(");
  const file = (path: string, additions: number, deletions: number) => ({ path, additions, deletions });
  const rows = [
    { number: 1, additions: 8, deletions: 1, changedFiles: 2, files: { nodes: [file("src/a.ts", 3, 1), file("test/a.test.ts", 5, 0)] } },
    { number: 2, additions: 1996, deletions: 249, changedFiles: 101, files: { nodes: [file("src/a.ts", 3, 1)] } },
    { number: 3, changedFiles: 2, files: { nodes: [file("src/a.ts", 3, 1), null] } },
    { number: 4, changedFiles: 1, files: null },
    null,
  ];
  expect([...parseDiffs(sizes(rows))]).toEqual([
    [1, { changed_files: 2, added: 8, removed: 1, files: [{ path: "src/a.ts", added: 3, removed: 1 }, { path: "test/a.test.ts", added: 5, removed: 0 }] }],
    [2, { changed_files: 101, added: 1996, removed: 249, files: [] }],
  ]);
});

test("取れたファイルの数が changedFiles と違う PR は、変化量に入れない", () => {
  const nodes = [{ path: "src/a.ts", additions: 3, deletions: 1 }];
  const rows = [{ number: 1, changedFiles: 2, files: { nodes } }, { number: 2, changedFiles: 1, files: { nodes } }];
  expect([...parseDiffs(sizes(rows)).keys()]).toEqual([2]);
});

/** `added` 行を足した、ファイル 1 つの PR（変化量の問い合わせの 1 件）。 */
const sized = (number: number, added: number) => ({ number, changedFiles: 1, files: { nodes: [{ path: "src/a.ts", additions: added, deletions: 0 }] } });

test("変化量は、読み終えるまで前の分を持ち、変わったときだけリビジョンを上げる。失敗したら捨て、前の読みの遅れた結果は使わない", async () => {
  const waiting: Array<(added: number | null) => void> = [];
  const work = new Work((args) => {
    expect(isDiffs(args)).toBe(true);
    return new Promise((resolve) => waiting.push((added) => resolve(added === null ? { code: 1, stdout: "", stderr: "HTTP 502" } : { code: 0, stdout: sizes([sized(1, added)]), stderr: "" })));
  });
  const added = () => {
    const diff = work.diff("O/A", 1, "open");
    return diff && diff.added;
  };
  const read = async (value: number | null) => {
    const run = work.readDiffs("o/a", [1]);
    waiting.at(-1)!(value);
    await run;
  };
  expect(added()).toBeNull();
  await read(3);
  expect([added(), work.rev("o/a")]).toEqual([3, 1]);
  await read(3);
  expect(work.rev("o/a")).toBe(1);
  // 前の読みが後から終わっても、新しい読みの結果を残す
  const late = work.readDiffs("o/a", [1]);
  expect(added()).toBe(3);
  const release = waiting.at(-1)!;
  await read(9);
  release(4);
  await late;
  expect([added(), work.rev("o/a")]).toEqual([9, 2]);
  const original = console.error;
  console.error = () => {};
  try {
    await read(null);
  } finally {
    console.error = original;
  }
  expect([added(), work.rev("o/a")]).toEqual([null, 3]);
  // 対象がなければ問い合わせない
  const asked = waiting.length;
  await work.readDiffs("o/a", []);
  expect(waiting.length).toBe(asked);
});

test("open な PR の変化量は、対象から外れたら捨て、マージされた PR の変化量には使わない。対象外フォルダは読むときに効く（#1135）", async () => {
  const nodes = [{ path: "spec/a.rb", additions: 5, deletions: 0 }, { path: "test/b.rb", additions: 2, deletions: 0 }];
  let asked = 0;
  const work = new Work(async () => {
    asked++;
    // 2 はファイルが 100 を超える PR
    return { code: 0, stdout: sizes([{ number: 1, changedFiles: 2, files: { nodes } }, { number: 2, additions: 9, deletions: 0, changedFiles: 101, files: { nodes } }]), stderr: "" };
  });
  await work.readDiffs("o/a", [1, 2]);
  const excluded = (dirs?: string[]) => {
    const diff = work.diff("o/a", 1, "open", dirs)!;
    return diff.many_files ? null : diff.excluded.added;
  };
  expect([excluded(), excluded(["spec"]), excluded([])]).toEqual([2, 5, 2]);
  expect(work.diff("o/a", 2, "open")).toEqual({ many_files: true, added: 9, removed: 0 });
  expect(work.diff("o/a", 1, "merged")).toBeNull();
  expect(asked).toBe(1);
  await work.readDiffs("o/a", [2]);
  expect(work.diff("o/a", 1, "open")).toBeNull();
});

test("issue の結果は、アサインされた人の login とラベルの名前と、立てた人の login とプロフィール画像と作った時刻を持つ", () => {
  const avatar = "https://avatars.githubusercontent.com/u/1?v=4&s=60";
  const stdout = JSON.stringify({
    data: {
      repository: issueRepository([
        { number: 1, title: "t", state: "CLOSED", url: "u", author: { login: "alice", avatarUrl: avatar }, createdAt: "2026-11-05T00:00:00Z", assignees: { nodes: [{ login: "a" }] }, labels: { nodes: [{ name: "bug" }] }, updatedAt: "2026-11-06T00:00:00Z" },
        // 消えたアカウント（author が null）
        { number: 2, title: "u", state: "CLOSED", url: "v", author: null, assignees: { nodes: [] }, labels: { nodes: [] }, updatedAt: "2026-11-06T00:00:00Z" },
        // ほかの置き場の画像は持たない
        { number: 3, title: "w", state: "CLOSED", url: "w", author: { login: "carol", avatarUrl: "https://example.com/a.png" }, assignees: { nodes: [] }, labels: { nodes: [] }, updatedAt: "2026-11-06T00:00:00Z" },
      ]),
    },
  });
  expect(parseIssues(stdout)).toEqual({
    open: [],
    closed: [
      { number: 1, title: "t", state: "closed", state_reason: null, url: "u", assignees: ["a"], labels: ["bug"], author: "alice", author_avatar: avatar, created_at: Date.parse("2026-11-05T00:00:00Z"), updated_at: Date.parse("2026-11-06T00:00:00Z"), ...NO_EDITS },
      { number: 2, title: "u", state: "closed", state_reason: null, url: "v", assignees: [], labels: [], author: null, author_avatar: null, created_at: null, updated_at: Date.parse("2026-11-06T00:00:00Z"), ...NO_EDITS },
      { number: 3, title: "w", state: "closed", state_reason: null, url: "w", assignees: [], labels: [], author: "carol", author_avatar: null, created_at: null, updated_at: Date.parse("2026-11-06T00:00:00Z"), ...NO_EDITS },
    ],
    complete: true,
    next: null,
  });
  // 問い合わせで作者のプロフィール画像を取る。den を動かしているアカウントは issue の問い合わせでは取らない
  const query = queryOf(issueArgs("o/a"));
  expect(query).toContain("author { login avatarUrl(size: 60) }");
  expect(query).not.toContain("viewer");
});

test("閉じた issue は GitHub の閉じた理由を持つ。完了は completed、見送りと重複は not_planned、ほかと open は null", () => {
  const row = (number: number, state: string, stateReason: string | null) => ({ number, title: "t", state, stateReason, url: "u", assignees: { nodes: [] }, labels: { nodes: [] }, updatedAt: "2026-11-06T00:00:00Z" });
  const stdout = JSON.stringify({
    data: {
      repository: issueRepository([row(1, "CLOSED", "COMPLETED"), row(2, "CLOSED", "NOT_PLANNED"), row(3, "CLOSED", "DUPLICATE"), row(4, "CLOSED", "REOPENED"), row(5, "CLOSED", null)]),
    },
  });
  expect(parseIssues(stdout).closed.map((issue) => issue.state_reason)).toEqual(["completed", "not_planned", "not_planned", null, null]);
  expect(queryOf(issueArgs("o/a"))).toContain("stateReason");
  // 番号で引いたときも
  const one = (state: string, stateReason: string) => JSON.stringify({ data: { repository: { issueOrPullRequest: { __typename: "Issue", title: "t", state, stateReason } } } });
  expect(parseIssueState(one("CLOSED", "NOT_PLANNED")).state_reason).toBe("not_planned");
  expect(parseIssueState(one("OPEN", "REOPENED")).state_reason).toBeNull();
  expect(queryOf(issueStateArgs("o/a", 1))).toContain("stateReason");
});

test("issue の結果は、本文の編集の履歴（最後の編集も足す）とタイトルの変更を、時刻と変えた人で新しい順に持ち、それより古い変更があるかも持つ", () => {
  const at = (text: string) => Date.parse(`2026-11-05T${text}:00Z`);
  const edited = {
    number: 1,
    title: "t",
    state: "OPEN",
    url: "u",
    assignees: { nodes: [] },
    labels: { nodes: [] },
    updatedAt: "2026-11-06T00:00:00Z",
    lastEditedAt: "2026-11-05T11:00:00Z",
    editor: { login: "cognitom-bot" },
    // 履歴は新しい順に届き、一番新しいものが最後の編集より古い（履歴に入っていない最後の編集は足す）。続きのページ（より古い編集）がある
    userContentEdits: { nodes: [{ editedAt: "2026-11-05T10:00:00Z", editor: { login: "mallory" } }, { editedAt: "2026-11-05T07:00:00Z", editor: { login: "alice" } }, null], pageInfo: { hasNextPage: true } },
    timelineItems: { nodes: [{ createdAt: "2026-11-05T08:00:00Z", actor: { login: "alice" } }, { createdAt: "2026-11-05T09:00:00Z", actor: null }, null], pageInfo: { hasPreviousPage: false } },
  };
  const edits = {
    edits: [{ at: at("11:00"), actor: "cognitom-bot" }, { at: at("10:00"), actor: "mallory" }, { at: at("07:00"), actor: "alice" }],
    edits_more: true,
    renames: [{ at: at("09:00"), actor: null }, { at: at("08:00"), actor: "alice" }],
    renames_more: false,
  };
  expect(parseIssues(JSON.stringify({ data: { repository: issueRepository([edited]) } })).open[0]).toMatchObject(edits);
  expect(parseIssueState(JSON.stringify({ data: { repository: { issueOrPullRequest: { __typename: "Issue", ...edited } } } }))).toEqual({ state: "open", state_reason: null, created_at: null, title: "t", author: null, ...edits });
  // 1 件引いた issue は、タイトルと作者も持つ
  expect(parseIssueState(JSON.stringify({ data: { repository: { issueOrPullRequest: { __typename: "Issue", ...edited, author: { login: "cognitom-bot" } } } } }))).toMatchObject({ title: "t", author: "cognitom-bot" });
  expect(queryOf(issueStateArgs("o/a", 1))).toContain("title state stateReason author { login } createdAt");
  // 最後の編集が履歴にあれば重ねない
  const same = { ...edited, lastEditedAt: "2026-11-05T10:00:00Z", editor: { login: "mallory" } };
  expect(parseIssueState(JSON.stringify({ data: { repository: { issueOrPullRequest: { __typename: "Issue", ...same } } } })).edits).toEqual(edits.edits.slice(1));
  // 問い合わせで本文の編集の履歴とタイトルの変更を新しいものから 10 件取る（履歴は新しい順に返るので first、タイムラインは古い順に返るので last）
  for (const args of [issueArgs("o/a"), issueStateArgs("o/a", 1)]) {
    const query = queryOf(args);
    expect(query).toContain("lastEditedAt editor { login }");
    expect(query).toContain("userContentEdits(first: 10) { nodes { editedAt editor { login } } pageInfo { hasNextPage } }");
    expect(query).toContain("timelineItems(last: 10, itemTypes: [RENAMED_TITLE_EVENT]) { nodes { ... on RenamedTitleEvent { createdAt actor { login } } } pageInfo { hasPreviousPage } }");
  }
  // withoutEdits は編集のフィールドだけを除く
  expect(withoutEdits({ number: 1, ...edits })).toEqual({ number: 1 });
});

test("issueDetailArgs は番号で issue か PR を引いて本文まで取り、parseIssueDetail は本文を Markdown のまま返す。ない番号は gone、ほかの errors は投げる", () => {
  const reply = (node: unknown, errors?: object[]) => JSON.stringify({ data: { repository: { issueOrPullRequest: node } }, ...(errors ? { errors } : {}) });
  const args = issueDetailArgs("o/a", 7);
  expect(args).toContain("number=7");
  expect(queryOf(args)).toContain("title body bodyHTML state url author { login } createdAt updatedAt labels(first: 10) { nodes { name } }");
  const body = "## 見出し\r\n\r\n- [ ] やること\n<!-- c -->";
  const html = "<h2>見出し</h2>\n<ul><li>やること</li></ul>";
  const node = { __typename: "Issue", number: 7, title: "t", body, bodyHTML: html, state: "CLOSED", url: "u", author: { login: "x" }, createdAt: "2026-11-05T00:00:00Z", updatedAt: "2026-11-06T00:00:00Z", labels: { nodes: [{ name: "bug" }, null] } };
  expect(parseIssueDetail(reply(node))).toEqual({ number: 7, kind: "issue", title: "t", body, body_html: html, state: "closed", labels: ["bug"], author: "x", created_at: Date.parse("2026-11-05T00:00:00Z"), updated_at: Date.parse("2026-11-06T00:00:00Z"), url: "u" });
  expect(parseIssueDetail(reply({ __typename: "Issue", number: 7, state: "OPEN", author: null }))).toMatchObject({ body: "", body_html: "", title: "", author: null, labels: [], created_at: null, updated_at: null });
  // PR も同じ形で返す。マージした PR は merged、マージせずに閉じた PR は closed
  expect(parseIssueDetail(reply({ ...node, __typename: "PullRequest", state: "MERGED" }))).toMatchObject({ number: 7, kind: "pull", body_html: html, state: "merged" });
  expect(parseIssueDetail(reply({ ...node, __typename: "PullRequest", state: "CLOSED" }))).toMatchObject({ kind: "pull", state: "closed" });
  expect(queryOf(args)).toContain("... on PullRequest { number title body bodyHTML state url");
  expect(parseIssueDetail(reply(null, [{ type: "NOT_FOUND" }]))).toBe("gone");
  expect(() => parseIssueDetail(JSON.stringify({ data: { repository: null }, errors: [{ type: "NOT_FOUND", message: "no repo" }] }))).toThrow("no repo");
  expect(() => parseIssueDetail(reply(null, [{ type: "FORBIDDEN", message: "denied" }]))).toThrow("denied");
});

test("den を動かしているアカウントは gh api user で取り、取れるまで呼ぶたびに取り直す。取れた後は問い合わせない", async () => {
  const calls: string[][] = [];
  let fail = true;
  const work = new Work(async (args) => {
    calls.push(args);
    return fail ? { code: 1, stdout: "", stderr: "HTTP 502" } : { code: 0, stdout: JSON.stringify({ login: "den-bot", id: 1 }), stderr: "" };
  });
  expect(work.viewer()).toBeNull();
  expect(await work.lookupViewer()).toBe(false);
  expect(work.viewer()).toBeNull();
  fail = false;
  // 同時に頼んでも 1 回だけ問い合わせ、同じ読みを待つ
  expect(await Promise.all([work.lookupViewer(), work.lookupViewer()])).toEqual([true, true]);
  expect(work.viewer()).toBe("den-bot");
  expect(await work.lookupViewer()).toBe(false);
  expect(calls).toEqual([["api", "user"], ["api", "user"]]);
  expect(() => parseViewer("{}")).toThrow();
});

test("同僚の issue は、人格が立てたものでなく、作者が den を動かしているアカウントと違うもの", () => {
  const avatar = "https://avatars.githubusercontent.com/u/2?v=4";
  const issue = (author: string | null) => ({ author, author_avatar: author === null ? null : avatar });
  // 同僚
  expect(colleagueOf(issue("colleague"), false, "den-bot")).toEqual({ login: "colleague", avatar_url: avatar });
  expect(colleagueOf({ author: "colleague", author_avatar: null }, false, "den-bot")).toEqual({ login: "colleague", avatar_url: null });
  // 人格が立てた
  expect(colleagueOf(issue("den-bot"), true, "den-bot")).toBeNull();
  expect(colleagueOf(issue("colleague"), true, "den-bot")).toBeNull();
  // 自分（大文字と小文字は区別しない）
  expect(colleagueOf(issue("den-bot"), false, "den-bot")).toBeNull();
  expect(colleagueOf(issue("Den-Bot"), false, "den-bot")).toBeNull();
  // 作者が分からない
  expect(colleagueOf(issue(null), false, "den-bot")).toBeNull();
  // den を動かしているアカウントが分からない
  expect(colleagueOf(issue("colleague"), false, null)).toBeNull();
});

test("issue のレスポンスは、open な issue と閉じた issue を分けて読み、open な issue の続きのカーソルを返す。問い合わせなかった側は空", () => {
  const node = (number: number, state: string) => ({ number, title: `#${number}`, state, url: `u${number}`, updatedAt: "2026-11-06T00:00:00Z" });
  const both = JSON.stringify({ data: { repository: { open: { nodes: [node(2, "OPEN")], pageInfo: { hasNextPage: true, endCursor: "c1" } }, closed: { nodes: [node(1, "CLOSED"), null] } } } });
  expect(parseIssues(both)).toMatchObject({ open: [{ number: 2, state: "open" }], closed: [{ number: 1, state: "closed" }], complete: false, next: "c1" });
  const openOnly = JSON.stringify({ data: { repository: { open: { nodes: [node(3, "OPEN")], pageInfo: { hasNextPage: false, endCursor: "c2" } } } } });
  expect(parseIssues(openOnly)).toMatchObject({ open: [{ number: 3 }], closed: [], complete: true, next: null });
  const closedOnly = JSON.stringify({ data: { repository: { closed: { nodes: [node(4, "CLOSED")] } } } });
  expect(parseIssues(closedOnly)).toMatchObject({ open: [], closed: [{ number: 4 }], complete: true, next: null });
  // 続きがあるのにカーソルがなければ、続きを読めないので欠けたレスポンスとみなす
  const noCursor = JSON.stringify({ data: { repository: { open: { nodes: [node(5, "OPEN")], pageInfo: { hasNextPage: true, endCursor: null } } } } });
  expect(parseIssues(noCursor)).toMatchObject({ open: [{ number: 5 }], complete: false, next: null });
});

type IssueNode = { number: number; title: string; state: string; url: string; updatedAt: string };
const issueAt = (minutes: number) => new Date(Date.parse("2026-11-01T00:00:00Z") + minutes * 60_000).toISOString();
const issueNode = (number: number, state: "OPEN" | "CLOSED", minutes: number): IssueNode => ({ number, title: "", state, url: "", updatedAt: issueAt(minutes) });

/**
 * GitHub の issue を真似る `gh`。open な issue は作った新しい順（番号の大きい順）に 100 件ずつ、カーソルはページの最後の番号（その番号より小さいものから続ける）。
 * 閉じた issue は更新の新しい順に 100 件。
 * 問い合わせごとに `before(args)` を呼んでから答える（読んでいる間に変わる issue を真似る）。issue の問い合わせの引数を `calls` に残す。
 */
function issueGh(issues: IssueNode[], before: (args: string[]) => void = () => {}) {
  const calls: string[][] = [];
  const flag = (args: string[], name: string) => args.includes(`${name}=true`);
  const gh = async (args: string[]) => {
    if (isPulls(args)) return { code: 0, stdout: reply("pullRequests", []), stderr: "" };
    // 閉じた issue を den.db に残す問い合わせは、ここでは見ない
    if (isClosedIssues(args)) return { code: 0, stdout: JSON.stringify({ data: { repository: { issues: { nodes: [] } } } }), stderr: "" };
    calls.push(args);
    before(args);
    const after = Number(args.find((arg) => arg.startsWith("cursor="))?.slice("cursor=".length) ?? Infinity);
    const open = issues.filter((issue) => issue.state === "OPEN" && issue.number < after).sort((a, b) => b.number - a.number);
    const closed = issues.filter((issue) => issue.state === "CLOSED").sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
    const nodes = open.slice(0, 100);
    const more = open.length > 100;
    const repository = {
      ...(flag(args, "open") ? { open: { nodes, pageInfo: { hasNextPage: more, endCursor: more ? String(nodes.at(-1)!.number) : null } } } : {}),
      ...(flag(args, "closed") ? { closed: { nodes: closed.slice(0, 100) } } : {}),
    };
    return { code: 0, stdout: JSON.stringify({ data: { repository } }), stderr: "" };
  };
  return { gh, calls };
}
/** 問い合わせの引数を `open=… closed=… cursor=…` の形にする。 */
const issueCall = (args: string[]) => args.filter((arg) => /^(open|closed|cursor)=/.test(arg)).sort().join(" ");

test("閉じた issue が多くても、open な issue はページを進めて全部持つ。閉じた issue は open を読み終えた後に読み直す", async () => {
  // open な issue が 250 件（どれも更新が古い）、閉じた issue が 150 件（どれも新しい）
  const issues = [...Array.from({ length: 250 }, (_, i) => issueNode(250 - i, "OPEN", i)), ...Array.from({ length: 150 }, (_, i) => issueNode(1000 - i, "CLOSED", 10_000 - i))];
  const { gh, calls } = issueGh(issues);
  const work = new Work(gh);
  await work.poll("o/a");
  const held = work.get("o/a")!;
  expect(held.issues.filter((issue) => issue.state === "open").map((issue) => issue.number).sort((a, b) => a - b)).toEqual(Array.from({ length: 250 }, (_, i) => i + 1));
  expect(held.issues.filter((issue) => issue.state === "closed")).toHaveLength(100);
  expect(held.issues_capped).toBe(false);
  // 並びは更新の新しい順
  expect(held.issues.map((issue) => issue.updated_at)).toEqual(held.issues.map((issue) => issue.updated_at).sort((a, b) => b - a));
  expect(calls.map(issueCall)).toEqual(["closed=true open=true", "closed=false cursor=151 open=true", "closed=false cursor=51 open=true", "closed=true open=false"]);
});

test("open な issue が 1 ページに収まれば、閉じた issue を読み直さない", async () => {
  const { gh, calls } = issueGh([issueNode(2, "OPEN", 2), issueNode(1, "CLOSED", 1)]);
  const work = new Work(gh);
  await work.poll("o/a");
  expect(work.get("o/a")!.issues.map((issue) => [issue.number, issue.state])).toEqual([[2, "open"], [1, "closed"]]);
  expect(calls.map(issueCall)).toEqual(["closed=true open=true"]);
});

test("open な issue を読んでいる間に閉じた issue は、読み直した閉じた issue から閉じたものとして持つ", async () => {
  // #250 は 1 ページ目で open として読んだ後に閉じる。#20 は 3 ページ目を読む前に閉じる（どの open のページにも、1 ページ目の閉じた issue にも入らない）
  const issues = Array.from({ length: 250 }, (_, i) => issueNode(250 - i, "OPEN", i));
  const { gh } = issueGh(issues, (args) => {
    if (!args.includes("cursor=151")) return;
    for (const number of [250, 20]) Object.assign(issues.find((issue) => issue.number === number)!, { state: "CLOSED", updatedAt: issueAt(5_000) });
  });
  const work = new Work(gh);
  await work.poll("o/a");
  const state = new Map(work.get("o/a")!.issues.map((issue) => [issue.number, issue.state]));
  expect([state.get(250), state.get(20)]).toEqual(["closed", "closed"]);
  expect(state.size).toBe(250);
});

test("open と閉じたの両方に同じ更新の時刻で届いた issue は、閉じたほうを持つ", async () => {
  const same = JSON.stringify({ data: { repository: { open: { nodes: [issueNode(1, "OPEN", 1)], pageInfo: { hasNextPage: false } }, closed: { nodes: [issueNode(1, "CLOSED", 1)] } } } });
  const work = new Work(async (args) => ({ code: 0, stdout: isPulls(args) ? reply("pullRequests", []) : same, stderr: "" }));
  await work.poll("o/a");
  expect(work.get("o/a")!.issues.map((issue) => [issue.number, issue.state])).toEqual([[1, "closed"]]);
});

test("open な issue は 500 件で読み止め、読み止めたことを持つ", async () => {
  const issues = Array.from({ length: 620 }, (_, i) => issueNode(620 - i, "OPEN", i));
  const { gh, calls } = issueGh(issues);
  const work = new Work(gh);
  await work.poll("o/a");
  const held = work.get("o/a")!;
  expect(held.issues).toHaveLength(500);
  expect(held.issues_capped).toBe(true);
  expect(calls.map(issueCall).at(-1)).toBe("closed=true open=false");
  expect(calls).toHaveLength(6);
  // 収まれば戻す
  issues.splice(400);
  await work.poll("o/a");
  expect(work.get("o/a")!.issues_capped).toBe(false);
});

test("open な issue の続きのページを読めなければ、issue は前の結果を持ち続ける。続きのページの失敗は、そのページの記録として 1 回だけ書く", async () => {
  let failSecond = false;
  const issues = Array.from({ length: 150 }, (_, i) => issueNode(150 - i, "OPEN", i));
  const { gh } = issueGh(issues);
  const work = new Work(async (args) => (failSecond && args.includes("cursor=51") ? { code: 1, stdout: "", stderr: "gh: timeout" } : gh(args)));
  await work.poll("o/a");
  const first = work.get("o/a")!;
  expect(first.issues).toHaveLength(150);
  failSecond = true;
  const logged: string[] = [];
  const original = console.error;
  console.error = (message: string) => logged.push(message);
  try {
    for (let i = 0; i < 3; i++) await work.poll("o/a");
  } finally {
    console.error = original;
  }
  expect(work.get("o/a")!.issues).toEqual(first.issues);
  expect(work.get("o/a")!.issues_at).toBe(first.issues_at);
  expect(logged).toEqual(["gh api graphql issues o/a page 2: gh: timeout"]);
});

test("open な issue の続きがあるのにカーソルが返らなければ、返った分で上書きし、前の結果を持ち続ける", async () => {
  let page: object = { open: { nodes: [issueNode(1, "OPEN", 1)], pageInfo: { hasNextPage: false } }, closed: { nodes: [] } };
  const work = new Work(async (args) => ({ code: 0, stdout: isPulls(args) ? reply("pullRequests", []) : JSON.stringify({ data: { repository: page } }), stderr: "" }));
  const original = console.error;
  console.error = () => {};
  try {
    await work.poll("o/a");
    page = { open: { nodes: [issueNode(2, "OPEN", 2)], pageInfo: { hasNextPage: true, endCursor: null } }, closed: { nodes: [] } };
    await work.poll("o/a");
  } finally {
    console.error = original;
  }
  expect(work.get("o/a")!.issues.map((issue) => issue.number)).toEqual([2, 1]);
});

test("graphql のレスポンスにリポジトリがなければ、読めない結果とみなす", () => {
  expect(() => parseIssues(JSON.stringify({ data: { repository: null }, errors: [{ message: "Could not resolve to a Repository" }] }))).toThrow("Could not resolve to a Repository");
  expect(() => parsePulls(reply("issues", []))).toThrow();
});

test("片方が失敗したら、その側だけ前の結果を持ち続ける。読めない結果も失敗とみなす", async () => {
  let fail: "pulls" | null = null;
  let clock = 0;
  const work = new Work(async (args) => {
    if (fail === "pulls" && isPulls(args)) return { code: 0, stdout: "not json", stderr: "" };
    return { code: 0, stdout: reply(isPulls(args) ? "pullRequests" : "issues", [{ number: clock, state: "OPEN" }]), stderr: "" };
  }, () => (clock += 1));
  expect(work.get("o/a")).toBeNull();
  await work.poll("o/a");
  const first = work.get("O/A")!;
  fail = "pulls";
  await work.poll("o/a");
  const second = work.get("o/a")!;
  expect(second.pulls).toEqual(first.pulls);
  expect(second.pulls_at).toBe(first.pulls_at);
  expect(second.issues_at).toBeGreaterThan(first.issues_at!);
});

test("前の結果にない PR と、前に閉じていた PR は変化として出さない", async () => {
  let pulls: object[] = [{ number: 1, state: "OPEN" }, { number: 2, state: "CLOSED" }];
  const work = new Work(async (args) => ({ code: 0, stdout: isPulls(args) ? reply("pullRequests", pulls) : reply("issues", []), stderr: "" }));
  expect(await work.poll("o/a")).toEqual([]);
  pulls = [{ number: 1, state: "OPEN" }, { number: 2, state: "MERGED" }, { number: 3, state: "MERGED" }];
  expect(await work.poll("o/a")).toEqual([]);
  pulls = [{ number: 1, state: "CLOSED" }];
  expect((await work.poll("o/a")).map((change) => [change.pull.number, change.state])).toEqual([[1, "closed"]]);
});

test("前の結果になく、前の問い合わせの 10 分前より後に作成された open な PR は opened、open のまま head が変わった PR は pushed として出す", async () => {
  let clock = Date.parse("2026-11-06T00:00:00Z");
  const created = (minutes: number) => new Date(clock + minutes * 60_000).toISOString();
  let pulls: object[] = [{ ...pull(1), headRefOid: "a1" }, { ...pull(2), headRefOid: "b1" }];
  const work = new Work(async (args) => ({ code: 0, stdout: isPulls(args) ? reply("pullRequests", pulls) : reply("issues", []), stderr: "" }), () => clock);
  expect(await work.poll("o/a")).toEqual([]);
  const since = clock;
  clock += 60_000;
  // #3 は前の問い合わせの 5 分前に作成、#4 は 1 日前に作成（読む件数の上限から外れていた古い PR）。#2 は head のハッシュが取れない
  pulls = [{ ...pull(1), headRefOid: "a2" }, pull(2), { ...pull(3), createdAt: created(-6) }, { ...pull(4), createdAt: created(-1440) }];
  const changes = await work.poll("o/a");
  expect(changes.map((change) => [change.pull.number, change.state, change.since])).toEqual([[1, "pushed", since], [3, "opened", since]]);
  // 同じ head のままなら出さない
  expect(await work.poll("o/a")).toEqual([]);
});

test("gh が errors 付きで 0 以外で終わっても、返せなかったのが入れ子のフィールドだけなら、その一覧を使う。欠けた入れ子は捨てる", async () => {
  // 見えないリポジトリの issue を閉じる PR があると、その閉じる issue が null で届き、errors が付く
  const reference = { number: 90, url: "https://github.com/o/a/issues/90", repository: { name: "a", owner: { login: "o" } } };
  const partial = JSON.stringify({
    data: { repository: { pullRequests: { nodes: [{ ...pull(1), closingIssuesReferences: { nodes: [null, reference] } }, pull(2)] } } },
    errors: [{ type: "FORBIDDEN", path: ["repository", "pullRequests", "nodes", 0, "closingIssuesReferences", "nodes", 0], message: "Resource not accessible by integration" }],
  });
  const work = new Work(async (args) => (isPulls(args) ? { code: 1, stdout: partial, stderr: "gh: Resource not accessible by integration" } : { code: 0, stdout: reply("issues", []), stderr: "" }));
  await work.poll("o/a");
  const held = work.get("o/a")!;
  expect(held.pulls_at).not.toBeNull();
  expect(held.pulls.map((row) => [row.number, row.closes.map((ref) => ref.number)])).toEqual([[1, [90]], [2, []]]);
});

test("一覧の項目に返せなかったものがあれば、返った項目で前の結果を上書きし、返らなかった前の項目は持ち続ける", async () => {
  let clock = 0;
  const at = (minute: number) => `2026-11-06T00:${String(minute).padStart(2, "0")}:00Z`;
  let pullsReply = { code: 0, stdout: reply("pullRequests", [{ ...pull(3), updatedAt: at(3) }, { ...pull(2), updatedAt: at(2) }, { ...pull(1), updatedAt: at(1) }]), stderr: "" };
  const work = new Work(async (args) => (isPulls(args) ? pullsReply : { code: 0, stdout: reply("issues", []), stderr: "" }), () => (clock += 1));
  await work.poll("o/a");
  const before = work.get("o/a")!;
  // #3 がマージされ、#1 が返せない（null）。#4 は新しい
  const partial = JSON.stringify({
    data: { repository: { pullRequests: { nodes: [{ ...pull(3, "MERGED"), updatedAt: at(5) }, { ...pull(4), updatedAt: at(4) }, { ...pull(2), updatedAt: at(2) }, null] } } },
    errors: [{ type: "FORBIDDEN", path: ["repository", "pullRequests", "nodes", 3], message: "Resource not accessible by integration" }],
  });
  pullsReply = { code: 1, stdout: partial, stderr: "gh: Resource not accessible by integration" };
  const changes = await work.poll("o/a");
  const after = work.get("o/a")!;
  expect(after.pulls.map((row) => [row.number, row.state])).toEqual([[3, "merged"], [4, "open"], [2, "open"], [1, "open"]]);
  expect(after.pulls_at).toBeGreaterThan(before.pulls_at!);
  expect(changes.map((change) => [change.pull.number, change.state])).toEqual([[3, "merged"], [4, "opened"]]);
  // null がなければ丸ごと持ち替える
  pullsReply = { code: 0, stdout: reply("pullRequests", [{ ...pull(4), updatedAt: at(4) }]), stderr: "" };
  await work.poll("o/a");
  expect(work.get("o/a")!.pulls.map((row) => row.number)).toEqual([4]);
});

test("同じ問い合わせの記録は、読めない・一部欠けたの状態が変わったときだけ出す。errors なしで読めたら戻す", async () => {
  const logged: string[] = [];
  const original = console.error;
  console.error = (message: string) => logged.push(message);
  try {
    // GraphQL のエラー文にはリクエストごとの ID が入り、毎回違う
    let request = 0;
    let mode: "ok" | "unreadable" | "partial" = "unreadable";
    const work = new Work(async (args) => {
      // 一部欠けた結果では、残していない閉じた PR を洗い出す。PR はない
      if (queryOf(args).includes("after: $cursor") && isPulls(args)) return { code: 0, stdout: reply("pullRequests", []), stderr: "" };
      if (!isPulls(args)) return { code: 0, stdout: reply("issues", []), stderr: "" };
      if (mode === "ok") return { code: 0, stdout: reply("pullRequests", []), stderr: "" };
      request += 1;
      const stderr = `gh: Something went wrong while executing your query (request ${request})`;
      return mode === "partial" ? { code: 1, stdout: reply("pullRequests", [pull(1), null]), stderr } : { code: 1, stdout: "", stderr };
    });
    const tail = (n: number) => `gh api graphql pullRequests o/a: gh: Something went wrong while executing your query (request ${n})`;
    await work.poll("o/a");
    await work.poll("o/a");
    await work.poll("o/b");
    expect(logged).toEqual([tail(1), "gh api graphql pullRequests o/b: gh: Something went wrong while executing your query (request 3)"]);
    // 読めないから一部欠けたへ、一部欠けたから読めないへ変わったら出す
    mode = "partial";
    await work.poll("o/a");
    await work.poll("o/a");
    mode = "unreadable";
    await work.poll("o/a");
    expect(logged.slice(2)).toEqual([tail(4), tail(6)]);
    // errors なしで読めたら戻す
    mode = "ok";
    await work.poll("o/a");
    mode = "unreadable";
    await work.poll("o/a");
    expect(logged.slice(4)).toEqual([tail(7)]);
  } finally {
    console.error = original;
  }
});

test("PR を 1 件引くのは、時間切れなら null を返し、gh のプロセスを止める", async () => {
  let aborted = false;
  const work = new Work(
    (_args, signal) =>
      new Promise((resolve) => {
        signal?.addEventListener("abort", () => {
          aborted = true;
          resolve({ code: 143, stdout: "", stderr: "" });
        });
      }),
  );
  expect(await work.view("o/a", 85, 20)).toBeNull();
  expect(aborted).toBe(true);
});

test("issue を本文まで引くのは、時間切れなら null を返し、gh のプロセスを止める", async () => {
  let aborted = false;
  const work = new Work(
    (_args, signal) =>
      new Promise((resolve) => {
        signal?.addEventListener("abort", () => {
          aborted = true;
          resolve({ code: 143, stdout: "", stderr: "" });
        });
      }),
  );
  expect(await work.issueDetail("o/a", 7, 20)).toBeNull();
  expect(aborted).toBe(true);
});

test("PR を 1 件引く。持っている結果は変えない", async () => {
  const seen: string[][] = [];
  const work = new Work(async (args) => {
    seen.push(args);
    return { code: 0, stdout: reply("pullRequests", [pull(85)]), stderr: "" };
  });
  expect((await work.view("o/a", "fix/85"))?.number).toBe(85);
  expect(seen).toEqual([viewArgs("o/a", "fix/85")]);
  expect(work.get("o/a")).toBeNull();
});

// 閉じた PR を den.db に残す（#1139）

/** 閉じた PR。`closed` 分前に閉じ、`updated` 分前に更新した（既定は閉じた時刻）。時刻の起点は 2026-11-10T00:00:00Z。 */
const BASE = Date.parse("2026-11-10T00:00:00Z");
const minutesAgo = (minutes: number) => new Date(BASE - minutes * 60_000).toISOString();
const closedPull = (number: number, closed: number, updated = closed, state = "MERGED") => ({
  ...pull(number, state),
  closedAt: minutesAgo(closed) as string | null,
  mergedAt: state === "MERGED" ? minutesAgo(closed) : null,
  updatedAt: minutesAgo(updated),
});
type FakePull = ReturnType<typeof closedPull> & { files?: string[]; broken?: boolean };
const argOf = (args: string[], name: string) => args.find((arg) => arg.startsWith(`${name}=`))?.slice(name.length + 1);
const pathsOf = (count: number, dir = "src") => Array.from({ length: count }, (_, i) => `${dir}/${i}.ts`);

/**
 * PR を持つ GitHub のふり。一覧は更新の新しい順に 100 件ずつ、ファイルも 100 件ずつ返す（どのファイルも 2 行足して 1 行消す）。カーソルは返した件数。
 * `fail` が真を返した問い合わせは失敗する。`broken` の PR を含む問い合わせも、まるごと失敗する。
 */
function github(rows: FakePull[]) {
  const hub = {
    rows,
    fail: (_kind: string) => false,
    /** 問い合わせの種類（`poll`・`list`・`read`・`files`）と、`read` の番号。 */
    calls: [] as Array<[string, number[]?]>,
    kinds: () => hub.calls.map(([kind]) => kind),
    read: () => hub.calls.flatMap(([kind, numbers]) => (kind === "read" ? [numbers!] : [])),
    gh: async (args: string[]) => {
      const query = queryOf(args);
      if (query.includes("issues(first")) return { code: 0, stdout: reply("issues", []), stderr: "" };
      const numbers = [...query.matchAll(/pullRequest\(number: (\d+)\)/g)].map((match) => Number(match[1]));
      const kind = query.includes("pullRequests(first") ? (query.includes("after: $cursor") ? "list" : "poll") : numbers.length > 0 ? "read" : "files";
      hub.calls.push(kind === "read" ? [kind, numbers] : [kind]);
      const asked = hub.rows.filter((row) => numbers.includes(row.number));
      if (hub.fail(kind) || asked.some((row) => row.broken)) return { code: 1, stdout: "", stderr: "HTTP 502" };
      const start = Number(argOf(args, "cursor") ?? 0);
      const paged = <T>(all: T[]) => ({ nodes: all.slice(start, start + 100), pageInfo: { hasNextPage: start + 100 < all.length, endCursor: String(start + 100) } });
      const files = (row: FakePull) => paged((row.files ?? []).map((path) => ({ path, additions: 2, deletions: 1 })));
      const size = (row: FakePull) => ({ changedFiles: row.files?.length ?? 0, additions: 2 * (row.files?.length ?? 0), deletions: row.files?.length ?? 0 });
      const repository =
        kind === "read" ? Object.fromEntries(asked.map((row) => [`p${row.number}`, { ...row, ...size(row), files: files(row) }]))
        : kind === "files" ? { pullRequest: { files: files(hub.rows.find((row) => row.number === Number(argOf(args, "number")))!) } }
        : { pullRequests: paged(hub.rows.slice().sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))) };
      return { code: 0, stdout: JSON.stringify({ data: { repository } }), stderr: "" };
    },
  };
  return hub;
}

const database = () => new Database(":memory:", { strict: true });
const numbersOf = (page: ClosedPage) => page.pulls.map((row) => row.number);
/** 見回って、閉じた PR の取得が落ち着くまで待つ。 */
const pollAll = async (work: Work, repo = "o/a") => {
  await work.poll(repo);
  await work.closedIdle();
};
/** 失敗の記録を出さずに走らせる。 */
async function quiet(run: () => Promise<void>) {
  const original = console.error;
  console.error = () => {};
  try {
    await run();
  } finally {
    console.error = original;
  }
}

test("閉じた PR の情報とファイルを 1 回の問い合わせで取り、一覧を見回りと同じフィールドで、閉じた時刻の新しい順に返す", async () => {
  const query = queryOf(closedArgs("o/a", [3, 12]));
  expect(query).toContain("{ p3: pullRequest(number: 3) { ...pull ...size } p12: pullRequest(number: 12) { ...pull ...size } }");
  expect(markArgs("o/a", "abc").slice(4)).toEqual(["-f", "owner=o", "-f", "name=a", "-f", "cursor=abc", "-F", "limit=100"]);
  // 7 は後から更新された（コメントが付いた）が、閉じたのは一番古い。8 は閉じた時刻がない
  const based = { author: { login: "alice" }, isDraft: true, baseRefName: "release", baseRepository: { nameWithOwner: "o/a", defaultBranchRef: { name: "main" } }, body: "Closes #90" };
  const hub = github([
    { ...closedPull(1, 0, 0, "OPEN"), closedAt: null },
    { ...closedPull(2, 30), ...based },
    closedPull(3, 10, 10, "CLOSED"),
    closedPull(4, 20),
    closedPull(5, 30),
    closedPull(7, 50, 1),
    { ...closedPull(8, 5, 5, "CLOSED"), closedAt: null },
  ]);
  const work = new Work(hub.gh, () => BASE);
  expect(work.closedPulls("o/a")).toEqual({ pulls: [], more: false });
  await pollAll(work);
  expect(hub.kinds()).toEqual(["poll", "read"]);
  const top = work.closedPulls("O/A");
  expect(top.pulls.map((row) => [row.number, row.state])).toEqual([[3, "closed"], [4, "merged"], [5, "merged"]]);
  expect(top.more).toBe(true);
  // 同じ時刻なら番号の小さい側が手前
  const rest = work.closedPulls("o/a", { at: BASE - 30 * 60_000, number: 5 }, 10);
  expect([numbersOf(rest), rest.more]).toEqual([[2, 7], false]);
  expect(rest.pulls[0]).toEqual(work.get("o/a")!.pulls.find((row) => row.number === 2)!);
  expect(rest.pulls[0]).toMatchObject({ author: "alice", draft: true, base: "release", non_default_base: "release", closes: [{ repo: "o/a", number: 90 }] });
  expect(hub.kinds()).toEqual(["poll", "read"]);
});

test("再起動の後、残した PR の一覧と変化量は GitHub に問い合わせずに出て、見回っても取り直さない。対象外フォルダを変えたら残した行数から数え直す", async () => {
  const db = database();
  const hub = github([{ ...closedPull(1, 10), files: ["src/a.ts", "spec/a.ts", "test/b.ts", "bun.lock"] }, closedPull(2, 20, 20, "CLOSED")]);
  await pollAll(new Work(hub.gh, () => BASE, new ClosedPulls(db), 0));
  hub.calls = [];
  const work = new Work(hub.gh, () => BASE, new ClosedPulls(db), 0);
  const lines = (count: number) => ({ added: 2 * count, removed: count });
  const counts = (dirs?: string[]) => {
    const diff = work.diff("o/a", 1, "merged", dirs)!;
    return diff.many_files ? null : [{ added: diff.added, removed: diff.removed }, diff.excluded];
  };
  expect(numbersOf(work.closedPulls("o/a"))).toEqual([1, 2]);
  expect(counts()).toEqual([lines(2), lines(1)]);
  expect(counts(["spec"])).toEqual([lines(2), lines(1)]);
  expect(counts(["spec", "test"])).toEqual([lines(1), lines(2)]);
  expect(work.diff("o/a", 9, "merged")).toBeNull();
  expect(hub.calls).toEqual([]);
  await pollAll(work);
  expect(hub.kinds()).toEqual(["poll"]);
});

test("変更ファイルが 100 を超える PR も、続きのページを読んで全部のファイルを残す。変化量は分けない", async () => {
  const db = database();
  const hub = github([{ ...closedPull(1, 10), files: pathsOf(250) }]);
  const work = new Work(hub.gh, () => BASE, new ClosedPulls(db), 0);
  await pollAll(work);
  expect(hub.kinds()).toEqual(["poll", "read", "files", "files"]);
  expect(db.query("SELECT count(*) AS n, sum(added) AS added, sum(removed) AS removed FROM closed_pull_files WHERE repo = 'o/a' AND number = 1").get()).toEqual({ n: 250, added: 500, removed: 250 });
  expect(work.diff("o/a", 1, "merged")).toEqual({ many_files: true, added: 500, removed: 250 });
});

test("GitHub が返すファイルの上限（3,000）を超える PR は、返った分を残す", async () => {
  const hub = github([{ ...closedPull(1, 10), files: pathsOf(3000) }]);
  const db = database();
  const work = new Work(async (args) => {
    const result = await hub.gh(args);
    return { ...result, stdout: result.stdout.replace('"changedFiles":3000', '"changedFiles":21294') };
  }, () => BASE, new ClosedPulls(db), 0);
  await pollAll(work);
  expect(numbersOf(work.closedPulls("o/a"))).toEqual([1]);
  expect(db.query("SELECT changed_files FROM closed_pulls").get()).toEqual({ changed_files: 21294 });
});

test("過去の閉じた PR は、見回りを待たせずに、新しいものから少しずつ取って残す。途中で再起動したら、残した PR を取り直さずに続ける", async () => {
  const db = database();
  // 見回りで見えるのは open な 100 件だけ。閉じた PR は 250 件で、番号の大きいものほど古い
  const open = Array.from({ length: 100 }, (_, i) => ({ ...closedPull(2000 + i, 0, i, "OPEN"), closedAt: null }));
  const past = Array.from({ length: 250 }, (_, i) => closedPull(1 + i, 200 + i));
  const hub = github([...open, ...past]);
  // 3 回取ったところで den が止まる
  hub.fail = (kind) => kind === "read" && hub.read().length > 3;
  const first = new Work(hub.gh, () => BASE, new ClosedPulls(db), 0);
  await quiet(async () => {
    await first.poll("o/a");
    expect(hub.kinds()).not.toContain("read");
    await first.closedIdle();
  });
  expect(hub.kinds().slice(0, 5)).toEqual(["poll", "list", "list", "list", "list"]);
  expect(hub.read().slice(0, 3).flat()).toEqual(Array.from({ length: 60 }, (_, i) => 1 + i));
  // 届かなくなったら、残りの PR を次々に試さない
  expect(hub.read().length).toBe(4);
  // 残した分だけを返す
  expect(work60(first)).toEqual([60, false]);
  hub.calls = [];
  hub.fail = () => false;
  const second = new Work(hub.gh, () => BASE, new ClosedPulls(db), 0);
  await pollAll(second);
  expect(hub.read().flat()).toEqual(Array.from({ length: 190 }, (_, i) => 61 + i));
  expect(second.closedPulls("o/a", null, 300).pulls.length).toBe(250);
  // 取り終えた後は、再起動しても洗い出さない
  hub.calls = [];
  await pollAll(new Work(hub.gh, () => BASE, new ClosedPulls(db), 0));
  expect(hub.kinds()).toEqual(["poll"]);
});
const work60 = (work: Work) => {
  const page = work.closedPulls("o/a", null, 100);
  return [page.pulls.length, page.more];
};

test("den が止まっている間に閉じた PR は、見回りの 100 件より前に更新されたものも漏れなく残す。前に取り終えた所より古い一覧は読まない", async () => {
  const db = database();
  const past = Array.from({ length: 300 }, (_, i) => closedPull(1 + i, 1000 + i));
  const hub = github(past);
  await pollAll(new Work(hub.gh, () => BASE, new ClosedPulls(db), 0));
  hub.calls = [];
  // 止まっている間に 150 件が閉じ、#300 は開き直された（見回りの 100 件には見えない）
  hub.rows = [...Array.from({ length: 150 }, (_, i) => closedPull(1000 + i, i)), ...past.slice(0, 299), { ...closedPull(300, 0, 160, "OPEN"), closedAt: null }];
  const work = new Work(hub.gh, () => BASE, new ClosedPulls(db), 0);
  await pollAll(work);
  expect(hub.kinds().filter((kind) => kind === "list").length).toBe(2);
  expect(hub.read().flat().sort((a, b) => a - b)).toEqual(Array.from({ length: 150 }, (_, i) => 1000 + i));
  const held = numbersOf(work.closedPulls("o/a", null, 500));
  expect(held.length).toBe(449);
  expect(held).not.toContain(300);
});

test("開き直された PR は残した分を消し、また閉じたら取り直す。その間に見回りがなくても、閉じた時刻の違いで取り直す", async () => {
  const db = database();
  const hub = github([{ ...closedPull(1, 50), files: ["src/a.ts"] }]);
  const work = new Work(hub.gh, () => BASE, new ClosedPulls(db), 0);
  await pollAll(work);
  expect(work.diff("o/a", 1, "merged")).toMatchObject({ added: 2 });
  hub.rows = [{ ...closedPull(1, 0, 40, "OPEN"), closedAt: null }];
  await pollAll(work);
  expect(work.closedPulls("o/a")).toEqual({ pulls: [], more: false });
  expect(db.query("SELECT count(*) AS n FROM closed_pull_files").get()).toEqual({ n: 0 });
  for (const [closed, count] of [[30, 2], [20, 3]] as const) {
    hub.rows = [{ ...closedPull(1, closed), files: pathsOf(count) }];
    await pollAll(work);
    expect(work.diff("o/a", 1, "merged")).toMatchObject({ added: 2 * count });
  }
  expect(hub.read().length).toBe(3);
});

test("失敗した PR は残さず、間を空けて 1 件ずつ取り直し、ほかの PR を巻き込まない。一覧には、残したらリビジョンを上げて出す", async () => {
  let clock = BASE;
  const hub = github([closedPull(1, 10), { ...closedPull(2, 20), broken: true }, closedPull(3, 30)]);
  const work = new Work(hub.gh, () => clock, new ClosedPulls(database()), 0);
  await quiet(async () => {
    await pollAll(work);
    expect(hub.read()).toEqual([[1, 2, 3]]);
    expect(numbersOf(work.closedPulls("o/a"))).toEqual([]);
    // 間が空くまでは取らない
    await pollAll(work);
    expect(hub.read().length).toBe(1);
    const rev = work.rev("o/a");
    clock += 60_000;
    work.resumeClosed();
    await work.closedIdle();
    // 2 で失敗したら、3 も間を空けてから取る
    expect(hub.read().slice(1)).toEqual([[1], [2]]);
    clock += 60_000;
    work.resumeClosed();
    await work.closedIdle();
    expect(hub.read().slice(3)).toEqual([[3]]);
    expect(numbersOf(work.closedPulls("o/a"))).toEqual([1, 3]);
    expect(work.rev("o/a")).toBeGreaterThan(rev);
    hub.rows[1]!.broken = false;
    clock += 4 * 60_000;
    work.resumeClosed();
    await work.closedIdle();
    expect(numbersOf(work.closedPulls("o/a"))).toEqual([1, 2, 3]);
  });
});

test("GitHub に届かない間は、見回りの一覧にあった PR も、時刻が来るまで次の問い合わせをしない。届いたら取る", async () => {
  let clock = BASE;
  const hub = github(Array.from({ length: 50 }, (_, i) => closedPull(1 + i, i)));
  hub.fail = (kind) => kind === "read";
  const work = new Work(hub.gh, () => clock, new ClosedPulls(database()), 0);
  const resume = async (after: number) => {
    clock += after;
    work.resumeClosed();
    await work.closedIdle();
    return hub.read().length;
  };
  await quiet(async () => {
    await pollAll(work);
    // 20 件のまとまりが 1 回失敗したら、残りの 30 件も試さない
    expect(hub.read().length).toBe(1);
    expect(await resume(59_000)).toBe(1);
    expect(await resume(1_000)).toBe(2);
    // 続けて失敗したら、間を延ばす
    expect(await resume(60_000)).toBe(2);
    hub.fail = () => false;
    expect(await resume(3 * 60_000)).toBeGreaterThan(2);
  });
  expect(work.closedPulls("o/a", null, 100).pulls.length).toBe(50);
});

test("続けて失敗して間が延びた後も、見回りが GitHub に届いたら、新しく閉じた PR をすぐ取る。失敗した PR は自分の時刻が来るまで取らない", async () => {
  let clock = BASE;
  const hub = github([closedPull(1, 10)]);
  hub.fail = (kind) => kind === "read";
  const work = new Work(hub.gh, () => clock, new ClosedPulls(database()), 0);
  const resume = async (minutes: number) => {
    clock = BASE + minutes * 60_000;
    work.resumeClosed();
    await work.closedIdle();
  };
  await quiet(async () => {
    await pollAll(work);
    await resume(1);
    await resume(5);
  });
  // 3 回失敗したので、次は 21 分
  expect(hub.read()).toEqual([[1], [1], [1]]);
  hub.fail = () => false;
  hub.rows.push(closedPull(2, 5));
  clock = BASE + 6 * 60_000;
  await pollAll(work);
  expect(hub.read().slice(3)).toEqual([[2]]);
  expect(numbersOf(work.closedPulls("o/a"))).toEqual([2]);
  await resume(20);
  expect(hub.read().length).toBe(4);
  await resume(21);
  expect(numbersOf(work.closedPulls("o/a"))).toEqual([2, 1]);
});

test("ファイルの続きを読めなかった PR と、返せなかった項目のある一覧の分は、取り終えたことにしない", async () => {
  let clock = BASE;
  const db = database();
  const hub = github([{ ...closedPull(1, 10), files: pathsOf(150) }, closedPull(2, 20)]);
  hub.fail = (kind) => kind === "files";
  const work = new Work(hub.gh, () => clock, new ClosedPulls(db), 0);
  const synced = () => new ClosedPulls(db).syncedAt("o/a");
  await quiet(async () => {
    await pollAll(work);
    expect(numbersOf(work.closedPulls("o/a"))).toEqual([2]);
    expect(synced()).toBeNull();
    hub.fail = () => false;
    clock += 60_000;
    work.resumeClosed();
    await work.closedIdle();
  });
  expect(numbersOf(work.closedPulls("o/a"))).toEqual([1, 2]);
  expect(synced()).toBe(BASE - 10 * 60_000);
  // 洗い出しの一覧に null があれば、取れる分は残し、後で洗い出し直す
  const partial = database();
  let holes = true;
  const other = new Work(async (args) => {
    const result = await hub.gh(args);
    return holes && isPulls(args) ? { ...result, stdout: result.stdout.replace('"nodes":[', '"nodes":[null,') } : result;
  }, () => clock, new ClosedPulls(partial), 0);
  await quiet(() => pollAll(other));
  expect(numbersOf(other.closedPulls("o/a"))).toEqual([1, 2]);
  expect(new ClosedPulls(partial).syncedAt("o/a")).toBeNull();
  holes = false;
  clock += 60_000;
  other.resumeClosed();
  await other.closedIdle();
  expect(new ClosedPulls(partial).syncedAt("o/a")).toBe(BASE - 10 * 60_000);
});

// 閉じた issue を den.db に残す（#1151）

/** issue。`closed` 分前に閉じた（open なら null）、`updated` 分前に更新した。 */
const issueRow = (number: number, closed: number | null, updated = closed ?? 0, stateReason: string | null = "COMPLETED") => ({
  number,
  title: `issue ${number}`,
  state: closed === null ? "OPEN" : "CLOSED",
  stateReason: closed === null ? null : stateReason,
  url: "",
  createdAt: minutesAgo(10_000 - number),
  updatedAt: minutesAgo(updated),
  closedAt: closed === null ? null : minutesAgo(closed),
});

/** issue と PR を持つ GitHub のふり。PR は `github` のまま。issue は見回り（`poll`）、洗い出し（`list`）、番号での読み（`read`）に答える。 */
function issueHub(issues: Array<ReturnType<typeof issueRow>>, pulls: FakePull[] = []) {
  const base = github(pulls);
  const hub = {
    issues,
    pulls: base,
    calls: [] as string[],
    gh: async (args: string[]) => {
      const query = queryOf(args);
      const numbers = [...query.matchAll(/ issue\(number: (\d+)\)/g)].map((match) => Number(match[1]));
      const ok = (repository: object) => ({ code: 0, stdout: JSON.stringify({ data: { repository } }), stderr: "" });
      const start = Number(argOf(args, "cursor") ?? 0);
      const paged = (all: object[]) => ({ nodes: all.slice(start, start + 100), pageInfo: { hasNextPage: start + 100 < all.length, endCursor: String(start + 100) } });
      const updated = hub.issues.slice().sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
      if (numbers.length > 0) {
        hub.calls.push(`read ${numbers.join(",")}`);
        return ok(Object.fromEntries(numbers.map((number) => [`i${number}`, hub.issues.find((row) => row.number === number) ?? null])));
      }
      if (isClosedIssues(args)) {
        hub.calls.push("list");
        return ok({ issues: paged(updated) });
      }
      if (!query.includes("issues(first")) return base.gh(args);
      hub.calls.push("poll");
      return ok({
        ...(args.includes("open=true") ? { open: paged(hub.issues.filter((row) => row.state === "OPEN").sort((a, b) => b.createdAt.localeCompare(a.createdAt))) } : {}),
        ...(args.includes("closed=true") ? { closed: { nodes: updated.filter((row) => row.state === "CLOSED").slice(0, 100) } } : {}),
      });
    },
  };
  return hub;
}
const issueWork = (hub: ReturnType<typeof issueHub>, db = database()) => new Work(hub.gh, () => BASE, new ClosedPulls(db), 0, new ClosedIssues(db));
const itemsOf = (work: Work, before: ClosedCursor | null = null, limit = 500) => {
  const { items, more } = work.closedItems("O/A", before, limit);
  return { numbers: items.map((item) => (item.kind === "issue" ? item.number : item.pull.number)), more };
};

test("閉じた issue と、issue のない閉じた PR を、閉じた時刻の新しい順に合わせて返し、続きから読める。issue には閉じた PR を添える", async () => {
  const closes = (...refs: Array<[string, number]>) => ({ closingIssuesReferences: { nodes: refs.map(([name, number]) => ({ number, url: "", repository: { name, owner: { login: "o" } } })) } });
  const hub = issueHub(
    [issueRow(1, 50), issueRow(2, 30, 30, "NOT_PLANNED"), issueRow(3, null), issueRow(4, 10)],
    [
      { ...closedPull(11, 51), ...closes(["a", 1], ["A", 2]) },
      { ...closedPull(12, 40, 40, "CLOSED"), ...closes(["a", 1]) },
      closedPull(13, 30),
      // ほかのリポジトリの issue だけを閉じる PR は、このリポジトリの一覧では issue がない
      { ...closedPull(14, 20, 20, "CLOSED"), ...closes(["b", 1]) },
      { ...closedPull(15, 5), ...closes(["a", 3]) },
    ],
  );
  const work = issueWork(hub);
  await pollAll(work);
  expect(itemsOf(work)).toEqual({ numbers: [4, 14, 13, 2, 1], more: false });
  expect(itemsOf(work, null, 3)).toEqual({ numbers: [4, 14, 13], more: true });
  // 同じ時刻なら番号の小さい側が手前
  expect(itemsOf(work, { at: BASE - 30 * 60_000, number: 13 }, 1)).toEqual({ numbers: [2], more: true });
  expect(itemsOf(work, { at: BASE - 30 * 60_000, number: 2 }, 1)).toEqual({ numbers: [1], more: false });
  const pull = (number: number, state: string) => ({ number, state, url: `https://github.com/o/a/pull/${number}` });
  expect(work.closedItems("o/a", { at: BASE - 30 * 60_000, number: 13 }, 10).items).toEqual([
    { kind: "issue", number: 2, title: "issue 2", state_reason: "not_planned", closed_at: BASE - 30 * 60_000, pulls: [pull(11, "merged")] },
    { kind: "issue", number: 1, title: "issue 1", state_reason: "completed", closed_at: BASE - 50 * 60_000, pulls: [pull(11, "merged"), pull(12, "closed")] },
  ] as ClosedItem[]);
});

test("過去の閉じた issue も残し、再起動しても取り直さない。止まっている間に閉じた分と開き直された分は、次の見回りで合わせる", async () => {
  const db = database();
  const past = Array.from({ length: 250 }, (_, i) => issueRow(1 + i, 1000 + i));
  const hub = issueHub(past);
  const first = issueWork(hub, db);
  await pollAll(first);
  expect(itemsOf(first).numbers).toEqual(Array.from({ length: 250 }, (_, i) => 1 + i));
  hub.calls = [];
  const second = issueWork(hub, db);
  expect(itemsOf(second).numbers).toHaveLength(250);
  await pollAll(second);
  expect(hub.calls).toEqual(["poll"]);
  // 止まっている間に 150 件が閉じ、#250 は開き直された
  hub.issues = [...Array.from({ length: 150 }, (_, i) => issueRow(1000 + i, i)), ...past.slice(0, 249), issueRow(250, null, 160)];
  const third = issueWork(hub, db);
  await pollAll(third);
  const held = itemsOf(third).numbers;
  expect(held).toHaveLength(399);
  expect(held).not.toContain(250);
});

test("開き直された issue は、閉じた issue の一覧から外れる。また閉じたら、新しい閉じた時刻で戻る", async () => {
  const hub = issueHub([issueRow(1, 50), issueRow(2, 40)]);
  const work = issueWork(hub);
  await pollAll(work);
  expect(itemsOf(work).numbers).toEqual([2, 1]);
  const rev = work.rev("o/a");
  hub.issues = [issueRow(1, null, 30), issueRow(2, 40)];
  await pollAll(work);
  expect(itemsOf(work).numbers).toEqual([2]);
  expect(work.rev("o/a")).toBeGreaterThan(rev);
  hub.issues = [issueRow(1, 20), issueRow(2, 40)];
  await pollAll(work);
  expect(itemsOf(work).numbers).toEqual([1, 2]);
});

test("open な issue を上限で読み止めても、開き直された issue は一覧から外れる", async () => {
  // 開き直された #1 は一番古く、見回りの open な issue の 500 件に入らない
  const open = Array.from({ length: 510 }, (_, i) => issueRow(100 + i, null, 200 + i));
  const hub = issueHub([issueRow(1, 50), issueRow(2, 40), ...open]);
  const work = issueWork(hub);
  await pollAll(work);
  expect(itemsOf(work).numbers).toEqual([2, 1]);
  hub.issues = [issueRow(1, null, 30), issueRow(2, 40), ...open];
  await pollAll(work);
  expect(work.get("o/a")!.issues.some((issue) => issue.number === 1 && issue.state === "open")).toBe(false);
  expect(itemsOf(work).numbers).toEqual([2]);
});

test("閉じた後に変えられたタイトルと閉じた理由は、取り直さずに見回りの結果に合わせる", async () => {
  const hub = issueHub([issueRow(1, 50)]);
  const work = issueWork(hub);
  await pollAll(work);
  hub.calls = [];
  hub.issues = [{ ...issueRow(1, 50, 10, "NOT_PLANNED"), title: "新しい題" }];
  await pollAll(work);
  expect(hub.calls).toEqual(["poll"]);
  expect(work.closedItems("o/a", null, 10).items).toMatchObject([{ number: 1, title: "新しい題", state_reason: "not_planned" }]);
});

test("den.db に書けなくても見回りは続き、書けるようになったら残す", async () => {
  const closed = new ClosedPulls(database());
  let clock = BASE;
  const hub = github([closedPull(1, 10)]);
  const work = new Work(hub.gh, () => clock, closed, 0);
  const put = closed.put.bind(closed);
  closed.put = () => {
    throw new Error("disk full");
  };
  await quiet(() => pollAll(work));
  expect(work.get("o/a")!.pulls.length).toBe(1);
  expect(hub.read().length).toBe(1);
  closed.put = put;
  clock += 60_000;
  await pollAll(work);
  expect(numbersOf(work.closedPulls("o/a"))).toEqual([1]);
});