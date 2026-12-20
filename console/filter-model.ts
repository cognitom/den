// フィルターの画面（FilterView.tsx）の、den の答えの読み分けと、画面に出す形の決め方。React を使わない（テストする所）。
// - カスタムフィルター: get_custom_filter の { text, toml, build } と、打ちかけから、保存できるか・外れた行・保存の段の文を決める
// - 標準フィルター: list_filters の entries を節・行・オーバーライドの行に分け、キーワードで絞る
// - ログフィルター: list_log_filter の tools を枠（ツール・スキル）と小見出し（Claude Code・MCP サーバー）に分け、キーワードで絞る

/** フィルターの画面。custom はカスタムフィルター、std は標準フィルター、log はログフィルター。 */
export type FilterPage = "custom" | "std" | "log";
export const isFilterPage = (v: unknown): v is FilterPage => v === "custom" || v === "std" || v === "log";

/* ---------- カスタムフィルター ---------- */

/** 作り直しの外れ（den の FilterMiss）。line は filter.md の行（1 から）、lines はその行から何行か。 */
export type FilterMiss = { line?: number | null; lines?: number | null; text: string };
/** 作り直しの様子（den の FilterBuild）。 */
export type FilterBuild = { state: "idle" | "stale" | "building" | "ok" | "failed"; started_at?: number | null; finished_at?: number | null; failures?: FilterMiss[]; error?: string | null };
/** カスタムフィルター（get_custom_filter・save_custom_filter の答え）。text は filter.md（なければ null）、toml は filter.toml があるか。 */
export type CustomFilter = { text: string | null; toml: boolean; build: FilterBuild };

/** 受けた filter.md の改行を \n にそろえる（CRLF のままだと、入力欄の値と比べて書き換えた扱いのままになる）。 */
const lf = (text: unknown) => (typeof text === "string" ? text.replace(/\r\n/g, "\n") : null);

/** get_custom_filter・save_custom_filter の答えを読む。build がなければ fallback（読んだときは idle、保存したときは building）。 */
export function readCustom(p: unknown, fallback: FilterBuild): CustomFilter {
  const o = (p && typeof p === "object" ? p : {}) as { text?: unknown; toml?: unknown; build?: unknown };
  const build = o.build && typeof o.build === "object" ? (o.build as FilterBuild) : fallback;
  return { text: lf(o.text), toml: !!o.toml, build };
}
export const IDLE: FilterBuild = { state: "idle", started_at: null, finished_at: null, failures: [], error: null };

/** 入力欄の今の内容。draft は打ちかけ（null なら保存した内容）。 */
export const draftOf = (d: CustomFilter | null, draft: string | null): string => (draft !== null ? draft : (d?.text ?? ""));
/** 保存した内容から書き換えたか。 */
export const isDirty = (d: CustomFilter | null, draft: string | null): boolean => !!d && draft !== null && draft !== (d.text ?? "");
/** 起動し直した den が、filter.md を filter.toml より新しいまま作り直していないか（保存し直せば作り直す）。 */
export const isStale = (d: CustomFilter | null): boolean => d?.build.state === "stale";
/** filter.md がなく filter.toml だけがあるか（保存を断る）。 */
export const isTomlOnly = (d: CustomFilter | null): boolean => !!d && d.text === null && d.toml;
export const isBuilding = (d: CustomFilter | null): boolean => d?.build.state === "building";
/** 外れでなく作り直せずに終わった（claude -p の時間切れなど）か。書き換えなくても保存し直せる。 */
export const isUnbuilt = (d: CustomFilter | null): boolean => !!d && d.build.state === "failed" && !!d.build.error && !(d.build.failures ?? []).length;
/** 保存を押せるか。 */
export const canSave = (d: CustomFilter | null, draft: string | null, saving: boolean): boolean =>
  (isDirty(d, draft) || isStale(d) || isUnbuilt(d)) && !saving && !isBuilding(d) && !isTomlOnly(d);

