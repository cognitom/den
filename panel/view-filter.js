// コンソールのコマンドフィルターの画面（#612）。ドロワーの「⚙ 設定」のメニューの「コマンドフィルター」で、本文の代わりに開く（保存とバックアップの画面と同じ形）。panel/panel.js から使う。
// - カスタムフィルター（'custom'）: `~/.config/den/filter.md` を、行番号付きの入力フィールド（textarea）で書き換える。行番号と外れた行の色は、入力フィールドの後ろに同じ字・同じ幅で並べた層に出す（折り返しも同じに揃う）。
//   保存すると den が filter.md をすぐ書き、裏で `den filter build --user` と同じ処理で filter.toml を作り直す（get_custom_filter・save_custom_filter）。
// - 標準フィルター（'std'）: den に付いてくる例の一覧を、読むだけの一覧にする。`##` の節は小見出し、フィルターは `:id` ごとに 1 行、オーバーライド（`####`）は親の行の下に字下げした行。
//   den が読み分けた結果（list_filters）を使い、コンソールは Markdown を読まない。スイッチは command.switch に書く（set_filter_off）。
// - ログフィルター（'log'。#760）: ツールとスキルの記録を出すかを、1 行ずつ切り替える。設定のメニューの「ログフィルター」で開く。
//   den の一覧（list_log_filter）を読み、スイッチは log.switch に書く（set_log_filter）。Bash の行は押すとカスタムフィルターの画面に移る。
// 文脈（ctx）を受けて関数を返す。インターフェース（port）と通知（toast）と履歴（pushLayer・closeByHand）とほかの画面（setRepos・setStore・setDrawer）は、使うときに ctx から読む。
import { html, nothing } from 'lit-html';
import { live } from 'lit-html/directives/live.js';
import { $, H, MIN, afterNextRender, latestOnly, set, settingsFail, state } from './common.js';
import { CHEVRON_SVG, CLOCK_SVG, LEFT_SVG, LOCK_SVG, RIGHT_SVG, SEARCH_SVG } from './icons.js';

/** コマンドフィルターの画面の状態の初めの形。panel.js の store に足す。 */
export const FILTER_STATE = {
  filterPage: null, // 開いている画面。'custom'（カスタムフィルター）か 'std'（標準フィルター）か 'log'（ログフィルター）。閉じていれば null
  lgData: null, // list_log_filter の結果 { tools, learnedAt, learning }
  lgErr: '',
  lgQuery: '', // キーワード
  lgBusy: null, // スイッチを替えている名前
  lfData: null, // get_custom_filter の結果 { text, toml, build }。まだ読んでいなければ null
  lfErr: '', // 読めなかった理由
  lfDraft: null, // 入力フィールドの打ちかけ。null なら保存した内容
  lfSaving: false, // save_custom_filter を呼んでいる間
  lfSaveErr: '', // 保存を断られた理由
  sfData: null, // list_filters の結果 { entries, off }
  sfErr: '',
  sfQuery: '', // キーワード
  sfOpen: null, // 開いた行の鍵
  sfBusy: null, // スイッチを替えている :id
};

/** 作り直しの様子を読み直す間（作り直している間だけ）。 */
const POLL = 4000;
/** 空の行の高さを保つ字（後ろの層の空の行も、入力フィールドと同じ 1 行の高さにする）。 */
const ZWSP = '​';

/** 画面と、履歴の層の名前（address.js）。 */
export const FILTER_LAYERS = { custom: 'filter', std: 'filters', log: 'logfilter' };

/** ログフィルターの行の、画面に出す名前。MCP のツールはツールの部分（MCP サーバーは小見出しに出す）。 */
export function logName(row) {
  const prefix = row.kind === 'mcp' && row.server ? `mcp__${row.server}__` : '';
  return prefix && row.name.startsWith(prefix) ? row.name.slice(prefix.length) : row.name;
}

/** 名前の順（大文字と小文字を区別しない。同じなら元の字の順）。 */
const byName = (a, b) => {
  const x = a.toLowerCase(), y = b.toLowerCase();
  return x < y ? -1 : x > y ? 1 : a < b ? -1 : a > b ? 1 : 0;
};

/**
 * ログフィルターの一覧（list_log_filter の tools）を、枠（ツール・スキル）と小見出し（Claude Code・MCP サーバー）に分ける。
 * 枠は「ツール」「スキル」の順。ツールの小見出しは「Claude Code」、MCP サーバーの名前の順。行はそれぞれ名前の順。
 */
export function groupLogFilter(tools) {
  const claude = [], servers = new Map(), skills = [];
  for (const row of tools) {
    if (row.kind === 'skill') skills.push(row);
    else if (row.kind === 'mcp') {
      const server = row.server || '';
      if (!servers.has(server)) servers.set(server, []);
      servers.get(server).push(row);
    } else claude.push(row);
  }
  const sorted = rows => rows.sort((a, b) => byName(logName(a), logName(b)));
  const toolGroups = [];
  if (claude.length) toolGroups.push({ name: 'Claude Code', rows: sorted(claude) });
  for (const server of [...servers.keys()].sort(byName)) toolGroups.push({ name: server, rows: sorted(servers.get(server)) });
  const out = [];
  if (toolGroups.length) out.push({ name: 'ツール', groups: toolGroups });
  if (skills.length) out.push({ name: 'スキル', groups: [{ name: null, rows: sorted(skills) }] });
  return out;
}

