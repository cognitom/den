// ホームの並べ方と名前の引き方。DOM と React に触れない関数（bun test で確かめる）。
// 並びの組み立ては timeline.js の buildTimeline・withLines。
import { peerLabel } from "./apply.js";
import { ownPairs } from "./pair.js";
import { buildTimeline, isShared, refParts, urlRef } from "./timeline.js";
import { clockOf, daysAgo } from "./zoom.js";
import { urlOf } from "./address.ts";
import { RECORD_FINDINGS, normMerge } from "./work.ts";
import { type FullQuestion, type Merge, type Persona, type Rec, type WorkingIssue, SUPPORT_REPO } from "./den.ts";
/** 記録のタグ（icons.tsx の Tag と同じ。ここは JSX を読まない型の確かめ（ルートの tsc）からも読むので、icons.tsx を読まずに書く）。 */
export type Tag = "den" | "github" | "talk" | "claude" | "docker" | "shell" | "web" | "tool" | "important" | "alert" | "danger";

/** 記録のタグの決まった順。絞り込みのメニューとタグのアイコンはこの順。 */
export const TAG_ORDER: Tag[] = ["important", "alert", "danger", "den", "github", "web", "tool", "talk", "claude", "docker", "shell"];
/** 記録のタグのうち、知っているものを決まった順に並べる。 */
export const knownTags = (e: { tags?: unknown }): Tag[] => (Array.isArray(e.tags) ? TAG_ORDER.filter((t) => (e.tags as string[]).includes(t)) : []);

/** 人格の絵文字と名前（online はオンラインか）。main は、リポジトリの記録ならそのメインの id（名前をリンクにする）。shared はリポジトリと全体の記録（家のアイコンで描く）。 */
export type Who = { emoji: string; name: string; online: boolean; main?: string | null; shared?: boolean };

const fullName = (p: Persona) => (p.role ? `${p.display_name}/${p.role}` : p.display_name);

/** 人格の一覧から名前を引く。おいとました人格（一覧にいない）は、記録に残った名前か id。 */
export function people(personas: Persona[]) {
  const byId = (id: string | null | undefined) => (id ? personas.find((p) => p.id === id) ?? null : null);
  const mainOf = (repo: string | null | undefined) => (repo ? personas.find((p) => p.repo === repo && !p.role) ?? null : null);
  /** 人格の絵文字と名前。絵文字はリポジトリのメインのもの（サポートは自分の絵文字）、名前は「den/デザイン」。一覧にいなければ null。 */
  const who = (id: string | null | undefined): Who | null => {
    const p = byId(id);
    if (!p) return null;
    const main = p.repo === SUPPORT_REPO ? p : mainOf(p.repo) ?? p;
    return { emoji: main.emoji || "💻", name: fullName(p), online: p.state === "online" };
  };
  /** リポジトリの記録のリポジトリ（短縮名）。記録が持つ repo、なければ fallback。 */
  const sharedRepo = (e: Rec, fallback?: string | null) => (e.scope === "repo" ? e.repo || fallback || null : null);
  /** リポジトリと全体の記録の持ち主。名前はリポジトリのメインの表示名（なければ短縮名）か「den」。 */
  const sharedWho = (e: Rec, fallback?: string | null): Who => {
    const repo = sharedRepo(e, fallback);
    const main = mainOf(repo);
    return { emoji: "", shared: true, name: e.scope === "repo" ? (main ? main.display_name : repo || "den") : "den", online: false, main: main ? main.id : null };
  };
  /** 記録の人格。リポジトリと全体の記録は sharedWho。 */
  const ownerOf = (e: Rec, fallback?: string | null): Who =>
    isShared(e) ? sharedWho(e, fallback) : who(e.persona) ?? { emoji: "💻", name: e.persona_name || e.persona || "", online: false };
  /** メッセージの相手。den の人格なら一覧から、den の外なら名前（頭の絵文字を外す）。 */
  const peerOf = (e: Rec): Who => who(e.peer) ?? { ...(peerLabel(e, null) as { emoji: string; name: string }), online: false };
  /** 話した人。受けた記録（送った側がいない）なら相手。 */
  const speakerOf = (e: Rec): Who => (e.direction === "received" ? peerOf(e) : ownerOf(e));
  /** 番号だけのものを読むときの人格。リポジトリの記録は、そのリポジトリのメイン。全体の記録は null。 */
  const refPersona = (e: Rec, fallback?: string | null): string | null => {
    if (!isShared(e)) return e.persona ?? null;
    return mainOf(sharedRepo(e, fallback))?.id ?? null;
  };
  /** リポジトリ（`owner/repo`）の den の人格。 */
  const repoPersona = (repo: string) => personas.find((p) => typeof p.repo_full === "string" && p.repo_full.toLowerCase() === repo.toLowerCase()) ?? null;
  /**
   * 番号（`{ repo, number, pr }`。repo が null なら persona のリポジトリ）の行き先。den のリポジトリなら、そのリポジトリのイシュー（inside）。
   * ほかは GitHub。リポジトリが分からなければ null。
   */
  const refTarget = (ref: { repo: string | null; number: number; pr?: boolean }, persona: string | null): { href: string; inside: boolean } | null => {
    const repo = ref.repo ?? byId(persona)?.repo_full ?? null;
    if (!repo) return null;
    const mine = repoPersona(repo);
    if (!mine) return { href: `https://github.com/${repo}/${ref.pr ? "pull" : "issues"}/${ref.number}`, inside: false };
    return { href: issueUrl(mine.repo, ref.number), inside: true };
  };
  /** 記録の URL の行き先（右端の ↗）。issue・PR の URL で、den のリポジトリなら den の中のページ。 */
  const extTarget = (e: Rec, persona: string | null): { href: string; inside: boolean; label: string } | null => {
    const url = typeof e.url === "string" && /^https?:\/\//i.test(e.url) ? e.url : null;
    if (!url) return null;
    const ref = urlRef(url) as { repo: string; number: number; pr: boolean } | null;
    const t = ref ? refTarget(ref, persona) : null;
    if (t && t.inside && ref) return { href: t.href, inside: true, label: `${ref.pr ? "PR " : ""}#${ref.number} を開く` };
    return { href: url, inside: false, label: "リンクを開く" };
  };
  /** 文を、字と番号の行き先の並びにする（番号だけのものは persona のリポジトリ）。行き先が分からない番号は字のまま。 */
  const refsOf = (text: string, persona: string | null): Array<string | { text: string; href: string; inside: boolean }> =>
    (refParts(text) as Array<string | { text: string; repo: string | null; number: number; pr: boolean }>).map((p) => {
      if (typeof p === "string") return p;
      const t = refTarget(p, persona);
      return t ? { text: p.text, ...t } : p.text;
    });
  return { all: personas, byId, mainOf, who, sharedWho, ownerOf, peerOf, speakerOf, refPersona, refTarget, extTarget, refsOf };
}
export type People = ReturnType<typeof people>;

