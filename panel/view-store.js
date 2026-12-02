// コンソールの保存とバックアップの画面。ドロワーの「⚙ 設定」のメニューの「保存とバックアップ」で、本文の代わりに開く（リポジトリの画面と同じ形）。panel/panel.js から使う。
// den の設定のディレクトリのローカルの保存先と、GitHub へのバックアップの ON/OFF・バックアップ先・公開範囲・最後のバックアップを出す。
// den のコンソールのツール（get_backup・connect_backup・set_backup_sync。docs/spec/core.md の「設定とバックアップ」）をインターフェースで呼ぶ。
// 文脈（ctx）を受けて関数を返す。インターフェース（port）と通知（toast）と履歴（pushLayer・closeByHand）とリポジトリの画面（setRepos）は、使うときに ctx から読む。
import { html, nothing } from 'lit-html';
import { live } from 'lit-html/directives/live.js';
import { $, D, MIN, afterNextRender, githubRepo, latestOnly, rel, set, settingsFail, stamp, state } from './common.js';
import { CHECK_SVG, CLOCK_SVG, FOLDER_SVG, GLOBE_SVG, LEFT_SVG, LOCK_SVG, SYNC_SVG, tagSvg } from './icons.js';
import { FILTER_LAYERS } from './view-filter.js';

/** 保存とバックアップの画面の状態の初めの形。panel.js の store に足す。 */
export const STORE_STATE = {
  storeOpen: false, // 保存とバックアップの画面を開いているか
  canon: null, // get_backup の結果 { dir, remote, sync, account, visibility, push }。まだ読んでいなければ null
  canonReady: false, // canon が開いてから読んだ今の様子か。読み直すまでは（前に開いたときの様子なので）スイッチを押せない
  canonErr: '', // 読めなかった理由
  storeDraft: null, // バックアップ先の下書き。null なら、つなぎ先か `<gh のアカウント>/den-config`
  storeBusy: null, // ON/OFF を替えている間 { on, repo, connect }。on は替えた先、connect は connect_backup でつなぐか
  storeFail: '', // ON にして断られた理由。バックアップ先の下に出す
};

/** つなぐときに作るリポジトリの名前。gh のアカウントの下に作る。 */
const DEFAULT_NAME = 'den-config';

/** 最後に送れた時刻。1 日以内は「n分前」「n時間前」（rel）、それより前はログの段の時刻と同じ「昨日 9:12」「11/18 22:40」（stamp）。 */
export const sinceText = t => (Date.now() - t < D ? rel(t) : stamp(t));
/** 送り直す時刻まで（切り上げ）。過ぎていれば（den が止まっていた）次の見回りで送り直す。 */
export const retryText = t => {
  const m = Math.ceil((t - Date.now()) / MIN);
  if (!(m > 0)) return '次の見回りで送り直します';
  return m < 60 ? `${m} 分後に送り直します` : `${Math.ceil(m / 60)} 時間後に送り直します`;
};

