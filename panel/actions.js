// コンソールの、操作とマージ権と担当を増やす。panel/panel.js から分けた。
// 文脈（ctx）を受けて関数を返す。開いた後に決まるインターフェース（port）と、ほかのモジュールの関数（通知、読み直し）は、使うときに ctx から読む。
import { applyMerge, applyStep, arr, clearMergeError, externalOf, flaggedOf, holderAt, settleFlags, laterOf, mergeHolders, mergeOf, mergeRec, normMerge, ownerOf, sameMerge, startMerge, startStep, stepMerge, talkMessages } from './apply.js';
import { $, EMPTY_DRAFT, afterNextRender, byId, focusSplitName, fullName, gkey, isBusy, label, membersOf, named, personaName, scopeRepo, scopedTo, set, shown, splitsOf, state } from './common.js';

export function createActions(ctx) {

  /* ---------- 操作 ---------- */
  function actionFailed(error, what) {
    switch (error.code) {
      case 'tool_error': return error.message || `${what}に失敗しました`;
      case 'server_unavailable':
      case 'upstream_error': return `${what}の結果を確かめられませんでした。一覧で状態を確認してください`;
      case 'needs_reauth': return 'ログインが切れました。ログインし直してください';
      case 'no_port': return `den につながっていないので、${what}をできませんでした。時間をおいて、もう一度試してください`;
      default: return error.message || `${what}に失敗しました`;
    }
  }

  /** 呼んでいる人格の操作（人格の id → { tool, promise }）。ほかの所（サポートの開き方。support.js）が、同じ操作の終わりを待てるように持つ。 */
  const running = new Map();

  /**
   * 人格のツールを呼ぶ。呼んでいる間はその人格を busy にし（ほかの操作のボタンを押せなくする）、約束を running に持つ。レスポンスの payload を返し、失敗は投げる（知らせない）。
   * もう busy なら呼ばずに null を返す。インターフェースがなければ（den につながる前）no_port で断る。
   */
  function run(tool, id, input) {
    if (isBusy(id)) return null;
    set({ busy: new Set(state.busy).add(id) });
    const promise = (async () => {
      try {
        if (!ctx.port) throw { code: 'no_port', message: 'den につながっていません' };
        return (await ctx.port.call(tool, input)).payload || {};
      } finally {
        running.delete(id);
        const busy = new Set(state.busy);
        busy.delete(id);
        set({ busy });
      }
    })();
    running.set(id, { tool, promise });
    return promise;
  }

  /** 人格 id で呼んでいる tool の操作の約束。呼んでいなければ null。 */
  const runningOf = (id, tool) => {
    const r = running.get(id);
    return r && r.tool === tool ? r.promise : null;
  };

  /** 人格を操作する。ツールを呼び、結果を知らせる。変わった内容は den が送ってくる。操作の間はその人格を busy にする（run）。 */
  async function act(tool, id, input, what, done) {
    const call = run(tool, id, input);
    if (!call) return null;
    try {
      const payload = await call;
      ctx.toast(done);
      return payload;
    } catch (error) {
      ctx.toast(actionFailed(error, what));
      return null;
    }
  }

  /** 人格の操作のツールと、失敗したときの言葉と、終えたときの通知。 */
  const PERSONA_ACTS = {
    // エラーの人格も turn_on で戻す（den が止めてから起動し直す）。そのときは「オンにし直しています」
    turn_on: { what: 'オンにする操作', done: (name, p) => p.state === 'error' ? `${name} をオンにし直しています` : `${name} をオンにしています` },
    turn_off: { what: 'オフにする操作', done: name => `${name} をオフにしました` },
    // ひと眠りは頼むだけ（人格が作業の切れ目で眠る）。確かめずに送る
    ask_nap: { what: 'ひと眠りの声かけ', done: name => `${name} に、ひと眠りの声をかけました` },
    retire: { what: 'おいとま', done: name => `${name} がおいとましました` },
  };

  /** 人格の操作（ひと眠り・オンにする・オフにする・おいとま）。人格のメニューと、ドロワーの電源のボタンから呼ぶ。 */
  function personaAct(kind, id) {
    const p = shown(id), a = PERSONA_ACTS[kind];
    if (!p || !a) return Promise.resolve(null);
    return act(kind, id, { id }, a.what, a.done(fullName(p), p));
  }

  /**
   * 人格のメニューの「モデル」のサブメニューで選んだ。model は MODELS の別名か ''（既定）。今の指定と同じなら呼ばない。
   * 次のひと眠りから効く。選んだだけで済むので、終えても通知は出さず、失敗したときだけ知らせる。
   */
  async function setModel(id, model) {
    const p = shown(id);
    if (!p || (p.model ?? '') === model) return null;
    const call = run('set_model', id, { id, model: model || null });
    if (!call) return null;
    try {
      return await call;
    } catch (error) {
      ctx.toast(actionFailed(error, 'モデルの変更'));
      return null;
    }
  }

  /**
   * ドロワーの行をずらして出した電源のボタンを押した。押したら行を戻す（キーで押したときも）。
   * 押した後は状態が変わる（接続中の行にはボタンがない）ので、開いたフラグを残さない。フォーカスは行の名前のリンクへ移す（キーで続けて移れるように）。
   */
  async function swipePower(kind, id) {
    const b = $(`pw-${id}`);
    const focused = b && document.activeElement === b;
    if (state.drawerSwipeOpen === id) set({ drawerSwipeOpen: null });
    if (focused) {
      const link = b.parentElement.querySelector('.plink');
      if (link) link.focus({ preventScroll: true }); else b.blur();
    }
    await personaAct(kind, id);
  }

  /* ---------- マージ権 ----------
     記録と、rev・den の起動時刻による合わせ方は apply.js。ここでは呼んで set するだけ。 */
  /**
   * マージ権を変えられないか。set_merge を呼んでいる間と、同じ人格でほかの操作（オフにするなど）をしている間と、
   * イシューのタブでずらして出したボタンの足し外し（引き継ぐの 2 回の呼び出しの間も）が終わるまで。
   */
  const mergeLocked = id => state.swipeBusy !== null || !!mergeRec(state.merges, id).sending || isBusy(id);

  const mergeFailed = error => actionFailed(error, 'マージ権の変更');

  /**
   * マージ権を変える。切り替えのボタンからは mode だけを見て、同じなら送らない（「イシュー」を押し直しても指定を消さない）。
   * 「なし」「すべて」は issues を空で、「イシュー」に切り替えるときも空で送る。
   * 送らずに終わったときも描き直す。失敗の理由は、見出しのカードのマージ権の段の下に出す。
   */
  async function changeMerge(id, mode, issues, byMode) {
    const p = shown(id);
    if (!p || mergeLocked(id)) return set({});
    const now = mergeOf(state.merges, p);
    const next = normMerge({ mode, issues });
    if (byMode ? now.mode === next.mode : sameMerge(now, next)) return set(clearMergeError(state, id));
    set(startMerge(state, id, next));
    let outcome;
    try {
      outcome = { merge: (await ctx.port.call('set_merge', { id, mode: next.mode, issues: next.issues })).payload };
    } catch (error) {
      outcome = { error: mergeFailed(error || {}) };
    }
    // 通信の途中で切れても、den で変更が通っていれば、den が変わった一覧を送ってくる
    set(applyMerge(state, id, outcome));
  }

  /**
   * 人格のマージ権に issue n を 1 件足す（kind が add）か外す（remove）。den の今の値に対して足し外しする（set_merge の add_issue・remove_issue）。
   * 呼んでいる間は、手元の値に当てた値を出す。失敗の理由は記録に残さず、返す（通知に出すのは呼んだ側）。成功したら空の文。
   * 見出しのカードの段の下に出ている前の理由は、そのまま残す。
   */
  async function stepMergeCall(id, kind, n) {
    const p = shown(id);
    if (!p) return 'マージ権を変えられませんでした';
    set(startStep(state, id, stepMerge(mergeOf(state.merges, p), kind, n)));
    let outcome;
    try {
      outcome = { merge: (await ctx.port.call('set_merge', { id, [kind === 'add' ? 'add_issue' : 'remove_issue']: n })).payload };
    } catch (error) {
      outcome = { error: mergeFailed(error || {}) };
    }
    set(applyStep(state, id, outcome));
    return outcome.error || '';
  }

  /**
   * ずらしたボタンを押し終えた後に開いておく行。キーで押したとき（keep）は押した行を開いたまま。
   * ほかは押した行を戻すが、呼んでいる間に別の行を開いていたら、その行は開いたままにする。
   */
  const closedAfter = (n, keep) => keep ? n : state.swipeOpen === n ? null : state.swipeOpen;

  /**
   * 指やマウスで押し終えて行を戻すときは、押したボタン（id）に残ったフォーカスを外す。
   * 隠れたボタンにフォーカスを残すと、ウィンドウやアプリに戻ったときにまたフォーカスが来て行が開き、Enter で見えない操作もできてしまう。
   */
  const dropFocus = (id) => {
    const b = $(id);
    if (b && document.activeElement === b) b.blur();
  };

  /** 人格 q から見た issue n の持ち主（apply.js の mergeHolders）。 */
  const holdersOf = (p, q, n) => holderAt(mergeHolders(state.merges, membersOf(p.repo), q), n);

  /** ずらして出したボタンを押せないか。付ける相手か引き継ぐ相手のマージ権を変えられない間（ずらしたボタンを押している間を含む）。 */
  const swipeLocked = (q, h) => mergeLocked(q.id) || h.others.some(x => mergeLocked(x.id));

  /**
   * イシューのタブで作業中の行をずらして出したマージ権のボタンを押した。付ける相手（q）は issue の受け持ちの人格で、q から見た持ち主で内容が変わる。
   * - 誰も持っていない: q のマージ権に足す。「なし」「すべて」からは、その issue だけの「イシュー」になる。
   * - q が持っている: 外す。0 件になったら「なし」になる。
   * - ほかの人格が持っている: q に足してから、その人格から外す。足せなければ外さない。
   *   外せなければ「#n は <相手> にも残っています」と知らせる（どちらにもないより、両方に残るほうが安全）。
   * 押している間は、ずらしたボタンと見出しのカードの切り替えを押せなくする（state.swipeBusy）。失敗は通知だけに出す。
   * 終わったら行を戻し、押したボタンのフォーカスを外す。キーで押したとき（keep）は行を開いたままにし、フォーカスを新しい内容のボタンに残す。
   */
  async function swipeMerge(n, keep) {
    const p = scopedTo && shown(scopedTo);
    if (!p) return;
    // 作業中に入った PR の行（#721）も同じ。issue と PR の番号は重ならない
    const issue = state.work && [...arr(state.work.issues), ...arr(state.work.pulls)].find(i => i && i.number === n);
    const o = issue && ownerOf(state, issue);
    const q = !o || o.id === p.id ? p : byId(o.id);
    if (!q) return;
    const h = holdersOf(p, q, n);
    if (swipeLocked(q, h)) return;
    set({ swipeBusy: n });
    // 操作中のフラグは表示中のリポジトリの issue の番号。呼んでいる間に別のリポジトリの人格へ移ったら（フラグは移るときに戻した）、触れない。
    // 開いた行とフォーカスは人格ごとのもの。呼んだ人格を表示しているときだけ書く
    const here = () => scopeRepo === p.repo;
    const mine = () => scopedTo === p.id;
    let error = '';
    try {
      error = await stepMergeCall(q.id, h.mine ? 'remove' : 'add', n);
      if (!error && !h.mine) {
        for (const q of h.others) {
          if (await stepMergeCall(q.id, 'remove', n)) { error = `#${n} は ${personaName(q).said} にも残っています`; break; }
        }
      }
    } finally {
      if (mine()) {
        if (keep) afterNextRender(() => { const b = $(`msw-${n}`); if (b && document.activeElement !== b) b.focus(); });
        else dropFocus(`msw-${n}`);
        set({ swipeBusy: null, swipeOpen: closedAfter(n, keep) });
      } else if (here()) set({ swipeBusy: null });
    }
    if (error) ctx.toast(error);
  }

  /**
   * ホームの issue の列の PR の枠のスイッチを押した（#1022）。オーナーの人格 id のマージ権に issue n を足す（on が false のとき）か外す。
   * ほかの人格が持っていても引き継がない（スイッチが見せるのはオーナーのマージ権だけ）。押せない間は何もしない。失敗は通知に出す。
   */
  async function homeMerge(id, n) {
    const p = shown(id);
    if (!p || mergeLocked(id)) return;
    const m = mergeOf(state.merges, p);
    // 「すべて」からは足し外ししない（足すと、その issue だけの「イシュー」に狭まる）
    if (m.mode === 'all') return;
    const on = m.mode === 'issues' && m.issues.includes(n);
    const error = await stepMergeCall(id, on ? 'remove' : 'add', n);
    if (error) ctx.toast(error);
  }

  const laterFailed = error => actionFailed(error, '「要検討」の変更');
  const acceptFailed = error => actionFailed(error, '受け入れ');
  const reviewFailed = error => actionFailed(error, '検討の依頼');

  /**
   * イシューのタブで Ready の行をずらして出した「要検討」を押した。フラグを付ける（set_later の later: true）。コンソールからは外さない（外すのは人格の set_later）。
   * 呼んでいる間から押した値を出し（行は一覧の下のまとまりへ移る）、list_work のリビジョンが追いつくまで当てる（apply.js の laterOf）。
   * 失敗したら押した値を外し（押す前の値があれば戻し）、通知に出す。終わったら行を戻す。
   * 指やマウスで押したときは、押したボタンのフォーカスを外す。キーで押したとき（keep）は、フォーカスを移った先の行のリンクに置く
   * （リンクのない行なら行の外へ出す。view-work.js の restoreRowFocus。同じ位置の「検討」に置くと続けて頼めてしまう）。
   */
  function swipeLater(n, keep) {
    const issue = state.work && arr(state.work.issues).find(i => i.number === n);
    if (!issue || laterOf(state, issue)) return;
    // 受け入れた値が list_work に届く前（list_work ではまだ「外から」）なら、受け入れた値を引き継ぐ。外すと行が「外から」へ跳ね戻る
    const accepted = issue.external === true && !externalOf(state, issue);
    return swipeIssue(n, keep, { later: true, rev: null, ...(accepted ? { accepted } : {}) }, p => ctx.port.call('set_later', { repo: p.repo, issue: n, later: true }), laterFailed, `lsw-${n}`);
  }

  /**
   * イシューのタブで「外から」の行をずらして出した「受け入れ」を押した（accept_issue）。
   * 呼んでいる間から受け入れた値を出し（行は Ready のまとまりへ移る）、list_work のリビジョンが追いつくまで当てる（apply.js の externalOf）。
   * 終わり方は swipeLater と同じ。移った先の行には「受け入れ」はないので、キーで押したときのフォーカスは「要検討」（lsw-n）に置く。
   */
  function swipeAccept(n, keep) {
    const issue = state.work && arr(state.work.issues).find(i => i.number === n);
    if (!issue || !externalOf(state, issue)) return;
    return swipeIssue(n, keep, { later: false, rev: null, accepted: true }, p => ctx.port.call('accept_issue', { repo: p.repo, issue: n }), acceptFailed, `asw-${n}`);
  }

  const advanceFailed = error => actionFailed(error, 'キューに入れるの');

  /**
   * イシューのタブでイシューの行をずらして出した「進める」を押した（advance_issue）。表示中の人格の作業中の末尾に入れる。
   * 呼んでいる間から入れた値を出し（行は一番上の固定の枠へ移る）、list_work のリビジョンが追いつくまで当てる（apply.js の ownerOf）。
   * 終わり方は swipeLater と同じ。キーで押したときのフォーカスは、移った先の行のマージ権のボタン（msw-n）に置く。
   */
  function swipeAdvance(n, keep) {
    const p = scopedTo && shown(scopedTo);
    const issue = state.work && arr(state.work.issues).find(i => i.number === n);
    if (!p || !issue || ownerOf(state, issue) || laterOf(state, issue) || externalOf(state, issue)) return;
    const owner = { id: p.id, name: fullName(p) };
    // 受け入れた値が list_work に届く前（list_work ではまだ「外から」）なら、受け入れた値を引き継ぐ。外すと行が「外から」へ跳ね戻る
    const accepted = issue.external === true;
    return swipeIssue(n, keep, { later: false, rev: null, owner, ...(accepted ? { accepted } : {}) },q => ctx.port.call('advance_issue', { repo: q.repo, issue: n, persona: q.id }), advanceFailed, `vsw-${n}`);
  }

  /**
   * イシューのタブで「要検討」の行をずらして出した「検討」を押した（request_review）。issue の状態は変えず、行はそのまま。
   * 頼めたら頼んだ人格を、失敗したら理由を通知に出す。押している間と終わり方は swipeLater と同じ（行は移らない）。
   */
  async function swipeReview(n, keep) {
    const p = scopedTo && shown(scopedTo);
    if (!p || state.laterBusy !== null) return;
    set({ laterBusy: n });
    const here = () => scopeRepo === p.repo;
    const mine = () => scopedTo === p.id;
    let text = '';
    try {
      const r = (await ctx.port.call('request_review', { repo: p.repo, issue: n })).payload || {};
      const name = typeof r.persona?.name === 'string' && r.persona.name ? r.persona.name : '人格';
      text = `#${n} の検討を ${name} に頼みました`;
    } catch (e) {
      text = reviewFailed(e || {});
    } finally {
      if (mine()) {
        if (keep) afterNextRender(() => { const b = $(`rsw-${n}`); if (b && document.activeElement !== b) b.focus(); });
        else dropFocus(`rsw-${n}`);
        set({ laterBusy: null, swipeOpen: closedAfter(n, keep) });
      } else if (here()) set({ laterBusy: null });
    }
    ctx.toast(text);
  }

  /** swipeLater・swipeAccept・swipeAdvance の共通。over は呼んでいる間に当てる値（rev は null）、call は den を呼ぶ関数、button は押したボタンの id。 */
  async function swipeIssue(n, keep, over, call, failed, button) {
    const p = scopedTo && shown(scopedTo);
    if (!p || state.laterBusy !== null) return;
    // キーで押したときは、行が別のまとまりへ移ってもフォーカスと開いた形を保つ（view-work.js の keepRowFocus）
    if (keep) {
      ctx.keepRowFocus(n);
      afterNextRender(() => ctx.restoreRowFocus(n, false));
    }
    // 失敗したら、押す前の値（list_work に届く前の受け入れなど）に戻す
    const prev = state.laterOver[n];
    set({ laterBusy: n, laterOver: { ...state.laterOver, [n]: over } });
    // 押した値と操作中のフラグは表示中のリポジトリのフラグ。呼んでいる間に別のリポジトリの人格へ移ったら（フラグは移るときに戻した）、書かない（移った先の issue に当てない）。
    // 開いた行とフォーカスは人格ごとのもの。呼んだ人格を表示しているときだけ書く
    const here = () => scopeRepo === p.repo;
    const mine = () => scopedTo === p.id;
    let error = '';
    try {
      const r = (await call(p)).payload || {};
      if (here()) set({ laterOver: { ...state.laterOver, [n]: { ...over, later: typeof r.later === 'boolean' ? r.later : over.later, rev: Number.isSafeInteger(r.work_rev) ? r.work_rev : 0 } } });
    } catch (e) {
      if (here()) {
        const { [n]: _, ...rest } = state.laterOver;
        set({ laterOver: prev ? { ...rest, [n]: prev } : rest });
      }
      error = failed(e || {});
    } finally {
      if (mine()) {
        if (keep) afterNextRender(() => ctx.restoreRowFocus(n, true));
        else dropFocus(button);
        set({ laterBusy: null, swipeOpen: closedAfter(n, keep) });
      } else if (here()) set({ laterBusy: null });
    }
    if (error) ctx.toast(error);
  }

  /**
   * 吹き出しの長押しのメニューで「要約がおかしい」（flagged が true）か「フラグを外す」（false）を選んだ。要約にフラグを付け外しする（flag_digest）。フラグだけで、内容は添えない。
   * id はメッセージの記録の seq。呼んでいる間から選んだ値を出し、den が返したリビジョンの書き換えが届くまで当てる（apply.js の flaggedOf）。届いたら外す（apply.js の settleFlags）。
   * 今の値と同じなら送らない。呼んでいる間に同じメッセージで選び直しても送らない。失敗したら選ぶ前の値に戻し、通知に出す。
   */
  async function flagDigest(id, flagged) {
    const m = talkMessages(state.events, scopedTo).find(x => x.id === id);
    if (!m || typeof m.digest !== 'string') return;
    const prev = state.flagOver[id];
    if (prev && prev.rev === null) return;
    if (flagged === flaggedOf(state, m)) return;
    set({ flagOver: { ...state.flagOver, [id]: { flagged, rev: null } } });
    try {
      const r = (await ctx.port.call('flag_digest', { message: id, flagged })).payload || {};
      const over = { ...state.flagOver, [id]: { flagged: typeof r.flagged === 'boolean' ? r.flagged : flagged, rev: Number.isSafeInteger(r.rev) ? r.rev : 0 } };
      // そのリビジョンの書き換えがレスポンスより先に届いていれば、すぐ外す
      set({ flagOver: settleFlags(over, state.events) });
    } catch (error) {
      const { [id]: _, ...rest } = state.flagOver;
      set({ flagOver: prev ? { ...rest, [id]: prev } : rest });
      ctx.toast(actionFailed(error || {}, '要約のフラグの変更'));
    }
  }

  /**
   * フォームの名前で担当を増やす。pick は ▾ のメニューで選んだとき { group }（group が undefined ならリポジトリの既定、null は標準のプロファイル）。
   * 左の「担当を増やす」（pick なし）は、リポジトリの既定のグループに増やす。どちらの道も、フォームの引き継ぎ元（fromOf）を from に送る（なしなら省く）。
   * 引き継ぎ元があれば、den は引き継ぎ元に日記を頼み、届いてから担当を起こす（レスポンスは日記を待つ形）。待つ間はドロワーに日記を待つ行を出す（view-shell.js）。
   * そのときはシートをすぐ閉じ（レスポンスを待たない）、頼めたら「「<名前>」を増やします。<引き継ぎ元> に日記を頼みました」と知らせる。
   * 引き継ぎ元がなければ、レスポンスを待ってから、送ったときと同じ回のシートを閉じる。
   */
  async function doSplit(main, pick = undefined) {
    // 送るとき（左を押した・▾ のメニューで選んだ）は、グループと引き継ぎ元のメニューを閉じる
    set({ pickOpen: false, fromOpen: false });
    // ▾ の道は、▾ を押せる間だけ通す（view-team.js の pickBlocked）
    if (pick && ctx.pickBlocked(main)) return;
    const { splitDraft, sheetSeq } = state;
    const name = splitDraft.name.trim();
    if (!name) return splitFailed('担当の名前を入れてください');
    if (membersOf(main.repo).some(m => m.role === name) || splitsOf(main.repo).some(w => w.name === name)) return splitFailed(`「${name}」はもういます。別の名前にしてください`);
    const group = pick ? pick.group : undefined;
    const from = fromOf(main);
    const input = { repo: main.repo, name };
    if (from) input.from = from.id;
    // 既定のグループで増やすときは group を送らない。den がリポジトリの既定を使う
    if (group !== undefined) input.group = gkey(group);
    const where = named(group) ? `（${group}）` : '';
    const who = scopedTo;
    if (from) return splitFrom(main, input, name, label(from), who, state.sheetFor);
    const created = await act('split', main.id, input, '担当の追加', `${main.display_name} に「${name}」を増やしました${where}`);
    // 待つ間にシートを開き直した・ほかの人格へ移ったときは、そのシートを閉じない
    const same = state.sheetSeq === sheetSeq && scopedTo === who;
    if (created) {
      // 増やせたら、書きかけの名前が送った名前のままなら、名前と引き継ぎ元を消す（待つ間に打ち直した名前は残す）
      if (scopedTo === who && state.splitDraft.name.trim() === name) set({ splitDraft: { ...EMPTY_DRAFT } });
      // 送ったときと同じ回のシートなら閉じる
      if (same) ctx.setSheet(false);
    }
    // ▾ の道で増やせなかったら、▾ にフォーカスを戻す（選んだ項目はメニューごと隠れる）
    if (!created && pick && same && state.sheetOpen) afterNextRender(() => $('splitPick')?.focus());
  }

  /**
   * 引き継ぎ元から増やす（doSplit の続き）。レスポンスを待たずにシートを閉じ（フォーカスはシートを開いたボタンへ戻る）、頼めたら知らせ、書きかけが送った名前のままなら消す。
   * 断られたら（slots_full・conflict・not_found・unavailable など）、送ったときと同じ人格のままなら、シートを開き直して書きかけ（名前と引き継ぎ元）と理由を出す。
   * sheetFor は、リポジトリと担当の画面から開いたシートのメインの id（開き直すときも同じメインに増やす）。
   * ほかの人格へ移っていれば、またはリポジトリと担当の画面から開いたシートで、その画面をもう閉じていれば、開き直さずに理由を通知に出す。
   */
  async function splitFrom(main, input, name, fromLabel, who, sheetFor) {
    ctx.setSheet(false);
    const call = run('split', main.id, input);
    if (!call) return;
    try {
      await call;
    } catch (error) {
      const text = actionFailed(error || {}, '担当の追加');
      if (scopedTo !== who || (sheetFor && !state.reposOpen)) return ctx.toast(text);
      if (!state.sheetOpen) ctx.setSheet(true, { main: sheetFor });
      return splitFailed(text);
    }
    ctx.toast(`「${name}」を増やします。${fromLabel} に日記を頼みました`);
    if (scopedTo === who && state.splitDraft.name.trim() === name) set({ splitDraft: { ...EMPTY_DRAFT } });
  }

  /**
   * フォームに送れない理由を出し、名前のフィールドにフォーカスする。理由は role="alert" で読み上げる。
   * 同じ文が続いても毎回読み上げるよう、いったん消して描いてから出し直す（要素を作り直す）。
   */
  function splitFailed(text) {
    set({ splitErr: '' });
    afterNextRender(() => set({ splitErr: text }));
    focusSplitName();
  }

  /** シートを閉じたときにフォームを戻す patch。送れない理由を消し、グループと引き継ぎ元のメニューを閉じ、増やす先のメインの指定（sheetFor）を外す。書きかけの名前と引き継ぎ元は残す。 */
  const closedSplit = { splitErr: '', pickOpen: false, fromOpen: false, sheetFor: null };

  /**
   * 引き継ぎ元に選べるか。日記を頼むので、一度でも起動していて（セッションがある）、エラーでなければよい（グループは問わない）。
   * オフラインの人格は den がオンにして頼む。
   */
  const canFrom = p => !!p.session_id && p.state !== 'error';

  /** フォームで選んでいる引き継ぎ元。選べなくなった（一覧から外れた、エラーになった、別のリポジトリ）ら null（「なし」の形に出す）。 */
  const fromOf = main => {
    const id = state.splitDraft.from;
    const p = id ? byId(id) : null;
    return p && p.repo === main.repo && canFrom(p) ? p : null;
  };

  return { actionFailed, run, runningOf, act, personaAct, setModel, swipePower, mergeLocked, changeMerge, swipeLocked, swipeMerge, homeMerge, swipeLater, swipeAdvance, swipeReview, swipeAccept, flagDigest, doSplit, closedSplit, canFrom, fromOf };
}
