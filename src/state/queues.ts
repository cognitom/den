/**
 * issue の受け持ちと、人格ごとの並び（「キュー」）を `den.db` の表 `issue_queue` に持つ。den を起動し直しても残る。
 * 1 行が 1 つの issue（issue を立てずに作るときは PR。#723）で、受け持ちの人格、並びの中の位置（1 始まり）、対応中にした時刻（対応中でなければ null）、種類（issue か PR か）を持つ。
 * GitHub の issue と PR は同じ番号の並びを使うので、番号だけで項目が決まる。
 * 1 つの issue の受け持ちは 1 つの人格だけ。リポジトリ（`owner/repo`）は大文字と小文字を区別しない。
 * 読むときは毎回表に聞く（手元に行の数を持たない。呼び出し側のトランザクションが巻き戻っても、表とずれない）。
 */
import type { Database } from "bun:sqlite";
import type { Repo } from "../config/repos.ts";

const SCHEMA = `CREATE TABLE IF NOT EXISTS issue_queue (
  repo TEXT NOT NULL,
  number INTEGER NOT NULL,
  persona TEXT NOT NULL,
  position INTEGER NOT NULL,
  working_at INTEGER,
  kind TEXT NOT NULL DEFAULT 'issue',
  PRIMARY KEY (repo, number)
)`;

/** 閉じたので並びから外した issue の、外す前の受け持ち。消さずに残し、コンソールのホームの直近に閉じた issue（`list_working_issues`）と、閉じたイシューの一覧（`list_closed_issues`）に使う。 */
const CLOSED_SCHEMA = `CREATE TABLE IF NOT EXISTS issue_closed (
  repo TEXT NOT NULL,
  number INTEGER NOT NULL,
  persona TEXT NOT NULL,
  title TEXT,
  closed_at INTEGER NOT NULL,
  pulls TEXT NOT NULL DEFAULT '[]',
  reason TEXT,
  kind TEXT NOT NULL DEFAULT 'issue',
  pull_state TEXT,
  PRIMARY KEY (repo, number)
)`;

/** 閉じた issue を閉じる PR（閉じたときに den が持っていたもの）。`state` は open・merged・closed。 */
export type ClosedPull = { number: number; state: "open" | "merged" | "closed"; url: string };

/** 閉じた理由（GitHub の `stateReason`。`work.ts` の `IssueReason` と同じ）。 */
export type ClosedReason = "completed" | "not_planned";

/** `closed` が返す行の数（閉じた時刻の新しいものから）。コンソールは 3 件だけ出すが、おいとました人格や開き直した issue を除くので多めに返す。 */
const CLOSED_RECENT = 100;

/** 並びに入れた PR（#723）の閉じ方。 */
export type PullEnd = "merged" | "closed";

/**
 * 閉じた issue（か PR）の、外す前の受け持ち。`repo` は小文字の `owner/repo`、`closed_at` は den が閉じたと知って並びから外した時刻。
 * `kind` は issue か PR か、`pull_state` は PR の閉じ方（issue と、分からなければ null）。
 */
export type ClosedRow = {
  repo: string;
  number: number;
  persona: string;
  title: string | null;
  closed_at: number;
  pulls: ClosedPull[];
  reason: ClosedReason | null;
  kind: QueueKind;
  pull_state: PullEnd | null;
};

/** 並びの項目の種類。issue を立てずに PR だけで作るときは、PR の番号を並びに入れる（#723）。 */
export type QueueKind = "issue" | "pull";

/** 1 つの issue（か PR）の受け持ち。`position` は人格の並びの中の 1 始まりの位置、`working_at` は対応中にした時刻（対応中でなければ null）、`kind` は issue か PR か。 */
export type QueueRow = { number: number; persona: string; position: number; working_at: number | null; kind: QueueKind };

/** 入れた・並べ替えた・渡した結果。`from` は前の受け持ち（なければ null）、`changed` は何か変わったか。 */
export type Placed = { from: string | null; changed: boolean };

export class Queues {
  constructor(private readonly db: Database) {
    this.db.exec(SCHEMA);
    this.db.exec(CLOSED_SCHEMA);
  }

  /**
   * 閉じたので並びから外した issue の受け持ちを残す（`rows` は外した行、`titles` は分かればタイトル、`pulls` は issue を閉じる PR、`reasons` は分かれば閉じた理由）。同じ issue はあとの方で置き換える。
   * PR の行（#723）は種類を PR にし、`ends` の閉じ方を残す。
   * PR と理由を残すのは、den が持つ直近の閉じた PR・issue から外れた後も、どう閉じたかを出せるようにするため。
   */
  recordClosed(
    repo: string,
    rows: readonly QueueRow[],
    titles: ReadonlyMap<number, string>,
    pulls: ReadonlyMap<number, readonly ClosedPull[]>,
    at: number,
    reasons: ReadonlyMap<number, ClosedReason> = new Map(),
    ends: ReadonlyMap<number, PullEnd> = new Map(),
  ): void {
    if (rows.length === 0) return;
    const insert = this.db.query(
      "INSERT OR REPLACE INTO issue_closed (repo, number, persona, title, closed_at, pulls, reason, kind, pull_state) VALUES ($repo, $number, $persona, $title, $at, $pulls, $reason, $kind, $pull_state)",
    );
    this.db.transaction(() => {
      for (const row of rows) {
        insert.run({
          repo: key(repo),
          number: row.number,
          persona: row.persona,
          title: titles.get(row.number) ?? null,
          at,
          pulls: JSON.stringify(pulls.get(row.number) ?? []),
          reason: row.kind === "pull" ? null : (reasons.get(row.number) ?? null),
          kind: row.kind,
          pull_state: row.kind === "pull" ? (ends.get(row.number) ?? null) : null,
        });
      }
    })();
  }

