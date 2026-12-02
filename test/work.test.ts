import { expect, test } from "bun:test";
import { bodyCloses, closedPullArgs, colleagueOf, issueArgs, issueDetailArgs, issueStateArgs, parseClosedPulls, parseIssueDetail, parseIssues, parseIssueState, parsePulls, parseView, parseViewer, pickBranchPull, pullArgs, viewArgs, withoutEdits, Work } from "../src/work.ts";

/** 本文の編集もタイトルの変更もない issue のフィールド。 */
const NO_EDITS = { edits: [], edits_more: false, renames: [], renames_more: false };

/** graphql のレスポンスの形にする。issue は、open なもの（`state` が OPEN）を `open` に、ほかを `closed` に分ける。 */
const reply = (field: "issues" | "pullRequests", nodes: Array<object | null>) =>
  JSON.stringify({ data: { repository: field === "issues" ? issueRepository(nodes) : { [field]: { nodes } } } });
const isOpenNode = (node: object | null) => node === null || (node as { state?: string }).state === "OPEN";
const issueRepository = (nodes: Array<object | null>) => ({ open: { nodes: nodes.filter(isOpenNode) }, closed: { nodes: nodes.filter((node) => !isOpenNode(node)) } });
const isPulls = (args: string[]) => args.some((arg) => arg.includes("pullRequests(first"));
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

