// manager のテスト: マージ権の付け外し・request_review・質問と承認。下ごしらえは manager-harness.ts。
import { expect, spyOn, test } from "bun:test";
import { Database } from "bun:sqlite";
import { appendFile, unlink } from "node:fs/promises";
import { join } from "node:path";
import { type IssueListItem, Manager, reviewText } from "../src/manager.ts";
import { hasIssueRight, hasMergeRight, type MergeRight, sameMerge } from "../src/merge.ts";
import { Store } from "../src/store.ts";
import { SUPPORT_ID } from "../src/support.ts";
import { callTool } from "../src/tools.ts";
import { append, askedOyasumi, bash, bashResult, closing, code, fakeGh, h, issue, issueLookup, issueNode, madeNode, manager, mergeEventsOf, noticeText, online, pr, profileDir, repo, settle, statusOf, useManagerHarness, waitChanges, watching } from "./manager-harness.ts";

useManagerHarness();

const heartbeatAt = (id: string, at: number) => appendFile(join(h.dir, "logs", `${id}.log`), `${new Date(at).toISOString()} Heartbeat sent\n`);

test("ひと眠りの最中は、前のセッションのハートビートで起動の終わりとみなさない。替えた後のハートビートで終わる", async () => {
  const den = await manager([repo("a")]);
  await den.turnOn("a");
  await heartbeatAt("a", h.clock);
  expect((await den.get("a")).state).toBe("online");
  const states: string[] = [];
  h.startHook = async () => {
    // 前のセッションが、ひと眠りを始めた後にハートビートを書く
    await heartbeatAt("a", h.clock);
    states.push((await den.list())[0]!.state);
    h.startHook = null;
  };
  await askedOyasumi(den, "a", "引き継ぎ");
  expect(states).toEqual(["starting"]);
  // 前のセッションのハートビートしかないので、まだ接続中
  expect((await den.get("a")).state).toBe("starting");
  await heartbeatAt("a", h.clock + 10);
  expect((await den.get("a")).state).toBe("online");
});

test("ひと眠りの起動に失敗したら、接続中に残さない", async () => {
  const den = await manager([repo("a")]);
  await den.turnOn("a");
  await heartbeatAt("a", h.clock);
  expect((await den.get("a")).state).toBe("online");
  h.startFailure = "起動できません";
  expect(await code(askedOyasumi(den, "a", "引き継ぎ"))).toBe("claude_failed");
  expect((await den.get("a")).state).toBe("online");
});

test("ひと眠りで新しいセッションが見えないまま時間切れになったら、記録のバックグラウンドセッションとプロファイルを前のままにして保存し、起動したバックグラウンドセッションを止める", async () => {
  let group: string | null = null;
  const den = await manager(async () => [repo("a", group)]);
  await den.turnOn("a");
  const store = (den as unknown as { store: Store }).store;
  const before = { ...store.get("a")! };
  // リポジトリの既定のプロファイルを替える（ひと眠りで g に移ろうとする）
  group = "g";
  await Bun.write(join(profileDir("g"), ".claude.json"), "{}");
  // 次に起動するバックグラウンドセッションを `claude agents` に出さない
  const next = h.nextJob.toString(16).padStart(8, "0");
  h.hiddenJobs.add(next);
  await expect(askedOyasumi(den, "a", "引き継ぎ")).rejects.toThrow(`セッションが見つかりません: ${next}`);
  const after = store.get("a")!;
  expect([after.jobId, after.group, after.sessionId]).toEqual([before.jobId, before.group, before.sessionId]);
  // 保存した記録も前のまま
  const saved = new Store(join(h.dir, "personas.json"));
  await saved.load();
  expect([saved.get("a")!.jobId, saved.get("a")!.group, saved.get("a")!.sessionId]).toEqual([before.jobId, null, before.sessionId]);
  // 起動したバックグラウンドセッションは止め、前のバックグラウンドセッションは止めない
  expect(h.calls.filter((args) => args[0] === "stop")).toEqual([["stop", next]]);
  expect(h.jobs.find((job) => job.id === next)!.pid).toBeNull();
  expect(h.jobs.find((job) => job.id === before.jobId)!.pid).not.toBeNull();
  expect((den as unknown as { starting: Map<string, number> }).starting.has("a")).toBe(false);
  expect(await napFailures(den)).toEqual([[`ひと眠りの新しいセッションが見えないままタイムアウトした（起動したバックグラウンドセッション ${next} は停止した）`, ["den", "alert"]]]);
});

/** ひと眠りの新しいセッションを確かめられなかった記録の、文とタグ。 */
const napFailures = async (den: Manager) =>
  (await den.get("a")).events.filter((event) => event.text.startsWith("ひと眠りの新しいセッション")).map((event) => [event.text, event.tags]);

test("ひと眠りで時間切れのとき、起動したバックグラウンドセッションを止められなければ、止める手順（人格のプロファイルの claude stop）を記録に添える", async () => {
  const den = await manager([repo("a", "g")]);
  await Bun.write(join(profileDir("g"), ".claude.json"), "{}");
  await den.turnOn("a");
  const next = h.nextJob.toString(16).padStart(8, "0");
  h.hiddenJobs.add(next);
  h.stopFailure = "止められません";
  expect(await code(askedOyasumi(den, "a", "引き継ぎ"))).toBe("claude_failed");
  expect(h.calls.filter((args) => args[0] === "stop")).toEqual([["stop", next]]);
  expect(await napFailures(den)).toEqual([
    [`ひと眠りの新しいセッションが見えないままタイムアウトした（起動したバックグラウンドセッション ${next} を停止できなかった。CLAUDE_CONFIG_DIR=${profileDir("g")} claude stop ${next} で停止してください）`, ["den", "alert"]],
  ]);
});

test("ひと眠りで、時間切れでない理由（claude agents の失敗など）でセッションを確かめられなければ、起動したバックグラウンドセッションは止めずに、理由を記録に残して失敗を返す", async () => {
  const den = await manager([repo("a")]);
  await den.turnOn("a");
  const before = { ...(den as unknown as { store: Store }).store.get("a")! };
  const next = h.nextJob.toString(16).padStart(8, "0");
  // 起動を受けた後から `claude agents` が失敗する
  h.startHook = async () => {
    h.agentsFailure = "一時の失敗";
    h.startHook = null;
  };
  expect(await code(askedOyasumi(den, "a", "引き継ぎ"))).toBe("claude_failed");
  h.agentsFailure = null;
  expect(h.calls.filter((args) => args[0] === "stop")).toEqual([]);
  expect(h.jobs.find((job) => job.id === next)!.pid).not.toBeNull();
  const after = (den as unknown as { store: Store }).store.get("a")!;
  expect([after.jobId, after.sessionId]).toEqual([before.jobId, before.sessionId]);
  const failures = await napFailures(den);
  expect(failures).toHaveLength(1);
  expect(failures[0]![0]).toStartWith(`ひと眠りの新しいセッションを確かめられなかった（起動したバックグラウンドセッション ${next} は停止していない）: `);
  expect(failures[0]![0]).toContain("一時の失敗");
  expect(failures[0]![1]).toEqual(["den", "alert"]);
});

test("split の起動に失敗したら、記録のない id を接続中に残さない", async () => {
  const den = await manager([repo("a")]);
  h.startFailure = "起動できません";
  expect(await code(den.split("a", "担当", "", null))).toBe("claude_failed");
  expect((den as unknown as { starting: Map<string, number> }).starting.size).toBe(0);
});

test("見回りは、一覧の安定した項目（表示名・絵文字・自動復帰のフラグなど）が前の見回りと変われば一覧のリビジョンを増やす。オフラインの人格のハートビートは読まない", async () => {
  const repos = [repo("a"), repo("b")];
  const den = await manager(repos, 10, 0);
  await den.turnOn("a");
  await heartbeatAt("a", h.clock);
  await den.list();
  const stop = await watching(den, "a");
  const tick = async () => {
    await settle();
    await den.tick();
  };
  await tick();
  const version = async () => (await waitChanges(den, "a")).personas;
  let before = await version();
  await tick();
  expect(await version()).toBe(before);
  // 絵文字が変わる（repos.json を書き換えた）
  repos[0]!.emoji = "🦊";
  await tick();
  expect(await version()).toBe(before + 1);
  // オフラインの b のログが変わっても読まないので、増やさない
  before = await version();
  await appendFile(join(h.dir, "logs", "b.log"), "x Heartbeat failed\n");
  await tick();
  expect(await version()).toBe(before);
  stop();
});

test("オンにするときに再開・起動に失敗したら、接続中に残さない", async () => {
  const den = await manager([repo("a")]);
  h.startFailure = "起動できません";
  expect(await code(den.turnOn("a"))).toBe("claude_failed");
  expect((den as unknown as { starting: Map<string, number> }).starting.size).toBe(0);
  h.startFailure = null;
  await den.turnOn("a");
  await den.turnOff("a");
  h.startFailure = "起動できません";
  expect(await code(den.turnOn("a"))).toBe("claude_failed");
  expect((den as unknown as { starting: Map<string, number> }).starting.size).toBe(0);
});

// マージ権

test("set_merge でマージ権を付け外しし、変更後の merge を返す。一覧と詳細にも merge を返し、記録に残す", async () => {
  const den = await manager([repo("a")]);
  await den.turnOn("a");
  expect((await den.get("a")).merge).toMatchObject({ mode: "none", issues: [] });
  expect(await den.setMerge("a", "issues", [91, 90, 91])).toMatchObject({ mode: "issues", issues: [90, 91] });
  expect((await den.list())[0]!.merge).toMatchObject({ mode: "issues", issues: [90, 91] });
  expect((await den.get("a")).merge).toMatchObject({ mode: "issues", issues: [90, 91] });
  // 同じ値なら記録を重ねない
  await den.setMerge("a", "issues", [90, 91]);
  expect(await den.setMerge("o/a", "all", undefined)).toMatchObject({ mode: "all", issues: [] });
  expect(await den.setMerge("a", "none", [1])).toMatchObject({ mode: "none", issues: [] });
  expect(await mergeEventsOf(den, "a")).toEqual([
    { text: "マージ権を OFF", tags: ["den", "important"], url: null },
    { text: "マージ権を ON（すべて）", tags: ["den", "important"], url: null },
    { text: "マージ権を ON #91", tags: ["den", "important"], url: null },
    { text: "マージ権を ON #90", tags: ["den", "important"], url: null },
  ]);
});

