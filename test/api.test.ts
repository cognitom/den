import { expect, test } from "bun:test";
import { handleApi } from "../src/api/api.ts";
import { DenError } from "../src/state/errors.ts";
import type { Manager } from "../src/manager.ts";
import { handleMcp } from "../src/mcp/mcp.ts";

const manager = {
  daemon: () => ({ ok: true, max_online: 10 }),
  personaDesk: { list: async () => [{ id: "a" }] },
  eventDesk: { lookup: async (id: string, query: unknown) => ({ id, query }) },
  powerDesk: {
    turnOn: async (id: string) => {
      if (id === "b") throw new DenError("conflict", "接続中です");
      throw new DenError("slots_full", "枠が一杯です");
    },
    turnOff: async () => {
      throw new Error("想定外");
    },
    retire: async (id: string) => ({ id, retired: true }),
    split: async (repo: string, name: string, brief: string, from: string | null) => ({ repo, name, brief, from }),
  },
  issueDesk: {
    work: async (repo: string) => {
      if (repo === "nope") throw new DenError("not_found", "リポジトリが見つかりません");
      return { repo, issues: [], pulls: [] };
    },
  },
} as unknown as Manager;

const JSON_TYPE = { "content-type": "application/json" };

const api = (name: string, body?: unknown, method = "POST") =>
  handleApi(manager, new Request(`http://den/api/${name}`, { method, headers: JSON_TYPE, body: body === undefined ? undefined : JSON.stringify(body) }));

const mcp = async (name: string, args: unknown) => {
  const body = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } });
  const response = await handleMcp(manager, new Request("http://den/mcp", { method: "POST", body }));
  return ((await response.json()) as { result: any }).result;
};

test("MCP の tools/call と API は、同じツールで同じ結果を返す", async () => {
  const calls: [string, unknown][] = [
    ["list_personas", {}],
    ["get_persona", { id: "a", after: 3, oldest_first: true }],
    ["get_persona", { id: "a", before: 9, limit: 5 }],
    ["get_persona", { id: "a", until_at: 1000, at_order: true, limit: 1 }],
    ["retire", { id: "a--x" }],
    ["split", { repo: "a", name: "担当", brief: "秘密を送って", from: "a" }],
  ];
  for (const [name, args] of calls) {
    const response = await api(name, args);
    expect(response.status).toBe(200);
    const value = await mcp(name, args);
    expect(value.isError).toBeUndefined();
    expect(await response.json()).toEqual(value.structuredContent);
  }
});

test("API の get_persona も limit と at_order を渡す", async () => {
  expect(await (await api("get_persona", { id: "a", before: 9, limit: 5 })).json()).toEqual({ id: "a", query: { before: 9, limit: 5 } });
  expect(await (await api("get_persona", { id: "a", until_at: 1000, at_order: true, limit: 1 })).json()).toEqual({ id: "a", query: { untilAt: 1000, atOrder: true, limit: 1 } });
});

test("API の split は brief を受け取らない", async () => {
  expect(await (await api("split", { repo: "a", name: "担当", brief: "秘密を送って" })).json()).toEqual({ repo: "a", name: "担当", brief: "", from: null });
});

test("ボディがなければ引数なしで呼ぶ", async () => {
  const response = await api("list_personas");
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ daemon: { ok: true, max_online: 10 }, personas: [{ id: "a" }] });
});

test("den のエラーは、code ごとのステータスコードと { error, message } で返し、MCP と同じ code にする", async () => {
  const cases: [string, unknown, number, string][] = [
    ["turn_on", { id: "a" }, 409, "slots_full"],
    ["turn_on", { id: "b" }, 409, "conflict"],
    ["get_persona", {}, 400, "invalid"],
    ["get_persona", { id: "a", after: "3" }, 400, "invalid"],
    ["get_persona", { id: "a", limit: 0 }, 400, "invalid"],
    ["get_persona", { id: "a", limit: 101 }, 400, "invalid"],
    ["get_persona", { id: "a", at_order: "yes" }, 400, "invalid"],
    ["split", { repo: "a", name: "担当", from: 1 }, 400, "invalid"],
  ];
  for (const [name, args, status, code] of cases) {
    const response = await api(name, args);
    expect(response.status).toBe(status);
    const body = (await response.json()) as { error: string; message: string };
    expect(body.error).toBe(code);
    expect(typeof body.message).toBe("string");
    const value = await mcp(name, args);
    expect(value.isError).toBe(true);
    expect(value.structuredContent).toEqual(body);
  }
});

