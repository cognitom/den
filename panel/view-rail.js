// コンソールのリポジトリの画面（/r/<短縮名> と、ホームの /。#1152）の枠。左端のレール、リポジトリの一覧、中身を置く場所と、その表示のアドレス。
// - レールで、ホーム・通知・リポジトリ・イシュー・担当・レポートを選ぶ。「担当」は、コードではメンバー（members）と呼ぶ（担当は、メインから分けた人格も指すため。#1205）。イシューとメンバー（軸）では、レールの右にリポジトリの一覧を出し、選んだリポジトリの中身を出す。
// - 並べられる幅（panel.js の dockable）では、一覧の見出しのピンで、一覧をレールの右に並べたままにするか（state.repoPin）を切り替える。固定はどの画面でも効き、画面を移っても保つ（#1292）。固定していないときと、それより狭い幅では、☰ で一覧を重ねて出す。開いている項目をレールでもう一度押しても、☰ と同じ（#1261）。
//   レールは、開いた Fold の幅（panel.js の docked）からいつも左に並べる。もっと狭い幅では、一覧と一緒に重ねて出す。
// - 表示はアドレスに /r/<短縮名>?view=<表示>&issue=<番号>&at=<記録の seq>&of=<人格の id> で載せ、レールか一覧で選ぶたびに履歴に積む。view がなければ、最後に見た軸で開く。
//   at と of は、詳細を開いている記録（view-record.js）。of はメインなら省く。
//   イシューの一覧で「完了」を選んでいれば list=done も載せる（読み直しても同じ一覧を出す）。スイッチでは履歴に積まず、今の項目を置き換える。
//   「プラン」で「外から」のシートを開いていれば ext=1 も載せる。開くと履歴に積む。
//   at のない of は、メンバーで見せる人格の列（リンクと、前の人格の画面のアドレス /p/<id> から来たとき）。見せたら外す。
//   / で開いたときはまだリポジトリを選んでいない。ホーム・通知・リポジトリ・レポートは /?view=<表示> のままにし、軸を選んだら一覧の先頭のリポジトリを出す。
// - ホーム・通知・リポジトリ・レポートは home.js・view-inbox.js・view-repos.js・view-report.js が描く。ホームのほかは履歴の層として積まず、アドレスの view から決める。
// 文脈（ctx）を受けて関数を返す。ほかのモジュールの関数は、使うときに ctx から読む。
import { html, nothing } from 'lit-html';
import { keyed } from 'lit-html/directives/keyed.js';
import { repeat } from 'lit-html/directives/repeat.js';
import { $, AXES, STATE_LABEL, SUPPORT_REPO, afterNextRender, byId, isOn, repoOf, scopedTo, set, state, webPage } from './common.js';
import { BELL_SVG, BUOY_SVG, DOC_SVG, FOLDER_SVG, GEAR_SVG, ISSUE_SVG, KEY_SVG, LIST_SVG, MEMBERS_SVG, PIN_SVG, tagSvg } from './icons.js';
import { supportOf } from './support.js';
import { readAt } from './zoom.js';

/** リポジトリの画面の状態の初めの形。panel.js の store に足す。 */
export const RAIL_STATE = {
  repoName: null, // 選んでいるリポジトリの短縮名。ホームでも持ち、軸に戻ったらそのリポジトリを出す。/ で開いてからまだ選んでいなければ null
  repoView: 'issues', // 選んでいる表示（ITEMS の view）
  repoIssue: null, // イシューの軸で選んだ issue か PR の番号
  repoAuto: false, // repoIssue は、人が選んだのではなく、列を並べる幅で見えている一覧の 1 件目を選んだもの（settleIssue）。アドレスには載せない
  repoIssueOpen: null, // PR の列で、本文を「続きを表示」で開いている PR の番号（view-issue.js）
  repoPull: null, // イシューの列の PR のリストで選んだ PR { repo: リポジトリの短縮名, of: 選んだ issue の番号, n: PR の番号 }。repo と of が今の repoName と repoIssue でなければ使わない（最後に更新した PR を出す）
  repoPane: null, // 1 列で出している列 { repo, of: 選んだ番号, pane: 'issue'・'pull'・'log', base: 最初の列 'issue'・'pull' }（view-issue.js）。repo と of が今のものでなければ使わない（イシューの列を出す）
  repoDone: false, // イシューの一覧に「完了」（done.js）を出しているか。false なら「プラン」
  repoExt: false, // 「プラン」で「外から」のシートを開いているか（view-work.js の extSheet）
  repoTabsAway: false, // 1 列の一覧で「外から」を一番下まで出し、下のスイッチを下へ隠しているか（view-issue.js の tabsAway）
  repoListFits: false, // 1 列の「外から」のある一覧がスクロールせず、下にスイッチの分の余白を取っているか（view-issue.js の tabsAway）
  repoMergeEdit: false, // 「プラン」で、一覧のキューの行のマージ権を設定しているか（view-work.js の mergeEditing。#1252）。リポジトリか画面か一覧を替えたときと、シートを開いたときに外す
  repoAxis: 'issues', // 最後に見た軸（保存する。persist.js）
  repoPin: true, // リポジトリの一覧を、レールの右に並べたままにするか（保存する）。並べられない幅では使わない
};
/** リポジトリの一覧の行に出す状態の丸の数の上限（2 段分）。11 人目からは出さない。 */
const DOTS_MAX = 10;
/** 選んだ番号が替わったときに外すもの。リストで選んだ PR と、1 列で出している列（view-issue.js）。 */
const UNPICK = { repoPull: null, repoPane: null };

