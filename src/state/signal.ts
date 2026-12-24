/**
 * 部品どうしのイベント。起きた側の部品がフィールドに持って `emit` し、誰が受けるかを知らない。受け手は `Manager` の組み立てで `on` で登録する。
 * `Changes` と違い、まとめたり後に回したりせず、`emit` の中で、登録した順に受け手を呼ぶ。人格の記録（`Events`）とは別のもの。
 */
export class Signal<T = void> {
  private readonly receivers: Array<(value: T) => void> = [];

  /** 受け手を足す。 */
  on(receiver: (value: T) => void): void {
    this.receivers.push(receiver);
  }

  /** 起きたことを伝える。受け手の返り値は待たない。受け手が投げてもログに出すだけで、後の受け手を続けて呼び、`emit` は投げない（起きた側の処理を止めない）。 */
  emit(value: T): void {
    for (const receiver of this.receivers) {
      try {
        receiver(value);
      } catch (error) {
        console.error("signal: イベントの受け手が失敗しました:", error);
      }
    }
  }
}
