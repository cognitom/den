// 項目ごとのオン・オフを持つ 3 つのファイルを、同じ形と名前にそろえる（#841）。
// 前の den は、標準フィルターの OFF を filter.off、共有のメモリのオフを memory/_shared/shared.off に 1 行に 1 つの名前で、
// ログフィルターの選択を log.filter に 1 行に on・off と名前で持っていた。今の den は、設定のディレクトリの直下の
// command.switch・memory.switch・log.switch だけを、1 行に on・off と名前の形で読む。移さないと、前の OFF が効かなくなる。
// 手で移す手順は 0004-switch-files.md。何度走らせても同じ結果になる（前のファイルがなければ何もしない。両方あれば新しい方を残す。
// 前のファイルを読めない・新しいファイルを書けないか読めない・前のファイルを消せないときは、ログに出して前のファイルを残す）。
// 設定の git へのコミットと push は、den のいつもの送り方に任せる。
import { existsSync } from "node:fs";
import { readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { MigrationContext } from "../src/maintenance/migrations.ts";

/** 1 行に 1 つの名前の行を `off <名前>` にする（`#` から後ろと空の行はそのまま。`colon` なら名前の頭の `:` を外す）。 */
function offLines(text: string, colon: boolean): string {
  return text
    .split(/\r?\n/)
    .map((line) => {
      const [, body = "", comment = ""] = /^([^#]*)(#.*)?$/.exec(line) ?? [];
      const name = colon ? body.trim().replace(/^:/, "") : body.trim();
      return name ? `off ${name}${comment ? ` ${comment}` : ""}` : line;
    })
    .join("\n");
}

export default async function migrate(context: MigrationContext): Promise<void> {
  const dir = context.configDir;
  const moves = [
    { from: join(dir, "filter.off"), to: join(dir, "command.switch"), convert: (text: string) => offLines(text, true) },
    { from: join(dir, "memory", "_shared", "shared.off"), to: join(dir, "memory.switch"), convert: (text: string) => offLines(text, false) },
    // log.filter は前から on・off と名前の形
    { from: join(dir, "log.filter"), to: join(dir, "log.switch"), convert: (text: string) => text },
  ];
  // どの失敗も、den の起動を止めないようログに 1 行出し、前のファイルを残して次に進む（読めない・書けない・消せない。ディレクトリ、権限がないなど）
  const why = (error: unknown) => (error as { code?: unknown }).code ?? error;
  for (const { from, to, convert } of moves) {
    if (!existsSync(from)) continue;
    const moved = !existsSync(to);
    if (moved) {
      let text: string;
      try {
        text = await readFile(from, "utf8");
      } catch (error) {
        context.log(`前の ${from} を読めないので、移さずに残しました（${why(error)}）`);
        continue;
      }
      // 隣の一時ファイルに書いてから名前を替える（途中で止まっても、前のファイルが残っていれば走らせ直せる）
      const temp = `${to}.migrate.tmp`;
      try {
        await writeFile(temp, convert(text), { mode: 0o600 });
        await rename(temp, to);
      } catch (error) {
        await rm(temp, { force: true }).catch(() => undefined);
        context.log(`${to} を書けないので、前の ${from} を移さずに残しました（${why(error)}）`);
        continue;
      }
      context.log(`${from} を ${to} に移しました`);
    } else {
      // 新しい方を正とするのは、それが読めるときだけ（読めなければ、前のファイルを消さない）
      try {
        await readFile(to, "utf8");
      } catch (error) {
        context.log(`${to} を読めないので、前の ${from} を残しました（${why(error)}）`);
        continue;
      }
    }
    try {
      await rm(from, { force: true });
      if (!moved) context.log(`${to} があるので、前の ${from} を移さずに消しました`);
    } catch (error) {
      context.log(`前の ${from} を消せないので、残しました（${why(error)}）`);
    }
  }
}
