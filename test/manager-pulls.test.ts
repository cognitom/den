// manager のテスト: PR と issue の問い合わせ・タイトル。下ごしらえは manager-harness.ts。
import { expect, test } from "bun:test";
import { findingLabel } from "../src/state/findings.ts";
import { EDIT_LOG_MAX, Events } from "../src/state/events.ts";
import type { PullHead } from "../src/transcript/head.ts";
import { Manager } from "../src/manager.ts";
import { SUPPORT_ID } from "../src/config/support.ts";
import { callTool } from "../src/mcp/tools.ts";
import { TITLE_FILL_MS } from "../src/desk/transcript-desk.ts";
import { append, bash, bashResult, closedIdle, closing, code, editsOf, errorsOf, fakeGh, ghLabel, graphqlOf, h, iso, issueLookup, issueNode, manager, mergeEventsOf, pr, pullEventsOf, repo, reviewed, slowAnalyzer, stateOf, statusOf, titlesOf, useManagerHarness, waitChanges, workingOf } from "./manager-harness.ts";

useManagerHarness();

// GitHub の issue と PR の状態

test("起動した後の最初の問い合わせはオフラインのリポジトリも取り、取れた後はオンラインのリポジトリだけを取り直す（#1138）", async () => {
  fakeGh({ "o/a": [pr(3, "OPEN")], "o/b": [pr(4, "OPEN")] }, { "o/a": [issueNode(1)], "o/b": [issueNode(2)] });
  const den = await manager([repo("a"), repo("b")]);
  await den.powerDesk.turnOn("a");
  await den.githubDesk.pollWork();
  expect(h.ghCalls.map(ghLabel).sort()).toEqual(["issue list o/a", "issue list o/b", "pr list o/a", "pr list o/b"]);
  const work = await den.issueDesk.work("b");
  expect(work.issues.map((issue) => issue.number)).toEqual([2]);
  expect(work.pulls.map((pull) => pull.number)).toEqual([4]);
  h.ghCalls = [];
  await den.githubDesk.pollWork();
  expect(h.ghCalls.map(ghLabel).sort()).toEqual(["issue list o/a", "pr list o/a"]);
});

test("オフラインのリポジトリの issue か PR を取れなければ、ほかのリポジトリは取り、次の回にもう一度取る（#1138）", async () => {
  fakeGh({ "o/b": [pr(4, "OPEN")], "o/c": [pr(5, "OPEN")] }, { "o/b": [issueNode(2)], "o/c": [issueNode(6)] });
  const working = h.gh;
  // b は PR だけ取れない
  h.gh = async (args) => {
    const result = await working(args);
    return ghLabel(args) === "pr list o/b" ? { code: 1, stdout: "", stderr: "HTTP 502" } : result;
  };
  const den = await manager([repo("b"), repo("c")]);
  const original = console.error;
  console.error = () => {};
  try {
    await den.githubDesk.pollWork();
  } finally {
    console.error = original;
  }
  expect((await den.issueDesk.work("b")).pulls_at).toBeNull();
  expect((await den.issueDesk.work("c")).pulls.map((pull) => pull.number)).toEqual([5]);
  h.gh = working;
  h.ghCalls = [];
  await den.githubDesk.pollWork();
  expect(h.ghCalls.map(ghLabel).sort()).toEqual(["issue list o/b", "pr list o/b"]);
  expect((await den.issueDesk.work("b")).pulls.map((pull) => pull.number)).toEqual([4]);
  h.ghCalls = [];
  await den.githubDesk.pollWork();
  expect(h.ghCalls).toEqual([]);
});

/** den を動かしているアカウントが作成した PR（オールグリーンを立てられる） */
const BOT = { login: "cognitom-bot" };

test("人格が立てたオールグリーンは、head が変わるか取り下げるまで list_work とホームに出て、閉じた PR には立てられない（#1147）", async () => {
  const three = Object.assign(pr(3, "OPEN"), { headRefOid: "aaa", author: BOT, closingIssuesReferences: { nodes: [{ number: 1, url: "https://github.com/o/a/issues/1", repository: { name: "a", owner: { login: "o" } } }] } });
  const merged = Object.assign(pr(4, "MERGED"), { headRefOid: "ccc" });
  fakeGh({ "o/a": [three, merged] }, { "o/a": [issueNode(1)] });
  const den = await manager([repo("a")]);
  await den.powerDesk.turnOn("a");
  await den.githubDesk.pollWork();
  const green = async () => (await den.issueDesk.work("a")).pulls.map((pull) => [pull.number, pull.all_green]);
  expect(await green()).toEqual([[3, false]]);

  const set = await den.queueDesk.setAllGreen("a", 3, true);
  expect(set).toMatchObject({ repo: "a", pr: 3, all_green: true, head: "aaa" });
  expect(await green()).toEqual([[3, true]]);
  // ホームの列の PR の行にも出す
  await den.issueDesk.acceptIssue("a", 1);
  await den.queueDesk.setActive("a", 1, true);
  const home = (await den.issueDesk.workingIssues()).issues.find((row) => row.issue === 1);
  expect(home?.pulls.map((pull) => [pull.number, pull.all_green ?? false])).toEqual([[3, true]]);
  expect((await den.eventDesk.get("a")).events.map((event) => event.text)).toContain("PR #3 をオールグリーンにした");

  // 新しい push で head が変わったら、次の見回りで外す
  three.headRefOid = "bbb";
  three.updatedAt = "2026-11-07T00:00:00Z";
  await den.githubDesk.pollWork();
  expect(await green()).toEqual([[3, false]]);
  expect((await den.eventDesk.get("a")).events.map((event) => event.text)).toContain("PR #3 の head が変わったので、オールグリーンを外した");

  // 立て直して、取り下げる
  expect((await den.queueDesk.setAllGreen("a", 3, true)).head).toBe("bbb");
  expect(await green()).toEqual([[3, true]]);
  expect((await den.queueDesk.setAllGreen("a", 3, false)).all_green).toBe(false);
  expect(await green()).toEqual([[3, false]]);
  expect((await den.eventDesk.get("a")).events.map((event) => event.text)).toContain("PR #3 のオールグリーンを取り下げた");

  // マージされた PR には立てられない。引数の誤りは invalid
  expect(await code(den.queueDesk.setAllGreen("a", 4, true))).toBe("conflict");
  expect(await code(den.queueDesk.setAllGreen("a", 0, true))).toBe("invalid");
  expect(await code(den.queueDesk.setAllGreen("a", 3, "yes"))).toBe("invalid");
});

test("オールグリーンは、持っている結果の head が古くても立てた直後から出し、PR の取得が欠けた回には外さない。fork と信頼しない PR には立てられない（#1222）", async () => {
  const three = Object.assign(pr(3, "OPEN"), { headRefOid: "aaa", author: BOT });
  const fork = Object.assign(pr(5, "OPEN"), { headRefOid: "fff", isCrossRepository: true, author: BOT });
  const stranger = Object.assign(pr(6, "OPEN"), { headRefOid: "ggg", author: { login: "stranger" } });
  fakeGh({ "o/a": [three, fork, stranger] });
  const working = h.gh;
  const den = await manager([repo("a")]);
  await den.powerDesk.turnOn("a");
  await den.githubDesk.pollWork();
  const green = async () => (await den.issueDesk.work("a")).pulls.filter((pull) => pull.number === 3).map((pull) => pull.all_green);

  // GitHub では push 済みだが、持っている結果の head はまだ aaa。立てた head は bbb で、すぐ出す
  three.headRefOid = "bbb";
  expect((await den.queueDesk.setAllGreen("a", 3, true)).head).toBe("bbb");
  expect(await green()).toEqual([true]);

  // PR の一覧を取れなかった回は、持ち続けた古い head（aaa）で外さない
  h.gh = async (args) => (ghLabel(args) === "pr list o/a" ? { code: 1, stdout: "", stderr: "HTTP 502" } : working(args));
  const original = console.error;
  console.error = () => {};
  try {
    await den.githubDesk.pollWork();
  } finally {
    console.error = original;
  }
  h.gh = working;
  expect(await green()).toEqual([true]);
  three.updatedAt = "2026-11-07T00:00:00Z";
  await den.githubDesk.pollWork();
  expect(await green()).toEqual([true]);

  // set_active と同じく、fork から出た PR と、信頼するアカウントが作成していない PR は断る
  expect(await code(den.queueDesk.setAllGreen("a", 5, true))).toBe("conflict");
  expect(await code(den.queueDesk.setAllGreen("a", 6, true))).toBe("conflict");
});

test("オールグリーンの PR が閉じたら、次の見回りで外す。マージ権を付けても外さない（#1147）", async () => {
  const three = Object.assign(pr(3, "OPEN"), { headRefOid: "aaa", author: BOT });
  fakeGh({ "o/a": [three] });
  const den = await manager([repo("a")]);
  await den.powerDesk.turnOn("a");
  await den.githubDesk.pollWork();
  await den.queueDesk.setAllGreen("a", 3, true);
  await den.mergeDesk.setMerge("a", "all", []);
  expect((await den.issueDesk.work("a")).pulls.map((pull) => pull.all_green)).toEqual([true]);
  three.state = "CLOSED";
  three.closedAt = "2026-11-07T00:00:00Z";
  three.updatedAt = "2026-11-07T00:00:00Z";
  await den.githubDesk.pollWork();
  expect((await den.issueDesk.work("a")).pulls).toEqual([]);
  // 開き直しても、閉じたときに外したので出さない
  three.state = "OPEN";
  three.closedAt = null;
  three.updatedAt = "2026-11-08T00:00:00Z";
  await den.githubDesk.pollWork();
  expect((await den.issueDesk.work("a")).pulls.map((pull) => pull.all_green)).toEqual([false]);
});

test("オンラインの人格のいるリポジトリを問い合わせ、open な issue と PR を返す", async () => {
  const issues = [
    { number: 1, title: "開いている", state: "OPEN", url: "https://github.com/o/a/issues/1", author: { login: "bob" }, createdAt: "2026-11-05T00:00:00Z", assignees: { nodes: [{ login: "alice" }] }, labels: { nodes: [{ name: "bug" }] }, updatedAt: "2026-11-06T00:00:00Z" },
    { number: 2, title: "閉じた", state: "CLOSED", url: "https://github.com/o/a/issues/2", assignees: { nodes: [] }, labels: { nodes: [] }, updatedAt: "2026-11-05T00:00:00Z" },
  ];
  fakeGh({ "o/a": [pr(3, "OPEN"), pr(4, "MERGED")] }, { "o/a": issues });
  const den = await manager([repo("a")]);
  await den.powerDesk.turnOn("a");
  // まだ問い合わせていないので空
  expect(await den.issueDesk.work("a")).toEqual({ repo: "a", repo_full: "o/a", work_rev: 0, issues_at: null, pulls_at: null, issues: [], queues: {}, queue_pulls: [], pulls: [], closed_pulls: [], rereads: {} });
  await den.githubDesk.pollWork();
  expect(h.ghCalls.map(ghLabel)).toEqual(["issue list o/a", "pr list o/a"]);
  const work = await den.issueDesk.work("a");
  expect(work.issues).toEqual([{ number: 1, title: "開いている", state: "open", url: "https://github.com/o/a/issues/1", assignees: ["alice"], labels: ["bug"], author: "bob", created_at: Date.parse("2026-11-05T00:00:00Z"), updated_at: Date.parse("2026-11-06T00:00:00Z"), external: true, later: false, owner: null, position: null, working: [], created_by: null, colleague: { login: "bob", avatar_url: null } }]);
  expect(work.pulls.map((pull) => pull.number)).toEqual([3]);
  expect(work.issues_at).not.toBeNull();
  // 閉じた PR は持っている結果から返す
  expect(work.closed_pulls.map((pull) => pull.number)).toEqual([4]);
  // 返した結果のリビジョン（daemon.work_rev と同じ数）
  expect(work.work_rev).toBe((await den.daemon()).work_rev.a!);
  expect(work.work_rev).toBeGreaterThan(0);
  expect(await code(den.issueDesk.work("nope"))).toBe("not_found");
});

