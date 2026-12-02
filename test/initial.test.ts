// コンソールのページに埋め込む最初の表示の内容（src/initial.ts）。
import { expect, spyOn, test } from "bun:test";
import { panelInitial } from "../src/initial.ts";
import { DenError } from "../src/errors.ts";
import type { Manager } from "../src/manager.ts";
import { ZOOM_OPEN } from "../panel/zoom.js";

const VERSIONS = { started: 1, personas: 2, events: 30, event_edits: 0, work: 4 };
const event = (seq: number) => ({ seq, at: seq * 1000, text: `e${seq}`, tags: [] });

type Fake = { events?: ReturnType<typeof event>[]; oldest?: number | null; newest?: number; work?: () => Promise<unknown>; delay?: number };

/** 記録・issue と PR を持つ den の代わり。ツールの層（callTool）から呼ばれる。呼ばれた読み方を asked に残す。 */
function fakeManager({ events = [event(30), event(20)], oldest = 10, newest, work, delay = 0 }: Fake = {}) {
  const asked: { tool: string; query: unknown }[] = [];
  const manager = {
    versions: async (id: string) => {
      if (id !== "den" && id !== "example/den") throw new DenError("not_found", "いません");
      return { id: "den", repo: "den", versions: VERSIONS };
    },
    panelHead: () => ({ started: 1, personas: 2 }),
    daemon: async () => ({ started_at: 1 }),
    list: async () => {
      if (delay) await new Promise((r) => setTimeout(r, delay));
      return [{ id: "den" }];
    },
    get: async (id: string) => {
      asked.push({ tool: "get", query: id });
      return { id, repo: "den", events, events_more: false, events_range: { oldest, newest: events[0]?.seq ?? null }, versions: { events: 30, event_edits: 0 } };
    },
    work: work ?? (async (repo: string) => ({ repo, work_rev: 4 })),
    eventsOf: async (id: string, query: Record<string, unknown>) => {
      const q = Object.fromEntries(Object.entries(query).filter(([, v]) => v !== undefined));
      asked.push({ tool: "eventsOf", query: q });
      const top = newest ?? events[0]?.seq;
      return { id, events: q.limit === 1 && top !== undefined ? [event(top)] : [], events_more: false, events_range: { oldest, newest: top ?? null }, versions: { events: 30, event_edits: 0 }, query: q };
    },
  } as unknown as Manager;
  return { manager, asked };
}

test("リビジョンは内容を読む前のもの。内容はツールの層の答え。会話は記録の並びに入っているので別に読まない", async () => {
  const { manager, asked } = fakeManager();
  const initial = (await panelInitial(manager, "den", null))!;
  expect(initial.versions).toEqual(VERSIONS);
  expect(initial.personas).toEqual({ daemon: { started_at: 1 }, personas: [{ id: "den" }] });
  expect((initial.persona!.events as { seq: number }[]).map((e) => e.seq)).toEqual([30, 20]);
  expect(initial.work).toEqual({ repo: "den", work_rev: 4 });
  expect(Object.keys(initial)).not.toContain("messages");
  expect(asked.map((a) => a.tool)).not.toContain("messages");
});

test("詳細のタイムラインの答えは、at があればその記録の前後。なければ一番新しい記録を 1 件読み、その記録の前後", async () => {
  const at = (await panelInitial(fakeManager().manager, "den", 25))!;
  expect(at.calls.map((c) => c.input)).toEqual([
    { id: "den", events_only: true, before: 26, limit: ZOOM_OPEN },
    { id: "den", events_only: true, after: 25, oldest_first: true, limit: ZOOM_OPEN },
  ]);
  expect(at.calls[1]!.result.query).toEqual({ after: 25, oldestFirst: true, limit: ZOOM_OPEN });
  // 中心は 1 件読んだ答えの記録（詳細の記録より後に記録が来ても、コンソールが同じ答えで決める中心と合う）
  const latest = (await panelInitial(fakeManager({ newest: 33 }).manager, "den", null))!;
  expect(latest.calls.map((c) => c.input)).toEqual([
    { id: "den", events_only: true, limit: 1 },
    { id: "den", events_only: true, before: 34, limit: ZOOM_OPEN },
    { id: "den", events_only: true, after: 33, oldest_first: true, limit: ZOOM_OPEN },
  ]);
  // 記録がなければ、1 件読んだ答えだけ
  expect((await panelInitial(fakeManager({ events: [] }).manager, "den", null))!.calls.map((c) => c.input)).toEqual([{ id: "den", events_only: true, limit: 1 }]);
});

test("いない人格は一覧と gone。読めなかった段は null にしてほかを載せる", async () => {
  const { manager } = fakeManager();
  expect(await panelInitial(manager, "nobody", null)).toMatchObject({ id: "nobody", gone: true, persona: null, versions: { started: 1, personas: 2 }, personas: { personas: [{ id: "den" }] } });
  const spy = spyOn(console, "error").mockImplementation(() => {});
  try {
    const broken = fakeManager({
      work: async () => {
        throw new Error("GitHub");
      },
    });
    const initial = (await panelInitial(broken.manager, "den", null))!;
    expect(initial.work).toBeNull();
    expect(initial.persona).not.toBeNull();
  } finally {
    spy.mockRestore();
  }
});

test("一覧を時間の上限までに読めなければ null。間に合わなかった後は、次の段を読まない", async () => {
  const { manager, asked } = fakeManager({ delay: 60 });
  expect(await panelInitial(manager, "den", null, { limitMs: 20 })).toBeNull();
  await new Promise((r) => setTimeout(r, 100));
  expect(asked).toEqual([]);
});

test("時間の上限を過ぎたら、それまでに読めた段だけを載せる（遅い段は載せず、ほかの段は捨てない）", async () => {
  const { manager } = fakeManager({ work: () => new Promise((r) => setTimeout(() => r({ repo: "den", work_rev: 4 }), 200)) });
  const initial = (await panelInitial(manager, "den", null, { limitMs: 60 }))!;
  expect(initial.versions).toEqual(VERSIONS);
  expect(initial.persona).not.toBeNull();
  expect(initial.calls).toHaveLength(3);
  expect(initial.work).toBeNull();
});

test("呼び出しが切られたら（signal）、読むのをやめ、それまでに読めた段だけを載せる", async () => {
  const { manager, asked } = fakeManager({ delay: 40 });
  const stop = new AbortController();
  const read = panelInitial(manager, "den", null, { signal: stop.signal });
  stop.abort();
  expect(await read).toBeNull();
  await new Promise((r) => setTimeout(r, 80));
  expect(asked).toEqual([]);
});

test("リビジョンが not_found 以外で読めなくても、読めた内容はリビジョンなしで載せる", async () => {
  const { manager } = fakeManager();
  manager.versions = async () => {
    throw new Error("壊れた");
  };
  const spy = spyOn(console, "error").mockImplementation(() => {});
  try {
    const initial = (await panelInitial(manager, "den", null))!;
    expect(initial.versions).toEqual({});
    expect(initial.gone).toBeUndefined();
    expect(initial.persona).not.toBeNull();
    // リポジトリは詳細から引く
    expect(initial.work).toEqual({ repo: "den", work_rev: 4 });
  } finally {
    spy.mockRestore();
  }
});
