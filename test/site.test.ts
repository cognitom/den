// HTTP サーバー（src/site.ts）。認証、ページ、ETag、HEAD。
import { afterEach, beforeEach, expect, mock, spyOn, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AuthStore } from "../src/auth-store.ts";
import { DenError } from "../src/errors.ts";
import type { Manager } from "../src/manager.ts";
import { BG, HALT_SCRIPT, LARGE_SCREEN_SCRIPT, LOGIN_STYLE, NAVIGATION_LIMIT_MS, OFFLINE_PAGE, PANEL_HEAD, SERVICE_WORKER, SW_SCRIPT, TITLEBAR, TITLEBAR_STYLE } from "../src/site-page.ts";
import { Site, siteOrigin, webPort } from "../src/site.ts";
import { codeAt, encodeBase32 } from "../src/totp.ts";

const ORIGIN = "https://den.example.ts.net:7443";
const SECRET = encodeBase32(Buffer.from("12345678901234567890"));

let clock: number;
let store: AuthStore;
let site: Site;
let saves: number;
let ids: string[];
const VERSIONS = { started: 1, personas: 1, events: 0, event_edits: 0, work: 0 };
const manager = {
  list: async () => ids.map((id) => ({ id })),
  daemon: async () => ({ max_online: 10 }),
  versions: async (id: string) => {
    if (!ids.includes(id)) throw new DenError("not_found", `人格が見つかりません: ${id}`);
    return { id, repo: "den", versions: VERSIONS };
  },
  repoVersions: async (repo: string) => {
    if (repo !== "den") throw new DenError("not_found", `リポジトリが見つかりません: ${repo}`);
    return { repo, versions: VERSIONS };
  },
  repoChanges: async (repo: string) => ({ repo, after: null, events: [], more: false, updated: [], edits: [], versions: { started: 1, events: 0, event_edits: 0 } }),
  panelHead: () => ({ started: 1, personas: 1 }),
  changeGeneration: () => 0,
  homeVersions: async () => ({ started: 1, events: 0, event_edits: 0, work: 0, personas: 1, working: 0 }),
  work: async (repo: string) => ({ repo, work_rev: 0, title: "</script><b>" }),
  eventsOf: async (id: string) => ({ id, events: [], events_more: false, events_range: { oldest: null, newest: null }, versions: { events: 0, event_edits: 0 } }),
  subscribe: () => () => {},
  addRepo: async (repo: string, dir: string) => ({ name: "den", repo, path: dir, cloned: true }),
  cloneRepo: async (name: string) => ({ name, present: true }),
} as unknown as Manager;

let dir: string;
beforeEach(async () => {
  clock = 1_800_000_000_000;
  ids = ["den--b", "den", "abc"];
  dir = await mkdtemp(join(tmpdir(), "den-site-"));
  store = AuthStore.create(join(dir, "auth.json"), await Bun.password.hash("pw"), SECRET);
  saves = 0;
  const save = store.save.bind(store);
  store.save = async () => { saves++; await save(); };
  site = new Site({ manager, auth: store, origin: ORIGIN, now: () => clock });
});
afterEach(() => rm(dir, { recursive: true, force: true }));

const call = (path: string, init: RequestInit = {}) => site.handle(new Request(`http://127.0.0.1${path}`, init));
const code = () => codeAt(SECRET, Math.floor(clock / 30_000));
const login = (password = "pw", totp = code()) =>
  call("/login", { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ password, totp }).toString() });

/** ログインして cookie のヘッダーを返す。 */
async function session(): Promise<string> {
  const response = await login();
  expect(response.status).toBe(303);
  const cookie = response.headers.get("set-cookie")!;
  expect(cookie).toMatch(/^__Host-den=[\w-]+; HttpOnly; Secure; SameSite=Lax; Path=\/; Max-Age=7776000$/);
  return cookie.split(";")[0]!;
}

test("リクエストごとに受けた時刻・web・メソッド・パス・ステータスコード・所要時間・User-Agent を 1 行出す", async () => {
  const lines: string[] = [];
  const spy = spyOn(console, "log").mockImplementation((...args: unknown[]) => void lines.push(args.join(" ")));
  try {
    await call("/health?token=x", { headers: { "User-Agent": "Mozilla/5.0" } });
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/^\d{4}-\d\d-\d\dT\S+Z web GET \/health 200 \d+ms Mozilla\/5\.0$/);

    const cookie = await session();
    const list = (headers: Record<string, string>) =>
      call("/api/list_personas", { method: "POST", headers: { Origin: ORIGIN, "Content-Type": "application/json", ...headers }, body: "{}" });
    lines.length = 0;
    expect((await list({ Cookie: cookie })).status).toBe(200);
    expect((await list({})).status).toBe(401);
    expect(lines).toHaveLength(2);
    expect(lines[0]).toMatch(/ web POST \/api\/list_personas 200 \d+ms -$/);
    expect(lines[1]).toMatch(/ web POST \/api\/list_personas 401 \d+ms -$/);
    expect(lines.join("\n")).not.toContain(cookie);
  } finally {
    spy.mockRestore();
  }
});

