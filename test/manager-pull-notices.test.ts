// manager のテスト: PR のお知らせ（閉じない・マージ・閉じた）と、止めていた issue が閉じたお知らせ。下ごしらえは manager-harness.ts。
import { expect, test } from "bun:test";
import { join } from "node:path";
import type { PullHead } from "../src/transcript/head.ts";
import { append, askedOyasumi, bash, bashResult, closing, code, fakeGh, ghLabel, graphqlOf, graphqlReply, h, isIssueLookup, iso, issue, issueLookup, issueNode, manager, mergeEventsOf, noticeText, online, pr, repo, reviewed, stateOf, statusOf, useManagerHarness, waitChanges } from "./manager-harness.ts";

useManagerHarness();

const pullNoticeText = (number: number, what: string) => `den から、PR のお知らせです。\nPR #${number}（https://github.com/o/a/pull/${number}）${what}。`;
/** 今の時計（`clock`）の時刻の行にする。 */
const now = <T extends object>(row: T) => ({ ...row, timestamp: new Date(h.clock).toISOString() });

test("キューに入れた issue を閉じる PR が新しく出たら、オーナーに知らせる。自分で作成した PR と fork から出た PR は知らせない（#1245）", async () => {
  const issues = { "o/a": [issueNode(90)] };
  fakeGh({ "o/a": [] }, issues);
  h.liaisonOn = true;
  const den = await manager([repo("a")]);
  await online(den, "a");
  await den.githubDesk.pollWork();
  await den.issueDesk.acceptIssue("a", 90);
  await den.queueDesk.queueIssue("a", 90, undefined);
  await den.noticeDesk.notices(0);
  // #85 は外で出た PR、#86 はオーナーが自分で作成した PR、#87 は fork から出た PR。どれも #90 を閉じる
  fakeGh({ "o/a": [closing(85, [90]), closing(86, [90]), { ...closing(87, [90]), isCrossRepository: true }] }, issues);
  h.clock += 60_000;
  await den.githubDesk.pollWork();
  // 積んだ後の見回りでトランスクリプトを読み終えてから届ける
  expect((await den.noticeDesk.notices(0)).notices).toEqual([]);
  await append("a", "000000a0-session", bash("b1", "gh pr create --title t --body b"), bashResult("b1", "https://github.com/o/a/pull/86"));
  await den.tick();
  expect((await den.noticeDesk.notices(0)).notices).toEqual([{ persona: "a", to: expect.any(String), address: expect.any(String), text: pullNoticeText(85, "が出ました") }]);
  // 同じ PR が続いても重ねない
  await den.githubDesk.pollWork();
  await den.tick();
  expect((await den.noticeDesk.notices(0)).notices).toEqual([]);
});

/** a のキューに入れた #90 を閉じる PR #85 が外で出て、見回りを待つお知らせが積まれた den。`before` は積む前に走らせる。 */
async function openedOutside(before: (den: Awaited<ReturnType<typeof manager>>) => void) {
  const issues = { "o/a": [issueNode(90)] };
  fakeGh({ "o/a": [] }, issues);
  h.liaisonOn = true;
  const den = await manager([repo("a")]);
  await online(den, "a");
  await den.githubDesk.pollWork();
  await den.issueDesk.acceptIssue("a", 90);
  await den.queueDesk.queueIssue("a", 90, undefined);
  await den.noticeDesk.notices(0);
  before(den);
  fakeGh({ "o/a": [closing(85, [90])] }, issues);
  h.clock += 60_000;
  await den.githubDesk.pollWork();
  return den;
}

test("連絡係が待っている間に PR のお知らせが積まれたら、見回りが済んだらすぐ、待ちが切れる前に届ける（#1498）", async () => {
  let waiting: ReturnType<Awaited<ReturnType<typeof manager>>["noticeDesk"]["notices"]> | undefined;
  const den = await openedOutside((ready) => {
    waiting = ready.noticeDesk.notices(30_000);
  });
  // 積まれたお知らせを読み、見回りを待って待ち直すまで待つ
  await Bun.sleep(50);
  await den.tick();
  expect((await waiting!).notices.map((notice) => notice.text)).toEqual([pullNoticeText(85, "が出ました")]);
});

test("連絡係がお知らせを読んでいる最中に見回りが済んでも、PR のお知らせを待ちが切れる前に届ける（#1498）", async () => {
  const den = await openedOutside(() => {});
  const desk = den.noticeDesk as unknown as { pendingNotices: () => Promise<{ notices: unknown[]; held: boolean }> };
  const { noticeQueue: queue } = stateOf(den);
  const read = desk.pendingNotices.bind(desk);
  let reads = 0;
  desk.pendingNotices = async () => {
    const result = await read();
    // 1 回目は見回りの前に読み終え、待ち始める前に見回りが済む
    if (++reads === 1) queue.noteTick();
    return result;
  };
  // 待ちを長くすると、ほかの変化でも読み直して届くので、短くする
  expect((await den.noticeDesk.notices(1_000)).notices.map((notice) => notice.text)).toEqual([pullNoticeText(85, "が出ました")]);
  expect(reads).toBe(2);
});

/** issue を止めている issue（GraphQL の `blockedBy` の 1 件）。 */
const blocker = (number: number, state: string, repo = "o/a") => ({ number, state, repository: { nameWithOwner: repo } });
/** 止めている issue のある issue。 */
const waiting = (number: number, ...blockers: ReturnType<typeof blocker>[]) => ({ ...issueNode(number), blockedBy: { nodes: blockers } });
const unblockedText = (number: number, refs: string) => `den から、issue のお知らせです。\n#${number}（https://github.com/o/a/issues/${number}）を止めていた ${refs} がすべて閉じました。取りかかれるか確かめてください。`;
/** issue を取得し、`numbers` を受け入れて a のキューに入れる。 */
async function queued(issues: Record<string, object[]>, numbers: number[]) {
  fakeGh({ "o/a": [] }, issues);
  h.liaisonOn = true;
  const den = await manager([repo("a")]);
  await online(den, "a");
  await den.githubDesk.pollWork();
  for (const number of numbers) {
    await den.issueDesk.acceptIssue("a", number);
    await den.queueDesk.queueIssue("a", number, undefined);
  }
  await den.noticeDesk.notices(0);
  return den;
}

test("止めている issue がすべて閉じたら、止められていた issue のオーナーに知らせる。1 つでも open なら知らせない（#1397）", async () => {
  const issues = (b: string, other: string) => ({ "o/a": [waiting(90, blocker(53, b)), waiting(91, blocker(54, b), blocker(7, other, "o/b")), issueNode(53, b), issueNode(54, b)] });
  const den = await queued(issues("OPEN", "OPEN"), [90, 91]);
  // コンソールの一覧に、止めている issue を返す
  expect((await den.issueDesk.work("a")).issues.find((issue) => issue.number === 90)?.blocked_by).toEqual([{ repo: "o/a", number: 53, state: "open" }]);
  // #53 と #54 が閉じたが、#91 を止めている o/b#7 はまだ open
  fakeGh({ "o/a": [] }, issues("CLOSED", "OPEN"));
  h.clock += 60_000;
  await den.githubDesk.pollWork();
  expect((await den.noticeDesk.notices(0)).notices.map((notice) => [notice.persona, notice.text])).toEqual([["a", unblockedText(90, "#53")]]);
  // 閉じたままなら重ねない。残りも閉じたら知らせる
  await den.githubDesk.pollWork();
  expect((await den.noticeDesk.notices(0)).notices).toEqual([]);
  fakeGh({ "o/a": [] }, issues("CLOSED", "CLOSED"));
  await den.githubDesk.pollWork();
  expect((await den.noticeDesk.notices(0)).notices.map((notice) => notice.text)).toEqual([unblockedText(91, "#54、o/b#7")]);
});

