// HTTP サーバーの小さなページ（ログインなど）と、ログインのトークン。
import { createHash, randomBytes } from "node:crypto";

/** 乱数のトークン（32 バイト、base64url）。 */
export function token(): string {
  return randomBytes(32).toString("base64url");
}

/** トークンを保存するときのキー（SHA-256 の 16 進）。 */
export function hash(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

/**
 * ログインなどの小さなページ。page.head は文字コード・画面・タイトルの代わりに置く head、page.style は既定の見た目の後に足す CSS
 * （HTTP サーバーのログインの画面が、ホーム画面のアプリの色と safe-area に合わせるのに使う）。
 */
export function html(body: string, status: number, page: { head?: string; style?: string } = {}): Response {
  const head = page.head ?? `<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>den</title>`;
  const document = `<!doctype html><html lang="ja">${head}
<style>
:root{color-scheme:light dark}
body{font:16px/1.6 system-ui,sans-serif;max-width:420px;margin:0 auto;padding:24px 16px}
h1{font-size:22px;margin:0 0 8px}
form{display:grid;gap:14px;margin-top:16px}
label{display:grid;gap:4px;font-size:14px}
input{font:inherit;padding:10px 12px;border:1px solid #8a94a0;border-radius:10px;background:transparent;color:inherit}
button{font:inherit;font-weight:600;min-height:48px;border:0;border-radius:10px;background:#1d6788;color:#fff}
[role=alert]{color:#c0392b}
${page.style ?? ""}</style>${body}</html>`;
  return new Response(document, {
    status,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
      "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
      "Referrer-Policy": "no-referrer",
    },
  });
}

export function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]!);
}
