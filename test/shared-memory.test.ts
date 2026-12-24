import { beforeEach, expect, test } from "bun:test";
import { mkdir, mkdtemp, readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pruneMemory } from "../src/config/memory.ts";
import { alignIndex, indexLine, parseFrontmatter, SharedMemory, withCore } from "../src/config/shared-memory.ts";

let root: string;
let shared: SharedMemory;

const item = (name: string, title: string, description: string, extra = "") =>
  `---\nname: ${name}\ntitle: ${title}\ndescription: ${description}\nmetadata:\n  type: feedback\n${extra}---\n\n本文 ${name}\n`;

beforeEach(async () => {
  root = join(await mkdtemp(join(tmpdir(), "den-shared-")), "memory");
  shared = new SharedMemory(root);
});

test("前付けの頭のフィールドと metadata の下のフィールドを読み、本文を分ける", () => {
  const { fields, metadata, body } = parseFrontmatter(item("a", "題", '"要点: x"', "  from_repo: den\n"));
  expect(fields).toEqual({ name: "a", title: "題", description: "要点: x" });
  expect(metadata).toEqual({ type: "feedback", from_repo: "den" });
  expect(body).toBe("本文 a\n");
  expect(parseFrontmatter("前付けなし").body).toBe("前付けなし");
});

test("MEMORY.md の行は「- [タイトル](../_shared/<名前>.md) — 要点」。タイトルの [] と改行は崩さない", () => {
  expect(indexLine({ name: "a", title: "題", description: "要点" })).toBe("- [題](../_shared/a.md) — 要点");
  expect(indexLine({ name: "a", title: "[x]\ny", description: "" })).toBe("- [［x］ y](../_shared/a.md)");
});

test("共有の行をそろえる。ほかの行は残し、今ある行は同じ場所で書き換え、ない項目の行は消し、新しい項目は末尾に足す", () => {
  const before = "- [自分](own.md) — 自分の\n- [古い題](../_shared/a.md) — 古い\n- [消えた](../_shared/gone.md) — x\n- [後](later.md) — y\n";
  const { text, removed } = alignIndex(before, [
    { name: "a", title: "題A", description: "要点A" },
    { name: "b", title: "題B", description: "要点B" },
  ]);
  expect(text).toBe("- [自分](own.md) — 自分の\n- [題A](../_shared/a.md) — 要点A\n- [後](later.md) — y\n- [題B](../_shared/b.md) — 要点B\n");
  expect(removed).toEqual(new Map([["gone", 1]]));
  expect(alignIndex(text, [{ name: "a", title: "題A", description: "要点A" }, { name: "b", title: "題B", description: "要点B" }]).text).toBe(text);
});

test("_shared/ に項目を置くと各リポジトリの MEMORY.md に行が並び、delete_shared_memory でファイルと行が消える", async () => {
  await Bun.write(join(root, "den", "MEMORY.md"), "- [自分](own.md) — 自分の\n");
  await mkdir(join(root, "web"), { recursive: true });
  await mkdir(join(root, "_support"), { recursive: true });
  await Bun.write(join(root, "_shared", "short-pr.md"), item("short-pr", "PR は短く", "400 字が目安", "  created_at: 1000\n  from_repo: den\n  from_persona: den-2\n"));
  await Bun.write(join(root, "_shared", "MEMORY.md"), "索引は項目にしない\n");
  await shared.sync();
  expect(await Bun.file(join(root, "den", "MEMORY.md")).text()).toBe("- [自分](own.md) — 自分の\n- [PR は短く](../_shared/short-pr.md) — 400 字が目安\n");
  expect(await Bun.file(join(root, "web", "MEMORY.md")).text()).toBe("- [PR は短く](../_shared/short-pr.md) — 400 字が目安\n");
  // リポジトリでない場所（サポート）には並べない
  expect(await readdir(join(root, "_support"))).toEqual([]);

  const { items } = await shared.list();
  expect(items).toHaveLength(1);
  expect(items[0]).toMatchObject({ name: "short-pr", title: "PR は短く", description: "400 字が目安", type: "feedback", created_at: 1000, from: { repo: "den", persona: "den-2" } });
  expect(typeof items[0]!.updated_at).toBe("number");
  expect(await shared.get("short-pr")).toEqual({ name: "short-pr", title: "PR は短く", description: "400 字が目安", type: "feedback", text: "本文 short-pr\n", bundled: false });

  expect(await shared.delete("short-pr")).toEqual({ name: "short-pr", lines_removed: 2, dropped: null });
  expect(await Bun.file(join(root, "_shared", "short-pr.md")).exists()).toBe(false);
  expect(await Bun.file(join(root, "den", "MEMORY.md")).text()).toBe("- [自分](own.md) — 自分の\n");
  expect(await Bun.file(join(root, "web", "MEMORY.md")).text()).toBe("");
});

