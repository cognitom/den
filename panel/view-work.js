// コンソールの、issue と PR、記録のタグの絞り込みの描画。panel/panel.js から分けた。
// 文脈（ctx）を受けて関数を返す。ほかのモジュールの関数（操作）は、使うときに ctx から読む。
import { html, nothing } from 'lit-html';
import { keyed } from 'lit-html/directives/keyed.js';
import { repeat } from 'lit-html/directives/repeat.js';
import { unsafeHTML } from 'lit-html/directives/unsafe-html.js';
import { arr, closedPulls, externalOf, holderAt, laterOf, mergeHolders, ownerOf, positionOf } from './apply.js';
import { STATE_LABEL, TAGS, ago, baseTag, byId, eventUrl, feedHas, label, membersOf, otherRepoName, personaName, rel, scopedTo, set, state } from './common.js';
import { diffBadge } from './diff-size.js';
import { bodyClick, bodyHtml, expiringMedia, mediaBroken, mediaFailed } from './issue-body.js';
import { CHECK_SVG, CHEVRON_SVG, CLOSE_SVG, EXT_SVG, FUNNEL_SVG, ISSUE_DONE_SVG, ISSUE_SKIP_SVG, ISSUE_SVG, KEY_SVG, MERGED_SVG, PLAY_SVG, PR_CLOSED_SVG, PR_SVG, QUESTION_SVG, SHIELD_SVG, TALK_SVG, UNDO_SVG, WORKING_SVG, allGreenMark, tagSvg } from './icons.js';

