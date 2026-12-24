import { beforeEach, expect, test } from "bun:test";
import { lstat, mkdir, mkdtemp, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DenError } from "../src/state/errors.ts";
import { githubRepoOf, mergeBranchAllowed, parseRepos, readReposFile, ReposFile, type RunResult, shortNameOf } from "../src/config/repos.ts";

const json = (repos: unknown[]) => JSON.stringify({ repos });
const exists = (path: string) => lstat(path).then(() => true, () => false);

test("repos.json を読み、空のフィールドは既定値で埋め、~ をホームにする", () => {
  const [recipes, download, bear] = parseRepos(json([
    { path: "~/p/recipes", repo: "example/recipes", name: "recipes", emoji: "🍳", display_name: "レシピ集", group: null },
    { path: "/srv/download/", repo: "example/download", name: "download", emoji: "", display_name: "", group: "" },
    { path: "~/p/bear", repo: "example/bear", name: "bear", emoji: "🐻‍❄️" },
  ]), "/h");
  expect(recipes).toEqual({ emoji: "🍳", name: "recipes", displayName: "レシピ集", fullName: "example/recipes", path: "/h/p/recipes", group: null });
  expect(download).toEqual({ emoji: "💻", name: "download", displayName: "download", fullName: "example/download", path: "/srv/download", group: null });
  expect(bear?.emoji).toBe("💻"); // ZWJ を含む絵文字は使わない
});

test("登録した時刻（added_at）を読む。ないか読めない形なら持たず、項目は飛ばさない（#774）", () => {
  const [dated, plain, broken] = parseRepos(json([
    { path: "~/p/a", repo: "o/a", name: "a", added_at: "2026-11-01T00:00:00.000Z" },
    { path: "~/p/b", repo: "o/b", name: "b" },
    { path: "~/p/c", repo: "o/c", name: "c", added_at: "いつか" },
  ]), "/h");
  expect(dated?.addedAt).toBe(Date.parse("2026-11-01T00:00:00.000Z"));
  expect(plain && "addedAt" in plain).toBe(false);
  expect(broken?.name).toBe("c");
  expect(broken && "addedAt" in broken).toBe(false);
});

test("規則に合わない項目と、短縮名・場所・owner/repo が重なる項目は飛ばす", () => {
  const repos = parseRepos(json([
    { path: "~/p/a", repo: "o/a", name: "a", group: "acme" },
    { path: "~/p/b", repo: "o/b", name: "toy.net" },
    { path: "~/p/c", repo: "not-a-full-name", name: "c" },
    { path: "p/d", repo: "o/d", name: "d" },
    { path: "~/p/e", repo: "o/e", name: "e", group: "Work Space" },
    { path: "~/p/a2", repo: "o/a2", name: "a" },
    { path: "~/p/a", repo: "o/a3", name: "a3" },
    { path: "~/p/a4", repo: "O/A", name: "a4" },
    "x",
  ]), "/h");
  expect(repos.map((repo) => [repo.name, repo.group])).toEqual([["a", "acme"]]);
});

test("全体が読めない形なら投げる", () => {
  expect(() => parseRepos("{", "/h")).toThrow();
  expect(() => parseRepos(JSON.stringify([]), "/h")).toThrow("repos");
});

test("短縮名はディレクトリ名から決める", () => {
  expect(shortNameOf("/h/p/den")).toBe("den");
  expect(shortNameOf("/h/p/My_Repo.js/")).toBe("my-repo-js");
  expect(shortNameOf("/h/p/___")).toBeNull();
});

test("remote の URL から owner/repo を取る", () => {
  expect(githubRepoOf("https://github.com/o/r.git\n")).toBe("o/r");
  expect(githubRepoOf("https://x-access-token:abc@github.com/o/r")).toBe("o/r");
  expect(githubRepoOf("git@github.com:o/r.git")).toBe("o/r");
  expect(githubRepoOf("ssh://git@github.com/o/r.js")).toBe("o/r.js");
  expect(githubRepoOf("https://gitlab.com/o/r.git")).toBeNull();
});

let home: string;
let file: string;
let runs: string[][];
/** `git remote get-url origin` の答え。パスごと。なければ失敗。 */
let origins: Record<string, string>;
let cloneCode: number;
/** true なら clone が終わらない。 */
let cloneHangs: boolean;
/** clone に渡した止め方。 */
let cloneOptions: Array<{ timeoutMs?: number; signal?: AbortSignal } | undefined>;
let logs: string[];

async function run(args: string[], _cwd?: string, options?: { timeoutMs?: number; signal?: AbortSignal }): Promise<RunResult> {
  runs.push(args);
  if (args[0] === "gh" && args[1] === "repo" && args[2] === "clone") {
    cloneOptions.push(options);
    // 作りかけを残す
    await mkdir(join(args[4]!, ".git"), { recursive: true });
    await Bun.write(join(args[4]!, ".git/partial"), "x");
    if (cloneHangs) {
      // 止められるまで終わらない
      return new Promise((done) => options?.signal?.addEventListener("abort", () => done({ code: 137, stdout: "", stderr: "" })));
    }
    if (cloneCode !== 0) return { code: cloneCode, stdout: "", stderr: "GraphQL: Could not resolve to a Repository\n" };
    await mkdir(join(args[4]!, ".git"), { recursive: true });
    return { code: 0, stdout: "", stderr: "" };
  }
  if (args[0] === "git" && args[3] === "remote") {
    const url = origins[args[2]!];
    return url ? { code: 0, stdout: `${url}\n`, stderr: "" } : { code: 2, stdout: "", stderr: "error: No such remote 'origin'\n" };
  }
  throw new Error(`想定外の呼び出し: ${args.join(" ")}`);
}

