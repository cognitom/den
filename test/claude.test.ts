import { expect, test } from "bun:test";
import { chmod, mkdir, mkdtemp, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Claude, type ExecOptions, locateClaude, spawnPrint, type StartOptions } from "../src/claude/claude.ts";

/** Claude.start に渡した引数を返す。 */
async function startArgs(options: Partial<StartOptions>): Promise<string[]> {
  const calls: string[][] = [];
  const claude = new Claude(async (args) => {
    calls.push(args);
    return { code: 0, stdout: "backgrounded · 0000000a\n", stderr: "" };
  });
  await claude.start({ cwd: "/w", name: "n", debugFile: "/d.log", ...options });
  return calls[0]!;
}

test("start は settings と memoryDir を 1 つの --settings の JSON にまとめる。memoryDir だけなら autoMemoryDirectory だけを渡す", async () => {
  const both = await startArgs({ settings: { remoteControlAtStartup: false }, memoryDir: "/m" });
  expect(both.filter((arg) => arg === "--settings")).toHaveLength(1);
  expect(JSON.parse(both[both.indexOf("--settings") + 1]!)).toEqual({ remoteControlAtStartup: false, autoMemoryDirectory: "/m" });
  const memoryOnly = await startArgs({ memoryDir: "/m" });
  expect(memoryOnly.filter((arg) => arg === "--settings")).toHaveLength(1);
  expect(memoryOnly[memoryOnly.indexOf("--settings") + 1]).toBe(JSON.stringify({ autoMemoryDirectory: "/m" }));
});

test("version は時間切れを付けて claude --version を打ち、頭のバージョンを返す。読めなければ失敗する", async () => {
  const seen: ExecOptions[] = [];
  const reply = (stdout: string, code = 0) =>
    new Claude(async (_args, options) => {
      seen.push(options);
      return { code, stdout, stderr: "" };
    });
  expect(await reply("2.1.3 (Claude Code)\n").version()).toBe("2.1.3");
  expect(seen[0]?.timeout).toBeGreaterThan(0);
  await expect(reply("Claude Code\n").version()).rejects.toThrow("claude --version に失敗しました");
  await expect(reply("", 1).version()).rejects.toThrow("claude --version に失敗しました");
});

test("agents と stop は時間切れを付けて打つ。stop は agents より長く待つ", async () => {
  const seen: ExecOptions[] = [];
  const claude = new Claude(async (_args, options) => {
    seen.push(options);
    return { code: 0, stdout: "[]", stderr: "" };
  });
  await claude.agents();
  await claude.stop("0000000a");
  expect(seen[0]!.timeout).toBeGreaterThan(0);
  expect(seen[1]!.timeout).toBeGreaterThan(seen[0]!.timeout!);
});

test("locateClaude は PATH の claude のリンクを辿った先のパスと mtime を返し、なければ null", async () => {
  const root = await mkdtemp(join(tmpdir(), "den-claude-"));
  const bin = join(root, "bin");
  const target = join(root, "versions", "2.1.330");
  await mkdir(bin);
  await mkdir(join(root, "versions"));
  await writeFile(target, "#!/bin/sh\n");
  await chmod(target, 0o755);
  expect(await locateClaude(bin)).toBeNull();
  await symlink(target, join(bin, "claude"));
  expect(await locateClaude(bin)).toBe(`${target}@${(await stat(target)).mtimeMs}`);
  await rm(root, { recursive: true });
});

test("spawnPrint は標準入力を渡し、標準出力と終了コードを返す", async () => {
  const print = spawnPrint(["sh", "-c", 'cat; echo "$1"', "sh"]);
  expect(await print(["引数"], "入力\n", { timeout: 5_000 })).toEqual({ code: 0, stdout: "入力\n引数\n", stderr: "" });
});

test("spawnPrint は時間切れで、SIGTERM を無視するプロセスにも SIGKILL を送り、必ず返す", async () => {
  // SIGTERM を無視し、出力を開いたまま眠る。pid を書き残す（exec なので同じ pid のまま sleep になる）
  const dir = await mkdtemp(join(tmpdir(), "den-print-"));
  const pidFile = join(dir, "pid");
  const print = spawnPrint(["sh", "-c", `echo $$ > ${pidFile}; trap '' TERM; exec sleep 5`], 100);
  const started = Date.now();
  const result = await print([], "", { timeout: 300 });
  expect(result.code).toBe(124);
  expect(Date.now() - started).toBeLessThan(2_000);
  const pid = Number((await Bun.file(pidFile).text()).trim());
  const alive = () => {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  };
  // SIGTERM では止まらない
  expect(alive()).toBe(true);
  await Bun.sleep(400);
  expect(alive()).toBe(false);
});

test("spawnPrint は時間切れの後も出力を開いたまま残る子がいても返す", async () => {
  // 孫のプロセスが標準出力を持ったまま残る
  const print = spawnPrint(["sh", "-c", "sleep 5 & wait"], 100);
  const started = Date.now();
  expect((await print([], "", { timeout: 100 })).code).toBe(124);
  expect(Date.now() - started).toBeLessThan(2_000);
});