/** 外れた行（例の一覧の行番号）。作り直して外れ、入力欄が保存した内容のままのときだけ（書き換えたら、外れた例と行がずれる）。 */
export function badLines(d: CustomFilter | null, draft: string | null): Set<number> {
  const bad = new Set<number>();
  if (!d || d.build.state !== "failed" || isDirty(d, draft)) return bad;
  for (const f of d.build.failures ?? []) {
    if (!f.line) continue;
    for (let i = 0; i < Math.max(1, f.lines || 1); i++) bad.add(f.line + i);
  }
  return bad;
}

const MIN = 60_000;
/** 作り直している間の文。経った分（切り捨て）と、かかる長さの目安（上限の分は言い切らない）。 */
export function buildingText(b: FilterBuild, now = Date.now()): string {
  const m = b.started_at ? Math.floor((now - b.started_at) / MIN) : 0;
  return `作り直しています（${m < 1 ? "1 分たらず" : `${m} 分`}。数十分かかることがあります）。終わるまでは前のフィルターで検出します`;
}

/**
 * 保存の段の上の文の種類。saveErr（保存を断られた）・tomlOnly・saving（保存している）・building・unbuilt（作り直せなかった）・miss（外れ）・stale・done（作り直した）。なければ null。
 */
export type BarMessage =
  | { kind: "saveErr"; text: string }
  | { kind: "tomlOnly" }
  | { kind: "saving" }
  | { kind: "building"; text: string }
  | { kind: "unbuilt"; text: string }
  | { kind: "miss"; failures: FilterMiss[]; jump: boolean }
  | { kind: "stale" }
  | { kind: "done" };

/** 保存の段の上に出す文を決める。 */
export function barMessage(d: CustomFilter, draft: string | null, saving: boolean, saveErr: string, now = Date.now()): BarMessage | null {
  if (saveErr) return { kind: "saveErr", text: saveErr };
  if (isTomlOnly(d)) return { kind: "tomlOnly" };
  if (saving) return { kind: "saving" };
  const b = d.build;
  if (b.state === "building") return { kind: "building", text: buildingText(b, now) };
  if (b.state === "failed") {
    const failures = b.failures ?? [];
    if (!failures.length) return { kind: "unbuilt", text: `${b.error || "作り直せませんでした"}。前のフィルターのままです。保存すると作り直します` };
    return { kind: "miss", failures, jump: !isDirty(d, draft) };
  }
  if (b.state === "stale") return { kind: "stale" };
  if (b.state === "ok" && !isDirty(d, draft)) return { kind: "done" };
  return null;
}

/** 入力欄の文の、行 n（1 から）の頭の位置。 */
export function lineStart(text: string, n: number): number {
  const lines = text.split("\n");
  return lines.slice(0, Math.max(0, Math.min(n, lines.length) - 1)).reduce((sum, l) => sum + l.length + 1, 0);
}

/* ---------- キーワード ---------- */

/**
 * キーワードを探す正規表現。大文字と小文字を区別せず（i と u）、元の字のまま探す（小文字にすると長さが変わる字があっても、マークの位置がずれない）。
 * 「:docker」のように :id のマークを付けて探しても当たるよう、頭の : は外す。キーワードが空なら null。
 */
export function finder(query: string): RegExp | null {
  const q = query.trim().replace(/^:+/, "");
  return q ? new RegExp(q.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "giu") : null;
}
/** 字が当たるか。 */
export const hits = (re: RegExp, text: string): boolean => {
  re.lastIndex = 0;
  return re.test(text);
};
/** 字をキーワードの当たりで分けたもの。mark が当たった所。 */
export type Piece = { text: string; mark: boolean };
/** 字をキーワード（finder の正規表現）の当たりで分ける。re が null なら 1 つ。 */
export function marked(text: string, re: RegExp | null): Piece[] {
  if (!re) return [{ text, mark: false }];
  re.lastIndex = 0;
  const out: Piece[] = [];
  let at = 0;
  for (const m of text.matchAll(re)) {
    if (m.index > at) out.push({ text: text.slice(at, m.index), mark: false });
    out.push({ text: m[0], mark: true });
    at = m.index + m[0].length;
  }
  if (at < text.length || !out.length) out.push({ text: text.slice(at), mark: false });
  return out;
}

