/**
 * den の設定（`~/.config/den/`）。リポジトリの一覧とコマンドフィルター（`repos.json`・`filter.md`・`filter.toml`）、オン・オフのファイル（`*.switch`）、人格の一覧（`personas.json`）、
 * 人格ごとの直近の日記（`handoffs/<id>.md`）、リポジトリごとの人格のメモリ（`memory/<短縮名>/`）を git のリポジトリに集め、1 日に 1 回コミットする。
 * GitHub のリポジトリにつなげば、コミットの後に push してバックアップする（`den backup`）。
 */
import { chmod, mkdir, readdir, readFile, rename, rm } from "node:fs/promises";
import { dirname, join, relative, sep } from "node:path";

import type { RunResult } from "../maintenance/doctor.ts";
import { DenError } from "../state/errors.ts";
import { FILTER_FILES } from "../filter/filter-files.ts";
import { SWITCH_FILES } from "../filter/switch-file.ts";
import { isDir, isFile, writeAtomic } from "./fs-util.ts";
import { githubRepoOf } from "./repos.ts";
import type { PersonaRecord } from "../state/store.ts";

/** 設定の git に入れる、決まった名前のファイル。ほかに `handoffs/<id>.md` と `.gitignore` を入れる。 */
export const CANON_FILES = ["repos.json", FILTER_FILES.examples, FILTER_FILES.rules, ...Object.values(SWITCH_FILES), "personas.json"] as const;

/** 手元（git の外）に残す、人格ごとの日時付きの日記の数。 */
export const HANDOFF_KEEP = 5;

/** 設定の `.gitignore`。決まったファイルと `handoffs/*.md` と `reports/*.md` と `reporters/*.md` と `memory/<短縮名>/` の下のファイルのほかは外す。den が持ち、違えば書き直す。 */
export const CANON_GITIGNORE = `# den が書く。決まったファイルのほかは git に入れない
/*
!/.gitignore
${CANON_FILES.map((name) => `!/${name}`).join("\n")}
!/handoffs/
/handoffs/*
!/handoffs/*.md
!/reports/
/reports/*
!/reports/*.md
!/reporters/
/reporters/*
!/reporters/*.md
!/memory/
/memory/*
!/memory/*/
`;

/** git を `cwd` で動かす。`args` は `git` を含まない。`timeoutMs` を過ぎたら止める。`signal` が止まったら、子も含めて止める（取り込みの clone）。 */
export type GitRun = (args: string[], cwd: string, options: { timeoutMs: number; signal?: AbortSignal }) => Promise<RunResult>;

/** `den init` の前から設定のディレクトリにあってよいもの（git に入れない、den serve の環境の値）。 */
export const INIT_KEEP = ["den.env"];
/** 取り込み（`den init --sync`）の clone を待つ上限（メモリのファイルが多くても終わるように、リポジトリの clone と同じ）。 */
const CLONE_TIMEOUT_MS = 10 * 60_000;
/** 上限で止めた clone の git が終わるのを待つ上限。 */
const STOP_GRACE_MS = 5_000;

/** gh を動かす。`args` は `gh` を含まない。`timeoutMs` を過ぎたら止める。実行ファイルがなければ `code` が `ENOENT` のエラーを投げる。 */
export type GhRun = (args: string[], options: { timeoutMs: number }) => Promise<RunResult>;

/** push のほかの git を待つ上限。 */
const GIT_TIMEOUT_MS = 30_000;
/** push を待つ上限。 */
const PUSH_TIMEOUT_MS = 60_000;
/** den が書くコミットのメッセージの頭。最後にコミットした日は、これで始まるコミットから読む。 */
export const CANON_MESSAGE_PREFIX = "den: ";
/** 上限を過ぎた git の結果の終了コード（`timeout` コマンドと同じ）。 */
const TIMEOUT_CODE = 124;
/** den のコミットの件名。日付を取り出す。 */
const CANON_SUBJECT = /^den: (\d{4}-\d{2}-\d{2})$/;
/** 利用者の全体設定に左右されずにコミットする（署名しない、フックを動かさない）。 */
const COMMIT_CONFIG = ["-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null"];
/** git に名前とメールが設定されていなければ、コミットに使う den の既定。 */
export const CANON_AUTHOR = { name: "den", email: "den@localhost" };

/** 設定の `personas.json` の 1 行。人格を戻すのに要るフィールドだけを持ち、見回りで変わるフィールド（バックグラウンドセッション、読み取り位置、ひと眠りの依頼など）は持たない。 */
export type CanonPersona = Pick<PersonaRecord, "id" | "repo" | "role" | "group" | "origin" | "offByHand" | "sessionId" | "model">;

