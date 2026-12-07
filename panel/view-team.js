// コンソールの、チームの描画。ドロワーの担当の行、担当を増やすフォームとそのシート、マージ権の切り替え。panel/panel.js から分けた。
// 文脈（ctx）を受けて関数を返す。ほかのモジュールの関数（操作）は、使うときに ctx から読む。
import { html, nothing } from 'lit-html';
import { live } from 'lit-html/directives/live.js';
import { MERGE_MODES, mergeOf, mergeRec } from './apply.js';
import {
  $, EMPTY_DRAFT, KEEP_LABEL, NAP_HELD_LABEL, STATE_ACT, STATE_LABEL, afterNextRender, byId, focusSplitName, fullName, gkey, groupName, groupTag, groups, inNamedGroup, isBusy, isOn, label, mainOf, membersOf, multiGroup, named, napHeld, rel, scopedTo, set, shown, state,
} from './common.js';
import { CHECK_SVG, CHEVRON_SVG, CLOSE_SVG, DIARY_SVG, KEY_SVG, MOON_SVG, POWER_SVG } from './icons.js';

/** 「ひと眠り（全員）」の依頼を取っておいている人格の、時刻の左の月のアイコン（字は出さない）。そうでなければ何も出さない。 */
export const napMoon = p => (napHeld(p) ? html`<span class="nmoon" title="${NAP_HELD_LABEL}" aria-hidden="true">${MOON_SVG}</span>` : '');

