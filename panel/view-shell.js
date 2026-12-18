// コンソールの、本文の外枠、人格のメニュー、フッター、ドロワー（レール）の部品、通知の描画。panel/panel.js から分けた。
// 文脈（ctx）を受けて関数を返す。ほかのモジュールの関数（ほかの描画、読み込み、操作）は、使うときに ctx から読む。
import { html, nothing } from 'lit-html';
import { repeat } from 'lit-html/directives/repeat.js';
import {
  $, STATE_ACT, STATE_LABEL, afterNextRender, byId, commitOf, cssZoom, fullName, gkey, groups, httpUrl, isBusy, isOn, isSupport, label, mainOf, membersOf,
  rel, scopeRepo, scopedTo, set, splitsOf, state,
} from './common.js';
import {
  CHECK_SVG, CHEVRON_SVG, CLOUD_SVG, DOOR_SVG, EXT_SVG, FUNNEL_SVG, GEAR_SVG, LIST_SVG, PC_SVG, PROMPT_SVG, RELOAD_SVG, RIGHT_SVG,
  SYNC_SVG, tagSvg,
} from './icons.js';
import { MODEL_CHOICES, profileModelName } from './models.js';
import { recentItems } from './recent.js';

export function createViewShell(ctx) {

  /** 人格を出せないときの本文。ヘッダーのバーの下でスクロールさせる。 */
  const emptyView = (title, body, extra = '') => html`<div class="bhead" id="bhead"><div class="bleft">${drawerButton()}</div></div><div class="vempty"><div class="empty"><h2>${title}</h2><p>${body}</p>${extra}</div></div>`;

  /**
   * リポジトリの画面のメンバーの列（view-members.js）の見出しの、状態の丸と担当の名前と「⌄」（人格のメニュー）。
   * 1 人ずつ出す幅では、リポジトリの名前を出す所がほかにないので、メインは担当の名前の代わりにリポジトリの絵文字と名前を出す（イシューの見出しと同じ形）。
   * 列はいくつも並ぶので、メニューと、外の押下・Esc・サブメニューの置き方が頼る id は、開いている列（state.menuOf）にだけ付ける。
   */
  function memberHead(p) {
    const open = state.personaOpen && state.menuOf === p.id;
    const said = html`<span class="vhide">（${STATE_LABEL[p.state] || p.state}）</span>`;
    const name = state.cols === 1 && !p.role
      ? html`<span class="rtitle ibt" title="${p.display_name}"><span aria-hidden="true">${p.emoji}</span><span class="lname">${p.display_name}</span>${said}</span>`
      : html`<span class="mname" title="${label(p)}">${label(p)}${said}</span>`;
    // 状態の丸・名前・「⌄」をまとめて 1 つのボタンにし、名前を押してもメニューを開く
    return html`<div class="bper" id=${open ? 'personaBox' : nothing}>
      <h2 class="bph"><button type="button" class="bpname" id="${`personaPick-${p.id}`}" data-persona-toggle="${p.id}" aria-haspopup="menu" aria-expanded="${open}" aria-controls=${open ? 'personaMenu' : nothing}>
        <span class="dot ${p.state}" aria-hidden="true"></span>${name}<span class="bpchev" aria-hidden="true">${CHEVRON_SVG}</span>
      </button></h2>
      ${open ? personaMenu(p) : ''}
    </div>`;
  }

  /**
   * 開いている人格のメニュー。上から「チャットを開く」（稼働中のセッションを別のタブで開く）、「近日の記録」（右にサブメニューを出す）、
   * 「モデル」（右に今の指定。指定なしはプロファイルの既定のモデルの名前で、それもなければ「既定」。右にサブメニューを出し、
   * 「既定（Opus）」・区切り線・Fable・Opus・Sonnet・Haiku の今の指定にチェック）、区切り線、
   * オンラインの人格の「ひと眠り」、状態に応じた「オンにする」「オフにする」、オフラインの担当の「おいとま」（押すと確認を出す）。区切り線より下の操作がなければ（接続中の人格）、線も出さない。
   * 稼働中のセッションがなければ「チャットを開く」を、前のセッションがなければ「近日の記録」を、押せない形（灰色）で残す。
   */
  function personaMenu(p) {
    const said = fullName(p);
    const off = isBusy(p.id);
    const item = (kind, text) => html`<button type="button" role="menuitem" id="pact-${kind}" data-act="${kind}" data-id="${p.id}" ?disabled=${off}>${text}</button>`;
    const acts = [];
    // オンラインの人格には「オフにする」の上に「ひと眠り」（連絡係で頼む。対応中でも出す）
    if (p.state === 'online') acts.push(item('ask_nap', 'ひと眠り'));
    const a = STATE_ACT[p.state];
    if (a) acts.push(item(a.act, a.label));
    // オフラインの担当には「おいとま」。押したらすぐには呼ばず、確認を出す（view-team.js の retireView）
    if (p.role && p.state === 'offline') acts.push(html`<button type="button" role="menuitem" id="pact-retire" data-retire-ask="${p.id}" aria-haspopup="dialog" ?disabled=${off}>おいとま</button>`);
    const recent = recentOf(p);
    const subOpen = state.recentOpen && recent.length > 0;
    const { modelOpen, feedOpen } = state;
    // メンバーの画面の 1 列の幅では、絞り込み（全部の列に効く）をここに置く。ほかの幅では出来事の列の見出しにある（view-members.js）
    const feed = state.cols === 1;
    const chosen = p.model ?? '';
    // 指定なしのときに動くモデル（プロファイルの既定）の名前。プロファイルに model がなければ null
    const defaultName = profileModelName(p.profile_model);
    const modelItem = (key, label) => html`<button type="button" role="menuitemradio" data-model="${key}" data-id="${p.id}" aria-checked="${key === chosen}" ?disabled=${off}><span>${label}</span><span class="ck">${CHECK_SVG}</span></button>`;
    return html`<div class="dmenu pmenu" id="personaMenu" role="menu" aria-label="${said}">
        ${menuLink('pact-chat', 'チャットを開く', chatUrl(p))}
        <button type="button" role="menuitem" class="pml" id="pact-recent" data-recent-toggle aria-haspopup="menu" aria-expanded="${subOpen}" aria-controls="recentMenu" ?disabled=${!recent.length}><span>近日の記録</span>${RIGHT_SVG}</button>
        <button type="button" role="menuitem" class="pml" id="pact-model" data-model-toggle aria-haspopup="menu" aria-expanded="${modelOpen}" aria-controls="modelMenu"><span>モデル</span><span class="pmr"><span class="pmv">${modelValue(chosen, defaultName)}</span>${RIGHT_SVG}</span></button>
        ${feed ? html`<button type="button" role="menuitem" class="pml" id="pact-feed" data-feed-toggle aria-haspopup="menu" aria-expanded="${feedOpen}" aria-controls="feedMenu"><span>絞り込み</span><span class="pmr"><span class="pmv">${ctx.feedLabel()}</span>${RIGHT_SVG}</span></button>` : ''}
        ${acts.length ? html`<div class="pmsep" role="separator"></div>${acts}` : ''}
        <div class="dmenu rmenu" id="recentMenu" role="menu" aria-label="近日の記録" ?hidden=${!subOpen}>${repeat(recent, r => r.key, r => menuLink(null, r.name, r.url))}</div>
        <div class="dmenu rmenu mmenu" id="modelMenu" role="menu" aria-label="モデル" ?hidden=${!modelOpen}>${modelItem('', defaultName ? `既定（${defaultName}）` : '既定')}<div class="pmsep" role="separator"></div>${MODEL_CHOICES.map(m => modelItem(m.key, m.label))}</div>
        ${feed ? ctx.feedMenu(feedOpen, 'rmenu') : ''}
      </div>`;
  }

  /**
   * メニューの「モデル」の右に出す名前。指定（別名）があればその名前。指定なしなら、プロファイルの既定のモデルの名前（defaultName）だけを出し、
   * プロファイルに model がなければ「既定」。
   */
  const modelValue = (key, defaultName) => key ? (MODEL_CHOICES.find(m => m.key === key)?.label ?? key) : (defaultName ?? '既定');

  /** 稼働中のセッションの URL。オフラインの人格と、URL のない人格は null。 */
  const chatUrl = p => isOn(p) ? httpUrl(p.session_url) : null;

  /** 前のセッションの項目（recentItems）。メニューを開いたときに読む（load.js の loadSessions）。 */
  const recentOf = p => recentItems(state.sessionsOf[p.id]);

  /** メニューのリンクの項目（右に ↗、別のタブで開く）。URL がなければ押せない形（灰色）にする。 */
  function menuLink(id, text, url) {
    const body = html`<span>${text}</span>${EXT_SVG}`;
    return url
      ? html`<a role="menuitem" class="pml" id=${id ?? nothing} href="${url}" target="_blank" rel="noopener" data-menu-link>${body}</a>`
      : html`<button type="button" role="menuitem" class="pml" id=${id ?? nothing} disabled>${body}</button>`;
  }

  /** 人格のメニューのサブメニュー（近日の記録、モデル、絞り込み）を置く（placeSub）。開いているときに描くたび（と画面の大きさが変わったとき）に呼ぶ。 */
  function placeRecent() {
    placeSub('recentMenu', 'pact-recent');
    placeSub('modelMenu', 'pact-model');
    placeSub('feedMenu', 'pact-feed');
  }

  /**
   * サブメニュー（id が subId）を、メニューの項目（itemId）の右に、1 つ目の項目を元の項目と同じ高さにそろえて出す。開いていなければ何もしない。
   * 画面の右端（メンバーの列の中では、はみ出しを切る列の並び .mcols の右端）から 8px 内側に収まらなければ左へずらして元のメニューに重ね、画面の下端から 8px 内側に収まらなければ上へずらす。
   * 置く位置はメニュー（#personaMenu）の中の CSS の px。画面の座標（getBoundingClientRect）は倍率（cssZoom）で割ってそろえる。
   * html の clientWidth は、html に zoom を掛けても画面の座標（innerWidth と同じ）なので、これも倍率で割る。
   */
  function placeSub(subId, itemId) {
    const sub = $(subId), menu = $('personaMenu'), item = $(itemId);
    if (!sub || sub.hidden || !menu || !item) return;
    const z = cssZoom();
    const pad = parseFloat(getComputedStyle(sub).paddingTop) || 0;
    const box = menu.getBoundingClientRect();
    const low = window.innerHeight / z - 8 - box.top / z - menu.clientTop - sub.offsetHeight; // 画面の下端から 8px 内側に収まる一番下
    sub.style.top = `${Math.min(item.offsetTop - pad - sub.clientTop, low)}px`;
    sub.style.left = `${item.offsetLeft + item.offsetWidth}px`;
    const edge = menu.closest('.mcols')?.getBoundingClientRect().right ?? document.documentElement.clientWidth;
    // はみ出す分は、置いた後のサブメニューの右端（画面の座標）で測り、整数の px に切り上げて戻す（offsetWidth の丸めと倍率の端数で、はみ出しが残らない）
    const over = sub.getBoundingClientRect().right / z - (edge / z - 8);
    if (over > 0) sub.style.left = `${item.offsetLeft + item.offsetWidth - Math.ceil(over)}px`;
  }

  function personaView() {
    const { phase, blocked } = state;
    if (phase === 'loading' && scopedTo) return emptyView('人格を読み込んでいます', 'ホストの den から取得しています。');
    if (phase === 'blocked') {
      const m = ctx.blockedMessage(blocked || {});
      return emptyView(m.title, m.body, m.action ? html`<button type="button" class="btn primary" data-retry>もう一度試す</button>` : '');
    }
    // 表示する人格がいなければホーム（home.js）
    if (!scopedTo) return ctx.homeView();
    const p = byId(scopedTo);
    if (!p) return emptyView(`${scopeRepo} が見つかりません`, 'den の repos.json（~/.config/den/repos.json）に載っていて、そのディレクトリに clone されているかを確かめてください。');
    // 軸の中身の場所（view-rail.js）
    return ctx.repoBody(p);
  }

  /**
   * つながらないときの通知。画面の下に浮かべる帯（panel.css の .vbanner）。
   * リポジトリの画面・ホーム・全面のページ（レポート、通知、設定など）のどれでも、本文の後ろにこれを置く（panel.js）。
   * 一覧を出している間（phase が ready）だけ出し、ログイン切れなどで止まった画面には出さない。
   */
  function bannerView() {
    const { phase, trouble, updatedAt } = state;
    if (phase !== 'ready' || !trouble) return nothing;
    return html`<div class="vbanner"><div class="banner" role="status"><span>${`den から応答がありません。表示は${rel(updatedAt)}の状態です。`}</span><button type="button" class="btn sm" data-reload>読み直す</button></div></div>`;
  }

  /** 担当を増やすシートのメイン。表示中の人格のリポジトリのメイン。 */
  function shownMain() {
    const p = byId(scopedTo);
    return p && (mainOf(p.repo) || p);
  }

  /* ---------- 分割ボタンのメニュー ---------- */
  /** 右端のメニューを開閉する。開いたら、メニューがシートの見えている所に入るよう、シートの中をスクロールする。 */
  function togglePick() {
    if (state.pickOpen) return set({ pickOpen: false });
    afterNextRender(() => {
      const menu = $('splitPickMenu');
      if (menu && !menu.hidden) menu.scrollIntoView({ block: 'nearest' });
    });
    set({ pickOpen: true });
  }
  /** ▾ のメニューでグループを選ぶと、メニューを閉じ、フォームの名前でそのグループに担当を増やす（まっさらで始める）。 */
  function choosePick(key) {
    const main = shownMain();
    if (!main) return;
    // リポジトリの既定のグループを選んだときは、左のボタンと同じく group を送らない
    ctx.doSplit(main, { group: key === gkey(main.repo_group) ? undefined : groups().find(g => gkey(g) === key) ?? null });
  }

  /* ---------- 引き継ぎ元のメニュー ---------- */
  /** 「引き継ぎ元」の行のメニューを開閉する。グループのメニューは閉じる。置き方は placeFrom。 */
  function toggleFrom() {
    set(state.fromOpen ? { fromOpen: false } : { fromOpen: true, pickOpen: false });
  }

  /**
   * 引き継ぎ元のメニューを、画面に固定して（position: fixed）行の真上に置き、右端を行の右端に揃える。行はシートの上のほうにあり、メニューはシートに収まらないため。
   * シートの overflow は替えない（替えると、背の低い画面でシートのスクロールが先頭に戻る）。
   * 行の上に入りきらず、下のほうが広ければ、行の真下に置く。どちらでも入りきらない分は、メニューの中でスクロールする。
   * 開いていなければ何もしない。描き直し・シートのスクロール・画面の大きさの変化のたびに呼ぶ。
   */
  function placeFrom() {
    const row = $('splitFrom');
    const menu = $('splitFromMenu');
    if (!row || !menu || menu.hidden) return;
    const z = cssZoom();
    const r = row.getBoundingClientRect();
    const vh = window.innerHeight, vw = window.innerWidth;
    const above = r.top / z - 12, below = (vh - r.bottom) / z - 12;
    menu.style.maxHeight = '';
    const need = menu.scrollHeight;
    const up = need <= above || above >= below;
    menu.style.right = `${(vw - r.right) / z}px`;
    menu.style.width = `${Math.min(300, r.width / z)}px`;
    menu.style.top = up ? 'auto' : `${r.bottom / z + 4}px`;
    menu.style.bottom = up ? `${(vh - r.top) / z + 4}px` : 'auto';
    menu.style.maxHeight = `${Math.max(88, up ? above : below)}px`;
  }
  /**
   * 引き継ぎ元のメニューで選ぶ。id が空なら「なし」。選べない人格（エラー・セッションのない人格）は選ばない。
   * メニューを閉じ、フォーカスを「引き継ぎ元」の行に戻す（選んだ項目はメニューごと隠れる）。
   */
  function chooseFrom(id) {
    const main = shownMain();
    if (!main) return;
    const p = id ? byId(id) : null;
    if (id && (!p || p.repo !== main.repo || !ctx.canFrom(p))) return;
    set({ fromOpen: false, splitDraft: { ...state.splitDraft, from: p ? p.id : null } });
    afterNextRender(() => $('splitFrom')?.focus({ preventScroll: true }));
  }

  /* ---------- 描画: ヘッダーのバーの「☰」とフッター ---------- */
  /**
   * ヘッダーのバーの左端の「☰」（レールを並べていない間だけ。並べていれば空）。リポジトリの画面、ホーム、レポートと通知の画面で同じものを置く。
   * 答えを待つ質問・承認・連絡があれば、右上にその数のバッジを乗せる（ドロワーを開かなくても見えるように。questions.js の inboxBadge）。
   * いくつも並べる所（1 人ずつ出すメンバーの列。view-members.js）では、見えていないものの id を外す。
   */
  function drawerButton(id = 'drawerBtn') {
    if (ctx.docked()) return '';
    const lbl = '一覧を開く';
    return html`<button type="button" class="iconbtn bmenu" id=${id} data-open-drawer aria-controls="drawer" aria-expanded="${state.drawerOpen}" aria-label="${`${lbl}${ctx.inboxSaid()}`}" title="${lbl}">${LIST_SVG}${ctx.inboxBadge()}</button>`;
  }

  /** フッター。ホームの 1 列の下のスイッチ（home.js）か、1 人ずつ出すメンバーの、下の人格のタブ（view-members.js）か、1 列のイシューの下のスイッチ（view-issue.js）。 */
  function statusView() {
    if (!scopedTo) return state.phase === 'blocked' ? nothing : ctx.homeStatus();
    // イシューの下のスイッチは、人格の一覧が届く前も出す（1 列で一覧に戻れるように。出さないときは issueTabs が nothing を返す）
    if (state.repoView === 'issues') return ctx.issueTabs();
    // 内容がなければ何も描かない（フッターの地、線、グラデーションも出さない。panel.css の .statusbar:empty）
    if (!byId(scopedTo)) return nothing;
    return ctx.memberTabs();
  }

  /* ---------- 描画: ドロワー（レール。view-rail.js）の部品 ---------- */
  /** 人格のいるリポジトリの並び。動いている人格のいるものを先に、エラーの多い順、最近動いた順。サポートは入れない（レールに置く。view-rail.js の supportItem）。 */
  function drawerRepos() {
    const repos = [...new Set(state.personas.filter(p => !isSupport(p)).map(p => p.repo))].map(repo => {
      const all = membersOf(repo);
      return { repo, main: mainOf(repo) || all[0], all, on: all.some(isOn), err: all.filter(m => m.state === 'error').length, last: Math.max(0, ...all.map(m => m.last_active ?? 0)) };
    });
    repos.sort((a, b) => (b.on - a.on) || (b.err - a.err) || (b.last - a.last) || a.repo.localeCompare(b.repo));
    return repos;
  }
  /** メンバー list の並び。メインを先頭に置き、担当はオフラインでないものの後にオフラインのもの。 */
  const rowsOf = list => {
    const workers = list.filter(m => m.role);
    return [...list.filter(m => !m.role), ...workers.filter(isOn), ...workers.filter(m => !isOn(m))];
  };

  /**
   * メンバーの並びに、日記を待つ増やしを差し込んだ並び（{ key, p } か { key, wait }）。待つ行は引き継ぎ元の行のすぐ後ろに置き、
   * 引き継ぎ元の行がなければ、オフラインでない行の後ろに置く。
   * 待つ行の key は人格の行と分けるので、担当が一覧に出たら、待つ行はふつうの行に替わる。
   */
  function withWaits(rows, waits) {
    const out = rows.map(p => ({ key: p.id, p }));
    for (const w of waits) {
      const entry = { key: `wait:${w.id}`, wait: w };
      let at = out.findIndex(e => e.p && e.p.id === w.from);
      if (at < 0) at = Math.max(out.findLastIndex(e => !e.p || isOn(e.p)), out.length ? 0 : -1);
      // 待つ行が続くときは、その後ろに並べる（daemon.splits の順）
      while (out[at + 1] && out[at + 1].wait) at++;
      out.splice(at + 1, 0, entry);
    }
    return out;
  }

  /** リポジトリ repo のメンバー全員と、日記を待っている増やしの並び（withWaits の形。view-members.js）。 */
  const memberRows = repo => withWaits(rowsOf(membersOf(repo)), splitsOf(repo));

  /* ---------- アカウント ---------- */
  /** 「ログアウト」を押せるか。インターフェースがログアウトを持ち（HTTP サーバー）、送っている途中でないとき。 */
  const canLogout = () => !!(ctx.port && ctx.port.logout) && !state.loggingOut;

  /**
   * ドロワーの一番下の段の「⚙ 設定」とメニュー。押すと、今のアカウントのメニューを真上に開く。
   * 項目は上から「ログアウト」、区切りの線、「保存とバックアップ」（保存とバックアップの画面を開く。view-store.js）、「ログフィルター」（漏斗。ログフィルターの画面を開く）と「コマンドフィルター」（>_。コマンドフィルターの画面を開く。どちらも view-filter.js）、
   * 「会議と共有のメモリ」（会議と共有のメモリの画面を開く。view-meeting.js）。
   * メニューは「設定」の真上に開くので、よく使うものを「設定」の近く（下）に置く。ログアウトを押せないときは aria-disabled にする。
   */
  function settingsView() {
    const { accountOpen } = state;
    return html`<div class="dacct" id="dacct">
      <button type="button" class="setbtn" id="acctbtn" data-account-toggle aria-haspopup="menu" aria-expanded="${accountOpen}" aria-controls="acctmenu">${GEAR_SVG}<span>設定</span></button>
      <div class="dmenu acctmenu" id="acctmenu" role="menu" aria-label="設定" ?hidden=${!accountOpen}>
        <button type="button" role="menuitem" id="logout" data-logout aria-disabled=${canLogout() ? nothing : 'true'}>${DOOR_SVG}<span>ログアウト</span></button>
        <div class="pmsep" role="separator"></div>
        <button type="button" role="menuitem" id="openStore" data-store-open>${SYNC_SVG}<span>保存とバックアップ</span></button>
        <button type="button" role="menuitem" id="openLogFilter" data-logfilter-open>${FUNNEL_SVG}<span>ログフィルター</span></button>
        <button type="button" role="menuitem" id="openFilter" data-filter-open>${PROMPT_SVG}<span>コマンドフィルター</span></button>
        <button type="button" role="menuitem" id="openMeeting" data-meeting-open>${tagSvg('talk')}<span>会議と共有のメモリ</span></button>
      </div>
    </div>`;
  }

  /** インターフェースのログアウトを呼ぶ（ログインの画面へ移すのはインターフェース）。押せないときは何もしない。den が断ったら通知を出して戻す。 */
  async function logout() {
    if (!canLogout()) return;
    set({ loggingOut: true });
    try {
      await ctx.port.logout();
    } catch {
      set({ loggingOut: false });
      toast('ログアウトできませんでした');
    }
  }

  /** バージョンの日時。`M/D HH:mm`。 */
  const builtAt = t => {
    const d = new Date(t);
    const pad = n => String(n).padStart(2, '0');
    return `${d.getMonth() + 1}/${d.getDate()} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  };

  /**
   * ドロワーの一覧の一番最後に置くバージョンの表。1 行目は den（list_personas の daemon.build）、2 行目はこのコンソール（window.DEN_BUILD）と読み直しのアイコン。
   * バージョンのない側は行ごと出さない。どちらもなければ表を出さない。
   */
  function buildBlock() {
    const rows = [
      { build: state.daemon && state.daemon.build, icon: CLOUD_SVG, name: 'サーバー（den）', reload: false },
      { build: window.DEN_BUILD, icon: PC_SVG, name: 'クライアント（このコンソール）', reload: true },
    ].filter(r => commitOf(r.build));
    if (!rows.length) return '';
    const reload = html`<button type="button" class="rlbtn" id="reloadPanel" data-reload-panel aria-label="読み直す" title="読み直す">${RELOAD_SVG}</button>`;
    return html`<div class="dbuild" id="dbuild"><table aria-label="バージョン"><tbody>${rows.map(r => html`<tr>
      <th scope="row"><span class="bic" role="img" aria-label="${r.name}" title="${r.name}">${r.icon}</span></th>
      <td><code>${r.build.commit}</code></td>
      <td>${typeof r.build.built_at === 'number' ? builtAt(r.build.built_at) : ''}</td>
      <td class="rl">${r.reload ? reload : ''}</td>
    </tr>`)}</tbody></table></div>`;
  }

  /* ---------- 通知 ---------- */
  function toast(text) {
    const t = { text };
    set({ toasts: [...state.toasts, t] });
    setTimeout(() => set({ toasts: state.toasts.filter(x => x !== t) }), 4200);
  }
  /** 通知は 1 つずつを要素に結び付ける（repeat）。ほかの通知が消えても、出ている要素の文を書き換えて読み上げ直させない。 */
  const toastsView = () => repeat(state.toasts, t => t, t => html`<div class="toast">${t.text}</div>`);

  return { drawerButton, personaView, bannerView, placeRecent, shownMain, togglePick, choosePick, toggleFrom, chooseFrom, placeFrom, statusView, drawerRepos, rowsOf, memberRows, memberHead, buildBlock, settingsView, logout, toast, toastsView };
}
