// den から届いた結果を、コンソールの状態に合わせる。どれも DOM に触れない純粋な関数で、今の state と届いた結果を受け取り、patch を返す。
// rev や den の起動時刻で新旧を見分けるルールは、ここにだけ書く。
import { ownPairs } from './pair.js';

/** 一覧を出せない失敗か（ログインが切れた）。一時的な失敗とは分ける。 */
const denied = error => !!error && error.code === 'needs_reauth';
export const MERGE_MODES = [{ key: 'none', label: 'なし' }, { key: 'issues', label: 'イシュー' }, { key: 'all', label: 'すべて' }];

export const arr = v => Array.isArray(v) ? v : [];

/* ---------- 一覧 ---------- */

/**
 * list_personas の結果を当てる。opts.scope はコンソールが表示する人格の id、opts.now は今の時刻。
 * 一覧に scope がいなければ（おいとました後）、詳細を捨てる。
 * @param {{ scope?: string | null, now?: number }} [opts]
 */
export function applyList(state, result, opts = {}) {
  const { scope = null, now = Date.now() } = opts;
  const payload = result.payload || {};
  const everyone = arr(payload.personas);
  const patch = {
    personas: everyone,
    daemon: payload.daemon || null,
    updatedAt: now,
    phase: 'ready', blocked: null, trouble: null,
    ...applyDenStart(state, payload.daemon, everyone),
  };
  if (scope && !everyone.some(p => p.id === scope)) Object.assign(patch, { detail: null, detailError: null });
  return patch;
}

/**
 * 一覧の daemon.started_at（den の起動時刻）でマージ権を合わせる。
 * den が起動し直したら（前より新しくなったら）、記録の値を捨てて、届いた値をそのまま当てる。押した「要検討」のフラグ（laterOver）も捨てる。
 * 前より古い起動時刻の一覧（遅れて届いた、起動し直す前の den の一覧）のマージ権は当てない。
 */
function applyDenStart(state, daemon, everyone) {
  const started = daemon && daemon.started_at;
  const known = state.startedAt ?? null;
  if (typeof started === 'number' && known !== null && started < known) return {};
  let merges = state.merges;
  const restarted = typeof started === 'number' && known !== null && started > known;
  if (restarted) {
    merges = Object.fromEntries(Object.entries(merges).map(([id, rec]) => [id, { ...rec, value: null }]));
  }
  // 押した「要検討」のフラグは、起動し直す前の den のリビジョンで待っているので捨てる（呼んでいる間のものは残す）
  const later = restarted && state.laterOver ? { laterOver: Object.fromEntries(Object.entries(state.laterOver).filter(([, o]) => o.rev === null)) } : {};
  return { startedAt: typeof started === 'number' ? started : known, merges: everyone.reduce(settle, merges), ...later };
}

/** list_personas が失敗した。ログインが切れたなら出せない理由を、一覧を出した後なら一時的な失敗として出す。 */
export function applyListError(state, error = {}) {
  if (denied(error)) return { personas: [], detail: null, blocked: error, phase: 'blocked' };
  if (state.phase === 'ready') return { trouble: error };
  return { blocked: error, phase: 'blocked' };
}

/* ---------- 詳細と issue・PR ---------- */

/**
 * 詳細（get_persona の結果。ev.type が data か error）を当てる。記録は詳細から外し、state.events（手元の記録）に合わせる。
 * how は絞り方。fresh は絞らない、newer は after（その seq より新しいもの）で絞った。before を付けた結果は applyOlder で当てる。
 * @param {'fresh' | 'newer'} [how]
 */
export function applyDetail(state, ev, how = 'fresh') {
  if (ev.type === 'data') {
    const payload = ev.result.payload;
    if (!payload) return { detail: null, detailError: null };
    const { events, events_range, events_more, ...detail } = payload;
    return {
      detail, detailError: null, merges: settle(state.merges, detail),
      events: mergeEvents(state.events, arr(events).filter(isEvent), how, events_more === true), eventsRange: normRange(events_range),
    };
  }
  if (denied(ev.error)) return { detail: null, detailError: ev.error };
  return { detailError: ev.error };
}

/* ---------- 記録 ----------
   手元の記録（state.events）は新しい順に持ち、新しい EVENTS_KEPT 件まで localStorage に残す。それより古い分は、さかのぼって読んだらコンソールの中でだけ持つ。
   den とは seq で差分だけやりとりする。seq は den 全体の通し番号なので、人格ごとに見ると飛ぶ。欠けは、den の events_more（絞った結果がまだ続くか）で見る。 */

export const EVENTS_KEPT = 500;

/** 記録として使える形か。 */
export const isEvent = e => !!e && Number.isSafeInteger(e.seq) && typeof e.at === 'number' && typeof e.text === 'string';
export const newestSeq = events => events.length ? events[0].seq : null;
export const oldestSeq = events => events.length ? events[events.length - 1].seq : null;

/** den の events_range を { oldest, newest } に揃える。なければ null。 */
function normRange(r) {
  if (!r || typeof r !== 'object') return null;
  const n = v => Number.isSafeInteger(v) ? v : null;
  return { oldest: n(r.oldest), newest: n(r.newest) };
}

