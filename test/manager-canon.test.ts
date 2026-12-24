// manager のテスト: 正本（設定の git と repos.json）・連絡係の待ち。下ごしらえは manager-harness.ts。
import { expect, test } from "bun:test";
import { mkdir, readdir, unlink } from "node:fs/promises";
import { join } from "node:path";
import { Canon, subcommand } from "../src/config/canon.ts";
import { DenError } from "../src/state/errors.ts";
import { transcriptPath } from "../src/transcript/logs.ts";
import { Manager } from "../src/manager.ts";
import { napHours, napOffer } from "../src/desk/nap-desk.ts";
import { handle } from "../src/api/server.ts";
import { FakeGit } from "./fake-git.ts";
import { active, askedOyasumi, code, day, fakeGh, h, issueNode, listedManager, manager, napReady, noticeText, online, profileDir, repo, systemPromptOf, useManagerHarness, writeRepos } from "./manager-harness.ts";

useManagerHarness();

/** 見回りをし、見回りが待たずに走らせた正本のコミットの終わりを待つ。失敗は見回りがログに出すので、ここでは捨てる。 */
async function canonTick(den: Manager) {
  await den.tick();
  await den.canonDesk.commitCanon().catch(() => undefined);
}

test("正本: ひと眠りのたびに handoffs/<id>.md を上書きし、手元の日時付きの日記は人格ごとに 5 本まで残す", async () => {
  h.canonGit = new FakeGit(() => h.clock);
  const den = await manager([repo("a"), repo("b")]);
  await den.powerDesk.turnOn("a");
  await den.powerDesk.turnOn("b");
  await askedOyasumi(den, "b", "b の引継書");
  const written: string[] = [];
  for (let i = 1; i <= 7; i++) {
    h.clock += 1000; // 日時付きの名前は秒まで
    await askedOyasumi(den, "a", `## 人柄\n僕。\n\n${i} 回目`);
    const file = /日記は (\S+\.md) にあります/.exec(systemPromptOf(h.calls.findLast((call) => call[0] === "--bg")!))![1]!;
    written.push(file);
    expect(await Bun.file(join(h.dir, "config", "handoffs", "a.md")).text()).toBe(`## 人柄\n僕。\n\n${i} 回目\n`);
  }
  const local = (await readdir(join(h.dir, "handoffs"))).sort();
  // 新しい 5 本だけが残り、新しいセッションが読む日記（直近の 1 本）も残る。b の分は数えない
  expect(local.filter((name) => name.startsWith("a-"))).toEqual(written.slice(2).map((file) => file.slice(file.lastIndexOf("/") + 1)));
  expect(local.filter((name) => name.startsWith("b-"))).toHaveLength(1);
  expect(await Bun.file(written.at(-1)!).text()).toBe("## 人柄\n僕。\n\n7 回目\n");
  expect((await readdir(join(h.dir, "config", "handoffs"))).sort()).toEqual(["a.md", "b.md"]);
  // ひと眠りではコミットしない
  expect(h.canonGit.commits).toEqual([]);
});

test("正本: 人格たちのひと眠りが済んでからその日に 1 回だけコミットし、決まったファイルだけを入れる。起動し直しても同じ日には重ねない", async () => {
  h.canonGit = new FakeGit(() => h.clock);
  const config = join(h.dir, "config");
  for (const name of ["repos.json", "filter.md", "filter.toml", "auth.json", "memo.txt"]) await Bun.write(join(config, name), name);
  const den = await napReady();
  // a は前の日に始めたセッションのまま、ひと眠りを待っている（2 時の前なので待つ）
  h.clock = day(1, 1);
  await canonTick(den);
  expect(h.canonGit.commits).toEqual([]);

  await askedOyasumi(den, "a", "## 人柄\n僕。\n");
  // 新しいセッションの最終活動（次の日に、ひと眠りを待つ人格に数えるため）
  await active("a", "000000a1-session", day(1, 1) / 1000);
  await Bun.write(join(config, "handoffs", "a.md.1.tmp"), "書きかけ");
  await canonTick(den);
  expect(h.canonGit.commits).toHaveLength(1);
  const commit = h.canonGit.commits[0]!;
  expect(commit.message).toBe("den: 2026-11-17");
  expect(Object.keys(commit.files).sort()).toEqual([".gitignore", "filter.md", "filter.toml", "handoffs/a.md", "personas.json", "repos.json"]);
  expect(commit.files["handoffs/a.md"]).toBe("## 人柄\n僕。\n");
  expect(JSON.parse(commit.files["personas.json"]!)).toEqual([
    { id: "a", repo: "a", role: null, group: null, origin: null, offByHand: false, sessionId: (await den.eventDesk.get("a")).session_id },
  ]);

  // 同じ日は、変わっても重ねてコミットしない。起動し直しても（最後のコミットの日を git から読む）
  await Bun.write(join(config, "repos.json"), "変えた");
  await canonTick(den);
  const again = await manager([repo("a")]);
  await canonTick(again);
  expect(h.canonGit.commits).toHaveLength(1);
  expect(h.canonGit.calls.filter((call) => subcommand(call) === "commit")).toHaveLength(1);

  // 次の日は、ひと眠りを待つ人格がいれば待ち、その日の 2 時を過ぎたら待たずにコミットする
  h.clock = day(2, 1, 59);
  await canonTick(again);
  expect(h.canonGit.commits).toHaveLength(1);
  h.clock = day(2, 2);
  await canonTick(again);
  expect(h.canonGit.commits.map((row) => row.message)).toEqual(["den: 2026-11-17", "den: 2026-11-18"]);
  expect(h.canonGit.commits[1]!.files["repos.json"]).toBe("変えた");
});