test("閉じた PR は den.db に残した分から返す。den を起動し直した後も、問い合わせる前から出る（#1139）", async () => {
  const pulls = Array.from({ length: 100 }, (_, i) => {
    const at = new Date(Date.parse("2026-11-06T01:00:00Z") + i * 60_000).toISOString();
    return { ...pr(i + 1, "MERGED"), mergedAt: at, updatedAt: at };
  });
  fakeGh({ "o/a": pulls });
  const first = await manager([repo("a")]);
  await first.powerDesk.turnOn("a");
  await first.githubDesk.pollWork();
  await closedIdle(first);
  expect(h.closedCalls.flat().length).toBe(100);
  h.ghCalls = [];
  const den = await manager([repo("a")]);
  const work = await den.issueDesk.work("a");
  expect(work.closed_pulls.map((pull) => pull.number)).toEqual([100, 99, 98]);
  expect(work.closed_pulls[0]!.diff).toEqual({ many_files: false, added: 0, removed: 0, kinds: [], excluded: { added: 0, removed: 0 } });
  expect(h.ghCalls).toEqual([]);
  await den.githubDesk.pollWork();
  await closedIdle(den);
  expect(h.closedCalls.flat().length).toBe(100);
});

test("list_closed_issues は、閉じた issue と issue のない閉じた PR を、オーナーだった人格と閉じた PR を添えて返す。開き直された issue は外れる（#1151）", async () => {
  const at = (hour: number) => `2026-11-06T0${hour}:00:00Z`;
  const closed = (number: number, hour: number, stateReason: string) => ({ ...issueNode(number, "CLOSED"), stateReason, closedAt: at(hour), updatedAt: at(hour) });
  const closes = { closingIssuesReferences: { nodes: [{ number: 1, url: "https://github.com/o/a/issues/1", repository: { name: "a", owner: { login: "o" } } }] } };
  const pulls = [{ ...pr(5, "MERGED"), ...closes, closedAt: at(3) }, { ...pr(6, "CLOSED"), closedAt: at(2) }];
  fakeGh({ "o/a": pulls }, { "o/a": [issueNode(1), issueNode(2), closed(3, 1, "COMPLETED")] });
  const den = await manager([repo("a")]);
  await den.powerDesk.turnOn("a");
  await den.githubDesk.pollWork();
  for (const n of [1, 2]) {
    await den.issueDesk.acceptIssue("a", n);
    await den.queueDesk.queueIssue("a", n, undefined);
  }
  fakeGh({ "o/a": pulls }, { "o/a": [closed(1, 3, "COMPLETED"), closed(2, 4, "NOT_PLANNED"), closed(3, 1, "COMPLETED")] });
  await den.githubDesk.pollWork();
  await closedIdle(den);
  const row = (number: number, hour: number, rest: object) => ({ number, kind: "issue", title: `issue ${number}`, closed_at: Date.parse(at(hour)), state_reason: "completed", pull_state: null, owner: null, pulls: [], ...rest });
  const all = await den.issueDesk.closedIssues("a", { before: null, limit: 10 });
  expect(all).toMatchObject({ repo: "a", repo_full: "o/a", more: false });
  expect(all.issues).toMatchObject([
    row(2, 4, { state_reason: "not_planned", owner: { id: "a" } }),
    row(1, 3, { owner: { id: "a" }, pulls: [{ number: 5, state: "merged", url: "https://github.com/o/a/pull/5" }] }),
    row(6, 2, { kind: "pull", title: "PR 6", state_reason: null, pull_state: "closed" }),
    row(3, 1, {}),
  ]);
  expect(all.issues[0]!.owner!.name).toBeTruthy();
  // ツールからは、前に返った一番古いものの続きを読む
  const page = (args: object) => callTool(den, "panel", "list_closed_issues", { repo: "a", ...args }) as Promise<typeof all>;
  const first = await page({ limit: 2 });
  expect([first.issues.map((issue) => issue.number), first.more]).toEqual([[2, 1], true]);
  const rest = await page({ before: first.issues[1]!.closed_at, before_number: 1 });
  expect([rest.issues.map((issue) => issue.number), rest.more]).toEqual([[6, 3], false]);
  expect(await code(page({ before_number: 1 }))).toBe("invalid");
  expect(await code(page({ limit: 51 }))).toBe("invalid");
  expect(await code(den.issueDesk.closedIssues("nope", { before: null, limit: 10 }))).toBe("not_found");

  fakeGh({ "o/a": pulls }, { "o/a": [{ ...issueNode(1), updatedAt: at(5) }, closed(2, 4, "NOT_PLANNED"), closed(3, 1, "COMPLETED")] });
  await den.githubDesk.pollWork();
  await closedIdle(den);
  expect((await den.issueDesk.closedIssues("a", { before: null, limit: 10 })).issues.map((issue) => issue.number)).toEqual([2, 6, 3]);
});

test("list_closed_issues の diff は、マージした PR の変化量。issue は閉じたマージ済みの PR の分を足し、マージせずに閉じた PR と、PR のない issue と、見送りの issue にはない（#1375）", async () => {
  const at = (hour: number) => `2026-11-06T0${hour}:00:00Z`;
  const closesOf = (number: number) => ({ closingIssuesReferences: { nodes: [{ number, url: `https://github.com/o/a/issues/${number}`, repository: { name: "a", owner: { login: "o" } } }] } });
  const closes = closesOf(1);
  const sized = (added: number) => ({ changedFiles: 2, files: { nodes: [{ path: "src/a.ts", additions: added, deletions: 1 }, { path: "test/a.test.ts", additions: 5, deletions: 0 }] } });
  const pulls = [
    { ...pr(5, "MERGED"), ...closes, ...sized(3), closedAt: at(3) },
    { ...pr(7, "MERGED"), ...closes, ...sized(10), closedAt: at(3) },
    { ...pr(8, "CLOSED"), ...closes, ...sized(100), closedAt: at(2) },
    { ...pr(6, "MERGED"), ...sized(4), closedAt: at(2) },
    { ...pr(9, "CLOSED"), ...sized(4), closedAt: at(2) },
    { ...pr(10, "MERGED"), ...closesOf(2), ...sized(4), closedAt: at(2) },
  ];
  const closed = (number: number, hour: number, stateReason = "COMPLETED") => ({ ...issueNode(number, "CLOSED"), stateReason, closedAt: at(hour), updatedAt: at(hour) });
  // #2 は見送りで閉じたので、マージした PR があっても出さない
  fakeGh({ "o/a": pulls }, { "o/a": [closed(1, 4), closed(2, 4, "NOT_PLANNED"), closed(3, 1)] });
  const den = await manager([repo("a")]);
  await den.powerDesk.turnOn("a");
  await den.githubDesk.pollWork();
  await closedIdle(den);
  const { issues } = await den.issueDesk.closedIssues("a", { before: null, limit: 10 });
  const diffs = Object.fromEntries(issues.map((issue) => [issue.number, issue.diff ? [issue.diff.added, issue.diff.removed] : null]));
  expect(diffs).toEqual({ 1: [13, 2], 2: null, 6: [4, 1], 9: null, 3: null });
  expect(issues.find((issue) => issue.number === 1)!.diff).toEqual({ many_files: false, added: 13, removed: 2, kinds: [{ name: ".ts", added: 13, removed: 2 }], excluded: { added: 10, removed: 0 } });
});

test("問い合わせに失敗したら前の結果を持ち続け、次の見回りでやり直す", async () => {
  fakeGh({ "o/a": [pr(3, "OPEN")] });
  const den = await manager([repo("a")]);
  await den.powerDesk.turnOn("a");
  await den.githubDesk.pollWork();
  const before = await den.issueDesk.work("a");
  h.gh = async () => ({ code: 1, stdout: "", stderr: "HTTP 502" });
  await den.githubDesk.pollWork();
  expect(await den.issueDesk.work("a")).toEqual(before);
  fakeGh({ "o/a": [pr(3, "MERGED")] });
  await den.githubDesk.pollWork();
  expect((await den.issueDesk.work("a")).pulls).toEqual([]);
  expect(await pullEventsOf(den, "a")).toEqual([{ text: "PR #3 がマージされた", tags: ["github", "important"], url: "https://github.com/o/a/pull/3" }]);
});

test("refresh_work は、オフラインのリポジトリも見回りを待たずに問い合わせ直して list_work と同じものを返す。issue か PR を取れなければ github_failed（#1430）", async () => {
  fakeGh({ "o/a": [pr(3, "OPEN")] }, { "o/a": [issueNode(1)] });
  const den = await manager([repo("a")]);
  await den.githubDesk.pollWork();
  // オフラインのリポジトリは、1 度取れた後は見回りで取り直さない
  fakeGh({ "o/a": [pr(3, "OPEN"), pr(5, "OPEN")] }, { "o/a": [issueNode(1), issueNode(2)] });
  await den.githubDesk.pollWork();
  expect(h.ghCalls).toEqual([]);
  const got = await callTool(den, "panel", "refresh_work", { repo: "a" });
  expect(h.ghCalls.map(ghLabel).sort()).toEqual(["issue list o/a", "pr list o/a"]);
  expect(got).toEqual(await den.issueDesk.work("a"));
  expect((got.issues as { number: number }[]).map((issue) => issue.number)).toEqual([1, 2]);
  expect((got.pulls as { number: number }[]).map((pull) => pull.number)).toEqual([3, 5]);
  // PR だけ取れなくても github_failed で、前の結果を持ち続ける
  const working = h.gh;
  h.gh = async (args) => (ghLabel(args) === "pr list o/a" ? { code: 1, stdout: "", stderr: "HTTP 502" } : working(args));
  const original = console.error;
  console.error = () => {};
  try {
    expect(await code(callTool(den, "panel", "refresh_work", { repo: "a" }))).toBe("github_failed");
  } finally {
    console.error = original;
  }
  expect((await den.issueDesk.work("a")).pulls.map((pull) => pull.number)).toEqual([3, 5]);
  expect(await code(callTool(den, "panel", "refresh_work", { repo: "nope" }))).toBe("not_found");
});

test("前の問い合わせで open だった PR がマージ・閉じられたら、リポジトリの記録に 1 件足す。起動直後の 1 回目は出さない", async () => {
  fakeGh({ "o/a": [pr(3, "OPEN"), pr(4, "OPEN"), pr(5, "MERGED"), pr(6, "CLOSED")], "o/b": [] });
  const den = await manager([repo("a"), repo("b")]);
  await den.powerDesk.turnOn("a");
  await den.powerDesk.split("a", "担当", "", null);
  await den.githubDesk.pollWork();
  expect(await pullEventsOf(den, "a")).toEqual([]);
  fakeGh({ "o/a": [pr(3, "MERGED"), { ...pr(4, "CLOSED"), closedAt: "2026-11-06T02:00:00Z" }, pr(5, "MERGED"), pr(6, "CLOSED")], "o/b": [] });
  await den.githubDesk.pollWork();
  expect(await pullEventsOf(den, "a")).toEqual([
    { text: "PR #4 が閉じられた", tags: ["github"], url: "https://github.com/o/a/pull/4" },
    { text: "PR #3 がマージされた", tags: ["github", "important"], url: "https://github.com/o/a/pull/3" },
  ]);
  // 時刻は、マージされたものはマージした時刻、閉じられたものは閉じた時刻
  expect((await den.eventDesk.get("a")).events.find((event) => event.text === "PR #3 がマージされた")!.at).toBe(Date.parse("2026-11-06T01:00:00Z"));
  expect((await den.eventDesk.get("a")).events.find((event) => event.text === "PR #4 が閉じられた")!.at).toBe(Date.parse("2026-11-06T02:00:00Z"));
  // 同じ状態が続いても重ねない
  await den.githubDesk.pollWork();
  expect(await pullEventsOf(den, "a")).toHaveLength(2);
  // 同じリポジトリの担当にも混ざる。ほかのリポジトリの人格には混ざらない
  const worker = (await den.personaDesk.list()).find((row) => row.role === "担当")!;
  expect(await pullEventsOf(den, worker.id)).toEqual(await pullEventsOf(den, "a"));
  expect(await pullEventsOf(den, "b")).toEqual([]);
  // ホームのタイムラインには 1 件ずつ。人格は null、リポジトリは a
  const rows = (await den.eventDesk.timeline()).events.filter((event) => event.kind === "pr");
  expect(rows.map(({ text, persona, repo, scope }) => ({ text, persona, repo, scope }))).toEqual([
    { text: "PR #4 が閉じられた", persona: null, repo: "a", scope: "repo" },
    { text: "PR #3 がマージされた", persona: null, repo: "a", scope: "repo" },
  ]);
});

