// den.db の表 events に、サブエージェントの欄（agent・agent_name・agent_description）と索引 events_returned を足す（#811）。
// 手で移す手順は 0001-subagent-columns.md。何度走らせても同じ結果になる（ある列と索引は足さない）。
import { Database } from "bun:sqlite";
import { existsSync } from "node:fs";
import { join } from "node:path";
import type { MigrationContext } from "../src/maintenance/migrations.ts";

/** 足す列（名前と型）。 */
const COLUMNS: ReadonlyArray<[string, string]> = [
  ["agent", "TEXT"],
  ["agent_name", "TEXT"],
  ["agent_description", "TEXT"],
];

const INDEX = "CREATE INDEX IF NOT EXISTS events_returned ON events (at, seq) WHERE agent IS NOT NULL AND body IS NOT NULL AND summary IS NULL";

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
      db.exec(INDEX);
    })();
  } finally {
    db.close();
  }
}
