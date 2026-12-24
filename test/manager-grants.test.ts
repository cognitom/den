// manager のテスト: マージ権の記録の表。下ごしらえは manager-harness.ts。
import { expect, test } from "bun:test";
import { join } from "node:path";
import { Events } from "../src/state/events.ts";
import { Manager } from "../src/manager.ts";
import { type Repo, ReposFile } from "../src/config/repos.ts";
import { append, bash, bashResult, closing, code, fakeGh, githubOf, h, issue, issueNode, listedManager, manager, online, pr, quietly, repo, reviewed, useManagerHarness, writeRepos } from "./manager-harness.ts";

useManagerHarness();

/** den.db に控えた「イシュー」のマージ権の行（人格の id → issue の番号）。 */
function grantRows(): Record<string, number[]> {
  const rows = h.events!.database.query("SELECT persona, number FROM privilege_escalation_merge_grant_bypass ORDER BY persona, number").all() as Array<{ persona: string; number: number }>;
  const out: Record<string, number[]> = {};
  for (const row of rows) (out[row.persona] ??= []).push(row.number);
  return out;
}

test("マージ権は personas.json に書かない。起動し直したら「すべて」は外れ、「イシュー」は残る", async () => {
  const first = await manager([repo("a"), repo("b")]);
  await first.powerDesk.turnOn("b");
  await first.mergeDesk.setMerge("b", "all", undefined);
  await first.mergeDesk.setMerge("a", "issues", [91, 90]);
  const saved = await Bun.file(join(h.dir, "personas.json")).text();
  expect(saved).not.toContain('"mode"');
  expect(saved).not.toContain('"merge"');
  const eventsBefore = (await first.eventDesk.get("a")).events.length;
  const second = await manager([repo("a"), repo("b")]);
  const started = (await second.daemon()).started_at;
  expect((await second.eventDesk.get("b")).merge).toMatchObject({ mode: "none", issues: [] });
  // 戻した人格の rev は起動の時刻から。記録は残さない
  const a = await second.eventDesk.get("a");
  expect(a.merge).toMatchObject({ mode: "issues", issues: [90, 91] });
  expect(a.merge.rev).toBe(started);
  expect(a.events.length).toBe(eventsBefore);
  // 戻したマージ権で判定する
  fakeGh({ "o/a": [closing(85, [90])] });
  await second.powerDesk.turnOn("a");
  await second.githubDesk.pollWork();
  reviewed(85);
  expect(await second.mergeDesk.mergeCheck("000000a1-session", "gh pr merge 85", "/p/a")).toEqual({ decision: "allow" });
});

test("「イシュー」のマージ権を変えるたびに、den.db の行を今の指定に合わせる", async () => {
  fakeGh({ "o/a": [] }, { "o/a": [issue(90, "OPEN"), issue(91, "OPEN")] });
  const den = await manager([repo("a")]);
  await den.powerDesk.turnOn("a");
  await den.githubDesk.pollWork();
  await den.mergeDesk.setMerge("a", "issues", [90, 91]);
  expect(grantRows()).toEqual({ a: [90, 91] });
  await den.mergeDesk.setMerge("a", undefined, undefined, { add: 92 });
  await den.mergeDesk.setMerge("a", undefined, undefined, { remove: 91 });
  expect(grantRows()).toEqual({ a: [90, 92] });
  await den.mergeDesk.setMerge("a", "all", undefined);
  expect(grantRows()).toEqual({});
  await den.mergeDesk.setMerge("a", "issues", [90, 91]);
  await den.mergeDesk.setMerge("a", "none", undefined);
  expect(grantRows()).toEqual({});
  // issue が閉じたら外す
  await den.mergeDesk.setMerge("a", "issues", [90, 91]);
  fakeGh({ "o/a": [] }, { "o/a": [issue(90, "CLOSED"), issue(91, "OPEN")] });
  await den.githubDesk.pollWork();
  expect(grantRows()).toEqual({ a: [91] });
  // オフにしても「イシュー」は残る
  await den.powerDesk.turnOff("a");
  expect(grantRows()).toEqual({ a: [91] });
  fakeGh({ "o/a": [] }, { "o/a": [issue(91, "CLOSED")] });
  await den.powerDesk.turnOn("a");
  await den.githubDesk.pollWork();
  expect(grantRows()).toEqual({});
});

