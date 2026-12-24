import { realpath, stat } from "node:fs/promises";
import { DenError } from "../state/errors.ts";

export type ExecResult = { code: number; stdout: string; stderr: string };
/**
 * `configDir` は `CLAUDE_CONFIG_DIR` に渡す。省略時は既定のプロファイルで動かす。
 * `timeout`（ミリ秒）を渡すと、過ぎたら止めて失敗（終了コード 124）にする。省略時は待ち続ける。
 */
export type ExecOptions = { cwd?: string; configDir?: string; timeout?: number };
export type Exec = (args: string[], options: ExecOptions) => Promise<ExecResult>;

/** `claude agents` の 1 行。`sessionId` は、チャットで `/clear` を打つと、`id` と `pid` が同じまま替わり、止めると起動したときのものに戻る（再開すると、また替わった後のものになる）。なければ空。 */
export type Agent = { id: string; sessionId: string; pid: number | null; cwd: string };

/** bridge のセッション（`session_…`）の URL。なければ null。一覧の `session_url` と前のセッションの記録の `url`。 */
export function sessionUrl(bridge: string | null): string | null {
  return bridge ? `https://claude.ai/code/${bridge}` : null;
}

export type StartOptions = {
  cwd: string;
  name: string;
  debugFile: string;
  prompt?: string;
  /** システムプロンプトに足す指示（`--append-system-prompt`）。同じセッションを `--bg --resume` で再開するときは、起動のときのものをそのまま使う（`resume` は渡すインターフェースを持たない）。 */
  appendSystemPrompt?: string;
  configDir?: string;
  /** モデル（`--model`）。省略時は既定のモデル。 */
  model?: string;
  /** 使えるツール（`--tools`）と、確かめずに使ってよいツール（`--allowedTools`）。省略時は既定のまま。 */
  tools?: string[];
  allowedTools?: string[];
  /** Remote Control を有効にするか。既定は true。 */
  remoteControl?: boolean;
  /** メモリの場所（`--settings` の `autoMemoryDirectory`）。省略時はプロファイルの既定の場所。`settingsFile` を渡すときは、そのファイルに書く。 */
  memoryDir?: string;
  /** `--settings` で渡す設定のファイル。渡せば `memoryDir` と `settings` は使わない。 */
  settingsFile?: string;
  /** `--settings` で渡す、ほかの設定（`memoryDir` と合わせて JSON で渡す）。利用者の設定より強い。 */
  settings?: Record<string, unknown>;
  /** 読む設定の出どころ（`--setting-sources`）。省略時は既定のまま。 */
  settingSources?: string;
  /** true なら `--strict-mcp-config` を付け、`--mcp-config` で渡したもののほか（設定とプラグイン）の MCP サーバーを読まない。`start` は `--mcp-config` を渡さないので、MCP サーバーを持たない。 */
  noMcp?: boolean;
};

/**
 * Claude Code のセッションが、その中で走るコマンドに足す環境変数。den を Claude Code のセッションの中から打ったとき
 * （🛟 サポートが `den filter build --user` を打つなど）、子の `claude` が入れ子のセッションとして断られたり、親のセッションの id を名乗ったりしないよう引き継がない。
 * 利用者が設定に使う `CLAUDE_CODE_*`（`CLAUDE_CODE_USE_BEDROCK` など）は外さない。
 */
export const CLAUDE_SESSION_ENV = [
  "CLAUDECODE",
  "CLAUDE_CODE_ENTRYPOINT",
  "CLAUDE_CODE_SESSION_ID",
  "CLAUDE_CODE_SSE_PORT",
  "CLAUDE_CODE_EXECPATH",
  "CLAUDE_CODE_CHILD_SESSION",
  "CLAUDE_CODE_BRIDGE_SESSION_ID",
  "CLAUDE_CODE_SESSION_ATTENDED",
  "CLAUDE_CODE_MESSAGING_SOCKET",
  "CLAUDE_CODE_MESSAGING_TOKEN",
  "CLAUDE_PID",
] as const;

/** `claude` に引き継がない環境変数。den 自身の `CLAUDE_CONFIG_DIR` と `CLAUDE_SESSION_ENV`。 */
const DROPPED_ENV: ReadonlySet<string> = new Set(["CLAUDE_CONFIG_DIR", ...CLAUDE_SESSION_ENV]);

