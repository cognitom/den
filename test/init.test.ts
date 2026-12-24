import { beforeEach, expect, test } from "bun:test";
import { mkdir, mkdtemp, readdir, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Canon } from "../src/config/canon.ts";
import { type InitOptions, parseInitArgs, restorePersonas, runInit } from "../src/maintenance/init.ts";
import { ReposFile } from "../src/config/repos.ts";
import { FakeGit } from "./fake-git.ts";

let home: string;
let configDir: string;
let storeFile: string;
let git: FakeGit;
let out: string[];
let err: string[];
/** `gh repo clone` した保存先。 */
let clones: string[];
/** 失敗させる clone の owner/repo。 */
let failing: Set<string>;

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "den-init-"));
  configDir = join(home, ".config", "den");
  storeFile = join(home, ".local", "state", "den", "personas.json");
  git = new FakeGit(() => Date.now());
  out = [];
  err = [];
  clones = [];
  failing = new Set();
});

function options(running = false): InitOptions {
  return {
    canon: new Canon({ dir: configDir, run: git.run, gh: git.gh }),
    storeFile,
    reposFile: new ReposFile({
      file: join(configDir, "repos.json"),
      home,
      run: async (args) => {
        // gh repo clone <owner/repo> <保存先>
        if (failing.has(args[3]!)) return { code: 1, stdout: "", stderr: "clone できません" };
        clones.push(args[4]!);
        await mkdir(join(args[4]!, ".git"), { recursive: true });
        return { code: 0, stdout: "", stderr: "" };
      },
      log: () => undefined,
    }),
    running: async () => running,
    home,
    out: (text) => out.push(text),
    err: (text) => err.push(text),
  };
}

/** 前の開発機の正本。リポジトリ 3 つ（1 つは手元にある）と、メインと担当の人格。 */
async function oldCanon(): Promise<void> {
  git.github["me/canon"] = "private";
  await mkdir(join(home, "projects", "here"), { recursive: true });
  const repos = ["here", "far", "away"].map((name) => ({ path: `~/projects/${name}`, repo: `me/${name}`, name, emoji: "", display_name: "", group: null }));
  const personas = [
    { id: "far", repo: "far", role: null, group: null, origin: null, offByHand: false, sessionId: "old-1", model: "opus" },
    // 選べないモデルは捨てる
    { id: "far--ab1cd", repo: "far", role: "調査係", group: "work", origin: { from: "far", at: 5 }, offByHand: true, sessionId: "old-2", model: "gpt" },
    { id: "broken" },
  ];
  git.contents["me/canon"] = { "repos.json": JSON.stringify({ repos }), "personas.json": JSON.stringify(personas), "handoffs/far.md": "引継書\n" };
}

test("引数: --sync <owner/repo> と --clone（--sync と一緒のときだけ）", () => {
  expect(parseInitArgs([])).toEqual({ sync: null, clone: false });
  expect(parseInitArgs(["--sync", "me/canon", "--clone"])).toEqual({ sync: "me/canon", clone: true });
  expect(parseInitArgs(["--sync=me/canon"])).toEqual({ sync: "me/canon", clone: false });
  expect(parseInitArgs(["--clone"])).toEqual({ error: expect.stringContaining("--sync") });
  expect(parseInitArgs(["--sync"])).toEqual({ error: expect.stringContaining("owner/repo") });
  expect(parseInitArgs(["--sync", "--clone"])).toEqual({ error: expect.stringContaining("owner/repo") });
  // = で付けても、空や - で始まる値は同じく誤り
  expect(parseInitArgs(["--sync="])).toEqual({ error: expect.stringContaining("owner/repo") });
  expect(parseInitArgs(["--sync=--clone"])).toEqual({ error: expect.stringContaining("owner/repo") });
  expect(parseInitArgs(["--force"])).toEqual({ error: expect.stringContaining("--force") });
});