test("ホームのタイムラインは、den から外したリポジトリの記録を出さない。全体の記録は出す", async () => {
  const den = await manager([repo("a")]);
  await den.personaDesk.list();
  h.events!.addShared("o/a", { at: 1, kind: "den", text: "a の出来事", tags: ["den"] });
  h.events!.addShared("o/gone", { at: 2, kind: "den", text: "外したリポジトリの出来事", tags: ["den"] });
  h.events!.addShared(null, { at: 3, kind: "den", text: "全体の出来事", tags: ["den"] });
  const texts = (await den.eventDesk.timeline()).events.map((event) => event.text);
  expect(texts).toContain("a の出来事");
  expect(texts).toContain("全体の出来事");
  expect(texts).not.toContain("外したリポジトリの出来事");
});

test("人格のログは全体の記録を出さず、人格・リポジトリの記録は登録より前のものも出す。全体の記録はホームのタイムラインに出す（#1105）", async () => {
  const den = await manager([{ ...repo("a"), addedAt: 100 }, repo("b")]);
  await den.personaDesk.list();
  h.events!.addShared(null, { at: 50, kind: "den", text: "登録より前の全体", tags: ["den"] });
  h.events!.addShared("o/a", { at: 60, kind: "den", text: "登録より前の a", tags: ["den"] });
  h.events!.add("a", { at: 70, kind: "den", text: "登録より前の人格", tags: ["den"] });
  h.events!.addShared(null, { at: 150, kind: "den", text: "登録より後の全体", tags: ["den"] });
  const texts = (await den.eventDesk.get("a")).events.map((event) => event.text);
  expect(texts).toEqual(["登録より前の人格", "登録より前の a"]);
  expect((await den.eventDesk.eventsOf("a")).events.map((event) => event.text)).toEqual(texts);
  expect((await den.eventDesk.get("a")).events_range).toEqual({ oldest: expect.any(Number), newest: expect.any(Number) });
  const other = (await den.eventDesk.get("b")).events.map((event) => event.text);
  expect(other).not.toContain("登録より前の全体");
  expect(other).not.toContain("登録より後の全体");
  // ホームのタイムラインは、時刻のないリポジトリがあるので全部出す
  const home = (await den.eventDesk.timeline()).events.map((event) => event.text);
  expect(home).toContain("登録より前の全体");
  expect(home).toContain("登録より後の全体");
});

test("ホームのタイムラインは、どのリポジトリも登録した時刻を持てば、一番早い登録より前の全体の記録を出さない（#774）", async () => {
  const den = await manager([{ ...repo("a"), addedAt: 100 }, { ...repo("b"), addedAt: 200 }]);
  await den.personaDesk.list();
  h.events!.addShared(null, { at: 50, kind: "den", text: "どの登録より前", tags: ["den"] });
  h.events!.addShared(null, { at: 150, kind: "den", text: "a の登録より後", tags: ["den"] });
  h.events!.addShared("o/b", { at: 60, kind: "den", text: "b の前の出来事", tags: ["den"] });
  const texts = (await den.eventDesk.timeline()).events.map((event) => event.text);
  expect(texts).toContain("a の登録より後");
  expect(texts).toContain("b の前の出来事");
  expect(texts).not.toContain("どの登録より前");
  // 人格のログには全体の記録を出さない
  expect((await den.eventDesk.get("b")).events.map((event) => event.text)).not.toContain("a の登録より後");
});

test("ホームのタイムラインで絞るかは repos.json の全件で決め、時刻のないリポジトリは手元に clone がなくても絞らない（#774）", async () => {
  const den = await manager([{ ...repo("a"), addedAt: 100 }, { ...repo("c"), path: "/p/missing" }]);
  await den.personaDesk.list();
  h.events!.addShared(null, { at: 50, kind: "den", text: "登録より前の全体", tags: ["den"] });
  expect((await den.eventDesk.timeline()).events.map((event) => event.text)).toContain("登録より前の全体");
});

test("issue の列の記録のうちリポジトリの記録は、記録のリポジトリ（短縮名）を持つ", async () => {
  fakeGh({ "o/a": [] }, { "o/a": [issueNode(7)] });
  const den = await manager([repo("a"), repo("b")]);
  await den.powerDesk.turnOn("a");
  await den.githubDesk.pollWork();
  await den.issueDesk.acceptIssue("a", 7);
  await den.queueDesk.setActive("a", 7, true);
  // ほかのリポジトリの記録が、URL でこの issue を指す
  h.events!.addShared("o/b", { at: h.clock, kind: "den", text: "o/a#7 を見た", tags: ["den"], url: "https://github.com/o/a/issues/7" });
  const item = (await den.issueDesk.workingIssues()).issues.find((row) => row.issue === 7)!;
  expect(item.events.map(({ text, repo }) => ({ text, repo }))).toEqual([
    { text: "o/a#7 を見た", repo: "b" },
    { text: "#7 を対応中にした", repo: undefined }, // 人格の記録は持たない
    { text: "#7 を受け入れた", repo: "a" },
  ]);
});

test("PR がマージ・閉じられた記録と GitHub への操作の記録に、持っている issue・PR のタイトルをコピーする", async () => {
  fakeGh({ "o/a": [pr(3, "OPEN"), pr(85, "OPEN")] }, { "o/a": [issueNode(84)] });
  const den = await manager([repo("a")]);
  await den.powerDesk.turnOn("a");
  await den.githubDesk.pollWork();
  fakeGh({ "o/a": [{ ...pr(3, "MERGED"), title: "マージした題" }, pr(85, "OPEN")] }, { "o/a": [issueNode(84)] });
  await den.githubDesk.pollWork();
  expect((await den.eventDesk.get("a")).events.find((event) => event.kind === "pr")).toMatchObject({ text: "PR #3 がマージされた", title: "マージした題" });
  await append(
    "a",
    "000000a0-session",
    bash("b1", `gh issue create --title "x" --body "y"`),
    bashResult("b1", "https://github.com/o/a/issues/84"),
    bash("b2", `gh pr create --title "x" --body "y"`),
    bashResult("b2", "https://github.com/o/a/pull/85"),
    bash("b3", "git push"),
    bashResult("b3", "", "To github.com:o/a.git\n * [new branch]      fix/84 -> fix/84"),
  );
  await den.tick();
  expect((await titlesOf(den, "a")).filter(([text]) => /作成|push/.test(text!))).toEqual([
    ["fix/84 に push", null],
    ["PR #85 を作成", "PR 85"],
    ["issue #84 を作成", "issue 84"],
  ]);
});

test("書き換えは人格ごとに新しい EDIT_LOG_MAX 件を覚え、それより前のリビジョンからは引けない（null）", () => {
  const table = new Events(":memory:");
  const seqs = Array.from({ length: EDIT_LOG_MAX + 2 }, (_, i) => table.add("a", { at: i, kind: "github", text: `e${i}`, tags: ["github"], url: null }).seq);
  table.add("b", { at: 0, kind: "github", text: "b", tags: ["github"], url: null });
  for (const seq of seqs) expect(table.putTitle(seq, `題 ${seq}`)).toBe(true);
  // タイトルがあれば書き足さない（リビジョンも上げない）
  expect(table.putTitle(seqs[0]!, "別の題")).toBe(false);
  expect(table.editRev("a")).toBe(EDIT_LOG_MAX + 2);
  expect(table.editRev("b")).toBe(0);
  const since = (persona: string, rev: number) => table.teamEditsSince({ personas: [persona], repo: null, denSince: null }, rev);
  expect(since("a", 0)).toBeNull();
  expect(since("a", 1)).toBeNull();
  expect(since("a", 2)).toHaveLength(EDIT_LOG_MAX);
  expect(since("a", EDIT_LOG_MAX + 1)).toEqual([{ seq: seqs.at(-1)!, rev: EDIT_LOG_MAX + 2, title: `題 ${seqs.at(-1)}` }]);
  expect(since("b", 0)).toEqual([]);
  // おいとましたら覚えた書き換えを消す。リビジョンはそのまま（出せない）
  table.forgetEdits("a");
  expect(table.editRev("a")).toBe(EDIT_LOG_MAX + 2);
  expect(since("a", EDIT_LOG_MAX + 1)).toBeNull();
});

test("人格の範囲は、その人格の記録に、そのリポジトリの記録を混ぜ、全体の記録は混ぜない（#1105）。タイトルの書き足しは、リポジトリの範囲で引ける", () => {
  const table = new Events(":memory:");
  const own = table.add("a", { at: 1, kind: "github", text: "自分", tags: ["github"], url: null });
  const mine = table.addShared("o/A", { at: 2, kind: "pr", text: "リポジトリ", tags: ["github"], url: null });
  const other = table.addShared("o/b", { at: 3, kind: "pr", text: "ほかのリポジトリ", tags: ["github"], url: null });
  const all = table.addShared(null, { at: 4, kind: "den", text: "全体", tags: ["claude"], url: null });
  table.add("b", { at: 5, kind: "den", text: "ほかの人格", tags: ["den"], url: null });
  const view = { persona: "a", repo: "o/a" };
  expect(table.list(view).map((event) => [event.text, event.scope])).toEqual([["リポジトリ", "repo"], ["自分", undefined]]);
  expect(table.list("a").map((event) => event.text)).toEqual(["自分"]);
  expect(table.range(view)).toEqual({ oldest: own.seq, newest: mine.seq });
  expect(table.list({ persona: "a", repo: null }).map((event) => event.text)).toEqual(["自分"]);
  // タイトルの書き足しは、持ち主によらず den 全体の通し番号のリビジョンで引ける。人格の範囲のリビジョンには、全体の記録の書き足しを混ぜない
  table.putTitle(mine.seq, "題 1");
  table.putTitle(other.seq, "題 2");
  table.putTitle(own.seq, "題 3");
  table.putTitle(all.seq, "題 4");
  expect(table.editRev(view)).toBe(3);
  expect(table.editRev("a")).toBe(3);
  expect(table.editRev({ persona: "b", repo: "o/b" })).toBe(2);
  // リポジトリの範囲は、全体の記録の書き足しも含む
  const team = { personas: ["a"], repo: "o/a", denSince: null };
  expect(table.teamEditsSince(team, 0)).toEqual([{ seq: mine.seq, rev: 1, title: "題 1" }, { seq: own.seq, rev: 3, title: "題 3" }, { seq: all.seq, rev: 4, title: "題 4" }]);
  expect(table.teamEditsSince(team, 3)).toEqual([{ seq: all.seq, rev: 4, title: "題 4" }]);
});