/** 人格のメンバーの列のアドレス。 */
export const memberUrl = (id: string) => `${urlOf(id.split("--")[0]!, "members")}&member=${encodeURIComponent(id)}`;
/** リポジトリのイシューで番号 n を選んだアドレス。 */
export const issueUrl = (repo: string, n: number) => `${urlOf(repo, "issues")}&issue=${n}`;

/* ---------- タイムライン ---------- */

/** タイムラインの項目（timeline.js の buildTimeline の返すもの）。 */
export type Item =
  | { kind: "line"; key: string; at: number; day: boolean }
  | { kind: "sep"; key: string; persona: string | null; from: Rec | null; shared: Rec | null; at: number; /** 段の先頭の記録に残った人格の名前（おいとました人格の見出し）。timelineItems が付ける。 */ name?: string | null }
  | { kind: "ev"; key: string; e: Rec }
  | { kind: "msg"; key: string; e: Rec; to: boolean }
  | { kind: "th"; key: string; root: Rec; items: { kind: "msg" | "ev"; e: Rec }[] }
  | { kind: "q"; key: string; q: FullQuestion };

/** 絞り込みのタグ。talk のほかのタグを全部選んでいれば、記録を絞り込まない（タグのない記録も出す）。talk は吹き出しの出し入れだけに効く。 */
export function shownBy(tags: readonly Tag[]) {
  const all = TAG_ORDER.every((t) => t === "talk" || tags.includes(t));
  const talk = tags.includes("talk");
  return (e: Rec) => (e.kind === "talk" ? talk : all || knownTags(e).some((t) => tags.includes(t)));
}

/**
 * タイムラインの項目。記録のうち、絞り込み（tags）で見えるものと、人格の一覧にいる人格のもの（一覧がまだなければ外さない）を、質問のカードと一緒に並べる。
 * 点線は、一番上の項目が今日（now の日）のものでないときだけ一番上にも入れる。
 */