test("list_merge_rights は、マージ権の種類と、許可リストの番号ごとに閉じる open な PR の番号を返す", async () => {
  fakeGh({ "o/a": [closing(1108, [1107]), closing(1110, [1109], "CLOSED"), Object.assign(pr(1111, "OPEN"), { author: { login: "cognitom-bot" } })] }, { "o/a": [issue(1107, "OPEN"), issue(1109, "OPEN")] });
  const den = await manager([repo("a")]);
  await den.turnOn("a");
  await den.pollWork();
  const pullsAt = (await den.listMergeRights("a")).pulls_at!;
  expect(typeof pullsAt).toBe("number");
  // マージ権がなければ、種類がなしで一覧は空
  expect(await callTool(den, "mcp", "list_merge_rights", { id: "a" })).toEqual({ id: "a", mode: "none", pulls_at: pullsAt, items: [] });
  await den.setMerge("a", "issues", [1107]);
  const listed = (await callTool(den, "mcp", "list_merge_rights", { id: "a" })) as Awaited<ReturnType<Manager["listMergeRights"]>>;
  // 「イシュー」のときは呼んだときに問い合わせ直す
  expect(listed.pulls_at).toBeGreaterThan(pullsAt);
  expect(listed).toEqual({
    id: "a",
    mode: "issues",
    pulls_at: listed.pulls_at,
    items: [{ number: 1107, pr: false, pulls: [1108], text: "#1107 → PR #1108" }],
  });
  // 閉じた PR は並べない。「なし」には問い合わせた時刻を添える。PR の番号はその PR を並べる
  await den.setMerge("a", "issues", [1107, 1109, 1111]);
  const rights = await den.listMergeRights("a");
  expect(rights.items.map((item) => item.text)).toEqual([
    "#1107 → PR #1108",
    `#1109 → 閉じる open な PR なし（${new Date(rights.pulls_at!).toISOString()} の問い合わせの時点）`,
    "PR #1111",
  ]);
  const lastAt = rights.pulls_at!;
  // 「すべて」と「なし」は問い合わせ直さない
  await den.setMerge("a", "all", undefined);
  expect(await den.listMergeRights("a")).toEqual({ id: "a", mode: "all", pulls_at: lastAt, items: [] });
  // 空の「イシュー」はなし
  await den.setMerge("a", "issues", []);
  expect(await den.listMergeRights("a")).toEqual({ id: "a", mode: "none", pulls_at: lastAt, items: [] });
});

test("list_merge_rights は、呼んだときに PR を問い合わせ直し、出したばかりの PR も並べる。問い合わせられないか時間を過ぎたら持っている結果で返す", async () => {
  const pulls = [closing(1108, [1107])];
  fakeGh({ "o/a": pulls }, { "o/a": [issue(1107, "OPEN"), issue(1109, "OPEN")] });
  const den = await manager([repo("a")]);
  await den.turnOn("a");
  await den.pollWork();
  await den.setMerge("a", "issues", [1107, 1109]);
  // 見回りの後に出した PR
  pulls.push(closing(1110, [1109]));
  expect((await den.listMergeRights("a")).items.map((item) => item.text)).toEqual(["#1107 → PR #1108", "#1109 → PR #1110"]);
  // 問い合わせられなければ、前に取った結果で返す
  const before = (await den.listMergeRights("a")).pulls_at!;
  pulls.push(closing(1111, [1107]));
  const working = h.gh;
  h.gh = async () => ({ code: 1, stdout: "", stderr: "network" });
  expect(await den.listMergeRights("a")).toMatchObject({ pulls_at: before, items: [{ number: 1107, pulls: [1108] }, { number: 1109, pulls: [1110] }] });
  // 問い合わせが 3 秒を過ぎたら、待たずに前に取った結果で返す（問い合わせは走らせたまま）
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  h.gh = async (args) => {
    await held;
    return working(args);
  };
  const started = Date.now();
  expect(await den.listMergeRights("a")).toMatchObject({ pulls_at: before, items: [{ number: 1107, pulls: [1108] }, { number: 1109, pulls: [1110] }] });
  expect(Date.now() - started).toBeLessThan(5_000);
  h.gh = working;
  release();
  // 走らせたままの問い合わせが終わるのを待ってから閉じる
  await den.pollWork();
}, 10_000);

test("list_merge_rights は、PR を一度も問い合わせられていなければ PR か issue かを決めず、信頼しないアカウントの PR はマージできるものとして並べない", async () => {
  fakeGh({ "o/a": [closing(1108, [1107]), Object.assign(pr(1112, "OPEN"), { author: { login: "mallory" } })] }, { "o/a": [issue(1107, "OPEN")] });
  const den = await manager([repo("a")]);
  await den.turnOn("a");
  // 問い合わせる前（起動と turn_on の直後）に付けた番号は、問い合わせ直せなければ PR か issue か分からない
  await den.setMerge("a", "issues", [1107, 1112]);
  const working = h.gh;
  h.gh = async () => ({ code: 1, stdout: "", stderr: "network" });
  expect(await den.listMergeRights("a")).toEqual({
    id: "a",
    mode: "issues",
    pulls_at: null,
    items: [
      { number: 1107, pr: null, pulls: [], text: "#1107（den が PR をまだ問い合わせていないので、PR か issue かと、閉じる PR が分からない）" },
      { number: 1112, pr: null, pulls: [], text: "#1112（den が PR をまだ問い合わせていないので、PR か issue かと、閉じる PR が分からない）" },
    ],
  });
  h.gh = working;
  expect((await den.listMergeRights("a")).items).toEqual([
    { number: 1107, pr: false, pulls: [1108], text: "#1107 → PR #1108" },
    { number: 1112, pr: true, pulls: [], text: "PR #1112（信頼するアカウントの PR でない）" },
  ]);
});

test("list_issues は、open な issue の段階・キューの位置・対応中・閉じる PR・許可リストを list_work と同じに返し、外からの issue は番号と段階だけ", async () => {
  const labeled = (number: number) => ({ ...issue(number, "OPEN"), title: `秘密 ${number}`, labels: { nodes: [{ name: "bug" }] }, assignees: { nodes: [{ login: "alice" }] } });
  fakeGh({ "o/a": [closing(20, [3]), closing(21, [3], "CLOSED")] }, { "o/a": [labeled(5), labeled(3), labeled(1), labeled(2), issue(4, "CLOSED")] });
  const den = await manager([repo("a")]);
  await den.turnOn("a");
  // 問い合わせる前は空
  expect(await den.listIssues("a", undefined, {})).toEqual({ id: "a", repo: "a", repo_full: "o/a", issues_at: null, pulls_at: null, issues: [] });
  await den.pollWork();
  for (const n of [1, 2, 3]) await den.acceptIssue("a", n);
  await den.setLater("a", 1, true);
  await den.queueIssue("a", 2, undefined);
  await den.setActive("a", 3, true);
  await den.setMerge("a", "issues", [3]);
  const all = (await callTool(den, "mcp", "list_issues", { id: "a" })) as Awaited<ReturnType<Manager["listIssues"]>>;
  const work = await den.work("a");
  expect(all).toMatchObject({ id: "a", repo: "a", repo_full: "o/a", issues_at: work.issues_at, pulls_at: work.pulls_at });
  const owner = { id: "a", name: expect.any(String) };
  expect(all.issues).toEqual([
    { number: 1, title: "秘密 1", state: "later", labels: ["bug"], assignees: ["alice"], owner: null, position: null, working: false, pulls: [], merge: false },
    { number: 2, title: "秘密 2", state: "ready", labels: ["bug"], assignees: ["alice"], owner, position: 2, working: false, pulls: [], merge: false },
    { number: 3, title: "秘密 3", state: "ready", labels: ["bug"], assignees: ["alice"], owner, position: 1, working: true, pulls: [20], merge: true },
    { number: 5, state: "external" },
  ]);
  // 盤（list_work）と同じ段階・位置・対応中
  type Row = [number, string, number | null, boolean];
  const board = work.issues.map((row): Row => [row.number, row.external ? "external" : row.later ? "later" : "ready", row.position, row.working.length > 0]).sort((a, b) => a[0] - b[0]);
  expect(all.issues.map((row: IssueListItem): Row => [row.number, row.state, "position" in row ? row.position : null, "working" in row ? row.working : false])).toEqual(board);
  // 絞り込み。repo は短縮名でも owner/repo でも
  expect((await den.listIssues("a", "O/A", { state: "ready" })).issues.map((row) => row.number)).toEqual([2, 3]);
  expect((await den.listIssues("a", undefined, { owner: "a" })).issues.map((row) => row.number)).toEqual([2, 3]);
  // owner は owner/repo（そのメイン）でも
  expect((await callTool(den, "mcp", "list_issues", { id: "o/a", owner: "o/a" }) as { issues: IssueListItem[] }).issues.map((row) => row.number)).toEqual([2, 3]);
  expect(await code(den.listIssues("a", undefined, { owner: "nobody" }))).toBe("not_found");
  expect((await den.listIssues("a", "a", { issues: [5, 1, 4] })).issues.map((row) => row.number)).toEqual([1, 5]);
  expect((await den.listIssues("a", undefined, { state: "external", owner: "a" })).issues).toEqual([]);
  expect(await code(callTool(den, "mcp", "list_issues", { id: "a", state: "now" }))).toBe("invalid");
  expect(await code(callTool(den, "mcp", "list_issues", { id: "a", issues: [0] }))).toBe("invalid");
  expect(await code(den.listIssues("a", "nope", {}))).toBe("not_found");
});

test("連絡係のお知らせ: オンラインの人格のマージ権の変化を 1 通にまとめて返し、同じものは 2 回返さない。オフラインの人格の分はオンラインになってから返す", async () => {
  const den = await manager([repo("a")]);
  await online(den, "a");
  expect(await den.notices(0)).toEqual({ notices: [] });
  await den.setMerge("a", "issues", [90, 91]);
  const first = await den.notices(0);
  expect(first.notices).toHaveLength(1);
  expect(first.notices[0]).toMatchObject({ persona: "a", text: noticeText(["マージ権を ON #90", "マージ権を ON #91"]) });
  expect(first.notices[0]!.to).toBe("💻 表示A");
  expect(await den.notices(0)).toEqual({ notices: [] });
  // オフラインの間の変化は、オンラインになるまで取っておく
  await den.turnOff("a");
  await den.setMerge("a", "issues", [90]);
  expect(await den.notices(0)).toEqual({ notices: [] });
  await online(den, "a");
  expect((await den.notices(0)).notices.map((notice) => notice.text)).toEqual([noticeText(["マージ権を OFF #91"])]);
});

test("連絡係のお知らせ: 宛先のアドレスは、プロセスのソケットがあれば uds:、なければ bridge:、どちらもなければ null", async () => {
  const den = await manager([repo("a")]);
  await online(den, "a");
  const job = h.jobs.at(-1)!;
  h.socketPids.add(job.pid!);
  await den.setMerge("a", "issues", [90]);
  expect((await den.notices(0)).notices[0]!.address).toBe(`uds:/run/user/1000/cc-socks/${job.pid}.sock`);
  h.socketPids.clear();
  await den.setMerge("a", "issues", [91]);
  expect((await den.notices(0)).notices[0]!.address).toBe(`bridge:session_${job.id}`);
  h.noBridge.add(job.id);
  await den.setMerge("a", "issues", [92]);
  expect((await den.notices(0)).notices[0]!.address).toBeNull();
});

test("人格の一覧と詳細は、オンラインの人格に連絡係と同じアドレスを返し、オフラインなら null を返す", async () => {
  const den = await manager([repo("a")]);
  expect((await den.get("a")).address).toBeNull();
  await online(den, "a");
  const job = h.jobs.at(-1)!;
  h.socketPids.add(job.pid!);
  expect((await den.get("a")).address).toBe(`uds:/run/user/1000/cc-socks/${job.pid}.sock`);
  expect((await den.list()).map((row) => row.address)).toEqual([`uds:/run/user/1000/cc-socks/${job.pid}.sock`]);
  h.socketPids.clear();
  expect((await den.get("a")).address).toBe(`bridge:session_${job.id}`);
  await den.turnOff("a");
  expect((await den.get("a")).address).toBeNull();
  expect((await den.list())[0]!.address).toBeNull();
});

