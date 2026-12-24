import { beforeEach, expect, test } from "bun:test";
import { mkdir, mkdtemp, readdir, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Canon, CANON_GITIGNORE, canonPersonas, HANDOFF_KEEP, trimHandoffs } from "../src/config/canon.ts";
import type { PersonaRecord } from "../src/state/store.ts";
import { FakeGit } from "./fake-git.ts";

let dir: string;
let git: FakeGit;
let canon: Canon;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "den-canon-"));
  git = new FakeGit(() => Date.now());
  canon = new Canon({ dir, run: git.run });
});

const record = (id: string): PersonaRecord => ({
  id,
  repo: id.split("--")[0]!,
  role: id.includes("--") ? "調査係" : null,
  group: null,
  origin: null,
  offByHand: false,
  sessionId: `${id}-session`,
  jobId: "job",
  sessionAt: 1,
  napAsked: { sessionId: "s", day: "2026-11-18" },
  transcript: null,
});

test("直近の日記は handoffs/<id>.md に 0600 で上書きする", async () => {
  await canon.writeHandoff("a", "一回目\n");
  const file = await canon.writeHandoff("a", "二回目\n");
  expect(file).toBe(join(dir, "handoffs", "a.md"));
  expect(await Bun.file(file).text()).toBe("二回目\n");
  expect((await stat(file)).mode & 0o777).toBe(0o600);
  expect(await readdir(join(dir, "handoffs"))).toEqual(["a.md"]);
});

test("日時付きの日記は人格ごとに新しい 5 本まで残し、ほかの人格（id の後ろに - が続くものも）の分は数えない", async () => {
  const handoffs = join(dir, "state");
  await mkdir(handoffs);
  const names = Array.from({ length: 7 }, (_, i) => `a-20261118-0${i}0000.md`);
  for (const name of [...names, "a--x1y2-20261101-000000.md", "b-20261101-000000.md", "a.md", "notes.txt"]) await Bun.write(join(handoffs, name), "x");
  const removed = await trimHandoffs(handoffs, "a");
  expect(removed).toEqual(names.slice(0, 2).map((name) => join(handoffs, name)));
  expect((await readdir(handoffs)).sort()).toEqual([...names.slice(2), "a--x1y2-20261101-000000.md", "a.md", "b-20261101-000000.md", "notes.txt"].sort());
  expect(HANDOFF_KEEP).toBe(5);
});

test("コミットは git init し（.git は 0700）、決まったファイル（.gitignore・repos.json・filter.md・filter.toml・*.switch・personas.json・一覧にいる人格の handoffs/<id>.md）だけを入れる", async () => {
  for (const name of ["repos.json", "filter.md", "filter.toml", "command.switch", "memory.switch", "filter.off", "auth.json", "notes.txt"]) await Bun.write(join(dir, name), name);
  await canon.writeHandoff("a", "a の引継書\n");
  await canon.writeHandoff("a--x1y2", "担当の引継書\n");
  // おいとました人格の日記は入れない
  await canon.writeHandoff("gone", "もういない\n");
  await Bun.write(join(dir, "handoffs", "a.md.123.tmp"), "書きかけ");
  await mkdir(join(dir, "handoffs", "old"), { recursive: true });
  await Bun.write(join(dir, "handoffs", "old", "a.md"), "古い");

  const result = await canon.commit(canonPersonas([record("b"), { ...record("a"), model: "opus" }, record("a--x1y2")]), "den: 2026-11-18");
  expect(result).toEqual({
    committed: true,
    // 前の den の memory.switch（共有のメモリのオン・オフ。#1101 でなくした）は入れない
    files: [".gitignore", "repos.json", "filter.md", "filter.toml", "command.switch", "personas.json", "handoffs/a--x1y2.md", "handoffs/a.md"],
  });
  expect(git.calls[0]).toEqual(["init", "-q"]);
  expect((await stat(join(dir, ".git"))).mode & 0o777).toBe(0o700);
  const commit = git.commits[0]!;
  expect(commit.message).toBe("den: 2026-11-18");
  expect(Object.keys(commit.files).sort()).toEqual([...result.files].sort());
  expect(commit.files[".gitignore"]).toBe(CANON_GITIGNORE);
  expect(commit.files["handoffs/a.md"]).toBe("a の引継書\n");
  // 人格の一覧は、戻すのに要るフィールドだけを id の順に。モデルは選んだ人格だけ
  expect(JSON.parse(commit.files["personas.json"]!)).toEqual(
    ["a", "a--x1y2", "b"].map((id) => ({ id, repo: id.split("--")[0], role: id.includes("--") ? "調査係" : null, group: null, origin: null, offByHand: false, sessionId: `${id}-session`, ...(id === "a" ? { model: "opus" } : {}) })),
  );
  // コミットでは push しない。どの git にも待つ上限を付ける
  expect(git.calls.some((call) => call[0] === "push" || call[0] === "remote")).toBe(false);
  expect(git.timeouts.every((ms) => ms > 0)).toBe(true);
});

