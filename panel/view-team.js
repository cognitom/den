// コンソールの、チームの描画。担当を増やすフォームとそのシート、マージ権の切り替え。panel/panel.js から分けた。
// 文脈（ctx）を受けて関数を返す。ほかのモジュールの関数（操作）は、使うときに ctx から読む。
import { html, nothing } from 'lit-html';
import { live } from 'lit-html/directives/live.js';
import { MERGE_MODES, mergeOf, mergeRec } from './apply.js';
import {
  $, EMPTY_DRAFT, afterNextRender, byId, focusSplitName, fullName, gkey, groupName, groups, isBusy, isOn, label, mainOf, membersOf, multiGroup, scopedTo, set, state,
} from './common.js';
import { CHECK_SVG, CHEVRON_SVG, CLOSE_SVG, DIARY_SVG, KEY_SVG } from './icons.js';

export function createViewTeam(ctx) {
  /** 日記を待っている増やし（daemon.splits の 1 件）の説明。引き継ぎ元は一覧にいれば担当名（メインは「メイン」）、いなければ den の返したセッションの名前（from_name）。 */
  function waitText(w) {
    const src = byId(w.from);
    return `${src ? label(src) : (w.from_name || '引き継ぎ元')} の日記を待っています`;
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
   * メンバーの列（view-members.js）の見出しの、マージ権の 1 つのボタン「⚿ なし ⌄」とメニュー。件数があれば鍵と件数だけを出す。
   * 押すと、今のマージ権のメニューを開く。項目は「なし」「イシュー」「すべて」で、選んでいるものにチェックを付ける。
   * 列はいくつも並ぶので、メニューと id は開いている列（state.menuOf）にだけ付ける。
   */
  function mergePick(p) {
    const m = mergeOf(state.merges, p);
    const locked = ctx.mergeLocked(p.id);
    const sending = !!mergeRec(state.merges, p.id).sending;
    const open = state.mergeOpen && state.menuOf === p.id;
    const mode = (MERGE_MODES.find(x => x.key === m.mode) || MERGE_MODES[0]).label;
    const n = m.mode === 'issues' ? m.issues.length : 0;
    const items = MERGE_MODES.map(x => html`<button type="button" role="menuitemradio" id="mmenu-${x.key}" data-merge-mode="${x.key}" aria-checked="${x.key === m.mode}" aria-disabled=${locked ? 'true' : nothing}><span class="ck">${CHECK_SVG}</span>${x.label}</button>`);
    return html`<div class="bpickwrap" id=${open ? 'mergeBox' : nothing}>
      <button type="button" class="bpick mode-${m.mode}" id="${`mergePick-${p.id}`}" data-merge-toggle="${p.id}" aria-haspopup="menu" aria-expanded="${open}" aria-controls=${open ? 'mergeMenu' : nothing} aria-busy=${sending ? 'true' : nothing} aria-label="${`マージ権（${mode}${n ? ` ${n} 件` : ''}）`}">${KEY_SVG}${n ? html`<span class="mcount">${n}</span>` : html`<span class="bpl">${mode}</span>`}<span class="bchev">${CHEVRON_SVG}</span></button>
      ${open ? html`<div class="dmenu fmenu bmenu-r" id="mergeMenu" role="menu" aria-label="マージ権">${items}</div>` : ''}
    </div>`;
  }

  /** マージ権の変更に失敗した理由。メンバーの列の見出しのすぐ下に出す。なければ何も出さない。 */
  function mergeNote(p) {
    const { error } = mergeRec(state.merges, p.id);
    return error ? html`<div class="mstrip"><p class="merr" role="alert">${error}</p></div>` : '';
  }

  /* ---------- 描画: 担当を増やすシート ---------- */
  /**
   * 担当を増やすシート。画面の下から出し、後ろを暗くする。上にタイトル（「<メインの表示名> に担当を増やす」）と閉じるボタン、その下に担当を増やすフォーム。
   * フォームは人格の一覧が届いてから出す。
   */
  function sheetView() {
    const p = state.sheetOpen && byId(scopedTo);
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
   * シートを開け閉めする。開くと担当の名前のフィールドに、閉じるとメンバーの画面の「＋」（view-members.js の addButton）にフォーカスを移す。
   * 一覧が届く前に開いたときは、いったんシートにフォーカスし、フォームを描いたら名前のフィールドへ移す（nameLater）。
   * 開くときは人格のメニューを閉じ、開いた回の番号（sheetSeq）を進める（送った後に、同じ回のシートかを見分ける）。
   * 閉じるときは送れない理由を消し、グループと引き継ぎ元のメニューも閉じる。書きかけの名前と引き継ぎ元は残す。
   * 書きかけ（名前と引き継ぎ元）は増やす先のメインごとのもの。前に開いたシートとメインが変わったら空にする（別のリポジトリに持ち越さない。state.splitDraftMain）。
   */
  /** 人格のメニューを開くボタンの id。メンバーの列の人格 id ごとにある（view-shell.js の memberHead）。 */
  const pickId = id => `personaPick-${id}`;
  let nameLater = false;
  function setSheet(open) {
    if (open === state.sheetOpen) return;
    nameLater = false;
    if (open) {
      const target = ctx.shownMain()?.id ?? null;
      const fresh = target !== state.splitDraftMain ? { splitDraft: { ...EMPTY_DRAFT }, splitDraftMain: target } : {};
      set({ sheetOpen: true, sheetSeq: state.sheetSeq + 1, splitErr: '', pickOpen: false, personaOpen: false, ...fresh });
    } else set({ sheetOpen: false, ...ctx.closedSplit });
    afterNextRender(() => {
      const name = open && $('splitName');
      if (open && !name) nameLater = true;
      const el = open ? name || $('splitSheet') : $('memberAdd');
      if (el) el.focus({ preventScroll: true });
    });
  }

  /* ---------- 描画: おいとまの確認 ---------- */
  /** 確認を出せる担当か（オフラインの担当）。一覧から外れた、オンになったなどで出せなくなったら null。 */
  function retirable(id) {
    const p = id && byId(id);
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
   * 確認を閉じたら、メニューを開いたボタンにフォーカスを戻す。メンバーの列ではその列の「⌄」（列がなければメインの列）。
   */
  function focusPick(id) {
    afterNextRender(() => {
      const b = $(pickId(id)) || $(pickId(scopedTo));
      if (b) b.focus({ preventScroll: true });
    });
  }

  /** 人格のメニューの「おいとま」を押した。メニューを閉じ、確認を出す（確認にフォーカスする）。 */
  function askRetire(id) {
    if (!retirable(id) || isBusy(id)) return;
    set({ retireAsk: id, personaOpen: false, recentOpen: false, modelOpen: false });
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

  return { waitText, mergePick, mergeNote, sheetView, setSheet, pickBlocked, retireView, askRetire, closeRetire, confirmRetire };
}
