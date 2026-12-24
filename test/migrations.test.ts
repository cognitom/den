// den のマイグレーション（src/maintenance/migrations.ts）。起動時の動きと、migrations/ の手順の置き方。
import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdir, mkdtemp, readdir, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Database } from "bun:sqlite";
import { Events } from "../src/state/events.ts";
import { Findings } from "../src/state/findings.ts";
import { BUNDLED } from "../src/maintenance/migrations-bundled.ts";
import { BUNDLED_FILE, bundledSource, MIGRATIONS_DIR, migrationIds } from "../src/maintenance/migrations-pick.ts";
import { Questions, USER_WITHDRAWN_REASON } from "../src/state/questions.ts";
import { currentLogFilter } from "../src/filter/log-filter.ts";
import { Pushes } from "../src/state/push.ts";
import { readOffList } from "../src/filter/rules-cli.ts";
import { BUNDLE_SIZE, haltRequest, haltUrl, type Migration, type MigrationRecord, migrate, MIGRATION_ID, pickBundle, recordFile } from "../src/maintenance/migrations.ts";

let stateDir: string;
let logs: string[];
let ran: string[];
beforeEach(async () => {
  stateDir = await mkdtemp(join(tmpdir(), "den-migrations-"));
  logs = [];
  ran = [];
});
afterEach(() => rm(stateDir, { recursive: true, force: true }));

const context = () => ({ stateDir, configDir: join(stateDir, "config"), home: stateDir, log: (line: string) => logs.push(line) });
/** 走らせたら ran に名前を残す手順。fail を渡せば投げる。 */
const step = (id: string, fail?: Error): Migration => ({
  id,
  run: () => {
    ran.push(id);
    if (fail) throw fail;
  },
});
const steps = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => step(`${String(from + i).padStart(4, "0")}-step`));
const record = async (): Promise<MigrationRecord> => JSON.parse(await Bun.file(recordFile(stateDir)).text());
const writeRecord = (runs: MigrationRecord["runs"]) => writeFile(recordFile(stateDir), JSON.stringify({ runs }));
const touchDb = () => writeFile(join(stateDir, "den.db"), "");
let clock = 1_800_000_000_000;
const run = (migrations: Migration[]) => migrate({ migrations, context: context(), now: () => clock++ });

test("状態が空（新しく入れた）なら走らせず、同梱した手順をすべて済みとして記録する", async () => {
  expect(await run(steps(3, 5))).toBeNull();
  expect(ran).toEqual([]);
  expect((await record()).runs.map(({ id, result }) => ({ id, result }))).toEqual([
    { id: "0003-step", result: "skipped" },
    { id: "0004-step", result: "skipped" },
    { id: "0005-step", result: "skipped" },
  ]);
  // 次の起動では、済みとした手順を走らせない
  await touchDb();
  expect(await run(steps(3, 5))).toBeNull();
  expect(ran).toEqual([]);
});

test("den.db があって記録がなければ、同梱した手順をすべて古い順に走らせて記録する", async () => {
  await touchDb();
  expect(await run(steps(1, 3))).toBeNull();
  expect(ran).toEqual(["0001-step", "0002-step", "0003-step"]);
  expect((await record()).runs.map(({ id, result }) => ({ id, result }))).toEqual([
    { id: "0001-step", result: "ok" },
    { id: "0002-step", result: "ok" },
    { id: "0003-step", result: "ok" },
  ]);
});

test("den.db があって記録がなく、同梱の最初が 0001 でなければ、済みを 0 として古すぎるで止まる（記録が JSON として読めないときも）", async () => {
  await touchDb();
  expect(await run(steps(11, 13))).toEqual({ kind: "too_old", done: 0, first: 11, last: 13 });
  await writeFile(recordFile(stateDir), "{");
  expect(await run(steps(11, 13))).toEqual({ kind: "too_old", done: 0, first: 11, last: 13 });
  expect(ran).toEqual([]);
});

test("新しく入れたとみなすのは、den.db も personas.json もなく、設定のディレクトリがないか .git・.gitignore・den.env だけのとき", async () => {
  const config = join(stateDir, "config");
  // den init の後（.git と den.env だけ）は新しい
  await mkdir(join(config, ".git"), { recursive: true });
  await writeFile(join(config, "den.env"), "");
  expect(await run(steps(11, 12))).toBeNull();
  expect(ran).toEqual([]);
  // バックアップから戻した設定（repos.json がある）は新しくない
  await rm(recordFile(stateDir));
  await writeFile(join(config, "repos.json"), "[]");
  expect(await run(steps(1, 2))).toBeNull();
  expect(ran).toEqual(["0001-step", "0002-step"]);
  // den init --sync で戻した人格の記録（状態の personas.json）があるときも新しくない
  ran = [];
  await rm(recordFile(stateDir));
  await rm(join(config, "repos.json"));
  await writeFile(join(stateDir, "personas.json"), "[]");
  expect(await run(steps(1, 2))).toBeNull();
  expect(ran).toEqual(["0001-step", "0002-step"]);
});

