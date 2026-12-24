// メッセージの要約に付ける分類（act・doer）の値と、画面に出すラベル。値とラベルの対応はここだけに持つ。
// den（src/state/messages.ts）もここから値の一覧を作り、要約を作らせるモデルに見せる文にラベルを使う。

/** act（送った側がしていること）の値とラベル。 */
export const ACT_LABELS = { request: '依頼', report: '報告', question: '質問', reply: '返事', notice: '通知', consult: '相談' };
/** doer（メッセージの中の作業をする人。self は送った側）の値とラベル。 */
export const DOER_LABELS = { self: '自分', peer: '相手', both: '両方', none: 'なし' };

/** act の値のラベル。一覧にない値なら空の文字列。 */
export const actLabel = act => (Object.hasOwn(ACT_LABELS, act) ? ACT_LABELS[act] : '');
/** doer の値のラベル。一覧にない値なら空の文字列。 */
export const doerLabel = doer => (Object.hasOwn(DOER_LABELS, doer) ? DOER_LABELS[doer] : '');