/**
 * さかのぼり（before）の結果を当てる。記録を古い側に足し、den の範囲は oldest だけを使う。
 * 呼んでいる間に変化の通知で手元が進んでいることがあるので、詳細と newest は当てない。
 * before は付けた seq。呼んでいる間に手元の一番古い seq が変わっていたら（手元を置き換えた）、足さない。
 */
export function applyOlder(state, ev, before) {
  const payload = ev.type === 'data' && ev.result.payload;
  if (!payload) return {};
  if (before !== undefined && oldestSeq(arr(state.events)) !== before) return {};
  const range = normRange(payload.events_range);
  const known = state.eventsRange;
  return {
    events: mergeEvents(state.events, arr(payload.events).filter(isEvent), 'older'),
    eventsRange: range && known ? { ...known, oldest: range.oldest } : known ?? range,
  };
}

/**
 * 届いた記録を手元の記録に合わせる。more は den の events_more（絞った結果が、届いた分の古い側にまだ続くか）。
 * fresh は届いた分で置き換える。ただし手元の一番新しいものに続いていれば足す。続くのは、届いた一番新しい seq が手元の一番新しい seq 以上で、
 * 届いた分が手元の一番新しいものまで届いているか（一番古い seq が手元の一番新しい seq 以下）、その古い側に何もない（more でない）とき。
 * newer は新しい側に足す。ただし more なら、手元の一番新しいものと届いた分の間が欠けている（閉じている間に 1 回で返る数より多く増えた）ので、
 * 欠けを持たないように届いた分で置き換える（古い側は、さかのぼって読み直す）。older は古い側に足す。
 */
export function mergeEvents(local, got, how, more = false) {
  local = arr(local);
  const mine = newestSeq(local);
  if (how === 'fresh') {
    const joins = got.length && mine !== null && newestSeq(got) >= mine && (!more || oldestSeq(got) <= mine);
    if (!joins) return got.slice();
  }
  if (how === 'newer' && got.length && mine !== null && more) return got.slice();
  const bySeq = new Map(local.map(e => [e.seq, e]));
  for (const e of got) bySeq.set(e.seq, e);
  return [...bySeq.values()].sort((a, b) => b.seq - a.seq);
}

/** localStorage に残す分。新しい EVENTS_KEPT 件まで。 */
export const keptEvents = events => JSON.stringify(arr(events).slice(0, EVENTS_KEPT));

/**
 * 届いた詳細（get_persona の結果）から見て、den が手元の記録をもう持っていないか。持っていなければ、手元の分を捨てる（den は今の記録を送る）。
 * den の一番新しい seq が手元の一番新しい seq より小さい（null も含む）か、den の一番古い seq が手元の一番新しい seq より大きいとき。
 */
export function stale(state, ev) {
  if (ev.type !== 'data') return false;
  const range = normRange(ev.result.payload && ev.result.payload.events_range);
  const mine = newestSeq(arr(state.events));
  if (!range || mine === null) return false;
  return range.newest === null || range.newest < mine || (range.oldest !== null && range.oldest > mine);
}

/** まださかのぼって読める記録があるか。den の一番古い seq まで読んだら false。件数では止めない。 */
export function hasOlder(state) {
  const oldest = oldestSeq(arr(state.events));
  const range = normRange(state.eventsRange);
  return oldest !== null && !!range && range.oldest !== null && oldest > range.oldest;
}

/**
 * 記録が記録の範囲（den の events_range）まで決まったときの、流れに質問のカードを出す境（下限の時刻）。記録（新しい順）の一番古いものの時刻。
 * den の一番古い記録まで持っていれば（記録がなければ）境はない（null）。
 */
export function streamFloor(events, range) {
  const list = arr(events);
  return hasOlder({ events: list, eventsRange: range }) ? list[list.length - 1].at : null;
}

/** localStorage に残した記録を読む。使えない行は捨てる。 */
export function loadEvents(text) {
  const saved = JSON.parse(text);
  if (!Array.isArray(saved)) return undefined;
  return saved.filter(isEvent).sort((a, b) => b.seq - a.seq).slice(0, EVENTS_KEPT);
}

/* ---------- 会話 ----------
   人格どうしのメッセージは、記録の並びだけから描く。本文を持つメッセージの記録（全体の talk。from_persona・to_persona を持つ）を 1 通 1 件にし、
   送った・受けた・届かず・断られたの事実の記録（direction と message を持つ talk）は、指すメッセージの届き方として添える。
   要約（digest・act）とフラグ（flagged_at・flaggable）はメッセージの記録が持ち、変わったら書き換え（edits）で届く。 */

/** メッセージの記録（本文を持つ全体の talk）か。 */
export const isTalkMessage = e => !!e && e.kind === 'talk' && e.scope === 'den';
/** メッセージを指す事実の記録か。 */
export const isTalkFact = e => !!e && e.kind === 'talk' && Number.isSafeInteger(e.message);

/** 送った側の事実の記録の文の結びから決める届き方。「（届かず）」は undelivered、「（断られた）」は refused、ほかは null。 */
export const tailStatus = text => (typeof text !== 'string' ? null : text.endsWith('（届かず）') ? 'undelivered' : text.endsWith('（断られた）') ? 'refused' : null);

