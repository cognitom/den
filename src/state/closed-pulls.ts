/**
 * 閉じた PR（マージ済みと、マージせずに閉じたもの）を `den.db` の表 `closed_pulls` に、変更したファイルごとの行数を表 `closed_pull_files` に持つ（#1139）。
 * 閉じた PR はもう変わらないので、1 度書いたら取り直さない。開き直されたら消す。取ってくるのは `closed-sync.ts`。
 * リポジトリ（`owner/repo`。大文字と小文字は区別しない）と PR の番号で引く。
 * 行数は、テストやロックファイルに分ける前の数を持ち、読むときに分ける（`diffSize`）。
 */
import type { Database } from "bun:sqlite";
import { CLOSED_SHOWN, type ClosedTable } from "./closed-sync.ts";
import { type DiffSize, diffSize, type FileLines, type PullLines } from "../transcript/diff-size.ts";
import type { ClosedPull } from "./queues.ts";
import type { ClosedCursor, ClosedPage, WorkPull } from "./work.ts";

/** `changed_files`・`added`・`removed` は PR 全体の数。GitHub はファイルを 3,000 までしか返さないので、それを超える PR では、ファイルの行を足した数と違う。 */
const SCHEMA = `
CREATE TABLE IF NOT EXISTS closed_pulls (
  repo TEXT NOT NULL,
  number INTEGER NOT NULL,
  title TEXT NOT NULL,
  state TEXT NOT NULL,
  url TEXT NOT NULL,
  author TEXT,
  branch TEXT NOT NULL,
  base TEXT,
  non_default_base TEXT,
  default_head INTEGER NOT NULL,
  cross_repository INTEGER NOT NULL,
  draft INTEGER NOT NULL,
  closes TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  merged_at INTEGER,
  closed_at INTEGER,
  changed_files INTEGER NOT NULL,
  added INTEGER NOT NULL,
  removed INTEGER NOT NULL,
  PRIMARY KEY (repo, number)
);
CREATE INDEX IF NOT EXISTS closed_pulls_closed_at ON closed_pulls (repo, closed_at, number);
CREATE TABLE IF NOT EXISTS closed_pull_files (
  repo TEXT NOT NULL,
  number INTEGER NOT NULL,
  path TEXT NOT NULL,
  added INTEGER NOT NULL,
  removed INTEGER NOT NULL,
  PRIMARY KEY (repo, number, path)
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS closed_pulls_state (
  repo TEXT PRIMARY KEY,
  synced_at INTEGER NOT NULL
);`;

/** 残す PR。PR の情報と、変更したファイルごとの行数。 */
export type ClosedRecord = { pull: WorkPull; lines: PullLines };

type PullRow = {
  number: number;
  title: string;
  state: "merged" | "closed";
  url: string;
  author: string | null;
  branch: string;
  base: string | null;
  non_default_base: string | null;
  default_head: number;
  cross_repository: number;
  draft: number;
  closes: string;
  created_at: number;
  updated_at: number;
  merged_at: number | null;
  closed_at: number | null;
};

export class ClosedPulls implements ClosedTable<ClosedRecord> {
  constructor(private readonly db: Database) {
    this.db.exec(SCHEMA);
  }

  /** PR の情報とファイルを 1 つのトランザクションで書く。書いてある PR は書き直す。 */
  put(repo: string, records: readonly ClosedRecord[]): void {
    const id = repo.toLowerCase();
    const insert = this.db.query(
      `INSERT INTO closed_pulls (repo, number, title, state, url, author, branch, base, non_default_base, default_head, cross_repository, draft, closes, created_at, updated_at, merged_at, closed_at, changed_files, added, removed)
       VALUES ($repo, $number, $title, $state, $url, $author, $branch, $base, $non_default_base, $default_head, $cross_repository, $draft, $closes, $created_at, $updated_at, $merged_at, $closed_at, $changed_files, $added, $removed)`,
    );
    const insertFile = this.db.query("INSERT OR REPLACE INTO closed_pull_files (repo, number, path, added, removed) VALUES ($repo, $number, $path, $added, $removed)");
    this.db.transaction(() => {
      for (const { pull, lines } of records) {
        this.remove(id, pull.number);
        insert.run({
          repo: id,
          number: pull.number,
          title: pull.title,
          state: pull.state,
          url: pull.url,
          author: pull.author ?? null,
          branch: pull.branch,
          base: pull.base ?? null,
          non_default_base: pull.non_default_base ?? null,
          default_head: pull.default_head ? 1 : 0,
          cross_repository: pull.cross_repository ? 1 : 0,
          draft: pull.draft ? 1 : 0,
          closes: JSON.stringify(pull.closes),
          created_at: pull.created_at,
          updated_at: pull.updated_at,
          merged_at: pull.merged_at,
          closed_at: pull.closed_at,
          changed_files: lines.changed_files,
          added: lines.added,
          removed: lines.removed,
        });
        for (const file of lines.files) insertFile.run({ repo: id, number: pull.number, path: file.path, added: file.added, removed: file.removed });
      }
    })();
  }

  /** 開き直された PR を消す。 */
  drop(repo: string, number: number): void {
    this.db.transaction(() => this.remove(repo.toLowerCase(), number))();
  }

  private remove(id: string, number: number): void {
    this.db.query("DELETE FROM closed_pulls WHERE repo = $repo AND number = $number").run({ repo: id, number });
    this.db.query("DELETE FROM closed_pull_files WHERE repo = $repo AND number = $number").run({ repo: id, number });
  }

