/**
 * 人格のセッションが裏で動かしているコマンドを、`/proc` で辿って止める（緊急停止。#1337）。
 * 裏のコマンドは `claude stop` では止まらず、セッションを止めると親が替わって辿れなくなる。止める前に子孫を控え（`under`）、
 * 止めた後で、控えた分と、環境変数 `CLAUDE_CODE_SESSION_ID` にそのセッションの ID を持つものを、見つからなくなるまで探しながら止める（`stop`）。
 * docker のコンテナは止めない。`docker` のコマンドは受けた SIGTERM をコンテナに渡すので、SIGKILL で止める（コンテナは動いたまま残る）。
 */
import { readdir, readFile } from "node:fs/promises";

/** プロセス。`start` は起動した時刻（`/proc/<pid>/stat` の starttime）で、番号が使い回されていないかを見る。 */
export type Proc = { pid: number; ppid: number; start: string; name: string };

/**
 * 裏のコマンドを探すセッションの ID（前のセッションの分も）。`keep` は、ID を持っていても止めないプロセス（`lineage`）で、その下は止める。
 */
export type Sessions = { ids: readonly string[]; keep: ReadonlySet<number> };

export type Processes = {
  /** `pids` 自身と、その親をたどった先。セッション自身（止めるのは `claude stop`）と、全員のセッションを抱える claude のプロセスを、止める前に控える。 */
  lineage(pids: Iterable<number>): Promise<Set<number>>;
  /** `pid` の子孫（`pid` は含めない）。`except` のプロセスと、その下は除く。 */
  under(pid: number, except?: ReadonlySet<number>): Promise<Proc[]>;
  /** 控えたうちの docker のコマンドと、それを動かしている親だけを、すぐに止める。 */
  killDocker(held: readonly Proc[]): Promise<void>;
  /** 控えたプロセスと、その後に増えた子孫と、`sessions` から起動したプロセスを止める。止めきれずに残ったものを返す。 */
  stop(held: readonly Proc[], except?: ReadonlySet<number>, sessions?: Sessions): Promise<Proc[]>;
};

/** SIGTERM で終わるのを待つ時間と、SIGKILL の後に消えるのを待つ時間。 */
const TERM_WAIT = 3_000;
const KILL_WAIT = 2_000;
const POLL = 50;

/** `/proc/<pid>/stat` の 1 行を読む。終わって回収を待つプロセス（Z、X）は null。名前には空白と括弧が入りうるので、最後の `)` で分ける。 */
export function parseStat(line: string): Proc | null {
  const open = line.indexOf("(");
  const close = line.lastIndexOf(")");
  if (open < 0 || close < open) return null;
  const rest = line.slice(close + 1).trim().split(" ");
  const pid = Number(line.slice(0, open));
  const ppid = Number(rest[1]);
  const start = rest[19];
  if (!Number.isSafeInteger(pid) || !Number.isSafeInteger(ppid) || start === undefined) return null;
  if (rest[0] === "Z" || rest[0] === "X") return null;
  return { pid, ppid, start, name: line.slice(open + 1, close) };
}

/** 今あるプロセス。pid ごと。 */
async function snapshot(): Promise<Map<number, Proc>> {
  const names = (await readdir("/proc")).filter((name) => /^\d+$/.test(name));
  const rows = await Promise.all(
    names.map((name) =>
      readFile(`/proc/${name}/stat`, "utf8").then(parseStat, () => null), // 読む間に終わった
    ),
  );
  return new Map(rows.flatMap((row) => (row ? [[row.pid, row] as const] : [])));
}

/** `roots` の子孫（`roots` は含めない）。den 自身と `except` のプロセスと、その下は除く。 */
function descendants(all: ReadonlyMap<number, Proc>, roots: Iterable<number>, except: ReadonlySet<number>): Proc[] {
  const children = Map.groupBy(all.values(), (row) => row.ppid);
  const seen = new Set<number>([...roots]);
  const found: Proc[] = [];
  const queue = [...seen];
  for (let pid = queue.pop(); pid !== undefined; pid = queue.pop()) {
    for (const child of children.get(pid) ?? []) {
      if (seen.has(child.pid) || child.pid <= 1 || child.pid === process.pid || except.has(child.pid)) continue;
      seen.add(child.pid);
      found.push(child);
      queue.push(child.pid);
    }
  }
  return found;
}

/** `pids` 自身と、その親をたどった先（1 は含めない）。 */
function lineageOf(all: ReadonlyMap<number, Proc>, pids: Iterable<number>): Set<number> {
  const found = new Set<number>();
  for (const pid of pids) {
    for (let up: number | undefined = pid; up !== undefined && up > 1 && !found.has(up); up = all.get(up)?.ppid) found.add(up);
  }
  return found;
}

