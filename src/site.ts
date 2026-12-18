// HTTP サーバー。tailnet の中だけに出すコンソールのサイト（`tailscale serve --https=7443` の先）。
import { createHash } from "node:crypto";
import icon192 from "../panel/icons/icon-192.png" with { type: "file" };
import icon512 from "../panel/icons/icon-512.png" with { type: "file" };
import appleTouchIcon from "../panel/icons/apple-touch-icon.png" with { type: "file" };
import { received, requestLine } from "./access-log.ts";
import { handleApi } from "./api.ts";
import type { AuthStore } from "./auth-store.ts";
import { errorResponse, failure } from "./errors.ts";
import { Login, SAVE_FAILED } from "./login.ts";
import type { Manager } from "./manager.ts";
import { escapeHtml, hash, html, token } from "./html.ts";
import { panelAssets } from "./panel.ts";
import { AVATAR_ORIGIN } from "./work.ts";
import { panelStream, type StreamOptions, sinceOf } from "./stream.ts";
import { type PanelInitial, panelInitial } from "./initial.ts";
import { readAt } from "../panel/zoom.js";
import { BG, HALT_SCRIPT, haltPage, LOGIN_STYLE, PAGE_PATH, PANEL_HEAD, REPO_PATH, SERVICE_WORKER, SW_REGISTER, SW_SCRIPT, TITLEBAR, TOKEN_TTL, panelDocument, panelScript } from "./site-page.ts";

/** HTTP サーバーのポート。`DEN_WEB_PORT` が 1〜65535 の数でなければ 7812。 */
export function webPort(value: string | undefined): number {
  const port = value && /^\d+$/.test(value) ? Number(value) : 0;
  return port >= 1 && port <= 65535 ? port : 7812;
}

/** HTTP サーバーのホスト（`DEN_WEB_HOST`、なければ開発機の Tailscale の DNS 名。例: `<マシン名>.<tailnet>.ts.net`）の 7443 番。HTTP サーバーの Origin。ホスト名として読めなければ null。 */
export function siteOrigin(host: string): string | null {
  try {
    const url = new URL(`https://${host}`);
    return url.hostname === host.toLowerCase() && url.port === "" && url.pathname === "/" ? `https://${url.hostname}:7443` : null;
  } catch {
    return null;
  }
}

const COOKIE = "__Host-den";
/** 止まった den の /api/ の断りの文。 */
const haltMessage = "den の更新が止まっています。コンソールを開き直してください";
/** コンソールへの変化の送り出し（SSE）のパス。 */
const EVENTS_PATH = "/api/events";

/**
 * 配るもの。open なら cookie を確かめずに配る。etag が null なら、開くたびに作るもの（ETag を付けず、304 も返さない）。
 * `no-cache` なので、ブラウザは使い回す前に den に確かめ（ETag がないので取り直す）、戻る・進むでは bfcache から戻せる。
 */
type Asset = { body: string | Uint8Array; type: string; etag: string | null; open?: boolean };

/** 内容の SHA-256 から作る ETag。 */
function etagOf(body: string | Uint8Array): string {
  return `"${createHash("sha256").update(body).digest("base64url").slice(0, 27)}"`;
}

