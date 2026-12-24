/**
 * オンラインの人格のトランスクリプト（サブエージェントの分も）への書き込みの見張り（#581）。
 * 書き込みがあれば `settleMs` だけまとめて、書き込みのあった人格の id を渡す。書き込みが続く間も、`settleMs` ごとに渡す。
 *
 * ファイルはまだないことがあるので、ディレクトリを見張る。見張るのは、トランスクリプトを置くディレクトリ、セッションのディレクトリ、`subagents/` とその下。
 * 再帰の見張り（`recursive`）は後からできたディレクトリを取りこぼしうるので使わず、できたディレクトリを 1 つずつ足す。
 * 見張れない・取りこぼした分は、見回りが読む。見回りのたびに `set` を呼ぶと、見張れていないディレクトリを見張り直す。
 */
import { type FSWatcher, readdirSync, statSync, watch } from "node:fs";
import { basename, dirname, join } from "node:path";
import { MAX_DEPTH, subagentsDir } from "./subagents.ts";

/** 書き込みをまとめる間。 */
export const SETTLE_MS = 2_000;

/** 見張っているディレクトリ。`identity` は、消えて作り直されたことを見分けるのに使う。 */
type Watched = { watcher: FSWatcher; identity: string };
type Target = { path: string; dirs: Map<string, Watched> };

export class TranscriptWatch {
  private readonly targets = new Map<string, Target>();
  private dirty = new Set<string>();
  private timer: ReturnType<typeof setTimeout> | null = null;
  private running = false;
  private closed = false;
  /** ログに出した失敗（ディレクトリと code）。同じ失敗は続けて出さない。 */
  private readonly logged = new Set<string>();

  /** `read` は、書き込みのあった人格の id を受けて読む。終わるまで次は呼ばない。 */
  constructor(
    private readonly read: (ids: ReadonlySet<string>) => Promise<void>,
    private readonly settleMs = SETTLE_MS,
  ) {}

  /** 見張る人格の id と、そのトランスクリプトのパス。前と同じものは見張ったままにし、外れたものはやめる。 */
  set(paths: ReadonlyMap<string, string>): void {
    if (this.closed) return;
    for (const [id, target] of this.targets) {
      if (paths.get(id) === target.path) continue;
      this.drop(target, null);
      this.targets.delete(id);
      this.dirty.delete(id);
    }
    for (const [id, path] of paths) {
      let target = this.targets.get(id);
      if (!target) this.targets.set(id, (target = { path, dirs: new Map() }));
      // 消えたか作り直されたディレクトリの見張りは、もう何も知らせない
      for (const [dir, held] of target.dirs) if (identityOf(dir) !== held.identity) this.drop(target, dir);
      this.attach(id, target);
    }
  }

  close(): void {
    this.closed = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    for (const target of this.targets.values()) this.drop(target, null);
    this.targets.clear();
    this.dirty.clear();
  }

  /** 今あるディレクトリのうち、まだ見張っていないものを見張る。 */
  private attach(id: string, target: Target): void {
    const session = target.path.replace(/\.jsonl$/, "");
    this.watchDir(id, target, dirname(target.path), (name) => {
      if (name === basename(target.path)) this.touch(id);
      else if (name === basename(session)) this.attachSession(id, target, session);
    });
    this.attachSession(id, target, session);
  }

  private attachSession(id: string, target: Target, session: string): void {
    const subagents = subagentsDir(target.path);
    this.watchDir(id, target, session, (name) => {
      if (name === basename(subagents)) this.attachTree(id, target, subagents, 1);
    });
    this.attachTree(id, target, subagents, 1);
  }

  /** `subagents/` の下を、読むのと同じ深さ（`MAX_DEPTH`）まで見張る。 */
  private attachTree(id: string, target: Target, dir: string, depth: number): void {
    const added = this.watchDir(id, target, dir, (name) => {
      if (name.startsWith("agent-")) this.touch(id);
      else if (depth < MAX_DEPTH) this.attachTree(id, target, join(dir, name), depth + 1);
    });
    if (!added || depth >= MAX_DEPTH) return;
    // 見張り始める前にできていたディレクトリ
    try {
      for (const entry of readdirSync(dir, { withFileTypes: true })) if (entry.isDirectory()) this.attachTree(id, target, join(dir, entry.name), depth + 1);
    } catch (error) {
      this.log(dir, error);
    }
  }

  /**
   * ディレクトリを見張る。新しく見張り始めたら true。見張り始める前の書き込みも読むように、書き込みがあったものとして扱う。
   * なければ何もしない（できたら、親の見張りか次の見回りで見張る）。
   */
  private watchDir(id: string, target: Target, dir: string, changed: (name: string) => void): boolean {
    const identity = identityOf(dir);
    const held = target.dirs.get(dir);
    if (held?.identity === identity) return false;
    if (held) this.drop(target, dir);
    if (identity === null) return false;
    try {
      const watcher = watch(dir, { persistent: false }, (_, name) => {
        // やめた後に届いた知らせは捨てる
        if (target.dirs.get(dir)?.watcher !== watcher) return;
        // 名前が分からなければ、どれが変わったか分からないので読む
        if (name === null) this.touch(id);
        else changed(name);
      });
      watcher.on("error", (error) => {
        this.log(dir, error);
        if (target.dirs.get(dir)?.watcher === watcher) this.drop(target, dir);
      });
      target.dirs.set(dir, { watcher, identity });
    } catch (error) {
      this.log(dir, error);
      return false;
    }
    this.touch(id);
    return true;
  }

  /** `dir` とその下の見張りをやめる。null ならすべて。 */
  private drop(target: Target, dir: string | null): void {
    for (const [path, { watcher }] of target.dirs) {
      if (dir !== null && path !== dir && !path.startsWith(`${dir}/`)) continue;
      target.dirs.delete(path);
      watcher.close();
    }
  }

  private touch(id: string): void {
    if (this.closed) return;
    this.dirty.add(id);
    this.arm();
  }

  /** 書き込みがあれば、`settleMs` の後に読む。続く書き込みでは延ばさない。読んでいる間の書き込みは、読み終えてから数え直す。 */
  private arm(): void {
    if (this.closed || this.timer || this.running || this.dirty.size === 0) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      const ids = this.dirty;
      this.dirty = new Set();
      this.running = true;
      this.read(ids)
        .catch((error: unknown) => console.error("watch: 書き込みのあったトランスクリプトを読めません（見回りで読み直します）:", error))
        .finally(() => {
          this.running = false;
          this.arm();
        });
    }, this.settleMs);
    this.timer.unref?.();
  }

  private log(dir: string, error: unknown): void {
    const code = String((error as { code?: unknown } | null)?.code ?? error);
    // 見張る前か読む前に消えた
    if (code === "ENOENT" || this.logged.has(`${dir}\n${code}`)) return;
    this.logged.add(`${dir}\n${code}`);
    console.error(`watch: ${dir} を見張れません（${code}）。見回りで読みます`);
  }
}

/** ディレクトリの inode と作成時刻（inode の番号は、消すとすぐに使い回されうる）。ないかディレクトリでなければ null。 */
function identityOf(dir: string): string | null {
  try {
    const found = statSync(dir);
    return found.isDirectory() ? `${found.ino}:${found.birthtimeMs}` : null;
  } catch {
    return null;
  }
}