test("連絡係のお知らせ: 各行の頭にマージ権が変わった時刻を付け、同じ番号を付け直しても前と違う文にする。記録の文には付けない", async () => {
  const den = await manager([repo("a")]);
  await online(den, "a");
  const texts: string[] = [];
  for (const [issues, text] of [[[90], "マージ権を ON #90"], [[], "マージ権を OFF #90"], [[90], "マージ権を ON #90"]] as const) {
    await den.setMerge("a", issues.length > 0 ? "issues" : "none", issues.length > 0 ? [...issues] : undefined);
    const changed = h.clock;
    // お知らせを作るのが後でも、時刻は変わったときのもの
    h.clock += 5_000;
    const { notices } = await den.notices(0);
    expect(notices.map((notice) => notice.text)).toEqual([noticeText([text], changed)]);
    expect(notices[0]!.text).toMatch(/\n- \d\d:\d\d:\d\d マージ権を /);
    texts.push(notices[0]!.text);
  }
  expect(texts[2]).not.toBe(texts[0]!);
  expect((await mergeEventsOf(den, "a")).map((event) => event.text)).toEqual(["マージ権を ON #90", "マージ権を OFF #90", "マージ権を ON #90"]);
});

test("連絡係のお知らせ: オフにして外れた「すべて」は、オンにした新しいセッションに知らせない", async () => {
  const den = await manager([repo("a")]);
  await online(den, "a");
  await den.setMerge("a", "all", undefined);
  await den.notices(0);
  await den.turnOff("a");
  await online(den, "a");
  expect(await den.notices(0)).toEqual({ notices: [] });
});

test("連絡係のお知らせ: 待っている間にマージ権が変わったら返す", async () => {
  const den = await manager([repo("a")]);
  await online(den, "a");
  await den.setMerge("a", "issues", [90]);
  await den.notices(0);
  const waiting = den.notices(5_000);
  await Bun.sleep(10);
  await den.setMerge("a", "issues", [90, 92]);
  expect((await waiting).notices.map((notice) => notice.text)).toEqual([noticeText(["マージ権を ON #92"])]);
});

test("request_review: 要検討の issue の検討を、立てた人格（オフラインならオンにして）に連絡係で頼み、メインの記録に残す。状態は要検討のまま", async () => {
  fakeGh({}, { "o/a": [issueNode(1), issueNode(2)] });
  issueLookup({ 8: "OPEN" });
  h.liaisonOn = true;
  const den = await manager([repo("a")]);
  await online(den, "a");
  await den.pollWork();
  const worker = await den.split("a", "担当", "", null);
  const session = (await den.get(worker.id)).session_id!;
  // 担当が #8 を立てた。#1 は人格以外が立てた
  await append("a", session, bash("c1", "gh issue create -t x -b y"), bashResult("c1", "https://github.com/o/a/issues/8"));
  await den.setLater("a", 8, true);
  await den.acceptIssue("a", 1);
  await den.setLater("a", 1, true);
  // Ready（#2 は外から、#1 を戻す前に試す）・外からの issue には頼めない
  expect(await code(den.requestReview("a", 2))).toBe("conflict");
  await den.acceptIssue("a", 2);
  expect(await code(den.requestReview("a", 2))).toBe("conflict");
  expect(await code(den.requestReview("a", 0))).toBe("invalid");
  expect(await code(den.requestReview("nope", 8))).toBe("not_found");
  await den.notices(0);
  // オフラインの担当はオンにしてから頼む。オンラインになるまでお知らせは取っておく
  await den.turnOff(worker.id);
  expect((await den.get(worker.id)).state).toBe("offline");
  const rev = (await den.work("a")).work_rev;
  // 立てた人格の分かっている #8 では、トランスクリプトを読み直さない
  const inner = den as unknown as { catchUpTranscripts: (record: unknown) => Promise<void> };
  const catchUp = inner.catchUpTranscripts.bind(den);
  let reads = 0;
  inner.catchUpTranscripts = async (record) => {
    reads++;
    return catchUp(record);
  };
  expect(await den.requestReview("a", 8)).toEqual({ repo: "a", repo_full: "o/a", issue: 8, persona: { id: worker.id, name: "表示A/担当" } });
  expect(reads).toBe(0);
  expect((await den.get(worker.id)).state).toBe("starting");
  expect(await den.notices(0)).toEqual({ notices: [] });
  await Bun.write(join(h.dir, "logs", `${worker.id}.log`), `${new Date(2_000_000).toISOString()} Heartbeat sent\n`);
  const sent = (await den.notices(0)).notices;
  // お知らせにはタイトルを入れない（持っている結果のタイトルは古いことも、外から書き換えられることもある）
  expect(sent).toEqual([{ persona: worker.id, to: "💻 表示A/担当", address: expect.any(String), text: reviewText(8, "https://github.com/o/a/issues/8") }]);
  expect(sent[0]!.text).toBe("den から、検討の依頼です。\n#8（https://github.com/o/a/issues/8）を、利用者と決めることを整理して相談してください。利用者が Ready にすると決めたら、set_later で later: false にしてください。");
  expect(await den.notices(0)).toEqual({ notices: [] });
  // 立てた人格の分からない #1 はメインに頼む。届ける前に 2 回頼んでも、お知らせは 1 通
  expect((await den.requestReview("O/A", 1)).persona).toEqual({ id: "a", name: "表示A" });
  expect(reads).toBe(1);
  await den.requestReview("a", 1);
  expect((await den.notices(0)).notices.map(({ persona, text }) => [persona, text])).toEqual([["a", reviewText(1, "https://github.com/o/a/issues/1")]]);
  // 状態とリビジョンは変えず、メインの記録に残す
  expect(await statusOf(den)).toEqual([[1, "later"], [2, "now"]]);
  expect((await den.work("a")).work_rev).toBe(rev);
  expect((await den.get("a")).events.filter((event) => event.text.includes("の検討を")).map(({ text, url, tags }) => ({ text, url, tags }))).toEqual([
    { text: "#1 の検討を 表示A に頼んだ", url: "https://github.com/o/a/issues/1", tags: ["den"] },
    { text: "#1 の検討を 表示A に頼んだ", url: "https://github.com/o/a/issues/1", tags: ["den"] },
    { text: "#8 の検討を 表示A/担当 に頼んだ", url: "https://github.com/o/a/issues/8", tags: ["den"] },
  ]);
});

test("request_review: 頼む先を決める前にトランスクリプトを読み、URL を出さずに立てた issue も立てた人格に頼む", async () => {
  fakeGh({}, { "o/a": [madeNode(9, "相談")] });
  h.liaisonOn = true;
  const den = await manager([repo("a")]);
  await online(den, "a");
  await den.pollWork();
  const worker = await den.split("a", "担当", "", null);
  await Bun.write(join(h.dir, "logs", `${worker.id}.log`), `${new Date(2_000_000).toISOString()} Heartbeat sent\n`);
  await den.acceptIssue("a", 9);
  await den.setLater("a", 9, true);
  // 担当が URL を出さずに #9 を立てていた（まだ読んでいない）
  await append("a", (await den.get(worker.id)).session_id!, bash("c1", "gh issue create -t 相談 -b y | tail -1"), bashResult("c1", "9"));
  expect((await den.requestReview("a", 9)).persona.id).toBe(worker.id);
});

test("request_review: ほかのリポジトリの人格が立てた issue は、issue のあるリポジトリのメインに頼む。created_by はそのまま返す", async () => {
  fakeGh({}, { "o/a": [issueNode(7), issueNode(8), issueNode(9)] });
  h.liaisonOn = true;
  const den = await manager([repo("a"), repo("b")]);
  await online(den, "a");
  await online(den, "b");
  await den.pollWork();
  const worker = await den.split("a", "担当", "", null);
  const other = await den.split("b", "担当", "", null);
  for (const id of [worker.id, other.id]) await Bun.write(join(h.dir, "logs", `${id}.log`), `${new Date(2_000_000).toISOString()} Heartbeat sent\n`);
  // b の担当が o/a に #7 を、b のメインが #8 を立て、a の担当が #9 を立てた
  await append("b", (await den.get(other.id)).session_id!, bash("c0", "gh issue create -R o/a -t x -b y"), bashResult("c0", "https://github.com/o/a/issues/7"));
  await append("b", (await den.get("b")).session_id!, bash("c1", "gh issue create -R o/a -t x -b y"), bashResult("c1", "https://github.com/o/a/issues/8"));
  await append("a", (await den.get(worker.id)).session_id!, bash("c2", "gh issue create -t x -b y"), bashResult("c2", "https://github.com/o/a/issues/9"));
  for (const number of [7, 8, 9]) await den.setLater("a", number, true);
  const created = (await den.work("a")).issues.map(({ number, created_by }) => [number, created_by?.id ?? null]);
  expect(created).toEqual([[7, other.id], [8, "b"], [9, worker.id]]);
  expect((await den.requestReview("a", 7)).persona).toEqual({ id: "a", name: "表示A" });
  expect((await den.requestReview("a", 8)).persona).toEqual({ id: "a", name: "表示A" });
  expect((await den.requestReview("a", 9)).persona.id).toBe(worker.id);
});

test("request_review: 連絡係を起動しない den（DEN_LIAISON=false）では unavailable で断り、記録も残さない", async () => {
  fakeGh({}, { "o/a": [issueNode(1)] });
  const den = await manager([repo("a")]);
  await online(den, "a");
  await den.pollWork();
  await den.acceptIssue("a", 1);
  await den.setLater("a", 1, true);
  expect(await code(den.requestReview("a", 1))).toBe("unavailable");
  expect((await den.get("a")).events.some((event) => event.text.includes("の検討を"))).toBe(false);
  expect(await den.notices(0)).toEqual({ notices: [] });
});

test("request_review: 連絡係が待っている間に頼んだら返す", async () => {
  fakeGh({}, { "o/a": [issueNode(1)] });
  h.liaisonOn = true;
  const den = await manager([repo("a")]);
  await online(den, "a");
  await den.pollWork();
  await den.acceptIssue("a", 1);
  await den.setLater("a", 1, true);
  await den.notices(0);
  const waiting = den.notices(5_000);
  await Bun.sleep(10);
  await den.requestReview("a", 1);
  expect((await waiting).notices.map((notice) => notice.text)).toEqual([reviewText(1, "https://github.com/o/a/issues/1")]);
});

type QuestionRow = { id: string; persona: string; text: string; choices: string[]; state: string; answer: { choice: string | null; text: string | null } | null; reason: string | null; created_at: number; asked_at: number; updated_at: number };

test("record_slip: 人格が自分の失敗を記録に残すと、目立つタグ（alert）で人格の記録とホームのタイムラインに出る。文は伏せて 1 行にする（#1043）", async () => {
  const den = await manager([repo("a")]);
  const call = (name: string, args: Record<string, unknown>) => callTool(den, "mcp", name, args);
  const fails = (name: string, args: Record<string, unknown>) => code(call(name, args));
  const slip = await call("record_slip", { id: "O/A", text: " 頼まれていない #7 を\n作成した token=abcdef123456 " });
  expect(slip).toMatchObject({ id: "a", text: "頼まれていない #7 を 作成した token=***" });
  const row = (await den.timeline()).events.find((event) => event.seq === slip.seq);
  expect(row).toMatchObject({ kind: "slip", tags: ["claude", "alert"], persona: "a", repo: "a", text: slip.text });
  expect((await den.get("a")).events.find((event) => event.seq === slip.seq)).toMatchObject({ kind: "slip" });
  expect(await fails("record_slip", { id: "a", text: " " })).toBe("invalid");
  expect(await fails("record_slip", { id: "a", text: "x".repeat(201) })).toBe("invalid");
  // 長さは空白をつぶした後で数える（#1049-d）
  expect(await call("record_slip", { id: "a", text: `${"x".repeat(100)}\n\n\n${"y".repeat(99)}` })).toMatchObject({ text: `${"x".repeat(100)} ${"y".repeat(99)}` });
  expect(await fails("record_slip", { id: "a", text: " \n\t " })).toBe("invalid");
  // 名前と値の間の改行をつぶしてから伏せるので、改行をはさんだ秘密も残らない（#1049-b）
  const split = await call("record_slip", { id: "a", text: "curl に Authorization:\nBearer abc123 を付けて --password\nhunter2 で叩いた" });
  expect(split.text).toBe("curl に Authorization: ***");
  const option = await call("record_slip", { id: "a", text: "誤って --password\nhunter2 を渡した" });
  expect(option.text).toBe("誤って --password *** を渡した");
  expect(await fails("record_slip", { id: "nope", text: "x" })).toBe("not_found");
  expect(await fails("record_slip", { id: "a" })).toBe("invalid");
});

