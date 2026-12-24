import { expect, test } from "bun:test";
import { isRemoteUrl } from "../src/transcript/head.ts";
import { digestInput } from "../src/state/messages.ts";
import { redact } from "../src/transcript/redact.ts";
import { trimSlashes } from "../src/config/repos.ts";
import { OutputState } from "../src/filter/rule-checks.ts";
import { addressesIn, blockedDetail, stripRef, wrappedBody } from "../src/transcript/talk.ts";

type Result = { ok: true; ms: number } | { ok: false; error: string } | "timeout";

const CASES = [
  "redact-user-double",
  "redact-user-single",
  "remote-spaces",
  "remote-suggested-spaces",
  "wrapped-unclosed",
  "wrapped-no-gt",
  "wrapped-no-gt-at-all",
  "strip-ref-spaces",
  "reason-unclosed",
  "reason-lines",
  "uds-repeated",
  "digest-spaces",
  "remote-url-ats",
  "trailing-slashes",
];

/** 入力の名前を Worker に渡して走らせる。2 秒で打ち切る。 */
async function run(name: string): Promise<Result> {
  const worker = new Worker(new URL("./regex-worker.ts", import.meta.url).href);
  try {
    await new Promise<void>((resolve) => {
      worker.onmessage = () => resolve();
    });
    return await new Promise<Result>((resolve) => {
      const timer = setTimeout(() => resolve("timeout"), 2000);
      worker.onmessage = (event: MessageEvent<Result>) => {
        clearTimeout(timer);
        resolve(event.data);
      };
      worker.postMessage(name);
    });
  } finally {
    worker.terminate();
  }
}

for (const name of CASES) {
  test(`10 万字の意地悪な入力も 500 ms 以内に終わる: ${name}`, async () => {
    const result = await run(name);
    expect(result).not.toBe("timeout");
    if (result === "timeout" || !result.ok) throw new Error(JSON.stringify(result));
    // 2 乗なら 2 秒の打ち切りに当たる。混んだ環境の揺れを見込んで 500 ms まで許す
    expect(result.ms).toBeLessThan(500);
  });
}

/** 短い入力を `alphabet` の字の並べ方のすべてで作る（長さ `max` まで）。 */
function strings(alphabet: readonly string[], max: number): string[] {
  const out = [""];
  let layer = [""];
  for (let length = 1; length <= max; length++) {
    layer = layer.flatMap((head) => alphabet.map((char) => head + char));
    out.push(...layer);
  }
  return out;
}

