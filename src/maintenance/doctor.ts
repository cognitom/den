/**
 * `den doctor`。den の環境が揃っているかを項目ごとに確かめる。読むだけで、何も直さない。
 * 外のコマンド（git、gh、PATH の `den`）と den への問い合わせは差し替えられるようにし、テストでは偽物を渡す。
 */
import { constants } from "node:fs";
import { access, stat } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { isDir, isFile, sameFile } from "../config/fs-util.ts";
import { UNREACHABLE_CODE } from "../mcp/mcp-stdio.ts";
import { memoryDirOf, memoryRoot } from "../config/memory.ts";
import { siteOrigin, webPort } from "../web/site.ts";
import { OPERATOR_COMMAND, SERVE_PORT, serveCommand, serveProxy, tailscaleHost } from "../web/tailscale.ts";
import { readReposFile, type Repo, type SkippedEntry, tilde } from "../config/repos.ts";
import { checkAll, FILTER_NAMES, filterCountText, readRuleSet, ruleProblemText, unknownOffText } from "../filter/rules-cli.ts";
import { FILTER_FILES, filterPath } from "../filter/filter-files.ts";
import { switchPath } from "../filter/switch-file.ts";
import { denEnvFile, differingEnv, exportedEnv, LINGER_DETAIL, lingerFix, lingerOf, SERVICE, serviceFile, serviceUnit, unmovedEnv } from "./service.ts";

export { envValue } from "./service.ts";
import { exampleProblemText } from "../filter/rules-md.ts";

const PLUGIN = "den@den";
/** フックと MCP のエンドポイントが呼ぶ、PATH の den。 */
const DEN = "den";
const PUT_ON_PATH = "den の実行ファイルを PATH の通った場所に置く（例: ~/.local/bin/den）";
/** den のリポジトリでビルドし直す。レシピは素の bun を呼ぶので、bun が PATH に要る。 */
const JUST_BUILD = "bun が PATH にあるシェルで just build（bun をコンテナに入れているなら、例えば polar shim just build）";

export type Check = {
  /** 項目の種類。`plugin`・`mcp_server`・`dev`・`path`・`binary`（開発中だけ）・`service`・`daemon_version`・`liaison`・`socket`・`parser`・`transcripts`・`mcp`・`web`・`repos`・`profiles`・`memory`・`gh`・`rules`。 */
  kind: string;
  /** 1 行に出す名前。 */
  label: string;
  ok: boolean;
  /** 結果の説明。 */
  detail: string;
  /** 要対応のときの直し方（1 行）。 */
  fix?: string;
};

export type RunResult = { code: number; stdout: string; stderr: string };

/** コマンドの動かし方。`input` は標準入力に渡す（なければ閉じる）。`timeoutMs` を過ぎたら止める。`signal` が止まったら、子も含めて止める（SIGTERM、終わらなければ SIGKILL）。 */
export type RunOptions = { input?: string; timeoutMs?: number; signal?: AbortSignal };

/** 要対応の説明と直し方。 */
export type Problem = { detail: string; fix: string };

/**
 * 開発中のフラグ（`DEN_DEV=1`）と、den のリポジトリ（`DEN_REPO_DIR`。`~` を展開した絶対パス）。リポジトリは開発中だけ読む。
 * `problems` は、`DEN_DEV` が 1 でない値、開発中なのに `DEN_REPO_DIR` がない、絶対パスでない。
 */
export type DevEnv = { dev: boolean; repoDir?: string; problems: Problem[] };

export function devEnv(env: Record<string, string | undefined>, home: string): DevEnv {
  const raw = env.DEN_DEV;
  const dev = raw === "1";
  const problems: Problem[] = [];
  if (raw && !dev) problems.push({ detail: `DEN_DEV=${raw} は開発中のフラグになりません`, fix: "DEN_DEV は 1 で付ける（開発中でなければ取り除く）" });
  if (!dev) return { dev, problems };
  const dir = env.DEN_REPO_DIR?.trim();
  if (!dir) {
    problems.push({ detail: "DEN_DEV=1 ですが DEN_REPO_DIR がありません", fix: "DEN_REPO_DIR に den のリポジトリを書く（例: DEN_REPO_DIR=~/projects/den）" });
    return { dev, problems };
  }
  const expanded = dir === "~" ? home : dir.startsWith("~/") ? join(home, dir.slice(2)) : dir;
  if (!isAbsolute(expanded)) {
    problems.push({ detail: `DEN_REPO_DIR（${dir}）が絶対パスではありません`, fix: "DEN_REPO_DIR に den のリポジトリを / か ~/ で始まるパスで書く" });
    return { dev, problems };
  }
  return { dev, repoDir: expanded, problems };
}

export type DoctorOptions = {
  home: string;
  /** den のリポジトリ（開発中の `DEN_REPO_DIR`。`dist/den`・`plugin/`・`.env` のある場所）。なければ undefined。 */
  repoDir?: string;
  /** 開発中（`DEN_DEV=1`）。開発用の確かめ（`binary`、プラグインと main の比べ）はこのときだけ行う。 */
  dev?: boolean;
  /** 開発中のフラグの問題（`devEnv` の `problems` と、リポジトリの `.env` を読めないなど）。`dev` の項目で知らせる。 */
  devProblems?: Problem[];
  /** PATH からコマンドを探す。見つからなければ null。 */
  which: (command: string) => string | null;
  /** 動いている den の実行ファイル。 */
  self: string;
  /** den の設定ファイル `repos.json`（`DEN_REPOS`）。 */
  reposFile: string;
  /** HTTP サーバーのホスト（`DEN_WEB_HOST`。サービスと同じく `den.env` だけから読む）。空なら den serve と同じく開発機の Tailscale の DNS 名を使う。 */
  webHost?: string;
  /** `.mcp.json` のコマンドの `${VAR}` の展開に使う環境変数。`HOME` は `home` を使う。 */
  env?: Record<string, string | undefined>;
  /** `DEN_WEB_PORT`（`den.env` から読む）。決め方は den serve と同じ。 */
  webPort?: string;
  /** `DEN_BIND`（`den.env` から読む）。なければ den serve と同じ 127.0.0.1。 */
  bind?: string;
  /** 外のコマンドを動かす。`args[0]` がコマンド。 */
  run: (args: string[], cwd?: string, options?: RunOptions) => Promise<RunResult>;
  /** Unix ソケットの `GET <path>`。応答の JSON を返す。届かなければ投げる。 */
  socket: (path: string) => Promise<unknown>;
  /** HTTP の `GET <url>`（tailscale serve の向き先の `/health`）。応答の JSON を返す。届かなければ投げる。 */
  http: (url: string) => Promise<unknown>;
  /** 利用者の設定のディレクトリ（コマンドフィルターの `filter.md`・`filter.toml` と `den.env`）。なければ `~/.config/den`。 */
  configDir?: string;
  /** サービスの定義。なければ `~/.config/systemd/user/den.service`。 */
  serviceFile?: string;
  /** `den.env` があるのに読めないときの理由。 */
  denEnvError?: string;
  /** `den.env` の内容（なければ空）。`export` の付いた行を見る。 */
  denEnvText?: string;
  /** 開発中だけ、リポジトリの `.env` の内容。den serve の値が `den.env` にコピーしてあるか、食い違っていないかを見る。 */
  repoEnvText?: string;
  /** loginctl の Linger を確かめるユーザの名前。なければ確かめない。 */
  user?: string;
};

