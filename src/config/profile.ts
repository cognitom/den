import { stat } from "node:fs/promises";
import { DenError } from "../state/errors.ts";

/** API の `group` の値。省略は `undefined`（リポジトリの既定）、null と空文字は既定のプロファイル。 */
export function groupArg(value: unknown): string | null | undefined {
  if (value === undefined) return undefined;
  if (value === null || value === "") return null;
  if (typeof value === "string") return value;
  throw new DenError("invalid", "group は文字列か null です");
}

/** Claude のプロファイル（設定のディレクトリ）。 */
export type Profile = {
  /** トランスクリプトやバックグラウンドセッションの状態を置くディレクトリ。 */
  dir: string;
  /** workspace trust を記録する `.claude.json`。 */
  config: string;
  /** `CLAUDE_CONFIG_DIR` に渡す値。既定のプロファイルでは渡さない。 */
  configDir: string | undefined;
};

/**
 * 既定のプロファイル（null）は `claudeDir` と `claudeConfig` をそのまま使う。
 * プロファイル `xxxx` は `<claudeDir>-xxxx` を `CLAUDE_CONFIG_DIR` にし、`.claude.json` もその中に置く。
 */
export function profileOf(claudeDir: string, claudeConfig: string, group: string | null): Profile {
  if (group === null) return { dir: claudeDir, config: claudeConfig, configDir: undefined };
  const dir = `${claudeDir}-${group}`;
  return { dir, config: `${dir}/.claude.json`, configDir: dir };
}

/** 選べるプロファイル。既定のプロファイル（null）と、`repos.json` に出てくるもの。 */
export function groupsOf(repos: ReadonlyArray<{ group: string | null }>): Array<string | null> {
  const named = repos.flatMap((repo) => (repo.group === null ? [] : [repo.group]));
  return [null, ...[...new Set(named)].sort()];
}

/** 記録に書くプロファイルの名前。既定のプロファイルは「指定なし」。 */
export function groupLabel(group: string | null): string {
  return group === null ? "指定なし" : group;
}

/** 読んだプロファイルのモデル。設定のファイルのパスごとに、更新の時刻と一緒に覚える（見回りのたびに読み直さない）。 */
const profileModels = new Map<string, { mtime: number; model: string | null }>();

/**
 * プロファイルの既定のモデル（`<dir>/settings.json` の `model`）。ファイルがない、読めない、`model` が文字列でなければ null。
 * 人格がモデルを選んでいないときに動くモデルを、コンソールに示すのに使う。
 */
export async function profileModel(dir: string): Promise<string | null> {
  const file = `${dir}/settings.json`;
  const mtime = await stat(file).then((s) => s.mtimeMs, () => null);
  if (mtime === null) {
    profileModels.delete(file);
    return null;
  }
  const known = profileModels.get(file);
  if (known?.mtime === mtime) return known.model;
  const model = await Bun.file(file)
    .json()
    .then((settings: unknown) => {
      const value = typeof settings === "object" && settings !== null ? (settings as { model?: unknown }).model : undefined;
      return typeof value === "string" && value ? value : null;
    })
    .catch(() => null);
  profileModels.set(file, { mtime, model });
  return model;
}
