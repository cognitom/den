// コンソールの、ヘッダーのバー、ステータスバー、ドロワー、通知の描画。panel/panel.js から分けた。
// 文脈（ctx）を受けて関数を返す。ほかのモジュールの関数（ほかの描画、読み込み、流れ、操作）は、使うときに ctx から読む。
import { html, nothing } from 'lit-html';
import { live } from 'lit-html/directives/live.js';
import { repeat } from 'lit-html/directives/repeat.js';
import {
  $, ANY_GROUP, FILTERS, KEEP_LABEL, STATE_ACT, STATE_LABEL, TABS, afterNextRender, byId, commitOf, cssZoom, faces, fullName, fullNameHtml, gkey, groupName, groupOn, groups, httpUrl, isBusy, isOn, isSupport, logShown, mainOf, membersOf, multiGroup,
  named, pairOf, rel, scopeRepo, scopedTo, set, shown, splitsOf, state,
} from './common.js';
import {
  CHECK_SVG, CHEVRON_SVG, CLOSE_SVG, CLOUD_SVG, DOOR_SVG, DOWN_SVG, EXT_SVG, FOLDER_SVG, FUNNEL_SVG, GEAR_SVG, ISSUE_SVG, KEEP_SVG, LEFT_SVG, LIST_SVG, PC_SVG, PROMPT_SVG, RELOAD_SVG, RIGHT_SVG, SEARCH_SVG,
  SYNC_SVG, TERM_SVG, tagSvg,
} from './icons.js';
import { MODEL_CHOICES, profileModelName } from './models.js';
import { recentItems } from './recent.js';

