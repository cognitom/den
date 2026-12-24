// HTTP サーバー。tailnet の中だけに出すコンソールのサイト（`tailscale serve --https=7443` の先）。
import { createHash } from "node:crypto";
import icon192 from "../../console/icons/icon-192.png" with { type: "file" };
import icon512 from "../../console/icons/icon-512.png" with { type: "file" };
import appleTouchIcon from "../../console/icons/apple-touch-icon.png" with { type: "file" };
import { received, requestLine } from "./access-log.ts";
import { handleApi } from "../api/api.ts";
import type { AuthStore } from "./auth-store.ts";
import { DenError, errorResponse, failure } from "../state/errors.ts";
import { signinUrl } from "../state/push.ts";
import { Login, SAVE_FAILED } from "./login.ts";
import type { Manager } from "../manager.ts";
import { escapeHtml, hash, html, token } from "./html.ts";
import { consoleAssets } from "./panel.ts";
import { AVATAR_ORIGIN } from "../state/work.ts";
import { panelStream, type StreamOptions, sinceOf } from "./stream.ts";
import { readAt } from "../../console/zoom.js";
import { CONSOLE_CSS, CONSOLE_JS, consoleDocument, GROUND, HALT_SCRIPT, haltPage, LARGE_SCREEN_SCRIPT, LOGIN_STYLE, PAGE_PATH, PANEL_HEAD, REPO_PATH, SERVICE_WORKER, SW_REGISTER, SW_SCRIPT, TITLEBAR, TOKEN_TTL } from "./site-page.ts";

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
/** Claude のサインインの承認の後の受け口のパス（`Site.signinCallback`）。 */
export const SIGNIN_CALLBACK = "/signin/callback";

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
    theme_color: GROUND.light,
    background_color: GROUND.light,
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
    [CONSOLE_JS]: asset(consoleAssets.js, "text/javascript; charset=utf-8"),
    [CONSOLE_CSS]: asset(consoleAssets.css, "text/css; charset=utf-8"),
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
   * den のマイグレーションが止まったときのプロンプト（src/maintenance/migrations.ts の haltRequest）と、その中の手順書の URL（haltUrl）。渡せば、コンソールのページの代わりに
   * 「den の更新が止まっています」のページ（src/web/site-page.ts の haltPage）を出し、/api/ は 503 の `halted` で断る。
   * /health は `halted` に止まり方のマーク（プロンプトのハッシュ）を足す。
   */
  halt?: { request: string; url: string };
  auth: AuthStore;
  origin: string;
  now?: () => number;
  /** コンソールへの変化の送り出しの間隔（合図、確かめ直し、まとめ）。省くと `stream.ts` の既定。 */
  stream?: Pick<StreamOptions, "heartbeatMs" | "refreshMs" | "settleMs">;
};

/** 待ち受けているサーバー（Bun の `Server`）のうち、リクエストごとのアイドル切断を変えるところ。 */
export type IdleControl = { timeout(request: Request, seconds: number): void };