/** 日記の置き場所とメモリの場所の名前。 */
const leftovers = async () => ({
  memory: (await readdir(join(h.dir, "config", "memory"))).sort(),
  canon: (await readdir(join(h.dir, "config", "handoffs"))).sort(),
  local: (await readdir(join(h.dir, "handoffs"))).map((name) => /^(.+)-\d{8}-\d{6}\.md$/.exec(name)?.[1] ?? name).sort(),
});

/** a・b のメイン、b の担当を起こして日記を書かせ、a・b のメモリを置く。 */
async function withLeftovers() {
  h.canonGit = new FakeGit(() => h.clock);
  h.memoryRoot = join(h.dir, "config/memory");
  h.clock = day(1, 10);
  await writeRepos(["a", "b"]);
  const den = await listedManager();
  await den.powerDesk.turnOn("a");
  await den.powerDesk.turnOn("b");
  const worker = await den.powerDesk.split("b", "担当", "", null);
  for (const id of ["a", "b", worker.id]) {
    h.clock += 1000;
    await askedOyasumi(den, id, `${id} の引継書`);
  }
  await Bun.write(join(h.memoryRoot, "a", "MEMORY.md"), "a のメモリ\n");
  await Bun.write(join(h.memoryRoot, "b", "MEMORY.md"), "b のメモリ\n");
  return { den, worker };
}

test("正本: repos.json から外したリポジトリのメモリと、その人格の日記を、コミットに入れてから消す。ほかのリポジトリのものは残す", async () => {
  const { den, worker } = await withLeftovers();
  h.memoryRoot = join(h.dir, "config/memory");
  await Bun.write(join(h.memoryRoot, "b", "notes", "x.md"), "b のメモ\n");
  await Bun.write(join(h.memoryRoot, "README.md"), "置き場所の外\n");
  await mkdir(join(h.memoryRoot, "Not_Short"));

  await writeRepos(["a"]);
  await canonTick(den);
  // 消す前のコミットには入る（git の履歴から戻せる）
  expect(h.canonGit!.commits).toHaveLength(1);
  expect(Object.keys(h.canonGit!.commits[0]!.files).filter((path) => path.includes("/b") || path.includes(`/${worker.id}`)).sort()).toEqual(
    ["handoffs/b.md", `handoffs/${worker.id}.md`, "memory/b/MEMORY.md", "memory/b/notes/x.md"].sort(),
  );
  // コミットの後に、外したリポジトリのメモリと、そのメインと担当の日記を消す。短縮名の形でないディレクトリ（共有のメモリの _shared も）と直下のファイルは残す
  expect(await leftovers()).toEqual({ memory: ["Not_Short", "README.md", "_shared", "a"], canon: ["a.md"], local: ["a"] });
  expect(await Bun.file(join(h.memoryRoot, "a", "MEMORY.md")).text()).toBe("a のメモリ\n");
  // 人格の記録は残す
  expect((await den.personaDesk.list()).map((row) => row.id)).toEqual(["a"]);

  // 消したことは次の日のコミットに入る
  h.clock = day(2, 10);
  await canonTick(den);
  expect(h.canonGit!.commits).toHaveLength(2);
  expect(Object.keys(h.canonGit!.commits[1]!.files).filter((path) => path.startsWith("memory/") || path.startsWith("handoffs/")).sort()).toEqual([
    "handoffs/a.md",
    "memory/a/MEMORY.md",
  ]);
});

test("正本: repos.json で飛ばした項目（形が合わない・重なる）の名前のものは消さない。名前の分からない項目があれば何も消さない", async () => {
  const { den, worker } = await withLeftovers();
  const before = await leftovers();
  expect(before).toEqual({ memory: ["_shared", "a", "b"], canon: ["a.md", "b.md", `${worker.id}.md`].sort(), local: ["a", "b", worker.id].sort() });
  // b は owner/repo がなく、飛ばす
  await writeRepos(["a", { path: "/p/b", name: "b" }]);
  await canonTick(den);
  expect(h.canonGit!.commits).toHaveLength(1);
  expect(await leftovers()).toEqual(before);

  // b を外しても、名前のない項目があれば消さない
  await writeRepos(["a", { path: "/p/c", repo: "o/c" }]);
  h.clock = day(2, 10);
  await canonTick(den);
  expect(h.canonGit!.commits).toHaveLength(2);
  expect(await leftovers()).toEqual(before);
});

test("正本: repos.json の一覧が空か、den の読む repos.json が正本の場所でなければ、メモリも日記も消さない", async () => {
  const { den } = await withLeftovers();
  const before = await leftovers();
  await writeRepos([]);
  await canonTick(den);
  expect(h.canonGit!.commits).toHaveLength(1);
  expect(await leftovers()).toEqual(before);

  // DEN_REPOS で別の場所にした
  const other = join(h.dir, "other", "repos.json");
  await writeRepos(["a"], other);
  await writeRepos(["a"]);
  const elsewhere = await listedManager(other);
  h.clock = day(2, 10);
  await canonTick(elsewhere);
  expect(h.canonGit!.commits).toHaveLength(2);
  expect(await leftovers()).toEqual(before);
});

