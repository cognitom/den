// コンソールの、人格から利用者への質問（list_questions）の読み込みと、ログの流れに出す質問のカードの描画と、カードからの答え（answer_question）と、カードからの取り下げ（dismiss_question）。
// 文脈（ctx）を受けて関数を返す。den を呼ぶインターフェース（port）と通知（toast）は、使うときに ctx から読む。
//
// 質問はリポジトリごとに 1 回読み（list_questions(repo)）、表示中の人格の質問を流れに出す（view-stream.js の streamItems）。
// 読み直すのは、表示中のリポジトリの質問のリビジョン（list_personas の daemon.questions_rev）が変わったとき。リビジョンを返さない den（質問を持たない den）では読まない。
// ホーム（表示する人格がいないコンソール）では、全リポジトリの質問を 1 回で読み（list_questions を repo なしで）、questions_rev のどれかが変わったら読み直す。
// カードはタイムライン（home.js）に、質問した人格の段に出す（#656）。
import { html, nothing } from 'lit-html';
import { arr } from './apply.js';
import { byId, httpUrl, scopeRepo, scopedTo, set, state } from './common.js';
import { CLOSE_SVG, EXT_SVG, QUESTION_SVG as Q_SVG } from './icons.js';

/** ホームで読んだ質問の、state.questions.repo の値（全リポジトリ）。リポジトリの短縮名とは重ならない。 */
const HOME = '*';

/** 答えのマーク（✓）。カードの見出しのアイコン（丸の中の ?）は icons.js の QUESTION_SVG。 */
const CHECK_SVG = html`<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3.5 8.5l3 3 6-7"/></svg>`;

const isInt = v => Number.isSafeInteger(v);
const isQuestion = q => q && typeof q.id === 'string' && /^#q\d+$/.test(q.id) && typeof q.text === 'string' && typeof q.persona === 'string' && isInt(q.asked_at);

