import { render as draw, html, nothing } from 'lit-html';
import { keyed } from 'lit-html/directives/keyed.js';
import { createStore } from './store.js';
import { createWebPort } from './web-port.js';
import { readInitial, withAnswers } from './initial.js';
import { PERSIST } from './persist.js';
import {
  $, EMPTY_DRAFT, TAGS, byId, markLargeScreen, minWidthQuery, scopedTo, setScope, takeAfterRender, useStore,
} from './common.js';
import { createLoad } from './load.js';
import { createLive } from './live.js';
import { createFlow } from './flow.js';
import { createReload } from './reload.js';
import { createActions } from './actions.js';
import { createViewWork } from './view-work.js';
import { createViewIssue } from './view-issue.js';
import { createViewTeam } from './view-team.js';
import { createViewStream } from './view-stream.js';
import { createViewZoom } from './view-zoom.js';
import { createViewShell } from './view-shell.js';
import { createBubblePress } from './bubble-press.js';
import { createAddress } from './address.js';
import { REPOS_CLOSED, REPOS_STATE, createViewRepos } from './view-repos.js';
import { STORE_STATE, createViewStore } from './view-store.js';
import { FILTER_STATE, createViewFilter } from './view-filter.js';
import { MEETING_STATE, createViewMeeting } from './view-meeting.js';
import { REPORT_STATE, createViewReport } from './view-report.js';
import { INBOX_STATE, createViewInbox } from './view-inbox.js';
import { RAIL_STATE, createViewRail } from './view-rail.js';
import { MEMBERS_STATE, createViewMembers } from './view-members.js';
import { RECORD_STATE, createViewRecord } from './view-record.js';
import { NOTIFY_STATE, createViewNotify } from './view-notify.js';
import { SUPPORT_STATE, createSupport } from './support.js';
import { createFindings } from './findings.js';
import { createDone } from './done.js';
import { createIssueLog } from './issue-log.js';
import { createQuestions } from './questions.js';
import { HOME_STATE, createHome } from './home.js';
import { createLinks } from './links.js';

