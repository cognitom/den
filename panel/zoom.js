// 詳細のタイムライン（ログの行や吹き出しを押すと開くシート）の並べ方。どれも DOM に触れない純粋な関数。
import { arr, isEvent, isTalkFact, isTalkMessage, tailStatus, talkStatuses } from './apply.js';
import { ownPairs } from './pair.js';

/** 手元に持つ記録の数。超えたら、読み足したのと反対の端から外す。 */
export const ZOOM_KEEP = 300;
/** 開いたときに読む件数（押した項目を含めて前と、後ろのそれぞれ）。 */
export const ZOOM_OPEN = 5;
/**
 * 詳細を開くときに読む get_persona の引数（events_only と id は呼ぶ側が足す）。
 * den がコンソールのページに埋め込む答え（src/initial.ts）も、ここから引数を作る（コンソールが同じ引数で呼んだら、埋め込んだ答えを使う）。
 */
export const zoomQueries = {
  /** 中心の記録（seq）の前（その記録を含む）と後。 */
  around: seq => [{ before: seq + 1, limit: ZOOM_OPEN }, { after: seq, oldest_first: true, limit: ZOOM_OPEN }],
  /** 一番新しい記録を 1 件（何も押していない詳細の中心を決める）。 */
  latest: () => ({ limit: 1 }),
};

/**
 * アドレスの詳細の中心（クエリの at の値。記録の seq）。読めない値は null。
 * コンソール（address.js）と、コンソールのページに詳細を埋め込む den（src/site.ts）が同じ読み方をする。
 * @param {string | null} raw
 */
export function readAt(raw) {
  return raw !== null && /^\d+$/.test(raw) && Number.isSafeInteger(Number(raw)) ? Number(raw) : null;
}

const DAY = 24 * 60 * 60e3;

/**
 * 後から届く通知（届かなかった・断られた）。送った向きの talk で、tool_use_id がなく、見出しの結びが届かず・断られたのもの。
 * 項目にしない（指すメッセージがあれば、その届き方として出す）。
 */
export const isNotice = e => e.kind === 'talk' && e.direction === 'sent' && !e.message && !e.tool_use_id && tailStatus(e.text) !== null;

/** 届いた記録を手元の分に足す。seq ごとに 1 つにし、seq の順（古いものが先）に並べる。 */
export function mergeZoom(local, got) {
  const bySeq = new Map(arr(local).map(e => [e.seq, e]));
  for (const e of arr(got)) if (isEvent(e)) bySeq.set(e.seq, e);
  return [...bySeq.values()].sort((a, b) => a.seq - b.seq);
}

/**
 * 手元の記録を ZOOM_KEEP 件までにする。side は読み足した側（'old' は古い側、'new' は新しい側）で、反対の端から外す。
 * 外した側にまだ続きがあるかを返す（外したら true）。
 */
export function trimZoom(events, side, keep = ZOOM_KEEP) {
  if (events.length <= keep) return { events, cut: false };
  return { events: side === 'old' ? events.slice(0, keep) : events.slice(-keep), cut: true };
}

/**
 * タイムラインに出す記録と、外した pr の付け替え先。sorted は seq の順（den が知った順）に並べた記録で、その並びのまま返す。
 * メッセージを指す事実の記録と、指すメッセージのない後から届く通知は除く。
 * 自分の操作（「PR #n をマージ」「PR #n を閉じた」）と組になる見回りの記録（「PR #n がマージされた」「PR #n が閉じられた」。pair.js の ownPairs）は、
 * pr を除き、pairs に pr の seq から自分の操作の seq を引けるようにする。
 */
function zoomPlan(sorted) {
  const list = sorted.filter(e => !isNotice(e) && !isTalkFact(e));
  const pairs = ownPairs(list);
  return { list: list.filter(e => !pairs.has(e.seq)), pairs };
}

/** 使える記録を seq の順（den が知った順）に並べる。 */
export const bySeq = events => arr(events).filter(isEvent).sort((a, b) => a.seq - b.seq);

const dayKey = t => new Date(t).setHours(0, 0, 0, 0);

/** 今日から数えて何日前の日か（今日は 0、昨日は 1）。ログの流れの段の時刻（panel.js の stamp）と共通。 */
export const daysAgo = (t, now = Date.now()) => Math.round((dayKey(now) - dayKey(t)) / DAY);

/** 時刻（「9:52」）。ログの流れの段の時刻と共通。 */
export const clockOf = t => {
  const d = new Date(t);
  return `${d.getHours()}:${String(d.getMinutes()).padStart(2, '0')}`;
};

