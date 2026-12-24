import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DenError } from "../src/state/errors.ts";
import type { Manager } from "../src/manager.ts";
import { handle, handleHalted, serveUnix } from "../src/api/server.ts";

const fake = {
  daemon: () => ({ ok: true, max_online: 10 }),
  personaDesk: { list: async () => [{ id: "a" }] },
  eventDesk: {
    get: async (id: string) => {
      if (id === "nope") throw new DenError("not_found", "x");
      return { id };
    },
  },
  powerDesk: {
    turnOn: async () => {
      throw new DenError("slots_full", "枠が一杯");
    },
    split: async (repo: string, name: string, brief: string, from: string | null, group?: string | null) =>
      group === undefined ? { repo, name, brief, from } : { repo, name, brief, from, group },
  },
  napDesk: {
    diary: async (id: string, text: string, split?: string, session?: string) => ({ id, text, split, session }),
    oyasumi: async (id: string, text?: string | null, session?: string) => ({ id, slept: true, text, session }),
  },
  transcriptDesk: {
    personaOfSession: (session: string) => {
      if (session !== "s-a") throw new DenError("not_found", "den の人格ではありません");
      return "a";
    },
  },
  issueDesk: {
    work: async (repo: string) => {
      if (repo === "nope") throw new DenError("not_found", "x");
      return { repo, issues: [], pulls: [] };
    },
  },
} as unknown as Manager;

const call = (method: string, path: string, body?: unknown) =>
  handle(fake, new Request(`http://den${path}`, { method, body: body === undefined ? undefined : JSON.stringify(body) }));

test("一覧とデーモンの状態を返す", async () => {
  expect(await (await call("GET", "/personas")).json()).toEqual({ daemon: { ok: true, max_online: 10, web_origin: null }, personas: [{ id: "a" }] });
});

test("GET /personas の daemon.web_origin に、渡したコンソールの Origin を返す", async () => {
  const response = await handle(fake, new Request("http://den/personas"), { webOrigin: "https://den.example.ts.net:7443" });
  expect(((await response.json()) as { daemon: { web_origin: string | null } }).daemon.web_origin).toBe("https://den.example.ts.net:7443");
});

test("エラーの種類をステータスコードにする", async () => {
  expect((await call("GET", "/personas/nope")).status).toBe(404);
  expect((await call("POST", "/personas/a/turn_on")).status).toBe(409);
  expect((await call("GET", "/other")).status).toBe(404);
});

test("GET /repos/<短縮名>/work でリポジトリの issue と PR を返す", async () => {
  expect(await (await call("GET", "/repos/a/work")).json()).toEqual({ repo: "a", issues: [], pulls: [] });
  expect((await call("GET", "/repos/nope/work")).status).toBe(404);
  expect((await call("POST", "/repos/a/work")).status).toBe(404);
});

test("pin の経路はない", async () => {
  expect((await call("POST", "/personas/a/pin", { pinned: true })).status).toBe(404);
});

test("split の引き継ぎ元（from）は既定でなし", async () => {
  expect(await (await call("POST", "/personas/a/split", { name: "担当" })).json()).toEqual({ repo: "a", name: "担当", brief: "", from: null });
  expect(await (await call("POST", "/personas/a/split", { name: "担当", from: "a--x", brief: "指示" })).json()).toEqual({ repo: "a", name: "担当", brief: "指示", from: "a--x" });
  expect((await call("POST", "/personas/a/split", { name: "担当", from: 1 })).status).toBe(400);
});

test("diary は引き継ぎの日記の受け取り番号（split）を渡す", async () => {
  expect(await (await call("POST", "/personas/a/diary", { text: "日記" })).json()).toEqual({ id: "a", text: "日記" });
  expect(await (await call("POST", "/personas/a/diary", { text: "日記", split: "a--x" })).json()).toEqual({ id: "a", text: "日記", split: "a--x" });
  expect((await call("POST", "/personas/a/diary", { text: "日記", split: 1 })).status).toBe(400);
});

