import { render as draw, html, nothing } from 'lit-html';
import { keyed } from 'lit-html/directives/keyed.js';
import { createStore } from './store.js';
import { createWebPort } from './web-port.js';
import { readInitial, withAnswers } from './initial.js';
import { heldJoins } from './apply.js';
import { PERSIST, WORK_FOLDS } from './persist.js';
import {
  $, ANY_GROUP, EMPTY_DRAFT, HAS_SCROLLEND, MAIN_TAGS, TAGS, byId, cssZoom, faces, facesOf, logShown, markLargeScreen, minWidthQuery, repoOf, scopeRepo, scopedTo, setScope, shown, takeAfterRender, useStore,
} from './common.js';
import { createLoad } from './load.js';
import { createLive } from './live.js';
import { createFlow } from './flow.js';
import { createReload } from './reload.js';
import { createActions } from './actions.js';
import { createViewWork } from './view-work.js';
import { createViewTeam } from './view-team.js';
import { createViewStream } from './view-stream.js';
import { createViewZoom } from './view-zoom.js';
import { createViewShell } from './view-shell.js';
import { createPersonaSwipe } from './persona-swipe.js';
import { createBubblePress } from './bubble-press.js';
import { createAddress } from './address.js';
import { REPOS_STATE, createViewRepos } from './view-repos.js';
import { STORE_STATE, createViewStore } from './view-store.js';
import { FILTER_STATE, createViewFilter } from './view-filter.js';
import { MEETING_STATE, createViewMeeting } from './view-meeting.js';
import { REPORT_STATE, createViewReport } from './view-report.js';
import { INBOX_STATE, createViewInbox } from './view-inbox.js';
import { NOTIFY_STATE, createViewNotify } from './view-notify.js';
import { SUPPORT_STATE, createSupport, supportOf } from './support.js';
import { createFindings } from './findings.js';
import { createQuestions } from './questions.js';
import { HOME_STATE, createHome } from './home.js';
import { createLinks } from './links.js';

