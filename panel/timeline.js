// コンソールのホームのタイムラインの組み立て（#624）。描画（home.js）から分けた、DOM を使わない関数。
// タイムラインは、全リポジトリの人格の記録（list_timeline）と質問のカード（list_questions）を、人格ごとの段、吹き出し、記録の行にして、新しいものを上に並べる。
import { arr } from './apply.js';
import { ownPairs } from './pair.js';
import { daysAgo } from './zoom.js';

/** 段を出す間隔。前の項目からこれ以上あいたら段を出す。 */
const SEP_GAP = 60 * 60e3;

/**
 * 返事をぶら下げる間隔。同じ二人のメッセージが、前のメッセージからこれ以内に続けば、返事として最初の吹き出しの下にぶら下げる。
 * 返事のぶら下げのルールはこの値だけを使う（1 か所の値にする）。
 */
export const THREAD_GAP = 30 * 60e3;

const isTalk = e => e.kind === 'talk';

/**
 * ホームに届いた記録のうち、メッセージの記録（本文を持つ全体の talk）を、話した側の人格の記録の形にする。ほかの記録はそのまま。
 * 送り主が den の人格なら、送り主を persona、宛先を peer（den の外なら peer_name に名前）にした送った形（direction が sent）。
 * 送り主が den の外なら、宛先を persona、送り主の名前を peer_name にした受けた形（direction が received）。階層（scope）は外す（リポジトリと全体の記録の段にしない）。
 */
export function homeEvent(e) {
  if (!e || e.kind !== 'talk' || e.scope !== 'den') return e;
  const { scope: _, ...rest } = e;
  if (e.from_persona) return { ...rest, persona: e.from_persona, direction: 'sent', peer: e.to_persona ?? null, peer_name: e.to_name ?? null };
  return { ...rest, persona: e.to_persona ?? null, direction: 'received', peer: null, peer_name: e.from_name ?? null };
}
/**
 * メッセージ本体の記録（homeEvent で読み替えた全体の talk）か。送り主か宛先の den の人格（from_persona・to_persona）を持つ。
 * 要約（digest）はメッセージ本体の記録にだけ付く。人格の talk の記録（本文のない送信、届かず・断られたの通知）は持たない。
 */
export const isMessageBody = e => !!e && e.kind === 'talk' && (typeof e.from_persona === 'string' || typeof e.to_persona === 'string');
/** リポジトリと全体の記録（人格を持たない。#698）。 */
export const isShared = e => !!e && (e.scope === 'repo' || e.scope === 'den');
/** 人格の鍵。den の人格なら id、den の外の相手なら名前。 */
const partyOf = (id, name) => (id ? `p:${id}` : `n:${name ?? ''}`);
/** リポジトリと全体の記録の段の鍵。リポジトリごと、全体は 1 つ。 */
const sharedOf = e => `s:${e.scope === 'repo' ? e.repo ?? '' : ''}`;
/** メッセージの二人（記録の人格と相手）。 */
const partiesOf = e => [partyOf(e.persona), partyOf(e.peer, e.peer_name)];
const pairOf = e => partiesOf(e).sort().join('|');
/** 連絡係の名前（src/liaison.ts の LIAISON_NAME と同じ）。 */
export const LIAISON_NAME = '🦜 連絡係';
/**
 * 連絡係から届いたメッセージ（homeEvent の受けた形。送り主が den の人格でなく、名前が連絡係）か（#1103）。
 * 連絡係のお知らせは受け手の記録の 1 行にし、吹き出しにも、返事のぶら下げの起点や返事にもしない。
 */
