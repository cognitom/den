import { lstat, mkdir, readdir, rename, rm, rmdir, stat, writeFile } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { DenError } from "../state/errors.ts";
import { isDir } from "./fs-util.ts";
import type { WorkTarget } from "../transcript/github.ts";
import { groupArg, profileOf } from "./profile.ts";
import type { PersonaRecord } from "../state/store.ts";

export type Repo = {
  name: string;
  displayName: string;
  emoji: string;
  fullName: string;
  path: string;
  /** 人格が既定で使うプロファイル。null は既定のプロファイル（`~/.claude`）。 */
  group: string | null;
  /** 登録した時刻（ミリ秒）。`repos.json` に書かれていない（読めない形の）ものは持たない。 */
  addedAt?: number;
  /** 人格がマージしてよい PR の向き先のブランチ（`*` のワイルドカードを使える。`mergeBranchAllowed`）。持たないか空なら、どのブランチも。 */
  mergeBranches?: string[];
  /** PR の対象外フォルダ（リポジトリの直下からのパス。`isExcludedFile`）。持たないか空なら、デフォルト（`test` と `tests`）を除く。 */
  excludedDirs?: string[];
};

/**
 * `repos.json` の 1 件の形。`path` は `~` から始まる形で書いてよい。
 * `added_at` は登録した時刻（ISO 8601）。追加とスキャンで書く。ないものも読む（それより前に登録したもの）。
 * `merge_branches` はマージを許すブランチ。ないか空なら、どのブランチも。
 * `excluded_dirs` は対象外フォルダ。ないか空なら、デフォルト（`test` と `tests`）。
 * `test_dirs` は `excluded_dirs` の前の名前（#1288）。`excluded_dirs` がなければ、その値として読み、項目を書くときに `excluded_dirs` へ移す。
 */
export type RepoEntry = {
  path: string;
  repo: string;
  name: string;
  emoji: string;
  display_name: string;
  group: string | null;
  added_at?: string;
  merge_branches?: string[];
  excluded_dirs?: string[];
  test_dirs?: string[];
};

/**
 * PR の向き先のブランチ `branch` へのマージを、マージを許すブランチ `patterns` が許すか。空ならどのブランチも許す。
 * ワイルドカードは `*` の 1 つだけで、`/` を除く 0 字以上に合う（`release/*` は `release/1.0` に合い、`release/1.0/hotfix` には合わない）。
 * `/` をまたぐ `**` は持たない（`mergeBranchesOf` が受けない）。
 */
