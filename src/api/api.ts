import { type Args, jsonObject } from "./body.ts";
import { DenError, errorResponse, failure } from "../state/errors.ts";
import type { Manager } from "../manager.ts";
import { callTool } from "../mcp/tools.ts";

const PREFIX = "/api/";

/** ボディを読み切れなかった（呼び出しが途中で切られた）。 */
class Aborted extends Error {}

export type ApiOptions = {
  /** 受ける Origin。Origin の付いたリクエストは、これになければ 403。省くと Origin の付いたものをすべて拒む。 */
  origins?: ReadonlySet<string>;
};

/**
 * ツールの API。`POST /api/<ツールの名前>` のボディの JSON を引数として `callTool` に渡し、結果の JSON を返す。出すツールは `PANEL_TOOLS`（コンソールが使うもの）。
 * 失敗は `{ error, message }` とステータスコードで返す。認証とボディの大きさの上限は、繋ぐエンドポイントが受け持つ。
 */
export async function handleApi(manager: Manager, request: Request, options: ApiOptions = {}): Promise<Response> {
  const origin = request.headers.get("origin");
  if (origin !== null && !options.origins?.has(origin)) return failure("forbidden", `受けない Origin です: ${origin}`, 403);
  const { pathname } = new URL(request.url);
  if (!pathname.startsWith(PREFIX)) return failure("not_found", `見つかりません: ${pathname}`, 404);
  if (request.method !== "POST") return failure("method_not_allowed", "POST で呼びます", 405, { Allow: "POST" });
  if (!isJson(request.headers.get("content-type"))) return failure("unsupported_media_type", "本文は application/json です", 415);
  try {
    const name = toolName(pathname.slice(PREFIX.length));
    return Response.json(await callTool(manager, "panel", name, await readArgs(request)));
  } catch (error) {
    if (error instanceof Aborted) return new Response(null, { status: 400 });
    return errorResponse(error);
  }
}

function isJson(contentType: string | null): boolean {
  return contentType?.split(";")[0]?.trim().toLowerCase() === "application/json";
}

function toolName(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    throw new DenError("unknown_tool", `知らないツールです: ${segment}`);
  }
}

/** ボディの JSON のオブジェクト。空なら引数なし。途中で切られたら `Aborted`。 */
async function readArgs(request: Request): Promise<Args> {
  let bytes: ArrayBuffer;
  try {
    bytes = await request.arrayBuffer();
  } catch {
    throw new Aborted();
  }
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    throw new DenError("invalid", "本文は UTF-8 です");
  }
  return text.trim() === "" ? {} : jsonObject(text);
}