test("手元の人格がどれもセッションを持たない（空も）なら personas.json を書き換えず、正本の一覧にいる人格の日記を入れる", async () => {
  const saved = canonPersonas([record("a")]);
  await Bun.write(join(dir, "personas.json"), `${JSON.stringify(saved, null, 2)}\n`);
  await canon.writeHandoff("a", "a の引継書\n");
  await canon.writeHandoff("b", "b の引継書\n");
  // 見回りが repos.json から作っただけの、まだ起動していないメインの記録
  const fresh = canonPersonas([{ ...record("b"), sessionId: null }]);
  const result = await canon.commit(fresh, "den: 1");
  expect(result.files).toEqual([".gitignore", "personas.json", "handoffs/a.md"]);
  expect(JSON.parse(git.commits[0]!.files["personas.json"]!)).toEqual(saved);
  expect((await canon.commit([], "den: 2")).committed).toBe(false);

  // 正本にも一覧がなければ、personas.json も日記も入れない
  const empty = new Canon({ dir: await mkdtemp(join(tmpdir(), "den-canon-")), run: git.run });
  await empty.writeHandoff("a", "a の引継書\n");
  expect((await empty.commit([], "den: 2")).files).toEqual([".gitignore"]);
});

test("リポジトリごとのメモリ（memory/<短縮名>/ の下のファイル）を、下のディレクトリも含めて入れる。memory/ の直下のファイルは入れない", async () => {
  await Bun.write(join(dir, "memory", "den", "MEMORY.md"), "- [x](x.md)\n");
  await Bun.write(join(dir, "memory", "den", "x.md"), "x");
  await Bun.write(join(dir, "memory", "lib", "sub", "y.md"), "y");
  await Bun.write(join(dir, "memory", "stray.md"), "外");
  const result = await canon.commit([], "den: 1");
  expect(result.files).toEqual([".gitignore", "memory/den/MEMORY.md", "memory/den/x.md", "memory/lib/sub/y.md"]);
  expect(git.commits[0]!.files["memory/lib/sub/y.md"]).toBe("y");
});

test("速報（reports/ の直下の md）を入れる。下のディレクトリと md でないファイルは入れない", async () => {
  await Bun.write(join(dir, "reports", "2026-11-16-000000-000.md"), "---\nkind: flash\n---\n");
  await Bun.write(join(dir, "reports", "note.txt"), "外");
  await Bun.write(join(dir, "reports", "old", "x.md"), "外");
  expect((await canon.commit([], "den: 1")).files).toEqual([".gitignore", "reports/2026-11-16-000000-000.md"]);
});

test("カスタムのレポーターの定義（reporters/ の直下の md）を入れる。md でないファイルは入れない", async () => {
  await Bun.write(join(dir, "reporters", "disk.md"), "---\ninterval: 1h\n---\n");
  await Bun.write(join(dir, "reporters", "disk.sh"), "外");
  expect((await canon.commit([], "den: 1")).files).toEqual([".gitignore", "reporters/disk.md"]);
});

test(".gitignore は決まったファイルと handoffs/*.md と reports/*.md と reporters/*.md と memory/<短縮名>/ の下のほかを外す。違っていれば書き直す", async () => {
  expect(CANON_GITIGNORE.split("\n").filter((line) => line && !line.startsWith("#"))).toEqual([
    "/*",
    "!/.gitignore",
    "!/repos.json",
    "!/filter.md",
    "!/filter.toml",
    "!/command.switch",
    "!/log.switch",
    "!/personas.json",
    "!/handoffs/",
    "/handoffs/*",
    "!/handoffs/*.md",
    "!/reports/",
    "/reports/*",
    "!/reports/*.md",
    "!/reporters/",
    "/reporters/*",
    "!/reporters/*.md",
    "!/memory/",
    "/memory/*",
    "!/memory/*/",
  ]);
  await Bun.write(join(dir, ".gitignore"), "*.log\n");
  await canon.commit([], "den: 1");
  expect(await Bun.file(join(dir, ".gitignore")).text()).toBe(CANON_GITIGNORE);
});

