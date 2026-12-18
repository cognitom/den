/**
 * 閉じた issue を、過去の分も `den.db` の表 `closed_issues` に持つ（#1151）。持ち方は閉じた PR（`closed-pulls.ts`）と同じで、開き直されたら消す。取ってくるのは `closed-sync.ts`。
 * リポジトリ（`owner/repo`。大文字と小文字は区別しない）と issue の番号で引く。
 */
import type { Database } from "bun:sqlite";
import { CLOSED_SHOWN, type ClosedTable } from "./closed-sync.ts";
import type { ClosedCursor, IssueReason } from "./work.ts";

const SCHEMA = `
CREATE TABLE IF NOT EXISTS closed_issues (
  repo TEXT NOT NULL,
  number INTEGER NOT NULL,
  title TEXT NOT NULL,
  state_reason TEXT,
  closed_at INTEGER,
  PRIMARY KEY (repo, number)
);
CREATE INDEX IF NOT EXISTS closed_issues_closed_at ON closed_issues (repo, closed_at, number);
CREATE TABLE IF NOT EXISTS closed_issues_state (
  repo TEXT PRIMARY KEY,
  synced_at INTEGER NOT NULL
);`;

/** 残す issue。`state_reason` は閉じた理由（分からなければ null）。 */
export type ClosedIssue = { number: number; title: string; state_reason: IssueReason | null; closed_at: number | null };

export class ClosedIssues implements ClosedTable<ClosedIssue> {
  constructor(private readonly db: Database) {
    this.db.exec(SCHEMA);
  }

  /** 書いてある issue は書き直す。 */
  put(repo: string, issues: readonly ClosedIssue[]): void {
    const insert = this.db.query("INSERT OR REPLACE INTO closed_issues (repo, number, title, state_reason, closed_at) VALUES ($repo, $number, $title, $state_reason, $closed_at)");
    this.db.transaction(() => {
      for (const { number, title, state_reason, closed_at } of issues) insert.run({ repo: repo.toLowerCase(), number, title, state_reason, closed_at });
    })();
  }

  /** 残してある issue のタイトルと閉じた理由を、見回りで読んだものに合わせる（閉じた後にも変えられる）。残していない issue は足さない。 */
  refresh(repo: string, issues: ReadonlyArray<Pick<ClosedIssue, "number" | "title" | "state_reason">>): void {
    const update = this.db.query(
      `UPDATE closed_issues SET title = $title, state_reason = $state_reason
       WHERE repo = $repo AND number = $number AND (title <> $title OR state_reason IS NOT $state_reason)`,
    );
    this.db.transaction(() => {
      for (const { number, title, state_reason } of issues) update.run({ repo: repo.toLowerCase(), number, title, state_reason });
    })();
  }

  /** 開き直された issue を消す。 */
  drop(repo: string, number: number): void {
    this.db.query("DELETE FROM closed_issues WHERE repo = $repo AND number = $number").run({ repo: repo.toLowerCase(), number });
  }

  held(repo: string): Map<number, number | null> {
    const rows = this.db.query("SELECT number, closed_at FROM closed_issues WHERE repo = $repo").all({ repo: repo.toLowerCase() }) as Array<{ number: number; closed_at: number | null }>;
    return new Map(rows.map((row) => [row.number, row.closed_at]));
  }

  top(repo: string): string {
    return JSON.stringify(this.page(repo, null, CLOSED_SHOWN));
  }

  /** 閉じた issue を、閉じた時刻の新しい順（同じ時刻なら番号の大きい順）に、並びで `before` の手前から `limit` 件。閉じた時刻のない issue は除く。 */
  page(repo: string, before: ClosedCursor | null, limit: number): { issues: ClosedIssue[]; more: boolean } {
    const rows = this.db
      .query(
        `SELECT number, title, state_reason, closed_at FROM closed_issues
         WHERE repo = $repo AND closed_at IS NOT NULL AND ($at IS NULL OR (closed_at, number) < ($at, $number))
         ORDER BY closed_at DESC, number DESC LIMIT $limit`,
      )
      .all({ repo: repo.toLowerCase(), at: before?.at ?? null, number: before?.number ?? null, limit: limit + 1 }) as ClosedIssue[];
    return { issues: rows.slice(0, limit), more: rows.length > limit };
  }

  /** 残してある issue を 1 件。なければ null。 */
  find(repo: string, number: number): ClosedIssue | null {
    return this.db.query("SELECT number, title, state_reason, closed_at FROM closed_issues WHERE repo = $repo AND number = $number").get({ repo: repo.toLowerCase(), number }) as ClosedIssue | null;
  }

  syncedAt(repo: string): number | null {
    const row = this.db.query("SELECT synced_at FROM closed_issues_state WHERE repo = $repo").get({ repo: repo.toLowerCase() }) as { synced_at: number } | null;
    return row?.synced_at ?? null;
  }

  setSyncedAt(repo: string, at: number): void {
    this.db.query("INSERT INTO closed_issues_state (repo, synced_at) VALUES ($repo, $at) ON CONFLICT (repo) DO UPDATE SET synced_at = excluded.synced_at").run({ repo: repo.toLowerCase(), at });
  }
}
