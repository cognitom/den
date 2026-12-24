import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FilterDesk, missText } from "../src/desk/filter-desk.ts";
import type { BuildOptions } from "../src/filter/rules-build.ts";
import { readRuleSet } from "../src/filter/rules-cli.ts";
import { ruleEvents } from "../src/filter/rules.ts";

// コンソールの「コマンドフィルター」の画面のツールの内容（#612）

const USER_MD = await Bun.file(join(import.meta.dir, "fixtures/filter-user.md")).text();
const USER_TOML = await Bun.file(join(import.meta.dir, "fixtures/filter-user.toml")).text();

let dir = "";
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "den-filter-desk-"));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

/** 作り直しの代わり。いつも `toml` を作ったことにし、受けたオプションを `calls` に残す。 */
function fakeBuild(toml: string | null, calls: BuildOptions[] = []) {
  return async (options: BuildOptions) => {
    calls.push(options);
    return { toml, judgments: [{ round: 1, item: "toolbox-run", choice: "new" as const, reason: "今のバージョンがないので採った" }], skipped: [] };
  };
}

const read = (name: string) => Bun.file(join(dir, name)).text();
const texts = async (command: string) => {
  const { set } = await readRuleSet(dir);
  return ruleEvents(command, "", set, set.context).map((event) => event.text);
};

test("保存すると filter.md をすぐ書き、作り直したバージョンが例をすべて通れば filter.toml と判定の理由を書く", async () => {
  const calls: BuildOptions[] = [];
  const desk = new FilterDesk({ configDir: dir, build: fakeBuild(USER_TOML, calls), log: () => undefined, now: () => 1000 });
  expect((await desk.custom()).build.state).toBe("idle");
  const saved = await desk.save(USER_MD);
  expect(saved.text).toBe(USER_MD);
  expect(saved.build).toMatchObject({ state: "building", started_at: 1000, finished_at: null });
  await desk.running;
  expect(calls).toHaveLength(1);
  expect(calls[0]).toMatchObject({ examples: USER_MD, current: null, user: true, rounds: 1 });
  expect(await read("filter.toml")).toBe(USER_TOML);
  expect(await read("filter.judge.jsonl")).toContain("toolbox-run");
  expect((await desk.custom()).build).toEqual({ state: "ok", started_at: 1000, finished_at: 1000, failures: [], error: null });
  expect(await texts("toolbox run cognitom/den#263")).toEqual(["toolbox でエージェントを起こした（cognitom/den#263）"]);
});

test("外れのある filter.md を保存すると、前の filter.toml のまま残し、外れた行と理由を返す", async () => {
  await writeFile(join(dir, "filter.md"), USER_MD);
  await writeFile(join(dir, "filter.toml"), USER_TOML);
  // 例のコマンドを、作り直したバージョンが検出しないものに書き換える（21 行目。コードブロックの頭は 20 行目）
  const broken = USER_MD.replace("toolbox invite cognitom/den", "toolbox start");
  const lines = broken.split("\n");
  const at = lines.indexOf("toolbox start") + 1;
  const desk = new FilterDesk({ configDir: dir, build: fakeBuild(USER_TOML.replace("# test/", "# 作り直したバージョン test/")), log: () => undefined });
  await desk.save(broken);
  await desk.running;
  expect(await read("filter.md")).toBe(broken);
  expect(await read("filter.toml")).toBe(USER_TOML);
  const { build } = await desk.custom();
  expect(build.state).toBe("failed");
  expect(build.failures).toEqual([{ line: at, lines: 1, text: "「toolbox の設定を変更（invite）」になるはずが、記録にならない" }]);
  expect(build.error).toBeNull();
  // 外れがあっても、前のフィルターで検出し続ける
  expect(await texts("toolbox invite cognitom/den")).toEqual(["toolbox の設定を変更（invite）"]);
});

test("読めない見出しがあれば作り直さず、その行を外れにする。読めるバージョンを作れなければ理由を返す", async () => {
  const calls: BuildOptions[] = [];
  const desk = new FilterDesk({ configDir: dir, build: fakeBuild(null, calls), log: () => undefined });
  await desk.save("## a\n\n#### 言い換え [shell] :alone\n");
  await desk.running;
  expect(calls).toHaveLength(0);
  expect((await desk.custom()).build.failures).toEqual([{ line: 3, lines: 1, text: "オーバーライドの見出し（####）の上に、元の記録の見出し（###）がありません" }]);
  await desk.save(USER_MD);
  await desk.running;
  expect((await desk.custom()).build).toMatchObject({ state: "failed", failures: [], error: "読めるルールを作れませんでした" });
  expect(await Bun.file(join(dir, "filter.toml")).exists()).toBe(false);
});

