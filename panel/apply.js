// den から届いた結果を、コンソールの状態に合わせる。どれも DOM に触れない純粋な関数で、今の state と届いた結果を受け取り、patch を返す。
// rev や den の起動時刻で新旧を見分けるルールは、ここにだけ書く。
import { ownPairs } from './pair.js';

/** 一覧を出せない失敗か（ログインが切れた）。一時的な失敗とは分ける。 */
const denied = error => !!error && error.code === 'needs_reauth';
export const MERGE_MODES = [{ key: 'none', label: 'なし' }, { key: 'issues', label: 'イシュー' }, { key: 'all', label: 'すべて' }];

export const arr = v => Array.isArray(v) ? v : [];

/* ---------- 一覧 ---------- */

/** list_personas の結果を当てる。now は今の時刻。 */
export function applyList(state, result, now = Date.now()) {
  const payload = result.payload || {};
  const everyone = arr(payload.personas);
  return {
    personas: everyone,
    daemon: payload.daemon || null,
    updatedAt: now,
    phase: 'ready', blocked: null, trouble: null,
    ...applyDenStart(state, payload.daemon, everyone),
  };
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
  if (denied(error)) return { personas: [], blocked: error, phase: 'blocked' };
  if (state.phase === 'ready') return { trouble: error };
  return { blocked: error, phase: 'blocked' };
}

/* ---------- 記録 ---------- */

/** 記録として使える形か。 */
export const isEvent = e => !!e && Number.isSafeInteger(e.seq) && typeof e.at === 'number' && typeof e.text === 'string';
export const newestSeq = events => events.length ? events[0].seq : null;
export const oldestSeq = events => events.length ? events[events.length - 1].seq : null;

/** 届いた記録 got を手元の記録 local に足す。新しい順で、同じ seq なら届いたもの。 */
function mergeEvents(local, got) {
  const bySeq = new Map(local.map(e => [e.seq, e]));
  for (const e of got) bySeq.set(e.seq, e);
  return [...bySeq.values()].sort((a, b) => b.seq - a.seq);
}

/* ---------- リポジトリ 1 つ分の記録 ----------
   リポジトリの画面（/r/<短縮名>）のメンバー全員の記録。変化の通知の `repo` と list_repo_timeline（src/manager.ts の RepoChanges・RepoTimeline）で届く。
   手元は { repo, events（新しい順）, more（それより古い記録があるか）, versions（最後に届いたリビジョン。つなぎ直すときに伝える） }。 */

/** 差分 data（足した記録、届き方の変わったメッセージ、書き換え）を、手元の記録 events に当てる。手元にない記録への変更は捨てる（読んだときに変更後の形で届く）。 */
function patchTeam(events, data) {
  const updated = new Map(arr(data.updated).filter(isEvent).map(e => [e.seq, e]));
  // 置き換える記録にも、当てた書き換えのリビジョンは残す（押したフラグの上書きを外すのに使う）
  const next = updated.size ? events.map(e => (updated.has(e.seq) ? { ...updated.get(e.seq), ...(isInt(e.edit_rev) ? { edit_rev: e.edit_rev } : {}) } : e)) : events;
  return patchEdits(next, data.edits) ?? next;
}

/**
 * 変化の通知の `repo` を、手元の記録 team（なければ null）に当てた値。after が null なら、追加読み込みした古い記録も捨てて置き換える。
 * 別のリポジトリのものと、差分なのに手元がないものは当てない（team のまま返す）。
 */
export function applyTeam(team, data) {
  const got = arr(data.events).filter(isEvent);
  if (data.after === null) return { repo: data.repo, events: got.sort((a, b) => b.seq - a.seq), more: data.more === true, versions: data.versions ?? null };
  if (!team || team.repo !== data.repo) return team;
  const events = got.length ? mergeEvents(team.events, got) : team.events;
  return { ...team, events: patchTeam(events, data), versions: data.versions ?? team.versions };
}

/** 追加読み込みした古い記録 payload（list_repo_timeline の結果）を足した値。missed は読んでいる間に届いた差分で、足した記録にも当てる。 */
export function applyTeamOlder(team, payload, missed = []) {
  let older = arr(payload.events).filter(isEvent);
  for (const data of missed) older = patchTeam(older, data);
  return { ...team, events: mergeEvents(team.events, older), more: payload.more === true };
}