test("人格の範囲には、送り主か宛先がその人格のメッセージだけを混ぜ、届かなかったメッセージは宛先に混ぜない", () => {
  const table = new Events(":memory:");
  const talk = (persona: string, direction: "sent" | "received", peer: string | undefined, hash: string, at: number, text = direction === "sent" ? "x にメッセージ" : "x からメッセージ") =>
    table.add(persona, { at, kind: "talk", text, tags: ["talk"], direction, ...(peer ? { peer } : {}), msg_hash: hash, body: `本文 ${hash}` });
  const sent = talk("a", "sent", "b", "h1", 1_000);
  const received = talk("b", "received", "a", "h1", 2_000);
  talk("c", "sent", "d", "h2", 3_000);
  const failed = talk("a", "sent", "c", "h3", 4_000, "x にメッセージ（届かず）");
  // 送った側と受けた側は同じメッセージを指す
  expect(received.message).toBe(sent.message!);
  const messages = (view: { persona: string; repo: null }) => table.list(view).filter((event) => event.scope === "den").map((event) => event.seq);
  expect(messages({ persona: "a", repo: null })).toEqual([failed.message!, sent.message!]);
  expect(messages({ persona: "b", repo: null })).toEqual([sent.message!]);
  expect(messages({ persona: "c", repo: null })).toEqual([table.list("c")[0]!.message!]);
  expect(table.statusOf([sent.message!, failed.message!])).toEqual(new Map([[sent.message!, "delivered"], [failed.message!, "undelivered"]]));
  // 受けた側が先に保存しても、送った側は同じメッセージを指し、本文を保存しない
  const first = talk("d", "received", "c", "h4", 5_000);
  const later = talk("c", "sent", "d", "h4", 4_999);
  expect(later.message).toBe(first.message!);
  expect(table.talk(first.message!)).toMatchObject({ from_persona: "c", to_persona: "d", body: "本文 h4" });
  expect(table.talk(first.message!)!.summary).toBeUndefined();
});

test("タイトルが分からなかった記録には、問い合わせ直して分かったタイトルを書き足す。タイトルがあるもの、古いもの、url が違うもの、github・pr でないものには書き足さない", async () => {
  fakeGh({ "o/a": [] });
  const den = await manager([repo("a")]);
  await den.powerDesk.turnOn("a");
  await den.githubDesk.pollWork();
  await append("a", "000000a0-session", bash("b1", `gh pr create --title "x" --body "y"`), bashResult("b1", "https://github.com/o/a/pull/85"));
  await den.tick();
  const url = "https://github.com/o/a/pull/85";
  const at = h.clock;
  h.events!.add("a", { at: at - TITLE_FILL_MS - 60_000, kind: "github", text: "古い", tags: ["github"], url });
  h.events!.add("a", { at, kind: "github", text: "題がある", tags: ["github"], url, title: "前の題" });
  h.events!.add("a", { at, kind: "pr", text: "大文字", tags: ["github"], url: "https://github.com/O/A/pull/85" });
  h.events!.add("a", { at, kind: "github", text: "url が違う", tags: ["github"], url: "https://github.com/o/a/pull/86" });
  h.events!.add("a", { at, kind: "github", text: "ほかのリポジトリ", tags: ["github"], url: "https://github.com/o/b/pull/85" });
  h.events!.add("a", { at, kind: "command", text: "コマンド", tags: ["shell"], url });
  h.events!.add("a", { at, kind: "github", text: "コメント", tags: ["github"], url: `${url}#issuecomment-1` });
  h.events!.add("a", { at, kind: "github", text: "push", tags: ["github"], url: "https://github.com/o/a/tree/fix/85" });
  expect((await titlesOf(den, "a")).find(([text]) => text === "PR #85 を作成")).toEqual(["PR #85 を作成", null]);
  // 書き足しの候補は、そのリポジトリの issue・PR を指すもの（#… 付きも）だけ
  expect(h.events!.untitled("o/a", at - TITLE_FILL_MS).map((event) => event.url)).toEqual([url, "https://github.com/O/A/pull/85", "https://github.com/o/a/pull/86", `${url}#issuecomment-1`]);
  const before = await waitChanges(den, "a");
  fakeGh({ "o/a": [{ ...pr(85, "OPEN"), title: "分かった題" }] });
  await den.githubDesk.pollWork();
  // 書き足したら、記録の書き換えのリビジョンが上がる（記録のリビジョンは変わらない）
  const after = await waitChanges(den, "a");
  expect(after.events).toBe(before.events);
  expect(after.event_edits).toBe(before.event_edits + 3);
  expect((await den.eventDesk.get("a")).versions.event_edits).toBe(after.event_edits);
  // 書き足したタイトルは、書き換えのリビジョンの後の分を古い順に引ける。今のリビジョンより大きいリビジョンからは引けない
  expect((await editsOf(den, "a", before.event_edits))!.map((edit) => edit.title)).toEqual(["分かった題", "分かった題", "分かった題"]);
  expect(await editsOf(den, "a", after.event_edits - 1)).toHaveLength(1);
  expect(await editsOf(den, "a", after.event_edits)).toEqual([]);
  expect(await editsOf(den, "a", after.event_edits + 1)).toBeNull();
  // 足した記録と、それより後の記録（新しい順で「PR #85 を作成」まで）
  const titles = await titlesOf(den, "a");
  expect(titles.slice(0, titles.findIndex(([text]) => text === "PR #85 を作成") + 1)).toEqual([
    ["push", null],
    ["コメント", "分かった題"],
    ["コマンド", null],
    ["ほかのリポジトリ", null],
    ["url が違う", null],
    ["大文字", "分かった題"],
    ["題がある", "前の題"],
    ["古い", null],
    ["PR #85 を作成", "分かった題"],
  ]);
  // あとでタイトルが変わっても、保存したタイトルは書き換えない
  fakeGh({ "o/a": [{ ...pr(85, "OPEN"), title: "変えた題" }] });
  await den.githubDesk.pollWork();
  expect((await titlesOf(den, "a")).find(([text]) => text === "PR #85 を作成")).toEqual(["PR #85 を作成", "分かった題"]);
});

test("den を起動し直した直後の 1 回目は、前の結果がないので出さない", async () => {
  fakeGh({ "o/a": [pr(3, "OPEN")] });
  const first = await manager([repo("a")]);
  await first.powerDesk.turnOn("a");
  await first.githubDesk.pollWork();
  fakeGh({ "o/a": [pr(3, "MERGED")] });
  const second = await manager([repo("a")]);
  await second.githubDesk.pollWork();
  expect(await pullEventsOf(second, "a")).toEqual([]);
});

// issue の「要検討」のフラグ

const stateEvents = async (den: Manager) =>
  (await den.eventDesk.get("a")).events.filter((event) => /を要検討にした|を Ready にした|を受け入れた|が外から書き換えられた|は 10 回を超えて編集された/.test(event.text)).map(({ text, url, tags }) => ({ text, url, tags }));

test("人格以外が立てた issue は「外から」で、accept_issue で受け入れると Ready になる。set_later で付け外しし、list_work に載せ、リビジョンを上げて記録に残す", async () => {
  fakeGh({}, { "o/a": [issueNode(1), issueNode(2)] });
  const den = await manager([repo("a")]);
  await den.powerDesk.turnOn("a");
  await den.githubDesk.pollWork();
  expect(await statusOf(den)).toEqual([[1, "external"], [2, "external"]]);
  // 「外から」の issue には「要検討」を付けも外しもしない
  expect(await code(den.issueDesk.setLater("a", 1, true))).toBe("conflict");
  expect(await code(den.issueDesk.setLater("a", 1, false))).toBe("conflict");
  const rev = (await den.issueDesk.work("a")).work_rev;
  const changed = waitChanges(den, "a", await waitChanges(den, "a", undefined, 0), 1_000);
  expect(await den.issueDesk.acceptIssue("a", 2)).toEqual({ repo: "a", repo_full: "o/a", issue: 2, later: false, work_rev: rev + 1 });
  expect((await changed).work).toBe(rev + 1);
  expect((await den.daemon()).work_rev.a).toBe(rev + 1);
  expect(await statusOf(den)).toEqual([[1, "external"], [2, "now"]]);
  // 「外から」でない issue は受け入れない。owner/repo でも引ける
  expect(await code(den.issueDesk.acceptIssue("O/A", 2))).toBe("conflict");
  expect(await den.issueDesk.setLater("a", 2, true)).toEqual({ repo: "a", repo_full: "o/a", issue: 2, later: true, work_rev: rev + 2 });
  // 同じ値ならリビジョンも記録も変えない
  expect((await den.issueDesk.setLater("O/A", 2, true)).work_rev).toBe(rev + 2);
  expect(await statusOf(den)).toEqual([[1, "external"], [2, "later"]]);
  expect(await den.issueDesk.setLater("a", 2, false)).toMatchObject({ later: false, work_rev: rev + 3 });
  expect(await stateEvents(den)).toEqual([
    { text: "#2 を Ready にした", url: "https://github.com/o/a/issues/2", tags: ["den"] },
    { text: "#2 を要検討にした", url: "https://github.com/o/a/issues/2", tags: ["den"] },
    { text: "#2 を受け入れた", url: "https://github.com/o/a/issues/2", tags: ["den"] },
  ]);
  expect(await code(den.issueDesk.setLater("nope", 1, true))).toBe("not_found");
  expect(await code(den.issueDesk.setLater("a", 0, true))).toBe("invalid");
  expect(await code(den.issueDesk.setLater("a", 1, "yes"))).toBe("invalid");
  expect(await code(den.issueDesk.acceptIssue("nope", 1))).toBe("not_found");
  expect(await code(den.issueDesk.acceptIssue("a", 0))).toBe("invalid");
});

test("get_issue は issue と PR の本文を GitHub で引いて返す。「外から」「要検討」と閉じた issue も返し、ない番号は invalid、引けなければ github_failed", async () => {
  const body = "## 見出し\n\n- 項目 `code`\n";
  const html = "<h2>見出し</h2>\n<ul>\n<li>項目 <code>code</code></li>\n</ul>";
  const node = (number: number, state = "OPEN") => ({
    ...issueNode(number, state),
    body,
    bodyHTML: html,
    author: { login: "someone" },
    createdAt: "2026-11-05T00:00:00Z",
    labels: { nodes: [{ name: "bug" }] },
  });
  fakeGh({}, { "o/a": [node(1), node(2), node(3, "CLOSED")] });
  const den = await manager([repo("a")]);
  await den.powerDesk.turnOn("a");
  await den.githubDesk.pollWork();
  await den.issueDesk.acceptIssue("a", 2);
  await den.issueDesk.setLater("a", 2, true);
  expect(await statusOf(den)).toEqual([[1, "external"], [2, "later"]]);
  expect(await den.issueDesk.getIssue("a", 1)).toEqual({
    number: 1,
    kind: "issue",
    title: "issue 1",
    body,
    body_html: html,
    state: "open",
    labels: ["bug"],
    author: "someone",
    created_at: Date.parse("2026-11-05T00:00:00Z"),
    updated_at: Date.parse("2026-11-06T00:00:00Z"),
    url: "https://github.com/o/a/issues/1",
  });
  expect((await den.issueDesk.getIssue("O/A", 2)).body).toBe(body);
  expect(await den.issueDesk.getIssue("a", 3)).toMatchObject({ number: 3, state: "closed", body });
  issueLookup({ 9: "PR:MERGED:someone", 11: "fail" });
  // PR も本文まで返す。マージした PR は merged
  expect(await den.issueDesk.getIssue("a", 9)).toMatchObject({ number: 9, kind: "pull", title: "PR 9", state: "merged", author: "someone", url: "https://github.com/o/a/pull/9" });
  const original = console.error;
  console.error = () => {};
  try {
    expect(await code(den.issueDesk.getIssue("a", 10))).toBe("invalid");
    expect(await code(den.issueDesk.getIssue("a", 11))).toBe("github_failed");
  } finally {
    console.error = original;
  }
  expect(await code(den.issueDesk.getIssue("a", 0))).toBe("invalid");
  expect(await code(den.issueDesk.getIssue("nope", 1))).toBe("not_found");
});

