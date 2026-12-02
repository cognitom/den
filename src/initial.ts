/**
 * コンソールのページ（`/p/<人格の id>`）に埋め込む、最初の表示の内容。コンソールは開いた瞬間にこれで描き、ここに載せたリビジョンから変化の受け取り（`/api/events`）を始める。
 *
 * 載せるもの（内容は、コンソールが `/api/<ツール>` で同じ引数を渡したときと同じ答え。ツールの層の `callTool` で読む）:
 * - `versions`: 内容を読む前に読んだリビジョン（`PanelVersions`。SSE の `hello` と同じ形）。表示する人格がいなければ、den 全体のリビジョンの `started` と `personas` だけ。
 *   読めなければ空（コンソールはリビジョンを伝えずにつなぐ。届いた内容はそれぞれ自分のリビジョンを持つ）。
 * - `personas`: 人格の一覧（`list_personas`）。
 * - `persona`: 表示する人格の詳細と、最近の記録（`get_persona`）。
 * - `work`: 表示する人格のリポジトリの issue と PR（`list_work`）。
 * - `gone`: 表示する人格が一覧にいない。
 * - `calls`: コンソールが開いた直後に呼ぶツールの答え（`{ name, input, result }`）。詳細のタイムラインの初めの読み込み（アドレスの `at` の記録を中心にしたもの、
 *   なければ一番新しい記録を 1 件読み、その記録を中心にしたもの）。引数はコンソールと同じところ（panel/zoom.js の `zoomQueries`）から作る。
 *
 * 読めなかった段は載せず、ほかの段は載せる（コンソールは、載っていない内容を今と同じく変化の通知とツールで読む）。
 * `limitMs` を過ぎたか、呼び出しが切られたら（`signal`）、そこで読むのをやめ、それまでに読めた段だけを載せる。人格の一覧が読めていなければ何も載せない（null）。
 */
import { DenError } from "./errors.ts";
import type { Manager, PanelVersions } from "./manager.ts";
import { callTool } from "./tools.ts";
import { zoomQueries } from "../panel/zoom.js";

/** 埋め込む内容を読む時間の上限（ms）。過ぎたら、それまでに読めた段だけを埋め込む（ほかの段はコンソールがツールで読む）。 */
export const INITIAL_LIMIT_MS = 1500;

type Result = Record<string, unknown>;
export type InitialCall = { name: "get_persona"; input: Result; result: Result };

export type PanelInitial = {
  id: string;
  versions: Partial<PanelVersions>;
  personas: Result;
  persona: Result | null;
  work: Result | null;
  gone?: true;
  calls: InitialCall[];
};

/** 読んでいる途中の内容。段を読み終えるたびに書き足す。 */
type Draft = { versions: Partial<PanelVersions>; personas: Result | null; persona: Result | null; work: Result | null; gone: boolean; calls: InitialCall[] };

/** 読むのをやめた。 */
class Stopped extends Error {}

const notFound = (error: unknown) => error instanceof DenError && error.code === "not_found";

export type InitialOptions = {
  /** 読む時間の上限（ms）。既定は `INITIAL_LIMIT_MS`。 */
  limitMs?: number;
  /** 止められたら（呼び出しが切られた）、読むのをやめる。 */
  signal?: AbortSignal;
};

/**
 * コンソールのページ `id`（`owner/repo` も受ける）に埋め込む内容。at はアドレスの詳細の中心（記録の seq）。
 * 上限を過ぎたか止められたら、それまでに読めた段だけを返す（読んでいる途中の段は、次の呼び出しの前にやめる）。人格の一覧が読めていなければ null。
 */
