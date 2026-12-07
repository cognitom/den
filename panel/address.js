// コンソールのアドレスと履歴。panel/panel.js から分けた。
// 文脈（ctx）を受けて関数を返す。インターフェース（port）は開いた後に決まるので、使うときに ctx から読む。
import { VIEWS, colsShown, detailShown, facesOf, issueShown, scopedTo, set, shown, state, webPage } from './common.js';
import { readAt } from './zoom.js';

/* ---------- アドレスと履歴 ----------
   コンソールの表示の状態をアドレス（/p/<人格の id>?view=<ペイン>&at=<記録の seq>&issue=<issue の番号>）に載せる。
   - view は log・detail・issues・issue（common.js の VIEWS）。1 列では、見せているペイン。ペインを並べる幅では、選んだ組のペイン（log か issues）。
     ただし詳細で記録を選んでいれば detail、そうでなくイシューの詳細で issue を選んでいれば issue（書くだけで、読むときは組を変えない）。
   - at は、詳細で中心にしている記録（人が行か吹き出しを押して選んだもの）。1 列では view が detail のときだけ使う。
   - issue は、イシューの詳細に出している issue（人が行を押して選んだもの）。1 列では view が issue のときだけ使う。
   アドレスを開き直すと、同じペインと同じ詳細の中心、同じ issue で開く。
   履歴に積む（戻るで前の表示に戻す）のは、隠れていた詳細かイシューの詳細を開いたとき（openedByHand。1 列で行を押してその場で替えた）、
   ドロワーか右からのドロワー（3 列の、列にない詳細）を重ねて開いたとき（pushLayer）、人格を切り替えたとき（scopeEntry）。
   それ以外の変わり（タブの切り替え、詳細の中心が決まった・動いた、並べた詳細の issue を替えた）は、描き直した後に今のアドレスを置き換える（syncAddress）。
   ホームのタイムラインから人格のページへ移って詳細を開いたとき（1 列）は、移った項目に back: 'home' を載せ、ヘッダーのバーの「‹」も戻るでホームへ戻す（markBackHome）。
   コンソールが作った履歴の項目には { den: { layer, doc } } を載せる。layer は重ねて開いたもの（'drawer'、右からのドロワーの 'side'、'zoom'、イシューの詳細の 'issue'、
   リポジトリの画面の 'repos'、保存とバックアップの画面の 'store'、コマンドフィルターの画面のカスタムフィルターの 'filter' と標準フィルターの 'filters'、ログフィルターの画面の 'logfilter'、会議と共有のメモリの画面の 'meeting'、
   レポートの画面の 'report' と、1 列でその中身に移った 'reportdoc'。2 列に広げても項目は残す。インボックスの画面の 'inbox'）、doc はページを開くたびに変わるマーク。
   人が閉じたとき（closeByHand）は、今の項目がこのページで積んだその層なら戻るで外し（履歴に閉じた層を残さない）、そうでなければアドレスを置き換える。
   戻る・進む（popstate）では、着いた項目のアドレスと層に表示を合わせる（applyEntry）。コンソールが作っていない項目（ハッシュだけが変わったなど）では、人格のほかは変えない。 */
/** アドレスの issue の番号。正の整数でなければ null。 */
const readIssue = v => (v !== null && /^[1-9]\d{0,9}$/.test(v) ? Number(v) : null);

