// den とつなぐ約束の型と、HTTP で呼ぶ実装（web-port.js）。
import { createWebPort } from "./web-port.js";

/** ツールの結果。payload はツールが返した JSON。 */
export type PortResult<T = unknown> = { payload: T };

/**
 * 失敗。code で分ける。`tool_error`（ツールが失敗を返した）、`cancelled`（signal で止めた）、`server_unavailable`（den に届かない）、
 * `needs_reauth`（ログインし直す）、`upstream_error`（den の返事を読めない）。
 */
export type PortError = {
  code: "tool_error" | "cancelled" | "server_unavailable" | "needs_reauth" | "upstream_error";
  message: string;
  retryable?: boolean;
  /** tool_error のときの den の返事（`{ error, message }`）。 */
  result?: { error: string; message?: string };
};

export type StreamHandlers = {
  /** 名前のある通知。data は JSON で読んだもの。 */
  onEvent?: (type: string, data: unknown) => void;
  /** 合図（コメント行）。 */
  onBeat?: () => void;
  signal?: AbortSignal;
};

export type Port = {
  /** ツールを 1 回呼ぶ。失敗は PortError で reject する。 */
  call<T = unknown>(tool: string, input?: object, options?: { signal?: AbortSignal }): Promise<PortResult<T>>;
  /** den からの変化の通知（SSE）を 1 本読む。den が閉じたら解決し、つなげない・切れたら PortError で reject する。 */
  stream(query: Record<string, string | number | null | undefined>, handlers: StreamHandlers): Promise<void>;
  /** この端末のログインを消し、ログインの画面へ移す。den が断ったら PortError で reject し、移らない。 */
  logout(): Promise<void>;
};

export type WebPortOptions = { fetch?: typeof fetch; toLogin?: () => void; toHalted?: () => void };

/** HTTP サーバー向けのインターフェース。同じサイトの /api/<ツールの名前> を呼び、/api/events の SSE を読む。 */
export function webPort(options?: WebPortOptions): Port {
  return createWebPort(options) as Port;
}

/** 投げられたものが PortError か。 */
export function isPortError(error: unknown): error is PortError {
  return typeof error === "object" && error !== null && typeof (error as PortError).code === "string" && typeof (error as PortError).message === "string";
}
