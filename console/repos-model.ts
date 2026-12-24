// リポジトリの画面（ReposView.tsx）の決め方。カードの並び、表示の名前と絵文字、追加の保存先、ひと眠り（全員）の数、スキャンの理由。
import { type Persona, isOn } from "./den.ts";

/** `list_repos` の 1 件（src/config/repos.ts の RepoRow）。present はローカルにあるか、blocked はクローンできない理由（保存先にディレクトリでないものがある）。 */
export type RepoItem = {
  name: string;
  repo: string;
  path: string;
  emoji: string;
  display_name: string;
  group: string | null;
  present: boolean;
  blocked?: string | null;
  merge_branches?: string[];
  excluded_dirs?: string[];
};

/** `list_repos` の結果。groups はプロファイルの選択肢（既定の null と、使われている・ディレクトリのあるプロファイル）。 */
export type RepoList = { repos: RepoItem[]; groups: (string | null)[] };

/** `list_activity` の 1 人。working は対応中の issue、last は直近の記録。 */
export type Activity = { id: string; working?: { number: number }[]; last?: { seq: number; at: number; text: string } | null };

/** `preview_scan` の結果。 */
export type Scan = {
  candidates: { name: string; repo: string; path: string }[];
  conflicts: { name: string; repo: string; path: string; existing?: { name?: string; repo?: string; path?: string } }[];
  skipped: { path: string; reason: string }[];
};

/** 設定の下書き。branches・excludedDirs は 1 行に 1 つの欄の文。excludedDirs は欄を変えるまで null（開いている間に人格が変えた値を、古い値で上書きしない）。 */
export type Draft = { emoji: string; display_name: string; group: string | null; branches: string; excludedDirs: string | null };

const arr = <T>(v: T[] | null | undefined): T[] => (Array.isArray(v) ? v : []);

/** マージを許すブランチと対象外フォルダの欄（1 行に 1 つ）を、den に送る形にする。前後の空白と空の行と重なりを除く（den の repos.ts と同じ）。 */
export const lineList = (text: string): string[] => [...new Set(String(text).split("\n").map((s) => s.trim()).filter(Boolean))];

/** 表示する絵文字。空と、den が使わない ZWJ を含む絵文字は 💻（den の表示と同じ）。 */
export const emojiOf = (r: { emoji: string }): string => (!r.emoji || r.emoji.includes("\u200d") ? "💻" : r.emoji);

/** 保存先の名前（最後のディレクトリ名）。 */
export const baseOf = (path: string): string => String(path).replace(/\/+$/, "").split("/").pop() || String(path);

/** 表示名。空なら保存先の名前。 */
export const repoTitle = (r: { display_name: string; path: string }): string => r.display_name || baseOf(r.path);