type Daemon = { commit: string | null; merged: string[]; liaison: string | null; webOrigin: string | null } | { error: string };

/** すべての項目を確かめる。 */
export async function doctor(options: DoctorOptions): Promise<Check[]> {
  const { repos, skipped = [], reposError } = await readRepos(options);
  const profiles = profileDirs(options.home, repos);
  const daemon = await readDaemon(options);
  const binary = await readBinary(options);

  const checks: Check[] = [];
  for (const profile of profiles) checks.push(...(await pluginChecks(options, profile)));
  checks.push(await devCheck(options));
  checks.push(await pathCheck(options));
  if (options.dev) checks.push(await binaryCheck(options, binary));
  checks.push(await serviceCheck(options));
  // マイグレーションが止まった den は人格を起こさないので、den に問う項目は確かめられない。ソケットの項目（プロンプトを出す）を先に直す
  const halted = await isHalted(options);
  const blocked = (check: Check, where: "上" | "下"): Check =>
    halted && !check.ok ? { ...check, detail: "den のマイグレーションが止まっているのでチェックできません", fix: `${where}の Unix ソケットのチェックを先に直す` } : check;
  checks.push(blocked(daemonVersionCheck(options, binary, daemon), "下"));
  checks.push(blocked(liaisonCheck(daemon), "下"));
  checks.push(await socketCheck(options));
  checks.push(blocked(await parserCheck(options), "上"));
  checks.push(blocked(await transcriptsCheck(options), "上"));
  checks.push(blocked(await mcpCheck(options, binary), "上"));
  checks.push(blocked(await webCheck(options, daemon), "上"));
  checks.push(...(await repoChecks(options, repos, skipped, reposError)));
  if (!reposError) checks.push(await memoryCheck(options, repos));
  checks.push(await ghCheck(options));
  checks.push(await rulesCheck(options));
  return checks;
}

/**
 * コマンドフィルター。カスタムフィルターのファイルが読めない、知らない鍵とタグ、`:id` の重複、例の一覧の読めない見出し、例が合わない（標準フィルターの例の一覧とカスタムフィルターの例の一覧）を要対応にする。
 * カスタムフィルターの例の一覧があってルールのファイルがないときも要対応。
 * 標準フィルターのオン・オフ（`command.switch`）で off にした、標準フィルターにない `:id` があるときも要対応にし、その行を消すよう案内する。
 */
async function rulesCheck(options: DoctorOptions): Promise<Check> {
  const dir = options.configDir ?? join(options.home, ".config/den");
  const label = "コマンドフィルター";
  const { set, userExamples, userToml } = await readRuleSet(dir);
  // OFF の一覧の問題は、build し直すのではなく command.switch か例の一覧の extends を直す
  const offPath = tilde(switchPath(dir, "command"), options.home);
  const examplesPath = tilde(filterPath(dir, "examples"), options.home);
  const offProblems = set.problems.filter((problem) => problem.kind !== undefined);
  const problems = set.problems.filter((problem) => problem.kind === undefined).map(ruleProblemText);
  if (userExamples !== null && userToml === null) problems.push(`${examplesPath} から作った ${FILTER_FILES.rules} がありません`);
  const reports = checkAll(set, userExamples);
  for (const report of reports) {
    if (report.problems.length) problems.push(`${report.list}のフィルター定義: ${exampleProblemText(report.problems)}`);
    if (report.failures.length) problems.push(`${report.list}の例の検証エラー ${report.failures.length} 件（${report.failures.slice(0, 3).map((failure) => `:${failure.id} の ${failure.line} 行目`).join("、")}${report.failures.length > 3 ? " ほか" : ""}）`);
  }
  const fixes: string[] = [];
  if (problems.length) fixes.push(userToml === null && userExamples !== null ? "den filter build --user" : "den filter --check で検証し、フィルター定義を直して den filter build --user");
  for (const problem of offProblems) {
    problems.push(ruleProblemText(problem));
    if (problem.kind === "off-file") fixes.push(`${offPath} を読めるようにする（要らなければ消す）`);
    else if (problem.kind === "off-extends") fixes.push(`${examplesPath} で :${problem.id} の見出しを :${problem.parent} の下から外して den filter build --user するか、${offPath} から :${problem.parent} の行を消す`);
  }
  // OFF の一覧の :id が標準フィルターにない（den の更新でなくなった、書き違えた）
  const unknownOff = unknownOffText(set, offPath);
  if (unknownOff !== null) {
    problems.push(`${FILTER_NAMES.bundled}: ${unknownOff}`);
    fixes.push(`${offPath} から ${set.unknownOff.map((id) => `:${id}`).join("、")} の行を消す（den filter で今の${FILTER_NAMES.bundled}の :id を見られる）`);
  }
  if (problems.length) return { kind: "rules", label, ok: false, detail: problems.join("; "), fix: fixes.join("。") };
  const examples = reports.reduce((sum, report) => sum + report.count, 0);
  return { kind: "rules", label, ok: true, detail: `${filterCountText(set)}。例 ${examples} 件がすべて合う` };
}

/** 人が読む形。1 項目 1 行、要対応の行の下に直し方、最後に要対応の数。 */
export function formatChecks(checks: Check[]): string {
  const lines: string[] = [];
  for (const check of checks) {
    lines.push(`${check.ok ? "ok    " : "要対応"}  ${check.label}: ${check.detail}`);
    if (!check.ok && check.fix) lines.push(`        → ${check.fix}`);
  }
  const problems = checks.filter((check) => !check.ok).length;
  lines.push(problems ? `要対応 ${problems} 件` : "すべて ok");
  return lines.join("\n");
}

/** `--json` の形。 */
export function checksJson(checks: Check[]): string {
  return JSON.stringify({ problems: checks.filter((check) => !check.ok).length, checks }, null, 2);
}