/** 事実の記録から決めた、メッセージの seq ごとの届き方。受けた側があれば delivered、なければ届かず・断られたの事実の記録の届き方。 */
export function talkStatuses(events) {
  const out = new Map();
  for (const e of arr(events)) {
    if (!isTalkFact(e)) continue;
    if (e.direction === 'received') out.set(e.message, 'delivered');
    else if (out.get(e.message) !== 'delivered') {
      const s = tailStatus(e.text);
      if (s) out.set(e.message, s);
    }
  }
  return out;
}

const talkMemo = new WeakMap();
/**
 * 記録（新しい順）のうち、人格 persona の流れに出す会話。メッセージの記録ごとに 1 つ、時刻の順（同じなら seq の順）。
 * 項目は { id, seq, at, direction（persona が送り主なら sent）, peer, peer_name, digest, act, flagged_at, flaggable, edit_rev, status, summary, body }。
 * status は手元の事実の記録から決めた届き方（なければ null）。
 */
export function talkMessages(events, persona) {
  const list = arr(events);
  const held = talkMemo.get(list);
  if (held && held.persona === persona) return held.messages;
  const statuses = talkStatuses(list);
  const messages = list.filter(isTalkMessage).map(e => {
    const sent = e.from_persona === persona;
    return {
      id: e.seq, seq: e.seq, at: e.at, direction: sent ? 'sent' : 'received',
      peer: (sent ? e.to_persona : e.from_persona) ?? null,
      peer_name: (sent ? e.to_name : e.from_name) ?? null,
      digest: e.digest, act: e.act, flagged_at: e.flagged_at, flaggable: e.flaggable, edit_rev: e.edit_rev,
      status: statuses.get(e.seq) ?? null, summary: e.summary, body: e.body,
    };
  }).sort((a, b) => a.at - b.at || a.seq - b.seq);
  talkMemo.set(list, { persona, messages });
  return messages;
}

/**
 * メッセージ m の要約にフラグが付いているか（記録の flagged_at）。
 * 押した値（state.flagOver の { flagged, rev }。rev は flag_digest が返した書き換えのリビジョンで、呼んでいる間は null）は、そのリビジョンの書き換えが届くまで当てる。
 */
export function flaggedOf(state, m) {
  const o = state.flagOver && state.flagOver[m.seq];
  if (o && (o.rev === null || !((m.edit_rev ?? 0) >= o.rev))) return o.flagged;
  return typeof m.flagged_at === 'number';
}

/** メッセージ m の吹き出しで、長押しの要約のフラグのメニューを出せるか。要約があり、作り直せる（flaggable）かフラグが付いている。 */
export function canFlagMenu(state, m) {
  return !!m && typeof m.digest === 'string' && (m.flaggable === true || flaggedOf(state, m));
}

/**
 * 記録とフラグを当てた後の、開いている要約のフラグのメニュー（state.flagMenu。メッセージの seq）。開いているメッセージがメニューを出せない形になった（作り直しに入った、消えた）ら null。
 * @param {{ flagMenu?: number | null, events?: any[], flagOver?: Record<string, any> }} state
 */
export function keptFlagMenu(state) {
  const seq = state.flagMenu;
  if (!seq) return null;
  return canFlagMenu(state, arr(state.events).find(e => e.seq === seq && isTalkMessage(e))) ? seq : null;
}

/**
 * 押した要約のフラグ（state.flagOver）のうち、flag_digest が返したリビジョン以上の書き換えが届いたもの（記録の edit_rev）を外した値。外すものがなければ over のまま（同じもの）。
 * 呼んでいる間（rev が null）のものは残す。
 * @returns {Record<string, any>}
 */
export function settleFlags(over, events) {
  const entries = Object.entries(over || {});
  if (!entries.length) return over || {};
  const revs = new Map(arr(events).filter(e => isInt(e.edit_rev)).map(e => [e.seq, e.edit_rev]));
  const kept = entries.filter(([seq, o]) => o.rev === null || !(revs.get(Number(seq)) >= o.rev));
  return kept.length === entries.length ? over : Object.fromEntries(kept);
}

/* ---------- ログの流れ ----------
   会話と記録を時刻の順（古いものが上）に混ぜた 1 本の流れ。 */

/** 段を出す間隔。前の項目からこれ以上あいたら段を出す。 */
export const STREAM_GAP = 60 * 60e3;

/** 会話の相手を見分けるキー。den の人格なら id、den の外なら名前。 */
const peerKey = m => m.peer ? `p:${m.peer}` : `n:${m.peer_name ?? ''}`;

/**
 * 名前の頭の絵文字と空白。絵文字は、旗（地域指示子の 2 文字）か、絵文字の形で出る字（Emoji_Presentation）か、後ろに U+FE0F が付く字。
 * 肌の色の修飾、タグの並び（🏴 の旗）、ZWJ でつないだものまで含める。
 */
const LEAD_EMOJI =
  /^(\p{Regional_Indicator}{2}|(?:\p{Emoji_Presentation}|\p{Extended_Pictographic}\u{FE0F})\p{Emoji_Modifier}?(?:[\u{E0020}-\u{E007E}]+\u{E007F})?(?:\u{200D}\p{Extended_Pictographic}\u{FE0F}?\p{Emoji_Modifier}?)*)\s+(?=\S)/u;

