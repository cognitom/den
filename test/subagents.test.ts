import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MAX_SUBAGENT_FILES, metaOf, subagentFiles } from "../src/transcript/subagents.ts";

let dir: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "den-subagents-"));
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

test("subagents/ の下の agent-<id>.jsonl を相対パスの順に、入れ子も深さ 4 まで返す。ほかのファイルは返さない", async () => {
  const base = join(dir, "s1", "subagents");
  await mkdir(join(base, "workflows", "run1"), { recursive: true });
  await mkdir(join(base, "a", "b", "c", "d"), { recursive: true });
  await writeFile(join(base, "agent-x.jsonl"), "");
  await writeFile(join(base, "agent-x.meta.json"), "{}");
  await writeFile(join(base, "workflows", "run1", "agent-y.jsonl"), "");
  await writeFile(join(base, "a", "b", "c", "agent-deep.jsonl"), "");
  await writeFile(join(base, "a", "b", "c", "d", "agent-too-deep.jsonl"), "");
  const listed = await subagentFiles(join(dir, "s1.jsonl"));
  expect(listed?.files.map((file) => [file.key, file.id])).toEqual([
    ["a/b/c/agent-deep.jsonl", "deep"],
    ["agent-x.jsonl", "x"],
    ["workflows/run1/agent-y.jsonl", "y"],
  ]);
  expect(listed?.truncated).toBe(false);
});

test("subagents/ がなければ空、読めなければ null（なくなった記録と取り違えない）、上限を超えたら外したことを返す", async () => {
  expect(await subagentFiles(join(dir, "none.jsonl"))).toEqual({ files: [], truncated: false, failed: [] });
  // subagents がファイル（ENOTDIR）なら読めない
  await mkdir(join(dir, "s2"), { recursive: true });
  await writeFile(join(dir, "s2", "subagents"), "");
  expect(await subagentFiles(join(dir, "s2.jsonl"))).toBeNull();
  const base = join(dir, "s3", "subagents");
  await mkdir(base, { recursive: true });
  await Promise.all(Array.from({ length: MAX_SUBAGENT_FILES + 2 }, (_, i) => writeFile(join(base, `agent-${String(i).padStart(4, "0")}.jsonl`), "")));
  const listed = await subagentFiles(join(dir, "s3.jsonl"));
  expect(listed?.files).toHaveLength(MAX_SUBAGENT_FILES);
  expect(listed?.truncated).toBe(true);
});

test("入れ子のディレクトリを読めなければ、その相対パスの頭を failed に入れ、ほかは読み続ける", async () => {
  const base = join(dir, "s4", "subagents");
  await mkdir(join(base, "locked"), { recursive: true });
  await writeFile(join(base, "locked", "agent-l.jsonl"), "");
  await writeFile(join(base, "agent-ok.jsonl"), "");
  // root では権限で読めなくできないので、読めないディレクトリは一覧の読み方を差し替えて作る
  const list = async (path: string) => {
    if (path.endsWith("/locked")) throw Object.assign(new Error("EACCES"), { code: "EACCES" });
    return readdir(path, { withFileTypes: true });
  };
  const listed = await subagentFiles(join(dir, "s4.jsonl"), list);
  expect(listed?.files.map((file) => file.key)).toEqual(["agent-ok.jsonl"]);
  expect(listed?.failed).toEqual(["locked/"]);
  // subagents/ そのものを読めなければ null
  expect(await subagentFiles(join(dir, "s4.jsonl"), async () => Promise.reject(Object.assign(new Error("EMFILE"), { code: "EMFILE" })))).toBeNull();
});

test("スキルの名前は forked-skill.json の skillName、なければ meta.json の agentType。説明は伏せて 1 行にする", () => {
  expect(metaOf({ agentType: "general-purpose", description: "/code-review medium 781", name: "code-review", finished: true }, { skillName: "code-review" })).toEqual({
    name: "code-review",
    description: "/code-review medium 781",
  });
  expect(metaOf({ agentType: "Explore", description: "探す\n--token=abc", name: "x" }, null)).toEqual({ name: "Explore", description: "探す --token=***" });
  expect(metaOf(null, null)).toEqual({ name: null, description: null });
});