/** 追加とスキャンが書く登録した時刻。 */
const NOW = Date.parse("2026-11-27T09:00:00.000Z");
const ADDED_AT = new Date(NOW).toISOString();
const reposFile = (cloneTimeoutMs?: number) => new ReposFile({ file, home, run, cloneTimeoutMs, log: (message) => logs.push(message), now: () => NOW });
const written = async () => (await Bun.file(file).json()) as { repos: Array<Record<string, unknown>> } & Record<string, unknown>;
const error = (promise: Promise<unknown>) => promise.then(() => null, (caught: DenError) => [caught.code, caught.message]);

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "den-repos-"));
  file = join(home, ".config/den/repos.json");
  runs = [];
  origins = {};
  cloneCode = 0;
  cloneHangs = false;
  cloneOptions = [];
  logs = [];
});

test("ファイルがなければ一覧は空", async () => {
  expect(await reposFile().read()).toEqual([]);
});

test("追加: clone がなければ gh repo clone し、ファイルを作って ~ の形で書く", async () => {
  const result = await reposFile().add("cognitom/den", "~/projects/den");
  expect(result).toEqual({ name: "den", repo: "cognitom/den", path: "~/projects/den", cloned: true });
  expect(runs).toEqual([["gh", "repo", "clone", "cognitom/den", join(home, "projects/den")]]);
  // 止めるのは clone の側の上限だけ（signal）。run の上限は渡さない
  expect(cloneOptions).toEqual([{ signal: expect.any(AbortSignal) }]);
  expect(cloneOptions[0]?.signal?.aborted).toBe(false);
  expect(await written()).toEqual({ repos: [{ path: "~/projects/den", repo: "cognitom/den", name: "den", emoji: "", display_name: "", group: null, added_at: ADDED_AT }] });
  expect(await reposFile().read()).toEqual([
    { name: "den", displayName: "den", emoji: "💻", fullName: "cognitom/den", path: join(home, "projects/den"), group: null, addedAt: NOW },
  ]);
});

test("追加: clone 済みなら origin を確かめて clone せず、前の項目と、読めなかった項目と、repos のほかの鍵も残して書き足す", async () => {
  const old = { path: "/srv/lib", repo: "o/lib", name: "lib", emoji: "📚", display_name: "ライブラリ", group: "acme", memo: "残す" };
  await Bun.write(file, JSON.stringify({ note: "手で書いた", repos: [old, { name: "壊れた項目" }] }));
  await mkdir(join(home, "work/Den/.git"), { recursive: true });
  origins = { [join(home, "work/Den")]: "git@github.com:Cognitom/Den.git" };
  const result = await reposFile().add("cognitom/den", join(home, "work/Den/"));
  expect(result).toEqual({ name: "den", repo: "cognitom/den", path: "~/work/Den", cloned: false });
  expect(runs).toEqual([["git", "-C", join(home, "work/Den"), "remote", "get-url", "origin"]]);
  expect(await written()).toEqual({
    note: "手で書いた",
    repos: [old, { name: "壊れた項目" }, { path: "~/work/Den", repo: "cognitom/den", name: "den", emoji: "", display_name: "", group: null, added_at: ADDED_AT }],
  });
});

test("追加: clone 済みの origin が指定の owner/repo と違えば conflict、GitHub でなければ invalid で、書かない", async () => {
  await mkdir(join(home, "p/den/.git"), { recursive: true });
  origins = { [join(home, "p/den")]: "https://github.com/someone/den.git" };
  expect(await error(reposFile().add("cognitom/den", "~/p/den"))).toEqual(["conflict", "~/p/den の origin は someone/den で、cognitom/den と違います"]);
  origins = { [join(home, "p/den")]: "https://gitlab.com/cognitom/den.git" };
  expect(await error(reposFile().add("cognitom/den", "~/p/den"))).toEqual(["invalid", "~/p/den の origin が GitHub のリポジトリではありません"]);
  origins = {};
  expect((await error(reposFile().add("cognitom/den", "~/p/den")))?.[0]).toBe("invalid");
  expect(await Bun.file(file).exists()).toBe(false);
});

test("追加: ディレクトリがあって clone でなければ（worktree も）、clone せずに invalid", async () => {
  await mkdir(join(home, "p/plain"), { recursive: true });
  await mkdir(join(home, "p/tree"), { recursive: true });
  await Bun.write(join(home, "p/tree/.git"), "gitdir: /x\n");
  expect(await error(reposFile().add("o/plain", "~/p/plain"))).toEqual(["invalid", "~/p/plain はありますが、clone ではありません"]);
  expect(await error(reposFile().add("o/tree", "~/p/tree"))).toEqual(["invalid", "~/p/tree はありますが、.git がディレクトリではありません（worktree など）"]);
  expect(runs).toEqual([]);
  expect(await Bun.file(file).exists()).toBe(false);
});

test("内容が空か空白だけの repos.json は、ないものとして読み、書き足せる", async () => {
  await mkdir(join(home, "p/a/.git"), { recursive: true });
  origins = { [join(home, "p/a")]: "https://github.com/o/a" };
  for (const text of ["", " \n\t"]) {
    await Bun.write(file, text);
    expect(await readReposFile(file, home)).toEqual({ kind: "missing" });
    expect(await reposFile().read()).toEqual([]);
  }
  expect(logs).toEqual([]);
  expect((await reposFile().add("o/a", "~/p/a")).name).toBe("a");
  expect((await written()).repos.map((repo) => repo.name)).toEqual(["a"]);
});

