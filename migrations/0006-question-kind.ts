// den.db の表 persona_questions に、種類の列 kind（question・approval・notice）を足す（#1069）。前からある行は質問（question）にする。
// 手で移す手順は 0006-question-kind.md。何度走らせても同じ結果になる（ある列は足さない）。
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
    // persona_questions がなければ、den が今の形で作る
    if (db.query("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'persona_questions'").get() === null) return;
    db.transaction(() => {
      const have = new Set((db.query("PRAGMA table_info(persona_questions)").all() as Array<{ name: string }>).map((row) => row.name));
      if (have.has("kind")) return;
      db.exec("ALTER TABLE persona_questions ADD COLUMN kind TEXT NOT NULL DEFAULT 'question'");
      context.log("den.db の persona_questions に列 kind を足しました");
    })();
  } finally {
    db.close();
  }
}