test("レビューの指摘は 2 回に分けて記録しても記号が issue ごとに続き、一覧は回ごとにまとまり、状態の替えが一覧に出る", async () => {
  const den = await manager([repo("a")]);
  const call = (name: string, args: Record<string, unknown>) => callTool(den, "mcp", name, args);
  const first = await call("record_findings", {
    repo: "a",
    issue: 9,
    findings: [
      { source: "skill", source_name: "code-review", summary: "空の並びで落ちる", scene: "findings が [] のとき" },
      { source: "persona", summary: "名前が分かりにくい" },
    ],
  });
  expect(first).toMatchObject({ repo: "a", repo_full: "o/a", issue: 9, round: 1 });
  expect((first.findings as Array<{ ref: string }>).map((row) => row.ref)).toEqual(["#9-a", "#9-b"]);
  const second = await call("record_findings", { repo: "O/A", issue: 9, findings: [{ source: "user", summary: "説明が長い" }] });
  expect(second.round).toBe(2);
  expect((second.findings as Array<{ label: string }>).map((row) => row.label)).toEqual(["c"]);
  // ほかの issue は a から
  expect(((await call("record_findings", { repo: "a", issue: 10, findings: [{ source: "user", summary: "別" }] })).findings as Array<{ ref: string }>)[0]!.ref).toBe("#10-a");

  expect(await call("set_finding", { repo: "a", finding: "#9-b", state: "declined", reason: "今の名前で通じる" })).toMatchObject({
    issue: 9,
    finding: { label: "b", state: "declined", reason: "今の名前で通じる", split_to: null },
  });
  await call("set_finding", { repo: "a", finding: "9-c", state: "split", split_to: "#540" });
  await call("set_finding", { repo: "a", finding: "#9-a", state: "fixed" });
  const listed = await call("list_findings", { repo: "a", issue: 9 });
  const rounds = listed.rounds as Array<{ round: number; findings: Array<{ label: string; state: string; reason: string | null; split_to: string | null; source: string }> }>;
  expect(rounds.map((round) => [round.round, round.findings.map((row) => [row.label, row.source, row.state, row.reason, row.split_to])])).toEqual([
    [
      1,
      [
        ["a", "skill", "fixed", null, null],
        ["b", "persona", "declined", "今の名前で通じる", null],
      ],
    ],
    [2, [["c", "user", "split", null, "#540"]]],
  ]);

  // 前の回に足すと、記号は続きから振る
  const added = await call("record_findings", { repo: "a", issue: 9, round: 1, findings: [{ source: "skill", summary: "足した", pre_existing: true }] });
  expect((added.findings as Array<{ ref: string; round: number }>)[0]).toMatchObject({ ref: "#9-d", round: 1, pre_existing: true });
  const relisted = (await call("list_findings", { repo: "a", issue: 9 })).rounds as Array<{ findings: Array<{ pre_existing: boolean }> }>;
  expect(relisted.map((round) => round.findings.length)).toEqual([3, 1]);
  // 前からある不具合の印は、付けなければ false
  expect(relisted.map((round) => round.findings.map((row) => row.pre_existing))).toEqual([[false, false, true], [false]]);

  const fails = (name: string, args: Record<string, unknown>) => code(call(name, args));
  expect(await fails("record_findings", { repo: "a", issue: 9, round: 4, findings: [{ source: "user", summary: "x" }] })).toBe("invalid");
  expect(await fails("record_findings", { repo: "a", issue: 9 })).toBe("invalid");
  expect(await fails("record_findings", { repo: "a", issue: 9, findings: [{ source: "bot", summary: "x" }] })).toBe("invalid");
  expect(await fails("record_findings", { repo: "a", issue: 9, findings: [{ source: "user", summary: "一行\nでない" }] })).toBe("invalid");
  expect(await fails("record_findings", { repo: "a", issue: 9, findings: [{ source: "user", summary: "x", pre_existing: "yes" }] })).toBe("invalid");
  expect(await fails("set_finding", { repo: "a", finding: "#9-b", state: "declined" })).toBe("invalid");
  expect(await fails("set_finding", { repo: "a", finding: "#9-b", state: "split" })).toBe("invalid");
  expect(await fails("set_finding", { repo: "a", finding: "#9-b", state: "accepted", split_to: "#1" })).toBe("invalid");
  // 記号だけでは指せない
  expect(await fails("set_finding", { repo: "a", finding: "b", state: "accepted" })).toBe("invalid");
  expect(await fails("set_finding", { repo: "a", finding: "#8-b", state: "accepted" })).toBe("not_found");
  expect(await fails("set_finding", { repo: "a", finding: "#9-z", state: "accepted" })).toBe("not_found");
  expect(await fails("list_findings", { repo: "nope", issue: 9 })).toBe("not_found");
  expect(await fails("list_findings", { repo: SUPPORT_ID, issue: 9 })).toBe("invalid");

  // 分けた先が指摘のある issue 自身なら invalid（ほかのリポジトリの同じ番号はよい）
  expect(await fails("set_finding", { repo: "a", finding: "#9-c", state: "split", split_to: "#9" })).toBe("invalid");
  expect(await fails("set_finding", { repo: "a", finding: "#9-c", state: "split", split_to: "O/A#9" })).toBe("invalid");
  expect((await call("set_finding", { repo: "a", finding: "#9-c", state: "split", split_to: "o/b#9" })).finding).toMatchObject({ split_to: "o/b#9" });

  // den を起動し直しても残る
  const again = await manager([repo("a")]);
  expect(((await callTool(again, "mcp", "list_findings", { repo: "a", issue: 9 })).rounds as unknown[]).length).toBe(2);
});

test("指摘を記録する・状態を替えるたびに daemon.findings_rev を上げ、人格の一覧のリビジョンも上げてコンソールに知らせる。失敗したら上げない", async () => {
  const den = await manager([repo("a"), repo("b")]);
  const call = (name: string, args: Record<string, unknown>) => callTool(den, "mcp", name, args);
  expect((await den.daemon()).findings_rev).toEqual({ a: 0, b: 0 });
  const personas = (await den.daemon()).versions.personas;
  const changed = waitChanges(den, "a", await waitChanges(den, "a", undefined, 0), 1_000);
  expect((await call("record_findings", { repo: "a", issue: 1, findings: [{ source: "user", summary: "x" }] })).findings_rev).toBe(1);
  expect((await changed).personas).toBeGreaterThan(personas);
  expect((await call("set_finding", { repo: "a", finding: "#1-a", state: "accepted" })).findings_rev).toBe(2);
  await code(call("set_finding", { repo: "a", finding: "#1-b", state: "accepted" }));
  expect((await den.daemon()).findings_rev).toEqual({ a: 2, b: 0 });
  expect((await call("list_findings", { repo: "a", issue: 1 })).findings_rev).toBe(2);
});

test("回ごとにレビューした PR を持ち、PR を替えて記録した回は PR の番号で絞った一覧に分かれて出る。記号は PR ごとに a から振り、回をまたいでも続く", async () => {
  const den = await manager([repo("a")]);
  const call = (name: string, args: Record<string, unknown>) => callTool(den, "mcp", name, args);
  const one = (summary: string) => [{ source: "skill", summary }];
  expect(await call("record_findings", { repo: "a", issue: 9, pr: 20, findings: one("1") })).toMatchObject({ round: 1, pr: 20 });
  expect(await call("record_findings", { repo: "a", issue: 9, pr: 21, findings: one("2") })).toMatchObject({ round: 2, pr: 21 });
  expect(await call("record_findings", { repo: "a", issue: 9, findings: one("3") })).toMatchObject({ round: 3, pr: null });
  // 前の回に足すとき、pr を省けばその回の PR のまま。同じ番号は通し、違えば invalid
  expect(await call("record_findings", { repo: "a", issue: 9, round: 1, findings: one("4") })).toMatchObject({ round: 1, pr: 20 });
  expect(await call("record_findings", { repo: "a", issue: 9, round: 2, pr: 21, findings: one("5") })).toMatchObject({ round: 2, pr: 21 });
  expect(await code(call("record_findings", { repo: "a", issue: 9, round: 1, pr: 21, findings: one("x") }))).toBe("invalid");
  expect(await code(call("record_findings", { repo: "a", issue: 9, round: 3, pr: 20, findings: one("x") }))).toBe("invalid");
  expect(await code(call("record_findings", { repo: "a", issue: 9, pr: 0, findings: one("x") }))).toBe("invalid");

  type Rounds = Array<{ round: number; pr: number | null; findings: Array<{ ref: string }> }>;
  const shape = (rounds: Rounds) => rounds.map((round) => [round.round, round.pr, round.findings.map((row) => row.ref)]);
  const all = (await call("list_findings", { repo: "a", issue: 9 })).rounds as Rounds;
  expect(shape(all)).toEqual([
    [1, 20, ["#20-a", "#20-b"]],
    [2, 21, ["#21-a", "#21-b"]],
    [3, null, ["#9-a"]],
  ]);
  expect(shape((await call("list_findings", { repo: "a", issue: 9, pr: 20 })).rounds as Rounds)).toEqual([[1, 20, ["#20-a", "#20-b"]]]);
  expect(shape((await call("list_findings", { repo: "a", issue: 9, pr: 21 })).rounds as Rounds)).toEqual([[2, 21, ["#21-a", "#21-b"]]]);
  expect((await call("list_findings", { repo: "a", issue: 9, pr: 99 })).rounds).toEqual([]);
  expect(await code(call("list_findings", { repo: "a", issue: 9, pr: "20" }))).toBe("invalid");
  // 同じ PR をほかの issue で記録しても、その PR の記号の続きから振る
  expect(((await call("record_findings", { repo: "a", issue: 10, pr: 20, findings: one("6") })).findings as Array<{ ref: string }>)[0]!.ref).toBe("#20-c");
});

test("指摘のない回も記録でき、一覧に指摘の空の回として出る。記号は振らず、次の回の番号と記号の続きは変わらない", async () => {
  const den = await manager([repo("a")]);
  const call = (name: string, args: Record<string, unknown>) => callTool(den, "mcp", name, args);
  const rev = (await call("record_findings", { repo: "a", issue: 9, pr: 20, findings: [{ source: "skill", summary: "1" }] })).findings_rev as number;
  const empty = await call("record_findings", { repo: "a", issue: 9, pr: 20, findings: [] });
  expect(empty).toMatchObject({ round: 2, pr: 20, findings: [], findings_rev: rev + 1 });
  // 空の並びは新しい回のときだけ。前の回に足すと invalid で、リビジョンも上げない
  expect(await code(call("record_findings", { repo: "a", issue: 9, round: 2, findings: [] }))).toBe("invalid");
  expect(await code(call("record_findings", { repo: "a", issue: 9, round: 1, findings: [] }))).toBe("invalid");
  // 指摘のない回の PR は回で持つので、前の回に足すときもその PR のまま
  expect(await code(call("record_findings", { repo: "a", issue: 9, round: 2, pr: 21, findings: [{ source: "skill", summary: "x" }] }))).toBe("invalid");
  expect(await call("list_personas", {})).toMatchObject({ daemon: { findings_rev: { a: rev + 1 } } });
  expect(await call("record_findings", { repo: "a", issue: 9, findings: [] })).toMatchObject({ round: 3, pr: null, findings: [] });
  expect(((await call("record_findings", { repo: "a", issue: 9, pr: 20, findings: [{ source: "skill", summary: "2" }] })).findings as Array<{ ref: string }>)[0]!.ref).toBe("#20-b");
  type Rounds = Array<{ round: number; pr: number | null; at: number; findings: Array<{ ref: string }> }>;
  const shape = (rounds: Rounds) => rounds.map((round) => [round.round, round.pr, round.findings.map((row) => row.ref)]);
  const all = (await call("list_findings", { repo: "a", issue: 9 })).rounds as Rounds;
  expect(shape(all)).toEqual([
    [1, 20, ["#20-a"]],
    [2, 20, []],
    [3, null, []],
    [4, 20, ["#20-b"]],
  ]);
  expect(all.every((round) => Number.isFinite(round.at))).toBe(true);
  expect(shape((await call("list_findings", { repo: "a", issue: 9, pr: 20 })).rounds as Rounds)).toEqual([
    [1, 20, ["#20-a"]],
    [2, 20, []],
    [4, 20, ["#20-b"]],
  ]);
  // 起動し直しても残る
  const again = await manager([repo("a")]);
  expect(shape((await callTool(again, "mcp", "list_findings", { repo: "a", issue: 9 })).rounds as Rounds)).toEqual(shape(all));
});

