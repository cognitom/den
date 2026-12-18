// コンソールの、会話の吹き出しの長押し。要約のフラグのメニュー（view-stream.js の flagMenuView）を開く。panel/panel.js から分けた。
// 文脈（ctx）を受けて関数を返す。
import { $, afterNextRender, cssZoom, heldEvents, set, state } from './common.js';
import { canFlagMenu, isTalkMessage } from './apply.js';

export function createBubblePress(ctx) {
  /* 吹き出し（.bub[data-msg]）に触れて（マウスなら左のボタン）LONG_MS 離さずにいたら、要約のフラグのメニューを開く。
     SLOP より動いた・離した・指がブラウザに取られた（スクロール）ら、やめる。右クリックと、指の長押しでブラウザが出す contextmenu でも開く（キーのメニューキーも）。
     開けるのは、要約があり、作り直せる（flaggable）かフラグの付いた吹き出しだけ。開いた後に続いて来る click（吹き出しを押したことになる）は 1 回捨てる。 */
  const LONG_MS = 500;
  const SLOP = 10;
  let hold = null; // { id, pointer, x0, y0, timer }
  // 開いた長押しに続いて来る click を捨てるフラグ。捨てたか、次の pointerdown か、SWALLOW_MS で下ろす（click の来ない端末で立ったままにしない）
  const SWALLOW_MS = 1000;
  let swallow = false, swallowTimer = null;
  function setSwallow(on) {
    swallow = on;
    clearTimeout(swallowTimer);
    swallowTimer = on ? setTimeout(() => { swallow = false; }, SWALLOW_MS) : null;
  }

  /** メッセージ（記録の seq）の吹き出しで、フラグのメニューを開けるか（apply.js の canFlagMenu）。 */
  const canMenu = id => canFlagMenu(state, heldEvents().find(x => x.seq === id && isTalkMessage(x)));
  const bubbleOf = e => e.target.closest && e.target.closest('.mflow .bub[data-msg]');
  /** 吹き出しのある列（view-members.js）の人格。 */
  const ownerOf = bub => bub.closest('[data-col]').dataset.col;
  let roomed = null; // 余白（--flag-room）を付けた流れ

  /**
   * 吹き出し id のフラグのメニューを開く。メニューは吹き出しの下に出し、隠れていればスクロールして見せる（下のタブのバーの上まで。panel.css の scroll-margin-bottom）。
   * 流れの終わりの近くの吹き出しでは、メニューが流れの終わりより下にはみ出し、スクロールできる所がない。はみ出す分だけ流れの下に余白を足す（--flag-room。開いている間だけ効く）。
   * ほかに開いているメニュー（人格、絞り込み、マージ権など）は閉じる（長押しの後の click は捨てるので、外を押したときの閉じる処理が走らない）。
   */
  function openFlagMenu(id, owner) {
    if (!canMenu(id)) return false;
    if (state.flagMenu !== id || state.flagIn !== owner) {
      // 前に開いたときの余白を、描く前に外す（測る前に効かせない）
      roomed?.style.removeProperty('--flag-room');
      set({ flagMenu: id, flagIn: owner, pickOpen: false, feedOpen: false, recentOpen: false, modelOpen: false, personaOpen: false, mergeOpen: false, accountOpen: false });
      afterNextRender(() => {
        const menu = $('flagMenu');
        const stream = menu && menu.closest('.stream');
        if (!stream) return;
        const end = stream.lastElementChild.getBoundingClientRect().bottom;
        // 画面の座標の差を、コンソールの CSS の px に直す（大きな画面は縮めて出す。common.js の cssZoom）
        const room = (menu.getBoundingClientRect().bottom - end) / cssZoom();
        roomed = stream;
        stream.style.setProperty('--flag-room', `${Math.max(0, Math.ceil(room))}px`);
        menu.scrollIntoView({ block: 'nearest' });
      });
    }
    return true;
  }

  function bubDown(e) {
    bubEnd();
    setSwallow(false);
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    const bub = bubbleOf(e);
    if (!bub) return;
    const id = Number(bub.dataset.msg), owner = ownerOf(bub);
    if (!canMenu(id)) return;
    hold = { id, pointer: e.pointerId, x0: e.clientX, y0: e.clientY, timer: setTimeout(() => {
      hold = null;
      if (openFlagMenu(id, owner)) setSwallow(true);
    }, LONG_MS) };
  }
  function bubMove(e) {
    if (!hold || e.pointerId !== hold.pointer) return;
    if (Math.max(Math.abs(e.clientX - hold.x0), Math.abs(e.clientY - hold.y0)) > SLOP) bubEnd();
  }
  function bubEnd() {
    if (!hold) return;
    clearTimeout(hold.timer);
    hold = null;
  }
  /**
   * 吹き出しの contextmenu。ブラウザのメニューを出さずに、フラグのメニューを開く。開けない吹き出しはブラウザに任せる。
   * 指の長押しの contextmenu（Android は LONG_MS より先に来ることがある）では、指を離した click でメニューを閉じないように、続く click を捨てる。
   */
  function bubContext(e) {
    const bub = bubbleOf(e);
    if (!bub) return;
    const id = Number(bub.dataset.msg);
    if (!canMenu(id)) return;
    e.preventDefault();
    const held = !!hold;
    bubEnd();
    if (openFlagMenu(id, ownerOf(bub)) && held) setSwallow(true);
  }
  /** 長押しで開いた後に来た click を 1 回だけ捨てる。キーで押した click（detail が 0）は捨てない。捨てたら true。 */
  function bubClick(e) {
    if (!swallow || e.detail === 0) return false;
    setSwallow(false);
    e.preventDefault();
    e.stopPropagation();
    return true;
  }

  return { bubDown, bubMove, bubEnd, bubContext, bubClick };
}
