/**
 * 止めている issue を待っている issue の印（#1397）を `den.db` の表 `issue_waits` に持つ。den を起動し直しても残す。
 * 1 行が 1 つの issue で、issue の URL（小文字）と、リポジトリ（`owner/repo` の小文字）と番号と、印を書いた時刻を持つ。
 * 見回りで、open な止めている issue のある issue に書き（`GithubDesk`）、止めている issue がすべて閉じたお知らせが人格に届いたら消す（`NoticeDesk`）。
 */
import type { Database } from "bun:sqlite";

const SCHEMA = `CREATE TABLE IF NOT EXISTS issue_waits (
  url TEXT PRIMARY KEY,
  repo TEXT NOT NULL,
  number INTEGER NOT NULL,
  at INTEGER NOT NULL
)`;

export class IssueWaits {
  constructor(private readonly db: Database) {
    this.db.exec(SCHEMA);
  }

  /** リポジトリの、待っている issue の URL（小文字）。 */
  of(repo: string): Set<string> {
    const rows = this.db.query("SELECT url FROM issue_waits WHERE repo = $repo").all({ repo: repo.toLowerCase() }) as Array<{ url: string }>;
    return new Set(rows.map((row) => row.url));
  }

  /** 印を消す（issue の URL）。 */
  drop(urls: readonly string[]): void {
    const remove = this.db.query("DELETE FROM issue_waits WHERE url = $url");
    this.db.transaction(() => {
      for (const url of urls) remove.run({ url: url.toLowerCase() });
    })();
  }

  /** 印を書き（`add`）、消す（`drop`）。どちらも issue の URL。書いてある印は時刻を変えない。 */
  update(repo: string, add: ReadonlyArray<{ url: string; number: number }>, drop: readonly string[], at: number): void {
    const insert = this.db.query("INSERT OR IGNORE INTO issue_waits (url, repo, number, at) VALUES ($url, $repo, $number, $at)");
    const remove = this.db.query("DELETE FROM issue_waits WHERE url = $url");
    this.db.transaction(() => {
      for (const { url, number } of add) insert.run({ url: url.toLowerCase(), repo: repo.toLowerCase(), number, at });
      for (const url of drop) remove.run({ url: url.toLowerCase() });
    })();
  }
}