test("変わりがなければコミットしない。消えたファイルはコミットから外れる", async () => {
  await Bun.write(join(dir, "repos.json"), "[]");
  await Bun.write(join(dir, "filter.md"), "例");
  expect((await canon.commit([], "den: 1")).committed).toBe(true);
  expect((await canon.commit([], "den: 2")).committed).toBe(false);
  expect(git.commits).toHaveLength(1);
  // 2 回目も git init しない
  expect(git.calls.filter((call) => call[0] === "init")).toHaveLength(1);

  await Bun.file(join(dir, "filter.md")).delete();
  expect((await canon.commit([], "den: 3")).committed).toBe(true);
  expect(Object.keys(git.commits[1]!.files)).not.toContain("filter.md");
});

test("コマンドフィルターの前の名前のファイル（commands.md・commands.toml）は、移さず、コミットにも入れない", async () => {
  await Bun.write(join(dir, "commands.md"), "例");
  await Bun.write(join(dir, "commands.toml"), "version = 0\n");
  const result = await canon.commit([], "den: 1");
  expect(result.files).toEqual([".gitignore"]);
  expect(await Bun.file(join(dir, "commands.md")).exists()).toBe(true);
  expect(await Bun.file(join(dir, "filter.md")).exists()).toBe(false);
});

test("push は最初のリモートに今のブランチを送る。リモートかコミットがなければ送らない。送れなければ失敗にする", async () => {
  git.remotes = ["origin"];
  expect(await canon.push()).toBeNull();
  git.remotes = [];
  await canon.commit([], "den: 1");
  expect(await canon.push()).toBeNull();
  expect(git.pushes).toEqual([]);
  git.remotes = ["origin", "backup"];
  expect(await canon.push()).toBe("origin");
  expect(git.pushes).toEqual([["push", "-q", "origin", "HEAD"]]);
  git.pushFailure = "Could not resolve host";
  await expect(canon.push()).rejects.toThrow("git push: Could not resolve host");
});

test("送った様子を .git に残し、作り直した Canon でも読める。送れなかったら前に送れた時刻を残して理由を足す。owner/repo で比べ、外したら消す", async () => {
  git.remotes = ["origin"];
  git.urls.origin = "https://github.com/me/canon.git";
  const remote = async () => (await canon.remote())!;
  expect(await canon.head()).toBeNull();
  expect(await canon.pushRecord(await remote())).toBeNull();
  await canon.commit([], "den: 1");
  const head = await canon.head();
  expect(head).not.toBeNull();
  // 時刻は送れたときに読む
  let clock = 1;
  await canon.push(() => clock++);
  expect(clock).toBe(2);
  await Bun.write(join(dir, "repos.json"), "[]\n");
  await canon.commit([], "den: 2");
  git.pushFailure = "rejected";
  // 送り直す時刻は、失敗した時刻から retryMs 後
  await expect(canon.push(() => 5, 94)).rejects.toMatchObject({ message: "git push: rejected", retryAt: 99 });
  const again = new Canon({ dir, run: git.run });
  expect(await again.pushRecord(await remote())).toEqual({ repo: "me/canon", commit: head, at: 1, error: "git push: rejected", retry_at: 99 });
  expect(await again.head()).not.toBe(head);
  // ssh に替えても同じつなぎ先。ほかのリポジトリなら読まない
  git.urls.origin = "git@github.com:Me/Canon.git";
  expect((await again.pushRecord(await remote()))?.commit).toBe(head);
  git.urls.origin = "https://github.com/me/other.git";
  expect(await again.pushRecord(await remote())).toBeNull();
  // 送れたら送り直し待ちを消す
  git.urls.origin = "https://github.com/me/canon.git";
  git.pushFailure = null;
  await again.push(() => 7);
  expect(await again.pushRecord(await remote())).toEqual({ repo: "me/canon", commit: await again.head(), at: 7, error: null, retry_at: null });
  await again.forgetPush();
  expect(await again.pushRecord(await remote())).toBeNull();
});

test("送れた後に記録を書けなくても送れたことにし、前の失敗の記録を消す（送り直し待ちに見せない）", async () => {
  git.remotes = ["origin"];
  await canon.commit([], "den: 1");
  git.pushFailure = "rejected";
  await expect(canon.push()).rejects.toThrow("git push: rejected");
  const remote = (await canon.remote())!;
  expect((await canon.pushRecord(remote))?.error).toBe("git push: rejected");
  git.pushFailure = null;
  // 記録の書き込みだけを失敗させる（消すのは通る）
  const writeAtomic = (canon as unknown as { writePushRecord: () => Promise<void> }).writePushRecord;
  (canon as unknown as { writePushRecord: () => Promise<void> }).writePushRecord = async () => {
    throw new Error("disk full");
  };
  const original = console.error;
  const errors: unknown[][] = [];
  console.error = (...args: unknown[]) => void errors.push(args);
  try {
    expect(await canon.push()).toBe("origin");
  } finally {
    console.error = original;
    (canon as unknown as { writePushRecord: () => Promise<void> }).writePushRecord = writeAtomic;
  }
  expect(errors).toHaveLength(1);
  expect(await canon.pushRecord(remote)).toBeNull();
});

