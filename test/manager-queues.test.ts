// manager のテスト: 立てた issue・対応中の issue とキュー・差分。下ごしらえは manager-harness.ts。
import { expect, spyOn, test } from "bun:test";
import { join } from "node:path";
import { DenError } from "../src/state/errors.ts";
import { IssueCreators } from "../src/state/creators.ts";
import { Events, type NewEvent } from "../src/state/events.ts";
import { Manager } from "../src/manager.ts";
import { advanceText, stopText } from "../src/desk/queue-desk.ts";
import { append, bash, bashResult, closedIdle, closing, code, failHeartbeats, fakeGh, fresh, ghLabel, githubOf, h, iso, issueLookup, issueNode, listedManager, madeNode, manager, mergeEventsOf, online, peer, pr,pullEventsOf, queued, repo, reviewed, settle, stateOf, statusOf, titlesOf, useManagerHarness, waitChanges, workingOf, writeRepos } from "./manager-harness.ts";

useManagerHarness();

/** 番号の分からない作成のタイトル。 */
const pendingTitles = () => (h.events!.database.query("SELECT title FROM issue_creations ORDER BY id").all() as Array<{ title: string }>).map((row) => row.title);

test("URL を出さずに立てた issue は、タイトルが同じで、den を動かしているアカウントが前後 5 分以内に立てた open な issue 1 件に結び付く。起動し直しても残り、1 日たつと消える", async () => {
  fakeGh({}, { "o/a": [] });
  const first = await manager([repo("a")]);
  await first.powerDesk.turnOn("a");
  await first.githubDesk.pollWork();
  await append(
    "a",
    "000000a0-session",
    bash("c1", "A=$(gh issue create -t ' 直す ' -b y | grep -o '[0-9]*$') && echo A=$A"),
    bashResult("c1", "A=1"),
    bash("c2", "gh issue create -t 題違い -b y | tail -1"),
    bashResult("c2", "2"),
    bash("c3", "gh issue create -t 作者違い -b y | tail -1"),
    bashResult("c3", "3"),
    bash("c4", "gh issue create -t 時刻違い -b y | tail -1"),
    bashResult("c4", "4"),
    bash("c5", "gh issue create -t 重複 -b y | tail -1"),
    bashResult("c5", "5"),
    // #7 は URL を出して立てた。同じタイトルの #8 を URL を出さずに立てた
    bash("c6", "gh issue create -t 既知 -b y"),
    bashResult("c6", "https://github.com/o/a/issues/7"),
    bash("c7", "gh issue create -t 既知 -b y | tail -1"),
    bashResult("c7", "8"),
    // 問い合わせないリポジトリに立てた
    bash("c8", "gh issue create -R someone/lib -t よそ -b y | tail -1"),
    bashResult("c8", "3"),
  );
  await first.tick();
  // 記録のタイトルは --title・-t の値
  expect((await first.eventDesk.get("a")).events.filter((event) => event.text.endsWith("を作成") && !event.url).map((event) => event.title)).toEqual(["よそ", "既知", "重複", "時刻違い", "作者違い", "題違い", "直す"]);
  expect(pendingTitles()).toEqual(["直す", "題違い", "作者違い", "時刻違い", "重複", "既知", "よそ"]);
  // 起動し直してから、立てた issue が見える
  const den = await manager([repo("a")]);
  await den.githubDesk.pollWork();
  const rev = (await den.issueDesk.work("a")).work_rev;
  fakeGh({}, {
    "o/a": [
      madeNode(1, "直す"),
      madeNode(2, "別の題"),
      madeNode(3, "作者違い", { author: { login: "colleague" } }),
      madeNode(4, "時刻違い", { createdAt: iso(800_000 + 6 * 60_000) }),
      madeNode(5, "重複"),
      madeNode(6, "重複"),
      madeNode(7, "既知"),
      madeNode(8, "既知"),
    ],
  });
  await den.githubDesk.pollWork();
  // 結び付けはリビジョンを上げて知らせる前に済ませるので、リビジョンは 1 回だけ上がる
  expect((await den.issueDesk.work("a")).work_rev).toBe(rev + 1);
  // 立てた人格の分かっている #7 は候補から外す
  expect(await statusOf(den)).toEqual([[1, "now"], [2, "external"], [3, "external"], [4, "external"], [5, "external"], [6, "external"], [7, "now"], [8, "now"]]);
  expect((await den.issueDesk.work("a")).issues.find((issue) => issue.number === 1)?.created_by).toEqual({ id: "a", name: "表示A" });
  // 結び付かなかった作成は残る。結び付いた作成は消える
  expect(pendingTitles()).toEqual(["題違い", "作者違い", "時刻違い", "重複", "よそ"]);
  await den.githubDesk.pollWork();
  expect((await den.issueDesk.work("a")).work_rev).toBe(rev + 1);
  // 1 日たつと、結び付かなかった作成は、問い合わせないリポジトリの分も消える
  h.clock += 24 * 60 * 60 * 1000;
  await den.githubDesk.pollWork();
  expect(pendingTitles()).toEqual([]);
  expect(await statusOf(den)).toEqual([[1, "now"], [2, "external"], [3, "external"], [4, "external"], [5, "external"], [6, "external"], [7, "now"], [8, "now"]]);
});

test("番号の分からない作成として持つのは gh issue create だけ。取り出したタイトルは URL のない記録にだけ入れ、URL があれば GitHub のタイトルを書き足す", async () => {
  fakeGh({}, { "o/a": [] });
  const den = await manager([repo("a")]);
  await den.powerDesk.turnOn("a");
  await den.githubDesk.pollWork();
  await append(
    "a",
    "000000a0-session",
    bash("c1", "gh pr create --assignee cognitom --title 'Fix X' -b y >/dev/null"),
    bashResult("c1", ""),
    bash("c2", `gh issue create --title "fix: $(cat t.txt)" -b y`),
    bashResult("c2", "https://github.com/o/a/issues/1"),
  );
  await den.tick();
  expect(pendingTitles()).toEqual([]);
  expect((await titlesOf(den, "a")).filter(([text]) => text!.includes("を作成"))).toEqual([
    ["issue #1 を作成", null],
    ["PR を作成（cognitom にアサイン）", "Fix X"],
  ]);
  fakeGh({}, { "o/a": [madeNode(1, "fix: 本当の題"), madeNode(2, "Fix X")] });
  await den.githubDesk.pollWork();
  expect((await titlesOf(den, "a")).find(([text]) => text === "issue #1 を作成")).toEqual(["issue #1 を作成", "fix: 本当の題"]);
  expect(await statusOf(den)).toEqual([[1, "now"], [2, "external"]]);
});

test("URL を出さずに立てたばかりの issue も、set_active・set_later・マージの判定では、番号の分からない作成と結び付けてから決める", async () => {
  fakeGh({ "o/a": [closing(85, [9])] }, { "o/a": [] });
  const den = await manager([repo("a")]);
  await den.powerDesk.turnOn("a");
  await den.githubDesk.pollWork();
  await den.mergeDesk.setMerge("a", "all", undefined);
  // 見回りの前に、人格が #7・#8・#9 を URL を出さずに立てた
  await append(
    "a",
    "000000a0-session",
    bash("c1", "gh issue create -t 七 -b y | tail -1"),
    bashResult("c1", "7"),
    bash("c2", "N=$(gh issue create -t 八 -b y)"),
    bashResult("c2", ""),
    bash("c3", "gh issue create -t 九 -b y | tail -1"),
    bashResult("c3", "9"),
  );
  fakeGh({ "o/a": [closing(85, [9])] }, { "o/a": [madeNode(7, "七"), madeNode(8, "八"), madeNode(9, "九"), madeNode(10, "十")] });
  expect((await den.queueDesk.setActive("a", 7, true)).working.map((row) => row.id)).toEqual(["a"]);
  expect((await den.issueDesk.setLater("a", 8, true)).later).toBe(true);
  reviewed(85);
  expect(await den.mergeDesk.mergeCheck("000000a0-session", "gh pr merge 85", "/p/a")).toEqual({ decision: "allow" });
  // 番号の分からない作成のない issue は「外から」
  expect(await code(den.queueDesk.setActive("a", 10, true))).toBe("conflict");
  expect(pendingTitles()).toEqual([]);
});

test("list_issues は、受け入れていない issue があれば、呼んだ人格のトランスクリプトを読み、番号の分からない作成と結び付けてから決める", async () => {
  fakeGh({}, { "o/a": [madeNode(7, "七"), madeNode(9, "九"), madeNode(10, "十")] });
  const den = await manager([repo("a")]);
  await den.powerDesk.turnOn("a");
  await den.githubDesk.pollWork();
  // 取得した後に、作成の記録を den がまだ読んでいない（#7 は URL を出して、#9 は出さずに立てた）
  await append(
    "a",
    "000000a0-session",
    bash("c1", "gh issue create -t 七 -b y"),
    bashResult("c1", "https://github.com/o/a/issues/7"),
    bash("c3", "gh issue create -t 九 -b y | tail -1"),
    bashResult("c3", "9"),
  );
  expect((await den.issueDesk.listIssues("a", undefined, {})).issues.map((row) => [row.number, row.state])).toEqual([
    [7, "ready"],
    [9, "ready"],
    [10, "external"], // 作成の記録のない issue は読んでも「外から」
  ]);
  expect(pendingTitles()).toEqual([]);
});

