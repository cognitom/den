// den の実行ファイルに同梱するマイグレーションの手順を選び、src/maintenance/migrations-bundled.ts を書く（`bun run migrations`）。
// `bun run build` は、ビルドの前に `--check` で今の形かを確かめ、古ければ書き換えずに止まる。
// 選ぶのは migrations/ の直近の BUNDLE_SIZE 本（src/maintenance/migrations.ts）。古い手順のファイルはリポジトリに残す。
import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { pickBundle } from "./migrations.ts";

export const MIGRATIONS_DIR = join(import.meta.dir, "../..", "migrations");
export const BUNDLED_FILE = join(import.meta.dir, "migrations-bundled.ts");

/** migrations/ の手順（スクリプトの `.ts` を外した名前）。 */
export async function migrationIds(dir = MIGRATIONS_DIR): Promise<string[]> {
  return (await readdir(dir)).filter((name) => name.endsWith(".ts")).map((name) => name.slice(0, -3));
}

/** 同梱する手順を読み込む src/maintenance/migrations-bundled.ts の内容。 */
export function bundledSource(ids: readonly string[]): string {
  const picked = pickBundle(ids);
  const imports = picked.map((id, i) => `import m${i} from "../../migrations/${id}.ts";\n`).join("");
  const list = picked.map((id, i) => `  { id: ${JSON.stringify(id)}, run: m${i} },\n`).join("");
  return `// den の実行ファイルに同梱するマイグレーションの手順（migrations/ の直近の分）。src/maintenance/migrations-pick.ts が書く。手で直さない。
import type { Migration } from "./migrations.ts";
${imports}
export const BUNDLED: readonly Migration[] = [
${list}];
`;
}

// `--check` なら書かずに確かめ、古ければ 1 で終わる（`bun run build` がビルドの前に打つ）。引数がなければ書き直す（`bun run migrations`）。
if (import.meta.main) {
  const check = process.argv.includes("--check");
  const source = bundledSource(await migrationIds());
  const before = await Bun.file(BUNDLED_FILE).text().catch(() => null);
  if (before === source) {
    if (!check) console.log("src/maintenance/migrations-bundled.ts は今の形です");
  } else if (check) {
    console.error("src/maintenance/migrations-bundled.ts が migrations/ と合いません。bun run migrations で書き直して commit してください");
    process.exit(1);
  } else {
    await Bun.write(BUNDLED_FILE, source);
    console.log("src/maintenance/migrations-bundled.ts を書き直しました");
  }
}