  /** 閉じた issue と PR の `numbers` の、外す前の受け持ちの人格（番号ごと）。分からないものは入れない。 */
  closedOwners(repo: string, numbers: readonly number[]): Map<number, string> {
    const rows = this.db
      .query("SELECT number, persona FROM issue_closed WHERE repo = $repo AND number IN (SELECT value FROM json_each($numbers))")
      .all({ repo: key(repo), numbers: JSON.stringify(numbers) }) as Array<{ number: number; persona: string }>;
    return new Map(rows.map((row) => [row.number, row.persona]));
  }

  /** 直近に閉じた issue の受け持ちを、閉じた時刻の新しい順に `CLOSED_RECENT` 件まで（リポジトリによらず）。 */
  closed(): ClosedRow[] {
    const rows = this.db
      .query("SELECT repo, number, persona, title, closed_at, pulls, reason, kind, pull_state FROM issue_closed ORDER BY closed_at DESC, number DESC LIMIT $limit")
      .all({ limit: CLOSED_RECENT }) as RawClosedRow[];
    return rows.map(toClosedRow);
  }

  /** 閉じた issue（か PR）1 件の、外す前の受け持ち。なければ null。 */
  closedRow(repo: string, number: number): ClosedRow | null {
    const row = this.db
      .query("SELECT repo, number, persona, title, closed_at, pulls, reason, kind, pull_state FROM issue_closed WHERE repo = $repo AND number = $number")
      .get({ repo: key(repo), number }) as RawClosedRow | null;
    return row && toClosedRow(row);
  }

  /** 受け持ちが 1 つでもあるか。 */
  any(): boolean {
    return this.db.query("SELECT 1 FROM issue_queue LIMIT 1").get() !== null;
  }

  /** リポジトリの受け持ちを、人格ごとに並びの順に。 */
  of(repo: string): QueueRow[] {
    return this.db
      .query("SELECT number, persona, position, working_at, kind FROM issue_queue WHERE repo = $repo ORDER BY persona, position")
      .all({ repo: key(repo) }) as QueueRow[];
  }

  /** issue の受け持ち。なければ null。 */
  owner(repo: string, number: number): QueueRow | null {
    return (
      (this.db.query("SELECT number, persona, position, working_at, kind FROM issue_queue WHERE repo = $repo AND number = $number").get({ repo: key(repo), number }) as QueueRow | null) ?? null
    );
  }

  /** 人格の並び（issue の番号を並びの順に）。 */
  list(repo: string, persona: string): number[] {
    const rows = this.db.query("SELECT number FROM issue_queue WHERE repo = $repo AND persona = $persona ORDER BY position").all({ repo: key(repo), persona }) as Array<{ number: number }>;
    return rows.map((row) => row.number);
  }

  /**
   * issue を人格の並びの `position`（1 始まり。null か並びの長さを越えたら末尾）に入れる。ほかの人格の受け持ちなら、その並びから外して移す（対応中は外す）。
   * 同じ人格の受け持ちなら並べ替える（対応中はそのまま）。`kind` は項目の種類（issue か PR か）で、新しく入れるときに使う。
   */
  place(repo: string, number: number, persona: string, position: number | null, kind: QueueKind = "issue"): Placed {
    const was = this.owner(repo, number);
    const rest = this.list(repo, persona).filter((n) => n !== number);
    const at = position === null ? rest.length : Math.min(Math.max(position, 1) - 1, rest.length);
    const next = [...rest.slice(0, at), number, ...rest.slice(at)];
    const workingAt = was?.persona === persona ? was.working_at : null;
    const changed = was?.persona !== persona || was.position !== at + 1;
    if (!changed) return { from: was?.persona ?? null, changed: false };
    this.db.transaction(() => {
      if (was) this.db.query("DELETE FROM issue_queue WHERE repo = $repo AND number = $number").run({ repo: key(repo), number });
      if (was && was.persona !== persona) this.renumber(repo, was.persona, this.list(repo, was.persona));
      this.db
        .query("INSERT INTO issue_queue (repo, number, persona, position, working_at, kind) VALUES ($repo, $number, $persona, 0, $working_at, $kind)")
        .run({ repo: key(repo), number, persona, working_at: workingAt, kind: was?.kind ?? kind });
      this.renumber(repo, persona, next);
    })();
    return { from: was?.persona ?? null, changed: true };
  }

