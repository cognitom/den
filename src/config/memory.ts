/**
 * 人格のメモリの場所。リポジトリごとに `~/.config/den/memory/<短縮名>/` の 1 か所に置き、メインと担当、どのプロファイルでも共有する。
 * den が人格のセッションを起動するとき、`--settings` の `autoMemoryDirectory` でこの場所を渡す。
 * 場所がないか空なら、起動するプロファイルの前の場所（`projects/<作業ディレクトリ>/memory/`）のファイルをコピーしてから起動する。前の場所には手を付けない。
 * `repos.json` から外したリポジトリの場所は、設定をコミットした後に消す（設定の git の履歴から戻せる）。
 */
import { copyFile, mkdir, readdir, rm } from "node:fs/promises";
import { dirname, join, relative } from "node:path";
import { isDir } from "./fs-util.ts";
import { transcriptPath } from "../transcript/logs.ts";
import { SHORT_NAME } from "./repos.ts";

/** メモリの置き場所。`configDir` は den の設定のディレクトリ（`~/.config/den`、`DEN_CONFIG_DIR`）。リポジトリごとに `<ここ>/<短縮名>/`。 */
export function memoryRoot(configDir: string): string {
  return join(configDir, "memory");
}

/** リポジトリ `name`（短縮名）のメモリの場所。`root` は `memoryRoot` の返すもの。 */
export function memoryDirOf(root: string, name: string): string {
  return join(root, name);
}

/** プロファイル `claudeDir` で、作業ディレクトリ `cwd` のセッションが既定で使うメモリの場所（Claude Code の `projects/<作業ディレクトリ>/memory/`）。 */
export function profileMemoryDir(claudeDir: string, cwd: string): string {
  return join(dirname(transcriptPath(claudeDir, cwd, "_")), "memory");
}

/**
 * リポジトリのメモリの場所を用意して返す（`0700`）。場所がないか空なら、`from`（前の場所）のファイルを、下のディレクトリも含めてコピーする。
 * `from` には手を付けない。`from` がなければ空のまま。コピーしたファイルの数も返す。
 */
export async function prepareMemory(dir: string, from: string): Promise<{ dir: string; copied: number }> {
  await mkdir(dir, { recursive: true, mode: 0o700 });
  if ((await readdir(dir)).length > 0) return { dir, copied: 0 };
  const files = await filesUnder(from);
  for (const name of files) {
    const target = join(dir, name);
    await mkdir(dirname(target), { recursive: true, mode: 0o700 });
    await copyFile(join(from, name), target);
  }
  return { dir, copied: files.length };
}

/**
 * 置き場所 `root` の下の、`keep` にない短縮名のメモリの場所（直下の、短縮名の形のディレクトリ）を消す。消した短縮名を名前の順で返す。
 * ほかのディレクトリと直下のファイルには手を付けない。`root` がなければ何もしない。
 */
export async function pruneMemory(root: string, keep: ReadonlySet<string>): Promise<string[]> {
  if (!(await isDir(root))) return [];
  const names = (await readdir(root, { withFileTypes: true }))
    .filter((entry) => entry.isDirectory() && SHORT_NAME.test(entry.name) && !keep.has(entry.name))
    .map((entry) => entry.name)
    .sort();
  for (const name of names) await rm(join(root, name), { recursive: true, force: true });
  return names;
}

/** `dir` の下のファイル（相対パス、名前の順）。ディレクトリがなければ空。 */
async function filesUnder(dir: string): Promise<string[]> {
  if (!(await isDir(dir))) return [];
  const entries = await readdir(dir, { recursive: true, withFileTypes: true });
  return entries
    .filter((entry) => entry.isFile())
    .map((entry) => relative(dir, join(entry.parentPath, entry.name)))
    .sort();
}
