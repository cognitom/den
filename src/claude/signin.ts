/**
 * Claude にサインインし直す（#1409）。コンソールの「サインイン」の画面の操作で、プロファイルごとに `claude auth login` を走らせる。
 * `claude` は承認の画面のアドレスを 2 つ出す。
 * - `xdg-open` で開こうとするアドレス（`redirect_uri` が `claude` の localhost の受け口）。PATH の先頭に置いた代わりの `xdg-open` で受け取る。
 *   承認の後に localhost へ戻るので、den のアプリ（#1410）のように den の受け口へ回せるときにだけ使う。
 * - 標準出力の「If the browser didn't open, visit:」の次の行のアドレス（承認の後にコードを出す画面）。OSC 8 のリンクと色のエスケープを外して読む。
 *   コンソールの画面に渡すのはこちらで、出たコードを貼り付けてもらう。
 * 承認の後のコードは 2 つの道で受ける。1 つは画面の貼り付け欄（`code#state` の形だけを受け、`claude` の標準入力に渡す）。
 * もう 1 つは den の受け口への GET（`code` と `state` を、localhost のアドレスの `redirect_uri` にある `claude` の受け口へそのまま回す）。
 * `claude` が 0 で終わったら `claude auth status` を読み直して、新しい期限を出す（済んだら `onDone` でサインインの期限の連絡を片付ける）。
 * 1 つのプロファイルに走らせる `claude auth login` は 1 つまで。時間切れ（`SIGNIN_TIMEOUT_MS`）で止める。
 * 済んだ・失敗した回は `FINISHED_KEEP_MS` だけ残して消す（次に切れたときは始めの形から出す）。
 */
import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { claudeEnv, type ExecResult } from "./claude.ts";
import { DenError } from "../state/errors.ts";
import { parseLoginStatus } from "../state/login-expiry.ts";

/** サインインを始めてから、済むまで待つ上限。過ぎたら `claude auth login` を止めて失敗にする。 */
export const SIGNIN_TIMEOUT_MS = 15 * 60_000;
/** コードを渡してから、`claude` が終わるのを待つ上限。 */
const CHECK_TIMEOUT_MS = 60_000;
/** 代わりの `xdg-open` が書いたアドレスを見にいく間。 */
const URL_POLL_MS = 200;
/** `claude` の localhost の受け口へ回すのを待つ上限。 */
const CALLBACK_TIMEOUT_MS = 10_000;
/** 出力を残す上限（字）。超えたら前から捨てる。 */
const OUTPUT_MAX = 16_000;
/** 済んだ・失敗した回を残す長さ。画面がその結果を読むまでの間だけ残す。 */
export const FINISHED_KEEP_MS = 2 * 60_000;

/**
 * 貼り付けたコードの形。承認の後に Claude の画面が出すコードは `<code>#<state>` で、どちらも base64url の字。
 * ほかの文（人格への指示になる文など）は受けない（「公開の原則」）。console/signin-data.ts の CODE_SHAPE と同じ。
 */
export const CODE_SHAPE = /^[A-Za-z0-9_-]{8,512}#[A-Za-z0-9_-]{8,512}$/;

/** サインインの様子。starting は `claude` を起動してアドレスを待つ、waiting は承認とコードを待つ、checking はコードを渡して済むのを待つ、done は済んだ、failed は失敗。 */
export type SigninState = "starting" | "waiting" | "checking" | "done" | "failed";

/**
 * 画面に渡す様子。`url` は承認の画面のアドレス（標準出力のもの。承認の後にコードを出す）、`local_url` は代わりの `xdg-open` で受けた、
 * 承認の後に localhost へ戻る承認の画面のアドレス（den のアプリが使う。#1410）、`expires_at` は済んだときの新しい期限（ミリ秒。分からなければ null）、`error` は失敗の理由。 */
export type SigninView = { state: SigninState; url: string | null; local_url: string | null; expires_at: number | null; error: string | null };

/** 走らせた `claude auth login`。 */
export type LoginProcess = {
  /** 標準入力に書く。 */
  write(text: string): void;
  /** 終わったときの終了コード。 */
  exited: Promise<number>;
  kill(): void;
  /** これまでの標準出力と標準エラー出力（後ろの `OUTPUT_MAX` 字）。 */
  output(): string;
};
/** `claude auth login` を、環境変数 `env` で走らせる。 */
export type LoginSpawn = (env: Record<string, string | undefined>) => LoginProcess;
/** `claude` の localhost の受け口に GET を送り、ステータスコードを返す。届かなければ投げる。 */
export type CallbackFetch = (url: string) => Promise<number>;