test("正本: 人格の記録にいない id の日記を、コミットの後に消す。おいとました担当の日記は、おいとましただけでは消さない", async () => {
  h.canonGit = new FakeGit(() => h.clock);
  h.clock = day(1, 10);
  await writeRepos(["a"]);
  const den = await listedManager();
  await den.powerDesk.turnOn("a");
  const worker = await den.powerDesk.split("a", "担当", "", null);
  const other = await den.powerDesk.split("a", "別", "", null);
  for (const id of ["a", worker.id, worker.id, other.id]) {
    h.clock += 1000; // 日時付きの名前は秒まで
    await askedOyasumi(den, id, `${id} の引継書`);
  }
  await den.powerDesk.turnOff(worker.id);
  await den.powerDesk.retire(worker.id);
  const handoffs = async () => ({
    canon: (await readdir(join(h.dir, "config", "handoffs"))).sort(),
    local: (await readdir(join(h.dir, "handoffs"))).map((name) => /^(.+)-\d{8}-\d{6}\.md$/.exec(name)![1]!).sort(),
  });
  expect(await handoffs()).toEqual({ canon: ["a.md", `${other.id}.md`, `${worker.id}.md`].sort(), local: ["a", other.id, worker.id, worker.id].sort() });
  await canonTick(den);
  expect(h.canonGit.commits).toHaveLength(1);
  expect(await handoffs()).toEqual({ canon: ["a.md", `${other.id}.md`].sort(), local: ["a", other.id].sort() });
});

test("正本: セッションを持つ人格がいなければ（正本から戻す途中）、日記を消さない", async () => {
  h.canonGit = new FakeGit(() => h.clock);
  h.clock = day(1, 10);
  await writeRepos(["a"]);
  await Bun.write(join(h.dir, "config", "handoffs", "a.md"), "前の den の引継書\n");
  await Bun.write(join(h.dir, "config", "handoffs", "a--abcde.md"), "前の den の担当の引継書\n");
  const den = await listedManager();
  await canonTick(den);
  expect(h.canonGit.commits).toHaveLength(1);
  expect((await readdir(join(h.dir, "config", "handoffs"))).sort()).toEqual(["a--abcde.md", "a.md"]);
});

test("正本: 対応中の issue を持つ人格とオフラインの人格のひと眠りは待たない。連絡係を持たない den は待たない", async () => {
  h.canonGit = new FakeGit(() => h.clock);
  fakeGh({}, { "o/a": [issueNode(1)] });
  const den = await napReady();
  // どれも 2 時の前（待つ人格がいれば待つ時刻）に見る
  h.clock = day(1, 1);
  await den.githubDesk.pollWork();
  await den.issueDesk.acceptIssue("a", 1);
  await den.queueDesk.setActive("a", 1, true);
  await canonTick(den);
  expect(h.canonGit.commits).toHaveLength(1);

  h.clock = day(2, 1);
  await den.queueDesk.setActive("a", 1, false);
  await den.powerDesk.turnOff("a");
  await canonTick(den);
  expect(h.canonGit.commits).toHaveLength(2);

  h.canonGit = new FakeGit(() => h.clock);
  const plain = await napReady({ liaison: false });
  h.clock = day(1, 1);
  await canonTick(plain);
  expect(h.canonGit.commits).toHaveLength(1);
});

test("正本: 最終活動を読めない人格（ひと眠りを頼まない）は待たない", async () => {
  h.canonGit = new FakeGit(() => h.clock);
  const den = await napReady();
  h.clock = day(1, 1);
  await unlink(transcriptPath(profileDir(null), "/p/a", "000000a0-session"));
  await canonTick(den);
  expect(h.canonGit.commits).toHaveLength(1);
});

test("正本: 日をまたいだ直後は、前の日の判定でコミットしない", async () => {
  h.canonGit = new FakeGit(() => h.clock);
  const den = await napReady({ liaison: false });
  den.canonDesk.napsDone = { day: "2026-11-16", settled: true };
  await den.canonDesk.commitCanon();
  expect(h.canonGit.calls.filter((call) => subcommand(call) === "commit" || subcommand(call) === "init")).toEqual([]);
  await canonTick(den);
  expect(h.canonGit.commits.map((row) => row.message)).toEqual(["den: 2026-11-17"]);
});

test("正本: 起動して最初の機会に、コミットの頃合いでなくても push を 1 回試す", async () => {
  h.canonGit = new FakeGit(() => h.clock);
  const den = await napReady({ liaison: false });
  await canonTick(den);
  expect(h.canonGit.commits).toHaveLength(1);
  // 前の den が push し損ねたまま止まった。次の den は、その日のコミットが済んでいても push する
  h.canonGit.remotes = ["origin"];
  const again = await manager([repo("a")]);
  await canonTick(again);
  await canonTick(again);
  expect(h.canonGit.pushes).toEqual([["push", "-q", "origin", "HEAD"]]);
  expect(h.canonGit.commits).toHaveLength(1);
});

test("正本: 最後のコミットを読めなければコミットせず、1 時間おいてやり直す", async () => {
  h.canonGit = new FakeGit(() => h.clock);
  h.canonGit.commits.push({ message: "den: 2026-11-16", at: day(0, 12), files: {} });
  await mkdir(join(h.dir, "config", ".git"), { recursive: true });
  h.canonGit.logFailure = "fatal: bad object";
  const den = await napReady({ liaison: false });
  const original = console.error;
  console.error = () => {};
  try {
    await canonTick(den);
    h.canonGit.logFailure = null;
    await canonTick(den);
  } finally {
    console.error = original;
  }
  expect(h.canonGit.calls.filter((call) => subcommand(call) === "commit")).toEqual([]);
  h.clock += 60 * 60_000;
  await canonTick(den);
  expect(h.canonGit.commits.map((row) => row.message)).toEqual(["den: 2026-11-16", "den: 2026-11-17"]);
});