/** 確かめるプロファイル。既定の `~/.claude` と、repos.json のプロファイルの `~/.claude-<名前>`。 */
export function profileDirs(home: string, repos: Repo[]): string[] {
  const groups = [...new Set(repos.map((repo) => repo.group).filter((group): group is string => group !== null))].sort();
  return [join(home, ".claude"), ...groups.map((group) => join(home, `.claude-${group}`))];
}

/** repos.json を den と同じ読み方で読む。読めなければ、要対応の説明と直し方。 */
async function readRepos(options: DoctorOptions): Promise<{ repos: Repo[]; skipped?: SkippedEntry[]; reposError: { detail: string; fix: string } | null }> {
  const file = tilde(options.reposFile, options.home);
  const result = await readReposFile(options.reposFile, options.home);
  if (result.kind === "ok") return { repos: result.repos, skipped: result.skipped, reposError: null };
  if (result.kind === "missing") return { repos: [], reposError: { detail: `${file} がありません`, fix: ADD_REPOS } };
  if (result.kind === "invalid") return { repos: [], reposError: { detail: `${file} を JSON の一覧として読めません（${result.message}）`, fix: `${file} を {"repos": [...]} のスキーマに直す` } };
  return { repos: [], reposError: { detail: `${file} を読めません（${result.message}）`, fix: `${file} の権限を確かめる` } };
}

const ADD_REPOS = "den repos add <owner/repo> <ディレクトリ> か den repos scan <ディレクトリ> で足す";

async function readText(path: string): Promise<string | null> {
  try {
    return await Bun.file(path).text();
  } catch {
    return null;
  }
}

/** JSON のファイルを読む。ないときは undefined、読めないときは null。 */
async function readJson(path: string): Promise<unknown> {
  const text = await readText(path);
  if (text === null) return undefined;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return null;
  }
}

async function exists(path: string): Promise<boolean> {
  return stat(path).then(() => true, () => false);
}

function firstLine(text: string): string {
  return text.trim().split("\n")[0] ?? "";
}

/** そのプロファイルで `claude` を打つときの頭。既定のプロファイルには CLAUDE_CONFIG_DIR を渡さない（渡すと ~/.claude.json ではなく ~/.claude/.claude.json を読む）。 */
function claudeCommand(options: DoctorOptions, profile: string): string {
  return profile === join(options.home, ".claude") ? "env -u CLAUDE_CONFIG_DIR claude" : `CLAUDE_CONFIG_DIR=${tilde(profile, options.home)} claude`;
}

type PluginEntry = { scope: string; projectPath?: string; installPath?: string; sha?: string };

function pluginEntries(data: unknown): PluginEntry[] {
  const plugins = (data as { plugins?: Record<string, unknown> } | null)?.plugins;
  const raw = plugins?.[PLUGIN];
  const rows = Array.isArray(raw) ? raw : raw && typeof raw === "object" ? [raw] : [];
  return rows.flatMap((row) => {
    if (!row || typeof row !== "object") return [];
    const { scope, projectPath, installPath, gitCommitSha } = row as Record<string, unknown>;
    return [{
      scope: typeof scope === "string" ? scope : "user",
      projectPath: typeof projectPath === "string" ? projectPath : undefined,
      installPath: typeof installPath === "string" && installPath ? installPath : undefined,
      sha: typeof gitCommitSha === "string" && gitCommitSha ? gitCommitSha : undefined,
    }];
  });
}

/**
 * `.mcp.json` の `${VAR}` と `${VAR:-既定}` を展開する（Claude Code と同じ）。`HOME` は `options.home`、`CLAUDE_PLUGIN_ROOT` はプラグインの置き場。
 * 値のない変数があれば、その名前を返す。
 */
function expandVars(text: string, vars: Record<string, string | undefined>): { value: string } | { missing: string } {
  let missing: string | null = null;
  const value = text.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)(?::-([^}]*))?\}/g, (_, name: string, fallback: string | undefined) => {
    const found = vars[name];
    if (found !== undefined && found !== "") return found;
    if (fallback !== undefined) return fallback;
    missing ??= name;
    return "";
  });
  return missing === null ? { value } : { missing };
}

/** 1. プラグインの MCP サーバー。入れてある den@den の `.mcp.json` の `den` のコマンドを展開し、実行できるか。 */
async function mcpServerCheck(options: DoctorOptions, entry: PluginEntry, label: string, fix: string): Promise<Check> {
  const fail = (detail: string, how = fix): Check => ({ kind: "mcp_server", label, ok: false, detail, fix: how });
  if (!entry.installPath) return fail("installPath がありません");
  const file = join(entry.installPath, ".mcp.json");
  const data = await readJson(file);
  if (data === undefined || data === null) return fail(`${tilde(file, options.home)} を${data === undefined ? "読めません（.mcp.json のない古いバージョン）" : "解釈できません"}`);
  const server = (data as { mcpServers?: Record<string, { command?: unknown }> }).mcpServers?.den;
  if (typeof server?.command !== "string" || !server.command) return fail(`${tilde(file, options.home)} に MCP サーバー den のコマンドがありません`);
  const expanded = expandVars(server.command, { ...options.env, HOME: options.home, CLAUDE_PLUGIN_ROOT: entry.installPath });
  if ("missing" in expanded) return fail(`コマンド ${server.command} の ${expanded.missing} に値がありません`);
  const command = expanded.value;
  // 名前だけのコマンドは、Claude Code と同じく PATH から探す
  if (!command.includes("/")) {
    const found = options.which(command);
    if (found && (await isExecutable(found))) return { kind: "mcp_server", label, ok: true, detail: `${command}（${tilde(found, options.home)}）を実行できる` };
    return fail(`${command} が PATH にありません`, command === DEN ? PUT_ON_PATH : `プラグインの .mcp.json のコマンドを ${DEN} に向ける`);
  }
  if (await isExecutable(command)) return { kind: "mcp_server", label, ok: true, detail: `${tilde(command, options.home)} を実行できる` };
  return fail(`${tilde(command, options.home)} を実行できません（${server.command}）`);
}

async function isExecutable(path: string): Promise<boolean> {
  if (!(await isFile(path))) return false;
  return access(path, constants.X_OK).then(() => true, () => false);
}

