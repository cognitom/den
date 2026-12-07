// コンソールのレポートの画面（#1054）。ドロワーの「レポート」の行で、本文の代わりに開く。設定の reports/ の速報と日次のまとめを読む。
// - 一覧は日ごとに、日次のまとめ（日付、「日次」のバッジ、気にすべき点の数、要約の 1 行目）と、その下に速報を範囲だけ小さく並べる。
//   今日の分は「日次のまとめは深夜にできます」と速報だけ。速報を開いて並べるのは今日を含む直近 3 日で、前の日は「速報 n 本 ⌄」とだけ出し、押すと開く。
//   月が替わるところに月の見出し。下へ読み進めたら古い日を読み足す。バーの右の「すべての月 ⌄」で、月を選んで絞り込む。
// - 中身は md を描く。日付と種類はバーに出す（md の一番上の見出しは出さない）。本文は 760px までで左寄せ。
// - ペインを並べる幅では、一覧（360px）の右に中身を並べる（何も選んでいなければ一番新しいものを出す）。1 列では一覧から中身に移り、バーの「‹」で一覧に戻る。
// den のコンソールのツール（list_reports・get_report）をインターフェースで呼ぶ。画面を開くたびに一覧を読み直す。
// 文脈（ctx）を受けて関数を返す。インターフェース（port）と履歴（pushLayer・closeByHand）とほかの画面（setRepos・setStore・setLogFilter・setMeeting・setDrawer）は、使うときに ctx から読む。
import { html, nothing } from 'lit-html';
import { repeat } from 'lit-html/directives/repeat.js';
import { $, afterNextRender, latestOnly, set, settingsFail, state } from './common.js';
import { CALENDAR_SVG, CHECK_SVG, CHEVRON_SVG, DOC_SVG, LEFT_SVG, WARN_SVG } from './icons.js';
import { FILTER_LAYERS } from './view-filter.js';
import { INBOX_LAYER } from './view-inbox.js';

/** レポートの画面の状態の初めの形。panel.js の store に足す。 */
export const REPORT_STATE = {
  reportOpen: false, // レポートの画面を開いているか
  rpList: null, // list_reports の結果 { today, months, days, more }。まだ読んでいなければ null
  rpErr: '', // 一覧を読めなかった理由
  rpOlder: false, // 古い日を読み足している間
  rpOlderErr: false, // 古い日を読み足せなかった（自動の読み足しを止め、やり直しのボタンを出す）
  rpMonth: null, // 絞り込んだ月（YYYY-MM）。すべての月なら null
  rpMonthOpen: false, // 月の絞り込みのメニュー
  rpPick: null, // 選んだレポートのファイル名
  rpShow: {}, // 「速報 n 本 ⌄」を押して開いた日（YYYY-MM-DD → true）
  rpRead: 0, // 中身（get_report）を読み終えた回数。描き直しの合図だけに使う
};
/** 履歴の層の名前（address.js）。画面と、1 列で中身を見せている間。 */
export const REPORT_LAYER = 'report';
export const REPORT_DOC_LAYER = 'reportdoc';
/** レポートの画面の上に重ねられる層（ドロワーと設定の画面）。 */
const OVER_LAYERS = ['drawer', 'repos', 'store', 'filter', 'filters', 'logfilter', 'meeting'];
/** 速報を開いて並べる日の数（今日を含む直近）。 */
const OPEN_DAYS = 3;
/** 一覧で 1 回に読む日の数。 */
const PAGE_DAYS = 20;
/** 一覧の下端からこの距離（px）まで読み進めたら、古い日を読み足す。 */
const NEAR_END = 480;
const WEEK = ['日', '月', '火', '水', '木', '金', '土'];

/** YYYY-MM-DD の日付（手元の 0 時）。 */
const dateOf = day => {
  const [y, m, d] = day.split('-').map(Number);
  return new Date(y, m - 1, d);
};
/** 日付の字「12月3日（水）」。今日と年が違えば年も付ける。 */
function dayLabel(day, today) {
  const d = dateOf(day);
  const year = today && today.slice(0, 4) !== day.slice(0, 4) ? `${d.getFullYear()}年` : '';
  return `${year}${d.getMonth() + 1}月${d.getDate()}日（${WEEK[d.getDay()]}）`;
}
/** 月の字。見出しは「11月」（今日と年が違えば「2025年11月」）、メニューは「2026年11月」。 */
const monthLabel = (month, today) => {
  const [y, m] = month.split('-').map(Number);
  return !today || today.slice(0, 4) !== month.slice(0, 4) ? `${y}年${m}月` : `${m}月`;
};
/** 日 day が、今日 today を含む直近 OPEN_DAYS 日に入るか。 */
const recentDay = (day, today) => !!today && (dateOf(today) - dateOf(day)) / 86400e3 < OPEN_DAYS;