test("正本: 人格がどれも一度も起動していなければ、正本の人格の一覧を書き換えず、その一覧の日記を残す", async () => {
  h.canonGit = new FakeGit(() => h.clock);
  const config = join(h.dir, "config");
  const saved = [{ id: "a", repo: "a", role: null, group: null, origin: null, offByHand: false, sessionId: "前の機械のセッション" }];
  await Bun.write(join(config, "personas.json"), `${JSON.stringify(saved, null, 2)}\n`);
  await Bun.write(join(config, "handoffs", "a.md"), "前の機械の引継書\n");
  h.clock = day(1, 9);
  const den = await manager([repo("a")], 10, 0); // 自動でオンにしない
  await canonTick(den);
  expect((await den.eventDesk.get("a")).session_id).toBeNull();
  const commit = h.canonGit.commits[0]!;
  expect(JSON.parse(commit.files["personas.json"]!)).toEqual(saved);
  expect(commit.files["handoffs/a.md"]).toBe("前の機械の引継書\n");
});

test("正本: push できなければ、その日のコミットは重ねず、push だけを 1 時間おいてやり直す。見回りは止めない", async () => {
  h.canonGit = new FakeGit(() => h.clock);
  h.canonGit.remotes = ["origin"];
  h.canonGit.pushFailure = "Could not resolve host";
  const den = await napReady({ liaison: false });
  const original = console.error;
  const errors: unknown[][] = [];
  console.error = (...args: unknown[]) => errors.push(args);
  try {
    await canonTick(den);
    await Bun.write(join(h.dir, "config", "repos.json"), "変えた");
    await canonTick(den);
  } finally {
    console.error = original;
  }
  expect(errors.filter(([head]) => head === "canon:")).toHaveLength(1);
  expect(h.canonGit.calls.filter((call) => call[0] === "push")).toHaveLength(1);
  h.canonGit.pushFailure = null;
  h.clock += 60 * 60_000;
  await canonTick(den);
  expect(h.canonGit.pushes).toEqual([["push", "-q", "origin", "HEAD"]]);
  // やり直したのは push だけ。同じ日の「den: <日付>」のコミットは 1 つ
  expect(h.canonGit.commits.map((row) => row.message)).toEqual(["den: 2026-11-17"]);
  await canonTick(den);
  expect(h.canonGit.pushes).toHaveLength(1);
});

test("正本: GitHub につなぐと、まだコミットがなければ次のコミットの後に push する。外すと push しない", async () => {
  h.canonGit = new FakeGit(() => h.clock);
  const den = await napReady({ liaison: false });
  // dir は正本の手元の場所（ホームを渡していなければ、そのままのパス）
  expect(await den.canonDesk.canonRemote()).toEqual({ dir: join(h.dir, "config"), remote: null, sync: true, account: "someone", visibility: null, push: null });
  // gh がなくても今のつなぎ先は見え、つなぐのは unavailable
  h.canonGit.ghMissing = true;
  expect(await den.canonDesk.canonRemote()).toEqual({ dir: join(h.dir, "config"), remote: null, sync: true, account: null, visibility: null, push: null });
  await expect(den.canonDesk.connectCanon("me/den-canon", undefined)).rejects.toMatchObject({ code: "unavailable" });
  h.canonGit.ghMissing = false;
  const connected = await den.canonDesk.connectCanon("me/den-canon", undefined);
  expect(connected).toMatchObject({ created: true, visibility: "private", sync: true, pushed: false, push_error: null });
  expect(h.canonGit.github["me/den-canon"]).toBe("private");
  expect(h.canonGit.pushes).toEqual([]);
  await canonTick(den);
  expect(h.canonGit.commits.map((row) => row.message)).toEqual(["den: 2026-11-17"]);
  expect(h.canonGit.pushes).toEqual([["push", "-q", "origin", "HEAD"]]);
  expect((await den.canonDesk.canonRemote()).remote?.repo).toBe("me/den-canon");
  expect((await den.canonDesk.disconnectCanon()).removed?.repo).toBe("me/den-canon");
  await expect(den.canonDesk.connectCanon("me/den-canon", "secret")).rejects.toMatchObject({ code: "invalid" });
});

test("正本: コミットがあれば、つないですぐ push する。push できなくてもつないだままにし、理由を返して 1 時間おいてやり直す", async () => {
  h.canonGit = new FakeGit(() => h.clock);
  const den = await napReady({ liaison: false });
  await canonTick(den);
  expect(h.canonGit.commits).toHaveLength(1);
  h.canonGit.pushFailure = "rejected";
  const original = console.error;
  console.error = () => {};
  try {
    const connected = await den.canonDesk.connectCanon("me/den-canon", "private");
    expect(connected).toMatchObject({ pushed: false, push_error: "git push: rejected" });
    expect(h.canonGit.remotes).toEqual(["origin"]);
    h.canonGit.pushFailure = null;
    await canonTick(den);
    expect(h.canonGit.pushes).toEqual([]);
    h.clock += 60 * 60_000;
    await canonTick(den);
    expect(h.canonGit.pushes).toEqual([["push", "-q", "origin", "HEAD"]]);
    // 同じリポジトリにつなぎ直すと、すぐ push する
    expect(await den.canonDesk.connectCanon("me/den-canon", "private")).toMatchObject({ created: false, pushed: true, push_error: null });
  } finally {
    console.error = original;
  }
});

