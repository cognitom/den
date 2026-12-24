// den.db の表 push_subscriptions で、連絡（notice）をオンにしている購読に、アカウント（account）を足す（#1409）。
// 前の den には種類「アカウント」がなく、Claude のサインインの期限は連絡で知らせていた。足さないと、前から購読しているブラウザに
// サインインの期限のブラウザ通知が届かなくなる。連絡をオフにしている購読は替えない。
// 手で移す手順は 0010-push-account.md。何度走らせても同じ結果になる（account のある購読は替えない）。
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
    // push_subscriptions がなければ、den が今の形で作る
    if (db.query("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'push_subscriptions'").get() === null) return;
    const rows = db.query("SELECT endpoint, kinds FROM push_subscriptions").all() as Array<{ endpoint: string; kinds: string }>;
    const update = db.query("UPDATE push_subscriptions SET kinds = $kinds WHERE endpoint = $endpoint");
    let changed = 0;
    db.transaction(() => {
      for (const row of rows) {
        let kinds: unknown;
        try {
          kinds = JSON.parse(row.kinds);
        } catch {
          continue;
        }
        if (!Array.isArray(kinds) || !kinds.includes("notice") || kinds.includes("account")) continue;
        // account は種類の並びの最後なので、末尾に足せば並びがそろう
        changed += update.run({ endpoint: row.endpoint, kinds: JSON.stringify([...kinds, "account"]) }).changes;
      }
    })();
    if (changed > 0) context.log(`den.db の push_subscriptions で、連絡をオンにしている購読 ${changed} 件にアカウントを足しました`);
  } finally {
    db.close();
  }
}
