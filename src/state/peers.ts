import { mkdir, rename } from "node:fs/promises";
import { dirname } from "node:path";
import { addressKey } from "../transcript/talk.ts";

/** 覚えておく送り主の数。超えたら古いものから捨てる。 */
export const MAX_PEERS = 500;

type Saved = { address: string; name: string };

/**
 * 受けたメッセージの送り主のアドレスと名前の対応。den 全体で 1 つ持ち、JSON ファイルに保存する。
 * 新しく覚えたものほど後ろに並べ、上限を超えたら前から捨てる。`path` がなければ保存しない。
 */
export class Peers {
  private names = new Map<string, string>();
  private dirty = false;
  /** 覚えた対応が変わるたびに増える番号。 */
  private changes = 0;

  constructor(
    private readonly path: string | null = null,
    private readonly limit = MAX_PEERS,
  ) {}

  async load(): Promise<void> {
    if (!this.path) return;
    try {
      const rows = (await Bun.file(this.path).json()) as unknown;
      if (!Array.isArray(rows)) return;
      for (const row of rows as Partial<Saved>[]) {
        if (typeof row?.address === "string" && typeof row.name === "string") this.remember(row.address, row.name);
      }
    } catch {
      // ファイルがない、読めない。覚えていないところから始める
    }
    this.dirty = false;
  }

  /** 送り主のアドレスと名前を覚える。変わったら true。 */
  learn(address: string, name: string): boolean {
    return this.remember(address, name);
  }

  /** アドレスに覚えている名前。なければ null。 */
  nameOf(address: string): string | null {
    const key = addressKey(address);
    return key === null ? null : (this.names.get(key) ?? null);
  }

  /** 覚えた対応のリビジョン。変わるたびに増える。 */
  version(): number {
    return this.changes;
  }

  /** アドレスか名前を、比べるためのアドレスの形（`addressKey`）に直す。名前なら、その名前で一番新しく覚えたアドレス。分からなければ null。 */
  keyOf(to: string): string | null {
    const key = addressKey(to);
    if (key !== null) return key;
    const name = to.trim();
    let found: string | null = null;
    for (const [address, known] of this.names) if (known === name) found = address;
    return found;
  }

  /** 変わっていれば保存する。 */
  async save(): Promise<void> {
    if (!this.path || !this.dirty) return;
    await mkdir(dirname(this.path), { recursive: true, mode: 0o700 });
    const temp = `${this.path}.${process.pid}.tmp`;
    const rows: Saved[] = [...this.names].map(([address, name]) => ({ address, name }));
    await Bun.write(temp, JSON.stringify(rows, null, 2));
    await rename(temp, this.path);
    this.dirty = false;
  }

  private remember(address: string, name: string): boolean {
    const key = addressKey(address);
    const trimmed = name.trim();
    if (key === null || !trimmed) return false;
    if (this.names.get(key) === trimmed && [...this.names.keys()].at(-1) === key) return false;
    // 覚え直したものは新しい側へ動かす
    this.names.delete(key);
    this.names.set(key, trimmed);
    while (this.names.size > this.limit) this.names.delete(this.names.keys().next().value!);
    this.dirty = true;
    this.changes++;
    return true;
  }
}
