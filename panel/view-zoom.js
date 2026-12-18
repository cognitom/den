// コンソールの、詳細のタイムライン。panel/panel.js から分けた。
// 文脈（ctx）を受けて関数を返す。インターフェース（port）は開いた後に決まるので、使うときに ctx から読む。
// 人がスクロールの操作を始めたら（画面を埋めるのをやめさせる）、zoomTouched を呼ばせる。
import { html, nothing } from 'lit-html';
import { repeat } from 'lit-html/directives/repeat.js';
import { arr, isEvent, isTalkMessage, patchEdits, patchRecords, patchTitles, peerLabel, newestSeq, oldestSeq, untitledWork } from './apply.js';
import { $, byId, digestDots, httpUrl, isReturned, isSupport, knownTags, repoOf, scopedTo, set, state } from './common.js';
import { CHECK_SVG, CHEVRON_SVG, COPY_SVG, EXT_SVG, REPLY_SVG, subagentMark, tagIcons, tagSvg } from './icons.js';
import { supportOf } from './support.js';
import { branchLabel, clockOf, itemEvents, mergeZoom, partColors, talkStatus, trimZoom, webTitle, zoomBuild, zoomQueries, zoomTarget } from './zoom.js';

export function createViewZoom(ctx) {

  /* ---------- 詳細のタイムライン ----------
     記録の行か会話の吹き出しを押すと、その前後の記録を詳細（view-record.js）に開く（ログから寄って見る）。
     押した記録の seq の前後を get_persona の before と after（oldest_first）で ZOOM_OPEN 件ずつ読み、押した項目をペインの真ん中に置く。
     上の端・下の端に近づいたら続きを ZOOM_STEP 件ずつ読み足し、見ている項目を画面の同じ高さに保つ。手元に持つのは ZOOM_KEEP 件までで、超えたら読み足したのと反対の端から外す。
     会話は、本文を持つメッセージの記録を 1 通 1 件で出し、本文（body）をそのまま出す。送った・受けた・届かず・断られたの事実の記録は項目にせず、
     手元の事実の記録から届き方を添える。相手の名前は den の人格なら今の名前から引く。
     den が記録にタイトルを書き足したら、変化の通知（/api/events の edits）で届いたタイトルを当てる（zoomPatch）。den が送れなかったときは、タイトルのない github・pr の記録を読み直してタイトルを当てる（zoomEdits）。 */
  const ZOOM_NEAR = 600; // 端からこの距離に入ったら読み足す（開いた直後に画面が埋まらなければ、埋まるまで続けて読み足す）
  const ZOOM_STEP = 10; // 端で読み足す件数。画面を埋める読みでは、これより少なく読まない
  const ZOOM_FILL_MAX = 100; // 画面を埋める読みで一度に読む件数の上限（get_persona の limit の上限）
  const ZOOM_RETRY = 5e3; // 読み足しに失敗したら、この間は呼び直さない
  const FINDINGS_FOLD = 5; // 記録した指摘のフィールドは、これより多ければこの件数で切る
  let zoomGen = 0; // 開くたび・閉じるたびに進める。前に開いたときの結果は当てない
  let zoomCentered = false; // 開いて初めて読んだ分を描き、押した項目を真ん中に置いた
  let zoomFilling = false; // 画面を埋めている（開いた後、端から ZOOM_NEAR 離れるまで読み足す）間。押した項目を真ん中に置き直し続ける
  let zoomSeen = null; // 前に描いたときの state.zoom と並び（zoomDraw。読み足しの前後で位置を保つ）
  let zoomTimer = null; // 読み足しに失敗した後の読み直しの予定
  /** 前に開いたときの結果と読み直しの予定を当てないようにする。開くとき・閉じるときに呼ぶ。 */
  const zoomReset = () => {
    zoomGen++;
    zoomFilling = false;
    clearTimeout(zoomTimer);
    zoomTimer = null;
    editsReset();
    return zoomGen;
  };

  /** 開いている詳細の人格（押した記録の人格。view-record.js）の id。 */
  const zoomOf = () => state.zoom?.of ?? scopedTo;
  /** 記録を読む。詳細では記録のフィールドだけを読む（events_only）。 */
  const zoomRead = input => ctx.port.call('get_persona', { id: zoomOf(), events_only: true, ...input });

  /** 人格 of の記録 seq を中心に開く。前（その記録を含む）と後を同時に読む。どちらかを読めなければ、読めなかった理由と「読み直す」を出す。 */
  function openZoomAt(seq, of) {
    if (!ctx.port) return;
    const gen = zoomReset();
    zoomCentered = false;
    carried = null;
    set({
      zoom: { of, center: seq, events: [], ready: false, error: null, older: false, newer: false, loadingOld: true, loadingNew: true, retry: {}, open: new Set(), homeRead: state.home.read },
    });
    Promise.allSettled(zoomQueries.around(seq).map(zoomRead)).then(([older, newer]) => {
      const z = state.zoom;
      if (gen !== zoomGen || !z) return;
      const po = older.status === 'fulfilled' && older.value ? older.value.payload : null;
      const pn = newer.status === 'fulfilled' && newer.value ? newer.value.payload : null;
      if (!po || !pn) {
        const error = [older, newer].find(r => r.status === 'rejected')?.reason;
        return set({ zoom: { ...z, ready: true, error: error || {}, loadingOld: false, loadingNew: false } });
      }
      const got = { ...z, events: mergeZoom(po.events, pn.events), ready: true, older: po.events_more === true, newer: pn.events_more === true, loadingOld: false, loadingNew: false };
      set({ zoom: { ...got, events: withTeam(got) } });
    });
  }

  /** 開いている詳細を捨てる（読んでいる途中の結果と読み直しの予定も当てない）。 */
  function dropZoom() {
    if (!state.zoom) return;
    zoomReset();
    set({ zoom: null });
  }

  /**
   * 読み足した側（side）と反対の端を外して ZOOM_KEEP 件までにする。外す所（外す側の端から、残す一番端の項目まで。日付の区切り、バー、余白、端のマークも含む）が、
   * 見ている位置から外す側の端までの距離より短いときだけ外す（見ている項目まで外さない）。外せないときは、全部を持つ。
   */
  function zoomTrim(merged, side) {
    const t = trimZoom(merged, side);
    const el = $('zoomScroll');
    if (!t.cut || !el || !t.events.length) return t;
    // 残す一番端の項目。side が 'old' なら新しい側を外すので、残す一番新しい項目
    const edge = side === 'old' ? t.events[t.events.length - 1] : t.events[0];
    const li = zoomItemOf(el, edge.seq);
    if (!li) return { events: merged, cut: false };
    // 端がまとめた項目の途中なら、切る位置を項目の境目に寄せる（項目の記録を全部残す）
    const seqs = (li.dataset.seqs || li.dataset.seq || '').split(' ').map(Number).filter(Number.isInteger);
    const events = side === 'old'
      ? merged.filter(e => e.seq <= Math.max(edge.seq, ...seqs))
      : merged.filter(e => e.seq >= Math.min(edge.seq, ...seqs));
    if (events.length >= merged.length) return { events: merged, cut: false };
    const top = li.offsetTop, bottom = li.offsetTop + li.offsetHeight;
    const cut = side === 'old' ? el.scrollHeight - bottom : top;
    const dist = side === 'old' ? el.scrollHeight - el.scrollTop - el.clientHeight : el.scrollTop;
    return cut < dist ? { events, cut: true } : { events: merged, cut: false };
  }

  /**
   * 記録 seq を出している項目の li。まとめた項目は、どの記録の seq でも見つける（data-seqs。key と data-seq は一番古い記録のもので、上に読み足した記録がまとまると変わる）。
   */
  function zoomItemOf(el, seq) {
    return el.querySelector(`.ztl > li.zi[data-seq="${seq}"]`) ?? el.querySelector(`.ztl > li.zi[data-seqs~="${seq}"]`);
  }

  /** 見ている位置が、ペインの端（'old' は上、'new' は下）から ZOOM_NEAR より離れているか。 */
  function zoomFar(side) {
    const el = $('zoomScroll');
    if (!el) return true;
    return (side === 'old' ? el.scrollTop : el.scrollHeight - el.scrollTop - el.clientHeight) >= ZOOM_NEAR;
  }

  /**
   * side の端の続きを count 件読み足す。side は 'old'（上の端、古い側）か 'new'（下の端、新しい側）。
   * 開いた後に起きた記録は、ここでは読まず、見張りで届いた手元の記録から足す（zoomFollow）。
   */
  async function zoomMore(side, count = ZOOM_STEP) {
    const z = state.zoom;
    if (!z || !z.ready || z.error || !z.events.length) return;
    const old = side === 'old';
    const loading = old ? 'loadingOld' : 'loadingNew';
    if (!(old ? z.older : z.newer) || z[loading] || Date.now() < (z.retry[side] || 0)) return;
    const gen = zoomGen;
    const edge = old ? z.events[0].seq : z.events[z.events.length - 1].seq;
    set({ zoom: { ...z, [loading]: true } });
    let payload = null;
    try {
      payload = (await zoomRead(old ? { before: edge, limit: count } : { after: edge, oldest_first: true, limit: count })).payload || null;
    } catch {
      // 下で間をおいて呼び直す
    }
    const cur = state.zoom;
    if (gen !== zoomGen || !cur) return;
    const still = cur.events.length && (old ? cur.events[0].seq : cur.events[cur.events.length - 1].seq) === edge;
    const got = payload ? arr(payload.events) : [];
    // 失敗したときと、読んでいる間に反対の端を外したとき（端が変わった）は、ZOOM_RETRY おいてから読み直す
    const wait = !payload || !still;
    // 画面を埋めている間に読めなかったら、埋めるのを終える（その後は端の読み足しと読み直しに任せる）
    if (!payload) zoomFilling = false;
    const base = { ...cur, [loading]: false, retry: wait ? { ...cur.retry, [side]: Date.now() + ZOOM_RETRY } : cur.retry };
    if (wait) {
      clearTimeout(zoomTimer);
      zoomTimer = setTimeout(zoomEdges, ZOOM_RETRY + 50);
    }
    if (!payload || !still) return set({ zoom: base });
    // 反対の端は、見ている項目にかからないときだけ外す（zoomTrim）。画面を埋めている間は外さない（上下を同時に読むので、端を変えない。上限は埋め終えてから当てる）
    const merged = mergeZoom(cur.events, got);
    const { events, cut } = zoomFilling ? { events: merged, cut: false } : zoomTrim(merged, side);
    const more = payload.events_more === true;
    set({
      zoom: {
        ...base, events,
        older: old ? more : cur.older || cut,
        newer: old ? cur.newer || cut : more,
      },
    });
  }

  /**
   * 詳細の人格の、手元にある記録 { events（新しい順）, oldest（手元が途切れずに持つ一番古い seq） }。
   * リポジトリ 1 つ分の記録（state.team）から、get_persona と同じもの（その人格の記録、リポジトリの記録、その人格のメッセージ）を選ぶ。
   */
  let liveMemo = { team: null, of: null, events: [] };
  function liveEvents(of) {
    const team = state.team ? state.team.events : [];
    if (liveMemo.team !== team || liveMemo.of !== of) {
      liveMemo = { team, of, events: team.filter(e => (isTalkMessage(e) ? e.from_persona === of || e.to_persona === of : e.persona ? e.persona === of : e.scope === 'repo')) };
    }
    return { events: liveMemo.events, oldest: oldestSeq(team) };
  }

  /**
   * 詳細 z の記録に、リポジトリ 1 つ分の手元の記録（state.team）の今の形を当てた並び。updated は、手元の範囲の外のものも含む、届き方や相手の名前が変わったメッセージ。
   * 全体の記録は get_persona が返さないので、開いている記録（center）がそれで、z の読んだ範囲になければ足す。変わらなければ z.events のまま返す。
   */
  function withTeam(z, updated = []) {
    const team = arr(state.team?.events);
    const events = patchRecords(z.events, [...arr(updated), ...team]);
    const first = events[0]?.seq, last = events[events.length - 1]?.seq;
    // 端の先に続きがあれば、範囲の外の記録は足さない（間が抜ける）
    if (events.some(e => e.seq === z.center) || (z.center < first && z.older) || (z.center > last && z.newer)) return events;
    const held = team.find(e => e.seq === z.center && e.scope === 'den' && !isTalkMessage(e));
    return held ? mergeZoom(events, [held]) : events;
  }

  /**
   * 開いた後に起きた記録を足す。変化の通知（/api/events の repo）で手元の記録（liveEvents）が、詳細の下端より進んだら、
   * - 見ている位置が下端の近く（ZOOM_NEAR 以内）で、手元の記録が下端までつながっていれば、下端より新しいものを足す（超えた分は古い側から外す）。
   * - 手元の記録が下端までつながっていない（間が抜けている）か、下端から離れた所を読んでいれば、下端に続きがある（newer）ことにする。
   *   下端の近くに来たら zoomMore が読む（上の方を読んでいる間に項目を外して表示を飛ばさない）。
   * 下端に続きがある間（newer）は、zoomMore に任せる。
   */
  function zoomFollow() {
    if (!scopedTo) homeEdits();
    const z = state.zoom;
    if (!z || !z.ready || z.error || z.newer) return;
    if (!scopedTo) return homeNewer(z);
    // 手元にあるのは表示中のリポジトリの記録だけ。ほかのリポジトリの人格の詳細には足さない
    if (repoOf(z.of) !== state.team?.repo || !z.events.length) return;
    const { events: live, oldest } = liveEvents(z.of);
    const last = z.events[z.events.length - 1].seq;
    const newest = newestSeq(live);
    if (newest === null || newest <= last) return;
    if (oldest > last || zoomFar('new')) {
      set({ zoom: { ...z, newer: true } });
      queueMicrotask(zoomEdges);
      return;
    }
    // 古い側は、見ている項目にかからないときだけ外す（zoomTrim）
    const merged = mergeZoom(z.events, live.filter(e => e.seq > last));
    const { events, cut } = zoomTrim(merged, 'new');
    set({ zoom: { ...z, events, older: z.older || cut } });
  }

  /**
   * ホームの詳細に、開いた後に読み直したタイムライン（state.home.read）の、後から書き換わるフィールド（タイトル、要約、フラグ、届き方）を当てる。
   * ほかのフィールドは、タイムラインが話した側の人格の形に読み替えているので当てない（timeline.js の homeEvent）。読み直した範囲の外の記録は追わない。
   */
  const HOME_FIELDS = ['seq', 'at', 'text', 'title', 'summary', 'status', 'digest', 'act', 'flagged_at', 'flaggable'];
  function homeEdits() {
    const z = state.zoom, read = state.home.read;
    if (!z || !z.ready || z.error || z.homeRead === read) return;
    const events = patchRecords(z.events, arr(read).map(e => Object.fromEntries(HOME_FIELDS.filter(key => e[key] !== undefined).map(key => [key, e[key]]))));
    set({ zoom: { ...z, events, homeRead: read } });
  }

  /**
   * ホームの詳細 z。手元にあるのはタイムラインだけで、記録のフィールドが足りないので、その人格の新しい記録が届いたら、下端に続きがある（newer）ことにして zoomMore に読ませる。
   * 同じ記録では 1 回だけ（homeSeen）。読んでも下端が進まない記録で、読み続けない。
   */
  function homeNewer(z) {
    const last = z.events[z.events.length - 1]?.seq;
    const e = arr(state.home.timeline?.events).find(e => e.persona === z.of || e.peer === z.of || (e.scope === 'repo' && e.repo === repoOf(z.of)));
    if (!e || last === undefined || e.seq <= Math.max(last, z.homeSeen ?? 0)) return;
    set({ zoom: { ...z, newer: true, homeSeen: e.seq } });
    queueMicrotask(zoomEdges);
  }

  /*
   * タイトルの書き足し。手元の記録のうちタイトルのない github・pr の記録の seq を集まり（untitled）で持つ。
   * 記録が足されたら（開いたとき、zoomMore・zoomFollow で足したとき）、タイトルのないものを集まりに入れ、入れたものがあれば読み直す（zoomAfter の noteUntitled）。
   * den が書き足したタイトルを送ってきたら、そのタイトルを当てる（zoomPatch）。den が覚えている分で出せなかったときは読み直す（load.js の onTeam）。集まりが空なら読まない。
   * 読み直しは、集まりの seq を含む範囲を ZOOM_FILL_MAX 件ずつ読み、タイトルだけを当て、タイトルが付いたものを集まりから外す。見ている位置は zoomBefore・zoomAfter が保つ。
   * 1 つずつ走らせ、走っている間に頼まれたら、終わったときにもう一度読む。呼び出しは EDITS_TIMEOUT で止める。
   * 読めなければ EDITS_RETRY の間をおいて読み直し、使い切ったら止める（次の event_edits で始め直す）。開き直すとき・閉じるとき（zoomReset）に全部を戻す。
   */
  const EDITS_RETRY = [5e3, 15e3, 60e3];
  const EDITS_TIMEOUT = 70e3;
  const untitled = new Set();
  let editsBusy = false, editsAgain = false, editsTimer = null, editsFails = 0, editsStop = null;
  function editsReset() {
    untitled.clear();
    clearTimeout(editsTimer);
    editsTimer = null;
    if (editsStop) editsStop();
    editsStop = null;
    editsBusy = editsAgain = false;
    editsFails = 0;
  }

  /** 手元の記録のタイトルのない github・pr を集まりに合わせる。手元から外れたものとタイトルが付いたものは外す。新しく入れたものがあれば読み直す。 */
  function noteUntitled(events) {
    const now = new Set(events.filter(untitledWork).map(e => e.seq));
    for (const seq of untitled) if (!now.has(seq)) untitled.delete(seq);
    let added = false;
    for (const seq of now) {
      if (untitled.has(seq)) continue;
      untitled.add(seq);
      added = true;
    }
    if (added) queueMicrotask(() => zoomEdits());
  }

  /**
   * den が送ってきた変化を、開いている詳細に当てる。edits は書き換え（{ seq, rev, ...新しい値 }）。タイトルが付いたものは集まりから外す。
   * 先に手元の記録の今の形と updated を当てる（withTeam）。state.team が変わるたびに呼ぶ（load.js）。
   */
  function zoomPatch(edits, updated = []) {
    const z = state.zoom;
    if (!z || !z.ready || z.error) return;
    const held = withTeam(z, updated);
    const events = patchEdits(held, edits) ?? held;
    if (events === z.events) return;
    for (const e of events) if (!untitledWork(e)) untitled.delete(e.seq);
    set({ zoom: { ...z, events } });
  }

  /** タイトルのない記録を読み直してタイトルを当てる。fresh は den が書き足したタイトルを送れなかったとき（失敗の回数を数え直す）。 */
  async function zoomEdits(fresh = false) {
    if (fresh) editsFails = 0;
    if (editsBusy) { editsAgain = true; return; }
    const z = state.zoom;
    if (!z || !z.ready || z.error || !untitled.size) return;
    clearTimeout(editsTimer);
    editsTimer = null;
    editsBusy = true;
    editsAgain = false;
    const gen = zoomGen;
    const seqs = [...untitled];
    const last = Math.max(...seqs);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), EDITS_TIMEOUT);
    editsStop = () => controller.abort();
    const got = [];
    let after = Math.min(...seqs) - 1, ok = true;
    try {
      for (;;) {
        const payload = (await ctx.port.call('get_persona', { id: zoomOf(), events_only: true, after, oldest_first: true, limit: ZOOM_FILL_MAX }, { signal: controller.signal })).payload;
        if (!payload) { ok = false; break; }
        const page = arr(payload.events).filter(isEvent);
        got.push(...page);
        const end = page[page.length - 1];
        if (payload.events_more !== true || !end || end.seq >= last || gen !== zoomGen) break;
        after = end.seq;
      }
    } catch {
      ok = false;
    } finally {
      clearTimeout(timer);
    }
    // 呼んでいる間に閉じたか開き直した（zoomReset でフラグを戻した）
    if (gen !== zoomGen) return;
    editsBusy = false;
    editsStop = null;
    const cur = state.zoom;
    if (cur && got.length) {
      const events = patchTitles(cur.events, got);
      if (events) {
        for (const e of events) if (!untitledWork(e)) untitled.delete(e.seq);
        set({ zoom: { ...cur, events } });
      }
    }
    if (ok) editsFails = 0;
    if (editsAgain) return zoomEdits();
    if (!ok && state.zoom && editsFails < EDITS_RETRY.length) editsTimer = setTimeout(() => zoomEdits(), EDITS_RETRY[editsFails++]);
  }

  /**
   * 端に近づいていれば読み足す。
   * 画面を埋めている間（zoomFilling）は、押した項目を真ん中に置いたときに端まで ZOOM_NEAR に足りない高さを、
   * 今の 1 件の平均の高さで割った件数（ZOOM_STEP〜ZOOM_FILL_MAX）だけ読む。両側が足りたか続きがなくなったら、埋め終える。
   */
  function zoomEdges() {
    const el = $('zoomScroll'), z = state.zoom;
    if (!el || !z || !z.ready || !zoomCentered) return;
    if (zoomFilling) {
      // 読んだ分や並び（zoomBuilt）の変わりをまだ描いていなければ測らず、描き直しを促す（描いた後に zoomAfter が呼び直す）
      if (zoomChanged()) {
        set({});
        return;
      }
      const short = zoomShort(el, z);
      const need = short && {
        old: z.older && short.old > 0 ? short.old : 0,
        new: z.newer && short.new > 0 ? short.new : 0,
      };
      if (!need || z.error || (!need.old && !need.new && !z.loadingOld && !z.loadingNew)) {
        zoomFilling = false;
      } else {
        const ztl = el.querySelector('.ztl');
        const n = el.querySelectorAll('.ztl > li.zi').length;
        const avg = ztl && n ? ztl.offsetHeight / n : 0;
        const count = h => (avg > 0 ? Math.min(ZOOM_FILL_MAX, Math.max(ZOOM_STEP, Math.ceil(h / avg))) : ZOOM_STEP);
        if (need.old) zoomMore('old', count(need.old));
        if (need.new) zoomMore('new', count(need.new));
        return;
      }
    }
    if (el.scrollTop < ZOOM_NEAR) zoomMore('old');
    if (el.scrollHeight - el.scrollTop - el.clientHeight < ZOOM_NEAR) zoomMore('new');
  }

  /** 真ん中に置く項目。押した項目、なければ（押した記録を外したとき）seq の一番近い項目。 */
  function zoomCenterLi(el, z) {
    const sel = el.querySelector('.ztl > li.zi.sel');
    if (sel) return sel;
    let best = null;
    for (const x of el.querySelectorAll('.ztl > li.zi')) {
      if (!best || Math.abs(Number(x.dataset.seq) - z.center) < Math.abs(Number(best.dataset.seq) - z.center)) best = x;
    }
    return best;
  }

  /** li を真ん中に置くときの scrollTop（ペインより高い項目は、上端を見せる）。端で詰めない値を返す。 */
  function zoomCenterTop(el, li) {
    const h = li.offsetHeight;
    return h > el.clientHeight ? li.offsetTop - 8 : li.offsetTop + h / 2 - el.clientHeight / 2;
  }

  /**
   * 真ん中に置く項目を真ん中に置いたとき、上の端・下の端までが ZOOM_NEAR に足りない高さ。項目がなければ null。
   * 内容の高さは、最後の子の下端に下の余白を足して測る（内容がペインより短いと、scrollHeight はペインの高さになる）。
   */
  function zoomShort(el, z) {
    const li = zoomCenterLi(el, z);
    if (!li) return null;
    const last = el.lastElementChild;
    const height = last ? last.offsetTop + last.offsetHeight + parseFloat(getComputedStyle(el).paddingBottom) : el.scrollHeight;
    const top = zoomCenterTop(el, li);
    return { old: Math.max(0, ZOOM_NEAR - top), new: Math.max(0, ZOOM_NEAR - (height - top - el.clientHeight)) };
  }

  /** フィールドの全文を開く・閉じる。 */
  function toggleZoomBlock(id) {
    const z = state.zoom;
    if (!z) return;
    // 全文を開いたら、画面を埋めるのを終える（開いたフィールドを押した項目の位置へ戻さない）
    zoomFilling = false;
    const open = new Set(z.open);
    if (open.has(id)) open.delete(id); else open.add(id);
    set({ zoom: { ...z, open } });
  }

  /**
   * 詳細の項目を描き直すか。state.zoom か、並び（zoomBuilt。会話の行の届き方や日付が変わると作り直す）が前に描いたときと違えば描き直す。
   */
  const zoomDraw = () => {
    const z = state.zoom;
    return { z, build: z && z.ready && !z.error ? zoomBuilt(z.events) : null };
  };
  const zoomChanged = () => {
    const d = zoomDraw();
    return !zoomSeen || d.z !== zoomSeen.z || d.build !== zoomSeen.build;
  };

  /** 見えている一番上の項目と、その位置。 */
  function zoomAnchor(el) {
    const top = el.scrollTop;
    for (const li of el.querySelectorAll('.ztl > li.zi')) {
      if (li.offsetTop + li.offsetHeight > top) return { el, k: li.dataset.k, off: li.offsetTop - top };
    }
    return null;
  }
  /** anchor の位置へ戻す。 */
  function zoomRestore(el, anchor) {
    // まとめた項目の key は一番古い記録のもので、上に読み足した記録がまとまると変わる。key で見つからなければ、その seq をまとめた項目を探す
    const li = el.querySelector(`.ztl > li[data-k="${anchor.k}"]`) ?? (/^e\d+$/.test(anchor.k) ? zoomItemOf(el, anchor.k.slice(1)) : null);
    if (!li) return;
    const to = li.offsetTop - anchor.off;
    if (Math.abs(to - el.scrollTop) >= 1) el.scrollTop = to;
  }

  /** 描き直しの前に、見えている一番上の項目と、その位置を覚える（読み足しても見ている位置を動かさない）。 */
  function zoomBefore() {
    const el = $('zoomScroll');
    if (!el || !zoomCentered || !zoomChanged()) return null;
    return zoomAnchor(el);
  }

  /*
   * 詳細のペインを作り直す（列の数が変わった）。作り直す前に見ている位置を覚え（zoomCarry）、新しいペインを描いたら同じ位置に戻す（zoomAfter）。
   * 押した項目とマークは state.zoom のまま引き継ぐ。覚えた位置がないままペインが新しくなったら、開いたときと同じく押した項目を真ん中に置き直す。
   */
  let carried = null, zoomElSeen = null;
  function zoomCarry() {
    const el = $('zoomScroll');
    zoomFilling = false;
    carried = el && zoomCentered ? zoomAnchor(el) : null;
  }

  /** 描き直しの後に、覚えた項目を同じ高さに戻す。初めて読んだ分を描いたら、押した項目を真ん中に置く。長いフィールドを測る。 */
  function zoomAfter(anchor) {
    const z = state.zoom;
    const now = $('zoomScroll');
    // 出す所が替わったら、引き継いだ位置に戻す。引き継いだ位置がなければ置き直す
    if (now !== zoomElSeen) {
      zoomElSeen = now;
      if (now && z && carried) {
        measureZoomBlocks(now);
        zoomRestore(now, carried);
      } else if (now && z && z.ready && zoomCentered) {
        zoomCentered = false;
        zoomSeen = null;
      }
      if (now) carried = null;
    }
    // 詳細の項目を描き直さなかったときは何もしない
    if (!zoomChanged()) return;
    zoomSeen = zoomDraw();
    const el = now;
    if (!el || !z) return;
    measureZoomBlocks(el);
    // 足された記録のうちタイトルのない github・pr を集まりに入れ、入れたものがあれば読み直す
    if (z.ready && !z.error) noteUntitled(z.events);
    // 初めて読んだ分を描いたら、押した項目を真ん中に置き、画面を埋め始める。埋めている間は、読み足すたびに置き直す
    if (z.ready && (!zoomCentered || zoomFilling)) {
      if (!zoomCentered) {
        zoomCentered = true;
        zoomFilling = true;
      }
      const li = zoomCenterLi(el, z);
      if (li) el.scrollTop = zoomCenterTop(el, li);
      queueMicrotask(zoomEdges);
      return;
    }
    if (anchor && anchor.el === el) zoomRestore(el, anchor);
    if (zoomCentered) queueMicrotask(zoomEdges);
  }

  /** 人がスクロールの操作を始めた。画面を埋めている間なら、埋め終えて、見えている項目で位置を保つ。 */
  function zoomTouched() {
    zoomFilling = false;
  }

  /** 8 行を超えるフィールドにマーク（data-over）を付ける。まだ測っていないフィールドだけ測る（大きさが変わったら、開いたフィールドも含めて測り直す）。 */
  function measureZoomBlocks(root, again = false) {
    for (const blk of root.querySelectorAll('.zblk[data-clamp]')) {
      if (blk.dataset.measured && !again) continue;
      const inner = blk.querySelector(':scope > .zin');
      blk.dataset.measured = '1';
      // 全文の高さ（開いたフィールドも切ったフィールドも scrollHeight）と、8 行に上下の余白を足した高さを比べる
      const s = getComputedStyle(inner);
      const limit = 8 * parseFloat(s.lineHeight) + parseFloat(s.paddingTop) + parseFloat(s.paddingBottom);
      if (inner.scrollHeight > limit + 1) blk.dataset.over = '1';
      else delete blk.dataset.over;
    }
  }

  /** タイムラインの並び。手元の記録と日付が前と同じなら、前に作ったものを使う。 */
  let zoomMemo = null;
  function zoomBuilt(events) {
    const day = new Date().setHours(0, 0, 0, 0);
    const m = zoomMemo;
    if (!m || m.events !== events || m.day !== day) zoomMemo = { events, day, build: zoomBuild(events, Date.now()) };
    return zoomMemo.build;
  }

  /** 詳細の、中をスクロールさせる箱。記録と会話を時刻の順に縦に並べる（新しいものが下）。置く側（view-record.js）は .zcol にする。 */
  function zoomPane() {
    const z = state.zoom;
    return html`<div class="zscroll" id="zoomScroll">${z ? zoomBody(z) : html`<div class="zload" role="status"><span class="zspin" aria-hidden="true"></span>読み込んでいます</div>`}</div>`;
  }

  /** 詳細の内容。読み込み中、読めなかった理由、記録と会話の並び。 */
  function zoomBody(z) {
    const build = z.ready && !z.error ? zoomBuilt(z.events) : { items: [], pairs: new Map(), notices: new Map() };
    const { items } = build;
    const sel = zoomTarget(build, z.center);
    const loader = text => html`<div class="zload" role="status"><span class="zspin" aria-hidden="true"></span>${text}</div>`;
    let body;
    if (!z.ready) body = loader('読み込んでいます');
    else if (z.error) {
      body = html`<div class="zempty"><p class="none">${`読み込めませんでした。${z.error.message || ''}`}</p><button type="button" class="btn sm" data-zoom-retry>読み直す</button></div>`;
    } else if (!items.length) body = html`<p class="none zempty">記録はありません</p>`;
    else {
      body = html`${z.loadingOld ? loader('前を読み込んでいます') : ''}
        <ol class="ztl">${repeat(items, it => it.key, it => zoomItem(it, sel, z, build))}</ol>
        ${z.loadingNew ? loader('続きを読み込んでいます') : ''}`;
    }
    return body;
  }

  function zoomItem(it, sel, z, build) {
    if (it.kind === 'day') return html`<li class="zday" data-k="${it.key}">${it.label}</li>`;
    if (it.kind === 'branch') return html`<li class="zbr" data-k="${it.key}">${tagSvg('github')}<span>${branchLabel(it.branch)}</span></li>`;
    const { e } = it;
    const group = itemEvents(it);
    // 1 つのコマンドからできた記録をまとめた項目。見出しを記録の数だけ並べ、それぞれの見出しの字とコマンドの対応する部分を同じ色にする
    const many = group.length > 1;
    const parts = many ? partColors(group) : null;
    const tags = knownTags(e);
    const talk = e.kind === 'talk' || tags.includes('talk');
    const danger = !many && tags.includes('danger');
    const blocks = [];
    if (e.kind === 'blocked' || typeof e.reason === 'string' || typeof e.reason_code === 'string') {
      const why = e.reason || e.category;
      if (why) blocks.push(html`<p class="zwhy">${why}</p>`);
    }
    // 人格が打った Bash のコマンドのフィールドには、右上にコピーを置き、下の段に「🛟 解説 ↗」を置く（ほかのフィールドは対象にしない）
    const bash = e.tool === 'Bash' && typeof e.command === 'string' && !!e.command;
    if (typeof e.command === 'string' && e.command) {
      const text = parts ? partText(e.command, parts.spans) : e.command;
      blocks.push(zoomBlock(z, `${e.seq}:c`, 'code', text, danger, bash));
    }
    // ツールの主な入力は、コマンドと同じフィールドに出す（短い入力も）
    if (typeof e.input === 'string' && e.input) blocks.push(zoomBlock(z, `${e.seq}:i`, 'code', e.input));
    // record_findings で記録した指摘（指摘なしの回は持たないので、フィールドを出さない）
    const findings = arr(e.findings).filter(f => f && typeof f.ref === 'string' && typeof f.summary === 'string');
    if (findings.length) blocks.push(zoomFindings(z, `${e.seq}:f`, findings));
    // 文の中の番号と、issue・PR の記録の ↗ は den の中のページへのリンク（links.js）。番号だけのものは詳細の人格のリポジトリ
    const persona = e.persona ?? zoomOf();
    if (talk && typeof e.body === 'string' && e.body) blocks.push(zoomBlock(z, `${e.seq}:b`, 'body', ctx.linked(e.body, persona)));
    // サブエージェントの結果は、要約の全文を本文のフィールドに出す（要約を作っている間は点を明滅させる。#811）
    const returned = isReturned(e);
    if (returned) blocks.push(zoomBlock(z, `${e.seq}:b`, 'body', typeof e.summary === 'string' ? ctx.linked(e.summary, persona) : digestDots()));
    const meta = [
      // サブエージェントの記録は、下の段の頭に、どのサブエージェントか（スキルの名前か種類、頼んだときの説明）
      typeof e.agent === 'string' ? `サブエージェント${e.agent_name ? `（${e.agent_name}）` : ''}${e.agent_description ? `「${e.agent_description}」` : ''}` : null,
      e.tool,
      e.description ? `「${e.description}」` : null,
      e.path ? html`<code>${e.path}</code>` : null,
      e.failed === 1 && e.kind !== 'blocked' ? '失敗' : null,
    ].filter(x => x !== null && x !== undefined && x !== '');
    const ask = bash ? explainButton(e.seq) : '';
    const cls = ['zi', group.some(x => x.seq === sel) ? 'sel' : '', danger ? 'danger' : ''].filter(Boolean).join(' ');
    // 時刻は見出しの右端（↗ の左）。見出しがいくつかあれば、1 つ目の行だけに出す
    const time = html`<span class="ztime">${clockOf(e.at)}</span>`;
    const heads = talk
      ? html`<div class="zhd">${talkTitle(e, build.notices.get(e.seq) ?? null)}${time}${ctx.extLink(e, persona, 'zext')}</div>`
      : group.map((x, i) => zoomHead(x, persona, i ? '' : time, many, parts ? parts.colors.get(x.seq) : undefined));
    // まとめた項目は、まとめた記録の seq を data-seqs に並べる（読み足しで key が変わっても、位置合わせと端の削りで同じ項目を探せる。zoomItemOf）
    return html`<li class="${cls}" data-k="${it.key}" data-seq="${e.seq}" data-seqs="${many ? group.map(x => x.seq).join(' ') : nothing}">
      ${heads}
      ${blocks}
      ${ask ? html`<div class="zmeta zask"><p>${meta.map((x, i) => html`${i ? ' · ' : ''}${x}`)}</p>${ask}</div>` : meta.length ? html`<p class="zmeta">${meta.map((x, i) => html`${i ? ' · ' : ''}${x}`)}</p>` : ''}
    </li>`;
  }

  /**
   * 会話でない記録の見出し（タグのアイコンと文、github・pr のタイトル、時刻、↗）。
   * まとめた項目（many）では見出しごとに危険の色を付け、color があれば文をその色でハイライトする（コマンドの対応する部分と同じ色）。
   */
  function zoomHead(e, persona, time, many, color) {
    const tags = knownTags(e);
    const text = e.kind === 'web' ? webTitle(e.text) : ctx.linked(e.text, persona);
    const head = html`<span class="zttl">${color === undefined ? text : html`<span class="zpart" data-c="${color}">${text}</span>`}</span>`;
    // github・pr の記録のタイトルは、見出しのすぐ下に出す（字の左端は見出しの字に揃える）。タイトルがまだなければ出さない
    const title = (e.kind === 'github' || e.kind === 'pr') && typeof e.title === 'string' && e.title ? ctx.linked(e.title, persona) : '';
    const cls = many && tags.includes('danger') ? 'zhd danger' : 'zhd';
    return html`<div class="${cls}">${subagentMark(e)}${tagIcons(tags)}${title ? html`<span class="zhw">${head}<span class="zsub">${title}</span></span>` : head}${time}${ctx.extLink(e, persona, 'zext')}</div>`;
  }

  /** コマンドの全文のうち、記録を検出した部分（spans。partColors）を、その記録の見出しと同じ色でハイライトする。 */
  function partText(command, spans) {
    const out = [];
    let at = 0;
    for (const s of spans) {
      if (s.from > at) out.push(command.slice(at, s.from));
      out.push(html`<span class="zpart" data-c="${s.color}">${command.slice(s.from, s.to)}</span>`);
      at = s.to;
    }
    if (at < command.length) out.push(command.slice(at));
    return out;
  }

  /**
   * 下の段の「🛟 解説 ↗」。サポートのセッションへの本物のリンクにし、押したら（中ボタンも）explain_command でプロンプトを届ける（explainPressed）。
   * まだ一度も動いておらず session_url がなければボタンにし、押すとプロンプトを届けてから、サポートの紹介のダイアログを開いて待つ。
   * サポートが一覧にいないときと、サポート自身の詳細では出さない。見た目は押しても変わらず、何度でも押せる。
   */
  function explainButton(seq) {
    const p = supportOf();
    if (!p || zoomOf() === p.id || isSupport(byId(zoomOf()) || {})) return '';
    const url = httpUrl(p.session_url);
    const body = html`<span class="supe" aria-hidden="true">🛟</span>解説`;
    return url
      ? html`<a class="zexplain" href="${url}" target="_blank" rel="noopener" data-explain="${seq}" aria-label="サポートに解説を頼む">${body}<span class="zexx">${EXT_SVG}</span></a>`
      : html`<button type="button" class="zexplain" data-explain="${seq}" aria-haspopup="dialog" aria-label="サポートに解説を頼む">${body}<span class="zexx">${EXT_SVG}</span></button>`;
  }

  /** 詳細に出している記録 seq のコマンド。なければ null。 */
  function commandOf(seq) {
    const e = state.zoom && state.zoom.events.find(x => x.seq === seq);
    return e && typeof e.command === 'string' && e.command ? e.command : null;
  }

  /**
   * 「解説」を押した。リンクはそのままブラウザが開く（止めない）。den に explain_command で頼み（サポートがオフなら den がオンにし、オンラインになったら届ける）、
   * 頼めなければ知らせる。リンクでない（session_url のない）ときは、サポートの紹介のダイアログを開いて、オンになるのを待つ。
   */
  async function explainPressed(el) {
    const seq = Number(el.dataset.explain);
    const persona = zoomOf();
    if (el.tagName !== 'A') ctx.openSupportDialog({ wait: true, from: el });
    // 頼むのは記録の seq だけ。コマンドは den が記録から引く（コンソールから自由な文を渡さない）
    if (!commandOf(seq) || !persona) return;
    try {
      if (!ctx.port) throw { code: 'no_port', message: 'den につながっていません' };
      await ctx.port.call('explain_command', { persona, seq });
    } catch (error) {
      ctx.toast(ctx.actionFailed(error || {}, 'サポートへの解説の依頼'));
    }
  }

  /** 右上のコピーを押した。コマンドをクリップボードにコピーし、アイコンをチェックに替えて 2 秒で戻す。コピーできなければ知らせる。 */
  let copiedTimer = 0;
  function copyPressed(el) {
    const id = el.dataset.zcopy;
    const command = commandOf(Number(id.split(':')[0]));
    if (!command) return;
    const done = () => {
      clearTimeout(copiedTimer);
      set({ zoomCopied: id });
      copiedTimer = setTimeout(() => { if (state.zoomCopied === id) set({ zoomCopied: null }); }, 2000);
    };
    const failed = () => ctx.toast('コマンドをコピーできませんでした');
    try {
      const p = navigator.clipboard && navigator.clipboard.writeText(command);
      if (p && p.then) p.then(done, failed);
      else failed();
    } catch {
      failed();
    }
  }

  /** click。詳細のコピーと「解説」を受けたら true（リンクはブラウザに開かせる）。 */
  function zoomActionClick(e) {
    const copy = e.target.closest('[data-zcopy]');
    if (copy) { copyPressed(copy); return true; }
    const ask = e.target.closest('[data-explain]');
    if (ask) { explainPressed(ask); return true; }
    return false;
  }

  /** auxclick（中ボタン）。「解説」のリンクなら新しいタブで開くので、click と同じく頼む。 */
  function zoomActionAux(e) {
    if (e.button !== 1) return;
    const ask = e.target.closest && e.target.closest('a[data-explain]');
    if (ask) explainPressed(ask);
  }

  /**
   * 会話の見出し。相手の絵文字と名前だけ。送ったものは前に返信の矢印、届かなかったものは名前の後に「届かず」。
   * メッセージの記録は詳細の人格から見た向きと相手、事実の記録（メッセージを指さないもの）はその記録の向きと相手。
   * 届き方は、メッセージの記録が持つ status（今の値）。なければ noticed（タイムラインの中の事実の記録から決めたもの）。
   */
  function talkTitle(e, noticed) {
    const message = isTalkMessage(e);
    const sent = message ? e.from_persona === zoomOf() : e.direction === 'sent';
    const peer = message ? (sent ? e.to_persona : e.from_persona) ?? null : e.peer;
    const label = message ? { peer, peer_name: (sent ? e.to_name : e.from_name) ?? null } : e;
    const { emoji, name } = peerLabel(label, peer ? byId(peer) : null);
    const status = sent ? talkStatus(e, (message ? e.status : null) ?? noticed ?? null) : null;
    const miss = status === 'undelivered' ? '届かず' : status === 'refused' ? '断られた' : '';
    return html`<span class="zttl ztalk">${sent ? html`<span class="zrep" role="img" aria-label="送った">${REPLY_SVG}</span>` : ''}${ctx.personaLink(peer, html`<span class="zem" aria-hidden="true">${emoji}</span><span class="zname">${name}</span>`, 'zwho')}${miss ? html`<span class="zmiss">${miss}</span>` : ''}</span>`;
  }

  /**
   * コマンドか会話の本文のフィールド。8 行を超えたら切り、下端の中央に全文を開くボタンを重ねる。押すとその場で全文を開く（もう一度押すと閉じる）。
   * copy なら、右上にアイコンだけのコピーのボタンを置く（コピーした直後の 2 秒はチェック）。
   */
  function zoomBlock(z, id, kind, text, crit = false, copy = false) {
    const open = z.open.has(id);
    const copied = copy && state.zoomCopied === id;
    return html`<div class="zblk ${kind}${crit ? ' crit' : ''}${open ? ' open' : ''}${copy ? ' hascp' : ''}" data-clamp data-zexp="${id}">
      <div class="zin">${text}</div>
      ${copy ? html`<button type="button" class="zcopy${copied ? ' ok' : ''}" data-zcopy="${id}" aria-label="${copied ? 'コピーしました' : 'コピー'}">${copied ? CHECK_SVG : COPY_SVG}</button>` : ''}
      <button type="button" class="zmore" data-zexp="${id}" aria-label="全文表示">${CHEVRON_SVG}</button>
    </div>`;
  }

  /**
   * 記録した指摘のフィールド（record_findings の記録）。1 件 1 行、記号の順（den が記録した順）。記号は issue の列と同じ形（.frf）。
   * 行の数でなく件数で切る。FINDINGS_FOLD 件を超える回は FINDINGS_FOLD 件まで出し、コマンドのフィールドと同じく下を薄くして全文表示のボタンを置く（押すと全件）。
   */
  function zoomFindings(z, id, findings) {
    const many = findings.length > FINDINGS_FOLD;
    const open = z.open.has(id);
    const rows = many && !open ? findings.slice(0, FINDINGS_FOLD) : findings;
    const ref = text => {
      const cut = text.lastIndexOf('-');
      return html`<span class="frf">${text.slice(0, cut + 1)}<b>${text.slice(cut + 1)}</b></span>`;
    };
    return html`<div class="zblk findings${open ? ' open' : ''}" data-over=${many ? '1' : nothing} data-zexp="${id}">
      <div class="zin"><ol class="zfd">${rows.map(f => html`<li>${ref(f.ref)}<span class="zfs">${f.summary}</span></li>`)}</ol></div>
      ${many ? html`<button type="button" class="zmore" data-zexp="${id}" aria-label="全文表示">${CHEVRON_SVG}</button>` : ''}
    </div>`;
  }

  return {
    zoomActionClick, zoomActionAux, openZoomAt, dropZoom, zoomPane, zoomCarry, zoomTouched, zoomReset, zoomFollow, zoomEdits, zoomPatch, zoomEdges, toggleZoomBlock, zoomBefore, zoomAfter, measureZoomBlocks,
  };
}
