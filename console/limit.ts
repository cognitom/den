// 送る呼び出しの時間の上限。den が返さなくても錠を外せるよう、決まった時間で止める（答えと取り下げ、フィルターの保存と切り替え）。

/** 送る 1 回の時間の上限（ms）。issue の本文の読み込み（issue-data.ts の BODY_TIMEOUT）と同じ 15 秒。 */
export const SEND_TIMEOUT = 15_000;

/**
 * run を ms で止める。止めたら、送れたか分からない失敗（server_unavailable）にする。
 * run が止める合図を聞かずに返らなくても、時間が来たら待つのをやめる（錠を必ず外す）。決着したら、時計を止める。
 */
export async function limited<T>(run: (signal: AbortSignal) => Promise<T>, ms = SEND_TIMEOUT): Promise<T> {
  const stop = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      stop.abort(new DOMException("時間内に返事がありませんでした", "TimeoutError"));
      reject(stop.signal.reason);
    }, ms);
  });
  try {
    return await Promise.race([run(stop.signal), late]);
  } catch (error) {
    if (stop.signal.aborted) throw Object.assign(new Error("時間内に返事がありませんでした"), { code: "server_unavailable" });
    throw error;
  } finally {
    clearTimeout(timer);
  }
}