/** GitHub の URL・SSH の形・/tree/… の付いた URL を owner/repo に直す。 */
export const normRepo = (v: string): string => {
  const rest = v.trim().replace(/^(?:(?:https?|ssh|git):\/\/)?(?:[^@/\s]+@)?(?:www\.)?github\.com[:/]/i, "");
  const parts = rest.split(/[?#]/)[0]!.split("/").filter(Boolean);
  return parts.length >= 2 ? `${parts[0]}/${parts[1]!.replace(/\.git$/i, "")}` : rest;
};

/** owner/repo の形か。 */
export const FULL_NAME = /^[^/\s]+\/[^/\s]+$/;

/** リポジトリ名から先に入れておく保存先。名前がまだなければ空。 */
export const dirFor = (repo: string): string => {
  const name = normRepo(repo).split("/")[1];
  return name ? `~/projects/${name}` : "";
};

/** 前に決めた並び（鍵の配列）を保って now を並べる。前にないものは、now の順で後ろに足す。 */
export const keepOrder = <K>(old: readonly K[], now: readonly K[]): K[] => [...old.filter((k) => now.includes(k)), ...now.filter((k) => !old.includes(k))];

/** 設定を開いたときの下書き。 */
export const draftOf = (r: RepoItem): Draft => ({ emoji: r.emoji, display_name: r.display_name, group: r.group ?? null, branches: arr(r.merge_branches).join("\n"), excludedDirs: null });

/** 対象外フォルダの欄を変えたか。人格も変えるので、変えたときだけ送る。 */
export const dirsChanged = (r: RepoItem, d: Draft): boolean => d.excludedDirs !== null && lineList(d.excludedDirs).join("\n") !== arr(r.excluded_dirs).join("\n");

/** 下書きが一覧の値と違うか。 */
export const draftChanged = (r: RepoItem, d: Draft): boolean =>
  d.emoji.trim() !== r.emoji || d.display_name.trim() !== r.display_name || d.group !== (r.group ?? null) || lineList(d.branches).join("\n") !== arr(r.merge_branches).join("\n") || dirsChanged(r, d);

/** edit_repo に送るもの。対象外フォルダは欄を変えたときだけ。 */
export const editInput = (r: RepoItem, d: Draft) => ({
  name: r.name,
  emoji: d.emoji.trim(),
  display_name: d.display_name.trim(),
  group: d.group,
  merge_branches: lineList(d.branches),
  ...(dirsChanged(r, d) ? { excluded_dirs: lineList(d.excludedDirs ?? "") } : {}),
});

/** プロファイルの選択肢。今のプロファイルが den の選択肢になければ足す。 */
export const groupsOf = (list: RepoList | null, r: RepoItem): (string | null)[] => {
  const groups = list ? list.groups : [null];
  return groups.includes(r.group ?? null) ? groups : [...groups, r.group];
};

/**
 * 「ひと眠り（全員）」で頼む数。now は今すぐ頼む人格（オンラインと接続中）、later は次にオンになったときに頼む人格（オフライン）。
 * どちらもセッションのある人格だけ。エラーの人格とセッションのない人格には頼まない（den の ask_nap_all と同じ）。
 */
export function napAllCounts(personas: Persona[]): { now: number; later: number } {
  const has = personas.filter((p) => p.session_id);
  return { now: has.filter((p) => p.state === "online" || p.state === "starting").length, later: has.filter((p) => p.state === "offline").length };
}

/** 確かめの行。0 人の行は出さない。 */
export const napAllLines = ({ now, later }: { now: number; later: number }): string[] =>
  [now ? `オンラインの ${now} 人には、今すぐ声をかけます` : "", later ? `オフの ${later} 人には、次にオンになったときに声をかけます` : ""].filter(Boolean);

/** ask_nap_all の返事の知らせ。 */
export const napAllDone = (r: { now?: number; later?: number }): string => {
  const parts = [r.now ? `${r.now} 人にひと眠りの声をかけました` : "", r.later ? `オフの ${r.later} 人には、次にオンになったときに声をかけます` : ""].filter(Boolean);
  return parts.length ? parts.join("。") : "ひと眠りを頼める人格はいませんでした";
};

/** スキャンの理由。保存先の名前（短縮名）か owner/repo か場所が、追加済みの項目と重なった。 */
export function conflictWhy(c: Scan["conflicts"][number]): string {
  const e = c.existing ?? {};
  if (e.name === c.name) return `保存先の名前「${c.name}」が ${e.repo} と重なります`;
  if (String(e.repo).toLowerCase() === String(c.repo).toLowerCase()) return `${e.repo} はもう追加してあります（${e.path}）`;
  return `${e.path} と重なります`;
}

/** スキャンの結果の行。追加できるもの、重なったもの、GitHub のリポジトリでないものの順。 */
export type ScanItem = { key: string; ok: boolean; name: string; meta: string; why?: string };
export const scanItems = (s: Scan): ScanItem[] => [
  ...s.candidates.map((c) => ({ key: c.path, ok: true, name: c.name, meta: `${c.repo} · ${c.path}` })),
  ...s.conflicts.map((c) => ({ key: c.path, ok: false, name: baseOf(c.path), meta: `${c.repo} · ${c.path}`, why: conflictWhy(c) })),
  ...s.skipped.map((c) => ({ key: c.path, ok: false, name: baseOf(c.path), meta: `GitHub のリポジトリではない · ${c.path}`, why: c.reason })),
];

/** スキャンから追加し終えた知らせ（スキャンを開いていないとき）。 */
export const scanDoneToast = (added: number, failed: number): string =>
  `スキャンから ${[added ? `${added} 件追加しました` : "", failed ? `${failed} 件追加できませんでした` : ""].filter(Boolean).join("、")}`;

/** 対応中の番号。3 件以上なら、1 件目と残りの数にする（名前を押しつぶさない。全部の番号は title に出す）。 */
export function workingOf(p: Persona, act: Activity | null): { all: string; shown: string } {
  const nums = isOn(p) ? arr(act?.working).map((w) => `#${w.number}`) : [];
  const all = nums.join(" ");
  return { all, shown: nums.length > 2 ? `${nums[0]} +${nums.length - 1}` : all };
}

/**
 * 人格の一覧の顔ぶれと、リポジトリの設定で変わる項目。ほかのコンソールやターミナルで、リポジトリか人格を足した・消した・設定を変えたら変わる。
 * 状態と記録では変わらない（変わったときだけ list_repos を読み直す）。
 */
export const rosterKey = (personas: Persona[]): string =>
  JSON.stringify(personas.map((p) => [p.id, p.emoji, p.display_name, p.repo_group ?? null].join("\n")).sort());
