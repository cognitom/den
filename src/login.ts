import type { AuthStore } from "./auth-store.ts";
import { verifyCode } from "./totp.ts";

const MAX_FAILURES = 5;
const LOCK_MS = 15 * 60_000;

export type LoginResult = "ok" | "invalid" | "locked";

/** `"ok"` のあとの保存に失敗したときの画面の文。コードは使ったことにしたままなので、次のコードでやり直してもらう。 */
export const SAVE_FAILED = "保存できませんでした。次のコードでやり直してください。";

/**
 * パスワードと TOTP を確かめる。失敗の数とロックは入口ごとに持ち、TOTP の使い回しの記録（`lastTotpCounter`）は auth-store に置いて共用する。
 * auth-store は保存しない。`"ok"` のあとに呼ぶ側が保存する。
 */
export class Login {
  private failures = 0;
  private lockedUntil = 0;

  constructor(
    private readonly store: AuthStore,
    private readonly now: () => number = Date.now,
  ) {}

  isLocked(): boolean {
    return this.now() < this.lockedUntil;
  }

  async verify(password: string, code: string): Promise<LoginResult> {
    if (this.isLocked()) return "locked";
    const data = this.store.data;
    const passwordOk = await Bun.password.verify(password, data.passwordHash).catch(() => false);
    // await のあとは確かめから記録までを同期で行い、同じコードの同時の使い回しを拒む。
    const counter = verifyCode(data.totpSecret, code.replace(/\s/g, ""), this.now(), data.lastTotpCounter);
    if (!passwordOk || counter === null) {
      this.failures += 1;
      if (this.failures >= MAX_FAILURES) {
        this.failures = 0;
        this.lockedUntil = this.now() + LOCK_MS;
      }
      return "invalid";
    }
    this.failures = 0;
    data.lastTotpCounter = counter;
    return "ok";
  }
}
