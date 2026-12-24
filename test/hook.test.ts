import { afterEach, beforeEach, expect, test } from "bun:test";
import { chmod, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mergeHook, refreshHook } from "../src/api/hook.ts";
import { serveUnix } from "../src/api/server.ts";

let dir: string;
let socket: string;
let server: { stop: (force?: boolean) => unknown } | null;
let asked: unknown[];

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "den-hook-"));
  socket = join(dir, "den.sock");
  server = null;
  asked = [];
});

afterEach(async () => {
  server?.stop(true);
  await rm(dir, { recursive: true, force: true });
});

/** `POST /merge-check` に `answer` を返す den。 */
function den(answer: (body: unknown) => Promise<Response> | Response) {
  server = serveUnix(socket, 10, async (request) => {
    const body = await request.json();
    asked.push({ method: request.method, path: new URL(request.url).pathname, body });
    return answer(body);
  });
}

const input = (command: string) => JSON.stringify({ session_id: "s1", cwd: "/p/a", hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command } });
const decision = (text: string) => (text ? JSON.parse(text).hookSpecificOutput : null);

test("gh と merge をどちらも含まなければ、問い合わせずに何も書かない", async () => {
  den(() => Response.json({ decision: "deny", reason: "x" }));
  expect(await mergeHook(input("git status"), { socket })).toBe("");
  expect(await mergeHook(input("gh pr view 85"), { socket })).toBe("");
  expect(await mergeHook(input("git merge main"), { socket })).toBe("");
  expect(asked).toEqual([]);
});

test("merge は大文字小文字を問わずに見る", async () => {
  den(() => Response.json({ decision: "none" }));
  await mergeHook(input("gh pr MERGE 5"), { socket });
  expect(asked).toHaveLength(1);
});

/** den の代わりに、渡された入力を `log` に残すだけのコマンドを `<dir>/<at>` に置く。 */
async function fakeDen(at: string, log: string): Promise<void> {
  const fake = join(dir, at);
  await Bun.write(fake, `#!/usr/bin/env bash\ncat >> ${JSON.stringify(log)}\necho >> ${JSON.stringify(log)}\n`);
  await chmod(fake, 0o755);
}

/** フックのスクリプトを走らせる環境。PATH の頭に `<dir>/bin` を足す。 */
const hookEnv = () => ({ ...process.env, HOME: dir, PATH: `${join(dir, "bin")}:${process.env.PATH ?? ""}` });

test("merge-check.sh は、入力に gh と merge がなければ den を起動しない。起動するのは PATH の den", async () => {
  const log = join(dir, "called.log");
  await fakeDen("bin/den", log);
  // 前の決め打ちの場所に置いた den は呼ばない
  await fakeDen("projects/den/dist/den", join(dir, "old.log"));
  const run = async (command: string) => {
    const proc = Bun.spawn(["bash", "plugin/scripts/merge-check.sh"], { stdin: new Blob([input(command)]), stdout: "pipe", env: hookEnv() });
    expect(await proc.exited).toBe(0);
  };
  const called = async () => (await Bun.file(log).exists() ? (await Bun.file(log).text()).split("\n").filter(Boolean).length : 0);
  await run("git status");
  await run("gh pr view 3");
  expect(await called()).toBe(0);
  await run("gh pr MERGE 5");
  await run("gh pr merge 5");
  expect(await called()).toBe(2);
  expect(await Bun.file(join(dir, "old.log")).exists()).toBe(false);
});

/** grep と cat だけが見つかる PATH（den は置かない）を `<dir>/tools` に作る。 */
async function toolsOnly(): Promise<string> {
  const tools = join(dir, "tools");
  for (const name of ["grep", "cat"]) {
    const found = Bun.which(name);
    expect(found).not.toBeNull();
    await Bun.write(join(tools, name), `#!/bin/sh\nexec ${JSON.stringify(found)} "$@"\n`);
    await chmod(join(tools, name), 0o755);
  }
  return tools;
}

/** フックのスクリプトを走らせ、標準出力の判定（なければ null）を返す。 */
async function runScript(script: string, env: Record<string, string>, cwd?: string): Promise<unknown> {
  const proc = Bun.spawn([Bun.which("bash")!, join(process.cwd(), "plugin/scripts", script)], { stdin: new Blob([input("gh pr merge 5")]), stdout: "pipe", env, cwd });
  const [stdout, code] = await Promise.all([new Response(proc.stdout).text(), proc.exited]);
  expect(code).toBe(0);
  return decision(stdout);
}