/** 人格ごとに分けた記録（人格の id → 新しい順の記録）。メッセージは送り主と宛先の両方に入れる。人格のない記録（リポジトリと全体の記録）は入れない。 */
export function byMember(events) {
  const out = new Map();
  const add = (id, e) => { if (id) { if (out.has(id)) out.get(id).push(e); else out.set(id, [e]); } };
  for (const e of arr(events)) {
    if (!isTalkMessage(e)) add(e.persona, e);
    else {
      add(e.from_persona, e);
      if (e.to_persona !== e.from_persona) add(e.to_persona, e);
    }
  }
  return out;
}

/** レポート（速報と日次のまとめ）の記録か。 */
const isReport = e => arr(e.tags).includes('report');
/** メンバーの画面に出す、リポジトリの記録と全体の記録（人格のない記録）。新しい順のまま返す。メッセージの記録（送り主と宛先の列に出る）と、レポートの記録は入れない。 */
export const sharedEvents = events => arr(events).filter(e => !e.persona && !isTalkMessage(e) && !isReport(e));

/** メンバーの画面の点線を入れる間隔。リポジトリと全体の記録の間がこれ以上あいたら、次の記録の前に点線を入れる。 */
export const LINE_GAP = 10 * 60e3;
/**
 * メンバーの画面の全部の列に入れる点線（古い順）。リポジトリと全体の記録 events を、間があいた所で分け、そのまとまりの初めの時刻に 1 本ずつ入れる。
 * key はまとまりの初めの記録から決まるので、新しい記録が届いても、古い記録を足しても、ほかの点線は変わらない。day は、前の点線と日が違うか（初めの点線は true）。
 */