test("POST /oyasumi は、ボディの session でその人格を決める", async () => {
  // ロックの中で確かめ直せるように、session も渡す
  expect(await (await call("POST", "/oyasumi", { session: "s-a" })).json()).toEqual({ id: "a", slept: true, session: "s-a" });
  // ボディが空（スキルの python3 が CLAUDE_CODE_SESSION_ID がなくて止まった）か、session がなければ「session がありません」
  for (const body of [undefined, "", { text: "日記" }, { session: "" }]) {
    const response = await handle(fake, new Request("http://den/oyasumi", { method: "POST", body: typeof body === "object" ? JSON.stringify(body) : body }));
    expect(response.status).toBe(400);
    expect(((await response.json()) as { message: string }).message).toBe("session がありません");
  }
  // den の人格でないセッション
  const unknown = await call("POST", "/oyasumi", { session: "s-x" });
  expect(unknown.status).toBe(404);
  expect(((await unknown.json()) as { message: string }).message).toBe("den の人格ではありません");
  // session が文字列でない、知らない鍵（text・canon を渡すなど）は断る
  for (const body of [{ session: 1 }, { session: "s-a", text: "日記" }, { session: "s-a", canon: true }]) {
    expect((await call("POST", "/oyasumi", body)).status).toBe(400);
  }
});

test("前のエンドポイント（POST /diary、/canon、POST /personas/<id>/handoff）は知らないパス", async () => {
  for (const [method, path, body] of [
    ["POST", "/diary", { session: "s-a", text: "日記" }],
    ["GET", "/diary", undefined],
    ["GET", "/canon", undefined],
    ["POST", "/canon/connect", { repo: "me/c" }],
    ["POST", "/canon/disconnect", {}],
    ["POST", "/canon/sync", { sync: true }],
    ["POST", "/personas/a/handoff", { text: "日記" }],
  ] as const) {
    const response = await call(method, path, body);
    expect(response.status).toBe(404);
    expect(((await response.json()) as { error: string }).error).toBe("not_found");
  }
});

test("POST /personas/<id>/oyasumi のボディは text だけを読み、前の形の canon は読まない", async () => {
  expect(await (await call("POST", "/personas/a/oyasumi")).json()).toEqual({ id: "a", slept: true });
  expect(await (await call("POST", "/personas/a/oyasumi", { text: "日記" })).json()).toEqual({ id: "a", slept: true, text: "日記" });
  expect(await (await call("POST", "/personas/a/oyasumi", { canon: true })).json()).toEqual({ id: "a", slept: true });
  expect((await call("POST", "/personas/a/oyasumi", { text: 1 })).status).toBe(400);
});

test(
  "Unix ソケットで idleTimeout が効く",
  async () => {
    // 効かなければ既定の 10 秒が使われ、5 秒かかる応答が返ってしまう。
    const dir = await mkdtemp(join(tmpdir(), "den-"));
    const socket = join(dir, "idle.sock");
    const server = serveUnix(socket, 1, async () => {
      await Bun.sleep(5000);
      return Response.json({ ok: true });
    });
    try {
      // Bun は数秒単位で切るので、1 秒を指定しても切れるのは 4 秒ほど後になる。
      const result = await fetch("http://den/", { unix: socket }).then(
        () => "応答",
        () => "切断",
      );
      expect(result).toBe("切断");
    } finally {
      server.stop(true);
      await rm(dir, { recursive: true, force: true });
    }
  },
  10_000,
);

test("POST /restart は応答を返し、再起動を頼む", async () => {
  let restarted = 0;
  const restart = () => {
    restarted += 1;
  };
  const response = await handle(fake, new Request("http://den/restart", { method: "POST" }), { restart });
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ ok: true });
  expect(restarted).toBe(1);

  expect((await handle(fake, new Request("http://den/restart"), { restart })).status).toBe(404);
  expect(restarted).toBe(1);
});

test("restart を渡さなければ /restart の経路はない", async () => {
  expect((await call("POST", "/restart")).status).toBe(404);
});