/* ---------- 標準フィルター ---------- */

export type FilterCommand = { command: string; output?: string | null };
export type FilterNegative = { reason: string; commands?: { command: string }[] };
/** 標準フィルターの例（list_filters の entries）。extends はオーバーライドの親の :id。 */
export type FilterEntry = { id: string; extends?: string | null; heading: string; section?: string; commands: FilterCommand[]; negatives?: FilterNegative[] };
/** list_filters の答え。off は OFF の :id、offError は command.switch を読めなかった理由。 */
export type StdFilters = { entries: FilterEntry[]; off: string[]; offError: string | null };

export function readStd(p: unknown): StdFilters {
  const o = (p && typeof p === "object" ? p : {}) as { entries?: unknown; off?: unknown; off_error?: unknown };
  return { entries: Array.isArray(o.entries) ? (o.entries as FilterEntry[]) : [], off: Array.isArray(o.off) ? (o.off as string[]) : [], offError: typeof o.off_error === "string" ? o.off_error : null };
}

/** 1 行（:id ごと）。key は行の鍵、title は見出しの文（バリアントのうちで一番短いもの）、exts はオーバーライドの行。 */
export type StdRow = { id: string; parent: string | null; entries: FilterEntry[]; exts: StdRow[]; key: string; title: string };
export type StdSection = { name: string; rows: StdRow[] };

/**
 * 標準フィルターの例の一覧を、節・行・オーバーライドの行に分ける。
 * 同じ名前の節は 1 つにまとめる。行は `###` の `:id` ごとで、オーバーライド（`####`）は親の行の下に、その `:id` ごとに 1 行。
 * 同じ `:id` のオーバーライドが 2 つの親の下にあれば、両方に出す（スイッチは :id で連動する）。
 */
export function groupFilters(entries: FilterEntry[]): StdSection[] {
  type Draft = Omit<StdRow, "key" | "title" | "exts"> & { exts: Draft[]; key?: string; title?: string };
  const sections: { name: string; rows: Draft[] }[] = [];
  const sectionOf = (name: string) => {
    let s = sections.find((x) => x.name === name);
    if (!s) sections.push((s = { name, rows: [] }));
    return s;
  };
  const rowOf = (list: Draft[], id: string, parent: string | null) => {
    let r = list.find((x) => x.id === id);
    if (!r) list.push((r = { id, parent, entries: [], exts: [] }));
    return r;
  };
  // オーバーライドの親は、節によらず全体の ### の id から引く（親が別の節にあっても、後に出てきても、空の親の行を作らない）。
  // 節の順は、例の一覧に出てきた順のまま
  const isBase = (e: FilterEntry) => e.extends === null || e.extends === undefined;
  for (const e of entries) sectionOf(e.section || "");
  const bases = new Map<string, Draft>();
  for (const e of entries.filter(isBase)) {
    const r = rowOf(sectionOf(e.section || "").rows, e.id, null);
    r.entries.push(e);
    bases.set(e.id, r);
  }
  for (const e of entries.filter((x) => !isBase(x))) {
    const parent = bases.get(e.extends!) ?? rowOf(sectionOf(e.section || "").rows, e.extends!, null);
    rowOf(parent.exts, e.id, e.extends!).entries.push(e);
  }
  const finish = (r: Draft, si: number) => {
    r.key = `${si}/${r.parent ?? ""}/${r.id}`;
    r.title = r.entries.reduce<string | null>((a, e) => (a === null || e.heading.length < a.length ? e.heading : a), null) ?? `:${r.id}`;
    for (const x of r.exts) finish(x, si);
  };
  sections.forEach((s, si) => s.rows.forEach((r) => finish(r, si)));
  return sections as StdSection[];
}

/**
 * 行がキーワードに当たるか。文・:id・コマンドから探す。当たらなければ null。
 * 行の見出しの文（一番短いもの）でないバリアントで当たったら、その見出しを heading に、コマンドで当たったら、その行（1 行）を line に返す。
 */