test("/api/add_repo と /api/clone_repo だけ、ログインしていればアイドル切断を外す（clone を待つため）", async () => {
  const cookie = await session();
  const timeouts: Array<[string, number]> = [];
  const server = { timeout: (request: Request, seconds: number) => void timeouts.push([new URL(request.url).pathname, seconds]) };
  const post = (path: string, headers: Record<string, string>, body: object) =>
    site.handle(new Request(`http://127.0.0.1${path}`, { method: "POST", headers: { Origin: ORIGIN, "Content-Type": "application/json", ...headers }, body: JSON.stringify(body) }), server);
  expect((await post("/api/add_repo", {}, { repo: "o/den", dir: "~/p/den" })).status).toBe(401);
  expect((await post("/api/list_personas", { Cookie: cookie }, {})).status).toBe(200);
  expect(timeouts).toEqual([]);
  expect((await post("/api/add_repo", { Cookie: cookie }, { repo: "o/den", dir: "~/p/den" })).status).toBe(200);
  expect(timeouts).toEqual([["/api/add_repo", 0]]);
  expect((await post("/api/clone_repo", { Cookie: cookie }, { name: "den" })).status).toBe(200);
  expect(timeouts).toEqual([["/api/add_repo", 0], ["/api/clone_repo", 0]]);
});

test("/api/events は cookie で確かめ、GET だけを受け、Origin が付いていれば自分のサイトのものだけ。リビジョンが整数でなければ 400。ないリポジトリは gone で伝える", async () => {
  const cookie = await session();
  const events = (query: string, init: RequestInit = {}) => call(`/api/events${query}`, { ...init, headers: { Cookie: cookie, ...(init.headers as Record<string, string>) } });
  expect((await call("/api/events?repo=den")).status).toBe(401);
  expect((await events("?repo=den", { method: "POST" })).status).toBe(405);
  expect((await events("?repo=den", { headers: { Origin: "https://evil.example" } })).status).toBe(403);
  expect((await events("?events=1.5")).status).toBe(400);
  expect((await events("?repo=den&events=1.5")).status).toBe(400);
  // repo がなければコンソールのホーム。人格の一覧とホームのリビジョンを送り、gone は送らない
  const homeStop = new AbortController();
  const home = await events("", { signal: homeStop.signal });
  expect(home.status).toBe(200);
  const homeRead = home.body!.getReader();
  let homeText = "";
  while (!homeText.includes("event: personas")) homeText += new TextDecoder().decode((await homeRead.read()).value);
  expect(homeText).toContain("event: hello");
  expect(homeText).not.toContain("event: gone");
  homeStop.abort();
  await homeRead.cancel();
  expect((await events("?repo=den&work=x")).status).toBe(400);
  // ないリポジトリでもつなぐ（人格の一覧を送り、ないことを gone で伝える）
  const gone = new AbortController();
  const nope = await events("?repo=nope", { signal: gone.signal });
  expect(nope.status).toBe(200);
  const read = nope.body!.getReader();
  let text = "";
  while (!text.includes("event: gone")) text += new TextDecoder().decode((await read.read()).value);
  expect(text).toContain('event: gone\ndata: {"repo":"nope"}');
  gone.abort();
  await read.cancel();
  const controller = new AbortController();
  const open = await events("?repo=den&events=3", { headers: { Origin: ORIGIN }, signal: controller.signal });
  expect(open.status).toBe(200);
  expect(open.headers.get("content-type")).toBe("text/event-stream; charset=utf-8");
  expect(open.headers.get("cache-control")).toBe("no-cache, no-transform");
  const reader = open.body!.getReader();
  expect(new TextDecoder().decode((await reader.read()).value)).toBe(": den\n\n");
  controller.abort();
  await reader.cancel();
});

test("DEN_WEB_PORT が 1〜65535 の数でなければ 7812。Origin は公開の URL のホストの 7443", () => {
  expect(webPort(undefined)).toBe(7812);
  expect(webPort("")).toBe(7812);
  expect(webPort("abc")).toBe(7812);
  expect(webPort("0")).toBe(7812);
  expect(webPort("99999")).toBe(7812);
  expect(webPort("65535")).toBe(65535);
  expect(webPort("7900")).toBe(7900);
  expect(siteOrigin("den.example.ts.net")).toBe(ORIGIN);
  expect(siteOrigin("Den.Example.ts.net")).toBe(ORIGIN);
  for (const bad of ["", "https://den.example.ts.net", "den.example.ts.net:443", "den.example.ts.net/x", "a b"]) expect(siteOrigin(bad)).toBeNull();
});

test("/health、ログインの画面、manifest、アイコンは cookie なしで開ける", async () => {
  expect(await (await call("/health")).json()).toEqual({ ok: true });
  const page = await call("/login");
  expect(page.status).toBe(200);
  const text = await page.text();
  expect(text).toContain('action="/login"');
  expect(page.headers.get("referrer-policy")).toBe("same-origin");
  // ログインの画面でも service worker を置く
  expect(text).toContain(SW_SCRIPT);
  // ホーム画面のアプリの中でも開くので、コンソールと同じ head（明暗の theme-color、viewport-fit=cover）で、地の色と上端の safe-area を合わせる
  expect(text).toContain(PANEL_HEAD);
  expect(text).toContain(LOGIN_STYLE);
  expect(LOGIN_STYLE).toContain("env(safe-area-inset-top");
  expect(page.headers.get("content-security-policy")).toContain("script-src 'self'");
  for (const path of ["/manifest.webmanifest", "/icons/icon-192.png", "/icons/icon-512.png", "/icons/apple-touch-icon.png", "/sw.js", "/sw-register.js"]) {
    expect((await call(path)).status).toBe(200);
  }
});

