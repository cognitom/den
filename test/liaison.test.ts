import { expect, test } from "bun:test";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Claude, type ExecResult } from "../src/claude/claude.ts";
import { LIAISON_CHIRPS, LIAISON_HELLO, LIAISON_NAME, Liaison, liaisonHash, liaisonPrompt, localDay, waitScript } from "../src/config/liaison.ts";

/** `claude` の代わり。`agents` は生きているバックグラウンドセッションを返し、`--bg` で新しいバックグラウンドセッションを起動する。呼んだ引数を残す。 */
function fakeClaude(options: { failStart?: boolean } = {}) {
  const calls: string[][] = [];
  const alive = new Set<string>();
  let next = 0;
  const exec = async (args: string[]): Promise<ExecResult> => {
    calls.push(args);
    if (args[0] === "agents") {
      return { code: 0, stdout: JSON.stringify([...alive].map((id, i) => ({ id, sessionId: `s-${id}`, pid: 1000 + i, cwd: "/tmp" }))), stderr: "" };
    }
    if (args[0] === "--bg") {
      if (options.failStart) return { code: 1, stdout: "", stderr: "だめ" };
      await Bun.sleep(5);
      const id = `0000000${++next}`.slice(-8);
      alive.add(id);
      return { code: 0, stdout: `backgrounded · ${id}`, stderr: "" };
    }
    return { code: 0, stdout: "", stderr: "" };
  };
  return { claude: new Claude(exec), calls, alive, starts: () => calls.filter((args) => args[0] === "--bg") };
}

async function liaison(fake: ReturnType<typeof fakeClaude>, now: () => number = Date.now) {
  const dir = await mkdtemp(join(tmpdir(), "den-liaison-"));
  const file = join(dir, "liaison.json");
  const claudeConfig = join(dir, "claude.json");
  await Bun.write(claudeConfig, "{}");
  const made = new Liaison({ claude: fake.claude, file, cwd: join(dir, "liaison"), claudeConfig, socket: "/run/den.sock", debugFile: join(dir, "liaison.log"), now, isAlive: () => true });
  return { made, file, dir, claudeConfig };
}

test("連絡係がいなければ、Haiku でツールを絞って起動し、バックグラウンドセッションの ID を覚える。動いていれば起動しない", async () => {
  const fake = fakeClaude();
  const { made, file, dir } = await liaison(fake);
  expect(made.state).toBe("starting");
  expect(await made.ensure()).toBe("running");
  const [start] = fake.starts();
  expect(start).toContain("--model");
  expect(start![start!.indexOf("--model") + 1]).toBe("haiku");
  expect(start![start!.indexOf("--name") + 1]).toBe(LIAISON_NAME);
  expect(start![start!.indexOf("--tools") + 1]).toBe("Bash,SendMessage,ListAgents,ToolSearch");
  expect(start).not.toContain("--remote-control");
  // 利用者の設定（remoteControlAtStartup: true）があっても Remote Control なしで起動するよう、打ち消す設定を渡す
  expect(start!.filter((arg) => arg === "--settings")).toHaveLength(1);
  expect(JSON.parse(start![start!.indexOf("--settings") + 1]!)).toEqual({ remoteControlAtStartup: false });
  // 指示はシステムプロンプトで渡し、チャットの最初には「♪」だけを送る
  expect(start![start!.indexOf("--append-system-prompt") + 1]).toBe(liaisonPrompt());
  expect(start!.slice(start!.indexOf("--") + 1)).toEqual(["♪"]);
  expect(LIAISON_HELLO).toBe("♪");
  // --allowedTools の値は、次の「--」で始まる引数の手前まで
  const allowedFrom = start!.indexOf("--allowedTools") + 1;
  const allowedTo = start!.findIndex((arg, i) => i >= allowedFrom && arg.startsWith("--"));
  expect(start!.slice(allowedFrom, allowedTo)).toEqual(["Bash(sh notices.sh)", "SendMessage", "ListAgents", "ToolSearch"]);
  // 待つコマンドは連絡係のディレクトリのファイルにする
  const saved = await Bun.file(file).json();
  const home = join(dir, "liaison");
  expect(saved).toEqual({ job_id: "00000001", day: localDay(Date.now()), hash: liaisonHash("/run/den.sock", home), gen: expect.any(String) });
  expect(await Bun.file(join(home, "notices.sh")).text()).toBe(waitScript("/run/den.sock", saved.gen, home));
  // お知らせを書くファイルはマークごとに分ける
  expect(waitScript("/run/den.sock", saved.gen, home)).toContain(`-o '${home}/notices-${saved.gen}.out'`);
  // 今の連絡係のマークの待つコマンドだけを受ける
  expect(made.accepts(saved.gen)).toBe(true);
  expect(made.accepts("前の印")).toBe(false);
  expect(made.accepts(null)).toBe(false);
  // 起動する前に、連絡係のディレクトリを作って trust を記録する
  expect((await Bun.file(join(dir, "claude.json")).json()).projects[join(dir, "liaison")]).toEqual({ hasTrustDialogAccepted: true });
  expect(await made.ensure()).toBe("running");
  expect(fake.starts()).toHaveLength(1);
});