/**
 * 段に出す相手の絵文字と名前。persona は相手の人格（一覧にいなければ null）。
 * 名前は peer_name から頭の絵文字と空白を除いたもの。peer_name がなければ、人格の `<表示名>/<担当名>`（メインは `<表示名>`）か相手の id。
 * 絵文字は、相手の人格がいればその絵文字、いなければ peer_name の頭の絵文字か 💻。
 * @param {{ emoji?: string, display_name?: string, role?: string | null } | null} [persona]
 */
export function peerLabel(m, persona = null) {
  const own = persona && persona.display_name ? (persona.role ? `${persona.display_name}/${persona.role}` : persona.display_name) : '';
  const raw = (m && m.peer_name) || own || (m && m.peer) || '';
  const lead = LEAD_EMOJI.exec(raw);
  const name = lead ? raw.slice(lead[0].length) : raw;
  if (persona) return { emoji: persona.emoji || '💻', name };
  return { emoji: lead ? lead[1] : '💻', name };
}

/**
 * 記録（新しい順）と会話の行を、古い順の 1 本の流れにする。項目は { kind: 'ev', e, seqs, n? }、{ kind: 'msg', m }、{ kind: 'sep', at, m? }。
 * 同じ記録の続き（repeatRuns）は、段の中で 1 つの項目にまとめる。e は一番新しい記録、seqs はまとめた記録の seq（古い順）、n はまとめた数（段の時刻も一番新しい記録のもの）。
 * 続きは all（絞り込みの前の記録と会話。省くと events と messages）の並びで決める。
 * 段（sep）は、流れの先頭、前の項目から gap 以上あいたとき、相手が変わったときに、次の項目の前に置く。
 * 次が会話なら段に相手（m）を付ける。時刻だけの段の後は相手を覚え直す（次の会話で相手の段を出す）。
 * since より古い会話は出さない（記録をまだそこまでさかのぼっていない）。
 * 自分の操作と組になる見回りの記録（pair.js の ownPairs。詳細のタイムラインと同じルール）は、行に出す events の中で組になれば除く（自分の操作を隠したら見回りを出す）。
 * 続きを決める並びからは、all の中で組になる見回りの記録を除く（絞り込みで行のまとまりを変えない）。
 * questions は流れに出す人格の質問（{ kind: 'q', q } のカード）。聞いた時刻（asked_at）の位置に置く。カードは質問した人格の段に入れ、直前の段の相手が質問した人格と違えば
 * 質問した人格の段（{ kind: 'sep', at, q }）を出す。カードは会話と同じく、同じ記録の続きを切る。どれを出すかは呼ぶ側で決める（since で絞らない）。
 * @param {any} events
 * @param {any} messages
 * @param {{ since?: number, gap?: number, all?: { events: any[], messages: any[] } | null, questions?: any[] }} [opts]
 */
export function buildStream(events, messages, { since = -Infinity, gap = STREAM_GAP, all = null, questions = [] } = {}) {
  const shownPairs = ownPairs(arr(events));
  const items = sortStream([
    ...arr(events).filter(e => !shownPairs.has(e.seq)).map(e => ({ kind: 'ev', at: e.at, key: `e${e.seq}`, order: e.seq, e, seqs: [e.seq] })),
    ...arr(messages).filter(m => m.at >= since).map(m => ({ kind: 'msg', at: m.at, key: `m${m.id}`, order: m.id, m })),
    ...arr(questions).map(q => ({ kind: 'q', at: q.asked_at, key: `q${q.id.slice(2)}`, order: Number(q.id.slice(2)), q })),
  ]);
  const base = arr(all ? all.events : events);
  const basePairs = all ? ownPairs(base) : shownPairs;
  const runs = repeatRuns(base.filter(e => !basePairs.has(e.seq)), all ? all.messages : messages, questions);
  const out = [];
  let peer = null, last = null;
  for (const item of items) {
    // 質問のカードの相手は質問した人格（会話の相手と同じ鍵。人格は自分に送らないので、会話の相手と重ならない）
    const who = item.kind === 'msg' ? peerKey(item.m) : item.kind === 'q' ? `p:${item.q.persona}` : null;
    const gapped = last !== null && item.at - last >= gap;
    const prev = out[out.length - 1];
    // 続きの並びから除いた見回りの記録（自分の操作を絞り込みで隠して出したもの）は、続きを持たない
    const run = runs.get(item.e?.seq);
    if (!gapped && item.kind === 'ev' && prev && prev.kind === 'ev' && run !== undefined && runs.get(prev.e.seq) === run) {
      // 続けて起きた同じ記録は前の行にまとめ、一番新しい記録を出す。key は一番古い記録のまま（描き直しで行を保つ）
      out[out.length - 1] = { ...prev, at: item.at, e: item.e, seqs: [...prev.seqs, item.e.seq], n: prev.seqs.length + 1 };
      const sep = out[out.length - 2];
      if (sep && sep.kind === 'sep' && sep.key === `s${prev.key}`) sep.at = item.at;
      last = item.at;
      continue;
    }
    if (last === null || gapped || (who !== null && who !== peer)) {
      out.push(item.kind === 'msg' ? { kind: 'sep', at: item.at, key: `s${item.key}`, m: item.m }
        : item.kind === 'q' ? { kind: 'sep', at: item.at, key: `s${item.key}`, q: item.q }
        : { kind: 'sep', at: item.at, key: `s${item.key}` });
      peer = who;
    }
    out.push(item);
    last = item.at;
  }
  return out;
}

