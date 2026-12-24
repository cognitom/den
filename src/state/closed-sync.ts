/**
 * 閉じた PR と閉じた issue を GitHub から取って `den.db` に残す（`closed-pulls.ts`・`closed-issues.ts`。#1139・#1151）。種類ごとに 1 つの `ClosedSync` を使う。
 * 仕組みは同じなので、ここでは PR と issue を「PR」と書く。取るのは 1 つずつで、見回りとコンソールの操作は待たせない。
 *
 * 見回りが読んだ PR の一覧（更新の新しい順に 100 件）を `observe` で受け、まだ残していない閉じた PR を取る。
 * 一覧が、前に取り終えた所（`syncedAt`）まで届いていなければ（過去の分をまだ取り終えていない、den が止まっている間に 100 件を超えて更新された）、
 * 番号と状態だけの軽い一覧をそこまでたどって、残していない PR を洗い出す。途中で den が止まったら、次の見回りで洗い出し直す。残した PR は取り直さない。
 */
import type { PullState } from "./work.ts";

/** 一覧の PR 1 件。 */
export type ClosedMark = { number: number; state: PullState; updated_at: number; closed_at: number | null };

/** GitHub の読み方。どちらも読めなければ null。 */
export type ClosedSource<T> = {
  /** PR の一覧を、更新の新しい順に 1 ページ。`complete` は返せなかった項目がないか、`next` は続きのカーソル（なければ null）。 */
  list: (repo: string, cursor: string | null) => Promise<{ items: ClosedMark[]; complete: boolean; next: string | null } | null>;
  /** 残す情報の全部（PR のファイルは GitHub が返す上限まで）。open な PR は null にし、そろわなかった PR は入れない。 */
  read: (repo: string, numbers: readonly number[]) => Promise<Map<number, T | null> | null>;
};

/** 残す先の表。 */
export type ClosedTable<T> = {
  put: (repo: string, records: readonly T[]) => void;
  /** 開き直された PR を消す。 */
  drop: (repo: string, number: number) => void;
  /** 残してある PR の、番号ごとの閉じた時刻。 */
  held: (repo: string) => Map<number, number | null>;
  /** 直近の `CLOSED_SHOWN` 件の内容。変わったかを比べるのに使う。 */
  top: (repo: string) => string;
  /** 更新がこの時刻より前の閉じた PR は、すべて残してある。まだ過去の分を取り終えていなければ null。 */
  syncedAt: (repo: string) => number | null;
  setSyncedAt: (repo: string, at: number) => void;
};

/** 取る PR。`fresh` は見回りの一覧にあったもの（過去の分より先に取る）、`tries` は失敗した回数、`at` は次に取ってよい時刻。 */
type Want = { closed_at: number | null; fresh: boolean; tries: number; at: number };

/** 洗い出しの途中。 */
type Walk = { cursor: string | null; found: ClosedMark[]; complete: boolean };

/** リポジトリごとの状態。`target` は、`wants` を取り終えたら `syncedAt` にする時刻。 */
type Slot = { repo: string; wants: Map<number, Want>; walk: Walk | null; walkTries: number; walkAt: number; target: number | null };

/** 直近の閉じた PR の件数（`list_work` が読む位置を指定されないときに返す）。 */
export const CLOSED_SHOWN = 3;
/** 1 回に取る PR の数。 */
const BATCH = 20;
/** 過去の分を 1 回取るごとに空ける間。 */
const PAUSE = 1_000;
const MINUTE = 60_000;

/** `tries` 回続けて失敗した後に空ける間（1 分から 1 時間まで）。 */
const backoff = (tries: number) => Math.min(MINUTE * 4 ** (tries - 1), 60 * MINUTE);
const newWalk = (): Walk => ({ cursor: null, found: [], complete: true });

export class ClosedSync<T> {
  private readonly slots = new Map<string, Slot>();
  /** PR の取得が続けて失敗した回数と、次に取ってよい時刻。GitHub に届かない間、全部の PR を試さない。見回りが届いたら解く。 */
  private downs = 0;
  private downUntil = 0;
  private running: Promise<void> | null = null;

