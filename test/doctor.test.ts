import { beforeEach, expect, test } from "bun:test";
import { chmod, mkdir, mkdtemp, rm, symlink, unlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Check, checksJson, devEnv, doctor, type DoctorOptions, envValue, formatChecks, profileDirs, runCommand, type RunOptions, type RunResult } from "../src/maintenance/doctor.ts";
import { differingEnv, exportedEnv, serviceUnit, unmovedEnv } from "../src/maintenance/service.ts";

test("runCommand: signal で止めると、子のプロセスも SIGTERM で止め、終わらなければ SIGKILL を送る", async () => {
  // 子が出力を握ったままだと、親だけ止めても読み終わらない
  const stopAfter = (ms: number) => {
    const stopper = new AbortController();
    setTimeout(() => stopper.abort(), ms);
    return stopper.signal;
  };
  let started = Date.now();
  expect((await runCommand(["sh", "-c", "sleep 30 & sleep 30"], undefined, { signal: stopAfter(100) })).code).not.toBe(0);
  expect(Date.now() - started).toBeLessThan(1_500);
  started = Date.now();
  expect((await runCommand(["sh", "-c", "trap '' TERM; sleep 30 & sleep 30"], undefined, { signal: stopAfter(100) })).code).not.toBe(0);
  expect(Date.now() - started).toBeGreaterThanOrEqual(2_000);
  expect(Date.now() - started).toBeLessThan(5_000);
  expect((await runCommand(["sh", "-c", "echo ok"], undefined, { signal: new AbortController().signal })).stdout).toBe("ok\n");
});

const HEAD = "abc1234def5678abc1234def5678abc1234def56";
/** 開発中の直し方に出す、ビルドし直すコマンド。 */
const JUST_BUILD = "bun が PATH にあるシェルで just build（bun をコンテナに入れているなら、例えば polar shim just build）";
const SHA_SAME = "1111111aaaaaaa";
const SHA_OLD = "2222222bbbbbbb";
const REPOS = {
  repos: [
    { path: "~/projects/den", repo: "cognitom/den", name: "den", emoji: "🦊", display_name: "den", group: null },
    { path: "~/projects/lib", repo: "cognitom/lib", name: "lib", emoji: "📚", display_name: "ライブラリ", group: "acme" },
  ],
};

let home: string;
let runs: string[][];
/** `dist/den --version` の出力。 */
let version: string;
let ghCode: number;
let socketData: Record<string, unknown> | null;
let health: unknown;
/** `dist/den mcp` の結果。 */
let mcp: RunResult;
let webHost: string | undefined;
/** 開発機の `tailscale status --json`、`tailscale serve status --json` と、その先の `/health` の応答（null なら届かない）。 */
let tailscaleStatus: RunResult;
let serve: RunResult;
let webHealth: unknown;
let httpUrls: string[];
const statusOf = (dnsName: string, state = "Running") => ({ code: 0, stdout: JSON.stringify({ BackendState: state, Self: { DNSName: dnsName } }), stderr: "" });
const serveAt = (proxy: string, host = "den.example.ts.net:7443") => ({ code: 0, stdout: JSON.stringify({ TCP: { "7443": { HTTPS: true } }, Web: { [host]: { Handlers: { "/": { Proxy: proxy } } } } }), stderr: "" });

const ok = { code: 0, stdout: "", stderr: "" };
const rpcLines = (...messages: object[]) => ({ code: 0, stdout: messages.map((message) => `${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`).join(""), stderr: "" });
const MCP_OK = rpcLines({ id: 1, result: { protocolVersion: "2025-06-18" } }, { id: 2, result: { tools: [{ name: "turn_on" }, { name: "set_active" }] } });
let mcpInput: string | undefined;

/** PATH の den（見つからなければ null）と、動いている den。 */
let pathDen: string | null;
let self: string;
/** `git merge-base --is-ancestor origin/main <HEAD>` の終了コード。 */
let mergeBase: RunResult;
/** `loginctl show-user` の Linger。 */
let linger: string;

async function run(args: string[], _cwd?: string, runOptions?: RunOptions): Promise<RunResult> {
  runs.push(args);
  if (args[0] === pathDen && args[1] === "mcp") {
    mcpInput = runOptions?.input;
    return mcp;
  }
  if (args[0] === "git" && args[1] === "diff") {
    if (args[3] === SHA_SAME) return ok;
    if (args[3] === SHA_OLD) return { code: 1, stdout: "", stderr: "" };
    return { code: 128, stdout: "", stderr: `fatal: bad object ${args[3]}\n` };
  }
  if (args[0] === "git" && args[1] === "rev-parse") return { code: 0, stdout: `${HEAD}\n`, stderr: "" };
  if (args[0] === "git" && args[1] === "merge-base" && args[4] === HEAD) return mergeBase;
  if (args[0] === "loginctl") return { code: 0, stdout: `${linger}\n`, stderr: "" };
  if (args[0] === "gh") return ghCode === 0 ? ok : { code: 1, stdout: "", stderr: "You are not logged into any GitHub hosts.\n" };
  if (args[0] === pathDen && args[1] === "--version") return { code: 0, stdout: `${version}\n`, stderr: "" };
  if (args[0] === "tailscale" && args[1] === "status") return tailscaleStatus;
  if (args[0] === "tailscale" && args[1] === "serve") return serve;
  throw new Error(`想定外の呼び出し: ${args.join(" ")}`);
}

const options = (): DoctorOptions => ({
  home,
  repoDir: join(home, "projects/den"),
  dev: true,
  which: (name) => (name === "den" ? pathDen : null),
  self,
  reposFile: join(home, ".config/den/repos.json"),
  webHost,
  env: { DEN_ROOT: join(home, "projects/den") },
  bind: "172.30.0.1",
  user: "u",
  run,
  socket: async (path) => {
    if (!socketData) throw new Error("connect ENOENT");
    if (path === "/health") return health;
    if (path === "/personas") return socketData;
    throw new Error(`想定外のパス: ${path}`);
  },
  http: async (url) => {
    httpUrls.push(url);
    if (webHealth === null) throw new Error("connect ECONNREFUSED");
    return webHealth;
  },
});

const persona = (id: string, merge: unknown = { mode: "none", issues: [], rev: 1 }) => ({ id, merge });

async function writeJson(path: string, data: unknown) {
  await Bun.write(join(home, path), typeof data === "string" ? data : JSON.stringify(data));
}

