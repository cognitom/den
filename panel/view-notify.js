// 通知の画面（view-inbox.js）のヘッダーの右端の歯車から開く「通知の設定」のシート（#1083）。答えを待つ質問・承認と連絡を、ブラウザの通知（Web Push）で知らせる。
// - 一番上の「ブラウザ通知を有効にする」を初めてオンにしたときにブラウザの許可を求め、購読を den に登録する（set_push）。オフで購読を外す（remove_push）。
// - その下に、質問・承認・連絡のスイッチを 1 行ずつ置く。種類のオン・オフは購読（ブラウザ）ごとに den に残す。一番上がオフの間は、字を薄くして押せない。
// - 1 列では下からのシート、ペインを並べる幅では真ん中のダイアログにし、右下に「閉じる」を置く（リポジトリの画面の確認と同じ形）。
// - 登録した種類はブラウザに覚えておき、開いたときにブラウザに購読がないか den が購読を知らなければ、購読し直してその種類で登録する（購読が知らないうちに外れて通知が止まらないように）。
// - 答え済み・取り下げの質問のブラウザ通知は、通知の画面の質問を読んだら閉じる（notifySweep）。新しいブラウザ通知を受けたときは service worker が閉じる。
// - ブラウザ通知を押すと、service worker（src/site-page.ts）が開いているコンソールに通知の画面を開かせる（{ den: 'inbox' }）か、/?inbox を開く。
// 文脈（ctx）を受けて関数を返す。インターフェース（port）と、ほかのモジュールの関数（setInbox・toast・actionFailed・wide）は、使うときに ctx から読む。
import { html, nothing } from 'lit-html';
import { $, afterNextRender, set, state } from './common.js';
import { APPROVE_SVG, BELL_SVG, GEAR_SVG, QUESTION_SVG } from './icons.js';
import { storage } from './store.js';

/** ブラウザ通知の状態の初めの形。panel.js の store に足す。 */
export const NOTIFY_STATE = {
  notifyOpen: false, // 「通知の設定」のシートを開いているか
  // このブラウザの通知の様子。開くたびに読み直す。読むまでは null。{ supported: 通知を使えるブラウザか, on: 購読を den に登録しているか, kinds: オンにしている種類 }
  push: null,
  pushBusy: null, // 呼んでいる間のスイッチ（'main' か種類）
};

/** 種類のスイッチの並びとラベルとアイコン（カードの見出しと同じ。questions.js の KIND_ICON）。 */
const KINDS = [
  { kind: 'question', label: '質問', icon: QUESTION_SVG },
  { kind: 'approval', label: '承認', icon: APPROVE_SVG },
  { kind: 'notice', label: '連絡', icon: BELL_SVG },
];
/** 初めてオンにしたときにオンにする種類。答えを待つ質問と承認。連絡は、要るときに利用者がオンにする。 */
const FIRST_KINDS = ['question', 'approval'];
/** 通知を押して開いたページのアドレスの印（src/push.ts の INBOX_URL）。 */
const INBOX_PARAM = 'inbox';
/**
 * 最後に den に登録した種類を覚えておく localStorage のキー。den が購読を知らない（外れた）ときに、開いたコンソールが同じ種類で登録し直す。
 * 「ブラウザ通知を有効にする」をオフにしたら消す。
 */
const KINDS_KEY = 'den-push-kinds';

/** 種類を覚える。 */
const rememberKinds = kinds => storage(ls => ls.setItem(KINDS_KEY, JSON.stringify(kinds)));
/** 覚えた種類を消す。 */
const forgetKinds = () => storage(ls => ls.removeItem(KINDS_KEY));
/** 覚えた種類。覚えがないか読めなければ null。 */
function rememberedKinds() {
  try {
    const list = JSON.parse(storage(ls => ls.getItem(KINDS_KEY)) ?? 'null');
    return Array.isArray(list) ? KINDS.map(k => k.kind).filter(k => list.includes(k)) : null;
  } catch {
    return null;
  }
}

