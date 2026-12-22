// 通知の画面と「通知の設定」の撮影（shots-panel2-inbox.mjs）が使う、ブラウザの通知の部品と den の通知のツールの代用品（fakePush）。
// ブラウザの通知の部品（Notification・service worker・PushManager）を代用品に替え、den のツール（get_push・set_push・remove_push）には、
// ページの中の代用品の den（fake-den.mjs）の前に、ここの代用品が答える。呼んだものは window.__pushCalls に残す。

/**
 * ブラウザの中で動く、通知の部品と den のツールの代用品。preset は開く前の様子。
 * granted なら通知を許可済みで、den の鍵で購読済み（den はその購読を知らない）。noSub なら許可済みでも、ブラウザに購読がない（消えた）。
 * remembered はコンソールが覚えておいた種類（localStorage の den-push-kinds）。known なら、den は開く前からある購読を remembered の種類で知っている。
 */
export function fakePush(preset = {}) {
  const TOOLS = ["get_push", "set_push", "remove_push"];
  // 65 バイトの鍵の形の base64url（中身は使わない）
  const KEY = `B${"A".repeat(86)}`;
  const ENDPOINT = "https://push.example.test/sub/1";
  window.__pushCalls = [];
  window.__permAsked = 0;
  // den の側の購読（endpoint → kinds）
  const saved = new Map();
  // ブラウザの側の購読
  window.__unsubscribed = [];
  const made = (key, endpoint = ENDPOINT) => ({
    endpoint,
    options: { applicationServerKey: (key instanceof Uint8Array ? key : new Uint8Array(key)).slice().buffer },
    toJSON() { return { endpoint, expirationTime: null, keys: { p256dh: "BXXXX", auth: "AAAA" } }; },
    async unsubscribe() { window.__unsubscribed.push(endpoint); sub = null; return true; },
  });
  const keyBytes = () => Uint8Array.from(atob(KEY.replace(/-/g, "+").replace(/_/g, "/") + "="), (c) => c.charCodeAt(0));
  // 開く前からある購読は、送り先が失効させたもの（den は知らない）。known なら den が知っている購読で、den には remembered の種類を残してある
  const OLD = preset.known ? "https://push.example.test/sub/known" : "https://push.example.test/sub/expired";
  let sub = preset.granted && !preset.noSub ? made(keyBytes(), OLD) : null;
  if (preset.known) saved.set(OLD, preset.remembered ?? []);
  window.__browserSub = () => sub && sub.endpoint;
  let permission = preset.granted ? "granted" : "default";
  if (preset.remembered) localStorage.setItem("den-push-kinds", JSON.stringify(preset.remembered));
  class FakeNotification {
    static get permission() { return permission; }
    static async requestPermission() {
      window.__permAsked++;
      permission = "granted";
      return permission;
    }
  }
  Object.defineProperty(window, "Notification", { value: FakeNotification, configurable: true, writable: true });
  if (!("PushManager" in window)) Object.defineProperty(window, "PushManager", { value: function PushManager() {}, configurable: true });
  const pushManager = {
    async getSubscription() { return sub; },
    async subscribe(options) {
      sub = made(options.applicationServerKey);
      return sub;
    },
  };
  // このブラウザに出ている通知（preset.notifications の { tag, timestamp }）。閉じたものの tag は window.__closed に残す
  window.__closed = [];
  const shown = (preset.notifications ?? []).map((n) => ({ ...n, close() { window.__closed.push(n.tag); shown.splice(shown.indexOf(this), 1); } }));
  const registration = { pushManager, getNotifications: async () => [...shown] };
  const listeners = [];
  const container = {
    register: async () => registration,
    getRegistration: async () => registration,
    ready: Promise.resolve(registration),
    addEventListener: (type, fn) => { if (type === "message") listeners.push(fn); },
    removeEventListener: (type, fn) => { if (type === "message" && listeners.includes(fn)) listeners.splice(listeners.indexOf(fn), 1); },
  };
  Object.defineProperty(navigator, "serviceWorker", { value: container, configurable: true });
  /** service worker がページに送る知らせ（通知を押した）。 */
  window.__swMessage = (data) => { for (const fn of listeners) fn({ data }); };
  async function answer(tool, input) {
    if (tool === "get_push") return { public_key: KEY, kinds: input.endpoint && saved.has(input.endpoint) ? saved.get(input.endpoint) : null };
    if (tool === "set_push") {
      const kinds = ["question", "approval", "notice", "account"].filter((k) => input.kinds.includes(k));
      saved.set(input.subscription.endpoint, kinds);
      return { kinds };
    }
    if (tool === "remove_push") return { removed: saved.delete(input.endpoint) };
    throw { code: "tool_error", message: `${tool} は使わない` };
  }
  const install = window.__installDen;
  window.__installDen = (den) => install({
    ...den,
    call(tool, input, signal) {
      if (!TOOLS.includes(tool)) return den.call(tool, input, signal);
      window.__pushCalls.push({ tool, input: structuredClone(input) });
      return answer(tool, input);
    },
  });
}
