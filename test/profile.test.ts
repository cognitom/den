import { expect, test } from "bun:test";
import { Claude, claudeEnv, type ExecOptions } from "../src/claude/claude.ts";
import { DenError } from "../src/state/errors.ts";
import { groupArg, profileOf } from "../src/config/profile.ts";

test("既定のプロファイル（null）は既定のディレクトリを使い、CLAUDE_CONFIG_DIR を渡さない", () => {
  expect(profileOf("/h/.claude", "/h/.claude.json", null)).toEqual({ dir: "/h/.claude", config: "/h/.claude.json", configDir: undefined });
});

test("プロファイル xxxx は ~/.claude-xxxx を CLAUDE_CONFIG_DIR にし、.claude.json もその中を使う", () => {
  expect(profileOf("/h/.claude", "/h/.claude.json", "acme")).toEqual({
    dir: "/h/.claude-acme",
    config: "/h/.claude-acme/.claude.json",
    configDir: "/h/.claude-acme",
  });
});

test("claude の環境変数は den 自身の CLAUDE_CONFIG_DIR を引き継がない", () => {
  const base = { PATH: "/bin", CLAUDE_CONFIG_DIR: "/h/.claude-other" };
  expect(claudeEnv(base)).toEqual({ PATH: "/bin" });
  expect(claudeEnv(base, "/h/.claude-acme")).toEqual({ PATH: "/bin", CLAUDE_CONFIG_DIR: "/h/.claude-acme" });
});

test("claude の環境変数は、den を打った Claude Code のセッションが足したものを引き継がない。利用者の設定の CLAUDE_CODE_* は残す", () => {
  const base = {
    PATH: "/bin",
    CLAUDECODE: "1",
    CLAUDE_CODE_ENTRYPOINT: "cli",
    CLAUDE_CODE_SESSION_ID: "s-parent",
    CLAUDE_CODE_SSE_PORT: "1234",
    CLAUDE_PID: "42",
    CLAUDE_CODE_USE_BEDROCK: "1",
  };
  expect(claudeEnv(base)).toEqual({ PATH: "/bin", CLAUDE_CODE_USE_BEDROCK: "1" });
});

test("起動、一覧、停止に CLAUDE_CONFIG_DIR を渡す", async () => {
  const seen: Array<[string, ExecOptions]> = [];
  const claude = new Claude(async (args, options) => {
    seen.push([args[0]!, options]);
    return { code: 0, stdout: args[0] === "agents" ? "[]" : "backgrounded · 000000a0 · x", stderr: "" };
  });
  await claude.start({ cwd: "/p/a", name: "a", debugFile: "/l", configDir: "/h/.claude-w" });
  await claude.agents("/h/.claude-w");
  await claude.resume("s", "000000a0", "/p/a", "/h/.claude-w");
  await claude.stop("000000a0", "/h/.claude-w");
  await claude.agents();
  expect(seen).toEqual([
    ["--bg", { cwd: "/p/a", configDir: "/h/.claude-w" }],
    ["agents", { configDir: "/h/.claude-w", timeout: expect.any(Number) }],
    ["--bg", { cwd: "/p/a", configDir: "/h/.claude-w" }],
    ["stop", { configDir: "/h/.claude-w", timeout: expect.any(Number) }],
    ["agents", { configDir: undefined, timeout: expect.any(Number) }],
  ]);
});

test("API の group は、省略でリポジトリの既定、null と空文字で既定のプロファイル", () => {
  expect(groupArg(undefined)).toBeUndefined();
  expect(groupArg(null)).toBeNull();
  expect(groupArg("")).toBeNull();
  expect(groupArg("acme")).toBe("acme");
  expect(() => groupArg(1)).toThrow(DenError);
});