test("正本: 送った様子を返す。コミットがなければ no_commits、送れたら時刻、送れなければ送り直し待ちと理由。起動し直しても残り、外したら消す", async () => {
  h.canonGit = new FakeGit(() => h.clock);
  const den = await napReady({ liaison: false });
  await den.canonDesk.connectCanon("me/den-canon", undefined);
  const push = async (m: Manager) => (await m.canonDesk.canonRemote()).push;
  expect(await push(den)).toEqual({ state: "no_commits", pushed_at: null, error: null, retry_at: null });

  await canonTick(den);
  const sent = h.clock;
  expect(await push(den)).toEqual({ state: "pushed", pushed_at: sent, error: null, retry_at: null });

  // 次の日のコミットは送れない
  h.clock = day(2, 9);
  await active("a", "000000a0-session", day(2, 6) / 1000);
  await Bun.write(join(h.dir, "config", "repos.json"), "変えた");
  h.canonGit.pushFailure = "Could not resolve host";
  const original = console.error;
  console.error = () => {};
  try {
    await canonTick(den);
  } finally {
    console.error = original;
  }
  expect(h.canonGit.commits).toHaveLength(2);
  const pending = { state: "pending" as const, pushed_at: sent, error: "git push: Could not resolve host", retry_at: h.clock + 60 * 60_000 };
  expect(await push(den)).toEqual(pending);

  // 起動し直しても、送り直し待ちと送れた時刻は残り、送り直す時刻まで送らない
  const again = await manager([repo("a")]);
  expect(await push(again)).toEqual(pending);
  h.canonGit.pushFailure = null;
  await canonTick(again);
  expect(h.canonGit.pushes).toHaveLength(1);
  expect(await push(again)).toEqual(pending);
  h.clock += 60 * 60_000;
  await canonTick(again);
  expect(h.canonGit.pushes).toHaveLength(2);
  const resent = h.clock;
  expect(await push(again)).toEqual({ state: "pushed", pushed_at: resent, error: null, retry_at: null });

  // 送る内容がない push では、送れた時刻を変えない。もう送れていれば、push に失敗しても送り直し待ちにしない
  h.clock += 60_000;
  const third = await manager([repo("a")]);
  await canonTick(third);
  expect(h.canonGit.pushes).toHaveLength(3);
  expect(await push(third)).toEqual({ state: "pushed", pushed_at: resent, error: null, retry_at: null });
  h.canonGit.pushFailure = "rejected";
  console.error = () => {};
  try {
    await canonTick(await manager([repo("a")]));
  } finally {
    console.error = original;
  }
  expect(await push(third)).toEqual({ state: "pushed", pushed_at: resent, error: null, retry_at: null });
  h.canonGit.pushFailure = null;

  // 記録が壊れていれば push は null にし、ほかのフィールドは返す
  const record = join(h.dir, "config", ".git", "den-push.json");
  const saved = await Bun.file(record).text();
  await Bun.write(record, "{壊れた");
  console.error = () => {};
  try {
    expect(await third.canonDesk.canonRemote()).toMatchObject({ remote: { repo: "me/den-canon" }, account: "someone", visibility: "private", push: null });
  } finally {
    console.error = original;
  }
  await Bun.write(record, saved);

  // 今のコミットを読めなくても、つなぎ先とアカウントは返す
  h.canonGit.revParseFailure = "fatal: bad object";
  console.error = () => {};
  try {
    expect(await again.canonDesk.canonRemote()).toMatchObject({ remote: { repo: "me/den-canon" }, account: "someone", push: null });
  } finally {
    console.error = original;
  }
  h.canonGit.revParseFailure = null;

  // 外すと push は null。同じ名前で作り直した（空の）リポジトリにつなぎ直しても、古い記録は当てない
  await again.canonDesk.disconnectCanon();
  delete h.canonGit.remoteHeads["me/den-canon"];
  expect(await push(again)).toBeNull();
  h.canonGit.pushFailure = "rejected";
  console.error = () => {};
  try {
    await again.canonDesk.connectCanon("me/den-canon", undefined);
  } finally {
    console.error = original;
  }
  expect(await push(again)).toMatchObject({ state: "pending", pushed_at: null, error: "git push: rejected" });
});

test("正本: 送り直す時刻は失敗した時刻から 1 時間後。エラー文が空でも送り直し待ち。外した後に記録を消せなくても外せたことにする", async () => {
  h.canonGit = new FakeGit(() => h.clock);
  const den = await napReady({ liaison: false });
  await canonTick(den);
  // push の途中で時計が進む
  h.canonGit.pushFailure = "rejected";
  h.canonGit.beforePush = () => void (h.clock += 5 * 60_000);
  const original = console.error;
  console.error = () => {};
  try {
    await den.canonDesk.connectCanon("me/den-canon", undefined);
    expect((await den.canonDesk.canonRemote()).push).toMatchObject({ state: "pending", retry_at: h.clock + 60 * 60_000 });

    await Bun.write(join(h.dir, "config", ".git", "den-push.json"), JSON.stringify({ repo: "me/den-canon", commit: null, at: null, error: "", retry_at: h.clock }));
    expect((await den.canonDesk.canonRemote()).push).toMatchObject({ state: "pending", error: "" });

    const canon = (den as unknown as { options: { canon: Canon } }).options.canon;
    canon.forgetPush = async () => {
      throw new Error("消せない");
    };
    expect((await den.canonDesk.disconnectCanon()).removed?.repo).toBe("me/den-canon");
  } finally {
    console.error = original;
  }
});