async function loadAssets(): Promise<Record<string, Asset>> {
  const asset = (body: string | Uint8Array, type: string, open = false): Asset => ({ body, type, etag: etagOf(body), open });
  const png = async (path: string) => asset(await Bun.file(path).bytes(), "image/png", true);
  const manifest = {
    name: "den",
    short_name: "den",
    start_url: "/",
    scope: "/",
    // アプリとして開いたウィンドウ（Windows・macOS など）では、タイトルバーをなくしてコンソールをウィンドウの一番上から描く（Window Controls Overlay）。
    // ウィンドウの操作ボタンの場所はコンソールの CSS が env(titlebar-area-*) から空ける。対応しないところは standalone
    display_override: ["window-controls-overlay"],
    display: "standalone",
    // manifest の色は 1 つだけ持てるので明るいモードの地の色。暗いモードの色はページの theme-color で替える
    theme_color: BG.light,
    background_color: BG.light,
    icons: [
      { src: "/icons/icon-192.png", sizes: "192x192", type: "image/png", purpose: "any maskable" },
      { src: "/icons/icon-512.png", sizes: "512x512", type: "image/png", purpose: "any maskable" },
    ],
  };
  // Android のアプリ（android/）と結び付ける。DEN_ANDROID_CERTS はアプリの署名の SHA-256 をコンマで区切ったもの
  const certs = (process.env.DEN_ANDROID_CERTS ?? "").split(",").map((cert) => cert.trim()).filter(Boolean);
  const assetLinks = [
    {
      relation: ["delegate_permission/common.handle_all_urls"],
      target: { namespace: "android_app", package_name: "io.github.cognitom.den", sha256_cert_fingerprints: certs },
    },
  ];
  return {
    ...(certs.length > 0 ? { "/.well-known/assetlinks.json": asset(JSON.stringify(assetLinks), "application/json", true) } : {}),
    "/panel.js": asset(panelAssets.js, "text/javascript; charset=utf-8"),
    "/panel.css": asset(panelAssets.css, "text/css; charset=utf-8"),
    "/manifest.webmanifest": asset(JSON.stringify(manifest), "application/manifest+json", true),
    "/sw.js": asset(SERVICE_WORKER, "text/javascript; charset=utf-8", true),
    "/sw-register.js": asset(SW_REGISTER, "text/javascript; charset=utf-8", true),
    "/icons/icon-192.png": await png(icon192),
    "/icons/icon-512.png": await png(icon512),
    "/icons/apple-touch-icon.png": await png(appleTouchIcon),
  };
}

export type SiteOptions = {
  /** 人格を動かす den。止まった den（halt）では渡さない。 */
  manager?: Manager;
  /**
   * den のマイグレーションが止まったときのプロンプト（src/migrations.ts の haltRequest）と、その中の手順書の URL（haltUrl）。渡せば、コンソールのページの代わりに
   * 「den の更新が止まっています」のページ（src/site-page.ts の haltPage）を出し、/api/ は 503 の `halted` で断る。
   * /health は `halted` に止まり方のマーク（プロンプトのハッシュ）を足す。
   */
  halt?: { request: string; url: string };
  auth: AuthStore;
  origin: string;
  now?: () => number;
  /** コンソールへの変化の送り出しの間隔（合図、確かめ直し、まとめ）。省くと `stream.ts` の既定。 */
  stream?: Pick<StreamOptions, "heartbeatMs" | "refreshMs" | "settleMs">;
  /** コンソールのページに埋め込む内容を読む時間の上限（ms）。省くと `initial.ts` の既定。 */
  initialMs?: number;
};

/** 待ち受けているサーバー（Bun の `Server`）のうち、リクエストごとのアイドル切断を変えるところ。 */
export type IdleControl = { timeout(request: Request, seconds: number): void };

/** アイドル切断を外すツール。clone を待つ（上限は `CLONE_TIMEOUT_MS`）間と、設定のバックアップ先をつなぐ・送るのを再開する（gh と push を待つ）間、ボディを返さないので。 */
const LONG_TOOLS: ReadonlySet<string> = new Set(["/api/add_repo", "/api/clone_repo", "/api/connect_backup", "/api/set_backup_sync"]);

/** HTTP サーバー。ログイン、コンソールのページと内容、`/api/<ツールの名前>`、コンソールへの変化の送り出し（`/api/events`）、`/health` を配る。 */
export class Site {
  private readonly login: Login;
  private readonly now: () => number;
  private assets: Promise<Record<string, Asset>> | null = null;

  /** 止まった den のプロンプトと、止まり方のマーク（プロンプトの SHA-256 の頭 16 字）。止まっていなければ null。 */
  private readonly halt: { request: string; url: string; mark: string } | null;

