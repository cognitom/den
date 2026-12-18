// 通知の画面の歯車から開く「通知の設定」のシート（panel/view-notify.js。#1083）を撮って確かめる。shots.mjs から呼ぶ。
// 見本（デザインキャンバスの「通知（Web Push）」の Wp1〜Wp3）の様子を撮る。画像は notify-<幅>-<場面>.png（暗い画面は notify-dark-<幅>-<場面>.png）。
//   444px（1 列）: off（シート。「ブラウザ通知を有効にする」がオフで、種類の行は薄く押せない）・on（オンにした後。質問と承認がオン）
//   883px（折りたたみ端末を開いた幅）と 1440px（大きな画面。ドロワーを並べる）: dialog（真ん中のダイアログ。右下に「閉じる」）
//   どの幅も: list（シートを開く前の通知の画面）
// 444px では、den が知らない購読のまま開いたときに、覚えておいた種類で登録し直すかと、答え済み・取り下げの質問の通知を閉じるかも確かめる（撮らない）。
// ブラウザの通知の部品（Notification・service worker・PushManager）は、ここの代用品（fakePush）に替える。den のツール（get_push・set_push・remove_push）は、
// ページの中の代用品の den（fake-den.mjs）の前に、ここの代用品が答える。呼んだものは window.__pushCalls に残す。

