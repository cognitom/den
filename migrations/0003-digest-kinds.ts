// den.db の表 talk_digests で、メッセージの分類（act・doer）の日本語の値を英単語に移す（#870）。
// 前の den は「依頼」「知らせ」「自分」などの日本語を値にしていた。今の den は英単語の値（request・notice・self など）だけを読み、
// 画面にはラベルを出す。移さないと、前からある要約の分類が画面に出ず、履歴にも添わない。
// 手で移す手順は 0003-digest-kinds.md。何度走らせても同じ結果になる（英単語の値と null は替えない）。
import { Database } from "bun:sqlite";
import { existsSync } from "node:fs";
import { join } from "node:path";
import type { MigrationContext } from "../src/maintenance/migrations.ts";

/** 前の値と今の値。 */
const ACTS: Record<string, string> = { 依頼: "request", 報告: "report", 質問: "question", 返事: "reply", 知らせ: "notice", 相談: "consult" };
const DOERS: Record<string, string> = { 自分: "self", 相手: "peer", 両方: "both", なし: "none" };

export default function migrate(context: MigrationContext): void {
  const file = join(context.stateDir, "den.db");
  // den.db がなければ、den が今の形で作る
  if (!existsSync(file)) return;
  const db = new Database(file, { strict: true });
  try {
    // talk_digests がなければ、den が今の形で作る
    if (db.query("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'talk_digests'").get() === null) return;
    let changed = 0;
    db.transaction(() => {
      for (const [column, values] of [["act", ACTS], ["doer", DOERS]] as const) {
        const update = db.query(`UPDATE talk_digests SET ${column} = $to WHERE ${column} = $from`);
        for (const [from, to] of Object.entries(values)) changed += update.run({ from, to }).changes;
      }
    })();
    if (changed > 0) context.log(`den.db の talk_digests で、メッセージの分類の値 ${changed} 件を英単語に移しました`);
  } finally {
    db.close();
  }
}