test("手順が上限の時間で終わらなければ、失敗として止まる", async () => {
  await touchDb();
  const slow: Migration = { id: "0001-slow", run: () => new Promise(() => {}) };
  const halt = await migrate({ migrations: [slow, step("0002-step")], context: context(), now: () => clock++, timeoutMs: 50 });
  expect(halt).toEqual({ kind: "failed", id: "0001-slow", reason: "0 秒で終わりませんでした" });
  expect(ran).toEqual([]);
  expect((await record()).runs.at(-1)).toMatchObject({ id: "0001-slow", result: "failed" });
});

test("マイグレーションの仕組みそのものの失敗（記録を読めない、den.db を確かめられない、状態のディレクトリを作れない）は broken で止まる", async () => {
  // 記録がディレクトリで読めない
  await mkdir(recordFile(stateDir));
  expect(await run(steps(1, 1))).toMatchObject({ kind: "broken" });
  await rm(recordFile(stateDir), { recursive: true });
  // den.db が自分を指すリンクで、ない（ENOENT）ほかの理由で確かめられない
  await symlink(join(stateDir, "den.db"), join(stateDir, "den.db"));
  expect(await run(steps(1, 1))).toMatchObject({ kind: "broken" });
  // 状態のディレクトリの場所がファイル
  const file = join(stateDir, "file");
  await writeFile(file, "");
  expect(await migrate({ migrations: steps(1, 1), context: { ...context(), stateDir: join(file, "state") } })).toMatchObject({ kind: "broken" });
  expect(ran).toEqual([]);
});

test("den.db があって記録がなく、同梱した手順もなければ、空の記録を書く（次からは記録のある den として読む）", async () => {
  await touchDb();
  expect(await run([])).toBeNull();
  expect(await record()).toEqual({ runs: [] });
});

test("未適用の手順だけを古い順に走らせ、記録に足す", async () => {
  await touchDb();
  await writeRecord([{ id: "0001-step", at: 1, result: "ok" }, { id: "0002-step", at: 2, result: "skipped" }]);
  expect(await run(steps(1, 4))).toBeNull();
  expect(ran).toEqual(["0003-step", "0004-step"]);
  expect((await record()).runs.map((r) => `${r.id}:${r.result}`)).toEqual(["0001-step:ok", "0002-step:skipped", "0003-step:ok", "0004-step:ok"]);
});

test("手順が失敗したら、そこで止めて理由（例外の頭）を記録し、後の手順は走らせない。次の起動では失敗した手順から走らせ直す", async () => {
  await touchDb();
  await writeRecord([{ id: "0001-step", at: 1, result: "ok" }]);
  const failing = [step("0001-step"), step("0002-columns", new Error("no such column: agent\n    at foo (bar.ts:1:1)")), step("0003-step")];
  expect(await run(failing)).toEqual({ kind: "failed", id: "0002-columns", reason: "no such column: agent" });
  expect(ran).toEqual(["0002-columns"]);
  const last = (await record()).runs.at(-1);
  expect(last).toMatchObject({ id: "0002-columns", result: "failed", reason: "no such column: agent" });
  // 直したら（同じ手順が通るようになったら）、失敗した手順から走らせる
  ran = [];
  expect(await run([step("0001-step"), step("0002-columns"), step("0003-step")])).toBeNull();
  expect(ran).toEqual(["0002-columns", "0003-step"]);
});

test("記録が同梱の範囲より古ければ、何も走らせずに止まる", async () => {
  await touchDb();
  await writeRecord([{ id: "0003-step", at: 1, result: "ok" }]);
  expect(await run(steps(11, 20))).toEqual({ kind: "too_old", done: 3, first: 11, last: 20 });
  expect(ran).toEqual([]);
  // 記録は変えない
  expect((await record()).runs).toHaveLength(1);
  // 足りない手順を手で済ませて記録に足せば、残りを走らせる
  await writeRecord([4, 5, 6, 7, 8, 9, 10].map((n) => ({ id: `${String(n).padStart(4, "0")}-step`, at: n, result: "ok" as const })));
  expect(await run(steps(11, 12))).toBeNull();
  expect(ran).toEqual(["0011-step", "0012-step"]);
});

test("記録が JSON として読めなければ、記録がないものとして読む（den.db があれば同梱した手順をすべて走らせる）", async () => {
  await touchDb();
  await writeFile(recordFile(stateDir), "{");
  expect(await run(steps(1, 2))).toBeNull();
  expect(ran).toEqual(["0001-step", "0002-step"]);
  expect(logs.some((line) => line.includes("記録がないものとして読みます"))).toBe(true);
});