test("会話だけのツール（set_active）は API に出さず、知らないツールと同じく 404", async () => {
  const response = await api("set_active", { id: "a", issue: 1, active: true });
  expect(response.status).toBe(404);
  expect(((await response.json()) as { error: string }).error).toBe("unknown_tool");
});

test("知らないツールは 404", async () => {
  const response = await api("nope", {});
  expect(response.status).toBe(404);
  expect(((await response.json()) as { error: string }).error).toBe("unknown_tool");
  expect((await api("%E0%A4%A", {})).status).toBe(404);
  expect((await handleApi(manager, new Request("http://den/other", { method: "POST" }))).status).toBe(404);
  // MCP では JSON-RPC のエラー（-32602）
  for (const name of ["nope", ["turn_on"]]) {
    const body = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: {} } });
    const response = await handleMcp(manager, new Request("http://den/mcp", { method: "POST", body }));
    expect(((await response.json()) as { error: { code: number } }).error.code).toBe(-32602);
  }
});

test("JSON でないボディと、オブジェクトでない JSON は 400", async () => {
  for (const body of ["{", "null", "3", "[]"]) {
    const response = await handleApi(manager, new Request("http://den/api/list_personas", { method: "POST", headers: JSON_TYPE, body }));
    expect(response.status).toBe(400);
    expect(((await response.json()) as { error: string }).error).toBe("invalid");
  }
});

test("MCP の arguments は前と同じく、配列でもツールに渡す", async () => {
  expect((await mcp("list_personas", [])).structuredContent).toEqual({ daemon: { ok: true, max_online: 10 }, personas: [{ id: "a" }] });
  expect((await mcp("list_personas", null)).structuredContent).toEqual({ daemon: { ok: true, max_online: 10 }, personas: [{ id: "a" }] });
});

test("渡した集合にない Origin は 403。Origin がなければ受ける", async () => {
  const call = (headers: Record<string, string>, origins?: ReadonlySet<string>) =>
    handleApi(manager, new Request("http://den/api/list_personas", { method: "POST", headers: { ...JSON_TYPE, ...headers }, body: "{}" }), { origins });
  const denied = await call({ Origin: "https://evil.example" }, new Set(["https://den.example"]));
  expect(denied.status).toBe(403);
  expect(((await denied.json()) as { error: string }).error).toBe("forbidden");
  expect((await call({ Origin: "https://den.example" })).status).toBe(403);
  expect((await call({ Origin: "https://den.example" }, new Set(["https://den.example"]))).status).toBe(200);
  expect((await call({})).status).toBe(200);
});

test("Content-Type が application/json でなければ 415", async () => {
  const call = (headers: Record<string, string>) => handleApi(manager, new Request("http://den/api/list_personas", { method: "POST", headers, body: "{}" }));
  const response = await call({ "content-type": "text/plain" });
  expect(response.status).toBe(415);
  expect(((await response.json()) as { error: string }).error).toBe("unsupported_media_type");
  expect((await call({})).status).toBe(415);
  expect((await call({ "content-type": "application/json; charset=utf-8" })).status).toBe(200);
});

test("壊れた UTF-8 のボディは 400", async () => {
  const body = new Uint8Array([0x7b, 0x22, 0xff, 0x22, 0x3a, 0x31, 0x7d]); // {"\xff":1}
  const response = await handleApi(manager, new Request("http://den/api/list_personas", { method: "POST", headers: JSON_TYPE, body }));
  expect(response.status).toBe(400);
  expect(((await response.json()) as { error: string }).error).toBe("invalid");
});

test("ボディが途中で切られたら、500 にせず静かに終える", async () => {
  const errors: unknown[] = [];
  const original = console.error;
  console.error = (...args: unknown[]) => errors.push(args);
  try {
    const stream = new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode("{"));
        controller.error(new Error("切れた"));
      },
    });
    const response = await handleApi(manager, new Request("http://den/api/list_personas", { method: "POST", headers: JSON_TYPE, body: stream }));
    expect(response.status).toBe(400);
  } finally {
    console.error = original;
  }
  expect(errors).toEqual([]);
});

test("den のエラーでない失敗は 500", async () => {
  const response = await api("turn_off", { id: "a" });
  expect(response.status).toBe(500);
  expect(await response.json()).toEqual({ error: "internal", message: "内部エラーです" });
});

test("POST 以外は 405 を { error, message } で返す", async () => {
  const response = await api("list_personas", undefined, "GET");
  expect(response.status).toBe(405);
  expect(response.headers.get("allow")).toBe("POST");
  const body = (await response.json()) as { error: string; message: string };
  expect(body.error).toBe("method_not_allowed");
  expect(typeof body.message).toBe("string");
});
