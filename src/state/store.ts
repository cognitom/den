import { mkdir, rename } from "node:fs/promises";
import { dirname } from "node:path";

import type { GitOp, WorkTarget } from "../transcript/github.ts";
import type { Prepared } from "../filter/rules.ts";
import type { ToolInput } from "../transcript/talk.ts";
import type { ToolUse } from "../transcript/uses.ts";

/** トランスクリプトをどこまで読んだか。`session_id` が替わったら頭から読み直す。 */
export type TranscriptMark = {
  sessionId: string;
  /** 読んだバイト位置。 */
  offset: number;
  compactions: number;
  /** 結果を待っている `SendMessage` の id と宛先・要約・本文（伏せたもの）・本文の SHA-256。 */
  sends: Record<string, PendingSend>;
  /** 結果を待っている Bash の呼び出しの id と、`gh pr edit`・`gh issue edit`。 */
  commands: Record<string, GitOp[]>;
  /** 結果を待っている Bash の呼び出しの id と、コマンドのルールの当たり。 */
  rules: Record<string, Prepared[]>;
  /** 結果を待っているツールやスキルの呼び出しの id と、記録の文（伏せたもの）か、開く URL・検索語。`prompt` は持たない。 */
  uses: Record<string, ToolUse>;
  /** 結果を待っているツールの呼び出しの id と、伏せた入力（ツールの名前、コマンド、説明、パス）。 */
  tools: Record<string, ToolInput>;
  /** 結果を待っている Bash の呼び出しの id と、issue と PR を問い合わせ直す先（`gh pr …`・`git push` など）。 */
  refreshes: Record<string, WorkTarget[]>;
  /** 過去のやりとりを記録にしない読み取り（初めて読む人格など）の途中で止めた。続きも記録にしない。 */
  quiet?: true;
  /** まだ読んでいない、解析を打ち切った行の位置（ファイルのバイト位置）。`slow` はコマンドを解析せずに読む行、`skip` は飛ばす行。 */
  slow?: number[];
  skip?: number[];
  /** サブエージェントの記録ごとの読み取り位置（`<セッション>/subagents/` の下の `agent-<id>.jsonl`）。鍵は `subagents/` からの相対パス。 */
  subagents?: Record<string, SubagentMark>;
  /**
   * このセッションの記録を初めて読んだ時刻（初めて読む人格と、人格の記録が作り直されたとき）。サブエージェントの記録の、これより前の行は記録にしない。
   * den が始めたセッション（頭から読む）は持たない。
   */
  subagentsSince?: number;
};

/**
 * サブエージェントの記録をどこまで読んだか。結果を待つフィールドは `TranscriptMark` と同じ。
 * `last` は今の発言（読んだ最後の assistant の行の発言）。`id` は `message.id`（なければ null）、`at` は最後の行の時刻、
 * `text` は `SubagentHandback` の `message`、なければ同じ発言の文（伏せて頭の 64 KB までに切ったもの。なければ null。結果の要約の記録を出したら捨てる）、
 * `final` は返し終えた発言か（`SubagentHandback` の行か、`stop_reason` が `tool_use` でも null でもない行がある）、`returned` は結果の要約の記録を出したか。
 * `size`・`mtime` は読み終えたときの記録の大きさと更新時刻（同じなら開かない）。`meta` は meta.json（と forked-skill.json）のマーク（`stamp`）と、読んだ様子。
 */
export type SubagentMark = {
  offset: number;
  rules: Record<string, Prepared[]>;
  uses: Record<string, ToolUse>;
  tools: Record<string, ToolInput>;
  refreshes: Record<string, WorkTarget[]>;
  commands: Record<string, GitOp[]>;
  last?: { at: number | null; id: string | null; text: string | null; final: boolean; returned: boolean };
  size?: number;
  mtime?: number;
  meta?: { stamp: string; name: string | null; description: string | null };
  /** まだ読んでいない、解析を打ち切った行の位置（ファイルのバイト位置）。`TranscriptMark` と同じ。 */
  slow?: number[];
  skip?: number[];
};

