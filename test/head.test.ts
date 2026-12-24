import { expect, test } from "bun:test";
import { type GitRun, githubRepoOf, parseConfig, resolvePullHead } from "../src/transcript/head.ts";

/** `git config -l -z` の形にする。鍵は git の出し方どおり（節と変数は小文字、中の名前はそのまま）で渡す。 */
const configText = (entries: Array<[string, string]>) => entries.map(([key, value]) => `${key}\n${value}\0`).join("");

const origin: Array<[string, string]> = [
  ["remote.origin.url", "git@github.com:o/a.git"],
  ["remote.fork.url", "https://github.com/someone/a.git"],
];

/** 今のブランチ・設定・`@{push}` を返す `GitRun`。呼んだ引数と、渡された時間切れを残す。 */
function fakeGit(options: { branch?: string | null; config?: Array<[string, string]>; push?: string }): GitRun & { calls: string[][]; timeouts: number[] } {
  const calls: string[][] = [];
  const timeouts: number[] = [];
  const run = async (args: string[], timeout: number) => {
    calls.push(args);
    timeouts.push(timeout);
    if (args[0] === "branch") return options.branch === undefined ? "feature\n" : options.branch;
    if (args[0] === "config") return configText(options.config ?? []);
    if (args[0] === "rev-parse") return options.push === undefined ? null : `${options.push}\n`;
    return null;
  };
  return Object.assign(run, { calls, timeouts });
}

const resolve = (git: GitRun, until = Date.now() + 3_000) => resolvePullHead(git, until);

test("git は今のブランチ・設定・@{push} の 3 回だけ、締め切りまでの時間を付けて呼ぶ。締め切りを過ぎていれば呼ばない", async () => {
  const git = fakeGit({});
  expect(await resolve(git)).toEqual({ kind: "branch", branch: "feature", repo: null });
  expect(git.calls).toEqual([["branch", "--show-current"], ["config", "-l", "-z"], ["rev-parse", "--symbolic-full-name", "@{push}"]]);
  expect(git.timeouts.every((timeout) => timeout > 2_900 && timeout <= 3_000)).toBe(true);
  const late = fakeGit({});
  expect(await resolve(late, Date.now() - 1)).toBeNull();
  expect(late.calls).toEqual([]);
});

test("追跡先がなければ、今のブランチで引く（リモートなし）。今のブランチがない、設定を読めなければ決めない", async () => {
  expect(await resolve(fakeGit({}))).toEqual({ kind: "branch", branch: "feature", repo: null });
  expect(await resolve(fakeGit({ branch: null }))).toBeNull();
  const broken: GitRun = async (args) => (args[0] === "branch" ? "feature" : null);
  expect(await resolve(broken)).toBeNull();
});

test("@{push} が解ければ、そのリモートとブランチで引く", async () => {
  const git = fakeGit({ push: "refs/remotes/origin/fix/1", config: [...origin, ["branch.feature.remote", "fork"]] });
  expect(await resolve(git)).toEqual({ kind: "branch", branch: "fix/1", repo: "o/a" });
});

test("@{push} のリモートは、設定にあるリモートの名前で前方一致させる。名前に / を含むものも、長い名前を先に見る", async () => {
  const config: Array<[string, string]> = [...origin, ["remote.team.url", "https://github.com/team/a.git"], ["remote.team/origin.url", "https://github.com/o/a.git"]];
  expect(await resolve(fakeGit({ push: "refs/remotes/team/origin/fix-1", config }))).toEqual({ kind: "branch", branch: "fix-1", repo: "o/a" });
  expect(await resolve(fakeGit({ push: "refs/remotes/team/fix-1", config }))).toEqual({ kind: "branch", branch: "fix-1", repo: "team/a" });
  // 設定にないリモートなら決めない
  expect(await resolve(fakeGit({ push: "refs/remotes/gone/fix-1", config }))).toBeNull();
});

test("追跡先が refs/pull/<n>/head なら、その番号の PR", async () => {
  const git = fakeGit({ push: "refs/remotes/origin/feature", config: [...origin, ["branch.feature.merge", "refs/pull/86/head"]] });
  expect(await resolve(git)).toEqual({ kind: "number", number: 86 });
});

