import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CLIENT_COMMANDS, CLIENT_USAGE, isClientCommand, OYASUMI_PIPE, type OyasumiStdin, runClient, type ClientCommand } from "../src/api/client.ts";
import { DenError } from "../src/state/errors.ts";
import type { Manager } from "../src/manager.ts";
import { ReposFile } from "../src/config/repos.ts";
import { handle } from "../src/api/server.ts";

const AT = new Date(2026, 10, 4, 9, 5).getTime();

const persona = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  repo: "den",
  repo_full: "example/den",
  display_name: "den",
  emoji: "🦊",
  role: null,
  group: null,
  repo_group: null,
  workdir: "~/projects/den",
  origin: null,
  state: "online",
  connection_known: true,
  caffeinate: true,
  session_id: "s",
  session_url: "https://claude.ai/code/s",
  last_active: AT,
  context_usage: { tokens: 420_000, ratio: 0.42 },
  compactions: 0,
  events: [{ at: AT, text: "コーヒーを飲みました" }],
  ...extra,
});

let calls: unknown[][] = [];
/** `canonRemote` の返事。 */
let canonView: Record<string, unknown> = { remote: null, sync: true, account: "me", visibility: null, push: null };
/** `setCanonSync` の返事のうち、変わったかとつなぎ先があるか。 */
let syncReply = { changed: true, connected: true };

const fake = {
  daemon: async () => ({ ok: true, caffeinate: 5, max_online: 10, groups: [null] }),
  personaDesk: { list: async () => [persona("den"), persona("den--abcde", { role: "調査", state: "offline", caffeinate: false, group: "acme", last_active: null })] },
  eventDesk: {
    get: async (id: string) => {
      calls.push(["get", id]);
      if (id === "nope") throw new DenError("not_found", "人格がありません: nope");
      return persona(id);
    },
  },
  powerDesk: {
    turnOn: async (id: string) => {
      calls.push(["turn_on", id]);
      if (id === "full") throw new DenError("slots_full", "枠が一杯です");
      return persona(id);
    },
    turnOff: async (id: string) => (calls.push(["turn_off", id]), persona(id, { state: "offline", caffeinate: false })),
    retire: async (id: string) => (calls.push(["retire", id]), { id, retired: true }),
    split: async (repo: string, name: string, brief: string, from: string | null, group?: string | null) => {
      calls.push(["split", repo, name, brief, from, group]);
      if (from !== null) return { id: `${repo}--abcde`, repo, name, group: group ?? null, from, from_name: "🦊 den", asked_at: 1 };
      return persona(`${repo}--abcde`, { role: name, group: group ?? null });
    },
  },
  napDesk: {
    oyasumi: async (id: string, text?: string | null) => (calls.push(["oyasumi", id, text]), persona(id)),
    diary: async (id: string, text: string) => (calls.push(["diary", id, text]), { id, file: `/s/${id}-1.md`, canon_file: null, usable: !text.includes("使えない") }),
  },
  canonDesk: {
    canonRemote: async () => (calls.push(["canonRemote"]), canonView),
    connectCanon: async (repo: string, visibility: unknown) => {
      calls.push(["connectCanon", repo, visibility]);
      if (repo === "me/open") throw new DenError("conflict", "me/open は公開のリポジトリです");
      return { remote: { name: "origin", url: `https://github.com/${repo}.git`, repo }, created: true, visibility, sync: repo !== "me/paused", pushed: false, push_error: null };
    },
    disconnectCanon: async () => (calls.push(["disconnectCanon"]), { removed: { name: "origin", url: "https://github.com/me/c.git", repo: "me/c" } }),
    setCanonSync: async (sync: unknown) => (calls.push(["setCanonSync", sync]), { sync, ...syncReply, pushed: sync === true && syncReply.connected && syncReply.changed, push_error: null }),
  },
} as unknown as Manager;

