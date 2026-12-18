// コンソールのリポジトリの画面（/r/<短縮名>。view-rail.js）の、一覧で選んだイシューのログの列（#1157）。
// - 内容は den の get_issue_log で読み、state.issueLog に持つ。番号を選んでいる間だけ読む。1 列では、一覧の右に並べた列の一番右に置く（view-issue.js の issueStrip）。
// - PR を選んだときは、その PR が閉じる issue の番号で引く（なければ PR の番号）。
// - ホームのリビジョン（home.js の homeRev）が変わったら、一番新しいページを読み直して前に足す。下の端に近づいたら、続きを読み足す。
// - どの一覧にもない番号のタイトルや状態も、ここで読んだものを詳細の列（view-issue.js）に渡す（heldLog）。
// 項目の形はホームの issue の列（home.js の issueLogFeed）と同じ。レビューの指摘は、イシューと PR の列（view-issue.js）に出すので出さない。
// 文脈（ctx）を受けて関数を返す。ほかのモジュールの関数は、使うときに ctx から読む。
import { html, nothing } from 'lit-html';
import { keyed } from 'lit-html/directives/keyed.js';
import { arr } from './apply.js';
import { $, scopeRepo, set, state } from './common.js';
import { RADAR_SVG } from './icons.js';
import { homeEvent } from './timeline.js';

const PAGE = 30;
/** 下の端からこの距離（px）以内に入ったら読み足す。 */
const NEAR = 600;
/** 読めなかったときに、次に読むまで空ける間。 */
const WAIT = 10e3;
/** 一番新しいページを読み直す間隔の下限。リビジョンが続けて変わっても、この間に 1 回まで読む。 */
const MIN_GAP = 3e3;
/** 読み直しで、持っている一番新しい記録と重なるまでさかのぼるページの数。届かなければ、読んだ分で置き換える。 */
const CATCH_UP = 4;

