import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { type GhRun, type GitRun, subcommand } from "../src/config/canon.ts";
import { githubRepoOf } from "../src/config/repos.ts";

/**
 * 正本のテストに使う git の代わり。den が呼ぶ形（`init`・`rm -r --cached`・`add -- <ファイル>`・`diff --cached --quiet`・`commit`・`remote`（`add`・`get-url`・`remove` も）・`push`・`rev-parse --verify HEAD`・
 * `log --format=%s --grep`・`config`（`--get` と書き込み）・つなぐときの祖先の確かめ（`ls-remote`・`symbolic-ref`・`cat-file -e`・`fetch`・`merge-base --is-ancestor`）・取り込み（`clone`））だけを真似る。前に付けた `-c <設定>` は飛ばして読み、コミットには `-c` の設定を残す。
 * 索引は `add` で渡したファイルの内容、コミットは索引のコピーとして持つ。
 */
export class FakeGit {
  calls: string[][] = [];
  /** コミットごとの、パスから内容と、コミットに付けた `-c` の設定。古い順。 */
  commits: Array<{ message: string; at: number; files: Record<string, string>; config?: string[] }> = [];
  pushes: string[][] = [];
  remotes: string[] = [];
  /** リモートの名前から URL（`remote get-url`）。 */
  urls: Record<string, string> = {};
  /** `git config --get` で返す設定（利用者の全体設定）。なければ設定がない（終了コード 1）。 */
  config: Record<string, string> = { "user.name": "利用者", "user.email": "user@example.com" };
  /** 次の push を失敗させる。 */
  pushFailure: string | null = null;
  /** あれば push の始めに呼ぶ（push の間に時計を進めるなど）。 */
  beforePush: (() => void) | null = null;
  /** あれば `rev-parse` をこの文で失敗させる。 */
  revParseFailure: string | null = null;
  /** あれば `log` をこの文で失敗させる。 */
  logFailure: string | null = null;
  /** この git の呼び出し（サブコマンド）は結果を返さない（固まった git）。 */
  hang = new Set<string>();
  private index: Record<string, string> = {};

  constructor(private readonly now: () => number) {}

  /** 呼び出しごとの待つ上限（`calls` と同じ順）。 */
  timeouts: number[] = [];

  /** GitHub にあるリポジトリ（owner/repo から公開範囲 `PRIVATE`・`PUBLIC`）。`gh repo create` で増える。 */
  github: Record<string, string> = {};
  /** `gh` の呼び出し。 */
  ghCalls: string[][] = [];
  /** `gh config get git_protocol` の値。 */
  protocol = "https";
  /** あれば `gh` をこの文で失敗させる。 */
  ghFailure: string | null = null;

  /** 手元と別の履歴のある（空でない）GitHub のリポジトリ（owner/repo）。`ls-remote` が参照を返す。 */
  nonEmpty = new Set<string>();
  /** GitHub のリポジトリ（owner/repo）の main の先頭。push で手元の HEAD になる。 */
  remoteHeads: Record<string, string> = {};
  /** `fetch` で取ってきた、手元の履歴にないコミット。 */
  private fetched = new Set<string>();
  /** true なら HEAD がブランチの上にない（`symbolic-ref` が 1）。 */
  detached = false;
  /** true なら `fetch` は通るがコミットを取れない（確かめる間にリモートが動いた）。 */
  fetchMisses = false;
  /** true なら次の `remote add` を 1 回だけ失敗させる（前のつなぎ先を足し直して戻すのは通す）。 */
  remoteAddFailure = false;
  /** あれば `config --get den.sync`（送るかの ON/OFF を読む）をこの文で失敗させる。 */
  syncReadFailure: string | null = null;
  /** true なら gh の実行ファイルがない（`code` が `ENOENT` のエラーを投げる）。 */
  ghMissing = false;
  /** あれば gh を動かせない（ENOENT でないエラーを投げる）。 */
  ghThrow: string | null = null;

  /** GitHub のリポジトリ（owner/repo）の内容（パスから内容）。`clone` で書き出し、1 つのコミットにする。ないリポジトリは空。 */
  contents: Record<string, Record<string, string>> = {};
  /** あれば `clone` を、ファイルを 1 つ書いてからこの文で失敗させる。 */
  cloneFailure: string | null = null;