  /** `stored` は、コンソールに出す分が変わりうるときに呼ぶ。 */
  constructor(
    private readonly table: ClosedTable<T>,
    private readonly source: ClosedSource<T>,
    private readonly stored: (repo: string) => void,
    private readonly now: () => number = Date.now,
    private readonly pause = PAUSE,
  ) {}

  /**
   * 見回りで読んだ PR の一覧（更新の新しい順）を受ける。`complete` は返せなかった項目がないか、`whole` はリポジトリの PR の全部か。
   * `open` は、一覧とは別に読んだ open なもの（更新が古くても全部。issue の見回り）。開き直されて消すものを見分けるのにだけ使う。
   */
  observe(repo: string, pulls: readonly ClosedMark[], complete: boolean, whole: boolean, open: readonly ClosedMark[] = []): void {
    // 見回りが GitHub に届いたので、全体の間を解く。PR ごとの間は残す
    this.downs = 0;
    this.downUntil = 0;
    const id = repo.toLowerCase();
    let slot = this.slots.get(id);
    if (!slot) this.slots.set(id, (slot = { repo, wants: new Map(), walk: null, walkTries: 0, walkAt: 0, target: null }));
    this.sort(slot, [...pulls, ...open], true);
    const known = this.known(slot);
    const times = pulls.map((pull) => pull.updated_at);
    if (complete && (whole || (known !== null && Math.min(...times) < known))) {
      slot.target = Math.max(known ?? 0, ...times);
      slot.walk = null;
    } else {
      slot.walk ??= newWalk();
    }
    this.settle(slot);
    this.resume();
  }

  /** 取るものがあれば取り始める。失敗して間を空けている分は、時刻が来ていれば取る。 */
  resume(): void {
    if (this.running) return;
    this.running = this.run();
  }

  /** 取るものがなくなるまで待つ（確かめ用）。 */
  async idle(): Promise<void> {
    while (this.running) await this.running;
  }

  private async run(): Promise<void> {
    await Promise.resolve(); // 呼び出し側（見回り）が終わってから始める
    for (;;) {
      const step = this.next();
      if (!step) break;
      try {
        await step();
      } catch (error) {
        // den.db に書けないなど。続けても同じなので止め、次の見回りでやり直す
        console.error("work: 閉じた PR か issue を残せません:", error);
        break;
      }
    }
    this.running = null;
  }

  /** 次にすること。閉じたばかりの PR、洗い出し、過去の PR の順。なければ null。 */
  private next(): (() => Promise<void>) | null {
    const now = this.now();
    if (now < this.downUntil) return null;
    const fresh = this.pick(true, now);
    if (fresh) return () => this.fetch(...fresh, true);
    for (const slot of this.slots.values()) if (slot.walk && slot.walkAt <= now) return () => this.step(slot, slot.walk!);
    const past = this.pick(false, now);
    return past && (() => this.fetch(...past, false));
  }

  /** 次に取る PR（閉じた時刻の新しいものから、同じリポジトリの分をまとめて）。失敗した PR は後に回して 1 件ずつ取り、ほかの PR を巻き込まない。 */
  private pick(fresh: boolean, now: number): [Slot, number[]] | null {
    let first: { slot: Slot; number: number; want: Want } | null = null;
    const newer = (a: Want, b: Want) => (a.tries === 0) !== (b.tries === 0) ? a.tries === 0 : (a.closed_at ?? 0) > (b.closed_at ?? 0);
    for (const slot of this.slots.values()) {
      for (const [number, want] of slot.wants) {
        if (want.fresh === fresh && want.at <= now && (!first || newer(want, first.want))) first = { slot, number, want };
      }
    }
    if (!first) return null;
    if (first.want.tries > 0) return [first.slot, [first.number]];
    const same = [...first.slot.wants].filter(([, want]) => want.fresh === fresh && want.tries === 0);
    return [first.slot, same.sort(([, a], [, b]) => (b.closed_at ?? 0) - (a.closed_at ?? 0)).slice(0, BATCH).map(([number]) => number)];
  }