test("list_work の issue に、立てた人の GitHub のアカウントと、人格が立てた issue ならその人格を付ける", async () => {
  const avatar = "https://avatars.githubusercontent.com/u/9?v=4&s=60";
  const node = (number: number, author: string | null) => ({ ...issueNode(number), author: author === null ? null : { login: author, avatarUrl: avatar } });
  fakeGh({}, { "o/a": [node(1, "cognitom-bot"), node(2, "colleague"), node(3, "cognitom-bot"), node(4, null), node(5, "cognitom-bot"), node(6, "colleague")] });
  // 前に保存した作成の記録: #3 は一覧にもういない人格が立てた（:create-assign）。作成のルールでない記録と、ほかの issue・PR の URL は見ない
  const before = new Events(join(h.dir, "den.db"));
  const made = new IssueCreators(before.database);
  const record = (persona: string, event: NewEvent) => {
    before.add(persona, event);
    made.record(persona, [event]);
  };
  record("gone", { at: h.clock, kind: "github", text: "issue #3 を作成（x にアサイン）", tags: ["github", "important"], url: "https://github.com/O/A/issues/3", rule: "create-assign" });
  record("a", { at: h.clock, kind: "github", text: "issue #5 にコメント", tags: ["github"], url: "https://github.com/o/a/issues/5", rule: "issue-comment" });
  record("a", { at: h.clock, kind: "github", text: "PR #5 を作成（x にアサイン）", tags: ["github"], url: "https://github.com/o/a/pull/5", rule: "create-assign" });
  // #6 は同僚のアカウントで人格が立てた
  record("a", { at: h.clock, kind: "github", text: "issue #6 を作成（x にアサイン）", tags: ["github", "important"], url: "https://github.com/o/a/issues/6", rule: "create-assign" });
  before.close();
  const den = await manager([repo("a")]);
  await den.powerDesk.turnOn("a");
  // #1 はメインが立てた（見回りでトランスクリプトから :issue-create を検出する）
  await append("a", "000000a0-session", bash("c1", "gh issue create -t x -b y"), bashResult("c1", "https://github.com/o/a/issues/1"));
  await den.tick();
  await den.githubDesk.pollWork();
  const issues = async () => (await den.issueDesk.work("a")).issues.map(({ number, author, created_by }) => [number, author, created_by]);
  expect(await issues()).toEqual([
    [1, "cognitom-bot", { id: "a", name: "表示A" }],
    [2, "colleague", null],
    [3, "cognitom-bot", { id: "gone", name: null }],
    [4, null, null],
    [5, "cognitom-bot", null],
    [6, "colleague", { id: "a", name: "表示A" }],
  ]);
  // 同僚の issue（人格が立てたものでなく、作者が den を動かしているアカウントと違うもの）にだけ、作者とプロフィール画像を添える。持っている author_avatar はそのまま返さない
  const colleagues = async () => (await den.issueDesk.work("a")).issues.map(({ number, colleague }) => [number, colleague]);
  expect(await colleagues()).toEqual([
    [1, null],
    [2, { login: "colleague", avatar_url: avatar }],
    [3, null],
    [4, null],
    [5, null],
    [6, null],
  ]);
  expect((await den.issueDesk.work("a")).issues.some((issue) => "author_avatar" in issue)).toBe(false);
  // den を動かしているアカウントは 1 回だけ取る
  expect(h.viewerCalls).toBe(1);
  // 記録が消えても、issue が閉じても残る
  h.events!.prune(h.clock + 1_000_000);
  expect((await issues())[0]).toEqual([1, "cognitom-bot", { id: "a", name: "表示A" }]);
  fakeGh({}, { "o/a": [node(1, "cognitom-bot"), { ...node(3, "cognitom-bot"), state: "CLOSED" }] });
  await den.githubDesk.pollWork();
  fakeGh({}, { "o/a": [node(1, "cognitom-bot"), node(3, "cognitom-bot")] });
  await den.githubDesk.pollWork();
  expect(await issues()).toEqual([
    [1, "cognitom-bot", { id: "a", name: "表示A" }],
    [3, "cognitom-bot", { id: "gone", name: null }],
  ]);
});

test("den を動かしているアカウントが取れない間は同僚を見分けず、issue の見回りは続ける。見回りで取り直し、取れたらリビジョンを上げる", async () => {
  const node = (number: number, author: string) => ({ ...issueNode(number), author: { login: author } });
  fakeGh({}, { "o/a": [node(1, "cognitom-bot"), node(2, "colleague")] });
  h.ghViewer = null;
  const den = await manager([repo("a")]);
  await den.powerDesk.turnOn("a");
  await den.githubDesk.pollWork();
  const first = await den.issueDesk.work("a");
  expect(first.issues.map((issue) => issue.number)).toEqual([1, 2]);
  expect(first.issues.map((issue) => issue.colleague)).toEqual([null, null]);
  h.ghViewer = "cognitom-bot";
  await den.githubDesk.pollWork();
  const second = await den.issueDesk.work("a");
  expect(second.issues.map((issue) => issue.colleague)).toEqual([null, { login: "colleague", avatar_url: null }]);
  expect(second.work_rev).toBeGreaterThan(first.work_rev);
  // 取れた後は問い合わせない
  await den.githubDesk.pollWork();
  expect(h.viewerCalls).toBe(2);
});

// issue の受け持ちと人格ごとの並び（「キュー」）と対応中

const workingEvents = async (den: Manager, id: string) =>
  (await den.eventDesk.get(id)).events.filter((event) => /を対応中にした|の対応中を解除した/.test(event.text)).map(({ text, url, kind, tags }) => ({ text, url, kind, tags }));
const queueEvents = async (den: Manager, id: string) => (await den.eventDesk.get(id)).events.filter((event) => /のキュー/.test(event.text) || event.text.endsWith("に移した")).map((event) => event.text);
const queuesOf = async (den: Manager) => (await den.issueDesk.work("a")).queues;

test("対応中にすると、受け持ちのない issue は人格のキューの先頭に入る。list_work に載せ、リビジョンを上げて記録に残す。対応中を外しても並びに残る", async () => {
  fakeGh({}, { "o/a": [issueNode(1), issueNode(2)] });
  const den = await manager([repo("a")]);
  await den.powerDesk.turnOn("a");
  await den.githubDesk.pollWork();
  await den.issueDesk.acceptIssue("a", 1);
  await den.issueDesk.acceptIssue("a", 2);
  expect(await workingOf(den)).toEqual([[1, []], [2, []]]);
  await den.queueDesk.queueIssue("a", 1, undefined);
  const rev = (await den.issueDesk.work("a")).work_rev;
  const changed = waitChanges(den, "a", await waitChanges(den, "a", undefined, 0), 1_000);
  const result = await den.queueDesk.setActive("a", 2, true);
  expect(result).toEqual({
    repo: "a",
    repo_full: "o/a",
    issue: 2,
    kind: "issue",
    owner: { id: "a", name: "表示A" },
    position: 1,
    working: [{ id: "a", name: "表示A", at: expect.any(Number) }],
    work_rev: rev + 1,
  });
  expect((await changed).work).toBe(rev + 1);
  const work = await den.issueDesk.work("a");
  expect(work.issues[1]).toMatchObject({ owner: { id: "a", name: "表示A" }, position: 1, working: result.working });
  expect(work.issues[0]).toMatchObject({ owner: { id: "a", name: "表示A" }, position: 2, working: [] });
  expect(work.queues).toEqual({ a: [2, 1] });
  // 同じ値ならリビジョンも記録も変えない。owner/repo ならメイン（大文字と小文字は区別しない）
  expect((await den.queueDesk.setActive("O/A", 2, true)).work_rev).toBe(rev + 1);
  expect(await den.queueDesk.setActive("a", 2, false)).toMatchObject({ owner: { id: "a" }, position: 1, working: [], work_rev: rev + 2 });
  expect(await queuesOf(den)).toEqual({ a: [2, 1] });
  expect(await workingEvents(den, "a")).toEqual([
    { text: "#2 の対応中を解除した", url: "https://github.com/o/a/issues/2", kind: "den", tags: ["den"] },
    { text: "#2 を対応中にした", url: "https://github.com/o/a/issues/2", kind: "den", tags: ["den"] },
  ]);
  expect(await code(den.queueDesk.setActive("a--nope", 1, true))).toBe("not_found");
  expect(await code(den.queueDesk.setActive("o/nope", 1, true))).toBe("not_found");
  expect(await code(den.queueDesk.setActive("a", 0, true))).toBe("invalid");
  expect(await code(den.queueDesk.setActive("a", 1, "yes"))).toBe("invalid");
});

test("ほかの人格の受け持ちを対応中にするのは conflict。queue_issue で渡すと対応中が外れ、issue 単位のマージ権も移る。並べ替え、unqueue_issue で外す", async () => {
  fakeGh({}, { "o/a": [issueNode(1), issueNode(2)] });
  const den = await manager([repo("a")]);
  await den.powerDesk.turnOn("a");
  await den.githubDesk.pollWork();
  await den.issueDesk.acceptIssue("a", 1);
  await den.issueDesk.acceptIssue("a", 2);
  const worker = await den.powerDesk.split("a", "担当", "", null);
  await den.queueDesk.setActive(worker.id, 1, true);
  expect(await den.queueDesk.setActive("a", 1, true).catch((error: DenError) => [error.code, error.message])).toEqual(["conflict", "#1 のオーナーは 表示A/担当。移してもらってから"]);
  // add_issue は、コンソールが渡した人格によらず受け持ちに付ける
  expect(await den.mergeDesk.setMerge("a", undefined, undefined, { add: 1 })).toMatchObject({ mode: "none" });
  expect((await den.eventDesk.get(worker.id)).merge).toMatchObject({ mode: "issues", issues: [1] });
  await den.queueDesk.queueIssue("a", 2, undefined);
  // 渡す
  expect(await den.queueDesk.queueIssue("a", 1, 1)).toMatchObject({ owner: { id: "a", name: "表示A" }, position: 1, working: [] });
  expect(await queuesOf(den)).toEqual({ a: [1, 2] });
  expect((await den.eventDesk.get(worker.id)).merge).toMatchObject({ mode: "none", issues: [] });
  expect((await den.eventDesk.get("a")).merge).toMatchObject({ mode: "issues", issues: [1] });
  expect((await mergeEventsOf(den, worker.id)).map((event) => event.text)).toEqual(["マージ権を OFF #1（表示A に移した）", "マージ権を ON #1"]);
  expect((await mergeEventsOf(den, "a")).map((event) => event.text)).toEqual(["マージ権を ON #1"]);
  expect(await queueEvents(den, "a")).toEqual(["#1 を 表示A/担当 から 表示A に移した", "#2 を 表示A のキューに入れた"]);
  // 入れた・移した記録はリポジトリの記録なので、同じリポジトリの人格には同じに混ざる。移したときも 1 件
  expect(await queueEvents(den, worker.id)).toEqual(["#1 を 表示A/担当 から 表示A に移した", "#2 を 表示A のキューに入れた"]);
  expect((await den.eventDesk.timeline()).events.filter((event) => event.text === "#1 を 表示A/担当 から 表示A に移した")).toHaveLength(1);
  // 並べ替え。位置は 1 始まりで、省けば末尾
  await den.queueDesk.queueIssue("a", 2, 1);
  expect(await queuesOf(den)).toEqual({ a: [2, 1] });
  await den.queueDesk.queueIssue("a", 2, undefined);
  expect(await queuesOf(den)).toEqual({ a: [1, 2] });
  expect((await den.queueDesk.setActive("a", 1, true)).working.map((row) => row.id)).toEqual(["a"]);
  // 外す。ほかの人格の受け持ちは conflict。外すと対応中とマージ権も外れる
  expect(await code(den.queueDesk.unqueueIssue(worker.id, 1))).toBe("conflict");
  expect(await den.queueDesk.unqueueIssue("a", 1)).toMatchObject({ owner: null, position: null, working: [] });
  expect((await den.eventDesk.get("a")).merge).toMatchObject({ mode: "none", issues: [] });
  expect(await queuesOf(den)).toEqual({ a: [2] });
  expect((await queueEvents(den, "a"))[0]).toBe("#1 を 表示A のキューから削除した");
  // 受け持っていなければ何もしない
  expect(await den.queueDesk.unqueueIssue("a", 1)).toMatchObject({ owner: null });
  expect(await code(den.queueDesk.queueIssue("a", 2, 0))).toBe("invalid");
  expect(await code(den.queueDesk.queueIssue("a--nope", 2, undefined))).toBe("not_found");
});

