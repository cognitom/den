// manager のテスト: 変化の待ち合わせ（list_activity・リビジョン）と見回り。下ごしらえは manager-harness.ts。
import { expect, test } from "bun:test";
import { join } from "node:path";
import type { RepoChanges, RepoEvent } from "../src/desk/event-desk.ts";
import type { WorkingIssue } from "../src/desk/issue-desk.ts";
import { Manager } from "../src/manager.ts";
import { panelStream } from "../src/web/stream.ts";
import { callTool } from "../src/mcp/tools.ts";
import { active, append, bash, bashResult, classifier, closedIdle, closing, code, decided, fakeGh, fresh, ghLabel, graphqlOf, graphqlReply, h, isIssueLookup, issue, issueLookup, issueNode, manager, online, pr, queued, repo, settle, stateOf, useManagerHarness, waitChanges, watching } from "./manager-harness.ts";

useManagerHarness();

// gh や git push の後の問い合わせ直し

/** 呼んだ `gh` を `issue list o/a` の形で、並びによらず比べられるように並べる。 */
const polled = () => h.ghCalls.map(ghLabel).sort();

test("見回りでトランスクリプトを読み、gh や git push の結果が届いていたら、そのリポジトリを 1 回だけ問い合わせ直す。読むだけのコマンドでは問い合わせない", async () => {
  // 立てる issue #1 は、問い合わせ直しで open として見える
  fakeGh({}, { "o/a": [issueNode(1)] });
  const den = await manager([repo("a"), repo("b")]);
  await den.powerDesk.turnOn("a");
  await append("a", "000000a0-session", bash("r1", "gh pr view 3 && gh issue list --label bug"), fresh(bashResult("r1", "")), bash("r2", "gh pr checks 3 -R o/b; gh pr diff; gh pr status"), fresh(bashResult("r2", "")));
  await den.tick();
  expect(polled()).toEqual([]);
  await append(
    "a",
    "000000a0-session",
    bash("w1", "gh issue create --title t --body b && gh pr create --fill"),
    fresh(bashResult("w1", "https://github.com/o/a/issues/1\nhttps://github.com/o/a/pull/2")),
    bash("w2", "git push"),
    fresh(bashResult("w2", "")),
    // ほかのリポジトリ（-R と、gh api のパス）。repos.json にないリポジトリは問い合わせない
    bash("w3", "gh pr comment 3 -R O/B --body x"),
    fresh(bashResult("w3", "", "", 1)),
    bash("w4", "gh api -X POST repos/someone/else/issues -f title=t"),
    fresh(bashResult("w4", "")),
  );
  await den.tick();
  await settle();
  // 出したばかりの PR #2 は、キューに入れるかをまだ決めないので引かない（#786）
  expect(polled()).toEqual(["issue list o/a", "issue list o/b", "pr list o/a", "pr list o/b"]);
  // 権限の判断でブロックされたものは走っていない
  h.ghCalls = [];
  await append("a", "000000a0-session", bash("x1", "gh pr create --fill"), fresh(decided("x1", classifier)));
  await den.tick();
  expect(polled()).toEqual([]);
  // 呼び出しと結果が別の見回りで届いても問い合わせ直す
  await append("a", "000000a0-session", bash("y1", "gh pr merge 3 --squash"));
  await den.tick();
  await append("a", "000000a0-session", fresh(bashResult("y1", "")));
  await den.tick();
  expect(polled()).toEqual(["issue list o/a", "pr list o/a"]);
});

test("フックの依頼（work-refresh）で、すぐにそのリポジトリを問い合わせ直す。後の見回りでは重ねて問い合わせない", async () => {
  fakeGh({ "o/a": [pr(3, "OPEN")] });
  const den = await manager([repo("a"), repo("b")]);
  await den.powerDesk.turnOn("a");
  expect(await den.githubDesk.workRefresh("000000a0-session", "gh pr view 3 --json body", "/p/a")).toEqual({ repos: [] });
  expect(await den.githubDesk.workRefresh("other-session", "gh pr create --fill", "/p/a")).toEqual({ repos: [] });
  await settle();
  expect(polled()).toEqual([]);
  expect(await den.githubDesk.workRefresh("000000a0-session", "gh pr edit 3 --body 'Closes #90'", "/p/a")).toEqual({ repos: ["a"] });
  await settle();
  expect(polled()).toEqual(["issue list o/a", "pr list o/a"]);
  // フックが問い合わせ直した後に見回りで読んだ同じコマンドは、重ねて問い合わせない。結果の行はフックの後に書かれることがあるので、フックの依頼だけは、結果の時刻の 60 秒前から後に頼まれていれば重ねない
  h.ghCalls = [];
  const later = (row: object, ms: number) => ({ ...row, timestamp: new Date(h.clock + ms).toISOString() });
  await append("a", "000000a0-session", bash("e1", "gh pr edit 3 --body 'Closes #90'"), later(bashResult("e1", "https://github.com/o/a/pull/3"), 30_000));
  await den.tick();
  expect(polled()).toEqual([]);
  // 60 秒より後の結果なら問い合わせ直す
  await append("a", "000000a0-session", bash("e2", "gh pr edit 3 --add-label x"), later(bashResult("e2", "https://github.com/o/a/pull/3"), 90_000));
  await den.tick();
  expect(polled()).toEqual(["issue list o/a", "pr list o/a"]);
  // -R がなければコマンドを走らせた場所のリポジトリ、git -C ならそのパスのリポジトリ
  expect(await den.githubDesk.workRefresh("000000a0-session", "gh issue close 5", "/p/b/sub")).toEqual({ repos: ["b"] });
  expect(await den.githubDesk.workRefresh("000000a0-session", "git -C /p/b push && gh issue comment 1 -R o/a -b x", "/tmp")).toEqual({ repos: ["b", "a"] });
  expect(await den.githubDesk.workRefresh("000000a0-session", "git push", "/tmp")).toEqual({ repos: ["a"] });
});

test("定期の取得の後に issue を作成し、フックが届かなければ、見回りで問い合わせ直す。フックが届いていれば重ねず、作成の後に始まった取得があれば省く", async () => {
  fakeGh({}, { "o/a": [] });
  const den = await manager([repo("a")]);
  await den.powerDesk.turnOn("a");
  const at = (row: object) => ({ ...row, timestamp: new Date(h.clock).toISOString() });
  const create = async (id: string, number: number) => {
    h.clock += 30_000;
    await append("a", "000000a0-session", bash(id, "cat a\ngh issue create -t t -b b"), at(bashResult(id, `https://github.com/o/a/issues/${number}`)));
  };
  // フックが届かない
  await den.githubDesk.pollWork();
  fakeGh({}, { "o/a": [issueNode(1)] });
  await create("c1", 1);
  await den.tick();
  expect(polled()).toEqual(["issue list o/a", "pr list o/a"]);
  expect((await den.issueDesk.work("a")).issues.map((row) => row.number)).toEqual([1]);
  // フックが届いて問い合わせ直した。結果の行はその少し後に書かれる
  h.clock += 300_000;
  await den.githubDesk.pollWork();
  h.ghCalls = [];
  expect(await den.githubDesk.workRefresh("000000a0-session", "cat a\ngh issue create -t t -b b", "/p/a")).toEqual({ repos: ["a"] });
  await settle();
  expect(polled()).toEqual(["issue list o/a", "pr list o/a"]);
  await create("c2", 2);
  await den.tick();
  expect(polled()).toEqual(["issue list o/a", "pr list o/a"]);
  // 作成の後に定期の取得が始まっていた
  h.clock += 300_000;
  await create("c3", 3);
  h.clock += 1_000;
  await den.githubDesk.pollWork();
  h.ghCalls = [];
  await den.tick();
  expect(polled()).toEqual([]);
});