/** `claude` に渡す環境変数。den 自身の `CLAUDE_CONFIG_DIR` と、Claude Code のセッションが足す環境変数（`CLAUDE_SESSION_ENV`）は引き継がない。 */
export function claudeEnv(base: Record<string, string | undefined>, configDir?: string): Record<string, string | undefined> {
  const env = Object.fromEntries(Object.entries(base).filter(([key]) => !DROPPED_ENV.has(key)));
  return configDir ? { ...env, CLAUDE_CONFIG_DIR: configDir } : env;
}

export const bunExec: Exec = async (args, { cwd, configDir, timeout }) => {
  const env = claudeEnv(process.env, configDir);
  const proc = Bun.spawn(["claude", ...args], { cwd, env, stdin: "ignore", stdout: "pipe", stderr: "pipe" });
  return collect(proc, timeout);
};

/** `claude -p` を 1 回呼ぶ。`input` は標準入力に渡す（引数に載せると `ps` で見え、長さにも上限がある）。`timeout` を過ぎたら止めて失敗にする。 */
export type PrintExec = (args: string[], input: string, options: { cwd?: string; timeout: number }) => Promise<ExecResult>;

/** 時間切れで SIGTERM を送ってから、止まらなければ SIGKILL を送るまでの長さ。 */
const KILL_GRACE = 5_000;

/**
 * `command` に引数を足して走らせる `PrintExec`。時間切れなら SIGTERM、`grace` の後も止まらなければ SIGKILL を送る。
 * 出力の読み取りも時間切れと競わせ、子のプロセスが出力を開いたまま残っても、時間切れで必ず返す。
 */
export function spawnPrint(command: string[] = ["claude", "-p"], grace = KILL_GRACE): PrintExec {
  return async (args, input, { cwd, timeout }) => {
    const env = claudeEnv(process.env);
    const proc = Bun.spawn([...command, ...args], { cwd, env, stdin: new Blob([input]), stdout: "pipe", stderr: "pipe" });
    return collect(proc, timeout, grace);
  };
}

/**
 * プロセスの出力と終了コードを集める。`timeout` を渡せば、過ぎたら SIGTERM、`grace` の後も止まらなければ SIGKILL を送り、終了コード 124 で返す。
 * 出力の読み取りも時間切れと競わせ、子のプロセスが出力を開いたまま残っても、時間切れで必ず返す。
 */
async function collect(proc: Pick<Bun.Subprocess<"ignore", "pipe", "pipe">, "stdout" | "stderr" | "exited" | "kill">, timeout: number | undefined, grace = KILL_GRACE): Promise<ExecResult> {
  const output = Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]).then(
    ([stdout, stderr, code]): ExecResult => ({ code, stdout, stderr }),
  );
  if (timeout === undefined) return output;
  output.catch(() => undefined); // 時間切れで返した後の失敗は捨てる
  let timer: ReturnType<typeof setTimeout> | undefined;
  const expired = new Promise<ExecResult>((resolve) => {
    timer = setTimeout(() => {
      proc.kill("SIGTERM");
      const force = setTimeout(() => proc.kill("SIGKILL"), grace);
      void proc.exited.finally(() => clearTimeout(force));
      resolve({ code: 124, stdout: "", stderr: `${timeout}ms を過ぎたので停止しました` });
    }, timeout);
  });
  try {
    return await Promise.race([output, expired]);
  } finally {
    clearTimeout(timer);
  }
}

/** PATH の `claude` の実体（リンクを辿った先のパスと mtime）を表す文字列。辿れなければ null。 */
export type LocateClaude = () => Promise<string | null>;

/** PATH（`path`。省けば `process.env.PATH`）から `claude` を探し、リンクを辿った先のパスと mtime を返す。 */
export const locateClaude = async (path?: string): Promise<string | null> => {
  const found = Bun.which("claude", path === undefined ? {} : { PATH: path });
  if (!found) return null;
  try {
    const target = await realpath(found);
    return `${target}@${(await stat(target)).mtimeMs}`;
  } catch {
    return null;
  }
};

/** `claude --version` を待つ長さ。過ぎたら止めて、バージョンを読めなかったことにする。 */
const VERSION_TIMEOUT = 5_000;

/** `claude auth status` を待つ長さ。過ぎたら止めて、読めなかったことにする。 */
const AUTH_STATUS_TIMEOUT = 15_000;

/** `claude agents` を待つ長さ。過ぎたら止めて失敗にする（返らないまま den のロックを塞がない）。 */
export const AGENTS_TIMEOUT = 15_000;

/** `claude stop` を待つ長さ。止めている途中で切らないよう、`claude agents` より十分に長くする。 */
const STOP_COMMAND_TIMEOUT = 60_000;

export const bunPrint: PrintExec = spawnPrint();