const installed = (sha: string | undefined, extra: Record<string, unknown>[] = []) => ({
  version: 2,
  plugins: { "den@den": [{ scope: "user", installPath: join(home, "plugin"), gitCommitSha: sha }, ...extra], "other@x": [{ scope: "user", gitCommitSha: SHA_OLD }] },
});
const mcpJson = (command: string) => ({ mcpServers: { den: { command, args: ["mcp"] } } });

/** すべて揃った環境を作る。 */
beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "den-doctor-"));
  runs = [];
  version = JSON.stringify({ commit: HEAD.slice(0, 7), built_at: 1 });
  ghCode = 0;
  socketData = { daemon: { build: { commit: HEAD.slice(0, 7), panel: "p" }, liaison: "running", web_origin: "https://den.example.ts.net:7443" }, personas: [persona("den"), persona("lib")] };
  health = { ok: true, parser: { ok: true }, transcripts: [] };
  mcp = MCP_OK;
  mcpInput = undefined;
  webHost = "den.example.ts.net";
  tailscaleStatus = statusOf("devbox.example.ts.net.");
  serve = serveAt("http://172.30.0.1:7812");
  webHealth = { ok: true };
  httpUrls = [];
  await writeJson(".config/den/repos.json", REPOS);
  for (const profile of [".claude", ".claude-acme"]) {
    await writeJson(`${profile}/plugins/installed_plugins.json`, installed(SHA_SAME));
    await writeJson(`${profile}/settings.json`, { permissions: { deny: ["Bash(rm:*)"] } });
  }
  await mkdir(join(home, "projects/den/.git"), { recursive: true });
  await mkdir(join(home, "projects/lib/.git"), { recursive: true });
  for (const name of ["den", "lib"]) await mkdir(join(home, ".config/den/memory", name), { recursive: true });
  await writeJson("projects/den/dist/den", "#!/bin/sh\n");
  await chmod(join(home, "projects/den/dist/den"), 0o755);
  // PATH の den は dist/den へのシンボリックリンク（開発中の置き方）
  await mkdir(join(home, "bin"));
  await symlink(join(home, "projects/den/dist/den"), join(home, "bin/den"));
  pathDen = join(home, "bin/den");
  self = join(home, "projects/den/dist/den");
  mergeBase = ok;
  await writeJson("plugin/.mcp.json", mcpJson("den"));
  linger = "yes";
});

const byKind = (checks: Check[], kind: string) => checks.filter((check) => check.kind === kind);
const one = (checks: Check[], kind: string) => {
  const found = byKind(checks, kind);
  expect(found).toHaveLength(1);
  return found[0]!;
};

test("すべて揃っていれば、どの項目も ok", async () => {
  const checks = await doctor(options());
  expect(checks.filter((check) => !check.ok)).toEqual([]);
  expect(checks.map((check) => check.kind)).toEqual([
    "plugin", "mcp_server", "plugin", "mcp_server", "dev", "path", "binary", "service", "daemon_version", "liaison", "socket", "parser", "transcripts", "mcp", "web", "repos", "profiles", "memory", "gh", "rules",
  ]);
  expect(checks.every((check) => check.fix === undefined)).toBe(true);
});

/** den service install の書く定義と違う定義。 */
const OTHER_UNIT = () => serviceUnit({ home, configDir: join(home, ".config/den") }).replace("RestartSec=5", "RestartSec=1");

test("サービスの定義: den service install の書く定義なら ok。なければ常駐させていないので ok", async () => {
  expect(one(await doctor(options()), "service")).toMatchObject({ ok: true, detail: "~/.config/systemd/user/den.service はない（常駐させるなら den service install）" });
  await writeJson(".config/systemd/user/den.service", serviceUnit({ home, configDir: join(home, ".config/den") }));
  expect(one(await doctor(options()), "service")).toMatchObject({ ok: true, detail: "~/.config/systemd/user/den.service は PATH の den を起動する" });
});

test("サービスの定義: den service install の書く定義と違えば要対応にし、den service install を出す", async () => {
  await writeJson(".config/systemd/user/den.service", OTHER_UNIT());
  expect(one(await doctor(options()), "service")).toMatchObject({ ok: false, detail: "~/.config/systemd/user/den.service が den service install の書く定義と違います", fix: "den service install のあと systemctl --user restart den" });
});

test("サービスの定義: den.env があるのに読めなければ要対応。定義の問題と両方あれば両方を出す", async () => {
  expect(one(await doctor({ ...options(), denEnvError: "EACCES" }), "service")).toMatchObject({ ok: false, detail: "~/.config/den/den.env を読めません（EACCES）", fix: "~/.config/den/den.env の権限を確かめる" });
  await writeJson(".config/systemd/user/den.service", OTHER_UNIT());
  expect(one(await doctor({ ...options(), denEnvError: "EACCES" }), "service")).toMatchObject({
    ok: false,
    detail: "~/.config/systemd/user/den.service が den service install の書く定義と違います; ~/.config/den/den.env を読めません（EACCES）",
    fix: "den service install のあと systemctl --user restart den。~/.config/den/den.env の権限を確かめる",
  });
});

test("サービスの定義: Linger が付いていなければ要対応にし、loginctl enable-linger を出す。定義がなければ見ない", async () => {
  linger = "no";
  expect(one(await doctor(options()), "service").ok).toBe(true);
  expect(runs.filter((args) => args[0] === "loginctl")).toEqual([]);
  await writeJson(".config/systemd/user/den.service", serviceUnit({ home, configDir: join(home, ".config/den") }));
  expect(one(await doctor(options()), "service")).toMatchObject({ ok: false, detail: "loginctl の Linger が付いていません（ログアウトすると den が止まります）", fix: "loginctl enable-linger u" });
  expect(runs).toContainEqual(["loginctl", "show-user", "u", "--property=Linger", "--value"]);
});

