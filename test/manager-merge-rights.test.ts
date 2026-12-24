// manager のテスト: マージ権の付け外し（set_merge）・一覧（list_merge_rights）・変化のお知らせと宛先。下ごしらえは manager-harness.ts。
import { expect, test } from "bun:test";
import type { Manager } from "../src/manager.ts";
import { hasIssueRight, hasMergeRight, type MergeRight, sameMerge } from "../src/state/merge.ts";
import { callTool } from "../src/mcp/tools.ts";
import { closing, code, fakeGh, h, issue, manager, mergeEventsOf, noticeText, online, pr, repo, stateOf, useManagerHarness } from "./manager-harness.ts";

useManagerHarness();

test("set_merge でマージ権を付け外しし、変更後の merge を返す。一覧と詳細にも merge を返し、記録に残す", async () => {
  const den = await manager([repo("a")]);
  await den.powerDesk.turnOn("a");
  expect((await den.eventDesk.get("a")).merge).toMatchObject({ mode: "none", issues: [] });
  expect(await den.mergeDesk.setMerge("a", "issues", [91, 90, 91])).toMatchObject({ mode: "issues", issues: [90, 91] });
  expect((await den.personaDesk.list())[0]!.merge).toMatchObject({ mode: "issues", issues: [90, 91] });
  expect((await den.eventDesk.get("a")).merge).toMatchObject({ mode: "issues", issues: [90, 91] });
  // 同じ値なら記録を重ねない
  await den.mergeDesk.setMerge("a", "issues", [90, 91]);
  expect(await den.mergeDesk.setMerge("o/a", "all", undefined)).toMatchObject({ mode: "all", issues: [] });
  expect(await den.mergeDesk.setMerge("a", "none", [1])).toMatchObject({ mode: "none", issues: [] });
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
  await den.powerDesk.turnOn("a");
  await den.githubDesk.pollWork();
  const pullsAt = (await den.mergeDesk.listMergeRights("a")).pulls_at!;
  expect(typeof pullsAt).toBe("number");
  // マージ権がなければ、種類がなしで一覧は空
  expect(await callTool(den, "mcp", "list_merge_rights", { id: "a" })).toEqual({ id: "a", mode: "none", pulls_at: pullsAt, items: [] });
  await den.mergeDesk.setMerge("a", "issues", [1107]);
  const listed = (await callTool(den, "mcp", "list_merge_rights", { id: "a" })) as Awaited<ReturnType<Manager["mergeDesk"]["listMergeRights"]>>;
  // 「イシュー」のときは呼んだときに問い合わせ直す
  expect(listed.pulls_at).toBeGreaterThan(pullsAt);
  expect(listed).toEqual({
    id: "a",
    mode: "issues",
    pulls_at: listed.pulls_at,
    items: [{ number: 1107, pr: false, pulls: [1108], text: "#1107 → PR #1108" }],
  });
  // 閉じた PR は並べない。「なし」には問い合わせた時刻を添える。PR の番号はその PR を並べる
  await den.mergeDesk.setMerge("a", "issues", [1107, 1109, 1111]);
  const rights = await den.mergeDesk.listMergeRights("a");
  expect(rights.items.map((item) => item.text)).toEqual([
    "#1107 → PR #1108",
    `#1109 → 閉じる open な PR なし（${new Date(rights.pulls_at!).toISOString()} の問い合わせの時点）`,
    "PR #1111",
  ]);
  const lastAt = rights.pulls_at!;
  // 「すべて」と「なし」は問い合わせ直さない
  await den.mergeDesk.setMerge("a", "all", undefined);
  expect(await den.mergeDesk.listMergeRights("a")).toEqual({ id: "a", mode: "all", pulls_at: lastAt, items: [] });
  // 空の「イシュー」はなし
  await den.mergeDesk.setMerge("a", "issues", []);
  expect(await den.mergeDesk.listMergeRights("a")).toEqual({ id: "a", mode: "none", pulls_at: lastAt, items: [] });
});

