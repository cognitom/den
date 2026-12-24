// 手書きのコードの 1 ファイルの行数の上限（#1512）。
// テストを走らせるコンテナに git がないので、git に聞かず、リポジトリのディレクトリをたどって集める。
import { afterEach, expect, test } from "bun:test";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { extname, join } from "node:path";

const MAX_LINES = 1_500;
const CODE = new Set([".ts", ".tsx", ".js", ".mjs", ".css"]);
/** どの深さでもたどらないディレクトリ。依存（node_modules）と、android/ のビルドの結果（build、out）。 */
const SKIPPED = new Set(["node_modules", "build", "out"]);
/** リポジトリの直下のものだけをたどらないディレクトリ。ビルドの結果（dist）と、仕様と見本の書き出し（docs）。 */
const SKIPPED_AT_ROOT = new Set(["dist", "docs"]);

/** 手書きのコードのパス。`.` で始まるディレクトリは、手書きの設定がある `.ladle` だけを見る。 */
async function codeFiles(root: string, dir = ""): Promise<string[]> {
  const found: string[] = [];
  for (const entry of await readdir(join(root, dir), { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (SKIPPED.has(entry.name) || (dir === "" && SKIPPED_AT_ROOT.has(entry.name)) || (entry.name.startsWith(".") && entry.name !== ".ladle")) continue;
      found.push(...(await codeFiles(root, path)));
    } else if (entry.isFile() && CODE.has(extname(entry.name))) found.push(path);
  }
  return found.sort();
}

function lineCount(text: string): number {
  if (text === "") return 0;
  return text.split("\n").length - (text.endsWith("\n") ? 1 : 0);
}

/** 上限を超えたファイルごとの、名前と行数とすること。 */
async function tooLong(root: string): Promise<string[]> {
  const out: string[] = [];
  for (const path of await codeFiles(root)) {
    const lines = lineCount(await Bun.file(join(root, path)).text());
    if (lines > MAX_LINES) out.push(`${path}: ${lines} 行（上限は ${MAX_LINES} 行）。役割ごとにファイルを分けてください`);
  }
  return out;
}

const dirs: string[] = [];
afterEach(async () => {
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true });
});

test("手書きのコードは、1 ファイル 1,500 行まで", async () => {
  const root = join(import.meta.dir, "..");
  const files = await codeFiles(root);
  // 集め方が壊れて、何も見ないまま通ることがないように
  for (const path of ["src/manager.ts", "console/App.tsx", "console/tokens.css", "test/file-size.test.ts", "test/panel/shots.mjs"]) expect(files).toContain(path);
  expect(await tooLong(root)).toEqual([]);
});

test("1,500 行は通し、1,501 行はファイルの名前と行数を出す。最後の改行の有無で数は変わらず、見本の書き出しと依存とビルドの結果は見ない。入れ子の docs は見る", async () => {
  const root = await mkdtemp(join(tmpdir(), "den-file-size-"));
  dirs.push(root);
  const lines = (count: number) => Array(count).fill("x").join("\n");
  await Bun.write(join(root, "src/ok.ts"), `${lines(1_500)}\n`);
  await Bun.write(join(root, "src/ok-no-newline.ts"), lines(1_500));
  await Bun.write(join(root, "src/deep/long.ts"), `${lines(1_501)}\n`);
  await Bun.write(join(root, "console/long.css"), lines(1_501));
  await Bun.write(join(root, "console/docs/long.ts"), lines(1_501));
  await Bun.write(join(root, "docs/spec/mocks/console.css"), lines(1_501));
  await Bun.write(join(root, "android/app/build/long.js"), lines(1_501));
  await Bun.write(join(root, "node_modules/x/index.js"), lines(1_501));
  await Bun.write(join(root, "README.md"), lines(1_501));
  expect(await tooLong(root)).toEqual([
    "console/docs/long.ts: 1501 行（上限は 1500 行）。役割ごとにファイルを分けてください",
    "console/long.css: 1501 行（上限は 1500 行）。役割ごとにファイルを分けてください",
    "src/deep/long.ts: 1501 行（上限は 1500 行）。役割ごとにファイルを分けてください",
  ]);
});
