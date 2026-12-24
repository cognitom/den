// 裏のコマンドを辿って止める `src/claude/processes.ts` のテスト。本物のプロセスを起動して確かめる。
import { afterEach, expect, test } from "bun:test";
import { copyFile, mkdtemp, readdir, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseStat, processes } from "../src/claude/processes.ts";

const started: Array<ReturnType<typeof Bun.spawn>> = [];
const leftover = new Set<number>();
afterEach(() => {
  for (const child of started.splice(0)) child.kill("SIGKILL");
  for (const pid of leftover) {
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      // もう終わっている
    }
  }
  leftover.clear();
});

/** セッションの代わりのシェル。`script` で裏のコマンドを動かし、`count` 個の子孫がそろうまで待つ。 */
async function session(script: string, count: number) {
  const child = Bun.spawn(["bash", "-c", `${script}\nwait`], { stdout: "ignore", stderr: "ignore" });
  started.push(child);
  let held: Awaited<ReturnType<typeof processes.under>> = [];
  for (let i = 0; i < 200; i++) {
    held = await processes.under(child.pid);
    if (held.length === count) break;
    await Bun.sleep(10);
  }
  // そろわなかったときも、起動した分は後で止める
  for (const proc of held) leftover.add(proc.pid);
  if (held.length !== count) throw new Error(`子孫が ${count} 個そろいません`);
  return { child, held };
}
const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

test("parseStat: 名前に空白と括弧があっても読める。終わったプロセスは飛ばす", () => {
  const rest = (state: string) => `${state} 7 ${Array.from({ length: 17 }, (_, i) => i).join(" ")} 4242 0`;
  expect(parseStat(`12 (tmux: (a) b) ${rest("S")}`)).toEqual({ pid: 12, ppid: 7, start: "4242", name: "tmux: (a) b" });
  expect(parseStat(`12 (sleep) ${rest("Z")}`)).toBeNull();
  expect(parseStat("")).toBeNull();
});

test("控えておけば、セッションが先に終わって親が替わっても、孫まで止められる。控えていない相手は止めない", async () => {
  const { child, held } = await session("setsid bash -c 'sleep 300 & sleep 301 & wait' &", 3);
  const other = Bun.spawn(["sleep", "302"]);
  started.push(other);
  child.kill("SIGKILL");
  await child.exited;
  expect(await processes.under(child.pid)).toEqual([]);
  expect(held.every((proc) => alive(proc.pid))).toBe(true);
  expect(await processes.stop(held)).toEqual([]);
  expect(alive(other.pid)).toBe(true);
});

test("SIGTERM を無視するコマンドは SIGKILL で止める。番号が使い回されたプロセスは止めない", async () => {
  const { held } = await session(`bash -c 'trap "" TERM; while :; do read -t 60 < <(sleep 60); done' &`, 2);
  const other = Bun.spawn(["sleep", "302"]);
  started.push(other);
  const reused = { pid: other.pid, ppid: 1, start: "1", name: "sleep" };
  const left = await processes.stop([...held, reused]);
  expect(left).toEqual([]);
  expect(alive(other.pid)).toBe(true);
}, 15_000);

/** 親が先に終わったコマンドを、セッション `id` の環境変数を付けて動かす。書き出した番号を返す。 */
async function orphan(id: string, command: string): Promise<number> {
  const child = Bun.spawn(["bash", "-c", `setsid ${command} >/dev/null 2>&1 & echo $!`], { env: { ...process.env, CLAUDE_CODE_SESSION_ID: id }, stdout: "pipe", stderr: "ignore" });
  const pid = Number(await new Response(child.stdout).text());
  await child.exited;
  leftover.add(pid);
  await Bun.sleep(100); // setsid と bash が目当てのコマンドに替わるのを待つ
  return pid;
}
/** 環境変数にセッション `id` を持つプロセス。 */
async function withSession(id: string): Promise<number[]> {
  const pids = (await readdir("/proc")).filter((name) => /^\d+$/.test(name));
  const rows = await Promise.all(pids.map(async (pid) => ((await readFile(`/proc/${pid}/environ`, "utf8").catch(() => "")).split("\0").includes(`CLAUDE_CODE_SESSION_ID=${id}`) ? [Number(pid)] : [])));
  return rows.flat();
}

test("控えていなくても、親が先に終わったコマンドをセッションの ID で探して止める。別のセッションの ID を持つものと、セッション自身と、ほかの人格のセッションとその下は止めない", async () => {
  const [id, otherId] = [crypto.randomUUID(), crypto.randomUUID()];
  const mine = await orphan(id, "sleep 300");
  const other = await orphan(otherId, "sleep 301");
  const self = await orphan(id, "sleep 302");
  const persona = await orphan(id, "bash -c 'sleep 303 & wait'");
  const below = await processes.under(persona);
  for (const proc of below) leftover.add(proc.pid);
  expect(below.length).toBe(1);
  expect(await processes.stop([], new Set([persona]), { ids: [id], keep: new Set([self]) })).toEqual([]);
  expect(alive(mine)).toBe(false);
  expect([other, self, persona, below[0]!.pid].map(alive)).toEqual([true, true, true, true]);
});

