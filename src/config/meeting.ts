/**
 * 会議（#646）の設定と様子。頻度（手動・毎日・毎週・毎月。既定は手動）と、前に開いた日時、会議中か、前の会議の結果を、den の状態のディレクトリの `meeting.json` に残す。
 * 次の目安（`next_at`）は、前に開いた日時から数える。まだ開いていなければ、頻度を選んだ日時から数える。手動なら null。
 * 毎日は 1 日後、毎週は 7 日後、毎月は den の手元の暦で 1 か月後（その月にない日なら月末）。
 * `running`・`last_result` を書くのは会議（#646。`record`）。
 * メモリの容量（`memory_capacity`。#985）も置く。共有のメモリの項目の数の上限で、会議はこれを超えて項目を足せない。既定は `MEMORY_CAPACITY`。
 */
import { mkdir, readFile } from "node:fs/promises";
import { dirname } from "node:path";
import { DenError } from "../state/errors.ts";
import { writeAtomic } from "./fs-util.ts";

export const MEETING_FREQUENCIES = ["manual", "daily", "weekly", "monthly"] as const;
export type MeetingFrequency = (typeof MEETING_FREQUENCIES)[number];

/** メモリの容量の既定（#985）。 */
export const MEMORY_CAPACITY = 80;
/** メモリの容量の上限。コンソールの − と ＋ で替えられる幅は 0 からここまで。 */
export const MEMORY_CAPACITY_MAX = 999;

/** 前の会議の結果。`added`・`restored`・`removed` は足した・戻した・消した共有のメモリの数。 */
export type MeetingResult = { finished_at: number; added: number; restored: number; removed: number };

/** `get_meeting` の結果。時刻はエポックからのミリ秒。 */
export type MeetingState = {
  frequency: MeetingFrequency;
  last_at: number | null;
  next_at: number | null;
  running: { started_at: number } | null;
  last_result: MeetingResult | null;
  /** メモリの容量（共有のメモリの項目の数の上限）。 */
  memory_capacity: number;
};

/**
 * `meeting.json` の内容。`frequency_at` は頻度を選んだ日時。
 * `participants` は会議中の参加者（人格の id）、`turned_on` はそのうち会議のために den がオンにした人格（終わったらオフに戻す）。会議中でなければ空。
 * `small` は、会議中の会議が小さな会議（#1107。サポートが相談から開き、提出を集めずに、相談に関わる項目を扱う）か。会議中でなければ false。
 */
type MeetingFile = {
  frequency: MeetingFrequency;
  frequency_at: number | null;
  last_at: number | null;
  running: { started_at: number } | null;
  last_result: MeetingResult | null;
  participants: string[];
  turned_on: string[];
  small: boolean;
  memory_capacity: number;
};

/** 会議を終えたときの、参加者と den がオンにした人格と、小さな会議だったか。 */
export type MeetingEnded = { state: MeetingState; participants: string[]; turnedOn: string[]; small: boolean };

const DAY_MS = 24 * 60 * 60_000;

/** `from` から頻度 `frequency` で数えた次の目安。手動か `from` がなければ null。 */
export function nextMeetingAt(frequency: MeetingFrequency, from: number | null): number | null {
  if (frequency === "manual" || from === null) return null;
  if (frequency === "daily") return from + DAY_MS;
  if (frequency === "weekly") return from + 7 * DAY_MS;
  const date = new Date(from);
  const day = date.getDate();
  date.setDate(1);
  date.setMonth(date.getMonth() + 1);
  const last = new Date(date.getFullYear(), date.getMonth() + 1, 0).getDate();
  date.setDate(Math.min(day, last));
  return date.getTime();
}

function isFrequency(value: unknown): value is MeetingFrequency {
  return typeof value === "string" && (MEETING_FREQUENCIES as readonly string[]).includes(value);
}

function timeOrNull(value: unknown): number | null {
  return Number.isSafeInteger(value) ? (value as number) : null;
}

function idsOf(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((id): id is string => typeof id === "string") : [];
}