test("読んだ結果に、飛ばした項目と理由を返す", async () => {
  await Bun.write(file, json([
    { path: "~/p/a", repo: "o/a", name: "a" },
    { path: "~/p/b", repo: "O/A", name: "b" },
    { path: "~/p/c", repo: "bad", name: "c" },
    { path: "~/p/d", repo: "o/d" },
    7,
  ]));
  const result = await readReposFile(file, home);
  expect(result.kind === "ok" && result.skipped).toEqual([
    { item: "b", reason: "a と重なります" },
    { item: "c", reason: "スキーマに合いません" },
    { item: "~/p/d", reason: "スキーマに合いません" },
    { item: "#5", reason: "スキーマに合いません" },
  ]);
});

test("追加: owner/repo がすでに載っていれば、大文字と小文字が違っても conflict", async () => {
  await Bun.write(file, json([{ path: "/srv/den", repo: "cognitom/den", name: "den", emoji: "", display_name: "", group: null }]));
  expect(await error(reposFile().add("Cognitom/Den", "~/p/den2"))).toEqual(["conflict", "Cognitom/Den はすでに載っています（den、/srv/den）"]);
  expect(runs).toEqual([]);
});

test("追加: clone が上限の時間で終わらなければ止めて github_failed を返し、後の追加は待たない", async () => {
  cloneHangs = true;
  const files = reposFile(20);
  expect(await error(files.add("o/slow", "~/p/slow"))).toEqual(["github_failed", "o/slow の clone が 0 秒で終わらないので中断しました"]);
  expect(cloneOptions[0]?.signal?.aborted).toBe(true);
  cloneHangs = false;
  expect((await files.add("o/next", "~/p/next")).cloned).toBe(true);
  expect((await written()).repos.map((repo) => repo.name)).toEqual(["next"]);
});

test("読めないときは、最後に読めた一覧を使い続け、理由を 1 度だけ知らせる", async () => {
  const files = reposFile();
  expect(await files.read()).toEqual([]);
  await Bun.write(file, json([{ path: "~/p/a", repo: "o/a", name: "a" }]));
  expect((await files.read()).map((repo) => repo.name)).toEqual(["a"]);
  await Bun.write(file, "{ 書きかけ");
  expect((await files.read()).map((repo) => repo.name)).toEqual(["a"]);
  expect((await files.read()).map((repo) => repo.name)).toEqual(["a"]);
  expect(logs).toHaveLength(1);
  expect(logs[0]).toStartWith(`repos: ~/.config/den/repos.json を読めないので、最後に読めた一覧（1 件）を使います: `);
  expect((await error(files.add("o/b", "~/p/b")))?.[0]).toBe("invalid"); // 読めないファイルには書き足さない
  expect(await Bun.file(file).text()).toBe("{ 書きかけ");
});

test("追加: 短縮名か場所が重なれば足さずに conflict を返し、clone もしない", async () => {
  await Bun.write(file, json([{ path: "/srv/den", repo: "o/den", name: "den", emoji: "", display_name: "", group: null }]));
  const before = await Bun.file(file).text();
  expect(await error(reposFile().add("cognitom/den", "~/projects/den"))).toEqual(["conflict", "短縮名 den はすでにあります（o/den、/srv/den）"]);
  expect(await error(reposFile().add("cognitom/other", "/srv/den"))).toEqual(["conflict", "/srv/den はすでに載っています（den、o/den）"]);
  expect(runs).toEqual([]);
  expect(await Bun.file(file).text()).toBe(before);
});

test("追加: 形の合わない引数と、clone の失敗は書かない", async () => {
  expect((await error(reposFile().add("den", "~/projects/den")))?.[0]).toBe("invalid");
  expect((await error(reposFile().add("o/den", "projects/den")))?.[0]).toBe("invalid");
  cloneCode = 1;
  expect(await error(reposFile().add("o/none", "~/projects/none"))).toEqual(["github_failed", "o/none を clone できません: GraphQL: Could not resolve to a Repository"]);
  expect(await Bun.file(file).exists()).toBe(false);
});

test("追加: 同時に頼んでも 1 つずつ書く", async () => {
  await mkdir(join(home, "p/a/.git"), { recursive: true });
  await mkdir(join(home, "p/b/.git"), { recursive: true });
  origins = { [join(home, "p/a")]: "https://github.com/o/a", [join(home, "p/b")]: "https://github.com/o/b" };
  const files = reposFile();
  await Promise.all([files.add("o/a", "~/p/a"), files.add("o/b", "~/p/b")]);
  // 書く順は、先に重なりを見終わった方から（決まらない）。どちらも消えずに残るかを見る
  expect((await written()).repos.map((repo) => repo.name).sort()).toEqual(["a", "b"]);
});

