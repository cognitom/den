/**
 * den を常駐させる systemd のユーザサービス。`den service install` が定義を書き、有効にする。
 * 定義は den のリポジトリを指さない。起動するのは PATH の `den`（`den serve`）で、環境変数は den の設定の場所の `den.env` から読む。
 */
import { mkdir } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { RunResult } from "./doctor.ts";
import { writeAtomic } from "../config/fs-util.ts";
import { tilde } from "../config/repos.ts";

/** サービスの名前。 */
export const SERVICE = "den";

/** 定義の `ExecStart`。PATH の den を起動する（systemd は名前だけのコマンドを `Environment` の PATH から探さないので env を通す）。 */
export const EXEC_START = "/usr/bin/env den serve";

/** サービスの定義の場所（`~/.config/systemd/user/den.service`）。 */
export function serviceFile(home: string): string {
  return join(home, ".config/systemd/user", `${SERVICE}.service`);
}

/** サービスが読む環境変数のファイル（`<den の設定の場所>/den.env`）。 */
export function denEnvFile(configDir: string): string {
  return join(configDir, "den.env");
}

/** den serve が読む環境変数（`den.env` に書くもの）。 */
export const SERVE_ENV = ["DEN_WEB_HOST", "DEN_WEB_PORT", "DEN_BIND", "DEN_TRUSTED_ACCOUNTS", "DEN_NAP_HOURS"] as const;