test("den init: 空の正本を作る。内容があれば断る。使い方の誤りは 2", async () => {
  expect(await runInit([], options())).toBe(0);
  expect((await stat(join(configDir, ".git"))).isDirectory()).toBe(true);
  expect(await runInit([], options())).toBe(1);
  expect(err.at(-1)).toContain("ファイルがあります");
  expect(await runInit(["--clone"], options())).toBe(2);
});

test("den が動いていれば断る（正本も人格の記録も書かない）", async () => {
  await oldCanon();
  expect(await runInit(["--sync", "me/canon"], options(true))).toBe(1);
  expect(err.at(-1)).toContain("den serve を停止して");
  expect(await Bun.file(configDir).exists()).toBe(false);
  expect(await Bun.file(storeFile).exists()).toBe(false);
});

test("den init --sync: 正本を取り込み、人格の記録をセッションなしで戻す。--clone なしなら clone せず、手元にないものを知らせる", async () => {
  await oldCanon();
  expect(await runInit(["--sync", "me/canon"], options())).toBe(0);
  expect(await Bun.file(join(configDir, "handoffs", "far.md")).text()).toBe("引継書\n");
  expect(git.config["den.sync"]).toBe("true");
  const records = await Bun.file(storeFile).json();
  // 読み取り位置（transcript）は書かない。選んだモデルは戻す
  expect(records).toEqual([
    { id: "far", repo: "far", role: null, group: null, origin: null, offByHand: false, sessionId: null, jobId: null, model: "opus" },
    { id: "far--ab1cd", repo: "far", role: "調査係", group: "work", origin: { from: "far", at: 5 }, offByHand: true, sessionId: null, jobId: null },
  ]);
  expect(clones).toEqual([]);
  expect(out.join("\n")).toContain("人格 2 件を戻しました");
  expect(out.join("\n")).toContain("2 件あります（far、away）");
});

test("den init --sync: clone できない（保存先にファイルがある）リポジトリは、clone できるものと分けて知らせる", async () => {
  await oldCanon();
  await Bun.write(join(home, "projects", "away"), "ファイル");
  expect(await runInit(["--sync", "me/canon"], options())).toBe(0);
  const text = out.join("\n");
  expect(text).toContain("1 件あります（far）");
  expect(text).toContain("away はローカルになく");
});

test("den init --sync: 人格の記録を戻せなければ、取り込んだ正本を片付けて 1 で終わり、打ち直せる", async () => {
  await oldCanon();
  git.contents["me/canon"]!["personas.json"] = "壊れた";
  expect(await runInit(["--sync", "me/canon"], options())).toBe(1);
  expect(err.at(-1)).toContain("JSON");
  expect(await Bun.file(join(configDir, "repos.json")).exists()).toBe(false);
  expect(await Bun.file(storeFile).exists()).toBe(false);
  git.contents["me/canon"]!["personas.json"] = "[]";
  expect(await runInit(["--sync", "me/canon"], options())).toBe(0);
});

test("den init --sync --clone: 手元にないリポジトリを clone する。できないものがあれば 1 で、ほかは続ける", async () => {
  await oldCanon();
  failing.add("me/far");
  expect(await runInit(["--sync", "me/canon", "--clone"], options())).toBe(1);
  expect(clones).toEqual([join(home, "projects", "away")]);
  expect(err.join("\n")).toContain("far:");
  expect(await readdir(join(home, "projects"))).toEqual(expect.arrayContaining(["here", "away"]));
});

test("人格の記録がもうあれば戻さない。正本に一覧がなければ何もしない", async () => {
  const canonFile = join(home, "personas.json");
  expect(await restorePersonas(canonFile, storeFile)).toEqual({ count: 0, skipped: false });
  await Bun.write(canonFile, JSON.stringify([{ id: "a", repo: "a", role: null, group: null, origin: null, offByHand: false, sessionId: "s" }]));
  await Bun.write(storeFile, JSON.stringify([{ id: "b" }]));
  expect(await restorePersonas(canonFile, storeFile)).toEqual({ count: 0, skipped: true });
  await Bun.write(storeFile, "[]");
  expect(await restorePersonas(canonFile, storeFile)).toEqual({ count: 1, skipped: false });
});
