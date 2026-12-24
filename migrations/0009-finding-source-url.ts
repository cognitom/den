// den.db の表 review_findings に、GitHub のレビューから取り込んだ指摘の元の URL の列 source_url を足す（#1235）。前からある行は元の URL のない指摘（NULL）にする。
// 手で移す手順は 0009-finding-source-url.md。何度走らせても同じ結果になる（ある列は足さない）。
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
    const have = (db.query("PRAGMA table_info(review_findings)").all() as Array<{ name: string }>).some((row) => row.name === "source_url");
    if (have) return;
    db.exec("ALTER TABLE review_findings ADD COLUMN source_url TEXT");
    context.log("den.db の review_findings に列 source_url を足しました");
  } finally {
    db.close();
  }
}