test("サービスの定義（開発中）: リポジトリの .env にあって den.env にない den serve の値は、den.env にコピーするよう出す", async () => {
  expect(unmovedEnv("DEN_WEB_HOST=a\nDEN_BIND=\n", "DEN_WEB_HOST=a\nDEN_BIND=172.30.0.1\nDEN_TAILSCALE_SUBNET=172.30.0.0/24\nDEN_NAP_HOURS=9-18\n")).toEqual(["DEN_BIND", "DEN_NAP_HOURS"]);
  const repoEnvText = "DEN_WEB_HOST=a\nDEN_BIND=172.30.0.1\nDEN_TAILSCALE_SUBNET=172.30.0.0/24\nDEN_NAP_HOURS=9-18\n";
  expect(one(await doctor({ ...options(), denEnvText: "DEN_WEB_HOST=a\n", repoEnvText }), "service")).toMatchObject({
    ok: false,
    detail: "~/projects/den/.env の DEN_BIND, DEN_NAP_HOURS が ~/.config/den/den.env にありません（den serve は ~/.config/den/den.env だけを読みます）",
    fix: "~/projects/den/.env の DEN_BIND, DEN_NAP_HOURS を ~/.config/den/den.env にコピーし、just restart",
  });
  // そろっていれば ok。開発中でなければリポジトリの .env は見ない
  expect(one(await doctor({ ...options(), denEnvText: repoEnvText, repoEnvText }), "service").ok).toBe(true);
  expect(one(await doctor({ ...options(), dev: false, denEnvText: "", repoEnvText }), "service").ok).toBe(true);
});

test("サービスの定義（開発中）: リポジトリの .env と den.env で den serve の値が食い違えば要対応", async () => {
  expect(differingEnv("DEN_BIND=172.30.0.1\nDEN_WEB_HOST=a\n", "DEN_BIND=172.31.0.1\nDEN_WEB_HOST=a\nDEN_NAP_HOURS=9-18\n")).toEqual(["DEN_BIND"]);
  expect(one(await doctor({ ...options(), denEnvText: "DEN_BIND=172.30.0.1\n", repoEnvText: "DEN_BIND=172.31.0.1\n" }), "service")).toMatchObject({
    ok: false,
    detail: "~/projects/den/.env と ~/.config/den/den.env で DEN_BIND の値が違います（den serve は ~/.config/den/den.env を読みます）",
    fix: "~/projects/den/.env と ~/.config/den/den.env の DEN_BIND をそろえる",
  });
});

test("サービスの定義: den.env に export の付いた行があれば、systemd が読まないので要対応", async () => {
  expect(exportedEnv("export DEN_WEB_HOST=a\nDEN_BIND=b\n  export DEN_NAP_HOURS=9-18\n# export X=1\n")).toEqual(["DEN_WEB_HOST", "DEN_NAP_HOURS"]);
  expect(one(await doctor({ ...options(), dev: false, repoDir: undefined, denEnvText: "export DEN_WEB_HOST=a\n" }), "service")).toMatchObject({
    ok: false,
    detail: "~/.config/den/den.env の DEN_WEB_HOST に export が付いています（systemd は読みません）",
    fix: "~/.config/den/den.env の行頭の export を取り除き、systemctl --user restart den",
  });
});

test("連絡係: 止まっていれば ok でなく、ログを見るよう出す。連絡係を持たない den（null）は通す", async () => {
  socketData = { daemon: { build: { commit: HEAD.slice(0, 7), panel: "p" }, liaison: "stopped" }, personas: [persona("den"), persona("lib")] };
  const [stopped] = byKind(await doctor(options()), "liaison");
  expect(stopped).toMatchObject({ ok: false, fix: "den のログの liaison: の行と ~/.local/state/den/logs/liaison.log を見る" });
  socketData = { daemon: { build: { commit: HEAD.slice(0, 7), panel: "p" } }, personas: [persona("den"), persona("lib")] };
  expect(byKind(await doctor(options()), "liaison")[0]!.ok).toBe(true);
});

test("プロファイルは既定と repos.json に出てくるもの", () => {
  expect(profileDirs("/h", [])).toEqual(["/h/.claude"]);
});

test("プラグインのバージョン: main の plugin/ と違えば、そのプロファイルで更新するよう出す。user と project の両方の scope を見る", async () => {
  await writeJson(".claude-acme/plugins/installed_plugins.json", installed(SHA_OLD, [{ scope: "project", projectPath: join(home, "projects/lib"), gitCommitSha: SHA_SAME }]));
  await writeJson(".claude/plugins/installed_plugins.json", installed(SHA_SAME, [{ scope: "project", projectPath: join(home, "projects/den"), gitCommitSha: SHA_OLD }]));
  const checks = byKind(await doctor(options()), "plugin");
  expect(checks.map((check) => [check.label, check.ok])).toEqual([
    ["プラグインのバージョン（~/.claude、user）", true],
    ["プラグインのバージョン（~/.claude、project ~/projects/den）", false],
    ["プラグインのバージョン（~/.claude-acme、user）", false],
    ["プラグインのバージョン（~/.claude-acme、project ~/projects/lib）", true],
  ]);
  expect(checks[1]!.fix).toBe("cd ~/projects/den && env -u CLAUDE_CONFIG_DIR claude plugin marketplace update den && env -u CLAUDE_CONFIG_DIR claude plugin update den@den --scope project");
  expect(checks[2]!.fix).toBe("CLAUDE_CONFIG_DIR=~/.claude-acme claude plugin marketplace update den && CLAUDE_CONFIG_DIR=~/.claude-acme claude plugin update den@den");
  expect(checks[2]!.detail).toBe("2222222 は main の plugin/ と違います");
  expect(runs).toContainEqual(["git", "diff", "--quiet", SHA_OLD, "origin/main", "--", "plugin/"]);
});

test("プラグインのバージョン: 入っていない、記録がない、比べられないときは要対応", async () => {
  await writeJson(".claude/plugins/installed_plugins.json", { version: 2, plugins: {} });
  await writeJson(".claude-acme/plugins/installed_plugins.json", installed("3333333"));
  let checks = byKind(await doctor(options()), "plugin");
  expect(checks.map((check) => check.ok)).toEqual([false, false]);
  expect(checks[0]!.detail).toBe("den@den が入っていません");
  expect(checks[0]!.fix).toBe("env -u CLAUDE_CONFIG_DIR claude plugin install den@den");
  expect(checks[1]!.detail).toContain("比べられません（fatal: bad object 3333333）");

  await writeJson(".claude/plugins/installed_plugins.json", installed(undefined));
  await writeJson(".claude-acme/plugins/installed_plugins.json", "{壊れた");
  checks = byKind(await doctor(options()), "plugin");
  expect(checks.map((check) => [check.ok, check.detail])).toEqual([
    [false, "gitCommitSha がありません"],
    [false, "~/.claude-acme/plugins/installed_plugins.json を解釈できません"],
  ]);
});

test("settings.json の禁止のルールは確かめない。ルールがなくても、settings.json がなくても要対応にしない", async () => {
  await writeJson(".claude-acme/settings.json", { permissions: { deny: ["Bash(rm:*)"] } });
  await unlink(join(home, ".claude/settings.json"));
  const checks = await doctor(options());
  expect(byKind(checks, "deny")).toEqual([]);
  expect(checks.filter((check) => !check.ok)).toEqual([]);
});