  constructor(private readonly options: SiteOptions) {
    this.now = options.now ?? Date.now;
    this.halt = options.halt ? { ...options.halt, mark: createHash("sha256").update(options.halt.request).digest("hex").slice(0, 16) } : null;
    this.login = new Login(options.auth, this.now);
  }

  /** 受けて応答する。メソッド・パス・ステータスコード・所要時間・User-Agent を記録する（SSE は応答を始めるまでの時間）。 */
  async handle(request: Request, server?: IdleControl): Promise<Response> {
    const at = received();
    const { pathname } = new URL(request.url);
    let response: Response;
    try {
      response = await this.route(request, pathname, server);
    } catch (error) {
      console.error(error);
      response = new Response(null, { status: 500 });
    }
    console.log(requestLine(request, pathname, response.status, at, { prefix: "web" }));
    return response;
  }

  /** 人格を動かす den。止まった den では、ここに来る前に断る。 */
  private manager(): Manager {
    if (!this.options.manager) throw new Error("止まった den には manager がありません");
    return this.options.manager;
  }

  private async route(request: Request, pathname: string, server?: IdleControl): Promise<Response> {
    const { method } = request;
    const read = method === "GET" || method === "HEAD";
    const halt = this.halt;
    if (read && pathname === "/health") return Response.json(halt === null ? { ok: true } : { ok: true, halted: halt.mark }, { headers: { "Cache-Control": "no-store" } });
    if (read && pathname === "/login") return loginPage(null);
    if (method === "POST" && pathname === "/login") return this.submitLogin(request);
    this.assets ??= loadAssets();
    const asset = (await this.assets)[pathname];
    // manifest とアイコンと service worker は cookie なしで配る（ホーム画面のアイコンやインストールは cookie を付けずに取りに来る。秘密は入っていない）
    if (read && asset?.open) return send(request, asset);

    const key = this.session(request);
    if (halt !== null) return this.halted(request, pathname, key, halt);
    if (pathname.startsWith("/api/")) {
      if (!key) return failure("unauthorized", "ログインしてください", 401);
      if (pathname === EVENTS_PATH) return this.events(request);
      // clone を待つツールは、アイドル切断（idleTimeout）を外す。clone は den の側で上限まで待って止める
      if (method === "POST" && LONG_TOOLS.has(pathname)) server?.timeout(request, 0);
      return handleApi(this.manager(), request, { origins: new Set([this.options.origin]) });
    }
    if (pathname === "/logout") return method === "POST" ? this.logout(request, key) : new Response(null, { status: 405, headers: { Allow: "POST" } });
    if (!read) return new Response(null, { status: 405, headers: { Allow: "GET, HEAD" } });
    if (!key) return redirect("/login");

    if (pathname === "/") return this.home(request);
    const prefix = [PAGE_PATH, REPO_PATH].find((path) => pathname.startsWith(path));
    const scope = prefix ? pathname.slice(prefix.length) : null;
    if (scope && !scope.includes("/")) {
      let id: string;
      try {
        id = decodeURIComponent(scope);
      } catch {
        return new Response(null, { status: 404 });
      }
      const query = new URL(request.url).searchParams;
      // 前の人格の画面のアドレスは、リポジトリの画面に移す
      if (prefix === PAGE_PATH) return redirect(movedPage(id, query));
      // リポジトリの画面が受けるのは短縮名（メインの id と同じ）だけ。担当の id は受けない
      if (id.includes("--")) return new Response(null, { status: 404 });
      // リポジトリの画面のホームは、`/` と同じく表示する人格がいない。短縮名はコンソールがアドレスから読む
      if (query.get("view") === "home") return this.home(request);
      // 最初の表示の内容を埋め込む（HEAD では読まない）。読めなければ埋め込まず、コンソールはツールで読む
      const at = readAt(query.get("at"));
      const initial = method === "GET" ? await panelInitial(this.manager(), id, at, { limitMs: this.options.initialMs, signal: request.signal }) : null;
      const { page, csp } = panelPage(id, initial);
      return send(request, page, {
        "Content-Security-Policy": csp,
        // 外への移動（GitHub など）に tailnet の URL と人格の id を渡さない
        "Referrer-Policy": "no-referrer",
      });
    }
    return asset ? send(request, asset) : new Response(null, { status: 404 });
  }