test("retire した担当の行は消す", async () => {
  const den = await manager([repo("a")]);
  const worker = await den.powerDesk.split("a", "担当", "", null);
  await den.mergeDesk.setMerge(worker.id, "issues", [90]);
  await den.mergeDesk.setMerge("a", "issues", [91]);
  expect(grantRows()).toEqual({ a: [91], [worker.id]: [90] });
  await den.powerDesk.turnOff(worker.id);
  await den.powerDesk.retire(worker.id);
  expect(grantRows()).toEqual({ a: [91] });
});

test("起動したら、いない人格と展開先のないリポジトリの人格の行は戻さずに消す", async () => {
  const first = await manager([repo("a"), repo("b")]);
  await first.mergeDesk.setMerge("a", "issues", [90]);
  await first.mergeDesk.setMerge("b", "issues", [91]);
  h.events!.database.query("INSERT INTO privilege_escalation_merge_grant_bypass (persona, number) VALUES ('ghost', 5)").run();
  const second = await manager([repo("a"), { ...repo("b"), path: "/p/missing" }]);
  expect((await second.eventDesk.get("a")).merge).toMatchObject({ mode: "issues", issues: [90] });
  expect(grantRows()).toEqual({ a: [90] });
  // 展開先が戻っても、消した行は戻らない
  const third = await manager([repo("a"), repo("b")]);
  expect((await third.eventDesk.get("b")).merge).toMatchObject({ mode: "none", issues: [] });
});

test("付けた時刻の列のない表（前の den が作ったもの）は、列を足して戻す。その行は、どの PR よりも前に付けたマージ権として扱う", async () => {
  const first = await manager([repo("a")]);
  await first.mergeDesk.setMerge("a", "issues", [90]);
  const db = h.events!.database;
  db.exec("DROP TABLE privilege_escalation_merge_grant_bypass");
  db.exec("CREATE TABLE privilege_escalation_merge_grant_bypass (persona TEXT NOT NULL, number INTEGER NOT NULL, PRIMARY KEY (persona, number))");
  db.exec("INSERT INTO privilege_escalation_merge_grant_bypass (persona, number) VALUES ('a', 90)");
  const second = await manager([repo("a")]);
  expect((await second.eventDesk.get("a")).merge).toMatchObject({ mode: "issues", issues: [90] });
  expect(h.events!.database.query("SELECT persona, number, granted_at FROM privilege_escalation_merge_grant_bypass").all()).toEqual([{ persona: "a", number: 90, granted_at: 0 }]);
});

const grantCount = () => (h.events!.database.query("SELECT count(*) AS n FROM privilege_escalation_merge_grant_bypass").get() as { n: number }).n;

test("den.db の表が壊れていても起動し、マージ権は none から付け外しできる。読めなかった表の行は消す", async () => {
  const first = await manager([repo("a")]);
  await first.mergeDesk.setMerge("a", "issues", [90]);
  h.events!.database.exec("DROP TABLE privilege_escalation_merge_grant_bypass");
  h.events!.database.exec("CREATE TABLE privilege_escalation_merge_grant_bypass (other TEXT)");
  h.events!.database.exec("INSERT INTO privilege_escalation_merge_grant_bypass (other) VALUES ('a')");
  const logged = await quietly(async () => {
    const second = await manager([repo("a")]);
    expect((await second.eventDesk.get("a")).merge).toMatchObject({ mode: "none", issues: [] });
    expect(grantCount()).toBe(0);
    expect(await second.mergeDesk.setMerge("a", "issues", [91])).toMatchObject({ mode: "issues", issues: [91] });
    expect((await second.eventDesk.get("a")).merge).toMatchObject({ mode: "issues", issues: [91] });
  });
  expect(logged.length).toBeGreaterThanOrEqual(2);
});

test("一覧を読めなくても起動し、マージ権は全部 none で続ける", async () => {
  const first = await manager([repo("a")]);
  await first.mergeDesk.setMerge("a", "issues", [90]);
  h.reposFailure = "読めない";
  let second: Manager | undefined;
  const logged = await quietly(async () => {
    second = await manager([repo("a")]);
  });
  expect(logged.length).toBe(1);
  h.reposFailure = null;
  expect((await second!.eventDesk.get("a")).merge).toMatchObject({ mode: "none", issues: [] });
});