test("止めている issue を外したときは知らせない（#1397）", async () => {
  const den = await queued({ "o/a": [waiting(92, blocker(55, "OPEN")), issueNode(55)] }, [92]);
  // 止めている issue を外した後に、外した issue が閉じても知らせない
  fakeGh({ "o/a": [] }, { "o/a": [issueNode(92), issueNode(55, "CLOSED")] });
  h.clock += 60_000;
  await den.githubDesk.pollWork();
  fakeGh({ "o/a": [] }, { "o/a": [waiting(92, blocker(55, "CLOSED")), issueNode(55, "CLOSED")] });
  await den.githubDesk.pollWork();
  expect((await den.noticeDesk.notices(0)).notices).toEqual([]);
});

test("オーナーのいない issue の待っている印は残し、後でオーナーが付いたら知らせる（#1397）", async () => {
  const den = await queued({ "o/a": [waiting(90, blocker(53, "OPEN")), issueNode(53)] }, []);
  await den.issueDesk.acceptIssue("a", 90);
  // オーナーのいないまま #53 が閉じた。知らせる相手がいない
  fakeGh({ "o/a": [] }, { "o/a": [waiting(90, blocker(53, "CLOSED")), issueNode(53, "CLOSED")] });
  h.clock += 60_000;
  await den.githubDesk.pollWork();
  expect((await den.noticeDesk.notices(0)).notices).toEqual([]);
  // 印は残っているので、オーナーが付いた後の見回りで知らせる
  await den.queueDesk.queueIssue("a", 90, undefined);
  await den.githubDesk.pollWork();
  expect((await den.noticeDesk.notices(0)).notices.map((notice) => notice.text)).toEqual([unblockedText(90, "#53")]);
});

test("お知らせを届ける前に den が止まっても、起動し直した後の見回りで知らせる（#1397）", async () => {
  const den = await queued({ "o/a": [waiting(90, blocker(53, "OPEN")), issueNode(53)] }, [90]);
  fakeGh({ "o/a": [] }, { "o/a": [waiting(90, blocker(53, "CLOSED")), issueNode(53, "CLOSED")] });
  h.clock += 60_000;
  // 積んだが届けないまま止まる
  await den.githubDesk.pollWork();
  const restarted = await manager([repo("a")]);
  await online(restarted, "a");
  await restarted.githubDesk.pollWork();
  expect((await restarted.noticeDesk.notices(0)).notices.map((notice) => notice.text)).toEqual([unblockedText(90, "#53")]);
});

test("den が止まっている間に止めている issue が閉じても、起動し直した後の見回りで知らせる（#1397）", async () => {
  await queued({ "o/a": [waiting(90, blocker(53, "OPEN")), issueNode(53)] }, [90]);
  // 止まっている間に #53 が閉じた。起動し直した den は、前の結果を持たない
  fakeGh({ "o/a": [] }, { "o/a": [waiting(90, blocker(53, "CLOSED")), issueNode(53, "CLOSED")] });
  const restarted = await manager([repo("a")]);
  await online(restarted, "a");
  await restarted.githubDesk.pollWork();
  expect((await restarted.noticeDesk.notices(0)).notices.map((notice) => notice.text)).toEqual([unblockedText(90, "#53")]);
  // 知らせたら印を消すので、もう一度起動し直しても重ねない
  const again = await manager([repo("a")]);
  await online(again, "a");
  await again.githubDesk.pollWork();
  expect((await again.noticeDesk.notices(0)).notices.filter((notice) => notice.text.includes("issue のお知らせ"))).toEqual([]);
});

test("キューに入れた PR の head が前の取得から変わったら、オーナーに知らせる。自分で push した PR は知らせない（#1245）", async () => {
  const author = { login: "cognitom-bot" };
  const pulls = (head: string) => [{ ...pr(85, "OPEN"), headRefOid: `${head}85`, author }, { ...pr(86, "OPEN"), headRefOid: `${head}86`, author }];
  fakeGh({ "o/a": pulls("a") });
  h.liaisonOn = true;
  const den = await manager([repo("a")]);
  await online(den, "a");
  await den.githubDesk.pollWork();
  await den.queueDesk.queueIssue("a", 85, undefined);
  await den.queueDesk.queueIssue("a", 86, undefined);
  await den.noticeDesk.notices(0);
  // 前の取得より前の push は、本人の push とみなさない
  await append("a", "000000a0-session", now(bash("b0", "git push")), now(bashResult("b0", "To github.com:o/a.git\n   1111111..2222222  fix/85 -> fix/85")));
  await den.tick();
  h.clock += 10 * 60_000;
  await den.githubDesk.pollWork();
  // #86 はオーナーが自分で push した
  h.clock += 60_000;
  await append("a", "000000a0-session", now(bash("b1", "git push")), now(bashResult("b1", "To github.com:o/a.git\n   1111111..2222222  fix/86 -> fix/86")));
  fakeGh({ "o/a": pulls("b") });
  await den.githubDesk.pollWork();
  await den.tick();
  expect((await den.noticeDesk.notices(0)).notices.map((notice) => notice.text)).toEqual([pullNoticeText(85, "に push されました")]);
  // 同じ head のままなら重ねない。もう一度 push されたら、もう一度知らせる
  await den.githubDesk.pollWork();
  await den.tick();
  expect((await den.noticeDesk.notices(0)).notices).toEqual([]);
  fakeGh({ "o/a": pulls("c") });
  await den.githubDesk.pollWork();
  await den.tick();
  expect((await den.noticeDesk.notices(0)).notices.map((notice) => notice.text)).toEqual([pullNoticeText(85, "に push されました")]);
});

test("push されたお知らせを届ける前に、本人も push しても、外からの push の分は届ける。ブランチの分からない push の記録は本人の push とみなさない（#1245）", async () => {
  const author = { login: "cognitom-bot" };
  const pulls = (head: string) => [{ ...pr(85, "OPEN"), headRefOid: `${head}85`, author }, { ...pr(86, "OPEN"), headRefOid: `${head}86`, author }];
  fakeGh({ "o/a": pulls("a") });
  h.liaisonOn = true;
  const den = await manager([repo("a")]);
  await online(den, "a");
  await den.githubDesk.pollWork();
  await den.queueDesk.queueIssue("a", 85, undefined);
  await den.queueDesk.queueIssue("a", 86, undefined);
  await den.noticeDesk.notices(0);
  // 外から #85・#86 に push された。届ける前の見回りを待つ間に
  h.clock += 10 * 60_000;
  fakeGh({ "o/a": pulls("b") });
  await den.githubDesk.pollWork();
  // 本人が #85 のブランチに push し、ブランチの分からない push もした
  h.clock += 10 * 60_000;
  await append(
    "a",
    "000000a0-session",
    now(bash("b1", "git push")),
    now(bashResult("b1", "To github.com:o/a.git\n   1111111..2222222  fix/85 -> fix/85")),
    now(bash("b2", "git push")),
    now(bashResult("b2", "")),
  );
  fakeGh({ "o/a": pulls("c") });
  await den.githubDesk.pollWork();
  await den.tick();
  expect((await den.noticeDesk.notices(0)).notices.map((notice) => notice.text).sort()).toEqual([pullNoticeText(85, "に push されました"), pullNoticeText(86, "に push されました")]);
});

test("issues は、指定した issue を閉じる PR だけを通す。番号がなければ今のブランチの PR を引く", async () => {
  fakeGh({ "o/a": [closing(85, [90]), closing(86, [12]), closing(87, [])] });
  const den = await manager([repo("a")]);
  await den.powerDesk.turnOn("a");
  await den.githubDesk.pollWork();
  await den.mergeDesk.setMerge("a", "issues", [90, 91]);
  reviewed();
  const check = (command: string) => den.mergeDesk.mergeCheck("000000a0-session", command, "/p/a");
  expect(await check("gh pr merge 85")).toEqual({ decision: "allow" });
  expect(await check("gh pr merge 86")).toEqual({ decision: "deny", reason: "マージ権は issue #90、#91 を閉じる PR だけです。PR #86 はどれも閉じません" });
  expect((await check("gh pr merge 87")).decision).toBe("deny");
  // ブランチの名前は、その PR を引く。今のブランチでは判定しない
  h.branches["/p/a"] = "fix/86";
  expect(await check("gh pr merge fix/85")).toEqual({ decision: "allow" });
  expect((await check("gh pr merge fix/86")).decision).toBe("deny");
  h.branches["/p/a"] = "fix/85";
  expect(await check("gh pr merge --squash")).toEqual({ decision: "allow" });
  expect((await check("gh pr merge fix/86")).decision).toBe("deny");
  h.branches["/p/a"] = "fix/86";
  expect((await check("gh pr merge")).decision).toBe("deny");
});

