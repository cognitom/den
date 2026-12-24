import { expect, test } from "bun:test";

import { MAX_QUERY_LENGTH, webEvent, webVisit } from "../src/transcript/web.ts";

const textOf = (name: string, input: object) => {
  const visit = webVisit(name, input);
  return visit === null ? null : webEvent(visit).text;
};

test("検索語の改行・制御文字・続く空白を 1 つの空白にまとめ、文の向きを変える字と幅のない空白を外す", () => {
  expect(textOf("WebSearch", { query: " bun\n\ttest\u0007  の\r\n書き方 " })).toBe("「bun test の 書き方」を検索");
  expect(textOf("WebSearch", { query: "abc‮def​ghi" })).toBe("「abcdefghi」を検索");
  expect(textOf("WebSearch", { query: "\n\u0000‮ " })).toBeNull();
});

test("長すぎる検索語は切って「…」を付ける。字数はサロゲートペアを 1 字と数える", () => {
  const exact = "あ".repeat(MAX_QUERY_LENGTH);
  expect(textOf("WebSearch", { query: exact })).toBe(`「${exact}」を検索`);
  expect(textOf("WebSearch", { query: `${exact}い` })).toBe(`「${exact}…」を検索`);
  const emoji = "😀".repeat(MAX_QUERY_LENGTH + 1);
  expect(textOf("WebSearch", { query: emoji })).toBe(`「${"😀".repeat(MAX_QUERY_LENGTH)}…」を検索`);
});

test("ページの文のホストは読める字にする。ポートは残す", () => {
  expect(textOf("WebFetch", { url: "https://xn--wgv71a119e.jp/%E3%81%82" })).toBe("日本語.jp/あ を開いた");
  expect(textOf("WebFetch", { url: "https://日本語.jp/" })).toBe("日本語.jp を開いた");
  expect(textOf("WebFetch", { url: "http://localhost:8080/x" })).toBe("localhost:8080/x を開いた");
  expect(webEvent(webVisit("WebFetch", { url: "https://xn--wgv71a119e.jp/" })!).url).toBe("https://xn--wgv71a119e.jp/");
});

test("パスを戻すと空白・制御文字・書式の字（U+202E、幅のない空白など）が入るなら戻さない", () => {
  expect(textOf("WebFetch", { url: "https://example.com/a%E2%80%AEb" })).toBe("example.com/a%E2%80%AEb を開いた");
  expect(textOf("WebFetch", { url: "https://example.com/a%E2%80%8Bb" })).toBe("example.com/a%E2%80%8Bb を開いた");
  expect(textOf("WebFetch", { url: "https://example.com/a%20b" })).toBe("example.com/a%20b を開いた");
  expect(textOf("WebFetch", { url: "https://example.com/a%0Ab" })).toBe("example.com/a%0Ab を開いた");
});
