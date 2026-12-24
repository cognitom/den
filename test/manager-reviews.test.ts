// manager のテスト: レビューの記録とマージの判定。下ごしらえは manager-harness.ts。
import { expect, test } from "bun:test";
import { join } from "node:path";
import { reviewSummary } from "../src/state/findings.ts";
import { acceptedText, splitText } from "../src/desk/question-desk.ts";
import { callTool } from "../src/mcp/tools.ts";
import { append, appendSubagent, bash, bashResult, closing, code, fakeGh, h, issueNode, manager, mergeEventsOf, online, quietly, repo, tool, toolResult, useManagerHarness } from "./manager-harness.ts";

useManagerHarness();

/** PR（createdAt は 2026-11-05）が作成された後の時刻。den の時計をここへ進めてから付けたマージ権は、PR が作成された後に付けたマージ権。 */
const AFTER_PULLS = Date.parse("2026-11-06T00:00:00Z");
/** レビューのスキルの呼び出しと結果。 */
const reviewCall = (id: string, args: string | undefined, error = false) => [tool(id, "Skill", { skill: "code-review", ...(args === undefined ? {} : { args }) }), toolResult(id, "ok", error)];
/** `record_findings` の呼び出しと結果（PR の回。指摘なし）。 */
const findingsCall = (id: string, pull: number) => [
  tool(id, "mcp__plugin_den_den__record_findings", { repo: "a", issue: 90, pr: pull, findings: [] }),
  toolResult(id, JSON.stringify({ repo: "a", repo_full: "o/a", issue: 90, round: 1, pr: pull, findings: [], findings_rev: 1 })),
];
const undecided = (pull: number, refs: string) => ({
  decision: "deny" as const,
  reason: `PR #${pull} のレビューに未定の指摘（${refs}）が残っているのでブロックしました。set_finding で採用か見送りなどに決めてから、マージし直してください`,
});
const noReview = (pull: number) => ({
  decision: "deny" as const,
  reason: `PR #${pull} のレビューがないのでブロックしました。code-review スキルを PR の番号を付けて呼ぶか（/code-review ${pull}）、PR を作成していないほかの人格にレビューを頼み、record_findings で pr を付けて記録してもらってください。PR の作成者でないアカウントが GitHub でレビューしていれば、import_github_reviews で取り込んでもかまいません`,
});

test("レビューのない PR は止める。PR を対象にレビューのスキルを呼んだ後は、自分が作成した PR も通す", async () => {
  fakeGh({ "o/a": [closing(85, [90]), closing(86, [90]), closing(87, [90])] });
  const den = await manager([repo("a")]);
  await den.powerDesk.turnOn("a");
  await den.githubDesk.pollWork();
  await append("a", "000000a0-session", bash("c1", "gh pr create --fill"), bashResult("c1", "https://github.com/o/a/pull/85"));
  await den.tick();
  h.clock = AFTER_PULLS;
  const check = (command: string) => den.mergeDesk.mergeCheck("000000a0-session", command, "/p/a");
  for (const mode of ["all", "issues"] as const) {
    await den.mergeDesk.setMerge("a", mode, [90]);
    expect(await check("gh pr merge 85")).toEqual(noReview(85));
  }
  expect((await den.eventDesk.get("a")).events[0]).toMatchObject({ text: "レビューがないので停止（PR #85）", tags: ["den", "alert"], url: "https://github.com/o/a/pull/85" });
  // 見回りの前でも、レビューの直後のマージは、トランスクリプトを読んでから決める
  await append("a", "000000a0-session", ...reviewCall("r1", "high 85 --comment"));
  expect(await check("gh pr merge 85")).toEqual({ decision: "allow" });
  expect((await den.eventDesk.get("a")).events.find((event) => event.tool === "Skill")).toMatchObject({ kind: "tool", text: "code-review を使った（high 85 --comment）", url: "https://github.com/o/a/pull/85" });
  // 対象が PR と読めない呼び出し、ほかの PR の呼び出し、失敗した呼び出しは、その PR のレビューにしない
  await append("a", "000000a0-session", ...reviewCall("r2", undefined), ...reviewCall("r3", "high --max-findings 86"), ...reviewCall("r4", "85"), ...reviewCall("r5", "86", true));
  expect(await check("gh pr merge 86")).toEqual(noReview(86));
  // サブエージェントが呼んだレビューも、URL で指した PR のレビューにする
  await appendSubagent("a", "000000a0-session", "rev", { agentType: "general-purpose", description: "レビュー" }, reviewCall("s1", "https://github.com/o/a/pull/86"));
  expect(await check("gh pr merge 86")).toEqual({ decision: "allow" });
  expect(await check("gh pr merge 87")).toEqual(noReview(87));
  // 利用者がセッションで打ったスラッシュコマンドも、レビューにする
  const typed = (args: string) => ({ type: "user", timestamp: new Date(900_000).toISOString(), message: { role: "user", content: `<command-message>code-review</command-message>\n<command-name>/code-review</command-name>\n<command-args>${args}</command-args>` } });
  await append("a", "000000a0-session", typed("high"), typed("87 --comment"));
  expect(await check("gh pr merge 87")).toEqual({ decision: "allow" });
});

test("レビューの記録がなく、トランスクリプトを読み切れなかったときは、レビューがないとは言わず、待ってからマージし直すように返す", async () => {
  fakeGh({ "o/a": [closing(85, [90])] });
  const den = await manager([repo("a")]);
  await den.powerDesk.turnOn("a");
  await den.githubDesk.pollWork();
  h.clock = AFTER_PULLS;
  await den.mergeDesk.setMerge("a", "all", undefined);
  const inner = den.transcriptDesk;
  const catchUp = inner.catchUpTranscripts.bind(inner);
  inner.catchUpTranscripts = async () => {
    throw new Error("読めない");
  };
  await quietly(async () => {
    expect(await den.mergeDesk.mergeCheck("000000a0-session", "gh pr merge 85", "/p/a")).toEqual({
      decision: "deny",
      reason: "PR #85 のレビューを確かめきれなかったのでブロックしました。レビュー済みなら、レビューし直さずに、少し待ってからマージし直してください",
    });
  });
  expect((await den.eventDesk.get("a")).events[0]).toMatchObject({ text: "レビューを確かめきれないので停止（PR #85）", tags: ["den", "alert"] });
  // 読み切れたら、レビューがないと返す
  inner.catchUpTranscripts = catchUp;
  expect(await den.mergeDesk.mergeCheck("000000a0-session", "gh pr merge 85", "/p/a")).toEqual(noReview(85));
});

