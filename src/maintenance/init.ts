/**
 * `den init`（空の設定を作る）と `den init --sync <owner/repo> [--clone]`（GitHub にバックアップした設定を取り込む）。`den serve` の前に打つ。
 * どちらも、設定のディレクトリ（`~/.config/den/`）がまだないか空のときだけ打てる。
 */
import { mkdir, readFile } from "node:fs/promises";
import { dirname, join } from "node:path";

import type { Canon } from "../config/canon.ts";
import { writeAtomic } from "../config/fs-util.ts";
import { type ReposFile, tilde } from "../config/repos.ts";
import { MODELS, originOf, type PersonaRecord } from "../state/store.ts";

export const INIT_USAGE = "den init [--sync <owner/repo> [--clone]]";

export type InitOptions = {
  canon: Canon;
  /** den が読む人格の記録（`~/.local/state/den/personas.json`）。取り込んだ設定の `personas.json` から作る。 */
  storeFile: string;
  /** den が読む `repos.json`。`--clone` で、手元にないリポジトリを clone する。 */
  reposFile: ReposFile;
  /** den が動いているか。動いていれば断る（人格の記録を den が書き戻すので）。 */
  running: () => Promise<boolean>;
  home: string;
  out: (text: string) => void;
  err: (text: string) => void;
};

/** `den init` を打つ。使い方の誤りは 2、失敗は 1。 */
export async function runInit(args: string[], options: InitOptions): Promise<number> {
  const parsed = parseInitArgs(args);
  if ("error" in parsed) {
    options.err(`${parsed.error}\n使い方: ${INIT_USAGE}`);
    return 2;
  }
  const { canon, out, err } = options;
  const shown = tilde(canon.dir, options.home);
  try {
    if (await options.running()) {
      err("den が動いています。den init は den serve を停止してから実行してください");
      return 1;
    }
    if (parsed.sync === null) {
      await canon.create();
      out(`空の設定を作りました: ${shown}`);
      return 0;
    }
    // 一覧を読み、人格の記録を戻すまでを取り込みに含める（どこで失敗しても、取り込んだ設定を片付けて打ち直せるようにする）
    const { remote, head, then } = await canon.importFrom(parsed.sync, async () => {
      const rows = await options.reposFile.list();
      return { rows, restored: await restorePersonas(join(canon.dir, "personas.json"), options.storeFile) };
    });
    const { rows, restored } = then!;
    out(`${remote.repo ?? remote.url} にバックアップした設定を ${shown} に取り込みました（GitHub へのバックアップは ON）`);
    if (head === null) out("リポジトリは空でした。den のコミットの後に push します");
    if (restored.skipped) out(`${tilde(options.storeFile, options.home)} にもう人格の記録があるので、人格の一覧は戻しません`);
    else if (restored.count > 0) out(`人格 ${restored.count} 件を戻しました（次にオンにしたときに、新しいセッションで始めます）`);
    if (parsed.clone) return (await cloneMissing(options)) ? 0 : 1;
    const missing = rows.filter((row) => !row.present && !row.blocked);
    const blocked = rows.filter((row) => !row.present && row.blocked);
    if (missing.length > 0) out(`ローカルにないリポジトリが ${missing.length} 件あります（${missing.map((row) => row.name).join("、")}）。コンソールの「リポジトリ」の「クローン」で clone してください`);
    for (const row of blocked) out(`${row.name} はローカルになく、${row.path} に${row.blocked}。どけるまで clone できません`);
    return 0;
  } catch (error) {
    err(error instanceof Error ? error.message : String(error));
    return 1;
  }
}

/** 引数を読む。`--sync <owner/repo>` と `--clone`（`--sync` と一緒のときだけ）。 */
export function parseInitArgs(args: string[]): { sync: string | null; clone: boolean } | { error: string } {
  let sync: string | null = null;
  let clone = false;
  for (let at = 0; at < args.length; at++) {
    const arg = args[at]!;
    let value: string | undefined;
    if (arg === "--clone") clone = true;
    else if (arg === "--sync") value = args[++at] ?? "";
    else if (arg.startsWith("--sync=")) value = arg.slice("--sync=".length);
    else return { error: `知らないオプションです: ${arg}` };
    if (value === undefined) continue;
    if (!value.trim() || value.startsWith("-")) return { error: "--sync には owner/repo を付けてください" };
    sync = value;
  }
  if (clone && sync === null) return { error: "--clone は --sync と一緒に付けてください" };
  return { sync, clone };
}

