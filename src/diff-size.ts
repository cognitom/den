/** PR の変化量。ファイルごとの + と − の行数を、対象外フォルダ・ロックファイル・それ以外に分けて数える。 */

export type Lines = { added: number; removed: number };

/** PR のファイル 1 つの + と − の行数。`path` はリポジトリの直下からのパス。 */
export type FileLines = Lines & { path: string };

/**
 * PR の変化量。`many_files` なら、ファイルが `FILES_LIMIT` を超えるので分けておらず、`added`・`removed` は全体の行数。
 * 分けたときの `added`・`removed` は、対象外フォルダとロックファイルを除いた行数。`kinds` はその拡張子ごとの内訳（行数の多い順）、
 * `excluded` は対象外フォルダの下の行数。
 */
export type DiffSize = (Lines & { many_files: true }) | (Lines & { many_files: false; kinds: Array<Lines & { name: string }>; excluded: Lines });

/** 変化量を分けるファイルの数の上限（GitHub が 1 ページで返す上限）。 */
export const FILES_LIMIT = 100;

/** PR の変化量の元。`changed_files`・`added`・`removed` は PR 全体の数。 */
export type PullLines = Lines & { changed_files: number; files: FileLines[] };

/** 対象外フォルダを決めていないときに除く、テストのフォルダ。 */
const DEFAULT_EXCLUDED: ReadonlySet<string> = new Set(["test", "tests"]);

const LOCK_FILES: ReadonlySet<string> = new Set([
  "bun.lock", "bun.lockb", "package-lock.json", "npm-shrinkwrap.json", "yarn.lock", "pnpm-lock.yaml", "deno.lock",
  "composer.lock", "Gemfile.lock", "Cargo.lock", "poetry.lock", "uv.lock", "pdm.lock", "Pipfile.lock",
  "go.sum", "mix.lock", "pubspec.lock", "Podfile.lock", "Package.resolved", "packages.lock.json", "gradle.lockfile", "flake.lock",
]);

function fileName(path: string): string {
  return path.slice(path.lastIndexOf("/") + 1);
}

export function isLockFile(path: string): boolean {
  return LOCK_FILES.has(fileName(path));
}

/**
 * 対象外フォルダの下にあるか。`excludedDirs`（`Repo.excludedDirs`。リポジトリの直下からのフォルダのパス）があれば、そのどれかの下にあるものだけ。
 * なければ、途中に `test` か `tests` のフォルダ（大文字と小文字を区別しない）があるもの。ファイル名では見分けない。
 */
export function isExcludedFile(path: string, excludedDirs: readonly string[] = []): boolean {
  if (excludedDirs.length > 0) return excludedDirs.some((dir) => path.startsWith(`${dir}/`));
  return path.split("/").slice(0, -1).some((dir) => DEFAULT_EXCLUDED.has(dir.toLowerCase()));
}

/** 内訳の名前。拡張子（`.ts`。小文字にそろえる）か、拡張子がなければ（`Justfile`・`.gitignore`）ファイル名。 */
export function kindOf(path: string): string {
  const name = fileName(path);
  const dot = name.lastIndexOf(".");
  return dot > 0 && dot < name.length - 1 ? name.slice(dot).toLowerCase() : name;
}

/** PR の変化量。ファイルが `FILES_LIMIT` を超えるなら分けない（`files` は呼ばない）。 */
export function diffSize(total: Omit<PullLines, "files">, files: () => readonly FileLines[], excludedDirs: readonly string[] = []): DiffSize {
  if (total.changed_files > FILES_LIMIT) return { many_files: true, added: total.added, removed: total.removed };
  return splitDiff(files(), excludedDirs);
}

/**
 * 複数の PR の変化量を足して 1 つにする（1 つの issue を閉じた PR が複数あるとき）。なければ null。
 * どれかのファイルが `FILES_LIMIT` を超えるなら、分けずに `many_files` にする。そのときは、分けた PR も対象外フォルダの分を足し戻した全体の数で足す。
 * （ロックファイルの分は、分けた PR に残していないので足し戻せない。）
 */
export function sumDiff(diffs: readonly DiffSize[]): DiffSize | null {
  if (diffs.length === 0) return null;
  if (diffs.length === 1) return diffs[0]!;
  const split = diffs.filter((d): d is Extract<DiffSize, { many_files: false }> => !d.many_files);
  if (split.length < diffs.length) {
    const whole = (d: DiffSize): Lines => (d.many_files ? d : { added: d.added + d.excluded.added, removed: d.removed + d.excluded.removed });
    const lines = diffs.map(whole);
    return { many_files: true, added: lines.reduce((n, l) => n + l.added, 0), removed: lines.reduce((n, l) => n + l.removed, 0) };
  }
  const added = split.reduce((n, d) => n + d.added, 0);
  const removed = split.reduce((n, d) => n + d.removed, 0);
  const excluded: Lines = { added: 0, removed: 0 };
  const kinds = new Map<string, Lines>();
  for (const d of split) {
    excluded.added += d.excluded.added;
    excluded.removed += d.excluded.removed;
    for (const k of d.kinds) {
      const to = kinds.get(k.name) ?? { added: 0, removed: 0 };
      to.added += k.added;
      to.removed += k.removed;
      kinds.set(k.name, to);
    }
  }
  const sorted = [...kinds].map(([name, lines]) => ({ name, ...lines }));
  sorted.sort((a, b) => b.added + b.removed - (a.added + a.removed) || (a.name < b.name ? -1 : 1));
  return { many_files: false, added, removed, kinds: sorted, excluded };
}

/** ファイルの一覧から変化量を数える。行数の変わらない種類（画像、名前だけの変更）は内訳に入れない。`excludedDirs` は `isExcludedFile` と同じ。 */
export function splitDiff(files: readonly FileLines[], excludedDirs: readonly string[] = []): DiffSize {
  const total: Lines = { added: 0, removed: 0 };
  const excluded: Lines = { added: 0, removed: 0 };
  const kinds = new Map<string, Lines>();
  const add = (to: Lines, file: FileLines) => {
    to.added += file.added;
    to.removed += file.removed;
  };
  for (const file of files) {
    if (file.added + file.removed === 0 || isLockFile(file.path)) continue;
    if (isExcludedFile(file.path, excludedDirs)) {
      add(excluded, file);
      continue;
    }
    add(total, file);
    const name = kindOf(file.path);
    const kind = kinds.get(name) ?? { added: 0, removed: 0 };
    add(kind, file);
    kinds.set(name, kind);
  }
  const sorted = [...kinds].map(([name, lines]) => ({ name, ...lines }));
  sorted.sort((a, b) => b.added + b.removed - (a.added + a.removed) || (a.name < b.name ? -1 : 1));
  return { many_files: false, ...total, kinds: sorted, excluded };
}