test("キューに入れるのは Ready の issue だけ。「外から」「要検討」は conflict。要検討にした・外から書き換えられた issue は並びから外れる", async () => {
  fakeGh({}, { "o/a": [issueNode(1), issueNode(2), issueNode(3)] });
  const den = await manager([repo("a")]);
  await den.powerDesk.turnOn("a");
  await den.githubDesk.pollWork();
  expect(await code(den.queueDesk.queueIssue("a", 1, undefined))).toBe("conflict");
  for (const n of [1, 2, 3]) await den.issueDesk.acceptIssue("a", n);
  await den.issueDesk.setLater("a", 1, true);
  expect(await code(den.queueDesk.queueIssue("a", 1, undefined))).toBe("conflict");
  expect(await code(den.queueDesk.setActive("a", 1, true))).toBe("conflict");
  await den.queueDesk.queueIssue("a", 2, undefined);
  await den.queueDesk.queueIssue("a", 3, undefined);
  await den.mergeDesk.setMerge("a", undefined, undefined, { add: 2 });
  // 要検討にしたら外す
  const rev = (await den.issueDesk.work("a")).work_rev;
  await den.issueDesk.setLater("a", 2, true);
  expect(await queuesOf(den)).toEqual({ a: [3] });
  expect((await den.issueDesk.work("a")).work_rev).toBeGreaterThan(rev);
  expect((await den.eventDesk.get("a")).merge).toMatchObject({ mode: "none" });
  // 外から書き換えられたら外す
  fakeGh({}, { "o/a": [issueNode(1), issueNode(2), { ...issueNode(3), lastEditedAt: iso(h.clock + 1_000), editor: { login: "mallory" } }] });
  await den.githubDesk.pollWork();
  expect(await queuesOf(den)).toEqual({});
});

test("set_merge の add_issue は、受け持ちのない issue をコンソールが渡した人格のキューの末尾に入れる", async () => {
  fakeGh({}, { "o/a": [issueNode(1), issueNode(2)] });
  const den = await manager([repo("a")]);
  await den.powerDesk.turnOn("a");
  await den.githubDesk.pollWork();
  for (const n of [1, 2]) await den.issueDesk.acceptIssue("a", n);
  await den.queueDesk.queueIssue("a", 1, undefined);
  expect(await den.mergeDesk.setMerge("a", undefined, undefined, { add: 2 })).toMatchObject({ mode: "issues", issues: [2] });
  expect(await queuesOf(den)).toEqual({ a: [1, 2] });
  expect(await queueEvents(den, "a")).toEqual(["#2 を 表示A のキューに入れた", "#1 を 表示A のキューに入れた"]);
});

test("set_merge の add_issue は、並びに入れられない issue（外から・要検討・閉じた・PR）を並びに入れず、マージ権だけを付ける", async () => {
  fakeGh({}, { "o/a": [issueNode(1), issueNode(2), issueNode(3, "CLOSED")] });
  issueLookup({ 9: "PR" });
  const den = await manager([repo("a")]);
  await den.powerDesk.turnOn("a");
  await den.githubDesk.pollWork();
  await den.issueDesk.acceptIssue("a", 2);
  await den.issueDesk.setLater("a", 2, true);
  for (const n of [1, 2, 3, 9]) await den.mergeDesk.setMerge("a", undefined, undefined, { add: n });
  expect((await den.eventDesk.get("a")).merge).toMatchObject({ mode: "issues", issues: [1, 2, 3, 9] });
  expect(await queuesOf(den)).toEqual({});
});

test("受け持ちの人格が一覧にいなければ、受け持ちなしとして扱う。add_issue・set_active・advance_issue で頼まれた人格の並びに移す", async () => {
  fakeGh({}, { "o/a": [issueNode(1), issueNode(2)] });
  h.liaisonOn = true;
  const den = await manager([repo("a")]);
  await online(den, "a");
  await den.githubDesk.pollWork();
  for (const n of [1, 2]) await den.issueDesk.acceptIssue("a", n);
  // おいとまで移しそこねた担当の受け持ちが残っている
  const inner = stateOf(den);
  inner.working.place("o/a", 1, "a--gone", null);
  inner.working.place("o/a", 2, "a--gone", null);
  expect(await queuesOf(den)).toEqual({});
  expect(await den.mergeDesk.setMerge("a", undefined, undefined, { add: 1 })).toMatchObject({ mode: "issues", issues: [1] });
  expect(await queuesOf(den)).toEqual({ a: [1] });
  expect(await queueEvents(den, "a")).toEqual(["#1 を 表示A のキューに入れた"]);
  await den.queueDesk.unqueueIssue("a", 1);
  expect((await den.queueDesk.setActive("a", 1, true)).owner).toEqual({ id: "a", name: "表示A" });
  expect((await den.queueDesk.advanceIssue("a", 2, "a")).position).toBe(2);
  expect(await queuesOf(den)).toEqual({ a: [1, 2] });
});

test("advance_issue・request_review の中のオンにするは、エラーの人格を止めて再開し直さない", async () => {
  fakeGh({}, { "o/a": [issueNode(1), issueNode(2)] });
  h.liaisonOn = true;
  const den = await manager([repo("a")]);
  await online(den, "a");
  await den.githubDesk.pollWork();
  for (const n of [1, 2]) await den.issueDesk.acceptIssue("a", n);
  await den.issueDesk.setLater("a", 2, true);
  expect((await den.eventDesk.get("a")).state).toBe("online"); // 起動の終わりを見て、接続中のフラグを外す
  await failHeartbeats("a");
  expect((await den.eventDesk.get("a")).state).toBe("error");
  h.calls.length = 0;
  await den.queueDesk.advanceIssue("a", 1, "a");
  await den.issueDesk.requestReview("a", 2);
  expect(h.calls).toEqual([]);
  expect((await den.eventDesk.get("a")).state).toBe("error");
  expect((await den.eventDesk.get("a")).events.map((event) => event.text)).not.toContain("オンにし直した");
});

test("オフラインの人格の turnOn は、枠の確かめと起動の要否で claude agents を 1 回だけ読む", async () => {
  const den = await manager([repo("a"), repo("b")]);
  await den.powerDesk.turnOn("a");
  await den.powerDesk.turnOff("a");
  // 同じセッションを再開する（新しいセッションを待つ読み取りはない）
  const from = h.agentsCalls;
  await den.powerDesk.turnOn("a");
  // 返すための読み直し（get）の分は除いて数える
  const before = h.agentsCalls;
  await den.eventDesk.get("a");
  const forGet = h.agentsCalls - before;
  expect(before - from - forGet).toBe(1);
});

test("メインのいないリポジトリの担当がおいとましたら、受け持ちを外し、外した行があればリビジョンを上げる", async () => {
  fakeGh({}, { "o/a": [issueNode(1)] });
  const den = await manager([repo("a")]);
  await den.powerDesk.turnOn("a");
  await den.githubDesk.pollWork();
  await den.issueDesk.acceptIssue("a", 1);
  const worker = await den.powerDesk.split("a", "担当", "", null);
  await den.queueDesk.queueIssue(worker.id, 1, undefined);
  await den.powerDesk.turnOff(worker.id);
  const rev = (await den.issueDesk.work("a")).work_rev;
  // メインの記録が引けない
  const store = stateOf(den).core.store;
  const get = store.get.bind(store);
  store.get = (id) => (id === "a" ? undefined : get(id));
  try {
    await den.powerDesk.retire(worker.id);
  } finally {
    store.get = get;
  }
  expect((await den.issueDesk.work("a")).work_rev).toBe(rev + 1);
  expect(stateOf(den).working.any()).toBe(false);
});

test("set_later(true) で並びから外せなくても、マージ権の片付けまで進める", async () => {
  fakeGh({}, { "o/a": [issueNode(1)] });
  const den = await manager([repo("a")]);
  await den.powerDesk.turnOn("a");
  await den.githubDesk.pollWork();
  await den.issueDesk.acceptIssue("a", 1);
  await den.mergeDesk.setMerge("a", undefined, undefined, { add: 1 });
  const inner = stateOf(den);
  inner.working.clear = () => {
    throw new Error("書けない");
  };
  const original = console.error;
  console.error = () => {};
  try {
    expect((await den.issueDesk.setLater("a", 1, true)).later).toBe(true);
  } finally {
    console.error = original;
  }
  expect((await den.eventDesk.get("a")).merge).toMatchObject({ mode: "none", issues: [] });
});

