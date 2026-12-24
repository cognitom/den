import { beforeEach, expect, test } from "bun:test";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AuthStore } from "../src/web/auth-store.ts";
import { Login } from "../src/web/login.ts";
import { codeAt, encodeBase32 } from "../src/web/totp.ts";

const SECRET = encodeBase32(Buffer.from("12345678901234567890"));

let clock: number;
let path: string;
let store: AuthStore;
const now = () => clock;
const currentCode = () => codeAt(SECRET, Math.floor(clock / 30_000));

beforeEach(async () => {
  clock = 1_800_000_000_000;
  path = join(await mkdtemp(join(tmpdir(), "den-login-")), "auth.json");
  store = AuthStore.create(path, await Bun.password.hash("pw"), SECRET);
});

test("正しいパスワードとコードで通り、TOTP の記録を進める", async () => {
  const login = new Login(store, now);
  expect(await login.verify("pw", currentCode())).toBe("ok");
  expect(store.data.lastTotpCounter).toBe(Math.floor(clock / 30_000));
});

test("コードの空白は無視する", async () => {
  const code = currentCode();
  expect(await new Login(store, now).verify("pw", `${code.slice(0, 3)} ${code.slice(3)}`)).toBe("ok");
});

test("パスワードかコードが違えば invalid", async () => {
  const login = new Login(store, now);
  expect(await login.verify("bad", currentCode())).toBe("invalid");
  expect(await login.verify("pw", "000000")).toBe("invalid");
  expect(store.data.lastTotpCounter).toBe(0);
});

test("auth-store を保存しない", async () => {
  await new Login(store, now).verify("pw", currentCode());
  expect(await Bun.file(path).exists()).toBe(false);
});

test("5 回失敗すると 15 分ロックし、正しい入力も locked", async () => {
  const login = new Login(store, now);
  for (let i = 0; i < 5; i++) expect(await login.verify("bad", "000000")).toBe("invalid");
  expect(await login.verify("pw", currentCode())).toBe("locked");
  clock += 15 * 60_000 - 1;
  expect(await login.verify("pw", currentCode())).toBe("locked");
  clock += 1;
  expect(await login.verify("pw", currentCode())).toBe("ok");
});

test("成功で失敗の数を戻す", async () => {
  const login = new Login(store, now);
  for (let i = 0; i < 4; i++) await login.verify("bad", "000000");
  expect(await login.verify("pw", currentCode())).toBe("ok");
  clock += 30_000;
  for (let i = 0; i < 4; i++) await login.verify("bad", "000000");
  expect(await login.verify("pw", currentCode())).toBe("ok");
});

test("同じ TOTP コードは 2 回使えない", async () => {
  const login = new Login(store, now);
  const code = currentCode();
  expect(await login.verify("pw", code)).toBe("ok");
  expect(await login.verify("pw", code)).toBe("invalid");
});

test("同じコードを同時に送っても通るのは 1 つだけ", async () => {
  const login = new Login(store, now);
  const code = currentCode();
  const results = await Promise.all([login.verify("pw", code), login.verify("pw", code)]);
  expect(results.filter((result) => result === "ok")).toHaveLength(1);
});

test("2 つの Login は失敗の数が別で、TOTP の使い回しの記録は共用", async () => {
  const a = new Login(store, now);
  const b = new Login(store, now);
  for (let i = 0; i < 5; i++) await a.verify("bad", "000000");
  expect(await a.verify("pw", currentCode())).toBe("locked");
  expect(await b.verify("pw", currentCode())).toBe("ok");

  clock += 30_000;
  const c = new Login(store, now);
  const code = currentCode();
  expect(await b.verify("pw", code)).toBe("ok");
  expect(await c.verify("pw", code)).toBe("invalid");
});