test("作り直している間と、filter.md がなく filter.toml だけあるときは、保存を断る", async () => {
  let release = () => {};
  const gate = new Promise<void>((resolve) => (release = resolve));
  const desk = new FilterDesk({
    configDir: dir,
    build: async (options) => {
      await gate;
      return fakeBuild(USER_TOML)(options);
    },
    log: () => undefined,
  });
  await desk.save(USER_MD);
  await expect(desk.save(USER_MD)).rejects.toMatchObject({ code: "conflict" });
  release();
  await desk.running;

  // ほぼ同時の 2 つの保存は、後のほうを断り、作り直しは 1 つだけ走る
  const calls: BuildOptions[] = [];
  const twice = new FilterDesk({ configDir: dir, build: fakeBuild(USER_TOML, calls), log: () => undefined });
  const results = await Promise.allSettled([twice.save(USER_MD), twice.save(USER_MD)]);
  expect(results.map((result) => result.status)).toEqual(["fulfilled", "rejected"]);
  expect((results[1] as PromiseRejectedResult).reason).toMatchObject({ code: "conflict" });
  await twice.running;
  expect(calls).toHaveLength(1);

  const other = await mkdtemp(join(tmpdir(), "den-filter-desk-"));
  try {
    await writeFile(join(other, "filter.toml"), USER_TOML);
    const only = new FilterDesk({ configDir: other, build: fakeBuild(USER_TOML), log: () => undefined });
    expect(await only.custom()).toMatchObject({ text: null, toml: true });
    await expect(only.save(USER_MD)).rejects.toMatchObject({ code: "conflict" });
    expect(await Bun.file(join(other, "filter.md")).exists()).toBe(false);
    // 断ったら、作り直している間の形を残さない
    expect((await only.custom()).build.state).toBe("idle");
  } finally {
    await rm(other, { recursive: true, force: true });
  }
});

test("起動してから保存しておらず、filter.md が filter.toml より新しければ stale（作り直していない）と返す", async () => {
  const { utimes } = await import("node:fs/promises");
  await writeFile(join(dir, "filter.toml"), USER_TOML);
  await writeFile(join(dir, "filter.md"), USER_MD);
  await utimes(join(dir, "filter.toml"), new Date(1_000_000), new Date(1_000_000));
  await utimes(join(dir, "filter.md"), new Date(2_000_000), new Date(2_000_000));
  const desk = new FilterDesk({ configDir: dir, build: fakeBuild(USER_TOML), log: () => undefined });
  expect((await desk.custom()).build.state).toBe("stale");
  await utimes(join(dir, "filter.toml"), new Date(3_000_000), new Date(3_000_000));
  expect((await desk.custom()).build.state).toBe("idle");
  // 保存して作り直した後は、作り直しの様子を返す
  await utimes(join(dir, "filter.toml"), new Date(1_000_000), new Date(1_000_000));
  await desk.save(USER_MD);
  await desk.running;
  expect((await desk.custom()).build.state).toBe("ok");
});

test("標準フィルターを OFF にすると command.switch に off の行を書き、その :id は検出されない。ON に戻すとその行を消す", async () => {
  const desk = new FilterDesk({ configDir: dir, log: () => undefined });
  expect(await texts("docker ps")).toEqual(["docker ps を実行"]);
  await writeFile(join(dir, "command.switch"), "# 要らないもの\noff pr-draft");
  expect(await desk.setOff(":docker", true)).toEqual({ id: "docker", off: true, off_ids: ["pr-draft", "docker"] });
  expect(await read("command.switch")).toBe("# 要らないもの\noff pr-draft\noff docker\n");
  expect(await texts("docker ps")).toEqual([]);
  // 2 度 OFF にしても重ねて書かない
  await desk.setOff("docker", true);
  expect(await read("command.switch")).toBe("# 要らないもの\noff pr-draft\noff docker\n");
  expect((await desk.list()).off).toEqual(["pr-draft", "docker"]);
  expect(await desk.setOff("docker", false)).toEqual({ id: "docker", off: false, off_ids: ["pr-draft"] });
  expect(await read("command.switch")).toBe("# 要らないもの\noff pr-draft\n");
  expect(await texts("docker ps")).toEqual(["docker ps を実行"]);
  // 手で書いた頭の : の行も同じ :id として書き換え、行の後ろのコメントは残す
  await writeFile(join(dir, "command.switch"), "on :docker # 手で\n");
  expect(await desk.setOff("docker", true)).toEqual({ id: "docker", off: true, off_ids: ["docker"] });
  expect(await read("command.switch")).toBe("off docker # 手で\n");
  expect(await desk.setOff("docker", false)).toEqual({ id: "docker", off: false, off_ids: [] });
  expect(await read("command.switch")).toBe("");
  expect(() => desk.setOff("nope", true)).toThrow(expect.objectContaining({ code: "not_found" }));
  expect(() => desk.setOff("docker", "yes")).toThrow(expect.objectContaining({ code: "invalid" }));
});

test("標準フィルターの一覧は、例の一覧を読み分けた結果を記録ごとに返す", async () => {
  const { entries, off, off_error } = await new FilterDesk({ configDir: dir }).list();
  expect(off).toEqual([]);
  expect(off_error).toBeNull();
  const first = entries[0]!;
  expect(first).toMatchObject({ id: "issue-create", extends: null, section: "GitHub" });
  expect(first.commands.length).toBeGreaterThan(0);
  expect(first.negatives[0]).toMatchObject({ reason: "読むだけ" });
  // オーバーライド（####）は元の :id を持つ
  expect(entries.find((entry) => entry.id === "create-assign")).toMatchObject({ extends: "issue-create" });
});

test("外れの文は、見出しの文と出た文を「」で示す", () => {
  const base = { id: "a", line: 1, command: "x", output: null };
  expect(missText({ ...base, expected: ["A"], actual: ["B"], reason: "テキストが違います" })).toBe("「A」になるはずが、「B」になる");
  expect(missText({ ...base, expected: [], actual: ["B"], reason: "マッチしない例（読むだけ）で出ました" })).toBe("マッチしないはずが、「B」になる");
  expect(missText({ ...base, expected: ["A"], actual: ["A"], reason: "タグが違います（shell）" })).toBe("タグが違います（shell）");
});
