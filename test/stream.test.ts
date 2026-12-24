// コンソールへの変化の送り出し（src/web/stream.ts）。SSE で変わった内容を送り、持っているリビジョンからの差分を送り、合図を一定の間隔で送る。
// リポジトリ 1 つ分の記録の差分の作り方は manager-changes.test.ts で試す。ここでは偽の den で、送り出しの決まりだけを試す。
import { afterEach, expect, test } from "bun:test";
import { DenError } from "../src/state/errors.ts";
import type { PanelVersions } from "../src/desk/event-desk.ts";
import type { Manager } from "../src/manager.ts";
import { panelStream, sinceOf } from "../src/web/stream.ts";

type Row = { seq: number; at: number; text: string };

/** 偽の den。リポジトリは den だけ。値を書き換えて notify で知らせる。 */
function fakeDen() {
  const den = {
    started: 1000,
    personasRev: 1,
    lastActive: 5,
    /** リポジトリ den を登録から外した。 */
    removed: false,
    events: [] as Row[],
    workRev: 3,
    /** ホームのリビジョンの、den 全体の一番新しい記録の seq（表示しているリポジトリのものでなくても進む）。 */
    homeEvents: 0,
    /** 書き込みの見張りで読み直した最終活動とコンテキストの使用量。 */
    activity: { rev: 0, rows: new Map<string, object>() },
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
  const newest = () => den.events.reduce((max, e) => Math.max(max, e.seq), 0);
  const versions = (): PanelVersions => ({ started: den.started, personas: den.personasRev, events: newest(), event_edits: 0, work: den.workRev });
  const manager = {
    eventDesk: {
      repoVersions: async (name: string) => {
        if (name !== "den" || den.removed) throw new DenError("not_found", "ありません");
        return { repo: "den", versions: versions() };
      },
      repoChanges: async (repo: string, since: { events: number; event_edits: number } | null) => {
        den.calls.push(["changes", since]);
        const after = since?.events ?? null;
        const events = den.events.filter((e) => after === null || e.seq > after).sort((a, b) => b.seq - a.seq);
        return { repo, after, events, more: false, updated: [], edits: [], versions: { started: den.started, events: newest(), event_edits: 0 } };
      },
      homeVersions: async () => {
        den.homeBuilt++;
        return { started: den.started, events: den.homeEvents, event_edits: 0, work: den.workRev, personas: den.personasRev };
      },
    },
    panelHead: () => ({ started: den.started, personas: den.personasRev }),
    transcriptDesk: { liveActivity: () => den.activity },
    daemon: async () => ({ started_at: den.started, versions: { personas: den.personasRev } }),
    personaDesk: {
      list: async () => {
        den.calls.push(["list", null]);
        return [{ id: "den", last_active: den.lastActive }, { id: "b", last_active: 1 }];
      },
    },
    issueDesk: {
      work: async (repo: string) => {
        den.calls.push(["work", repo]);
        return { repo, work_rev: den.workRev, issues: [] };
      },
    },
    changeGeneration: () => den.gen,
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

/** 送り出しを開く。間隔は短くする（合図 60ms、確かめ直し 10 秒、まとめ 5ms）。repo が null ならホーム。 */
async function open(manager: Manager, since: Record<string, number> = {}, intervals: { heartbeatMs?: number; refreshMs?: number } = {}, repo: string | null = "den") {
  const controller = new AbortController();
  const response = panelStream(manager, repo, since, { heartbeatMs: 60, refreshMs: 10_000, settleMs: 5, ...intervals, signal: controller.signal });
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

test("つないだ直後に合図、hello（合図の間隔と今のリビジョン）、人格の一覧、リポジトリの記録、issue と PR を送る", async () => {
  const { den, manager, versions } = fakeDen();
  den.events = [{ seq: 4, at: 1, text: "a" }];
  const s = await open(manager);
  expect(s.response.headers.get("content-type")).toBe("text/event-stream; charset=utf-8");
  await until(() => s.of("work").length === 1);
  expect(s.got[0]).toEqual({ type: "comment", text: "den" });
  expect(s.got.slice(1).map((x) => x.type)).toEqual(["hello", "personas", "repo", "work"]);
  expect(s.of("hello")[0]!.data).toEqual({ heartbeat: 60, versions: versions(), home: { started: 1000, events: 0, event_edits: 0, work: 3, personas: 1 } });
  expect(s.of("personas")[0]!.data.personas.map((p: { id: string }) => p.id)).toEqual(["den", "b"]);
  expect(s.of("repo")[0]!.data).toMatchObject({ repo: "den", after: null, events: [{ seq: 4 }] });
  expect(s.of("work")[0]!.data).toEqual({ repo: "den", work_rev: 3, issues: [] });
});

test("持っているリビジョン（since）からの差分を送る。一覧と issue と PR のリビジョンが同じなら送らない", async () => {
  const { den, manager, versions } = fakeDen();
  den.events = [{ seq: 4, at: 1, text: "a" }, { seq: 7, at: 2, text: "b" }];
  const s = await open(manager, { ...versions(), events: 4 });
  await until(() => s.of("repo").length === 1);
  expect(den.calls.find(([name]) => name === "changes")).toEqual(["changes", { events: 4, event_edits: 0 }]);
  expect(s.of("repo")[0]!.data).toMatchObject({ after: 4, events: [{ seq: 7 }] });
  await wait(30);
  expect(s.of("work")).toEqual([]);
  expect(s.of("personas")).toEqual([]);
});

test("人格の一覧は、リビジョンか den（started）が違えばつないだ直後に送る。同じリビジョンでも、リビジョンに出ない値は確かめ直しのときに送る", async () => {
  const { den, manager, versions } = fakeDen();
  const older = await open(manager, { ...versions(), personas: den.personasRev - 1 });
  await until(() => older.of("personas").length === 1);
  const other = await open(manager, { ...versions(), started: den.started - 1 });
  await until(() => other.of("personas").length === 1);
  const same = await open(manager, versions(), { refreshMs: 60 });
  await until(() => same.of("repo").length === 1);
  expect(same.of("personas")).toEqual([]);
  den.lastActive = 99;
  await until(() => same.of("personas").length === 1, 1000);
});

test("den を起動し直したら、持っているリビジョンによらず今の内容を送る", async () => {
  const { den, manager, versions } = fakeDen();
  den.events = [{ seq: 4, at: 1, text: "a" }];
  const s = await open(manager, { ...versions(), started: 999 });
  await until(() => s.of("work").length === 1);
  expect(s.of("repo")[0]!.data).toMatchObject({ after: null, events: [{ seq: 4 }] });
});

test("変化の通知を受けたら、変わった内容だけを送る（新しい記録、人格の一覧、issue と PR）", async () => {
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
  // 新しい記録は、送ったリビジョンの後の分だけ
  den.events.push({ seq: 6, at: 2, text: "b" }, { seq: 8, at: 3, text: "c" });
  den.notify();
  await until(() => s.of("repo").length === 2);
  expect(s.of("repo")[1]!.data).toMatchObject({ after: 4, events: [{ seq: 8 }, { seq: 6 }] });
  // 人格の一覧（一覧のリビジョンが進んだ）
  den.lastActive = 50;
  den.personasRev++;
  den.notify();
  await until(() => s.of("personas").length === 2);
  expect(s.of("personas")[1]!.data.personas[0]).toEqual({ id: "den", last_active: 50 });
  // issue と PR
  den.workRev = 4;
  den.notify();
  await until(() => s.of("work").length === 2);
  expect(s.of("work")[1]!.data.work_rev).toBe(4);
  expect(s.of("repo").length).toBe(2);
});

test("issue と PR の段で失敗しても、記録は送る。送れなかった分は次の通知で送り、hello は送り直さない", async () => {
  const { den, manager } = fakeDen();
  const work = manager.issueDesk.work;
  let fail = true;
  manager.issueDesk.work = async (repo: string) => {
    if (fail) throw new Error("読めない");
    return work(repo);
  };
  const quiet = console.error;
  console.error = () => {};
  try {
    const s = await open(manager);
    await until(() => s.of("repo").length === 1);
    fail = false;
    den.notify();
    await until(() => s.of("work").length === 1);
    expect(s.of("hello").length).toBe(1);
    expect(s.of("repo").length).toBe(1);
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
  await until(() => s.of("repo").length >= 2);
  await wait(40);
  expect(s.of("repo").length).toBe(2);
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

test("リポジトリがなくても人格の一覧を送り、ないことを gone で 1 回伝える。外れた後も一覧を送り続け、戻ったら初めから送る", async () => {
  const { den, manager } = fakeDen();
  const nope = await open(manager, {}, {}, "nope");
  await until(() => nope.of("gone").length === 1);
  expect(nope.got.slice(1).map((x) => x.type)).toEqual(["hello", "personas", "gone"]);
  expect(nope.of("hello")[0]!.data.versions).toEqual({ started: 1000, personas: 1 });
  expect(nope.of("gone")[0]!.data).toEqual({ repo: "nope" });
  // 表示中のリポジトリを登録から外した
  den.events = [{ seq: 4, at: 1, text: "a" }];
  const s = await open(manager);
  await until(() => s.of("work").length === 1);
  den.removed = true;
  den.personasRev++;
  den.notify();
  await until(() => s.of("gone").length === 1);
  den.personasRev++;
  den.lastActive++;
  den.notify();
  await until(() => s.of("personas").length === 2);
  await wait(30);
  expect(s.of("gone").length).toBe(1);
  // 戻った
  den.removed = false;
  den.notify();
  await until(() => s.of("work").length === 2);
  expect(s.of("repo")[1]!.data).toMatchObject({ after: null, events: [{ seq: 4 }] });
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
  await until(() => a.of("repo").length === 2 && b.of("repo").length === 2);
  expect(lists()).toBe(built);
  den.personasRev++;
  den.notify();
  await until(() => a.of("personas").length === 2 && b.of("personas").length === 2);
  expect(lists()).toBe(built + 1);
});

test("書き込みの見張りで読み直した最終活動とコンテキストの使用量は、一覧を作り直さずに重ねて送る", async () => {
  const { den, manager } = fakeDen();
  const s = await open(manager);
  await until(() => s.of("work").length === 1);
  const context_usage = { tokens: 10, ratio: 0.01 };
  den.activity = {
    rev: 1,
    rows: new Map([
      ["den", { rev: 1, last_active: 90, context_usage }],
      // 一覧と違うセッションのものは重ねない
      ["b", { rev: 1, session_id: "前", last_active: 80, context_usage }],
    ]),
  };
  den.notify();
  await until(() => s.of("personas").length === 2);
  expect(s.of("personas")[1]!.data.personas).toEqual([{ id: "den", last_active: 90, context_usage }, { id: "b", last_active: 1 }]);
  expect(den.calls.filter(([name]) => name === "list").length).toBe(1);
  // 読み直していなければ、通知があっても送らない
  den.notify();
  await wait(30);
  expect(s.of("personas").length).toBe(2);
});

test("ホームでは人格の一覧とホームのリビジョンだけを送り、リポジトリの内容も gone も送らない", async () => {
  const { den, manager } = fakeDen();
  const s = await open(manager, {}, {}, null);
  await until(() => s.of("personas").length === 1);
  den.events.push({ seq: 1, at: 1, text: "x" });
  den.workRev++;
  den.notify();
  await until(() => s.of("home").length === 1);
  await wait(30);
  expect(s.got.filter((x) => x.type !== "comment").map((x) => x.type)).toEqual(["hello", "personas", "home"]);
});

test("ホームのリビジョンは hello で送り、変わったら表示するリポジトリによらず home で送る。変わらなければ送らない", async () => {
  const { den, manager } = fakeDen();
  const s = await open(manager, {}, {}, "nope");
  await until(() => s.of("gone").length === 1);
  expect(s.of("hello")[0]!.data.home).toEqual({ started: 1000, events: 0, event_edits: 0, work: 3, personas: 1 });
  expect(s.of("home")).toEqual([]);
  // ほかのリポジトリの記録が増えた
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
  const server = Bun.serve({ port: 0, fetch: (request) => panelStream(manager, "den", {}, { heartbeatMs: 10_000, refreshMs: 10_000, settleMs: 5, signal: request.signal }) });
  try {
    const controller = new AbortController();
    const response = await fetch(`http://127.0.0.1:${server.port}/`, { signal: controller.signal });
    const s = reader(response);
    await until(() => s.of("work").length === 1);
    den.events.push({ seq: 1, at: 1, text: "x" });
    const at = Date.now();
    den.notify();
    await until(() => s.of("repo").length === 2);
    expect(Date.now() - at).toBeLessThan(500);
    controller.abort();
  } finally {
    server.stop(true);
  }
});