test("list_merge_rights は、呼んだときに PR を問い合わせ直し、出したばかりの PR も並べる。問い合わせられないか時間を過ぎたら持っている結果で返す", async () => {
  const pulls = [closing(1108, [1107])];
  fakeGh({ "o/a": pulls }, { "o/a": [issue(1107, "OPEN"), issue(1109, "OPEN")] });
  const den = await manager([repo("a")]);
  await den.powerDesk.turnOn("a");
  await den.githubDesk.pollWork();
  await den.mergeDesk.setMerge("a", "issues", [1107, 1109]);
  // 見回りの後に出した PR
  pulls.push(closing(1110, [1109]));
  expect((await den.mergeDesk.listMergeRights("a")).items.map((item) => item.text)).toEqual(["#1107 → PR #1108", "#1109 → PR #1110"]);
  // 問い合わせられなければ、前に取った結果で返す
  const before = (await den.mergeDesk.listMergeRights("a")).pulls_at!;
  pulls.push(closing(1111, [1107]));
  const working = h.gh;
  h.gh = async () => ({ code: 1, stdout: "", stderr: "network" });
  expect(await den.mergeDesk.listMergeRights("a")).toMatchObject({ pulls_at: before, items: [{ number: 1107, pulls: [1108] }, { number: 1109, pulls: [1110] }] });
  // 問い合わせが 3 秒を過ぎたら、待たずに前に取った結果で返す（問い合わせは走らせたまま）
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  h.gh = async (args) => {
    await held;
    return working(args);
  };
  const started = Date.now();
  expect(await den.mergeDesk.listMergeRights("a")).toMatchObject({ pulls_at: before, items: [{ number: 1107, pulls: [1108] }, { number: 1109, pulls: [1110] }] });
  expect(Date.now() - started).toBeLessThan(5_000);
  h.gh = working;
  release();
  // 走らせたままの問い合わせが終わるのを待ってから閉じる
  await den.githubDesk.pollWork();
}, 10_000);

test("list_merge_rights は、PR を一度も問い合わせられていなければ PR か issue かを決めず、信頼しないアカウントの PR はマージできるものとして並べない", async () => {
  fakeGh({ "o/a": [closing(1108, [1107]), Object.assign(pr(1112, "OPEN"), { author: { login: "mallory" } })] }, { "o/a": [issue(1107, "OPEN")] });
  const den = await manager([repo("a")]);
  await den.powerDesk.turnOn("a");
  // 問い合わせる前（起動と turn_on の直後）に付けた番号は、問い合わせ直せなければ PR か issue か分からない
  await den.mergeDesk.setMerge("a", "issues", [1107, 1112]);
  const working = h.gh;
  h.gh = async () => ({ code: 1, stdout: "", stderr: "network" });
  expect(await den.mergeDesk.listMergeRights("a")).toEqual({
    id: "a",
    mode: "issues",
    pulls_at: null,
    items: [
      { number: 1107, pr: null, pulls: [], text: "#1107（den が PR をまだ問い合わせていないので、PR か issue かと、閉じる PR が分からない）" },
      { number: 1112, pr: null, pulls: [], text: "#1112（den が PR をまだ問い合わせていないので、PR か issue かと、閉じる PR が分からない）" },
    ],
  });
  h.gh = working;
  expect((await den.mergeDesk.listMergeRights("a")).items).toEqual([
    { number: 1107, pr: false, pulls: [1108], text: "#1107 → PR #1108" },
    { number: 1112, pr: true, pulls: [], text: "PR #1112（信頼するアカウントの PR でない）" },
  ]);
});

test("連絡係のお知らせ: オンラインの人格のマージ権の変化を 1 通にまとめて返し、同じものは 2 回返さない。オフラインの人格の分はオンラインになってから返す", async () => {
  const den = await manager([repo("a")]);
  await online(den, "a");
  expect(await den.noticeDesk.notices(0)).toEqual({ notices: [] });
  await den.mergeDesk.setMerge("a", "issues", [90, 91]);
  const first = await den.noticeDesk.notices(0);
  expect(first.notices).toHaveLength(1);
  expect(first.notices[0]).toMatchObject({ persona: "a", text: noticeText(["マージ権を ON #90", "マージ権を ON #91"]) });
  expect(first.notices[0]!.to).toBe("💻 表示A");
  expect(await den.noticeDesk.notices(0)).toEqual({ notices: [] });
  // オフラインの間の変化は、オンラインになるまで取っておく
  await den.powerDesk.turnOff("a");
  await den.mergeDesk.setMerge("a", "issues", [90]);
  expect(await den.noticeDesk.notices(0)).toEqual({ notices: [] });
  await online(den, "a");
  expect((await den.noticeDesk.notices(0)).notices.map((notice) => notice.text)).toEqual([noticeText(["マージ権を OFF #91"])]);
});

