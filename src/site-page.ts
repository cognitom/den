// HTTP サーバーのコンソールのページの形と、service worker の内容。
// Bun に固有の読み込みを持たないので、撮影（node の test/panel/web-page.mjs）からも読む。

/** コンソールの地の色（panel.css の --bg）。明るいモードと暗いモード。 */
export const BG = { light: "#f9f9f7", dark: "#151515" };

/**
 * コンソールのページの head の、文字コード・画面・色・アイコン・manifest。
 * ステータスバーの色は地の色（明暗）に揃え、iOS のホーム画面のアプリでは地を画面の一番上まで広げる（black-translucent）。
 * Android の Chrome でキーボードが出たらコンソールの高さを縮め（interactive-widget=resizes-content）、下に付くシートをキーボードのすぐ上に出す。
 */
export const PANEL_HEAD = `<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover,interactive-widget=resizes-content"><title>den</title>
<meta name="theme-color" content="${BG.light}" media="(prefers-color-scheme: light)"><meta name="theme-color" content="${BG.dark}" media="(prefers-color-scheme: dark)">
<meta name="mobile-web-app-capable" content="yes"><meta name="apple-mobile-web-app-status-bar-style" content="black-translucent"><meta name="apple-mobile-web-app-title" content="den">
<link rel="icon" href="/icons/icon-192.png" type="image/png"><link rel="apple-touch-icon" href="/icons/apple-touch-icon.png"><link rel="manifest" href="/manifest.webmanifest">`;

/** service worker を置く script。コンソールのページとログインの画面が読む。 */
export const SW_SCRIPT = `<script src="/sw-register.js"></script>`;

/**
 * コンソールの CSS を読まない画面（ログインの画面、「つながりません」）の、上端のつかめるバー。アプリとして開いてタイトルバーをなくしたウィンドウ
 * （display-mode: window-controls-overlay）でだけ出し、ウィンドウの操作ボタンを除いたタイトルバーの場所（env(titlebar-area-*)）に置く。
 * 内容はこのバーの下から始める（TITLEBAR_STYLE の --tbh。ふだんは 0）ので、操作ボタンは内容に重ならない。body の先頭に置く。
 */
export const TITLEBAR = `<div class="tbar" aria-hidden="true"></div>`;
export const TITLEBAR_STYLE = `.tbar{display:none}:root{--tbh:0px}
@media (display-mode:window-controls-overlay){:root{--tbh:env(titlebar-area-height,0px)}.tbar{display:block;position:fixed;z-index:1;top:env(titlebar-area-y,0px);left:env(titlebar-area-x,0px);width:env(titlebar-area-width,100%);height:var(--tbh);-webkit-app-region:drag;app-region:drag}}
`;

/**
 * HTTP サーバーのログインの画面に足す CSS。地と字の色をコンソールに揃え（theme-color と同じ）、上端と左右の safe-area を避ける。
 * アプリとして開いてタイトルバーをなくしたウィンドウでは、上端のつかめるバー（TITLEBAR）の下から始める。
 * head には PANEL_HEAD を使う（viewport-fit=cover、interactive-widget=resizes-content、明暗の theme-color、ホーム画面のアプリの設定）。
 */
export const LOGIN_STYLE = `${TITLEBAR_STYLE}body{background:${BG.light};color:#131313;padding:calc(24px + env(safe-area-inset-top,0px) + var(--tbh)) max(16px,env(safe-area-inset-right,0px)) calc(24px + env(safe-area-inset-bottom,0px)) max(16px,env(safe-area-inset-left,0px))}
@media (prefers-color-scheme:dark){body{background:${BG.dark};color:#f9f9f7}}
html{touch-action:manipulation}
`;

/** ログインの cookie の長さ（ms）。 */
export const TOKEN_TTL = 90 * 24 * 3_600_000;
/** 前の人格の画面のパスの頭。`<PAGE_PATH><id を encodeURIComponent したもの>`。リポジトリの画面へ移す（src/site.ts の movedPage）。 */
export const PAGE_PATH = "/p/";
/** リポジトリの画面のパスの頭。`<REPO_PATH><リポジトリの短縮名を encodeURIComponent したもの>`。 */
export const REPO_PATH = "/r/";