test("連絡係が止まっていたら新しく起動する。den を起動し直しても、覚えたバックグラウンドセッションが動いていれば起動しない", async () => {
  const fake = fakeClaude();
  const { made, file, dir, claudeConfig } = await liaison(fake);
  await made.ensure();
  fake.alive.clear();
  expect(await made.ensure()).toBe("running");
  expect(fake.starts()).toHaveLength(2);
  // 止まった前のバックグラウンドセッションは一覧から外す
  expect(fake.calls).toContainEqual(["rm", "00000001"]);
  const again = new Liaison({ claude: fake.claude, file, cwd: join(dir, "liaison"), claudeConfig, socket: "/run/den.sock", debugFile: join(dir, "liaison.log"), isAlive: () => true });
  expect(await again.ensure()).toBe("running");
  expect(fake.starts()).toHaveLength(2);
});

test("見回りが重なっても、続けて起動しない", async () => {
  const fake = fakeClaude();
  const { made } = await liaison(fake);
  await Promise.all([made.ensure(), made.ensure(), made.ensure()]);
  expect(fake.starts()).toHaveLength(1);
});

test("起動できなければ止まっているとし、5 分たつまで試し直さない", async () => {
  const fake = fakeClaude({ failStart: true });
  let now = 0;
  const { made } = await liaison(fake, () => now);
  expect(await made.ensure()).toBe("stopped");
  expect(await made.ensure()).toBe("stopped");
  expect(fake.starts()).toHaveLength(1);
  now = 5 * 60_000;
  await made.ensure();
  expect(fake.starts()).toHaveLength(2);
});

test("待つコマンドは den のソケットの GET /notices を呼び直し、プロンプトはそれを裏で走らせて text をそのまま送る", () => {
  expect(waitScript("/home/u/.local/state/den/den.sock", "g1", "/l")).toContain("--unix-socket '/home/u/.local/state/den/den.sock' 'http://den/notices?wait=50&gen=g1'");
  expect(liaisonPrompt()).toContain("出力が空なら、何も送らずに終わる");
  expect(liaisonPrompt()).toContain("`sh notices.sh` を run_in_background");
  expect(liaisonPrompt()).toContain("SendMessage");
  expect(liaisonPrompt()).toContain("宛先は `address` が null でなければ `address`（そのまま書く）、null なら `to`");
  expect(liaisonPrompt()).toContain("`address` に送って宛先が見つからないと言われたら、`to` を宛先にしてもう一度送る");
});

