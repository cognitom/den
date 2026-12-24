// 今開いている会議。`MeetingDesk` が書き、`PowerDesk` と `NoticeDesk` が読む。

export class OngoingMeeting {
  /**
   * 会議中なら、その会議を見分ける鍵（始めた時刻）。会議中でなければ null（最後に見た様子）。会議の間は、自動のひと眠りの依頼を届けない。
   * 会議の依頼は開いたときの鍵を持ち、今の鍵と違う（終えた会議の）依頼は届けずに捨てる。
   */
  key: string | null = null;

  /** 会議中か。 */
  get running(): boolean {
    return this.key !== null;
  }
}
