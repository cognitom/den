/**
 * issue の状態（「外から」・Ready・「要検討」）の下地を `den.db` の表 `issue_status` に持つ。持つのは、issue ごとの「要検討」のフラグと受け入れた時刻（`accepted_at`）。
 * 「外から」は持たず、持っている値と issue の編集から求める（`judge`）。リポジトリ（`owner/repo`。大文字と小文字は区別しない）と issue の番号で引く。
 * den を起動し直しても残り、issue が閉じても消さない。
 */
import type { Database } from "bun:sqlite";
import type { IssueChange, IssueEdits } from "./work.ts";

const SCHEMA = `CREATE TABLE IF NOT EXISTS issue_status (
  repo TEXT NOT NULL,
  number INTEGER NOT NULL,
  later INTEGER NOT NULL,
  accepted_at INTEGER,
  reported INTEGER,
  at INTEGER NOT NULL,
  PRIMARY KEY (repo, number)
)`;

/** 状態を決める issue。`created_at` は作られた時刻（分からなければ null）。 */
export type StatusIssue = { number: number; created_at: number | null } & IssueEdits;

/**
 * issue の状態。`accepted_at` は受け入れた時刻（受け入れていなければ null）。`rewritten` は、受け入れた後に信頼するアカウント以外がタイトルか本文を変えたか。
 * `overflowed` は、`rewritten` のうち、取った履歴がどれも信頼するアカウントの変更で、それより古い変更が残っているために変えたものとみなしたか（10 回を超えて直された）。
 * `reported` は、`rewritten` をもう知らせたか（`report`）。`external` は「外から」（受け入れていないか、`rewritten`）。`later` は「要検討」のフラグ。
 */
export type IssueStatus = { accepted_at: number | null; later: boolean; rewritten: boolean; overflowed: boolean; reported: boolean; external: boolean };

/**
 * 状態を決める手がかり。`created` は人格が立てた issue の番号ごとの、作成の記録の時刻。`trusted` は信頼するアカウントか。
 * den を動かしているアカウントが分からない間は `trusted` を null にし、編集では「外から」にしない。
 */
export type StatusContext = { created: ReadonlyMap<number, number>; trusted: ((login: string | null) => boolean) | null };

type Row = { number: number; later: number; accepted_at: number | null; reported: number | null };

export class IssueStates {
  constructor(private readonly db: Database) {
    this.db.exec(SCHEMA);
  }

  /** リポジトリの issue の状態を返す関数。表を 1 度だけ読む。 */
  of(repo: string, context: StatusContext): (issue: StatusIssue) => IssueStatus {
    const rows = this.rows(repo);
    return (issue) => this.judge(rows.get(issue.number) ?? null, issue, context);
  }

  /** 1 つの issue の状態。 */
  one(repo: string, issue: StatusIssue, context: StatusContext): IssueStatus {
    return this.judge(this.row(repo, issue.number), issue, context);
  }

  /** 受け入れる。受け入れた時刻を `acceptedAt` にし、「要検討」のフラグを外す。`at` は書いた時刻。 */
  accept(repo: string, number: number, acceptedAt: number, at: number): void {
    this.db
      .query(
        `INSERT INTO issue_status (repo, number, later, accepted_at, reported, at) VALUES ($repo, $number, 0, $accepted, NULL, $at)
         ON CONFLICT (repo, number) DO UPDATE SET later = 0, accepted_at = $accepted, reported = NULL, at = $at`,
      )
      .run({ repo: key(repo), number, accepted: acceptedAt, at });
  }

  /** 「要検討」のフラグを付ける（`on`）か外す。行がなければ、受け入れた時刻を `acceptedAt` にして足す。 */
  setLater(repo: string, number: number, on: boolean, acceptedAt: number, at: number): void {
    this.db
      .query(
        `INSERT INTO issue_status (repo, number, later, accepted_at, at) VALUES ($repo, $number, $later, $accepted, $at)
         ON CONFLICT (repo, number) DO UPDATE SET later = $later, at = $at`,
      )
      .run({ repo: key(repo), number, later: on ? 1 : 0, accepted: acceptedAt, at });
  }