test("人格が本文かタイトルを書き換えたら、その番号の連番を list_work の rereads に記録し、リビジョンで知らせる。den は本文を引かず、同じ呼び出しは重ねない", async () => {
  fakeGh({ "o/a": [pr(3, "OPEN")] }, { "o/a": [issueNode(12)] });
  // 本文を引く問い合わせ（bodyHTML を読むもの）を数える。den は書き換えを記録するだけで、本文はコンソールが get_issue で引く
  const reads: number[] = [];
  const inner = h.gh;
  h.gh = async (args) => {
    if (isIssueLookup(args) && args.some((arg) => arg.includes("bodyHTML"))) reads.push(Number(args.find((arg) => arg.startsWith("number="))!.slice("number=".length)));
    return inner(args);
  };
  const den = await manager([repo("a"), repo("b")]);
  await den.powerDesk.turnOn("a");
  await den.githubDesk.pollWork();
  const rereads = async () => (await den.issueDesk.work("a")).rereads;
  const before = await den.issueDesk.work("a");
  expect(before.rereads).toEqual({});
  // 失敗した書き換えと、本文に触れない編集は記録しない
  await append(
    "a",
    "000000a0-session",
    bash("f1", "gh issue edit 12 --body-file b.md"),
    fresh(bashResult("f1", "", "HTTP 502", 1)),
    bash("f2", "gh issue edit 12 --add-label bug"),
    fresh(bashResult("f2", "https://github.com/o/a/issues/12")),
  );
  await den.tick();
  expect(await rereads()).toEqual({});
  // den の起動より前の書き換え（トランスクリプトを頭から読み直したときの古い記録）は記録しない
  await append("a", "000000a0-session", bash("o1", "gh issue edit 12 -b x"), bashResult("o1", "https://github.com/o/a/issues/12"));
  await den.tick();
  expect(await rereads()).toEqual({});
  // 成功した gh issue edit <n> --body-file … の後は、その issue の連番を記録し、リビジョンを上げる
  await append("a", "000000a0-session", bash("e1", "gh issue edit 12 --body-file b.md"), fresh(bashResult("e1", "https://github.com/o/a/issues/12")));
  await den.tick();
  const after = await den.issueDesk.work("a");
  expect(Object.keys(after.rereads)).toEqual(["12"]);
  expect(after.work_rev).toBeGreaterThan(before.work_rev);
  // 続けてもう 1 度書き換えたら（別の呼び出し）、同じ時刻でも連番が変わる
  await append("a", "000000a0-session", bash("e2", "gh issue edit 12 -b y"), fresh(bashResult("e2", "https://github.com/o/a/issues/12")));
  await den.tick();
  const second = (await rereads())[12]!;
  expect(second).toBeGreaterThan(after.rereads[12]!);
  // フックの依頼では、番号を指さない gh pr edit の PR を標準出力の URL から決め、すぐ記録する。成功を示す呼び出しの id がなければ記録しない
  expect(await den.githubDesk.workRefresh("000000a0-session", "gh pr edit --body-file b.md", "/p/a", "https://github.com/o/a/pull/3")).toEqual({ repos: ["a"] });
  expect(await rereads()).toEqual({ 12: second });
  expect(await den.githubDesk.workRefresh("000000a0-session", "gh pr edit --body-file b.md", "/p/a", "https://github.com/o/a/pull/3", "h1")).toEqual({ repos: ["a"] });
  const hooked = await rereads();
  expect(hooked).toEqual({ 12: second, 3: expect.any(Number) });
  // 同じ呼び出しを見回りでトランスクリプトから読んでも、重ねて記録しない
  await append("a", "000000a0-session", bash("h1", "gh pr edit --body-file b.md"), fresh(bashResult("h1", "https://github.com/o/a/pull/3")));
  await den.tick();
  expect(await rereads()).toEqual(hooked);
  // repos.json にないリポジトリは記録しない
  await append("a", "000000a0-session", bash("e3", "gh issue edit 5 -R someone/else -t t"), fresh(bashResult("e3", "https://github.com/someone/else/issues/5")));
  await den.tick();
  expect(await rereads()).toEqual(hooked);
  // den は本文を引かない
  await settle();
  expect(reads).toEqual([]);
});

test("list_timeline はオンラインかによらず人格の記録を新しい順に結んだ issue 付きで返し、list_working_issues は対応中の issue にタイトル・受け持ち・PR・結んだ記録を付ける", async () => {
  fakeGh({ "o/a": [{ ...pr(85, "OPEN"), closingIssuesReferences: { nodes: [{ number: 7, url: "https://github.com/o/a/issues/7", repository: { name: "a", owner: { login: "o" } } }] } }] }, { "o/a": [] });
  issueLookup({ 7: "OPEN" });
  const den = await manager([repo("a"), repo("b")]);
  await online(den, "a");
  await den.githubDesk.pollWork();
  await append(
    "a",
    "000000a0-session",
    bash("c1", "gh issue create -t 七 -b y"),
    bashResult("c1", "https://github.com/o/a/issues/7"),
    fresh(queued("💻 b", "bridge:session_b", "PR #85 を見てください", h.clock)),
    { ...fresh(queued("💻 b", "bridge:session_b", "おつかれさまです", h.clock)), gitBranch: "polar/7" },
    fresh(queued("💻 b", "bridge:session_b", "ありがとう", h.clock)),
  );
  await den.tick();
  expect((await den.queueDesk.setActive("a", 7, true)).working.map((row) => row.id)).toEqual(["a"]);
  const timeline = await den.eventDesk.timeline();
  expect(timeline.latest).toBe(h.events!.latest());
  expect(timeline.events.map((event) => event.seq)).toEqual([...timeline.events.map((event) => event.seq)].sort((x, y) => y - x));
  // 人格の記録は人格の id と名前とリポジトリを持つ。メッセージの記録（全体の記録）は持たず、事実の記録は出さない
  expect(new Set(timeline.events.filter((event) => event.scope !== "den").map((event) => [event.persona, event.persona_name, event.repo].join(" ")))).toEqual(new Set(["a 表示A a"]));
  expect(timeline.events.filter((event) => event.kind === "talk").every((event) => event.scope === "den" && event.persona === null && event.status === "delivered")).toBe(true);
  const linked = timeline.events.filter((event) => event.issues.includes("o/a#7"));
  // 対応中（URL）、issue を立てた（URL）、PR #85（#7 を閉じる）のメッセージ、ブランチ polar/7 で受けたメッセージ（受けた事実の記録のブランチで結ぶ）
  expect(linked.map(({ kind, body }) => [kind, body ?? null])).toEqual([
    ["den", null],
    ["talk", "おつかれさまです"],
    ["talk", "PR #85 を見てください"],
    ["github", null],
  ]);
  expect(timeline.events.find((event) => event.body === "ありがとう")?.issues).toEqual([]);
  // さかのぼって読む
  const first = await den.eventDesk.timeline(undefined, 2);
  expect(first.more).toBe(true);
  const rest = await den.eventDesk.timeline(first.events.at(-1)!.seq, 200);
  expect([...first.events, ...rest.events].map((event) => event.seq)).toEqual(timeline.events.map((event) => event.seq));
  expect(await callTool(den, "panel", "list_timeline", { limit: 2 })).toEqual(first);

  const { issues } = await den.issueDesk.workingIssues();
  expect(issues.map(({ repo, issue, title, owner, working, pulls }) => ({ repo, issue, title, owner, working: working.map((row) => row.id), pulls }))).toEqual([
    { repo: "a", issue: 7, title: null, owner: { id: "a", name: "表示A" }, working: ["a"], pulls: [{ number: 85, state: "open", url: "https://github.com/o/a/pull/85", branch: "fix/85" }] },
  ]);
  expect(issues[0]!.events.map((event) => event.seq)).toEqual(linked.map((event) => event.seq));
  expect(issues[0]!.events_more).toBe(false);
  expect(issues[0]!.questions).toEqual([]);
  expect(await callTool(den, "panel", "list_working_issues", {})).toEqual({ issues });
  // ホームのリビジョンの working は、対応中の issue の数（ドロワーの「対応中 n」）
  expect((await den.eventDesk.homeVersions()).working).toBe(1);
  // 文に #7 が出る質問を結ぶ
  const asked = (await den.questionDesk.askQuestion("a", "#7 はどちらから進めますか", ["A", "B"], undefined, undefined)).question;
  await den.questionDesk.askQuestion("a", "ほかのこと", [], undefined, undefined);
  expect((await den.issueDesk.workingIssues()).issues[0]!.questions).toEqual([asked]);
  // 答えを待つものだけ
  await den.questionDesk.recordAnswer("a", asked.id, 1, "A から");
  expect((await den.issueDesk.workingIssues()).issues[0]!.questions).toEqual([]);
  // レビューの指摘を回ごとに添え（list_findings の rounds と同じ）、記録と状態の替えでホームのリビジョンが変わる
  expect(issues[0]!.findings).toEqual([]);
  const v0 = await den.eventDesk.homeVersions();
  await den.questionDesk.recordFindings("a", 7, undefined, 85, [{ source: "skill", summary: "一つ目" }, { source: "user", source_name: "cognitom", summary: "二つ目" }]);
  const v1 = await den.eventDesk.homeVersions();
  expect(v1.personas).toBeGreaterThan(v0.personas);
  await den.questionDesk.setFinding("a", "#85-a", "accepted", undefined, undefined);
  expect((await den.eventDesk.homeVersions()).personas).toBeGreaterThan(v1.personas);
  const withFindings = (await den.issueDesk.workingIssues()).issues[0]!;
  expect(withFindings.findings).toEqual((await den.questionDesk.listFindings("a", 7, undefined)).rounds);
  expect(withFindings.findings_more).toBe(false);
  expect(withFindings.findings.map((r) => [r.round, r.pr, r.findings.map((f) => [f.ref, f.state])])).toEqual([[1, 85, [["#85-a", "accepted"], ["#85-b", "open"]]]]);
  // 新しい 3 回まで（回の古い順）。それより古い回があれば findings_more
  for (let n = 0; n < 3; n++) await den.questionDesk.recordFindings("a", 7, undefined, 85, [{ source: "skill", summary: `${n + 2} 回目` }]);
  const many = (await den.issueDesk.workingIssues()).issues[0]!;
  expect(many.findings.map((r) => r.round)).toEqual([2, 3, 4]);
  expect(many.findings_more).toBe(true);

  // オフラインになった人格の記録もタイムラインに出す
  const before = (await den.eventDesk.timeline()).events.map((event) => event.seq);
  const on = await den.eventDesk.homeVersions();
  await den.powerDesk.turnOff("a");
  expect((await den.eventDesk.timeline()).events.map((event) => event.seq).filter((seq) => before.includes(seq))).toEqual(before);
  expect(new Set((await den.eventDesk.timeline()).events.filter((event) => event.scope !== "den").map((event) => event.repo))).toEqual(new Set(["a"]));
  // オフラインの人格が対応中にした issue は対応中に出さず、「対応中 n」にも数えない。ホームのリビジョンが変わるので、コンソールは読み直す
  expect((await den.issueDesk.workingIssues()).issues).toEqual([]);
  const off = await den.eventDesk.homeVersions();
  expect(off.working).toBe(0);
  expect(off.personas).toBeGreaterThan(on.personas);
  // オンラインに戻ると、また出す。対応中（時刻も）と結んだ記録はそのまま
  await online(den, "a");
  const back = await den.issueDesk.workingIssues();
  expect(back.issues.map(({ issue, working }) => [issue, working])).toEqual([[7, issues[0]!.working]]);
  expect(back.issues[0]!.events.map((event) => event.seq).filter((seq) => linked.some((event) => event.seq === seq))).toEqual(linked.map((event) => event.seq));
  const again = await den.eventDesk.homeVersions();
  expect(again.working).toBe(1);
  expect(again.personas).toBeGreaterThan(off.personas);
});

