// コンソールの HTTP サーバー向けのインターフェース（panel/web-port.js）。ツールの呼び出し（call）、変化の通知（stream）、ログアウト、失敗の分け方、打ち切り。
import { expect, test } from "bun:test";
import { createWebPort } from "../panel/web-port.js";
import { withAnswers } from "../panel/initial.js";

/** /api の代用品。呼び出しを記録し、reply で答える。 */
function fakeApi() {
  const calls: { tool: string; input: unknown; signal?: AbortSignal | null }[] = [];
  let n = 0;
  let reply = (tool: string, _input: unknown): Response => Response.json({ tool, n });
  const fetch = async (url: string, init: RequestInit) => {
    const tool = decodeURIComponent(url.slice("/api/".length));
    calls.push({ tool, input: JSON.parse(String(init.body)), signal: init.signal });
    n++;
    return reply(tool, calls.at(-1)!.input);
  };
  return { calls, fetch, setReply: (fn: typeof reply) => { reply = fn; } };
}

/** ボディを書き足せる SSE のレスポンス。push で書き、end で閉じ、fail で切る。 */
function sseBody() {
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  const body = new ReadableStream<Uint8Array>({ start: (c) => { controller = c; } });
  const encoder = new TextEncoder();
  return {
    response: new Response(body, { headers: { "Content-Type": "text/event-stream" } }),
    push: (text: string) => controller.enqueue(encoder.encode(text)),
    end: () => controller.close(),
    fail: () => controller.error(new TypeError("network")),
  };
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 5));

test("call は /api/<ツール> に引数を送り、payload を返す", async () => {
  const api = fakeApi();
  const port = createWebPort({ fetch: api.fetch as never });
  const result = await port.call("turn_on", { id: "a" });
  expect(result).toEqual({ payload: { tool: "turn_on", n: 1 } });
  expect(api.calls[0]).toMatchObject({ tool: "turn_on", input: { id: "a" } });
  // キャッシュを持たない。同じ呼び出しも毎回 den に届く
  await port.call("list_personas");
  await port.call("list_personas");
  expect(api.calls.map((c) => c.tool)).toEqual(["turn_on", "list_personas", "list_personas"]);
});

test("失敗は code で分ける。ツールの失敗は tool_error、401 は needs_reauth でログインへ、届かなければ server_unavailable", async () => {
  const api = fakeApi();
  let unauthorized = 0;
  const port = createWebPort({ fetch: api.fetch as never, toLogin: () => unauthorized++ });
  api.setReply(() => Response.json({ error: "unknown_tool", message: "知らないツールです: x" }, { status: 404 }));
  await expect(port.call("x")).rejects.toMatchObject({ code: "tool_error", message: "知らないツールです: x" });
  api.setReply(() => Response.json({ error: "unauthorized", message: "" }, { status: 401 }));
  await expect(port.call("turn_on")).rejects.toMatchObject({ code: "needs_reauth" });
  expect(unauthorized).toBe(1);
  const down = createWebPort({ fetch: (async () => { throw new TypeError("network"); }) as never });
  await expect(down.call("turn_on")).rejects.toMatchObject({ code: "server_unavailable", retryable: true });
});

test("500 以上は、ボディに error があっても server_unavailable。tool_error は 4xx だけ", async () => {
  const api = fakeApi();
  const port = createWebPort({ fetch: api.fetch as never });
  api.setReply(() => Response.json({ error: "claude_failed", message: "起動できません" }, { status: 502 }));
  await expect(port.call("turn_on")).rejects.toEqual({ code: "server_unavailable", message: "起動できません", retryable: true });
  api.setReply(() => new Response("bad gateway", { status: 502 }));
  await expect(port.call("turn_on")).rejects.toEqual({ code: "server_unavailable", message: "HTTP 502", retryable: true });
  api.setReply(() => Response.json({ error: "conflict", message: "接続中です" }, { status: 409 }));
  await expect(port.call("turn_on")).rejects.toMatchObject({ code: "tool_error", message: "接続中です" });
});