test("DEN_ANDROID_CERTS があれば、ログインなしで assetlinks.json を返す。なければ返さない", async () => {
  expect((await call("/.well-known/assetlinks.json")).status).not.toBe(200);
  process.env.DEN_ANDROID_CERTS = "AA:BB, CC:DD";
  try {
    site = new Site({ manager, auth: store, origin: ORIGIN, now: () => clock });
    const response = await call("/.well-known/assetlinks.json");
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("application/json");
    expect(await response.json()).toEqual([
      {
        relation: ["delegate_permission/common.handle_all_urls"],
        target: { namespace: "android_app", package_name: "io.github.cognitom.den", sha256_cert_fingerprints: ["AA:BB", "CC:DD"] },
      },
    ]);
  } finally {
    delete process.env.DEN_ANDROID_CERTS;
  }
});

/** service worker を偽の self で動かし、ページの移動 1 回の答えを返す（respondWith を呼ばなければ null）。 */
type Fetch = (request: unknown, init?: { signal?: AbortSignal }) => Promise<Response>;
type Clock = { setTimeout: (f: () => void, ms: number) => number; clearTimeout: (id: number) => void };

/** 上限の時計の代わり。鳴らすまで待ち、clearTimeout で止めたものを覚える。 */
function fakeClock() {
  const timers = new Map<number, { f: () => void; ms: number }>();
  const cleared: number[] = [];
  let next = 1;
  const clock: Clock = {
    setTimeout: (f, ms) => (timers.set(next, { f, ms }), next++),
    clearTimeout: (id) => (cleared.push(id), timers.delete(id)),
  };
  const ring = () => { for (const [id, { f }] of timers) (timers.delete(id), f()); };
  return { clock, timers, cleared, ring };
}

/**
 * service worker を偽の self で動かし、ページの移動 1 回の答えを返す（respondWith を呼ばなければ null）。
 * answers は respondWith に渡されたものすべて。
 */
async function workerRun(request: { mode: string; method: string }, fetched: Fetch, clock: Clock = fakeClock().clock) {
  const handlers: Record<string, (event: unknown) => void> = {};
  const disable = mock(async () => undefined);
  const self = { addEventListener: (type: string, f: (event: unknown) => void) => (handlers[type] = f), skipWaiting() {}, clients: { claim: async () => undefined }, registration: { navigationPreload: { disable } } };
  new Function("self", "fetch", "setTimeout", "clearTimeout", SERVICE_WORKER)(self, fetched, clock.setTimeout, clock.clearTimeout);
  let waited: Promise<unknown> = Promise.resolve();
  handlers.activate!({ waitUntil: (p: Promise<unknown>) => (waited = p) });
  await waited;
  // 前の service worker が付けた navigation preload を外す
  expect(disable).toHaveBeenCalledTimes(1);
  const answers: Promise<Response>[] = [];
  handlers.fetch!({ request, respondWith: (p: Promise<Response>) => answers.push(p) });
  return answers;
}

async function workerAnswer(request: { mode: string; method: string }, fetched: Fetch): Promise<Response | null> {
  const answers = await workerRun(request, fetched);
  return answers[0] ? await answers[0] : null;
}

const isOffline = async (response: Response | null | undefined) => response?.status === 503 && (await response.text()).includes("<h1>つながりません</h1>");

test("service worker は、ページの移動で den に届かないか 502・503・504 なら「つながりません」を返し、ほかはそのまま返す", async () => {
  const page = { mode: "navigate", method: "GET" };
  const fail = async () => { throw new TypeError("Failed to fetch"); };
  expect(await isOffline(await workerAnswer(page, fail))).toBe(true);
  for (const status of [502, 503, 504]) expect(await isOffline(await workerAnswer(page, async () => new Response("bad gateway", { status })))).toBe(true);
  const ok = await workerAnswer(page, async () => new Response("board", { status: 200 }));
  expect([ok!.status, await ok!.text()]).toEqual([200, "board"]);
  const fetched = await workerAnswer(page, async () => new Response("login", { status: 303 }));
  expect([fetched!.status, await fetched!.text()]).toEqual([303, "login"]);
  expect((await workerAnswer(page, async () => new Response("x", { status: 500 })))!.status).toBe(500);
  // ページの移動でないもの（/api など）と POST（ログイン）は受けない
  expect(await workerAnswer({ mode: "cors", method: "POST" }, fail)).toBeNull();
  expect(await workerAnswer({ mode: "navigate", method: "POST" }, fail)).toBeNull();
});

test("service worker は、レスポンスが届けば上限の時計を止める", async () => {
  const { clock, timers, cleared } = fakeClock();
  const answers = await workerRun({ mode: "navigate", method: "GET" }, async () => new Response("board", { status: 200 }), clock);
  expect(await (await answers[0]!).text()).toBe("board");
  expect([cleared.length, timers.size]).toEqual([1, 0]);
});

test("service worker は、den のレスポンスが上限（8 秒）までに届かなければ取得を止めて「つながりません」を返し、後から届いたレスポンスは返さない", async () => {
  expect(NAVIGATION_LIMIT_MS).toBe(8000);
  const { clock, timers, ring } = fakeClock();
  // 答えない den。本物の fetch と同じく、abort されたら AbortError で終わる
  let signal: AbortSignal | undefined;
  let arrive!: (response: Response) => void;
  const silent: Fetch = (_request, init) => new Promise<Response>((resolve, reject) => {
    signal = init?.signal;
    arrive = resolve;
    signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
  });
  const answers = await workerRun({ mode: "navigate", method: "GET" }, silent, clock);
  expect([...timers.values()].map((t) => t.ms)).toEqual([NAVIGATION_LIMIT_MS]);
  expect(signal?.aborted).toBe(false);
  ring();
  expect(signal?.aborted).toBe(true);
  const first = await answers[0]!;
  // 上限の後に den のレスポンスが届いても、答えは「つながりません」のまま
  arrive(new Response("board", { status: 200 }));
  await Promise.resolve();
  expect(answers.length).toBe(1);
  expect(await answers[0]).toBe(first);
  expect(await isOffline(first)).toBe(true);
});