test("PATH に den がなく、den が動いている様子もなければ、den のない環境として何もせずに終わる", async () => {
  const tools = await toolsOnly();
  await fakeDen("projects/den/dist/den", join(dir, "old.log"));
  const env = { HOME: dir, PATH: tools, DEN_SOCKET: join(dir, "none.sock") };
  expect(await runScript("merge-check.sh", env)).toBeNull();
  expect(await runScript("work-refresh.sh", env)).toBeNull();
  expect(await Bun.file(join(dir, "old.log")).exists()).toBe(false);
});

test("merge-check.sh: PATH に den がなくても、den のソケットか repos.json があれば止める", async () => {
  const tools = await toolsOnly();
  const denied = { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: "den が PATH にありません" };
  await Bun.write(join(dir, "den.sock"), "");
  expect(await runScript("merge-check.sh", { HOME: dir, PATH: tools, DEN_SOCKET: join(dir, "den.sock") })).toEqual(denied);
  // DEN_SOCKET がなければ既定の場所を見る
  await Bun.write(join(dir, ".local/state/den/den.sock"), "");
  expect(await runScript("merge-check.sh", { HOME: dir, PATH: tools })).toEqual(denied);
  await rm(join(dir, ".local"), { recursive: true });
  await Bun.write(join(dir, ".config/den/repos.json"), "{}");
  expect(await runScript("merge-check.sh", { HOME: dir, PATH: tools, DEN_SOCKET: join(dir, "none.sock") })).toEqual(denied);
  await rm(join(dir, ".config"), { recursive: true });
  // DEN_STATE_DIR と DEN_CONFIG_DIR が付いていれば、その場所も見る
  await Bun.write(join(dir, "state/den.sock"), "");
  expect(await runScript("merge-check.sh", { HOME: dir, PATH: tools, DEN_STATE_DIR: join(dir, "state") })).toEqual(denied);
  await Bun.write(join(dir, "config/repos.json"), "{}");
  expect(await runScript("merge-check.sh", { HOME: dir, PATH: tools, DEN_CONFIG_DIR: join(dir, "config") })).toEqual(denied);
  expect(await runScript("merge-check.sh", { HOME: dir, PATH: tools })).toBeNull();
  // work-refresh.sh は止めない
  expect(await runScript("work-refresh.sh", { HOME: dir, PATH: tools })).toBeNull();
});

test("PATH の相対の項目で見つかった den は呼ばない。merge-check.sh は止め、work-refresh.sh は何もしない", async () => {
  const tools = await toolsOnly();
  const log = join(dir, "called.log");
  await fakeDen("repo/den", log);
  expect(await runScript("merge-check.sh", { HOME: dir, PATH: `repo:${tools}` }, dir)).toEqual({
    hookEventName: "PreToolUse",
    permissionDecision: "deny",
    permissionDecisionReason: "PATH の den が絶対パスではありません",
  });
  expect(await runScript("work-refresh.sh", { HOME: dir, PATH: `repo:${tools}` }, dir)).toBeNull();
  expect(await Bun.file(log).exists()).toBe(false);
});

test("merge-check.sh: den のコマンドが落ちたら止める", async () => {
  await Bun.write(join(dir, "bin/den"), "#!/usr/bin/env bash\nexit 3\n");
  await chmod(join(dir, "bin/den"), 0o755);
  expect(await runScript("merge-check.sh", hookEnv())).toEqual({ hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: "den に接続できないためブロックしました" });
});

test("session_id、command、cwd を POST /merge-check に渡す", async () => {
  den(() => Response.json({ decision: "none" }));
  await mergeHook(input("gh pr merge 85"), { socket });
  expect(asked).toEqual([{ method: "POST", path: "/merge-check", body: { session_id: "s1", command: "gh pr merge 85", cwd: "/p/a" } }]);
});

test("allow は、単独の gh pr merge なら permissionDecision を allow で書き出す", async () => {
  den(() => Response.json({ decision: "allow" }));
  expect(decision(await mergeHook(input("gh pr merge 85 -R owner/repo --merge"), { socket }))).toEqual({ hookEventName: "PreToolUse", permissionDecision: "allow" });
});

