// den からの変化の通知（SSE。/api/events）を読み続け、預かった結果に入れる。
// personas と work は届いた中身をそのまま預け、home と repo は読み直させる（repo の書き換えは、手元の記録に当ててから）。つなぎ直したとき（切れたとき・裏から戻したとき・画面を移ったとき）は、home と repo とリポジトリの一覧を読み直させる
// （personas と work は、つなぐたびに den が今の中身を送る）。コンソールはリビジョンを持たないので、つなぐたびに den は今の内容を送る。
import type { Query, QueryClient, QueryKey } from "@tanstack/react-query";
import { applyTeam } from "./apply.js";
import { type Hello, type Rec, keys } from "./den.ts";
import type { Timeline } from "./home-model.ts";
import { isPortError, type Port } from "./port.ts";

/** den とのつながり。connecting はつないでいる途中、open はつながった、offline は切れて待っている（ログインし直すときも）。 */
export type Link = "connecting" | "open" | "offline";

/** つなぎ直すまでの待ちの最初と上限（ms）。続けて失敗するたびに倍にする。 */
const RETRY_MS = 1000;
const RETRY_MAX_MS = 15_000;
/** 合図がこの回数分の間隔だけ届かなければ、切れたとみなしてつなぎ直す。 */
const MISSED_BEATS = 3;
/** hello で合図の間隔が届くまでの見張りの長さ（ms）。つないだまま何も届かなければ、つなぎ直す。 */
const HELLO_WAIT_MS = 30_000;

/** つなぎ直しても通らない失敗。ログインが切れた（401）と、den が断った（4xx。tool_error はボディに理由があるもの、upstream_error はないもの）。 */
const FINAL: ReadonlySet<string> = new Set(["needs_reauth", "tool_error", "upstream_error"]);

/** 届いた中身を預ける。読み込みの途中なら先に止め、遅れて返った古い結果に上書きさせない。 */
function put(client: QueryClient, queryKey: QueryKey, data: unknown): void {
  void client.cancelQueries({ queryKey, exact: true });
  client.setQueryData(queryKey, data);
}

/**
 * 人格の記録が変わったかもしれない知らせ。repo はリポジトリの記録の差分（SSE の repo の通知。data は差分）、home はホームのリビジョンが変わった（SSE の home の通知）、
 * reopen はつなぎ直した（その間の知らせは届いていない）。
 */
export type RecordNote = { type: "repo"; repo: string; data: unknown } | { type: "home" } | { type: "reopen" };
const recordListeners = new Set<(note: RecordNote) => void>();
/**
 * 人格の記録が変わったかもしれない知らせを受ける。返した関数で受けるのをやめる。
 * 記録の詳細（Zoom.tsx）が、知らせで続きを読むかを決める（預かった結果を読み直すたびには読まない）。
 */
export function onRecords(f: (note: RecordNote) => void): () => void {
  recordListeners.add(f);
  return () => void recordListeners.delete(f);
}
const recordsChanged = (note: RecordNote) => {
  for (const f of recordListeners) f(note);
};

/**
 * リポジトリ repo の古い記録を読み足している間に届いた、変化の通知の repo（差分）をためる（onRecords で受ける）。返した関数で止め、ためた差分を返す
 * （読んでいたページの記録に当てる。apply.js の applyTeamOlder の missed）。送り直し（after が null）は、手元を置き換えるのでためない。
 */
export function holdRepoChanges(repo: string): () => unknown[] {
  const got: unknown[] = [];
  const stop = onRecords((note) => {
    const d = note.type === "repo" ? (note.data as { repo?: unknown; after?: unknown } | null) : null;
    if (note.type === "repo" && note.repo === repo && d?.repo === repo && d.after !== null) got.push(d);
  });
  return () => {
    stop();
    return got;
  };
}

/** 読み終えた後に読み直す問い合わせ（rereadHome）。 */
const again = new WeakSet<Query>();
/**
 * ホームの下の問い合わせを読み直させる。読んでいる途中のものは取り消さず、読み終えた後に 1 回だけ読み直す
 * （取り消して初めからやり直すと、読む時間より短い間隔で変化が続く間、いつまでも読み終わらない）。
 */
function rereadHome(client: QueryClient): void {
  const cache = client.getQueryCache();
  for (const q of cache.findAll({ queryKey: keys.home, fetchStatus: "fetching" })) {
    if (again.has(q)) continue;
    again.add(q);
    const stop = cache.subscribe((e) => {
      if (e.query !== q || (e.type !== "removed" && (e.type !== "updated" || q.state.fetchStatus !== "idle"))) return;
      stop();
      again.delete(q);
      if (e.type === "removed") return;
      // 取り消しで終わったら（成功でも失敗でもない）、読み直しは始めず、無効の印だけを付ける。取り消した側（列を引いた読み直しなど）の読みを横取りしない
      const read = e.action.type === "success" || e.action.type === "error";
      void client.invalidateQueries({ queryKey: q.queryKey, exact: true, refetchType: read ? "active" : "none" });
    });
  }
  void client.invalidateQueries({ queryKey: keys.home, predicate: (q) => q.state.fetchStatus !== "fetching" });
}