/** 1. プラグインのバージョン。入れてある den@den ごとに、main の `plugin/` と同じかを見る。 */
async function pluginChecks(options: DoctorOptions, profile: string): Promise<Check[]> {
  const where = tilde(profile, options.home);
  const file = join(profile, "plugins/installed_plugins.json");
  const claude = claudeCommand(options, profile);
  const update = `${claude} plugin marketplace update den && ${claude} plugin update den@den`;
  const data = await readJson(file);
  if (data === undefined || data === null) {
    return [{
      kind: "plugin",
      label: `プラグインのバージョン（${where}）`,
      ok: false,
      detail: `${tilde(file, options.home)} を${data === undefined ? "読めません" : "解釈できません"}`,
      fix: `${claude} plugin install den@den`,
    }];
  }
  const entries = pluginEntries(data);
  if (!entries.length) {
    return [{ kind: "plugin", label: `プラグインのバージョン（${where}）`, ok: false, detail: `${PLUGIN} が入っていません`, fix: `${claude} plugin install den@den` }];
  }
  const checks: Check[] = [];
  for (const entry of entries) {
    const scope = entry.scope === "project" && entry.projectPath ? `project ${tilde(entry.projectPath, options.home)}` : entry.scope;
    const label = `プラグインのバージョン（${where}、${scope}）`;
    const fix = entry.scope === "user" ? update : `cd ${entry.projectPath ? tilde(entry.projectPath, options.home) : "<プロジェクト>"} && ${claude} plugin marketplace update den && ${claude} plugin update den@den --scope ${entry.scope}`;
    checks.push(await versionCheck(options, entry, label, fix, update));
    checks.push(await mcpServerCheck(options, entry, `MCP サーバー（${where}、${scope}）`, fix));
  }
  return checks;
}

/** 入れてある den@den の 1 つが、main の `plugin/` と同じか。比べるのは開発中（`DEN_DEV=1`）で den のリポジトリ（`DEN_REPO_DIR`）があるときだけ。 */
async function versionCheck(options: DoctorOptions, entry: PluginEntry, label: string, fix: string, update: string): Promise<Check> {
  if (!entry.sha) return { kind: "plugin", label, ok: false, detail: "gitCommitSha がありません", fix };
  const short = entry.sha.slice(0, 7);
  const repoDir = options.repoDir;
  if (!options.dev || !repoDir) return { kind: "plugin", label, ok: true, detail: `${short} が入っている（main と比べるのは開発中だけ）` };
  const diff = await options.run(["git", "diff", "--quiet", entry.sha, "origin/main", "--", "plugin/"], repoDir);
  if (diff.code === 0) return { kind: "plugin", label, ok: true, detail: `${short} は main の plugin/ と同じ` };
  if (diff.code === 1) return { kind: "plugin", label, ok: false, detail: `${short} は main の plugin/ と違います`, fix };
  return {
    kind: "plugin",
    label,
    ok: false,
    detail: `${short} と main を比べられません（${firstLine(diff.stderr) || `git の終了コード ${diff.code}`}）`,
    fix: `git -C ${tilde(repoDir, options.home)} fetch のあと、もう一度 den doctor。直らなければ ${update}`,
  };
}

type Binary = { path: string; commit: string } | { error: string };

/** PATH の den と、その `--version` のバージョン。 */
async function readBinary(options: DoctorOptions): Promise<Binary> {
  const path = options.which(DEN);
  if (!path) return { error: "PATH に den がありません" };
  const result = await options.run([path, "--version"]).catch((error: unknown) => ({ code: -1, stdout: "", stderr: String(error) }));
  if (result.code !== 0) return { error: `${DEN} --version が失敗しました（${firstLine(result.stderr) || `終了コード ${result.code}`}）` };
  try {
    const commit = (JSON.parse(result.stdout) as { commit?: unknown }).commit;
    if (typeof commit === "string" && commit) return { path, commit };
  } catch {
    // 下で同じ扱い
  }
  return { error: `${DEN} --version の出力を読めません` };
}

/** 2. 開発中のフラグ。`DEN_DEV` と `DEN_REPO_DIR` の問題、リポジトリがディレクトリでない、リポジトリの `.env` を読めないときは要対応。 */
async function devCheck(options: DoctorOptions): Promise<Check> {
  const label = "開発中のフラグ";
  const problems = [...(options.devProblems ?? [])];
  if (options.dev && options.repoDir && !(await isDir(options.repoDir))) {
    problems.unshift({ detail: `DEN_REPO_DIR（${tilde(options.repoDir, options.home)}）がディレクトリではありません`, fix: "DEN_REPO_DIR に den のリポジトリを書く" });
  }
  if (problems.length) return { kind: "dev", label, ok: false, detail: problems.map((p) => p.detail).join("; "), fix: problems.map((p) => p.fix).join("。") };
  if (!options.dev) return { kind: "dev", label, ok: true, detail: "開発中ではない（開発用のチェックはしない）" };
  return { kind: "dev", label, ok: true, detail: `開発中（DEN_REPO_DIR は ${tilde(options.repoDir ?? "", options.home)}）` };
}

/** 2. PATH に den があり、動いている den と同じものか。マージ権のフックと MCP のエンドポイントは PATH の den を呼ぶ。 */
async function pathCheck(options: DoctorOptions): Promise<Check> {
  const label = "PATH の den";
  const path = options.which(DEN);
  if (!path) return { kind: "path", label, ok: false, detail: "PATH に den がありません（マージ権のフックと MCP のエンドポイントが動きません）", fix: PUT_ON_PATH };
  // 開発中は、PATH の den が den のリポジトリの dist/den（へのリンク）か
  if (options.dev && options.repoDir) {
    const dist = join(options.repoDir, "dist/den");
    if (!(await isFile(dist))) return { kind: "path", label, ok: false, detail: `${tilde(dist, options.home)} がありません`, fix: `${tilde(options.repoDir, options.home)} で、${JUST_BUILD}` };
    if (!(await sameFile(path, dist))) {
      return {
        kind: "path",
        label,
        ok: false,
        detail: `${tilde(path, options.home)} は ${tilde(dist, options.home)} と違います`,
        fix: `ln -sf ${tilde(dist, options.home)} ${tilde(path, options.home)}`,
      };
    }
  }
  if (await sameFile(path, options.self)) return { kind: "path", label, ok: true, detail: `${tilde(path, options.home)} は動いている den と同じ` };
  return {
    kind: "path",
    label,
    ok: false,
    detail: `${tilde(path, options.home)} は、動いている den（${tilde(options.self, options.home)}）と違います`,
    fix: "PATH の den で den doctor を実行し直すか、PATH の den を置き換える（開発中は dist/den へのシンボリックリンクにする）",
  };
}

/**
 * 2. 開発中（`DEN_DEV=1`）だけ。PATH の den が、den のリポジトリ（`DEN_REPO_DIR`）の今の HEAD からビルドされ、main より古くないか。
 * `DEN_REPO_DIR` がなければ要対応。
 */
