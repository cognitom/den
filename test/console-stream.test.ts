// 新しいコンソール（console/stream.ts）の SSE の読み方。通知を預かった結果に入れ、切れたらつなぎ直して home と repo を読み直させる。
import { expect, spyOn, test } from "bun:test";
import { QueryClient } from "@tanstack/react-query";
import type { Port, StreamHandlers } from "../console/port.ts";
import { applyEvent, follow, holdRepoChanges, type Link } from "../console/stream.ts";

/** SSE だけを読む確かめでは呼ばないツール。 */
const noCall: Port["call"] = async () => {
  throw { code: "tool_error", message: "呼ばない" };
};

test("personas と work は中身を預け、home と repo は読み直させる", () => {
  const client = new QueryClient();
  client.setQueryData(["home"], 1);
  client.setQueryData(["repo", "den"], 1);
  client.setQueryData(["repo", "web"], 1);
  applyEvent(client, "den", "personas", { personas: [{ id: "den" }] });
  applyEvent(client, "den", "work", { repo: "den", issues: [] });
  applyEvent(client, "den", "home", { events: 2 });
  applyEvent(client, "den", "repo", { repo: "den", events: [] });
  expect(client.getQueryData(["personas"])).toEqual({ personas: [{ id: "den" }] });
  expect(client.getQueryData(["work", "den"])).toEqual({ repo: "den", issues: [] });
  expect(client.getQueryState(["home"])?.isInvalidated).toBe(true);
  expect(client.getQueryState(["repo", "den"])?.isInvalidated).toBe(true);
  expect(client.getQueryState(["repo", "web"])?.isInvalidated).toBe(false);
});

test("repo の書き換えと届き方の変わったメッセージは、手元の記録に当ててから読み直させる", () => {
  const client = new QueryClient();
  const old = { seq: 1, at: 1, kind: "talk", text: "古い", digest: "前" };
  client.setQueryData(["repo", "den"], { events: [{ seq: 5, at: 5, kind: "tool", text: "新しい" }, old], more: true });
  applyEvent(client, "den", "repo", { repo: "den", after: 5, events: [], updated: [], edits: [{ seq: 1, rev: 3, digest: "後" }] });
  const got = client.getQueryData<{ events: { seq: number; digest?: string; edit_rev?: number }[]; more: boolean }>(["repo", "den"]);
  expect(got?.events.find((e) => e.seq === 1)).toMatchObject({ digest: "後", edit_rev: 3 });
  expect(got?.more).toBe(true);
  expect(client.getQueryState(["repo", "den"])?.isInvalidated).toBe(true);
});

test("repo が差分でなく送り直し（after が null）なら、読み足した古いページも捨てて置き換える", () => {
  const client = new QueryClient();
  client.setQueryData(["repo", "den"], { events: [{ seq: 5, at: 5, kind: "tool", text: "新しい" }, { seq: 1, at: 1, kind: "talk", text: "古い", digest: "前" }], more: false });
  applyEvent(client, "den", "repo", { repo: "den", after: null, events: [{ seq: 6, at: 6, kind: "tool", text: "今" }, { seq: 5, at: 5, kind: "tool", text: "新しい" }, { seq: 4 }], more: true });
  expect(client.getQueryData(["repo", "den"])).toEqual({ events: [{ seq: 6, at: 6, kind: "tool", text: "今" }, { seq: 5, at: 5, kind: "tool", text: "新しい" }], more: true, gen: 1 });
  expect(client.getQueryState(["repo", "den"])?.isInvalidated).toBe(true);
});

test("古い記録を読み足している間に届いた repo の差分はためて返し、止めた後はためない", () => {
  const client = new QueryClient();
  client.setQueryData(["repo", "den"], { events: [], more: true });
  const stop = holdRepoChanges("den");
  const edit = { repo: "den", after: 5, events: [], updated: [], edits: [{ seq: 1, rev: 3, digest: "後" }] };
  applyEvent(client, "den", "repo", edit);
  applyEvent(client, "den", "repo", { repo: "web", after: 5, events: [] });
  expect(stop()).toEqual([edit]);
  const again = holdRepoChanges("den");
  expect(again()).toEqual([]);
});

test("読み込みの途中に personas が届いたら、読み込みを止め、遅れて返った結果で上書きしない", async () => {
  const client = new QueryClient();
  let answer!: (value: unknown) => void;
  const loading = client.fetchQuery({ queryKey: ["personas"], queryFn: () => new Promise((resolve) => { answer = resolve; }) }).catch(() => null);
  await Promise.resolve();
  applyEvent(client, null, "personas", { personas: ["新しい"] });
  answer({ personas: ["古い"] });
  await loading;
  expect(client.getQueryData(["personas"])).toEqual({ personas: ["新しい"] });
});