  /**
   * コンソールへの変化の送り出し（SSE）。`GET /api/events?repo=<リポジトリの短縮名>&<リビジョン>=<値>…`。リビジョンはコンソールが持っている内容のリビジョン（`stream.ts` の `sinceOf`）。
   * Origin が付いていれば、自分のサイトのものだけを受ける。
   */
  private async events(request: Request): Promise<Response> {
    if (request.method !== "GET") return failure("method_not_allowed", "GET で呼びます", 405, { Allow: "GET" });
    if (!this.sameSite(request)) return failure("forbidden", "受けない Origin です", 403);
    const params = new URL(request.url).searchParams;
    // repo がなければコンソールのホーム（人格の一覧とホームのリビジョンだけを送る）
    const repo = params.get("repo") || null;
    let since;
    try {
      since = sinceOf(params);
    } catch (error) {
      return errorResponse(error);
    }
    return panelStream(this.manager(), repo, since, { ...this.options.stream, signal: request.signal });
  }

  /**
   * 止まった den（マイグレーションが止まった）のエンドポイント。コンソールのページ（`/`・`/r/<短縮名>` と、前の `/p/<id>`）には「den の更新が止まっています」のページを出し、
   * /api/ は 503 で断る。ログインとログアウトはいつもどおり。
   */
  private halted(request: Request, pathname: string, key: string | null, halt: { request: string; url: string; mark: string }): Promise<Response> | Response {
    const { method } = request;
    // 開いたままのコンソールは、この `halted` を見たら読み直して、止まったページを開く（panel/web-port.js）
    if (pathname.startsWith("/api/")) return key ? failure("halted", haltMessage, 503) : failure("unauthorized", "ログインしてください", 401);
    if (pathname === "/logout") return method === "POST" ? this.logout(request, key) : new Response(null, { status: 405, headers: { Allow: "POST" } });
    if (method !== "GET" && method !== "HEAD") return new Response(null, { status: 405, headers: { Allow: "GET, HEAD" } });
    if (!key) return redirect("/login");
    if (pathname !== "/" && !pathname.startsWith(PAGE_PATH) && !pathname.startsWith(REPO_PATH)) return new Response(null, { status: 404 });
    const page = haltPage(halt);
    // コンソールのページの代わり。内容はプロンプトから作るので、ETag は付けない
    const sha = createHash("sha256").update(HALT_SCRIPT).digest("base64");
    return new Response(method === "HEAD" ? null : page, {
      // service worker は 502・503・504 を「つながりません」にするので、200 で返す
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
        "Content-Security-Policy": `default-src 'none'; script-src 'sha256-${sha}'; connect-src 'self'; style-src 'unsafe-inline'; img-src 'self'; manifest-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'`,
        "Referrer-Policy": "no-referrer",
      },
    });
  }

  /** cookie のトークンが合えば、auth-store のキー（トークンのハッシュ）。 */
  private session(request: Request): string | null {
    const value = cookie(request, COOKIE);
    if (!value) return null;
    const key = hash(value);
    const record = this.webTokens()[key];
    return record && record.expiresAt > this.now() ? key : null;
  }

  private webTokens() {
    return (this.options.auth.data.webTokens ??= {});
  }

  private async submitLogin(request: Request): Promise<Response> {
    if (!this.sameSite(request)) return failure("forbidden", "受けない Origin です", 403);
    const form = await request.formData().catch(() => null);
    const result = await this.login.verify(String(form?.get("password") ?? ""), String(form?.get("totp") ?? ""));
    if (result === "locked") return loginPage("試行回数が上限に達しました。しばらく待ってください。", 429);
    if (result === "invalid") return loginPage("パスワードかコードが違います。", 401);
    const tokens = this.webTokens();
    const now = this.now();
    for (const [key, record] of Object.entries(tokens)) if (record.expiresAt <= now) delete tokens[key];
    const value = token();
    const key = hash(value);
    tokens[key] = { createdAt: now, expiresAt: now + TOKEN_TTL };
    // 保存できなければ、そのログインは失敗にする。コードは使ったことにしたままで（安全な側）、次のコードでやり直してもらう
    if (!(await this.options.auth.trySave())) {
      delete tokens[key]; // 保存できなかったトークンは使わせない
      return loginPage(SAVE_FAILED, 500);
    }
    // Lax: ほかのアプリやサイトのリンクから開いても付く。書き換えるエンドポイント（/api、/logout）は Origin で確かめる
    return redirect("/", `${COOKIE}=${value}; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=${TOKEN_TTL / 1000}`);
  }

  private async logout(request: Request, key: string | null): Promise<Response> {
    if (!this.sameSite(request)) return failure("forbidden", "受けない Origin です", 403);
    if (key) {
      delete this.webTokens()[key];
      await this.options.auth.save();
    }
    return redirect("/login", `${COOKIE}=; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=0`);
  }

  /** Origin が付いていれば、自分のサイトか。 */
  private sameSite(request: Request): boolean {
    const origin = request.headers.get("origin");
    return origin === null || origin === this.options.origin;
  }

  /** コンソールのホーム（人格をまたいだタイムラインと対応中の issue。#624）。内容は埋め込まず、コンソールがツールで読む。 */
  private home(request: Request): Response {
    const { page, csp } = panelPage(null, null);
    return send(request, page, { "Content-Security-Policy": csp, "Referrer-Policy": "no-referrer" });
  }
}