export function createViewShell(ctx) {

  /** 人格を出せないときの本文。ヘッダーのバーの下でスクロールさせる。 */
  const emptyView = (title, body, extra = '') => html`${bandView(null)}<div class="vempty"><div class="empty"><h2>${title}</h2><p>${body}</p>${extra}</div></div>`;

  /**
   * 本文のヘッダーのバー。1 段だけで、列ごとの見出しの段は置かない。
   * 左から「☰」（ドロワーを出していないとき。出しているときはドロワーの見出しの同じ位置に「☰」がある）、人格の絵文字と名前、名前の横の「⌄」（人格のメニュー）。
   * 1 列では、詳細かイシューの詳細を見せている間は「☰」の代わりに「‹」（一覧に戻る）を置く。右端に、ログの組では「絞り込み すべて ⌄」、イシューの組では「⚿ なし ⌄」の 1 つのボタン。
   * 2 列では右端に「ログ | イシュー」の切り替え（下のタブと同じ形）を置き、その左に 48px 空けて、ログの組では「絞り込み すべて ⌄」、イシューの組ではマージ権の切り替え。
   * 3 列では、バーを選んだ組の 2 列分と残りの 1 列分に分け（分け目は列の境目）、選んだ組の側に切り替えとその組の操作を、残りの側にその組の操作を置く。
   *   ログの側の操作は「絞り込み すべて ⌄」、イシューの側はマージ権の切り替え。名前は左の側に置く。
   * 4 列では、バーを半分ずつに分け、左に名前と右寄せの絞り込み（「すべて｜重要」とタグのプルダウン）、右にマージ権の切り替え。切り替えは出さない。
   * 名前が長いときは名前を先に省き、ほかの部品は形を保つ。p は表示中の人格（なければ null）。
   * バーの部品（.bhead）は、並べた列の上では列の境目にそろえて置く（panel.css の .wcols）。
   */
  function bandView(p) {
    const cols = state.cols;
    const inner = cols === 1 && p && (state.tab === 'detail' || state.tab === 'issue');
    const menu = inner
      ? html`<button type="button" class="iconbtn bmenu bback" id="backBtn" data-back aria-label="${state.tab === 'detail' ? 'ログに戻る' : 'イシューに戻る'}">${LEFT_SVG}</button>`
      : drawerButton();
    if (!p) return html`<div class="bhead" id="bhead"><div class="bleft">${menu}</div></div>`;
    const left = html`<div class="bleft">${menu}${personaHead(p)}</div>`;
    const logPair = pairOf(state.tab) === 'log';
    if (cols === 1) {
      return html`<div class="bhead c1" id="bhead">${left}<div class="bright">${logPair ? ctx.feedPick() : ctx.mergePick(p)}</div></div>`;
    }
    const feed = html`<span class="bctl">${ctx.feedPick()}</span>`;
    const merge = html`<span class="bctl">${ctx.mergeSeg(p, 'cmerge')}</span>`;
    const pick = pairSwitch();
    if (cols === 2) {
      return html`<div class="bhead c2 span2" id="bhead">${left}<div class="bright">${logPair ? feed : merge}${pick}</div></div>`;
    }
    if (cols === 3) {
      // 選んだ組の側（2 列分）と、残りの側（1 列分）。ログの組なら左が選んだ組、イシューの組なら右が選んだ組
      return logPair
        ? html`<div class="bhead c3 span2" id="bhead">${left}<div class="bright">${feed}${pick}</div></div>
          <div class="bhead bpart span1" id="bhead2"><div class="bright bstart">${merge}</div></div>`
        : html`<div class="bhead c3 span1" id="bhead">${left}<div class="bright">${feed}</div></div>
          <div class="bhead bpart span2" id="bhead2"><div class="bright bfill">${merge}${pick}</div></div>`;
    }
    return html`<div class="bhead c4 span2" id="bhead">${left}<div class="bright">${feed}</div></div>
      <div class="bhead bpart span2" id="bhead2"><div class="bright bstart">${merge}</div></div>`;
  }

  /**
   * バーの人格の絵文字と名前（h1）と、名前の横の「⌄」。名前はメインが「den」、担当が「den/調査担当」（スラッシュは --muted）。絵文字はリポジトリのメインのもの。
   * 「⌄」を押すと、人格のメニューを開く。上から「チャットを開く」（稼働中のセッションを別のタブで開く）、「近日の記録」（右にサブメニューを出す）、
   * 「モデル」（右に今の指定。指定なしはプロファイルの既定のモデルの名前で、それもなければ「既定」。右にサブメニューを出し、
   * 「既定（Opus）」・区切り線・Fable・Opus・Sonnet・Haiku の今の指定にチェック）、区切り線、
   * オンラインの人格の「ひと眠り」、状態に応じた「オンにする」「オフにする」、オフラインの担当の「おいとま」（押すと確認を出す）、「担当を増やす」。
   * 稼働中のセッションがなければ「チャットを開く」を、前のセッションがなければ「近日の記録」を、押せない形（灰色）で残す。
   */
  function personaHead(p) {
    const main = mainOf(p.repo) || p;
    const said = fullName(p);
    const open = state.personaOpen;
    // 名前が入らなければ、CSS で「…」を付けて省く（panel.css の .bnm）
    const name = fullNameHtml(p);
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
    const subOpen = open && state.recentOpen && recent.length > 0;
    const modelOpen = open && state.modelOpen;
    const chosen = p.model ?? '';
    // 指定なしのときに動くモデル（プロファイルの既定）の名前。プロファイルに model がなければ null
    const defaultName = profileModelName(p.profile_model);
    const modelItem = (key, label) => html`<button type="button" role="menuitemradio" data-model="${key}" data-id="${p.id}" aria-checked="${key === chosen}" ?disabled=${off}><span>${label}</span><span class="ck">${CHECK_SVG}</span></button>`;
    // 返事待ちなら、絵文字の右上に点を乗せる。読み上げには名前の後ろに「（返事待ち）」を足す
    const waitSuffix = p.awaiting_reply ? '（返事待ち）' : '';
    return html`<div class="bper" id="personaBox">
      <h1 class="bpn" title="${said}${waitSuffix}"><span class="bpe" aria-hidden="true">${main.emoji}${waitSuffix ? html`<span class="await-dot"></span>` : ''}</span><span class="bnm">${name}</span>${waitSuffix ? html`<span class="vhide">${waitSuffix}</span>` : ''}</h1>
      <button type="button" class="bpchev" id="personaPick" data-persona-toggle aria-haspopup="menu" aria-expanded="${open}" aria-controls="personaMenu" aria-label="${`${said} の操作`}">${CHEVRON_SVG}</button>
      <div class="dmenu pmenu" id="personaMenu" role="menu" aria-label="${said}" ?hidden=${!open}>
        ${menuLink('pact-chat', 'チャットを開く', chatUrl(p))}
        <button type="button" role="menuitem" class="pml" id="pact-recent" data-recent-toggle aria-haspopup="menu" aria-expanded="${subOpen}" aria-controls="recentMenu" ?disabled=${!recent.length}><span>近日の記録</span>${RIGHT_SVG}</button>
        <button type="button" role="menuitem" class="pml" id="pact-model" data-model-toggle aria-haspopup="menu" aria-expanded="${modelOpen}" aria-controls="modelMenu"><span>モデル</span><span class="pmr"><span class="pmv">${modelValue(chosen, defaultName)}</span>${RIGHT_SVG}</span></button>
        <div class="pmsep" role="separator"></div>
        ${acts}<button type="button" role="menuitem" id="pact-split" data-split-new>担当を増やす</button>
        <div class="dmenu rmenu" id="recentMenu" role="menu" aria-label="近日の記録" ?hidden=${!subOpen}>${repeat(recent, r => r.key, r => menuLink(null, r.name, r.url))}</div>
        <div class="dmenu rmenu mmenu" id="modelMenu" role="menu" aria-label="モデル" ?hidden=${!modelOpen}>${modelItem('', defaultName ? `既定（${defaultName}）` : '既定')}<div class="pmsep" role="separator"></div>${MODEL_CHOICES.map(m => modelItem(m.key, m.label))}</div>
      </div>
    </div>`;
  }

  /**
   * メニューの「モデル」の右に出す名前。指定（別名）があればその名前。指定なしなら、プロファイルの既定のモデルの名前（defaultName）だけを出し、
   * プロファイルに model がなければ「既定」。
   */
  const modelValue = (key, defaultName) => key ? (MODEL_CHOICES.find(m => m.key === key)?.label ?? key) : (defaultName ?? '既定');

  /** 稼働中のセッションの URL。オフラインの人格と、URL のない人格は null。 */
  const chatUrl = p => isOn(p) ? httpUrl(p.session_url) : null;

  /** 前のセッションの項目（recentItems）。詳細（get_persona の sessions）が表示中の人格のものでなければ空。 */
  const recentOf = p => state.detail && state.detail.id === p.id ? recentItems(state.detail.sessions) : [];

  /** メニューのリンクの項目（右に ↗、別のタブで開く）。URL がなければ押せない形（灰色）にする。 */
  function menuLink(id, text, url) {
    const body = html`<span>${text}</span>${EXT_SVG}`;
    return url
      ? html`<a role="menuitem" class="pml" id=${id ?? nothing} href="${url}" target="_blank" rel="noopener" data-menu-link>${body}</a>`
      : html`<button type="button" role="menuitem" class="pml" id=${id ?? nothing} disabled>${body}</button>`;
  }

  /** 人格のメニューのサブメニュー（近日の記録とモデル）を置く（placeSub）。開いているときに描くたび（と画面の大きさが変わったとき）に呼ぶ。 */
  function placeRecent() {
    placeSub('recentMenu', 'pact-recent');
    placeSub('modelMenu', 'pact-model');
  }

  /**
   * サブメニュー（id が subId）を、メニューの項目（itemId）の右に、1 つ目の項目を元の項目と同じ高さにそろえて出す。開いていなければ何もしない。
   * 画面の右端から 8px 内側に収まらなければ、左へずらして元のメニューに重ねる。
   * 置く位置はメニュー（#personaMenu）の中の CSS の px。画面の座標（getBoundingClientRect）は倍率（cssZoom）で割ってそろえる。
   * html の clientWidth は、html に zoom を掛けても画面の座標（innerWidth と同じ。panel.js の mousedown と同じ）なので、これも倍率で割る。
   */
  function placeSub(subId, itemId) {
    const sub = $(subId), menu = $('personaMenu'), item = $(itemId);
    if (!sub || sub.hidden || !menu || !item) return;
    const z = cssZoom();
    const pad = parseFloat(getComputedStyle(sub).paddingTop) || 0;
    sub.style.top = `${item.offsetTop - pad - sub.clientTop}px`;
    sub.style.left = `${item.offsetLeft + item.offsetWidth}px`;
    const room = document.documentElement.clientWidth / z - 8; // 画面の右端から 8px 内側
    const box = menu.getBoundingClientRect();
    const right = box.left / z + menu.clientLeft + item.offsetLeft + item.offsetWidth + sub.offsetWidth;
    if (right > room) sub.style.left = `${item.offsetLeft + item.offsetWidth - (right - room)}px`;
  }

  function personaView() {
    const { phase, detail, blocked, trouble, updatedAt, tab } = state;
    if (phase === 'loading' && !detail && scopedTo) return emptyView('人格を読み込んでいます', 'ホストの den から取得しています。');
    if (phase === 'blocked') {
      const m = ctx.blockedMessage(blocked || {});
      return emptyView(m.title, m.body, m.action ? html`<button type="button" class="btn primary" data-retry>もう一度試す</button>` : '');
    }
    // 表示する人格がいなければホーム（home.js）
    if (!scopedTo) return ctx.homeView();
    const p = scopedTo && shown(scopedTo);
    if (!p) {
      return scopedTo && scopedTo.includes('--')
        ? emptyView('この担当は一覧にいません', 'おいとました担当は、den に戻せません。Claude のセッションとトランスクリプトは残っています。')
        : scopeRepo
        ? emptyView(`${scopeRepo} が見つかりません`, 'den の repos.json（~/.config/den/repos.json）に載っていて、そのディレクトリに clone されているかを確かめてください。')
        : emptyView('人格がありません', 'den repos add <owner/repo> <ディレクトリ> か den repos scan <ディレクトリ> で、den の repos.json にリポジトリを足してください。');
    }
    // つながらないときの通知のバーは、どのペインでもヘッダーのバーのすぐ下（ペインを並べる幅ではログの列の上）に置く
    const banner = trouble ? html`<div class="vbanner"><div class="banner" role="status">${`den から応答がありません。表示は${rel(updatedAt)}の状態です。ホストか tailscale serve が止まっている可能性があります。`}<button type="button" class="btn sm" data-reload>読み直す</button></div></div>` : '';
    const flow = html`<div class="flow" id="flow">${ctx.streamBlock()}</div>`;
    // ペインを並べる幅では、ヘッダーのバーの下にペインを並べる（common.js の facesOf。2 列は 45:55、3 列・4 列は等分）。
    // ペインごとに置き場所（下の並びの何番目か）を変えないので、並べ方が変わっても、出し続けるペインの要素はそのまま残る（ログの流れと詳細の位置を保つ）
    if (state.cols > 1) {
      const f = new Set(faces());
      // 通知のバーは、ログを出していればログの列の上、出していなければ（2 列のイシューの組）イシューの列の上
      return html`<div class="wcols c${state.cols} pair-${pairOf(tab)}">
          ${bandView(p)}
          ${f.has('log') ? html`<section class="wc wlog" aria-label="ログ"><div class="logsec">${banner}${flow}</div></section>` : ''}
          ${f.has('detail') ? ctx.zoomColumn() : ''}
          ${f.has('issues') ? html`<section class="wc wcolsec" aria-label="イシュー">
            ${f.has('log') ? '' : banner}
            ${ctx.mergeNote(p)}
            ${ctx.mineBlock()}
            <div class="cpane" id="wcol"><div class="worksec">${ctx.workBlock()}</div></div>
          </section>` : ''}
          ${f.has('issue') ? ctx.issueColumn() : ''}
        </div>
        ${state.side ? sideDrawer() : ''}
        ${ctx.freshPill()}`;
    }
    // 1 列では、下のタブで選んだペインを 1 つ見せる。詳細とイシューの詳細は、行を押すとその場で替わる
    if (tab === 'detail') return html`${bandView(p)}${banner}${ctx.zoomColumn('tab')}`;
    if (tab === 'issue') return html`${bandView(p)}${banner}${ctx.issueColumn('tab')}`;
    const log = tab !== 'issues';
    const pane = log
      ? flow
      : html`<div class="pane" id="wpane"><div class="worksec">${ctx.workBlock()}</div></div>`;
    return html`${bandView(p)}<section class="logsec" id="tabpanel" role="tabpanel" aria-labelledby="${log ? 'tab-log' : 'tab-issues'}">
        ${banner}${log ? '' : ctx.mergeNote(p)}
        ${log ? '' : ctx.mineBlock()}
        ${pane}
      </section>
      ${ctx.freshPill()}`;
  }

  /**
   * 右からのドロワー（3 列）。列にないほうの詳細（ログの組ではイシューの詳細、イシューの組では詳細）を、画面の上端から下端まで、1 列分の幅で出す。
   * 右上に閉じるボタン（44px）を重ねる。後ろは暗くせず、押せるまま（外を押しても閉じない。閉じるのは閉じるボタン、Esc、戻る）。
   */
  function sideDrawer() {
    const kind = state.side;
    const label = kind === 'detail' ? '詳細' : 'イシューの詳細';
    return html`<aside class="sdrawer s-${kind}" id="sideDrawer" aria-label="${label}">
        <button type="button" class="iconbtn sclose2" id="sideClose" data-side-close aria-label="${`${label}を閉じる`}">${CLOSE_SVG}</button>
        ${kind === 'detail' ? ctx.zoomColumn('side') : ctx.issueColumn('side')}
      </aside>`;
  }

  /** 担当を増やすシートのメイン。リポジトリと担当の画面から開いたシートはそのメイン（state.sheetFor）、ほかは表示中の人格のリポジトリのメイン。 */
  function shownMain() {
    const p = state.sheetFor ? byId(state.sheetFor) : scopedTo && shown(scopedTo);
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

  /* ---------- 描画: ステータスバー ---------- */
  /** 自分を除いた、エラーの人格の数。 */
  const othersError = () => state.personas.filter(x => x.id !== scopedTo && x.state === 'error').length;
  /**
   * ヘッダーのバーの左端の「☰」（ドロワーを並べていない間だけ。並べていれば空）。人格の画面、ホーム、レポートとインボックスの画面で同じものを置く。
   * インボックスに答えを待つ質問・承認・連絡があれば、右上にその数のバッジを乗せる（ドロワーを開かなくても見えるように。questions.js の inboxBadge）。
   */
  function drawerButton() {
    if (ctx.docked()) return '';
    const lbl = ctx.dockable() ? '一覧を出す' : '一覧を開く';
    return html`<button type="button" class="iconbtn bmenu" id="drawerBtn" data-open-drawer aria-controls="drawer" aria-expanded="${state.drawerOpen}" aria-label="${`${lbl}${ctx.inboxSaid()}`}" title="${lbl}">${LIST_SVG}${ctx.inboxBadge()}</button>`;
  }

  function stateText(p) {
    if (p.state === 'online' && !p.connection_known) return 'オンライン（未確認）';
    return STATE_LABEL[p.state] || p.state;
  }

  /**
   * 1 列のフッターの「ログ」「イシュー」のタブ。選んでいる組のタブを選んだ形にする（詳細では「ログ」、イシューの詳細では「イシュー」）。
   * 「ログ」を選んでいて流れを画面 1 つ分より上まで戻したら、ログのアイコンを下向きの矢印にする。
   */
  function tabsBar() {
    const n = ctx.workCount();
    const pair = pairOf(state.tab);
    const down = state.tab === 'log' && state.away && logShown();
    const icon = { log: down ? DOWN_SVG : tagSvg('den'), issues: ISSUE_SVG };
    return html`<div class="tablist" role="tablist" aria-label="本文">${TABS.map(t => {
      const on = t.key === pair;
      const count = t.key === 'issues' && n !== null ? html`<span class="tn">${n}</span>` : '';
      const hint = t.key === 'log' && down ? '一番下へ移る' : nothing;
      return html`<button type="button" role="tab" id="tab-${t.key}" data-tab="${t.key}" aria-selected="${on}" aria-controls="tabpanel" title=${hint} aria-description=${hint}>${icon[t.key]}<span>${t.label}</span>${count}</button>`;
    })}</div>`;
  }

  /**
   * 2 列・3 列のヘッダーのバーの「ログ | イシュー」の切り替え。バーのほかの切り替え（マージ権、「すべて｜重要」）と同じ形（--surface-2 の地に、選んだほうが浮く）。
   * 外寸は絞り込みのボタンと同じ 40px、字は 14px。アイコンと件数は付けない。
   */
  function pairSwitch() {
    const pair = pairOf(state.tab);
    return html`<span class="seg bswitch" role="group" aria-label="本文">${TABS.map(t => html`<button type="button" id="tab-${t.key}" data-tab="${t.key}" aria-pressed="${t.key === pair}">${t.label}</button>`)}</span>`;
  }

  /**
   * フッター。1 列ではタブのバー。ペインを並べる幅（html.den-cols）では、本文の下端に置くステータスバー（statusLine）。
   * 人格を表示していないときは、どちらも出さず、フッターも空にする。
   */
  function statusView() {
    // ホームでは、1 列で下のスイッチを出す（home.js）
    if (!scopedTo) return state.phase === 'blocked' ? nothing : ctx.homeStatus();
    const p = scopedTo && shown(scopedTo);
    // 内容がなければ何も描かない（フッターの地、線、グラデーションも出さない。panel.css の .statusbar:empty）
    if (!p) return nothing;
    if (state.cols > 1) return statusLine(p);
    return html`<div class="sb">${tabsBar()}</div>`;
  }

  /**
   * ステータスバーのつながりの状態。den からの変化の通知がつながっている間は、人格の状態（オンラインなど）。
   * つなぎ直している間と切れた後は、den とのつながりの状態を出す（人格の状態は古いかもしれない）。
   */
  function linkItem(p) {
    if (state.link === 'live') {
      const st = stateText(p);
      return html`<span class="si sst st-${p.state}" id="slink" data-link="live" title="${st}"><span class="dot ${p.state}" aria-hidden="true"></span><span class="sv">${st}</span></span>`;
    }
    const down = state.link === 'down';
    const text = down ? 'den と切れました' : 'つなぎ直しています';
    return html`<span class="si sst slink-${state.link}" id="slink" data-link="${state.link}" role="status" title="${down ? `${text}。間をおいてつなぎ直します` : text}"><span class="dot ${down ? 'link-down' : 'link-retrying'}" aria-hidden="true"></span><span class="sv">${text}</span></span>`;
  }

  /**
   * ステータスバー（ペインを並べる幅）。左から、つながりの状態（点と名前。linkItem）、自動復帰（付いているときだけ）、セッション名、リポジトリ、ディレクトリ。
   * 値のないものは出さない。長いリポジトリ名とディレクトリは、末尾を「…」で省く。
   */
  function statusLine(p) {
    const item = (cls, icon, value, title) => html`<span class="si ${cls}" title="${title}"><span class="sic" role="img" aria-label="${title.split(' ')[0]}">${icon}</span><span class="sv">${value}</span></span>`;
    return html`<div class="sline" id="sline">
      ${linkItem(p)}
      ${p.caffeinate ? html`<span class="si skeep" title="${KEEP_LABEL}"><span class="sic" aria-hidden="true">${KEEP_SVG}</span><span class="sv">自動復帰</span></span>` : ''}
      ${sessView(p)}
      ${p.repo_full ? item('mono long', tagSvg('github'), p.repo_full, `リポジトリ ${p.repo_full}`) : ''}
      ${p.workdir ? item('mono long', FOLDER_SVG, p.workdir, `ディレクトリ ${p.workdir}`) : ''}
    </div>`;
  }

  /**
   * ステータスバーのセッション名（session ID の先頭 8 文字）。session_url があれば、セッションを新しいタブで開くリンクにする。セッションがなければ何も出さない。
   */
  function sessView(p) {
    if (!p.session_id) return '';
    const name = p.session_id.slice(0, 8);
    const title = `session ${p.session_id}`;
    const body = html`<span class="sic" aria-hidden="true">${TERM_SVG}</span><span class="sv">${name}</span>`;
    const url = httpUrl(p.session_url);
    if (!url) return html`<span class="si mono sess" title="${title}" aria-label="${`セッション ${name}`}">${body}</span>`;
    return html`<a class="si mono sess slink" href="${url}" target="_blank" rel="noopener" title="${title}" aria-label="${`セッションを開く（${name}）`}">${body}</a>`;
  }

  /* ---------- 描画: ドロワー ---------- */
  /** 絞り込みのメニューで選ぶ。patch は { filter } か { groupFilter }。メニューを閉じる。 */
  const chooseFilter = patch => set({ ...patch, filterOpen: false });

  function toggleSearch() {
    if (state.searchOpen) return set({ searchOpen: false, query: '' }); // 閉じると検索語を消す
    set({ searchOpen: true });
  }

  /** ドロワーの見出しの、絞り込みのボタンとメニュー。グループの選択肢は、グループが 2 つ以上あるときだけ出す。 */
  function drawerFilter() {
    const { filter, groupFilter, filterOpen } = state;
    const g = groupOn() ? groups().find(x => gkey(x) === groupFilter) : undefined;
    const on = [filter === 'all' ? '' : FILTERS.find(f => f.key === filter).label, groupOn() ? (named(g) ? g : 'グループ指定なし') : ''].filter(Boolean);
    const chosen = groupOn() ? groupFilter : ANY_GROUP;
    const options = [{ k: ANY_GROUP, l: 'すべて' }, ...groups().map(x => ({ k: gkey(x), l: groupName(x) }))];
    const groupItems = multiGroup()
      ? html`<div class="dmenu-h" aria-hidden="true">グループ</div>${options.map(o => html`<button type="button" role="menuitemradio" data-group="${o.k}" aria-checked="${o.k === chosen}">${o.l}</button>`)}`
      : '';
    return html`<div class="dfilter" id="dfilter">
          <button type="button" class="dfilter-btn" id="dfilterbtn" data-filter-toggle aria-haspopup="menu" aria-expanded="${filterOpen}" aria-controls="dfiltermenu" aria-label="絞り込み"><svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 5h14l-5.5 6.2V16l-3 1.5v-6.3z"/></svg><span id="dfilterlabel" class="dfilter-on">${on.join('・')}</span></button>
          <div class="dmenu" id="dfiltermenu" role="menu" aria-label="絞り込み" ?hidden=${!filterOpen}><div class="dmenu-g" role="group" aria-label="状態">${FILTERS.map(f => html`<button type="button" role="menuitemradio" data-filter="${f.key}" aria-checked="${f.key === filter}">${f.label}</button>`)}</div><div class="dmenu-g" id="dgroups" role="group" aria-label="グループ" ?hidden=${!multiGroup()}>${groupItems}</div></div>
        </div>`;
  }

  /**
   * ドロワーのまとまり（リポジトリ）を並べる。shown は match に当たった人格。当たった人格のいないリポジトリは外す。
   * ただし waitMatch に当たる、日記を待つ行（daemon.splits）があるリポジトリは残す。サポートはまとまりに入れない（tailBlock）。
   */
  function drawerRepos(match, waitMatch = null) {
    const repos = [...new Set(state.personas.filter(p => !isSupport(p)).map(p => p.repo))].map(repo => {
      const all = membersOf(repo);
      return { repo, main: mainOf(repo) || all[0], all, shown: all.filter(match), on: all.some(isOn), err: all.filter(m => m.state === 'error').length, last: Math.max(0, ...all.map(m => m.last_active ?? 0)) };
    }).filter(r => r.shown.length || (waitMatch && splitsOf(r.repo).some(waitMatch)));
    repos.sort((a, b) => (b.on - a.on) || (b.err - a.err) || (b.last - a.last) || a.repo.localeCompare(b.repo));
    return repos;
  }
  /** サポートの人格（一覧になければ null）。 */
  const supportOf = () => state.personas.find(isSupport) ?? null;
  /** まとまりの中の当たった人格の行。メインを先頭に置き、担当はオフラインでない行の後にオフラインの行。 */
  const rowsOf = r => {
    const workers = r.shown.filter(m => m.role);
    return [...r.shown.filter(m => !m.role), ...workers.filter(isOn), ...workers.filter(m => !isOn(m))];
  };

  /**
   * まとまりの行に、日記を待つ行を差し込んだ並び（{ key, p } か { key, wait }）。待つ行は引き継ぎ元の行のすぐ後ろに置き、
   * 引き継ぎ元の行がなければ（絞り込みで外れたなど）、オフラインでない行の後ろに置く。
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

  /** neighbors が返すホーム（switchTo(null) で移る）。 */
  const HOME = { id: null };
  /**
   * ログを左右に払って移る先。ドロワーの並び（絞り込みによらない。サポートは入れない）で、表示中の人格の前と後ろの、いちばん近いオフラインでない人格。なければ null。
   * 表示中がサポート（修飾キーで押したときや直のリンクで開く）なら、並びの末尾の後ろにいるとみなす。
   * ホームは並びの先頭の前に置き（Alt+↑↓ と払う操作。#637・#663）、HOME（id が null）で返す。
   */
  function neighbors() {
    const list = drawerRepos(() => true).flatMap(rowsOf);
    if (!scopedTo) return { prev: null, next: list.find(isOn) ?? null };
    const at = supportOf()?.id === scopedTo ? list.length : list.findIndex(p => p.id === scopedTo);
    if (at < 0) return { prev: null, next: null };
    const prev = list.slice(0, at).filter(isOn).at(-1) ?? HOME;
    return { prev, next: list.slice(at + 1).find(isOn) ?? null };
  }

  /** ドロワーの一覧。 */
  function drawerList() {
    const { phase, filter, groupFilter } = state;
    const query = state.query.trim();
    const needle = query.toLowerCase();
    const byGroup = groupOn();
    const narrowed = !!needle || filter !== 'all' || byGroup;
    const match = p => {
      // サポートは表示名（サポート）だけで当てる。repo（_support）では当てない
      const keys = isSupport(p) ? [p.display_name] : [p.repo, p.display_name, p.role || '', p.repo_full];
      if (needle && !keys.some(t => t.toLowerCase().includes(needle))) return false;
      if (byGroup && gkey(p.group) !== groupFilter) return false;
      if (filter === 'error') return p.state === 'error';
      // 「オンライン」は動いている人格（接続中を含む）だけ。エラーは「エラー」で選ぶ
      if (filter === 'online') return p.state === 'online' || p.state === 'starting';
      if (filter === 'offline') return p.state === 'offline';
      return true;
    };
    // 日記を待っている増やし（daemon.splits）。まだ人格ではないので、状態はオンライン（接続中）と同じに扱い、名前・リポジトリ・グループで当てる
    const waitMatch = w => {
      const main = mainOf(w.repo);
      if (needle && ![w.repo, w.name, main ? main.display_name : '', main ? main.repo_full : ''].some(t => t.toLowerCase().includes(needle))) return false;
      if (byGroup && gkey(w.group ?? null) !== groupFilter) return false;
      return filter === 'all' || filter === 'online';
    };
    const repos = drawerRepos(match, waitMatch);
    // 行は全幅で、線で区切る。まとまりはリポジトリの見出し（絵文字と名前）で示す。全員がオフラインのリポジトリは、見出しを置かずメインの 1 行にする
    const group = r => {
      const waits = splitsOf(r.repo).filter(waitMatch);
      if (!r.on && !waits.length && (r.all.length === 1 || !narrowed)) return html`<ul class="members">${ctx.drawerRow(r.main, { solo: true, wait: r.all.some(p => p.awaiting_reply) })}</ul>`;
      return html`<div class="ghead ro"><span aria-hidden="true">${r.main.emoji}</span><span class="repo">${r.main.display_name}</span></div>
        <ul class="members">${repeat(withWaits(rowsOf(r), waits), e => e.key, e => e.wait ? ctx.waitRow(e.wait) : ctx.drawerRow(e.p))}</ul>`;
    };
    const s = supportOf();
    const support = s && match(s) ? s : null;
    // まとまりはリポジトリに、行は人格の id に結び付ける。30 秒ごとの一覧で並びが変わっても、ボタンが別の人格を指さない
    // 当たった人格がサポートだけのときは、人格の一覧の代わりにサポートの行を出す（連絡係の行はいつもどおり下に出す）
    const list = repos.length
      ? repeat(repos, r => r.repo, group)
      : support ? '' : html`<div class="dempty">${phase !== 'ready' ? '一覧はまだありません。' : query ? `「${query}」に一致するものはありません。` : '当てはまる人格はありません。'}</div>`;
    // 一番上に「ホーム」の行（home.js）、その下に「インボックス」の行（view-inbox.js）と「レポート」の行（view-report.js）。検索語で探している間は出さない（探しているのは人格）
    return html`${query ? '' : html`${ctx.homeRow()}${ctx.inboxRow()}${ctx.reportRow()}`}${list}${tailBlock(support)}`;
  }

  /**
   * 人格の一覧の後（バージョンの表の上）に置く、サポートと連絡係の区切り。上に人格の一覧があれば 14px あけて上に線を引き（panel.css）、サポート（support。当たらなければ null）、連絡係の順に 1 行ずつ並べる。
   * サポートの行はほかの人格の行と同じ（点・時刻・押して移る・ずらす操作）で、絵文字と名前を出す。どちらもなければ出さない。
   */
  function tailBlock(support) {
    const liaison = liaisonRow();
    if (!support && !liaison) return '';
    return html`<div class="dtail">${support ? html`<ul class="members">${ctx.drawerRow(support, { support: true })}</ul>` : ''}${liaison}</div>`;
  }

  /** ドロワー。どの幅でも、一番下の段に「⚙ 設定」を置く。 */
  function drawerView() {
    const { searchOpen } = state;
    const oErr = othersError();
    const docked = ctx.docked();
    const label = docked ? '一覧を折りたたむ' : '一覧を閉じる';
    // 見出しの左端の「☰」は、本文のヘッダーのバーの「☰」と同じ位置。押すとたたむ（重ねて出しているときは閉じる）
    // 検索語は state から渡す。live で今の値と比べるので、打っている値（変換中の文字も）を描き直しで書き換えない
    return html`
      <div class="dhead">
        <button type="button" class="iconbtn bmenu" id="drawerMenu" data-open-drawer aria-controls="drawer" aria-expanded="true" aria-label="${label}" title="${label}">${LIST_SVG}</button>
        <span class="dalert" id="dalert" ?hidden=${!oErr}>${oErr ? `エラー ${oErr}` : ''}</span>
        ${drawerFilter()}
        <button type="button" class="iconbtn" id="dsearchbtn" data-toggle-search aria-pressed="${searchOpen}" aria-controls="dsearch" aria-label="検索">${SEARCH_SVG}</button>
      </div>
      <div class="dsearch" id="dsearch" ?hidden=${!searchOpen}><input id="q" type="search" .value=${live(state.query)} placeholder="リポジトリ名・担当名で探す" autocomplete="off" aria-label="リポジトリ名・担当名で探す"></div>
      <div class="dlist" id="dlist">${drawerList()}${buildBlock()}</div>
      <div class="dfoot">${settingsView()}</div>`;
  }

  /** 連絡係の状態（list_personas の daemon.liaison）を、人格の行の点の状態に読み替える。止まっていればプロセスのない人格と同じ「オフライン」。 */
  const LIAISON_DOT = { running: 'online', starting: 'starting', stopped: 'offline' };
  /** 連絡係の状態の言葉。行の読み上げ名と点のツールチップに使う。 */
  const LIAISON_LABEL = { running: 'オンライン', starting: '起動中', stopped: 'オフライン（再起動を待っている）' };

  /**
   * ドロワーの人格の一覧の一番最後（バージョンの表の上）に置く、連絡係の行。サポートの行の下に並べる（tailBlock）。
   * 人格ではないので、枠の数に数えず、押しても人格の画面へは移らない。右端には、人格の行の時刻と同じ字で「常時起動」と出す。
   * den が連絡係を持たない（daemon.liaison が null）ときは出さない。
   */
  function liaisonRow() {
    const liaison = state.daemon && state.daemon.liaison;
    const st = LIAISON_DOT[liaison];
    if (!st) return '';
    const said = LIAISON_LABEL[liaison];
    return html`<div class="dliaison" id="dliaison"><ul class="members">
      <li aria-label="連絡係（${said}、常時起動）"><div class="row ro st-${st}">
        <span class="nm"><span class="dot ${st} keep" title="${said}" aria-hidden="true"></span><span class="emoji" aria-hidden="true">🦜</span><span class="id">連絡係</span></span>
        <span class="sub">常時起動</span>
      </div></li>
    </ul></div>`;
  }

  /* ---------- アカウント ---------- */
  /** 「ログアウト」を押せるか。インターフェースがログアウトを持ち（HTTP サーバー）、送っている途中でないとき。 */
  const canLogout = () => !!(ctx.port && ctx.port.logout) && !state.loggingOut;

  /**
   * ドロワーの一番下の段の「⚙ 設定」とメニュー。押すと、今のアカウントのメニューを真上に開く。
   * 項目は上から「ログアウト」、区切りの線、「保存とバックアップ」（保存とバックアップの画面を開く。view-store.js）、「ログフィルター」（漏斗。ログフィルターの画面を開く）と「コマンドフィルター」（>_。コマンドフィルターの画面を開く。どちらも view-filter.js）、
   * 「会議と共有のメモリ」（会議と共有のメモリの画面を開く。view-meeting.js）と「リポジトリと担当」（リポジトリの画面を開く。view-repos.js）。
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
        <button type="button" role="menuitem" id="openRepos" data-repos-open>${FOLDER_SVG}<span>リポジトリと担当</span></button>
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

  return { drawerButton, personaView, placeRecent, shownMain, neighbors, togglePick, choosePick, toggleFrom, chooseFrom, placeFrom, statusView, chooseFilter, toggleSearch, drawerView, logout, toast, toastsView };
}
