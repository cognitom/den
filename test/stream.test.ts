// コンソールへの変化の送り出し（src/stream.ts）。SSE で変わった内容を送り、持っているリビジョンからの差分を送り、合図を一定の間隔で送る。
import { afterEach, expect, test } from "bun:test";
import { DenError } from "../src/errors.ts";
import type { Manager, PanelVersions } from "../src/manager.ts";
import { panelStream, sinceOf } from "../src/stream.ts";

type Row = { seq: number; at: number; text: string };

/** 偽の den。値を書き換えて notify で知らせる。 */
function fakeDen() {
  const den = {
    started: 1000,
    personasRev: 1,
    lastActive: 5,
    retired: false,
    events: [] as Row[],
    context: 10,
    edits: [] as Array<{ rev: number; seq: number; title?: string; digest?: string | null }>,
    workRev: 3,
    /** ホームのリビジョンの、den 全体の一番新しい記録の seq（表示している人格のものでなくても進む）。 */
    homeEvents: 0,
    listeners: new Set<() => void>(),
    calls: [] as Array<[string, unknown]>,
    /** 変化の通知の世代と、ホームのリビジョンを作った回数。 */
    gen: 0,
    homeBuilt: 0,
    notify() {
      den.gen++;
      for (const listener of den.listeners) listener();
    },
  };
  const versions = (): PanelVersions => ({
    started: den.started,
    personas: den.personasRev,
    events: den.events.reduce((max, e) => Math.max(max, e.seq), 0),
    event_edits: den.edits.length,
    work: den.workRev,
  });
  const versionsOf = async (id: string) => {
    if (id !== "a" || den.retired) throw new DenError("not_found", "いません");
    return { id, repo: "den", versions: versions() };
  };
  const manager = {
    versions: versionsOf,
    personaVersions: versionsOf,
    panelHead: () => ({ started: den.started, personas: den.personasRev }),
    daemon: async () => ({ started_at: den.started, versions: { personas: den.personasRev } }),
    list: async () => {
      den.calls.push(["list", null]);
      return [...(den.retired ? [] : [{ id: "a", last_active: den.lastActive }]), { id: "b", last_active: 1 }];
    },
    detailFrom: async ({ id }: { id: string }, query: { after?: number } = {}) => {
      den.calls.push(["get", query]);
      const all = [...den.events].sort((a, b) => b.seq - a.seq);
      const rows = all.filter((e) => query.after === undefined || e.seq > query.after);
      const seqs = all.map((e) => e.seq);
      return {
        id,
        context_usage: { tokens: den.context, ratio: 0 },
        events: rows.slice(0, 2),
        events_more: rows.length > 2,
        events_range: { oldest: seqs.length ? Math.min(...seqs) : null, newest: seqs.length ? Math.max(...seqs) : null },
        versions: { events: versions().events, event_edits: versions().event_edits },
      };
    },
    editsSince: (_id: string, rev: number) => (rev < 0 || rev > den.edits.length ? null : den.edits.filter((e) => e.rev > rev)),
    work: async (repo: string) => {
      den.calls.push(["work", repo]);
      return { repo, work_rev: den.workRev, issues: [] };
    },
    changeGeneration: () => den.gen,
    homeVersions: async () => {
      den.homeBuilt++;
      return { started: den.started, events: den.homeEvents, event_edits: 0, work: den.workRev, personas: den.personasRev };
    },
    subscribe: (listener: () => void) => {
      den.listeners.add(listener);
      return () => den.listeners.delete(listener);
    },
  } as unknown as Manager;
  return { den, manager, versions };
}

type Sse = { type: string; data: any } | { type: "comment"; text: string };

/** レスポンスのボディを読み、届いたものを順に積む。 */
function reader(response: Response) {
  const got: Sse[] = [];
  const decoder = new TextDecoder();
  const stream = response.body!.getReader();
  let buffer = "";
  let ended = false;
  void (async () => {
    for (;;) {
      const { value, done } = await stream.read().catch(() => ({ value: undefined, done: true }));
      if (done) {
        ended = true;
        return;
      }
      buffer += decoder.decode(value, { stream: true });
      let at: number;
      while ((at = buffer.indexOf("\n\n")) >= 0) {
        const block = buffer.slice(0, at);
        buffer = buffer.slice(at + 2);
        if (block.startsWith(":")) {
          got.push({ type: "comment", text: block.slice(1).trim() });
          continue;
        }
        const type = /^event: (.*)$/m.exec(block)![1]!;
        const data = JSON.parse(/^data: (.*)$/m.exec(block)![1]!);
        got.push({ type, data });
      }
    }
  })();
  const of = (type: string) => got.filter((x) => x.type === type) as Array<{ type: string; data: any }>;
  return { got, of, ended: () => ended, cancel: () => stream.cancel() };
}