test("den のビルド（開発中）: PATH の den が dev、-dirty、HEAD と違う、main より古いときは要対応", async () => {
  expect(one(await doctor(options()), "binary")).toMatchObject({ ok: true, detail: "abc1234 は HEAD と同じで、main より古くない" });
  expect(runs).toContainEqual(["git", "merge-base", "--is-ancestor", "origin/main", HEAD]);
  mergeBase = { code: 1, stdout: "", stderr: "" };
  expect(one(await doctor(options()), "binary")).toMatchObject({ ok: false, detail: "abc1234 は main より古い", fix: `git -C ~/projects/den pull のあと ~/projects/den で、${JUST_BUILD}` });
  mergeBase = { code: 128, stdout: "", stderr: "fatal: Not a valid object name origin/main\n" };
  expect(one(await doctor(options()), "binary")).toMatchObject({ ok: false, detail: "abc1234 と main を比べられません（fatal: Not a valid object name origin/main）" });
  mergeBase = ok;
  version = JSON.stringify({ commit: "dev" });
  expect(one(await doctor(options()), "binary")).toMatchObject({ ok: false, detail: "バージョンの番号なしでビルドされています（dev）", fix: `~/projects/den で、${JUST_BUILD}` });
  version = JSON.stringify({ commit: `${HEAD.slice(0, 7)}-dirty`, built_at: 1 });
  expect(one(await doctor(options()), "binary")).toMatchObject({ ok: false, fix: `変更を commit してから ~/projects/den で、${JUST_BUILD}` });
  version = JSON.stringify({ commit: "9999999", built_at: 1 });
  expect(one(await doctor(options()), "binary")).toMatchObject({ ok: false, detail: "9999999 は HEAD（abc1234）と違います" });
  pathDen = null;
  expect(one(await doctor(options()), "binary")).toMatchObject({ ok: false, detail: "PATH に den がありません", fix: "上の PATH の den のチェックを先に直す" });
});

test("DEN_DEV がなければ、開発用の確かめ（ビルド、プラグインと main の比べ）を行わない", async () => {
  const checks = await doctor({ ...options(), dev: false });
  expect(byKind(checks, "binary")).toEqual([]);
  expect(runs.filter((args) => args[0] === "git")).toEqual([]);
  expect(byKind(checks, "plugin").map((check) => [check.ok, check.detail])).toEqual([
    [true, "1111111 が入っている（main と比べるのは開発中だけ）"],
    [true, "1111111 が入っている（main と比べるのは開発中だけ）"],
  ]);
  expect(checks.filter((check) => !check.ok)).toEqual([]);
});

test("DEN_DEV=1 で DEN_REPO_DIR がなければ、開発中のフラグを要対応にし、den のビルドは確かめない", async () => {
  const dev = devEnv({ DEN_DEV: "1" }, home);
  const checks = await doctor({ ...options(), repoDir: dev.repoDir, devProblems: dev.problems });
  expect(one(checks, "dev")).toMatchObject({ ok: false, detail: "DEN_DEV=1 ですが DEN_REPO_DIR がありません", fix: "DEN_REPO_DIR に den のリポジトリを書く（例: DEN_REPO_DIR=~/projects/den）" });
  expect(one(checks, "binary")).toMatchObject({ ok: false, detail: "DEN_REPO_DIR がないのでチェックできません", fix: "上の開発中のフラグのチェックを先に直す" });
  expect(runs.filter((args) => args[0] === "git")).toEqual([]);
});

test("開発中のフラグは DEN_DEV=1 だけ。DEN_REPO_DIR は開発中だけ読み、~ を展開し、絶対パスでなければ要対応", () => {
  expect(devEnv({}, "/h")).toEqual({ dev: false, problems: [] });
  expect(devEnv({ DEN_REPO_DIR: "/r/den" }, "/h")).toEqual({ dev: false, problems: [] });
  expect(devEnv({ DEN_DEV: "1", DEN_REPO_DIR: "/r/den" }, "/h")).toEqual({ dev: true, repoDir: "/r/den", problems: [] });
  expect(devEnv({ DEN_DEV: "1", DEN_REPO_DIR: "~/projects/den" }, "/h")).toEqual({ dev: true, repoDir: "/h/projects/den", problems: [] });
  expect(devEnv({ DEN_DEV: "1", DEN_REPO_DIR: "projects/den" }, "/h")).toEqual({
    dev: true,
    problems: [{ detail: "DEN_REPO_DIR（projects/den）が絶対パスではありません", fix: "DEN_REPO_DIR に den のリポジトリを / か ~/ で始まるパスで書く" }],
  });
  expect(devEnv({ DEN_DEV: "true", DEN_REPO_DIR: "/r/den" }, "/h")).toEqual({
    dev: false,
    problems: [{ detail: "DEN_DEV=true は開発中のフラグになりません", fix: "DEN_DEV は 1 で付ける（開発中でなければ取り除く）" }],
  });
});

test("開発中のフラグ: 問題があれば、まとめて要対応にする。リポジトリがディレクトリでないときも要対応", async () => {
  expect(one(await doctor(options()), "dev")).toMatchObject({ ok: true, detail: "開発中（DEN_REPO_DIR は ~/projects/den）" });
  expect(one(await doctor({ ...options(), dev: false, repoDir: undefined }), "dev")).toMatchObject({ ok: true, detail: "開発中ではない（開発用のチェックはしない）" });
  const problems = [{ detail: "~/projects/den/.env を読めません（EACCES）", fix: "権限を確かめる" }];
  expect(one(await doctor({ ...options(), devProblems: problems }), "dev")).toMatchObject({ ok: false, detail: "~/projects/den/.env を読めません（EACCES）", fix: "権限を確かめる" });
  expect(one(await doctor({ ...options(), repoDir: join(home, "nope") }), "dev")).toMatchObject({ ok: false, detail: "DEN_REPO_DIR（~/nope）がディレクトリではありません" });
});

test("PATH の den: ない、動いている den と違うときは要対応。シンボリックリンクはたどって比べる", async () => {
  expect(one(await doctor(options()), "path")).toMatchObject({ ok: true, detail: "~/bin/den は動いている den と同じ" });
  self = join(home, "other/den");
  expect(one(await doctor(options()), "path")).toMatchObject({ ok: false, detail: "~/bin/den は、動いている den（~/other/den）と違います" });
  pathDen = null;
  const check = one(await doctor(options()), "path");
  expect(check).toMatchObject({ ok: false, fix: "den の実行ファイルを PATH の通った場所に置く（例: ~/.local/bin/den）" });
  expect(check.detail).toContain("マージ権のフック");
});

