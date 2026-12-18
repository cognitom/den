// コンソールのページに埋め込む最初の表示の内容（src/initial.ts）。
import { expect, spyOn, test } from "bun:test";
import { panelInitial } from "../src/initial.ts";
import { DenError } from "../src/errors.ts";
import type { Manager } from "../src/manager.ts";
import { ZOOM_OPEN } from "../panel/zoom.js";

const VERSIONS = { started: 1, personas: 2, events: 30, event_edits: 0, work: 4 };

type Fake = { work?: () => Promise<unknown>; delay?: number };

/** 一覧・記録・issue と PR を持つ den の代わり。ツールの層（callTool）から呼ばれる。呼ばれたツールを asked に残す。 */
function fakeManager({ work, delay = 0 }: Fake = {}) {
  const asked: string[] = [];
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
    work: async (repo: string) => {
      asked.push("work");
      return work ? work() : { repo, work_rev: 4 };
    },
    eventsOf: async (id: string, query: Record<string, unknown>) => {
      asked.push("eventsOf");
      return { id, events: [], query: Object.fromEntries(Object.entries(query).filter(([, v]) => v !== undefined)) };
    },
  } as unknown as Manager;
  return { manager, asked };
}

test("リビジョンは内容を読む前のもの。一覧と issue と PR はツールの層の答え。記録は、アドレスに at がなければ読まない", async () => {
  const { manager, asked } = fakeManager();
  expect(await panelInitial(manager, "den", null)).toEqual({
    id: "den",
    versions: VERSIONS,
    personas: { daemon: { started_at: 1 }, personas: [{ id: "den" }] } as never,
    work: { repo: "den", work_rev: 4 },
    calls: [],
  });
  expect(asked).toEqual(["work"]);
});

test("at があれば、コンソールが詳細を開くときに読む、その記録の前後の答えを載せる", async () => {
  const at = (await panelInitial(fakeManager().manager, "den", 25))!;
  expect(at.calls.map((c) => c.input)).toEqual([
    { id: "den", events_only: true, before: 26, limit: ZOOM_OPEN },
    { id: "den", events_only: true, after: 25, oldest_first: true, limit: ZOOM_OPEN },
  ]);
  expect(at.calls[1]!.result.query).toEqual({ after: 25, oldestFirst: true, limit: ZOOM_OPEN });
});

test("いない人格は一覧と gone。読めなかった段は null にしてほかを載せる", async () => {
  const { manager } = fakeManager();
  expect(await panelInitial(manager, "nobody", null)).toMatchObject({ id: "nobody", gone: true, work: null, versions: { started: 1, personas: 2 }, personas: { personas: [{ id: "den" }] } });
  const spy = spyOn(console, "error").mockImplementation(() => {});
  try {
    const broken = fakeManager({
      work: async () => {
        throw new Error("GitHub");
      },
    });
    const initial = (await panelInitial(broken.manager, "den", 25))!;
    expect(initial.work).toBeNull();
    expect(initial.calls).toHaveLength(2);
  } finally {
    spy.mockRestore();
  }
});

test("一覧を時間の上限までに読めなければ null。間に合わなかった後は、次の段を読まない", async () => {
  const { manager, asked } = fakeManager({ delay: 60 });
  expect(await panelInitial(manager, "den", 25, { limitMs: 20 })).toBeNull();
  await new Promise((r) => setTimeout(r, 100));
  expect(asked).toEqual([]);
});

test("時間の上限を過ぎたら、それまでに読めた段だけを載せる（遅い段は載せず、ほかの段は捨てない）", async () => {
  const { manager } = fakeManager({ work: () => new Promise((r) => setTimeout(() => r({ repo: "den", work_rev: 4 }), 200)) });
  const initial = (await panelInitial(manager, "den", 25, { limitMs: 60 }))!;
  expect(initial.versions).toEqual(VERSIONS);
  expect(initial.calls).toHaveLength(2);
  expect(initial.work).toBeNull();
});

test("呼び出しが切られたら（signal）、読むのをやめ、それまでに読めた段だけを載せる", async () => {
  const { manager, asked } = fakeManager({ delay: 40 });
  const stop = new AbortController();
  const read = panelInitial(manager, "den", 25, { signal: stop.signal });
  stop.abort();
  expect(await read).toBeNull();
  await new Promise((r) => setTimeout(r, 80));
  expect(asked).toEqual([]);
});

test("リビジョンが not_found 以外で読めなければ、issue と PR を載せず、ほかはリビジョンなしで載せる", async () => {
  const { manager } = fakeManager();
  manager.versions = async () => {
    throw new Error("壊れた");
  };
  const spy = spyOn(console, "error").mockImplementation(() => {});
  try {
    const initial = (await panelInitial(manager, "den", 25))!;
    expect(initial.versions).toEqual({});
    expect(initial.gone).toBeUndefined();
    expect(initial.work).toBeNull();
    expect(initial.calls).toHaveLength(2);
  } finally {
    spy.mockRestore();
  }
});