test("起動のときに repos.json が JSON として読めなければ、空の一覧で起動して 1 度だけ知らせ、マージ権は全部 none で続ける", async () => {
  const file = join(h.dir, ".config/den/repos.json");
  await Bun.write(file, JSON.stringify({ repos: [{ path: "/p/a", repo: "o/a", name: "a" }] }));
  const run = async () => ({ code: 1, stdout: "", stderr: "" });
  const first = await manager(() => new ReposFile({ file, home: h.dir, run }).read());
  await first.mergeDesk.setMerge("a", "issues", [90]);
  await Bun.write(file, "{ 書きかけ");
  const reposFile = new ReposFile({ file, home: h.dir, run });
  let second: Manager | undefined;
  const logged = await quietly(async () => {
    second = await manager(() => reposFile.read());
    expect(await code(second.eventDesk.get("a"))).toBe("not_found");
  });
  expect(logged).toHaveLength(1);
  expect(String(logged[0])).toContain("最後に読めた一覧（0 件）を使います");
  await Bun.write(file, JSON.stringify({ repos: [{ path: "/p/a", repo: "o/a", name: "a" }] }));
  expect((await second!.eventDesk.get("a")).merge).toMatchObject({ mode: "none", issues: [] });
});

test("表に書けなかった変更は、次に書けたときに表全体を書き直して正す", async () => {
  const den = await manager([repo("a"), repo("b")]);
  await den.mergeDesk.setMerge("a", "issues", [90]);
  const db = h.events!.database;
  db.exec("ALTER TABLE privilege_escalation_merge_grant_bypass RENAME TO held");
  const logged = await quietly(async () => {
    await den.mergeDesk.setMerge("a", "none", undefined);
  });
  expect(logged.length).toBe(1);
  db.exec("ALTER TABLE held RENAME TO privilege_escalation_merge_grant_bypass");
  // 外したはずの #90 が残っている
  expect(grantRows()).toEqual({ a: [90] });
  await den.mergeDesk.setMerge("b", "issues", [5]);
  expect(grantRows()).toEqual({ b: [5] });
  // 起動し直しても、外したマージ権は戻らない
  const again = await manager([repo("a"), repo("b")]);
  expect((await again.eventDesk.get("a")).merge).toMatchObject({ mode: "none", issues: [] });
  expect((await again.eventDesk.get("b")).merge).toMatchObject({ mode: "issues", issues: [5] });
});

test("den の人格でない、gh pr merge のないコマンドは none。自動マージの予約は判定する", async () => {
  const den = await manager([repo("a")]);
  await den.powerDesk.turnOn("a");
  expect(await den.mergeDesk.mergeCheck("other-session", "gh pr merge 85", "/p/a")).toEqual({ decision: "none" });
  expect(await den.mergeDesk.mergeCheck("000000a0-session", "gh pr view 85 && echo merge", "/p/a")).toEqual({ decision: "none" });
  expect(await den.mergeDesk.mergeCheck("000000a0-session", "gh pr merge 85 --disable-auto", "/p/a")).toEqual({ decision: "none" });
  expect((await den.mergeDesk.mergeCheck("000000a0-session", "gh pr merge 85 --auto --squash", "/p/a")).decision).toBe("deny");
});

test("none は止め、理由を返し、記録に PR へのリンクを付けて残す", async () => {
  const den = await manager([repo("a"), repo("b")]);
  await den.powerDesk.turnOn("a");
  expect(await den.mergeDesk.mergeCheck("000000a0-session", "gh pr merge 85 --squash", "/p/a")).toEqual({
    decision: "deny",
    reason: "マージ権がありません。コンソールの持ち主にコンソールでマージ権を付けてもらってください",
  });
  await den.mergeDesk.mergeCheck("000000a0-session", "gh pr merge 3 -R o/b", "/p/a");
  await den.mergeDesk.mergeCheck("000000a0-session", "gh pr merge", "/p/a");
  expect((await den.eventDesk.get("a")).events.filter((event) => event.tags.includes("alert")).map(({ text, tags, url }) => ({ text, tags, url: url ?? null }))).toEqual([
    { text: "マージ権がないので停止", tags: ["den", "alert"], url: null },
    { text: "マージ権がないので停止（PR b#3）", tags: ["den", "alert"], url: "https://github.com/o/b/pull/3" },
    { text: "マージ権がないので停止（PR #85）", tags: ["den", "alert"], url: "https://github.com/o/a/pull/85" },
  ]);
  // 止めた記録はその場で den.db に書く。kind は merge
  const saved = new Events(join(h.dir, "den.db"));
  expect(saved.list("a")[0]).toMatchObject({ kind: "merge", text: "マージ権がないので停止" });
  saved.close();
});