  /**
   * 受け入れた issue が「外から」に変わったことを、まだ知らせていなければ知らせたことにし、true を返す。知らせたかは受け入れた時刻ごとに持つ（受け入れ直したら、また知らせる）。
   * 行がなければ、今の状態（`status`）で足す。
   */
  report(repo: string, number: number, status: IssueStatus, at: number): boolean {
    if (!status.rewritten || status.accepted_at === null) return false;
    const row = this.row(repo, number);
    // 確かめてから今までの間に受け入れ直した issue は、知らせない
    if (row !== null && row.accepted_at !== status.accepted_at) return false;
    if (row?.reported === status.accepted_at) return false;
    this.db
      .query(
        `INSERT INTO issue_status (repo, number, later, accepted_at, reported, at) VALUES ($repo, $number, $later, $accepted, $accepted, $at)
         ON CONFLICT (repo, number) DO UPDATE SET reported = $accepted`,
      )
      .run({ repo: key(repo), number, later: status.later ? 1 : 0, accepted: status.accepted_at, at });
    return true;
  }

  /**
   * 状態を決める。受け入れた時刻とフラグは、行があればその値。行がなければ、人格が立てた issue は立てた時刻に受け入れた Ready、ほかは受け入れていない。
   * 信頼するアカウントが分からなければ（`trusted` が null）、編集では「外から」にしない。
   */
  private judge(row: Row | null, issue: StatusIssue, context: StatusContext): IssueStatus {
    let accepted: number | null = null;
    let later = false;
    const created = context.created.get(issue.number);
    if (row) {
      accepted = row.accepted_at;
      later = row.later === 1;
    } else if (created !== undefined) {
      accepted = issue.created_at ?? created;
    }
    const cause = accepted !== null && context.trusted !== null ? changedAfter(issue, accepted, context.trusted) : null;
    const rewritten = cause !== null;
    return { accepted_at: accepted, later, rewritten, overflowed: cause === "overflow", reported: rewritten && row?.reported === accepted, external: accepted === null || rewritten };
  }

  private row(repo: string, number: number): Row | null {
    return this.db.query("SELECT number, later, accepted_at, reported FROM issue_status WHERE repo = $repo AND number = $number").get({ repo: key(repo), number }) as Row | null;
  }

  private rows(repo: string): Map<number, Row> {
    const rows = this.db.query("SELECT number, later, accepted_at, reported FROM issue_status WHERE repo = $repo").all({ repo: key(repo) }) as Row[];
    return new Map(rows.map((row) => [row.number, row]));
  }
}

/** `DEN_TRUSTED_ACCOUNTS` の値（GitHub のアカウントをカンマか空白で区切ったもの）を読む。頭の `@` は外す。 */
export function trustedAccounts(value: string | undefined): string[] {
  return (value ?? "")
    .split(/[\s,]+/)
    .map((login) => login.replace(/^@/, ""))
    .filter((login) => login !== "");
}

/**
 * `at` より後に、信頼するアカウント以外が本文を編集したか、タイトルを変えたか。本文は編集の履歴で見る（信頼外の編集の後に信頼するアカウントが編集しても見逃さない）。
 * 取った履歴より古い変更があり、取った分がどれも `at` より後なら、その先は分からないので変えたものとみなす。
 * 信頼するアカウント以外の変更が見つかれば `outside`、見つからず古い変更が残っているためにみなしたなら `overflow`、変えていなければ null。
 */
function changedAfter(issue: IssueEdits, at: number, trusted: (login: string | null) => boolean): "outside" | "overflow" | null {
  const outside = (list: IssueChange[]) => list.some((change) => change.at > at && !trusted(change.actor));
  const overflow = (list: IssueChange[], more: boolean) => more && (list.at(-1)?.at ?? Infinity) > at;
  if (outside(issue.edits) || outside(issue.renames)) return "outside";
  if (overflow(issue.edits, issue.edits_more) || overflow(issue.renames, issue.renames_more)) return "overflow";
  return null;
}

/** GitHub のリポジトリの名前は大文字と小文字を区別しない。 */
function key(repo: string): string {
  return repo.toLowerCase();
}