test("issues に PR の番号を入れると、信頼するアカウントが立てたその PR を、閉じる issue がなくても通す（#720）", async () => {
  h.trusted = ["alice"];
  const by = (number: number, login: string | null) => ({ ...pr(number, "OPEN"), ...(login === null ? {} : { author: { login } }) });
  fakeGh({ "o/a": [by(85, "cognitom-bot"), by(86, "Alice")] });
  const den = await manager([repo("a")]);
  await den.powerDesk.turnOn("a");
  await den.githubDesk.pollWork();
  await den.mergeDesk.setMerge("a", "issues", [85, 86, 87, 88]);
  // 持っている結果になかった #87・#88 に、立てた人の分からない PR や別のアカウントの PR ができても、番号のマージ権では通さない
  fakeGh({ "o/a": [by(85, "cognitom-bot"), by(86, "Alice"), by(87, null), by(88, "mallory"), by(89, "cognitom-bot")] });
  reviewed();
  const check = (command: string) => den.mergeDesk.mergeCheck("000000a0-session", command, "/p/a");
  expect(await check("gh pr merge 85")).toEqual({ decision: "allow" });
  expect(await check("gh pr merge 86")).toEqual({ decision: "allow" });
  expect(await check("gh pr merge 87")).toEqual({ decision: "deny", reason: "PR #87 は信頼するアカウントが作成した PR ではないので、番号のマージ権では通しません" });
  expect(await check("gh pr merge 88")).toEqual({ decision: "deny", reason: "PR #88 は信頼するアカウントが作成した PR ではないので、番号のマージ権では通しません" });
  // 番号を入れていない PR は、信頼するアカウントのものでも通さない
  expect((await check("gh pr merge 89")).decision).toBe("deny");
});

test("ほかのアカウントが立てた PR の番号では、issues のマージ権を付けられない。「すべて」なら通る", async () => {
  const by = (number: number, login: string) => ({ ...pr(number, "OPEN"), author: { login } });
  fakeGh({ "o/a": [by(85, "mallory"), by(86, "cognitom-bot")] });
  const den = await manager([repo("a")]);
  await den.powerDesk.turnOn("a");
  await den.githubDesk.pollWork();
  expect(await code(den.mergeDesk.setMerge("a", "issues", [85]))).toBe("invalid");
  expect(await code(den.mergeDesk.setMerge("a", undefined, undefined, { add: 85 }))).toBe("invalid");
  expect((await den.eventDesk.get("a")).merge).toMatchObject({ mode: "none", issues: [] });
  await den.mergeDesk.setMerge("a", undefined, undefined, { add: 86 });
  expect((await den.eventDesk.get("a")).merge).toMatchObject({ mode: "issues", issues: [86] });
  await den.mergeDesk.setMerge("a", "all", []);
  reviewed(85);
  expect(await den.mergeDesk.mergeCheck("000000a0-session", "gh pr merge 85", "/p/a")).toEqual({ decision: "allow" });
});

test("番号で通る PR も、持っている結果から引いたら問い合わせ直し、後から本文に足した Closes の「外から」の issue を見落とさない", async () => {
  const by = (body: string) => ({ ...pr(85, "OPEN"), author: { login: "cognitom-bot" }, body });
  fakeGh({ "o/a": [by("")] }, { "o/a": [issueNode(1)] });
  const den = await manager([repo("a")]);
  await den.powerDesk.turnOn("a");
  await den.githubDesk.pollWork();
  await den.mergeDesk.setMerge("a", "issues", [85]);
  // 持っている結果の後に、本文に「外から」の #1 を閉じる言葉を足した
  fakeGh({ "o/a": [{ ...by("Closes #1"), closingIssuesReferences: closing(85, [1]).closingIssuesReferences }] }, { "o/a": [issueNode(1)] });
  expect(await den.mergeDesk.mergeCheck("000000a0-session", "gh pr merge 85", "/p/a")).toEqual({ decision: "deny", reason: "PR #85 が閉じる #1 は「外から」の issue なのでブロックしました。コンソールで受け入れてもらってください" });
  expect(h.ghCalls.map(ghLabel)).toContain("pr view o/a 85");
});

test("指定に入れた PR の番号は、PR がマージされたか閉じたら外し、記録に残す。すべて外れたら none に戻す", async () => {
  const by = (number: number, state: string) => ({ ...pr(number, state), author: { login: "cognitom-bot" } });
  fakeGh({ "o/a": [by(85, "OPEN"), by(86, "OPEN")] });
  const den = await manager([repo("a")]);
  await den.powerDesk.turnOn("a");
  await den.githubDesk.pollWork();
  await den.mergeDesk.setMerge("a", "issues", [85, 86]);
  fakeGh({ "o/a": [by(85, "MERGED"), by(86, "OPEN")] });
  await den.githubDesk.pollWork();
  expect((await den.eventDesk.get("a")).merge).toMatchObject({ mode: "issues", issues: [86] });
  fakeGh({ "o/a": [by(85, "MERGED"), by(86, "CLOSED")] });
  await den.githubDesk.pollWork();
  expect((await den.eventDesk.get("a")).merge).toMatchObject({ mode: "none", issues: [] });
  const offs = (await mergeEventsOf(den, "a")).map((event) => event.text).filter((text) => text.startsWith("マージ権を OFF"));
  expect(offs).toEqual(["マージ権を OFF #86（PR が閉じた）", "マージ権を OFF #85（PR が閉じた）"]);
});

test("den を動かしているアカウントが分からない間は、そのアカウントかもしれない PR の番号も付けられ、マージの判定で確かめる", async () => {
  const by = (number: number, login: string) => ({ ...pr(number, "OPEN"), author: { login } });
  fakeGh({ "o/a": [by(85, "cognitom-bot"), by(86, "mallory")] });
  h.ghViewer = null;
  const den = await manager([repo("a")]);
  await den.powerDesk.turnOn("a");
  await den.githubDesk.pollWork();
  await den.mergeDesk.setMerge("a", "issues", [85, 86]);
  expect((await den.eventDesk.get("a")).merge).toMatchObject({ mode: "issues", issues: [85, 86] });
  reviewed();
  const check = (command: string) => den.mergeDesk.mergeCheck("000000a0-session", command, "/p/a");
  // 分からない間は DEN_TRUSTED_ACCOUNTS だけを信頼するので、まだ通さない
  expect((await check("gh pr merge 85")).decision).toBe("deny");
  h.ghViewer = "cognitom-bot";
  await den.githubDesk.pollWork();
  expect(await check("gh pr merge 85")).toEqual({ decision: "allow" });
  expect(await check("gh pr merge 86")).toEqual({ decision: "deny", reason: "PR #86 は信頼するアカウントが作成した PR ではないので、番号のマージ権では通しません" });
});

