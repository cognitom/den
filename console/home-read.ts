// ホームの読み込み（keys.home の下の問い合わせ。タイムライン、対応中の issue、人格ごとの直近の記録、イシューのログ）と、担当の画面の記録、質問の並びに共通の読み方。
// 読み直すきっかけは変化の通知の 1 回だけなので、返事がなければ時間を限って止め、失敗したら読めるまでやり直す。やり直している間は、前に読めた内容を出しておく。
import { SEND_TIMEOUT, limited } from "./limit.ts";
import { type Port, isPortError } from "./port.ts";

declare global {
  interface Window {
    /** ホームの読み込みを 1 回であきらめる時間（ms）。テスト（test/console-home-fresh.test.tsx）で小さくする。 */
    DEN_HOME_TIMEOUT?: number;
  }
}

/** やり直しても通らない失敗。ログインが切れた（やり直すたびに、ログインの画面への移動がやり直される）と、den が断った。upstream_error は、返事の途中で通信が切れたときにも出るので入れない。 */
const REFUSED: ReadonlySet<string> = new Set(["needs_reauth", "tool_error"]);

/** やり直しても通らない失敗か（REFUSED）。 */
export const isRefused = (error: unknown): boolean => isPortError(error) && REFUSED.has(error.code);

/** useQuery に渡す、やり直し方。やり直しても通らない失敗（isRefused）のほかは、読めるまでやり直す。間は 1 秒から倍にし、10 秒を上限にする。 */
export const HOME_RETRY = { retry: (_failures: number, error: unknown) => !isRefused(error), retryDelay: (failures: number) => Math.min(1000 * 2 ** failures, 10_000) };

/** 1 回の読みをあきらめる時間。bun test（DOM の型のない tsc）からも読み込むので、window でなく globalThis から読む。 */
const homeTimeout = () => Number((globalThis as Pick<Window, "DEN_HOME_TIMEOUT">).DEN_HOME_TIMEOUT) || SEND_TIMEOUT;

/** ツールを 1 回呼び、時間を限って読む。signal は問い合わせを止める合図。 */
export async function readHome<T>(port: Port, tool: string, input: object, signal?: AbortSignal): Promise<T> {
  const { payload } = await limited(
    (late) => port.call<T>(tool, input, { signal: signal ? AbortSignal.any([signal, late]) : late }),
    homeTimeout(),
  );
  return payload;
}

/** 失敗したか。やり直し続ける問い合わせは isError にならないので、やり直している間も、失敗した数で見る。読めたら false。 */
export const homeFailure = (q: { isError: boolean; error: unknown; failureCount: number; failureReason: unknown }): { isError: boolean; error: unknown } => ({
  isError: q.isError || q.failureCount > 0,
  error: q.error ?? q.failureReason,
});
