// コンソールのリポジトリの画面（/r/<短縮名>。view-rail.js）とホーム（home.js。#1190）の、押した記録の詳細（#1163）。イシューのログとメンバーの列、ホームのタイムラインと issue の列で共通の 1 つの部品。
// - 記録の行か吹き出しを押すと、画面の右端に重ねて出す。見出しは左から ✕、人格の絵文字と名前（どこから開いても、リポジトリを付けたホームと同じ名前）、ピン。中身は view-zoom.js の zoomPane。
// - ピンを押すと、列として中身の右に並べる。固定したかは保存し、軸やリポジトリを替えても保つ。ピンを出すのは、レールと一覧を並べられる幅だけ。1 列では全面に出す。
// - 開いている記録は state.recordAt に持ち、アドレスに載せる（view-rail.js の repoUrlOf）。詳細の内容（state.zoom）は、描いた後に recordAt へ合わせる（syncRecord）。
//   軸を替えても開いたままにし、ほかの表示かリポジトリに替えると閉じる。重ねて開いたときは履歴に層を積み、戻るで閉じる。
// - ホームでは、列のスクロールの位置は、固定しても動かさない。
// 文脈（ctx）を受けて関数を返す。ほかのモジュールの関数は、使うときに ctx から読む。
import { html, nothing } from 'lit-html';
import { $, afterNextRender, byId, scopedTo, set, state, who } from './common.js';
import { CLOSE_SVG, PIN_SVG } from './icons.js';

/** 詳細の状態の初めの形。panel.js の store に足す。 */
export const RECORD_STATE = {
  recordAt: null, // 詳細を開いている記録 { id（人格の id）, seq }。リポジトリの記録は、メインの記録として開く
  recordPin: false, // 列として固定しているか（保存する。persist.js）。並べられない幅では使わない
};

export function createViewRecord(ctx) {
  const canPin = () => state.cols > 1 && ctx.dockable();
  const pinned = () => state.recordPin && canPin();
  /** 人格 id の流れの中で、詳細を開いている記録の seq。なければ null。 */
  const recordOf = id => (state.recordAt && state.recordAt.id === id ? state.recordAt.seq : null);
  /** 押した行か吹き出し（view-stream.js・home.js が .picked を付ける）。1 人ずつ出すメンバーでは、同じ出来事がどの人格の列にもあるので、出している列のもの。 */
  const pickedRow = () => [...document.querySelectorAll('#repoBody .picked')].find(el => !el.closest('.mcols.one') || ctx.inShownColumn(el)) ?? null;
  let pressed = null; // ホームで押した要素。同じ記録がタイムラインと issue の列の両方にあるので、閉じたときにフォーカスを戻す先を覚える
  const homeRow = () => {
    const rows = [...document.querySelectorAll('#homeBody .picked')];
    return rows.includes(pressed) ? pressed : rows[0] ?? null;
  };

  /* ---------- 開け閉め ---------- */
  /** 人格 id の記録 seq の詳細を開く。もう開いている記録なら読み直さない（読めなかったときは読み直す）。el は押した要素。 */
  function openRecord(id, seq, el = null) {
    pressed = el;
    if (!state.recordAt && !pinned()) ctx.pushLayer('record');
    if (state.zoom?.error) ctx.dropZoom();
    set({ recordAt: { id, seq } });
    afterNextRender(() => {
      if (state.cols === 1) $('record')?.focus({ preventScroll: true });
      else reveal();
    });
  }
  /** 閉じる。開いて積んだ項目にいれば戻るで外す。詳細の中にフォーカスがあれば、押した行へ戻す。 */
  function closeRecord() {
    const row = $('record')?.contains(document.activeElement) ? pickedRow() ?? homeRow() : null;
    ctx.closeByHand('record', { keep: true });
    if (row) afterNextRender(() => row.focus({ preventScroll: true }));
    set({ recordAt: null });
  }
  /** 固定しているとき、押した列が詳細の左に見える所まで横にスクロールする。ホームでは動かさない。 */
  function reveal() {
    if (pinned()) pickedRow()?.closest('.mcol:not(.mlog), .rilog')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }
  /** Esc。開いていれば閉じて true。 */
  function recordEscape() {
    if (!$('record')) return false;
    closeRecord();
    return true;
  }

  /** 描いた後に呼ぶ。詳細の内容を recordAt に合わせる（人格を出せるようになってから。ホームでは一覧を読めるまで待つ）。人格が一覧から外れたら閉じる。 */
  function syncRecord() {
    const at = state.recordAt, z = state.zoom;
    if (!at) return ctx.dropZoom();
    if (!ctx.port || state.phase === 'loading' || !(scopedTo ? byId(scopedTo) : state.repoView === 'home' && state.phase === 'ready')) return;
    if (!byId(at.id)) return set({ recordAt: null });
    if (!z || z.of !== at.id || z.center !== at.seq) ctx.openZoomAt(at.seq, at.id);
  }

  /* ---------- 描画 ---------- */
  /** 詳細。開いていなければ出さない。 */
  function recordPane() {
    const at = state.recordAt;
    if (!at) return '';
    const w = who(at.id);
    const name = w ? `${w.emoji} ${w.name}` : '';
    const full = state.cols === 1, pin = pinned();
    const pinText = pin ? '固定を外す' : '固定する';
    return html`<aside class="zcol record${full ? ' full' : pin ? ' pin' : ''}" id="record" tabindex="-1" aria-label="記録の詳細">
      <div class="rchead"><button type="button" class="iconbtn" id="recordClose" data-record-close aria-label="閉じる" title="閉じる">${CLOSE_SVG}</button><h2 class="rcname" title="${name}">${name}</h2>${canPin() ? html`<button type="button" class="iconbtn rcpin" id="recordPin" data-record-pin aria-pressed="${pin}" aria-label="固定する" title="${pinText}">${PIN_SVG}</button>` : nothing}</div>
      ${ctx.zoomPane()}
    </aside>`;
  }

  /* ---------- 操作の受け口（panel.js の document の受け手から呼ぶ） ---------- */
  const openFrom = el => openRecord(el.dataset.record, Number(el.dataset.recordSeq), el.querySelector('[role="button"]'));
  /** click。✕ とピン、イシューのログとホームの issue の列の行（home.js の feedItem）を受けたら true。 */
  function recordClick(e) {
    if (e.target.closest('[data-record-close]')) { closeRecord(); return true; }
    if (e.target.closest('[data-record-pin]')) {
      set({ recordPin: !state.recordPin });
      afterNextRender(reveal);
      return true;
    }
    const row = e.target.closest('[data-record]');
    // 行の中のリンク（↗）はそのまま開く
    if (!row || e.target.closest('a')) return false;
    // 行の字をなぞって選んだ後の click では開かない
    const picked = window.getSelection();
    if (!picked || picked.isCollapsed || !row.contains(picked.anchorNode)) openFrom(row);
    return true;
  }
  /** その行の文（role="button"）にフォーカスして Enter・Space を押したら開く。中のリンクにフォーカスしているときはリンクに任せる。 */
  document.addEventListener('keydown', e => {
    if ((e.key !== 'Enter' && e.key !== ' ') || e.repeat || e.altKey || e.ctrlKey || e.metaKey || e.isComposing) return;
    const row = e.target instanceof Element && e.target.matches('[data-record] [role="button"]') ? e.target.closest('[data-record]') : null;
    if (!row) return;
    e.preventDefault();
    openFrom(row);
  });

  return { recordOf, openRecord, recordEscape, syncRecord, recordPane, recordClick };
}