export function timelineItems(events: Rec[], questions: FullQuestion[], tags: readonly Tag[], known: (id: string | null | undefined) => boolean, now = Date.now()): Item[] {
  const shows = shownBy(tags);
  const list = events.filter((e) => (isShared(e) || known(e.persona)) && shows(e));
  const items = buildTimeline(list, { questions: questions.filter((q) => known(q.persona)), lines: true, now }) as Item[];
  // 人格の段に、段の先頭の記録に残った人格の名前を持たせる（一覧にいない人格の見出しを id にしない）
  items.forEach((it, i) => {
    if (it.kind !== "sep") return;
    const next = items[i + 1];
    const e = next?.kind === "ev" || next?.kind === "msg" ? next.e : next?.kind === "th" ? next.root : null;
    it.name = e?.persona_name ?? null;
  });
  return items;
}

/**
 * タイムラインに出す質問。答えを待つものはいつも出し、答え済みと取り下げは since（読んだ一番古い記録の時刻。den の一番古い記録まで読んだら -Infinity）
 * より後に聞いたものと、一度答えを待つカードとして出したもの（shown。コンソールで答えたカードを消さない）を出す。出した答えを待つものは shown に入れる。
 */
export function shownQuestions(list: FullQuestion[], since: number, shown: Set<string>): FullQuestion[] {
  const out = list.filter((q) => q.state === "waiting" || q.asked_at >= since || shown.has(q.id));
  for (const q of out) if (q.state === "waiting") shown.add(q.id);
  return out;
}

/** 新しい記録のバッジの数。項目のうち、記録の行と吹き出し（ぶら下げた返事の中のものも）で、seq が seen より新しいもの。 */
export function freshCount(items: Item[], seen: number): number {
  let n = 0;
  for (const it of items) {
    if ((it.kind === "ev" || it.kind === "msg") && it.e.seq > seen) n++;
    else if (it.kind === "th") n += it.items.filter((x) => x.e.seq > seen).length;
  }
  return n;
}

/** 日と時刻。「今日 9:12」「昨日 9:12」「11/3 9:12」（年が違えば年も）。 */
function dayStamp(t: number, now = Date.now()): string {
  const d = new Date(t);
  const clock = clockOf(t) as string;
  const days = daysAgo(t, now) as number;
  if (days === 0) return `今日 ${clock}`;
  if (days === 1) return `昨日 ${clock}`;
  const date = `${d.getMonth() + 1}/${d.getDate()}`;
  return d.getFullYear() === new Date(now).getFullYear() ? `${date} ${clock}` : `${d.getFullYear()}/${date} ${clock}`;
}
/** 人格の段の時刻（通知の画面）。1 時間以内は「n分前」、それより前は「今日 9:12」「昨日 9:12」「11/3 9:12」。 */
export function sepStamp(t: number, now = Date.now()): string {
  const d = now - t;
  if (d >= 3_600_000) return dayStamp(t, now);
  return d < 60_000 ? "たった今" : `${Math.floor(d / 60_000)}分前`;
}
/** 点線の時刻。日が替わった初めの点線（day）だけ日も付け、ほかと今日は「9:12」。 */
export const lineStamp = (t: number, day: boolean, now = Date.now()): string => (day && daysAgo(t, now) !== 0 ? dayStamp(t, now) : (clockOf(t) as string));

/* ---------- issue の列 ---------- */

/** 直近に閉じた issue か。 */
export const isClosed = (i: WorkingIssue) => i.closed_at !== null && i.closed_at !== undefined;
/** 作業中に入れて着手した PR の項目か。 */
export const isPull = (i: WorkingIssue) => i.kind === "pull";
/** 列の鍵（1 列の下のタブの鍵）。 */
export const issueKey = (i: WorkingIssue) => `${i.repo_full}#${i.issue}`;

/**
 * issue のマージ権。閉じた issue と、オーナーを人格の一覧で引けない issue は null。
 * 値は、送っている間なら送った値（sending）、ほかは人格の一覧の値。オンは「すべて」か、「イシュー」の許可リストに入っているとき。
 */
export function mergeOn(i: WorkingIssue, who: People, sending: Record<string, Merge>) {
  const p = !isClosed(i) && i.owner ? who.byId(i.owner.id) : null;
  if (!p) return null;
  const m = normMerge(sending[p.id] ?? p.merge);
  const all = m.mode === "all";
  return { p, m, all, on: all || (m.mode === "issues" && m.issues.includes(i.issue)) };
}

/** 開いた issue か PR の、結んだ開いた PR（PR そのものの項目なら、その PR）にオールグリーンがあるか。 */
export const allGreenOf = (i: WorkingIssue) => !isClosed(i) && (isPull(i) ? i.all_green === true : (i.pulls ?? []).some((pr) => pr.state === "open" && pr.all_green === true));

