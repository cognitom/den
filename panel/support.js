// コンソールの、サポートの開き方。レールの「サポート」で出す紹介のダイアログと、保存とバックアップの画面のヘッダーのバーの「🛟 サポート」。
// どちらも、サポートのセッションの URL（list_personas の行の session_url）への本物のリンク（<a href target="_blank">）にし、押したらすぐ Claude のアプリへ移る。
// オフでも URL は有効なので、オフなら押したのと同時に turn_on でオンにする（PWA からでもアプリに切り替わるように、空のタブを先に開いて後から移す作りにはしない）。
// まだ一度も動いておらず session_url がないときだけ、ダイアログの中で turn_on して待ち、URL が出たら「開く ↗」をリンクに替えて、もう一度押してもらう。
// 文脈（ctx）を受けて関数を返す。インターフェース（port）と通知（toast）は、使うときに ctx から読む。
import { html, nothing, svg } from 'lit-html';
import { $, afterNextRender, httpUrl, isBusy, isSupport, set, state } from './common.js';
import { EXT_SVG, SYNC_SVG } from './icons.js';

/** サポートの開き方の状態の初めの形。panel.js の store に足す。 */
export const SUPPORT_STATE = {
  supportDialog: false, // 紹介のダイアログを出しているか
  supportWait: false, // ダイアログの中で、session_url が出るのを待っているか（session_url がないときだけ）
  supportFailed: '', // ダイアログに出している、開けなかった理由。出していなければ空
};

/** session_url が出るのを待つ長さ。確かめ（test/panel/events.mjs）では window.DEN_SUPPORT_WAIT で短くする。 */
const WAIT = Number(window.DEN_SUPPORT_WAIT) || 60e3;
/** 待つ間に一覧（state.personas）を見直す間隔。 */
const POLL = 250;
const FAIL_TEXT = '1 分待ってもサポートが開けませんでした。もう一度試すか、時間をおいてください。';