test("連絡係のお知らせ: 宛先のアドレスは、プロセスのソケットがあれば uds:、なければ bridge:、どちらもなければ null", async () => {
  const den = await manager([repo("a")]);
  await online(den, "a");
  const job = h.jobs.at(-1)!;
  h.socketPids.add(job.pid!);
  await den.mergeDesk.setMerge("a", "issues", [90]);
  expect((await den.noticeDesk.notices(0)).notices[0]!.address).toBe(`uds:/run/user/1000/cc-socks/${job.pid}.sock`);
  h.socketPids.clear();
  await den.mergeDesk.setMerge("a", "issues", [91]);
  expect((await den.noticeDesk.notices(0)).notices[0]!.address).toBe(`bridge:session_${job.id}`);
  h.noBridge.add(job.id);
  await den.mergeDesk.setMerge("a", "issues", [92]);
  expect((await den.noticeDesk.notices(0)).notices[0]!.address).toBeNull();
});

test("人格の一覧と詳細は、オンラインの人格に連絡係と同じアドレスを返し、オフラインなら null を返す", async () => {
  const den = await manager([repo("a")]);
  expect((await den.eventDesk.get("a")).address).toBeNull();
  await online(den, "a");
  const job = h.jobs.at(-1)!;
  h.socketPids.add(job.pid!);
  expect((await den.eventDesk.get("a")).address).toBe(`uds:/run/user/1000/cc-socks/${job.pid}.sock`);
  expect((await den.personaDesk.list()).map((row) => row.address)).toEqual([`uds:/run/user/1000/cc-socks/${job.pid}.sock`]);
  h.socketPids.clear();
  expect((await den.eventDesk.get("a")).address).toBe(`bridge:session_${job.id}`);
  await den.powerDesk.turnOff("a");
  expect((await den.eventDesk.get("a")).address).toBeNull();
  expect((await den.personaDesk.list())[0]!.address).toBeNull();
});