test("プロンプト。失敗したときは手順書の URL、古すぎるときは migrations/ の一覧の URL と足りない番号、仕組みの失敗は README の URL", () => {
  expect(haltRequest({ kind: "broken", reason: "EACCES" })).toBe(
    "den のマイグレーションを進められませんでした（理由: EACCES）。https://github.com/cognitom/den/blob/main/migrations/README.md に従って直してください。",
  );
  for (const halt of [{ kind: "failed", id: "0001-x", reason: "r" }, { kind: "too_old", done: 1, first: 5, last: 6 }, { kind: "broken", reason: "r" }] as const) {
    expect(haltRequest(halt)).toContain(`${haltUrl(halt)} `);
  }
  expect(haltRequest({ kind: "failed", id: "0003-subagent-columns", reason: "no such column: agent" })).toBe(
    "den のマイグレーションが 0003-subagent-columns で止まりました（理由: no such column: agent）。https://github.com/cognitom/den/blob/main/migrations/0003-subagent-columns.md の手順書に従って直してください。",
  );
  expect(haltRequest({ kind: "too_old", done: 3, first: 11, last: 20 })).toBe(
    "den のマイグレーションが止まりました。済んだ手順が 0003 までで、この den には 0011〜0020 の手順しかありません。https://github.com/cognitom/den/tree/main/migrations の 0004〜0010 の手順書に順に従って直してください。",
  );
});

test("同梱するのは直近の 10 本（番号の順）", () => {
  const ids = Array.from({ length: 13 }, (_, i) => `${String(13 - i).padStart(4, "0")}-x`);
  expect(BUNDLE_SIZE).toBe(10);
  expect(pickBundle(ids)).toEqual(Array.from({ length: 10 }, (_, i) => `${String(i + 4).padStart(4, "0")}-x`));
  expect(pickBundle(["0001-x", "README", "x-0002"])).toEqual(["0001-x"]);
});

test("migrations/ の手順は、名前の形が合い、番号が 1 から飛ばずに続き、スクリプトと手順書の組で置いてある", async () => {
  const names = await readdir(MIGRATIONS_DIR);
  const scripts = names.filter((name) => name.endsWith(".ts")).map((name) => name.slice(0, -3)).sort();
  const docs = names.filter((name) => name.endsWith(".md") && name !== "README.md").map((name) => name.slice(0, -3)).sort();
  expect(docs).toEqual(scripts);
  for (const id of scripts) expect(id).toMatch(MIGRATION_ID);
  expect(scripts.map((id) => Number(id.slice(0, 4)))).toEqual(scripts.map((_, i) => i + 1));
  expect(names.filter((name) => !name.endsWith(".ts") && !name.endsWith(".md"))).toEqual([]);
});

test("src/maintenance/migrations-bundled.ts は、migrations/ の直近の 10 本を読み込む今の形（bun src/maintenance/migrations-pick.ts で書き直す）", async () => {
  const ids = await migrationIds();
  expect(await Bun.file(BUNDLED_FILE).text()).toBe(bundledSource(ids));
  expect(BUNDLED.map((m) => m.id)).toEqual(pickBundle(ids));
  for (const migration of BUNDLED) expect(typeof migration.run).toBe("function");
});

test("0001-subagent-columns: サブエージェントの 3 列のない events の den.db（前の main の形）で起動すると、列と索引を足して ok を残す。走らせ直しても同じ", async () => {
  const file = join(stateDir, "den.db");
  // 今の形の den.db から、サブエージェントの列と索引を外して前の形にする
  new Events(file).close();
  const old = new Database(file);
  old.exec("DROP INDEX events_returned");
  for (const column of ["agent", "agent_name", "agent_description"]) old.exec(`ALTER TABLE events DROP COLUMN ${column}`);
  old.exec("INSERT INTO events (persona, at, kind, text, tags) VALUES ('a', 1, 'den', '前からある出来事', '[]')");
  old.close();
  // den serve の起動と同じく、同梱した手順でマイグレーションを実行する
  expect(await migrate({ migrations: BUNDLED, context: context(), now: () => clock++ })).toBeNull();
  expect((await record()).runs.map(({ id, result }) => ({ id, result }))).toContainEqual({ id: "0001-subagent-columns", result: "ok" });
  const columns = () => {
    const db = new Database(file);
    try {
      return {
        columns: (db.query("SELECT name FROM pragma_table_info('events') WHERE name IN ('agent', 'agent_name', 'agent_description') ORDER BY name").all() as Array<{ name: string }>).map((row) => row.name),
        index: db.query("SELECT 1 FROM sqlite_master WHERE type = 'index' AND name = 'events_returned'").get() !== null,
        kept: (db.query("SELECT text FROM events").all() as Array<{ text: string }>).map((row) => row.text),
      };
    } finally {
      db.close();
    }
  };
  expect(columns()).toEqual({ columns: ["agent", "agent_description", "agent_name"], index: true, kept: ["前からある出来事"] });
  // 走らせ直しても同じ（ある列と索引は足さない）
  await BUNDLED.find((m) => m.id === "0001-subagent-columns")!.run(context());
  expect(columns()).toEqual({ columns: ["agent", "agent_description", "agent_name"], index: true, kept: ["前からある出来事"] });
  // 移した den.db にサブエージェントの記録を書ける
  const events = new Events(file);
  events.add("a", { at: 2, kind: "tool", text: "サブエージェントが返した", tags: ["claude"], agent: "x", agent_name: "Explore", body: "結果" });
  expect(events.pendingReturns(10).map((row) => row.agent_name)).toEqual(["Explore"]);
  events.close();
});