test("トランスクリプトを読めなかったときは、待ってからマージし直すようにではなく、読めなかった理由を添えて返す", async () => {
  fakeGh({ "o/a": [closing(85, [90])] });
  const den = await manager([repo("a")]);
  await den.powerDesk.turnOn("a");
  await den.githubDesk.pollWork();
  h.clock = AFTER_PULLS;
  await den.mergeDesk.setMerge("a", "all", undefined);
  const write = h.events!.addFromTranscript.bind(h.events!);
  h.events!.addFromTranscript = () => {
    throw new Error("database or disk is full");
  };
  await append("a", "000000a0-session", bash("s1", "sudo ls"));
  const reason = "PR #85 のレビューを確かめきれなかったのでブロックしました。トランスクリプトを読めません（database or disk is full）。レビュー済みなら、レビューし直さずに、コンソールの持ち主にこの理由を知らせてください";
  await quietly(async () => {
    expect(await den.mergeDesk.mergeCheck("000000a0-session", "gh pr merge 85", "/p/a")).toEqual({ decision: "deny", reason });
  });
  expect((await den.eventDesk.get("a")).events[0]).toMatchObject({ text: "トランスクリプトを読めないので停止（PR #85）", tags: ["den", "alert"] });
  // 読めるようになったら、レビューがないと返す
  h.events!.addFromTranscript = write;
  expect(await den.mergeDesk.mergeCheck("000000a0-session", "gh pr merge 85", "/p/a")).toEqual(noReview(85));
});

test("PR を作成した人格でもマージする人格でもない人格が record_findings で記録した PR は通す。サブエージェントが作成した PR は、呼んだ人格の PR", async () => {
  fakeGh({ "o/a": [closing(85, [90]), closing(86, [90]), closing(87, [90])] });
  const den = await manager([repo("a")]);
  await den.powerDesk.turnOn("a");
  const worker = await den.powerDesk.split("a", "担当", "", null);
  await den.githubDesk.pollWork();
  h.clock = AFTER_PULLS;
  await den.mergeDesk.setMerge("a", "all", undefined);
  const check = (command: string) => den.mergeDesk.mergeCheck("000000a0-session", command, "/p/a");
  // マージする人格の記録は、レビューにしない
  await append("a", "000000a0-session", ...findingsCall("f1", 85));
  expect(await check("gh pr merge 85")).toEqual(noReview(85));
  // ほかの人格の記録は、レビューにする。判定で読むのはマージする人格のトランスクリプトだけで、ほかの人格の記録は見回りで読んだものを見る
  await append("a", worker.session_id!, ...findingsCall("f2", 85));
  expect(await check("gh pr merge 85")).toEqual(noReview(85));
  await den.tick();
  expect(await check("gh pr merge 85")).toEqual({ decision: "allow" });
  // PR を作成した人格の記録は、レビューにしない。サブエージェントが作成した PR も同じ
  await append("a", worker.session_id!, bash("c1", "gh pr create --fill"), bashResult("c1", "https://github.com/o/a/pull/86"), ...findingsCall("f3", 86));
  await appendSubagent("a", worker.session_id!, "dev", { agentType: "general-purpose", description: "実装" }, [bash("c2", "gh pr create --fill"), bashResult("c2", "https://github.com/o/a/pull/87")]);
  await append("a", worker.session_id!, ...findingsCall("f4", 87));
  await den.tick();
  expect(await check("gh pr merge 86")).toEqual(noReview(86));
  expect(await check("gh pr merge 87")).toEqual(noReview(87));
});

test("ほかの人格が記録した回でも、ほかのエージェントと利用者の指摘しかない回はレビューにしない。人格の指摘か、指摘のない回ならレビューにする", async () => {
  fakeGh({ "o/a": [closing(85, [90]), closing(86, [90])] });
  const den = await manager([repo("a")]);
  await den.powerDesk.turnOn("a");
  const worker = await den.powerDesk.split("a", "担当", "", null);
  await den.githubDesk.pollWork();
  h.clock = AFTER_PULLS;
  await den.mergeDesk.setMerge("a", "all", undefined);
  const check = (command: string) => den.mergeDesk.mergeCheck("000000a0-session", command, "/p/a");
  // 担当が record_findings で記録し、その呼び出しと結果がトランスクリプトに残る
  const recorded = async (id: string, pull: number, findings: Array<Record<string, unknown>>) => {
    const result = await den.questionDesk.recordFindings("a", 90, undefined, pull, findings);
    await append("a", worker.session_id!, tool(id, "mcp__plugin_den_den__record_findings", { repo: "a", issue: 90, pr: pull, findings }), toolResult(id, JSON.stringify(result)));
    return result.findings.map((finding) => finding.ref);
  };
  const decline = (refs: string[]) => Promise.all(refs.map((ref) => den.questionDesk.setFinding("a", ref, "declined", "見送る", undefined)));
  // agent には名前か URL が要る
  await expect(den.questionDesk.recordFindings("a", 90, undefined, 85, [{ source: "agent", summary: "x" }])).rejects.toMatchObject({ code: "invalid" });
  await decline(await recorded("f1", 85, [{ source: "agent", source_name: "https://claude.ai/code/session_x", summary: "エージェントの指摘" }, { source: "user", summary: "利用者の指摘" }]));
  await den.tick();
  expect(await check("gh pr merge 85")).toEqual(noReview(85));
  // 人格の指摘のある回はレビューにする
  await decline(await recorded("f2", 85, [{ source: "agent", source_name: "調べ役", summary: "もう一つ" }, { source: "persona", source_name: "担当", summary: "人格の指摘" }]));
  await den.tick();
  expect(await check("gh pr merge 85")).toEqual({ decision: "allow" });
  // 指摘のない回もレビューにする
  await recorded("f3", 86, []);
  await den.tick();
  expect(await check("gh pr merge 86")).toEqual({ decision: "allow" });
  // 一覧では、出どころと名前がそのまま出る
  const rounds = (await den.questionDesk.listFindings("a", 90, 85)).rounds;
  expect(rounds[0]!.findings.map(({ source, source_name }) => ({ source, source_name }))).toEqual([
    { source: "agent", source_name: "https://claude.ai/code/session_x" },
    { source: "user", source_name: null },
  ]);
});

/**
 * PR のレビューの問い合わせに `reviews`（PR の作成者は `author`）で答え、ほかの問い合わせは前の `gh` に任せる。
 * 行ごとの指摘の続きの問い合わせには `more`（レビューの id ごと）で答える。聞かれたレビューの問い合わせの数を返す。
 */
