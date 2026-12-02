// コンソールの、den から届いた内容の当て方（変化の通知、古い記録と閉じた PR の読み足し）。panel/panel.js から分けた。
// 文脈（ctx）を受けて関数を返す。開いた後に決まるインターフェース（port）と、ほかのモジュールの関数は、使うときに ctx から読む。
// ほかのモジュールに見せる値は、返すオブジェクトの get で読ませる。書き換えは、ここの関数を呼ばせる。
//
// den は変わった内容そのものを、変化の通知（SSE。つなぎ方は live.js）で送る。ここでは届いた内容を当てる。
// つなぐときは、持っている内容のリビジョン（liveQuery）を伝え、den はそこからの差分を送る。
// 人格どうしのメッセージも記録の並びで届く（要約とフラグは書き換え（edits）で届く）。
import {
  applyClosed, applyDetail, applyList, applyListError, applyOlder, applyWork, closedCursor, closedList, hasOlder, keptFlagMenu,
  newestSeq, oldestSeq, patchEdits, patchFields, settleFlags, stale,
} from './apply.js';
import { scopeRepo, scopedTo, set, state } from './common.js';

const isInt = v => Number.isSafeInteger(v);
/** 書き換えを受け取れなかったときに読み直す 1 ページの件数（get_persona の limit の上限）。 */
const RELOAD_PAGE = 100;