test("ブラウザの通知: 急ぎの速報の連絡も、登録したときと追記したときに、連絡をオンにしている購読に送る。追記の文は今回の要点だけ（#1085-a）", async () => {
  h.support = { dir: join(h.dir, "config") };
  const den = await manager([repo("a")]);
  const settle = () => new Promise((r) => setTimeout(r, 0));
  await callTool(den, "panel", "set_push", { subscription: { endpoint: "https://push.example.test/n", keys: { p256dh: "B", auth: "A" } }, kinds: ["notice"] });
  await callTool(den, "panel", "set_push", { subscription: { endpoint: "https://push.example.test/q", keys: { p256dh: "B", auth: "A" } }, kinds: ["question", "approval"] });
  const add = (den as unknown as { addReportNotice: (writer: string, file: string, point: string) => void }).addReportNotice.bind(den);
  add("📝 レポート", "2026-11-17-01.md", "- a: トークンを push した");
  await settle();
  add("📝 レポート", "2026-11-18-01.md", "- a: また push した");
  await settle();
  const [first, second] = h.pushSent;
  expect(h.pushSent.map((s) => s.endpoint)).toEqual(["https://push.example.test/n", "https://push.example.test/n"]);
  expect(first!.payload).toMatchObject({ title: "🛟 サポート", body: "📝 レポートの急ぎの速報（reports/2026-11-17-01.md）: - a: トークンを push した", url: "/?inbox" });
  expect(second!.payload).toMatchObject({ body: "📝 レポートの急ぎの速報（reports/2026-11-18-01.md）: - a: また push した", tag: first!.payload.tag });
});

test("ブラウザの通知: 質問・承認・連絡を新しく登録したら、その種類をオンにしている購読にだけ、人格の名前と文を送る。もうない購読は外す", async () => {
  let den = await manager([repo("a")]);
  const panel = (name: string, args: Record<string, unknown>) => callTool(den, "panel", name, args);
  const fails = (name: string, args: Record<string, unknown>) => code(panel(name, args));
  const sub =(n: number) => ({ endpoint: `https://push.example.test/${n}`, keys: { p256dh: "BXyz-_09", auth: "AbC_" } });
  const settle = () => new Promise((r) => setTimeout(r, 0));
  // 鍵は初めに作って残す。登録していない宛先は null
  const key = (await panel("get_push", {})) as { public_key: string; kinds: unknown };
  expect(key.public_key).toMatch(/^[A-Za-z0-9_-]{80,}$/);
  expect(key.kinds).toBeNull();
  expect(await panel("set_push", { subscription: sub(1), kinds: ["approval", "question"] })).toEqual({ kinds: ["question", "approval"] });
  expect(await panel("set_push", { subscription: sub(2), kinds: ["notice"] })).toEqual({ kinds: ["notice"] });
  expect(await panel("set_push", { subscription: sub(3), kinds: [] })).toEqual({ kinds: [] });
  expect(await panel("get_push", { endpoint: sub(1).endpoint })).toEqual({ public_key: key.public_key, kinds: ["question", "approval"] });
  // 作り直しても同じ鍵（den.db に残す）
  den = await manager([repo("a")]);
  const again = den;
  expect((await callTool(again, "panel", "get_push", {})).public_key).toBe(key.public_key);

  await callTool(again, "mcp", "ask_question", { id: "a", text: "どちらに\nしますか" });
  await settle();
  expect(h.pushSent).toEqual([{ endpoint: sub(1).endpoint, payload: { title: "💻 表示A", body: "どちらに しますか", url: "/?inbox", tag: "#q1", waiting: [1] }, subject: expect.stringMatching(/^mailto:/) }]);
  h.pushSent = [];
  await callTool(again, "mcp", "ask_question", { id: "a", text: "デプロイしました", kind: "notice" });
  await settle();
  expect(h.pushSent.map((s) => s.endpoint)).toEqual([sub(2).endpoint]);
  // 答えを待つ番号を載せる（答え済み・取り下げは載せない）
  expect(h.pushSent[0]!.payload.waiting).toEqual([1, 2]);
  await callTool(again, "panel", "dismiss_question", { id: "#q2" });
  h.pushSent = [];
  await callTool(again, "mcp", "ask_question", { id: "a", text: "また連絡", kind: "notice" });
  await settle();
  expect(h.pushSent.map((s) => [s.payload.tag, s.payload.waiting])).toEqual([["#q3", [1, 3]]]);
  // 聞き直しでは送らない
  h.pushSent = [];
  await callTool(again, "mcp", "ask_question", { id: "a", question: "#q1", text: "どれにしますか" });
  await settle();
  expect(h.pushSent).toEqual([]);
  // 種類を置き換えると、オフにした種類は送らない
  await callTool(again, "panel", "set_push", { subscription: sub(1), kinds: ["approval"] });
  await callTool(again, "mcp", "ask_question", { id: "a", text: "まだ質問" });
  await settle();
  expect(h.pushSent).toEqual([]);
  // 「もうない」と答えた購読は外し、ほかの失敗では残す
  await callTool(again, "panel", "set_push", { subscription: sub(3), kinds: ["approval"] });
  await callTool(again, "panel", "set_push", { subscription: sub(5), kinds: ["approval"] });
  h.pushFail = { [sub(1).endpoint]: 410, [sub(5).endpoint]: 404, [sub(3).endpoint]: 500 };
  const logged: string[] = [];
  const logSpy = spyOn(console, "log").mockImplementation((...args: unknown[]) => void logged.push(args.join(" ")));
  const errorSpy = spyOn(console, "error").mockImplementation(() => {});
  try {
    await callTool(again, "mcp", "ask_question", { id: "a", text: "マージしてよいですか", kind: "approval" });
    await settle();
  } finally {
    logSpy.mockRestore();
    errorSpy.mockRestore();
  }
  expect((await callTool(again, "panel", "get_push", { endpoint: sub(1).endpoint })).kinds).toBeNull();
  expect((await callTool(again, "panel", "get_push", { endpoint: sub(5).endpoint })).kinds).toBeNull();
  expect((await callTool(again, "panel", "get_push", { endpoint: sub(3).endpoint })).kinds).toEqual(["approval"]);
  // 外したことを、状態コードと送り先のホストとともに記録に残す（宛先の URL の全体は出さない）
  expect(logged.filter((line) => line.startsWith("push:")).sort()).toEqual(["push: 購読を外しました（404、push.example.test）", "push: 購読を外しました（410、push.example.test）"]);
  expect(logged.join("\n")).not.toContain(sub(1).endpoint);
  // 外す
  expect(await callTool(again, "panel", "remove_push", { endpoint: sub(3).endpoint })).toEqual({ removed: true });
  expect(await callTool(again, "panel", "remove_push", { endpoint: sub(3).endpoint })).toEqual({ removed: false });
  // 形が違えば invalid
  expect(await fails("set_push", { subscription: { ...sub(4), endpoint: "http://push.example.test/4" }, kinds: [] })).toBe("invalid");
  expect(await fails("set_push", { subscription: { endpoint: sub(4).endpoint, keys: { p256dh: "a b", auth: "x" } }, kinds: [] })).toBe("invalid");
  expect(await fails("set_push", { subscription: sub(4), kinds: ["slip"] })).toBe("invalid");
  expect(await fails("remove_push", { endpoint: "nope" })).toBe("invalid");
  // 会話からは呼べない
  expect(await code(callTool(again, "mcp", "get_push", {}))).not.toBeNull();
});