test("SIGTERM を受けて子を残して終わるコマンドの、子も止める", async () => {
  const id = crypto.randomUUID();
  await orphan(id, `bash -c 'trap "setsid sleep 300 & exit" TERM; while :; do sleep 0.05; done'`);
  expect((await withSession(id)).length).toBeGreaterThan(0);
  expect(await processes.stop([], new Set(), { ids: [id], keep: new Set() })).toEqual([]);
  const left = await withSession(id);
  for (const pid of left) leftover.add(pid);
  expect(left).toEqual([]);
}, 15_000);

test("前のセッションの ID を持つコマンドも止める。セッションとその親は、止まらずに残っていても除き、その下で始まったコマンドは止める", async () => {
  const [id, before] = [crypto.randomUUID(), crypto.randomUUID()];
  const old = await orphan(before, "sleep 300");
  // 同じ ID を持つ、常駐プロセス（親）→ セッション → 裏のコマンド
  const daemon = await orphan(id, "bash -c 'bash -c \"sleep 301 & wait\" & wait'");
  const below = await processes.under(daemon);
  for (const proc of below) leftover.add(proc.pid);
  const session = below.find((proc) => proc.ppid === daemon)!.pid;
  const command = below.find((proc) => proc.ppid === session)!.pid;
  const keep = await processes.lineage([session]);
  expect([...keep]).toEqual(expect.arrayContaining([session, daemon]));
  expect(keep.has(command)).toBe(false);
  // 止めるとセッションの bash は wait を終えて抜けるので、合図を受けていないかは SIGSTOP で止めておいて見る
  process.kill(session, "SIGSTOP");
  expect(await processes.stop([], new Set(), { ids: [id, before], keep })).toEqual([]);
  expect([old, daemon, session].map(alive)).toEqual([false, true, true]);
  expect((await processes.under(daemon)).map((proc) => proc.pid)).toEqual([session]);
});

test("ほかの人格のセッションとその下は、控えない", async () => {
  const { child, held } = await session("bash -c 'sleep 300 & wait' &\nsleep 301 &", 3);
  const inner = held.find((proc) => proc.name === "bash")!;
  const names = (await processes.under(child.pid, new Set([inner.pid]))).map((proc) => proc.pid);
  expect(names).toEqual(held.filter((proc) => proc.pid !== inner.pid && proc.ppid !== inner.pid).map((proc) => proc.pid));
});

/** `docker` という名前の、bash の写し。 */
async function fakeDocker() {
  const dir = await mkdtemp(join(tmpdir(), "den-proc-"));
  const docker = join(dir, "docker");
  await copyFile(Bun.which("bash")!, docker);
  await Bun.$`chmod +x ${docker}`;
  return { dir, docker };
}

test("docker を止めても、並びの次のコマンドは動かない。控えて止めるときも、後から見つけて止めるときも同じ", async () => {
  const { dir, docker } = await fakeDocker();
  const script = (mark: string) => `bash -c 'bash -c "${docker} -c \\"while :; do sleep 0.05; done\\"; echo inner >> ${mark}"; echo outer >> ${mark}'`;
  const first = join(dir, "first");
  const { child } = await session(`${script(first)} &\nsleep 300 &`, 5);
  const held = await processes.under(child.pid);
  await processes.killDocker(held);
  await Bun.sleep(200);
  expect(await Bun.file(first).exists()).toBe(false);
  // docker と関わらないコマンドは、ここでは止めない
  expect((await processes.under(child.pid)).map((proc) => proc.name)).toContain("sleep");
  const second = join(dir, "second");
  const id = crypto.randomUUID();
  await orphan(id, script(second));
  expect((await withSession(id)).length).toBeGreaterThan(2);
  expect(await processes.stop([], new Set(), { ids: [id], keep: new Set() })).toEqual([]);
  await Bun.sleep(200);
  expect(await Bun.file(second).exists()).toBe(false);
});

test("docker のコマンドには SIGTERM を送らず、すぐに SIGKILL で止める", async () => {
  const { dir, docker } = await fakeDocker();
  const kills = { killDocker: processes.killDocker, stop: (held: Parameters<typeof processes.stop>[0]) => processes.stop(held) };
  // 続けて呼ぶと、前のほうが SIGTERM を送っても、trap が動く前に後のほうが止めてしまうので、別々の相手で見る
  for (const [name, kill] of Object.entries(kills)) {
    const mark = join(dir, `${name}-term`);
    const ready = join(dir, `${name}-ready`);
    const { child } = await session(`${docker} -c 'trap "echo x > ${mark}" TERM; echo x > ${ready}; while :; do :; done' &`, 1);
    // 子は、docker に替わるまでは親と同じ bash の名前で見え、trap を設定するまでは SIGTERM で黙って終わる。どちらも済んでから控える
    for (let i = 0; i < 200 && !(await Bun.file(ready).exists()); i++) await Bun.sleep(10);
    expect(await Bun.file(ready).exists()).toBe(true);
    const held = await processes.under(child.pid);
    expect(held.map((proc) => proc.name)).toEqual(["docker"]);
    await kill(held);
    for (let i = 0; i < 200 && alive(held[0]!.pid); i++) await Bun.sleep(10);
    expect({ name, alive: alive(held[0]!.pid), term: await Bun.file(mark).exists() }).toEqual({ name, alive: false, term: false });
  }
}, 15_000);
