/**
 * ルールから名前で呼ぶコードの判定（`rules/convert.md` の「コードの判定」）。手続きの要る条件と値の取り出しを置く。
 * コマンドだけで決まる判定（`run`）と、結果の文で決まる判定（`prepare` でコマンドから要るものだけを取り、`finish` で結果の文を読む）がある。
 */

import { posix } from "node:path";
import { repoName, type SimpleCommand, WORK_URL } from "../transcript/github.ts";
import { sameOption, type OptionToken, type ParsedStage, type Unwrap } from "./rules.ts";
import { pageOf } from "../transcript/web.ts";

export type Json = null | boolean | number | string | Json[] | { [key: string]: Json };

/** 判定に渡す段。`args` は名前の後ろの語、`first` は単純なコマンドの最初の段か。 */
export type CheckStage = {
  name: string;
  args: readonly string[];
  env: Readonly<Record<string, string>>;
  simple: SimpleCommand;
  commands: readonly SimpleCommand[];
  index: number;
  first: boolean;
};

/**
 * `args` は `[[rule.when]]` の、決まった項目のほかの項目（`paths`・`kind` など）。`unwrap` はそのルールの剥がし方。
 * `piped` はパイプの先の単純なコマンドを、その剥がし方で剥がした段（ラッパーから順に）。`script` は標準入力をスクリプトとして読む形か、`wrapper` は剥がしたラッパーの段か。パイプでなければ空。
 */
export type CheckInput = {
  stage: CheckStage;
  parsed: ParsedStage;
  subLength: number;
  args: Record<string, unknown>;
  unwrap: Unwrap;
  piped: () => ReadonlyArray<{ name: string; script: boolean; wrapper: boolean }>;
};

type Fields = { [key: string]: Json };

/**
 * `grammars` は、判定が読む文法の名前（`[grammar."docker run"]` の `docker run`）。ルールにその判定があれば、その文法は使われている。
 * 文法がなければ、ルールを読むときに問題にする。`unwrap` は、判定が使うルールの剥がし方の項目。空なら、ルールを読むときに問題にする。
 */
type CheckBase = { grammars?: readonly string[]; unwrap?: ReadonlyArray<keyof Unwrap> };
/** コマンドだけで決まる判定。合わなければ null、合えば値の組。 */
type CommandCheck = CheckBase & { run: (input: CheckInput) => Fields | null };
/** 結果の文で決まる判定。`prepare` が null なら合わない。`finish` は値の組（`each` なら組の並び）、合わなければ null。 */
type OutputCheck = CheckBase & { output: true; prepare: (input: CheckInput) => Json | null; finish: (data: Json, state: OutputState) => Fields | Fields[] | null };

export function isOutputCheck(check: CommandCheck | OutputCheck): check is OutputCheck {
  return "output" in check;
}

/** 1 つのツールの結果の文。並びを進める判定（作った URL、push の行など）の、読んだ所を持つ。 */
export class OutputState {
  readonly lines: string[];
  private urls: Array<{ kind: "issues" | "pull"; repo: string; number: number }> | null = null;
  private merged: Array<{ repo: string | null; number: number }> | null = null;
  private remote: string[] | null = null;
  private suggested: string[] | null = null;
  /** `To` の行のある push の結果を、もう読んだか（まとめて 1 回だけ読む）。 */
  pushRead = false;
  deleteRead = false;

  constructor(readonly output: string) {
    this.lines = output.split("\n").map((line) => line.trim());
  }

  /**
   * 結果の行の issue・PR の URL を、出た順に 1 つ取る。`kind` が `any` ならどちらでも。同じ URL は 1 つにまとめる。
   * `number` を渡せばその番号（`repo` を渡せばそのリポジトリも。大文字と小文字は区別しない）の URL だけを取り、なければ並びを進めない。
   */
  takeUrl(kind: string, number: number | null = null, repo: string | null = null): { repo: string; number: number } | null {
    if (this.urls === null) {
      const seen = new Set<string>();
      this.urls = this.lines.flatMap((line) => {
        const match = /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/(issues|pull)\/(\d+)$/.exec(line);
        if (!match || seen.has(line)) return [];
        seen.add(line);
        return [{ kind: match[2] as "issues" | "pull", repo: match[1]!, number: Number(match[3]) }];
      });
    }
    const index = this.urls.findIndex(
      (url) => (kind === "any" || url.kind === kind) && (number === null || url.number === number) && (repo === null || url.repo.toLowerCase() === repo.toLowerCase()),
    );
    if (index < 0) return null;
    const [found] = this.urls.splice(index, 1);
    return { repo: found!.repo, number: found!.number };
  }

