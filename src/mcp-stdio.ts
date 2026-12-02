// `den mcp`。標準入出力で MCP を話し、メッセージを den の Unix ソケットの `POST /mcp` へ 1 つずつ中継する。

import { initializeResult } from "./mcp-init.ts";

/** den が `/mcp` と `/health` のレスポンスに付ける、MCP のエンドポイントのツールのバージョンのヘッダー。 */
export const TOOLS_HEADER = "Den-Tools";

/** den に届かない・レスポンスが途中で切れたときの JSON-RPC のエラーの番号（サーバの定義の範囲）。 */
export const UNREACHABLE_CODE = -32000;

/** den に送るときの User-Agent。den の記録に出る。 */
const USER_AGENT = "den-mcp";

/** つなぐ前の失敗（den が止まっている、ソケットがない）。これらのほかは、den が受けた後に切れたとみなす。 */
const CONNECT_ERRORS: ReadonlySet<string> = new Set(["FailedToOpenSocket", "ConnectionRefused", "ECONNREFUSED", "ENOENT"]);

export type RelayOptions = {
  /** den の Unix ソケット。 */
  socket: string;
  /** 標準入力。1 行が JSON-RPC のメッセージ 1 つ。 */
  input: ReadableStream<Uint8Array>;
  /** 標準出力に 1 行（JSON-RPC のメッセージ 1 つ）を書く。改行は書く側が足す。 */
  write: (line: string) => void;
  /** den にツールのバージョンを問い合わせる間隔（ミリ秒）。既定は POLL_MS。 */
  pollMs?: number;
};

/** den にツールのバージョンを問い合わせる既定の間隔（ミリ秒）。セッションの数だけ den を叩くので、長めにとる。 */
export const POLL_MS = 60_000;

/** バージョンの問い合わせを待つ上限（ミリ秒）。 */
const POLL_TIMEOUT_MS = 5_000;

const LIST_CHANGED = JSON.stringify({ jsonrpc: "2.0", method: "notifications/tools/list_changed" });

type Message = { jsonrpc?: unknown; id?: unknown; method?: unknown; params?: unknown };

/** den のレスポンスから見たツールのバージョン。バージョンが変わったら、初期化を終えたセッションに `notifications/tools/list_changed` を 1 回書く。 */
class ToolsWatch {
  /** 最後に見たバージョン。まだ見ていなければ null。 */
  private known: string | null = null;
  /** セッションが `notifications/initialized` を送ったか。 */
  initialized = false;
  /** den に届かず、`initialize` に自分で答えたか。答えた後に初めてバージョンを見たら、ツールが変わったとして知らせる（届かない間の `tools/list` は失敗しているため）。 */
  answeredOffline = false;
  constructor(private readonly write: (line: string) => void) {}

  /** レスポンスのヘッダーを受けた時点で呼ぶ（届いた順に見るため）。ヘッダーのないレスポンス（den の外で返した 413 など）ではバージョンを見ない。 */
  see(response: Response): void {
    const version = response.headers.get(TOOLS_HEADER);
    if (version === null || this.known === version) return;
    const changed = this.known !== null || this.answeredOffline;
    this.known = version;
    if (changed && this.initialized) this.write(LIST_CHANGED);
  }
}

/**
 * 標準入力が閉じるまで中継する。メッセージは届いた順に送り、レスポンスは届いた順に書く（id で対応づく）。
 * den のレスポンスが 202（通知）なら何も書かない。den に届かない・レスポンスが途中で切れたときは、id のあるメッセージにだけ JSON-RPC のエラーで返す。
 * ただし den に届かないときの `initialize` には、den と同じレスポンス（instructions 付き）を自分で返す。
 * `notifications/cancelled` を受けたら、その id の送りかけを止め、レスポンスを書かない。
 * 中継のレスポンスと一定の間隔の問い合わせで den のツールのバージョンを見て、変わったら `notifications/tools/list_changed` を書く。
 */