/** 流れの並び。古い順で、同じ時刻なら記録、会話、質問のカードの順に置く。 */
const KIND_ORDER = { ev: 0, msg: 1, q: 2 };
const sortStream = items => items.sort((a, b) => a.at - b.at || (a.kind === b.kind ? a.order - b.order : KIND_ORDER[a.kind] - KIND_ORDER[b.kind]));

/**
 * 同じ記録の続き。記録（新しい順）と会話を古い順に並べ、隣り合う同じ記録（sameRepeat）に同じ番号（続きの一番古い記録の seq）を振る。
 * 会話と質問のカードも並びに入れるので、会話かカードをはさんだ記録は別の続きになる。seq から番号への Map を返す。
 */
function repeatRuns(events, messages, questions = []) {
  const items = sortStream([
    ...arr(events).map(e => ({ kind: 'ev', at: e.at, order: e.seq, e })),
    ...arr(messages).map(m => ({ kind: 'msg', at: m.at, order: m.id })),
    ...arr(questions).map(q => ({ kind: 'q', at: q.asked_at, order: Number(q.id.slice(2)) })),
  ]);
  const runs = new Map();
  let prev = null, run = null;
  for (const item of items) {
    if (item.kind !== 'ev') { prev = null; continue; }
    if (!prev || !sameRepeat(prev, item.e)) run = item.e.seq;
    runs.set(item.e.seq, run);
    prev = item.e;
  }
  return runs;
}

/** サブエージェントの結果の要約の記録の文（src/events.ts の SUBAGENT_RETURNED_TEXT）。要約は summary に後から届く（#811）。 */
export const RETURNED_TEXT = 'サブエージェントが返した';
/** サブエージェントの結果の要約の記録か。 */
export const isReturned = e => !!e && typeof e.agent === 'string' && e.kind === 'tool' && e.text === RETURNED_TEXT;

/**
 * 流れで 1 行にまとめる同じ記録か。ルール（rule）・種類（kind）・文・リンク先（url）・タグ・サブエージェント（agent。人格の記録はなし）が同じ。流れは 1 つの人格の記録だけを並べる。
 * サブエージェントの結果の要約の記録は、要約がそれぞれ違うのでまとめない（#811）。
 */
const sameRepeat = (a, b) =>
  !isReturned(a) && !isReturned(b) && a.rule === b.rule && a.kind === b.kind && a.text === b.text && a.url === b.url && a.agent === b.agent && sameTags(a.tags, b.tags);
const sameTags = (a, b) => arr(a).length === arr(b).length && arr(a).every((t, i) => t === arr(b)[i]);

/* ---------- 記録のタイトルの書き足し ----------
   den は、タイトルのない github・pr の記録に後からタイトルを書き足す。書き足したタイトルは変化の通知（edits）で届き、手元の記録と開いている詳細に当てる。 */

const isInt = v => Number.isSafeInteger(v);

/** タイトルのない github・pr の記録か（den が後からタイトルを書き足しうる）。 */
export const untitledWork = e => (e.kind === 'github' || e.kind === 'pr') && !(typeof e.title === 'string' && e.title);

/**
 * 持っている記録（local）に、読み直した記録（got）のタイトルだけを当てる。並びはそのままで、タイトルが変わった記録だけを新しい形にする。
 * タイトルが変わった記録がなければ null。
 */
export function patchTitles(local, got) {
  const titles = new Map();
  for (const e of arr(got)) if (isEvent(e) && typeof e.title === 'string' && e.title) titles.set(e.seq, e.title);
  let changed = false;
  const out = arr(local).map(e => {
    const title = titles.get(e.seq);
    if (title === undefined || title === e.title) return e;
    changed = true;
    return { ...e, title };
  });
  return changed ? out : null;
}

/**
 * 持っている記録（local）に、読み直した記録（got）の書き換えうるフィールド（タイトル、要約とフラグ）を当てる。並びはそのままで、フィールドが変わった記録だけを新しい形にする。
 * タイトルは読み直した記録にあるときだけ当てる（消さない）。要約とフラグは、メッセージの記録なら読み直した値にする（なければ外す）。
 * rev（読む前の書き換えのリビジョン）があれば、メッセージの記録の edit_rev をそこまで進める。変わった記録がなければ null。
 */
export function patchFields(local, got, rev) {
  const bySeq = new Map(arr(got).filter(isEvent).map(e => [e.seq, e]));
  let changed = false;
  const out = arr(local).map(e => {
    const fresh = bySeq.get(e.seq);
    if (!fresh) return e;
    const next = { ...e };
    if (typeof fresh.title === 'string' && fresh.title) next.title = fresh.title;
    if (isTalkMessage(e)) {
      for (const key of ['digest', 'act', 'flagged_at', 'flaggable']) {
        if (fresh[key] === undefined) delete next[key];
        else next[key] = fresh[key];
      }
      // 読み直した要約とフラグは、読む前の書き換えのリビジョン rev までを映している（押したフラグの上書きを、そのリビジョンで外す）
      if (isInt(rev) && !(next.edit_rev >= rev)) next.edit_rev = rev;
    }
    const same = Object.keys(next).length === Object.keys(e).length && Object.keys(next).every(key => next[key] === e[key]);
    if (same) return e;
    changed = true;
    return next;
  });
  return changed ? out : null;
}

