// den から読むもののうち、外枠が使うもの。人格の一覧（SSE の personas が入れ替える）、通知の画面の並び（その数はレールと ☰ のバッジにも出す）、リポジトリの一覧の並び。
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { createContext, useCallback, useContext, useEffect, useMemo } from "react";
import { type FullQuestion, type Persona, type PersonaList, type QuestionList, SUPPORT_REPO, isOn, keys } from "./den.ts";
import { HOME_RETRY, homeFailure, readHome } from "./home-read.ts";
import type { Port } from "./port.ts";

export const PortContext = createContext<Port | null>(null);

/** den とつなぐインターフェース。PortContext で渡したもの。 */
export function usePort(): Port {
  const port = useContext(PortContext);
  if (!port) throw new Error("PortContext がありません");
  return port;
}

/** 人格の一覧。SSE の personas が中身を入れ替えるので、自分からは読み直さない。 */
export function usePersonas() {
  const port = usePort();
  return useQuery({
    queryKey: keys.personas,
    queryFn: async ({ signal }) => (await port.call<PersonaList>("list_personas", {}, { signal })).payload,
    staleTime: Infinity,
  });
}

/**
 * 質問のリビジョンの鍵。リポジトリの名前の順に並べてつなぐ。den を起動し直したら 0 から数え直すので、起動した時刻（started_at）も付ける（前に同じリビジョンで読んだ古い並びを出さない）。
 * 質問を持たない den（questions_rev がない）なら null。
 */
export function questionsRev(list: PersonaList | undefined): string | null {
  const rev = list?.daemon?.questions_rev;
  if (!rev || typeof rev !== "object") return null;
  return `${list.daemon.started_at ?? ""}|${Object.keys(rev).sort().map((repo) => `${repo}:${rev[repo]}`).join(",")}`;
}

/**
 * 読めた答え got（まだ読めていなければ undefined）を鍵 key に預けて返す。読めていない間は、最後に預けた答えを返す。
 * 鍵の替わる問い合わせ（リビジョンごと）で、読み直している間と読めない間に、前の内容を出しておくのに使う。
 */
export function useLast<T>(key: readonly unknown[], got: T | undefined): T | undefined {
  const client = useQueryClient();
  // 自分からは読まず、画面を離れても捨てない
  const last = useQuery<T | null>({ queryKey: key, queryFn: () => null, enabled: false, staleTime: Infinity, gcTime: Infinity });
  useEffect(() => {
    if (got !== undefined && client.getQueryData(key) !== got) client.setQueryData(key, got);
  }, [key, got, client]);
  return got ?? last.data ?? undefined;
}

/** 質問のカードに出せる質問か。ホーム・担当の質問（home-data.ts）と通知の画面の並びで使う。 */
export const isQuestion = (q: FullQuestion | null | undefined): q is FullQuestion =>
  !!q && typeof q.id === "string" && /^#q\d+$/.test(q.id) && typeof q.text === "string" && typeof q.persona === "string" && Number.isSafeInteger(q.asked_at);

/**
 * 通知の画面の並び。items は一覧にいる人格の答えを待つ質問・承認・連絡（新しい順）、all は読んだ答えを待つもの全部（ブラウザ通知を閉じるのに使う）、
 * loaded は読み終えたか（読めなかったときも）、failed は一度も読めていないまま読めなかったか、read は一度でも読めたか、at は最後に読めた読みを始めた時刻。
 */
export type Inbox = { items: FullQuestion[]; all: FullQuestion[]; loaded: boolean; failed: boolean; read: boolean; at: number | null; refetch: () => void };

/**
 * 全リポジトリの答えを待つ質問・承認・連絡（`list_questions` の waiting）。通知の画面に並べ、その数をレールの「通知」と「☰」のバッジに出す。
 * 質問のリビジョン（daemon.questions_rev）が変わったときだけ読み直す（通知の画面を開いても読み直さない）。今の人格の一覧にいない人格の質問は出さない。
 * 並びは聞いた時刻の新しい順、同じ時刻なら番号の大きい順。
 * 最後に読めた答えは INBOX_LAST に預け、リビジョンが変わった後の読みが失敗しても、その並び（とバッジの数）を出し続ける。
 * 預けた答えも keys.inbox と同じ頭（"inbox"）の鍵なので、答えと取り下げ（home-data.ts の useQuestionSend）が当てた結果は、預けた答えにも当たる。
 */