test("advance_issue: Ready の issue を人格のキューの末尾に入れ、オフラインならオンにして連絡係で知らせる。対応中の issue には割り込まない", async () => {
  fakeGh({}, { "o/a": [issueNode(1), issueNode(2), issueNode(3)] });
  h.liaisonOn = true;
  const den = await manager([repo("a"), repo("b")]);
  await online(den, "a");
  await den.githubDesk.pollWork();
  for (const n of [1, 2, 3]) await den.issueDesk.acceptIssue("a", n);
  const worker = await den.powerDesk.split("a", "担当", "", null);
  await den.queueDesk.setActive(worker.id, 1, true);
  await den.noticeDesk.notices(0);
  await den.powerDesk.turnOff(worker.id);
  const rev = (await den.issueDesk.work("a")).work_rev;
  expect(await den.queueDesk.advanceIssue("a", 2, worker.id)).toEqual({ repo: "a", repo_full: "o/a", issue: 2, persona: { id: worker.id, name: "表示A/担当" }, position: 2, work_rev: rev + 1 });
  expect((await den.eventDesk.get(worker.id)).state).toBe("starting");
  expect(await queuesOf(den)).toEqual({ [worker.id]: [1, 2] });
  expect(await workingOf(den)).toEqual([[1, [worker.id]], [2, []], [3, []]]);
  expect(await queueEvents(den, worker.id)).toEqual(["#2 を 表示A/担当 のキューに入れた"]);
  // オンラインになるまでお知らせは取っておく
  expect(await den.noticeDesk.notices(0)).toEqual({ notices: [] });
  await Bun.write(join(h.dir, "logs", `${worker.id}.log`), `${new Date(2_000_000).toISOString()} Heartbeat sent\n`);
  const sent = (await den.noticeDesk.notices(0)).notices;
  expect(sent).toEqual([{ persona: worker.id, to: "💻 表示A/担当", address: expect.any(String), text: advanceText(2, "https://github.com/o/a/issues/2") }]);
  // お知らせにはタイトルを入れない（外から書き換えられることがある）
  expect(sent[0]!.text).toBe(
    "den から、作業の依頼です。\n#2（https://github.com/o/a/issues/2）をあなたのキューに入れました。受け持ちと順番は、ほかの人格と相談して queue_issue で直してください。",
  );
  // 受け持ちのある issue、「要検討」「外から」の issue は conflict。ほかのリポジトリの人格は invalid
  expect(await code(den.queueDesk.advanceIssue("a", 2, "a"))).toBe("conflict");
  await den.issueDesk.setLater("a", 3, true);
  expect(await code(den.queueDesk.advanceIssue("a", 3, "a"))).toBe("conflict");
  expect(await code(den.queueDesk.advanceIssue("a", 3, "b"))).toBe("invalid");
  expect(await code(den.queueDesk.advanceIssue("nope", 3, "a"))).toBe("not_found");
});

test("advance_issue: 持っている結果が新しければ取り直さず、古ければリポジトリごと取り直して、閉じられた・書き換えられた issue を断る。断った後に受け入れ直せる（#1141-a・c）", async () => {
  const node = (number: number, extra: object = {}) => ({ ...issueNode(number), createdAt: iso(1_000), ...extra });
  fakeGh({}, { "o/a": [1, 2, 3].map((n) => node(n)) });
  h.liaisonOn = true;
  const den = await manager([repo("a")]);
  // オフラインのまま、1 度だけ取る
  await den.githubDesk.pollWork();
  for (const n of [1, 2, 3]) await den.issueDesk.acceptIssue("a", n);
  fakeGh({}, { "o/a": [node(1), node(2, { state: "CLOSED" }), node(3, { lastEditedAt: iso(h.clock + 60_000), editor: { login: "mallory" } })] });
  expect((await den.queueDesk.advanceIssue("a", 1, "a")).position).toBe(1);
  expect(h.ghCalls).toEqual([]);
  h.clock += 10 * 60_000;
  expect(await code(den.queueDesk.advanceIssue("a", 2, "a"))).toBe("conflict");
  expect(await code(den.queueDesk.advanceIssue("a", 3, "a"))).toBe("conflict");
  // 取り直すのは古い間の 1 回だけで、一覧も新しくなる
  expect(h.ghCalls.map(ghLabel).sort()).toEqual(["issue list o/a", "pr list o/a"]);
  expect(await statusOf(den)).toEqual([[1, "now"], [3, "external"]]);
  await den.issueDesk.acceptIssue("a", 3);
  expect((await den.queueDesk.advanceIssue("a", 3, "a")).position).toBe(2);
});

test("オフラインの間にマージされた PR は、キューに入れる前に取り直して断る（#1141-d）", async () => {
  const mine = (number: number, state: string) => ({ ...pr(number, state), author: { login: "cognitom-bot" } });
  fakeGh({ "o/a": [mine(3, "OPEN"), mine(4, "OPEN")] });
  const den = await manager([repo("a")]);
  await den.githubDesk.pollWork();
  fakeGh({ "o/a": [mine(3, "MERGED"), mine(4, "OPEN")] });
  issueLookup({ 3: "PR:MERGED:cognitom-bot" });
  h.clock += 10 * 60_000;
  await expect(den.queueDesk.queueIssue("a", 3, undefined)).rejects.toThrow("PR #3 はマージ済み");
  await expect(den.queueDesk.setActive("a", 3, true)).rejects.toThrow("PR #3 はマージ済み");
  expect((await den.queueDesk.queueIssue("a", 4, undefined)).position).toBe(1);
});

test("accept_issue: 受け入れの間に結果が入れ替わっても、コンソールで見ていない後の編集までは受け入れない（#1141-e）", async () => {
  const created = { createdAt: iso(1_000) };
  fakeGh({}, { "o/a": [{ ...issueNode(1), ...created }] });
  const den = await manager([repo("a")]);
  await den.githubDesk.pollWork();
  fakeGh({}, { "o/a": [{ ...issueNode(1), ...created, lastEditedAt: iso(h.clock + 60_000), editor: { login: "mallory" } }] });
  h.clock += 10 * 60_000;
  await den.issueDesk.acceptIssue("a", 1);
  expect(await statusOf(den)).toEqual([[1, "external"]]);
  // 取り直した一覧を見て、もう一度受け入れれば Ready になる
  await den.issueDesk.acceptIssue("a", 1);
  expect(await statusOf(den)).toEqual([[1, "now"]]);
});

test("set_merge: 閉じた後に開き直された issue に付けたマージ権は、古い「閉じた」の結果で外れない（#1141-f）", async () => {
  fakeGh({}, { "o/a": [issueNode(1, "CLOSED")], "o/b": [] });
  const den = await manager([repo("a"), repo("b")]);
  await den.powerDesk.turnOn("b");
  await den.githubDesk.pollWork();
  fakeGh({}, { "o/a": [issueNode(1)], "o/b": [] });
  h.clock += 10 * 60_000;
  await den.mergeDesk.setMerge("a", undefined, undefined, { add: 1 });
  // b だけを取り直しても、a の結果で外さない
  await den.githubDesk.pollWork();
  expect((await den.eventDesk.get("a")).merge).toMatchObject({ mode: "issues", issues: [1] });
});

test("持っている結果が古くて取り直せなければ、止めずに持っている結果で進める（#1141-g）", async () => {
  fakeGh({}, { "o/a": [issueNode(1)] });
  const den = await manager([repo("a")]);
  await den.githubDesk.pollWork();
  await den.issueDesk.acceptIssue("a", 1);
  let calls = 0;
  h.gh = async () => {
    calls++;
    return { code: 1, stdout: "", stderr: "network" };
  };
  h.clock += 10 * 60_000;
  const original = console.error;
  console.error = () => {};
  try {
    expect((await den.issueDesk.setLater("a", 1, true)).later).toBe(true);
  } finally {
    console.error = original;
  }
  expect(calls).toBeGreaterThan(0);
  expect(await statusOf(den)).toEqual([[1, "later"]]);
});

test("advance_issue: 連絡係を起動しない den（DEN_LIAISON=false）では unavailable で断り、並びも変えない", async () => {
  fakeGh({}, { "o/a": [issueNode(1)] });
  const den = await manager([repo("a")]);
  await online(den, "a");
  await den.githubDesk.pollWork();
  await den.issueDesk.acceptIssue("a", 1);
  expect(await code(den.queueDesk.advanceIssue("a", 1, "a"))).toBe("unavailable");
  await expect(den.queueDesk.advanceIssue("a", 1, "a")).rejects.toThrow("連絡係を起動しない設定（DEN_LIAISON=false）なので、");
  expect(await queuesOf(den)).toEqual({});
});

test("stop_issue: 対応中の issue をキューから外して Ready に戻し、マージ権もその分だけ外し、オンのままの人格に連絡係で知らせる。入れ直せる", async () => {
  fakeGh({}, { "o/a": [issueNode(1), issueNode(2)] });
  h.liaisonOn = true;
  const den = await manager([repo("a")]);
  await online(den, "a");
  await den.githubDesk.pollWork();
  for (const n of [1, 2]) await den.issueDesk.acceptIssue("a", n);
  await den.mergeDesk.setMerge("a", undefined, undefined, { add: 1 });
  await den.mergeDesk.setMerge("a", undefined, undefined, { add: 2 });
  await den.queueDesk.setActive("a", 1, true);
  await den.noticeDesk.notices(0);
  const rev = (await den.issueDesk.work("a")).work_rev;
  expect(await den.queueDesk.stopIssue("a", 1)).toEqual({ repo: "a", repo_full: "o/a", issue: 1, persona: { id: "a", name: "表示A" }, work_rev: rev + 1 });
  expect(await queuesOf(den)).toEqual({ a: [2] });
  expect(await workingOf(den)).toEqual([[1, []], [2, []]]);
  expect(await statusOf(den)).toEqual([[1, "now"], [2, "now"]]);
  expect((await den.eventDesk.get("a")).merge).toMatchObject({ mode: "issues", issues: [2] });
  expect((await den.eventDesk.get("a")).state).toBe("online");
  const url = "https://github.com/o/a/issues/1";
  expect((await den.issueDesk.issueLog("a", 1)).events.find((event) => event.text === "#1 を停止した")).toMatchObject({ url });
  const texts = (await den.noticeDesk.notices(0)).notices.map((notice) => notice.text);
  expect(texts).toContain(stopText(1, url));
  // 二重に止めても、受け持ちがないので断り、もう知らせない
  expect(await code(den.queueDesk.stopIssue("a", 1))).toBe("conflict");
  expect(await den.noticeDesk.notices(0)).toEqual({ notices: [] });
  expect(await code(den.queueDesk.stopIssue("a", 0))).toBe("invalid");
  expect(await code(den.queueDesk.stopIssue("nope", 2))).toBe("not_found");
  expect((await den.queueDesk.advanceIssue("a", 1, "a")).position).toBe(2);
  expect((await den.noticeDesk.notices(0)).notices.map((notice) => notice.text)).toEqual([advanceText(1, url)]);
});