test("Unix ソケットの POST /restart に応答が届く", async () => {
  const dir = await mkdtemp(join(tmpdir(), "den-"));
  const socket = join(dir, "restart.sock");
  let restarted = false;
  const server = serveUnix(socket, 10, (request) =>
    handle(fake, request, {
      restart: () => {
        restarted = true;
      },
    }),
  );
  try {
    const response = await fetch("http://den/restart", { method: "POST", unix: socket });
    expect(await response.json()).toEqual({ ok: true });
    expect(restarted).toBe(true);
  } finally {
    server.stop(true);
    await rm(dir, { recursive: true, force: true });
  }
});

test("split にプロファイルを渡せる", async () => {
  expect(await (await call("POST", "/personas/a/split", { name: "担当", group: "acme" })).json()).toEqual({ repo: "a", name: "担当", brief: "", from: null, group: "acme" });
  expect((await call("POST", "/personas/a/split", { name: "担当", group: 1 })).status).toBe(400);
});

test("POST /merge-check はフックの問い合わせを判定に渡す", async () => {
  const asked: unknown[] = [];
  const manager = {
    mergeDesk: {
      mergeCheck: async (...args: unknown[]) => {
        asked.push(args);
        return { decision: "deny", reason: "x" };
      },
    },
  } as unknown as Manager;
  const post = (body: unknown) => handle(manager, new Request("http://den/merge-check", { method: "POST", body: JSON.stringify(body) }));
  expect(await (await post({ session_id: "s", command: "gh pr merge 1", cwd: "/p/a" })).json()).toEqual({ decision: "deny", reason: "x" });
  await post({ session_id: "s", command: "gh pr merge" });
  expect(asked).toEqual([["s", "gh pr merge 1", "/p/a"], ["s", "gh pr merge", null]]);
  expect((await post({ command: "gh pr merge" })).status).toBe(400);
});

test("POST /work-refresh はフックのリクエストを問い合わせ直しに渡す", async () => {
  const asked: unknown[] = [];
  const manager = {
    githubDesk: {
      workRefresh: async (...args: unknown[]) => {
        asked.push(args);
        return { repos: ["a"] };
      },
    },
  } as unknown as Manager;
  const post = (body: unknown) => handle(manager, new Request("http://den/work-refresh", { method: "POST", body: JSON.stringify(body) }));
  expect(await (await post({ session_id: "s", command: "gh pr create --fill", cwd: "/p/a" })).json()).toEqual({ repos: ["a"] });
  await post({ session_id: "s", command: "git push" });
  // 標準出力の URL の行（output。なければ空）と、ツールの呼び出しの id（なければ null）も渡す
  await post({ session_id: "s", command: "gh pr edit -b x", cwd: "/p/a", output: "https://github.com/o/a/pull/3", tool_use_id: "t1" });
  expect(asked).toEqual([
    ["s", "gh pr create --fill", "/p/a", "", null],
    ["s", "git push", null, "", null],
    ["s", "gh pr edit -b x", "/p/a", "https://github.com/o/a/pull/3", "t1"],
  ]);
  expect((await post({ command: "git push" })).status).toBe(400);
});

test("マージ権の付け外し（set_merge）は Unix ソケットに出さない", async () => {
  let called = false;
  const manager = { mergeDesk: { setMerge: async () => (called = true) } } as unknown as Manager;
  for (const path of ["/personas/a/merge", "/personas/a/set_merge", "/personas/a/set-merge", "/set_merge", "/merge"]) {
    expect((await handle(manager, new Request(`http://den${path}`, { method: "POST", body: JSON.stringify({ mode: "all" }) }))).status).toBe(404);
  }
  expect(called).toBe(false);
});

test("マイグレーションが止まった den は、/health にプロンプトを足して返し、/restart を受け、ほかは halted で断る", async () => {
  let restarted = 0;
  const halted = (method: string, path: string) => handleHalted(new Request(`http://den${path}`, { method }), "頼み文", { restart: () => void restarted++ });
  expect(await halted("GET", "/health").json()).toEqual({ ok: true, halted: "頼み文" });
  expect(await halted("POST", "/restart").json()).toEqual({ ok: true });
  expect(restarted).toBe(1);
  const other = halted("GET", "/personas");
  expect(other.status).toBe(503);
  expect(await other.json()).toEqual({ error: "halted", message: "den の更新が止まっています: 頼み文" });
});