function reviewsGh(reviews: () => object[], author: string | null = "cognitom-bot", more: Record<string, object[]> = {}) {
  const inner = h.gh;
  const asked = { reviews: 0, comments: 0 };
  h.gh = async (args) => {
    const query = args.find((arg) => arg.startsWith("query="))!;
    const reply = (data: object) => ({ code: 0, stdout: JSON.stringify({ data }), stderr: "" });
    if (query.includes("reviews(first")) {
      asked.reviews++;
      return reply({ repository: { pullRequest: { author: author === null ? null : { login: author }, reviews: { nodes: reviews(), pageInfo: { hasNextPage: false } } } } });
    }
    if (query.includes("node(id:")) {
      asked.comments++;
      const id = args.find((arg) => arg.startsWith("id="))!.slice(3);
      return reply({ node: { comments: { nodes: more[id] ?? [], pageInfo: { hasNextPage: false } } } });
    }
    return inner(args);
  };
  return asked;
}

/** GitHub のレビューの 1 件。`comments` は行ごとの指摘。 */
const ghReview = (id: number, account: string, body: string, comments: object[], state = "COMMENTED", next = false) => ({
  id: `R${id}`,
  state,
  url: `https://github.com/o/a/pull/85#pullrequestreview-${id}`,
  body,
  author: { login: account },
  comments: { nodes: comments, pageInfo: next ? { hasNextPage: true, endCursor: `c${id}` } : { hasNextPage: false } },
});
const ghComment = (id: number, body: string, path = "src/a.ts", line: number | null = 10, replyTo: object | null = null) => ({
  url: `https://github.com/o/a/pull/85#discussion_r${id}`,
  body,
  path,
  line,
  originalLine: 7,
  replyTo,
});

test("GitHub のレビューの行ごとの指摘と全体へのコメントを、1 回の呼び出しで 1 つの回に取り込む。続けて呼んでも増えない。PR の作成者でないアカウントのレビューの回だけで、マージの判定のレビューが通る", async () => {
  fakeGh({ "o/a": [Object.assign(closing(85, [90]), { author: { login: "cognitom-bot" } })] });
  let reviews: object[] = [
    ghReview(1, "alice", "", [ghComment(11, "ここは null を返しうる\n\n詳しくは…"), ghComment(12, "返事", "src/a.ts", 10, { id: "x" }), ghComment(13, "  ")]),
    ghReview(2, "alice", "全体に読みやすい", []),
    ghReview(3, "alice", "書きかけ", [ghComment(31, "まだ")], "PENDING"),
  ];
  const asked = reviewsGh(() => reviews);
  const den = await manager([repo("a")]);
  await den.powerDesk.turnOn("a");
  await den.githubDesk.pollWork();
  h.clock = AFTER_PULLS;
  await den.mergeDesk.setMerge("a", "all", undefined);
  const check = () => den.mergeDesk.mergeCheck("000000a0-session", "gh pr merge 85", "/p/a");
  expect(await check()).toEqual(noReview(85));
  const first = await den.questionDesk.importGithubReviews("a", 90, 85);
  expect(first).toMatchObject({ repo: "a", repo_full: "o/a", issue: 90, round: 1, pr: 85, author: "cognitom-bot" });
  expect(first.findings.map(({ ref, source, source_name, source_url, summary, scene, state }) => ({ ref, source, source_name, source_url, summary, scene, state }))).toEqual([
    {
      ref: "#85-a",
      source: "github",
      source_name: "alice",
      source_url: "https://github.com/o/a/pull/85#discussion_r11",
      summary: "ここは null を返しうる",
      scene: "src/a.ts:10\nここは null を返しうる\n\n詳しくは…",
      state: "open",
    },
    { ref: "#85-b", source: "github", source_name: "alice", source_url: "https://github.com/o/a/pull/85#pullrequestreview-2", summary: "全体に読みやすい", scene: "全体に読みやすい", state: "open" },
  ]);
  // 続けて呼んでも、新しいものがなければ回を作らない
  const again = await den.questionDesk.importGithubReviews("a", 90, 85);
  expect(again).toMatchObject({ round: null, findings: [] });
  expect((await den.questionDesk.listFindings("a", 90, undefined)).rounds.map((round) => round.findings.length)).toEqual([2]);
  expect(asked.reviews).toBe(2);
  // 取り込んだ回だけで、レビューは通る（未定の指摘は決める）
  expect(await check()).toEqual(undecided(85, "#85-a、#85-b"));
  for (const ref of ["#85-a", "#85-b"]) await den.questionDesk.setFinding("a", ref, "accepted", undefined, undefined);
  expect(await check()).toEqual({ decision: "allow" });
  // 後から付いたものだけを、次の回にする
  reviews = [...reviews, ghReview(4, "bob", "", [ghComment(41, "名前が分かりにくい", "src/b.ts", null)])];
  const later = await den.questionDesk.importGithubReviews("a", 90, 85);
  expect(later.round).toBe(2);
  expect(later.findings.map(({ ref, source_name, scene }) => ({ ref, source_name, scene }))).toEqual([{ ref: "#85-c", source_name: "bob", scene: "src/b.ts:7\n名前が分かりにくい" }]);
  // record_findings では、出どころを github にできない
  await expect(den.questionDesk.recordFindings("a", 90, undefined, 85, [{ source: "github", source_name: "alice", summary: "x" }])).rejects.toMatchObject({ code: "invalid" });
});

test("本文のない Approve は指摘にせず、ほかに指摘がなければ指摘のない回を 1 つ作る。作成者でないアカウントの Approve の回だけで、マージの判定のレビューが通る。2 度取り込まない", async () => {
  fakeGh({ "o/a": [Object.assign(closing(85, [90]), { author: { login: "cognitom-bot" } })] });
  let reviews: object[] = [ghReview(1, "cognitom-bot", "", [], "APPROVED"), ghReview(2, "alice", "", [], "APPROVED"), ghReview(3, "bob", "", [], "COMMENTED")];
  reviewsGh(() => reviews);
  const den = await manager([repo("a")]);
  await den.powerDesk.turnOn("a");
  await den.githubDesk.pollWork();
  h.clock = AFTER_PULLS;
  await den.mergeDesk.setMerge("a", "all", undefined);
  const check = () => den.mergeDesk.mergeCheck("000000a0-session", "gh pr merge 85", "/p/a");
  const url = (id: number) => `https://github.com/o/a/pull/85#pullrequestreview-${id}`;
  const first = await den.questionDesk.importGithubReviews("a", 90, 85);
  expect(first).toMatchObject({ round: 1, findings: [], approvals: [{ account: "cognitom-bot", url: url(1) }, { account: "alice", url: url(2) }] });
  expect(await den.questionDesk.importGithubReviews("a", 90, 85)).toMatchObject({ round: null, findings: [], approvals: [] });
  expect((await den.questionDesk.listFindings("a", 90, undefined)).rounds.map(({ round, approvals, findings }) => ({ round, approvals, findings }))).toEqual([
    { round: 1, approvals: [{ account: "cognitom-bot", url: url(1) }, { account: "alice", url: url(2) }], findings: [] },
  ]);
  expect(await check()).toEqual({ decision: "allow" });
  // 指摘があれば、Approve はその回に含め、別の回は作らない
  reviews = [...reviews, ghReview(4, "carol", "", [], "APPROVED"), ghReview(5, "carol", "", [ghComment(51, "ここだけ直す")])];
  const later = await den.questionDesk.importGithubReviews("a", 90, 85);
  expect(later).toMatchObject({ round: 2, approvals: [{ account: "carol", url: url(4) }] });
  expect(later.findings.map((finding) => finding.summary)).toEqual(["ここだけ直す"]);
  expect((await den.questionDesk.listFindings("a", 90, undefined)).rounds).toHaveLength(2);
});