test("連絡係への指示は、会話の履歴に頼らず、まずツールを呼び、待機スクリプトを 1 つだけ実行し、チャットへの返事を番の終わりにさえずりの候補のどれか 1 つだけにすることを書く", () => {
  const prompt = liaisonPrompt();
  expect(prompt).not.toContain("最初の");
  expect(prompt).toContain("いつも、まずツールを呼んで");
  expect(prompt).toContain("その番のツールをすべて呼び終えた後だけ");
  expect(prompt).toContain("待機スクリプトが実行中でなければ");
  expect(prompt).toContain("2 つ同時に実行しない");
  expect(prompt).toContain("notices をすべて送ってから、もう一度実行する");
  expect(prompt).toContain(`さえずり（${LIAISON_CHIRPS.map((c) => `「${c}」`).join("")}）のどれか 1 つだけ`);
  expect(prompt).toContain("番の終わりにだけ書きます");
  expect(LIAISON_CHIRPS).toContain(LIAISON_HELLO as (typeof LIAISON_CHIRPS)[number]);
});

/**
 * 差し替える時刻と、起動し直すときのお知らせの止め（`hold` が返す値と、止めた・外した回数）。
 * `hold` が false なのは、連絡係が GET /notices を待っていない（お知らせを送っている途中）か、決める間にお知らせを渡したとき。
 */
type Clock = { now: number; hold?: boolean; holds?: number; releases?: number };

/**
 * 時刻とお知らせの止めを差し替えた連絡係。GET /notices はいつも今呼んだことにする（5 分の起動し直しには当てない）。
 * `dir` に liaison.json と連絡係のディレクトリを置く（同じ `dir` なら den を起動し直したのと同じ）。
 */
async function timedLiaison(fake: ReturnType<typeof fakeClaude>, clock: Clock, dir?: string) {
  dir ??= await mkdtemp(join(tmpdir(), "den-liaison-"));
  const claudeConfig = join(dir, "claude.json");
  await Bun.write(claudeConfig, "{}");
  return new Liaison({
    claude: fake.claude,
    file: join(dir, "liaison.json"),
    cwd: join(dir, "liaison"),
    claudeConfig,
    socket: "/s",
    debugFile: join(dir, "l.log"),
    now: () => clock.now,
    isAlive: () => true,
    polled: () => clock.now,
    hold: async () => {
      clock.holds = (clock.holds ?? 0) + 1;
      return clock.hold ?? true;
    },
    release: () => void (clock.releases = (clock.releases ?? 0) + 1),
  });
}

test("日をまたいだら、GET /notices を待っている間に止めて起動し直し、ログに理由を残す。同じ日でプロンプトも同じなら起動し直さない", async () => {
  const fake = fakeClaude();
  const clock: Clock = { now: new Date(2026, 10, 16, 9, 0).getTime() };
  const made = await timedLiaison(fake, clock);
  await made.ensure();
  const before = made as unknown as { gen: string };
  const firstGen = before.gen;
  clock.now = new Date(2026, 10, 16, 23, 59).getTime();
  await made.ensure();
  expect(fake.starts()).toHaveLength(1);
  expect(clock.holds ?? 0).toBe(0);
  // お知らせを送っている途中（待っていない）か、止めると決める間にお知らせを渡していたら（hold が false）、日をまたいでも次の見回りに回す
  clock.now = new Date(2026, 10, 17, 0, 1).getTime();
  clock.hold = false;
  expect(await made.ensure()).toBe("running");
  expect(fake.starts()).toHaveLength(1);
  expect(clock.releases ?? 0).toBe(0);
  const logged: string[] = [];
  const original = console.error;
  console.error = (...args: unknown[]) => void logged.push(args.join(" "));
  try {
    clock.hold = true;
    expect(await made.ensure()).toBe("running");
  } finally {
    console.error = original;
  }
  expect(fake.starts()).toHaveLength(2);
  expect(fake.calls).toContainEqual(["stop", "00000001"]);
  expect(fake.calls).toContainEqual(["rm", "00000001"]);
  expect(logged).toContain("liaison: 日をまたいだので、再起動します");
  // 止めてから新しく起動し終わるまでお知らせを渡さず、起動したら外す。前の連絡係の待つコマンドは受けない
  expect([clock.holds, clock.releases]).toEqual([2, 1]);
  expect(made.accepts(firstGen)).toBe(false);
  expect(made.accepts(before.gen)).toBe(true);
  // 起動し直した日のうちは、もう起動し直さない
  clock.now = new Date(2026, 10, 17, 22, 0).getTime();
  await made.ensure();
  expect(fake.starts()).toHaveLength(2);
});