  /** 残してある PR の、番号ごとの閉じた時刻。 */
  held(repo: string): Map<number, number | null> {
    const rows = this.db.query("SELECT number, closed_at FROM closed_pulls WHERE repo = $repo").all({ repo: repo.toLowerCase() }) as Array<{ number: number; closed_at: number | null }>;
    return new Map(rows.map((row) => [row.number, row.closed_at]));
  }

  top(repo: string): string {
    return JSON.stringify(this.page(repo, null, CLOSED_SHOWN));
  }

  /**
   * 閉じた PR を、閉じた時刻の新しい順（同じ時刻なら番号の大きい順）に、並びで `before` の手前から `limit` 件。閉じた時刻のない PR は除く。
   * `loose` なら、同じリポジトリのどの issue も閉じない PR だけ。
   */
  page(repo: string, before: ClosedCursor | null, limit: number, loose = false): ClosedPage {
    const rows = this.db
      .query(
        `SELECT * FROM closed_pulls WHERE repo = $repo AND closed_at IS NOT NULL AND ($at IS NULL OR (closed_at, number) < ($at, $number))
         ${loose ? "AND NOT EXISTS (SELECT 1 FROM json_each(closes) WHERE lower(value ->> 'repo') = $repo)" : ""}
         ORDER BY closed_at DESC, number DESC LIMIT $limit`,
      )
      .all({ repo: repo.toLowerCase(), at: before?.at ?? null, number: before?.number ?? null, limit: limit + 1 }) as PullRow[];
    return { pulls: rows.slice(0, limit).map(toPull), more: rows.length > limit };
  }

  /** 同じリポジトリの issue `numbers` を閉じる、閉じた PR（issue の番号ごとに、PR の番号の順）。なければ入れない。 */
  closing(repo: string, numbers: readonly number[]): Map<number, ClosedPull[]> {
    const rows = this.db
      .query(
        `SELECT ref.value ->> 'number' AS issue, pull.number, pull.state, pull.url FROM closed_pulls AS pull, json_each(pull.closes) AS ref
         WHERE pull.repo = $repo AND lower(ref.value ->> 'repo') = $repo AND ref.value ->> 'number' IN (SELECT value FROM json_each($numbers))
         ORDER BY pull.number`,
      )
      .all({ repo: repo.toLowerCase(), numbers: JSON.stringify(numbers) }) as Array<ClosedPull & { issue: number }>;
    const found = new Map<number, ClosedPull[]>();
    for (const { issue, ...pull } of rows) found.set(issue, [...(found.get(issue) ?? []), pull]);
    return found;
  }

  /** 番号 `number` の閉じた PR と、同じリポジトリの issue `number` を閉じる、閉じた PR（番号の順）。 */
  related(repo: string, number: number): WorkPull[] {
    const rows = this.db
      .query(
        `SELECT * FROM closed_pulls
         WHERE repo = $repo AND (number = $number OR EXISTS (SELECT 1 FROM json_each(closes) WHERE lower(value ->> 'repo') = $repo AND value ->> 'number' = $number))
         ORDER BY number`,
      )
      .all({ repo: repo.toLowerCase(), number }) as PullRow[];
    return rows.map(toPull);
  }

  /** PR の変化量。残していなければ null。`excludedDirs` は `isExcludedFile` と同じ。 */
  diff(repo: string, number: number, excludedDirs: readonly string[] = []): DiffSize | null {
    const key = { repo: repo.toLowerCase(), number };
    const total = this.db.query("SELECT changed_files, added, removed FROM closed_pulls WHERE repo = $repo AND number = $number").get(key) as Omit<PullLines, "files"> | null;
    if (!total) return null;
    const files = () => this.db.query("SELECT path, added, removed FROM closed_pull_files WHERE repo = $repo AND number = $number").all(key) as FileLines[];
    return diffSize(total, files, excludedDirs);
  }

  /** 更新がこの時刻より前の閉じた PR は、すべて残してある。まだ過去の分を取り終えていなければ null。 */
  syncedAt(repo: string): number | null {
    const row = this.db.query("SELECT synced_at FROM closed_pulls_state WHERE repo = $repo").get({ repo: repo.toLowerCase() }) as { synced_at: number } | null;
    return row?.synced_at ?? null;
  }

  setSyncedAt(repo: string, at: number): void {
    this.db.query("INSERT INTO closed_pulls_state (repo, synced_at) VALUES ($repo, $at) ON CONFLICT (repo) DO UPDATE SET synced_at = excluded.synced_at").run({ repo: repo.toLowerCase(), at });
  }
}

/** 一覧で返す形（`WorkPull`）。ないフィールドは持たない。 */
function toPull(row: PullRow): WorkPull {
  return {
    number: row.number,
    title: row.title,
    state: row.state,
    url: row.url,
    branch: row.branch,
    closes: JSON.parse(row.closes) as WorkPull["closes"],
    cross_repository: row.cross_repository === 1,
    created_at: row.created_at,
    updated_at: row.updated_at,
    merged_at: row.merged_at,
    closed_at: row.closed_at,
    ...(row.non_default_base === null ? {} : { non_default_base: row.non_default_base }),
    ...(row.base === null ? {} : { base: row.base }),
    ...(row.default_head === 1 ? { default_head: true as const } : {}),
    ...(row.author === null ? {} : { author: row.author }),
    ...(row.draft === 1 ? { draft: true as const } : {}),
  };
}