/** 大きな画面の、画面の長い辺の下限（CSS の px）。panel/common.js の LARGE_SCREEN と同じ数にする（bun test で確かめる）。 */
export const LARGE_SCREEN = 1200;

/**
 * 大きな画面（画面の長い辺が LARGE_SCREEN 以上）なら html に den-large を付ける script の内容。コンソールを 0.875 倍で描くマーク（panel.css）。
 * HTTP サーバーでは、コンソールの CSS より前に head で付ける。
 */
export const LARGE_SCREEN_SCRIPT = `if(Math.max(screen.width,screen.height)>=${LARGE_SCREEN})document.documentElement.classList.add("den-large");`;

/** script の中に置く JSON。`<` を逃がし、値の中の </script> で script が終わらないようにする。 */
const scriptJson = (value: unknown): string => JSON.stringify(value).replace(/</g, "\\u003c");

/**
 * コンソールのページの、人格の id を入れる script の内容。ページの値（window.DEN_WEB: リポジトリの画面のパスの頭）も渡す。
 * コンソールはリポジトリを差し替えるときに、この値でアドレスを書く。先頭で大きな画面のマークも付ける（LARGE_SCREEN_SCRIPT）。head に置く。
 * id が null ならコンソールのホーム（人格をまたいだタイムラインと対応中の issue。`/`）。
 */
export function panelScript(id: string | null): string {
  const web = { repo: REPO_PATH };
  return `${LARGE_SCREEN_SCRIPT}window.DEN_SCOPE=${scriptJson(id)};window.DEN_WEB=${scriptJson(web)};`;
}

/** コンソールのページに埋め込む最初の表示の内容（src/initial.ts）を入れる script の id。panel/initial.js が読む。 */
export const INITIAL_ID = "den-initial";

/**
 * 最初の表示の内容を入れる script（`type="application/json"`。実行しないので CSP のハッシュは要らない）。内容がなければ空。
 * JSON の `<` は逃がし、値の中の </script> で script が終わらないようにする。
 */
export function initialScript(initial: unknown): string {
  return initial === null || initial === undefined ? "" : `<script type="application/json" id="${INITIAL_ID}">${scriptJson(initial)}</script>`;
}

/**
 * コンソールのページ。script は人格の id を入れる script の内容（panelScript）、version はコンソールの JS と CSS の URL に付けるバージョン（なければ付けない）。
 * initial は最初の表示の内容（src/initial.ts。なければ埋め込まない）。コンソールの JS より前に置く。
 */
export function panelDocument(script: string, version?: string, initial?: unknown): string {
  const q = version ? `?v=${version}` : "";
  return `<!doctype html><html lang="ja"><head>${PANEL_HEAD}
<script>${script}</script><link rel="stylesheet" href="/panel.css${q}"></head><body>
<div class="layout"><aside id="drawer" class="drawer" aria-label="画面とリポジトリの一覧"></aside><div class="col"><div class="main"><main id="view" class="view" aria-label="人格"></main></div><footer class="statusbar" id="statusbar" aria-label="状態"></footer></div></div>
<div id="scrim" class="scrim"></div><div class="toasts" id="toasts" aria-live="polite"></div>
${initialScript(initial)}<script src="/panel.js${q}"></script>${SW_SCRIPT}</body></html>`;
}