  /** 結果の「Merged pull request `<o/r>`#n」を 1 つ取る。`number` を渡せば、その番号の行だけを取る。 */
  takeMerged(number: number | null = null): { repo: string | null; number: number } | null {
    this.merged ??= [...this.output.matchAll(/merged pull request (?:([\w.-]+\/[\w.-]+))?#(\d+)/gi)].map((match) => ({ repo: match[1] ?? null, number: Number(match[2]) }));
    // 番号を渡せば、その番号の行だけを取る
    const index = this.merged.findIndex((item) => number === null || item.number === number);
    return index < 0 ? null : this.merged.splice(index, 1)[0]!;
  }

  /** push の結果の `remote:` の行の、PR を作る URL のリポジトリを 1 つ取る。 */
  takeRemote(): string | null {
    this.remote ??= this.lines.flatMap((line) => {
      if (!line.includes("/pull/new/")) return [];
      const match = /^remote:\s+(?=\S).*https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/pull\/new\/(\S+)/.exec(line);
      return match ? [match[1]!] : [];
    });
    return this.remote.shift() ?? null;
  }

  /** push の結果の `remote: Create a pull request for '<ブランチ>'` のブランチを 1 つ取る。 */
  takeSuggested(): string | null {
    this.suggested ??= this.lines.flatMap((line) => {
      const match = /^remote:\s+Create a pull request for '([^']+)'/.exec(line);
      return match ? [match[1]!] : [];
    });
    return this.suggested.shift() ?? null;
  }

