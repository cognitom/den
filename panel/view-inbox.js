// コンソールの通知の画面（#1070）。レールの「通知」（view-rail.js）で、本文の代わりに開く。
// 全人格の答えを待つ質問・承認・連絡を、種類を混ぜて新しい順に 1 列で並べ、その場で答えられるようにする。
// - 並びはホームのタイムラインと同じ形で、カードの上に人格の名前と時刻の段を置く（home.js の inboxStream）。カードはメンバーの列と同じもの（questions.js の questionItem）。
// - 答えた・取り下げた・片付けたカードは、答えを待たなくなるので通知から消える。
// - レールの項目と「☰」に、通知の数のバッジを付ける（questions.js の inboxBadge）。
// 文脈（ctx）を受けて関数を返す。履歴（pushLayer・closeByHand）とほかの画面（setStore・setLogFilter・setMeeting・setDrawer・setRepos・setReport）は、使うときに ctx から読む。
import { html } from 'lit-html';
import { set, state } from './common.js';
import { FILTER_LAYERS } from './view-filter.js';

/** 通知の画面の状態の初めの形。panel.js の store に足す。 */
export const INBOX_STATE = {
  inboxOpen: false, // 通知の画面を開いているか
};
/** 履歴の層の名前（address.js）。 */
export const INBOX_LAYER = 'inbox';
/** 通知の画面の上に重ねられる層（ドロワーと設定の画面）。 */
const OVER_LAYERS = ['drawer', 'store', 'filter', 'filters', 'logfilter', 'meeting'];
/** 本文の代わりに開く画面の層。通知とレポートが重なったら、上にあるほうを開く。 */
const PAGE_LAYERS = [INBOX_LAYER, 'report', 'reportdoc'];

export function createViewInbox(ctx) {
  /* ---------- 開く・閉じる ---------- */
  /**
   * 通知の画面を開け閉めする。record なら履歴も合わせる（開いたら積み、人が閉じたら戻るで外す。address.js）。
   * 重ねたドロワーか設定の画面から開いたときは、その項目を画面の項目に置き換える。開くと設定・リポジトリ・レポートの画面は閉じる。
   */
  function setInbox(open, { record = true, keepDrawer = false } = {}) {
    if (open && state.inboxOpen) {
      // 開いたままその上にドロワーか設定の画面を重ねていたら、それらを閉じて通知の画面を見せる。履歴は、重ねた項目をまとめて戻るで外す
      if (record) ctx.closeByHand(OVER_LAYERS);
      if (state.drawerOpen) ctx.setDrawer(false, { record: false });
      closeSettings();
      return;
    }
    if (open === state.inboxOpen) return;
    if (open) {
      if (record) ctx.pushLayer(INBOX_LAYER, { over: state.drawerOpen ? 'drawer' : state.storeOpen ? 'store' : state.filterPage ? FILTER_LAYERS[state.filterPage] : state.meetingOpen ? 'meeting' : null });
      // 戻る・進むで着いた項目に合わせるとき（keepDrawer）は、その項目が開いたドロワーを閉じない
      if (state.drawerOpen && !keepDrawer) ctx.setDrawer(false, { record: false });
      closeSettings();
      ctx.setRepos(false);
      if (state.reportOpen) ctx.setReport(false, { record: false });
      set({ inboxOpen: true, accountOpen: false });
      return;
    }
    if (record) ctx.closeByHand(INBOX_LAYER);
    set({ inboxOpen: false });
  }
  /** 設定の画面を閉じる（履歴は呼んだ側が合わせる）。コマンドフィルターの打ちかけは残す。リポジトリとレポートの画面でも使う。 */
  function closeSettings() {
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

  /** 通知の画面。バーはドロワーを並べていなければ「☰」、「通知」、右端に「通知の設定」のシートを開く歯車（view-notify.js）。 */
  function inboxView() {
    const menu = ctx.drawerButton();
    return html`<div class="rview ibview${state.cols > 1 ? ' ibwide' : ''}" id="inbox">
      <div class="rhead ibhead${menu ? '' : ' nomenu'}" id="inboxHead">${menu}<h1 class="rtitle ibt">通知</h1>${ctx.notifyButton()}</div>
      <div class="hscroll ibscroll" id="inboxList">${listBlock()}</div>
    </div>`;
  }

  return { inboxView, setInbox, inboxEntry, closeSettings };
}
