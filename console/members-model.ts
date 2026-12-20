// 担当の画面の並べ方と流れの組み立て。DOM と React に触れない関数（bun test で確かめる）。
// 記録の分け方と流れの組み立ては apply.js の byMember・sharedEvents・timeLines・buildStream・talkMessages。
import { buildStream, byMember, sharedEvents, talkMessages, timeLines } from "./apply.js";
import { rowsOf } from "./data.ts";
import { type FullQuestion, type Persona, type Rec, isOn } from "./den.ts";
import { type Tag, TAG_ORDER, knownTags } from "./home-model.ts";
import { membersOf } from "./work.ts";

/** 日記を待っている増やし（list_personas の daemon.splits の 1 件）。 */
export type Wait = { id: string; repo: string; name: string; group?: string | null; from?: string | null; from_name?: string | null; asked_at?: number };

/** 列の 1 本。担当（p）か、日記を待っている増やし（wait）。 */
export type MemberRow = { key: string; p: Persona; wait?: undefined } | { key: string; wait: Wait; p?: undefined };

/** 担当の名前（メインは「メイン」）。 */
export const roleLabel = (p: Persona) => p.role || "メイン";
/** リポジトリを付けた名前（「den/デザイン」）。 */
export const fullName = (p: Persona) => (p.role ? `${p.display_name}/${p.role}` : p.display_name);

/** リポジトリ repo の列の並び。メイン、オフラインでない担当、オフラインの担当の順に、日記を待つ増やしを差し込む。 */
export const memberRows = (personas: Persona[], splits: unknown, repo: string) => withWaits(rowsOf(membersOf(personas, repo)), splitsOf(splits, personas, repo));

/** リポジトリの日記を待っている増やし。形の崩れた行と、もう一覧に出た担当は除く。 */
export function splitsOf(splits: unknown, personas: Persona[], repo: string): Wait[] {
  const all = Array.isArray(splits) ? (splits as Wait[]) : [];
  return all.filter((w) => w && typeof w.id === "string" && typeof w.name === "string" && w.repo === repo && !personas.some((p) => p.id === w.id));
}

/**
 * メンバーの並びに、日記を待つ増やしを差し込んだ並び。待つ行は引き継ぎ元の行のすぐ後ろに置き、引き継ぎ元の行がなければ、オフラインでない行の後ろに置く。
 * 待つ行の key は人格の行と分けるので、担当が一覧に出たら、待つ行はふつうの行に替わる。
 */
export function withWaits(rows: Persona[], waits: Wait[]): MemberRow[] {
  const out: MemberRow[] = rows.map((p) => ({ key: p.id, p }));
  for (const w of waits) {
    const entry: MemberRow = { key: `wait:${w.id}`, wait: w };
    let at = out.findIndex((e) => e.p && e.p.id === w.from);
    if (at < 0) at = Math.max(out.findLastIndex((e) => !e.p || isOn(e.p)), out.length ? 0 : -1);
    // 待つ行が続くときは、その後ろに並べる（daemon.splits の順）
    while (out[at + 1]?.wait) at++;
    out.splice(at + 1, 0, entry);
  }
  return out;
}

/** 列の id（担当は人格の id、待っている増やしはその id）。 */
export const rowId = (e: MemberRow) => (e.p ? e.p.id : e.wait.id);

/**
 * 列の並びを、出している間は保つ。ids は前に出した並び（書き換える）。状態や最後に動いた時刻が変わっても、読んでいる列を動かさない。
 * 後から増えた列は最後に足す。待っている増やしと、その後に一覧に出る担当は同じ id なので、同じ場所に出る。
 */
export function keepOrder(ids: string[], rows: MemberRow[]): MemberRow[] {
  const byId = new Map<string, MemberRow>();
  for (const e of rows) {
    const id = rowId(e);
    if (e.p || !byId.has(id)) byId.set(id, e);
  }
  for (const id of byId.keys()) if (!ids.includes(id)) ids.push(id);
  return ids.filter((id) => byId.has(id)).map((id) => byId.get(id)!);
}

/** 点線（apply.js の timeLines の 1 本）。 */
export type Line = { key: string; at: number; day: boolean };

/** 記録を分けたもの。人格ごとの記録（by）、リポジトリと全体の記録（shared）、全部の列に入れる点線（lines）。 */
export type Split = { by: Map<string, Rec[]>; shared: Rec[]; lines: Line[] };

/** 記録（新しい順）を分ける。was は前に分けたもの。点線が同じなら前の並びを使う（列の流れを作り直さない）。 */
export function splitTeam(events: Rec[], was: Split | null): Split {
  const shared = sharedEvents(events) as Rec[];
  const lines = timeLines(shared) as Line[];
  const old = was?.lines;
  const same = !!old && lines.length === old.length && lines.every((l, i) => l.key === old[i]!.key && l.at === old[i]!.at && l.day === old[i]!.day);
  return { by: byMember(events) as Map<string, Rec[]>, shared, lines: same ? old : lines };
}

/** 会話の 1 通（apply.js の talkMessages の 1 件）。 */
export type Message = {
  id: number;
  seq: number;
  at: number;
  direction: "sent" | "received";
  peer: string | null;
  peer_name: string | null;
  digest?: string;
  act?: string;
  flagged_at?: number;
  flaggable?: boolean;
  edit_rev?: number;
  status: string | null;
};

