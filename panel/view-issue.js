// コンソールのリポジトリの画面（/r/<短縮名>。view-rail.js）の、一覧で選んだ issue か PR（state.repoIssue）の列（#1156・#1239）。
// - イシューの列: 一番上に状態のアイコンと番号と、右端にマージ権のスイッチかまとまりごとのボタン（view-work.js の issueActs）のヘッダーを固定し、その下に、タイトル（右端に GitHub へのリンク）、オーナー、
//   PR のリスト（閉じた PR も。押すと、その PR を右の PR の列に出す）、本文（全部）、PR の列に出さない回のレビューの指摘。
// - PR の列: リストで選んだ PR（選んでいなければ最後に更新した PR）。ヘッダーは状態のアイコンと番号。タイトル、作成した担当とブランチ、変化量、本文（画面の高さの 1/3 で切り、「続きを表示」で開閉）、その PR のレビューの指摘。
//   一覧で PR を選んだときは、イシューの列を出さずに PR の列だけを出し、ヘッダーにマージ権のスイッチとオーナーを置く。
// - 本文はイシューの一覧（view-work.js）が den の get_issue で読む。アイコン・スイッチ・指摘の行はホームの issue の列（home.js）と同じものを使う。
// - 1 列では、一覧の右にイシュー・PR・ログの列を横に並べ（issueStrip）、横にスクロールするか、下のスイッチ（issueTabs）で替える。一覧に着いたら一覧に戻る（view-rail.js の closeIssue）。
//   どの列のヘッダーにも ☰ を置く（paneMenu）。一覧に戻った後も、右に残した列があれば下のスイッチを出す。
// 文脈（ctx）を受けて関数を返す。ほかのモジュールの関数は、使うときに ctx から読む。
import { html, nothing } from 'lit-html';
import { keyed } from 'lit-html/directives/keyed.js';
import { ref } from 'lit-html/directives/ref.js';
import { repeat } from 'lit-html/directives/repeat.js';
import { arr, closedPulls, externalOf, ownerOf } from './apply.js';
import { $, REDUCED, afterNextRender, eventUrl, paneStep, rel, set, state, who } from './common.js';
import { diffDetail } from './diff-size.js';
import { PR_STATE } from './home.js';
import { CHEVRON_SVG, EXT_SVG, LIST_SVG, RADAR_SVG, RIGHT_SVG, allGreenMark } from './icons.js';

/** PR の最後の更新の時刻（なければ閉じた時刻、どちらもなければ null）。 */
const stamp = pr => pr.updated_at ?? pr.closed_at ?? null;
/** 最後に更新した順。時刻が分からなければ番号の大きい順。 */
const newer = (a, b) => (stamp(b) ?? 0) - (stamp(a) ?? 0) || b.number - a.number;