test("コアルールの印はフロントマターの metadata の core: true。付け外ししても、ほかの行と本文と MEMORY.md の行は変わらない", async () => {
  await Bun.write(join(root, "den", "MEMORY.md"), "");
  const before = item("a", "題A", "要点A", "  created_at: 1000\n");
  await Bun.write(join(root, "_shared", "a.md"), before);
  await shared.sync();
  const index = await Bun.file(join(root, "den", "MEMORY.md")).text();

  expect(await shared.setCore("a", true)).toEqual({ name: "a", core: true, dropped: null });
  expect(await Bun.file(join(root, "_shared", "a.md")).text()).toBe(before.replace("metadata:\n", "metadata:\n  core: true\n"));
  expect((await shared.list()).items[0]).toMatchObject({ name: "a", core: true, created_at: 1000 });
  // 重ねて付けても 1 行のまま
  await shared.setCore("a", true);
  expect((await Bun.file(join(root, "_shared", "a.md")).text()).match(/core: true/g)).toHaveLength(1);
  // 作り直しても読める
  expect((await new SharedMemory(root).list()).items[0]!.core).toBe(true);
  expect(await Bun.file(join(root, "den", "MEMORY.md")).text()).toBe(index);

  expect(await shared.setCore("a", false)).toEqual({ name: "a", core: false, dropped: null });
  expect(await Bun.file(join(root, "_shared", "a.md")).text()).toBe(before);
  expect((await shared.list()).items[0]!.core).toBe(false);
});

test("withCore は前付けのない内容と metadata のない前付けにも印を付け、外すときは手を付けない", () => {
  expect(withCore("本文\n", true)).toBe("---\nmetadata:\n  core: true\n---\n\n本文\n");
  expect(withCore("本文\n", false)).toBe("本文\n");
  expect(withCore("---\nname: a\n---\n本文\n", true)).toBe("---\nname: a\nmetadata:\n  core: true\n---\n本文\n");
  expect(parseFrontmatter(withCore("---\nname: a\n---\n本文\n", true)).metadata).toEqual({ core: "true" });
});