/** 線のアイコン（16px の枠、太さ 1.5）。頼めることの一覧の行頭に置く。 */
const line = d => html`<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
/** 頼めること（den の support のスキルの「今できること」と同じ並び）。 */
const CAN = [
  { text: 'den の環境の診断', icon: line(svg`<path d="M8 2.5a5.5 5.5 0 1 0 0 11 5.5 5.5 0 0 0 0-11z"/><path d="M8 5v3.2l2 1.3"/>`) },
  { text: '既存のリポジトリの取り込み', icon: line(svg`<path d="M8 2v8M5 7l3 3 3-3"/><path d="M3 12.5h10"/>`) },
  { text: 'リポジトリの追加と編集', icon: line(svg`<path d="M2 4.5a1 1 0 0 1 1-1h3.2l1.5 1.5H13a1 1 0 0 1 1 1V12a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1z"/><path d="M8 7.5v3.5M6.25 9.25h3.5"/>`) },
  { text: '設定のバックアップ', icon: SYNC_SVG },
  { text: 'コマンドフィルターの調整', icon: line(svg`<path d="M2.5 3h11L9.5 8v4.5l-3 1.5V8z"/>`) },
];

/** サポートの人格（一覧になければ null）。 */
export const supportOf = () => state.personas.find(isSupport) ?? null;
/** オンにしないと話せないか（オフとエラー）。 */
const needsOn = p => p.state === 'offline' || p.state === 'error';
/** サポートのセッションの URL。オフでも有効。まだ一度も動いていなければ null。 */
const urlOf = p => (p ? httpUrl(p.session_url) : null);

export function createSupport(ctx) {
  /** ダイアログの中で待っている間の手元の値 { timer, poll, seenOn（オンになったのを一覧で見たか） }。待っていなければ null。 */
  let wait = null;
  /** ダイアログを開いた要素（閉じたらフォーカスを戻す）。 */
  let opener = null;

  /**
   * turn_on の約束。呼んでいれば（待つのをやめた後も den の中で続いている）その約束を、ほかの操作をしていなければ
   * 新しく呼んだ約束を返す（actions.js の run。呼んでいる間はサポートを busy にする）。ほかの操作をしていれば null。
   * 約束はレスポンスの一覧の 1 行を返し、失敗は投げる。
   */
  const turnOn = id => ctx.runningOf(id, 'turn_on') ?? ctx.run('turn_on', id, { id });

  /** turn_on が失敗したときの文（actions.js の actionFailed。ログインが切れた、den につながっていない、など）。 */
  const turnFailed = error => ctx.actionFailed(error || {}, 'サポートをオンにする操作');

  /**
   * リンクを押した（ダイアログの「開く ↗」か右上の「🛟 サポート」。中ボタンで開いたときも）。リンクはそのままブラウザが開く。
   * オフ（とエラー）なら同時に turn_on でオンにし（呼んでいる間は呼び直さない）、失敗したら知らせる。close ならダイアログを閉じる
   * （中ボタンでは閉じない。後ろのタブで開くので、ダイアログは残す）。
   */
  function linkPressed({ close = true } = {}) {
    const p = supportOf();
    const call = p && needsOn(p) && !ctx.runningOf(p.id, 'turn_on') ? turnOn(p.id) : null;
    if (call) call.catch(error => ctx.toast(turnFailed(error)));
    if (close && state.supportDialog) closeDialog();
  }

  /** 待つのをやめる（時計を止める）。 */
  function stop() {
    if (!wait) return;
    clearTimeout(wait.timer);
    clearInterval(wait.poll);
    wait = null;
  }

  /** 開けなかった。待つのをやめ、ダイアログに理由（text。時間切れなどは「1 分待っても…」）と「もう一度」を出す。 */
  function fail(w, text = FAIL_TEXT) {
    if (wait !== w) return;
    stop();
    set({ supportWait: false, supportFailed: text });
  }

  /**
   * 一覧を見直す。URL が出たら待つのをやめる（「開く ↗」がリンクになるので、もう一度押してもらう）。
   * オンになった（接続中かオンラインを一覧で見た）後に、offline かエラーに戻ったらあきらめる。
   */
  function check(w) {
    if (wait !== w) return;
    const p = supportOf();
    if (!p) return;
    if (urlOf(p)) {
      stop();
      set({ supportWait: false, supportFailed: '' });
      return;
    }
    if (p.state === 'starting' || p.state === 'online') w.seenOn = true;
    else if (w.seenOn && needsOn(p)) fail(w);
  }

  /**
   * session_url がない（まだ一度も動いていない）サポートを、ダイアログの中でオンにして待つ（「開く」「もう一度」、URL のないときの右上のボタン）。
   * オフ（とエラー）なら turn_on を呼び（呼んでいる間は呼び直さない）、URL が出るまで WAIT 待つ。turn_on が失敗したら、待たずにあきらめる。
   */
  async function startWait() {
    const p = supportOf();
    if (!p || wait || urlOf(p)) return;
    const w = { timer: 0, poll: 0, seenOn: !needsOn(p) };
    wait = w;
    w.timer = setTimeout(() => fail(w), WAIT);
    w.poll = setInterval(() => check(w), POLL);
    set({ supportWait: true, supportFailed: '' });
    // 呼んでいる turn_on があれば、その終わりを待つ。ほかの操作（オフにするなど）をしていれば、一覧を見て待つだけ
    const call = needsOn(p) ? turnOn(p.id) : null;
    if (call) {
      try {
        await call;
      } catch (error) {
        // すぐの失敗（den が断った、つながっていない、ログインが切れた）は、その理由を出す
        return fail(w, turnFailed(error));
      }
    }
    check(w);
  }

  /* ---------- ダイアログ ---------- */
  /**
   * 紹介のダイアログを出す（レールの「サポート」）。wait なら、出してすぐ待ち始める（URL のないときの右上のボタン）。
   * from は開いた要素（閉じたらフォーカスを戻す）。
   */
  function openDialog({ wait: start = false, from = null } = {}) {
    if (!supportOf()) return;
    opener = from;
    set({ supportDialog: true, supportFailed: '' });
    if (start) startWait();
    afterNextRender(() => { const d = $('supportDlg'); if (d) d.focus({ preventScroll: true }); });
  }

  /**
   * ダイアログを閉じたら、開いた要素（右上のボタンなど）にフォーカスを戻す。開いた要素が消えたか、フォーカスを受けられなければ（隠れたドロワーの中など）、
   * 今見えているほうのサポートのボタン（右上の「🛟 サポート」か、レールの「サポート」）に戻す。
   */
  function restoreFocus() {
    const from = opener;
    opener = null;
    afterNextRender(() => {
      for (const el of [from, $('supportOpen'), $('navSupport')]) {
        if (!el || !el.isConnected) continue;
        el.focus({ preventScroll: true });
        if (document.activeElement === el) return;
      }
    });
  }

  /**
   * ダイアログを閉じる（「キャンセル」・後ろの暗い所・Esc、リンクを押したとき、サポートが一覧から外れて描けなくなったとき）。
   * 待っていれば、待つのをやめる（turn_on は den の中で続く）。
   */
  function closeDialog() {
    if (!state.supportDialog) return;
    stop();
    set({ supportDialog: false, supportWait: false, supportFailed: '' });
    restoreFocus();
  }

  /** ダイアログの「オフにする」。確かめずに、ダイアログを閉じてオフにする。結果は人格のメニューの「オフにする」と同じく通知に出す（actions.js の personaAct）。 */
  function turnOff() {
    const p = supportOf();
    closeDialog();
    if (p) ctx.personaAct('turn_off', p.id);
  }

  /**
   * 紹介のダイアログ。真ん中に出し、後ろを暗くする（1 列も広い幅も同じ）。見出し「🛟 サポート」、一言、頼めることの一覧、「キャンセル」と「開く ↗」。
   * オンのときだけ、ボタンの段の左端に「オフにする」を出す。
   * 「開く ↗」は session_url へのリンク。オフ（とエラー）のときは、ボタンの上に「今はオフです。…」と添える。
   * session_url がなければ「開く」はボタンにし、押すとオンにして待つ（回るアイコンと「オンにしています…」）。開けなかったら理由と「もう一度」を出す。
   * サポートが一覧から外れたら描かない（render が閉じる）。
   */
  function supportDialogView() {
    const p = state.supportDialog && supportOf();
    if (!p) return nothing;
    const url = urlOf(p);
    const waiting = state.supportWait;
    const failed = !waiting && !url && state.supportFailed;
    const off = needsOn(p) && !waiting && !failed;
    const primary = url
      ? html`<a class="btn primary supgo" id="supportGo" href="${url}" target="_blank" rel="noopener" data-support-link>開く${EXT_SVG}</a>`
      : waiting
      ? html`<button type="button" class="btn primary supgo" id="supportGo" aria-disabled="true" aria-busy="true"><span class="zspin" aria-hidden="true"></span>オンにしています…</button>`
      : html`<button type="button" class="btn primary supgo" id="supportGo" data-support-wait>${failed ? 'もう一度' : '開く'}</button>`;
    // オンのときだけ。オンにしている途中（接続中、turn_on のレスポンスや URL を待つ間）は出さない
    const canOff = p.state === 'online' && !waiting && !ctx.runningOf(p.id, 'turn_on');
    return html`<div class="sheetback" data-support-close></div>
      <section class="supdlg" id="supportDlg" role="dialog" aria-modal="true" aria-labelledby="supportTitle" aria-describedby="supportLead" tabindex="-1">
        <h2 class="suph" id="supportTitle"><span class="supe" aria-hidden="true">🛟</span>サポート</h2>
        <p class="suplead" id="supportLead">den の困りごとを手伝う人格です。Claude のアプリで話します。</p>
        <p class="supcan" id="supportCan">頼めること</p>
        <ul class="suplist" aria-labelledby="supportCan">${CAN.map(c => html`<li><span class="supi">${c.icon}</span>${c.text}</li>`)}</ul>
        ${off ? html`<p class="supnote" id="supportOff">今はオフです。「開く」を押すと、オンにしながら開きます。</p>` : ''}
        ${failed ? html`<p class="err supfail" id="supportFail" role="alert">${failed}</p>` : ''}
        <div class="rbtns">${canOff ? html`<button type="button" class="supoff" id="supportTurnOff" data-support-turn-off ?disabled=${isBusy(p.id)}>オフにする</button>` : ''}<button type="button" class="btn" id="supportCancel" data-support-close>キャンセル</button>${primary}</div>
      </section>`;
  }

  /**
   * 保存とバックアップの画面のヘッダーのバーの右端に置く「🛟 サポート」（高さ 40px、絞り込みのボタンと同じ形）。
   * session_url へのリンクにし、押したらダイアログを出さずにすぐ開く（オフなら同時に turn_on）。turn_on などの操作をしている間は、
   * 回るアイコンと「オンにしています…」にする。session_url がなければボタンにし、押すとダイアログを開いて待つ形にする。サポートが一覧になければ出さない。
   */
  function supportButton() {
    const p = supportOf();
    if (!p) return '';
    const url = urlOf(p);
    const busy = !!ctx.runningOf(p.id, 'turn_on') || state.supportWait;
    const body = busy
      ? html`<span class="zspin" aria-hidden="true"></span><span>オンにしています…</span>`
      : html`<span class="supe" aria-hidden="true">🛟</span><span>サポート</span>`;
    return url
      ? html`<a class="bpick supbtn" id="supportOpen" href="${url}" target="_blank" rel="noopener" data-support-link aria-busy=${busy ? 'true' : nothing}>${body}</a>`
      : html`<button type="button" class="bpick supbtn" id="supportOpen" data-support-start aria-haspopup="dialog" aria-busy=${busy ? 'true' : nothing}>${body}</button>`;
  }

  /** click。サポートのリンクとボタンとダイアログのものを受けたら true。リンクはブラウザに開かせる（止めない）。 */
  function supportClick(e) {
    const t = e.target;
    if (t.closest('[data-support-link]')) { linkPressed(); return true; }
    const open = t.closest('[data-support-open]');
    if (open) { openDialog({ from: open }); return true; }
    const start = t.closest('[data-support-start]');
    if (start) { openDialog({ wait: true, from: start }); return true; }
    if (t.closest('[data-support-wait]')) { startWait(); return true; }
    if (t.closest('[data-support-turn-off]')) { turnOff(); return true; }
    if (t.closest('[data-support-close]')) { closeDialog(); return true; }
    if (t.closest('#supportGo')) return true; // 待っている間の「オンにしています…」は押しても何もしない
    return false;
  }

  /**
   * auxclick（中ボタン）。サポートのリンクなら新しいタブで開くので、click と同じく turn_on する。リンクはブラウザに任せる（止めない）。
   * 長押し・右クリックのメニュー（contextmenu）では turn_on しない（手が当たっただけでも出るので、閉じただけでオンにしない）。
   */
  function supportAux(e) {
    if (e.button !== 1) return;
    if (e.target.closest && e.target.closest('[data-support-link]')) linkPressed({ close: false });
  }

  /** Esc。ダイアログを出していれば閉じて true。 */
  function supportEscape() {
    if (!state.supportDialog) return false;
    closeDialog();
    return true;
  }

  return { openSupportDialog: openDialog, closeSupportDialog: closeDialog, supportDialogView, supportButton, supportClick, supportAux, supportEscape };
}