/**
 * ブラウザの中で動く、通知の部品と den のツールの代用品。preset は開く前の様子。
 * granted なら通知を許可済みで、den の鍵で購読済み（den はその購読を知らない）。noSub なら許可済みでも、ブラウザに購読がない（消えた）。
 * remembered はコンソールが覚えておいた種類（localStorage）。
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
  // 開く前からある購読は、送り先が失効させたもの（den は知らない）
  let sub = preset.granted && !preset.noSub ? made(keyBytes(), "https://push.example.test/sub/expired") : null;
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
  };
  Object.defineProperty(navigator, "serviceWorker", { value: container, configurable: true });
  /** service worker がページに送る知らせ（通知を押した）。 */
  window.__swMessage = (data) => { for (const fn of listeners) fn({ data }); };
  async function answer(tool, input) {
    if (tool === "get_push") return { public_key: KEY, kinds: input.endpoint && saved.has(input.endpoint) ? saved.get(input.endpoint) : null };
    if (tool === "set_push") {
      const kinds = ["question", "approval", "notice"].filter((k) => input.kinds.includes(k));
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

/** 撮る幅。444 は見本と同じ（1 列）、883 は折りたたみ端末を開いた幅（ペインを並べ、ドロワーは重ねる）、1440 は大きな画面（0.875 倍、ドロワーを並べる）。 */
const SIZES = [
  { width: 444, height: 858, options: { deviceScaleFactor: 2 } },
  { width: 883, height: 727, options: { screen: { width: 883, height: 852 }, deviceScaleFactor: 2, hasTouch: true } },
  { width: 1440, height: 960, options: { screen: { width: 1440, height: 960 }, deviceScaleFactor: 2, hasTouch: false } },
];
/** 撮る幅の一覧（shots.mjs が幅ごとに分けて同時に撮る）。 */
export const NOTIFY_WIDTHS = SIZES.map((s) => s.width);

/**
 * 「通知の設定」のシートを撮って確かめる。scene は通知の画面の場面（scenes.mjs の inboxScenes の 1 つ。明暗はその colorScheme）、addStub は場面の代用品の den を入れる関数。
 * width の幅だけを撮る。違う点を出し、1 つでもあれば false を返す。
 */
export async function notifyShots({ browser, scene, pageOf, addStub, out, width: only }) {
  let ok = true;
  for (const size of SIZES.filter((s) => only === undefined || s.width === only)) {
    const { width, height } = size;
    const dialog = width !== 444;
    const context = await browser.newContext({ viewport: { width, height }, colorScheme: scene.colorScheme ?? "light", ...size.options });
    const page = await context.newPage();
    const errors = [];
    const wrong = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await addStub(page, { scope: scene.scope, payloads: structuredClone(scene.payloads) }, () => page.addInitScript(fakePush));
    // 1440px は、通知を押して開いたアドレス（/?inbox の印）で開く
    await page.goto(width === 1440 ? new URL("/?inbox", pageOf(scene)).href : pageOf(scene), { waitUntil: "load" });
    await page.waitForSelector("#drawer .nvitem", { state: "attached" });
    await page.evaluate(() => document.fonts.ready);
    const shoot = async (what) => {
      await page.mouse.move(0, 0);
      await page.screenshot({ path: `${out}/notify${scene.colorScheme ? `-${scene.colorScheme}` : ""}-${width}-${what}.png`, animations: "disabled" });
    };
    const check = async (label, fn) => {
      try {
        await fn();
      } catch (error) {
        wrong.push(`${label}: ${error.message.split("\n")[0]}`);
      }
    };
    /** シートの今の様子。 */
    const look = () => page.evaluate(() => {
      const sheet = document.getElementById("notifySheet");
      if (!sheet) return null;
      const sw = (el) => ({ checked: el.getAttribute("aria-checked"), disabled: el.disabled });
      return {
        dialog: sheet.classList.contains("rdlg"),
        title: document.getElementById("notifyTitle")?.textContent,
        rows: [...sheet.querySelectorAll(".nfrow")].map((r) => ({ label: r.querySelector(".nfl").textContent, icon: !!r.querySelector(".nfic svg"), faded: r.classList.contains("nfoff"), ...sw(r.querySelector(".sswitch")) })),
        close: !!document.getElementById("notifyClose"),
        // 説明の文とほかのボタンは置かない（「閉じる」はダイアログだけ）
        extra: sheet.querySelectorAll("p, a, .btn:not(#notifyClose)").length,
      };
    });
    const calls = () => page.evaluate(() => window.__pushCalls.map((c) => [c.tool, c.input]));

    // 通知の画面を開く。444px と 883px は、通知を押したときに service worker が送る知らせで開く
    if (width !== 1440) await page.evaluate(() => window.__swMessage({ den: "inbox" }));
    await check("通知の画面が開かない", () => page.waitForSelector("#inbox #ibStream > li.q", { timeout: 5000 }));
    if (width === 1440) {
      const url = await page.evaluate(() => location.search);
      if (url !== "?view=inbox") wrong.push(`アドレスの印を通知の画面のアドレスに替えない: ${url}`);
    }
    // バーの右端に歯車
    const gear = await page.evaluate(() => {
      const head = document.getElementById("inboxHead")?.getBoundingClientRect();
      const b = document.getElementById("notifyBtn")?.getBoundingClientRect();
      return head && b ? { right: head.right - b.right, label: document.getElementById("notifyBtn").getAttribute("aria-label") } : null;
    });
    if (!gear || gear.right > 24 || gear.label !== "通知の設定") wrong.push(`バーの右端に歯車がない: ${JSON.stringify(gear)}`);
    // シートを開く前の通知の画面
    await page.waitForTimeout(300);
    await shoot("list");

    await page.click("#notifyBtn");
    await check("シートが開かない", () => page.waitForSelector("#notifySheet", { timeout: 3000 }));
    await page.waitForFunction(() => !document.querySelector("#nfMain[aria-busy]"), null, { timeout: 3000 }).catch(() => wrong.push("通知の様子を読み終えない"));
    await page.waitForTimeout(300);
    const off = await look();
    const want = ["ブラウザ通知を有効にする", "質問", "承認", "連絡"];
    if (JSON.stringify(off?.rows.map((r) => r.label)) !== JSON.stringify(want)) wrong.push(`行が違う: ${JSON.stringify(off?.rows)}`);
    if (off && (off.rows[0].checked !== "false" || off.rows[0].disabled || off.rows[0].icon)) wrong.push(`オフの一番上の行が違う: ${JSON.stringify(off.rows[0])}`);
    if (off && off.rows.slice(1).some((r) => r.checked !== "false" || !r.disabled || !r.faded || !r.icon)) wrong.push(`オフのときの種類の行が違う: ${JSON.stringify(off.rows)}`);
    if (off && (off.title !== "通知の設定" || off.extra)) wrong.push(`見出しか、ほかの部品が違う: ${JSON.stringify(off)}`);
    if (off && off.dialog !== dialog) wrong.push(`ダイアログかシートかが違う: ${off.dialog}`);
    if (off && off.close !== dialog) wrong.push(`「閉じる」の有無が違う: ${off.close}`);
    // 開いたら、このブラウザの購読がないので den には尋ねない
    if ((await calls()).length) wrong.push(`購読がないのに den を呼んだ: ${JSON.stringify(await calls())}`);
    await shoot(dialog ? "dialog" : "off");

    if (dialog) {
      // 「閉じる」で閉じ、フォーカスを歯車に戻す
      await page.click("#notifyClose");
      await check("「閉じる」で閉じない", () => page.waitForSelector("#notifySheet", { state: "detached", timeout: 3000 }));
      const focus = await page.evaluate(() => document.activeElement?.id);
      if (focus !== "notifyBtn") wrong.push(`閉じた後のフォーカスが違う: ${focus}`);
    } else {
      // オンにする。ブラウザの許可を求め、購読を den に登録する（初めは質問と承認）
      await page.click("#nfMain");
      await check("オンにならない", () => page.waitForSelector('#nfMain[aria-checked="true"]:not([disabled])', { timeout: 3000 }));
      await page.waitForTimeout(300);
      const on = await look();
      const checked = on?.rows.map((r) => r.checked).join();
      if (checked !== "true,true,true,false" || on.rows.some((r) => r.disabled || r.faded)) wrong.push(`オンにした後の行が違う: ${JSON.stringify(on?.rows)}`);
      if ((await page.evaluate(() => window.__permAsked)) !== 1) wrong.push("ブラウザの許可を求めない");
      const set1 = (await calls()).filter(([t]) => t === "set_push");
      if (set1.length !== 1 || JSON.stringify(set1[0][1].kinds) !== JSON.stringify(["question", "approval"]) || set1[0][1].subscription.endpoint !== "https://push.example.test/sub/1") wrong.push(`登録の呼び方が違う: ${JSON.stringify(set1)}`);
      await shoot("on");
      // 連絡をオンにすると、3 つとも残す
      await page.click("#nfKind-notice");
      await check("連絡がオンにならない", () => page.waitForSelector('#nfKind-notice[aria-checked="true"]:not([disabled])', { timeout: 3000 }));
      const set2 = (await calls()).filter(([t]) => t === "set_push").at(-1);
      if (JSON.stringify(set2?.[1].kinds) !== JSON.stringify(["question", "approval", "notice"])) wrong.push(`種類の残し方が違う: ${JSON.stringify(set2)}`);
      // 閉じて開き直すと、den に残した種類で出す
      await page.keyboard.press("Escape");
      await check("Esc で閉じない", () => page.waitForSelector("#notifySheet", { state: "detached", timeout: 3000 }));
      await page.click("#notifyBtn");
      await check("開き直しで種類を読まない", () => page.waitForSelector('#nfKind-notice[aria-checked="true"]:not([disabled])', { timeout: 3000 }));
      // オフにすると購読を外し、種類の行は薄く押せない
      await page.click("#nfMain");
      await check("オフにならない", () => page.waitForSelector('#nfMain[aria-checked="false"]:not([disabled])', { timeout: 3000 }));
      const after = await look();
      if (after?.rows.slice(1).some((r) => r.checked !== "false" || !r.disabled || !r.faded)) wrong.push(`オフにした後の種類の行が違う: ${JSON.stringify(after?.rows)}`);
      if (!(await calls()).some(([t, i]) => t === "remove_push" && i.endpoint === "https://push.example.test/sub/1")) wrong.push("オフにしても購読を外さない");
    }

    const bad = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    if (bad > 0) wrong.push(`横スクロール ${bad}px`);
    const pass = errors.length === 0 && wrong.length === 0;
    if (!pass) ok = false;
    console.log(`${pass ? "ok  " : "FAIL"} notify ${width}px${wrong.length ? ` ${wrong.join("; ")}` : ""}${errors.length ? ` エラー: ${errors.join("; ")}` : ""}`);
    await context.close();
  }
  // 見た目によらない確かめは、明るい場面でだけする
  if (!scene.colorScheme && (only === undefined || only === 444)) {
    ok = (await resubscribeCheck({ browser, scene, pageOf, addStub })) && ok;
    ok = (await sweepCheck({ browser, scene, pageOf, addStub })) && ok;
  }
  return ok;
}

/**
 * コンソールを開いたら、答え済み・取り下げの質問の通知を閉じるか（撮らない）。通知の画面の場面は #q33〜#q35 が答えを待ち、#q31 は答え済み、#q32 は取り下げ。
 * 答えを待つ質問の通知と、質問でない通知と、通知の画面を読み始めた後に出た通知（まだ並びにない新しい質問かもしれない #q36）は残す。
 */
async function sweepCheck({ browser, scene, pageOf, addStub }) {
  const wrong = [];
  const errors = [];
  const context = await browser.newContext({ viewport: { width: 444, height: 858 }, colorScheme: "light" });
  const page = await context.newPage();
  page.on("pageerror", (error) => errors.push(error.message));
  const notifications = [
    { tag: "#q31", timestamp: 1 },
    { tag: "#q32" },
    { tag: "#q33", timestamp: 1 },
    { tag: "#q35" },
    { tag: "other", timestamp: 1 },
    { tag: "#q36", timestamp: 8.64e15 },
  ];
  await addStub(page, { scope: scene.scope, payloads: structuredClone(scene.payloads) }, () => page.addInitScript(fakePush, { granted: true, notifications }));
  await page.goto(pageOf(scene), { waitUntil: "load" });
  await page.waitForSelector("#drawer .nvitem", { state: "attached" });
  await page.waitForFunction(() => window.__closed.length >= 2, null, { timeout: 3000 }).catch(() => {});
  await page.waitForTimeout(300);
  const closed = (await page.evaluate(() => window.__closed)).sort();
  if (JSON.stringify(closed) !== JSON.stringify(["#q31", "#q32"])) wrong.push(`閉じた通知が違う（#q31・#q32 だけを閉じる）: ${JSON.stringify(closed)}`);
  await context.close();
  const pass = errors.length === 0 && wrong.length === 0;
  console.log(`${pass ? "ok  " : "FAIL"} notify 開いたときに答え済み・取り下げの通知を閉じる${wrong.length ? ` ${wrong.join("; ")}` : ""}${errors.length ? ` エラー: ${errors.join("; ")}` : ""}`);
  return pass;
}

/**
 * 通知を許可していて種類を覚えているのに、ブラウザに購読がないか、den がその購読を知らないまま開いたとき（撮らない）。
 * 今の購読があれば外して購読し直し、新しい購読を覚えておいた種類で登録する。覚えがないか、許可がなければ何もしない。
 */
async function resubscribeCheck({ browser, scene, pageOf, addStub }) {
  const wrong = [];
  const errors = [];
  const CASES = [
    { label: "den が知らない購読", preset: { granted: true, remembered: ["question", "notice"] }, unsubscribed: ["https://push.example.test/sub/expired"] },
    { label: "ブラウザの購読なし", preset: { granted: true, noSub: true, remembered: ["approval"] }, unsubscribed: [] },
    { label: "覚えなし", preset: { granted: true, remembered: null } },
    { label: "許可なし", preset: { remembered: ["question"] } },
  ];
  for (const { label, preset, unsubscribed } of CASES) {
    const context = await browser.newContext({ viewport: { width: 444, height: 858 }, colorScheme: "light" });
    const page = await context.newPage();
    page.on("pageerror", (error) => errors.push(error.message));
    await addStub(page, { scope: scene.scope, payloads: structuredClone(scene.payloads) }, () => page.addInitScript(fakePush, preset));
    await page.goto(pageOf(scene), { waitUntil: "load" });
    await page.waitForSelector("#drawer .nvitem", { state: "attached" });
    const sets = () => page.evaluate(() => window.__pushCalls.filter((c) => c.tool === "set_push").map((c) => c.input));
    if (unsubscribed) {
      await page.waitForFunction(() => window.__pushCalls.some((c) => c.tool === "set_push"), null, { timeout: 3000 }).catch(() => wrong.push(`${label}: 覚えておいた種類で登録し直さない`));
      const set = await sets();
      if (set.length !== 1 || JSON.stringify(set[0].kinds) !== JSON.stringify(preset.remembered) || set[0].subscription.endpoint !== "https://push.example.test/sub/1") wrong.push(`${label}: 登録し直し方が違う: ${JSON.stringify(set)}`);
      // 失効した購読は外して購読し直し、そのまま登録しない。購読がなければ den の今の鍵で購読する
      const subs = await page.evaluate(() => ({ unsubscribed: window.__unsubscribed, now: window.__browserSub() }));
      if (JSON.stringify(subs) !== JSON.stringify({ unsubscribed, now: "https://push.example.test/sub/1" })) wrong.push(`${label}: 購読し直さない: ${JSON.stringify(subs)}`);
    } else {
      await page.waitForTimeout(500);
      if ((await sets()).length) wrong.push(`${label}: 登録した: ${JSON.stringify(await sets())}`);
      if ((await page.evaluate(() => window.__unsubscribed)).length) wrong.push(`${label}: 購読を外した`);
      if (await page.evaluate(() => window.__browserSub()) !== (preset.granted ? "https://push.example.test/sub/expired" : null)) wrong.push(`${label}: 購読を替えた`);
    }
    await context.close();
  }
  const pass = errors.length === 0 && wrong.length === 0;
  console.log(`${pass ? "ok  " : "FAIL"} notify 開いたときの登録し直し${wrong.length ? ` ${wrong.join("; ")}` : ""}${errors.length ? ` エラー: ${errors.join("; ")}` : ""}`);
  return pass;
}
