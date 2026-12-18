// コンソールの会議と共有のメモリの画面（#645）。ドロワーの「⚙ 設定」のメニューの「会議と共有のメモリ」で、本文の代わりに開く（保存とバックアップの画面と同じ形）。panel/panel.js から使う。
// - 会議の段: 頻度（手動・毎日・毎週・毎月）を 4 つに区切ったボタンで選び、前回の日時と結果（足した・戻した・消した数）、次回の目安を出す。
//   頻度が手動のときだけ、次回の行の右に「今すぐ開く」を出す。会議の間は、次回の右に回るアイコンと「開いています」（始まってからの時間）を出し、頻度は押せなくする。
//   段の最後に「メモリの容量」（#985）。− と ＋ で 1 ずつ替える。
// - 共有のメモリの段: 項目をタイトル・要点の 1 行で並べ、行の右端にコアルールの星（#1101。★ がコアルール、☆ がそれ以外。押すと切り替わる）。行を押すとその場で下に開き、種類・元の人格・上げた日と内容を出す。
//   見出しの右端に、項目の MEMORY.md の行の合計の字数と、項目の数を出す（den のルールは数えない）。
// - den のルールの段（#1304）: den の同梱ルール（list_shared_memory の bundled）を、共有のメモリと同じ形の行で並べる。右端は星の代わりに鍵のアイコンで、星はなく書き換えられない。
//   行を押すと、共有のメモリと同じくその場で下に本文を開く。den が同梱ルールを返さなければ、段を出さない。
// 画面はほかの画面と同じカードの盤（地は --ground）に置き、段ごとの行の束を枠のない --card のカードにする。
// den のコンソールのツール（get_meeting・set_meeting_frequency・step_memory_capacity・open_meeting・list_shared_memory・get_shared_memory・set_shared_memory_core。docs/spec/personas.md の「共有のメモリと会議」）をインターフェースで呼ぶ。
// 画面を開くたびに get_meeting と list_shared_memory を読み直す。会議の始まりと終わりはホームのリビジョン（人格の一覧のリビジョン）で通知が届くので、開いている間にリビジョンが変わったら読み直す。
// 文脈（ctx）を受けて関数を返す。インターフェース（port）と通知（toast）と履歴（pushLayer・closeByHand）とほかの画面（setStore・setLogFilter・setDrawer）は、使うときに ctx から読む。
import { html, nothing } from 'lit-html';
import { $, H, MIN, afterNextRender, byId, latestOnly, otherRepoName, set, settingsFail, state } from './common.js';
import { BULLETS_SVG, CHEVRON_SVG, CLOCK_SVG, LEFT_SVG, LOCK_SVG, MINUS_SVG, PLAY_SVG, PLUS_SVG, RELOAD_SVG, RIGHT_SVG, starSvg, tagSvg } from './icons.js';
import { FILTER_LAYERS } from './view-filter.js';

/** 会議と共有のメモリの画面の状態の初めの形。panel.js の store に足す。 */
export const MEETING_STATE = {
  meetingOpen: false, // 会議と共有のメモリの画面を開いているか
  mtData: null, // get_meeting の結果 { frequency, last_at, next_at, running, last_result, memory_capacity }。まだ読んでいなければ null
  mtCap: 0, // − と ＋ で押した、den からまだ返事のない増減の合計
  mtErr: '', // 会議の様子を読めなかった理由
  mtBusy: null, // 頻度を替えている間は { frequency }（替えた先）、会議を開いている間は { open: true }
  smItems: null, // list_shared_memory の items。まだ読んでいなければ null
  smRules: [], // list_shared_memory の bundled（den のルール）。返さない den なら空
  smErr: '', // 共有のメモリの一覧を読めなかった理由
  smOpen: null, // 開いた項目の key（共有のメモリは name、den のルールは「rule:」と name）
  smBusy: null, // コアルールの印を替えている項目の name
};

/** 頻度。den の値と、ボタンの字。 */
export const FREQUENCIES = [['manual', '手動'], ['daily', '毎日'], ['weekly', '毎週'], ['monthly', '毎月']];
/** メモリの容量の上限（den の step_memory_capacity と同じ）。 */
const CAPACITY_MAX = 999;
/** 種類（list_shared_memory の type）の字。知らない種類はそのまま出す。 */
const TYPE_LABEL = { feedback: '指摘', user: '利用者' };
/** den のルールの行の key の頭。同じ名前の共有のメモリの項目と分ける。 */
const RULE_KEY = 'rule:';
/** 画面と、履歴の層の名前（address.js）。 */
export const MEETING_LAYER = 'meeting';