test("set_finding は #<PR>-<記号> で替えられ、ほかの PR の記号では not_found。PR のない回の指摘は #<issue>-<記号> で替える", async () => {
  const den = await manager([repo("a")]);
  const call = (name: string, args: Record<string, unknown>) => callTool(den, "mcp", name, args);
  const one = (summary: string) => [{ source: "skill", summary }];
  await call("record_findings", { repo: "a", issue: 9, pr: 20, findings: [...one("1"), ...one("2")] });
  await call("record_findings", { repo: "a", issue: 9, pr: 21, findings: one("3") });
  await call("record_findings", { repo: "a", issue: 9, findings: one("4") });
  expect(await call("set_finding", { repo: "a", finding: "#20-b", state: "accepted" })).toMatchObject({ issue: 9, finding: { ref: "#20-b", label: "b", round: 1, state: "accepted" } });
  expect(await call("set_finding", { repo: "a", finding: "#21-a", state: "fixed" })).toMatchObject({ issue: 9, finding: { ref: "#21-a", summary: "3", state: "fixed" } });
  expect(await call("set_finding", { repo: "a", finding: "#9-a", state: "declined", reason: "今のままでよい" })).toMatchObject({ finding: { ref: "#9-a", summary: "4" } });
  // #21 には b がなく、#9 の PR のない指摘も a だけ
  expect(await code(call("set_finding", { repo: "a", finding: "#21-b", state: "accepted" }))).toBe("not_found");
  expect(await code(call("set_finding", { repo: "a", finding: "#9-b", state: "accepted" }))).toBe("not_found");
  expect(await code(call("set_finding", { repo: "a", finding: "#22-a", state: "accepted" }))).toBe("not_found");
  // 番号は 15 桁まで（16 桁は Number で丸まる）
  expect(await code(call("set_finding", { repo: "a", finding: "#999999999999999-a", state: "accepted" }))).toBe("not_found");
  expect(await code(call("set_finding", { repo: "a", finding: "#9999999999999999-a", state: "accepted" }))).toBe("invalid");
  // 分けた先が指摘のある issue 自身なら、PR で指しても invalid
  expect(await code(call("set_finding", { repo: "a", finding: "#20-a", state: "split", split_to: "#9" }))).toBe("invalid");
  const rounds = (await call("list_findings", { repo: "a", issue: 9 })).rounds as Array<{ findings: Array<{ ref: string; state: string }> }>;
  expect(rounds.flatMap((round) => round.findings.map((row) => [row.ref, row.state]))).toEqual([
    ["#20-a", "open"],
    ["#20-b", "accepted"],
    ["#21-a", "fixed"],
    ["#9-a", "declined"],
  ]);
});

test("指摘の記号は a から z の次に aa と続く", () => {
  expect([1, 2, 26, 27, 28, 52, 53, 702, 703].map(findingLabel)).toEqual(["a", "b", "z", "aa", "ab", "az", "ba", "zz", "aaa"]);
});

test("持っている結果にない番号は GitHub で引いて決める。受け入れるのは open な issue だけで、PR・ない番号・閉じた issue・確かめられないものは受け入れない", async () => {
  fakeGh({}, { "o/a": [issueNode(1)] });
  issueLookup({ 7: "OPEN", 8: "CLOSED", 9: "PR", 11: "fail" });
  const den = await manager([repo("a")]);
  await den.powerDesk.turnOn("a");
  await den.githubDesk.pollWork();
  const original = console.error;
  console.error = () => {};
  try {
    expect((await den.issueDesk.acceptIssue("a", 7)).later).toBe(false);
    expect(await code(den.issueDesk.acceptIssue("a", 8))).toBe("conflict");
    expect(await code(den.issueDesk.acceptIssue("a", 9))).toBe("invalid");
    expect(await code(den.issueDesk.acceptIssue("a", 10))).toBe("invalid");
    expect(await code(den.issueDesk.acceptIssue("a", 11))).toBe("github_failed");
    // 受け入れた #7 は、持っている結果になくても引いて「要検討」を付けられる。閉じた issue には付けない
    expect((await den.issueDesk.setLater("a", 7, true)).later).toBe(true);
    expect(await code(den.issueDesk.setLater("a", 8, true))).toBe("conflict");
    expect(await code(den.issueDesk.setLater("a", 9, false))).toBe("invalid");
    expect(await code(den.issueDesk.setLater("a", 11, false))).toBe("github_failed");
  } finally {
    console.error = original;
  }
  // 持っている issue は引かない
  await den.issueDesk.acceptIssue("a", 1);
  await den.issueDesk.setLater("a", 1, true);
  expect(h.lookups).toEqual([7, 8, 9, 10, 11, 7, 8, 9, 11]);
});

test("受け入れた後に信頼するアカウント以外が本文かタイトルを変えると「外から」に戻り、記録に 1 度だけ残す。受け入れ直すと Ready", async () => {
  h.trusted = ["Alice"];
  const node = (number: number, extra: object = {}) => ({ ...issueNode(number), ...extra });
  fakeGh({}, { "o/a": [1, 2, 3, 4, 5].map((n) => node(n)) });
  const den = await manager([repo("a")]);
  await den.powerDesk.turnOn("a");
  await den.githubDesk.pollWork();
  for (const n of [1, 2, 3, 4, 5]) await den.issueDesk.acceptIssue("a", n);
  await den.issueDesk.setLater("a", 1, true);
  const later = iso(h.clock + 1_000);
  const rename = (login: string, at = later) => ({ timelineItems: { nodes: [{ createdAt: at, actor: { login } }] } });
  fakeGh({}, {
    "o/a": [
      // 信頼するアカウント以外が本文を編集した
      node(1, { lastEditedAt: later, editor: { login: "mallory" } }),
      // 信頼するアカウント以外がタイトルを変えた
      node(2, rename("mallory")),
      // den を動かしているアカウントが本文を編集し、設定で足したアカウントがタイトルを変えた（大文字と小文字は区別しない）
      node(3, { lastEditedAt: later, editor: { login: "Cognitom-Bot" }, ...rename("alice") }),
      // ラベルとコメント（更新の時刻だけが変わる）
      node(4, { updatedAt: later, labels: { nodes: [{ name: "bug" }] } }),
      // 受け入れる前の編集
      node(5, { lastEditedAt: iso(0), editor: { login: "mallory" }, ...rename("mallory", iso(0)) }),
    ],
  });
  await den.githubDesk.pollWork();
  expect(await statusOf(den)).toEqual([[1, "external"], [2, "external"], [3, "now"], [4, "now"], [5, "now"]]);
  const rewritten = async (target = den) => (await stateEvents(target)).filter((event) => event.text.endsWith("が外から書き換えられた"));
  expect((await rewritten()).sort((a, b) => a.text.localeCompare(b.text))).toEqual([
    { text: "#1 が外から書き換えられた", url: "https://github.com/o/a/issues/1", tags: ["den"] },
    { text: "#2 が外から書き換えられた", url: "https://github.com/o/a/issues/2", tags: ["den"] },
  ]);
  // 見回りを重ねても、起動し直しても、通知を重ねない
  await den.githubDesk.pollWork();
  const second = await manager([repo("a")]);
  await second.githubDesk.pollWork();
  expect(await rewritten(second)).toHaveLength(2);
  // 外から書き換えられた issue には手を出さない
  expect(await code(second.issueDesk.setLater("a", 1, false))).toBe("conflict");
  expect(await code(second.queueDesk.setActive("a", 2, true))).toBe("conflict");
  // 受け入れ直すと Ready（「要検討」のフラグも外れる）
  h.clock += 10_000;
  expect(await second.issueDesk.acceptIssue("a", 1)).toMatchObject({ later: false });
  expect(await statusOf(second)).toEqual([[1, "now"], [2, "external"], [3, "now"], [4, "now"], [5, "now"]]);
  // 受け入れ直した後にまた書き換えられたら、また知らせる
  const again = iso(h.clock + 1_000);
  fakeGh({}, { "o/a": [node(1, { lastEditedAt: again, editor: { login: "mallory" } }), node(2, rename("mallory")), node(3), node(4), node(5)] });
  await second.githubDesk.pollWork();
  expect(await statusOf(second)).toEqual([[1, "external"], [2, "external"], [3, "now"], [4, "now"], [5, "now"]]);
  const texts = (await rewritten(second)).map((event) => event.text);
  expect(texts).toHaveLength(3);
  expect(texts[0]).toBe("#1 が外から書き換えられた");
});

test("本文は編集の履歴で見る。信頼外の編集の後に信頼するアカウントが編集しても「外から」。履歴より古い編集があり、取った分がどれも受け入れた後なら「外から」", async () => {
  fakeGh({}, { "o/a": [issueNode(1), issueNode(2), issueNode(3)] });
  const den = await manager([repo("a")]);
  await den.powerDesk.turnOn("a");
  await den.githubDesk.pollWork();
  for (const n of [1, 2, 3]) await den.issueDesk.acceptIssue("a", n);
  const after = (ms: number) => iso(h.clock + ms);
  // 編集は古い順に並べて渡し、GitHub と同じく新しい順に返す
  const history = (edits: Array<[string, string]>, more = false) => ({
    userContentEdits: { nodes: edits.map(([login, at]) => ({ editedAt: at, editor: { login } })).reverse(), pageInfo: { hasNextPage: more } },
    lastEditedAt: edits.at(-1)![1],
    editor: { login: edits.at(-1)![0] },
  });
  fakeGh({}, {
    "o/a": [
      // 信頼外の編集の後に、den を動かしているアカウントが追記した
      { ...issueNode(1), ...history([["mallory", after(1_000)], ["cognitom-bot", after(2_000)]]) },
      // 取った履歴はどれも受け入れた後の信頼する編集で、それより古い編集がまだある
      { ...issueNode(2), ...history([["cognitom-bot", after(1_000)], ["cognitom-bot", after(2_000)]], true) },
      // 取った履歴に受け入れる前の編集がある（その先はもっと前）
      { ...issueNode(3), ...history([["mallory", iso(0)], ["cognitom-bot", after(2_000)]], true) },
    ],
  });
  await den.githubDesk.pollWork();
  expect(await statusOf(den)).toEqual([[1, "external"], [2, "external"], [3, "now"]]);
});

