// コンソールの、ログの流れの描画。panel/panel.js から分けた。
// 文脈（ctx）を受けて関数を返す。読み込み（load.js）の値は、使うときに ctx から読む。
import { html, nothing } from 'lit-html';
import { repeat } from 'lit-html/directives/repeat.js';
import { buildStream, canFlagMenu, flaggedOf, peerLabel, streamFloor, talkMessages } from './apply.js';
import { byId, digestDots, eventUrl, eventsAll, feedHas, knownTags, scopedTo, stamp, state, talkShown } from './common.js';
import { FLAG_SVG, subagentMark, tagIcons } from './icons.js';

export function createViewStream(ctx) {

  /**
   * ログの流れ。会話と記録を時刻の順に混ぜ、新しいものを下に並べる（apply.js の buildStream）。会話は記録の並びのメッセージの記録から作る（talkMessages）。
   * タグの絞り込みは記録にかけ、会話は talk を選んでいるときだけ出す。
   */
  function streamBlock() {
    // 手元の記録があれば、詳細が届く前でも出す
    const { detail, detailError, events } = state;
    const items = streamItems();
    if (items.length) return html`<ol class="stream">${repeat(items, it => it.key, streamItem)}</ol>`;
    if (!events.length) {
      if (detailError && !detail) return html`<p class="none">${`読み込めませんでした。${detailError.message || ''}`}</p>`;
      if (!detail) return html`<p class="none">読み込み中…</p>`;
    }
    // 絞り込みで隠したもの（talk を外して隠した吹き出しも含む）があれば絞り込みのせい。なければ記録がない
    // （事実の記録は吹き出しが受け持つので数えない）
    const hidden = events.some(e => !isTalk(e)) || talkMessages(events, scopedTo).length > 0;
    return html`<p class="none">${hidden ? '選んだタグの記録はありません' : 'まだ記録がありません。'}</p>`;
  }

  /**
   * 流れの項目。記録・絞り込み・質問のカードを出す境（since）が前と同じなら、前に並べたものを使う
   * （state の配列は、変わるときに新しい配列に置き換わる）。
   */
  let streamMemo = null;
  /**
   * 質問のカードを出す境。記録をさかのぼって読んだところ（手元の一番古い記録の時刻）。den の一番古い記録まで読んだら境はない。
   * 記録の範囲が決まるまで（開いた直後、取り直している間）は、手元の一番古い記録の時刻（手元が空なら境はない）。
   */
  function streamSince() {
    const { events } = state;
    const { eventsLive } = ctx.streamRange();
    if (eventsLive) return streamFloor(events, state.eventsRange) ?? -Infinity;
    if (events.length) return events[events.length - 1].at;
    return -Infinity;
  }
  function streamItems() {
    const { events, feedTags } = state;
    const since = streamSince();
    // 表示中の人格の質問のカード（questions.js）。タグの絞り込みによらず出す
    const questions = ctx.questionsShown(since);
    const m = streamMemo;
    const talk = talkShown();
    if (m && m.events === events && m.feedTags === feedTags && m.since === since && m.questions === questions && m.talk === talk && m.scope === scopedTo) return m.items;
    const messages = talkMessages(events, scopedTo);
    // 相手と時刻の段は、出している項目だけから決まる（吹き出しを出さなければ相手の段も出ない）
    // 同じ記録の続きは、絞り込みの前の並び（会話も含む）で決める（絞り込みを替えても行が組み変わらない）
    const items = buildStream(events.filter(streamShows()), talk ? messages : [], { all: { events, messages }, questions });
    streamMemo = { events, feedTags, since, questions, talk, scope: scopedTo, items };
    return items;
  }

  function streamItem(it) {
    if (it.kind === 'ev') return eventItem(it);
    if (it.kind === 'msg') return messageItem(it);
    if (it.kind === 'q') return ctx.questionItem(it);
    return sepItem(it);
  }

  /** 相手と時刻の段。次が会話なら左に相手の絵文字と名前、次が質問のカードなら質問した人格の絵文字と名前、右端に時刻。次が記録なら右端の時刻だけ。 */
  function sepItem({ key, at, m, q }) {
    const time = html`<span class="btime">${stamp(at)}</span>`;
    // 質問のカードの段は、質問した人格の絵文字と名前（一覧にいなければ id）
    if (q) m = { peer: q.persona, peer_name: null };
    if (!m) return html`<li class="sep" data-k="${key}">${time}</li>`;
    const { emoji, name } = peerLabel(m, m.peer ? byId(m.peer) : null);
    // 会話の相手の人格の名前は、その人格のページ（ログ）へのリンク（表示中の人格自身と den の外の相手は字のまま。links.js）
    return html`<li class="sep who" data-k="${key}">${ctx.personaLink(m.peer, html`<span class="bem" aria-hidden="true">${emoji}</span><span class="bname">${name}</span>`, 'bwho')}${time}</li>`;
  }

  /**
   * 会話の吹き出し。受けたものを左、送ったものを右。内容は要約（digest）だけで、まだなければ点を 3 つ明滅させる。
   * 送ったものが届かなかった・断られた（手元の事実の記録の届き方）なら、吹き出しの下に「届かず」「断られた」を添える。
   * フラグの付いた吹き出しには、外側（受けたものは右、送ったものは左）に小さな旗を添える。フラグで作り直している間も、点の横に旗を添える。
   * 作り直せる要約（flaggable）かフラグの付いた吹き出しを長押しすると、その下にフラグのメニューを出す（bubble-press.js）。
   */
  function messageItem({ key, m }) {
    const side = m.direction === 'sent' ? 'sent' : 'received';
    const on = flaggedOf(state, m);
    const mark = on ? html`<span class="bmark" role="img" aria-label="要約のフラグ">${FLAG_SVG}</span>` : nothing;
    const miss = side === 'sent' && MISS[m.status] ? html`<span class="bmiss">${MISS[m.status]}</span>` : nothing;
    if (typeof m.digest !== 'string') {
      return html`<li class="msg ${side}" data-k="${key}"><button type="button" class="bub pending" data-msg="${m.id}">${digestDots()}</button>${mark}${miss}</li>`;
    }
    const open = state.flagMenu === m.id && canFlagMenu(state, m);
    return html`<li class="msg ${side}${open ? ' menuopen' : ''}" data-k="${key}"><button type="button" class="bub" data-msg="${m.id}" aria-controls="${open ? 'flagMenu' : nothing}" aria-expanded="${open ? 'true' : nothing}">${ctx.linked(m.digest, scopedTo)}</button>${mark}${miss}${open ? flagMenuView(m.id, on) : nothing}</li>`;
  }
  const MISS = { undelivered: '届かず', refused: '断られた' };

  /** 吹き出しの下に出す要約のフラグのメニュー。フラグがなければ「要約がおかしい」（付けると 10 秒後に作り直す）、あれば「フラグを外す」の 1 項目。 */
  function flagMenuView(id, on) {
    return html`<div class="dmenu flagmenu" id="flagMenu" role="menu" aria-label="要約のフラグ"><button type="button" role="menuitem" data-flag="${id}" data-flag-set="${on ? 'off' : 'on'}">${FLAG_SVG}<span>${on ? 'フラグを外す' : '要約がおかしい'}</span></button></div>`;
  }

  /**
   * 記録の 1 行。行頭にタグのアイコン、続けて文。行を押すと詳細を開く。リンク先があれば、右端の ↗ だけをリンクにする。
   * 続けて起きた同じ記録をまとめた行（buildStream の n）は、一番新しい記録（e）を出して、押すとそれを開く。
   */
  function eventItem({ key, e, seqs, n }) {
    const tags = knownTags(e);
    const url = eventUrl(e);
    const weight = tags.includes('danger') ? 'danger' : tags.includes('important') ? 'imp' : tags.includes('alert') ? 'alert' : '';
    const cls = ['ev', weight, url && 'link'].filter(Boolean).join(' ');
    // まとめた行（n）は、文の後ろに繰り返しの数を添える。文を「…」で切っても数は残す
    const count = n > 1 ? html`<span class="evn">(${n})</span>` : '';
    // 文の中の番号と、issue・PR の記録の ↗ は den の中のページへのリンク（links.js）。番号は行の押下（詳細を開く）より先に受ける
    const open = html`<button type="button" class="evopen" data-zoom="${e.seq}">${subagentMark(e)}${tagIcons(tags)}${ctx.eventText(e, e.persona ?? scopedTo)}${count}</button>`;
    const ext = ctx.extLink(e, e.persona ?? scopedTo);
    // まとめた行は、まとめた記録の seq を data-seqs に並べる（key が変わっても位置合わせで同じ行を探せる。flow.js の streamRow）
    return html`<li class="${cls}" data-k="${key}" data-seqs="${n > 1 ? seqs.join(' ') : nothing}"><div class="evrow">${open}${ext}</div></li>`;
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

  return { streamBlock, streamItems, streamSince, streamShows };
}