test("-u・--user の利用者名とパスワードは、今までと同じに伏せる", () => {
  const old = (text: string) => text.replace(/(?<![A-Za-z0-9_-])(-u|--user)(=|[ \t]+)("[^"\n]*:[^"\n]*"|'[^'\n]*:[^'\n]*'|[^\s"'`;&|():]+:[^\s"'`;&|()]*)/g, "$1$2***");
  for (const tail of strings(['"', "'", ":", "a", " ", "\n"], 5)) {
    for (const head of ["-u ", "--user=", "curl -u "]) {
      const text = head + tail;
      // 伏せる規則のうち、-u の規則のほかは当たらない入力
      expect(redact(text)).toBe(old(text));
    }
  }
  expect(redact(`curl -u "me:p:w" x`)).toBe(`curl -u *** x`);
});

test("push の結果の remote: の行は、今までと同じに読む", () => {
  const old = (line: string) => /^remote:\s+.*https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/pull\/new\/(\S+)/.exec(line)?.[1] ?? null;
  const lines = [
    "remote:      https://github.com/o/r/pull/new/b",
    "remote: Create a pull request for 'b' on GitHub by visiting:",
    "remote:   see https://github.com/o/r/pull/new/b",
    "remote:https://github.com/o/r/pull/new/b",
    "remote: https://example.com/o/r/pull/new/b",
    "remote:",
    "remote: https://github.com/a/b/pull/new/x https://github.com/c/d/pull/new/y",
  ];
  for (const line of lines) expect(new OutputState(line).takeRemote()).toBe(old(line.trim()));
  expect(new OutputState("remote: Create a pull request for 'b' on GitHub").takeSuggested()).toBe("b");
});

test("受けた記録の本文の <cross-session-message> は、今までと同じに取り出す", () => {
  const old = (text: string) => {
    const body = /<cross-session-message\b[^>]*>([\s\S]*?)<\/cross-session-message>/.exec(text)?.[1];
    return body === undefined ? null : body.replace(/^\r?\n/, "").replace(/\r?\n$/, "");
  };
  const parts = ["<cross-session-message", "</cross-session-message>", ">", "s", " a", "\n"];
  for (const text of strings(parts, 4)) expect(wrappedBody(text)).toBe(old(text));
  expect(wrappedBody('<cross-session-message from="x">\nhi\n</cross-session-message>')).toBe("hi");
});

test("宛先の ` [ref]` は、今までと同じに外す", () => {
  const old = (to: string) => to.replace(/\s+\[[^\]\s]+\]$/, "");
  for (const to of strings(["x", " ", "\t", "[", "]"], 6)) expect(stripRef(to)).toBe(old(to));
  for (const to of ["a  [b]", "a \t\n [b]", "a   [b[c]", "   [b]", "a  [b] ", "a  [] "]) expect(stripRef(to)).toBe(old(to));
  expect(stripRef("🦊 den [abc12]")).toBe("🦊 den");
  expect(stripRef("🦊 den   [abc12]")).toBe("🦊 den");
});

test("結果の文の Reason: […] と、通知の文章のアドレスは、今までと同じに読む", () => {
  expect(blockedDetail({}, "Denied. Reason: [External System Writes] x").reason).toBe("External System Writes");
  expect(blockedDetail({}, "Reason: [").reason).toBeNull();
  expect(blockedDetail({}, "Reason: [a [b] c]").reason).toBe("a [b");
  const oldReason = (text: string) => /Reason: \[([^\]\n]+)\]/.exec(text)?.[1]?.trim() || null;
  const parts = ["Reason: [", "]", "\n", "a", "[", " "];
  for (const text of strings(parts, 5)) expect(blockedDetail({}, text).reason).toBe(oldReason(text));
  expect(addressesIn("to uds:/tmp/a/123.sock and bridge:cse_1 uds:x")).toEqual(["uds:/tmp/a/123.sock", "bridge:cse_1"]);
  const old = (text: string) => text.match(/(?:bridge:[A-Za-z0-9_-]+|uds:\S+?\.sock)/g) ?? [];
  for (const text of ["uds:/run/x.sock", "uds:/a.sock.sock", "uds:/a/b.sock,", "uds:a.so uds:b.sock"]) expect(addressesIn(text)).toEqual(old(text));
});

test("要約の履歴の改行を含む空白は、今までと同じに 1 つの空白にする", () => {
  const old = (text: string) => text.replace(/\s*\n\s*/g, " ");
  for (const digest of strings(["a", " ", "\n", "\t"], 6)) {
    const input = { body: "", summary: null, from: "a", to: "b", history: [{ self: true, name: "a", digest, act: null, doer: null }] };
    expect(digestInput(input)).toContain(`: ${old(digest)}\n</history>`);
  }
});

test("リモートの URL の見分けは、今までと同じ", () => {
  const old = (value: string) => value.includes("://") || /^[^/:]+@[^/:]+:/.test(value);
  for (const value of strings(["a", "@", ":", "/"], 6)) expect(isRemoteUrl(value)).toBe(old(value));
  expect(isRemoteUrl("git@github.com:o/r.git")).toBe(true);
});

test("末尾の / は、今までと同じに外す", () => {
  const old = (path: string) => (path.length > 1 ? path.replace(/\/+$/, "") : path);
  for (const path of strings(["a", "/"], 6)) expect(trimSlashes(path)).toBe(old(path));
});