test("PATH の den（開発中）: DEN_REPO_DIR の dist/den と違えば、リンクの張り方を出す。dist/den がなければ just build", async () => {
  // PATH の den が dist/den へのリンクでない別のファイル。動いているのはその den
  await unlink(join(home, "bin/den"));
  await writeJson("bin/den", "#!/bin/sh\n");
  self = join(home, "bin/den");
  expect(one(await doctor(options()), "path")).toMatchObject({ ok: false, detail: "~/bin/den は ~/projects/den/dist/den と違います", fix: "ln -sf ~/projects/den/dist/den ~/bin/den" });
  // 開発中でなければ見ない
  expect(one(await doctor({ ...options(), dev: false, repoDir: undefined }), "path").ok).toBe(true);
  await unlink(join(home, "projects/den/dist/den"));
  expect(one(await doctor(options()), "path")).toMatchObject({ ok: false, detail: "~/projects/den/dist/den がありません", fix: `~/projects/den で、${JUST_BUILD}` });
});

test("デーモンのバージョン: PATH の den と違えば just restart を出し、「すべて」のマージ権の付いた人格を添える", async () => {
  socketData = {
    daemon: { build: { commit: "0000000" } },
    personas: [persona("den", { mode: "all", issues: [], rev: 1 }), persona("lib", { mode: "issues", issues: [3], rev: 1 }), persona("x", { mode: "issues", issues: [], rev: 1 })],
  };
  const check = one(await doctor(options()), "daemon_version");
  expect(check.ok).toBe(false);
  expect(check.detail).toBe("動いているのは 0000000、PATH の den は abc1234");
  expect(check.fix).toBe("「すべて」のマージ権の付いた人格（den）を確かめてから just restart（再起動で「すべて」は取り消される）");
});

test("デーモンのバージョン: 「すべて」の人格がいなければ just restart だけ", async () => {
  socketData = {
    daemon: { build: { commit: "0000000" } },
    personas: [persona("lib", { mode: "issues", issues: [3], rev: 1 })],
  };
  expect(one(await doctor(options()), "daemon_version").fix).toBe("just restart");
  // 開発中でなければ just を出さず、systemctl と journalctl を出す
  const plain = { ...options(), dev: false, repoDir: undefined };
  expect(one(await doctor(plain), "daemon_version").fix).toBe("systemctl --user restart den");
  socketData = null;
  expect(one(await doctor(plain), "socket").fix).toBe("journalctl --user -u den -n 50 --no-pager でログを見て、止まっていれば systemctl --user restart den");
});

test("デーモンのバージョン: den に届かない、PATH の den のバージョンがないときは要対応", async () => {
  socketData = null;
  expect(one(await doctor(options()), "daemon_version")).toMatchObject({ ok: false, detail: "den に接続できないのでチェックできません" });
  socketData = { daemon: { build: { commit: "abc1234" } }, personas: [] };
  version = "壊れた";
  expect(one(await doctor(options()), "daemon_version")).toMatchObject({ ok: false, detail: "PATH の den のバージョンがないので比べられません（den --version の出力を読めません）" });
});

test("Unix ソケット: 応答しなければ要対応", async () => {
  socketData = null;
  const checks = await doctor(options());
  expect(one(checks, "socket")).toMatchObject({ ok: false, detail: "レスポンスを返しません（connect ENOENT）" });
  socketData = { daemon: {}, personas: [] };
  health = { ok: false };
  expect(one(await doctor(options()), "socket").ok).toBe(false);
});

test("Unix ソケット: マイグレーションが止まった den なら要対応にし、プロンプトを直し方に出す", async () => {
  health = { ok: true, halted: "den のマイグレーションが 0001-x で止まりました。" };
  // 止まった den は /personas を断り、解析の状態を返さない
  socketData = { error: "halted" };
  const checks = await doctor(options());
  expect(one(checks, "socket")).toMatchObject({ ok: false, detail: "den のマイグレーションが止まっています（人格を起こしていません）", fix: "den のマイグレーションが 0001-x で止まりました。" });
  // den に問うほかの項目は、ソケットの項目を先に直すとだけ出す（入れ直しの直し方は出さない）
  expect(one(checks, "parser")).toMatchObject({ ok: false, detail: "den のマイグレーションが止まっているのでチェックできません", fix: "上の Unix ソケットのチェックを先に直す" });
  expect(one(checks, "transcripts")).toMatchObject({ ok: false, detail: "den のマイグレーションが止まっているのでチェックできません", fix: "上の Unix ソケットのチェックを先に直す" });
  expect(one(checks, "daemon_version")).toMatchObject({ ok: false, detail: "den のマイグレーションが止まっているのでチェックできません", fix: "下の Unix ソケットのチェックを先に直す" });
});

test("解析: den の解析（Worker）が動いていなければ要対応。den に届かない、状態を返さないときも要対応", async () => {
  health = { ok: true, parser: { ok: false, error: "Worker が始まりません", since: Date.parse("2026-11-12T01:02:03Z") } };
  expect(one(await doctor(options()), "parser")).toMatchObject({ ok: false, detail: "2026-11-12T01:02:03.000Z から動いていません（Worker が始まりません）" });
  health = { ok: true };
  expect(one(await doctor(options()), "parser")).toMatchObject({ ok: false, detail: "den が解析の状態を返しません" });
  socketData = null;
  expect(one(await doctor(options()), "parser")).toMatchObject({ ok: false, detail: "den に接続できないのでチェックできません" });
});

test("トランスクリプト: 読み込めない人格があれば要対応にし、人格と理由を出す。den に届かない、状態を返さないときも要対応", async () => {
  expect(one(await doctor(options()), "transcripts")).toMatchObject({ ok: true, detail: "すべての人格で読み込めている" });
  health = {
    ok: true,
    parser: { ok: true },
    transcripts: [
      { persona: "den", error: "database or disk is full", since: Date.parse("2026-11-12T01:02:03Z") },
      { persona: "lib", error: "書けない", since: Date.parse("2026-11-12T04:05:06Z") },
    ],
  };
  const check = one(await doctor(options()), "transcripts");
  expect(check).toMatchObject({
    ok: false,
    detail: "読み込めない人格があります。den: database or disk is full（2026-11-12T01:02:03.000Z から）、lib: 書けない（2026-11-12T04:05:06.000Z から）",
  });
  expect(check.fix).toContain("理由を取り除く");
  health = { ok: true, parser: { ok: true } };
  expect(one(await doctor(options()), "transcripts")).toMatchObject({ ok: false, detail: "den が読み込みの状態を返しません" });
  socketData = null;
  expect(one(await doctor(options()), "transcripts")).toMatchObject({ ok: false, detail: "den に接続できないのでチェックできません" });
});