test("PR の作成者だけが Approve した回は、マージの判定のレビューにしない", async () => {
  fakeGh({ "o/a": [Object.assign(closing(85, [90]), { author: { login: "cognitom-bot" } })] });
  reviewsGh(() => [ghReview(1, "cognitom-bot", "", [], "APPROVED")]);
  const den = await manager([repo("a")]);
  await den.powerDesk.turnOn("a");
  await den.githubDesk.pollWork();
  h.clock = AFTER_PULLS;
  await den.mergeDesk.setMerge("a", "all", undefined);
  expect((await den.questionDesk.importGithubReviews("a", 90, 85)).round).toBe(1);
  expect(await den.mergeDesk.mergeCheck("000000a0-session", "gh pr merge 85", "/p/a")).toEqual(noReview(85));
});

test("GitHub のレビューの要約は、コードフェンスの行・HTML のコメント・Markdown の記号だけの行を飛ばした最初の行。フェンスの中の行は、外に行がないときだけ", () => {
  expect(reviewSummary("```suggestion\nconst x = 1;\n```\nここは定数にする")).toBe("ここは定数にする");
  expect(reviewSummary("<!-- bot: id=1\n続き -->\n\n> \n---\n## 名前が分かりにくい")).toBe("## 名前が分かりにくい");
  expect(reviewSummary("<!-- 印 --> 行の中のコメントを除く")).toBe("行の中のコメントを除く");
  expect(reviewSummary("```suggestion\nreturn null;\n```")).toBe("return null;");
  expect(reviewSummary("<!-- だけ -->")).toBe("<!-- だけ -->");
});

test("PR の作成者のアカウントのレビューだけを取り込んだ回は、マージの判定のレビューにしない。作成者が分からないときも", async () => {
  fakeGh({ "o/a": [Object.assign(closing(85, [90]), { author: { login: "cognitom-bot" } }), closing(86, [90])] });
  reviewsGh(() => [ghReview(1, "Cognitom-Bot", "自分で見た", [ghComment(11, "直す")])]);
  const den = await manager([repo("a")]);
  await den.powerDesk.turnOn("a");
  await den.githubDesk.pollWork();
  h.clock = AFTER_PULLS;
  await den.mergeDesk.setMerge("a", "all", undefined);
  await den.questionDesk.importGithubReviews("a", 90, 85);
  for (const ref of ["#85-a", "#85-b"]) await den.questionDesk.setFinding("a", ref, "accepted", undefined, undefined);
  expect(await den.mergeDesk.mergeCheck("000000a0-session", "gh pr merge 85", "/p/a")).toEqual(noReview(85));
  // 作成者の分からない PR（#86）は、ほかのアカウントのレビューでも数えない
  reviewsGh(() => [{ ...ghReview(2, "alice", "見た", []), url: "https://github.com/o/a/pull/86#pullrequestreview-2" }], null);
  expect((await den.questionDesk.importGithubReviews("a", 90, 86)).findings).toHaveLength(1);
  await den.questionDesk.setFinding("a", "#86-a", "accepted", undefined, undefined);
  expect(await den.mergeDesk.mergeCheck("000000a0-session", "gh pr merge 86", "/p/a")).toEqual(noReview(86));
});

test("GitHub のレビューの行ごとの指摘が 1 ページに収まらなければ、続きも取り込む。取得できなければ github_failed で、回を作らない", async () => {
  fakeGh({ "o/a": [Object.assign(closing(85, [90]), { author: { login: "cognitom-bot" } })] });
  const asked = reviewsGh(() => [ghReview(1, "alice", "", [ghComment(11, "一つ目")], "COMMENTED", true)], "cognitom-bot", { R1: [ghComment(12, "二つ目")] });
  const den = await manager([repo("a")]);
  const result = await den.questionDesk.importGithubReviews("a", 90, 85);
  expect(result.findings.map((finding) => finding.summary)).toEqual(["一つ目", "二つ目"]);
  expect(asked.comments).toBe(1);
  h.gh = async () => ({ code: 1, stdout: "", stderr: "HTTP 502" });
  await quietly(async () => {
    await expect(den.questionDesk.importGithubReviews("a", 90, 85)).rejects.toMatchObject({ code: "github_failed" });
  });
  await expect(den.questionDesk.importGithubReviews("a", 90, undefined)).rejects.toMatchObject({ code: "invalid" });
  expect((await den.questionDesk.listFindings("a", 90, undefined)).rounds).toHaveLength(1);
});