(() => {
  // 大きな画面のフラグ（den-large）は、幅で分ける値（WIDE、列の数）を測る前に付ける
  markLargeScreen();
  /*
   * 本文の列の数と、レールとリポジトリの一覧（左のドロワー。view-rail.js）の置き方を、ウィンドウの幅で決める。値は panel.css の :root から読む。
   * - 2 列は、本文の幅が --two-w から。それより狭い幅は 1 列。
   * - 3 列は、1 列の内容がスマホの幅を保てる本文の幅（（スマホの幅 + 左右の余白）× 3）から。レールを並べているときは、一覧も並べた分を足した幅から。
   * - レールの幅 + --rail-body-w から、いつもレールを並べる。
   * - 一覧も並べられるのは、ドロワーを除いた本文が 2 列の幅を保てる幅（ドロワーの幅 + --two-w）から。並べられる幅では、人がピンで固定している間だけ並べる（state.repoPin）。
   *   固定していないときと並べられない幅では、本文の上に重ねて出す（state.drawerOpen）。
   * 大きな画面（画面の長い辺が 1200px 以上）ではコンソールを縮めて描くので、縮めたあとの大きさで測る（minWidthQuery）。
   */
  const [WIDE, RAIL, DOCKABLE, THREE, THREE_DOCKED] = (() => {
    const css = getComputedStyle(document.documentElement);
    const px = (name, d) => parseFloat(css.getPropertyValue(name)) || d;
    const two = px('--two-w', 800), gutter = px('--gutter', 16), drawer = px('--drawer-w', 340), slim = px('--rail-slim-w', 80), phone = px('--phone-w', 360);
    const railBody = px('--rail-body-w', 760);
    const one = phone + gutter * 2;
    // レールだけを並べる幅では、レールは --rail-slim-w になる（html の den-slim）
    return [two, slim + railBody, drawer + two, one * 3, one * 3 + drawer].map(minWidthQuery);
  })();
  /** 列を並べる幅か。 */
  const wide = () => WIDE.matches;
  /** レールとリポジトリの一覧を本文の横に並べられる幅か。 */
  const dockable = () => DOCKABLE.matches;
  /** レールを本文の横に並べているか（☰ は一覧だけを開け閉めする。view-rail.js）。 */
  const docked = () => RAIL.matches;
  const colsNow = () => (!WIDE.matches ? 1 : (docked() ? THREE_DOCKED : THREE).matches ? 3 : 2);
  /** 人のスクロールの操作とみなすキー。 */
  const SCROLL_KEYS = new Set(['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End', ' ']);

  /* ---------- 状態 ----------
     保存する好みは persist.js の表（PERSIST）。 */
  const store = createStore({
    // den から来るもの（合わせ方は apply.js）
    phase: 'loading', // loading | ready | blocked
    blocked: null, // 一覧を出せない理由（PortError）
    trouble: null, // 一覧を出した後に、den からの変化の通知が切れた理由（つながったら消す）
    link: 'retrying', // den からの変化の通知のつながり（live.js）。live | retrying | down
    personas: [], daemon: null, updatedAt: null,
    startedAt: null, // 一覧の daemon.started_at
    work: null, workError: null, // list_work の結果と、取れなかった理由
    closedIssues: null, // リポジトリの画面の「完了」の一覧（list_closed_issues）。まだ読んでいなければ null（done.js）
    issueLog: null, // リポジトリの画面で選んだイシューのログ（get_issue_log）。まだ読んでいなければ null（issue-log.js）
    findings: null, // PR のレビューの指摘。{ repo, by: issue の番号ごとの { rev, rounds, failed } }（findings.js）
    questions: null, // 人格から利用者への質問・承認・連絡（表示中のリポジトリ。ホームでは全リポジトリ）。{ repo, rev, list, failed }（questions.js）
    inbox: null, // 通知の画面に並べる、全リポジトリの答えを待つ質問・承認・連絡。形は questions と同じ（questions.js）
    questionBusy: null, // 質問のカードの選択肢か、質問のカードの「取り下げる」を押して、answer_question か dismiss_question を呼んでいる質問の id
    questionDismiss: null, // 質問のカードの ✕ を押して、「取り下げる」に広げている質問の id
    zoomCopied: null, // 詳細の Bash のコマンドのフィールドで、コピーした直後（2 秒）のフィールドの id（view-zoom.js の copyPressed）
    merges: {}, // 人格ごとのマージ権の記録
    laterBusy: null, // イシューの列のヘッダーの「要検討」「キュー」「検討する」「受け入れる」を押して、set_later か advance_issue か request_review か accept_issue を呼んでいる issue の番号
    laterOver: {}, // 押した「要検討」のフラグと「受け入れ」と「進める」（apply.js の laterOf・externalOf・ownerOf）
    flagOver: {}, // メッセージの記録の seq ごとの、押した要約のフラグ { flagged, rev }（apply.js の flaggedOf）
    flagMenu: null, // 長押しで要約のフラグのメニューを開いている、メッセージの記録の seq（bubble-press.js）
    flagIn: null, // そのメニューを開いた流れの人格の id（メンバーの列では、同じメッセージが送り主と宛先の両方の列に出る）
    // 保存する好み（PERSIST）
    feedTags: TAGS,
    // その場だけのもの
    cols: 1, // 本文の列の数（1 から 3）。幅で決まる（上の colsNow）
    drawerOpen: false, // 左のドロワーを本文の上に重ねて出しているか（並べていないとき。view-rail.js の listOver）
    issueRead: 0, // イシューの詳細の本文（get_issue）を読み終えた回数。描き直しの合図だけに使う（読んだ本文は view-work.js が持つ）
    accountOpen: false, // ドロワーの「設定」のメニュー（アカウント）
    personaOpen: false, // メンバーの列の見出しの人格のメニュー（開いている列は menuOf）
    recentOpen: false, // 人格のメニューの「近日の記録」のサブメニュー（人格のメニューを開いている間だけ出す。メニューを開くたびに閉じた形から）
    modelOpen: false, // 人格のメニューの「モデル」のサブメニュー（近日の記録のサブメニューと同じ。どちらか 1 つだけ開く）
    mergeOpen: false, // メンバーの列の見出しのマージ権のメニュー（開いている列は menuOf）
    loggingOut: false, // /logout に送っている間
    pickOpen: false, // 担当を増やすシートの送るボタンの ▾ のメニュー（グループ）
    fromOpen: false, // 担当を増やすシートの「引き継ぎ元」のメニュー
    feedOpen: false, // 絞り込みのメニュー
    sheetOpen: false, // 担当を増やすシート
    sheetSeq: 0, // シートを開いた回の番号。開くたびに進める
    retireAsk: null, // おいとまの確認を出している担当の id（view-team.js）
    zoom: null, // 詳細のタイムライン（ログの行や吹き出しを押すと開く）。開いている間は { center, from, events, ... }
    splitDraft: { ...EMPTY_DRAFT }, splitErr: '',
    splitDraftMain: null, // 書きかけ（splitDraft）を書いたシートの、増やす先のメインの id。開くシートのメインが変わったら書きかけを空にする（view-team.js の setSheet）
    busy: new Set(), // 操作中の人格
    toasts: [],
    ...REPOS_STATE, // 「リポジトリ」の画面（view-repos.js）
    ...STORE_STATE, // 保存とバックアップの画面（view-store.js）
    ...FILTER_STATE, // コマンドフィルターの画面（view-filter.js）
    ...MEETING_STATE, // 会議と共有のメモリの画面（view-meeting.js）
    ...REPORT_STATE, // レポートの画面（view-report.js）
    ...INBOX_STATE, // 通知の画面（view-inbox.js）
    ...RAIL_STATE, // リポジトリの画面（/r/<短縮名>）のレールと一覧（view-rail.js）
    ...MEMBERS_STATE, // リポジトリの画面のメンバーの列（view-members.js）
    ...RECORD_STATE, // リポジトリの画面の、押した記録の詳細（view-record.js）
    ...NOTIFY_STATE, // 通知の画面の歯車から開く「通知の設定」のシート（view-notify.js）
    ...SUPPORT_STATE, // サポートの開き方（support.js）
    ...HOME_STATE, // ホームのタイムラインと対応中の issue（home.js）
  }, { persist: PERSIST, render });
  useStore(store);
  const { state, set, reread } = store;
  // 列の数は、初めて描く前に決める
  state.cols = colsNow();

  // den を呼ぶインターフェース（call・stream・logout）。開いた後に決まる。state には入れない
  let port = null;

  /* ---------- 文脈 ----------
     描画（view-work.js、view-team.js、view-stream.js、view-zoom.js、view-shell.js）、読み込み（load.js）、変化の通知のつなぎ方（live.js）、流れ（flow.js）、読み直し（reload.js）、操作（actions.js）に渡す文脈。
     各モジュールは、ほかのモジュールが使う関数を返し、ここで文脈に足す。ほかのモジュールの関数は、使うときに文脈から読む（作る順に頼らない）。
     定数、状態、小さな関数は文脈に入れず、common.js と icons.js から import する。
     文脈は読むだけ。知らない名前を読むと投げ、書くと投げ、同じ名前を 2 度足すと投げる（黙って undefined にしない）。 */
  const shared = Object.create(null);
  Object.defineProperty(shared, 'port', { get: () => port, enumerable: true });
  const ctx = new Proxy(shared, {
    get(target, key) {
      if (typeof key === 'symbol') return undefined;
      if (!(key in target)) throw new Error(`文脈に ${key} はありません`);
      return target[key];
    },
    set(target, key) {
      throw new Error(`文脈の ${String(key)} は書き換えられません`);
    },
  });
  /** モジュールが返した関数と get を文脈に足す（Object.assign では get が今の値に変わる）。 */
  function share(made) {
    for (const [key, desc] of Object.entries(Object.getOwnPropertyDescriptors(made))) {
      if (key in shared) throw new Error(`文脈に ${key} はもうあります`);
      Object.defineProperty(shared, key, desc);
    }
  }
  for (const create of [createViewWork, createViewIssue, createViewTeam, createViewStream, createViewZoom, createViewShell, createLoad, createLive, createFlow, createReload, createActions, createBubblePress, createAddress, createViewRepos, createViewStore, createViewFilter, createViewMeeting, createViewReport, createViewInbox, createViewRail, createViewMembers, createViewRecord, createViewNotify, createSupport, createFindings, createDone, createIssueLog, createQuestions, createHome, createLinks]) share(create(ctx));
  share({ wide, dockable, docked, switchTo, setDrawer });
  const { bubDown, bubMove, bubEnd, bubContext, bubClick } = ctx;
  const { setFeedTags, toggleFeedTag } = ctx;
  const { sheetView, setSheet, retireView, askRetire, closeRetire, confirmRetire } = ctx;
  const { openZoomAt, zoomReset, zoomFollow, zoomTouched, toggleZoomBlock, zoomBefore, zoomAfter, zoomActionClick, zoomActionAux } = ctx;
  const { personaView, placeRecent, shownMain, togglePick, choosePick, toggleFrom, chooseFrom, placeFrom, statusView, logout, toastsView } = ctx;
  const { applyInitial, relink } = ctx;
  const { onScroll, onResize, refresh, retryList } = ctx;
  const { reloadNow } = ctx;
  const { personaAct, setModel, changeMerge, laterIssue, advanceIssue, reviewIssue, acceptIssue, flagDigest, doSplit, closedSplit, fromOf } = ctx;
  const { syncAddress, pushLayer, closeByHand, applyEntry, startAddress } = ctx;
  const { reposView, repoSheetView, reposClick, reposInput, reposChange, reposSubmit, reposEscape } = ctx;
  const { storeView, storeClick, storeInput, storeSubmit } = ctx;
  const { filterView, filterClick, filterInput, filterKey } = ctx;
  const { meetingView, meetingClick } = ctx;
  const { closeSupportDialog, supportDialogView, supportClick, supportAux, supportEscape } = ctx;
  const { questionsClick, dismissOutside } = ctx;

  /**
   * 左のドロワーを本文の上に重ねて開閉する。一覧を並べているときは開かない（view-rail.js の listOver）。
   * record なら履歴も合わせる（重ねて開いたら積み、人が閉じたら戻るで外す。address.js）。戻る・進むで合わせるときは record を外す。
   */
  function setDrawer(open, { record = true } = {}) {
    if (!ctx.listOver()) open = false;
    if (record && open && !state.drawerOpen) pushLayer('drawer');
    if (record && !open && state.drawerOpen) closeByHand('drawer');
    set(open ? { drawerOpen: true } : { drawerOpen: false, accountOpen: false });
  }

  /* ---------- 表示するリポジトリの差し替え ----------
     レールと一覧（view-rail.js）、戻る・進むで、ページを読み直さずに表示するリポジトリ（scopedTo はそのメインの人格。ホームでは null）を差し替える。
     離れるリポジトリの内容（KEPT）は覚えておき、戻ったらすぐに出し、差分を読んで新しくする。初めてのリポジトリは、保存した好みから始める。
     その場だけのもの（SCOPE_RESET。シート、メニュー、issue の番号で持つフラグ）は、どちらでも初めの形に戻す。
     差し替えたら、変化の通知を差し替えたリポジトリでつなぎ直す。
     覚えるのは最近離れた KEPT_MAX 個まで。古いものから捨てる。 */
  // 通知の画面の質問（state.inbox）は全リポジトリの分なので、リポジトリを替えても持ち越す（questions.js）
  const KEPT = { feedTags: TAGS, work: null, workError: null, closedIssues: null, findings: null, questions: null, team: null };
  const SCOPE_RESET = {
    laterOver: {}, laterBusy: null,
    zoom: null, sheetOpen: false, retireAsk: null, pickOpen: false, fromOpen: false, feedOpen: false, splitDraft: { ...EMPTY_DRAFT }, splitErr: '',
    drawerOpen: false, accountOpen: false, personaOpen: false, recentOpen: false, modelOpen: false, mergeOpen: false, flagMenu: null,
    // 「リポジトリ」の画面も閉じる（view-repos.js）
    ...REPOS_CLOSED,
    // 保存とバックアップの画面の打ちかけと断られた理由は、ON/OFF を替えている間だけ残す（storeLeft。view-store.js）
    storeOpen: false,
    // コマンドフィルターの画面も閉じる。打ちかけ（lfDraft）は残す（view-rail.js の closeOver）
    filterPage: null, lfSaveErr: '', sfQuery: '', sfOpen: null, lgQuery: '',
    // 会議と共有のメモリの画面も閉じる（view-meeting.js）
    meetingOpen: false, smOpen: null,
    // レポートの画面も閉じる（view-report.js）
    reportOpen: false, rpPick: null, rpMonthOpen: false,
    // 通知の画面も閉じる（view-inbox.js）。その歯車から開く「通知の設定」のシートも閉じる（view-notify.js）
    inboxOpen: false, notifyOpen: false,
  };
  const KEPT_MAX = 8;
  const kept = new Map(); // 表示する人格の id → KEPT の値。離れた順（古いものが先）

  /** 表示する人格を id（リポジトリのメイン）に差し替える。id が null ならホーム（home.js）。インターフェースがないときは何もしない。履歴は呼んだ側が合わせる（view-rail.js）。 */
  function switchTo(id) {
    if (!port || id === scopedTo) return;
    zoomReset();
    // ホームを離れるときは、列の読んでいた位置を覚える（戻ったら同じ位置を見せる。home.js）
    if (!scopedTo) ctx.homeCarry();
    // 移る先の覚えた内容は、離れるリポジトリを足して古いものを捨てる前に取り出す
    const saved = kept.get(id);
    kept.delete(id);
    kept.delete(scopedTo);
    kept.set(scopedTo, Object.fromEntries(Object.keys(KEPT).map(k => [k, state[k]])));
    while (kept.size > KEPT_MAX) kept.delete(kept.keys().next().value);
    ctx.leaveScope();
    setScope(id);
    // コマンドフィルターの画面も閉じるので、作り直しの様子の読み直しを止める（view-filter.js）
    ctx.stopFilterPoll();
    set({ ...SCOPE_RESET, ...ctx.storeLeft(), ...(saved ?? { ...KEPT, ...reread(['feedTags']) }) });
    relink();
  }
  // 戻る・進む。着いた項目のアドレスと重ねて開いたものに表示を合わせる（address.js）
  window.addEventListener('popstate', applyEntry);

  /**
   * 左のドロワーと後ろの暗い幕に、開いているか（open）を付ける。描くたびに呼ぶ。was は、この描画の前の html の den-dock と den-thin（{ dock, thin }）。
   * どちらかが付くか外れた描画では、ドロワーに .still を付けてドロワーと板（panel.css の .nvsheet）の動きを止め、2 フレーム後に外す。
   * 開いたままピンで固定を外したとき、読み込んだとき、幅を変えたとき（閉じたドロワーが並べる形から重ねる形に替わったときも）に滑らせないため。
   */
  function markDrawer(was) {
    const el = $('drawer'), root = document.documentElement.classList;
    if (root.contains('den-dock') !== was.dock || root.contains('den-thin') !== was.thin) {
      el.classList.add('still');
      requestAnimationFrame(() => requestAnimationFrame(() => el.classList.remove('still')));
    }
    el.classList.toggle('open', state.drawerOpen);
    $('scrim').classList.toggle('open', state.drawerOpen);
  }

  /**
   * ログフィルターの画面の保存の段（view-filter.js の .lfbar）の高さを、html の --lfbar-h に入れる（応答がないときの通知を段の上に浮かべる。panel.css の --vb-low）。
   * 新しい段を見つけたらすぐに測って入れ（開いた直後に通知が段に重ならない）、その後は段の文が増えたり画面の幅が変わったりしても追うよう、
   * ResizeObserver で枠（border-box）の大きさを見る。段がなくなったら外す。
   */
  let lfBar = null;
  const lfBarHeight = () => document.documentElement.style.setProperty('--lfbar-h', `${lfBar.offsetHeight}px`);
  const lfBarSize = new ResizeObserver(() => {
    if (lfBar) lfBarHeight();
  });
  function watchLfBar() {
    const bar = document.querySelector('.lfbar');
    if (bar === lfBar) return;
    if (lfBar) lfBarSize.unobserve(lfBar);
    lfBar = bar;
    if (bar) {
      lfBarHeight();
      lfBarSize.observe(bar, { box: 'border-box' });
    } else document.documentElement.style.removeProperty('--lfbar-h');
  }

  /**
   * 描き直す。区域を選ばず、フッター、本文、ドロワー、通知、シート（担当を増やす）を毎回描く。lit-html が変わったところだけを書き換えるので、
   * 入力フィールドやフォーカスのある部品は作り直されない。描き終わったら、afterNextRender で受けた処理を呼ぶ。
   */
  let cleared = false;
  function render() {
    const after = takeAfterRender();
    try {
      // ページが区域に書いた内容を、初めに 1 回だけ消す（lit-html は区域の内容を消さずに足す）
      if (!cleared) {
        for (const id of ['statusbar', 'view', 'drawer', 'toasts']) $(id).textContent = '';
        cleared = true;
      }
      // 表示中の人格が一覧から外れたら（おいとました）、詳細も捨てる。開いている間は、見張りで届いた記録を下端に足す
      // ホームでは、開いている記録（recordAt）があれば持つ
      if (state.zoom && !(scopedTo ? byId(scopedTo) : state.recordAt)) {
        zoomReset(); // 読んでいる途中の結果と、読み直しの予定を当てない
        set({ zoom: null });
      }
      zoomFollow();
      const zoomWas = zoomBefore();
      // ホームの列の、描く前のスクロールの位置（一番上にいれば、届いて上に足した項目をなめらかに出す。home.js）
      ctx.homeBefore();
      // メンバーの列の、描く前の位置（view-members.js）
      const membersWas = ctx.membersBefore();
      // レール（view-rail.js）の置き方（並べて出している、重ねて出す）。本文の幅と、ドロワーとフッターの置き方を変える。描く前に付ける（描いた後に測る所がある）
      // 替わる前の置き方は、ドロワーの動きを止めるかに使う（markDrawer）
      const placedWas = { dock: document.documentElement.classList.contains('den-dock'), thin: document.documentElement.classList.contains('den-thin') };
      document.documentElement.classList.toggle('den-dock', docked());
      // 一覧を出していないときはレールの幅だけにする。一覧を並べられない幅では、レールを --rail-slim-w にする（den-slim）
      document.documentElement.classList.toggle('den-thin', ctx.railThin());
      document.documentElement.classList.toggle('den-slim', docked() && !dockable());
      // 1 列の幅では、重ねて出すドロワーを 1 列のヘッダー（72px）とそろう大きさにする（panel.css）
      document.documentElement.classList.toggle('den-one', !wide());
      // 設定の画面（保存とバックアップ view-store.js、コマンドフィルター view-filter.js、会議と共有のメモリ view-meeting.js）を開いている間は、本文の代わりにその画面を描き、フッターは出さない
      // リポジトリ（view-repos.js）・レポート（view-report.js）・通知（view-inbox.js）の画面も同じ形で開く。設定の画面をその上に開いたら、設定の画面を描く（閉じると元の画面に戻る）
      const page = state.storeOpen ? storeView() : state.filterPage ? filterView() : state.meetingOpen ? meetingView() : state.reposOpen ? reposView() : state.reportOpen ? ctx.reportView() : state.inboxOpen ? ctx.inboxView() : null;
      // リポジトリの画面の軸の中身（view-rail.js の repoBody）も、左右の余白を自分で持つ同じ形
      document.documentElement.classList.toggle('den-repos', !!page || ctx.repoBodyShown());
      draw(page ? nothing : statusView(), $('statusbar'));
      // 表示するリポジトリごとに本文の要素を作り直す（スクロールの位置を、差し替えたリポジトリに持ち越さない）
      // den から応答がないときの通知（view-shell.js の bannerView）は、どの画面でも本文の後ろに置く
      draw(html`${page ?? keyed(scopedTo, personaView())}${ctx.bannerView()}`, $('view'));
      draw(ctx.railView(), $('drawer'));
      ctx.membersAfter(membersWas);
      // 1 列のイシューの画面で、選んだ列を画面に合わせる（view-issue.js）
      ctx.paneAfter();
      draw(toastsView(), $('toasts'));
      watchLfBar();
      draw(html`${repoSheetView()}${sheetView()}${retireView()}${supportDialogView()}${ctx.notifySheetView()}`, sheetHost());
      // 近日の記録とモデルのサブメニューを開いていれば、描いたメニューに合わせて置き直す
      placeRecent();
      // ホームの列（home.js の .hcols）を並べているか。フッターとバッジの置き方を変える
      document.documentElement.classList.toggle('den-cols', !!document.querySelector('#view .hcols'));
      zoomAfter(zoomWas);
      markDrawer(placedWas);
      // シート（担当を増やす）を開いている間は、後ろ（本文、フッター、ドロワー）を押せず、フォーカスも当たらず、スクロールもしない
      // おいとまの確認、「リポジトリ」の画面のシートとダイアログ（追加・スキャン・設定・ひと眠りの確認）と、サポートの紹介のダイアログも同じ
      // 通知の画面の「通知の設定」のシートも同じ
      const sheet = !!$('splitSheet') || !!$('retireSheet') || !!$('repoSheet') || !!$('napAllSheet') || !!$('supportDlg') || !!$('notifySheet');
      // 「通知の設定」のシートを描けなかった（通知の画面を閉じた）ときは、閉じた形に戻す
      if (state.notifyOpen && !$('notifySheet')) set({ notifyOpen: false });
      // おいとまの確認を描けなかった（担当が一覧から外れた、オンになったなど）ときも、閉じた形に戻す。フォーカスは動かさない
      if (state.retireAsk && !$('retireSheet')) set({ retireAsk: null });
      // サポートのダイアログを描けなかった（サポートが一覧から外れた）ときは、手で閉じたときと同じ道で閉じる（待っていれば、待つのをやめる）
      if (state.supportDialog && !$('supportDlg')) closeSupportDialog();
      // シートを描けなかった（表示中の人格がおいとました、一覧から外れたなど）ときは、閉じた形に戻す
      if (state.sheetOpen && !$('splitSheet')) set({ sheetOpen: false, ...closedSplit });
      // 選んでいた引き継ぎ元を選べなくなった（一覧から外れた、エラーになった）ら、下書きも「なし」に戻す（直ったときに黙って戻さない）。
      // 下書きは、それを書いたシートの増やす先のメイン（splitDraftMain）で確かめる。シートを閉じてほかのリポジトリへ移った後も、表示中の人格のメインでは見ない
      if (state.splitDraft.from && state.phase === 'ready') {
        const main = state.splitDraftMain ? byId(state.splitDraftMain) : shownMain();
        if (main && !fromOf(main)) set({ splitDraft: { ...state.splitDraft, from: null } });
      }
      // 引き継ぎ元のメニューを開いていれば、描いた行に合わせて置き直す
      placeFrom();
      const layout = document.querySelector('.layout');
      if (layout && layout.inert !== sheet) layout.inert = sheet;
      document.documentElement.classList.toggle('den-sheet', sheet);
      // ページはスクロールさせず、ヘッダーのバーの下だけをスクロールさせる
      document.documentElement.classList.add('den-flow');
      // PR のレビューの指摘を、今の一覧の PR の分と今のリビジョンで読む（findings.js）
      ctx.syncFindings();
      // リポジトリの画面の「完了」の一覧を読む（done.js）
      ctx.syncDone();
      // リポジトリの画面で選んだイシューのログを読む（issue-log.js）
      ctx.syncIssueLog();
      // 「リポジトリ」の画面の、直近の記録と対応中を読む（view-repos.js）
      ctx.syncRepos();
      // 人格から利用者への質問を、今のリビジョンで読む（questions.js）
      ctx.syncQuestions();
      // 答え済み・取り下げの質問の通知を閉じる（view-notify.js）
      ctx.notifySweep();
      // ホームのタイムラインと対応中の issue を、今のリビジョンで読む（home.js）
      ctx.syncHome();
      // 開いている記録に詳細の内容を合わせる（view-record.js）
      ctx.syncRecord();
      // 「外から」が 0 件になったら、シートを閉じる（view-rail.js）
      ctx.settleExt();
      // リポジトリを選ばずに軸を開いていたら、一覧の先頭のリポジトリを出す（view-rail.js）
      ctx.settleRepo();
      // 列を並べる幅のイシューで、何も選んでいないか、自動で選んだものが一覧からなくなったら、一覧の 1 件目を選ぶ（view-rail.js）
      ctx.settleIssue();
      // 描いた表示をアドレスに載せる（人が詳細を開いたら積み、ほかは置き換える）
      syncAddress();
    } finally {
      // 区域の描画が投げても、受けた処理は捨てない
      for (const fn of after) fn();
    }
  }

  /** シートを描く所。ページにはないので、初めて描くときに body の末尾に作る。 */
  let sheetRoot = null;
  function sheetHost() {
    if (!sheetRoot) {
      sheetRoot = document.createElement('div');
      sheetRoot.id = 'sheetroot';
      document.body.append(sheetRoot);
    }
    return sheetRoot;
  }

  document.addEventListener('click', e => {
    // 質問のカードの「取り下げる」は、外を押したら ✕ に戻す（questions.js）。下の処理が先に戻っても戻せるよう、頭で行う
    dismissOutside(e);
    if (state.accountOpen && !e.target.closest('#dacct')) set({ accountOpen: false });
    if (state.pickOpen && !e.target.closest('.addsplit')) set({ pickOpen: false });
    if (state.fromOpen && !e.target.closest('#fromBox')) set({ fromOpen: false });
    // 絞り込みは、人格のメニューのサブメニューのこともある（view-shell.js の personaMenu）。開くボタンは、下の開け閉めに任せる
    if (state.feedOpen && !e.target.closest('#feedMenu, [data-feed-toggle]')) set({ feedOpen: false });
    if (state.personaOpen && !e.target.closest('#personaBox')) set({ personaOpen: false, recentOpen: false, modelOpen: false });
    // 人格のメニューとサブメニューのリンク（チャットを開く、前のセッション）を選んだら、サブメニューごとメニューを閉じる。リンクはそのまま別のタブで開く
    if (e.target.closest('#personaMenu [data-menu-link]')) { set({ personaOpen: false, recentOpen: false, modelOpen: false }); return; }
    // 「モデル」のサブメニューでモデルを選んだら、サブメニューごとメニューを閉じて、den に送る（次のひと眠りから効く）
    const mo = e.target.closest('#personaMenu [data-model]');
    if (mo) { set({ personaOpen: false, recentOpen: false, modelOpen: false }); setModel(mo.dataset.id, mo.dataset.model); return; }
    if (state.mergeOpen && !e.target.closest('#mergeBox')) set({ mergeOpen: false });
    // 「リポジトリ」の画面のヘッダーの「⋯」のメニュー（view-repos.js）
    if (state.reposMenu && !e.target.closest('#reposMenuBox')) set({ reposMenu: false });
    if (state.rpMonthOpen && !e.target.closest('#rpMonthBox')) set({ rpMonthOpen: false });
    // 要約のフラグのメニュー。項目を選ぶとフラグを付け外しして閉じる。外を押したら閉じて、その操作は通す（吹き出しを押したときだけは、閉じるだけで詳細を開かない）
    const flagSet = e.target.closest('#flagMenu [data-flag-set]');
    if (flagSet) {
      set({ flagMenu: null });
      flagDigest(Number(flagSet.dataset.flag), flagSet.dataset.flagSet === 'on');
      return;
    }
    if (state.flagMenu && !e.target.closest('#flagMenu')) {
      set({ flagMenu: null });
      // 吹き出しの中の番号のリンク（links.js）は、閉じたうえで下の linkClick に通す（ここで返すと、ページごと読み直す）
      if (e.target.closest('[data-msg]') && !e.target.closest('[data-go-issue], [data-go-persona]')) return;
    }
    // サポートの開き方（レールの「サポート」、紹介のダイアログの「キャンセル」「開く」、ヘッダーのバーの「🛟 サポート」。support.js）
    if (supportClick(e)) return;
    // den の中のページへのリンク（文の中の番号、issue・PR の記録の ↗、人格の名前、ホームの「古い回はイシューの詳細で」。links.js）。
    // ログの記録の行と吹き出し、詳細のフィールドの中にもあるので、それらの押下より先に受ける
    if (ctx.linkClick(e)) return;
    // 詳細の Bash のコマンドのフィールドの右上のコピーと、下の段の「🛟 解説 ↗」（view-zoom.js）。フィールドの開閉より先に受ける
    if (zoomActionClick(e)) return;
    // ログの質問のカード（選択肢を押すと答える、「チャットで答える」は #q12 をコピーしてリンクを開く。questions.js）
    if (questionsClick(e)) return;
    // リポジトリの画面のレールの項目と、一覧の行（view-rail.js）
    if (ctx.railClick(e)) return;
    // 1 人ずつ出すメンバーの、下の人格のタブ（view-members.js）
    if (ctx.memberTabClick(e)) return;
    // その画面の記録の詳細の ✕ とピン、イシューのログの行（view-record.js）
    if (ctx.recordClick(e)) return;
    // ホームの列と下のスイッチ（home.js）
    if (ctx.homeClick(e)) return;
    // レポートの画面（一覧の行、月の絞り込み、「‹」。view-report.js）
    if (ctx.reportClick(e)) return;
    // 通知の画面の歯車と「通知の設定」のシート（view-notify.js）
    if (ctx.notifyClick(e)) return;
    // 「リポジトリ」の画面（スイッチ、設定、追加・スキャン・クローン、ひと眠り（全員））
    if (reposClick(e)) return;
    // 保存とバックアップの画面（設定のメニューの「保存とバックアップ」、GitHub にバックアップのスイッチ）
    if (storeClick(e)) return;
    // コマンドフィルターの画面（設定のメニューの「コマンドフィルター」、保存、標準フィルターの行とスイッチ）
    if (filterClick(e)) return;
    // 会議と共有のメモリの画面（設定のメニューの「会議と共有のメモリ」、頻度、「今すぐ開く」、共有のメモリの行とスイッチ）
    if (meetingClick(e)) return;
    // 詳細のタイムライン。フィールド（とその下端のボタン）を押すと全文を開く・閉じる。リンク（↗）はそのまま開く
    if (e.target.closest('[data-zoom-retry]')) { const z = state.zoom; if (z) openZoomAt(z.center, z.of); return; }
    const zexp = e.target.closest('[data-zexp]');
    if (zexp) {
      const blk = zexp.closest('.zblk');
      // フィールドの字をなぞって選んだ後の click では開閉しない（全文表示のボタンは除く）
      const picked = window.getSelection();
      if (!e.target.closest('.zmore') && picked && !picked.isCollapsed && blk && blk.contains(picked.anchorNode)) return;
      if (blk && (blk.dataset.over || blk.classList.contains('open'))) toggleZoomBlock(zexp.dataset.zexp);
      return;
    }
    // メンバーの列の記録の行と会話の吹き出しを押すと、列の人格の詳細を開く（view-record.js）
    // 出来事の列と、点線の下に書いた出来事では、リポジトリのメイン（リポジトリの記録も並ぶ）の詳細を開く
    const zr = e.target.closest('[data-zoom], [data-msg]');
    const col = zr?.closest('[data-col], [data-log]');
    if (col) { ctx.openRecord(col.dataset.col ?? col.dataset.log, Number(zr.dataset.zoom ?? zr.dataset.msg), null); return; }
    if (e.target.closest('[data-feed-toggle]')) { set({ feedOpen: !state.feedOpen, recentOpen: false, modelOpen: false }); return; }
    // メンバーの列の見出しでは、どの人格のメニューかを menuOf に持つ（ほかの列のメニューは、上の外側の押下で閉じている）。「近日の記録」の内容はここで読む
    const pt = e.target.closest('[data-persona-toggle]');
    if (pt) {
      const of = pt.dataset.personaToggle;
      set({ personaOpen: !state.personaOpen, menuOf: of, recentOpen: false, modelOpen: false });
      if (state.personaOpen) { ctx.showColumn(of); ctx.loadSessions(of); }
      return;
    }
    // 人格のメニューの「近日の記録」と「モデル」。右にサブメニューを出す・閉じる（もう一方のサブメニューは閉じる）
    if (e.target.closest('[data-recent-toggle]')) { set({ recentOpen: !state.recentOpen, modelOpen: false }); return; }
    if (e.target.closest('[data-model-toggle]')) { set({ modelOpen: !state.modelOpen, recentOpen: false }); return; }
    const mt = e.target.closest('[data-merge-toggle]');
    if (mt) {
      const of = mt.dataset.mergeToggle;
      set({ mergeOpen: !state.mergeOpen, menuOf: of });
      if (state.mergeOpen) ctx.showColumn(of);
      return;
    }
    // メンバーの画面の右端の「＋」。担当を増やすシートを開く（名前のフィールドにフォーカスする）。書きかけの名前と始め方は前のまま出す
    if (e.target.closest('[data-split-new]')) { setSheet(true); return; }
    // 人格のメニューの「おいとま」。すぐには呼ばず、確認を出す。確認の「キャンセル」・後ろの暗い所で閉じ、「おいとま」で retire を呼ぶ
    const ra = e.target.closest('[data-retire-ask]');
    if (ra) { askRetire(ra.dataset.retireAsk); return; }
    if (e.target.closest('[data-retire-close]')) { closeRetire(); return; }
    if (e.target.closest('[data-retire-go]')) { confirmRetire(); return; }
    const ftag = e.target.closest('[data-feed-tag]');
    if (ftag) { toggleFeedTag(ftag.dataset.feedTag); return; }
    const preset = e.target.closest('[data-feed-preset]');
    if (preset) { setFeedTags(preset.dataset.feedPreset === 'all' ? TAGS : []); return; }
    if (e.target.closest('[data-pick-toggle]')) { togglePick(); return; }
    const pick = e.target.closest('[data-pick]');
    if (pick) { choosePick(pick.dataset.pick); return; }
    // 担当を増やすシートの「引き継ぎ元」の行。メニューを開け閉めし、項目を選ぶと引き継ぎ元を替えて閉じる（押せない項目は disabled で click が来ない）
    if (e.target.closest('[data-from-toggle]')) { toggleFrom(); return; }
    const fr = e.target.closest('[data-from]');
    if (fr) { chooseFrom(fr.dataset.from); return; }
    // 送る間のマージ権の切り替えと、イシューの列のヘッダーのボタン（aria-disabled）は、押しても何もしない
    const off = e.target.closest('[data-merge-mode][aria-disabled="true"], [data-act][aria-disabled="true"], [data-issue-act][aria-disabled="true"]');
    if (off) { e.preventDefault(); return; }
    const mm = e.target.closest('[data-merge-mode]');
    // マージ権のメニューは、選んでも開いたままにする（押した値と、呼んでいる間の押せない形を見せる）。外の押下か Esc で閉じる
    if (mm) { changeMerge(state.menuOf, mm.dataset.mergeMode, [], true); return; }
    // イシューの列のヘッダーのボタン（view-work.js の issueActs）
    const ia = e.target.closest('[data-issue-act]');
    if (ia) {
      const run = { later: laterIssue, advance: advanceIssue, review: reviewIssue, accept: acceptIssue }[ia.dataset.issueAct];
      if (run) run(Number(ia.dataset.n));
      return;
    }
    // イシューの行（issue か PR）。行を押すとイシューの詳細に出す。右端の ↗（GitHub を開くリンク）は行の外に置き、そのまま開く
    const ir = e.target.closest('[data-issue]');
    if (ir) { ctx.pickIssue(Number(ir.dataset.issue)); return; }
    const b = e.target.closest('[data-act]');
    if (b) {
      e.stopPropagation();
      // 人格のメニューの項目なら、押したらメニューを閉じる
      if (state.personaOpen && b.closest('#personaMenu')) set({ personaOpen: false, recentOpen: false, modelOpen: false });
      personaAct(b.dataset.act, b.dataset.id);
      return;
    }
    if (e.target.closest('[data-retry]')) { retryList(); return; }
    if (e.target.closest('[data-reload]')) { refresh(); return; }
    const rl = e.target.closest('[data-reload-panel]');
    if (rl) { reloadNow(); return; }
    // 閉じるボタン、後ろの暗い所、フォームの「キャンセル」で、シートを閉じる
    if (e.target.closest('[data-sheet-close], [data-split-cancel]')) { setSheet(false); return; }
    if (e.target.closest('[data-open-drawer]')) { ctx.toggleList(); return; }
    if (e.target.closest('[data-close-drawer]') || e.target === $('scrim')) { setDrawer(false); return; }
    if (e.target.closest('[data-account-toggle]')) { set({ accountOpen: !state.accountOpen }); return; }
    if (e.target.closest('[data-logout]')) { logout(); return; }
  });
  // 入力の下書き。描き直しても入力フィールドは作り直されず、値は今の値と同じなので書き換わらない
  document.addEventListener('input', e => {
    if (e.target.id === 'splitName') set({ splitDraft: { ...state.splitDraft, name: e.target.value } });
    reposInput(e);
    storeInput(e);
    filterInput(e);
  });
  // コマンドフィルターの入力フィールドの Ctrl+S（⌘S）で保存する（view-filter.js）
  document.addEventListener('keydown', filterKey);
  document.addEventListener('submit', e => {
    if (reposSubmit(e)) return;
    if (storeSubmit(e)) return;
    if (e.target.id !== 'splitForm') return;
    e.preventDefault();
    const main = shownMain();
    if (main) doSplit(main);
  });
  document.addEventListener('change', reposChange);
  // 引き継ぎ元のメニューは画面に固定して置くので、シートの中をスクロールした・画面の大きさが変わったら置き直す
  document.addEventListener('scroll', () => { if (state.fromOpen) placeFrom(); }, { capture: true, passive: true });
  window.addEventListener('resize', () => { if (state.fromOpen) placeFrom(); });
  // 1 列のイシューの画面の列の並びに置いた指（横にスクロールして止まった列を選ぶ。view-issue.js）
  window.addEventListener('touchstart', ctx.paneTouch, { passive: true });
  // 会話の吹き出しの長押し（bubble-press.js）。長押しの後に来る click は、ほかの click より先に捨てる
  document.addEventListener('pointerdown', bubDown, { passive: true });
  document.addEventListener('pointermove', bubMove, { passive: true });
  for (const type of ['pointerup', 'pointercancel']) document.addEventListener(type, bubEnd, { passive: true });
  document.addEventListener('contextmenu', bubContext);
  // サポートのリンクを中ボタンで開いたときも、オフならオンにする（support.js）。長押し・右クリックのメニューでは、閉じただけのこともあるのでオンにしない
  document.addEventListener('auxclick', supportAux);
  document.addEventListener('auxclick', zoomActionAux);
  window.addEventListener('click', bubClick, { capture: true });
  // Esc で、描かれて開いているメニューを 1 つ閉じる。メニューがなければシートを、シートもなければ重ねたドロワーを閉じる。
  // 変換中の Esc は変換の取り消しに使う
  // 近日の記録とモデルのサブメニューは人格のメニューの中にあるので、人格のメニューより先に閉じる（Esc 1 回でサブメニューだけ）
  // 3 つ目は閉じた値（なければ false）。要約のフラグのメニューは開いている行の id で持つので、閉じたら null
  const MENUS = [['pickOpen', 'splitPickMenu'], ['fromOpen', 'splitFromMenu'], ['feedOpen', 'feedMenu'], ['recentOpen', 'recentMenu'], ['modelOpen', 'modelMenu'], ['personaOpen', 'personaMenu'], ['mergeOpen', 'mergeMenu'],['accountOpen', 'acctmenu'], ['rpMonthOpen', 'rpMonthMenu'], ['flagMenu', 'flagMenu', null], ['reposMenu', 'reposMenu']];
  document.addEventListener('keydown', e => {
    if (e.key !== 'Escape' || e.isComposing) return;
    const menu = MENUS.find(([, id]) => $(id) && !$(id).hidden);
    if (menu) {
      // メニューの項目にフォーカスがあれば、メニューを開くボタンへ戻す（隠れる項目に残さない）
      const el = $(menu[1]);
      const opener = el.contains(document.activeElement) && document.querySelector(`[aria-controls="${menu[1]}"]`);
      set({ [menu[0]]: menu.length > 2 ? menu[2] : false });
      if (opener) opener.focus();
    }
    else if (state.retireAsk) closeRetire();
    else if (state.sheetOpen) setSheet(false);
    else if (supportEscape()) { /* サポートの紹介のダイアログを閉じた */ }
    else if (ctx.notifyEscape()) { /* 通知の画面の「通知の設定」のシートを閉じた */ }
    else if (reposEscape()) { /* 「リポジトリ」の画面の追加・スキャン・設定のシートを閉じた */ }
    else if (state.drawerOpen) setDrawer(false);
    else if (ctx.recordEscape()) { /* リポジトリの画面の記録の詳細を閉じた */ }
    else if (ctx.extEscape()) { /* リポジトリの画面の「外から」のシートを閉じた */ }
  });
  // 重ねたドロワーは、並べられる幅に変わったら閉じる（並べて出す）。1 列と列を並べる幅の行き来でも閉じる
  for (const q of [WIDE, RAIL, DOCKABLE]) q.addEventListener('change', () => setDrawer(false));
  /** 幅が変わって、列の数が変わった。 */
  function onCols() {
    const cols = colsNow();
    if (cols === state.cols) return;
    // 1 列との行き来では記録の詳細の要素を作り直すので、見ている位置（押した項目、マーク、位置）を引き継ぐ
    if (state.zoom && $('zoomScroll') && (cols === 1) !== (state.cols === 1)) ctx.zoomCarry();
    // 見出しは列の数で形が変わるので、そのメニュー（絞り込み、マージ権、人格）を閉じる
    // メンバーも、1 列との行き来で作り直すので、見ていた位置と人格を引き継ぐ（view-members.js の membersCarry）
    // 1 列では、自動で選んだイシューを外して一覧を見せる（view-rail.js の settleIssue）
    set({ cols, ...ctx.membersCarry(cols), ...(cols === 1 ? ctx.dropAuto() : {}), feedOpen: false, mergeOpen: false, personaOpen: false, recentOpen: false, modelOpen: false });
  }
  for (const q of [WIDE, RAIL, THREE, THREE_DOCKED]) q.addEventListener('change', onCols);
  // ログアウトして移った後に、戻るで bfcache からコンソールが戻ったら、前の一覧と送っている途中の形を出したままにせず、ページを読み直す（den がログインを確かめ直す）
  window.addEventListener('pageshow', e => { if (e.persisted && state.loggingOut) location.reload(); });
  // 画面を回したときと大きさが変わったとき
  window.addEventListener('resize', onResize);
  // 人のスクロールの操作: ホイール、指を動かす、スクロールのキー（入力フィールドで打つときは除く）
  for (const type of ['wheel', 'touchmove']) window.addEventListener(type, zoomTouched, { passive: true, capture: true });
  window.addEventListener('keydown', e => {
    const t = e.target;
    if (t && (t.closest?.('input, textarea, select') || t.isContentEditable)) return;
    // レールが受けるキー（Alt+↑↓ でリポジトリを移る。view-rail.js の railKey）は、スクロールしない
    if (SCROLL_KEYS.has(e.key) && !ctx.railKey(e)) zoomTouched(e);
  }, { capture: true });
  // 詳細のスクロール。scroll は泡立たないので、捕捉で受ける
  document.addEventListener('scroll', onScroll, { passive: true, capture: true });
  // メンバーの列のスクロールと、上の端でさらに上へ送る操作（view-members.js）
  document.addEventListener('scroll', ctx.membersScroll, { passive: true, capture: true });
  window.addEventListener('touchstart', ctx.membersTouch, { passive: true });
  for (const type of ['wheel', 'touchmove']) window.addEventListener(type, ctx.membersPull, { passive: true });

  // 相対時刻（最終活動の「n 分前」など）は、den から届かなくてもコンソールの中の時計で描き直す。入力中でも描き直す（入力フィールドは作り直されない）
  setInterval(() => set({}), 30e3);

  function boot() {
    // アドレスの表示で始める
    startAddress();
    set({});
    // ページに埋め込んだ最初の表示の内容（load.js の applyInitial）。開いた直後に呼ぶツールの答え（詳細のタイムライン）はインターフェースに持たせる
    const initial = readInitial();
    port = withAnswers(createWebPort(), initial && initial.calls);
    // 埋め込んだ内容があれば、読み込みの段を挟まずに描く。なければ（den が読めなかった、古い）、つないだ後に den が送る内容で描く
    applyInitial(initial);
    // 埋め込んだツールの答えは最初の描画のためのもの。最初の描画とそこから続く読み込み（どれもこの処理の後のマイクロタスク）が使い終えたら捨て、
    // その後の呼び出しは den に届ける（隠れたまま開いたページや den に届かない間に、古い答えを返さない）
    setTimeout(() => port.drop(), 0);
    // den からの変化の通知をつなぐ。埋め込んだ内容があれば、そのリビジョンからの差分を den が送る。なければ、一覧、詳細と記録、issue と PR は、つないだ直後に den が送ってくる
    relink();
    // リポジトリの画面の通知かレポートのアドレスで開いたら、その画面を開く（view-rail.js）
    ctx.showPage();
    // ブラウザ通知を押して開いたら、通知の画面を開く（view-notify.js）
    ctx.notifyStart();
  }
  boot();
})();