/** 書き換えで当てるフィールド。null はフィールドを外す。 */
const EDIT_FIELDS = ['title', 'summary', 'digest', 'act', 'flagged_at', 'flaggable'];

/**
 * 持っている記録（local）に、変化の通知で届いた書き換え（edits。{ seq, rev, ...新しい値 }）を当てる。並びはそのままで、当てた記録だけを新しい形にし、
 * 届いた順に当て、最後に当てた書き換えのリビジョンを edit_rev に持つ（押したフラグを外すのに使う。settleFlags）。当てる記録がなければ null。
 */
export function patchEdits(local, edits) {
  const bySeq = new Map();
  for (const edit of arr(edits)) if (edit && isInt(edit.seq)) bySeq.set(edit.seq, [...(bySeq.get(edit.seq) || []), edit]);
  if (!bySeq.size) return null;
  let changed = false;
  const out = arr(local).map(e => {
    const got = bySeq.get(e.seq);
    if (!got) return e;
    let next = e;
    for (const edit of got) {
      next = isInt(edit.rev) ? { ...next, edit_rev: edit.rev } : { ...next };
      for (const key of EDIT_FIELDS) {
        if (!(key in edit)) continue;
        if (edit[key] === null) delete next[key];
        else next[key] = edit[key];
      }
    }
    if (next !== e) changed = true;
    return next;
  });
  return changed ? out : null;
}

/**
 * list_work の通知を当てる。一度取れた後に取れなくなったら、前の結果を残す。
 * 読み足した閉じた PR（closedHeld）は、届いた直近の閉じた PR とつながっている間だけ残す。
 * 直近の閉じた PR が 1 件以上あり、読み足した分と 1 件も重ならなければ、間が抜けているかもしれないので捨てる。
 */
export function applyWork(state, ev) {
  if (ev.type !== 'data') return { workError: ev.error || {} };
  const work = ev.result.payload || null;
  return { work, workError: null, laterOver: settleLater(state.laterOver, work), ...(heldJoins(state.closedHeld, work) ? {} : { closedHeld: null }) };
}

/**
 * 読み足した閉じた PR（held）を、list_work の結果（work）の直近の閉じた PR とつなげて出せるか。読み足していなければ true。
 * 直近の閉じた PR が 1 件以上あり、読み足した分と 1 件も重ならなければ false（間が抜けているかもしれない）。
 */
export function heldJoins(held, work) {
  const top = arr(work && work.closed_pulls).filter(isClosedPull);
  return !held || !top.length || top.some(pr => held.items.some(x => x.number === pr.number));
}

/* ---------- 「要検討」のフラグ ----------
   押した値は state.laterOver に issue の番号ごとに { later, rev } で持つ。rev は set_later が返した list_work のリビジョン（呼んでいる間は null）。
   「外から」の issue の「受け入れ」（accept_issue）も、{ later: false, rev, accepted: true } でここに持つ。
   「進める」（advance_issue）も、{ later: false, rev, owner } でここに持つ。
   届いた list_work のリビジョン（work_rev。内容を読む前のリビジョン）が rev に追いつくまで、押した値を当てる。追いついたら list_work の値を使う。 */

/** 届いた list_work（work）が追いついた押した値を外す。 */
function settleLater(over, work) {
  const rev = work && work.work_rev;
  if (!over || !isInt(rev)) return over || {};
  const rest = Object.entries(over).filter(([, o]) => o.rev === null || o.rev > rev);
  return rest.length === Object.keys(over).length ? over : Object.fromEntries(rest);
}

/** issue に当てる押した値。list_work のリビジョンが追いついていなければ { later, rev, accepted? }、なければ null。 */
function overOf(state, issue) {
  const o = state.laterOver && state.laterOver[issue.number];
  const rev = state.work && state.work.work_rev;
  return o && (o.rev === null || !isInt(rev) || rev < o.rev) ? o : null;
}

/** issue に「要検討」のフラグがあるか。押した値が list_work に届くまでは押した値。 */
export function laterOf(state, issue) {
  const o = overOf(state, issue);
  return o ? o.later : issue.later === true;
}

/**
 * issue が「外から」か（list_work の external）。「受け入れ」を押した値（state.laterOver の accepted。later は false）が list_work に届くまでは「外から」でない。
 * 受け入れは「要検討」のフラグも外すので、押した値は「要検討」のフラグと同じところに持つ。
 */
export function externalOf(state, issue) {
  const o = overOf(state, issue);
  return o && o.accepted ? false : issue.external === true;
}

/**
 * issue の受け持ちの人格 { id, name }（なければ null）。「進める」を押した値（state.laterOver の owner）が list_work に届くまでは押した値。
 * 「進める」も issue の置き場所を変えるので、押した値は「要検討」のフラグと同じところに持つ。
 */