test("連絡係のお知らせ: 各行の頭にマージ権が変わった時刻を付け、同じ番号を付け直しても前と違う文にする。記録の文には付けない", async () => {
  const den = await manager([repo("a")]);
  await online(den, "a");
  const texts: string[] = [];
  for (const [issues, text] of [[[90], "マージ権を ON #90"], [[], "マージ権を OFF #90"], [[90], "マージ権を ON #90"]] as const) {
    await den.mergeDesk.setMerge("a", issues.length > 0 ? "issues" : "none", issues.length > 0 ? [...issues] : undefined);
    const changed = h.clock;
    // お知らせを作るのが後でも、時刻は変わったときのもの
    h.clock += 5_000;
    const { notices } = await den.noticeDesk.notices(0);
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
  await den.mergeDesk.setMerge("a", "all", undefined);
  await den.noticeDesk.notices(0);
  await den.powerDesk.turnOff("a");
  await online(den, "a");
  expect(await den.noticeDesk.notices(0)).toEqual({ notices: [] });
});

test("連絡係のお知らせ: 待っている間にマージ権が変わったら返す", async () => {
  const den = await manager([repo("a")]);
  await online(den, "a");
  await den.mergeDesk.setMerge("a", "issues", [90]);
  await den.noticeDesk.notices(0);
  const waiting = den.noticeDesk.notices(5_000);
  await Bun.sleep(10);
  await den.mergeDesk.setMerge("a", "issues", [90, 92]);
  expect((await waiting).notices.map((notice) => notice.text)).toEqual([noticeText(["マージ権を ON #92"])]);
});

test("set_merge の記録は、マージできる issue の変わった分を 1 件ずつ、外した issue、足した issue の順に残す", async () => {
  const den = await manager([repo("a")]);
  await den.powerDesk.turnOn("a");
  await den.mergeDesk.setMerge("a", "issues", [90, 91]);
  await den.mergeDesk.setMerge("a", "issues", [91, 92, 93]);
  // 「イシュー」から「なし」でも、外れた issue ごとに残す
  await den.mergeDesk.setMerge("a", "none", undefined);
  await den.mergeDesk.setMerge("a", "issues", [90]);
  // 「すべて」からは「OFF」の後に、足した issue
  await den.mergeDesk.setMerge("a", "all", undefined);
  await den.mergeDesk.setMerge("a", "issues", [91]);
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
  await den.powerDesk.turnOn("a");
  const base = (await den.eventDesk.get("a")).merge.rev;
  expect((await den.eventDesk.get("b")).merge.rev).toBe(base);
  const first = await den.mergeDesk.setMerge("a", "issues", [90]);
  expect(first.rev).toBeGreaterThan(base);
  expect((await den.eventDesk.get("a")).merge).toEqual(first);
  expect((await den.personaDesk.list()).find((p) => p.id === "a")!.merge).toEqual(first);
  // まったく同じ値なら変えない
  expect((await den.mergeDesk.setMerge("a", "issues", [90])).rev).toBe(first.rev);
  // 記録のない変更（空の「イシュー」と「なし」の行き来）でも増やす
  const empty = await den.mergeDesk.setMerge("a", "issues", []);
  const none = await den.mergeDesk.setMerge("a", "none", undefined);
  expect(empty.rev).toBeGreaterThan(first.rev);
  expect(none.rev).toBeGreaterThan(empty.rev);
  // 自動で外したときも増やす
  const all = await den.mergeDesk.setMerge("a", "all", undefined);
  await den.powerDesk.turnOff("a");
  const off = (await den.eventDesk.get("a")).merge;
  expect(off).toMatchObject({ mode: "none", issues: [] });
  expect(off.rev).toBeGreaterThan(all.rev);
  // 起動し直すと none に戻り、リビジョンは前より大きい
  const again = await manager([repo("a"), repo("b")]);
  expect((await again.eventDesk.get("a")).merge.rev).toBeGreaterThan(off.rev);
  // 一覧のデーモンの状態に、起動した時刻を返す。起動し直すと変わる
  expect((await again.daemon()).started_at).not.toBe((await den.daemon()).started_at);
});

test("retire した担当のマージ権は消さずに none にし、リビジョンを進める", async () => {
  const den = await manager([repo("a")]);
  const worker = await den.powerDesk.split("a", "担当", "", null);
  const given = await den.mergeDesk.setMerge(worker.id, "issues", [90]);
  await den.powerDesk.turnOff(worker.id);
  await den.powerDesk.retire(worker.id);
  // 同じ id で増やし直されても、開いているコンソールの持つ rev より小さくならない
  const kept = stateOf(den).mergeRights.of(worker.id);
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
  await den.powerDesk.turnOn("a");
  await den.githubDesk.pollWork();
  expect(await den.mergeDesk.setMerge("a", "issues", [])).toMatchObject({ mode: "issues", issues: [] });
  expect((await den.eventDesk.get("a")).merge).toMatchObject({ mode: "issues", issues: [] });
  expect(await den.mergeDesk.mergeCheck("000000a0-session", "gh pr merge 85", "/p/a")).toEqual({
    decision: "deny",
    reason: "マージ権がありません。コンソールの持ち主にコンソールでマージ権を付けてもらってください",
  });
  await den.mergeDesk.setMerge("a", "none", undefined);
  await den.mergeDesk.setMerge("a", "issues", []);
  expect(await mergeEventsOf(den, "a")).toEqual([]);
  // 空の指定から issue を足せば、その issue だけ残す
  await den.mergeDesk.setMerge("a", "issues", [90]);
  await den.mergeDesk.setMerge("a", "issues", []);
  expect((await mergeEventsOf(den, "a")).map((event) => event.text)).toEqual(["マージ権を OFF #90", "マージ権を ON #90"]);
  // 「すべて」から空の「イシュー」へは「OFF」だけ
  await den.mergeDesk.setMerge("a", "all", undefined);
  await den.mergeDesk.setMerge("a", "issues", []);
  expect((await mergeEventsOf(den, "a")).slice(0, 2).map((event) => event.text)).toEqual(["マージ権を OFF", "マージ権を ON（すべて）"]);
  // 空の指定は見回りで none に戻さない
  await den.githubDesk.pollWork();
  expect((await den.eventDesk.get("a")).merge).toMatchObject({ mode: "issues", issues: [] });
});

test("set_merge は知らない値、正の整数でない issue、オフラインの人格への「すべて」を拒否する", async () => {
  const den = await manager([repo("a")]);
  expect(await code(den.mergeDesk.setMerge("a", "some", []))).toBe("invalid");
  expect(await code(den.mergeDesk.setMerge("a", "issues", undefined))).toBe("invalid");
  expect(await code(den.mergeDesk.setMerge("a", "issues", [0]))).toBe("invalid");
  expect(await code(den.mergeDesk.setMerge("a", "issues", ["90"]))).toBe("invalid");
  expect(await code(den.mergeDesk.setMerge("a", "all", undefined))).toBe("conflict");
  await expect(den.mergeDesk.setMerge("a", "all", undefined)).rejects.toThrow("オフラインの人格には「すべて」を付けられません。先にオンにしてください");
  expect(await code(den.mergeDesk.setMerge("nope", "none", undefined))).toBe("not_found");
  // オフラインでも issue の指定は付けられる
  expect((await den.mergeDesk.setMerge("a", "issues", [90])).mode).toBe("issues");
});

test("set_merge の add_issue・remove_issue は、今の値に issue を 1 件ずつ足す・外す", async () => {
  const den = await manager([repo("a")]);
  await den.powerDesk.turnOn("a");
  // 「なし」から足すと、その issue だけの「イシュー」
  expect(await den.mergeDesk.setMerge("a", undefined, undefined, { add: 90 })).toMatchObject({ mode: "issues", issues: [90] });
  // 「イシュー」には足す。今の値に対して足すので、コンソールの持つ値が古くても、ほかの issue を消さない
  expect(await den.mergeDesk.setMerge("a", undefined, undefined, { add: 53 })).toMatchObject({ mode: "issues", issues: [53, 90] });
  const same = await den.mergeDesk.setMerge("a", undefined, undefined, { add: 53 });
  expect(same).toMatchObject({ mode: "issues", issues: [53, 90] });
  // 外す。指定にない issue は今のまま
  expect(await den.mergeDesk.setMerge("a", undefined, undefined, { remove: 90 })).toMatchObject({ mode: "issues", issues: [53] });
  expect((await den.mergeDesk.setMerge("a", undefined, undefined, { remove: 7 })).rev).toBe((await den.eventDesk.get("a")).merge.rev);
  // 外して 0 件なら「なし」
  expect(await den.mergeDesk.setMerge("a", undefined, undefined, { remove: 53 })).toMatchObject({ mode: "none", issues: [] });
  // 「すべて」から足すと、その issue だけの「イシュー」。「すべて」から外しても「すべて」のまま
  await den.mergeDesk.setMerge("a", "all", undefined);
  expect(await den.mergeDesk.setMerge("a", undefined, undefined, { remove: 53 })).toMatchObject({ mode: "all", issues: [] });
  expect(await den.mergeDesk.setMerge("a", undefined, undefined, { add: 54 })).toMatchObject({ mode: "issues", issues: [54] });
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
  expect(await code(den.mergeDesk.setMerge("a", "issues", [1], { add: 2 }))).toBe("invalid");
  expect(await code(den.mergeDesk.setMerge("a", undefined, undefined, { add: 0 }))).toBe("invalid");
  expect(await code(den.mergeDesk.setMerge("a", undefined, undefined, { add: "2" }))).toBe("invalid");
  expect(await code(den.mergeDesk.setMerge("a", undefined, undefined, { add: 2, remove: 3 }))).toBe("invalid");
});