/** Bun で `claude auth login` を走らせる。 */
export const bunLoginSpawn: LoginSpawn = (env) => {
  const proc = Bun.spawn(["claude", "auth", "login"], { env, stdin: "pipe", stdout: "pipe", stderr: "pipe" });
  let out = "";
  const keep = async (stream: ReadableStream<Uint8Array>) => {
    const decoder = new TextDecoder();
    for await (const chunk of stream) out = (out + decoder.decode(chunk, { stream: true })).slice(-OUTPUT_MAX);
  };
  void keep(proc.stdout).catch(() => undefined);
  void keep(proc.stderr).catch(() => undefined);
  return {
    write(text) {
      proc.stdin.write(text);
      void proc.stdin.flush();
    },
    exited: proc.exited,
    kill: () => proc.kill("SIGTERM"),
    output: () => out,
  };
};

/** `fetch` で回す。転送は追わない（`claude` の受け口は済んだ画面へ転送する）。 */
const plainFetch: CallbackFetch = async (url) => {
  const response = await fetch(url, { redirect: "manual", signal: AbortSignal.timeout(CALLBACK_TIMEOUT_MS) });
  await response.body?.cancel();
  return response.status;
};

export type SigninOptions = {
  /** `claude auth status --json` を読む（`configDir` は `CLAUDE_CONFIG_DIR` に渡す値）。 */
  authStatus: (configDir: string | undefined) => Promise<ExecResult>;
  /** サインインが済んだ（プロファイルのディレクトリ）。 */
  onDone: (dir: string) => void;
  spawn?: LoginSpawn;
  fetch?: CallbackFetch;
  /** 代わりの `xdg-open` を置くディレクトリを作る場所。省けば OS の一時ディレクトリ。 */
  tmp?: string;
  timeout?: number;
  checkTimeout?: number;
  /** 済んだ・失敗した回を残す長さ（既定は `FINISHED_KEEP_MS`）。 */
  keep?: number;
  env?: Record<string, string | undefined>;
};

type Run = {
  dir: string;
  configDir: string | undefined;
  folder: string;
  proc: LoginProcess | null;
  state: SigninState;
  /** 標準出力の承認の画面のアドレス（画面に渡す）。 */
  url: string | null;
  /** 代わりの `xdg-open` で受けた、`redirect_uri` が localhost の承認の画面のアドレス（den の受け口から回す先を決める）。 */
  localUrl: string | null;
  expiresAt: number | null;
  /** 失敗の理由の 1 文。分からなければ null（画面は理由を置かずに今の様子だけを出す）。 */
  error: string | null;
  /** 貼り付けのコードを渡したか（渡した後に claude が失敗で終わったら、コードが合わなかったとみなす）。 */
  pasted: boolean;
  timer: ReturnType<typeof setTimeout> | null;
  poll: ReturnType<typeof setInterval> | null;
};

/** 代わりの `xdg-open`。受け取ったアドレスを、同じディレクトリの `url` に書く（書き終えてから置き換えるので、書きかけを読まない）。 */
const shim = (folder: string) => `#!/bin/sh\nprintf '%s\\n' "$1" > '${folder}/url.part' && mv '${folder}/url.part' '${folder}/url'\n`;

export class Signins {
  private readonly runs = new Map<string, Run>();
  private readonly spawn: LoginSpawn;
  private readonly fetch: CallbackFetch;

  constructor(private readonly options: SigninOptions) {
    this.spawn = options.spawn ?? bunLoginSpawn;
    this.fetch = options.fetch ?? plainFetch;
  }

  /** プロファイルのディレクトリ `dir` のサインインの様子。始めていないか、済んだ・失敗した回を消した後なら null。 */
  view(dir: string): SigninView | null {
    const run = this.runs.get(dir);
    return run ? viewOf(run) : null;
  }

