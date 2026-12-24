/**
 * コンソールへの変化の送り出し（HTTP サーバーの `GET /api/events`）。SSE（Server-Sent Events）で、変わった内容そのものを送る。
 *
 * 送るもの（`event:` の名前と、`data:` の JSON）:
 * - `hello`: つないだ直後に 1 回だけ。`{ heartbeat, versions, home }`。heartbeat は合図の間隔（ms）、versions は今のリビジョン（`PanelVersions`。
 *   ホームか、リポジトリがなければ、den 全体のリビジョンの `started` と `personas` だけ）、home は今のホームのリビジョン（`HomeVersions`。読めなければ null）。
 * - `home`: コンソールのホーム（`list_timeline`・`list_working_issues`）のリビジョン（`HomeVersions`）。hello の後に変わったときに送る。表示するリポジトリによらず送る。
 *   コンソールは、持っているリビジョンと違えばホームを読み直す。
 * - `personas`: 人格の一覧（`list_personas` の結果）。内容が変わったときに送る。表示するリポジトリによらず送る。
 *
 * リポジトリを指定してつないだら、次も送る:
 * - `repo`: 記録の追加と書き換え（`RepoChanges`）。`{ repo, after, events, more, updated, edits, versions }`。`after` が数なら、その seq より後の差分で、
 *   `events` は足した記録、`updated` は前に送ったメッセージの記録の新しい内容（届き方か送り主が変わったもの。同じ seq を置き換える）、`edits` は書き換え
 *   （書き足したタイトル、メッセージの要約とフラグ。`[{ seq, rev, ...新しい値 }]`。`title`、または `digest`・`act`・`flagged_at`・`flaggable` で、null はフィールドを外す）。
 *   null なら差分を出せず、一番新しいものから送った（コンソールは持っている記録を置き換える。`more` はそれより古い記録があるか）。
 *   記録と書き換えとリビジョン（`versions`）は同時に読んで 1 つで送るので、コンソールは最後に届いた `versions` を伝えてつなぎ直せば、抜けも重なりもない。
 *   つないだ直後に 1 回送り（差分が空でも）、その後は変わったときに送る。
 * - `work`: リポジトリの issue と PR（`list_work` の結果）。リビジョン（`work_rev`）が変わったときに送る。
 * - `gone`: リポジトリが `repos.json` にない。`{ repo }`。いなくなったときに 1 回送る。戻ったら、また初めから送る。
 *
 * つないだ直後は、コンソールが伝えたリビジョン（`since`）からの差分を送る。差分を出せないもの（リビジョンがない、den を起動し直した）は今の内容を送る。
 * 人格の一覧は、コンソールが同じ den（`started`）の同じリビジョン（`personas`）を持っていれば送らず、リビジョンに出ない値は `refreshMs` ごとの確かめで送る。持っていなければ、つなぐたびに今の内容を送る。
 * 変化の通知（`Manager.subscribe`）を受けたら、少しまとめてから送り出し、`refreshMs` ごとにも内容を確かめる（リビジョンに出ない値）。
 * 人格の一覧は、すべての接続で同じなので 1 つを作って配る。作り直すのは、一覧のリビジョンが進んだときと、`refreshMs` ごとの確かめのときだけ。
 * トランスクリプトへの書き込みの見張りで最終活動とコンテキストの使用量を読み直したら（`TranscriptDesk.liveActivity`）、作り直さずに、作ってある一覧に重ねて送る。
 * `heartbeatMs` ごとに、空の合図（SSE のコメント行）を送る。
 */
import { DenError } from "../state/errors.ts";
import { type HomeVersions, PANEL_VERSION_KEYS, type PanelVersions } from "../desk/event-desk.ts";
import type { Manager } from "../manager.ts";
import type { PersonaSummary } from "../desk/persona-desk.ts";
import type { TranscriptDesk } from "../desk/transcript-desk.ts";

