// コンソールのページを配るサーバー（web-page.mjs の serveWeb）を止めたり立て直したりして確かめる場面。jobs.mjs から呼ぶ。
//   web-offline: つながらないとき。コンソールを開いて service worker が付いたら den を止め、読み直すと「つながりません」のページを出す（web-offline-<明暗>-360）。
//     502 のときと、接続を受けたまま答えないとき（上限の後）も「つながりません」。den を立て直して「読み直す」を押すか、アプリに戻るとコンソールに戻る。
//     service worker はコンソールのページを毎回 den から取り、キャッシュしない
//   halt-open: 開いたままのコンソール。den が止まった状態で起動し直したら（つなぎ直した /api/events が 503 の halted）、読み直して止まったページに切り替わる。
//     止まった den が直って起動し直したら、止まったページからいつものコンソールに戻る
import { normalScene } from "./scenes.mjs";

/** コンソールが den から一覧を読んで描くまで待つ（レールのリポジトリの一覧の行。狭い幅では一覧を隠しているので、見えるかは見ない）。 */
const opened = (page, options = {}) => page.waitForSelector("#navRepos [data-nav-repo]", { state: "attached", ...options });

/** 確かめの結果を出し、通ったかを返す。 */
function report(name, wrong, errors) {
  const ok = errors.length === 0 && wrong.length === 0;
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${wrong.length ? ` ${wrong.join("; ")}` : ""}${errors.length ? ` エラー: ${errors.join("; ")}` : ""}`);
  return ok;
}

/** つながらないとき（web-offline）。 */
export async function webOffline({ browser, serve, shot }, colorScheme) {
  const wrong = [];
  // den を止めても、サーバーは閉じずにポートを持ったまま接続を切る（同時に撮るほかの仕事にポートを取られない）
  const web = await serve(normalScene.payloads);
  const context = await browser.newContext({ viewport: { width: 360, height: 800 }, deviceScaleFactor: 2, colorScheme });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  try {
    await page.goto(`${web.origin}/r/${normalScene.scope}`, { waitUntil: "load" });
    await opened(page);
    await page.evaluate(() => navigator.serviceWorker.ready);
    // 付いた service worker の下で読み直しても、コンソールのページは den から取る
    await page.reload({ waitUntil: "load" });
    await opened(page);
    if (!(await page.evaluate(() => !!navigator.serviceWorker.controller))) wrong.push("service worker がコンソールのページを受け持っていない");
    if (web.control.pages !== 2) wrong.push(`コンソールのページを den から取っていない（${web.control.pages} 回）`);
    const caches = await page.evaluate(() => caches.keys());
    if (caches.length) wrong.push(`キャッシュを持っている: ${caches.join(", ")}`);
    web.stop();
    await page.reload({ waitUntil: "load" });
    const offline = await page.evaluate(() => ({ title: document.querySelector("h1")?.textContent, retry: !!document.getElementById("retry") }));
    if (offline.title !== "つながりません" || !offline.retry) wrong.push(`届かないときに「つながりません」のページを出さない: ${JSON.stringify(offline)}`);
    await page.mouse.move(0, 0);
    await shot(page, `web-offline-${colorScheme}-360.png`);
    // 届かないまま押しても、同じページのまま
    await Promise.all([page.waitForNavigation(), page.click("#retry")]);
    if ((await page.textContent("h1")) !== "つながりません") wrong.push("届かないまま読み直すと、つながりませんのページが出ない");
    web.control.down = false;
    // den だけが止まり、tailscale serve が 502 を返すときも「つながりません」
    web.control.gateway = true;
    await Promise.all([page.waitForNavigation(), page.click("#retry")]);
    if ((await page.textContent("h1")) !== "つながりません") wrong.push("502 のときに、つながりませんのページが出ない");
    web.control.gateway = false;
    // 接続を受けたまま答えないときは、上限（8 秒）の後に「つながりません」
    web.control.silent = true;
    const asked = Date.now();
    // 上は遅いコンテナでも外れないよう余裕を持たせ、上限より前に出ないことだけを見る
    await Promise.all([page.waitForNavigation({ timeout: 30000 }), page.click("#retry")]);
    const waited = Date.now() - asked;
    if ((await page.textContent("h1")) !== "つながりません") wrong.push("答えないときに、つながりませんのページが出ない");
    if (waited < 7500) wrong.push(`答えないときに、上限（8 秒）より前に「つながりません」を出す（${waited}ms）`);
    web.control.silent = false;
    await Promise.all([page.waitForNavigation(), page.click("#retry")]);
    await opened(page, { timeout: 5000 }).catch(() => wrong.push("den を立て直して読み直しても、コンソールに戻らない"));
    // 「つながりません」のページは、アプリに戻ってページが見えたときにも読み直す（Wi-Fi のまま tailnet だけがつながり直すと online は来ない）
    web.control.gateway = true;
    await page.reload({ waitUntil: "load" });
    if ((await page.textContent("h1")) !== "つながりません") wrong.push("502 のときに、つながりませんのページが出ない");
    web.control.gateway = false;
    await Promise.all([page.waitForNavigation(), page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")))]);
    await opened(page, { timeout: 5000 }).catch(() => wrong.push("アプリに戻っても、コンソールに戻らない"));
  } finally {
    await context.close();
    await web.close();
  }
  return report(`web-offline-${colorScheme}`, wrong, errors);
}

/** 開いたままのコンソールが、止まったページに切り替わって戻る（halt-open）。halted は止まった den の様子（shots-halt.mjs の HALTS）。 */
export async function haltOpen({ browser, serve }, halted) {
  const wrong = [];
  const web = await serve(normalScene.payloads);
  const context = await browser.newContext({ viewport: { width: 360, height: 800 }, deviceScaleFactor: 2 });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  try {
    await page.goto(`${web.origin}/r/${normalScene.scope}`, { waitUntil: "load" });
    await opened(page);
    // den が止まった状態で起動し直す（今の接続を切ってから、止まった den として答える）
    web.stop();
    web.control.halted = { ...halted, mark: "m1" };
    web.control.down = false;
    await page.waitForFunction(() => document.querySelector("h1")?.textContent === "den の更新が止まっています", null, { timeout: 20000 }).catch(() => wrong.push("開いたままのコンソールが、止まったページに切り替わらない"));
    // 直って起動し直したら、いつものコンソールに戻る
    web.control.halted = null;
    await opened(page, { timeout: 15000 }).catch(() => wrong.push("den が直っても、止まったページからコンソールに戻らない"));
  } finally {
    await context.close();
    await web.close();
  }
  return report("halt-open", wrong, errors);
}