test("スキャン: 下の clone を探して足し、載っているもの・短縮名か owner/repo が重なるもの・GitHub でないものは足さない", async () => {
  const p = join(home, "projects");
  for (const path of ["den", "lib", "owner/tool", "a/b/c/too-deep", ".hidden/x", "node_modules/m", "den/nested", "gitlab", "noremote", "other/den", "lib-copy"]) {
    await mkdir(join(p, path, ".git"), { recursive: true });
  }
  await mkdir(join(p, "empty"), { recursive: true });
  await Bun.write(join(p, "worktree/.git"), "gitdir: /x\n"); // worktree は足さない
  origins = {
    [join(p, "den")]: "git@github.com:cognitom/den.git",
    [join(p, "lib")]: "https://github.com/o/lib.git",
    [join(p, "lib-copy")]: "https://github.com/O/lib",
    [join(p, "owner/tool")]: "https://github.com/owner/tool",
    [join(p, "gitlab")]: "https://gitlab.com/o/x.git",
    [join(p, "other/den")]: "https://github.com/other/den.git",
  };
  await Bun.write(file, json([{ path: "~/projects/lib", repo: "o/lib", name: "lib", emoji: "📚", display_name: "", group: null }]));
  const result = await reposFile().scan("~/projects");
  expect(result).toEqual({
    added: [
      { name: "den", repo: "cognitom/den", path: "~/projects/den", cloned: false },
      { name: "tool", repo: "owner/tool", path: "~/projects/owner/tool", cloned: false },
    ],
    conflicts: [
      { name: "lib-copy", repo: "O/lib", path: "~/projects/lib-copy", existing: { name: "lib", repo: "o/lib", path: "~/projects/lib" } },
      { name: "den", repo: "other/den", path: "~/projects/other/den", existing: { name: "den", repo: "cognitom/den", path: "~/projects/den" } },
    ],
    skipped: [
      { path: "~/projects/gitlab", reason: "origin が GitHub ではありません" },
      { path: "~/projects/noremote", reason: "origin がありません" },
    ],
  });
  // 前からある項目の時刻は足さず、足した項目にだけ登録した時刻を書く
  expect((await written()).repos.map((repo) => [repo.name, repo.repo, repo.path, repo.added_at])).toEqual([
    ["lib", "o/lib", "~/projects/lib", undefined],
    ["den", "cognitom/den", "~/projects/den", ADDED_AT],
    ["tool", "owner/tool", "~/projects/owner/tool", ADDED_AT],
  ]);
  // もう一度スキャンしても、載っているものは足さない
  const again = await reposFile().scan(p);
  expect(again.added).toEqual([]);
  expect(again.conflicts.map((conflict) => conflict.repo)).toEqual(["O/lib", "other/den"]);
});

test("スキャン: 指したディレクトリそのものが clone なら足す。なければ not_found", async () => {
  await mkdir(join(home, "solo/.git"), { recursive: true });
  origins = { [join(home, "solo")]: "https://github.com/o/solo" };
  expect((await reposFile().scan(join(home, "solo"))).added.map((repo) => repo.name)).toEqual(["solo"]);
  expect((await error(reposFile().scan("~/none")))?.[0]).toBe("not_found");
});

test("一覧: 手元にないものも、保存先があるか（present）と clone できない理由（blocked）を添えて返す", async () => {
  await mkdir(join(home, "p/a"), { recursive: true });
  await Bun.write(join(home, "p/c"), "ファイル");
  await symlink(join(home, "nowhere"), join(home, "p/d"));
  await Bun.write(file, json([
    { path: "~/p/a", repo: "o/a", name: "a", emoji: "🦊", display_name: "エー", group: "acme" },
    { path: "/nowhere/b", repo: "o/b", name: "b", emoji: "", display_name: "", group: null },
    { path: "~/p/c", repo: "o/c", name: "c", emoji: "", display_name: "", group: null },
    { path: "~/p/d", repo: "o/d", name: "d", emoji: "", display_name: "", group: null },
  ]));
  const blocked = "ディレクトリでないもの（ファイルかリンク）があります";
  expect(await reposFile().list()).toEqual([
    { name: "a", repo: "o/a", path: "~/p/a", emoji: "🦊", display_name: "エー", group: "acme", merge_branches: [], excluded_dirs: [], present: true, blocked: null },
    { name: "b", repo: "o/b", path: "/nowhere/b", emoji: "", display_name: "", group: null, merge_branches: [], excluded_dirs: [], present: false, blocked: null },
    { name: "c", repo: "o/c", path: "~/p/c", emoji: "", display_name: "", group: null, merge_branches: [], excluded_dirs: [], present: false, blocked },
    { name: "d", repo: "o/d", path: "~/p/d", emoji: "", display_name: "", group: null, merge_branches: [], excluded_dirs: [], present: false, blocked },
  ]);
  // clone できない形は、clone を呼ばずに同じ理由で conflict
  expect(await error(reposFile().cloneMissing("c"))).toEqual(["conflict", `~/p/c に${blocked}`]);
  expect((await error(reposFile().cloneMissing("d")))?.[0]).toBe("conflict");
  expect(runs).toEqual([]);
  // コンソールの一覧はプロファイルも添える
  expect((await reposFile().listing()).groups).toEqual([null, "acme"]);
});

test("選べるプロファイル: 既定を先頭に、使われているものとディレクトリがあるものを名前の順で", async () => {
  await Bun.write(file, json([
    { path: "~/p/a", repo: "o/a", name: "a", emoji: "", display_name: "", group: "zeta" },
    { path: "~/p/b", repo: "o/b", name: "b", emoji: "", display_name: "", group: null },
  ]));
  expect(await reposFile().groups()).toEqual([null, "zeta"]);
  await mkdir(join(home, ".claude-acme"), { recursive: true });
  await mkdir(join(home, ".claude-zeta"), { recursive: true });
  await mkdir(join(home, ".claude-Bad Name"), { recursive: true });
  await Bun.write(join(home, ".claude-file"), "");
  expect(await reposFile().groups()).toEqual([null, "acme", "zeta"]);
  // DEN_CLAUDE_DIR を変えていれば、その横のプロファイルを見る
  await mkdir(join(home, "profiles/c-team"), { recursive: true });
  expect(await new ReposFile({ file, home, run, claudeDir: join(home, "profiles/c") }).groups()).toEqual([null, "team", "zeta"]);
});

