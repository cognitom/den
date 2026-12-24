/**
 * den のマイグレーション。手順は den のリポジトリの `migrations/` に、通し番号付きのスクリプト（`0001-<名前>.ts`）と手順書（`0001-<名前>.md`）の組で置く。
 * den の実行ファイルには直近の BUNDLE_SIZE 本だけを同梱する（src/maintenance/migrations-bundled.ts。`bun run migrations` が書き、ビルドは古ければ止まる）。
 * den serve は起動時に、未適用の手順を古い順に走らせ、走らせた手順と結果を状態のディレクトリの migrations.json に残す。
 */
import { mkdir, readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import { writeAtomic } from "../config/fs-util.ts";

/** den の実行ファイルに同梱する手順の数（直近の分）。 */
export const BUNDLE_SIZE = 10;

/** 手順書を置く GitHub の場所。プロンプトに入れる。 */
export const MIGRATIONS_URL = "https://github.com/cognitom/den";

/** 手順 1 つを待つ上限（ms）。超えたら失敗として止まる。 */
export const MIGRATION_TIMEOUT_MS = 5 * 60_000;

/** 手順の名前の形。`0001-<名前>`（番号は 4 桁、名前は小文字の英数字と `-`）。 */
export const MIGRATION_ID = /^(\d{4})-[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** 新しく入れたかを見るとき、設定のディレクトリにあっても空とみなすもの（`den init` と利用者が den serve の前に置くもの）。 */
const FRESH_CONFIG = new Set([".git", ".gitignore", "den.env"]);

/** 手順のスクリプトに渡すもの。 */
export type MigrationContext = {
  /** den の状態のディレクトリ（`DEN_STATE_DIR`。den.db・personas.json の場所）。 */
  stateDir: string;
  /** den の設定のディレクトリ（`DEN_CONFIG_DIR`。repos.json など）。 */
  configDir: string;
  home: string;
  /** den のログに 1 行出す。 */
  log: (line: string) => void;
};

/** 手順のスクリプトの内容（`export default`）。何度走らせても同じ結果になるように書く。失敗は投げる。 */
export type MigrationScript = (context: MigrationContext) => unknown;

export type Migration = { id: string; run: MigrationScript };

/** 記録の 1 行。`ok` は走らせて済んだ、`skipped` は新しく入れた den なので走らせずに済みとした、`failed` は失敗した（`reason` は例外の頭）。 */
export type MigrationRun = { id: string; at: number; result: "ok" | "skipped" | "failed"; reason?: string };

export type MigrationRecord = { runs: MigrationRun[] };

/**
 * 止まったわけ。`failed` は手順が失敗した（上限の時間を超えたも）。`too_old` は記録（`done` まで済み）が同梱の範囲（`first`〜`last`）より古く、
 * 間の手順を走らせられない。`broken` はマイグレーションの仕組みそのものが失敗した（記録を読めない・書けない、状態のディレクトリを作れないなど）。
 */
export type MigrationHalt =
  | { kind: "failed"; id: string; reason: string }
  | { kind: "too_old"; done: number; first: number; last: number }
  | { kind: "broken"; reason: string };

/** 記録のファイル（状態のディレクトリの `migrations.json`）。 */
export function recordFile(stateDir: string): string {
  return join(stateDir, "migrations.json");
}

/** 手順の番号。形が合わなければ NaN。 */
export function migrationNumber(id: string): number {
  const match = MIGRATION_ID.exec(id);
  return match ? Number(match[1]) : Number.NaN;
}

/** 番号を 4 桁の字にする。 */
const pad = (n: number) => String(n).padStart(4, "0");

/** 手順の名前（`.ts` を外したファイル名）のうち、同梱する直近の BUNDLE_SIZE 本を番号の順に。形の合わない名前は外す。 */
export function pickBundle(ids: readonly string[], size = BUNDLE_SIZE): string[] {
  return ids.filter((id) => MIGRATION_ID.test(id)).sort((a, b) => migrationNumber(a) - migrationNumber(b)).slice(-size);
}

/** 例外の頭。メッセージの最初の行を、長ければ切る。 */
export function errorHead(error: unknown): string {
  const text = error instanceof Error ? error.message || error.name : String(error);
  const line = text.split("\n").map((part) => part.trim()).find(Boolean) ?? "理由が分かりません";
  return line.length > 200 ? `${line.slice(0, 200)}…` : line;
}

/** プロンプトで示す手順書の URL。 */
export function haltUrl(halt: MigrationHalt): string {
  if (halt.kind === "failed") return `${MIGRATIONS_URL}/blob/main/migrations/${halt.id}.md`;
  if (halt.kind === "too_old") return `${MIGRATIONS_URL}/tree/main/migrations`;
  return `${MIGRATIONS_URL}/blob/main/migrations/README.md`;
}

/** Claude Code に渡すプロンプト。手順書の URL（haltUrl）を 1 つだけ含む。 */
export function haltRequest(halt: MigrationHalt): string {
  const url = haltUrl(halt);
  if (halt.kind === "failed") return `den のマイグレーションが ${halt.id} で止まりました（理由: ${halt.reason}）。${url} の手順書に従って直してください。`;
  if (halt.kind === "too_old") {
    return `den のマイグレーションが止まりました。済んだ手順が ${pad(halt.done)} までで、この den には ${pad(halt.first)}〜${pad(halt.last)} の手順しかありません。${url} の ${pad(halt.done + 1)}〜${pad(halt.first - 1)} の手順書に順に従って直してください。`;
  }
  return `den のマイグレーションを進められませんでした（理由: ${halt.reason}）。${url} に従って直してください。`;
}

/** ないなら null、あれば内容。ない（ENOENT）ほかの失敗は投げる。 */
async function readIfAny(file: string): Promise<string | null> {
  try {
    return await Bun.file(file).text();
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === "ENOENT") return null;
    throw error;
  }
}

/** あるか。ない（ENOENT・ENOTDIR）ほかの失敗は投げる。 */
async function exists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException)?.code;
    if (code === "ENOENT" || code === "ENOTDIR") return false;
    throw error;
  }
}