let dir: string;
let socket: string;
let server: ReturnType<typeof Bun.serve>;

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "den-"));
  socket = join(dir, "den.sock");
  server = Bun.serve({ unix: socket, fetch: (request) => handle(fake, request) });
});

afterAll(async () => {
  server.stop(true);
  await rm(dir, { recursive: true, force: true });
});

beforeEach(() => {
  calls = [];
});

async function run(command: ClientCommand, ...args: string[]) {
  let out = "";
  let err = "";
  const code = await runClient(command, args, {
    socket,
    out: (text) => (out += text),
    err: (text) => (err += text),
  });
  return { code, out, err };
}

test("list は一覧とデーモンの状態を JSON で返す", async () => {
  const { code, out, err } = await run("list");
  expect(code).toBe(0);
  expect(err).toBe("");
  const data = JSON.parse(out);
  expect(data.daemon.max_online).toBe(10);
  expect(data.personas.map((p: { id: string }) => p.id)).toEqual(["den", "den--abcde"]);
});

test("list --text は人が読む形にする", async () => {
  const { code, out } = await run("list", "--text");
  expect(code).toBe(0);
  expect(out.split("\n")).toEqual([
    "オンライン 1/10",
    "🦊 den         オンライン  2026-11-04 09:05  自動復帰",
    "🦊 den--abcde  オフライン  -                 プロファイル acme",
  ]);
});

test("get は 1 人格を返す", async () => {
  const { code, out } = await run("get", "den");
  expect(code).toBe(0);
  expect(JSON.parse(out).id).toBe("den");
  expect(calls).toEqual([["get", "den"]]);
});

test("get --text は詳細と記録を出す", async () => {
  const { out } = await run("get", "den", "--text");
  expect(out).toContain("id: den");
  expect(out).toContain("状態: オンライン");
  expect(out).toContain("コンテキスト使用量: 42%");
  expect(out).toContain("2026-11-04 09:05  コーヒーを飲みました");
  expect(out.split("\n").some((line) => line.startsWith("書き込み: "))).toBe(false);
});

test("id は URL に符号化して渡す", async () => {
  await run("get", "a/b");
  expect(calls).toEqual([["get", "a/b"]]);
});

test("turn_on、turn_off に owner/repo をそのまま渡す", async () => {
  for (const command of ["turn_on", "turn_off"] as const) {
    expect((await run(command, "example/den")).code).toBe(0);
  }
  expect(calls).toEqual([["turn_on", "example/den"], ["turn_off", "example/den"]]);
});

for (const command of ["turn_on", "turn_off"] as const) {
  test(`${command} は人格を返す`, async () => {
    const { code, out } = await run(command, "den");
    expect(code).toBe(0);
    expect(JSON.parse(out).id).toBe("den");
    expect(calls).toEqual([[command, "den"]]);
  });
}

test("diary は標準入力の日記を渡し、空なら 2 で終わる", async () => {
  let out = "";
  let err = "";
  const diary = (text: string, ...args: string[]) =>
    runClient("diary", ["den", ...args], { socket, stdin: async () => text, out: (t) => (out += t), err: (t) => (err += t) });
  expect(await diary("## 決めたこと\nA にする\n", "--text")).toBe(0);
  expect(calls).toEqual([["diary", "den", "## 決めたこと\nA にする\n"]]);
  expect(out).toBe("日記を保存しました: /s/den-1.md");
  expect(await diary("  \n")).toBe(2);
  expect(err).toContain("日記を標準入力から渡してください");
  expect(calls).toHaveLength(1);
  // ひと眠りに使えない日記は、そう添える
  out = "";
  expect(await diary("使えない日記", "--text")).toBe(0);
  expect(out).toBe("日記を保存しました: /s/den-1.md\nden のひと眠りの通知も、利用者の /den:oyasumi もないので、この日記はひと眠りには使えません");
});