/**
 * セッションから起動したプロセス。親が先に終わっていても、環境変数で見分ける。読めない環境変数は飛ばす。
 * den 自身と `except` のプロセスは、その下も、その親も除く（親には、全員のセッションを抱える claude のプロセスがいる）。
 */
async function startedBy(all: ReadonlyMap<number, Proc>, sessions: Sessions, except: ReadonlySet<number>): Promise<Proc[]> {
  const roots = [process.pid, ...except];
  const kept = lineageOf(all, roots);
  for (const proc of descendants(all, roots, new Set())) kept.add(proc.pid);
  const marks = new Set(sessions.ids.map((id) => `CLAUDE_CODE_SESSION_ID=${id}`));
  const rows = await Promise.all(
    [...all.values()].map(async (proc) => {
      if (proc.pid <= 1 || kept.has(proc.pid) || sessions.keep.has(proc.pid)) return [];
      const environ = await readFile(`/proc/${proc.pid}/environ`, "utf8").catch(() => "");
      return environ.split("\0").some((entry) => marks.has(entry)) ? [proc] : [];
    }),
  );
  return rows.flat();
}

const isDocker = (proc: Proc) => proc.name.startsWith("docker");
const alive = (all: ReadonlyMap<number, Proc>, proc: Proc) => all.get(proc.pid)?.start === proc.start;

/**
 * `rows` の中の docker のコマンドと、それを動かしている親を、SIGKILL で止める順に並べる。
 * docker を先に止めると、`docker compose run test; git push` のような並びで親のシェルが次のコマンドに進むので、一番上の親から止め、docker は最後にする。
 */
function dockerFirst(all: ReadonlyMap<number, Proc>, rows: readonly Proc[]): Proc[] {
  const known = new Map(rows.map((proc) => [proc.pid, proc] as const));
  const parents = new Set<Proc>();
  const dockers = rows.filter(isDocker);
  for (const docker of dockers) {
    const chain: Proc[] = [];
    for (let up = known.get(all.get(docker.pid)?.ppid ?? 0); up && !chain.includes(up); up = known.get(all.get(up.pid)?.ppid ?? 0)) chain.unshift(up);
    for (const proc of chain) parents.add(proc);
  }
  return [...new Set([...parents, ...dockers])];
}

/** 合図を送る。もう終わったものと、送る権限のないものは飛ばす（残ったかは後で見る）。 */
function send(proc: Proc, signal: "SIGTERM" | "SIGKILL"): void {
  try {
    process.kill(proc.pid, signal);
  } catch {
    // 終わったか、ほかの利用者のプロセス
  }
}

export const processes: Processes = {
  async lineage(pids) {
    return lineageOf(await snapshot(), pids);
  },

  async under(pid, except = new Set()) {
    return descendants(await snapshot(), [pid], except);
  },

  async killDocker(held) {
    if (!held.some(isDocker)) return;
    const all = await snapshot();
    for (const proc of dockerFirst(all, held.filter((row) => alive(all, row)))) send(proc, "SIGKILL");
  },

  async stop(held, except = new Set(), sessions) {
    /** 止める相手。止める間に増えた子孫も足す（親が先に終わっても、控えてあれば見失わない）。 */
    const targets = new Map(held.map((proc) => [proc.pid, proc] as const));
    const asked = new Set<string>();
    /** 直前に見たプロセス。 */
    let all: ReadonlyMap<number, Proc> = new Map();
    const look = async (): Promise<Proc[]> => {
      all = await snapshot();
      for (const [pid, proc] of targets) if (!alive(all, proc)) targets.delete(pid);
      if (sessions) for (const proc of await startedBy(all, sessions, except)) targets.set(proc.pid, proc);
      for (const proc of descendants(all, targets.keys(), except)) if (!sessions?.keep.has(proc.pid)) targets.set(proc.pid, proc);
      return [...targets.values()];
    };
    /** 見つからなければ、もう一度見る（`/proc` を読む間に、子を起動して終わったものがある）。 */
    const left = async (): Promise<Proc[]> => {
      const rows = await look();
      return rows.length > 0 ? rows : look();
    };
    const drain = async (wait: number, rest: "SIGTERM" | "SIGKILL") => {
      const deadline = Date.now() + wait;
      for (;;) {
        const rows = await left();
        if (rows.length === 0) return rows;
        // docker とその親は、待たずに SIGKILL で先に止める
        const killed = new Set(dockerFirst(all, rows));
        for (const proc of new Set([...killed, ...rows])) {
          const kind = killed.has(proc) ? "SIGKILL" : rest;
          const key = `${proc.pid}/${proc.start}/${kind}`;
          if (asked.has(key)) continue;
          asked.add(key);
          send(proc, kind);
        }
        if (Date.now() >= deadline) return rows;
        await Bun.sleep(POLL);
      }
    };
    const remaining = await drain(TERM_WAIT, "SIGTERM");
    return remaining.length === 0 ? [] : drain(KILL_WAIT, "SIGKILL");
  },
};