export function useInbox(list: PersonaList | undefined): Inbox {
  const port = usePort();
  const client = useQueryClient();
  const rev = questionsRev(list);
  const query = useQuery({
    queryKey: keys.inbox(rev ?? ""),
    queryFn: async ({ signal }) => {
      const at = Date.now();
      return { ...(await readHome<QuestionList>(port, "list_questions", { waiting: true }, signal)), at };
    },
    enabled: rev !== null,
    staleTime: Infinity,
    ...HOME_RETRY,
  });
  // 今の鍵で読めていればそれ、読んでいる間か読めなかったら、最後に読めた答え（バッジを一瞬消さない）
  const data = useLast<InboxAnswer>(INBOX_LAST, query.data);
  const personas = list?.personas;
  const all = useMemo(
    () =>
      data && Array.isArray(data.personas)
        ? (data.personas as { questions?: FullQuestion[] }[]).flatMap((p) => (Array.isArray(p?.questions) ? p.questions : [])).filter((q) => isQuestion(q) && q.state === "waiting")
        : [],
    [data],
  );
  const items = useMemo(() => {
    if (!personas) return [];
    const known = new Set(personas.map((p) => p.id));
    return all.filter((q) => known.has(q.persona)).sort((a, b) => b.asked_at - a.asked_at || Number(b.id.slice(2)) - Number(a.id.slice(2)));
  }, [all, personas]);
  const read = !!data && Array.isArray(data.personas);
  // 質問を持たない den（questions_rev がない）では、人格の一覧が届いたら待たずに空にする
  const { isError } = homeFailure(query);
  const loaded = !!list && (rev === null || !!data || isError);
  // やり直しの待ちの途中なら、止めてすぐ読む
  const { refetch: again } = query;
  const refetch = useCallback(() => void client.cancelQueries({ queryKey: keys.inbox(rev ?? ""), exact: true }).then(() => again()), [again, client, rev]);
  // 読めなかったのは、一度も読めていないときだけ
  return { items, all, loaded, failed: isError && !read, read, at: typeof data?.at === "number" ? data.at : null, refetch };
}

/** list_questions の答えと、読み始めた時刻。 */
type InboxAnswer = QuestionList & { at: number };
/** 最後に読めた通知の画面の答えを預ける鍵。リビジョンの鍵（keys.inbox）と同じ頭で、リビジョンの鍵とは重ならない。 */
const INBOX_LAST = ["inbox", "*last"] as const;

/** リポジトリの一覧の 1 行。main はメイン（いなければ最初の人格）、all は全員、on は動いている人格がいるか、err はエラーの数、last は最後に動いた時刻。 */
export type RepoRow = { repo: string; main: Persona; all: Persona[]; on: boolean; err: number; last: number };

/** リポジトリ repo の人格。メインを先に、ほかは最近動いた順。 */
const membersOf = (personas: Persona[], repo: string) =>
  personas.filter((p) => p.repo === repo).sort((a, b) => (a.role ? 1 : 0) - (b.role ? 1 : 0) || (b.last_active ?? 0) - (a.last_active ?? 0));

/**
 * 人格のいるリポジトリの並び。動いている人格のいるものを先に、エラーの多い順、最近動いた順、名前の順。サポートは入れない（レールに置く）。
 */
export function repoRows(personas: Persona[]): RepoRow[] {
  const repos = [...new Set(personas.filter((p) => p.repo !== SUPPORT_REPO).map((p) => p.repo))].map((repo) => {
    const all = membersOf(personas, repo);
    return { repo, main: all.find((p) => !p.role) ?? all[0]!, all, on: all.some(isOn), err: all.filter((m) => m.state === "error").length, last: Math.max(0, ...all.map((m) => m.last_active ?? 0)) };
  });
  repos.sort((a, b) => Number(b.on) - Number(a.on) || b.err - a.err || b.last - a.last || a.repo.localeCompare(b.repo));
  return repos;
}

/** 1 行の人格の並び。メインを先に、担当はオフラインでないものの後にオフラインのもの。 */
export function rowsOf(list: Persona[]): Persona[] {
  const workers = list.filter((m) => m.role);
  return [...list.filter((m) => !m.role), ...workers.filter(isOn), ...workers.filter((m) => !isOn(m))];
}

/** サポートの人格。一覧にいなければ null。 */
export const supportOf = (personas: Persona[]): Persona | null => personas.find((p) => p.repo === SUPPORT_REPO) ?? null;
