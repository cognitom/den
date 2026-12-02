// コンソールの、バージョンの確かめと読み直し。panel/panel.js から分けた。
// 読み直すと、ページは den の今の JS と CSS を読む。
import { $, state } from './common.js';

export function createReload() {

  /* ---------- バージョンと読み直し ----------
     den に埋め込んだコンソールの内容のバージョン（daemon.build.panel）と、このコンソールの内容のバージョン（window.DEN_BUILD.panel）が違えば、ページを読み直して新しい JS にする。
     同じバージョンのための読み直しは 1 回だけにし、sessionStorage に覚える。sessionStorage を使えなければ読み直さない。打っている途中は、打ち終えるまで待つ。 */
  const RELOAD_KEY = 'den-reload';
  const panelOf = b => b && typeof b.panel === 'string' && b.panel ? b.panel : null;

  /** 届いた人格の一覧でコンソールの内容のバージョンを比べる。どちらかを読めないときは比べない。 */
  function checkBuild(result) {
    if (!result) return;
    const server = panelOf(result.payload && result.payload.daemon && result.payload.daemon.build);
    const client = panelOf(window.DEN_BUILD);
    if (!server || !client || server === client) return;
    reloadFor(server);
  }

  /** 打っている途中か。担当の名前の下書きが空でないか、担当の名前の入力フィールドにフォーカスがある。 */
  function typing() {
    const el = $('splitName');
    return state.splitDraft.name !== '' || (!!el && document.activeElement === el);
  }

  /** リロードのアイコン。バージョンを問わず、打っている途中でも待たずにすぐ読み直す。 */
  function reloadNow() {
    location.reload();
  }

  let reloadQueued = false;
  /** version のための読み直し。このバージョンのために初めてなら、打ち終えるのを待って読み直す。 */
  function reloadFor(version) {
    if (reloadQueued || !firstReloadFor(version)) return;
    reloadQueued = true;
    if (!typing()) return location.reload();
    const timer = setInterval(() => {
      if (typing()) return;
      clearInterval(timer);
      location.reload();
    }, 1000);
  }

  /** このバージョンのための読み直しが初めてなら覚えて true。sessionStorage を使えなければ false（読み直さない）。 */
  function firstReloadFor(version) {
    try {
      if (sessionStorage.getItem(RELOAD_KEY) === version) return false;
      sessionStorage.setItem(RELOAD_KEY, version);
      return true;
    } catch {
      return false;
    }
  }

  return { checkBuild, reloadNow };
}