/** `.env` から 1 つの値を読む（`KEY=VALUE` の行だけ）。ないときは undefined。 */
export function envValue(text: string, key: string): string | undefined {
  for (const line of text.split("\n")) {
    const match = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(line);
    if (match?.[1] !== key) continue;
    const value = match[2]!.trim().replace(/^(["'])(.*)\1$/, "$2");
    return value || undefined;
  }
  return undefined;
}

/** `from` に値があって `denEnv` にない、den serve の環境変数。 */
export function unmovedEnv(denEnv: string, from: string): string[] {
  return SERVE_ENV.filter((key) => envValue(from, key) !== undefined && envValue(denEnv, key) === undefined);
}

/** `denEnv` と `other` の両方に値があって、値が違う den serve の環境変数。 */
export function differingEnv(denEnv: string, other: string): string[] {
  return SERVE_ENV.filter((key) => {
    const [mine, theirs] = [envValue(denEnv, key), envValue(other, key)];
    return mine !== undefined && theirs !== undefined && mine !== theirs;
  });
}

/** `export ` で始まる行の名前（systemd の `EnvironmentFile` は読まない）。 */
export function exportedEnv(text: string): string[] {
  return [...text.matchAll(/^\s*export\s+([A-Za-z_][A-Za-z0-9_]*)\s*=/gm)].map((match) => match[1]!);
}

/** サービスの PATH。この中から `den` を探す。 */
export const SERVICE_PATH = ["%h/.local/bin", "/usr/local/bin", "/usr/bin", "/bin"] as const;

/** systemd の定義に書くパス。ホームの下は `%h` にし、`%` は `%%` に逃がす。 */
function unitPath(path: string, home: string): string {
  const escaped = (text: string) => text.replaceAll("%", "%%");
  if (path === home) return "%h";
  if (path.startsWith(`${home}/`)) return `%h/${escaped(path.slice(home.length + 1))}`;
  return escaped(path);
}

/**
 * サービスの定義。`configDir` は den の設定の場所（`DEN_CONFIG_DIR`、既定は `~/.config/den`）。既定でなければ、サービスにも `DEN_CONFIG_DIR` を渡す。
 */
export function serviceUnit(options: { home: string; configDir: string }): string {
  const { home, configDir } = options;
  const defaultDir = join(home, ".config/den");
  const lines = [
    "# den service install が書く。手で変えず、den を新しくしたら den service install で書き直す。",
    "[Unit]",
    "Description=den - persona daemon for Claude Code",
    "After=network-online.target",
    "# 起動時に Docker のネットワークがまだないと失敗するので、諦めず再試行する。",
    "StartLimitIntervalSec=0",
    "",
    "[Service]",
    "# PATH の den を起動する（systemd は名前だけのコマンドを下の PATH から探さないので env を通す）。",
    `ExecStart=${EXEC_START}`,
    "# 環境に固有の値（DEN_WEB_HOST など）は den の設定の場所の den.env から読む。なくても起動する。",
    `EnvironmentFile=-${unitPath(denEnvFile(configDir), home)}`,
    `Environment=PATH=${SERVICE_PATH.join(":")}`,
    ...(configDir === defaultDir ? [] : [`Environment=DEN_CONFIG_DIR=${unitPath(configDir, home)}`]),
    "Restart=on-failure",
    "RestartSec=5",
    "# POST /restart（Unix ソケット）で den は 75 で終わる。失敗として扱わず、必ず起動し直す。",
    "SuccessExitStatus=75",
    "RestartForceExitStatus=75",
    "# 人格は Claude Code のデーモンの下で動く。den の再起動で巻き添えにしない。",
    "KillMode=process",
    "",
    "[Install]",
    "WantedBy=default.target",
  ];
  return `${lines.join("\n")}\n`;
}

/** サービスの PATH（`%h` をホームにしたもの。`:` でつなぐ）。 */
export function servicePath(home: string): string {
  return SERVICE_PATH.map((dir) => dir.replace("%h", home)).join(":");
}

/** loginctl の Linger が付いているか。分からなければ null。付いていなければ、ログアウトでサービスが止まる。 */
export async function lingerOf(run: (args: string[]) => Promise<RunResult>, user: string): Promise<boolean | null> {
  const result = await run(["loginctl", "show-user", user, "--property=Linger", "--value"]).catch(() => null);
  if (!result || result.code !== 0) return null;
  const value = result.stdout.trim();
  return value === "yes" ? true : value === "no" ? false : null;
}

/** Linger が付いていないときの説明と直し方。 */
export const LINGER_DETAIL = "loginctl の Linger が付いていません（ログアウトすると den が止まります）";
export const lingerFix = (user: string) => `loginctl enable-linger ${user}`;

export type InstallOptions = {
  home: string;
  configDir: string;
  /** Linger を確かめるユーザの名前。取れなければ undefined で、確かめない。 */
  user?: string;
  /** `PATH` からコマンドを探す。見つからなければ null。 */
  which: (command: string, path: string) => string | null;
  /** 外のコマンドを動かす（`systemctl`・`loginctl`）。 */
  run: (args: string[]) => Promise<RunResult>;
  out: (text: string) => void;
  err: (text: string) => void;
};

export const SERVICE_USAGE = "den service install";

/**
 * `den service install`。定義を書き、`systemctl --user daemon-reload` と `enable --now` を打つ。失敗は 1、使い方の誤りは 2。
 * サービスの PATH に den がないときは、何も書かずに 1。
 */
export async function runService(args: string[], options: InstallOptions): Promise<number> {
  if (args.length !== 1 || args[0] !== "install") {
    options.err(`使い方: ${SERVICE_USAGE}`);
    return 2;
  }
  const { home, configDir } = options;
  const file = serviceFile(home);
  const envFile = denEnvFile(configDir);
  // サービスの PATH に den がなければ起動できない
  const path = servicePath(home);
  if (!options.which("den", path)) {
    options.err(`サービスの PATH（${path.split(":").map((dir) => tilde(dir, home)).join(":")}）に実行できる den がありません。den の実行ファイルを ~/.local/bin/den に置いてから実行し直してください`);
    return 1;
  }
  const unit = serviceUnit({ home, configDir });
  const previous = await Bun.file(file).text().catch(() => null);
  try {
    await mkdir(dirname(file), { recursive: true });
    await writeAtomic(file, unit, 0o644);
  } catch (error) {
    options.err(`${tilde(file, home)} を書けません（${error instanceof Error ? error.message : String(error)}）`);
    return 1;
  }
  options.out(previous === unit ? `${tilde(file, home)} は変わりません` : `${tilde(file, home)} を書きました`);
  for (const args of [["systemctl", "--user", "daemon-reload"], ["systemctl", "--user", "enable", "--now", SERVICE]]) {
    const result = await options.run(args).catch((error: unknown) => ({ code: -1, stdout: "", stderr: String(error) }));
    if (result.code !== 0) {
      options.err(`${args.join(" ")} が失敗しました（${result.stderr.trim().split("\n")[0] || `終了コード ${result.code}`}）`);
      return 1;
    }
  }
  options.out(`${SERVICE} を有効にしました。環境変数は ${tilde(envFile, home)} に書く（なくても起動する）`);
  if (options.user && (await lingerOf(options.run, options.user)) === false) options.err(`${LINGER_DETAIL}。常駐させるなら: ${lingerFix(options.user)}`);
  if (previous !== null && previous !== unit) options.out(`動いている den を新しい定義で再起動するには: systemctl --user restart ${SERVICE}`);
  return 0;
}