test("信頼するアカウントだけで 10 回を超えて直された issue は「10 回を超えて直された」、信頼しないアカウントが直した issue は「外から書き換えられた」と知らせ、マージ権を外す理由も分ける", async () => {
  fakeGh({ "o/a": [] }, { "o/a": [issueNode(1), issueNode(2)] });
  const den = await manager([repo("a")]);
  await den.powerDesk.turnOn("a");
  await den.githubDesk.pollWork();
  for (const n of [1, 2]) await den.issueDesk.acceptIssue("a", n);
  await den.mergeDesk.setMerge("a", "issues", [1, 2]);
  // 本文を 11 回直した。GitHub は新しい 10 件を新しい順に返し、残りがあると知らせる
  const at = (n: number) => iso(h.clock + 1_000 * n);
  const eleven = Array.from({ length: 11 }, (_, i) => ({ editedAt: at(i + 1), editor: { login: "cognitom-bot" } })).reverse();
  fakeGh({ "o/a": [] }, {
    "o/a": [
      { ...issueNode(1), userContentEdits: { nodes: eleven.slice(0, 10), pageInfo: { hasNextPage: true } }, lastEditedAt: at(11), editor: { login: "cognitom-bot" } },
      { ...issueNode(2), userContentEdits: { nodes: [{ editedAt: at(1), editor: { login: "mallory" } }], pageInfo: { hasNextPage: false } }, lastEditedAt: at(1), editor: { login: "mallory" } },
    ],
  });
  await den.githubDesk.pollWork();
  expect(await statusOf(den)).toEqual([[1, "external"], [2, "external"]]);
  expect((await stateEvents(den)).filter((event) => !event.text.endsWith("を受け入れた")).sort((a, b) => a.text.localeCompare(b.text))).toEqual([
    { text: "#1 は 10 回を超えて編集されたので、受け入れ直してください", url: "https://github.com/o/a/issues/1", tags: ["den"] },
    { text: "#2 が外から書き換えられた", url: "https://github.com/o/a/issues/2", tags: ["den"] },
  ]);
  expect((await mergeEventsOf(den, "a")).map((event) => event.text).filter((text) => text.includes("OFF")).sort()).toEqual(["マージ権を OFF #1（10 回を超えて編集された）", "マージ権を OFF #2（外から書き換えられた）"]);
  expect((await den.eventDesk.get("a")).merge).toMatchObject({ mode: "none", issues: [] });
});

test("den を動かしているアカウントが取れない間は、編集では「外から」にしない（マージの判定は、受け入れた後に編集のある issue を閉じる PR を止める）。取れたら、信頼外の編集で「外から」になる", async () => {
  h.trusted = ["alice"];
  const pulls = { "o/a": [closing(85, [1]), closing(86, [2]), closing(87, [3]), closing(88, [4])] };
  fakeGh(pulls, { "o/a": [issueNode(1), issueNode(2), issueNode(3), issueNode(4)] });
  h.ghViewer = null;
  const den = await manager([repo("a")]);
  await den.powerDesk.turnOn("a");
  await den.githubDesk.pollWork();
  for (const n of [1, 2, 3, 4]) await den.issueDesk.acceptIssue("a", n);
  const edited = (number: number, login: string) => ({ ...issueNode(number), lastEditedAt: iso(h.clock + 1_000), editor: { login } });
  fakeGh(pulls, { "o/a": [edited(1, "cognitom-bot"), edited(2, "mallory"), edited(3, "alice"), issueNode(4)] });
  await den.githubDesk.pollWork();
  expect(await statusOf(den)).toEqual([[1, "now"], [2, "now"], [3, "now"], [4, "now"]]);
  // list_issues は、マージの判定と同じく、確かめられない編集のある issue を「外から」として番号と段階だけを返す
  expect((await den.issueDesk.listIssues("a", undefined, {})).issues.map((row) => ("title" in row ? [row.number, row.state, row.title] : [row.number, row.state]))).toEqual([
    [1, "external"],
    [2, "external"],
    [3, "ready", "issue 3"],
    [4, "ready", "issue 4"],
  ]);
  // 宣言も「要検討」も、編集では止めない。記録も残さない
  expect((await den.queueDesk.setActive("a", 1, true)).working).toHaveLength(1);
  expect(await stateEvents(den)).not.toContainEqual(expect.objectContaining({ text: "#2 が外から書き換えられた" }));
  // マージの判定は、設定で足したアカウント以外の編集がある issue を閉じる PR を、確かめられないとして止める
  await den.mergeDesk.setMerge("a", "all", undefined);
  reviewed();
  const check = (command: string) => den.mergeDesk.mergeCheck("000000a0-session", command, "/p/a");
  const unknown = (pull: number, issue: number) => ({ decision: "deny", reason: `PR #${pull} が閉じる #${issue} の状態を確認できないのでブロックしました` }) as const;
  reviewed(85, 86, 87, 88);
  expect(await check("gh pr merge 85")).toEqual(unknown(85, 1));
  expect(await check("gh pr merge 86")).toEqual(unknown(86, 2));
  expect(await check("gh pr merge 87")).toEqual({ decision: "allow" });
  expect(await check("gh pr merge 88")).toEqual({ decision: "allow" });
  expect((await den.issueDesk.setLater("a", 2, true)).later).toBe(true);
  // 取れたら、信頼外の編集の #2 は「外から」になり、知らせる
  h.ghViewer = "cognitom-bot";
  await den.githubDesk.pollWork();
  expect(await statusOf(den)).toEqual([[1, "now"], [2, "external"], [3, "now"], [4, "now"]]);
  expect((await stateEvents(den))[0]).toMatchObject({ text: "#2 が外から書き換えられた" });
  expect(await check("gh pr merge 85")).toEqual({ decision: "allow" });
});

test("受け入れた時刻は、その issue の最新の変更（本文の編集、タイトルの変更、作られた時刻）の時刻。コンソールで見た後の編集は受け入れず、den の時計の遅れにも左右されない", async () => {
  // GitHub の時刻は den の時計より先にある（den の時計が遅れている）
  const base = h.clock + 3_600_000;
  const ahead = (ms: number) => iso(base + ms);
  const node = (number: number, extra: object) => ({ ...issueNode(number), createdAt: ahead(0), ...extra });
  fakeGh({}, {
    "o/a": [
      node(1, { lastEditedAt: ahead(1_000), editor: { login: "mallory" } }),
      node(2, { timelineItems: { nodes: [{ createdAt: ahead(2_000), actor: { login: "mallory" } }] } }),
      node(3, {}),
    ],
  });
  const den = await manager([repo("a")]);
  await den.powerDesk.turnOn("a");
  await den.githubDesk.pollWork();
  for (const n of [1, 2, 3]) await den.issueDesk.acceptIssue("a", n);
  expect(await statusOf(den)).toEqual([[1, "now"], [2, "now"], [3, "now"]]);
  // コンソールで見た後（持っている結果の後）の編集は受け入れていない
  fakeGh({}, { "o/a": [node(1, { lastEditedAt: ahead(5_000), editor: { login: "mallory" } }), node(2, { timelineItems: { nodes: [{ createdAt: ahead(2_000), actor: { login: "mallory" } }] } }), node(3, {})] });
  await den.githubDesk.pollWork();
  expect(await statusOf(den)).toEqual([[1, "external"], [2, "now"], [3, "now"]]);
});

test("人格が立てたばかりの issue を閉じる PR は、マージの判定でもトランスクリプトを読んでから決める", async () => {
  fakeGh({ "o/a": [closing(85, [7])] }, { "o/a": [] });
  const den = await manager([repo("a")]);
  await den.powerDesk.turnOn("a");
  await den.githubDesk.pollWork();
  await den.mergeDesk.setMerge("a", "all", undefined);
  // 見回りの前に、人格が #7 を立て、#7 を閉じる PR #85 を出した
  fakeGh({ "o/a": [closing(85, [7])] }, { "o/a": [issueNode(7)] });
  await append("a", "000000a0-session", bash("c1", "gh issue create -t x -b y"), bashResult("c1", "https://github.com/o/a/issues/7"));
  reviewed(85, 86);
  expect(await den.mergeDesk.mergeCheck("000000a0-session", "gh pr merge 85", "/p/a")).toEqual({ decision: "allow" });
  // 人格が立てていない issue を閉じる PR は、読んでも「外から」として止める
  fakeGh({ "o/a": [closing(86, [9])] }, { "o/a": [issueNode(9)] });
  expect((await den.mergeDesk.mergeCheck("000000a0-session", "gh pr merge 86", "/p/a")).decision).toBe("deny");
});

test("マージの判定で閉じる issue を引き直す時間は、PR を決める時間と別に持つ", async () => {
  fakeGh({ "o/a": [closing(85, [1])] }, { "o/a": [issueNode(1)] });
  const den = await manager([repo("a")]);
  await den.powerDesk.turnOn("a");
  await den.githubDesk.pollWork();
  await den.issueDesk.acceptIssue("a", 1);
  await den.mergeDesk.setMerge("a", "all", undefined);
  // git で PR を決めるのに、PR を決める時間を使い切る（番号の PR は持っている結果から引く）。その後に、信頼外のアカウントが #1 の本文を書き換えていた
  const desk = den.mergeDesk as unknown as { pullHead: (cwd: string, until: number) => Promise<PullHead | null> };
  desk.pullHead = async (_cwd, until) => {
    await Bun.sleep(Math.max(0, until - Date.now() + 20));
    return { kind: "number", number: 85 };
  };
  fakeGh({ "o/a": [closing(85, [1])] }, { "o/a": [{ ...issueNode(1), lastEditedAt: iso(h.clock + 1_000), editor: { login: "mallory" } }] });
  expect((await den.mergeDesk.mergeCheck("000000a0-session", "gh pr merge", "/p/a")).decision).toBe("deny");
});

test("set_active は呼んだ人格のトランスクリプトを先に読み、決まらなければオンラインの人格すべてを読む。set_later ははじめから全員を読む", async () => {
  fakeGh({}, { "o/a": [] });
  issueLookup({ 7: "OPEN", 8: "OPEN", 9: "OPEN" });
  const den = await manager([repo("a")]);
  await den.powerDesk.turnOn("a");
  await den.githubDesk.pollWork();
  const worker = await den.powerDesk.split("a", "担当", "", null);
  const session = (await den.eventDesk.get(worker.id)).session_id!;
  // 担当が #7・#8・#9 を立てた
  await append(
    "a",
    session,
    bash("c1", "gh issue create -t x -b y"),
    bashResult("c1", "https://github.com/o/a/issues/7"),
    bash("c2", "gh issue create -t x -b y"),
    bashResult("c2", "https://github.com/o/a/issues/8"),
    bash("c3", "gh issue create -t x -b y"),
    bashResult("c3", "https://github.com/o/a/issues/9"),
  );
  // 呼んだ人格（担当）は、自分の立てたばかりの issue を対応中にできる
  expect((await den.queueDesk.setActive(worker.id, 7, true)).working.map((row) => row.id)).toEqual([worker.id]);
  expect((await den.issueDesk.setLater("a", 8, true)).later).toBe(true);
  // メインが対応中にするときも、メインを読んで決まらなければ担当のトランスクリプトを読む
  expect((await den.queueDesk.setActive("a", 9, true)).working.map((row) => row.id)).toEqual(["a"]);
});

test("人格が多く、全員を読むと解析の時間を使い切るときも、呼んだ人格（queue_issue は渡す相手）の立てたばかりの issue は通る", async () => {
  const slow = slowAnalyzer();
  h.analyzer = slow;
  h.talkBudget = 300;
  try {
    fakeGh({}, { "o/a": [] });
    issueLookup({ 7: "OPEN", 8: "OPEN" });
    const den = await manager([repo("a")]);
    await den.powerDesk.turnOn("a");
    await den.githubDesk.pollWork();
    const mine = await den.powerDesk.split("a", "担当1", "", null);
    const others = [await den.powerDesk.split("a", "担当2", "", null), await den.powerDesk.split("a", "担当3", "", null)];
    // ほかの担当のトランスクリプトには、解析に時間のかかる行がある（読むと時間を使い切る）
    for (const other of others) await append("a", (await den.eventDesk.get(other.id)).session_id!, bash("s1", "sudo a SLOW5000"), bashResult("s1", ""));
    await append("a", "000000a0-session", bash("s1", "sudo a SLOW5000"), bashResult("s1", ""));
    // 担当1 が #7 と #8 を立てた
    await append(
      "a",
      (await den.eventDesk.get(mine.id)).session_id!,
      bash("c1", "gh issue create -t x -b y"),
      bashResult("c1", "https://github.com/o/a/issues/7"),
      bash("c2", "gh issue create -t x -b y"),
      bashResult("c2", "https://github.com/o/a/issues/8"),
    );
    await errorsOf(async () => {
      expect((await den.queueDesk.setActive(mine.id, 7, true)).working.map((row) => row.id)).toEqual([mine.id]);
      expect(await den.queueDesk.queueIssue(mine.id, 8, undefined)).toMatchObject({ owner: { id: mine.id } });
    });
  } finally {
    slow.close();
  }
}, 20000);