/** 記録を読む。ないか、JSON として読めなければ null（読めなければ理由をログに出す）。ファイルを読めない（EACCES など）ときは投げる。 */
async function readRecord(file: string, log: (line: string) => void): Promise<MigrationRecord | null> {
  const text = await readIfAny(file);
  if (text === null) return null;
  try {
    const data = JSON.parse(text) as { runs?: unknown };
    if (!Array.isArray(data?.runs)) throw new Error("runs がありません");
    const runs = data.runs.filter((run): run is MigrationRun => typeof run?.id === "string" && ["ok", "skipped", "failed"].includes(run?.result));
    return { runs };
  } catch (error) {
    log(`マイグレーションの記録 ${file} を JSON として読めないので、記録がないものとして読みます（${errorHead(error)}）`);
    return null;
  }
}

/**
 * 新しく入れた den か。状態のディレクトリに den.db も personas.json もなく、設定のディレクトリがないか、
 * `den init` の置くもの（`.git`・`.gitignore`）と `den.env` のほかに何もない。バックアップから戻した den（personas.json や repos.json がある）は新しくない。
 */
async function isFresh(context: MigrationContext): Promise<boolean> {
  if (await exists(join(context.stateDir, "den.db"))) return false;
  if (await exists(join(context.stateDir, "personas.json"))) return false;
  let names: string[];
  try {
    names = await readdir(context.configDir);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException)?.code;
    if (code === "ENOENT") return true;
    throw error;
  }
  return names.every((name) => FRESH_CONFIG.has(name));
}