test("正本: つなぎ先を https から ssh に替えても、同じリポジトリなら送れた時刻を読む", async () => {
  h.canonGit = new FakeGit(() => h.clock);
  const den = await napReady({ liaison: false });
  await den.canonDesk.connectCanon("me/den-canon", undefined);
  await canonTick(den);
  const sent = (await den.canonDesk.canonRemote()).push;
  expect(sent?.state).toBe("pushed");
  h.canonGit.urls.origin = "git@github.com:me/den-canon.git";
  expect((await den.canonDesk.canonRemote()).push).toEqual(sent);
});

test("正本: つなぎ先の公開範囲は、読むたびに GitHub から取る。読めなければ null", async () => {
  h.canonGit = new FakeGit(() => h.clock);
  const den = await napReady({ liaison: false });
  await den.canonDesk.connectCanon("me/den-canon", undefined);
  expect((await den.canonDesk.canonRemote()).visibility).toBe("private");
  // GitHub で公開に変えた
  h.canonGit.github["me/den-canon"] = "public";
  expect((await den.canonDesk.canonRemote()).visibility).toBe("public");
  h.canonGit.ghFailure = "HTTP 502";
  expect((await den.canonDesk.canonRemote()).visibility).toBeNull();
  h.canonGit.ghFailure = null;
  h.canonGit.ghMissing = true;
  const view = await den.canonDesk.canonRemote();
  expect(view.visibility).toBeNull();
  expect(view.remote?.repo).toBe("me/den-canon");
  h.canonGit.ghMissing = false;
  // GitHub でないつなぎ先
  await den.canonDesk.disconnectCanon();
  h.canonGit.remotes = ["origin"];
  h.canonGit.urls.origin = "/srv/git/canon.git";
  expect((await den.canonDesk.canonRemote()).visibility).toBeNull();
});

test("正本: 正本を持たない den では、つなぎ先のツールは unavailable", async () => {
  const den = await manager([repo("a")]);
  await expect(den.canonDesk.canonRemote()).rejects.toMatchObject({ code: "unavailable" });
  await expect(den.canonDesk.connectCanon("me/x", undefined)).rejects.toMatchObject({ code: "unavailable" });
  await expect(den.canonDesk.disconnectCanon()).rejects.toMatchObject({ code: "unavailable" });
  await expect(den.canonDesk.setCanonSync(false)).rejects.toMatchObject({ code: "unavailable" });
});

test("正本: 送るのを止めると、つなぎ先を残したまま次のコミットの後も push しない。起動し直しても止めたまま。再開すると同じ先へすぐ送る", async () => {
  h.canonGit = new FakeGit(() => h.clock);
  const den = await napReady({ liaison: false });
  await den.canonDesk.connectCanon("me/den-canon", undefined);
  await canonTick(den);
  expect(h.canonGit.pushes).toHaveLength(1);
  await expect(den.canonDesk.setCanonSync("off")).rejects.toMatchObject({ code: "invalid" });
  expect(await den.canonDesk.setCanonSync(false)).toEqual({ sync: false, changed: true, connected: true, pushed: false, push_error: null });
  expect(await den.canonDesk.setCanonSync(false)).toMatchObject({ sync: false, changed: false });

  // 次の日のコミットの後も送らない。つなぎ先はレスポンスに残る
  h.clock = day(2, 9);
  await active("a", "000000a0-session", day(2, 6) / 1000);
  await Bun.write(join(h.dir, "config", "repos.json"), "変えた");
  await canonTick(den);
  expect(h.canonGit.commits).toHaveLength(2);
  expect(h.canonGit.pushes).toHaveLength(1);
  expect(await den.canonDesk.canonRemote()).toMatchObject({ remote: { repo: "me/den-canon" }, sync: false, push: { state: "paused", error: null, retry_at: null } });
  // 送り直し待ちの失敗があっても、止めている間は pending にしない
  const record = join(h.dir, "config", ".git", "den-push.json");
  const saved = await Bun.file(record).text();
  await Bun.write(record, JSON.stringify({ ...JSON.parse(saved), error: "git push: rejected", retry_at: h.clock + 60_000 }));
  expect((await den.canonDesk.canonRemote()).push).toMatchObject({ state: "paused", error: null, retry_at: null });
  await Bun.write(record, saved);

  // 起動し直しても止めたまま（最初の機会の push もしない）
  const again = await manager([repo("a")]);
  await canonTick(again);
  expect(h.canonGit.pushes).toHaveLength(1);
  expect((await again.canonDesk.canonRemote()).sync).toBe(false);

  // 再開すると、同じつなぎ先へすぐ送る
  expect(await again.canonDesk.setCanonSync(true)).toEqual({ sync: true, changed: true, connected: true, pushed: true, push_error: null });
  expect(h.canonGit.pushes).toHaveLength(2);
  expect(h.canonGit.remoteHeads["me/den-canon"]).toBe("00000002");
  expect(await again.canonDesk.canonRemote()).toMatchObject({ remote: { repo: "me/den-canon" }, sync: true, push: { state: "pushed" } });
});

test("正本: もう送っているときに再開しても push しない（送り直し待ちの時刻を飛ばさない）。つなぎ先がなければ connected は false", async () => {
  h.canonGit = new FakeGit(() => h.clock);
  const den = await napReady({ liaison: false });
  expect(await den.canonDesk.setCanonSync(false)).toMatchObject({ changed: true, connected: false });
  expect(await den.canonDesk.setCanonSync(true)).toEqual({ sync: true, changed: true, connected: false, pushed: false, push_error: null });
  await canonTick(den);
  h.canonGit.pushFailure = "rejected";
  const original = console.error;
  console.error = () => {};
  try {
    await den.canonDesk.connectCanon("me/den-canon", undefined);
    h.canonGit.pushFailure = null;
    expect(await den.canonDesk.setCanonSync(true)).toEqual({ sync: true, changed: false, connected: true, pushed: false, push_error: null });
    expect(h.canonGit.pushes).toEqual([]);
    expect((await den.canonDesk.canonRemote()).push).toMatchObject({ state: "pending" });
  } finally {
    console.error = original;
  }
});