/** 流れの項目（apply.js の buildStream の返すもの）。shared は点線の下に書いた出来事（出来事の列の記録）。 */
export type StreamItem =
  | { kind: "line"; key: string; at: number; day: boolean }
  | { kind: "ev"; key: string; e: Rec; seqs: number[]; n?: number; shared?: boolean }
  | { kind: "msg"; key: string; m: Message }
  | { kind: "sep"; key: string; m: Message }
  | { kind: "q"; key: string; q: FullQuestion };

/** 記録が talk か（会話の吹き出しが受け持つ）。 */
const isTalk = (e: Rec) => Array.isArray(e.tags) && e.tags.includes("talk");

/**
 * 人格 id の流れ。会話と記録を時刻の順に混ぜ、新しいものを下に並べる。会話は記録の並びのメッセージの記録から作る。
 * タグの絞り込みは記録と会話にだけかけ、質問のカードと点線は残す（どの列にも同じ点線がないと、高さをそろえられない）。
 * 同じ記録の続きは、絞り込みの前の並び（会話も含む）で決める（絞り込みを替えても行が組み変わらない）。
 */
export function streamItems(id: string, events: Rec[], questions: FullQuestion[], lines: Line[], tags: readonly Tag[]): StreamItem[] {
  const messages = talkMessages(events, id);
  const all = TAG_ORDER.every((t) => t === "talk" || tags.includes(t));
  const shows = (e: Rec) => !isTalk(e) && (all || knownTags(e).some((t) => tags.includes(t)));
  return buildStream(events.filter(shows), tags.includes("talk") ? messages : [], { all: { events, messages }, questions, lines }) as StreamItem[];
}

/** 出来事の列の流れ said を、同じ点線の下に分けて入れた流れ（1 人ずつ出す幅）。点線はどちらの流れも同じ。 */
export function weave(items: StreamItem[], said: StreamItem[]): StreamItem[] {
  const under = new Map<string, StreamItem[]>();
  let at: StreamItem[] | null = null;
  for (const it of said) {
    if (it.kind === "line") under.set(it.key, (at = []));
    else at?.push(it.kind === "ev" ? { ...it, shared: true } : it);
  }
  return items.flatMap((it) => (it.kind === "line" ? [it, ...(under.get(it.key) ?? [])] : [it]));
}

/** 記録のない列に出す文。team は読んだ記録（まだなければ null）、events はその列の、絞り込む前の記録。 */
export function noneText(team: { more: boolean } | null, events: Rec[], tags: readonly Tag[]): string {
  if (!team) return "読み込み中…";
  if (events.length && !TAG_ORDER.every((t) => tags.includes(t))) return "選んだタグの記録はありません";
  return team.more ? "最近の記録はありません。" : "まだ記録がありません。";
}

/** 日記を待っている増やしの説明。引き継ぎ元は一覧にいれば担当名（メインは「メイン」）、いなければ den の返したセッションの名前。 */
export function waitText(w: Wait, personas: Persona[]): string {
  const src = personas.find((p) => p.id === w.from);
  return `${src ? roleLabel(src) : w.from_name || "引き継ぎ元"} の日記を待っています`;
}

/**
 * 人格 id の列に出す質問。答えを待つ質問はいつも出し、答え済みと取り下げは since より後に聞いたものと、
 * 一度答えを待つカードとして出したもの（shown）を出す。
 */
export function memberQuestions(list: FullQuestion[], id: string, since: number, shown: Set<string>): FullQuestion[] {
  const made = list.filter((q) => q.persona === id && (q.state === "waiting" || q.asked_at >= since || shown.has(q.id)));
  for (const q of made) if (q.state === "waiting") shown.add(q.id);
  return made;
}

/** 引き継ぎ元に選べるか。一度でも起動していて（セッションがある）、エラーでなければよい。 */
export const canFrom = (p: Persona) => !!(p as { session_id?: string | null }).session_id && p.state !== "error";

/** 引き継ぎ元のメニューに並べる人格。メインを先頭に、オフラインでない担当、オフラインの担当の順。 */
export const fromChoices = (personas: Persona[], repo: string): Persona[] => rowsOf(membersOf(personas, repo));

/** 担当を増やすフォームに送れない理由（名前が空・もういる）。送れれば null。 */
export function splitProblem(name: string, personas: Persona[], waits: Wait[], repo: string): string | null {
  if (!name) return "担当の名前を入れてください";
  if (membersOf(personas, repo).some((m) => m.role === name) || waits.some((w) => w.name === name)) return `「${name}」はもういます。別の名前にしてください`;
  return null;
}

/** 人格のメニューの状態ごとの操作。接続中の人格には操作がない。エラーの人格も turn_on で戻す。 */
export const STATE_ACT: Record<string, { act: "turn_on" | "turn_off"; label: string }> = {
  online: { act: "turn_off", label: "オフにする" },
  offline: { act: "turn_on", label: "オンにする" },
  error: { act: "turn_on", label: "オンにする" },
};

/** 人格の操作の、失敗したときの言葉と終えたときの知らせ。 */
export const PERSONA_ACTS: Record<string, { what: string; done: (name: string, p: Persona) => string }> = {
  turn_on: { what: "オンにする操作", done: (name, p) => (p.state === "error" ? `${name} をオンにし直しています` : `${name} をオンにしています`) },
  turn_off: { what: "オフにする操作", done: (name) => `${name} をオフにしました` },
  ask_nap: { what: "ひと眠りの声かけ", done: (name) => `${name} に、ひと眠りの声をかけました` },
  retire: { what: "おいとま", done: (name) => `${name} がおいとましました` },
};