/** リポジトリ a にメインと担当 a--x1y2z、リポジトリ b にメインのいる den。 */
async function teamDen() {
  await Bun.write(
    join(h.dir, "personas.json"),
    JSON.stringify([{ id: "a--x1y2z", repo: "a", role: "調査係", group: null, origin: { from: "a", at: 1 }, offByHand: false, sessionId: null, jobId: null, edited: [] }]),
  );
  return manager([repo("a"), repo("b")]);
}

/** 人格 `persona` が `peer` へ送った・`peer` から受けたメッセージを記録し、メッセージの記録の seq を返す。 */
const addTalk = (persona: string, direction: "sent" | "received", peer: string | undefined, hash: string, text = "x") =>
  h.events!.add(persona, { at: h.clock, kind: "talk", text, tags: ["talk"], direction, ...(peer ? { peer } : {}), msg_hash: hash, body: `本文 ${hash}` }).message!;

/** リポジトリ 1 つ分のイベントストリームにつなぎ、届いた `repo` を順に `onRepo` に渡す。返す関数で切る。 */
function followRepo(den: Manager, name: string, since: Record<string, number>, onRepo: (changes: RepoChanges) => void): () => void {
  const controller = new AbortController();
  const response = panelStream(den, name, since, { settleMs: 1, signal: controller.signal });
  const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader();
  void (async () => {
    let buffer = "";
    for (;;) {
      const { value, done } = await reader.read();
      // 切った後に届いた分は、コンソールには届かない
      if (done || controller.signal.aborted) return;
      buffer += value;
      const blocks = buffer.split("\n\n");
      buffer = blocks.pop()!;
      for (const block of blocks) if (block.startsWith("event: repo\n")) onRepo(JSON.parse(block.slice(block.indexOf("data: ") + 6)));
    }
  })();
  return () => controller.abort();
}

async function eventually(check: () => boolean) {
  const end = Date.now() + 3000;
  while (!check()) {
    if (Date.now() > end) throw new Error("届きません");
    await Bun.sleep(2);
  }
}

test("list_repo_timeline は、オフラインのメンバーも含めた記録とリポジトリと全体の記録を新しい順に返し、二人のメンバーのメッセージを 1 通 1 件にする", async () => {
  const den = await teamDen();
  const own = h.events!.add("a", { at: 1, kind: "den", text: "メイン", tags: ["den"] }).seq;
  const role = h.events!.add("a--x1y2z", { at: 2, kind: "den", text: "担当", tags: ["den"] }).seq;
  h.events!.add("b", { at: 3, kind: "den", text: "ほかのリポジトリの人格", tags: ["den"] });
  const shared = h.events!.addShared("O/A", { at: 4, kind: "pr", text: "リポジトリ", tags: ["github"] }).seq;
  h.events!.addShared("o/b", { at: 5, kind: "pr", text: "ほかのリポジトリ", tags: ["github"] });
  const whole = h.events!.addShared(null, { at: 6, kind: "den", text: "全体", tags: ["den"] }).seq;
  const inside = addTalk("a", "sent", "a--x1y2z", "h1");
  expect(addTalk("a--x1y2z", "received", "a", "h1")).toBe(inside);
  const out = addTalk("a", "sent", "b", "h2");
  const into = addTalk("b", "sent", "a--x1y2z", "h3", "調査係にメッセージ（届かず）");
  addTalk("b", "sent", undefined, "h4");

  const all = await den.eventDesk.repoTimeline("a");
  expect(all.events.map((event) => [event.seq, event.persona, event.from_persona ?? null, event.to_persona ?? null, event.status ?? null])).toEqual([
    [into, null, "b", "a--x1y2z", "undelivered"],
    [out, null, "a", "b", "sent"],
    [inside, null, "a", "a--x1y2z", "delivered"],
    [whole, null, null, null, null],
    [shared, null, null, null, null],
    [role, "a--x1y2z", null, null, null],
    [own, "a", null, null, null],
  ]);
  expect(all).toMatchObject({ repo: "a", more: false, versions: { events: h.events!.latest(), event_edits: 0 } });
  // 追加読み込み
  const first = await callTool(den, "panel", "list_repo_timeline", { repo: "o/a", limit: 3 });
  expect(first).toMatchObject({ repo: "a", more: true });
  const rest = await den.eventDesk.repoTimeline("a", inside);
  expect([...(first.events as RepoEvent[]), ...rest.events]).toEqual(all.events);
  await expect(den.eventDesk.repoTimeline("zzz")).rejects.toMatchObject({ code: "not_found" });
  // 索引の順に読み、表をなめず、並べ替えのために全部を読まない
  const plan = h.events!.teamPlan({ personas: ["a", "a--x1y2z"], repo: "o/a", denSince: 1 }, { before: 100 }, 10);
  expect(plan.filter((detail) => /^SCAN (events|e)\b(?!.*INDEX)|TEMP B-TREE/.test(detail))).toEqual([]);
});

test("リポジトリのイベントストリームは、切れてつなぎ直しても記録と書き換えに抜けも重なりもない", async () => {
  const den = await teamDen();
  const notify = () => stateOf(den).core.changes.notify();
  // 決まった順の乱数（失敗したら同じ順でやり直せる）
  let seed = 1149;
  const random = (n: number) => (seed = (seed * 48271) % 2147483647) % n;

  /** コンソールの代わり。届いた順に当てはめる。 */
  const held = new Map<number, RepoEvent>();
  let versions: Record<string, number> = {};
  let replaced = 0;
  const doubled: number[] = [];
  const onRepo = (changes: RepoChanges) => {
    if (changes.after === null) {
      replaced++;
      held.clear();
    }
    for (const event of changes.events) {
      if (held.has(event.seq)) doubled.push(event.seq);
      held.set(event.seq, event);
    }
    for (const event of changes.updated) held.set(event.seq, event);
    for (const { seq, rev: _rev, ...patch } of changes.edits) {
      const row = held.get(seq);
      // null はフィールドを外す
      const cleared = Object.entries(patch).flatMap(([key, value]) => (value === null ? [key] : []));
      if (row) held.set(seq, Object.fromEntries(Object.entries({ ...row, ...patch }).filter(([key]) => !cleared.includes(key))) as RepoEvent);
    }
    versions = changes.versions;
  };

  const people = ["a", "a--x1y2z", "b"];
  /** 片方の側だけが記録したメッセージ。もう片方は後で記録する。 */
  const half: Array<() => void> = [];
  const talks: number[] = [];
  const github: number[] = [];
  let n = 0;
  const step = () => {
    n++;
    const from = people[random(3)]!;
    const to = people[(people.indexOf(from) + 1 + random(2)) % 3]!;
    const kind = random(9);
    if (kind === 0) h.events!.add(from, { at: h.clock, kind: "den", text: `動き ${n}`, tags: ["den"] });
    else if (kind === 1) github.push(h.events!.add(from, { at: h.clock, kind: "github", text: `操作 ${n}`, tags: ["github"] }).seq);
    else if (kind === 2) h.events!.addShared(random(2) ? "o/a" : "o/b", { at: h.clock, kind: "pr", text: `リポジトリ ${n}`, tags: ["github"] });
    else if (kind === 3) github.push(h.events!.addShared(null, { at: h.clock, kind: "den", text: `全体 ${n}`, tags: ["den"] }).seq);
    else if (kind === 4) {
      talks.push(addTalk(from, "sent", to, `h${n}`));
      const hash = `h${n}`;
      half.push(() => addTalk(to, "received", from, hash));
    } else if (kind === 5) {
      // 受けた側が先で、送り主がまだ分からない
      talks.push(addTalk(to, "received", undefined, `h${n}`));
      const hash = `h${n}`;
      half.push(() => addTalk(from, "sent", to, hash));
    } else if (kind === 6) half.splice(random(half.length || 1), 1)[0]?.();
    else if (kind === 7 && github.length) h.events!.putTitle(github.splice(random(github.length), 1)[0]!, `題 ${n}`);
    else if (kind === 8 && talks.length) {
      const seq = talks[random(talks.length)]!;
      h.events!.database.query("INSERT INTO talk_digests (seq, digest) VALUES ($seq, $digest) ON CONFLICT (seq) DO UPDATE SET digest = excluded.digest").run({ seq, digest: `要約 ${n}` });
      h.events!.noteTalkEdit(seq);
    }
    notify();
  };

  for (let i = 0; i < 10; i++) step();
  for (let round = 0; round < 15; round++) {
    const close = followRepo(den, "a", versions, onRepo);
    for (let i = random(12); i > 0; i--) {
      step();
      if (random(2)) await Bun.sleep(random(4));
    }
    close();
    // 切れている間にも増える
    for (let i = random(8); i > 0; i--) step();
  }
  const close = followRepo(den, "a", versions, onRepo);
  for (const other of half) other();
  const last = h.events!.add("a", { at: h.clock, kind: "den", text: "最後", tags: ["den"] }).seq;
  notify();
  await eventually(() => held.has(last));
  close();

  expect(doubled).toEqual([]);
  expect(replaced).toBe(1); // 初めの 1 回のほかは差分だけ
  const now = await den.eventDesk.repoTimeline("a", undefined, 200);
  expect(now.more).toBe(false);
  expect([...held.values()].sort((x, y) => y.seq - x.seq)).toEqual(now.events);
});

