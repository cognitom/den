// コンソールの「リポジトリ」の画面（#1204）。レールの「リポジトリ」（view-rail.js）で、本文の代わりに開く。panel/panel.js から使う。
// リポジトリごとに 1 枚のカードを並べ、全員の様子（マージ権、対応中、返事待ち、直近の記録）を見て、スイッチでオン・オフする。
// - 並びは開いたときに決め、開いている間は動かさない（order）。後から増えたリポジトリと担当は、後ろに足す。
// - ペインを並べる幅では、列を下まで埋めてから次の列へ進み、入らない列は横に送る。1 列の幅では縦に並べる（panel.css の .rpcards）。
// - カードの歯車でリポジトリの設定を、見出しのボタンで追加・スキャン・ひと眠り（全員）を開く。どれもペインを並べる幅では真ん中のダイアログ、1 列の幅では下からのシート。
// den のコンソールのツール（list_repos・list_activity・add_repo・preview_scan・edit_repo・clone_repo・ask_nap_all）をインターフェースで呼ぶ。
// 文脈（ctx）を受けて関数を返す。ほかのモジュールの関数は、使うときに ctx から読む。
import { html, nothing } from 'lit-html';
import { live } from 'lit-html/directives/live.js';
import { repeat } from 'lit-html/directives/repeat.js';
import { MERGE_MODES, mergeOf } from './apply.js';
import { $, FULL_NAME, STATE_LABEL, afterNextRender, byId, fullName, isBusy, isOn, label, latestOnly, membersOf, normRepo, rel, set, settingsFail, state } from './common.js';
import { BELL_SVG, FOLDER_SVG, GEAR_SVG, ISSUE_SVG, KEY_SVG, MEMBERS_SVG, MORE_SVG, PLUS_SVG, SEARCH_SVG, WORKING_SVG, tagSvg } from './icons.js';

/** リポジトリの画面の状態の初めの形。panel.js の store に足す。 */
export const REPOS_STATE = {
  reposOpen: false, // リポジトリの画面を開いているか
  repoList: null, // list_repos の結果 { repos, groups }。まだ読んでいなければ null
  repoListErr: '', // 一覧を読めなかった理由
  repoActivity: null, // list_activity の結果 { by: 人格の id ごとの { working, last }, rev（読んだときのホームのリビジョン） }。まだ読んでいなければ null
  repoSel: null, // 設定を開いている項目の短縮名
  repoDraft: null, // 設定の下書き { emoji, display_name, group, branches, excludedDirs }。branches はマージを許すブランチ、excludedDirs は対象外フォルダの欄の文（1 行に 1 つ。欄を変えるまでは null）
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
  reposMenu: false, // ヘッダーの「⋯」のメニューを開いているか
  napAllAsk: false, // 「ひと眠り（全員）」の確認を出しているか
  napAllBusy: false, // ask_nap_all を呼んでいる間
};

/** この画面の上に出すもの（追加・スキャン・設定・ひと眠り（全員）の確認と「⋯」のメニュー）を閉じた形。下書き（追加のフィールド、探す場所、スキャンの結果）は残す。 */
const SHEETS_CLOSED = { repoSel: null, repoDraft: null, repoEditErr: '', repoDialog: null, repoAddErr: '', repoScanErr: '', reposMenu: false, napAllAsk: false };
/** 閉じたときに戻す、その場だけのもの（リポジトリを替えたときも。panel.js の SCOPE_RESET）。 */
export const REPOS_CLOSED = { reposOpen: false, ...SHEETS_CLOSED };

/** 直近の記録と対応中を読めなかったときに、次に読むまで空ける間と、読み直す間隔の下限（issue-log.js と同じ）。 */
const WAIT = 10e3, MIN_GAP = 3e3;