/** Claude Code のバックグラウンド機能を包む。 */
export class Claude {
  constructor(
    private readonly exec: Exec = bunExec,
    /** PATH の `claude` の実体。`version` を読み直すかを決めるのに使う。 */
    readonly locate: LocateClaude = () => locateClaude(),
  ) {}

  async agents(configDir?: string): Promise<Agent[]> {
    const result = await this.exec(["agents", "--json", "--all"], { configDir, timeout: AGENTS_TIMEOUT });
    if (result.code !== 0) throw failed("agents", result);
    const rows = JSON.parse(result.stdout) as Array<Record<string, unknown>>;
    return rows.map((row) => ({
      id: String(row.id),
      sessionId: typeof row.sessionId === "string" ? row.sessionId : "",
      pid: typeof row.pid === "number" ? row.pid : null,
      cwd: String(row.cwd),
    }));
  }

  /** PATH の `claude` のバージョン（`claude --version` の頭の `2.1.3` など）。`VERSION_TIMEOUT` を過ぎたら止めて失敗にする。 */
  async version(): Promise<string> {
    const result = await this.exec(["--version"], { timeout: VERSION_TIMEOUT });
    if (result.code !== 0) throw failed("--version", result);
    const match = /\d+\.\d+\.\d+\S*/.exec(result.stdout);
    if (!match) throw failed("--version", result);
    return match[0];
  }

  /** プロファイルのサインインの様子（`claude auth status --json`）。サインインしていなければ終了コードは 1 なので、出力をそのまま返す（`login-expiry.ts` が読む）。 */
  authStatus(configDir?: string): Promise<ExecResult> {
    return this.exec(["auth", "status", "--json"], { configDir, timeout: AUTH_STATUS_TIMEOUT });
  }

  /** 新しいセッションを起動して、バックグラウンドセッションの ID を返す。 */
  async start(options: StartOptions): Promise<string> {
    const args = ["--bg"];
    if (options.remoteControl !== false) args.push("--remote-control", options.name);
    args.push("--name", options.name, "--debug-file", options.debugFile);
    if (options.model) args.push("--model", options.model);
    if (options.tools) args.push("--tools", options.tools.join(","));
    if (options.allowedTools) args.push("--allowedTools", ...options.allowedTools);
    if (options.settingSources !== undefined) args.push("--setting-sources", options.settingSources);
    if (options.noMcp) args.push("--strict-mcp-config");
    if (options.settingsFile) args.push("--settings", options.settingsFile);
    else if (options.memoryDir || options.settings) {
      const settings = { ...options.settings, ...(options.memoryDir ? { autoMemoryDirectory: options.memoryDir } : {}) };
      args.push("--settings", JSON.stringify(settings));
    }
    if (options.appendSystemPrompt) args.push("--append-system-prompt", options.appendSystemPrompt);
    if (options.prompt) args.push("--", options.prompt);
    const result = await this.exec(args, { cwd: options.cwd, configDir: options.configDir });
    if (result.code !== 0) throw failed("start", result);
    return jobId(result);
  }

  /**
   * 同じセッションを保存済みのオプションで再開する。`sessionId` は、止まっているジョブの `claude agents` の `sessionId`（起動したときのもの）。
   * オプションを足すと、同じセッションにならずコピーが起動する。
   */
  async resume(sessionId: string, jobIdExpected: string, cwd: string, configDir?: string): Promise<void> {
    const result = await this.exec(["--bg", "--resume", sessionId], { cwd, configDir });
    if (result.code !== 0) throw failed("resume", result);
    const started = jobId(result);
    if (started !== jobIdExpected) {
      await this.stop(started, configDir);
      throw new DenError("claude_failed", `同じセッションではなくコピーが起動しました: ${started}`);
    }
  }

  /** 止まったセッションを一覧から外す（会話は残る）。 */
  async rm(job: string, configDir?: string): Promise<void> {
    const result = await this.exec(["rm", job], { configDir });
    if (result.code !== 0) throw failed("rm", result);
  }

  async stop(job: string, configDir?: string): Promise<void> {
    const result = await this.exec(["stop", job], { configDir, timeout: STOP_COMMAND_TIMEOUT });
    if (result.code !== 0) throw failed("stop", result);
  }
}

function jobId(result: ExecResult): string {
  const match = /backgrounded · ([0-9a-f]{8})/.exec(result.stdout);
  if (!match?.[1]) throw failed("start", result);
  return match[1];
}

function failed(action: string, result: ExecResult): DenError {
  const detail = (result.stderr || result.stdout).trim();
  return new DenError("claude_failed", `claude ${action} に失敗しました: ${detail}`);
}