test("MCP のエンドポイント: PATH の den mcp が tools/list にツールを返せば ok。den に届かない、答えない、失敗したときは要対応", async () => {
  expect(one(await doctor(options()), "mcp")).toMatchObject({ ok: true, detail: "den mcp から den に接続できる（ツール 2 個）" });
  expect(runs).toContainEqual([join(home, "bin/den"), "mcp"]);
  const sent = mcpInput!.trim().split("\n").map((line) => JSON.parse(line));
  expect(sent.map((message) => message.method)).toEqual(["initialize", "notifications/initialized", "tools/list"]);

  mcp = rpcLines({ id: 1, error: { code: -32000, message: "den に接続できません" } }, { id: 2, error: { code: -32000, message: "den に接続できません" } });
  expect(one(await doctor(options()), "mcp")).toMatchObject({ ok: false, detail: "tools/list が失敗しました（den に接続できません）", fix: "上の Unix ソケットのチェックを先に直す" });
  mcp = rpcLines({ id: 2, error: { code: -32601, message: "知らないメソッドです" } });
  expect(one(await doctor(options()), "mcp")).toMatchObject({ ok: false, fix: `${JUST_BUILD}のあとに just restart` });
  mcp = rpcLines({ id: 2, result: { tools: [] } });
  expect(one(await doctor(options()), "mcp")).toMatchObject({ ok: false, detail: "tools/list がツールを返しません" });
  mcp = { code: 0, stdout: "壊れた\n", stderr: "" };
  expect(one(await doctor(options()), "mcp")).toMatchObject({ ok: false, detail: "den mcp が tools/list にレスポンスを返しません" });
  mcp = { code: 2, stdout: "", stderr: "使い方:\n" };
  expect(one(await doctor(options()), "mcp")).toMatchObject({ ok: false, detail: "den mcp が失敗しました（使い方:）" });
  pathDen = null;
  expect(one(await doctor(options()), "mcp")).toMatchObject({ ok: false, detail: "PATH の den が動かないのでチェックできません（PATH に den がありません）" });
});

test("MCP サーバー: プラグインの .mcp.json のコマンドを展開し、実行できれば ok。実行できない、ない、古いバージョンは要対応", async () => {
  // 名前だけのコマンド（今のバージョンの den）は PATH から探す
  expect(byKind(await doctor(options()), "mcp_server").map((check) => [check.label, check.ok, check.detail])).toEqual([
    ["MCP サーバー（~/.claude、user）", true, "den（~/bin/den）を実行できる"],
    ["MCP サーバー（~/.claude-acme、user）", true, "den（~/bin/den）を実行できる"],
  ]);
  pathDen = null;
  expect(byKind(await doctor(options()), "mcp_server")[0]).toMatchObject({ ok: false, detail: "den が PATH にありません", fix: "den の実行ファイルを PATH の通った場所に置く（例: ~/.local/bin/den）" });
  pathDen = join(home, "bin/den");
  // ${VAR:-既定} と、渡した環境変数も展開する
  await writeJson("plugin/.mcp.json", mcpJson("${DEN_ROOT}/dist/den"));
  expect(byKind(await doctor(options()), "mcp_server").every((check) => check.ok)).toBe(true);
  await writeJson("plugin/.mcp.json", mcpJson("${NOPE:-${HOME}}/projects/den/dist/den"));
  expect(byKind(await doctor(options()), "mcp_server")[0]!.ok).toBe(false); // 入れ子は展開しない
  await writeJson("plugin/.mcp.json", mcpJson("${NOPE}/den"));
  expect(byKind(await doctor(options()), "mcp_server")[0]).toMatchObject({ ok: false, detail: "コマンド ${NOPE}/den の NOPE に値がありません" });

  // パスを決め打ちにした前のバージョンで実行できなければ、プラグインを更新する（今のバージョンは PATH の den を呼ぶ）
  await writeJson("plugin/.mcp.json", mcpJson("/home/someone/projects/den/dist/den"));
  expect(byKind(await doctor(options()), "mcp_server")[0]).toMatchObject({
    ok: false,
    detail: "/home/someone/projects/den/dist/den を実行できません（/home/someone/projects/den/dist/den）",
    fix: "env -u CLAUDE_CONFIG_DIR claude plugin marketplace update den && env -u CLAUDE_CONFIG_DIR claude plugin update den@den",
  });
  // 名前だけで den でないコマンドは、den に向ける
  await writeJson("plugin/.mcp.json", mcpJson("nope"));
  expect(byKind(await doctor(options()), "mcp_server")[0]).toMatchObject({ ok: false, detail: "nope が PATH にありません", fix: "プラグインの .mcp.json のコマンドを den に向ける" });

  await unlink(join(home, "plugin/.mcp.json"));
  expect(byKind(await doctor(options()), "mcp_server")[0]).toMatchObject({
    ok: false,
    detail: "~/plugin/.mcp.json を読めません（.mcp.json のない古いバージョン）",
    fix: "env -u CLAUDE_CONFIG_DIR claude plugin marketplace update den && env -u CLAUDE_CONFIG_DIR claude plugin update den@den",
  });
  await writeJson("plugin/.mcp.json", { mcpServers: {} });
  expect(byKind(await doctor(options()), "mcp_server")[0]).toMatchObject({ ok: false, detail: "~/plugin/.mcp.json に MCP サーバー den のコマンドがありません" });
});

test("コンソールの URL: DEN_WEB_HOST がホスト名として読めない、動いている den の Origin と違うときは要対応", async () => {
  webHost = "https://den.example.ts.net";
  expect(one(await doctor(options()), "web")).toMatchObject({
    label: "コンソールの URL",
    ok: false,
    detail: "DEN_WEB_HOST の値のフォーマットが違います（https://den.example.ts.net）",
    fix: "~/.config/den/den.env の DEN_WEB_HOST にホスト名だけを書く（例: <マシン名>.<tailnet>.ts.net）",
  });
  webHost = "den.example.ts.net";
  socketData = { daemon: { build: { commit: HEAD.slice(0, 7) }, liaison: "running", web_origin: null }, personas: [] };
  expect(one(await doctor(options()), "web")).toMatchObject({
    ok: false,
    detail: "動いている den のコンソールの URL（開いていない）が DEN_WEB_HOST の https://den.example.ts.net:7443 と違います",
    fix: "just restart",
  });
  // den に届かなければ、ここでは比べない（Unix ソケットの項目が受け持つ）
  socketData = null;
  expect(one(await doctor(options()), "web").ok).toBe(true);
});

