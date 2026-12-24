/**
 * PR のオールグリーン（#1147）を `den.db` の表 `all_green` に持つ。オールグリーンは、担当が準備を終えたと判断した PR の印で、人格だけが立てる。
 * 1 行が、リポジトリ（`owner/repo`。大文字と小文字は区別しない）と PR の番号と、立てたときの PR の head（コミットのハッシュ）と、立てた時刻の 1 組。
 * den を起動し直しても残す。head が変わった PR と、閉じた・マージされた PR の行は、見回りで den が消す（`Ownership`）。
 * マージ権とは別の状態で、マージ権を付けても消さない。
 */
import type { Database } from "bun:sqlite";
import type { WorkPull } from "./work.ts";

const SCHEMA = `CREATE TABLE IF NOT EXISTS all_green (
  repo TEXT NOT NULL,
  number INTEGER NOT NULL,
  head TEXT NOT NULL,
  at INTEGER NOT NULL,
  PRIMARY KEY (repo, number)
)`;

/** 立てたオールグリーン。`head` は立てたときの PR の head、`at` は立てた時刻。 */
export type AllGreenMark = { head: string; at: number };

export class AllGreens {
  constructor(private readonly db: Database) {
    this.db.exec(SCHEMA);
  }

  /** PR `number` にオールグリーンを立てる。立っていれば、head と時刻を置き換える。 */
  set(repo: string, number: number, head: string, at: number): void {
    this.db
      .query(`INSERT INTO all_green (repo, number, head, at) VALUES ($repo, $number, $head, $at) ON CONFLICT (repo, number) DO UPDATE SET head = $head, at = $at`)
      .run({ repo: key(repo), number, head, at });
  }

  /** PR `number` のオールグリーンを外す。立っていたら true。 */
  remove(repo: string, number: number): boolean {
    return this.db.query("DELETE FROM all_green WHERE repo = $repo AND number = $number").run({ repo: key(repo), number }).changes > 0;
  }

  /** リポジトリの立っているオールグリーン（PR の番号ごと）。 */
  of(repo: string): Map<number, AllGreenMark> {
    const rows = this.db.query("SELECT number, head, at FROM all_green WHERE repo = $repo").all({ repo: key(repo) }) as Array<{ number: number; head: string; at: number }>;
    return new Map(rows.map((row) => [row.number, { head: row.head, at: row.at }]));
  }
}

/**
 * PR をオールグリーンとして出すか。印が立っている open な PR。
 * head は比べない（立てた直後は持っている結果の head が古いことがある）。head が変わった印は見回りで外す（`Ownership` の `dropStaleGreens`）。
 */
export function showsAllGreen(marks: ReadonlyMap<number, AllGreenMark>, pull: Pick<WorkPull, "number" | "state"> | undefined): boolean {
  return !!pull && pull.state === "open" && marks.has(pull.number);
}

/** GitHub のリポジトリの名前は大文字と小文字を区別しない。 */
function key(repo: string): string {
  return repo.toLowerCase();
}
