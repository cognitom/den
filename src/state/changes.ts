/**
 * den の中の変化の通知。内容を変えうるところ（記録、issue と PR、会話の表、人格の一覧）が `notify` を呼び、
 * 待っている側（連絡係のお知らせ）と購読している側（コンソールへの変化の送り出し）に知らせる。知らされた側は、自分に関わる内容を読み直す。何が変わったかは持たない。
 */
export class Changes {
  /** `notify` のたびに増える。待つ前に覚えておき、リビジョンを読んでから待ち始めるまでの間の通知を取りこぼさない。 */
  private gen = 0;
  private scheduled = false;
  private readonly waiters = new Set<() => void>();
  private readonly listeners = new Set<() => void>();

  get generation(): number {
    return this.gen;
  }

  /** 待っている数と購読している数の和。 */
  get waiting(): number {
    return this.waiters.size + this.listeners.size;
  }

  /** 知らせるのは今の処理が終わってから。続けて呼ばれても（記録を何件も足すなど）、待っている側と購読している側には 1 回だけ届く。 */
  notify(): void {
    this.gen++;
    if (this.scheduled) return;
    this.scheduled = true;
    queueMicrotask(() => {
      this.scheduled = false;
      const waiting = [...this.waiters];
      this.waiters.clear();
      for (const done of waiting) done();
      for (const listener of [...this.listeners]) listener();
    });
  }

  /** `notify` のたびに `listener` を呼ぶ。返す関数で止める。 */
  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /**
   * `gen` の後に `notify` があるか、`ms` たつか、`signal` が止められるまで待つ。もう通知があればすぐ返る。通知で終わったら true。
   * 時間切れと止められたときは、待っている側から外す。
   */
  wait(gen: number, ms: number, signal?: AbortSignal): Promise<boolean> {
    if (this.gen !== gen) return Promise.resolve(true);
    if (ms <= 0 || signal?.aborted) return Promise.resolve(false);
    return new Promise((resolve) => {
      const done = (notified: boolean) => {
        clearTimeout(timer);
        signal?.removeEventListener("abort", abort);
        this.waiters.delete(notify);
        resolve(notified);
      };
      const notify = () => done(true);
      const abort = () => done(false);
      const timer = setTimeout(abort, ms);
      signal?.addEventListener("abort", abort, { once: true });
      this.waiters.add(notify);
    });
  }
}