function cookie(request: Request, name: string): string | null {
  for (const part of (request.headers.get("cookie") ?? "").split(";")) {
    const at = part.indexOf("=");
    if (at > 0 && part.slice(0, at).trim() === name) {
      try {
        return decodeURIComponent(part.slice(at + 1).trim()) || null;
      } catch {
        return null;
      }
    }
  }
  return null;
}

/**
 * 前の人格の画面（`/p/<id>?view=<ペイン>&at=<記録の seq>&issue=<番号>`）のアドレスにあたる、リポジトリの画面のアドレス。
 * イシューのペインはそのイシュー、ほかはその人格の列を見せたメンバー（記録を選んでいれば、その詳細も）。
 */
function movedPage(id: string, query: URLSearchParams): string {
  const repo = id.split("--")[0]!;
  const to = new URLSearchParams();
  if (["issues", "issue"].includes(query.get("view") ?? "")) {
    const issue = query.get("issue") ?? "";
    to.set("view", "issues");
    if (/^[1-9]\d{0,9}$/.test(issue)) to.set("issue", issue);
  } else {
    const at = readAt(query.get("at"));
    to.set("view", "members");
    if (at !== null) to.set("at", String(at));
    if (id !== repo) to.set("of", id);
  }
  return `${REPO_PATH}${encodeURIComponent(repo)}?${to}`;
}

function redirect(location: string, setCookie?: string): Response {
  const headers: Record<string, string> = { Location: location, "Cache-Control": "no-store" };
  if (setCookie) headers["Set-Cookie"] = setCookie;
  return new Response(null, { status: 303, headers });
}

