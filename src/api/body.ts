import { DenError } from "../state/errors.ts";

/** 本文の JSON のオブジェクト。ツールの引数にも使う。 */
export type Args = Record<string, unknown>;

/** 本文の JSON のオブジェクト。JSON でないか、オブジェクトでなければ `invalid`。 */
export function jsonObject(text: string): Args {
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    // 下で同じエラーを返す
  }
  if (body && typeof body === "object" && !Array.isArray(body)) return body as Args;
  throw new DenError("invalid", "本文は JSON のオブジェクトです");
}