test("送る内容がない push は送れた時刻を変えず、もう送れていれば失敗しても記録を書かない。記録が壊れていれば読むのは失敗にする", async () => {
  git.remotes = ["origin"];
  await canon.commit([], "den: 1");
  const remote = (await canon.remote())!;
  await canon.push(() => 1);
  await canon.push(() => 2);
  expect((await canon.pushRecord(remote))?.at).toBe(1);
  git.pushFailure = "rejected";
  await expect(canon.push(() => 3)).rejects.toThrow("git push: rejected");
  expect(await canon.pushRecord(remote)).toEqual({ repo: "o/origin", commit: await canon.head(), at: 1, error: null, retry_at: null });
  git.pushFailure = null;
  await Bun.write(join(dir, ".git", "den-push.json"), '{"repo": 1}');
  await expect(canon.pushRecord(remote)).rejects.toThrow("スキーマが違います");
  await Bun.write(join(dir, ".git", "den-push.json"), "{壊れた");
  await expect(canon.pushRecord(remote)).rejects.toThrow();
  // 壊れた記録は、push で書き直す
  const original = console.error;
  console.error = () => {};
  try {
    await canon.push(() => 4);
  } finally {
    console.error = original;
  }
  expect((await canon.pushRecord(remote))?.at).toBe(4);
});

test("gh を動かせなければ（ENOENT でない失敗も）、アカウントは null", async () => {
  const gh = new Canon({ dir, run: git.run, gh: git.gh });
  git.ghThrow = "spawn failed";
  expect(await gh.account()).toBeNull();
});

test("つなぐとき（リモートを足すとき）に、前の送った記録を消す", async () => {
  const gh = new Canon({ dir, run: git.run, gh: git.gh });
  await canon.commit([], "den: 1");
  // den の外でリモートを外したが、記録は残っている
  await Bun.write(join(dir, ".git", "den-push.json"), JSON.stringify({ repo: "me/den-canon", commit: "00000001", at: 1, error: null, retry_at: null }));
  const connected = await gh.connect("me/den-canon");
  expect(await gh.pushRecord(connected.remote)).toBeNull();
});

test("den の最後のコミットの件名（den: <YYYY-MM-DD>）から日付を読む。コミットの時刻は見ない。リポジトリかそのコミットがなければ null。git log が失敗したら失敗にする", async () => {
  expect(await canon.lastCommitDay()).toBeNull();
  await mkdir(join(dir, ".git"));
  expect(await canon.lastCommitDay()).toBeNull();
  git.commits.push({ message: "手で直した\n\nden: 2026-11-01 と本文に書いた", at: 5_000_000, files: {} });
  git.commits.push({ message: "den: 日付でない", at: 6_000_000, files: {} });
  expect(await canon.lastCommitDay()).toBeNull();
  // rebase などで時刻が替わっても、件名の日付を読む
  git.commits.push({ message: "den: 2026-11-18", at: 1_000, files: {} });
  git.commits.push({ message: "手で足した", at: 9_000_000, files: {} });
  expect(await canon.lastCommitDay()).toBe("2026-11-18");
  git.logFailure = "fatal: bad object";
  await expect(canon.lastCommitDay()).rejects.toThrow("git log: fatal: bad object");
});

test("コミットは署名とフックを止め、名前とメールが設定されていなければ den の既定で入れる", async () => {
  await canon.commit([], "den: 1");
  expect(git.commits[0]!.config).toEqual(["-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null"]);
  git.config = { "user.email": "user@example.com" };
  await Bun.write(join(dir, "repos.json"), "[]");
  await canon.commit([], "den: 2");
  expect(git.commits[1]!.config).toEqual(["-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null", "-c", "user.name=den"]);
  git.config = {};
  await Bun.write(join(dir, "repos.json"), "[1]");
  await canon.commit([], "den: 3");
  expect(git.commits[2]!.config).toEqual(["-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null", "-c", "user.name=den", "-c", "user.email=den@localhost"]);
});

