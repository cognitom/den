// フォーカスの枠（#1435）。コンソールの押す所には、キーで移っても、メニューやダイアログを閉じて戻っても、フォーカスの枠（outline）を出さない。
// :focus-visible はブラウザが決めるので、本物のブラウザで確かめる。

/** フォーカスしている要素に枠が出ていれば、その要素（id か名前）と枠の形を返す。出ていなければ null。文字を打つ欄は枠を残すので見ない。 */
export const ringOn = (page) => page.evaluate(() => {
  const el = document.activeElement;
  if (!el || el === document.body || el.matches("textarea, input:not([type=checkbox], [type=radio]), [contenteditable]")) return null;
  const s = getComputedStyle(el);
  if (s.outlineStyle === "none" || parseFloat(s.outlineWidth) === 0) return null;
  return `${el.id || el.getAttribute("aria-label") || el.tagName}（${s.outlineStyle} ${s.outlineWidth}）`;
});
