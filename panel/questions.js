// コンソールの、人格から利用者への質問・承認・連絡（list_questions）の読み込みと、カードの描画と、カードからの答え（answer_question）と、カードからの取り下げ（dismiss_question）。
// 文脈（ctx）を受けて関数を返す。den を呼ぶインターフェース（port）と通知（toast）は、使うときに ctx から読む。
//
// 質問は 2 通りに読む。リビジョンを返さない den（質問を持たない den）では、どちらも読まない。
// - 表示する範囲の質問（state.questions）。人格のページはそのリポジトリの分を答え済み・取り下げも含めて読み（list_questions(repo)）、表示中の人格の質問をログに出す
//   （view-stream.js の streamItems）。読み直すのは、そのリポジトリの質問のリビジョン（list_personas の daemon.questions_rev）が変わったとき。
//   ホーム（表示する人格がいないコンソール）では全リポジトリの分を 1 回で読み（repo なし）、questions_rev のどれかが変わったら読み直す。
//   カードはタイムライン（home.js）に、質問した人格の段に出す（#656）。
// - インボックスの質問（state.inbox）。全リポジトリの答えを待つものだけを読み（list_questions の waiting）、questions_rev のどれかが変わったら読み直す。
//   インボックス（view-inbox.js）に新しい順に並べ、その数をドロワーの行と「☰」のバッジに出す（#1070）。答え済みと取り下げは読まない（盤を何枚も開いても重くしない）。
// 種類（kind）は質問・承認・連絡（#1069）。カードの形は同じで、地の色で分ける（質問は --q-wait、承認は --q-ok、連絡は --q-note）。
import { html, nothing } from 'lit-html';
import { arr } from './apply.js';
import { REDUCED, afterNextRender, byId, cssZoom, httpUrl, scopeRepo, scopedTo, set, state } from './common.js';
import { APPROVE_SVG, BELL_SVG, CLOSE_SVG, EXT_SVG, QUESTION_SVG as Q_SVG } from './icons.js';

/** 全リポジトリの質問を読んだときの、state.questions.repo の値。リポジトリの短縮名とは重ならない。 */
const ALL = '*';

/** 答えのマーク（✓）。カードの見出しのアイコンは種類ごと（KIND_ICON）。 */
const CHECK_SVG = html`<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3.5 8.5l3 3 6-7"/></svg>`;

/** 種類（kind）ごとの見出しの名前とアイコン。kind を返さない den の質問は質問として出す（kindOf）。 */
const KIND_LABEL = { question: '質問', approval: '承認', notice: '連絡' };
const KIND_ICON = { question: Q_SVG, approval: APPROVE_SVG, notice: BELL_SVG };
export const kindOf = q => (q && Object.hasOwn(KIND_LABEL, q.kind) ? q.kind : 'question');
/** コンソールから取り下げたときの理由（den の USER_WITHDRAWN_REASON）。 */
const USER_WITHDRAWN = '利用者が取り下げた';

const isInt = v => Number.isSafeInteger(v);
const isQuestion = q => q && typeof q.id === 'string' && /^#q\d+$/.test(q.id) && typeof q.text === 'string' && typeof q.persona === 'string' && isInt(q.asked_at);