export const isLiaison = e => isTalk(e) && e.direction === 'received' && (e.from_persona ?? null) === null && e.peer_name === LIAISON_NAME;
/** 吹き出しにする talk（連絡係から届いたものは除く）。 */
const isBubble = e => isTalk(e) && !isLiaison(e);
/** den の外から届いた talk（homeEvent の受けた形。連絡係から届いたものは受け手の記録にするので除く）。 */
const isInbound = e => isBubble(e) && e.direction === 'received';
/** 段の人の鍵。den の外から届いた talk は送り主（相手）、リポジトリと全体の記録はその階層、ほかは記録の人格。 */
const speakerOf = e => (isInbound(e) ? partyOf(e.peer, e.peer_name) : isShared(e) ? sharedOf(e) : partyOf(e.persona));

/** 時刻 t を含む、時計の 10 分刻み（14:00、14:10…）の始まり。 */
function slotOf(t) {
  const d = new Date(t);
  return t - (d.getMinutes() % 10) * 60e3 - d.getSeconds() * 1e3 - d.getMilliseconds();
}
/**
 * 新しいものが上の並びで、時刻 at の項目のすぐ上に入れる点線（common.js の lineItem で描く）。above はその上の項目の時刻（なければ null）。同じ 10 分刻みなら null。
 * 上下の 2 つの時刻だけで決めるので、新しい項目が上に届いても、すでにある点線は変わらない。鍵は刻みのものなので、1 つの並びに重ならない。
 * day は、上の項目と日が違うか（上がなければ true）。
 */
export function lineAbove(above, at) {
  const slot = slotOf(at);
  if (above !== null && slotOf(above) === slot) return null;
  return { kind: 'line', key: `g${slot}`, at, day: above === null || new Date(above).toDateString() !== new Date(at).toDateString() };
}
/** 新しい順の並び（項目は at を持つ）に点線を入れる。1 つ目の上にも入れる。 */
export function withLines(items) {
  const out = [];
  let above = null;
  for (const x of items) {
    const line = lineAbove(above, x.at);
    if (line) out.push(line);
    out.push(x);
    above = x.at;
  }
  return out;
}

/**
 * 記録（新しい順でも古い順でもよい。メッセージの記録は homeEvent で読み替えたもの）を、タイムラインの項目の並び（新しいものが上）にする。項目は:
 * - { kind: 'line', key, at, day }: 点線と時刻（lines のときだけ。lineAbove）。一番上には、その項目が今日（now の日）のものでないときだけ入れる。点線の下は、人が同じでも段を置き直す。返事をぶら下げた塊は、置いた時刻（最後の返事）で 1 つに数え、間に入れない
 * - { kind: 'sep', key, persona, from, shared, at }: 人格の段。段の人が変わったとき、前の項目から gap 以上あいたときに置く。at は段の中の一番新しい項目の時刻。key は段の中の一番古い項目のもの（上に続けて届いても変わらない）。
 *   den の外から届いた talk は送り主の段にし、from にその talk を置く（persona は null）。
 *   リポジトリと全体の記録（scope が repo・den）は、リポジトリごと・全体の段にし、shared にその記録を置く（persona は null）。ほかは persona が記録の人格で、from と shared は null
 * - { kind: 'ev', key, e }: 記録の行。連絡係から届いたメッセージ（isLiaison）も、受け手の人格の段の記録の行にする
 * - { kind: 'msg', key, e, to }: メッセージの吹き出し。to は送り先の行を出すか（返事をぶら下げた最初の吹き出しは出さない）
 * - { kind: 'th', key, root, items }: 最初の吹き出し（root）の下にぶら下げた返事。直前の msg の続き。items は古い順の { kind: 'msg' | 'ev', e }
 * - { kind: 'q', key, q }: 人格の質問のカード（questions。questions.js の questionItem で描く）。聞いた時刻（asked_at）の位置に、質問した人格の段に置く
 * 返事のぶら下げ: 同じ二人のメッセージが続き（間にどちらもほかの相手と話していない）、前のメッセージから threadGap 以内なら、
 * 返事として最初の吹き出しにぶら下げる。最初の吹き出しと最後の返事の間の、二人の記録も中に入れる。ぶら下げた返事のある塊は、最後の項目の時刻に置き、
 * 最初の吹き出しの段に入れる。段の中は新しい順。
 * 人格の操作と組になる見回りの記録（pair.js の ownPairs）は、渡された events の中で組になれば除く（絞り込みで人格の操作を隠したら見回りを出す。apply.js の buildStream と同じ）。
 * @param {any[]} events
 * @param {{ gap?: number, threadGap?: number, questions?: any[], lines?: boolean, now?: number }} [opts]
 * @returns {any[]}
 */