test("「外から」か「要検討」の issue を閉じる PR は、マージ権が「すべて」でも止め、記録に残す", async () => {
  fakeGh(
    { "o/a": [closing(85, [1]), closing(86, [2]), closing(87, [3]), closing(88, [4, 5])] },
    { "o/a": [issueNode(1), issueNode(2), issueNode(3), issueNode(4, "CLOSED")] },
  );
  const den = await manager([repo("a")]);
  await den.powerDesk.turnOn("a");
  await den.githubDesk.pollWork();
  await den.issueDesk.acceptIssue("a", 2);
  await den.issueDesk.setLater("a", 2, true);
  await den.issueDesk.acceptIssue("a", 3);
  await den.mergeDesk.setMerge("a", "all", undefined);
  reviewed();
  const check = (command: string) => den.mergeDesk.mergeCheck("000000a0-session", command, "/p/a");
  const external = { decision: "deny", reason: "PR #85 が閉じる #1 は「外から」の issue なのでブロックしました。コンソールで受け入れてもらってください" } as const;
  expect(await check("gh pr merge 85")).toEqual(external);
  expect(await check("gh pr merge 86")).toEqual({ decision: "deny", reason: "PR #86 が閉じる #2 は「要検討」の issue なのでブロックしました。利用者と決めて Ready になるまで待ってください" });
  expect(await check("gh pr merge 87")).toEqual({ decision: "allow" });
  // 閉じた #4 は見ない。持っていない #5 は GitHub で引いて決め、引けなければ止める
  issueLookup({ 5: "OPEN" });
  expect(await check("gh pr merge 88")).toEqual({ decision: "deny", reason: "PR #88 が閉じる #5 は「外から」の issue なのでブロックしました。コンソールで受け入れてもらってください" });
  issueLookup({ 5: "fail" });
  const original = console.error;
  console.error = () => {};
  try {
    expect(await check("gh pr merge 88")).toEqual({ decision: "deny", reason: "PR #88 が閉じる #5 の状態を確認できないのでブロックしました" });
  } finally {
    console.error = original;
  }
  issueLookup({ 5: "CLOSED" });
  expect(await check("gh pr merge 88")).toEqual({ decision: "allow" });
  // 「イシュー」でも同じ
  await den.mergeDesk.setMerge("a", "issues", [1, 2, 3]);
  expect(await check("gh pr merge 85")).toEqual(external);
  expect(await check("gh pr merge 87")).toEqual({ decision: "allow" });
  // 受け入れたら通す
  await den.issueDesk.acceptIssue("a", 1);
  expect(await check("gh pr merge 85")).toEqual({ decision: "allow" });
  const alerts = (await den.eventDesk.get("a")).events.filter((event) => event.tags.includes("alert")).map(({ text, url }) => ({ text, url }));
  expect(alerts).toEqual([
    { text: "「外から」の issue を閉じるので停止（PR #85）", url: "https://github.com/o/a/pull/85" },
    { text: "issue を確かめられないので停止（PR #88）", url: "https://github.com/o/a/pull/88" },
    { text: "「外から」の issue を閉じるので停止（PR #88）", url: "https://github.com/o/a/pull/88" },
    { text: "「要検討」の issue を閉じるので停止（PR #86）", url: "https://github.com/o/a/pull/86" },
    { text: "「外から」の issue を閉じるので停止（PR #85）", url: "https://github.com/o/a/pull/85" },
  ]);
});

test("マージの判定では、閉じる issue を GitHub で引き直す。持っている結果の後に外から書き換えられたら止め、引けなければ持っている結果で決める", async () => {
  fakeGh({ "o/a": [closing(85, [1])] }, { "o/a": [issueNode(1)] });
  const den = await manager([repo("a")]);
  await den.powerDesk.turnOn("a");
  await den.githubDesk.pollWork();
  await den.issueDesk.acceptIssue("a", 1);
  await den.mergeDesk.setMerge("a", "all", undefined);
  reviewed();
  const check = (command: string) => den.mergeDesk.mergeCheck("000000a0-session", command, "/p/a");
  expect(await check("gh pr merge 85")).toEqual({ decision: "allow" });
  // 見回りの前に、信頼外のアカウントが本文を書き換えた
  fakeGh({ "o/a": [closing(85, [1])] }, { "o/a": [{ ...issueNode(1), lastEditedAt: iso(h.clock + 1_000), editor: { login: "mallory" } }] });
  expect((await check("gh pr merge 85")).decision).toBe("deny");
  // 引けなければ、持っている結果（書き換えの前）で決める
  issueLookup({ 1: "fail" });
  const original = console.error;
  console.error = () => {};
  try {
    expect(await check("gh pr merge 85")).toEqual({ decision: "allow" });
  } finally {
    console.error = original;
  }
});

test("マージの判定では、10 回を超えて直されたために「外から」になった issue を閉じる PR は「10 回を超えて直された」、信頼しないアカウントが直した issue を閉じる PR は「外から」として止める", async () => {
  const pulls = { "o/a": [closing(85, [1]), closing(86, [2])] };
  fakeGh(pulls, { "o/a": [issueNode(1), issueNode(2)] });
  const den = await manager([repo("a")]);
  await den.powerDesk.turnOn("a");
  await den.githubDesk.pollWork();
  for (const n of [1, 2]) await den.issueDesk.acceptIssue("a", n);
  await den.mergeDesk.setMerge("a", "all", undefined);
  const at = (n: number) => iso(h.clock + 1_000 * n);
  const ten = Array.from({ length: 10 }, (_, i) => ({ editedAt: at(i + 2), editor: { login: "cognitom-bot" } })).reverse();
  fakeGh(pulls, {
    "o/a": [
      { ...issueNode(1), userContentEdits: { nodes: ten, pageInfo: { hasNextPage: true } }, lastEditedAt: at(11), editor: { login: "cognitom-bot" } },
      { ...issueNode(2), userContentEdits: { nodes: [{ editedAt: at(1), editor: { login: "mallory" } }], pageInfo: { hasNextPage: false } }, lastEditedAt: at(1), editor: { login: "mallory" } },
    ],
  });
  reviewed();
  const check = (command: string) => den.mergeDesk.mergeCheck("000000a0-session", command, "/p/a");
  expect(await check("gh pr merge 85")).toEqual({ decision: "deny", reason: "PR #85 が閉じる #1 は 10 回を超えて編集された issue なのでブロックしました。コンソールで受け入れ直してもらってください" });
  expect(await check("gh pr merge 86")).toEqual({ decision: "deny", reason: "PR #86 が閉じる #2 は「外から」の issue なのでブロックしました。コンソールで受け入れてもらってください" });
  const alerts = (await den.eventDesk.get("a")).events.filter((event) => event.tags.includes("alert")).map(({ text }) => text);
  expect(alerts).toEqual(["「外から」の issue を閉じるので停止（PR #86）", "10 回を超えて編集された issue を閉じるので停止（PR #85）"]);
});

test("issues でブランチから PR を引くときは、毎回問い合わせて、このリポジトリのブランチから出た open な PR で作ったのが新しいものを選ぶ", async () => {
  const at = (row: ReturnType<typeof pr>, createdAt: string, extra: Partial<ReturnType<typeof pr>> = {}) => ({ ...row, headRefName: "fix/85", createdAt, ...extra });
  fakeGh({
    "o/a": [
      // fork から同じ名前のブランチで出た PR が一番新しく、マージ権の issue を閉じる
      at(closing(92, [90]), "2026-11-06T03:00:00Z", { isCrossRepository: true }),
      // 同じリポジトリのブランチから base 違いの PR が 2 つ。新しい方は閉じない
      at(closing(91, []), "2026-11-06T02:00:00Z"),
      at(closing(85, [90]), "2026-11-06T01:00:00Z"),
    ],
  }, { "o/a": [issueNode(90), issueNode(93)] });
  const den = await manager([repo("a")]);
  await den.powerDesk.turnOn("a");
  await den.githubDesk.pollWork();
  await den.issueDesk.acceptIssue("a", 90);
  await den.issueDesk.acceptIssue("a", 93);
  await den.mergeDesk.setMerge("a", "issues", [90]);
  const views: string[][] = [];
  const held = h.gh;
  h.gh = async (args) => {
    // 閉じる issue を引き直す問い合わせは数えない
    if (!isIssueLookup(args)) views.push(args);
    return held(args);
  };
  reviewed();
  const check = (command: string) => den.mergeDesk.mergeCheck("000000a0-session", command, "/p/a");
  expect(await check("gh pr merge fix/85")).toEqual({ decision: "deny", reason: "マージ権は issue #90 を閉じる PR だけです。PR #91 はどれも閉じません" });
  h.branches["/p/a"] = "fix/85";
  expect((await check("gh pr merge --squash")).decision).toBe("deny");
  // 番号を指せば fork の PR でもその PR で判定する
  expect(await check("gh pr merge 92")).toEqual({ decision: "allow" });
  // ブランチは持っている一覧で決めず、毎回ブランチで問い合わせた。番号の PR は持っている結果で閉じるので問い合わせない
  expect(views.map(ghLabel)).toEqual(["pr view o/a fix/85", "pr view o/a fix/85"]);
  // 持っている fork の PR も、番号で問い合わせ直せる
  await den.mergeDesk.setMerge("a", "issues", [93]);
  h.gh = async () => ({ code: 0, stdout: graphqlReply("pr view", [{ ...closing(92, [93]), isCrossRepository: true }]), stderr: "" });
  expect(await check("gh pr merge 92")).toEqual({ decision: "allow" });
});