/** 日時の字。「11/20 9:12」（年が違えば年も）。 */
export const dateTime = t => {
  const d = new Date(t);
  const date = `${d.getMonth() + 1}/${d.getDate()}`;
  const clock = `${d.getHours()}:${String(d.getMinutes()).padStart(2, '0')}`;
  return d.getFullYear() === new Date().getFullYear() ? `${date} ${clock}` : `${d.getFullYear()}/${date} ${clock}`;
};
/** 日付の字。「11/20」（年が違えば年も）。 */
export const dateOnly = t => {
  const d = new Date(t);
  const date = `${d.getMonth() + 1}/${d.getDate()}`;
  return d.getFullYear() === new Date().getFullYear() ? date : `${d.getFullYear()}/${date}`;
};
/** 会議が始まってからの時間。「3 分前から」「1 時間 5 分前から」。1 分たたなければ「始まったところ」。 */
export const sinceStart = t => {
  const m = Math.floor((Date.now() - t) / MIN);
  if (m < 1) return '始まったところ';
  if (m < 60) return `${m} 分前から`;
  const h = Math.floor((Date.now() - t) / H);
  return m % 60 ? `${h} 時間 ${m % 60} 分前から` : `${h} 時間前から`;
};

/**
 * メモリの本文の Markdown を、段落と太字（**…**）だけ描く。段落は空の行で分け、段落の中の改行はそのまま折り返す（white-space: pre-line）。
 * ほかの記法（見出し、リスト、リンク）は字のまま出す（コンソールは HTML を差し込まない）。
 */
export function memoryBody(text) {
  const paras = String(text ?? '').replace(/\r\n/g, '\n').trim().split(/\n{2,}/).filter(p => p.trim());
  return paras.map(p => html`<p>${p.split(/(\*\*[^*\n]+\*\*)/).map(s => (/^\*\*[^*\n]+\*\*$/.test(s) ? html`<b>${s.slice(2, -2)}</b>` : s))}</p>`);
}