export function createAddress(ctx) {
  const DOC = Math.random().toString(36).slice(2);
  /**
   * コンソールの履歴の項目。under は、その層を積んだときの下の層の並び（すぐ下から順に。このページで積んだ層の上に積んだときだけ。閉じるときにまとめて戻る数を決める）。
   */
  const entry = (layer, under = []) => ({ den: under.length ? { layer, doc: DOC, under } : { layer, doc: DOC } });
  /** 今の項目の下の層の並び（すぐ下から順に）。このページで積んだものでなければ空。 */
  const underHere = () => {
    const d = history.state && history.state.den;
    return d && d.doc === DOC && Array.isArray(d.under) ? d.under : [];
  };
  /** 今の項目の層。このページで積んだものでなければ null。 */
  const layerHere = () => {
    const d = history.state && history.state.den;
    return d && d.doc === DOC ? d.layer : null;
  };
  let pendingAt = null; // アドレスで開く詳細の中心。人格を出せるようになったら開く（openPending）
  let pushNext = null; // 次に描き直したときに積む層（人が詳細を開いた）
  let leaving = false; // 人が閉じて、戻るで層を外している途中（着くまでアドレスを置き換えない）
  let leaveKeep = false; // 外し終えたら、着いた項目のアドレスに合わせず、今の表示のまま置き換える（closeByHand の keep）
  let leaveTimer = null;

  /** アドレスの人格の id、ペイン、詳細の中心。読めないものは null。 */
  function readAddress() {
    const { pathname, search } = location;
    let id = null;
    if (pathname.startsWith(webPage.page)) {
      const rest = pathname.slice(webPage.page.length);
      if (rest && !rest.includes('/')) {
        try { id = decodeURIComponent(rest); } catch { id = null; }
      }
    }
    const q = new URLSearchParams(search);
    const view = VIEWS.includes(q.get('view')) ? q.get('view') : null;
    return { id, view, at: readAt(q.get('at')), issue: readIssue(q.get('issue')) };
  }

  /** 人格 id の、ペイン view と詳細の中心 at、イシューの詳細の issue のアドレス。 */
  const urlOf = (id, view, at, issue = null) => `${webPage.page}${encodeURIComponent(id)}?view=${view}${at !== null && at !== undefined ? `&at=${at}` : ''}${issue !== null ? `&issue=${issue}` : ''}`;
  /** 人が選んで開いている詳細。 */
  const pickedZoom = () => {
    const z = state.zoom;
    return z && z.picked ? z : null;
  };
  /**
   * 今の表示のアドレス。画面に出ているペインと詳細の中心だけを書く。アドレスから読んでまだ開けていない中心と、
   * まだ決まっていない中心（吹き出しの時刻で開いて読んでいる途中、読めなかった）は書かない。
   */
  function addressNow() {
    const z = detailShown() ? pickedZoom() : null;
    const at = z ? z.center : null;
    // 選んだ issue が一覧からなくなった（閉じた、マージされた）ら、出しているのはほかの issue なので書かない。
    // なくなったと言えるのは、一覧が届いて、閉じた PR も読み切ったときだけ（読み足した古い閉じた PR を選んで読み直したときは、選んだまま書く）
    const pick = issueShown() ? state.issuePick : null;
    const issue = pick !== null && state.work && !ctx.workOlder() && ctx.issueOf()?.number !== pick ? null : pick;
    const view = state.cols === 1 ? state.tab : at !== null ? 'detail' : issue !== null ? 'issue' : state.tab === 'issue' ? 'issues' : state.tab === 'detail' ? 'log' : state.tab;
    return urlOf(scopedTo, view, at, issue);
  }

  /**
   * 層 layer を今開いているか。'zoom' は、人が選んだ詳細を詳細のペインに出しているとき。'issue' は、1 列でイシューの詳細を見せているとき。
   * 'side' は、右からのドロワーを出しているとき。
   */
  const layerOpen = layer => (layer === 'drawer' ? state.drawerOpen : layer === 'side' ? !!state.side : layer === 'repos' ? state.reposOpen : layer === 'store' ? state.storeOpen
    : layer === 'meeting' ? state.meetingOpen : layer === 'filter' ? state.filterPage === 'custom' : layer === 'filters' ? state.filterPage === 'std'
    : layer === 'logfilter' ? state.filterPage === 'log'
    : layer === 'report' ? state.reportOpen : layer === 'reportdoc' ? state.reportOpen && (state.cols > 1 || !!state.rpPick)
    : layer === 'inbox' ? state.inboxOpen
    : layer === 'zoom' ? !!pickedZoom() && detailShown() : layer === 'issue' ? state.cols === 1 && state.tab === 'issue' : false);

  /**
   * 描き直した後に、今の表示とアドレスを合わせる。人が隠れていた詳細を開いたら積み、ほかは置き換える。
   * 積むのは中心が決まってから（読んでいる間は待ち、読めなかったら積まない）。
   * 置き換えでは、今の項目の層を、まだ開いているときだけ残す（閉じた層を項目に残さない）。アドレスが同じでも、層のマークが今の画面と違えば置き換える。
   * 戻るで層を外している途中（leaving）は何もしない。その間に人が詳細を開いたら、着いた後に積む（applyEntry）。
   */
  function syncAddress() {
    if (!scopedTo || leaving) return;
    if (pushNext === 'zoom') {
      const z = pickedZoom();
      if (!z) pushNext = null;
      else if (z.center === null) {
        if (!z.ready) return;
        pushNext = null;
      }
    }
    const layer = pushNext;
    pushNext = null;
    const url = addressNow();
    const d = history.state && history.state.den;
    if (layer && url !== location.pathname + location.search) {
      history.pushState(entry(layer), '', url);
      return;
    }
    const keep = d && d.layer && layerOpen(d.layer) ? d.layer : null;
    // ホームから開いた詳細のマーク（markBackHome）は、1 列で詳細を見せている間だけ残す
    const back = d && d.back === 'home' && state.cols === 1 && state.tab === 'detail' ? 'home' : null;
    if (url === location.pathname + location.search && (d ? d.layer ?? null : null) === keep && (d ? d.back ?? null : null) === back) return;
    // 層を残すときは、その下の層（under）も残す
    history.replaceState({ den: { layer: keep, doc: d ? d.doc : DOC, ...(keep && d && d.under ? { under: d.under } : {}), ...(keep && d && d.pick ? { pick: d.pick } : {}), ...(back ? { back } : {}) } }, '', url + location.hash);
  }

  /**
   * 人がログの行か吹き出しを押して詳細を開く（open を呼ぶ。1 列では詳細のタブに替えてから開く）。隠れていた詳細のペインを開けたときだけ積む。
   * 並べた詳細のペインの内容を差し替えたときと、開けなかったとき（押した行の記録がないなど）は積まない。
   */
  function openedByHand(open) {
    const hidden = !detailShown();
    open();
    // 詳細のペインを出せた（選んだ記録を開けたか、同じ記録で詳細のタブに替えた）ときだけ積む
    if (hidden && detailShown() && pickedZoom()) pushNext = 'zoom';
  }

  /** 人がイシューの行を押して、1 列でイシューの詳細に替えた（open を呼ぶ）。隠れていたイシューの詳細を出せたときだけ積む。 */
  function issueByHand(open) {
    const hidden = !issueShown();
    open();
    if (hidden && issueShown()) pushNext = 'issue';
  }

  /**
   * ドロワーか右からのドロワーを重ねて開いた。同じアドレスで積む。
   * over の層を閉じて代わりに開いたときは、今の項目がその層なら置き換える（閉じた層を履歴に残さない）。
   */
  function pushLayer(layer, { over = null, pick = null } = {}) {
    const here = layerHere();
    if (here === layer) return;
    const url = location.pathname + location.search + location.hash;
    // pick は、その層で見せているもの（レポートの画面の 1 列の中身なら、選んだレポートの名前）。戻る・進むで着いたら戻す
    const with_ = e => (pick ? { den: { ...e.den, pick } } : e);
    if (over && here === over) history.replaceState(with_(entry(layer, underHere())), '', url);
    else history.pushState(with_(entry(layer, here ? [here, ...underHere()] : [])), '', url);
  }

  /**
   * 人が重ねて開いたもの（layer。配列なら、そのどれも）を閉じた。このページで積んだその層にいれば、戻るで外す。外したら true。
   * 配列で渡し、今の層の下（under）に続く層も渡したものなら、それらをまとめて 1 回で戻る（後から来る popstate で、閉じた下の層を開き直さない）。
   * 例: リポジトリの画面 → ドロワー → 保存とバックアップの画面 → ドロワーで、表示中の人格の行を押したら、3 つ戻って人格の画面に着く。
   * keep なら、着いた項目のアドレスに表示を合わせず、今の表示（閉じると同時に替えたペインや組）のまま、着いた項目のアドレスを置き換える。
   */
  function closeByHand(layer, { keep = false } = {}) {
    const layers = Array.isArray(layer) ? layer : [layer];
    const here = layerHere();
    if (leaving || !layers.includes(here)) return false;
    let steps = 1;
    for (const under of underHere()) {
      if (under === here || !layers.includes(under)) break;
      steps++;
    }
    leaving = true;
    leaveKeep = keep;
    clearTimeout(leaveTimer);
    // 着かなかったとき（戻る先がない）も、置き換えを止めたままにしない
    leaveTimer = setTimeout(() => { leaving = leaveKeep = false; set({}); }, 1000);
    history.go(-steps);
    return true;
  }

  /** 人格を切り替えた。ドロワーか右からのドロワーを重ねて開いた項目にいれば、その項目を置き換える（戻ると前の人格を、閉じて出す）。ほかは積む。 */
  function scopeEntry(id) {
    // ホーム（id が null）のアドレスは /
    const url = id ? urlOf(id, state.tab, null) : '/';
    const here = layerHere();
    if (here === 'drawer' || here === 'side') history.replaceState(entry(null), '', url);
    else history.pushState(entry(null), '', url);
  }

  /**
   * ホームのタイムラインから人格のページへ移って詳細を開いた（1 列。panel.js の openZoomOf）。移った項目（scopeEntry が積んだもの）に、
   * ヘッダーのバーの「‹」でホームへ戻るマーク（back）を付ける。マークは、その項目で詳細を見せている間だけ残す（syncAddress）。
   */
  function markBackHome() {
    const d = history.state && history.state.den;
    if (!d || d.doc !== DOC || d.layer) return;
    history.replaceState({ den: { ...d, back: 'home' } }, '', location.href);
  }
  /** 今の項目が、このページでホームから移って詳細を開いた項目で、その前の項目（ホーム）へ戻れるか。 */
  const backHomeHere = () => {
    const d = history.state && history.state.den;
    return !!d && d.doc === DOC && d.back === 'home';
  };

  /**
   * アドレスの詳細の中心を開く。人格を出せるようになるまで（一覧か詳細が届く前、ペインを並べる幅でペインを描く前）は待つ。描き直すたびに呼ぶ。
   * 開けないと分かったら（読み込み終えても人格を出せない、詳細のペインを出さない）捨てる。
   */
  function openPending() {
    if (pendingAt === null) return;
    // ペインを並べる幅では、詳細のペイン（列か右からのドロワー）を描いてから
    const can = !!ctx.port && !!scopedTo && !!shown(scopedTo) && (state.cols > 1 ? colsShown() && detailShown() : state.tab === 'detail');
    if (!can) {
      if (state.phase === 'loading') return;
      pendingAt = null;
      // 人格を出せないと分かったら、アドレスで替えた詳細のタブもログに戻す（開けない詳細をアドレスに残さない）
      if (!(scopedTo && shown(scopedTo)) && state.cols === 1 && state.tab === 'detail') set({ tab: 'log' }, { save: false });
      return;
    }
    const at = pendingAt;
    pendingAt = null;
    ctx.openZoom(at, null);
  }

  /** 人格を切り替えた。前の人格のアドレスから読んで、まだ開けていない詳細の中心を捨てる。 */
  function scopeLeft() {
    pendingAt = null;
  }

  /**
   * アドレスのペインと詳細の中心に表示を合わせる。アドレスから入れたペインは保存しない（保存するのは人がタブを押したときだけ）。
   * 1 列では view をタブにする。ペインを並べる幅では view=detail・issue のペインは選ばない（選んだ組はそのまま。詳細とイシューの詳細は、出せるペインに出す）。
   * 詳細の中心がなければ、人が選んだ詳細はそのまま持つ（選んだ記録は、別の記録を選ぶか人格を切り替えるまで持つ）。
   * イシューの詳細の issue も、アドレスにあれば選び、なければ（1 列で view が issue でないときは）選んだものを捨てる（戻ると、何も選んでいない形に戻る）。
   * boot は開いたとき（タブを替えた後の動きをさせない）。
   */
  function applyView(a, { boot = false } = {}) {
    let tab = (a.view === 'detail' || a.view === 'issue') && state.cols > 1 ? null : a.view;
    // アドレスが指す詳細かイシューの詳細を出せる組にする（並べた列にも右からのドロワーにもそのペインがなければ、そのペインの組に替える）
    if ((a.view === 'detail' || a.view === 'issue') && state.cols > 1 && !facesOf(state.cols, state.tab).includes(a.view) && state.side !== a.view) tab = a.view === 'detail' ? 'log' : 'issues';
    if (tab && tab !== state.tab) {
      if (boot) set({ tab }, { save: false });
      else ctx.setTab(tab, { save: false });
    }
    const issue = state.cols > 1 || a.view === 'issue' ? a.issue : null;
    if (issue !== state.issuePick && (issue !== null || !boot)) set({ issuePick: issue });
    const at = state.cols > 1 || a.view === 'detail' ? a.at : null;
    const z = pickedZoom();
    if (at !== null) {
      pendingAt = z && z.center === at ? null : at;
      openPending();
      return;
    }
    pendingAt = null;
  }

  /** 戻る・進むで着いた項目に表示を合わせる。戻るで層を外している間に人が詳細を開いていたら、表示はそのままにして、ここで積む。 */
  function applyEntry() {
    const wasLeaving = leaving;
    const keep = wasLeaving && leaveKeep;
    leaving = leaveKeep = false;
    clearTimeout(leaveTimer);
    if (!wasLeaving) pushNext = null;
    // 閉じると同時にペインや組を替えたときは、着いた項目に合わせず、今の表示でアドレスを置き換える（描き直した後の syncAddress）
    if (keep) { set({}); return; }
    const opening = pushNext !== null;
    const a = readAddress();
    if (a.id && a.id !== scopedTo) ctx.switchTo(a.id, { push: false });
    // / に戻ったらホーム
    else if (!a.id && scopedTo && location.pathname === '/') ctx.switchTo(null, { push: false });
    // コンソールが作っていない項目（ハッシュだけが変わったなど）では、ほかは変えない
    const d = history.state && history.state.den;
    if (!d) return;
    if ((d.layer === 'drawer') !== state.drawerOpen) ctx.setDrawer(d.layer === 'drawer', { record: false });
    // 右からのドロワーは、開いて積んだ項目では開き、ほかの項目では閉じる。出すのは着いたアドレスのペイン（detail か issue）
    const sideKind = d.layer === 'side' && (a.view === 'detail' || a.view === 'issue') ? a.view : null;
    if (state.side && state.side !== sideKind) ctx.setSide(null, { record: false });
    if (sideKind && !state.side) ctx.setSide(sideKind, { record: false });
    // リポジトリの画面と保存とバックアップの画面は、開くともう一方を閉じる。閉じるほうを先に合わせる
    // コマンドフィルターの画面（カスタムフィルターの 'filter'、標準フィルターの 'filters'）とログフィルターの画面（'logfilter'）も同じ
    const filterPage = d.layer === 'filter' ? 'custom' : d.layer === 'filters' ? 'std' : d.layer === 'logfilter' ? 'log' : null;
    if (d.layer !== 'repos' && state.reposOpen) ctx.setRepos(false, { record: false });
    if (d.layer !== 'store' && state.storeOpen) ctx.setStore(false, { record: false });
    if (!filterPage && state.filterPage) ctx.setLogFilter(null, { record: false });
    if (d.layer !== 'meeting' && state.meetingOpen) ctx.setMeeting(false, { record: false });
    // レポートとインボックスの画面は、その層か、その上に重ねた層の項目で開き、ほかで閉じる（view-report.js・view-inbox.js）。開くと設定の画面を閉じるので、設定の画面を開くより先に合わせる
    ctx.inboxEntry(d);
    ctx.reportEntry(d);
    if (d.layer === 'repos' && !state.reposOpen) ctx.setRepos(true, { record: false });
    if (d.layer === 'store' && !state.storeOpen) ctx.setStore(true, { record: false });
    if (d.layer === 'meeting' && !state.meetingOpen) ctx.setMeeting(true, { record: false });
    if (filterPage && state.filterPage !== filterPage) ctx.setLogFilter(filterPage, { record: false });
    if (!opening) applyView(a);
    // ペインを合わせて組が替わり、閉じたドロワーは開き直す（出せない形なら setSide が開かない）
    if (sideKind && !state.side) ctx.setSide(sideKind, { record: false });
    set({});
  }

  /** 開いたとき。今の項目にコンソールのマークを付け、アドレスのペインと詳細の中心で始める。 */
  function startAddress() {
    if (!(history.state && history.state.den)) history.replaceState(entry(null), '', location.href);
    applyView(readAddress(), { boot: true });
  }

  /** 人格 id の、ペイン view（とイシューの詳細の issue）のアドレス。ほかの画面のリンク（ホームのタイムライン）に使う。 */
  const addressOf = (id, view, issue = null) => urlOf(id, view, null, issue);

  return { addressOf, markBackHome, backHomeHere, readAddress, syncAddress, openedByHand, issueByHand, pushLayer, closeByHand, scopeEntry, scopeLeft, openPending, applyEntry, startAddress };
}
