// 記録の詳細のタイムライン（Zoom.tsx）の読み方のうち、DOM と React に触れないもの（bun test で確かめる）。並べ方は zoom.js。
import { arr, isEvent, isTalkMessage, untitledWork } from "./apply.js";
import { mergeZoom } from "./zoom.js";
import type { Rec } from "./den.ts";

/** `get_persona`（events_only）の答えのうち、詳細が使うところ。 */
export type ZoomPage = { events?: unknown; events_more?: boolean };

/**
 * 端の続きを読んだ答え got を、手元の記録 had（seq の順）に足す。続きがあるか（more）は、den が続きがあると言い、しかも記録が増えたときだけ true にする
 * （den が持っている記録だけを返したら、続きはないものとする。同じ所を読み続けない）。
 */
export function readMore(had: Rec[], got: ZoomPage): { events: Rec[]; more: boolean } {
  const events = mergeZoom(had, arr(got.events)) as Rec[];
  return { events, more: got.events_more === true && events.length > had.length };
}

/** 開いたときに読んだ前（押した記録を含む）と後の答えをつないだ記録と、上と下の端に続きがあるか。 */
export function readAround(older: ZoomPage, newer: ZoomPage): { events: Rec[]; older: boolean; newer: boolean } {
  return { events: mergeZoom(arr(older.events), arr(newer.events)) as Rec[], older: older.events_more === true, newer: newer.events_more === true };
}

/** タイトルのない github・pr の記録の seq（den が後からタイトルを書き足すので、変化の通知が届いたら読み直す）。 */
export const untitledSeqs = (events: Rec[]): number[] => events.filter((e) => isEvent(e) && untitledWork(e)).map((e) => e.seq);

/** 記録の下の段の字の並び（どのサブエージェントか、ツール、説明、パス、失敗）。path は字でなくコードにするので、印を付けて返す。 */
export function metaParts(e: Rec): (string | { code: string })[] {
  const out: (string | { code: string } | null)[] = [
    typeof e.agent === "string" ? `サブエージェント${e.agent_name ? `（${e.agent_name}）` : ""}${e.agent_description ? `「${e.agent_description}」` : ""}` : null,
    typeof e.tool === "string" ? e.tool : null,
    e.description ? `「${e.description}」` : null,
    typeof e.path === "string" && e.path ? { code: e.path } : null,
    e.failed === 1 && e.kind !== "blocked" ? "失敗" : null,
  ];
  return out.filter((x): x is string | { code: string } => x !== null && x !== "");
}

/** 人格 of の詳細に出す記録か（get_persona と同じもの。その人格の記録、リポジトリの記録、その人格が送った・受けたメッセージ）。 */
export const belongs = (e: Rec, of: string): boolean =>
  isTalkMessage(e) ? e.from_persona === of || e.to_persona === of : typeof e.persona === "string" && e.persona ? e.persona === of : e.scope === "repo";

/** ホームの記録のうち、後から書き換わるフィールド。ほかはホームが話した側の人格の形に読み替えているので当てない。 */
const HOME_FIELDS = ["seq", "at", "text", "title", "summary", "status", "digest", "act", "flagged_at", "flaggable"] as const;
export const homeFields = (e: Rec): Rec => Object.fromEntries(HOME_FIELDS.filter((k) => e[k] !== undefined).map((k) => [k, e[k]])) as Rec;

/**
 * ホームの記録（timeline.js の homeEvent で話した側の形にしたもの）が、人格 of の詳細に出す記録か（belongs と同じものを選ぶ）。
 * メッセージは送り主か宛先が of のもの（homeEvent は階層を外すが、送り主と宛先は残す）。ほかはその人格の記録と、リポジトリ repo の記録。
 */
export function belongsHome(e: Rec, of: string, repo: string): boolean {
  if (e.kind === "talk" && (typeof e.from_persona === "string" || typeof e.to_persona === "string")) return e.from_persona === of || e.to_persona === of;
  return typeof e.persona === "string" && e.persona ? e.persona === of : e.scope === "repo" && e.repo === repo;
}
