/**
 * 人格が立てた issue を `den.db` の表 `issue_creators` に持つ。作成の記録（ルール `ISSUE_CREATE_RULES`）を足したときに書き、issue が閉じても消さない。
 * リポジトリ（`owner/repo`。大文字と小文字は区別しない）と issue の番号で引く。同じ issue に作成の記録が何度あっても、最初の人格を持つ。
 * 作成の記録に URL がなくタイトルがあるときは、「番号の分からない作成」として表 `issue_creations` に持ち、問い合わせた issue とタイトルで結び付ける（`link`）。
 */
import type { Database } from "bun:sqlite";
import type { NewEvent } from "./events.ts";

const SCHEMA = `CREATE TABLE IF NOT EXISTS issue_creators (
  repo TEXT NOT NULL,
  number INTEGER NOT NULL,
  persona TEXT NOT NULL,
  at INTEGER NOT NULL,
  PRIMARY KEY (repo, number)
)`;

const PENDING_SCHEMA = `CREATE TABLE IF NOT EXISTS issue_creations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  repo TEXT NOT NULL,
  title TEXT NOT NULL,
  persona TEXT NOT NULL,
  at INTEGER NOT NULL
)`;

/** issue の作成として検出する、コマンドのルールの id。 */
export const ISSUE_CREATE_RULES: readonly string[] = ["issue-create", "create-assign"];

/** 番号の分からない作成と issue の、作られた時刻の差の上限。 */
export const LINK_WINDOW_MS = 5 * 60 * 1000;
/** 番号の分からない作成を持つ長さ。過ぎても結び付かなければ消す。 */
export const PENDING_RETAIN_MS = 24 * 60 * 60 * 1000;

const ISSUE_URL = /^https:\/\/github\.com\/([^/]+\/[^/]+)\/issues\/([1-9][0-9]*)$/i;

/** issue を立てた人格の id と、作成の記録の時刻。 */
export type Creator = { persona: string; at: number };

/** 番号の分からない作成と比べる issue。 */
export type LinkIssue = { number: number; title: string; state: string; author: string | null; created_at: number | null };

export class IssueCreators {
  /**
   * 表の行の数と、番号の分からない作成の数。行が 1 つもなければ、表を読まずに済ませる。
   * 外のトランザクションの中で書いたら（`record`）、巻き戻りうるので null（分からない）にし、次に読むときに数え直す。
   */
  private count: number | null = null;
  private pending: number | null = null;

  constructor(private readonly db: Database) {
    this.db.exec(SCHEMA);
    this.db.exec(PENDING_SCHEMA);
    this.recount();
  }

  /**
   * 人格の記録のうち、issue の作成のものを書く。行を足したリポジトリ（`owner/repo` を小文字にしたもの。`Repo.fullName` とは書き方が違いうる）を返す。
   * URL がなくタイトルがある作成は、`repoOf` がリポジトリを返せば（`gh issue create` の記録だけに返す）、そのリポジトリの番号の分からない作成として持つ（返すリポジトリには入れない）。
   */
  record(persona: string, events: readonly NewEvent[], repoOf: (event: NewEvent) => string | null = () => null): Set<string> {
    const repos = new Set<string>();
    for (const event of events) {
      if (!event.url) {
        if (this.hold(persona, event, repoOf(event))) this.pending = null;
        continue;
      }
      const repo = this.insert(persona, event);
      if (repo === null) continue;
      this.count = null;
      repos.add(repo);
    }
    return repos;
  }

  /** リポジトリの issue の番号ごとの、立てた人格。 */
  of(repo: string): Map<number, Creator> {
    if (this.counts().count === 0) return new Map();
    const rows = this.db.query("SELECT number, persona, at FROM issue_creators WHERE repo = $repo").all({ repo: repo.toLowerCase() }) as Array<{ number: number; persona: string; at: number }>;
    return new Map(rows.map((row) => [row.number, { persona: row.persona, at: row.at }]));
  }

  /** リポジトリに番号の分からない作成があるか。 */
  hasPending(repo: string): boolean {
    if (this.counts().pending === 0) return false;
    return this.db.query("SELECT 1 FROM issue_creations WHERE repo = $repo LIMIT 1").get({ repo: repo.toLowerCase() }) !== null;
  }

