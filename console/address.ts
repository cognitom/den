// コンソールのアドレス。/ はホーム、/r/<短縮名> はリポジトリの画面（src/web/site-page.ts の REPO_PATH）。
// 表示は ?view=<表示> で載せる。view がなければ、/ はホーム、/r/<短縮名> は最後に見た軸。
// 履歴に積むのは history.ts。
import { readAt } from "./zoom.js";

const HOME_PATH = "/";
const REPO_HEAD = "/r/";

/** レールで選ぶ表示。上から順に並べる。 */
export const VIEWS = ["home", "inbox", "repos", "issues", "members", "report"] as const;
export type View = (typeof VIEWS)[number];
/** リポジトリを選んで中身を出す表示（軸）。 */
export const AXES: readonly View[] = ["issues", "members"];
export const isAxis = (view: View): boolean => AXES.includes(view);

/** アドレスのパスから、表示するリポジトリの短縮名を読む。ホームか、読めなければ null。 */
export function repoOf(pathname: string): string | null {
  const m = /^\/r\/([^/]+)$/.exec(pathname);
  if (!m) return null;
  try {
    return decodeURIComponent(m[1]!);
  } catch {
    return null;
  }
}

/** 今の表示。repo はリポジトリの短縮名（選んでいなければ null）、view は表示。 */
export type Place = { repo: string | null; view: View };

/** アドレスから表示を読む。axis は view がないリポジトリの画面で出す、最後に見た軸。 */
export function placeOf(pathname: string, search: string, axis: View): Place {
  const repo = repoOf(pathname);
  const asked = new URLSearchParams(search).get("view");
  const view = VIEWS.find((v) => v === asked) ?? (repo === null ? "home" : axis);
  return { repo, view };
}

/**
 * イシューの画面で見せているもの。done は「完了」の一覧（list=done）、ext は「プラン」で開いた「外から」のシート（ext=1）、issue は選んだ issue か PR の番号（issue=<番号>）。
 */
export type IssuesPlace = { done: boolean; ext: boolean; issue: number | null };

/** アドレスのクエリから、イシューの画面で見せているものを読む。 */
export function issuesOf(search: string): IssuesPlace {
  const q = new URLSearchParams(search);
  const done = q.get("list") === "done";
  const n = q.get("issue");
  return { done, ext: !done && q.get("ext") === "1", issue: n !== null && /^[1-9]\d{0,9}$/.test(n) ? Number(n) : null };
}

/** リポジトリ repo のイシューの画面で、p を見せるアドレス。 */
export function issuesUrl(repo: string, p: IssuesPlace): string {
  const q = ["view=issues", p.done && "list=done", p.ext && !p.done && "ext=1", p.issue !== null && `issue=${p.issue}`].filter(Boolean).join("&");
  return `${REPO_HEAD}${encodeURIComponent(repo)}?${q}`;
}

/**
 * 詳細を開いている記録。id は人格の id、seq は記録の seq。アドレスには at=<seq>&of=<人格の id> で載せ、of がリポジトリの短縮名と同じ（メイン）なら of を省く。
 */
export type RecordAt = { id: string; seq: number };

/** アドレスから、詳細を開いている記録を読む。ホームと軸の表示でだけ読む。読めなければ null。 */
export function recordOf(pathname: string, search: string, place: Place): RecordAt | null {
  if (place.view !== "home" && !isAxis(place.view)) return null;
  const q = new URLSearchParams(search);
  const seq = readAt(q.get("at")) as number | null;
  const id = q.get("of") || (place.view === "home" ? null : repoOf(pathname));
  return seq !== null && id ? { id, seq } : null;
}

/**
 * アドレス href の詳細（at・of）を at に替える。at が null なら外す。ほかのクエリは書いてあるとおりに（エスケープを書き直さずに）順も保って写し、at と of は後ろに付ける
 * （同じ場所のアドレスが、書き方の違いで別のものにならない）。
 */
export function withRecord(href: string, at: RecordAt | null): string {
  const u = new URL(href, "http://den.invalid");
  const keyOf = (part: string) => {
    const k = part.split("=")[0]!.replace(/\+/g, " ");
    try {
      return decodeURIComponent(k);
    } catch {
      return k;
    }
  };
  const q = u.search.slice(1).split("&").filter((part) => part && keyOf(part) !== "at" && keyOf(part) !== "of");
  if (at) {
    q.push(`at=${at.seq}`);
    if (at.id !== repoOf(u.pathname)) q.push(`of=${encodeURIComponent(at.id)}`);
  }
  return `${u.pathname}${q.length ? `?${q.join("&")}` : ""}`;
}

/** アドレスのクエリから、レポートの画面で開いているレポートの名前（report=<ファイルの名前>）を読む。読めなければ null。 */
export function reportOf(search: string): string | null {
  const name = new URLSearchParams(search).get("report");
  return name && /^[A-Za-z0-9][A-Za-z0-9._-]*\.md$/.test(name) ? name : null;
}

/** リポジトリ repo（ホームなら null）のレポートの画面で、レポート name を開くアドレス。name が null なら一覧。 */
export function reportUrl(repo: string | null, name: string | null): string {
  return `${urlOf(repo, "report")}${name ? `&report=${encodeURIComponent(name)}` : ""}`;
}

/**
 * アドレスのクエリから、「サインイン」の画面で扱う Claude のプロファイル（signin=<~/.claude-xxx>）を読む。なければ null。
 * どの表示の上にも重ねて開く（アカウントの通知のカードと、ブラウザ通知の /?signin=… から）。
 */
export function signinOf(search: string): string | null {
  const profile = new URLSearchParams(search).get("signin");
  return profile && profile.length <= 1024 && /^[~/]/.test(profile) ? profile : null;
}

/** アドレス href に、プロファイル profile の「サインイン」の画面を重ねたアドレス。profile が null なら外す。ほかのクエリはそのまま。 */
export function withSignin(href: string, profile: string | null): string {
  const u = new URL(href, "http://den.invalid");
  u.searchParams.delete("signin");
  if (profile !== null) u.searchParams.set("signin", profile);
  const q = u.searchParams.toString();
  return `${u.pathname}${q ? `?${q}` : ""}`;
}

/** リポジトリ repo の表示 view のアドレス。repo が null なら /。ホームの / には view を付けない。 */
export function urlOf(repo: string | null, view: View): string {
  const q = repo !== null || view !== "home" ? `?view=${view}` : "";
  return `${repo === null ? HOME_PATH : `${REPO_HEAD}${encodeURIComponent(repo)}`}${q}`;
}