test("stop_issue: オフラインの人格はオンにせず、オンラインになってから知らせる。届く前に入れ直した・止め直したら、今の状態のお知らせだけを届ける", async () => {
  fakeGh({}, { "o/a": [issueNode(1), issueNode(2), issueNode(3)] });
  h.liaisonOn = true;
  const den = await manager([repo("a")]);
  await online(den, "a");
  await den.githubDesk.pollWork();
  for (const n of [1, 2, 3]) await den.issueDesk.acceptIssue("a", n);
  const url = (n: number) => `https://github.com/o/a/issues/${n}`;
  for (const n of [1, 2, 3]) await den.queueDesk.queueIssue("a", n, undefined);
  await den.noticeDesk.notices(0);
  await den.powerDesk.turnOff("a");
  for (const n of [1, 2, 3]) await den.queueDesk.stopIssue("a", n);
  expect((await den.eventDesk.get("a")).state).toBe("offline");
  expect(await den.noticeDesk.notices(0)).toEqual({ notices: [] });
  // #2 は入れ直し、#3 は入れ直してからもう一度止める
  await den.queueDesk.queueIssue("a", 2, undefined);
  await den.queueDesk.queueIssue("a", 3, undefined);
  await den.queueDesk.stopIssue("a", 3);
  await online(den, "a");
  expect((await den.noticeDesk.notices(0)).notices.map((notice) => notice.text)).toEqual([stopText(1, url(1)), stopText(3, url(3))]);
});

test("stop_issue: まだ届けていない作業の依頼は、停止したら届けない", async () => {
  fakeGh({}, { "o/a": [issueNode(1)] });
  h.liaisonOn = true;
  const den = await manager([repo("a")]);
  await online(den, "a");
  await den.githubDesk.pollWork();
  await den.issueDesk.acceptIssue("a", 1);
  await den.noticeDesk.notices(0);
  await den.queueDesk.advanceIssue("a", 1, "a");
  await den.queueDesk.stopIssue("a", 1);
  expect((await den.noticeDesk.notices(0)).notices.map((notice) => notice.text)).toEqual([stopText(1, "https://github.com/o/a/issues/1")]);
});

test("stop_issue・advance_issue: PR も停止でき、マージ権が外れて開いたままオーナーなしになり、クローズするかを聞くようお知らせする。「キュー」で戻せる", async () => {
  const by = (number: number, state: string, login: string) => ({ ...pr(number, state), author: { login } });
  fakeGh({ "o/a": [by(4, "OPEN", "cognitom-bot"), by(5, "OPEN", "mallory"), by(6, "OPEN", "cognitom-bot")] }, { "o/a": [] });
  h.liaisonOn = true;
  const den = await manager([repo("a")]);
  await online(den, "a");
  await den.githubDesk.pollWork();
  await den.queueDesk.queueIssue("a", 6, undefined);
  await den.queueDesk.setActive("a", 4, true);
  await den.mergeDesk.setMerge("a", undefined, undefined, { add: 4 });
  await den.noticeDesk.notices(0);
  const url = "https://github.com/o/a/pull/4";
  expect(await den.queueDesk.stopIssue("a", 4)).toMatchObject({ issue: 4, persona: { id: "a", name: "表示A" } });
  expect(await queuesOf(den)).toEqual({ a: [6] });
  expect((await den.issueDesk.work("a")).pulls.find((row) => row.number === 4)).toMatchObject({ state: "open", owner: null, working: [] });
  expect((await den.eventDesk.get("a")).merge).toMatchObject({ mode: "none", issues: [] });
  expect((await den.issueDesk.issueLog("a", 4)).events.find((event) => event.text === "PR #4 を停止した")).toMatchObject({ url });
  const texts = (await den.noticeDesk.notices(0)).notices.map((notice) => notice.text);
  expect(texts).toContain(stopText(4, url, "pull"));
  expect(stopText(4, url, "pull")).toContain("この PR をクローズするかを利用者に聞いてください");
  // issue のお知らせには、クローズの話を入れない
  expect(stopText(4, url)).not.toContain("クローズ");
  expect(await code(den.queueDesk.stopIssue("a", 4))).toBe("conflict");
  // 戻すと末尾に入り、PR として知らせる
  expect((await den.queueDesk.advanceIssue("a", 4, "a")).position).toBe(2);
  expect(await queuesOf(den)).toEqual({ a: [6, 4] });
  expect((await den.issueDesk.work("a")).queue_pulls).toEqual([4, 6]);
  expect((await den.noticeDesk.notices(0)).notices.map((notice) => notice.text)).toEqual([advanceText(4, url, "pull")]);
  expect(advanceText(4, url, "pull")).toContain(`PR #4（${url}）`);
  // オーナーのある PR と、信頼するアカウントが作成していない PR は断る
  expect(await code(den.queueDesk.advanceIssue("a", 4, "a"))).toBe("conflict");
  expect(await code(den.queueDesk.advanceIssue("a", 5, "a"))).toBe("conflict");
});

test("stop_issue: 連絡係を起動しない den では unavailable で、キューも変えない", async () => {
  fakeGh({}, { "o/a": [issueNode(1)] });
  const den = await manager([repo("a")]);
  await online(den, "a");
  await den.githubDesk.pollWork();
  await den.issueDesk.acceptIssue("a", 1);
  await den.queueDesk.queueIssue("a", 1, undefined);
  expect(await code(den.queueDesk.stopIssue("a", 1))).toBe("unavailable");
  expect(await queuesOf(den)).toEqual({ a: [1] });
});

test("対応中にできるのは open な issue と PR だけ。閉じた issue・閉じた PR と「外から」の issue は conflict、ない番号は invalid、外すのはどの番号でも受け付ける", async () => {
  fakeGh({}, { "o/a": [issueNode(1), issueNode(3, "CLOSED")] });
  issueLookup({ 7: "OPEN", 8: "CLOSED", 9: "PR", 11: "fail" });
  const den = await manager([repo("a")]);
  await den.powerDesk.turnOn("a");
  await den.githubDesk.pollWork();
  const original = console.error;
  console.error = () => {};
  try {
    expect(await code(den.queueDesk.setActive("a", 1, true))).toBe("conflict");
    expect(await code(den.queueDesk.setActive("a", 3, true))).toBe("conflict");
    expect(await code(den.queueDesk.setActive("a", 7, true))).toBe("conflict");
    await den.issueDesk.acceptIssue("a", 7);
    expect((await den.queueDesk.setActive("a", 7, true)).working.map((row) => row.id)).toEqual(["a"]);
    expect(await code(den.queueDesk.setActive("a", 8, true))).toBe("conflict");
    expect(await code(den.queueDesk.setActive("a", 9, true))).toBe("conflict");
    expect(await code(den.queueDesk.setActive("a", 10, true))).toBe("invalid");
    expect(await code(den.queueDesk.setActive("a", 11, true))).toBe("github_failed");
  } finally {
    console.error = original;
  }
  expect((await den.queueDesk.setActive("a", 12, false)).working).toEqual([]);
  expect(h.lookups).toEqual([7, 7, 7, 8, 9, 10, 11]);
});

test("issue を立てずに作る PR（ドラフト）の番号もキューに入れて対応中にでき、list_work と対応中に PR として出る。閉じたら外れる。ほかのアカウントの PR は conflict（#723）", async () => {
  const own = (state: string) => Object.assign(pr(5, state), { isDraft: true, author: { login: "cognitom-bot" } });
  fakeGh({ "o/a": [own("OPEN"), Object.assign(pr(6, "OPEN"), { author: { login: "stranger" } })] }, { "o/a": [issueNode(1)] });
  const den = await manager([repo("a")]);
  await den.powerDesk.turnOn("a");
  await den.githubDesk.pollWork();
  expect(await den.queueDesk.queueIssue("a", 5, undefined)).toMatchObject({ issue: 5, kind: "pull", owner: { id: "a" }, position: 1, working: [] });
  expect(await den.queueDesk.setActive("a", 5, true)).toMatchObject({ issue: 5, kind: "pull", working: [{ id: "a" }] });
  expect(await code(den.queueDesk.queueIssue("a", 6, undefined))).toBe("conflict");
  expect(await code(den.queueDesk.setActive("a", 6, true))).toBe("conflict");
  const work = await den.issueDesk.work("a");
  expect(work.queues).toEqual({ a: [5] });
  expect(work.queue_pulls).toEqual([5]);
  // trusted は信頼するアカウントが立てた PR か。コンソールはこれでマージ権の切り替えを出す（#721）
  expect(work.pulls.find((pull) => pull.number === 5)).toMatchObject({ owner: { id: "a" }, position: 1, working: [{ id: "a" }], trusted: true });
  expect(work.pulls.find((pull) => pull.number === 6)).toMatchObject({ owner: null, position: null, working: [], trusted: false });
  expect((await den.issueDesk.workingIssues()).issues.map(({ issue, kind, url, pulls }) => ({ issue, kind, url, pulls }))).toEqual([
    { issue: 5, kind: "pull", url: "https://github.com/o/a/pull/5", pulls: [] },
  ]);
  expect(await workingEvents(den, "a")).toEqual([{ text: "PR #5 を対応中にした", url: "https://github.com/o/a/pull/5", kind: "den", tags: ["den"] }]);
  // 対応中を外し、もう一度入れても PR のまま
  expect(await den.queueDesk.setActive("a", 5, false)).toMatchObject({ kind: "pull", working: [] });
  // PR を閉じたらキューから外れる
  fakeGh({ "o/a": [own("CLOSED"), Object.assign(pr(6, "OPEN"), { author: { login: "stranger" } })] }, { "o/a": [issueNode(1)] });
  await den.githubDesk.pollWork();
  const after = await den.issueDesk.work("a");
  expect(after.queues).toEqual({});
  expect(after.queue_pulls).toEqual([]);
  expect(await code(den.queueDesk.setActive("a", 5, true))).toBe("conflict");
});