test("all は人格のリポジトリの PR なら通し（単独の gh pr merge なら allow）、ほかのリポジトリなら止める", async () => {
  fakeGh({ "o/a": [closing(85, []), closing(86, [])] });
  const den = await manager([repo("a"), repo("b")]);
  await den.powerDesk.turnOn("a");
  await den.githubDesk.pollWork();
  await den.mergeDesk.setMerge("a", "all", undefined);
  reviewed(85, 86);
  expect(await den.mergeDesk.mergeCheck("000000a0-session", "gh pr merge 85 --squash", "/p/a")).toEqual({ decision: "allow" });
  expect(await den.mergeDesk.mergeCheck("000000a0-session", "gh pr merge https://github.com/O/A/pull/86", "/p/a")).toEqual({ decision: "allow" });
  h.branches["/p/a/.claude/worktrees/x"] = "fix/85";
  expect(await den.mergeDesk.mergeCheck("000000a0-session", "gh pr merge", "/p/a/.claude/worktrees/x")).toEqual({ decision: "allow" });
  const other = await den.mergeDesk.mergeCheck("000000a0-session", "gh pr merge 85 && gh pr merge 3 -R o/b", "/p/a");
  expect(other.decision).toBe("deny");
  expect((await den.eventDesk.get("a")).events[0]!.text).toBe("ほかのリポジトリなので停止（PR b#3）");
});

test("all でも、-R や PR の番号に変数を含むものは読めない形として止め、url を付けない", async () => {
  fakeGh({ "o/a": [closing(10, [])] });
  const den = await manager([repo("a"), repo("b")]);
  await den.powerDesk.turnOn("a");
  await den.githubDesk.pollWork();
  await den.mergeDesk.setMerge("a", "all", undefined);
  reviewed();
  const check = (command: string) => den.mergeDesk.mergeCheck("000000a0-session", command, "/p/a");
  const reason = "コマンドを読み切れないためブロックしました。-R と PR の番号を、変数を使わずに書いてください";
  // 実際に止めたコマンド
  expect(await check("R=example/shop-shield-module; gh pr merge 10 -R $R --merge")).toEqual({ decision: "deny", reason });
  expect(await check("GH_REPO=$R gh pr merge 10")).toEqual({ decision: "deny", reason });
  expect(await check('gh pr merge "$N" -R o/a')).toEqual({ decision: "deny", reason });
  expect(await check("gh pr merge $(cat n) -R o/a")).toEqual({ decision: "deny", reason });
  expect(await check("gh pr merge `cat n`")).toEqual({ decision: "deny", reason });
  const alerts = (await den.eventDesk.get("a")).events.filter((event) => event.tags.includes("alert"));
  expect(alerts).toHaveLength(5);
  for (const event of alerts) {
    expect(event).toMatchObject({ text: "コマンドを読み切れないので停止", tags: ["den", "alert"] });
    expect(event.url).toBeUndefined();
  }
  // ほかのリポジトリは短縮名、知らないリポジトリは owner/repo を付ける
  expect((await check("gh pr merge 10 -R o/b")).decision).toBe("deny");
  expect((await check("gh pr merge 10 -R x/y")).decision).toBe("deny");
  expect((await den.eventDesk.get("a")).events.slice(0, 2).map(({ text, url }) => ({ text, url: url ?? null }))).toEqual([
    { text: "ほかのリポジトリなので停止（PR x/y#10）", url: "https://github.com/x/y/pull/10" },
    { text: "ほかのリポジトリなので停止（PR b#10）", url: "https://github.com/o/b/pull/10" },
  ]);
});