/** 覚え終えるまでの時間（時間。切り上げ、1 から）。覚え終える時刻が分からなければ null。 */
export function hoursLeft(learnedAt, now = Date.now()) {
  if (typeof learnedAt !== 'number') return null;
  return Math.max(1, Math.ceil((learnedAt - now) / H));
}

/**
 * 標準フィルターの例の一覧（list_filters の entries）を、節・行・オーバーライドの行に分ける。
 * 同じ名前の節は 1 つにまとめる。行は `###` の `:id` ごとで、オーバーライド（`####`）は親の行の下に、その `:id` ごとに 1 行。
 * 同じ `:id` のオーバーライドが 2 つの親の下にあれば、両方に出す（スイッチは :id で連動する）。行の見出しの文は、バリアントのうちで一番短いもの。
 */
export function groupFilters(entries) {
  const sections = [];
  const sectionOf = name => {
    let s = sections.find(x => x.name === name);
    if (!s) sections.push((s = { name, rows: [] }));
    return s;
  };
  const rowOf = (list, id, parent) => {
    let r = list.find(x => x.id === id);
    if (!r) list.push((r = { id, parent, entries: [], exts: [] }));
    return r;
  };
  // オーバーライドの親は、節によらず全体の ### の id から引く（親が別の節にあっても、空の親の行を作らない）
  const bases = new Map();
  for (const e of entries) {
    const s = sectionOf(e.section || '');
    if (e.extends === null || e.extends === undefined) {
      const r = rowOf(s.rows, e.id, null);
      r.entries.push(e);
      bases.set(e.id, r);
    } else rowOf((bases.get(e.extends) ?? rowOf(s.rows, e.extends, null)).exts, e.id, e.extends).entries.push(e);
  }
  const finish = (r, si) => {
    r.key = `${si}/${r.parent ?? ''}/${r.id}`;
    r.title = r.entries.reduce((a, e) => (a === null || e.heading.length < a.length ? e.heading : a), null) ?? `:${r.id}`;
    for (const x of r.exts) finish(x, si);
  };
  sections.forEach((s, si) => s.rows.forEach(r => finish(r, si)));
  return sections;
}

/**
 * キーワードを探す正規表現。大文字と小文字を区別せず（i と u）、元の字のまま探す（小文字にすると長さが変わる字があっても、マークの位置がずれない）。
 * キーワードが空なら null。
 */
export function finder(query) {
  // 「:docker」のように :id のマークを付けて探しても当たるよう、頭の : は外す
  const q = query.trim().replace(/^:+/, '');
  return q ? new RegExp(q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'giu') : null;
}
/** 字が当たるか。 */
const hits = (re, text) => { re.lastIndex = 0; return re.test(text); };

/** 字の中のキーワード（finder の正規表現）にマーク（mark）を付ける。 */
function marked(text, re) {
  if (!re) return text;
  // matchAll は lastIndex から探すので、前に当たりを確かめた位置を戻す
  re.lastIndex = 0;
  const out = [];
  let at = 0;
  for (const m of text.matchAll(re)) {
    if (m.index > at) out.push(text.slice(at, m.index));
    out.push(html`<mark>${m[0]}</mark>`);
    at = m.index + m[0].length;
  }
  out.push(text.slice(at));
  return out;
}

/**
 * 行がキーワード（finder の正規表現）に当たるか。文・:id・コマンドから探す。
 * 行の見出しの文（一番短いもの）でないバリアントで当たったら、その見出しを heading に、コマンドで当たったら、その行（1 行）を line に返す。
 */
function hitOf(row, re) {
  const inTitle = hits(re, row.title);
  const other = inTitle ? undefined : row.entries.find(e => hits(re, e.heading));
  const heading = other ? other.heading : null;
  const inText = inTitle || heading !== null;
  const inId = hits(re, row.id);
  let line = null;
  for (const e of row.entries) {
    for (const c of e.commands) {
      const found = c.command.split('\n').find(l => hits(re, l));
      if (found !== undefined) { line = found.trim(); break; }
    }
    if (line !== null) break;
  }
  return inText || inId || line !== null ? { heading, line } : null;
}