export function createLoad(ctx) {
  /* ---------- 読み込めないとき ---------- */
  function blockedMessage(error) {
    // コンソールで起きる失敗は、ログインが切れたこと（401）と、den に届かないことだけ
    if (error.code === 'needs_reauth') return { title: 'ログインし直してください', body: 'den のログインが切れました。ログインの画面からログインし直してください。' };
    return { title: 'den を読み込めません', body: error.message || '時間をおいて開き直してください。', action: true };
  }

  /* ---------- 持っている内容のリビジョン ----------
     つなぐ・つなぎ直すときに den へ伝える。den は、そこからの差分を送り、差分を出せないものは今の内容を送る。
     - started: 最後に届いた hello の den の起動時刻。den の中だけで持つリビジョン（work、event_edits）は、この den のものだけを伝える。
     - personas: 手元の人格の一覧のリビジョン（一覧の daemon.versions.personas）。同じ den の一覧のときだけ。den は同じリビジョンなら、つないだ直後に一覧を送り直さない。
     - events: 手元の一番新しい記録の seq（localStorage に残した分も含む）。
     - event_edits: 表示している人格の記録の書き換えのリビジョン。人格ごとに覚え、戻ったら同じ den のリビジョンを伝える（離れている間に書き足したタイトルを受け取る）。
     - work: 表示している人格のリポジトリの issue と PR のリビジョン。同じ den から、そのリポジトリの分が届いたときだけ。 */
  let started; // 最後に届いた hello の den の起動時刻
  let editsRev; // 表示している人格の記録の書き換えのリビジョン
  let workFrom = null; // 手元の issue と PR が届いたときの { repo, started }
  let listFrom = null; // 手元の人格の一覧の { rev（daemon.versions.personas）, started（daemon.started_at） }

  function liveQuery() {
    const work = state.work && isInt(state.work.work_rev) && workFrom && workFrom.repo === scopeRepo && workFrom.started === started ? state.work.work_rev : undefined;
    return {
      id: scopedTo,
      started,
      personas: started !== undefined && listFrom && listFrom.started === started ? listFrom.rev : undefined,
      events: newestSeq(state.events) ?? undefined,
      event_edits: started === undefined ? undefined : editsRev,
      work,
    };
  }

  /** つないだ（hello）。den のリビジョンを覚える。 */
  function onHello(data) {
    const v = data && data.versions;
    if (v && isInt(v.started)) {
      // 起動し直した den の書き換えのリビジョンは、前の den のリビジョンと比べられない。当てたリビジョンと押したフラグを捨てる
      if (started !== undefined && v.started !== started) {
        editsRev = undefined;
        const events = state.events.some(e => 'edit_rev' in e) ? state.events.map(({ edit_rev: _, ...e }) => e) : state.events;
        set({ events, flagOver: {} });
      }
      started = v.started;
    }
    set({ trouble: null });
    // ホームのリビジョン（home.js）
    if (data && data.home) ctx.onHomeVersions(data.home);
  }

  /** つなげない（何度か続けて切れた、ログインが切れた）。一覧を出した後なら通知のバー、出す前なら読み込めない理由を出す。 */
  function onLinkError(error) {
    set(applyListError(state, error || {}));
  }

  /** 変化の通知の内容を当てる。 */
  function onLive(type, data) {
    if (!data || typeof data !== 'object') return;
    if (type === 'personas') onList(data);
    else if (type === 'persona') onPersona(data);
    else if (type === 'work') onWork(data);
    else if (type === 'edits') onEdits(data);
    else if (type === 'gone') onGone();
    else if (type === 'home') ctx.onHomeVersions(data);
  }

  /* ---------- ページに埋め込んだ最初の表示の内容 ----------
     den はコンソールのページを返すときに、人格の一覧、表示する人格の詳細と記録、issue と PR と、それを読む前のリビジョンを埋め込む（src/initial.ts）。
     コンソールは開いた瞬間にこれを当てて描き、そのリビジョン（liveQuery）から変化の通知をつなぐ。den はそこからの差分を送るので、埋め込みが少し古くても追いつく。
     手元（localStorage）の記録が埋め込みのリビジョンより新しければ、埋め込みはこのコンソールがもう見た内容より古い（戻る・進むで出し直したページなど）。
     そのときは埋め込みを使わずに、今と同じく変化の通知とツールで読む（手元の新しい記録を古い内容で置き換えない）。
     載っていない段（den が読めなかった）は、今と同じく変化の通知とツールで読む。当てたら true。 */
  function applyInitial(data) {
    if (!data || data.id !== scopedTo || !data.personas || typeof data.personas !== 'object') return false;
    const v = data.versions && typeof data.versions === 'object' ? data.versions : {};
    const mine = newestSeq(state.events);
    if (mine !== null && (!isInt(v.events) || mine > v.events)) return false;
    if (isInt(v.started)) started = v.started;
    const persona = !data.gone && data.persona && typeof data.persona === 'object' ? data.persona : null;
    onList(data.personas);
    if (data.gone) onGone();
    if (persona) onPersona({ ...persona, after: null }, { embedded: true });
    if (persona && data.work && typeof data.work === 'object') onWork(data.work);
    // バッジの数の起点は、変化の通知で den の今の詳細が届いたときに決める（onPersona）
    return true;
  }

  /** 表示する人格が一覧にいない（おいとました、もういない）。詳細を捨てる（本文は「一覧にいません」）。 */
  function onGone() {
    set({ detail: null, detailError: null });
  }

  /* ---------- 人格の一覧 ---------- */
  function onList(payload) {
    const result = { payload };
    const d = payload.daemon;
    listFrom = d && d.versions && isInt(d.versions.personas) && isInt(d.started_at) ? { rev: d.versions.personas, started: d.started_at } : null;
    ctx.checkBuild(result);
    set(applyList(state, result, { scope: scopedTo, now: Date.now() }));
  }

  /* ---------- 詳細と記録 ----------
     記録は手元（localStorage）の分で先に描き、den とは seq で差分だけやりとりする。
     den は詳細（get_persona の結果）に after（絞った seq）を足して送る。after が null なら、絞らずに一番新しいものから送った。
     den が手元の記録をもう持っていない（stale）なら、手元の記録を捨て、バッジの数の起点も捨てる（den は今の記録を送る）。 */
  let eventsGen = 0; // 手元の記録を捨てるたびに進める。捨てる前に呼んだ結果は当てない
  function onPersona(data, { embedded = false } = {}) {
    const { after = null, ...payload } = data;
    const ev = { type: 'data', result: { payload } };
    const gone = stale(state, ev);
    if (gone) {
      eventsGen++;
      olderStuck = null;
      ctx.forgetSeenEvents();
      set({ events: [], eventsRange: null });
    }
    set(applyDetail(state, ev, gone || after === null ? 'fresh' : 'newer'));
    set(settledFlagsOf(state.events));
    if (payload.versions && isInt(payload.versions.event_edits) && editsRev === undefined) editsRev = payload.versions.event_edits;
    // den から今の記録が届いたら、バッジの数の起点を決める。埋め込んだ内容では決めない（隠れたまま置いたページで、つながるまでの記録を未読に数えない）
    if (!embedded) ctx.markSeen('start');
    eventsLive = true;
  }

  /**
   * 記録の書き換え（書き足したタイトル、メッセージの要約とフラグ）。手元の記録と開いている詳細に当てる。
   * den が覚えている分で出せなければ（edits が null）、手元の記録を読み直し、詳細のタイトルのない記録を読み直す。
   */
  function onEdits(data) {
    if (isInt(data.event_edits)) editsRev = data.event_edits;
    if (!Array.isArray(data.edits)) {
      reloadFields();
      return ctx.zoomEdits(true);
    }
    const events = patchEdits(state.events, data.edits);
    if (events) set({ events, ...settledFlagsOf(events) });
    ctx.zoomTitles(data.edits);
  }

  /**
   * 書き換えを受け取れなかった。手元の記録の範囲を新しい側から全部読み直し、タイトルと要約とフラグを当てる（並びは変えない）。
   * 読み直した記録には、読む前の書き換えのリビジョンを edit_rev に付ける（押したフラグの上書きを外す）。失敗は出さない（次の書き換えで当たる）。
   */
  async function reloadFields() {
    if (!ctx.port || !scopedTo) return;
    const gen = eventsGen, scope = scopeGen;
    const floor = oldestSeq(state.events);
    if (floor === null) return;
    const got = [];
    let rev, before;
    for (;;) {
      let page = null;
      try {
        page = (await ctx.port.call('get_persona', { id: scopedTo, events_only: true, limit: RELOAD_PAGE, ...(before !== undefined ? { before } : {}) })).payload;
      } catch {
        return;
      }
      if (gen !== eventsGen || scope !== scopeGen || !page || !Array.isArray(page.events)) return;
      if (rev === undefined && page.versions && isInt(page.versions.event_edits)) rev = page.versions.event_edits;
      got.push(...page.events);
      const last = oldestSeq(page.events);
      if (!page.events_more || last === null || last <= floor || (before !== undefined && last >= before)) break;
      before = last;
    }
    const events = patchFields(state.events, got, rev);
    if (events) set({ events, ...settledFlagsOf(events) });
  }

  /** 記録と押したフラグを当てた後の、押したフラグ（flagOver）と開いているフラグのメニュー（flagMenu）。 */
  const settledFlagsOf = events => {
    const flagOver = settleFlags(state.flagOver, events);
    return { flagOver, flagMenu: keptFlagMenu({ flagMenu: state.flagMenu, events, flagOver }) };
  };

  /* ---------- issue と PR ---------- */
  function onWork(payload) {
    set(applyWork(state, { type: 'data', result: { payload } }));
    workFrom = { repo: scopeRepo, started };
  }

  let eventsLive = false; // 記録の範囲が決まった（den から記録が届いた）
  let scopeGen = 0; // 表示する人格を差し替えるたびに進める。差し替える前に呼んだ結果は当てない
  let closedGen = 0; // 閉じた PR の読み足しの世代。表示する人格を差し替えるたびに進める（leaveScope）。前の世代で呼んだ結果は当てない

  /** ログの流れの一番上の近くまで戻したら、before に手元の一番古い seq を付けて続きを読む。den の一番古い seq まで読んだら止める。 */
  let olderBusy = false, olderStuck = null;
  const canLoadOlder = () => !olderBusy && eventsLive && hasOlder(state) && oldestSeq(state.events) !== olderStuck;
  async function loadOlder() {
    if (!canLoadOlder()) return;
    const before = oldestSeq(state.events);
    olderBusy = true;
    const gen = eventsGen, scope = scopeGen;
    let ev = null;
    try {
      ev = { type: 'data', result: await ctx.port.call('get_persona', { id: scopedTo, before }) };
    } catch {
      // 失敗は出さない。次に一番上の近くまで戻したら読み直す
    }
    if (scope !== scopeGen) return; // 呼んでいる間に表示する人格を差し替えた（フラグは差し替えで戻した）
    olderBusy = false;
    if (!ev || gen !== eventsGen) return;
    // 手元との食い違いは変化の通知の内容だけで見る（呼んでいる間に手元が進むと、この結果の events_range は古い）
    set(applyOlder(state, ev, before));
    // 進まなければ（den が返さなかった）、同じところでは呼び直さない
    if (oldestSeq(state.events) === before) olderStuck = before;
  }

  /**
   * イシューのタブの閉じた PR を、並びの一番古い PR の続きから CLOSED_PAGE 件読み足す（list_work に closed_before を付ける）。1 つずつ走らせる。
   * 読めなかったときと、続きがあるのに 1 件も増えなかったときは、CLOSED_WAIT の間は呼ばない。
   */
  const CLOSED_PAGE = 10, CLOSED_WAIT = 10e3;
  let closedBusy = false, closedWait = 0;
  async function loadClosed() {
    if (closedBusy || Date.now() < closedWait || !state.work || !closedList(state).more) return;
    const cursor = closedCursor(state);
    // 読み始めたときの並び。呼んでいる間に並びが替わっても、これとつながっていれば結果を当てる（applyClosed）
    const asked = closedList(state).items;
    const had = asked.length;
    closedBusy = true;
    const gen = closedGen;
    let payload = null;
    try {
      payload = (await ctx.port.call('list_work', { repo: scopeRepo, closed_limit: CLOSED_PAGE, ...cursor })).payload;
    } catch {
      // 失敗は出さない。間をおいて、次に上の端の近くまで戻したら読み直す
    }
    closedBusy = false;
    // 呼んでいる間に表示する人格を差し替えた。結果は前の人格のものなので捨てる
    if (gen !== closedGen) return;
    if (payload) set(applyClosed(state, payload, asked));
    const { items, more } = closedList(state);
    // 増えた分を描いた後に（位置を合わせてから）、flow.js の closedIfChanged が続きを読むかを決める
    if (!payload || (more && items.length === had)) closedWait = Date.now() + CLOSED_WAIT;
  }

  /* ---------- 表示する人格の差し替え ----------
     差し替える前に leaveScope で、読み込みの手元の値を返す（panel.js が人格ごとに覚える）。
     差し替えた後に enterScope で、覚えた値（初めて見る人格なら undefined）から始め、変化の通知をつなぎ直す（live.js の relink。panel.js が呼ぶ）。
     覚えた値があれば、記録は差分だけが届く。
     前の人格の呼び出しのレスポンスは scopeGen で捨てる（フラグにも触れない）。
     閉じた PR の読み足しだけは、走っている途中の結果を closedGen で捨てる（フラグは返ったところで下ろすので、同時に 2 本は走らない）。待ちは残す。 */
  function leaveScope() {
    scopeGen++;
    eventsGen++;
    olderBusy = false;
    // 書き換えのリビジョンは人格ごとに覚える（戻ったら、離れている間の書き換えを受け取る）。同じ den のものだけを使う
    const kept = { eventsLive, olderStuck, editsRev, editsStarted: started };
    editsRev = undefined;
    // 読み足した閉じた PR は人格ごとに覚える（panel.js の KEPT）。前の人格で呼んだ読み足しの結果は当てない
    closedGen++;
    return kept;
  }
  /** kept は leaveScope が返した値（初めて見る人格なら undefined）。 */
  function enterScope(kept) {
    ({ eventsLive, olderStuck } = kept ?? { eventsLive: false, olderStuck: null });
    editsRev = kept && kept.editsStarted === started ? kept.editsRev : undefined;
  }

  return {
    blockedMessage, liveQuery, onHello, onLinkError, onLive, applyInitial, canLoadOlder, loadOlder, loadClosed, leaveScope, enterScope,
    /** 質問のカードを出す境を決める値（view-stream.js の streamSince）。記録の範囲が決まったか。 */
    streamRange: () => ({ eventsLive }),
  };
}