test("issues で、持っていない PR は GitHub に 1 件だけ問い合わせて引き、PR が決まらなければ止める", async () => {
  fakeGh({ "o/a": [] }, { "o/a": [issueNode(90)] });
  const den = await manager([repo("a"), repo("b")]);
  await den.powerDesk.turnOn("a");
  await den.githubDesk.pollWork();
  await den.issueDesk.acceptIssue("a", 90);
  await den.mergeDesk.setMerge("a", "issues", [90]);
  const views: string[][] = [];
  h.gh = async (args) => {
    // 閉じる issue を引き直す問い合わせは数えない
    if (!isIssueLookup(args)) views.push(args);
    if (graphqlOf(args).target === "88") return { code: 0, stdout: graphqlReply("pr view", [closing(88, [90])]), stderr: "" };
    return { code: 1, stdout: graphqlReply("pr view", []), stderr: "gh: Could not resolve to a PullRequest" };
  };
  reviewed();
  const check = (command: string) => den.mergeDesk.mergeCheck("000000a0-session", command, "/p/a");
  expect(await check("gh pr merge 88")).toEqual({ decision: "allow" });
  expect(views.map(ghLabel)).toEqual(["pr view o/a 88"]);
  // ブランチが分からない
  const unknown = await check("gh pr merge");
  expect(unknown.decision).toBe("deny");
  expect((unknown as { reason: string }).reason).toContain("マージする PR を決められない");
  // ブランチの PR がない
  h.branches["/p/a"] = "fix/99";
  expect((await check("gh pr merge")).decision).toBe("deny");
  // ほかのリポジトリ
  expect((await check("gh pr merge 88 -R o/b")).decision).toBe("deny");
  expect((await den.eventDesk.get("a")).events.slice(0, 3).map((event) => event.text)).toEqual([
    "ほかのリポジトリなので停止（PR b#88）",
    "マージ権がないので停止",
    "マージ権がないので停止",
  ]);
});

test("issues で、持っている PR がマージ権の issue を閉じなければ、その PR を 1 件だけ問い合わせ直してから判定する", async () => {
  fakeGh({ "o/a": [pr(85, "OPEN"), closing(86, [90])] }, { "o/a": [issueNode(90)] });
  const den = await manager([repo("a")]);
  await den.powerDesk.turnOn("a");
  await den.githubDesk.pollWork();
  await den.issueDesk.acceptIssue("a", 90);
  await den.mergeDesk.setMerge("a", "issues", [90]);
  const views: string[][] = [];
  // 持っている結果の後に、PR #85 の本文に Closes #90 を足した
  h.gh = async (args) => {
    // 閉じる issue を引き直す問い合わせは数えない
    if (!isIssueLookup(args)) views.push(args);
    if (graphqlOf(args).target === "85") return { code: 0, stdout: graphqlReply("pr view", [closing(85, [90])]), stderr: "" };
    return { code: 1, stdout: "", stderr: "HTTP 502" };
  };
  reviewed();
  const check = (command: string) => den.mergeDesk.mergeCheck("000000a0-session", command, "/p/a");
  expect(await check("gh pr merge 85 --squash")).toEqual({ decision: "allow" });
  expect(views.map(ghLabel)).toEqual(["pr view o/a 85"]);
  // 持っている結果で閉じるなら問い合わせない
  expect(await check("gh pr merge 86")).toEqual({ decision: "allow" });
  expect(views).toHaveLength(1);
  // 問い合わせに失敗したら、持っている結果で判定する
  await den.mergeDesk.setMerge("a", "issues", [91]);
  const denied = await check("gh pr merge 86");
  expect(denied).toEqual({ decision: "deny", reason: "マージ権は issue #91 を閉じる PR だけです。PR #86 はどれも閉じません" });
  expect(views.map(ghLabel)).toEqual(["pr view o/a 85", "pr view o/a 86"]);
  // 問い合わせ直しは 1 回の判定で合計 2 秒まで。越えたら持っている結果で判定する
  h.gh = () => new Promise(() => undefined);
  const started = Date.now();
  expect((await check("gh pr merge 86 && gh pr merge 86")).decision).toBe("deny");
  const took = Date.now() - started;
  expect(took).toBeGreaterThanOrEqual(1900);
  expect(took).toBeLessThan(3000);
});

test("issues で番号もブランチもなければ、gh と同じく追跡先（push 先）のブランチで PR を引く。fork が head なら止める", async () => {
  // 手元の feature は origin/fix/86 を追跡している。feature という名前の PR は Closes #90
  fakeGh({ "o/a": [{ ...closing(85, [90]), headRefName: "feature" }, closing(86, [])] });
  const den = await manager([repo("a")]);
  await den.powerDesk.turnOn("a");
  await den.githubDesk.pollWork();
  await den.mergeDesk.setMerge("a", "issues", [90]);
  reviewed();
  const check = (command: string) => den.mergeDesk.mergeCheck("000000a0-session", command, "/p/a");
  h.branches["/p/a"] = "feature";
  expect(await check("gh pr merge")).toEqual({ decision: "allow" });
  h.heads["/p/a"] = { kind: "branch", branch: "fix/86", repo: "O/A" };
  expect(await check("gh pr merge")).toEqual({ decision: "deny", reason: "マージ権は issue #90 を閉じる PR だけです。PR #86 はどれも閉じません" });
  expect(h.ghCalls.slice(-1).map(ghLabel)).toEqual(["pr view o/a fix/86"]);
  // 追跡先が PR の参照（refs/pull/86/head）なら、その番号
  h.heads["/p/a"] = { kind: "number", number: 86 };
  expect((await check("gh pr merge")).decision).toBe("deny");
  h.heads["/p/a"] = { kind: "number", number: 85 };
  expect(await check("gh pr merge")).toEqual({ decision: "allow" });
  // head が fork なら、gh は fork の PR を引くので決めない。git で決められないときも止める
  h.heads["/p/a"] = { kind: "branch", branch: "feature", repo: "someone/a" };
  const fork = await check("gh pr merge");
  expect(fork.decision).toBe("deny");
  expect((fork as { reason: string }).reason).toContain("マージする PR を決められない");
  h.heads["/p/a"] = null;
  expect((await check("gh pr merge")).decision).toBe("deny");
});

