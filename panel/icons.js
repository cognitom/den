// コンソールのアイコン（SVG）。描画のモジュールが import して使う。
import { html, svg } from 'lit-html';

const LINE_SVG = paths => html`<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths}</svg>`;

export const FOLDER_SVG = html`<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M1.75 4a1 1 0 0 1 1-1h3.5l1.5 1.75h5.5a1 1 0 0 1 1 1V12a1 1 0 0 1-1 1H2.75a1 1 0 0 1-1-1z"/></svg>`;
export const LIST_SVG = html`<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d="M3 5h14M3 10h14M3 15h14"/></svg>`;
export const CHEVRON_SVG = html`<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 6l4 4 4-4"/></svg>`;
/** 左向きの「‹」。イシューのドロワーを開くボタン（右から出す）。 */
export const LEFT_SVG = html`<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M10 4L6 8l4 4"/></svg>`;
/** 右向きの「›」。人格のメニューの「近日の記録」（右にサブメニューを出す）。 */
export const RIGHT_SVG = html`<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 4l4 4-4 4"/></svg>`;
/** 星の形（「重要」の印と、共有のメモリのコアルールの星）。 */
const STAR_D = 'M8 2l1.8 3.9 4.2.5-3.1 2.9.8 4.2L8 11.4l-3.7 2.1.8-4.2L2 6.4l4.2-.5z';
const TAG_PATHS = {
  den: svg`<path d="M2.5 7.5L8 3l5.5 4.5"/><path d="M4 6.5V13h8V6.5"/>`,
  github: svg`<circle cx="5" cy="3.5" r="1.5"/><circle cx="5" cy="12.5" r="1.5"/><circle cx="11" cy="6" r="1.5"/><path d="M5 5v6"/><path d="M11 7.5c0 2-2 2.5-6 3.5"/>`,
  talk: svg`<path d="M2.5 4a1 1 0 0 1 1-1h9a1 1 0 0 1 1 1v6a1 1 0 0 1-1 1H7l-3 2.5V11h-.5a1 1 0 0 1-1-1z"/>`,
  claude: svg`<path d="M8 2v12M2.8 5l10.4 6M2.8 11l10.4-6"/>`,
  docker: svg`<path d="M2.5 5L8 2.5 13.5 5v6L8 13.5 2.5 11z"/><path d="M2.5 5L8 7.5 13.5 5M8 7.5v6"/>`,
  shell: svg`<path d="M3 5l3 3-3 3"/><path d="M8 11.5h5"/>`,
  web: svg`<circle cx="8" cy="8" r="5.5"/><path d="M2.5 8h11"/><path d="M8 2.5c1.7 1.6 2.5 3.4 2.5 5.5S9.7 11.9 8 13.5C6.3 11.9 5.5 10.1 5.5 8S6.3 4.1 8 2.5z"/>`,
  // ツールボックス（取っ手の付いた箱）
  tool: svg`<rect x="2" y="5.5" width="12" height="8" rx="1.2"/><path d="M5.5 5.5V4a1 1 0 0 1 1-1h3a1 1 0 0 1 1 1v1.5"/><path d="M2 9.25h12"/>`,
  // 重さの段は塗りつぶし。alert と danger の「!」は面の色で抜く
  important: svg`<path fill="currentColor" d=${STAR_D}/>`,
  alert: svg`<path fill="currentColor" d="M8 2.5l6 10.5H2z"/><path style="stroke: var(--surface)" d="M8 6.5v3"/><path style="stroke: var(--surface)" d="M8 11.3v.2"/>`,
  danger: svg`<path fill="currentColor" d="M5.5 2h5L14 5.5v5L10.5 14h-5L2 10.5v-5z"/><path style="stroke: var(--surface)" d="M8 5v3.5"/><path style="stroke: var(--surface)" d="M8 10.8v.2"/>`,
};
export const EXT_SVG = html`<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6.5 3.5H3.5v9h9v-3"/><path d="M9 2.5h4.5V7"/><path d="M13.5 2.5L7.5 8.5"/></svg>`;
/** コピー（重ねた 2 枚の紙）。詳細の Bash のコマンドのフィールドの右上に置く。 */
export const COPY_SVG = html`<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true"><rect x="5" y="5" width="8" height="9" rx="1.5"/><path d="M3 11V3.5A1.5 1.5 0 0 1 4.5 2H10"/></svg>`;
/** 要約のフラグ（しかめ面）。メニューでは線で描き、吹き出しの横の印では丸を塗って目と口を抜く（panel.css の .bmark）。 */
export const FLAG_SVG = html`<svg data-icon="frown" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle class="f" cx="8" cy="8" r="6.25"/><path class="k" d="M5.4 11.2c1.5-1.3 3.7-1.3 5.2 0"/><circle class="k" cx="5.9" cy="6.4" r=".4"/><circle class="k" cx="10.1" cy="6.4" r=".4"/></svg>`;
/** 星（「重要」の印と同じ形）。filled なら塗り（★）、でなければ線（☆）。共有のメモリのコアルールの印。 */
export const starSvg = filled => html`<svg data-icon=${filled ? 'star-filled' : 'star'} viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path fill=${filled ? 'currentColor' : 'none'} d=${STAR_D}/></svg>`;
/** タグのアイコン。 */
export const tagSvg = t => html`<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${TAG_PATHS[t]}</svg>`;
/** 丸の中に「?」。質問のカードの見出しのアイコンと、絞り込みのメニューの一番下の question。 */
export const QUESTION_SVG = html`<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="8" cy="8" r="6"/><path d="M6.3 6.3a1.8 1.8 0 1 1 2.5 1.6c-.5.3-.8.6-.8 1.2"/><circle cx="8" cy="11.3" r=".4" fill="currentColor"/></svg>`;
/** 日記（担当を増やすシートの「引き継ぎ元」の行）。角を折った紙と 2 本の行。 */
export const DIARY_SVG = html`<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 2.5h5.5L12 5v8.5H4z"/><path d="M9.5 2.5V5H12"/><path d="M6 8h4M6 10.5h4"/></svg>`;
/** オールグリーンの PR（#1147）の印。緑（--ok）の丸に白いチェック。ダークでも白（鍵だけのバッジと同じ）。 */
const ALL_GREEN_SVG = html`<svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="7.5" fill="var(--ok)"/><path d="M4.7 8.3l2.2 2.2 4.4-4.8" fill="none" stroke="#ffffff" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
/** ホームの PR の行と、イシューの内容の PR の枠で「PR #98」の後ろに置く、オールグリーンの印（#1147）。オールグリーンでない PR には出さない。 */
export const allGreenMark = pr => (pr && pr.all_green === true ? html`<span class="agreen" role="img" aria-label="オールグリーン" title="オールグリーン">${ALL_GREEN_SVG}</span>` : '');
export const CHECK_SVG = html`<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3.5 8.5l3 3 6-7"/></svg>`;
export const SEARCH_SVG = html`<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><circle cx="9" cy="9" r="5.5"/><path d="M13.2 13.2L17 17"/></svg>`;
export const ISSUE_SVG = html`<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="8" cy="8" r="5.5"/><circle cx="8" cy="8" r="1" fill="currentColor"/></svg>`;
/** 丸囲みのチェック。完了で閉じた issue（ホームの直近に閉じた issue のバー）。ISSUE_SVG と同じ丸。 */
export const ISSUE_DONE_SVG = html`<svg data-icon="issue-done" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="8" cy="8" r="5.5"/><path d="M5.6 8.2l1.6 1.6 3.2-3.4"/></svg>`;
/** 丸に斜線。見送りで閉じた issue（ホームの直近に閉じた issue のバー）。ISSUE_SVG と同じ丸。 */
export const ISSUE_SKIP_SVG = html`<svg data-icon="issue-skip" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="8" cy="8" r="5.5"/><path d="M4.1 11.9l7.8-7.8"/></svg>`;
/** 吹き出し（会話のタグ talk と同じ形）。イシューの列のヘッダーの「検討する」のボタン。 */
export const TALK_SVG = html`<svg data-icon="talk" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${TAG_PATHS.talk}</svg>`;
/** 対応中の旗（旗を塗ったもの）。イシューの人格のバッジに使う。 */
export const WORKING_SVG = html`<svg data-icon="flag" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3.5 14.5v-12"/><path fill="currentColor" d="M3.5 2.5h8l-2 3 2 3h-8"/></svg>`;
/** 右向きの三角（塗りつぶし）。イシューの列のヘッダーの「キュー」のボタンと、会議の「今すぐ開く」のボタン。 */
export const PLAY_SVG = html`<svg data-icon="play" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><path d="M4.5 2.8a.8.8 0 0 1 1.2-.7l7.6 5.2a.8.8 0 0 1 0 1.4l-7.6 5.2a.8.8 0 0 1-1.2-.7z"/></svg>`;
/** 戻す向きの矢印（↶）。イシューの列のヘッダーの「要検討」。 */
export const UNDO_SVG = html`<svg data-icon="undo" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5.5 3.5L2.5 6.5l3 3"/><path d="M2.5 6.5h7a3.5 3.5 0 0 1 0 7H7"/></svg>`;
/** 盾にチェック。イシューの列のヘッダーの「受け入れる」。 */
export const SHIELD_SVG = html`<svg data-icon="shield" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 1.8l5 1.9v4c0 3.2-2.2 5.4-5 6.5-2.8-1.1-5-3.3-5-6.5v-4z"/><path d="M5.6 8l1.7 1.7 3.2-3.4"/></svg>`;
export const KEY_SVG = html`<svg data-icon="key" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="5.5" cy="10.5" r="3"/><path d="M7.7 8.3L13.5 2.5"/><path d="M11 5l1.5 1.5"/></svg>`;
export const CLOUD_SVG = LINE_SVG(svg`<path d="M4.5 12.5h7.2a2.8 2.8 0 0 0 .4-5.6A4 4 0 0 0 4.4 6.3 3.1 3.1 0 0 0 4.5 12.5z"/>`);
export const PC_SVG = LINE_SVG(svg`<rect x="2" y="3" width="12" height="8" rx="1.2"/><path d="M6 13.5h4"/><path d="M8 11v2.5"/>`);
export const RELOAD_SVG = LINE_SVG(svg`<path d="M13 8a5 5 0 1 1-1.5-3.6"/><path d="M13 2.5V5h-2.5"/>`);
/** 上向きの矢印。ホームのタイムラインの「新しい記録」のバッジ。 */
export const UP_SVG = LINE_SVG(svg`<path d="M8 13V3.5"/><path d="M3.5 8L8 3.5 12.5 8"/>`);
export const FUNNEL_SVG = LINE_SVG(svg`<path d="M2.5 3.5h11l-4.3 5v4.2l-2.4 1.2V8.5z"/>`);
/** プロンプト（>_）。設定のメニューの「コマンドフィルター」。 */
export const PROMPT_SVG = LINE_SVG(svg`<path d="M2.5 4.5L6 8l-3.5 3.5"/><path d="M8 12h5.5"/>`);
export const CLOSE_SVG = LINE_SVG(svg`<path d="M4 4l8 8M12 4l-8 8"/>`);
/** 画びょう。記録の詳細（view-record.js）とリポジトリの一覧（view-rail.js）を、列として固定するボタン。固定している間は CSS で塗る。 */
export const PIN_SVG = html`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 17v5M9 10.8a2 2 0 0 1-1.1 1.8l-1.8.9A2 2 0 0 0 5 15.2V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.8a2 2 0 0 0-1.1-1.7l-1.8-.9a2 2 0 0 1-1.1-1.8V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1z"/></svg>`;
/** 「＋」。リポジトリの画面の「追加」。 */
export const PLUS_SVG = LINE_SVG(svg`<path d="M8 3v10M3 8h10"/>`);
/** 「⋯」。リポジトリの画面のバーの、そのほかの操作のメニューを開くボタン。 */
export const MORE_SVG = html`<svg viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><circle cx="3.5" cy="8" r="1.3"/><circle cx="8" cy="8" r="1.3"/><circle cx="12.5" cy="8" r="1.3"/></svg>`;
/** 「−」。会議と共有のメモリの画面の、メモリの容量を減らすボタン。 */
export const MINUS_SVG = LINE_SVG(svg`<path d="M3 8h10"/>`);
/** 箇条書き。会議と共有のメモリの画面の「メモリの容量」。 */
export const BULLETS_SVG = LINE_SVG(svg`<path d="M6 4h8M6 8h8M6 12h8"/><path d="M2.5 4h.01M2.5 8h.01M2.5 12h.01"/>`);
export const REPLY_SVG = LINE_SVG(svg`<path d="M6.5 4L3 7.5 6.5 11"/><path d="M3 7.5h6a4 4 0 0 1 4 4v1"/>`);
export const DOOR_SVG = LINE_SVG(svg`<path d="M9.5 2.5h-5a1 1 0 0 0-1 1v9a1 1 0 0 0 1 1h5"/><path d="M7 8h7"/><path d="M11.5 5.5L14 8l-2.5 2.5"/>`);
/* 保存とバックアップの画面（view-store.js）。回る 2 本の矢（GitHub にバックアップ、設定のメニューの「保存とバックアップ」）、鍵（非公開）、地球（公開）、時計（最後のバックアップ） */
export const SYNC_SVG = LINE_SVG(svg`<path d="M13 6.5A5 5 0 0 0 3.6 5"/><path d="M3.5 2.5V5H6"/><path d="M3 9.5A5 5 0 0 0 12.4 11"/><path d="M12.5 13.5V11H10"/>`);
export const LOCK_SVG = LINE_SVG(svg`<rect x="3.5" y="7" width="9" height="6.5" rx="1.2"/><path d="M5.5 7V5a2.5 2.5 0 0 1 5 0v2"/>`);
export const GLOBE_SVG = LINE_SVG(svg`<circle cx="8" cy="8" r="5.75"/><path d="M2.25 8h11.5"/><path d="M8 2.25c1.6 1.6 2.4 3.5 2.4 5.75S9.6 12.15 8 13.75C6.4 12.15 5.6 10.25 5.6 8S6.4 3.85 8 2.25z"/>`);
export const CLOCK_SVG = LINE_SVG(svg`<circle cx="8" cy="8" r="5.75"/><path d="M8 4.75V8l2.25 1.5"/>`);
/** 歯の付いた歯車。レールの一番下の「設定」、通知の画面の「通知の設定」、リポジトリの画面のカードの「設定」。 */
export const GEAR_SVG = html`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z"/><circle cx="12" cy="12" r="3"/></svg>`;
/** 浮き輪。レールの「サポート」。20px で描いて、線の太さがレールのほかのアイコンと同じ 2px になる。 */
export const BUOY_SVG = html`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="3.8"/><path d="M5.6 5.6l3.7 3.7M14.7 9.3l3.7-3.7M14.7 14.7l3.7 3.7M9.3 14.7l-3.7 3.7"/></svg>`;
/** レーダー。イシューのログの列のヘッダー（panel/issue-log.js）。 */
export const RADAR_SVG = html`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12a9 9 0 1 1-9-9"/><path d="M16.5 12a4.5 4.5 0 1 1-4.5-4.5"/><path d="M12 12l6.6-6.6"/></svg>`;
/** マージ済みの PR。PR_SVG と同じ線で、下の 2 つの点を 1 本の枝にまとめる。 */
export const MERGED_SVG = html`<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="4.5" cy="3.5" r="1.5"/><circle cx="4.5" cy="12.5" r="1.5"/><circle cx="11.5" cy="8.5" r="1.5"/><path d="M4.5 5v6"/><path d="M4.5 5c0 2.2 1.8 3.5 4 3.5H10"/></svg>`;
/** マージせずに閉じた PR。PR_SVG の右の枝を × にする。 */
export const PR_CLOSED_SVG = html`<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="4.5" cy="3.5" r="1.5"/><circle cx="4.5" cy="12.5" r="1.5"/><circle cx="11.5" cy="12.5" r="1.5"/><path d="M4.5 5v6"/><path d="M11.5 11V8"/><path d="M9.8 2.3l3.4 3.4M13.2 2.3L9.8 5.7"/></svg>`;
export const PR_SVG = html`<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="4.5" cy="3.5" r="1.5"/><circle cx="4.5" cy="12.5" r="1.5"/><circle cx="11.5" cy="12.5" r="1.5"/><path d="M4.5 5v6"/><path d="M11.5 11V6.5a2 2 0 0 0-2-2H7"/><path d="M8.5 3L7 4.5 8.5 6"/></svg>`;

