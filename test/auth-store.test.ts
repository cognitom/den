import { expect, spyOn, test } from "bun:test";
import * as fs from "node:fs/promises";
import { readdirSync, statSync } from "node:fs";
import { mkdir, mkdtemp, readdir, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AuthStore } from "../src/web/auth-store.ts";

test("一時ファイルは作った時から 0600", async () => {
  const dir = await mkdtemp(join(tmpdir(), "den-auth-store-"));
  const path = join(dir, "auth.json");
  // save の中の fs の呼び出し（chmod や rename など）の直前ごとに止めて、そこにある一時ファイルの権限を読む。
  // 書き方には頼らない。後から chmod する作りなら、chmod の直前に 0600 でない一時ファイルが見つかる。
  const seen: { call: string; mode: number }[] = [];
  const look = (call: string) => {
    for (const name of readdirSync(dir)) {
      if (name.endsWith(".tmp")) seen.push({ call, mode: statSync(join(dir, name)).mode & 0o777 });
    }
  };
  const calls = fs as unknown as Record<string, (...args: unknown[]) => unknown>;
  const spies: { mockRestore(): void }[] = [];
  const umask = process.umask(0o022); // よくある umask でも、ほかのユーザが読めない
  try {
    for (const name of Object.keys(calls)) {
      const original = calls[name];
      if (typeof original !== "function") continue;
      spies.push(
        spyOn(calls, name).mockImplementation((...args: unknown[]) => {
          look(name);
          return original(...args);
        }),
      );
    }
    await AuthStore.create(path, "hash", "secret").save();
  } finally {
    process.umask(umask);
    for (const spy of spies) spy.mockRestore();
  }
  expect(seen.map((s) => s.call)).toContain("rename"); // rename の直前には一時ファイルがある
  expect(seen.filter((s) => s.mode !== 0o600)).toEqual([]);
  expect((await stat(path)).mode & 0o777).toBe(0o600);
});

test("保存に失敗したら一時ファイルを消す", async () => {
  const dir = await mkdtemp(join(tmpdir(), "den-auth-store-"));
  const path = join(dir, "auth.json");
  await mkdir(path); // rename で失敗させる
  const store = AuthStore.create(path, "hash", "secret");
  await expect(store.save()).rejects.toThrow();
  expect(await readdir(dir)).toEqual(["auth.json"]);
});

test("読むのはパスワード・TOTP・HTTP サーバーのトークンだけで、ほかの項目は次の保存で消える", async () => {
  const dir = await mkdtemp(join(tmpdir(), "den-auth-store-"));
  const path = join(dir, "auth.json");
  const webTokens = { k: { createdAt: 1, expiresAt: 2 } };
  await Bun.write(path, JSON.stringify({ passwordHash: "h", totpSecret: "s", lastTotpCounter: 7, clients: { c: {} }, accessTokens: { a: {} }, webTokens }));
  const store = (await AuthStore.load(path))!;
  expect(store.data).toEqual({ passwordHash: "h", totpSecret: "s", lastTotpCounter: 7, webTokens });
  await store.save();
  expect(await Bun.file(path).json()).toEqual({ passwordHash: "h", totpSecret: "s", lastTotpCounter: 7, webTokens });
});
