/**
 * コンソールへの変化の送り出し（HTTP サーバーの `GET /api/events`）。SSE（Server-Sent Events）で、変わった内容そのものを送る。
 *
 * 送るもの（`event:` の名前と、`data:` の JSON）:
 * - `hello`: つないだ直後に 1 回だけ。`{ heartbeat, versions, home }`。heartbeat は合図の間隔（ms）、versions は今のリビジョン（`PanelVersions`。
 *   表示する人格がいなければ、den 全体のリビジョンの `started` と `personas` だけ）、home は今のホームのリビジョン（`HomeVersions`。読めなければ null）。
 * - `home`: コンソールのホーム（`list_timeline`・`list_working_issues`）のリビジョン（`HomeVersions`）。hello の後に変わったときに送る。表示する人格によらず送る。
 *   コンソールは、持っているリビジョンと違えばホームを読み直す。
 * - `personas`: 人格の一覧（`list_personas` の結果）。内容が変わったときに送る。表示する人格によらず送る。
 * - `persona`: 表示している人格の詳細と、新しい記録（`get_persona` の結果に `after` を足したもの）。
 *   after は記録を絞った seq（その seq より新しいものだけ）。null なら、絞らずに一番新しいものから送った（コンソールは持っている記録を置き換える）。
 *   新しい記録があるとき、詳細（コンテキストの使用量、マージ権、状態など）が変わったときに送る。
 * - `gone`: 表示する人格が一覧にいない（おいとました、もういない）。`{ id }`。いなくなったときに 1 回送る。戻ったら、また `persona` を送る。
 * - `edits`: 記録の書き換え（書き足したタイトル、メッセージの要約とフラグ）。`{ event_edits, edits }`。edits は `[{ seq, rev, ...新しい値 }]`
 *   （`title`、または `digest`・`act`・`flagged_at`・`flaggable`。null はフィールドを外す）。覚えている分で出せなければ null（コンソールは記録を読み直す）。
 * - `work`: 表示している人格のリポジトリの issue と PR（`list_work` の結果）。リビジョン（`work_rev`）が変わったときに送る。
 *
 * つないだ直後は、コンソールが伝えたリビジョン（`since`）からの差分を送る。差分を出せないもの（リビジョンがない、den を起動し直した）は今の内容を送る。
 * 人格の詳細は、つなぐたびに今の内容を送る（最終活動とコンテキストの使用量はリビジョンを変えずに動く）。人格の一覧は、コンソールが同じ den（`started`）の同じリビジョン（`personas`）を
 * 持っていれば送らず、リビジョンに出ない値は `refreshMs` ごとの確かめで送る。持っていなければ、つなぐたびに今の内容を送る。
 * 変化の通知（`Manager.subscribe`）を受けたら、少しまとめてから送り出し、`refreshMs` ごとにも内容を確かめる（リビジョンに出ない値）。
 * 人格の一覧は、すべての接続で同じなので 1 つを作って配る。作り直すのは、一覧のリビジョンが進んだときと、`refreshMs` ごとの確かめのときだけ。
 * `heartbeatMs` ごとに、空の合図（SSE のコメント行）を送る。
 */
import { DenError } from "./errors.ts";
import { type HomeVersions, type Manager, PANEL_VERSION_KEYS, type PanelVersions, type PersonaSummary } from "./manager.ts";

/** 空の合図の間隔。 */
export const HEARTBEAT_MS = 15_000;
/** リビジョンに出ない値（最終活動、コンテキストの使用量）を確かめ直す間隔。 */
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

/** den ごとの、作った人格の一覧。すべての接続で使い回す。 */
const lists = new WeakMap<Manager, { rev: number; at: number; value: Promise<SharedList> }>();

/** 人格の一覧。一覧のリビジョンが同じで、作ってから maxAge たっていなければ、作ったものを返す。 */
function sharedList(manager: Manager, maxAge: number): Promise<SharedList> {
  const rev = manager.panelHead().personas;
  const now = Date.now();
  const held = lists.get(manager);
  if (held && held.rev === rev && now - held.at < maxAge) return held.value;
  const value = (async () => {
    const list = { daemon: await manager.daemon(), personas: await manager.list() };
    return { rev, list, key: JSON.stringify(list) };
  })();
  lists.set(manager, { rev, at: now, value });
  // 作れなかったら、次の送り出しで作り直す
  value.catch(() => {
    if (lists.get(manager)?.value === value) lists.delete(manager);
  });
  return value;
}

/** den ごとの、作ったホームのリビジョン。gen は作り始めたときの変化の通知の世代。すべての接続で使い回す。 */
const homes = new WeakMap<Manager, { gen: number; at: number; value: Promise<HomeVersions> }>();

/** ホームのリビジョン。変化の通知の世代が同じで、作ってから maxAge たっていなければ、作ったものを返す（通知 1 回につき 1 度だけ作る）。 */
function sharedHome(manager: Manager, maxAge: number): Promise<HomeVersions> {
  const gen = manager.changeGeneration();
  const now = Date.now();
  const held = homes.get(manager);
  if (held && held.gen === gen && now - held.at < maxAge) return held.value;
  const value = Promise.resolve().then(() => manager.homeVersions());
  homes.set(manager, { gen, at: now, value });
  // 作れなかったら、次の送り出しで作り直す
  value.catch(() => {
    if (homes.get(manager)?.value === value) homes.delete(manager);
  });
  return value;
}

const notFound = (error: unknown) => error instanceof DenError && error.code === "not_found";

/**
 * 人格 `id`（`owner/repo` も受ける）のコンソールに変化を送る SSE の応答。人格がいなくても、人格の一覧を送り、`gone` で伝える。
 * `id` が null ならコンソールのホーム。人格の一覧とホームのリビジョンだけを送る（`gone` も送らない）。
 * レスポンスのボディは、`signal` が止められるか、読む側が切るまで続く。
 */
