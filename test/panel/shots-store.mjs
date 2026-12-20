// 保存とバックアップの画面の撮影（shots-panel2-settings.mjs）と見本の書き出し（shots-mock.mjs）が使う、設定のツールの代用品（fakeCanon）と場面のデータ。
// den のコンソールのツール（get_backup・connect_backup・set_backup_sync）は、ページの中の代用品の den（fake-den.mjs）の前に、ここの代用品が答える。
// データは、見本（デザインキャンバスの「保存とバックアップの画面」の Store1〜7）の様子ごとの設定（CANONS）と、撮る大きさ（STORE_SIZES）。

/**
 * ブラウザの中で動く、設定のツールの代用品。fake-den.mjs の __installDen を包み、設定のツールだけをここで答える（ほかは場面の代用品へ）。
 * 設定の様子は window.__canon（get_backup の形。時刻は window.__canonAt で今からのずれ）。window.__canonFail があれば connect_backup をその失敗で断る。
 * window.__canonHold を立てている間は connect_backup のレスポンスを止め、window.__canonRelease() で返す。呼んだものは window.__canonCalls に残す。
 */
export function fakeCanon() {
  const TOOLS = ["get_backup", "connect_backup", "set_backup_sync"];
  window.__canonCalls = [];
  window.__canonHold = false;
  let held = null;
  window.__canonRelease = () => {
    window.__canonHold = false;
    const go = held;
    held = null;
    if (go) go();
  };
  const pushed = () => ({ state: "pushed", pushed_at: Date.now(), error: null, retry_at: null });
  async function answer(tool, input) {
    const c = window.__canon;
    if (tool === "get_backup") {
      // window.__canonSlow（ミリ秒）があれば、読み直しを遅らせる（読み直すまでの間の形を確かめる）
      if (window.__canonSlow) await new Promise((resolve) => setTimeout(resolve, window.__canonSlow));
      // window.__canonReadFail があれば、読めない（den に届かない）
      if (window.__canonReadFail) throw { code: "unreachable", message: "den に届きません" };
      return structuredClone(c);
    }
    if (tool === "connect_backup") {
      if (window.__canonHold) await new Promise((resolve) => { held = resolve; });
      if (window.__canonFail) throw structuredClone(window.__canonFail);
      c.remote = { name: "origin", url: `https://github.com/${input.repo}.git`, repo: input.repo };
      c.visibility = "private";
      c.push = c.sync ? pushed() : { state: "no_commits", pushed_at: null, error: null, retry_at: null };
      return { remote: c.remote, created: true, visibility: "private", replaced: false, sync: c.sync, pushed: c.sync, push_error: null };
    }
    // set_backup_sync
    const changed = c.sync !== input.sync;
    c.sync = input.sync;
    if (c.remote && input.sync) c.push = pushed();
    else if (c.remote && c.push && c.push.state !== "pushed") c.push = { ...c.push, state: "paused", error: null, retry_at: null };
    return { sync: c.sync, changed, connected: !!c.remote, pushed: !!c.remote && input.sync, push_error: null };
  }
  const install = window.__installDen;
  window.__installDen = (den) => install({
    ...den,
    call(tool, input, signal) {
      if (!TOOLS.includes(tool)) return den.call(tool, input, signal);
      window.__canonCalls.push({ tool, input });
      return answer(tool, input);
    },
  });
}

const MIN = 60_000, H = 60 * MIN, D = 24 * H;
const REMOTE = { name: "origin", url: "https://github.com/cognitom/den-config.git", repo: "cognitom/den-config" };
const BASE = { dir: "~/.config/den", account: "cognitom" };
/** 見本の様子ごとの設定。時刻（pushed_at・retry_at）は撮るときの今からのずれ。 */
export const CANONS = {
  on: { ...BASE, remote: REMOTE, sync: true, visibility: "private", push: { state: "pushed", pushed_at: -3 * MIN, error: null, retry_at: null } },
  paused: { ...BASE, remote: REMOTE, sync: false, visibility: "private", push: { state: "paused", pushed_at: -3 * D, error: null, retry_at: null } },
  off: { ...BASE, remote: null, sync: true, visibility: null, push: null },
  // 送り直すのは 59 分 30 秒後（切り上げて「1 時間後」）
  pending: { ...BASE, remote: REMOTE, sync: true, visibility: "private", push: { state: "pending", pushed_at: -2 * H, error: "push: could not read from remote repository", retry_at: 60 * MIN - 30_000 } },
  // GitHub でないつなぎ先（repo が null）。止めている
  gitlab: { ...BASE, remote: { name: "origin", url: "git@gitlab.com:me/cfg.git", repo: null }, sync: false, visibility: null, push: { state: "paused", pushed_at: -5 * MIN, error: null, retry_at: null } },
  public: { ...BASE, remote: REMOTE, sync: true, visibility: "public", push: { state: "pushed", pushed_at: -3 * MIN, error: null, retry_at: null } },
};

/** 撮る大きさ。360 は 1 列、1440 は大きな画面（0.875 倍、ドロワーを並べる）。 */
export const STORE_SIZES = [
  { width: 360, height: 800, options: { deviceScaleFactor: 2 } },
  { width: 1440, height: 960, options: { screen: { width: 1440, height: 960 }, deviceScaleFactor: 2, hasTouch: false } },
];