test("PR を決める git と gh は、1 回の判定で合計 3 秒までにする。git にかかった時間は gh の問い合わせの時間から引く", async () => {
  fakeGh({ "o/a": [] });
  const den = await manager([repo("a")]);
  await den.powerDesk.turnOn("a");
  await den.githubDesk.pollWork();
  await den.mergeDesk.setMerge("a", "issues", [90]);
  const untils: number[] = [];
  let started = Date.now();
  // git に 2 秒かかり、gh は返らない
  const desk = den.mergeDesk as unknown as { pullHead: (cwd: string, until: number) => Promise<PullHead | null> };
  desk.pullHead = async (_cwd, until) => {
    untils.push(until - started);
    await Bun.sleep(2_000);
    return { kind: "branch", branch: "fix/85", repo: null };
  };
  h.gh = () => new Promise(() => undefined);
  started = Date.now();
  const denied = await den.mergeDesk.mergeCheck("000000a0-session", "gh pr merge", "/p/a");
  const took = Date.now() - started;
  expect((denied as { reason: string }).reason).toContain("マージする PR を決められない");
  expect(untils[0]).toBeGreaterThanOrEqual(2_900);
  expect(untils[0]).toBeLessThanOrEqual(3_100);
  expect(took).toBeGreaterThanOrEqual(2_900);
  expect(took).toBeLessThan(3_500);
});

test("issues でブランチから引くときは、持っている一覧の後に同じブランチから出た新しい PR で判定する。問い合わせに失敗したら止める", async () => {
  fakeGh({ "o/a": [closing(85, [90])] });
  const den = await manager([repo("a")]);
  await den.powerDesk.turnOn("a");
  await den.githubDesk.pollWork();
  await den.mergeDesk.setMerge("a", "issues", [90]);
  reviewed();
  const check = (command: string) => den.mergeDesk.mergeCheck("000000a0-session", command, "/p/a");
  h.branches["/p/a"] = "fix/85";
  // 持っている一覧と今の PR が同じなら通す
  expect(await check("gh pr merge fix/85")).toEqual({ decision: "allow" });
  expect(await check("gh pr merge")).toEqual({ decision: "allow" });
  // 持っている一覧の後に、同じブランチから閉じる issue のない PR #95 ができた
  fakeGh({ "o/a": [closing(85, [90]), { ...closing(95, []), headRefName: "fix/85", createdAt: "2026-11-07T00:00:00Z" }] });
  expect(await check("gh pr merge fix/85")).toEqual({ decision: "deny", reason: "マージ権は issue #90 を閉じる PR だけです。PR #95 はどれも閉じません" });
  expect((await check("gh pr merge")).decision).toBe("deny");
  // 問い合わせに失敗したら、持っている一覧で決めずに止める
  h.gh = async () => ({ code: 1, stdout: "", stderr: "HTTP 502" });
  const failed = await check("gh pr merge fix/85");
  expect(failed.decision).toBe("deny");
  expect((failed as { reason: string }).reason).toContain("マージする PR を決められない");
});

test("issues で番号で引いた PR が open でなければ止める。持っている結果で open でも、問い合わせ直して閉じていれば止める", async () => {
  fakeGh({ "o/a": [pr(85, "OPEN"), closing(86, [90], "MERGED")] });
  const den = await manager([repo("a")]);
  await den.powerDesk.turnOn("a");
  await den.githubDesk.pollWork();
  await den.mergeDesk.setMerge("a", "issues", [90]);
  reviewed();
  const check = (command: string) => den.mergeDesk.mergeCheck("000000a0-session", command, "/p/a");
  // 持っている #85 は閉じる issue がないので問い合わせ直す。Closes #90 を足した後に閉じていた
  fakeGh({ "o/a": [closing(85, [90], "CLOSED"), closing(86, [90], "MERGED"), closing(87, [90], "MERGED")] });
  expect(await check("gh pr merge 85")).toEqual({ decision: "deny", reason: "PR #85 は open ではないのでブロックしました" });
  // 持っている結果でマージ済みの #86 も、問い合わせ直してマージ済みなら止める
  expect((await check("gh pr merge 86")).decision).toBe("deny");
  // 持っていない #87 を 1 件引いてマージ済みなら止める
  expect((await check("gh pr merge 87")).decision).toBe("deny");
  expect(h.ghCalls.map(ghLabel)).toEqual(["pr view o/a 85", "pr view o/a 86", "pr view o/a 87"]);
  // 持っている結果で閉じていても、問い合わせ直して open に戻っていれば通す
  fakeGh({ "o/a": [closing(86, [90])] });
  expect(await check("gh pr merge 86")).toEqual({ decision: "allow" });
});

test("issues で、閉じる issue のリポジトリが分からないものは数えない", async () => {
  const unknown = (number: number, issues: number[]) => ({ ...pr(number, "OPEN"), closingIssuesReferences: { nodes: issues.map((n) => ({ number: n })) } });
  fakeGh({ "o/a": [unknown(85, [90])] });
  const den = await manager([repo("a")]);
  await den.powerDesk.turnOn("a");
  await den.githubDesk.pollWork();
  await den.mergeDesk.setMerge("a", "issues", [90]);
  expect(await den.mergeDesk.mergeCheck("000000a0-session", "gh pr merge 85", "/p/a")).toEqual({
    decision: "deny",
    reason: "マージ権は issue #90 を閉じる PR だけです。PR #85 はどれも閉じません",
  });
});

test("issues は、閉じた issue を 1 つずつ外し、すべて外れたら none に戻る", async () => {
  fakeGh({ "o/a": [] }, { "o/a": [issue(90, "OPEN"), issue(91, "OPEN"), issue(92, "OPEN")] });
  const den = await manager([repo("a")]);
  await den.powerDesk.turnOn("a");
  await den.githubDesk.pollWork();
  await den.mergeDesk.setMerge("a", "issues", [90, 91, 92, 99]);
  fakeGh({ "o/a": [] }, { "o/a": [issue(90, "CLOSED"), issue(91, "OPEN"), issue(92, "OPEN")] });
  await den.githubDesk.pollWork();
  // 持っている結果にない #99 は、閉じたか分からないので外さない
  expect((await den.eventDesk.get("a")).merge).toMatchObject({ mode: "issues", issues: [91, 92, 99] });
  expect((await mergeEventsOf(den, "a"))[0]).toEqual({ text: "マージ権を OFF #90（issue が閉じた）", tags: ["den", "important", "quiet"], url: null });
  await den.mergeDesk.setMerge("a", "issues", [91, 92]);
  fakeGh({ "o/a": [] }, { "o/a": [issue(90, "CLOSED"), issue(91, "CLOSED"), issue(92, "CLOSED")] });
  await den.githubDesk.pollWork();
  expect((await den.eventDesk.get("a")).merge).toMatchObject({ mode: "none", issues: [] });
  // 指定がすべて外れても、記録は issue ごとのものだけ
  expect((await mergeEventsOf(den, "a")).slice(0, 3).map((event) => event.text)).toEqual([
    "マージ権を OFF #92（issue が閉じた）",
    "マージ権を OFF #91（issue が閉じた）",
    "マージ権を OFF #99",
  ]);
});

test("連絡係のお知らせ: issue が閉じて外れたマージ権は知らせず、その後の手での付け外しは知らせる", async () => {
  fakeGh({ "o/a": [] }, { "o/a": [issue(90, "OPEN"), issue(91, "OPEN")] });
  const den = await manager([repo("a")]);
  await online(den, "a");
  await den.githubDesk.pollWork();
  await den.mergeDesk.setMerge("a", "issues", [90, 91]);
  await den.noticeDesk.notices(0);
  fakeGh({ "o/a": [] }, { "o/a": [issue(90, "CLOSED"), issue(91, "OPEN")] });
  await den.githubDesk.pollWork();
  expect((await mergeEventsOf(den, "a"))[0]!.text).toBe("マージ権を OFF #90（issue が閉じた）");
  expect(await den.noticeDesk.notices(0)).toEqual({ notices: [] });
  // 閉じて外れた分と手での付け外しが混じれば、手での分だけ知らせる
  await den.mergeDesk.setMerge("a", "issues", [91, 92]);
  fakeGh({ "o/a": [] }, { "o/a": [issue(90, "CLOSED"), issue(91, "CLOSED"), issue(92, "OPEN")] });
  await den.githubDesk.pollWork();
  await den.mergeDesk.setMerge("a", "all", undefined);
  expect((await den.noticeDesk.notices(0)).notices.map((notice) => notice.text)).toEqual([noticeText(["マージ権を ON #92", "マージ権を ON（すべて）"])]);
  expect(await den.noticeDesk.notices(0)).toEqual({ notices: [] });
  await den.mergeDesk.setMerge("a", "none", undefined);
  expect((await den.noticeDesk.notices(0)).notices.map((notice) => notice.text)).toEqual([noticeText(["マージ権を OFF"])]);
});

