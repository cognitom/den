/**
 * レポートの棚（#1054）。設定の `reports/` にある速報（`<日>-<連番>.md`）と日次のまとめ（`<日>-daily.md`）を、コンソールの「レポート」の画面に出すために読む。
 * 書くのは「📝 レポート」のセッション（`report.ts` の `Reporter`）で、ここは読むだけ。速報を頼まない den（`DEN_REPORT=false`）でも、残っている md は読める。
 * - 一覧（`list_reports`）は日ごとに、日次のまとめ（要約の 1 行目と気にすべき点の数）と、その日の速報（範囲と気にすべき点の数）と、
 *   カスタムのレポーター（#1062）の速報（`<日>-<名前>-<時分>.md`。レポーターの名前と時刻と気にすべき点の数）を新しい日から返す。
 *   会議の記録（#1046。`<日>-<時分>-meeting.md`。定期の会議か小さな会議かと、終えた時刻と要約の 1 行目）も、日ごとに返す。
 *   材料に何も入れなかった速報（`quiet: true`）は返さず、日次のまとめも中身のある速報も会議の記録もない日は日ごと返さない（会議の記録だけの日は返す）。
 * - 1 本（`get_report`）はフロントマターを除いた md を返す。
 * - 書くのは会議の記録（`writeMeeting`）だけ。議長の 🛟 サポートが `finish_meeting` で渡した本文に、den がフロントマターと見出しを付けて置く。
 */
