/**
 * プラグインのフックから呼ぶコマンド（`den hook merge-check`・`den hook work-refresh`）。
 *
 * `den hook merge-check`。プラグインの Bash の PreToolUse のフックから呼ばれ、`gh pr merge` を人格のマージ権で判定する。
 * フックの JSON を読み、Unix ソケットの `POST /merge-check` に問い合わせ、フックの JSON を書き出す。
 * 落ちたときに素通りさせないため、den に届かない・時間切れ・壊れた応答では止める。
 */

import { singleMerge, workTargets } from "../transcript/github.ts";

/** den の応答を待つ上限。 */
export const HOOK_TIMEOUT_MS = 5_000;
export const UNREACHABLE = "den に接続できないためブロックしました";
const UNREADABLE = "フックの入力を読めないためブロックしました";

export type HookOptions = { socket: string; timeoutMs?: number };

/** フックの JSON から書き出す文。何もしないときは空。 */
export async function mergeHook(input: string, options: HookOptions): Promise<string> {
  let hook: Record<string, unknown>;
  try {
    const parsed: unknown = JSON.parse(input);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return deny(UNREADABLE);
    hook = parsed as Record<string, unknown>;
  } catch {
    return deny(UNREADABLE);
  }
  const toolInput = hook.tool_input as Record<string, unknown> | undefined;
  const command = typeof toolInput?.command === "string" ? toolInput.command : "";
  if (!command.includes("gh") || !/merge/i.test(command)) return "";
  const body = {
    session_id: typeof hook.session_id === "string" ? hook.session_id : "",
    command,
    cwd: typeof hook.cwd === "string" ? hook.cwd : null,
  };

  let answer: unknown;
  try {
    const response = await fetch("http://den/merge-check", {
      unix: options.socket,
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(options.timeoutMs ?? HOOK_TIMEOUT_MS),
    });
    if (!response.ok) return deny(UNREACHABLE);
    answer = await response.json();
  } catch {
    return deny(UNREACHABLE);
  }
  const { decision, reason } = (typeof answer === "object" && answer !== null ? answer : {}) as { decision?: unknown; reason?: unknown };
  // allow は単独の `gh pr merge` だけ。ほかの操作とつないだものは、同じ行のほかの操作まで素通りさせないため、何も返さず権限の判断（分類器など）に任せる
  if (decision === "allow") return singleMerge(command) ? allow() : "";
  if (decision === "none") return "";
  if (decision === "deny" && typeof reason === "string" && reason) return deny(reason);
  return deny(UNREACHABLE);
}

/** `den hook work-refresh` が den のレスポンスを待つ上限。den は問い合わせの終わりを待たずに返す。 */
export const REFRESH_TIMEOUT_MS = 2_000;

/**
 * `den hook work-refresh`。プラグインの Bash の PostToolUse のフックから呼ばれ、コマンドが issue と PR を変えうる
 * （`gh issue …`・`gh pr …`・`gh api …`・`git push`。読むだけのサブコマンドは除く）なら、Unix ソケットの `POST /work-refresh` で den に問い合わせ直しを頼む。
 * 本文かタイトルを書き換えた issue と PR は、den が書き換えを記録してコンソールに知らせる（その PR を決めるために、標準出力の GitHub の URL の行も送る。成功したときだけツールの呼び出しの id を送る）。
 * 何も書き出さず、den に届かなくても失敗にしない。頼んだら true。
 */
export async function refreshHook(input: string, options: HookOptions): Promise<boolean> {
  let hook: Record<string, unknown>;
  try {
    const parsed: unknown = JSON.parse(input);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return false;
    hook = parsed as Record<string, unknown>;
  } catch {
    return false;
  }
  const toolInput = hook.tool_input as Record<string, unknown> | undefined;
  const command = typeof toolInput?.command === "string" ? toolInput.command : "";
  if (workTargets(command).length === 0) return false;
  // 標準出力は、GitHub の URL の行だけを送る（番号を指さない `gh pr edit` の PR を決める。ほかの出力は den に渡さない）
  const result = hook.tool_response as Record<string, unknown> | undefined;
  const stdout = typeof result?.stdout === "string" ? result.stdout : "";
  const output = stdout
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => /^https:\/\/github\.com\/\S+$/.test(line))
    .join("\n");
  // 成功したときだけ、ツールの呼び出しの id を渡す（den は id のある書き換えだけを記録し、同じ id を見回りで重ねない）
  const failed = result?.interrupted === true || result?.is_error === true || result?.isError === true || (typeof result?.exitCode === "number" && result.exitCode !== 0);
  const call = !failed && typeof hook.tool_use_id === "string" && hook.tool_use_id ? { tool_use_id: hook.tool_use_id } : {};
  try {
    const response = await fetch("http://den/work-refresh", {
      unix: options.socket,
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ session_id: typeof hook.session_id === "string" ? hook.session_id : "", command, cwd: typeof hook.cwd === "string" ? hook.cwd : null, output, ...call }),
      signal: AbortSignal.timeout(options.timeoutMs ?? REFRESH_TIMEOUT_MS),
    });
    await response.body?.cancel();
    return response.ok;
  } catch {
    return false;
  }
}

function allow(): string {
  return JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "allow" } });
}

function deny(reason: string): string {
  return JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: reason } });
}