test("スキルの回の引数は、記録した人格（とそのサブエージェント）が、その PR の前のスキルの回より後、その回より前に呼んだ一番新しいレビューのスキルの記録から引く", async () => {
  fakeGh({ "o/a": [closing(85, [90]), closing(86, [90]), closing(87, [90])] });
  const den = await manager([repo("a")]);
  await den.powerDesk.turnOn("a");
  const other = await den.powerDesk.split("a", "担当", "", null);
  await den.githubDesk.pollWork();
  const session = "000000a0-session";
  /** 行の時刻を `at`（ミリ秒）にする。 */
  const at = (ms: number, row: object) => ({ ...row, timestamp: new Date(ms).toISOString() });
  const called = (id: string, args: string, ms: number) => [at(ms, tool(id, "Skill", { skill: "code-review", args })), at(ms, toolResult(id, "ok"))];
  const recorded = async (id: string, pull: number, findings: Array<Record<string, unknown>>, ms: number, who = session) => {
    const result = await den.questionDesk.recordFindings("a", 90, undefined, pull, findings);
    await append("a", who, at(ms, tool(id, "mcp__plugin_den_den__record_findings", { repo: "a", issue: 90, pr: pull, findings })), at(ms, toolResult(id, JSON.stringify(result))));
    return result.round;
  };
  const listed = () => den.questionDesk.listFindings("a", 90, undefined);
  const argsOf = async (round: number) => (await listed()).rounds.find((row) => row.round === round)!.skill_args;
  await den.tick();
  // 記録の文に引数を残す。den がトランスクリプトを読むまでは、回の引数は null
  await append("a", session, ...called("r1", "high 85", 2_000_000));
  const first = await recorded("f1", 85, [{ source: "skill", summary: "スキルの指摘" }], 2_100_000);
  expect(await argsOf(first)).toBeNull();
  await den.tick();
  expect(await argsOf(first)).toBe("high 85");
  expect((await den.eventDesk.get("a")).events.find((event) => event.tool === "Skill")).toMatchObject({ text: "code-review を使った（high 85）", url: "https://github.com/o/a/pull/85" });
  // 前のスキルの回より前の呼び出しは、次の回には使わない
  const second = await recorded("f2", 85, [{ source: "skill", summary: "もう一つ" }], 2_200_000);
  await den.tick();
  expect(await argsOf(second)).toBeNull();
  // 人格の指摘だけの回は引数を持たず、範囲の区切りにもならない。指摘のない回は引数を持つ
  await append("a", session, ...called("r2", "low 85", 2_300_000), ...called("r3", "medium --include-nits 85", 2_400_000));
  const own = await recorded("f3", 85, [{ source: "persona", summary: "自分の指摘" }], 2_500_000);
  const empty = await recorded("f4", 85, [], 2_600_000);
  await den.tick();
  expect(await argsOf(own)).toBeNull();
  expect(await argsOf(empty)).toBe("medium --include-nits 85");
  // ほかの PR と、ほかの人格の呼び出しは使わない。PR のない回の記録と、記録しなかった呼び出しは、ほかの PR の回の範囲を区切らない
  await append("a", other.session_id!, ...called("o1", "max 86", 2_700_000));
  await append("a", session, ...called("r4", "86", 2_710_000), ...called("r5", "high 87", 2_720_000));
  const noPr = await den.questionDesk.recordFindings("a", 90, undefined, undefined, [{ source: "skill", summary: "PR のない回" }]);
  await append("a", session, at(2_730_000, tool("f5", "mcp__plugin_den_den__record_findings", { repo: "a", issue: 90, findings: [] })), at(2_730_000, toolResult("f5", JSON.stringify(noPr))));
  const later = await recorded("f6", 87, [{ source: "skill", summary: "87 の回" }], 2_800_000);
  await den.tick();
  expect(await argsOf(noPr.round)).toBeNull();
  expect(await argsOf(later)).toBe("high 87");
  // サブエージェントの呼び出しは人格の記録の後に読むが、記録済みの回に付き、コンソールに読み直させる
  const sub = await recorded("f7", 86, [{ source: "skill", summary: "サブエージェントの回" }], 3_100_000);
  await den.tick();
  expect(await argsOf(sub)).toBe("86");
  const before = (await listed()).findings_rev;
  await appendSubagent("a", session, "rev", { agentType: "general-purpose", description: "レビュー" }, called("s1", "xhigh https://github.com/o/a/pull/86", 3_000_000));
  await den.tick();
  expect(await argsOf(sub)).toBe("xhigh https://github.com/o/a/pull/86");
  expect((await listed()).findings_rev).toBe(before + 1);
  // 利用者が打ったスラッシュコマンドの引数も使う
  await append("a", session, at(3_200_000, { type: "user", message: { role: "user", content: "<command-name>/code-review</command-name>\n<command-args>medium 86 --comment</command-args>" } }));
  const slash = await recorded("f8", 86, [{ source: "skill", summary: "打った回" }], 3_300_000);
  await den.tick();
  expect(await argsOf(slash)).toBe("medium 86 --comment");
});

test("PR が作成される前に付けたマージ権は、レビューに指摘か採用が 1 件もなければ止めて、その PR を通すマージ権を外す。後に付けたマージ権は通す", async () => {
  fakeGh({ "o/a": [closing(85, [90]), closing(86, [91]), closing(87, [92])] });
  const den = await manager([repo("a")]);
  await den.powerDesk.turnOn("a");
  await den.githubDesk.pollWork();
  const call = (name: string, args: Record<string, unknown>) => callTool(den, "mcp", name, args);
  const check = (command: string) => den.mergeDesk.mergeCheck("000000a0-session", command, "/p/a");
  const denied = (pull: number, lack: string) => ({
    decision: "deny" as const,
    reason: `PR #${pull} のレビューに${lack}のでブロックし、PR #${pull} を通すマージ権を外しました。数えるのは、record_findings に pr を付けて記録した回の指摘だけで、前からある不具合の指摘（pre_existing）は採用に数えません。コンソールの持ち主に PR を見てもらい、マージ権を付け直してもらってください`,
  });
  await append("a", "000000a0-session", ...reviewCall("r1", "85"), ...reviewCall("r2", "86"), ...reviewCall("r3", "87"));
  // 「すべて」も、PR より前に付けていれば止めて none に戻す
  await den.mergeDesk.setMerge("a", "all", undefined);
  expect(await check("gh pr merge 85")).toEqual(denied(85, "指摘が 1 件もない"));
  expect((await den.eventDesk.get("a")).merge).toMatchObject({ mode: "none", issues: [] });
  expect((await den.eventDesk.get("a")).events.slice(0, 2).map((event) => event.text)).toEqual(["レビューに指摘がないので停止（PR #85）", "マージ権を OFF（PR #85 のレビューに指摘が 1 件もない）"]);
  // 「イシュー」は、その PR を通す番号だけを外す
  await den.mergeDesk.setMerge("a", "issues", [90, 91, 92]);
  // 指摘なしの回だけ
  await call("record_findings", { repo: "a", issue: 90, pr: 85, findings: [] });
  expect(await check("gh pr merge 85")).toEqual(denied(85, "指摘が 1 件もない"));
  expect((await den.eventDesk.get("a")).merge).toMatchObject({ mode: "issues", issues: [91, 92] });
  // 指摘はあるが、採用がない（未定と見送り）
  await call("record_findings", { repo: "a", issue: 91, pr: 86, findings: [{ source: "skill", summary: "一つ目" }, { source: "skill", summary: "二つ目" }] });
  await call("set_finding", { repo: "a", finding: "#86-a", state: "declined", reason: "不要" });
  // 未定が残るうちは、未定で止めて、マージ権は外さない
  expect(await check("gh pr merge 86")).toEqual(undecided(86, "#86-b"));
  expect((await den.eventDesk.get("a")).merge).toMatchObject({ mode: "issues", issues: [91, 92] });
  await call("set_finding", { repo: "a", finding: "#86-b", state: "declined", reason: "不要" });
  expect(await check("gh pr merge 86")).toEqual(denied(86, "採用した指摘が 1 件もない"));
  expect((await den.eventDesk.get("a")).merge).toMatchObject({ mode: "issues", issues: [92] });
  expect((await mergeEventsOf(den, "a"))[0]).toMatchObject({ text: "マージ権を OFF #91（PR #86 のレビューに採用した指摘が 1 件もない）" });
  // 前からある不具合の指摘は、別の issue に分けても採用に数えない
  await den.mergeDesk.setMerge("a", undefined, undefined, { add: 91 });
  await call("record_findings", { repo: "a", issue: 91, pr: 86, findings: [{ source: "skill", summary: "前から", pre_existing: true }] });
  await call("set_finding", { repo: "a", finding: "#86-c", state: "split", split_to: "#101" });
  expect(await check("gh pr merge 86")).toEqual(denied(86, "採用した指摘が 1 件もない"));
  expect((await den.eventDesk.get("a")).merge).toMatchObject({ mode: "issues", issues: [92] });
  // その PR の変更の指摘を分けたら通す
  await den.mergeDesk.setMerge("a", undefined, undefined, { add: 91 });
  await call("record_findings", { repo: "a", issue: 91, pr: 86, findings: [{ source: "skill", summary: "この PR の", pre_existing: false }] });
  await call("set_finding", { repo: "a", finding: "#86-d", state: "split", split_to: "#102" });
  expect(await check("gh pr merge 86")).toEqual({ decision: "allow" });
  await den.mergeDesk.setMerge("a", "issues", [92]);
  // ほかの issue の回でも、その PR の回に採用があれば通す
  await call("record_findings", { repo: "a", issue: 99, pr: 87, findings: [{ source: "skill", summary: "直す" }] });
  await call("record_findings", { repo: "a", issue: 92, pr: 87, findings: [{ source: "skill", summary: "分ける" }] });
  await call("set_finding", { repo: "a", finding: "#87-a", state: "split", split_to: "#100" });
  await call("set_finding", { repo: "a", finding: "#87-b", state: "declined", reason: "不要" });
  expect(await check("gh pr merge 87")).toEqual({ decision: "allow" });
  // 付けた時刻は den.db に保存し、起動し直しても PR より前に付けたマージ権のまま
  await den.mergeDesk.setMerge("a", "issues", [90, 92]);
  const again = await manager([repo("a")]);
  await again.githubDesk.pollWork();
  expect(await again.mergeDesk.mergeCheck("000000a0-session", "gh pr merge 85", "/p/a")).toEqual(denied(85, "指摘が 1 件もない"));
  expect((await again.eventDesk.get("a")).merge).toMatchObject({ mode: "issues", issues: [92] });
  // PR が作成された後に付けたマージ権なら、指摘がなくても通す
  h.clock = AFTER_PULLS;
  await again.mergeDesk.setMerge("a", undefined, undefined, { add: 90 });
  expect(await again.mergeDesk.mergeCheck("000000a0-session", "gh pr merge 85", "/p/a")).toEqual({ decision: "allow" });
  await again.mergeDesk.setMerge("a", "all", undefined);
  expect(await again.mergeDesk.mergeCheck("000000a0-session", "gh pr merge 86", "/p/a")).toEqual({ decision: "allow" });
});

