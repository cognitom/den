// マージ権の形と、何をマージできるかの判定。den 本体（merge-desk.ts など）と CLI（client.ts）の両方から読み込むので、ほかのモジュールに頼らない。

/** `none` は許さない、`issues` は `issues` のどれかを閉じる PR と、`issues` に番号のある信頼するアカウントの PR だけ、`all` は人格のリポジトリの PR なら何でも。 */
export type MergeMode = "none" | "issues" | "all";
/** マージ権の内容。`issues` は `mode` が `issues` のときだけ内容を持つ。小さい順。 */
export type MergeSetting = { mode: MergeMode; issues: number[] };
/**
 * 人格のマージ権。`rev` はリビジョン。変えていない人格は den を起動した時刻（ミリ秒）で、変えるたびに、前に振ったリビジョンより大きく、変えた時刻より小さくない値にする。
 * 起動し直しても前より大きくなるので、コンソールは今持っている `rev` 以上の値だけを当てればよい。
 */
export type MergeRight = MergeSetting & { rev: number };

/**
 * `issues` のマージ権で、マージできる issue があるか。指定が空の `issues` は `none` と同じで、何もマージさせない。
 * フックの判定と見回り（閉じた issue を外す）の両方で使う。
 */
export function hasIssueRight(right: MergeSetting): boolean {
  return right.mode === "issues" && right.issues.length > 0;
}

/** 同じマージ権か。`mode` と `issues` を比べ、リビジョンは見ない。`issues` は小さい順に揃っているものとする。 */
export function sameMerge(a: MergeSetting, b: MergeSetting): boolean {
  return a.mode === b.mode && a.issues.length === b.issues.length && a.issues.every((n, i) => n === b.issues[i]);
}

/** 何かマージできるか。`all` か、指定のある `issues`。指定が空の `issues` は `none` と同じ。 */
export function hasMergeRight(right: MergeSetting): boolean {
  return right.mode === "all" || hasIssueRight(right);
}