/**
 * service worker に購読の替わり（pushsubscriptionchange）を 1 回渡し、終わるまで待つ。den の /api/ は saved（宛先 → オンにしている種類）で答える。
 * calls は呼んだツールと引数、subscribed はブラウザに購読し直させたときの引数。
 */
async function workerResubscribe(saved: Map<string, string[]>, event: { oldSubscription: unknown; newSubscription: unknown }) {
  const handlers: Record<string, (event: unknown) => void> = {};
  const calls: [string, Record<string, unknown>][] = [];
  const subscribed: unknown[] = [];
  const self = {
    addEventListener: (type: string, f: (event: unknown) => void) => (handlers[type] = f),
    registration: { pushManager: { subscribe: async (options: unknown) => (subscribed.push(options), pushSub("https://push.example.test/made")) } },
  };
  const fetched = async (url: string, init: RequestInit) => {
    const tool = url.replace("/api/", "");
    const input = JSON.parse(String(init.body)) as Record<string, unknown>;
    calls.push([tool, input]);
    if (tool === "get_push") return Response.json({ public_key: "KEY", kinds: saved.get(String(input.endpoint)) ?? null });
    if (tool === "set_push") {
      const { endpoint } = input.subscription as { endpoint: string };
      saved.set(endpoint, input.kinds as string[]);
      return Response.json({ kinds: input.kinds });
    }
    if (tool === "remove_push") return Response.json({ removed: saved.delete(String(input.endpoint)) });
    return Response.json({ error: "unknown_tool" }, { status: 400 });
  };
  new Function("self", "fetch", "setTimeout", "clearTimeout", SERVICE_WORKER)(self, fetched, setTimeout, clearTimeout);
  let waited: Promise<unknown> = Promise.resolve();
  handlers.pushsubscriptionchange!({ ...event, waitUntil: (p: Promise<unknown>) => (waited = p) });
  await waited;
  return { calls, subscribed };
}

/** ブラウザの購読（PushSubscription）の代わり。 */
const pushSub = (endpoint: string) => ({ endpoint, toJSON: () => ({ endpoint, keys: { p256dh: "BXyz", auth: "AbC" } }) });

test("service worker は、購読が替わったら新しい購読を前と同じ種類で den に登録し直し、前の購読を外す", async () => {
  const OLD = "https://push.example.test/old";
  const NEW = "https://push.example.test/new";
  // ブラウザが新しい購読を渡したとき
  const saved = new Map([[OLD, ["question", "notice"]], ["https://push.example.test/other", ["approval"]]]);
  const { calls, subscribed } = await workerResubscribe(saved, { oldSubscription: pushSub(OLD), newSubscription: pushSub(NEW) });
  expect(Object.fromEntries(saved)).toEqual({ [NEW]: ["question", "notice"], "https://push.example.test/other": ["approval"] });
  expect(calls.find(([tool]) => tool === "set_push")![1]).toEqual({ subscription: { endpoint: NEW, keys: { p256dh: "BXyz", auth: "AbC" } }, kinds: ["question", "notice"] });
  expect(subscribed).toEqual([]);
  // 新しい購読を渡さなければ、den の鍵で購読し直す
  const again = new Map([[OLD, ["approval"]]]);
  const second = await workerResubscribe(again, { oldSubscription: pushSub(OLD), newSubscription: null });
  expect(Object.fromEntries(again)).toEqual({ "https://push.example.test/made": ["approval"] });
  expect(second.subscribed).toEqual([{ userVisibleOnly: true, applicationServerKey: "KEY" }]);
  // den から外していた購読と、前の購読が分からないときは登録しない
  const off = new Map<string, string[]>();
  const third = await workerResubscribe(off, { oldSubscription: pushSub(OLD), newSubscription: pushSub(NEW) });
  expect([off.size, third.calls.map(([tool]) => tool)]).toEqual([0, ["get_push"]]);
  const unknown = await workerResubscribe(off, { oldSubscription: null, newSubscription: pushSub(NEW) });
  expect([off.size, unknown.calls]).toEqual([0, []]);
});

/** service worker に通知（push）を 1 回渡し、終わるまで待つ。shown は出ている通知の tag（出した通知を足し、閉じたものを外す）。 */
async function workerPush(shown: string[], data: unknown) {
  const handlers: Record<string, (event: unknown) => void> = {};
  const self = {
    addEventListener: (type: string, f: (event: unknown) => void) => (handlers[type] = f),
    registration: {
      showNotification: async (_title: string, options: { tag?: string }) => {
        if (options.tag && !shown.includes(options.tag)) shown.push(options.tag);
      },
      getNotifications: async () => shown.map((tag) => ({ tag, close: () => shown.splice(shown.indexOf(tag), 1) })),
    },
  };
  new Function("self", "fetch", "setTimeout", "clearTimeout", SERVICE_WORKER)(self, fetch, setTimeout, clearTimeout);
  let waited: Promise<unknown> = Promise.resolve();
  handlers.push!({ data: { json: () => data }, waitUntil: (p: Promise<unknown>) => (waited = p) });
  await waited;
  return shown;
}

