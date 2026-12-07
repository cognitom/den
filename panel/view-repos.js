// コンソールのリポジトリの画面。ドロワーの「⚙ 設定」のメニューの「リポジトリと担当」で、本文の代わりに開く。panel/panel.js から使う。
// den の repos.json の一覧を出し、追加・スキャン・編集・クローンをする。編集の下には、そのリポジトリのメインと担当（メンバー）を並べ、人格の操作と担当を増やすシートを開く。den のコンソールのツール（list_repos・add_repo・preview_scan・edit_repo・clone_repo）をインターフェースで呼ぶ。
// 置き方: 1 列の幅では、追加・スキャン・編集を下から出すシートにする。ペインを並べる幅（2 列・3 列）では、編集を一覧の右のペインに、追加とスキャンを真ん中のダイアログにする。
// 文脈（ctx）を受けて関数を返す。インターフェース（port）と通知（toast）と履歴（pushLayer・closeByHand）と保存とバックアップの画面（setStore）は、使うときに ctx から読む。
import { html, nothing } from 'lit-html';
import { live } from 'lit-html/directives/live.js';
import { repeat } from 'lit-html/directives/repeat.js';
import { $, FULL_NAME, NAP_HELD_LABEL, STATE_ACT, STATE_LABEL, afterNextRender, isBusy, label, latestOnly, mainOf, membersOf, napHeld, normRepo, rel, set, settingsFail, state } from './common.js';
import { FOLDER_SVG, LEFT_SVG, MORE_SVG, PLUS_SVG, RIGHT_SVG, SEARCH_SVG, tagSvg } from './icons.js';
import { FILTER_LAYERS } from './view-filter.js';
import { napMoon } from './view-team.js';

/** リポジトリの画面の状態の初めの形。panel.js の store に足す。 */
export const REPOS_STATE = {
  reposOpen: false, // リポジトリの画面を開いているか
  repoList: null, // list_repos の結果 { repos, groups }。まだ読んでいなければ null
  repoListErr: '', // 一覧を読めなかった理由
  repoSel: null, // 編集している項目の短縮名
  repoDraft: null, // 編集の下書き { emoji, display_name, group, branches }。branches はマージを許すブランチの欄の文（1 行に 1 つ）
  repoSaving: false, repoEditErr: '',
  repoDialog: null, // 開いている追加・スキャン（'add' | 'scan'）
  repoAdd: { repo: '', dir: '', auto: true }, // 追加の下書き。auto の間は、保存先をリポジトリ名から入れる
  repoAddBusy: false, repoAddErr: '',
  repoScanDir: '~/', // 探す場所
  repoScan: null, // preview_scan の結果 { candidates, conflicts, skipped }。まだ探していなければ null
  repoPicked: [], // チェックを入れた候補の保存先
  repoScanBusy: false, repoScanAdding: false, repoScanErr: '',
  repoScanDone: null, // 「追加（n）」の結果 { added: [名前], failed: [{ name, why }] }。「閉じる」を押すか探し直すまで、スキャンを開くたびに出す
  repoCloning: [], // クローンしている項目の短縮名
  memberMenu: null, // メンバーの行の「⋯」のメニューを開いている人格の id
  reposMenu: false, // ヘッダーの「⋯」のメニューを開いているか
  napAllAsk: false, // 「ひと眠り（全員）」の確認を出しているか
  napAllBusy: false, // ask_nap_all を呼んでいる間
};

/** 閉じたときに戻す、その場だけのもの。下書き（追加のフィールド、探す場所、スキャンの結果）は残す。 */
const CLOSED = { repoSel: null, repoDraft: null, repoEditErr: '', repoDialog: null, repoAddErr: '', repoScanErr: '', memberMenu: null, reposMenu: false, napAllAsk: false };

const arr = v => (Array.isArray(v) ? v : []);
/** マージを許すブランチの欄（1 行に 1 つ）を、den に送る形にする。前後の空白と空の行と重なりを除く（den の repos.ts と同じ）。 */
const branchList = text => [...new Set(String(text).split('\n').map(s => s.trim()).filter(Boolean))];
/** 表示する絵文字。空と、den が使わない ZWJ を含む絵文字は 💻（den の表示と同じ）。 */
export const emojiOf = r => (!r.emoji || r.emoji.includes('‍') ? '💻' : r.emoji);
/** 保存先の名前（最後のディレクトリ名）。 */
export const baseOf = path => String(path).replace(/\/+$/, '').split('/').pop() || String(path);
/** 表示名。空なら保存先の名前。 */
export const repoTitle = r => r.display_name || baseOf(r.path);
/** リポジトリ名から先に入れておく保存先。名前がまだなければ空。 */
const dirFor = repo => {
  const name = normRepo(repo).split('/')[1];
  return name ? `~/projects/${name}` : '';
};