test("200 でもボディの JSON が読めなければ失敗。signal で止めた呼び出しと、読む途中で打ち切った呼び出しは cancelled", async () => {
  const api = fakeApi();
  api.setReply(() => new Response("<html>", { status: 200 }));
  const port = createWebPort({ fetch: api.fetch as never });
  await expect(port.call("list_work", { repo: "den" })).rejects.toMatchObject({ code: "upstream_error", message: "den の返事を読めません" });

  const waiting = createWebPort({
    fetch: ((_url: string, init: RequestInit) => new Promise((_, reject) => init.signal!.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError"))))) as never,
  });
  const controller = new AbortController();
  const call = waiting.call("get_persona", { id: "a" }, { signal: controller.signal });
  controller.abort();
  await expect(call).rejects.toMatchObject({ code: "cancelled" });

  // ボディの途中で止まるレスポンス。fetch と同じく、signal が止まったらボディの読み込みも失敗する
  const stalled = createWebPort({
    fetch: (async (_url: string, init: RequestInit) => new Response(new ReadableStream({
      start: (c) => {
        c.enqueue(new TextEncoder().encode('{"a":'));
        init.signal!.addEventListener("abort", () => c.error(new DOMException("aborted", "AbortError")));
      },
    }))) as never,
  });
  const reading = new AbortController();
  const half = stalled.call("get_persona", {}, { signal: reading.signal });
  reading.abort();
  await expect(half).rejects.toMatchObject({ code: "cancelled" });
});

test("stream は /api/events にリビジョンをクエリで付けて GET し、名前のある通知を onEvent、合図を onBeat に渡す。den が閉じたら解決する", async () => {
  const sse = sseBody();
  const sent: { url: string; init: RequestInit }[] = [];
  const port = createWebPort({ fetch: (async (url: string, init: RequestInit) => { sent.push({ url, init }); return sse.response; }) as never });
  const got: Array<[string, unknown]> = [];
  let beats = 0;
  const done = port.stream({ id: "den--a b", events: 12, work: undefined, messages: null, messages_epoch: 0 }, { onEvent: (type, data) => got.push([type, data]), onBeat: () => beats++ });
  await flush();
  expect(sent[0]!.url).toBe("/api/events?id=den--a+b&events=12&messages_epoch=0");
  expect(sent[0]!.init).toMatchObject({ credentials: "same-origin", cache: "no-store" });
  // 通知の区切りが 2 つの塊にまたがっても、改行が \r\n でも読む。複数の data: は改行でつなぐ
  sse.push(": den\n\nevent: hello\ndata: {\"heartbeat\":15000}\n\nevent: per");
  sse.push("sona\r\ndata: {\"id\":\r\ndata: \"a\"}\r\n\r\n:\n\n");
  // JSON で読めない通知は捨てる
  sse.push("event: work\ndata: {bad\n\n");
  // \r\n の \r と \n が別の塊に分かれても、空行を増やさない（通知を途中で切らない）
  sse.push("event: messages\r");
  sse.push("\ndata: {\"n\":1}\r");
  sse.push("\n\r");
  sse.push("\n");
  await flush();
  expect(got).toEqual([["hello", { heartbeat: 15000 }], ["persona", { id: "a" }], ["messages", { n: 1 }]]);
  expect(beats).toBe(2);
  sse.end();
  await done;
});

test("stream がつなげない、途中で切れた、ログインが切れたら PortError。signal で止めたら cancelled", async () => {
  const down = createWebPort({ fetch: (async () => { throw new TypeError("network"); }) as never });
  await expect(down.stream({ id: "a" }, {})).rejects.toMatchObject({ code: "server_unavailable" });

  let moved = 0;
  const unauthorized = createWebPort({ fetch: (async () => Response.json({ error: "unauthorized", message: "ログインしてください" }, { status: 401 })) as never, toLogin: () => moved++ });
  await expect(unauthorized.stream({ id: "a" }, {})).rejects.toMatchObject({ code: "needs_reauth" });
  expect(moved).toBe(1);

  const missing = createWebPort({ fetch: (async () => Response.json({ error: "not_found", message: "いません" }, { status: 404 })) as never });
  await expect(missing.stream({ id: "a" }, {})).rejects.toMatchObject({ code: "tool_error", message: "いません" });

  const cut = sseBody();
  const dropped = createWebPort({ fetch: (async () => cut.response) as never });
  const reading = dropped.stream({ id: "a" }, {});
  await flush();
  cut.fail();
  await expect(reading).rejects.toMatchObject({ code: "server_unavailable" });

  const held = sseBody();
  const controller = new AbortController();
  const stopped = createWebPort({
    fetch: (async (_url: string, init: RequestInit) => {
      init.signal!.addEventListener("abort", () => held.fail());
      return held.response;
    }) as never,
  });
  const open = stopped.stream({ id: "a" }, { signal: controller.signal });
  await flush();
  controller.abort();
  await expect(open).rejects.toMatchObject({ code: "cancelled" });
});

test("logout は /logout に POST し（303 は追わない）、ログインの画面へ移す。断られたら（4xx）移らずに reject、届かないか 500 以上なら移す", async () => {
  const sent: { url: string; init: RequestInit }[] = [];
  let answer: () => Promise<Response> = async () => new Response(null, { status: 200 });
  let moved = 0;
  const port = createWebPort({ fetch: (async (url: string, init: RequestInit) => { sent.push({ url, init }); return answer(); }) as never, toLogin: () => moved++ });
  await port.logout();
  expect(sent[0]).toMatchObject({ url: "/logout", init: { method: "POST", credentials: "same-origin", redirect: "manual" } });
  expect(moved).toBe(1);
  answer = async () => Response.json({ error: "forbidden", message: "受けない Origin です" }, { status: 403 });
  await expect(port.logout()).rejects.toMatchObject({ code: "tool_error" });
  expect(moved).toBe(1);
  answer = async () => new Response(null, { status: 502 });
  await port.logout();
  expect(moved).toBe(2);
  answer = async () => { throw new TypeError("network"); };
  await port.logout();
  expect(moved).toBe(3);
});

test("埋め込んだツールの答え（withAnswers）は、同じツールと引数（キーの順によらない）の呼び出しに 1 回だけ返し、ほかと 2 回目と drop の後は den に届ける", async () => {
  const api = fakeApi();
  const port = withAnswers(createWebPort({ fetch: api.fetch as never }), [
    { name: "get_persona", input: { id: "den", events_only: true, limit: 1 }, result: { events: [{ seq: 3 }] } },
    { name: "get_persona", input: { id: "den", before: 9, limit: 5 }, result: { events: [] } },
    { name: "bad" },
  ]);
  expect(await port.call("get_persona", { limit: 1, events_only: true, id: "den" })).toEqual({ payload: { events: [{ seq: 3 }] } });
  expect(api.calls).toHaveLength(0);
  await port.call("get_persona", { id: "den", events_only: true, limit: 1 });
  expect(api.calls).toHaveLength(1);
  await port.call("get_persona", { id: "den", before: 9, limit: 4 });
  expect(api.calls).toHaveLength(2);
  port.drop();
  await port.call("get_persona", { id: "den", before: 9, limit: 5 });
  expect(api.calls).toHaveLength(3);
  expect(typeof port.stream).toBe("function");
  // 答えがなければ、そのまま den に届ける
  const plain = withAnswers(createWebPort({ fetch: api.fetch as never }), undefined);
  await plain.call("list_work", { repo: "den" });
  expect(api.calls).toHaveLength(4);
});

test("den のマイグレーションが止まった（503 の halted）ら、call でも stream でも 1 回だけ読み直す。ほかの 503 では読み直さない", async () => {
  let reloads = 0;
  const halted = async () => Response.json({ error: "halted", message: "den の更新が止まっています" }, { status: 503 });
  const port = createWebPort({ fetch: halted as never, toHalted: () => reloads++ });
  await expect(port.call("list_personas")).rejects.toMatchObject({ code: "server_unavailable" });
  await port.call("list_personas").catch(() => undefined);
  await port.stream({}, {}).catch(() => undefined);
  expect(reloads).toBe(1);
  let others = 0;
  const busy = createWebPort({ fetch: (async () => Response.json({ error: "internal", message: "x" }, { status: 503 })) as never, toHalted: () => others++ });
  await busy.call("list_personas").catch(() => undefined);
  expect(others).toBe(0);
});
