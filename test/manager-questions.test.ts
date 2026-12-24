// manager のテスト: list_issues・request_review・質問と承認と連絡・コマンドの解説。下ごしらえは manager-harness.ts。
import { expect, spyOn, test } from "bun:test";
import { Database } from "bun:sqlite";
import { unlink } from "node:fs/promises";
import { join } from "node:path";
import { type IssueListItem, reviewText } from "../src/desk/issue-desk.ts";
import { Manager } from "../src/manager.ts";
import { NAP_TEXT } from "../src/state/notice-queue.ts";
import { SUPPORT_ID } from "../src/config/support.ts";
import { callTool } from "../src/mcp/tools.ts";
import { append, bash, bashResult, closing, code, fakeGh, h, issue, issueLookup, issueNode, madeNode, manager, noticeText, online, profileDir, repo, statusOf, useManagerHarness } from "./manager-harness.ts";

useManagerHarness();

test("list_issues は、open な issue の段階・キューの位置・対応中・閉じる PR・許可リストを list_work と同じに返し、外からの issue は番号と段階だけ", async () => {
  const labeled = (number: number) => ({ ...issue(number, "OPEN"), title: `秘密 ${number}`, labels: { nodes: [{ name: "bug" }] }, assignees: { nodes: [{ login: "alice" }] } });
  fakeGh({ "o/a": [closing(20, [3]), closing(21, [3], "CLOSED")] }, { "o/a": [labeled(5), labeled(3), labeled(1), labeled(2), issue(4, "CLOSED")] });
  const den = await manager([repo("a")]);
  await den.powerDesk.turnOn("a");
  // 問い合わせる前は空
  expect(await den.issueDesk.listIssues("a", undefined, {})).toEqual({ id: "a", repo: "a", repo_full: "o/a", issues_at: null, pulls_at: null, issues: [] });
  await den.githubDesk.pollWork();
  for (const n of [1, 2, 3]) await den.issueDesk.acceptIssue("a", n);
  await den.issueDesk.setLater("a", 1, true);
  await den.queueDesk.queueIssue("a", 2, undefined);
  await den.queueDesk.setActive("a", 3, true);
  await den.mergeDesk.setMerge("a", "issues", [3]);
  const all = (await callTool(den, "mcp", "list_issues", { id: "a" })) as Awaited<ReturnType<Manager["issueDesk"]["listIssues"]>>;
  const work = await den.issueDesk.work("a");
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
  expect((await den.issueDesk.listIssues("a", "O/A", { state: "ready" })).issues.map((row) => row.number)).toEqual([2, 3]);
  expect((await den.issueDesk.listIssues("a", undefined, { owner: "a" })).issues.map((row) => row.number)).toEqual([2, 3]);
  // owner は owner/repo（そのメイン）でも
  expect((await callTool(den, "mcp", "list_issues", { id: "o/a", owner: "o/a" }) as { issues: IssueListItem[] }).issues.map((row) => row.number)).toEqual([2, 3]);
  expect(await code(den.issueDesk.listIssues("a", undefined, { owner: "nobody" }))).toBe("not_found");
  expect((await den.issueDesk.listIssues("a", "a", { issues: [5, 1, 4] })).issues.map((row) => row.number)).toEqual([1, 5]);
  expect((await den.issueDesk.listIssues("a", undefined, { state: "external", owner: "a" })).issues).toEqual([]);
  expect(await code(callTool(den, "mcp", "list_issues", { id: "a", state: "now" }))).toBe("invalid");
  expect(await code(callTool(den, "mcp", "list_issues", { id: "a", issues: [0] }))).toBe("invalid");
  expect(await code(den.issueDesk.listIssues("a", "nope", {}))).toBe("not_found");
});