(() => {
  // 大きな画面のフラグ（den-large）は、幅で分ける値（WIDE、列の数）を測る前に付ける
  markLargeScreen();
  /*
   * 本文のペイン（ログ、詳細、イシュー、イシューの詳細）の並べ方とドロワーの置き方を、ウィンドウの幅で決める。値は panel.css の :root から読む。
   * - 2 列（選んだ組の 2 つを 45:55）は、本文の幅が --two-w から。それより狭い幅は 1 列（下のタブで 1 つずつ見せる）。
   * - 3 列（選んだ組の 2 つと、残りの組の一覧）は、1 列の内容がスマホの幅を保てる本文の幅（（スマホの幅 + 左右の余白）× 3）から。4 列（4 つとも）は × 4 から。
   * - 左のドロワーを本文の横に並べられるのは、ドロワーを除いた本文が 2 列の幅を保てる幅（ドロワーの幅 + --two-w）から。
   *   並べられる幅では、人が「☰」で出す・たたむ（state.dock）。並べられない幅では、本文の上に重ねて出す（state.drawerOpen）。
   * 本文の幅は、ドロワーを並べているときはウィンドウの幅からドロワーの幅を引いた幅。
   * 大きな画面（画面の長い辺が 1200px 以上）ではコンソールを縮めて描くので、縮めたあとの大きさで測る（minWidthQuery。幅 1440px で、ドロワーを出すと 3 列、たたむと 4 列になる）。
   */
  const [WIDE, DOCKABLE, THREE, THREE_DOCKED, FOUR, FOUR_DOCKED] = (() => {
    const css = getComputedStyle(document.documentElement);
    const px = (name, d) => parseFloat(css.getPropertyValue(name)) || d;
    const two = px('--two-w', 800), gutter = px('--gutter', 16), drawer = px('--drawer-w', 340), phone = px('--phone-w', 360);
    const one = phone + gutter * 2;
    return [two, drawer + two, one * 3, one * 3 + drawer, one * 4, one * 4 + drawer].map(minWidthQuery);
  })();
  /** ペインを並べる幅（2 列から 4 列）。下のタブの代わりに、本文の下端にステータスバーを置く。 */
  const wide = () => WIDE.matches;
  /** 左のドロワーを本文の横に並べられる幅か。 */
  const dockable = () => DOCKABLE.matches;
  /** 左のドロワーを本文の横に並べて出しているか。 */
  const docked = () => dockable() && state.dock;
  const colsNow = () => {
    if (!WIDE.matches) return 1;
    const d = docked();
    return (d ? FOUR_DOCKED : FOUR).matches ? 4 : (d ? THREE_DOCKED : THREE).matches ? 3 : 2;
  };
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
    detail: null, detailError: null, // detail は get_persona の結果から記録を除いたもの
    events: [], // 手元の記録。新しい順（PERSIST で保存する）
    eventsRange: null, // den が持つ記録の { oldest, newest }。get_persona が届くまでは null
    work: null, workError: null, // list_work の結果と、取れなかった理由
    closedHeld: null, // 上へ読み足した閉じた PR { items（新しい順）, end（続きがない） }。まだ読み足していなければ null（apply.js の closedList）
    findings: null, // PR のレビューの指摘。{ repo, by: issue の番号ごとの { rev, rounds, failed } }（findings.js）
    questions: null, // 人格から利用者への質問・承認・連絡（表示中のリポジトリ。ホームでは全リポジトリ）。{ repo, rev, list, failed }（questions.js）
    inbox: null, // インボックスの、全リポジトリの答えを待つ質問・承認・連絡。形は questions と同じ（questions.js）
    questionBusy: null, // 質問のカードの選択肢か、質問のカードの「取り下げる」を押して、answer_question か dismiss_question を呼んでいる質問の id
    questionDismiss: null, // 質問のカードの ✕ を押して、「取り下げる」に広げている質問の id
    zoomCopied: null, // 詳細の Bash のコマンドのフィールドで、コピーした直後（2 秒）のフィールドの id（view-zoom.js の copyPressed）
    merges: {}, // 人格ごとのマージ権の記録
    swipeOpen: null, // イシューのタブで、左へずらして開いている issue の行の番号
    drawerSwipeOpen: null, // ドロワーで、左へずらして開いている人格の行の id
    swipeBusy: null, // ずらして出したボタンを押して、マージ権を変えている issue の番号
    laterBusy: null, // ずらして出した「要検討」「進める」「検討」「受け入れ」を押して、set_later か advance_issue か request_review か accept_issue を呼んでいる issue の番号
    laterOver: {}, // 押した「要検討」のフラグと「受け入れ」と「進める」（apply.js の laterOf・externalOf・ownerOf）
    flagOver: {}, // メッセージの記録の seq ごとの、押した要約のフラグ { flagged, rev }（apply.js の flaggedOf）
    flagMenu: null, // 長押しで要約のフラグのメニューを開いている、メッセージの記録の seq（bubble-press.js）
    // 保存する好み（PERSIST）
    filter: 'all', groupFilter: ANY_GROUP, tab: 'log', feedTags: TAGS,
    dock: true, // 左のドロワーを並べられる幅で、出しているか（☰ でたたむ・出す）
    mineFolded: false, // イシューの一覧の上の、表示中の人格の作業中の枠を折りたたんでいるか
    workFolds: WORK_FOLDS, // イシューのタブの「要検討」（later）「外から」（ext）「イシューなし PR」（loose）の見出しをたたんでいるか。リポジトリごと
    // その場だけのもの
    cols: 1, // 本文のペインの並べ方（1: 下のタブで 1 つずつ、2: 選んだ組の 2 つ、3: 選んだ組の 2 つと残りの組の一覧、4: 4 つとも）。幅とドロワーで決まる（下で決める）。並べるペインは common.js の facesOf
    drawerOpen: false, // 左のドロワーを本文の上に重ねて出しているか（並べられない幅）
    side: null, // 3 列で、列にない詳細（'detail'）かイシューの詳細（'issue'）を、右からのドロワーに出しているか
    issuePick: null, // イシューの詳細に出す issue か PR の番号（人が行を押して選んだもの）。選んでいなければ null（view-work.js の issueOf）
    issueRead: 0, // イシューの詳細の本文（get_issue）を読み終えた回数。描き直しの合図だけに使う（読んだ本文は view-work.js が持つ）
    searchOpen: false,
    query: '', // ドロワーの検索語。打ったままの値（入力フィールドに返すので、前後の空白も消さない）
    filterOpen: false, // ドロワーの絞り込みのメニュー
    accountOpen: false, // ドロワーの「設定」のメニュー（アカウント）
    personaOpen: false, // ヘッダーのバーの人格のメニュー
    recentOpen: false, // 人格のメニューの「近日の記録」のサブメニュー（人格のメニューを開いている間だけ出す。メニューを開くたびに閉じた形から）
    modelOpen: false, // 人格のメニューの「モデル」のサブメニュー（近日の記録のサブメニューと同じ。どちらか 1 つだけ開く）
    mergeOpen: false, // ヘッダーのバーのマージ権のメニュー（1 列のイシューのタブ）
    loggingOut: false, // /logout に送っている間
    pickOpen: false, // 担当を増やすシートの送るボタンの ▾ のメニュー（グループ）
    fromOpen: false, // 担当を増やすシートの「引き継ぎ元」のメニュー
    feedOpen: false, // 絞り込みのメニュー（ヘッダーのバー）
    sheetOpen: false, // 担当を増やすシート
    sheetFor: null, // リポジトリと担当の画面のメンバーの「＋」から開いたシートの、増やす先のメインの id。ほかは null（表示中の人格のメイン）
    sheetSeq: 0, // シートを開いた回の番号。開くたびに進める
    retireAsk: null, // おいとまの確認を出している担当の id（view-team.js）
    zoom: null, // 詳細のタイムライン（ログの行や吹き出しを押すと開く）。開いている間は { center, from, events, ... }
    splitDraft: { ...EMPTY_DRAFT }, splitErr: '',
    splitDraftMain: null, // 書きかけ（splitDraft）を書いたシートの、増やす先のメインの id。開くシートのメインが変わったら書きかけを空にする（view-team.js の setSheet）
    busy: new Set(), // 操作中の人格
    toasts: [],
    atBottom: true, // ログの流れの一番下（最新）にいるか
    away: false, // 流れを画面 1 つ分より上まで戻したか。一番下に戻るまで true のまま
    ...REPOS_STATE, // リポジトリの画面（view-repos.js）
    ...STORE_STATE, // 保存とバックアップの画面（view-store.js）
    ...FILTER_STATE, // コマンドフィルターの画面（view-filter.js）
    ...MEETING_STATE, // 会議と共有のメモリの画面（view-meeting.js）
    ...REPORT_STATE, // レポートの画面（view-report.js）
    ...INBOX_STATE, // インボックスの画面（view-inbox.js）
    ...NOTIFY_STATE, // インボックスの画面のベルから開く「通知」のシート（view-notify.js）
    ...SUPPORT_STATE, // サポートの開き方（support.js）
    ...HOME_STATE, // ホームのタイムラインと対応中の issue（home.js）
  }, { persist: PERSIST, render });
  useStore(store);
  const { state, set, reread } = store;
  // ペインの並べ方は、保存したドロワーの出し方を読んだ後に決める（初めて描く前）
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
  for (const create of [createViewWork, createViewTeam, createViewStream, createViewZoom, createViewShell, createLoad, createLive, createFlow, createReload, createActions, createPersonaSwipe, createBubblePress, createAddress, createViewRepos, createViewStore, createViewFilter, createViewMeeting, createViewReport, createViewInbox, createViewNotify, createSupport, createFindings, createQuestions, createHome, createLinks]) share(create(ctx));
  share({ wide, dockable, docked, switchTo, setDrawer, setSide, openIssueOf, openLogOf, openZoomOf });
  const { pageDown, pageMove, pageUp, pageCancel, pageClick, swipeStop, personaKey, pressDown, pressMove, pressEnd } = ctx;
  const { bubDown, bubMove, bubEnd, bubContext, bubClick } = ctx;
  const { leaveScope, enterScope, flowScope } = ctx;
  const { setTab, setFeedTags, toggleFeedTag, swipeDown, swipeMove, swipeTouchMove, swipeUp, swipeCancel, swipeClick, swipeFocus, swipeBlur } = ctx;
  const { sheetView, setSheet, retireView, askRetire, closeRetire, confirmRetire } = ctx;
  const { openZoom, openZoomAt, openZoomMessage, dropZoom, zoomReset, zoomFollow, toggleZoomBlock, zoomBefore, zoomAfter, zoomActionClick, zoomActionAux } = ctx;
  const { personaView, placeRecent, shownMain, togglePick, choosePick, toggleFrom, chooseFrom, placeFrom, statusView, chooseFilter, toggleSearch, drawerView, logout, toastsView } = ctx;
  const { applyInitial, relink } = ctx;
  const {
    flowEl, flowBefore, flowAfter, selfMoved, syncPane, paneMoved, flowDirty, flowMark, workDirty, workMark, workBefore, workAfter, measureRest,
    olderIfChanged, closedIfChanged, onScroll, onScrollEnd, onTouchStart, onTouchEnd, releaseAway, onResize, toBottom, toQuestion, questionPending, refresh, retryList, workEl, syncCol,
  } = ctx;
  const { openZoomLatest } = ctx;
  const { reloadNow } = ctx;
  const { personaAct, setModel, swipePower, changeMerge, swipeMerge, swipeLater, swipeAdvance, swipeReview, swipeAccept, flagDigest, doSplit, closedSplit, fromOf } = ctx;
  const { syncAddress, openedByHand, issueByHand, pushLayer, closeByHand, scopeEntry, scopeLeft, openPending, applyEntry, startAddress } = ctx;
  const { reposView, repoSheetView, reposClick, reposInput, reposChange, reposSubmit, reposEscape } = ctx;
  const { storeView, storeClick, storeInput, storeSubmit } = ctx;
  const { filterView, filterClick, filterInput, filterKey } = ctx;
  const { meetingView, meetingClick } = ctx;
  const { openSupportDialog, closeSupportDialog, supportDialogView, supportClick, supportAux, supportEscape } = ctx;
  const { questionsClick, dismissOutside } = ctx;

  /**
   * 左のドロワーを本文の上に重ねて開閉する。並べられる幅では重ねないので開かない（☰ は並べて出す・たたむ。toggleDrawer）。
   * record なら履歴も合わせる（重ねて開いたら積み、人が閉じたら戻るで外す。address.js）。戻る・進むで合わせるときは record を外す。
   */
  function setDrawer(open, { record = true } = {}) {
    if (dockable()) open = false;
    // 右からのドロワーは 3 列だけのもので、3 列はいつも並べられる幅なので、重ねたドロワーとは同時に出ない
    if (record && open && !state.drawerOpen) pushLayer('drawer');
    if (record && !open && state.drawerOpen) closeByHand('drawer');
    // 閉じるときは、ずらして開いたドロワーの行も戻す
    set(open ? { drawerOpen: true } : { drawerOpen: false, filterOpen: false, accountOpen: false, drawerSwipeOpen: null });
  }

  /** 「☰」。並べられる幅では、ドロワーを本文の横に出す・たたむ（保存する）。並べられない幅では、本文の上に重ねて開く・閉じる。 */
  function toggleDrawer() {
    if (!dockable()) return setDrawer(!state.drawerOpen);
    const dock = !state.dock;
    set(dock ? { dock } : { dock, filterOpen: false, accountOpen: false });
    onCols();
  }

  /**
   * 右からのドロワー（3 列で、列にない詳細かイシューの詳細を出す）を開閉する。kind は 'detail' か 'issue'、閉じるときは null。
   * 3 列で、そのペインが列にないときだけ開く。record の扱いは setDrawer と同じ（開いたら積み、人が閉じたら戻るで外す）。内容を替えるだけなら積まない。
   */
  function setSide(kind, { record = true, keep = false } = {}) {
    if (kind && (state.cols !== 3 || faces().includes(kind))) kind = null;
    if (kind === state.side) return;
    if (record && kind && !state.side) pushLayer('side');
    // keep は、閉じると同時に組を替えたとき（戻るで外した後、着いた項目を替えた後の表示で置き換える。address.js の closeByHand）
    if (record && !kind) closeByHand('side', { keep });
    set({ side: kind, swipeOpen: null });
  }
  /** 右からのドロワーを閉じる。列の数が変わったとき、描けなかったときも、人が閉じたときと同じ道を通す（積んだ項目を戻るで外す）。 */
  const closeSide = () => setSide(null);

  /**
   * ログの行か吹き出しを押した。押した項目を中心に開き、開けたら 1 列ではその場で詳細に替え、3 列で詳細が列にないときは右からのドロワーに出す
   * （開けなければ、ログのまま）。
   * seq は押した項目の記録（吹き出しで、表示している人格の側の記録がなければ null）。今選んでいる記録と同じなら読み直さず、詳細を出すだけにする（詳細の位置を保つ）。
   */
  function openDetail(open, seq) {
    const toSide = state.cols === 3 && !faces().includes('detail');
    const run = () => {
      const z = state.zoom;
      const same = !!z && z.picked && !z.error && seq !== null && z.center === seq;
      if (!same) open();
      const opened = same || (state.zoom !== z && state.zoom && state.zoom.picked);
      if (opened && state.cols === 1 && state.tab !== 'detail') setTab('detail', { save: false });
      return opened;
    };
    // 右からのドロワーは、開けたときだけ開く（隠れた詳細を開いたとき（openedByHand）の積み方ではなく、ドロワーの層として積む）。開けなければそのまま
    if (toSide) { if (run() && state.side !== 'detail') setSide('detail'); }
    else openedByHand(run);
  }

  /**
   * イシューの行（issue か PR）を押した。その issue をイシューの詳細に出す。1 列ではその場でイシューの詳細に替え（履歴に積む）、
   * 3 列でイシューの詳細が列にないときは右からのドロワーに出す。
   */
  function openIssue(n) {
    if (state.cols === 3 && !faces().includes('issue')) {
      setSide('issue');
      set({ issuePick: n, swipeOpen: null });
      return;
    }
    issueByHand(() => {
      set({ issuePick: n, swipeOpen: null });
      if (state.cols === 1 && state.tab !== 'issue') setTab('issue', { save: false });
    });
  }

  /**
   * ほかの画面（ホームの「古い回はイシューの詳細で」、タイムラインの番号と ↗）から、人格 id のページへ移って issue（か PR）n をイシューの詳細に出す。
   * 移ったときは、人格を切り替えた履歴の項目（scopeEntry）の中で出し、層は積まない（戻る 1 回で元の画面へ戻る）。
   * 1 列ではイシューの詳細のタブに、ペインを並べる幅でイシューの詳細のペインがなければイシューの組に替える（3 列でも右からのドロワーにしない）。
   * 表示中の人格なら、イシューの行を押したときと同じ（2 列でイシューの詳細のペインがなければ、イシューの組に替えてから）。移れなければ（インターフェースがない）何もしない。
   */
  function openIssueOf(id, n) {
    if (id === scopedTo) {
      if (state.cols === 2 && !faces().includes('issue')) setTab('issues', { save: false });
      return openIssue(n);
    }
    if (!switchTo(id)) return;
    if (state.cols === 1) setTab('issue', { save: false });
    else if (!faces().includes('issue')) setTab('issues', { save: false });
    set({ issuePick: n, swipeOpen: null });
  }

  /**
   * ホームのタイムラインの記録の行か吹き出しを押した（#696）。人格 id のページへ移り、target（{ seq } か { at }。openZoomAt と同じ）を中心に詳細を開く。
   * 人格のログで行・吹き出しを押したときと同じく、seq で開くものだけにマークを付ける。移ったときは、人格を切り替えた履歴の項目（scopeEntry）の中で開き、層は積まない
   * （戻る 1 回でホームへ戻る）。1 列では詳細のタブに替え、ヘッダーのバーの「‹」でもホームへ戻れるよう、項目にマークを付ける（address.js の markBackHome）。
   * ペインを並べる幅で詳細のペインがなければログの組に替える（3 列でも右からのドロワーにしない）。ログは移った先の初めの形（一番新しいところ）のまま。
   */
  function openZoomOf(id, target) {
    if (!switchTo(id)) return;
    openZoomAt(target, null, target.seq !== undefined);
    if (state.cols === 1) {
      setTab('detail', { save: false });
      ctx.markBackHome();
    } else if (!faces().includes('detail')) setTab('log', { save: false });
  }

  /** ほかの画面（ホームのタイムラインの人格の名前）から、人格 id のページ（ログ）へ移る。イシューの組を選んでいたら、ログの組に替える。 */
  function openLogOf(id) {
    if (id !== scopedTo && !switchTo(id)) return;
    // 移った後のタブは log か issues（switchTo が詳細とイシューの詳細を一覧に戻す）
    if (state.tab !== 'log') setTab('log', { save: false });
  }

  /**
   * 1 列のヘッダーのバーの「‹」（band）と下のタブ。詳細からはログへ、イシューの詳細からはイシューへ戻る。
   * ホームのタイムラインから開いた詳細（openZoomOf）の「‹」は、ブラウザの戻ると同じくホームへ戻る（#696）。
   */
  function backToList({ band = false } = {}) {
    if (band && state.tab === 'detail' && ctx.backHomeHere()) { history.back(); return; }
    if (state.tab === 'detail') { setTab('log'); closeByHand('zoom'); }
    else if (state.tab === 'issue') { setTab('issues'); closeByHand('issue'); }
  }

  /* ---------- 表示する人格の差し替え ----------
     ドロワーの行と、ログを左右に払う操作（persona-swipe.js）で、ページを読み直さずに表示する人格を差し替える。
     アドレスを /p/<id>（ホームは /）に替えて履歴に積み、戻る・進む（popstate）でも差し替える。
     離れる人格の、人格ごとの state（KEPT）と読み込みの手元の値（load.js の leaveScope）は覚えておく。
     見たことのある人格は、覚えた内容をすぐに出し、差分を読んで新しくする。初めての人格は、保存した好みと手元の記録から始める。
     選んだタブは人格によらず 1 つなので、差し替えてもそのまま。
     その場だけのもの（SCOPE_RESET。シート、メニュー）は、どちらでも初めの形に戻す。
     読み足した閉じた PR（closedHeld）は人格ごとに覚え（KEPT）、戻ったときの issue と PR につながらなければ捨てる（apply.js の heldJoins）。
     イシューの一覧は、直近の閉じた PR が 3 件見える初めの位置から見せる（flow.js の startTop）。
     issue と PR（REPO_KEPT）と、issue の番号で持つフラグ（REPO_RESET。押した「要検討」、操作中の issue）はリポジトリのものなので、
     同じリポジトリの人格の間では持ち越し、別のリポジトリへ移ったら捨てる。差し替えたら、変化の通知を差し替えた人格でつなぎ直す。
     覚えるのは最近離れた KEPT_MAX 人まで。古いものから捨てる。 */
  const KEPT = {
    detail: null, detailError: null, events: [], eventsRange: null,
    feedTags: TAGS, closedHeld: null,
  };
  // インボックスの質問（state.inbox）は全リポジトリの分なので、人格を替えても持ち越す（questions.js）
  const REPO_KEPT = { work: null, workError: null, findings: null, questions: null };
  const REPO_RESET = { laterOver: {}, laterBusy: null, swipeBusy: null };
  const SCOPE_RESET = {
    zoom: null, sheetOpen: false, sheetFor: null, retireAsk: null, pickOpen: false, fromOpen: false, feedOpen: false, splitDraft: { ...EMPTY_DRAFT }, splitErr: '',
    swipeOpen: null, atBottom: true, away: false, issuePick: null,
    drawerOpen: false, side: null, filterOpen: false, accountOpen: false, personaOpen: false, recentOpen: false, modelOpen: false, mergeOpen: false, flagMenu: null,
    // ほかの人格へ移ったら、リポジトリの画面も閉じる（戻るで、その画面の項目に戻れば開き直す）
    reposOpen: false, repoSel: null, repoDraft: null, repoDialog: null, memberMenu: null, reposMenu: false, napAllAsk: false,
    // 保存とバックアップの画面の打ちかけと断られた理由は、ON/OFF を替えている間だけ残す（storeLeft。view-store.js）
    storeOpen: false,
    // コマンドフィルターの画面も閉じ、打ちかけを捨てる（view-filter.js）
    filterPage: null, lfDraft: null, lfSaveErr: '', sfQuery: '', sfOpen: null, lgQuery: '',
    // 会議と共有のメモリの画面も閉じる（view-meeting.js）
    meetingOpen: false, smOpen: null,
    // レポートの画面も閉じる（view-report.js）
    reportOpen: false, rpPick: null, rpMonthOpen: false,
    // インボックスの画面も閉じる（view-inbox.js）。そのベルから開く「通知」のシートも閉じる（view-notify.js）
    inboxOpen: false, notifyOpen: false,
  };
  const KEPT_MAX = 8;
  const kept = new Map(); // 人格の id → { state, load }。離れた順（古いものが先）

  /**
   * 表示する人格を id に差し替える。id が null ならホーム（home.js）。差し替えたら true。インターフェースがないとき、表示中の人格と同じときは false。
   * push なら履歴に積む（address.js の scopeEntry）。
   */
  function switchTo(id, { push = true } = {}) {
    if (!port || id === undefined || id === '') return false;
    // 表示中の人格の行を押したら、ドロワーを閉じ、リポジトリの画面も閉じる（人格の画面に戻る）
    // 重ねたドロワーとリポジトリの画面を両方閉じるときは、履歴を 1 回でまとめて戻す（別々に戻すと、後の popstate で画面が開き直る）
    if (id === scopedTo) {
      // リポジトリの画面と保存とバックアップの画面は、開いていなくても渡す（今の層の下に、もう一方の画面の項目が残っていれば、それもまとめて戻る）
      if (state.drawerOpen || state.reposOpen || state.storeOpen || state.filterPage || state.meetingOpen || state.reportOpen || state.inboxOpen) closeByHand(['drawer', 'repos', 'store', 'filter', 'filters', 'logfilter', 'meeting', 'report', 'reportdoc', 'inbox']);
      ctx.setReport(false, { record: false });
      ctx.setInbox(false, { record: false });
      setDrawer(false, { record: false });
      ctx.setRepos(false, { record: false });
      ctx.setStore(false, { record: false });
      ctx.setMeeting(false, { record: false });
      ctx.setLogFilter(null, { record: false });
      return false;
    }
    swipeStop();
    zoomReset();
    // ホームを離れるときは、列の読んでいた位置を覚える（戻ったら同じ位置を見せる。home.js）
    if (!scopedTo) ctx.homeCarry();
    // 前の人格のアドレスから読んで、まだ開けていない詳細の中心は使わない
    scopeLeft();
    // 移る先の覚えた内容は、離れる人格を足して古いものを捨てる前に取り出す
    const saved = kept.get(id);
    kept.delete(id);
    const sameRepo = repoOf(id) === scopeRepo;
    // 離れる人格は、issue と PR も含めて覚える（別のリポジトリから戻ったときに使う）
    kept.delete(scopedTo);
    kept.set(scopedTo, { state: Object.fromEntries([...Object.keys(KEPT), ...Object.keys(REPO_KEPT)].map(k => [k, state[k]])), load: leaveScope() });
    while (kept.size > KEPT_MAX) kept.delete(kept.keys().next().value);
    setScope(id);
    // 1 列で詳細かイシューの詳細を見ていたら、移った先では一覧から見せる（選んだ記録と issue は持ち越さない）
    if (state.tab === 'detail' || state.tab === 'issue') set({ tab: state.tab === 'detail' ? 'log' : 'issues' }, { save: false });
    if (push) scopeEntry(id);
    flowScope();
    // 同じリポジトリなら issue と PR は今のものを使う（覚えた人格の古い分では置き換えない）
    const restored = saved ? saved.state : { ...KEPT, ...reread(['feedTags', 'events']) };
    // 見出しのたたみ方もリポジトリのもの。別のリポジトリへ移ったら、そのリポジトリの保存を読む（なければ初めの形）
    const repoPatch = sameRepo ? {} : { ...REPO_KEPT, ...REPO_RESET, workFolds: WORK_FOLDS, ...reread(['workFolds']), ...(saved ? pickRepo(saved.state) : {}) };
    const next = { ...SCOPE_RESET, ...ctx.storeLeft(), ...stripRepo(restored), ...repoPatch };
    // コマンドフィルターの画面も閉じるので、作り直しの様子の読み直しを止める（view-filter.js）
    ctx.stopFilterPoll();
    // 覚えた読み足しは、差し替えた先で出す issue と PR につながるときだけ使う（同じリポジトリでは、今の issue と PR）
    if (!heldJoins(next.closedHeld, 'work' in next ? next.work : state.work)) next.closedHeld = null;
    set(next);
    enterScope(saved && saved.load);
    relink();
    return true;
  }
  const pickRepo = s => Object.fromEntries(Object.keys(REPO_KEPT).filter(k => k in s).map(k => [k, s[k]]));
  const stripRepo = s => Object.fromEntries(Object.entries(s).filter(([k]) => !(k in REPO_KEPT)));
  // 戻る・進む。着いた項目のアドレス（人格、ペイン、詳細の中心）と重ねて開いたものに表示を合わせる（address.js）
  window.addEventListener('popstate', applyEntry);

  /**
   * 描き直す。区域を選ばず、ステータスバー、人格、ドロワー、通知、シート（担当を増やす）を毎回描く。lit-html が変わったところだけを書き換えるので、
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
      // 流れの位置を測り直すのは、流れの内容か形が変わりうるときだけ（高さを読むので、描き直すたびには測らない）
      const dirty = flowDirty();
      const anchor = dirty ? flowBefore() : null;
      // 描き直しでブラウザが流れの位置を合わせた分（アンカー、詰まり）も、コンソールが動かしたものとする
      const flowWas = dirty ? flowEl() : null;
      const topWas = flowWas ? flowWas.scrollTop : 0;
      // 一覧（イシューのタブ）の位置も、描き直しでブラウザが合わせた分はコンソールが動かしたものとする。一覧の内容か形が変わりうるときだけ測る
      const workWas = workDirty() ? workEl() : null;
      workMark();
      const workTop = workWas ? workWas.scrollTop : 0;
      // 一覧の上に閉じた PR を読み足しても、見ている項目を画面の同じ高さに保つ（一番上にいれば、一番上を見せ続ける）
      const workAnchor = workWas ? workBefore(workWas) : null;
      // 表示中の人格が一覧から外れたら（おいとました）、詳細も捨てる。開いている間は、見張りで届いた記録を下端に足す
      if (state.zoom && !(scopedTo && shown(scopedTo))) {
        zoomReset(); // 読んでいる途中の結果と、読み直しの予定を当てない
        set({ zoom: null });
      }
      zoomFollow();
      const zoomWas = zoomBefore();
      // ホームの列の、描く前のスクロールの位置（一番上にいれば、届いて上に足した項目をなめらかに出す。home.js）
      ctx.homeBefore();
      // ドロワーの置き方（並べて出している、重ねて出す）。本文の幅と、ドロワーとフッターの置き方を変える。描く前に付ける（描いた後に測る所がある）
      document.documentElement.classList.toggle('den-dock', docked());
      // リポジトリの画面を開いている間は、本文の代わりにその画面を描き、フッター（タブのバー・ステータスバー）は出さない
      // 保存とバックアップの画面（view-store.js）も同じ形で開く
      // コマンドフィルターの画面（view-filter.js）と会議と共有のメモリの画面（view-meeting.js）も同じ形で開く
      // レポートの画面（view-report.js）も同じ形で開く。設定の画面をその上に開いたら、設定の画面を描く（閉じるとレポートの画面に戻る）
      // インボックスの画面（view-inbox.js）も同じ形で開く
      const page = state.reposOpen ? reposView() : state.storeOpen ? storeView() : state.filterPage ? filterView() : state.meetingOpen ? meetingView() : state.reportOpen ? ctx.reportView() : state.inboxOpen ? ctx.inboxView() : null;
      document.documentElement.classList.toggle('den-repos', !!page);
      draw(page ? nothing : statusView(), $('statusbar'));
      // 表示する人格ごとに本文の要素を作り直す（流れと一覧のスクロールの位置とマークを、差し替えた人格に持ち越さない）
      draw(page ?? keyed(scopedTo, personaView()), $('view'));
      draw(drawerView(), $('drawer'));
      draw(toastsView(), $('toasts'));
      // リポジトリの画面の編集のシートの上に、そこから開いた担当を増やすシートとおいとまの確認を重ねるので、リポジトリの画面のシートを先に描く
      draw(html`${repoSheetView()}${sheetView()}${retireView()}${supportDialogView()}${ctx.notifySheetView()}`, sheetHost());
      // 近日の記録とモデルのサブメニューを開いていれば、描いたメニューに合わせて置き直す
      placeRecent();
      // ペインを並べているか（2 列から 4 列）。フッター（ステータスバー）、バッジの置き方を変える
      // ホームの列（home.js の .hcols）も、ペインを並べる形として扱う
      const cols = !!document.querySelector('#view .wcols, #view .hcols');
      document.documentElement.classList.toggle('den-cols', cols);
      document.documentElement.classList.toggle('den-cols3', cols && state.cols === 3);
      document.documentElement.classList.toggle('den-cols4', cols && state.cols === 4);
      zoomAfter(zoomWas);
      $('drawer').classList.toggle('open', state.drawerOpen);
      $('scrim').hidden = !state.drawerOpen;
      // シート（担当を増やす）を開いている間は、後ろ（本文、フッター、ドロワー）を押せず、フォーカスも当たらず、スクロールもしない
      // おいとまの確認、リポジトリの画面のシートとダイアログ（追加・スキャン・狭い幅の編集）と、サポートの紹介のダイアログも同じ
      // インボックスの画面の「通知」のシートも同じ
      const sheet = !!$('splitSheet') || !!$('retireSheet') || !!$('repoSheet') || !!$('napAllSheet') || !!$('supportDlg') || !!$('notifySheet');
      // 「通知」のシートを描けなかった（インボックスの画面を閉じた）ときは、閉じた形に戻す
      if (state.notifyOpen && !$('notifySheet')) set({ notifyOpen: false });
      // おいとまの確認を描けなかった（担当が一覧から外れた、オンになったなど）ときも、閉じた形に戻す。フォーカスは動かさない
      if (state.retireAsk && !$('retireSheet')) set({ retireAsk: null });
      // サポートのダイアログを描けなかった（サポートが一覧から外れた）ときは、手で閉じたときと同じ道で閉じる（待っていれば、待つのをやめる）
      if (state.supportDialog && !$('supportDlg')) closeSupportDialog();
      // シートを描けなかった（表示中の人格がおいとました、一覧から外れたなど）ときは、閉じた形に戻す
      if (state.sheetOpen && !$('splitSheet')) set({ sheetOpen: false, ...closedSplit });
      // 選んでいた引き継ぎ元を選べなくなった（一覧から外れた、エラーになった）ら、下書きも「なし」に戻す（直ったときに黙って戻さない）。
      // 下書きは、それを書いたシートの増やす先のメイン（splitDraftMain）で確かめる。シートを閉じた後も、表示中の人格のメインでは見ない（リポジトリと担当の画面から開いたシートの下書きを消さない）
      if (state.splitDraft.from && state.phase === 'ready') {
        const main = state.splitDraftMain ? byId(state.splitDraftMain) : shownMain();
        if (main && !fromOf(main)) set({ splitDraft: { ...state.splitDraft, from: null } });
      }
      // 引き継ぎ元のメニューを開いていれば、描いた行に合わせて置き直す
      placeFrom();
      // 右からのドロワーを描けなかった（人格を出せない）ときも、閉じた形に戻す（手で閉じたときと同じく、積んだ項目も外す）
      if (state.side && !$('sideDrawer')) closeSide();
      const layout = document.querySelector('.layout');
      if (layout && layout.inert !== sheet) layout.inert = sheet;
      document.documentElement.classList.toggle('den-sheet', sheet);
      // ページはスクロールさせず、ヘッダーのバーの下のペイン（流れ、詳細、一覧）だけをスクロールさせる
      document.documentElement.classList.add('den-flow');
      if (workWas && workWas === workEl()) {
        selfMoved(workWas, workTop);
        // マークの出し入れで一番上の位置が変わるので、描き直した一覧で測り直してから位置を合わせる
        measureRest(workWas);
        workAfter(workWas, workAnchor);
      }
      // イシューの列（幅の広い画面）の要素が新しくなったら、一番上から見せる
      syncCol();
      // スクロールさせる内容の要素が新しくなったら、一覧は初めの位置に置き、流れは一番下か覚えた位置に置く
      // 返事待ちの人格を開いて、答えを待つ質問のカードへ移るのを待っている間も合わせる（flow.js の toQuestion）
      if (dirty || paneMoved() || questionPending()) {
        syncPane();
        flowAfter(anchor);
        if (flowWas && flowWas === flowEl()) selfMoved(flowWas, topWas);
      }
      flowMark();
      olderIfChanged();
      closedIfChanged();
      // PR のレビューの指摘を、今の一覧の PR の分と今のリビジョンで読む（findings.js）
      ctx.syncFindings();
      // 人格から利用者への質問を、今のリビジョンで読む（questions.js）
      ctx.syncQuestions();
      // 答え済み・取り下げの質問の通知を閉じる（view-notify.js）
      ctx.notifySweep();
      // ホームのタイムラインと対応中の issue を、今のリビジョンで読む（home.js）
      ctx.syncHome();
      // 詳細のペインは、何も押していなければ一番新しい記録の辺りを見せる。
      // 詳細のペインを描いていない（1 列でほかのタブ、読み込み中、blocked など）間は、一番新しい記録についていくだけの詳細は持たず、読み続けない（ペインを描いたら開き直す）。
      // 人が選んだ詳細は持ったままにし、また詳細のペインを描いたら同じ所を見せる
      // アドレスで開いた詳細の中心は、人格を出せるようになったら開く（address.js）
      openPending();
      const zcol = !!document.querySelector('#view .zcol');
      if (state.zoom && !zcol && !state.zoom.picked) dropZoom();
      else if (zcol && !state.zoom && port && scopedTo && shown(scopedTo)) openZoomLatest();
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
    if (state.filterOpen && !e.target.closest('#dfilter')) set({ filterOpen: false });
    if (state.accountOpen && !e.target.closest('#dacct')) set({ accountOpen: false });
    if (state.pickOpen && !e.target.closest('.addsplit')) set({ pickOpen: false });
    if (state.fromOpen && !e.target.closest('#fromBox')) set({ fromOpen: false });
    if (state.feedOpen && !e.target.closest('#feedBox')) set({ feedOpen: false });
    if (state.personaOpen && !e.target.closest('#personaBox')) set({ personaOpen: false, recentOpen: false, modelOpen: false });
    // 人格のメニューとサブメニューのリンク（チャットを開く、前のセッション）を選んだら、サブメニューごとメニューを閉じる。リンクはそのまま別のタブで開く
    if (e.target.closest('#personaMenu [data-menu-link]')) { set({ personaOpen: false, recentOpen: false, modelOpen: false }); return; }
    // 「モデル」のサブメニューでモデルを選んだら、サブメニューごとメニューを閉じて、den に送る（次のひと眠りから効く）
    const mo = e.target.closest('#personaMenu [data-model]');
    if (mo) { set({ personaOpen: false, recentOpen: false, modelOpen: false }); setModel(mo.dataset.id, mo.dataset.model); return; }
    if (state.mergeOpen && !e.target.closest('#mergeBox')) set({ mergeOpen: false });
    // リポジトリの画面のメンバーの行の「⋯」のメニュー。ほかの行の「⋯」を押したときは、そちらを開き直す（view-repos.js）
    if (state.memberMenu && !e.target.closest('.rmbox')) set({ memberMenu: null });
    // リポジトリの画面のヘッダーの「⋯」のメニュー（view-repos.js）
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
    // サポートの開き方（紹介のダイアログの「キャンセル」「開く」、ヘッダーのバーの「🛟 サポート」。support.js）
    if (supportClick(e)) return;
    // den の中のページへのリンク（文の中の番号、issue・PR の記録の ↗、人格の名前、ホームの「古い回はイシューの詳細で」。links.js）。
    // ログの記録の行と吹き出し、詳細のフィールドの中にもあるので、それらの押下より先に受ける
    if (ctx.linkClick(e)) return;
    // 詳細の Bash のコマンドのフィールドの右上のコピーと、下の段の「🛟 解説 ↗」（view-zoom.js）。フィールドの開閉より先に受ける
    if (zoomActionClick(e)) return;
    // ログの質問のカード（選択肢を押すと答える、「チャットで答える」は #q12 をコピーしてリンクを開く。questions.js）
    if (questionsClick(e)) return;
    // ホームの下のスイッチと、ドロワーの「ホーム」の行（home.js）
    if (ctx.homeClick(e)) return;
    // ドロワーの「レポート」の行と、レポートの画面（一覧の行、月の絞り込み、「‹」。view-report.js）
    if (ctx.reportClick(e)) return;
    // インボックスの画面のベルと「通知」のシート（view-notify.js）
    if (ctx.notifyClick(e)) return;
    // ドロワーの「インボックス」の行（view-inbox.js。カードの上の押下は questionsClick が先に受ける）
    if (ctx.inboxClick(e)) return;
    // リポジトリの画面（設定のメニューの「リポジトリと担当」、一覧、追加・スキャン・編集・クローン、メンバー）
    if (reposClick(e)) return;
    // 保存とバックアップの画面（設定のメニューの「保存とバックアップ」、GitHub にバックアップのスイッチ）
    if (storeClick(e)) return;
    // コマンドフィルターの画面（設定のメニューの「コマンドフィルター」、保存、標準フィルターの行とスイッチ）
    if (filterClick(e)) return;
    // 会議と共有のメモリの画面（設定のメニューの「会議と共有のメモリ」、頻度、「今すぐ開く」、共有のメモリの行とスイッチ）
    if (meetingClick(e)) return;
    // 詳細のタイムライン。フィールド（とその下端のボタン）を押すと全文を開く・閉じる。リンク（↗）はそのまま開く
    if (e.target.closest('[data-zoom-retry]')) { const z = state.zoom; if (z) openZoomAt(z.target, z.from, z.mark); return; }
    const zexp = e.target.closest('[data-zexp]');
    if (zexp) {
      const blk = zexp.closest('.zblk');
      // フィールドの字をなぞって選んだ後の click では開閉しない（全文表示のボタンは除く）
      const picked = window.getSelection();
      if (!e.target.closest('.zmore') && picked && !picked.isCollapsed && blk && blk.contains(picked.anchorNode)) return;
      if (blk && (blk.dataset.over || blk.classList.contains('open'))) toggleZoomBlock(zexp.dataset.zexp);
      return;
    }
    // ログの記録の行と会話の吹き出しを押すと、詳細を開く（1 列では詳細のタブに替える。隠れていた詳細を開いたら履歴に積む）
    const zr = e.target.closest('[data-zoom]');
    if (zr) { openDetail(() => openZoom(Number(zr.dataset.zoom), zr.closest('li')?.dataset.k), Number(zr.dataset.zoom)); return; }
    const bub = e.target.closest('[data-msg]');
    if (bub) {
      const id = Number(bub.dataset.msg);
      openDetail(() => openZoomMessage(id, bub.closest('li')?.dataset.k), id);
      return;
    }
    // 1 列のヘッダーのバーの「‹」。一覧に戻る
    if (e.target.closest('[data-back]')) { backToList({ band: true }); return; }
    const tb = e.target.closest('[data-tab]');
    if (tb) {
      // 1 列で、詳細から「ログ」に、イシューの詳細から「イシュー」に戻ったら、行を押して積んだ項目を戻るで外す（戻ると詳細の中心か選んだ issue を捨て、一覧の読んでいた位置を見せる）
      if (state.cols === 1 && ((state.tab === 'detail' && tb.dataset.tab === 'log') || (state.tab === 'issue' && tb.dataset.tab === 'issues'))) { backToList(); return; }
      // 1 列で、詳細からもう一方の組に替えたときも、行を押して積んだ項目を外す（着いた項目は、替えた後の表示で置き換える）
      const leave = state.cols === 1 ? { detail: 'zoom', issue: 'issue' }[state.tab] : null;
      setTab(tb.dataset.tab);
      if (leave) closeByHand(leave, { keep: true });
      return;
    }
    if (e.target.closest('[data-to-bottom]')) { toBottom(); return; }
    if (e.target.closest('[data-feed-toggle]')) { set({ feedOpen: !state.feedOpen }); return; }
    if (e.target.closest('[data-persona-toggle]')) { set({ personaOpen: !state.personaOpen, recentOpen: false, modelOpen: false }); return; }
    // 人格のメニューの「近日の記録」と「モデル」。右にサブメニューを出す・閉じる（もう一方のサブメニューは閉じる）
    if (e.target.closest('[data-recent-toggle]')) { set({ recentOpen: !state.recentOpen, modelOpen: false }); return; }
    if (e.target.closest('[data-model-toggle]')) { set({ modelOpen: !state.modelOpen, recentOpen: false }); return; }
    if (e.target.closest('[data-merge-toggle]')) { set({ mergeOpen: !state.mergeOpen }); return; }
    // 人格のメニューの「担当を増やす」。担当を増やすシートを開く（名前のフィールドにフォーカスする）。書きかけの名前と始め方は前のまま出す
    if (e.target.closest('[data-split-new]')) { setSheet(true); return; }
    // 人格のメニューの「おいとま」。すぐには呼ばず、確認を出す。確認の「キャンセル」・後ろの暗い所で閉じ、「おいとま」で retire を呼ぶ
    const ra = e.target.closest('[data-retire-ask]');
    if (ra) { askRetire(ra.dataset.retireAsk); return; }
    if (e.target.closest('[data-retire-close]')) { closeRetire(); return; }
    if (e.target.closest('[data-retire-go]')) { confirmRetire(); return; }
    const ftag = e.target.closest('[data-feed-tag]');
    if (ftag) { toggleFeedTag(ftag.dataset.feedTag); return; }
    const preset = e.target.closest('[data-feed-preset]');
    if (preset) { setFeedTags(preset.dataset.feedPreset === 'all' ? TAGS : MAIN_TAGS); return; }
    if (e.target.closest('[data-pick-toggle]')) { togglePick(); return; }
    const pick = e.target.closest('[data-pick]');
    if (pick) { choosePick(pick.dataset.pick); return; }
    // 担当を増やすシートの「引き継ぎ元」の行。メニューを開け閉めし、項目を選ぶと引き継ぎ元を替えて閉じる（押せない項目は disabled で click が来ない）
    if (e.target.closest('[data-from-toggle]')) { toggleFrom(); return; }
    const fr = e.target.closest('[data-from]');
    if (fr) { chooseFrom(fr.dataset.from); return; }
    // 送る間のマージ権の切り替えと、ずらして出したボタン（aria-disabled）は、押しても何もしない
    const off = e.target.closest('[data-merge-mode][aria-disabled="true"], [data-act][aria-disabled="true"], [data-swipe-act][aria-disabled="true"], [data-later-act][aria-disabled="true"], [data-advance-act][aria-disabled="true"], [data-review-act][aria-disabled="true"], [data-accept-act][aria-disabled="true"]');
    if (off) { e.preventDefault(); return; }
    // イシューの一覧の上の作業中の枠を、折りたたむ・開く
    if (e.target.closest('[data-mine-fold]')) { set({ mineFolded: !state.mineFolded }); return; }
    // イシューの一覧の「要検討」「外から」「イシューなし PR」の見出しを、たたむ・開く
    const wf = e.target.closest('[data-work-fold]');
    if (wf) { const k = wf.dataset.workFold; set({ workFolds: { ...state.workFolds, [k]: !state.workFolds[k] } }); return; }
    const mm = e.target.closest('[data-merge-mode]');
    // マージ権のメニュー（1 列）は、選んでも開いたままにする（押した値と、呼んでいる間の押せない形を見せる）。外の押下か Esc で閉じる
    if (mm) { if (scopedTo) changeMerge(scopedTo, mm.dataset.mergeMode, [], true); return; }
    const sw = e.target.closest('[data-swipe-act]');
    // キーで押したとき（click の detail が 0）は、終わった後も行を開いたままにする
    if (sw) { swipeMerge(Number(sw.dataset.swipeAct), e.detail === 0); return; }
    const lt = e.target.closest('[data-later-act]');
    if (lt) { swipeLater(Number(lt.dataset.laterAct), e.detail === 0); return; }
    const av = e.target.closest('[data-advance-act]');
    if (av) { swipeAdvance(Number(av.dataset.advanceAct), e.detail === 0); return; }
    const rv = e.target.closest('[data-review-act]');
    if (rv) { swipeReview(Number(rv.dataset.reviewAct), e.detail === 0); return; }
    const ac = e.target.closest('[data-accept-act]');
    if (ac) { swipeAccept(Number(ac.dataset.acceptAct), e.detail === 0); return; }
    // イシューのタブの issue の行。ずらした直後の click と、開いている行を押したとき（戻す）は issue を開かない
    if (swipeClick(e)) return;
    // イシューの行（issue か PR）。行を押すとイシューの詳細に出す。右端の ↗（GitHub を開くリンク）は行の外に置き、そのまま開く
    const ir = e.target.closest('[data-issue]');
    if (ir) { openIssue(Number(ir.dataset.issue)); return; }
    const b = e.target.closest('[data-act]');
    if (b) {
      e.stopPropagation();
      // 人格のメニューの項目なら、押したらメニューを閉じる
      if (state.personaOpen && b.closest('#personaMenu')) set({ personaOpen: false, recentOpen: false, modelOpen: false });
      // ドロワーの行をずらして出した電源のボタン。押したら行を戻す
      if (b.closest('.dsw')) swipePower(b.dataset.act, b.dataset.id);
      else personaAct(b.dataset.act, b.dataset.id);
      return;
    }
    // ドロワーの行。行のどこを押してもその人格へ移る。名前のリンクを新しいタブで開く操作（修飾キー）はブラウザに任せる。
    // 行の中の押せる部品（ボタン、名前のほかのリンク、押す用のマーク）を押したときは移らない
    const go = e.target.closest('[data-go]');
    if (go) {
      const inner = e.target.closest('button, input, select, textarea, a:not(.plink), [role="button"], [data-act], [data-group], [data-filter]');
      if (inner && go.contains(inner)) return;
      if (e.target.closest('a') && (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey)) return;
      // サポートの行は、人格の画面に移らず、紹介のダイアログを出す（support.js）
      if (go.dataset.go === supportOf()?.id) { e.preventDefault(); openSupportDialog({ from: go.querySelector('.plink') }); return; }
      // 移ったときと、表示中の行を押した（ドロワーを閉じる）ときだけ、名前のリンクの移動を止める。移れないときはリンクのまま開く
      const id = go.dataset.go;
      const here = id === scopedTo && !!port;
      const moved = switchTo(id);
      if (moved || here) e.preventDefault();
      // 返事待ちの人格は、ログを出して、答えを待つ一番新しい質問のカードへ移る（#821）。ログが見えていればペインはそのまま
      if ((moved || here) && byId(id)?.awaiting_reply) {
        if (!logShown()) setTab('log', { save: false });
        toQuestion();
      }
      return;
    }
    if (e.target.closest('[data-retry]')) { retryList(); return; }
    if (e.target.closest('[data-reload]')) { refresh(); return; }
    const rl = e.target.closest('[data-reload-panel]');
    if (rl) { reloadNow(); return; }
    // 閉じるボタン、後ろの暗い所、フォームの「キャンセル」で、シートを閉じる
    if (e.target.closest('[data-sheet-close], [data-split-cancel]')) { setSheet(false); return; }
    if (e.target.closest('[data-open-drawer]')) { toggleDrawer(); return; }
    if (e.target.closest('[data-close-drawer]') || e.target === $('scrim')) { setDrawer(false); return; }
    if (e.target.closest('[data-side-close]')) { closeSide(); return; }
    if (e.target.closest('[data-filter-toggle]')) { set({ filterOpen: !state.filterOpen }); return; }
    const choice = e.target.closest('[data-filter]');
    if (choice) { chooseFilter({ filter: choice.dataset.filter }); return; }
    const gchoice = e.target.closest('[data-group]');
    if (gchoice) { chooseFilter({ groupFilter: gchoice.dataset.group }); return; }
    if (e.target.closest('[data-toggle-search]')) { toggleSearch(); return; }
    if (e.target.closest('[data-account-toggle]')) { set({ accountOpen: !state.accountOpen }); return; }
    if (e.target.closest('[data-logout]')) { logout(); return; }
  });
  // 入力の下書き。描き直しても入力フィールドは作り直されず、値は今の値と同じなので書き換わらない
  document.addEventListener('input', e => {
    if (e.target.id === 'splitName') set({ splitDraft: { ...state.splitDraft, name: e.target.value } });
    if (e.target.id === 'q') set({ query: e.target.value });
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
  // イシューのタブの issue の行を左へずらす（view-work.js）。指でもマウスでも
  document.addEventListener('pointerdown', swipeDown, { passive: true });
  document.addEventListener('pointermove', swipeMove, { passive: true });
  // ずらしている間の指の動きを、ブラウザのスクロールの操作にしない（受け手が preventDefault するので passive にしない）
  document.addEventListener('touchmove', swipeTouchMove, { passive: false });
  document.addEventListener('pointerup', swipeUp, { passive: true });
  document.addEventListener('pointercancel', swipeCancel, { passive: true });
  document.addEventListener('lostpointercapture', swipeCancel, { passive: true });
  // ログを左右に払って隣の人格へ移る（persona-swipe.js）。払った直後の click は、ほかの受け手より先に捨てる
  document.addEventListener('pointerdown', pageDown, { passive: true });
  document.addEventListener('pointermove', pageMove, { passive: true });
  document.addEventListener('pointerup', pageUp, { passive: true });
  document.addEventListener('pointercancel', pageCancel, { passive: true });
  window.addEventListener('click', pageClick, { capture: true });
  // Alt+↑↓ で前後の人格へ移る（persona-swipe.js）
  document.addEventListener('keydown', personaKey);
  // ドロワーの行を押した瞬間のマーク（persona-swipe.js）
  document.addEventListener('pointerdown', pressDown, { passive: true });
  document.addEventListener('pointermove', pressMove, { passive: true });
  for (const type of ['pointerup', 'pointercancel']) document.addEventListener(type, pressEnd, { passive: true });
  // 会話の吹き出しの長押し（bubble-press.js）。長押しの後に来る click は、ほかの click より先に捨てる
  document.addEventListener('pointerdown', bubDown, { passive: true });
  document.addEventListener('pointermove', bubMove, { passive: true });
  for (const type of ['pointerup', 'pointercancel']) document.addEventListener(type, bubEnd, { passive: true });
  document.addEventListener('contextmenu', bubContext);
  // サポートのリンクを中ボタンで開いたときも、オフならオンにする（support.js）。長押し・右クリックのメニューでは、閉じただけのこともあるのでオンにしない
  document.addEventListener('auxclick', supportAux);
  document.addEventListener('auxclick', zoomActionAux);
  window.addEventListener('click', bubClick, { capture: true });
  // ずらす行のリンクを、マウスでつかんで引きずらない（ずらす操作にする）
  document.addEventListener('dragstart', e => { if (e.target.closest?.('.wslide')) e.preventDefault(); });
  document.addEventListener('focusin', swipeFocus);
  document.addEventListener('focusout', swipeBlur);
  // Esc で、描かれて開いているメニューを 1 つ閉じる。メニューがなければ右からのドロワーを、それもなければシートを、シートもなければ重ねたドロワーを閉じる。
  // 変換中の Esc は変換の取り消しに使う
  // 近日の記録とモデルのサブメニューは人格のメニューの中にあるので、人格のメニューより先に閉じる（Esc 1 回でサブメニューだけ）
  // 3 つ目は閉じた値（なければ false）。要約のフラグのメニューは開いている行の id で持つので、閉じたら null
  const MENUS = [['pickOpen', 'splitPickMenu'], ['fromOpen', 'splitFromMenu'], ['feedOpen', 'feedMenu'], ['recentOpen', 'recentMenu'], ['modelOpen', 'modelMenu'], ['personaOpen', 'personaMenu'], ['mergeOpen', 'mergeMenu'], ['filterOpen', 'dfiltermenu'], ['accountOpen', 'acctmenu'], ['rpMonthOpen', 'rpMonthMenu'], ['flagMenu', 'flagMenu', null], ['memberMenu', 'memberMenu', null], ['reposMenu', 'reposMenu']];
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
    // 担当を増やすシートは、リポジトリの画面の編集のシートの上にも開くので、そのシートより先に閉じる
    else if (state.sheetOpen) setSheet(false);
    else if (supportEscape()) { /* サポートの紹介のダイアログを閉じた */ }
    else if (ctx.notifyEscape()) { /* インボックスの画面の「通知」のシートを閉じた */ }
    else if (reposEscape()) { /* リポジトリの画面の追加・スキャン・編集のシートを閉じた */ }
    else if (state.side) closeSide();
    else if (state.drawerOpen) setDrawer(false);
  });
  // 重ねたドロワーは、並べられる幅に変わったら閉じる（並べて出す）。1 列とペインを並べる幅の行き来でも閉じる
  for (const q of [WIDE, DOCKABLE]) q.addEventListener('change', () => setDrawer(false));
  /**
   * ペインの並べ方が変わった（幅が変わった、ドロワーを並べて出した・たたんだ）。イシューの一覧は、読み足した閉じた PR を残したまま、新しい一覧の要素を初めの位置から見せる（flow.js の startTop）。
   * ログの流れと詳細のペインは、並べ方が変わっても同じ所（1 列のペインか、並べた列）に出し続けるなら作り直さないので触らない（読み足しの途中を止めない）。
   * 作り直す（1 列とペインを並べる形を行き来する、列から外れる・列に入る、右からのドロワーから列に移る）ときは、ログの読んでいた位置（flowCarry。ログが画面になければ前に覚えた位置のまま）と、
   * 詳細の見ている位置（押した項目、マーク、位置。zoomCarry）を引き継ぐ。
   * 1 列でほかのタブを見ていれば、一番新しい記録についていくだけの詳細は捨てる（render）。右からのドロワーは閉じる。
   */
  function onCols() {
    const cols = colsNow();
    if (cols === state.cols) return;
    const was = faces(), next = facesOf(cols, state.tab);
    // 並べた列の間（2 列から 4 列）では、ログと詳細は同じ列の要素のまま。1 列との行き来では作り直す
    const remade = face => (cols === 1) !== (state.cols === 1) || was.includes(face) !== next.includes(face);
    if (remade('log')) ctx.flowCarry();
    if (state.zoom && $('zoomScroll') && (remade('detail') || state.side === 'detail')) ctx.zoomCarry();
    // ヘッダーのバーは並べ方で形が変わるので、バーのメニュー（絞り込み、マージ権、人格）を閉じる
    set({ cols, swipeOpen: null, feedOpen: false, mergeOpen: false, personaOpen: false, recentOpen: false, modelOpen: false });
    // 右からのドロワーは 3 列だけのもの。人が閉じたときと同じ道で閉じ（積んだ項目を戻るで外す）、着いた項目は新しい並べ方の表示で置き換える
    // （ドロワーに出していた詳細かイシューの詳細は、列に移っても選んだまま）
    if (state.side) setSide(null, { keep: true });
  }
  for (const q of [WIDE, DOCKABLE, THREE, THREE_DOCKED, FOUR, FOUR_DOCKED]) q.addEventListener('change', onCols);
  // ログアウトして移った後に、戻るで bfcache からコンソールが戻ったら、前の一覧と送っている途中の形を出したままにせず、ページを読み直す（den がログインを確かめ直す）
  window.addEventListener('pageshow', e => { if (e.persisted && state.loggingOut) location.reload(); });
  // 画面を回したときと大きさが変わったときも、矢印を判定し直す
  window.addEventListener('resize', onResize);
  // 人のスクロールの操作: ホイール、指を動かす、スクロールバーをつかむ、スクロールのキー（入力フィールドで打つときは除く）
  for (const type of ['wheel', 'touchmove']) window.addEventListener(type, releaseAway, { passive: true, capture: true });
  window.addEventListener('mousedown', e => {
    const t = e.target;
    // clientX と getBoundingClientRect は画面の座標（innerWidth と同じ）、要素の clientWidth・clientLeft はコンソールの CSS の px なので、倍率を掛けてそろえる（cssZoom）。
    // html の clientWidth は、画面の幅からページのスクロールバーを除いた幅（画面の座標。html の zoom は効かない）
    const z = cssZoom();
    const onBar = el => e.clientX - el.getBoundingClientRect().left >= (el.clientLeft + el.clientWidth) * z;
    if (e.clientX >= document.documentElement.clientWidth || (t && (t.id === 'flow' || t.id === 'wpane' || t.id === 'wcol' || t.id === 'zoomScroll') && onBar(t))) releaseAway(e);
  }, { passive: true, capture: true });
  window.addEventListener('keydown', e => {
    const t = e.target;
    if (t && (t.closest?.('input, textarea, select') || t.isContentEditable)) return;
    // Alt+↑↓ は人格の切り替え（persona-swipe.js の personaKey）。スクロールのキーとして扱わない
    if (e.altKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) return;
    if (SCROLL_KEYS.has(e.key)) releaseAway(e);
  }, { capture: true });
  // ログの流れのスクロール。scroll は泡立たないので、捕捉で受ける
  document.addEventListener('scroll', onScroll, { passive: true, capture: true });
  if (HAS_SCROLLEND) document.addEventListener('scrollend', onScrollEnd, { passive: true, capture: true });
  window.addEventListener('touchstart', onTouchStart, { passive: true, capture: true });
  for (const type of ['touchend', 'touchcancel']) window.addEventListener(type, onTouchEnd, { passive: true, capture: true });

  // 相対時刻（最終活動の「n 分前」など）は、den から届かなくてもコンソールの中の時計で描き直す。入力中でも描き直す（入力フィールドは作り直されない）
  setInterval(() => set({}), 30e3);

  function boot() {
    // アドレスのペインと詳細の中心で始める（詳細は人格を出せるようになったら開く）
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
    // 通知を押して開いたら、インボックスを開く（view-notify.js）
    ctx.notifyStart();
  }
  boot();
})();
