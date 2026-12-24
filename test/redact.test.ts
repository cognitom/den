import { expect, test } from "bun:test";
import { redact, redactCommand, secretField } from "../src/transcript/redact.ts";

test("ツールの入力のキーの名前が秘密らしいかは、語の区切りで見る", () => {
  for (const name of ["token", "password", "passwd", "secret", "api_key", "apiKey", "APIKEY", "x-api-key", "private_key", "accessToken", "client_secret", "clientsecret", "auth", "Authorization", "cookie", "credentials", "signature"]) {
    expect([name, secretField(name)]).toEqual([name, true]);
  }
  for (const name of ["issue_key", "key", "keywords", "author", "session_id", "session", "monkey", "code", "tokenizer", "description"]) {
    expect([name, secretField(name)]).toEqual([name, false]);
  }
});

test("環境変数の代入の値を伏せる。コマンドだけで、本文では伏せない。コマンドの置き換えは残す", () => {
  expect(redactCommand("GH_TOKEN=abc123 gh pr list")).toBe("GH_TOKEN=*** gh pr list");
  expect(redactCommand("export FOO='a b' && BAR=\"c d\" run")).toBe("export FOO=*** && BAR=*** run");
  expect(redactCommand("cd x; A=1 B=2 make")).toBe("cd x; A=*** B=*** make");
  expect(redactCommand("n=$(gh issue create --title t)")).toBe("n=$(gh issue create --title t)");
  expect(redactCommand("git -c user.name=me commit")).toBe("git -c user.name=me commit");
  expect(redact("FOO=bar のように書く")).toBe("FOO=bar のように書く");
});

test("名前に token・password・passwd・secret・key を含むオプションの値を伏せる", () => {
  expect(redactCommand("cli --token=abc --password hunter2 --api-key 'x y' --client-secret=\"s\" --passwd p")).toBe(
    "cli --token=*** --password *** --api-key *** --client-secret=*** --passwd ***",
  );
  expect(redactCommand("cli -KEY v")).toBe("cli -KEY ***");
  // 値のないフラグの後のオプションは伏せない
  expect(redactCommand("cli --no-token --verbose")).toBe("cli --no-token --verbose");
  // 名前に含まないオプションと、語の途中の - は伏せない
  expect(redactCommand("git push --force origin main")).toBe("git push --force origin main");
  expect(redact("monkey-key value")).toBe("monkey-key value");
});

test("ghp_・gho_・ghs_・github_pat_・sk-・xox で始まる語を伏せる", () => {
  expect(redact("token ghp_AbC123 と gho_x と ghs_y と github_pat_11AA_bb")).toBe("token *** と *** と *** と ***");
  expect(redact("key: sk-ant-api03-xyz, slack xoxb-1-2-3")).toBe("key: ***, slack ***");
  // 語の途中は伏せない
  expect(redact("task-runner disk-usage")).toBe("task-runner disk-usage");
});

test("Authorization: に続く値と、URL の利用者名とパスワードを伏せる", () => {
  expect(redactCommand(`curl -H "Authorization: Bearer abc.def" https://api.example.com`)).toBe(`curl -H "Authorization: ***" https://api.example.com`);
  expect(redact("authorization: token xyz\n次の行")).toBe("authorization: ***\n次の行");
  expect(redact("git clone https://user:pass@github.com/o/r.git")).toBe("git clone https://***@github.com/o/r.git");
  expect(redact("see https://token@example.com/x and https://example.com/y@z")).toBe("see https://***@example.com/x and https://example.com/y@z");
  // JSON などの形
  expect(redact(`{"Authorization": "Bearer abc", "x": 1}`)).toBe(`{"Authorization": "***", "x": 1}`);
  expect(redact(`headers: { 'authorization':'token xyz' }`)).toBe(`headers: { 'authorization':'***' }`);
});

test("名前に token などを含む name=value は、引用符・&・? の後でも伏せる。curl -u の利用者名とパスワードも伏せる", () => {
  expect(redactCommand("curl -d 'client_secret=abc&refresh_token=xyz&grant_type=r' https://x")).toBe("curl -d 'client_secret=***&refresh_token=***&grant_type=r' https://x");
  expect(redact("https://example.com/cb?api_key=k1&page=2#access_token=t")).toBe("https://example.com/cb?api_key=***&page=2#access_token=***");
  expect(redact(`"password=hunter2"`)).toBe(`"password=***"`);
  expect(redactCommand("curl -u alice:s3cret https://x && curl --user='bob:pw' https://y")).toBe("curl -u *** https://x && curl --user=*** https://y");
  // コロンのない -u（git push -u など）は伏せない
  expect(redactCommand("git push -u origin fix/148")).toBe("git push -u origin fix/148");
  // コマンドの置き換えは残す
  expect(redactCommand("cli --token $(cat f) TOKEN=$(cat g)")).toBe("cli --token $(cat f) TOKEN=$(cat g)");
});

test("name=value は、名前に code・credential・signature を含むものも伏せる。オプションは伏せない", () => {
  expect(redact("https://x.example/cb?code=abc123&state=s")).toBe("https://x.example/cb?code=***&state=s");
  expect(redact("https://b.example/f?X-Amz-Credential=AKIA%2Fx&X-Amz-Signature=beef&X-Amz-Expires=60")).toBe(
    "https://b.example/f?X-Amz-Credential=***&X-Amz-Signature=***&X-Amz-Expires=60",
  );
  // オプションの名前には足さない（--exit-code の後ろの引数を伏せない）
  expect(redactCommand("git diff --exit-code HEAD")).toBe("git diff --exit-code HEAD");
  expect(redactCommand("gpg --verify-signature f")).toBe("gpg --verify-signature f");
  // 名前に含まない name=value は伏せない
  expect(redact("https://x.example/?page=2&sort=new")).toBe("https://x.example/?page=2&sort=new");
});

test("長い入力（10 万字）でも二乗の時間にならない", () => {
  const inputs = [
    "-".repeat(100_000),
    "a".repeat(100_000),
    `--${"key".repeat(33_333)}`,
    `--${"a-".repeat(50_000)}`,
    "a.".repeat(50_000),
    "a=".repeat(50_000),
    "key".repeat(33_333) + "=",
    "-u " + "a".repeat(100_000),
    "Authorization:" + " ".repeat(100_000),
    "x://".repeat(25_000),
  ];
  for (const input of inputs) {
    const started = performance.now();
    redactCommand(input);
    expect(performance.now() - started).toBeLessThan(500);
  }
});