test("issueDetailArgs は番号で issue を引いて本文まで取り、parseIssueDetail は本文を Markdown のまま返す。PR とない番号は gone、ほかの errors は投げる", () => {
  const reply = (node: unknown, errors?: object[]) => JSON.stringify({ data: { repository: { issueOrPullRequest: node } }, ...(errors ? { errors } : {}) });
  const args = issueDetailArgs("o/a", 7);
  expect(args).toContain("number=7");
  expect(queryOf(args)).toContain("title body bodyHTML state url author { login } createdAt updatedAt labels(first: 10) { nodes { name } }");
  const body = "## 見出し\r\n\r\n- [ ] やること\n<!-- c -->";
  const html = "<h2>見出し</h2>\n<ul><li>やること</li></ul>";
  const node = { __typename: "Issue", number: 7, title: "t", body, bodyHTML: html, state: "CLOSED", url: "u", author: { login: "x" }, createdAt: "2026-11-05T00:00:00Z", updatedAt: "2026-11-06T00:00:00Z", labels: { nodes: [{ name: "bug" }, null] } };
  expect(parseIssueDetail(reply(node))).toEqual({ number: 7, title: "t", body, body_html: html, state: "closed", labels: ["bug"], author: "x", created_at: Date.parse("2026-11-05T00:00:00Z"), updated_at: Date.parse("2026-11-06T00:00:00Z"), url: "u" });
  expect(parseIssueDetail(reply({ __typename: "Issue", number: 7, state: "OPEN", author: null }))).toMatchObject({ body: "", body_html: "", title: "", author: null, labels: [], created_at: null, updated_at: null });
  expect(parseIssueDetail(reply({ __typename: "PullRequest" }))).toBe("gone");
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
  expect(changes.map((change) => [change.pull.number, change.state])).toEqual([[3, "merged"]]);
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
      // 一部欠けた結果では、見回りが直近の閉じた PR を読む。閉じた PR はない
      if (isClosedQuery(args)) return { code: 0, stdout: JSON.stringify({ data: { search: { nodes: [], pageInfo: { hasNextPage: false, endCursor: null } } } }), stderr: "" };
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

/** 閉じた PR。`closed` 分前に閉じ、`updated` 分前に更新した（既定は閉じた時刻）。時刻の起点は 2026-11-10T00:00:00Z。 */
const BASE = Date.parse("2026-11-10T00:00:00Z");
const closedPull = (number: number, closed: number, updated = closed, state = "MERGED") => ({
  ...pull(number, state),
  closedAt: new Date(BASE - closed * 60_000).toISOString(),
  mergedAt: state === "MERGED" ? new Date(BASE - closed * 60_000).toISOString() : null,
  updatedAt: new Date(BASE - updated * 60_000).toISOString(),
});
const isClosedQuery = (args: string[]) => queryOf(args).includes("search(query: $q");
/** 見回り、切り離した直近の閉じた PR の読みも終わるまで待つ。 */
const pollAll = async (work: Work, repo: string) => {
  await work.poll(repo);
  await work.recentSettled(repo);
};
/** PR の一覧のレスポンスで、続きのページがある（リポジトリの PR を全部は取れていない）。 */
const replyMore = (nodes: Array<object | null>) => JSON.stringify({ data: { repository: { pullRequests: { nodes, pageInfo: { hasNextPage: true } } } } });
const argOf = (args: string[], name: string) => args.find((arg) => arg.startsWith(`${name}=`))?.slice(name.length + 1);
/**
 * 閉じた PR の問い合わせに、`rows` を更新の新しい順に `size` 件ずつのページで答える。検索の語に updated:<= があれば、それ以前のものだけ。
 * カーソルは読んだ件数。
 */
function closedPage(args: string[], rows: Array<{ updatedAt: string }>, size: number): string {
  const until = /updated:<=(\S+)/.exec(argOf(args, "q") ?? "")?.[1];
  const start = Number(argOf(args, "cursor") ?? 0);
  const sorted = rows.filter((row) => !until || Date.parse(row.updatedAt) <= Date.parse(until)).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  const nodes = sorted.slice(start, start + size);
  const hasNextPage = start + size < sorted.length;
  return JSON.stringify({ data: { search: { nodes, pageInfo: { hasNextPage, endCursor: hasNextPage ? String(start + size) : null } } } });
}

test("閉じた PR の問い合わせは、マージ済みと閉じたものを、更新の新しい順に、更新の上限とカーソルから取り、閉じた時刻も取る", () => {
  const first = closedPullArgs("o/a", 50, null, null);
  expect(first.slice(4)).toEqual(["-f", "q=repo:o/a is:pr is:closed sort:updated-desc", "-F", "limit=50"]);
  expect(queryOf(first)).toContain("search(query: $q, type: ISSUE, first: $limit, after: $cursor)");
  expect(queryOf(first)).toContain("... on PullRequest { ...pull }");
  expect(queryOf(first)).toContain("pageInfo { hasNextPage endCursor }");
  expect(queryOf(pullArgs("o/a"))).toContain("closedAt");
  // 更新の上限は秒に切り上げる
  expect(closedPullArgs("o/a", 50, Date.parse("2026-11-09T22:21:00.300Z"), "abc").slice(4)).toEqual(["-f", "q=repo:o/a is:pr is:closed sort:updated-desc updated:<=2026-11-09T22:21:01Z", "-f", "cursor=abc", "-F", "limit=50"]);
  const page = parseClosedPulls(JSON.stringify({ data: { search: { nodes: [closedPull(5, 10)], pageInfo: { hasNextPage: true, endCursor: "c1" } } } }));
  expect(page.items.map((row) => [row.number, row.closed_at])).toEqual([[5, BASE - 10 * 60_000]]);
  expect(page.next).toBe("c1");
  expect(parseClosedPulls(JSON.stringify({ data: { search: { nodes: [], pageInfo: { hasNextPage: false, endCursor: null } } } })).next).toBeNull();
  expect(() => parseClosedPulls(JSON.stringify({ data: null, errors: [{ message: "rate limited" }] }))).toThrow("rate limited");
});

test("閉じた PR は、持っている結果だけで足りれば GitHub に問い合わせず、閉じた時刻の新しい順に返す", async () => {
  const seen: string[][] = [];
  // 7 は後から更新された（コメントが付いた）が、閉じたのは一番古い
  const pulls = [pull(1), closedPull(2, 30), closedPull(3, 10, 10, "CLOSED"), closedPull(4, 20), closedPull(5, 40), closedPull(7, 50, 1)];
  const work = new Work(async (args) => {
    seen.push(args);
    return { code: 0, stdout: isPulls(args) ? reply("pullRequests", pulls) : reply("issues", []), stderr: "" };
  });
  expect(work.heldClosed("o/a", null, 3)).toEqual({ pulls: [], more: false, enough: false });
  await work.poll("o/a");
  const polled = seen.length;
  const top = work.heldClosed("o/a", null, 3);
  expect(top.pulls.map((row) => [row.number, row.state])).toEqual([[3, "closed"], [4, "merged"], [2, "merged"]]);
  expect(top.more).toBe(true);
  // 持っている結果はリポジトリの PR を全部持っているので、続きも持っている結果から返す
  const rest = await work.closedPulls("o/a", { at: BASE - 30 * 60_000, number: 2 }, 10);
  expect(rest?.pulls.map((row) => row.number)).toEqual([5, 7]);
  expect(rest?.more).toBe(false);
  // 同じ時刻なら番号の小さい側が手前
  expect((await work.closedPulls("o/a", { at: BASE - 30 * 60_000, number: 3 }, 1))?.pulls.map((row) => row.number)).toEqual([2]);
  expect(seen.length).toBe(polled);
});

test("持っている結果で足りなければ、読んだ所までの一番古い更新以前を問い合わせ、読んだ分を最後に使ってから 1 分間持つ", async () => {
  let clock = BASE;
  const seen: string[][] = [];
  // 持っている結果は上限の 100 件（更新が新しい 100 件）。閉じた PR はほかに、更新の古いものが 120 件ある
  const recent = Array.from({ length: 100 }, (_, i) => closedPull(1000 + i, i, i));
  const older = Array.from({ length: 120 }, (_, i) => closedPull(500 + i, 200 + i, 200 + i));
  const all = [...recent, ...older];
  let fail = false;
  const work = new Work(async (args) => {
    seen.push(args);
    if (isClosedQuery(args)) return fail ? { code: 1, stdout: "", stderr: "HTTP 502" } : { code: 0, stdout: closedPage(args, all, 50), stderr: "" };
    return { code: 0, stdout: isPulls(args) ? replyMore(recent) : reply("issues", []), stderr: "" };
  }, () => clock);
  await work.poll("o/a");
  const closedCalls = () => seen.filter(isClosedQuery);
  // 直近は持っている結果から
  expect((await work.closedPulls("o/a", null, 10))?.pulls.map((row) => row.number)).toEqual(Array.from({ length: 10 }, (_, i) => 1000 + i));
  expect(closedCalls().length).toBe(0);
  // 持っている結果の一番古い更新（99 分前）より前に閉じたものは、その更新から先を 1 ページ問い合わせる
  const last = recent.at(-1)!;
  const page = await work.closedPulls("o/a", { at: Date.parse(last.closedAt), number: last.number }, 10);
  expect(page?.pulls.map((row) => row.number)).toEqual(Array.from({ length: 10 }, (_, i) => 500 + i));
  expect(page?.more).toBe(true);
  expect(closedCalls().length).toBe(1);
  expect(argOf(closedCalls()[0]!, "q")).toBe("repo:o/a is:pr is:closed sort:updated-desc updated:<=2026-11-09T22:21:00Z");
  expect(argOf(closedCalls()[0]!, "cursor")).toBeUndefined();
  // 続きは読んだ分から返す
  clock += 50_000;
  expect((await work.closedPulls("o/a", { at: BASE - 209 * 60_000, number: 509 }, 10))?.pulls.map((row) => row.number)).toEqual(Array.from({ length: 10 }, (_, i) => 510 + i));
  expect(closedCalls().length).toBe(1);
  // 足りなければ、読んだ所までの一番古い更新以前を、カーソルを使わずに読む。最後まで読むと more は false
  clock += 50_000;
  const tail = await work.closedPulls("o/a", { at: BASE - 309 * 60_000, number: 609 }, 50);
  expect(tail?.pulls.map((row) => row.number)).toEqual(Array.from({ length: 10 }, (_, i) => 610 + i));
  expect(tail?.more).toBe(false);
  expect(closedCalls().map((args) => /updated:<=(\S+)/.exec(argOf(args, "q")!)?.[1])).toEqual(["2026-11-09T22:21:00Z", "2026-11-09T19:52:00Z", "2026-11-09T19:03:00Z"]);
  expect(closedCalls().every((args) => argOf(args, "cursor") === undefined)).toBe(true);
  // 最後に使ってから 1 分を過ぎたら捨てて、初めから読み直す。失敗したら null
  clock += 61_000;
  fail = true;
  const original = console.error;
  console.error = () => {};
  try {
    expect(await work.closedPulls("o/a", { at: BASE - 209 * 60_000, number: 509 }, 10)).toBeNull();
  } finally {
    console.error = original;
  }
  expect(argOf(closedCalls().at(-1)!, "cursor")).toBeUndefined();
  // 期限を過ぎた読んだ分は、見回り（poll）で消す
  clock += 61_000;
  fail = false;
  await work.poll("o/a");
  expect((work as unknown as { scans: Map<string, unknown> }).scans.size).toBe(0);
});

test("持っている結果に閉じた PR がなければ、見回りで直近の分を GitHub から 1 ページ読んで持つ。閉じた時刻のない PR は返さない", async () => {
  let clock = BASE;
  const seen: string[][] = [];
  const open = Array.from({ length: 100 }, (_, i) => ({ ...pull(2000 + i), updatedAt: new Date(BASE - i * 60_000).toISOString() }));
  const closed = [closedPull(10, 200), closedPull(11, 150), { ...closedPull(12, 120), closedAt: null, mergedAt: null, state: "CLOSED" }, closedPull(13, 300)];
  let fail = false;
  const work = new Work(async (args) => {
    seen.push(args);
    if (isClosedQuery(args)) return fail ? { code: 1, stdout: "", stderr: "HTTP 502" } : { code: 0, stdout: closedPage(args, closed, 50), stderr: "" };
    return { code: 0, stdout: isPulls(args) ? replyMore(open) : reply("issues", []), stderr: "" };
  }, () => clock);
  const searches = () => seen.filter(isClosedQuery).length;
  // まだ見回っていなければ、何も読まない
  expect(work.recentClosed("o/a")).toEqual({ pulls: [], more: false });
  // 見回りは直近の閉じた PR の読みを待たずに終わり、終わったらリビジョンを上げて知らせる
  const told: string[] = [];
  work.onChange((repo) => told.push(repo));
  await work.poll("o/a");
  const rev = work.rev("o/a");
  await work.recentSettled("o/a");
  expect(work.rev("o/a")).toBe(rev + 1);
  expect(told).toEqual(["o/a", "o/a"]);
  expect(work.heldClosed("o/a", null, 3)).toMatchObject({ pulls: [], more: true, enough: false });
  expect(searches()).toBe(1);
  // 見回りで読んだ分を返し、GitHub には問い合わせない
  const top = work.recentClosed("o/a");
  expect(top.pulls.map((row) => row.number)).toEqual([11, 10, 13]);
  expect(top.more).toBe(false);
  expect(work.recentClosed("o/a")).toEqual(top);
  expect(searches()).toBe(1);
  // 5 分の間は、見回っても読み直さない。過ぎたら読み直す。失敗しても前に読んだ分を返し、また 5 分は読まない
  clock += 4 * 60_000;
  await pollAll(work, "o/a");
  expect(searches()).toBe(1);
  clock += 2 * 60_000;
  fail = true;
  const original = console.error;
  console.error = () => {};
  try {
    await pollAll(work, "o/a");
    expect(searches()).toBe(2);
    expect(work.recentClosed("o/a").pulls.map((row) => row.number)).toEqual([11, 10, 13]);
    clock += 60_000;
    await pollAll(work, "o/a");
    expect(searches()).toBe(2);
  } finally {
    console.error = original;
  }
});

test("見回りは直近の閉じた PR の読みを待たずに、マージされた PR の変化を返す", async () => {
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  let pulls: object[] = Array.from({ length: 100 }, (_, i) => ({ ...pull(2000 + i), updatedAt: new Date(BASE - i * 60_000).toISOString() }));
  const work = new Work(async (args) => {
    if (isClosedQuery(args)) {
      await held;
      return { code: 0, stdout: closedPage(args, [], 50), stderr: "" };
    }
    return { code: 0, stdout: isPulls(args) ? replyMore(pulls) : reply("issues", []), stderr: "" };
  });
  await work.poll("o/a");
  // 2000 がマージされた。閉じた PR の読みは止めたまま
  pulls = [{ ...closedPull(2000, 0, 0) }, ...pulls.slice(1)];
  const changes = await work.poll("o/a");
  expect(changes.map((change) => [change.pull.number, change.state])).toEqual([[2000, "merged"]]);
  release();
  await work.recentSettled("o/a");
});

test("1 件も返らないページは読み終えた扱い。issue だけが変わっても読んだ分は使い回す。開き直した PR は直近の閉じた PR に出さない", async () => {
  let clock = BASE;
  const seen: string[][] = [];
  let issues: object[] = [];
  let pulls: object[] = [...Array.from({ length: 99 }, (_, i) => ({ ...pull(2000 + i), updatedAt: new Date(BASE - i * 60_000).toISOString() })), closedPull(7, 99, 99)];
  let empty = false;
  const closed = [closedPull(8, 150), closedPull(9, 200), closedPull(10, 250)];
  const work = new Work(async (args) => {
    seen.push(args);
    if (isClosedQuery(args)) {
      // 1 件もなく、続きがあると返す（GitHub の検索が返すことがある）
      if (empty) return { code: 0, stdout: JSON.stringify({ data: { search: { nodes: [], pageInfo: { hasNextPage: true, endCursor: "x" } } } }), stderr: "" };
      return { code: 0, stdout: closedPage(args, closed, 2), stderr: "" };
    }
    return { code: 0, stdout: isPulls(args) ? replyMore(pulls) : reply("issues", issues), stderr: "" };
  }, () => clock);
  const searches = () => seen.filter(isClosedQuery).length;
  await pollAll(work, "o/a");
  expect(work.recentClosed("o/a").pulls.map((row) => row.number)).toEqual([7, 8, 9]);
  const after = searches();
  // issue だけが変わった見回りの後も、読んだ分の続きから読む（初めから読み直さない）
  issues = [{ number: 1, title: "t", state: "OPEN", url: "u", assignees: { nodes: [] }, labels: { nodes: [] }, updatedAt: "2026-11-09T00:00:00Z" }];
  await work.poll("o/a");
  const deeper = await work.closedPulls("o/a", { at: BASE - 200 * 60_000, number: 9 }, 1);
  expect(deeper?.pulls.map((row) => row.number)).toEqual([10]);
  expect(searches()).toBe(after);
  // 7 を開き直した。見回りで読んだ分に残っていても出さない
  pulls = [{ ...pull(7), updatedAt: new Date(BASE).toISOString() }, ...pulls.slice(0, 99)];
  await work.poll("o/a");
  expect(work.recentClosed("o/a").pulls.map((row) => row.number)).not.toContain(7);
  // 1 件も返らないページで止まる（投げない）
  empty = true;
  clock += 2 * 60_000;
  const page = await work.closedPulls("o/a", { at: BASE - 250 * 60_000, number: 10 }, 3);
  expect(page).toEqual({ pulls: [], more: false });
});

test("返せなかった項目のあるページでは、読んだ所を進めず、読み終えたとも見なさない", async () => {
  const seen: string[][] = [];
  const open = Array.from({ length: 100 }, (_, i) => ({ ...pull(2000 + i), updatedAt: new Date(BASE - i * 60_000).toISOString() }));
  const work = new Work(async (args) => {
    seen.push(args);
    if (isClosedQuery(args)) return { code: 0, stdout: JSON.stringify({ data: { search: { nodes: [closedPull(10, 200), null], pageInfo: { hasNextPage: false, endCursor: null } } } }), stderr: "" };
    return { code: 0, stdout: isPulls(args) ? replyMore(open) : reply("issues", []), stderr: "" };
  });
  const original = console.error;
  console.error = () => {};
  try {
    await pollAll(work, "o/a");
    // 見回りで読んだ 1 ページは欠けていたので、並べられる PR がなく、読めなかった扱い
    expect(work.recentClosed("o/a")).toEqual({ pulls: [], more: true });
    // 続けて読んでも、同じ所（持っている結果の一番古い更新）から読み直す
    expect(await work.closedPulls("o/a", null, 3)).toBeNull();
  } finally {
    console.error = original;
  }
  const qs = seen.filter(isClosedQuery).map((args) => argOf(args, "q"));
  expect(qs).toEqual(["repo:o/a is:pr is:closed sort:updated-desc updated:<=2026-11-09T22:21:00Z", "repo:o/a is:pr is:closed sort:updated-desc updated:<=2026-11-09T22:21:00Z"]);
});

test("見回りで返せなかった PR があった結果は、全部持っているとも、一番古い更新より後を全部持っているとも見なさない", async () => {
  const pulls: Array<object | null> = [closedPull(3, 10), null];
  const work = new Work(async (args) => {
    if (isClosedQuery(args)) return { code: 0, stdout: closedPage(args, [closedPull(3, 10), closedPull(4, 20)], 50), stderr: "" };
    return { code: 0, stdout: isPulls(args) ? reply("pullRequests", pulls) : reply("issues", []), stderr: "" };
  });
  const original = console.error;
  console.error = () => {};
  try {
    await pollAll(work, "o/a");
  } finally {
    console.error = original;
  }
  expect(work.get("o/a")).toMatchObject({ pulls_whole: false, pulls_complete: false });
  expect(work.heldClosed("o/a", null, 3).enough).toBe(false);
  // 見回りで初めから読んだ分を返す
  expect(work.recentClosed("o/a").pulls.map((row) => row.number)).toEqual([3, 4]);
});