test("プロンプトか待つコマンドが、動いている連絡係を起動したときと違えば、日をまたぐのを待たずに起動し直す", async () => {
  const fake = fakeClaude();
  const clock: Clock = { now: new Date(2026, 10, 16, 9, 0).getTime() };
  const dir = await mkdtemp(join(tmpdir(), "den-liaison-"));
  const file = join(dir, "liaison.json");
  // 別のプロンプトで起動した連絡係が動いている（そのマークの待つコマンドを受ける）
  fake.alive.add("0000000a");
  await Bun.write(file, JSON.stringify({ job_id: "0000000a", day: localDay(clock.now), hash: "前の頼み", gen: "前の印" }));
  const logged: string[] = [];
  const original = console.error;
  console.error = (...args: unknown[]) => void logged.push(args.join(" "));
  try {
    clock.hold = false;
    const old = await timedLiaison(fake, clock, dir);
    expect(old.accepts("前の印")).toBe(true);
    await old.ensure();
    expect(fake.starts()).toHaveLength(0);
    clock.hold = true;
    const made = await timedLiaison(fake, clock, dir);
    await made.ensure();
    expect(fake.starts()).toHaveLength(1);
    expect(fake.calls).toContainEqual(["stop", "0000000a"]);
    expect(logged).toContain("liaison: 起動の中身が変わったので、再起動します");
    // 起動し直した後は、プロンプトが同じなので起動し直さない
    await made.ensure();
    expect(fake.starts()).toHaveLength(1);
  } finally {
    console.error = original;
  }
  const home = join(dir, "liaison");
  const saved = await Bun.file(file).json();
  expect(saved).toEqual({ job_id: "00000001", day: "2026-11-16", hash: liaisonHash("/s", home), gen: expect.any(String) });
  // den を起動し直しても、同じ日に同じプロンプトで起動した連絡係なら、起動し直さず、そのマークを受ける
  const again = await timedLiaison(fake, clock, dir);
  expect(again.accepts(saved.gen)).toBe(true);
  expect(again.accepts(null)).toBe(false);
  await again.ensure();
  expect(fake.starts()).toHaveLength(1);
  // 待つコマンド（ソケット、連絡係のディレクトリ）が変われば hash も変わる。マークは hash に入れない
  expect(liaisonHash("/s", home)).not.toBe(liaisonHash("/t", home));
  expect(liaisonHash("/s", home)).not.toBe(liaisonHash("/s", "/x"));
});

test("liaison.json のフィールドが欠けていても job_id が読めれば、動いている連絡係を止めてから起動し直す（2 つ目を並べて起動しない）", async () => {
  const fake = fakeClaude();
  const clock: Clock = { now: new Date(2026, 10, 16, 9, 0).getTime() };
  const dir = await mkdtemp(join(tmpdir(), "den-liaison-"));
  const file = join(dir, "liaison.json");
  fake.alive.add("0000000a");
  await Bun.write(file, JSON.stringify({ job_id: "0000000a", day: localDay(clock.now), hash: liaisonHash("/s", join(dir, "liaison")) }));
  const logged: string[] = [];
  const original = console.error;
  console.error = (...args: unknown[]) => void logged.push(args.join(" "));
  try {
    clock.hold = true;
    const made = await timedLiaison(fake, clock, dir);
    await made.ensure();
    expect(fake.calls).toContainEqual(["stop", "0000000a"]);
    expect(fake.starts()).toHaveLength(1);
  } finally {
    console.error = original;
  }
  expect((await Bun.file(file).json()).job_id).toBe("00000001");
});