export function createViewTeam(ctx) {
  /* ---------- 描画: 担当の行 ---------- */
  /** 行の読み上げ名。名前と、状態・自動復帰・グループ・取っておいたひと眠り。 */
  const rowLabel = (p, wait = p.awaiting_reply) => `${fullName(p)}（${[STATE_LABEL[p.state] || '', wait ? '返事待ち' : '', p.caffeinate ? '自動復帰の対象' : '', inNamedGroup(p) ? `グループ ${p.group}` : '', napHeld(p) ? NAP_HELD_LABEL : ''].filter(Boolean).join('、')}）`;
  /** 状態の点と名前。 */
  const dot = p => html`<span class="dot ${p.state}${p.caffeinate ? ' keep' : ''}" title=${p.caffeinate ? KEEP_LABEL : nothing} aria-hidden="true"></span>`;
  const dotName = p => html`${dot(p)}<span class="id">${label(p)}</span>`;

  /**
   * ドロワーの人格の行。名前をその人格のコンソールへのリンクにし、行のどこを押してもその人格へ移る（panel.js の click）。
   * オンライン・オフライン・エラーの行は、左へずらすと右に電源のボタンが出る（ツールと読み上げ名は STATE_ACT）。ずらす仕組みはイシューの行と同じ（view-work.js）。
   * 返事待ち（awaiting_reply）の行は、右端に時刻の代わりに「返事待ち」（--accent）と出す。
   * 開いている行は state.drawerSwipeOpen の人格の id。opts.solo: 全員がオフラインのリポジトリの行（絵文字とリポジトリの名前で、メインだけを出す）。
   * 畳んだ行は時刻を出さず、opts.wait（メインか担当のひとりでも返事待ち）のときだけ右端に「返事待ち」を出す。行き先はメインのまま。
   * opts.support: 連絡係の上に置くサポートの行（点、絵文字と名前。`● 🛟 サポート`）。
   */
  function drawerRow(p, opts = {}) {
    // レポートとインボックスの画面を開いている間は、その行を選んだ形にする（view-report.js・view-inbox.js）
    const here = p.id === scopedTo && !state.reportOpen && !state.inboxOpen;
    const wait = opts.solo ? !!opts.wait : p.awaiting_reply;
    const emojiName = html`<span class="emoji" aria-hidden="true">${p.emoji}</span><span class="id">${p.display_name}</span>`;
    const name = opts.solo ? emojiName : opts.support ? html`${dot(p)}${emojiName}` : dotName(p);
    const row = html`<div class="row ro go st-${p.state}" data-go="${p.id}" aria-current="${here}">
        <span class="nm"><a class="plink" href="${`/p/${encodeURIComponent(p.id)}`}">${name}</a>${groupTag(p)}</span>
        ${wait ? html`<span class="sub await">返事待ち</span>` : opts.solo ? '' : html`<span class="sub">${napMoon(p)}${rel(p.last_active)}</span>`}
      </div>`;
    const a = STATE_ACT[p.state];
    const cls = `wsw dsw${here ? ' cur' : ''}${a && state.drawerSwipeOpen === p.id ? ' open' : ''}`;
    if (!a) return html`<li class="${cls}" aria-label="${rowLabel(p, wait)}"><div class="wslide">${row}</div></li>`;
    return html`<li class="${cls}" data-swipe="${p.id}" aria-label="${rowLabel(p, wait)}">
      <button type="button" class="dpw pw-${p.state}" id="${`pw-${p.id}`}" data-act="${a.act}" data-id="${p.id}" aria-label="${a.power}" title="${a.power}" aria-disabled=${isBusy(p.id) ? 'true' : nothing}>${POWER_SVG}</button>
      <div class="wslide">${row}</div>
    </li>`;
  }

  /**
   * ドロワーの、日記を待っている増やし（daemon.splits の 1 件）の行。押せない。回るアイコンと担当の名前の下に「<引き継ぎ元> の日記を待っています」の 2 行。
   * 引き継ぎ元は一覧にいれば担当名（メインは「メイン」）、いなければ den の返したセッションの名前（from_name）。担当が一覧に出たら、ふつうの行に替わる（view-shell.js の withWaits）。
   */
  function waitRow(w) {
    const src = byId(w.from);
    const from = src ? label(src) : (w.from_name || '引き継ぎ元');
    const sub = `${from} の日記を待っています`;
    return html`<li class="dwait" id="${`wait-${w.id}`}" aria-label="${`${w.name}（${sub}）`}"><div class="row ro wait">
      <span class="nm"><span class="zspin" aria-hidden="true"></span><span class="id">${w.name}</span>${named(w.group) ? html`<span class="gtag" title="${`グループ ${w.group} で動きます`}">${w.group}</span>` : ''}</span>
      <span class="sub">${sub}</span>
    </div></li>`;
  }

  /* ---------- 描画: 担当を増やす ---------- */
  /** ▾ とそのメニューの項目を押せない間か。送っている間（引き継ぎ元によらない）。 */
  const pickBlocked = main => isBusy(main.id);

  /** 引き継ぎ元の名前。メインの絵文字と、担当名（メインは「メイン」）。例: 🦊 デザイン、🦊 メイン。 */
  const fromName = p => `${(mainOf(p.repo) || p).emoji} ${label(p)}`;

  /** 引き継ぎ元のメニューに並べる人格。メインを先頭に、オフラインでない担当、オフラインの担当の順（ドロワーと同じ）。 */
  const fromChoices = main => {
    const workers = membersOf(main.repo).filter(m => m.role);
    return [...membersOf(main.repo).filter(m => !m.role), ...workers.filter(isOn), ...workers.filter(m => !isOn(m))];
  };

  /**
   * 「引き継ぎ元」の行とメニュー。行は名前のフィールドの下に 1 つ置き、右に選んでいる引き継ぎ元（最初は「なし」）と ⌄ を出す。押すとメニューを開く。
   * メニューは「なし（まっさらで始める）」と、区切りの下に「日記を書いてもらう」として、メインと同じリポジトリの人格を状態の点つきで並べる。
   * オフラインの人格には「オンにして頼む」を添える。エラーの人格とセッションのない人格は押せない形にする（ctx.canFrom）。
   */
  function fromPicker(main, from) {
    const open = state.fromOpen;
    const items = fromChoices(main).map(p => {
      const can = ctx.canFrom(p);
      const sub = can && p.state === 'offline' ? html`<span class="fs">オンにして頼む</span>` : '';
      return html`<button type="button" role="menuitemradio" id="${`splitFrom-${p.id}`}" data-from="${p.id}" aria-checked="${from?.id === p.id}" ?disabled=${!can}><span class="ck">${CHECK_SVG}</span><span class="dot ${p.state}" aria-hidden="true"></span><span class="fn">${fromName(p)}</span>${sub}</button>`;
    });
    return html`<div class="fromwrap" id="fromBox">
      <button type="button" class="fromsel" id="splitFrom" data-from-toggle aria-haspopup="menu" aria-expanded="${open}" aria-controls="splitFromMenu" ?disabled=${isBusy(main.id)}>
        <span class="fic" aria-hidden="true">${DIARY_SVG}</span><span class="fl">引き継ぎ元</span><span class="fv">${from ? fromName(from) : 'なし'}</span><span class="fchev" aria-hidden="true">${CHEVRON_SVG}</span>
      </button>
      <div class="dmenu frommenu" id="splitFromMenu" role="menu" aria-label="引き継ぎ元" ?hidden=${!open}>
        <button type="button" role="menuitemradio" id="splitFrom-none" data-from="" aria-checked="${!from}"><span class="ck">${CHECK_SVG}</span><span class="fn">なし</span><span class="fs">まっさらで始める</span></button>
        <div class="pmsep" role="separator"></div>
        <div class="dmenu-h" aria-hidden="true">日記を書いてもらう</div>
        <div class="dmenu-g" role="group" aria-label="日記を書いてもらう">${items}</div>
      </div>
    </div>`;
  }

  /** 担当を増やすフォーム。シートの内容にする（タイトルはシートのタイトル）。 */
  function splitForm(main) {
    const { splitDraft, splitErr } = state;
    const from = ctx.fromOf(main);
    const note = from ? `${fromName(from)} に日記を頼み、その日記を読んで始めます。担当への指示は、起動後にアプリから送ります。` : '担当への指示は、起動後にアプリから送ります。';
    // 入力フィールドの値は state から渡す。live で今の値と比べるので、打っている値（変換中の文字も）を描き直しで書き換えない
    return html`<form class="split" id="splitForm" novalidate>
      <label class="field"><span>担当の名前（20 文字まで）</span>
        <input id="splitName" type="text" placeholder="例: テスト担当" .value=${live(splitDraft.name)} autocomplete="off" maxlength="20" required>
        ${splitErr ? html`<span class="err" role="alert">${splitErr}</span>` : ''}
      </label>
      ${fromPicker(main, from)}
      <p class="none" id="splitNote">${note}</p>
      <div class="row-btns">
        <button type="button" class="btn" data-split-cancel>キャンセル</button>
        ${submitButton(main)}
      </div>
    </form>`;
  }

  /**
   * フォームの「担当を増やす」（送るボタン）。グループが 2 つ以上あれば分割ボタンにし、右端の ▾ でグループのメニューを開く。
   * 左はリポジトリの既定のグループで増やす。メニューでグループを選ぶと、すぐそのグループで増やす（view-shell.js の choosePick）。どちらもフォームの引き継ぎ元で増やす。
   * 送っている間は、▾ とメニューの項目を押せない形にする（pickBlocked）。
   */
  function submitButton(main) {
    const submit = html`<button type="submit" class="btn primary" ?disabled=${isBusy(main.id)}>担当を増やす</button>`;
    if (!multiGroup()) return submit;
    const { pickOpen } = state;
    const off = pickBlocked(main);
    return html`<div class="addsplit">
      ${submit}
      <button type="button" class="btn primary addpick" id="splitPick" data-pick-toggle aria-haspopup="menu" aria-expanded="${pickOpen}" aria-controls="splitPickMenu" aria-label="グループを選んで担当を増やす" ?disabled=${off}><svg viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 4.5l3 3 3-3"/></svg></button>
      <div class="dmenu pickmenu" id="splitPickMenu" role="menu" aria-label="グループ" ?hidden=${!pickOpen}>${groups().map((g, i) => html`<button type="button" role="menuitem" id="splitPick-${i}" data-pick="${gkey(g)}" ?disabled=${off}>${groupName(g)}</button>`)}</div>
    </div>`;
  }

  /* ---------- 描画: マージ権 ---------- */
  /**
   * マージ権の切り替え（鍵のアイコンと「なし｜イシュー｜すべて」）。3 列のイシューの列の見出しと、イシューのドロワーの見出しに置く。
   * prefix はボタンの id の頭（2 か所に置いても id が重ならないように）。「イシュー」で指定が 1 件以上あれば、数を丸いバッジで出す。
   */
  function mergeSeg(p, prefix = 'merge') {
    const m = mergeOf(state.merges, p);
    const locked = ctx.mergeLocked(p.id);
    const sending = !!mergeRec(state.merges, p.id).sending;
    const buttons = MERGE_MODES.map(x => {
      const on = x.key === m.mode;
      const count = on && x.key === 'issues' && m.issues.length ? html`<span class="mcount">${m.issues.length}</span>` : '';
      // 送る間は disabled にせず aria-disabled にする。押しても何もせず、フォーカスはボタンに残る
      return html`<button type="button" id="${prefix}-${x.key}" data-merge-mode="${x.key}" aria-pressed="${on}" aria-disabled=${locked ? 'true' : nothing}>${x.label}${count}</button>`;
    });
    return html`<span class="seg mseg mode-${m.mode}" role="group" aria-label="マージ権" aria-busy=${sending ? 'true' : nothing}><span class="mkey" aria-hidden="true">${KEY_SVG}</span>${buttons}</span>`;
  }

  /**
   * マージ権の 1 つのボタン「⚿ なし ⌄」とメニュー（1 列のイシューのタブの見出しの右端）。押すと、今のマージ権のメニューを開く。
   * メニューの項目は「なし」「イシュー」「すべて」で、選んでいるものにチェックを付ける。
   */
  function mergePick(p) {
    const m = mergeOf(state.merges, p);
    const locked = ctx.mergeLocked(p.id);
    const sending = !!mergeRec(state.merges, p.id).sending;
    const open = state.mergeOpen;
    const mode = (MERGE_MODES.find(x => x.key === m.mode) || MERGE_MODES[0]).label;
    const n = m.mode === 'issues' ? m.issues.length : 0;
    const items = MERGE_MODES.map(x => html`<button type="button" role="menuitemradio" id="mmenu-${x.key}" data-merge-mode="${x.key}" aria-checked="${x.key === m.mode}" aria-disabled=${locked ? 'true' : nothing}><span class="ck">${CHECK_SVG}</span>${x.label}</button>`);
    return html`<div class="bpickwrap" id="mergeBox">
      <button type="button" class="bpick mode-${m.mode}" id="mergePick" data-merge-toggle aria-haspopup="menu" aria-expanded="${open}" aria-controls="mergeMenu" aria-busy=${sending ? 'true' : nothing} aria-label="${`マージ権（${mode}${n ? ` ${n} 件` : ''}）`}">${KEY_SVG}<span class="bpl">${mode}</span>${n ? html`<span class="mcount">${n}</span>` : ''}<span class="bchev">${CHEVRON_SVG}</span></button>
      <div class="dmenu fmenu bmenu-r" id="mergeMenu" role="menu" aria-label="マージ権" ?hidden=${!open}>${items}</div>
    </div>`;
  }

  /**
   * マージ権の注意と失敗の理由。イシューのペインの見出しのすぐ下に出す。「すべて」なら戻る時の注意を、失敗したら理由を出す。どちらもなければ何も出さない。
   */
  function mergeNote(p) {
    const m = mergeOf(state.merges, p);
    const rec = mergeRec(state.merges, p.id);
    const note = m.mode === 'all' ? html`<p class="mnote">オフにしたときとひと眠りしたときに「なし」に戻ります</p>` : '';
    const err = rec.error ? html`<p class="merr" role="alert">${rec.error}</p>` : '';
    return note || err ? html`<div class="mstrip" id="mergeNote">${note}${err}</div>` : '';
  }

  /* ---------- 描画: 担当を増やすシート ---------- */
  /**
   * 担当を増やすシート。画面の下から出し、後ろを暗くする。上にタイトル（「<メインの表示名> に担当を増やす」）と閉じるボタン、その下に担当を増やすフォーム。
   * フォームは人格の一覧が届いてから出す。リポジトリと担当の画面のメンバーの「＋」から開いたときは、そのリポジトリのメイン（state.sheetFor）に増やす。
   */
  function sheetView() {
    const p = state.sheetOpen && (state.sheetFor ? byId(state.sheetFor) : scopedTo && shown(scopedTo));
    if (!p) return nothing;
    const main = mainOf(p.repo) || p;
    const ready = state.phase === 'ready';
    // 一覧が届く前に開いたときは、フォームを描いたら名前のフィールドへフォーカスを移す
    if (ready && nameLater) {
      nameLater = false;
      focusSplitName();
    }
    const body = ready ? splitForm(main) : html`<p class="none">読み込み中…</p>`;
    return html`<div class="sheetback" data-sheet-close></div>
      <section class="sheet" id="splitSheet" role="dialog" aria-modal="true" aria-labelledby="sheetTitle" tabindex="-1">
        <div class="shead"><h2 id="sheetTitle">${`${main.display_name} に担当を増やす`}</h2><button type="button" class="sclose" id="sheetClose" data-sheet-close aria-label="閉じる">${CLOSE_SVG}</button></div>
        ${body}
      </section>`;
  }

  /**
   * シートを開け閉めする。開くと担当の名前のフィールドに、閉じるとヘッダーのバーの名前の横の「⌄」（人格のメニューを開くボタン）にフォーカスを移す。
   * 一覧が届く前に開いたときは、いったんシートにフォーカスし、フォームを描いたら名前のフィールドへ移す（nameLater）。
   * 開くときは人格のメニューを閉じ、開いた回の番号（sheetSeq）を進める（送った後に、同じ回のシートかを見分ける）。
   * 閉じるときは送れない理由を消し、グループと引き継ぎ元のメニューも閉じる。書きかけの名前と引き継ぎ元は残す。
   * main は、リポジトリと担当の画面のメンバーの「＋」から開くときのメインの id（state.sheetFor）。閉じるとフォーカスはその「＋」へ戻す。
   * 書きかけ（名前と引き継ぎ元）は増やす先のメインごとのもの。前に開いたシートとメインが変わったら空にする（別のリポジトリに持ち越さない。state.splitDraftMain）。
   */
  let nameLater = false;
  function setSheet(open, { main = null } = {}) {
    if (open === state.sheetOpen) return;
    nameLater = false;
    const back = state.sheetFor ? 'repoMemberAdd' : 'personaPick';
    if (open) {
      const cur = scopedTo && shown(scopedTo);
      const target = main ?? (cur ? (mainOf(cur.repo) || cur).id : null);
      const fresh = target !== state.splitDraftMain ? { splitDraft: { ...EMPTY_DRAFT }, splitDraftMain: target } : {};
      set({ sheetOpen: true, sheetFor: main, sheetSeq: state.sheetSeq + 1, splitErr: '', pickOpen: false, personaOpen: false, ...fresh });
    } else set({ sheetOpen: false, ...ctx.closedSplit });
    afterNextRender(() => {
      const name = open && $('splitName');
      if (open && !name) nameLater = true;
      const el = open ? name || $('splitSheet') : $(back);
      if (el) el.focus({ preventScroll: true });
    });
  }

  /* ---------- 描画: おいとまの確認 ---------- */
  /**
   * 確認を出せる担当か（オフラインの担当）。人格の画面では表示中の担当だけ、リポジトリと担当の画面ではメンバーのどの担当でもよい。
   * 一覧から外れた、オンになった、ほかの人格へ移ったなどで出せなくなったら null。
   */
  function retirable(id) {
    const p = id && (state.reposOpen ? byId(id) : id === scopedTo && shown(id));
    return p && p.role && p.state === 'offline' ? p : null;
  }

  /** おいとまの確認を出す担当（retirable）。 */
  const retireTarget = () => retirable(state.retireAsk);

  /**
   * おいとまの確認。出し方はリポジトリの追加と同じ（1 列では下からのシートで上につまみ、ペインを並べる幅では真ん中のダイアログ。後ろを暗くする）。
   * 見出し「<担当の名前> をおいとましますか」、一覧から外れて元に戻せないこと、作業中の issue と、その issue のマージ権がメインに移ること、答えを待つ質問を取り下げること。
   * ボタンは「キャンセル」と、赤い「おいとま」。担当を出せなくなったら描かない（render が閉じる）。
   */
  function retireView() {
    const p = retireTarget();
    if (!p) return nothing;
    const dlg = state.cols > 1;
    const main = mainOf(p.repo);
    const to = main ? `メイン（${main.display_name}）` : 'メイン';
    return html`<div class="sheetback" data-retire-close></div>
      <section class="sheet rsheet tsheet${dlg ? ' rdlg' : ''}" id="retireSheet" role="alertdialog" aria-modal="true" aria-labelledby="retireTitle" aria-describedby="retireLead" tabindex="-1">
        ${dlg ? '' : html`<div class="sgrab" aria-hidden="true"></div>`}
        <h2 class="tth" id="retireTitle">${`${fullName(p)} をおいとましますか`}</h2>
        <p class="tlead" id="retireLead">この担当は一覧から削除され、元に戻せません。</p>
        <ul class="tlist">
          <li>${`作業中の issue と、その issue のマージ権は、${to}に移ります`}</li>
          <li>答えを待つ質問は取り下げます</li>
        </ul>
        <div class="rbtns">
          <button type="button" class="btn" id="retireCancel" data-retire-close>キャンセル</button>
          <button type="button" class="btn danger" id="retireGo" data-retire-go ?disabled=${isBusy(p.id)}>おいとま</button>
        </div>
      </section>`;
  }

  /**
   * 確認を閉じたら、メニューを開いたボタンにフォーカスを戻す。人格の画面ではヘッダーのバーの名前の横の「⌄」、
   * リポジトリと担当の画面ではその担当の行の「⋯」（おいとまして行がなければ、メンバーの「＋」）。
   */
  function focusPick(id) {
    afterNextRender(() => {
      const b = state.reposOpen ? $(`member-${id}`) || $('repoMemberAdd') : $('personaPick');
      if (b) b.focus({ preventScroll: true });
    });
  }

  /** 人格のメニュー（リポジトリと担当の画面では、メンバーの行の「⋯」のメニュー）の「おいとま」を押した。メニューを閉じ、確認を出す（確認にフォーカスする）。 */
  function askRetire(id) {
    if (!retirable(id) || isBusy(id)) return;
    set({ retireAsk: id, personaOpen: false, recentOpen: false, modelOpen: false, memberMenu: null });
    afterNextRender(() => { const s = $('retireSheet'); if (s) s.focus({ preventScroll: true }); });
  }

  /** 確認を閉じる（「キャンセル」・後ろの暗い所・Esc）。何も呼ばない。担当を出せなくなって閉じるときは panel.js の render が retireAsk を外すだけで、ここは通らない。 */
  function closeRetire() {
    const id = state.retireAsk;
    if (!id) return;
    set({ retireAsk: null });
    focusPick(id);
  }

  /** 確認の「おいとま」。確認を閉じて retire を呼ぶ（結果は通知に出す。actions.js の personaAct）。 */
  function confirmRetire() {
    const p = retireTarget();
    if (!p || isBusy(p.id)) return;
    set({ retireAsk: null });
    focusPick(p.id);
    ctx.personaAct('retire', p.id);
  }

  return { drawerRow, waitRow, mergeSeg, mergePick, mergeNote, sheetView, setSheet, pickBlocked, retireView, askRetire, closeRetire, confirmRetire };
}