export function createViewRepos(ctx) {
  /** 編集を一覧の右のペインに置くか（ペインを並べる幅）。狭い幅では下から出すシート。 */
  const wide = () => state.cols > 1;
  const rowByName = name => (state.repoList ? state.repoList.repos.find(r => r.name === name) ?? null : null);
  const draftOf = r => ({ emoji: r.emoji, display_name: r.display_name, group: r.group ?? null, branches: arr(r.merge_branches).join('\n') });
  const changed = (r, d) => !!r && !!d && (d.emoji.trim() !== r.emoji || d.display_name.trim() !== r.display_name || d.group !== (r.group ?? null) || branchList(d.branches).join('\n') !== arr(r.merge_branches).join('\n'));

  /* ---------- 開く・閉じる ---------- */
  /**
   * リポジトリの画面を開け閉めする。開くと一覧を読み直す。record なら履歴も合わせる（開いたら積み、人が閉じたら戻るで外す。address.js）。
   * 重ねたドロワーから開いたときは、ドロワーの項目を画面の項目に置き換える（戻ると、どちらも閉じた形に戻る）。
   */
  function setRepos(open, { record = true } = {}) {
    // 開いているときに設定のメニューの「リポジトリと担当」を押したら、メニューと重ねたドロワーだけを閉じる
    if (open && state.reposOpen) {
      if (state.drawerOpen) ctx.setDrawer(false, { record });
      if (state.accountOpen) set({ accountOpen: false });
      return;
    }
    if (open === state.reposOpen) return;
    if (open) {
      if (record) ctx.pushLayer('repos', { over: state.drawerOpen ? 'drawer' : state.storeOpen ? 'store' : state.filterPage ? FILTER_LAYERS[state.filterPage] : state.meetingOpen ? 'meeting' : null });
      if (state.drawerOpen) ctx.setDrawer(false, { record: false });
      if (state.meetingOpen) ctx.setMeeting(false, { record: false });
      // 保存とバックアップの画面とコマンドフィルターの画面から開いたときは、その画面を閉じて代わりに開く（view-store.js・view-filter.js）
      if (state.storeOpen) ctx.setStore(false, { record: false });
      if (state.filterPage) ctx.setLogFilter(null, { record: false, keep: true });
      set({ reposOpen: true, accountOpen: false, ...CLOSED });
      loadRepos();
      afterNextRender(() => { const b = $('reposBack'); if (b) b.focus({ preventScroll: true }); });
      return;
    }
    // 保存とバックアップの画面の上に積んでいれば、その項目もまとめて戻る（戻った先で保存とバックアップの画面を開き直さない）
    if (record) ctx.closeByHand(['repos', 'store', 'filter', 'filters', 'logfilter', 'meeting']);
    // メンバーの「＋」から開いた担当を増やすシートも一緒に閉じる（戻るで画面だけが閉じても、シートとそのフォーカスの戻り先を残さない）
    set({ reposOpen: false, ...CLOSED, ...(state.sheetFor ? { sheetOpen: false, ...ctx.closedSplit } : {}) });
  }

  /** 一覧を読む。編集している項目が一覧から消えたら、編集を閉じる。 */
  const startLoad = latestOnly();
  async function loadRepos() {
    if (!ctx.port) return;
    const current = startLoad();
    set({ repoListErr: '' });
    try {
      const p = (await ctx.port.call('list_repos', {})).payload || {};
      if (!current()) return;
      const repos = arr(p.repos);
      // グループの選択肢は den が返すもの（既定の null と、使われている・プロファイルのあるグループ）
      const groups = arr(p.groups);
      const patch = { repoList: { repos, groups } };
      if (state.repoSel && !repos.some(r => r.name === state.repoSel)) Object.assign(patch, { repoSel: null, repoDraft: null, repoEditErr: '' });
      set(patch);
    } catch (error) {
      if (current()) set({ repoListErr: settingsFail(error, '一覧の読み込み') });
    }
  }

  /** 一覧の 1 件を、ツールが返した行に差し替える。 */
  const putRow = row => {
    if (!state.repoList || !row || !row.name) return;
    set({ repoList: { ...state.repoList, repos: state.repoList.repos.map(r => (r.name === row.name ? { ...r, ...row } : r)) } });
  };

  /* ---------- 編集 ---------- */
  /** 編集を開く。狭い幅のシートでも、フォーカスはシートそのものに置く（入力フィールドには移さない）。 */
  function openEdit(name) {
    const r = rowByName(name);
    if (!r) return;
    if (state.repoSel === name && state.repoDraft && wide()) return;
    set({ repoSel: name, repoDraft: draftOf(r), repoEditErr: '', memberMenu: null });
    if (!wide()) afterNextRender(() => { const s = $('repoSheet'); if (s) s.focus({ preventScroll: true }); });
  }

  /** 編集のシートを閉じる。開いた行にフォーカスを戻す。 */
  function closeEdit() {
    const name = state.repoSel;
    set({ repoSel: null, repoDraft: null, repoEditErr: '', memberMenu: null });
    afterNextRender(() => { const row = name && document.querySelector(`[data-repo-edit="${CSS.escape(name)}"]`); if (row) row.focus({ preventScroll: true }); });
  }

  function revertEdit() {
    const r = rowByName(state.repoSel);
    if (r) set({ repoDraft: draftOf(r), repoEditErr: '' });
  }

  const pickGroup = g => { if (state.repoDraft && !state.repoSaving) set({ repoDraft: { ...state.repoDraft, group: g }, repoEditErr: '' }); };

  /** 保存する。シートは閉じ、右のペインは保存した値のまま残す。変わっていなければ書かない。 */
  async function saveEdit() {
    const r = rowByName(state.repoSel), d = state.repoDraft;
    if (!r || !d || state.repoSaving) return;
    if (!changed(r, d)) { if (!wide()) closeEdit(); return; }
    set({ repoSaving: true, repoEditErr: '' });
    try {
      const row = (await ctx.port.call('edit_repo', { name: r.name, emoji: d.emoji.trim(), display_name: d.display_name.trim(), group: d.group, merge_branches: branchList(d.branches) })).payload || {};
      const next = { ...r, ...row };
      set({ repoSaving: false });
      putRow(next);
      if (state.repoSel === r.name) {
        if (wide()) set({ repoDraft: draftOf(next) });
        else closeEdit();
      }
      ctx.toast(`${repoTitle(next)} を保存しました`);
    } catch (error) {
      set({ repoSaving: false, repoEditErr: settingsFail(error, '保存') });
    }
  }

  /* ---------- クローン ---------- */
  async function cloneRepo(name) {
    if (state.repoCloning.includes(name)) return;
    set({ repoCloning: [...state.repoCloning, name] });
    try {
      const row = (await ctx.port.call('clone_repo', { name })).payload || {};
      putRow(row);
      const r = rowByName(name);
      ctx.toast(`${r ? repoTitle(r) : name} をクローンしました`);
    } catch (error) {
      ctx.toast(settingsFail(error, 'クローン'));
      loadRepos();
    } finally {
      set({ repoCloning: state.repoCloning.filter(n => n !== name) });
    }
  }

  /* ---------- 追加とスキャン ---------- */
  const OPENER = { add: 'repoAddOpen', scan: 'repoScanOpen' };

  /** 追加・スキャンを開く。フォーカスはシート（ダイアログ）そのものに置き、入力フィールドには移さない（スマホで開いた途端にキーボードを出さない）。 */
  function openDialog(kind) {
    set({ repoDialog: kind, repoAddErr: '', repoScanErr: '' });
    afterNextRender(() => { const el = $('repoSheet'); if (el) el.focus({ preventScroll: true }); });
  }

  /**
   * 追加・スキャンを閉じる（「キャンセル」「閉じる」・外を押す・Esc）。追加のフィールドは、追加している間に閉じても追加を続け、終わったら知らせる。
   * スキャンから追加している間は、スキャンを開いたままにする（「‹」・戻る・人格の切り替えで画面ごと閉じたときは、追加を裏で続け、結果は次に開いたときに出す）。
   * clear なら（スキャンの「閉じる」）、出していた結果を片付ける。開いたボタンにフォーカスを戻す。
   */
  function closeDialog({ clear = false } = {}) {
    if (state.repoScanAdding && state.repoDialog === 'scan') return;
    const kind = state.repoDialog;
    set({ repoDialog: null, ...(clear ? { repoScanDone: null } : {}) });
    afterNextRender(() => { const b = kind && $(OPENER[kind]); if (b) b.focus({ preventScroll: true }); });
  }

  function addInput(field, value) {
    const a = { ...state.repoAdd, [field]: value };
    if (field === 'repo' && a.auto) a.dir = dirFor(value);
    // 保存先を手で書いたら、リポジトリ名に合わせて書き換えない（消したら、また合わせる）
    if (field === 'dir') a.auto = value.trim() === '';
    set({ repoAdd: a, repoAddErr: '' });
  }

  async function submitAdd() {
    if (state.repoAddBusy) return;
    const repo = normRepo(state.repoAdd.repo), dir = state.repoAdd.dir.trim();
    if (!FULL_NAME.test(repo)) return set({ repoAddErr: 'GitHub のリポジトリを owner/repo の形で書いてください' });
    if (!dir) return set({ repoAddErr: '保存先を書いてください' });
    set({ repoAddBusy: true, repoAddErr: '' });
    try {
      const r = (await ctx.port.call('add_repo', { repo, dir })).payload || {};
      const open = state.repoDialog === 'add';
      set({ repoAddBusy: false, repoAdd: { repo: '', dir: '', auto: true } });
      if (open) closeDialog();
      ctx.toast(`${r.name || repo} を追加しました${r.cloned ? '（クローンしました）' : ''}`);
      loadRepos();
    } catch (error) {
      const text = settingsFail(error, '追加');
      set({ repoAddBusy: false, repoAddErr: text });
      if (state.repoDialog !== 'add') ctx.toast(text);
    }
  }

  async function runScan() {
    if (state.repoScanBusy || state.repoScanAdding) return;
    const dir = state.repoScanDir.trim() || '~/';
    set({ repoScanBusy: true, repoScanErr: '', repoScanDone: null });
    try {
      const p = (await ctx.port.call('preview_scan', { dir })).payload || {};
      const scan = { candidates: arr(p.candidates), conflicts: arr(p.conflicts), skipped: arr(p.skipped) };
      // 追加できるものには、初めからチェックを入れておく
      set({ repoScanBusy: false, repoScan: scan, repoPicked: scan.candidates.map(c => c.path) });
    } catch (error) {
      set({ repoScanBusy: false, repoScan: null, repoPicked: [], repoScanErr: settingsFail(error, 'スキャン') });
    }
  }

  function pick(path, on) {
    const rest = state.repoPicked.filter(p => p !== path);
    set({ repoPicked: on ? [...rest, path] : rest });
  }

  /**
   * チェックを入れた候補を 1 つずつ追加する。している間は、スキャンを開いたままにする（closeDialog）。
   * 終わったら開いたまま、追加できたもの（add_repo が返した名前）と、できなかったもの（理由を添える）を出す。
   * 候補から外すのは追加できたものだけで、チェックを外したものと追加できなかったものは残す。
   */
  async function addPicked() {
    const scan = state.repoScan;
    if (!scan || state.repoScanAdding || state.repoScanBusy) return;
    const picks = scan.candidates.filter(c => state.repoPicked.includes(c.path));
    if (!picks.length) return;
    set({ repoScanAdding: true, repoScanErr: '', repoScanDone: null });
    const added = new Set(), names = [], failed = [];
    for (const c of picks) {
      try {
        const r = (await ctx.port.call('add_repo', { repo: c.repo, dir: c.path })).payload || {};
        added.add(c.path);
        names.push(r.name || c.name);
      } catch (error) {
        failed.push({ name: c.name, why: settingsFail(error, '追加') });
      }
    }
    const now = state.repoScan;
    const left = now ? now.candidates.filter(c => !added.has(c.path)) : [];
    set({
      repoScanAdding: false,
      repoScan: now && { ...now, candidates: left },
      repoPicked: state.repoPicked.filter(p => !added.has(p)),
      repoScanDone: { added: names, failed },
    });
    if (added.size) loadRepos();
    // スキャンを開いていなければ（「‹」・戻る・人格の切り替えで離れた後）、追加のフィールドと同じく知らせる
    if (!(state.reposOpen && state.repoDialog === 'scan')) {
      const parts = [names.length ? `${names.length} 件追加しました` : '', failed.length ? `${failed.length} 件追加できませんでした` : ''].filter(Boolean);
      ctx.toast(`スキャンから ${parts.join('、')}`);
    }
  }

  /* ---------- 描画 ---------- */
  /**
   * リポジトリの画面。上にヘッダーのバー（「‹」と「リポジトリと担当」、右端に「🛟 サポート」（support.js）と、「ひと眠り（全員）」のメニューを開く「⋯」）、その下に「＋ 追加」「スキャン」と一覧。
   * ペインを並べる幅では、一覧の右に編集のペインを置く。
   */
  function reposView() {
    const sel = rowByName(state.repoSel);
    return html`<div class="rview${wide() ? ' rwide' : ''}" id="repos">
      <div class="rhead" id="reposHead">
        <button type="button" class="iconbtn rback" id="reposBack" data-repos-back aria-label="戻る" title="戻る">${LEFT_SVG}</button>
        <h1 class="rtitle">リポジトリと担当</h1>
        ${ctx.supportButton()}
        <div class="rhmenu" id="reposMenuBox">
          <button type="button" class="iconbtn" id="reposMore" data-repos-menu aria-haspopup="menu" aria-expanded="${state.reposMenu}" aria-controls="reposMenu" aria-label="そのほかの操作" title="そのほかの操作">${MORE_SVG}</button>
          <div class="dmenu pmenu rhmenu-list" id="reposMenu" role="menu" aria-label="そのほかの操作" ?hidden=${!state.reposMenu}>
            <button type="button" role="menuitem" id="napAllOpen" data-nap-all-ask aria-haspopup="dialog" ?disabled=${state.napAllBusy}>ひと眠り（全員）</button>
          </div>
        </div>
      </div>
      <div class="rcols">
        <section class="rlistcol" aria-label="リポジトリの一覧">
          <div class="rtools">
            <button type="button" class="btn rtool" id="repoAddOpen" data-repo-dialog="add" aria-haspopup="dialog">${PLUS_SVG}<span>追加</span></button>
            <button type="button" class="btn rtool" id="repoScanOpen" data-repo-dialog="scan" aria-haspopup="dialog">${SEARCH_SVG}<span>スキャン</span></button>
          </div>
          <div class="rlist" id="repoList">${listBody()}</div>
        </section>
        ${wide() ? html`<section class="reditcol" id="repoPane" aria-label="編集">${sel ? html`${editForm(sel, 'pane')}${membersView(sel)}` : html`<p class="none rhint">行を押すと、ここで編集できます。</p>`}</section>` : ''}
      </div>
    </div>`;
  }

  function listBody() {
    const list = state.repoList;
    const err = state.repoListErr ? html`<div class="rerr" role="alert"><span>${state.repoListErr}</span><button type="button" class="btn sm" data-repo-retry>読み直す</button></div>` : '';
    if (!list) return err || html`<p class="none rempty">読み込んでいます…</p>`;
    if (!list.repos.length) return html`${err}<p class="none rempty">リポジトリはまだありません。「追加」か「スキャン」で追加してください。</p>`;
    return html`${err}<ul class="rrows">${repeat(list.repos, r => r.name, rowView)}</ul>`;
  }

  /** 一覧の行。押すと編集を開く。手元にないものは薄くして「手元にありません」と出し、右に「クローン」を置く。 */
  function rowView(r) {
    const cloning = state.repoCloning.includes(r.name);
    const cur = wide() && r.name === state.repoSel;
    const title = repoTitle(r);
    // 手元になく、クローンもできない（保存先にディレクトリでないものがある）行は、「クローン」の代わりに理由を出す
    return html`<li class="rrow${r.present ? '' : ' gone'}${r.blocked ? ' blocked' : ''}${cur ? ' cur' : ''}">
      <button type="button" class="rgo" data-repo-edit="${r.name}" aria-current=${cur ? 'true' : nothing} aria-label="${`${title}${r.group ? `（グループ ${r.group}）` : ''}${r.present ? '' : '（ローカルにありません）'}を編集`}">
        <span class="rem" aria-hidden="true">${emojiOf(r)}</span>
        <span class="rbody">
          <span class="rname"><span class="rnm">${title}</span>${r.group ? html`<span class="rtag">${r.group}</span>` : ''}</span>
          <span class="rmeta">${r.repo} · ${r.path}</span>
          ${r.present ? '' : html`<span class="rmiss">${r.blocked ? `ローカルにありません。保存先に${r.blocked}` : 'ローカルにありません'}</span>`}
        </span>
        ${r.present || r.blocked ? html`<span class="rchev" aria-hidden="true">${RIGHT_SVG}</span>` : ''}
      </button>
      ${r.present || r.blocked ? '' : html`<button type="button" class="btn sm rclone" data-repo-clone="${r.name}" aria-busy=${cloning ? 'true' : nothing} ?disabled=${cloning} aria-label="${`${title} をクローン`}">${cloning ? html`<span class="zspin" aria-hidden="true"></span>クローンしています` : 'クローン'}</button>`}
    </li>`;
  }

  /**
   * 編集のフォーム。where は 'pane'（右のペイン。「元に戻す」）か 'sheet'（シート。「キャンセル」）。見出しは置かず、絵文字・表示名のフィールドから始める。
   * owner/repo と保存先は変えないので、グループの下に線を引いた下へ、アイコン（枝分かれ・フォルダ）と等幅の字の見るだけの 2 行で出す。
   */
  function editForm(r, where) {
    const d = state.repoDraft || draftOf(r);
    const dirty = changed(r, d);
    const busy = state.repoSaving;
    const list = state.repoList ? state.repoList.groups : [null];
    const groups = list.includes(r.group ?? null) ? list : [...list, r.group];
    return html`<form class="redit" id="repoEditForm" novalidate>
      <div class="rfields">
        <label class="field rfemoji"><span>絵文字</span><input id="repoEmoji" type="text" .value=${live(d.emoji)} placeholder="💻" autocomplete="off" ?disabled=${busy}></label>
        <label class="field"><span>表示名</span><input id="repoDisplay" type="text" .value=${live(d.display_name)} placeholder="${`${baseOf(r.path)}（空なら保存先の名前）`}" autocomplete="off" ?disabled=${busy}></label>
      </div>
      <div class="field"><span id="repoGroupLabel">グループ（Claude のプロファイル）</span>
        <div class="rchips" role="radiogroup" aria-labelledby="repoGroupLabel">${groups.map(g => html`<button type="button" class="rchip" role="radio" aria-checked="${(g ?? null) === d.group}" data-repo-group="${g ?? ''}" ?disabled=${busy}>${g ?? '既定'}</button>`)}</div>
      </div>
      <label class="field"><span>マージを許すブランチ</span><textarea id="repoBranches" class="rbranches" rows="${Math.max(1, d.branches.split('\n').length)}" wrap="off" .value=${live(d.branches)} placeholder="空ならすべてのブランチ" autocomplete="off" autocapitalize="off" spellcheck="false" ?disabled=${busy}></textarea></label>
      <ul class="rinfo" id="repoInfo">
        <li><span class="ricon" role="img" aria-label="GitHub のリポジトリ" title="GitHub のリポジトリ">${tagSvg('github')}</span><span class="rval" data-repo-info="repo">${r.repo}</span></li>
        <li><span class="ricon" role="img" aria-label="保存先" title="保存先">${FOLDER_SVG}</span><span class="rval" data-repo-info="path">${r.path}</span></li>
      </ul>
      ${state.repoEditErr ? html`<p class="err" role="alert">${state.repoEditErr}</p>` : ''}
      <div class="rbtns">
        ${where === 'pane'
          ? html`<button type="button" class="btn" id="repoRevert" data-repo-revert ?disabled=${!dirty || busy}>元に戻す</button>`
          : html`<button type="button" class="btn" id="repoCancel" data-repo-cancel>キャンセル</button>`}
        <button type="submit" class="btn primary" id="repoSave" ?disabled=${busy || (where === 'pane' && !dirty)}>${busy ? '保存しています…' : '保存'}</button>
      </div>
    </form>`;
  }

  /**
   * 編集の下の「メンバー」の段。編集のペインとシートの幅いっぱいの線で区切り、見出しの右端に「＋」（担当を増やすシートを開く。メインがいなければ出さない）。
   * 行はメインが先、担当が後（membersOf）。状態の点、名前（メインは「メイン」、担当は担当名）、最終活動、右端に「⋯」。
   * 行を押しても人格の画面には移らない。「⋯」で、人格のメニューの操作（ひと眠り・オン/オフ・おいとま）だけのメニューを開く。
   */
  function membersView(r) {
    const list = membersOf(r.name);
    const main = mainOf(r.name);
    return html`<section class="rmembers" id="repoMembers" aria-labelledby="repoMembersTitle">
      <div class="rmhead">
        <h2 id="repoMembersTitle">メンバー</h2>
        ${main ? html`<button type="button" class="iconbtn rmadd" id="repoMemberAdd" data-member-add="${main.id}" aria-haspopup="dialog" aria-label="担当を増やす" title="担当を増やす">${PLUS_SVG}</button>` : ''}
      </div>
      ${list.length
        ? html`<ul class="rmlist">${repeat(list, p => p.id, memberRow)}</ul>`
        : html`<p class="none rmnone">人格はまだいません</p>`}
    </section>`;
  }

  /** メンバーの行の「⋯」のメニューの項目。人格のメニューと同じく、オンラインなら「ひと眠り」、状態に応じた「オンにする」「オフにする」、オフラインの担当なら「おいとま」（押すと確認を出す）。 */
  function memberActs(p) {
    const off = isBusy(p.id);
    const item = (kind, text) => html`<button type="button" role="menuitem" data-act="${kind}" data-id="${p.id}" ?disabled=${off}>${text}</button>`;
    const acts = [];
    if (p.state === 'online') acts.push(item('ask_nap', 'ひと眠り'));
    const a = STATE_ACT[p.state];
    if (a) acts.push(item(a.act, a.label));
    if (p.role && p.state === 'offline') acts.push(html`<button type="button" role="menuitem" data-retire-ask="${p.id}" aria-haspopup="dialog" ?disabled=${off}>おいとま</button>`);
    return acts;
  }

  function memberRow(p) {
    const acts = memberActs(p);
    const open = state.memberMenu === p.id && acts.length > 0;
    const name = label(p);
    return html`<li class="rmrow st-${p.state}">
      <span class="dot ${p.state}" aria-hidden="true"></span>
      <span class="rmname">${name}<span class="vhide">${`（${[STATE_LABEL[p.state] || p.state, napHeld(p) ? NAP_HELD_LABEL : ''].filter(Boolean).join('、')}）`}</span></span>
      <span class="rmtime">${napMoon(p)}${rel(p.last_active)}</span>
      <div class="rmbox">
        <button type="button" class="iconbtn rmmore" id="${`member-${p.id}`}" data-member-menu="${p.id}" aria-haspopup="menu" aria-expanded="${open}" aria-controls=${open ? 'memberMenu' : nothing} aria-label="${`${name} の操作`}" title="${`${name} の操作`}" ?disabled=${!acts.length}>${MORE_SVG}</button>
        ${open ? html`<div class="dmenu pmenu rmmenu" id="memberMenu" role="menu" aria-label="${name}">${acts}</div>` : ''}
      </div>
    </li>`;
  }

  function addForm() {
    const a = state.repoAdd, busy = state.repoAddBusy;
    return html`<form class="rform" id="repoAddForm" novalidate>
      <h2 id="repoAddTitle">リポジトリを追加</h2>
      <label class="field"><span>GitHub のリポジトリ</span><input id="repoAddRepo" class="mono" type="text" .value=${live(a.repo)} placeholder="owner/repo" autocomplete="off" autocapitalize="off" spellcheck="false" ?readonly=${busy}></label>
      <label class="field"><span>保存先</span><input id="repoAddDir" class="mono" type="text" .value=${live(a.dir)} placeholder="~/projects/<名前>" autocomplete="off" autocapitalize="off" spellcheck="false" ?readonly=${busy}></label>
      ${busy
        ? html`<p class="rnote rbusy" role="status"><span class="zspin" aria-hidden="true"></span>クローンしています（10 分まで待ちます）</p>`
        : html`<p class="rnote">なければクローンします</p>`}
      ${state.repoAddErr ? html`<p class="err" role="alert">${state.repoAddErr}</p>` : ''}
      <div class="rbtns">
        ${busy ? '' : html`<button type="button" class="btn" data-repo-close>キャンセル</button>`}
        <button type="submit" class="btn primary" id="repoAddSubmit" ?disabled=${busy}>${busy ? '追加しています…' : '追加'}</button>
      </div>
    </form>`;
  }

  /** スキャンの理由。保存先の名前（短縮名）か owner/repo か場所が、追加済みの項目と重なった。 */
  function conflictWhy(c) {
    const e = c.existing || {};
    if (e.name === c.name) return `保存先の名前「${c.name}」が ${e.repo} と重なります`;
    if (String(e.repo).toLowerCase() === String(c.repo).toLowerCase()) return `${e.repo} はもう追加してあります（${e.path}）`;
    return `${e.path} と重なります`;
  }

  function scanForm() {
    const s = state.repoScan, busy = state.repoScanBusy, adding = state.repoScanAdding;
    const items = s ? [
      ...s.candidates.map(c => ({ key: c.path, ok: true, name: c.name, meta: `${c.repo} · ${c.path}`, path: c.path })),
      ...s.conflicts.map(c => ({ key: c.path, ok: false, name: baseOf(c.path), meta: `${c.repo} · ${c.path}`, why: conflictWhy(c) })),
      ...s.skipped.map(c => ({ key: c.path, ok: false, name: baseOf(c.path), meta: `GitHub のリポジトリではない · ${c.path}`, why: c.reason })),
    ] : [];
    const n = s ? s.candidates.filter(c => state.repoPicked.includes(c.path)).length : 0;
    const item = it => html`<li class="rsi${it.ok ? '' : ' off'}"><label class="rsl">
        <input type="checkbox" data-scan-pick="${it.ok ? it.path : ''}" .checked=${live(it.ok && state.repoPicked.includes(it.path))} ?disabled=${!it.ok || adding}>
        <span class="rem" aria-hidden="true">💻</span>
        <span class="rbody"><span class="rname"><span class="rnm">${it.name}</span></span><span class="rmeta">${it.meta}</span>${it.why ? html`<span class="rwhy">${it.why}</span>` : ''}</span>
      </label></li>`;
    let result = '';
    if (busy) result = html`<p class="rnote rbusy" role="status"><span class="zspin" aria-hidden="true"></span>探しています…</p>`;
    else if (s) {
      result = items.length
        ? html`<p class="rcount">見つかった（${items.length}）</p><ul class="rscan" id="repoScanList">${repeat(items, it => it.key, item)}</ul>`
        : html`<p class="none">追加できるリポジトリは見つかりませんでした。</p>`;
    }
    // 「追加（n）」の結果。追加できたものは候補から外れるので、名前をここに出す
    const done = state.repoScanDone;
    const doneView = done ? html`<div class="rdone" id="repoScanDone" role="status">
        ${done.added.length ? html`<p class="rok">${done.added.length} 件追加しました: ${done.added.join('、')}</p>` : ''}
        ${done.failed.length ? html`<p class="err">追加できなかったもの（${done.failed.length}）</p><ul class="rfails">${done.failed.map(f => html`<li><span class="rnm">${f.name}</span>: ${f.why}</li>`)}</ul>` : ''}
      </div>` : '';
    return html`<form class="rform" id="repoScanForm" novalidate>
      <h2 id="repoScanTitle">スキャン</h2>
      <div class="field"><span id="repoScanLabel">探す場所（3 階層まで）</span>
        <div class="rscanrow"><input id="repoScanDir" class="mono" type="text" .value=${live(state.repoScanDir)} aria-labelledby="repoScanLabel" autocomplete="off" autocapitalize="off" spellcheck="false" ?readonly=${adding}><button type="submit" class="btn" id="repoScanGo" ?disabled=${busy || adding}>探す</button></div>
      </div>
      ${result}
      ${state.repoScanErr ? html`<p class="err rerrs" role="alert">${state.repoScanErr}</p>` : ''}
      ${doneView}
      <div class="rbtns">
        ${adding ? '' : html`<button type="button" class="btn" id="repoScanClose" data-repo-close ?data-repo-clear=${!!done}>${done ? '閉じる' : 'キャンセル'}</button>`}
        <button type="button" class="btn primary" id="repoScanAdd" data-repo-scan-add ?disabled=${!n || adding || busy}>${adding ? '追加しています…' : `追加（${n}）`}</button>
      </div>
    </form>`;
  }

  /** 開いているシート（ダイアログ）の内容の種類。追加・スキャンを開いていればそれ、狭い幅で編集していれば 'edit'。なければ null。 */
  function sheetKind() {
    if (!state.reposOpen) return null;
    if (state.repoDialog) return state.repoDialog;
    return !wide() && rowByName(state.repoSel) ? 'edit' : null;
  }

  /* ---------- ひと眠り（全員） ---------- */
  /**
   * 「ひと眠り（全員）」で頼む数。now は今すぐ頼む人格（オンラインと接続中）、later は次にオンになったときに頼む人格（オフライン）。
   * どちらもセッションのある人格だけ。エラーの人格とセッションのない人格には頼まない（den の ask_nap_all と同じ）。
   */
  function napAllCounts() {
    const has = state.personas.filter(p => p.session_id);
    return { now: has.filter(p => p.state === 'online' || p.state === 'starting').length, later: has.filter(p => p.state === 'offline').length };
  }

  /** ヘッダーの「⋯」のメニューの「ひと眠り（全員）」。メニューを閉じて確認を出す（確認にフォーカスする）。 */
  function askNapAll() {
    if (state.napAllBusy) return;
    set({ reposMenu: false, napAllAsk: true, memberMenu: null });
    afterNextRender(() => { const s = $('napAllSheet'); if (s) s.focus({ preventScroll: true }); });
  }

  /** 確認を閉じ、フォーカスをヘッダーの「⋯」に戻す。 */
  function closeNapAll() {
    set({ napAllAsk: false });
    afterNextRender(() => { const b = $('reposMore'); if (b) b.focus({ preventScroll: true }); });
  }

  /** 確認の「ひと眠りを頼む」。確認を閉じて ask_nap_all を呼び、頼んだ数を通知に出す。 */
  async function confirmNapAll() {
    if (state.napAllBusy || !ctx.port) return;
    closeNapAll();
    set({ napAllBusy: true });
    try {
      const r = (await ctx.port.call('ask_nap_all', {})).payload || {};
      const parts = [r.now ? `${r.now} 人にひと眠りの声をかけました` : '', r.later ? `オフの ${r.later} 人には、次にオンになったときに声をかけます` : ''].filter(Boolean);
      ctx.toast(parts.length ? parts.join('。') : 'ひと眠りを頼める人格はいませんでした');
    } catch (error) {
      ctx.toast(ctx.actionFailed(error, 'ひと眠りの声かけ'));
    } finally {
      set({ napAllBusy: false });
    }
  }

  /**
   * 「ひと眠り（全員）」の確認。出し方はおいとまの確認と同じ（1 列では下からのシートで上につまみ、ペインを並べる幅では真ん中のダイアログ。後ろを暗くする）。
   * 見出し「全員にひと眠りを頼みますか」、今すぐ頼む数と、次にオンになったときに頼む数（0 人の行は出さない）。ボタンは「キャンセル」と「ひと眠りを頼む」。
   */
  function napAllView() {
    if (!state.reposOpen || !state.napAllAsk) return nothing;
    const dlg = wide();
    const { now, later } = napAllCounts();
    const lines = [now ? `オンラインの ${now} 人には、今すぐ声をかけます` : '', later ? `オフの ${later} 人には、次にオンになったときに声をかけます` : ''].filter(Boolean);
    return html`<div class="sheetback" data-nap-all-close></div>
      <section class="sheet rsheet tsheet${dlg ? ' rdlg' : ''}" id="napAllSheet" role="alertdialog" aria-modal="true" aria-labelledby="napAllTitle" aria-describedby="napAllList" tabindex="-1">
        ${dlg ? '' : html`<div class="sgrab" aria-hidden="true"></div>`}
        <h2 class="tth" id="napAllTitle">全員にひと眠りを頼みますか</h2>
        ${lines.length
          ? html`<ul class="tlist" id="napAllList">${lines.map(t => html`<li>${t}</li>`)}</ul>`
          : html`<p class="tlead" id="napAllList">ひと眠りを頼める人格はいません</p>`}
        <div class="rbtns">
          <button type="button" class="btn" id="napAllCancel" data-nap-all-close>キャンセル</button>
          <button type="button" class="btn primary" id="napAllGo" data-nap-all-go ?disabled=${!lines.length || state.napAllBusy}>ひと眠りを頼む</button>
        </div>
      </section>`;
  }

  /**
   * 追加・スキャン・編集のシートと、「ひと眠り（全員）」の確認。
   */
  function repoSheetView() {
    return html`${editSheetView()}${napAllView()}`;
  }

  /**
   * 追加・スキャン・編集のシート。狭い幅では画面の下から出し（上につまみ）、広い幅の追加・スキャンは真ん中のダイアログにする。後ろを暗くし、押すと閉じる。
   */
  function editSheetView() {
    const kind = sheetKind();
    if (!kind) return nothing;
    const dlg = wide();
    const sel = rowByName(state.repoSel);
    const body = kind === 'add' ? addForm() : kind === 'scan' ? scanForm() : html`${editForm(sel, 'sheet')}${membersView(sel)}`;
    // 編集には見出しがないので、名前を aria-label で付ける
    const title = { add: 'repoAddTitle', scan: 'repoScanTitle' }[kind];
    const label = kind === 'edit' ? `${repoTitle(rowByName(state.repoSel))} を編集` : null;
    return html`<div class="sheetback" data-repo-close-sheet></div>
      <section class="sheet rsheet${dlg ? ' rdlg' : ''} rs-${kind}" id="repoSheet" role="dialog" aria-modal="true" aria-labelledby=${title ?? nothing} aria-label=${label ?? nothing} tabindex="-1">
        ${dlg ? '' : html`<div class="sgrab" aria-hidden="true"></div>`}
        ${body}
      </section>`;
  }

  /* ---------- 操作の受け口（panel.js の document の受け手から呼ぶ） ---------- */
  /** click。リポジトリの画面のものを受けたら true。 */
  function reposClick(e) {
    const t = e.target;
    if (t.closest('[data-repos-open]')) { setRepos(true); return true; }
    if (!state.reposOpen) return false;
    if (t.closest('[data-repos-back]')) { setRepos(false); return true; }
    // ヘッダーの「⋯」のメニューと、「ひと眠り（全員）」の確認
    if (t.closest('[data-repos-menu]')) { set({ reposMenu: !state.reposMenu }); return true; }
    if (t.closest('[data-nap-all-ask]')) { askNapAll(); return true; }
    if (t.closest('[data-nap-all-close]')) { closeNapAll(); return true; }
    if (t.closest('[data-nap-all-go]')) { confirmNapAll(); return true; }
    const dlg = t.closest('[data-repo-dialog]');
    if (dlg) { openDialog(dlg.dataset.repoDialog); return true; }
    const cl = t.closest('[data-repo-clone]');
    if (cl) { cloneRepo(cl.dataset.repoClone); return true; }
    // メンバーの「＋」は、そのリポジトリのメインに担当を増やすシートを開く（view-team.js の setSheet）
    const ma = t.closest('[data-member-add]');
    if (ma) { ctx.setSheet(true, { main: ma.dataset.memberAdd }); return true; }
    // メンバーの行の「⋯」。押した行のメニューを開け閉めする
    const mm = t.closest('[data-member-menu]');
    if (mm) { const id = mm.dataset.memberMenu; set({ memberMenu: state.memberMenu === id ? null : id }); return true; }
    // メニューの項目。メニューを閉じ、フォーカスを「⋯」に戻して、人格の操作を呼ぶ（actions.js の personaAct）。「おいとま」は確認を出す
    const act = t.closest('#memberMenu [data-act]');
    if (act) {
      const id = act.dataset.id;
      set({ memberMenu: null });
      afterNextRender(() => { const b = $(`member-${id}`); if (b) b.focus({ preventScroll: true }); });
      ctx.personaAct(act.dataset.act, id);
      return true;
    }
    const mr = t.closest('#memberMenu [data-retire-ask]');
    if (mr) { ctx.askRetire(mr.dataset.retireAsk); return true; }
    const ed = t.closest('[data-repo-edit]');
    if (ed) { openEdit(ed.dataset.repoEdit); return true; }
    const g = t.closest('[data-repo-group]');
    if (g) { pickGroup(g.dataset.repoGroup || null); return true; }
    if (t.closest('[data-repo-revert]')) { revertEdit(); return true; }
    if (t.closest('[data-repo-cancel]')) { closeEdit(); return true; }
    const cls = t.closest('[data-repo-close]');
    if (cls) { closeDialog({ clear: cls.hasAttribute('data-repo-clear') }); return true; }
    if (t.closest('[data-repo-close-sheet]')) { if (state.repoDialog) closeDialog(); else closeEdit(); return true; }
    if (t.closest('[data-repo-scan-add]')) { addPicked(); return true; }
    if (t.closest('[data-repo-retry]')) { loadRepos(); return true; }
    return false;
  }

  /** input。入力フィールドの下書き。受けたら true。 */
  function reposInput(e) {
    const { id, value } = e.target;
    if (id === 'repoEmoji' || id === 'repoDisplay') {
      if (state.repoDraft) set({ repoDraft: { ...state.repoDraft, [id === 'repoEmoji' ? 'emoji' : 'display_name']: value }, repoEditErr: '' });
      return true;
    }
    if (id === 'repoBranches') {
      if (state.repoDraft) set({ repoDraft: { ...state.repoDraft, branches: value }, repoEditErr: '' });
      return true;
    }
    if (id === 'repoAddRepo') { addInput('repo', value); return true; }
    if (id === 'repoAddDir') { addInput('dir', value); return true; }
    if (id === 'repoScanDir') { set({ repoScanDir: value }); return true; }
    return false;
  }

  /** change。スキャンの候補のチェック。受けたら true。 */
  function reposChange(e) {
    const path = e.target.dataset && e.target.dataset.scanPick;
    if (!path) return false;
    pick(path, e.target.checked);
    return true;
  }

  /** submit。受けたら true。 */
  function reposSubmit(e) {
    const id = e.target.id;
    if (id === 'repoAddForm') submitAdd();
    else if (id === 'repoScanForm') runScan();
    else if (id === 'repoEditForm') saveEdit();
    else return false;
    e.preventDefault();
    return true;
  }

  /** Esc。「ひと眠り（全員）」の確認、追加・スキャン、狭い幅の編集のシートの順に閉じる。閉じたら true。画面そのものは「‹」か戻るで閉じる。 */
  function reposEscape() {
    if (!state.reposOpen) return false;
    if (state.napAllAsk) { closeNapAll(); return true; }
    if (state.repoDialog) { closeDialog(); return true; }
    if (sheetKind() === 'edit') { closeEdit(); return true; }
    return false;
  }

  return { reposView, repoSheetView, setRepos, reposClick, reposInput, reposChange, reposSubmit, reposEscape };
}
