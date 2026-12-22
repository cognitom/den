// レポートの画面（ReportView.tsx）の、den の返事の読み方と、並べ方・字の作り方。描くものは持たない。

/** 日次のまとめ（`list_reports` の days の daily）。 */
export type Daily = { name: string; summary?: string; concerns?: number };
/** 人格の動きの速報。start・end は「H:MM」。 */
export type Flash = { name: string; start?: string; end?: string; concerns?: number };
/** カスタムのレポーターの速報（#1062）。at は書いた時刻「H:MM」。 */
export type Reported = { name: string; reporter?: string; at?: string; concerns?: number };
/** 会議の記録（#1046）。small は小さな会議か、at は終えた時刻「H:MM」、summary は要約の 1 行目。 */
export type MeetingRecord = { name: string; small?: boolean; at?: string; summary?: string };
/** 1 日分。 */
export type ReportDay = { day: string; daily: Daily | null; flashes: Flash[]; reporters: Reported[]; meetings: MeetingRecord[] };
/** `list_reports` の 1 回の返事。today は den の今日（YYYY-MM-DD）、months は md のある月（YYYY-MM）、more は前の日がまだあるか。 */
export type ReportPage = { today: string | null; months: string[]; days: ReportDay[]; more: boolean };

const named = <T extends { name: string }>(list: unknown): T[] => (Array.isArray(list) ? list.filter((f) => f && typeof f.name === "string") : []);

/** den の返事を読む。形の違うものは捨てる。 */
export function readPage(p: unknown): ReportPage {
  const o = (p && typeof p === "object" ? p : {}) as Record<string, unknown>;
  const days = Array.isArray(o.days)
    ? o.days
        .filter((d) => d && typeof d.day === "string")
        .map((d) => ({ day: d.day as string, daily: d.daily && typeof d.daily.name === "string" ? (d.daily as Daily) : null, flashes: named<Flash>(d.flashes), reporters: named<Reported>(d.reporters), meetings: named<MeetingRecord>(d.meetings) }))
    : [];
  return { today: typeof o.today === "string" ? o.today : null, months: Array.isArray(o.months) ? o.months.filter((m) => typeof m === "string") : [], days, more: !!o.more };
}

/** 読み足したページをつなぐ。今日と月は一番後に読んだページのもの。 */
export function joinPages(pages: ReportPage[]): ReportPage | null {
  const last = pages.at(-1);
  return last ? { ...last, days: pages.flatMap((p) => p.days) } : null;
}

const WEEK = ["日", "月", "火", "水", "木", "金", "土"];
/** YYYY-MM-DD の日付（手元の 0 時）。 */
const dateOf = (day: string) => {
  const [y, m, d] = day.split("-").map(Number);
  return new Date(y!, m! - 1, d);
};
/** 日付の字「12月3日（水）」。今日と年が違えば年も付ける。 */
export function dayLabel(day: string, today: string | null): string {
  const d = dateOf(day);
  const year = today && today.slice(0, 4) !== day.slice(0, 4) ? `${d.getFullYear()}年` : "";
  return `${year}${d.getMonth() + 1}月${d.getDate()}日（${WEEK[d.getDay()]}）`;
}
/** 月の字。見出しは「11月」（今日と年が違えば「2025年11月」）、today を渡さなければ（メニュー）「2026年11月」。 */
export function monthLabel(month: string, today: string | null): string {
  const [y, m] = month.split("-").map(Number);
  return !today || today.slice(0, 4) !== month.slice(0, 4) ? `${y}年${m}月` : `${m}月`;
}
/** 速報を開いて並べる日の数（今日を含む直近）。 */
export const OPEN_DAYS = 3;
/** 日 day が、今日 today を含む直近 OPEN_DAYS 日に入るか。 */
export const recentDay = (day: string, today: string | null): boolean => !!today && (dateOf(today).getTime() - dateOf(day).getTime()) / 86400e3 < OPEN_DAYS;