test("0001-subagent-columns: den.db か events がなければ何もしない（den が今の形で作る）", async () => {
  const run0001 = BUNDLED.find((m) => m.id === "0001-subagent-columns")!.run;
  await run0001(context());
  expect(await Bun.file(join(stateDir, "den.db")).exists()).toBe(false);
  await touchDb();
  await run0001(context());
  const db = new Database(join(stateDir, "den.db"));
  expect(db.query("SELECT name FROM sqlite_master").all()).toEqual([]);
  db.close();
});

test("0005-part-columns: 範囲の 2 列のない events の den.db（前の main の形）で起動すると、列を足して ok を残す。走らせ直しても同じ。den.db がなければ何もしない", async () => {
  const run0005 = BUNDLED.find((m) => m.id === "0005-part-columns")!.run;
  await run0005(context());
  expect(await Bun.file(join(stateDir, "den.db")).exists()).toBe(false);
  const file = join(stateDir, "den.db");
  new Events(file).close();
  const old = new Database(file);
  for (const column of ["part_from", "part_to"]) old.exec(`ALTER TABLE events DROP COLUMN ${column}`);
  old.exec("INSERT INTO events (persona, at, kind, text, tags) VALUES ('a', 1, 'den', '前からある出来事', '[]')");
  old.close();
  expect(await migrate({ migrations: BUNDLED, context: context(), now: () => clock++ })).toBeNull();
  expect((await record()).runs.map(({ id, result }) => ({ id, result }))).toContainEqual({ id: "0005-part-columns", result: "ok" });
  const columns = () => {
    const db = new Database(file);
    try {
      return {
        columns: (db.query("SELECT name FROM pragma_table_info('events') WHERE name IN ('part_from', 'part_to') ORDER BY name").all() as Array<{ name: string }>).map((row) => row.name),
        kept: (db.query("SELECT text FROM events").all() as Array<{ text: string }>).map((row) => row.text),
      };
    } finally {
      db.close();
    }
  };
  expect(columns()).toEqual({ columns: ["part_from", "part_to"], kept: ["前からある出来事"] });
  await run0005(context());
  expect(columns()).toEqual({ columns: ["part_from", "part_to"], kept: ["前からある出来事"] });
  // 移した den.db に範囲を持つ記録を書ける
  const events = new Events(file);
  events.add("a", { at: 2, kind: "command", text: "docker ps を実行", tags: ["docker"], command: "x; docker ps", part_from: 3, part_to: 12 });
  expect(events.list("a").map((row) => [row.part_from, row.part_to])).toContainEqual([3, 12]);
  events.close();
});

test("0006-question-kind: kind のない persona_questions の den.db（前の main の形）で起動すると、列を足して前からある行を質問にする。走らせ直しても同じ。den.db がなければ何もしない", async () => {
  const run0006 = BUNDLED.find((m) => m.id === "0006-question-kind")!.run;
  await run0006(context());
  expect(await Bun.file(join(stateDir, "den.db")).exists()).toBe(false);
  const file = join(stateDir, "den.db");
  const old = new Database(file, { strict: true });
  new Questions(old).ask("a", "前からある質問", ["x"], null, 1);
  old.exec("ALTER TABLE persona_questions DROP COLUMN kind");
  old.close();
  expect(await migrate({ migrations: BUNDLED, context: context(), now: () => clock++ })).toBeNull();
  expect((await record()).runs.map(({ id, result }) => ({ id, result }))).toContainEqual({ id: "0006-question-kind", result: "ok" });
  const kinds = () => {
    const db = new Database(file);
    try {
      return db.query("SELECT text, kind FROM persona_questions").all();
    } finally {
      db.close();
    }
  };
  expect(kinds()).toEqual([{ text: "前からある質問", kind: "question" }]);
  await run0006(context());
  expect(kinds()).toEqual([{ text: "前からある質問", kind: "question" }]);
  // 移した den.db に連絡を登録できる
  const db = new Database(file, { strict: true });
  expect(new Questions(db).ask("a", "見てください", [], null, 2, "notice").kind).toBe("notice");
  db.close();
});