export function createViewMeeting(ctx) {
  /** 項目の本文（get_shared_memory）。name ごとに { at（updated_at）, text } か { at, error }。読んでいる間は { at, loading: true }。 */
  const bodies = new Map();
  /** 最後に見たホームのリビジョン（den の起動時刻と、人格の一覧のリビジョン）。開いている間にこれが変わったら読み直す。 */
  let seen = null;
  /** 頻度を替えている間・会議を開いている間に、ホームのリビジョンが変わったか（終わったら 1 回読み直す）。 */
  let versionsWaiting = false;

  /* ---------- 開く・閉じる ---------- */
  /**
   * 会議と共有のメモリの画面を開け閉めする。開くと読み直す。record なら履歴も合わせる（開いたら積み、人が閉じたら戻るで外す。address.js）。
   * 重ねたドロワーかほかの設定の画面から開いたときは、その項目を画面の項目に置き換える（戻ると、どれも閉じた形に戻る）。
   */
  function setMeeting(open, { record = true } = {}) {
    // 開いているときに設定のメニューの「会議と共有のメモリ」を押したら、メニューと重ねたドロワーだけを閉じる
    if (open && state.meetingOpen) {
      if (state.drawerOpen) ctx.setDrawer(false, { record });
      if (state.accountOpen) set({ accountOpen: false });
      return;
    }
    if (open === state.meetingOpen) return;
    if (open) {
      if (record) ctx.pushLayer(MEETING_LAYER, { over: state.drawerOpen ? 'drawer' : state.storeOpen ? 'store' : state.filterPage ? FILTER_LAYERS[state.filterPage] : null });
      if (state.drawerOpen) ctx.setDrawer(false, { record: false });
      if (state.storeOpen) ctx.setStore(false, { record: false });
      if (state.filterPage) ctx.setLogFilter(null, { record: false, keep: true });
      ctx.closeRepoSheets();
      // 前に開いたときの様子は、読み直すまで出すだけにする（頻度・スイッチ・「今すぐ開く」は押せない）
      capGen += 1;
      set({ meetingOpen: true, accountOpen: false, mtData: null, mtErr: '', mtCap: 0, smItems: null, smRules: [], smErr: '', smOpen: null });
      bodies.clear();
      // 開くと読み直すので、閉じている間に溜めた読み直しのフラグは外す
      versionsWaiting = false;
      loadAll();
      afterNextRender(() => { const b = $('meetingBack'); if (b) b.focus({ preventScroll: true }); });
      return;
    }
    if (record) ctx.closeByHand([MEETING_LAYER, 'store', 'filter', 'filters', 'logfilter']);
    set({ meetingOpen: false, smOpen: null });
  }

  /** 会議の様子と共有のメモリの一覧を読み直す。 */
  function loadAll() {
    loadMeeting();
    loadList();
  }

  const startMeeting = latestOnly();
  async function loadMeeting() {
    if (!ctx.port) return;
    const current = startMeeting();
    set({ mtErr: '' });
    try {
      const p = (await ctx.port.call('get_meeting', {})).payload || {};
      if (!current()) return;
      set({ mtData: meetingOf(p) });
    } catch (error) {
      if (!current()) return;
      set({ mtErr: denCode(error) === 'unavailable' ? 'この den は会議を持っていません' : settingsFail(error, '読み込み') });
    }
  }

  const startList = latestOnly();
  async function loadList() {
    if (!ctx.port) return;
    const current = startList();
    set({ smErr: '' });
    try {
      const p = (await ctx.port.call('list_shared_memory', {})).payload || {};
      if (!current()) return;
      const named = list => (Array.isArray(list) ? list.filter(i => i && typeof i.name === 'string') : []);
      // 行の開閉と本文は key で持つ。den のルールは「rule:」を付け、同じ名前の共有のメモリの項目と取り違えない
      const items = named(p.items).map(i => ({ ...i, key: i.name }));
      const rules = named(p.bundled).map(r => ({ ...r, key: `${RULE_KEY}${r.name}` }));
      const all = [...items, ...rules];
      // 開いた項目が一覧からなくなったら閉じる。書き換わった項目の本文は読み直す（den のルールは updated_at を持たず、den の版と一緒にしか変わらない）
      for (const [key, b] of bodies) if (!all.some(i => i.key === key && i.updated_at === b.at)) bodies.delete(key);
      set({ smItems: items, smRules: rules, ...(state.smOpen && !all.some(i => i.key === state.smOpen) ? { smOpen: null } : {}) });
      if (state.smOpen) loadBody(itemOf(state.smOpen));
    } catch (error) {
      if (!current()) return;
      set({ smErr: settingsFail(error, '読み込み') });
    }
  }

  /** key の項目（共有のメモリか den のルール）。 */
  const itemOf = key => [...(state.smItems || []), ...state.smRules].find(i => i.key === key);

  /** get_meeting の結果を、知っている形にそろえる。 */
  function meetingOf(p) {
    const num = v => (Number.isFinite(v) ? v : null);
    const r = p.last_result;
    return {
      frequency: FREQUENCIES.some(([k]) => k === p.frequency) ? p.frequency : 'manual',
      last_at: num(p.last_at),
      next_at: num(p.next_at),
      running: p.running && Number.isFinite(p.running.started_at) ? { started_at: p.running.started_at } : null,
      last_result: r && Number.isFinite(r.finished_at) ? { finished_at: r.finished_at, added: r.added ?? 0, restored: r.restored ?? 0, removed: r.removed ?? 0 } : null,
      // 容量を持たない den（前のバージョン）なら null で、容量の行を出さない
      memory_capacity: num(p.memory_capacity),
    };
  }
  /** den の失敗の種類（HTTP サーバーでは、tool_error のボディの error）。 */
  const denCode = error => (error && error.result && typeof error.result.error === 'string' ? error.result.error : error && error.code);

  /** 項目の本文を読む（まだ読んでいないか、書き換わったときだけ）。 */
  async function loadBody(item) {
    if (!ctx.port || !item) return;
    const had = bodies.get(item.key);
    if (had && had.at === item.updated_at && !had.error) return;
    const mine = { at: item.updated_at, loading: true };
    bodies.set(item.key, mine);
    set({});
    let next;
    try {
      const p = (await ctx.port.call('get_shared_memory', { name: item.name })).payload || {};
      next = { at: item.updated_at, text: typeof p.text === 'string' ? p.text : '' };
    } catch (error) {
      next = { at: item.updated_at, error: settingsFail(error, '読み込み') };
    }
    // 読んでいる間に閉じて開き直した（読み直した）ら、後の読み込みに任せる
    if (bodies.get(item.key) !== mine) return;
    bodies.set(item.key, next);
    set({});
  }

  /**
   * ホームのリビジョンが届いた（home.js の onHomeVersions）。会議の始まりと終わりで den は人格の一覧のリビジョンを上げるので、
   * 画面を開いている間に den の起動時刻か人格の一覧のリビジョンが変わったら、会議の様子と一覧を読み直す。
   */
  function meetingVersions(v) {
    const key = `${v.started}/${v.personas}`;
    const changed = seen !== null && seen !== key;
    seen = key;
    if (!changed || !state.meetingOpen) return;
    // 頻度を替えている間・会議を開いている間は読み直さず、終わったら 1 回読み直す（meetingSettled）
    if (state.mtBusy) versionsWaiting = true;
    else loadAll();
  }
  /** 頻度を替え終えた・会議を開き終えた。その間にホームのリビジョンが変わっていたら、1 回読み直す。 */
  function meetingSettled() {
    if (!versionsWaiting) return;
    versionsWaiting = false;
    if (state.meetingOpen) loadAll();
  }

  /* ---------- 操作 ---------- */
  /**
   * 会議の様子を替えるツール tool を呼ぶ（頻度を替える・会議を開く）。busy は替えている間のフラグ、what は断られたときの文。
   * 呼ぶ前と返った後に、走っている get_meeting を古いものにする（替える前の様子で上書きしない）。
   */
  async function changeMeeting(tool, input, busy, failText) {
    set({ mtBusy: busy });
    startMeeting();
    try {
      const p = (await ctx.port.call(tool, input)).payload || {};
      startMeeting();
      set({ mtBusy: null, mtData: meetingOf(p) });
    } catch (error) {
      set({ mtBusy: null });
      ctx.toast(failText(error));
      loadMeeting();
    }
    meetingSettled();
  }

  /** 頻度を替える。替えている間は選んだ先を出し、ほかのボタンを押せない。断られたら知らせ、読み直す。 */
  function setFrequency(frequency) {
    const m = state.mtData;
    if (!ctx.port || !m || m.running || state.mtBusy || m.frequency === frequency) return;
    changeMeeting('set_meeting_frequency', { frequency }, { frequency }, error => settingsFail(error, '頻度の切り替え'));
  }

  /** 会議をすぐ開く（頻度が手動のとき）。開いたら会議の間の形にする。断られたら（会議中、会議を持たない den）知らせ、読み直す。 */
  function openNow() {
    const m = state.mtData;
    if (!ctx.port || !m || m.running || m.frequency !== 'manual' || state.mtBusy) return;
    changeMeeting('open_meeting', {}, { open: true },
      error => (denCode(error) === 'unavailable' ? 'この den では会議を開けません（連絡係かサポートがありません）' : settingsFail(error, '会議の開始')));
  }

  /** step_memory_capacity を順に送る鎖と、その世代（断られたら上げて、積んである残りを捨てる）。 */
  let capChain = Promise.resolve();
  let capGen = 0;
  /**
   * メモリの容量を delta（1 か -1）だけ替える。1 回押すごとに 1 回、増減を den に送る（絶対値で送らないので、den が同じ間に上げた容量を打ち消さない）。
   * 送り終えていない分は mtCap に足しておき、画面の数は den の返した容量にそれを足して出す。返った容量で書き直す。
   * 断られたか、返事に容量がなければ、そこでやめて知らせ、読み直す。
   */
  function stepCapacity(delta) {
    const m = state.mtData;
    if (!ctx.port || !m || m.memory_capacity === null) return;
    const shown = m.memory_capacity + state.mtCap;
    if (shown + delta < 0 || shown + delta > CAPACITY_MAX) return;
    set({ mtCap: state.mtCap + delta });
    const gen = capGen;
    capChain = capChain.then(async () => {
      if (gen !== capGen) return;
      try {
        // 走っている get_meeting を古いものにする（替える前の容量で上書きしない）
        startMeeting();
        const p = (await ctx.port.call('step_memory_capacity', { delta })).payload || {};
        // 送っている間に画面を開き直した（読み直した）ら、数は読み直したものに任せる
        if (gen !== capGen) return;
        if (!Number.isFinite(p.memory_capacity)) throw new Error('den の返事にメモリの容量がありません');
        startMeeting();
        set({ mtCap: state.mtCap - delta, mtData: meetingOf(p) });
      } catch (error) {
        if (gen !== capGen) return;
        capGen += 1;
        set({ mtCap: 0 });
        ctx.toast(settingsFail(error, 'メモリの容量の変更'));
        loadMeeting();
      }
    });
  }

  /** 項目 name をコアルールに入れる・外す（set_shared_memory_core）。替えている間は星を押せない。断られたら知らせ、一覧を読み直す。 */
  async function toggleCore(name) {
    const items = state.smItems;
    const item = items && items.find(i => i.name === name);
    if (!ctx.port || !item || state.smBusy) return;
    const core = !item.core;
    set({ smBusy: name });
    // 走っている list_shared_memory を古いものにする（替える前の印で上書きしない）
    startList();
    try {
      const p = (await ctx.port.call('set_shared_memory_core', { name, core })).payload || {};
      startList();
      const now = typeof p.core === 'boolean' ? p.core : core;
      if (state.smItems) set({ smItems: state.smItems.map(i => (i.name === name ? { ...i, core: now } : i)) });
      set({ smBusy: null });
      ctx.toast(`「${item.title || name}」を${now ? 'コアルールにしました' : 'コアルールから外しました'}`);
    } catch (error) {
      set({ smBusy: null });
      ctx.toast(settingsFail(error, 'コアルールの切り替え'));
      loadList();
    }
  }

  /** 行を押した。開いていれば閉じ、閉じていれば開いて本文を読む。 */
  function toggleOpen(key) {
    if (state.smOpen === key) return set({ smOpen: null });
    set({ smOpen: key });
    loadBody(itemOf(key));
  }

  /* ---------- 描画 ---------- */
  /** 前回の行の値。{ value, sub }。会議の間は、前の会議の結果の日時（今の会議を前回と言わない）。 */
  function lastOf(m) {
    const r = m.last_result;
    const counts = r ? `足した ${r.added}・戻した ${r.restored}・消した ${r.removed}` : null;
    if (m.running) return r ? { value: dateTime(r.finished_at), sub: counts } : { value: '前の結果はありません' };
    if (m.last_at === null) return { value: 'まだ開いていません' };
    // 結果のない会議（時間切れ、den の起動し直しで閉じた）なら、その旨を出す（前の会議の数を今の会議の数と言わない）
    return { value: dateTime(m.last_at), sub: r && r.finished_at >= m.last_at ? counts : '結果は残っていません' };
  }

  /** 次回の行の右。会議の間は回るアイコンと「開いています」、手動なら「今すぐ開く」、ほかは目安の日。 */
  function nextOf(m) {
    if (m.running) {
      return html`<span class="sval mtrun" id="meetingRunning" role="status"><span class="zspin" aria-hidden="true"></span><span>開いています</span><span class="ssub">${sinceStart(m.running.started_at)}</span></span>`;
    }
    const opening = !!(state.mtBusy && state.mtBusy.open);
    if (m.frequency === 'manual') {
      return html`<span class="sval"><button type="button" class="btn mtopen" id="meetingOpenNow" data-meeting-open-now ?disabled=${!!state.mtBusy} aria-busy=${opening ? 'true' : nothing}>${opening ? html`<span class="zspin" aria-hidden="true"></span>` : PLAY_SVG}<span>今すぐ開く</span></button></span>`;
    }
    if (m.next_at === null) return html`<span class="sval">—</span>`;
    return html`<span class="sval" id="meetingNext">${m.next_at <= Date.now() ? 'まもなく' : `${dateOnly(m.next_at)} ごろ`}</span>`;
  }

  function meetingSection() {
    const m = state.mtData;
    const err = state.mtErr ? html`<div class="rerr" role="alert"><span>${state.mtErr}</span><button type="button" class="btn sm" data-meeting-retry>読み直す</button></div>` : '';
    if (!m) return err || html`<p class="none rempty">読み込んでいます…</p>`;
    const busy = state.mtBusy;
    const freq = busy && busy.frequency ? busy.frequency : m.frequency;
    const locked = !!m.running || !!busy;
    const last = lastOf(m);
    return html`${err}
      <div class="scard">
      <div class="srow mtfh" id="meetingFreqRow"><span class="sicon" aria-hidden="true">${tagSvg('talk')}</span><span class="sname" id="meetingFreqLabel">頻度</span></div>
      <div class="mtfreq${m.running ? ' dis' : ''}" id="meetingFreq" role="radiogroup" aria-labelledby="meetingFreqLabel" aria-busy=${busy && busy.frequency ? 'true' : nothing}>
        ${FREQUENCIES.map(([k, label]) => html`<button type="button" role="radio" class="mtseg" aria-checked="${k === freq}" ?disabled=${locked} data-meeting-freq=${k}>${label}</button>`)}
      </div>
      <div class="srow stall" id="meetingLast">
        <span class="sicon" aria-hidden="true">${CLOCK_SVG}</span><span class="sname">前回</span>
        <span class="sval">${last.value}</span>
        ${last.sub ? html`<span class="ssub">${last.sub}</span>` : ''}
      </div>
      <div class="srow" id="meetingNextRow"><span class="sicon" aria-hidden="true">${RELOAD_SVG}</span><span class="sname">次回</span>${nextOf(m)}</div>
      ${capacityRow(m)}
      </div>`;
  }

  /** メモリの容量の行。右に − ・値・＋ の 3 つに区切った枠。容量を持たない den では出さない。 */
  function capacityRow(m) {
    if (m.memory_capacity === null) return '';
    const cap = m.memory_capacity + state.mtCap;
    return html`<div class="srow" id="meetingCapRow">
        <span class="sicon" aria-hidden="true">${BULLETS_SVG}</span><span class="sname" id="meetingCapLabel">メモリの容量</span>
        <span class="sval"><span class="mtcap" id="meetingCap" role="group" aria-labelledby="meetingCapLabel">
          <button type="button" class="mtstep" data-meeting-cap="-1" aria-label="減らす" ?disabled=${cap <= 0}>${MINUS_SVG}</button>
          <output class="mtcapv" id="meetingCapValue" aria-live="polite">${cap}</output>
          <button type="button" class="mtstep" data-meeting-cap="1" aria-label="増やす" ?disabled=${cap >= CAPACITY_MAX}>${PLUS_SVG}</button>
        </span></span>
      </div>`;
  }

  /** 元の人格の字。一覧にいれば「🦊 den/デザイン」、いなければリポジトリの短縮名。 */
  function fromText(from) {
    if (!from) return null;
    const p = from.persona ? byId(from.persona) : null;
    return p ? otherRepoName(p).said : from.repo;
  }

  /** 開いた項目の内容。種類・元の人格・上げた日の 1 行と、本文。 */
  function openView(item) {
    const meta = [item.type ? TYPE_LABEL[item.type] ?? item.type : null, fromText(item.from) && `${fromText(item.from)} から`, Number.isFinite(item.created_at) ? `${dateOnly(item.created_at)} に上げた` : null].filter(Boolean);
    const b = bodies.get(item.key);
    const body = !b || b.loading ? html`<p class="smwait">読み込んでいます…</p>`
      : b.error ? html`<p class="smwait err" role="alert">${b.error}</p>`
      : html`<div class="smmd">${b.text.trim() ? memoryBody(b.text) : html`<p class="smwait">本文はありません</p>`}</div>`;
    return html`<div class="smopen" id=${`smOpen-${item.key}`}>${meta.length ? html`<p class="smmeta">${meta.join(' · ')}</p>` : ''}${body}</div>`;
  }

  /** 1 行。左に開くアイコン、タイトルと要点、右にコアルールの星（★ がコアルール、☆ がそれ以外）。den のルール（rule）は、星の代わりに鍵のアイコン（押せない）。 */
  function itemRow(item, rule = false) {
    const open = state.smOpen === item.key;
    const title = item.title || item.name;
    const core = item.core === true;
    const end = rule
      ? html`<span class="smlock" title="den のルール（書き換えられません）" aria-hidden="true">${LOCK_SVG}</span>`
      : html`<button type="button" class="iconbtn smstar" aria-pressed="${core}" aria-label=${`${title} をコアルールにする`} title=${core ? 'コアルール' : 'コアルールにする'} ?disabled=${!!state.smBusy} aria-busy=${state.smBusy === item.name ? 'true' : nothing} data-sm-core=${item.name}>${starSvg(core)}</button>`;
    return html`<div class="sfrow smrow" data-sm-name=${item.key}>
        <button type="button" class="sfhit" data-sm-row=${item.key} aria-expanded="${open}">
          <span class="sfcv" aria-hidden="true">${open ? CHEVRON_SVG : RIGHT_SVG}</span>
          <span class="sftx"><span class="sft">${title}</span>${item.description ? html`<span class="smd">${item.description}</span>` : ''}</span>
        </button>
        ${end}
      </div>${open ? openView(item) : ''}`;
  }

  function memorySection() {
    const items = state.smItems;
    const err = state.smErr ? html`<div class="rerr" role="alert"><span>${state.smErr}</span><button type="button" class="btn sm" data-sm-retry>読み直す</button></div>` : '';
    const list = !items ? (err ? '' : html`<p class="none rempty">読み込んでいます…</p>`)
      : items.length ? items.map(i => itemRow(i))
      : html`<p class="none rempty" id="smEmpty">まだ共有のメモリはありません。会議で上げると、ここに並びます</p>`;
    // 見出しの右端は、項目の MEMORY.md の行の合計の字数と、項目の数（den のルールは数えない）
    const all = items || [];
    const chars = all.reduce((sum, i) => sum + (Number.isFinite(i.index_chars) ? i.index_chars : 0), 0);
    return html`<h2 class="ssec" id="smSec">共有のメモリ${items ? html`<span class="ssecn" id="smUsage">${chars.toLocaleString('ja-JP')} 字 / ${all.length} 個</span>` : ''}</h2>${err}<div id="smList">${list}</div>`;
  }

  /** den のルールの段。共有のメモリと同じ形の行で、右端は鍵のアイコン。見出しに数は出さない。den が返さなければ出さない。 */
  function rulesSection() {
    const rules = state.smRules;
    if (!state.smItems || !rules.length) return '';
    return html`<h2 class="ssec" id="smRulesSec">den のルール</h2><div id="smRules">${rules.map(r => itemRow(r, true))}</div>`;
  }

  /** 会議と共有のメモリの画面。上にヘッダーのバー（「‹」と「会議と共有のメモリ」）、その下に「会議」「共有のメモリ」「den のルール」の段。 */
  function meetingView() {
    return html`<div class="rview sview mtview sboard" id="meeting">
      <div class="rhead" id="meetingHead">
        <button type="button" class="iconbtn rback" id="meetingBack" data-meeting-back aria-label="戻る" title="戻る">${LEFT_SVG}</button>
        <h1 class="rtitle">会議と共有のメモリ</h1>
      </div>
      <div class="sbody" id="meetingBody">
        <h2 class="ssec" id="meetingSec">会議</h2>
        ${meetingSection()}
        ${memorySection()}
        ${rulesSection()}
      </div>
    </div>`;
  }

  /* ---------- 操作の受け口（panel.js の document の受け手から呼ぶ） ---------- */
  /** click。会議と共有のメモリの画面のものを受けたら true。 */
  function meetingClick(e) {
    const t = e.target;
    if (t.closest('[data-meeting-open]')) { setMeeting(true); return true; }
    if (!state.meetingOpen) return false;
    if (t.closest('[data-meeting-back]')) { setMeeting(false); return true; }
    if (t.closest('[data-meeting-retry]')) { loadMeeting(); return true; }
    if (t.closest('[data-sm-retry]')) { loadList(); return true; }
    if (t.closest('[data-meeting-open-now]')) { openNow(); return true; }
    const f = t.closest('[data-meeting-freq]');
    if (f) { setFrequency(f.dataset.meetingFreq); return true; }
    const c = t.closest('[data-meeting-cap]');
    if (c) { stepCapacity(Number(c.dataset.meetingCap)); return true; }
    const star = t.closest('[data-sm-core]');
    if (star) { toggleCore(star.dataset.smCore); return true; }
    const row = t.closest('[data-sm-row]');
    if (row) { toggleOpen(row.dataset.smRow); return true; }
    return false;
  }

  return { meetingView, setMeeting, meetingClick, meetingVersions };
}
