// den.db の表 review_findings に、前からある不具合の指摘かの列 pre_existing を足す（#1228）。前からある行は前からある不具合でない（0）にする。
// 手で移す手順は 0007-finding-pre-existing.md。何度走らせても同じ結果になる（ある列は足さない）。
import { Database } from "bun:sqlite";
import { existsSync } from "node:fs";
import { join } from "node:path";
import type { MigrationContext } from "../src/maintenance/migrations.ts";

export default function migrate(context: MigrationContext): void {
  const file = join(context.stateDir, "den.db");
  // den.db がなければ、den が今の形で作る
  if (!existsSync(file)) return;
  const db = new Database(file, { strict: true });
  try {
    // review_findings がなければ、den が今の形で作る
    if (db.query("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'review_findings'").get() === null) return;
    db.transaction(() => {
      const have = new Set((db.query("PRAGMA table_info(review_findings)").all() as Array<{ name: string }>).map((row) => row.name));
      if (have.has("pre_existing")) return;
      db.exec("ALTER TABLE review_findings ADD COLUMN pre_existing INTEGER NOT NULL DEFAULT 0");
      context.log("den.db の review_findings に列 pre_existing を足しました");
    })();
  } finally {
    db.close();
  }
}
