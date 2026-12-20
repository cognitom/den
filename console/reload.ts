// バージョンの確かめと読み直し。読み直すと、ページは den の今の JS と CSS を読む。
// den に埋め込んだコンソールの内容のバージョン（daemon.build.console）と、このコンソールのバージョン（window.DEN_BUILD.console）が違えば、ページを読み直して新しい JS にする。
// 同じバージョンのための読み直しは 1 回だけにし、sessionStorage に覚える。sessionStorage を使えなければ読み直さない。
// 打っている途中は、打ち終えるまで待つ（typing。打つ所ができたら、その画面が渡す）。ブラウザーの手立ては page.ts が渡す。
import type { Build } from "./den.ts";

const RELOAD_KEY = "den-reload-console";

const versionOf = (b: Build | undefined | null): string | null => (b && typeof b.console === "string" && b.console ? b.console : null);

/** 覚える所（sessionStorage）。 */
export type Memo = { getItem(key: string): string | null; setItem(key: string, value: string): void };

/** 読み直しの手立て。撮影と bun test では差し替える。 */
export type ReloadEnv = { reload: () => void; storage: () => Memo | null; typing: () => boolean; setInterval: (fn: () => void, ms: number) => unknown; clearInterval: (id: unknown) => void };

/** 読み直しを受け持つもの。checkBuild は届いた人格の一覧の daemon.build と、このコンソールのバージョン client を比べ、reloadNow はバージョンを問わずすぐ読み直す（バージョンの表のアイコン）。 */
export function createReload(env: ReloadEnv) {
  let queued = false;

  /** このバージョンのための読み直しが初めてなら覚えて true。sessionStorage を使えなければ false（読み直さない）。 */
  function firstReloadFor(version: string): boolean {
    try {
      const s = env.storage();
      if (!s || s.getItem(RELOAD_KEY) === version) return false;
      s.setItem(RELOAD_KEY, version);
      return true;
    } catch {
      return false;
    }
  }

  /** version のための読み直し。このバージョンのために初めてなら、打ち終えるのを待って読み直す。 */
  function reloadFor(version: string): void {
    if (queued || !firstReloadFor(version)) return;
    queued = true;
    if (!env.typing()) return env.reload();
    const timer = env.setInterval(() => {
      if (env.typing()) return;
      env.clearInterval(timer);
      env.reload();
    }, 1000);
  }

  /** den のバージョン server とこのコンソールのバージョン client を比べ、違えば読み直す。どちらかを読めないときは比べない。 */
  function checkBuild(server: Build | undefined | null, client: Build | null): void {
    const s = versionOf(server), c = versionOf(client);
    if (!s || !c || s === c) return;
    reloadFor(s);
  }

  return { checkBuild, reloadNow: () => env.reload() };
}