  /** `gh` の代わり。`api -i repos/<owner>/<repo>`・`repo create`・`config get git_protocol`・`api user` だけを真似る。 */
  gh: GhRun = async (args) => {
    this.ghCalls.push(args);
    if (this.ghMissing) throw Object.assign(new Error("ENOENT: no such file or directory, posix_spawn 'gh'"), { code: "ENOENT" });
    if (this.ghThrow) throw new Error(this.ghThrow);
    const ok = (stdout = "") => ({ code: 0, stdout, stderr: "" });
    if (this.ghFailure) return { code: 1, stdout: "", stderr: this.ghFailure };
    const [group, sub, name] = args;
    if (group === "api" && sub === "-i") {
      const repo = name!.slice("repos/".length);
      const visibility = this.github[repo];
      if (visibility === undefined) return { code: 1, stdout: 'HTTP/2.0 404 Not Found\r\nContent-Type: application/json\r\n\r\n{"message":"Not Found"}', stderr: "gh: Not Found (HTTP 404)" };
      const body = { full_name: repo, visibility, clone_url: `https://github.com/${repo}.git`, ssh_url: `git@github.com:${repo}.git` };
      return ok(`HTTP/2.0 200 OK\r\nContent-Type: application/json\r\n\r\n${JSON.stringify(body)}`);
    }
    if (group === "repo" && sub === "create") {
      this.github[name!] = args.includes("--public") ? "public" : "private";
      return ok(`https://github.com/${name}\n`);
    }
    if (group === "config") return ok(`${this.protocol}\n`);
    if (group === "api" && sub?.startsWith("repos/")) {
      // `api repos/<owner>/<repo> --jq .visibility`
      const visibility = this.github[sub.slice("repos/".length)];
      return visibility === undefined ? { code: 1, stdout: "", stderr: "gh: Not Found (HTTP 404)" } : ok(`${visibility}\n`);
    }
    if (group === "api") return ok("someone\n");
    return { code: 1, stdout: "", stderr: `unknown: gh ${args.join(" ")}` };
  };

  /** `signal` で止めた呼び出し（サブコマンド）。 */
  aborted: string[] = [];

