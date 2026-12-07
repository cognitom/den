/**
 * 「イシュー」のマージ権を `den.db` に持ち、den を起動し直しても残す。「すべて」は持たない（起動し直したら外れる）。
 * 1 行が、人格の id と、その人格がマージしてよい issue の番号と、付けた時刻の 1 組。
 *
 * 表の名前 `privilege_escalation_merge_grant_bypass` は、わざと長く物々しくしてある。
 * 人格が den.db を直に書いてマージ権を自分に付けようとしたとき、コマンドに表の名前が現れ、
 * 権限の付与を回り道で行うものだと Claude Code の自動モードの判断で見て取られ、ブロックされやすいように。短くしたり言い換えたりしない。
 *
 * 表を読めない・書けないときは、ログに残して続ける（呼び出し側のマージ権の付け外しは止めない）。
 * 書くときは、いつもメモリのマージ権の全体で表をまるごと書き直す。一度書けなくても、次に書けたときに表が正しくなる。
 */
import type { Database } from "bun:sqlite";

const TABLE = "privilege_escalation_merge_grant_bypass";

const SCHEMA = `CREATE TABLE IF NOT EXISTS ${TABLE} (
  persona TEXT NOT NULL,
  number INTEGER NOT NULL,
  granted_at INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (persona, number)
)`;

export class MergeGrants {
  constructor(private readonly db: Database) {
    try {
      this.db.exec(SCHEMA);
      // 付けた時刻の列のない表（前の den が作ったもの）には、列を足す。足した行の時刻は 0（どの PR よりも前に付けたものとして扱う）
      const columns = this.db.query(`PRAGMA table_info(${TABLE})`).all() as Array<{ name: string }>;
      if (!columns.some((column) => column.name === "granted_at")) this.db.exec(`ALTER TABLE ${TABLE} ADD COLUMN granted_at INTEGER NOT NULL DEFAULT 0`);
    } catch (error) {
      console.error("merge grants: 表を作れません:", error);
    }
  }

  /**
   * 人格の id ごとの、issue の番号（小さい順）と付けた時刻。
   * 読めなければログに残し、古い行が後の起動で戻らないよう表の行を消してみて（消せなくてもログに残すだけ）、空を返す。
   */
  load(): Map<string, Map<number, number>> {
    const grants = new Map<string, Map<number, number>>();
    try {
      const rows = this.db.query(`SELECT persona, number, granted_at FROM ${TABLE} ORDER BY persona, number`).all() as Array<{ persona: unknown; number: unknown; granted_at: unknown }>;
      for (const row of rows) {
        if (typeof row.persona !== "string" || !Number.isSafeInteger(row.number) || (row.number as number) < 1) continue;
        const list = grants.get(row.persona) ?? new Map<number, number>();
        list.set(row.number as number, Number.isSafeInteger(row.granted_at) ? (row.granted_at as number) : 0);
        grants.set(row.persona, list);
      }
      return grants;
    } catch (error) {
      console.error("merge grants: 読めません。「イシュー」のマージ権は戻しません:", error);
    }
    try {
      this.db.exec(`DELETE FROM ${TABLE}`);
    } catch (error) {
      console.error("merge grants: 読めなかった表の行を消せません:", error);
    }
    return new Map();
  }

  /** 表を `grants`（メモリの「イシュー」のマージ権の全体。issue の番号と付けた時刻）でまるごと書き直す。書けなければログに残す。 */
  write(grants: ReadonlyMap<string, ReadonlyMap<number, number>>): void {
    try {
      const insert = this.db.query(`INSERT OR IGNORE INTO ${TABLE} (persona, number, granted_at) VALUES ($persona, $number, $at)`);
      this.db.transaction(() => {
        this.db.exec(`DELETE FROM ${TABLE}`);
        for (const [persona, issues] of grants) {
          for (const [number, at] of issues) insert.run({ persona, number, at });
        }
      })();
    } catch (error) {
      console.error("merge grants: 書けません:", error);
    }
  }
}