export function createQuestions(ctx) {
  /*
   * state.questions は { repo, rev, list, failed }。repo は読んだリポジトリの短縮名、rev と list は最後に読めたときのリビジョンの鍵（revKey）と質問の並び
   * （まだ読めていなければ null）。failed は最後の読みが失敗したときの { rev, at, link }（読めたら null）。同じリビジョンで読めなかったら、RETRY たつか、
   * 変化の通知をつなぎ直すまで読み直さない。別のリポジトリへ移ったら捨てる（questionsHere）。
   * state.questionBusy は、カードの選択肢か、カードの「取り下げる」を押して answer_question か dismiss_question を呼んでいる質問の id（呼んでいなければ null）。
   * state.questionDismiss は、見出しの ✕ を押して「取り下げる」に広げている質問の id（広げていなければ null）。
   */
  const RETRY = Number(window.DEN_QUESTIONS_RETRY) || 30e3;
  /** 読む範囲。人格のページはそのリポジトリの短縮名、ホーム（表示する人格がいない）は全リポジトリ（HOME）。 */
  const scopeKey = () => (scopedTo ? scopeRepo : HOME);
  const revKey = () => {
    const d = state.daemon;
    const revs = (d && d.questions_rev) || {};
    const at = d && d.started_at;
    if (scopeKey() === HOME) return `${at}:${JSON.stringify(Object.keys(revs).sort().map(k => [k, isInt(revs[k]) ? revs[k] : 0]))}`;
    const r = revs[scopeKey()];
    return `${at}:${isInt(r) ? r : 0}`;
  };
  /** den が質問を持つか（一覧の daemon に questions_rev がある）。 */
  const supported = () => !!(state.daemon && state.daemon.questions_rev && typeof state.daemon.questions_rev === 'object');
  const questionsHere = () => (state.questions && state.questions.repo === scopeKey() ? state.questions : null);

  /**
   * 表示中のリポジトリの質問を、今のリビジョンで読み終えたか（読めなかったときも、そのリビジョンではもう待たない）。質問を持たない den では true。
   * 返事待ちの人格を開いて、答えを待つカードを待つのをやめるときに見る（flow.js の toQuestion）。
   */
  function questionsLoaded() {
    if (!supported()) return true;
    const got = questionsHere();
    const rev = revKey();
    return !!got && (got.rev === rev || (!!got.failed && got.failed.rev === rev));
  }

  // 読んでいる途中の読み { token, rev, repo, link }。最後に始めた読みの結果だけを当てる
  let reading = null, token = 0;
  // 変化の通知をつなぎ直した回数。つなぎ直したら、読めなかった質問を待たずに読み直す
  let linkGen = 0, linkWas = null;
  let retryTimer = null, retryAt = Infinity;

  /** 描き直すたびに呼ぶ（panel.js の render）。表示中のリポジトリの質問を、今のリビジョンでまだ読めていなければ読む。 */
  function syncQuestions() {
    if (state.link === 'live' && linkWas !== null && linkWas !== 'live') linkGen++;
    linkWas = state.link;
    const repo = scopeKey();
    if (!ctx.port || !supported() || !repo) return retryWhen(Infinity);
    const rev = revKey();
    const got = questionsHere();
    if (got && got.rev === rev) return retryWhen(Infinity);
    if (reading && reading.rev === rev && reading.repo === repo && reading.link === linkGen) return;
    const f = got && got.failed;
    if (f && f.rev === rev && f.link === linkGen && Date.now() - f.at < RETRY) return retryWhen(f.at + RETRY);
    retryWhen(Infinity);
    readQuestions(repo, rev);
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

  async function readQuestions(repo, rev) {
    const mine = ++token;
    reading = { token: mine, rev, repo, link: linkGen };
    let list = null;
    try {
      // ホームでは repo を省いて全リポジトリの質問を読む
      const r = await ctx.port.call('list_questions', repo === HOME ? {} : { repo });
      const payload = r && r.payload;
      if (payload && Array.isArray(payload.personas)) list = payload.personas.flatMap(p => arr(p && p.questions)).filter(isQuestion);
    } catch {
      // 下で読めなかったことを残す
    }
    if (!reading || reading.token !== mine) return;
    reading = null;
    // 読んでいる間に別のリポジトリへ移った
    if (repo !== scopeKey()) return set({});
    const prev = questionsHere();
    set({
      questions: list
        ? { repo, rev, list, failed: null }
        : { repo, rev: prev ? prev.rev : null, list: prev ? prev.list : null, failed: { rev, at: Date.now(), link: linkGen } },
    });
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
    ofMade = here && here.list ? here.list.filter(q => q.persona === scopedTo && shows(q, since)) : [];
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

  /** den につながっているか（インターフェースがあり、変化の通知がつながっている）。 */
  const linked = () => !!ctx.port && state.link === 'live';

  /** カードの選択肢を押した。すぐ answer_question で答え、返った質問を手元に当てる（リビジョンが上がって読み直すのを待たない）。 */
  const answer = (id, n) => send(id, 'answer_question', { id, choice: n }, '答え');

  /** カードの「取り下げる」を押した。dismiss_question で取り下げ、返った質問を手元に当てる。 */
  const dismiss = id => send(id, 'dismiss_question', { id }, '取り下げ');

  /** カードから den に送る（答えと取り下げ）。what は通知に出す、送るものの名前。 */
  async function send(id, tool, args, what) {
    if (state.questionBusy) return;
    if (!linked()) return ctx.toast(sendFailed({ code: 'no_port' }, what));
    const repo = scopeKey();
    set({ questionBusy: id });
    try {
      const r = await ctx.port.call(tool, args);
      const q = r && r.payload && r.payload.question;
      // 送る前に読み始めた list_questions の結果は古い（カードを待ちに戻す）ので当てない。リビジョンが上がったら読み直す
      token++;
      reading = null;
      const here = questionsHere();
      if (isQuestion(q) && here && here.repo === repo && here.list) set({ questions: { ...here, list: here.list.map(x => (x.id === q.id ? q : x)) } });
    } catch (error) {
      ctx.toast(sendFailed(error || {}, what));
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
   * カードの上の押下。✕・「取り下げる」・選択肢・「チャットで答える」を受け持つ。受け持ったら true。
   * 「取り下げる」に広げている間に外を押したら ✕ に戻すのは、panel.js の押下の頭（dismissOutside）。
   */
  function questionsClick(e) {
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

  /* ---------- 描画: ログの流れの質問のカード ---------- */

  /**
   * 質問のカード。答えを待つカードは、見出し「質問 #q12」（右端に ✕）、問い、番号付きの選択肢（押すとすぐ答える）、「チャットで答える ↗」（人格のセッションへのリンク）。
   * 答え済みのカードは、見出しに「・答え済み」、薄い問い、選んだ選択肢だけ（番号付き）か「チャットで答えた」と要約。取り下げのカードは「・取り下げ」と理由。
   */
  function questionItem({ key, q }) {
    const waiting = q.state === 'waiting';
    const st = q.state === 'answered' ? '・答え済み' : q.state === 'withdrawn' ? '・取り下げ' : '';
    const head = html`<div class="qh">${Q_SVG}<span>${`質問 ${q.id}`}${st ? html`<span class="st">${st}</span>` : nothing}</span>${waiting ? dismissView(q) : nothing}</div>`;
    const text = html`<p class="qt">${q.text}</p>`;
    let body = nothing;
    if (waiting) body = html`${choicesView(q)}${chatLink(q)}`;
    else if (q.state === 'answered') body = answerView(q);
    else if (q.reason) body = html`<p class="qwhy">${`取り下げ: ${q.reason}`}</p>`;
    return html`<li class="q ${waiting ? 'wait' : 'done'}" data-k="${key}" data-qid="${q.id}">${head}${text}${body}</li>`;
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

  /**
   * 答えを待つカードの見出しの右端の ✕。押すと「取り下げる」に広げ、それを押すと dismiss_question で取り下げる。
   * 送っている間と、den につながっていない間は、選択肢と同じく押せない形にする。
   */
  function dismissView(q) {
    const busy = state.questionBusy;
    const off = !!busy || !linked();
    if (state.questionDismiss === q.id) {
      return html`<button type="button" class="qwd" data-q-dismiss-go="${q.id}" aria-label="${`質問 ${q.id} を取り下げる`}" aria-disabled="${off ? 'true' : nothing}" aria-busy="${busy === q.id ? 'true' : nothing}">取り下げる</button>`;
    }
    return html`<button type="button" class="qx" data-q-dismiss="${q.id}" aria-label="${`質問 ${q.id} を取り下げる…`}" title="取り下げる" aria-disabled="${off ? 'true' : nothing}">${CLOSE_SVG}</button>`;
  }

  /** 「チャットで答える ↗」。人格のセッションの URL がなければ押せない形にする。 */
  function chatLink(q) {
    const p = byId(q.persona);
    const url = p ? httpUrl(p.session_url) : null;
    const body = html`<span>チャットで答える</span>${EXT_SVG}`;
    return html`<div class="qf">${url
      ? html`<a href="${url}" target="_blank" rel="noopener" data-q-chat="${q.id}">${body}</a>`
      : html`<button type="button" data-q-chat="${q.id}" disabled>${body}</button>`}</div>`;
  }

  /** 答え。チャットで答えた（要約の文がある）なら「チャットで答えた」と要約、選択肢で答えたなら選んだ選択肢だけを番号付きで出す。 */
  function answerView(q) {
    const a = q.answer || {};
    if (typeof a.text === 'string' && a.text) return html`<div class="qans">${CHECK_SVG}<span>チャットで答えた<small>${a.text}</small></span></div>`;
    if (typeof a.choice !== 'string') return nothing;
    const n = arr(q.choices).indexOf(a.choice);
    return html`<div class="qans">${CHECK_SVG}${n >= 0 ? html`<span class="n">${`${n + 1}.`}</span>` : nothing}<span>${a.choice}</span></div>`;
  }

  return { syncQuestions, questionsLoaded, questionsShown, homeQuestions, questionsClick, dismissOutside, questionItem };
}