test("issue なしで出した PR は、作成の記録からその人格のキューの先頭に入れて対応中にする。キューの issue を閉じる PR、キューにある PR、マージした PR は触らない（#786）", async () => {
  const closing = (numbers: number[]) => ({ nodes: numbers.map((n) => ({ number: n, url: `https://github.com/o/a/issues/${n}`, repository: { name: "a", owner: { login: "o" } } })) });
  const own = (number: number, state = "OPEN", closes: number[] = []) => Object.assign(pr(number, state), { author: { login: "cognitom-bot" }, closingIssuesReferences: closing(closes) });
  // 持っている結果の PR #85 は、まだ何も閉じない
  fakeGh({ "o/a": [own(85), own(88)] }, { "o/a": [issueNode(7)] });
  const den = await manager([repo("a")]);
  await den.powerDesk.turnOn("a");
  await den.githubDesk.pollWork();
  await den.issueDesk.acceptIssue("a", 7);
  await den.queueDesk.setActive("a", 7, true);
  await den.queueDesk.queueIssue("a", 88, undefined);
  // 作った直後に本文へ Closes #7 を足した。入れるかは PR を引き直して決める
  fakeGh({ "o/a": [own(85, "OPEN", [7]), own(86), own(87, "MERGED"), own(88), own(89)] }, { "o/a": [issueNode(7)] });
  const created = (id: string, number: number, command = "gh pr create --draft --fill") => [bash(id, command), bashResult(id, `https://github.com/o/a/pull/${number}`)];
  await append("a", "000000a0-session", ...created("c1", 85), ...created("c2", 86), ...created("c3", 87), ...created("c4", 88));
  // pr-create を継いだルール（:create-assign）の作成でも入れる
  await append("a", "000000a0-session", ...created("c5", 89, "gh pr create --draft --fill --assignee cognitom"));
  await den.tick();
  await settle();
  // #7 を閉じる PR #85 は issue の側で扱う。キューにある PR #88 は対応中にしない。マージした PR #87 は入れない
  const work = await den.issueDesk.work("a");
  expect(work.queues).toEqual({ a: [89, 86, 7, 88] });
  expect(work.queue_pulls).toEqual([86, 88, 89]);
  expect((await den.issueDesk.workingIssues()).issues.map(({ issue, kind, working }) => [issue, kind, working.map((row) => row.id)])).toEqual([
    [7, "issue", ["a"]],
    [86, "pull", ["a"]],
    [89, "pull", ["a"]],
  ]);
  expect((await workingEvents(den, "a")).map((event) => [event.text, event.url])).toEqual([
    ["PR #89 を対応中にした", "https://github.com/o/a/pull/89"],
    ["PR #86 を対応中にした", "https://github.com/o/a/pull/86"],
    ["#7 を対応中にした", "https://github.com/o/a/issues/7"],
  ]);
  // 外した PR は、同じ PR の作成の記録がまた届いても入れ直さない
  await den.queueDesk.unqueueIssue("a", 86);
  await append("a", "000000a0-session", ...created("c6", 86));
  await den.tick();
  await settle();
  expect((await den.issueDesk.work("a")).queues).toEqual({ a: [89, 7, 88] });
  // GitHub で引けなかった PR #90 は決めずにおき、次の見回りで試し直す
  await append("a", "000000a0-session", ...created("c7", 90));
  await den.tick();
  await settle();
  expect((await den.issueDesk.work("a")).queues).toEqual({ a: [89, 7, 88] });
  fakeGh({ "o/a": [own(90)] }, { "o/a": [issueNode(7)] });
  await den.tick();
  await settle();
  expect((await den.issueDesk.work("a")).queues).toEqual({ a: [90, 89, 7, 88] });
});

test("issue なしの PR は、作ってから 30 秒置いて決める。作った数秒後に Closes を足した PR は入れず、待つ間に den を起動し直しても決める（#581）", async () => {
  const closing = { nodes: [{ number: 7, url: "https://github.com/o/a/issues/7", repository: { name: "a", owner: { login: "o" } } }] };
  const own = (number: number, closes = false) => Object.assign(pr(number, "OPEN"), { author: { login: "cognitom-bot" }, closingIssuesReferences: closes ? closing : { nodes: [] } });
  fakeGh({ "o/a": [own(85), own(86)] }, { "o/a": [issueNode(7)] });
  h.watchTranscripts = { settleMs: 20 };
  const den = await manager([repo("a")]);
  await den.powerDesk.turnOn("a");
  await den.githubDesk.pollWork();
  await den.issueDesk.acceptIssue("a", 7);
  await den.queueDesk.queueIssue("a", 7, undefined);
  await append("a", "000000a0-session", peer("初め"));
  await den.tick();
  const at = h.clock;
  const created = (id: string, number: number) => [bash(id, "gh pr create --fill"), { ...bashResult(id, `https://github.com/o/a/pull/${number}`), timestamp: new Date(at).toISOString() }];
  await append("a", "000000a0-session", ...created("c1", 85), ...created("c2", 86));
  // 見張りで読んだ。作った人格はすぐ分かるが、まだ決めない
  const makers = async () => (await den.issueDesk.work("a")).pulls.filter((pull) => pull.created_by?.id === "a").map((pull) => pull.number).sort();
  const end = Date.now() + 3_000;
  while ((await makers()).length < 2 && Date.now() < end) await Bun.sleep(10);
  expect(await makers()).toEqual([85, 86]);
  await den.tick();
  await settle();
  expect((await den.issueDesk.work("a")).queues).toEqual({ a: [7] });
  // 数秒後に #85 の本文へ Closes #7 を足した
  fakeGh({ "o/a": [own(85, true), own(86)] }, { "o/a": [issueNode(7)] });
  const again = await manager([repo("a")]);
  h.clock = Math.max(h.clock, at + 30_000);
  await again.tick();
  await settle();
  expect((await again.issueDesk.work("a")).queues).toEqual({ a: [86, 7] });
});

test("作った PR を、キューに入れるかを決める前に「停止」か unqueue_issue で外したら、30 秒たった見回りでも戻さない（#581）", async () => {
  const own = (number: number) => Object.assign(pr(number, "OPEN"), { author: { login: "cognitom-bot" } });
  fakeGh({ "o/a": [own(85), own(86), own(87)] }, {});
  h.liaisonOn = true;
  const den = await manager([repo("a")]);
  await den.powerDesk.turnOn("a");
  await den.githubDesk.pollWork();
  await append("a", "000000a0-session", peer("初め"));
  await den.tick();
  const at = h.clock;
  const created = (number: number) => [bash(`c${number}`, "gh pr create --fill"), { ...bashResult(`c${number}`, `https://github.com/o/a/pull/${number}`), timestamp: new Date(at).toISOString() }];
  await append("a", "000000a0-session", ...created(85), ...created(86), ...created(87));
  await den.queueDesk.setActive("a", 85, true);
  await den.queueDesk.setActive("a", 86, true);
  await den.tick();
  await settle();
  await den.queueDesk.stopIssue("a", 85);
  await den.queueDesk.unqueueIssue("a", 86);
  h.clock = Math.max(h.clock, at + 30_000);
  await den.tick();
  await settle();
  // 触っていない #87 だけが入る
  const work = await den.issueDesk.work("a");
  expect(work.queues).toEqual({ a: [87] });
  expect(work.pulls.map((pull) => [pull.number, pull.created_by?.id]).sort()).toEqual([[85, "a"], [86, "a"], [87, "a"]]);
});

test("list_work の open な PR の created_by は、作成の記録から PR を出した人格。人格が出していない PR は null（#1028）", async () => {
  const own = (number: number) => Object.assign(pr(number, "OPEN"), { author: { login: "cognitom-bot" } });
  fakeGh({ "o/a": [own(5), own(6)] }, { "o/a": [issueNode(1)] });
  const den = await manager([repo("a")]);
  await den.powerDesk.turnOn("a");
  await den.githubDesk.pollWork();
  await append("a", "000000a0-session", bash("c1", "gh pr create --draft --fill"), bashResult("c1", "https://github.com/o/a/pull/5"));
  await den.tick();
  await settle();
  const pulls = (await den.issueDesk.work("a")).pulls.map(({ number, created_by }) => [number, created_by?.id ?? null]).sort((a, b) => Number(a[0]) - Number(b[0]));
  expect(pulls).toEqual([
    [5, "a"],
    [6, null],
  ]);
});

test("対応中の PR の項目には、PR 自身の番号（「PR #n」・pull/n の URL）で記録と質問を結ぶ。閉じたら直近に閉じたものに閉じ方つきで残す（#723）", async () => {
  const own = (state: string) => Object.assign(pr(5, state), { author: { login: "cognitom-bot" } });
  // ドラフトの PR（#725）
  fakeGh({ "o/a": [Object.assign(own("OPEN"), { isDraft: true })] }, { "o/a": [issueNode(1)] });
  const den = await manager([repo("a")]);
  await den.powerDesk.turnOn("a");
  await den.githubDesk.pollWork();
  await den.queueDesk.setActive("a", 5, true);
  await den.questionDesk.askQuestion("a", "PR #5 の名前はどちらにしますか", ["A", "B"], undefined, undefined);
  await den.questionDesk.askQuestion("a", "#1 はどうしますか", [], undefined, undefined);
  const [working] = (await den.issueDesk.workingIssues()).issues;
  expect(working).toMatchObject({ issue: 5, kind: "pull", pull_state: "open", draft: true, closed_at: null, state_reason: null });
  expect(working!.events.map((event) => event.text)).toEqual(["PR #5 を対応中にした"]);
  expect(working!.questions.map((question) => question.text)).toEqual(["PR #5 の名前はどちらにしますか"]);
  // マージされたら、直近に閉じたものに閉じ方つきで残す。結んだ記録もそのままで、マージの記録も結ぶ
  fakeGh({ "o/a": [own("MERGED")] }, { "o/a": [issueNode(1)] });
  await den.githubDesk.pollWork();
  const [merged] = (await den.issueDesk.workingIssues()).issues;
  expect(merged).toMatchObject({ issue: 5, kind: "pull", pull_state: "merged", draft: false, working: [], url: "https://github.com/o/a/pull/5", title: "PR 5", pulls: [] });
  expect(merged!.closed_at).not.toBeNull();
  expect(merged!.events.map((event) => event.text)).toEqual(["PR #5 がマージされた", "PR #5 を対応中にした"]);
});