/** 手順を 1 つ、上限の時間まで走らせる。超えたら投げる（手順そのものは止められないので、走ったまま置いていく）。 */
async function runStep(migration: Migration, context: MigrationContext, timeoutMs: number): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const limit = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${Math.round(timeoutMs / 1000)} 秒で終わりませんでした`)), timeoutMs);
  });
  try {
    await Promise.race([Promise.resolve().then(() => migration.run(context)), limit]);
  } finally {
    clearTimeout(timer);
  }
}

export type MigrateOptions = {
  /** 同梱した手順（番号の順）。 */
  migrations: readonly Migration[];
  context: MigrationContext;
  now?: () => number;
  /** 手順 1 つを待つ上限（ms）。省くと MIGRATION_TIMEOUT_MS。 */
  timeoutMs?: number;
};

/**
 * 未適用の手順を古い順に走らせる。止まったらそのわけを、止まらなければ null を返す。投げない（仕組みそのものの失敗は `broken`）。
 * - 新しく入れた den（isFresh）で記録がない: 走らせず、同梱した手順をすべて済みとして記録する。
 * - 記録がない（JSON として読めないも）: 済みを 0 として、下と同じに進める。
 * - 済んだ（`ok`・`skipped`）一番大きい番号より後の手順を走らせる。その次の番号が同梱の範囲にない（同梱の最初より前）なら、走らせずに止まる（`too_old`）。
 * 手順が失敗したら（上限の時間を超えたも）、その手順で止める（後の手順は走らせない）。次に起動したとき、失敗した手順から走らせ直す。
 * 記録は、手順を 1 つ走らせるごとに書く。
 */
export async function migrate(options: MigrateOptions): Promise<MigrationHalt | null> {
  try {
    return await migrateOrThrow(options);
  } catch (error) {
    const reason = errorHead(error);
    options.context.log(`マイグレーションを進められません（${reason}）。人格を起こさず、コンソールに手順書を出します`);
    return { kind: "broken", reason };
  }
}

async function migrateOrThrow(options: MigrateOptions): Promise<MigrationHalt | null> {
  const { migrations, context } = options;
  const now = options.now ?? Date.now;
  const file = recordFile(context.stateDir);
  await mkdir(context.stateDir, { recursive: true, mode: 0o700 });
  const found = await readRecord(file, context.log);
  const record: MigrationRecord = found ?? { runs: [] };
  const save = () => writeAtomic(file, `${JSON.stringify(record, null, 2)}\n`, 0o600);

  if (!found && (await isFresh(context))) {
    const at = now();
    for (const migration of migrations) record.runs.push({ id: migration.id, at, result: "skipped" });
    await save();
    if (migrations.length) context.log(`新しく入れた den なので、マイグレーション ${migrations.map((m) => m.id).join("・")} を走らせずに済みとしました`);
    return null;
  }

  const done = Math.max(0, ...record.runs.filter((run) => run.result !== "failed").map((run) => migrationNumber(run.id)).filter(Number.isFinite));
  const pending = migrations.filter((migration) => migrationNumber(migration.id) > done);
  const first = pending[0];
  if (first && migrationNumber(first.id) > done + 1) {
    return { kind: "too_old", done, first: migrationNumber(migrations[0]!.id), last: migrationNumber(migrations.at(-1)!.id) };
  }
  // 記録がなければ、ここで書いておく（手順がなくても、次からは記録のある den として読む）
  if (!found) await save();

  const timeoutMs = options.timeoutMs ?? MIGRATION_TIMEOUT_MS;
  for (const migration of pending) {
    context.log(`マイグレーション ${migration.id} を走らせます`);
    try {
      await runStep(migration, context, timeoutMs);
    } catch (error) {
      const reason = errorHead(error);
      record.runs.push({ id: migration.id, at: now(), result: "failed", reason });
      await save();
      context.log(`マイグレーション ${migration.id} が失敗しました（${reason}）。人格を起こさず、コンソールに手順書を出します`);
      return { kind: "failed", id: migration.id, reason };
    }
    record.runs.push({ id: migration.id, at: now(), result: "ok" });
    await save();
    context.log(`マイグレーション ${migration.id} が済みました`);
  }
  return null;
}
