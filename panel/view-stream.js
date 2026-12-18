// コンソールのメンバーの列（view-members.js）の流れの描画。記録の行、会話の吹き出し、質問のカード、点線。
// 文脈（ctx）を受けて関数を返す。
import { html, nothing } from 'lit-html';
import { repeat } from 'lit-html/directives/repeat.js';
import { buildStream, canFlagMenu, flaggedOf, peerLabel, talkMessages } from './apply.js';
import { byId, digestDots, eventUrl, eventsAll, feedHas, knownTags, lineItem, scopedTo, state, talkShown } from './common.js';
import { FLAG_SVG, subagentMark, tagIcons } from './icons.js';

export function createViewStream(ctx) {

  /**
   * 人格 id の流れ。会話と記録を時刻の順に混ぜ、新しいものを下に並べる（apply.js の buildStream）。会話は記録の並びのメッセージの記録から作る（talkMessages）。
   * 時刻は出さない（段は、会話の相手が替わったところの絵文字と名前だけ）。
   * lines は全部の列に入れる点線（apply.js の timeLines）。タグの絞り込みは記録と会話にだけかけ、質問のカードと点線は残す（どの列にも同じ点線がないと、高さをそろえられない）。
   * 同じ記録の続きは、絞り込みの前の並び（会話も含む）で決める（絞り込みを替えても行が組み変わらない）。
   * 中身が前と同じ列は、前に並べたものを使う（ほかの列の記録が届いただけでは作り直さない）。
   */
  const columns = new Map();
  function memberItems(id, events, questions, lines) {
    const { feedTags } = state;
    const c = columns.get(id);
    if (c && c.feedTags === feedTags && c.questions === questions && c.lines === lines && c.events.length === events.length && c.events.every((e, i) => e === events[i])) return c.items;
    const messages = talkMessages(events, id);
    const items = buildStream(events.filter(streamShows()), talkShown() ? messages : [], { all: { events, messages }, questions, lines });
    columns.set(id, { events, feedTags, questions, lines, items });
    return items;
  }
  /** 列の流れ。log は、点線の下に書いた出来事（shared）の詳細を開く人格の id。 */
  const memberStream = (id, items, log = null) => html`<ol class="stream">${repeat(items, it => it.key, it => it.kind === 'line' ? lineItem(it) : it.kind === 'msg' ? messageItem(it, id) : it.kind === 'ev' ? (it.shared ? eventItem(it, ctx.recordOf(log), log) : eventItem(it, ctx.recordOf(id))) : it.kind === 'sep' ? sepItem(it) : ctx.questionItem(it))}</ol>`;

  /** 会話の相手の段。絵文字と名前。 */
  function sepItem({ key, m }) {
    const { emoji, name } = peerLabel(m, m.peer ? byId(m.peer) : null);
    // 相手の人格の名前は、その人格の列へのリンク（den の外の相手は字のまま。links.js）
    return html`<li class="sep who" data-k="${key}">${ctx.personaLink(m.peer, html`<span class="bem" aria-hidden="true">${emoji}</span><span class="bname">${name}</span>`, 'bwho')}</li>`;
  }

  /**
   * 会話の吹き出し。受けたものを左、送ったものを右。内容は要約（digest）だけで、まだなければ点を 3 つ明滅させる。
   * 送ったものが届かなかった・断られた（手元の事実の記録の届き方）なら、吹き出しの下に「届かず」「断られた」を添える。
   * フラグの付いた吹き出しには、外側（受けたものは右、送ったものは左）に小さな旗を添える。フラグで作り直している間も、点の横に旗を添える。
   * 作り直せる要約（flaggable）かフラグの付いた吹き出しを長押しすると、その下にフラグのメニューを出す（bubble-press.js）。
   * persona は流れの人格。同じメッセージが送り主と宛先の両方の列に出るので、メニューは開いた列（state.flagIn）にだけ出す。
   * 詳細を開いている吹き出しには、縁に色を付ける（.picked。view-record.js）。
   */
  function messageItem({ key, m }, persona) {
    const here = ctx.recordOf(persona) === m.id;
    const side = m.direction === 'sent' ? 'sent' : 'received';
    const on = flaggedOf(state, m);
    const mark = on ? html`<span class="bmark" role="img" aria-label="要約のフラグ">${FLAG_SVG}</span>` : nothing;
    const miss = side === 'sent' && MISS[m.status] ? html`<span class="bmiss">${MISS[m.status]}</span>` : nothing;
    if (typeof m.digest !== 'string') {
      return html`<li class="msg ${side}" data-k="${key}"><button type="button" class="bub pending${here ? ' picked' : ''}" data-msg="${m.id}" aria-current=${here ? 'true' : nothing}>${digestDots()}</button>${mark}${miss}</li>`;
    }
    const open = state.flagMenu === m.id && state.flagIn === persona && canFlagMenu(state, m);
    return html`<li class="msg ${side}${open ? ' menuopen' : ''}" data-k="${key}"><button type="button" class="bub${here ? ' picked' : ''}" data-msg="${m.id}" aria-current=${here ? 'true' : nothing} aria-controls="${open ? 'flagMenu' : nothing}" aria-expanded="${open ? 'true' : nothing}">${ctx.linked(m.digest, persona)}</button>${mark}${miss}${open ? flagMenuView(m.id, on) : nothing}</li>`;
  }
  const MISS = { undelivered: '届かず', refused: '断られた' };

  /** 吹き出しの下に出す要約のフラグのメニュー。フラグがなければ「要約がおかしい」（付けると 10 秒後に作り直す）、あれば「フラグを外す」の 1 項目。 */
  function flagMenuView(id, on) {
    return html`<div class="dmenu flagmenu" id="flagMenu" role="menu" aria-label="要約のフラグ"><button type="button" role="menuitem" data-flag="${id}" data-flag-set="${on ? 'off' : 'on'}">${FLAG_SVG}<span>${on ? 'フラグを外す' : '要約がおかしい'}</span></button></div>`;
  }

  /**
   * 記録の 1 行。行頭にタグのアイコン、続けて文。行を押すと詳細を開く。リンク先があれば、右端の ↗ だけをリンクにする。
   * 続けて起きた同じ記録をまとめた行（buildStream の n）は、一番新しい記録（e）を出して、押すとそれを開く。
   * at は、詳細を開いている記録の seq。その行に色を付ける（.picked。view-record.js）。
   * log は、メンバーの列の点線の下に書く出来事（リポジトリと全体の記録）の、詳細を開く人格の id（panel.js が data-log から読む）。
   */
  function eventItem({ key, e, seqs, n }, at = null, log = null) {
    const here = at !== null && (n > 1 ? seqs.includes(at) : e.seq === at);
    const tags = knownTags(e);
    const url = eventUrl(e);
    const weight = tags.includes('danger') ? 'danger' : tags.includes('important') ? 'imp' : tags.includes('alert') ? 'alert' : '';
    const cls = ['ev', weight, url && 'link', log && 'gev'].filter(Boolean).join(' ');
    // まとめた行（n）は、文の後ろに繰り返しの数を添える。文を「…」で切っても数は残す
    const count = n > 1 ? html`<span class="evn">(${n})</span>` : '';
    // 文の中の番号と、issue・PR の記録の ↗ は den の中のページへのリンク（links.js）。番号は行の押下（詳細を開く）より先に受ける
    const open = html`<button type="button" class="evopen${here ? ' picked' : ''}" data-zoom="${e.seq}" aria-current=${here ? 'true' : nothing}>${subagentMark(e)}${tagIcons(tags)}${ctx.eventText(e, e.persona ?? scopedTo)}${count}</button>`;
    const ext = ctx.extLink(e, e.persona ?? scopedTo);
    // まとめた行は、まとめた記録の seq を data-seqs に並べる（key が変わっても位置合わせで同じ行を探せる。view-members.js）
    return html`<li class="${cls}" data-k="${key}" data-seqs="${n > 1 ? seqs.join(' ') : nothing}" data-log="${log ?? nothing}"><div class="evrow">${open}${ext}</div></li>`;
  }

  /**
   * 流れに記録を出すかを返す関数。talk の記録は会話の吹き出しが受け持つので、絞り込みによらず出さない。
   * ほかはタグの絞り込みで決める（talk のほかを全部選んでいれば全部）。
   */
  function streamShows() {
    const all = eventsAll();
    return e => !isTalk(e) && (all || knownTags(e).some(feedHas));
  }
  const isTalk = e => Array.isArray(e.tags) && e.tags.includes('talk');

  return { memberItems, memberStream };
}
