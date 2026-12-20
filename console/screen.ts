// 画面の大きさを測る。幅の形の決め方は layout.ts。
// 大きな画面（画面の長い辺が 1200px 以上。html の den-large）ではコンソールを縮めて描くので、縮めたあとの大きさで測る。
import { useSyncExternalStore } from "react";
import { type Layout, type Widths, LARGE_SCREEN, breakpoints, layoutOf } from "./layout.ts";

/** 大きな画面なら html に den-large を付ける。開いたときに 1 回だけ決め、ウィンドウの大きさを変えても、端末を回しても付け外ししない（ページの head の script も先に付ける）。 */
export function markLargeScreen(): void {
  if (Math.max(screen.width, screen.height) >= LARGE_SCREEN) document.documentElement.classList.add("den-large");
}

/** :root の CSS の変数から、幅を測る値を読む。読めなければ既定の値。 */
function readWidths(): Widths {
  const css = getComputedStyle(document.documentElement);
  const px = (name: string, d: number) => parseFloat(css.getPropertyValue(name)) || d;
  return { two: px("--two-w", 800), gutter: px("--gutter", 16), drawer: px("--drawer-w", 340), slim: px("--rail-slim-w", 80), phone: px("--phone-w", 360), railBody: px("--rail-body-w", 760) };
}

/** 幅が w px（縮める前の大きさ）以上の画面。大きな画面では、縮めたあとの大きさで測る（w × --large-zoom 以上）。CSS の @media と同じ分け方。 */
function minWidthQuery(w: number): MediaQueryList {
  const root = document.documentElement;
  if (!root.classList.contains("den-large")) return matchMedia(`(min-width: ${w}px)`);
  const large = parseFloat(getComputedStyle(root).getPropertyValue("--large-zoom")) || 0.875;
  return matchMedia(`(min-width: ${w * large}px)`);
}

let queries: MediaQueryList[] | null = null;
let snapshot: Layout | null = null;
/** 境目ごとの MediaQueryList。初めて使うときに作る（den-large を付け、CSS を読んだ後）。 */
const mqs = () => (queries ??= breakpoints(readWidths()).map(minWidthQuery));

function current(): Layout {
  const next = layoutOf(mqs().map((q) => q.matches));
  if (!snapshot || snapshot.wide !== next.wide || snapshot.docked !== next.docked || snapshot.dockable !== next.dockable || snapshot.cols !== next.cols) snapshot = next;
  return snapshot;
}

function subscribe(onChange: () => void): () => void {
  for (const q of mqs()) q.addEventListener("change", onChange);
  return () => {
    for (const q of mqs()) q.removeEventListener("change", onChange);
  };
}

/** 今の幅の形。幅の境目を越えるたびに描き直させる。 */
export function useLayout(): Layout {
  return useSyncExternalStore(subscribe, current);
}
