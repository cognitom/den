// コンソールの、ログを左右に払って隣の人格へ移る操作（1 列の「ログ」のタブとホームのタイムライン）と、Alt+↑↓ で隣の人格へ移る操作と、ドロワーの行を押したマーク。
// 文脈（ctx）を受けて関数を返す。移る先（neighbors）、移る（switchTo）、ペインを並べる幅か（wide）は、使うときに ctx から読む。
import { render } from 'lit-html';
import { $, REDUCED, afterNextRender, cssZoom, personaName, scopedTo, set, state } from './common.js';
import { tagSvg } from './icons.js';

export function createPersonaSwipe(ctx) {
  /* 指（pointerType: touch）でログの流れ（#flow）かホームのタイムライン（#htl）に触れて、横に SLOP 動かし、横の動きが縦の DIRECTION 倍を超えたら払い始める。
     縦が勝てば何もしない（縦のスクロールはブラウザが受ける。流れの touch-action は pan-y）。画面の左右の端から EDGE 以内で触れた払いは受けない（ブラウザの戻る操作）。
     払っている間は、本文（人格は #tabpanel、ホームは #hpanel）を指についてずらし、空いた側の端から移る先の人格の絵文字と名前（.swpeek）をのぞかせる。
     左へ払うと後ろ、右へ払うと前のオフラインでない人格（ctx.neighbors）。並びは Alt+↑↓ と同じで、ホームを並びの先頭の前に置く（#663）。移る先がホームなら「⌂ ホーム」をのぞかせる。
     移る先がなければ、ずらす量を RUBBER 倍にし（ゴムのように）、離したら戻す。
     幅の 1/3 を超えて離したら移り、届かなければ戻す。移った後の本文は、離したときの位置から滑らせて置く。 */
  const SLOP = 10;
  const DIRECTION = 1.5;
  const EDGE = 24;
  const RUBBER = 0.3;
  const GAP = 16; // 本文の端と、のぞかせる名前の間
  const ANIM = { duration: 200, easing: 'ease-out' };
  let drag = null; // { id, x0, y0, active, panel, prev, next, widths, dx, off }
  // 払った指に続いて来る click を捨てるフラグ。払い終えた pointerup で立て、その click か、次の pointerdown か、SWALLOW_MS で下ろす
  const SWALLOW_MS = 1000;
  let swallow = false, swallowTimer = null;
  function setSwallow(on) {
    swallow = on;
    clearTimeout(swallowTimer);
    swallowTimer = on ? setTimeout(() => { swallow = false; }, SWALLOW_MS) : null;
  }
  let peek = null;

  /**
   * 払って移れる画面か。ペインを並べない幅（1 列）で、シート（担当を増やす）とドロワーを開いていない。
   * 人格では「ログ」のタブ、ホームではタイムライン（issue の列を出していない）のとき。
   */
  const enabled = () => !ctx.wide() && state.phase === 'ready' && !state.sheetOpen && !state.drawerOpen && (scopedTo ? state.tab === 'log' : !!$('htl'));
  /** 払う的（触れた所）と、ずらす本文。人格はログの流れと #tabpanel、ホームはタイムラインと #hpanel。 */
  const AREA = () => (scopedTo ? '#flow' : '#htl');
  const bodyPanel = () => $(scopedTo ? 'tabpanel' : 'hpanel');

  function peekEl() {
    if (!peek) {
      peek = document.createElement('div');
      peek.className = 'swpeek';
      peek.id = 'swipePeek';
      peek.setAttribute('aria-hidden', 'true');
      peek.hidden = true;
      // 家のアイコン（ホームのときだけ出す）と名前
      const icon = document.createElement('span');
      icon.className = 'swic';
      render(tagSvg('den'), icon);
      const text = document.createElement('span');
      peek.append(icon, text);
      document.body.append(peek);
    }
    return peek;
  }
  /** のぞかせる内容を移る先 p にする。ホーム（id が null）はドロワーと同じ家のアイコンと「ホーム」、人格は絵文字と名前。 */
  function fillPeek(el, p) {
    const home = p.id === null;
    const text = home ? 'ホーム' : personaName(p).said;
    const [icon, label] = el.children;
    icon.hidden = !home;
    if (label.textContent !== text) label.textContent = text;
  }

  /**
   * 払い始めに、前と後ろの人格の名前の幅を 1 回だけ測る（払っている間は測らない）。
   * 名前を入れて見えない所に出し、幅を読んで隠す。
   */
  function measurePeek(d) {
    const el = peekEl();
    d.widths = {};
    for (const p of [d.prev, d.next]) {
      if (!p) continue;
      fillPeek(el, p);
      el.style.transform = 'translateX(-200vw)';
      el.hidden = false;
      d.widths[p.id] = el.offsetWidth;
    }
    el.hidden = true;
  }
  /** 移る先 p の名前を、本文の端（off だけずらした）の外側に置く。w は測った名前の幅、z はコンソールを描く倍率。p がなければ隠す。 */
  function showPeek(p, off, w, z) {
    const el = peekEl();
    if (!p || !off) { el.hidden = true; return; }
    fillPeek(el, p);
    el.hidden = false;
    // off と画面の幅は画面の座標、GAP と w はコンソールの CSS の px。CSS の px にそろえて書く
    const x = off < 0 ? (window.innerWidth + off) / z + GAP : off / z - GAP - w;
    el.style.transform = `translateX(${x}px)`;
  }
  function hidePeek() {
    if (peek) peek.hidden = true;
  }

  function pageDown(e) {
    // 新しく触れた。払った指の click はもう来ない
    if (swallow) setSwallow(false);
    if (drag || e.pointerType !== 'touch' || !e.isPrimary || !enabled()) return;
    if (!(e.target.closest && e.target.closest(AREA()))) return;
    // 答えを待つ連絡のカードは、払うと片付ける（questions.js）。人格を移る払いは始めない
    if (e.target.closest('.q.notice.wait')) return;
    if (e.clientX < EDGE || e.clientX > window.innerWidth - EDGE) return;
    // z はコンソールを描く倍率（cssZoom）。動かすたびに読むと style の計算が走るので、触れたときに一度だけ読む
    drag = { id: e.pointerId, x0: e.clientX, y0: e.clientY, active: false, panel: null, prev: null, next: null, dx: 0, off: 0, z: cssZoom() };
  }

  function pageMove(e) {
    if (!drag || e.pointerId !== drag.id) return;
    const dx = e.clientX - drag.x0, dy = e.clientY - drag.y0;
    if (!drag.active) {
      if (Math.abs(dx) < SLOP && Math.abs(dy) < SLOP) return;
      const panel = bodyPanel();
      if (Math.abs(dx) < Math.abs(dy) * DIRECTION || !panel || !enabled()) { drag = null; return; }
      const { prev, next } = ctx.neighbors();
      Object.assign(drag, { active: true, panel, prev, next });
      measurePeek(drag);
      panel.getAnimations().forEach(a => a.cancel());
      panel.style.transition = 'none';
    }
    const to = dx < 0 ? drag.next : drag.prev;
    drag.dx = dx;
    drag.off = to ? dx : dx * RUBBER;
    drag.panel.style.transform = `translateX(${drag.off / drag.z}px)`;
    showPeek(to, to ? drag.off : 0, to ? drag.widths[to.id] : 0, drag.z);
  }

  /** 本文を元の位置へ戻す。 */
  function settle(panel) {
    hidePeek();
    if (!panel.isConnected || REDUCED.matches) { panel.style.transition = panel.style.transform = ''; return; }
    panel.style.transition = `transform ${ANIM.duration}ms ${ANIM.easing}`;
    panel.style.transform = '';
    panel.addEventListener('transitionend', () => { panel.style.transition = ''; }, { once: true });
  }

  function pageUp(e) {
    if (!drag || e.pointerId !== drag.id) return;
    const d = drag;
    drag = null;
    if (!d.active) return;
    setSwallow(true);
    const to = d.dx < 0 ? d.next : d.prev;
    if (!to || Math.abs(d.dx) <= window.innerWidth / 3) return settle(d.panel);
    const fromHome = !scopedTo;
    if (!ctx.switchTo(to.id)) return settle(d.panel);
    // 払って移った先は、払って戻れる形（人格はログのタブ、ホームはタイムライン）で見せる。Alt+↑↓ は前のタブのまま
    if (to.id === null) { if (state.homeTab !== 'timeline') set({ homeTab: 'timeline' }); }
    else if (fromHome && state.tab !== 'log') ctx.setTab('log', { save: false });
    hidePeek();
    d.panel.style.transition = d.panel.style.transform = '';
    // 移った先の本文を、離したときの位置（前の本文の端）から滑らせて置く
    const from = (d.dx < 0 ? window.innerWidth + d.dx : d.dx - window.innerWidth) / d.z;
    if (!REDUCED.matches) afterNextRender(() => {
      const panel = bodyPanel();
      if (panel && typeof panel.animate === 'function') panel.animate([{ transform: `translateX(${from}px)` }, { transform: 'translateX(0)' }], ANIM);
    });
  }

  /** ブラウザが指を引き取った（縦のスクロールなど）。払っていたら戻す。 */
  function pageCancel(e) {
    if (!drag || e.pointerId !== drag.id) return;
    const d = drag;
    drag = null;
    if (d.active) settle(d.panel);
  }

  /** 払った指に続いて来た click（流れの行を押したことになる）を 1 回だけ捨てる。キーで押した click（detail が 0）は捨てない。捨てたら true。 */
  function pageClick(e) {
    if (!swallow || e.detail === 0) return false;
    setSwallow(false);
    e.preventDefault();
    e.stopPropagation();
    return true;
  }

  /** 払っている途中で表示する人格が替わった（戻る・進む）。払うのをやめて戻す。 */
  function swipeStop() {
    const d = drag;
    drag = null;
    if (d && d.active) settle(d.panel);
  }

  /* ---------- キーで人格を切り替える ----------
     Alt+↑ で前、Alt+↓ で次の人格へ移る。移る先は払うときと同じ（ctx.neighbors）。ホームは並びの先頭の前にあり（#637）、
     ホームで Alt+↓ なら最初のオフラインでない人格へ、その人格で Alt+↑ ならホームへ移る（switchTo(null)）。端から先へは移らない。
     画面の幅によらず効かせる。入力フィールドで打っているとき、変換中、押し続けて繰り返したキーは受けない。
     担当を増やすシート、おいとまの確認、重ねて開いたドロワー（払うときと同じ）、リポジトリの画面とそのダイアログ、保存とバックアップの画面、コマンドフィルターの画面を開いているときも受けない
     （移ると SCOPE_RESET で閉じて、打った内容が消える）。 */
  function personaKey(e) {
    if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
    if (!e.altKey || e.ctrlKey || e.metaKey || e.shiftKey || e.isComposing || e.repeat) return;
    const t = e.target;
    if (t && (t.closest?.('input, textarea, select') || t.isContentEditable)) return;
    if (state.phase !== 'ready' || state.sheetOpen || state.retireAsk || state.drawerOpen || state.reposOpen || state.repoDialog || state.storeOpen || state.filterPage || state.meetingOpen || state.reportOpen || state.inboxOpen || state.supportDialog) return;
    e.preventDefault();
    const { prev, next } = ctx.neighbors();
    const to = e.key === 'ArrowUp' ? prev : next;
    if (to) ctx.switchTo(to.id);
  }

  /* ---------- ドロワーの行を押したマーク ----------
     コンソールのドロワーの行（.row.go）を押した瞬間に .press を付け、地を変える。押すと移る行にだけ付ける（表示中の行と、ずらして開いている行には付けない）。
     離すか、指がブラウザに取られるか（スクロール）、行をずらし始めたら（view-work.js の .sliding）、SLOP より動いたら外す。 */
  let press = null; // { row, id, x0, y0 }
  function pressDown(e) {
    pressEnd();
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    const row = e.target.closest && e.target.closest('.row.go');
    if (!row || row.getAttribute('aria-current') === 'true' || row.closest('.wsw.open')) return;
    press = { row, id: e.pointerId, x0: e.clientX, y0: e.clientY };
    row.classList.add('press');
  }
  function pressMove(e) {
    if (!press || e.pointerId !== press.id) return;
    if (press.row.closest('.sliding') || Math.max(Math.abs(e.clientX - press.x0), Math.abs(e.clientY - press.y0)) > SLOP) pressEnd();
  }
  function pressEnd() {
    if (!press) return;
    press.row.classList.remove('press');
    press = null;
  }

  return { pageDown, pageMove, pageUp, pageCancel, pageClick, swipeStop, personaKey, pressDown, pressMove, pressEnd };
}