test("人格が立てたばかりで、作成の記録をまだ読んでいない issue も、set_active と set_later はトランスクリプトを読んでから決める", async () => {
  fakeGh({}, { "o/a": [] });
  issueLookup({ 7: "OPEN", 8: "OPEN" });
  const den = await manager([repo("a")]);
  await den.powerDesk.turnOn("a");
  await den.githubDesk.pollWork();
  // 見回りの前に、人格が #7 と #8 を立てた
  await append(
    "a",
    "000000a0-session",
    bash("c1", "gh issue create -t x -b y"),
    bashResult("c1", "https://github.com/o/a/issues/7"),
    bash("c2", "gh issue create -t x -b y"),
    bashResult("c2", "https://github.com/o/a/issues/8"),
  );
  expect((await den.queueDesk.setActive("a", 7, true)).working.map((row) => row.id)).toEqual(["a"]);
  expect((await den.issueDesk.setLater("a", 8, true)).later).toBe(true);
  // 人格が立てていない issue は、読んでも「外から」
  issueLookup({ 9: "OPEN" });
  expect(await code(den.queueDesk.setActive("a", 9, true))).toBe("conflict");
  expect(await code(den.issueDesk.setLater("a", 9, true))).toBe("conflict");
});

test("ほかの人格が立てたばかりの issue も、queue_issue と set_active はオンラインの人格すべてのトランスクリプトを読んでから決める", async () => {
  fakeGh({}, { "o/a": [] });
  issueLookup({ 7: "OPEN", 8: "OPEN" });
  const den = await manager([repo("a")]);
  await den.powerDesk.turnOn("a");
  const worker = await den.powerDesk.split("a", "担当", "", null);
  await den.githubDesk.pollWork();
  // 見回りの前に、メインが #7 と #8 を立てた
  await append(
    "a",
    "000000a0-session",
    bash("c1", "gh issue create -t x -b y"),
    bashResult("c1", "https://github.com/o/a/issues/7"),
    bash("c2", "gh issue create -t x -b y"),
    bashResult("c2", "https://github.com/o/a/issues/8"),
  );
  // 担当のキューに入れる・担当が対応中にする
  expect(await den.queueDesk.queueIssue(worker.id, 7, undefined)).toMatchObject({ owner: { id: worker.id }, position: 1 });
  expect((await den.queueDesk.setActive(worker.id, 8, true)).working.map((row) => row.id)).toEqual([worker.id]);
  // 人格が立てていない issue は、読んでも「外から」
  issueLookup({ 9: "OPEN" });
  expect(await code(den.queueDesk.queueIssue(worker.id, 9, undefined))).toBe("conflict");
});

test("見回りでは、持っている open な issue に見当たらない issue の状態を GitHub で 1 件ずつ引き、閉じた・ない・PR なら対応中を外す。引けなければ残す", async () => {
  fakeGh({}, { "o/a": [issueNode(1), issueNode(2), issueNode(3), issueNode(4), issueNode(5)] });
  const den = await manager([repo("a")]);
  await den.powerDesk.turnOn("a");
  await den.githubDesk.pollWork();
  for (const n of [1, 2, 3, 4, 5]) await den.issueDesk.acceptIssue("a", n);
  for (const n of [1, 2, 3, 4, 5]) await den.queueDesk.setActive("a", n, true);
  // 1 は持っている結果で open のまま。ほかは持っている 100 件の外へ出た
  fakeGh({}, { "o/a": [issueNode(1)] });
  issueLookup({ 2: "OPEN", 3: "CLOSED", 4: "PR", 6: "OPEN", 5: "fail" });
  const original = console.error;
  console.error = () => {};
  try {
    await den.githubDesk.pollWork();
  } finally {
    console.error = original;
  }
  expect(h.lookups.sort()).toEqual([2, 3, 4, 5]);
  // 2（open）と 5（引けない）は残る。宣言は持っている結果の外の issue にも残るので、list_work には 1 だけが載る
  expect(await workingOf(den)).toEqual([[1, ["a"]]]);
  // 外した 3・4 は、また見えても宣言がない。受け入れた状態は残る
  fakeGh({}, { "o/a": [issueNode(1), issueNode(2), issueNode(3), issueNode(4), issueNode(5)] });
  await den.githubDesk.pollWork();
  expect(await workingOf(den)).toEqual([[1, ["a"]], [2, ["a"]], [3, []], [4, []], [5, ["a"]]]);
  expect(await statusOf(den)).toEqual([[1, "now"], [2, "now"], [3, "now"], [4, "now"], [5, "now"]]);
});

test("open な issue を上限で読み止めたら、見回りでは持っている結果に見当たらない issue の宣言を GitHub で引かずに残す。持っている結果で閉じた issue の宣言は外す", async () => {
  fakeGh({}, { "o/a": [issueNode(1), issueNode(2), issueNode(3)] });
  const den = await manager([repo("a")]);
  await den.powerDesk.turnOn("a");
  await den.githubDesk.pollWork();
  for (const n of [1, 2, 3]) await den.issueDesk.acceptIssue("a", n);
  for (const n of [1, 2, 3]) await den.queueDesk.setActive("a", n, true);
  // open な issue のページがいつまでも続く（上限で読み止める）。2 は上限の外にあり、3 は閉じた
  const inner = h.gh;
  h.gh = async (args) => {
    if (graphqlOf(args).kind !== "issue list") return inner(args);
    const repository = { open: { nodes: [issueNode(1)], pageInfo: { hasNextPage: true, endCursor: "c" } }, closed: { nodes: [issueNode(3, "CLOSED")] } };
    return { code: 0, stdout: JSON.stringify({ data: { repository } }), stderr: "" };
  };
  issueLookup({ 2: "CLOSED" });
  await den.githubDesk.pollWork();
  expect(h.lookups).toEqual([]);
  expect((await den.issueDesk.work("a")).issues.map((issue) => issue.number)).toEqual([1]);
  // 読み止めなくなれば引いて外す
  fakeGh({}, { "o/a": [issueNode(1)] });
  issueLookup({ 2: "CLOSED" });
  await den.githubDesk.pollWork();
  expect(h.lookups).toEqual([2]);
  fakeGh({}, { "o/a": [issueNode(1), issueNode(2), issueNode(3)] });
  await den.githubDesk.pollWork();
  expect(await workingOf(den)).toEqual([[1, ["a"]], [2, []], [3, []]]);
});

test("宣言を外す処理と、外から書き換えられた issue を確かめる処理が den.db で失敗しても、マージ権の外しと PR の記録は続ける", async () => {
  fakeGh({ "o/a": [pr(3, "OPEN")] }, { "o/a": [issueNode(1), issueNode(2)] });
  const den = await manager([repo("a")]);
  await den.powerDesk.turnOn("a");
  await den.githubDesk.pollWork();
  await den.issueDesk.acceptIssue("a", 1);
  await den.queueDesk.setActive("a", 1, true);
  await den.mergeDesk.setMerge("a", "issues", [2]);
  const inner = stateOf(den);
  inner.working.clear = () => {
    throw new Error("書けない");
  };
  inner.states.of = () => {
    throw new Error("読めない");
  };
  fakeGh({ "o/a": [pr(3, "MERGED")] }, { "o/a": [issueNode(1, "CLOSED"), issueNode(2, "CLOSED")] });
  const original = console.error;
  console.error = () => {};
  try {
    await den.githubDesk.pollWork();
  } finally {
    console.error = original;
  }
  expect((await den.eventDesk.get("a")).merge.mode).toBe("none");
  expect(await pullEventsOf(den, "a")).toEqual([{ text: "PR #3 がマージされた", tags: ["github", "important"], url: "https://github.com/o/a/pull/3" }]);
});

test("状態は den を起動し直しても残り、issue が閉じても消さない。開き直した issue は閉じる前の状態に戻る（立てた人格も）", async () => {
  fakeGh({}, { "o/a": [issueNode(1), issueNode(2), issueNode(3), issueNode(4), issueNode(5, "CLOSED")] });
  const first = await manager([repo("a")]);
  await first.powerDesk.turnOn("a");
  await first.githubDesk.pollWork();
  await first.issueDesk.acceptIssue("a", 1);
  await first.issueDesk.acceptIssue("a", 2);
  await first.issueDesk.setLater("a", 2, true);
  // #3 は人格が立てた
  await append("a", "000000a0-session", bash("c1", "gh issue create -t x -b y"), bashResult("c1", "https://github.com/o/a/issues/3"));
  await first.tick();
  // 持っている結果で閉じている issue は受け入れず、「要検討」も付けない
  expect(await code(first.issueDesk.acceptIssue("a", 5))).toBe("conflict");
  expect(await code(first.issueDesk.setLater("a", 5, true))).toBe("conflict");
  const second = await manager([repo("a")]);
  await second.githubDesk.pollWork();
  expect(await statusOf(second)).toEqual([[1, "now"], [2, "later"], [3, "now"], [4, "external"]]);
  const creators = async () => (await second.issueDesk.work("a")).issues.map((issue) => [issue.number, issue.created_by?.id ?? null]).sort((a, b) => Number(a[0]) - Number(b[0]));
  expect(await creators()).toEqual([[1, null], [2, null], [3, "a"], [4, null]]);
  // 閉じても消さず、開き直したら前の状態に戻る
  fakeGh({}, { "o/a": [1, 2, 3, 4].map((n) => issueNode(n, "CLOSED")) });
  await second.githubDesk.pollWork();
  expect(await statusOf(second)).toEqual([]);
  // 閉じた issue の「要検討」は外せる
  expect(await second.issueDesk.setLater("a", 2, false)).toMatchObject({ later: false });
  fakeGh({}, { "o/a": [1, 2, 3, 4].map((n) => issueNode(n)) });
  await second.githubDesk.pollWork();
  expect(await statusOf(second)).toEqual([[1, "now"], [2, "now"], [3, "now"], [4, "external"]]);
  expect(await creators()).toEqual([[1, null], [2, null], [3, "a"], [4, null]]);
});

test("人格が立てた issue は立てた時刻に受け入れた Ready。初めに人格が立てたと分からず「外から」でも、後から作成の記録が分かれば Ready", async () => {
  const created = iso(h.clock);
  fakeGh({}, { "o/a": [{ ...issueNode(1), createdAt: created }, issueNode(2)] });
  const den = await manager([repo("a")]);
  await den.powerDesk.turnOn("a");
  await den.githubDesk.pollWork();
  expect(await statusOf(den)).toEqual([[1, "external"], [2, "external"]]);
  const rev = (await den.issueDesk.work("a")).work_rev;
  await append("a", "000000a0-session", bash("c1", "gh issue create -t x -b y"), bashResult("c1", "https://github.com/o/a/issues/1"));
  await den.tick();
  expect(await statusOf(den)).toEqual([[1, "now"], [2, "external"]]);
  expect((await den.issueDesk.work("a")).work_rev).toBeGreaterThan(rev);
  // 立てた後に den を動かしているアカウントが本文を変えても Ready のまま。ほかの人が変えたら「外から」
  const edited = (login: string) => ({ ...issueNode(1), createdAt: created, lastEditedAt: iso(h.clock + 1_000), editor: { login } });
  fakeGh({}, { "o/a": [edited("cognitom-bot"), issueNode(2)] });
  await den.githubDesk.pollWork();
  expect(await statusOf(den)).toEqual([[1, "now"], [2, "external"]]);
  fakeGh({}, { "o/a": [edited("mallory"), issueNode(2)] });
  await den.githubDesk.pollWork();
  expect(await statusOf(den)).toEqual([[1, "external"], [2, "external"]]);
  expect((await stateEvents(den)).map((event) => event.text)).toEqual(["#1 が外から書き換えられた"]);
});
