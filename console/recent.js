// 人格のメニューの「近日の記録」（前のセッションへのリンク）の項目を作る。DOM に触れないので bun test で確かめる。
import { daysAgo } from './zoom.js';

/** http と https のリンクだけを通す。ほかは null。 */
const httpUrl = u => typeof u === 'string' && /^https?:\/\//i.test(u) ? u : null;

/** サブメニューに並べる前のセッションの数の上限。 */
export const RECENT_SHOWN = 6;

const pad = n => String(n).padStart(2, '0');

/** 項目の日付。今日・昨日・一昨日、それより前は「2026/11/15」。 */
function dayName(t, now) {
  const days = daysAgo(t, now);
  if (days === 0) return '今日';
  if (days === 1) return '昨日';
  if (days === 2) return '一昨日';
  const d = new Date(t);
  return `${d.getFullYear()}/${pad(d.getMonth() + 1)}/${pad(d.getDate())}`;
}

/**
 * get_persona の sessions（新しい順の {session_id, url, started_at, ended_at}）から、サブメニューの項目を作る。
 * 名前はセッションの始まり（started_at。null なら ended_at）の日付。どちらも null の記録は出さない。並べる項目のうち同じ日が 2 つ以上あれば、その日の分だけ時刻（「09:10」）を付ける。
 * url は http・https のときだけ持ち、ほかは null（押せない項目にする）。並びは den の順のまま、RECENT_SHOWN 件まで。
 * @returns {{ key: string, name: string, url: string | null }[]}
 */
export function recentItems(sessions, now = Date.now()) {
  const rows = (Array.isArray(sessions) ? sessions : [])
    .filter(s => s && typeof s === 'object')
    .map(s => ({ s, t: Number.isFinite(s.started_at) ? s.started_at : Number.isFinite(s.ended_at) ? s.ended_at : null }))
    .filter(r => r.t !== null)
    .slice(0, RECENT_SHOWN)
    .map(r => ({ ...r, day: dayName(r.t, now) }));
  const count = new Map();
  for (const r of rows) count.set(r.day, (count.get(r.day) ?? 0) + 1);
  return rows.map(({ s, t, day }, i) => {
    const d = new Date(t);
    const name = count.get(day) > 1 ? `${day} ${pad(d.getHours())}:${pad(d.getMinutes())}` : day;
    return { key: `${typeof s.session_id === 'string' ? s.session_id : ''}:${i}`, name, url: httpUrl(s.url) };
  });
}