const opened: Array<() => void> = [];
afterEach(() => {
  for (const close of opened.splice(0)) close();
});

/** 送り出しを開く。間隔は短くする（合図 60ms、確かめ直し 10 秒、まとめ 5ms）。 */
async function open(manager: Manager, since: Record<string, number> = {}, intervals: { heartbeatMs?: number; refreshMs?: number } = {}, id = "a") {
  const controller = new AbortController();
  const response = panelStream(manager, id, since, { heartbeatMs: 60, refreshMs: 10_000, settleMs: 5, ...intervals, signal: controller.signal });
  const r = reader(response);
  opened.push(() => controller.abort());
  return { response, controller, ...r };
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(check: () => boolean, ms = 1000) {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error("届きません");
    await wait(5);
  }
}

test("つないだ直後に合図、hello（合図の間隔と今のリビジョン）、人格の一覧、詳細と記録、issue と PR を送る", async () => {
  const { den, manager, versions } = fakeDen();
  den.events = [{ seq: 4, at: 1, text: "a" }];
  const s = await open(manager);
  expect(s.response.headers.get("content-type")).toBe("text/event-stream; charset=utf-8");
  await until(() => s.of("work").length === 1);
  expect(s.got[0]).toEqual({ type: "comment", text: "den" });
  expect(s.got.slice(1).map((x) => x.type)).toEqual(["hello", "personas", "persona", "work"]);
  expect(s.of("hello")[0]!.data).toEqual({ heartbeat: 60, versions: versions(), home: { started: 1000, events: 0, event_edits: 0, work: 3, personas: 1 } });
  expect(s.of("personas")[0]!.data.personas.map((p: { id: string }) => p.id)).toEqual(["a", "b"]);
  expect(s.of("persona")[0]!.data).toMatchObject({ id: "a", after: null, events: [{ seq: 4 }] });
  expect(s.of("work")[0]!.data).toEqual({ repo: "den", work_rev: 3, issues: [] });
});

test("持っているリビジョン（since）からの差分を送る。issue と PR のリビジョンが同じなら送らず、書き換えはリビジョンの後の分だけ", async () => {
  const { den, manager, versions } = fakeDen();
  den.events = [{ seq: 4, at: 1, text: "a" }, { seq: 7, at: 2, text: "b" }];
  den.edits = [{ rev: 1, seq: 4, title: "前の題" }, { rev: 2, seq: 7, digest: "要約" }];
  const s = await open(manager, { ...versions(), events: 4, event_edits: 1 });
  await until(() => s.of("edits").length === 1);
  expect(den.calls.find(([name]) => name === "get")).toEqual(["get", { after: 4 }]);
  expect(s.of("persona")[0]!.data).toMatchObject({ after: 4, events: [{ seq: 7 }] });
  expect(s.of("work")).toEqual([]);
  // 同じ den の同じリビジョンの一覧を持っているので、一覧は送らない
  expect(s.of("personas")).toEqual([]);
  // メッセージの要約も書き換えで届く
  expect(s.of("edits")[0]!.data).toEqual({ event_edits: 2, edits: [{ rev: 2, seq: 7, digest: "要約" }] });
});

test("人格の一覧は、リビジョンか den（started）が違えばつないだ直後に送る。同じリビジョンでも、リビジョンに出ない値は確かめ直しのときに送る", async () => {
  const { den, manager, versions } = fakeDen();
  const older = await open(manager, { ...versions(), personas: den.personasRev - 1 });
  await until(() => older.of("personas").length === 1);
  const other = await open(manager, { ...versions(), started: den.started - 1 });
  await until(() => other.of("personas").length === 1);
  const same = await open(manager, versions(), { refreshMs: 60 });
  await until(() => same.of("persona").length === 1);
  expect(same.of("personas")).toEqual([]);
  den.lastActive = 99;
  await until(() => same.of("personas").length === 1, 1000);
});

