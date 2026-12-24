/**
 * まだ人格に届けていない、見送りの指摘を利用者が採用か別イシューに替えたお知らせ（#1416・#1443。コンソールの `accept_finding`・`split_finding`）を `den.db` の表 `finding_notices` に持つ。
 * den を起動し直しても残し、起動した den が届ける。1 行が 1 つの指摘で、鍵（小文字の `owner/repo` と指摘の指し方をつないだもの）と、宛先の人格と、お知らせの文と、積んだ時刻を持つ。
 * 連絡係で届けたら消す（`NoticeDesk`）。宛先の担当がおいとましたら、メインに付け替える（`NoticeQueue`）。
 */
import type { Database } from "bun:sqlite";

const SCHEMA = `CREATE TABLE IF NOT EXISTS finding_notices (
  key TEXT PRIMARY KEY,
  persona TEXT NOT NULL,
  text TEXT NOT NULL,
  at INTEGER NOT NULL
)`;

/** まだ届けていないお知らせ 1 件。 */
export type FindingNotice = { key: string; persona: string; text: string };

export class FindingNotices {
  constructor(private readonly db: Database) {
    this.db.exec(SCHEMA);
  }

  /** 積む。同じ指摘のまだ届けていないお知らせがあれば、宛先と文を置き換える。 */
  add(notice: FindingNotice, at: number): void {
    this.db.query("INSERT OR REPLACE INTO finding_notices (key, persona, text, at) VALUES ($key, $persona, $text, $at)").run({ ...notice, at });
  }

  /** まだ届けていないお知らせを、積んだ順に。 */
  all(): FindingNotice[] {
    return this.db.query("SELECT key, persona, text FROM finding_notices ORDER BY at, rowid").all() as FindingNotice[];
  }

  /** 届けたお知らせを消す（鍵と文。届ける間に同じ指摘を替え直して文が替わったお知らせは残す）。 */
  drop(notices: readonly Pick<FindingNotice, "key" | "text">[]): void {
    const remove = this.db.query("DELETE FROM finding_notices WHERE key = $key AND text = $text");
    this.db.transaction(() => {
      for (const { key, text } of notices) remove.run({ key, text });
    })();
  }

  /** 人格 `from` 宛てのお知らせを `to` 宛てに付け替える。`to` が null なら消す。 */
  movePersona(from: string, to: string | null): void {
    if (to === null) this.db.query("DELETE FROM finding_notices WHERE persona = $from").run({ from });
    else this.db.query("UPDATE finding_notices SET persona = $to WHERE persona = $from").run({ from, to });
  }
}
