import { received, requestLine } from "../web/access-log.ts";
import { type Args, jsonObject } from "./body.ts";
import { DenError, errorResponse, failure } from "../state/errors.ts";
import type { Manager } from "../manager.ts";
import { handleMcp, type McpLog, TOOLS_VERSION } from "../mcp/mcp.ts";
import { TOOLS_HEADER } from "../mcp/mcp-stdio.ts";
import { NOTICES_WAIT_MS } from "../desk/notice-desk.ts";
import { splitFrom } from "../desk/power-desk.ts";
import { groupArg } from "../config/profile.ts";
import type { ReposFile } from "../config/repos.ts";


/**
 * Unix ソケットで待ち受ける。
 *
 * Unix ソケットでは server.timeout(request, n) で延びず、既定の 10 秒で切れる。
 * idleTimeout は効く（Bun 1.4.2 で確認）が、型が Unix ソケットに許していないので、型を広げて渡す。
 * Bun を上げて効かなくなったら、test/server.test.ts のテストが失敗する。
 */
export function serveUnix(socket: string, idleTimeout: number, fetch: (request: Request) => Promise<Response>) {
  const options = { unix: socket, idleTimeout, fetch };
  return Bun.serve(options as unknown as Parameters<typeof Bun.serve>[0]);
}

export type Options = {
  /** `POST /restart` で呼ぶ。応答を返したあとに den を終わらせる。渡さなければ経路はない。 */
  restart?: () => void;
  /** コンソールの URL のオリジン。`GET /personas` の `daemon.web_origin` に返す。渡さなければ null。 */
  webOrigin?: string | null;
  /** `/mcp` と `/health` のレスポンスのヘッダー `Den-Tools` に付けるツールのバージョン。渡さなければ TOOLS_VERSION。 */
  toolsVersion?: string;
  /** den の設定ファイル `repos.json`。`POST /repos` と `POST /repos/scan` で足す。渡さなければ経路はない。 */
  repos?: ReposFile;
};

/** ヘッダーにツールのバージョンを付けるエンドポイント。`den mcp` がこのバージョンを見る。 */
const VERSIONED_PATHS: ReadonlySet<string> = new Set(["/mcp", "/health"]);

/** 管理 API のリクエストを処理する。`/mcp` と `/health` のレスポンスには MCP のエンドポイントのツールのバージョン（`Den-Tools`）を付ける。 */
export async function handle(manager: Manager, request: Request, options: Options = {}): Promise<Response> {
  const response = await respond(manager, request, options);
  if (VERSIONED_PATHS.has(new URL(request.url).pathname)) response.headers.set(TOOLS_HEADER, options.toolsVersion ?? TOOLS_VERSION);
  return response;
}

async function respond(manager: Manager, request: Request, options: Options): Promise<Response> {
  try {
    const { pathname } = new URL(request.url);
    if (pathname === "/mcp") return await mcp(manager, request);
    if (options.restart && request.method === "POST" && pathname === "/restart") {
      options.restart();
      return Response.json({ ok: true });
    }
    if (options.repos && request.method === "POST" && pathname === "/repos") {
      const body = await readBody(request);
      if (typeof body.repo !== "string" || typeof body.dir !== "string") throw new DenError("invalid", "repo と dir は文字列です");
      return Response.json(await options.repos.add(body.repo, body.dir));
    }
    if (options.repos && request.method === "POST" && pathname === "/repos/scan") {
      const body = await readBody(request);
      if (typeof body.dir !== "string") throw new DenError("invalid", "dir は文字列です");
      return Response.json(await options.repos.scan(body.dir));
    }
    return Response.json(await route(manager, request, options.webOrigin ?? null));
  } catch (error) {
    return errorResponse(error);
  }
}

/**
 * 止まった den（マイグレーションが止まった。人格を起こさない）の管理 API。`GET /health` は `halted` にプロンプトを足して返し、
 * `POST /restart` はいつもどおり受ける。ほかは `halted`（503）で断る。
 */