export function createQuestions(ctx) {
  /*
   * state.questions と state.inbox は { repo, rev, list, failed, at }。repo は読んだ範囲（リポジトリの短縮名か ALL）、rev と list と at は最後に読めたときの
   * リビジョンの鍵（revKey）と質問の並び（まだ読めていなければ null）と読み始めた時刻。failed は最後の読みが失敗したときの { rev, at, link }（読めたら null）。
   * 同じリビジョンで読めなかったら、RETRY たつか、変化の通知をつなぎ直すまで読み直さない。state.questions は別のリポジトリへ移ったら捨てる（here）。
   * state.questionBusy は、カードの選択肢か、カードの「取り下げる」を押して answer_question か dismiss_question を呼んでいる質問の id（呼んでいなければ null）。
   * state.questionDismiss は、見出しの ✕ を押して「取り下げる」に広げている質問の id（広げていなければ null）。
   */
  const RETRY = Number(window.DEN_QUESTIONS_RETRY) || 30e3;
  /** リビジョンの鍵。repo が ALL なら全リポジトリのリビジョン、ほかはそのリポジトリのリビジョン。den を起動し直したら変わる。 */
  const revKey = repo => {
    const d = state.daemon;
    const revs = (d && d.questions_rev) || {};
    const at = d && d.started_at;
    if (repo === ALL) return `${at}:${JSON.stringify(Object.keys(revs).sort().map(k => [k, isInt(revs[k]) ? revs[k] : 0]))}`;
    return `${at}:${isInt(revs[repo]) ? revs[repo] : 0}`;
  };
  /** den が質問を持つか（一覧の daemon に questions_rev がある）。 */
  const supported = () => !!(state.daemon && state.daemon.questions_rev && typeof state.daemon.questions_rev === 'object');

  // 変化の通知をつなぎ直した回数。つなぎ直したら、読めなかった質問を待たずに読み直す
  let linkGen = 0, linkWas = null;

  /**
   * 質問の読み手。field は state の置き場、scope() は読む範囲（リポジトリの短縮名か ALL。読まなければ null）、args(repo) は list_questions に渡すもの。
   */
  function reader(field, scope, args) {
    // 読んでいる途中の読み { token, rev, repo, link }。最後に始めた読みの結果だけを当てる
    let reading = null, token = 0;
    let retryTimer = null, retryAt = Infinity;
    const here = () => (state[field] && state[field].repo === scope() ? state[field] : null);
    /** 今のリビジョンで読み終えたか（読めなかったときも、そのリビジョンではもう待たない）。質問を持たない den では true。 */
    function loaded() {
      if (!supported()) return true;
      const got = here();
      const rev = revKey(scope());
      return !!got && (got.rev === rev || (!!got.failed && got.failed.rev === rev));
    }
    function sync() {
      const repo = scope();
      if (!ctx.port || !supported() || !repo) return retryWhen(Infinity);
      const rev = revKey(repo);
      const got = here();
      if (got && got.rev === rev) return retryWhen(Infinity);
      if (reading && reading.rev === rev && reading.repo === repo && reading.link === linkGen) return;
      const f = got && got.failed;
      if (f && f.rev === rev && f.link === linkGen && Date.now() - f.at < RETRY) return retryWhen(f.at + RETRY);
      retryWhen(Infinity);
      read(repo, rev);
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
    async function read(repo, rev) {
      const mine = ++token;
      reading = { token: mine, rev, repo, link: linkGen };
      const started = Date.now();
      let list = null;
      try {
        const r = await ctx.port.call('list_questions', args(repo));
        const payload = r && r.payload;
        if (payload && Array.isArray(payload.personas)) list = payload.personas.flatMap(p => arr(p && p.questions)).filter(isQuestion);
      } catch {
        // 下で読めなかったことを残す
      }
      if (!reading || reading.token !== mine) return;
      reading = null;
      // 読んでいる間に別のリポジトリへ移った
      if (repo !== scope()) return set({});
      const prev = here();
      set({
        [field]: list
          ? { repo, rev, list, failed: null, at: started }
          : { repo, rev: prev ? prev.rev : null, list: prev ? prev.list : null, failed: { rev, at: Date.now(), link: linkGen }, at: prev ? prev.at : null },
      });
    }
    /**
     * カードから答えた・取り下げた質問 q を手元に当てる（リビジョンが上がって読み直すのを待たない）。
     * 送る前に読み始めた list_questions の結果は古い（カードを待ちに戻す）ので当てない。リビジョンが上がったら読み直す。
     */
    function patch(q) {
      token++;
      reading = null;
      const got = here();
      if (q && got && got.list) set({ [field]: { ...got, list: got.list.map(x => (x.id === q.id ? q : x)) } });
    }
    return { here, loaded, sync, patch };
  }

  /** 表示する範囲の質問。人格のページはそのリポジトリ（答え済み・取り下げも）、ホームは全リポジトリ。 */
  const scoped = reader('questions', () => (scopedTo ? scopeRepo || null : ALL), repo => (repo === ALL ? {} : { repo }));
  /** インボックスの質問。全リポジトリの答えを待つものだけ。 */
  const waiting = reader('inbox', () => ALL, () => ({ waiting: true }));
  const questionsHere = scoped.here;
  /** 表示する範囲の質問を、今のリビジョンで読み終えたか。返事待ちの人格を開いて、答えを待つカードを待つのをやめるときに見る（flow.js の toQuestion）。 */
  const questionsLoaded = scoped.loaded;
  /** インボックスの質問を、今のリビジョンで読み終えたか（view-inbox.js）。 */
  const inboxLoaded = waiting.loaded;

  /** 描き直すたびに呼ぶ（panel.js の render）。表示する範囲とインボックスの質問を、今のリビジョンでまだ読めていなければ読む。 */
  function syncQuestions() {
    if (state.link === 'live' && linkWas !== null && linkWas !== 'live') linkGen++;
    linkWas = state.link;
    scoped.sync();
    waiting.sync();
  }

  /**
   * 表示中の人格の質問（番号の順）。答えを待つ質問はいつも出し、答え済みと取り下げは since（流れに会話を出す境）より後に聞いたものと、
   * 一度答えを待つカードとして出したもの（shownWaiting。範囲より前でも、コンソールで答えたカードを消さない）を出す。
   * state.questions と表示中の人格と境が変わったときだけ作り直す。
   */
  const shownWaiting = new Set();
  let ofSeen = null, ofMade = [];
  function questionsShown(since) {
    const here = questionsHere();
    const key = [here, scopedTo, since];
    if (ofSeen && key.every((v, k) => v === ofSeen[k])) return ofMade;
    ofSeen = key;
    ofMade = here && here.list && scopedTo ? here.list.filter(q => q.persona === scopedTo && shows(q, since)) : [];
    for (const q of ofMade) if (q.state === 'waiting') shownWaiting.add(q.id);
    return ofMade;
  }
  const shows = (q, since) => q.state === 'waiting' || q.asked_at >= since || shownWaiting.has(q.id);

  /**
   * ホームのタイムラインに出す、全人格の質問（番号の順）。出し分けは questionsShown と同じ（since はタイムラインの読んだ範囲の境）。
   * ホームにいて、全リポジトリの質問を読めているときだけ。
   */
  let homeSeen = null, homeMade = [];
  function homeQuestions(since) {
    const got = !scopedTo ? questionsHere() : null;
    if (homeSeen && homeSeen[0] === got && homeSeen[1] === since) return homeMade;
    homeSeen = [got, since];
    homeMade = got && got.list ? got.list.filter(q => shows(q, since)) : [];
    for (const q of homeMade) if (q.state === 'waiting') shownWaiting.add(q.id);
    return homeMade;
  }

  /**
   * インボックスに並べる、全人格の答えを待つ質問・承認・連絡。種類を混ぜて、聞いた時刻の新しい順（同じ時刻なら番号の大きい順）。
   * おいとました人格のものは、den が返さなくなるのを待たずに外す（人格の一覧がまだ届いていなければ外さない）。
   * state.inbox と人格の一覧が変わったときだけ作り直す。
   */
  let inboxSeen = null, inboxMade = [];
  function inboxItems() {
    const got = waiting.here();
    if (inboxSeen && inboxSeen[0] === got && inboxSeen[1] === state.personas) return inboxMade;
    inboxSeen = [got, state.personas];
    const known = id => state.phase !== 'ready' || !!byId(id);
    inboxMade = got && got.list ? got.list.filter(q => q.state === 'waiting' && known(q.persona)).sort((a, b) => b.asked_at - a.asked_at || Number(b.id.slice(2)) - Number(a.id.slice(2))) : [];
    return inboxMade;
  }
  /** インボックスの数（答えを待つ質問・承認・連絡）。ドロワーの行と「☰」のバッジに出す。 */
  const inboxCount = () => inboxItems().length;

  /** 「☰」の右上に乗せる、インボックスの数のバッジ。0 なら出さない。読み上げは呼んだ側がボタンの名前に足す（inboxSaid）。 */
  function inboxBadge() {
    const n = inboxCount();
    return n ? html`<span class="ibadge mbadge" aria-hidden="true">${n > 99 ? '99+' : n}</span>` : '';
  }
  /** 「☰」の読み上げ名に足す、インボックスの数。0 なら空。 */
  const inboxSaid = () => {
    const n = inboxCount();
    return n ? `（インボックス ${n} 件）` : '';
  };

  /** den につながっているか（インターフェースがあり、変化の通知がつながっている）。 */
  const linked = () => !!ctx.port && state.link === 'live';

  /** カードの選択肢か「承認」を押した。すぐ answer_question で答え、返った質問を手元に当てる（リビジョンが上がって読み直すのを待たない）。 */
  const answer = (id, n) => send(id, 'answer_question', { id, choice: n }, kindOfId(id) === 'approval' ? '承認' : '答え');

  /** カードの「取り下げる」を押したか、連絡を片付けた。dismiss_question で取り下げ、返った質問を手元に当てる。 */
  const dismiss = id => send(id, 'dismiss_question', { id }, kindOfId(id) === 'notice' ? '片付け' : '取り下げ');

  const kindOfId = id => {
    const find = got => (got && got.list ? got.list.find(q => q.id === id) : null);
    return kindOf(find(questionsHere()) || find(waiting.here()));
  };

  /** カードから den に送る（答えと取り下げ）。what は通知に出す、送るものの名前。送れたら true。 */
  async function send(id, tool, args, what) {
    if (state.questionBusy) return false;
    if (!linked()) { ctx.toast(sendFailed({ code: 'no_port' }, what)); return false; }
    set({ questionBusy: id });
    try {
      const r = await ctx.port.call(tool, args);
      const q = r && r.payload && r.payload.question;
      // 表示する範囲とインボックスの両方に当てる（インボックスでは答えを待たなくなったので消える）
      scoped.patch(isQuestion(q) ? q : null);
      waiting.patch(isQuestion(q) ? q : null);
      return true;
    } catch (error) {
      ctx.toast(sendFailed(error || {}, what));
      return false;
    } finally {
      set({ questionBusy: null, questionDismiss: null });
    }
  }
  function sendFailed(error, what) {
    switch (error.code) {
      case 'needs_reauth': return 'ログインが切れました。ログインし直してください';
      case 'no_port': return `den につながっていないので、${what}を送れませんでした。時間をおいて、もう一度試してください`;
      case 'server_unavailable':
      case 'upstream_error': return `${what}を送れたか確かめられませんでした。質問の状態を確認してください`;
      default: return error.message ? `${what}を送れませんでした。${error.message}` : `${what}を送れませんでした`;
    }
  }

  /**
   * 「取り下げる」に広げている間に、その「取り下げる」の外を押したら ✕ に戻す（取り下げを送っている間は戻さない）。
   * 押下はそのまま通す。ほかの押下の処理が先に戻っても戻せるよう、panel.js の押下の頭で呼ぶ。
   */
  function dismissOutside(e) {
    const id = state.questionDismiss;
    if (!id || state.questionBusy) return;
    const go = e.target.closest('.q [data-q-dismiss-go]');
    if (!go || go.dataset.qDismissGo !== id) set({ questionDismiss: null });
  }

  /** 「チャットで答える」を押した。リンクはそのまま開き、`#q12 ` をクリップボードにコピーして知らせる。 */
  function copyRef(id) {
    const text = `${id} `;
    const done = () => ctx.toast(`${id} をコピーしました`);
    // コピーできなくても、リンクは開く（通知だけ出す）
    const failed = () => ctx.toast(`${id} をコピーできませんでした`);
    try {
      const p = navigator.clipboard && navigator.clipboard.writeText(text);
      if (p && p.then) p.then(done, failed);
      else failed();
    } catch {
      failed();
    }
  }

  /**
   * カードの上の押下。✕・「取り下げる」・選択肢・「承認」・「チャットで答える」を受け持つ。受け持ったら true。
   * 「取り下げる」に広げている間に外を押したら ✕ に戻すのは、panel.js の押下の頭（dismissOutside）。
   */
  function questionsClick(e) {
    // 連絡のカードを払った指に続いて来た click は捨てる
    if (swallowClick && e.detail !== 0 && e.target.closest('.q')) {
      swallowClick = false;
      return true;
    }
    const go = e.target.closest('.q [data-q-dismiss-go]');
    if (go) {
      if (go.getAttribute('aria-disabled') !== 'true') dismiss(go.dataset.qDismissGo);
      return true;
    }
    const x = e.target.closest('.q [data-q-dismiss]');
    if (x) {
      if (x.getAttribute('aria-disabled') !== 'true') {
        set({ questionDismiss: x.dataset.qDismiss });
        // 広げた「取り下げる」に、押した ✕ のフォーカスを移す（キーボードで続けて押せるように）
        requestAnimationFrame(() => {
          const b = document.querySelector(`.q [data-q-dismiss-go="${CSS.escape(x.dataset.qDismiss)}"]`);
          if (b) b.focus();
        });
      }
      return true;
    }
    const chat = e.target.closest('.q [data-q-chat]');
    if (chat) {
      if (chat.tagName === 'A') copyRef(chat.dataset.qChat);
      return true;
    }
    const pick = e.target.closest('.q [data-q-choice]');
    if (pick) {
      if (pick.getAttribute('aria-disabled') !== 'true') answer(pick.dataset.q, Number(pick.dataset.qChoice));
      return true;
    }
    return false;
  }

  /* ---------- 連絡のカードを払って片付ける ----------
     答えを待つ連絡のカード（.q.notice.wait）に触れて横に SLOP 動かし、横の動きが縦の DIRECTION 倍を超えたら払い始める（縦ならスクロールに任せる）。
     払っている間はカードを指についてずらし、離したときにカードの幅の FAR を超えていれば、外へ滑らせて dismiss_question で片付ける。届かなければ戻す。
     片付けられなかったら（通知を出す）カードを戻す。ログを払って隣の人格へ移る操作（persona-swipe.js）は、連絡のカードの上では始めない。
     払えるのは指とペンだけ（マウスで横になぞると文を選ぶので、払いとみなさない）。連絡のカードにボタンは出さない。 */
  const SLOP = 10, DIRECTION = 1.5, FAR = 0.35;
  const SLIDE = { duration: 180, easing: 'ease-out' };
  let swipe = null; // { pid, el, id, x0, y0, active, dx, z }
  let swallowClick = false;
  /** 払える連絡のカード（片付けを送っている間と、den につながっていない間は払えない）。 */
  const swipeCard = t => {
    const el = t && t.closest ? t.closest('.q.notice.wait[data-qid]') : null;
    return el && !t.closest('button, a') && linked() && !state.questionBusy ? el : null;
  };
  function noteDown(e) {
    swallowClick = false;
    if (swipe || !e.isPrimary || e.pointerType === 'mouse') return;
    const el = swipeCard(e.target);
    if (!el) return;
    swipe = { pid: e.pointerId, el, id: el.dataset.qid, x0: e.clientX, y0: e.clientY, active: false, dx: 0, z: cssZoom() };
  }
  function noteMove(e) {
    const s = swipe;
    if (!s || e.pointerId !== s.pid) return;
    const dx = e.clientX - s.x0, dy = e.clientY - s.y0;
    if (!s.active) {
      if (Math.abs(dx) < SLOP && Math.abs(dy) < SLOP) return;
      if (Math.abs(dx) < Math.abs(dy) * DIRECTION || !s.el.isConnected) { swipe = null; return; }
      s.active = true;
      s.el.getAnimations().forEach(a => a.cancel());
      s.el.classList.add('swiping');
      try { s.el.setPointerCapture(e.pointerId); } catch { /* 取れなくても document で受ける */ }
    }
    s.dx = dx;
    const w = s.el.offsetWidth || 1;
    s.el.style.transform = `translateX(${dx / s.z}px)`;
    s.el.style.opacity = String(Math.max(0.2, 1 - Math.abs(dx / s.z) / w));
  }
  /** ずらしたカードを元の位置へ戻す。 */
  function settle(el) {
    el.classList.remove('swiping');
    if (!el.isConnected || REDUCED.matches || typeof el.animate !== 'function') { el.style.transform = el.style.opacity = ''; return; }
    const from = { transform: el.style.transform, opacity: el.style.opacity || '1' };
    el.style.transform = el.style.opacity = '';
    el.animate([from, { transform: 'translateX(0)', opacity: 1 }], SLIDE);
  }
  async function noteUp(e) {
    const s = swipe;
    if (!s || e.pointerId !== s.pid) return;
    swipe = null;
    if (!s.active) return;
    // 払った指に続いて来る click（カードの中を押したことになる）を捨てる
    swallowClick = true;
    const w = s.el.offsetWidth || 1;
    if (Math.abs(s.dx / s.z) <= w * FAR) return settle(s.el);
    // 外へ滑らせてから片付ける。片付けられなければ戻す
    const out = `translateX(${Math.sign(s.dx) * (w + 24)}px)`;
    if (!REDUCED.matches && typeof s.el.animate === 'function') {
      await s.el.animate([{ transform: s.el.style.transform, opacity: s.el.style.opacity || '1' }, { transform: out, opacity: 0 }], SLIDE).finished.catch(() => {});
    }
    s.el.style.transform = out;
    s.el.style.opacity = '0';
    const ok = await dismiss(s.id);
    if (!ok) return settle(s.el);
    // 片付けたカードはインボックスから消える。ログとホームでは片付け済みのカードに描き直すので、描き直すまでは隠したままにし（元の色で戻って見せない）、描いた後でずらしたのを戻す
    afterNextRender(() => { s.el.classList.remove('swiping'); s.el.style.transform = s.el.style.opacity = ''; });
  }
  function noteCancel(e) {
    const s = swipe;
    if (!s || e.pointerId !== s.pid) return;
    swipe = null;
    if (s.active) settle(s.el);
  }
  document.addEventListener('pointerdown', noteDown, { passive: true });
  document.addEventListener('pointermove', noteMove, { passive: true });
  document.addEventListener('pointerup', noteUp, { passive: true });
  document.addEventListener('pointercancel', noteCancel, { passive: true });

  /* ---------- 描画: 質問・承認・連絡のカード ---------- */

  /**
   * カード。種類は地の色と見出しで分ける。
   * 質問（答えを待つ）: 見出し「質問 #q12」（右端に ✕）、問い、番号付きの選択肢（押すとすぐ答える）、「チャットで答える ↗」（人格のセッションへのリンク）。
   * 承認（答えを待つ）: 見出し「承認 #q12」（右端に ✕）、問い、下の段の左に「チャットで答える ↗」、右に幅の広い「承認」（選択肢の 1 つ目で答える）。
   * 連絡（答えを待つ）: 見出し「連絡」、文だけ。ボタンは出さず、払って片付ける。
   * 答え済みのカードは、見出しに「・答え済み」（承認は「・承認済み」）、薄い問い、選んだ選択肢だけ（番号付き。承認は番号なし）か「チャットで答えた」と要約。
   * 取り下げのカードは「・取り下げ」と理由。片付けた連絡は「・片付け済み」で、理由は出さない。
   */
  function questionItem({ key, q }) {
    const waiting = q.state === 'waiting';
    const kind = kindOf(q);
    // 「・片付け済み」は利用者が片付けた連絡だけ。人格が取り下げた連絡は、ほかと同じく「・取り下げ」と理由
    const cleared = kind === 'notice' && q.reason === USER_WITHDRAWN;
    const st = q.state === 'answered' ? (kind === 'approval' ? '・承認済み' : '・答え済み') : q.state === 'withdrawn' ? (cleared ? '・片付け済み' : '・取り下げ') : '';
    // 連絡は答えないので、チャットで指す番号を見出しに出さない
    const title = kind === 'notice' ? KIND_LABEL[kind] : `${KIND_LABEL[kind]} ${q.id}`;
    const tail = !waiting || kind === 'notice' ? nothing : dismissView(q);
    const head = html`<div class="qh">${KIND_ICON[kind]}<span>${title}${st ? html`<span class="st">${st}</span>` : nothing}</span>${tail}</div>`;
    const text = html`<p class="qt">${q.text}</p>`;
    let body = nothing;
    if (waiting) body = kind === 'notice' ? nothing : kind === 'approval' ? approveView(q) : html`${choicesView(q)}${chatLink(q)}`;
    else if (q.state === 'answered') body = answerView(q);
    // 利用者が片付けた連絡には理由を出さない
    else if (q.reason && !cleared) body = html`<p class="qwhy">${`取り下げ: ${q.reason}`}</p>`;
    return html`<li class="q ${waiting ? 'wait' : 'done'} ${kind}" data-k="${key}" data-qid="${q.id}">${head}${text}${body}</li>`;
  }

  function choicesView(q) {
    const choices = arr(q.choices).filter(c => typeof c === 'string');
    if (!choices.length) return nothing;
    const busy = state.questionBusy;
    // 答えを送っている間と、den につながっていない間（変化の通知が切れている間も）は押せない形にする
    const off = !!busy || !linked();
    // 人格が勧める選択肢（recommend。1 始まりの番号）は、--accent の枠で囲み、文の上に「おすすめ」を出す。読み上げは文の後に「（おすすめ）」
    const rec = isInt(q.recommend) && q.recommend >= 1 && q.recommend <= choices.length ? q.recommend : null;
    return html`<div class="qch">${choices.map((c, i) => {
      const r = i + 1 === rec;
      return html`<button type="button" class="${r ? 'rec' : nothing}" data-q="${q.id}" data-q-choice="${i + 1}" aria-label="${r ? `${i + 1}. ${c}（おすすめ）` : nothing}" aria-disabled="${off ? 'true' : nothing}" aria-busy="${busy === q.id ? 'true' : nothing}"><span class="n">${`${i + 1}.`}</span><span>${r ? html`<span class="cap" aria-hidden="true">おすすめ</span>` : nothing}${c}</span></button>`;
    })}</div>`;
  }

  /** 承認のカードの下の段。左に「チャットで答える ↗」、右に幅の広い「承認」（選択肢の 1 つ目で答える）。押せない形は選択肢と同じ。 */
  function approveView(q) {
    const busy = state.questionBusy;
    const off = !!busy || !linked();
    return html`<div class="qf qok">${chatAnchor(q)}<button type="button" class="ok" data-q="${q.id}" data-q-choice="1" aria-label="${`承認 ${q.id} を承認する`}" aria-disabled="${off ? 'true' : nothing}" aria-busy="${busy === q.id ? 'true' : nothing}">承認</button></div>`;
  }

  /**
   * 答えを待つ質問と承認の見出しの右端の ✕。押すと「取り下げる」に広げ、それを押すと dismiss_question で取り下げる。
   * 送っている間と、den につながっていない間は、選択肢と同じく押せない形にする。
   */
  function dismissView(q) {
    const busy = state.questionBusy;
    const off = !!busy || !linked();
    const name = `${KIND_LABEL[kindOf(q)]} ${q.id} を取り下げる`;
    if (state.questionDismiss === q.id) {
      return html`<button type="button" class="qwd" data-q-dismiss-go="${q.id}" aria-label="${name}" aria-disabled="${off ? 'true' : nothing}" aria-busy="${busy === q.id ? 'true' : nothing}">取り下げる</button>`;
    }
    return html`<button type="button" class="qx" data-q-dismiss="${q.id}" aria-label="${`${name}…`}" title="取り下げる" aria-disabled="${off ? 'true' : nothing}">${CLOSE_SVG}</button>`;
  }

  /** 「チャットで答える ↗」。人格のセッションの URL がなければ押せない形にする。 */
  function chatAnchor(q) {
    const p = byId(q.persona);
    const url = p ? httpUrl(p.session_url) : null;
    const body = html`<span>チャットで答える</span>${EXT_SVG}`;
    return url
      ? html`<a href="${url}" target="_blank" rel="noopener" data-q-chat="${q.id}">${body}</a>`
      : html`<button type="button" data-q-chat="${q.id}" disabled>${body}</button>`;
  }
  const chatLink = q => html`<div class="qf">${chatAnchor(q)}</div>`;

  /** 答え。チャットで答えた（要約の文がある）なら「チャットで答えた」と要約、選択肢で答えたなら選んだ選択肢だけを番号付きで出す（承認は番号なし）。 */
  function answerView(q) {
    const a = q.answer || {};
    if (typeof a.text === 'string' && a.text) return html`<div class="qans">${CHECK_SVG}<span>チャットで答えた<small>${a.text}</small></span></div>`;
    if (typeof a.choice !== 'string') return nothing;
    const n = arr(q.choices).indexOf(a.choice);
    // 承認は選択肢が「承認」の 1 つだけなので、番号を付けない
    const numbered = n >= 0 && kindOf(q) !== 'approval';
    return html`<div class="qans">${CHECK_SVG}${numbered ? html`<span class="n">${`${n + 1}.`}</span>` : nothing}<span>${a.choice}</span></div>`;
  }

  return { syncQuestions, questionsLoaded, inboxLoaded, questionsShown, homeQuestions, inboxItems, inboxCount, inboxBadge, inboxSaid, questionsClick, dismissOutside, questionItem };
}
