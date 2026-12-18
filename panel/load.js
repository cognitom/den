// コンソールの、den から届いた内容の当て方（変化の通知、古い記録の読み足し）。panel/panel.js から分けた。
// 文脈（ctx）を受けて関数を返す。開いた後に決まるインターフェース（port）と、ほかのモジュールの関数は、使うときに ctx から読む。
// ほかのモジュールに見せる値は、返すオブジェクトの get で読ませる。書き換えは、ここの関数を呼ばせる。
//
// den は変わった内容そのものを、変化の通知（SSE。つなぎ方は live.js）で送る。ここでは届いた内容を当てる。
// つなぐときは、持っている内容のリビジョン（liveQuery）を伝え、den はそこからの差分を送る。
// 人格どうしのメッセージも記録の並びで届く（要約とフラグは、同じ通知の書き換え（edits）で届く）。
import { applyList, applyListError, applyTeam, applyTeamOlder, applyWork, keptFlagMenu, oldestSeq, settleFlags } from './apply.js';
import { scopeRepo, scopedTo, set, state } from './common.js';
import { RECENT_SHOWN } from './recent.js';

const isInt = v => Number.isSafeInteger(v);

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
     - repo・events・event_edits: 表示しているリポジトリと、手元の記録と一緒に届いた、記録と書き換えのリビジョン。同じ den から届いたときだけ。ホームでは伝えない。
     - work: 表示しているリポジトリの issue と PR のリビジョン。同じ den から、そのリポジトリの分が届いたときだけ。 */
  let started; // 最後に届いた hello の den の起動時刻
  let workFrom = null; // 手元の issue と PR が届いたときの { repo, started }
  let listFrom = null; // 手元の人格の一覧の { rev（daemon.versions.personas）, started（daemon.started_at） }

  function liveQuery() {
    const common = { started, personas: started !== undefined && listFrom && listFrom.started === started ? listFrom.rev : undefined };
    if (!scopedTo) return common;
    const v = started !== undefined && state.team && state.team.repo === scopeRepo && state.team.versions && state.team.versions.started === started ? state.team.versions : {};
    const work = state.work && isInt(state.work.work_rev) && workFrom && workFrom.repo === scopeRepo && workFrom.started === started ? state.work.work_rev : undefined;
    return { ...common, repo: scopeRepo, events: v.events, event_edits: v.event_edits, work };
  }

  /** つないだ（hello）。den のリビジョンを覚える。 */
  function onHello(data) {
    const v = data && data.versions;
    if (v && isInt(v.started)) {
      // 起動し直した den の書き換えのリビジョンは、前の den のリビジョンと比べられない。押したフラグを捨てる
      if (started !== undefined && v.started !== started) set({ flagOver: {} });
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

  /** 変化の通知の内容を当てる。リポジトリがなくなった通知（gone）は、一覧から外れたことで分かるので、何もしない。 */
  function onLive(type, data) {
    if (!data || typeof data !== 'object') return;
    if (type === 'personas') onList(data);
    else if (type === 'repo') onTeam(data);
    else if (type === 'work') onWork(data);
    else if (type === 'home') ctx.onHomeVersions(data);
  }

  /* ---------- ページに埋め込んだ最初の表示の内容 ----------
     den はコンソールのページを返すときに、人格の一覧と、issue と PR と、それを読む前のリビジョンを埋め込む（src/initial.ts）。
     コンソールは開いた瞬間にこれを当てて描き、そのリビジョン（liveQuery）から変化の通知をつなぐ。den はそこからの差分を送るので、埋め込みが少し古くても追いつく。
     載っていない段（den が読めなかった）は、変化の通知とツールで読む。 */
  function applyInitial(data) {
    if (!data || data.id !== scopedTo || !data.personas || typeof data.personas !== 'object') return;
    if (data.versions && isInt(data.versions.started)) started = data.versions.started;
    onList(data.personas);
    if (data.work && typeof data.work === 'object') onWork(data.work);
  }

  /* ---------- 人格の一覧 ---------- */
  function onList(payload) {
    const result = { payload };
    const d = payload.daemon;
    listFrom = d && d.versions && isInt(d.versions.personas) && isInt(d.started_at) ? { rev: d.versions.personas, started: d.started_at } : null;
    ctx.checkBuild(result);
    set(applyList(state, result));
  }

  /** 記録と押したフラグを当てた後の、押したフラグ（flagOver）と開いているフラグのメニュー（flagMenu）。 */
  const settledFlagsOf = events => {
    const flagOver = settleFlags(state.flagOver, events);
    return { flagOver, flagMenu: keptFlagMenu({ flagMenu: state.flagMenu, events, flagOver }) };
  };

  /* ---------- リポジトリ 1 つ分の記録 ----------
     メンバー全員の記録（state.team。apply.js の applyTeam）。古い側は list_repo_timeline で追加読み込みする。
     after が null の通知で置き換えたら、読んでいる途中の古い記録は当てない（続きは、置き換えた記録の一番古い seq から読み直す）。 */
  const TEAM_PAGE = 200;
  let teamGen = 0; // 手元の記録を置き換えるか、リポジトリを替えるたびに進める
  let teamBusy = null; // 追加読み込みの間に届いた差分（読んでいなければ null）
  function onTeam(data) {
    if (!scopedTo || data.repo !== scopeRepo) return;
    if (data.after === null) { teamGen++; teamBusy = null; }
    else if (teamBusy) teamBusy.push(data);
    const team = applyTeam(state.team, data);
    if (!team || team === state.team) return;
    set({ team, ...settledFlagsOf(team.events) });
    // 開いている詳細（view-record.js）にも当てる。置き換えたときは、その間の書き換えが届いていないので、タイトルのない記録を読み直す
    ctx.zoomPatch(data.edits, data.updated);
    if (data.after === null) ctx.zoomEdits(true);
  }
  /** 古い記録を追加読み込みできるか。タグを何も選んでいなければ、読んでも列が増えないので読まない。 */
  const canLoadTeam = () => state.feedTags.length > 0 && !!ctx.port && !teamBusy && !!state.team && state.team.repo === scopeRepo && state.team.more && state.team.events.length > 0;
  /** 古い記録を 1 ページ追加読み込みする。当てたら true。失敗は出さない（次に上の端の近くまで戻したら読み直す）。 */
  async function loadTeamOlder() {
    if (!canLoadTeam()) return false;
    const gen = teamGen;
    const missed = teamBusy = [];
    let payload = null;
    try {
      payload = (await ctx.port.call('list_repo_timeline', { repo: scopeRepo, before: oldestSeq(state.team.events), limit: TEAM_PAGE })).payload;
    } catch {
      // 下で当てずに終える
    }
    if (gen !== teamGen) return false;
    teamBusy = null;
    if (!payload || !Array.isArray(payload.events)) return false;
    set({ team: applyTeamOlder(state.team, payload, missed) });
    ctx.zoomPatch([]);
    return true;
  }

  /** 人格 id の前のセッションを読む（人格のメニューの「近日の記録」。メニューを開いたときに読む）。失敗は出さない。 */
  async function loadSessions(id) {
    try {
      const { payload } = await ctx.port.call('get_persona', { id, sessions_limit: RECENT_SHOWN });
      set({ sessionsOf: { ...state.sessionsOf, [id]: payload.sessions } });
    } catch {
      // 「近日の記録」は押せない形のまま
    }
  }

  /* ---------- issue と PR ---------- */
  function onWork(payload) {
    set(applyWork(state, payload));
    workFrom = { repo: scopeRepo, started };
  }

  /** 表示するリポジトリを差し替える（panel.js の switchTo）。前のリポジトリの呼び出しのレスポンスは teamGen で捨てる。 */
  function leaveScope() {
    teamGen++;
    teamBusy = null;
  }

  return {
    blockedMessage, liveQuery, onHello, onLinkError, onLive, applyInitial, canLoadTeam, loadTeamOlder, loadSessions, leaveScope,
    /** リポジトリ 1 つ分の記録を置き換えるか、リポジトリを替えるたびに変わる番号（view-members.js）。 */
    get teamGen() { return teamGen; },
  };
}