export function createViewStore(ctx) {
  const canon = () => state.canon;
  /** GitHub にバックアップしているか（スイッチの ON）。つなぎ先があり、送るのを止めていないとき。 */
  const syncing = c => !!c && !!c.remote && c.sync === true;
  /** つなぎ先の名前。GitHub なら owner/repo、ほか（GitLab など）は URL。 */
  const remoteName = r => r.repo ?? r.url;
  /** バックアップ先のフィールドの値。打っていなければ、つなぎ先か `<gh のアカウント>/den-config`。 */
  const draftOf = c => {
    if (state.storeDraft !== null) return state.storeDraft;
    if (c && c.remote) return remoteName(c.remote);
    return c && c.account ? `${c.account}/${DEFAULT_NAME}` : '';
  };
  /** 打ったバックアップ先が今のつなぎ先と同じか。GitHub なら owner/repo を大文字と小文字を区別せずに、ほかは URL をそのまま比べる。 */
  const sameRemote = (c, draft) => {
    const r = c && c.remote;
    if (!r) return false;
    if (!r.repo) return draft.trim() === r.url;
    const repo = githubRepo(draft);
    return !!repo && repo.toLowerCase() === r.repo.toLowerCase();
  };
  /** den の失敗の種類（HTTP サーバーでは、tool_error のボディの error）。 */
  const denCode = error => (error && error.result && typeof error.result.error === 'string' ? error.result.error : error && error.code);

  /* ---------- 開く・閉じる ---------- */
  /**
   * 保存とバックアップの画面を開け閉めする。開くと読み直す。record なら履歴も合わせる（開いたら積み、人が閉じたら戻るで外す。address.js）。
   * 重ねたドロワーかリポジトリの画面から開いたときは、その項目を画面の項目に置き換える（戻ると、どれも閉じた形に戻る）。
   */
  function setStore(open, { record = true } = {}) {
    // 開いているときに設定のメニューの「保存とバックアップ」を押したら、メニューと重ねたドロワーだけを閉じる
    if (open && state.storeOpen) {
      if (state.drawerOpen) ctx.setDrawer(false, { record });
      if (state.accountOpen) set({ accountOpen: false });
      return;
    }
    if (open === state.storeOpen) return;
    if (open) {
      if (record) ctx.pushLayer('store', { over: state.drawerOpen ? 'drawer' : state.reposOpen ? 'repos' : state.filterPage ? FILTER_LAYERS[state.filterPage] : state.meetingOpen ? 'meeting' : null });
      if (state.drawerOpen) ctx.setDrawer(false, { record: false });
      if (state.reposOpen) ctx.setRepos(false, { record: false });
      if (state.meetingOpen) ctx.setMeeting(false, { record: false });
      if (state.filterPage) ctx.setLogFilter(null, { record: false, keep: true });
      // 断られた理由は残す（閉じている間につなぐのが断られたら、開いたときに出す。閉じるときに片付けている）
      // 前に開いたときの様子は、読み直すまで出すだけにする（古い ON/OFF とつなぎ先で ON/OFF を替えない）
      set({ storeOpen: true, accountOpen: false, canonReady: false });
      loadCanon();
      afterNextRender(() => { const b = $('storeBack'); if (b) b.focus({ preventScroll: true }); });
      return;
    }
    // リポジトリの画面の上に積んでいれば、その項目もまとめて戻る（戻った先でリポジトリの画面を開き直さない）
    if (record) ctx.closeByHand(['store', 'repos', 'filter', 'filters', 'logfilter', 'meeting']);
    set({ storeOpen: false, ...storeLeft() });
  }

  /**
   * 画面を閉じた（「‹」・戻る・人格の切り替え）ときに片付けるもの。打ちかけのバックアップ先と断られた理由は捨てる（次に開いたときは、つなぎ先か初めの値から）。
   * ON/OFF を替えている間は残す（終わって断られたら、次に開いたときに打ったバックアップ先と理由を出す）。
   */
  function storeLeft() {
    return state.storeBusy ? {} : { storeDraft: null, storeFail: '' };
  }

  /**
   * 設定のバックアップ先と送った様子を読む。置けたら 'ok'、読めなければ 'failed'、後から始まった読み込みに追い越されたら（何も置かずに）'stale' を返す。
   * 一番新しい読み込みは lastLoad に持つ（追い越されたら、それが終わるのを待てる。settle）。
   */
  const startLoad = latestOnly();
  let lastLoad = Promise.resolve('failed');
  function loadCanon() {
    lastLoad = readCanon();
    return lastLoad;
  }
  async function readCanon() {
    if (!ctx.port) return 'failed';
    const current = startLoad();
    set({ canonErr: '' });
    try {
      const p = (await ctx.port.call('get_backup', {})).payload || {};
      if (!current()) return 'stale';
      set({ canon: { dir: p.dir ?? null, remote: p.remote ?? null, sync: p.sync ?? null, account: p.account ?? null, visibility: p.visibility ?? null, push: p.push ?? null }, canonReady: true });
      return 'ok';
    } catch (error) {
      if (!current()) return 'stale';
      set({ canonErr: denCode(error) === 'unavailable' ? 'この den は設定を git に置いていないので、GitHub にバックアップできません' : settingsFail(error, '読み込み') });
      return 'failed';
    }
  }

  /* ---------- ON/OFF ---------- */
  /**
   * GitHub にバックアップする（ON）。バックアップ先が今のつなぎ先でなければ connect_backup でつなぎ（なければ非公開で作る。止めていれば付け替える）、
   * 止めていれば set_backup_sync で再開する（どちらも den がすぐ送る）。断られたら（履歴が別、gh がないなど）スイッチを OFF に戻し、バックアップ先の下に理由を出す。
   */
  async function turnOn() {
    const c = canon();
    if (!ctx.port || !c || !state.canonReady || state.storeBusy || syncing(c)) return;
    const draft = draftOf(c);
    // 今のつなぎ先（GitHub でないものも）なら、つなぎ直さずに再開だけを頼む。ほかは GitHub の owner/repo だけを受ける
    const same = sameRemote(c, draft);
    const repo = same ? remoteName(c.remote) : githubRepo(draft);
    if (!repo) return set({ storeFail: 'バックアップ先を owner/repo の形で書いてください' });
    // 打った字は書き換えない（断られたら、打ったまま残す）
    set({ storeBusy: { on: true, repo, connect: !same }, storeFail: '' });
    let connected = null;
    try {
      if (!same) connected = (await ctx.port.call('connect_backup', { repo, visibility: 'private' })).payload || {};
      // つないだ後も止めたまま（den.sync が false）なら、再開する。送っていればつないだときに送っている
      if (c.sync !== true) await ctx.port.call('set_backup_sync', { sync: true });
    } catch (error) {
      failed(settingsFail(error, 'バックアップ'), true);
      return;
    }
    // 替えた分のほか、送った様子と（つなぎ替えたら）公開範囲は、読み直せなければ分からない
    const remote = connected && connected.remote;
    await settle({ sync: true, push: null, ...(remote ? { remote, visibility: connected.visibility ?? null } : {}) });
    if (!state.storeOpen) ctx.toast(`${repo} にバックアップしました`);
  }

  /** GitHub へのバックアップを止める（OFF）。つなぎ先は残す（set_backup_sync）。止めている間だけ、バックアップ先を替えられる。 */
  async function turnOff() {
    const c = canon();
    if (!ctx.port || !c || !state.canonReady || state.storeBusy || !syncing(c)) return;
    set({ storeBusy: { on: false, repo: remoteName(c.remote), connect: false }, storeFail: '' });
    try {
      await ctx.port.call('set_backup_sync', { sync: false });
    } catch (error) {
      failed(settingsFail(error, 'バックアップの切り替え'), false);
      return;
    }
    await settle({ sync: false, push: null });
  }

  /**
   * ON/OFF を替えられなかった。どこまで替わったか（つないだが再開できなかったなど）分からないので、読み直すまでスイッチを押せなくする。
   * underRepo なら理由をバックアップ先の下に出し、ほかは通知にする。画面を閉じていれば知らせる。
   */
  function failed(text, underRepo) {
    set({ storeBusy: null, canonReady: false, ...(underRepo ? { storeFail: text } : {}) });
    if (!underRepo || !state.storeOpen) ctx.toast(text);
    loadCanon();
  }

  /**
   * ON/OFF を替え終えた。読み直しが終わるまで「替えている間」の形のままにし（古い様子でスイッチを前の位置に戻さない）、読み直した様子で出す。
   * 後から始まった読み込み（開き直した、「読み直す」）に追い越されたら、それが終わるまで待つ。
   * 読み直せなければ、替えた分（sync、つないだ先）を今の様子に当て、分からないフィールド（送った様子、つなぎ替えた先の公開範囲）は null にする。
   */
  async function settle(patch) {
    let result = await loadCanon();
    while (result === 'stale') result = await lastLoad;
    const c = canon();
    if (result === 'failed' && c) set({ canon: { ...c, ...patch }, canonReady: true });
    set({ storeBusy: null, storeDraft: null });
  }

  /* ---------- 描画 ---------- */
  /** 1 行。左にアイコンと名前、右に値。 */
  const row = (id, icon, name, value, cls = '') => html`<div class="srow${cls}" id=${id ?? nothing}>
      <span class="sicon" aria-hidden="true">${icon}</span><span class="sname">${name}</span><span class="sval">${value}</span>
    </div>`;

  /** 最後のバックアップの値。{ value, sub, ok }。sub は値の下の小さな字。 */
  function lastSync(push) {
    if (!push) return { value: '読めません' };
    const at = push.pushed_at;
    switch (push.state) {
      case 'pushed': return { value: at ? sinceText(at) : '送れています', ok: true };
      case 'pending': return { value: at ? sinceText(at) : 'まだ送れていません', sub: `送れませんでした。${push.retry_at ? retryText(push.retry_at) : '後で送り直します'}` };
      case 'unsent': return { value: at ? sinceText(at) : 'まだ送っていません', sub: '送る予定あり' };
      // 止めていて送っていない分がある旨は、下の添え書き（「止めていた間の分もまとめて送ります」）で出す
      case 'paused': return { value: at ? sinceText(at) : 'まだ送っていません' };
      case 'no_commits': return { value: 'まだコミットがありません', sub: '次のコミットの後に送ります' };
      default: return { value: '読めません' };
    }
  }

  /**
   * 保存とバックアップの画面。上にヘッダーのバー（「‹」と「保存とバックアップ」、右端に「🛟 サポート」。support.js）、その下に「ローカル」（保存先）と「GitHub」（GitHub にバックアップ・バックアップ先・公開範囲・最後のバックアップ）の段。
   */
  function storeView() {
    // ペインを並べる幅（swide）では、見出しごとの行の束（.scard）を枠で囲む
    return html`<div class="rview sview${state.cols > 1 ? ' swide' : ''}" id="store">
      <div class="rhead" id="storeHead">
        <button type="button" class="iconbtn rback" id="storeBack" data-store-back aria-label="戻る" title="戻る">${LEFT_SVG}</button>
        <h1 class="rtitle">保存とバックアップ</h1>
        ${ctx.supportButton()}
      </div>
      <div class="sbody" id="storeBody">${storeBody()}</div>
    </div>`;
  }

  function storeBody() {
    const c = canon();
    const err = state.canonErr ? html`<div class="rerr" role="alert"><span>${state.canonErr}</span><button type="button" class="btn sm" data-store-retry>読み直す</button></div>` : '';
    if (!c) return err || html`<p class="none rempty">読み込んでいます…</p>`;
    const busy = state.storeBusy;
    const on = busy ? busy.on : syncing(c);
    const editable = !on && !busy;
    const draft = busy ? busy.repo : draftOf(c);
    const fail = state.storeFail;
    const remote = c.remote;
    // 今のつなぎ先と違うバックアップ先を打っているか（OFF の間）
    const other = !!remote && !sameRemote(c, draft);
    const showState = !!remote && !busy;
    const last = showState ? lastSync(c.push) : null;
    const pub = c.visibility === 'public';
    const notes = [];
    if (showState && c.push && c.push.state === 'pending' && c.push.error) notes.push(html`<p class="snote warn" id="storePushErr">${c.push.error}</p>`);
    if (showState && pub) notes.push(html`<p class="snote warn" id="storePublic">このリポジトリは公開になっています。コマンドフィルターやメモリが誰でも読めます。GitHub で非公開に戻してください。</p>`);
    if (editable && !fail) {
      const text = !remote ? 'ON にすると、このリポジトリへ送ります。なければ非公開で作ります。'
        : other ? `ON にすると、バックアップ先を ${githubRepo(draft) ?? (draft.trim() || '…')} に替えて送ります。なければ非公開で作ります。`
        : c.push && c.push.state === 'paused' ? 'ON にすると、このバックアップ先へ送ります。止めていた間の分もまとめて送ります。'
        : 'ON にすると、このバックアップ先へ送ります。';
      notes.push(html`<p class="snote" id="storeHint">${text}</p>`);
    }
    // 断られた理由と回るアイコンは、バックアップ先の行の下に置く。枠（.scard）の外に出すので、その下の公開範囲と最後のバックアップは別の枠にする
    const between = [
      fail ? html`<p class="snote err" id="storeFail" role="alert">${fail}</p>` : '',
      busy ? html`<p class="snote sbusy" id="storeBusy" role="status"><span class="zspin" aria-hidden="true"></span>${!busy.on ? 'バックアップを止めています' : busy.connect ? `${busy.repo} をつないでいます` : `${busy.repo} に送っています`}</p>` : '',
    ];
    const split = !!(fail || busy);
    const tail = showState ? html`
        ${row('storeVis', pub ? GLOBE_SVG : LOCK_SVG, '公開範囲', c.visibility === 'private' ? '非公開' : pub ? '公開' : '分かりません', pub ? ' public' : c.visibility ? '' : ' unknown')}
        <div class="srow stall" id="storeLast">
          <span class="sicon" aria-hidden="true">${CLOCK_SVG}</span><span class="sname">最後のバックアップ</span>
          <span class="sval"><span class="slast">${last.ok ? html`<span class="sok" aria-label="送れています">${CHECK_SVG}</span>` : ''}${last.value}</span></span>
          ${last.sub ? html`<span class="ssub">${last.sub}</span>` : ''}
        </div>` : '';
    return html`${err}
      <h2 class="ssec" id="storeLocal">ローカル</h2>
      <div class="scard">${row('storeDir', FOLDER_SVG, '保存先', html`<span class="smono">${c.dir ?? '—'}</span>`)}</div>
      <h2 class="ssec" id="storeGitHub">GitHub</h2>
      <div class="scard">
      <div class="srow" id="storeSyncRow">
        <span class="sicon" aria-hidden="true">${SYNC_SVG}</span><span class="sname" id="storeSyncLabel">GitHub にバックアップ</span>
        <span class="sval"><button type="button" class="sswitch" id="storeSync" role="switch" aria-checked="${on}" aria-labelledby="storeSyncLabel" aria-busy=${busy || !state.canonReady ? 'true' : nothing} ?disabled=${!!busy || !state.canonReady} data-store-sync><span class="sknob" aria-hidden="true"></span></button></span>
      </div>
      ${editable
        ? html`<form class="srow sedit${fail ? ' bad' : ''}" id="storeRepoForm" novalidate>
            <span class="sicon" aria-hidden="true">${tagSvg('github')}</span><label class="sname" for="storeRepo">バックアップ先</label>
            <span class="sval"><input id="storeRepo" class="smono" type="text" .value=${live(draft)} placeholder="owner/${DEFAULT_NAME}" autocomplete="off" autocapitalize="off" spellcheck="false" aria-invalid=${fail ? 'true' : nothing} aria-describedby=${fail ? 'storeFail' : nothing}></span>
          </form>`
        : row('storeRepoRow', tagSvg('github'), 'バックアップ先', html`<span class="smono" id="storeRepoText">${draft}</span>`)}
      ${split ? '' : tail}
      </div>
      ${between}
      ${split && tail ? html`<div class="scard">${tail}</div>` : ''}
      ${notes}`;
  }

  /* ---------- 操作の受け口（panel.js の document の受け手から呼ぶ） ---------- */
  /** click。保存とバックアップの画面のものを受けたら true。 */
  function storeClick(e) {
    const t = e.target;
    if (t.closest('[data-store-open]')) { setStore(true); return true; }
    if (!state.storeOpen) return false;
    if (t.closest('[data-store-back]')) { setStore(false); return true; }
    if (t.closest('[data-store-sync]')) { if (syncing(canon())) turnOff(); else turnOn(); return true; }
    if (t.closest('[data-store-retry]')) { loadCanon(); return true; }
    return false;
  }

  /** input。バックアップ先の下書き。打ち直したら、断られた理由を消す。受けたら true。 */
  function storeInput(e) {
    if (e.target.id !== 'storeRepo') return false;
    set({ storeDraft: e.target.value, storeFail: '' });
    return true;
  }

  /** submit。バックアップ先で Enter を押したら ON にする。受けたら true。 */
  function storeSubmit(e) {
    if (e.target.id !== 'storeRepoForm') return false;
    e.preventDefault();
    turnOn();
    return true;
  }

  return { storeView, setStore, storeLeft, storeClick, storeInput, storeSubmit };
}
