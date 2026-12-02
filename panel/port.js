// コンソールが den を呼ぶインターフェースの約束。HTTP で呼ぶ実装（web-port.js）がこれを満たす。
// コンソールのモジュールは、この約束だけを使う。

/**
 * @typedef {object} PortResult ツールの結果。
 * @property {unknown} payload ツールが返した JSON。
 *
 * @typedef {object} PortError 失敗。code で分ける。
 * @property {string} code `tool_error`（ツールが失敗を返した）、`cancelled`（signal で止めた）、`server_unavailable`（den に届かない）、`needs_reauth`（ログインし直す）ほか。
 * @property {string} message
 * @property {boolean} [retryable]
 *
 * @typedef {object} Port
 * @property {(tool: string, input?: object, options?: { signal?: AbortSignal }) => Promise<PortResult>} call
 *   ツールを 1 回呼ぶ。失敗は PortError で reject する。
 * @property {(query: object, handlers: { onEvent?: (type: string, data: unknown) => void, onBeat?: () => void, signal?: AbortSignal }) => Promise<void>} stream
 *   den からの変化の通知（SSE）を 1 本読む。名前のある通知は onEvent、合図は onBeat に渡す。den が閉じたら解決し、つなげない・切れたら PortError で reject する。
 * @property {() => Promise<void>} logout
 *   この端末のログインを消し、ログインの画面へ移す。
 *   den が断ったら PortError で reject し、移らない。den に届いたか分からないときは、ログインの画面へ移す。
 */

export {};
