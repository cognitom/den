// コンソールの、PR のレビューの指摘（list_findings）の読み込みと描画の部品。イシューの詳細（view-issue.js）と PR の行のバッジに使う。
// 文脈（ctx）を受けて関数を返す。den を呼ぶインターフェース（port）は、使うときに ctx から読む。
//
// 指摘は issue ごとに den にあり（list_findings(repo, issue)）、回ごとにレビューした PR の番号を持つ。PR の指摘は、その PR が閉じる issue（同じリポジトリの最初のもの）の
// 回のうち、その PR の回だけ。閉じる issue のない PR は、PR の番号を issue として読む（den はそうした PR の指摘を issue = PR の番号で記録する）。
// issue ごとに 1 回読み、その issue を閉じる PR のすべてで分け合う。
// 読み直すのは、表示中のリポジトリの指摘のリビジョン（list_personas の daemon.findings_rev）が変わったとき。リビジョンを返さない den（指摘を持たない den）では読まない。
import { html, svg } from 'lit-html';
import { arr, closedPulls } from './apply.js';
import { scopeRepo, set, state } from './common.js';

const isInt = v => Number.isSafeInteger(v);

/** 状態ごとの字と、状態のマーク（囲みなし）。未定は ?、採用は +、直したは ✓、見送りは –、別 issue には ↗。 */
const mark = d => html`<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
export const FINDING_LOOK = {
  open: { label: '未定', svg: mark(svg`<path d="M7.2 7.4a2.9 2.9 0 1 1 3.9 2.7c-.7.3-1.1.9-1.1 1.6v.5"/><path d="M10 15.2v.1"/>`) },
  accepted: { label: '採用', svg: mark(svg`<path d="M10 4v12M4 10h12"/>`) },
  fixed: { label: '直した', svg: mark(svg`<path d="M4 10.5l4 4 8-9"/>`) },
  declined: { label: '見送り', svg: mark(svg`<path d="M5 10h10"/>`) },
  split: { label: '別 issue に', svg: mark(svg`<path d="M6 14l8-8"/><path d="M7.5 6H14v6.5"/>`) },
};

/** 分けた先の issue のリンク。#540 は repoFull（指摘のある issue のリポジトリ）、owner/repo#540 はそのリポジトリ。 */
function splitLink(text, repoFull) {
  const m = /^([\w.-]+\/[\w.-]+)?#(\d+)$/.exec(String(text));
  const repo = m && (m[1] || repoFull);
  return m && repo ? html`<a href="${`https://github.com/${repo}/issues/${m[2]}`}" target="_blank" rel="noopener">${text}</a>` : text;
}

/**
 * 指摘の 1 件の部品。イシューの詳細（view-issue.js）とホームの issue の列の、レビューの記録（home.js の roundCard）に使う。
 * { st: 状態, ref: 指し方, mark: 状態のマーク, refHtml: 指し方（#622-<b>a</b>）, why: 見送りの理由・分けた先（.fwhy）, tag: 状態のバッジ }。
 * repoFull は指摘のある issue のリポジトリ（owner/repo。分けた先の #540 のリンク）。
 */
export function findingBits(f, repoFull) {
  const st = FINDING_LOOK[f.state] ? f.state : 'open';
  const look = FINDING_LOOK[st];
  const ref = String(f.ref || '');
  const cut = ref.lastIndexOf('-');
  const refHtml = cut > 0 ? html`<span class="frf">${ref.slice(0, cut + 1)}<b>${ref.slice(cut + 1)}</b></span>` : '';
  const why = st === 'declined' && f.reason ? html`<p class="fwhy">${`見送り: ${f.reason}`}</p>`
    : st === 'split' && f.split_to ? html`<p class="fwhy">分けた先: ${splitLink(f.split_to, repoFull)}${f.reason ? `（${f.reason}）` : ''}</p>`
    : f.reason ? html`<p class="fwhy">${f.reason}</p>` : '';
  return {
    st, ref, refHtml, why,
    mark: html`<span class="fmk ${st}" role="img" aria-label="${look.label}">${look.svg}</span>`,
    tag: html`<span class="fst ${st}">${look.label}</span>`,
  };
}

export function createFindings(ctx) {
  /*
   * state.findings は { repo, by }。repo は読んだリポジトリの短縮名、by は issue の番号ごとの { rev, rounds, failed }。
   * rev と rounds は最後に読めたときのリビジョンの鍵（revKey）と list_findings の rounds（まだ読めていなければ null）。
   * failed は最後の読みが失敗したときの { rev, at, link }（読めたら null）。同じリビジョンで読めなかった issue は、RETRY たつか、
   * 変化の通知をつなぎ直すまで読み直さない。別のリポジトリへ移ったら捨てる（findingsHere）。
   */
  const RETRY = Number(window.DEN_FINDINGS_RETRY) || 30e3;
  const revKey = () => {
    const d = state.daemon;
    const r = d && d.findings_rev && d.findings_rev[scopeRepo];
    return `${d && d.started_at}:${isInt(r) ? r : 0}`;
  };
  /** den が指摘を持つか（一覧の daemon に findings_rev がある）。 */
  const supported = () => !!(state.daemon && state.daemon.findings_rev && typeof state.daemon.findings_rev === 'object');
  const findingsHere = () => (state.findings && state.findings.repo === scopeRepo ? state.findings.by : {});

  /** PR の指摘を持つ issue の番号。PR が閉じる issue のうち、同じリポジトリの最初のもの（repo のない参照は数えない。den と同じ）。なければ null。 */
  function issueOfPull(pr) {
    const repo = String((state.work && state.work.repo_full) || '').toLowerCase();
    const hit = arr(pr && pr.closes).find(c => c && isInt(c.number) && typeof c.repo === 'string' && c.repo && c.repo.toLowerCase() === repo);
    return hit ? hit.number : null;
  }
  /** PR の指摘を読む issue の番号。閉じる issue があればそれ、なければ PR の番号（den は閉じる issue のない PR の指摘を issue = PR の番号で記録する）。 */
  function findingsIssueOf(pr) {
    const issue = issueOfPull(pr);
    return issue !== null ? issue : pr && isInt(pr.number) ? pr.number : null;
  }

  /*
   * 読んでいる途中の読み。issue ごとに最後に始めた読み { token, rev, repo, link } だけを持ち、それより前に始めた読みの結果は当てない
   * （読んでいる間にリビジョンが何度上がっても、古い結果で新しい結果を上書きしない）。つなぎ直したら、返ってこない読みは待たずに読み直す（link）。
   * readGen は読みを始めた・終えたたびに進める（findingsOf の作り直しの鍵）。
   */
  const reading = new Map();
  let token = 0, readGen = 0;
  // 変化の通知をつなぎ直した回数。つなぎ直したら、読めなかった issue を待たずに読み直す
  let linkGen = 0, linkWas = null;
  // 読めなかった issue の読み直しの予定。残っている一番早い失敗から RETRY たったときに鳴らす
  let retryTimer = null, retryAt = Infinity;

  /**
   * 描き直すたびに呼ぶ（panel.js の render）。今の一覧の PR（open と閉じた PR）が閉じる issue（閉じる issue のない PR は PR の番号）のうち、今のリビジョンでまだ読めていないものを読む。
   * 読んでいる間と読めなかったときは、前に読めた指摘を出したままにする。読めなかった issue は、RETRY たつか、つなぎ直したら読み直す。
   */
  function syncFindings() {
    if (state.link === 'live' && linkWas !== null && linkWas !== 'live') linkGen++;
    linkWas = state.link;
    if (!ctx.port || !state.work || !supported() || !scopeRepo) return;
    const rev = revKey();
    const by = findingsHere();
    const now = Date.now();
    let started = false, next = Infinity;
    for (const n of wantedIssues()) {
      const got = by[n];
      if (got && got.rev === rev) continue;
      const r = reading.get(n);
      if (r && r.rev === rev && r.repo === scopeRepo && r.link === linkGen) continue;
      const f = got && got.failed;
      if (f && f.rev === rev && f.link === linkGen && now - f.at < RETRY) {
        next = Math.min(next, f.at + RETRY);
        continue;
      }
      readIssue(scopeRepo, n, rev);
      started = true;
    }
    retryWhen(next);
    // 読み始めた issue を「読み込み中…」にする
    if (started) set({});
  }

  /** 読み直しの予定を at（なければ Infinity）に合わせる。 */
  function retryWhen(at) {
    if (at === retryAt) return;
    if (retryTimer) clearTimeout(retryTimer);
    retryTimer = null;
    retryAt = at;
    if (at === Infinity) return;
    retryTimer = setTimeout(() => { retryTimer = null; retryAt = Infinity; set({}); }, Math.max(0, at - Date.now()));
  }

  /**
   * 指摘を読む issue。一覧の PR が閉じる issue（閉じる issue のない PR は PR の番号）と、リポジトリの画面の詳細（view-issue.js）に出している番号。
   * 「完了」やどの一覧にもない issue の PR は閉じる issue が分からないので、選んだ番号で読む。state.work と選んだ番号が変わったときだけ求め直す。
   */
  let wantedSeen = null, wantedMade = [];
  function wantedIssues() {
    const picked = state.repoView === 'issues' ? state.repoIssue : null;
    const key = [state.work, picked];
    if (!wantedSeen || key.some((v, k) => v !== wantedSeen[k])) {
      wantedSeen = key;
      const shown = picked === null ? null : ctx.itemOf(picked);
      wantedMade = [...new Set([...arr(state.work.pulls), ...closedPulls(state.work), ...(shown ? [shown] : [])].map(findingsIssueOf).filter(n => n !== null))];
    }
    return wantedMade;
  }

  async function readIssue(repo, n, rev) {
    const mine = ++token;
    reading.set(n, { token: mine, rev, repo, link: linkGen });
    readGen++;
    let rounds = null;
    try {
      const r = await ctx.port.call('list_findings', { repo, issue: n });
      const payload = r && r.payload;
      if (payload && Array.isArray(payload.rounds)) rounds = payload.rounds;
    } catch {
      // 下で読めなかったことを残す
    }
    // 後から始めた読みがあれば、その結果を当てる
    if (!reading.has(n) || reading.get(n).token !== mine) return;
    reading.delete(n);
    readGen++;
    // 読んでいる間に別のリポジトリへ移った
    if (repo !== scopeRepo) return set({});
    const by = findingsHere();
    const prev = by[n];
    const entry = rounds
      ? { rev, rounds, failed: null }
      : { rev: prev ? prev.rev : null, rounds: prev ? prev.rounds : null, failed: { rev, at: Date.now(), link: linkGen } };
    // 読み直しの予定は、描き直したときの syncFindings が残っている失敗に合わせる
    set({ findings: { repo, by: { ...by, [n]: entry } } });
  }

  /**
   * PR ごとの指摘。{ issue, rounds（新しい回が先）, count, loading, error }。issue は指摘を読む issue（PR が閉じる issue、なければ PR の番号）。
   * 読めた指摘があれば出す（読み直している間と読み直せなかったときも）。まだ読めていなければ、読んでいる間かこれから読むなら loading、読めなかったら error。
   * state.findings・state.work・リビジョン・読みの様子が変わったときだけ作り直す。
   */
  let ofSeen = null, ofMade = new Map();
  function findingsOf(pr) {
    if (!supported()) return null;
    const key = [state.findings, state.work, revKey(), readGen, scopeRepo];
    if (!ofSeen || key.some((v, k) => v !== ofSeen[k])) {
      ofSeen = key;
      ofMade = new Map();
    }
    if (!ofMade.has(pr.number)) ofMade.set(pr.number, makeFindings(pr));
    return ofMade.get(pr.number);
  }
  function makeFindings(pr) {
    const issue = findingsIssueOf(pr);
    if (issue === null) return { issue, rounds: [], count: 0, loading: false, error: false };
    return roundsOf(issue, r => r.pr === pr.number);
  }
  /** issue の番号 n で引いた指摘。形は findingsOf と同じで、PR によらずすべての回を持つ（PR のない回も）。 */
  const issueFindings = n => (supported() ? roundsOf(n, () => true) : null);
  /** issue の指摘のうち、keep が true の回。 */
  function roundsOf(issue, keep) {
    const got = findingsHere()[issue];
    if (!got || !got.rounds) {
      const r = reading.get(issue);
      const busy = !!(r && r.repo === scopeRepo);
      const failed = !!(got && got.failed);
      return { issue, rounds: [], count: 0, loading: busy || !failed, error: !busy && failed };
    }
    const rounds = got.rounds.filter(r => r && Array.isArray(r.findings) && keep(r)).slice().sort((a, b) => b.round - a.round);
    return { issue, rounds, count: rounds.reduce((k, r) => k + r.findings.length, 0), loading: false, error: false };
  }

  /** PR の行のバッジ。指摘があれば「指摘 n」、指摘のない回だけなら「指摘なし」。回がなければ出さない。 */
  function findingsBadge(pr) {
    const f = findingsOf(pr);
    if (!f || !f.rounds.length) return '';
    return html`<span class="wfc">${f.count ? `指摘 ${f.count}` : '指摘なし'}</span>`;
  }

  return { syncFindings, findingsOf, issueFindings, findingsBadge, issueOfPull };
}