/** 保存したサブエージェントの読み取り位置。形が合わないものは外す。 */
function subagentsOf(value: unknown): Record<string, SubagentMark> | null {
  const saved = pending<unknown>(value);
  const marks: Record<string, SubagentMark> = {};
  for (const [key, raw] of Object.entries(saved)) {
    if (typeof raw !== "object" || raw === null) continue;
    const mark = raw as Partial<Record<keyof SubagentMark, unknown>>;
    if (typeof mark.offset !== "number") continue;
    const last = mark.last as { at?: unknown; id?: unknown; text?: unknown; final?: unknown; returned?: unknown } | undefined;
    const lastOk =
      typeof last === "object" &&
      last !== null &&
      (typeof last.text === "string" || last.text === null) &&
      (typeof last.at === "number" || last.at === null) &&
      (typeof last.id === "string" || last.id === null) &&
      typeof last.final === "boolean" &&
      typeof last.returned === "boolean";
    const meta = mark.meta as { stamp?: unknown; name?: unknown; description?: unknown } | undefined;
    const metaOk =
      typeof meta === "object" &&
      meta !== null &&
      typeof meta.stamp === "string" &&
      (typeof meta.name === "string" || meta.name === null) &&
      (typeof meta.description === "string" || meta.description === null);
    marks[key] = {
      offset: mark.offset,
      rules: pending(mark.rules),
      uses: pending(mark.uses),
      tools: pending(mark.tools),
      refreshes: pending(mark.refreshes),
      commands: pending(mark.commands),
      ...(lastOk
        ? { last: { at: last.at as number | null, id: last.id as string | null, text: last.text as string | null, final: last.final as boolean, returned: last.returned as boolean } }
        : {}),
      ...(typeof mark.size === "number" && typeof mark.mtime === "number" ? { size: mark.size, mtime: mark.mtime } : {}),
      ...(metaOk ? { meta: { stamp: meta.stamp as string, name: meta.name as string | null, description: meta.description as string | null } } : {}),
      ...(Array.isArray(mark.slow) && mark.slow.length ? { slow: mark.slow.filter((at) => typeof at === "number") } : {}),
      ...(Array.isArray(mark.skip) && mark.skip.length ? { skip: mark.skip.filter((at) => typeof at === "number") } : {}),
    };
  }
  return Object.keys(marks).length ? marks : null;
}

/** 結果を待っている `SendMessage`。`summary` と `body` は伏せたもの。`hash` は伏せる前の本文から作る。 */
export type PendingSend = { to: string; summary?: string; hash?: string; body?: string };

/** 結果を待つフィールド（id ごとの値）。欠けているかオブジェクトでなければ空にする。 */
function pending<T>(value: unknown): Record<string, T> {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, T>) : {};
}

/**
 * 保存した読み取り位置を読む。`sessionId`・`offset`・`compactions` が読めなければ、持っていないものとして null。
 * 結果を待つフィールドは、欠けているかオブジェクトでなければ空にする。
 */
export function markOf(saved: unknown): TranscriptMark | null {
  if (typeof saved !== "object" || saved === null) return null;
  const mark = saved as Partial<Record<keyof TranscriptMark, unknown>>;
  if (typeof mark.sessionId !== "string" || typeof mark.offset !== "number" || typeof mark.compactions !== "number") return null;
  const subagents = subagentsOf(mark.subagents);
  return {
    sessionId: mark.sessionId,
    offset: mark.offset,
    compactions: mark.compactions,
    sends: pending(mark.sends),
    commands: pending(mark.commands),
    rules: pending(mark.rules),
    uses: pending(mark.uses),
    tools: pending(mark.tools),
    refreshes: pending(mark.refreshes),
    ...(mark.quiet === true ? { quiet: true as const } : {}),
    ...(Array.isArray(mark.slow) && mark.slow.length ? { slow: mark.slow.filter((at) => typeof at === "number") } : {}),
    ...(Array.isArray(mark.skip) && mark.skip.length ? { skip: mark.skip.filter((at) => typeof at === "number") } : {}),
    ...(subagents ? { subagents } : {}),
    ...(typeof mark.subagentsSince === "number" ? { subagentsSince: mark.subagentsSince } : {}),
  };
}