export function mergeBranchAllowed(patterns: readonly string[] | undefined, branch: string): boolean {
  if (!patterns || patterns.length === 0) return true;
  return patterns.some((pattern) => new RegExp(`^${pattern.split("*").map(escapeRegExp).join("[^/]*")}$`).test(branch));
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** 文字列の配列か、改行で区切った文字列を、前後の空白を除き、空と重なりを除いた配列にする。形が合わなければ null。 */
function linesOf(value: unknown): string[] | null {
  const items = typeof value === "string" ? value.split("\n") : Array.isArray(value) && value.every((item) => typeof item === "string") ? (value as string[]) : null;
  return items && [...new Set(items.map((item) => item.trim()).filter((item) => item !== ""))];
}

/** マージを許すブランチの値を配列にする（`linesOf`）。形が合わないか、`**` を含む値（`/` をまたぐワイルドカードは持たない）があれば null。 */
export function mergeBranchesOf(value: unknown): string[] | null {
  const branches = linesOf(value);
  return !branches || branches.some((branch) => branch.includes("**")) ? null : branches;
}

/**
 * 対象外フォルダの値を配列にする（`linesOf`）。先頭の `./` と `/`、末尾の `/` は外す。
 * 形が合わないか、直下からのフォルダのパスにならない値（直下そのもの、`.` か `..` をはさむもの、`*` を含むもの）があれば null。
 */
export function excludedDirsOf(value: unknown): string[] | null {
  const dirs = linesOf(value)?.map((dir) => dir.replace(/^(\.?\/)+/, "").replace(/\/+$/, ""));
  if (!dirs || dirs.some((dir) => dir.includes("*") || dir.split("/").some((part) => part === "" || part === "." || part === ".."))) return null;
  return [...new Set(dirs)];
}

const DEFAULT_EMOJI = "💻";
const ZWJ = "‍"; // 組み合わせの絵文字はアプリの一覧で 2 文字に分かれる
export const SHORT_NAME = /^[a-z0-9-]+$/;
const FULL_NAME = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
/** スキャンで降りる深さ。`~/projects/<名前>` も `~/repos/<owner>/<repo>` も届く。 */
const SCAN_DEPTH = 3;
const SCAN_SKIP: ReadonlySet<string> = new Set(["node_modules"]);

/** プロファイルの名前の規則。`~/.claude-<名前>` のパスに使う。 */
export function isGroupName(value: string): boolean {
  return SHORT_NAME.test(value);
}

/** `~` と `~/…` をホームの下の場所にする。ほかはそのまま。 */
export function expandHome(path: string, home: string): string {
  if (path === "~") return home;
  return path.startsWith("~/") ? join(home, path.slice(2)) : path;
}

/**
 * `repos.json` を読む。形が合わない項目（短縮名・owner/repo・プロファイルが規則に合わない、場所が絶対パスでない）と、
 * 前の項目と短縮名・場所・owner/repo（大文字と小文字は区別しない）のどれかが重なる項目は飛ばす。全体が読めない形なら投げる。
 */
export function parseRepos(text: string, home: string): Repo[] {
  return parseData(text, home).repos;
}

/** 読まずに飛ばした項目。`item` は短縮名、なければ場所、どちらもなければ `#<何番目>`（1 から）。 */
export type SkippedEntry = { item: string; reason: string };

/**
 * `repos.json` の内容（書き戻すときに `repos` のほかの鍵も残す）と、読めた一覧と、飛ばした項目。
 * `indices` は、読めた一覧の各項目が `repos` の配列の何番目（0 から）か。
 */
function parseData(text: string, home: string): { data: Record<string, unknown>; repos: Repo[]; indices: number[]; skipped: SkippedEntry[] } {
  const data: unknown = JSON.parse(text);
  const list = isObject(data) ? data.repos : undefined;
  if (!isObject(data) || !Array.isArray(list)) throw new Error("repos が配列ではありません");
  const repos: Repo[] = [];
  const indices: number[] = [];
  const skipped: SkippedEntry[] = [];
  list.forEach((item, index) => {
    const label = labelOf(item, index);
    const repo = repoOf(item, home);
    if (!repo) {
      skipped.push({ item: label, reason: "スキーマに合いません" });
      return;
    }
    const other = repos.find((known) => sameRepo(known, repo));
    if (other) {
      skipped.push({ item: label, reason: `${other.name} と重なります` });
      return;
    }
    repos.push(repo);
    indices.push(index);
  });
  return { data, repos, indices, skipped };
}

function labelOf(item: unknown, index: number): string {
  if (isObject(item) && typeof item.name === "string" && item.name) return item.name;
  if (isObject(item) && typeof item.path === "string" && item.path) return item.path;
  return `#${index + 1}`;
}

/** 短縮名・場所・owner/repo（大文字と小文字は区別しない）のどれかが重なるか。 */
function sameRepo(a: { name: string; path: string; fullName: string }, b: { name: string; path: string; fullName: string }): boolean {
  return a.name === b.name || a.path === b.path || a.fullName.toLowerCase() === b.fullName.toLowerCase();
}

function repoOf(item: unknown, home: string): Repo | null {
  if (!isObject(item)) return null;
  const { path, repo, name, emoji, display_name: displayName, group, added_at: addedText, merge_branches: branchesValue } = item;
  const dirsValue = "excluded_dirs" in item ? item.excluded_dirs : item.test_dirs;
  if (typeof path !== "string" || typeof repo !== "string" || typeof name !== "string") return null;
  if (!SHORT_NAME.test(name) || !FULL_NAME.test(repo)) return null;
  if (group != null && (typeof group !== "string" || (group !== "" && !isGroupName(group)))) return null;
  // 読めないマージを許すブランチは、どのブランチも許すと読まずに、項目を飛ばす（人格はそのリポジトリでマージできない）
  const mergeBranches = branchesValue == null ? [] : Array.isArray(branchesValue) ? mergeBranchesOf(branchesValue) : null;
  if (mergeBranches === null) return null;
  // 読めない対象外フォルダは、項目を飛ばさずにデフォルトとして読む（変化量の数え方が変わるだけ）
  const excludedDirs = (Array.isArray(dirsValue) && excludedDirsOf(dirsValue)) || [];
  const expanded = expandHome(path, home);
  if (!isAbsolute(expanded)) return null;
  // 読めない時刻は、項目を飛ばさずに時刻のないものとして読む
  const addedAt = typeof addedText === "string" ? Date.parse(addedText) : Number.NaN;
  return {
    name,
    displayName: typeof displayName === "string" && displayName ? displayName : name,
    emoji: typeof emoji === "string" && emoji && !emoji.includes(ZWJ) ? emoji : DEFAULT_EMOJI,
    fullName: repo,
    path: trimSlashes(resolve(expanded)),
    group: group || null,
    ...(Number.isFinite(addedAt) ? { addedAt } : {}),
    ...(mergeBranches.length > 0 ? { mergeBranches } : {}),
    ...(excludedDirs.length > 0 ? { excludedDirs } : {}),
  };
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** 末尾の `/` を外す。1 字のパス（`/`）はそのまま。 */
export function trimSlashes(path: string): string {
  if (path.length <= 1) return path;
  let end = path.length;
  while (end > 0 && path[end - 1] === "/") end--;
  return path.slice(0, end);
}

/** ホームの下の場所を `~/…` で、ホームそのものを `~` で書く。`home` がなければそのまま。 */
export function tilde(path: string, home?: string): string {
  if (!home) return path;
  return path === home ? "~" : path.startsWith(`${home}/`) ? `~${path.slice(home.length)}` : path;
}

/** `git -C <パス>` のパスのリポジトリ。パスそのものか、最後の名前が短縮名なら引ける。引けなければ undefined。 */
export function repoAt<T extends { name: string; path: string }>(path: string, repos: readonly T[]): T | undefined {
  const trimmed = trimSlashes(path);
  const name = trimmed.split("/").at(-1) ?? "";
  return repos.find((repo) => repo.path === trimmed) ?? repos.find((repo) => repo.name === name);
}

/** `cwd` が `path` か、その下か。 */
export function within(cwd: string | null, path: string): boolean {
  if (cwd === null) return false;
  const dir = trimSlashes(cwd);
  return dir === path || dir.startsWith(`${path}/`);
}

/**
 * 問い合わせ直す先の、`repos.json` のリポジトリ。コマンドで指したリポジトリ、`git -C` のパスのリポジトリ、コマンドを走らせた場所（`cwd`）のリポジトリ、
 * 人格のリポジトリの順に決める。指したリポジトリが `repos.json` になければ問い合わせない（null）。
 */
export function workRepo(target: WorkTarget, cwd: string | null | undefined, record: PersonaRecord, repos: readonly Repo[]): Repo | null {
  if (target.repo !== null) return repos.find((repo) => repo.fullName.toLowerCase() === target.repo!.toLowerCase()) ?? null;
  if (target.path !== null) {
    const found = repoAt(target.path, repos);
    if (found) return found;
  }
  const here = cwd ? repos.filter((repo) => within(cwd, repo.path)).sort((a, b) => b.path.length - a.path.length)[0] : undefined;
  return here ?? repos.find((repo) => repo.name === record.repo) ?? null;
}

/** 人格の絵文字のない名前（`<表示名>/<担当名>`、メインは `<表示名>`）。 */
export function plainName(repo: Repo, role: string | null): string {
  return role === null ? repo.displayName : `${repo.displayName}/${role}`;
}

/** 人格のセッションの名前（`<絵文字> <表示名>/<担当名>`、メインは `<絵文字> <表示名>`）。 */
export function sessionName(repo: Repo, role: string | null): string {
  return `${repo.emoji} ${plainName(repo, role)}`;
}

/** ディレクトリ名から短縮名を決める。小文字にし、使えない字を `-` にする。何も残らなければ null。 */
export function shortNameOf(dir: string): string | null {
  const name = basename(trimSlashes(dir))
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "");
  return name || null;
}

/** git の remote の URL から GitHub の owner/repo を取る。GitHub の URL でなければ null。 */
export function githubRepoOf(url: string): string | null {
  const match = /^(?:https?:\/\/(?:[^@/]+@)?github\.com\/|ssh:\/\/git@github\.com(?::\d+)?\/|git@github\.com:)([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+?)(?:\.git)?\/?$/.exec(url.trim());
  return match?.[1] ?? null;
}

export type RunResult = { code: number; stdout: string; stderr: string };

export type ReposFileOptions = {
  /** `repos.json` の場所（`DEN_REPOS`）。 */
  file: string;
  home: string;
  /** 外のコマンド（`gh repo clone`、`git remote get-url`）を動かす。`args[0]` がコマンド。`timeoutMs` を過ぎたら止める。`signal` が止まったら、子も含めて止める。 */
  run: (args: string[], cwd?: string, options?: { timeoutMs?: number; signal?: AbortSignal }) => Promise<RunResult>;
  /** clone を待つ上限。既定は CLONE_TIMEOUT_MS。 */
  cloneTimeoutMs?: number;
  /** 読めなかったことを知らせる。既定は console.error。 */
  log?: (message: string) => void;
  /** 既定のプロファイル（`DEN_CLAUDE_DIR`）。プロファイル `xxxx` は `<claudeDir>-xxxx`。既定は `~/.claude`。 */
  claudeDir?: string;
  /** `repos.json` を書いたあとに呼ぶ（den は人格の一覧のリビジョンを増やす）。 */
  onWrite?: () => void;
  /** 今の時刻（ミリ秒）。追加とスキャンで書く登録した時刻（`added_at`）に使う。既定は `Date.now`。 */
  now?: () => number;
};

/** clone を待つ上限。 */
export const CLONE_TIMEOUT_MS = 10 * 60_000;
/** 上限で止めた clone が終わるのを、消す前に待つ上限。 */
const STOP_GRACE_MS = 5_000;

/**
 * clone のために作った上のディレクトリを、`dir` から `first`（`mkdir` の recursive が返した、最初に作ったもの）まで、空なら消す。
 * `first` がなければ（作っていなければ）何もしない。ほかの clone が同じところに作っていれば、空でないので残る。
 */
async function removeParents(dir: string, first: string | undefined): Promise<void> {
  if (!first) return;
  for (let current = dir; current.length >= first.length; current = dirname(current)) {
    try {
      await rmdir(current);
    } catch {
      return;
    }
    if (current === first) return;
  }
}

/**
 * `repos.json` を読んだ結果。`missing` はファイルがないか内容が空（空白だけも）、`unreadable` は読めない（権限など）、`invalid` は形が違う。
 * `skipped` は読まずに飛ばした項目。
 */
export type ReposRead =
  | { kind: "ok"; repos: Repo[]; indices: number[]; data: Record<string, unknown>; skipped: SkippedEntry[] }
  | { kind: "missing" }
  | { kind: "unreadable" | "invalid"; message: string };

/** `repos.json` を読む。den と `den doctor` が使う。 */
export async function readReposFile(file: string, home: string): Promise<ReposRead> {
  let text: string;
  try {
    text = await Bun.file(file).text();
  } catch (error) {
    if ((error as { code?: string }).code === "ENOENT") return { kind: "missing" };
    return { kind: "unreadable", message: error instanceof Error ? error.message : String(error) };
  }
  if (!text.trim()) return { kind: "missing" };
  try {
    return { kind: "ok", ...parseData(text, home) };
  } catch (error) {
    return { kind: "invalid", message: error instanceof Error ? error.message : String(error) };
  }
}

/** 足した 1 件。`path` は `repos.json` に書いた形（`~` から始まることがある）。 */
export type AddedRepo = { name: string; repo: string; path: string; cloned: boolean };
/** 短縮名・場所・owner/repo のどれかが、すでにある項目と重なって足さなかったもの（スキャンでは場所の重なりは返さずに飛ばす）。 */
export type RepoConflict = { name: string; repo: string; path: string; existing: { name: string; repo: string; path: string } };
/** スキャンの結果。`skipped` は GitHub の origin がないなどで足せなかった clone。 */
export type ScanResult = { added: AddedRepo[]; conflicts: RepoConflict[]; skipped: Array<{ path: string; reason: string }> };
/** スキャンの下見の結果。`candidates` は足せる clone（スキャンなら `added` に入るもの）。 */
export type ScanPreview = { candidates: Array<{ name: string; repo: string; path: string }>; conflicts: RepoConflict[]; skipped: Array<{ path: string; reason: string }> };

/**
 * コンソールの一覧の 1 件。`path` は `~` から始まる形で、`present` は手元に保存先（ディレクトリ）があるか。
 * `emoji` と `display_name` は `repos.json` に書かれた値（空なら空。既定で埋めない）。
 * `blocked` は、保存先がないうえに clone もできない理由（保存先にディレクトリでないものがある）。clone できるか、保存先があれば null。
 */
export type RepoRow = {
  name: string;
  repo: string;
  path: string;
  emoji: string;
  display_name: string;
  group: string | null;
  /** マージを許すブランチ。空ならどのブランチも。 */
  merge_branches: string[];
  /** 対象外フォルダ。空ならデフォルト（`test` と `tests`）。 */
  excluded_dirs: string[];
  present: boolean;
  blocked: string | null;
};

/** 一覧の `cloning` の 1 件。`gh repo clone` しているもの。`path` は `~` から始まる形。 */
export type CloningRepo = { name: string; repo: string; path: string };

/** 足しているか clone しているところ。`cloning` は `gh repo clone` を始めたか。 */
type Pending = { name: string; path: string; fullName: string; cloning: boolean };

/** 編集で書き換える項目。省いた項目は変えない。 */
export type RepoEdit = { emoji?: unknown; display_name?: unknown; group?: unknown; merge_branches?: unknown; excluded_dirs?: unknown };

/**
 * den の設定ファイル `repos.json`。追加とスキャンで足す。書くのは den の中で 1 つずつ（`queue`）。
 * ファイルがなければ、一覧は空とみなし、足すときに作る。
 */
export class ReposFile {
  private queue: Promise<unknown> = Promise.resolve();
  /**
   * 足しているところ（clone か origin の確かめの途中）と、載っている項目を clone しているところ（`cloneMissing`）。同じものを続けて頼まれたら `conflict`。
   * `cloning` は `gh repo clone` を始めたか（一覧の `cloning` に載せる）。
   */
  private readonly adding = new Set<Pending>();
  /** 最後に読めた一覧と、その各項目の `repos.json` に書かれた絵文字・表示名。読めないときはこれを使い続ける。 */
  private last: { repos: Repo[]; written: WrittenNames[] } = { repos: [], written: [] };
  /** 最後に知らせた、読めなかった理由。同じ理由は続けて知らせない。 */
  private reported: string | null = null;

  constructor(private readonly options: ReposFileOptions) {}

  get file(): string {
    return this.options.file;
  }

  /** 一覧。ファイルがなければ空。読めなければ、最後に読めた一覧（まだなければ空）。 */
  async read(): Promise<Repo[]> {
    return (await this.snapshot()).repos;
  }

  /**
   * `repos.json` に書かれた短縮名。読めた項目に、飛ばした項目（形が合わない・重なる）の名前も足す。
   * ファイルがない・空・読めない、項目がない、名前の分からない（文字列の `name` を持たない）項目が 1 つでもあれば null。
   */
  async listedNames(): Promise<Set<string> | null> {
    const result = await readReposFile(this.options.file, this.options.home);
    if (result.kind !== "ok") return null;
    const names = new Set<string>();
    for (const item of result.data.repos as unknown[]) {
      if (!isObject(item) || typeof item.name !== "string" || !item.name) return null;
      names.add(item.name);
    }
    return names.size > 0 ? names : null;
  }

  /** `read` の一覧と、その各項目の `repos.json` に書かれた絵文字・表示名。 */
  private async snapshot(): Promise<{ repos: Repo[]; written: WrittenNames[] }> {
    const result = await readReposFile(this.options.file, this.options.home);
    if (result.kind === "ok" || result.kind === "missing") {
      this.reported = null;
      this.last =
        result.kind === "ok"
          ? { repos: result.repos, written: result.indices.map((index) => writtenNames((result.data.repos as unknown[])[index])) }
          : { repos: [], written: [] };
      return this.last;
    }
    const message = `${tilde(this.options.file, this.options.home)} を読めないので、最後に読めた一覧（${this.last.repos.length} 件）を使います: ${result.message}`;
    if (this.reported !== message) (this.options.log ?? console.error)(`repos: ${message}`);
    this.reported = message;
    return this.last;
  }

  /**
   * owner/repo とディレクトリを指定して足す。ディレクトリがなければ `gh repo clone` する。
   * 短縮名はディレクトリ名から決め、すでにある短縮名・場所・owner/repo と重なれば `conflict`。
   * ディレクトリがあれば clone（`.git` がディレクトリ）のときだけ origin を読み、指定の owner/repo と違えば `conflict`、
   * GitHub の origin がなければ `invalid`。clone でなければ（worktree も）`invalid`。
   */
  async add(fullName: string, dir: string): Promise<AddedRepo> {
    if (!FULL_NAME.test(fullName)) throw new DenError("invalid", `owner/repo のパターンではありません: ${fullName}`);
    const path = this.absolute(dir);
    const name = shortNameOf(path);
    if (!name) throw new DenError("invalid", `ディレクトリ名から短縮名を決められません: ${dir}`);
    const candidate = { name, repo: fullName, path };
    const home = this.options.home;
    // clone の前に重なりを見る。clone は書く列（serial）の外で済ませ、編集やスキャンを待たせない
    const before = conflictOf(candidate, (await this.load()).repos, home);
    if (before) throw new DenError("conflict", conflictText(before));
    const busy = [...this.adding].find((other) => sameRepo(other, { name, path, fullName }));
    if (busy) throw new DenError("conflict", `${tilde(busy.path, home)}（${busy.fullName}）を足しているところです`);
    const pending: Pending = { name, path, fullName, cloning: false };
    this.adding.add(pending);
    try {
      let cloned = false;
      const shown = tilde(path, home);
      if (await exists(path)) {
        if (!(await isDir(join(path, ".git")))) {
          const reason = (await exists(join(path, ".git"))) ? ".git がディレクトリではありません（worktree など）" : "clone ではありません";
          throw new DenError("invalid", `${shown} はありますが、${reason}`);
        }
        const { repo: origin } = await this.origin(path);
        if (!origin) throw new DenError("invalid", `${shown} の origin が GitHub のリポジトリではありません`);
        if (origin.toLowerCase() !== fullName.toLowerCase()) throw new DenError("conflict", `${shown} の origin は ${origin} で、${fullName} と違います`);
      } else {
        pending.cloning = true;
        await this.clone(fullName, path);
        cloned = true;
      }
      // 列の中で読み直し、重なりを見直してから書く（clone の間にほかの追加やスキャンが書いたかもしれない）
      return await this.serial(async () => {
        const { data, entries, repos } = await this.load();
        const conflict = conflictOf(candidate, repos, home);
        if (conflict) throw new DenError("conflict", conflictText(conflict));
        const entry = newEntry(name, fullName, path, home, this.now());
        await this.write(data, [...entries, entry]);
        return { name, repo: fullName, path: entry.path, cloned };
      });
    } finally {
      this.adding.delete(pending);
    }
  }

  /**
   * `gh repo clone`。上限（`cloneTimeoutMs`）を過ぎたら止めて `github_failed`。
   * 保存先は clone の前にないことを確かめる（あれば `conflict`）。失敗か上限で止めたら、保存先（clone の前になかったので clone が作ったもの）と、
   * そのために作った上のディレクトリのうち空のものを消す。消せなくてもログに出し、clone の失敗を返す。
   */
  private async clone(fullName: string, path: string): Promise<void> {
    const timeoutMs = this.options.cloneTimeoutMs ?? CLONE_TIMEOUT_MS;
    const firstParent = await mkdir(dirname(path), { recursive: true });
    if (await exists(path)) throw new DenError("conflict", `${tilde(path, this.options.home)} はもうあります`);
    const stopper = new AbortController();
    const timer = setTimeout(() => stopper.abort(), timeoutMs);
    const stopped = new Promise<"timeout">((done) => stopper.signal.addEventListener("abort", () => done("timeout"), { once: true }));
    const running = this.options.run(["gh", "repo", "clone", fullName, path], undefined, { signal: stopper.signal });
    try {
      const result = await Promise.race([running, stopped]);
      if (result !== "timeout" && result.code === 0) return;
      if (result === "timeout" || stopper.signal.aborted) {
        // 終わるのを待ってから消す（書いている途中に消すと、後から書かれたものが残る）
        await Promise.race([running.catch(() => undefined), Bun.sleep(STOP_GRACE_MS)]);
        const limit = timeoutMs >= 60_000 ? `${Math.round(timeoutMs / 60_000)} 分` : `${Math.round(timeoutMs / 1000)} 秒`;
        throw new DenError("github_failed", `${fullName} の clone が ${limit}で終わらないので中断しました`);
      }
      throw new DenError("github_failed", `${fullName} を clone できません: ${firstLine(result.stderr || result.stdout)}`);
    } catch (error) {
      await this.removeClone(path, firstParent);
      throw error;
    } finally {
      clearTimeout(timer);
    }
  }

  /** 失敗した clone の保存先と、そのために作った上のディレクトリのうち空のものを消す。消せなければログに出す。 */
  private async removeClone(path: string, firstParent: string | undefined): Promise<void> {
    try {
      await rm(path, { recursive: true, force: true });
      await removeParents(dirname(path), firstParent);
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      (this.options.log ?? console.error)(`repos: 失敗した clone の ${tilde(path, this.options.home)} を消せません: ${reason}`);
    }
  }

  /** clone の origin。`found` は origin があるか、`repo` はその GitHub の owner/repo（なければ、GitHub でなければ null）。 */
  private async origin(path: string): Promise<{ found: boolean; repo: string | null }> {
    const remote = await this.options.run(["git", "-C", path, "remote", "get-url", "origin"]);
    return remote.code === 0 ? { found: true, repo: githubRepoOf(remote.stdout) } : { found: false, repo: null };
  }

  /**
   * 指定したディレクトリの下（それ自身も含め、深さ SCAN_DEPTH まで）から clone 済みのリポジトリを探して足す。
   * 隠しディレクトリと node_modules には降りず、見つけたリポジトリの中にも降りない。
   * すでに載っている場所は飛ばし、短縮名か owner/repo が重なるものは足さずに `conflicts` に返す。
   * GitHub の origin がないものは `skipped` に返す。
   */
  scan(dir: string): Promise<ScanResult> {
    return this.serial(async () => {
      const { data, entries, repos } = await this.load();
      const { found, conflicts, skipped } = await this.survey(dir, repos);
      if (found.length) await this.write(data, [...entries, ...found]);
      return { added: found.map((entry) => ({ name: entry.name, repo: entry.repo, path: entry.path, cloned: false })), conflicts, skipped };
    });
  }

  /**
   * スキャンの下見。`scan` と同じように探すが、`repos.json` には書かない。足せるものを `candidates` に返す。
   * 一覧は den と同じ読み方（読めなければ最後に読めた一覧）で比べる。
   */
  async previewScan(dir: string): Promise<ScanPreview> {
    // 書かないので、書く列（serial）には入れない。clone 中の追加を待たず、編集も塞がない
    const { found, conflicts, skipped } = await this.survey(dir, await this.read());
    return { candidates: found.map((entry) => ({ name: entry.name, repo: entry.repo, path: entry.path })), conflicts, skipped };
  }

  /** `dir` の下の clone から、`repos` に足せる項目と、重なったものと、飛ばしたもの。書かない。 */
  private async survey(dir: string, repos: readonly Repo[]): Promise<{ found: RepoEntry[]; conflicts: RepoConflict[]; skipped: Array<{ path: string; reason: string }> }> {
    const root = this.absolute(dir);
    if (!(await isDir(root))) throw new DenError("not_found", `ディレクトリがありません: ${dir}`);
    const clones = await findClones(root, SCAN_DEPTH);
    const home = this.options.home;
    const known = repos.map((repo) => ({ name: repo.name, fullName: repo.fullName, path: repo.path }));
    const found: RepoEntry[] = [];
    const conflicts: RepoConflict[] = [];
    const skipped: Array<{ path: string; reason: string }> = [];
    const now = this.now();
    for (const path of clones) {
      if (known.some((repo) => repo.path === path)) continue; // 載っている
      const { found: hasOrigin, repo: fullName } = await this.origin(path);
      if (!fullName) {
        skipped.push({ path: tilde(path, home), reason: hasOrigin ? "origin が GitHub ではありません" : "origin がありません" });
        continue;
      }
      const name = shortNameOf(path);
      if (!name) {
        skipped.push({ path: tilde(path, home), reason: "ディレクトリ名から短縮名を決められません" });
        continue;
      }
      const conflict = conflictOf({ name, repo: fullName, path }, known, home);
      if (conflict) {
        conflicts.push(conflict);
        continue;
      }
      found.push(newEntry(name, fullName, path, home, now));
      known.push({ name, fullName, path });
    }
    return { found, conflicts, skipped };
  }

  /** コンソールの一覧。`read` と同じ一覧の全項目を、手元に保存先があるか（`present`）を添えて返す。手元にないものも返す。 */
  async list(): Promise<RepoRow[]> {
    return this.rowsOf(await this.snapshot());
  }

  /**
   * コンソールの一覧（`list`）と、編集で選べるプロファイル（`groups`）と、clone しているところ（`cloning`）。`repos.json` は 1 回だけ読む。
   * `cloning` は、追加（`add`）か載っている項目の clone（`cloneMissing`）で `gh repo clone` しているもの。追加なら、終わるまで `repos` には載らない。
   */
  async listing(): Promise<{ repos: RepoRow[]; groups: Array<string | null>; cloning: CloningRepo[] }> {
    // clone しているものを一覧より先に読む。追加は書いてから外すので、その間に終わったものも一覧のほうに載る（両方に載ることはあっても、どちらにも載らないことはない）
    const cloning = this.cloning();
    const shot = await this.snapshot();
    const [repos, groups] = await Promise.all([this.rowsOf(shot), this.groupsOf(shot.repos)]);
    return { repos, groups, cloning };
  }

  /** `gh repo clone` しているもの。短縮名の順。 */
  cloning(): CloningRepo[] {
    return [...this.adding]
      .filter((pending) => pending.cloning)
      .map((pending) => ({ name: pending.name, repo: pending.fullName, path: tilde(pending.path, this.options.home) }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  /** 返す行の保存先の様子。clone している保存先は、作りかけなので手元にないとみなす。 */
  private async shownPresence(path: string): Promise<Presence> {
    if ([...this.adding].some((pending) => pending.cloning && pending.path === path)) return { present: false, blocked: null };
    return presence(path);
  }

  private async rowsOf({ repos, written }: { repos: Repo[]; written: WrittenNames[] }): Promise<RepoRow[]> {
    const states = await Promise.all(repos.map((repo) => this.shownPresence(repo.path)));
    return repos.map((repo, index) => rowOf(repo, written[index]!, states[index]!, this.options.home));
  }

  /**
   * 短縮名 `name` の項目の絵文字（`emoji`）・表示名（`display_name`）・プロファイル（`group`）・マージを許すブランチ（`merge_branches`）・対象外フォルダ（`excluded_dirs`）を書き換える。省いた項目は変えない。
   * マージを許すブランチと対象外フォルダは、文字列の配列か改行で区切った文字列。空にすると `repos.json` から鍵を消す（どのブランチも許す、デフォルトを除く）。
   * 項目を書くときは、前の名前の `test_dirs` を `excluded_dirs` に移す。
   * 保存先と短縮名とほかの鍵は変えない。プロファイルは null（既定）か、`repos.json` で使われているものか、
   * ディレクトリ（`<claudeDir>-<名前>`）があるものだけ。
   * ない短縮名は `not_found`、形の合わない値は `invalid`。書き換えた後の行を返す。
   */
  edit(name: string, changes: RepoEdit): Promise<RepoRow> {
    return this.serial(async () => {
      const update: Partial<Pick<RepoEntry, "emoji" | "display_name" | "group">> = {};
      // ZWJ を含む絵文字も書く（表示では 💻 になる）。list_repos の値をそのまま送り返せるように
      if (changes.emoji !== undefined) {
        if (typeof changes.emoji !== "string") throw new DenError("invalid", "emoji は文字列です");
        update.emoji = changes.emoji.trim();
      }
      if (changes.display_name !== undefined) {
        if (typeof changes.display_name !== "string") throw new DenError("invalid", "display_name は文字列です");
        update.display_name = changes.display_name.trim();
      }
      let branches: string[] | undefined;
      if (changes.merge_branches !== undefined) {
        const parsed = mergeBranchesOf(changes.merge_branches);
        if (parsed === null) throw new DenError("invalid", "merge_branches は文字列の配列で、** は使えません（* は / をまたぎません）");
        branches = parsed;
      }
      let excludedDirs: string[] | undefined;
      if (changes.excluded_dirs !== undefined) {
        const parsed = excludedDirsOf(changes.excluded_dirs);
        if (parsed === null) throw new DenError("invalid", "対象外フォルダ（excluded_dirs）は、リポジトリの直下からのフォルダのパスで書いてください（* と .. は使えません）");
        excludedDirs = parsed;
      }
      const group = groupArg(changes.group);
      const { data, entries, repos, indices } = await this.load();
      const at = repos.findIndex((repo) => repo.name === name);
      if (at < 0) throw new DenError("not_found", `リポジトリが見つかりません: ${name}`);
      const index = indices[at]!;
      const current = entries[index] as Record<string, unknown>;
      if (group !== undefined) {
        if (group !== null && group !== repos[at]!.group && !(await this.selectable(group, repos))) throw new DenError("invalid", `選べないプロファイルです: ${group}`);
        update.group = group;
      }
      const written = writtenNames(current);
      const same =
        (update.emoji === undefined || update.emoji === written.emoji) &&
        (update.display_name === undefined || update.display_name === written.display_name) &&
        (update.group === undefined || update.group === repos[at]!.group) &&
        (branches === undefined || branches.join("\n") === (repos[at]!.mergeBranches ?? []).join("\n")) &&
        (excludedDirs === undefined || excludedDirs.join("\n") === (repos[at]!.excludedDirs ?? []).join("\n"));
      const next = [...entries];
      // 変わらなければ書かない（onWrite も呼ばない）
      if (!same) {
        const entry: Record<string, unknown> = { ...current, ...update };
        if (branches !== undefined && branches.length > 0) entry.merge_branches = branches;
        else if (branches !== undefined) delete entry.merge_branches;
        // 前の名前の鍵は、読んだ値（repoOf と同じ）を新しい名前に移してから消す
        const dirs = excludedDirs ?? repos[at]!.excludedDirs ?? [];
        delete entry.test_dirs;
        if (dirs.length > 0) entry.excluded_dirs = dirs;
        else delete entry.excluded_dirs;
        next[index] = entry;
        await this.write(data, next);
      }
      const repo = repoOf(next[index], this.options.home)!;
      return rowOf(repo, writtenNames(next[index]), await this.shownPresence(repo.path), this.options.home);
    });
  }

  /** 編集で選べるプロファイルか。`repos.json` で使われているか、そのディレクトリ（`profileOf`）がある。 */
  private async selectable(group: string, repos: readonly Repo[]): Promise<boolean> {
    if (!isGroupName(group)) return false;
    if (repos.some((repo) => repo.group === group)) return true;
    return isDir(profileOf(this.claudeDir(), "", group).dir);
  }

  private claudeDir(): string {
    return this.options.claudeDir ?? join(this.options.home, ".claude");
  }

  /**
   * 編集で選べるプロファイル（`edit` が受けるもの）。既定（null）を先頭に、`repos.json` で使われているものと、
   * ディレクトリ（`<claudeDir>-<名前>`）があるものを名前の順で。一覧は `read` と同じ読み方。
   */
  async groups(): Promise<Array<string | null>> {
    return this.groupsOf(await this.read());
  }

  private async groupsOf(repos: readonly Repo[]): Promise<Array<string | null>> {
    const used = repos.map((repo) => repo.group).filter((group): group is string => group !== null);
    const claudeDir = this.claudeDir();
    const prefix = `${basename(claudeDir)}-`;
    let names: string[] = [];
    try {
      names = (await readdir(dirname(claudeDir))).filter((name) => name.startsWith(prefix)).map((name) => name.slice(prefix.length));
    } catch {
      // プロファイルを置く場所が読めなければ、使われているプロファイルだけ
    }
    const profiles: string[] = [];
    for (const name of names) if (isGroupName(name) && (await isDir(profileOf(claudeDir, "", name).dir))) profiles.push(name);
    return [null, ...[...new Set([...used, ...profiles])].sort()];
  }

  /**
   * 載っている項目 `name` の保存先がなければ `gh repo clone` する（コンソールの「クローン」）。`repos.json` は書かない。
   * ない短縮名は `not_found`。保存先がもうあるか、ディレクトリでないもの（ファイル・リンク）があれば `conflict`（後者は一覧の `blocked` と同じ理由）。
   * 同じものを足すか clone しているところなら `conflict`。clone の失敗と上限で止めたものは `github_failed`。
   * clone した後に読み直した行を返す（clone の間の編集も映す）。
   */
  async cloneMissing(name: string): Promise<RepoRow> {
    const before = await this.snapshot();
    const repo = before.repos.find((row) => row.name === name);
    if (!repo) throw new DenError("not_found", `リポジトリが見つかりません: ${name}`);
    const home = this.options.home;
    const state = await presence(repo.path);
    if (state.present) throw new DenError("conflict", `${tilde(repo.path, home)} はもうあります`);
    if (state.blocked) throw new DenError("conflict", `${tilde(repo.path, home)} に${state.blocked}`);
    const pending: Pending = { name: repo.name, path: repo.path, fullName: repo.fullName, cloning: true };
    const busy = [...this.adding].find((other) => sameRepo(other, pending));
    if (busy) throw new DenError("conflict", `${tilde(busy.path, home)}（${busy.fullName}）を足しているところです`);
    this.adding.add(pending);
    try {
      await this.clone(repo.fullName, repo.path);
    } finally {
      this.adding.delete(pending);
    }
    const after = await this.snapshot();
    const at = after.repos.findIndex((row) => row.name === name);
    // clone の間に一覧から消えたら、clone の前に読んだ形で返す
    if (at < 0) return rowOf(repo, before.written[before.repos.indexOf(repo)]!, await this.shownPresence(repo.path), home);
    return rowOf(after.repos[at]!, after.written[at]!, await this.shownPresence(after.repos[at]!.path), home);
  }

  private serial<T>(task: () => Promise<T>): Promise<T> {
    const run = this.queue.then(task, task);
    this.queue = run.catch(() => undefined);
    return run;
  }

  private now(): number {
    return (this.options.now ?? Date.now)();
  }

  private absolute(dir: string): string {
    const expanded = expandHome(dir.trim(), this.options.home);
    if (!isAbsolute(expanded)) throw new DenError("invalid", `ディレクトリは絶対パスか ~ から始まるパスで書いてください: ${dir}`);
    return trimSlashes(resolve(expanded));
  }

  /** 書き戻す内容（`repos` のほかの鍵も）と項目（読めた形のまま。飛ばした項目も残す）と、読めた一覧。 */
  private async load(): Promise<{ data: Record<string, unknown>; entries: unknown[]; repos: Repo[]; indices: number[] }> {
    const result = await readReposFile(this.options.file, this.options.home);
    if (result.kind === "missing") return { data: {}, entries: [], repos: [], indices: [] };
    if (result.kind !== "ok") throw new DenError("invalid", `${tilde(this.options.file, this.options.home)} を読めないので書きません: ${result.message}`);
    return { data: result.data, entries: result.data.repos as unknown[], repos: result.repos, indices: result.indices };
  }

  /** `data` の `repos` を `entries` にして書く。ほかの鍵はそのまま残す。 */
  private async write(data: Record<string, unknown>, entries: unknown[]): Promise<void> {
    const file = this.options.file;
    await mkdir(dirname(file), { recursive: true });
    const temp = `${file}.${process.pid}.tmp`;
    await writeFile(temp, `${JSON.stringify({ ...data, repos: entries }, null, 2)}\n`);
    await rename(temp, file);
    this.options.onWrite?.();
  }
}

/** `repos.json` に書かれた絵文字・表示名。文字列でなければ空。 */
type WrittenNames = { emoji: string; display_name: string };

function writtenNames(item: unknown): WrittenNames {
  const { emoji, display_name: displayName } = isObject(item) ? item : {};
  return { emoji: typeof emoji === "string" ? emoji : "", display_name: typeof displayName === "string" ? displayName : "" };
}

function rowOf(repo: Repo, written: WrittenNames, state: Presence, home: string): RepoRow {
  return { name: repo.name, repo: repo.fullName, path: tilde(repo.path, home), ...written, group: repo.group, merge_branches: repo.mergeBranches ?? [], excluded_dirs: repo.excludedDirs ?? [], ...state };
}

/** 保存先の様子。`present` はディレクトリがあるか。`blocked` は、ないうえに clone もできない理由（ディレクトリでないものがある）。 */
type Presence = { present: boolean; blocked: string | null };

async function presence(path: string): Promise<Presence> {
  if (await isDir(path)) return { present: true, blocked: null };
  // 一覧の present（ディレクトリか）と clone の確かめ（何かあるか）をそろえる。ファイルや壊れたリンクがあれば clone できない
  if (await exists(path)) return { present: false, blocked: "ディレクトリでないもの（ファイルかリンク）があります" };
  return { present: false, blocked: null };
}

function newEntry(name: string, fullName: string, path: string, home: string, now: number): RepoEntry {
  return { path: tilde(path, home), repo: fullName, name, emoji: "", display_name: "", group: null, added_at: new Date(now).toISOString() };
}

/** すでにある項目のうち、短縮名・場所・owner/repo のどれかが重なるもの。なければ null。 */
function conflictOf(
  candidate: { name: string; repo: string; path: string },
  known: ReadonlyArray<{ name: string; fullName: string; path: string }>,
  home: string,
): RepoConflict | null {
  const other = known.find((repo) => sameRepo(repo, { name: candidate.name, path: candidate.path, fullName: candidate.repo }));
  if (!other) return null;
  return {
    name: candidate.name,
    repo: candidate.repo,
    path: tilde(candidate.path, home),
    existing: { name: other.name, repo: other.fullName, path: tilde(other.path, home) },
  };
}

function conflictText(conflict: RepoConflict): string {
  const { existing } = conflict;
  if (existing.path === conflict.path) return `${conflict.path} はすでに載っています（${existing.name}、${existing.repo}）`;
  if (existing.name === conflict.name) return `短縮名 ${conflict.name} はすでにあります（${existing.repo}、${existing.path}）`;
  return `${conflict.repo} はすでに載っています（${existing.name}、${existing.path}）`;
}

/** `root` の下の clone（`.git` のディレクトリがある所）。並びは名前の順。 */
async function findClones(root: string, depth: number): Promise<string[]> {
  if (await isDir(join(root, ".git"))) return [root];
  if (depth === 0) return [];
  let names: string[];
  try {
    names = (await readdir(root, { withFileTypes: true }))
      .filter((entry) => entry.isDirectory() && !entry.name.startsWith(".") && !SCAN_SKIP.has(entry.name))
      .map((entry) => entry.name)
      .sort();
  } catch {
    return [];
  }
  const found: string[] = [];
  for (const name of names) found.push(...(await findClones(join(root, name), depth - 1)));
  return found;
}

async function exists(path: string): Promise<boolean> {
  try {
    await lstat(path);
    return true;
  } catch {
    return false;
  }
}

function firstLine(text: string): string {
  return text.trim().split("\n")[0] ?? "";
}