test("0007-finding-pre-existing: pre_existing のない review_findings の den.db（前の main の形）で起動すると、列を足して前からある行を前からある不具合でないにする。走らせ直しても同じ。den.db がなければ何もしない", async () => {
  const run0007 = BUNDLED.find((m) => m.id === "0007-finding-pre-existing")!.run;
  await run0007(context());
  expect(await Bun.file(join(stateDir, "den.db")).exists()).toBe(false);
  const file = join(stateDir, "den.db");
  const old = new Database(file, { strict: true });
  new Findings(old).record("o/a", 9, null, 10, [{ source: "skill", source_name: null, summary: "前からある指摘", scene: null, pre_existing: false }], 1);
  old.exec("ALTER TABLE review_findings DROP COLUMN pre_existing");
  old.close();
  expect(await migrate({ migrations: BUNDLED, context: context(), now: () => clock++ })).toBeNull();
  expect((await record()).runs.map(({ id, result }) => ({ id, result }))).toContainEqual({ id: "0007-finding-pre-existing", result: "ok" });
  const rows = () => {
    const db = new Database(file);
    try {
      return db.query("SELECT summary, pre_existing FROM review_findings").all();
    } finally {
      db.close();
    }
  };
  expect(rows()).toEqual([{ summary: "前からある指摘", pre_existing: 0 }]);
  await run0007(context());
  expect(rows()).toEqual([{ summary: "前からある指摘", pre_existing: 0 }]);
  // 移した den.db で、前からある行は前からある不具合でない指摘として読め、新しい指摘に印を付けられる
  const db = new Database(file, { strict: true });
  const findings = new Findings(db);
  expect(findings.pullStates("o/a", 10)).toEqual([{ ref: "#10-a", state: "open", pre_existing: false }]);
  findings.record("o/a", 9, null, 10, [{ source: "skill", source_name: null, summary: "印", scene: null, pre_existing: true }], 2);
  expect(findings.pullStates("o/a", 10).map((row) => row.pre_existing)).toEqual([false, true]);
  db.close();
});

test("0008-round-recorder: recorded_by・recorded_at のない review_rounds の den.db（前の main の形）で起動すると、列を足して前からある回を記録した人格の分からない回にする。走らせ直しても同じ。den.db がなければ何もしない", async () => {
  const run0008 = BUNDLED.find((m) => m.id === "0008-round-recorder")!.run;
  await run0008(context());
  expect(await Bun.file(join(stateDir, "den.db")).exists()).toBe(false);
  const file = join(stateDir, "den.db");
  const old = new Database(file, { strict: true });
  new Findings(old).record("o/a", 9, null, 10, [{ source: "skill", source_name: null, summary: "前からある回", scene: null, pre_existing: false }], 1);
  old.exec("ALTER TABLE review_rounds DROP COLUMN recorded_by");
  old.exec("ALTER TABLE review_rounds DROP COLUMN recorded_at");
  old.close();
  expect(await migrate({ migrations: BUNDLED, context: context(), now: () => clock++ })).toBeNull();
  expect((await record()).runs.map(({ id, result }) => ({ id, result }))).toContainEqual({ id: "0008-round-recorder", result: "ok" });
  const rows = () => {
    const db = new Database(file);
    try {
      return db.query("SELECT round, recorded_by, recorded_at FROM review_rounds").all();
    } finally {
      db.close();
    }
  };
  expect(rows()).toEqual([{ round: 1, recorded_by: null, recorded_at: null }]);
  await run0008(context());
  expect(rows()).toEqual([{ round: 1, recorded_by: null, recorded_at: null }]);
  // 移した den.db で、前からある回は引数を引かずに読め、新しい回には記録した人格を付けて引数を引ける
  const db = new Database(file, { strict: true });
  const findings = new Findings(db);
  const windows: unknown[] = [];
  const args = () => findings.list("o/a", 9, null, (window) => (windows.push(window), "high 10")).map((round) => round.skill_args);
  expect(args()).toEqual([null]);
  findings.record("o/a", 9, null, 10, [], 3);
  expect(findings.noteRecorder("o/a", 9, 2, "a", 3)).toBe(true);
  expect(args()).toEqual([null, "high 10"]);
  expect(windows).toEqual([{ pr: 10, persona: "a", after: null, until: 3 }]);
  db.close();
});