export function handleHalted(request: Request, halt: string, options: Pick<Options, "restart"> = {}): Response {
  const { pathname } = new URL(request.url);
  if (request.method === "GET" && pathname === "/health") return Response.json({ ok: true, halted: halt });
  if (options.restart && request.method === "POST" && pathname === "/restart") {
    options.restart();
    return Response.json({ ok: true });
  }
  return failure("halted", `den の更新が止まっています: ${halt}`, 503);
}

/** MCP のエンドポイント（`den mcp` が中継する）。リクエストごとに、受けた時刻・`mcp`・メソッド・パス・ステータスコード・所要時間・呼び出しの名前・User-Agent を 1 行記録する。 */
async function mcp(manager: Manager, request: Request): Promise<Response> {
  const at = received();
  const log: McpLog = {};
  const response = await handleMcp(manager, request, log);
  console.log(requestLine(request, "/mcp", response.status, at, { prefix: "mcp", call: log.call }));
  return response;
}

async function route(manager: Manager, request: Request, webOrigin: string | null): Promise<unknown> {
  const { pathname } = new URL(request.url);
  const parts = pathname.split("/").filter(Boolean).map(decodeURIComponent);
  const { method } = request;

  // `parser` は解析（Worker）が動いているか、`transcripts` はトランスクリプトを読めていない人格と理由（`den doctor` が見る）
  if (method === "GET" && parts[0] === "health" && parts.length === 1) return { ok: true, parser: manager.parserHealth?.() ?? { ok: true }, transcripts: manager.transcriptDesk?.transcriptFailures() ?? [] };
  if (method === "GET" && parts[0] === "repos" && parts.length === 3 && parts[2] === "work") return manager.issueDesk.work(parts[1]!);
  // 連絡係が待つエンドポイント。まだ知らせていないお知らせを返す。`wait` は待つ秒数（既定 0。上限は NOTICES_WAIT_MS）。`gen` は待つコマンドを書いた連絡係のマーク（今の連絡係のものでなければ 410）
  if (method === "GET" && parts[0] === "notices" && parts.length === 1) {
    const params = new URL(request.url).searchParams;
    const wait = Number(params.get("wait") ?? 0);
    if (!Number.isFinite(wait) || wait < 0) throw new DenError("invalid", "wait は 0 以上の秒数です");
    return manager.noticeDesk.notices(Math.min(wait * 1000, NOTICES_WAIT_MS), request.signal, params.get("gen"));
  }
  // フックの問い合わせ。マージ権の付け外し（set_merge）は HTTP サーバーの /api/ だけに出し、ここには出さない
  if (method === "POST" && parts[0] === "merge-check" && parts.length === 1) {
    const body = await readBody(request);
    if (typeof body.session_id !== "string" || typeof body.command !== "string") throw new DenError("invalid", "session_id と command は文字列です");
    return manager.mergeDesk.mergeCheck(body.session_id, body.command, typeof body.cwd === "string" ? body.cwd : null);
  }
  // フックのリクエスト。人格が gh や git push を使った後に、issue と PR を問い合わせ直す
  if (method === "POST" && parts[0] === "work-refresh" && parts.length === 1) {
    const body = await readBody(request);
    if (typeof body.session_id !== "string" || typeof body.command !== "string") throw new DenError("invalid", "session_id と command は文字列です");
    return manager.githubDesk.workRefresh(body.session_id, body.command, typeof body.cwd === "string" ? body.cwd : null, typeof body.output === "string" ? body.output : "", typeof body.tool_use_id === "string" && body.tool_use_id ? body.tool_use_id : null);
  }
  // 設定のバックアップ先（den backup）
  if (parts[0] === "backup") {
    if (method === "GET" && parts.length === 1) return manager.canonDesk.canonRemote();
    if (method === "POST" && parts.length === 2 && parts[1] === "connect") {
      const body = await readBody(request);
      if (typeof body.repo !== "string") throw new DenError("invalid", "repo は文字列です");
      return manager.canonDesk.connectCanon(body.repo, body.visibility);
    }
    if (method === "POST" && parts.length === 2 && parts[1] === "disconnect") return manager.canonDesk.disconnectCanon();
    if (method === "POST" && parts.length === 2 && parts[1] === "sync") return manager.canonDesk.setCanonSync((await readBody(request)).sync);
  }
  // スキルのエンドポイント。人格はボディの session（CLAUDE_CODE_SESSION_ID）で den が決める。URL を決まった形にして、スキルの allowed-tools に `*` を置かない
  if (method === "POST" && parts.length === 1 && parts[0] === "oyasumi") {
    // ボディが空（スキルの python3 が CLAUDE_CODE_SESSION_ID がなくて止まった）なら、session がないと返す
    const raw = await request.text().catch(() => "");
    const body = raw.trim() ? jsonObject(raw) : {};
    if (body.session === undefined || body.session === "") throw new DenError("invalid", "session がありません");
    if (typeof body.session !== "string") throw new DenError("invalid", "session は文字列です");
    const extra = Object.keys(body).find((key) => key !== "session");
    if (extra !== undefined) throw new DenError("invalid", `${extra} は受け付けません`);
    // ロックの外で人格を引き、ロックの中（oyasumi）で同じセッションのままかを確かめ直す
    return manager.napDesk.oyasumi(await manager.transcriptDesk.personaOfSession(body.session), undefined, body.session);
  }
  if (parts[0] !== "personas") throw new DenError("not_found", `見つかりません: ${pathname}`);
  if (method === "GET" && parts.length === 1) return { daemon: { ...(await manager.daemon()), web_origin: webOrigin }, personas: await manager.personaDesk.list() };

  const id = parts[1];
  if (!id) throw new DenError("not_found", `見つかりません: ${pathname}`);
  if (method === "GET" && parts.length === 2) return manager.eventDesk.get(id);

  if (method === "POST" && parts.length === 3) {
    if (parts[2] === "turn_on") return manager.powerDesk.turnOn(id);
    if (parts[2] === "turn_off") return manager.powerDesk.turnOff(id);
    if (parts[2] === "retire") return manager.powerDesk.retire(id);
    if (parts[2] === "diary") {
      const body = await readBody(request);
      if (typeof body.text !== "string") throw new DenError("invalid", "text は文字列です");
      // split は、担当を増やすときの引き継ぎの日記の受け取り番号（den が連絡係で頼んだもの）
      if (body.split !== undefined && typeof body.split !== "string") throw new DenError("invalid", "split は文字列です");
      return manager.napDesk.diary(id, body.text, body.split);
    }
    if (parts[2] === "oyasumi") {
      // ボディがなければ、保存した日記（den diary）で起こす。読み切れないボディは、空のボディとせずに断る
      const raw = await request.text().catch(() => null);
      if (raw === null) throw new DenError("invalid", "本文を読めません");
      const body = raw.trim() ? jsonObject(raw) : {};
      // ボディの text は、その日記を保存してから眠る
      if (body.text === undefined) return manager.napDesk.oyasumi(id);
      if (typeof body.text !== "string") throw new DenError("invalid", "text は文字列です");
      return manager.napDesk.oyasumi(id, body.text);
    }
    if (parts[2] === "split") {
      const body = await readBody(request);
      if (typeof body.name !== "string") throw new DenError("invalid", "name は文字列です");
      const brief = typeof body.brief === "string" ? body.brief : "";
      return manager.powerDesk.split(id, body.name, brief, splitFrom(body), groupArg(body.group));
    }
  }
  throw new DenError("not_found", `見つかりません: ${method} ${pathname}`);
}

async function readBody(request: Request): Promise<Args> {
  // 読み切れないボディも、読めない JSON と同じに扱う
  return jsonObject(await request.text().catch(() => ""));
}
