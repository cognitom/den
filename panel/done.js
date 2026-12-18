// コンソールのリポジトリの画面（/r/<短縮名>）の、イシューの一覧の「完了」（#1154）。閉じた issue と、issue のない閉じた PR を、閉じた時刻の新しい順に並べる。
// - 内容は den の list_closed_issues で読み、state.closedIssues に持つ。「完了」を見せている間だけ読む。
// - 下の端に近づいたら、並びの一番古いものの続きを PAGE 件読み足す。
// - issue と PR のリビジョン（work_rev）が変わったか、den が起動し直したら、読み足した分も含めて上から読み直して置き換える。
//   開き直された issue が途中から抜け、den が過去の分を取り終えるまでは途中にも増えるので、届いた分だけを継ぎ足さない。
// 文脈（ctx）を受けて関数を返す。ほかのモジュールの関数は、使うときに ctx から読む。
import { html } from 'lit-html';
import { repeat } from 'lit-html/directives/repeat.js';
import { $, ago, byId, fullName, label, scopeRepo, set, state } from './common.js';
import { dayLabel } from './zoom.js';

const PAGE = 30;
/** 1 回に読める件数の上限（src/manager.ts の CLOSED_MAX）。 */
const CALL_MAX = 50;
/** 下の端からこの距離（px）以内に入ったら読み足す。 */
const NEAR = 600;
/** 読めなかったときに、次に読むまで空ける間。 */
const WAIT = 10e3;