test("0009-finding-source-url: source_url のない review_findings の den.db（前の main の形）で起動すると、列を足して前からある行を元の URL のない指摘にする。走らせ直しても同じ。den.db がなければ何もしない", async () => {
  const run0009 = BUNDLED.find((m) => m.id === "0009-finding-source-url")!.run;
  await run0009(context());
  expect(await Bun.file(join(stateDir, "den.db")).exists()).toBe(false);
  const file = join(stateDir, "den.db");
  const old = new Database(file, { strict: true });
  new Findings(old).record("o/a", 9, null, 10, [{ source: "skill", source_name: null, summary: "前からある指摘", scene: null, pre_existing: false }], 1);
  old.exec("DROP INDEX review_findings_source_url");
  old.exec("ALTER TABLE review_findings DROP COLUMN source_url");
  old.close();
  expect(await migrate({ migrations: BUNDLED, context: context(), now: () => clock++ })).toBeNull();
  expect((await record()).runs.map(({ id, result }) => ({ id, result }))).toContainEqual({ id: "0009-finding-source-url", result: "ok" });
  const rows = () => {
    const db = new Database(file);
    try {
      return db.query("SELECT summary, source_url FROM review_findings").all();
    } finally {
      db.close();
    }
  };
  expect(rows()).toEqual([{ summary: "前からある指摘", source_url: null }]);
  await run0009(context());
  expect(rows()).toEqual([{ summary: "前からある指摘", source_url: null }]);
  // 移した den.db で、GitHub のレビューを取り込め、同じものは 2 度取り込まない
  const db = new Database(file, { strict: true });
  const findings = new Findings(db);
  const item = { url: "https://github.com/o/a/pull/10#discussion_r1", account: "alice", summary: "取り込む", scene: null };
  expect(findings.importGithub("o/a", 9, 10, [item], [], 2)?.findings.map((finding) => finding.ref)).toEqual(["#10-b"]);
  expect(findings.importGithub("o/a", 9, 10, [item], [], 3)).toBeNull();
  db.close();
});

test("0010-push-account: 連絡をオンにしている購読にアカウントを足し、今の den でサインインの期限を送る。連絡をオフにしている購読と、アカウントのある購読は替えない。走らせ直しても同じ。den.db がなければ何もしない", async () => {
  const run0010 = BUNDLED.find((m) => m.id === "0010-push-account")!.run;
  await run0010(context());
  expect(await Bun.file(join(stateDir, "den.db")).exists()).toBe(false);
  const file = join(stateDir, "den.db");
  // 前の main の den の形: 種類にアカウントがない
  const old = new Database(file, { strict: true });
  new Pushes(old);
  const insert = old.query("INSERT INTO push_subscriptions (endpoint, p256dh, auth, kinds, created_at, updated_at) VALUES ($endpoint, 'p', 'a', $kinds, 1, 1)");
  const before: Array<[string, string]> = [
    ["https://push.example/all", '["question","approval","notice"]'],
    ["https://push.example/notice", '["notice"]'],
    ["https://push.example/off", '["question","approval"]'],
    ["https://push.example/new", '["question","account"]'],
  ];
  for (const [endpoint, kinds] of before) insert.run({ endpoint, kinds });
  old.close();
  expect(await migrate({ migrations: BUNDLED, context: context(), now: () => clock++ })).toBeNull();
  expect((await record()).runs.map(({ id, result }) => ({ id, result }))).toContainEqual({ id: "0010-push-account", result: "ok" });
  const rows = () => {
    const db = new Database(file, { strict: true });
    try {
      return (db.query("SELECT endpoint, kinds FROM push_subscriptions ORDER BY endpoint").all() as Array<{ endpoint: string; kinds: string }>).map((row) => [row.endpoint, row.kinds]);
    } finally {
      db.close();
    }
  };
  const want = [
    ["https://push.example/all", '["question","approval","notice","account"]'],
    ["https://push.example/new", '["question","account"]'],
    ["https://push.example/notice", '["notice","account"]'],
    ["https://push.example/off", '["question","approval"]'],
  ];
  expect(rows()).toEqual(want);
  await run0010(context());
  expect(rows()).toEqual(want);
  // 移した den.db で、アカウントの通知を送る宛先に、連絡をオンにしていた購読が入る
  const db = new Database(file, { strict: true });
  expect(new Pushes(db).kindsOf("https://push.example/notice")).toEqual(["notice", "account"]);
  db.close();
});

test("0002-question-delivered: 前の den が残した取り下げの行（delivered_at が null）を updated_at で届けたことにし、コンソールから届け直さない。ほかの行は替えない。走らせ直しても同じ", async () => {
  const file = join(stateDir, "den.db");
  // 前の main の den の形: 人格が取り下げた行（理由がたまたま「利用者が取り下げた」も）とおいとまの取り下げは delivered_at が null
  const old = new Database(file, { strict: true });
  const questions = new Questions(old);
  questions.ask("a", "人格が取り下げた", [], null, 1);
  questions.ask("a", "理由がたまたま同じ", [], null, 1);
  questions.ask("a", "盤で答えて届けていない", ["x"], null, 1);
  questions.ask("a", "待っている", [], null, 1);
  questions.withdraw(1, "a", "要らない", 10);
  questions.withdraw(2, "a", USER_WITHDRAWN_REASON, 20);
  questions.answer(3, null, 1, null, false, 30);
  old.exec("UPDATE persona_questions SET delivered_at = NULL WHERE state = 'withdrawn'");
  expect(questions.undelivered().map((q) => q.id)).toEqual(["#q1", "#q2", "#q3"]);
  old.close();
  expect(await migrate({ migrations: BUNDLED, context: context(), now: () => clock++ })).toBeNull();
  expect((await record()).runs.map(({ id, result }) => ({ id, result }))).toContainEqual({ id: "0002-question-delivered", result: "ok" });
  const rows = () => {
    const db = new Database(file, { strict: true });
    try {
      return db.query("SELECT num, state, delivered_at FROM persona_questions ORDER BY num").all();
    } finally {
      db.close();
    }
  };
  const want = [
    { num: 1, state: "withdrawn", delivered_at: 10 },
    { num: 2, state: "withdrawn", delivered_at: 20 },
    { num: 3, state: "answered", delivered_at: null },
    { num: 4, state: "waiting", delivered_at: null },
  ];
  expect(rows()).toEqual(want);
  await BUNDLED.find((m) => m.id === "0002-question-delivered")!.run(context());
  expect(rows()).toEqual(want);
  // コンソールから届けるのは、届けていないコンソールの答えだけ
  const db = new Database(file, { strict: true });
  expect(new Questions(db).undelivered().map((q) => q.id)).toEqual(["#q3"]);
  db.close();
});