test("git が上限を過ぎたら、結果を待たずに失敗にする", async () => {
  const quick = new Canon({ dir, run: git.run, timeoutMs: 20, pushTimeoutMs: 30 });
  await quick.commit([], "den: 1");
  git.remotes = ["origin"];
  git.hang.add("push");
  await expect(quick.push()).rejects.toThrow("git push: 0.03 秒で終わりません");
  expect(git.timeouts.at(-1)).toBe(30);
  git.hang.add("rm");
  await expect(quick.commit([], "den: 2")).rejects.toThrow("git rm: 0.02 秒で終わりません");
});

test("書いた後に一時ファイルを残さない", async () => {
  await canon.writeHandoff("a", "x\n");
  expect((await readdir(join(dir, "handoffs"))).filter((name) => name.endsWith(".tmp"))).toEqual([]);
});

test("つなぐ: GitHub になければ（404）非公開で作り、gh の git_protocol に合わせた URL を origin に足す。push はしない", async () => {
  const gh = new Canon({ dir, run: git.run, gh: git.gh });
  expect(await gh.remote()).toBeNull();
  const connected = await gh.connect("me/den-canon", null);
  expect(connected).toEqual({ remote: { name: "origin", url: "https://github.com/me/den-canon.git", repo: "me/den-canon" }, created: true, visibility: "private", replaced: false });
  expect(git.ghCalls).toContainEqual(["repo", "create", "me/den-canon", "--private", "--description", "den の設定のバックアップ（~/.config/den/）"]);
  // リポジトリがなければ作る（.git は 0700）
  expect((await stat(join(dir, ".git"))).mode & 0o777).toBe(0o700);
  expect(await gh.remote()).toEqual(connected.remote);
  expect(git.calls.some((call) => call[0] === "push" || call[0] === "ls-remote")).toBe(false);
  // 同じリポジトリなら、そのまま返す（作り直さず、足し直さない）
  expect(await gh.connect("me/den-canon")).toEqual({ ...connected, created: false });
  expect(git.remotes).toEqual(["origin"]);
});

test("つなぐ: ssh の設定なら ssh の URL。あるリポジトリは作らない", async () => {
  const gh = new Canon({ dir, run: git.run, gh: git.gh });
  git.protocol = "ssh";
  git.github["me/canon"] = "private";
  // 末尾の .git は落とす
  expect(await gh.connect("me/canon.git")).toEqual({ remote: { name: "origin", url: "git@github.com:me/canon.git", repo: "me/canon" }, created: false, visibility: "private", replaced: false });
  expect(git.ghCalls.some((call) => call[1] === "create")).toBe(false);
  expect(git.ghCalls).toContainEqual(["api", "-i", "repos/me/canon"]);
  // あるリポジトリは、内容（空か、手元の続きか）を確かめてからつなぐ
  expect(git.calls).toContainEqual(["ls-remote", "git@github.com:me/canon.git"]);
  expect(await gh.connect("me/canon.git")).toMatchObject({ created: false });
  expect(git.remotes).toEqual(["origin"]);
});

test("つなぐ: 別の履歴のリポジトリは断る（手元にコミットがなくても）", async () => {
  const gh = new Canon({ dir, run: git.run, gh: git.gh });
  git.github["me/used"] = "private";
  git.nonEmpty.add("me/used");
  // 手元にまだコミットがなければ、取り込みはまだできないと断る
  await expect(gh.connect("me/used")).rejects.toMatchObject({ code: "conflict", message: expect.stringContaining("取り込む") });
  await gh.commit([canonPersonas([record("a")])[0]!], "den: 2026-11-18");
  await expect(gh.connect("me/used")).rejects.toMatchObject({ code: "conflict", message: expect.stringContaining("別の履歴") });
  // 手元にないコミットは取ってきてから比べる
  expect(git.calls).toContainEqual(["fetch", "-q", "--no-tags", "https://github.com/me/used.git", "refs/heads/main"]);
  expect(git.remotes).toEqual([]);
});

test("つなぐ: detached HEAD は conflict、確かめる間にリモートが動いた（merge-base が 128）は github_failed", async () => {
  const gh = new Canon({ dir, run: git.run, gh: git.gh });
  git.github["me/used"] = "private";
  git.nonEmpty.add("me/used");
  await gh.commit([canonPersonas([record("a")])[0]!], "den: 2026-11-18");
  git.detached = true;
  await expect(gh.connect("me/used")).rejects.toMatchObject({ code: "conflict", message: expect.stringContaining("detached") });
  git.detached = false;
  // fetch では取れなかった（リモートが動いた）
  git.fetchMisses = true;
  await expect(gh.connect("me/used")).rejects.toMatchObject({ code: "github_failed" });
  expect(git.remotes).toEqual([]);
});

