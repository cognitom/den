// コンソールの外枠（レールとリポジトリの一覧。#1345）と、つながらないときの帯と「つながりません」のページを撮って確かめる。jobs.mjs から呼ぶ。
// 代用品の den（fake-den.mjs・stub.mjs）と場面のデータ（scenes.mjs の railScene）で開き、撮るたびに外枠の要素（レールの項目、☰、一覧と行、バージョンの表、見出し）を測って確かめる。
// 要素は、クラスの名前でなく id・data-testid・role で探す。画像は <場面>-<幅>-<明暗>-<形>.png。
//   rail（444・852・883・1440）: 444 と 852・883 は body（閉じた形）・list（☰ で開いた形）、1440 は list（一覧を固定した形）・menu（設定のメニュー）・thin（固定を外して閉じた形）・over（☰ で重ねた形）。
//     どの幅でも home（ホーム）と wco（アプリとして開いてタイトルバーをなくした形）
//   offline（444）: banner（つながらないときの帯）と page（den に届かないときの「つながりません」のページ）
import { forwardUntil } from "./clock.mjs";
import { RAIL_SIZES } from "./shots-rail.mjs";

/** rail の大きさと明暗。 */
export const PANEL2_RAIL_SIZES = RAIL_SIZES;
/** offline の大きさ。 */
const PHONE = { width: 444, height: 858, options: { screen: { width: 444, height: 970 }, deviceScaleFactor: 2, hasTouch: true } };

/** 外枠の要素で、位置と大きさを測るもの。 */
const IDS = ["drawer", "drawerBtn", "drawerMenu", "nav-home", "nav-inbox", "nav-repos", "nav-issues", "nav-members", "nav-report", "navSupport", "acctbtn", "acctmenu", "navRepos", "reposPin", "dlist", "dbuild", "reloadPanel", "logout"];

/** 外枠を測る。見えていないものは hidden、ないものは null。座標はコンソールの CSS の px（大きな画面の倍率で割る）。 */
const measure = (page) => page.evaluate(({ ids }) => {
  const z = document.documentElement.currentCSSZoom || 1;
  const box = (el) => {
    if (!el) return null;
    if (!el.checkVisibility({ visibilityProperty: true })) return "hidden";
    const b = el.getBoundingClientRect();
    return [b.left, b.top, b.width, b.height].map((v) => Math.round(v / z)).join(",");
  };
  const out = Object.fromEntries(ids.map((id) => [id, box(document.getElementById(id))]));
  const rows = [...document.querySelectorAll("#navRepos [data-nav-repo]")];
  // 見出しのバーの中身を置ける右端（ウィンドウの操作ボタンの分を空けるか）。イシューの画面のように列ごとにバーを持つなら、一番右の列のバー
  const head = [...document.querySelectorAll("#view [data-testid$=head]")].at(-1) ?? document.querySelector("#view h1")?.parentElement;
  out.headRight = head ? Math.round(head.getBoundingClientRect().right / z - parseFloat(getComputedStyle(head).paddingRight)) : null;
  out.rows = rows.map((a) => a.dataset.navRepo).join();
  out.current = [...document.querySelectorAll("#drawer [aria-current]")].filter((el) => el.checkVisibility({ visibilityProperty: true })).map((el) => el.dataset.navView ?? el.dataset.navRepo).join();
  out.inbox = document.getElementById("nav-inbox")?.getAttribute("aria-label") ?? null;
  return out;
}, { ids: IDS });

/** 重ねて出す一覧が開き切るか閉じ切るまで待つ。 */
const listShown = (page, shown) => page.waitForFunction((v) => getComputedStyle(document.getElementById("navRepos")).visibility === v, shown ? "visible" : "hidden").then(() => page.waitForTimeout(350));

