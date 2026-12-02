// コンソールが保存する好みと保存先のキーの表（store.js の Persisted）。
import { loadEvents, keptEvents } from './apply.js';
import { FILTERS, TAGS, VIEWS, pairOf, scopeRepo, scopedTo } from './common.js';

/** イシューのタブの、たためる見出しの初めの形（true がたたむ）。「要検討」は開き、「外から」と「イシューなし PR」はたたむ。 */
export const WORK_FOLDS = Object.freeze({ later: false, ext: true, loose: true });

/** 保存したたたみ方。見出しごとに true か false だけを読み、ほかは初めの形にする。 */
function loadWorkFolds(text) {
  const saved = JSON.parse(text);
  if (!saved || typeof saved !== 'object') return undefined;
  return Object.fromEntries(Object.entries(WORK_FOLDS).map(([k, v]) => [k, typeof saved[k] === 'boolean' ? saved[k] : v]));
}

/**
 * 保存する好みと保存先のキーの表。読むのは起動のときと表示する人格を差し替えたとき、書くのは set で値が変わったときだけ（store.js）。
 * 記録のタグは人格ごとに覚える（キーは表示中の人格で決める）。選んだタブは人格によらず 1 つ（den-tab）。
 */
export const PERSIST = [
  { field: 'filter', key: 'den-filter', load: t => (FILTERS.some(x => x.key === t) ? t : undefined), save: v => v },
  { field: 'groupFilter', key: 'den-group', load: t => t ?? undefined, save: v => v },
  { field: 'feedTags', key: () => `den-feed-tags5:${scopedTo || ''}`, load: loadFeedTags, save: v => JSON.stringify(v) },
  // 選んだ組（log か issues）。詳細とイシューの詳細は、その組に読む
  { field: 'tab', key: 'den-tab', load: t => VIEWS.includes(t) ? pairOf(t) : undefined, save: v => v },
  // 左のドロワーを、並べられる幅で出しているか（☰ でたたむ・出す）。人格によらず 1 つ
  { field: 'dock', key: 'den-dock', load: t => t === 'true' ? true : t === 'false' ? false : undefined, save: v => String(v) },
  // イシューの一覧の上の作業中の枠を折りたたんでいるか。人格によらず 1 つ
  { field: 'mineFolded', key: 'den-working-folded', load: t => t === 'true' ? true : t === 'false' ? false : undefined, save: v => String(v) },
  // イシューのタブの「要検討」「外から」「イシューなし PR」の見出しをたたんでいるか。リポジトリごと（キーは表示中の人格のリポジトリで決める）
  { field: 'workFolds', key: () => `den-work-folds:${scopeRepo || ''}`, load: loadWorkFolds, save: v => JSON.stringify(v) },
  // 手元の記録。人格ごとに新しい順に 500 件まで残す。さかのぼって読んだ古い分は残さない（apply.js の「記録」）
  // ホーム（表示する人格がいない）には記録がないので、読み書きしない（ホームで開いてから人格へ移ったときも、その人格の分を読み書きする）
  { field: 'events', key: () => `den-events2:${scopedTo}`, load: text => (scopedTo ? loadEvents(text) : undefined), save: v => (scopedTo ? keptEvents(v) : undefined) },
];

/** 選んだタグ（TAGS の順）。 */
function loadFeedTags(text) {
  const saved = JSON.parse(text);
  return Array.isArray(saved) ? TAGS.filter(t => saved.includes(t)) : undefined;
}