test("その PR の回に未定の指摘が残っていれば、マージ権を付けた時刻によらず止める。採用か見送りにすれば通す", async () => {
  fakeGh({ "o/a": [closing(85, [90]), closing(86, [91])] });
  const den = await manager([repo("a")]);
  await den.powerDesk.turnOn("a");
  await den.githubDesk.pollWork();
  const call = (name: string, args: Record<string, unknown>) => callTool(den, "mcp", name, args);
  const check = (command: string) => den.mergeDesk.mergeCheck("000000a0-session", command, "/p/a");
  await append("a", "000000a0-session", ...reviewCall("r1", "85"), ...reviewCall("r2", "86"));
  await call("record_findings", { repo: "a", issue: 90, pr: 85, findings: [{ source: "skill", summary: "直す" }, { source: "skill", summary: "見る" }] });
  await call("record_findings", { repo: "a", issue: 91, pr: 86, findings: [{ source: "skill", summary: "直す" }] });
  // PR が作成される前に付けたマージ権。ほかの PR の回の未定（#86-a）は理由に入れない
  await den.mergeDesk.setMerge("a", "issues", [90, 91]);
  expect(await check("gh pr merge 85")).toEqual(undecided(85, "#85-a、#85-b"));
  expect((await den.eventDesk.get("a")).events[0]).toMatchObject({ text: "未定の指摘が残るので停止（PR #85）", tags: ["den", "alert"] });
  expect((await den.eventDesk.get("a")).merge).toMatchObject({ mode: "issues", issues: [90, 91] });
  await call("set_finding", { repo: "a", finding: "#85-a", state: "accepted" });
  expect(await check("gh pr merge 85")).toEqual(undecided(85, "#85-b"));
  await call("set_finding", { repo: "a", finding: "#85-b", state: "declined", reason: "不要" });
  expect(await check("gh pr merge 85")).toEqual({ decision: "allow" });
  // PR が作成された後に付けたマージ権でも止める
  h.clock = AFTER_PULLS;
  await den.mergeDesk.setMerge("a", "all", undefined);
  expect(await check("gh pr merge 86")).toEqual(undecided(86, "#86-a"));
  await call("set_finding", { repo: "a", finding: "#86-a", state: "fixed" });
  expect(await check("gh pr merge 86")).toEqual({ decision: "allow" });
});

test("PR の作成時刻が読めなければ、PR が作成される前に付けたマージ権として扱う", async () => {
  fakeGh({ "o/a": [{ ...closing(85, [90]), createdAt: "" }] });
  const den = await manager([repo("a")]);
  await den.powerDesk.turnOn("a");
  await den.githubDesk.pollWork();
  h.clock = AFTER_PULLS;
  await den.mergeDesk.setMerge("a", "all", undefined);
  await append("a", "000000a0-session", ...reviewCall("r1", "85"));
  expect((await den.mergeDesk.mergeCheck("000000a0-session", "gh pr merge 85", "/p/a")).decision).toBe("deny");
  expect((await den.eventDesk.get("a")).merge).toMatchObject({ mode: "none", issues: [] });
});