test("差分を出せなければ今の内容を送る: den を起動し直した、記録の表が送ったリビジョンより前で終わる、書き換えを覚えていない", async () => {
  const { den, manager, versions } = fakeDen();
  den.events = [{ seq: 4, at: 1, text: "a" }];
  // コンソールは起動し直す前の den のリビジョンを持っている
  const s = await open(manager, { ...versions(), started: 999, events: 9, event_edits: 3 });
  await until(() => s.of("work").length === 1 && s.of("edits").length === 1);
  // 起動し直した den には前の issue と PR のリビジョンも書き換えのリビジョンもないので、今の内容を送る（書き換えは「出せない」）
  expect(s.of("edits")[0]!.data).toEqual({ event_edits: 0, edits: null });
  // den の記録は seq 4 で終わる。絞らずに送り直す
  expect(s.of("persona")[0]!.data).toMatchObject({ after: null, events: [{ seq: 4 }] });
});

test("変化の通知を受けたら、変わった内容だけを送る（新しい記録、詳細の変化、人格の一覧、issue と PR、書き換え）", async () => {
  const { den, manager } = fakeDen();
  den.events = [{ seq: 4, at: 1, text: "a" }];
  const s = await open(manager);
  await until(() => s.of("work").length === 1);
  const count = () => s.got.filter((x) => x.type !== "comment").length;
  const base = count();
  // 何も変わらない通知では送らない
  den.notify();
  await wait(40);
  expect(count()).toBe(base);
  // 新しい記録は、送った一番新しい seq の後の分だけ
  den.events.push({ seq: 6, at: 2, text: "b" }, { seq: 8, at: 3, text: "c" });
  den.notify();
  await until(() => s.of("persona").length === 2);
  expect(s.of("persona")[1]!.data).toMatchObject({ after: 4, events: [{ seq: 8 }, { seq: 6 }] });
  // 詳細だけが変わった（マージ権など。一覧の行が変わる）
  den.context = 99;
  den.personasRev++;
  den.notify();
  await until(() => s.of("persona").length === 3);
  expect(s.of("persona")[2]!.data).toMatchObject({ after: 8, events: [], context_usage: { tokens: 99 } });
  // 人格の一覧（一覧のリビジョンが進んだ）
  den.lastActive = 50;
  den.personasRev++;
  den.notify();
  await until(() => s.of("personas").at(-1)!.data.personas[0].last_active === 50);
  expect(s.of("personas").at(-1)!.data.personas[0]).toEqual({ id: "a", last_active: 50 });
  // issue と PR
  den.workRev = 4;
  den.notify();
  await until(() => s.of("work").length === 2);
  expect(s.of("work")[1]!.data.work_rev).toBe(4);
  // 書き足したタイトル
  den.edits.push({ rev: 1, seq: 4, title: "題" });
  den.notify();
  await until(() => s.of("edits").length === 1);
  expect(s.of("edits")[0]!.data).toEqual({ event_edits: 1, edits: [{ rev: 1, seq: 4, title: "題" }] });
});

test("人格のリビジョンも一覧も変わらない通知では詳細を作り直さず、リビジョンに出ない値（コンテキストの使用量）は確かめ直しのときに送る", async () => {
  const { den, manager } = fakeDen();
  const s = await open(manager, {}, { refreshMs: 120 });
  await until(() => s.of("work").length === 1);
  const gets = () => den.calls.filter(([name]) => name === "get").length;
  const before = gets();
  den.context = 42;
  den.notify();
  await wait(40);
  expect(gets()).toBe(before);
  expect(s.of("persona").length).toBe(1);
  await until(() => s.of("persona").length === 2, 1000);
  expect(s.of("persona")[1]!.data.context_usage).toEqual({ tokens: 42, ratio: 0 });
});

test("一覧の行がなくなったら、コンソールが渡した id から引き直す。表示する人格がいない間は、一覧のリビジョンが進んだときだけ引き直す", async () => {
  const { den, manager } = fakeDen();
  const asked: string[] = [];
  const versions = manager.versions;
  (manager as unknown as { versions: typeof versions }).versions = async (id: string) => {
    asked.push(id);
    return versions(id === "o/a" ? "a" : id);
  };
  const s = await open(manager, {}, {}, "o/a");
  await until(() => s.of("work").length === 1);
  expect(asked).toEqual(["o/a"]);
  den.retired = true;
  den.personasRev++;
  den.notify();
  await until(() => s.of("gone").length === 1);
  const after = asked.length;
  expect(asked.at(-1)).toBe("o/a");
  den.events.push({ seq: 1, at: 1, text: "x" });
  den.notify();
  await wait(40);
  expect(asked.length).toBe(after);
  den.retired = false;
  den.personasRev++;
  den.notify();
  await until(() => s.of("persona").length === 2);
  expect(asked.at(-1)).toBe("o/a");
});