test("対応中の項目は、マージ先がデフォルトブランチ以外の PR に non_default_base を添える。ほかの PR には添えない（#734）", async () => {
  const base = { baseRepository: { nameWithOwner: "o/a", defaultBranchRef: { name: "main" } } };
  const own = { ...pr(5, "OPEN"), ...base, baseRefName: "release-2.0", author: { login: "cognitom-bot" } };
  const toRelease = { ...pr(6, "OPEN"), ...base, baseRefName: "release-2.0", body: "Closes #1" };
  const toMain = { ...closing(7, [1]), ...base, baseRefName: "main" };
  fakeGh({ "o/a": [own, toRelease, toMain] }, { "o/a": [issueNode(1)] });
  const den = await manager([repo("a")]);
  await den.powerDesk.turnOn("a");
  await den.githubDesk.pollWork();
  await den.issueDesk.acceptIssue("a", 1);
  await den.queueDesk.setActive("a", 1, true);
  await den.queueDesk.setActive("a", 5, true);
  const { issues } = await den.issueDesk.workingIssues();
  const byIssue = new Map(issues.map((item) => [item.issue, item]));
  expect(byIssue.get(1)!.pulls).toEqual([
    { number: 6, state: "open", url: "https://github.com/o/a/pull/6", branch: "fix/6", non_default_base: "release-2.0" },
    { number: 7, state: "open", url: "https://github.com/o/a/pull/7", branch: "fix/7" },
  ]);
  expect(byIssue.get(1)!.non_default_base).toBeUndefined();
  expect(byIssue.get(5)).toMatchObject({ kind: "pull", non_default_base: "release-2.0", pulls: [] });
});

/** 見回って、切り離して読む変化量と閉じた PR が落ち着くまで待つ。 */
async function pollDiffs(den: Manager) {
  await den.githubDesk.pollWork();
  await Bun.sleep(20);
  await closedIdle(den);
}

test("変化量（diff）は、対応中の open な PR と直近にマージされた PR だけに添える。閉じた PR は、閉じたと分かったときに 1 回だけ取る（#1133・#1139）", async () => {
  const sized = { changedFiles: 2, files: { nodes: [{ path: "src/a.ts", additions: 3, deletions: 1 }, { path: "test/a.test.ts", additions: 5, deletions: 0 }] } };
  const diff = { many_files: false, added: 3, removed: 1, kinds: [{ name: ".ts", added: 3, removed: 1 }], excluded: { added: 5, removed: 0 } };
  const closedAt = (hour: number) => ({ closedAt: `2026-11-06T0${hour}:00:00Z` });
  const own = (number: number) => ({ ...pr(number, "OPEN"), ...sized, author: { login: "cognitom-bot" } });
  const pulls = (six: string) => [
    own(5), // 対応中の PR
    { ...closing(6, [1], six), ...sized, ...(six === "OPEN" ? {} : closedAt(4)) }, // 対応中の #1 を閉じる PR
    closing(7, [1]), // 同じく。ファイルの一覧が取れない
    own(8), // キューにあるだけの PR
    { ...closing(9, [2]), ...sized }, // キューにあるだけの #2 を閉じる PR
    { ...pr(10, "MERGED"), ...sized, ...closedAt(3) },
    { ...pr(11, "CLOSED"), ...sized, ...closedAt(2) },
  ];
  fakeGh({ "o/a": pulls("OPEN") }, { "o/a": [issueNode(1), issueNode(2)] });
  const den = await manager([repo("a")]);
  await den.powerDesk.turnOn("a");
  await den.githubDesk.pollWork();
  await den.issueDesk.acceptIssue("a", 1);
  await den.issueDesk.acceptIssue("a", 2);
  await den.queueDesk.setActive("a", 1, true);
  await den.queueDesk.setActive("a", 5, true);
  await den.queueDesk.queueIssue("a", 2, undefined);
  await den.queueDesk.queueIssue("a", 8, undefined);
  await Bun.sleep(20);
  expect(h.closedCalls).toEqual([["10", "11"]]);
  h.diffCalls = [];
  h.closedCalls = [];
  await pollDiffs(den);
  // 閉じた #10 と #11 は、前の見回りで残してある
  expect([h.diffCalls, h.closedCalls]).toEqual([[["5", "6", "7"]], []]);
  const withDiff = async () => {
    const { pulls, closed_pulls } = await den.issueDesk.work("a");
    return [pulls, closed_pulls].map((rows) => rows.filter((pull) => pull.diff).map((pull) => pull.number).sort((a, b) => a - b));
  };
  expect(await withDiff()).toEqual([[5, 6], [10]]);
  const byIssue = new Map((await den.issueDesk.workingIssues()).issues.map((item) => [item.issue, item]));
  expect(byIssue.get(1)!.pulls.map((pull) => [pull.number, pull.diff])).toEqual([[6, diff], [7, undefined]] as never);
  expect(byIssue.get(1)!.diff).toBeUndefined();
  expect(byIssue.get(5)).toMatchObject({ kind: "pull", diff, pulls: [] });

  // #6 がマージされて #1 が閉じる。マージ後に 1 回だけ取り直し、ホームの直近に閉じた項目にも添える
  fakeGh({ "o/a": pulls("MERGED") }, { "o/a": [issueNode(1, "CLOSED"), issueNode(2)] });
  await pollDiffs(den);
  await pollDiffs(den);
  expect([h.diffCalls, h.closedCalls]).toEqual([[["5"], ["5"]], [["6"]]]);
  expect(await withDiff()).toEqual([[5], [6, 10]]);
  const done = (await den.issueDesk.workingIssues()).issues.find((item) => item.issue === 1)!;
  expect(done.closed_at).not.toBeNull();
  expect(done.pulls.find((pull) => pull.number === 6)).toMatchObject({ state: "merged", diff });
});

test("対象外フォルダを変えたら、次の見回りを待たずに、残した行数から変化量を数え直す。GitHub には問い合わせない（#1135・#1139）", async () => {
  const files = ["spec/a.rb", "res/solr/test/b.rb", "docs/spec/c.rb"].map((path, i) => ({ path, additions: 10 ** i, deletions: 0 }));
  const sized = { changedFiles: 3, files: { nodes: files } };
  fakeGh({ "o/a": [{ ...pr(10, "MERGED"), ...sized, closedAt: "2026-11-06T03:00:00Z" }] });
  await writeRepos(["a"]);
  const den = await listedManager();
  await den.powerDesk.turnOn("a");
  await pollDiffs(den);
  await pollDiffs(den);
  const counts = async () => {
    const diff = (await den.issueDesk.work("a")).closed_pulls[0]!.diff!;
    return diff.many_files ? null : [diff.excluded.added, diff.added];
  };
  expect(await counts()).toEqual([10, 101]);
  const rev = (await den.issueDesk.work("a")).work_rev;
  await den.repoDesk.edit("a", { excluded_dirs: ["spec"] });
  expect(await counts()).toEqual([1, 110]);
  expect((await den.issueDesk.work("a")).work_rev).toBe(rev + 1);
  await den.repoDesk.edit("a", { excluded_dirs: ["spec"], emoji: "🦊" });
  expect((await den.issueDesk.work("a")).work_rev).toBe(rev + 1);
  expect([h.diffCalls, h.closedCalls]).toEqual([[], [["10"]]]);
});

test("変化量の問い合わせだけが失敗しても、open な PR の一覧は更新される。閉じた PR は、情報とファイルがそろうまで出さない（#1133・#1139）", async () => {
  const sized = { changedFiles: 1, files: { nodes: [{ path: "src/a.ts", additions: 3, deletions: 1 }] } };
  const own = (number: number, state = "OPEN") => ({ ...pr(number, state), ...sized, author: { login: "cognitom-bot" } });
  fakeGh({ "o/a": [own(5), own(6)] });
  const den = await manager([repo("a")]);
  await den.powerDesk.turnOn("a");
  await den.githubDesk.pollWork();
  await den.queueDesk.setActive("a", 5, true);
  await pollDiffs(den);
  expect((await den.issueDesk.work("a")).pulls.find((pull) => pull.number === 5)!.diff).toBeDefined();
  fakeGh({ "o/a": [own(5), { ...own(6, "MERGED"), closedAt: "2026-11-06T01:00:00Z" }, own(7)] });
  h.failDiffs = true;
  const errors = spyOn(console, "error").mockImplementation(() => {});
  try {
    await pollDiffs(den);
  } finally {
    errors.mockRestore();
  }
  expect([h.diffCalls, h.closedCalls]).toEqual([[["5"]], [["6"]]]);
  const { pulls, closed_pulls } = await den.issueDesk.work("a");
  expect(pulls.map((pull) => [pull.number, pull.diff]).sort()).toEqual([[5, undefined], [7, undefined]] as never);
  expect(closed_pulls).toEqual([]);
  // 間を空けて取り直し、そろったら出す
  h.failDiffs = false;
  h.clock += 60_000;
  await pollDiffs(den);
  expect((await den.issueDesk.work("a")).closed_pulls.map((pull) => [pull.number, pull.state, pull.diff?.added])).toEqual([[6, "merged", 3]]);
});