/** 日付の区切りの文。今日は「今日」、昨日は「昨日」、今年は「11 月 8 日」、それより前は年も付ける。 */
export function dayLabel(t, now = Date.now()) {
  const days = daysAgo(t, now);
  if (days === 0) return '今日';
  if (days === 1) return '昨日';
  const d = new Date(t);
  const md = `${d.getMonth() + 1} 月 ${d.getDate()} 日`;
  return d.getFullYear() === new Date(now).getFullYear() ? md : `${d.getFullYear()} 年 ${md}`;
}

/**
 * タイムラインの並び（items）と、外した pr の付け替え先（pairs。zoomPlan）、事実の記録で決めたメッセージの届き方（notices。apply.js の talkStatuses）。
 * items の項目は { kind: 'ev', key, e, line }、{ kind: 'day', key, label }、{ kind: 'branch', key, branch }。
 * 記録は seq の順（den が知った順）に並べる。一番上の項目の前にその日付の区切りを、それまでに出た日付のうち一番新しいものより先の日付へ進んだ所に
 * 日付の区切りを挟む（後から取り込んだ前の日の記録では戻さない）。ブランチ（branch のフィールド）が前の記録と変わったところにブランチのバーを挟む。
 * ブランチを持たない会話（メッセージの記録）は飛ばして比べ、変わる前に会話が続いていれば、バーは最初の会話の前（前の記録との境）に置く。
 * line は項目の上に区切りの線を引くか（区切りやバーのすぐ下は引かない）。
 */
export function zoomBuild(events, now = Date.now()) {
  const sorted = bySeq(events);
  const { list, pairs } = zoomPlan(sorted);
  /** @type {{ kind: string, key: string, e?: any, line?: boolean, label?: string, branch?: string }[]} */
  const out = [];
  let lastDay = null, lastBranch = null;
  // ブランチを持たない会話（メッセージの記録）が続いている所の、最初の会話の項目の位置。バーはその前（前の記録との境）に置く
  let talkRun = null;
  for (const e of list) {
    let line = out.length > 0;
    const day = dayKey(e.at);
    if (lastDay === null || day > lastDay) {
      out.push({ kind: 'day', key: `d${e.seq}`, label: dayLabel(e.at, now) });
      line = false;
      lastDay = day;
    }
    const hasBranch = typeof e.branch === 'string' && e.branch;
    if (hasBranch) {
      if (lastBranch !== null && e.branch !== lastBranch) {
        const band = { kind: 'branch', key: `b${e.seq}`, branch: e.branch };
        if (talkRun === null) {
          out.push(band);
          line = false;
        } else {
          out.splice(talkRun, 0, band);
          out[talkRun + 1] = { ...out[talkRun + 1], line: false };
        }
      }
      lastBranch = e.branch;
    }
    if (!hasBranch && isTalkMessage(e)) {
      if (talkRun === null) talkRun = out.length;
    } else {
      talkRun = null;
    }
    out.push({ kind: 'ev', key: `e${e.seq}`, e, line });
  }
  return { items: out, pairs, notices: talkStatuses(sorted) };
}

/**
 * 押した項目の seq。タイムラインに出ていればそれ、自分の操作と組にして外した pr なら自分の操作。
 * 手元にない（読み足しで外した）ときは null（マークを付けない）。
 */
export function zoomTarget(build, center) {
  const has = seq => build.items.some(it => it.kind === 'ev' && it.e.seq === seq);
  if (has(center)) return center;
  const pair = build.pairs.get(center);
  return pair !== undefined && has(pair) ? pair : null;
}


/** ブランチのバーの文。`HEAD` は detached HEAD。 */
export const branchLabel = b => `${b === 'HEAD' ? 'detached HEAD' : b} に切り替え`;

/** web の見出しから文の結びを外す。開いたページは URL だけ、検索は鉤括弧の語だけ。失敗のマーク（「（失敗）」）は、ほかの行と同じく後ろに残す。 */
export function webTitle(text) {
  return text.replace(/ を開いた((?:（失敗）)?)$/, '$1').replace(/(」)を検索((?:（失敗）)?)$/, '$1$2');
}

/**
 * 送った会話の届き方。メッセージの記録はタイムラインの事実の記録で決めた届き方（noticed）、事実の記録は見出しの結び。分からなければ null。
 * @param {string | null} [noticed]
 */
export function talkStatus(e, noticed = null) {
  return noticed ?? tailStatus(e.text);
}
