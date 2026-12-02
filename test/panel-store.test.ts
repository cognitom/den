// コンソールの store（panel/store.js）。set の描き直しのまとめ方と、好みの保存を試す。
import { afterEach, expect, test } from "bun:test";
import { createStore } from "../panel/store.js";

/** localStorage の代用品。読み書きを数える。 */
function fakeStorage(init: Record<string, string> = {}) {
  const data = new Map(Object.entries(init));
  const log = { reads: 0, writes: [] as [string, string][] };
  return {
    log,
    data,
    getItem: (k: string) => (log.reads++, data.get(k) ?? null),
    setItem: (k: string, v: string) => (log.writes.push([k, v]), data.set(k, v)),
    removeItem: (k: string) => data.delete(k),
  };
}

const g = globalThis as { localStorage?: unknown };
afterEach(() => { delete g.localStorage; });
const tick = () => new Promise<void>((resolve) => queueMicrotask(resolve));
const PERSIST = [
  { field: "tab", key: "den-tab", load: (t: string | null) => (t === "log" || t === "issues" ? t : undefined), save: (v: string) => v },
  { field: "tags", key: "den-tags", load: (t: string | null) => JSON.parse(t ?? "null") ?? undefined, save: (v: string[]) => JSON.stringify(v) },
];

test("同じ処理の中で何度 set しても、描き直しは 1 回にまとまる", async () => {
  let renders = 0;
  const { state, set } = createStore({ a: 1, b: 1 }, { render: () => renders++ });
  set({ a: 2 });
  set({ b: 3 });
  expect(renders).toBe(0);
  await tick();
  expect(renders).toBe(1);
  expect(state).toEqual({ a: 2, b: 3 });
  set({ a: 4 });
  await tick();
  expect(renders).toBe(2);
});

test("起動のときに表から 1 回だけ読み、使えない値は初めの値のままにする", () => {
  const ls = fakeStorage({ "den-tab": "nope", "den-tags": '["den"]' });
  g.localStorage = ls;
  const { state } = createStore({ tab: "log", tags: ["github"] }, { persist: PERSIST, render: () => {} });
  expect(state).toEqual({ tab: "log", tags: ["den"] });
  expect(ls.log.reads).toBe(2);
});

test("ほかのコンソールが同じキーを書き換えていても、選び直せば書く", () => {
  const ls = fakeStorage({ "den-tab": "log" });
  g.localStorage = ls;
  const { set } = createStore({ tab: "log", tags: [] as string[] }, { persist: PERSIST, render: () => {} });
  ls.data.set("den-tab", "issues"); // ほかのコンソールが書いた
  set({ tab: "log" });
  expect(ls.log.writes).toEqual([["den-tab", "log"]]);
});

test("表に載った値が、保存されている文字列と違うときだけ書き込む", () => {
  const ls = fakeStorage({ "den-tab": "log" });
  g.localStorage = ls;
  const { set } = createStore({ tab: "log", tags: [] as string[], other: 0 }, { persist: PERSIST, render: () => {} });
  set({ other: 1 });
  set({ tab: "log" });
  expect(ls.log.writes).toEqual([]);
  set({ tab: "issues" });
  set({ tags: ["den"] });
  set({ tags: ["den"] });
  expect(ls.log.writes).toEqual([["den-tab", "issues"], ["den-tags", '["den"]']]);
});

test("コンソールの表では、選んだタブのキーは人格によらず den-tab 1 つで、ほかのキー（den-tab:<人格の id>）は読まない", async () => {
  const w = globalThis as { window?: unknown };
  w.window = { DEN_SCOPE: "den--a", matchMedia: () => ({ matches: false }) };
  const { PERSIST: table } = await import("../panel/persist.js");
  const { setScope, scopedTo: before } = await import("../panel/common.js");
  try {
    expect(table.filter((p: { field: string }) => p.field === "tab").map((p: { key: unknown }) => p.key)).toEqual(["den-tab"]);
    const ls = fakeStorage({ "den-tab:den--a": "issues" });
    g.localStorage = ls;
    const { state, set, reread } = createStore({ tab: "log", feedTags: [] as string[], filter: "all", groupFilter: "*", events: [] }, { persist: table, render: () => {} });
    expect(state.tab).toBe("log");
    set({ tab: "issues" });
    setScope("other--b");
    expect(reread(["tab"])).toEqual({ tab: "issues" });
    expect([...ls.data.keys()].filter((k) => k.startsWith("den-tab"))).toEqual(["den-tab:den--a", "den-tab"]);
    expect(ls.log.writes).toEqual([["den-tab", "issues"]]);
  } finally {
    setScope(before);
    delete w.window;
  }
});

test("コンソールの表では、絞り込みは今のキー（all・error・online・offline）だけを読み、前のバージョンのキー（attention・awake・sleeping）は読まない", async () => {
  const w = globalThis as { window?: unknown };
  w.window = { DEN_SCOPE: "den--a", matchMedia: () => ({ matches: false }) };
  const { PERSIST: table } = await import("../panel/persist.js");
  try {
    const filter = table.find((p: { field: string }) => p.field === "filter") as { load: (t: string | null) => string | undefined };
    expect(["all", "error", "online", "offline"].map(filter.load)).toEqual(["all", "error", "online", "offline"]);
    expect([null, "nope", "toString", "attention", "awake", "sleeping"].map(filter.load)).toEqual([undefined, undefined, undefined, undefined, undefined, undefined]);
  } finally {
    delete w.window;
  }
});

test("最終活動がないときは、状態の言葉（オンライン・オフラインなど）を使わない", async () => {
  const w = globalThis as { window?: unknown };
  w.window = { DEN_SCOPE: "den--a", matchMedia: () => ({ matches: false }) };
  const { rel, STATE_LABEL } = await import("../panel/common.js");
  try {
    for (const t of [null, undefined]) {
      expect(rel(t)).toBe("活動なし");
      expect(Object.values(STATE_LABEL)).not.toContain(rel(t));
    }
  } finally {
    delete w.window;
  }
});

test("localStorage を使えなくても、読み書きで止まらない", () => {
  g.localStorage = { getItem: () => { throw new Error("blocked"); }, setItem: () => { throw new Error("blocked"); } };
  const { state, set } = createStore({ tab: "log", tags: [] }, { persist: PERSIST, render: () => {} });
  set({ tab: "issues" });
  expect(state.tab).toBe("issues");
  // 壊れた保存も、初めの値のままにする
  g.localStorage = fakeStorage({ "den-tags": "{壊れた" });
  expect(createStore({ tab: "log", tags: ["x"] }, { persist: PERSIST, render: () => {} }).state.tags).toEqual(["x"]);
});
