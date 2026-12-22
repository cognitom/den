// 設定の画面（アカウント・保存とバックアップ・会議と共有のメモリ）の、DOM に触れない決めごと。den の答えを知っている形にそろえ、出す字を決める。
import { clockOf, daysAgo } from "./zoom.js";

const MIN = 60_000, H = 60 * MIN, D = 24 * H;

/* ---------- アカウント ---------- */

/** プロファイルが使っている Claude のアカウント（list_signins の account）。 */
export type Account = { email: string | null; org: string | null; team: boolean };
/** プロファイル 1 つ分（list_signins の profiles の 1 件）。logged_in・expires_at・account は、den が読めなければ null。 */
export type SigninProfile = { profile: string; repos: number; logged_in: boolean | null; expires_at: number | null; stage: "soon" | "expired" | null; account: Account | null };
/** アカウントごとの段。title は段の見出し（Team なら組織の名前、ほかはメールアドレス）、team は見出しの右端に「Team」を出すか。 */
export type AccountGroup = { key: string; title: string; team: boolean; profiles: SigninProfile[] };

/** list_signins の結果を、知っている形にそろえる。プロファイルのない行は捨てる。 */
export function signinsOf(p: { profiles?: unknown } | null | undefined): SigninProfile[] {
  const list = Array.isArray(p?.profiles) ? (p.profiles as Record<string, unknown>[]) : [];
  const str = (v: unknown) => (typeof v === "string" && v ? v : null);
  const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);
  return list.filter((r) => !!r && typeof r.profile === "string").map((r) => {
    const a = r.account as Record<string, unknown> | null | undefined;
    const account = a && (str(a.email) || str(a.org)) ? { email: str(a.email), org: str(a.org), team: a.team === true } : null;
    return {
      profile: r.profile as string,
      repos: num(r.repos) ?? 0,
      logged_in: typeof r.logged_in === "boolean" ? r.logged_in : null,
      expires_at: num(r.expires_at),
      stage: r.stage === "soon" || r.stage === "expired" ? r.stage : null,
      account,
    };
  });
}

/** プロファイルを、使っているアカウントごとの段にまとめる。段とその中のプロファイルは、den の返した順（既定のプロファイルが先）。アカウントの分からないプロファイルは 1 つの段にまとめる。 */
export function accountGroups(profiles: SigninProfile[]): AccountGroup[] {
  const groups = new Map<string, AccountGroup>();
  for (const p of profiles) {
    const a = p.account;
    const title = !a ? "アカウントが分かりません" : a.team ? (a.org ?? a.email!) : (a.email ?? a.org!);
    const key = !a ? "?" : `${a.team ? "team" : "user"}:${title}`;
    const g = groups.get(key) ?? { key, title, team: !!a?.team, profiles: [] };
    g.profiles.push(p);
    groups.set(key, g);
  }
  return [...groups.values()];
}