  /**
   * サインインを始める（`claude auth login` を走らせる）。もう走っていれば、それの様子を返す（重ねて起動しない）。済んだか失敗した後なら、始め直す。
   * アドレスは待たずに返す（starting）。標準出力に承認の画面のアドレスが出たら waiting にする。
   */
  async start(dir: string, configDir: string | undefined): Promise<SigninView> {
    const known = this.runs.get(dir);
    if (known && live(known)) return viewOf(known);
    if (known) this.drop(known);
    // 重ねて呼ばれても 1 つだけ走らせるよう、最初の await の前に入れる
    const run: Run = { dir, configDir, folder: "", proc: null, state: "starting", url: null, localUrl: null, expiresAt: null, error: null, pasted: false, timer: null, poll: null };
    this.runs.set(dir, run);
    try {
      const folder = await mkdtemp(join(this.options.tmp ?? tmpdir(), "den-signin-"));
      run.folder = folder;
      // 待つ間に消された（drop）なら起動しない
      if (this.runs.get(dir) !== run) {
        void rm(folder, { recursive: true, force: true }).catch(() => undefined);
        return viewOf(run);
      }
      await writeFile(join(folder, "xdg-open"), shim(folder));
      await chmod(join(folder, "xdg-open"), 0o755);
      const base = claudeEnv(this.options.env ?? process.env, configDir);
      // BROWSER があると、claude は xdg-open の代わりにそれで開く
      const { BROWSER: _, ...env } = base;
      // DISPLAY がないと、claude は xdg-open を呼ばずに、コードを出すアドレスだけを出す
      run.proc = this.spawn({ ...env, DISPLAY: base.DISPLAY || ":0", PATH: `${folder}:${base.PATH ?? ""}` });
    } catch (error) {
      console.error(`signin: ${dir} の claude auth login を始められません:`, error);
      this.fail(run, "claude を起動できませんでした。");
      // 置いた代わりの xdg-open を残さない
      if (run.folder) void rm(run.folder, { recursive: true, force: true }).catch(() => undefined);
      return viewOf(run);
    }
    const proc = run.proc;
    run.poll = setInterval(() => void this.readUrl(run), URL_POLL_MS);
    // 待つだけのタイマーで、den（とテスト）が終わるのを止めない
    run.timer = setTimeout(() => {
      if (this.runs.get(dir) !== run || !live(run)) return;
      proc.kill();
      this.fail(run, "時間内にサインインが済みませんでした。");
    }, this.options.timeout ?? SIGNIN_TIMEOUT_MS);
    run.timer.unref();
    void proc.exited.then(
      (code) => this.finish(run, code),
      () => this.finish(run, 1),
    );
    return viewOf(run);
  }

  /** 貼り付けたコードを `claude` に渡す。形が違えば `invalid`、承認を待っていなければ `conflict`。 */
  sendCode(dir: string, code: unknown): SigninView {
    const run = this.runs.get(dir);
    const text = typeof code === "string" ? code.trim() : "";
    if (!CODE_SHAPE.test(text)) throw new DenError("invalid", "code はサインインのコード（<code>#<state>）です");
    if (!run || run.state !== "waiting" || !run.proc) throw new DenError("conflict", "承認を待っているサインインがありません");
    run.proc.write(`${text}\n`);
    run.pasted = true;
    this.checking(run);
    return viewOf(run);
  }

  /** コードを渡した。`CHECK_TIMEOUT_MS` のうちに `claude` が終わらなければ（コードが合わずに待ち直しているなど）、止めて失敗にする。 */
  private checking(run: Run): void {
    run.state = "checking";
    setTimeout(() => {
      if (this.runs.get(run.dir) !== run || run.state !== "checking") return;
      run.proc?.kill();
      this.fail(run, run.pasted ? "コードが合いませんでした。" : "承認を確かめられませんでした。");
    }, this.options.checkTimeout ?? CHECK_TIMEOUT_MS).unref();
  }

  /**
   * den の受け口に届いた `code` と `state` を、`state` が合うサインインの `claude` の localhost の受け口へ回す。回したプロファイルのディレクトリを返す。
   * 形が違えば `invalid`、合うサインインがなければ `not_found`、受け口に届かなければ `unavailable`。
   */
  async callback(code: unknown, state: unknown): Promise<string> {
    const token = /^[A-Za-z0-9_.~-]{1,2048}$/;
    if (typeof code !== "string" || !token.test(code) || typeof state !== "string" || !token.test(state)) throw new DenError("invalid", "code と state が要ります");
    const run = [...this.runs.values()].find((r) => r.state === "waiting" && r.localUrl !== null && stateOf(r.localUrl) === state);
    if (!run) throw new DenError("not_found", "承認を待っているサインインがありません");
    const target = redirectOf(run.localUrl!);
    if (!target) throw new DenError("unavailable", "claude の受け口が分かりません");
    target.searchParams.set("code", code);
    target.searchParams.set("state", state);
    let status: number;
    try {
      status = await this.fetch(target.href);
    } catch (error) {
      console.error(`signin: ${run.dir} の claude の受け口に届きません:`, error);
      throw new DenError("unavailable", "claude の受け口に届きません");
    }
    if (status >= 400) throw new DenError("unavailable", `claude の受け口が断りました（${status}）`);
    if (run.state === "waiting") this.checking(run);
    return run.dir;
  }