test("リポジトリのイベントストリームは、差分を出せなければ一番新しいものから送り直し、ほかのリポジトリの記録だけでは送らず、なければ gone を送る", async () => {
  const den = await teamDen();
  const notify = () => stateOf(den).core.changes.notify();
  const add = (persona: string) => h.events!.add(persona, { at: h.clock, kind: "den", text: "x", tags: ["den"] }).seq;
  add("a");
  const { versions } = await den.eventDesk.repoTimeline("a");
  const got: RepoChanges[] = [];
  const follow = async (since: Record<string, number>) => {
    got.length = 0;
    const close = followRepo(den, "a", since, (changes) => got.push(changes));
    await eventually(() => got.length === 1);
    return close;
  };
  // 差分が空でも、つないだ直後に 1 回送る
  const close = await follow(versions);
  expect(got[0]).toMatchObject({ after: versions.events, events: [], updated: [], edits: [] });
  add("b");
  notify();
  await Bun.sleep(30);
  expect(got.length).toBe(1);
  const seq = add("a--x1y2z");
  notify();
  await eventually(() => got.length === 2);
  expect(got[1]!.events.map((event) => event.seq)).toEqual([seq]);
  close();
  // 起動し直した、表がリビジョンより前で終わる、覚えていない書き換え
  for (const since of [{ ...versions, started: versions.started - 1 }, { ...versions, events: 999 }, { ...versions, event_edits: 9 }]) {
    (await follow(since))();
    expect(got[0]).toMatchObject({ after: null, more: false });
    expect(got[0]!.events.length).toBe(2);
  }
  // 上限を超えて増えた
  for (let i = 0; i < 201; i++) add("a");
  (await follow(versions))();
  expect(got[0]).toMatchObject({ after: null, more: true });
  expect(got[0]!.events.length).toBe(200);

  const controller = new AbortController();
  const reader = panelStream(den, "zzz", {}, { signal: controller.signal }).body!.getReader();
  let text = "";
  while (!text.includes("event: gone")) text += new TextDecoder().decode((await reader.read()).value);
  expect(text).toContain('event: gone\ndata: {"repo":"zzz"}');
  controller.abort();
});

test("list_working_issues は、オフラインの人格が対応中にした PR を対応中に出さず、オンラインにすると出す", async () => {
  fakeGh({ "o/a": [Object.assign(pr(85, "OPEN"), { author: { login: "cognitom-bot" } })] }, { "o/a": [] });
  const den = await manager([repo("a")]);
  await online(den, "a");
  await den.githubDesk.pollWork();
  await den.queueDesk.setActive("a", 85, true);
  const shown = async () => (await den.issueDesk.workingIssues()).issues.map(({ issue, kind }) => [issue, kind]);
  expect(await shown()).toEqual([[85, "pull"]]);
  await den.powerDesk.turnOff("a");
  expect(await shown()).toEqual([]);
  expect((await den.eventDesk.homeVersions()).working).toBe(0);
  await online(den, "a");
  expect(await shown()).toEqual([[85, "pull"]]);
  expect((await den.eventDesk.homeVersions()).working).toBe(1);
});

test("list_activity は、人格ごとの対応中と、オン・オフ、ひと眠り、日記、リポジトリの記録を飛ばした直近の記録を返す（#1204）", async () => {
  fakeGh({}, { "o/a": [issueNode(7)] });
  const den = await manager([repo("a"), repo("b")]);
  const of = async (id: string) => (await den.eventDesk.activity()).personas.find((row) => row.id === id);
  await online(den, "a");
  await den.githubDesk.pollWork();
  await den.issueDesk.acceptIssue("a", 7);
  await den.queueDesk.setActive("a", 7, true);
  expect(await of("a")).toMatchObject({ working: [{ number: 7, kind: "issue" }], last: { text: "#7 を対応中にした" } });
  expect(await of("b")).toEqual({ id: "b", working: [], last: null });

  const add = (kind: "den" | "merge" | "command" | "tool", text: string, summary?: string) => h.events!.add("a", { at: h.clock, kind, text, tags: [kind], ...(summary ? { summary } : {}) });
  const worked = add("command", "bun test");
  for (const text of ["日記を保存した", "ひと眠りした（前のセッション 000000a0）", "「テスト」を増やすため、日記を頼んだ", "対応中の issue があるので、会議の後もオンのままにした", "ディレクトリを trust した", "プロファイルを 指定なし から work に移した", "グループを 指定なし から work に移した"]) add("den", text);
  h.events!.addShared("o/a", { at: h.clock, kind: "pr", text: "PR #8 をマージ", tags: ["github"] });
  expect((await of("a"))!.last!.text).toBe("bun test");
  // オフにすると、オフの記録と、それに伴うマージ権の記録が付く。対応中はオフラインの間は出さない
  await den.mergeDesk.setMerge("a", "all", []);
  await den.powerDesk.turnOff("a");
  expect(await of("a")).toMatchObject({ working: [], last: { text: "マージ権を ON（すべて）" } });
  expect((await den.eventDesk.get("a")).events[0]!.text).toContain("オフにしたため");

  // 飛ばす記録が続いても、その前の記録までさかのぼる
  h.events!.database.query("DELETE FROM events WHERE seq > $seq").run({ seq: worked.seq });
  for (let i = 0; i < 120; i++) add("den", i % 2 ? "オフにした" : "同じセッションを再開した");
  expect((await of("a"))!.last).toEqual({ seq: worked.seq, at: worked.at, text: "bun test" });
  // サブエージェントの結果は、要約を添える
  add("tool", "サブエージェントが返した", "直す所は 2 つ");
  expect((await of("a"))!.last!.text).toBe("サブエージェントが返した: 直す所は 2 つ");
  // 連絡係のお知らせは飛ばし、ほかの人格とのメッセージは出す
  const talk = (text: string, direction: "sent" | "received", from: { peer?: string; peer_name: string }, hash: string) =>
    h.events!.add("a", { at: h.clock, kind: "talk", text, tags: ["talk"], direction, ...from, msg_hash: hash, body: "本文" });
  const liaison = { peer_name: "🦜 連絡係" };
  talk("🦜 連絡係 からメッセージ", "received", liaison, "h1");
  expect((await of("a"))!.last!.text).toBe("サブエージェントが返した: 直す所は 2 つ");
  talk("💻 b からメッセージ", "received", { peer: "b", peer_name: "💻 b" }, "h2");
  talk("🦜 連絡係 からメッセージ", "received", liaison, "h3");
  expect((await of("a"))!.last!.text).toBe("💻 b からメッセージ");
  talk("💻 b にメッセージ", "sent", { peer: "b", peer_name: "💻 b" }, "h4");
  expect((await of("a"))!.last!.text).toBe("💻 b にメッセージ");
});

test("list_working_issues は、claude の立て直しを待つ間の人格の対応中を出したままにする", async () => {
  fakeGh({}, { "o/a": [issueNode(7)] });
  const den = await manager([repo("a")]);
  await online(den, "a");
  await active("a", "000000a0-session", 1000);
  expect((await den.eventDesk.get("a")).state).toBe("online"); // 接続中を終える
  await den.tick(); // オンラインのまま見る
  await den.githubDesk.pollWork();
  await den.issueDesk.acceptIssue("a", 7);
  await den.queueDesk.setActive("a", 7, true);
  const shown = async () => (await den.issueDesk.workingIssues()).issues.map(({ issue }) => issue);
  expect(await shown()).toEqual([7]);
  h.jobs[0]!.pid = null; // claude が自分の更新でセッションを落とした
  await den.tick();
  expect(await shown()).toEqual([7]);
  expect((await den.eventDesk.homeVersions()).working).toBe(1);
});

test("list_working_issues は、接続中に見回りが挟まっても、起動が終わればオフラインだった人格の対応中を出し、オンにし損ねたら出さない", async () => {
  fakeGh({}, { "o/a": [issueNode(7)] });
  const den = await manager([repo("a")]);
  await online(den, "a");
  await den.githubDesk.pollWork();
  await den.issueDesk.acceptIssue("a", 7);
  await den.queueDesk.setActive("a", 7, true);
  const shown = async () => (await den.issueDesk.workingIssues()).issues.map(({ issue }) => issue);
  const heartbeat = (at: number) => Bun.write(join(h.dir, "logs", "a.log"), `${new Date(at).toISOString()} Heartbeat sent\n`);
  await den.powerDesk.turnOff("a");
  expect(await shown()).toEqual([]);
  await heartbeat(h.clock - 1); // 前のセッションのハートビート（起動の終わりにしない）
  // オンにして、プロセスがまだ見えないうちに見回りが挟まる。接続中は出す
  await den.powerDesk.turnOn("a");
  const pid = h.jobs[0]!.pid;
  h.jobs[0]!.pid = null;
  await den.tick();
  expect(await shown()).toEqual([7]);
  // プロセスが見えて起動が終わったら、次の見回りを待たずに出したまま
  h.jobs[0]!.pid = pid;
  await heartbeat(h.clock + 1);
  expect((await den.eventDesk.get("a")).state).toBe("online");
  expect(await shown()).toEqual([7]);
  expect((await den.eventDesk.homeVersions()).working).toBe(1);

  // オンにし損ねた（プロセスが見えないまま起動を待ちきれなかった）ら、オフラインのまま出さない
  await den.powerDesk.turnOff("a");
  await heartbeat(h.clock - 1);
  await den.powerDesk.turnOn("a");
  h.jobs[0]!.pid = null;
  await den.tick();
  expect(await shown()).toEqual([7]);
  h.clock += 60_001;
  expect((await den.eventDesk.get("a")).state).toBe("offline");
  expect(await shown()).toEqual([]);
  expect((await den.eventDesk.homeVersions()).working).toBe(0);
});

