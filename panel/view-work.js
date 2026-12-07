// コンソールの、issue と PR、タブ、記録のタグの絞り込みの描画。panel/panel.js から分けた。
// 文脈（ctx）を受けて関数を返す。ほかのモジュールの関数（流れ、操作）は、使うときに ctx から読む。
import { html, nothing } from 'lit-html';
import { keyed } from 'lit-html/directives/keyed.js';
import { repeat } from 'lit-html/directives/repeat.js';
import { unsafeHTML } from 'lit-html/directives/unsafe-html.js';
import { arr, closedList, externalOf, holderAt, issuePeople, laterOf, mergeHolders, ownerOf, positionOf } from './apply.js';
import { $, MAIN_TAGS, TAGS, VIEWS, ago, baseTag, byId, cssZoom, eventUrl, facesOf, feedHas, issueShown, membersOf, otherRepoName, personaName, scopedTo, set, shown, state } from './common.js';
import { bodyClick, bodyHtml, expiringMedia, mediaBroken, mediaFailed } from './issue-body.js';
import { ASK_SVG, CHECK_SVG, CHEVRON_SVG, ENTER_SVG, EXT_SVG, FUNNEL_SVG, ISSUE_SVG, KEY_SVG, MERGED_SVG, PLAY_SVG, PR_CLOSED_SVG, PR_SVG, QUESTION_SVG, QUEUE_SVG, TALK_SVG, WORKING_SVG, tagSvg } from './icons.js';