/** base64url の文字列をバイトの並びにする（applicationServerKey）。 */
function bytesOf(b64) {
  const s = atob(b64.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (b64.length % 4)) % 4));
  return Uint8Array.from(s, c => c.charCodeAt(0));
}
/** バイトの並び（ArrayBuffer）を base64url にする。 */
function b64Of(buf) {
  return btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** 通知を使えるブラウザか。service worker、Push API、通知のどれかがなければ使えない。 */
const pushable = () => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;

/** 置いた service worker の登録。まだなければ null。 */
async function registration() {
  if (!pushable()) return null;
  return (await navigator.serviceWorker.getRegistration()) ?? null;
}

export function createViewNotify(ctx) {
  /** 今のこのブラウザの購読。なければ null。 */
  async function currentSub() {
    const reg = await registration();
    return reg ? await reg.pushManager.getSubscription() : null;
  }

  /** このブラウザの通知の様子を読む（購読があって通知を許可していれば、den に登録した種類を読む）。 */
  async function readPush() {
    if (!pushable()) { set({ push: { supported: false, on: false, kinds: [] } }); return; }
    try {
      const sub = Notification.permission === 'granted' ? await currentSub() : null;
      const kinds = sub && ctx.port ? (await ctx.port.call('get_push', { endpoint: sub.endpoint })).payload?.kinds ?? null : null;
      // 覚える前にオンにしたブラウザも、den に残した種類を覚えておく
      if (kinds) rememberKinds(kinds);
      set({ push: { supported: true, on: !!kinds, kinds: kinds ?? [] } });
    } catch {
      set({ push: { supported: true, on: false, kinds: [] } });
    }
  }

  /**
   * 「通知の設定」のシートを開き、シートにフォーカスする。開くたびに、このブラウザの様子を読み直す。
   * 前に開いたときの様子は捨て、読み終えるまでスイッチを押せない形にする（読み終えた古い値で、切り替えた後の値を上書きしない）。
   */
  function openNotify() {
    set({ notifyOpen: true, push: null });
    readPush();
    afterNextRender(() => { const s = $('notifySheet'); if (s) s.focus({ preventScroll: true }); });
  }

  /** シートを閉じ、フォーカスを歯車に戻す。 */
  function closeNotify() {
    if (!state.notifyOpen) return;
    set({ notifyOpen: false });
    afterNextRender(() => { const b = $('notifyBtn'); if (b) b.focus({ preventScroll: true }); });
  }

  /**
   * 「ブラウザ通知を有効にする」。オンにするときは、ブラウザの許可を求め（初めてのとき）、den の鍵で購読して den に登録する。
   * 前の鍵で購読していれば（den が鍵を作り直した）、外してから購読し直す。オフにするときは、den から外してから購読を外す。
   */
  async function toggleMain() {
    if (state.pushBusy || !state.push || !state.push.supported) return;
    const port = ctx.port;
    if (!port) { ctx.toast(ctx.actionFailed({ code: 'no_port' }, '通知の切り替え')); return; }
    const on = !state.push.on;
    set({ pushBusy: 'main' });
    try {
      if (on) {
        const permission = Notification.permission === 'granted' ? 'granted' : await Notification.requestPermission();
        if (permission !== 'granted') { ctx.toast('ブラウザで通知が許可されていません'); return; }
        // service worker を置けていなければ（ready は待ち続けるので使わない）、購読できない
        const reg = await registration();
        if (!reg) { ctx.toast('通知を受ける準備ができていません。ページを読み直してから、もう一度試してください'); return; }
        const key = (await port.call('get_push', {})).payload.public_key;
        let sub = await reg.pushManager.getSubscription();
        const was = sub && sub.options && sub.options.applicationServerKey;
        if (sub && (!was || b64Of(was) !== key)) { await sub.unsubscribe(); sub = null; }
        sub ??= await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: bytesOf(key) });
        const kinds = (await port.call('set_push', { subscription: sub.toJSON(), kinds: FIRST_KINDS })).payload.kinds;
        rememberKinds(kinds);
        set({ push: { supported: true, on: true, kinds } });
      } else {
        forgetKinds();
        const sub = await currentSub();
        if (sub) {
          await port.call('remove_push', { endpoint: sub.endpoint });
          await sub.unsubscribe().catch(() => {});
        }
        set({ push: { supported: true, on: false, kinds: [] } });
      }
    } catch (error) {
      ctx.toast(error && error.code ? ctx.actionFailed(error, '通知の切り替え') : '通知を切り替えられませんでした');
    } finally {
      set({ pushBusy: null });
    }
  }

  /** 種類のスイッチ。オンにしている種類を置き換えて den に残す。押せなかったら、前の形に戻す。 */
  async function toggleKind(kind) {
    const p = state.push;
    if (state.pushBusy || !p || !p.on || !ctx.port) return;
    const kinds = p.kinds.includes(kind) ? p.kinds.filter(k => k !== kind) : [...p.kinds, kind];
    const mine = { ...p, kinds };
    set({ pushBusy: kind, push: mine });
    // 返事を待つ間にシートを閉じて開き直したら（様子を捨てたか読み直した）、その様子に重ねて書かない
    const same = () => state.push === mine;
    try {
      const sub = await currentSub();
      if (!sub) throw { code: 'tool_error', message: 'このブラウザの購読がありません。「ブラウザ通知を有効にする」をオンにし直してください' };
      const saved = (await ctx.port.call('set_push', { subscription: sub.toJSON(), kinds })).payload.kinds;
      rememberKinds(saved);
      if (same()) set({ push: { ...mine, kinds: saved } });
    } catch (error) {
      if (same()) set({ push: p });
      ctx.toast(error && error.code ? ctx.actionFailed(error, '通知の切り替え') : '通知を切り替えられませんでした');
    } finally {
      set({ pushBusy: null });
    }
  }

  /* ---------- 描画 ---------- */
  /** 通知の画面のヘッダーの右端の歯車。押すと「通知の設定」のシートを開く。 */
  function notifyButton() {
    return html`<button type="button" class="iconbtn ibset" id="notifyBtn" data-notify-open aria-haspopup="dialog" aria-label="通知の設定" title="通知の設定">${GEAR_SVG}</button>`;
  }

  /**
   * 「通知の設定」のシート。中身はスイッチの行だけ（一番上に「ブラウザ通知を有効にする」、少し下げて種類ごと）。
   * 読むまでと、通知を使えないブラウザでは、一番上も押せない。ペインを並べる幅では、右下に「閉じる」。
   */
  function notifySheetView() {
    if (!state.inboxOpen || !state.notifyOpen) return nothing;
    const dlg = ctx.wide();
    const p = state.push;
    const on = !!(p && p.on);
    const busy = state.pushBusy;
    const mainOff = !p || !p.supported || !!busy;
    return html`<div class="sheetback" data-notify-close></div>
      <section class="sheet rsheet nfsheet${dlg ? ' rdlg' : ''}" id="notifySheet" role="dialog" aria-modal="true" aria-labelledby="notifyTitle" tabindex="-1">
        ${dlg ? '' : html`<div class="sgrab" aria-hidden="true"></div>`}
        <h2 class="tth" id="notifyTitle">通知の設定</h2>
        <ul class="nflist">
          <li class="nfrow nfmain"><span class="nfl" id="nfMainLabel">ブラウザ通知を有効にする</span>
            <button type="button" class="sswitch" id="nfMain" role="switch" aria-checked="${on}" aria-labelledby="nfMainLabel" ?disabled=${mainOff} aria-busy=${busy === 'main' || !p ? 'true' : nothing} data-notify-main><span class="sknob" aria-hidden="true"></span></button></li>
          ${KINDS.map(({ kind, label, icon }) => {
            const checked = on && p.kinds.includes(kind);
            return html`<li class="nfrow nfkind${on ? '' : ' nfoff'}"><span class="nfic" aria-hidden="true">${icon}</span><span class="nfl" id=${`nfLabel-${kind}`}>${label}</span>
              <button type="button" class="sswitch" id=${`nfKind-${kind}`} role="switch" aria-checked="${checked}" aria-labelledby=${`nfLabel-${kind}`} ?disabled=${!on || !!busy} aria-busy=${busy === kind ? 'true' : nothing} data-notify-kind=${kind}><span class="sknob" aria-hidden="true"></span></button></li>`;
          })}
        </ul>
        ${dlg ? html`<div class="rbtns"><button type="button" class="btn" id="notifyClose" data-notify-close>閉じる</button></div>` : ''}
      </section>`;
  }

  /* ---------- 操作の受け口（panel.js の document の受け手から呼ぶ） ---------- */
  /** click。歯車とシートのものを受けたら true。 */
  function notifyClick(e) {
    const t = e.target;
    if (t.closest('[data-notify-open]')) { openNotify(); return true; }
    if (!state.notifyOpen) return false;
    if (t.closest('[data-notify-close]')) { closeNotify(); return true; }
    if (t.closest('[data-notify-main]')) { toggleMain(); return true; }
    const k = t.closest('[data-notify-kind]');
    if (k) { toggleKind(k.dataset.notifyKind); return true; }
    return false;
  }

  /** Esc。シートを開いていれば閉じて true。 */
  function notifyEscape() {
    if (!state.notifyOpen) return false;
    closeNotify();
    return true;
  }

  /**
   * ブラウザ通知を押して開いたとき。アドレスの印（/?inbox）で開いたら、印を外して通知の画面を開く。開いているコンソールには、
   * service worker が { den: 'inbox' } を送るので、受けたら通知の画面を開く。開いた後（boot）に 1 回呼ぶ。
   */
  function notifyStart() {
    const q = new URLSearchParams(location.search);
    if (q.has(INBOX_PARAM)) {
      q.delete(INBOX_PARAM);
      const rest = q.toString();
      history.replaceState(history.state, '', location.pathname + (rest ? `?${rest}` : '') + location.hash);
      ctx.openInbox();
    }
    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.addEventListener('message', e => {
        if (e.data && e.data.den === 'inbox') ctx.openInbox();
      });
    }
    resubscribe();
  }

  /**
   * 開いたときに、通知を許可していて種類を覚えているのに、ブラウザに購読がないか、den がその購読を知らなければ（送り先が外したか、
   * ブラウザが購読を消したか、service worker が購読の替わりを登録し直せなかった）、覚えておいた種類で登録し直す。覚えがなければ何もしない。
   * 今の購読は送り先が失効させたものか、den の前の鍵のものかもしれず、そのまま登録しても届かない。外してから den の今の鍵で購読し直し、新しい購読を登録する。
   */
  async function resubscribe() {
    const kinds = rememberedKinds();
    if (!kinds || !pushable() || Notification.permission !== 'granted' || !ctx.port) return;
    try {
      const reg = await registration();
      if (!reg) return;
      const old = await reg.pushManager.getSubscription();
      const { public_key: key, kinds: known } = (await ctx.port.call('get_push', old ? { endpoint: old.endpoint } : {})).payload;
      if (old && known) return;
      if (old) await old.unsubscribe();
      const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: bytesOf(key) });
      rememberKinds((await ctx.port.call('set_push', { subscription: sub.toJSON(), kinds })).payload.kinds);
    } catch {
      // 次に開いたときにやり直す
    }
  }

  // 最後にブラウザ通知を見比べ終えた、通知の画面の並びと、見比べている途中の並び。同じ並びでは見比べ直さない
  // （登録が取れないか、通知を読めなかったときは、次に描き直したときに同じ並びで見比べ直す）
  let sweptList = null, sweeping = null;

  /**
   * 答え済み・取り下げの質問のブラウザ通知を閉じる。描き直すたびに呼び（panel.js の render）、通知の画面の質問（state.inbox）を新しく読んだら、
   * このブラウザに出ている通知のうち、質問の番号（tag の #q12）が答えを待つものにない通知を閉じる。コンソールを開いたときは、最初に読めたときに閉じる。
   * 読み始めた後に出た通知は、まだ並びにない新しい質問のものかもしれないので閉じない（通知の時刻が分からないブラウザでは見分けない）。
   */
  function notifySweep() {
    const box = state.inbox;
    const list = box && box.list;
    if (!list || list === sweptList || list === sweeping || !pushable()) return;
    sweeping = list;
    const open = new Set(list.filter(q => q.state !== 'answered' && q.state !== 'withdrawn').map(q => q.id));
    const at = box.at;
    (async () => {
      const reg = await registration();
      if (!reg || typeof reg.getNotifications !== 'function') return;
      for (const n of await reg.getNotifications()) {
        if (!/^#q\d+$/.test(n.tag) || open.has(n.tag)) continue;
        if (typeof n.timestamp === 'number' && typeof at === 'number' && n.timestamp >= at) continue;
        n.close();
      }
      sweptList = list;
    })().catch(() => {}).finally(() => { if (sweeping === list) sweeping = null; });
  }

  return { notifyButton, notifySheetView, notifyClick, notifyEscape, notifyStart, notifySweep };
}