test("起動している間は新しいマークだけを受け、liaison.json に保存し終えてからマークを確定させる。保存できなければ起動した連絡係を止める", async () => {
  const fake = fakeClaude();
  const clock: Clock = { now: new Date(2026, 10, 16, 9, 0).getTime() };
  const dir = await mkdtemp(join(tmpdir(), "den-liaison-"));
  const made = await timedLiaison(fake, clock, dir);
  await made.ensure();
  const first = (made as unknown as { gen: string }).gen;
  // 次の日に起動し直す。起動している途中は、新しい待つコマンドのマークだけを受ける
  clock.now = new Date(2026, 10, 17, 9, 0).getTime();
  const start = fake.claude.start.bind(fake.claude);
  let during = null as [boolean, boolean] | null;
  fake.claude.start = async (options) => {
    const gen = /gen=([0-9a-f-]+)/.exec(await Bun.file(join(dir, "liaison", "notices.sh")).text())![1]!;
    during = [made.accepts(first), made.accepts(gen)];
    return start(options);
  };
  // liaison.json をディレクトリにして、保存に失敗させる
  const file = join(dir, "liaison.json");
  await rm(file);
  await mkdir(file);
  const original = console.error;
  console.error = () => {};
  try {
    expect(await made.ensure()).toBe("stopped");
  } finally {
    console.error = original;
  }
  expect(during).toEqual([false, true]);
  // 起動した連絡係（00000002）は止めて一覧から外す。新しいマークは確定させない
  expect(fake.calls).toContainEqual(["stop", "00000002"]);
  expect(fake.calls).toContainEqual(["rm", "00000002"]);
  expect((made as unknown as { gen: string }).gen).toBe(first);
});

// 待つコマンドは curl を呼ぶ。curl のない環境（den の開発用コンテナなど）では走らせない
test.skipIf(Bun.which("curl") === null)("待つコマンドは、den が 410 を返したら（起動し直す前の連絡係のもの）何も出さずに終わり、お知らせが届いたら出して終わる", async () => {
  const dir = await mkdtemp(join(tmpdir(), "den-liaison-"));
  const socket = join(dir, "den.sock");
  let status = 410;
  const server = Bun.serve({
    unix: socket,
    fetch: (request) => {
      expect(new URL(request.url).searchParams.get("gen")).toBe("g1");
      return status === 410 ? Response.json({ error: "gone" }, { status }) : Response.json({ notices: [{ persona: "a", to: "x", address: null, text: "t" }] });
    },
  });
  try {
    const script = join(dir, "notices.sh");
    await Bun.write(script, waitScript(socket, "g1", dir));
    // 同じプロセスの den に届くよう、待たずに走らせる
    const run = async () => {
      const child = Bun.spawn(["sh", script], { stdout: "pipe", timeout: 10_000 });
      return [await child.exited, await new Response(child.stdout).text()] as const;
    };
    expect(await run()).toEqual([0, ""]);
    status = 200;
    const [code, out] = await run();
    expect(code).toBe(0);
    expect(JSON.parse(out).notices[0].to).toBe("x");
    // 出したお知らせのファイルは消す
    expect(await Bun.file(join(dir, "notices-g1.out")).exists()).toBe(false);
  } finally {
    await server.stop(true);
  }
});

test("動いていても、5 分 GET /notices を呼んでいなければ止めて起動し直す", async () => {
  const fake = fakeClaude();
  let now = 0;
  let polled: number | null = null;
  const dir = await mkdtemp(join(tmpdir(), "den-liaison-"));
  const claudeConfig = join(dir, "claude.json");
  await Bun.write(claudeConfig, "{}");
  const made = new Liaison({ claude: fake.claude, file: join(dir, "l.json"), cwd: join(dir, "liaison"), claudeConfig, socket: "/s", debugFile: join(dir, "l.log"), now: () => now, isAlive: () => true, polled: () => polled });
  await made.ensure();
  now = 4 * 60_000;
  await made.ensure();
  expect(fake.starts()).toHaveLength(1);
  polled = 4 * 60_000;
  now = 8 * 60_000;
  await made.ensure();
  expect(fake.starts()).toHaveLength(1);
  now = 9 * 60_000 + 1;
  await made.ensure();
  expect(fake.calls.some((args) => args[0] === "stop")).toBe(true);
  expect(fake.starts()).toHaveLength(2);
});
