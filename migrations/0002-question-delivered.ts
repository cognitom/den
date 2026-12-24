// den.db の表 persona_questions で、前からある取り下げの行を、人格に届けたことにする（#822）。
// コンソールから取り下げた質問は、人格に届けるまで delivered_at を null にしておく。前の den は取り下げの行の delivered_at を埋めなかったので、
// 埋めないと den が届けていない取り下げとみなして人格に知らせてしまう。delivered_at を updated_at で埋める。
// 手で移す手順は 0002-question-delivered.md。何度走らせても同じ結果になる（埋めてある行は替えない）。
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
    const changed = db.query("UPDATE persona_questions SET delivered_at = updated_at WHERE state = 'withdrawn' AND delivered_at IS NULL").run().changes;
    if (changed > 0) context.log(`den.db の persona_questions で、前からある取り下げ ${changed} 件を届けたことにしました`);
  } finally {
    db.close();
  }
}
