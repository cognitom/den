// 本文の列の数と、レールとリポジトリの一覧（左のドロワー）の置き方を、ウィンドウの幅で決める。値は CSS の :root（tokens.css）から読む（screen.ts）。
// - 2 列は、本文の幅が --two-w から。それより狭い幅は 1 列。
// - 3 列は、1 列の内容がスマホの幅を保てる本文の幅（（スマホの幅 + 左右の余白）× 3）から。レールを並べているときは、一覧も並べた分を足した幅から。
// - レールだけを並べる幅（レールは --rail-slim-w）+ --rail-body-w から、いつもレールを並べる（docked）。
// - 一覧も並べられるのは、ドロワーを除いた本文が 2 列の幅を保てる幅（ドロワーの幅 + --two-w）から（dockable）。並べられる幅では、人がピンで固定している間だけ並べる。

/** 大きな画面の、画面の長い辺の下限（CSS の px）。src/web/site-page.ts の LARGE_SCREEN と同じ数（bun test で確かめる）。 */
export const LARGE_SCREEN = 1200;

/** 幅の形。wide は列を並べる幅、docked はレールを並べる幅、dockable は一覧も並べられる幅、cols は本文の列の数。 */
export type Layout = { wide: boolean; docked: boolean; dockable: boolean; cols: 1 | 2 | 3 };

/** 幅を測る値。単位は CSS の px（縮める前の大きさ）。 */
export type Widths = { two: number; gutter: number; drawer: number; slim: number; phone: number; railBody: number };

/** 幅の形を決める境目（CSS の px）。並びは wide・docked・dockable・3 列・レールを並べたときの 3 列。 */
export function breakpoints(w: Widths): [number, number, number, number, number] {
  const one = w.phone + w.gutter * 2;
  return [w.two, w.slim + w.railBody, w.drawer + w.two, one * 3, one * 3 + w.drawer];
}

/** 境目のそれぞれを越えているかから、幅の形を決める。 */
export function layoutOf([wide, docked, dockable, three, threeDocked]: boolean[]): Layout {
  return { wide: !!wide, docked: !!docked, dockable: !!dockable, cols: !wide ? 1 : (docked ? threeDocked : three) ? 3 : 2 };
}