test("つなぐ: 前に送っていたリポジトリ（手元がその続き）は、指定し直すとつなぐ", async () => {
  const gh = new Canon({ dir, run: git.run, gh: git.gh });
  await gh.connect("me/den-canon");
  await gh.commit([canonPersonas([record("a")])[0]!], "den: 2026-11-17");
  await gh.push();
  expect(git.remoteHeads["me/den-canon"]).toBe("00000001");
  await gh.disconnect();
  // 送った後にコミットが進んでいても、続きなのでつなぐ
  await Bun.write(join(dir, "repos.json"), "変えた");
  await gh.commit([canonPersonas([record("a")])[0]!], "den: 2026-11-18");
  expect((await gh.connect("me/den-canon")).remote.repo).toBe("me/den-canon");
  expect(git.calls.some((call) => call[0] === "fetch")).toBe(false);
  expect(git.calls).toContainEqual(["merge-base", "--is-ancestor", "00000001", "00000002"]);
  expect(git.remotes).toEqual(["origin"]);
});

test("つなぐ: ほかのつなぎ先は、replace なら付け替え、そうでなければ断る", async () => {
  const gh = new Canon({ dir, run: git.run, gh: git.gh });
  await gh.connect("me/first");
  await expect(gh.connect("me/second")).rejects.toMatchObject({ code: "conflict", message: expect.stringContaining("push を一時停止して") });
  expect(await gh.connect("me/second", "private", true)).toMatchObject({ remote: { name: "origin", url: "https://github.com/me/second.git", repo: "me/second" }, replaced: true });
  // 外してから足す（前のリポジトリの refs/remotes/origin/* を残さない）
  const remoteCalls = git.calls.filter((call) => call[0] === "remote" && (call[1] === "remove" || call[1] === "add"));
  expect(remoteCalls.slice(-2)).toEqual([
    ["remote", "remove", "origin"],
    ["remote", "add", "origin", "https://github.com/me/second.git"],
  ]);
  expect(git.remotes).toEqual(["origin"]);
  // 付け替えられないリポジトリなら、前のつなぎ先を残す
  git.github["me/used"] = "private";
  git.nonEmpty.add("me/used");
  await expect(gh.connect("me/used", "private", true)).rejects.toMatchObject({ code: "conflict" });
  expect((await gh.remote())?.repo).toBe("me/second");
  // 足せなければ、前のつなぎ先を足し直して戻す
  git.remoteAddFailure = true;
  await expect(gh.connect("me/third", "private", true)).rejects.toThrow();
  expect(await gh.remote()).toEqual({ name: "origin", url: "https://github.com/me/second.git", repo: "me/second" });
});

test("つなぐ: origin でないつなぎ先も、外してから origin を足す。足せなければ前の名前と URL で戻す", async () => {
  const gh = new Canon({ dir, run: git.run, gh: git.gh });
  await mkdir(join(dir, ".git"), { recursive: true });
  git.remotes = ["backup"];
  git.urls.backup = "https://github.com/me/old.git";
  git.remoteAddFailure = true;
  await expect(gh.connect("me/new", "private", true)).rejects.toThrow();
  expect(git.remotes).toEqual(["backup"]);
  expect(git.urls.backup).toBe("https://github.com/me/old.git");
  expect(await gh.connect("me/new", "private", true)).toMatchObject({ remote: { name: "origin", repo: "me/new" }, replaced: true });
  expect(git.remotes).toEqual(["origin"]);
});

test("つなぐ: リモートのほうが進んでいれば、別の履歴とは別の文で断る", async () => {
  const gh = new Canon({ dir, run: git.run, gh: git.gh });
  git.github["me/ahead"] = "private";
  await gh.commit([canonPersonas([record("a")])[0]!], "den: 2026-11-18");
  // 別の開発機から、手元の続きのコミットが送られた
  git.remoteHeads["me/ahead"] = "00000005";
  await expect(gh.connect("me/ahead")).rejects.toMatchObject({ code: "conflict", message: expect.stringContaining("進んでいます") });
  expect(git.calls).toContainEqual(["merge-base", "--is-ancestor", "00000001", "00000005"]);
  expect(git.remotes).toEqual([]);
});

