// MCP のエンドポイントのログ（src/web/access-log.ts、src/api/server.ts、src/mcp/mcp.ts）。HTTP サーバーのログは test/site.test.ts。
import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { clip, userAgent } from "../src/web/access-log.ts";
import type { Manager } from "../src/manager.ts";
import { handle } from "../src/api/server.ts";

const manager = {
  personaDesk: { list: async () => [{ id: "a" }] },
  daemon: async () => ({ max_online: 10 }),
} as unknown as Manager;

let lines: string[];
let spy: ReturnType<typeof spyOn>;
beforeEach(() => {
  lines = [];
  spy = spyOn(console, "log").mockImplementation((...args: unknown[]) => void lines.push(args.join(" ")));
});
afterEach(() => spy.mockRestore());

const UA = "den-mcp (+https://example.com/)";
const escaped = UA.replace(/[.+()]/g, "\\$&");
const rpc = (method: string, params?: unknown) =>
  handle(manager, new Request("http://den/mcp?secret=x", {
    method: "POST",
    headers: { "User-Agent": UA },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  }));
const tool = (name: string, args: object = { id: "a", token: "s3cret" }) => rpc("tools/call", { name, arguments: args });

test("MCP はリクエストの行 1 つに、受けた時刻・所要時間・呼び出しの名前・User-Agent を出す。クエリと引数は出さない", async () => {
  await tool("list_personas");
  expect(lines).toHaveLength(1);
  expect(lines[0]).toMatch(new RegExp(`^\\d{4}-\\d\\d-\\d\\dT\\S+Z mcp POST /mcp 200 \\d+ms tools/call list_personas ${escaped}$`));
  expect(lines[0]).not.toContain("secret");
  expect(lines[0]).not.toContain("s3cret");
});

test("tools/call 以外の知っている method はそのまま、知らない method とツールの名前は ? にする", async () => {
  await rpc("tools/list");
  await rpc("evil\nmethod");
  await tool("evil\nname");
  expect(lines).toHaveLength(3);
  expect(lines[0]).toMatch(new RegExp(` POST /mcp 200 \\d+ms tools/list ${escaped}$`));
  expect(lines[1]).toMatch(new RegExp(` POST /mcp 200 \\d+ms \\? ${escaped}$`));
  expect(lines[2]).toMatch(new RegExp(` POST /mcp 200 \\d+ms tools/call \\? ${escaped}$`));
});

test("MCP に出さないツール（list_work）の呼び出しも 1 行出し、ツールの名前は ? にする", async () => {
  await tool("list_work");
  expect(lines).toHaveLength(1);
  expect(lines[0]).toMatch(new RegExp(` POST /mcp 200 \\d+ms tools/call \\? ${escaped}$`));
});

test("Unix ソケットの MCP のエンドポイントのほかのパスは記録しない。パスは制御文字を外し、頭の 200 字に切る", async () => {
  await handle(manager, new Request(`http://den/${"p".repeat(5000)}`, { headers: { "User-Agent": UA } }));
  await handle(manager, new Request("http://den/health"));
  expect(lines).toHaveLength(0);
  expect(clip("/".concat("p".repeat(5000)), 200)).toBe(`/${"p".repeat(199)}`);
  expect(clip(`/a\nb${String.fromCodePoint(0x202e)}c`, 200)).toBe("/abc");
  expect(clip("abc", 0)).toBe("");
});

test("User-Agent は制御文字と書式の制御文字を外し、頭の 120 字（コードポイント）に切る。なければ -", () => {
  const ua = (value?: string) => userAgent(new Request("http://den/", { headers: value === undefined ? {} : { "User-Agent": value } }));
  expect(ua("a".repeat(200))).toBe("a".repeat(120));
  expect(ua(`${"b".repeat(100)}\t${"c".repeat(30)}`)).toBe(`${"b".repeat(100)}${"c".repeat(20)}`);
  expect(ua()).toBe("-");
  // Request の Headers は改行や ASCII の外の字を受け付けないので、生の値で確かめる
  const raw = (value: string) => userAgent({ headers: { get: () => value } } as unknown as Request);
  expect(raw("line1\r\nline2\u0000\u007f\u0085")).toBe("line1line2");
  const chars = (...codes: number[]) => String.fromCodePoint(...codes);
  expect(raw(`x${chars(0x2028)}y${chars(0x2029)}z`)).toBe("xyz");
  expect(raw(`a${chars(0x202e)}b${chars(0x200b)}c${chars(0xfeff)}d${chars(0x2066)}e`)).toBe("abcde");
  expect(raw("\n\r")).toBe("-");
  const emoji = chars(0x1f98a);
  expect(raw(`${"a".repeat(119)}${emoji}${emoji}`)).toBe(`${"a".repeat(119)}${emoji}`);
  expect(raw(emoji.repeat(130))).toBe(emoji.repeat(120));
});