export function hitOf(row: StdRow, re: RegExp): { heading: string | null; line: string | null } | null {
  const inTitle = hits(re, row.title);
  const other = inTitle ? undefined : row.entries.find((e) => hits(re, e.heading));
  const heading = other ? other.heading : null;
  const inText = inTitle || heading !== null;
  const inId = hits(re, row.id);
  let line: string | null = null;
  for (const e of row.entries) {
    for (const c of e.commands ?? []) {
      const found = c.command.split("\n").find((l) => hits(re, l));
      if (found !== undefined) {
        line = found.trim();
        break;
      }
    }
    if (line !== null) break;
  }
  return inText || inId || line !== null ? { heading, line } : null;
}

/** 一覧に出す 1 行。hit は当たり（キーワードがなければ空）、parentOff は親が OFF か、near はオーバーライドだけが当たったときに添える親の行（薄く出し、件数に数えない）。 */
export type StdLine = { row: StdRow; hit: { heading: string | null; line: string | null }; parentOff: boolean; near: boolean };

/** キーワード re で絞った一覧。節ごとの行と、当たった数。 */
export function stdList(sections: StdSection[], off: string[], re: RegExp | null): { sections: { name: string; lines: StdLine[] }[]; count: number } {
  const offSet = new Set(off);
  const none = { heading: null, line: null };
  const out: { name: string; lines: StdLine[] }[] = [];
  let count = 0;
  for (const s of sections) {
    const lines: StdLine[] = [];
    for (const r of s.rows) {
      const hit = re ? hitOf(r, re) : none;
      const exts = r.exts.map((x) => [x, re ? hitOf(x, re) : none] as const).filter(([, h]) => h);
      if (hit) {
        lines.push({ row: r, hit, parentOff: false, near: false });
        count++;
      } else if (exts.length) lines.push({ row: r, hit: none, parentOff: false, near: true });
      for (const [x, h] of exts) {
        lines.push({ row: x, hit: h!, parentOff: offSet.has(r.id), near: false });
        count++;
      }
    }
    if (lines.length) out.push({ name: s.name, lines });
  }
  return { sections: out, count };
}

/* ---------- ログフィルター ---------- */

/** ログフィルターの 1 行（list_log_filter の tools）。choice は log.switch に書いた値（なければ既定）、shown は記録に出すか、toggleable は替えられるか。 */
export type LogTool = { name: string; kind?: string; server?: string | null; default?: "on" | "off"; choice?: "on" | "off" | null; shown?: boolean; example?: string | null; toggleable?: boolean };
/** list_log_filter の答え。learnedAt は覚え終える時刻、learning は覚えている間か。 */
export type LogFilter = { tools: LogTool[]; learnedAt: number | null; learning: boolean };

export function readLog(p: unknown): LogFilter {
  const o = (p && typeof p === "object" ? p : {}) as { tools?: unknown; learned_at?: unknown; learning?: unknown };
  const tools = (Array.isArray(o.tools) ? o.tools : []).filter((r): r is LogTool => !!r && typeof (r as LogTool).name === "string");
  return { tools, learnedAt: typeof o.learned_at === "number" ? o.learned_at : null, learning: o.learning === true };
}

/** 行の、画面に出す名前。MCP のツールはツールの部分（MCP サーバーは小見出しに出す）。 */
export function logName(row: LogTool): string {
  const prefix = row.kind === "mcp" && row.server ? `mcp__${row.server}__` : "";
  return prefix && row.name.startsWith(prefix) ? row.name.slice(prefix.length) : row.name;
}

/** 名前の順（大文字と小文字を区別しない。同じなら元の字の順）。 */
const byName = (a: string, b: string) => {
  const x = a.toLowerCase(), y = b.toLowerCase();
  return x < y ? -1 : x > y ? 1 : a < b ? -1 : a > b ? 1 : 0;
};

export type LogGroup = { name: string | null; rows: LogTool[] };
export type LogSection = { name: string; groups: LogGroup[] };