/** 空の合図の間隔。 */
export const HEARTBEAT_MS = 15_000;
/** リビジョンに出ない値（最終活動など）を確かめ直す間隔。 */
export const REFRESH_MS = 30_000;
/** 変化の通知を受けてから送り出すまでの間。続けて届く通知（記録を何件も足すなど）を 1 回にまとめる。 */
export const SETTLE_MS = 100;

/** コンソールが持っている内容のリビジョン。持っていないものは省く。 */
export type StreamSince = Partial<PanelVersions>;

export type StreamOptions = {
  heartbeatMs?: number;
  refreshMs?: number;
  settleMs?: number;
  /** 止められたら（呼び出しが切られた）、送り出しを止める。 */
  signal?: AbortSignal;
};

/** クエリのリビジョン（`started`・`personas`・`events`・`event_edits`・`work`）。整数でなければ `invalid`。 */
export function sinceOf(params: URLSearchParams): StreamSince {
  const since: StreamSince = {};
  for (const key of PANEL_VERSION_KEYS) {
    const raw = params.get(key);
    if (raw === null || raw === "") continue;
    const value = Number(raw);
    if (!/^-?\d+$/.test(raw) || !Number.isSafeInteger(value)) throw new DenError("invalid", `${key} は整数です`);
    since[key] = value;
  }
  return since;
}

const HEADERS = {
  "Content-Type": "text/event-stream; charset=utf-8",
  // 中継（tailscale serve など）にも溜め込ませず、書き換えさせない
  "Cache-Control": "no-cache, no-transform",
  "X-Accel-Buffering": "no",
  "X-Content-Type-Options": "nosniff",
};

type PersonaList = { daemon: Awaited<ReturnType<Manager["daemon"]>>; personas: PersonaSummary[] };
/** 作った人格の一覧。rev は作り始めたときの一覧のリビジョン、key は送る JSON（接続ごとに作り直さずに比べる）。 */
type SharedList = { rev: number; list: PersonaList; key: string };

/** den ごとの、作った人格の一覧。すべての接続で使い回す。activity は重ねた最終活動とコンテキストの使用量のリビジョン（`TranscriptDesk.liveActivity`）。 */
const lists = new WeakMap<Manager, { rev: number; activity: number; at: number; value: Promise<SharedList> }>();

/** 人格の一覧。一覧のリビジョンが同じで、作ってから maxAge たっていなければ、作ったものを返す。 */
function sharedList(manager: Manager, maxAge: number): Promise<SharedList> {
  const rev = manager.panelHead().personas;
  const now = Date.now();
  const { rev: activity, rows } = manager.transcriptDesk.liveActivity();
  const held = lists.get(manager);
  const usable = held && held.rev === rev && now - held.at < maxAge ? held : null;
  if (usable && usable.activity === activity) return usable.value;
  const value = (async () => {
    // 一覧がまだ使えれば、作った後に読み直した最終活動とコンテキストの使用量だけを重ねる（作り直すと claude agents を呼ぶ）
    const list = usable ? withActivity((await usable.value).list, rows, usable.activity) : { daemon: await manager.daemon(), personas: await manager.personaDesk.list() };
    return { rev, list, key: JSON.stringify(list) };
  })();
  // 重ねただけなら、作った時刻はそのまま（確かめ直しを遅らせない）
  lists.set(manager, { rev, activity, at: usable?.at ?? now, value });
  // 作れなかったら、次の送り出しで作り直す
  value.catch(() => {
    if (lists.get(manager)?.value === value) lists.delete(manager);
  });
  return value;
}

/** 一覧に、`since` より後に読み直した最終活動とコンテキストの使用量を重ねる。セッションが違う行には重ねない。 */
function withActivity(list: PersonaList, rows: ReturnType<TranscriptDesk["liveActivity"]>["rows"], since: number): PersonaList {
  return {
    ...list,
    personas: list.personas.map((persona) => {
      const row = rows.get(persona.id);
      if (!row || row.rev <= since || row.session_id !== persona.session_id) return persona;
      return { ...persona, last_active: row.last_active, context_usage: row.context_usage };
    }),
  };
}

