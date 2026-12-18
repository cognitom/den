// コンソールのリポジトリの画面（/r/<短縮名>）のメンバー。全員のログを 1 人 1 列で横に並べる（#1159）。
// - 列はメイン、担当の順（オフラインの人格も出す）。並びは、出している間は変えない。日記を待っている増やしも、列の場所に待っていることを出す。
// - 記録はリポジトリ 1 つ分をまとめて受け（load.js の state.team）、人格ごとに分けて出す。項目の描画は view-stream.js の memberStream。
// - 左端に、リポジトリの記録と全体の記録の列（出来事の列）を置く（#1160）。リポジトリの一覧を並べられる幅と、レールを並べない幅では、横にスクロールしても左に残す。
// - 全部の列に、出来事の列の記録から決めた同じ時刻の点線（apply.js の timeLines）を入れ、どの列をスクロールしても点線をそろえる（members-align.js）。
// - 1 列の幅（スマホ）では、1 人ずつ画面の幅いっぱいに出す（#1162）。左右に払うか、下のタブを押して替える。出来事の列は出さず、点線の下にその時刻の出来事を書く。縦の位置は members-one.js。
// 文脈（ctx）を受けて関数を返す。ほかのモジュールの関数は、使うときに ctx から読む。
import { html, nothing } from 'lit-html';
import { keyed } from 'lit-html/directives/keyed.js';
import { repeat } from 'lit-html/directives/repeat.js';
import { byMember, sharedEvents, timeLines } from './apply.js';
import { $, REDUCED, STATE_LABEL, TAGS, feedHas, isOn, label, mainOf, paneStep, revealTab, scopeRepo, set, state } from './common.js';
import { PLUS_SVG } from './icons.js';
import { createMembersAlign } from './members-align.js';
import { createMembersOne } from './members-one.js';

/** メンバーの状態の初めの形。panel.js の store に足す。 */
export const MEMBERS_STATE = {
  team: null, // リポジトリ 1 つ分の記録 { repo, events（新しい順）, more, versions }（apply.js の applyTeam）。届くまでは null
  sessionsOf: {}, // 人格の id ごとの、前のセッション（人格のメニューの「近日の記録」。load.js の loadSessions）
  menuOf: null, // 人格のメニューかマージ権のメニュー（personaOpen・mergeOpen）を開いている列の人格の id
  memberOn: null, // 1 人ずつ出す幅で、選んだ人格の id。一覧にいなければ shownMember が決める
};

/** 一番古い記録からこの距離まで戻したら、古い記録を追加読み込みする。指で勢いよく送っても、端に着く前に届くだけ取る。 */
const OLDER_AT = 900;
/** 上の端で指をこの距離まで下へ引いたら、古い側へ送ろうとしたとみなす。 */
const PULL_MIN = 10;
/** 列が埋まるまで自分から追加読み込みする回数の上限。長く動いていない人格の列のために、さかのぼり続けない。 */
const FILL_MAX = 5;