export function buildTimeline(events, { gap = SEP_GAP, threadGap = THREAD_GAP, questions = [], lines = false, now = Date.now() } = {}) {
  const pairs = ownPairs(arr(events));
  const asc = arr(events).filter(e => !pairs.has(e.seq)).sort((a, b) => a.at - b.at || a.seq - b.seq);
  /** 塊（{ at, seq, e, replies? }）。replies はぶら下げた返事。段は塊の頭の記録（e）の段の人で切る。 */
  const units = [];
  const plain = e => units.push({ at: e.at, seq: e.seq, e });
  /** 二人の鍵 → 開いている塊（ほかの相手と話すか、間があくまで返事を受ける）。1 つの塊を二人の両方の鍵で持つ。 */
  const open = new Map();
  const close = t => {
    if (t.closed) return;
    t.closed = true;
    for (const p of t.parties) if (open.get(p) === t) open.delete(p);
    // 返事が来なかった間の記録は、塊に入れずに戻す
    for (const e of t.pending) plain(e);
    t.pending = [];
  };
  for (const e of asc) {
    // 連絡係から届いたメッセージは、受け手の記録としてほかの記録と同じに扱う
    if (isBubble(e)) {
      const parties = partiesOf(e);
      const key = pairOf(e);
      const held = open.get(parties[0]);
      const same = !!held && held.key === key && e.at - held.lastAt <= threadGap;
      // 二人のどちらかが、ほかの相手と話していた塊は閉じる
      for (const p of parties) {
        const t = open.get(p);
        if (t && !(same && t === held)) close(t);
      }
      if (same) {
        held.unit.replies.push(...held.pending.map(x => ({ kind: 'ev', e: x })), { kind: 'msg', e });
        held.pending = [];
        held.lastAt = e.at;
        held.unit.at = e.at;
        held.unit.seq = e.seq;
        continue;
      }
      const unit = { at: e.at, seq: e.seq, e, replies: [] };
      units.push(unit);
      const t = { key, parties, lastAt: e.at, unit, pending: [], closed: false };
      for (const p of parties) open.set(p, t);
      continue;
    }
    // リポジトリと全体の記録は、返事の塊に入れない
    const t = isShared(e) ? null : open.get(partyOf(e.persona));
    if (t && e.at - t.lastAt <= threadGap) t.pending.push(e);
    else {
      if (t) close(t);
      plain(e);
    }
  }
  for (const t of new Set(open.values())) close(t);
  // 質問のカードは、聞いた時刻の位置に置く（返事のぶら下げには加わらない）。同じ時刻なら記録の後（上）、バッジどうしは番号の順
  for (const q of arr(questions)) units.push({ at: q.asked_at, seq: Infinity, order: Number(q.id.slice(2)), q });
  units.sort((a, b) => b.at - a.at || (a.seq === b.seq ? (b.order ?? 0) - (a.order ?? 0) : b.seq > a.seq ? 1 : -1));
  const unitSpeaker = u => (u.q ? partyOf(u.q.persona) : speakerOf(u.e));
  const out = [];
  let prev = null, sep = null;
  for (const u of units) {
    const line = lines && (prev || daysAgo(u.at, now) !== 0) ? lineAbove(prev ? prev.at : null, u.at) : null;
    if (line) out.push(line);
    if (!prev || line || unitSpeaker(prev) !== unitSpeaker(u) || prev.at - u.at >= gap) {
      if (u.q) sep = { kind: 'sep', key: '', persona: u.q.persona, from: null, at: u.at };
      else {
        const from = isInbound(u.e) ? u.e : null;
        const shared = isShared(u.e) ? u.e : null;
        sep = { kind: 'sep', key: '', persona: from || shared ? null : u.e.persona, from, shared, at: u.at };
      }
      out.push(sep);
    }
    // 段の鍵は、段の一番古い塊のもの（新しい項目が段の上に続けて届いても、段の見出しの行を作り直さない。#679）
    sep.key = u.q ? `s${u.q.id}` : `s${u.e.seq}`;
    if (u.q) out.push({ kind: 'q', key: `q${u.q.id.slice(2)}`, q: u.q });
    else if (!isBubble(u.e)) out.push({ kind: 'ev', key: `e${u.e.seq}`, e: u.e });
    else {
      const replies = u.replies ?? [];
      out.push({ kind: 'msg', key: `m${u.e.seq}`, e: u.e, to: !replies.length });
      if (replies.length) out.push({ kind: 'th', key: `t${u.e.seq}`, root: u.e, items: replies });
    }
    prev = u;
  }
  return out;
}

