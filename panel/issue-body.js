// コンソールの、issue の本文（get_issue の body_html。GitHub が描き、危ないものを取り除いた HTML）を、イシューの詳細に差し込む形に整える。
// 取り除く処理は通さない（GitHub が取り除いた結果を使う。コンソールの CSP も、本文の中のスクリプトを動かさない）。整えるのは、リンクと画像と、GitHub の画面でだけ使う部品。
// - GitHub の画面でだけ使う部品（見出しのリンクのアイコン a.anchor、コードのコピーのボタン、隠した要素 .d-none）は外す（GitHub の CSS は読まないので、そのままだと見えてしまう）。
//   見出しのリンクのアイコンが持つ行き先の id（user-content-…）は、外す前に見出しへ移す（本文の中の見出しへのリンクの行き先）。
// - 図の埋め込み（mermaid など。js-render-needs-enrichment。GitHub の画面がスクリプトで描く）は、元のコードの pre だけにする（回るアイコンと空きは出さない）。
// - 画像だけを包むリンク（添付の画像を開くリンク、バッジのリンク）は、リンクでなくす（画像を押しても何も開かない）。字もあるリンクはリンクのまま。
// - ほかのリンクは、http と https を新しいタブで開く。相対の URL（/owner/repo/…、docs/spec/README.md など）は、issue の URL を起点に解いて開く。
//   本文の中のリンク（脚注・見出しなど、# で始まるもの）はそのまま（押すと bodyClick が本文の中で動かす）。
//   ほか（javascript:・mailto:、起点がないときの相対の URL など）は開かない（href を外す）。
// 読み込めない画像と動画は、mediaFailed で「画像: <説明>」「動画: <説明>」の字に替える（絵文字の画像は :shipit: などの字）。

/** GitHub の画面でだけ使う部品。本文から外す。 */
const CHROME = 'a.anchor, clipboard-copy, .zeroclipboard-container, .d-none';
const HEADING = 'h1, h2, h3, h4, h5, h6';

/**
 * body_html を整えた HTML を返す。読むのは template の中なので、画像はここでは読み込まない。
 * @param {string} source
 * @param {string | null} [base] 相対の URL を解く起点（issue の URL）。なければ相対のリンクは開かない
 * @param {Document} [doc] 試すときに渡す。ふだんは今のページ
 * @returns {string}
 */
export function bodyHtml(source, base = null, doc = document) {
  if (typeof source !== 'string' || !source.trim()) return '';
  const t = doc.createElement('template');
  t.innerHTML = source;
  const root = t.content;
  // 図の埋め込みは、中の元のコード（なければ data-plain の字）の pre にする
  for (const el of [...root.querySelectorAll('.js-render-needs-enrichment')]) {
    let pre = el.querySelector('pre');
    const plain = el.querySelector('[data-plain]')?.getAttribute('data-plain');
    if (!pre && plain) {
      pre = doc.createElement('pre');
      pre.textContent = plain;
    }
    if (pre) el.replaceWith(pre);
    else el.remove();
  }
  // 見出しのリンクのアイコンの id を、そのアイコンの見出しへ移す（GitHub の今の形はアイコンが見出しのすぐ後ろ、古い形は見出しの中）
  const heading = el => (el?.matches(HEADING) ? el : null);
  for (const a of [...root.querySelectorAll('a.anchor[id]')]) {
    const h = a.closest(HEADING) ?? heading(a.previousElementSibling) ?? heading(a.nextElementSibling);
    if (h && !h.id) h.id = a.id;
  }
  for (const el of [...root.querySelectorAll(CHROME)]) el.remove();
  for (const a of [...root.querySelectorAll('a')]) {
    if (a.querySelector('img') && !a.textContent.trim()) {
      const span = doc.createElement('span');
      span.append(...a.childNodes);
      a.replaceWith(span);
      continue;
    }
    const href = (a.getAttribute('href') ?? '').trim();
    if (href.startsWith('#')) continue;
    const url = linkUrl(href, base);
    if (url) {
      a.setAttribute('href', url);
      a.setAttribute('target', '_blank');
      a.setAttribute('rel', 'noopener');
    } else {
      a.removeAttribute('href');
      a.removeAttribute('target');
    }
  }
  return t.innerHTML;
}

/** リンクの開く先。http と https の URL はそのまま、相対の URL は base を起点に解いた http・https の URL。ほかは null。 */
function linkUrl(href, base) {
  if (!href) return null;
  if (/^https?:\/\//i.test(href)) return href;
  // スキームの付いたもの（javascript:・mailto: など）は、起点があっても開かない
  if (/^[a-z][a-z0-9+.-]*:/i.test(href) || !base) return null;
  try {
    const url = new URL(href, base);
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.href : null;
  } catch {
    return null;
  }
}

/** 本文の中の画像か動画が読み込めなかったとき。「画像: <説明>」（動画は「動画: <説明>」、絵文字の画像は :shipit: などの説明だけ）の字に替える。 */
export function mediaFailed(el) {
  if (!el.isConnected) return;
  const video = el.localName === 'video';
  // 動画の説明は、GitHub が動画を包む details のタイトル（ファイルの名前）
  const alt = (video ? el.getAttribute('aria-label') ?? el.closest('details')?.querySelector('summary')?.textContent : el.getAttribute('alt'))?.trim();
  const word = video ? '動画' : '画像';
  const span = el.ownerDocument.createElement('span');
  span.className = 'mdalt';
  span.textContent = !video && alt && el.classList.contains('emoji') ? alt : alt ? `${word}: ${alt}` : word;
  el.replaceWith(span);
}

/** 本文の中の、まだ出ていない（読み込めていない）画像と動画か。 */
export function mediaBroken(el) {
  if (el.localName === 'video') return !!el.error;
  return el.complete && !el.naturalWidth;
}

/** 期限のある添付（非公開のリポジトリの添付 private-user-images と、添付の user-attachments）の URL か。絵文字の画像などは期限がない。 */
const EXPIRING = /^https:\/\/(?:private-user-images\.githubusercontent\.com\/|github\.com\/user-attachments\/)/i;

/**
 * 整えた本文（bodyHtml の結果）に、期限のある添付の画像か動画があるか。あれば、読んでから時間がたった本文を読み直す。
 * @param {string} source
 * @param {Document} [doc]
 */
export function expiringMedia(source, doc = document) {
  if (!source) return false;
  const t = doc.createElement('template');
  t.innerHTML = source;
  return [...t.content.querySelectorAll('img[src], video[src]')].some(m => EXPIRING.test(m.getAttribute('src').trim()));
}

/** 本文の中の、# で始まるリンク（脚注と、その戻り、見出し）を押したとき。アドレスは変えず、本文の中の行き先を見せる。 */
export function bodyClick(e) {
  const a = e.target instanceof Element ? e.target.closest('a[href^="#"]') : null;
  if (!a || !e.currentTarget.contains(a)) return;
  e.preventDefault();
  const raw = a.getAttribute('href').slice(1);
  let id = raw;
  try {
    id = decodeURIComponent(raw);
  } catch {
    // 崩れた % の並びは、そのままの値で探す
  }
  if (!id) return;
  // GitHub は本文の中の id に user-content- を付ける（見出しへのリンク [やること](#やること) の行き先は user-content-やること）
  const find = v => e.currentTarget.querySelector(`[id="${CSS.escape(v)}"]`);
  (find(id) ?? find(`user-content-${id}`))?.scrollIntoView({ block: 'center' });
}