/** 外枠を撮る（rail）。違う点を出し、1 つでもあれば false を返す。 */
export async function panel2RailShots({ browser, scene, origin, addStub, shot, size }) {
  const { width, height, colorScheme, options } = size;
  const docked = width === 1440, rail = width === 883 || width === 852;
  const MENU = rail || docked ? "#drawerMenu" : "#drawerBtn";
  const wrong = [];
  const errors = [];
  const name = (what) => `rail-${width}-${colorScheme}-${what}.png`;
  const base = `/r/${scene.scope}`;
  const context = await browser.newContext({ viewport: { width, height }, colorScheme, ...options });
  const page = await context.newPage();
  page.on("pageerror", (error) => errors.push(error.message));
  await addStub(page, { scope: scene.scope, payloads: scene.payloads });
  const got = {};
  const shoot = async (what) => {
    await page.mouse.move(width - 5, height - 5);
    await page.evaluate(() => document.fonts.ready);
    got[what] = await measure(page);
    await shot(page, name(what));
  };
  const ready = async () => {
    await page.waitForFunction(() => document.querySelectorAll("#navRepos [data-nav-repo]").length === 19 && document.getElementById("nav-inbox")?.getAttribute("aria-label") === "通知（3 件）");
    await page.waitForTimeout(300);
  };
  try {
    await page.goto(`${origin}${base}`, { waitUntil: "load" });
    await ready();
    if (!docked) {
      await shoot("body");
      await page.click(MENU);
      await listShown(page, true);
      await shoot("list");
      if (rail) {
        // 重ねて開いたまま一覧を並べられる幅（固定している）に広げたら、重ねた層を外す。戻るの先は開く前の表示のまま（#1362-l）
        await page.setViewportSize({ width: 1200, height });
        const left = await page.waitForFunction(() => history.state?.layer !== "drawer" && !document.getElementById("drawer")?.hasAttribute("data-open"), null, { timeout: 3000 }).then(() => true, () => false);
        if (!left) wrong.push("広げても、重ねた一覧の層が残る");
        await page.setViewportSize({ width, height });
        await page.waitForTimeout(350);
      }
    } else {
      await shoot("list");
      await page.click("#acctbtn");
      await page.waitForSelector("#acctmenu:not([hidden])");
      await shoot("menu");
      await page.keyboard.press("Escape");
      await page.click("#drawerMenu");
      await listShown(page, false);
      await shoot("thin");
      await page.click("#drawerMenu");
      await listShown(page, true);
      await shoot("over");
      // 閉じてから、固定した形に戻す（次の場面のため）
      await page.click("#reposPin");
      await page.waitForTimeout(350);
    }
    await page.goto(`${origin}/`, { waitUntil: "load" });
    await ready();
    await shoot("home");
    // アプリとして開いてタイトルバーをなくした形（Window Controls Overlay）。右端に 138px の操作ボタン（Windows）があるとして、ヘッダーのバーとレールの置き方を見る
    await page.goto(`${origin}${base}`, { waitUntil: "load" });
    await ready();
    await page.addStyleTag({ content: `:root { --tb-x: 0px; --tb-w: ${width - 138}px; }` });
    await page.waitForTimeout(100);
    await shoot("wco");
  } catch (error) {
    wrong.push(error.message.split("\n")[0]);
  }
  await context.close();
  // アプリの形では、見出しのバーは、右端の操作ボタンの分（138px。大きな画面では縮めた分で割る）だけ中身を左に寄せる
  const z = width >= 1200 ? 0.875 : 1;
  const plain = got[docked ? "list" : "body"]?.headRight, wco = got.wco?.headRight;
  if (plain == null || wco == null || Math.abs(plain - wco - 138 / z) > 1) wrong.push(`アプリの形で、見出しのバーが操作ボタンの分を空けない: ${plain} → ${wco}`);
  // 選んだ形は、見えているレール（レールだけを並べる幅では 2 か所）の項目と一覧の行
  const picked = (v) => [...new Set(v.current.split(","))].join();
  if (got.list) {
    if (got.list.rows !== scene.order.join()) wrong.push(`行の並びが違う: ${got.list.rows}`);
    if (picked(got.list) !== "issues,den") wrong.push(`選んだ形が違う: ${got.list.current}`);
  }
  if (got.home && (docked || rail) && picked(got.home) !== "home") wrong.push(`ホームを選んだ形でない: ${got.home.current}`);
  const fine = errors.length === 0 && wrong.length === 0;
  console.log(`${fine ? "ok  " : "FAIL"} rail-${width}-${colorScheme}${wrong.length ? ` ${wrong.join("; ")}` : ""}${errors.length ? ` エラー: ${errors.join("; ")}` : ""}`);
  return fine;
}

/** den からの変化の通知（/api/events）を、window.__refuse の間は 503 で断る（den に届かない）。代用品の den の入口を包む。 */
function refuseEvents() {
  const inner = window.fetch;
  window.__refuse = false;
  window.fetch = (input, init) => {
    const url = new URL(typeof input === "string" ? input : input.url, location.href);
    if (window.__refuse && url.pathname === "/api/events") return Promise.resolve(new Response(JSON.stringify({ error: "unavailable", message: "止めています" }), { status: 503, headers: { "Content-Type": "application/json" } }));
    return inner(input, init);
  };
}