function resultOf(value: unknown): MeetingResult | null {
  if (!value || typeof value !== "object") return null;
  const row = value as Record<string, unknown>;
  const finished = timeOrNull(row.finished_at);
  if (finished === null) return null;
  const count = (key: string) => (Number.isSafeInteger(row[key]) ? (row[key] as number) : 0);
  return { finished_at: finished, added: count("added"), restored: count("restored"), removed: count("removed") };
}

/** 会議の設定と様子。書き込みは 1 つずつ順に走らせる。 */
export class Meeting {
  private readonly file: string;
  private readonly now: () => number;
  private chain: Promise<unknown> = Promise.resolve();

  constructor(options: { file: string; now?: () => number }) {
    this.file = options.file;
    this.now = options.now ?? Date.now;
  }

  /** 今の設定と様子（`get_meeting`）。 */
  async get(): Promise<MeetingState> {
    return stateOf(await this.read());
  }

  /** 頻度を替える（`set_meeting_frequency`）。替わったときだけ、選んだ日時を今にする。 */
  async setFrequency(frequency: unknown): Promise<MeetingState> {
    if (!isFrequency(frequency)) throw new DenError("invalid", `frequency は ${MEETING_FREQUENCIES.join("・")} のどれかです`);
    return this.update((data) => (data.frequency === frequency ? data : { ...data, frequency, frequency_at: this.now() }));
  }

  /**
   * コンソールの − と ＋ で、メモリの容量を 1 つ増やす・減らす（`step_memory_capacity`）。`delta` が 1 か -1 でなければ `invalid`。
   * 増減で送るので、den が同じ間に替えた容量（議長が移したと伝えて消した）を打ち消さない。
   */
  async stepCapacity(delta: unknown): Promise<MeetingState> {
    if (delta !== 1 && delta !== -1) throw new DenError("invalid", "delta は 1 か -1 です");
    return this.addCapacity(delta);
  }

  /** メモリの容量を `delta` だけ増やす（負なら減らす）。0 と `MEMORY_CAPACITY_MAX` の間に収める。 */
  addCapacity(delta: number): Promise<MeetingState> {
    return this.update((data) => {
      const next = clampCapacity(data.memory_capacity + delta);
      return next === data.memory_capacity ? data : { ...data, memory_capacity: next };
    });
  }

  /** 会議が様子を書く（#646）。`last_at`・`running`・`last_result` のうち付けたものだけを替える。 */
  record(change: Partial<Pick<MeetingFile, "last_at" | "running" | "last_result">>): Promise<MeetingState> {
    return this.update((data) => ({ ...data, ...change }));
  }

  /**
   * 会議を始める（`open_meeting` と、期日の来た見回り）。`at` を始めた日時と前に開いた日時にする。会議中なら `conflict`。
   * `since` は前に開いた日時（まだ開いていなければ null）。参加者を、その日時から今までに動いていた人格にする。
   * 小さな会議（`small`。#1107）は、定期の会議の「前回」に数えないので、前に開いた日時を替えない（次の目安も変わらない）。
   */
  async begin(at: number, small = false): Promise<{ state: MeetingState; since: number | null }> {
    let since: number | null = null;
    const state = await this.update((data) => {
      if (data.running !== null) throw new DenError("conflict", "会議中です");
      since = data.last_at;
      return { ...data, last_at: small ? data.last_at : at, running: { started_at: at }, participants: [], turned_on: [], small };
    });
    return { state, since };
  }

  /** 会議中の参加者と、会議のために den がオンにした人格を書く。会議中でなければ書かない。 */
  async setParticipants(participants: readonly string[], turnedOn: readonly string[]): Promise<void> {
    await this.update((data) => (data.running === null ? data : { ...data, participants: [...participants], turned_on: [...turnedOn] }));
  }

  /** 会議中の参加者と、会議のために den がオンにした人格。会議中でなければ空。 */
  async members(): Promise<{ participants: string[]; turnedOn: string[] }> {
    const data = await this.read();
    return { participants: data.participants, turnedOn: data.turned_on };
  }

