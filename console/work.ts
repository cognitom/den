// リポジトリの画面のイシューの一覧の中身。issue と PR をまとまりに分け（sortWork）、行に添えるマージ権の持ち主と最後の記録を決める。
// 押した値（「要検討」「受け入れる」「キュー」の、list_work に届く前の値）はイシューの画面で持つので、ここでは list_work の値だけを見る。
import { ownPairs } from "./pair.js";
import { LIAISON_NAME, isLiaison } from "./timeline.js";
import type { Blocker, ClosedItem, IssueEvent, Merge, Persona, PersonaRef, Work, WorkIssue, WorkPull, WorkingItem } from "./den.ts";

const arr = <T,>(v: T[] | null | undefined): T[] => (Array.isArray(v) ? v : []);
const newer = (a: WorkIssue, b: WorkIssue) => (b.updated_at ?? 0) - (a.updated_at ?? 0);

/** issue の受け持ちの人格（なければ null）。 */
export const ownerOf = (i: WorkIssue): PersonaRef | null => (i.owner && typeof i.owner.id === "string" && i.owner.id ? i.owner : null);

/**
 * 「#53 待ち」のバッジに並べる、止めている issue のうち open なものの番号（#1397）。同じリポジトリ（full は owner/name）なら「#53」、ほかは「owner/name#53」。
 * すべて閉じたか、止めている issue がなければ空（バッジを出さない）。
 */
export function waitingOn(blockers: Blocker[] | null | undefined, full: string | null | undefined): string[] {
  const here = String(full ?? "").toLowerCase();
  return (Array.isArray(blockers) ? blockers : [])
    .filter((b) => b && b.state === "open" && Number.isInteger(b.number))
    .map((b) => (!b.repo || String(b.repo).toLowerCase() === here ? `#${b.number}` : `${b.repo}#${b.number}`));
}
/** 受け持ちの並びの中の位置。なければ末尾。 */
const positionOf = (i: WorkIssue) => (Number.isSafeInteger(i.position) ? (i.position as number) : Infinity);

/** リポジトリ repo の人格。メインを先に、ほかは最近動いた順。 */
export const membersOf = (personas: Persona[], repo: string) =>
  personas.filter((p) => p.repo === repo).sort((a, b) => (a.role ? 1 : 0) - (b.role ? 1 : 0) || (b.last_active ?? 0) - (a.last_active ?? 0));

/** 直近の閉じた PR。閉じた時刻の新しい順。開き直した PR（open な PR にもあるもの）は外す。 */
export function closedPulls(work: Work | null | undefined): WorkPull[] {
  const open = new Set(arr(work?.pulls).map((pr) => pr.number));
  return arr(work?.closed_pulls)
    .filter((pr) => !!pr && Number.isSafeInteger(pr.number) && (pr.state === "merged" || pr.state === "closed") && Number.isFinite(pr.closed_at) && !open.has(pr.number))
    .sort((a, b) => (b.closed_at ?? 0) - (a.closed_at ?? 0) || b.number - a.number);
}

/** den の merge を知っている形にそろえる。 */
export function normMerge(m: Partial<Merge> | null | undefined): Required<Merge> {
  const mode = m?.mode === "issues" || m?.mode === "all" ? m.mode : "none";
  const issues = mode === "issues" ? [...new Set(arr(m?.issues).filter((n) => Number.isSafeInteger(n) && n > 0))].sort((a, b) => a - b) : [];
  return { mode, issues, rev: Number.isFinite(m?.rev) ? (m!.rev as number) : 0 };
}

/** マージ権の持ち主。mine は表示中のリポジトリのメインが「イシュー」で持つか、others はほかの人格のうち「イシュー」で持つ人格。 */
export type Holder = { mine: boolean; others: Persona[] };
const NO_HOLDER: Holder = { mine: false, others: [] };