export function panelStream(manager: Manager, id: string | null, since: StreamSince, options: StreamOptions = {}): Response {
  const heartbeatMs = options.heartbeatMs ?? HEARTBEAT_MS;
  const refreshMs = options.refreshMs ?? REFRESH_MS;
  const settleMs = options.settleMs ?? SETTLE_MS;
  const encoder = new TextEncoder();
  let stop = () => {};

  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      let closed = false;
      // 表示する人格。コンソールが渡した id（owner/repo も）は覚えておき、一覧に行がなくなったらそこから引き直す
      let persona = id ?? "home";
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
        detail: null as string | null,
        personaSent: false,
        gone: false,
        // 前に詳細を作ったときの一覧の行と、人格のリビジョン（どちらも変わっていなければ、確かめ直しのとき以外は作り直さない）
        summary: null as PersonaSummary | null,
        versions: null as string | null,
        // コンソールが渡した id を最後に引き直したときの、一覧のリビジョン（表示する人格がいない間は、一覧のリビジョンが進んだときだけ引き直す）
        lookedRev: null as number | null,
        events: since.events ?? null,
        // 起動し直した den には、前の書き換えのリビジョンがない。-1 は「覚えている分で出せない」になる
        edits: since.event_edits === undefined ? null : sameStart ? since.event_edits : -1,
        work: sameStart ? (since.work ?? null) : null,
        // hello で送ったホームのリビジョン（JSON）
        home: null as string | null,
      };

      let ready = false;
      let running = false;
      let again = false;
      let forceAgain = false;
      let settle: ReturnType<typeof setTimeout> | null = null;

      /**
       * 一覧の中の、表示する人格の行。一覧に行がなければ、コンソールが渡した id から引き直す（owner/repo のメインが替わった）。
       * 引き直すのは、一覧のリビジョンが前に引き直したときから進んだときだけ。いなければ null。
       */
      async function summaryOf({ rev, list }: SharedList): Promise<PersonaSummary | null> {
        const row = list.personas.find((p) => p.id === persona);
        if (row) return row;
        if (cursor.lookedRev === rev) return null;
        cursor.lookedRev = rev;
        const found = await manager.versions(id!).catch((error) => {
          if (notFound(error)) return null;
          throw error;
        });
        if (!found) return null;
        persona = found.id;
        return list.personas.find((p) => p.id === persona) ?? null;
      }

      /** 段ごとに送る。1 つの段が失敗しても、ほかの段は送る（失敗した段は、次の通知か確かめ直しで送る）。 */
      async function stage(name: string, run: () => Promise<void> | void): Promise<boolean> {
        try {
          await run();
          return true;
        } catch (error) {
          console.error(`events: ${persona}: ${name}:`, error);
          return false;
        }
      }

      async function pushOnce(force: boolean): Promise<void> {
        // ホームのリビジョンは、表示する人格によらず送る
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
        // ホームでは、表示する人格の内容を送らない
        if (id === null) return;
        const summary = await summaryOf(shared);
        if (!summary) {
          if (!cursor.gone) send("gone", { id: persona });
          cursor.gone = true;
          cursor.detail = null;
          cursor.summary = null;
          return;
        }
        cursor.gone = false;
        const { versions: v, repo } = await manager.personaVersions(summary.id);
        // 人格のリビジョンも一覧の行も変わっていなければ、確かめ直しのとき以外は作り直さない（送るものがない）
        const versionsKey = JSON.stringify(v);
        if (!force && cursor.personaSent && summary === cursor.summary && versionsKey === cursor.versions) return;
        const sent = [
          await stage("persona", () => pushPersona(summary, v)),
          await stage("work", async () => {
            if (cursor.work === v.work) return;
            const work = await manager.work(repo);
            send("work", work);
            cursor.work = work.work_rev;
          }),
        ];
        // 送れなかった段があれば、次の通知で作り直す
        cursor.summary = sent.every(Boolean) ? summary : null;
        cursor.versions = sent.every(Boolean) ? versionsKey : null;
      }

      async function pushPersona(summary: PersonaSummary, v: PanelVersions): Promise<void> {
        let detail = await manager.detailFrom(summary, cursor.events === null ? {} : { after: cursor.events });
        let after = cursor.events;
        // den の記録が、送った一番新しい seq より前で終わっている（表を作り直した）。絞らずに送り直す
        if (after !== null && (detail.events_range.newest ?? 0) < after) {
          detail = await manager.detailFrom(summary);
          after = null;
        }
        const { events, events_more: _more, events_range: _range, versions: _versions, ...rest } = detail;
        const detailKey = JSON.stringify(rest);
        if (!cursor.personaSent || events.length > 0 || after === null || detailKey !== cursor.detail) {
          send("persona", { ...detail, after });
          cursor.personaSent = true;
        }
        cursor.detail = detailKey;
        cursor.events = Math.max(after ?? 0, events[0]?.seq ?? 0, after === null ? detail.versions.events : 0);
        if (cursor.edits === null) cursor.edits = v.event_edits;
        else if (cursor.edits !== v.event_edits) {
          send("edits", { event_edits: v.event_edits, edits: await manager.editsSince(summary.id, cursor.edits) });
          cursor.edits = v.event_edits;
        }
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
              console.error(`events: ${persona}:`, error);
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
        if (id !== null) try {
          const found = await manager.versions(id);
          persona = found.id;
          versions = found.versions;
        } catch (error) {
          if (!notFound(error)) console.error(`events: ${id}:`, error);
        }
        const home = await Promise.resolve()
          .then(() => sharedHome(manager, Infinity))
          .catch((error) => {
          console.error(`events: ${id}: home:`, error);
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