test("連絡係のお知らせ: オフライン・接続中の人格に残っているのが issue が閉じて外れた分だけなら、取っておかずに捨てる", async () => {
  fakeGh({ "o/a": [] }, { "o/a": [issue(90, "OPEN"), issue(91, "OPEN"), issue(92, "OPEN")] });
  const den = await manager([repo("a")]);
  const pending = () => (den.noticeDesk as unknown as { pendingNotices: () => Promise<{ notices: unknown[]; held: boolean }> }).pendingNotices();
  // 見回りで issue を読むよう、メインはオンにしておく
  await online(den, "a");
  await den.githubDesk.pollWork();
  const worker = await den.powerDesk.split("a", "担当", "", null);
  await Bun.write(join(h.dir, "logs", `${worker.id}.log`), `${new Date(2_000_000).toISOString()} Heartbeat sent\n`);
  await den.mergeDesk.setMerge(worker.id, "issues", [90, 91, 92]);
  await den.noticeDesk.notices(0);
  // オフラインの人格
  await den.powerDesk.turnOff(worker.id);
  expect((await den.eventDesk.get(worker.id)).state).toBe("offline");
  fakeGh({ "o/a": [] }, { "o/a": [issue(90, "CLOSED"), issue(91, "OPEN"), issue(92, "OPEN")] });
  await den.githubDesk.pollWork();
  expect((await mergeEventsOf(den, worker.id))[0]!.text).toBe("マージ権を OFF #90（issue が閉じた）");
  expect(await pending()).toEqual({ notices: [], held: false });
  // 接続中の人格（ハートビートがまだない）
  await Bun.write(join(h.dir, "logs", `${worker.id}.log`), "");
  await den.powerDesk.turnOn(worker.id);
  expect((await den.eventDesk.get(worker.id)).state).toBe("starting");
  fakeGh({ "o/a": [] }, { "o/a": [issue(90, "CLOSED"), issue(91, "CLOSED"), issue(92, "OPEN")] });
  await den.githubDesk.pollWork();
  expect((await mergeEventsOf(den, worker.id))[0]!.text).toBe("マージ権を OFF #91（issue が閉じた）");
  expect(await pending()).toEqual({ notices: [], held: false });
  // オンラインになっても、捨てた分は知らせない
  await Bun.write(join(h.dir, "logs", `${worker.id}.log`), `${new Date(3_000_000).toISOString()} Heartbeat sent\n`);
  expect((await den.eventDesk.get(worker.id)).state).toBe("online");
  expect(await den.noticeDesk.notices(0)).toEqual({ notices: [] });
  await den.mergeDesk.setMerge(worker.id, "issues", [92, 93]);
  expect((await den.noticeDesk.notices(0)).notices.map((notice) => notice.text)).toEqual([noticeText(["マージ権を ON #93"])]);
});

test("issues は、set_later で「要検討」にした issue を外し、すべて外れたら none に戻る。Ready に戻しても付け直さず、all と指定にない issue は変えない", async () => {
  fakeGh({ "o/a": [] }, { "o/a": [issue(90, "OPEN"), issue(91, "OPEN"), issue(92, "OPEN")] });
  const den = await manager([repo("a")]);
  await den.powerDesk.turnOn("a");
  await den.githubDesk.pollWork();
  for (const n of [90, 91, 92]) await den.issueDesk.acceptIssue("a", n);
  await den.mergeDesk.setMerge("a", "issues", [90, 91]);
  const before = (await den.eventDesk.get("a")).merge.rev;
  const versions = async () => (await waitChanges(den, "a", undefined, 0)).personas;
  const personas = await versions();
  await den.issueDesk.setLater("a", 91, true);
  expect(await versions()).toBe(personas + 1);
  const after = (await den.eventDesk.get("a")).merge;
  expect(after).toMatchObject({ mode: "issues", issues: [90] });
  expect(after.rev).toBeGreaterThan(before);
  expect((await mergeEventsOf(den, "a"))[0]).toEqual({ text: "マージ権を OFF #91（要検討にした）", tags: ["den", "important"], url: null });
  // Ready に戻しても付け直さない
  await den.issueDesk.setLater("a", 91, false);
  expect((await den.eventDesk.get("a")).merge).toMatchObject({ mode: "issues", issues: [90] });
  // 指定にない issue では何もしない
  const count = (await mergeEventsOf(den, "a")).length;
  const unchanged = await versions();
  await den.issueDesk.setLater("a", 92, true);
  expect((await den.eventDesk.get("a")).merge).toMatchObject({ mode: "issues", issues: [90], rev: after.rev });
  expect(await mergeEventsOf(den, "a")).toHaveLength(count);
  expect(await versions()).toBe(unchanged);
  // 最後の 1 件なら none に戻る
  await den.issueDesk.setLater("a", 90, true);
  expect((await den.eventDesk.get("a")).merge).toMatchObject({ mode: "none", issues: [] });
  expect((await mergeEventsOf(den, "a"))[0]!.text).toBe("マージ権を OFF #90（要検討にした）");
  // all はそのまま
  await den.mergeDesk.setMerge("a", "all", undefined);
  await den.issueDesk.setLater("a", 90, false);
  await den.issueDesk.setLater("a", 90, true);
  expect((await den.eventDesk.get("a")).merge.mode).toBe("all");
});

test("issues は、受け入れた issue が外から書き換えられたら外し、受け入れ直しても付け直さない", async () => {
  fakeGh({ "o/a": [] }, { "o/a": [issue(90, "OPEN"), issue(91, "OPEN")] });
  const den = await manager([repo("a")]);
  await den.powerDesk.turnOn("a");
  await den.githubDesk.pollWork();
  for (const n of [90, 91]) await den.issueDesk.acceptIssue("a", n);
  await den.mergeDesk.setMerge("a", "issues", [90, 91]);
  const before = (await den.eventDesk.get("a")).merge.rev;
  const versions = async () => (await waitChanges(den, "a", undefined, 0)).personas;
  const personas = await versions();
  fakeGh({ "o/a": [] }, { "o/a": [{ ...issue(90, "OPEN"), lastEditedAt: iso(h.clock + 1_000), editor: { login: "mallory" } }, issue(91, "OPEN")] });
  await den.githubDesk.pollWork();
  expect(await versions()).toBe(personas + 1);
  const after = (await den.eventDesk.get("a")).merge;
  expect(after).toMatchObject({ mode: "issues", issues: [91] });
  expect(after.rev).toBeGreaterThan(before);
  expect((await mergeEventsOf(den, "a"))[0]).toEqual({ text: "マージ権を OFF #90（外から書き換えられた）", tags: ["den", "important"], url: null });
  // 見回りを重ねても重ねて外さない。受け入れ直しても付け直さない
  await den.githubDesk.pollWork();
  h.clock += 10_000;
  await den.issueDesk.acceptIssue("a", 90);
  expect((await den.eventDesk.get("a")).merge).toMatchObject({ mode: "issues", issues: [91], rev: after.rev });
  // 最後の 1 件なら none に戻る
  fakeGh({ "o/a": [] }, { "o/a": [issue(90, "OPEN"), { ...issue(91, "OPEN"), lastEditedAt: iso(h.clock + 1_000), editor: { login: "mallory" } }] });
  await den.githubDesk.pollWork();
  expect((await den.eventDesk.get("a")).merge).toMatchObject({ mode: "none", issues: [] });
});