  /** 対応中のフラグを付ける（`at`）か外す（null）。受け持ちがなければ何もしない。変わったら true。 */
  setWorking(repo: string, number: number, at: number | null): boolean {
    const was = this.owner(repo, number);
    if (!was || (was.working_at === null) === (at === null)) return false;
    this.db.query("UPDATE issue_queue SET working_at = $at WHERE repo = $repo AND number = $number").run({ repo: key(repo), number, at });
    return true;
  }

  /** issue を並びから外す。外した行を返す（なければ null）。 */
  remove(repo: string, number: number): QueueRow | null {
    return this.clear(repo, [number])[0] ?? null;
  }

  /** 番号をまとめて並びから外す。外した行を返す。 */
  clear(repo: string, numbers: Iterable<number>): QueueRow[] {
    const wanted = new Set(numbers);
    if (wanted.size === 0) return [];
    const removed: QueueRow[] = [];
    this.db.transaction(() => {
      for (const number of wanted) {
        const was = this.owner(repo, number);
        if (!was) continue;
        this.db.query("DELETE FROM issue_queue WHERE repo = $repo AND number = $number").run({ repo: key(repo), number });
        this.renumber(repo, was.persona, this.list(repo, was.persona));
        removed.push(was);
      }
    })();
    return removed;
  }

  /** 人格の並びを `to` の並びの末尾に移す（対応中は外す）。移した issue の番号を並びの順に返す。 */
  movePersona(repo: string, persona: string, to: string): number[] {
    const moved = this.list(repo, persona);
    if (moved.length === 0 || persona === to) return [];
    const next = [...this.list(repo, to), ...moved];
    this.db.transaction(() => {
      this.db.query("UPDATE issue_queue SET persona = $to, working_at = NULL WHERE repo = $repo AND persona = $persona").run({ repo: key(repo), persona, to });
      this.renumber(repo, to, next);
    })();
    return moved;
  }

  /** 人格の受け持ちをすべて外す（リポジトリによらず）。外した行の数を返す。 */
  clearPersona(persona: string): number {
    return this.db.query("DELETE FROM issue_queue WHERE persona = $persona").run({ persona }).changes;
  }

  /** 人格の並びの位置を `numbers` の順に振り直す。 */
  private renumber(repo: string, persona: string, numbers: readonly number[]): void {
    const update = this.db.query("UPDATE issue_queue SET position = $position WHERE repo = $repo AND number = $number AND persona = $persona");
    numbers.forEach((number, index) => update.run({ repo: key(repo), number, persona, position: index + 1 }));
  }
}

/** リポジトリ（`owner/repo`）ごとの、対応中の issue を持つ人格の id の控え。den.db を読めなかったリポジトリは null。 */
export type WorkingCache = Map<string, Set<string> | null>;

/** リポジトリの、対応中の issue を持つ人格の id。`cache` に控え、リポジトリごとに 1 回だけ読む。den.db を読めなければ null。 */
export function workingOf(queues: Queues, repo: Pick<Repo, "fullName">, cache: WorkingCache): Set<string> | null {
  const held = cache.get(repo.fullName);
  if (held !== undefined) return held;
  let set: Set<string> | null;
  try {
    set = new Set(queues.of(repo.fullName).flatMap((row) => (row.working_at === null ? [] : [row.persona])));
  } catch (error) {
    console.error(`nap: ${repo.fullName}: 対応中を読めません:`, error);
    set = null;
  }
  cache.set(repo.fullName, set);
  return set;
}

/** `issue_closed` の行そのまま。 */
type RawClosedRow = Omit<ClosedRow, "pulls" | "reason" | "kind" | "pull_state"> & { pulls: string; reason: string | null; kind: string; pull_state: string | null };

function toClosedRow(row: RawClosedRow): ClosedRow {
  return {
    ...row,
    pulls: parsePulls(row.pulls),
    reason: row.reason === "completed" || row.reason === "not_planned" ? row.reason : null,
    kind: row.kind === "pull" ? "pull" : "issue",
    pull_state: row.kind === "pull" && (row.pull_state === "merged" || row.pull_state === "closed") ? row.pull_state : null,
  };
}

/** `issue_closed` の `pulls`（JSON）を読む。読めない・形の違う項目は捨てる。 */
function parsePulls(text: string): ClosedPull[] {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return [];
  }
  if (!Array.isArray(value)) return [];
  return value.filter(
    (pull): pull is ClosedPull =>
      typeof pull === "object" && pull !== null && Number.isSafeInteger(pull.number) && ["open", "merged", "closed"].includes(pull.state) && typeof pull.url === "string",
  );
}

/** GitHub のリポジトリの名前は大文字と小文字を区別しない。 */
function key(repo: string): string {
  return repo.toLowerCase();
}