import { mkdir, readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import { DenError } from "../state/errors.ts";
import { isFile, readOptional, writeAtomic } from "../config/fs-util.ts";
import { quietFlash, stripFrontMatter } from "./report.ts";

/** レポートの md のファイル名。日と、速報の連番か `daily`。 */
const REPORT_NAME = /^(\d{4}-\d{2}-\d{2})-(\d+|daily)\.md$/;

/** カスタムのレポーター（#1062）の速報の md のファイル名。日と、レポーターの名前と、書いた時分。名前は英小文字で始まるので、上の形と重ならない。 */
const CUSTOM_NAME = /^(\d{4}-\d{2}-\d{2})-([a-z][a-z0-9-]*)-(\d{2})(\d{2})\.md$/;

/**
 * 会議の記録（#1046）の md のファイル名。日と、終えた時分と、同じ分に重なったときの連番（2 から）。
 * 日の後が数字なので、カスタムのレポーターの速報（英小文字で始まる名前）と重ならず、`meeting` で終わるので速報の連番とも重ならない。
 */
const MEETING_NAME = /^(\d{4}-\d{2}-\d{2})-(\d{2})(\d{2})-meeting(?:-(\d+))?\.md$/;

/** 会議の記録の本文の長さの上限（文字）。 */
export const MEETING_REPORT_MAX = 50_000;

/** 一覧で 1 回に返す日の数の既定と上限。 */
const DAYS_DEFAULT = 20;
const DAYS_MAX = 100;

/** 一覧の速報 1 本。`start`・`end` は受け持った範囲の時刻（`0:00`〜`24:00`）。 */
export type FlashEntry = { name: string; start: string; end: string; concerns: number };

/** 一覧の日次のまとめ。`summary` は要約の 1 行目。 */
export type DailyEntry = { name: string; summary: string; concerns: number };

/** 一覧のカスタムのレポーターの速報 1 本。`reporter` はレポーターの名前、`at` は書いた時刻（`H:MM`）。 */
export type ReporterEntry = { name: string; reporter: string; at: string; concerns: number };

/** 一覧の会議の記録 1 本。`small` は小さな会議か、`at` は終えた時刻（`H:MM`）、`summary` は要約の 1 行目。 */
export type MeetingEntry = { name: string; small: boolean; at: string; summary: string };

/** 一覧の 1 日。`day` は `YYYY-MM-DD`。速報は範囲の早い順、カスタムのレポーターの速報と会議の記録は時刻の早い順。 */
export type ReportDay = { day: string; daily: DailyEntry | null; flashes: FlashEntry[]; reporters: ReporterEntry[]; meetings: MeetingEntry[] };

/** `list_reports` の結果。`today` は den の手元の今日、`months` は一覧に出るもののある月（`YYYY-MM`。新しい順）、`more` は続き（もっと古い日）があるか。 */
export type ReportList = { today: string; months: string[]; days: ReportDay[]; more: boolean };

/** `get_report` の結果。`text` はフロントマターを除いた md。`kind` の `reporter` はカスタムのレポーターの速報、`meeting` は会議の記録で、会議の記録にだけ小さな会議か（`small`）を添える。 */
export type ReportText = { name: string; kind: "flash" | "daily" | "reporter" | "meeting"; day: string; text: string; small?: boolean };

/** 日ごとにまとめたファイル名。 */
type DayFiles = { flashes: string[]; daily: string | null; reporters: string[]; meetings: string[] };

const pad = (n: number) => String(n).padStart(2, "0");

/** den の手元の時刻の日付 `YYYY-MM-DD`。 */
function dateOf(at: number): string {
  const date = new Date(at);
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/** 時刻の字 `H:MM`（時は 0 を詰めない）。 */
function clockOf(hours: number, minutes: number): string {
  return `${hours}:${pad(minutes)}`;
}

/**
 * md の「気にすべき点」の節の項目の数。節は `## 気にすべき点` から次の見出し（`#` か `##`）まで。数えるのは字下げしていない箇条書きで、「なし」だけの項目は数えない。
 */
export function concernCount(text: string): number {
  let inside = false;
  let count = 0;
  for (const line of text.split(/\r?\n/)) {
    const heading = /^(#{1,6})\s+(.*?)\s*#*\s*$/.exec(line);
    if (heading) {
      if (heading[1]!.length <= 2) inside = heading[1]!.length === 2 && heading[2] === "気にすべき点";
      continue;
    }
    if (!inside) continue;
    const item = /^ {0,1}(?:[-*+]|\d+[.)])\s+(.*)$/.exec(line);
    // 「なし」で始まる項目（「なし（材料が少ない）」など）は数えない
    if (item && !/^なし/.test(item[1]!.trim())) count++;
  }
  return count;
}

/** md の要約の 1 行目。一番上の見出しの後の、最初の空でない行（見出しの前に行があればその行）。行頭の箇条書きと引用の印、強調とコードの印は外す。なければ空。 */
export function summaryLine(text: string): string {
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim().replace(/^(?:>\s*|[-*+]\s+|\d+[.)]\s+)+/, "").trim();
    if (!trimmed || /^#\s/.test(trimmed)) continue;
    if (/^#{2,6}\s/.test(trimmed)) return "";
    return trimmed.replace(/\*\*([^*]+)\*\*/g, "$1").replace(/`([^`]+)`/g, "$1");
  }
  return "";
}

/** 速報の見出し（`# 速報 2026-11-16 09:30〜12:10`）の終わりの時刻。読めなければ null。 */
function headingEnd(text: string): string | null {
  const match = /^#\s+速報\s+\d{4}-\d{2}-\d{2}\s+\d{1,2}:\d{2}\s*〜\s*(\d{1,2}):(\d{2})/m.exec(text);
  return match ? clockOf(Number(match[1]), Number(match[2])) : null;
}

/** レポートの棚。`dir` は設定のディレクトリの `reports/`。 */
export class ReportShelf {
  constructor(readonly dir: string) {}

  /**
   * 日ごとの一覧。`month`（`YYYY-MM`）を渡すとその月の日だけ、`before`（`YYYY-MM-DD`）を渡すとその日より前の日だけ。新しい日から `limit` 日分（既定 20、上限 100）。
   * 速報の範囲は、その日の前の速報の終わり（1 本目は 0:00）から、その速報の終わりまで。終わりは、前の日の最後の速報で日を閉じた速報なら 24:00（dayOf）、
   * ほかは速報の見出しの範囲の終わり（材料の最後の時刻）。見出しを読めなければ md を書いた時刻（その日のうちなら）。
   */
  async list(input: { month?: unknown; before?: unknown; limit?: unknown }, now: number): Promise<ReportList> {
    const month = optional(input.month, "month", /^\d{4}-\d{2}$/, "YYYY-MM");
    const before = optional(input.before, "before", /^\d{4}-\d{2}-\d{2}$/, "YYYY-MM-DD");
    const limit = limitOf(input.limit);
    const today = dateOf(now);
    const byDay = new Map<string, DayFiles>();
    for (const name of await this.names()) {
      const custom = CUSTOM_NAME.exec(name);
      const meeting = MEETING_NAME.exec(name);
      const day = custom ? custom[1]! : meeting ? meeting[1]! : REPORT_NAME.exec(name)![1]!;
      const entry = byDay.get(day) ?? { flashes: [], daily: null, reporters: [], meetings: [] };
      if (custom) entry.reporters.push(name);
      else if (meeting) entry.meetings.push(name);
      else if (REPORT_NAME.exec(name)![2] === "daily") entry.daily = name;
      else entry.flashes.push(name);
      byDay.set(day, entry);
    }
    const allDays = [...byDay.keys()].sort().reverse();
    // 月の絞り込みに出すのは、一覧に出るものがある日のある月だけ
    const months: string[] = [];
    for (const day of allDays) {
      const m = day.slice(0, 7);
      if (months.at(-1) !== m && (await this.visible(byDay.get(day)!))) months.push(m);
    }
    const candidates = allDays.filter((day) => (!month || day.startsWith(`${month}-`)) && (!before || day < before));
    const days: ReportDay[] = [];
    let index = 0;
    for (; index < candidates.length && days.length < limit; index++) {
      const day = candidates[index]!;
      const shown = await this.dayOf(day, byDay.get(day)!, day < today);
      if (shown) days.push(shown);
    }
    return { today, months, days, more: index < candidates.length };
  }

  /** 1 本の md（フロントマターを除く）。名前の形でなければ `invalid`、なければ `not_found`。 */
  async get(name: unknown): Promise<ReportText> {
    if (typeof name !== "string" || !isReportName(name))
      throw new DenError("invalid", "name はレポートのファイル名（<日>-<連番>.md・<日>-daily.md・<日>-<レポーター>-<時分>.md・<日>-<時分>-meeting.md）です");
    const text = await readOptional(join(this.dir, name));
    if (text === null) throw new DenError("not_found", `レポート ${name} はありません`);
    const custom = CUSTOM_NAME.exec(name);
    if (custom) return { name, kind: "reporter", day: custom[1]!, text: stripFrontMatter(text) };
    const meeting = MEETING_NAME.exec(name);
    if (meeting) return { name, kind: "meeting", day: meeting[1]!, text: stripFrontMatter(text), small: smallMeeting(text) };
    const [, day, part] = REPORT_NAME.exec(name)!;
    return { name, kind: part === "daily" ? "daily" : "flash", day: day!, text: stripFrontMatter(text) };
  }

  /**
   * 会議の記録を置き、ファイル名を返す。`text` は議長が書いた本文（頭のフロントマターと `# ` の見出しは外す）。den が種類（`meeting`）・定期の会議か小さな会議か・
   * 開いた時刻と終えた時刻のフロントマターと、見出し（`# 会議 <日時>`）を付ける。名前は終えた時分で、同じ分の記録があれば連番を付けて上書きしない。
   */
  async writeMeeting(input: { small: boolean; startedAt: number | null; finishedAt: number; text: string }): Promise<string> {
    const body = stripFrontMatter(input.text.trim()).replace(/^#\s[^\n]*\n*/, "").trim();
    const [day, time] = stamp(input.finishedAt).split(" ");
    const base = `${day}-${time!.replace(":", "")}-meeting`;
    await mkdir(this.dir, { recursive: true, mode: 0o700 });
    let name = `${base}.md`;
    for (let n = 2; await isFile(join(this.dir, name)); n++) name = `${base}-${n}.md`;
    const label = input.small ? "小さな会議" : "会議";
    const front = [
      "---",
      "kind: meeting",
      `meeting: ${input.small ? "small" : "regular"}`,
      ...(input.startedAt === null ? [] : [`started: ${stamp(input.startedAt)}`]),
      `finished: ${stamp(input.finishedAt)}`,
      "---",
    ].join("\n");
    await writeAtomic(join(this.dir, name), `${front}\n\n# ${label} ${stamp(input.finishedAt)}\n\n${body}\n`, 0o600);
    return name;
  }

  /** `reports/` のレポートの md の名前。ディレクトリがなければ空。 */
  private async names(): Promise<string[]> {
    const entries = await readdir(this.dir, { withFileTypes: true }).catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return [];
      throw error;
    });
    return entries.filter((entry) => entry.isFile() && isReportName(entry.name)).map((entry) => entry.name);
  }

  /** その日に一覧に出るもの（日次のまとめか、中身のある速報か、カスタムのレポーターの速報か、会議の記録）があるか。 */
  private async visible(files: DayFiles): Promise<boolean> {
    if (files.daily && (await readOptional(join(this.dir, files.daily))) !== null) return true;
    for (const name of [...files.reporters, ...files.meetings]) if ((await readOptional(join(this.dir, name))) !== null) return true;
    for (const name of files.flashes) {
      const text = await readOptional(join(this.dir, name));
      if (text !== null && !quietFlash(text)) return true;
    }
    return false;
  }

  /**
   * 1 日分。`past` は今日より前の日か。出すものがなければ null。
   * 前の日の最後の速報は、日を閉じた速報なら 24:00 まで。日を閉じたかは、その日の日次のまとめがあるか（日を閉じた速報が済んでから頼む）、
   * 最後の速報をその日の後に書いたか（更新時刻が次の日以降）で決める。深夜の直後やレポートを止めている間は、まだ閉じていない。
   */
  private async dayOf(day: string, files: DayFiles, past: boolean): Promise<ReportDay | null> {
    // 速報は連番の順（名前の順は 2 桁までしかそろわないので、数で並べる）
    const names = [...files.flashes].sort((a, b) => Number(REPORT_NAME.exec(a)![2]) - Number(REPORT_NAME.exec(b)![2]));
    const flashes: FlashEntry[] = [];
    let start = "0:00";
    for (const [index, name] of names.entries()) {
      const file = join(this.dir, name);
      const text = await readOptional(file);
      if (text === null) continue;
      const closing = past && index === names.length - 1 && (!!files.daily || (await this.writtenAfter(file, day)));
      const end = closing ? "24:00" : (headingEnd(text) ?? (await this.writtenAt(file, day)) ?? start);
      if (!quietFlash(text)) flashes.push({ name, start, end, concerns: concernCount(stripFrontMatter(text)) });
      start = end;
    }
    let daily: DailyEntry | null = null;
    if (files.daily) {
      const text = await readOptional(join(this.dir, files.daily));
      if (text !== null) {
        const body = stripFrontMatter(text);
        daily = { name: files.daily, summary: summaryLine(body), concerns: concernCount(body) };
      }
    }
    // カスタムのレポーターの速報は、名前の時分の順（同じ時分は名前の順）
    const reporters: ReporterEntry[] = [];
    for (const name of [...files.reporters].sort((a, b) => customTime(a).localeCompare(customTime(b)) || a.localeCompare(b))) {
      const text = await readOptional(join(this.dir, name));
      if (text === null) continue;
      const [, , reporter, hours, minutes] = CUSTOM_NAME.exec(name)!;
      reporters.push({ name, reporter: reporter!, at: clockOf(Number(hours), Number(minutes)), concerns: concernCount(stripFrontMatter(text)) });
    }
    // 会議の記録は、名前の時分と連番の順。定期の会議か小さな会議かはフロントマターで見る
    const meetings: MeetingEntry[] = [];
    for (const name of [...files.meetings].sort((a, b) => meetingOrder(a) - meetingOrder(b))) {
      const text = await readOptional(join(this.dir, name));
      if (text === null) continue;
      const [, , hours, minutes] = MEETING_NAME.exec(name)!;
      meetings.push({ name, small: smallMeeting(text), at: clockOf(Number(hours), Number(minutes)), summary: summaryLine(stripFrontMatter(text)) });
    }
    if (!daily && flashes.length === 0 && reporters.length === 0 && meetings.length === 0) return null;
    return { day, daily, flashes, reporters, meetings };
  }

  /** md を `day` の後（次の日以降）に書いたか。 */
  private async writtenAfter(file: string, day: string): Promise<boolean> {
    const info = await stat(file).catch(() => null);
    return !!info && dateOf(info.mtimeMs) > day;
  }

  /** md を書いた時刻（その日のうちなら `H:MM`、次の日なら 24:00）。読めなければ null。 */
  private async writtenAt(file: string, day: string): Promise<string | null> {
    const info = await stat(file).catch(() => null);
    if (!info) return null;
    const date = new Date(info.mtimeMs);
    if (dateOf(info.mtimeMs) > day) return "24:00";
    return dateOf(info.mtimeMs) === day ? clockOf(date.getHours(), date.getMinutes()) : null;
  }
}

/** レポートの md のファイル名（速報・日次のまとめ・カスタムのレポーターの速報・会議の記録）か。 */
function isReportName(name: string): boolean {
  return REPORT_NAME.test(name) || CUSTOM_NAME.test(name) || MEETING_NAME.test(name);
}

/** 会議の記録が小さな会議のものか（フロントマターの `meeting: small`）。 */
function smallMeeting(text: string): boolean {
  return /^meeting:\s*small\s*$/m.test(frontOf(text));
}

/** 会議の記録の名前の並び順（時分と連番）。 */
function meetingOrder(name: string): number {
  const [, , hours, minutes, n] = MEETING_NAME.exec(name)!;
  return (Number(hours) * 60 + Number(minutes)) * 1000 + Number(n ?? 1);
}

/** md の頭のフロントマター（`---` で囲んだブロックの中）。なければ空。 */
function frontOf(text: string): string {
  return /^---\r?\n([\s\S]*?)\r?\n---\r?\n/.exec(text)?.[1] ?? "";
}

/** den の手元の時刻の `YYYY-MM-DD HH:MM`。 */
function stamp(at: number): string {
  const date = new Date(at);
  return `${dateOf(at)} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/** カスタムのレポーターの速報の名前の時分（`HHMM`）。 */
function customTime(name: string): string {
  const match = CUSTOM_NAME.exec(name)!;
  return `${match[3]}${match[4]}`;
}

/** 任意の文字列の引数。形 `pattern` に合わなければ `invalid`。なければ（null・空も）null。 */
function optional(value: unknown, key: string, pattern: RegExp, form: string): string | null {
  if (value === undefined || value === null || value === "") return null;
  if (typeof value !== "string" || !pattern.test(value)) throw new DenError("invalid", `${key} は ${form} です`);
  return value;
}

/** 一覧の日の数。なければ既定。1〜`DAYS_MAX` の整数でなければ `invalid`。 */
function limitOf(value: unknown): number {
  if (value === undefined || value === null) return DAYS_DEFAULT;
  if (!Number.isSafeInteger(value) || (value as number) < 1 || (value as number) > DAYS_MAX) throw new DenError("invalid", `limit は 1〜${DAYS_MAX} の整数です`);
  return value as number;
}