/** 人格のメニューで選べるモデル（`claude` の `--model` の別名）と、画面の名前。選ばなければプロファイルの既定のモデル。コンソールの一覧（`console/models.js`）と同じ（テストで確かめる）。 */
export const MODELS: Readonly<Record<string, string>> = { fable: "Fable", opus: "Opus", sonnet: "Sonnet", haiku: "Haiku" };

/** 担当を増やしたときの、引き継ぎ元（日記を書いた人格の id。なしは null）と時刻。 */
export type PersonaOrigin = { from: string | null; at: number };

/** 保存した `origin`。形が合わなければ null。 */
export function originOf(saved: unknown): PersonaOrigin | null {
  if (typeof saved !== "object" || saved === null) return null;
  const { from, at } = saved as { from?: unknown; at?: unknown };
  if (typeof at !== "number") return null;
  if (typeof from === "string" || from === null) return { from, at };
  return null;
}

export type PersonaRecord = {
  id: string;
  repo: string;
  role: string | null;
  /** 作ったときに決まり、変えない。null は既定のプロファイル（`~/.claude`）。 */
  group: string | null;
  /** 担当を増やしたときの、引き継ぎ元の人格の id（なしは null）と時刻。メインと、設定から戻した担当は null。 */
  origin: PersonaOrigin | null;
  /** 手でオフにした。次に手でオンにするまで自動復帰の対象から外す。 */
  offByHand: boolean;
  sessionId: string | null;
  jobId: string | null;
  /** 今のセッションを始めた時刻。このフィールドを足す前に始めたセッションにはない。 */
  sessionAt?: number;
  /** 最後に同じセッションを再開した（`turn_on` と自動復帰）セッションと時刻。自動のひと眠りで、再開した時刻も動きとして数える。 */
  resumed?: { sessionId: string; at: number };
  /** 最後に自動でひと眠りを頼んだセッションと日（`localDay`）。同じセッションには同じ日に重ねて頼まない。 */
  napAsked?: { sessionId: string; day: string };
  /**
   * 会議（#646）か、担当を増やすときの引き継ぎの日記（#671）のために den がオンにしたセッションと、オンにする前の最終活動（なければ null）。このセッションの間は、自動復帰の順位をこの最終活動で決める
   * （会議でオンにしていた間の動きで順位を上げず、オフに戻した後に自動復帰でまたオンにしない）。手でオンにしたら外す。
   */
  meetingQuiet?: { sessionId: string; last: number | null };
  /** 自動のひと眠りの依頼を届けたセッション。依頼が生きている間だけ持つ（届ける直前の見直しで捨てたら外す）。今のセッションと同じなら、ひと眠りを受け付ける。 */
  napDelivered?: string;
  /** 自動のひと眠りの依頼を届けた時刻（`napDelivered` と一緒に持つ）。ひと眠りは、これより後に保存した日記だけを使う。 */
  napDeliveredAt?: number;
  /** コンソールの「ひと眠り（全員）」で、オフラインのときに取っておいたひと眠りの依頼の時刻。次に手でオンにするか自動復帰で同じセッションを再開したら頼む。連絡係が届けたときと、新しいセッションに替わったときに外す。 */
  napHeld?: number;
  /**
   * 最後に手が止まったお知らせを送ると決めたセッションと時刻。同じセッションで、この時刻より後にお知らせ以外の入力が入るまで、重ねて知らせない。
   * 届ける前に捨てたら外す。
   */
  stallNoticed?: { sessionId: string; at: number };
  /**
   * 最後に保存した日記（`den diary`）。手元の日時付きの日記のパス、保存したセッションと時刻、保存したときに決めたひと眠りのきっかけの時刻。
   * `trigger` が null なら、ひと眠りには使えない（保存したとき、利用者の /den:oyasumi も den の声かけもなかった）。
   */
  diary?: { sessionId: string; file: string; at: number; trigger: number | null };
  /** ひと眠りに失敗して保存した日記を外した時刻。ひと眠りは、これより後に保存・設定に書いた日記だけを使う。ひと眠りしたら外す。 */
  diaryAfter?: number;
  /** モデル（`opus` などの別名。`MODELS`）。新しいセッションを起動するときに `--model` で渡す。ないときはプロファイルの既定のモデルで動く。ひと眠りしても続く。 */
  model?: string;
  /**
   * null はまだ読んでいない。初めて読むときは、今の末尾から記録を検出する。
   * `personas.json` には書かず、`den.db` の表 `transcripts` に持つ（トランスクリプトから検出した記録と 1 つのトランザクションで書く）。起動したときに `den.db` から入れる。
   */
  transcript: TranscriptMark | null;
};