test("質問: 登録すると #q の番号を返し、番号を付けると文と選択肢を聞き直し、答えを待つ自分の質問を引ける。答え・取り下げの後は conflict", async () => {
  const den = await manager([repo("a"), repo("b")]);
  const call = (name: string, args: Record<string, unknown>) => callTool(den, "mcp", name, args);
  const fails = (name: string, args: Record<string, unknown>) => code(call(name, args));
  const worker = await den.split("a", "担当", "", null);
  const first = await call("ask_question", { id: "a", text: "どちらの名前にしますか", choices: ["ask", "query"] });
  expect(first).toMatchObject({ repo: "a", questions_rev: 1 });
  const asked = first.question as QuestionRow;
  expect(asked).toMatchObject({ id: "#q1", persona: "a", text: "どちらの名前にしますか", choices: ["ask", "query"], state: "waiting", answer: null, reason: null, answered_at: null });
  expect([asked.asked_at, asked.updated_at]).toEqual([asked.created_at, asked.created_at]);
  // 番号は den 全体で続く。owner/repo はそのメイン
  expect(((await call("ask_question", { id: "O/B", text: "b の質問" })).question as QuestionRow).id).toBe("#q2");
  expect(((await call("ask_question", { id: worker.id, text: "担当の質問" })).question as QuestionRow).id).toBe("#q3");
  // 聞き直すと文と選択肢を置き換え、updated_at だけ進む
  const again = (await call("ask_question", { id: "a", question: "#q1", text: "名前はどれにしますか", choices: ["ask", "query", "pose"] })).question as QuestionRow;
  // 聞き直すとログの位置（asked_at）も動く
  expect(again).toMatchObject({ id: "#q1", text: "名前はどれにしますか", choices: ["ask", "query", "pose"], created_at: asked.created_at });
  expect(again.updated_at).toBeGreaterThan(asked.updated_at);
  expect(again.asked_at).toBe(again.updated_at);
  expect(await fails("ask_question", { id: worker.id, question: "q1", text: "横取り" })).toBe("conflict");
  expect(await fails("ask_question", { id: "a", question: "#q99", text: "x" })).toBe("not_found");
  expect(await fails("ask_question", { id: "a", question: "#99", text: "x" })).toBe("invalid");
  expect(await fails("ask_question", { id: "a", text: " " })).toBe("invalid");
  expect(await fails("ask_question", { id: "a", text: "x", choices: ["同じ", "同じ"] })).toBe("invalid");
  expect(await fails("ask_question", { id: "a", text: "x", choices: ["一行\nでない"] })).toBe("invalid");
  expect(await fails("ask_question", { id: "nope", text: "x" })).toBe("not_found");

  const another = ((await call("ask_question", { id: "a", text: "もう 1 つ" })).question as QuestionRow).id;
  const mine = await call("list_my_questions", { id: "a" });
  expect((mine.questions as QuestionRow[]).map((row) => row.id)).toEqual(["#q1", another]);

  // チャットで答えたら、人格が要約を付けて答え済みにする。選択肢は文でも番号でもよい
  const answered = (await call("record_answer", { id: "a", question: "#q1", choice: 3, text: "pose にすると決まった" })).question as QuestionRow & { answered_at: number };
  expect(answered).toMatchObject({ state: "answered", answer: { choice: "pose", text: "pose にすると決まった" } });
  expect(answered.answered_at).toBe(answered.updated_at);
  expect(answered.updated_at).toBeGreaterThan(again.updated_at);
  // 答えでは asked_at（ログの位置）は動かない
  expect(answered.asked_at).toBe(again.asked_at);
  expect(await fails("record_answer", { id: "a", question: "#q1", text: "もう一度" })).toBe("conflict");
  expect(await fails("record_answer", { id: "a", question: another, choice: 1, text: "x" })).toBe("invalid");
  expect(await fails("record_answer", { id: "a", question: "#q3", text: "ほかの人格の質問" })).toBe("conflict");
  expect(await fails("record_answer", { id: worker.id, question: "#q3", choice: "なし", text: "x" })).toBe("invalid");
  // 取り下げには理由が要る
  expect(await fails("withdraw_question", { id: "a", question: another, reason: "" })).toBe("invalid");
  const withdrawn = (await call("withdraw_question", { id: "a", question: another, reason: "自分で決められた" })).question as QuestionRow;
  expect(withdrawn).toMatchObject({ state: "withdrawn", reason: "自分で決められた", answer: null });
  expect(withdrawn.asked_at).toBe(withdrawn.created_at);
  expect(withdrawn.updated_at).toBeGreaterThan(withdrawn.asked_at);
  expect(await fails("ask_question", { id: "a", question: another, text: "聞き直し" })).toBe("conflict");
  expect(await fails("withdraw_question", { id: "a", question: "#q1", reason: "x" })).toBe("conflict");
  expect((await call("list_my_questions", { id: "a" })).questions).toEqual([]);

  // コンソールの一覧は人格ごとに、答え済み・取り下げも返す。リポジトリで絞れる
  const panel = (name: string, args: Record<string, unknown>) => callTool(den, "panel", name, args);
  const all = await panel("list_questions", {});
  const shape = (rows: Array<{ id: string; repo: string; questions: QuestionRow[] }>) => rows.map((row) => [row.id, row.repo, row.questions.map((q) => [q.id, q.state])]);
  expect(shape(all.personas as never)).toEqual([
    ["a", "a", [["#q1", "answered"], [another, "withdrawn"]]],
    ["b", "b", [["#q2", "waiting"]]],
    [worker.id, "a", [["#q3", "waiting"]]],
  ]);
  // 登録 3 件・聞き直し・答え・取り下げで 6。失敗した呼び出しでは上げない
  expect(all.questions_rev).toEqual({ a: 6, b: 1 });
  const onlyB = await panel("list_questions", { repo: "o/b" });
  expect(shape(onlyB.personas as never)).toEqual([["b", "b", [["#q2", "waiting"]]]]);
  expect(onlyB.questions_rev).toEqual({ b: 1 });
  expect(await code(panel("list_questions", { repo: "nope" }))).toBe("not_found");
  // waiting なら答えを待つものだけ（「通知」の画面）。答えを待つもののない人格は返さない
  const open = await panel("list_questions", { waiting: true });
  expect(shape(open.personas as never)).toEqual([
    ["b", "b", [["#q2", "waiting"]]],
    [worker.id, "a", [["#q3", "waiting"]]],
  ]);
  expect(open.questions_rev).toEqual({ a: 6, b: 1 });
  expect(await code(panel("list_questions", { waiting: "yes" }))).toBe("invalid");
  expect((await den.daemon()).questions_rev).toEqual({ a: 6, b: 1 });
  // 登録・答えは会話のツール、コンソールのインターフェースには出さない
  expect(await code(panel("ask_question", { id: "a", text: "x" }))).toBe("unknown_tool");
  expect(await code(call("answer_question", { id: "#q2", choice: 1 }))).toBe("unknown_tool");

  // den を起動し直しても残る
  const restarted = await manager([repo("a"), repo("b")]);
  expect(((await callTool(restarted, "mcp", "list_my_questions", { id: "b" })).questions as QuestionRow[]).map((row) => row.id)).toEqual(["#q2"]);
});

test("質問: 勧める選択肢（recommend）を登録し、聞き直しで付け替え・外しができる。選択肢のない質問と、選択肢にない番号は invalid", async () => {
  const den = await manager([repo("a")]);
  const call = (name: string, args: Record<string, unknown>) => callTool(den, "mcp", name, args);
  const fails = (name: string, args: Record<string, unknown>) => code(call(name, args));
  const ask = async (args: Record<string, unknown>) => ((await call("ask_question", { id: "a", ...args })).question as QuestionRow & { recommend: number | null });
  // 付けなければ null
  expect((await ask({ text: "自由に", choices: ["x"] })).recommend).toBeNull();
  const first = await ask({ text: "どれにしますか", choices: ["ask", "query", "pose"], recommend: 2 });
  expect(first.recommend).toBe(2);
  // 付け替え
  expect((await ask({ question: first.id, text: "どれにしますか", choices: ["ask", "query", "pose"], recommend: 3 })).recommend).toBe(3);
  // 省けば外す（null でも）
  expect((await ask({ question: first.id, text: "どれにしますか", choices: ["ask", "query", "pose"] })).recommend).toBeNull();
  expect((await ask({ question: first.id, text: "どれにしますか", choices: ["ask", "query"], recommend: 1 })).recommend).toBe(1);
  expect((await ask({ question: first.id, text: "どれにしますか", choices: ["ask", "query"], recommend: null })).recommend).toBeNull();
  // 選択肢のない質問には付けられない（聞き直しで選択肢を外すときも）
  expect(await fails("ask_question", { id: "a", text: "自由に", recommend: 1 })).toBe("invalid");
  expect(await fails("ask_question", { id: "a", question: first.id, text: "自由に", recommend: 1 })).toBe("invalid");
  // 選択肢にない番号、整数でないもの
  for (const recommend of [0, 3, 1.5, "1"]) expect(await fails("ask_question", { id: "a", text: "x", choices: ["a", "b"], recommend })).toBe("invalid");
  // 断られた聞き直しは、前の質問を替えない
  const kept = (await call("list_my_questions", { id: "a" })).questions as Array<QuestionRow & { recommend: number | null }>;
  expect(kept.find((row) => row.id === first.id)).toMatchObject({ choices: ["ask", "query"], recommend: null });
  // コンソールの一覧にも載る
  await ask({ question: first.id, text: "どれにしますか", choices: ["ask", "query"], recommend: 2 });
  const listed = (await callTool(den, "panel", "list_questions", {})).personas as Array<{ questions: Array<{ id: string; recommend: number | null }> }>;
  expect(listed[0]!.questions.find((row) => row.id === first.id)?.recommend).toBe(2);
});

test("質問: コンソールから答えると答え済みにし、連絡係が答えを人格に届ける（オフラインならオンにして、オンラインになってから）。届けた答えは起動し直しても届け直さない", async () => {
  h.liaisonOn = true;
  const den = await manager([repo("a")]);
  await online(den, "a");
  const worker = await den.split("a", "担当", "", null);
  const call = (name: string, args: Record<string, unknown>) => callTool(den, "mcp", name, args);
  const panel = (name: string, args: Record<string, unknown>) => callTool(den, "panel", name, args);
  await call("ask_question", { id: "a", text: "どちらにしますか", choices: ["ask", "query"] });
  await call("ask_question", { id: worker.id, text: "急ぎですか", choices: ["急ぐ", "急がない"] });
  await call("ask_question", { id: "a", text: "自由に" });
  await den.notices(0);

  // 連絡係が待っている間に答えたら返す
  const waiting = den.notices(5_000);
  await Bun.sleep(10);
  const result = await panel("answer_question", { id: "#q1", choice: "query" });
  expect(result).toMatchObject({ repo: "a", question: { id: "#q1", state: "answered", answer: { choice: "query", text: null } } });
  const sent = (await waiting).notices;
  expect(sent.map(({ persona, to, text }) => ({ persona, to, text }))).toEqual([
    { persona: "a", to: "💻 表示A", text: "den から、質問 #q1 への利用者の答えです（答え済みにしました）。\n質問: どちらにしますか\n選んだ選択肢: 2. query" },
  ]);
  expect(await den.notices(0)).toEqual({ notices: [] });
  expect(await code(panel("answer_question", { id: "#q1", choice: 1 }))).toBe("conflict");
  // choice がない、自由な文（text）を渡した、選択肢のない質問は invalid で、答えを待ったまま
  expect(await code(panel("answer_question", { id: "#q2" }))).toBe("invalid");
  expect(await code(panel("answer_question", { id: "#q2", text: "急がない" }))).toBe("invalid");
  expect(await code(panel("answer_question", { id: "#q2", choice: 2, text: "急がない" }))).toBe("invalid");
  expect(await code(panel("answer_question", { id: "#q3", choice: 1 }))).toBe("invalid");
  expect(((await call("list_my_questions", { id: "a" })).questions as QuestionRow[]).map((row) => [row.id, row.state])).toEqual([["#q3", "waiting"]]);
  expect(await code(panel("answer_question", { id: "#q9", choice: 1 }))).toBe("not_found");

  // オフラインの担当はオンにしに行き、オンラインになるまで答えを取っておく
  await den.turnOff(worker.id);
  await panel("answer_question", { id: "#q2", choice: 2 });
  // オンにするのは待たずに返す
  for (let i = 0; i < 100 && (await den.get(worker.id)).state !== "starting"; i++) await Bun.sleep(5);
  expect((await den.get(worker.id)).state).toBe("starting");
  expect(await den.notices(0)).toEqual({ notices: [] });
  expect(((await call("list_my_questions", { id: worker.id })).questions as unknown[]).length).toBe(0);
  await Bun.write(join(h.dir, "logs", `${worker.id}.log`), `${new Date(2_000_000).toISOString()} Heartbeat sent\n`);
  expect((await den.notices(0)).notices.map(({ persona, text }) => [persona, text])).toEqual([
    [worker.id, "den から、質問 #q2 への利用者の答えです（答え済みにしました）。\n質問: 急ぎですか\n選んだ選択肢: 2. 急がない"],
  ]);

  // 届けた答えは、起動し直しても届け直さない
  const restarted = await manager([repo("a")]);
  expect(await restarted.notices(0)).toEqual({ notices: [] });
});

test("質問: コンソールから答えて届ける前に den が止まったら、起動し直した den が届ける", async () => {
  h.liaisonOn = true;
  const den = await manager([repo("a")]);
  await online(den, "a");
  await callTool(den, "mcp", "ask_question", { id: "a", text: "どうしますか", choices: ["任せる", "待つ"] });
  await callTool(den, "panel", "answer_question", { id: "#q1", choice: 1 });
  // 待たずに走らせたオンにするが終わるのを待つ（ロックの後ろに並ぶ）
  await den.turnOn("a");
  const restarted = await manager([repo("a")]);
  expect((await restarted.notices(0)).notices.map((notice) => notice.text)).toEqual(["den から、質問 #q1 への利用者の答えです（答え済みにしました）。\n質問: どうしますか\n選んだ選択肢: 1. 任せる"]);
  expect(await restarted.notices(0)).toEqual({ notices: [] });
});