  /**
   * 会議を終える。`result` があれば前の会議の結果にし（`finished_at` は今）、なければ（時間切れ）前の結果のまま。会議中でなければ `conflict`。
   * 小さな会議は定期の会議の「前回」に数えないので、`result` があっても前の結果のまま。
   * 参加者と den がオンにした人格を返して、ファイルからは外す。
   */
  async finish(result: Omit<MeetingResult, "finished_at"> | null): Promise<MeetingEnded> {
    let participants: string[] = [];
    let turnedOn: string[] = [];
    let small = false;
    const state = await this.update((data) => {
      if (data.running === null) throw new DenError("conflict", "会議中ではありません");
      participants = data.participants;
      turnedOn = data.turned_on;
      small = data.small;
      const last_result = result === null || data.small ? data.last_result : { finished_at: this.now(), ...result };
      return { ...data, running: null, participants: [], turned_on: [], small: false, last_result };
    });
    return { state, participants, turnedOn, small };
  }

  /**
   * 開けなかった会議を取り消す。会議中を外し、前に開いた日時を `lastAt`（`begin` が返した `since`）に戻す（前の結果のまま）。会議中でなければ `conflict`。
   * 参加者と den がオンにした人格を返して、ファイルからは外す。
   */
  async abort(lastAt: number | null): Promise<MeetingEnded> {
    let participants: string[] = [];
    let turnedOn: string[] = [];
    let small = false;
    const state = await this.update((data) => {
      if (data.running === null) throw new DenError("conflict", "会議中ではありません");
      participants = data.participants;
      turnedOn = data.turned_on;
      small = data.small;
      return { ...data, running: null, participants: [], turned_on: [], small: false, last_at: lastAt };
    });
    return { state, participants, turnedOn, small };
  }

  private update(change: (data: MeetingFile) => MeetingFile): Promise<MeetingState> {
    const run = this.chain.then(async () => {
      const before = await this.read();
      const after = change(before);
      if (after !== before) {
        await mkdir(dirname(this.file), { recursive: true, mode: 0o700 });
        await writeAtomic(this.file, `${JSON.stringify(after, null, 2)}\n`, 0o600);
      }
      return stateOf(after);
    });
    this.chain = run.catch(() => undefined);
    return run;
  }

  /** `meeting.json` を読む。ないか、壊れた JSON か、読めないフィールドは既定（手動、まだ開いていない）。ない（ENOENT）のほかの読めない失敗は投げる。 */
  private async read(): Promise<MeetingFile> {
    let text: string | null = null;
    try {
      text = await readFile(this.file, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    let raw: Record<string, unknown> = {};
    if (text !== null) {
      try {
        const parsed: unknown = JSON.parse(text);
        if (parsed && typeof parsed === "object") raw = parsed as Record<string, unknown>;
      } catch {
        console.error(`meeting: ${this.file} を読めないので、既定の設定にします`);
      }
    }
    const running = raw.running && typeof raw.running === "object" ? timeOrNull((raw.running as Record<string, unknown>).started_at) : null;
    return {
      frequency: isFrequency(raw.frequency) ? raw.frequency : "manual",
      frequency_at: timeOrNull(raw.frequency_at),
      last_at: timeOrNull(raw.last_at),
      running: running === null ? null : { started_at: running },
      last_result: resultOf(raw.last_result),
      participants: running === null ? [] : idsOf(raw.participants),
      turned_on: running === null ? [] : idsOf(raw.turned_on),
      small: running !== null && raw.small === true,
      memory_capacity: Number.isSafeInteger(raw.memory_capacity) ? clampCapacity(raw.memory_capacity as number) : MEMORY_CAPACITY,
    };
  }
}

function clampCapacity(value: number): number {
  return Math.min(MEMORY_CAPACITY_MAX, Math.max(0, value));
}

function stateOf(data: MeetingFile): MeetingState {
  return {
    frequency: data.frequency,
    last_at: data.last_at,
    next_at: nextMeetingAt(data.frequency, data.last_at ?? data.frequency_at),
    running: data.running,
    last_result: data.last_result,
    memory_capacity: data.memory_capacity,
  };
}
