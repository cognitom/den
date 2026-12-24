import { expect, test } from "bun:test";
import { buildInfo, versionText } from "../src/maintenance/build-info.ts";

test("番号を渡したときは、その番号とビルドした時刻をバージョンにする", () => {
  expect(buildInfo({ DEN_COMMIT: "41c65f0" }, 1794020505017)).toEqual({ commit: "41c65f0", built_at: 1794020505017 });
  expect(buildInfo({ DEN_COMMIT: "41c65f0-dirty" }, 123)).toEqual({ commit: "41c65f0-dirty", built_at: 123 });
});

test("番号を渡さないときは dev で、時刻を付けない", () => {
  expect(buildInfo({}, 123)).toEqual({ commit: "dev" });
  expect(buildInfo({ DEN_COMMIT: " " }, 123)).toEqual({ commit: "dev" });
});

test("den --version はバージョンを JSON の 1 行で出す", () => {
  expect(versionText({ commit: "41c65f0", built_at: 1794020505017 })).toBe('{"commit":"41c65f0","built_at":1794020505017}');
  expect(versionText({ commit: "dev" })).toBe('{"commit":"dev"}');
});
