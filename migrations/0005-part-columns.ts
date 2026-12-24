// den.db の表 events に、コマンドのうち記録を検出した部分の範囲（part_from・part_to）を足す（#1064）。
// 手で移す手順は 0005-part-columns.md。何度走らせても同じ結果になる（ある列は足さない）。
import { Database } from "bun:sqlite";
import { existsSync } from "node:fs";
import { join } from "node:path";
import type { MigrationContext } from "../src/maintenance/migrations.ts";

/** 足す列（名前と型）。 */
const COLUMNS: ReadonlyArray<[string, string]> = [
  ["part_from", "INTEGER"],
  ["part_to", "INTEGER"],
];

export default function migrate(context: MigrationContext): void {
  const file = join(context.stateDir, "den.db");
  // den.db がなければ、den が今の形で作る
  if (!existsSync(file)) return;
  const db = new Database(file, { strict: true });
  try {
    // events がなければ、den が今の形で作る
    if (db.query("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'events'").get() === null) return;
    db.transaction(() => {
      const have = new Set((db.query("PRAGMA table_info(events)").all() as Array<{ name: string }>).map((row) => row.name));
      for (const [name, type] of COLUMNS) {
        if (have.has(name)) continue;
        db.exec(`ALTER TABLE events ADD COLUMN ${name} ${type}`);
        context.log(`den.db の events に列 ${name} を足しました`);
      }
    })();
  } finally {
    db.close();
  }
}