/** SSE の通知を 1 つ、預かった結果に入れる。 */
export function applyEvent(client: QueryClient, repo: string | null, type: string, data: unknown): void {
  if (type === "personas") put(client, keys.personas, data);
  else if (type === "work" && repo !== null) put(client, keys.work(repo), data);
  else if (type === "home") {
    rereadHome(client);
    recordsChanged({ type: "home" });
  } else if (type === "repo" && repo !== null) {
    // 届き方の変わったメッセージ（updated）と書き換え（edits）は、読み直す新しい端の外の記録にも当てる（apply.js の applyTeam）。足した記録は読み直しで入れる
    const d = data as { repo?: unknown; after?: unknown } | null;
    if (d && d.repo === repo && d.after === null) {
      // den が差分を作れなかった（一番新しいものから送り直した）。読み足した古いページも捨てて置き換える
      const snap = applyTeam(null, d) as { events: Rec[]; more: boolean };
      client.setQueryData<Timeline>(keys.repo(repo), (t) => ({ events: snap.events, more: snap.more, gen: (t?.gen ?? 0) + 1 }));
    } else if (d && d.repo === repo) {
      client.setQueryData<Timeline>(keys.repo(repo), (t) => (t ? { ...t, events: applyTeam({ ...t, repo }, { ...d, events: [] }).events } : t));
    }
    void client.invalidateQueries({ queryKey: keys.repo(repo) });
    // 古い記録を読み足している間の担当の画面（holdRepoChanges）と、記録の詳細に知らせる
    recordsChanged({ type: "repo", repo, data });
  }
}

/**
 * ページを開いてからのつなぎの様子。missed は、変化の通知を逃したかもしれないか（一度つながった、つなげなかった、裏に回っていた）。
 * true なら、次につながったときに読み直させる。follow を呼び直しても同じものを渡し、ページを開いて最初につないだときだけ読み直さない。
 */
export type Gap = { missed: boolean };

/**
 * SSE を読み続ける。repo はリポジトリの短縮名（ホームなら null）。切れたらつなぎ直し、gap.missed ならつながったときに home と repo を読み直させる。
 * onLink にはつながりが変わるたびに、続けてつなげなかった回数（misses。つながったら 0）と一緒に渡す。signal で止める。
 * つなぎ直しても通らない失敗（FINAL）では、DOWN_AFTER 回つなげなかったとみなして offline にし、止める（「読み直す」でつなぎ直す）。
 */
export async function follow(port: Port, client: QueryClient, repo: string | null, onLink: (link: Link, misses: number) => void, signal: AbortSignal, gap: Gap = { missed: false }): Promise<void> {
  let failures = 0;
  while (!signal.aborted) {
    const attempt = new AbortController();
    const stop = () => attempt.abort();
    signal.addEventListener("abort", stop, { once: true });
    // 見張りの長さ。hello で合図の間隔が届くまでは HELLO_WAIT_MS
    let quiet = HELLO_WAIT_MS;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const alive = () => {
      clearTimeout(timer);
      timer = setTimeout(stop, quiet);
    };
    alive();
    try {
      await port.stream(repo === null ? {} : { repo }, {
        signal: attempt.signal,
        onBeat: alive,
        onEvent(type, data) {
          if (type === "hello") {
            // 間隔が正の有限の数でなければ、決まった長さで見張り続ける（NaN ですぐ切れて、つなぎ直し続けない）
            const beat = (data as Partial<Hello> | null)?.heartbeat;
            if (typeof beat === "number" && Number.isFinite(beat) && beat > 0) quiet = beat * MISSED_BEATS;
            failures = 0;
            if (gap.missed) {
              void client.invalidateQueries({ queryKey: keys.home });
              // リポジトリの一覧は SSE に載らないので、切れている間に変わったかもしれない（開いていなければ、次に開いたときに読む）
              void client.invalidateQueries({ queryKey: keys.repos });
              if (repo !== null) void client.invalidateQueries({ queryKey: keys.repo(repo) });
              recordsChanged({ type: "reopen" });
            }
            gap.missed = true;
            onLink("open", 0);
          } else applyEvent(client, repo, type, data);
          alive();
        },
      });
    } catch (error) {
      // つなぎ直しても通らない失敗なら、すぐ落ちた扱いにして止める（ログインし直すときはインターフェースがログインの画面へ移す）
      if (isPortError(error) && FINAL.has(error.code)) {
        onLink("offline", Math.max(failures + 1, DOWN_AFTER));
        return;
      }
      // den に届かない・切れたのでなく、コンソールの不具合（通知の当て方など）なら出しておく。つなぎ直しは続ける
      if (!isPortError(error)) console.error("den からの通知を読めません", error);
    } finally {
      clearTimeout(timer);
      signal.removeEventListener("abort", stop);
      if (!signal.aborted) gap.missed = true;
    }
    if (signal.aborted) return;
    const wait = Math.min(RETRY_MS * 2 ** failures, RETRY_MAX_MS);
    failures++;
    onLink("offline", failures);
    await new Promise<void>((resolve) => {
      const cancel = () => { clearTimeout(t); resolve(); };
      const t = setTimeout(() => { signal.removeEventListener("abort", cancel); resolve(); }, wait);
      signal.addEventListener("abort", cancel, { once: true });
    });
    if (!signal.aborted) onLink("connecting", failures);
  }
}

/** 続けてこの回数つなげなければ、den から応答がないとみなす（つながらないときの帯を出す）。 */
export const DOWN_AFTER = 3;