export function createViewFilter(ctx) {
  /* ---------- 開く・閉じる ---------- */
  /** カスタムフィルターを、ログフィルターの Bash の行から、その上に積んで開いたか（「‹」でログフィルターに戻る）。 */
  let customOverLog = false;
  /** ログフィルターの一覧のスクロールの位置（カスタムフィルターへ移る前のもの。戻ったら戻す）。 */
  let logScroll = 0;
  /**
   * コマンドフィルターの画面を開け閉めする。page は 'custom'・'std'・null。開くと読み直す。record なら履歴も合わせる（開いたら積み、人が閉じたら戻るで外す。address.js）。
   * 重ねたドロワー・リポジトリの画面・保存とバックアップの画面から開いたときは、その項目を画面の項目に置き換える。
   * 標準フィルターはカスタムフィルターの画面のリンクから、その上に積んで開く（「‹」でカスタムフィルターに戻る）。
   * ログフィルター（'log'）の Bash の行からは、カスタムフィルターをその上に積んで開く（戻るでログフィルターに戻る）。
   */
  function setLogFilter(page, { record = true, keep = false } = {}) {
    const from = state.filterPage;
    if (page && page === from) {
      if (state.drawerOpen) ctx.setDrawer(false, { record });
      if (state.accountOpen) set({ accountOpen: false });
      return;
    }
    if (page === from) return;
    if (!page) {
      if (record) ctx.closeByHand([FILTER_LAYERS.std, FILTER_LAYERS.custom, FILTER_LAYERS.log, 'repos', 'store', 'meeting']);
      stopPoll();
      customOverLog = false;
      // ほかの設定の画面（リポジトリ・保存とバックアップ）に置き換わったとき（keep）は、打ちかけを残す（戻ったら続きから書ける）
      set({ filterPage: null, ...filterLeft(), ...(keep ? { lfDraft: state.lfDraft } : {}) });
      return;
    }
    // 標準フィルターからカスタムフィルターへは、積んだ標準フィルターの項目を戻るで外す（カスタムフィルターの項目に戻る）
    // ただし、重ねたドロワーから開いたときは、ドロワーの項目を置き換える（閉じたドロワーを履歴に残さない）
    // ログフィルターの上に積んだカスタムフィルターの「‹」は、積んだ項目を戻るで外してログフィルターに戻る
    const overLog = customOverLog;
    // ログフィルターの上に積んだカスタムフィルターから戻ったか（探すフィールドの語と一覧とスクロールを残し、裏で読み直す）
    const back = page === 'log' && from === 'custom' && overLog;
    if (from === 'log') logScroll = $('lgBody') ? $('lgBody').scrollTop : 0;
    if (page === 'log' || (page === 'custom' && from !== 'std')) customOverLog = page === 'custom' && from === 'log';
    if (record && back && !state.drawerOpen) {
      if (!ctx.closeByHand(FILTER_LAYERS.custom)) ctx.pushLayer(FILTER_LAYERS.log, { over: FILTER_LAYERS.custom });
    } else if (record && page === 'log' && (from === 'std' || from === 'custom')) {
      // コマンドフィルター（ログフィルターの上に積んでいないもの）の上でメニューから開いたら、今の項目をログフィルターに置き換える
      ctx.pushLayer(FILTER_LAYERS.log, { over: state.drawerOpen ? 'drawer' : FILTER_LAYERS[from] });
    } else if (record && page === 'custom' && from === 'std' && state.drawerOpen) {
      ctx.pushLayer(FILTER_LAYERS.custom, { over: 'drawer' });
    } else if (record && page === 'custom' && from === 'std') {
      if (!ctx.closeByHand(FILTER_LAYERS.std)) ctx.pushLayer(FILTER_LAYERS.custom, { over: FILTER_LAYERS.std });
    } else if (record) {
      const over = state.drawerOpen ? 'drawer' : state.reposOpen ? 'repos' : state.storeOpen ? 'store' : state.meetingOpen ? 'meeting' : null;
      ctx.pushLayer(FILTER_LAYERS[page], { over: from === 'custom' ? null : over });
    }
    if (state.drawerOpen) ctx.setDrawer(false, { record: false });
    if (state.reposOpen) ctx.setRepos(false, { record: false });
    if (state.storeOpen) ctx.setStore(false, { record: false });
    if (state.meetingOpen) ctx.setMeeting(false, { record: false });
    // カスタムフィルターと標準フィルターの行き来では、読んだ内容と打ちかけを残す。閉じた形から開くときは、前に読んだ内容を捨てて読み直し、
    // 読み終えるまで入力フィールドを出さない（古い内容に書いて保存し、新しい filter.md を上書きしないように）。打ちかけは閉じるときに捨てるか残すかを決めている
    // ログフィルターとコマンドフィルターの間を移ったときも、移った先は読み直す
    // ログフィルターから移ったときは、前の打ちかけも捨てる（読み直した新しい filter.md を古い打ちかけで上書きしない）
    const fresh = !from || (from === 'log') !== (page === 'log');
    const reset = !fresh || back ? {} : page === 'log' ? { lgData: null, lgErr: '', lgQuery: '' }
      : { lfData: null, lfErr: '', lfSaveErr: '', sfData: null, sfErr: '', sfQuery: '', sfOpen: null, ...(from === 'log' ? { lfDraft: null } : {}) };
    set({ filterPage: page, accountOpen: false, ...reset });
    if (page === 'custom') loadCustom();
    else if (page === 'std') loadStd();
    else loadLog();
    afterNextRender(() => {
      if (back && $('lgBody')) $('lgBody').scrollTop = logScroll;
      const b = $(page === 'custom' ? 'lfBack' : page === 'std' ? 'sfBack' : 'lgBack');
      if (b) b.focus({ preventScroll: true });
    });
  }

  /** 画面を閉じた（「‹」・戻る・人格の切り替え）ときに捨てるもの。打ちかけ（ほかの設定の画面に置き換わったときは残す）、断られた理由、キーワード、開いた行。 */
  function filterLeft() {
    return { lfDraft: null, lfSaveErr: '', sfQuery: '', sfOpen: null, lgQuery: '' };
  }

  /* ---------- カスタムフィルター ---------- */
  const startCustom = latestOnly();
  let pollTimer = null;
  const stopPoll = () => { clearTimeout(pollTimer); pollTimer = null; };
  /** 受けた filter.md の改行を \n にそろえる（CRLF のままだと、入力フィールドの値と比べて書き換えた扱いのままになる）。 */
  const lf = text => (typeof text === 'string' ? text.replace(/\r\n/g, '\n') : null);
  /** 作り直している間は、間をおいて様子を読み直す（画面を開いている間だけ）。 */
  function schedulePoll() {
    stopPoll();
    const d = state.lfData;
    const onCustom = () => state.filterPage === 'custom' || state.filterPage === 'std';
    if (onCustom() && d && d.build && d.build.state === 'building') pollTimer = setTimeout(() => { pollTimer = null; if (onCustom()) loadCustom(); }, POLL);
  }

  async function loadCustom() {
    if (!ctx.port) return;
    const current = startCustom();
    set({ lfErr: '' });
    try {
      const p = (await ctx.port.call('get_custom_filter', {})).payload || {};
      if (!current()) return;
      set({ lfData: { text: lf(p.text), toml: !!p.toml, build: p.build || { state: 'idle', failures: [] } } });
    } catch (error) {
      if (!current()) return;
      set({ lfErr: settingsFail(error, '読み込み') });
    }
    schedulePoll();
  }

  /** 入力フィールドの今の内容。 */
  const draftOf = d => (state.lfDraft !== null ? state.lfDraft : (d && d.text) ?? '');
  /** 保存した内容から書き換えたか。 */
  const dirty = d => !!d && state.lfDraft !== null && state.lfDraft !== (d.text ?? '');
  /** 起動し直した den が、filter.md を filter.toml より新しいまま作り直していないか（保存し直せば作り直す）。 */
  const stale = d => !!d && !!d.build && d.build.state === 'stale';
  /** filter.md がなく filter.toml だけがあるか（保存を断る）。 */
  const tomlOnly = d => !!d && d.text === null && d.toml;
  const building = d => !!d && !!d.build && d.build.state === 'building';
  /** 外れでなく作り直せずに終わった（claude -p の時間切れなど）か。書き換えなくても保存し直せる。 */
  const unbuilt = d => !!d && !!d.build && d.build.state === 'failed' && !!d.build.error && !(d.build.failures || []).length;
  const canSave = d => (dirty(d) || stale(d) || unbuilt(d)) && !state.lfSaving && !building(d) && !tomlOnly(d);

  async function save() {
    const d = state.lfData;
    if (!ctx.port || !canSave(d)) return;
    const text = draftOf(d);
    set({ lfSaving: true, lfSaveErr: '' });
    try {
      const p = (await ctx.port.call('save_custom_filter', { text })).payload || {};
      // 保存した後も打ち続けていれば、その分は打ちかけに残す
      const left = state.lfDraft !== null && state.lfDraft !== text ? state.lfDraft : null;
      set({ lfData: { text: lf(p.text) ?? text, toml: !!p.toml, build: p.build || { state: 'building', started_at: Date.now(), failures: [] } }, lfDraft: left, lfSaving: false });
      schedulePoll();
    } catch (error) {
      set({ lfSaving: false, lfSaveErr: settingsFail(error, '保存') });
      // カスタムフィルターの画面を離れていれば（閉じた、ログフィルターに戻った）、通知で伝える
      if (state.filterPage !== 'custom') ctx.toast(settingsFail(error, '保存'));
      loadCustom();
    }
  }

  /** 外れた行（例の一覧の行番号）。作り直して外れ、入力フィールドが保存した内容のままのときだけ。 */
  function badLines(d) {
    const bad = new Set();
    // 書き換えたら、外れた例と行がずれるので色を付けない（理由の一覧は残す）
    if (!d || !d.build || d.build.state !== 'failed' || dirty(d)) return bad;
    for (const f of d.build.failures || []) {
      if (!f.line) continue;
      for (let i = 0; i < Math.max(1, f.lines || 1); i++) bad.add(f.line + i);
    }
    return bad;
  }

  /** 入力フィールドで行 n（1 から）へ移る。その行を見える所に出し、行の頭に字を打つ位置を置く。 */
  function goLine(n) {
    const ta = $('lfText');
    if (!ta) return;
    const lines = ta.value.split('\n');
    const at = lines.slice(0, Math.max(0, Math.min(n, lines.length) - 1)).reduce((sum, l) => sum + l.length + 1, 0);
    const row = document.querySelector(`#lfLines [data-line="${n}"]`);
    if (row) row.scrollIntoView({ block: 'center' });
    ta.focus({ preventScroll: true });
    ta.setSelectionRange(at, at);
  }

  /** 作り直している間の文。経った分（切り捨て）と、かかる長さの目安（上限の分は言い切らない）。 */
  function buildingText(b) {
    const m = b.started_at ? Math.floor((Date.now() - b.started_at) / MIN) : 0;
    return `作り直しています（${m < 1 ? '1 分たらず' : `${m} 分`}。数十分かかることがあります）。終わるまでは前のフィルターで検出します`;
  }

  /** 保存の段の上の文。作り直している間・外れ・作り直せなかった・作り直した・filter.toml だけ・保存を断られた。 */
  function barMessage(d) {
    if (state.lfSaveErr) return html`<p class="lfmsg err" id="lfSaveErr" role="alert">${state.lfSaveErr}</p>`;
    if (tomlOnly(d)) return html`<p class="lfmsg err" id="lfTomlOnly" role="alert">filter.md がなく filter.toml だけがあるので、ここでは保存できません（作り直す元のフィルター定義がありません）</p>`;
    if (state.lfSaving) return html`<p class="lfmsg busy" id="lfBusy" role="status"><span class="zspin" aria-hidden="true"></span>保存しています</p>`;
    const b = d.build || {};
    if (b.state === 'building') return html`<p class="lfmsg busy" id="lfBusy" role="status"><span class="zspin" aria-hidden="true"></span>${buildingText(b)}</p>`;
    if (b.state === 'failed') {
      const failures = b.failures || [];
      if (!failures.length) return html`<p class="lfmsg err" id="lfMiss" role="alert">${b.error || '作り直せませんでした'}。前のフィルターのままです。保存すると作り直します</p>`;
      return html`<div class="lfmsg err" id="lfMiss" role="alert">
        <p>検証エラーが ${failures.length} 件あり、前のフィルターのままです。</p>
        <ul class="lfmiss">${failures.map(f => html`<li>${f.line && !dirty(d) ? html`<button type="button" class="lfgo" data-lf-line=${f.line}>${f.line} 行</button>: ` : ''}${f.text}</li>`)}</ul>
      </div>`;
    }
    if (b.state === 'stale') return html`<p class="lfmsg warn" id="lfStale" role="status">filter.md が filter.toml より新しく、まだ作り直していません（作り直しの途中で den が再起動したなど）。保存すると作り直します</p>`;
    if (b.state === 'ok' && !dirty(d)) return html`<p class="lfmsg" id="lfDone" role="status">作り直しました。新しいフィルターで検出します</p>`;
    return '';
  }

  /** カスタムフィルターの画面。上にヘッダーのバー（「‹」と「コマンドフィルター」、右端に「🛟 サポート」）、入力フィールド、下に保存の段（左端に標準フィルターへのリンク、「元に戻す」「保存」）。 */
  function customView() {
    const d = state.lfData;
    const err = state.lfErr ? html`<div class="rerr" role="alert"><span>${state.lfErr}</span><button type="button" class="btn sm" data-lf-retry>読み直す</button></div>` : '';
    let body;
    if (!d) body = err || html`<p class="none rempty">読み込んでいます…</p>`;
    else {
      const text = draftOf(d);
      const bad = badLines(d);
      body = html`${err}<div class="lfbody" id="lfBody"><div class="lfed">
          <div class="lfback" id="lfLines" aria-hidden="true">${text.split('\n').map((t, i) => html`<div class="lfl${bad.has(i + 1) ? ' bad' : ''}" data-line=${i + 1}><span class="lfn">${i + 1}</span><span class="lft">${t || ZWSP}</span></div>`)}</div>
          <textarea id="lfText" class="lfta" .value=${live(text)} aria-label="カスタムフィルター（filter.md）" spellcheck="false" autocomplete="off" autocapitalize="off" autocorrect="off" wrap="soft"></textarea>
        </div></div>`;
    }
    return html`<div class="rview lfview" id="logFilter">
      <div class="rhead" id="lfHead">
        <button type="button" class="iconbtn rback" id="lfBack" data-lf-back aria-label="戻る" title="戻る">${LEFT_SVG}</button>
        <h1 class="rtitle">コマンドフィルター</h1>
        ${ctx.supportButton()}
      </div>
      ${body}
      <div class="lfbar" id="lfBar">
        ${d ? barMessage(d) : ''}
        <div class="lfacts">
          <button type="button" class="lflink" id="lfStd" data-sf-open>標準フィルター</button>
          <button type="button" class="btn" id="lfRevert" data-lf-revert ?disabled=${!dirty(d) || state.lfSaving}>元に戻す</button>
          <button type="button" class="btn primary" id="lfSave" data-lf-save ?disabled=${!canSave(d)} aria-busy=${state.lfSaving || building(d) ? 'true' : nothing}>保存</button>
        </div>
      </div>
    </div>`;
  }

  /* ---------- 標準フィルター ---------- */
  const startStd = latestOnly();
  let grouped = { entries: null, sections: [] };
  const sectionsOf = entries => (grouped.entries === entries ? grouped.sections : (grouped = { entries, sections: groupFilters(entries) }).sections);

  async function loadStd() {
    if (!ctx.port) return;
    const current = startStd();
    set({ sfErr: '' });
    try {
      const p = (await ctx.port.call('list_filters', {})).payload || {};
      if (!current()) return;
      // command.switch を読めなければ、どれが OFF か分からないので、その理由を出してスイッチを押せなくする
      set({ sfData: { entries: Array.isArray(p.entries) ? p.entries : [], off: Array.isArray(p.off) ? p.off : [], offError: typeof p.off_error === 'string' ? p.off_error : null } });
    } catch (error) {
      if (!current()) return;
      set({ sfErr: settingsFail(error, '読み込み') });
    }
  }

  /** 標準フィルター id を OFF・ON にする（command.switch に書き、すぐ効く）。替えている間はそのスイッチを押せない。 */
  async function toggleOff(id) {
    const d = state.sfData;
    if (!ctx.port || !d || state.sfBusy || d.offError) return;
    const off = !d.off.includes(id);
    set({ sfBusy: id });
    try {
      const p = (await ctx.port.call('set_filter_off', { id, off })).payload || {};
      const ids = Array.isArray(p.off_ids) ? p.off_ids : off ? [...d.off, id] : d.off.filter(x => x !== id);
      if (state.sfData) set({ sfData: { ...state.sfData, off: ids } });
    } catch (error) {
      ctx.toast(settingsFail(error, 'フィルターの切り替え'));
      // どこまで替わったか分からないので、OFF の一覧（と読めない理由）を読み直す
      set({ sfBusy: null });
      loadStd();
      return;
    }
    set({ sfBusy: null });
  }

  /** 行を押して開いた内容。バリアントごとの見出しの文、コマンドの例と結果、検出しない例。 */
  function openView(r) {
    const negs = r.entries.flatMap(e => e.negatives || []);
    return html`<div class="sfopen" id=${`sfOpen-${r.id}`}>
      ${r.entries.map(e => html`<p class="sfv">${e.heading}</p>${(e.commands || []).map(c => html`<pre class="sfcmd">${c.command}</pre>${c.output !== null && c.output !== undefined && c.output !== '' ? html`<p class="sfout">${c.output}</p>` : ''}`)}`)}
      ${negs.length ? html`<p class="sfnegh">マッチしない例</p>${negs.map(n => html`<p class="sfneg">${n.reason}</p>${(n.commands || []).map(c => html`<pre class="sfcmd">${c.command}</pre>`)}`)}` : ''}
    </div>`;
  }

  /** 1 行。左に開くアイコン、見出しの文と :id（バリアントが 2 つ以上なら「・バリアント n 通り」）、右に ON/OFF のスイッチ。OFF の行（親が OFF のオーバーライドも）は薄く出す。 */
  function rowView(r, offSet, q, hit, parentOff, near = false) {
    const offSelf = offSet.has(r.id);
    const open = state.sfOpen === r.key;
    const n = r.entries.length;
    // near は、オーバーライドだけが当たったときに添える親の行（薄く出し、件数に数えない）
    return html`<div class="sfrow${r.parent ? ' ext' : ''}${offSelf || parentOff ? ' off' : ''}${near ? ' near' : ''}" data-sf-key=${r.key}>
        <button type="button" class="sfhit" data-sf-row=${r.key} aria-expanded="${open}">
          <span class="sfcv" aria-hidden="true">${open ? CHEVRON_SVG : RIGHT_SVG}</span>
          <span class="sftx"><span class="sft">${marked(r.title, q)}</span><span class="sfid">${marked(`:${r.id}`, q)}${n > 1 ? html`<span class="sfn">・バリアント ${n} 通り</span>` : ''}</span>${hit && hit.heading ? html`<span class="sfsn">${marked(hit.heading, q)}</span>` : ''}${hit && hit.line ? html`<span class="sfsn">${marked(hit.line, q)}</span>` : ''}</span>
        </button>
        <button type="button" class="sswitch sfsw" role="switch" aria-checked="${!offSelf}" aria-label=${`${r.title}（:${r.id}）`} ?disabled=${!!state.sfBusy || !!state.sfData.offError} aria-busy=${state.sfBusy === r.id ? 'true' : nothing} data-sf-switch=${r.id}><span class="sknob" aria-hidden="true"></span></button>
      </div>${open ? openView(r) : ''}`;
  }

  function stdList(d) {
    const q = finder(state.sfQuery);
    const offSet = new Set(d.off);
    const out = [];
    let count = 0;
    for (const s of sectionsOf(d.entries)) {
      const rows = [];
      for (const r of s.rows) {
        const hit = q ? hitOf(r, q) : {};
        const exts = r.exts.map(x => [x, q ? hitOf(x, q) : {}]).filter(([, xhit]) => xhit);
        if (hit) { rows.push(rowView(r, offSet, q, hit, false)); count++; }
        // オーバーライドだけが当たったら、親の行も薄く出す（「↳」だけを並べない）
        else if (exts.length) rows.push(rowView(r, offSet, q, null, false, true));
        for (const [x, xhit] of exts) { rows.push(rowView(x, offSet, q, xhit, offSet.has(r.id))); count++; }
      }
      // 節の行の束は .scard で包む（ペインを並べる幅では枠、1 列では包みがないのと同じ）
      if (rows.length) out.push(html`<h2 class="sfsec">${s.name}</h2><div class="scard">${rows}</div>`);
    }
    return { rows: out, count, q };
  }

  /** 標準フィルターの画面。上にヘッダーのバー（「‹」と「標準フィルター」）、キーワードのフィールド、一覧、下に「書き換えはできず、:id ごとに ON・OFF だけ」。 */
  function stdView() {
    const d = state.sfData;
    const err = state.sfErr ? html`<div class="rerr" role="alert"><span>${state.sfErr}</span><button type="button" class="btn sm" data-sf-retry>読み直す</button></div>` : '';
    const list = d ? stdList(d) : null;
    // ペインを並べる幅（swide）では、探すフィールドと節ごとの行の束（.scard）を枠で囲む
    return html`<div class="rview sfview${state.cols > 1 ? ' swide' : ''}" id="stdFilter">
      <div class="rhead" id="sfHead">
        <button type="button" class="iconbtn rback" id="sfBack" data-sf-back aria-label="戻る" title="戻る">${LEFT_SVG}</button>
        <h1 class="rtitle">標準フィルター</h1>
      </div>
      <label class="sffind" id="sfFind">${SEARCH_SVG}<input id="sfQuery" type="text" enterkeyhint="search" .value=${live(state.sfQuery)} placeholder="キーワードで探す" aria-label="キーワードで探す" autocomplete="off" autocapitalize="off" spellcheck="false">${list && list.q ? html`<span class="sfcnt" id="sfCount">${list.count} 件</span>` : ''}</label>
      <div class="sfbody" id="sfBody">${err}${d && d.offError ? html`<p class="sfofferr" id="sfOffErr" role="alert">command.switch を読めないので、どれが OFF か分からず、切り替えられません（${d.offError}）</p>` : ''}${!d ?(err ? '' : html`<p class="none rempty">読み込んでいます…</p>`) : list.rows.length ? list.rows : html`<p class="none rempty">当たるフィルターはありません</p>`}</div>
      <p class="sfro" id="sfRo">${LOCK_SVG}den に入っているルール。書き換えはできず、:id ごとに ON・OFF だけ</p>
    </div>`;
  }

  /* ---------- ログフィルター ---------- */
  const startLog = latestOnly();
  let logGrouped = { tools: null, sections: [] };
  const logSectionsOf = tools => (logGrouped.tools === tools ? logGrouped.sections : (logGrouped = { tools, sections: groupLogFilter([...tools]) }).sections);

  async function loadLog() {
    if (!ctx.port) return;
    const current = startLog();
    set({ lgErr: '' });
    try {
      const p = (await ctx.port.call('list_log_filter', {})).payload || {};
      if (!current()) return;
      const tools = (Array.isArray(p.tools) ? p.tools : []).filter(r => r && typeof r.name === 'string');
      set({ lgData: { tools, learnedAt: typeof p.learned_at === 'number' ? p.learned_at : null, learning: p.learning === true } });
    } catch (error) {
      if (!current()) return;
      set({ lgErr: settingsFail(error, '読み込み') });
    }
  }

  /** 名前 name を on・off・既定（'default'）にする（log.switch に書き、すぐ効く）。替えている間はすべてのスイッチを押せない。 */
  async function setLog(name, choice) {
    const d = state.lgData;
    if (!ctx.port || !d || state.lgBusy) return;
    set({ lgBusy: name });
    try {
      const p = (await ctx.port.call('set_log_filter', { name, choice })).payload || {};
      const next = p.choice === 'on' || p.choice === 'off' ? p.choice : choice === 'default' ? null : choice;
      const now = state.lgData;
      if (now) {
        const tools = now.tools.map(r => (r.name === name ? { ...r, choice: next, shown: (next ?? r.default) === 'on' } : r));
        set({ lgData: { ...now, tools } });
      }
    } catch (error) {
      ctx.toast(settingsFail(error, 'ログフィルターの切り替え'));
      // どこまで替わったか分からないので、読み直す
      set({ lgBusy: null });
      loadLog();
      return;
    }
    set({ lgBusy: null });
  }

  /** 行の 2 行目に出す記録の文の例。Bash は「コマンドフィルターで決める」、名前だけのものは出さない（空）。 */
  const exampleOf = r => (r.name === 'Bash' ? 'コマンドフィルターで決める' : r.example && r.example !== r.name ? r.example : '');
  /** 行がキーワード（finder の正規表現）に当たるか。行に出ている字（出す名前と出している文の例）だけから探す。 */
  const logHit = (row, re) => hits(re, logName(row)) || (!!exampleOf(row) && hits(re, exampleOf(row)));

  /**
   * 1 行。1 行目に名前（等幅）、2 行目に記録の文の例（名前しか出ないツールは省く）、右端にスイッチ。OFF の行は名前と例を薄く出す。
   * 既定と違う行は、2 行目の後ろに「既定に戻す」（OFF の行でも薄くしない）。
   * Bash はスイッチの代わりに「›」で、押すとコマンドフィルターの画面に移る。SendMessage は ON のまま押せないスイッチ。
   */
  function logRowView(r, q) {
    const name = logName(r);
    if (r.name === 'Bash') {
      return html`<button type="button" class="sfrow lgrow lgcmd" data-lg-cmd data-lg-name=${r.name}>
        <span class="lgtx"><span class="lgname">${marked(name, q)}</span><span class="lgline"><span class="lgex">${marked(exampleOf(r), q)}</span></span></span>
        <span class="lggo" aria-hidden="true">${RIGHT_SVG}</span>
      </button>`;
    }
    const fixed = r.toggleable === false;
    const on = fixed ? true : !!r.shown;
    const custom = !fixed && (r.choice === 'on' || r.choice === 'off') && r.choice !== r.default;
    const example = exampleOf(r);
    const busy = !!state.lgBusy;
    return html`<div class="sfrow lgrow${on ? '' : ' off'}" data-lg-name=${r.name}>
      <span class="lgtx"><span class="lgname">${marked(name, q)}</span>${example || custom ? html`<span class="lgline">${example ? html`<span class="lgex">${marked(example, q)}</span>` : ''}${example && custom ? html`<span class="lgdot" aria-hidden="true">·</span>` : ''}${custom ? html`<button type="button" class="lgreset" data-lg-reset=${r.name} ?disabled=${busy} aria-label=${`${name} を既定に戻す`}>既定に戻す</button>` : ''}</span>` : ''}</span>
      <button type="button" class="sswitch sfsw${fixed ? ' lgfixed' : ''}" role="switch" aria-checked="${on}" aria-label=${name} ?disabled=${fixed || busy} aria-busy=${state.lgBusy === r.name ? 'true' : nothing} data-lg-switch=${fixed ? nothing : r.name}><span class="sknob" aria-hidden="true"></span></button>
    </div>`;
  }

  function logList(d) {
    const q = finder(state.lgQuery);
    const out = [];
    let count = 0;
    for (const s of logSectionsOf(d.tools)) {
      const parts = [];
      for (const g of s.groups) {
        // 小見出し（Claude Code・MCP サーバー）に当たったら、その下の行をすべて出す
        const inSub = !!q && g.name !== null && hits(q, g.name);
        const rows = q && !inSub ? g.rows.filter(r => logHit(r, q)) : g.rows;
        if (!rows.length) continue;
        count += rows.length;
        if (g.name !== null) parts.push(html`<h3 class="lgsub">${marked(g.name, q)}</h3>`);
        parts.push(rows.map(r => logRowView(r, q)));
      }
      if (parts.length) out.push(html`<h2 class="sfsec">${s.name}</h2><div class="scard">${parts}</div>`);
    }
    return { rows: out, count, q };
  }

  /** 覚えている間の 1 行。時計と「ツールとスキルの学習中…（あと n 時間）」。 */
  function learningView(d) {
    if (!d || !d.learning) return '';
    const n = hoursLeft(d.learnedAt);
    return html`<p class="lglearn" id="lgLearn" role="status">${CLOCK_SVG}<span>ツールとスキルの学習中…${n === null ? '' : `（あと ${n} 時間）`}</span></p>`;
  }

  /** ログフィルターの画面。上にヘッダーのバー（「‹」と「ログフィルター」）、キーワードのフィールド、覚えている間の 1 行、一覧、下に「OFF にしたツール・スキルは、記録に出さない」。 */
  function logView() {
    const d = state.lgData;
    const err = state.lgErr ? html`<div class="rerr" role="alert"><span>${state.lgErr}</span><button type="button" class="btn sm" data-lg-retry>読み直す</button></div>` : '';
    const list = d ? logList(d) : null;
    return html`<div class="rview sfview lgview${state.cols > 1 ? ' swide' : ''}" id="lgFilter">
      <div class="rhead" id="lgHead">
        <button type="button" class="iconbtn rback" id="lgBack" data-lg-back aria-label="戻る" title="戻る">${LEFT_SVG}</button>
        <h1 class="rtitle">ログフィルター</h1>
      </div>
      <label class="sffind" id="lgFind">${SEARCH_SVG}<input id="lgQuery" type="text" enterkeyhint="search" .value=${live(state.lgQuery)} placeholder="キーワードで探す" aria-label="キーワードで探す" autocomplete="off" autocapitalize="off" spellcheck="false">${list && list.q ? html`<span class="sfcnt" id="lgCount">${list.count} 件</span>` : ''}</label>
      ${learningView(d)}
      <div class="sfbody" id="lgBody">${err}${!d ? (err ? '' : html`<p class="none rempty">読み込んでいます…</p>`) : list.rows.length ? list.rows : html`<p class="none rempty">${list.q ? '当たるツール・スキルはありません' : 'まだツール・スキルを使っていません'}</p>`}</div>
      <p class="sfro" id="lgRo">OFF にしたツール・スキルは、記録に出さない</p>
    </div>`;
  }

  /** 開いているコマンドフィルター・ログフィルターの画面。 */
  function filterView() {
    return state.filterPage === 'log' ? logView() : state.filterPage === 'std' ? stdView() : customView();
  }

  /* ---------- 操作の受け口（panel.js の document の受け手から呼ぶ） ---------- */
  /** click。コマンドフィルターの画面のものを受けたら true。 */
  function filterClick(e) {
    const t = e.target;
    if (t.closest('[data-filter-open]')) { setLogFilter('custom'); return true; }
    if (t.closest('[data-logfilter-open]')) { setLogFilter('log'); return true; }
    if (!state.filterPage) return false;
    if (t.closest('[data-lf-back]')) { setLogFilter(customOverLog ? 'log' : null); return true; }
    if (t.closest('[data-lg-back]')) { setLogFilter(null); return true; }
    if (t.closest('[data-lg-cmd]')) { setLogFilter('custom'); return true; }
    if (t.closest('[data-lg-retry]')) { loadLog(); return true; }
    const lgSw = t.closest('[data-lg-switch]');
    if (lgSw) {
      const r = state.lgData && state.lgData.tools.find(x => x.name === lgSw.dataset.lgSwitch);
      if (r) setLog(r.name, r.shown ? 'off' : 'on');
      return true;
    }
    const lgReset = t.closest('[data-lg-reset]');
    if (lgReset) { setLog(lgReset.dataset.lgReset, 'default'); return true; }
    if (t.closest('[data-sf-back]')) { setLogFilter('custom'); return true; }
    if (t.closest('[data-sf-open]')) { setLogFilter('std'); return true; }
    if (t.closest('[data-lf-save]')) { save(); return true; }
    if (t.closest('[data-lf-revert]')) { set({ lfDraft: null, lfSaveErr: '' }); return true; }
    if (t.closest('[data-lf-retry]')) { loadCustom(); return true; }
    if (t.closest('[data-sf-retry]')) { loadStd(); return true; }
    const go = t.closest('[data-lf-line]');
    if (go) { goLine(Number(go.dataset.lfLine)); return true; }
    const sw = t.closest('[data-sf-switch]');
    if (sw) { toggleOff(sw.dataset.sfSwitch); return true; }
    const row = t.closest('[data-sf-row]');
    if (row) { set({ sfOpen: state.sfOpen === row.dataset.sfRow ? null : row.dataset.sfRow }); return true; }
    return false;
  }

  /** input。入力フィールドの打ちかけと、標準フィルターのキーワード。受けたら true。 */
  function filterInput(e) {
    if (e.target.id === 'lfText') { set({ lfDraft: e.target.value, lfSaveErr: '' }); return true; }
    if (e.target.id === 'sfQuery') { set({ sfQuery: e.target.value, sfOpen: null }); return true; }
    if (e.target.id === 'lgQuery') { set({ lgQuery: e.target.value }); return true; }
    return false;
  }

  /** keydown。入力フィールドで Ctrl+S（⌘S）を押したら保存する。受けたら true。 */
  function filterKey(e) {
    if (e.target.id !== 'lfText' || e.isComposing || !(e.ctrlKey || e.metaKey) || (e.key.toLowerCase() !== 's' && e.code !== 'KeyS')) return false;
    e.preventDefault();
    save();
    return true;
  }

  return { filterView, setLogFilter, filterClick, filterInput, filterKey, stopFilterPoll: stopPoll };
}