/**
 * ログフィルターの一覧を、枠（ツール・スキル）と小見出し（Claude Code・MCP サーバー）に分ける。
 * 枠は「ツール」「スキル」の順。ツールの小見出しは「Claude Code」、MCP サーバーの名前の順。行はそれぞれ名前の順。
 */
export function groupLogFilter(tools: LogTool[]): LogSection[] {
  const claude: LogTool[] = [], servers = new Map<string, LogTool[]>(), skills: LogTool[] = [];
  for (const row of tools) {
    if (row.kind === "skill") skills.push(row);
    else if (row.kind === "mcp") {
      const server = row.server || "";
      if (!servers.has(server)) servers.set(server, []);
      servers.get(server)!.push(row);
    } else claude.push(row);
  }
  const sorted = (rows: LogTool[]) => [...rows].sort((a, b) => byName(logName(a), logName(b)));
  const toolGroups: LogGroup[] = [];
  if (claude.length) toolGroups.push({ name: "Claude Code", rows: sorted(claude) });
  for (const server of [...servers.keys()].sort(byName)) toolGroups.push({ name: server, rows: sorted(servers.get(server)!) });
  const out: LogSection[] = [];
  if (toolGroups.length) out.push({ name: "ツール", groups: toolGroups });
  if (skills.length) out.push({ name: "スキル", groups: [{ name: null, rows: sorted(skills) }] });
  return out;
}

/** 行の 2 行目に出す記録の文の例。Bash は「コマンドフィルターで決める」、名前だけのものは出さない（空）。 */
export const exampleOf = (r: LogTool): string => (r.name === "Bash" ? "コマンドフィルターで決める" : r.example && r.example !== r.name ? r.example : "");
/** 行がキーワードに当たるか。行に出ている字（出す名前と出している文の例）だけから探す。 */
const logHit = (row: LogTool, re: RegExp) => hits(re, logName(row)) || (!!exampleOf(row) && hits(re, exampleOf(row)));

/** キーワード re で絞った一覧と、当たった数。小見出しに当たったら、その下の行をすべて出す。 */
export function logList(sections: LogSection[], re: RegExp | null): { sections: LogSection[]; count: number } {
  const out: LogSection[] = [];
  let count = 0;
  for (const s of sections) {
    const groups: LogGroup[] = [];
    for (const g of s.groups) {
      const inSub = !!re && g.name !== null && hits(re, g.name);
      const rows = re && !inSub ? g.rows.filter((r) => logHit(r, re)) : g.rows;
      if (!rows.length) continue;
      count += rows.length;
      groups.push({ name: g.name, rows });
    }
    if (groups.length) out.push({ name: s.name, groups });
  }
  return { sections: out, count };
}

/** 行の形。fixed は替えられない（ON のまま押せない）、on は記録に出すか、custom は既定と違うか（「既定に戻す」を出す）。 */
export function logRowState(r: LogTool): { fixed: boolean; on: boolean; custom: boolean } {
  const fixed = r.toggleable === false;
  return { fixed, on: fixed ? true : !!r.shown, custom: !fixed && (r.choice === "on" || r.choice === "off") && r.choice !== r.default };
}

/** set_log_filter の答えを行に当てる。choice は送った値（default は既定に戻す）。 */
export function applyLogChoice(d: LogFilter, name: string, sent: "on" | "off" | "default", got: unknown): LogFilter {
  const p = (got && typeof got === "object" ? got : {}) as { choice?: unknown };
  const next = p.choice === "on" || p.choice === "off" ? p.choice : sent === "default" ? null : sent;
  return { ...d, tools: d.tools.map((r) => (r.name === name ? { ...r, choice: next, shown: (next ?? r.default) === "on" } : r)) };
}

const H = 60 * MIN;
/** 覚え終えるまでの時間（時間。切り上げ、1 から）。覚え終える時刻が分からなければ null。 */
export function hoursLeft(learnedAt: number | null, now = Date.now()): number | null {
  if (typeof learnedAt !== "number") return null;
  return Math.max(1, Math.ceil((learnedAt - now) / H));
}