/** 文の中の URL（src/links.ts の TEXT_URL と同じ形）。番号は URL を除いた残りで探す（`#issuecomment-…` などを取らない）。 */
const TEXT_URL = /https?:\/\/[\x21-\x7e]+/g;
/** 文の中の `#<番号>` と `<owner>/<repo>#<番号>`（src/links.ts の TEXT_NUMBER と同じ形。`&#1`・`a/#1`・`##1` は取らない）。 */
const TEXT_NUMBER = /(?<![&/#])(?:(?<![\w./-])([A-Za-z0-9][\w.-]*\/[\w.-]+))?#([1-9]\d*)\b/g;
/** 番号の前の「PR 」「PR」。これがあれば PR の番号とみなし、リンクの字に含める。 */
const PR_BEFORE = /(?:^|[^\w])(PR ?)$/;

/**
 * 文を、ただの字と番号（`{ text, repo, number, pr }`）の並びに分ける（#662）。repo は書かれた `owner/repo`、なければ null（記録の人格のリポジトリ）。
 * 検出するルールは den が記録を issue に結ぶもの（src/links.ts の textRefs）と同じ。「PR #622」は PR とし、「PR 」もリンクの字に含める。
 * @param {string} text
 * @returns {Array<string | { text: string, repo: string | null, number: number, pr: boolean }>}
 */
export function refParts(text) {
  const s = typeof text === 'string' ? text : String(text ?? '');
  const out = [];
  let rest = 0; // まだ出していない字の始まり
  const push = (from, to) => { if (to > from) out.push(s.slice(from, to)); };
  // URL を除いた区間ごとに番号を探す
  const spans = [];
  let from = 0;
  for (const m of s.matchAll(TEXT_URL)) {
    spans.push([from, m.index]);
    from = m.index + m[0].length;
  }
  spans.push([from, s.length]);
  for (const [a, b] of spans) {
    const part = s.slice(a, b);
    for (const m of part.matchAll(TEXT_NUMBER)) {
      let start = a + m.index;
      const pr = !m[1] && PR_BEFORE.exec(s.slice(Math.max(a, rest), start));
      if (pr) start -= pr[1].length;
      push(rest, start);
      const end = a + m.index + m[0].length;
      out.push({ text: s.slice(start, end), repo: m[1] ?? null, number: Number(m[2]), pr: !!pr });
      rest = end;
    }
  }
  push(rest, s.length);
  return out;
}

/** issue・PR の URL（src/links.ts の ITEM_URL と同じ形）。`{ repo, number, pr }`、そうでなければ null。 */
export function urlRef(url) {
  const m = /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/(pull|issues)\/([1-9]\d*)(?!\d)/i.exec(typeof url === 'string' ? url : '');
  return m ? { repo: m[1], number: Number(m[3]), pr: m[2].toLowerCase() === 'pull' } : null;
}
