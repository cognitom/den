// 自分の操作と、見回りで見つけた同じ変化（pr の記録）の組。詳細のタイムライン（zoom.js）、コンソールのログの流れ（apply.js の buildStream）、ホームのタイムライン（timeline.js の buildTimeline）と issue の列（home-model.ts・work.ts）が同じルールで 1 行にまとめる。

/** 自分の操作と、同じ url の見回りの記録を同じものとみなす時刻の差。 */
export const PAIR_MS = 10 * 60e3;

/** 組にする見出しの結び。自分の操作（github）と、見回りの記録（pr）。 */
const PAIRS = [
  { own: 'をマージ', seen: 'がマージされた' },
  { own: 'を閉じた', seen: 'が閉じられた' },
];

const urlOf = e => (typeof e.url === 'string' && e.url ? e.url.toLowerCase() : null);
const tail = (e, key) => (typeof e.text === 'string' ? PAIRS.findIndex(p => e.text.endsWith(p[key])) : -1);

/**
 * 見回りの記録の seq から、組にする自分の操作の seq への表。events の並びは問わない（どちらが先に記録されていても組にする）。
 * 自分の操作は github で、見出しが「をマージ」「を閉じた」で終わり、failed が 1 でないもの。見回りの記録は pr で、見出しが「がマージされた」「が閉じられた」で終わるもの。
 * 結びの組が合い、url が同じ（大文字と小文字を区別しない）で、時刻の差が PAIR_MS 以内なら組にする。
 * 候補が複数あれば（閉じて開き直して閉じたなど）、時刻の差が一番小さいもの（同じなら seq の小さいもの）を取る。
 */
export function ownPairs(events) {
  const own = [];
  for (const e of events) {
    if (e.kind !== 'github' || e.failed === 1 || !urlOf(e)) continue;
    const i = tail(e, 'own');
    if (i >= 0) own.push({ e, i });
  }
  const pairs = new Map();
  if (own.length === 0) return pairs;
  for (const e of events) {
    if (e.kind !== 'pr' || !urlOf(e)) continue;
    const i = tail(e, 'seen');
    if (i < 0) continue;
    let hit = null, best = Infinity;
    for (const x of own) {
      if (x.i !== i || urlOf(x.e) !== urlOf(e)) continue;
      const d = Math.abs(x.e.at - e.at);
      if (d > PAIR_MS) continue;
      if (d < best || (d === best && x.e.seq < hit.seq)) { hit = x.e; best = d; }
    }
    if (hit) pairs.set(e.seq, hit.seq);
  }
  return pairs;
}