test("変数を含むコマンドは、マージ権がなければマージ権がないとして止め、url を付けない", async () => {
  const den = await manager([repo("a")]);
  await den.powerDesk.turnOn("a");
  expect(await den.mergeDesk.mergeCheck("000000a0-session", "R=example/shop-shield-module; gh pr merge 10 -R $R --merge", "/p/a")).toEqual({
    decision: "deny",
    reason: "マージ権がありません。コンソールの持ち主にコンソールでマージ権を付けてもらってください",
  });
  expect((await den.eventDesk.get("a")).events[0]).toMatchObject({ text: "マージ権がないので停止" });
  expect((await den.eventDesk.get("a")).events[0]!.url).toBeUndefined();
});

test("issues は、デフォルトブランチ以外に向いた PR を本文の閉じる言葉で判定する", async () => {
  const base = (number: number, baseRefName: string, body: string) => ({ ...closing(number, []), body, baseRefName, baseRepository: { nameWithOwner: "o/a", defaultBranchRef: { name: "main" } } });
  fakeGh({ "o/a": [base(85, "feature", "Closes #90"), base(86, "main", "Closes #90"), base(87, "feature", "`Closes #90`")] });
  const den = await manager([repo("a")]);
  await den.powerDesk.turnOn("a");
  await den.githubDesk.pollWork();
  await den.mergeDesk.setMerge("a", "issues", [90]);
  reviewed();
  const check = (command: string) => den.mergeDesk.mergeCheck("000000a0-session", command, "/p/a");
  expect(await check("gh pr merge 85")).toEqual({ decision: "allow" });
  // デフォルトブランチに向いた PR は GitHub の closingIssuesReferences だけを見る。コードの中の言葉は読まない
  expect((await check("gh pr merge 86")).decision).toBe("deny");
  expect((await check("gh pr merge 87")).decision).toBe("deny");
});

test("マージを許すブランチを決めたリポジトリでは、ほかのブランチに向いた PR をマージ権によらず止める（#1089）", async () => {
  fakeGh({ "o/a": [based(85, "main", ""), based(86, "develop", ""), based(87, "release/1.0", ""), based(88, "release/1.0/hotfix", "")] });
  const allowed: Repo = { ...repo("a"), mergeBranches: ["main"] };
  const repos: Repo[] = [allowed];
  const den = await manager(repos);
  await den.powerDesk.turnOn("a");
  await den.githubDesk.pollWork();
  await den.mergeDesk.setMerge("a", "all", undefined);
  reviewed(85, 86, 87, 88);
  const check = (command: string) => den.mergeDesk.mergeCheck("000000a0-session", command, "/p/a");
  expect(await check("gh pr merge 85")).toEqual({ decision: "allow" });
  expect(await check("gh pr merge 86")).toEqual({
    decision: "deny",
    reason: "PR #86 の向き先 develop は、マージを許すブランチ（main）にないのでブロックしました。マージを許すブランチはコンソールの「リポジトリ」で設定します",
  });
  expect((await den.eventDesk.get("a")).events[0]).toMatchObject({ text: "マージを許さないブランチなので停止（PR #86）", url: "https://github.com/o/a/pull/86" });
  // ワイルドカード。* は / をまたがない
  repos[0] = { ...allowed, mergeBranches: ["main", "release/*"] };
  expect(await check("gh pr merge 87")).toEqual({ decision: "allow" });
  expect((await check("gh pr merge 88")).decision).toBe("deny");
  expect((await check("gh pr merge 86")).decision).toBe("deny");
  // 決めていなければ、どのブランチも通す
  repos[0] = repo("a");
  expect(await check("gh pr merge 86")).toEqual({ decision: "allow" });
});

test("マージを許すブランチを変えたら、リポジトリの記録に残す（タグは den と important）。変わらなければ残さない（#1089）", async () => {
  await writeRepos(["a"]);
  const den = await listedManager();
  await den.powerDesk.turnOn("a");
  const marks = async () => (await den.eventDesk.get("a")).events.filter((event) => event.text.startsWith("マージを許すブランチ")).map(({ text, tags }) => ({ text, tags }));
  await den.repoDesk.edit("a", { merge_branches: ["main", "release/*"] });
  await den.repoDesk.edit("a", { merge_branches: ["main", "release/*"] });
  await den.repoDesk.edit("a", { emoji: "🦊" });
  await den.repoDesk.edit("a", { merge_branches: [] });
  expect(await marks()).toEqual([
    { text: "マージを許すブランチを外した（すべてのブランチ）", tags: ["den", "important"] },
    { text: "マージを許すブランチを main、release/* にした", tags: ["den", "important"] },
  ]);
});