/** セッションが替わった人格の記録から、前のセッションに届けたひと眠りの依頼と、「ひと眠り（全員）」で取っておいた依頼（新しいセッションには頼まない）と、保存した日記を外す。 */
export function forgetNap(record: PersonaRecord): void {
  delete record.napDelivered;
  delete record.napDeliveredAt;
  delete record.napHeld;
  delete record.diary;
  delete record.diaryAfter;
}

/** `personas.json` に書くフィールドのうち、省けるもの（ないときは持たない）。 */
const OPTIONAL_FIELDS = ["sessionAt", "resumed", "napAsked", "meetingQuiet", "napDelivered", "napDeliveredAt", "napHeld", "stallNoticed", "diary", "diaryAfter", "model"] as const satisfies readonly (keyof PersonaRecord)[];

/** `personas.json` の 1 行。今のフィールドだけを読み、欠けたフィールドは既定（プロファイルは既定、手でオフにしていない）にする。 */
function recordOf(row: Partial<Record<keyof PersonaRecord, unknown>>): PersonaRecord {
  const record: PersonaRecord = {
    id: row.id as string,
    repo: row.repo as string,
    role: (row.role as string | null | undefined) ?? null,
    group: (row.group as string | null | undefined) ?? null,
    origin: originOf(row.origin),
    offByHand: row.offByHand === true,
    sessionId: (row.sessionId as string | null | undefined) ?? null,
    jobId: (row.jobId as string | null | undefined) ?? null,
    transcript: null,
  };
  for (const key of OPTIONAL_FIELDS) if (row[key] !== undefined) Object.assign(record, { [key]: row[key] });
  return record;
}

/** 人格の記録を JSON ファイルに保存する。記録とトランスクリプトの読み取り位置は持たない（`events.ts` の SQLite）。 */
export class Store {
  private records = new Map<string, PersonaRecord>();

  constructor(private readonly path: string) {}

  async load(): Promise<void> {
    const file = Bun.file(this.path);
    if (!(await file.exists())) return;
    const rows = (await file.json()) as Partial<Record<keyof PersonaRecord, unknown>>[];
    this.records = new Map(rows.map((row) => [row.id as string, recordOf(row)]));
  }

  all(): PersonaRecord[] {
    return [...this.records.values()];
  }

  get(id: string): PersonaRecord | undefined {
    return this.records.get(id);
  }

  put(record: PersonaRecord): void {
    this.records.set(record.id, record);
  }

  delete(id: string): void {
    this.records.delete(id);
  }

  async save(): Promise<void> {
    await mkdir(dirname(this.path), { recursive: true, mode: 0o700 });
    const temp = `${this.path}.${process.pid}.tmp`;
    // 読み取り位置は den.db に持つので書かない
    const rows = this.all().map(({ transcript: _transcript, ...row }) => row);
    await Bun.write(temp, JSON.stringify(rows, null, 2));
    await rename(temp, this.path);
  }
}
