// 公開側のエンドポイント（MCP のエンドポイントと HTTP サーバー）のリクエストの行。

/** User-Agent の長さの上限（文字の数）。 */
const UA_LIMIT = 120;

/** パスの長さの上限（文字の数）。 */
const PATH_LIMIT = 200;

/** 外す字。制御文字（C0・C1）、書式の制御文字（双方向の制御、幅のない字、U+FEFF）、行と段落の区切り。 */
const CONTROL = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu;

/** 受けた時刻と、所要時間を測る起点。 */
export type Received = { at: Date; start: number };

export function received(): Received {
  return { at: new Date(), start: performance.now() };
}

/** 記録に出す文字列。外す字を外し、頭の `limit` 字（コードポイント）に切る。 */
export function clip(value: string, limit: number): string {
  let out = "";
  let count = 0;
  for (const char of value.replace(CONTROL, "")) {
    if (count === limit) break;
    out += char;
    count++;
  }
  return out;
}

/** 記録に出す User-Agent。外す字を外し、頭の 120 字に切る。なければ `-`。 */
export function userAgent(request: Request): string {
  return clip(request.headers.get("user-agent") ?? "", UA_LIMIT) || "-";
}

/**
 * リクエストの行。受けた時刻・（あればエンドポイントの名前）・メソッド・パス・ステータスコード・所要時間（ミリ秒）・（あれば呼び出しの名前）・User-Agent。
 * パスは外す字を外し、頭の 200 字に切る。クエリとボディには秘密が入るので、出さない。
 */
export function requestLine(request: Request, pathname: string, status: number, at: Received, options: { prefix?: string; call?: string } = {}): string {
  const ms = Math.round(performance.now() - at.start);
  const prefix = options.prefix ? `${options.prefix} ` : "";
  const call = options.call ? `${options.call} ` : "";
  return `${at.at.toISOString()} ${prefix}${request.method} ${clip(pathname, PATH_LIMIT)} ${status} ${ms}ms ${call}${userAgent(request)}`;
}