  /**
   * リポジトリの番号の分からない作成を、`issues` の open な issue と結び付ける。立てた人格の分かっている issue は除き、タイトルが同じ（前後の空白を除く）、
   * 作者が `viewer`、作られた時刻が作成の記録の前後 `LINK_WINDOW_MS` 以内の issue が 1 件だけなら、その issue を人格が立てたものにし、番号の分からない作成を消す。
   * `viewer` が分からなければ結び付けない。結び付けたら true。
   */
  link(repo: string, issues: readonly LinkIssue[], viewer: string | null): boolean {
    if (this.counts().pending === 0) return false;
    const key = repo.toLowerCase();
    const rows = this.db.query("SELECT id, title, persona, at FROM issue_creations WHERE repo = $repo ORDER BY id").all({ repo: key }) as Array<{ id: number; title: string; persona: string; at: number }>;
    const login = viewer?.toLowerCase() ?? null;
    if (rows.length === 0 || login === null) return false;
    const known = this.of(key);
    // 結び付けた issue は、同じ回の後の作成の候補からも外す
    const open = issues.filter((issue) => issue.state === "open" && issue.author?.toLowerCase() === login && issue.created_at !== null && !known.has(issue.number));
    let linked = false;
    this.db.transaction(() => {
      for (const row of rows) {
        const found = open.filter((issue) => !known.has(issue.number) && issue.title.trim() === row.title && Math.abs(issue.created_at! - row.at) <= LINK_WINDOW_MS);
        if (found.length !== 1) continue;
        const number = found[0]!.number;
        this.db.query("INSERT OR IGNORE INTO issue_creators (repo, number, persona, at) VALUES ($repo, $number, $persona, $at)").run({ repo: key, number, persona: row.persona, at: row.at });
        this.db.query("DELETE FROM issue_creations WHERE id = $id").run({ id: row.id });
        known.set(number, { persona: row.persona, at: row.at });
        linked = true;
      }
    })();
    if (linked) this.recount();
    return linked;
  }

  /** 作成の記録から `PENDING_RETAIN_MS` を過ぎた番号の分からない作成を、リポジトリによらず消す。 */
  expire(now: number): void {
    if (this.counts().pending === 0) return;
    const { changes } = this.db.query("DELETE FROM issue_creations WHERE at < $before").run({ before: now - PENDING_RETAIN_MS });
    if (changes > 0) this.recount();
  }

  /** 数。分からなければ数え直す。 */
  private counts(): { count: number; pending: number } {
    if (this.count === null || this.pending === null) this.recount();
    return { count: this.count!, pending: this.pending! };
  }

  private recount(): void {
    this.count = (this.db.query("SELECT count(*) AS n FROM issue_creators").get() as { n: number }).n;
    this.pending = (this.db.query("SELECT count(*) AS n FROM issue_creations").get() as { n: number }).n;
  }

  /** URL がなくタイトルがある作成の記録なら、番号の分からない作成として持つ。持ったら true。 */
  private hold(persona: string, event: NewEvent, repo: string | null): boolean {
    const title = event.title?.trim() ?? "";
    if (!event.rule || !ISSUE_CREATE_RULES.includes(event.rule) || title === "" || repo === null) return false;
    this.db.query("INSERT INTO issue_creations (repo, title, persona, at) VALUES ($repo, $title, $persona, $at)").run({ repo: repo.toLowerCase(), title, persona, at: event.at });
    return true;
  }

  /** 作成の記録なら行を足す。足したらそのリポジトリ、足さなければ null を返す。 */
  private insert(persona: string, event: { at: number; url?: string | null; rule?: string | null }): string | null {
    if (!event.rule || !ISSUE_CREATE_RULES.includes(event.rule) || !event.url) return null;
    const found = ISSUE_URL.exec(event.url);
    if (!found) return null;
    const repo = found[1]!.toLowerCase();
    const { changes } = this.db
      .query("INSERT OR IGNORE INTO issue_creators (repo, number, persona, at) VALUES ($repo, $number, $persona, $at)")
      .run({ repo, number: Number(found[2]), persona, at: event.at });
    return changes > 0 ? repo : null;
  }
}

const PULL_SCHEMA = `CREATE TABLE IF NOT EXISTS pull_creators (
  repo TEXT NOT NULL,
  number INTEGER NOT NULL,
  persona TEXT NOT NULL,
  at INTEGER NOT NULL,
  PRIMARY KEY (repo, number)
)`;

const PULL_PENDING_SCHEMA = `CREATE TABLE IF NOT EXISTS pull_creations (
  repo TEXT NOT NULL,
  number INTEGER NOT NULL,
  persona TEXT NOT NULL,
  at INTEGER NOT NULL,
  PRIMARY KEY (repo, number)
)`;

/** PR を作ってから、キューに入れるかを決めるまで待つ長さ。作った直後に本文へ `Closes #n` を足すことがあるので、すぐには決めない。 */
export const PULL_DECIDE_MS = 30_000;
/** キューに入れるかを決める PR を GitHub から引けないとき、あきらめるまでの長さ（作成の記録から）。 */
export const PULL_GIVE_UP_MS = 60 * 60 * 1000;