test("issue と PR の段で失敗しても、詳細は送る", async () => {
  const { den, manager } = fakeDen();
  const s = await open(manager);
  await until(() => s.of("work").length === 1);
  (manager as unknown as { work: () => Promise<never> }).work = async () => {
    throw new Error("読めない");
  };
  const quiet = console.error;
  console.error = () => {};
  try {
    den.workRev = 9;
    den.events.push({ seq: 3, at: 3, text: "x" });
    den.notify();
    await until(() => s.of("persona").length === 2);
  } finally {
    console.error = quiet;
  }
});

test("続けて届く通知は 1 回にまとめて送る", async () => {
  const { den, manager } = fakeDen();
  const s = await open(manager);
  await until(() => s.of("work").length === 1);
  for (let seq = 1; seq <= 5; seq++) {
    den.events.push({ seq, at: seq, text: `e${seq}` });
    den.notify();
  }
  await until(() => s.of("persona").length >= 2);
  await wait(40);
  expect(s.of("persona").length).toBe(2);
});

test("リビジョンに出ない値（最終活動）は、確かめ直しの間隔ごとに読んで、変わっていれば送る", async () => {
  const { den, manager } = fakeDen();
  const s = await open(manager, {}, { refreshMs: 50 });
  await until(() => s.of("work").length === 1);
  den.lastActive = 77;
  await until(() => s.of("personas").length === 2, 500);
  expect(s.of("personas")[1]!.data.personas[0].last_active).toBe(77);
});

test("合図（SSE のコメント行）を一定の間隔で送り、止めたら購読を外してボディを閉じる", async () => {
  const { den, manager } = fakeDen();
  const s = await open(manager, {}, { heartbeatMs: 40 });
  await until(() => s.of("work").length === 1);
  const start = s.got.filter((x) => x.type === "comment").length;
  await wait(230);
  const beats = s.got.filter((x) => x.type === "comment").length - start;
  expect(beats).toBeGreaterThanOrEqual(4);
  expect(beats).toBeLessThanOrEqual(6);
  expect(s.got.filter((x) => x.type === "comment").slice(1).every((x) => (x as { text: string }).text === "")).toBe(true);
  expect(den.listeners.size).toBe(1);
  s.controller.abort();
  await until(() => s.ended());
  expect(den.listeners.size).toBe(0);
});

test("読む側が切ったら、購読を外す", async () => {
  const { den, manager } = fakeDen();
  const s = await open(manager);
  await until(() => s.of("work").length === 1);
  await s.cancel();
  await until(() => den.listeners.size === 0);
});

test("表示する人格がいなくても人格の一覧を送り、いないことを gone で 1 回伝える。おいとまの後も一覧を送り続け、戻ったら詳細を送る", async () => {
  const { den, manager } = fakeDen();
  const nope = await open(manager, {}, {}, "nope");
  await until(() => nope.of("gone").length === 1);
  expect(nope.got.slice(1).map((x) => x.type)).toEqual(["hello", "personas", "gone"]);
  expect(nope.of("hello")[0]!.data.versions).toEqual({ started: 1000, personas: 1 });
  expect(nope.of("gone")[0]!.data).toEqual({ id: "nope" });
  // 表示中の担当がおいとました
  const s = await open(manager);
  await until(() => s.of("work").length === 1);
  den.retired = true;
  den.personasRev++;
  den.notify();
  await until(() => s.of("gone").length === 1);
  expect(s.of("personas").at(-1)!.data.personas.map((p: { id: string }) => p.id)).toEqual(["b"]);
  den.personasRev++;
  den.notify();
  await until(() => s.of("personas").length === 3);
  await wait(30);
  expect(s.of("gone").length).toBe(1);
  // 戻った
  den.retired = false;
  den.personasRev++;
  den.notify();
  await until(() => s.of("persona").length === 2);
});