  run: GitRun = async (all, cwd, { timeoutMs, signal }) => {
    this.calls.push(all);
    this.timeouts.push(timeoutMs);
    const name = subcommand(all);
    const config = all.slice(0, all.indexOf(name));
    const args = all.slice(config.length);
    // 固まった git は、signal を渡されていれば止めたときに終わる
    if (this.hang.has(name)) {
      return new Promise((done) =>
        signal?.addEventListener("abort", () => {
          this.aborted.push(name);
          done({ code: 143, stdout: "", stderr: "" });
        }),
      );
    }
    const ok = (stdout = "") => ({ code: 0, stdout, stderr: "" });
    switch (name) {
      case "init":
        await mkdir(join(cwd, ".git"), { recursive: true });
        return ok();
      case "rm":
        this.index = {};
        return ok();
      case "add": {
        for (const path of args.slice(args.indexOf("--") + 1)) {
          const file = Bun.file(join(cwd, path));
          if (!(await file.exists())) return { code: 128, stdout: "", stderr: `fatal: pathspec '${path}' did not match any files` };
          this.index[path] = await file.text();
        }
        return ok();
      }
      case "diff": {
        const head = this.commits.at(-1)?.files ?? {};
        return { code: JSON.stringify(sorted(head)) === JSON.stringify(sorted(this.index)) ? 0 : 1, stdout: "", stderr: "" };
      }
      case "commit":
        this.commits.push({ message: args[args.indexOf("-m") + 1]!, at: this.now(), files: { ...this.index }, config });
        return ok();
      case "config": {
        // `config [--local] <鍵> <値>` は書く。`--get` があれば読む
        if (!args.includes("--get")) {
          this.config[args.at(-2)!] = args.at(-1)!;
          return ok();
        }
        if (this.syncReadFailure && args.at(-1) === "den.sync") return { code: 128, stdout: "", stderr: this.syncReadFailure };
        const value = this.config[args.at(-1)!];
        if (value === undefined) return { code: 1, stdout: "", stderr: "" };
        if (!args.includes("--type=bool")) return ok(`${value}\n`);
        // 真偽として読む（git と同じく、読めない値は 128）
        const bool = /^(true|yes|on|1)$/i.test(value) ? "true" : /^(false|no|off|0)$/i.test(value) ? "false" : null;
        return bool === null ? { code: 128, stdout: "", stderr: `fatal: bad boolean config value '${value}'` } : ok(`${bool}\n`);
      }
      case "clone": {
        // `clone -q -- <URL> .`。.git を作り、内容を書き出して origin に URL を足す
        const url = args.at(-2)!;
        const repo = githubRepoOf(url);
        if (!repo || this.github[repo] === undefined) return { code: 128, stdout: "", stderr: `fatal: repository '${url}' not found` };
        await mkdir(join(cwd, ".git"), { recursive: true });
        if (this.cloneFailure) {
          await Bun.write(join(cwd, "partial"), "x");
          return { code: 128, stdout: "", stderr: this.cloneFailure };
        }
        const files = this.contents[repo] ?? {};
        for (const [path, text] of Object.entries(files)) await Bun.write(join(cwd, path), text);
        if (Object.keys(files).length > 0) {
          this.commits.push({ message: "den: 2026-11-18", at: this.now(), files: { ...files } });
          this.remoteHeads[repo] = this.sha(this.commits.length);
        }
        this.remotes.push("origin");
        this.urls.origin = url;
        return ok();
      }
      case "symbolic-ref":
        return this.detached ? { code: 1, stdout: "", stderr: "" } : ok("main\n");
      case "cat-file": {
        // `cat-file -e <コミット>^{commit}`。手元のコミットか、取ってきたコミットならある
        const sha = args.at(-1)!.replace(/\^\{commit\}$/, "");
        return this.localCommit(sha) || this.fetched.has(sha) ? ok() : { code: 1, stdout: "", stderr: "" };
      }
      case "fetch": {
        const repo = githubRepoOf(args.at(-2)!);
        const sha = repo ? this.remoteHead(repo) : null;
        if (sha && !this.fetchMisses) this.fetched.add(sha);
        return ok();
      }
      case "merge-base": {
        // `merge-base --is-ancestor <A> <B>`。手元のコミットは古い順に一本の履歴。ほかの履歴のコミットは祖先でない
        const [, , a, b] = args;
        if (!this.localCommit(a!) && !this.fetched.has(a!)) return { code: 128, stdout: "", stderr: `fatal: Not a valid commit name ${a}` };
        return this.localCommit(a!) && Number(a) <= Number(b) ? ok() : { code: 1, stdout: "", stderr: "" };
      }
      case "remote": {
        const [, sub, name, url] = args;
        if (sub === "add" && this.remoteAddFailure) {
          this.remoteAddFailure = false;
          return { code: 2, stdout: "", stderr: "error: could not add" };
        }
        if (sub === "add") {
          this.remotes.push(name!);
          this.urls[name!] = url!;
          return ok();
        }
        if (sub === "get-url") {
          if (!this.remotes.includes(name!)) return { code: 2, stdout: "", stderr: `error: No such remote '${name}'` };
          return ok(`${this.urls[name!] ?? `https://github.com/o/${name}.git`}\n`);
        }
        if (sub === "remove") {
          this.remotes = this.remotes.filter((remote) => remote !== name);
          delete this.urls[name!];
          return ok();
        }
        return ok(this.remotes.map((remote) => `${remote}\n`).join(""));
      }
      case "ls-remote": {
        const repo = githubRepoOf(args[1]!);
        const sha = repo ? this.remoteHead(repo) : null;
        return ok(sha ? `${sha}\tHEAD\n${sha}\trefs/heads/main\n` : "");
      }
      case "push": {
        this.beforePush?.();
        if (this.pushFailure) return { code: 1, stdout: "", stderr: this.pushFailure };
        this.pushes.push(args);
        const repo = githubRepoOf(this.urls[args[2]!] ?? "");
        if (repo && this.commits.length > 0) this.remoteHeads[repo] = this.sha(this.commits.length);
        return ok();
      }
      case "rev-parse":
        if (this.revParseFailure) return { code: 128, stdout: "", stderr: this.revParseFailure };
        // コミットごとに違う HEAD
        return this.commits.length > 0 ? ok(`${this.sha(this.commits.length)}\n`) : { code: 1, stdout: "", stderr: "" };
      case "log": {
        if (this.logFailure) return { code: 128, stdout: "", stderr: this.logFailure };
        if (this.commits.length === 0) return { code: 128, stdout: "", stderr: "fatal: your current branch does not have any commits yet" };
        // `--grep=^<頭>` は、件名か本文のどこかの行の頭に当たるコミット。出すのは件名（`--format=%s`）
        const grep = args.find((arg) => arg.startsWith("--grep=^"))?.slice("--grep=^".length);
        const rows = [...this.commits].reverse().filter((row) => grep === undefined || row.message.split("\n").some((line) => line.startsWith(grep)));
        return ok(rows.map((row) => `${row.message.split("\n")[0]}\n`).join(""));
      }
      default:
        return { code: 1, stdout: "", stderr: `unknown: ${all.join(" ")}` };
    }
  };

  /** `n` 番目（1 から）の手元のコミット。 */
  private sha(n: number): string {
    return String(n).padStart(8, "0");
  }

  /** 手元の履歴にあるコミットか。 */
  private localCommit(sha: string): boolean {
    return /^\d{8}$/.test(sha) && Number(sha) >= 1 && Number(sha) <= this.commits.length;
  }

  /** GitHub のリポジトリの main の先頭。送ったもの（`remoteHeads`）か、ほかの履歴（`nonEmpty`）。空なら null。 */
  private remoteHead(repo: string): string | null {
    return this.remoteHeads[repo] ?? (this.nonEmpty.has(repo) ? OTHER_HISTORY : null);
  }
}

/** 手元と別の履歴のコミット（`nonEmpty` のリポジトリの main）。 */
const OTHER_HISTORY = "0123abcd";

function sorted(files: Record<string, string>): Array<[string, string]> {
  return Object.entries(files).sort(([a], [b]) => (a < b ? -1 : 1));
}