/** PR の作成として検出する、コマンドのルールの id。継いだルール（`extends`）は、継いだ元で見る。 */
export const PULL_CREATE_RULE = "pr-create";

const PULL_URL = /^https:\/\/github\.com\/([^/]+\/[^/]+)\/pull\/([1-9][0-9]*)$/i;

/** 作った PR。`repo` は `owner/repo` を小文字にしたもの。 */
export type CreatedPull = { repo: string; number: number };

/**
 * 人格が作った PR を `den.db` の表 `pull_creators` に持つ（#786）。キューに入れるかを決めたときに書き、PR が閉じても消さない。
 * 同じ PR に作成の記録が何度あっても、最初の人格を持つ。書いていない PR だけを決める（トランスクリプトを読み直しても入れ直さない）。
 * まだ決めていない PR は、作成の記録を足したときに表 `pull_creations` に持つ（`hold`）。`PULL_DECIDE_MS` の後に決め、決めたら消す。
 */
export class PullCreators {
  constructor(private readonly db: Database) {
    this.db.exec(PULL_SCHEMA);
    this.db.exec(PULL_PENDING_SCHEMA);
  }

  /** 人格が作った PR を、作成の記録の時刻 `at` で、まだ決めていないものとして持つ。もう決めたか、持っていれば何もしない。 */
  hold(persona: string, pull: CreatedPull, at: number): void {
    if (this.has(pull)) return;
    this.db.query("INSERT OR IGNORE INTO pull_creations (repo, number, persona, at) VALUES ($repo, $number, $persona, $at)").run({ repo: pull.repo, number: pull.number, persona, at });
  }

  /** まだ決めていない PR のうち、作成の記録から `PULL_DECIDE_MS` たったもの（持った順）。 */
  due(now: number): Array<CreatedPull & { persona: string; at: number }> {
    return this.db.query("SELECT repo, number, persona, at FROM pull_creations WHERE at <= $before ORDER BY rowid").all({ before: now - PULL_DECIDE_MS }) as Array<CreatedPull & { persona: string; at: number }>;
  }

  /** まだ決めていない PR から外す（決めた、あきらめた）。 */
  drop(pull: CreatedPull): void {
    this.db.query("DELETE FROM pull_creations WHERE repo = $repo AND number = $number").run({ repo: pull.repo, number: pull.number });
  }

  /** まだ決めていない PR を、決め終えたものにする（人格か利用者がキューから外した）。持っていなければ何もしない。 */
  settle(pull: CreatedPull): void {
    const key = { repo: pull.repo, number: pull.number };
    this.db.transaction(() => {
      this.db.query("INSERT OR IGNORE INTO pull_creators (repo, number, persona, at) SELECT repo, number, persona, at FROM pull_creations WHERE repo = $repo AND number = $number").run(key);
      this.drop(pull);
    })();
  }

  /** PR を書いてあるか。 */
  has(pull: CreatedPull): boolean {
    return this.db.query("SELECT 1 FROM pull_creators WHERE repo = $repo AND number = $number").get({ repo: pull.repo, number: pull.number }) !== null;
  }

  /** リポジトリ（大文字と小文字は区別しない）の PR の番号ごとの、作った人格の id。まだ決めていない PR も入れる。 */
  of(repo: string): Map<number, string> {
    // 同じ PR が両方にあれば、後に並ぶ決めたほうを使う
    const rows = this.db.query("SELECT number, persona, 0 AS decided FROM pull_creations WHERE repo = $repo UNION ALL SELECT number, persona, 1 FROM pull_creators WHERE repo = $repo ORDER BY decided").all({ repo: repo.toLowerCase() }) as Array<{ number: number; persona: string }>;
    return new Map(rows.map((row) => [row.number, row.persona]));
  }

  /** 人格が作った PR を、作成の記録の時刻 `at` で書く。初めて書いたら true（書いてあれば何もせず false）。 */
  add(persona: string, pull: CreatedPull, at: number): boolean {
    return this.insert(persona, pull, at);
  }

  private insert(persona: string, pull: CreatedPull, at: number): boolean {
    const { changes } = this.db
      .query("INSERT OR IGNORE INTO pull_creators (repo, number, persona, at) VALUES ($repo, $number, $persona, $at)")
      .run({ repo: pull.repo, number: pull.number, persona, at });
    return changes > 0;
  }
}

/** PR の URL のリポジトリ（小文字）と番号。PR の URL でなければ null。 */
export function createdPull(url: string): CreatedPull | null {
  const found = PULL_URL.exec(url);
  return found ? { repo: found[1]!.toLowerCase(), number: Number(found[2]) } : null;
}
