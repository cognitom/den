/**
 * 人格のメニューの「モデル」で選べるモデル（サブメニューの並び）。key は den のモデルの別名（set_model の model）、label は画面の名前。
 * 指定なし（「既定」）は含めない。den の MODELS（src/state/store.ts）と同じ一覧で、テストで確かめる。
 */
export const MODEL_CHOICES = [
  { key: 'fable', label: 'Fable' },
  { key: 'opus', label: 'Opus' },
  { key: 'sonnet', label: 'Sonnet' },
  { key: 'haiku', label: 'Haiku' },
];

/**
 * プロファイルの既定のモデル（settings.json の model）の画面の名前。別名（opus）も名前（claude-opus-5-5 など）も、系統の名前（Opus）にする。
 * どの系統にも当たらなければ、書いてあるまま。なければ null。
 */
export function profileModelName(model) {
  if (!model) return null;
  const lower = model.toLowerCase();
  return MODEL_CHOICES.find(m => lower.includes(m.key))?.label ?? model;
}