async function binaryCheck(options: DoctorOptions, binary: Binary): Promise<Check> {
  const label = "den のビルド";
  const repoDir = options.repoDir;
  if (!repoDir) return { kind: "binary", label, ok: false, detail: "DEN_REPO_DIR がないのでチェックできません", fix: "上の開発中のフラグのチェックを先に直す" };
  const repo = tilde(repoDir, options.home);
  const fix = `${repo} で、${JUST_BUILD}`;
  if ("error" in binary) return { kind: "binary", label, ok: false, detail: binary.error, fix: "上の PATH の den のチェックを先に直す" };
  if (binary.commit === "dev") return { kind: "binary", label, ok: false, detail: "バージョンの番号なしでビルドされています（dev）", fix };
  if (binary.commit.endsWith("-dirty")) return { kind: "binary", label, ok: false, detail: `変更があるままビルドされています（${binary.commit}）`, fix: `変更を commit してから ${fix}` };
  const head = await options.run(["git", "rev-parse", "HEAD"], repoDir);
  const sha = head.stdout.trim();
  if (head.code !== 0 || !sha) return { kind: "binary", label, ok: false, detail: `HEAD を読めません（${firstLine(head.stderr)}）`, fix: `${repo} が git のリポジトリか確かめる` };
  if (!sha.startsWith(binary.commit)) return { kind: "binary", label, ok: false, detail: `${binary.commit} は HEAD（${sha.slice(0, 7)}）と違います`, fix };
  const behind = await options.run(["git", "merge-base", "--is-ancestor", "origin/main", sha], repoDir);
  if (behind.code === 0) return { kind: "binary", label, ok: true, detail: `${binary.commit} は HEAD と同じで、main より古くない` };
  if (behind.code === 1) return { kind: "binary", label, ok: false, detail: `${binary.commit} は main より古い`, fix: `git -C ${repo} pull のあと ${fix}` };
  return {
    kind: "binary",
    label,
    ok: false,
    detail: `${binary.commit} と main を比べられません（${firstLine(behind.stderr) || `git の終了コード ${behind.code}`}）`,
    fix: `git -C ${repo} fetch のあと、もう一度 den doctor`,
  };
}

/**
 * 2. 常駐のサービスの定義（`~/.config/systemd/user/den.service`）が、`den service install` の書くものと同じか。
 * 違うとき、`den.env` を読めないときは要対応。定義がなければ ok（常駐させていない）。
 */
async function serviceCheck(options: DoctorOptions): Promise<Check> {
  const label = "サービスの定義";
  const configDir = options.configDir ?? join(options.home, ".config/den");
  const file = options.serviceFile ?? serviceFile(options.home);
  const where = tilde(file, options.home);
  const env = tilde(denEnvFile(configDir), options.home);
  const install = `den service install のあと systemctl --user restart ${SERVICE}`;
  const problems: Problem[] = [];
  // 定義
  const text = await readText(file);
  let summary: string;
  if (text === null) {
    summary = `${where} はない（常駐させるなら den service install）`;
  } else {
    if (text !== serviceUnit({ home: options.home, configDir })) problems.push({ detail: `${where} が den service install の書く定義と違います`, fix: install });
    summary = `${where} は PATH の den を起動する`;
    // ログアウトで止まらないか（定義があるときだけ）
    const user = options.user;
    if (user && (await lingerOf((args) => options.run(args), user)) === false) problems.push({ detail: LINGER_DETAIL, fix: lingerFix(user) });
  }
  // den.env
  if (options.denEnvError) problems.push({ detail: `${env} を読めません（${options.denEnvError}）`, fix: `${env} の権限を確かめる` });
  const denText = options.denEnvText ?? "";
  const exported = exportedEnv(denText);
  if (exported.length) problems.push({ detail: `${env} の ${exported.join(", ")} に export が付いています（systemd は読みません）`, fix: `${env} の行頭の export を取り除き、${fixCommands(options).restart}` });
  if (options.dev && options.repoDir && options.repoEnvText) {
    const repoEnv = tilde(join(options.repoDir, ".env"), options.home);
    const unmoved = unmovedEnv(denText, options.repoEnvText);
    if (unmoved.length) {
      problems.push({ detail: `${repoEnv} の ${unmoved.join(", ")} が ${env} にありません（den serve は ${env} だけを読みます）`, fix: `${repoEnv} の ${unmoved.join(", ")} を ${env} にコピーし、${fixCommands(options).restart}` });
    }
    const differing = differingEnv(denText, options.repoEnvText);
    if (differing.length) {
      problems.push({ detail: `${repoEnv} と ${env} で ${differing.join(", ")} の値が違います（den serve は ${env} を読みます）`, fix: `${repoEnv} と ${env} の ${differing.join(", ")} をそろえる` });
    }
  }
  if (problems.length) return { kind: "service", label, ok: false, detail: problems.map((p) => p.detail).join("; "), fix: problems.map((p) => p.fix).join("。") };
  return { kind: "service", label, ok: true, detail: summary };
}

/**
 * 直し方に出すコマンド。開発中は just、ほかは systemctl と journalctl。
 * `restart` は den を起動し直す（開発中は Unix ソケットから）、`serviceRestart` はサービスごと起動し直す、`logs` はログを見る、`rebuild` は den を新しくして起動し直す。
 */
function fixCommands(options: DoctorOptions): { restart: string; serviceRestart: string; logs: string; rebuild: string } {
  if (options.dev) return { restart: "just restart", serviceRestart: "just service-restart", logs: "just service-logs", rebuild: `${JUST_BUILD}のあとに just restart` };
  const restart = `systemctl --user restart ${SERVICE}`;
  return { restart, serviceRestart: restart, logs: `journalctl --user -u ${SERVICE} -n 50 --no-pager`, rebuild: `den の実行ファイルを置き直して ${restart}` };
}

async function readDaemon(options: DoctorOptions): Promise<Daemon> {
  try {
    const data = (await options.socket("/personas")) as { daemon?: { build?: { commit?: unknown }; liaison?: unknown; web_origin?: unknown }; personas?: unknown };
    const commit = typeof data?.daemon?.build?.commit === "string" ? data.daemon.build.commit : null;
    const personas = Array.isArray(data?.personas) ? (data.personas as Array<Record<string, unknown>>) : [];
    // 再起動で外れるのは「すべて」だけ（「イシュー」は den.db から戻る）
    const merged = personas.filter((p) => (p.merge as { mode?: unknown } | undefined)?.mode === "all").map((p) => String(p.id));
    const liaison = typeof data?.daemon?.liaison === "string" ? data.daemon.liaison : null;
    const webOrigin = typeof data?.daemon?.web_origin === "string" ? data.daemon.web_origin : null;
    return { commit, merged, liaison, webOrigin };
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) };
  }
}