/** den ごとの、作ったホームのリビジョン。gen は作り始めたときの変化の通知の世代。すべての接続で使い回す。 */
const homes = new WeakMap<Manager, { gen: number; at: number; value: Promise<HomeVersions> }>();

/** ホームのリビジョン。変化の通知の世代が同じで、作ってから maxAge たっていなければ、作ったものを返す（通知 1 回につき 1 度だけ作る）。 */
function sharedHome(manager: Manager, maxAge: number): Promise<HomeVersions> {
  const gen = manager.changeGeneration();
  const now = Date.now();
  const held = homes.get(manager);
  if (held && held.gen === gen && now - held.at < maxAge) return held.value;
  const value = Promise.resolve().then(() => manager.eventDesk.homeVersions());
  homes.set(manager, { gen, at: now, value });
  // 作れなかったら、次の送り出しで作り直す
  value.catch(() => {
    if (homes.get(manager)?.value === value) homes.delete(manager);
  });
  return value;
}

const notFound = (error: unknown) => error instanceof DenError && error.code === "not_found";

/**
 * リポジトリ `target`（短縮名か `owner/repo`）のコンソールに変化を送る SSE の応答。リポジトリがなくても、人格の一覧を送り、`gone` で伝える。
 * `target` が null ならコンソールのホーム。人格の一覧とホームのリビジョンだけを送る（`gone` も送らない）。
 * レスポンスのボディは、`signal` が止められるか、読む側が切るまで続く。
 */