export function createViewWork(ctx) {
  /* ---------- 描画: issue と PR ---------- */
  const newer = (a, b) => (b.updated_at ?? 0) - (a.updated_at ?? 0);
  /** フッターのタブに出す数。issue と PR を合わせる。den がまだ GitHub に問い合わせていなければ出さない。 */
  const workAsked = () => !!state.work && (state.work.issues_at != null || state.work.pulls_at != null);
  const workCount = () => workAsked() ? arr(state.work.issues).length + arr(state.work.pulls).length : null;

  /**
   * 1 行。行を押すと、その issue（か PR）をイシューの詳細に出す（panel.js の openIssue）。GitHub の URL があれば、右端の ↗ だけを GitHub へのリンクにし、新しいタブで開く。
   * kind は issue・pr・merged（マージ済み）・closed（マージせずに閉じた）。pos を渡すと（作業中の行）、頭のアイコンの代わりに並びの順番を出す。
   * イシューの詳細を出しているときは、出している issue の行にマーク（.sel）を付ける。
   */
  const ROW_SVG = { issue: ISSUE_SVG, pr: PR_SVG, merged: MERGED_SVG, closed: PR_CLOSED_SVG };
  function workRow(kind, item, meta, pos) {
    const url = eventUrl(item);
    const lead = pos ? html`<span class="wic wpos"><span>${pos}</span></span>` : html`<span class="wic ${kind}">${ROW_SVG[kind]}</span>`;
    // 作業中に入った PR の行（並びの順番を出す PR の行）は、番号のすぐ後ろに「PR」のバッジを置く（PR のアイコンの代わり）
    const pill = pos && kind === 'pr' ? html`<span class="wpr">PR</span>` : '';
    const inner = html`${lead}<span class="wbody"><span class="wt"><span class="wn">${`#${item.number}`}</span>${pill}${` ${item.title}`}</span><span class="wm">${meta}</span></span>`;
    const cls = kind === 'merged' || kind === 'closed' ? `pr done ${kind}` : kind;
    const sel = issueShown() && rowsPicked() === item.number;
    return html`<div class="wrow ${cls}${sel ? ' sel' : ''}"><button type="button" class="wopen" data-issue="${item.number}" aria-current=${sel ? 'true' : nothing}>${inner}</button>${url
      ? html`<a class="ext" href="${url}" target="_blank" rel="noopener" aria-label="${`#${item.number} を GitHub で開く`}">${EXT_SVG}</a>` : ''}</div>`;
  }

  /*
   * イシューの詳細に出す issue か PR。人が選んだもの（state.issuePick）が今の一覧（issue、PR、閉じた PR）にあればそれ。
   * 一覧になければ、その番号の issue とみなして出す（outsideOf。ホームのタイムラインの番号から、閉じた古い issue を開いたときなど。#662）。
   * 選んでいなければ、表示中の人格の作業中の先頭の issue、それもなければ「イシュー」の先頭の issue。どれもなければ null（「行を押すと、ここに出します」）。
   */
  function issueOf() {
    const { work } = state;
    if (!work) return null;
    const n = state.issuePick;
    if (n !== null) {
      const hit = [...arr(work.issues), ...arr(work.pulls), ...closedList(state).items].find(x => x && x.number === n);
      return hit || outsideOf(work, n);
    }
    const g = workGroups();
    // 何も選んでいなければ issue を出す（作業中の PR は選ばない）
    return g.mine.find(i => !g.pulled.has(i)) || g.now[0] || null;
  }
  /**
   * 一覧にない issue の項目。タイトルや状態は本文（get_issue）を読んでから出す。同じ一覧と番号なら同じ項目を返す（本文の読みを描くたびに始めない）。
   * GitHub の URL は一覧のリポジトリ（repo_full）から作る。
   */
  let outside = null;
  function outsideOf(work, n) {
    if (outside && outside.repo === work.repo && outside.number === n) return outside;
    const full = typeof work.repo_full === 'string' && work.repo_full ? work.repo_full : null;
    outside = { number: n, title: null, url: full ? `https://github.com/${full}/issues/${n}` : null, updated_at: null, outside: true, repo: work.repo };
    return outside;
  }
  /** マークを付ける行の番号。描き直しごとに 1 回だけ引く（行ごとに引かない）。 */
  let pickedSeen = null, pickedMade = null;
  function rowsPicked() {
    const key = [state.work, state.issuePick, state.closedHeld, state.work ? workGroups() : null];
    if (!pickedSeen || key.some((v, k) => v !== pickedSeen[k])) {
      pickedSeen = key;
      const it = issueOf();
      pickedMade = it ? it.number : null;
    }
    return pickedMade;
  }

  /* ---------- イシューの詳細の本文 ----------
     issue の本文は、出すときに den の get_issue で読み、リポジトリと番号ごとに持つ（PR は読まない。PR の行は findings.js のレビューの指摘を出す）。
     一覧の updated_at が読んだときから変わったら読み直す（読み直す間と、読み直せなかったときは、前に読めた本文を出したまま）。
     読めなかったら、BODY_RETRY ミリ秒たったところで 1 回描き直し、そこで読み直す。読み終えたら state.issueRead を進めて描き直す。
     den へのインターフェース（ctx.port）がまだなければ呼ばない（次の描き直しで読む）。
     読みは BODY_TIMEOUT ミリ秒であきらめる（den は GitHub を 10 秒であきらめる）。読みごとに番号（token）を振り、項目の番号と合わない結果は捨てる
     （外した項目を読み直したとき、遅れて返った前の読みが新しい本文を上書きしないように）。
     持つ本文は、一覧（state.work）が変わるたびに、今の一覧にない issue の分を外す。件数も BODY_KEEP 件までにし、使った順に後ろへ回して古いものから外す
     （出している issue の分は外さない）。
     本文は GitHub が描いた HTML（body_html）で、非公開のリポジトリの添付画像の URL は読んでから 5 分で使えなくなる。
     そこで、読んでから BODY_FRESH ミリ秒を過ぎた本文は、出し直すとき（今出していない本文を出すとき）に読み直す。
     出している本文の画像（と動画）が読み込めなかったときも、本文が BODY_FRESH ミリ秒より古ければ 1 回だけ読み直し（expired）、それでも読み込めなければ字に戻す。
     期限のある添付（expiringMedia）のない本文（空の本文も、絵文字の画像だけの本文も）は、BODY_FRESH ミリ秒を過ぎても読み直さない。 */
  const BODY_RETRY = 30_000;
  const BODY_TIMEOUT = 15_000;
  const BODY_KEEP = 100;
  const BODY_FRESH = 4 * 60_000;
  let prunedFor = null;
  let tokens = 0;
  let gens = 0;
  /** 項目を入れて、並びの後ろ（新しい側）へ回す（Map の set は、あるキーの位置を動かさない）。 */
  function put(key, value) {
    bodies.delete(key);
    bodies.set(key, value);
  }
  /** extra は一覧にない issue（outsideOf）を出しているときの、その鍵（一覧が変わっても外さない）。 */
  function prune(work, shown, extra = null) {
    if (work !== prunedFor) {
      prunedFor = work;
      const live = new Set(arr(work.issues).map(i => `${work.repo}#${i.number}`));
      if (extra) live.add(extra);
      for (const key of bodies.keys()) if (!live.has(key)) bodies.delete(key);
    }
    // 古く使ったものから外す（Map は入れた順に並ぶ）。出している issue の分は残す
    for (const key of bodies.keys()) {
      if (bodies.size <= BODY_KEEP) break;
      if (key !== shown) bodies.delete(key);
    }
  }
  /** ms ミリ秒たったら 1 回描き直す（描き直しで読み直す）。 */
  const redrawLater = ms => setTimeout(() => set({ issueRead: state.issueRead + 1 }), ms + 100);
  /**
   * `<repo>#<番号>` → { status: 'loading' | 'ok' | 'failed', seen（今の本文を読んだときの一覧の updated_at）, busy（読んでいる最中か）,
   * token（今の読みの番号）, startedAt（今の読みを始めた時刻）, failedAt（最後に読めなかった時刻。読めていれば null）, issue（get_issue の結果）, html（整えた本文の HTML）,
   * gen（内容の世代。替わったら本文の要素を作り直す）, media（本文に期限のある添付の画像か動画があるか）, readAt（今の本文を読み始めた時刻）, expired（画像が読み込めず、読み直すところ）,
   * retried（画像のために読み直したが、まだ読めていない。この間に読み込めない画像は、読み直さずに字に戻す） }
   */
  const bodies = new Map();
  const LOADING = { status: 'loading', issue: null, html: null };
  /** 今出している本文の要素（なければ null）。描き直しの前に見るので、前に描いた本文。 */
  const shownBody = () => document.querySelector('#issueScroll > .ibody.md');
  function bodyOf(it) {
    const { work } = state;
    if (!work || typeof work.repo !== 'string' || !(arr(work.issues).includes(it) || it === outside)) return null;
    const key = `${work.repo}#${it.number}`;
    prune(work, key, it === outside ? key : null);
    const seen = it.updated_at ?? null;
    const had = bodies.get(key);
    const now = Date.now();
    // 読めなかった後は、一覧が変わっていても BODY_RETRY ミリ秒は読み直さない（描くたびに呼ばない）。時間切れを過ぎた読みは、終わったものとして読み直す
    const busy = had?.busy && now - had.startedAt <= BODY_TIMEOUT;
    // 読んでから BODY_FRESH ミリ秒を過ぎた本文は、出し直すときに読み直す（出し続けている間は読み直さない。読み込んだ画像はそのまま出る）
    // 期限のある添付のない本文は、期限で読み直さない
    const old = had?.status === 'ok' && (had.expired || (had.media && now - had.readAt > BODY_FRESH && shownBody()?.dataset.key !== key));
    const stale = !had || (!busy && (had.busy || (had.failedAt != null ? now - had.failedAt > BODY_RETRY : had.seen !== seen || old)));
    if (!stale) {
      // 使ったので後ろへ回す（上限で外す順を、使った順にする）
      if ([...bodies.keys()].at(-1) !== key) put(key, had);
      return had;
    }
    if (!ctx.port) return had ?? LOADING;
    const kept = had?.status === 'ok' ? had : null;
    const token = ++tokens;
    // 読めなかった後に読み直す間は、「本文を読めませんでした。」のままにする（「読んでいます」と替わりばんこにしない）
    const entry = kept || had?.status === 'failed' ? { ...had, busy: true, token, startedAt: now } : { ...LOADING, seen: null, failedAt: null, busy: true, token, startedAt: now };
    put(key, entry);
    (async () => {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), BODY_TIMEOUT);
      let next;
      try {
        const { payload } = await ctx.port.call('get_issue', { repo: work.repo, issue: it.number }, { signal: controller.signal });
        if (!payload || typeof payload !== 'object') throw new Error('get_issue の答えがありません');
        // 相対のリンクは issue の URL（get_issue になければ一覧のもの）を起点に解く
        const base = (typeof payload.url === 'string' && payload.url) || (typeof it.url === 'string' && it.url) || null;
        const html = bodyHtml(payload.body_html, base);
        // 内容を作り直すのは、HTML が変わったときと、画像のために読み直したとき（同じ HTML でも、読み込めなかった画像を読み込み直す）だけ。
        // 一覧の updated_at が変わっただけで HTML が同じなら、出している内容（読み込んだ画像）をそのまま使う
        const cur = bodies.get(key);
        const forImages = cur?.token === token && (cur.expired || cur.retried);
        const gen = kept && kept.html === html && !forImages ? kept.gen : ++gens;
        next = { status: 'ok', seen, busy: false, token, failedAt: null, issue: payload, html, gen, media: expiringMedia(html), readAt: now, expired: false, retried: false };
      } catch {
        // 前に読めた本文があれば、それを出したままにする。seen は進めず、失敗の時刻で読み直しを待つ。
        // 画像のために読み直していたら（読んでいる間に画像が読み込めず、フラグが付いたときも）、読み込めていない画像と動画を字に戻し、フラグを持ち越す（次に読み込めなくても読み直さない）
        const cur = bodies.get(key);
        const retried = cur?.token === token && !!(cur.retried || cur.expired);
        next = kept ? { ...kept, busy: false, token, failedAt: Date.now(), expired: false, retried } : { status: 'failed', seen: null, busy: false, token, failedAt: Date.now(), issue: null, html: null };
        redrawLater(BODY_RETRY);
        if (retried) {
          const el = shownBody();
          if (el?.dataset.key === key) for (const m of el.querySelectorAll('img, video')) if (mediaBroken(m)) mediaFailed(m);
        }
      } finally {
        clearTimeout(timer);
      }
      // 項目が外されたか、新しい読みが始まっていれば、この結果は捨てる
      if (bodies.get(key)?.token !== token) return;
      bodies.set(key, next);
      set({ issueRead: state.issueRead + 1 });
    })();
    return entry;
  }

  const STATE_WORD = { open: '開いている', closed: '閉じた', merged: 'マージ済み' };
  /**
   * 見出しの 2 行目。作者・更新の時刻・状態。更新の時刻と状態は、読んだ本文（got）と一覧（it）の、更新の新しいほうの値を使う
   * （読み直しに失敗して前の本文を出しているときも、一覧が新しければ一覧の値）。作者は読んだ本文にあればそれ。
   */
  function issueMeta(it, got) {
    const fresh = got && typeof got.updated_at === 'number' && got.updated_at >= (it.updated_at ?? 0) ? got : it;
    const by = (got && got.author != null ? got.author : it.author) ?? it.colleague?.login;
    const at = fresh.updated_at ?? it.updated_at;
    const word = STATE_WORD[fresh.state ?? it.state];
    return [typeof by === 'string' && by ? by : '', typeof at === 'number' ? ago(at) : '', word ?? ''].filter(Boolean).join(' · ');
  }

  /**
   * 本文の中の画像か動画が読み込めなかったとき（error は泡立たないので、本文の要素で捕まえる）。
   * 本文が BODY_FRESH ミリ秒より古く、まだ画像のために読み直していなければ、字に戻さずに読み直す（URL の期限が切れただけなら、読み直した本文で出る）。
   * 読み直している最中は、そのまま待つ。読み直せないとき（den へのインターフェースがない、読めなかった直後で BODY_RETRY ミリ秒は読み直さない）は待たない。
   * それ以外は「画像: <説明>」（動画は「動画: <説明>」）の字に戻す。
   */
  const mediaError = {
    capture: true,
    handleEvent(e) {
      const m = e.target;
      if (!(m instanceof HTMLImageElement || m instanceof HTMLVideoElement)) return;
      const key = e.currentTarget.dataset.key;
      const had = bodies.get(key);
      const can = !!ctx.port && !!had && (had.busy || had.failedAt == null);
      // 期限のある添付のない本文は読み直さない（読み直しても同じ URL なので、すぐ字に戻す）
      if (can && had.status === 'ok' && had.media && (had.expired || (!had.retried && Date.now() - had.readAt > BODY_FRESH))) {
        if (!had.expired) {
          bodies.set(key, { ...had, expired: true, retried: true });
          set({ issueRead: state.issueRead + 1 });
        }
        return;
      }
      mediaFailed(m);
    },
  };

  /** 本文の段。読み中、読めない（GitHub へのリンクは見出しのものだけ）、本文なし、本文（GitHub が描いた HTML を整えたもの）。 */
  function issueBody(b, key) {
    if (!b) return nothing;
    if (b.status === 'loading') return html`<div class="ibody iload" role="status"><span class="zspin" aria-hidden="true"></span>本文を読んでいます</div>`;
    if (b.status === 'failed') return html`<div class="ibody ifail" role="status"><p>本文を読めませんでした。</p></div>`;
    if (!b.html) return html`<div class="ibody"><p class="none">本文はありません</p></div>`;
    // 内容は世代（gen）が替わったときだけ作り直す（bodyOf）
    return html`<div class="ibody md" data-key="${key}" @error=${mediaError} @click=${bodyClick}>${keyed(b.gen, unsafeHTML(b.html))}</div>`;
  }

  /**
   * イシューの詳細のペイン。PR は見出しとレビューの指摘（findings.js）。
   * issue は、見出し（番号とタイトル、作者・更新の時刻・状態、GitHub で開くリンク）と、その下に本文（GitHub が描いた HTML）。
   * 本文を読めなければ、その旨だけ（GitHub で開くリンクは見出しのもの）。何も出せなければ「行を押すと、ここに出します」。
   * where は出す所。'col' は並べた列、'tab' は 1 列のペイン（下のタブのバーの分の余白を取る）、'side' は右からのドロワーの中。
   */
  function issueColumn(where = 'col') {
    const it = issueOf();
    const url = it ? eventUrl(it) : null;
    // PR なら、見出しと回ごとのレビューの指摘（findings.js の pullDetail）。issue なら、見出しと本文
    const pull = it && state.work && (arr(state.work.pulls).includes(it) || closedList(state).items.includes(it));
    const b = it && !pull ? bodyOf(it) : null;
    const meta = it && !pull ? issueMeta(it, b?.issue) : '';
    // 一覧にない issue（outsideOf）のタイトルは、読んだ本文のもの。読むまでは番号だけ
    const title = it && (it.title ?? (b && b.issue && typeof b.issue.title === 'string' ? b.issue.title : null));
    const body = pull ? ctx.pullDetail(it, EXT_SVG) : it
      ? html`<div class="ihd"><h2 class="ittl"><span class="wn">${`#${it.number}`}</span>${title ? ` ${title}` : ''}</h2>${meta ? html`<p class="imeta">${meta}</p>` : ''}${url ? html`<a class="ilink" href="${url}" target="_blank" rel="noopener">GitHub で開く ${EXT_SVG}</a>` : ''}</div>${issueBody(b, `${state.work.repo}#${it.number}`)}`
      : html`<p class="none iempty">${state.work ? '行を押すと、ここに出します' : '読み込み中…'}</p>`;
    // 出す issue が替わったら、スクロールする要素を作り直して一番上から見せる（前の issue を読んだ位置を残さない）
    const inner = keyed(it ? `${state.work?.repo}#${it.number}` : '', html`<div class="iscroll" id="issueScroll">${body}</div>`);
    if (where === 'tab') return html`<section class="icol itab" id="tabpanel" role="tabpanel" aria-labelledby="tab-issues">${inner}</section>`;
    if (where === 'side') return html`<section class="icol" aria-label="イシューの詳細">${inner}</section>`;
    return html`<section class="wc icol" aria-label="イシューの詳細">${inner}</section>`;
  }

  /** 閉じた PR の行。ブランチ、閉じ方（マージ・閉じた）、閉じてからの時間。 */
  function closedRow(pr) {
    const merged = pr.state === 'merged';
    const when = [merged ? 'マージ' : '閉じた', pr.closed_at ? ago(pr.closed_at) : ''].filter(Boolean).join(' · ');
    return html`<li data-k="${`c${pr.number}`}">${workRow(merged ? 'merged' : 'closed', pr, html`${pr.branch ? html`<span class="wbr">${pr.branch}</span>` : ''}<span>${pr.branch ? `· ${when}` : when}</span>${baseTag(pr)}${ctx.findingsBadge(pr)}`)}</li>`;
  }

  /** 閉じた PR の先（古い側）にまだあるか。あれば一覧の一番上に「前を読み込んでいます」のマークを出す。 */
  const workOlder = () => !!state.work && closedList(state).more;
  const olderMark = () => html`<div class="wolder" role="status"><span class="zspin" aria-hidden="true"></span>前を読み込んでいます</div>`;

  /* ---------- 人格のバッジと、行を左へずらして出すボタン ----------
     マージ権の持ち主（h）は apply.js の mergeHolders で、描き直しごとに 1 回だけ引く。 */
  /** meta 行の頭の、issue に関わっている人格ごとのバッジ。「<名前> 旗 🔑」（対応中の塗りの旗とマージ権の鍵。両方あれば並べる）。マージ権があれば --accent の地。 */
  function personBadges(i, h, p) {
    return issuePeople(h, i.working, p, byId).map(({ persona, name: plain, working, merge }) => {
      // 人格の一覧で引けない人格（一覧より先に宣言が届いたときなど）は、working の名前で出す
      const { name, said } = persona ? personaName(persona) : { name: plain, said: plain };
      const has = [working ? '対応中' : '', merge ? 'マージ権' : ''].filter(Boolean).join('、');
      return html`<span class="wwho${merge ? ' merge' : ''}" role="img" aria-label="${`${said}: ${has}`}"><span class="wwn" aria-hidden="true">${name}</span>${working ? WORKING_SVG : ''}${merge ? KEY_SVG : ''}</span>`;
    });
  }

  /** 引き継ぐ相手の読み上げ名。2 人までは名前を並べ、3 人以上は「<1 人目>、<2 人目> ほか n 人」。 */
  function othersSaid(others) {
    const names = others.map(q => personaName(q).said);
    return names.length > 2 ? `${names.slice(0, 2).join('、')} ほか ${names.length - 2} 人` : names.join('、');
  }

  /** ずらして出すボタンの内容。誰も持っていなければ付ける、この人格が持っていれば外す、ほかの担当が持っていれば引き継ぐ（持っている全員から外す）。 */
  function swipeKind(h, n) {
    if (h.mine) return { kind: 'remove', label: '外す', said: `#${n} をマージ権から外す` };
    if (h.others.length) return { kind: 'take', label: '引き継ぐ', said: `#${n} のマージ権を ${othersSaid(h.others)} から引き継ぐ` };
    return { kind: 'add', label: 'マージ権', said: `#${n} をマージ権に入れる` };
  }

  /** 「要検討」「外から」のバッジ。meta 行の頭（人格のバッジの前）に置く。 */
  const laterBadge = html`<span class="wkey wlater">${ASK_SVG}要検討</span>`;
  const extBadge = html`<span class="wkey wext">${ENTER_SVG}外から</span>`;

  /** 画像が読み込めなければ隠し、下の頭文字を見せる。読み込めたら（URL が変わって読み直したときも）出す。 */
  const avatarFailed = e => { e.currentTarget.hidden = true; };
  const avatarLoaded = e => { e.currentTarget.hidden = false; };

  /**
   * 同僚（den を動かしている GitHub のアカウント以外の人）が立てた issue の作者。丸いプロフィール画像と、アカウント名。
   * 画像の下に名前の頭文字を置き、画像が読み込めないとき（URL がない、読み込みに失敗した）はそれを見せる。
   */
  function colleagueBadge(c) {
    const login = typeof c?.login === 'string' ? c.login : '';
    if (!login) return '';
    const url = typeof c.avatar_url === 'string' && c.avatar_url.startsWith('https://avatars.githubusercontent.com/') ? c.avatar_url : '';
    return html`<span class="wauth" role="img" aria-label="${`${login} が作成`}"><span class="wav" aria-hidden="true">${[...login][0].toUpperCase()}${url
      ? html`<img src="${url}" alt="" referrerpolicy="no-referrer" decoding="async" @error=${avatarFailed} @load=${avatarLoaded}>`
      : ''}</span><span class="wan" aria-hidden="true">${login}</span></span>`;
  }

  /**
   * issue を立てた・PR を出した人格のバッジ（list_work の issue と PR の created_by）。同じリポジトリのメインが立てた・出したものには出さない。
   * 名前は人格のバッジと同じ書き方。同じリポジトリの担当は「🦊 / デザイン」、ほかのリポジトリはメインの絵文字と「dotfiles」「dotfiles/担当名」。
   * 人格の一覧で引けない人格は created_by の name を名前にし、絵文字は出さない。読み上げ名は「<名前> が作成」。
   */
  function creatorBadge(c) {
    const id = typeof c?.id === 'string' ? c.id : '';
    if (!id) return '';
    const q = byId(id);
    // 同じリポジトリかは、表示中の人格のリポジトリと比べる（切り替えの途中で前の人格の work を見ないように）。表示中の人格がいないコンソールだけ work の repo
    const me = scopedTo && shown(scopedTo);
    const repo = me ? me.repo : state.work?.repo;
    let name, said;
    if (!q) {
      // den は一覧にいない人格の name を null で返す。そのときは id の「--」を「/」にして名前にする
      said = typeof c.name === 'string' && c.name ? c.name : id.replace('--', '/');
      name = said;
    } else if (q.repo === repo) {
      if (!q.role) return '';
      ({ name, said } = personaName(q));
    } else {
      ({ name, said } = otherRepoName(q));
    }
    return html`<span class="wmade" role="img" aria-label="${`${said} が作成`}"><span class="wmn" aria-hidden="true">${name}</span></span>`;
  }

  /**
   * issue の行。group は issue のまとまり（queue: 作業中、now: イシュー、later: 要検討、ext: 外から）。pos は作業中の並びの順番。
   * 「要検討」と「外から」の行には、人格のバッジのマージ権のマークを出さない（h を渡さない）。
   * 「外から」の行の meta は、バッジの後に立てた人（GitHub のアカウント）と時間を並べる。
   */
  function issueRow(i, h, group, p, pos) {
    if (workGroups().pulled.has(i)) return queuedPullRow(i, h, p, pos);
    const when = i.updated_at ? ago(i.updated_at) : '';
    const labels = arr(i.labels).map(l => html`<span class="wlabel">${l}</span>`);
    const people = personBadges(i, group === 'now' || group === 'queue' ? h : null, p);
    if (group === 'ext') {
      const by = typeof i.author === 'string' && i.author ? i.author : typeof i.colleague?.login === 'string' ? i.colleague.login : '';
      const text = [by, when].filter(Boolean).join(' · ');
      return workRow('issue', i, html`${extBadge}${people}${text ? html`<span>${text}</span>` : ''}${labels}`);
    }
    const who = arr(i.assignees).join(', ');
    const text = [who, when].filter(Boolean).join(' · ');
    // 立てた人格のバッジは「イシュー」と「要検討」の行だけ。人格のバッジの後、作者・担当者・時間の前に置き、後ろに「·」は入れない
    const made = group === 'now' || group === 'later' ? creatorBadge(i.created_by) : '';
    // 同僚の作者は、人格のバッジ（と立てた人格のバッジ）の後、担当者と時間の前。「作者 · 担当者 · 時間」と並べる
    const author = colleagueBadge(i.colleague);
    const rest = author && text ? `· ${text}` : text;
    return workRow('issue', i, html`${group === 'later' ? laterBadge : ''}${people}${made}${author}${rest ? html`<span>${rest}</span>` : ''}${labels}`, pos);
  }

  /**
   * den が「進める」（advance_issue）を受けられるか。連絡係を持たない den（list_personas の daemon.liaison が null）は受けられない。
   * 一覧がまだ届いていない（daemon がない）か、daemon.liaison を返さない den なら、受けられるものとする。
   */
  const canAdvance = () => !(state.daemon && state.daemon.liaison === null);

  /** マージ権を付ける相手。作業中の行は受け持ちの人格（一覧で引けなければ null）、ほかは表示中の人格。 */
  function mergeTarget(p, i) {
    const o = ownerOf(state, i);
    if (!o) return p;
    return o.id === p.id ? p : byId(o.id) || null;
  }

  /**
   * issue の行を、左へずらすと右にボタンが出る形で包む。ボタンは行の後ろに置き、行（.wslide）をずらして見せる。
   * ボタンはまとまりで変わる。作業中: マージ権だけ（付ける相手は受け持ちの人格）。イシュー: 右から「進める」と「要検討」。要検討: 「検討」だけ。外から: 「受け入れ」だけ。
   * ボタンが 1 つの行は .one（ずらす幅が半分）。受け持ちの人格を一覧で引けない作業中の行は、ずらさない。
   * 開いている行は state.swipeOpen の番号。ずらしている途中の位置は、受け手（swipeMove）が行の style に直に書く。
   */
  function swipeRow(p, i, holders, group, pos) {
    const n = i.number;
    const h = holderAt(holders, n);
    const sbusy = state.laterBusy !== null ? 'true' : nothing;
    const lbusy = state.laterBusy === n ? 'true' : nothing;
    let buttons;
    // イシューの行のボタンが「要検討」と「進める」の 2 つか。den が「進める」を受けられなければ「要検討」だけ
    const two = group === 'now' && canAdvance();
    if (group === 'queue') {
      const q = mergeTarget(p, i);
      if (!q) return issueRow(i, h, group, p, pos);
      const qh = q === p ? h : holderAt(mergeHolders(state.merges, membersOf(p.repo), q), n);
      const k = swipeKind(qh, n);
      buttons = html`<button type="button" class="wswb ${k.kind}" id="msw-${n}" data-swipe-act="${n}" aria-label="${k.said}" aria-disabled=${ctx.swipeLocked(q, qh) ? 'true' : nothing} aria-busy=${state.swipeBusy === n ? 'true' : nothing}>${KEY_SVG}<span>${k.label}</span></button>`;
    } else if (group === 'ext') {
      buttons = html`<button type="button" class="wswb accept" id="asw-${n}" data-accept-act="${n}" aria-label="${`#${n} を受け入れる`}" aria-disabled=${sbusy} aria-busy=${lbusy}>${CHECK_SVG}<span>受け入れ</span></button>`;
    } else if (group === 'later') {
      buttons = html`<button type="button" class="wswb review" id="rsw-${n}" data-review-act="${n}" aria-label="${`#${n} の検討を頼む`}" aria-disabled=${sbusy} aria-busy=${lbusy}>${TALK_SVG}<span>検討</span></button>`;
    } else {
      buttons = html`<button type="button" class="wswb${two ? ' wlat' : ''} later" id="lsw-${n}" data-later-act="${n}" aria-label="${`#${n} を要検討にする`}" aria-disabled=${sbusy} aria-busy=${lbusy}>${ASK_SVG}<span>要検討</span></button>
      ${two ? html`<button type="button" class="wswb advance" id="vsw-${n}" data-advance-act="${n}" aria-label="${`#${n} をキューに入れる`}" aria-disabled=${sbusy} aria-busy=${lbusy}>${PLAY_SVG}<span>進める</span></button>` : nothing}`;
    }
    return html`<div class="wsw${two ? '' : ' one'}${state.swipeOpen === n ? ' open' : ''}" data-swipe="${n}">
      ${buttons}
      <div class="wslide">${issueRow(i, h, group, p, pos)}</div></div>`;
  }

  /**
   * 作業中に入った PR の行（#723）。頭は並びの順番。2 行目は、issue の行と同じ人格のバッジ（対応中なら塗りの旗、マージ権があれば塗りと 🔑）、出した人格のバッジ、ブランチ、時間、指摘のバッジ。
   * h はマージ権の持ち主（holderAt。表示中の人格がいなければ null）、p は表示中の人格。
   */
  function queuedPullRow(pr, h, p, pos) {
    const when = pr.updated_at ? ago(pr.updated_at) : '';
    const text = pr.branch && when ? `· ${when}` : when;
    return workRow('pr', pr, html`${personBadges(pr, h, p)}${creatorBadge(pr.created_by)}${pr.branch ? html`<span class="wbr">${pr.branch}</span>` : ''}${text ? html`<span>${text}</span>` : ''}${baseTag(pr)}${ctx.findingsBadge(pr)}`, pos);
  }

  function pullRow(pr) {
    const when = pr.updated_at ? html`<span>${`· ${ago(pr.updated_at)}`}</span>` : '';
    // 出した人格のバッジはブランチの前（#1028）。マージ先がデフォルトブランチ以外なら「→ <ブランチ名>」のバッジ（#734）、指摘のある PR には「指摘 n」のバッジ（findings.js）
    return html`<li data-k="${`p${pr.number}`}">${workRow('pr', pr, html`${creatorBadge(pr.created_by)}${pr.branch ? html`<span class="wbr">${pr.branch}</span>` : ''}${when}${baseTag(pr)}${ctx.findingsBadge(pr)}`)}</li>`;
  }

  /**
   * イシューのタブの本文。まとまりは sortWork で分け、PR はそれが閉じる issue の下に字下げして並べる。
   * 上から、ほかの人格の作業中（人格ごとに見出し「<絵文字> <名前> <件数>」）、見出し「イシュー（n）」の下にイシュー、
   * 見出し「要検討（n）」の下に要検討、見出し「外から（n）」の下に外から、見出し「イシューなし PR（n）」の下にどの issue も閉じない PR。
   * 「要検討」「外から」「イシューなし PR」の見出しは、押すと下の行ごとたためる。表示中の人格の作業中は、一覧の外の固定の枠に出す（mineBlock）。
   * その上に、閉じた PR を閉じた時刻の古い順（新しいものが下）に並べる。まだ古い側にあれば、一番上に「前を読み込んでいます」のマークを出す。
   * 行は番号の付いた data-k（閉じた PR は c、issue は i、どの issue も閉じない PR は p、見出しは q:<人格の id>・now・later・ext・loose）を持ち、読み足したときの位置の合わせに使う（flow.js の workBefore）。
   */
  function workBlock() {
    const { work, workError } = state;
    if (!work) {
      if (!workError) return html`<p class="none">読み込み中…</p>`;
      return html`<p class="none">${`読み込めませんでした。${workError.message || ''}`}</p>`;
    }
    const issues = arr(work.issues).slice().sort(newer);
    const pulls = arr(work.pulls).slice().sort(newer);
    // 閉じた PR はログと同じく新しいものを下にして、今の一覧の上に並べる
    const closed = closedList(state).items.slice().reverse();
    const older = workOlder() ? olderMark() : '';
    const closedRows = repeat(closed, pr => pr.number, closedRow);
    if (!issues.length && !pulls.length) {
      if (!workAsked()) return html`<p class="none">den がまだ GitHub から取得していません。しばらくしてから見てください。</p>`;
      const none = html`<p class="none">open な issue と PR はありません</p>`;
      return closed.length ? html`${older}<ul class="work">${closedRows}</ul>${none}` : none;
    }
    const g = workGroups();
    // 行は番号に結び付ける（repeat）。並びが変わっても、ずらした行とボタンが別の issue を指さない。
    // 「要検討」へ移る・戻る行も、同じ repeat の中で動かす（行を作り直さず、フォーカスを保つ）
    // 見出しはまとまりに行があれば出す。件数は issue の数（「イシューなし PR」は PR の数）
    const head = (k, text, list) => list.length ? [{ k, v: () => html`<li class="whead" data-k="${k}">${`${text}（${list.length}）`}</li>` }] : [];
    // たためる見出し。行全体がボタンで、押すと下の行ごとたたむ・開く（state.workFolds。リポジトリごとに端末に覚える）。たたんでも件数は出す
    // 選んだ issue・PR（state.issuePick）がたたんだまとまりにあれば、そのまとまりを開いて出し、覚えている開け閉めも開いた形にする（pickUnfold）
    const opened = pickUnfold(g);
    const fold = (k, text, list, rows) => {
      if (!list.length) return [];
      const folded = !!state.workFolds[k] && k !== opened;
      return [
        { k, v: () => html`<li class="whead wfold${folded ? ' folded' : ''}" data-k="${k}"><button type="button" class="wfoldb" data-work-fold="${k}" aria-expanded="${!folded}"><span class="wfchev">${CHEVRON_SVG}</span><span class="wfht">${`${text}（${list.length}）`}</span></button></li>` },
        ...(folded ? [] : rows),
      ];
    };
    const rows = [
      ...g.queues.flatMap(({ id, name, items }) => [
        { k: `q:${id}`, v: () => html`<li class="whead wqhead" data-k="${`q:${id}`}"><span class="wqn">${name}</span><span class="wqc">${items.length}</span></li>` },
        ...items.map((i, j) => ({ k: `${g.pulled.has(i) ? 'p' : 'i'}${i.number}`, v: () => issueItem(g, i, 'queue', j + 1) })),
      ]),
      ...head('now', 'イシュー', g.now),
      ...g.now.map(i => ({ k: `i${i.number}`, v: () => issueItem(g, i, 'now') })),
      ...fold('later', '要検討', g.waiting, g.waiting.map(i => ({ k: `i${i.number}`, v: () => issueItem(g, i, 'later') }))),
      ...fold('ext', '外から', g.outside, g.outside.map(i => ({ k: `i${i.number}`, v: () => issueItem(g, i, 'ext') }))),
      ...fold('loose', 'イシューなし PR', g.loose, g.loose.map(pr => ({ k: `p${pr.number}`, v: () => pullRow(pr) }))),
    ];
    return html`${older}<ul class="work">${closedRows}${repeat(rows, r => r.k, r => r.v())}</ul>`;
  }

  /**
   * 選んだ issue・PR（state.issuePick）を含む、たたんだまとまり（later・ext・loose）。あれば覚えている開け閉めを開いた形にして、そのまとまりの名前を返す。
   * 開くのは選んだ値が変わって初めて一覧に見つけたときだけ（pickSeen）。同じ値のまま人がたたみ直したら、たたんだままにする。
   * 一覧がまだ届かない・一覧にない番号なら、見つかるまで毎回探す。
   */
  let pickSeen = null;
  function pickUnfold(g) {
    const n = state.issuePick;
    if (n === null || n === undefined) { pickSeen = null; return null; }
    if (n === pickSeen) return null;
    const has = list => list.some(i => i.number === n || (g.under.get(i.number) || []).some(pr => pr.number === n));
    const k = has(g.waiting) ? 'later' : has(g.outside) ? 'ext' : g.loose.some(pr => pr.number === n) ? 'loose'
      : has(g.now) || has(g.mine) || g.queues.some(q => has(q.items)) ? '' : null;
    if (k === null) return null;
    pickSeen = n;
    if (!k || !state.workFolds[k]) return null;
    // 描いている間は set を呼ばない（描き終えてから覚えている値を書く）
    queueMicrotask(() => set({ workFolds: { ...state.workFolds, [k]: false } }));
    return k;
  }

  /**
   * issue の行（下に、その issue を閉じる PR を字下げして並べる）。表示中の人格がいるときだけ、左へずらすとボタンが出る。
   * 作業中に入った PR の行は、信頼するアカウントが立てた PR ならずらせる（マージ権）。issue の下の PR の行、「イシューなし PR」の行、閉じた PR の行はずらせない。
   */
  function issueItem(g, i, group, pos) {
    // 作業中に入った PR の行。信頼するアカウントが立てた PR（list_work の trusted）だけ、左へずらすとマージ権のボタンが出る（#721）
    if (g.pulled.has(i)) {
      const h = g.p ? holderAt(g.holders, i.number) : null;
      return html`<li class="queue" data-k="${`p${i.number}`}">${g.p && i.trusted === true ? swipeRow(g.p, i, g.holders, group, pos) : queuedPullRow(i, h, g.p, pos)}</li>`;
    }
    const prs = g.under.get(i.number);
    const cls = group === 'now' ? '' : group;
    return html`<li class="${cls}" data-k="${`i${i.number}`}">${g.p ? swipeRow(g.p, i, g.holders, group, pos) : issueRow(i, null, group, null, pos)}${prs.length ? html`<ul class="wprs">${repeat(prs, pr => pr.number, pullRow)}</ul>` : ''}</li>`;
  }

  /**
   * issue と PR をまとまりに分ける。
   * mine は表示中の人格の作業中、queues はほかの人格の作業中（人格の一覧の並び。一覧で引けない人格は後ろに id の順）、
   * now はイシュー、waiting は要検討、outside は外から。分けるときは「外から」「要検討」を先に見て、残りのうち受け持ちのあるものを作業中にする。
   * 作業中は並びの順、ほかは更新の新しい順（issues の順）。
   * 作業中に入った PR（受け持ちのある PR。#723）も、受け持ちの人格の作業中に issue と並べる（pulled にその PR を持つ）。その PR はどの issue の下にも、loose にも置かない。
   * under は issue ごとの、その issue を閉じる PR。2 つ以上の issue を閉じる PR は、作業中、イシュー、要検討、外からの順に探して最初の issue の下に置く。loose はどの issue も閉じない PR。
   */
  function sortWork(work) {
    const issues = arr(work.issues).slice().sort(newer);
    const pulls = arr(work.pulls).slice().sort(newer);
    const repo = String(work.repo_full || '').toLowerCase();
    const sameRepo = c => !c.repo || String(c.repo).toLowerCase() === repo;
    const p = scopedTo && shown(scopedTo) || null;
    const now = [], waiting = [], outside = [];
    const owned = new Map();
    for (const i of issues) {
      if (externalOf(state, i)) outside.push(i);
      else if (laterOf(state, i)) waiting.push(i);
      else {
        const o = ownerOf(state, i);
        if (!o) now.push(i);
        else (owned.get(o.id) || owned.set(o.id, { owner: o, items: [] }).get(o.id)).items.push(i);
      }
    }
    // 作業中に入った PR（list_work の pulls の owner。#723）は、受け持ちの人格の作業中に issue と並べる。どの issue の下にも置かない
    const queuedPulls = new Set();
    for (const pr of pulls) {
      const o = ownerOf(state, pr);
      if (!o) continue;
      queuedPulls.add(pr);
      (owned.get(o.id) || owned.set(o.id, { owner: o, items: [] }).get(o.id)).items.push(pr);
    }
    for (const q of owned.values()) q.items.sort((a, b) => positionOf(state, a) - positionOf(state, b));
    const mine = p && owned.has(p.id) ? owned.get(p.id).items : [];
    const order = p ? membersOf(p.repo).map(x => x.id) : [];
    const rank = id => { const k = order.indexOf(id); return k < 0 ? order.length : k; };
    const queues = [...owned.keys()].filter(id => !p || id !== p.id).sort((a, b) => rank(a) - rank(b) || (a < b ? -1 : a > b ? 1 : 0)).map(id => {
      const { owner, items } = owned.get(id);
      const q = byId(id);
      return { id, name: q ? personaName(q).name : owner.name || id, items };
    });
    const working = [...mine, ...queues.flatMap(q => q.items)].filter(i => !queuedPulls.has(i));
    const under = new Map(issues.map(i => [i.number, []]));
    const loose = [];
    for (const pr of pulls) {
      if (queuedPulls.has(pr)) continue;
      const closes = i => arr(pr.closes).some(c => c && c.number === i.number && sameRepo(c));
      const hit = working.find(closes) || now.find(closes) || waiting.find(closes) || outside.find(closes);
      if (hit) under.get(hit.number).push(pr); else loose.push(pr);
    }
    const holders = p ? mergeHolders(state.merges, membersOf(p.repo), p) : null;
    return { p, holders, mine, queues, now, waiting, outside, under, loose, pulled: queuedPulls };
  }

  /**
   * 今の一覧のまとまり（sortWork）。固定の枠（mineBlock）と一覧（workBlock）が同じ描画で分け合う。
   * 求め直すのは、まとまりを決める state（一覧、押した値、人格の一覧、マージ権、読み込みの状態と詳細）か表示中の人格が変わったときだけ。
   */
  let groupsSeen = null, groupsMade = null;
  function workGroups() {
    const key = [state.work, state.laterOver, state.personas, state.merges, state.phase, state.detail, scopedTo];
    if (!groupsSeen || key.some((v, k) => v !== groupsSeen[k])) {
      groupsSeen = key;
      groupsMade = sortWork(state.work);
    }
    return groupsMade;
  }

  /**
   * 一覧の上に固定して出す、表示中の人格の作業中。なければ出さない。
   * 見出しの段を押すと折りたたむ・開く（state.mineFolded。端末に覚える）。折りたたむと見出しの段だけにし、issue の番号を横に並べる。
   */
  function mineBlock() {
    const { work } = state;
    if (!work) return nothing;
    const g = workGroups();
    if (!g.p || !g.mine.length) return nothing;
    const folded = state.mineFolded;
    const count = `キュー（${g.mine.length}）`;
    // バッジは、開いたときの人格のバッジと同じく、表示中の人格がその issue のマージ権を「イシュー」で持つなら --accent の地にする。
    // マージ権がなく、まだ着手していない（working に表示中の人格がいない）バッジは、枠なしの灰の地（idle）にする
    const chipCls = i => holderAt(g.holders, i.number).mine ? ' merge'
      : arr(i.working).some(w => w && w.id === g.p.id) ? '' : ' idle';
    const chip = i => html`<span class="wmchip${chipCls(i)}">${`#${i.number}`}</span>`;
    const chips = folded ? html`<span class="wmchips" aria-hidden="true">${g.mine.map(chip)}</span>` : nothing;
    return html`<section class="wmine${folded ? ' folded' : ''}" id="wmine" aria-label="キュー">
      <div class="wmin">
        <button type="button" class="wmhead" id="wmineFold" data-mine-fold aria-expanded="${!folded}" aria-controls="wmineList" aria-label="${folded ? `${count}を開く` : `${count}を折りたたむ`}"><span class="wmhi">${QUEUE_SVG}</span><span class="wmht">${count}</span>${chips}<span class="wmchev">${CHEVRON_SVG}</span></button>
        ${folded ? nothing : html`<ul class="work" id="wmineList">${repeat(g.mine, i => i.number, (i, j) => issueItem(g, i, 'queue', j + 1))}</ul>`}
      </div>
    </section>`;
  }

  /* ---------- 行をずらす ----------
     指（マウスも）を 8px 動かした向きが横なら、行をずらし始める。縦なら一覧のスクロールに任せる。
     ずらしている間は行の style に位置を直に書き、離したら style を消して、開いた行（state.swipeOpen）を決める（行は CSS の transition で止まる位置へ動く）。
     ボタンは幅 104px ずつ。イシューの行は 2 つ（合わせて 208px）、作業中・「要検討」・「外から」の行（.one）は 1 つ（104px）。
     ドロワーの人格の行（.dsw。view-team.js の drawerRow）も同じ仕組みでずらす。ボタンは電源の 1 つで、幅 64px。
     開いた行は、イシューの行は state.swipeOpen（issue の番号）、ドロワーの行は state.drawerSwipeOpen（人格の id）に分けて持つ。
     ずらす幅の半分を超えてずらして離したら開いたまま、届かなければ戻す。同じ一覧のほかの行をずらし始めたら、開いていた行は戻す。
     ずらし始めたら指を行に捕まえる（setPointerCapture）。マウスは左のボタンを押している間だけずらす。 */
  const SWIPE_B = 104;
  const SWIPE_POWER = 64;
  const SWIPE_SLOP = 8;
  /** ずらす行（.wsw）の開いた行を持つ state の名前。 */
  const slotOf = row => row.classList.contains('dsw') ? 'drawerSwipeOpen' : 'swipeOpen';
  /** ずらす行（.wsw）のキー。issue の行は番号、ドロワーの行は人格の id。 */
  const swipeKey = row => row.classList.contains('dsw') ? row.dataset.swipe : Number(row.dataset.swipe);
  /** ずらす幅（ボタンの数と幅で決まる）。 */
  const swipeWidth = row => row.classList.contains('dsw') ? SWIPE_POWER : row.classList.contains('one') ? SWIPE_B : 2 * SWIPE_B;
  /** 行（.wsw）を開く（open）か、開いていれば閉じる。 */
  const setRow = (row, open) => {
    const slot = slotOf(row), n = swipeKey(row);
    set({ [slot]: open ? n : state[slot] === n ? null : state[slot] });
  };
  let drag = null; // { n, row, slot, el, id, x0, y0, w, base, off, active }
  let swallow = null; // ずらした行（.wsw）。その行への次の click（リンクを開く）を 1 回だけ捨てる。次の pointerdown で消す
  let swallowUntil = 0; // click が来ないまま残ったフラグを、キーの操作で使わないための期限
  let focusOpened = null; // キーでボタンにフォーカスして開いた行（.wsw）。フォーカスが行から外れたら閉じる

  function swipeDown(e) {
    swallow = null;
    if (drag || (e.pointerType === 'mouse' && e.button !== 0)) return;
    const el = e.target.closest && e.target.closest('.wsw[data-swipe] > .wslide');
    if (!el) return;
    const row = el.parentElement;
    const n = swipeKey(row), slot = slotOf(row);
    const w = swipeWidth(row);
    // z はコンソールを描く倍率（cssZoom）。動かすたびに読むと style の計算が走るので、押したときに一度だけ読む
    drag = { n, row, slot, el, id: e.pointerId, x0: e.clientX, y0: e.clientY, w, base: state[slot] === n ? -w : 0, off: 0, active: false, z: cssZoom() };
  }

  /** ずらすのをやめ、行の style を消す。ずらしていたら true。release なら捕まえた指も放す（離したときはブラウザが放す）。 */
  function dropDrag(release) {
    const d = drag;
    drag = null;
    if (!d || !d.active) return false;
    d.row.classList.remove('sliding');
    d.el.style.transition = '';
    d.el.style.transform = '';
    if (release && d.el.hasPointerCapture && d.el.hasPointerCapture(d.id)) d.el.releasePointerCapture(d.id);
    return true;
  }

  function swipeMove(e) {
    if (!drag || e.pointerId !== drag.id) return;
    // マウスのボタンを離したまま動いたら（離したのがコンソールの外だったなど）、ずらすのをやめる
    if (e.pointerType === 'mouse' && !(e.buttons & 1)) { swipeCancel(e); return; }
    const dx = e.clientX - drag.x0, dy = e.clientY - drag.y0;
    if (!drag.active) {
      if (Math.abs(dx) < SWIPE_SLOP && Math.abs(dy) < SWIPE_SLOP) return;
      if (Math.abs(dy) >= Math.abs(dx)) { drag = null; return; }
      drag.active = true;
      drag.el.style.transition = 'none';
      try { drag.el.setPointerCapture(drag.id); } catch { /* 指がもう離れている */ }
      // ずらしている行のマーク（.sliding）。ドロワーの行を押したマーク（persona-swipe.js の .press）を付けない
      drag.row.classList.add('sliding');
      if (state[drag.slot] !== null && state[drag.slot] !== drag.n) set({ [drag.slot]: null });
    }
    // dx は画面の座標なので、コンソールの CSS の px に直す（押したときに読んだ倍率 drag.z）
    drag.off = Math.max(-drag.w, Math.min(0, drag.base + dx / drag.z));
    drag.el.style.transform = `translateX(${drag.off}px)`;
  }

  /**
   * 行をずらしている間の指の動き（touchmove）を、ブラウザのスクロールの操作にしない。
   * 速く払うと、ブラウザは離した後も払いの勢い（fling）を続け、その間の次の押下を勢いを止める操作として捨てる（ずらした直後のボタンが効かない）。
   */
  function swipeTouchMove(e) {
    if (drag && drag.active && e.cancelable) e.preventDefault();
  }

  function swipeUp(e) {
    if (!drag || e.pointerId !== drag.id) return;
    const d = drag;
    if (!dropDrag()) return;
    swallow = d.el.parentElement;
    swallowUntil = performance.now() + 1000;
    setRow(d.row, d.off < -d.w / 2);
  }

  /**
   * ずらしている途中で指を取られた（pointercancel・lostpointercapture）。ずらす前の形に戻す。
   * 指は触れた要素に暗黙に捕まっていて、行に捕まえ直すとその要素で lostpointercapture が起きる。行（drag.el）が放されたときだけ取り消す。
   */
  function swipeCancel(e) {
    if (!drag || e.pointerId !== drag.id) return;
    if (e.type === 'lostpointercapture' && e.target !== drag.el) return;
    const d = drag;
    if (dropDrag(true)) setRow(d.row, !!d.base);
  }

  /**
   * 行の click。ずらした行への直後の click は捨てる。開いている行を押したら、issue を開かずに戻す。捨てたら true。
   * キーで押した行（Enter）と、ほかの行の押下は、そのまま行を押したことにする（イシューの詳細に出す）。
   */
  function swipeClick(e) {
    const row = e.target.closest('.wsw');
    const swallowed = swallow;
    swallow = null;
    if (!row) return false;
    if (row === swallowed && performance.now() < swallowUntil) { e.preventDefault(); return true; }
    if (e.detail === 0 || !row.classList.contains('open') || !e.target.closest('.wslide')) return false;
    e.preventDefault();
    set({ [slotOf(row)]: null });
    return true;
  }

  /**
   * キーで移ってボタンにフォーカスが来たら（:focus-visible）、その行を開いてボタンを見せる。
   * 指やマウスで押したボタンに残ったフォーカスは、ウィンドウやアプリに戻ったときにまた来るが、行は開かない。
   */
  function swipeFocus(e) {
    const b = e.target.closest && e.target.closest('.wsw[data-swipe] > button');
    if (!b || drag || !b.matches(':focus-visible')) return;
    const row = b.closest('.wsw');
    if (state[slotOf(row)] === swipeKey(row)) return;
    focusOpened = row;
    setRow(row, true);
  }

  /**
   * キーで「要検討」「受け入れ」を押した行（moving）。行が別のまとまりへ移ると、DOM を動かしたことでフォーカスが外れる（行の外へ移るのではない）。
   * その間の blur では閉じず、終わったら（keepRowFocus を外す）フォーカスと focusOpened を戻す。
   */
  let moving = null;
  function keepRowFocus(n) {
    moving = n;
  }
  /**
   * 行が動いた後に、ボタン（イシューの行は「要検討」の lsw-n、作業中の行はマージ権の msw-n）にフォーカスを戻す。done なら押し終えたので、移る間のフラグを外す。
   * 「要検討」のまとまりへ移った行にはどちらもない。同じ位置の「検討」に置くと続けて押せてしまうので、行の ↗ のリンクに置く（リンクのない行なら、行の外へ出す）。
   * 押し終えたら行を閉じる。
   */
  function restoreRowFocus(n, done) {
    if (done) moving = null;
    const row = document.querySelector(`.wsw[data-swipe="${n}"]`);
    if (!row) return;
    const b = $(`lsw-${n}`) || $(`msw-${n}`);
    if (b) {
      focusOpened = row;
      if (document.activeElement !== b) b.focus();
      return;
    }
    focusOpened = null;
    const link = row.querySelector('.wslide .wrow > a.ext');
    if (link) link.focus({ preventScroll: true });
    else if (row.contains(document.activeElement)) document.activeElement.blur();
    if (done && state.swipeOpen === n) set({ swipeOpen: null });
  }

  /** フォーカスで開いた行は、フォーカスが行の外へ移ったら閉じる。 */
  function swipeBlur(e) {
    const row = focusOpened;
    if (!row || !row.contains(e.target)) return;
    if (e.relatedTarget && row.contains(e.relatedTarget)) return;
    // 行が動いてフォーカスが外れた（移る先はない）。閉じずに、後で戻す
    if (!e.relatedTarget && moving !== null && swipeKey(row) === moving) return;
    focusOpened = null;
    setRow(row, false);
  }

  /**
   * ペインを選ぶ（1 列の下のタブ、2 列・3 列のヘッダーのバーの切り替え、1 列で行を押したとき）。選んでいる「ログ」を押したら、一番下にいなければ一番下へ移る。
   * ペインを替えたら矢印とバッジを判定し直す（矢印はログをスクロールしてから出し、バッジは替えた後に届いた分から数える）。
   * 「イシュー」から「ログ」に替えたら、流れの一番下（最新）を見せる。1 列で「ログ」から「詳細」に替えたら、ログの読んでいた位置を覚え、「詳細」から「ログ」に戻ったら同じ位置を見せる（flow.js の flowCarry）。
   * 1 列で「イシュー」から「イシューの詳細」に替えたら一覧の読んでいた位置を覚え、戻ったら同じ位置を見せる（flow.js の workCarry）。
   * ペインを並べる幅で、ログの流れを出したまま組を替える（3 列）か、同じ組の中で替えるときは、流れには触れず、選んだペインだけを替える。
   * 選んでいる「詳細」「イシュー」を押し直しても、何も変えない。
   * save が false なら選んだペインを保存しない（戻る・進むでアドレスのペインに合わせたとき。address.js）。
   */
  function setTab(key, { save = true } = {}) {
    if (!VIEWS.includes(key)) return;
    const menus = { feedOpen: false, mergeOpen: false, swipeOpen: null };
    if (key === state.tab) {
      if (key === 'log' && !ctx.atBottomNow()) ctx.toBottom();
      return;
    }
    const one = state.cols === 1;
    const was = facesOf(state.cols, state.tab), next = facesOf(state.cols, key);
    // 詳細を出さなくなるときは、詳細の中の見ている位置を覚える（戻ったら同じ位置を見せる）。右からのドロワーに出していたときも
    // 右からのドロワーに出していた詳細は、列に移るときも作り直すので覚える
    if (state.zoom && $('zoomScroll') && ((was.includes('detail') && !next.includes('detail')) || state.side === 'detail')) ctx.zoomCarry();
    // 組を替えたら、右からのドロワーは閉じる（出すペインが変わる）。人が替えたときは、ドロワーを開いて積んだ項目を戻るで外し、着いた項目は替えた後の表示で置き換える。
    // アドレスに合わせて替えたとき（戻る・進む）は、履歴には触らない
    if (state.side) ctx.setSide(null, { record: save, keep: true });
    if (!one && was.includes('log') === next.includes('log') && (was.includes('log') || was.join() === next.join())) {
      set({ tab: key, ...menus }, { save });
      return;
    }
    if (one && state.tab === 'log' && key === 'detail') ctx.flowCarry();
    else if (key !== 'log') ctx.flowUncarry();
    if (one && state.tab === 'issues' && key === 'issue') ctx.workCarry();
    else if (key !== 'issues') ctx.workUncarry();
    // 詳細から覚えた位置のログに戻るときは、離れたときの矢印（away）と一番下か（atBottom）のまま戻し、バッジの起点も進めない（離れている間に届いた分を数える）
    const back = one && state.tab === 'detail' && key === 'log' ? ctx.flowCarriedState() : null;
    ctx.tabChanged({ seen: !back });
    // イシューの一覧は、読み足した閉じた PR を残したまま、直近の閉じた PR が 3 件見える初めの位置から見せる（flow.js の startTop）
    set({ tab: key, ...menus, away: back ? back.away : false, atBottom: back ? back.atBottom : true }, { save });
  }

  /* ---------- 描画: 記録のタグの絞り込み ---------- */
  /** 11 個全部を選んでいれば「すべて」。 */
  const feedAll = () => TAGS.every(feedHas);
  const feedMain = () => state.feedTags.length === MAIN_TAGS.length && MAIN_TAGS.every(feedHas);

  /** 今の絞り込みの名前。「すべて」「重要」、ほかは選んだタグの数。 */
  const feedLabel = () => feedAll() ? 'すべて' : feedMain() ? '重要' : `タグ ${state.feedTags.length}`;

  /**
   * ログの絞り込み。ヘッダーのバーに置く。画面の幅によらず「絞り込み すべて ⌄」の 1 つのボタンにまとめ、押すと「すべて | 重要」とタグのメニューを開く。
   * タグの一番下に question（質問のカード）を置く。カードはいつも出すので、常に選んだ形で押せない（行全体を灰色にする）。
   */
  function feedPick() {
    const main = feedMain(), all = feedAll(), feedOpen = state.feedOpen;
    const items = TAGS.map(t => html`<button type="button" role="menuitemcheckbox" id="feedTag-${t}" data-feed-tag="${t}" aria-checked="${feedHas(t)}"><span class="ck">${CHECK_SVG}</span><span class="ic ${t}">${tagSvg(t)}</span>${t}</button>`);
    const question = html`<button type="button" role="menuitemcheckbox" class="fq" id="feedTag-question" aria-checked="true" aria-disabled="true" title="質問のカードはいつも出します"><span class="ck">${CHECK_SVG}</span><span class="ic">${QUESTION_SVG}</span>question</button>`;
    const tags = html`<div class="dmenu-g" role="group" aria-label="タグ">${items}${question}</div>`;
    const seg = html`<span class="seg" role="group" aria-label="表示">
      <button type="button" role="menuitemradio" id="feedAll" data-feed-preset="all" aria-checked="${all}">すべて</button><button type="button" role="menuitemradio" id="feedMain" data-feed-preset="main" aria-checked="${main}">重要</button></span>`;
    const name = feedLabel();
    return html`<div class="bpickwrap" id="feedBox">
      <button type="button" class="bpick" id="feedPick" data-feed-toggle aria-haspopup="menu" aria-expanded="${feedOpen}" aria-controls="feedMenu" aria-label="${`絞り込み（${name}）`}">${FUNNEL_SVG}<span class="bpl">${name}</span><span class="bchev">${CHEVRON_SVG}</span></button>
      <div class="dmenu fmenu feedmenu bmenu-r" id="feedMenu" role="menu" aria-label="絞り込み" ?hidden=${!feedOpen}>${seg}${tags}</div>
    </div>`;
  }

  /** 選んだタグ。並びは TAGS の順に揃える。 */
  const setFeedTags = tags => set({ feedTags: TAGS.filter(t => tags.includes(t)) });
  const toggleFeedTag = t => setFeedTags(feedHas(t) ? state.feedTags.filter(x => x !== t) : [...state.feedTags, t]);

  return { workCount, workBlock, mineBlock, workOlder, issueOf, issueColumn, setTab, feedPick, setFeedTags, toggleFeedTag, swipeDown, swipeMove, swipeTouchMove, swipeUp, swipeCancel, swipeClick, swipeFocus, swipeBlur, keepRowFocus, restoreRowFocus };
}