test("クローン: 載っている項目の保存先がなければ clone し、repos.json は書かない", async () => {
  let writes = 0;
  const files = new ReposFile({ file, home, run, onWrite: () => writes++ });
  await Bun.write(file, json([{ path: "~/p/a", repo: "o/a", name: "a", emoji: "🦊", display_name: "", group: null }]));
  const before = await Bun.file(file).text();
  expect(await files.cloneMissing("a")).toEqual({ name: "a", repo: "o/a", path: "~/p/a", emoji: "🦊", display_name: "", group: null, merge_branches: [], excluded_dirs: [], present: true, blocked: null });
  expect(runs).toEqual([["gh", "repo", "clone", "o/a", join(home, "p/a")]]);
  expect(await Bun.file(file).text()).toBe(before);
  expect(writes).toBe(0);
  // もうあれば conflict、ない短縮名は not_found
  expect(await error(files.cloneMissing("a"))).toEqual(["conflict", "~/p/a はもうあります"]);
  expect((await error(files.cloneMissing("none")))?.[0]).toBe("not_found");
});

test("クローン: 失敗と終わらない clone は github_failed。clone している間の同じ項目のクローンと追加は conflict", async () => {
  await Bun.write(file, json([{ path: "~/p/a", repo: "o/a", name: "a", emoji: "", display_name: "", group: null }]));
  cloneCode = 1;
  expect((await error(reposFile().cloneMissing("a")))?.[0]).toBe("github_failed");
  cloneCode = 0;
  cloneHangs = true;
  const files = reposFile(300);
  const slow = error(files.cloneMissing("a"));
  await Bun.sleep(10);
  expect((await error(files.cloneMissing("a")))?.[0]).toBe("conflict");
  expect((await error(files.add("o/a", "~/p/a")))?.[0]).toBe("conflict");
  expect(await slow).toEqual(["github_failed", "o/a の clone が 0 秒で終わらないので中断しました"]);
});

test("クローン: 上限で止めた clone は作りかけのディレクトリを残さず、やり直せる", async () => {
  await Bun.write(file, json([{ path: "~/new/deep/a", repo: "o/a", name: "a", emoji: "", display_name: "", group: null }]));
  cloneHangs = true;
  expect((await error(reposFile(20).cloneMissing("a")))?.[0]).toBe("github_failed");
  expect(await exists(join(home, "new"))).toBe(false); // clone のために作った上のディレクトリも消す
  expect((await reposFile().listing()).repos.map((row) => [row.name, row.present])).toEqual([["a", false]]);
  cloneHangs = false;
  expect(await reposFile().cloneMissing("a")).toMatchObject({ name: "a", present: true });
});

test("追加: clone が失敗したら作ったものだけを消し、前からあったディレクトリと内容は残す", async () => {
  await mkdir(join(home, "p/other"), { recursive: true });
  cloneCode = 1;
  expect((await error(reposFile().add("o/a", "~/p/new/a")))?.[0]).toBe("github_failed");
  expect(await exists(join(home, "p/new"))).toBe(false);
  expect(await exists(join(home, "p/other"))).toBe(true);
  cloneCode = 0;
  expect((await reposFile().add("o/a", "~/p/new/a")).cloned).toBe(true);
});

test("クローン: clone の間に編集した値を、clone の後に読み直して返す", async () => {
  let release: () => void = () => undefined;
  const gate = new Promise<void>((done) => (release = done));
  const slowRun = async (args: string[], cwd?: string, options?: { timeoutMs?: number }) => {
    if (args[2] === "clone") await gate;
    return run(args, cwd, options);
  };
  const files = new ReposFile({ file, home, run: slowRun });
  await Bun.write(file, json([{ path: "~/p/a", repo: "o/a", name: "a", emoji: "", display_name: "", group: null }]));
  const cloning = files.cloneMissing("a");
  await Bun.sleep(10);
  await mkdir(join(home, "p/a/.git"), { recursive: true }); // clone が作りかけている
  // clone している保存先は、編集の返す行でも手元にないとみなす
  expect(await files.edit("a", { emoji: "🦊", display_name: "エー" })).toMatchObject({ emoji: "🦊", present: false });
  release();
  expect(await cloning).toMatchObject({ emoji: "🦊", display_name: "エー", present: true });
});

test("一覧の cloning: 追加とクローンで gh repo clone している間だけ載せる（追加の分は repos に載らない）。clone 済みの追加と、終わったものは載せない", async () => {
  let release: () => void = () => undefined;
  const gate = new Promise<void>((done) => (release = done));
  const slowRun = async (args: string[], cwd?: string, options?: { timeoutMs?: number }) => {
    if (args[2] === "clone") await gate;
    return run(args, cwd, options);
  };
  const files = new ReposFile({ file, home, run: slowRun });
  await Bun.write(file, json([{ path: "~/p/a", repo: "o/a", name: "a", emoji: "", display_name: "", group: null }]));
  expect((await files.listing()).cloning).toEqual([]);
  const missing = files.cloneMissing("a");
  const added = files.add("o/b", "~/p/b");
  await Bun.sleep(10);
  const during = await files.listing();
  expect(during.cloning).toEqual([
    { name: "a", repo: "o/a", path: "~/p/a" },
    { name: "b", repo: "o/b", path: "~/p/b" },
  ]);
  expect(during.repos.map((row) => [row.name, row.present])).toEqual([["a", false]]);
  release();
  await Promise.all([missing, added]);
  // clone 済みのディレクトリの追加は clone しないので載せない
  await mkdir(join(home, "p/c/.git"), { recursive: true });
  origins = { [join(home, "p/c")]: "https://github.com/o/c" };
  await files.add("o/c", "~/p/c");
  const after = await files.listing();
  expect(after.cloning).toEqual([]);
  expect(after.repos.map((row) => [row.name, row.present])).toEqual([["a", true], ["b", true], ["c", true]]);
});