test("切れたらつなぎ直し、2 回目のつながりで home と repo とリポジトリの一覧だけを読み直させる。ログインし直すときは offline にして止める", async () => {
  const client = new QueryClient();
  const queries: unknown[] = [];
  // 2 回目のつながりの hello の後の、預かったものの読み直しの印
  let second: Record<string, boolean | undefined> = {};
  let round = 0;
  const port: Port = {
    call: noCall,
    logout: async () => {},
    async stream(query, { onEvent }: StreamHandlers) {
      queries.push(query);
      round++;
      if (round === 3) throw { code: "needs_reauth", message: "ログインしてください" };
      onEvent?.("hello", { heartbeat: 1000 });
      if (round === 1) {
        onEvent?.("personas", { personas: [] });
        onEvent?.("work", { repo: "den" });
        client.setQueryData(["home"], 1);
        client.setQueryData(["repo", "den"], 1);
        client.setQueryData(["repos"], 1);
        throw { code: "server_unavailable", message: "den に届きません" };
      }
      const invalid = (key: string[]) => client.getQueryState(key)?.isInvalidated;
      second = { home: invalid(["home"]), repo: invalid(["repo", "den"]), repos: invalid(["repos"]), personas: invalid(["personas"]), work: invalid(["work", "den"]) };
    },
  };
  const links: Link[] = [];
  await follow(port, client, "den", (link) => links.push(link), new AbortController().signal);
  expect(second).toEqual({ home: true, repo: true, repos: true, personas: false, work: false });
  expect(queries).toEqual([{ repo: "den" }, { repo: "den" }, { repo: "den" }]);
  expect(links).toEqual(["open", "offline", "connecting", "open", "offline", "connecting", "offline"]);
}, 10_000);

test("PortError でない失敗（コンソールの不具合）は console.error に出し、つなぎ直しは続ける", async () => {
  const client = new QueryClient();
  const stop = new AbortController();
  const spy = spyOn(console, "error").mockImplementation(() => {});
  let round = 0;
  const port: Port = {
    call: noCall,
    logout: async () => {},
    async stream() {
      round++;
      if (round === 1) throw new TypeError("壊れた");
      stop.abort();
    },
  };
  try {
    await follow(port, client, null, () => {}, stop.signal);
    expect(round).toBe(2);
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy.mock.calls[0]?.[1]).toBeInstanceOf(TypeError);
  } finally {
    spy.mockRestore();
  }
}, 10_000);

test("hello が届く前に止まったつなぎも、決まった長さで見張ってつなぎ直す", async () => {
  const client = new QueryClient();
  const stop = new AbortController();
  const realTimeout = globalThis.setTimeout;
  // 見張りの長さ（30 秒）と、つなぎ直しの待ちを縮める
  const waits: number[] = [];
  const fast = spyOn(globalThis, "setTimeout").mockImplementation(((fn: () => void, ms?: number) => {
    waits.push(ms ?? 0);
    return realTimeout(fn, 1);
  }) as typeof setTimeout);
  let round = 0;
  const port: Port = {
    call: noCall,
    logout: async () => {},
    stream: (_query, { signal }) => {
      round++;
      // 何も送らないまま、止められるまで待つ
      const read = new Promise<void>((_, reject) => signal?.addEventListener("abort", () => reject({ code: "cancelled", message: "止めました" })));
      if (round === 2) stop.abort();
      return read;
    },
  };
  try {
    await follow(port, client, null, () => {}, stop.signal);
  } finally {
    fast.mockRestore();
  }
  expect(round).toBe(2);
  expect(waits[0]).toBe(30_000);
});

test("hello の合図の間隔が正の有限の数でなければ、決まった長さで見張り続ける", async () => {
  const client = new QueryClient();
  for (const heartbeat of [undefined, "x", Number.NaN, 0, -1, Number.POSITIVE_INFINITY]) {
    const stop = new AbortController();
    const waits: number[] = [];
    const realTimeout = globalThis.setTimeout;
    const spy = spyOn(globalThis, "setTimeout").mockImplementation(((fn: () => void, ms?: number) => {
      waits.push(ms ?? 0);
      return realTimeout(fn, 60_000);
    }) as typeof setTimeout);
    const port: Port = {
      call: noCall,
      logout: async () => {},
      stream: (_query, { onEvent, signal }) => {
        const read = new Promise<void>((_, reject) => signal?.addEventListener("abort", () => reject({ code: "cancelled", message: "止めました" })));
        onEvent?.("hello", { heartbeat });
        stop.abort();
        return read;
      },
    };
    try {
      await follow(port, client, null, () => {}, stop.signal);
    } finally {
      spy.mockRestore();
    }
    // 最初の見張りと、hello の後の見張り
    expect(waits).toEqual([30_000, 30_000]);
  }
});

test("ホームではリポジトリを付けずにつなぎ、止めたら終える", async () => {
  const client = new QueryClient();
  const stop = new AbortController();
  const queries: unknown[] = [];
  const port: Port = {
    call: noCall,
    logout: async () => {},
    stream: (query, { signal }) => {
      queries.push(query);
      const read = new Promise<void>((_, reject) => signal?.addEventListener("abort", () => reject({ code: "cancelled", message: "止めました" })));
      stop.abort();
      return read;
    },
  };
  await follow(port, client, null, () => {}, stop.signal);
  expect(queries).toEqual([{}]);
});