  private async fetch(slot: Slot, numbers: number[], fresh: boolean): Promise<void> {
    const asked = new Map(numbers.map((number) => [number, slot.wants.get(number)!]));
    const read = await this.source.read(slot.repo, numbers);
    // 取っている間に開き直された PR は、見回りが `wants` から外している
    const current = [...asked].filter(([number, want]) => slot.wants.get(number) === want);
    const top = () => this.table.top(slot.repo);
    let changed = false;
    try {
      if (read) {
        const before = top();
        const records = current.flatMap(([number]) => read.get(number) ?? []);
        this.table.put(slot.repo, records);
        // 過去の分は、一覧の頭が変わったときだけ知らせる（取り終えたときは下で知らせる）
        changed = records.length > 0 && (fresh || top() !== before);
        for (const [number] of current) {
          if (read.get(number) === undefined) continue;
          if (read.get(number) === null) this.table.drop(slot.repo, number);
          slot.wants.delete(number);
        }
      }
    } finally {
      for (const [number, want] of current) {
        if (slot.wants.get(number) !== want) continue;
        want.tries++;
        want.at = this.now() + backoff(want.tries);
      }
    }
    if (read) this.downs = 0;
    else this.downUntil = this.now() + backoff(++this.downs);
    const settled = this.settle(slot);
    if (settled || changed) this.stored(slot.repo);
    if (!fresh) await Bun.sleep(this.pause);
  }

  /** 洗い出しを 1 ページ進める。 */
  private async step(slot: Slot, walk: Walk): Promise<void> {
    const page = await this.source.list(slot.repo, walk.cursor);
    if (slot.walk !== walk) return; // 見回りの一覧だけで足りた
    const again = () => {
      slot.walk = newWalk();
      slot.walkAt = this.now() + backoff(++slot.walkTries);
    };
    if (!page) return again();
    walk.found.push(...page.items);
    walk.complete &&= page.complete;
    const known = this.known(slot);
    if (page.next !== null && !(known !== null && page.items.some((pull) => pull.updated_at < known))) {
      walk.cursor = page.next;
      return;
    }
    if (this.sort(slot, walk.found, false)) this.stored(slot.repo);
    // 返せなかった項目があれば、取れる分は取って、後で洗い出し直す
    if (!walk.complete) return again();
    Object.assign(slot, { walk: null, walkTries: 0, walkAt: 0, target: Math.max(known ?? 0, ...walk.found.map((pull) => pull.updated_at)) });
    if (this.settle(slot)) this.stored(slot.repo);
  }

  /** 一覧の PR を、取るものと、開き直されて消すものに分ける。閉じた時刻が残した分と違う PR（開き直してまた閉じた）は取り直す。消したら true。 */
  private sort(slot: Slot, pulls: readonly ClosedMark[], fresh: boolean): boolean {
    const held = this.table.held(slot.repo);
    let dropped = false;
    for (const { number, state, updated_at, closed_at } of pulls) {
      const want = slot.wants.get(number);
      if (state === "open") {
        // 洗い出しは時間がかかるので、その間に閉じたと分かった PR は消さない
        const newer = (at: number | null | undefined) => !fresh && (at ?? 0) > updated_at;
        if (held.has(number) && !newer(held.get(number))) {
          this.table.drop(slot.repo, number);
          dropped = true;
        }
        if (want && !newer(want.closed_at)) slot.wants.delete(number);
      } else if (held.has(number) && held.get(number) === closed_at) {
        slot.wants.delete(number);
      } else if (!want || want.closed_at !== closed_at) {
        slot.wants.set(number, { closed_at, fresh, tries: 0, at: 0 });
      }
    }
    return dropped;
  }

  /** 更新がこの時刻より前の閉じた PR は、残してあるか、取るものとして分かっている。 */
  private known(slot: Slot): number | null {
    return slot.target ?? this.table.syncedAt(slot.repo);
  }

  /** 取るものがなくなったら、取り終えた所を進める。過去の分を初めて取り終えたら true。 */
  private settle(slot: Slot): boolean {
    if (slot.walk || slot.wants.size > 0 || slot.target === null) return false;
    const was = this.table.syncedAt(slot.repo);
    if (was !== slot.target) this.table.setSyncedAt(slot.repo, slot.target);
    return was === null;
  }
}