  /** push が断られた・何も送っていない（拒否、`error:`、`fatal:`、`Everything up-to-date`）。 */
  get pushFailed(): boolean {
    return this.lines.some((line) => /^! \[|^error:|^fatal:|^Everything up-to-date$/.test(line));
  }
}

const TO_GITHUB = /^To (?:\S*?@)?(?:(?:https?|ssh):\/\/(?:[^@/\s]+@)?)?github\.com[:/]([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/;

/** `To` の行と、続く参照の行。`flag` は行の頭の旗（` ` 進めた、`+` 強制、`*` 新しい参照、`-` 削除、`=` 変化なし）。GitHub でない送り先の行は出さない。 */
function pushLines(lines: readonly string[]): Array<{ repo: string; flag: string; from: string; to: string; line: string }> {
  const refs: Array<{ repo: string; flag: string; from: string; to: string; line: string }> = [];
  let repo: string | null = null;
  for (const line of lines) {
    if (line.startsWith("To ")) {
      const to = TO_GITHUB.exec(line);
      repo = to ? `${to[1]}/${to[2]}` : null;
      continue;
    }
    if (repo === null) continue;
    const moved = /^([+*])?\s*(\[[^\]]+\]|[0-9a-f]+\.{2,3}[0-9a-f]+)\s+(\S+)\s+->\s+(\S+)/.exec(line);
    if (moved) {
      refs.push({ repo, flag: moved[1] ?? " ", from: moved[3]!, to: moved[4]!, line });
      continue;
    }
    const deleted = /^-\s*\[deleted\]\s+(\S+)/.exec(line);
    if (deleted) refs.push({ repo, flag: "-", from: "", to: deleted[1]!, line });
  }
  return refs;
}

function branchName(ref: string): string {
  return ref.replace(/^refs\/(?:heads|tags)\//, "");
}

/** `<元>:<先>` の先。`+` と `refs/heads/` を外し、`HEAD`（今のブランチで、名前が分からない）は除く。 */
export function refspecBranch(spec: string): string | null {
  const branch = branchName(spec.replace(/^\+/, "").split(":").at(-1) ?? "");
  return branch && branch !== "HEAD" ? branch : null;
}

/** 段の `git -C <パス>` の最後のパス。 */
function gitPath(parsed: ParsedStage): string | null {
  return parsed.options.filter((token) => token.grammar === "git" && token.name === "-C" && token.value !== null).at(-1)?.value ?? null;
}

function hasAny(parsed: ParsedStage, names: readonly string[]): boolean {
  return parsed.options.some((token) => names.some((name) => sameOption(token, name)));
}

/** 文字列か文字列の並びを、文字列の並びにする（ほかの値は外す）。 */
export function strings(value: unknown): string[] {
  if (typeof value === "string") return [value];
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
}

/**
 * docker run の段のオプション（`[grammar."docker run"]` で読んだもの。`stop` でイメージの後ろはオプションに入らない）から、強い権限のフラグを取る。
 * `--privileged=false` のように値で切ったものは数えない。
 */
function runFlags(options: readonly OptionToken[]): string[] {
  const privileged = options.some((token) => sameOption(token, "--privileged") && (token.value === null || /^(1|t|true)$/i.test(token.value)));
  const pidHost = options.some((token) => sameOption(token, "--pid") && token.value === "host");
  const rootMount = options.some(
    (token) => token.value !== null && ((sameOption(token, "--volume") && isRoot(volumeSource(token.value))) || (sameOption(token, "--mount") && isRoot(mountSource(token.value)))),
  );
  return [...(privileged ? ["--privileged"] : []), ...(pidHost ? ["--pid=host"] : []), ...(rootMount ? ["/ をマウント"] : [])];
}

/** ホストのルート（`/`、`//`、`/.`、`/./`、`/..` など）か。 */
function isRoot(path: string | null): boolean {
  return path !== null && path.startsWith("/") && posix.normalize(path) === "/";
}

/** `-v <元>:<先>[:<設定>]` の元。`:` がなければ（名前のない volume）null。 */
function volumeSource(value: string): string | null {
  const colon = value.indexOf(":");
  return colon < 0 ? null : value.slice(0, colon);
}

/** `--mount type=bind,source=/,target=/host` の source（`src`）。 */
function mountSource(value: string): string | null {
  for (const part of value.split(",")) {
    const [key, ...rest] = part.split("=");
    if (key === "source" || key === "src") return rest.join("=");
  }
  return null;
}

/** 手元のホスト（localhost、127.0.0.1、::1、0.0.0.0）か、compose のサービス名（`.` も `:` もない名前）か。 */
function localHost(host: string): boolean {
  return /^(?:localhost|127\.\d+\.\d+\.\d+|::1|0\.0\.0\.0|\[::1\])$/i.test(host) || !/[.:]/.test(host);
}

/** 接続文字列（`postgres://user@host:5432/db`）のホスト。 */
function urlHost(value: string): string | null {
  return /^[a-z][a-z0-9+.-]*:\/\/(?:[^@/]*@)?(\[[^\]]+\]|[^:/?,]+)/i.exec(value)?.[1] ?? null;
}

/** 書き換えたかを見る場所の形に、行き先が当たるか。`~/` で始まる形は、`~/` を外した形で終わるパスにも当てる。 */
function placeOf(target: string, paths: readonly string[]): string | null {
  const normalized = target.replace(/^\$HOME\//, "~/").replace(/^\$\{HOME\}\//, "~/");
  for (const path of paths) {
    const relative = path.replace(/^~\//, "");
    if (normalized === path || normalized === relative || normalized.endsWith(`/${relative}`)) return path;
  }
  return null;
}

/** git clone の元の、GitHub のリポジトリ（`https://`・`ssh://`・`git://` の URL と `[user@]github.com:owner/repo`）。1 つ目が owner、2 つ目が repo。 */
const GITHUB_REMOTE = /^(?:(?:https?|ssh|git):\/\/(?:[^@/\s]+@)?github\.com(?::\d+)?\/|(?:[\w.-]+@)?github\.com:)([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/i;

/** 展開（`$h`・`${h}`・`` `…` ``）を含む語か。 */
const EXPANDS = /[$`]/;

/** スキーム（`https://` など）で始まる語か。 */
const SCHEME = /^[a-z][a-z0-9+.-]*:\/\//i;

/** curl・wget の URL のホスト（スキームと利用者名を外し、`/`・`?`・`#` の前まで）。ポート（`:8080`・`:$PORT`）も外す。 */
function curlHost(word: string): string {
  const authority = word.replace(SCHEME, "").replace(/^[^/?#]*@/, "").split(/[/?#]/)[0]!;
  // IPv6 は `[…]` で囲むので、ほかは最初の `:` の前がホスト（`:${PORT:-80}` のように展開の中に `:` があっても）
  return authority.startsWith("[") ? authority.slice(0, authority.indexOf("]") + 1) : authority.split(":")[0]!;
}

/**
 * 手元のホストか。URL で読み直したホスト名で見る（`127.1` は `127.0.0.1`、`[::ffff:127.0.0.1]` は `[::ffff:7f00:1]` になる）。
 * localhost と `*.localhost`、127.0.0.0/8、0.0.0.0、`[::1]`・`[::]`、IPv4 を写した IPv6 の 127.0.0.0/8 と 0.0.0.0。読めないホストは手元とみなさない。
 */
function loopbackHost(host: string): boolean {
  let name: string;
  try {
    name = new URL(`http://${host}/`).hostname.toLowerCase();
  } catch {
    return false;
  }
  return /^(?:localhost|.+\.localhost|127\.\d+\.\d+\.\d+|0\.0\.0\.0|\[::1?\]|\[::ffff:(?:7f[0-9a-f]{2}:[0-9a-f]{1,4}|0:0)\])\.?$/.test(name);
}

/** 名前で呼ぶ判定。 */
/** 引数に書き先を取るコマンド（`writes-to`）。 */
const WRITE_COMMANDS: ReadonlySet<string> = new Set(["tee", "rm", "cp", "mv", "install", "sed"]);

/** 書き先のうち、最初に `paths` に当たる場所。なければ null。 */
function firstPlace(targets: readonly string[], paths: readonly string[]): { place: string } | null {
  for (const target of targets) {
    const place = placeOf(target, paths);
    if (place !== null) return { place };
  }
  return null;
}

export const CHECKS: Record<string, CommandCheck | OutputCheck> = {
  /** 結果の行の `https://github.com/<o>/<r>/(issues|pull)/<n>` を、同じコマンドの作成と順に組にする（`kind` に `issues`・`pull`・`any`）。 */
  "created-url": {
    output: true,
    prepare: ({ args, stage, parsed, subLength }) => {
      // 引数で番号を指していれば（`gh issue edit 226`）、その番号の URL だけを取る
      const target = parsed.positionals[subLength];
      const number = target === undefined ? null : VIA["work-number"]!(target);
      const option = parsed.options.filter((token) => token.canon === (token.read?.canon("--repo") ?? "--repo") && token.value !== null).at(-1)?.value;
      const repo = (target === undefined ? null : VIA["work-url-repo"]!(target)) ?? (option ? VIA["repo-name"]!(option) : null);
      const { hidden, piped, captured } = stage.simple;
      return { kind: typeof args.kind === "string" ? args.kind : "any", hidden, passed: piped || captured, number: number === null ? null : Number(number), repo };
    },
    finish: (data, state) => {
      const { kind, hidden, passed, number, repo } = data as { kind: string; hidden?: boolean; passed?: boolean; number?: number | null; repo?: string | null };
      // 標準出力をファイルに振り向けた段の URL は、結果に出ない。並びを進めず、番号なしで合う
      if (hidden) return typeof number === "number" ? { number, ...(repo ? { repo } : {}) } : {};
      if (typeof number === "number") {
        const found = state.takeUrl(kind, number, repo ?? null);
        return found ? { number: found.number, repo: found.repo } : { number, ...(repo ? { repo } : {}) };
      }
      const found = state.takeUrl(kind);
      // パイプや置き換えに渡した段の URL は、結果に出るとは限らない（`| grep -o '[0-9]*$'`・`A=$(…)`）。出ていれば当て、出ていなければ番号なしで合う
      return found ? { number: found.number, repo: found.repo } : passed ? {} : null;
    },
  },
  /** 結果の「Merged pull request `<o/r>`#n」から `number`・`repo`。 */
  "merged-pr": {
    output: true,
    prepare: () => ({}),
    // 番号が先に決まっていれば（`gh pr merge 85`）、その番号の行だけを使う
    finish: (data, state) => {
      const known = (data as { values?: Record<string, unknown> } | null)?.values?.number;
      const found = state.takeMerged(typeof known === "string" && /^\d+$/.test(known) ? Number(known) : null);
      return found ? { number: found.number, ...(found.repo !== null ? { repo: found.repo } : {}) } : null;
    },
  },
  /** 結果のコメントの URL から `number`・`url`。 */
  "comment-url": {
    output: true,
    prepare: () => ({}),
    finish: (_, state) => {
      for (const line of state.lines) {
        const match = /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/(?:issues|pull)\/(\d+)#issuecomment-\d+$/.exec(line);
        if (match) return { number: Number(match[2]), repo: match[1]!, url: line };
      }
      return null;
    },
  },
  /** 結果の行の `https://github.com/<o>/<r>` から `repo`。 */
  "repo-url": {
    output: true,
    prepare: () => ({}),
    finish: (_, state) => {
      for (const line of state.lines) {
        const match = /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+?)\/?$/.exec(line);
        if (match) return { repo: match[1]! };
      }
      return null;
    },
  },
  /**
   * push の結果とコマンドの引数から、送り先ごとの組（`repo`・`path`・`branch`・`forced`）。拒否・`error:`・`fatal:`・`Everything up-to-date` なら空。
   * `To` の行があれば、続く `<元> -> <先>` の行から取る（1 つのコマンドの push の結果はまとめて出るので、最初の push でまとめて読む）。
   * なければ push ごとに、引数のブランチ、なければ `remote: Create a pull request for '<ブランチ>'` の行、どれでもなければブランチなし。リポジトリは `remote:` の URL から。
   */
  "push-refs": {
    grammars: ["git"],
    output: true,
    prepare: ({ parsed, subLength }) => {
      const refspecs = parsed.positionals.slice(subLength + 1);
      return { branches: refspecs.flatMap((spec) => refspecBranch(spec) ?? []), path: gitPath(parsed) };
    },
    finish: (data, state) => {
      if (state.pushFailed) return [];
      const { branches, path } = data as { branches: string[]; path: string | null };
      if (state.lines.some((line) => line.startsWith("To "))) {
        if (state.pushRead) return [];
        state.pushRead = true;
        return pushLines(state.lines)
          .filter((ref) => ref.flag !== "-")
          .map((ref) => ({ repo: ref.repo, path: null, branch: branchName(ref.to), forced: ref.flag === "+" || ref.line.includes("(forced update)") }));
      }
      const repo = state.takeRemote();
      const targets: Array<string | null> = branches.length ? branches : [state.takeSuggested()];
      return targets.map((branch) => ({ repo, path, branch, forced: false }));
    },
  },
  /** `- [deleted]` の行、なければ引数のブランチ（`--delete <ブランチ>`、`:<ブランチ>`）から、組（`repo`・`path`・`branch`）。 */
  "push-deleted-refs": {
    grammars: ["git", "git push"],
    output: true,
    prepare: ({ parsed, subLength }) => {
      const refs = parsed.positionals.slice(subLength + 1);
      const named = hasAny(parsed, ["-d", "--delete"]) ? refs : refs.filter((ref) => ref.startsWith(":")).map((ref) => ref.slice(1));
      return { branches: named.map(branchName).filter(Boolean), path: gitPath(parsed) };
    },
    finish: (data, state) => {
      if (state.pushFailed) return [];
      const { branches, path } = data as { branches: string[]; path: string | null };
      if (state.lines.some((line) => line.startsWith("To "))) {
        if (state.deleteRead) return [];
        state.deleteRead = true;
        const deleted = pushLines(state.lines).filter((ref) => ref.flag === "-");
        if (deleted.length) return deleted.map((ref) => ({ repo: ref.repo, path: null, branch: branchName(ref.to) }));
      }
      return branches.map((branch) => ({ repo: null, path, branch }));
    },
  },
  /**
   * pull の結果に、失敗（`fatal:`・`CONFLICT`・`Automatic merge failed`・`Could not apply`・`Aborting`、pull の `error:` の形）も
   * `Already up to date.`（`--rebase` の `Current branch <ブランチ> is up to date.`）もなければ合う。`| tail -1` で終わりの行だけ見えても、`-q` で何も出なくても、失敗の行がなければ合う。
   * 結果はコマンド全体のものなので、`error:` は pull の失敗の形だけを見る（後ろの `npm test` などの `error:` では外さない）。
   */
  "pull-ok": {
    output: true,
    prepare: () => ({}),
    finish: (_, state) =>
      state.lines.some((line) =>
        /^error: (?:cannot pull\b|Your local changes to the following files would be overwritten\b|Pulling is not possible\b)|^fatal:|^CONFLICT\b|^Automatic merge failed|^Could not apply\b|^Aborting$|^Already up[ -]to[ -]date\.?$|^Current branch \S+ is up to date\.$/.test(line),
      )
        ? null
        : {},
  },
  /**
   * gh api のエンドポイントが、issue の待ち（`repos/<o>/<r>/issues/<n>/dependencies/blocked_by`）か。`remove` なら外す形（後ろに待つ相手の id）だけ、ほかは付ける形だけが合う。
   * 待つ側の `number` と `repo` を返す。owner か repo が `{owner}`・`{repo}`・`:owner`・`:repo`（gh が今のリポジトリで埋めるプレースホルダー）や展開なら、`repo` を返さない。
   */
  "issue-dependency": {
    grammars: ["gh api"],
    run: ({ parsed, subLength, args }) => {
      const endpoint = parsed.positionals[subLength];
      const match = endpoint === undefined ? null : /^\/?repos\/([^/]+)\/([^/]+)\/issues\/(\d+)\/dependencies\/blocked_by(\/\d+)?\/?$/.exec(endpoint);
      if (!match || (match[4] !== undefined) !== (args.remove === true)) return null;
      // gh が埋めるプレースホルダー（`{owner}`、古い形の `:owner`）と展開は、リポジトリ名にしない
      const placeholder = [match[1]!, match[2]!].some((part) => part.startsWith(":") || /[{}$`]/.test(part));
      return { number: Number(match[3]), ...(placeholder ? {} : { repo: `${match[1]}/${match[2]}` }) };
    },
  },
  /** イメージより前のオプションから `--privileged`・`--pid=host`・`/` のマウントを取り、`flags` に並べる。なければ合わない。 */
  "docker-run-privileged": {
    grammars: ["docker run", "docker container run"],
    run: ({ stage, parsed, subLength }) => {
      // サブコマンド（`run`・`container run`）の文法で読んだオプションだけを見る（`docker -H … run` の `-H` は docker のもの）
      const grammar = [stage.name, ...parsed.positionals.slice(0, subLength)].join(" ");
      const flags = runFlags(parsed.options.filter((token) => token.grammar === grammar));
      return flags.length ? { flags } : null;
    },
  },
  /** pip がシステムに入れる（`--break-system-packages`、`--system`）か。 */
  "outside-venv": {
    run: ({ parsed, stage }) => (!("VIRTUAL_ENV" in stage.env) && hasAny(parsed, ["--break-system-packages", "--system"]) ? {} : null),
  },
  /**
   * 出力を、パイプでシェルに渡すか。`tool` を返す。
   * パイプの先をルールの剥がし方で剥がし（`prefixes`・`elevators`）、最初に残ったコマンドが `shells` にあり、標準入力をスクリプトとして読む形なら合う。
   */
  "pipe-to-shell": {
    unwrap: ["shells"],
    run: ({ stage, unwrap, piped }) => {
      // シェルが `-c` やスクリプトのファイルを取る（`bash -c 'cat > f'`）なら、標準入力はスクリプトにならない。su も外す
      // ラッパーは、剥がした段のフラグで見る（`toolbox run` のように 2 語以上のものも）
      const head = piped().find((piped) => !piped.wrapper && !unwrap.elevators.has(piped.name));
      return head !== undefined && unwrap.shells.has(head.name) && head.script ? { tool: stage.name } : null;
    },
  },
  /** 振り向け・`tee`・`cp`・`mv`・`rm`・`sed -i` の宛先が `paths` の形に当たるか。`place` を返す。 */
  "writes-to": {
    run: ({ stage, args }) => {
      const paths = strings(args.paths);
      const targets = [...(stage.first ? stage.simple.writes : [])];
      // 引数を読むのは、引数に書き先を取るコマンドの段だけ（どの段でも走るので、ほかの段で引数をなめない）
      if (!WRITE_COMMANDS.has(stage.name)) return firstPlace(targets, paths);
      const plain = stage.args.filter((word) => !word.startsWith("-"));
      if (stage.name === "tee" || stage.name === "rm") targets.push(...plain);
      if ((stage.name === "cp" || stage.name === "mv" || stage.name === "install") && plain.length) targets.push(plain.at(-1)!);
      if (stage.name === "sed" && stage.args.some((word) => /^-[a-zA-Z]*i/.test(word) || word.startsWith("--in-place"))) targets.push(...plain.slice(1));
      return firstPlace(targets, paths);
    },
  },
  /** `-h`・`--host`・接続文字列が、localhost・compose のサービス名以外か。`host` を返す。 */
  "external-db-host": {
    run: ({ parsed }) => {
      const hosts = [
        ...parsed.options.filter((token) => (token.name === "-h" || token.canon === (token.read?.canon("--host") ?? "--host")) && token.value !== null).map((token) => urlHost(token.value!) ?? token.value!),
        ...parsed.positionals.flatMap((word) => urlHost(word) ?? []),
      ];
      const external = hosts.find((host) => !localHost(host));
      return external === undefined ? null : { host: external };
    },
  },
  /** ssh・scp・rsync の引数からホスト（利用者の名前を外す、localhost を除く）。`host` を返す。 */
  "remote-host": {
    run: ({ stage, parsed }) => {
      const candidates =
        stage.name === "ssh"
          ? parsed.positionals.slice(0, 1).map((word) => urlHost(word) ?? word.replace(/^[^@]*@/, "").replace(/:\d+$/, ""))
          : parsed.positionals.flatMap((word) => {
              if (word.startsWith("/") || word.startsWith(".")) return [];
              const url = urlHost(word);
              if (url) return [url];
              const match = /^(?:[^@/:]+@)?([^:/]+):/.exec(word);
              return match ? [match[1]!] : [];
            });
      const host = candidates.find((candidate) => candidate && !/^(?:localhost|127\.\d+\.\d+\.\d+|::1)$/i.test(candidate));
      return host === undefined ? null : { host };
    },
  },
  /**
   * clone の元のリポジトリ。`repo` を返す。git clone は外の元（`file:` でないスキームの URL と SSH の形）だけが合い、GitHub なら `repo` を、ほかのホストと展開を含む元なら `repo` なしで返す。手元（`.`・パス・`file://`）は合わない。
   * gh repo clone は `owner/repo`・URL を `owner/repo` に。owner のない名前（`myrepo`）と展開を含む語は、`repo` なしで合う。
   */
  "clone-repo": {
    run: ({ stage, parsed, subLength }): Fields | null => {
      const source = parsed.positionals[subLength];
      if (source === undefined) return null;
      if (stage.name === "gh") {
        if (EXPANDS.test(source)) return {};
        const name = repoName(source);
        return name.includes("/") ? { repo: name } : {};
      }
      // 元が展開（`"$REPO"` など）なら、どこからか分からないので `repo` なしで合う
      if (EXPANDS.test(source)) return {};
      // 外の元は、`file:` でないスキームの URL か、最初の `/` より前に `:` のある SSH の形（`[user@]host:path`）。ほか（`.`・パス・`file://`）は手元
      if (!/^[^/]*:/.test(source) || /^file:/i.test(source)) return null;
      const match = GITHUB_REMOTE.exec(source);
      return match ? { repo: `${match[1]}/${match[2]}` } : {};
    },
  },
  /**
   * curl・wget で開いた外のページ（引数と curl の `--url` の URL の最初のもの）。`page` に `example.com/path` を返す（web.ts の WebFetch と同じ形）。
   * `http`・`https` でないスキームの語と、手元のホスト（localhost・127.0.0.1・ドットのない名前など）を先に飛ばし、それからホストが展開（`$h` など）なら `page` なしで合う。URL がなければ合わない。
   */
  "web-page": {
    grammars: ["curl", "wget"],
    run: ({ stage, parsed }): Fields | null => {
      const urls = [...(stage.name === "curl" ? parsed.options.filter((token) => sameOption(token, "--url") && token.value !== null).map((token) => token.value!) : []), ...parsed.positionals];
      for (const word of urls) {
        const scheme = SCHEME.test(word);
        // `file://$HOME/…` のように、http・https でないスキームは、ホストが展開でも飛ばす
        if (scheme && !/^https?:\/\//i.test(word)) continue;
        const host = curlHost(word);
        // 手元のホストを先に見る（`http://localhost:$PORT/health` は、ポートが展開でも手元）
        if (!host || loopbackHost(host)) continue;
        if (EXPANDS.test(host)) {
          // ホストの分からない URL は、スキームのある語か、ホストそのものが展開（`$h`・`${h}`・`` `…` ``）のときだけ
          if (scheme || /^(?:\$\w+|\$\{[^}]*\}|`[^`]*`|\$\([^)]*\))$/.test(host)) return {};
          continue;
        }
        // ドットのないホスト名（compose のサービス名 `web` など）は手元とみなす。スキームのない語では、値を取らないと読んだオプションの後ろの語もこれで外れる
        if (!host.startsWith("[") && !host.includes(".")) continue;
        const page = pageOf(scheme ? word : `http://${word}`);
        if (page !== null) return { page };
      }
      return null;
    },
  },
};

/** 値を直す判定（`via`）。直せなければ null。 */
export const VIA: Record<string, (value: string) => string | null> = {
  /** 引数の `123`・`#123`・PR の URL から番号。 */
  "pr-number": (value) => /^#?(\d+)$/.exec(value)?.[1] ?? /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/(\d+)/.exec(value)?.[1] ?? null,
  /** 引数の `123`・`#123`・PR や issue の URL から番号。 */
  "work-number": (value) => /^#?(\d+)$/.exec(value)?.[1] ?? WORK_URL.exec(value)?.[2] ?? null,
  /** 引数の PR の URL からリポジトリ。 */
  "pr-url-repo": (value) => /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/pull\/\d+/.exec(value)?.[1] ?? null,
  /** 引数の PR や issue の URL からリポジトリ。 */
  "work-url-repo": (value) => WORK_URL.exec(value)?.[1] ?? null,
  /** `owner/repo`・`host/owner/repo`・URL・`git@host:owner/repo` を `owner/repo` に。 */
  "repo-name": (value) => {
    const name = repoName(value);
    return name.includes("/") ? name : null;
  },
  /** `<元>:<先>` の先。`+` と `refs/heads/` を外し、`HEAD` を除く。 */
  "refspec-branch": refspecBranch,
  /** `<元>:<先>` の元（pull・fetch のリモートのブランチ）。`+` と `refs/heads/` を外し、`HEAD` を除く。 */
  "refspec-source": (spec) => {
    const branch = branchName(spec.replace(/^\+/, "").split(":")[0] ?? "");
    return branch && branch !== "HEAD" ? branch : null;
  },
};