test("送るか（ON/OFF）は .git/config に書き、作り直した Canon でも読める。書いていなければ送る", async () => {
  expect(await canon.sync()).toBe(true);
  await canon.setSync(false);
  expect(git.config["den.sync"]).toBe("false");
  expect(await new Canon({ dir, run: git.run }).sync()).toBe(false);
  await canon.setSync(true);
  expect(await canon.sync()).toBe(true);
  // 真偽として読む（no・off・0 も OFF）。読めない値は失敗
  for (const value of ["no", "off", "0", "FALSE"]) {
    git.config["den.sync"] = value;
    expect(await canon.sync()).toBe(false);
  }
  git.config["den.sync"] = "yes";
  expect(await canon.sync()).toBe(true);
  git.config["den.sync"] = "maybe";
  await expect(canon.sync()).rejects.toThrow("bad boolean");
});

test("つなぐ: gh がなければ unavailable、今のアカウントは null。正本のディレクトリがなくても gh を動かす", async () => {
  const missing = join(dir, "not-yet");
  const gh = new Canon({ dir: missing, run: git.run, gh: git.gh });
  expect(await gh.account()).toBe("someone");
  git.ghMissing = true;
  expect(await gh.account()).toBeNull();
  await expect(gh.connect("me/x")).rejects.toMatchObject({ code: "unavailable" });
  expect(git.remotes).toEqual([]);
});

test("つなぐ: 公開範囲が違うリポジトリ、ほかのつなぎ先、形の違う名前、gh のないとき・失敗は断る", async () => {
  const gh = new Canon({ dir, run: git.run, gh: git.gh });
  git.github["me/open"] = "public";
  await expect(gh.connect("me/open", "secret")).rejects.toMatchObject({ code: "invalid" });
  await expect(gh.connect("me/open")).rejects.toMatchObject({ code: "conflict" });
  expect(git.remotes).toEqual([]);
  // 公開で頼まれたら、公開のリポジトリにつなぐ
  expect((await gh.connect("me/open", "public")).visibility).toBe("public");
  await expect(gh.connect("me/other")).rejects.toMatchObject({ code: "conflict" });
  await expect(gh.connect("not a repo")).rejects.toMatchObject({ code: "invalid" });
  expect(await gh.disconnect()).toEqual({ name: "origin", url: "https://github.com/me/open.git", repo: "me/open" });
  await expect(new Canon({ dir, run: git.run }).connect("me/x")).rejects.toMatchObject({ code: "unavailable" });
  git.ghFailure = "HTTP 502";
  await expect(gh.connect("me/x")).rejects.toMatchObject({ code: "github_failed" });
  expect(git.remotes).toEqual([]);
});

test("外す: 最初のリモートを外す。なければ null", async () => {
  const gh = new Canon({ dir, run: git.run, gh: git.gh });
  expect(await gh.disconnect()).toBeNull();
  await gh.connect("me/den-canon");
  expect((await gh.disconnect())?.repo).toBe("me/den-canon");
  expect(await gh.remote()).toBeNull();
  expect(await gh.account()).toBe("someone");
});

test("作る（den init）: まだないか空のときだけ git init する（ディレクトリと .git は 0700）。内容があれば断る", async () => {
  // 空のディレクトリはよい
  expect(await canon.isEmpty()).toBe(true);
  await canon.create();
  dir = await mkdtemp(join(tmpdir(), "den-canon-"));
  const fresh = new Canon({ dir: join(dir, "new"), run: git.run });
  expect(await fresh.isEmpty()).toBe(true);
  await fresh.create();
  expect((await stat(join(dir, "new"))).mode & 0o777).toBe(0o700);
  expect((await stat(join(dir, "new", ".git"))).mode & 0o777).toBe(0o700);
  expect(await fresh.isEmpty()).toBe(false);
  await expect(fresh.create()).rejects.toMatchObject({ code: "conflict" });
  // ディレクトリでないものがあれば、空とはみなさない
  await Bun.write(join(dir, "file"), "x");
  expect(await new Canon({ dir: join(dir, "file"), run: git.run }).isEmpty()).toBe(false);
});

test("取り込む（den init --sync）: GitHub の正本を clone し、送るのを ON にし、日記を 0600 にする。つなぎ先は gh の git_protocol に合わせる", async () => {
  git.github["me/canon"] = "private";
  git.protocol = "ssh";
  git.contents["me/canon"] = { "repos.json": '{"repos":[]}\n', "personas.json": "[]\n", "handoffs/a.md": "a の引継書\n" };
  const target = join(dir, "den");
  const gh = new Canon({ dir: target, run: git.run, gh: git.gh });
  // 末尾の .git は落とす
  const imported = await gh.importFrom("me/canon.git");
  expect(imported).toEqual({ remote: { name: "origin", url: "git@github.com:me/canon.git", repo: "me/canon" }, head: "00000001", then: undefined });
  expect(git.calls).toContainEqual(["clone", "-q", "--", "git@github.com:me/canon.git", "."]);
  expect(await Bun.file(join(target, "repos.json")).text()).toBe('{"repos":[]}\n');
  expect((await stat(join(target, "handoffs", "a.md"))).mode & 0o777).toBe(0o600);
  expect((await stat(target)).mode & 0o777).toBe(0o700);
  expect((await stat(join(target, ".git"))).mode & 0o777).toBe(0o700);
  expect(await gh.sync()).toBe(true);
  expect(git.config["den.sync"]).toBe("true");
  // 内容があれば断る
  await expect(gh.importFrom("me/canon")).rejects.toMatchObject({ code: "conflict" });
});

