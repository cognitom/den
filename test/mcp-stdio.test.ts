// `den mcp`（src/mcp/mcp-stdio.ts）。標準入出力の MCP を、den の Unix ソケットへ中継する。
import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DenError } from "../src/state/errors.ts";
import type { Manager } from "../src/manager.ts";
import { TOOLS_VERSION } from "../src/mcp/mcp.ts";
import { INSTRUCTIONS, initializeResult } from "../src/mcp/mcp-init.ts";
import { relayMcp, TOOLS_HEADER, UNREACHABLE_CODE } from "../src/mcp/mcp-stdio.ts";
import { handle, serveUnix } from "../src/api/server.ts";
import { MCP_TOOLS } from "../src/mcp/tools.ts";

const manager = {
  daemon: async () => ({ max_online: 10 }),
  personaDesk: { list: async () => [{ id: "a" }] },
  powerDesk: {
    turnOn: async (id: string) => {
      if (id === "full") throw new DenError("slots_full", "枠が一杯です");
      return { id, state: "running" };
    },
  },
  issueDesk: { setLater: async (repo: string, issue: unknown, later: unknown) => ({ repo, issue, later }) },
  queueDesk: { setActive: async (id: string, issue: unknown, active: unknown) => ({ id, issue, active }) },
} as unknown as Manager;

let dir: string;
let socket: string;
let server: { stop: (force?: boolean) => Promise<void> } | null;
let logSpy: ReturnType<typeof spyOn>;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "den-mcp-stdio-"));
  socket = join(dir, "den.sock");
  server = null;
  logSpy = spyOn(console, "log").mockImplementation(() => undefined);
});

afterEach(async () => {
  await server?.stop(true);
  logSpy.mockRestore();
  await rm(dir, { recursive: true, force: true });
});

const start = () => {
  server = serveUnix(socket, 10, (request) => handle(manager, request));
};

/** 標準入力に `text` を流して中継し、書いた行を JSON で返す。 */
async function relay(text: string | string[]): Promise<any[]> {
  const chunks = (Array.isArray(text) ? text : [text]).map((chunk) => new TextEncoder().encode(chunk));
  const input = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(chunk);
      controller.close();
    },
  });
  const lines: string[] = [];
  await relayMcp({ socket, input, write: (line) => lines.push(line) });
  for (const line of lines) expect(line).not.toContain("\n");
  return lines.map((line) => JSON.parse(line));
}

const message = (id: unknown, method: string, params?: unknown) => JSON.stringify({ jsonrpc: "2.0", id, method, params });
const byId = (messages: any[]) => Object.fromEntries(messages.map((m) => [String(m.id), m]));

test("initialize・tools/list・tools/call を Unix ソケットへ中継し、通知には何も書かない", async () => {
  start();
  const out = byId(
    await relay(
      [
        message(1, "initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "claude-code", version: "1" } }),
        JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }),
        message(2, "tools/list"),
        message(3, "tools/call", { name: "turn_on", arguments: { id: "a" } }),
        message(4, "tools/call", { name: "set_active", arguments: { id: "a", issue: 3, active: true } }),
        message(5, "tools/call", { name: "turn_on", arguments: { id: "full" } }),
        message(6, "tools/call", { name: "list_messages", arguments: { id: "a" } }),
      ].join("\n") + "\n",
    ),
  );
  expect(Object.keys(out).sort()).toEqual(["1", "2", "3", "4", "5", "6"]);
  expect(out["1"].result).toMatchObject({ protocolVersion: "2025-06-18", capabilities: { tools: { listChanged: true } }, serverInfo: { name: "den" } });
  expect(out["2"].result.tools.map((tool: { name: string }) => tool.name)).toEqual(MCP_TOOLS.map((tool) => tool.name));
  expect(out["3"].result.structuredContent).toEqual({ id: "a", state: "running" });
  expect(out["4"].result.structuredContent).toEqual({ id: "a", issue: 3, active: true });
  expect(out["5"].result).toMatchObject({ isError: true, structuredContent: { error: "slots_full" } });
  // コンソールだけのツールは MCP のエンドポイントに出さない
  expect(out["6"].error.code).toBe(-32602);
});