/** 速報の 1 行。custom はカスタムのレポーターの速報で、kind は「速報」かレポーターの名前、when は範囲か書いた時刻。 */
export type FlashRow = { name: string; custom: boolean; kind: string; when: string; concerns?: number };
/** `H:MM` を分に。読めなければ 0。 */
const minutes = (t: string | undefined) => {
  const m = /^(\d{1,2}):(\d{2})$/.exec(t ?? "");
  return m ? Number(m[1]) * 60 + Number(m[2]) : 0;
};
const range = (f: Flash) => `${f.start ?? ""}〜${f.end ?? ""}`;
/** 1 日の速報の行。人格の動きの速報（範囲の始まり）と、カスタムのレポーターの速報（書いた時刻）を、時刻の順に混ぜる（同じ時刻は人格の動きの速報を先に）。 */
export function dayRows(d: ReportDay): FlashRow[] {
  const rows = [
    ...d.flashes.map((f) => ({ row: { name: f.name, custom: false, kind: "速報", when: range(f), concerns: f.concerns }, t: minutes(f.start), k: 0 })),
    ...d.reporters.map((r) => ({ row: { name: r.name, custom: true, kind: r.reporter ?? "", when: r.at ?? "", concerns: r.concerns }, t: minutes(r.at), k: 1 })),
  ];
  return rows.sort((a, b) => a.t - b.t || a.k - b.k).map((r) => r.row);
}

/** 会議の記録の呼び名（「会議」か「小さな会議」）。 */
export const meetingKind = (m: { small?: boolean }) => (m.small ? "小さな会議" : "会議");

/** 一覧に並べるもの。月が替わるところに月の見出し（すべての月を出しているときだけ）と、日。 */
export type ListItem = { key: string; month: string } | { key: string; day: ReportDay };
export function listItems(list: ReportPage, filtered: boolean): ListItem[] {
  const items: ListItem[] = [];
  let month = list.today ? list.today.slice(0, 7) : null;
  for (const d of list.days) {
    const m = d.day.slice(0, 7);
    if (!filtered && m !== month) items.push({ key: `m:${m}`, month: m });
    month = m;
    items.push({ key: d.day, day: d });
  }
  return items;
}

/** 列を並べる幅で出す中身。選んでいればそれ、なければ一番新しい日次のまとめ（なければ一番上の速報）。1 列では選んだものだけ。 */
export function shownPick(list: ReportPage | null, pick: string | null, one: boolean): string | null {
  if (pick) return pick;
  if (one || !list) return null;
  return list.days.find((d) => d.daily)?.daily!.name ?? list.days.flatMap((d) => [...d.meetings.map((m) => m.name), ...dayRows(d).map((r) => r.name)])[0] ?? null;
}

/** レポートの日と種類。kind はバッジの字（「日次」「速報」「会議」「小さな会議」）、when は範囲か「レポーター 時刻」か終えた時刻。 */
export type ReportInfo = { day: string; kind: string; when: string | null };
/**
 * 名前のレポートの日と種類。一覧になければファイルの名前から読む。読めなければ null。
 * small は読んだ中身（`get_report`）の小さな会議か。会議の記録は、一覧になくても（履歴やアドレスで直に開いても）これでバッジを決める（null なら一覧のもの、一覧にもなければ「会議」）。
 */
export function infoOf(list: ReportPage | null, name: string, small: boolean | null = null): ReportInfo | null {
  for (const d of list?.days ?? []) {
    if (d.daily?.name === name) return { day: d.day, kind: "日次", when: null };
    const f = d.flashes.find((x) => x.name === name);
    if (f) return { day: d.day, kind: "速報", when: range(f) };
    const r = d.reporters.find((x) => x.name === name);
    if (r) return { day: d.day, kind: "速報", when: `${r.reporter ?? ""} ${r.at ?? ""}` };
    const g = d.meetings.find((x) => x.name === name);
    if (g) return { day: d.day, kind: meetingKind({ small: small ?? g.small }), when: g.at ?? null };
  }
  const m = /^(\d{4}-\d{2}-\d{2})-(daily|\d+)\.md$/.exec(name);
  if (m) return { day: m[1]!, kind: m[2] === "daily" ? "日次" : "速報", when: null };
  // 会議の記録（<日>-<時分>-meeting.md）。定期の会議か小さな会議かは名前から分からないので、読んだ中身の small で決める
  const g = /^(\d{4}-\d{2}-\d{2})-(\d{2})(\d{2})-meeting(?:-\d+)?\.md$/.exec(name);
  if (g) return { day: g[1]!, kind: meetingKind({ small: small ?? false }), when: `${Number(g[2])}:${g[3]}` };
  // カスタムのレポーターの速報（<日>-<名前>-<時分>.md）
  const c = /^(\d{4}-\d{2}-\d{2})-([a-z][a-z0-9-]*)-(\d{2})(\d{2})\.md$/.exec(name);
  return c ? { day: c[1]!, kind: "速報", when: `${c[2]} ${Number(c[3])}:${c[4]}` } : null;
}