test("0003-digest-kinds: talk_digests の日本語の act・doer を英単語に移す。英単語の値と null は替えない。走らせ直しても同じ", async () => {
  const file = join(stateDir, "den.db");
  new Events(file).close();
  const old = new Database(file, { strict: true });
  const insert = old.query("INSERT INTO talk_digests (seq, digest, act, doer) VALUES ($seq, 'x', $act, $doer)");
  const before: Array<[string | null, string | null]> = [
    ["依頼", "相手"], ["報告", "自分"], ["質問", "相手"], ["返事", "なし"], ["知らせ", "なし"], ["相談", "両方"], ["report", "self"], [null, null],
  ];
  before.forEach(([act, doer], i) => insert.run({ seq: i + 1, act, doer }));
  old.close();
  expect(await migrate({ migrations: BUNDLED, context: context(), now: () => clock++ })).toBeNull();
  expect((await record()).runs.map(({ id, result }) => ({ id, result }))).toContainEqual({ id: "0003-digest-kinds", result: "ok" });
  const rows = () => {
    const db = new Database(file, { strict: true });
    try {
      return (db.query("SELECT act, doer FROM talk_digests ORDER BY seq").all() as Array<{ act: string | null; doer: string | null }>).map((row) => [row.act, row.doer]);
    } finally {
      db.close();
    }
  };
  const want = [
    ["request", "peer"], ["report", "self"], ["question", "peer"], ["reply", "none"], ["notice", "none"], ["consult", "both"], ["report", "self"], [null, null],
  ];
  expect(rows()).toEqual(want);
  await BUNDLED.find((m) => m.id === "0003-digest-kinds")!.run(context());
  expect(rows()).toEqual(want);
});

test("0003-digest-kinds: den.db か talk_digests がなければ何もしない（den が今の形で作る）", async () => {
  const run0003 = BUNDLED.find((m) => m.id === "0003-digest-kinds")!.run;
  await run0003(context());
  expect(await Bun.file(join(stateDir, "den.db")).exists()).toBe(false);
  await touchDb();
  await run0003(context());
  const db = new Database(join(stateDir, "den.db"));
  expect(db.query("SELECT name FROM sqlite_master").all()).toEqual([]);
  db.close();
});

test("0004-switch-files: 前の 3 つのファイルを新しい名前と形に移し、オン・オフは前と同じ。前のファイルは消す。走らせ直しても同じ", async () => {
  const config = context().configDir;
  await touchDb();
  await mkdir(join(config, "memory", "_shared"), { recursive: true });
  await writeFile(join(config, "filter.off"), "# うるさいので切る\n:elevate\ndocker  # 手で\n\n");
  await writeFile(join(config, "memory", "_shared", "shared.off"), "a\n");
  await writeFile(join(config, "memory", "_shared", "a.md"), "---\nname: a\n---\n");
  await writeFile(join(config, "memory", "_shared", "b.md"), "---\nname: b\n---\n");
  await writeFile(join(config, "log.filter"), "on Read\noff Edit\n");
  expect(await migrate({ migrations: BUNDLED, context: context(), now: () => clock++ })).toBeNull();
  expect((await record()).runs.map(({ id, result }) => ({ id, result }))).toContainEqual({ id: "0004-switch-files", result: "ok" });
  const check = async () => {
    expect(await Bun.file(join(config, "command.switch")).text()).toBe("# うるさいので切る\noff elevate\noff docker # 手で\n\n");
    expect(await Bun.file(join(config, "memory.switch")).text()).toBe("off a\n");
    expect(await Bun.file(join(config, "log.switch")).text()).toBe("on Read\noff Edit\n");
    for (const old of ["filter.off", "memory/_shared/shared.off", "log.filter"]) expect(await Bun.file(join(config, old)).exists()).toBe(false);
    // 今の den が読むオン・オフが前と同じ
    expect((await readOffList(config))?.ids).toEqual(["elevate", "docker"]);
    expect([...currentLogFilter(config)]).toEqual([["Read", "on"], ["Edit", "off"]]);
  };
  await check();
  await BUNDLED.find((m) => m.id === "0004-switch-files")!.run(context());
  await check();
});