test("行が途中で切れて届いても、改行までを 1 つのメッセージとして送る。最後の行に改行がなくても送る", async () => {
  start();
  const line = message(1, "ping");
  const out = await relay([line.slice(0, 10), line.slice(10), "\n\n", message("b", "tools/list")]);
  expect(byId(out)["1"].result).toEqual({});
  expect(byId(out).b.result.tools).toHaveLength(MCP_TOOLS.length);
});

test("読めない JSON には den の返す JSON-RPC のエラーをそのまま書く", async () => {
  start();
  const [out] = await relay("{壊れた\n");
  expect(out).toMatchObject({ jsonrpc: "2.0", id: null, error: { code: -32700 } });
});

test("den が止まっていれば、id のあるメッセージに届かないことを返し、通知には何も書かない。initialize には den と同じレスポンスを自分で返す", async () => {
  const out = byId(
    await relay(
      [
        message(1, "initialize", { protocolVersion: "2025-06-18" }),
        JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }),
        message(2, "tools/list"),
        "{壊れた",
      ].join("\n"),
    ),
  );
  expect(Object.keys(out).sort()).toEqual(["1", "2", "null"]);
  expect(out["1"].result).toEqual(initializeResult({ protocolVersion: "2025-06-18" }));
  expect(out["1"].result.instructions).toBe(INSTRUCTIONS);
  for (const reply of [out["2"], out.null]) {
    expect(reply.error.code).toBe(UNREACHABLE_CODE);
    expect(reply.error.message).toContain(`den に接続できません（${socket}）`);
  }
});

test("den に届かないまま initialize に答えたら、つながったときに notifications/tools/list_changed を 1 回書く", async () => {
  const relay = openRelay(10);
  relay.push(message(1, "initialize", { protocolVersion: "2025-06-18" }), INITIALIZED);
  await until(() => relay.lines.length === 1);
  expect(relay.lines[0].result.instructions).toBe(INSTRUCTIONS);
  await Bun.sleep(60);
  expect(relay.lines.filter(isListChanged)).toHaveLength(0);
  await startVersioned("v1");
  await until(() => relay.lines.some(isListChanged));
  await Bun.sleep(60);
  await relay.finish();
  expect(relay.lines.filter(isListChanged)).toHaveLength(1);
});

test("den が受けた後に切れたら、届かないこととは分けて、途中で切れたことを返す", async () => {
  const listener = Bun.listen({ unix: socket, socket: { data: (client) => void client.end() } });
  try {
    const [out] = await relay(`${message(8, "tools/call", { name: "turn_on", arguments: { id: "a" } })}\n`);
    expect(out).toMatchObject({ id: 8, error: { code: UNREACHABLE_CODE } });
    expect(out.error.message).toContain("den からのレスポンスが途中で切れました");
    expect(out.error.message).not.toContain("den に接続できません");
  } finally {
    listener.stop(true);
  }
});

test("notifications/cancelled を受けたら、その id の送りかけを止め、レスポンスを書かない。ほかの id はそのまま返す", async () => {
  let started = 0;
  server = serveUnix(socket, 10, async (request) => {
    const body = (await request.json()) as { id?: unknown; method: string };
    if (body.method === "tools/call") {
      started++;
      return new Promise<Response>(() => undefined); // 答えない
    }
    return handle(manager, new Request("http://den/mcp", { method: "POST", body: JSON.stringify(body) }));
  });
  const encoder = new TextEncoder();
  let push!: (text: string) => void;
  let close!: () => void;
  const input = new ReadableStream<Uint8Array>({
    start(controller) {
      push = (text) => controller.enqueue(encoder.encode(text));
      close = () => controller.close();
    },
  });
  const lines: string[] = [];
  const done = relayMcp({ socket, input, write: (line) => lines.push(line) });
  push(`${message(9, "tools/call", { name: "turn_on", arguments: { id: "a" } })}\n${message(10, "ping")}\n`);
  while (started === 0 || lines.length === 0) await Bun.sleep(5);
  push(`${JSON.stringify({ jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: 9 } })}\n`);
  close();
  await done;
  expect(lines.map((line) => JSON.parse(line).id)).toEqual([10]);
});