test("list_working_issues は対応中の後ろに、受け持ちのあった issue のうち直近に閉じた 3 件を、閉じた時刻の新しい順に同じ形で足す", async () => {
  const merged = { ...pr(85, "MERGED"), closedAt: "2026-11-06T01:00:00Z", closingIssuesReferences: { nodes: [{ number: 4, url: "https://github.com/o/a/issues/4", repository: { name: "a", owner: { login: "o" } } }] } };
  const b9 = (state = "OPEN") => ({ ...issueNode(9, state), url: "https://github.com/o/b/issues/9" });
  const issuesA = (closed: number[]) => [1, 2, 3, 4, 5].map((n) => issueNode(n, closed.includes(n) ? "CLOSED" : "OPEN"));
  fakeGh({ "o/a": [merged] }, { "o/a": issuesA([]), "o/b": [b9()] });
  const den = await manager([repo("a"), repo("b")]);
  await den.powerDesk.turnOn("a");
  await den.powerDesk.turnOn("b");
  await den.githubDesk.pollWork();
  for (const n of [1, 2, 3, 4, 5]) await den.issueDesk.acceptIssue("a", n);
  await den.issueDesk.acceptIssue("b", 9);
  await den.queueDesk.setActive("a", 1, true);
  for (const n of [2, 3, 4, 5]) await den.queueDesk.queueIssue("a", n, undefined);
  await den.queueDesk.queueIssue("b", 9, undefined);
  const shape = (issues: WorkingIssue[]) => issues.map(({ repo, issue, title, owner, working, closed_at, pulls }) => [repo, issue, title, owner.id, working.length, closed_at === null ? null : "closed", pulls.map((pull) => `${pull.number} ${pull.state}`)]);
  expect(shape((await den.issueDesk.workingIssues()).issues)).toEqual([["a", 1, "issue 1", "a", 1, null, []]]);

  // 受け持ちのあった #2・#3 が閉じ、続いて #4（PR #85 をマージ）と b#9 が閉じる
  fakeGh({ "o/a": [merged] }, { "o/a": issuesA([2, 3]), "o/b": [b9()] });
  await den.githubDesk.pollWork();
  fakeGh({ "o/a": [merged] }, { "o/a": issuesA([2, 3, 4]), "o/b": [b9("CLOSED")] });
  await den.githubDesk.pollWork();
  const { issues } = await den.issueDesk.workingIssues();
  expect(shape(issues)).toEqual([
    ["a", 1, "issue 1", "a", 1, null, []],
    ["b", 9, "issue 9", "b", 0, "closed", []],
    ["a", 4, "issue 4", "a", 0, "closed", ["85 merged"]],
    ["a", 3, "issue 3", "a", 0, "closed", []],
  ]);
  // 閉じた時刻の新しい順（同じ時刻なら番号の大きい順）
  expect(issues[1]!.closed_at!).toBeGreaterThanOrEqual(issues[2]!.closed_at!);
  expect(await callTool(den, "panel", "list_working_issues", {})).toEqual({ issues });
  // ドロワーの「対応中 n」には数えない
  expect((await den.eventDesk.homeVersions()).working).toBe(1);

  // PR #85 が直近の閉じた PR（リポジトリごと 3 件）から外れても、閉じたときに残した PR で「マージ」を出す
  const later = (number: number) => ({ ...pr(number, "CLOSED"), closedAt: `2026-11-07T0${number - 85}:00:00Z`, updatedAt: `2026-11-07T0${number - 85}:00:00Z` });
  fakeGh({ "o/a": [later(86), later(87), later(88)] }, { "o/a": issuesA([2, 3, 4]), "o/b": [b9("CLOSED")] });
  await den.githubDesk.pollWork();
  expect((await den.issueDesk.work("a")).closed_pulls.map((pull) => pull.number)).not.toContain(85);
  expect((await den.issueDesk.workingIssues()).issues.find((issue) => issue.issue === 4)!.pulls).toMatchObject([{ number: 85, state: "merged", url: "https://github.com/o/a/pull/85" }]);

  // 開き直した issue（持っている結果で open）は除き、その次に閉じたものを出す
  fakeGh({ "o/a": [merged] }, { "o/a": issuesA([2, 4]), "o/b": [b9("CLOSED")] });
  await den.githubDesk.pollWork();
  expect(shape((await den.issueDesk.workingIssues()).issues).map((row) => `${row[0]}#${row[1]}`)).toEqual(["a#1", "b#9", "a#4", "a#2"]);
  // また受け持たれた issue は対応中かキューにあって、閉じた issue には出さない
  await den.queueDesk.queueIssue("a", 3, undefined);
  fakeGh({ "o/a": [merged] }, { "o/a": issuesA([2, 3, 4]), "o/b": [b9("CLOSED")] });
  await den.githubDesk.pollWork();
  // 閉じ直した #3 は、新しく閉じたものとして一番前に
  expect(shape((await den.issueDesk.workingIssues()).issues).map((row) => `${row[0]}#${row[1]}`)).toEqual(["a#1", "a#3", "b#9", "a#4"]);
});

test("list_working_issues の直近に閉じた issue は GitHub の閉じた理由を持ち、持っている結果から外れても閉じたときに残した理由を返す", async () => {
  const node = (n: number, state = "OPEN", stateReason: string | null = null) => ({ ...issueNode(n, state), stateReason });
  fakeGh({}, { "o/a": [node(1), node(2), node(3), node(4)] });
  const den = await manager([repo("a")]);
  await den.powerDesk.turnOn("a");
  await den.githubDesk.pollWork();
  for (const n of [1, 2, 3, 4]) await den.issueDesk.acceptIssue("a", n);
  await den.queueDesk.setActive("a", 1, true);
  for (const n of [2, 3, 4]) await den.queueDesk.queueIssue("a", n, undefined);
  // #2 は完了、#3 は見送り、#4 は理由が分からない
  fakeGh({}, { "o/a": [node(1), node(2, "CLOSED", "COMPLETED"), node(3, "CLOSED", "NOT_PLANNED"), node(4, "CLOSED")] });
  await den.githubDesk.pollWork();
  const reasons = async () => (await den.issueDesk.workingIssues()).issues.map((issue) => [issue.issue, issue.state_reason]);
  expect(await reasons()).toEqual([[1, null], [4, null], [3, "not_planned"], [2, "completed"]]);
  // list_work の issue には出さない
  expect((await den.issueDesk.work("a")).issues.some((issue) => "state_reason" in issue)).toBe(false);
  // 閉じた issue が持っている結果から外れても、閉じたときに残した理由
  fakeGh({}, { "o/a": [node(1)] });
  await den.githubDesk.pollWork();
  expect(await reasons()).toEqual([[1, null], [4, null], [3, "not_planned"], [2, "completed"]]);
});

test("get_issue_log は、対応中・キュー・Ready・要検討・外から・閉じた issue と issue のない PR のどれでも、番号で引いて list_working_issues の 1 件と同じ形で返す（#1150）", async () => {
  const own = (number: number, state = "OPEN") => ({ ...pr(number, state), author: { login: "cognitom-bot" } });
  const open = [1, 2, 3, 4, 5].map((n) => issueNode(n));
  const pulls = [closing(21, [1]), { ...closing(22, [2]), isCrossRepository: true }, own(30), { ...own(31, "MERGED"), closedAt: "2026-11-06T01:00:00Z" }];
  fakeGh({ "o/a": pulls }, { "o/a": [...open, issueNode(6)] });
  const den = await manager([repo("a")]);
  await den.powerDesk.turnOn("a");
  await den.githubDesk.pollWork();
  for (const n of [1, 2, 3, 4, 6]) await den.issueDesk.acceptIssue("a", n);
  await den.issueDesk.setLater("a", 4, true);
  await den.queueDesk.queueIssue("a", 6, undefined);
  await den.queueDesk.queueIssue("a", 2, undefined);
  await den.queueDesk.setActive("a", 1, true);
  await den.questionDesk.askQuestion("a", "#3 はどちらにしますか", ["A", "B"], undefined, undefined);
  for (const n of [3, 5]) await den.questionDesk.recordFindings("a", n, undefined, undefined, [{ source: "skill", summary: `#${n} の指摘` }]);
  for (const n of [4, 5, 30, 31]) h.events!.add("a", { at: h.clock, kind: "talk", text: "x", tags: ["talk"], direction: "received", msg_hash: `h${n}`, body: `#${n} の件` });
  fakeGh({ "o/a": pulls }, { "o/a": [...open, { ...issueNode(6, "CLOSED"), stateReason: "COMPLETED", closedAt: "2026-11-06T04:00:00Z" }] });
  await den.githubDesk.pollWork();
  await closedIdle(den);

  // 対応中は、ホームの 1 件とそのまま同じ
  const home = (await den.issueDesk.workingIssues()).issues;
  expect(await den.issueDesk.issueLog("a", 1)).toEqual(home.find((item) => item.issue === 1)!);
  const a = { id: "a", name: "表示A" };
  const shape = async (n: number) => {
    const item = await den.issueDesk.issueLog("a", n);
    return {
      kind: item.kind,
      title: item.title,
      owner: item.owner,
      closed: item.closed_at,
      state: item.pull_state ?? item.state_reason,
      pulls: item.pulls.map((pull) => pull.number),
      talks: item.events.flatMap((event) => (event.kind === "talk" ? [event.body] : [])),
      questions: item.questions.length,
      findings: item.findings.length,
    };
  };
  const base = { kind: "issue", owner: null, closed: null, state: null, pulls: [], talks: [], questions: 0, findings: 0 };
  expect(await shape(2)).toEqual({ ...base, title: "issue 2", owner: a, pulls: [22] } as never);
  expect(await shape(3)).toEqual({ ...base, title: "issue 3", questions: 1, findings: 1 } as never);
  expect(await shape(4)).toEqual({ ...base, title: "issue 4", talks: ["#4 の件"] } as never);
  expect(await shape(5)).toEqual({ ...base, title: "issue 5", talks: ["#5 の件"], findings: 1 } as never);
  expect(await shape(6)).toEqual({ ...base, title: "issue 6", owner: a, closed: Date.parse("2026-11-06T04:00:00Z"), state: "completed" } as never);
  // issue のない PR は、キューに入れていなくても PR 自身に結ぶ
  expect(await shape(30)).toEqual({ ...base, kind: "pull", title: "PR 30", state: "open", talks: ["#30 の件"] } as never);
  expect(await shape(31)).toEqual({ ...base, kind: "pull", title: "PR 31", closed: Date.parse("2026-11-06T01:00:00Z"), state: "merged", talks: ["#31 の件"] } as never);

  // ブランチの記録を結ばない fork の PR は branch を持たない（#1212）
  const branches = async (n: number) => (await den.issueDesk.issueLog("a", n)).pulls.map((pull) => pull.branch);
  expect([await branches(1), await branches(2)]).toEqual([["fix/21"], [undefined]]);

  // オフラインの人格の対応中も返す。短縮名のほか owner/repo でも引ける
  await den.powerDesk.turnOff("a");
  expect((await den.issueDesk.issueLog("o/a", 1)).working.map((row) => row.id)).toEqual(["a"]);
  expect(await code(den.issueDesk.issueLog("a", 99))).toBe("not_found");
  expect(await code(den.issueDesk.issueLog("nope", 1))).toBe("not_found");
  expect(await code(den.issueDesk.issueLog("a", 0))).toBe("invalid");
});