/** den に届かないときに service worker が出すページ。「つながりません」と読み直すボタン。地の色はコンソールと同じ。 */
export const OFFLINE_PAGE = `<!doctype html><html lang="ja"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<meta name="theme-color" content="${BG.light}" media="(prefers-color-scheme: light)"><meta name="theme-color" content="${BG.dark}" media="(prefers-color-scheme: dark)"><title>den</title>
<style>
:root{color-scheme:light dark;--bg:${BG.light};--fg:#131313;--muted:#6b6b68;--line:#e1e1df;--surface:#ffffff}
@media (prefers-color-scheme:dark){:root{--bg:${BG.dark};--fg:#f9f9f7;--muted:#a3a3a0;--line:#383838;--surface:#20201f}}
html{touch-action:manipulation}
${TITLEBAR_STYLE}body{margin:0;min-height:100vh;min-height:100dvh;display:grid;place-content:center;justify-items:center;gap:12px;padding:calc(env(safe-area-inset-top,0px) + var(--tbh)) max(16px,env(safe-area-inset-right,0px)) env(safe-area-inset-bottom,0px) max(16px,env(safe-area-inset-left,0px));box-sizing:border-box;background:var(--bg);color:var(--fg);font:16px/1.6 system-ui,sans-serif;text-align:center}
h1{margin:0;font-size:18px}
p{margin:0;color:var(--muted);font-size:14px;max-width:36ch}
button{font:inherit;font-size:15px;min-height:44px;padding:0 20px;border:1px solid var(--line);border-radius:22px;background:var(--surface);color:var(--fg);cursor:pointer}
</style></head><body>
${TITLEBAR}
<h1>つながりません</h1>
<p>den に届きません。ホストの den か tailscale serve が止まっているか、tailnet につながっていない可能性があります。</p>
<button type="button" id="retry">読み直す</button>
<script>
document.getElementById("retry").addEventListener("click",()=>location.reload());
addEventListener("online",()=>location.reload());
document.addEventListener("visibilitychange",()=>{if(document.visibilityState==="visible")location.reload()});
</script></body></html>`;

/** 「den の更新が止まっています」のページが den（/health）を見る間隔（ms）。 */
export const HALT_POLL_MS = 3000;

/**
 * 「den の更新が止まっています」のページの script。プロンプトをコピーする。den が起動し直した（/health に届かなかった後に届いた）か、
 * /health の `halted`（止まり方のマーク）がページのマーク（main の data-halt）と違えば（止まっていない den、別の止まり方の den）、
 * 読み直していつものコンソールか今の止まったページにする。アプリに戻ってページが見えたときも読み直す。
 */
export const HALT_SCRIPT = `const ask=document.getElementById("ask"),copy=document.getElementById("copy"),label=copy.querySelector("span");
copy.addEventListener("click",async()=>{try{await navigator.clipboard.writeText(ask.textContent)}catch{const r=document.createRange();r.selectNodeContents(ask);const s=getSelection();s.removeAllRanges();s.addRange(r);document.execCommand("copy")}label.textContent="コピーしました";setTimeout(()=>{label.textContent="コピー"},2000)});
const mark=document.querySelector("main").dataset.halt;let down=false;
setInterval(async()=>{try{const r=await fetch("/health",{cache:"no-store"});if(!r.ok){down=true;return}const h=await r.json();if(down||h.halted!==mark)location.reload()}catch{down=true}},${HALT_POLL_MS});
document.addEventListener("visibilitychange",()=>{if(document.visibilityState==="visible")location.reload()});`;

/**
 * den のマイグレーションが止まったときに、コンソールのページの代わりに出すページ。コンソールの CSS を読まず（「つながりません」と同じ作り）、den.db も読まない。
 * 出すのはアイコン、見出し、一言、プロンプトのフィールド（下にコピーのボタン）だけ。halt.request はプロンプト、halt.url はその中の手順書の URL（リンクにするのはこれだけ）、
 * halt.mark は止まり方のマーク（HTTP サーバーの /health の `halted` と同じ。ページの script が比べる）。
 */