export async function relayMcp(options: RelayOptions): Promise<void> {
  const watch = new ToolsWatch(options.write);
  const stopPolling = poll(options, watch);
  const pending = new Set<Promise<void>>();
  /** id（JSON にしたもの）ごとの送りかけ。 */
  const running = new Map<string, AbortController>();
  const send = (line: string) => {
    const message = parse(line);
    if (message?.method === "notifications/initialized") watch.initialized = true;
    if (message?.method === "notifications/cancelled") {
      const requestId = (message.params as { requestId?: unknown } | null | undefined)?.requestId;
      if (requestId !== undefined) running.get(JSON.stringify(requestId))?.abort();
    }
    const key = message && message.id !== undefined && message.method !== undefined ? JSON.stringify(message.id) : null;
    const controller = new AbortController();
    if (key !== null) running.set(key, controller);
    const task = relayOne(options, watch, line, message, controller.signal).finally(() => {
      pending.delete(task);
      if (key !== null && running.get(key) === controller) running.delete(key);
    });
    pending.add(task);
  };
  try {
    const decoder = new TextDecoder();
    let buffer = "";
    for await (const chunk of options.input) {
      buffer += decoder.decode(chunk, { stream: true });
      let at: number;
      while ((at = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, at).trim();
        buffer = buffer.slice(at + 1);
        if (line) send(line);
      }
    }
    buffer += decoder.decode();
    if (buffer.trim()) send(buffer.trim());
    await Promise.all(pending);
  } finally {
    stopPolling();
  }
}

/** 一定の間隔で den の `GET /health` を問い合わせ、レスポンスのツールのバージョンを見る。届かなければ何もしない。返すのは止める関数。 */
function poll(options: RelayOptions, watch: ToolsWatch): () => void {
  const controller = new AbortController();
  let busy = false;
  const tick = async () => {
    if (busy) return;
    busy = true;
    try {
      const response = await fetch("http://den/health", {
        unix: options.socket,
        headers: { "User-Agent": USER_AGENT },
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(POLL_TIMEOUT_MS)]),
      });
      if (!controller.signal.aborted) watch.see(response);
      await response.arrayBuffer().catch(() => undefined);
    } catch {
      // den が止まっている間は見ない。つながり直したときにバージョンを比べる
    } finally {
      busy = false;
    }
  };
  const timer = setInterval(() => void tick(), options.pollMs ?? POLL_MS);
  return () => {
    clearInterval(timer);
    controller.abort();
  };
}

/** JSON のオブジェクトとして読む。読めなければ null。 */
function parse(text: string): Message | null {
  try {
    const value = JSON.parse(text) as unknown;
    return value && typeof value === "object" && !Array.isArray(value) ? (value as Message) : null;
  } catch {
    return null;
  }
}

async function relayOne(options: RelayOptions, watch: ToolsWatch, line: string, message: Message | null, signal: AbortSignal): Promise<void> {
  let response: Response;
  try {
    response = await fetch("http://den/mcp", {
      unix: options.socket,
      method: "POST",
      headers: { "Content-Type": "application/json", "User-Agent": USER_AGENT },
      body: line,
      signal,
    });
  } catch (error) {
    if (signal.aborted) return;
    const code = (error as { code?: unknown } | null)?.code;
    const unreached = typeof code === "string" && CONNECT_ERRORS.has(code);
    // den の再起動中に始まったセッションにもルール（instructions）が渡るよう、initialize には自分で答える
    if (unreached && message?.method === "initialize" && message.id !== undefined) {
      watch.answeredOffline = true;
      const params = (message.params && typeof message.params === "object" ? message.params : {}) as { protocolVersion?: unknown };
      options.write(JSON.stringify({ jsonrpc: "2.0", id: message.id, result: initializeResult(params) }));
      return;
    }
    reply(options, message, unreached ? unreachable(options.socket) : CUT);
    return;
  }
  watch.see(response);
  let text: string;
  try {
    text = await response.text();
  } catch {
    if (!signal.aborted) reply(options, message, CUT);
    return;
  }
  if (signal.aborted || response.status === 202) return;
  // den の MCP のエンドポイントは、レスポンスをいつも JSON-RPC のメッセージで返す（読めない JSON への -32700 なども）
  if (parse(text)?.jsonrpc === "2.0") {
    options.write(text.trim());
    return;
  }
  reply(options, message, `den が MCP のレスポンスを返しません（HTTP ${response.status}）。den のバージョンが古ければ、bun が PATH にあるシェルで just build（bun をコンテナに入れているなら、例えば polar shim just build）のあとに just restart`);
}

const unreachable = (socket: string) => `den に接続できません（${socket}）。den が動いているか確かめてください（den doctor）`;
const CUT = "den からのレスポンスが途中で切れました。呼び出しが済んだかは get_persona などで確かめてください";

/** id のあるメッセージに、JSON-RPC のエラーで返す。通知（id なし）には返さない。読めないメッセージには id を null で返す。 */
function reply(options: RelayOptions, message: Message | null, text: string): void {
  if (message && message.id === undefined) return;
  const id = message ? message.id : null;
  options.write(JSON.stringify({ jsonrpc: "2.0", id, error: { code: UNREACHABLE_CODE, message: text } }));
}