test("オーナーと一緒に移したマージ権は、前のオーナーに付けた時刻のまま", async () => {
  fakeGh({ "o/a": [closing(85, [90])] }, { "o/a": [issueNode(90)] });
  const den = await manager([repo("a")]);
  await den.powerDesk.turnOn("a");
  const worker = await den.powerDesk.split("a", "担当", "", null);
  await den.githubDesk.pollWork();
  await den.issueDesk.acceptIssue("a", 90);
  // PR より前に a に付け、PR より後に担当へ移す
  await den.mergeDesk.setMerge("a", undefined, undefined, { add: 90 });
  h.clock = AFTER_PULLS;
  await den.queueDesk.queueIssue(worker.id, 90, undefined);
  expect((await den.eventDesk.get(worker.id)).merge).toMatchObject({ mode: "issues", issues: [90] });
  await append("a", worker.session_id!, ...reviewCall("r1", "85"));
  expect((await den.mergeDesk.mergeCheck(worker.session_id!, "gh pr merge 85", "/p/a")).decision).toBe("deny");
  expect((await den.eventDesk.get(worker.id)).merge).toMatchObject({ mode: "none", issues: [] });
});

test("accept_finding: 見送りの指摘を採用に替え、回を記録した人格に連絡係で知らせる（オフラインならオンにしてから）。記録した人格が分からなければ issue のオーナーに知らせる", async () => {
  h.liaisonOn = true;
  fakeGh({ "o/a": [closing(85, [90])] }, { "o/a": [issueNode(90)] });
  const den = await manager([repo("a")]);
  await online(den, "a");
  const worker = await den.powerDesk.split("a", "担当", "", null);
  await den.githubDesk.pollWork();
  const panel = (args: Record<string, unknown>) => callTool(den, "panel", "accept_finding", args);
  const list = async () => (await den.questionDesk.listFindings("a", 90, undefined)).rounds.flatMap((round) => round.findings.map(({ ref, state, reason }) => [ref, state, reason]));
  // PR #85 の回（担当が記録した）と、PR のない回（記録した人格が分からない）
  await den.questionDesk.recordFindings("a", 90, undefined, 85, [{ source: "skill", summary: "一つ目" }, { source: "skill", summary: "二つ目" }]);
  await den.questionDesk.setFinding("a", "#85-b", "declined", "今回の範囲の外", undefined);
  await append("a", worker.session_id!, ...findingsCall("f1", 85));
  await den.tick();
  await den.questionDesk.recordFindings("a", 90, undefined, undefined, [{ source: "user", summary: "三つ目" }]);
  await den.questionDesk.setFinding("a", "#90-a", "declined", "あとで", undefined);
  await den.noticeDesk.notices(0);

  // 見送りでない指摘・ない指摘・読めない指し方
  expect(await code(panel({ repo: "a", finding: "#85-a" }))).toBe("conflict");
  expect(await code(panel({ repo: "a", finding: "#85-z" }))).toBe("not_found");
  expect(await code(panel({ repo: "a", finding: "#85" }))).toBe("invalid");

  // 記録した担当がオフラインなら、オンにしに行き、オンラインになってから届ける
  await den.powerDesk.turnOff(worker.id);
  const result = (await panel({ repo: "a", finding: "#85-b" })) as { finding: { state: string; reason: string }; persona: unknown; issue: number };
  expect(result).toMatchObject({ issue: 90, persona: { id: worker.id, name: "💻 表示A/担当" }, finding: { state: "accepted", reason: "見送りから採用に替えました。💻 表示A/担当 に知らせました" } });
  // オンにするのは待たずに返すので、接続中になるまで待つ
  for (let i = 0; i < 100 && (await den.eventDesk.get(worker.id)).state !== "starting"; i++) await Bun.sleep(10);
  expect((await den.eventDesk.get(worker.id)).state).toBe("starting");
  expect(await den.noticeDesk.notices(0)).toEqual({ notices: [] });
  await Bun.write(join(h.dir, "logs", `${worker.id}.log`), `${new Date(2_000_000).toISOString()} Heartbeat sent\n`);
  expect((await den.noticeDesk.notices(0)).notices.map(({ persona, text }) => [persona, text])).toEqual([[worker.id, acceptedText("#85-b", 90, "https://github.com/o/a/issues/90")]]);
  expect(await den.noticeDesk.notices(0)).toEqual({ notices: [] });
  // 替えた後は見送りでないので、もう一度は替えない
  expect(await code(panel({ repo: "a", finding: "#85-b" }))).toBe("conflict");

  // 記録した人格の分からない回は、issue のオーナー（ここでは担当）に知らせる
  await den.issueDesk.acceptIssue("a", 90);
  await den.queueDesk.queueIssue(worker.id, 90, undefined);
  await den.noticeDesk.notices(0);
  expect(((await panel({ repo: "a", finding: "#90-a" })) as { persona: unknown }).persona).toEqual({ id: worker.id, name: "💻 表示A/担当" });
  expect((await den.noticeDesk.notices(0)).notices.map(({ persona, text }) => [persona, text])).toEqual([[worker.id, acceptedText("#90-a", 90, "https://github.com/o/a/issues/90")]]);
  expect(await list()).toEqual([
    ["#85-a", "open", null],
    ["#85-b", "accepted", "見送りから採用に替えました。💻 表示A/担当 に知らせました"],
    ["#90-a", "accepted", "見送りから採用に替えました。💻 表示A/担当 に知らせました"],
  ]);
});

test("split_finding: PR がマージされて issue が閉じ、オーナーがいなくなった後は、記録した人格の分からない指摘をリポジトリのメインに知らせる", async () => {
  h.liaisonOn = true;
  fakeGh({ "o/a": [closing(85, [90])] }, { "o/a": [issueNode(90)] });
  const den = await manager([repo("a")]);
  await online(den, "a");
  const worker = await den.powerDesk.split("a", "担当", "", null);
  await online(den, worker.id);
  await den.githubDesk.pollWork();
  await den.issueDesk.acceptIssue("a", 90);
  await den.queueDesk.queueIssue(worker.id, 90, undefined);
  await den.questionDesk.recordFindings("a", 90, undefined, 85, [{ source: "skill", summary: "一つ目" }]);
  await den.questionDesk.setFinding("a", "#85-a", "declined", "今回の範囲の外", undefined);

  fakeGh({ "o/a": [closing(85, [90], "MERGED")] }, { "o/a": [issueNode(90, "CLOSED")] });
  await den.githubDesk.pollWork();
  expect((await den.issueDesk.work("a")).queues[worker.id] ?? []).toEqual([]);
  await den.noticeDesk.notices(0);
  expect(await code(callTool(den, "panel", "accept_finding", { repo: "a", finding: "#85-a" }))).toBe("conflict");
  expect(await callTool(den, "panel", "split_finding", { repo: "a", finding: "#85-a" })).toMatchObject({ persona: { id: "a", name: "💻 表示A" }, finding: { state: "split", split_to: null } });
  expect((await den.noticeDesk.notices(0)).notices.map(({ persona, text }) => [persona, text])).toEqual([["a", splitText("#85-a", 90, "https://github.com/o/a/issues/90")]]);
});

