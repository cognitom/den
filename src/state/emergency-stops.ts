/**
 * 緊急停止中のリポジトリ（#1337）を `den.db` の表 `emergency_stops` に持つ。den を起動し直しても残す。
 * 1 行が 1 つのリポジトリで、`owner/repo`（小文字）と、停止した時刻を持つ。緊急停止で書き、再開したら消す（`EmergencyDesk`）。
 * 見回りやお知らせのたびに見るので、起動時に読んでメモリにも持つ。
 */
import type { Database } from "bun:sqlite";
import { DenError } from "./errors.ts";
import type { Repo } from "../config/repos.ts";

const SCHEMA = `CREATE TABLE IF NOT EXISTS emergency_stops (
  repo TEXT PRIMARY KEY,
  at INTEGER NOT NULL
)`;

export class EmergencyStops {
  private readonly repos: Set<string>;

  constructor(private readonly db: Database) {
    this.db.exec(SCHEMA);
    const rows = this.db.query("SELECT repo FROM emergency_stops").all() as Array<{ repo: string }>;
    this.repos = new Set(rows.map((row) => row.repo));
  }

  /** リポジトリ（`owner/repo`）が緊急停止中か。 */
  has(repo: string): boolean {
    return this.repos.has(repo.toLowerCase());
  }

  /** 緊急停止中のリポジトリなら `conflict`。`refused` はできないこと。 */
  requireRunning(repo: Pick<Repo, "name" | "fullName">, refused: string): void {
    if (this.has(repo.fullName)) throw new DenError("conflict", `${repo.name} は緊急停止中なので、${refused}。利用者がコンソールで再開するまで待ってください`);
  }

  /** 緊急停止中にする。もう停止中なら、停止した時刻だけを替える。 */
  add(repo: string, at: number): void {
    this.db.query("INSERT INTO emergency_stops (repo, at) VALUES ($repo, $at) ON CONFLICT (repo) DO UPDATE SET at = excluded.at").run({ repo: repo.toLowerCase(), at });
    this.repos.add(repo.toLowerCase());
  }

  /** 緊急停止中から外す。停止中だったら true。 */
  remove(repo: string): boolean {
    this.db.query("DELETE FROM emergency_stops WHERE repo = $repo").run({ repo: repo.toLowerCase() });
    return this.repos.delete(repo.toLowerCase());
  }
}