/** ETag を付けて返す。`If-None-Match` が合えば 304。ETag のないもの（etag が null）は ETag を付けず、304 も返さない。HEAD は GET と同じヘッダーでボディなし。 */
function send(request: Request, { body, type, etag }: Asset, extra: Record<string, string> = {}): Response {
  const headers = { "Content-Type": type, "Cache-Control": "private, no-cache", ...(etag === null ? {} : { ETag: etag }), "X-Content-Type-Options": "nosniff", ...extra };
  const match = (request.headers.get("if-none-match") ?? "").split(",").map((tag) => tag.trim().replace(/^W\//, ""));
  if (etag !== null && (match.includes(etag) || match.includes("*"))) return new Response(null, { status: 304, headers });
  return new Response(request.method === "HEAD" ? null : body, { headers });
}

function loginPage(error: string | null, status = 200): Response {
  const alert = error ? `<p role="alert">${escapeHtml(error)}</p>` : "";
  const page = html(
    `${TITLEBAR}
<h1>den にログイン</h1>
${alert}
<form method="post" action="/login">
<label>パスワード<input type="password" name="password" autocomplete="current-password" required autofocus></label>
<label>認証コード<input name="totp" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9 ]*" required></label>
<button>ログイン</button>
</form>
${SW_SCRIPT}`,
    status,
    // ホーム画面のアプリの中でも開くので、コンソールと同じ head（色、viewport-fit=cover）にし、地の色と safe-area を合わせる
    { head: PANEL_HEAD, style: LOGIN_STYLE },
  );
  // no-referrer では、フォームの POST の Origin が null になり、自分のサイトか確かめられない
  page.headers.set("Referrer-Policy", "same-origin");
  // ログインの画面でも service worker を置く（つながらないときに「つながりません」を出す）。読む script は自分のサイトの /sw-register.js だけ。
  // アイコンと manifest も自分のサイトから読む
  page.headers.set("Content-Security-Policy", "default-src 'none'; script-src 'self'; worker-src 'self'; img-src 'self'; manifest-src 'self'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'");
  return page;
}

/**
 * issue の本文の画像と動画（GitHub の添付）の置き場。添付は github.com の URL で、githubusercontent.com の下の置き場へ移す
 * （非公開のリポジトリの添付の private-user-images、古い添付、外の画像の中継の camo もここ）。
 * それ以外の置き場は読まない（コンソールは読み込めない画像と動画を「画像: <説明>」「動画: <説明>」の字に替える）。
 */
const BODY_MEDIA_SOURCES = "https://github.com https://*.githubusercontent.com";

/** issue の本文の絵文字の画像（`:shipit:` など）の置き場。 */
const BODY_EMOJI_ORIGIN = "https://github.githubassets.com";

/**
 * コンソールのページと CSP。id を入れる script は CSP のハッシュで許す。最初の表示の内容（initial）は JSON の script で、実行しないのでハッシュは要らない。
 * 外の画像は、同僚の issue の作者のプロフィール画像の置き場（`AVATAR_ORIGIN`）と、issue の本文の画像の GitHub の置き場（`BODY_MEDIA_SOURCES`）と、
 * 本文の絵文字の画像の置き場（`BODY_EMOJI_ORIGIN`）だけを読む。
 * 動画は、issue の本文の動画の GitHub の置き場だけから読む。
 */
function panelPage(id: string | null, initial: PanelInitial | null): { page: Asset; csp: string } {
  const script = panelScript(id);
  const sha = createHash("sha256").update(script).digest("base64");
  return {
    // 内容は開くたびに den が作るので、ETag を付けない（使い回すときは den から取り直す。戻る・進むでは bfcache から戻せる）
    page: { body: panelDocument(script, panelAssets.version, initial), type: "text/html; charset=utf-8", etag: null },
    csp: `default-src 'self'; script-src 'self' 'sha256-${sha}'; style-src 'self' 'unsafe-inline'; img-src 'self' data: ${AVATAR_ORIGIN} ${BODY_MEDIA_SOURCES} ${BODY_EMOJI_ORIGIN}; media-src ${BODY_MEDIA_SOURCES}; frame-ancestors 'none'; base-uri 'none'; form-action 'self'`,
  };
}
