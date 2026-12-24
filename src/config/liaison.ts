import { readFileSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { dirname, join } from "node:path";
import liaisonHelloText from "../../prompts/liaison-hello.md" with { type: "text" };
import liaisonText from "../../prompts/liaison.md" with { type: "text" };
import type { Claude } from "../claude/claude.ts";
import { fillPrompt, promptText } from "./prompts.ts";
import { ensureTrusted } from "./trust.ts";

/** 連絡係のセッションの名前。 */
export const LIAISON_NAME = "🦜 連絡係";

/**
 * 連絡係のさえずりの候補。連絡係がチャットに書く返事（`prompts/liaison.md` に差し込む）と、ログで連絡係から届いた行の要約（`chirp`）の両方に使う。
 */
export const LIAISON_CHIRPS = ["♪", "♪♪", "ピッ♪", "ピピッ", "♪〜", "ピィ♪", "チチッ♪"] as const;

/**
 * 連絡係を起動するときに、チャットの最初に送る文（`prompts/liaison-hello.md`）。指示はシステムプロンプト（`--append-system-prompt`）で渡し、
 * チャットにはさえずりだけが残るようにする。
 */
export const LIAISON_HELLO = promptText(liaisonHelloText);

/** 連絡係への指示の渡し方のマーク。`liaisonHash` に入れる。 */
const PROMPT_VIA = "append-system-prompt";

/** 連絡係のモデル。 */
const LIAISON_MODEL = "haiku";

/** 起動し直しに失敗したら、次に試すまで待つ間。 */
const RETRY_MS = 5 * 60_000;

/** 連絡係が `GET /notices` をこの間呼ばなければ、待つのをやめたとみなして起動し直す。待つコマンドは 1 分ごとに呼び直す。 */
const STALE_MS = 5 * 60_000;

/** 連絡係が裏で走らせる、待つコマンドのファイル。連絡係のディレクトリに置く。 */
const WAIT_SCRIPT = "notices.sh";

/** 連絡係の状態。`starting` は den を起動してからまだ確かめていない、`running` は動いている、`stopped` は止まっている（起動し直す前か、起動できなかった）。 */
export type LiaisonState = "starting" | "running" | "stopped";

export type LiaisonOptions = {
  claude: Claude;
  /** 連絡係のバックグラウンドセッションの ID を覚えるファイル。 */
  file: string;
  /** 連絡係を起動するディレクトリ（連絡係のためだけの空のディレクトリ）。起動する前に作り、workspace trust を記録する。 */
  cwd: string;
  /** workspace trust を記録する `~/.claude.json`。 */
  claudeConfig: string;
  /** den の Unix ソケット。連絡係はここの `GET /notices` を待つ。 */
  socket: string;
  /** 連絡係のデバッグログ。 */
  debugFile: string;
  now?: () => number;
  isAlive?: (pid: number) => boolean;
  /** 連絡係が最後に `GET /notices` を呼んだ時刻（den が覚える）。まだなら null。 */
  polled?: () => number | null;
  /**
   * 起動し直すと決めたときに呼び、新しく起動し終わるまでお知らせを渡さないようにする（`NoticeDesk.holdNotices`）。
   * false（連絡係が `GET /notices` を待っていない＝お知らせを送っている途中か、決める間にお知らせを渡した）なら起動し直さない。渡さなければ、いつも起動し直す。
   */
  hold?: () => Promise<boolean>;
  /** `hold` の止めを外す（`NoticeDesk.releaseNotices`）。 */
  release?: () => void;
};

/** 保存する連絡係のバックグラウンドセッション。`day` は起動した日（`localDay`）、`hash` は起動したときのプロンプト（システムプロンプトの指示とチャットの最初の文）・待つコマンド・モデル・ツール・設定の SHA-256（`liaisonHash`）、`gen` は待つコマンドのマーク。 */
type Saved = { job_id: string; day: string | null; hash: string | null; gen: string | null };

/** 連絡係が使えるツールと、確かめずに使うツール。 */
const LIAISON_TOOLS = ["Bash", "SendMessage", "ListAgents", "ToolSearch"] as const;
const LIAISON_ALLOWED = [`Bash(sh ${WAIT_SCRIPT})`, "SendMessage", "ListAgents", "ToolSearch"] as const;

/** 連絡係に `--settings` で渡す設定。利用者の設定（`remoteControlAtStartup: true`）があっても Remote Control なしで起動する。 */
export const LIAISON_SETTINGS = { remoteControlAtStartup: false } as const;


/**
 * 連絡係。den が起動しておく Claude のセッション（Haiku）で、den の `GET /notices` を待ち、届いたお知らせを宛先の人格のセッションに `SendMessage` で送る。
 * 人格ではないので、人格の一覧には入れない。見回りのたびに動いているかを確かめ、止まっていれば新しく起動する。
 */
export class Liaison {
  private jobId: string | null = null;
  /** 今のバックグラウンドセッションを起動した日と、そのときのプロンプトの hash。まだ起動していないか、`liaison.json` のフィールドが合わなければ null。 */
  private day: string | null = null;
  private hash: string | null = null;
  /** 今のバックグラウンドセッションの待つコマンドのマーク（`accepts`）。起動して `liaison.json` に保存し終えてから替える。 */
  private gen: string | null = null;
  /** 起動している途中の連絡係のマーク。起動している間は、このマークだけを受ける。 */
  private pending: string | null = null;
  /** 今の den のプロンプトの hash（`liaisonHash`）。作るときに 1 回だけ求める。 */
  private readonly wanted: string;
  private current: LiaisonState = "starting";
  private nextTry = 0;
  /** 今のバックグラウンドセッションを起動した時刻か、den が起動して覚えたバックグラウンドセッションを見つけた時刻。待ち続けているかを、ここから数える。 */
  private since = 0;
  /** 確かめている途中。見回りが重なっても、続けて起動しない。 */
  private running: Promise<LiaisonState> | null = null;
  private readonly now: () => number;
  private readonly isAlive: (pid: number) => boolean;

  constructor(private readonly options: LiaisonOptions) {
    this.now = options.now ?? Date.now;
    this.isAlive = options.isAlive ?? processAlive;
    this.wanted = liaisonHash(options.socket, options.cwd);
    this.load();
  }

  /** 最後に確かめた状態。 */
  get state(): LiaisonState {
    return this.current;
  }

  /** 動いているかを確かめ、止まっていれば起動する。起動できなければ、少し間をおいてから試し直す。確かめている途中なら、その結果を待つ。 */
  ensure(): Promise<LiaisonState> {
    this.running ??= this.check().finally(() => {
      this.running = null;
    });
    return this.running;
  }

  /**
   * `GET /notices` の `gen`（待つコマンドを書いた連絡係のマーク）が、今の連絡係のものか。起動し直す前の連絡係の待つコマンドは受けない（den が 410 を返し、待つコマンドが終わる）。
   * マークを持たない（まだ起動していない、`liaison.json` のフィールドが合わない）間は、どれも受ける。
   */
  accepts(gen: string | null): boolean {
    if (this.pending !== null) return gen === this.pending;
    return this.gen === null || gen === this.gen;
  }

  private async check(): Promise<LiaisonState> {
    let held = false;
    try {
      if (this.jobId !== null) {
        const agents = await this.options.claude.agents();
        const pid = agents.find((agent) => agent.id === this.jobId)?.pid ?? null;
        if (pid !== null && this.isAlive(pid)) {
          if (this.since === 0) this.since = this.now();
          const polled = Math.max(this.options.polled?.() ?? 0, this.since);
          if (this.now() - polled < STALE_MS) {
            // プロンプトが変わったか日をまたいだら、GET /notices を待っている間に起動し直す
            const reason = this.hash !== this.wanted ? "起動の中身が変わった" : this.day !== localDay(this.now()) ? "日をまたいだ" : null;
            if (reason === null) return (this.current = "running");
            // 止めると決めたら、新しく起動し終わるまでお知らせを渡さない（止めかけの連絡係に渡して失わない）。
            // 待っていない（お知らせを送っている途中）か、決める間に渡していたら、次の見回りに回す
            if (this.options.hold && !(await this.options.hold())) return (this.current = "running");
            held = true;
            console.error(`liaison: ${reason}ので、再起動します`);
          } else {
            // 動いているが待つのをやめた（くり返しを忘れた、許可の確かめで止まったなど）。止めて新しく起動する
            console.error(`liaison: ${STALE_MS / 60_000} 分 GET /notices を呼んでいないので、再起動します`);
          }
          await this.options.claude.stop(this.jobId).catch((error) => console.error("liaison:", error));
        }
        // 止まった前のバックグラウンドセッションは一覧から外す（同じ名前の連絡係を残さない）
        await this.options.claude.rm(this.jobId).catch(() => undefined);
      }
      this.current = "stopped";
      if (this.now() < this.nextTry) return this.current;
      return await this.start();
    } finally {
      if (held) this.options.release?.();
    }
  }

  /**
   * 新しいマークで待つコマンドを書いて連絡係を起動し、`liaison.json` に保存し終えてからマークを確定させる。起動している間は新しいマークだけを受ける（前の連絡係の待ちは終わる）。
   * 保存できなければ、起動した連絡係を止める（den を起動し直したときに、覚えたマークと動いている連絡係のマークがずれないように）。
   */
  private async start(): Promise<LiaisonState> {
    const gen = crypto.randomUUID();
    this.pending = gen;
    let job: string | null = null;
    try {
      await mkdir(this.options.cwd, { recursive: true, mode: 0o700 });
      await ensureTrusted(this.options.claudeConfig, this.options.cwd);
      await Bun.write(join(this.options.cwd, WAIT_SCRIPT), waitScript(this.options.socket, gen, this.options.cwd));
      job = await this.options.claude.start({
        cwd: this.options.cwd,
        name: LIAISON_NAME,
        debugFile: this.options.debugFile,
        appendSystemPrompt: liaisonPrompt(),
        prompt: LIAISON_HELLO,
        model: LIAISON_MODEL,
        tools: [...LIAISON_TOOLS],
        allowedTools: [...LIAISON_ALLOWED],
        remoteControl: false,
        settings: { ...LIAISON_SETTINGS },
      });
      const day = localDay(this.now());
      await this.save({ job_id: job, day, hash: this.wanted, gen });
      this.jobId = job;
      this.day = day;
      this.hash = this.wanted;
      this.gen = gen;
      this.since = this.now();
      this.nextTry = 0;
      return (this.current = "running");
    } catch (error) {
      this.nextTry = this.now() + RETRY_MS;
      console.error("liaison:", error);
      if (job !== null) {
        // 起動したが覚えられなかった。止めて一覧から外し、次に試すときに起動し直す
        await this.options.claude.stop(job).catch((stopError) => console.error("liaison:", stopError));
        await this.options.claude.rm(job).catch(() => undefined);
      }
      this.jobId = null;
      return this.current;
    } finally {
      this.pending = null;
    }
  }

  /** `liaison.json` を読む。起動する前に `accepts` が答えられるよう、作るときに読む。 */
  private load(): void {
    try {
      const saved: unknown = JSON.parse(readFileSync(this.options.file, "utf8"));
      const row = (typeof saved === "object" && saved !== null ? saved : {}) as { job_id?: unknown; day?: unknown; hash?: unknown; gen?: unknown };
      // job_id が読めれば、動いている連絡係を覚える（2 つ目を起動しない）。ほかのフィールドが合わなければ null にし、見回りで止めて起動し直す
      this.jobId = typeof row.job_id === "string" && row.job_id ? row.job_id : null;
      const valid = typeof row.day === "string" && typeof row.hash === "string" && typeof row.gen === "string" && row.gen !== "";
      this.day = valid ? (row.day as string) : null;
      this.hash = valid ? (row.hash as string) : null;
      this.gen = valid ? (row.gen as string) : null;
    } catch {
      this.jobId = null; // まだない
    }
  }

  private async save(saved: Saved): Promise<void> {
    await mkdir(dirname(this.options.file), { recursive: true, mode: 0o700 });
    await Bun.write(this.options.file, `${JSON.stringify(saved)}\n`);
  }
}

/** den の手元の時刻の日付（YYYY-MM-DD）。0 時で替わる。 */
export function localDay(at: number): string {
  const d = new Date(at);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/**
 * 連絡係へのプロンプト（システムプロンプト）とチャットの最初の文、待つコマンド（マークを除く）、モデル、ツール、`--settings` の設定の SHA-256。動いている連絡係を起動したときのものと比べる。
 * `dir` は連絡係のディレクトリ（待つコマンドがお知らせを書く場所）。
 */
export function liaisonHash(socket: string, dir: string): string {
  // プロンプトを作れない（md の書き損じ）ときは md の生の文で求める。起動するときに作れず、起動だけが失敗する（den は止めない）
  let prompt: string;
  try {
    prompt = liaisonPrompt();
  } catch {
    prompt = liaisonText;
  }
  // 指示の渡し方（システムプロンプトか、チャットの最初か）も入れる。渡し方を変えたら、文が同じでも起動し直す
  const parts = [PROMPT_VIA, prompt, LIAISON_HELLO, waitScript(socket, "", dir), LIAISON_MODEL, LIAISON_TOOLS.join(","), LIAISON_ALLOWED.join(","), JSON.stringify(LIAISON_SETTINGS)];
  return new Bun.CryptoHasher("sha256").update(JSON.stringify(parts)).digest("hex");
}

/** 待つコマンドがお知らせを書くファイル。マークごとに分ける（前の連絡係の待ちと書き合わない）。 */
export function waitOut(dir: string, gen: string): string {
  return join(dir, `notices-${gen}.out`);
}

/**
 * 連絡係が裏で走らせる、待つコマンド。お知らせが届くまで `GET /notices` を呼び直し、届いたら出して終わる。den に届かないときは 5 秒おいて呼び直す。
 * `gen` は連絡係のマーク。den が 410 を返したら（起動し直した後の、前の連絡係の待つコマンド）、何も出さずに終わる。お知らせは `dir` のマークごとのファイル（`waitOut`）に書き、出したら消す。
 * 走っている間にファイルを書き直されても（起動し直した）続きを読み違えないよう、全体を 1 行の 1 つのコマンドにする。
 * 許可の確かめ（`Bash(sh notices.sh)`）に 1 つのコマンドで合うよう、ファイルにして渡す。
 */
export function waitScript(socket: string, gen: string, dir: string): string {
  const out = waitOut(dir, gen);
  return [
    "#!/bin/sh",
    `{ until code=$(curl -s -m 70 -o '${out}' -w '%{http_code}' --unix-socket '${socket}' 'http://den/notices?wait=50&gen=${gen}'); [ "$code" = 410 ] && { rm -f '${out}'; exit 0; }; [ "$code" = 200 ] && grep -q '"to"' '${out}'; do sleep 5; done; cat '${out}'; rm -f '${out}'; exit 0; }`,
    "",
  ].join("\n");
}

/**
 * 連絡係へのプロンプト（`prompts/liaison.md`。システムプロンプトに足す）。いつもまずツールを呼び、待つコマンドが走っていなければ裏で走らせ、走り終えたらお知らせをすべて送ってから走らせ直す。
 * チャットへの返事は、番の終わりにさえずり（`LIAISON_CHIRPS`）のどれか 1 つだけにさせる。システムプロンプトはコンテキスト圧縮の後でも残り、会話の履歴は残らないことがあるので、履歴に頼らずいつ読んでも同じに動ける形で書く。
 */
export function liaisonPrompt(): string {
  return fillPrompt(liaisonText, { script: WAIT_SCRIPT, chirps: LIAISON_CHIRPS.map((c) => `「${c}」`).join("") });
}

function processAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}
