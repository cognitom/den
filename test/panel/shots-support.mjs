// サポートの開き方の撮影（shots-panel2-support.mjs）が使う、サポートの代用品（fakeSupport）と場面のデータ。
// サポートの状態と turn_on は、ページの中の代用品の den（fake-den.mjs）の前に、ここの代用品が決める。新しいタブで開くリンクは開かずに数える。
// データは、場面のサポートの session_url（URL）、オフ（OFF）と一度も動いていない（NEW）のサポートの値、撮る大きさ（SIZES）。

/**
 * ブラウザの中で動く、サポートの代用品。fake-den.mjs の __installDen を包む。
 * window.__sup（サポートに当てる値）を一覧に当て、turn_on は window.__turnOn が "hold" なら返さず（オンにしている間）、"fail" なら断る。
 * target="_blank" のリンクは開かずに window.__links に残す。サポートの turn_on の数は window.__turnOns、人格の一覧を読んだ数は window.__listReads に数える。
 */
export function fakeSupport() {
  // session_url を待つ長さを短くする（時間切れの「1 分待っても…」を撮る）
  window.DEN_SUPPORT_WAIT = 1500;
  window.__sup = null;
  window.__turnOn = "hold";
  window.__links = [];
  window.__turnOns = 0;
  window.__listReads = 0;
  window.addEventListener("click", (e) => {
    const a = e.target.closest?.('a[target="_blank"]');
    if (!a) return;
    e.preventDefault();
    window.__links.push(a.href);
  }, true);
  // 止めている turn_on。window.__turnOnFlush() で断って片付ける（コンソールは呼んでいる間は呼び直さないので、次の場面の前に終わらせる）
  const held = [];
  window.__turnOnFlush = () => { for (const reject of held.splice(0)) reject({ code: "tool_error", message: "片付け（試し）" }); };
  const patch = (list) => (window.__sup && list && Array.isArray(list.personas) ? { ...list, personas: list.personas.map((p) => (p.id === "_support" ? { ...p, ...window.__sup } : p)) } : list);
  const install = window.__installDen;
  window.__installDen = (den) => install({
    ...den,
    read: (tool, input) => (tool === "list_personas" ? patch(den.read(tool, input)) : den.read(tool, input)),
    call(tool, input, signal) {
      if (tool === "list_personas") window.__listReads += 1;
      if (tool === "turn_on" && input.id === "_support") {
        window.__turnOns += 1;
        if (window.__turnOn === "fail") return Promise.reject({ code: "tool_error", message: "オンにできません（試し）" });
        return new Promise((resolve, reject) => { held.push(reject); });
      }
      return den.call(tool, input, signal);
    },
  });
}

/** 場面のサポートの session_url（scenes.mjs の persona の既定）。 */
export const URL = "https://claude.ai/code/example";
/** オフ（session_url は残っている）と、まだ一度も動いていない（session_url がない）。 */
export const OFF = { state: "offline" };
export const NEW = { state: "offline", session_url: null };

/** 撮る大きさ。360 は 1 列、1440 は大きな画面（0.875 倍、ドロワーを並べる）。 */
export const SIZES = [
  { width: 360, height: 800, options: { deviceScaleFactor: 2 } },
  { width: 1440, height: 960, options: { screen: { width: 1440, height: 960 }, deviceScaleFactor: 2, hasTouch: false } },
];