const arr = v => (Array.isArray(v) ? v : []);
/** マージを許すブランチと対象外フォルダの欄（1 行に 1 つ）を、den に送る形にする。前後の空白と空の行と重なりを除く（den の repos.ts と同じ）。 */
const lineList = text => [...new Set(String(text).split('\n').map(s => s.trim()).filter(Boolean))];
/** 表示する絵文字。空と、den が使わない ZWJ を含む絵文字は 💻（den の表示と同じ）。 */
const emojiOf = r => (!r.emoji || r.emoji.includes('‍') ? '💻' : r.emoji);
/** 保存先の名前（最後のディレクトリ名）。 */
const baseOf = path => String(path).replace(/\/+$/, '').split('/').pop() || String(path);
/** 表示名。空なら保存先の名前。 */
const repoTitle = r => r.display_name || baseOf(r.path);
/** リポジトリ名から先に入れておく保存先。名前がまだなければ空。 */
const dirFor = repo => {
  const name = normRepo(repo).split('/')[1];
  return name ? `~/projects/${name}` : '';
};
/** 前に決めた並び（鍵の配列）を保って now を並べる。前にないものは、now の順で後ろに足す。返すのは新しい並び。 */
const keepOrder = (old, now) => [...old.filter(k => now.includes(k)), ...now.filter(k => !old.includes(k))];