/** issue の列の並びの 1 件。記録（e）、答えを待つ質問（q）、レビューの指摘の回（r）。 */
export type FeedEntry =
  | { key: string; at: number; e: Rec }
  | { key: string; at: number; q: FullQuestion }
  | { key: string; at: number; r: NonNullable<WorkingIssue["findings"]>[number] };

/**
 * 結んだ記録と、答えを待つ質問と、レビューの指摘の回を新しい順に。指摘を記録できた記録（record_findings の呼び出しが成功したもの）は回の見出しで代えるので出さない。
 * 人格の操作と組になる見回りの記録（pair.js の ownPairs）は出さない。
 */
export function issueFeed(i: WorkingIssue): FeedEntry[] {
  const events = Array.isArray(i.events) ? i.events : [];
  const recorded = (e: Rec) => RECORD_FINDINGS.test(e.tool || "") && !e.failed && e.kind !== "blocked";
  const pairs = ownPairs(events) as Map<number, number>;
  const evs: FeedEntry[] = events.filter((e) => !recorded(e) && !pairs.has(e.seq)).map((e) => ({ key: `e${e.seq}`, at: e.at, e }));
  const qs: FeedEntry[] = (Array.isArray(i.questions) ? i.questions : []).map((q) => ({ key: `q${q.id}`, at: q.asked_at, q }));
  const rs: FeedEntry[] = (Array.isArray(i.findings) ? i.findings : []).filter((r) => r && Number.isSafeInteger(r.round) && Number.isFinite(r.at)).map((r) => ({ key: `r${r.round}`, at: r.at, r }));
  return [...evs, ...qs, ...rs].sort((a, b) => b.at - a.at);
}

/** 指摘の回の見出しの文。指摘のない回は件数の所を「指摘なし」にする。 */
export const roundHead = (r: NonNullable<WorkingIssue["findings"]>[number]) =>
  `レビュー · ${Number.isSafeInteger(r.pr) ? `PR #${r.pr} の ` : ""}${r.round} 回目 · ${Array.isArray(r.findings) && r.findings.length ? `${r.findings.length} 件` : "指摘なし"}`;

/* ---------- 読み込みと送信 ---------- */

/** 読んだページをつないだ記録（新しい順。読み直しで重なった記録は 1 つにする）。 */
export function joinPages(pages: { events: Rec[]; more?: boolean }[] | undefined): Rec[] {
  if (!pages) return [];
  const seen = new Set<number>();
  const out: Rec[] = [];
  for (const p of pages) for (const e of p.events) if (!seen.has(e.seq)) { seen.add(e.seq); out.push(e); }
  return out;
}

/** 送れなかったときの知らせ。 */
export function sendFailed(error: { code?: string; message?: string }, what: string): string {
  switch (error.code) {
    case "needs_reauth":
      return "ログインが切れました。ログインし直してください";
    case "server_unavailable":
    case "upstream_error":
      return `${what}を送れたか確かめられませんでした。質問の状態を確認してください`;
    default:
      return error.message ? `${what}を送れませんでした。${error.message}` : `${what}を送れませんでした`;
  }
}

/**
 * 読んだタイムライン。記録（新しい順）と、その先に古い記録があるか。gen は、手元の記録を読み足しの続きでなく丸ごと置き換えた回数
 * （新しい端が手元までつながらなかった、den が送り直した）。前に進まなかった所と、自分から読み足した回数は、替わったら忘れる。
 */
export type Timeline = { events: Rec[]; more: boolean; gen?: number };

/**
 * 新しい端を読み直した記録（got。新しい順。more はその先があるか）を、持っているタイムライン（held）に当てる。
 * 持っている一番新しい記録まで届いていれば、新しい記録を前に足し、同じ記録は読んだもので置き換え、古い側（と more）は残す。届かなければ、読んだ分で置き換える。
 */
export function mergeTop(held: Timeline | undefined, got: Rec[], more: boolean): Timeline {
  const top = held?.events[0]?.seq;
  const gen = held?.gen ?? 0;
  if (!held || top === undefined) return { events: got, more, gen: gen + 1 };
  const reached = !more || (got.length > 0 && got[got.length - 1]!.seq <= top);
  if (!reached) return { events: got, more, gen: gen + 1 };
  const fresh = new Map(got.map((e) => [e.seq, e]));
  return { events: [...got.filter((e) => e.seq > top), ...held.events.map((e) => fresh.get(e.seq) ?? e)], more: held.more, gen };
}