export function createIssueLog(ctx) {
  /** 引く番号。イシューの軸でないか、選んでいないか、issue と PR がまだ届いていなければ null。 */
  function wanted() {
    if (state.repoView !== 'issues' || state.repoIssue === null || !state.work) return null;
    return logNumber(state.repoIssue);
  }
  /** 番号 n のログを引く番号。PR なら、閉じる issue の番号（なければ PR の番号）。 */
  function logNumber(n) {
    const it = ctx.itemOf(n);
    return (it && !it.outside && ctx.issueOfPull(it)) || n;
  }
  /**
   * 番号 n の、読んだ分 { repo, n, item（get_issue_log の結果。den が知らない番号なら null）, events（新しい順）, more, rev（読んだときのリビジョン） }。まだなければ null。
   */
  const heldLog = n => (n !== null && state.issueLog && state.issueLog.repo === scopeRepo && state.issueLog.n === n ? state.issueLog : null);

  let reading = null; // 読んでいる途中の読み { repo, n, link }。これと違う読みの結果は当てない
  let failed = null; // 読めなかった { repo, n, link, until（この時刻までは読まない） }。読めたら消す
  let headAt = null; // 最後に一番新しいページを読み始めた { repo, n, at }
  let wake = null; // 待ちが明けたときに描き直す予定
  // 変化の通知をつなぎ直した回数。つなぎ直したら、返ってこない読みと読めなかった後の間を待たずに読む
  let linkGen = 0, linkWas = null;
  const same = (x, n) => !!x && x.repo === scopeRepo && x.n === n;

  function nearEnd() {
    const el = $('issueLogScroll');
    return !!el && el.scrollHeight - el.scrollTop - el.clientHeight < NEAR;
  }
  function wakeIn(ms) {
    if (wake) clearTimeout(wake);
    wake = setTimeout(() => { wake = null; set({}); }, ms + 10);
  }

  /** 列を出していれば、要る分を読む。描き直した後と、列をスクロールしたときに呼ぶ。1 つずつ走らせ、番号かリポジトリを替えたときとつなぎ直したときは、途中の読みを捨てる。 */
  function syncIssueLog() {
    if (state.link === 'live' && linkWas !== null && linkWas !== 'live') linkGen++;
    linkWas = state.link;
    const n = wanted();
    if (reading && (!same(reading, n) || reading.link !== linkGen)) reading = null;
    const rev = ctx.homeRev();
    if (n === null || reading || !ctx.port || rev === null) return;
    const now = Date.now();
    if (same(failed, n) && failed.link === linkGen && now < failed.until) return;
    const held = heldLog(n);
    if (!held || held.rev !== rev) {
      const wait = held && same(headAt, n) ? headAt.at + MIN_GAP - now : 0;
      if (wait > 0) return wakeIn(wait);
      headAt = { repo: scopeRepo, n, at: now };
      read(n, () => readHead(n, held, rev));
    } else if (held.more && nearEnd()) read(n, () => readOlder(n, held));
  }

  /** 読み（work）を 1 つ走らせ、返った内容を当てる。捨てた読みの結果と失敗は当てない。 */
  async function read(n, work) {
    const mine = reading = { repo: scopeRepo, n, link: linkGen };
    let next = null;
    try {
      next = await work();
    } catch {
      // 下で待ってから読み直す。前に読めた分は出したままにする
    }
    if (reading !== mine) return;
    reading = null;
    failed = next ? null : { ...mine, until: Date.now() + WAIT };
    if (!next) wakeIn(WAIT);
    set(next ? { issueLog: next } : {});
  }

  /** den の失敗の種類（HTTP サーバーでは、tool_error のボディの error）。 */
  const denCode = error => (error && error.result && typeof error.result.error === 'string' ? error.result.error : error && error.code);

  async function page(n, before) {
    const { payload } = await ctx.port.call('get_issue_log', { repo: scopeRepo, issue: n, limit: PAGE, ...(before === null ? {} : { before }) });
    if (!payload || payload.issue !== n) throw new Error('get_issue_log の結果がありません');
    return { item: payload, events: arr(payload.events).map(homeEvent), more: payload.events_more === true };
  }

  /** 一番新しいページを読む。持っている記録（held）と重なれば、新しいものを前に足し、同じ記録は読んだもので置き換える（書き足した要約）。 */
  async function readHead(n, held, rev) {
    const repo = scopeRepo;
    const top = held?.events[0]?.seq ?? null;
    let first;
    try {
      first = await page(n, null);
    } catch (error) {
      if (denCode(error) !== 'not_found') throw error;
      return { repo, n, item: null, events: [], more: false, rev };
    }
    let { events: got, more } = first;
    const reached = () => top === null || !more || !got.length || got.at(-1).seq <= top;
    for (let i = 1; i < CATCH_UP && !reached(); i++) {
      const next = await page(n, got.at(-1).seq);
      got = [...got, ...next.events];
      more = next.more && next.events.length > 0;
    }
    // 続きがないところまで読めたか、重ならなければ、読んだ分で置き換える
    if (top === null || !more || !reached()) return { repo, n, item: first.item, events: got, more, rev };
    // 読んだ範囲にあるのは読んだものだけにし（結び付きが外れた記録を残さない）、それより古い分は持っているものを残す
    const last = got.at(-1).seq;
    return { repo, n, item: first.item, events: [...got, ...held.events.filter(e => e.seq < last)], more: held.more, rev };
  }

  async function readOlder(n, held) {
    const last = held.events.at(-1);
    if (!last) return { ...held, more: false };
    const next = await page(n, last.seq);
    // den が古い分を返さなければ、続きはないものとする（同じところを読み続けない）
    return { ...held, events: [...held.events, ...next.events], more: next.more && next.events.length > 0 };
  }

  /** ログの内容。レビューの指摘は混ぜない（イシューと PR の列に出す）。1 つ目の記録の上の点線は、その記録が今日のものでないときだけ（home.js の issueLogFeed）。 */
  function issueLogBody(of = state.repoIssue) {
    const n = state.work ? logNumber(of) : null;
    const held = heldLog(n);
    // 一覧（list_work）を読めていなければ、引く番号が決まらないのでログも読めない
    if (!held) return html`<p class="none hnone">${same(failed, n) || (!state.work && state.workError) ? '読み込めませんでした。' : '読み込み中…'}</p>`;
    return html`${ctx.issueLogFeed({ repo_full: state.work?.repo_full, ...held.item, repo: held.repo, events: held.events }, [], false)}
      ${held.more ? html`<div class="wolder" role="status"><span class="zspin" aria-hidden="true"></span>続きを読み込んでいます</div>` : ''}`;
  }

  /**
   * 列のヘッダー。1 列では左端に ☰（view-issue.js の paneMenu）。記録を集めた条件を、引いた番号、閉じる PR の番号、ブランチ名の順にピルで並べる。PR とブランチは、den が返したものから出す（読むまでは番号だけ）。
   * fork から出た PR のように、den がブランチの記録を集めない PR は branch を持たない。
   */
  function logHead(of) {
    const n = state.work ? logNumber(of) : of;
    const item = heldLog(n)?.item;
    const pulls = arr(item?.pulls);
    const branches = [...new Set([item, ...pulls].map(x => x?.branch).filter(Boolean))];
    return html`<div class="rlhead">${ctx.paneMenu('log')}<span class="rlic">${RADAR_SVG}</span><ul class="rlpills" aria-label="記録を集めた条件">${[n, ...pulls.map(pr => pr.number)].map(x => html`<li class="rlpill">${`#${x}`}</li>`)}${branches.map(b => html`<li class="rlpill br" title="${b}">${b}</li>`)}</ul></div>`;
  }

  /**
   * 番号 n（選んだ番号。1 列では、一覧に戻った後に残した番号のこともある）のログの列。番号がなければ出さない。1 列では、一覧の右に並べた列の一番右に置く（view-issue.js の issueStrip）。
   * 列を並べる幅では、横にスクロールしない 3 列（一覧・イシュー・ログ）のときだけ残りの幅に合わせ、ほかは幅を決める。
   * 残した番号のログは読み直さず、読んである分を出す。
   */
  function issueLogPane(n = state.repoIssue) {
    if (n === null) return '';
    const cls = state.cols === 1 ? 'rilog one' : state.cols > 2 && !ctx.twoColumns() ? 'rilog' : 'rilog far';
    // 1 列の一覧の右に並べた列なら、番号を載せる（払って止まったら、この番号を開く。view-issue.js の pickKept）
    const kept = state.cols === 1 && state.repoIssue === null ? n : nothing;
    return html`<section class="${cls}" data-pane="log" data-kept-n=${kept} aria-label="イシューのログ">${logHead(n)}${keyed(`${scopeRepo}#${n}`, html`<div class="hscroll" id="issueLogScroll" @scroll=${syncIssueLog}>${issueLogBody(n)}</div>`)}</section>`;
  }

  return { syncIssueLog, heldLog, issueLogBody, issueLogPane };
}