test("request_review: 要検討の issue の検討を、立てた人格（オフラインならオンにして）に連絡係で頼み、メインの記録に残す。状態は要検討のまま", async () => {
  fakeGh({}, { "o/a": [issueNode(1), issueNode(2)] });
  issueLookup({ 8: "OPEN" });
  h.liaisonOn = true;
  const den = await manager([repo("a")]);
  await online(den, "a");
  await den.githubDesk.pollWork();
  const worker = await den.powerDesk.split("a", "担当", "", null);
  const session = (await den.eventDesk.get(worker.id)).session_id!;
  // 担当が #8 を立てた。#1 は人格以外が立てた
  await append("a", session, bash("c1", "gh issue create -t x -b y"), bashResult("c1", "https://github.com/o/a/issues/8"));
  await den.issueDesk.setLater("a", 8, true);
  await den.issueDesk.acceptIssue("a", 1);
  await den.issueDesk.setLater("a", 1, true);
  // Ready（#2 は外から、#1 を戻す前に試す）・外からの issue には頼めない
  expect(await code(den.issueDesk.requestReview("a", 2))).toBe("conflict");
  await den.issueDesk.acceptIssue("a", 2);
  expect(await code(den.issueDesk.requestReview("a", 2))).toBe("conflict");
  expect(await code(den.issueDesk.requestReview("a", 0))).toBe("invalid");
  expect(await code(den.issueDesk.requestReview("nope", 8))).toBe("not_found");
  await den.noticeDesk.notices(0);
  // オフラインの担当はオンにしてから頼む。オンラインになるまでお知らせは取っておく
  await den.powerDesk.turnOff(worker.id);
  expect((await den.eventDesk.get(worker.id)).state).toBe("offline");
  const rev = (await den.issueDesk.work("a")).work_rev;
  // 立てた人格の分かっている #8 では、トランスクリプトを読み直さない
  const inner = den.transcriptDesk;
  const catchUp = inner.catchUpTranscripts.bind(inner);
  let reads = 0;
  inner.catchUpTranscripts = async (record) => {
    reads++;
    return catchUp(record);
  };
  expect(await den.issueDesk.requestReview("a", 8)).toEqual({ repo: "a", repo_full: "o/a", issue: 8, persona: { id: worker.id, name: "表示A/担当" } });
  expect(reads).toBe(0);
  expect((await den.eventDesk.get(worker.id)).state).toBe("starting");
  expect(await den.noticeDesk.notices(0)).toEqual({ notices: [] });
  await Bun.write(join(h.dir, "logs", `${worker.id}.log`), `${new Date(2_000_000).toISOString()} Heartbeat sent\n`);
  const sent = (await den.noticeDesk.notices(0)).notices;
  // お知らせにはタイトルを入れない（持っている結果のタイトルは古いことも、外から書き換えられることもある）
  expect(sent).toEqual([{ persona: worker.id, to: "💻 表示A/担当", address: expect.any(String), text: reviewText(8, "https://github.com/o/a/issues/8") }]);
  expect(sent[0]!.text).toBe("den から、検討の依頼です。\n#8（https://github.com/o/a/issues/8）を、利用者と決めることを整理して相談してください。利用者が Ready にすると決めたら、set_later で later: false にしてください。");
  expect(await den.noticeDesk.notices(0)).toEqual({ notices: [] });
  // 立てた人格の分からない #1 はメインに頼む。届ける前に 2 回頼んでも、お知らせは 1 通
  expect((await den.issueDesk.requestReview("O/A", 1)).persona).toEqual({ id: "a", name: "表示A" });
  expect(reads).toBe(1);
  await den.issueDesk.requestReview("a", 1);
  expect((await den.noticeDesk.notices(0)).notices.map(({ persona, text }) => [persona, text])).toEqual([["a", reviewText(1, "https://github.com/o/a/issues/1")]]);
  // 状態とリビジョンは変えず、メインの記録に残す
  expect(await statusOf(den)).toEqual([[1, "later"], [2, "now"]]);
  expect((await den.issueDesk.work("a")).work_rev).toBe(rev);
  expect((await den.eventDesk.get("a")).events.filter((event) => event.text.includes("の検討を")).map(({ text, url, tags }) => ({ text, url, tags }))).toEqual([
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
  await den.githubDesk.pollWork();
  const worker = await den.powerDesk.split("a", "担当", "", null);
  await Bun.write(join(h.dir, "logs", `${worker.id}.log`), `${new Date(2_000_000).toISOString()} Heartbeat sent\n`);
  await den.issueDesk.acceptIssue("a", 9);
  await den.issueDesk.setLater("a", 9, true);
  // 担当が URL を出さずに #9 を立てていた（まだ読んでいない）
  await append("a", (await den.eventDesk.get(worker.id)).session_id!, bash("c1", "gh issue create -t 相談 -b y | tail -1"), bashResult("c1", "9"));
  expect((await den.issueDesk.requestReview("a", 9)).persona.id).toBe(worker.id);
});

test("request_review: ほかのリポジトリの人格が立てた issue は、issue のあるリポジトリのメインに頼む。created_by はそのまま返す", async () => {
  fakeGh({}, { "o/a": [issueNode(7), issueNode(8), issueNode(9)] });
  h.liaisonOn = true;
  const den = await manager([repo("a"), repo("b")]);
  await online(den, "a");
  await online(den, "b");
  await den.githubDesk.pollWork();
  const worker = await den.powerDesk.split("a", "担当", "", null);
  const other = await den.powerDesk.split("b", "担当", "", null);
  for (const id of [worker.id, other.id]) await Bun.write(join(h.dir, "logs", `${id}.log`), `${new Date(2_000_000).toISOString()} Heartbeat sent\n`);
  // b の担当が o/a に #7 を、b のメインが #8 を立て、a の担当が #9 を立てた
  await append("b", (await den.eventDesk.get(other.id)).session_id!, bash("c0", "gh issue create -R o/a -t x -b y"), bashResult("c0", "https://github.com/o/a/issues/7"));
  await append("b", (await den.eventDesk.get("b")).session_id!, bash("c1", "gh issue create -R o/a -t x -b y"), bashResult("c1", "https://github.com/o/a/issues/8"));
  await append("a", (await den.eventDesk.get(worker.id)).session_id!, bash("c2", "gh issue create -t x -b y"), bashResult("c2", "https://github.com/o/a/issues/9"));
  for (const number of [7, 8, 9]) await den.issueDesk.setLater("a", number, true);
  const created = (await den.issueDesk.work("a")).issues.map(({ number, created_by }) => [number, created_by?.id ?? null]);
  expect(created).toEqual([[7, other.id], [8, "b"], [9, worker.id]]);
  expect((await den.issueDesk.requestReview("a", 7)).persona).toEqual({ id: "a", name: "表示A" });
  expect((await den.issueDesk.requestReview("a", 8)).persona).toEqual({ id: "a", name: "表示A" });
  expect((await den.issueDesk.requestReview("a", 9)).persona.id).toBe(worker.id);
});

test("request_review: 連絡係を起動しない den（DEN_LIAISON=false）では unavailable で断り、記録も残さない", async () => {
  fakeGh({}, { "o/a": [issueNode(1)] });
  const den = await manager([repo("a")]);
  await online(den, "a");
  await den.githubDesk.pollWork();
  await den.issueDesk.acceptIssue("a", 1);
  await den.issueDesk.setLater("a", 1, true);
  expect(await code(den.issueDesk.requestReview("a", 1))).toBe("unavailable");
  expect((await den.eventDesk.get("a")).events.some((event) => event.text.includes("の検討を"))).toBe(false);
  expect(await den.noticeDesk.notices(0)).toEqual({ notices: [] });
});

test("request_review: 連絡係が待っている間に頼んだら返す", async () => {
  fakeGh({}, { "o/a": [issueNode(1)] });
  h.liaisonOn = true;
  const den = await manager([repo("a")]);
  await online(den, "a");
  await den.githubDesk.pollWork();
  await den.issueDesk.acceptIssue("a", 1);
  await den.issueDesk.setLater("a", 1, true);
  await den.noticeDesk.notices(0);
  const waiting = den.noticeDesk.notices(5_000);
  await Bun.sleep(10);
  await den.issueDesk.requestReview("a", 1);
  expect((await waiting).notices.map((notice) => notice.text)).toEqual([reviewText(1, "https://github.com/o/a/issues/1")]);
});

type QuestionRow = { id: string; persona: string; text: string; choices: string[]; state: string; answer: { choice: string | null; text: string | null } | null; reason: string | null; created_at: number; asked_at: number; updated_at: number };

test("record_slip: 人格が自分の失敗を記録に残すと、目立つタグ（alert）で人格の記録とホームのタイムラインに出る。文は伏せて 1 行にする（#1043）", async () => {
  const den = await manager([repo("a")]);
  const call = (name: string, args: Record<string, unknown>) => callTool(den, "mcp", name, args);
  const fails = (name: string, args: Record<string, unknown>) => code(call(name, args));
  const slip = await call("record_slip", { id: "O/A", text: " 頼まれていない #7 を\n作成した token=abcdef123456 " });
  expect(slip).toMatchObject({ id: "a", text: "頼まれていない #7 を 作成した token=***" });
  const row = (await den.eventDesk.timeline()).events.find((event) => event.seq === slip.seq);
  expect(row).toMatchObject({ kind: "slip", tags: ["claude", "alert"], persona: "a", repo: "a", text: slip.text });
  expect((await den.eventDesk.get("a")).events.find((event) => event.seq === slip.seq)).toMatchObject({ kind: "slip" });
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
  const add = den.meetingDesk.addReportNotice.bind(den.meetingDesk);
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
  const worker = await den.powerDesk.split("a", "担当", "", null);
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
  const worker = await den.powerDesk.split("a", "担当", "", null);
  const call = (name: string, args: Record<string, unknown>) => callTool(den, "mcp", name, args);
  const panel = (name: string, args: Record<string, unknown>) => callTool(den, "panel", name, args);
  await call("ask_question", { id: "a", text: "どちらにしますか", choices: ["ask", "query"] });
  await call("ask_question", { id: worker.id, text: "急ぎですか", choices: ["急ぐ", "急がない"] });
  await call("ask_question", { id: "a", text: "自由に" });
  await den.noticeDesk.notices(0);

  // 連絡係が待っている間に答えたら返す
  const waiting = den.noticeDesk.notices(5_000);
  await Bun.sleep(10);
  const result = await panel("answer_question", { id: "#q1", choice: "query" });
  expect(result).toMatchObject({ repo: "a", question: { id: "#q1", state: "answered", answer: { choice: "query", text: null } } });
  const sent = (await waiting).notices;
  expect(sent.map(({ persona, to, text }) => ({ persona, to, text }))).toEqual([
    { persona: "a", to: "💻 表示A", text: "den から、質問 #q1 への利用者の答えです（答え済みにしました）。\n質問: どちらにしますか\n選んだ選択肢: 2. query" },
  ]);
  expect(await den.noticeDesk.notices(0)).toEqual({ notices: [] });
  expect(await code(panel("answer_question", { id: "#q1", choice: 1 }))).toBe("conflict");
  // choice がない、自由な文（text）を渡した、選択肢のない質問は invalid で、答えを待ったまま
  expect(await code(panel("answer_question", { id: "#q2" }))).toBe("invalid");
  expect(await code(panel("answer_question", { id: "#q2", text: "急がない" }))).toBe("invalid");
  expect(await code(panel("answer_question", { id: "#q2", choice: 2, text: "急がない" }))).toBe("invalid");
  expect(await code(panel("answer_question", { id: "#q3", choice: 1 }))).toBe("invalid");
  expect(((await call("list_my_questions", { id: "a" })).questions as QuestionRow[]).map((row) => [row.id, row.state])).toEqual([["#q3", "waiting"]]);
  expect(await code(panel("answer_question", { id: "#q9", choice: 1 }))).toBe("not_found");

  // オフラインの担当はオンにしに行き、オンラインになるまで答えを取っておく
  await den.powerDesk.turnOff(worker.id);
  await panel("answer_question", { id: "#q2", choice: 2 });
  // オンにするのは待たずに返す
  for (let i = 0; i < 100 && (await den.eventDesk.get(worker.id)).state !== "starting"; i++) await Bun.sleep(5);
  expect((await den.eventDesk.get(worker.id)).state).toBe("starting");
  expect(await den.noticeDesk.notices(0)).toEqual({ notices: [] });
  expect(((await call("list_my_questions", { id: worker.id })).questions as unknown[]).length).toBe(0);
  await Bun.write(join(h.dir, "logs", `${worker.id}.log`), `${new Date(2_000_000).toISOString()} Heartbeat sent\n`);
  expect((await den.noticeDesk.notices(0)).notices.map(({ persona, text }) => [persona, text])).toEqual([
    [worker.id, "den から、質問 #q2 への利用者の答えです（答え済みにしました）。\n質問: 急ぎですか\n選んだ選択肢: 2. 急がない"],
  ]);

  // 届けた答えは、起動し直しても届け直さない
  const restarted = await manager([repo("a")]);
  expect(await restarted.noticeDesk.notices(0)).toEqual({ notices: [] });
});

test("質問: コンソールから答えて届ける前に den が止まったら、起動し直した den が届ける", async () => {
  h.liaisonOn = true;
  const den = await manager([repo("a")]);
  await online(den, "a");
  await callTool(den, "mcp", "ask_question", { id: "a", text: "どうしますか", choices: ["任せる", "待つ"] });
  await callTool(den, "panel", "answer_question", { id: "#q1", choice: 1 });
  // 待たずに走らせたオンにするが終わるのを待つ（ロックの後ろに並ぶ）
  await den.powerDesk.turnOn("a");
  const restarted = await manager([repo("a")]);
  expect((await restarted.noticeDesk.notices(0)).notices.map((notice) => notice.text)).toEqual(["den から、質問 #q1 への利用者の答えです（答え済みにしました）。\n質問: どうしますか\n選んだ選択肢: 1. 任せる"]);
  expect(await restarted.noticeDesk.notices(0)).toEqual({ notices: [] });
});

test("質問: コンソールからの答えは、人格が一覧にいない間（リポジトリのディレクトリが一時ない）も捨てずに取っておき、戻ったら届ける", async () => {
  h.liaisonOn = true;
  let gone = false;
  const den = await manager(async () => [gone ? { ...repo("a"), path: "/p/missing" } : repo("a")]);
  await online(den, "a");
  await callTool(den, "mcp", "ask_question", { id: "a", text: "どうしますか", choices: ["任せる"] });
  await den.noticeDesk.notices(0);
  // 答えた後、届ける前にディレクトリが消えた
  await callTool(den, "panel", "answer_question", { id: "#q1", choice: 1 });
  await den.powerDesk.turnOn("a"); // 待たずに走らせたオンにするが終わるのを待つ
  gone = true;
  expect(await den.noticeDesk.notices(0)).toEqual({ notices: [] });
  gone = false;
  expect((await den.noticeDesk.notices(0)).notices.map((notice) => notice.persona)).toEqual(["a"]);
  expect(await den.noticeDesk.notices(0)).toEqual({ notices: [] });
});

test("連絡係のお知らせ: プロファイルの 1 つで claude agents が失敗しても、ほかのプロファイルの人格には届け、失敗した分は取っておいて後で届ける（#1498）", async () => {
  await Bun.write(join(profileDir("acme"), ".claude.json"), "{}");
  h.liaisonOn = true;
  const den = await manager([repo("a"), repo("b", "acme")]);
  for (const id of ["a", "b"]) {
    await online(den, id);
    await callTool(den, "mcp", "ask_question", { id, text: "どうしますか", choices: ["任せる"] });
  }
  await den.noticeDesk.notices(0);
  await callTool(den, "panel", "answer_question", { id: "#q1", choice: 1 });
  await callTool(den, "panel", "answer_question", { id: "#q2", choice: 1 });
  // 待たずに走らせたオンにするが終わるのを待つ
  await den.powerDesk.turnOn("a");
  await den.powerDesk.turnOn("b");
  // マージ権のお知らせと、オフラインなら捨てるひと眠りの依頼も、失敗したプロファイルの分は取っておく
  await den.mergeDesk.setMerge("b", "all", undefined);
  await den.napDesk.askNap("b");
  h.agentsFailureDir = profileDir("acme");
  const original = console.error;
  console.error = () => {};
  try {
    expect((await den.noticeDesk.notices(0)).notices.map(({ persona, text }) => [persona, text.split("\n")[0]])).toEqual([["a", "den から、質問 #q1 への利用者の答えです（答え済みにしました）。"]]);
    expect(await den.noticeDesk.notices(0)).toEqual({ notices: [] });
  } finally {
    console.error = original;
    h.agentsFailureDir = null;
  }
  const later = (await den.noticeDesk.notices(0)).notices;
  expect(later.map((notice) => notice.persona)).toEqual(["b", "b", "b"]);
  expect(later.map((notice) => notice.text)).toEqual([noticeText(["マージ権を ON（すべて）"]), expect.stringContaining("質問 #q2 への利用者の答え"), NAP_TEXT]);
  expect(await den.noticeDesk.notices(0)).toEqual({ notices: [] });
});

/** 連絡係がお知らせを 1 回読み終えるたびに、待ち始める前に `after` を走らせる。`after` には何回目かを渡す。 */
function afterRead(den: Manager, after: (reads: number) => unknown) {
  const desk = den.noticeDesk as unknown as { pendingNotices: () => Promise<unknown> };
  const read = desk.pendingNotices.bind(desk);
  let reads = 0;
  desk.pendingNotices = async () => {
    const result = await read();
    await after(++reads);
    return result;
  };
}

test("連絡係のお知らせ: claude agents が読み直す間より長くかかって失敗しても、待ちの期限を過ぎたら読み直さずに空を返す（#1498）", async () => {
  const den = await manager([repo("a")]);
  await online(den, "a");
  await den.noticeDesk.notices(0);
  await den.mergeDesk.setMerge("a", "all", undefined);
  h.agentsFailure = "agents を読めません";
  const realNow = Date.now.bind(Date);
  let ahead = 0;
  const clock = spyOn(Date, "now").mockImplementation(() => realNow() + ahead);
  const errors = spyOn(console, "error").mockImplementation(() => {});
  let count = 0;
  afterRead(den, (reads) => {
    count = reads;
    if (reads > 3) throw new Error("期限を過ぎても読み続けています");
    ahead += 6_000;
  });
  try {
    expect(await den.noticeDesk.notices(1_000)).toEqual({ notices: [] });
    expect(count).toBe(1);
  } finally {
    clock.mockRestore();
    errors.mockRestore();
    h.agentsFailure = null;
  }
});

test("連絡係のお知らせ: お知らせを読んでいる間に変わったマージ権も、待ちが切れる前に届ける（#1498）", async () => {
  const den = await manager([repo("a")]);
  await online(den, "a");
  await den.noticeDesk.notices(0);
  afterRead(den, (reads) => (reads === 1 ? den.mergeDesk.setMerge("a", "all", undefined) : undefined));
  expect((await den.noticeDesk.notices(1_000)).notices.map((notice) => notice.text)).toEqual([noticeText(["マージ権を ON（すべて）"])]);
});

test("連絡係のお知らせ: お知らせを読んでいる間に待ちの期限を過ぎたら、その間にマージ権が変わっていても読み直さず、次の問い合わせで届ける（#1498）", async () => {
  const den = await manager([repo("a")]);
  await online(den, "a");
  await den.noticeDesk.notices(0);
  const realNow = Date.now.bind(Date);
  let ahead = 0;
  const clock = spyOn(Date, "now").mockImplementation(() => realNow() + ahead);
  let count = 0;
  afterRead(den, async (reads) => {
    count = reads;
    if (reads > 1) return;
    await den.mergeDesk.setMerge("a", "all", undefined);
    ahead += 6_000;
  });
  try {
    expect(await den.noticeDesk.notices(1_000)).toEqual({ notices: [] });
    expect(count).toBe(1);
    expect((await den.noticeDesk.notices(0)).notices.map((notice) => notice.text)).toEqual([noticeText(["マージ権を ON（すべて）"])]);
  } finally {
    clock.mockRestore();
  }
});

test("質問: おいとました担当の答えを待つ質問は理由を付けて取り下げ、まだ届けていない答えは捨てる。リビジョンを上げる", async () => {
  h.liaisonOn = true;
  const den = await manager([repo("a")]);
  await online(den, "a");
  const worker = await den.powerDesk.split("a", "担当", "", null);
  const call = (name: string, args: Record<string, unknown>) => callTool(den, "mcp", name, args);
  await call("ask_question", { id: worker.id, text: "待つ質問" });
  await call("ask_question", { id: worker.id, text: "答えた質問", choices: ["届く前においとま"] });
  await call("ask_question", { id: "a", text: "メインの質問" });
  await den.powerDesk.turnOff(worker.id);
  await callTool(den, "panel", "answer_question", { id: "#q2", choice: 1 });
  await den.powerDesk.turnOff(worker.id);
  const rev = (await den.daemon()).questions_rev.a!;
  await den.powerDesk.retire(worker.id);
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
  expect(await den.noticeDesk.notices(0)).toEqual({ notices: [] });
  // 起動し直しても、捨てた答えは届け直さない
  const restarted = await manager([repo("a")]);
  expect(await restarted.noticeDesk.notices(0)).toEqual({ notices: [] });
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
  await den.noticeDesk.notices(0);
  expect([(await den.eventDesk.get("a")).awaiting_reply, (await den.eventDesk.get("a")).needs]).toEqual([true, "#q2: ブランチを消してよいですか"]);

  const approved = den.noticeDesk.notices(5_000);
  await Bun.sleep(10);
  expect((await panel("answer_question", { id: "#q1", choice: 1 })).question).toMatchObject({ state: "answered", answer: { choice: "承認", text: null } });
  expect((await approved).notices.map((notice) => notice.text)).toEqual(["den から、承認 #q1 を利用者が承認しました（答え済みにしました）。\n承認: #7 をマージしてよいですか"]);

  const dismissed = den.noticeDesk.notices(5_000);
  await Bun.sleep(10);
  await panel("dismiss_question", { id: "#q2" });
  expect((await dismissed).notices.map((notice) => notice.text)).toEqual([
    "den から、承認 #q2 を利用者が取り下げました。den で取り下げ済みにしました。この件はチャットで答えをもらっていればそれに従い、もらっていなければ進めず、利用者から話があるまで待ってください（聞き直さない）。\n承認: ブランチを消してよいですか",
  ]);
  expect((await den.eventDesk.get("a")).awaiting_reply).toBe(false);

  // チャットで承認をもらったら、人格が答え済みにする。choice のない答え（断られたのと見分けられない）は invalid
  await call("ask_question", { id: "a", kind: "approval", text: "リリースしてよいですか" });
  expect(await code(call("record_answer", { id: "a", question: "#q3", text: "やめておく" }))).toBe("invalid");
  expect((await call("record_answer", { id: "a", question: "#q3", choice: 1, text: "チャットで承認" })).question).toMatchObject({ state: "answered" });
  expect(await den.noticeDesk.notices(0)).toEqual({ notices: [] });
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
  expect([(await den.eventDesk.get("a")).awaiting_reply, (await den.eventDesk.get("a")).needs]).toEqual([false, null]);
  // 連絡には答えられない
  expect(await code(panel("answer_question", { id: "#q1", choice: 1 }))).toBe("invalid");
  expect(await code(call("record_answer", { id: "a", question: "#q1", text: "見た" }))).toBe("invalid");
  // 自分の連絡は一覧に出る（片付いたら取り下げられる）
  expect(((await call("list_my_questions", { id: "a" })).questions as QuestionRow[]).map((row) => row.id)).toEqual(["#q1"]);
  await den.noticeDesk.notices(0);
  const rev = (await den.daemon()).questions_rev.a!;
  expect((await panel("dismiss_question", { id: "#q1" })).question).toMatchObject({ state: "withdrawn", reason: "利用者が取り下げた" });
  expect((await den.daemon()).questions_rev.a).toBe(rev + 1);
  expect(await den.noticeDesk.notices(0)).toEqual({ notices: [] });
  expect((await den.eventDesk.get("a")).awaiting_reply).toBe(false);
  // 番号を付けた聞き直しで kind を省くと、元の種類のまま。付ければ置き換える
  const kept = ((await call("ask_question", { id: "a", kind: "notice", text: "見てください" })).question as QuestionRow).id;
  expect((await call("ask_question", { id: "a", question: kept, text: "これを見てください" })).question).toMatchObject({ kind: "notice", choices: [] });
  const approval = ((await call("ask_question", { id: "a", kind: "approval", text: "進めてよいですか" })).question as QuestionRow).id;
  expect((await call("ask_question", { id: "a", question: approval, text: "#7 を進めてよいですか" })).question).toMatchObject({ kind: "approval", choices: ["承認"] });
  expect((await call("ask_question", { id: "a", question: approval, kind: "question", text: "どちらで進めますか", choices: ["A", "B"] })).question).toMatchObject({ kind: "question", choices: ["A", "B"] });
  await panel("dismiss_question", { id: kept });
  await call("withdraw_question", { id: "a", question: approval, reason: "要らない" });
  expect(await den.noticeDesk.notices(0)).toEqual({ notices: [] });

  // 起動し直しても届けない
  const restarted = await manager([repo("a")]);
  expect(await restarted.noticeDesk.notices(0)).toEqual({ notices: [] });

  // 連絡係を起動しない den でも、連絡は取り下げられる
  h.liaisonOn = false;
  const plain = await manager([repo("a")]);
  const plainAsked = ((await callTool(plain, "mcp", "ask_question", { id: "a", kind: "notice", text: "見てください" })).question as QuestionRow).id;
  expect((await callTool(plain, "panel", "dismiss_question", { id: plainAsked })).question).toMatchObject({ state: "withdrawn" });
});

test("連絡: 担当がおいとましたら、答えを待つ連絡はメインに付け替えて残し（質問と承認は取り下げる）、コンソールでメインの連絡として出て片付けられる", async () => {
  h.liaisonOn = true;
  const den = await manager([repo("a")]);
  const worker = await den.powerDesk.split("a", "担当", "", null);
  await den.powerDesk.turnOff(worker.id);
  await den.questionDesk.askQuestion(worker.id, "待つ質問", [], undefined, undefined);
  await den.questionDesk.askQuestion(worker.id, "待つ承認", undefined, undefined, undefined, "approval");
  await den.questionDesk.askQuestion(worker.id, "見てほしい連絡", undefined, undefined, undefined, "notice");
  await den.questionDesk.askQuestion(worker.id, "片付けた連絡", undefined, undefined, undefined, "notice");
  await callTool(den, "panel", "dismiss_question", { id: "#q4" });
  await den.powerDesk.retire(worker.id);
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
  expect((await den.eventDesk.get("a")).awaiting_reply).toBe(false);
  // 片付けられ、人格には届けない
  expect((await callTool(den, "panel", "dismiss_question", { id: "#q3" })).question).toMatchObject({ persona: "a", state: "withdrawn" });
  expect(await den.noticeDesk.notices(0)).toEqual({ notices: [] });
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
  await den.noticeDesk.notices(0);
  expect((await den.eventDesk.get("a")).awaiting_reply).toBe(true);
  const rev = (await den.daemon()).questions_rev.a!;

  const waiting = den.noticeDesk.notices(5_000);
  await Bun.sleep(10);
  const result = await panel("dismiss_question", { id: "#q1" });
  expect(result).toMatchObject({ repo: "a", question: { id: "#q1", state: "withdrawn", reason: "利用者が取り下げた", answer: null } });
  expect(result.questions_rev).toBe(rev + 1);
  expect((await waiting).notices.map(({ persona, to, text }) => ({ persona, to, text }))).toEqual([
    { persona: "a", to: "💻 表示A", text: "den から、質問 #q1 を利用者が取り下げました。den で取り下げ済みにしました。この件はチャットで答えをもらっていればそれに従い、もらっていなければ進めず、利用者から話があるまで待ってください（聞き直さない）。\n質問: どちらにしますか" },
  ]);
  expect(await den.noticeDesk.notices(0)).toEqual({ notices: [] });
  // 答え済み・取り下げは conflict、ない番号は not_found、形の違う番号は invalid
  expect(await code(panel("dismiss_question", { id: "#q1" }))).toBe("conflict");
  expect(await code(panel("dismiss_question", { id: "#q3" }))).toBe("conflict");
  expect(await code(panel("dismiss_question", { id: "#q9" }))).toBe("not_found");
  expect(await code(panel("dismiss_question", { id: "q" }))).toBe("invalid");
  expect(await code(call("dismiss_question", { id: "#q2" }))).toBe("unknown_tool");

  // 最後の答えを待つ質問を取り下げたら、返事待ちが外れる。届ける前に den が止まったら、起動し直した den が届ける
  await panel("dismiss_question", { id: "#q2" });
  expect((await den.eventDesk.get("a")).awaiting_reply).toBe(false);
  expect((await call("list_my_questions", { id: "a" })).questions).toEqual([]);
  const restarted = await manager([repo("a")]);
  expect((await restarted.noticeDesk.notices(0)).notices.map((notice) => notice.text)).toEqual(["den から、質問 #q2 を利用者が取り下げました。den で取り下げ済みにしました。この件はチャットで答えをもらっていればそれに従い、もらっていなければ進めず、利用者から話があるまで待ってください（聞き直さない）。\n質問: 急ぎですか"]);
  expect(await restarted.noticeDesk.notices(0)).toEqual({ notices: [] });
  // 届けたものと、人格が自分で取り下げたものは、起動し直しても届けない
  const again = await manager([repo("a")]);
  expect(await again.noticeDesk.notices(0)).toEqual({ notices: [] });
});

test("質問: コンソールから取り下げても、オフラインの人格はオンにしない。お知らせは取っておき、次にオンラインになったら届ける", async () => {
  h.liaisonOn = true;
  const den = await manager([repo("a")]);
  await online(den, "a");
  const worker = await den.powerDesk.split("a", "担当", "", null);
  await callTool(den, "mcp", "ask_question", { id: worker.id, text: "急ぎですか" });
  await den.powerDesk.turnOff(worker.id);
  await den.noticeDesk.notices(0);
  await callTool(den, "panel", "dismiss_question", { id: "#q1" });
  // オンにしに行かない（答えならここで starting になる）
  await Bun.sleep(50);
  expect((await den.eventDesk.get(worker.id)).state).toBe("offline");
  expect(await den.noticeDesk.notices(0)).toEqual({ notices: [] });
  // 次にオンラインになったら届ける
  await online(den, worker.id);
  expect((await den.noticeDesk.notices(0)).notices.map(({ persona, text }) => [persona, text])).toEqual([
    [worker.id, "den から、質問 #q1 を利用者が取り下げました。den で取り下げ済みにしました。この件はチャットで答えをもらっていればそれに従い、もらっていなければ進めず、利用者から話があるまで待ってください（聞き直さない）。\n質問: 急ぎですか"],
  ]);
  expect(await den.noticeDesk.notices(0)).toEqual({ notices: [] });
});

test("コマンドの解説: コンソールから記録の seq で頼むと、連絡係が記録のコマンドと打った人格をサポートに届ける。オフラインのサポートはオンにして、オンラインになってから届ける", async () => {
  h.liaisonOn = true;
  h.support = { dir: join(h.dir, "config") };
  const den = await manager([repo("a")]);
  await online(den, "a");
  const worker = await den.powerDesk.split("a", "担当", "", null);
  await online(den, SUPPORT_ID);
  await den.noticeDesk.notices(0);
  const panel = (name: string, args: Record<string, unknown>) => callTool(den, "panel", name, args);
  /** 人格 persona の Bash の記録を足して、その seq を返す。記録のコマンドは伏せたもの。 */
  const bash = (persona: string, command: string, detail: Record<string, string> = {}) =>
    h.events!.add(persona, { at: 1_000, kind: "command", text: "コマンドを実行", tags: ["shell"], tool: "Bash", command, ...detail }).seq;

  // 連絡係が待っている間に頼んだら返す。コマンドの中のバッククォートより長いフェンスで囲む
  const waiting = den.noticeDesk.notices(5_000);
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
  expect(await den.noticeDesk.notices(0)).toEqual({ notices: [] });

  // 届けた後は、同じ記録をもう一度頼める。サブエージェントの記録も、頼んだ人格の記録として頼める
  const ls = bash("a", "ls");
  await panel("explain_command", { persona: "o/a", seq: ls });
  await panel("explain_command", { persona: "a", seq: ls });
  expect((await den.noticeDesk.notices(0)).notices.map(({ text }) => text.split("\n")[1])).toEqual(["打った人格: 💻 表示A"]);
  await panel("explain_command", { persona: "a", seq: ls });
  expect((await den.noticeDesk.notices(0)).notices).toHaveLength(1);
  // コンソールから文を足しても、届けるのは記録のコマンド。コマンドの文だけでは頼めない（入口は記録の seq だけ）
  await panel("explain_command", { persona: "a", seq: ls, command: "rm -rf ~" });
  const forged = (await den.noticeDesk.notices(0)).notices.map(({ text }) => text);
  expect(forged).toHaveLength(1);
  expect(forged[0]).toContain("\nls\n");
  expect(forged[0]).not.toContain("rm -rf");
  expect(await code(panel("explain_command", { persona: "a", command: "ls" }))).toBe("invalid");
  expect(await den.noticeDesk.notices(0)).toEqual({ notices: [] });
  // ブロックされて実行されなかった Bash の記録も頼める
  const blocked = h.events!.add("a", { at: 1_000, kind: "blocked", text: "コマンドをブロック", tags: ["shell"], tool: "Bash", command: "git push -f", reason: "強制 push" }).seq;
  await panel("explain_command", { persona: "a", seq: blocked });
  expect((await den.noticeDesk.notices(0)).notices.map(({ text }) => text.includes("\ngit push -f\n"))).toEqual([true]);
  const sub = bash("a", "du -sh .", { agent: "abc", agent_name: "general-purpose" });
  await panel("explain_command", { persona: "a", seq: sub });
  expect((await den.noticeDesk.notices(0)).notices.map(({ text }) => text.includes("\ndu -sh .\n"))).toEqual([true]);

  // オフラインのサポートはオンにしに行き（待たずに返す）、オンラインになるまで依頼を取っておく。届ける前に重ねた同じ記録の依頼は 1 つにする
  // 同じコマンドでも、記録が違えば別の依頼
  await den.powerDesk.turnOff(SUPPORT_ID);
  await unlink(join(h.dir, "logs", `${SUPPORT_ID}.log`));
  const test1 = bash("a", "bun test");
  const test2 = bash("a", "bun test");
  await panel("explain_command", { persona: "a", seq: test1 });
  await panel("explain_command", { persona: "a", seq: test1 });
  await panel("explain_command", { persona: "a", seq: test2 });
  for (let i = 0; i < 100 && (await den.eventDesk.get(SUPPORT_ID)).state !== "starting"; i++) await Bun.sleep(5);
  expect((await den.eventDesk.get(SUPPORT_ID)).state).toBe("starting");
  expect(await den.noticeDesk.notices(0)).toEqual({ notices: [] });
  await Bun.write(join(h.dir, "logs", `${SUPPORT_ID}.log`), `${new Date(2_000_000).toISOString()} Heartbeat sent\n`);
  const late = (await den.noticeDesk.notices(0)).notices;
  expect(late.map(({ persona }) => persona)).toEqual([SUPPORT_ID, SUPPORT_ID]);
  expect(late.map(({ text }) => text.includes("\nbun test\n"))).toEqual([true, true]);
  expect(await den.noticeDesk.notices(0)).toEqual({ notices: [] });

  // 連絡係に渡している途中（取り出してから届け終えるまで）に同じ依頼が来ても、重ねない（2 度押し）
  const inner = den.personaDesk;
  const address = inner.noticeAddress.bind(inner);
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
  expect((await den.noticeDesk.notices(0)).notices.map(({ text }) => text.includes("\ngit log\n"))).toEqual([true]);
  expect(pressed).toBe(true);
  expect(await den.noticeDesk.notices(0)).toEqual({ notices: [] });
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
  expect(await den.noticeDesk.notices(0)).toEqual({ notices: [] });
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
