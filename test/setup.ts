// テストの前に読む（bunfig.toml の preload）。テストのファイルごとに読み直す。
import { afterAll } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// 手元のカスタムフィルター（~/.config/den/filter.toml）で、検出する記録が変わらないようにする。
process.env.DEN_CONFIG_DIR = join(import.meta.dir, "fixtures", "no-config");

// テストが作る一時ディレクトリ（tmpdir() の下の mkdtemp）を、ファイルごとの 1 つのディレクトリの下に置き、ファイルのテストが済んだら丸ごと消す。
// 同じプロセスで次のファイルを読むときは、もとの置き場所の下に作り直す
process.env.DEN_TEST_TMPDIR ??= tmpdir();
const root = mkdtempSync(join(process.env.DEN_TEST_TMPDIR, "den-tests-"));
process.env.TMPDIR = root;
afterAll(() => rmSync(root, { recursive: true, force: true }));