/** 3. 動いているデーモンのバージョンが PATH の den と同じか。 */
function daemonVersionCheck(options: DoctorOptions, binary: Binary, daemon: Daemon): Check {
  const { restart } = fixCommands(options);
  const label = "デーモンのバージョン";
  if ("error" in daemon) return { kind: "daemon_version", label, ok: false, detail: "den に接続できないのでチェックできません", fix: "下の Unix ソケットのチェックを先に直す" };
  if ("error" in binary) return { kind: "daemon_version", label, ok: false, detail: `PATH の den のバージョンがないので比べられません（${binary.error}）`, fix: "上の PATH の den のチェックを先に直す" };
  if (daemon.commit === binary.commit) return { kind: "daemon_version", label, ok: true, detail: `${daemon.commit} は PATH の den と同じ` };
  return {
    kind: "daemon_version",
    label,
    ok: false,
    detail: `動いているのは ${daemon.commit ?? "不明"}、PATH の den は ${binary.commit}`,
    fix: daemon.merged.length
      ? `「すべて」のマージ権の付いた人格（${daemon.merged.join(", ")}）を確かめてから ${restart}（再起動で「すべて」は取り消される）`
      : restart,
  };
}

/** 連絡係（den が起動しておく Claude のセッション）が動いているか。 */
function liaisonCheck(daemon: Daemon): Check {
  const label = "連絡係";
  if ("error" in daemon) return { kind: "liaison", label, ok: false, detail: "den に接続できないのでチェックできません", fix: "下の Unix ソケットのチェックを先に直す" };
  if (daemon.liaison === "running") return { kind: "liaison", label, ok: true, detail: "動いています" };
  if (daemon.liaison === "starting") return { kind: "liaison", label, ok: true, detail: "den を起動したばかりで、まだチェックしていません（見回りでチェックします）" };
  if (daemon.liaison === null) return { kind: "liaison", label, ok: true, detail: "この den は連絡係を持ちません（DEN_LIAISON=false か、古いバージョン）" };
  return {
    kind: "liaison",
    label,
    ok: false,
    detail: "止まっています（den が見回りで再起動します。続くなら起動できていません）",
    fix: "den のログの liaison: の行と ~/.local/state/den/logs/liaison.log を見る",
  };
}

/** den がマイグレーションで止まっているか（Unix ソケットの `GET /health` の `halted`）。届かなければ false。 */
async function isHalted(options: DoctorOptions): Promise<boolean> {
  const data = (await options.socket("/health").catch(() => null)) as { halted?: unknown } | null;
  return typeof data?.halted === "string";
}

/** 4. Unix ソケットが応答するか。 */
async function socketCheck(options: DoctorOptions): Promise<Check> {
  const label = "Unix ソケット";
  try {
    const data = (await options.socket("/health")) as { ok?: unknown; halted?: unknown };
    // マイグレーションが止まった den は、人格を起こさずにプロンプトを返す
    if (data?.ok === true && typeof data.halted === "string") return { kind: "socket", label, ok: false, detail: "den のマイグレーションが止まっています（人格を起こしていません）", fix: data.halted };
    if (data?.ok === true) return { kind: "socket", label, ok: true, detail: "レスポンスを返す" };
    return { kind: "socket", label, ok: false, detail: "レスポンスが { ok: true } ではありません", fix: `${fixCommands(options).logs} でデーモンのログを見る` };
  } catch (error) {
    const { logs, serviceRestart } = fixCommands(options);
    return { kind: "socket", label, ok: false, detail: `レスポンスを返しません（${error instanceof Error ? error.message : String(error)}）`, fix: `${logs} でログを見て、止まっていれば ${serviceRestart}` };
  }
}

/** 4. den のトランスクリプトの解析（Worker）が動いているか。`GET /health` の `parser` で見る。 */
async function parserCheck(options: DoctorOptions): Promise<Check> {
  const label = "解析";
  try {
    const data = (await options.socket("/health")) as { parser?: { ok?: unknown; error?: unknown; since?: unknown } };
    const parser = data?.parser;
    if (parser?.ok === true) return { kind: "parser", label, ok: true, detail: "動いている" };
    if (parser?.ok === false) {
      const since = typeof parser.since === "number" ? `${new Date(parser.since).toISOString()} から` : "";
      return { kind: "parser", label, ok: false, detail: `${since}動いていません（${String(parser.error)}）`, fix: `${fixCommands(options).logs} でログを見て、${fixCommands(options).rebuild}` };
    }
    return { kind: "parser", label, ok: false, detail: "den が解析の状態を返しません", fix: fixCommands(options).rebuild };
  } catch {
    return { kind: "parser", label, ok: false, detail: "den に接続できないのでチェックできません", fix: "上の Unix ソケットのチェックを先に直す" };
  }
}

/** 4. 見回りでトランスクリプトを読めていない人格がいないか。`GET /health` の `transcripts` で見る。読めないとマージのフックがレビューを確かめられない。 */
async function transcriptsCheck(options: DoctorOptions): Promise<Check> {
  const label = "トランスクリプト";
  try {
    const data = (await options.socket("/health")) as { transcripts?: unknown };
    const rows = data?.transcripts;
    if (!Array.isArray(rows)) return { kind: "transcripts", label, ok: false, detail: "den が読み込みの状態を返しません", fix: fixCommands(options).rebuild };
    if (rows.length === 0) return { kind: "transcripts", label, ok: true, detail: "すべての人格で読み込めている" };
    const text = rows.map((row: { persona?: unknown; error?: unknown; since?: unknown }) => {
      const since = typeof row.since === "number" ? `（${new Date(row.since).toISOString()} から）` : "";
      return `${String(row.persona)}: ${String(row.error)}${since}`;
    });
    return { kind: "transcripts", label, ok: false, detail: `読み込めない人格があります。${text.join("、")}`, fix: `${fixCommands(options).logs} でログを見て、理由を取り除く（例えばディスクの空きを作る）` };
  } catch {
    return { kind: "transcripts", label, ok: false, detail: "den に接続できないのでチェックできません", fix: "上の Unix ソケットのチェックを先に直す" };
  }
}

/** `den mcp` に送るメッセージ。初期化して、ツールの一覧を問う。 */
const MCP_PROBE = [
  { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "den-doctor", version: "0" } } },
  { jsonrpc: "2.0", method: "notifications/initialized" },
  { jsonrpc: "2.0", id: 2, method: "tools/list" },
].map((message) => JSON.stringify(message)).join("\n");