/* ---------- md ---------- */
/** 行の中の印。`コード` と **太字** だけを分け、ほかは字のまま（HTML を差し込まない）。 */
export type Inline = { kind: "text" | "code" | "b"; text: string };
export function inline(text: string): Inline[] {
  return text
    .split(/(`[^`\n]+`|\*\*[^*\n]+\*\*)/)
    .filter(Boolean)
    .map((s) => (/^`[^`\n]+`$/.test(s) ? { kind: "code", text: s.slice(1, -1) } : /^\*\*[^*\n]+\*\*$/.test(s) ? { kind: "b", text: s.slice(2, -2) } : { kind: "text", text: s }));
}

/** md の段。 */
export type Block =
  | { kind: "p" | "h2" | "h3" | "quote" | "pre"; text: string }
  | { kind: "ul" | "ol"; items: { text: string; deep: boolean }[] };

/**
 * レポートの md を段に分ける。見出し（一番上の # は出さない。## は h2、### 以下は h3）、箇条書き（- * + と 1.。字下げした項目は字下げの段）、
 * 引用（>）、コードブロック（```）、段落。
 */
export function parseMd(source: unknown): Block[] {
  const lines = String(source ?? "").replace(/\r\n/g, "\n").split("\n");
  const out: Block[] = [];
  let para: string[] = [], quote: string[] = [], skippedTitle = false;
  let list: { ordered: boolean; items: { text: string; deep: boolean }[] } | null = null;
  const flushPara = () => {
    if (para.length) out.push({ kind: "p", text: para.join(" ") });
    para = [];
  };
  const flushList = () => {
    if (list) out.push({ kind: list.ordered ? "ol" : "ul", items: list.items });
    list = null;
  };
  const flushQuote = () => {
    if (quote.length) out.push({ kind: "quote", text: quote.join(" ") });
    quote = [];
  };
  const flush = () => {
    flushPara();
    flushList();
    flushQuote();
  };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (/^\s*```/.test(line)) {
      flush();
      const code: string[] = [];
      for (i++; i < lines.length && !/^\s*```/.test(lines[i]!); i++) code.push(lines[i]!);
      out.push({ kind: "pre", text: code.join("\n") });
      continue;
    }
    // 閉じの # は、空白を挟んだものだけを外す（「C#」の # は残す）
    const h = /^(#{1,6})\s+(.*?)(?:\s+#+)?\s*$/.exec(line);
    if (h) {
      flush();
      if (h[1]!.length === 1 && !skippedTitle && !out.length) {
        skippedTitle = true;
        continue;
      }
      out.push({ kind: h[1]!.length <= 2 ? "h2" : "h3", text: h[2]! });
      continue;
    }
    const item = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/.exec(line);
    if (item) {
      flushPara();
      flushQuote();
      const ordered = /\d/.test(item[2]!);
      const now = list as { ordered: boolean; items: { text: string; deep: boolean }[] } | null;
      if (!now || (now.ordered !== ordered && !item[1])) {
        flushList();
        list = { ordered, items: [] };
      }
      list!.items.push({ text: item[3]!, deep: item[1]!.length >= 2 });
      continue;
    }
    const q = /^\s*>\s?(.*)$/.exec(line);
    if (q) {
      flushPara();
      flushList();
      quote.push(q[1]!);
      continue;
    }
    if (!line.trim()) {
      flush();
      continue;
    }
    // 箇条書きの続きの行（字下げした行）は、その項目に続ける
    const open = list as { items: { text: string }[] } | null;
    if (open && /^\s+\S/.test(line) && !para.length) {
      open.items[open.items.length - 1]!.text += ` ${line.trim()}`;
      continue;
    }
    flushList();
    flushQuote();
    para.push(line.trim());
  }
  flush();
  return out;
}