export function ownerOf(state, issue) {
  const o = overOf(state, issue);
  if (o && o.owner) return o.owner;
  const w = issue.owner;
  return w && typeof w.id === 'string' && w.id ? w : null;
}

/** 受け持ちの並びの中の位置。押した値は並びの末尾。 */
export function positionOf(state, issue) {
  const o = overOf(state, issue);
  if (o && o.owner) return Infinity;
  return Number.isSafeInteger(issue.position) ? issue.position : Infinity;
}

/* ---------- 閉じた PR ----------
   list_work が返す直近の閉じた PR（work.closed_pulls）と、上へ読み足した分（closedHeld）を合わせて、閉じた時刻の新しい順に並べる。
   読み足しは、並びの一番古い PR の閉じた時刻と番号を closed_before・closed_before_number に付けて読む。 */

/** 閉じた PR の並び（閉じた時刻の新しい順、同じ時刻なら番号の大きい順）。 */
const closedOrder = (a, b) => (b.closed_at ?? 0) - (a.closed_at ?? 0) || b.number - a.number;
/** 閉じた PR として使える形か。閉じた時刻のないものは、読み足しの位置にできないので使わない。 */
const isClosedPull = pr => !!pr && Number.isSafeInteger(pr.number) && (pr.state === 'merged' || pr.state === 'closed') && Number.isFinite(pr.closed_at);

/** 出す閉じた PR（新しい順）と、その先（古い側）にまだあるか（more）。 */
export function closedList(state) {
  const work = state.work;
  // 開き直した PR は、list_work の open な PR にあれば外す
  const open = new Set(arr(work && work.pulls).map(pr => pr.number));
  const top = arr(work && work.closed_pulls).filter(pr => isClosedPull(pr) && !open.has(pr.number));
  const held = state.closedHeld;
  if (!held) return { items: top.slice().sort(closedOrder), more: !!(work && work.closed_more) };
  const byNumber = new Map(held.items.map(pr => [pr.number, pr]));
  for (const pr of top) byNumber.set(pr.number, pr);
  return { items: [...byNumber.values()].filter(pr => !open.has(pr.number)).sort(closedOrder), more: !held.end };
}

/** 読み足すときの引数（closed_before・closed_before_number）。並びの一番古い PR の続き。まだ 1 件もなければ件数だけ。 */
export function closedCursor(state) {
  const { items } = closedList(state);
  const last = items[items.length - 1];
  return last && typeof last.closed_at === 'number' ? { closed_before: last.closed_at, closed_before_number: last.number } : {};
}

/**
 * 読み足した結果（list_work に closed_before を付けた結果）を当てる。asked は読み始めたときの並び（closedList の items）で、結果はその一番古い PR の続き。
 * 呼んでいる間に新しく PR が閉じて並びが替わっても、今の並びが読み始めたときの並びと 1 件でも重なれば、つながっているので
 * 今の並び、読み始めたときの並び、結果を合わせて当てる。1 件も重ならなければ（list_work が届き直して読み足した分を捨てたなど）、当てない。
 */
export function applyClosed(state, payload, asked) {
  if (!payload || !Array.isArray(payload.closed_pulls)) return {};
  const { items } = closedList(state);
  const was = arr(asked);
  if (items.length && was.length && !items.some(pr => was.some(x => x.number === pr.number))) return {};
  const open = new Set(arr(state.work && state.work.pulls).map(pr => pr.number));
  const byNumber = new Map(items.map(pr => [pr.number, pr]));
  for (const pr of [...was, ...payload.closed_pulls.filter(isClosedPull)]) if (!byNumber.has(pr.number) && !open.has(pr.number)) byNumber.set(pr.number, pr);
  return { closedHeld: { items: [...byNumber.values()].sort(closedOrder), end: payload.closed_more !== true } };
}

/* ---------- マージ権 ----------
   人格ごとに 1 つの記録 { value, sending, error } を state.merges に持つ（届いた人格は書き換えない）。
   value は今の値（den のリビジョン番号 rev 付き）、sending は呼んでいる値、error は失敗の理由。 */

const NO_REC = { value: null, sending: null, error: '' };
export const mergeRec = (merges, id) => merges[id] || NO_REC;
const withRec = (merges, id, change) => ({ ...merges, [id]: { ...mergeRec(merges, id), ...change } });

/** den の merge を、知っている形に揃える。rev がなければ 0。 */
export function normMerge(m) {
  const mode = MERGE_MODES.some(x => x.key === (m && m.mode)) ? m.mode : 'none';
  const issues = mode === 'issues' ? [...new Set(arr(m.issues).filter(n => Number.isSafeInteger(n) && n > 0))].sort((a, b) => a - b) : [];
  return { mode, issues, rev: m && Number.isFinite(m.rev) ? m.rev : 0 };
}
export const sameMerge = (a, b) => a.mode === b.mode && a.issues.join() === b.issues.join();

/**
 * 届いた人格の merge を記録に当てる。今持っている rev 以上の merge だけを当てる。
 * set_merge の前に den が返した結果は rev が小さいので、後から届いても当てない。den は起動し直しても rev を前より大きくする。
 */
