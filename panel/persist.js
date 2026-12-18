// コンソールが保存する好みと保存先のキーの表（store.js の Persisted）。
import { AXES, TAGS, scopeRepo } from './common.js';

/** true か false だけを読む。 */
const loadFlag = t => t === 'true' ? true : t === 'false' ? false : undefined;

/** 保存する好みと保存先のキーの表。読むのは起動のときと表示するリポジトリを差し替えたとき、書くのは set で値が変わったときだけ（store.js）。 */
export const PERSIST = [
  // 記録の絞り込みは、リポジトリごとに別に覚える。ホームは 1 つ
  { field: 'feedTags', key: () => (scopeRepo ? `den-feed-tags5:repo:${scopeRepo}` : 'den-feed-tags5:'), load: loadFeedTags, save: v => JSON.stringify(v) },
  // 最後に見た軸（イシューかメンバー）と、リポジトリの一覧を固定しているか。リポジトリによらず 1 つ
  { field: 'repoAxis', key: 'den-axis', load: t => AXES.includes(t) ? t : undefined, save: v => v },
  { field: 'repoPin', key: 'den-repos-pinned', load: loadFlag, save: v => String(v) },
  // 記録の詳細を、列として固定しているか（view-record.js）。軸にもリポジトリにもよらず 1 つ
  { field: 'recordPin', key: 'den-record-pinned', load: loadFlag, save: v => String(v) },
];

/** 選んだタグ（TAGS の順）。 */
function loadFeedTags(text) {
  const saved = JSON.parse(text);
  return Array.isArray(saved) ? TAGS.filter(t => saved.includes(t)) : undefined;
}