test("コアルールの項目は write で書き換えず、直しの案（propose）を置いて、承認の番号で入れ替わる", async () => {
  await Bun.write(join(root, "den", "MEMORY.md"), "");
  await shared.write({ name: "a", title: "題A", description: "要点A", type: "feedback", text: "本文A", from_repo: "den" }, 9, 1000);
  await shared.write({ name: "b", title: "題B", description: "要点B", type: "feedback", text: "本文B" }, 9, 1000);
  await shared.setCore("a", true);
  await expect(shared.write({ name: "a", title: "x", description: "", type: "feedback", text: "" }, 9, 2000)).rejects.toMatchObject({ code: "conflict" });
  // コアルールでない項目とない項目には案を出せない
  const ask = async () => 7;
  await expect(shared.propose({ name: "b", title: "x", description: "", type: "feedback", text: "" }, 2000, ask)).rejects.toMatchObject({ code: "conflict" });
  await expect(shared.propose({ name: "z", title: "x", description: "", type: "feedback", text: "" }, 2000, ask)).rejects.toMatchObject({ code: "not_found" });

  const previous: Array<number | null> = [];
  const proposal = { name: "a", title: "題A2", description: "要点A2", type: "feedback", text: "本文A2" };
  expect(await shared.propose(proposal, 3000, async (prev) => (previous.push(prev), 7))).toEqual({ name: "a", question: 7 });
  // 案は項目に数えず、項目はまだ前のまま
  expect((await shared.list()).items.map((row) => row.name).sort()).toEqual(["a", "b"]);
  expect((await shared.get("a")).title).toBe("題A");
  expect(await shared.proposalFor(7)).toBe("a");
  // 出し直すと、前の案の承認の番号を渡す
  expect(await shared.propose({ ...proposal, text: "本文A3" }, 4000, async (prev) => (previous.push(prev), 8))).toEqual({ name: "a", question: 8 });
  expect(previous).toEqual([null, 7]);
  expect(await shared.proposalFor(7)).toBeNull();
  // 違う番号では入れ替えない
  expect(await shared.applyProposal(7, 5000)).toBeNull();
  expect(await shared.applyProposal(8, 5000)).toBe("a");
  const a = (await shared.list()).items.find((row) => row.name === "a")!;
  expect(a).toMatchObject({ title: "題A2", core: true, created_at: 1000, updated_at: 5000, from: { repo: "den", persona: null } });
  expect((await shared.get("a")).text).toBe("本文A3\n");
  expect(await Bun.file(join(root, "_shared", "a.proposed.md")).exists()).toBe(false);
  expect(await Bun.file(join(root, "den", "MEMORY.md")).text()).toContain("- [題A2](../_shared/a.md) — 要点A2\n");

  // 取り下げた案は消え、入れ替わらない
  await shared.propose({ ...proposal, title: "題A4" }, 6000, async () => 9);
  expect(await shared.dropProposal(9)).toBe("a");
  expect(await shared.applyProposal(9, 7000)).toBeNull();
  expect((await shared.get("a")).title).toBe("題A2");
  // 案は承認を登録する前に書く。登録に失敗したら、前の案に戻す（なければ消す）
  const proposed = join(root, "_shared", "a.proposed.md");
  await expect(
    shared.propose(proposal, 7500, async () => {
      expect(await Bun.file(proposed).exists()).toBe(true);
      throw new Error("登録できない");
    }),
  ).rejects.toThrow("登録できない");
  expect(await Bun.file(proposed).exists()).toBe(false);
  await shared.propose(proposal, 8000, async () => 10);
  const kept = await Bun.file(proposed).text();
  await expect(shared.propose({ ...proposal, title: "題A5" }, 8500, async () => Promise.reject(new Error("x")))).rejects.toThrow("x");
  expect(await Bun.file(proposed).text()).toBe(kept);
  // 印を外すと案も消え、承認の番号を返す（付けるときは null）
  expect(await shared.setCore("a", false)).toEqual({ name: "a", core: false, dropped: 10 });
  expect(await Bun.file(proposed).exists()).toBe(false);
  expect(await shared.setCore("a", true)).toEqual({ name: "a", core: true, dropped: null });
  // 項目を消すと案も消え、承認の番号を返す
  await shared.propose(proposal, 9000, async () => 11);
  expect(await shared.delete("a")).toMatchObject({ name: "a", dropped: 11 });
  expect(await Bun.file(proposed).exists()).toBe(false);
  expect(await shared.delete("b")).toMatchObject({ name: "b", dropped: null });
});