export function createViewMembers(ctx) {
  /* ---------- 描画 ---------- */
  const NONE = [];
  let split = { events: null, by: new Map(), shared: NONE, lines: NONE };
  /** 人格ごとの記録（by）、リポジトリと全体の記録（shared）、全部の列に入れる点線（lines）。記録が替わったときだけ分け直す。点線が同じなら前の並びを使う（列の流れを作り直さない）。 */
  function recordsOf(team) {
    const events = team ? team.events : null;
    if (split.events !== events) {
      const shared = sharedEvents(events), lines = timeLines(shared), was = split.lines;
      const same = lines.length === was.length && lines.every((l, i) => l.key === was[i].key && l.at === was[i].at && l.day === was[i].day);
      split = { events, by: byMember(events), shared, lines: same ? was : lines };
    }
    return split;
  }

  /** 1 人ずつ出す幅か。 */
  const one = () => state.cols === 1;
  const idOf = e => (e.p ? e.p.id : e.wait.id);

  let order = null; // 列の並び { repo, ids, at（1 人ずつ出す幅で、出している列の順番） }。列を出している間だけ持つ（membersAfter）
  /**
   * 列の並び。出したときの並び（ctx.memberRows）を、出している間は保つ。状態や最後に動いた時刻が変わっても、読んでいる列を動かさない。
   * 後から増えた列は最後に足す。待っている増やしと、その後に一覧に出る担当は同じ id なので、同じ場所に出る。
   */
  function rowsInOrder(repo) {
    const rows = new Map();
    for (const e of ctx.memberRows(repo)) {
      const id = idOf(e);
      if (e.p || !rows.has(id)) rows.set(id, e);
    }
    if (!order || order.repo !== repo) order = { repo, ids: [], at: 0 };
    for (const id of rows.keys()) if (!order.ids.includes(id)) order.ids.push(id);
    return order.ids.filter(id => rows.has(id)).map(id => rows.get(id));
  }

  /** 1 人ずつ出す幅で、出す人格の id。rows は列の並び。選んだ人格が一覧から外れたら、同じ順番の列（なければ最後の列）。 */
  const shownMember = rows => (rows.find(e => idOf(e) === state.memberOn) ?? rows[Math.min(order.at, rows.length - 1)]);
  const shownId = rows => (rows.length ? idOf(shownMember(rows)) : null);

  /** 担当を増やすシートを開く「＋」。列を並べる幅では右の余白の中央、1 人ずつ出す幅では下のタブの右端の、どちらか 1 つだけを出す（シートを閉じると、この id にフォーカスを戻す。view-team.js の setSheet）。 */
  const addButton = () => html`<button type="button" class="madd" id="memberAdd" data-split-new aria-haspopup="dialog" aria-label="担当を増やす" title="担当を増やす">${PLUS_SVG}</button>`;

  let pin = false; // 横にスクロールしても、出来事の列を左に残すか
  /**
   * 出来事の列とメンバーの列。一番右の列の後ろに、列の幅の半分の余白を空け、中央に「＋」（addButton）を置く。main はリポジトリのメイン、menu は ☰（レールを並べていない幅だけ）。
   * 1 人ずつ出す幅では、出来事の列と余白を出さず、☰ をどの列の見出しにも置く。
   */
  function membersView(main, menu) {
    const team = state.team && state.team.repo === main.repo ? state.team : null;
    const { by, shared, lines } = recordsOf(team);
    // 質問のカードを出す境。さかのぼって読んだ一番古い記録の時刻（view-stream.js の streamSince と同じ考え）
    const since = !team ? Infinity : team.more && team.events.length ? team.events.at(-1).at : -Infinity;
    const single = one(), rows = rowsInOrder(main.repo), on = shownId(rows);
    const said = ctx.memberItems(`log:${main.repo}`, shared, NONE, lines);
    // 見出しの ☰ は、見えている列にだけ id を付ける
    const look = id => ({ lines, team, said: single ? said : null, log: main.id, menu: single ? ctx.drawerButton(id === on ? 'drawerBtn' : nothing) : '' });
    // レールを並べていない幅では、☰ が左端の列の見出しにあるので、その列を残す。
    // 1 列の幅になった直後、1 列に作り直す前にも 1 回描くので、そのときは前のままにする（左端に見えている列を membersCarry が測り違えない）
    if (ctx.wide()) pin = ctx.dockable() || !ctx.docked();
    return keyed(single, html`<div class="mcols${single ? ' one' : pin ? ' pin' : ''}" id="mcols">
      ${single ? '' : sharedColumn(main, menu, shared, said, team)}
      ${repeat(rows, e => e.key, e => (e.wait ? waitColumn(e.wait, look(e.wait.id)) : column(e.p, by.get(e.p.id) ?? NONE, since, look(e.p.id))))}
      ${single ? '' : html`<div class="mtail">${addButton()}</div>`}
    </div>`);
  }

  /** 記録のない列に出す文。events はその列の、絞り込む前の記録。 */
  const noneText = (team, events) => (!team ? '読み込み中…' : events.length && !TAGS.every(feedHas) ? '選んだタグの記録はありません' : team.more ? '最近の記録はありません。' : 'まだ記録がありません。');
  /**
   * 列の中身。items は点線を含む流れ、text は記録のない列に出す文。縦の位置をそろえる余白は .mbody に付ける（members-align.js）。
   * said（出来事の列の流れ）があれば、それぞれの点線の下に、その時刻の出来事を書く。log は、出来事を押したときに詳細を開く人格（リポジトリのメイン）の id。
   */
  const flow = (id, items, text, { said = null, log } = {}) => html`<div class="mflow"><div class="mbody">${items.length ? ctx.memberStream(id, said ? weave(items, said) : items, log) : ''}${items.every(it => it.kind === 'line') ? html`<p class="none">${text}</p>` : ''}</div></div>`;

  /** 出来事の列の流れ said を、同じ点線の下に分けて入れた流れ。点線はどちらの流れも同じ。 */
  function weave(items, said) {
    const under = new Map();
    let at = null;
    for (const it of said) {
      if (it.kind === 'line') under.set(it.key, at = []);
      else at?.push({ ...it, shared: true });
    }
    return items.flatMap(it => (it.kind === 'line' ? [it, ...(under.get(it.key) ?? NONE)] : [it]));
  }

  /**
   * 出来事の列。見出しはリポジトリの絵文字と名前と、右端に全部の列に効く絞り込み。1 人ずつ出す幅では、この列を出さず、絞り込みは人格のメニューに置く（view-shell.js の personaMenu）。
   * 記録は点線だけで区切り、どちらの記録かは出さない。said は記録 events の流れ。
   */
  function sharedColumn(main, menu, events, said, team) {
    return html`<section class="mcol mlog" data-log="${main.id}" aria-label="${`${main.display_name} の出来事`}">
      <div class="mhead${menu ? ' hasmenu' : ''}">${menu}<h1 class="rtitle ibt"><span aria-hidden="true">${main.emoji}</span><span class="lname">${main.display_name}</span></h1>${ctx.feedPick()}</div>
      ${flow(main.id, said, noneText(team, events))}
    </section>`;
  }

  function column(p, events, since, { lines, team, said, log, menu }) {
    return html`<section class="mcol${isOn(p) ? '' : ' off'}" data-col="${p.id}" data-member="${p.id}" aria-label="${label(p)}">
      <div class="mhead">${menu}${ctx.memberHead(p)}${ctx.mergePick(p)}</div>
      ${ctx.mergeNote(p)}
      ${flow(p.id, ctx.memberItems(p.id, events, ctx.memberQuestions(p.id, since), lines), noneText(team, events), { said, log })}
    </section>`;
  }

  /** 日記を待っている増やしの列。見出しに回るアイコンと担当の名前、中身に「<引き継ぎ元> の日記を待っています」。 */
  const waitColumn = (w, { lines, said, log, menu }) => html`<section class="mcol" id="${`wait-${w.id}`}" data-member="${w.id}" aria-label="${w.name}">
      <div class="mhead">${menu}<span class="zspin" aria-hidden="true"></span><h2 class="mname">${w.name}</h2></div>
      ${flow(w.id, ctx.memberItems(`wait:${w.id}`, NONE, NONE, lines), ctx.waitText(w), { said, log })}
    </section>`;

  /** 1 人ずつ出す幅の、下の人格のタブ。状態の丸と名前。並びは列と同じで、入らなければ横にスクロールする。右端の「＋」はタブではないので、role="tablist" の外に置く。ほかの幅と、記録の詳細を全面に出している間（view-record.js）は何も出さない。 */
  function memberTabs() {
    const main = one() && !state.recordAt && state.repoView === 'members' && ctx.repoBodyShown() ? mainOf(scopeRepo) : null;
    if (!main) return nothing;
    const rows = rowsInOrder(main.repo), on = shownId(rows);
    return html`<div class="sb"><div class="tablist hswitch" id="memberTabs"><div class="tabset" role="tablist" aria-label="担当">${repeat(rows, e => e.key, e => html`<button type="button" role="tab" data-member-tab="${idOf(e)}" aria-selected="${idOf(e) === on}" aria-controls="mcols">${e.wait
      ? html`<span class="zspin" aria-hidden="true"></span><span>${e.wait.name}</span>`
      : html`<span class="dot ${e.p.state}" aria-hidden="true"></span><span>${label(e.p)}<span class="vhide">（${STATE_LABEL[e.p.state] || e.p.state}）</span></span>`}</button>`)}</div>${addButton()}</div></div>`;
  }

  /* ---------- 1 人ずつ出す幅の、横の移動 ----------
     列の並び（#mcols）を横にスクロールして替える。払う動きと列の吸着はブラウザに任せ（panel.css の .mcols.one）、着いた列を選ぶ。 */
  /** 横の動きが続いているとみなす時間（ms）。払った指を離した後と、タブで移っている間。 */
  const SLIDE = 150, GOING = 1000;
  let touching = false; // 指を置いている
  let slide = { bar: null, until: 0 }; // 横に動いている列の並びの要素と、動きが続いているとみなす時刻の終わり。幅が変わって作り直した並びには効かない
  const slides = bar => { slide = { bar, until: performance.now() + SLIDE }; };
  let barWide = 0; // 列の並びの、最後に合わせたときの幅
  let going = null; // タブを押して移っている先 { id, until }
  const memberColumns = () => [...document.querySelectorAll('#mcols > [data-member]')];
  const columnOf = id => memberColumns().find(el => el.dataset.member === id) ?? null;
  /** 列を左端に置く、列の並びのスクロールの位置。 */
  const leftOf = el => el.offsetLeft - el.parentElement.firstElementChild.offsetLeft;
  /** 選んでいる列（shownMember と同じ決め方）と、その .mflow。 */
  const shownColumn = () => columnOf(state.memberOn) ?? memberColumns().slice(0, (order?.at ?? 0) + 1).at(-1) ?? null;
  const shownFlow = () => shownColumn()?.querySelector('.mflow') ?? null;
  const inShownColumn = el => !!shownColumn()?.contains(el);
  /** 人格を替えたら、前の人格の列で開いていたメニューは閉じる。 */
  const choose = id => set({ memberOn: id, personaOpen: false, recentOpen: false, modelOpen: false, feedOpen: false, mergeOpen: false, flagMenu: null });

  /** 列の並びが横に動いた。半分より多く見えている列を選ぶ。タブで移っている間は、着くまで途中の列を選ばない。 */
  function slid(bar) {
    // 幅が変わって、ブラウザが位置を合わせた（keepColumn が合わせ直す）
    if (one() && bar.clientWidth !== barWide) return;
    const now = performance.now();
    slides(bar);
    if (!one() || !bar.clientWidth) return;
    if (going && now < going.until) {
      const to = columnOf(going.id);
      if (to && Math.abs(bar.scrollLeft - leftOf(to)) < 2) going = null;
      if (to) return;
    }
    going = null;
    const el = memberColumns()[Math.round(bar.scrollLeft / paneStep(bar))];
    if (el && el !== shownColumn()) choose(el.dataset.member);
  }
  /** 下のタブを押した。その人格の列へ横に動かす。受けたら true。 */
  function memberTabClick(e) {
    const id = e.target.closest('[data-member-tab]')?.dataset.memberTab;
    if (!id) return false;
    const el = columnOf(id);
    if (!el) return true;
    going = { id, until: performance.now() + GOING };
    choose(id);
    $('mcols').scrollTo({ left: leftOf(el), behavior: REDUCED.matches ? 'instant' : 'smooth' });
    return true;
  }
  /** 選んだ列を画面に合わせる（大きさか列の並びが変わったとき）。払っているか、タブで移っている間は触らない。 */
  function keepColumn() {
    const bar = $('mcols'), el = one() ? shownColumn() : null;
    if (!el) return;
    barWide = bar.clientWidth;
    order.at = memberColumns().indexOf(el);
    const now = performance.now();
    const sliding = slide.bar === bar && now < slide.until;
    if (!touching && !sliding && !(going && now < going.until) && Math.abs(bar.scrollLeft - leftOf(el)) >= 1) bar.scrollTo({ left: leftOf(el), behavior: 'instant' });
    revealTab($('memberTabs'));
  }

  /* ---------- 列のスクロール ----------
     位置はコンソールが決める（members-align.js、1 人ずつ出す幅では members-one.js。ブラウザのスクロールアンカーは止める。panel.css の .mflow）。 */
  const aligns = { many: createMembersAlign(), one: createMembersOne(shownFlow) };
  const align = () => (one() ? aligns.one : aligns.many);
  const sizes = new ResizeObserver(() => { if (align().settle()) keepColumn(); });
  /** 描く前の列の位置（membersAfter に渡す）。 */
  const membersBefore = () => align().before();
  let carried = null; // 1 人ずつ出す形と列を並べる形を行き来するときに、作り直す列へ引き継ぐ位置（membersCarry）
  /**
   * 幅が変わって、列の並びを作り直す（Fold を開いた、閉じた）。見ていた位置を覚え、次の形で出す人格を state に当てる値で返す。cols は新しい列の数。
   * 閉じたときは、左端に見えていたメンバーの列（半分より多く隠れた列は飛ばす）。開いたときは今の人格で、その列を左端に出す（showAtLeft）。
   */
  function membersCarry(cols) {
    if ((cols === 1) === one() || !$('mcols')) return {};
    const edge = document.querySelector('#mcols.pin > .mlog')?.getBoundingClientRect().right ?? $('mcols').getBoundingClientRect().left;
    const el = one() ? shownColumn() : memberColumns().find(c => { const r = c.getBoundingClientRect(); return r.right - edge >= r.width / 2; });
    if (!el) return {};
    carried = align().carry(el.querySelector('.mflow')) ?? carried;
    return { memberOn: el.dataset.member };
  }
  let wanted = null; // 見せるよう頼まれた人格の id（showMember）。その列を描いたら null
  /** 人格 id の列を見せる。1 人ずつ出す幅ではその人格に替え、列を並べる幅では描いた後に左端に出す。まだ列を出していなければ、出してから。 */
  function showMember(id) {
    wanted = id;
    going = null;
    slide = { bar: null, until: 0 }; // リンクを押した指を離した直後でも、描いた後に列を合わせる（keepColumn）
    choose(id);
  }
  /** 頼まれた列を描いていれば true。一覧が届いても列がない（おいとました）人格は忘れる。 */
  function settleMember() {
    const found = wanted !== null && !!columnOf(wanted);
    if (found || state.phase === 'ready') wanted = null;
    return found;
  }
  /** 列を並べる幅で、選んでいる列を左端に出す。初めの列なら、固定しない出来事の列も一緒に見せる。 */
  function showAtLeft() {
    const el = shownColumn();
    if (el && el === memberColumns()[0]) $('mcols').scrollTo({ left: 0, behavior: 'instant' });
    else el?.scrollIntoView({ block: 'nearest', inline: 'start', behavior: 'instant' });
  }
  /** 描いた後に列の位置を合わせる。 */
  function membersAfter(was) {
    const from = carried;
    carried = null;
    if (!align().settle(was, from, shownFlow())) { order = going = null; return; }
    const jump = settleMember();
    if ((from || jump) && !one()) showAtLeft();
    keepColumn();
    for (const el of document.querySelectorAll('#mcols .mflow, #mcols .mbody > *')) sizes.observe(el);
    fill();
  }

  let fills = 0, fillGen = null, fillTags = null;
  /** 記録が画面の高さに足りない列があれば、古い記録を追加読み込みする（FILL_MAX 回まで。記録を置き換えるか、絞り込みを替えたら数え直す）。 */
  function fill() {
    if (fillGen !== ctx.teamGen || fillTags !== state.feedTags) { fillGen = ctx.teamGen; fillTags = state.feedTags; fills = 0; }
    if (fills >= FILL_MAX || !ctx.canLoadTeam() || !align().short()) return;
    fills++;
    ctx.loadTeamOlder();
  }

  const flowOf = e => e.target.closest?.('.mflow') ?? null;
  /** 列のスクロール（scroll は泡立たないので、捕捉で受ける）。人が一番古い記録の近くまで戻したら、古い記録を追加読み込みする（全部の列にまとめて足す）。 */
  async function membersScroll(e) {
    if (e.target.id === 'mcols') return slid(e.target);
    if (!e.target.classList?.contains('mflow')) return;
    const left = align().scrolled(e.target);
    const oldest = state.team?.events.at(-1);
    if (left === null || left >= OLDER_AT || !oldest || asked === oldest) return;
    finger = null;
    if (await ctx.loadTeamOlder() && state.team?.events.at(-1) === oldest) asked = oldest;
  }
  let asked = null; // スクロールで読んでも増えなかったときの、手元の一番古い記録。次に指を置くまで読み直さない（読めなかったときは入れない）
  let finger = null; // 列に置いた 1 本の指の、置いた所 { x, y }。離すか、その指で読み込んだら null
  const lifted = e => {
    if (e.touches.length) return;
    align().release();
    touching = false;
    slides($('mcols'));
  };
  function membersTouch(e) {
    asked = null;
    const el = flowOf(e);
    if (el) align().hold(el);
    touching = true;
    if (e.target.closest?.('#mcols')) going = null; // 移っている途中で触れたら、止まった所から払う
    // 指を離したことは、指を置いた要素で受ける（描き直しで外れた要素の touchend は、window に届かない）
    for (const type of ['touchend', 'touchcancel']) e.target.addEventListener(type, lifted, { passive: true });
    const t = el && e.touches.length === 1 ? e.touches[0] : null;
    finger = t && { x: t.clientX, y: t.clientY };
  }
  /**
   * 上の端で、さらに古い側へ送ろうとした（ホイールは上へ、指は下へ）。位置が動かず scroll が来ないときも、古い記録を読めるようにする。
   * 主に縦へ動いたときだけ。横の動きは列の並びのスクロールなので、読まない。指は 1 回の操作で 1 回だけ読む。
   */
  function membersPull(e) {
    const el = flowOf(e);
    if (!el) return;
    align().take(el);
    if (el.scrollTop > 0) return;
    if (e.type === 'wheel') {
      if (-e.deltaY > Math.abs(e.deltaX)) ctx.loadTeamOlder();
      return;
    }
    const t = e.touches[0];
    if (!finger || e.touches.length !== 1) return;
    const down = t.clientY - finger.y;
    if (down < PULL_MIN || down <= Math.abs(t.clientX - finger.x)) return;
    finger = null;
    ctx.loadTeamOlder();
  }

  /** 列 id のメニューを開いた。横にはみ出している列なら、見える所までスクロールする。 */
  function showColumn(id) {
    const el = document.querySelector(`#mcols [data-col="${CSS.escape(id)}"]`);
    if (el) el.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }

  return { membersView, memberTabs, memberTabClick, inShownColumn, membersCarry, membersBefore, membersAfter, membersScroll, membersTouch, membersPull, showColumn, showMember };
}
