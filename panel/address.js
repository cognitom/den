// コンソールの履歴。panel/panel.js から分けた。
// 文脈（ctx）を受けて関数を返す。ほかのモジュールの関数は、使うときに ctx から読む。
import { repoOf, set, state } from './common.js';

/* ---------- 履歴 ----------
   アドレスの形と読み書きは view-rail.js が持つ（repoUrl・readRepo・applyRepo）。ここでは、履歴の項目と、重ねて開いたものの層を扱う。
   履歴に積む（戻るで前の表示に戻す）のは、重ねて開いたとき（pushLayer）と、表示を替えたとき（viewEntry）。
   それ以外の変わりは、描き直した後に今のアドレスを置き換える（syncAddress）。
   コンソールが作った履歴の項目には { den: { layer, doc } } を載せる。layer は重ねて開いたもの（'drawer'、
   保存とバックアップの画面の 'store'、コマンドフィルターの画面のカスタムフィルターの 'filter' と標準フィルターの 'filters'、ログフィルターの画面の 'logfilter'、会議と共有のメモリの画面の 'meeting'、
   レポートの画面の 'report' と、1 列でその中身に移った 'reportdoc'。2 列に広げても項目は残す。通知の画面の 'inbox'、「外から」のシートの 'ext' と、1 列で一覧に重ねたイシューの画面の 'repoissue'、
   その画面で最初の列から PR かログの列に移った 'repopane'（view-issue.js）、重ねて出した記録の詳細の 'record'）、doc はページを開くたびに変わるマーク。
   人が閉じたとき（closeByHand）は、今の項目がこのページで積んだその層なら戻るで外し（履歴に閉じた層を残さない）、そうでなければアドレスを置き換える。
   戻る・進む（popstate）では、着いた項目のアドレスと層に表示を合わせる（applyEntry）。コンソールが作っていない項目（ハッシュだけが変わったなど）では、アドレスの表示のほかは変えない。 */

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
  let leaving = false; // 人が閉じて、戻るで層を外している途中（着くまでアドレスを置き換えない）
  let leaveKeep = false; // 外し終えたら、着いた項目のアドレスに合わせず、今の表示のまま置き換える（closeByHand の keep）
  let leaveTimer = null;

  /** 層 layer を今開いているか。 */
  const layerOpen = layer => (layer === 'drawer' ? state.drawerOpen : layer === 'store' ? state.storeOpen
    : layer === 'meeting' ? state.meetingOpen : layer === 'filter' ? state.filterPage === 'custom' : layer === 'filters' ? state.filterPage === 'std'
    : layer === 'logfilter' ? state.filterPage === 'log'
    : layer === 'report' ? state.reportOpen : layer === 'reportdoc' ? state.reportOpen && (state.cols > 1 || !!state.rpPick)
    : layer === 'inbox' ? state.inboxOpen : layer === 'ext' ? state.repoExt
    // 幅を広げて並べる形になっても、選んでいる間は項目に残す（狭めて「‹」を押したら、戻るで一覧に着く）
    : layer === 'repoissue' ? state.repoIssue !== null : layer === 'repopane' ? ctx.paneStacked() : layer === 'record' ? state.recordAt !== null : false);

  /**
   * 描き直した後に、今の表示とアドレスを合わせる（置き換える）。
   * 今の項目の層は、まだ開いているときだけ残す（閉じた層を項目に残さない）。アドレスが同じでも、層のマークが今の画面と違えば置き換える。
   * 戻るで層を外している途中（leaving）は何もしない。
   */
  function syncAddress() {
    if (leaving) return;
    const url = ctx.repoUrl();
    const d = history.state && history.state.den;
    const keep = d && d.layer && layerOpen(d.layer) ? d.layer : null;
    if (url === location.pathname + location.search && (d ? d.layer ?? null : null) === keep) return;
    // 層を残すときは、その下の層（under）も残す
    history.replaceState({ den: { layer: keep, doc: d ? d.doc : DOC, ...(keep && d && d.under ? { under: d.under } : {}), ...(keep && d && d.pick ? { pick: d.pick } : {}) } }, '', url + location.hash);
  }

  /**
   * ドロワーか画面を重ねて開いた。同じアドレスで積む。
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

  /** 今の項目がこのページで積んだ層 layer なら、そこで見せているもの（pushLayer の pick）を pick に置き換える。積まない。 */
  function repickLayer(layer, pick) {
    if (layerHere() !== layer) return;
    history.replaceState({ den: { ...history.state.den, pick } }, '', location.href);
  }

  /**
   * 人が重ねて開いたもの（layer。配列なら、そのどれも）を閉じた。このページで積んだその層にいれば、戻るで外す。外したら true。
   * 配列で渡し、今の層の下（under）に続く層も渡したものなら、それらをまとめて 1 回で戻る（後から来る popstate で、閉じた下の層を開き直さない）。
   * 例: ログフィルターの画面 → ドロワー → 保存とバックアップの画面 → ドロワーで、今の表示の項目を押したら、4 つ戻って元の表示に着く。
   * keep なら、着いた項目のアドレスに表示を合わせず、今の表示のまま、着いた項目のアドレスを置き換える。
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

  /** 表示を url のものに替えた（view-rail.js）。ドロワーを重ねて開いた項目にいれば、その項目を置き換える（戻ると前の表示を、閉じて出す）。ほかは積む。 */
  function viewEntry(url) {
    if (layerHere() === 'drawer') history.replaceState(entry(null), '', url);
    else history.pushState(entry(null), '', url);
  }

  /** 戻る・進むで着いた項目に表示を合わせる。 */
  function applyEntry() {
    const keep = leaving && leaveKeep;
    leaving = leaveKeep = false;
    clearTimeout(leaveTimer);
    // 閉じると同時に表示を替えたときは、着いた項目に合わせず、今の表示でアドレスを置き換える（描き直した後の syncAddress）
    if (keep) { set({}); return; }
    ctx.applyRepo();
    // コンソールが作っていない項目（ハッシュだけが変わったなど）では、ほかは変えない
    const d = history.state && history.state.den;
    if (!d) return;
    ctx.paneEntry(d, d.doc === DOC);
    if ((d.layer === 'drawer') !== state.drawerOpen) ctx.setDrawer(d.layer === 'drawer', { record: false });
    // 設定の画面は、開くとほかの設定の画面を閉じる。閉じるほうを先に合わせる
    const filterPage = d.layer === 'filter' ? 'custom' : d.layer === 'filters' ? 'std' : d.layer === 'logfilter' ? 'log' : null;
    if (d.layer !== 'store' && state.storeOpen) ctx.setStore(false, { record: false });
    if (!filterPage && state.filterPage) ctx.setLogFilter(null, { record: false });
    if (d.layer !== 'meeting' && state.meetingOpen) ctx.setMeeting(false, { record: false });
    // レポート・通知・リポジトリの画面は、層として積まず、アドレスの表示から開け閉めを決める（view-rail.js の repoLayers と repoView）。開くと設定の画面を閉じるので、設定の画面を開くより先に合わせる
    const layers = ctx.repoLayers(d);
    ctx.inboxEntry(layers);
    ctx.reportEntry(layers);
    ctx.setRepos(state.repoView === 'repos', { keepDrawer: true });
    if (d.layer === 'store' && !state.storeOpen) ctx.setStore(true, { record: false });
    if (d.layer === 'meeting' && !state.meetingOpen) ctx.setMeeting(true, { record: false });
    if (filterPage && state.filterPage !== filterPage) ctx.setLogFilter(filterPage, { record: false });
    set({});
  }

  /** 開いたとき。今の項目にコンソールのマークを付け、アドレスの表示で始める。 */
  function startAddress() {
    if (!(history.state && history.state.den)) history.replaceState(entry(null), '', location.href);
    ctx.readRepo();
  }

  /** 人格 id のアドレス。その人格の列を見せるメンバーの画面。 */
  const personaAddress = id => ctx.memberUrl(id);
  /** 人格 id のリポジトリの issue（か PR）n のアドレス。 */
  const issueAddress = (id, n) => ctx.issueUrl(repoOf(id), n);

  return { personaAddress, issueAddress, syncAddress, layerHere, pushLayer, repickLayer, closeByHand, viewEntry, applyEntry, startAddress };
}