export function createViewWork(ctx) {
  /* ---------- 描画: issue と PR ---------- */
  const newer = (a, b) => (b.updated_at ?? 0) - (a.updated_at ?? 0);
  /** den が GitHub に問い合わせたか。 */
  const workAsked = () => !!state.work && (state.work.issues_at != null || state.work.pulls_at != null);

  /**
   * 1 行。行を押すと、その issue（か PR）を選ぶ（view-rail.js の pickIssue）。GitHub の URL があれば、右端の ↗ だけを GitHub へのリンクにし、新しいタブで開く。
   * kind は issue・solved（完了で閉じた issue）・skipped（見送りで閉じた issue）・pr・merged（マージ済み）・closed（マージせずに閉じた）。pos を渡すと（作業中の行）、頭のアイコンの代わりに並びの順番を出す。
   * 選んだ issue（state.repoIssue）の行にはマーク（.sel）を付ける。note を渡すと、その下に 1 行足す（lastNote）。
   */
  const ROW_SVG = { issue: ISSUE_SVG, solved: ISSUE_DONE_SVG, skipped: ISSUE_SKIP_SVG, pr: PR_SVG, merged: MERGED_SVG, closed: PR_CLOSED_SVG };
  /** end を渡すと、右端に ↗ の代わりにそれを置く（マージ権を設定している間のキューの行のスイッチ）。 */
  function workRow(kind, item, meta, pos, note = '', end = null) {
    const url = eventUrl(item);
    const lead = pos ? html`<span class="wic wpos"><span>${pos}</span></span>` : html`<span class="wic ${kind}">${ROW_SVG[kind]}</span>`;
    // 作業中に入った PR の行（並びの順番を出す PR の行）は、番号のすぐ後ろに「PR」のバッジを置く（PR のアイコンの代わり）
    const pill = pos && kind === 'pr' ? html`<span class="wpr">PR</span>` : '';
    const inner = html`${lead}<span class="wbody"><span class="wt"><span class="wn">${`#${item.number}`}</span>${pill}${` ${item.title}`}</span><span class="wm">${meta}</span>${note}</span>`;
    const cls = kind === 'merged' || kind === 'closed' ? `pr done ${kind}` : kind === 'solved' || kind === 'skipped' ? `issue done ${kind}` : kind;
    const sel = state.repoIssue === item.number;
    return html`<div class="wrow ${cls}${sel ? ' sel' : ''}"><button type="button" class="wopen" data-issue="${item.number}" aria-current=${sel ? 'true' : nothing}>${inner}</button>${end ?? (url
      ? html`<a class="ext" href="${url}" target="_blank" rel="noopener" aria-label="${`#${item.number} を GitHub で開く`}">${EXT_SVG}</a>` : '')}</div>`;
  }

  /** 番号 n の issue か PR の項目。今の一覧（issue、PR、閉じた PR）になければ、その番号の issue とみなす（outsideOf）。一覧がまだ届いていなければ null。 */
  function itemOf(n) {
    const { work } = state;
    if (!work) return null;
    return [...arr(work.issues), ...arr(work.pulls), ...closedPulls(work)].find(x => x && x.number === n) || outsideOf(work, n);
  }
  /**
   * 一覧にない issue（「完了」の issue の PR も）の項目。タイトルや状態は本文（get_issue）を読んでから出す。同じリポジトリと番号なら同じ項目を返す（本文の読みを描くたびに始めない）。
   * GitHub の URL は一覧のリポジトリ（repo_full）から作る（PR の番号でも、GitHub が PR へ送る）。
   * 項目は、リポジトリを替えたら捨て、OUTSIDE_KEEP 件を超えたら古く作ったものから捨てる。
   */
  const OUTSIDE_KEEP = 20;
  let outsideRepo = null;
  const outsides = new Map();
  function outsideOf(work, n) {
    if (outsideRepo !== work.repo) {
      outsideRepo = work.repo;
      outsides.clear();
    }
    const had = outsides.get(n);
    if (had) return had;
    const full = typeof work.repo_full === 'string' && work.repo_full ? work.repo_full : null;
    const made = { number: n, title: null, url: full ? `https://github.com/${full}/issues/${n}` : null, updated_at: null, outside: true, repo: work.repo };
    outsides.set(n, made);
    if (outsides.size > OUTSIDE_KEEP) outsides.delete(outsides.keys().next().value);
    return made;
  }
  const isOutside = it => outsideRepo === state.work?.repo && outsides.get(it.number) === it;

  /* ---------- イシューと PR の列の本文 ----------
     issue と PR の本文は、出すときに den の get_issue で読み、リポジトリと番号ごとに持つ。
     一覧の updated_at が読んだときから変わったら読み直す（読み直す間と、読み直せなかったときは、前に読めた本文を出したまま）。
     読めなかったら、BODY_RETRY ミリ秒たったところで 1 回描き直し、そこで読み直す。読み終えたら state.issueRead を進めて描き直す。
     den へのインターフェース（ctx.port）がまだなければ呼ばない（次の描き直しで読む）。
     読みは BODY_TIMEOUT ミリ秒であきらめる（den は GitHub を 10 秒であきらめる）。読みごとに番号（token）を振り、項目の番号と合わない結果は捨てる
     （外した項目を読み直したとき、遅れて返った前の読みが新しい本文を上書きしないように）。
     持つ本文は、一覧（state.work）が変わるたびに、今の一覧（issue、PR、閉じた PR）にない分を外す。件数も BODY_KEEP 件までにし、使った順に後ろへ回して古いものから外す
     （出している本文は外さない）。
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
  /** 一覧が変わったら、今の一覧と一覧にない項目（outsideOf）にない分を外す。件数を超えたら、使った順の古いものから外す。shown は今読む本文の鍵（外さない）。 */
  function prune(work, shown) {
    if (work !== prunedFor) {
      prunedFor = work;
      const live = new Set([...arr(work.issues), ...arr(work.pulls), ...closedPulls(work), ...outsides.values()].map(i => `${work.repo}#${i.number}`));
      for (const key of bodies.keys()) if (!live.has(key) && key !== shown) bodies.delete(key);
    }
    // 古く使ったものから外す（Map は入れた順に並ぶ）。出している本文は残す
    for (const key of bodies.keys()) {
      if (bodies.size <= BODY_KEEP) break;
      if (key !== shown && !shownBody(key)) bodies.delete(key);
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
  /** 鍵 key の本文を今出している要素（なければ null）。描き直しの前に見るので、前に描いた本文。 */
  const shownBody = key => document.querySelector(`#view .ibody.md[data-key="${CSS.escape(key)}"]`);
  /** 一覧の issue か PR（閉じた PR も）か、一覧にない項目（outsideOf）の本文。ほかの値なら null。 */
  function bodyOf(it) {
    const { work } = state;
    if (!work || typeof work.repo !== 'string' || !it || !(arr(work.issues).includes(it) || arr(work.pulls).includes(it) || closedPulls(work).includes(it) || isOutside(it))) return null;
    const key = `${work.repo}#${it.number}`;
    prune(work, key);
    const seen = it.updated_at ?? null;
    const had = bodies.get(key);
    const now = Date.now();
    // 読めなかった後は、一覧が変わっていても BODY_RETRY ミリ秒は読み直さない（描くたびに呼ばない）。時間切れを過ぎた読みは、終わったものとして読み直す
    const busy = had?.busy && now - had.startedAt <= BODY_TIMEOUT;
    // 読んでから BODY_FRESH ミリ秒を過ぎた本文は、出し直すときに読み直す（出し続けている間は読み直さない。読み込んだ画像はそのまま出る）
    // 期限のある添付のない issue の本文は、期限で読み直さない（updated_at で読み直す）
    // PR の本文は、一覧の updated_at では読み直さない（push や CI のたびに変わるので）。代わりに、添付の有無によらず、期限を過ぎていれば出し直すときに読み直す
    const pull = arr(work.pulls).includes(it) || closedPulls(work).includes(it);
    const old = had?.status === 'ok' && (had.expired || ((had.media || pull) && now - had.readAt > BODY_FRESH && !shownBody(key)));
    const moved = had?.seen !== seen && !pull;
    const stale = !had || (!busy && (had.busy || (had.failedAt != null ? now - had.failedAt > BODY_RETRY : moved || old)));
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
        // 相対のリンクは issue か PR の URL（get_issue になければ一覧のもの）を起点に解く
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
          const el = shownBody(key);
          if (el) for (const m of el.querySelectorAll('img, video')) if (mediaBroken(m)) mediaFailed(m);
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

  /* ---------- 人格のバッジ ----------
     マージ権の持ち主（h）は apply.js の mergeHolders で、描き直しごとに 1 回だけ引く。 */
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
   * PR を出した人格のバッジ（list_work の PR の created_by）。同じリポジトリのメインが立てた・出したものには出さない。
   * 名前は人格のバッジと同じ書き方。同じリポジトリの担当は「🦊 / デザイン」、ほかのリポジトリはメインの絵文字と「dotfiles」「dotfiles/担当名」。
   * 人格の一覧で引けない人格は created_by の name を名前にし、絵文字は出さない。読み上げ名は「<名前> が作成」。
   */
  function creatorBadge(c) {
    const id = typeof c?.id === 'string' ? c.id : '';
    if (!id) return '';
    const q = byId(id);
    // 同じリポジトリかは、表示中の人格のリポジトリと比べる（切り替えの途中で前の人格の work を見ないように）。表示中の人格がいないコンソールだけ work の repo
    const me = byId(scopedTo);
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
   * den が「進める」（advance_issue）を受けられるか。連絡係を持たない den（list_personas の daemon.liaison が null）は受けられない。
   * 一覧がまだ届いていない（daemon がない）か、daemon.liaison を返さない den なら、受けられるものとする。
   */
  const canAdvance = () => !(state.daemon && state.daemon.liaison === null);

  /**
   * イシューの列のヘッダーの右端に置く、まとまりごとのボタン（#1252）。イシュー: 「要検討」と「キュー」（den が advance_issue を受けられなければ「要検討」だけ）。
   * 要検討: 「検討する」。外から: 「受け入れる」。キューの issue と、一覧の open な issue でないもの（PR、閉じた issue、一覧にない番号）には出さない。
   * 押すと issue は別のまとまりへ移り、ボタンも替わる。まとまりごとに要素を作り直し、キーで押した後のフォーカスを、替わった同じ位置のボタンに残さない（続けて押せてしまう）。
   */
  function issueActs(it) {
    const { work } = state;
    if (!work || !it || !arr(work.issues).includes(it) || !byId(scopedTo)) return nothing;
    const n = it.number;
    const off = state.laterBusy !== null ? 'true' : nothing;
    const pill = (act, icon, text, said) => html`<button type="button" class="ipill" id="${`issueAct-${act}`}" data-issue-act="${act}" data-n="${n}" aria-label="${said}" aria-disabled=${off} aria-busy=${state.laterBusy === n ? 'true' : nothing}>${icon}<span>${text}</span></button>`;
    let group, pills;
    if (externalOf(state, it)) [group, pills] = ['ext', pill('accept', SHIELD_SVG, '受け入れる', `#${n} を受け入れる`)];
    else if (laterOf(state, it)) [group, pills] = ['later', pill('review', TALK_SVG, '検討する', `#${n} の検討を頼む`)];
    else if (!ownerOf(state, it)) [group, pills] = ['now', html`${pill('later', UNDO_SVG, '要検討', `#${n} を要検討にする`)}${canAdvance() ? pill('advance', PLAY_SVG, 'キュー', `#${n} をキューに入れる`) : nothing}`];
    else return nothing;
    return keyed(`${n}:${group}`, html`<div class="riacts">${pills}</div>`);
  }

  /* ---------- マージ権の設定（#1252） ----------
     一覧のヘッダーの鍵のボタンで入る（state.repoMergeEdit）。ヘッダーを「マージ権 ｜ 完了」にし、キューの行の右端にマージ権のスイッチ（home.js の mergeSwitch）を出す。
     ほかのまとまりの行は薄くして押せなくし、行の鍵のバッジは出さない。「プラン」でだけ使う。 */
  const mergeEditing = () => state.repoMergeEdit && state.repoView === 'issues' && !state.repoDone;
  /**
   * キューの行のスイッチ。オンは、受け持ちの人格のマージ権（「イシュー」の許可リスト）に入っているとき。押すとその場で付け外しする（actions.js の homeMerge）。
   * キューに入った PR は、信頼するアカウントが立てたもの（list_work の trusted。#721）だけ。受け持ちの人格を一覧で引けない行は、空けておく。
   */
  function queueSwitch(i, pr) {
    const sw = !pr || i.trusted === true ? ctx.mergeSwitch({ issue: i.number, owner: ownerOf(state, i), closed_at: null }) : '';
    return sw || html`<span class="hmc" aria-hidden="true"></span>`;
  }

  /** 「イシューなし PR」の行。 */
  function pullRow(pr) {
    const when = pr.updated_at ? html`<span>${`· ${ago(pr.updated_at)}`}</span>` : '';
    // 出した人格のバッジはブランチの前（#1028）。時間の後ろに変化量（diff-size.js）。マージ先がデフォルトブランチ以外なら「→ <ブランチ名>」のバッジ（#734）、指摘のある PR には「指摘 n」のバッジ（findings.js）
    const off = mergeEditing();
    return html`<li class="${off ? 'off' : ''}" ?inert=${off} data-k="${`p${pr.number}`}">${workRow('pr', pr, html`${creatorBadge(pr.created_by)}${pr.branch ? html`<span class="wbr">${pr.branch}</span>` : ''}${when}${diffBadge(pr)}${baseTag(pr)}${ctx.findingsBadge(pr)}`)}</li>`;
  }

  /** issue と PR の一覧がまだ届いていない（読み込み中、読めなかった）ときの文。 */
  const workMissing = () => html`<p class="none">${state.workError ? `読み込めませんでした。${state.workError.message || ''}` : '読み込み中…'}</p>`;
  /** den がまだ GitHub に問い合わせていないときの文。 */
  const workUnasked = html`<p class="none">den がまだ GitHub から取得していません。しばらくしてから見てください。</p>`;

  /**
   * issue と PR をまとまりに分ける。
   * mine は表示中の人格の作業中、queues はほかの人格の作業中（人格の一覧の並び。一覧で引けない人格は後ろに id の順）、
   * now はイシュー、waiting は要検討、outside は外から。分けるときは「外から」「要検討」を先に見て、残りのうち受け持ちのあるものを作業中にする。
   * 作業中は並びの順、ほかは更新の新しい順（issues の順）。
   * 作業中に入った PR（受け持ちのある PR。#723）も、受け持ちの人格の作業中に issue と並べる（pulled にその PR を持つ）。loose はそのほかの、どの issue も閉じない PR。
   */
  function sortWork(work) {
    const issues = arr(work.issues).slice().sort(newer);
    const pulls = arr(work.pulls).slice().sort(newer);
    const repo = String(work.repo_full || '').toLowerCase();
    const sameRepo = c => !c.repo || String(c.repo).toLowerCase() === repo;
    const p = byId(scopedTo) ?? null;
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
    // 作業中に入った PR（list_work の pulls の owner。#723）は、受け持ちの人格の作業中に issue と並べる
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
    const open = new Set(issues.map(i => i.number));
    const loose = pulls.filter(pr => !queuedPulls.has(pr) && !arr(pr.closes).some(c => c && open.has(c.number) && sameRepo(c)));
    // issue の番号ごとの、その issue を閉じる open な PR の番号（小さい順）。一覧の行のピルに出す（#1217）
    const closers = new Map();
    for (const pr of pulls) {
      for (const c of arr(pr.closes)) {
        if (!c || !open.has(c.number) || !sameRepo(c)) continue;
        const ns = closers.get(c.number) || closers.set(c.number, []).get(c.number);
        if (!ns.includes(pr.number)) ns.push(pr.number);
      }
    }
    for (const ns of closers.values()) ns.sort((a, b) => a - b);
    // オールグリーンの open な PR の番号（#1147）。ピルを緑の塗りにする
    const greens = new Set(pulls.filter(pr => pr.all_green === true).map(pr => pr.number));
    const holders = p ? mergeHolders(state.merges, membersOf(p.repo), p) : null;
    return { p, holders, mine, queues, now, waiting, outside, loose, pulled: queuedPulls, closers, greens };
  }

  /**
   * 今の一覧のまとまり（sortWork）。一覧（issueList）と「外から」のシート（extSheet）が同じ描画で分け合う。
   * 求め直すのは、まとまりを決める state（一覧、押した値、人格の一覧、マージ権、読み込みの状態）か表示中の人格が変わったときだけ。
   */
  let groupsSeen = null, groupsMade = null;
  function workGroups() {
    const key = [state.work, state.laterOver, state.personas, state.merges, state.phase, scopedTo];
    if (!groupsSeen || key.some((v, k) => v !== groupsSeen[k])) {
      groupsSeen = key;
      groupsMade = sortWork(state.work);
    }
    return groupsMade;
  }
  /**
   * 番号 n の行が、見えている一覧（開いていれば「外から」のシート、「完了」、「プラン」）にあって押せるか。描く前の state で決める（1 列の一覧の右に残す列。view-issue.js の keptNow）。
   * マージ権を設定している間は、キューの行だけ押せる（listItem の inert と同じ）。
   */
  const rowPressable = n => pressableRows().some(i => i.number === n);
  /** 見えている一覧の、押せる行の項目を上から順に（rowPressable と同じ決め方）。 */
  function pressableRows() {
    if (!state.work) return [];
    if (state.repoDone) return ctx.doneItems();
    const g = workGroups();
    if (extShown()) return g.outside;
    const queued = [...g.mine, ...g.queues.flatMap(q => q.items)];
    return mergeEditing() ? queued : [...queued, ...g.now, ...g.waiting, ...g.loose];
  }
  /** 見えている一覧の先頭の押せる行の番号。なければ null（1 列の一覧の右に並べる列。view-issue.js の keptNow）。 */
  const firstPressable = () => pressableRows()[0]?.number ?? null;

  /* ---------- リポジトリの画面のイシューの一覧（view-rail.js。#1153） ----------
     キュー（人格ごと。メインが先頭）、イシュー、要検討、イシューなし PR の順に並べる（sortWork）。
     issue を閉じる PR は、issue の下に並べない。「外から」の issue はここに並べず、最後の行から開くシート（extSheet）に並べる。 */
  const workingBadge = html`<span class="wwho">${WORKING_SVG}<span class="wwn">対応中</span></span>`;
  /** 対応中の issue の最後の記録の 1 行（home.js の lastRecord）。まだ読めていないか、結んだ記録がなければ出さない。 */
  function lastNote(i) {
    const r = ctx.lastRecord(state.work.repo, i.number);
    return r ? html`<span class="${r.bad ? 'winow bad' : 'winow'}"><span aria-hidden="true">${r.emoji}</span><span class="winx">${r.text}</span><span class="wint">${rel(r.at)}</span></span>` : '';
  }
  const mergeBadge = html`<span class="wwho merge solo" role="img" aria-label="マージ権">${KEY_SVG}</span>`;
  /**
   * 一覧の行の内容。h はマージ権の持ち主（holderAt）。受け持ちの人格は見出しに出すので、バッジに名前を付けず、マージ権の鍵と「対応中」だけにする（この順に左端から）。
   * 鍵は、誰かが「イシュー」でマージ権を持つ、キューと「イシュー」の行に出す。マージ権を設定している間は出さず、キューの行の右端にスイッチを置く。
   */
  function listRow(i, h, group, pos) {
    const g = workGroups();
    const pr = g.pulled.has(i);
    const editing = mergeEditing();
    const merge = !editing && (group === 'now' || group === 'queue') && !!h && (h.mine || h.others.length > 0);
    const working = arr(i.working).length > 0;
    const when = i.updated_at ? html`<span>${ago(i.updated_at)}</span>` : '';
    // issue を閉じる open な PR の番号のピル。対応中の後ろ、経過時間の前に、番号ごとに並べる（#1217）。
    // オールグリーンの PR（#1147）は、緑の塗りに白い字にし、番号の後ろに白いチェックを付ける
    const prPill = n => g.greens.has(n)
      ? html`<span class="wwho pr green" title="${`PR #${n}（オールグリーン）`}">${PR_SVG}<span class="wwn">#${n}</span>${CHECK_SVG}</span>`
      : html`<span class="wwho pr" title="${`PR #${n}`}">${PR_SVG}<span class="wwn">#${n}</span></span>`;
    const prs = pr ? '' : (g.closers.get(i.number) || []).map(prPill);
    // PR そのものの行（キューの PR とイシューなし PR）は、オールグリーンなら、マージ権と対応中のバッジの後ろ（ブランチ名の前）に緑の丸のチェック（#1147。ホームと同じ印）
    const rest = pr
      ? html`${allGreenMark(i)}${i.branch ? html`<span class="wbr">${i.branch}</span>` : ''}${when}${diffBadge(i)}${baseTag(i)}${ctx.findingsBadge(i)}`
      : html`${prs}${when}${arr(i.labels).map(l => html`<span class="wlabel">${l}</span>`)}`;
    return workRow(pr ? 'pr' : 'issue', i, html`${merge ? mergeBadge : ''}${working ? workingBadge : ''}${rest}`, pos, working ? lastNote(i) : '', editing && group === 'queue' ? queueSwitch(i, pr) : null);
  }
  /** 一覧の行。マージ権を設定している間は、キューのほかの行を薄くして押せなくする（inert）。 */
  function listItem(g, i, group, pos) {
    const pr = g.pulled.has(i);
    const off = mergeEditing() && group !== 'queue';
    return html`<li class="${[group === 'now' ? '' : group, off ? 'off' : ''].filter(Boolean).join(' ')}" ?inert=${off} data-k="${`${pr ? 'p' : 'i'}${i.number}`}">${listRow(i, g.p ? holderAt(g.holders, i.number) : null, group, pos)}</li>`;
  }
  function issueList() {
    const { work } = state;
    if (!work) return workMissing();
    const g = workGroups();
    const queues = [...(g.mine.length ? [{ id: g.p.id, name: null, items: g.mine }] : []), ...g.queues];
    const head = (k, text, n) => ({ k, v: () => html`<li class="whead wsect" data-k="${k}"><span class="wsname">${text}</span><span class="wqc">${n}</span></li>` });
    const section = (k, text, list, row) => list.length ? [head(k, text, list.length), ...list.map(row)] : [];
    const item = (i, group, pos) => ({ k: `${g.pulled.has(i) ? 'p' : 'i'}${i.number}`, v: () => listItem(g, i, group, pos) });
    const person = ({ id, name, items }) => {
      const q = byId(id);
      return { k: `q:${id}`, v: () => html`<li class="whead wqhead" data-k="${`q:${id}`}">${q ? html`<span class="dot ${q.state}" role="img" aria-label="${STATE_LABEL[q.state]}"></span>` : ''}<span class="wqn">${q ? label(q) : name}</span><span class="wqc">${items.length}</span></li>` };
    };
    const rows = [
      ...(queues.length ? [head('queue', 'キュー', queues.reduce((n, q) => n + q.items.length, 0))] : []),
      ...queues.flatMap(q => [person(q), ...q.items.map((i, j) => item(i, 'queue', j + 1))]),
      ...section('now', 'イシュー', g.now, i => item(i, 'now')),
      ...section('later', '要検討', g.waiting, i => item(i, 'later')),
      ...section('loose', 'イシューなし PR', g.loose, pr => ({ k: `p${pr.number}`, v: () => pullRow(pr) })),
    ];
    // 行は番号に結び付ける（repeat）。並びが変わっても、行の要素が別の issue を指さない。
    // 行を別のまとまりへ動かしてもフォーカスを保つよう、見出しも行も 1 つの repeat に並べる
    const list = rows.length ? html`<ul class="work">${repeat(rows, r => r.k, r => r.v())}</ul>` : workAsked() ? html`<p class="none">イシューはありません</p>` : workUnasked;
    // 最後の行は「外から」。押すとシート（extSheet）を開く。一覧が短ければ列の一番下に置く。マージ権を設定している間は押せない
    const n = g.outside.length;
    return html`${list}${n ? html`<button type="button" class="wxopen" id="extOpen" data-ext-open aria-expanded="${extShown()}" aria-controls="extSheet" ?inert=${mergeEditing()}><span>外から</span><span class="wqc">${n}</span><span class="wxchev">${CHEVRON_SVG}</span></button>` : ''}`;
  }

  /* ---------- 「外から」のシート（#1155） ----------
     一覧の上に重ねて、受け入れる前の issue だけを並べる。開け閉め（state.repoExt）とアドレスは view-rail.js が持つ。 */
  /**
   * シートを出しているか。0 件なら出さない（閉じるのは view-rail.js の settleExt）。
   * 受け入れを呼んでいる間は、押した値で 0 件になっても出したままにする（失敗したら行が戻る）。
   */
  const extShown = () => state.repoExt && !!state.work && (workGroups().outside.length > 0 || state.laterBusy !== null);
  /** シートの行の内容。立てた人のアカウントと時間を並べる。 */
  function extItem(i) {
    const author = colleagueBadge(i.colleague ?? { login: i.author });
    const when = i.updated_at ? ago(i.updated_at) : '';
    return workRow('issue', i, html`${author}${when ? html`<span>${author ? `· ${when}` : when}</span>` : ''}${arr(i.labels).map(l => html`<span class="wlabel">${l}</span>`)}`);
  }
  function extSheet() {
    if (!extShown()) return nothing;
    const g = workGroups();
    return html`<section class="wxsheet" id="extSheet" aria-label="外から">
      <div class="wxhead"><h2 class="wsname">外から</h2><span class="wqc">${g.outside.length}</span><button type="button" class="iconbtn wxclose" id="extClose" data-ext-close aria-label="「外から」を閉じる">${CLOSE_SVG}</button></div>
      <div class="riscroll worksec"><ul class="work">${repeat(g.outside, i => i.number, i => html`<li class="ext" data-k="${`i${i.number}`}">${extItem(i)}</li>`)}</ul></div>
    </section>`;
  }

  /* ---------- 描画: 記録のタグの絞り込み ---------- */
  /** 今の絞り込みの名前。11 個全部なら「すべて」、一部なら選んだタグの数、何も選んでいなければ「なし」。 */
  const feedLabel = () => TAGS.every(feedHas) ? 'すべて' : state.feedTags.length ? `タグ ${state.feedTags.length}` : 'なし';

  /**
   * 絞り込みのメニュー。「選択解除」「全選択」、区切りの線、タグの順に並べる。押しても閉じない。cls は置く場所ごとのクラス。
   * タグの一番下に question（質問のカード）を置く。カードはいつも出すので、常に選んだ形で押せない（行全体を灰色にする）。
   */
  function feedMenu(open, cls) {
    const items = TAGS.map(t => html`<button type="button" role="menuitemcheckbox" id="feedTag-${t}" data-feed-tag="${t}" aria-checked="${feedHas(t)}"><span class="ck">${CHECK_SVG}</span><span class="ic ${t}">${tagSvg(t)}</span>${t}</button>`);
    const question = html`<button type="button" role="menuitemcheckbox" class="fq" id="feedTag-question" aria-checked="true" aria-disabled="true" title="質問のカードはいつも出します"><span class="ck">${CHECK_SVG}</span><span class="ic">${QUESTION_SVG}</span>question</button>`;
    return html`<div class="dmenu fmenu feedmenu ${cls}" id="feedMenu" role="menu" aria-label="絞り込み" ?hidden=${!open}>
      <button type="button" role="menuitem" class="fset" id="feedNone" data-feed-preset="none">選択解除</button>
      <button type="button" role="menuitem" class="fset" id="feedAll" data-feed-preset="all">全選択</button>
      <div class="pmsep" role="separator"></div>
      <div class="dmenu-g" role="group" aria-label="タグ">${items}${question}</div>
    </div>`;
  }

  /** 記録の絞り込みのボタンとメニュー。ホームのタイムラインと、メンバーの画面の出来事の列の見出しに置く。画面の幅によらず「絞り込み すべて ⌄」の 1 つのボタンにまとめる。 */
  function feedPick() {
    const name = feedLabel();
    return html`<div class="bpickwrap" id="feedBox">
      <button type="button" class="bpick" id="feedPick" data-feed-toggle aria-haspopup="menu" aria-expanded="${state.feedOpen}" aria-controls="feedMenu" aria-label="${`絞り込み（${name}）`}">${FUNNEL_SVG}<span class="bpl">${name}</span><span class="bchev">${CHEVRON_SVG}</span></button>
      ${feedMenu(state.feedOpen, 'bmenu-r')}
    </div>`;
  }

  /** 選んだタグ。並びは TAGS の順に揃える。 */
  const setFeedTags = tags => set({ feedTags: TAGS.filter(t => tags.includes(t)) });
  const toggleFeedTag = t => setFeedTags(feedHas(t) ? state.feedTags.filter(x => x !== t) : [...state.feedTags, t]);

  return { workRow, issueList, extShown, extSheet, issueActs, mergeEditing, rowPressable, firstPressable, itemOf, bodyOf, issueBody, feedLabel, feedMenu, feedPick, setFeedTags, toggleFeedTag };
}