/** 4. プラグインの MCP サーバー（PATH の `den mcp`）が den に届き、ツールの一覧を返すか。 */
async function mcpCheck(options: DoctorOptions, binary: Binary): Promise<Check> {
  const label = "MCP のエンドポイント";
  if ("error" in binary) return { kind: "mcp", label, ok: false, detail: `PATH の den が動かないのでチェックできません（${binary.error}）`, fix: "上の PATH の den のチェックを先に直す" };
  const fail = (detail: string, fix = fixCommands(options).rebuild): Check => ({ kind: "mcp", label, ok: false, detail, fix });
  const result = await options
    .run([binary.path, "mcp"], undefined, { input: `${MCP_PROBE}\n`, timeoutMs: TIMEOUT_MS })
    .catch((error: unknown) => ({ code: -1, stdout: "", stderr: String(error) }));
  if (result.code !== 0) return fail(`${DEN} mcp が失敗しました（${firstLine(result.stderr) || `終了コード ${result.code}`}）`);
  let reply: { result?: { tools?: unknown }; error?: { code?: unknown; message?: unknown } } | undefined;
  for (const line of result.stdout.split("\n")) {
    try {
      const message = JSON.parse(line) as { id?: unknown };
      if (message?.id === 2) reply = message as typeof reply;
    } catch {
      // 読めない行は飛ばす
    }
  }
  if (!reply) return fail(`${DEN} mcp が tools/list にレスポンスを返しません`);
  if (reply.error) {
    const unreachable = reply.error.code === UNREACHABLE_CODE;
    return fail(`tools/list が失敗しました（${String(reply.error.message)}）`, unreachable ? "上の Unix ソケットのチェックを先に直す" : undefined);
  }
  const tools = Array.isArray(reply.result?.tools) ? reply.result.tools.length : 0;
  if (!tools) return fail("tools/list がツールを返しません");
  return { kind: "mcp", label, ok: true, detail: `${DEN} mcp から den に接続できる（ツール ${tools} 個）` };
}

/**
 * 4. HTTP サーバー。ホスト（`DEN_WEB_HOST`、なければ開発機の Tailscale の DNS 名）がホスト名として読める、
 * 動いている den が同じ Origin で HTTP サーバーを開いている、開発機の `tailscale serve` が 7443 に立ち、den の HTTP サーバー（`DEN_BIND` とポート）に向き、
 * その先の `/health` に届くか。
 */
async function webCheck(options: DoctorOptions, daemon: Daemon): Promise<Check> {
  const label = "コンソールの URL";
  // den serve（サービス）が読むのは den の設定の場所の den.env
  const env = tilde(denEnvFile(options.configDir ?? join(options.home, ".config/den")), options.home);
  const written = options.webHost?.trim();
  // den serve と同じく、DEN_WEB_HOST がなければ開発機の Tailscale の DNS 名
  const host = written || (await tailscaleHost((args) => options.run(args, undefined, { timeoutMs: TIMEOUT_MS })));
  const source = written ? "DEN_WEB_HOST" : "ホストの Tailscale の名前";
  const origin = host ? siteOrigin(host) : null;
  if (host && !origin) {
    if (!written) return { kind: "web", label, ok: false, detail: `${source}をホスト名として読めません（${host}）`, fix: `${env} の DEN_WEB_HOST にホスト名を書く（例: <マシン名>.<tailnet>.ts.net）` };
    return { kind: "web", label, ok: false, detail: `DEN_WEB_HOST の値のフォーマットが違います（${host}）`, fix: `${env} の DEN_WEB_HOST にホスト名だけを書く（例: <マシン名>.<tailnet>.ts.net）` };
  }
  // 動いている den が知っている HTTP サーバー（den に届かなければ undefined、開いていなければ null）
  const running = "error" in daemon ? undefined : daemon.webOrigin;
  if (origin && running !== undefined && running !== origin) {
    return { kind: "web", label, ok: false, detail: `動いている den のコンソールの URL（${running ?? "開いていない"}）が${written ? " DEN_WEB_HOST " : source}の ${origin} と違います`, fix: fixCommands(options).restart };
  }
  const site = origin ?? running;
  if (!site) {
    const detail = running === undefined
      ? "DEN_WEB_HOST がなく、ホストの Tailscale の名前も読めず、den に接続できないのでチェックしない"
      : "DEN_WEB_HOST がなく、ホストの Tailscale の名前も読めず、動いている den も開いていないので使わない";
    return { kind: "web", label, ok: true, detail };
  }
  // den serve と同じ決め方のアドレスとポート
  const want = `${options.bind || "127.0.0.1"}:${webPort(options.webPort)}`;
  const setup = serveCommand(`http://${want}`);
  // 状態は読めても、立てるのは operator でないと Access denied になる
  const fail = (detail: string, fix = `${setup}（Access denied なら先に ${OPERATOR_COMMAND}）`): Check => ({ kind: "web", label, ok: false, detail, fix });
  const status = await options.run(["tailscale", "serve", "status", "--json"], undefined, { timeoutMs: TIMEOUT_MS }).catch((error: unknown) => ({ code: -1, stdout: "", stderr: String(error) }));
  if (status.code !== 0) {
    const detail = `ホストの tailscale serve の状態を読めません（${firstLine(status.stderr) || `終了コード ${status.code}`}）`;
    // 一般のユーザは operator でないと読めない
    if (/access denied/i.test(status.stderr)) return fail(detail, `${OPERATOR_COMMAND} のあと ${setup}`);
    return fail(detail, `ホストに Tailscale を入れてログインし、${OPERATOR_COMMAND} のあと ${setup}`);
  }
  let proxy: string | undefined;
  try {
    proxy = serveProxy(status.stdout);
  } catch {
    return fail("tailscale serve の状態を解釈できません");
  }
  if (!proxy) return fail(`${SERVE_PORT} に tailscale serve が立っていません`);
  let target: URL | null = null;
  try {
    target = new URL(proxy);
  } catch {
    // 下で違うとみなす
  }
  // URL は既定のポート（http の 80）を省くので、補って比べる
  if (!target || `${target.hostname}:${target.port || "80"}` !== want) return fail(`プロキシ先 ${proxy} が den がコンソールをリッスンするアドレスとポート（${want}）と違います`, `tailscale serve --https=${SERVE_PORT} off のあと ${setup}（Access denied なら先に ${OPERATOR_COMMAND}）`);
  const url = new URL("/health", target).href;
  const health = await options.http(url).then((data) => (data as { ok?: unknown } | null)?.ok === true, () => false);
  if (!health) return fail(`${url} に接続できません`, `${fixCommands(options).logs} でデーモンのログを見る`);
  return { kind: "web", label, ok: true, detail: `${site} の ${SERVE_PORT} → ${proxy}（/health に接続できる）` };
}