test("allow でも、ほかの操作とつないだコマンドや、決まった一覧にないオプションなら何も書かない", async () => {
  den(() => Response.json({ decision: "allow" }));
  for (const command of ["gh pr merge 85 -R owner/repo && echo ok", "gh pr merge 85 --body-file body.md", "gh pr merge 85 -F body.md", "gh pr merge 85 --admin", "gh pr merge 85 --delete-branch", "gh pr merge 85 -d", "gh pr merge 85 --auto", "gh pr merge 85 --unknown"]) {
    expect({ command, out: await mergeHook(input(command), { socket }) }).toEqual({ command, out: "" });
  }
});

test("deny は permissionDecision を deny で、理由を添えて書き出す", async () => {
  den(() => Response.json({ decision: "deny", reason: "マージ権がありません" }));
  expect(decision(await mergeHook(input("gh pr merge 85"), { socket }))).toEqual({
    hookEventName: "PreToolUse",
    permissionDecision: "deny",
    permissionDecisionReason: "マージ権がありません",
  });
});

test("none は何も書かない", async () => {
  den(() => Response.json({ decision: "none" }));
  expect(await mergeHook(input("gh pr merge 85"), { socket })).toBe("");
});

const UNREACHABLE = { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: "den に接続できないためブロックしました" };

test("den に届かなければ止める", async () => {
  expect(decision(await mergeHook(input("gh pr merge 85"), { socket }))).toEqual(UNREACHABLE);
});

test("時間切れなら止める", async () => {
  den(async () => {
    await Bun.sleep(1000);
    return Response.json({ decision: "allow" });
  });
  expect(decision(await mergeHook(input("gh pr merge 85"), { socket, timeoutMs: 100 }))).toEqual(UNREACHABLE);
});

test("壊れた応答なら止める", async () => {
  for (const answer of [
    () => new Response("not json"),
    () => Response.json({ error: "internal" }, { status: 500 }),
    () => Response.json({ decision: "maybe" }),
    () => Response.json({ decision: "deny" }),
    () => Response.json([1]),
  ]) {
    den(answer);
    expect(decision(await mergeHook(input("gh pr merge 85"), { socket }))).toEqual(UNREACHABLE);
    server?.stop(true);
  }
});

test("フックの入力を読めなければ止める", async () => {
  expect(decision(await mergeHook("{broken gh merge", { socket })).permissionDecision).toBe("deny");
});

test("den hook merge-check は判定を標準出力に書き、届かなくても終了コード 0 で止める", async () => {
  const proc = Bun.spawn(["bun", "src/cli.ts", "hook", "merge-check"], {
    stdin: new Blob([input("gh pr merge 85")]),
    stdout: "pipe",
    stderr: "pipe",
    env: { ...process.env, DEN_SOCKET: socket },
  });
  const [stdout, code] = await Promise.all([new Response(proc.stdout).text(), proc.exited]);
  expect(code).toBe(0);
  expect(decision(stdout.trim())).toEqual(UNREACHABLE);
});

// den hook work-refresh

test("work-refresh は gh issue・gh pr・gh api・git push の後に、session_id、command、cwd を POST /work-refresh に渡す", async () => {
  den(() => Response.json({ repos: ["a"] }));
  expect(await refreshHook(input("gh pr create --fill"), { socket })).toBe(true);
  expect(await refreshHook(input("git push -u origin fix/1"), { socket })).toBe(true);
  expect(await refreshHook(input("gh api -X PATCH repos/o/a/issues/1 -f state=closed"), { socket })).toBe(true);
  expect(asked).toEqual([
    { method: "POST", path: "/work-refresh", body: { session_id: "s1", command: "gh pr create --fill", cwd: "/p/a", output: "" } },
    { method: "POST", path: "/work-refresh", body: { session_id: "s1", command: "git push -u origin fix/1", cwd: "/p/a", output: "" } },
    { method: "POST", path: "/work-refresh", body: { session_id: "s1", command: "gh api -X PATCH repos/o/a/issues/1 -f state=closed", cwd: "/p/a", output: "" } },
  ]);
});