test("正本: 送るか（ON/OFF）を読めなければ、見るレスポンスは sync を null にしてほかのフィールドを返し、見回りの push は 1 時間おいてやり直す", async () => {
  h.canonGit = new FakeGit(() => h.clock);
  const den = await napReady({ liaison: false });
  await den.canonDesk.connectCanon("me/den-canon", undefined);
  await canonTick(den);
  expect(h.canonGit.pushes).toHaveLength(1);
  // 次の日のコミットの後に、ON/OFF を読めない
  h.clock = day(2, 9);
  await active("a", "000000a0-session", day(2, 6) / 1000);
  await Bun.write(join(h.dir, "config", "repos.json"), "変えた");
  h.canonGit.syncReadFailure = "fatal: bad config";
  const original = console.error;
  console.error = () => {};
  try {
    expect(await den.canonDesk.canonRemote()).toMatchObject({ remote: { repo: "me/den-canon" }, sync: null, account: "someone", push: { state: "pushed" } });
    await canonTick(den);
    expect(h.canonGit.commits).toHaveLength(2);
    h.canonGit.syncReadFailure = null;
    // 次の見回りでは送らず、1 時間おいて送る
    await canonTick(den);
    expect(h.canonGit.pushes).toHaveLength(1);
    h.clock += 60 * 60_000;
    await canonTick(den);
    expect(h.canonGit.pushes).toHaveLength(2);
  } finally {
    console.error = original;
  }
});

test("正本: つなぎ先を替えられるのは送るのを止めているときだけ。止めている間につないでも送らない。別の履歴のリポジトリは断る", async () => {
  h.canonGit = new FakeGit(() => h.clock);
  const den = await napReady({ liaison: false });
  await den.canonDesk.connectCanon("me/den-canon", undefined);
  await canonTick(den);
  await expect(den.canonDesk.connectCanon("me/new-canon", undefined)).rejects.toMatchObject({ code: "conflict" });
  await den.canonDesk.setCanonSync(false);
  h.canonGit.github["me/used"] = "private";
  h.canonGit.nonEmpty.add("me/used");
  await expect(den.canonDesk.connectCanon("me/used", undefined)).rejects.toMatchObject({ code: "conflict" });
  expect(await den.canonDesk.connectCanon("me/new-canon", undefined)).toMatchObject({ remote: { repo: "me/new-canon" }, created: true, sync: false, pushed: false });
  expect(h.canonGit.pushes).toHaveLength(1);
  // 前に送っていたリポジトリに戻すとつながる
  expect(await den.canonDesk.connectCanon("me/den-canon", undefined)).toMatchObject({ remote: { repo: "me/den-canon" }, created: false, sync: false });
  expect(await den.canonDesk.setCanonSync(true)).toMatchObject({ sync: true, pushed: true });
  expect(h.canonGit.pushes).toHaveLength(2);
});

test("正本: 見回りはコミットを待たずに終わり、走っている間は重ねてコミットしない", async () => {
  h.canonGit = new FakeGit(() => h.clock);
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  const run = h.canonGit.run;
  h.canonGit.run = async (args, cwd, options) => {
    if (subcommand(args) === "commit") await held;
    return run(args, cwd, options);
  };
  const den = await napReady({ liaison: false });
  await den.tick();
  await den.tick();
  expect(h.canonGit.commits).toEqual([]);
  release();
  await den.canonDesk.commitCanon();
  expect(h.canonGit.calls.filter((call) => subcommand(call) === "commit")).toHaveLength(1);
});

test("連絡係を起動し直す間（holdNotices）はお知らせを渡さず、外したら渡す。待っていなければ止めない", async () => {
  h.liaisonOn = true;
  const den = await manager([repo("a")]);
  await online(den, "a");
  await den.noticeDesk.notices(0);
  // 連絡係が待っていない
  expect(await den.noticeDesk.holdNotices()).toBe(false);
  const waiting = den.noticeDesk.notices(3000);
  let done = false;
  void waiting.then(() => (done = true));
  expect(await den.noticeDesk.holdNotices()).toBe(true);
  await den.mergeDesk.setMerge("a", "all", undefined);
  await Bun.sleep(30);
  expect(done).toBe(false);
  expect(await den.noticeDesk.notices(0)).toEqual({ notices: [] });
  den.noticeDesk.releaseNotices();
  expect((await waiting).notices.map((notice) => notice.text)).toEqual([noticeText(["マージ権を ON（すべて）"])]);
});

test("待っている間に連絡係を起動し直したら、前の連絡係の待ちはお知らせを受けずに gone で終わり、止めている間のお知らせは新しい連絡係に渡す", async () => {
  h.liaisonOn = true;
  const den = await manager([repo("a")]);
  await online(den, "a");
  await den.noticeDesk.notices(0);
  const liaison = (den as unknown as { options: { liaison: { accepts: (gen: string | null) => boolean } } }).options.liaison;
  const old = den.noticeDesk.notices(3000, undefined, "g1");
  const oldResult = old.then(
    () => "知らせを受けた",
    (error: DenError) => error.code,
  );
  expect(await den.noticeDesk.holdNotices()).toBe(true);
  await den.mergeDesk.setMerge("a", "all", undefined);
  // 新しい連絡係を起動した（マークは g2 だけ）
  liaison.accepts = (gen) => gen === "g2";
  const fresh = den.noticeDesk.notices(3000, undefined, "g2");
  den.noticeDesk.releaseNotices();
  expect(await oldResult).toBe("gone");
  expect((await fresh).notices.map((notice) => notice.text)).toEqual([noticeText(["マージ権を ON（すべて）"])]);
});