/** つながらないときの帯と「つながりません」のページを撮る（offline）。違う点を出し、1 つでもあれば false を返す。 */
export async function panel2OfflineShots({ browser, scene, origin, addStub, serve, shot, colorScheme }) {
  const { width, height, options } = PHONE;
  const wrong = [];
  const errors = [];
  const name = (what) => `offline-${width}-${colorScheme}-${what}.png`;
  const BANNER = "den から応答がありません。表示はたった今の状態です。";
  const path = `/r/${scene.scope}`;

  // つながらないときの帯。変化の通知を断り、続けて 3 回つなげなかったら出る
  {
    const context = await browser.newContext({ viewport: { width, height }, colorScheme, ...options });
    const page = await context.newPage();
    page.on("pageerror", (error) => errors.push(error.message));
    await addStub(page, { scope: scene.scope, payloads: scene.payloads });
    await page.addInitScript(refuseEvents);
    try {
      await page.goto(`${origin}${path}`, { waitUntil: "load" });
      await page.waitForFunction(() => document.querySelectorAll("#navRepos [data-nav-repo]").length > 0);
      await page.waitForTimeout(300);
      await page.evaluate(() => {
        window.__refuse = true;
        window.__sseDrop();
      });
      const status = page.getByRole("status").filter({ hasText: "den から応答がありません" });
      if (!(await forwardUntil(page, "[data-banner] [role=status]"))) throw new Error("つながらないときの帯が出ない");
      await status.waitFor({ timeout: 5000 });
      await page.waitForTimeout(300);
      const text = (await status.textContent())?.trim();
      if (text !== `${BANNER}読み直す`) wrong.push(`帯の文が違う: ${text}`);
      await page.mouse.move(0, 0);
      await shot(page, name("banner"));
      // den に届くようになってから「読み直す」を押すと、つなぎ直して帯が消える
      await page.evaluate(() => { window.__refuse = false; });
      await status.getByRole("button", { name: "読み直す" }).click();
      await status.waitFor({ state: "detached", timeout: 5000 }).catch(() => wrong.push("読み直しても帯が消えない"));
      // 帯は「つないでいる」の間に消えるので、つながるまで待つ
      const open = await page.waitForFunction(() => document.querySelector("[data-testid=console]")?.dataset.link === "open", null, { timeout: 5000 }).then(() => true, () => false);
      if (!open) wrong.push(`読み直した後のつながりが違う: ${await page.getByTestId("console").getAttribute("data-link")}`);
    } catch (error) {
      wrong.push(`帯: ${error.message.split("\n")[0]}`);
    }
    await context.close();
  }

  // den に届かないときは、service worker が「つながりません」のページを出す（src/site-page.ts の OFFLINE_PAGE）。den を立て直して「読み直す」を押すと、コンソールに戻る
  {
    const web = await serve();
    const context = await browser.newContext({ viewport: { width, height }, colorScheme, ...options });
    const page = await context.newPage();
    page.on("pageerror", (error) => errors.push(error.message));
    const opened = () => page.waitForFunction(() => !!document.getElementById("navRepos"), null, { timeout: 10000 });
    try {
      await page.goto(`${web.origin}${path}`, { waitUntil: "load" });
      await opened();
      await page.evaluate(() => navigator.serviceWorker.ready);
      await page.reload({ waitUntil: "load" });
      await opened();
      if (!(await page.evaluate(() => !!navigator.serviceWorker.controller))) wrong.push("service worker がコンソールのページを受け持っていない");
      web.stop();
      await page.reload({ waitUntil: "load" });
      const title = await page.evaluate(() => document.querySelector("h1")?.textContent);
      if (title !== "つながりません") wrong.push(`届かないときに「つながりません」のページを出さない: ${title}`);
      await page.mouse.move(0, 0);
      await shot(page, name("page"));
      web.control.down = false;
      await Promise.all([page.waitForNavigation(), page.click("#retry")]);
      await opened().catch(() => wrong.push("den を立て直して読み直しても、コンソールに戻らない"));
    } catch (error) {
      wrong.push(`ページ: ${error.message.split("\n")[0]}`);
    }
    await context.close();
    await web.close();
  }

  const fine = errors.length === 0 && wrong.length === 0;
  console.log(`${fine ? "ok  " : "FAIL"} offline-${colorScheme}${wrong.length ? ` ${wrong.join("; ")}` : ""}${errors.length ? ` エラー: ${errors.join("; ")}` : ""}`);
  return fine;
}