test("oyasumi は、標準入力が空（端末を含む）ならボディなしで保存した日記で起こすよう頼み、内容があればボディの text で送る", async () => {
  let out = "";
  let err = "";
  const oyasumi = (text: string, pipe = false) =>
    runClient("oyasumi", ["den", "--text"], { socket, oyasumiStdin: async () => ({ text, pipe }), out: (t) => (out += t), err: (t) => (err += t) });
  expect(await oyasumi("")).toBe(0);
  expect(calls).toEqual([["oyasumi", "den", undefined]]);
  expect(out).toContain("ひと眠りしました: den");
  expect(err).toBe("");
  // den oyasumi <id> < 日記.md は、その日記で起こす
  expect(await oyasumi("## 決めたこと\nA にする\n")).toBe(0);
  expect(calls).toEqual([["oyasumi", "den", undefined], ["oyasumi", "den", "## 決めたこと\nA にする\n"]]);
  // パイプは読まないことを 1 行出し、保存した日記で起こす
  expect(await oyasumi("", true)).toBe(0);
  expect(err).toBe(OYASUMI_PIPE);
  expect(OYASUMI_PIPE).toContain("den diary");
  expect(OYASUMI_PIPE).toContain("< 日記.md");
  expect(calls.at(-1)).toEqual(["oyasumi", "den", undefined]);
  expect(CLIENT_USAGE).toContain("den diary <id> [--text] < 日記.md");
  expect(CLIENT_USAGE).not.toContain("--canon");
});

test("den oyasumi は、標準入力が普通のファイルのときだけ読み、閉じられないパイプや /dev/null は読まずに待たない", async () => {
  const script = `import { readOyasumiStdin } from ${JSON.stringify(join(import.meta.dir, "..", "src", "api", "client.ts"))}; console.log(JSON.stringify(await readOyasumiStdin()));`;
  const read = async (stdin: "pipe" | "ignore" | ReturnType<typeof Bun.file>): Promise<OyasumiStdin> => {
    const child = Bun.spawn([process.execPath, "-e", script], { stdin, stdout: "pipe", stderr: "inherit" });
    // パイプは書きも閉じもしない（Bash のツールから打ったときの形）
    const done = await Promise.race([child.exited, Bun.sleep(5000).then(() => "timeout" as const)]);
    if (done === "timeout") child.kill();
    expect(done).toBe(0);
    return JSON.parse(await new Response(child.stdout).text()) as OyasumiStdin;
  };
  const file = join(dir, "diary.md");
  await Bun.write(file, "## 人柄\n僕。\n");
  expect(await read(Bun.file(file))).toEqual({ text: "## 人柄\n僕。\n", pipe: false });
  expect(await read("pipe")).toEqual({ text: "", pipe: true });
  expect(await read("ignore")).toEqual({ text: "", pipe: false });
});

test("oyasumi --canon は知らないオプションで、2 で終わり den を呼ばない", async () => {
  let err = "";
  const code = await runClient("oyasumi", ["den", "--canon"], { socket, oyasumiStdin: async () => ({ text: "", pipe: false }), out: () => undefined, err: (t) => (err += t) });
  expect(code).toBe(2);
  expect(err).toStartWith("知らないオプションです: --canon");
  expect(calls).toEqual([]);
});

