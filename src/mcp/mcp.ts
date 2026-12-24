import { createHash } from "node:crypto";
import { DenError } from "../state/errors.ts";
import type { Manager } from "../manager.ts";
import type { Args } from "../api/body.ts";
import { initializeResult } from "./mcp-init.ts";
import { callTool, MCP_TOOLS, offers } from "./tools.ts";

/** MCP のエンドポイントのツールのバージョン（ヘッダーの `Den-Tools` の値）。`tools/list` の内容（名前・説明・引数の形）から決まる。 */
export const TOOLS_VERSION = createHash("sha256").update(JSON.stringify(MCP_TOOLS)).digest("hex").slice(0, 16);

type RpcRequest = { jsonrpc?: unknown; id?: unknown; method?: unknown; params?: unknown };

/** 呼び出しの記録。`call` はリクエストの行に足す呼び出しの名前（`tools/call turn_on`。知らない method やツールは `?`）。 */
export type McpLog = { call?: string };

/** 記録にそのまま出す method。 */
const KNOWN_METHODS = new Set([
  "initialize",
  "ping",
  "tools/list",
  "tools/call",
  "resources/list",
  "prompts/list",
  "logging/setLevel",
  "notifications/initialized",
  "notifications/cancelled",
  "notifications/roots/list_changed",
]);

/** 記録に出す呼び出しの名前。知らない method やツールは内容を出さず `?`。 */
function callName(method: string, params: Args): string {
  if (!KNOWN_METHODS.has(method)) return "?";
  if (method !== "tools/call") return method;
  return `tools/call ${typeof params.name === "string" && offers("mcp", params.name) ? params.name : "?"}`;
}

/**
 * MCP のエンドポイント。Unix ソケットの `POST /mcp` で、JSON-RPC のメッセージを 1 つ受けて 1 つ返す（`den mcp` が標準入出力から中継する）。
 * 応答はすべて JSON で返し、セッションは持たない。出すツールは `MCP_TOOLS`（人格が会話で使うもの）。ブラウザから来たもの（Origin 付き）は受けない。
 */
export async function handleMcp(manager: Manager, request: Request, log: McpLog = {}): Promise<Response> {
  if (request.headers.get("origin") !== null) return new Response(null, { status: 403 });
  if (request.method !== "POST") return new Response(null, { status: 405, headers: { Allow: "POST" } });

  let message: RpcRequest;
  try {
    message = (await request.json()) as RpcRequest;
  } catch {
    return rpcError(null, -32700, "JSON を読めません", 400);
  }
  if (!message || typeof message !== "object" || Array.isArray(message) || message.jsonrpc !== "2.0" || typeof message.method !== "string") {
    return rpcError(null, -32600, "JSON-RPC のリクエストではありません", 400);
  }
  const params = (message.params && typeof message.params === "object" ? message.params : {}) as Args;
  log.call = callName(message.method, params);
  if (message.id === undefined) return new Response(null, { status: 202 }); // 通知

  switch (message.method) {
    case "initialize":
      return rpcResult(message.id, initializeResult(params));
    case "ping":
      return rpcResult(message.id, {});
    case "tools/list":
      return rpcResult(message.id, { tools: MCP_TOOLS });
    case "tools/call":
      return callMcpTool(manager, message.id, params);
    default:
      return rpcError(message.id, -32601, `知らないメソッドです: ${message.method}`);
  }
}

/** `callTool` を MCP のエンドポイントとして包み、MCP のツールの結果（`content` と `structuredContent`、失敗は `isError`）にする。MCP のエンドポイントに出さないツールは JSON-RPC のエラー。 */
async function callMcpTool(manager: Manager, id: unknown, params: Args): Promise<Response> {
  const name = params.name;
  const unknown = () => rpcError(id, -32602, `知らないツールです: ${String(name)}`);
  if (typeof name !== "string") return unknown();
  try {
    const result = await callTool(manager, "mcp", name, (params.arguments ?? {}) as Args);
    return rpcResult(id, { content: [{ type: "text", text: JSON.stringify(result) }], structuredContent: result });
  } catch (error) {
    if (error instanceof DenError && error.code === "unknown_tool") return unknown();
    if (!(error instanceof DenError)) {
      console.error(error);
      return rpcResult(id, { isError: true, content: [{ type: "text", text: "内部エラーです" }] });
    }
    return rpcResult(id, { isError: true, content: [{ type: "text", text: error.message }], structuredContent: { error: error.code, message: error.message } });
  }
}

function rpcResult(id: unknown, result: unknown): Response {
  return Response.json({ jsonrpc: "2.0", id, result });
}

function rpcError(id: unknown, code: number, message: string, status = 200): Response {
  return Response.json({ jsonrpc: "2.0", id, error: { code, message } }, { status });
}