export function createViewIssue(ctx) {
  const isPull = it => it.kind === 'pull' || arr(state.work.pulls).includes(it) || closedPulls(state.work).includes(it);

  /** 番号 n の項目を「完了」の一覧（done.js）から引く。まだ読んでいないか、そこにもなければ null。 */
  function doneOf(n) {
    const held = state.closedIssues;
    const it = held && held.repo === state.work.repo ? held.items.find(i => i.number === n) : null;
    return it ? { ...it, state: (it.kind === 'pull' && it.pull_state) || 'closed' } : null;
  }

  /**
   * どの一覧にもない番号 n の項目を、ログの列が読んだもの（issue-log.js の heldLog）から作る。まだ読んでいないか、den も知らない番号なら null。
   * PR の状態（pull_state）が分からなければ、issue と同じく閉じた時刻で決める。
   */
  function loggedOf(n) {
    const it = ctx.heldLog(n)?.item;
    return it ? { ...it, number: n, state: (it.kind === 'pull' && it.pull_state) || (it.closed_at === null ? 'open' : 'closed') } : null;
  }

  /**
   * どの一覧にもない番号の項目 listed が、読んだ本文（get_issue）で PR と分かったら、PR の項目にする。分からなければ null。
   * get_issue の state は open か closed で、マージした PR は merged。
   */
  function bodyPullOf(listed) {
    const got = ctx.bodyOf(listed)?.issue;
    if (got?.kind !== 'pull') return null;
    const state = got.state === 'merged' || got.state === 'closed' ? got.state : 'open';
    return { ...listed, kind: 'pull', title: got.title, url: got.url, state, closed_at: state === 'open' ? null : 0 };
  }

  /** issue の項目 it を閉じる PR（open なものと閉じたもの）。「完了」の項目なら、それが持つ PR も足す。最後に更新した順（時刻が分からなければ番号の大きい順）。 */
  function pullsOf(it) {
    const full = String(state.work.repo_full || '').toLowerCase();
    const closes = pr => arr(pr.closes).some(c => c && c.number === it.number && (!c.repo || String(c.repo).toLowerCase() === full));
    const found = [...arr(state.work.pulls), ...closedPulls(state.work)].filter(closes);
    return [...found, ...arr(it.pulls).filter(pr => !found.some(f => f.number === pr.number))].sort(newer);
  }

  /** 項目 it を、ホームの issue の列の部品（home.js）が読む形にする。got は読んだ本文（一覧にない issue の状態はここから）。 */
  function partOf(it, pull, pulls, got) {
    const { repo, repo_full } = state.work;
    const shut = pull ? it.state === 'merged' || it.state === 'closed' : (it.outside ? got?.state : it.state) === 'closed';
    return {
      repo, repo_full, issue: it.number, kind: pull ? 'pull' : 'issue', owner: ownerOf(state, it), pulls,
      closed_at: shut ? it.closed_at ?? 0 : null, state_reason: it.state_reason ?? null, pull_state: pull ? it.state : null, draft: it.draft === true,
    };
  }

  /** 選んだ PR や 1 列の列（state.repoPull・repoPane）が、今のリポジトリの今の番号のものか。 */
  const mine = v => !!v && v.repo === state.repoName && v.of === state.repoIssue;
  /** 今のリポジトリの今の番号に結んだ値（state.repoPull・repoPane の形）。 */
  const here = v => ({ repo: state.repoName, of: state.repoIssue, ...v });

  /** PR の列に出す PR。pick（1 列の一覧の右に残した列で、見ていた PR の番号）か、リストで選んだもの（state.repoPull）。どちらもなければ、最後に更新したもの（リストの先頭）。 */
  function shownPull(prs, pick = null) {
    const want = pick ?? (mine(state.repoPull) ? state.repoPull.n : null);
    return prs.find(pr => pr.number === want) ?? prs[0] ?? null;
  }

  /**
   * 選んだもの（1 列で一覧の右に残した番号 n と、そこで見ていた PR の番号 pick も）の中身。選んでいないか、一覧がまだ届いていなければ null。
   * n は番号、it は項目、listed は一覧（view-work.js の itemOf）の項目、pull は PR を選んだか、prs は PR の列に出せる PR、part は指摘の行とアイコンに渡す項目、shown は PR の列に出す PR（なければ null）。
   */
  function contents(n = state.repoIssue, pick = null) {
    const listed = n === null ? null : ctx.itemOf(n);
    const it = listed?.outside ? doneOf(n) ?? loggedOf(n) ?? bodyPullOf(listed) ?? listed : listed;
    if (!it) return null;
    const pull = isPull(it);
    const prs = pull ? [it] : pullsOf(it);
    const part = partOf(it, pull, prs, pull ? null : ctx.bodyOf(listed)?.issue);
    // 一覧にある閉じた PR はオーナーを持たないことがあるので、「完了」の行のオーナーで補う
    if (pull && !part.owner && part.closed_at !== null) part.owner = doneOf(n)?.owner ?? null;
    return { n, it, listed, pull, prs, part, shown: pull ? it : shownPull(prs, pick) };
  }

  /** PR の pr の、アイコン（home.js の issueIcon）に渡す形。 */
  const pullPart = pr => ({ kind: 'pull', pull_state: pr.state ?? 'open', closed_at: pr.state === 'merged' || pr.state === 'closed' ? pr.closed_at ?? 0 : null, draft: pr.draft === true });

  /**
   * PR のリストの 1 行。状態のアイコン、番号、最後に更新した時刻、右向きの矢印。押すと、その PR を PR の列に出す（1 列では PR の列に移る）。
   * 選んでいる行は地の色と太字（aria-current）。
   */
  function pullPick(pr, on) {
    const s = PR_STATE[pr.state] || PR_STATE.open;
    const at = stamp(pr);
    return html`<button type="button" class="hpr ripick" data-pull-pick="${pr.number}" aria-current=${on ? 'true' : nothing}>${ctx.issueIcon(pullPart(pr))}<span class="rpno">${`PR #${pr.number}`}${allGreenMark(pr)}${s.word ? html`<span class="vhide">${`（${s.word}）`}</span>` : ''}</span>${at === null ? '' : html`<span class="htm">${rel(at)}</span>`}${RIGHT_SVG}</button>`;
  }

  /** タイトルの段。右端に GitHub へのリンク。 */
  function titleRow(title, url, n) {
    if (!title && !url) return '';
    return html`<div class="rititle">${title ? html`<h2 class="htitle">${title}</h2>` : html`<span></span>`}${url ? html`<a class="ext" href="${url}" target="_blank" rel="noopener" aria-label="${`#${n} を GitHub で開く`}">${EXT_SVG}</a>` : ''}</div>`;
  }

  /* ---------- PR の本文の開け閉め ----------
     PR の本文は画面の高さの 1/3 までにし（panel.css の .riclip）、超えるときだけ下に「続きを表示」を出す。
     超えているかは、本文の枠と中身の大きさが変わるたびに測り、枠の data-clip に直に書く。開いている間は測らない。 */
  let clipBox = null;
  function measure() {
    if (clipBox && !clipBox.classList.contains('open')) clipBox.toggleAttribute('data-clip', clipBox.scrollHeight > clipBox.clientHeight + 1);
  }
  const clipObserver = new ResizeObserver(measure);
  function watchBody(el) {
    clipObserver.disconnect();
    clipBox = el ?? null;
    if (!el) return;
    clipObserver.observe(el);
    clipObserver.observe(el.firstElementChild);
  }
  /** 本文を開く。閉じた枠の中がずれていたら、その分を列のスクロールに移す（見えていた所を動かさない）。 */
  function openBody(box, n) {
    const top = box.scrollTop;
    box.scrollTop = 0;
    set({ repoIssueOpen: n });
    // 描き直し（store.js の flush）の後に移す
    if (top) queueMicrotask(() => { const pane = box.closest('.iscroll'); if (pane) pane.scrollTop += top; });
  }
  /** 閉じた枠の中だけがずれたら（本文の中の見出しへのリンク、ページ内の検索）、本文を開く。 */
  function scrollBody(e) {
    const box = e.currentTarget;
    if (box.scrollTop && !box.classList.contains('open')) openBody(box, Number(box.dataset.n));
  }
  /** 隠れているリンクにキーでフォーカスが移ったら、本文を開いて見せる。 */
  function focusBody(e) {
    const box = e.currentTarget;
    if (box.classList.contains('open')) return;
    if (box.scrollTop || e.target.getBoundingClientRect().bottom > box.getBoundingClientRect().bottom) openBody(box, Number(box.dataset.n));
  }

  /** PR の本文。開け閉めの鍵は PR の番号（state.repoIssueOpen）。 */
  function clippedBody(b, n) {
    const open = state.repoIssueOpen === n;
    return html`<div class="${open ? 'riclip open' : 'riclip'}" id="repoPullBody" data-n="${n}" @scroll=${scrollBody} @focusin=${focusBody} ${ref(watchBody)}><div>${ctx.issueBody(b, `${state.work.repo}#${n}`)}</div></div>
      <button type="button" class="rimore" aria-expanded="${open}" aria-controls="repoPullBody" @click=${() => set({ repoIssueOpen: open ? null : n })}>${open ? '折りたたむ' : '続きを表示'}${CHEVRON_SVG}</button>`;
  }

  /** 指摘の回の並び f（findings.js の findingsOf の形）を、{ rounds（{ key, at, r } の新しい順）, failed } にする。 */
  function roundsIn(f) {
    if (!f) return { rounds: [], failed: false };
    return { rounds: f.rounds.map(r => ({ key: `r${f.issue}:${r.round}`, at: r.at, r })).sort((a, b) => b.at - a.at), failed: !!f.error };
  }
  /** 回の並び（roundsIn の形）を、同じ issue の同じ回を 1 つにして、新しい順にまとめる。 */
  function mergeRounds(lists) {
    const rounds = new Map(lists.flatMap(l => l.rounds).map(x => [x.key, x]));
    return { rounds: [...rounds.values()].sort((a, b) => b.at - a.at), failed: lists.some(l => l.failed) };
  }
  /**
   * イシューの列の指摘。issue の回のうち、PR の列に出している PR（shown）を指さないものと、PR の列に出していない PR の回（findings.js の findingsOf。別の issue を先に閉じる PR の回も）。
   */
  function issueRounds(c) {
    const f = ctx.issueFindings(c.n);
    const shown = c.shown ? c.shown.number : null;
    const rest = c.prs.filter(pr => pr.number !== shown).map(pr => roundsIn(ctx.findingsOf(pr)));
    return mergeRounds([roundsIn(f && { ...f, rounds: f.rounds.filter(r => shown === null || r.pr !== shown) }), ...rest]);
  }
  /**
   * PR の列の指摘。その PR が閉じる issue（なければ PR の番号）の回のうち、その PR のもの（findings.js の findingsOf）と、選んだ issue に記録した、その PR の回。
   * 「完了」の issue の PR や、別の issue を先に閉じる PR も、選んだ issue に記録した回を出す。同じ issue の同じ回は 1 つにする。
   */
  function pullRounds(c, pr) {
    const own = c.pull ? null : ctx.issueFindings(c.n);
    return mergeRounds([ctx.findingsOf(pr), own && { ...own, rounds: own.rounds.filter(r => r.pr === pr.number) }].map(roundsIn));
  }
  const FAILED = '指摘を読み込めませんでした';
  function reviewList({ rounds, failed }, part) {
    if (!rounds.length && !failed) return '';
    return html`<ul class="hfeed rireview" aria-label="レビューの指摘">${failed ? html`<li class="none rifail">${FAILED}</li>` : ''}${repeat(rounds, x => x.key, x => ctx.roundCard(x.r, part, true))}</ul>`;
  }

  /**
   * 列の枠。cls は列のクラス、bar は固定のヘッダーの中、id はスクロールする要素の id、key は作り直しの鍵（選んだものが替わったら一番上から見せる）、body は中身。
   * data-pane は、1 列の列の並び（issueStrip）での列の名前。1 列では、ヘッダーの左端に ☰（paneMenu）を置く。n は列の番号（一覧の右に並べた列なら data-kept-n に載せる。keptAttr）。
   */
  const column = (cls, label, bar, id, key, body, n = null) => {
    const pane = id === 'pullScroll' ? 'pull' : 'issue';
    return html`<section class="${cls}" data-pane="${pane}" data-kept-n=${keptAttr(n)} aria-label="${label}"><div class="rittl">${paneMenu(pane)}${bar}</div>${keyed(key, html`<div class="iscroll" id="${id}">${body}</div>`)}</section>`;
  };

  /** 状態が分かっているか。どの一覧にもない番号は、ログか本文を読めるまで分からない。 */
  const knownOf = c => !c.it.outside || !!ctx.bodyOf(c.listed)?.issue;

  /**
   * イシューの列。どの一覧にもない番号は、ログ（loggedOf）か本文（get_issue）を読めるまで状態が分からないので、状態のアイコンと PR のリストを出さない。閉じていて PR が分からないときも、PR のリストを出さない。
   * 「外から」の issue は、PR があるときだけ PR のリストを出す（「PR はまだ」は受け入れてから出す）。
   */
  function issueColumn(c, cls) {
    const { n, it, listed, prs, part } = c;
    const b = ctx.bodyOf(listed);
    const known = knownOf(c);
    const title = it.title ?? b?.issue?.title ?? '';
    // 閉じた issue のアイコンは、PR をマージしたかを見ずに閉じた理由で決める（「完了」の行とそろえる）
    // 右端は、キューの issue ならマージ権のスイッチ、ほかの open な issue ならまとまりごとのボタン（view-work.js の issueActs。#1252）
    const bar = html`${known ? ctx.issueIcon({ ...part, pulls: [] }) : ''}<span class="hno">${`#${n}`}</span>${ctx.issueActs(it)}${ctx.mergeSwitch(part)}`;
    const list = prs.length || (known && part.closed_at === null && !externalOf(state, it))
      ? html`<div class="hprs ripulls"><div class="hprl">${prs.length ? prs.map(pr => pullPick(pr, pr === c.shown)) : html`<div class="hpr none">PR はまだ</div>`}</div></div>` : '';
    const body = html`<div class="rihd">${titleRow(title, eventUrl(it), n)}${part.owner ? html`<div class="howner">${ctx.ownerLine(part.owner)}</div>` : ''}${list}</div>
      <div id="repoIssueBody">${ctx.issueBody(b, `${state.work.repo}#${n}`)}</div>${reviewList(issueRounds(c), part)}`;
    return column(cls, 'イシュー', bar, 'issueScroll', `${state.work.repo}#${n}`, body, n);
  }

  /**
   * 作成した担当（open な PR の created_by）とブランチの 1 行。「🛒 shop/在庫 · fix/53 → release/winter-sale」。
   * 担当の名前が引けなければ担当を、ブランチが分からなければブランチを出さない（マージ先が既定でなければ「→ マージ先」だけ出す）。どちらもなければ出さない。
   */
  function pullMeta(pr) {
    const p = pr.created_by ? who(pr.created_by.id) : null;
    const name = p?.name || pr.created_by?.name || '';
    const by = name ? `${p?.emoji ?? '💻'} ${name}` : '';
    const head = typeof pr.branch === 'string' ? pr.branch : '';
    const branch = [head, pr.non_default_base ? `→ ${pr.non_default_base}` : ''].filter(Boolean).join(' ');
    const parts = [by, branch].filter(Boolean);
    return parts.length ? html`<div class="howner ripmeta">${parts.join(' · ')}</div>` : '';
  }

  /**
   * PR の列。PR の項目は、一覧にあればそれ（ブランチ、変化量、作成した担当）、なければ番号から引いた項目（タイトルは本文から）。
   * 一覧で PR を選んだときは、ヘッダーにマージ権のスイッチ（信頼するアカウントが立てたものだけ）、タイトルの下にオーナーを置く。
   */
  function pullColumn(c, cls) {
    const pr = c.shown;
    const item = c.pull ? c.listed : ctx.itemOf(pr.number);
    const b = ctx.bodyOf(item);
    const full = c.pull ? c.it : item && !item.outside ? item : pr;
    const part = c.pull ? c.part : { ...c.part, ...pullPart(full), issue: pr.number };
    const title = full.title ?? b?.issue?.title ?? '';
    const sw = c.pull && c.it.trusted === true ? ctx.mergeSwitch(c.part) : '';
    const bar = html`${ctx.issueIcon(c.pull ? c.part : pullPart(full))}<span class="hno">${`#${pr.number}`}</span>${allGreenMark(full)}${sw}`;
    const body = html`<div class="rihd">${titleRow(title, eventUrl(full) ?? b?.issue?.url, pr.number)}${pullMeta(full)}${c.pull && c.part.owner ? html`<div class="howner">${ctx.ownerLine(c.part.owner)}</div>` : ''}${diffDetail(full)}</div>
      ${clippedBody(b, pr.number)}${reviewList(pullRounds(c, pr), part)}`;
    return column(cls, 'PR', bar, 'pullScroll', `${state.work.repo}#${c.n}:${pr.number}`, body, c.n);
  }

  /** 最後に issuePane で描いた中身（contents）。ログの列は、同じ描画でこの後に描く（view-rail.js）。 */
  let paneShown = null;
  /** 列を並べる幅の、イシューの列と PR の列。選んでいなければ「行を押すと、ここに出します」の列。 */
  function issuePane() {
    const c = contents();
    paneShown = c;
    // 右にログの列（issue-log.js）を置くので、幅を決める。操作ボタンがかからないのは、横にスクロールしない 3 列以上だけ
    const cls = state.cols > 2 ? 'ricol fixed inner' : 'ricol fixed';
    if (!c) {
      const none = html`<p class="none iempty">${state.work || state.workError ? '行を押すと、ここに出します' : '読み込み中…'}</p>`;
      return column(state.repoIssue === null ? 'ricol' : cls, 'イシュー', '', 'issueScroll', '', none);
    }
    return html`${c.pull ? '' : issueColumn(c, cls)}${c.shown ? pullColumn(c, cls) : ''}`;
  }
  /** 列を並べる幅で、イシューと PR の 2 つの列を出しているか（ログの列の幅を決める）。同じ描画で先に描いた issuePane の中身を使う。 */
  const twoColumns = () => !!paneShown && !paneShown.pull && !!paneShown.shown;

  /** 1 列で出している列。'issue'・'pull'・'log'。PR を選んだときは、イシューの列はないので PR の列。PR のない issue では PR の列はないのでイシューの列。 */
  function paneNow(c) {
    const want = mine(state.repoPane) ? state.repoPane.pane : 'issue';
    if (want === 'log') return 'log';
    if (c?.pull) return 'pull';
    return want === 'pull' && c?.shown ? 'pull' : 'issue';
  }

  /**
   * 1 列の画面の、一覧の右に並べる列。イシュー・PR・ログのうち出せるもの（下のスイッチと同じ並び）。選んでいなければ出さない。
   * 中身がまだない（選んだ番号が一覧に届いていない）ときは、番号だけのイシューの列とログの列。
   * 一覧にいるときは、最後に見ていた番号か一覧の先頭の押せる行の番号（keptNow）の列を並べ、一覧から左へ払えばその番号へ移れるようにする。並べるのは中身があるときだけ。
   */
  function issueStrip() {
    const n = state.repoIssue ?? keptNow();
    if (n === null) return '';
    const c = contents(n, state.repoIssue === null ? keptPull(n) : null);
    if (!c && state.repoIssue === null) return '';
    const cols = c
      ? html`${c.pull ? '' : issueColumn(c, 'ricol one')}${c.shown ? pullColumn(c, 'ricol one') : ''}`
      : column('ricol one', 'イシュー', html`<span class="hno">${`#${n}`}</span>`, 'issueScroll', `${state.repoName}#${n}`, '', n);
    return html`${cols}${ctx.issueLogPane(n)}`;
  }

  /**
   * 1 列の下のスイッチ。「一覧」「⊙ #53」「#96」「ログ」。1 列のイシューの画面ではいつも出す。記録の詳細を全面に出している間だけ出さない。
   * 一覧にいるときは「一覧」を選び、ほかのタブは右に並べた列（keptNow。issueStrip と同じ）のもの。並べる番号がなければ（押せる行がない）、「#番号」と「ログ」を押せないタブにする。
   * 一覧の最後の「外から」を一番下まで出したら、下へ隠す（tabsAway）。
   * 「一覧」は一覧に戻る（選んだものを外す）。ほかは、その列を出す（一覧にいれば、並べた番号を選んでから）。
   */
  function issueTabs() {
    // 人格の一覧が届く前（「読み込んでいます」）も出し、一覧に戻れるようにする
    if (state.cols > 1 || state.repoView !== 'issues' || state.recordAt || state.phase === 'blocked') return nothing;
    const listed = state.repoIssue === null;
    const n = listed ? keptNow() : state.repoIssue;
    const c = n === null ? null : contents(n, listed ? keptPull(n) : null);
    const on = listed ? 'list' : paneNow(c);
    const tab = (key, icon, text) => html`<button type="button" role="tab" id="${`issueTab-${key}`}" data-issue-tab="${key}" data-kept-n=${key === 'list' ? nothing : keptAttr(n)} aria-selected="${key === on}">${icon}<span>${text}</span></button>`;
    const off = (key, icon, text) => html`<button type="button" role="tab" id="${`issueTab-${key}`}" aria-selected="false" aria-disabled="true">${icon}<span>${text}</span></button>`;
    const away = listed && state.repoTabsAway;
    const tabs = listed && !c
      ? html`${off('issue', '', '#')}${off('log', RADAR_SVG, 'ログ')}`
      : html`${c?.pull ? '' : tab('issue', c && knownOf(c) ? ctx.issueIcon({ ...c.part, pulls: [] }) : '', `#${n}`)}
      ${c?.shown ? tab('pull', ctx.issueIcon(c.pull ? c.part : pullPart(c.shown)), `#${c.shown.number}`) : ''}
      ${tab('log', RADAR_SVG, 'ログ')}`;
    return html`<div class="${away ? 'sb away' : 'sb'}" ?inert=${away}><div class="tablist hswitch" id="issueTabs" role="tablist" aria-label="イシュー">
      ${tab('list', LIST_SVG, '一覧')}${tabs}
    </div></div>`;
  }

  /**
   * 1 列の一覧の、最後の行の「外から」（view-work.js の extOpen）と下のスイッチの兼ね合いを測る。
   * 一覧がスクロールするときは、一番下まで出したら下のスイッチを下へ隠す（state.repoTabsAway）。スクロールしない一覧では隠さず、一覧の下にスイッチの分の余白を取る（state.repoListFits。panel.css の .wfit）。
   * 収まるかは、余白を含まない中身の高さを、スイッチに隠れない高さ（一覧の高さからスイッチの高さを引いたもの）と比べて決める。
   * 余白を取ってスクロールするようになっても行き来せず、少しだけ短い一覧でも「外から」をスイッチの下に潜らせない。
   * 一覧のスクロール、描いた後（paneAfter。「外から」が出たり消えたり、一覧を替えたりしたとき）、画面の大きさが変わったときに測る。
   * 「外から」のシートを開いている間と、マージ権の設定中（「外から」を押せない）は隠さない。
   */
  function tabsAway() {
    const el = state.cols === 1 && state.repoView === 'issues' && state.repoIssue === null && !state.repoExt ? $('repoIssues') : null;
    const open = el?.querySelector('#extOpen');
    const ext = !!open;
    const bar = $('statusbar')?.offsetHeight ?? 0;
    // 中身の高さは行の高さの和（scrollHeight は一覧の高さより小さくならず、「外から」は短い一覧では一番下に寄せるので使わない）。上の余白（::before）も足す
    const head = ext ? parseFloat(getComputedStyle(el, '::before').height) || 0 : 0;
    const content = ext ? [...el.children].reduce((h, c) => h + c.offsetHeight, head) : 0;
    const fits = ext && content <= el.clientHeight - bar + 2;
    const away = ext && !fits && !ctx.mergeEditing() && !open.inert && el.scrollTop + el.clientHeight >= el.scrollHeight - 2;
    if (away !== state.repoTabsAway || fits !== state.repoListFits) set({ repoTabsAway: away, repoListFits: fits });
  }
  window.addEventListener('resize', tabsAway);
  /** 1 列の一覧の右に並べた列とタブに載せる番号 n（pickKept はこの番号を開く）。一覧にいなければ載せない。 */
  const keptAttr = n => (state.cols === 1 && state.repoIssue === null && n !== null ? n : nothing);

  /* 1 列の列の履歴（#1247）。最初の列（イシューの列。PR を選んだときは PR の列）から PR かログの列に移ったら、層 'repopane' として積む。
     PR とログの列の間の切り替えは、積んだ項目を置き換える（戻る 1 回で最初の列に着く）。最初の列のタブを押したら、積んだ項目を戻るで外す。
     項目の pick に列と最初の列と選んだ PR を載せ、戻る・進むで着いたら戻す（paneEntry）。
     state.repoPane にも最初の列（base）を載せ、層を開いているかは state.repoPane だけで決める（一覧の読み直しの途中で中身が欠けても、層を外さない）。 */
  /** 最初の列。 */
  const basePane = c => (c?.pull ? 'pull' : 'issue');
  /** 最初の列のほかの列を出しているか（address.js の層 'repopane' を開いているか）。 */
  const paneStacked = () => mine(state.repoPane) && state.repoPane.pane !== (state.repoPane.base ?? 'issue');
  /** 今の最初の列。移ったときに載せたもの（state.repoPane の base）、なければ中身から決める。 */
  const baseNow = () => (mine(state.repoPane) && state.repoPane.base) || basePane(contents());
  /** 1 列で列 pane に移る。pull は、PR のリストで選んだ PR の番号（選び替えないなら null）。今の項目が積んだ 'repopane' なら置き換え、そうでなければ積む。 */
  function movePane(pane, pull = null) {
    const base = baseNow();
    const pick = { pane, base, n: pull ?? (mine(state.repoPull) ? state.repoPull.n : null) };
    if (pane === base) ctx.closeByHand('repopane', { keep: true });
    else if (ctx.layerHere() === 'repopane') ctx.repickLayer('repopane', pick);
    else ctx.pushLayer('repopane', { pick });
    set({ repoPane: here({ pane, base }), ...(pull !== null ? { repoPull: here({ n: pull }), repoIssueOpen: null } : {}) });
  }
  /**
   * 戻る・進むで着いた項目 d（history.state.den）の列を出す（address.js の applyEntry）。own は、d がこのページで作った項目か。前のページの項目なら最初の列から。
   * 記録の詳細を上に重ねた項目なら、出している列のまま。
   */
  function paneEntry(d, own) {
    if (state.repoIssue === null) return;
    if (!own) set({ repoPane: null });
    else if (d.layer === 'repopane' && d.pick) {
      // もう同じ PR を選んでいれば替えない（「続きを表示」で開いた本文を閉じない）
      const same = d.pick.n === null || (mine(state.repoPull) && state.repoPull.n === d.pick.n);
      set({ repoPane: here({ pane: d.pick.pane, base: d.pick.base }), ...(same ? {} : { repoPull: here({ n: d.pick.n }), repoIssueOpen: null }) });
    }
    else if (!(Array.isArray(d.under) && d.under.includes('repopane'))) set({ repoPane: null });
  }

  /** PR のリストの行を押した。その PR を PR の列に出す（1 列では PR の列に移る）。受けたら true。 */
  function pullPickClick(e) {
    const el = e.target.closest('[data-pull-pick]');
    if (!el) return false;
    if (state.cols === 1) movePane('pull', Number(el.dataset.pullPick));
    else set({ repoPull: here({ n: Number(el.dataset.pullPick) }), repoIssueOpen: null });
    return true;
  }
  /**
   * 1 列の下のスイッチを押した。その列へ横に動かす（keepPane）。「一覧」は closeIssue（view-rail.js）に任せる（見ていた列は右に残すので、一覧へ横に動く）。受けたら true。
   */
  function issueTabClick(e) {
    const btn = e.target.closest('[data-issue-tab]'), pane = btn?.dataset.issueTab;
    if (!pane) return false;
    // 払った指を離した直後でも、押した列へ動かす（指を離したことが届かなかったときも）
    touchesDone();
    going = null;
    slide = { bar: null, until: 0 };
    if (aligned) aligned = { ...aligned, pane: null };
    if (state.repoIssue === null) { if (pane !== 'list') pickKept(pane, btn.dataset.keptN); else set({}); }
    else if (pane === 'list') ctx.closeIssue();
    // 最初の列のタブは、出している列と同じでも外す（PR の列に移った後にその PR が閉じてリストから外れると、積んだまま最初の列を出している）
    else if (pane === baseNow() || pane !== paneNow(contents())) movePane(pane);
    else set({});
    return true;
  }

  /* ---------- 1 列の横の移動（#1254） ----------
     1 列では、一覧と、その右のイシュー・PR・ログの列（issueStrip）を、リポジトリの画面の中身（#repoBody）に横に並べ、横にスクロールして替える。
     払う動きと列の吸着はブラウザに任せ（panel.css の .rview.rione）、止まった列を選ぶ。選んだ後の履歴の積み方は下のスイッチと同じで、一覧に止まったら一覧に戻る（closeIssue）。
     一覧に戻った後も、最後に見ていた番号の列を右に残す（keptNow）。一覧から左へ払ってその列に止まったら、行を押したときと同じにその番号を選ぶ（pickIssue）。
     選んだ列がスクロールのほかで替わったら（下のスイッチ、戻る・進む、一覧の行を押した）、その列へ横に動かす。幅が変わったときと、ほかの番号に替えたときは、動かさずに合わせる。 */
  /** 横の動きが続いているとみなす時間（ms）。スクロールがこの間来なければ止まったとみなす。GOING は、選んだ列へ動かしている間。 */
  const SLIDE = 150, GOING = 1000;
  let touching = false; // 列の並びに指を置いている
  let lifts = new Set(); // 指を離したことを受ける要素（paneTouch で付けた受け手を、指を全部離したらまとめて外す）
  let start = null; // 指を置いたときに見えていた列の名前 { pane }。払っている間に列の並びが替わっても、この列から何列動いたかで止まった列を引く
  let slide = { bar: null, until: 0 }; // 横に動いている列の並びの要素と、動きが続いているとみなす時刻の終わり
  let going = null; // 動かしている先 { pane, until }
  let stopWait = null; // 止まったとみなす予定
  let aligned = null; // 最後に合わせた形 { w: 並びの幅, repo, n: 選んだ番号（一覧なら null）, pane }。pane が null なら、次は選んだ列へ動かす
  let observed = null; // 大きさを見張っている並びの要素
  let last = null; // 1 列で最後に選んでいた番号と、そこで見ていた PR の番号 { repo, n, pull }。一覧に戻った後、その列を右に残す
  const strip = () => document.querySelector('#repoBody.rione');
  /** 並びの列（一覧と issueStrip の列）。 */
  const paneEls = bar => [...bar.children].filter(el => el.dataset.pane);
  const paneEl = (bar, pane) => paneEls(bar).find(el => el.dataset.pane === pane) ?? null;
  /** 列を左端に置く、並びのスクロールの位置。 */
  const leftOf = el => el.offsetLeft - el.parentElement.firstElementChild.offsetLeft;
  /** 選んでいる列。選んでいなければ一覧。 */
  const paneHere = () => (state.repoIssue === null ? 'list' : paneNow(contents()));
  /**
   * 1 列の並びの列 pane（一覧も）のヘッダーの左端に置く ☰。列を並べる幅では、一覧のヘッダーにだけ置くので空（一覧は view-rail.js が置く）。
   * どの列にも置き、見えている列（選んでいる列）のものだけに id を付ける（view-members.js の 1 人ずつ出す幅と同じ）。
   */
  const paneMenu = pane => (state.cols === 1 ? ctx.drawerButton(pane === paneHere() ? 'drawerBtn' : nothing) : '');
  /**
   * 1 列の一覧で、右に並べる番号。同じリポジトリの、最後に選んでいた番号。まだ開いていなければ、見えている一覧の先頭の押せる行の番号。どちらもなければ null。
   * 最後に選んでいた番号も、見えている一覧にないか、押せない行（マージ権の設定中の、キューでない行）なら使わない。描く前の state で決める（view-work.js の rowPressable）。
   */
  function keptNow() {
    if (state.cols !== 1 || state.repoView !== 'issues' || state.repoIssue !== null) return null;
    return last?.repo === state.repoName && ctx.rowPressable(last.n) ? last.n : ctx.firstPressable();
  }
  /** 右に並べる番号 n の列で見せる PR。最後に選んでいた番号で見ていた PR。ほかの番号なら null（最後に更新した PR）。 */
  const keptPull = n => (last?.repo === state.repoName && last.n === n ? last.pull : null);
  /** 指を置いていないことにする。指を離したことが届かなかったとき（下のスイッチを押した、画面が隠れた）にも、並びを動かせるようにする。 */
  function touchesDone() {
    for (const el of lifts) for (const type of ['touchend', 'touchcancel']) el.removeEventListener(type, paneLift);
    lifts = new Set();
    touching = false;
    start = null;
  }
  document.addEventListener('visibilitychange', () => { if (document.hidden) touchesDone(); });

  /**
   * 並びのスクロールが止まった。そこにある列を選ぶ（下のスイッチを押したときと同じ）。指を置いている間は選ばない。
   * 指で払ったときは、指を置いたときの列から 1 列までの隣を引き（払っている間に列が増えたり減ったりしても、違う列を選ばない）、その列に合わせ直す。
   * コードが動かしたとき（going。下のスイッチ、戻る・進む）は、その制限をかけない。
   */
  function stopped(bar) {
    stopWait = null;
    const code = going;
    going = null;
    const from = code ? null : start;
    start = null;
    if (touching || bar !== strip() || bar.clientWidth !== aligned?.w) return;
    const w = paneStep(bar), els = paneEls(bar), was = from && paneEl(bar, from.pane);
    const at = was ? els.indexOf(was) + Math.max(-1, Math.min(1, Math.round((bar.scrollLeft - leftOf(was)) / w))) : Math.round(bar.scrollLeft / w);
    const el = els[Math.max(0, Math.min(els.length - 1, at))];
    if (!el) return;
    const to = el.dataset.pane;
    const off = Math.abs(bar.scrollLeft - leftOf(el)) >= 1;
    if (off) bar.scrollTo({ left: leftOf(el), behavior: REDUCED.matches ? 'instant' : 'smooth' });
    if (to === paneHere()) return;
    // 列が替わるときは、滑らかに合わせている途中に描き直しても、keepPane が instant で置き換えて跳ばないようにする
    if (off && !REDUCED.matches) going = { pane: to, until: performance.now() + GOING };
    aligned = { ...aligned, pane: to };
    if (state.repoIssue === null) pickKept(to, el.dataset.keptN);
    else if (to === 'list') ctx.closeIssue();
    else movePane(to);
  }
  /**
   * 一覧から、右に並べた番号の列 pane へ。kept は、押したタブか止まった列に描いた番号（data-kept-n。引き直さない）。行を押したときと同じにその番号を選び（view-rail.js の pickIssue）、見ていた PR も戻す。
   * 最初の列でなければ、続けてその列に移る（下のスイッチの、その列のタブを押したときと同じ）。フォーカスは、その列のタブに移す。
   */
  function pickKept(pane, kept) {
    const n = kept ? Number(kept) : null;
    if (!Number.isInteger(n)) return;
    const pull = keptPull(n);
    ctx.pickIssue(n);
    if (pull !== null) set({ repoPull: here({ n: pull }) });
    if (pane !== baseNow()) {
      // 選んだ番号の項目のアドレスを、描く前に合わせてから積む（戻る 1 回でその番号の最初の列に着く）
      ctx.syncAddress();
      movePane(pane);
    }
    afterNextRender(() => $(`issueTab-${pane}`)?.focus({ preventScroll: true }));
  }
  const waitStop = bar => {
    clearTimeout(stopWait);
    stopWait = setTimeout(() => stopped(bar), SLIDE);
  };

  /** 並び（#repoBody）のスクロール。幅が変わってブラウザが位置を合わせたとき（keepPane が合わせ直す）は受けない。 */
  function paneScroll(e) {
    const bar = e.currentTarget;
    if (!bar.classList.contains('rione') || bar.clientWidth !== aligned?.w) return;
    slide = { bar, until: performance.now() + SLIDE };
    if (!touching) waitStop(bar);
  }
  /** 指を離した。止まるのを待って選ぶ（指を離した要素で受ける。描き直しで外れた要素の touchend は、window に届かない）。 */
  function paneLift(e) {
    if (e.touches.length) return;
    const from = start;
    touchesDone();
    start = from;
    const bar = strip();
    if (!bar) return;
    slide = { bar, until: performance.now() + SLIDE };
    waitStop(bar);
  }
  /** 並びに指を置いた。動かしている途中なら、止まった所から払う。2 本目の指は、1 本目の指を置いたときの列を基準のままにする。 */
  function paneTouch(e) {
    const bar = e.target.closest?.('#repoBody.rione');
    if (!bar) return;
    if (!touching) start = { pane: paneEls(bar)[Math.round(bar.scrollLeft / (paneStep(bar) || 1))]?.dataset.pane ?? null };
    touching = true;
    going = null;
    clearTimeout(stopWait);
    stopWait = null;
    lifts.add(e.target);
    for (const type of ['touchend', 'touchcancel']) e.target.addEventListener(type, paneLift, { passive: true });
  }

  /**
   * 選んだ列を画面に合わせる（描いた後と、並びの大きさが変わったとき）。指を置いているか、払った後に動いている間は触らない。
   * 選んだ列がスクロールのほかで替わったら、横に動かす。同じ番号の中で替えたときと、一覧との行き来だけで、幅が変わったときと、ほかの番号に替えたときは動かさない。
   * 動かしている途中に、別の列を選んだら（戻る・進む、PR を選んだ）、その列へ向かい直す。
   */
  function keepPane(bar) {
    const w = bar.clientWidth;
    if (!w) return;
    const pane = paneHere(), repo = state.repoName, n = state.repoIssue;
    const el = paneEl(bar, pane);
    if (!el) return;
    const was = aligned;
    const moved = !was || was.pane !== pane || was.n !== n || was.repo !== repo || was.w !== w;
    aligned = { w, repo, n, pane };
    const now = performance.now();
    if (touching || (going && now < going.until && going.pane === pane)) return;
    if (!moved && slide.bar === bar && now < slide.until) return;
    const left = leftOf(el);
    if (Math.abs(bar.scrollLeft - left) < 1) return;
    const slideTo = moved && !!was && was.w === w && was.repo === repo && (was.n === n || was.n === null || n === null) && !REDUCED.matches;
    going = slideTo ? { pane, until: now + GOING } : null;
    // 指を置いたときの列は、コードが動かした後の止まり方には使わない（タップの後に動かしたときに、違う列に止めない）
    start = null;
    bar.scrollTo({ left, behavior: slideTo ? 'smooth' : 'instant' });
  }
  const sizes = new ResizeObserver(() => { const bar = strip(); if (bar) keepPane(bar); tabsAway(); });
  /**
   * 描いた後に呼ぶ（panel.js）。1 列のイシューの画面でなければ、合わせた形と残す番号を忘れる。幅を広げて列を並べる形にしたら、並びを左端から見せる（1 列で動かした位置を持ち越さない）。
   * 選んでいる番号と見ている PR を、一覧に戻った後に残す番号として覚える。
   */
  function paneAfter() {
    tabsAway();
    const bar = state.repoView === 'issues' ? strip() : null;
    if (bar !== observed) {
      if (observed && !bar && observed.isConnected) observed.scrollTo({ left: 0, behavior: 'instant' });
      sizes.disconnect();
      observed = bar;
      if (bar) sizes.observe(bar);
    }
    if (!bar) { aligned = going = last = null; return; }
    if (state.repoIssue !== null) last = { repo: state.repoName, n: state.repoIssue, pull: mine(state.repoPull) ? state.repoPull.n : null };
    else if (last && last.repo !== state.repoName) last = null;
    keepPane(bar);
  }

  return { issuePane, issueStrip, issueTabs, tabsAway, paneMenu, twoColumns, pullPickClick, issueTabClick, paneStacked, paneEntry, paneScroll, paneTouch, paneAfter };
}