export function haltPage(halt: { request: string; url: string; mark: string }): string {
  const { request, url, mark } = halt;
  // プロンプトの中の手順書の URL（末尾にある最後のもの）だけをリンクにする。理由（例外の頭）に同じ字があってもリンクにしない
  const at = request.lastIndexOf(url);
  const linked = at < 0
    ? escapeText(request)
    : `${escapeText(request.slice(0, at))}<a href="${escapeText(url)}" target="_blank" rel="noopener noreferrer">${escapeText(url)}</a>${escapeText(request.slice(at + url.length))}`;
  return `<!doctype html><html lang="ja"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<meta name="theme-color" content="${BG.light}" media="(prefers-color-scheme: light)"><meta name="theme-color" content="${BG.dark}" media="(prefers-color-scheme: dark)"><title>den</title>
<link rel="icon" href="/icons/icon-192.png" type="image/png"><link rel="manifest" href="/manifest.webmanifest">
<style>
:root{color-scheme:light dark;--bg:${BG.light};--fg:#131313;--muted:#6b6b68;--line:#e1e1df;--surface:#ffffff;--accent:#b85434;--crit:#b1352e;--crit-soft:#f5e1dc}
@media (prefers-color-scheme:dark){:root{--bg:${BG.dark};--fg:#f9f9f7;--muted:#a3a3a0;--line:#383838;--surface:#20201f;--accent:#d97757;--crit:#ee7a70;--crit-soft:#3a211e}}
html{touch-action:manipulation}
${TITLEBAR_STYLE}body{margin:0;min-height:100vh;min-height:100dvh;padding:calc(56px + env(safe-area-inset-top,0px) + var(--tbh)) max(16px,env(safe-area-inset-right,0px)) calc(24px + env(safe-area-inset-bottom,0px)) max(16px,env(safe-area-inset-left,0px));box-sizing:border-box;background:var(--bg);color:var(--fg);font:16px/1.6 system-ui,"Hiragino Sans","Noto Sans JP",sans-serif}
main{max-width:560px;margin:0 auto}
.mark{display:grid;place-items:center;width:40px;height:40px;border-radius:50%;background:var(--crit-soft);color:var(--crit)}
.mark svg{width:20px;height:20px}
h1{margin:20px 0 4px;font-size:20px;line-height:1.4}
.lead{margin:0;color:var(--muted);font-size:14px}
.box{margin-top:24px;border:1px solid var(--line);border-radius:12px;background:var(--surface);overflow:hidden}
#ask{margin:0;padding:16px;font-size:15px;overflow-wrap:anywhere}
#ask a{color:var(--accent);text-decoration:none}
#copy{display:flex;align-items:center;justify-content:center;gap:8px;width:100%;min-height:48px;border:0;border-top:1px solid var(--line);background:transparent;color:var(--fg);font:inherit;font-size:15px;cursor:pointer}
#copy svg{width:16px;height:16px}
</style></head><body>
${TITLEBAR}
<main data-halt="${escapeText(mark)}">
<div class="mark" aria-hidden="true"><svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><circle cx="10" cy="10" r="8"/><path d="M10 5.5v5.5"/><path d="M10 14.2v.1"/></svg></div>
<h1>den の更新が止まっています</h1>
<p class="lead">この文を Claude Code に渡して、直してもらってください。</p>
<div class="box">
<p id="ask">${linked}</p>
<button type="button" id="copy"><svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true"><rect x="5" y="5" width="8" height="9" rx="1.5"/><path d="M3 11V3.5A1.5 1.5 0 0 1 4.5 2H10"/></svg><span>コピー</span></button>
</div>
</main>
<script>${HALT_SCRIPT}</script></body></html>`;
}

/** HTML の字を逃がす。 */
function escapeText(text: string): string {
  return text.replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]!);
}

/** 「つながりません」にする den のレスポンス。tailscale serve が den に届かないときの 502 と、その先の 503・504。 */
export const UNREACHABLE = [502, 503, 504];

/**
 * ページの移動で den のレスポンスを待つ上限（ms）。接続を受けたまま答えない相手（つながりの悪い回線、途中の入口など）に
 * いつまでも待たないよう、上限で切り上げる。
 */
export const NAVIGATION_LIMIT_MS = 8000;

/**
 * service worker（/sw.js）。受けるのは GET のページの移動だけ。den のレスポンスが NAVIGATION_LIMIT_MS までに届けばそのまま返し、
 * 届かないか UNREACHABLE のレスポンスなら「つながりません」のページを返す。上限に達した取得は abort して接続を残さない。何もキャッシュしない。
 * ブラウザの通知（Web Push。src/push.ts）も受けて、人格の名前と文を出す。出したら、通知に載った答えを待つ番号にない質問の通知（答え済み・取り下げ）を閉じる。押したら、開いているコンソール（ログインのページのほか）があれば前に出して「通知」の画面を開かせ
 * （ページに { den: "inbox" } を送る。panel/view-notify.js）、なければ通知の url（「通知」の画面）を新しく開く。
 * ブラウザが購読を替えたら（pushsubscriptionchange）、新しい購読を前の購読と同じ種類で den に登録し直し、前の購読を den から外す。
 */