/** サブエージェントのマーク。└ の先に黒丸（#811）。 */
export const SUBAGENT_SVG = LINE_SVG(svg`<path d="M8 1v4.5A2.5 2.5 0 0 0 10.5 8H12"/><circle cx="14" cy="8" r="1.5" fill="currentColor" stroke="none"/>`);
/** 書類。ドロワーの「レポート」の行と、レポートの画面のバー（panel/view-report.js）。 */
export const DOC_SVG = LINE_SVG(svg`<path d="M9.5 1.75H4.25a1 1 0 0 0-1 1v10.5a1 1 0 0 0 1 1h7.5a1 1 0 0 0 1-1V5z"/><path d="M9.5 1.75V5h3.25"/><path d="M5.75 8.25h4.5M5.75 11h4.5"/>`);
/** 丸の中にチェック。承認のカードの見出し。 */
export const APPROVE_SVG = LINE_SVG(svg`<circle cx="8" cy="8" r="6"/><path d="M5.4 8.2l1.8 1.8 3.4-3.6"/>`);
/** 鐘。「通知」の行と通知の画面のバー（panel/view-inbox.js）、連絡のカードの見出し。 */
export const BELL_SVG = LINE_SVG(svg`<path d="M4 11.5V7.25a4 4 0 0 1 8 0v4.25"/><path d="M2.75 11.5h10.5"/><path d="M6.75 13.75h2.5"/>`);
/** 人 2 人。リポジトリの画面のレールの「担当」。 */
export const MEMBERS_SVG = LINE_SVG(svg`<circle cx="6" cy="5" r="2.5"/><path d="M1.5 13.25v-1a3 3 0 0 1 3-3h3a3 3 0 0 1 3 3v1"/><path d="M10.5 2.65a2.5 2.5 0 0 1 0 4.7"/><path d="M12.25 9.4a3 3 0 0 1 2.25 2.85v1"/>`);
/** カレンダー。レポートの画面の月の絞り込み。 */
export const CALENDAR_SVG = LINE_SVG(svg`<rect x="2.25" y="3.25" width="11.5" height="10.5" rx="1.2"/><path d="M2.25 6.5h11.5M5.25 1.75v3M10.75 1.75v3"/>`);
/** 塗った警告の三角。レポートの一覧の、気にすべき点の数。 */
export const WARN_SVG = html`<svg viewBox="0 0 16 16" aria-hidden="true"><path fill="currentColor" d="M7.13 1.95a1 1 0 0 1 1.74 0l6.2 11.05a1 1 0 0 1-.87 1.5H1.8a1 1 0 0 1-.87-1.5z"/><path d="M8 5.75v3.5" stroke="var(--bg)" stroke-width="1.6" stroke-linecap="round"/><circle cx="8" cy="11.6" r=".95" fill="var(--bg)"/></svg>`;
/** 記録の行頭（タグのアイコンの前）に置く、サブエージェントのマーク。サブエージェントの記録（agent を持つ）でなければ空。 */
export function subagentMark(e) {
  return e && typeof e.agent === 'string' ? html`<span class="submark" role="img" aria-label="サブエージェント" title="サブエージェント">${SUBAGENT_SVG}</span>` : '';
}

const tagIcon = t => html`<span class="ic ${t}" title="${t}">${tagSvg(t)}</span>`;
/** 文の頭に並べるタグのアイコン。並び全体にタグ名を読み上げとツールチップで付ける。 */
export function tagIcons(tags) {
  if (!tags.length) return '';
  return html`<span class="ics" role="img" aria-label="${tags.join(' ')}" title="${tags.join(' ')}">${tags.map(tagIcon)}</span>`;
}