test("記録のブランチが PR のブランチと同じなら、その PR に結ぶ。番号を含まないブランチでも、PR を出す前の記録も（#724）", async () => {
  fakeGh({ "o/a": [] }, { "o/a": [issueNode(1)] });
  const den = await manager([repo("a")]);
  await online(den, "a");
  await den.githubDesk.pollWork();
  // PR を出す前に、番号を含まないブランチで受けたメッセージ
  await append("a", "000000a0-session", { ...fresh(queued("💻 b", "bridge:session_b", "出す前", h.clock)), gitBranch: "feature-x" });
  await den.tick();
  const closes = (number: number) => ({ nodes: [{ number, url: `https://github.com/o/a/issues/${number}`, repository: { name: "a", owner: { login: "o" } } }] });
  const own = (state: string) => Object.assign(pr(5, state), { headRefName: "feature-x", author: { login: "cognitom-bot" } });
  // fork から出た同じ名前のブランチの PR（より新しい）には結ばない
  const fork = { ...pr(6, "OPEN"), headRefName: "feature-x", isCrossRepository: true, createdAt: "2026-11-07T00:00:00Z", closingIssuesReferences: closes(1) };
  // 同じブランチに閉じた PR（より新しい）と open な PR があれば、open なものに結ぶ
  const closedNewer = { ...pr(7, "CLOSED"), headRefName: "feature-z", createdAt: "2026-11-07T00:00:00Z", closedAt: new Date(h.clock + 9_000_000).toISOString(), closingIssuesReferences: closes(2) };
  const openOlder = { ...pr(8, "OPEN"), headRefName: "feature-z", closingIssuesReferences: closes(3) };
  // 閉じた PR は、閉じた時刻以前の記録だけを結ぶ
  const closedAt = h.clock + 2_000_000;
  const closedOnly = { ...pr(9, "CLOSED"), headRefName: "feature-w", closedAt: new Date(closedAt).toISOString(), closingIssuesReferences: closes(4) };
  // デフォルトブランチ（main）から release へ向けた PR には結ばない
  const fromDefault = { ...pr(10, "OPEN"), headRefName: "main", baseRefName: "release", baseRepository: { nameWithOwner: "o/a", defaultBranchRef: { name: "main" } }, closingIssuesReferences: closes(12) };
  fakeGh({ "o/a": [own("OPEN"), fork, closedNewer, openOlder, closedOnly, fromDefault] }, { "o/a": [issueNode(1)] });
  await den.githubDesk.pollWork();
  await den.queueDesk.queueIssue("a", 5, undefined);
  await den.queueDesk.setActive("a", 5, true);
  const message = (body: string, gitBranch: string, time = h.clock + 1_000_000) => ({ ...queued("💻 b", "bridge:session_b", body, h.clock), timestamp: new Date(time).toISOString(), gitBranch });
  await append(
    "a",
    "000000a0-session",
    message("出した後", "feature-x"),
    message("番号のないブランチ", "feature-y"),
    message("閉じたのとopen", "feature-z"),
    message("閉じる前", "feature-w", closedAt - 1),
    message("閉じた後", "feature-w", closedAt + 1),
    message("デフォルトブランチ", "main"),
  );
  await den.tick();
  const timeline = (await den.eventDesk.timeline()).events.filter((event) => event.kind === "talk");
  expect(Object.fromEntries(timeline.map((event) => [event.body, event.issues]))).toEqual({
    出す前: ["o/a#5"],
    出した後: ["o/a#5"],
    番号のないブランチ: [],
    閉じたのとopen: ["o/a#3"],
    閉じる前: ["o/a#4"],
    閉じた後: [],
    デフォルトブランチ: [],
  });
  const [working] = (await den.issueDesk.workingIssues()).issues;
  expect(working).toMatchObject({ issue: 5, kind: "pull" });
  expect(working!.events.map((event) => event.body ?? event.text)).toEqual(["出した後", "PR #5 を対応中にした", "PR #5 を 表示A のキューに入れた", "出す前"]);
});

test("担当がおいとまして並びを移す記録では、PR を「PR #n」と書く（#723）", async () => {
  fakeGh({ "o/a": [Object.assign(pr(5, "OPEN"), { author: { login: "cognitom-bot" } })] }, { "o/a": [issueNode(1)] });
  const den = await manager([repo("a")]);
  await den.powerDesk.turnOn("a");
  await den.githubDesk.pollWork();
  await den.issueDesk.acceptIssue("a", 1);
  const worker = await den.powerDesk.split("a", "担当", "", null);
  await den.queueDesk.queueIssue(worker.id, 1, undefined);
  await den.queueDesk.setActive(worker.id, 5, true);
  await den.powerDesk.turnOff(worker.id);
  await den.powerDesk.retire(worker.id);
  expect((await den.eventDesk.get("a")).events.map((event) => event.text)).toContain("「担当」のキューの PR #5、#1 を 表示A のキューに移した");
});

test("持っている結果にない PR は GitHub で引いて決め、並びに入れた PR は、持っている結果になくても閉じたら外れる（#723）", async () => {
  fakeGh({}, { "o/a": [issueNode(1)] });
  issueLookup({ 20: "PR:OPEN:cognitom-bot" });
  const den = await manager([repo("a")]);
  await den.powerDesk.turnOn("a");
  await den.githubDesk.pollWork();
  expect(await den.queueDesk.queueIssue("a", 20, undefined)).toMatchObject({ issue: 20, kind: "pull", owner: { id: "a" } });
  expect(await den.queueDesk.unqueueIssue("a", 20)).toMatchObject({ issue: 20, kind: "pull", owner: null });
  expect(await den.queueDesk.setActive("a", 20, true)).toMatchObject({ kind: "pull", working: [{ id: "a" }] });
  issueLookup({ 20: "PR:MERGED:cognitom-bot" });
  await den.githubDesk.pollWork();
  expect((await den.issueDesk.work("a")).queue_pulls).toEqual([]);
  expect(await code(den.queueDesk.queueIssue("a", 20, undefined))).toBe("conflict");
});

test("対応中は den を起動し直しても残り、issue が閉じたら外れる", async () => {
  fakeGh({}, { "o/a": [issueNode(1), issueNode(2)] });
  const first = await manager([repo("a")]);
  await first.powerDesk.turnOn("a");
  await first.githubDesk.pollWork();
  await first.issueDesk.acceptIssue("a", 1);
  await first.issueDesk.acceptIssue("a", 2);
  await first.queueDesk.setActive("a", 1, true);
  await first.queueDesk.setActive("a", 2, true);
  const second = await manager([repo("a")]);
  await second.githubDesk.pollWork();
  expect(await workingOf(second)).toEqual([[1, ["a"]], [2, ["a"]]]);
  // 1 が閉じたら宣言を外し、リビジョンを上げる。開き直しても戻らない。自動で外したときは記録を残さない
  fakeGh({}, { "o/a": [issueNode(1, "CLOSED"), issueNode(2)] });
  const rev = (await second.issueDesk.work("a")).work_rev;
  await second.githubDesk.pollWork();
  expect((await second.issueDesk.work("a")).work_rev).toBeGreaterThan(rev);
  fakeGh({}, { "o/a": [issueNode(1), issueNode(2)] });
  await second.githubDesk.pollWork();
  expect(await workingOf(second)).toEqual([[1, []], [2, ["a"]]]);
  expect((await workingEvents(second, "a")).map((event) => event.text)).toEqual(["#2 を対応中にした", "#1 を対応中にした"]);
});

test("担当がおいとましたら、その並びをメインの並びの末尾に移し、issue 単位のマージ権も移して記録に残す。起動し直しても戻らない", async () => {
  fakeGh({}, { "o/a": [issueNode(1), issueNode(2), issueNode(3)] });
  const den = await manager([repo("a")]);
  await den.powerDesk.turnOn("a");
  await den.githubDesk.pollWork();
  for (const n of [1, 2, 3]) await den.issueDesk.acceptIssue("a", n);
  const worker = await den.powerDesk.split("a", "担当", "", null);
  await den.queueDesk.queueIssue("a", 3, undefined);
  await den.queueDesk.setActive(worker.id, 1, true);
  await den.queueDesk.queueIssue(worker.id, 2, undefined);
  await den.mergeDesk.setMerge(worker.id, undefined, undefined, { add: 2 });
  await den.powerDesk.turnOff(worker.id);
  const rev = (await den.issueDesk.work("a")).work_rev;
  await den.powerDesk.retire(worker.id);
  expect((await den.issueDesk.work("a")).work_rev).toBe(rev + 1);
  expect(await queuesOf(den)).toEqual({ a: [3, 1, 2] });
  expect(await workingOf(den)).toEqual([[1, []], [2, []], [3, []]]);
  expect((await den.eventDesk.get("a")).merge).toMatchObject({ mode: "issues", issues: [2] });
  expect((await mergeEventsOf(den, "a")).map((event) => event.text)).toEqual(["マージ権を ON #2"]);
  expect((await den.eventDesk.get("a")).events.map((event) => event.text)).toContain("「担当」のキューの #1、#2 を 表示A のキューに移した");
  expect(await code(den.queueDesk.setActive(worker.id, 1, true))).toBe("not_found");
  // 並びを den.db で移せなくても、おいとまは済ませ、personas.json からも消す。一覧にいない人格の受け持ちは載せない
  const other = await den.powerDesk.split("a", "別", "", null);
  await den.queueDesk.queueIssue(other.id, 1, undefined);
  await den.powerDesk.turnOff(other.id);
  const { working } = stateOf(den);
  working.movePersona = () => {
    throw new Error("書けない");
  };
  const original = console.error;
  console.error = () => {};
  try {
    expect(await den.powerDesk.retire(other.id)).toEqual({ id: other.id, retired: true });
  } finally {
    console.error = original;
  }
  expect(await queuesOf(den)).toEqual({ a: [3, 2] });
  expect((await (await manager([repo("a")])).personaDesk.list()).map((row) => row.id)).toEqual(["a"]);
  const second = await manager([repo("a")]);
  await second.githubDesk.pollWork();
  expect(await queuesOf(second)).toEqual({ a: [3, 2] });
});

test("人格が自分で gh pr merge した PR は、重ねて出さない。ほかのリポジトリの人格がマージしたものも", async () => {
  fakeGh({ "example/den": [pr(85, "OPEN", "example/den"), pr(86, "OPEN", "example/den")] });
  const den = await manager([{ ...repo("a"), fullName: "example/den" }, { ...repo("dotfiles"), fullName: "example/dotfiles" }]);
  await den.powerDesk.turnOn("a");
  await den.powerDesk.turnOn("dotfiles");
  await den.githubDesk.pollWork();
  await append("a", "000000a0-session", bash("b1", "gh pr merge 85 --squash"), bashResult("b1", ""));
  await append("dotfiles", "000000a1-session", bash("b2", "gh pr merge 86 -R Example/Den"), bashResult("b2", ""));
  await den.tick();
  fakeGh({ "example/den": [pr(85, "MERGED", "example/den"), pr(86, "MERGED", "example/den")] });
  await den.githubDesk.pollWork();
  expect(await pullEventsOf(den, "a")).toEqual([]);
  expect((await githubOf(den, "a")).map((event) => event.text)).toEqual(["PR #85 をマージ"]);
  expect((await githubOf(den, "dotfiles")).map((event) => event.text)).toEqual(["PR a#86 をマージ"]);
});