test("work-refresh は標準出力（tool_response）のうち、GitHub の URL の行だけを output で渡し、成功したときだけ tool_use_id を渡す", async () => {
  den(() => Response.json({ repos: ["a"] }));
  const stdout = "Uploading…\nhttps://github.com/o/a/pull/3\n  https://github.com/o/a/issues/4  \nsee https://github.com/o/a/pull/5\n";
  const hook = (response: object) => JSON.stringify({ session_id: "s1", cwd: "/p/a", hook_event_name: "PostToolUse", tool_name: "Bash", tool_use_id: "t1", tool_input: { command: "gh pr edit -b x" }, tool_response: { stdout, stderr: "secret", ...response } });
  expect(await refreshHook(hook({ interrupted: false }), { socket })).toBe(true);
  // 失敗した（止めた）ときは、ツールの呼び出しの id を渡さない（den は読み直さない）
  expect(await refreshHook(hook({ interrupted: true }), { socket })).toBe(true);
  const body = { session_id: "s1", command: "gh pr edit -b x", cwd: "/p/a", output: "https://github.com/o/a/pull/3\nhttps://github.com/o/a/issues/4" };
  expect(asked).toEqual([
    { method: "POST", path: "/work-refresh", body: { ...body, tool_use_id: "t1" } },
    { method: "POST", path: "/work-refresh", body },
  ]);
});

test("work-refresh は読むだけのコマンドとほかのコマンドでは頼まない", async () => {
  den(() => Response.json({ repos: [] }));
  for (const command of ["gh pr view 85", "gh pr list", "gh api repos/o/a/pulls", "gh api -X GET repos/o/a/issues", "gh issue status", "gh pr diff 3", "gh pr checks 3 -R o/a", "git status", "git pull", "echo 'gh pr create'"]) {
    expect(await refreshHook(input(command), { socket })).toBe(false);
  }
  expect(await refreshHook("{broken gh push", { socket })).toBe(false);
  expect(asked).toEqual([]);
});

test("work-refresh は den に届かなくても、時間切れでも失敗にしない", async () => {
  expect(await refreshHook(input("gh pr create --fill"), { socket })).toBe(false);
  den(async () => {
    await Bun.sleep(1000);
    return Response.json({ repos: [] });
  });
  expect(await refreshHook(input("gh pr create --fill"), { socket, timeoutMs: 100 })).toBe(false);
});

test("work-refresh.sh は tool_input のコマンドに gh も push もなければ den を起動しない。出力（tool_response）は見ない", async () => {
  const log = join(dir, "called.log");
  await fakeDen("bin/den", log);
  const run = async (command: string, output: string) => {
    const hook = { session_id: "s1", cwd: "/p/a", hook_event_name: "PostToolUse", tool_name: "Bash", tool_input: { command }, tool_response: { stdout: output, stderr: "" } };
    const proc = Bun.spawn(["bash", "plugin/scripts/work-refresh.sh"], { stdin: new Blob([JSON.stringify(hook)]), stdout: "pipe", env: hookEnv() });
    const [stdout, code] = await Promise.all([new Response(proc.stdout).text(), proc.exited]);
    expect(code).toBe(0);
    expect(stdout).toBe("");
  };
  const called = async () => (await Bun.file(log).exists() ? (await Bun.file(log).text()).split("\n").filter(Boolean).length : 0);
  await run("ls -la", "git push の手順と gh pr create の説明");
  expect(await called()).toBe(0);
  await run("gh pr create --fill", "https://github.com/o/a/pull/1");
  await run("git push", "");
  expect(await called()).toBe(2);
  // 2 行目以降の行頭と、タブの後（JSON では `\ngh`・`\tgh`）
  await run("cat a\ngh issue create -t t -b b", "");
  await run("if true; then\n\tgh issue create -t t -b b\nfi", "");
  await run("cat a\ngit push", "");
  expect(await called()).toBe(5);
  await run("cat a\nls night\nhigh", "gh issue create");
  expect(await called()).toBe(5);
});

test("den hook work-refresh は何も書き出さず、届かなくても終了コード 0", async () => {
  const proc = Bun.spawn(["bun", "src/cli.ts", "hook", "work-refresh"], {
    stdin: new Blob([input("gh pr create --fill")]),
    stdout: "pipe",
    stderr: "pipe",
    env: { ...process.env, DEN_SOCKET: socket },
  });
  const [stdout, code] = await Promise.all([new Response(proc.stdout).text(), proc.exited]);
  expect(code).toBe(0);
  expect(stdout).toBe("");
});