test("write は項目をフロントマターごと書き、MEMORY.md に並べる。項目が容量に達していれば新しい項目は conflict、書き換えは通る", async () => {
  await Bun.write(join(root, "den", "MEMORY.md"), "");
  const first = await shared.write({ name: "a", title: "題A", description: "要点A", type: "feedback", text: "本文A", from_repo: "den", from_persona: "den-2" }, 2, 1000);
  expect(first).toEqual({ name: "a", created: true, count: 1, capacity: 2 });
  expect(await shared.get("a")).toEqual({ name: "a", title: "題A", description: "要点A", type: "feedback", text: "本文A\n", bundled: false });
  await shared.write({ name: "b", title: "題B", description: '"引用"', type: "user", text: "本文B" }, 2, 2000);
  expect((await shared.get("b")).description).toBe('"引用"');
  expect(await Bun.file(join(root, "den", "MEMORY.md")).text()).toBe('- [題A](../_shared/a.md) — 要点A\n- [題B](../_shared/b.md) — "引用"\n');
  // 容量に達したので足せない
  await expect(shared.write({ name: "c", title: "題C", description: "", type: "feedback", text: "" }, 2, 3000)).rejects.toMatchObject({ code: "conflict" });
  expect(await Bun.file(join(root, "_shared", "c.md")).exists()).toBe(false);
  // 書き換えは通り、作った時刻と元は残る
  expect(await shared.write({ name: "a", title: "題A2", description: "要点A2", type: "feedback", text: "本文A2" }, 2, 4000)).toEqual({ name: "a", created: false, count: 2, capacity: 2 });
  const a = (await shared.list()).items.find((row) => row.name === "a")!;
  expect(a).toMatchObject({ title: "題A2", created_at: 1000, updated_at: 4000, from: { repo: "den", persona: "den-2" } });
  expect(a.index_chars).toBe([..."- [題A2](../_shared/a.md) — 要点A2"].length);
  // 1 つ消すと足せる
  await shared.delete("b");
  expect((await shared.write({ name: "c", title: "題C", description: "", type: "feedback", text: "" }, 2, 5000)).created).toBe(true);
  // コアルールの項目も容量に数える
  await shared.setCore("c", true);
  await expect(shared.write({ name: "d", title: "題D", description: "", type: "feedback", text: "" }, 2, 6000)).rejects.toMatchObject({ code: "conflict" });
  // 形の違う引数は invalid
  await expect(shared.write({ name: "e", title: "", description: "", type: "feedback", text: "" }, 9, 0)).rejects.toMatchObject({ code: "invalid" });
  await expect(shared.write({ name: "e", title: "x", description: "", type: "project", text: "" }, 9, 0)).rejects.toMatchObject({ code: "invalid" });
  await expect(shared.write({ name: "../e", title: "x", description: "", type: "user", text: "" }, 9, 0)).rejects.toMatchObject({ code: "invalid" });
});

test("コアルールの印を付け外しする項目がなければ not_found、名前の形か core が真偽でなければ invalid", async () => {
  await expect(shared.setCore("nope", true)).rejects.toMatchObject({ code: "not_found" });
  await expect(shared.setCore("../x", true)).rejects.toMatchObject({ code: "invalid" });
  await Bun.write(join(root, "_shared", "a.md"), item("a", "題A", "要点A"));
  await expect(shared.setCore("a", "yes")).rejects.toMatchObject({ code: "invalid" });
});

test("メモリの場所を用意したリポジトリにも並ぶ。MEMORY.md がなく、並べる項目もなければ作らない", async () => {
  await mkdir(join(root, "empty"), { recursive: true });
  await shared.sync();
  expect(await readdir(join(root, "empty"))).toEqual([]);
  await Bun.write(join(root, "_shared", "a.md"), item("a", "題", "要点"));
  // 用意（前の場所からコピーする）が済んでから並べる。コピーしたものは残る
  const result = await shared.prepareDir(join(root, "new"), async () => {
    await Bun.write(join(root, "new", "MEMORY.md"), "- [写した](own.md)\n");
    return { copied: 1 };
  });
  expect(result).toEqual({ copied: 1 });
  expect(await Bun.file(join(root, "new", "MEMORY.md")).text()).toBe("- [写した](own.md)\n- [題](../_shared/a.md) — 要点\n");
});