test("0004-switch-files: 新しいファイルが既にあれば、新しい方を残して前のファイルを消す", async () => {
  const config = context().configDir;
  await mkdir(config, { recursive: true });
  await writeFile(join(config, "filter.off"), "elevate\n");
  await writeFile(join(config, "command.switch"), "off docker\n");
  await BUNDLED.find((m) => m.id === "0004-switch-files")!.run(context());
  expect(await Bun.file(join(config, "command.switch")).text()).toBe("off docker\n");
  expect(await Bun.file(join(config, "filter.off")).exists()).toBe(false);
});

test("0004-switch-files: 前のファイルを読めなければ（ディレクトリなど）、ログに出して残し、ほかのファイルは移す。den の起動は止めない", async () => {
  const config = context().configDir;
  await touchDb();
  await mkdir(join(config, "filter.off"), { recursive: true });
  await writeFile(join(config, "log.filter"), "off Edit\n");
  expect(await migrate({ migrations: BUNDLED, context: context(), now: () => clock++ })).toBeNull();
  expect((await record()).runs.map(({ id, result }) => ({ id, result }))).toContainEqual({ id: "0004-switch-files", result: "ok" });
  expect(logs).toContainEqual(expect.stringMatching(/^前の .*filter\.off を読めないので、移さずに残しました（EISDIR）$/));
  expect((await stat(join(config, "filter.off"))).isDirectory()).toBe(true);
  expect(await Bun.file(join(config, "command.switch")).exists()).toBe(false);
  expect(await Bun.file(join(config, "log.switch")).text()).toBe("off Edit\n");
});

test("0004-switch-files: 新しいファイルを書けないか、新しいパスが読めなければ、ログに出して前のファイルを残す。den の起動は止めない", async () => {
  const config = context().configDir;
  await touchDb();
  // 一時ファイルのパスがディレクトリで書けない
  await mkdir(join(config, "command.switch.migrate.tmp"), { recursive: true });
  await writeFile(join(config, "filter.off"), "elevate\n");
  // 新しいパスがディレクトリで読めない
  await mkdir(join(config, "log.switch"), { recursive: true });
  await writeFile(join(config, "log.filter"), "off Edit\n");
  expect(await migrate({ migrations: BUNDLED, context: context(), now: () => clock++ })).toBeNull();
  expect((await record()).runs.map(({ id, result }) => ({ id, result }))).toContainEqual({ id: "0004-switch-files", result: "ok" });
  expect(logs).toContainEqual(expect.stringMatching(/command\.switch を書けないので、前の .*filter\.off を移さずに残しました（[A-Z_]+）$/));
  expect(logs).toContainEqual(expect.stringMatching(/log\.switch を読めないので、前の .*log\.filter を残しました（[A-Z_]+）$/));
  expect(await Bun.file(join(config, "filter.off")).text()).toBe("elevate\n");
  expect(await Bun.file(join(config, "command.switch")).exists()).toBe(false);
  expect(await Bun.file(join(config, "log.filter")).text()).toBe("off Edit\n");
});

test("0004-switch-files: 新しいファイルがあり、前のパスを消せなければ（ディレクトリなど）、ログに出して残す。den の起動は止めない", async () => {
  const config = context().configDir;
  await touchDb();
  await mkdir(join(config, "filter.off", "sub"), { recursive: true });
  await writeFile(join(config, "command.switch"), "off docker\n");
  expect(await migrate({ migrations: BUNDLED, context: context(), now: () => clock++ })).toBeNull();
  expect((await record()).runs.map(({ id, result }) => ({ id, result }))).toContainEqual({ id: "0004-switch-files", result: "ok" });
  expect(logs).toContainEqual(expect.stringMatching(/^前の .*filter\.off を消せないので、残しました（[A-Z_]+）$/));
  expect(logs.some((line) => line.includes("移さずに消しました"))).toBe(false);
  expect((await stat(join(config, "filter.off"))).isDirectory()).toBe(true);
  expect(await Bun.file(join(config, "command.switch")).text()).toBe("off docker\n");
});

test("0002-question-delivered: den.db か persona_questions がなければ何もしない（den が今の形で作る）", async () => {
  const run0002 = BUNDLED.find((m) => m.id === "0002-question-delivered")!.run;
  await run0002(context());
  expect(await Bun.file(join(stateDir, "den.db")).exists()).toBe(false);
  await touchDb();
  await run0002(context());
  const db = new Database(join(stateDir, "den.db"));
  expect(db.query("SELECT name FROM sqlite_master").all()).toEqual([]);
  db.close();
});