test("質問: コンソールからの答えは、人格が一覧にいない間（リポジトリのディレクトリが一時ない）も捨てずに取っておき、戻ったら届ける", async () => {
  h.liaisonOn = true;
  let gone = false;
  const den = await manager(async () => [gone ? { ...repo("a"), path: "/p/missing" } : repo("a")]);
  await online(den, "a");
  await callTool(den, "mcp", "ask_question", { id: "a", text: "どうしますか", choices: ["任せる"] });
  await den.notices(0);
  // 答えた後、届ける前にディレクトリが消えた
  await callTool(den, "panel", "answer_question", { id: "#q1", choice: 1 });
  await den.turnOn("a"); // 待たずに走らせたオンにするが終わるのを待つ
  gone = true;
  expect(await den.notices(0)).toEqual({ notices: [] });
  gone = false;
  expect((await den.notices(0)).notices.map((notice) => notice.persona)).toEqual(["a"]);
  expect(await den.notices(0)).toEqual({ notices: [] });
});

test("質問: おいとました担当の答えを待つ質問は理由を付けて取り下げ、まだ届けていない答えは捨てる。リビジョンを上げる", async () => {
  h.liaisonOn = true;
  const den = await manager([repo("a")]);
  await online(den, "a");
  const worker = await den.split("a", "担当", "", null);
  const call = (name: string, args: Record<string, unknown>) => callTool(den, "mcp", name, args);
  await call("ask_question", { id: worker.id, text: "待つ質問" });
  await call("ask_question", { id: worker.id, text: "答えた質問", choices: ["届く前においとま"] });
  await call("ask_question", { id: "a", text: "メインの質問" });
  await den.turnOff(worker.id);
  await callTool(den, "panel", "answer_question", { id: "#q2", choice: 1 });
  await den.turnOff(worker.id);
  const rev = (await den.daemon()).questions_rev.a!;
  await den.retire(worker.id);
  expect((await den.daemon()).questions_rev.a).toBe(rev + 1);
  const rows = new Map(((await callTool(den, "panel", "list_questions", {})).personas as Array<{ id: string; questions: QuestionRow[] }>).map((row) => [row.id, row.questions]));
  // おいとました担当は一覧にいないので、コンソールの一覧には出ない。den.db では取り下げてある
  expect([...rows.keys()]).toEqual(["a"]);
  const db = new Database(join(h.dir, "den.db"), { strict: true });
  expect(db.query("SELECT num, state, reason, delivered_at IS NOT NULL AS done FROM persona_questions ORDER BY num").all()).toEqual([
    { num: 1, state: "withdrawn", reason: "おいとましたため", done: 1 },
    { num: 2, state: "answered", reason: null, done: 1 },
    { num: 3, state: "waiting", reason: null, done: 0 },
  ]);
  db.close();
  expect(await den.notices(0)).toEqual({ notices: [] });
  // 起動し直しても、捨てた答えは届け直さない
  const restarted = await manager([repo("a")]);
  expect(await restarted.notices(0)).toEqual({ notices: [] });
});

test("質問: 連絡係を起動しない den では、コンソールから答えると unavailable で、答えを待ったまま", async () => {
  const den = await manager([repo("a")]);
  await callTool(den, "mcp", "ask_question", { id: "a", text: "どうしますか", choices: ["x"] });
  expect(await code(callTool(den, "panel", "answer_question", { id: "#q1", choice: 1 }))).toBe("unavailable");
  expect(((await callTool(den, "mcp", "list_my_questions", { id: "a" })).questions as QuestionRow[]).map((row) => row.state)).toEqual(["waiting"]);
  expect(await code(callTool(den, "panel", "dismiss_question", { id: "#q1" }))).toBe("unavailable");
  expect(((await callTool(den, "mcp", "list_my_questions", { id: "a" })).questions as QuestionRow[]).map((row) => row.state)).toEqual(["waiting"]);
});

test("承認: 答えは「承認」の 1 つだけで返事待ちにする。コンソールで承認すると「承認」が、取り下げると進めないことが連絡係で人格に届く", async () => {
  h.liaisonOn = true;
  const den = await manager([repo("a")]);
  await online(den, "a");
  const call = (name: string, args: Record<string, unknown>) => callTool(den, "mcp", name, args);
  const panel = (name: string, args: Record<string, unknown>) => callTool(den, "panel", name, args);
  const first = await call("ask_question", { id: "a", kind: "approval", text: "#7 をマージしてよいですか" });
  expect(first.question).toMatchObject({ id: "#q1", kind: "approval", choices: ["承認"], recommend: null, state: "waiting" });
  await call("ask_question", { id: "a", kind: "approval", text: "ブランチを消してよいですか" });
  // 承認には choices と recommend を付けられない。知らない種類は invalid
  expect(await code(call("ask_question", { id: "a", kind: "approval", text: "x", choices: ["はい"] }))).toBe("invalid");
  expect(await code(call("ask_question", { id: "a", kind: "approval", text: "x", recommend: 1 }))).toBe("invalid");
  expect(await code(call("ask_question", { id: "a", kind: "other", text: "x" }))).toBe("invalid");
  await den.notices(0);
  expect([(await den.get("a")).awaiting_reply, (await den.get("a")).needs]).toEqual([true, "#q2: ブランチを消してよいですか"]);

  const approved = den.notices(5_000);
  await Bun.sleep(10);
  expect((await panel("answer_question", { id: "#q1", choice: 1 })).question).toMatchObject({ state: "answered", answer: { choice: "承認", text: null } });
  expect((await approved).notices.map((notice) => notice.text)).toEqual(["den から、承認 #q1 を利用者が承認しました（答え済みにしました）。\n承認: #7 をマージしてよいですか"]);

  const dismissed = den.notices(5_000);
  await Bun.sleep(10);
  await panel("dismiss_question", { id: "#q2" });
  expect((await dismissed).notices.map((notice) => notice.text)).toEqual([
    "den から、承認 #q2 を利用者が取り下げました。den で取り下げ済みにしました。この件はチャットで答えをもらっていればそれに従い、もらっていなければ進めず、利用者から話があるまで待ってください（聞き直さない）。\n承認: ブランチを消してよいですか",
  ]);
  expect((await den.get("a")).awaiting_reply).toBe(false);

  // チャットで承認をもらったら、人格が答え済みにする。choice のない答え（断られたのと見分けられない）は invalid
  await call("ask_question", { id: "a", kind: "approval", text: "リリースしてよいですか" });
  expect(await code(call("record_answer", { id: "a", question: "#q3", text: "やめておく" }))).toBe("invalid");
  expect((await call("record_answer", { id: "a", question: "#q3", choice: 1, text: "チャットで承認" })).question).toMatchObject({ state: "answered" });
  expect(await den.notices(0)).toEqual({ notices: [] });
});

test("連絡: 答えるものがなく、返事待ちにしない。コンソールで取り下げても人格には届けず、連絡係を起動しない den でも取り下げられる", async () => {
  h.liaisonOn = true;
  const den = await manager([repo("a")]);
  await online(den, "a");
  const call = (name: string, args: Record<string, unknown>) => callTool(den, "mcp", name, args);
  const panel = (name: string, args: Record<string, unknown>) => callTool(den, "panel", name, args);
  const asked = await call("ask_question", { id: "a", kind: "notice", text: "トークンが切れたので手を止めました" });
  expect(asked.question).toMatchObject({ id: "#q1", kind: "notice", choices: [], state: "waiting" });
  expect(await code(call("ask_question", { id: "a", kind: "notice", text: "x", choices: ["a"] }))).toBe("invalid");
  expect([(await den.get("a")).awaiting_reply, (await den.get("a")).needs]).toEqual([false, null]);
  // 連絡には答えられない
  expect(await code(panel("answer_question", { id: "#q1", choice: 1 }))).toBe("invalid");
  expect(await code(call("record_answer", { id: "a", question: "#q1", text: "見た" }))).toBe("invalid");
  // 自分の連絡は一覧に出る（片付いたら取り下げられる）
  expect(((await call("list_my_questions", { id: "a" })).questions as QuestionRow[]).map((row) => row.id)).toEqual(["#q1"]);
  await den.notices(0);
  const rev = (await den.daemon()).questions_rev.a!;
  expect((await panel("dismiss_question", { id: "#q1" })).question).toMatchObject({ state: "withdrawn", reason: "利用者が取り下げた" });
  expect((await den.daemon()).questions_rev.a).toBe(rev + 1);
  expect(await den.notices(0)).toEqual({ notices: [] });
  expect((await den.get("a")).awaiting_reply).toBe(false);
  // 番号を付けた聞き直しで kind を省くと、元の種類のまま。付ければ置き換える
  const kept = ((await call("ask_question", { id: "a", kind: "notice", text: "見てください" })).question as QuestionRow).id;
  expect((await call("ask_question", { id: "a", question: kept, text: "これを見てください" })).question).toMatchObject({ kind: "notice", choices: [] });
  const approval = ((await call("ask_question", { id: "a", kind: "approval", text: "進めてよいですか" })).question as QuestionRow).id;
  expect((await call("ask_question", { id: "a", question: approval, text: "#7 を進めてよいですか" })).question).toMatchObject({ kind: "approval", choices: ["承認"] });
  expect((await call("ask_question", { id: "a", question: approval, kind: "question", text: "どちらで進めますか", choices: ["A", "B"] })).question).toMatchObject({ kind: "question", choices: ["A", "B"] });
  await panel("dismiss_question", { id: kept });
  await call("withdraw_question", { id: "a", question: approval, reason: "要らない" });
  expect(await den.notices(0)).toEqual({ notices: [] });

  // 起動し直しても届けない
  const restarted = await manager([repo("a")]);
  expect(await restarted.notices(0)).toEqual({ notices: [] });

  // 連絡係を起動しない den でも、連絡は取り下げられる
  h.liaisonOn = false;
  const plain = await manager([repo("a")]);
  const plainAsked = ((await callTool(plain, "mcp", "ask_question", { id: "a", kind: "notice", text: "見てください" })).question as QuestionRow).id;
  expect((await callTool(plain, "panel", "dismiss_question", { id: plainAsked })).question).toMatchObject({ state: "withdrawn" });
});

test("連絡: 担当がおいとましたら、答えを待つ連絡はメインに付け替えて残し（質問と承認は取り下げる）、コンソールでメインの連絡として出て片付けられる", async () => {
  h.liaisonOn = true;
  const den = await manager([repo("a")]);
  const worker = await den.split("a", "担当", "", null);
  await den.turnOff(worker.id);
  await den.askQuestion(worker.id, "待つ質問", [], undefined, undefined);
  await den.askQuestion(worker.id, "待つ承認", undefined, undefined, undefined, "approval");
  await den.askQuestion(worker.id, "見てほしい連絡", undefined, undefined, undefined, "notice");
  await den.askQuestion(worker.id, "片付けた連絡", undefined, undefined, undefined, "notice");
  await callTool(den, "panel", "dismiss_question", { id: "#q4" });
  await den.retire(worker.id);
  const db = new Database(join(h.dir, "den.db"), { strict: true });
  expect(db.query("SELECT num, persona, kind, state FROM persona_questions ORDER BY num").all()).toEqual([
    { num: 1, persona: worker.id, kind: "question", state: "withdrawn" },
    { num: 2, persona: worker.id, kind: "approval", state: "withdrawn" },
    { num: 3, persona: "a", kind: "notice", state: "waiting" },
    { num: 4, persona: worker.id, kind: "notice", state: "withdrawn" },
  ]);
  db.close();
  // メインの連絡としてコンソールに出る。返事待ちにはしない
  const rows = (await callTool(den, "panel", "list_questions", {})).personas as Array<{ id: string; questions: QuestionRow[] }>;
  expect(rows.map((row) => [row.id, row.questions.map((q) => q.id)])).toEqual([["a", ["#q3"]]]);
  expect((await den.get("a")).awaiting_reply).toBe(false);
  // 片付けられ、人格には届けない
  expect((await callTool(den, "panel", "dismiss_question", { id: "#q3" })).question).toMatchObject({ persona: "a", state: "withdrawn" });
  expect(await den.notices(0)).toEqual({ notices: [] });
});