test("get_issue_log は、持っている結果から外れた閉じた issue も den.db から引き、閉じた PR を closes から探して、その PR の記録も結ぶ（#1150）", async () => {
  const at = (day: number) => ({ closedAt: `2026-11-0${day}T00:00:00Z`, updatedAt: `2026-11-0${day}T00:00:00Z` });
  const sized = { changedFiles: 1, files: { nodes: [{ path: "src/a.ts", additions: 3, deletions: 1 }] } };
  const merged = { ...closing(85, [7], "MERGED"), ...at(1), ...sized, headRefName: "feature-x" };
  // 同じブランチで後から出し直した PR。#7 を閉じない
  const reused = { ...closing(89, [8], "MERGED"), createdAt: "2026-11-05T12:00:00Z", ...at(6), headRefName: "feature-x" };
  const later = [86, 87, 88].map((number) => ({ ...pr(number, "CLOSED"), ...at(number - 79) }));
  fakeGh({ "o/a": [merged, reused, ...later] }, { "o/a": [{ ...issueNode(7, "CLOSED"), stateReason: "NOT_PLANNED", ...at(2) }] });
  const first = await manager([repo("a")]);
  await first.powerDesk.turnOn("a");
  await first.githubDesk.pollWork();
  await closedIdle(first);
  const talk = (body: string, rest: object = {}) => h.events!.add("a", { at: Date.parse("2026-10-31T00:00:00Z"), kind: "talk", text: "x", tags: ["talk"], direction: "received", msg_hash: body, body, ...rest });
  talk("PR #85 を見てください");
  talk("ブランチの記録", { branch: "feature-x" });
  talk("出し直した後の記録", { branch: "feature-x", at: Date.parse("2026-11-05T13:00:00Z") });

  // 起動し直した直後は、メモリに持っている結果がない
  const den = await manager([repo("a")]);
  const item = await den.issueDesk.issueLog("a", 7);
  expect(item).toMatchObject({ issue: 7, kind: "issue", title: "issue 7", owner: null, working: [], closed_at: Date.parse("2026-11-02T00:00:00Z"), state_reason: "not_planned" });
  expect(item.pulls).toMatchObject([{ number: 85, state: "merged", url: "https://github.com/o/a/pull/85", branch: "feature-x", diff: { added: 3, removed: 1 } }]);
  // PR を番号で引いたときは、項目が自身のブランチを持つ（#1212）
  expect(await den.issueDesk.issueLog("a", 85)).toMatchObject({ kind: "pull", branch: "feature-x", pulls: [] });
  expect(item.events.map((event) => event.body)).toEqual(["ブランチの記録", "PR #85 を見てください"]);
});

test("get_issue_log の記録は before と limit でさかのぼって読める。番号が同じ別のものの記録が続いても止まらない（#1150）", async () => {
  fakeGh({ "o/a": [closing(85, [7])] }, { "o/a": [issueNode(7), issueNode(8)] });
  const den = await manager([repo("a"), repo("b")]);
  await den.powerDesk.turnOn("a");
  await den.githubDesk.pollWork();
  const add = (text: string, url: string) => h.events!.add("a", { at: h.clock, kind: "github", text, tags: ["github"], url }).seq;
  const linked = Array.from({ length: 30 }, (_, i) => add(`古い ${i}`, "https://github.com/o/a/issues/7"));
  // 番号 7 の PR は持っていないので、#7 の記録の候補になるが結ばない
  for (let i = 0; i < 200; i++) add("候補", "https://github.com/o/a/pull/7");
  linked.push(add("新しい", "https://github.com/o/a/pull/85"));
  const want = linked.reverse();
  const seqs = (item: { events: Array<{ seq: number }> }) => item.events.map((event) => event.seq);
  const first = await den.issueDesk.issueLog("a", 7);
  expect([seqs(first), first.events_more]).toEqual([want.slice(0, 20), true]);
  const rest = (await callTool(den, "panel", "get_issue_log", { repo: "a", issue: 7, before: want[19], limit: 11 })) as typeof first;
  expect([seqs(rest), rest.events_more]).toEqual([want.slice(20), false]);
});

test("list_working_issues の結んだ記録は、人格どうしのメッセージをメッセージの記録で 1 通 1 件にする", async () => {
  await Bun.write(
    join(h.dir, "personas.json"),
    JSON.stringify([{ id: "a--x1y2z", repo: "a", role: "調査係", group: null, origin: { from: "a", at: 1 }, offByHand: false, sessionId: null, jobId: null, edited: [] }]),
  );
  fakeGh({}, { "o/a": [issueNode(7)] });
  const den = await manager([repo("a")]);
  await den.powerDesk.turnOn("a"); // 対応中に出るのはオンラインの人格の issue だけ
  await den.githubDesk.pollWork();
  await den.issueDesk.acceptIssue("a", 7);
  await den.queueDesk.setActive("a", 7, true);
  const url = "https://github.com/o/a/issues/7";
  const talk = (persona: string, direction: string, peer: string | undefined, hash: string) =>
    h.events!.add(persona, { at: h.clock, kind: "talk", text: "x", tags: ["talk"], url: null, direction, ...(peer ? { peer } : {}), msg_hash: hash, body: `${url} の件` }).message!;
  const sent = talk("a", "sent", "a--x1y2z", "h1");
  expect(talk("a--x1y2z", "received", "a", "h1")).toBe(sent);
  // den の外から届いたものも 1 件
  const outside = talk("a--x1y2z", "received", undefined, "h2");
  const seqs = (await den.issueDesk.workingIssues()).issues[0]!.events.filter((event) => event.kind === "talk").map((event) => event.seq);
  expect(seqs).toEqual([outside, sent]);
});

test("担当が PR を出して人格に知らせたら、5 分を待たずに問い合わせ直し、コンソールのイシューの行に PR が出る", async () => {
  fakeGh({}, { "o/a": [issueNode(7)] });
  const den = await manager([repo("a"), repo("b")]);
  await den.powerDesk.turnOn("a");
  await den.githubDesk.pollWork();
  expect((await den.issueDesk.work("a")).pulls).toEqual([]);
  // 担当のセッション（den のフックがない）で #7 を閉じる PR #85 を出し、人格に知らせた
  fakeGh({ "o/a": [{ ...pr(85, "OPEN"), closingIssuesReferences: { nodes: [{ number: 7, url: "https://github.com/o/a/issues/7", repository: { name: "a", owner: { login: "o" } } }] } }] }, { "o/a": [issueNode(7)] });
  await append("a", "000000a0-session", fresh(queued("#7 - 担当", "bridge:session_w7", "#7 の PR を出しました。https://github.com/o/a/pull/85", h.clock)));
  await den.tick();
  expect(polled()).toEqual(["issue list o/a", "pr list o/a"]);
  expect((await den.issueDesk.work("a")).pulls.map(({ number, closes }) => ({ number, closes: closes.map((row) => row.number) }))).toEqual([{ number: 85, closes: [7] }]);
  // `#<番号>` だけなら人格のリポジトリ、ほかのリポジトリの PR の URL ならそのリポジトリ。PR のない本文では問い合わせない
  h.ghCalls = [];
  await append(
    "a",
    "000000a0-session",
    fresh(queued("💻 b", "bridge:session_b", "PR #3 を見てください", h.clock)),
    fresh(queued("💻 b", "bridge:session_b", "https://github.com/O/B/pull/4 を出しました", h.clock)),
    fresh(queued("💻 b", "bridge:session_b", "&#1 のメモ https://github.com/o/b/issues/5#issuecomment-1", h.clock)),
  );
  await den.tick();
  expect(polled()).toEqual(["issue list o/a", "issue list o/b", "pr list o/a", "pr list o/b"]);
  // `&#1`・`/#1`・`##1` と、URL の後ろの `#…` では問い合わせない
  h.ghCalls = [];
  await append("a", "000000a0-session", fresh(queued("💻 b", "bridge:session_b", "&#1 a/#1 ##1 のメモ https://github.com/o/b/issues/5#7", h.clock)));
  await den.tick();
  expect(polled()).toEqual([]);
  // `PR#85` も検出する。空白なしで URL に続く日本語の後の `#<番号>` も検出する
  for (const body of ["PR#85 を出しました", "https://github.com/o/b/issues/5、#7 も見て"]) {
    h.ghCalls = [];
    await append("a", "000000a0-session", fresh(queued("💻 b", "bridge:session_b", body, h.clock)));
    await den.tick();
    expect(polled()).toEqual(["issue list o/a", "pr list o/a"]);
  }
});