test("コンソールの URL: 開発機の 7443 の tailscale serve が den がコンソールを待ち受けるアドレスに向き、/health に届けば ok", async () => {
  expect(one(await doctor(options()), "web")).toMatchObject({ ok: true, detail: "https://den.example.ts.net:7443 の 7443 → http://172.30.0.1:7812（/health に接続できる）" });
  const operator = "sudo tailscale set --operator=$USER";
  const setup = "tailscale serve --bg --https=7443 http://172.30.0.1:7812";
  serve = { code: 0, stdout: "{}", stderr: "" };
  expect(one(await doctor(options()), "web")).toMatchObject({ ok: false, detail: "7443 に tailscale serve が立っていません", fix: `${setup}（Access denied なら先に ${operator}）` });
  serve = serveAt("http://172.30.0.1:7812", "den.example.ts.net:443");
  expect(one(await doctor(options()), "web").ok).toBe(false);
  serve = serveAt("http://172.30.0.1:7900");
  expect(one(await doctor(options()), "web")).toMatchObject({
    ok: false,
    detail: "プロキシ先 http://172.30.0.1:7900 が den がコンソールをリッスンするアドレスとポート（172.30.0.1:7812）と違います",
    fix: `tailscale serve --https=7443 off のあと ${setup}（Access denied なら先に ${operator}）`,
  });
  expect(one(await doctor({ ...options(), webPort: "7900" }), "web").ok).toBe(true);
  expect(httpUrls.at(-1)).toBe("http://172.30.0.1:7900/health");
  // アドレスも比べる。DEN_BIND がなければ 127.0.0.1。末尾の / があっても // にしない
  serve = serveAt("http://172.30.0.2:7812/");
  expect(one(await doctor(options()), "web")).toMatchObject({ ok: false, detail: "プロキシ先 http://172.30.0.2:7812/ が den がコンソールをリッスンするアドレスとポート（172.30.0.1:7812）と違います" });
  serve = serveAt("http://127.0.0.1:7812/");
  expect(one(await doctor({ ...options(), bind: undefined }), "web").ok).toBe(true);
  expect(httpUrls.at(-1)).toBe("http://127.0.0.1:7812/health");
  serve = serveAt("http://172.30.0.1:7812");
  webHealth = null;
  expect(one(await doctor(options()), "web")).toMatchObject({ ok: false, detail: "http://172.30.0.1:7812/health に接続できません", fix: "just service-logs でデーモンのログを見る" });
  webHealth = { ok: false };
  expect(one(await doctor(options()), "web").ok).toBe(false);
  serve = { code: 1, stdout: "", stderr: "failed to connect to local tailscaled\n" };
  expect(one(await doctor(options()), "web")).toMatchObject({
    ok: false,
    detail: "ホストの tailscale serve の状態を読めません（failed to connect to local tailscaled）",
    fix: `ホストに Tailscale を入れてログインし、${operator} のあと ${setup}`,
  });
  // 権限で読めなければ、operator の設定を示す
  serve = { code: 1, stdout: "", stderr: "Access denied: serve config denied\nUse 'sudo tailscale serve' or 'tailscale set --operator=$USER'\n" };
  expect(one(await doctor(options()), "web")).toMatchObject({
    ok: false,
    detail: "ホストの tailscale serve の状態を読めません（Access denied: serve config denied）",
    fix: `${operator} のあと ${setup}`,
  });
  // 開発中でなくても同じに確かめ、DEN_REPO_DIR に頼らない
  serve = serveAt("http://127.0.0.1:7812");
  webHealth = { ok: true };
  const plain = { ...options(), dev: false, repoDir: undefined, bind: undefined };
  expect(one(await doctor(plain), "web")).toMatchObject({ ok: true });
  expect(one(await doctor({ ...plain, repoDir: join(home, "projects/den") }), "web")).toEqual(one(await doctor(plain), "web"));
  expect(runs.filter((args) => args[0] === "docker")).toEqual([]);
  // 開発中でなければ just を出さない
  expect(one(await doctor({ ...plain, webHost: "other.example.ts.net" }), "web")).toMatchObject({ ok: false, fix: "systemctl --user restart den" });
});

test("コンソールの URL: DEN_WEB_HOST がなければ、den serve と同じく開発機の Tailscale の DNS 名（末尾の . を除く）を使う", async () => {
  webHost = undefined;
  socketData = { daemon: { build: { commit: HEAD.slice(0, 7) }, liaison: "running", web_origin: "https://devbox.example.ts.net:7443" }, personas: [] };
  expect(one(await doctor(options()), "web")).toMatchObject({ ok: true, detail: "https://devbox.example.ts.net:7443 の 7443 → http://172.30.0.1:7812（/health に接続できる）" });
  // 動いている den と違えば要対応
  socketData = { daemon: { build: { commit: HEAD.slice(0, 7) }, liaison: "running", web_origin: "https://den.example.ts.net:7443" }, personas: [] };
  expect(one(await doctor(options()), "web")).toMatchObject({
    ok: false,
    detail: "動いている den のコンソールの URL（https://den.example.ts.net:7443）がホストの Tailscale の名前の https://devbox.example.ts.net:7443 と違います",
    fix: "just restart",
  });
  // tailscale がない・ログインしていない。動いている den が開いていなければ使わない
  socketData = { daemon: { build: { commit: HEAD.slice(0, 7) }, liaison: "running", web_origin: null }, personas: [] };
  runs = [];
  for (const status of [{ code: 1, stdout: "", stderr: "tailscale: not found" }, statusOf("", "NeedsLogin"), statusOf("devbox.example.ts.net.", "NeedsLogin"), statusOf("devbox.example.ts.net.", "Stopped"), statusOf("devbox.example.ts.net.", "Starting")]) {
    tailscaleStatus = status;
    expect(one(await doctor(options()), "web")).toMatchObject({ ok: true, detail: "DEN_WEB_HOST がなく、ホストの Tailscale の名前も読めず、動いている den も開いていないので使わない" });
  }
  expect(runs.filter((args) => args[0] === "tailscale" && args[1] === "serve")).toEqual([]);
  // 動いている den が開いていれば、そちらを確かめる
  socketData = { daemon: { build: { commit: HEAD.slice(0, 7) }, liaison: "running", web_origin: "https://devbox.example.ts.net:7443" }, personas: [] };
  expect(one(await doctor(options()), "web")).toMatchObject({ ok: true, detail: "https://devbox.example.ts.net:7443 の 7443 → http://172.30.0.1:7812（/health に接続できる）" });
});