export function createDone(ctx) {
  const doneShown = () => state.repoView === 'issues' && state.repoDone;
  /**
   * 今のリポジトリの、読んだ分 { repo, items（新しい順）, more, started, rev, work }。まだなければ null。
   * started は読み始めたときの den の起動時刻、rev は読んだ内容のリビジョン、work は読み始めたときの issue と PR（state.work）。
   */
  const heldHere = () => (state.closedIssues && state.closedIssues.repo === scopeRepo ? state.closedIssues : null);

  /**
   * 読んだ内容が古くなったか。リビジョンは den の起動ごとに 0 から数え直すので、起動時刻も合わせて比べる。
   * 読んだ内容のほうが手元の issue と PR より新しいこともあるので、読み始めてから次の state.work が届いていなければ、リビジョンが違っても読み直さない。
   */
  function outdated(held) {
    const { started_at: started } = state.daemon;
    if (started !== held.started) return true;
    return !!state.work && state.work !== held.work && state.work.work_rev !== held.rev;
  }

  let reading = null; // 読んでいる途中の読み { repo, link }。これと違う読みの結果は当てない
  let failed = null; // 読めなかった { repo, link, until（この時刻までは読まない） }。読めたら消す
  // 変化の通知をつなぎ直した回数。つなぎ直したら、返ってこない読みと読めなかった後の間を待たずに読む
  let linkGen = 0, linkWas = null;
  const failedHere = () => !!failed && failed.repo === scopeRepo;

  function nearEnd() {
    const el = $('repoIssues');
    return !!el && el.scrollHeight - el.scrollTop - el.clientHeight < NEAR;
  }

  /**
   * 「完了」を見せていれば、要る分を読む。描き直した後と、一覧をスクロールしたときに呼ぶ。1 つずつ走らせる。
   * つなぎ直したときとリポジトリを替えたときは、読んでいる途中の読みを捨てる（固まった読みで止まったままにしない）。
   */
  function syncDone() {
    if (state.link === 'live' && linkWas !== null && linkWas !== 'live') linkGen++;
    linkWas = state.link;
    if (reading && (reading.repo !== scopeRepo || reading.link !== linkGen)) reading = null;
    if (!doneShown() || reading || !ctx.port || !scopeRepo || !state.daemon) return;
    if (failedHere() && failed.link === linkGen && Date.now() < failed.until) return;
    const held = heldHere();
    const fresh = { items: [], started: state.daemon.started_at, work: state.work };
    if (!held) read(fresh, PAGE);
    else if (outdated(held)) read(fresh, Math.max(PAGE, held.items.length));
    else if (held.more && nearEnd()) read(held, held.items.length + PAGE);
  }

  /** from の並びの続きを、合わせて need 件になるまで読んで当てる。途中で読めなければ、前の内容を残す。 */
  async function read(from, need) {
    const repo = scopeRepo;
    const mine = reading = { repo, link: linkGen };
    let { items, rev = null } = from;
    let more = true;
    let ok = true;
    try {
      while (more && items.length < need) {
        const last = items.at(-1);
        const { payload } = await ctx.port.call('list_closed_issues', { repo, limit: Math.min(CALL_MAX, need - items.length), ...(last ? { before: last.closed_at, before_number: last.number } : {}) });
        if (reading !== mine) return;
        // 何回かに分けて読むときは、初めに読んだ内容のリビジョンを残す（間に変わっていれば、もう一度読み直す）
        rev ??= payload.work_rev;
        items = [...items, ...payload.issues.map(i => ({ ...i, url: `https://github.com/${payload.repo_full}/${i.kind === 'pull' ? 'pull' : 'issues'}/${i.number}` }))];
        more = payload.more && payload.issues.length > 0;
      }
    } catch {
      ok = false;
    }
    // 捨てた読みの結果と失敗は当てない
    if (reading !== mine) return;
    reading = null;
    // 読んでいる間に別のリポジトリへ移った。描き直すと、移った先の分を読む
    if (repo !== scopeRepo) return set({});
    if (ok) failed = null;
    else {
      failed = { repo, link: mine.link, until: Date.now() + WAIT };
      setTimeout(() => set({}), WAIT);
    }
    set(ok ? { closedIssues: { repo, items, more, rev, started: from.started, work: from.work } } : {});
  }

  /** オーナーの名前。このリポジトリの人格は「メイン」か担当の名前、もう一覧にいない人格は id から出す。分からなければ空。 */
  function ownerName(owner) {
    if (!owner) return '';
    const q = byId(owner.id);
    if (q) return q.repo === scopeRepo ? label(q) : fullName(q);
    const [repo, role] = owner.id.split('--');
    return repo === scopeRepo ? role || 'メイン' : owner.name || owner.id.replace('--', '/');
  }
  function doneRow(i) {
    const kind = i.kind === 'pull' ? i.pull_state : i.state_reason === 'not_planned' ? 'skipped' : 'solved';
    const meta = [ownerName(i.owner), ...i.pulls.map(pr => `PR #${pr.number}`), ago(i.closed_at)].filter(Boolean).join(' · ');
    return html`<li data-k="${`i${i.number}`}">${ctx.workRow(kind, i, html`<span>${meta}</span>`)}</li>`;
  }
  /** 「完了」の一覧。閉じた日ごとに小見出し（今日、昨日、それより前は日付）を挟む。 */
  function doneList() {
    const held = heldHere();
    if (!held) return html`<p class="none">${failedHere() ? '読み込めませんでした。' : '読み込み中…'}</p>`;
    if (!held.items.length) return html`<p class="none">完了したイシューはありません</p>`;
    const rows = [];
    let day = null;
    for (const i of held.items) {
      const d = dayLabel(i.closed_at);
      if (d !== day) rows.push({ k: `d:${d}`, v: () => html`<li class="whead" data-k="${`d:${d}`}">${d}</li>` });
      day = d;
      rows.push({ k: `i${i.number}`, v: () => doneRow(i) });
    }
    return html`<ul class="work">${repeat(rows, r => r.k, r => r.v())}</ul>
      ${held.more ? html`<div class="wolder" role="status"><span class="zspin" aria-hidden="true"></span>続きを読み込んでいます</div>` : ''}`;
  }

  /** 読んである「完了」の一覧の項目（まだなければ空）。 */
  const doneItems = () => heldHere()?.items ?? [];

  return { syncDone, doneList, doneItems };
}