test("外から書き換えられたら、メインの記録がない間も担当のマージ権から外す", async () => {
  fakeGh({ "o/a": [] }, { "o/a": [issue(90, "OPEN"), issue(91, "OPEN")] });
  const den = await manager([repo("a")]);
  await den.githubDesk.pollWork();
  for (const n of [90, 91]) await den.issueDesk.acceptIssue("a", n);
  const worker = await den.powerDesk.split("a", "担当", "", null);
  await den.mergeDesk.setMerge(worker.id, "issues", [90, 91]);
  // メインの記録を引けないようにする
  const store = stateOf(den).core.store;
  const get = store.get.bind(store);
  store.get = (id) => (id === "a" ? undefined : get(id));
  fakeGh({ "o/a": [] }, { "o/a": [{ ...issue(90, "OPEN"), lastEditedAt: iso(h.clock + 1_000), editor: { login: "mallory" } }, issue(91, "OPEN")] });
  await den.githubDesk.pollWork();
  store.get = get;
  expect((await den.eventDesk.get(worker.id)).merge).toMatchObject({ mode: "issues", issues: [91] });
  expect((await mergeEventsOf(den, worker.id))[0]!.text).toBe("マージ権を OFF #90（外から書き換えられた）");
});

test("all は、issue が外から書き換えられても変わらない", async () => {
  fakeGh({ "o/a": [] }, { "o/a": [issue(90, "OPEN")] });
  const den = await manager([repo("a")]);
  await den.powerDesk.turnOn("a");
  await den.githubDesk.pollWork();
  await den.issueDesk.acceptIssue("a", 90);
  await den.mergeDesk.setMerge("a", "all", undefined);
  fakeGh({ "o/a": [] }, { "o/a": [{ ...issue(90, "OPEN"), lastEditedAt: iso(h.clock + 1_000), editor: { login: "mallory" } }] });
  await den.githubDesk.pollWork();
  expect(await statusOf(den)).toEqual([[90, "external"]]);
  expect((await den.eventDesk.get("a")).merge.mode).toBe("all");
});

test("all は手でオフにしたとき、自分で止まったとき、ひと眠りしたときに none に戻る。issues は戻らない", async () => {
  const den = await manager([repo("a")]);
  await den.powerDesk.turnOn("a");
  await den.mergeDesk.setMerge("a", "all", undefined);
  await den.powerDesk.turnOff("a");
  expect((await den.eventDesk.get("a")).merge.mode).toBe("none");
  expect((await mergeEventsOf(den, "a"))[0]!.text).toBe("マージ権を OFF（オフにしたため）");

  await den.powerDesk.turnOn("a");
  await den.mergeDesk.setMerge("a", "all", undefined);
  await den.tick();
  expect((await den.eventDesk.get("a")).merge.mode).toBe("all");
  h.jobs.find((job) => job.sessionId === "000000a0-session")!.pid = null; // 落ちた
  await den.tick(); // 自動復帰の対象でなければ、立て直しを待たずに戻す
  expect((await den.eventDesk.get("a")).merge.mode).toBe("none");
  expect((await mergeEventsOf(den, "a"))[0]!.text).toBe("マージ権を OFF（オフラインになったため）");

  await den.powerDesk.turnOn("a");
  await den.mergeDesk.setMerge("a", "all", undefined);
  await askedOyasumi(den, "a", "続き");
  expect((await den.eventDesk.get("a")).merge.mode).toBe("none");
  expect((await mergeEventsOf(den, "a"))[0]).toEqual({ text: "マージ権を OFF（ひと眠りのため）", tags: ["den", "important"], url: null });

  await den.mergeDesk.setMerge("a", "issues", [90]);
  await den.powerDesk.turnOff("a");
  expect((await den.eventDesk.get("a")).merge).toMatchObject({ mode: "issues", issues: [90] });
});

test("迷ったら止める。前置き・シェル・cd・作業ディレクトリの外は、リポジトリと番号を指定しなければ止める", async () => {
  fakeGh({ "o/a": [closing(85, [])], "o/b": [] });
  const den = await manager([repo("a"), repo("b")]);
  await den.powerDesk.turnOn("a");
  await den.githubDesk.pollWork();
  await den.mergeDesk.setMerge("a", "all", undefined);
  h.branches["/p/a"] = "fix/85";
  reviewed(85);
  const check = async (command: string, cwd = "/p/a") => (await den.mergeDesk.mergeCheck("000000a0-session", command, cwd)).decision;
  // 読める前置き
  expect(await check("env GH_TOKEN=x gh pr merge 85")).toBe("none");
  expect(await check("timeout -s KILL 30 gh pr merge 85")).toBe("none");
  expect(await check("command gh pr merge 85")).toBe("none");
  expect(await check("nohup /usr/bin/gh pr merge 85")).toBe("none");
  // 読めない前置きとシェル
  expect(await check("echo 85 | xargs gh pr merge")).toBe("deny");
  expect(await check("sudo gh pr merge 85")).toBe("deny");
  expect(await check("bash -c 'gh pr merge 85'")).toBe("deny");
  expect(await check("eval gh pr merge 85")).toBe("deny");
  expect(await check("env -u X gh pr merge 85")).toBe("deny");
  expect(await check("gh api -X PUT repos/o/a/pulls/85/merge")).toBe("deny");
  // gh pr と merge の間のオプション、GH_REPO
  expect(await check("gh pr -R o/b merge 3")).toBe("deny");
  expect(await check("gh pr --repo o/a merge 85")).toBe("allow");
  expect(await check("GH_REPO=o/b gh pr merge 3")).toBe("deny");
  expect(await check("gh pr --web merge 85")).toBe("deny");
  // リポジトリや今のブランチが変わりうる
  expect(await check("cd /p/b && gh pr merge 3")).toBe("deny");
  expect(await check("git -C /p/b pull && gh pr merge 85")).toBe("deny");
  expect(await check("cd /p/a && gh pr merge 85 -R o/a")).toBe("none");
  expect(await check("cd /p/a && gh pr merge -R o/a")).toBe("deny");
  expect(await check("gh pr merge 85", "/p/b")).toBe("deny");
  expect(await check("gh pr merge 85 -R o/a", "/p/b")).toBe("allow");
  // 通すものでも、ほかの操作とつないだら allow は返さない
  expect(await check("gh pr merge 85 -R o/a --merge")).toBe("allow");
  expect(await check("gh pr merge 85 -R o/a && echo ok")).toBe("none");
  expect(await check("gh pr merge 85 --body-file body.md")).toBe("none");
  expect(await check("gh pr merge 85 -F body.md")).toBe("none");
  expect(await check("gh pr merge 85 --admin")).toBe("none");
  expect(await check("gh pr merge 85 --delete-branch")).toBe("none");
  expect(await check("gh pr merge 85 --auto --squash")).toBe("none");
  expect(await check("gh pr merge 85 --unknown")).toBe("none");
  // マージでないもの
  expect(await check("git commit -m 'gh pr merge のフック'")).toBe("none");
  expect(await check("gh issue create --body 'gh pr merge を止める'")).toBe("none");
  const alerts = (await den.eventDesk.get("a")).events.filter((event) => event.tags.includes("alert"));
  expect(alerts[0]).toMatchObject({ text: "マージ権がないので停止（PR #85）", tags: ["den", "alert"], url: "https://github.com/o/a/pull/85" });
  expect(alerts.find((event) => event.text === "マージ権がないので停止")).toBeDefined();
});

test("マージ権が none なら、読めない形でも止める", async () => {
  const den = await manager([repo("a")]);
  await den.powerDesk.turnOn("a");
  expect(await den.mergeDesk.mergeCheck("000000a0-session", "bash -c 'gh pr merge 85'", "/p/a")).toEqual({
    decision: "deny",
    reason: "マージ権がありません。コンソールの持ち主にコンソールでマージ権を付けてもらってください",
  });
});
