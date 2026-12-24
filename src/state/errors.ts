export type ErrorCode =
  | "not_found"
  | "invalid"
  | "conflict"
  | "slots_full"
  | "claude_failed"
  | "github_failed"
  | "unavailable"
  | "unknown_tool"
  | "gone"
  | "forbidden";

/** HTTP サーバーが返す、den のエラーのステータスコード。 */
export const ERROR_STATUS: Record<ErrorCode, number> = {
  not_found: 404,
  invalid: 400,
  conflict: 409,
  slots_full: 409,
  claude_failed: 502,
  github_failed: 502,
  // den の設定で使えない機能（連絡係を起動しない den の検討の依頼など）。コンソールには理由を出したいので 4xx
  unavailable: 409,
  unknown_tool: 404,
  // 起動し直す前の連絡係の待つコマンド（`GET /notices` の `gen` が今の連絡係のものでない）。待つコマンドはこれで終わる
  gone: 410,
  // 受け付ける場合が決まっている操作（ひと眠りは、den の声かけか利用者の /den:oyasumi のときだけ）
  forbidden: 403,
};

export class DenError extends Error {
  constructor(readonly code: ErrorCode, message: string) {
    super(message);
  }
}

/** 投げられたものの文。 */
export function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** HTTP サーバーだけが返す失敗の種類。`halted` はマイグレーションが止まった den（503）。 */
export type HttpErrorCode = "unauthorized" | "forbidden" | "method_not_allowed" | "unsupported_media_type" | "internal" | "halted";

/** HTTP サーバーの失敗の応答。ボディは `{ error, message }`。 */
export function failure(error: ErrorCode | HttpErrorCode, message: string, status: number, headers?: Record<string, string>): Response {
  return Response.json({ error, message }, { status, headers });
}

/** 投げられたものから失敗の応答を作る。den のエラーは `code` ごとのステータスコード、ほかは記録して 500。 */
export function errorResponse(error: unknown): Response {
  if (error instanceof DenError) return failure(error.code, error.message, ERROR_STATUS[error.code]);
  console.error(error);
  return failure("internal", "内部エラーです", 500);
}