export function panelStream(manager: Manager, target: string | null, since: StreamSince, options: StreamOptions = {}): Response {
  const scope = target ?? "home"; // ログに残す名前
  const heartbeatMs = options.heartbeatMs ?? HEARTBEAT_MS;
  const refreshMs = options.refreshMs ?? REFRESH_MS;
  const settleMs = options.settleMs ?? SETTLE_MS;
  const encoder = new TextEncoder();
  let stop = () => {};

  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      let closed = false;
      const write = (text: string) => {
        if (closed) return;
        try {
          controller.enqueue(encoder.encode(text));
        } catch {
          close();
        }
      };
      const send = (event: string, data: unknown) => write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);

      // 送った内容のマーク。差分はここから出す
      const sameStart = since.started === manager.panelHead().started;
      const cursor = {
        personas: null as string | null,
        gone: false,
        work: sameStart ? (since.work ?? null) : null,
        // hello で送ったホームのリビジョン（JSON）
        home: null as string | null,
        // リポジトリ 1 つ分の記録の、送ったリビジョン。起動し直した den には前の書き換えのリビジョンがないので、差分を出さずに送り直す
        repo: sameStart && since.events !== undefined && since.event_edits !== undefined ? { events: since.events, event_edits: since.event_edits } : null,
        repoSent: false,
      };

      let ready = false;
      let running = false;
      let again = false;
      let forceAgain = false;
      let settle: ReturnType<typeof setTimeout> | null = null;

      /** 段ごとに送る。1 つの段が失敗しても、ほかの段は送る（失敗した段は、次の通知か確かめ直しで送る）。 */
      async function stage(name: string, run: () => Promise<void>): Promise<void> {
        try {
          await run();
        } catch (error) {
          console.error(`events: ${scope}: ${name}:`, error);
        }
      }

      async function pushOnce(force: boolean): Promise<void> {
        // ホームのリビジョンは、表示するリポジトリによらず送る
        await stage("home", async () => {
          const home = await sharedHome(manager, force ? refreshMs / 2 : Infinity);
          const key = JSON.stringify(home);
          if (key === cursor.home) return;
          send("home", home);
          cursor.home = key;
        });
        const shared = await sharedList(manager, force ? refreshMs / 2 : Infinity);
        // コンソールが同じ den の同じリビジョンの一覧を持っていれば（ページに埋め込んだ一覧など）、つないだ直後には送らない。
        // リビジョンに出ない値（最終活動など）は、確かめ直し（refreshMs）で一覧を作り直したときに送る
        if (cursor.personas === null && sameStart && since.personas === shared.rev) cursor.personas = shared.key;
        if (shared.key !== cursor.personas) {
          send("personas", shared.list);
          cursor.personas = shared.key;
        }
        // ホームでは、リポジトリの内容を送らない
        if (target !== null) await pushTeam(target);
      }

      /** リポジトリ 1 つ分の記録の差分と、issue と PR を送る。リポジトリがなければ `gone` を 1 回送り、戻ったら初めから送る。 */
      async function pushTeam(name: string): Promise<void> {
        const found = await manager.eventDesk.repoVersions(name).catch((error) => {
          if (notFound(error)) return null;
          throw error;
        });
        if (!found) {
          if (!cursor.gone) send("gone", { repo: name });
          cursor.gone = true;
          cursor.repo = null;
          cursor.repoSent = false;
          cursor.work = null;
          return;
        }
        cursor.gone = false;
        const { repo, versions: v } = found;
        await stage("repo", async () => {
          // den 全体のリビジョンが送ったときのままなら、読まない
          if (cursor.repoSent && cursor.repo?.events === v.events && cursor.repo.event_edits === v.event_edits) return;
          const changes = await manager.eventDesk.repoChanges(name, cursor.repo);
          // ほかのリポジトリの記録だけが増えたときは送らない
          if (!cursor.repoSent || changes.after === null || changes.events.length > 0 || changes.updated.length > 0 || changes.edits.length > 0) send("repo", changes);
          cursor.repo = { events: changes.versions.events, event_edits: changes.versions.event_edits };
          cursor.repoSent = true;
        });
        await stage("work", async () => {
          if (cursor.work === v.work) return;
          const work = await manager.issueDesk.work(repo);
          send("work", work);
          cursor.work = work.work_rev;
        });
      }

      /** 送り出す。force は確かめ直し（作ってから時間のたった一覧を作り直す）。走っている間に頼まれたら、終わった後にもう 1 回。 */
      async function push(force = false): Promise<void> {
        // hello を送るまでは送らない（送った後に初めの内容を送る）
        if (closed || !ready) return;
        if (running) {
          again = true;
          forceAgain ||= force;
          return;
        }
        running = true;
        let next = force;
        try {
          do {
            again = false;
            try {
              await pushOnce(next);
            } catch (error) {
              // 読めなかった分は、次の通知か確かめ直しで送る
              console.error(`events: ${scope}:`, error);
            }
            next = forceAgain;
            forceAgain = false;
          } while (again && !closed);
        } finally {
          running = false;
        }
      }

      const schedule = () => {
        if (closed || settle) return;
        settle = setTimeout(() => {
          settle = null;
          void push();
        }, settleMs);
      };

      const unsubscribe = manager.subscribe(schedule);
      const heartbeat = setInterval(() => write(":\n\n"), heartbeatMs);
      const refresh = setInterval(() => void push(true), refreshMs);
      function close() {
        if (closed) return;
        closed = true;
        unsubscribe();
        clearInterval(heartbeat);
        clearInterval(refresh);
        if (settle) clearTimeout(settle);
        try {
          controller.close();
        } catch {
          // 読む側がもう切った
        }
      }
      stop = close;
      options.signal?.addEventListener("abort", close, { once: true });
      // ヘッダーをすぐ送り出す（中継が溜め込まずに流すかも、ここで分かる）
      write(": den\n\n");
      // hello はつないだときに 1 回だけ送り、その後に初めの内容を送る
      void (async () => {
        let versions: Partial<PanelVersions> = manager.panelHead();
        try {
          if (target !== null) versions = (await manager.eventDesk.repoVersions(target)).versions;
        } catch (error) {
          if (!notFound(error)) console.error(`events: ${scope}:`, error);
        }
        const home = await Promise.resolve()
          .then(() => sharedHome(manager, Infinity))
          .catch((error) => {
          console.error(`events: ${scope}: home:`, error);
          return null;
        });
        if (home) cursor.home = JSON.stringify(home);
        send("hello", { heartbeat: heartbeatMs, versions, home });
        ready = true;
        await push();
      })();
    },
    cancel() {
      stop();
    },
  });
  return new Response(body, { headers: HEADERS });
}