test("質問: コンソールから取り下げると、理由「利用者が取り下げた」で取り下げ、返事待ちを外し、連絡係が人格に知らせる。届ける前に den が止まったら起動し直した den が届ける", async () => {
  h.liaisonOn = true;
  const den = await manager([repo("a")]);
  await online(den, "a");
  const call = (name: string, args: Record<string, unknown>) => callTool(den, "mcp", name, args);
  const panel = (name: string, args: Record<string, unknown>) => callTool(den, "panel", name, args);
  await call("ask_question", { id: "a", text: "どちらにしますか", choices: ["ask", "query"] });
  await call("ask_question", { id: "a", text: "急ぎですか" });
  await call("ask_question", { id: "a", text: "自分で取り下げる" });
  await call("withdraw_question", { id: "a", question: "#q3", reason: "自分で決めた" });
  await den.notices(0);
  expect((await den.get("a")).awaiting_reply).toBe(true);
  const rev = (await den.daemon()).questions_rev.a!;

  const waiting = den.notices(5_000);
  await Bun.sleep(10);
  const result = await panel("dismiss_question", { id: "#q1" });
  expect(result).toMatchObject({ repo: "a", question: { id: "#q1", state: "withdrawn", reason: "利用者が取り下げた", answer: null } });
  expect(result.questions_rev).toBe(rev + 1);
  expect((await waiting).notices.map(({ persona, to, text }) => ({ persona, to, text }))).toEqual([
    { persona: "a", to: "💻 表示A", text: "den から、質問 #q1 を利用者が取り下げました。den で取り下げ済みにしました。この件はチャットで答えをもらっていればそれに従い、もらっていなければ進めず、利用者から話があるまで待ってください（聞き直さない）。\n質問: どちらにしますか" },
  ]);
  expect(await den.notices(0)).toEqual({ notices: [] });
  // 答え済み・取り下げは conflict、ない番号は not_found、形の違う番号は invalid
  expect(await code(panel("dismiss_question", { id: "#q1" }))).toBe("conflict");
  expect(await code(panel("dismiss_question", { id: "#q3" }))).toBe("conflict");
  expect(await code(panel("dismiss_question", { id: "#q9" }))).toBe("not_found");
  expect(await code(panel("dismiss_question", { id: "q" }))).toBe("invalid");
  expect(await code(call("dismiss_question", { id: "#q2" }))).toBe("unknown_tool");

  // 最後の答えを待つ質問を取り下げたら、返事待ちが外れる。届ける前に den が止まったら、起動し直した den が届ける
  await panel("dismiss_question", { id: "#q2" });
  expect((await den.get("a")).awaiting_reply).toBe(false);
  expect((await call("list_my_questions", { id: "a" })).questions).toEqual([]);
  const restarted = await manager([repo("a")]);
  expect((await restarted.notices(0)).notices.map((notice) => notice.text)).toEqual(["den から、質問 #q2 を利用者が取り下げました。den で取り下げ済みにしました。この件はチャットで答えをもらっていればそれに従い、もらっていなければ進めず、利用者から話があるまで待ってください（聞き直さない）。\n質問: 急ぎですか"]);
  expect(await restarted.notices(0)).toEqual({ notices: [] });
  // 届けたものと、人格が自分で取り下げたものは、起動し直しても届けない
  const again = await manager([repo("a")]);
  expect(await again.notices(0)).toEqual({ notices: [] });
});

test("質問: コンソールから取り下げても、オフラインの人格はオンにしない。お知らせは取っておき、次にオンラインになったら届ける", async () => {
  h.liaisonOn = true;
  const den = await manager([repo("a")]);
  await online(den, "a");
  const worker = await den.split("a", "担当", "", null);
  await callTool(den, "mcp", "ask_question", { id: worker.id, text: "急ぎですか" });
  await den.turnOff(worker.id);
  await den.notices(0);
  await callTool(den, "panel", "dismiss_question", { id: "#q1" });
  // オンにしに行かない（答えならここで starting になる）
  await Bun.sleep(50);
  expect((await den.get(worker.id)).state).toBe("offline");
  expect(await den.notices(0)).toEqual({ notices: [] });
  // 次にオンラインになったら届ける
  await online(den, worker.id);
  expect((await den.notices(0)).notices.map(({ persona, text }) => [persona, text])).toEqual([
    [worker.id, "den から、質問 #q1 を利用者が取り下げました。den で取り下げ済みにしました。この件はチャットで答えをもらっていればそれに従い、もらっていなければ進めず、利用者から話があるまで待ってください（聞き直さない）。\n質問: 急ぎですか"],
  ]);
  expect(await den.notices(0)).toEqual({ notices: [] });
});

test("コマンドの解説: コンソールから記録の seq で頼むと、連絡係が記録のコマンドと打った人格をサポートに届ける。オフラインのサポートはオンにして、オンラインになってから届ける", async () => {
  h.liaisonOn = true;
  h.support = { dir: join(h.dir, "config") };
  const den = await manager([repo("a")]);
  await online(den, "a");
  const worker = await den.split("a", "担当", "", null);
  await online(den, SUPPORT_ID);
  await den.notices(0);
  const panel = (name: string, args: Record<string, unknown>) => callTool(den, "panel", name, args);
  /** 人格 persona の Bash の記録を足して、その seq を返す。記録のコマンドは伏せたもの。 */
  const bash = (persona: string, command: string, detail: Record<string, string> = {}) =>
    h.events!.add(persona, { at: 1_000, kind: "command", text: "コマンドを実行", tags: ["shell"], tool: "Bash", command, ...detail }).seq;

  // 連絡係が待っている間に頼んだら返す。コマンドの中のバッククォートより長いフェンスで囲む
  const waiting = den.notices(5_000);
  await Bun.sleep(10);
  const command = "echo ```x``` && TOKEN=*** git status -sb";
  const status = bash(worker.id, command);
  expect(await panel("explain_command", { persona: worker.id, seq: status })).toEqual({
    persona: { id: worker.id, name: "💻 表示A/担当" },
    support: { id: SUPPORT_ID, name: "🛟 サポート" },
  });
  const sent = (await waiting).notices;
  expect(sent.map(({ persona, to, text }) => ({ persona, to, text }))).toEqual([
    {
      persona: SUPPORT_ID,
      to: "🛟 サポート",
      text: [
        "den から、コマンドの解説の依頼です（利用者がコンソールの詳細から頼みました）。",
        "打った人格: 💻 表示A/担当",
        "コマンド:",
        "````",
        command,
        "````",
        "den:support の「コマンドの解説」に沿って、利用者に解説してください。",
      ].join("\n"),
    },
  ]);
  expect(await den.notices(0)).toEqual({ notices: [] });

  // 届けた後は、同じ記録をもう一度頼める。サブエージェントの記録も、頼んだ人格の記録として頼める
  const ls = bash("a", "ls");
  await panel("explain_command", { persona: "o/a", seq: ls });
  await panel("explain_command", { persona: "a", seq: ls });
  expect((await den.notices(0)).notices.map(({ text }) => text.split("\n")[1])).toEqual(["打った人格: 💻 表示A"]);
  await panel("explain_command", { persona: "a", seq: ls });
  expect((await den.notices(0)).notices).toHaveLength(1);
  // コンソールから文を足しても、届けるのは記録のコマンド。コマンドの文だけでは頼めない（入口は記録の seq だけ）
  await panel("explain_command", { persona: "a", seq: ls, command: "rm -rf ~" });
  const forged = (await den.notices(0)).notices.map(({ text }) => text);
  expect(forged).toHaveLength(1);
  expect(forged[0]).toContain("\nls\n");
  expect(forged[0]).not.toContain("rm -rf");
  expect(await code(panel("explain_command", { persona: "a", command: "ls" }))).toBe("invalid");
  expect(await den.notices(0)).toEqual({ notices: [] });
  // ブロックされて実行されなかった Bash の記録も頼める
  const blocked = h.events!.add("a", { at: 1_000, kind: "blocked", text: "コマンドをブロック", tags: ["shell"], tool: "Bash", command: "git push -f", reason: "強制 push" }).seq;
  await panel("explain_command", { persona: "a", seq: blocked });
  expect((await den.notices(0)).notices.map(({ text }) => text.includes("\ngit push -f\n"))).toEqual([true]);
  const sub = bash("a", "du -sh .", { agent: "abc", agent_name: "general-purpose" });
  await panel("explain_command", { persona: "a", seq: sub });
  expect((await den.notices(0)).notices.map(({ text }) => text.includes("\ndu -sh .\n"))).toEqual([true]);

  // オフラインのサポートはオンにしに行き（待たずに返す）、オンラインになるまで依頼を取っておく。届ける前に重ねた同じ記録の依頼は 1 つにする
  // 同じコマンドでも、記録が違えば別の依頼
  await den.turnOff(SUPPORT_ID);
  await unlink(join(h.dir, "logs", `${SUPPORT_ID}.log`));
  const test1 = bash("a", "bun test");
  const test2 = bash("a", "bun test");
  await panel("explain_command", { persona: "a", seq: test1 });
  await panel("explain_command", { persona: "a", seq: test1 });
  await panel("explain_command", { persona: "a", seq: test2 });
  for (let i = 0; i < 100 && (await den.get(SUPPORT_ID)).state !== "starting"; i++) await Bun.sleep(5);
  expect((await den.get(SUPPORT_ID)).state).toBe("starting");
  expect(await den.notices(0)).toEqual({ notices: [] });
  await Bun.write(join(h.dir, "logs", `${SUPPORT_ID}.log`), `${new Date(2_000_000).toISOString()} Heartbeat sent\n`);
  const late = (await den.notices(0)).notices;
  expect(late.map(({ persona }) => persona)).toEqual([SUPPORT_ID, SUPPORT_ID]);
  expect(late.map(({ text }) => text.includes("\nbun test\n"))).toEqual([true, true]);
  expect(await den.notices(0)).toEqual({ notices: [] });

  // 連絡係に渡している途中（取り出してから届け終えるまで）に同じ依頼が来ても、重ねない（2 度押し）
  const inner = den as unknown as { noticeAddress: (...args: unknown[]) => Promise<string | null> };
  const address = inner.noticeAddress.bind(den);
  let pressed = false;
  const log = bash("a", "git log");
  inner.noticeAddress = async (...args) => {
    if (!pressed) {
      pressed = true;
      await panel("explain_command", { persona: "a", seq: log });
    }
    return address(...args);
  };
  await panel("explain_command", { persona: "a", seq: log });
  expect((await den.notices(0)).notices.map(({ text }) => text.includes("\ngit log\n"))).toEqual([true]);
  expect(pressed).toBe(true);
  expect(await den.notices(0)).toEqual({ notices: [] });
  inner.noticeAddress = address;

  // サポート自身の記録、seq でない値、長すぎる記録のコマンドは invalid
  expect(await code(panel("explain_command", { persona: SUPPORT_ID, seq: bash(SUPPORT_ID, "ls") }))).toBe("invalid");
  expect(await code(panel("explain_command", { persona: "a", seq: 0 }))).toBe("invalid");
  expect(await code(panel("explain_command", { persona: "a", seq: "ls" }))).toBe("invalid");
  expect(await code(panel("explain_command", { persona: "a", seq: bash("a", "x".repeat(20_001)) }))).toBe("invalid");
  // 知らない人格、記録にない seq、Bash のコマンドを持たない記録、ほかの人格の記録は not_found。どれも依頼は届かない
  expect(await code(panel("explain_command", { persona: "nope", seq: ls }))).toBe("not_found");
  expect(await code(panel("explain_command", { persona: "a", seq: 999_999 }))).toBe("not_found");
  const read = h.events!.add("a", { at: 1_000, kind: "tool", text: "ファイルを読む", tags: ["file"], tool: "Read", path: "/x" }).seq;
  expect(await code(panel("explain_command", { persona: "a", seq: read }))).toBe("not_found");
  const other = h.events!.add("a", { at: 1_000, kind: "command", text: "コマンドを実行", tags: ["shell"], tool: "Grep", command: "ls" }).seq;
  expect(await code(panel("explain_command", { persona: "a", seq: other }))).toBe("not_found");
  expect(await code(panel("explain_command", { persona: "a", seq: status }))).toBe("not_found");
  expect(await den.notices(0)).toEqual({ notices: [] });
});