/** 5. repos.json で飛ばした項目がないか。リポジトリが clone されているか。repos.json のプロファイルのディレクトリがあるか。 */
async function repoChecks(options: DoctorOptions, repos: Repo[], skipped: SkippedEntry[], reposError: { detail: string; fix: string } | null): Promise<Check[]> {
  if (reposError) return [{ kind: "repos", label: "リポジトリ", ok: false, ...reposError }];
  const file = tilde(options.reposFile, options.home);
  const missing: Repo[] = [];
  for (const repo of repos) if (!(await exists(join(repo.path, ".git")))) missing.push(repo);
  const details: string[] = [];
  const fixes: string[] = [];
  if (skipped.length) {
    details.push(`${file} の ${skipped.length} 件を飛ばしました: ${skipped.map((entry) => `${entry.item}（${entry.reason}）`).join("、")}`);
    fixes.push(`${file} の飛ばしたエントリを直すか消す`);
  }
  if (repos.length === 0 && skipped.length === 0) {
    details.push(`${file} にリポジトリがありません`);
    fixes.push(ADD_REPOS);
  }
  if (missing.length) {
    details.push(`clone されていません: ${missing.map((repo) => repo.name).join(", ")}`);
    fixes.push(missing.map((repo) => `gh repo clone ${repo.fullName} ${tilde(repo.path, options.home)}`).join(" && "));
  }
  const repoCheck: Check = details.length
    ? { kind: "repos", label: "リポジトリ", ok: false, detail: details.join("; "), fix: fixes.join("。") }
    : { kind: "repos", label: "リポジトリ", ok: true, detail: `${repos.length} 件すべて clone 済み` };

  const groups = profileDirs(options.home, repos).slice(1);
  const absent: string[] = [];
  for (const dir of groups) if (!(await isDir(dir))) absent.push(dir);
  const profileCheck: Check = absent.length
    ? {
        kind: "profiles",
        label: "プロファイル",
        ok: false,
        detail: `ありません: ${absent.map((dir) => tilde(dir, options.home)).join(", ")}`,
        fix: absent.map((dir) => `CLAUDE_CONFIG_DIR=${tilde(dir, options.home)} claude でサインインする`).join("、"),
      }
    : { kind: "profiles", label: "プロファイル", ok: true, detail: groups.length ? `${groups.length} 件すべてある` : "既定のほかにはない" };
  return [repoCheck, profileCheck];
}

/**
 * 5. 人格のメモリの場所（`<configDir>/memory/<短縮名>/`）がリポジトリごとにあるか。まだない場所は、den が起動のときに作るので要対応にしない。
 * 置き場所かリポジトリの場所に、ディレクトリでないもの（ファイルなど）があれば、den が作れないので要対応。
 */
async function memoryCheck(options: DoctorOptions, repos: Repo[]): Promise<Check> {
  const label = "メモリの場所";
  const root = memoryRoot(options.configDir ?? join(options.home, ".config/den"));
  const where = tilde(root, options.home);
  const blocked: string[] = [];
  let present = 0;
  for (const path of [root, ...repos.map((repo) => memoryDirOf(root, repo.name))]) {
    if (await isDir(path)) {
      if (path !== root) present++;
    } else if (await exists(path)) {
      blocked.push(tilde(path, options.home));
    }
  }
  if (blocked.length) {
    return { kind: "memory", label, ok: false, detail: `ディレクトリでないものがあります: ${blocked.join(", ")}`, fix: `${blocked.join("、")} をどけて、den がメモリの場所を作れるようにする` };
  }
  if (!repos.length) return { kind: "memory", label, ok: true, detail: "リポジトリがない" };
  const rest = repos.length - present;
  return { kind: "memory", label, ok: true, detail: `${where} に ${repos.length} 件のうち ${present} 件ある${rest ? `（ほかの ${rest} 件は den が起動のときに作る）` : ""}` };
}

/** 6. `gh auth status` が通るか。 */
async function ghCheck(options: DoctorOptions): Promise<Check> {
  const label = "gh の認証";
  const result = await options.run(["gh", "auth", "status"]).catch((error: unknown) => ({ code: -1, stdout: "", stderr: String(error) }));
  if (result.code === 0) return { kind: "gh", label, ok: true, detail: "gh auth status が通る" };
  return { kind: "gh", label, ok: false, detail: `gh auth status が失敗しました（${firstLine(result.stderr || result.stdout) || `終了コード ${result.code}`}）`, fix: "gh auth login" };
}

/** 本物のコマンドを動かす。 */
export async function runCommand(args: string[], cwd?: string, options: RunOptions = {}): Promise<RunResult> {
  const stdin = options.input === undefined ? "ignore" : new Blob([options.input]);
  const { timeoutMs, signal } = options;
  // signal で止めるものは、子（`gh` が動かす `git` など）も止めたいので、別のプロセスグループで動かしてグループごと止める
  const proc = Bun.spawn(args, { cwd, stdin, stdout: "pipe", stderr: "pipe", ...(timeoutMs ? { timeout: timeoutMs } : {}), ...(signal ? { detached: true } : {}) });
  let killer: ReturnType<typeof setTimeout> | undefined;
  const stop = () => {
    killGroup(proc.pid, "SIGTERM");
    killer = setTimeout(() => killGroup(proc.pid, "SIGKILL"), KILL_GRACE_MS);
  };
  if (signal?.aborted) stop();
  signal?.addEventListener("abort", stop, { once: true });
  try {
    const [stdout, stderr, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
    return { code, stdout, stderr };
  } finally {
    clearTimeout(killer);
    signal?.removeEventListener("abort", stop);
  }
}

/** signal で止めたプロセスグループが SIGTERM で終わらないとき、SIGKILL を送るまで待つ間。 */
const KILL_GRACE_MS = 2_000;

function killGroup(pid: number, signal: NodeJS.Signals): void {
  try {
    process.kill(-pid, signal);
  } catch {
    // もう終わっている
  }
}

const TIMEOUT_MS = 10_000;

/** 本物の Unix ソケットに問い合わせる。 */
export function socketGet(socket: string): (path: string) => Promise<unknown> {
  return async (path) => {
    const response = await fetch(`http://den${path}`, { unix: socket, signal: AbortSignal.timeout(TIMEOUT_MS) }).catch((error: unknown) => {
      const timeout = error instanceof DOMException && error.name === "TimeoutError";
      throw new Error(`${socket} ${timeout ? `から ${TIMEOUT_MS / 1000} 秒でレスポンスがありません` : "に接続できません"}`);
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return response.json();
  };
}

/** 本物の HTTP の GET。応答の JSON を返す。 */
export async function httpGet(url: string): Promise<unknown> {
  const response = await fetch(url, { signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return response.json();
}
