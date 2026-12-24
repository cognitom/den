import { expect, test } from "bun:test";
import { codeAt, encodeBase32, verifyCode } from "../src/web/totp.ts";

// RFC 6238 付録 B の SHA-1 の値（下 6 桁）
const SECRET = encodeBase32(Buffer.from("12345678901234567890"));

test("RFC 6238 のテストベクタと一致する", () => {
  expect(codeAt(SECRET, Math.floor(59 / 30))).toBe("287082");
  expect(codeAt(SECRET, Math.floor(1111111109 / 30))).toBe("081804");
  expect(codeAt(SECRET, Math.floor(2000000000 / 30))).toBe("279037");
});

test("前後 1 ステップを許し、それ以上は拒否する", () => {
  const now = 1_000_000_020_000;
  const counter = Math.floor(now / 30_000);
  expect(verifyCode(SECRET, codeAt(SECRET, counter + 1), now, 0)).toBe(counter + 1);
  expect(verifyCode(SECRET, codeAt(SECRET, counter - 1), now, 0)).toBe(counter - 1);
  expect(verifyCode(SECRET, codeAt(SECRET, counter + 2), now, 0)).toBeNull();
});

test("使用済みのカウンタは拒否する", () => {
  const now = 1_000_000_020_000;
  const counter = Math.floor(now / 30_000);
  expect(verifyCode(SECRET, codeAt(SECRET, counter), now, counter)).toBeNull();
});