test("人格の一覧は接続によらず 1 つを作って配り、作り直すのは一覧のリビジョンが進んだときと確かめ直しのときだけ", async () => {
  const { den, manager } = fakeDen();
  const a = await open(manager);
  const b = await open(manager);
  await until(() => a.of("work").length === 1 && b.of("work").length === 1);
  const lists = () => den.calls.filter(([name]) => name === "list").length;
  const built = lists();
  expect(built).toBe(1);
  // 記録が増えただけでは作り直さない
  den.events.push({ seq: 9, at: 9, text: "x" });
  den.notify();
  await until(() => a.of("persona").length === 2 && b.of("persona").length === 2);
  expect(lists()).toBe(built);
  den.personasRev++;
  den.notify();
  await until(() => a.of("personas").length === 2 && b.of("personas").length === 2);
  expect(lists()).toBe(built + 1);
});

test("hello はつないだときに 1 回だけ。初めの送り出しが途中で失敗しても、次の送り出しで送り直さない", async () => {
  const { den, manager } = fakeDen();
  const work = manager.work;
  let fail = true;
  (manager as unknown as { work: typeof work }).work = async (repo: string) => {
    if (fail) throw new Error("読めない");
    return work(repo);
  };
  const quiet = console.error;
  console.error = () => {};
  try {
    const s = await open(manager);
    await until(() => s.of("persona").length === 1);
    fail = false;
    den.notify();
    await until(() => s.of("work").length === 1);
    expect(s.of("hello").length).toBe(1);
  } finally {
    console.error = quiet;
  }
});

test("ホームのリビジョンは hello で送り、変わったら表示する人格によらず home で送る。変わらなければ送らない", async () => {
  const { den, manager } = fakeDen();
  const s = await open(manager, {}, {}, "nope");
  await until(() => s.of("gone").length === 1);
  expect(s.of("hello")[0]!.data.home).toEqual({ started: 1000, events: 0, event_edits: 0, work: 3, personas: 1 });
  expect(s.of("home")).toEqual([]);
  // ほかの人格の記録が増えた
  den.homeEvents = 7;
  den.notify();
  await until(() => s.of("home").length === 1);
  expect(s.of("home")[0]!.data).toEqual({ started: 1000, events: 7, event_edits: 0, work: 3, personas: 1 });
  den.notify();
  await wait(30);
  expect(s.of("home").length).toBe(1);
  den.workRev++;
  den.notify();
  await until(() => s.of("home").length === 2);
  expect(s.of("home")[1]!.data.work).toBe(4);
});

test("ホームのリビジョンは、通知 1 回につき 1 度だけ作り、つないでいるコンソールどうしで分け合う", async () => {
  const { den, manager } = fakeDen();
  const a = await open(manager);
  const b = await open(manager);
  await until(() => a.of("work").length === 1 && b.of("work").length === 1);
  const built = den.homeBuilt;
  expect(built).toBe(1);
  den.homeEvents = 3;
  den.notify();
  await until(() => a.of("home").length === 1 && b.of("home").length === 1);
  expect(den.homeBuilt).toBe(built + 1);
});

test("リビジョンのクエリは整数だけを読む", () => {
  expect(sinceOf(new URLSearchParams("events=3&work=&event_edits=0&messages=1&other=1"))).toEqual({ events: 3, event_edits: 0 });
  expect(() => sinceOf(new URLSearchParams("events=1.5"))).toThrow("events は整数です");
  expect(() => sinceOf(new URLSearchParams("started=abc"))).toThrow("started は整数です");
});

test("Bun.serve の上でも、送った内容をすぐ流す（溜め込まない）", async () => {
  const { den, manager } = fakeDen();
  const server = Bun.serve({ port: 0, fetch: (request) => panelStream(manager, "a", {}, { heartbeatMs: 10_000, refreshMs: 10_000, settleMs: 5, signal: request.signal }) });
  try {
    const controller = new AbortController();
    const response = await fetch(`http://127.0.0.1:${server.port}/`, { signal: controller.signal });
    const s = reader(response);
    await until(() => s.of("work").length === 1);
    den.events.push({ seq: 1, at: 1, text: "x" });
    const at = Date.now();
    den.notify();
    await until(() => s.of("persona").length === 2);
    expect(Date.now() - at).toBeLessThan(500);
    controller.abort();
  } finally {
    server.stop(true);
  }
});