/** 期限の日付と、日付と時刻の字。「1/20」「1/20 09:00」。期限は 1 年より先にならないので、年は出さない（「サインイン」の画面と同じ）。 */
function limitDay(t: number): string {
  const d = new Date(t);
  return `${d.getMonth() + 1}/${d.getDate()}`;
}
function limitClock(t: number): string {
  const d = new Date(t);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${limitDay(t)} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** プロファイルの行の右の、サインインの期限の字。tone は色（muted はふだん、warn はもうすぐ切れる、crit は切れた）で、warn と crit には注意のアイコンを添える。 */
export function limitText(p: SigninProfile): { text: string; tone: "muted" | "warn" | "crit" } {
  if (p.logged_in === null) return { text: "分かりません", tone: "muted" };
  if (!p.logged_in) return { text: "サインインしていません", tone: "crit" };
  if (p.stage === "expired") return { text: "切れました", tone: "crit" };
  if (p.stage === "soon") return { text: p.expires_at !== null ? `${limitClock(p.expires_at)} に切れます` : "もうすぐ切れます", tone: "warn" };
  return { text: p.expires_at !== null ? `${limitDay(p.expires_at)} まで` : "サインインしています", tone: "muted" };
}

/* ---------- 保存とバックアップ ---------- */

/** つなぎ先（get_backup の remote）。GitHub なら repo は owner/repo、ほか（GitLab など）は null。 */
export type Remote = { name?: string; url: string; repo: string | null };
/** 送った様子（get_backup の push）。 */
export type Push = { state: string; pushed_at: number | null; error: string | null; retry_at: number | null };
/** get_backup の結果。 */
export type Canon = { dir: string | null; remote: Remote | null; sync: boolean | null; account: string | null; visibility: string | null; push: Push | null };

/** つなぐときに作るリポジトリの名前。gh のアカウントの下に作る。 */
export const DEFAULT_NAME = "den-config";

/** get_backup の結果を、知っている形にそろえる。 */
export function canonOf(p: Partial<Canon> | null | undefined): Canon {
  return { dir: p?.dir ?? null, remote: p?.remote ?? null, sync: p?.sync ?? null, account: p?.account ?? null, visibility: p?.visibility ?? null, push: p?.push ?? null };
}

/** GitHub にバックアップしているか（スイッチの ON）。つなぎ先があり、送るのを止めていないとき。 */
export const syncing = (c: Canon | null): boolean => !!c && !!c.remote && c.sync === true;
/** つなぎ先の名前。GitHub なら owner/repo、ほかは URL。 */
export const remoteName = (r: Remote): string => r.repo ?? r.url;

/** 打った GitHub のリポジトリを owner/repo にそろえる。 */
const normRepo = (v: string): string => {
  const rest = v.trim().replace(/^(?:(?:https?|ssh|git):\/\/)?(?:[^@/\s]+@)?(?:www\.)?github\.com[:/]/i, "");
  const parts = rest.split(/[?#]/)[0]!.split("/").filter(Boolean);
  return parts.length >= 2 ? `${parts[0]}/${parts[1]!.replace(/\.git$/i, "")}` : rest;
};
const GITHUB_NAME = /^[A-Za-z0-9-]+\/[A-Za-z0-9_.-]+$/;
/** 打った字を GitHub の owner/repo にする。GitHub の URL か、ホストの付かない owner/repo だけを受け、ほかは null。 */
export function githubRepo(v: string): string | null {
  const s = v.trim();
  const onGitHub = /^(?:(?:https?|ssh|git):\/\/)?(?:[^@/\s]+@)?(?:www\.)?github\.com[:/]/i.test(s);
  if (!onGitHub && (/[:@\s]/.test(s) || s.replace(/\/+$/, "").split("/").length !== 2)) return null;
  const repo = normRepo(s);
  return GITHUB_NAME.test(repo) ? repo : null;
}

/** バックアップ先のフィールドの値。打っていなければ（draft が null）、つなぎ先か `<gh のアカウント>/den-config`。 */
export function draftOf(c: Canon | null, draft: string | null): string {
  if (draft !== null) return draft;
  if (c?.remote) return remoteName(c.remote);
  return c?.account ? `${c.account}/${DEFAULT_NAME}` : "";
}

/** 打ったバックアップ先が今のつなぎ先と同じか。GitHub なら owner/repo を大文字と小文字を区別せずに、ほかは URL をそのまま比べる。 */
export function sameRemote(c: Canon | null, draft: string): boolean {
  const r = c?.remote;
  if (!r) return false;
  if (!r.repo) return draft.trim() === r.url;
  const repo = githubRepo(draft);
  return !!repo && repo.toLowerCase() === r.repo.toLowerCase();
}

/** 日と時刻。「今日 9:12」「昨日 9:12」「11/3 9:12」（年が違えば年も）。 */
function dayStamp(t: number): string {
  const d = new Date(t);
  const clock = clockOf(t) as string;
  const days = daysAgo(t) as number;
  if (days === 0) return `今日 ${clock}`;
  if (days === 1) return `昨日 ${clock}`;
  const date = `${d.getMonth() + 1}/${d.getDate()}`;
  return d.getFullYear() === new Date().getFullYear() ? `${date} ${clock}` : `${d.getFullYear()}/${date} ${clock}`;
}
/** 時刻 t がどれだけ前か。 */
function rel(t: number, now = Date.now()): string {
  const d = now - t;
  if (d < MIN) return "たった今";
  if (d < H) return `${Math.floor(d / MIN)}分前`;
  if (d < D) return `${Math.floor(d / H)}時間前`;
  return `${Math.floor(d / D)}日前`;
}
/** 最後に送れた時刻。1 日以内は「n分前」「n時間前」、それより前は「昨日 9:12」「11/18 22:40」。 */
export const sinceText = (t: number, now = Date.now()): string => (now - t < D ? rel(t, now) : dayStamp(t));
/** 送り直す時刻まで（切り上げ）。過ぎていれば（den が止まっていた）次の見回りで送り直す。 */
export function retryText(t: number, now = Date.now()): string {
  const m = Math.ceil((t - now) / MIN);
  if (!(m > 0)) return "次の見回りで送り直します";
  return m < 60 ? `${m} 分後に送り直します` : `${Math.ceil(m / 60)} 時間後に送り直します`;
}

/** 最後のバックアップの値。value は値、sub は値の下の小さな字、ok は送れている（✓ を添える）。 */
export function lastSync(push: Push | null, now = Date.now()): { value: string; sub?: string; ok?: boolean } {
  if (!push) return { value: "読めません" };
  const at = push.pushed_at;
  switch (push.state) {
    case "pushed":
      return { value: at ? sinceText(at, now) : "送れています", ok: true };
    case "pending":
      return { value: at ? sinceText(at, now) : "まだ送れていません", sub: `送れませんでした。${push.retry_at ? retryText(push.retry_at, now) : "後で送り直します"}` };
    case "unsent":
      return { value: at ? sinceText(at, now) : "まだ送っていません", sub: "送る予定あり" };
    // 止めていて送っていない分がある旨は、下の添え書き（「止めていた間の分もまとめて送ります」）で出す
    case "paused":
      return { value: at ? sinceText(at, now) : "まだ送っていません" };
    case "no_commits":
      return { value: "まだコミットがありません", sub: "次のコミットの後に送ります" };
    default:
      return { value: "読めません" };
  }
}

/** バックアップ先の下の添え書き（止めている間。ON にしたら何をするか）。 */
export function storeHint(c: Canon, draft: string): string {
  const remote = c.remote;
  if (!remote) return "ON にすると、このリポジトリへ送ります。なければ非公開で作ります。";
  if (!sameRemote(c, draft)) return `ON にすると、バックアップ先を ${githubRepo(draft) ?? (draft.trim() || "…")} に替えて送ります。なければ非公開で作ります。`;
  if (c.push?.state === "paused") return "ON にすると、このバックアップ先へ送ります。止めていた間の分もまとめて送ります。";
  return "ON にすると、このバックアップ先へ送ります。";
}

/* ---------- 会議と共有のメモリ ---------- */

/** 頻度。den の値と、ボタンの字。 */
export const FREQUENCIES = [["manual", "手動"], ["daily", "毎日"], ["weekly", "毎週"], ["monthly", "毎月"]] as const;
export type Frequency = (typeof FREQUENCIES)[number][0];
/** メモリの容量の上限（den の step_memory_capacity と同じ）。 */
export const CAPACITY_MAX = 999;

/** 会議の様子（get_meeting の結果をそろえたもの）。memory_capacity は、容量を持たない den（前のバージョン）なら null。 */
export type Meeting = {
  frequency: Frequency;
  last_at: number | null;
  next_at: number | null;
  running: { started_at: number } | null;
  last_result: { finished_at: number; added: number; restored: number; removed: number } | null;
  memory_capacity: number | null;
};

/** get_meeting（と、会議の様子を替えるツール）の結果を、知っている形にそろえる。 */
export function meetingOf(p: Record<string, unknown> | null | undefined): Meeting {
  const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);
  const r = p?.last_result as Record<string, unknown> | null | undefined;
  const run = p?.running as Record<string, unknown> | null | undefined;
  const count = (v: unknown) => num(v) ?? 0;
  return {
    frequency: FREQUENCIES.find(([k]) => k === p?.frequency)?.[0] ?? "manual",
    last_at: num(p?.last_at),
    next_at: num(p?.next_at),
    running: run && num(run.started_at) !== null ? { started_at: num(run.started_at)! } : null,
    last_result: r && num(r.finished_at) !== null ? { finished_at: num(r.finished_at)!, added: count(r.added), restored: count(r.restored), removed: count(r.removed) } : null,
    memory_capacity: num(p?.memory_capacity),
  };
}

/** 日時の字。「11/20 9:12」（年が違えば年も）。 */
export function dateTime(t: number): string {
  const d = new Date(t);
  const date = `${d.getMonth() + 1}/${d.getDate()}`;
  const clock = `${d.getHours()}:${String(d.getMinutes()).padStart(2, "0")}`;
  return d.getFullYear() === new Date().getFullYear() ? `${date} ${clock}` : `${d.getFullYear()}/${date} ${clock}`;
}
/** 日付の字。「11/20」（年が違えば年も）。 */
export function dateOnly(t: number): string {
  const d = new Date(t);
  const date = `${d.getMonth() + 1}/${d.getDate()}`;
  return d.getFullYear() === new Date().getFullYear() ? date : `${d.getFullYear()}/${date}`;
}
/** 会議が始まってからの時間。「3 分前から」「1 時間 5 分前から」。1 分たたなければ「始まったところ」。 */
export function sinceStart(t: number, now = Date.now()): string {
  const m = Math.floor((now - t) / MIN);
  if (m < 1) return "始まったところ";
  if (m < 60) return `${m} 分前から`;
  const h = Math.floor((now - t) / H);
  return m % 60 ? `${h} 時間 ${m % 60} 分前から` : `${h} 時間前から`;
}

/** 前回の行の値。会議の間は、前の会議の結果の日時（今の会議を前回と言わない）。 */
export function lastOf(m: Meeting): { value: string; sub?: string } {
  const r = m.last_result;
  const counts = r ? `足した ${r.added}・戻した ${r.restored}・消した ${r.removed}` : undefined;
  if (m.running) return r ? { value: dateTime(r.finished_at), sub: counts } : { value: "前の結果はありません" };
  if (m.last_at === null) return { value: "まだ開いていません" };
  // 結果のない会議（時間切れ、den の起動し直しで閉じた）なら、その旨を出す（前の会議の数を今の会議の数と言わない）
  return { value: dateTime(m.last_at), sub: r && r.finished_at >= m.last_at ? counts : "結果は残っていません" };
}

/** 次回の目安の字（頻度が手動でなく、会議の間でないとき）。 */
export const nextText = (m: Meeting, now = Date.now()): string => (m.next_at === null ? "—" : m.next_at <= now ? "まもなく" : `${dateOnly(m.next_at)} ごろ`);

/** 共有のメモリの項目と、den のルール（list_shared_memory の items・bundled）。key は開閉と本文を持つ鍵（den のルールは「rule:」を付ける）。 */
export type MemoryItem = {
  key: string;
  name: string;
  title?: string;
  description?: string;
  type?: string | null;
  created_at?: number;
  updated_at?: number;
  from?: { repo?: string; persona?: string } | null;
  core?: boolean;
  index_chars?: number;
};
/** den のルールの行の key の頭。同じ名前の共有のメモリの項目と分ける。 */
export const RULE_KEY = "rule:";
/** list_shared_memory の結果を、共有のメモリの項目と den のルールに分ける。名前のない項目は捨てる。 */
export function memoryOf(p: { items?: unknown; bundled?: unknown } | null | undefined): { items: MemoryItem[]; rules: MemoryItem[] } {
  const named = (list: unknown) => (Array.isArray(list) ? list.filter((i): i is Omit<MemoryItem, "key"> => !!i && typeof i === "object" && typeof i.name === "string") : []);
  return { items: named(p?.items).map((i) => ({ ...i, key: i.name })), rules: named(p?.bundled).map((r) => ({ ...r, key: `${RULE_KEY}${r.name}` })) };
}
/** 見出しの右端の、項目の MEMORY.md の行の合計の字数と、項目の数（den のルールは数えない）。 */
export function usageText(items: MemoryItem[]): string {
  const chars = items.reduce((sum, i) => sum + (typeof i.index_chars === "number" && Number.isFinite(i.index_chars) ? i.index_chars : 0), 0);
  return `${chars.toLocaleString("ja-JP")} 字 / ${items.length} 個`;
}
/** 種類（list_shared_memory の type）の字。知らない種類はそのまま出す。 */
const TYPE_LABEL: Record<string, string> = { feedback: "指摘", user: "利用者" };
export const typeText = (type: string | null | undefined): string | null => (type ? (TYPE_LABEL[type] ?? type) : null);

/**
 * メモリの本文の Markdown の段落。空の行で分け、段落の中の改行はそのまま（white-space: pre-line）。段落の中は字と太字（**…**）の並び。
 * ほかの記法（見出し、リスト、リンク）は字のまま出す。
 */
export function memoryParas(text: string | null | undefined): { bold: boolean; text: string }[][] {
  const paras = String(text ?? "").replace(/\r\n/g, "\n").trim().split(/\n{2,}/).filter((p) => p.trim());
  return paras.map((p) => p.split(/(\*\*[^*\n]+\*\*)/).filter((s) => s !== "").map((s) => (/^\*\*[^*\n]+\*\*$/.test(s) ? { bold: true, text: s.slice(2, -2) } : { bold: false, text: s })));
}