function settle(merges, p) {
  if (!p || !p.id) return merges;
  const rec = mergeRec(merges, p.id);
  const m = normMerge(p.merge);
  if (rec.value && m.rev < rec.value.rev) return merges;
  return withRec(merges, p.id, { value: m });
}

/** 表示するマージ権。呼んでいる間は押した値。 */
export function mergeOf(merges, p) {
  const rec = mergeRec(merges, p.id);
  return rec.sending || rec.value || normMerge(p.merge);
}

/**
 * set_merge の add_issue・remove_issue を、手元の値に当てた値（呼んでいる間に出す値）。den のルールと同じ。
 * 足すとき: 「イシュー」ならその指定に足し、「なし」「すべて」ならその issue だけの「イシュー」。外すとき: 「イシュー」の指定から外し、0 件なら「なし」。
 */
export function stepMerge(m, kind, n) {
  if (kind === 'add') return normMerge({ mode: 'issues', issues: m.mode === 'issues' ? [...m.issues, n] : [n], rev: m.rev });
  if (m.mode !== 'issues' || !m.issues.includes(n)) return m;
  const rest = m.issues.filter(x => x !== n);
  return normMerge(rest.length ? { mode: 'issues', issues: rest, rev: m.rev } : { mode: 'none', issues: [], rev: m.rev });
}

/**
 * issue の番号から、その issue のマージ権の持ち主 { mine, others } を引く Map。描き直しごとに 1 回だけ作る。
 * mine は表示中の人格 p が「イシュー」で持っているか、others は同じリポジトリのほかの人格（members のうち p でないもの）のうち「イシュー」で持っている人格。
 * 「すべて」の人格は数えない。持ち主のいない issue は Map にない（holderAt で空の持ち主を返す）。
 * others はメインを先に、担当を id の順に並べる（人格が動いても入れ替わらない）。
 */
export function mergeHolders(merges, members, p) {
  const map = new Map();
  const at = n => map.get(n) || map.set(n, { mine: false, others: [] }).get(n);
  const rest = members.filter(x => x.id !== p.id).sort((a, b) => (a.role ? 1 : 0) - (b.role ? 1 : 0) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  for (const q of [p, ...rest]) {
    const m = mergeOf(merges, q);
    if (m.mode !== 'issues') continue;
    for (const n of m.issues) {
      if (q.id === p.id) at(n).mine = true;
      else at(n).others.push(q);
    }
  }
  return map;
}
const NO_HOLDER = { mine: false, others: [] };
export const holderAt = (map, n) => map.get(n) || NO_HOLDER;

/**
 * issue に関わっている人格のバッジの並び [{ id, persona, name, working, merge }]。人格ごとに 1 つ。
 * マージ権のある人格（h の mine を先に、others の順）を先に、その後に作業中だけの人格を宣言した順（working の並び）に置く。
 * h はマージ権の持ち主（holderAt。表示中の人格がいなければ null）、working は list_work の issue の working（{ id, name } の並び）、
 * find は id から人格を引く関数、p は表示中の人格（いなければ null）。作業中の人格は、表示中の人格なら p を使い、
 * 引けなければ（人格の一覧より先に working が届いたときなど）persona を null にして working の name を残す。
 */
export function issuePeople(h, working, p, find) {
  const on = new Set(arr(working).map(w => w && w.id).filter(Boolean));
  const out = [];
  const seen = new Set();
  const push = (id, persona, name, merge) => {
    if (!id || seen.has(id)) return;
    seen.add(id);
    out.push({ id, persona, name, working: on.has(id), merge });
  };
  if (h && h.mine && p) push(p.id, p, '', true);
  for (const q of h ? h.others : []) push(q.id, q, '', true);
  for (const w of arr(working)) {
    if (!w || !w.id) continue;
    const q = p && w.id === p.id ? p : find(w.id);
    push(w.id, q || null, typeof w.name === 'string' && w.name ? w.name : w.id, false);
  }
  return out;
}

/** set_merge を呼び始める。前の失敗の理由は消す。 */
export const startMerge = (state, id, next) => ({ merges: withRec(state.merges, id, { sending: next, error: '' }) });

/** 送らずに終わった。前の失敗の理由だけを消す。 */
export const clearMergeError = (state, id) => ({ merges: withRec(state.merges, id, { error: '' }) });

/** add_issue・remove_issue の set_merge を呼び始める。前の失敗の理由（見出しのカードの段の下）はそのまま残す。 */
export const startStep = (state, id, next) => ({ merges: withRec(state.merges, id, { sending: next }) });

/** add_issue・remove_issue の set_merge が終わった。成功なら { merge } を当てる。失敗の理由は記録に残さず、前の理由もそのまま。 */
export function applyStep(state, id, outcome) {
  const merges = withRec(state.merges, id, { sending: null });
  return { merges: 'merge' in outcome ? settle(merges, { id, merge: outcome.merge }) : merges };
}

/** set_merge が終わった。outcome は成功なら { merge }（den が返した merge）、失敗なら { error }（理由の文）。 */
export function applyMerge(state, id, outcome) {
  const merges = withRec(state.merges, id, { sending: null, error: outcome.error || '' });
  return { merges: 'merge' in outcome ? settle(merges, { id, merge: outcome.merge }) : merges };
}
