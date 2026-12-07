// コンソールのインボックスの画面（#1070）。ドロワーの「インボックス」の行で、本文の代わりに開く。
// 全人格の答えを待つ質問・承認・連絡を、種類を混ぜて新しい順に 1 列で並べ、その場で答えられるようにする。
// - 並びはホームのタイムラインと同じ形で、カードの上に人格の名前と時刻の段を置く（home.js の inboxStream）。カードは人格のログと同じもの（questions.js の questionItem）。
// - 答えた・取り下げた・片付けたカードは、答えを待たなくなるのでインボックスから消える。
// - ドロワーの行と「☰」に、インボックスの数のバッジを付ける（questions.js の inboxBadge）。
// 文脈（ctx）を受けて関数を返す。履歴（pushLayer・closeByHand）とほかの画面（setRepos・setStore・setLogFilter・setMeeting・setDrawer・setReport）は、使うときに ctx から読む。
import { html } from 'lit-html';
import { set, state } from './common.js';
import { INBOX_SVG } from './icons.js';
import { FILTER_LAYERS } from './view-filter.js';

/** インボックスの画面の状態の初めの形。panel.js の store に足す。 */
export const INBOX_STATE = {
  inboxOpen: false, // インボックスの画面を開いているか
};
/** 履歴の層の名前（address.js）。 */
export const INBOX_LAYER = 'inbox';
/** インボックスの画面の上に重ねられる層（ドロワーと設定の画面）。 */
const OVER_LAYERS = ['drawer', 'repos', 'store', 'filter', 'filters', 'logfilter', 'meeting'];
/** 本文の代わりに開く画面の層。インボックスとレポートが重なったら、上にあるほうを開く。 */
const PAGE_LAYERS = [INBOX_LAYER, 'report', 'reportdoc'];

export function createViewInbox(ctx) {
  /* ---------- 開く・閉じる ---------- */
  /**
   * インボックスの画面を開け閉めする。record なら履歴も合わせる（開いたら積み、人が閉じたら戻るで外す。address.js）。
   * 重ねたドロワーか設定の画面から開いたときは、その項目を画面の項目に置き換える。開くと設定の画面とレポートの画面は閉じる。
   */
  function setInbox(open, { record = true, keepDrawer = false } = {}) {
    if (open && state.inboxOpen) {
      // 開いたままその上にドロワーか設定の画面を重ねていたら、それらを閉じてインボックスを見せる。履歴は、重ねた項目をまとめて戻るで外す
      if (record) ctx.closeByHand(OVER_LAYERS);
      if (state.drawerOpen) ctx.setDrawer(false, { record: false });
      closeSettings();
      return;
    }
    if (open === state.inboxOpen) return;
    if (open) {
      if (record) ctx.pushLayer(INBOX_LAYER, { over: state.drawerOpen ? 'drawer' : state.reposOpen ? 'repos' : state.storeOpen ? 'store' : state.filterPage ? FILTER_LAYERS[state.filterPage] : state.meetingOpen ? 'meeting' : null });
      // 戻る・進むで着いた項目に合わせるとき（keepDrawer）は、その項目が開いたドロワーを閉じない
      if (state.drawerOpen && !keepDrawer) ctx.setDrawer(false, { record: false });
      closeSettings();
      if (state.reportOpen) ctx.setReport(false, { record: false });
      set({ inboxOpen: true, accountOpen: false });
      return;
    }
    if (record) ctx.closeByHand(INBOX_LAYER);
    set({ inboxOpen: false });
  }
  /** 設定の画面を閉じる（履歴は呼んだ側が合わせる）。コマンドフィルターの打ちかけは残す。 */
  function closeSettings() {
    if (state.reposOpen) ctx.setRepos(false, { record: false });
    if (state.storeOpen) ctx.setStore(false, { record: false });
    if (state.filterPage) ctx.setLogFilter(null, { record: false, keep: true });
    if (state.meetingOpen) ctx.setMeeting(false, { record: false });
  }

  /**
   * 戻る・進むで着いた項目 d（history.state.den）に合わせる（address.js の applyEntry）。
   * 画面の層（inbox）か、その上に重ねた層（under に inbox がある）なら開き、ほかなら閉じる。レポートの画面と重なっていれば、上にあるほうを開く。
   */
  function inboxEntry(d) {
    const layers = [d.layer, ...(Array.isArray(d.under) ? d.under : [])];
    const on = layers.find(l => PAGE_LAYERS.includes(l)) === INBOX_LAYER;
    if (!on) { if (state.inboxOpen) setInbox(false, { record: false }); return; }
    if (!state.inboxOpen) setInbox(true, { record: false, keepDrawer: true });
  }

  /* ---------- 描画 ---------- */
  /** 並び。読み込み中、読めなかった、空のときは一言。 */
  function listBlock() {
    const items = ctx.inboxItems();
    if (items.length) return ctx.inboxStream(items);
    const q = state.inbox;
    // 一度読めていれば、読み直している間も空の一言を出す（最後のカードを片付けた後に「読み込んでいます…」を挟まない）
    if (!q || !q.list) {
      if (!ctx.inboxLoaded()) return html`<p class="none" role="status">読み込んでいます…</p>`;
      if (q && q.failed) return html`<p class="none" role="alert">読み込めませんでした。時間をおいて、もう一度開いてください</p>`;
    }
    return html`<p class="none" id="ibEmpty">答えを待つ質問・承認・連絡はありません</p>`;
  }

  /** インボックスの画面。バーはドロワーを並べていなければ「☰」、受け皿のアイコンと「インボックス」、右端に「通知」のシートを開くベル（view-notify.js）。 */
  function inboxView() {
    const menu = ctx.drawerButton();
    return html`<div class="rview ibview" id="inbox">
      <div class="rhead ibhead${menu ? '' : ' nomenu'}" id="inboxHead">${menu}<h1 class="rtitle ibt"><span class="rpic" aria-hidden="true">${INBOX_SVG}</span>インボックス</h1>${ctx.notifyButton()}</div>
      <div class="hscroll ibscroll" id="inboxList">${listBlock()}</div>
    </div>`;
  }

  /** ドロワーの「ホーム」の下の「インボックス」の行。受け皿のアイコンと、答えを待つものの数のバッジ（0 なら出さない）。 */
  function inboxRow() {
    const on = state.inboxOpen;
    const n = ctx.inboxCount();
    return html`<ul class="members dhome dib" id="dinbox"><li class="${on ? 'cur' : ''}" aria-label="${`インボックス${n ? `（${n} 件）` : ''}`}"><div class="hrow" data-inbox-open aria-current="${on}">
      <button type="button" class="plink" id="inboxRow"><span class="hic" aria-hidden="true">${INBOX_SVG}</span><span class="id">インボックス</span></button>
      ${n ? html`<span class="ibadge" aria-hidden="true">${n > 99 ? '99+' : n}</span>` : ''}
    </div></li></ul>`;
  }

  /* ---------- 操作の受け口（panel.js の document の受け手から呼ぶ） ---------- */
  /** click。ドロワーの「インボックス」の行を受けたら true。カードの上の押下は questions.js の questionsClick が先に受ける。 */
  function inboxClick(e) {
    if (e.target.closest('[data-inbox-open]')) { setInbox(true); return true; }
    return false;
  }

  return { inboxView, inboxRow, setInbox, inboxEntry, inboxClick };
}