test("見回りのそろえは、用意している間（場所を作ってからコピーするまで）に MEMORY.md を書かない", async () => {
  await Bun.write(join(root, "_shared", "a.md"), item("a", "題", "要点"));
  let release!: () => void;
  const gate = new Promise<void>((resolve) => (release = resolve));
  const preparing = shared.prepareDir(join(root, "new"), async () => {
    await mkdir(join(root, "new"), { recursive: true });
    await gate;
    // 空ならコピーする
    if ((await readdir(join(root, "new"))).length === 0) await Bun.write(join(root, "new", "MEMORY.md"), "- [写した](own.md)\n");
  });
  const syncing = shared.sync();
  release();
  await Promise.all([preparing, syncing]);
  expect(await Bun.file(join(root, "new", "MEMORY.md")).text()).toBe("- [写した](own.md)\n- [題](../_shared/a.md) — 要点\n");
});

test("den が書く形でない行（字下げ・* の箇条・後ろに別の文）には手を付けない", () => {
  const before = "  - [x](../_shared/a.md) — y\n* [x](../_shared/a.md)\n- [x](../_shared/a.md) と書き足した\n";
  expect(alignIndex(before, []).text).toBe(before);
});

test("ない項目は not_found、名前の形でなければ invalid", async () => {
  await expect(shared.get("nope")).rejects.toMatchObject({ code: "not_found" });
  await expect(shared.delete("nope")).rejects.toMatchObject({ code: "not_found" });
  await expect(shared.get("../den/MEMORY")).rejects.toMatchObject({ code: "invalid" });
  await expect(shared.delete(1)).rejects.toMatchObject({ code: "invalid" });
  await Bun.write(join(root, "_shared", "MEMORY.md"), "索引\n");
  await expect(shared.get("MEMORY")).rejects.toMatchObject({ code: "invalid" });
  await expect(shared.delete("MEMORY")).rejects.toMatchObject({ code: "invalid" });
  expect(await Bun.file(join(root, "_shared", "MEMORY.md")).exists()).toBe(true);
});

test("repos.json から外したリポジトリのメモリを消しても、_shared/ は消さない", async () => {
  await Bun.write(join(root, "_shared", "a.md"), item("a", "題", "要点"));
  await Bun.write(join(root, "gone", "MEMORY.md"), "x\n");
  expect(await pruneMemory(root, new Set())).toEqual(["gone"]);
  expect(await readdir(join(root, "_shared"))).toEqual(["a.md"]);
});

test("同梱ルール: _den/ に置き、MEMORY.md に共有のメモリと同じ形の行で先に並べる。版にない _den/ の md は消し、行も消す", async () => {
  const rules = [
    { name: "den-a", text: "---\ntitle: 規A\ndescription: 場面A\n---\n\n- 本文A\n" },
    { name: "den-b", text: "---\ntitle: 規B\ndescription: 場面B\n---\n\n- 本文B\n" },
  ];
  const withRules = new SharedMemory(root, rules);
  await Bun.write(join(root, "den", "MEMORY.md"), "- [自分](own.md) — 自分の\n- [古い](../_den/den-old.md) — 外れた\n");
  await Bun.write(join(root, "_den", "den-old.md"), "古い版\n");
  await Bun.write(join(root, "_den", "den-a.md"), "書き換えられた\n");
  await Bun.write(join(root, "_shared", "short-pr.md"), item("short-pr", "PR は短く", "400 字が目安"));
  await withRules.sync();
  expect(await Bun.file(join(root, "den", "MEMORY.md")).text()).toBe(
    "- [自分](own.md) — 自分の\n- [規A](../_den/den-a.md) — 場面A\n- [規B](../_den/den-b.md) — 場面B\n- [PR は短く](../_shared/short-pr.md) — 400 字が目安\n",
  );
  expect((await readdir(join(root, "_den"))).sort()).toEqual(["den-a.md", "den-b.md"]);
  expect(await Bun.file(join(root, "_den", "den-a.md")).text()).toBe(rules[0]!.text);
  // 一覧では項目に混ぜず、bundled に同梱の順で
  const { items, bundled } = await withRules.list();
  expect(items.map((one) => one.name)).toEqual(["short-pr"]);
  expect(bundled).toEqual([
    { name: "den-a", title: "規A", description: "場面A", index_chars: [..."- [規A](../_den/den-a.md) — 場面A"].length },
    { name: "den-b", title: "規B", description: "場面B", index_chars: [..."- [規B](../_den/den-b.md) — 場面B"].length },
  ]);
  expect(await withRules.get("den-b")).toEqual({ name: "den-b", title: "規B", description: "場面B", type: null, text: "- 本文B\n", bundled: true });
  // 版から外れると、ファイルも行も消える
  await new SharedMemory(root, [rules[1]!]).sync();
  expect(await readdir(join(root, "_den"))).toEqual(["den-b.md"]);
  expect(await Bun.file(join(root, "den", "MEMORY.md")).text()).not.toContain("den-a");
});

