// den.db の表 review_rounds に、回を記録した人格と記録した時刻の列 recorded_by・recorded_at を足す（#1234）。前からある回は分からない（NULL）にする。
// 手で移す手順は 0008-round-recorder.md。何度走らせても同じ結果になる（ある列は足さない）。
import { Database } from "bun:sqlite";
import { existsSync } from "node:fs";
import { join } from "node:path";
import type { MigrationContext } from "../src/maintenance/migrations.ts";

const COLUMNS = [
  ["recorded_by", "TEXT"],
  ["recorded_at", "INTEGER"],
] as const;

export default function migrate(context: MigrationContext): void {
  const file = join(context.stateDir, "den.db");
  // den.db がなければ、den が今の形で作る
  if (!existsSync(file)) return;
  const db = new Database(file, { strict: true });
  try {
    // review_rounds がなければ、den が今の形で作る
    if (db.query("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'review_rounds'").get() === null) return;
    db.transaction(() => {
      const have = new Set((db.query("PRAGMA table_info(review_rounds)").all() as Array<{ name: string }>).map((row) => row.name));
      for (const [name, type] of COLUMNS) {
        if (have.has(name)) continue;
        db.exec(`ALTER TABLE review_rounds ADD COLUMN ${name} ${type}`);
        context.log(`den.db の review_rounds に列 ${name} を足しました`);
      }
    })();
  } finally {
    db.close();
  }
}