test("取り込む: 空のリポジトリは head が null。ないリポジトリは not_found、形の違う名前は invalid、gh がなければ unavailable", async () => {
  git.github["me/empty"] = "private";
  const gh = new Canon({ dir, run: git.run, gh: git.gh });
  await expect(gh.importFrom("not a repo")).rejects.toMatchObject({ code: "invalid" });
  await expect(gh.importFrom("me/none")).rejects.toMatchObject({ code: "not_found" });
  await expect(new Canon({ dir, run: git.run }).importFrom("me/empty")).rejects.toMatchObject({ code: "unavailable" });
  expect(await readdir(dir)).toEqual([]);
  expect(await gh.importFrom("me/empty")).toEqual({ remote: { name: "origin", url: "https://github.com/me/empty.git", repo: "me/empty" }, head: null, then: undefined });
});

test("取り込む: 前からある den.env だけなら空とみなし、残したまま取り込む。続き（then）の結果を返す", async () => {
  git.github["me/canon"] = "private";
  git.contents["me/canon"] = { "repos.json": "{}\n" };
  await Bun.write(join(dir, "den.env"), "DEN_BIND=0.0.0.0\n");
  expect(await canon.isEmpty()).toBe(true);
  const gh = new Canon({ dir, run: git.run, gh: git.gh });
  expect((await gh.importFrom("me/canon", async ({ head }) => `続き ${head}`)).then).toBe("続き 00000001");
  expect((await readdir(dir)).sort()).toEqual([".git", "den.env", "repos.json"]);
  expect(await Bun.file(join(dir, "den.env")).text()).toBe("DEN_BIND=0.0.0.0\n");
  // 一時ディレクトリは残さない
  expect(await Bun.file(`${dir}.init-${process.pid}`).exists()).toBe(false);
});

test("取り込む: clone の後（続きも）で失敗したら、取り込んだものを片付ける（前からある den.env は残す）", async () => {
  git.github["me/canon"] = "private";
  git.contents["me/canon"] = { "repos.json": "{}\n", "handoffs/a.md": "a\n" };
  await Bun.write(join(dir, "den.env"), "x\n");
  const gh = new Canon({ dir, run: git.run, gh: git.gh });
  await expect(gh.importFrom("me/canon", async () => {
    throw new Error("人格の記録を書けません");
  })).rejects.toThrow("人格の記録を書けません");
  expect(await readdir(dir)).toEqual(["den.env"]);
  // 打ち直せる
  expect((await gh.importFrom("me/canon")).head).not.toBeNull();
});

test("取り込む: clone が上限を過ぎたら git を止めてから片付け、github_failed", async () => {
  git.github["me/canon"] = "private";
  git.hang.add("clone");
  const missing = join(dir, "den");
  const gh = new Canon({ dir: missing, run: git.run, gh: git.gh, cloneTimeoutMs: 20 });
  await expect(gh.importFrom("me/canon")).rejects.toMatchObject({ code: "github_failed", message: expect.stringContaining("中断しました") });
  expect(git.aborted).toEqual(["clone"]);
  expect(await readdir(dir)).toEqual([]);
  expect(await Bun.file(`${missing}.init-${process.pid}`).exists()).toBe(false);
});

test("取り込む: clone に失敗したら作りかけを残さない（なかったディレクトリは消し、空だったディレクトリは空に戻す）", async () => {
  git.github["me/canon"] = "private";
  git.cloneFailure = "fatal: early EOF";
  await expect(new Canon({ dir, run: git.run, gh: git.gh }).importFrom("me/canon")).rejects.toMatchObject({ code: "github_failed", message: expect.stringContaining("early EOF") });
  expect(await readdir(dir)).toEqual([]);
  const missing = join(dir, "den");
  await expect(new Canon({ dir: missing, run: git.run, gh: git.gh }).importFrom("me/canon")).rejects.toMatchObject({ code: "github_failed" });
  expect(await readdir(dir)).toEqual([]);
});