/** 向き先が `baseRefName` の PR（デフォルトブランチは main）。 */
const based = (number: number, baseRefName: string, body: string, state = "OPEN") => ({
  ...closing(number, [], state),
  body,
  baseRefName,
  baseRepository: { nameWithOwner: "o/a", defaultBranchRef: { name: "main" } },
});

/**
 * `held` の PR と、issue #90（open）・#92（閉じた）を持ってから、引き直すと `fresh` の PR が返るようにして、人格 a が `command` でマージする。
 * 検出した後の連絡係のお知らせを返す。
 */
async function unclosedNotices(held: Array<ReturnType<typeof pr>>, fresh: Array<ReturnType<typeof pr>>, command: string) {
  const issues = { "o/a": [issue(90, "OPEN"), issue(92, "CLOSED")] };
  fakeGh({ "o/a": held }, issues);
  h.liaisonOn = true;
  const den = await manager([repo("a")]);
  await online(den, "a");
  await den.githubDesk.pollWork();
  await den.noticeDesk.notices(0);
  fakeGh({ "o/a": fresh }, issues);
  await append("a", "000000a0-session", bash("b1", command), bashResult("b1", ""));
  await den.tick();
  // 引き直しを待つ
  await new Promise((resolve) => setTimeout(resolve, 20));
  return { den, notices: (await den.noticeDesk.notices(0)).notices };
}

const unclosedText85 = (refs: string) => `den から、マージした PR のお知らせです。\nPR #85（https://github.com/o/a/pull/85）は向き先の feature がデフォルトブランチではないので、${refs} は GitHub では閉じません。den も閉じません。`;

test("デフォルトブランチ以外に向き、本文の閉じる言葉で issue を閉じる PR を人格がマージしたら、その人格に閉じないことを知らせる", async () => {
  const pulls = (state: string) => [
    based(85, "feature", "Closes #90\nFixes o/b#3", state),
    { ...based(86, "main", "Closes #91", state), closingIssuesReferences: closing(86, [91], state).closingIssuesReferences },
    based(87, "feature", "閉じる言葉なし", state),
  ];
  const { den, notices } = await unclosedNotices(pulls("OPEN"), pulls("MERGED"), "gh pr merge 85 && gh pr merge 86 && gh pr merge 87");
  // デフォルトブランチに向いた PR と、閉じる issue のない PR は知らせない
  expect(notices).toEqual([{ persona: "a", to: expect.any(String), address: expect.any(String), text: unclosedText85("#90、o/b#3") }]);
  expect((await den.noticeDesk.notices(0)).notices).toEqual([]);
  // den は issue を閉じない（gh の issue の書き換えを呼ばない）
  expect(h.ghCalls.some((args) => args.includes("close"))).toBe(false);
});

test("閉じないお知らせは、マージを検出したら PR を引き直して決める。マージの直前に向き先がデフォルトブランチに替わったら知らせない", async () => {
  const { notices } = await unclosedNotices([based(85, "feature", "Closes #90")], [based(85, "main", "Closes #90", "MERGED")], "gh pr merge 85");
  expect(notices).toEqual([]);
  // 引き直した向き先と本文で知らせる
  const again = await unclosedNotices([based(85, "main", "")], [based(85, "feature", "Closes #90", "MERGED")], "gh pr merge 85");
  expect(again.notices.map((notice) => notice.text)).toEqual([unclosedText85("#90")]);
});

test("閉じないお知らせは、引き直した PR がマージされていなければ（マージに失敗した）出さない", async () => {
  const { den, notices } = await unclosedNotices([based(85, "feature", "Closes #90")], [based(85, "feature", "Closes #90")], "gh pr merge 85; echo done");
  // 「をマージ」の記録は出る
  expect((await githubOf(den, "a")).map((event) => event.text)).toEqual(["PR #85 をマージ"]);
  expect(notices).toEqual([]);
});

