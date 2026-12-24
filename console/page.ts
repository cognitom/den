// このページのバージョンと読み直し。決め方は reload.ts。
import type { Build } from "./den.ts";
import { createReload } from "./reload.ts";

declare global {
  interface Window {
    /** このコンソールのバージョン。den がまとめた JS の先頭で入れる（src/web/panel.ts）。 */
    DEN_BUILD?: Build;
  }
}

/** このコンソールのバージョン（window.DEN_BUILD）。まとめた JS に入っていなければ null。 */
export const clientBuild = (): Build | null => window.DEN_BUILD ?? null;

/** ページの読み直し。 */
export const reload = createReload({
  reload: () => location.reload(),
  storage: () => {
    try {
      return sessionStorage;
    } catch {
      return null;
    }
  },
  typing: () => false,
  setInterval: (fn, ms) => setInterval(fn, ms),
  clearInterval: (id) => clearInterval(id as number),
});