export const SERVICE_WORKER = `// den の HTTP サーバーの service worker。src/site-page.ts が作る。
const OFFLINE = ${JSON.stringify(OFFLINE_PAGE)};
const UNREACHABLE = new Set(${JSON.stringify(UNREACHABLE)});
const LIMIT = ${NAVIGATION_LIMIT_MS};
const offline = () => new Response(OFFLINE, { status: 503, headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" } });
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => event.waitUntil((async () => {
  // 前の service worker が付けた navigation preload を外す（上限で止められない取得を残さない）
  if (self.registration.navigationPreload) await self.registration.navigationPreload.disable();
  await self.clients.claim();
})()));
self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.mode !== "navigate" || request.method !== "GET") return;
  event.respondWith((async () => {
    // 上限で取得を止め、答えない接続を残さない
    const stop = new AbortController();
    const timer = setTimeout(() => stop.abort(), LIMIT);
    try {
      const response = await fetch(request, { signal: stop.signal });
      return UNREACHABLE.has(response.status) ? offline() : response;
    } catch {
      return offline();
    } finally {
      clearTimeout(timer);
    }
  })());
});
self.addEventListener("push", (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch {}
  const title = typeof data.title === "string" && data.title ? data.title : "den";
  const url = typeof data.url === "string" && data.url.startsWith("/") ? data.url : "/";
  const tag = typeof data.tag === "string" ? data.tag : undefined;
  event.waitUntil((async () => {
    await self.registration.showNotification(title, {
      body: typeof data.body === "string" ? data.body : "",
      tag,
      icon: "/icons/icon-192.png",
      data: { url },
    });
    await closeAnswered(tag, data.waiting);
  })());
});
// 答え済み・取り下げの質問の通知を閉じる。waiting は den が送るときに答えを待つ番号。den がそのとき知っていた番号（受けた通知の番号まで）の
// うち、waiting にないものだけを閉じる（先に届いた後の質問の通知を、古い一覧で閉じない）
const questionNum = (tag) => {
  const m = /^#q(\\d+)$/.exec(typeof tag === "string" ? tag : "");
  return m ? Number(m[1]) : null;
};
const closeAnswered = async (tag, waiting) => {
  const upto = questionNum(tag);
  if (upto === null || !Array.isArray(waiting)) return;
  const open = new Set(waiting);
  for (const n of await self.registration.getNotifications()) {
    const num = questionNum(n.tag);
    if (num !== null && num <= upto && !open.has(num)) n.close();
  }
};
// den のツールを呼ぶ（panel/web-port.js と同じ /api/<ツールの名前>）。失敗は投げる
const callDen = async (tool, input) => {
  const response = await fetch("/api/" + tool, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(input), credentials: "same-origin" });
  if (!response.ok) throw new Error(tool + ": HTTP " + response.status);
  return response.json();
};
self.addEventListener("pushsubscriptionchange", (event) => {
  event.waitUntil((async () => {
    // 前の購読がオンにしていた種類を引き継ぐ。前の購読が分からないか、den から外していれば登録しない
    const old = event.oldSubscription;
    if (!old) return;
    const { public_key: key, kinds } = await callDen("get_push", { endpoint: old.endpoint });
    if (!kinds) return;
    const sub = event.newSubscription ?? await self.registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
    if (sub.endpoint === old.endpoint) return;
    await callDen("set_push", { subscription: sub.toJSON(), kinds });
    await callDen("remove_push", { endpoint: old.endpoint });
  })().catch((e) => console.warn("通知の購読を登録し直せません", e)));
});
self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const url = new URL(event.notification.data?.url || "/", self.location.origin).href;
  event.waitUntil((async () => {
    const pages = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    // 開いているコンソール（人格の画面なども）を前に出す。ログインのページ（/login で始まる）は選ばない
    const page = pages.find((c) => {
      const at = new URL(c.url);
      return at.origin === self.location.origin && !at.pathname.startsWith("/login") && "focus" in c;
    });
    if (page) {
      await page.focus();
      page.postMessage({ den: "inbox" });
      return;
    }
    await self.clients.openWindow(url);
  })());
});
`;

/** service worker を置く script（/sw-register.js）の内容。 */
export const SW_REGISTER = `if (navigator.serviceWorker) navigator.serviceWorker.register("/sw.js").catch((e) => console.warn("service worker を置けません", e));\n`;