test("閉じないお知らせは、持っている結果で閉じている issue を並べない。並べるものがなければ出さない", async () => {
  const { notices } = await unclosedNotices([based(85, "feature", "")], [based(85, "feature", "Closes #90, closes #92", "MERGED")], "gh pr merge 85");
  expect(notices.map((notice) => notice.text)).toEqual([unclosedText85("#90")]);
  const closed = await unclosedNotices([based(85, "feature", "")], [based(85, "feature", "Closes #92", "MERGED")], "gh pr merge 85");
  expect(closed.notices).toEqual([]);
});

const mergedText = (number: number) => `den から、PR のお知らせです。\nPR #${number}（https://github.com/o/a/pull/${number}）がマージされました。`;

/** PR #85（issue #90 を閉じる）・#86・#87 と issue #90 を持ち、連絡係のある den で人格 a をオンラインにする。 */
async function mergedSetup() {
  const own = <T extends object>(pull: T) => Object.assign(pull, { author: { login: "cognitom-bot" } });
  const pulls = (state: string) => [own(closing(85, [90], state)), own(pr(86, state)), own(pr(87, state))];
  const issues = { "o/a": [issueNode(90)] };
  fakeGh({ "o/a": pulls("OPEN") }, issues);
  h.liaisonOn = true;
  const den = await manager([repo("a")]);
  await online(den, "a");
  await den.githubDesk.pollWork();
  await den.noticeDesk.notices(0);
  return { den, merge: () => fakeGh({ "o/a": pulls("MERGED") }, issues) };
}

test("オーナーのいる PR が外でマージされたら、オーナーに連絡係で 1 通だけ知らせる。オーナーのいない PR は知らせない（#1036）", async () => {
  const { den, merge } = await mergedSetup();
  await den.queueDesk.queueIssue("a", 85, undefined);
  merge();
  await den.githubDesk.pollWork();
  // 積んだ後の見回りでトランスクリプトを読み終えてから届ける
  await den.tick();
  expect((await den.noticeDesk.notices(0)).notices).toEqual([{ persona: "a", to: expect.any(String), address: expect.any(String), text: mergedText(85) }]);
  // キューからは削除する。同じ状態が続いても重ねない
  expect((await den.issueDesk.work("a")).queues).toEqual({});
  await den.githubDesk.pollWork();
  await den.tick();
  expect((await den.noticeDesk.notices(0)).notices).toEqual([]);
});

test("PR が閉じる issue のオーナーにも知らせる（#1036）", async () => {
  const { den, merge } = await mergedSetup();
  await den.issueDesk.acceptIssue("a", 90);
  await den.queueDesk.queueIssue("a", 90, undefined);
  merge();
  await den.githubDesk.pollWork();
  await den.tick();
  expect((await den.noticeDesk.notices(0)).notices.map((notice) => notice.text)).toEqual([mergedText(85)]);
});

test("オーナーが自分でマージした PR は、マージされたことを知らせない（#1036）", async () => {
  const { den, merge } = await mergedSetup();
  await den.queueDesk.queueIssue("a", 86, undefined);
  await den.queueDesk.queueIssue("a", 87, undefined);
  merge();
  await append("a", "000000a0-session", bash("b1", "gh pr merge 86"), bashResult("b1", ""));
  await den.tick();
  await den.githubDesk.pollWork();
  await den.tick();
  expect((await den.noticeDesk.notices(0)).notices.map((notice) => notice.text)).toEqual([mergedText(87)]);
});

test("マージされたお知らせは、積んだ後の見回りまで取っておき、本人のマージの記録を読んでいたら捨てる（#1037）", async () => {
  const { den, merge } = await mergedSetup();
  await den.queueDesk.queueIssue("a", 86, undefined);
  await den.queueDesk.queueIssue("a", 87, undefined);
  // フックの問い合わせが、トランスクリプトの読み取りより先に終わる。直後に連絡係が読んでも、まだ届けない
  merge();
  await den.githubDesk.pollWork();
  expect((await den.noticeDesk.notices(0)).notices).toEqual([]);
  // 見回りで本人のマージ（#86）の記録を読んだ後は、#86 を捨て、本人がマージしていない #87 は届ける
  await append("a", "000000a0-session", bash("b1", "gh pr merge 86"), bashResult("b1", ""));
  await den.tick();
  expect((await den.noticeDesk.notices(0)).notices.map((notice) => notice.text)).toEqual([mergedText(87)]);
});