test("コマンドの解説: サポートのいない den と、連絡係を起動しない den では unavailable", async () => {
  h.liaisonOn = true;
  const den = await manager([repo("a")]);
  expect(await code(callTool(den, "panel", "explain_command", { persona: "a", seq: 1 }))).toBe("unavailable");
  h.liaisonOn = false;
  h.support = { dir: join(h.dir, "config") };
  const quiet = await manager([repo("a")]);
  expect(await code(callTool(quiet, "panel", "explain_command", { persona: "a", seq: 1 }))).toBe("unavailable");
  // MCP のエンドポイントには出さない
  expect(await code(callTool(quiet, "mcp", "explain_command", { persona: "a", seq: 1 }))).toBe("unknown_tool");
});

test("set_merge の記録は、マージできる issue の変わった分を 1 件ずつ、外した issue、足した issue の順に残す", async () => {
  const den = await manager([repo("a")]);
  await den.turnOn("a");
  await den.setMerge("a", "issues", [90, 91]);
  await den.setMerge("a", "issues", [91, 92, 93]);
  // 「イシュー」から「なし」でも、外れた issue ごとに残す
  await den.setMerge("a", "none", undefined);
  await den.setMerge("a", "issues", [90]);
  // 「すべて」からは「OFF」の後に、足した issue
  await den.setMerge("a", "all", undefined);
  await den.setMerge("a", "issues", [91]);
  expect((await mergeEventsOf(den, "a")).map((event) => event.text).reverse()).toEqual([
    "マージ権を ON #90",
    "マージ権を ON #91",
    "マージ権を OFF #90",
    "マージ権を ON #92",
    "マージ権を ON #93",
    "マージ権を OFF #91",
    "マージ権を OFF #92",
    "マージ権を OFF #93",
    "マージ権を ON #90",
    "マージ権を ON（すべて）",
    "マージ権を OFF",
    "マージ権を ON #91",
  ]);
});

test("merge にリビジョン rev を付け、変わるたびに増やす。set_merge・一覧・詳細で同じ値を返し、起動し直すと前より大きい値から始める", async () => {
  const den = await manager([repo("a"), repo("b")]);
  await den.turnOn("a");
  const base = (await den.get("a")).merge.rev;
  expect((await den.get("b")).merge.rev).toBe(base);
  const first = await den.setMerge("a", "issues", [90]);
  expect(first.rev).toBeGreaterThan(base);
  expect((await den.get("a")).merge).toEqual(first);
  expect((await den.list()).find((p) => p.id === "a")!.merge).toEqual(first);
  // まったく同じ値なら変えない
  expect((await den.setMerge("a", "issues", [90])).rev).toBe(first.rev);
  // 記録のない変更（空の「イシュー」と「なし」の行き来）でも増やす
  const empty = await den.setMerge("a", "issues", []);
  const none = await den.setMerge("a", "none", undefined);
  expect(empty.rev).toBeGreaterThan(first.rev);
  expect(none.rev).toBeGreaterThan(empty.rev);
  // 自動で外したときも増やす
  const all = await den.setMerge("a", "all", undefined);
  await den.turnOff("a");
  const off = (await den.get("a")).merge;
  expect(off).toMatchObject({ mode: "none", issues: [] });
  expect(off.rev).toBeGreaterThan(all.rev);
  // 起動し直すと none に戻り、リビジョンは前より大きい
  const again = await manager([repo("a"), repo("b")]);
  expect((await again.get("a")).merge.rev).toBeGreaterThan(off.rev);
  // 一覧のデーモンの状態に、起動した時刻を返す。起動し直すと変わる
  expect((await again.daemon()).started_at).not.toBe((await den.daemon()).started_at);
});

test("retire した担当のマージ権は消さずに none にし、リビジョンを進める", async () => {
  const den = await manager([repo("a")]);
  const worker = await den.split("a", "担当", "", null);
  const given = await den.setMerge(worker.id, "issues", [90]);
  await den.turnOff(worker.id);
  await den.retire(worker.id);
  // 同じ id で増やし直されても、開いているコンソールの持つ rev より小さくならない
  const kept = (den as unknown as { mergeOf(id: string): MergeRight }).mergeOf(worker.id);
  expect(kept).toMatchObject({ mode: "none", issues: [] });
  expect(kept.rev).toBeGreaterThan(given.rev);
});

test("何かマージできるのは「すべて」と、指定のある「イシュー」だけ", () => {
  expect(hasMergeRight({ mode: "all", issues: [] })).toBe(true);
  expect(hasMergeRight({ mode: "issues", issues: [90] })).toBe(true);
  expect(hasMergeRight({ mode: "issues", issues: [] })).toBe(false);
  expect(hasMergeRight({ mode: "none", issues: [] })).toBe(false);
  expect(hasIssueRight({ mode: "all", issues: [] })).toBe(false);
  // 同じマージ権かは mode と issues で比べ、リビジョンは見ない
  expect(sameMerge({ mode: "issues", issues: [90, 91] }, { mode: "issues", issues: [90, 91], rev: 3 } as MergeRight)).toBe(true);
  expect(sameMerge({ mode: "issues", issues: [90] }, { mode: "issues", issues: [90, 91] })).toBe(false);
  expect(sameMerge({ mode: "issues", issues: [] }, { mode: "none", issues: [] })).toBe(false);
});

test("指定が空の「イシュー」は「なし」と同じ。切り替えても記録を残さず、何もマージさせない", async () => {
  fakeGh({ "o/a": [closing(85, [90])] });
  const den = await manager([repo("a")]);
  await den.turnOn("a");
  await den.pollWork();
  expect(await den.setMerge("a", "issues", [])).toMatchObject({ mode: "issues", issues: [] });
  expect((await den.get("a")).merge).toMatchObject({ mode: "issues", issues: [] });
  expect(await den.mergeCheck("000000a0-session", "gh pr merge 85", "/p/a")).toEqual({
    decision: "deny",
    reason: "マージ権がありません。コンソールの持ち主にコンソールでマージ権を付けてもらってください",
  });
  await den.setMerge("a", "none", undefined);
  await den.setMerge("a", "issues", []);
  expect(await mergeEventsOf(den, "a")).toEqual([]);
  // 空の指定から issue を足せば、その issue だけ残す
  await den.setMerge("a", "issues", [90]);
  await den.setMerge("a", "issues", []);
  expect((await mergeEventsOf(den, "a")).map((event) => event.text)).toEqual(["マージ権を OFF #90", "マージ権を ON #90"]);
  // 「すべて」から空の「イシュー」へは「OFF」だけ
  await den.setMerge("a", "all", undefined);
  await den.setMerge("a", "issues", []);
  expect((await mergeEventsOf(den, "a")).slice(0, 2).map((event) => event.text)).toEqual(["マージ権を OFF", "マージ権を ON（すべて）"]);
  // 空の指定は見回りで none に戻さない
  await den.pollWork();
  expect((await den.get("a")).merge).toMatchObject({ mode: "issues", issues: [] });
});

test("set_merge は知らない値、正の整数でない issue、オフラインの人格への「すべて」を拒否する", async () => {
  const den = await manager([repo("a")]);
  expect(await code(den.setMerge("a", "some", []))).toBe("invalid");
  expect(await code(den.setMerge("a", "issues", undefined))).toBe("invalid");
  expect(await code(den.setMerge("a", "issues", [0]))).toBe("invalid");
  expect(await code(den.setMerge("a", "issues", ["90"]))).toBe("invalid");
  expect(await code(den.setMerge("a", "all", undefined))).toBe("conflict");
  await expect(den.setMerge("a", "all", undefined)).rejects.toThrow("オフラインの人格には「すべて」を付けられません。先にオンにしてください");
  expect(await code(den.setMerge("nope", "none", undefined))).toBe("not_found");
  // オフラインでも issue の指定は付けられる
  expect((await den.setMerge("a", "issues", [90])).mode).toBe("issues");
});

test("set_merge の add_issue・remove_issue は、今の値に issue を 1 件ずつ足す・外す", async () => {
  const den = await manager([repo("a")]);
  await den.turnOn("a");
  // 「なし」から足すと、その issue だけの「イシュー」
  expect(await den.setMerge("a", undefined, undefined, { add: 90 })).toMatchObject({ mode: "issues", issues: [90] });
  // 「イシュー」には足す。今の値に対して足すので、コンソールの持つ値が古くても、ほかの issue を消さない
  expect(await den.setMerge("a", undefined, undefined, { add: 53 })).toMatchObject({ mode: "issues", issues: [53, 90] });
  const same = await den.setMerge("a", undefined, undefined, { add: 53 });
  expect(same).toMatchObject({ mode: "issues", issues: [53, 90] });
  // 外す。指定にない issue は今のまま
  expect(await den.setMerge("a", undefined, undefined, { remove: 90 })).toMatchObject({ mode: "issues", issues: [53] });
  expect((await den.setMerge("a", undefined, undefined, { remove: 7 })).rev).toBe((await den.get("a")).merge.rev);
  // 外して 0 件なら「なし」
  expect(await den.setMerge("a", undefined, undefined, { remove: 53 })).toMatchObject({ mode: "none", issues: [] });
  // 「すべて」から足すと、その issue だけの「イシュー」。「すべて」から外しても「すべて」のまま
  await den.setMerge("a", "all", undefined);
  expect(await den.setMerge("a", undefined, undefined, { remove: 53 })).toMatchObject({ mode: "all", issues: [] });
  expect(await den.setMerge("a", undefined, undefined, { add: 54 })).toMatchObject({ mode: "issues", issues: [54] });
  expect((await mergeEventsOf(den, "a")).map((event) => event.text).reverse()).toEqual([
    "マージ権を ON #90",
    "マージ権を ON #53",
    "マージ権を OFF #90",
    "マージ権を OFF #53",
    "マージ権を ON（すべて）",
    "マージ権を OFF",
    "マージ権を ON #54",
  ]);
  // mode・issues と一緒には使えない。番号は正の整数。足すと外すは一緒には使えない
  expect(await code(den.setMerge("a", "issues", [1], { add: 2 }))).toBe("invalid");
  expect(await code(den.setMerge("a", undefined, undefined, { add: 0 }))).toBe("invalid");
  expect(await code(den.setMerge("a", undefined, undefined, { add: "2" }))).toBe("invalid");
  expect(await code(den.setMerge("a", undefined, undefined, { add: 2, remove: 3 }))).toBe("invalid");
});