/** issue の番号から、その issue のマージ権の持ち主を引く。「すべて」の人格は数えない。merges は手元で替えた途中の値（人格の id ごと）。 */
export function mergeHolders(members: Persona[], main: Persona, merges: Record<string, Merge> = {}): Map<number, Holder> {
  const map = new Map<number, Holder>();
  const at = (n: number) => map.get(n) ?? map.set(n, { mine: false, others: [] }).get(n)!;
  const rest = members.filter((x) => x.id !== main.id).sort((a, b) => (a.role ? 1 : 0) - (b.role ? 1 : 0) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  for (const q of [main, ...rest]) {
    const m = normMerge(merges[q.id] ?? q.merge);
    if (m.mode !== "issues") continue;
    for (const n of m.issues) {
      if (q.id === main.id) at(n).mine = true;
      else at(n).others.push(q);
    }
  }
  return map;
}
export const holderAt = (map: Map<number, Holder>, n: number): Holder => map.get(n) ?? NO_HOLDER;

/** ほかの人格のキュー。name は人格の一覧で引けたときの名前（引けなければ受け持ちの名前か id）。persona は引けた人格。 */
export type Queue = { id: string; persona: Persona | null; name: string; items: WorkIssue[] };

/** 一覧のまとまり。 */
export type WorkGroups = {
  /** 表示中のリポジトリのメイン（人格の一覧にいなければ null）。 */
  main: Persona | null;
  holders: Map<number, Holder>;
  /** メインと、ほかの人格のキュー（人格の一覧の並び。引けない人格は後ろに id の順）。 */
  queues: Queue[];
  /** イシュー。 */
  now: WorkIssue[];
  /** 要検討。 */
  waiting: WorkIssue[];
  /** 外から。 */
  outside: WorkIssue[];
  /** イシューなし PR（キューになく、どの open な issue も閉じない PR）。 */
  loose: WorkPull[];
  /** キューに入った PR。 */
  pulled: Set<WorkIssue>;
  /** issue の番号ごとの、それを閉じる open な PR の番号（小さい順）。 */
  closers: Map<number, number[]>;
  /** オールグリーンの open な PR の番号。 */
  greens: Set<number>;
  /** 一覧のリポジトリ（owner/name の小文字。分からなければ空）。 */
  full: string;
};

/**
 * issue と PR をまとまりに分ける。「外から」「要検討」を先に見て、残りのうち受け持ちのあるものをその人格のキューに、ないものを「イシュー」にする。
 * キューは並びの順、ほかは更新の新しい順。受け持ちのある PR もキューに issue と並べる。
 */
export function sortWork(work: Work, personas: Persona[], repo: string, merges: Record<string, Merge> = {}): WorkGroups {
  const issues = arr(work.issues).slice().sort(newer);
  const pulls = arr(work.pulls).slice().sort(newer);
  const full = String(work.repo_full || "").toLowerCase();
  const sameRepo = (c: { repo?: string }) => !c.repo || String(c.repo).toLowerCase() === full;
  const members = membersOf(personas, repo);
  const main = members.find((p) => !p.role) ?? null;
  const now: WorkIssue[] = [], waiting: WorkIssue[] = [], outside: WorkIssue[] = [];
  const owned = new Map<string, { owner: PersonaRef; items: WorkIssue[] }>();
  const own = (o: PersonaRef, i: WorkIssue) => (owned.get(o.id) ?? owned.set(o.id, { owner: o, items: [] }).get(o.id)!).items.push(i);
  for (const i of issues) {
    if (i.external === true) outside.push(i);
    else if (i.later === true) waiting.push(i);
    else {
      const o = ownerOf(i);
      if (o) own(o, i);
      else now.push(i);
    }
  }
  const pulled = new Set<WorkIssue>();
  for (const pr of pulls) {
    const o = ownerOf(pr);
    if (!o) continue;
    pulled.add(pr);
    own(o, pr);
  }
  for (const q of owned.values()) q.items.sort((a, b) => positionOf(a) - positionOf(b));
  const order = members.map((x) => x.id);
  const rank = (id: string) => (main && id === main.id ? -1 : order.includes(id) ? order.indexOf(id) : order.length);
  const queues = [...owned.keys()]
    .sort((a, b) => rank(a) - rank(b) || (a < b ? -1 : a > b ? 1 : 0))
    .map((id) => {
      const { owner, items } = owned.get(id)!;
      const persona = personas.find((p) => p.id === id) ?? null;
      return { id, persona, name: persona ? persona.role || "メイン" : owner.name || id, items };
    });
  const open = new Set(issues.map((i) => i.number));
  const loose = pulls.filter((pr) => !pulled.has(pr) && !arr(pr.closes).some((c) => c && open.has(c.number) && sameRepo(c)));
  const closers = new Map<number, number[]>();
  for (const pr of pulls) {
    for (const c of arr(pr.closes)) {
      if (!c || !open.has(c.number) || !sameRepo(c)) continue;
      const ns = closers.get(c.number) ?? closers.set(c.number, []).get(c.number)!;
      if (!ns.includes(pr.number)) ns.push(pr.number);
    }
  }
  for (const ns of closers.values()) ns.sort((a, b) => a - b);
  const greens = new Set(pulls.filter((pr) => pr.all_green === true).map((pr) => pr.number));
  const holders = main ? mergeHolders(members, main, merges) : new Map<number, Holder>();
  return { main, holders, queues, now, waiting, outside, loose, pulled, closers, greens, full };
}

/** 押せる行の項目を上から順に。シートを開いていれば「外から」、マージ権を設定している間はキューの行だけ。 */
export function pressableRows(g: WorkGroups, { ext = false, mergeEdit = false } = {}): WorkIssue[] {
  if (ext) return g.outside;
  const queued = g.queues.flatMap((q) => q.items);
  return mergeEdit ? queued : [...queued, ...g.now, ...g.waiting, ...g.loose];
}

const MIN = 60_000, H = 60 * MIN, D = 24 * H;
/** issue と PR の時刻。「前」を付けない。 */
export function ago(t: number, now = Date.now()): string {
  const d = now - t;
  if (d < MIN) return "今";
  if (d < H) return `${Math.floor(d / MIN)}分`;
  if (d < D) return `${Math.floor(d / H)}時間`;
  return `${Math.floor(d / D)}日`;
}

const dayKey = (t: number) => new Date(t).setHours(0, 0, 0, 0);
/** 日付の小見出し。今日は「今日」、昨日は「昨日」、今年は「11 月 8 日」、それより前は年も付ける（zoom.js の dayLabel）。 */
export function dayLabel(t: number, now = Date.now()): string {
  const days = Math.round((dayKey(now) - dayKey(t)) / D);
  if (days === 0) return "今日";
  if (days === 1) return "昨日";
  const d = new Date(t);
  const md = `${d.getMonth() + 1} 月 ${d.getDate()} 日`;
  return d.getFullYear() === new Date(now).getFullYear() ? md : `${d.getFullYear()} 年 ${md}`;
}

/** 「完了」の行の 2 行目の、オーナーの名前。このリポジトリの人格は「メイン」か担当の名前、もう一覧にいない人格は id から出す。 */
export function closedOwner(owner: PersonaRef | null, personas: Persona[], repo: string): string {
  if (!owner) return "";
  const q = personas.find((p) => p.id === owner.id);
  if (q) return q.repo === repo ? q.role || "メイン" : q.role ? `${q.display_name}/${q.role}` : q.display_name;
  const [r, role] = owner.id.split("--");
  return r === repo ? role || "メイン" : owner.name || owner.id.replace("--", "/");
}
/** 探す字と行の字をそろえる（全角と半角、大文字と小文字を区別しない）。 */
const fold = (s: string) => s.normalize("NFKC").toLowerCase();
/**
 * 「完了」の一覧を、探す字で絞る。見るのは行に出ている字（「#番号 件名」、オーナーの名前、「PR #番号」）。
 * 空白で区切った語は、すべてに当たる行だけを残す。番号の形の語（「49」「#49」）は、issue か PR の番号と同じ行に当てる（「#4」で #49 を残さない。「#」のない数字は、件名の中の数字の並びとも完全一致で当てる）。
 * ほかの語は、行の字に含まれれば当たる。字が空なら絞らない。
 */
export function findClosed(items: ClosedItem[], find: string, personas: Persona[], repo: string): ClosedItem[] {
  const words = fold(find).split(/\s+/).filter(Boolean);
  if (!words.length) return items;
  return items.filter((i) => {
    const text = fold([`#${i.number} ${i.title}`, closedOwner(i.owner, personas, repo), ...i.pulls.map((pr) => `PR #${pr.number}`)].join("\n"));
    const numbers = [i.number, ...i.pulls.map((pr) => pr.number)];
    // 「#」のない数字は、件名の中の数字の並び（「2027 年分」の 2027）とも、完全一致で当てる（「94」で「1994 年」を残さない）
    const inTitle: string[] = fold(i.title).match(/\d+/g) ?? [];
    const hit = (w: string) => (/^#?\d+$/.test(w) ? numbers.includes(Number(w.replace("#", ""))) || (!w.startsWith("#") && inTitle.includes(w)) : text.includes(w));
    return words.every(hit);
  });
}
/** 「完了」の行の種類。 */
export const closedKind = (i: ClosedItem): "solved" | "skipped" | "merged" | "closed" =>
  i.kind === "pull" ? (i.pull_state === "closed" ? "closed" : "merged") : i.state_reason === "not_planned" ? "skipped" : "solved";

/** 行に添える最後の記録。who は話した人格の id（リポジトリの記録は null で、家のアイコン）。bad は失敗したか止められた記録。 */
export type LastRecord = { who: string | null; text: string; at: number; bad: boolean };

/**
 * 対応中の issue（か PR）n の最後の記録。結んだ記録・答えを待つ質問・レビューの回のうち一番新しいもの。まだ読めていないか、なければ null。
 * 受けたメッセージは相手が話した人。リポジトリと全体の記録は、話した人を null にする。
 */
export function lastRecord(items: WorkingItem[] | undefined, repo: string, n: number): LastRecord | null {
  const i = items?.find((x) => x.repo === repo && x.issue === n && x.closed_at == null);
  if (!i) return null;
  const head = (e: IssueEvent): LastRecord => {
    const text = typeof e.digest === "string" ? e.digest : (e.text ?? "");
    const bad = e.failed === 1 || e.kind === "blocked";
    // 連絡係から届いたメッセージは、受け手の人格の絵文字と「🦜 連絡係から」
    if (isLiaison(e)) return { who: e.persona, text: `${LIAISON_NAME}から ${text}`, at: e.at, bad };
    const shared = e.scope === "repo" || e.scope === "den";
    const who = e.kind === "talk" && e.direction === "received" ? (e.peer ?? null) : shared ? null : e.persona;
    return { who, text, at: e.at, bad };
  };
  // 指摘を記録した道具の記録（失敗したもの・止められたものは残す）と、自分の操作と組になる見回りの記録を除く
  const events = arr(i.events);
  const pairs = ownPairs(events);
  const recorded = (e: IssueEvent) => RECORD_FINDINGS.test(e.tool ?? "") && !e.failed && e.kind !== "blocked";
  const all: LastRecord[] = [
    ...events.filter((e) => !recorded(e) && !pairs.has(e.seq)).map(head),
    ...arr(i.questions).map((q) => ({ who: q.persona, text: q.text, at: q.asked_at, bad: false })),
    ...arr(i.findings)
      .filter((r) => r && Number.isSafeInteger(r.round) && Number.isFinite(r.at))
      .map((r) => ({ who: i.owner?.id ?? null, text: `レビュー · ${Number.isSafeInteger(r.pr) ? `PR #${r.pr} の ` : ""}${r.round} 回目 · ${arr(r.findings).length ? `${r.findings.length} 件` : "指摘なし"}`, at: r.at, bad: false })),
  ];
  return all.sort((a, b) => b.at - a.at)[0] ?? null;
}

/** 指摘を記録する道具（den の record_findings）。 */
export const RECORD_FINDINGS = /^mcp__.*den__record_findings$/;