test("起動し直す前の連絡係の待つコマンド（マークが今の連絡係のものでない）には、お知らせを渡さず 410 を返す", async () => {
  h.liaisonOn = true;
  const den = await manager([repo("a")]);
  expect(await code(den.noticeDesk.notices(0, undefined, "前の印"))).toBe("gone");
  await expect(den.noticeDesk.notices(0, undefined, "前の印")).rejects.toThrow("この待機スクリプトは、再起動する前の連絡係のものです");
  const response = await handle(den, new Request(`http://den/notices?wait=0&gen=${encodeURIComponent("前の印")}`));
  expect(response.status).toBe(410);
  expect((await handle(den, new Request("http://den/notices?wait=0&gen=今の印"))).status).toBe(200);
});

test("ひと眠りを持ちかけてよい時刻（DEN_NAP_HOURS）を読み、daemon に今持ちかけてよいかを返す", async () => {
  expect(napHours(undefined)).toBeNull();
  expect(napHours(" ")).toBeNull();
  expect(napHours("9-18")).toEqual({ from: 9, to: 18 });
  expect(napHours("22 - 6")).toEqual({ from: 22, to: 6 });
  expect(napHours("0-24")).toBeNull();
  const original = console.error;
  console.error = () => {};
  try {
    expect(napHours("朝")).toBeNull();
    expect(napHours("9-25")).toBeNull();
  } finally {
    console.error = original;
  }
  expect(napOffer(null, day(0, 3))).toBe(true);
  expect(napOffer({ from: 9, to: 18 }, day(0, 9))).toBe(true);
  expect(napOffer({ from: 9, to: 18 }, day(0, 18))).toBe(false);
  expect(napOffer({ from: 22, to: 6 }, day(0, 23))).toBe(true);
  expect(napOffer({ from: 22, to: 6 }, day(0, 5, 59))).toBe(true);
  expect(napOffer({ from: 22, to: 6 }, day(0, 12))).toBe(false);
  const den = await manager([repo("a")]);
  expect(await den.daemon()).toMatchObject({ nap_hours: null, nap_offer: true });
});

test("新しいセッションには、最初の指示を渡さない（増やすときの brief は渡す）", async () => {
  const den = await manager([repo("a")]);
  await den.powerDesk.turnOn("a");
  expect(h.calls[0]![0]).toBe("--bg");
  expect(h.calls[0]).not.toContain("--");
  await den.powerDesk.turnOff("a");
  await den.powerDesk.turnOn("a");
  expect(h.calls.at(-1)).toEqual(["--bg", "--resume", "000000a0-session"]);
  await den.powerDesk.split("a", "調査係", "", null);
  expect(h.calls.at(-1)![0]).toBe("--bg");
  expect(h.calls.at(-1)).not.toContain("--");
  await den.powerDesk.split("a", "設計係", "設計を見て", null);
  expect(h.calls.at(-1)!.slice(-2)).toEqual(["--", "設計を見て"]);
});

test("オンライン・接続中の人格の turnOn は何もしない", async () => {
  const den = await manager([repo("a")]);
  await den.powerDesk.turnOn("a");
  h.calls.length = 0;
  await den.powerDesk.turnOn("a");
  expect(h.calls).toEqual([]);
});

test("コピーが起動したら止めて失敗にする", async () => {
  const den = await manager([repo("a")]);
  await den.powerDesk.turnOn("a");
  await den.powerDesk.turnOff("a");
  h.resumeOutput = () => "backgrounded · 000000ff · x";
  expect(await code(den.powerDesk.turnOn("a"))).toBe("claude_failed");
  expect(h.calls.at(-1)).toEqual(["stop", "000000ff"]);
});

test("枠が一杯なら turnOn と split を拒否し、最も古い人格を示して、誰も止めない", async () => {
  const den = await manager([repo("a"), repo("b"), repo("c")], 2);
  await den.powerDesk.turnOn("a");
  await den.powerDesk.turnOn("b");
  await active("a", "000000a0-session", 2000);
  await active("b", "000000a1-session", 1000);
  h.calls.length = 0;
  const error = await den.powerDesk.turnOn("c").catch((caught: DenError) => caught);
  expect((error as DenError).code).toBe("slots_full");
  expect((error as DenError).message).toContain("💻 b（b）");
  expect(await code(den.powerDesk.split("a", "担当", "", null))).toBe("slots_full");
  expect(h.calls).toEqual([]);
  expect((await den.personaDesk.list()).map((row) => row.state)).toEqual(["starting", "starting", "offline"]);
  // 上限が 0 なら、示す人格がない
  const none = await manager([repo("c")], 0);
  await expect(none.powerDesk.turnOn("c")).rejects.toThrow("同時にオンにできるのは 0 人までです。どの人格もオンにできません");
});

test("turnOff は人格を止める", async () => {
  const den = await manager([repo("a")]);
  await den.powerDesk.turnOn("a");
  const result = await den.powerDesk.turnOff("a");
  expect(result.state).toBe("offline");
  expect(result.caffeinate).toBe(false);
});