test("一覧の cloning: 失敗した clone は載せたままにしない", async () => {
  cloneCode = 1;
  const files = reposFile();
  await error(files.add("o/b", "~/p/b"));
  expect((await files.listing()).cloning).toEqual([]);
});

test("書いたら onWrite を呼ぶ（追加・スキャン・編集）。下見と、書かなかった操作では呼ばない", async () => {
  let writes = 0;
  const files = new ReposFile({ file, home, run, onWrite: () => writes++ });
  await mkdir(join(home, "p/a/.git"), { recursive: true });
  origins = { [join(home, "p/a")]: "https://github.com/o/a" };
  await files.previewScan("~/p");
  expect(writes).toBe(0);
  await files.scan("~/p");
  expect(writes).toBe(1);
  await files.add("o/b", "~/p/b");
  expect(writes).toBe(2);
  await files.edit("a", { emoji: "🦊" });
  expect(writes).toBe(3);
  await error(files.edit("a", { group: "nope" }));
  await error(files.add("o/b", "~/p/b"));
  expect(writes).toBe(3);
});

test("clone の間も、下見・スキャン・編集は待たない", async () => {
  await mkdir(join(home, "p/a/.git"), { recursive: true });
  origins = { [join(home, "p/a")]: "https://github.com/o/a" };
  cloneHangs = true;
  const files = reposFile(300);
  const slow = error(files.add("o/slow", "~/q/slow"));
  expect((await files.previewScan("~/p")).candidates.map((row) => row.name)).toEqual(["a"]);
  expect((await files.scan("~/p")).added.map((row) => row.name)).toEqual(["a"]);
  expect((await files.edit("a", { emoji: "🦊" })).emoji).toBe("🦊");
  expect((await slow)?.[0]).toBe("github_failed"); // 終わらない clone は上限で止まる
});

test("追加: clone の後、書く前に重なりを見直す。同じものを足している間の追加は conflict", async () => {
  let release: () => void = () => undefined;
  const gate = new Promise<void>((done) => (release = done));
  const slowRun = async (args: string[], cwd?: string, options?: { timeoutMs?: number }) => {
    if (args[2] === "clone") await gate;
    return run(args, cwd, options);
  };
  const files = new ReposFile({ file, home, run: slowRun });
  const first = error(files.add("o/den", "~/p/den"));
  await Bun.sleep(10);
  expect(await error(files.add("o/den", "~/q/den"))).toEqual(["conflict", "~/p/den（o/den）を足しているところです"]);
  // clone の間に、同じ短縮名がほかから足された
  await mkdir(join(home, "r/den/.git"), { recursive: true });
  origins = { [join(home, "r/den")]: "https://github.com/x/den" };
  expect((await files.scan("~/r")).added.map((row) => row.repo)).toEqual(["x/den"]);
  release();
  expect(await first).toEqual(["conflict", "短縮名 den はすでにあります（x/den、~/r/den）"]);
  expect((await written()).repos.map((repo) => repo.repo)).toEqual(["x/den"]);
});

test("スキャンの下見: スキャンと同じものを返し、repos.json を書かない", async () => {
  const p = join(home, "projects");
  for (const path of ["den", "lib", "lib-copy", "gitlab"]) await mkdir(join(p, path, ".git"), { recursive: true });
  origins = {
    [join(p, "den")]: "git@github.com:cognitom/den.git",
    [join(p, "lib")]: "https://github.com/o/lib.git",
    [join(p, "lib-copy")]: "https://github.com/O/lib",
    [join(p, "gitlab")]: "https://gitlab.com/o/x.git",
  };
  await Bun.write(file, json([{ path: "~/projects/lib", repo: "o/lib", name: "lib", emoji: "", display_name: "", group: null }]));
  const before = await Bun.file(file).text();
  expect(await reposFile().previewScan("~/projects")).toEqual({
    candidates: [{ name: "den", repo: "cognitom/den", path: "~/projects/den" }],
    conflicts: [{ name: "lib-copy", repo: "O/lib", path: "~/projects/lib-copy", existing: { name: "lib", repo: "o/lib", path: "~/projects/lib" } }],
    skipped: [{ path: "~/projects/gitlab", reason: "origin が GitHub ではありません" }],
  });
  expect(await Bun.file(file).text()).toBe(before);
  // ファイルがなくても作らない。ホーム（~）の下も探せる
  await Bun.write(file, "");
  expect((await reposFile().previewScan("~")).candidates.map((row) => row.name)).toEqual(["den", "lib"]);
  expect(await Bun.file(file).text()).toBe("");
  expect((await error(reposFile().previewScan("~/none")))?.[0]).toBe("not_found");
});