/**
 * 取り込んだ設定の人格の一覧（`personas.json`）から、den が読む人格の記録を作る。セッションは前の開発機のものなので持たない（次にオンにしたときに新しく始める）。
 * den の記録にもう人格がいれば書かない（`skipped`）。設定に一覧がなければ何もしない。形の合わない行は飛ばす。
 */
export async function restorePersonas(canonFile: string, storeFile: string): Promise<{ count: number; skipped: boolean }> {
  const rows = await readJson(canonFile);
  if (!Array.isArray(rows)) return { count: 0, skipped: false };
  const current = await readJson(storeFile);
  if (Array.isArray(current) && current.length > 0) return { count: 0, skipped: true };
  const records = rows.flatMap((row): SavedRecord[] => {
    const record = recordOf(row);
    return record ? [record] : [];
  });
  if (records.length === 0) return { count: 0, skipped: false };
  await mkdir(dirname(storeFile), { recursive: true, mode: 0o700 });
  await writeAtomic(storeFile, JSON.stringify(records, null, 2));
  return { count: records.length, skipped: false };
}

/** 戻す人格の記録。den の `personas.json` に書く形（読み取り位置 `transcript` は `den.db` に持つので書かない）。 */
type SavedRecord = Omit<PersonaRecord, "transcript">;

/** 設定の `personas.json` の 1 行から、セッションを持たない人格の記録。形が合わなければ null。 */
function recordOf(row: unknown): SavedRecord | null {
  if (typeof row !== "object" || row === null) return null;
  const { id, repo, role, group, origin, offByHand, model } = row as Record<string, unknown>;
  const textOrNull = (value: unknown): value is string | null => value === null || value === undefined || typeof value === "string";
  if (typeof id !== "string" || !id || typeof repo !== "string" || !repo || !textOrNull(role) || !textOrNull(group)) return null;
  return {
    id,
    repo,
    role: role ?? null,
    group: group ?? null,
    origin: originOf(origin),
    offByHand: offByHand === true,
    sessionId: null,
    jobId: null,
    // 選べるモデルでなければ捨てて、既定のモデルにする
    ...(typeof model === "string" && Object.hasOwn(MODELS, model) ? { model } : {}),
  };
}

/** JSON のファイル。なければ null。読めない・JSON でなければ投げる。 */
async function readJson(file: string): Promise<unknown> {
  let text: string;
  try {
    text = await readFile(file, "utf8");
  } catch (error) {
    if ((error as { code?: string }).code === "ENOENT") return null;
    throw error;
  }
  try {
    return JSON.parse(text);
  } catch {
    throw new Error(`${file} を JSON として読めません`);
  }
}

/** `repos.json` のうち、手元にない（clone できる）リポジトリを 1 つずつ clone する。すべて clone できたか（clone するものがなかったも）。 */
async function cloneMissing({ reposFile, out, err }: InitOptions): Promise<boolean> {
  const rows = await reposFile.list();
  let ok = true;
  for (const row of rows.filter((row) => !row.present)) {
    if (row.blocked) {
      err(`${row.name}: ${row.path} に${row.blocked}。クローンしません`);
      ok = false;
      continue;
    }
    out(`${row.name}: ${row.repo} を ${row.path} にクローンしています…`);
    try {
      await reposFile.cloneMissing(row.name);
      out(`${row.name}: クローンしました`);
    } catch (error) {
      err(`${row.name}: ${error instanceof Error ? error.message : String(error)}`);
      ok = false;
    }
  }
  if (rows.length > 0 && rows.every((row) => row.present)) out("ローカルにないリポジトリはありません");
  return ok;
}