test("@{push} が解けなければ、push.default が upstream・tracking のときだけ branch.<名前>.merge のブランチを使う。merge がなければ決めない", async () => {
  const config: Array<[string, string]> = [...origin, ["branch.feature.remote", "origin"], ["branch.feature.merge", "refs/heads/fix-1"]];
  expect(await resolve(fakeGit({ config }))).toEqual({ kind: "branch", branch: "feature", repo: "o/a" });
  expect(await resolve(fakeGit({ config: [...config, ["push.default", "upstream"]] }))).toEqual({ kind: "branch", branch: "fix-1", repo: "o/a" });
  expect(await resolve(fakeGit({ config: [...config, ["push.default", "tracking"]] }))).toEqual({ kind: "branch", branch: "fix-1", repo: "o/a" });
  expect(await resolve(fakeGit({ config: [...origin, ["branch.feature.remote", "origin"], ["push.default", "upstream"]] }))).toBeNull();
  // 同じ鍵は後の値が勝つ。知らない push.default では決めない
  expect(await resolve(fakeGit({ config: [...config, ["push.default", "upstream"], ["push.default", "current"]] }))).toMatchObject({ branch: "feature" });
  expect(await resolve(fakeGit({ config: [...config, ["push.default", "odd"]] }))).toBeNull();
});

test("リモートは branch.<名前>.pushRemote、remote.pushDefault、branch.<名前>.remote の順。URL でもよく、insteadOf で書き換える", async () => {
  const remote: Array<[string, string]> = [...origin, ["branch.feature.remote", "origin"]];
  expect(await resolve(fakeGit({ config: [...remote, ["remote.pushdefault", "fork"]] }))).toMatchObject({ repo: "someone/a" });
  expect(await resolve(fakeGit({ config: [...remote, ["remote.pushdefault", "fork"], ["branch.feature.pushremote", "origin"]] }))).toMatchObject({ repo: "o/a" });
  expect(await resolve(fakeGit({ config: [["branch.feature.remote", "https://github.com/x/y"]] }))).toMatchObject({ repo: "x/y" });
  const short: Array<[string, string]> = [["remote.origin.url", "gh:o/b"], ["url.https://github.com/.insteadof", "gh:"], ["branch.feature.remote", "origin"]];
  expect(await resolve(fakeGit({ config: short }))).toMatchObject({ repo: "o/b" });
  // GitHub のリポジトリに解けないリモートは、gh が失敗するので決めない
  expect(await resolve(fakeGit({ config: [...origin, ["branch.feature.remote", "missing"]] }))).toBeNull();
  expect(await resolve(fakeGit({ config: [["remote.other.url", "https://gitlab.com/o/a.git"], ["branch.feature.remote", "other"]] }))).toBeNull();
});

test("git config -l -z を読む。値のない鍵は空文字、同じ鍵は出た順に持つ", () => {
  const config = parseConfig("core.bare\nfalse\0branch.Feature.merge\nrefs/heads/x\0remote.origin.fetch\na\0remote.origin.fetch\nb\0flag\0");
  expect(config.get("branch.Feature.merge")).toEqual(["refs/heads/x"]);
  expect(config.get("remote.origin.fetch")).toEqual(["a", "b"]);
  expect(config.get("flag")).toEqual([""]);
});

test("github.com のリモートの URL から owner/repo を読む", () => {
  expect(githubRepoOf("https://github.com/o/a.git")).toBe("o/a");
  expect(githubRepoOf("https://github.com/o/a")).toBe("o/a");
  expect(githubRepoOf("git@github.com:o/a.git")).toBe("o/a");
  expect(githubRepoOf("ssh://git@github.com/o/my.repo.git")).toBe("o/my.repo");
  expect(githubRepoOf("https://token@github.com/o/a.git")).toBe("o/a");
  expect(githubRepoOf("https://example.com/o/a.git")).toBeNull();
  expect(githubRepoOf("/srv/git/a.git")).toBeNull();
});