test("リポジトリとプロファイル: clone されていない、ディレクトリがないときは要対応", async () => {
  await rm(join(home, "projects/lib/.git"), { recursive: true });
  await rm(join(home, ".claude-acme"), { recursive: true });
  const checks = await doctor(options());
  expect(one(checks, "repos")).toMatchObject({ ok: false, detail: "clone されていません: lib", fix: "gh repo clone cognitom/lib ~/projects/lib" });
  expect(one(checks, "profiles")).toMatchObject({ ok: false, detail: "ありません: ~/.claude-acme" });
});

test("リポジトリ: repos.json がなければ要対応", async () => {
  await unlink(join(home, ".config/den/repos.json"));
  const checks = await doctor(options());
  expect(one(checks, "repos")).toMatchObject({ ok: false, detail: "~/.config/den/repos.json がありません" });
  expect(one(checks, "repos").fix).toContain("den repos add");
  // プロファイルが分からないので、既定のプロファイルだけを見る
  expect(byKind(checks, "plugin").map((check) => check.label)).toEqual(["プラグインのバージョン（~/.claude、user）"]);
});

test("リポジトリ: repos.json で飛ばした項目があれば、数と短縮名か場所を出す。全部飛ばしたときも飛ばしたことを出す", async () => {
  await writeJson(".config/den/repos.json", { repos: [...REPOS.repos, { path: "~/projects/x", repo: "cognitom/den", name: "x" }, { path: "~/projects/y", repo: "bad" }] });
  expect(one(await doctor(options()), "repos")).toMatchObject({
    ok: false,
    detail: "~/.config/den/repos.json の 2 件を飛ばしました: x（den と重なります）、~/projects/y（スキーマに合いません）",
    fix: "~/.config/den/repos.json の飛ばしたエントリを直すか消す",
  });
  await writeJson(".config/den/repos.json", { repos: [{ path: "~/projects/y", repo: "bad", name: "y" }] });
  expect(one(await doctor(options()), "repos")).toMatchObject({ ok: false, detail: "~/.config/den/repos.json の 1 件を飛ばしました: y（スキーマに合いません）" });
  await writeJson(".config/den/repos.json", " \n");
  expect(one(await doctor(options()), "repos").detail).toBe("~/.config/den/repos.json がありません");
});

test("リポジトリ: repos.json が JSON の一覧でないか、読めないか、空なら要対応", async () => {
  await writeJson(".config/den/repos.json", "{");
  expect(one(await doctor(options()), "repos")).toMatchObject({ ok: false, detail: expect.stringContaining("~/.config/den/repos.json を JSON の一覧として読めません（"), fix: expect.stringContaining("のスキーマに直す") });
  await unlink(join(home, ".config/den/repos.json"));
  await mkdir(join(home, ".config/den/repos.json")); // 読めない（ファイルでない）
  expect(one(await doctor(options()), "repos")).toMatchObject({ ok: false, detail: expect.stringContaining("~/.config/den/repos.json を読めません（"), fix: "~/.config/den/repos.json の権限を確かめる" });
  await rm(join(home, ".config/den/repos.json"), { recursive: true });
  await writeJson(".config/den/repos.json", { repos: [] });
  expect(one(await doctor(options()), "repos")).toMatchObject({ ok: false, detail: "~/.config/den/repos.json にリポジトリがありません" });
});

test("メモリの場所: まだない場所は den が起動のときに作るので ok。ディレクトリでないものがあれば要対応", async () => {
  expect(one(await doctor(options()), "memory")).toMatchObject({ ok: true, detail: "~/.config/den/memory に 2 件のうち 2 件ある" });

  await rm(join(home, ".config/den/memory/lib"), { recursive: true });
  // 前の場所にメモリが残っていても見ない（den はコピーするだけで、前の場所には手を付けない）
  await writeJson(`.claude/projects/${join(home, "projects/den").replace(/[^A-Za-z0-9]/g, "-")}/memory/MEMORY.md`, "- 覚え");
  expect(one(await doctor(options()), "memory")).toMatchObject({ ok: true, detail: "~/.config/den/memory に 2 件のうち 1 件ある（ほかの 1 件は den が起動のときに作る）" });

  await rm(join(home, ".config/den/memory"), { recursive: true });
  expect(one(await doctor(options()), "memory").ok).toBe(true);

  await writeJson(".config/den/memory", "ファイル");
  const check = one(await doctor(options()), "memory");
  expect(check).toMatchObject({ ok: false, detail: "ディレクトリでないものがあります: ~/.config/den/memory" });
  expect(check.fix).toContain("~/.config/den/memory をどけて");
});

test("gh の認証: 通らなければ要対応", async () => {
  ghCode = 1;
  expect(one(await doctor(options()), "gh")).toMatchObject({ ok: false, detail: "gh auth status が失敗しました（You are not logged into any GitHub hosts.）", fix: "gh auth login" });
});

test("出し方: 1 項目 1 行、要対応の下に直し方、最後に数", () => {
  const checks: Check[] = [
    { kind: "a", label: "甲", ok: true, detail: "よい" },
    { kind: "b", label: "乙", ok: false, detail: "わるい", fix: "直す" },
  ];
  expect(formatChecks(checks)).toBe("ok      甲: よい\n要対応  乙: わるい\n        → 直す\n要対応 1 件");
  expect(formatChecks([checks[0]!])).toBe("ok      甲: よい\nすべて ok");
  expect(JSON.parse(checksJson(checks))).toEqual({ problems: 1, checks });
});

test(".env から値を読む", () => {
  const text = "# コメント\nDEN_BIND=172.30.0.1\nDEN_WEB_HOST=\"den.example.ts.net\"\n";
  expect(envValue(text, "DEN_WEB_HOST")).toBe("den.example.ts.net");
  expect(envValue("DEN_WEB_HOST=\n", "DEN_WEB_HOST")).toBeUndefined();
  expect(envValue(text, "NOPE")).toBeUndefined();
});