test("service worker は、新しい通知を受けたら、答え済み・取り下げの質問の通知を閉じる", async () => {
  const message = { title: "den", body: "文", url: "/?inbox", tag: "#q12", waiting: [3, 12] };
  // #q2・#q5 は答えを待たないので閉じ、答えを待つ #q3 と、質問でない通知と、den が送ったときに知らなかった #q13 は残す
  expect((await workerPush(["#q2", "#q3", "#q5", "other", "#q13"], message)).sort()).toEqual(["#q12", "#q13", "#q3", "other"]);
  // 答えを待つ番号が載っていなければ閉じない
  const { waiting: _, ...plain } = message;
  expect((await workerPush(["#q2"], plain)).sort()).toEqual(["#q12", "#q2"]);
});

test("manifest は地の色を持ち、向きを決めず、タイトルバーをなくす。service worker はキャッシュを使わず、つながりませんのページの地はコンソールと同じ色", async () => {
  const manifest = (await (await call("/manifest.webmanifest")).json()) as Record<string, unknown>;
  expect(manifest.theme_color).toBe("#f9f9f7");
  expect(manifest.background_color).toBe("#f9f9f7");
  expect(manifest.display).toBe("standalone");
  // アプリとして開いたウィンドウでは、タイトルバーをなくす（対応しないところは standalone）
  expect(manifest.display_override).toEqual(["window-controls-overlay"]);
  expect("orientation" in manifest).toBe(false);
  // 色は panel.css の --bg（明るいモード、暗いモード）と同じ
  const css = await Bun.file(new URL("../panel/panel.css", import.meta.url)).text();
  expect([...css.matchAll(/--bg: (#[0-9a-f]{6})/g)].slice(0, 2).map((m) => m[1])).toEqual([BG.light, BG.dark]);
  const sw = await call("/sw.js");
  expect(sw.headers.get("content-type")).toBe("text/javascript; charset=utf-8");
  expect(await sw.text()).toBe(SERVICE_WORKER);
  expect(SERVICE_WORKER).not.toContain("caches.");
  expect(OFFLINE_PAGE).toContain(`--bg:${BG.light}`);
  expect(OFFLINE_PAGE).toContain(`--bg:${BG.dark}`);
});

test("ログインの画面と「つながりません」の画面は、タイトルバーをなくしたウィンドウで上端につかめるバーを置き、内容をその下から始める", async () => {
  // バーはウィンドウの操作ボタンを除いたタイトルバーの場所に置き、タイトルバーをなくしているときだけ出す
  expect(TITLEBAR_STYLE).toContain("@media (display-mode:window-controls-overlay)");
  for (const v of ["titlebar-area-x", "titlebar-area-y", "titlebar-area-width", "titlebar-area-height"]) expect(TITLEBAR_STYLE).toContain(`env(${v}`);
  expect(TITLEBAR_STYLE).toContain("app-region:drag");
  const login = await (await call("/login")).text();
  expect(login).toContain(TITLEBAR);
  expect(login).toContain(TITLEBAR_STYLE);
  expect(LOGIN_STYLE).toContain("var(--tbh)");
  expect(OFFLINE_PAGE).toContain(TITLEBAR);
  expect(OFFLINE_PAGE).toContain(TITLEBAR_STYLE);
  expect(OFFLINE_PAGE).toMatch(/body\{[^}]*var\(--tbh\)/);
});

test("cookie がないか違えば、ページはログインの画面へ、/api は 401", async () => {
  for (const headers of [{}, { Cookie: "__Host-den=wrong" }] as Record<string, string>[]) {
    for (const path of ["/", "/p/den", "/r/den", "/panel.js", "/panel.css"]) {
      const response = await call(path, { headers });
      expect(response.status).toBe(303);
      expect(response.headers.get("location")).toBe("/login");
    }
    const api = await call("/api/list_personas", { method: "POST", headers: { ...headers, "Content-Type": "application/json" }, body: "{}" });
    expect(api.status).toBe(401);
    expect(((await api.json()) as { error: string }).error).toBe("unauthorized");
  }
});

test("ログインに通ると、トークンのハッシュだけを 1 回保存し、cookie で /api を呼べる", async () => {
  const cookie = await session();
  expect(saves).toBe(1);
  const token = cookie.split("=")[1]!;
  const stored = JSON.stringify(store.data.webTokens);
  expect(stored).not.toContain(token);
  expect(Object.keys(store.data.webTokens!)).toHaveLength(1);
  const api = await call("/api/list_personas", { method: "POST", headers: { Cookie: cookie, "Content-Type": "application/json", Origin: ORIGIN }, body: "{}" });
  expect(api.status).toBe(200);
  const foreign = await call("/api/list_personas", { method: "POST", headers: { Cookie: cookie, "Content-Type": "application/json", Origin: "https://evil.example" }, body: "{}" });
  expect(foreign.status).toBe(403);
});

test("ログインの失敗は 401、同じコードの使い回しも弾く。90 日で切れる", async () => {
  expect((await login("nope")).status).toBe(401);
  expect((await login("pw", "000000")).status).toBe(401);
  const cookie = await session();
  expect((await login()).status).toBe(401); // 同じコード
  clock += 90 * 24 * 3_600_000;
  expect((await call("/r/den", { headers: { Cookie: cookie } })).status).toBe(303);
});

test("ログインのあとの保存に失敗したら「保存できませんでした」の画面で、トークンは残さず、同じコードは通さず、次のコードでやり直せる", async () => {
  const save = store.save;
  store.save = async () => {
    throw new Error("disk full");
  };
  try {
    const failed = await login();
    expect(failed.status).toBe(500);
    expect(failed.headers.get("set-cookie")).toBeNull();
    expect(await failed.text()).toContain("保存できませんでした。次のコードでやり直してください。");
    expect(store.data.webTokens).toEqual({});
  } finally {
    store.save = save;
  }
  expect((await login()).status).toBe(401); // 同じコードは使ったことにしたまま
  clock += 30_000;
  await session();
});

test("/logout は POST だけで、自分のサイトの Origin だけを受け、その端末のトークンを消す", async () => {
  const cookie = await session();
  clock += 60_000;
  const other = await session();
  expect((await call("/logout", { headers: { Cookie: cookie } })).status).toBe(405);
  expect((await call("/logout", { method: "POST", headers: { Cookie: cookie, Origin: "https://evil.example" } })).status).toBe(403);
  const out = await call("/logout", { method: "POST", headers: { Cookie: cookie, Origin: ORIGIN } });
  expect(out.status).toBe(303);
  expect(out.headers.get("set-cookie")).toContain("Max-Age=0");
  expect((await call("/r/den", { headers: { Cookie: cookie } })).status).toBe(303);
  expect((await call("/r/den", { headers: { Cookie: other } })).status).toBe(200);
});

test("/ はコンソールのホーム（DEN_SCOPE が null のコンソールのページ）を返し、最後に開いた人格の cookie を書かない", async () => {
  const cookie = await session();
  const response = await call("/", { headers: { Cookie: cookie } });
  expect(response.status).toBe(200);
  const text = await response.text();
  expect(text).toContain("window.DEN_SCOPE=null;window.DEN_WEB=");
  expect(text).not.toContain('id="den-initial"');
  expect(response.headers.get("set-cookie")).toBeNull();
  expect(response.headers.get("referrer-policy")).toBe("no-referrer");
  const script = /<script>(.*?)<\/script>/.exec(text)![1]!;
  const sha = new Bun.CryptoHasher("sha256").update(script).digest("base64");
  expect(response.headers.get("content-security-policy")).toContain(`script-src 'self' 'sha256-${sha}'`);
});

test("/p/<id> は、その人格の列を見せたメンバーの画面へ移す。選んでいた記録とイシューも引き継ぐ", async () => {
  const cookie = await session();
  const moved = {
    "/p/den": "/r/den?view=members",
    "/p/den--b": "/r/den?view=members&of=den--b",
    "/p/den--b?view=log": "/r/den?view=members&of=den--b",
    "/p/den--b?view=detail&at=7": "/r/den?view=members&at=7&of=den--b",
    "/p/den--b?view=issues": "/r/den?view=issues",
    "/p/den--b?view=issue&issue=12&at=7": "/r/den?view=issues&issue=12",
    "/p/den?view=issue&issue=x": "/r/den?view=issues",
    "/p/den?at=x": "/r/den?view=members",
    [`/p/${encodeURIComponent("den--調査")}`]: `/r/den?view=members&of=${encodeURIComponent("den--調査")}`,
  };
  for (const [path, to] of Object.entries(moved)) {
    const response = await call(path, { headers: { Cookie: cookie } });
    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe(to);
  }
  for (const path of ["/p/", "/p/den/x", "/p/%E0%A4%A"]) expect((await call(path, { headers: { Cookie: cookie } })).status).toBe(404);
});

test("/r/<短縮名> はメインの id を入れたコンソールのページを返し、CSP で id の script だけを許す", async () => {
  const cookie = await session();
  const response = await call("/r/den", { headers: { Cookie: cookie } });
  expect(response.status).toBe(200);
  const text = await response.text();
  expect(text).toContain('window.DEN_SCOPE="den";window.DEN_WEB=');
  // コンソールが人格を差し替えるときに書くアドレスは、den が使う値と同じ。最後に開いた人格の cookie は書かない（/ はホーム）
  const web = JSON.parse(/window\.DEN_WEB=(\{.*?\});/.exec(text)![1]!);
  expect(web).toEqual({ repo: "/r/" });
  expect(response.headers.get("set-cookie")).toBeNull();
  expect(text).toContain('<link rel="manifest" href="/manifest.webmanifest">');
  // ステータスバーの色はコンソールの地の色（明暗）。iOS のホーム画面のアプリは地を一番上まで広げ、名前は den
  expect(text).toContain('<meta name="theme-color" content="#f9f9f7" media="(prefers-color-scheme: light)">');
  expect(text).toContain('<meta name="theme-color" content="#151515" media="(prefers-color-scheme: dark)">');
  expect(text).toContain('<meta name="apple-mobile-web-app-status-bar-style" content="black-translucent">');
  expect(text).toContain('<meta name="apple-mobile-web-app-title" content="den">');
  expect(text).toContain("viewport-fit=cover");
  // キーボードが出たらコンソールの高さを縮め、下に付くシートをキーボードの上に出す
  expect(text).toContain("interactive-widget=resizes-content");
  // 大きな画面のフラグ（den-large）は、コンソールの CSS より前の head の script で付ける（1 倍で描いてから縮まない）
  const head = text.slice(0, text.indexOf("</head>"));
  expect(head).toContain(`<script>${LARGE_SCREEN_SCRIPT}window.DEN_SCOPE=`);
  expect(head.indexOf(LARGE_SCREEN_SCRIPT)).toBeLessThan(head.indexOf('<link rel="stylesheet" href="/panel.css'));
  expect(response.headers.get("referrer-policy")).toBe("no-referrer");
  // CSP のハッシュは、ページの中の script の SHA-256
  const script = /<script>(.*?)<\/script>/.exec(text)![1]!;
  const sha = new Bun.CryptoHasher("sha256").update(script).digest("base64");
  expect(response.headers.get("content-security-policy")).toContain(`script-src 'self' 'sha256-${sha}'`);
  // 外の画像は、GitHub のプロフィール画像の置き場と、issue の本文の画像（GitHub の添付）の置き場と、本文の絵文字の画像の置き場だけを読む
  const directives = response.headers.get("content-security-policy")!.split(";").map((part) => part.trim());
  expect(directives.filter((part) => part.startsWith("img-src"))).toEqual(["img-src 'self' data: https://avatars.githubusercontent.com https://github.com https://*.githubusercontent.com https://github.githubassets.com"]);
  // 動画は、issue の本文の動画（GitHub の添付）の置き場だけから読む
  expect(directives.filter((part) => part.startsWith("media-src"))).toEqual(["media-src https://github.com https://*.githubusercontent.com"]);
  expect(directives).toContain("default-src 'self'");
  expect(text).toContain(PANEL_HEAD);
  expect(text).toContain(SW_SCRIPT);
  expect(text).toContain('<!doctype html><html lang="ja"><head>');
  // ページは開くたびに den が作るので ETag を付けない（If-None-Match にも 304 を返さない）。no-store にはしない（戻る・進むで bfcache から戻せる）
  expect(response.headers.get("cache-control")).toBe("private, no-cache");
  expect(response.headers.get("etag")).toBeNull();
  expect((await call("/r/den", { headers: { Cookie: cookie, "If-None-Match": "*" } })).status).toBe(200);
  const headOnly = await call("/r/den", { method: "HEAD", headers: { Cookie: cookie } });
  expect(headOnly.status).toBe(200);
  expect(await headOnly.text()).toBe("");
});

/** ページに埋め込んだ最初の表示の内容。 */
const initialOf = (text: string) => {
  const found = /<script type="application\/json" id="den-initial">(.*?)<\/script>/.exec(text);
  return found ? JSON.parse(found[1]!) : null;
};

test("/r/<短縮名> は最初の表示の内容（一覧、issue と PR、リビジョン）をコンソールの JS より前に JSON で埋め込み、< を逃がす", async () => {
  const cookie = await session();
  const response = await call("/r/den?view=members&at=7", { headers: { Cookie: cookie } });
  const text = await response.text();
  const initial = initialOf(text);
  expect(text.indexOf('id="den-initial"')).toBeLessThan(text.indexOf('<script src="/panel.js'));
  expect(initial.id).toBe("den");
  expect(initial.versions).toEqual(VERSIONS);
  expect(initial.personas.personas.map((p: { id: string }) => p.id)).toEqual(ids);
  expect(initial.work).toEqual({ repo: "den", work_rev: 0, title: "</script><b>" });
  // アドレスの詳細の中心（at）の前後を、コンソールが呼ぶのと同じ引数で読んだ答え
  expect(initial.calls.map((c: { input: unknown }) => c.input)).toEqual([
    { id: "den", events_only: true, before: 8, limit: 5 },
    { id: "den", events_only: true, after: 7, oldest_first: true, limit: 5 },
  ]);
  // 値の中の </script> で script が終わらない
  expect(text).not.toContain("</script><b>");
  expect(text).toContain("\\u003c/script>\\u003cb>");
  // CSP のハッシュは id の script のまま（JSON の script は実行しない）
  const script = /<script>(.*?)<\/script>/.exec(text)![1]!;
  expect(response.headers.get("content-security-policy")).toContain(`'sha256-${new Bun.CryptoHasher("sha256").update(script).digest("base64")}'`);
});

test("/r/<短縮名> はメインを表示する人格にしたコンソールのページを返す。ホームでは表示する人格を入れず、担当の id は受けない", async () => {
  const cookie = await session();
  expect((await call("/r/den")).headers.get("location")).toBe("/login");
  const text = await (await call("/r/den?view=members&at=7", { headers: { Cookie: cookie } })).text();
  expect(text).toContain('window.DEN_SCOPE="den";window.DEN_WEB=');
  expect(initialOf(text).id).toBe("den");
  const home = await (await call("/r/den?view=home", { headers: { Cookie: cookie } })).text();
  expect(home).toContain("window.DEN_SCOPE=null;window.DEN_WEB=");
  expect(initialOf(home)).toBeNull();
  for (const path of ["/r/", "/r/den--b", "/r/den/x", "/r/%E0%A4%A"]) expect((await call(path, { headers: { Cookie: cookie } })).status).toBe(404);
});

test("いない人格のページは一覧と gone を埋め込む。den が内容を読めなければ埋め込まない", async () => {
  const cookie = await session();
  const gone = initialOf(await (await call("/r/nobody", { headers: { Cookie: cookie } })).text());
  expect(gone).toMatchObject({ id: "nobody", gone: true, versions: { started: 1, personas: 1 } });
  const list = manager.list;
  const spy = spyOn(console, "error").mockImplementation(() => {});
  manager.list = async () => {
    throw new Error("broken");
  };
  try {
    const page = await call("/r/den", { headers: { Cookie: cookie } });
    expect(page.status).toBe(200);
    expect(initialOf(await page.text())).toBeNull();
  } finally {
    manager.list = list;
    spy.mockRestore();
  }
});

test("ETag は内容のハッシュで、If-None-Match が合えば 304。HEAD は GET と同じヘッダー", async () => {
  const cookie = await session();
  const get = await call("/panel.js", { headers: { Cookie: cookie } });
  const etag = get.headers.get("etag")!;
  expect(etag).toMatch(/^"[\w-]+"$/);
  expect(get.headers.get("content-type")).toBe("text/javascript; charset=utf-8");
  expect((await call("/panel.css", { headers: { Cookie: cookie } })).headers.get("etag")).not.toBe(etag);
  const again = await call("/panel.js", { headers: { Cookie: cookie, "If-None-Match": `"x", W/${etag}` } });
  expect(again.status).toBe(304);
  expect((await call("/panel.js", { headers: { Cookie: cookie, "If-None-Match": '"x"' } })).status).toBe(200);
  const head = await call("/panel.js", { method: "HEAD", headers: { Cookie: cookie } });
  expect(head.status).toBe(200);
  expect(await head.text()).toBe("");
  expect([...head.headers]).toEqual([...get.headers]);
  const manifest = (await (await call("/manifest.webmanifest", { headers: { Cookie: cookie } })).json()) as { icons: { src: string; purpose: string }[] };
  expect(manifest.icons.map((i: { src: string; purpose: string }) => `${i.src} ${i.purpose}`)).toEqual(["/icons/icon-192.png any maskable", "/icons/icon-512.png any maskable"]);
  const icon = await call("/icons/apple-touch-icon.png", { headers: { Cookie: cookie } });
  expect(icon.headers.get("content-type")).toBe("image/png");
  expect((await icon.bytes()).length).toBeGreaterThan(100);
});

test("マイグレーションが止まった den は、manager なしで、コンソールのページの代わりに「den の更新が止まっています」のページを出す", async () => {
  // 理由（例外の頭）に URL の字があっても、リンクにするのは手順書の URL だけ
  const url = "https://github.com/cognitom/den/blob/main/migrations/0003-subagent-columns.md";
  const request = `den のマイグレーションが 0003-subagent-columns で止まりました（理由: <no such column> https://github.com/evil）。${url} の手順書に従って直してください。`;
  site = new Site({ auth: store, origin: ORIGIN, now: () => clock, halt: { request, url } });
  // /health は止まり方のマーク（プロンプトのハッシュの頭）だけを返し、プロンプトは出さない
  const mark = new Bun.CryptoHasher("sha256").update(request).digest("hex").slice(0, 16);
  expect(await (await call("/health")).json()).toEqual({ ok: true, halted: mark });
  // 別の止まり方ならマークも変わる
  await expect(new Site({ auth: store, origin: ORIGIN, halt: { request: `${request}。`, url } }).handle(new Request("http://127.0.0.1/health")).then((r) => r.json())).resolves.not.toEqual({ ok: true, halted: mark });
  // ログインしていなければログインの画面へ
  expect((await call("/")).headers.get("location")).toBe("/login");
  expect((await call("/api/list_personas", { method: "POST" })).status).toBe(401);
  const cookie = await session();
  for (const path of ["/", "/p/den", "/r/den"]) {
    const page = await call(path, { headers: { Cookie: cookie } });
    // service worker が「つながりません」にしないよう、200 で返す
    expect(page.status).toBe(200);
    expect(page.headers.get("cache-control")).toBe("no-store");
    const text = await page.text();
    expect(text).toContain("<h1>den の更新が止まっています</h1>");
    expect(text).toContain("この文を Claude Code に渡して、直してもらってください。");
    // プロンプトは逃がし、手順書の URL はリンクにする
    expect(text).toContain("（理由: &lt;no such column&gt; https://github.com/evil）");
    expect(text.match(/<a /g)).toHaveLength(1);
    expect(text).toContain(`<a href="${url}" target="_blank" rel="noopener noreferrer">${url}</a> の手順書`);
    expect(text).toContain(`<main data-halt="${mark}">`);
    expect(text).toContain('id="copy"');
    // コンソールの CSS と JS は読まない
    expect(text).not.toContain("/panel.css");
    expect(text).not.toContain("/panel.js");
    // 埋め込んだ script だけを CSP のハッシュで許す
    const sha = new Bun.CryptoHasher("sha256").update(HALT_SCRIPT).digest("base64");
    expect(page.headers.get("content-security-policy")).toContain(`script-src 'sha256-${sha}'`);
    expect(text).toContain(`<script>${HALT_SCRIPT}</script>`);
  }
  // コンソールのツールは断る
  const api = await call("/api/list_personas", { method: "POST", headers: { Cookie: cookie, Origin: ORIGIN } });
  expect(api.status).toBe(503);
  // 開いたままのコンソールが見分けて読み直せるよう、halted で断る
  expect(((await api.json()) as { error: string }).error).toBe("halted");
  // service worker とアイコンは配る
  expect((await call("/sw.js")).status).toBe(200);
  expect((await call("/icons/icon-192.png")).status).toBe(200);
});

test("止まっていない den の /health は halted を持たない", async () => {
  expect(await (await call("/health")).json()).toEqual({ ok: true });
});