/** モデル（`model`）は選んだ人格だけに書く。 */
export function canonPersonas(records: PersonaRecord[]): CanonPersona[] {
  return records
    .map(({ id, repo, role, group, origin, offByHand, sessionId, model }) => ({ id, repo, role, group, origin, offByHand, sessionId, ...(model ? { model } : {}) }))
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

export type CommitResult = { committed: boolean; files: string[] };

export type CanonOptions = {
  dir: string;
  run: GitRun;
  /** push のほかの git を待つ上限。既定は `GIT_TIMEOUT_MS`。 */
  timeoutMs?: number;
  /** push を待つ上限。既定は `PUSH_TIMEOUT_MS`。 */
  pushTimeoutMs?: number;
  /** 取り込み（`importFrom`）の clone を待つ上限。既定は `CLONE_TIMEOUT_MS`。 */
  cloneTimeoutMs?: number;
  /** `gh` を動かす（`args` は `gh` を含まない。場所は問わない）。GitHub のリポジトリにつなぐときに使う。なければつなげない（`unavailable`）。 */
  gh?: GhRun;
};

/** 設定の GitHub のリポジトリの公開範囲。 */
export type CanonVisibility = "private" | "public";

/** 設定のつなぎ先（最初のリモート）。`repo` は GitHub の owner/repo（GitHub でなければ null）。 */
export type CanonRemote = { name: string; url: string; repo: string | null };

/** 設定をつないだ結果。`created` は GitHub のリポジトリを作ったか。`replaced` はほかのつなぎ先から付け替えたか。 */
export type CanonConnected = { remote: CanonRemote; created: boolean; visibility: CanonVisibility; replaced: boolean };

/** 最後に送れた様子を書く、設定の `.git` の下のファイル（git には入らない）。 */
const PUSH_RECORD = "den-push.json";
/**
 * 送った様子の記録。`repo` は送った先（`pushKey`。つなぎ替えたら読まない）、`commit` と `at` は最後に送れたコミットと時刻（エポックからのミリ秒。まだなければ null）、
 * `error` と `retry_at` は最後に送れなかったときの理由と送り直す時刻（送れたら null）。
 */
export type PushRecord = { repo: string; commit: string | null; at: number | null; error: string | null; retry_at: number | null };

/** git push の失敗。`retryAt` は送り直す時刻（失敗した時刻から決める）。 */
export class CanonPushError extends Error {
  constructor(
    message: string,
    readonly retryAt: number,
  ) {
    super(message);
  }
}

/** 記録とつなぎ先を比べる鍵。GitHub なら owner/repo（小文字。https と ssh を替えても同じ）、ほかは URL。 */
function pushKey(remote: CanonRemote): string {
  return remote.repo?.toLowerCase() ?? remote.url;
}

/**
 * 設定を GitHub に送った様子（`get_backup` の `push`）。`state` は次のどれか。
 * - `no_commits`: まだコミットがなく、送るものがない（つないだ直後など）。次のコミットの後に送る。
 * - `pending`: 最後に送れなかった。`error` に理由、`retry_at` に送り直す時刻。
 * - `unsent`: 送っていないコミットがあり、次の見回りで送る（コミットの直後など）。
 * - `pushed`: 今のコミットまで送れている。
 * - `paused`: 送るのを止めていて（`sync` が false）、送っていないコミットがある（送れなかった失敗があっても `pending` にしない）。再開したら送る。
 * `pushed_at` は今のつなぎ先に最後に送れた時刻（まだなければ null）。時刻はエポックからのミリ秒。
 */
export type CanonPushState = {
  state: "no_commits" | "pending" | "unsent" | "pushed" | "paused";
  pushed_at: number | null;
  error: string | null;
  retry_at: number | null;
};

/** 設定を GitHub に送るか（ON/OFF）を書く、設定の `.git/config` の鍵。 */
const SYNC_KEY = "den.sync";

/** つなぐときに足すリモートの名前。 */
export const CANON_REMOTE = "origin";
/** GitHub の owner/repo の形。 */
const FULL_NAME = /^[A-Za-z0-9-]+\/[A-Za-z0-9_.-]+$/;
/** `gh` を待つ上限。 */
const GH_TIMEOUT_MS = 60_000;

export class Canon {
  constructor(private readonly options: CanonOptions) {}

  get dir(): string {
    return this.options.dir;
  }

  /** 人格の直近の日記 `handoffs/<id>.md` のパス。 */
  handoffFile(id: string): string {
    return join(this.options.dir, "handoffs", `${id}.md`);
  }

  /** 人格の直近の日記 `handoffs/<id>.md` を上書きする（`0600`）。 */
  async writeHandoff(id: string, text: string): Promise<string> {
    const file = this.handoffFile(id);
    await mkdir(dirname(file), { recursive: true, mode: 0o700 });
    await writeAtomic(file, text, 0o600);
    return file;
  }

  /** 直近の日記 `handoffs/<id>.md` のうち、`keep` にない id のものを消す。消したファイルを返す。`handoffs/` がなければ何もしない。 */
  async pruneHandoffs(keep: ReadonlySet<string>): Promise<string[]> {
    const dir = join(this.options.dir, "handoffs");
    const old = (await namesIn(dir))
      .filter((name) => name.endsWith(".md") && !keep.has(name.slice(0, -".md".length)))
      .map((name) => join(dir, name));
    for (const file of old) await rm(file, { force: true });
    return old;
  }

  /**
   * den が書いた最後のコミット（件名が `den: <YYYY-MM-DD>`）の日付。コミットの時刻ではなく件名から読む（rebase などで時刻が替わっても食い違わない）。
   * リポジトリかそのコミットがなければ null。git が失敗したら失敗にする。
   */
  async lastCommitDay(): Promise<string | null> {
    if ((await this.head()) === null) return null;
    const result = await this.must(["log", "--format=%s", `--grep=^${CANON_MESSAGE_PREFIX}`]);
    // --grep は本文のどの行の頭でも当たるので、件名で選び直す
    for (const subject of result.stdout.split("\n")) {
      const day = CANON_SUBJECT.exec(subject.trim())?.[1];
      if (day) return day;
    }
    return null;
  }

  /** 今のコミット（HEAD）。リポジトリかコミットがなければ null。git が失敗したら失敗にする。 */
  async head(): Promise<string | null> {
    if (!(await isDir(join(this.options.dir, ".git")))) return null;
    const head = await this.git(["rev-parse", "--verify", "-q", "HEAD"]);
    if (head.code === 0) return head.stdout.trim() || null;
    if (head.code === 1) return null;
    throw new Error(`git rev-parse: ${head.stderr.trim() || `終了コード ${head.code}`}`);
  }

  /**
   * 設定をコミットする。なければ `git init` し（`.git` は `0700`）、`.gitignore` と `personas.json` を書き、決まったファイルだけを索引に載せる。変わりがなければコミットしない。
   * 一度でも起動した人格（`sessionId` を持つ）がいなければ、`personas.json` は書き換えず、`handoffs/<id>.md` は設定の `personas.json` にいる id のものを入れる
   * （設定から戻す途中の den が、見回りで作っただけの記録で上書きしない）。そうでなければ、`handoffs/<id>.md` は人格の一覧にいる id のものだけを入れる。
   */
  async commit(personas: CanonPersona[], message: string): Promise<CommitResult> {
    const dir = this.options.dir;
    await this.init();
    const ignore = join(dir, ".gitignore");
    if ((await Bun.file(ignore).text().catch(() => null)) !== CANON_GITIGNORE) await writeAtomic(ignore, CANON_GITIGNORE);
    const list = join(dir, "personas.json");
    const started = personas.some((persona) => persona.sessionId);
    if (started) await writeAtomic(list, `${JSON.stringify(personas, null, 2)}\n`);
    const ids = new Set((started ? personas : await readPersonas(list)).map((persona) => persona.id));

    const files = [".gitignore", ...(await this.present(ids))];
    // 索引を決まったファイルだけにする（消えたファイルも、外したファイルも索引から外れる）
    await this.must(["rm", "-r", "--cached", "-q", "--ignore-unmatch", "--", "."]);
    await this.must(["add", "--", ...files]);
    const diff = await this.git(["diff", "--cached", "--quiet"]);
    if (diff.code !== 0 && diff.code !== 1) throw new Error(`git diff: ${diff.stderr.trim() || `終了コード ${diff.code}`}`);
    const committed = diff.code === 1;
    if (committed) await this.must([...COMMIT_CONFIG, ...(await this.authorConfig()), "commit", "-q", "-m", message]);
    return { committed, files };
  }

  /**
   * 設定のディレクトリがまだないか、空か（`den init` が打てるか）。`den.env`（`INIT_KEEP`。git に入れない、den serve の環境の値）だけなら空とみなす。
   * ディレクトリでないものがあれば false。
   */
  async isEmpty(): Promise<boolean> {
    return (await this.entries()) !== null;
  }

  /** 設定のディレクトリの中の、`den init` の前からあってよいもの（`INIT_KEEP`）。まだなければ空。ほかのものがあるか、ディレクトリでなければ null。 */
  private async entries(): Promise<string[] | null> {
    try {
      const names = await readdir(this.options.dir);
      return names.every((name) => INIT_KEEP.includes(name)) ? names : null;
    } catch (error) {
      if ((error as { code?: string }).code === "ENOENT") return [];
      if ((error as { code?: string }).code === "ENOTDIR") return null;
      throw error;
    }
  }

  /** 設定のディレクトリがまだないか空でなければ `conflict`（`den init` は内容のある設定を上書きしない）。 */
  private async requireEmpty(): Promise<void> {
    if (!(await this.isEmpty())) throw new DenError("conflict", `${this.options.dir} にはもうファイルがあります。den init は、まだないか空（den.env だけも）のときだけ実行できます`);
  }

  /** 空の設定を作る（`den init`）。ディレクトリ（`0700`）と git のリポジトリ（`.git` は `0700`）。まだないか空でなければ `conflict`。 */
  async create(): Promise<void> {
    await this.requireEmpty();
    await this.init();
  }

  /**
   * GitHub のリポジトリ `fullName`（owner/repo。末尾の `.git` は落とす）の設定を、設定のディレクトリに clone して取り込む（`den init --sync`）。
   * つなぎ先は `origin`（URL は gh の `git_protocol` が `ssh` なら ssh、ほかは https）で、送るのを ON にする（`den.sync`）。
   * 設定のディレクトリがまだないか空でなければ `conflict`、リポジトリがなければ（404）`not_found`、gh と clone の失敗は `github_failed`、gh がなければ `unavailable`。
   * clone は設定のディレクトリの隣の一時ディレクトリにしてから内容を移す（前からある `den.env` はそのまま）。clone は `cloneTimeoutMs`（既定 10 分）まで待ち、過ぎたら git を止めてから片付ける。
   * 取り込んだ日記（`handoffs/*.md`）は `0600`、ディレクトリと `.git` は `0700` にする。
   * `then` は取り込んだ後の続き（den の人格の記録を戻すなど）。clone から `then` までのどこで失敗しても、取り込んだものを片付けて（前からあった `den.env` は残し、
   * ディレクトリがなかったら消す）、失敗にする。返すのは、つなぎ先と取り込んだコミット（空のリポジトリなら null）と `then` の結果。
   */
  async importFrom<T = void>(fullName: string, then?: (imported: { remote: CanonRemote; head: string | null }) => Promise<T>): Promise<{ remote: CanonRemote; head: string | null; then: T | undefined }> {
    const name = fullName.trim().replace(/\.git$/i, "");
    if (!FULL_NAME.test(name)) throw new DenError("invalid", `owner/repo のパターンではありません: ${fullName}`);
    await this.requireEmpty();
    const view = await this.ghMust(["api", "-i", `repos/${name}`]);
    const response = apiResponse(view.stdout);
    if (response?.status === 404) throw new DenError("not_found", `${name} は GitHub にありません（gh のアカウントから見えません）`);
    const urls = response?.status === 200 ? repoUrls(response.body) : null;
    if (!urls) throw new DenError("github_failed", `${name} を確かめられません: ${firstLine(view.stderr || view.stdout)}`);
    const protocol = await this.ghMust(["config", "get", "git_protocol"]);
    const url = protocol.code === 0 && protocol.stdout.trim() === "ssh" ? urls.ssh : urls.https;

    const dir = this.options.dir;
    const existed = await isDir(dir);
    const kept = (await this.entries()) ?? [];
    const temp = `${dir}.init-${process.pid}`;
    try {
      await mkdir(temp, { recursive: true, mode: 0o700 });
      await this.cloneInto(name, url, temp);
      await mkdir(dir, { recursive: true, mode: 0o700 });
      for (const entry of await readdir(temp)) await rename(join(temp, entry), join(dir, entry));
      await rm(temp, { recursive: true, force: true });
      await chmod(dir, 0o700);
      await chmod(join(dir, ".git"), 0o700);
      await this.setSync(true);
      for (const file of await namesIn(join(dir, "handoffs"))) await chmod(join(dir, "handoffs", file), 0o600);
      const remote = await this.remote();
      if (!remote) throw new Error(`${name} を clone しましたが、リモートを読めません`);
      const imported = { remote, head: await this.head() };
      return { ...imported, then: then ? await then(imported) : undefined };
    } catch (error) {
      await this.removeImport(temp, existed, kept);
      throw error;
    }
  }

  /**
   * `url` を `temp` に clone する。上限（`cloneTimeoutMs`）を過ぎたら git を止め（子のプロセスも）、終わるのを待ってから `github_failed`（片付けは呼んだ側）。
   * 止めた git が書き続けている間に片付けると、後から書かれたものが残る。
   */
  private async cloneInto(name: string, url: string, temp: string): Promise<void> {
    const timeoutMs = this.options.cloneTimeoutMs ?? CLONE_TIMEOUT_MS;
    const stopper = new AbortController();
    const timer = setTimeout(() => stopper.abort(), timeoutMs);
    const stopped = new Promise<"timeout">((done) => stopper.signal.addEventListener("abort", () => done("timeout"), { once: true }));
    const running = this.options.run(["clone", "-q", "--", url, "."], temp, { timeoutMs, signal: stopper.signal });
    try {
      const result = await Promise.race([running, stopped]);
      if (result === "timeout" || stopper.signal.aborted) {
        await Promise.race([running.catch(() => undefined), Bun.sleep(STOP_GRACE_MS)]);
        throw new DenError("github_failed", `${name} の clone が ${Math.round(timeoutMs / 60_000) || 1} 分で終わらないので中断しました`);
      }
      if (result.code !== 0) throw new DenError("github_failed", `${name} を clone できません: ${firstLine(result.stderr || result.stdout)}`);
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * 失敗した取り込みを片付ける。一時ディレクトリを消し、設定のディレクトリは、前からあったもの（`kept`）のほかを消す。ディレクトリがなかったならディレクトリごと消す。
   * 消せなければログに出す。
   */
  private async removeImport(temp: string, existed: boolean, kept: string[]): Promise<void> {
    const dir = this.options.dir;
    try {
      await rm(temp, { recursive: true, force: true });
      if (!existed) await rm(dir, { recursive: true, force: true });
      else for (const name of await readdir(dir)) if (!kept.includes(name)) await rm(join(dir, name), { recursive: true, force: true });
    } catch (error) {
      console.error(`canon: 取り込みの作りかけ（${dir}）を消せません:`, error);
    }
  }

  /** 設定のディレクトリと git のリポジトリがなければ作る（`.git` は `0700`）。 */
  private async init(): Promise<void> {
    const dir = this.options.dir;
    await mkdir(dir, { recursive: true, mode: 0o700 });
    if (!(await isDir(join(dir, ".git")))) {
      await this.must(["init", "-q"]);
      await chmod(join(dir, ".git"), 0o700);
    }
  }

  /** 今のつなぎ先（最初のリモート）。リポジトリかリモートがなければ null。 */
  async remote(): Promise<CanonRemote | null> {
    if (!(await isDir(join(this.options.dir, ".git")))) return null;
    const name = (await this.must(["remote"])).stdout.split("\n").map((line) => line.trim()).find(Boolean);
    if (!name) return null;
    const url = (await this.must(["remote", "get-url", name])).stdout.trim();
    return { name, url, repo: githubRepoOf(url) };
  }

  /**
   * 設定を GitHub のリポジトリ `fullName`（owner/repo。末尾の `.git` は落とす）につなぐ。`visibility` は `private`（既定。null も）か `public`。
   * リポジトリがなければ（`gh api repos/<owner>/<repo>` が 404）`visibility` で作る。
   * あるリポジトリの公開範囲が `visibility` と違えば `conflict`（非公開のつもりで公開のリポジトリに送らない）。
   * 内容があれば、手元の設定がその続き（リモートの今のブランチが手元の HEAD の祖先）のときだけつなぐ。祖先が別なら `conflict`（履歴の違う所には push できない）。
   * ほかのリモートがあれば、`replace` なら付け替え（`replaced` が true）、そうでなければ `conflict`。付け替えは確かめが済んでから行い、途中で失敗したら前のつなぎ先を残す。
   * 同じリポジトリにつないでいれば、足し直さずに返す。push はしない。gh がなければ `unavailable`。
   */
  async connect(fullName: string, visibility: unknown = "private", replace = false): Promise<CanonConnected> {
    const name = fullName.trim().replace(/\.git$/i, "");
    if (!FULL_NAME.test(name)) throw new DenError("invalid", `owner/repo のパターンではありません: ${fullName}`);
    const wanted = visibility ?? "private";
    if (wanted !== "private" && wanted !== "public") throw new DenError("invalid", "visibility は private か public です");
    // gh はどの場所でも動かせるが、remote add の前に設定の git を用意しておく
    await this.init();
    const current = await this.remote();
    const other = current !== null && current.repo?.toLowerCase() !== name.toLowerCase();
    if (other && !replace) {
      throw new DenError("conflict", `設定はもう ${current.repo ?? current.url}（${current.name}）にバックアップしています。リモートを替えるには、先に push を一時停止してください`);
    }

    const view = await this.ghMust(["api", "-i", `repos/${name}`]);
    const response = apiResponse(view.stdout);
    let created = false;
    let urls: { https: string; ssh: string };
    if (response?.status === 200) {
      const found = repoUrls(response.body);
      if (!found) throw new DenError("github_failed", `${name} の公開範囲を読めません`);
      if (found.visibility !== wanted) {
        throw new DenError("conflict", `${name} は${VISIBILITY_LABEL[found.visibility] ?? found.visibility}のリポジトリです（${VISIBILITY_LABEL[wanted]}のリポジトリをリモートに設定するよう頼まれました）`);
      }
      urls = found;
    } else if (response?.status === 404) {
      const made = await this.ghMust(["repo", "create", name, `--${wanted}`, "--description", "den の設定のバックアップ（~/.config/den/）"]);
      if (made.code !== 0) throw new DenError("github_failed", `${name} を作れません: ${firstLine(made.stderr || made.stdout)}`);
      created = true;
      urls = { https: `https://github.com/${name}.git`, ssh: `git@github.com:${name}.git` };
    } else {
      throw new DenError("github_failed", `${name} を確かめられません: ${firstLine(view.stderr || view.stdout)}`);
    }

    if (current && !other) return { remote: current, created, visibility: wanted, replaced: false };
    // gh の設定（git_protocol）に合わせて、ssh か https でつなぐ
    const protocol = await this.ghMust(["config", "get", "git_protocol"]);
    const url = protocol.code === 0 && protocol.stdout.trim() === "ssh" ? urls.ssh : urls.https;
    if (!created) await this.ensureFollows(name, url);
    if (current) await this.replaceRemote(current, url);
    else await this.must(["remote", "add", CANON_REMOTE, url]);
    // 前の記録は当てない（den の外でリモートを外し、同じ名前で作り直したリポジトリにつなぎ直したときも）。消せなくても、つないだことにする
    await this.forgetPush().catch((error: unknown) => console.error("canon: 前の push のステータスを消せません:", error));
    return { remote: { name: CANON_REMOTE, url, repo: githubRepoOf(url) ?? name }, created, visibility: wanted, replaced: current !== null };
  }

  /**
   * つなぎ先 `current` を外してから、`origin` の `url` を足す（外すと前のリポジトリの `refs/remotes/<名前>/*` も消える）。
   * 足せなければ、`current` を同じ名前と URL で足し直して戻し、失敗にする。
   */
  private async replaceRemote(current: CanonRemote, url: string): Promise<void> {
    await this.must(["remote", "remove", current.name]);
    try {
      await this.must(["remote", "add", CANON_REMOTE, url]);
    } catch (error) {
      await this.must(["remote", "add", current.name, current.url]).catch((undo: unknown) => console.error("canon: 前のリモートを戻せません:", undo));
      throw error;
    }
  }

  /**
   * あるリポジトリ `name`（URL は `url`）に、手元の設定をそのまま足して送れるかを確かめる。空ならよい。
   * 内容があれば、リモートの今のブランチ（push する先と同じ名前）が手元の HEAD の祖先のときだけよい（前に送っていたリポジトリなど）。
   * 手元にないコミットは、確かめるために取ってくる（`git fetch`。参照は作らない）。祖先が別（そのブランチがないも）なら `conflict`。
   * 手元の設定にまだコミットがない、ブランチの上にない（detached HEAD）ときも `conflict`。確かめる途中でリモートが動いた（取ってきたはずのコミットがない）なら `github_failed`。
   */
  private async ensureFollows(name: string, url: string): Promise<void> {
    const networkMs = this.options.pushTimeoutMs ?? PUSH_TIMEOUT_MS;
    const refs = await this.git(["ls-remote", url], networkMs);
    if (refs.code !== 0) throw new DenError("github_failed", `${name} を読めません: ${firstLine(refs.stderr || refs.stdout)}`);
    if (!refs.stdout.trim()) return;
    const unrelated = `${name} にはローカルの設定と別の履歴があります。空のリポジトリか、まだないリポジトリか、前にこの設定をバックアップしていたリポジトリを選んでください`;
    const head = await this.head();
    // 内容のあるリポジトリから設定を取り込むのは den init --sync（設定がまだないか空のときだけ）
    if (!head) throw new DenError("conflict", `${name} にはコミットがありますが、ローカルの設定にはまだコミットがないので、リモートに設定できません（そのリポジトリのバックアップから設定を取り込むのは、設定のディレクトリがまだないか空のときに den init --sync ${name} で行います）`);
    const symbolic = await this.git(["symbolic-ref", "-q", "--short", "HEAD"]);
    if (symbolic.code === 1) throw new DenError("conflict", `ローカルの設定がブランチの上にない（detached HEAD）ので、${name} の続きかを確かめられません`);
    if (symbolic.code !== 0) throw new Error(`git symbolic-ref: ${symbolic.stderr.trim() || `終了コード ${symbolic.code}`}`);
    const branch = symbolic.stdout.trim();
    const remoteHead = refs.stdout
      .split("\n")
      .map((line) => line.trim().split(/\s+/))
      .find(([, ref]) => ref === `refs/heads/${branch}`)?.[0];
    if (!remoteHead) throw new DenError("conflict", unrelated);
    if (remoteHead === head) return;
    if ((await this.git(["cat-file", "-e", `${remoteHead}^{commit}`])).code !== 0) {
      const fetched = await this.git(["fetch", "-q", "--no-tags", url, `refs/heads/${branch}`], networkMs);
      if (fetched.code !== 0) throw new DenError("github_failed", `${name} を読めません: ${firstLine(fetched.stderr || fetched.stdout)}`);
    }
    if (await this.isAncestor(name, remoteHead, head)) return;
    // リモートのほうが進んでいれば（手元の HEAD がリモートの祖先）、別の履歴とは文を分ける
    if (await this.isAncestor(name, head, remoteHead)) {
      throw new DenError("conflict", `${name} のほうがローカルの設定より進んでいます（別のホストから push されたなど）。このまま push すると拒否されるので、リモートに設定できません`);
    }
    throw new DenError("conflict", unrelated);
  }

  /**
   * `ancestor` が `descendant` の祖先か（同じも含む。`git merge-base --is-ancestor`）。
   * 128（比べるコミットが見つからない。ls-remote と fetch の間にリモートが動いたなど）は `github_failed`（もう一度つなげば確かめ直せる）。
   */
  private async isAncestor(name: string, ancestor: string, descendant: string): Promise<boolean> {
    const result = await this.git(["merge-base", "--is-ancestor", ancestor, descendant]);
    if (result.code === 0) return true;
    if (result.code === 1) return false;
    if (result.code === 128) throw new DenError("github_failed", `${name} の続きかを確かめられません（確かめる間にリモートが動いたかもしれません。もう一度リモートに設定してください）: ${firstLine(result.stderr)}`);
    throw new Error(`git merge-base: ${result.stderr.trim() || `終了コード ${result.code}`}`);
  }

  /**
   * 設定を GitHub に送るか（ON/OFF）。設定の `.git/config` の `den.sync` を真偽として読み（`--type=bool`。`no`・`off`・`0` なども OFF）、偽なら止めている。
   * 設定の git がないか、書いていなければ送る。git が失敗したら（真偽として読めない値も）失敗にする。
   */
  async sync(): Promise<boolean> {
    if (!(await isDir(join(this.options.dir, ".git")))) return true;
    const result = await this.git(["config", "--local", "--type=bool", "--get", SYNC_KEY]);
    if (result.code === 1) return true;
    if (result.code !== 0) throw new Error(`git config: ${result.stderr.trim() || `終了コード ${result.code}`}`);
    return result.stdout.trim() !== "false";
  }

  /** 設定を GitHub に送るか（ON/OFF）を `.git/config` に書く（den を起動し直しても残る。つなぎ先を外しても残る）。設定の git がなければ作る。 */
  async setSync(on: boolean): Promise<void> {
    await this.init();
    await this.must(["config", "--local", SYNC_KEY, on ? "true" : "false"]);
  }

  /** gh を動かす。gh がない（渡されていないか、実行ファイルがない）なら null。 */
  private async gh(args: string[]): Promise<RunResult | null> {
    const gh = this.options.gh;
    if (!gh) return null;
    try {
      return await withTimeout(gh(args, { timeoutMs: GH_TIMEOUT_MS }), GH_TIMEOUT_MS);
    } catch (error) {
      if ((error as { code?: string }).code === "ENOENT") return null;
      throw error;
    }
  }

  /** gh を動かす。gh がなければ `unavailable`。 */
  private async ghMust(args: string[]): Promise<RunResult> {
    const result = await this.gh(args);
    if (!result) throw new DenError("unavailable", "gh がないので、設定のバックアップ先をリモートに設定できません");
    return result;
  }

  /** つなぎ先（最初のリモート）を外す。外したつなぎ先を返す（なければ null）。GitHub のリポジトリは消さない。 */
  async disconnect(): Promise<CanonRemote | null> {
    const current = await this.remote();
    if (current) await this.must(["remote", "remove", current.name]);
    return current;
  }

  /** GitHub の今のアカウント（`gh api user`）。gh がないか、読めなければ（gh を動かせないも）null。 */
  async account(): Promise<string | null> {
    const result = await this.gh(["api", "user", "--jq", ".login"]).catch(() => null);
    return result?.code === 0 ? result.stdout.trim() || null : null;
  }

  /**
   * つなぎ先の GitHub のリポジトリの今の公開範囲（`gh api repos/<owner>/<repo>`）。`private` か `public` のほかは null。
   * つなぎ先が GitHub でない、gh がない、問い合わせに失敗したときも null。
   */
  async visibility(remote: CanonRemote): Promise<CanonVisibility | null> {
    if (!remote.repo) return null;
    const result = await this.gh(["api", `repos/${remote.repo}`, "--jq", ".visibility"]).catch(() => null);
    if (result?.code !== 0) return null;
    const value = result.stdout.trim().toLowerCase();
    return value === "private" || value === "public" ? value : null;
  }

  /** 名前とメールのうち、git に設定されていないものを den の既定で渡す `-c`。 */
  private async authorConfig(): Promise<string[]> {
    const config: string[] = [];
    for (const [key, fallback] of [["user.name", CANON_AUTHOR.name], ["user.email", CANON_AUTHOR.email]] as const) {
      const result = await this.git(["config", "--get", key]);
      // 設定がなければ 1。ほかの失敗はコミットの側で分かる
      if (result.code === 1 || (result.code === 0 && !result.stdout.trim())) config.push("-c", `${key}=${fallback}`);
    }
    return config;
  }

  /**
   * リモートがあれば、最初のリモートに今のブランチを push する。push したリモートを返す（リモートかコミットがなければ null）。
   * 送った様子は `.git/den-push.json` に書く（`pushRecord`。den を起動し直しても残る）。記録を書けなくても、送れた・送れなかったことは変えない（ログに出す）。
   * - 送れたら、送った先・コミット・送れた時刻（`now()`）を書き、送り直し待ちを消す。前に送ったコミットが今と同じ（送る内容がない）なら時刻は変えない。
   *   書けなければ古い記録を消す（前の失敗の記録で送り直し待ちに見せない）。
   * - git push が失敗したら、前に送れたコミットと時刻を残して、理由と送り直す時刻（失敗した時刻の `retryMs` 後）を書き、`CanonPushError` を投げる。
   *   前に送ったコミットが今と同じ（もう送れている）なら、記録は書かない。
   */
  async push(now: () => number = Date.now, retryMs = 60 * 60_000): Promise<string | null> {
    const head = await this.head();
    if (!head) return null;
    const remote = await this.remote();
    if (!remote) return null;
    const before = await this.pushRecord(remote).catch((error: unknown) => {
      console.error("canon: push のステータスを読めません（書き直します）:", error);
      return null;
    });
    const sent = before?.commit === head;
    const result = await this.git(["push", "-q", remote.name, "HEAD"], this.options.pushTimeoutMs ?? PUSH_TIMEOUT_MS);
    if (result.code !== 0) {
      const error = new CanonPushError(`git push: ${result.stderr.trim() || `終了コード ${result.code}`}`, now() + retryMs);
      if (!sent) {
        await this.writePushRecord({ repo: pushKey(remote), commit: before?.commit ?? null, at: before?.at ?? null, error: error.message, retry_at: error.retryAt }).catch(
          (failure: unknown) => console.error("canon: push できなかったステータスを書けません:", failure),
        );
      }
      throw error;
    }
    try {
      await this.writePushRecord({ repo: pushKey(remote), commit: head, at: sent && before.at !== null ? before.at : now(), error: null, retry_at: null });
    } catch (failure) {
      console.error("canon: push のステータスを書けません（古いステータスを消します）:", failure);
      await this.forgetPush().catch((error: unknown) => console.error("canon: 古い push のステータスを消せません:", error));
    }
    return remote.name;
  }

  /** つなぎ先 `remote` に送った記録。まだないか、ほかのつなぎ先のもの（owner/repo で比べる）なら null。読めない・形が違えば失敗にする。 */
  async pushRecord(remote: CanonRemote): Promise<PushRecord | null> {
    const text = await readFile(this.pushFile(), "utf8").catch((error: unknown) => {
      if ((error as { code?: string }).code === "ENOENT") return null;
      throw error;
    });
    if (text === null) return null;
    const row = JSON.parse(text) as Record<string, unknown> | null;
    const textOrNull = (value: unknown) => value === null || typeof value === "string";
    const timeOrNull = (value: unknown) => value === null || typeof value === "number";
    if (
      !row ||
      typeof row !== "object" ||
      typeof row.repo !== "string" ||
      !textOrNull(row.commit) ||
      !timeOrNull(row.at) ||
      !textOrNull(row.error) ||
      !timeOrNull(row.retry_at)
    ) {
      throw new Error(`${this.pushFile()} のスキーマが違います`);
    }
    if (row.repo !== pushKey(remote)) return null;
    return row as PushRecord;
  }

  /** 送った記録を消す（つなぎ先を外したとき）。 */
  async forgetPush(): Promise<void> {
    await rm(this.pushFile(), { force: true });
  }

  private async writePushRecord(record: PushRecord): Promise<void> {
    await writeAtomic(this.pushFile(), `${JSON.stringify(record)}\n`, 0o600);
  }

  private pushFile(): string {
    return join(this.options.dir, ".git", PUSH_RECORD);
  }

  /**
   * 設定にある、git に入れるファイル（`.gitignore` を除く）。`handoffs/` は直下の `<id>.md` のうち、`ids` にいるものだけ。
   * `memory/` は、その下のディレクトリ（リポジトリごとのメモリの場所）の下のファイルすべて。
   */
  private async present(ids: Set<string>): Promise<string[]> {
    const dir = this.options.dir;
    const fixed: string[] = [];
    for (const name of CANON_FILES) {
      if (await isFile(join(dir, name))) fixed.push(name);
    }
    const names = await readdir(join(dir, "handoffs"), { withFileTypes: true }).catch(() => []);
    const handoffs = names
      .filter((entry) => entry.isFile() && entry.name.endsWith(".md") && ids.has(entry.name.slice(0, -".md".length)))
      .map((entry) => `handoffs/${entry.name}`)
      .sort();
    const memory = await readdir(join(dir, "memory"), { recursive: true, withFileTypes: true }).catch(() => []);
    const memories = memory
      .filter((entry) => entry.isFile())
      .map((entry) => relative(dir, join(entry.parentPath, entry.name)).split(sep).join("/"))
      // 直下のファイルはメモリの場所の外
      .filter((path) => path.split("/").length > 2)
      .sort();
    // 速報（#1051）とカスタムのレポーターの定義（#1062）は、直下の md だけ
    const topMarkdown = async (sub: string) =>
      (await readdir(join(dir, sub), { withFileTypes: true }).catch(() => []))
        .filter((entry) => entry.isFile() && entry.name.endsWith(".md"))
        .map((entry) => `${sub}/${entry.name}`)
        .sort();
    const reports = await topMarkdown("reports");
    const reporters = await topMarkdown("reporters");
    return [...fixed, ...handoffs, ...reports, ...reporters, ...memories];
  }

  /**
   * git を動かす。上限を過ぎたら、出力を待たずに失敗（`TIMEOUT_CODE`）を返す。
   * git の子のプロセス（push の ssh など）が出力の pipe を持ったまま残ると、`run` の結果は解けないことがある。
   */
  private git(args: string[], timeoutMs = this.options.timeoutMs ?? GIT_TIMEOUT_MS): Promise<RunResult> {
    return withTimeout(this.options.run(args, this.options.dir, { timeoutMs }), timeoutMs);
  }

  private async must(args: string[], timeoutMs?: number): Promise<RunResult> {
    const result = await this.git(args, timeoutMs);
    if (result.code !== 0) throw new Error(`git ${subcommand(args)}: ${result.stderr.trim() || `終了コード ${result.code}`}`);
    return result;
  }
}

/** 上限 `timeoutMs` を過ぎたら、結果を待たずに失敗（`TIMEOUT_CODE`）を返す。 */
async function withTimeout(running: Promise<RunResult>, timeoutMs: number): Promise<RunResult> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<RunResult>((resolve) => {
    timer = setTimeout(() => resolve({ code: TIMEOUT_CODE, stdout: "", stderr: `${timeoutMs / 1000} 秒で終わりません` }), timeoutMs);
  });
  try {
    return await Promise.race([running, late]);
  } finally {
    clearTimeout(timer);
  }
}

/** `gh api -i` の出力（ヘッダーとボディ）から、ステータスコードとボディの JSON を読む。ステータスの行がなければ null。ボディが JSON でなければ `body` は null。 */
function apiResponse(stdout: string): { status: number; body: unknown } | null {
  const text = stdout.replace(/\r\n/g, "\n");
  const status = /^HTTP\/[\d.]+ (\d{3})/.exec(text)?.[1];
  if (!status) return null;
  const at = text.indexOf("\n\n");
  let body: unknown = null;
  try {
    body = at < 0 ? null : JSON.parse(text.slice(at + 2));
  } catch {
    // ボディが読めなければ null
  }
  return { status: Number(status), body };
}

/** GitHub の REST のリポジトリ（`repos/<owner>/<repo>`）の、公開範囲と clone の URL。読めなければ null。 */
function repoUrls(body: unknown): { visibility: string; https: string; ssh: string } | null {
  const row = (body ?? {}) as Record<string, unknown>;
  const { visibility, clone_url: https, ssh_url: ssh } = row;
  return typeof visibility === "string" && typeof https === "string" && typeof ssh === "string" ? { visibility: visibility.toLowerCase(), https, ssh } : null;
}

const VISIBILITY_LABEL: Record<string, string> = { private: "非公開", public: "公開", internal: "組織内公開" };

function firstLine(text: string): string {
  return text.trim().split("\n")[0] ?? "";
}

/** git の引数のサブコマンド（前に付けた `-c <設定>` を飛ばす）。 */
export function subcommand(args: string[]): string {
  let at = 0;
  while (args[at] === "-c") at += 2;
  return args[at] ?? "";
}

/** 設定の `personas.json` の id を読む。なければ・読めなければ空。 */
async function readPersonas(file: string): Promise<Array<{ id: string }>> {
  const rows: unknown = await Bun.file(file).json().catch(() => []);
  return Array.isArray(rows) ? rows.filter((row): row is { id: string } => typeof row?.id === "string") : [];
}

/**
 * 手元の日時付きの日記（`<id>-<YYYYMMDD-HHMMSS>.md`）を、人格ごとに新しい `keep` 本まで残し、古いものから消す。消したファイルを返す。
 * id の後ろに `-` が続くほかの人格（`a` に対する `a--xxxx`）の日記は数えない。
 */
export async function trimHandoffs(dir: string, id: string, keep = HANDOFF_KEEP): Promise<string[]> {
  const pattern = new RegExp(`^${id.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}-\\d{8}-\\d{6}\\.md$`);
  const mine = (await readdir(dir)).filter((name) => pattern.test(name)).sort();
  const old = mine.slice(0, Math.max(0, mine.length - keep)).map((name) => join(dir, name));
  for (const file of old) await Bun.file(file).delete().catch(() => undefined);
  return old;
}

/** 手元の日時付きの日記（`<id>-<YYYYMMDD-HHMMSS>.md`）のうち、`keep` にない id のものを消す。消したファイルを返す。`dir` がなければ何もしない。 */
export async function pruneLocalHandoffs(dir: string, keep: ReadonlySet<string>): Promise<string[]> {
  const old = (await namesIn(dir))
    .filter((name) => {
      const id = /^(.+)-\d{8}-\d{6}\.md$/.exec(name)?.[1];
      return id !== undefined && !keep.has(id);
    })
    .map((name) => join(dir, name));
  for (const file of old) await rm(file, { force: true });
  return old;
}

/** `dir` の直下のファイルの名前（名前の順）。`dir` がなければ空。 */
async function namesIn(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true }).catch((error: unknown) => {
    if ((error as { code?: string }).code === "ENOENT") return [];
    throw error;
  });
  return entries.filter((entry) => entry.isFile()).map((entry) => entry.name).sort();
}