export function createViewRepos(ctx) {
  /** シートを真ん中のダイアログにするか（ペインを並べる幅）。 */
  const wide = () => state.cols > 1;
  const rowByName = name => (state.repoList ? state.repoList.repos.find(r => r.name === name) ?? null : null);
  const draftOf = r => ({ emoji: r.emoji, display_name: r.display_name, group: r.group ?? null, branches: arr(r.merge_branches).join('\n'), excludedDirs: null });
  /** 対象外フォルダの欄を変えたか。人格も変えるので、変えたときだけ送る（開いている間に人格が変えた値を、古い値で上書きしない）。 */
  const dirsChanged = (r, d) => d.excludedDirs !== null && lineList(d.excludedDirs).join('\n') !== arr(r.excluded_dirs).join('\n');
  const changed = (r, d) => d.emoji.trim() !== r.emoji || d.display_name.trim() !== r.display_name || d.group !== (r.group ?? null) || lineList(d.branches).join('\n') !== arr(r.merge_branches).join('\n') || dirsChanged(r, d);

  /* ---------- 開く・閉じる ---------- */
  /** カードの並び（短縮名）と、カードの中の人格の並び（短縮名 → 人格の id）。開くと決め直す。 */
  let order = [], people = new Map();

  /**
   * リポジトリの画面を開け閉めする。開くと一覧を読み直し、並びを決め直す。重ねたドロワーと、設定・通知・レポートの画面は閉じる。
   * 履歴には層として積まず、レールの表示（アドレスの view）から開け閉めを決める（view-rail.js の showPage、address.js の applyEntry）。
   * 戻る・進むで着いた項目に合わせるとき（keepDrawer）は、その項目が開いたドロワーを閉じない。
   */
  function setRepos(open, { keepDrawer = false } = {}) {
    if (open === state.reposOpen) return;
    if (!open) return set(REPOS_CLOSED);
    if (state.drawerOpen && !keepDrawer) ctx.setDrawer(false, { record: false });
    ctx.closeSettings();
    if (state.inboxOpen) ctx.setInbox(false, { record: false });
    if (state.reportOpen) ctx.setReport(false, { record: false });
    order = [];
    people = new Map();
    set({ reposOpen: true, accountOpen: false });
    loadRepos();
  }

  /** この画面の上に、設定の画面（保存とバックアップなど）を開いた。進むで開いたときは、出しているシートが上に残るので閉じる。 */
  function closeRepoSheets() {
    if (state.reposOpen) set(SHEETS_CLOSED);
  }

  let listKey = null; // 一覧を読み始めたときの、人格の一覧の顔ぶれ（rosterKey）
  /** 人格の一覧の顔ぶれと、リポジトリの設定で変わる項目。ほかのコンソールやターミナルで、リポジトリか人格を足した・消した・設定を変えたら変わる。状態と記録では変わらない。つなぎ直したときも変える。 */
  const rosterKey = () => JSON.stringify([linkGen, ...state.personas.map(p => [p.id, p.emoji, p.display_name, p.repo_group ?? null].join('\n')).sort()]);

  /** 一覧を読む。設定を開いている項目が一覧から消えたら、設定を閉じる。 */
  const startLoad = latestOnly();
  async function loadRepos() {
    if (!ctx.port) return;
    const current = startLoad();
    listKey = rosterKey();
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

  /* ---------- 直近の記録と対応中 ---------- */
  let reading = null; // 読んでいる途中の読み { link }。これと違う読みの結果は当てない
  let nextAt = 0; // この時刻までは読まない（間隔の下限と、読めなかった後の間）
  let failed = false; // 最後の読みが失敗したか
  let wake = null; // 待ちが明けたときに描き直す予定
  // 変化の通知をつなぎ直した回数。つなぎ直したら、返ってこない読みと読めなかった後の間を待たずに読む
  let linkGen = 0, linkWas = null;

  /** 描き直した後に呼ぶ。画面を開いていて、人格の顔ぶれが変わっていればリポジトリの一覧を、ホームのリビジョン（home.js の homeRev）が変わっていれば記録と対応中を読み直す。 */
  function syncRepos() {
    if (state.link === 'live' && linkWas !== null && linkWas !== 'live') { linkGen++; nextAt = 0; }
    linkWas = state.link;
    if (reading && reading.link !== linkGen) reading = null;
    if (state.reposOpen && state.phase === 'ready' && rosterKey() !== listKey) loadRepos();
    const rev = ctx.homeRev();
    if (!state.reposOpen || reading || !ctx.port || rev === null || state.repoActivity?.rev === rev) return;
    const wait = nextAt - Date.now();
    if (wait > 0) {
      clearTimeout(wake);
      wake = setTimeout(() => set({}), wait + 10);
      return;
    }
    readActivity(rev);
  }

  async function readActivity(rev) {
    const mine = reading = { link: linkGen };
    nextAt = Date.now() + MIN_GAP;
    let next = null;
    try {
      const p = (await ctx.port.call('list_activity', {})).payload;
      next = { by: Object.fromEntries(arr(p?.personas).map(x => [x.id, x])), rev };
    } catch {
      // 前に読めた分は出したままにし、待ってから読み直す
    }
    if (reading !== mine) return;
    reading = null;
    failed = !next;
    if (failed) nextAt = Date.now() + WAIT;
    set(next ? { repoActivity: next } : {});
  }

  /* ---------- リポジトリの設定 ---------- */
  /** 設定を開く。フォーカスはシートそのものに置く（入力フィールドには移さない）。 */
  function openEdit(name) {
    const r = rowByName(name);
    if (!r) return;
    set({ repoSel: name, repoDraft: draftOf(r), repoEditErr: '' });
    afterNextRender(() => $('repoSheet')?.focus({ preventScroll: true }));
  }

  /** 設定を閉じる。開いた歯車にフォーカスを戻す。 */
  function closeEdit() {
    const name = state.repoSel;
    set({ repoSel: null, repoDraft: null, repoEditErr: '' });
    afterNextRender(() => document.querySelector(`[data-repo-edit="${CSS.escape(name ?? '')}"]`)?.focus({ preventScroll: true }));
  }

  const pickGroup = g => { if (state.repoDraft && !state.repoSaving) set({ repoDraft: { ...state.repoDraft, group: g }, repoEditErr: '' }); };

  /** 保存して閉じる。変わっていなければ書かない。 */
  async function saveEdit() {
    const r = rowByName(state.repoSel), d = state.repoDraft;
    if (!r || !d || state.repoSaving) return;
    if (!changed(r, d)) return closeEdit();
    set({ repoSaving: true, repoEditErr: '' });
    try {
      const row = (await ctx.port.call('edit_repo', { name: r.name, emoji: d.emoji.trim(), display_name: d.display_name.trim(), group: d.group, merge_branches: lineList(d.branches), ...(dirsChanged(r, d) ? { excluded_dirs: lineList(d.excludedDirs) } : {}) })).payload || {};
      const next = { ...r, ...row };
      set({ repoSaving: false });
      putRow(next);
      if (state.repoSel === r.name) closeEdit();
      ctx.toast(`${repoTitle(next)} を保存しました`);
    } catch (error) {
      const text = settingsFail(error, '保存');
      set({ repoSaving: false });
      // 待つ間に閉じていたら、通知に出す
      if (state.repoSel === r.name) set({ repoEditErr: text });
      else ctx.toast(text);
    }
  }

  /* ---------- オン・オフ ---------- */
  /**
   * スイッチの形。呼んでいる間（actions.js の runningOf）は、押した先の形を先に見せる。
   * エラーの人格はオフの形にし、押すとオンにし直す（common.js の STATE_ACT と同じ）。
   */
  const switchOn = p => (ctx.runningOf(p.id, 'turn_on') ? true : ctx.runningOf(p.id, 'turn_off') ? false : p.state === 'online' || p.state === 'starting');

  /** スイッチを押せないか。呼んでいる間と、接続中の人格。キーで押したフォーカスを残すため、disabled にせず aria-disabled にする。 */
  const switchLocked = p => isBusy(p.id) || p.state === 'starting';

  function flip(id) {
    const p = byId(id);
    if (p && !switchLocked(p)) ctx.personaAct(switchOn(p) ? 'turn_off' : 'turn_on', id);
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
  /** 追加・スキャンを開いたボタン。1 列の幅のスキャンは「⋯」のメニューの中にあるので、閉じたら「⋯」に戻す。 */
  const openerOf = kind => $(kind === 'add' ? 'repoAddOpen' : wide() ? 'repoScanOpen' : 'reposMore');

  /** 追加・スキャンを開く。フォーカスはシート（ダイアログ）そのものに置き、入力フィールドには移さない（スマホで開いた途端にキーボードを出さない）。 */
  function openDialog(kind) {
    set({ repoDialog: kind, reposMenu: false, repoAddErr: '', repoScanErr: '' });
    afterNextRender(() => { const el = $('repoSheet'); if (el) el.focus({ preventScroll: true }); });
  }

  /**
   * 追加・スキャンを閉じる（「キャンセル」「閉じる」・外を押す・Esc）。追加のフィールドは、追加している間に閉じても追加を続け、終わったら知らせる。
   * スキャンから追加している間は、スキャンを開いたままにする（戻る・レールで画面ごと閉じたときは、追加を裏で続け、結果は次に開いたときに出す）。
   * clear なら（スキャンの「閉じる」）、出していた結果を片付ける。開いたボタンにフォーカスを戻す。
   */
  function closeDialog({ clear = false } = {}) {
    if (state.repoScanAdding && state.repoDialog === 'scan') return;
    const kind = state.repoDialog;
    set({ repoDialog: null, ...(clear ? { repoScanDone: null } : {}) });
    afterNextRender(() => { const b = kind && openerOf(kind); if (b) b.focus({ preventScroll: true }); });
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
    // スキャンを開いていなければ（戻る・レールで離れた後）、追加のフィールドと同じく知らせる
    if (!(state.reposOpen && state.repoDialog === 'scan')) {
      const parts = [names.length ? `${names.length} 件追加しました` : '', failed.length ? `${failed.length} 件追加できませんでした` : ''].filter(Boolean);
      ctx.toast(`スキャンから ${parts.join('、')}`);
    }
  }

  /* ---------- 描画 ---------- */
  /**
   * リポジトリの画面。バーに「☰」（レールを並べていない幅）、「リポジトリ」、オンラインの人数、右に「追加」「スキャン」「⋯」。その下にカード。
   * 1 列の幅では、「追加」はアイコンだけにし、「スキャン」は「⋯」のメニューに入れる。
   */
  function reposView() {
    const menu = ctx.drawerButton();
    const online = state.personas.filter(p => p.state === 'online').length;
    return html`<div class="rview rsview" id="repos">
      <div class="rhead${menu ? '' : ' nomenu'}" id="reposHead">
        ${menu}<h1 class="rtitle ibt">リポジトリ</h1><span class="hlive" title="${`オンラインの人格 ${online}`}"><i aria-hidden="true"></i>${`オンライン ${online}`}</span>
        <button type="button" class="btn rtool radd" id="repoAddOpen" data-repo-dialog="add" aria-haspopup="dialog" aria-label="追加" title="追加">${PLUS_SVG}${wide() ? html`<span>追加</span>` : ''}</button>
        ${wide() ? html`<button type="button" class="btn rtool" id="repoScanOpen" data-repo-dialog="scan" aria-haspopup="dialog">${SEARCH_SVG}<span>スキャン</span></button>` : ''}
        <div class="rhmenu" id="reposMenuBox">
          <button type="button" class="iconbtn" id="reposMore" data-repos-menu aria-haspopup="menu" aria-expanded="${state.reposMenu}" aria-controls="reposMenu" aria-label="そのほかの操作" title="そのほかの操作">${MORE_SVG}</button>
          <div class="dmenu pmenu rhmenu-list" id="reposMenu" role="menu" aria-label="そのほかの操作" ?hidden=${!state.reposMenu}>
            ${wide() ? '' : html`<button type="button" role="menuitem" id="repoScanOpen" data-repo-dialog="scan" aria-haspopup="dialog">スキャン</button>`}
            <button type="button" role="menuitem" id="napAllOpen" data-nap-all-ask aria-haspopup="dialog" ?disabled=${state.napAllBusy}>ひと眠り（全員）</button>
          </div>
        </div>
      </div>
      ${state.repoListErr ? html`<div class="rerr" role="alert"><span>${state.repoListErr}</span><button type="button" class="btn sm" data-repo-retry>読み直す</button></div>` : ''}
      ${cards()}
    </div>`;
  }

  /** カードの並び。人格の一覧とリポジトリの一覧が届いてから、左のリポジトリの一覧と同じ順（オンラインの人格のいるものが先）に並べる。人格のいないものは後ろ。 */
  function cards() {
    const list = state.repoList;
    if (!list || state.phase === 'loading') return state.repoListErr ? '' : html`<p class="none rempty">読み込んでいます…</p>`;
    if (!list.repos.length) return html`<p class="none rempty">リポジトリはまだありません。「追加」か「スキャン」で追加してください。</p>`;
    const names = list.repos.map(r => r.name);
    order = keepOrder(order, keepOrder(ctx.drawerRepos().map(r => r.repo).filter(n => names.includes(n)), names));
    return html`<div class="rpbox"><ul class="rpcards${wide() ? ' cols' : ''}" id="repoList">${repeat(order.map(rowByName), r => r.name, card)}</ul></div>`;
  }

  /** カード 1 枚。上の段にリポジトリと、設定の歯車、イシューとメンバーの画面へのリンク（ローカルになければ開ける画面がないので出さない）。下の段に 1 人 1 行。 */
  function card(r) {
    const title = repoTitle(r);
    const link = (view, icon, text) => html`<a class="rplink" href="${ctx.repoUrlOf(r.name, view)}" data-nav-view="${view}" data-nav-repo="${r.name}" aria-label="${`${title} の${text}`}"><span aria-hidden="true">${icon}</span>${text}</a>`;
    const ids = membersOf(r.name).length ? keepOrder(people.get(r.name) ?? [], ctx.rowsOf(membersOf(r.name)).map(p => p.id)) : [];
    people.set(r.name, ids);
    return html`<li class="rpcard" data-repo-card="${r.name}">
      <div class="rptop">
        <span class="rem" aria-hidden="true">${emojiOf(r)}</span>
        <div class="rpid">
          <div class="rpname"><h2 title="${title}">${title}</h2><button type="button" class="iconbtn rpgear" data-repo-edit="${r.name}" aria-haspopup="dialog" aria-label="${`${title} の設定`}" title="設定">${GEAR_SVG}</button></div>
          <p class="rpmeta" title="${r.repo}">${tagSvg('github')}<span>${r.repo}</span></p>
          <p class="rpmeta" title="${r.path}">${FOLDER_SVG}<span>${r.path}</span></p>
        </div>
        ${r.present ? html`<div class="rplinks">${link('issues', ISSUE_SVG, 'イシュー')}${link('members', MEMBERS_SVG, '担当')}</div>` : ''}
      </div>
      <ul class="rppeople">${r.present && ids.length ? repeat(ids.map(byId), p => p.id, person) : absent(r, title)}</ul>
    </li>`;
  }

  /** 人格のいないリポジトリの行。ローカルになければ「クローン」を、クローンもできない（保存先にディレクトリでないものがある）ときは理由を出す。追加やクローンの直後で、メインがまだ一覧に届いていなければ名前だけ。 */
  function absent(r, title) {
    if (r.present) return html`<li class="rprow off"><div class="rpwho"><div class="rpl1"><span class="rpn">メイン</span></div><div class="rpl2"></div></div></li>`;
    const cloning = state.repoCloning.includes(r.name);
    return html`<li class="rprow off">
      <div class="rpwho"><div class="rpl1"><span class="rpn">メイン</span></div><div class="rpl2 miss${r.blocked ? ' blocked' : ''}">${r.blocked ? `ローカルにありません。保存先に${r.blocked}` : 'ローカルにありません'}</div></div>
      ${r.blocked ? '' : html`<button type="button" class="btn sm rclone" data-repo-clone="${r.name}" aria-busy=${cloning ? 'true' : nothing} ?disabled=${cloning} aria-label="${`${title} をクローン`}">${cloning ? html`<span class="zspin" aria-hidden="true"></span>クローンしています` : 'クローン'}</button>`}
    </li>`;
  }

  /** 人格 1 人の行。1 行目に名前、エラー、マージ権の鍵、対応中の番号、返事待ち。2 行目に直近の記録。右に記録の時刻とスイッチ。高さは、どの状態でも同じ。 */
  function person(p) {
    const act = state.repoActivity?.by[p.id] ?? null;
    const merge = mergeOf(state.merges, p);
    const mode = MERGE_MODES.find(m => m.key === merge.mode)?.label;
    const nums = isOn(p) ? arr(act?.working).map(w => `#${w.number}`) : [];
    const working = nums.join(' ');
    // 3 件以上なら、1 件目と残りの数にする（名前を押しつぶさない。全部の番号は title に出す）
    const shown = nums.length > 2 ? `${nums[0]} +${nums.length - 1}` : working;
    const on = switchOn(p);
    const last = act?.last ?? null;
    const text = last ? last.text : state.repoActivity ? '記録はまだありません' : failed ? '記録を読み込めませんでした' : '';
    return html`<li class="rprow${isOn(p) ? '' : ' off'}" data-repo-person="${p.id}">
      <div class="rpwho">
        <div class="rpl1">
          <span class="rpn" title="${label(p)}">${label(p)}<span class="vhide">${`（${STATE_LABEL[p.state] || p.state}）`}</span></span>
          ${p.state === 'error' ? html`<span class="rperr" aria-hidden="true">エラー</span>` : ''}
          ${merge.mode === 'none' ? '' : html`<span class="rpkey" role="img" aria-label="${`マージ権 ${mode}`}" title="${`マージ権 ${mode}`}">${KEY_SVG}</span>`}
          ${working ? html`<span class="rpwork" title="${`対応中 ${working}`}"><span class="rpflag" role="img" aria-label="対応中">${WORKING_SVG}</span><span class="rpnums">${shown}</span></span>` : ''}
          ${p.awaiting_reply ? html`<span class="rpwait"><span aria-hidden="true">${BELL_SVG}</span>返事待ち</span>` : ''}
        </div>
        <div class="rpl2" title=${text || nothing}>${text}</div>
      </div>
      ${last ? html`<span class="rptime">${rel(last.at)}</span>` : ''}
      <button type="button" class="sswitch" role="switch" aria-checked="${on}" data-repo-switch="${p.id}" aria-label="${fullName(p)}" aria-disabled=${switchLocked(p) ? 'true' : nothing}><span class="sknob"></span></button>
    </li>`;
  }

  /** リポジトリの設定のフォーム。見出し、絵文字と表示名、グループ、マージを許すブランチ、対象外フォルダ。 */
  function editForm(r) {
    const d = state.repoDraft || draftOf(r);
    const excludedDirs = d.excludedDirs ?? arr(r.excluded_dirs).join('\n');
    const busy = state.repoSaving;
    const list = state.repoList ? state.repoList.groups : [null];
    const groups = list.includes(r.group ?? null) ? list : [...list, r.group];
    return html`<form class="redit" id="repoEditForm" novalidate>
      <h2 class="rettl" id="repoEditTitle"><span class="rem" aria-hidden="true">${emojiOf(r)}</span><span>${`${repoTitle(r)} の設定`}</span></h2>
      <div class="rfields">
        <label class="field rfemoji"><span>絵文字</span><input id="repoEmoji" type="text" .value=${live(d.emoji)} placeholder="💻" autocomplete="off" ?disabled=${busy}></label>
        <label class="field"><span>表示名</span><input id="repoDisplay" type="text" .value=${live(d.display_name)} placeholder="${`${baseOf(r.path)}（空なら保存先の名前）`}" autocomplete="off" ?disabled=${busy}></label>
      </div>
      <div class="field"><span id="repoGroupLabel">グループ（Claude のプロファイル）</span>
        <div class="rchips" role="radiogroup" aria-labelledby="repoGroupLabel">${groups.map(g => html`<button type="button" class="rchip" role="radio" aria-checked="${(g ?? null) === d.group}" data-repo-group="${g ?? ''}" ?disabled=${busy}>${g ?? '既定'}</button>`)}</div>
      </div>
      <label class="field"><span>マージを許すブランチ</span><textarea id="repoBranches" class="rlines" rows="${Math.max(1, d.branches.split('\n').length)}" wrap="off" .value=${live(d.branches)} placeholder="空ならすべてのブランチ" autocomplete="off" autocapitalize="off" spellcheck="false" ?disabled=${busy}></textarea></label>
      <label class="field"><span>PR の対象外フォルダ</span><textarea id="repoExcludedDirs" class="rlines" rows="${Math.max(1, excludedDirs.split('\n').length)}" wrap="off" .value=${live(excludedDirs)} placeholder="空なら test と tests" autocomplete="off" autocapitalize="off" spellcheck="false" ?disabled=${busy}></textarea></label>
      ${state.repoEditErr ? html`<p class="err" role="alert">${state.repoEditErr}</p>` : ''}
      <div class="rbtns">
        <button type="button" class="btn" id="repoCancel" data-repo-cancel>キャンセル</button>
        <button type="submit" class="btn primary" id="repoSave" ?disabled=${busy}>${busy ? '保存しています…' : '保存'}</button>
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

  /** 開いているシート（ダイアログ）の内容の種類。追加・スキャンを開いていればそれ、リポジトリの設定を開いていれば 'edit'。なければ null。 */
  function sheetKind() {
    if (!state.reposOpen) return null;
    return state.repoDialog ?? (rowByName(state.repoSel) ? 'edit' : null);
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
    set({ reposMenu: false, napAllAsk: true });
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
   * 追加・スキャン・リポジトリの設定のシートと、「ひと眠り（全員）」の確認。
   */
  function repoSheetView() {
    return html`${editSheetView()}${napAllView()}`;
  }

  /**
   * 追加・スキャン・リポジトリの設定のシート。1 列の幅では画面の下から出し（上につまみ）、ペインを並べる幅では真ん中のダイアログにする。後ろを暗くし、押すと閉じる。
   */
  function editSheetView() {
    const kind = sheetKind();
    if (!kind) return nothing;
    const dlg = wide();
    const body = kind === 'add' ? addForm() : kind === 'scan' ? scanForm() : editForm(rowByName(state.repoSel));
    const title = { add: 'repoAddTitle', scan: 'repoScanTitle', edit: 'repoEditTitle' }[kind];
    return html`<div class="sheetback" data-repo-close-sheet></div>
      <section class="sheet rsheet${dlg ? ' rdlg' : ''} rs-${kind}" id="repoSheet" role="dialog" aria-modal="true" aria-labelledby="${title}" tabindex="-1">
        ${dlg ? '' : html`<div class="sgrab" aria-hidden="true"></div>`}
        ${body}
      </section>`;
  }

  /* ---------- 操作の受け口（panel.js の document の受け手から呼ぶ） ---------- */
  /** click。リポジトリの画面のものを受けたら true。カードの「イシュー」「担当」のリンクは view-rail.js の railClick が受ける。 */
  function reposClick(e) {
    const t = e.target;
    if (!state.reposOpen) return false;
    const sw = t.closest('[data-repo-switch]');
    if (sw) { flip(sw.dataset.repoSwitch); return true; }
    // ヘッダーの「⋯」のメニューと、「ひと眠り（全員）」の確認
    if (t.closest('[data-repos-menu]')) { set({ reposMenu: !state.reposMenu }); return true; }
    if (t.closest('[data-nap-all-ask]')) { askNapAll(); return true; }
    if (t.closest('[data-nap-all-close]')) { closeNapAll(); return true; }
    if (t.closest('[data-nap-all-go]')) { confirmNapAll(); return true; }
    const dlg = t.closest('[data-repo-dialog]');
    if (dlg) { openDialog(dlg.dataset.repoDialog); return true; }
    const cl = t.closest('[data-repo-clone]');
    if (cl) { cloneRepo(cl.dataset.repoClone); return true; }
    const ed = t.closest('[data-repo-edit]');
    if (ed) { openEdit(ed.dataset.repoEdit); return true; }
    const g = t.closest('[data-repo-group]');
    if (g) { pickGroup(g.dataset.repoGroup || null); return true; }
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
    if (id === 'repoBranches' || id === 'repoExcludedDirs') {
      if (state.repoDraft) set({ repoDraft: { ...state.repoDraft, [id === 'repoBranches' ? 'branches' : 'excludedDirs']: value }, repoEditErr: '' });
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

  /** Esc。「ひと眠り（全員）」の確認、追加・スキャン、リポジトリの設定の順に閉じる。閉じたら true。 */
  function reposEscape() {
    if (!state.reposOpen) return false;
    if (state.napAllAsk) { closeNapAll(); return true; }
    if (state.repoDialog) { closeDialog(); return true; }
    if (sheetKind() === 'edit') { closeEdit(); return true; }
    return false;
  }

  return { reposView, repoSheetView, setRepos, closeRepoSheets, syncRepos, reposClick, reposInput, reposChange, reposSubmit, reposEscape };
}