/** レールの項目。上から順に並べる。low は、日々の作業では開かないので、上の組から外してサポートのすぐ上に置く（#1230）。 */
const ITEMS = [
  { view: 'home', label: 'ホーム', icon: tagSvg('den') },
  { view: 'inbox', label: '通知', icon: BELL_SVG },
  { view: 'repos', label: 'リポジトリ', icon: FOLDER_SVG },
  { view: 'issues', label: 'イシュー', icon: ISSUE_SVG },
  { view: 'members', label: '担当', icon: MEMBERS_SVG },
  { view: 'report', label: 'レポート', icon: DOC_SVG, low: true },
];
/** 表示の上に重ねられる層（address.js）。レールと一覧を重ねて出した層と、設定の画面、1 列のレポートの中身。 */
const OVER_LAYERS = ['drawer', 'store', 'filter', 'filters', 'logfilter', 'meeting', 'reportdoc'];
/** 通知とレポートの画面の、履歴の層の名前。 */
const PAGE_LAYERS = { inbox: 'inbox', report: 'report' };

export function createViewRail(ctx) {
  const isAxis = view => AXES.includes(view);
  /** リポジトリの一覧を、レールの右に並べているか。並べられる幅なら、どの画面でもピンで固定している間（#1292）。 */
  const listBeside = () => ctx.dockable() && state.repoPin;
  /** リポジトリの一覧を、☰ で本文の上に重ねて出せるか。重ねて出すときは、閉じている間も描く（CSS で隠す）。 */
  const listOver = () => !listBeside();
  /** 中身の左に、レールだけを並べているか（html の den-thin）。 */
  const railThin = () => ctx.docked() && !listBeside();
  /** 中身の場所（repoBody）を描くか。リポジトリのメインを出せるとき。 */
  const repoBodyShown = () => state.phase !== 'blocked' && !!scopedTo && !!byId(scopedTo);

  /* ---------- アドレス ---------- */
  /** リポジトリ repo の、表示 view のアドレス。view を省けば、開いたときに最後に見た軸になる。repo が null なら /。member は、メンバーで見せる人格の id。 */
  function repoUrlOf(repo, view = null, { done = false, ext = false, issue = null, at = null, member = null } = {}) {
    const of = at ? at.id : member;
    const q = [view && (repo !== null || view !== 'home') && `view=${view}`, done && 'list=done', ext && 'ext=1', issue !== null && `issue=${issue}`, at && `at=${at.seq}`, of && of !== repo && `of=${encodeURIComponent(of)}`].filter(Boolean).join('&');
    return `${repo === null ? '/' : `${webPage.repo}${encodeURIComponent(repo)}`}${q ? `?${q}` : ''}`;
  }
  /** 人格 id の列を見せるメンバーの画面のアドレスと、リポジトリ repo の issue（か PR）n を選んだイシューの画面のアドレス（address.js）。 */
  const memberUrl = id => repoUrlOf(repoOf(id), 'members', { member: id });
  const issueUrl = (repo, n) => repoUrlOf(repo, 'issues', { issue: n });
  /** 軸で出すリポジトリ。選んでいないか、一覧にないサポートなら、一覧の先頭（リポジトリがないか、一覧がまだ届いていなければ null）。 */
  const axisRepo = () => (state.repoName !== SUPPORT_REPO ? state.repoName : null) ?? ctx.drawerRepos()[0]?.repo ?? null;
  /** 今の表示のアドレス。 */
  const repoUrl = () => repoUrlOf(state.repoName, state.repoView, { done: state.repoDone, ext: state.repoExt, issue: state.repoAuto ? null : state.repoIssue, at: state.recordAt });

  /** アドレスの表示に state を合わせる。番号はイシューの軸、seq は軸とホームのときだけ読む。番号がなく、同じ一覧のままなら、自動で選んだもの（repoAuto）は残す。 */
  function readRepo() {
    const q = new URLSearchParams(location.search);
    const asked = q.get('view');
    const repo = location.pathname.startsWith(webPage.repo) ? decodeURIComponent(location.pathname.slice(webPage.repo.length)) : null;
    const view = ITEMS.some(i => i.view === asked) ? asked : repo === null ? 'home' : state.repoAxis;
    const issue = q.get('issue');
    const seq = isAxis(view) || view === 'home' ? readAt(q.get('at')) : null;
    // 同じ画面のまま記録を開け閉めしただけなら、列は動かさない
    if (view === 'members' && q.get('of') && !(seq !== null && repo === state.repoName && view === state.repoView)) ctx.showMember(q.get('of'));
    const done = view === 'issues' && q.get('list') === 'done', ext = view === 'issues' && q.get('ext') === '1' && !done;
    const picked = view === 'issues' && issue !== null && /^[1-9]\d{0,9}$/.test(issue) ? Number(issue) : null;
    const auto = picked === null && state.repoAuto && repo === state.repoName && view === state.repoView && done === state.repoDone && ext === state.repoExt;
    const next = auto ? state.repoIssue : picked;
    set({
      // 番号かリポジトリが替わったら、リストで選んだ PR を外し、1 列ではイシューの列から（同じ番号のまま記録を開け閉めしただけなら、そのまま）
      ...(next !== state.repoIssue || repo !== state.repoName ? UNPICK : {}),
      // マージ権の設定は、リポジトリか画面か一覧を替えたときと、「外から」のシートの項目に着いたとき（進むで）に外す
      ...(repo !== state.repoName || view !== state.repoView || done !== state.repoDone || ext ? { repoMergeEdit: false } : {}),
      repoName: repo,
      repoView: view,
      repoExt: ext,
      repoIssue: next,
      repoAuto: auto,
      repoDone: done,
      recordAt: seq !== null ? { id: q.get('of') || repo, seq } : null,
      ...(isAxis(view) ? { repoAxis: view } : {}),
    });
  }
  /** 今の表示が使う人格（リポジトリのメイン。id は短縮名と同じ）。ホームでは null。 */
  const scopeNow = () => (state.repoView === 'home' ? null : state.repoName);

  /** 戻る・進むで着いた項目のアドレスに、表示と人格を合わせる（address.js の applyEntry）。 */
  function applyRepo() {
    readRepo();
    if (scopeNow() !== scopedTo) ctx.switchTo(scopeNow());
  }
  /** 履歴の項目 d の一番下に、通知かレポートの画面の層を足したもの。inboxEntry・reportEntry は層で開け閉めを決める。 */
  function repoLayers(d) {
    const base = PAGE_LAYERS[state.repoView];
    if (!base) return d;
    return d.layer ? { ...d, under: [...(Array.isArray(d.under) ? d.under : []), base] } : { ...d, layer: base };
  }
  /** 通知・リポジトリ・レポートの表示なら、その画面を開く（履歴には積まない）。ほかなら閉じる。開いたときも、インターフェースができた後に 1 回呼ぶ（リポジトリとレポートは開くと一覧を読む）。 */
  function showPage() {
    ctx.setInbox(state.repoView === 'inbox', { record: false });
    ctx.setRepos(state.repoView === 'repos');
    ctx.setReport(state.repoView === 'report', { record: false });
  }

  /* ---------- 表示を替える ---------- */
  /** 重ねたレールと一覧、設定の画面を閉じる（履歴は呼んだ側が合わせる）。コマンドフィルターの打ちかけは残す（戻ったら続きから書ける）。 */
  function closeOver() {
    ctx.setDrawer(false, { record: false });
    ctx.setStore(false, { record: false });
    ctx.setMeeting(false, { record: false });
    ctx.setLogFilter(null, { record: false, keep: true });
  }

  /**
   * 表示 view をリポジトリ repo で開き、履歴に積む。今の表示と同じなら、上に重ねたものを閉じて見せるだけ。
   * toggle（レールの項目を押した）なら、今の画面でドロワーのほかに重ねたものがなければ、☰ と同じくリポジトリの一覧を開閉する（#1261。軸でない画面も #1294）。
   */
  function openRepoView(view, repo = isAxis(view) ? axisRepo() : state.repoName, { toggle = false } = {}) {
    if (view === state.repoView && repo === state.repoName) {
      // ドロワーのほかに重ねたもの（設定の画面、1 列のレポートの中身）
      const stacked = state.storeOpen || state.meetingOpen || state.filterPage || (view === 'report' && state.cols === 1 && !!state.rpPick);
      if (toggle && !stacked) toggleList();
      // 通知とレポートは、開いたまま呼ぶと重ねたものを閉じる（レポートは 1 列の中身から一覧にも戻る）
      else if (view === 'inbox') ctx.setInbox(true);
      else if (view === 'report') ctx.setReport(true);
      else { ctx.closeByHand(OVER_LAYERS); closeOver(); }
      return;
    }
    // 開いている記録の詳細は、軸だけを替えたなら開いたままにする
    goTo(repo, view, { at: isAxis(view) ? keptAt(repo) : null });
  }
  /** リポジトリ repo の軸へ移っても開いたままにする、記録の詳細。同じリポジトリの軸から移るときだけで、ホームで開いたもの（ほかのリポジトリの記録のこともある）は残さない。 */
  const keptAt = repo => (repo === state.repoName && isAxis(state.repoView) ? state.recordAt : null);
  /** リポジトリ repo の表示 view へ、選ぶイシュー issue と開く記録 at を決めて移り、履歴に積む。 */
  function goTo(repo, view, { issue = null, at = null } = {}) {
    ctx.viewEntry(repoUrlOf(repo, view, { issue, at }));
    closeOver();
    set({ repoName: repo, repoView: view, repoIssue: issue, repoAuto: false, repoIssueOpen: null, ...UNPICK, repoDone: false, repoExt: false, repoMergeEdit: false, recordAt: at, ...(isAxis(view) ? { repoAxis: view } : {}) });
    if (scopeNow() !== scopedTo) ctx.switchTo(scopeNow());
    showPage();
  }
  /**
   * リンクから、人格 id のリポジトリの issue（か PR）n をイシューで選ぶ。同じリポジトリのイシューにいれば、一覧はそのままで選ぶものだけを替える。
   * 開いている記録の詳細は、同じリポジトリなら残す。画面を覆う 1 列では閉じる（goMember も同じ）。
   */
  function goIssue(id, n) {
    const repo = repoOf(id), here = repo === state.repoName, at = state.cols > 1 ? keptAt(repo) : null;
    if (!here || state.repoView !== 'issues') return goTo(repo, 'issues', { issue: n, at });
    if (n === state.repoIssue && !state.repoAuto && at === state.recordAt) return;
    ctx.viewEntry(repoUrlOf(repo, 'issues', { done: state.repoDone, ext: state.repoExt, issue: n, at }));
    set({ repoIssue: n, repoAuto: false, repoIssueOpen: null, recordAt: at, ...(n === state.repoIssue ? {} : UNPICK) });
  }
  /** リンクから、人格 id の列をメンバーで見せる。 */
  function goMember(id) {
    const repo = repoOf(id), here = repo === state.repoName, at = state.cols > 1 ? keptAt(repo) : null;
    ctx.showMember(id);
    if (!here || state.repoView !== 'members' || at !== state.recordAt) goTo(repo, 'members', { at });
  }
  /** 描いた後に呼ぶ。リポジトリを選ばずに軸を出していたら（一覧が届く前に選んだ）、一覧が届いてから先頭のリポジトリを出す。 */
  function settleRepo() {
    if (state.repoName !== null || !isAxis(state.repoView) || !ctx.port) return;
    const repo = axisRepo();
    if (repo === null) return;
    set({ repoName: repo });
    ctx.switchTo(repo);
  }

  /** ☰。並べている一覧は、固定を外して閉じる。ほかは、本文の上に重ねて開く・閉じる。 */
  function toggleList() {
    if (listBeside()) set({ repoPin: false });
    else ctx.setDrawer(!state.drawerOpen);
  }
  /** 一覧の見出しのピン。固定を外したら、一覧は重ねて出したままにする（閉じるのは ☰ か外の押下）。 */
  function togglePin() {
    if (listBeside()) {
      set({ repoPin: false });
      ctx.setDrawer(true);
    } else {
      ctx.setDrawer(false);
      set({ repoPin: true });
    }
  }
  /** 通知の画面を開く（view-notify.js。ブラウザの通知を押したとき）。 */
  const openInbox = () => openRepoView('inbox');

  /** Alt と押すと画面を移るキーの位置（e.code）。Mac の Option では e.key が別の文字になるので、位置で受ける。 */
  const VIEW_KEYS = { KeyH: 'home', KeyN: 'inbox', KeyR: 'repos', KeyI: 'issues', KeyM: 'members' };
  /** キーで移るときに閉じるメニュー（押して移るときは、外の押下で閉じる。panel.js）。 */
  const MENUS_CLOSED = { feedOpen: false, personaOpen: false, recentOpen: false, modelOpen: false, mergeOpen: false, accountOpen: false, rpMonthOpen: false, flagMenu: null, reposMenu: false };
  /**
   * keydown の e を、移るキーとして受けるか。受けるなら { view, repo }（repo が null なら端で、移らない）、受けなければ null。
   * Alt+↑↓ は、軸（イシューと担当）で一覧の 1 つ上か下のリポジトリへ移る。軸はそのまま。端では止まる。一覧にないリポジトリ（サポートなど）からは、↓ で一覧の 1 件目へ移り、↑ では移らない。
   * Alt+H・N・R・I・M は、どの画面からでも、ホーム・通知・リポジトリ・イシュー・担当へ移る（#1256）。
   * どれも幅によらず効く。入力フィールドにいるとき、変換中、押し続けたキー、シートやダイアログ（aria-modal、「外から」のシート、設定の画面）を開いているときは受けない。
   * panel.js も、受けるキーをスクロールの操作とみなさないために使う。
   */
  function railKey(e) {
    const view = VIEW_KEYS[e.code], step = e.key === 'ArrowUp' ? -1 : e.key === 'ArrowDown' ? 1 : 0;
    if (!view && !step) return null;
    if (!e.altKey || e.shiftKey || e.ctrlKey || e.metaKey || e.repeat || e.isComposing) return null;
    const t = e.target;
    if (t instanceof Element && (t.closest('input, textarea, select') || t.isContentEditable)) return null;
    if (!ctx.port || state.repoExt || state.storeOpen || state.meetingOpen || state.filterPage || document.querySelector('[aria-modal="true"]')) return null;
    if (view) return { view, repo: undefined };
    if (!isAxis(state.repoView)) return null;
    const repos = ctx.drawerRepos(), at = repos.findIndex(r => r.repo === state.repoName);
    if (!repos.length) return null;
    const to = at < 0 ? (step > 0 ? repos[0] : null) : repos[at + step];
    return { view: state.repoView, repo: to ? to.repo : null };
  }
  /** 移るキーを受けたら移る。移るときは、開いているメニューを閉じる。 */
  document.addEventListener('keydown', e => {
    const k = railKey(e);
    if (!k) return;
    e.preventDefault();
    if (k.repo === null) return;
    set(MENUS_CLOSED);
    openRepoView(k.view, k.repo);
  });

  /* ---------- 描画 ---------- */
  /** レールの項目。live なら id を付ける（id は、今押せる側のレールにだけ付ける。dockRail・drawerRail）。 */
  function railItem({ view, label, icon }, live) {
    const n = view === 'inbox' ? ctx.inboxCount() : 0;
    return html`<li><a class="nvitem" id=${live ? `nav-${view}` : nothing} href="${repoUrlOf(isAxis(view) ? axisRepo() : state.repoName, view)}" data-nav-view="${view}" aria-current=${view === state.repoView ? 'page' : nothing} aria-label="${n ? `${label}（${n} 件）` : label}">
      <span class="nvic" aria-hidden="true">${icon}${n ? html`<span class="ibadge">${n > 99 ? '99+' : n}</span>` : ''}</span><span class="nvlb">${label}</span>
    </a></li>`;
  }

  /** 「設定」のすぐ上の「サポート」。押すと紹介のダイアログを開く（support.js）。サポートが人格の一覧になければ出さない。 */
  const supportItem = live => (supportOf() ? html`<button type="button" class="nvitem" id=${live ? 'navSupport' : nothing} data-support-open aria-haspopup="dialog">
      <span class="nvic" aria-hidden="true">${BUOY_SVG}</span><span class="nvlb">サポート</span>
    </button>` : '');

  /** 一覧の 1 行。右端に、返事待ちがあればベルと、1 人 1 点の状態の丸（メインが先頭。1 段に 5 つ、2 段で DOTS_MAX まで）。全員がオフラインなら字を薄くする。読み上げの数は全員を数える。 */
  function repoRow(r) {
    const cur = isAxis(state.repoView) && r.repo === state.repoName;
    const people = ctx.rowsOf(r.all);
    const wait = people.some(p => p.awaiting_reply);
    const counts = Object.entries(STATE_LABEL).map(([key, label]) => [label, people.filter(p => p.state === key).length]).filter(([, n]) => n).map(([label, n]) => `${label} ${n}`);
    return html`<li><a class="nvrow${people.some(isOn) ? '' : ' off'}" href="${repoUrlOf(r.repo, state.repoAxis)}" data-nav-repo="${r.repo}" aria-current=${cur ? 'page' : nothing} aria-label="${`${r.main.display_name}（${[...counts, ...(wait ? ['返事待ち'] : [])].join('、')}）`}">
      <span class="nvemoji" aria-hidden="true">${r.main.emoji}</span><span class="nvname">${r.main.display_name}</span>
      ${wait ? html`<span class="nvwait" aria-hidden="true">${BELL_SVG}</span>` : ''}
      <span class="nvdots" aria-hidden="true">${people.slice(0, DOTS_MAX).map(p => html`<span class="dot ${p.state}"></span>`)}</span>
    </a></li>`;
  }

  /** レールの「☰」。live なら id を付ける。 */
  function railMenu(live) {
    const open = listBeside() || state.drawerOpen;
    const label = open ? '一覧を閉じる' : '一覧を開く';
    return html`<button type="button" class="nvmenu" id=${live ? 'drawerMenu' : nothing} data-open-drawer aria-controls="navRepos" aria-expanded="${open}" aria-label="${label}" title="${label}">${LIST_SVG}</button>`;
  }
  /** レールの一番下の「⚙ 設定」。live ならメニューごと（view-shell.js の settingsView）、ほかは同じ形の飾り（隠れているか、押せない側のレール）。 */
  const railSettings = live => (live ? ctx.settingsView() : html`<div class="dacct"><span class="setbtn">${GEAR_SVG}<span>設定</span></span></div>`);

  /**
   * 並べたレール。レールだけを並べているとき（den-thin）に、ドロワー（の板）の後ろに、いつも定位置で左に並べる押せるレール。
   * 板を閉じている間はこれが見えて押せる（id はこちら）。開いている間は板のレールが覆うので、押せず読み上げもしない（inert）。
   */
  function dockRail() {
    const live = !state.drawerOpen;
    return html`<nav class="nvrail nvdock" aria-label="画面" ?inert=${!live}>
      ${railMenu(live)}
      <ul class="nvitems">${ITEMS.filter(i => !i.low).map(i => railItem(i, live))}</ul>
      <ul class="nvitems nvlow">${ITEMS.filter(i => i.low).map(i => railItem(i, live))}</ul>
      ${supportItem(live)}${railSettings(live)}
    </nav>`;
  }

  /**
   * ドロワーのレール。板（.nvsheet）の中で一覧の左に置き、板と一緒に出入りする。並べたレール（dockRail）とは別の部品。
   * den-thin で板を閉じている間は隠れている（panel.css）ので、id は並べたレールに譲る。
   */
  function drawerRail() {
    const live = !railThin() || state.drawerOpen;
    return html`<nav class="nvrail" aria-label="画面">
      ${railMenu(live)}
      <ul class="nvitems">${ITEMS.filter(i => !i.low).map(i => railItem(i, live))}</ul>
      <ul class="nvitems nvlow">${ITEMS.filter(i => i.low).map(i => railItem(i, live))}</ul>
      ${supportItem(live)}${railSettings(live)}
    </nav>`;
  }

  /**
   * 左のドロワーの要素の中身。ドロワーのレールとリポジトリの一覧を、板（.nvsheet）に包んで描く。
   * レールだけを並べているとき（den-thin）は、板の前（後ろに重なる側）に並べたレールを置く。
   */
  function railView() {
    const pin = listBeside();
    const repos = ctx.drawerRepos();
    return html`${railThin() ? dockRail() : ''}<div class="nvsheet">
      ${drawerRail()}
      <section class="nvlist" id="navRepos" aria-label="リポジトリ">
        <div class="nvh"><h2>den</h2>${ctx.dockable() ? html`<button type="button" class="iconbtn rcpin" id="reposPin" data-repos-pin aria-pressed="${pin}" aria-label="固定する" title="${pin ? '固定を外す' : '固定する'}">${PIN_SVG}</button>` : ''}</div>
        <div class="dlist" id="dlist">
          ${repos.length ? html`<ul class="nvrepos">${repeat(repos, r => r.repo, repoRow)}</ul>` : html`<div class="dempty">${state.phase === 'ready' ? 'リポジトリはありません。' : '一覧はまだありません。'}</div>`}
          ${ctx.buildBlock()}
        </div>
      </section>
    </div>`;
  }

  /**
   * 軸の中身を置く場所。バーに ☰（レールを並べていない幅）とリポジトリの名前。main はリポジトリのメイン。
   * メンバーの軸では、バーを置かずにメンバーの列（view-members.js）を並べる。☰ とリポジトリの名前は、左端の出来事の列の見出しに置く（1 列では 1 人ずつ出し、☰ をその人格の見出しに置く）。
   * イシューの軸では、バーと一覧（「プラン」は view-work.js の issueList、「完了」は done.js の doneList）を 1 つの列にする。ペインを並べる幅では幅の決まった列を左に置き、その右に選んだイシューと PR の列（view-issue.js の issuePane）とログ（issue-log.js の issueLogPane）を出す。入らない幅では、横にスクロールする。1 列では一覧を幅いっぱいに出し、選んだら、その右にイシュー・PR・ログの列（view-issue.js の issueStrip）を同じ幅で並べ、横にスクロールして替える。
   * 一覧を替えたら、スクロールする要素を作り直して一番上から見せる。
   * どちらの軸でも、押した記録の詳細（view-record.js の recordPane）を、その上か右に出す。軸を替えても詳細の要素は作り直さない。
   */
  /** 一覧のスクロール。「完了」は下の端で読み足し（done.js の syncDone）、1 列では「外から」を出したら下のスイッチを隠す（view-issue.js の tabsAway）。 */
  const listScroll = e => { ctx.syncDone(e); ctx.tabsAway(); };
  const repoBody = main => html`<div class="rshell">${axisBody(main)}${ctx.recordPane()}</div>`;
  function axisBody(main) {
    // 1 列のイシューでは、右に並べた列のヘッダーにも ☰ を置き、見えている列のものだけに id を付ける（view-issue.js の paneMenu）
    const menu = state.repoView === 'issues' && state.cols === 1 ? ctx.paneMenu('list') : ctx.drawerButton();
    const done = state.repoDone;
    const lists = state.repoView === 'issues' ? html`<span class="seg bswitch" role="group" aria-label="一覧">${[['plan', 'プラン', !done], ['done', '完了', done]].map(([key, text, on]) => html`<button type="button" id="${`list-${key}`}" data-repo-list="${key}" aria-pressed="${on}">${text}</button>`)}</span>` : '';
    // 「プラン」の右端の鍵。押すと、ヘッダーを「マージ権 ｜ 完了」にして、キューの行のマージ権を設定する（#1252）
    const keyBtn = state.repoView === 'issues' && !done ? html`<button type="button" class="iconbtn rmkey" id="mergeEdit" data-merge-edit="on" aria-label="マージ権を設定する" title="マージ権を設定する">${KEY_SVG}</button>` : '';
    const head = html`${ctx.mergeEditing()
      ? html`<div class="rhead rmedit"><h1 class="rtitle ibt">マージ権</h1><button type="button" class="rdone" id="mergeEditDone" data-merge-edit="off">完了</button></div>`
      : html`<div class="rhead${menu ? '' : ' nomenu'}">${menu}<h1 class="rtitle ibt"><span aria-hidden="true">${main.emoji}</span>${main.display_name}</h1>${lists}${keyBtn}</div>`}`;
    if (state.repoView === 'members') return html`<div class="rview" id="repoBody">${ctx.membersView(main, menu)}</div>`;
    if (state.repoView !== 'issues') return html`<div class="rview" id="repoBody">${head}</div>`;
    const one = state.cols === 1;
    return html`<div class="${one ? 'rview rione' : 'rview ricols'}" id="repoBody" @scroll=${ctx.paneScroll}>
      <section class="rilist" data-pane=${one ? 'list' : nothing} aria-label="イシューの一覧">${head}<div class="ribody">${keyed(done, html`<div class="${one && state.repoListFits ? 'riscroll worksec wfit' : 'riscroll worksec'}" id="repoIssues" ?inert=${ctx.extShown()} @scroll=${listScroll}>${done ? ctx.doneList() : ctx.issueList()}</div>`)}${ctx.extSheet()}</div></section>
      ${one ? ctx.issueStrip() : html`${ctx.issuePane()}${ctx.issueLogPane()}`}
    </div>`;
  }

  /** 1 列で、選んだイシューの画面を出しているか（一覧の右に並べた列のどれかを選んでいる）。 */
  const issueOnTop = () => state.cols === 1 && state.repoView === 'issues' && state.repoIssue !== null;

  /**
   * 一覧か「外から」のシートの行（issue か PR）を押した。それを選び、履歴に積む（戻ると前に選んだものに戻る）。1 列では重ねた画面の層として積み（戻ると一覧かシートに戻る）、
   * イシューの列（PR なら PR の列）を出して、下のスイッチのその列のタブにフォーカスを移す。
   */
  function pickIssue(n) {
    if (state.cols === 1) {
      ctx.pushLayer('repoissue');
      afterNextRender(() => ($('issueTab-issue') ?? $('issueTab-pull'))?.focus({ preventScroll: true }));
    } else if (n !== state.repoIssue) ctx.viewEntry(repoUrlOf(state.repoName, 'issues', { done: state.repoDone, ext: state.repoExt, issue: n, at: state.recordAt }));
    set({ repoIssue: n, repoAuto: false, repoIssueOpen: n === state.repoIssue ? state.repoIssueOpen : null, ...(n === state.repoIssue ? {} : UNPICK), ...(state.cols === 1 ? { repoPane: null } : {}) });
  }

  /** 自動で選んだイシューを外す値。一覧を替えたときと、1 列になったとき（panel.js の onCols）に state に当てる。人が選んだものは外さない。 */
  const dropAuto = () => (state.repoAuto ? { repoIssue: null, repoAuto: false, repoIssueOpen: null } : {});
  /**
   * 描いた後に呼ぶ。列を並べる幅で何も選んでいなければ、見えている一覧（開いていれば「外から」のシート）の 1 件目を選ぶ。一覧がまだ届いていないか空なら、何もしない。
   * 人が選んだものではないので、アドレスにも履歴にも残さない。
   * 自動で選んだものが一覧からなくなったら（マージされて閉じたなど）、1 件目を選び直す。並びが変わって 1 件目でなくなっただけなら、読んでいる途中なのでそのままにする。
   */
  function settleIssue() {
    if (state.cols === 1 || state.repoView !== 'issues' || (state.repoIssue !== null && !state.repoAuto)) return;
    const list = $(state.repoExt ? 'extSheet' : 'repoIssues');
    if (state.repoAuto && (!listRead() || list?.querySelector(`[data-issue="${state.repoIssue}"]`))) return;
    const row = list?.querySelector('[data-issue]');
    if (row) set({ repoIssue: Number(row.dataset.issue), repoAuto: true, repoIssueOpen: null });
    else if (state.repoAuto) set(dropAuto());
  }
  /** 見えている一覧の内容が届いているか。den の起動直後に届く、GitHub から取得する前の空の一覧は、届いたとみなさない。 */
  const listRead = () => (state.repoDone ? state.closedIssues?.repo === state.repoName : state.work?.issues_at != null && state.work.pulls_at != null);

  /**
   * 1 列の下のスイッチの「一覧」（view-issue.js の issueTabs）。最後に見ていた一覧（シートを開いていたならシート）に戻り、押した行にフォーカスを戻す。行を押して積んだ項目にいれば（PR かログの列に移って積んだ項目も）戻るで外し、アドレスで開いたならアドレスだけを置き換える。
   * 幅を広げている間にシートを閉じたり「完了」に替えたりしていることがあるので、着いた項目のアドレスには合わせない（keep）。シートを閉じていれば、その下のシートの項目もまとめて外す。
   */
  function closeIssue() {
    const n = state.repoIssue;
    // PR かログの列に移って積んだ項目（view-issue.js の 'repopane'）にいれば、それもまとめて外す
    ctx.closeByHand(state.repoExt ? ['repopane', 'repoissue'] : ['repopane', 'repoissue', 'ext'], { keep: true });
    afterNextRender(() => ($('extSheet') ?? $('repoIssues'))?.querySelector(`[data-issue="${n}"]`)?.focus({ preventScroll: true }));
    set({ repoIssue: null, repoAuto: false, repoIssueOpen: null, ...UNPICK });
  }

  /** 一覧の最後の行を押した。「外から」のシートを開き、履歴に積む（戻ると閉じる）。 */
  function openExt() {
    ctx.pushLayer('ext');
    afterNextRender(() => $('extClose')?.focus({ preventScroll: true }));
    set({ repoExt: true, ...dropAuto() });
  }
  /**
   * シートを閉じる。開いて積んだ項目にいれば戻るで外し、1 件選んだ後ならアドレスだけを置き換える（選んだものは残す）。
   * シートの下に 1 列のイシューの画面の項目があり、その画面を「‹」で閉じた後なら、それもまとめて外す（閉じた画面を開き直さない）。
   */
  function closeExt() {
    const focused = !!$('extSheet')?.contains(document.activeElement);
    ctx.closeByHand(state.repoIssue === null || state.repoAuto ? ['ext', 'repoissue'] : 'ext', { keep: true });
    if (focused) afterNextRender(() => $('extOpen')?.focus({ preventScroll: true }));
    set({ repoExt: false, ...dropAuto() });
  }
  /** 描いた後に呼ぶ。「外から」が 0 件になったら（受け入れを呼び終えてから）閉じる。den が GitHub から issue を取得するまで（issues_at が null）は、0 件と決めずに待つ。 */
  function settleExt() {
    if (state.repoExt && state.work?.issues_at != null && state.laterBusy === null && !ctx.extShown()) closeExt();
  }
  /** Esc。シートを開いていれば閉じて true。イシューの画面の下に隠れているシートは閉じない。 */
  function extEscape() {
    if (!$('extSheet') || issueOnTop()) return false;
    closeExt();
    return true;
  }

  /**
   * 一覧のマージ権の設定に入る（on）か出る。入るときは「外から」のシートを閉じる（キューの行を見せる）。押したボタンは替わるので、替わった先のボタンにフォーカスを移す。
   * 履歴には積まない（アドレスにも載せない）。
   */
  function setMergeEdit(on) {
    if (on && state.repoExt) closeExt();
    const had = document.activeElement?.closest?.('[data-merge-edit]');
    set({ repoMergeEdit: on });
    if (had) afterNextRender(() => $(on ? 'mergeEditDone' : 'mergeEdit')?.focus({ preventScroll: true }));
  }

  /* ---------- 操作の受け口（panel.js の document の受け手から呼ぶ） ---------- */
  /** click。レールの項目と一覧の行、一覧のピン、「プラン｜完了」のスイッチ、「外から」のシートの開け閉め、PR のリストの行、1 列の下のスイッチを受けたら true。新しいタブで開く操作（修飾キー）はブラウザに任せる。 */
  function railClick(e) {
    if (e.target.closest('[data-repos-pin]')) { togglePin(); return true; }
    if (ctx.pullPickClick(e) || ctx.issueTabClick(e)) return true;
    if (e.target.closest('[data-ext-open]')) { openExt(); return true; }
    if (e.target.closest('[data-ext-close]')) { closeExt(); return true; }
    const me = e.target.closest('[data-merge-edit]');
    if (me) { setMergeEdit(me.dataset.mergeEdit === 'on'); return true; }
    const list = e.target.closest('[data-repo-list]');
    if (list) {
      // 人が選んだイシューはそのまま（一覧だけを替える）。「完了」にしたら「外から」のシートは閉じる
      const done = list.dataset.repoList === 'done';
      set({ repoDone: done, repoExt: state.repoExt && !done, ...(done !== state.repoDone ? dropAuto() : {}) });
      return true;
    }
    const el = e.target.closest('[data-nav-view], [data-nav-repo]');
    if (!el) return false;
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || !ctx.port) return true;
    e.preventDefault();
    // 重ねて出したレールと一覧は、今の表示の項目でも閉じる
    // 「リポジトリ」の画面のカードのリンクは、表示とリポジトリの両方を持つ（view-repos.js）
    // レールの軸をもう一度押したら、一覧を開閉する（openRepoView の toggle）
    if (el.dataset.navView) openRepoView(el.dataset.navView, el.dataset.navRepo, { toggle: !!el.closest('.nvrail') });
    else openRepoView(state.repoAxis, el.dataset.navRepo);
    return true;
  }

  return { listOver, railThin, repoBodyShown, repoUrl, repoUrlOf, memberUrl, issueUrl, readRepo, applyRepo, repoLayers, showPage, toggleList, openInbox, goIssue, goMember, settleRepo, railView, repoBody, pickIssue, closeIssue, dropAuto, settleIssue, settleExt, extEscape, railClick, railKey };
}