test("record_findings で PR のある回の指摘を記録したら、そのリポジトリを問い合わせ直す。続けて頼まれたら 1 回にまとめる", async () => {
  const den = await manager([repo("a"), repo("b")]);
  h.ghCalls = [];
  const gates: Array<() => void> = [];
  h.gh = async (args) => {
    h.ghCalls.push(args);
    await new Promise<void>((resolve) => gates.push(resolve));
    return { code: 0, stdout: graphqlReply(graphqlOf(args).kind, []), stderr: "" };
  };
  const findings = [{ source: "user", summary: "説明が長い" }];
  // PR のない回では問い合わせない
  await den.questionDesk.recordFindings("a", 8, undefined, undefined, findings);
  await settle();
  expect(polled()).toEqual([]);
  await den.questionDesk.recordFindings("a", 9, undefined, 85, findings);
  await settle();
  expect(polled()).toEqual(["issue list o/a", "pr list o/a"]);
  await den.questionDesk.recordFindings("o/a", 9, undefined, 85, findings);
  await den.questionDesk.recordFindings("a", 9, undefined, 85, findings);
  for (const open of gates.splice(0)) open();
  await settle();
  // 走っている間に頼まれた 2 つは 1 回にまとまる
  expect(h.ghCalls).toHaveLength(4);
  for (const open of gates.splice(0)) open();
  await settle();
  expect(h.ghCalls).toHaveLength(4);
});

test("同じリポジトリの問い合わせは 1 つずつ走らせ、走っている間に頼まれた分は次の 1 回にまとめる", async () => {
  const den = await manager([repo("a")]);
  await den.powerDesk.turnOn("a");
  h.ghCalls = [];
  const gates: Array<() => void> = [];
  h.gh = async (args) => {
    h.ghCalls.push(args);
    await new Promise<void>((resolve) => gates.push(resolve));
    return { code: 0, stdout: graphqlReply(graphqlOf(args).kind, []), stderr: "" };
  };
  await den.githubDesk.workRefresh("000000a0-session", "gh pr create --fill", "/p/a");
  await settle();
  expect(polled()).toEqual(["issue list o/a", "pr list o/a"]);
  await den.githubDesk.workRefresh("000000a0-session", "gh pr edit 1 --add-label x", "/p/a");
  await den.githubDesk.workRefresh("000000a0-session", "gh issue close 2", "/p/a");
  const tick = den.githubDesk.pollWork();
  await settle();
  // 走っている間は次を始めない
  expect(h.ghCalls).toHaveLength(2);
  for (const open of gates.splice(0)) open();
  await settle();
  expect(h.ghCalls).toHaveLength(4);
  for (const open of gates.splice(0)) open();
  await tick;
  await settle();
  // 走っている間に頼まれた 3 つ（フックの 2 つと 5 分ごとの見回り）は 1 回にまとまる
  expect(h.ghCalls).toHaveLength(4);
});

test("list_personas の daemon に、リポジトリごとの issue と PR のリビジョン（work_rev）を返す。問い合わせて結果が変わるたびに増える", async () => {
  fakeGh({ "o/a": [pr(3, "OPEN")] });
  const den = await manager([repo("a"), repo("b")]);
  expect((await den.daemon()).work_rev).toEqual({ a: 0, b: 0 });
  await den.powerDesk.turnOn("a");
  await den.githubDesk.pollWork();
  // オフラインの b も、最初の 1 回は取る
  expect((await den.daemon()).work_rev).toEqual({ a: 1, b: 1 });
  // 変わらなければ増やさない
  await den.githubDesk.pollWork();
  expect((await den.daemon()).work_rev).toEqual({ a: 1, b: 1 });
  fakeGh({ "o/a": [pr(3, "OPEN")] }, { "o/a": [issue(9, "OPEN")] });
  await den.githubDesk.pollWork();
  expect((await den.daemon()).work_rev.a).toBe(2);
  // 失敗したら前の結果を持ち続けるので、増やさない
  h.gh = async () => ({ code: 1, stdout: "", stderr: "HTTP 502" });
  await den.githubDesk.pollWork();
  expect((await den.daemon()).work_rev.a).toBe(2);
});

// 変化の通知とリビジョン（コンソールへの送り出しが使う repoVersions と subscribe）

/** 変化を待っている数（購読しているコンソールへの送り出しを含む）。 */
const waitingOf = (den: Manager) => stateOf(den).core.changes.waiting;

test("repoVersions はリポジトリの今のリビジョンを返す。since と 1 つでも違えば待たない。いないリポジトリは not_found", async () => {
  const den = await manager([repo("a"), repo("b")]);
  await den.powerDesk.turnOn("a");
  const now = await waitChanges(den, "a", undefined, 5_000);
  expect(now).toEqual({ started: (await den.daemon()).started_at, personas: expect.any(Number), events: expect.any(Number), work: 0, event_edits: 0 });
  expect(now.events).toBeGreaterThan(0);
  const started = Date.now();
  expect(await waitChanges(den, "a", { ...now, events: now.events - 1 }, 5_000)).toEqual(now);
  expect(await waitChanges(den, "o/a", { ...now, work: 9 }, 5_000)).toEqual(now);
  // den を起動し直した（起動時刻が違う）
  expect(await waitChanges(den, "a", { ...now, started: now.started - 1 }, 5_000)).toEqual(now);
  // 待つ上限（5 秒）まで待たない。並列で走らせても収まるよう、上限の半分と比べる（このファイルのほかのテストも同じ）
  expect(Date.now() - started).toBeLessThan(2_500);
  expect(await code(waitChanges(den, "nope", now, 5_000))).toBe("not_found");
});

test("panelHead は、den を起動した時刻と、人格の一覧の今のリビジョンを返す", async () => {
  const den = await manager([repo("a")]);
  await den.powerDesk.turnOn("a");
  expect(den.panelHead()).toEqual({ started: (await den.daemon()).started_at, personas: (await den.eventDesk.repoVersions("a")).versions.personas });
});

test("変化がなければリビジョンは変わらず、購読を止めたら待っている側から外れる", async () => {
  const den = await manager([repo("a")]);
  await den.powerDesk.turnOn("a");
  const now = await waitChanges(den, "a");
  const started = Date.now();
  expect(await waitChanges(den, "a", now, 150)).toEqual(now);
  expect(Date.now() - started).toBeGreaterThanOrEqual(140);
  expect(waitingOf(den)).toBe(0);
});

test("購読している間は待っている側に数え、途中で止めても外れる", async () => {
  const den = await manager([repo("a")]);
  await den.powerDesk.turnOn("a");
  const now = await waitChanges(den, "a");
  const controller = new AbortController();
  const started = Date.now();
  const waiting = waitChanges(den, "a", now, 5_000, controller.signal);
  await settle();
  expect(waitingOf(den)).toBe(1);
  controller.abort();
  expect(await waiting).toEqual(now);
  expect(Date.now() - started).toBeLessThan(2_500);
  expect(waitingOf(den)).toBe(0);
});

test("記録・人格の一覧・issue と PR・会話の行が変わったら、購読している側をすぐ呼び戻し、リビジョンが進む", async () => {
  fakeGh({ "o/a": [pr(3, "OPEN")] });
  const den = await manager([repo("a"), repo("b")]);
  await den.powerDesk.turnOn("a");
  const now = await waitChanges(den, "a");

  // マージ権（記録と一覧）
  let started = Date.now();
  let waiting = waitChanges(den, "a", now, 5_000);
  await settle();
  await den.mergeDesk.setMerge("a", "issues", [9]);
  await settle();
  const merged = await waitChanges(den, "a");
  expect(merged.events).toBeGreaterThan(now.events);
  expect(merged.personas).toBeGreaterThan(now.personas);
  expect(await waiting).not.toEqual(now);
  expect(Date.now() - started).toBeLessThan(2_500);

  // issue と PR
  started = Date.now();
  waiting = waitChanges(den, "a", merged, 5_000);
  await settle();
  await den.githubDesk.pollWork();
  expect((await waiting).work).toBe(merged.work + 1);
  expect(Date.now() - started).toBeLessThan(2_500);

  // 宛先がその人格のメッセージ（b が送ったもの）を足したら、その人格の記録のリビジョンも進む
  const before = await waitChanges(den, "a");
  h.events!.add("b", { at: 1, kind: "talk", text: "a に送った", tags: ["talk"], url: null, direction: "sent", peer: "a", msg_hash: "h1", body: "本文" });
  const talked = await waitChanges(den, "a");
  expect(talked.events).toBeGreaterThan(before.events);
});

