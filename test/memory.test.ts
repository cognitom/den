import { beforeEach, expect, test } from "bun:test";
import { mkdir, mkdtemp, readdir, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { memoryDirOf, memoryRoot, prepareMemory, profileMemoryDir, pruneMemory } from "../src/config/memory.ts";

let dir: string;
let target: string;
let from: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "den-memory-"));
  target = memoryDirOf(memoryRoot(join(dir, "config")), "a");
  from = profileMemoryDir(join(dir, ".claude"), "/p/a");
});

test("メモリの場所は <configDir>/memory/<短縮名>、前の場所はプロファイルの projects/<作業ディレクトリ>/memory", () => {
  expect(memoryRoot("/h/.config/den")).toBe("/h/.config/den/memory");
  expect(memoryDirOf("/h/.config/den/memory", "den")).toBe("/h/.config/den/memory/den");
  expect(profileMemoryDir("/h/.claude", "/home/me/projects/den")).toBe("/h/.claude/projects/-home-me-projects-den/memory");
});

test("メモリの場所がなければ作り（0700）、前の場所のファイルを下のディレクトリも含めてコピーする。前の場所には手を付けない", async () => {
  await Bun.write(join(from, "MEMORY.md"), "- [x](x.md)\n");
  await Bun.write(join(from, "sub/x.md"), "x");
  expect(await prepareMemory(target, from)).toEqual({ dir: target, copied: 2 });
  expect((await stat(target)).mode & 0o777).toBe(0o700);
  expect(await Bun.file(join(target, "MEMORY.md")).text()).toBe("- [x](x.md)\n");
  expect(await Bun.file(join(target, "sub/x.md")).text()).toBe("x");
  expect((await readdir(from, { recursive: true })).sort()).toEqual(["MEMORY.md", "sub", "sub/x.md"]);
});

test("メモリの場所が空ならコピーし、何かあればコピーしない", async () => {
  await Bun.write(join(from, "MEMORY.md"), "前の場所\n");
  await mkdir(target, { recursive: true });
  expect((await prepareMemory(target, from)).copied).toBe(1);

  // 新しい場所に書いた後、前の場所が変わっても上書きしない
  await Bun.write(join(target, "MEMORY.md"), "新しい場所\n");
  await Bun.write(join(from, "MEMORY.md"), "前の場所に古いセッションが書いた\n");
  await Bun.write(join(from, "later.md"), "後から");
  expect((await prepareMemory(target, from)).copied).toBe(0);
  expect(await readdir(target)).toEqual(["MEMORY.md"]);
  expect(await Bun.file(join(target, "MEMORY.md")).text()).toBe("新しい場所\n");
});

test("前の場所がなければ、空のメモリの場所を作るだけ", async () => {
  expect(await prepareMemory(target, from)).toEqual({ dir: target, copied: 0 });
  expect(await readdir(target)).toEqual([]);
});

test("一覧にない短縮名のメモリの場所を、下のファイルごと消す。直下のファイル、短縮名の形でないディレクトリ、一覧にある場所は残す", async () => {
  const root = memoryRoot(join(dir, "config"));
  await Bun.write(join(root, "a", "MEMORY.md"), "a\n");
  await Bun.write(join(root, "b", "notes", "x.md"), "b\n");
  await mkdir(join(root, "c"));
  await mkdir(join(root, "Not_Short"));
  await mkdir(join(root, ".hidden"));
  await Bun.write(join(root, "README.md"), "外\n");
  expect(await pruneMemory(root, new Set(["a"]))).toEqual(["b", "c"]);
  expect((await readdir(root)).sort()).toEqual([".hidden", "Not_Short", "README.md", "a"]);
  expect(await Bun.file(join(root, "a", "MEMORY.md")).text()).toBe("a\n");
});

test("置き場所がなければ何も消さない", async () => {
  expect(await pruneMemory(memoryRoot(join(dir, "none")), new Set())).toEqual([]);
});