export function timeLines(events) {
  const paired = ownPairs(arr(events)); // 流れに出さない見回りの記録（buildStream）だけのまとまりを作らない
  const out = [];
  let last = null;
  for (const e of arr(events).filter(e => !paired.has(e.seq)).sort((a, b) => a.at - b.at || a.seq - b.seq)) {
    if (last === null || e.at - last >= LINE_GAP) {
      const prev = out[out.length - 1];
      out.push({ key: `l${e.seq}`, at: e.at, day: !prev || new Date(prev.at).toDateString() !== new Date(e.at).toDateString() });
    }
    last = e.at;
  }
  return out;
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
 * status は手元の事実の記録から決めた届き方。なければ den が決めて記録に付けたもの（リポジトリ 1 つ分の記録。事実の記録は届かない）、それもなければ null。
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
      status: statuses.get(e.seq) ?? e.status ?? null, summary: e.summary, body: e.body,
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

/* ---------- メンバーの列の流れ ----------
   会話と記録を時刻の順（古いものが上）に混ぜた 1 本の流れ。 */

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
 * 記録（新しい順）と会話の行を、古い順の 1 本の流れにする。項目は { kind: 'ev', e, seqs, n? }、{ kind: 'msg', m }、{ kind: 'sep', m }。
 * 同じ記録の続き（repeatRuns）は 1 つの項目にまとめる。e は一番新しい記録、seqs はまとめた記録の seq（古い順）、n はまとめた数。
 * 続きは all（絞り込みの前の記録と会話。省くと events と messages）の並びで決める。
 * 段（sep。m は次の会話）は、会話の相手が変わったときに、その会話の前に置く。
 * 自分の操作と組になる見回りの記録（pair.js の ownPairs。詳細のタイムラインと同じルール）は、行に出す events の中で組になれば除く（自分の操作を隠したら見回りを出す）。
 * 続きを決める並びからは、all の中で組になる見回りの記録を除く（絞り込みで行のまとまりを変えない）。
 * questions は流れに出す人格の質問（{ kind: 'q', q } のカード）。聞いた時刻（asked_at）の位置に置く。カードは会話と同じく、同じ記録の続きを切り、
 * 後の会話では相手の段を出し直す。どれを出すかは呼ぶ側で決める。
 * lines は流れに入れる点線（timeLines。古い順）。その時刻以後の初めの項目（とその段）の前に { kind: 'line', key, at, day } を置き、残りは最後に置く。
 * 点線は同じ記録の続きを切り、点線の後の会話では相手の段を出し直す。
 * @param {any} events
 * @param {any} messages
 * @param {{ all?: { events: any[], messages: any[] } | null, questions?: any[], lines?: any[] }} [opts]
 */
export function buildStream(events, messages, { all = null, questions = [], lines = [] } = {}) {
  const shownPairs = ownPairs(arr(events));
  const items = sortStream([
    ...arr(events).filter(e => !shownPairs.has(e.seq)).map(e => ({ kind: 'ev', at: e.at, key: `e${e.seq}`, order: e.seq, e, seqs: [e.seq] })),
    ...arr(messages).map(m => ({ kind: 'msg', at: m.at, key: `m${m.id}`, order: m.id, m })),
    ...arr(questions).map(q => ({ kind: 'q', at: q.asked_at, key: `q${q.id.slice(2)}`, order: Number(q.id.slice(2)), q })),
  ]);
  const base = arr(all ? all.events : events);
  const basePairs = all ? ownPairs(base) : shownPairs;
  const runs = repeatRuns(base.filter(e => !basePairs.has(e.seq)), all ? all.messages : messages, questions);
  const out = [];
  let peer = null, line = 0;
  for (const item of items) {
    for (; line < lines.length && lines[line].at <= item.at; line++) {
      out.push({ kind: 'line', ...lines[line] });
      peer = null;
    }
    const prev = out[out.length - 1];
    // 続きの並びから除いた見回りの記録（自分の操作を絞り込みで隠して出したもの）は、続きを持たない
    const run = runs.get(item.e?.seq);
    if (item.kind === 'ev' && prev && prev.kind === 'ev' && run !== undefined && runs.get(prev.e.seq) === run) {
      // 続けて起きた同じ記録は前の行にまとめ、一番新しい記録を出す。key は一番古い記録のまま（描き直しで行を保つ）
      out[out.length - 1] = { ...prev, at: item.at, e: item.e, seqs: [...prev.seqs, item.e.seq], n: prev.seqs.length + 1 };
      continue;
    }
    if (item.kind === 'q') peer = null;
    if (item.kind === 'msg' && peerKey(item.m) !== peer) {
      peer = peerKey(item.m);
      out.push({ kind: 'sep', key: `s${item.key}`, m: item.m });
    }
    out.push(item);
  }
  for (; line < lines.length; line++) out.push({ kind: 'line', ...lines[line] });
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
 * 持っている記録（local）に、同じ seq の今の記録（got。同じ seq なら後のもの）を当てる。並びはそのままで、got にないフィールドは残す。
 * メッセージの記録の要約とフラグだけは、got になければ外す。変わった記録がなければ local をそのまま返す。
 */
export function patchRecords(local, got) {
  const bySeq = new Map(arr(got).filter(isEvent).map(e => [e.seq, e]));
  const same = (a, b) => a === b || (typeof a === 'object' && JSON.stringify(a) === JSON.stringify(b));
  let changed = false;
  const out = local.map(e => {
    const fresh = bySeq.get(e.seq);
    if (!fresh) return e;
    const next = { ...e, ...fresh };
    if (isTalkMessage(e)) for (const key of ['digest', 'act', 'flagged_at', 'flaggable']) if (fresh[key] === undefined) delete next[key];
    if (Object.keys(next).length === Object.keys(e).length && Object.keys(next).every(key => same(next[key], e[key]))) return e;
    changed = true;
    return next;
  });
  return changed ? out : local;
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

/** 届いた list_work の結果 work を当てる。 */
export function applyWork(state, work) {
  return { work, workError: null, laterOver: settleLater(state.laterOver, work) };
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

/** list_work（work）の直近の閉じた PR。閉じた時刻の新しい順（同じ時刻なら番号の大きい順）。開き直した PR（open な PR にもあるもの）は外す。 */
export function closedPulls(work) {
  const open = new Set(arr(work && work.pulls).map(pr => pr.number));
  return arr(work && work.closed_pulls)
    .filter(pr => !!pr && Number.isSafeInteger(pr.number) && (pr.state === 'merged' || pr.state === 'closed') && Number.isFinite(pr.closed_at) && !open.has(pr.number))
    .sort((a, b) => b.closed_at - a.closed_at || b.number - a.number);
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