/** アイドル切断を外すツール。clone を待つ（上限は `CLONE_TIMEOUT_MS`）間と、設定のバックアップ先をつなぐ・送るのを再開する（gh と push を待つ）間と、緊急停止で人格と裏のコマンドが止まるのを待つ間、ボディを返さないので。 */
const LONG_TOOLS: ReadonlySet<string> = new Set(["/api/add_repo", "/api/clone_repo", "/api/connect_backup", "/api/emergency_stop", "/api/set_backup_sync"]);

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
      // 長く待つツールは、アイドル切断（idleTimeout）を外す。clone や停止の待ちは、den の側で上限を決めている
      if (method === "POST" && LONG_TOOLS.has(pathname)) server?.timeout(request, 0);
      return handleApi(this.manager(), request, { origins: new Set([this.options.origin]) });
    }
    if (pathname === "/logout") return method === "POST" ? this.logout(request, key) : new Response(null, { status: 405, headers: { Allow: "POST" } });
    if (!read) return new Response(null, { status: 405, headers: { Allow: "GET, HEAD" } });
    if (!key) return redirect("/login");
    if (pathname === SIGNIN_CALLBACK && method === "GET") return this.signinCallback(request);

    const trial = trialMoved(request);
    if (trial) return redirect(trial);
    if (isConsolePage(pathname)) return consolePage(request);
    // 前の人格の画面のアドレス（/p/<id>）は、リポジトリの画面に移す
    const old = pathname.startsWith(PAGE_PATH) ? pathname.slice(PAGE_PATH.length) : null;
    if (old && !old.includes("/")) {
      let id: string;
      try {
        id = decodeURIComponent(old);
      } catch {
        return new Response(null, { status: 404 });
      }
      return redirect(movedPage(id, new URL(request.url).searchParams));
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
   * Claude のサインインの承認の後の受け口（`GET /signin/callback?code=<コード>&state=<state>`。#1409）。`code` と `state` を、承認を待っている `claude auth login` の
   * localhost の受け口へそのまま回し、回したプロファイルの「サインイン」の画面へ移す。den のアプリが、承認の画面から戻ったところを受けて呼ぶ。
   */
  private async signinCallback(request: Request): Promise<Response> {
    const params = new URL(request.url).searchParams;
    try {
      return redirect(signinUrl(await this.manager().signinDesk.signinCallback(params.get("code"), params.get("state"))));
    } catch (error) {
      if (!(error instanceof DenError)) throw error;
      const status = error.code === "invalid" ? 400 : error.code === "not_found" ? 404 : 503;
      return new Response(`サインインのコードを Claude に渡せませんでした: ${error.message}\n`, { status, headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" } });
    }
  }

  /**
   * 止まった den（マイグレーションが止まった）のエンドポイント。コンソールのページ（`/`・`/r/<短縮名>` と、前の `/p/<id>`）には「den の更新が止まっています」のページを出し、
   * /api/ は 503 で断る。ログインとログアウトはいつもどおり。
   */
  private halted(request: Request, pathname: string, key: string | null, halt: { request: string; url: string; mark: string }): Promise<Response> | Response {
    const { method } = request;
    // 開いたままのコンソールは、この `halted` を見たら読み直して、止まったページを開く（console/web-port.js）
    if (pathname.startsWith("/api/")) return key ? failure("halted", haltMessage, 503) : failure("unauthorized", "ログインしてください", 401);
    if (pathname === "/logout") return method === "POST" ? this.logout(request, key) : new Response(null, { status: 405, headers: { Allow: "POST" } });
    if (method !== "GET" && method !== "HEAD") return new Response(null, { status: 405, headers: { Allow: "GET, HEAD" } });
    if (!key) return redirect("/login");
    const trial = trialMoved(request);
    if (trial) return redirect(trial);
    if (!pathname.startsWith(PAGE_PATH) && !pathname.startsWith(REPO_PATH) && !isConsolePage(pathname)) return new Response(null, { status: 404 });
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

/**
 * コンソールを試していたアドレス（`/panel2` と `/panel2/r/<短縮名>`）にあたる、今のアドレス（`/` と `/r/<短縮名>`。クエリはそのまま）。ほかは null。
 * 開いたままのページが読み直したときや、ホーム画面とブックマークから開いたときに、白い 404 にしない。
 */
function trialMoved(request: Request): string | null {
  const { pathname, search } = new URL(request.url);
  if (pathname === "/panel2") return `/${search}`;
  if (!pathname.startsWith("/panel2/r/")) return null;
  const to = pathname.slice("/panel2".length);
  return isConsolePage(to) ? `${to}${search}` : null;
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
 * コンソールのページの CSP。head の script（script）は CSP のハッシュで許す。
 * 外の画像は、同僚の issue の作者のプロフィール画像の置き場（`AVATAR_ORIGIN`）と、issue の本文の画像の GitHub の置き場（`BODY_MEDIA_SOURCES`）と、
 * 本文の絵文字の画像の置き場（`BODY_EMOJI_ORIGIN`）だけを読む。
 * 動画は、issue の本文の動画の GitHub の置き場だけから読む。
 */
function pageCsp(script: string): string {
  const sha = createHash("sha256").update(script).digest("base64");
  return `default-src 'self'; script-src 'self' 'sha256-${sha}'; style-src 'self' 'unsafe-inline'; img-src 'self' data: ${AVATAR_ORIGIN} ${BODY_MEDIA_SOURCES} ${BODY_EMOJI_ORIGIN}; media-src ${BODY_MEDIA_SOURCES}; frame-ancestors 'none'; base-uri 'none'; form-action 'self'`;
}

/**
 * コンソールのページのパスか。`/`（ホーム）と `/r/<短縮名>`（リポジトリの画面）。
 * 短縮名は、`/` を含まず、読める（decodeURIComponent できる）もので、担当の id（`--` を含む）は受けない。
 */
function isConsolePage(pathname: string): boolean {
  if (pathname === "/") return true;
  if (!pathname.startsWith(REPO_PATH)) return false;
  const scope = pathname.slice(REPO_PATH.length);
  if (!scope || scope.includes("/")) return false;
  try {
    return !decodeURIComponent(scope).includes("--");
  } catch {
    return false;
  }
}

/**
 * コンソールのページ。内容は埋め込まず、コンソールがツールと SSE で読む。どのアドレスでも同じページなので ETag を付ける。
 * 外への移動（GitHub など）に tailnet の URL とリポジトリの短縮名を渡さない（no-referrer）。
 */
function consolePage(request: Request): Response {
  const body = consoleDocument(consoleAssets.version);
  return send(request, { body, type: "text/html; charset=utf-8", etag: etagOf(body) }, { "Content-Security-Policy": pageCsp(LARGE_SCREEN_SCRIPT), "Referrer-Policy": "no-referrer" });
}
