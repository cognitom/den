// コンソールの、PR の変化量（list_work と list_working_issues の PR の diff。形は src/diff-size.ts の DiffSize）の描画。イシューの一覧の PR の行、イシューの詳細の PR、ホームの列の PR の枠に使う。
// den が diff を付けるのは、対応中の open な PR と、直近にマージされた PR だけ。diff のない PR には何も出さない。
import { html } from 'lit-html';
import { arr } from './apply.js';
import { WARN_SVG } from './icons.js';

const count = n => Number(n).toLocaleString('en-US');
/** 「+38 −15」。− は引き算の記号（U+2212）。 */
const lines = d => html`<span class="dfa">${`+${count(d.added)}`}</span><span class="dfr">${`−${count(d.removed)}`}</span>`;
/** ファイルが 100 を超える PR。den はテストなどに分けないので、全体の行数。 */
const many = html`<span class="dfm">${WARN_SVG}100+ files</span>`;
const manyFiles = d => html`<span class="wdiff">${many}${lines(d)}</span>`;

/** PR の行の変化量。対象外フォルダとロックファイルを除いた行数。 */
export function diffBadge(pr) {
  const d = pr && pr.diff;
  if (!d) return '';
  return d.many_files ? manyFiles(d) : html`<span class="wdiff">${lines(d)}</span>`;
}

/** ホームの PR の枠の変化量。枠が狭いので、ファイルが 100 を超える PR では行数を出さない。 */
export function diffHome(pr) {
  const d = pr && pr.diff;
  return d && d.many_files ? html`<span class="wdiff">${many}</span>` : diffBadge(pr);
}

/** イシューの詳細の PR の変化量。拡張子ごとの内訳と、対象外フォルダ（リポジトリの設定）の下の行数。どちらもなければ（ロックファイルだけの PR など）出さない。 */
export function diffDetail(pr) {
  const d = pr && pr.diff;
  if (!d) return '';
  if (d.many_files) return html`<p class="idiff">${manyFiles(d)}</p>`;
  const excluded = d.excluded && d.excluded.added + d.excluded.removed > 0 ? d.excluded : null;
  const kinds = arr(d.kinds);
  if (!kinds.length && !excluded) return '';
  return html`<p class="idiff">${kinds.map(k => html`<span class="wdiff"><span class="dfk" title="${k.name}">${k.name}</span>${lines(k)}</span>`)}${excluded ? html`<span class="wdiff"><span>対象外</span>${lines(excluded)}</span>` : ''}</p>`;
}