test("編集: 絵文字・表示名・プロファイルだけを書き換え、保存先・短縮名・ほかの鍵と、ほかの項目は変えない", async () => {
  const a = { path: "~/p/a", repo: "o/a", name: "a", emoji: "", display_name: "", group: null, memo: "残す" };
  const b = { path: "/srv/b", repo: "o/b", name: "b", emoji: "📚", display_name: "ビー", group: "acme" };
  await Bun.write(file, JSON.stringify({ note: "手で書いた", repos: [{ name: "壊れた項目" }, a, b] }));
  const row = await reposFile().edit("a", { emoji: "🦊", display_name: "エー", group: "acme", path: "/x", name: "z", repo: "x/y" } as never);
  expect(row).toEqual({ name: "a", repo: "o/a", path: "~/p/a", emoji: "🦊", display_name: "エー", group: "acme", merge_branches: [], excluded_dirs: [], present: false, blocked: null });
  expect(await written()).toEqual({ note: "手で書いた", repos: [{ name: "壊れた項目" }, { ...a, emoji: "🦊", display_name: "エー", group: "acme" }, b] });
  // 付けた項目だけを変える。空なら既定に戻り、プロファイルは null に戻せる
  expect(await reposFile().edit("a", { display_name: "", group: null })).toMatchObject({ emoji: "🦊", display_name: "", group: null });
  expect((await written()).repos[1]).toEqual({ ...a, emoji: "🦊" });
});

test("編集: ZWJ を含む絵文字も書き、一覧はそのまま返す（表示は 💻）。変わる項目がなければ書かない", async () => {
  let writes = 0;
  const files = new ReposFile({ file, home, run, onWrite: () => writes++ });
  await Bun.write(file, json([{ path: "~/p/a", repo: "o/a", name: "a", emoji: "", display_name: "エー", group: null }]));
  const zwj = "👨‍💻";
  expect((await files.edit("a", { emoji: zwj })).emoji).toBe(zwj);
  expect((await files.read())[0]!.emoji).toBe("💻");
  expect(writes).toBe(1);
  const before = await Bun.file(file).text();
  // list_repos の値をそのまま送り返す・何も付けない・空文字のプロファイル（null と同じ）
  const [row] = await files.list();
  expect(await files.edit("a", { emoji: row!.emoji, display_name: row!.display_name, group: row!.group })).toEqual(row!);
  expect(await files.edit("a", {})).toEqual(row!);
  expect(await files.edit("a", { group: "" })).toEqual(row!);
  expect(writes).toBe(1);
  expect(await Bun.file(file).text()).toBe(before);
});

test("編集: 使われていないプロファイル・形の合わない値・ない短縮名は書かない", async () => {
  await Bun.write(file, json([
    { path: "~/p/a", repo: "o/a", name: "a", emoji: "", display_name: "", group: null },
    { path: "~/p/b", repo: "o/b", name: "b", emoji: "", display_name: "", group: "acme" },
  ]));
  const before = await Bun.file(file).text();
  expect(await error(reposFile().edit("a", { group: "other" }))).toEqual(["invalid", "選べないプロファイルです: other"]);
  expect((await error(reposFile().edit("a", { group: 3 })))?.[0]).toBe("invalid");
  expect((await error(reposFile().edit("a", { emoji: 1 })))?.[0]).toBe("invalid");
  expect((await error(reposFile().edit("a", { display_name: null })))?.[0]).toBe("invalid");
  expect((await error(reposFile().edit("none", { emoji: "🦊" })))?.[0]).toBe("not_found");
  expect(await Bun.file(file).text()).toBe(before);
  expect((await reposFile().edit("a", { group: "acme" })).group).toBe("acme");
  // 最後の 1 件を既定に戻しても、プロファイルのディレクトリ（~/.claude-<名前>）があれば選び直せる
  await reposFile().edit("a", { group: null });
  await reposFile().edit("b", { group: null });
  expect((await error(reposFile().edit("a", { group: "acme" })))?.[0]).toBe("invalid");
  await mkdir(join(home, ".claude-acme"), { recursive: true });
  expect((await reposFile().edit("a", { group: "acme" })).group).toBe("acme");
  // DEN_CLAUDE_DIR を変えていれば、その横のプロファイルを見る
  await mkdir(join(home, "profiles/c-team"), { recursive: true });
  const custom = new ReposFile({ file, home, run, claudeDir: join(home, "profiles/c") });
  expect((await custom.edit("b", { group: "team" })).group).toBe("team");
  expect((await error(custom.edit("b", { group: "Bad/../x" })))?.[0]).toBe("invalid");
});

test("マージを許すブランチ: 読み、編集で書き、空にしたら鍵を消す。形の合わない値は書かない。読めない値の項目は飛ばす（#1089）", async () => {
  const a = { path: "~/p/a", repo: "o/a", name: "a", emoji: "", display_name: "", group: null };
  await Bun.write(file, json([a, { ...a, path: "~/p/b", repo: "o/b", name: "b", merge_branches: ["main", 3] }]));
  expect((await reposFile().read()).map((repo) => repo.name)).toEqual(["a"]);
  expect((await reposFile().list())[0]!.merge_branches).toEqual([]);
  // 前後の空白と空の行と重なりを除く。改行で区切った文字列も受ける
  expect((await reposFile().edit("a", { merge_branches: [" main ", "", "release/*", "main"] })).merge_branches).toEqual(["main", "release/*"]);
  expect((await written()).repos[0]).toEqual({ ...a, merge_branches: ["main", "release/*"] });
  expect((await reposFile().read())[0]!.mergeBranches).toEqual(["main", "release/*"]);
  expect((await reposFile().edit("a", { merge_branches: "develop\n\n" })).merge_branches).toEqual(["develop"]);
  const before = await Bun.file(file).text();
  expect((await error(reposFile().edit("a", { merge_branches: [1] })))?.[0]).toBe("invalid");
  expect((await error(reposFile().edit("a", { merge_branches: null })))?.[0]).toBe("invalid");
  // / をまたぐ ** は持たない
  expect((await error(reposFile().edit("a", { merge_branches: ["main", "release/**"] })))?.[0]).toBe("invalid");
  expect(await Bun.file(file).text()).toBe(before);
  // ほかの項目だけを変えても残る
  await reposFile().edit("a", { emoji: "🦊" });
  expect((await written()).repos[0]!.merge_branches).toEqual(["develop"]);
  await reposFile().edit("a", { merge_branches: [] });
  expect((await written()).repos[0]).toEqual({ ...a, emoji: "🦊" });
});