  /**
   * 承認の画面のアドレスを読む。代わりの `xdg-open` が書いた localhost へ戻るアドレスと、標準出力のアドレス。どちらも http(s) のものだけを受ける。
   * 標準出力のアドレスが読めたら waiting にする（画面に渡すのはこちら）。localhost のアドレスは、遅れて届いても読み続ける。
   */
  private async readUrl(run: Run): Promise<void> {
    if (!live(run)) return this.stopPoll(run);
    if (run.localUrl === null) {
      const text = await readFile(join(run.folder, "url"), "utf8").catch(() => null);
      const url = text?.trim() ?? "";
      if (/^https?:\/\//i.test(url)) run.localUrl = url;
    }
    if (run.url === null && run.proc) {
      const url = printedUrl(run.proc.output());
      if (url && run.state === "starting") {
        run.url = url;
        run.state = "waiting";
      }
    }
    if (run.url !== null && run.localUrl !== null) this.stopPoll(run);
  }

  private async finish(run: Run, code: number): Promise<void> {
    this.stopPoll(run);
    if (run.timer) clearTimeout(run.timer);
    run.timer = null;
    void rm(run.folder, { recursive: true, force: true }).catch(() => undefined);
    if (this.runs.get(run.dir) !== run || !live(run)) return;
    if (code !== 0) {
      console.error(`signin: ${run.dir} の claude auth login が ${code} で終わりました: ${tail(run.proc?.output() ?? "")}`);
      // コードを渡した後なら、コードが合わなかった。ほかはわけが分からない
      this.fail(run, run.pasted ? "コードが合いませんでした。" : null);
      return;
    }
    const status = parseLoginStatus(await this.options.authStatus(run.configDir).catch(() => ({ code: 1, stdout: "", stderr: "" })));
    if (status === null || !status.loggedIn) {
      this.fail(run, "サインインを確かめられませんでした。");
      return;
    }
    run.state = "done";
    run.expiresAt = status.expiresAt;
    this.forgetLater(run);
    try {
      this.options.onDone(run.dir);
    } catch (error) {
      console.error(`signin: ${run.dir} のサインインの期限の連絡を片付けられません:`, error);
    }
  }

  private fail(run: Run, why: string | null): void {
    run.state = "failed";
    run.error = why;
    this.stopPoll(run);
    this.forgetLater(run);
  }

  /** 済んだ・失敗した回を、`FINISHED_KEEP_MS` の後に消す（その間に始め直していれば消さない）。 */
  private forgetLater(run: Run): void {
    setTimeout(() => {
      if (this.runs.get(run.dir) === run && !live(run)) this.runs.delete(run.dir);
    }, this.options.keep ?? FINISHED_KEEP_MS).unref();
  }

  private stopPoll(run: Run): void {
    if (run.poll) clearInterval(run.poll);
    run.poll = null;
  }

  /** 回を捨てる。`claude` が走っていれば止める。 */
  private drop(run: Run): void {
    if (this.runs.get(run.dir) === run) this.runs.delete(run.dir);
    this.stopPoll(run);
    if (run.timer) clearTimeout(run.timer);
    if (live(run)) {
      run.proc?.kill();
      this.fail(run, "サインインをやめました。");
    }
    if (run.folder) void rm(run.folder, { recursive: true, force: true }).catch(() => undefined);
  }
}

/** 端末の制御の並び（OSC 8 のリンクと、色などの CSI）。 */
const ESCAPES = /\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b\[[0-9;?]*[ -/]*[@-~]/g;
/** 標準出力の、承認の画面のアドレスの前の行。 */
const VISIT = "If the browser didn't open, visit:";

/** `claude auth login` の標準出力から、「If the browser didn't open, visit:」の次の行のアドレスを取り出す。まだ出ていなければ null。 */
export function printedUrl(output: string): string | null {
  const text = output.replace(ESCAPES, "");
  const at = text.indexOf(VISIT);
  if (at < 0) return null;
  // 書きかけのアドレスを読まないよう、改行まで出たものだけを読む
  const after = text.slice(at + VISIT.length).split(/\r?\n/);
  const done = after.slice(0, -1);
  const line = done.map((l) => l.trim()).find((l) => l !== "");
  return line && /^https:\/\/\S+$/.test(line) ? line : null;
}

const live = (run: Run) => run.state === "starting" || run.state === "waiting" || run.state === "checking";

function viewOf(run: Run): SigninView {
  return { state: run.state, url: run.url, local_url: run.localUrl, expires_at: run.expiresAt, error: run.error };
}

/** 承認の画面のアドレスの `state`。 */
function stateOf(url: string): string | null {
  try {
    return new URL(url).searchParams.get("state");
  } catch {
    return null;
  }
}

/** 承認の画面のアドレスの `redirect_uri` のうち、この機械の受け口（http の localhost か 127.0.0.1）。ほかは null（外へは回さない）。 */
export function redirectOf(url: string): URL | null {
  try {
    const target = new URL(new URL(url).searchParams.get("redirect_uri") ?? "");
    if (target.protocol !== "http:" || !["localhost", "127.0.0.1", "[::1]"].includes(target.hostname)) return null;
    target.search = "";
    target.hash = "";
    return target;
  } catch {
    return null;
  }
}

/** ログに残す出力の後ろ（1 行にまとめ、アドレスは伏せる）。 */
function tail(text: string): string {
  return text.replace(/https?:\/\/\S+/g, "<url>").replace(/\s+/g, " ").trim().slice(-300);
}