test("den の API の /canon は知らないパスで、404 の not_found を返す", async () => {
  const call = async (path: string, body?: unknown) => {
    const response = await fetch(`http://den${path}`, { unix: socket, method: body === undefined ? "GET" : "POST", headers: body === undefined ? undefined : { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: response.status, body: (await response.json()) as { error?: string } };
  };
  for (const [path, body] of [["", undefined], ["/connect", { repo: "me/c", visibility: "private" }], ["/disconnect", {}], ["/sync", { sync: false }]] as const) {
    expect((await call(`/backup${path}`, body)).status).toBe(200);
    calls = [];
    const old = await call(`/canon${path}`, body);
    expect(old.status).toBe(404);
    expect(old.body.error).toBe("not_found");
    expect(calls).toEqual([]);
  }
});

test("whoami は今のセッションの人格を返し、なければ 1 で終わる", async () => {
  const whoami = async (sessionId: string, ...args: string[]) => {
    let out = "";
    let err = "";
    const code = await runClient("whoami", args, { socket, sessionId, out: (t) => (out += t), err: (t) => (err += t) });
    return { code, out, err };
  };
  const me = await whoami("s");
  expect(me.code).toBe(0);
  expect(JSON.parse(me.out)).toEqual({ id: "den", emoji: "🦊", display_name: "den", role: null, web_origin: null, nap_offer: true, nap_hours: null });
  expect((await whoami("s", "--text")).out).toBe("🦊 den\nid: den");
  const other = await whoami("other");
  expect(other.code).toBe(1);
  expect(other.err).toBe("den の人格ではありません");
  expect((await whoami("")).code).toBe(1);
  expect((await whoami("s", "x")).code).toBe(2);
});

test("コマンドの名前は今の名前だけ。前の名前（canon・handoff）と知らない名前はコマンドでない", () => {
  expect(isClientCommand("oyasumi")).toBe(true);
  expect(isClientCommand("backup")).toBe(true);
  expect(isClientCommand("turn_on")).toBe(true);
  for (const name of ["canon", "handoff", "rules", "wake", "sleep", "reconnect", "toString", "nope", undefined]) expect(isClientCommand(name)).toBe(false);
  expect(CLIENT_USAGE).not.toContain("canon");
  expect(CLIENT_USAGE).not.toContain("handoff");
});

test("retire は結果を返す", async () => {
  const { code, out } = await run("retire", "den--abcde");
  expect(code).toBe(0);
  expect(JSON.parse(out)).toEqual({ id: "den--abcde", retired: true });
  expect((await run("retire", "den--abcde", "--text")).out).toBe("おいとましました: den--abcde");
});

test("split は既定で引き継ぎ元なしで増やし、プロファイルを送らない", async () => {
  const { code, out } = await run("split", "den", "調査");
  expect(code).toBe(0);
  expect(JSON.parse(out).role).toBe("調査");
  expect(calls).toEqual([["split", "den", "調査", "", null, undefined]]);
});

test("split --from --group で引き継ぎ元とプロファイルを指定する。日記を待つ形は --text で一言にする", async () => {
  await run("split", "den", "調査", "--from", "den--x1", "--group", "acme");
  await run("split", "den", "調査", "--from=den", "--group=");
  expect(calls).toEqual([
    ["split", "den", "調査", "", "den--x1", "acme"],
    ["split", "den", "調査", "", "den", null],
  ]);
  expect((await run("split", "den", "調査", "--from", "den", "--text")).out).toBe("🦊 den に日記を頼みました。日記が届いたら「調査」を起こします: den--abcde");
  // なくした --fresh は使い方の誤り
  expect((await run("split", "den", "調査", "--fresh")).code).toBe(2);
});

test("API のエラーを標準エラーに出し、1 で終わる", async () => {
  const json = await run("turn_on", "full");
  expect(json.code).toBe(1);
  expect(json.out).toBe("");
  expect(JSON.parse(json.err)).toEqual({ error: "slots_full", message: "枠が一杯です" });

  const text = await run("get", "nope", "--text");
  expect(text.code).toBe(1);
  expect(text.err).toBe("not_found: 人格がありません: nope");
});

test("使い方の誤りは API を呼ばずに 2 で終わる", async () => {
  expect((await run("get")).code).toBe(2);
  expect((await run("split", "den")).code).toBe(2);
  expect((await run("split", "den", "x", "--group")).code).toBe(2);
  expect((await run("split", "den", "x", "--from")).code).toBe(2);
  expect((await run("split", "den", "x", "--from=")).code).toBe(2);
  expect((await run("split", "den", "x", "--from", "")).code).toBe(2);
  expect((await run("turn_on", "den", "--fresh")).code).toBe(2);
  expect(calls).toEqual([]);
});

test("list --text の列は端末の表示幅でそろう", async () => {
  const { out } = await run("list", "--text");
  const [, a, b] = out.split("\n");
  const column = (line: string, cell: string) => Bun.stringWidth(line.slice(0, line.indexOf(cell)));
  expect(column(a!, "オンライン")).toBe(column(b!, "オフライン"));
  expect(column(a!, "2026-")).toBe(column(b!, "- "));
  expect(column(a!, "自動復帰")).toBe(column(b!, "プロファイル"));
});

async function runAt(socketPath: string, timeoutMs?: number) {
  let err = "";
  const code = await runClient("list", [], { socket: socketPath, timeoutMs, out: () => {}, err: (text) => (err += text) });
  return { code, err };
}

test("デーモンに届かなければ 1 で終わる", async () => {
  const { code, err } = await runAt(join(dir, "none.sock"));
  expect(code).toBe(1);
  expect(err).toContain("den に接続できません");
});

test("応答の途中で切れたら 1 で終わる", async () => {
  const path = join(dir, "broken.sock");
  // ボディの途中で接続を切る。
  const broken = Bun.listen({
    unix: path,
    socket: {
      data(socket) {
        socket.write('HTTP/1.1 200 OK\r\ncontent-type: application/json\r\ncontent-length: 100\r\n\r\n{"daemon":');
        socket.end();
      },
    },
  });
  try {
    const { code, err } = await runAt(path);
    expect(code).toBe(1);
    expect(err).toContain("den に接続できません");
  } finally {
    broken.stop(true);
  }
});

test("応答がなければ時間切れで 1 で終わる", async () => {
  const path = join(dir, "hang.sock");
  const hang = Bun.serve({ unix: path, fetch: async () => (await Bun.sleep(1000), Response.json({})) });
  try {
    const { code, err } = await runAt(path, 50);
    expect(code).toBe(1);
    expect(err).toContain("秒でありません");
  } finally {
    hang.stop(true);
  }
});

test("知らないサブコマンド（前の名前の canon・rules・handoff も）とサブコマンドなしは 2 で終わる", async () => {
  for (const args of [[], ["nope"], ["canon"], ["canon", "--text"], ["rules"], ["rules", "--check"], ["handoff", "den"]]) {
    const proc = Bun.spawn([process.execPath, "src/cli.ts", ...args], { stdout: "ignore", stderr: "pipe" });
    expect(await proc.exited).toBe(2);
    expect(await new Response(proc.stderr).text()).toContain("使い方");
  }
}, 30_000); // 起動を 7 回くり返すので、負荷が高いと 5 秒を超える

test("repos add・scan はソケットの API で repos.json に足す。相対パスは今の場所から解き、重なれば 1 で終わる", async () => {
  const home = join(dir, "home");
  const file = join(home, ".config/den/repos.json");
  await mkdir(join(home, "projects/den/.git"), { recursive: true });
  await mkdir(join(home, "projects/lib/.git"), { recursive: true });
  const cloned: string[][] = [];
  const repos = new ReposFile({
    file,
    home,
    run: async (args) => {
      if (args[0] === "gh") {
        cloned.push(args);
        await mkdir(join(args[4]!, ".git"), { recursive: true });
        return { code: 0, stdout: "", stderr: "" };
      }
      return { code: 0, stdout: args[2]!.endsWith("/den") ? "https://github.com/cognitom/den\n" : "https://github.com/o/lib.git\n", stderr: "" };
    },
  });
  const path = join(dir, "repos.sock");
  const reposServer = Bun.serve({ unix: path, fetch: (request) => handle(fake, request, { repos }) });
  const call = async (...args: string[]) => {
    let out = "";
    let err = "";
    const code = await runClient("repos", args, { socket: path, cwd: join(home, "projects"), out: (t) => (out += t), err: (t) => (err += t) });
    return { code, out, err };
  };
  try {
    const added = await call("add", "cognitom/den", "den", "--text");
    expect(added).toEqual({ code: 0, out: "足しました: den  cognitom/den  ~/projects/den", err: "" });
    expect(JSON.parse((await call("add", "o/new", "~/x/new")).out)).toEqual({ name: "new", repo: "o/new", path: "~/x/new", cloned: true });
    expect(cloned).toEqual([["gh", "repo", "clone", "o/new", join(dir, "home/x/new")]]);
    const scanned = await call("scan", ".", "--text");
    expect(scanned.out).toBe("足しました: lib  o/lib  ~/projects/lib");
    const conflict = await call("add", "other/den", "../other/den", "--text");
    expect(conflict.code).toBe(1);
    expect(conflict.err).toStartWith("conflict: 短縮名 den はすでにあります");
    expect(((await Bun.file(file).json()) as { repos: Array<{ name: string }> }).repos.map((repo) => repo.name)).toEqual(["den", "new", "lib"]);
    expect((await call()).code).toBe(2);
    expect((await call("add", "o/x")).code).toBe(2);
    expect((await call("remove", "x")).code).toBe(2);
  } finally {
    reposServer.stop(true);
  }
});

test("backup は設定のバックアップ先を見る・つなぐ（既定は非公開、--public で公開）・外す", async () => {
  expect(JSON.parse((await run("backup")).out)).toEqual({ remote: null, sync: true, account: "me", visibility: null, push: null });
  expect(await run("backup", "--text")).toEqual({ code: 0, out: "リモートはありません", err: "" });
  // 設定の手元の場所（dir）は、最後の行に出す
  canonView = { ...canonView, dir: "~/.config/den" };
  expect((await run("backup", "--text")).out).toBe("リモートはありません\n場所: ~/.config/den");
  canonView = { remote: null, sync: true, account: "me", visibility: null, push: null };
  expect((await run("backup", "connect", "me/c", "--text")).out).toBe("リモートを設定しました: me/c（origin）（非公開で作った）\nまだコミットがないので、次のコミットの後に push します");
  expect(JSON.parse((await run("backup", "connect", "me/p", "--public")).out).visibility).toBe("public");
  expect(await run("backup", "connect", "me/open", "--text")).toEqual({ code: 1, out: "", err: "conflict: me/open は公開のリポジトリです" });
  expect((await run("backup", "disconnect", "--text")).out).toBe("リモートを削除しました: me/c（origin）");
  expect(calls).toEqual([
    ["canonRemote"],
    ["canonRemote"],
    ["canonRemote"],
    ["connectCanon", "me/c", "private"],
    ["connectCanon", "me/p", "public"],
    ["connectCanon", "me/open", "private"],
    ["disconnectCanon"],
  ]);
  for (const args of [["connect"], ["connect", "a/b", "c/d"], ["disconnect", "x"], ["remove"], ["--public"], ["disconnect", "--public"], ["pause", "x"], ["resume", "--public"]]) {
    expect((await run("backup", ...args)).code).toBe(2);
  }
});

test("backup pause・resume は送るのを止める・再開する。止めている間につないだら送らないと出す", async () => {
  calls = [];
  expect((await run("backup", "pause", "--text")).out).toBe("GitHub への push を一時停止しました（リモートは残します）");
  expect((await run("backup", "resume", "--text")).out).toBe("GitHub への push を再開しました\npush しました");
  expect(calls).toEqual([
    ["setCanonSync", false],
    ["setCanonSync", true],
  ]);
  try {
    syncReply = { changed: false, connected: true };
    expect((await run("backup", "resume", "--text")).out).toBe("もう GitHub に push しています（リトライ待ちがあれば、その時刻に push します）");
    expect((await run("backup", "pause", "--text")).out).toBe("もう GitHub への push を一時停止しています（リモートは残します）");
    // つなぎ先がなければ、そう分かる文にする
    syncReply = { changed: true, connected: false };
    expect((await run("backup", "pause", "--text")).out).toBe("GitHub への push を一時停止しました（リモートはまだありません）");
    expect((await run("backup", "resume", "--text")).out).toBe("GitHub への push を再開しました（リモートがまだないので、設定したら push します）");
  } finally {
    syncReply = { changed: true, connected: true };
  }
  expect((await run("backup", "connect", "me/paused", "--text")).out).toBe("リモートを設定しました: me/paused（origin）（非公開で作った）\nGitHub への push を一時停止しています（den backup resume で再開します）");
  const remote = { name: "origin", url: "https://github.com/me/c.git", repo: "me/c" };
  canonView = { remote, sync: false, account: "me", visibility: null, push: { state: "paused", pushed_at: null, error: null, retry_at: null } };
  try {
    expect((await run("backup", "--text")).out.split("\n")).toEqual([
      "リモート: me/c（origin）",
      "最後に push できた時刻: まだ push していません",
      "GitHub への push を一時停止しています（den backup resume で再開します）",
      "まだ push していないコミットがあります（再開したら push します）",
    ]);
    // ON/OFF を読めなければ、そう出す
    canonView = { ...canonView, sync: null };
    expect((await run("backup", "--text")).out.split("\n")[2]).toBe("GitHub に push するか（ON/OFF）を読めません");
  } finally {
    canonView = { remote: null, sync: true, account: "me", visibility: null, push: null };
  }
});

test("backup --text は送った様子（最後に送れた時刻と、送り直し待ちの理由など）を添える", async () => {
  const remote = { name: "origin", url: "https://github.com/me/c.git", repo: "me/c" };
  const text = async (push: Record<string, unknown>, visibility: string | null = null) => {
    canonView = { remote, sync: true, account: "me", visibility, push: { pushed_at: null, error: null, retry_at: null, ...push } };
    return (await run("backup", "--text")).out.split("\n");
  };
  try {
    expect(await text({ state: "no_commits" })).toEqual(["リモート: me/c（origin）", "最後に push できた時刻: まだ push していません", "まだコミットがないので、次のコミットの後に push します"]);
    expect((await text({ state: "no_commits" }, "private"))[0]).toBe("リモート: me/c（origin）（非公開）");
    expect((await text({ state: "no_commits" }, "public"))[0]).toBe("リモート: me/c（origin）（公開）");
    const [, sent, pending] = await text({ state: "pending", pushed_at: AT, error: "git push: rejected", retry_at: Date.now() + 3_600_000 });
    expect(sent).toMatch(/^最後に push できた時刻: \d{4}-\d{2}-\d{2} \d{2}:\d{2}$/);
    expect(pending).toMatch(/^push できません（\d{4}-\d{2}-\d{2} \d{2}:\d{2} にリトライします）: git push: rejected$/);
    // 送り直す時刻が過ぎていれば（起動し直した後など）、次の見回りで
    expect((await text({ state: "pending", pushed_at: AT, error: "git push: rejected", retry_at: AT }))[2]).toBe("push できません（次の見回りでリトライします）: git push: rejected");
    expect((await text({ state: "unsent", pushed_at: AT }))[2]).toBe("まだ push していないコミットがあります（次の見回りで push します）");
    expect(await text({ state: "pushed", pushed_at: AT })).toHaveLength(2);
  } finally {
    canonView = { remote: null, sync: true, account: "me", visibility: null, push: null };
  }
});

test("マージ権の付け外しのコマンドはない", () => {
  expect(CLIENT_COMMANDS.some((command) => command.includes("merge"))).toBe(false);
  expect(CLIENT_USAGE).not.toContain("merge");
});