/* ---------- md ---------- */
/** 行の中の印。`コード` と **太字** だけを描き、ほかは字のまま出す（コンソールは HTML を差し込まない）。 */
function inline(text) {
  return text.split(/(`[^`\n]+`|\*\*[^*\n]+\*\*)/).map(s => (/^`[^`\n]+`$/.test(s) ? html`<code>${s.slice(1, -1)}</code>` : /^\*\*[^*\n]+\*\*$/.test(s) ? html`<b>${s.slice(2, -2)}</b>` : s));
}

/**
 * レポートの md を描く。見出し（一番上の # は出さない。## は h2、### 以下は h3）、箇条書き（- * + と 1.。字下げした項目は字下げの段で描く）、
 * 引用（>）、コードブロック（```）、段落を描く。行の中は inline。
 */
export function reportMd(source) {
  const lines = String(source ?? '').replace(/\r\n/g, '\n').split('\n');
  const out = [];
  let para = [], list = null, quote = [], skippedTitle = false;
  const flushPara = () => { if (para.length) out.push(html`<p>${inline(para.join(' '))}</p>`); para = []; };
  const flushList = () => {
    if (list) out.push(list.ordered ? html`<ol>${list.items.map(i => html`<li class=${i.deep ? 'deep' : nothing}>${inline(i.text)}</li>`)}</ol>` : html`<ul>${list.items.map(i => html`<li class=${i.deep ? 'deep' : nothing}>${inline(i.text)}</li>`)}</ul>`);
    list = null;
  };
  const flushQuote = () => { if (quote.length) out.push(html`<blockquote>${inline(quote.join(' '))}</blockquote>`); quote = []; };
  const flush = () => { flushPara(); flushList(); flushQuote(); };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (/^\s*```/.test(line)) {
      flush();
      const code = [];
      for (i++; i < lines.length && !/^\s*```/.test(lines[i]); i++) code.push(lines[i]);
      out.push(html`<pre><code>${code.join('\n')}</code></pre>`);
      continue;
    }
    const h = /^(#{1,6})\s+(.*?)\s*#*\s*$/.exec(line);
    if (h) {
      flush();
      if (h[1].length === 1 && !skippedTitle && !out.length) { skippedTitle = true; continue; }
      out.push(h[1].length <= 2 ? html`<h2>${inline(h[2])}</h2>` : html`<h3>${inline(h[2])}</h3>`);
      continue;
    }
    const item = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/.exec(line);
    if (item) {
      flushPara(); flushQuote();
      const ordered = /\d/.test(item[2]);
      if (!list || (list.ordered !== ordered && !item[1])) { flushList(); list = { ordered, items: [] }; }
      list.items.push({ text: item[3], deep: item[1].length >= 2 });
      continue;
    }
    const q = /^\s*>\s?(.*)$/.exec(line);
    if (q) { flushPara(); flushList(); quote.push(q[1]); continue; }
    if (!line.trim()) { flush(); continue; }
    // 箇条書きの続きの行（字下げした行）は、その項目に続ける
    if (list && /^\s+\S/.test(line) && !para.length) { list.items[list.items.length - 1].text += ` ${line.trim()}`; continue; }
    flushList(); flushQuote();
    para.push(line.trim());
  }
  flush();
  return out;
}