export async function panelInitial(manager: Manager, id: string, at: number | null, options: InitialOptions = {}): Promise<PanelInitial | null> {
  const stop = new AbortController();
  const stopped = new Promise<void>((resolve) => stop.signal.addEventListener("abort", () => resolve(), { once: true }));
  const timer = setTimeout(() => stop.abort(), options.limitMs ?? INITIAL_LIMIT_MS);
  const cancel = () => stop.abort();
  options.signal?.addEventListener("abort", cancel, { once: true });
  if (options.signal?.aborted) stop.abort();
  const draft: Draft = { versions: {}, personas: null, persona: null, work: null, gone: false, calls: [] };
  try {
    await Promise.race([
      readInitial(manager, id, at, stop.signal, draft).catch((error) => {
        if (!(error instanceof Stopped)) console.error(`initial: ${id}:`, error);
      }),
      stopped,
    ]);
  } finally {
    clearTimeout(timer);
    options.signal?.removeEventListener("abort", cancel);
    // まだ読んでいる段は、この後に書き足しても使わない
    stop.abort();
  }
  if (!draft.personas) return null;
  const { versions, personas, persona, work, gone, calls } = draft;
  return { id, versions, personas, persona, work, ...(gone ? { gone: true as const } : {}), calls: [...calls] };
}

async function readInitial(manager: Manager, id: string, at: number | null, signal: AbortSignal, draft: Draft): Promise<void> {
  /** ツールを呼ぶ。やめたら、呼ばずに `Stopped` を投げる。 */
  const tool = (name: string, args: Result) => {
    if (signal.aborted) throw new Stopped();
    return callTool(manager, "panel", name, args);
  };
  /** 段を読み、読めたら書き足す。失敗したら記録して null（やめたときは、やめたまま投げる）。 */
  const stage = async <T>(name: string, run: () => Promise<T>, put: (value: T) => void = () => {}): Promise<T | null> => {
    try {
      const value = await run();
      if (signal.aborted) throw new Stopped();
      put(value);
      return value;
    } catch (error) {
      if (error instanceof Stopped) throw error;
      console.error(`initial: ${id}: ${name}:`, error);
      return null;
    }
  };

  // リビジョンは内容を読む前に読む（読んでいる間の変化は、コンソールがこのリビジョンからつないだときに den が送る）。いなければ null、読めなければ undefined
  const [found] = await Promise.all([
    manager.versions(id).then(
      (value) => value,
      (error) => {
        if (notFound(error)) return null;
        console.error(`initial: ${id}: versions:`, error);
        return undefined;
      },
    ),
    stage("personas", () => tool("list_personas", {}), (value) => {
      draft.personas = value;
    }),
  ]);
  if (signal.aborted) throw new Stopped();
  if (!draft.personas) return;
  if (found) draft.versions = found.versions;
  const listed = found ? Array.isArray(draft.personas.personas) && (draft.personas.personas as { id: string }[]).some((p) => p.id === found.id) : found === undefined;
  if (!listed) {
    draft.versions = found?.versions ?? manager.panelHead();
    draft.gone = true;
    return;
  }

  const putCall = (input: Result) => (result: Result) => {
    draft.calls.push({ name: "get_persona", input, result });
  };
  const latestInput = { id, events_only: true, ...zoomQueries.latest() };
  const readWork = (repo: string) =>
    stage("work", () => tool("list_work", { repo }), (value) => {
      draft.work = value;
    });
  // issue と PR（GitHub を待つことがある）は、ほかの段を待たせずに並べて読む。リポジトリはリビジョンから引く
  const work = found ? readWork(found.repo) : null;
  const [persona, latest] = await Promise.all([
    stage("persona", () => tool("get_persona", { id }), (value) => {
      draft.persona = value;
    }),
    at === null ? stage("latest", () => tool("get_persona", latestInput), putCall(latestInput)) : Promise.resolve(null),
  ]);
  // 詳細の中心は、アドレスの at か、一番新しい記録を 1 件読んだ答えの記録（コンソールも同じ答えで中心を決める）
  const center = at ?? (latest ? (eventsOf(latest)[0]?.seq ?? null) : null);
  await Promise.all([
    // リビジョンを読めなければ、リポジトリは詳細から引く
    work ?? (persona && typeof persona.repo === "string" ? readWork(persona.repo) : null),
    ...(center === null
      ? []
      : zoomQueries.around(center).map((query: Result) => {
          const input = { id, events_only: true, ...query };
          return stage("calls", () => tool("get_persona", input), putCall(input));
        })),
  ]);
}

const eventsOf = (result: Result) => (Array.isArray(result.events) ? (result.events as { seq: number }[]) : []);