test("人格の一覧のリビジョンは、ロックの中の操作が終わるたびに増やす。失敗した操作でも増やす。読むだけでは増やさない", async () => {
  const den = await manager([repo("a")]);
  const version = async () => (await waitChanges(den, "a")).personas;
  let before = await version();
  await den.powerDesk.turnOn("a");
  expect(await version()).toBe(before + 1);
  before = await version();
  await den.mergeDesk.setMerge("a", "issues", [9]);
  expect(await version()).toBe(before + 1);
  // 失敗した操作（知らない値）
  before = await version();
  expect(await code(den.mergeDesk.setMerge("a", "bad", undefined))).toBe("invalid");
  expect(await version()).toBe(before + 1);
  // 読むだけ
  before = await version();
  await den.personaDesk.list();
  await den.eventDesk.get("a");
  await den.githubDesk.pollWork();
  expect(await version()).toBe(before);
  // list_personas と get_persona もリビジョンを返す
  const daemon = await den.daemon();
  expect(daemon.versions).toEqual({ personas: before });
  const detail = await den.eventDesk.get("a");
  expect(detail.versions).toEqual({ events: detail.events_range.newest!, event_edits: 0 });
});

test("人格の一覧のリビジョンは、見回りで人格の状態が前の見回りと変わったときだけ増やす。最終活動では増やさない", async () => {
  const den = await manager([repo("a")], 10, 0); // 自動ではオンにしない
  await den.powerDesk.turnOn("a");
  await Bun.write(join(h.dir, "logs", "a.log"), `${new Date(2_000_000).toISOString()} Heartbeat sent\n`);
  await den.personaDesk.list(); // 接続した
  const stop = await watching(den, "a");
  const tick = async () => {
    await settle(); // 待っている呼び出しが呼び直すのを待つ
    await den.tick();
  };
  await tick(); // 初めての見回りは覚えるだけ
  const before = (await waitChanges(den, "a")).personas;
  // 最終活動だけが変わる
  await active("a", "000000a0-session", 100);
  await tick();
  await active("a", "000000a0-session", 200);
  await tick();
  expect((await waitChanges(den, "a")).personas).toBe(before);
  // 自分で止まった（オンライン → オフライン）
  h.jobs[0]!.pid = null;
  await tick();
  const stopped = (await waitChanges(den, "a")).personas;
  expect(stopped).toBe(before + 1);
  await tick();
  expect((await waitChanges(den, "a")).personas).toBe(stopped);
  // 接続が切れた（オフライン → エラー）
  h.jobs[0]!.pid = 999;
  await Bun.write(join(h.dir, "logs", "a.log"), "x Heartbeat failed\nx Heartbeat failed\nx Heartbeat failed\n");
  await tick();
  expect((await waitChanges(den, "a")).personas).toBe(stopped + 1);
  // 待っている呼び出しがなければ、見回りは一覧のハッシュを作らず、前の基準を残す
  stop();
  await settle();
  h.jobs[0]!.pid = null;
  await den.tick();
  expect((await waitChanges(den, "a")).personas).toBe(stopped + 1);
  // 待ち始めた後の見回りで、残った基準と比べる（待っていない間の変化を逃さない）
  const again = await watching(den, "a");
  await tick();
  expect((await waitChanges(den, "a")).personas).toBe(stopped + 2);
  again();
});

test("見回りは、ほかが変わらないまま人格のソケットだけが現れても、一覧のリビジョンを増やす", async () => {
  const den = await manager([repo("a")], 10, 0);
  await den.powerDesk.turnOn("a");
  await Bun.write(join(h.dir, "logs", "a.log"), `${new Date(2_000_000).toISOString()} Heartbeat sent\n`);
  await den.personaDesk.list();
  const stop = await watching(den, "a");
  const tick = async () => {
    await settle();
    await den.tick();
  };
  await tick();
  const before = (await waitChanges(den, "a")).personas;
  await tick();
  expect((await waitChanges(den, "a")).personas).toBe(before);
  h.socketPids.add(h.jobs[0]!.pid!);
  await tick();
  expect((await waitChanges(den, "a")).personas).toBe(before + 1);
  stop();
});

test("見回りの一覧のハッシュは、マージ権を戻した後に作る。同じ見回りの変化で、次の見回りに重ねて増やさない", async () => {
  const den = await manager([repo("a")], 10, 0);
  await den.powerDesk.turnOn("a");
  await Bun.write(join(h.dir, "logs", "a.log"), `${new Date(2_000_000).toISOString()} Heartbeat sent\n`);
  await den.personaDesk.list();
  await den.mergeDesk.setMerge("a", "all", undefined);
  const stop = await watching(den, "a");
  const tick = async () => {
    await settle();
    await den.tick();
  };
  await tick();
  const before = (await waitChanges(den, "a")).personas;
  // 自分で止まった: 状態が変わり、「すべて」のマージ権も戻る
  h.jobs[0]!.pid = null;
  await tick();
  expect((await waitChanges(den, "a")).personas).toBe(before + 1);
  await tick();
  expect((await waitChanges(den, "a")).personas).toBe(before + 1);
  stop();
});

test("起動を待つ処理は、起動の後のハートビートがなければ claude agents を呼ばない", async () => {
  const den = await manager([repo("a")]);
  await den.powerDesk.turnOn("a");
  const now = await waitChanges(den, "a");
  const from = h.agentsCalls;
  const waiting = waitChanges(den, "a", now, 3_500);
  await waiting;
  expect(h.agentsCalls).toBe(from);
});

test("見回りで起動の終わりを見つけて一覧のリビジョンを増やしたら、同じ見回りのハッシュの比べで重ねて増やさない", async () => {
  const den = await manager([repo("a")], 10, 0);
  await den.powerDesk.turnOn("a");
  const stop = await watching(den, "a");
  await den.tick(); // 接続中のまま覚える
  const before = (await waitChanges(den, "a")).personas;
  await Bun.write(join(h.dir, "logs", "a.log"), `${new Date(2_000_000).toISOString()} Heartbeat sent\n`);
  await settle();
  await den.tick();
  expect((await waitChanges(den, "a")).personas).toBe(before + 1);
  stop();
});

test("見回りで自動でオンにしに行ったら、オンにできなくても一覧のリビジョンを増やす", async () => {
  const den = await manager([repo("a")]);
  await den.powerDesk.turnOn("a");
  await active("a", "000000a0-session", 100);
  await Bun.write(join(h.dir, "logs", "a.log"), `${new Date(2_000_000).toISOString()} Heartbeat sent\n`);
  await den.personaDesk.list(); // 接続した
  const stop = await watching(den, "a");
  await den.tick();
  const before = (await waitChanges(den, "a")).personas;
  h.jobs[0]!.pid = null;
  h.startFailure = "起動できません";
  h.resumeOutput = () => "";
  await settle();
  await den.tick(); // 落ちたのを初めて見た見回りは、立て直しを待ってオンにしに行かない（状態の変化で増える）
  expect((await waitChanges(den, "a")).personas).toBe(before + 1);
  h.clock += 20_000;
  await settle();
  await den.tick();
  expect((await den.eventDesk.get("a")).events.map((event) => event.text).some((text) => text.startsWith("自動でオンにできなかった: "))).toBe(true);
  // オンにしに行ったことで増える
  expect((await waitChanges(den, "a")).personas).toBe(before + 2);
  // 次の見回り（オンにし直すのは間をおいてから）でも、この見回りの変化を重ねて数えない
  await settle();
  await den.tick();
  expect((await waitChanges(den, "a")).personas).toBe(before + 2);
  stop();
});

test("接続中の人格がオンラインになったら、見回りを待たずに一覧のリビジョンを増やす（待っているコンソールがあれば、起動を待つ処理が見つける）", async () => {
  const den = await manager([repo("a")]);
  await den.powerDesk.turnOn("a");
  expect((await den.eventDesk.get("a")).state).toBe("starting");
  const now = await waitChanges(den, "a");
  const started = Date.now();
  const waiting = waitChanges(den, "a", now, 8_000);
  await settle();
  await Bun.write(join(h.dir, "logs", "a.log"), `${new Date(2_000_000).toISOString()} Heartbeat sent\n`);
  const next = await waiting;
  expect(next.personas).toBe(now.personas + 1);
  expect(Date.now() - started).toBeLessThan(5_000);
  expect((await den.eventDesk.get("a")).state).toBe("online");
  // 見つけた後は重ねて増やさない
  expect((await waitChanges(den, "a")).personas).toBe(next.personas);
}, 10_000);

test("接続中の人格がオンラインになったことは、list_personas や get_persona で見つけたときにも一覧のリビジョンを増やす", async () => {
  const den = await manager([repo("a")]);
  await den.powerDesk.turnOn("a");
  const before = (await waitChanges(den, "a")).personas;
  await Bun.write(join(h.dir, "logs", "a.log"), `${new Date(2_000_000).toISOString()} Heartbeat sent\n`);
  expect((await den.personaDesk.list())[0]!.state).toBe("online");
  expect((await waitChanges(den, "a")).personas).toBe(before + 1);
});

test("要約を 1 つ書くたびに、送り主と宛先の書き換えのリビジョンを上げて変化を知らせる", async () => {
  const den = await manager([repo("a"), repo("b")]);
  h.events!.add("a", { at: 1, kind: "talk", text: "b に送った", tags: ["talk"], url: null, direction: "sent", peer: "b", msg_hash: "h1", body: "本文" });
  h.messages!.sync();
  const before = await waitChanges(den, "a");
  const waiting = waitChanges(den, "a", before, 5_000);
  await settle();
  await h.messages!.digestPending();
  expect((await waiting).event_edits).toBe(before.event_edits + 1);
  expect((await waitChanges(den, "b")).event_edits).toBe(before.event_edits + 1);
});