/** ツールのバージョンを `toolsVersion` にした den を立てる。立っていれば止めてから立て直す（den の起動し直し）。 */
const startVersioned = async (toolsVersion: string) => {
  await server?.stop(true);
  server = serveUnix(socket, 10, (request) => handle(manager, request, { toolsVersion }));
};

/** 標準入力を開いたまま中継する。`push` で行を流し、`finish` で閉じて終わりを待つ。 */
function openRelay(pollMs: number) {
  const encoder = new TextEncoder();
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  const input = new ReadableStream<Uint8Array>({ start: (c) => void (controller = c) });
  const lines: any[] = [];
  const done = relayMcp({ socket, input, pollMs, write: (line) => lines.push(JSON.parse(line)) });
  return {
    lines,
    push: (...messages: string[]) => controller.enqueue(encoder.encode(messages.map((m) => `${m}\n`).join(""))),
    finish: async () => {
      controller.close();
      await done;
    },
  };
}

const INITIALIZED = JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" });
const isListChanged = (m: any) => m.method === "notifications/tools/list_changed";
const until = async (ok: () => boolean) => {
  for (let i = 0; i < 400 && !ok(); i++) await Bun.sleep(5);
  expect(ok()).toBe(true);
};

test("den は /mcp と /health のレスポンスにツールのバージョンを付け、ほかのレスポンスには付けない", async () => {
  start();
  const health = await fetch("http://den/health", { unix: socket });
  expect(health.headers.get(TOOLS_HEADER)).toBe(TOOLS_VERSION);
  const mcp = await fetch("http://den/mcp", { unix: socket, method: "POST", body: message(1, "ping") });
  expect(mcp.headers.get(TOOLS_HEADER)).toBe(TOOLS_VERSION);
  const personas = await fetch("http://den/personas", { unix: socket });
  expect(personas.headers.get(TOOLS_HEADER)).toBeNull();
});

test("中継のレスポンスでツールのバージョンが変わったと分かったら、notifications/tools/list_changed を 1 回だけ書く", async () => {
  await startVersioned("v1");
  const relay = openRelay(60_000);
  relay.push(message(1, "initialize", { protocolVersion: "2025-06-18" }), INITIALIZED, message(2, "tools/list"));
  await until(() => relay.lines.length === 2);
  await startVersioned("v2");
  relay.push(message(3, "ping"));
  await until(() => relay.lines.length === 4);
  relay.push(message(4, "ping"), message(5, "tools/list"));
  await until(() => relay.lines.length === 6);
  await relay.finish();
  expect(relay.lines.map((m) => String(m.id ?? m.method)).sort()).toEqual(["1", "2", "3", "4", "5", "notifications/tools/list_changed"]);
  expect(relay.lines.filter(isListChanged)).toHaveLength(1);
});

test("問い合わせでツールのバージョンの変化に気付く。バージョンが変わらなければ書かない", async () => {
  await startVersioned("v1");
  const relay = openRelay(10);
  relay.push(message(1, "initialize", { protocolVersion: "2025-06-18" }), INITIALIZED);
  await until(() => relay.lines.length === 1);
  await Bun.sleep(100); // 何度か問い合わせる
  expect(relay.lines.filter(isListChanged)).toHaveLength(0);
  await startVersioned("v2");
  await until(() => relay.lines.some(isListChanged));
  await Bun.sleep(100);
  await relay.finish();
  expect(relay.lines.filter(isListChanged)).toHaveLength(1);
});