test("同梱ルール: 書き換え・案・削除・コアルールの印は conflict で断り、メモリの容量に数えない", async () => {
  const withRules = new SharedMemory(root, [{ name: "den-a", text: "---\ntitle: 規A\ndescription: 場面A\n---\n\n- 本文A\n" }]);
  const input = { name: "den-a", title: "x", description: "y", type: "feedback", text: "z" };
  await expect(withRules.write(input, 9, 1000)).rejects.toMatchObject({ code: "conflict" });
  await expect(withRules.propose(input, 1000, async () => 1)).rejects.toMatchObject({ code: "conflict" });
  await expect(withRules.delete("den-a")).rejects.toMatchObject({ code: "conflict" });
  await expect(withRules.setCore("den-a", true)).rejects.toMatchObject({ code: "conflict" });
  expect(await Bun.file(join(root, "_shared", "den-a.md")).exists()).toBe(false);
  // 容量 1 でも、同梱ルールのほかに 1 項目を足せる
  expect(await withRules.write({ ...input, name: "a" }, 1, 1000)).toEqual({ name: "a", created: true, count: 1, capacity: 1 });
});

test("同梱ルール: サポートのメモリの場所には、起動するとき（prepareDir）に並べる", async () => {
  const withRules = new SharedMemory(root, [{ name: "den-a", text: "---\ntitle: 規A\ndescription: 場面A\n---\n\n- 本文A\n" }]);
  const dir = join(root, "_support");
  await withRules.prepareDir(dir, () => mkdir(dir, { recursive: true }));
  expect(await Bun.file(join(dir, "MEMORY.md")).text()).toBe("- [規A](../_den/den-a.md) — 場面A\n");
});

test("同梱ルール: _den/ に置けなくても、共有のメモリを書いた後のそろえは続ける", async () => {
  const withRules = new SharedMemory(root, [{ name: "den-a", text: "---\ntitle: 規A\ndescription: 場面A\n---\n\n- 本文A\n" }]);
  await Bun.write(join(root, "den", "MEMORY.md"), "");
  // _den のところにファイルがあって、ディレクトリを作れない
  await Bun.write(join(root, "_den"), "x\n");
  const input = { name: "a", title: "題A", description: "要点A", type: "feedback", text: "本文A" };
  expect(await withRules.write(input, 9, 1000)).toEqual({ name: "a", created: true, count: 1, capacity: 9 });
  expect(await Bun.file(join(root, "den", "MEMORY.md")).text()).toContain("- [題A](../_shared/a.md) — 要点A");
  expect(await withRules.delete("a")).toMatchObject({ name: "a", lines_removed: 1 });
  // 起動するとき（prepareDir）も、行はそろえる
  await Bun.write(join(root, "_shared", "b.md"), item("b", "題B", "要点B"));
  const dir = join(root, "_support");
  await withRules.prepareDir(dir, () => mkdir(dir, { recursive: true }));
  expect(await Bun.file(join(dir, "MEMORY.md")).text()).toBe("- [規A](../_den/den-a.md) — 場面A\n- [題B](../_shared/b.md) — 要点B\n");
});