test("対象外フォルダ: 読み、編集で書き、空にしたら鍵を消す。フォルダのパスでない値は書かない。読めない値はデフォルトとして読む（#1135・#1288）", async () => {
  const a = { path: "~/p/a", repo: "o/a", name: "a", emoji: "", display_name: "", group: null };
  await Bun.write(file, json([a, { ...a, path: "~/p/b", repo: "o/b", name: "b", excluded_dirs: ["spec", 3] }]));
  expect((await reposFile().list()).map((row) => [row.name, row.excluded_dirs])).toEqual([["a", []], ["b", []]]);
  expect((await reposFile().edit("a", { excluded_dirs: [" spec/ ", "", "./spec", "/apps/web/e2e", ".github/tests"] })).excluded_dirs).toEqual(["spec", "apps/web/e2e", ".github/tests"]);
  expect((await written()).repos[0]).toEqual({ ...a, excluded_dirs: ["spec", "apps/web/e2e", ".github/tests"] });
  expect((await reposFile().edit("a", { excluded_dirs: "spec\n\n" })).excluded_dirs).toEqual(["spec"]);
  expect((await reposFile().read())[0]!.excludedDirs).toEqual(["spec"]);
  const before = await Bun.file(file).text();
  for (const bad of [[1], null, ["/"], ["."], ["../x"], ["a/../b"], ["a//b"], ["spec/*"]]) expect((await error(reposFile().edit("a", { excluded_dirs: bad })))?.[0]).toBe("invalid");
  expect(await Bun.file(file).text()).toBe(before);
  await reposFile().edit("a", { emoji: "🦊" });
  expect((await written()).repos[0]!.excluded_dirs).toEqual(["spec"]);
  await reposFile().edit("a", { excluded_dirs: [] });
  expect((await written()).repos[0]).toEqual({ ...a, emoji: "🦊" });
});

test("前の名前の test_dirs は対象外フォルダとして読み、項目を書くときに excluded_dirs へ移す。excluded_dirs があればそちらを読む（#1288）", async () => {
  const a = { path: "~/p/a", repo: "o/a", name: "a", emoji: "", display_name: "", group: null };
  const b = { ...a, path: "~/p/b", repo: "o/b", name: "b" };
  const c = { ...a, path: "~/p/c", repo: "o/c", name: "c" };
  await Bun.write(file, json([{ ...a, test_dirs: ["test", "docs/spec/mocks"] }, { ...b, test_dirs: ["spec"] }, { ...c, test_dirs: ["spec"], excluded_dirs: ["e2e"] }]));
  expect((await reposFile().list()).map((row) => [row.name, row.excluded_dirs])).toEqual([["a", ["test", "docs/spec/mocks"]], ["b", ["spec"]], ["c", ["e2e"]]]);
  expect((await reposFile().read())[0]!.excludedDirs).toEqual(["test", "docs/spec/mocks"]);
  // ほかの欄だけを変えても、値を引き継いで新しい名前に移す
  await reposFile().edit("a", { emoji: "🦊" });
  expect((await written()).repos[0]).toEqual({ ...a, emoji: "🦊", excluded_dirs: ["test", "docs/spec/mocks"] });
  // 空にしたら、前の名前の鍵も残さない
  await reposFile().edit("b", { excluded_dirs: [] });
  expect((await written()).repos[1]).toEqual(b);
});

test("マージを許すブランチの照合:空ならどれも許す。* は / を除く 0 字以上に合う（#1089）", () => {
  expect(mergeBranchAllowed([], "anything")).toBe(true);
  expect(mergeBranchAllowed(undefined, "anything")).toBe(true);
  expect(mergeBranchAllowed(["main"], "main")).toBe(true);
  expect(mergeBranchAllowed(["main"], "main2")).toBe(false);
  expect(mergeBranchAllowed(["main"], "develop")).toBe(false);
  expect(mergeBranchAllowed(["release/*"], "release/1.0")).toBe(true);
  expect(mergeBranchAllowed(["release/*"], "release/1.0/hotfix")).toBe(false);
  expect(mergeBranchAllowed(["release/*"], "release")).toBe(false);
  expect(mergeBranchAllowed(["v1.*"], "v1x")).toBe(false); // . は字のとおり
  expect(mergeBranchAllowed(["*"], "feature")).toBe(true);
});

test("スキャン: 何も足さなければファイルを作らない", async () => {
  await mkdir(join(home, "empty"), { recursive: true });
  expect(await reposFile().scan("~/empty")).toEqual({ added: [], conflicts: [], skipped: [] });
  expect(await Bun.file(file).exists()).toBe(false);
});