test("accept_finding: PR の状態が分からない指摘は採用に替えず、別 issue にはできる。PR のない回の指摘は採用に替えられる", async () => {
  h.liaisonOn = true;
  fakeGh({ "o/a": [] }, { "o/a": [issueNode(90)] });
  const den = await manager([repo("a")]);
  await online(den, "a");
  await den.githubDesk.pollWork();
  await den.questionDesk.recordFindings("a", 90, undefined, 85, [{ source: "skill", summary: "一つ目" }]);
  await den.questionDesk.recordFindings("a", 90, undefined, undefined, [{ source: "user", summary: "二つ目" }]);
  for (const ref of ["#85-a", "#90-a"]) await den.questionDesk.setFinding("a", ref, "declined", "今回の範囲の外", undefined);
  expect(await code(callTool(den, "panel", "accept_finding", { repo: "a", finding: "#85-a" }))).toBe("conflict");
  expect(await callTool(den, "panel", "split_finding", { repo: "a", finding: "#85-a" })).toMatchObject({ finding: { state: "split" } });
  expect(await callTool(den, "panel", "accept_finding", { repo: "a", finding: "#90-a" })).toMatchObject({ finding: { state: "accepted" } });
});

test("split_finding: 見送りの指摘を分けた先のないまま別 issue に替え、回を記録した人格に知らせる。人格が set_finding で分けた先を入れる。PR がマージされた後は採用に替えず、別 issue にはできる", async () => {
  h.liaisonOn = true;
  fakeGh({ "o/a": [closing(85, [90], "MERGED")] }, { "o/a": [issueNode(90)] });
  const den = await manager([repo("a")]);
  await online(den, "a");
  const worker = await den.powerDesk.split("a", "担当", "", null);
  await online(den, worker.id);
  await den.githubDesk.pollWork();
  const panel = (name: string, args: Record<string, unknown>) => callTool(den, "panel", name, args);
  const list = async () => (await den.questionDesk.listFindings("a", 90, undefined)).rounds.flatMap((round) => round.findings.map(({ ref, state, reason, split_to }) => [ref, state, reason, split_to]));
  await den.questionDesk.recordFindings("a", 90, undefined, 85, [{ source: "skill", summary: "一つ目" }, { source: "skill", summary: "二つ目" }]);
  await den.questionDesk.setFinding("a", "#85-a", "declined", "今回の範囲の外", undefined);
  await den.questionDesk.setFinding("a", "#85-b", "open", undefined, undefined);
  await append("a", worker.session_id!, ...findingsCall("f1", 85));
  await den.tick();
  await den.noticeDesk.notices(0);

  // マージした PR の指摘は、採用に替えない（直しを入れる先がない）
  expect(await code(panel("accept_finding", { repo: "a", finding: "#85-a" }))).toBe("conflict");
  // 見送りでない指摘・ない指摘は、別 issue にもしない
  expect(await code(panel("split_finding", { repo: "a", finding: "#85-b" }))).toBe("conflict");
  expect(await code(panel("split_finding", { repo: "a", finding: "#85-z" }))).toBe("not_found");

  const result = await panel("split_finding", { repo: "a", finding: "#85-a" });
  expect(result).toMatchObject({ issue: 90, persona: { id: worker.id, name: "💻 表示A/担当" }, finding: { state: "split", reason: "見送りから別イシューに替えました。💻 表示A/担当 に知らせました", split_to: null } });
  expect((await den.noticeDesk.notices(0)).notices.map(({ persona, text }) => [persona, text])).toEqual([[worker.id, splitText("#85-a", 90, "https://github.com/o/a/issues/90")]]);
  expect(splitText("#85-a", 90, "https://github.com/o/a/issues/90")).toContain("set_finding で #85-a の分けた先（split_to）");
  // 人格は分けた先のないまま別 issue にはできない。issue を立てて分けた先を入れる
  expect(await code(callTool(den, "mcp", "set_finding", { repo: "a", finding: "#85-a", state: "split" }))).toBe("invalid");
  await den.questionDesk.setFinding("a", "#85-a", "split", undefined, "#120");
  expect(await list()).toEqual([
    ["#85-a", "split", null, "#120"],
    ["#85-b", "open", null, null],
  ]);
});

test("accept_finding: 採用に替えたお知らせを届ける前に den が止まったら、起動し直した den が届ける。届けた後は届け直さない。届ける前に宛先の担当がおいとましたら、メインに届ける", async () => {
  h.liaisonOn = true;
  fakeGh({ "o/a": [closing(85, [90])] });
  const den = await manager([repo("a")]);
  await online(den, "a");
  const worker = await den.powerDesk.split("a", "担当", "", null);
  await den.githubDesk.pollWork();
  await den.questionDesk.recordFindings("a", 90, undefined, 85, [{ source: "skill", summary: "一つ目" }, { source: "skill", summary: "二つ目" }]);
  await den.questionDesk.setFinding("a", "#85-a", "declined", "今回の範囲の外", undefined);
  await den.questionDesk.setFinding("a", "#85-b", "declined", "今回の範囲の外", undefined);
  await append("a", worker.session_id!, ...findingsCall("f1", 85));
  await den.tick();
  await den.noticeDesk.notices(0);
  await callTool(den, "panel", "accept_finding", { repo: "a", finding: "#85-a" });
  // 待たずに走らせたオンにするが終わるのを待つ（ロックの後ろに並ぶ）
  await den.powerDesk.turnOn(worker.id);
  await Bun.write(join(h.dir, "logs", `${worker.id}.log`), `${new Date(2_000_000).toISOString()} Heartbeat sent\n`);
  const restarted = await manager([repo("a")]);
  expect((await restarted.noticeDesk.notices(0)).notices.map(({ persona, text }) => [persona, text])).toEqual([[worker.id, acceptedText("#85-a", 90, "https://github.com/o/a/issues/90")]]);
  expect(await restarted.noticeDesk.notices(0)).toEqual({ notices: [] });
  expect(await (await manager([repo("a")])).noticeDesk.notices(0)).toEqual({ notices: [] });

  // 届ける前に担当がおいとましたら、メインに付け替える（起動し直しても、メインに届ける）
  const again = await manager([repo("a")]);
  await again.githubDesk.pollWork();
  await again.powerDesk.turnOff(worker.id);
  await callTool(again, "panel", "accept_finding", { repo: "a", finding: "#85-b" });
  await again.powerDesk.turnOn(worker.id);
  await again.powerDesk.turnOff(worker.id);
  await again.powerDesk.retire(worker.id);
  const after = await manager([repo("a")]);
  await online(after, "a");
  expect((await after.noticeDesk.notices(0)).notices.map(({ persona, text }) => [persona, text])).toEqual([["a", acceptedText("#85-b", 90, "https://github.com/o/a/issues/90")]]);
});