export function createViewReport(ctx) {
  /** 中身（get_report）。name ごとに { text } か { error }。読んでいる間は { loading: true }。 */
  const docs = new Map();
  /** 1 列で中身に移る前の、一覧のスクロールの位置。一覧に戻ったら戻す。 */
  let listScroll = 0;

  /* ---------- 開く・閉じる ---------- */
  /**
   * レポートの画面を開け閉めする。開くと一覧を読み直す。record なら履歴も合わせる（開いたら積み、人が閉じたら戻るで外す。address.js）。
   * 重ねたドロワーか設定の画面から開いたときは、その項目を画面の項目に置き換える。開くと設定の画面は閉じる。
   */
  function setReport(open, { record = true, keepDrawer = false } = {}) {
    if (open && state.reportOpen) {
      // 開いたままその上にドロワーか設定の画面を重ねていたら、それらを閉じてレポートの画面を見せる。
      // 1 列で中身を見ているときは一覧に戻る。履歴は、重ねた項目（と中身の項目）をまとめて戻るで外す
      const toList = state.cols === 1 && !!state.rpPick;
      if (record) ctx.closeByHand([...OVER_LAYERS, ...(toList ? [REPORT_DOC_LAYER] : [])]);
      if (state.drawerOpen) ctx.setDrawer(false, { record: false });
      closeSettings();
      if (toList) backToList({ record: false });
      return;
    }
    if (open === state.reportOpen) return;
    if (open) {
      if (record) ctx.pushLayer(REPORT_LAYER, { over: state.drawerOpen ? 'drawer' : state.reposOpen ? 'repos' : state.storeOpen ? 'store' : state.filterPage ? FILTER_LAYERS[state.filterPage] : state.meetingOpen ? 'meeting' : null });
      // 戻る・進むで着いた項目に合わせるとき（keepDrawer）は、その項目が開いたドロワーを閉じない
      if (state.drawerOpen && !keepDrawer) ctx.setDrawer(false, { record: false });
      closeSettings();
      // インボックスの画面は閉じる（どちらも本文の代わりに開く。view-inbox.js）
      if (state.inboxOpen) ctx.setInbox(false, { record: false });
      docs.clear();
      listScroll = 0;
      set({ reportOpen: true, accountOpen: false, rpList: null, rpErr: '', rpOlder: false, rpOlderErr: false, rpMonthOpen: false, rpPick: null, rpShow: {} });
      loadList();
      return;
    }
    if (record) ctx.closeByHand([REPORT_DOC_LAYER, REPORT_LAYER]);
    set({ reportOpen: false, rpPick: null, rpMonthOpen: false });
  }
  /** 設定の画面を閉じる（履歴は呼んだ側が合わせる）。コマンドフィルターの打ちかけは残す。 */
  function closeSettings() {
    if (state.reposOpen) ctx.setRepos(false, { record: false });
    if (state.storeOpen) ctx.setStore(false, { record: false });
    if (state.filterPage) ctx.setLogFilter(null, { record: false, keep: true });
    if (state.meetingOpen) ctx.setMeeting(false, { record: false });
  }

  /**
   * 戻る・進むで着いた項目 d（history.state.den）に合わせる（address.js の applyEntry）。
   * 画面の層（report・reportdoc）か、その上に重ねた層（under に report がある）なら開き、ほかなら閉じる。1 列で report の項目に着いたら一覧に戻す。
   * インボックスの画面（inbox）と重なっているときは、上にあるほうを開く（view-inbox.js の inboxEntry）。
   */
  function reportEntry(d) {
    const layers = [d.layer, ...(Array.isArray(d.under) ? d.under : [])];
    const top = layers.find(l => l === REPORT_LAYER || l === REPORT_DOC_LAYER || l === INBOX_LAYER);
    const on = top === REPORT_LAYER || top === REPORT_DOC_LAYER;
    if (!on) { if (state.reportOpen) setReport(false, { record: false }); return; }
    if (!state.reportOpen) setReport(true, { record: false, keepDrawer: true });
    if (d.layer === REPORT_LAYER && state.cols === 1 && state.rpPick) backToList({ record: false });
    // 1 列で中身を見せていた項目に着いたら（進むなど）、項目に残した名前のレポートを出し直す
    if (d.layer === REPORT_DOC_LAYER && typeof d.pick === 'string' && state.rpPick !== d.pick) {
      if (state.cols === 1 && !state.rpPick) listScroll = $('rpList') ? $('rpList').scrollTop : listScroll;
      set({ rpPick: d.pick, rpMonthOpen: false });
      loadDoc(d.pick);
    }
    // 名前を残していない中身の項目は、一覧の項目に置き換える
    if (d.layer === REPORT_DOC_LAYER && typeof d.pick !== 'string') {
      const under = (Array.isArray(d.under) ? d.under : []).filter(l => l !== REPORT_LAYER);
      history.replaceState({ den: { ...d, layer: REPORT_LAYER, ...(under.length ? { under } : { under: undefined }) } }, '', location.href);
      if (state.rpPick) backToList({ record: false });
    }
  }

  const startList = latestOnly();
  /** 一覧を読む。older なら、読んだ一番古い日より前を読み足す。 */
  async function loadList({ older = false } = {}) {
    if (!ctx.port) return;
    const had = state.rpList;
    if (older && (!had || !had.more || !had.days.length || state.rpOlder)) return;
    const current = startList();
    const input = { limit: PAGE_DAYS, ...(state.rpMonth ? { month: state.rpMonth } : {}), ...(older ? { before: had.days[had.days.length - 1].day } : {}) };
    set(older ? { rpOlder: true, rpOlderErr: false } : { rpErr: '', rpOlderErr: false });
    try {
      const p = (await ctx.port.call('list_reports', input)).payload || {};
      if (!current()) return;
      const named = list => (Array.isArray(list) ? list.filter(f => f && typeof f.name === 'string') : []);
      const days = Array.isArray(p.days) ? p.days.filter(d => d && typeof d.day === 'string').map(d => ({ day: d.day, daily: d.daily && typeof d.daily.name === 'string' ? d.daily : null, flashes: named(d.flashes), reporters: named(d.reporters) })) : [];
      const list = { today: typeof p.today === 'string' ? p.today : null, months: Array.isArray(p.months) ? p.months : [], more: !!p.more };
      set({ rpOlder: false, rpList: older ? { ...had, ...list, days: [...had.days, ...days] } : { ...list, days } });
      // 一覧が枠を埋めなければ、続けて読み足す
      afterNextRender(fillList);
    } catch (error) {
      if (!current()) return;
      // 読み足せなかったら、自動の読み足しを止めて一覧の下にやり直しのボタンを出す（スクロールのたびに頼み直さない）
      if (older) { set({ rpOlder: false, rpOlderErr: true }); return; }
      set({ rpErr: denCode(error) === 'unavailable' ? 'この den はレポートを持っていません' : settingsFail(error, '読み込み') });
    }
  }
  const denCode = error => (error && error.result && typeof error.result.error === 'string' ? error.result.error : error && error.code);
  /** 一覧の下端が見えていれば、古い日を読み足す。読み足せなかった後は、やり直しのボタンを押すまで読み足さない。 */
  function fillList() {
    const el = $('rpList');
    if (el && state.reportOpen && !state.rpOlderErr && el.scrollHeight - el.scrollTop - el.clientHeight < NEAR_END) loadList({ older: true });
  }
  // 一覧のスクロール。scroll は泡立たないので、捕捉で受ける
  document.addEventListener('scroll', e => { if (e.target && e.target.id === 'rpList') fillList(); }, { passive: true, capture: true });

  /** 中身を読む（まだ読んでいないか、読めなかったときだけ）。 */
  async function loadDoc(name) {
    if (!ctx.port || !name) return;
    const had = docs.get(name);
    if (had && !had.error) return;
    const mine = { loading: true };
    docs.set(name, mine);
    let next;
    try {
      const p = (await ctx.port.call('get_report', { name })).payload || {};
      next = { text: typeof p.text === 'string' ? p.text : '' };
    } catch (error) {
      next = { error: settingsFail(error, '読み込み') };
    }
    if (docs.get(name) !== mine) return;
    docs.set(name, next);
    set({ rpRead: state.rpRead + 1 });
  }

  /** 一覧のレポートを選ぶ。1 列では中身に移り、履歴に積む。 */
  function pick(name) {
    if (state.cols === 1 && !state.rpPick) {
      listScroll = $('rpList') ? $('rpList').scrollTop : 0;
      ctx.pushLayer(REPORT_DOC_LAYER, { pick: name });
    }
    set({ rpPick: name, rpMonthOpen: false });
    loadDoc(name);
    if (state.cols === 1) afterNextRender(() => { const b = $('reportBack'); if (b) b.focus({ preventScroll: true }); });
  }
  /** 1 列で中身から一覧に戻る。中身に移ったときに積んだ項目は、戻るで外す。 */
  function backToList({ record = true } = {}) {
    const name = state.rpPick;
    if (record) ctx.closeByHand(REPORT_DOC_LAYER);
    set({ rpPick: null });
    // 一覧は描き直すので、読んでいた位置に戻してから、開いていた行にフォーカスする
    afterNextRender(() => {
      const el = $('rpList');
      if (el) el.scrollTop = listScroll;
      document.querySelector(`#rpList [data-rp-pick="${CSS.escape(name ?? '')}"]`)?.focus({ preventScroll: true });
    });
  }

  /** 月の絞り込みを選ぶ。month が null ならすべての月。一覧を読み直す。 */
  function chooseMonth(month) {
    set({ rpMonthOpen: false });
    if (month === state.rpMonth) return;
    set({ rpMonth: month, rpList: null, rpShow: {} });
    loadList();
  }

  /* ---------- 描画 ---------- */
  /** 一覧のすべての行（日次のまとめと速報）を、上からの順に。 */
  const allItems = list => list.days.flatMap(d => [...(d.daily ? [d.daily.name] : []), ...dayRows(d).map(r => r.name)]);
  /** `H:MM` を分に。読めなければ 0。 */
  const minutes = t => { const m = /^(\d{1,2}):(\d{2})$/.exec(t ?? ''); return m ? Number(m[1]) * 60 + Number(m[2]) : 0; };
  /** 1 日の速報の行。人格の動きの速報（範囲の始まり）と、カスタムのレポーターの速報（書いた時刻）を、時刻の順に混ぜる（同じ時刻は人格の動きの速報を先に）。 */
  const dayRows = d => [...d.flashes.map(f => ({ ...f, t: minutes(f.start), k: 0 })), ...d.reporters.map(r => ({ ...r, custom: true, t: minutes(r.at), k: 1 }))].sort((a, b) => a.t - b.t || a.k - b.k);
  /** ペインを並べる幅で出す中身。選んでいなければ一番新しい日次のまとめ（なければ一番上の速報）。 */
  function shownPick() {
    const list = state.rpList;
    if (state.rpPick) return state.rpPick;
    if (state.cols === 1 || !list) return null;
    return list.days.find(d => d.daily)?.daily.name ?? allItems(list)[0] ?? null;
  }
  /** 名前のレポートの、日と種類と範囲。一覧になければ null。 */
  function infoOf(name) {
    for (const d of state.rpList ? state.rpList.days : []) {
      if (d.daily && d.daily.name === name) return { day: d.day, daily: true };
      const f = d.flashes.find(x => x.name === name);
      if (f) return { day: d.day, daily: false, flash: f };
      const r = d.reporters.find(x => x.name === name);
      if (r) return { day: d.day, daily: false, custom: r };
    }
    const m = /^(\d{4}-\d{2}-\d{2})-(daily|\d+)\.md$/.exec(name ?? '');
    if (m) return { day: m[1], daily: m[2] === 'daily' };
    // カスタムのレポーターの速報（<日>-<名前>-<時分>.md）
    const c = /^(\d{4}-\d{2}-\d{2})-([a-z][a-z0-9-]*)-(\d{2})(\d{2})\.md$/.exec(name ?? '');
    return c ? { day: c[1], daily: false, custom: { reporter: c[2], at: `${Number(c[3])}:${c[4]}` } } : null;
  }

  /** 気にすべき点の数（右端の警告の三角と数）。0 なら出さない。 */
  const warn = n => (Number.isFinite(n) && n > 0 ? html`<span class="rpwarn" aria-label="${`気にすべき点 ${n}`}">${WARN_SVG}<span aria-hidden="true">${n}</span></span>` : '');
  const range = f => `${f.start ?? ''}〜${f.end ?? ''}`;

  /** 速報の 1 行。カスタムのレポーターの速報は、「速報」の代わりにレポーターの名前と、範囲の代わりに書いた時刻。 */
  function flashRow(f, cur) {
    return html`<li><button type="button" class="rpflash${f.custom ? ' rpcustom' : ''}" data-rp-pick=${f.name} aria-current=${cur === f.name ? 'true' : 'false'}>
      <span class="rpfk">${f.custom ? f.reporter : '速報'}</span><span class="rpfr">${f.custom ? f.at : range(f)}</span>${warn(f.concerns)}
    </button></li>`;
  }

  /** 1 日。日次のまとめの行（なければ日付と添え書き）と、速報。 */
  function dayBlock(d, list, cur) {
    const today = d.day === list.today;
    const label = dayLabel(d.day, list.today);
    const head = d.daily
      ? html`<button type="button" class="rpdaily" data-rp-pick=${d.daily.name} aria-current=${cur === d.daily.name ? 'true' : 'false'}>
          <span class="rpdl"><span class="rpdate">${label}</span><span class="rpbadge">日次</span>${warn(d.daily.concerns)}</span>
          ${d.daily.summary ? html`<span class="rpsum">${d.daily.summary}</span>` : ''}
        </button>`
      : html`<div class="rpdaily ro"><span class="rpdl"><span class="rpdate">${label}</span></span>${today ? html`<span class="rpsum">日次のまとめは深夜にできます</span>` : ''}</div>`;
    const open = recentDay(d.day, list.today) || !!state.rpShow[d.day];
    const rows = dayRows(d);
    const n = rows.length;
    const flashes = !n ? ''
      : open ? html`<ul class="rpflashes">${rows.map(f => flashRow(f, cur))}</ul>`
      : html`<button type="button" class="rpmore" data-rp-show=${d.day} aria-expanded="false">速報 ${n} 本${CHEVRON_SVG}</button>`;
    return html`<section class="rpday${today ? ' today' : ''}" aria-label=${label}>${head}${flashes}</section>`;
  }

  /** 一覧。月が替わるところに月の見出し（すべての月を出しているときだけ）。 */
  function listBlock(cur) {
    const list = state.rpList;
    const err = state.rpErr ? html`<div class="rerr" role="alert"><span>${state.rpErr}</span><button type="button" class="btn sm" data-rp-retry>読み直す</button></div>` : '';
    if (!list) return err || html`<p class="none rempty">読み込んでいます…</p>`;
    if (!list.days.length) return html`<p class="none rempty" id="rpEmpty">${state.rpMonth ? `${monthLabel(state.rpMonth, null)}のレポートはありません` : 'まだレポートはありません。den が人格の動きを速報にまとめると、ここに並びます'}</p>`;
    const items = [];
    let month = list.today ? list.today.slice(0, 7) : null;
    for (const d of list.days) {
      const m = d.day.slice(0, 7);
      if (!state.rpMonth && m !== month) items.push({ key: `m:${m}`, month: m });
      month = m;
      items.push({ key: d.day, d });
    }
    return html`${repeat(items, i => i.key, i => (i.month ? html`<h2 class="rpmonth">${monthLabel(i.month, list.today)}</h2>` : dayBlock(i.d, list, cur)))}
      ${state.rpOlder ? html`<p class="none rempty rpolder" role="status">読み込んでいます…</p>`
        : state.rpOlderErr ? html`<div class="rerr rpolder" role="alert"><span>前の日を読み込めませんでした</span><button type="button" class="btn sm" data-rp-older-retry>読み直す</button></div>` : ''}`;
  }

  /** バーの右の月の絞り込み。カレンダーのアイコンと今の選択と「⌄」。メニューは「すべての月」と、md のある月。 */
  function monthPick() {
    const list = state.rpList;
    const label = state.rpMonth ? monthLabel(state.rpMonth, null) : 'すべての月';
    const item = (m, text) => html`<button type="button" role="menuitemradio" data-rp-month=${m ?? ''} aria-checked="${m === state.rpMonth}"><span class="ck">${CHECK_SVG}</span><span>${text}</span></button>`;
    return html`<div class="rppick" id="rpMonthBox">
      <button type="button" class="rpmbtn" id="rpMonthBtn" data-rp-month-toggle aria-haspopup="menu" aria-expanded="${state.rpMonthOpen}" aria-controls="rpMonthMenu" aria-label="${`月で絞り込む（${label}）`}">${CALENDAR_SVG}<span>${label}</span>${CHEVRON_SVG}</button>
      <div class="dmenu rpmenu" id="rpMonthMenu" role="menu" aria-label="月" ?hidden=${!state.rpMonthOpen}>
        ${item(null, 'すべての月')}${(list ? list.months : []).map(m => item(m, monthLabel(m, null)))}
      </div>
    </div>`;
  }

  /** 一覧のバー。ドロワーを並べていなければ「☰」、書類のアイコンと「レポート」、右に月の絞り込み。 */
  function listHead() {
    const menu = ctx.drawerButton();
    return html`<div class="rhead rphead${menu ? '' : ' nomenu'}" id="reportHead">${menu}<h1 class="rtitle rpt"><span class="rpic" aria-hidden="true">${DOC_SVG}</span>レポート</h1><span class="rpgap"></span>${monthPick()}</div>`;
  }

  /** 中身のバー。1 列では「‹」、書類のアイコンと日付、種類のバッジ（速報は範囲も）。 */
  function docHead(name) {
    const info = infoOf(name);
    const back = state.cols === 1 ? html`<button type="button" class="iconbtn rback" id="reportBack" data-rp-back aria-label="一覧に戻る" title="一覧に戻る">${LEFT_SVG}</button>` : '';
    const title = info ? dayLabel(info.day, state.rpList?.today ?? null) : '';
    const kind = !info ? '' : info.daily ? html`<span class="rpbadge">日次</span>`
      : info.custom ? html`<span class="rpbadge">速報</span><span class="rprange">${info.custom.reporter} ${info.custom.at}</span>`
      : html`<span class="rpbadge">速報</span>${info.flash ? html`<span class="rprange">${range(info.flash)}</span>` : ''}`;
    return html`<div class="rhead rpdhead${back ? '' : ' nomenu'}" id="reportDocHead">${back}<h2 class="rtitle rpdt"><span class="rpic" aria-hidden="true">${DOC_SVG}</span><span>${title}</span>${kind}</h2></div>`;
  }

  /** 中身の本文。 */
  function docBody(name) {
    const doc = name ? docs.get(name) : null;
    if (name && !doc) loadDoc(name);
    const body = !name ? html`<p class="none">左の一覧からレポートを選んでください</p>`
      : !doc || doc.loading ? html`<p class="none" role="status">読み込んでいます…</p>`
      : doc.error ? html`<div class="rerr rpderr" role="alert"><span>${doc.error}</span><button type="button" class="btn sm" data-rp-doc-retry=${name}>読み直す</button></div>`
      : html`<article class="rpmd">${reportMd(doc.text)}</article>`;
    return html`<div class="rpdoc" id="rpDoc" tabindex="-1">${body}</div>`;
  }

  /** レポートの画面。ペインを並べる幅では一覧と中身を並べ、1 列では一覧か中身の 1 つ。 */
  function reportView() {
    const cur = shownPick();
    if (state.cols > 1) {
      return html`<div class="rview rpview rpwide" id="report">
        <section class="rplistcol" aria-label="レポートの一覧">${listHead()}<div class="rplist" id="rpList">${listBlock(cur)}</div></section>
        <section class="rpdoccol" aria-label="レポートの中身">${docHead(cur)}${docBody(cur)}</section>
      </div>`;
    }
    if (cur) return html`<div class="rview rpview" id="report">${docHead(cur)}${docBody(cur)}</div>`;
    return html`<div class="rview rpview" id="report">${listHead()}<div class="rplist" id="rpList">${listBlock(null)}</div></div>`;
  }

  /** ドロワーの「ホーム」の下の「レポート」の行。書類のアイコン。バッジは付けない。 */
  function reportRow() {
    const on = state.reportOpen;
    return html`<ul class="members dhome drp" id="dreport"><li class="${on ? 'cur' : ''}" aria-label="レポート"><div class="hrow" data-report-open aria-current="${on}">
      <button type="button" class="plink" id="reportRow"><span class="hic" aria-hidden="true">${DOC_SVG}</span><span class="id">レポート</span></button>
    </div></li></ul>`;
  }

  /* ---------- 操作の受け口（panel.js の document の受け手から呼ぶ） ---------- */
  /** click。レポートの画面のものを受けたら true。 */
  function reportClick(e) {
    const t = e.target;
    if (t.closest('[data-report-open]')) { setReport(true); return true; }
    if (!state.reportOpen) return false;
    if (t.closest('[data-rp-back]')) { backToList(); return true; }
    if (t.closest('[data-rp-retry]')) { loadList(); return true; }
    if (t.closest('[data-rp-older-retry]')) { loadList({ older: true }); return true; }
    const dr = t.closest('[data-rp-doc-retry]');
    if (dr) { docs.delete(dr.dataset.rpDocRetry); loadDoc(dr.dataset.rpDocRetry); set({}); return true; }
    if (t.closest('[data-rp-month-toggle]')) { set({ rpMonthOpen: !state.rpMonthOpen }); return true; }
    const mo = t.closest('[data-rp-month]');
    if (mo) { chooseMonth(mo.dataset.rpMonth || null); return true; }
    const sh = t.closest('[data-rp-show]');
    if (sh) { set({ rpShow: { ...state.rpShow, [sh.dataset.rpShow]: true } }); return true; }
    const pk = t.closest('[data-rp-pick]');
    if (pk) { pick(pk.dataset.rpPick); return true; }
    return false;
  }

  return { reportView, reportRow, setReport, reportEntry, reportClick };
}