test("den が止まっている間は書かず、つながり直してバージョンが変わっていたら書く。同じバージョンで戻ったら書かない", async () => {
  await startVersioned("v1");
  const relay = openRelay(10);
  relay.push(message(1, "initialize", { protocolVersion: "2025-06-18" }), INITIALIZED);
  await until(() => relay.lines.length === 1);
  // 同じバージョンで起動し直す
  await server!.stop(true);
  await Bun.sleep(60);
  await startVersioned("v1");
  await Bun.sleep(100);
  expect(relay.lines.filter(isListChanged)).toHaveLength(0);
  // 新しいバージョンで起動し直す
  await server!.stop(true);
  relay.push(message(2, "ping"));
  await until(() => relay.lines.some((m) => m.id === 2));
  expect(relay.lines.find((m) => m.id === 2).error.code).toBe(UNREACHABLE_CODE);
  await Bun.sleep(60);
  expect(relay.lines.filter(isListChanged)).toHaveLength(0);
  await startVersioned("v2");
  await until(() => relay.lines.some(isListChanged));
  await Bun.sleep(60);
  await relay.finish();
  expect(relay.lines.filter(isListChanged)).toHaveLength(1);
});

test("ヘッダーのないレスポンス（den の外で返した 413 など）ではバージョンを見ない", async () => {
  let bare = false;
  server = serveUnix(socket, 10, async (request) => (bare ? new Response("too large", { status: 413 }) : handle(manager, request, { toolsVersion: "v1" })));
  const relay = openRelay(60_000);
  relay.push(message(1, "initialize", { protocolVersion: "2025-06-18" }), INITIALIZED);
  await until(() => relay.lines.length === 1);
  bare = true;
  relay.push(message(2, "ping"));
  await until(() => relay.lines.length === 2);
  bare = false;
  relay.push(message(3, "ping"));
  await until(() => relay.lines.length === 3);
  await relay.finish();
  expect(relay.lines.filter(isListChanged)).toHaveLength(0);
  expect(relay.lines.find((m) => m.id === 2).error.message).toContain("HTTP 413");
});

test("セッションが初期化を終える前にバージョンが変わっても書かない", async () => {
  await startVersioned("v1");
  const relay = openRelay(60_000);
  relay.push(message(1, "initialize", { protocolVersion: "2025-06-18" }));
  await until(() => relay.lines.length === 1);
  await startVersioned("v2");
  relay.push(message(2, "ping"));
  await until(() => relay.lines.length === 2);
  await relay.finish();
  expect(relay.lines.filter(isListChanged)).toHaveLength(0);
});

test("標準入力の読み取りが投げても、問い合わせを止めて終わる", async () => {
  let polled = 0;
  const input = new ReadableStream<Uint8Array>({ pull: () => Promise.reject(new Error("読めない")) });
  const counting = serveUnix(join(dir, "count.sock"), 10, async () => {
    polled++;
    return new Response(null, { headers: { [TOOLS_HEADER]: "v1" } });
  });
  try {
    await expect(relayMcp({ socket: join(dir, "count.sock"), input, pollMs: 10, write: () => undefined })).rejects.toThrow("読めない");
    await Bun.sleep(30);
    const after = polled;
    await Bun.sleep(60);
    expect(polled).toBe(after);
  } finally {
    await counting.stop(true);
  }
});

test("den のレスポンスが JSON-RPC でなければ（404 など）、分かる失敗を返す", async () => {
  server = serveUnix(socket, 10, async () => Response.json({ error: "not_found", message: "見つかりません: /mcp" }, { status: 404 }));
  const [out] = await relay(`${message(7, "tools/list")}\n`);
  expect(out).toMatchObject({ id: 7, error: { code: UNREACHABLE_CODE } });
  expect(out.error.message).toContain("HTTP 404");
});
