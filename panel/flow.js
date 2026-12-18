// コンソールの、記録の詳細（view-zoom.js の #zoomScroll）のスクロールの受け口と、手での読み直し。panel/panel.js から分けた。
// 文脈（ctx）を受けて関数を返す。ほかのモジュールの関数は、使うときに ctx から読む。
import { $, set } from './common.js';

export function createFlow(ctx) {
  /** scroll。詳細の端に近づいたら読み足す。 */
  function onScroll(e) {
    if (e.target && e.target.id === 'zoomScroll') ctx.zoomEdges();
  }

  /** 画面の大きさが変わったら、詳細のフィールドを測り直し、近日の記録のサブメニューを置き直す。 */
  function onResize() {
    const zs = $('zoomScroll');
    if (zs) ctx.measureZoomBlocks(zs, true);
    ctx.placeRecent();
  }

  /** 手で読み直す（通知のバーの「読み直す」）。den からの変化の通知を、待たずにつなぎ直す。 */
  function refresh() {
    ctx.relink();
  }

  /** 読み込めなかった一覧を読み直す（「もう一度試す」）。つなぎ直し、届いた一覧で描く。 */
  function retryList() {
    set({ phase: 'loading', blocked: null });
    ctx.relink();
  }

  return { onScroll, onResize, refresh, retryList };
}
