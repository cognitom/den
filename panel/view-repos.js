// コンソールのリポジトリの画面。ドロワーの「⚙ 設定」のメニューの「リポジトリ」で、本文の代わりに開く。panel/panel.js から使う。
// den の repos.json の一覧を出し、追加・スキャン・編集・クローンをする。den のコンソールのツール（list_repos・add_repo・preview_scan・edit_repo・clone_repo）をインターフェースで呼ぶ。
// 置き方: 1 列の幅では、追加・スキャン・編集を下から出すシートにする。ペインを並べる幅（2 列・3 列）では、編集を一覧の右のペインに、追加とスキャンを真ん中のダイアログにする。
// 文脈（ctx）を受けて関数を返す。インターフェース（port）と通知（toast）と履歴（pushLayer・closeByHand）と保存とバックアップの画面（setStore）は、使うときに ctx から読む。
import { html, nothing } from 'lit-html';
import { live } from 'lit-html/directives/live.js';
import { repeat } from 'lit-html/directives/repeat.js';
import { $, FULL_NAME, afterNextRender, latestOnly, normRepo, set, settingsFail, state } from './common.js';
import { FOLDER_SVG, LEFT_SVG, PLUS_SVG, RIGHT_SVG, SEARCH_SVG, tagSvg } from './icons.js';
import { FILTER_LAYERS } from './view-filter.js';

/** リポジトリの画面の状態の初めの形。panel.js の store に足す。 */
export const REPOS_STATE = {
  reposOpen: false, // リポジトリの画面を開いているか
  repoList: null, // list_repos の結果 { repos, groups }。まだ読んでいなければ null
  repoListErr: '', // 一覧を読めなかった理由
  repoSel: null, // 編集している項目の短縮名
  repoDraft: null, // 編集の下書き { emoji, display_name, group }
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
};

/** 閉じたときに戻す、その場だけのもの。下書き（追加のフィールド、探す場所、スキャンの結果）は残す。 */
const CLOSED = { repoSel: null, repoDraft: null, repoEditErr: '', repoDialog: null, repoAddErr: '', repoScanErr: '' };

const arr = v => (Array.isArray(v) ? v : []);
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
  const draftOf = r => ({ emoji: r.emoji, display_name: r.display_name, group: r.group ?? null });
  const changed = (r, d) => !!r && !!d && (d.emoji.trim() !== r.emoji || d.display_name.trim() !== r.display_name || d.group !== (r.group ?? null));

  /* ---------- 開く・閉じる ---------- */
  /**
   * リポジトリの画面を開け閉めする。開くと一覧を読み直す。record なら履歴も合わせる（開いたら積み、人が閉じたら戻るで外す。address.js）。
   * 重ねたドロワーから開いたときは、ドロワーの項目を画面の項目に置き換える（戻ると、どちらも閉じた形に戻る）。
   */
  function setRepos(open, { record = true } = {}) {
    // 開いているときに設定のメニューの「リポジトリ」を押したら、メニューと重ねたドロワーだけを閉じる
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
    set({ reposOpen: false, ...CLOSED });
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
    set({ repoSel: name, repoDraft: draftOf(r), repoEditErr: '' });
    if (!wide()) afterNextRender(() => { const s = $('repoSheet'); if (s) s.focus({ preventScroll: true }); });
  }

  /** 編集のシートを閉じる。開いた行にフォーカスを戻す。 */
  function closeEdit() {
    const name = state.repoSel;
    set({ repoSel: null, repoDraft: null, repoEditErr: '' });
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
      const row = (await ctx.port.call('edit_repo', { name: r.name, emoji: d.emoji.trim(), display_name: d.display_name.trim(), group: d.group })).payload || {};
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
   * リポジトリの画面。上にヘッダーのバー（「‹」と「リポジトリ」、右端に「🛟 サポート」。support.js）、その下に「＋ 追加」「スキャン」と一覧。
   * ペインを並べる幅では、一覧の右に編集のペインを置く。
   */
  function reposView() {
    const sel = rowByName(state.repoSel);
    return html`<div class="rview${wide() ? ' rwide' : ''}" id="repos">
      <div class="rhead" id="reposHead">
        <button type="button" class="iconbtn rback" id="reposBack" data-repos-back aria-label="戻る" title="戻る">${LEFT_SVG}</button>
        <h1 class="rtitle">リポジトリ</h1>
        ${ctx.supportButton()}
      </div>
      <div class="rcols">
        <section class="rlistcol" aria-label="リポジトリの一覧">
          <div class="rtools">
            <button type="button" class="btn rtool" id="repoAddOpen" data-repo-dialog="add" aria-haspopup="dialog">${PLUS_SVG}<span>追加</span></button>
            <button type="button" class="btn rtool" id="repoScanOpen" data-repo-dialog="scan" aria-haspopup="dialog">${SEARCH_SVG}<span>スキャン</span></button>
          </div>
          <div class="rlist" id="repoList">${listBody()}</div>
        </section>
        ${wide() ? html`<section class="reditcol" id="repoPane" aria-label="編集">${sel ? editForm(sel, 'pane') : html`<p class="none rhint">行を押すと、ここで編集できます。</p>`}</section>` : ''}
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

  /**
   * 追加・スキャン・編集のシート。狭い幅では画面の下から出し（上につまみ）、広い幅の追加・スキャンは真ん中のダイアログにする。後ろを暗くし、押すと閉じる。
   */
  function repoSheetView() {
    const kind = sheetKind();
    if (!kind) return nothing;
    const dlg = wide();
    const body = kind === 'add' ? addForm() : kind === 'scan' ? scanForm() : editForm(rowByName(state.repoSel), 'sheet');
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
    const dlg = t.closest('[data-repo-dialog]');
    if (dlg) { openDialog(dlg.dataset.repoDialog); return true; }
    const cl = t.closest('[data-repo-clone]');
    if (cl) { cloneRepo(cl.dataset.repoClone); return true; }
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

  /** Esc。追加・スキャン、狭い幅の編集のシートの順に閉じる。閉じたら true。画面そのものは「‹」か戻るで閉じる。 */
  function reposEscape() {
    if (!state.reposOpen) return false;
    if (state.repoDialog) { closeDialog(); return true; }
    if (sheetKind() === 'edit') { closeEdit(); return true; }
    return false;
  }

  return { reposView, repoSheetView, setRepos, reposClick, reposInput, reposChange, reposSubmit, reposEscape };
}
