import { randomBytes } from "node:crypto";
import { mkdir, rename, rm, writeFile } from "node:fs/promises";
import { dirname } from "node:path";

export type AuthData = {
  passwordHash: string;
  totpSecret: string;
  lastTotpCounter: number;
  /** HTTP サーバーのログインのトークン。キーはトークンの SHA-256。トークンそのものは保存しない。前の auth.json にはない。 */
  webTokens?: Record<string, { createdAt: number; expiresAt: number }>;
};

export class AuthStore {
  private constructor(private readonly path: string, readonly data: AuthData) {}

  /** 読む。ここに挙げた項目だけを持ち、ほかの項目は次の保存で消える。 */
  static async load(path: string): Promise<AuthStore | null> {
    const file = Bun.file(path);
    if (!(await file.exists())) return null;
    const { passwordHash, totpSecret, lastTotpCounter, webTokens } = (await file.json()) as AuthData;
    return new AuthStore(path, { passwordHash, totpSecret, lastTotpCounter, ...(webTokens ? { webTokens } : {}) });
  }

  static create(path: string, passwordHash: string, totpSecret: string): AuthStore {
    return new AuthStore(path, { passwordHash, totpSecret, lastTotpCounter: 0, webTokens: {} });
  }

  async save(): Promise<void> {
    await mkdir(dirname(this.path), { recursive: true, mode: 0o700 });
    const temp = `${this.path}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`;
    try {
      // 作った時から 0600（後から chmod すると、それまでの間に他のユーザが読める）。wx で既にあるファイルには書かない
      await writeFile(temp, JSON.stringify(this.data, null, 2), { mode: 0o600, flag: "wx" });
      await rename(temp, this.path);
    } catch (error) {
      await rm(temp, { force: true });
      throw error;
    }
  }

  /** 保存する。失敗したら記録して false を返す。 */
  async trySave(): Promise<boolean> {
    try {
      await this.save();
      return true;
    } catch (error) {
      console.error("auth-store を保存できませんでした:", error);
      return false;
    }
  }
}
