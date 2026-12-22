// コンソールの担当の画面（#1352）を撮って確かめる。jobs.mjs から呼ぶ。
// 場面は scenes.mjs の membersScene。/r/den?view=members を開いて操作して撮る。
// 要素は、クラスの名前でなく id・data-testid・role・data 属性で探す。画像は members-<幅>-<明暗>-<形>.png。
//   cols（開いた形）・merge（メインのマージ権のメニュー）・back（メインの列をさかのぼった形）。444 では tab（下のタブで調査担当に移った形）も。
//   444 と 1440 では flag（メインの列の最後の吹き出しを長押しして開いた要約のフラグのメニュー）も
// 確かめること:
//   - 列を並べる幅で、開いたときに見えている点線のうち 1 本を、どの列でも同じ高さに置く
//   - 指で触れる幅では、カードの上から横に払うと列の並びが動く
//   - 要約のフラグのメニューが、下のタブのバーに隠れない
//   - マージ権のメニューの項目を素早く 2 度押しても、set_merge を 1 回だけ送る
//   - 人格のメニューの外を押すと閉じる。担当を増やすシートの中の引き継ぎ元のメニューの外（シートの見出し）を押すと、メニューだけが閉じる
//   - den が記録の変化を知らせて読み直すとき、新しい端だけを読む（before を付けない）
//   - 古い記録を読み足して前に進まなかった所からは、読み直さない
//   - 1 列で、指を置いた要素が外れてから指を離しても、下のタブで列が動く
//   - 1 列で、1 回目の払いが止まる前に 2 回目を払うと、2 列先に止まる
//   - 担当の列の記録の行を押すと記録の詳細を開き、Esc で閉じる
import { cardSwipe, liftDetached, twoSwipes } from "./swipe.mjs";

/** 見えている列の点線の高さ（列の上端から）を測る。座標はコンソールの CSS の px（大きな画面の倍率で割る）。 */
const measure = (page) => page.evaluate(() => {
  const z = document.documentElement.currentCSSZoom || 1;
  const root = document.getElementById("mcols");
  const cols = root ? [...root.querySelectorAll(":scope > section")] : [];
  const seen = cols.filter((c) => { const b = c.getBoundingClientRect(); return b.left < innerWidth && b.right > 0; });
  const lines = seen.map((c) => { const top = c.querySelector("[data-flow]").getBoundingClientRect().top; return [...c.querySelectorAll("[data-rows] > li[data-line]")].map((li) => `${li.dataset.k}:${Math.round((li.getBoundingClientRect().top - top) / z)}`).join("/"); }).join(" ");
  return { lines };
});

/** 担当の画面を撮る。違う点を出し、1 つでもあれば false を返す。 */
export async function panel2MembersShots({ browser, scene, origin, addStub, shot, size }) {
  const { width, height, colorScheme, options } = size;
  const one = width === 444;
  const wrong = [];
  const errors = [];
  const name = (what) => `members-${width}-${colorScheme}-${what}.png`;
  const base = `/r/${scene.scope}`;
  const context = await browser.newContext({ viewport: { width, height }, colorScheme, ...options });
  const page = await context.newPage();
  page.on("pageerror", (error) => errors.push(error.message));
  await addStub(page, { scope: scene.scope, payloads: scene.payloads });
  const got = {};
  const flow = '[data-col="den"] [data-flow]';
  const shoot = async (what) => {
    await page.mouse.move(width - 5, height - 5);
    await page.evaluate(() => document.fonts.ready);
    got[what] = await measure(page);
    await shot(page, name(what));
  };
  try {
    await page.goto(`${origin}${base}?view=members`, { waitUntil: "load" });
    await page.waitForSelector("#mcols [data-kind=q]");
    await page.waitForTimeout(600);
    await shoot("cols");
    // カードの上から横に払っても、列の並びが横に動く（指で触れる端末の大きさ）
    if (options.hasTouch) {
      const moved = await cardSwipe(page, "#mcols");
      if (moved === null || moved < 100) wrong.push(`カードの上から横に払っても、列の並びが動かない: ${moved}`);
    }
    // 1 列で、1 回目の払いが止まる前に 2 回目を払うと、2 列先に止まり、下のタブもそこを指す。メインの列（0 列目）から払い、確かめたらメインの列に戻す
    if (one) {
      const toMain = async (what) => {
        await page.$eval("#mcols", (el) => { el.scrollLeft = 0; });
        const ok = await page.waitForFunction(() => document.getElementById("memberTabs-den")?.getAttribute("aria-selected") === "true", null, { timeout: 3000 }).then(() => true, () => false);
        await page.waitForTimeout(300);
        if (!ok) wrong.push(`${what}、メインの列に戻らない`);
        return ok;
      };
      if (await toMain("続けて 2 回払う前に")) {
        const two = await twoSwipes(page, "#mcols", "data-member");
        const tab = two.missing ? null : await page.evaluate((key) => document.getElementById(`memberTabs-${key}`)?.getAttribute("aria-selected"), two.key);
        if (two.missing) wrong.push(two.missing);
        else if (two.to !== two.from + 2 || tab !== "true") wrong.push(`続けて 2 回払うと、2 列先に止まらない: ${two.from} 番目から ${two.to} 番目（${two.key}、タブ ${tab}）`);
        await toMain("続けて 2 回払った後");
      }
    }
    // 見えている点線のうち 1 本を、どの列でも同じ高さに置く（列を並べる幅）
    const ys = new Map();
    for (const l of got.cols.lines.split(/[ /]/).filter(Boolean)) { const [k, y] = l.split(":"); ys.set(k, [...(ys.get(k) ?? []), Number(y)]); }
    const n = got.cols.lines.split(" ").length;
    const aligned = [...ys.values()].some((v) => v.length === n && v.some((y) => y >= 0) && Math.max(...v) - Math.min(...v) <= 1);
    if (!one && n > 1 && !aligned) wrong.push(`開いたときに、どの点線もそろわない: ${got.cols.lines}`);

    // 吹き出しを長押しして、要約のフラグのメニューを開く（444 と 1440）。メニューは吹き出しの下に出し、隠れていれば下のタブのバーの上までスクロールして見せる
    if (one || width === 1440) {
      const bub = page.locator('[data-col="den"] li[data-kind=msg] [aria-haspopup=menu]').filter({ hasText: "盤の見本を" }).last();
      const b = await bub.boundingBox();
      await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
      await page.mouse.down();
      await page.waitForTimeout(700);
      await page.mouse.up();
      await page.waitForSelector("[role=menu] >> visible=true");
      await page.waitForTimeout(500);
      await shoot("flag");
      const overBar = await page.evaluate(() => {
        const z = document.documentElement.currentCSSZoom || 1;
        const menu = [...document.querySelectorAll("[role=menu]")].find((el) => el.checkVisibility());
        const box = menu.parentElement.getBoundingClientRect();
        const tabs = document.getElementById("memberTabs");
        // タブの並びは「＋」と一緒に送る枠の中（display: contents）なので、枠を測る
        const bar = (tabs && getComputedStyle(tabs).display === "contents" ? tabs.parentElement : tabs)?.getBoundingClientRect();
        return bar ? Math.round((box.bottom - bar.top) / z) : null;
      });
      if (overBar !== null && overBar > 0) wrong.push(`フラグのメニューが下のタブのバーに ${overBar}px 隠れる`);
      await page.keyboard.press("Escape");
      await page.waitForTimeout(300);
      await page.$eval(flow, (el) => { el.scrollTop = el.scrollHeight; });
      await page.waitForTimeout(300);
    }

    await page.click("#mergePick-den");
    await page.waitForSelector("[role=menu] >> visible=true");
    await page.waitForTimeout(200);
    await shoot("merge");
    await page.keyboard.press("Escape");
    await page.waitForTimeout(200);

    // メニューの外を押すと閉じる（指で触れる大きさは指で、ほかはマウスで）。ダイアログの外の人格のメニューと、担当を増やすシートの中の引き継ぎ元のメニュー
    const press = (x, y) => (options.hasTouch ? page.touchscreen.tap(x, y) : page.mouse.click(x, y));
    const menuOpen = () => page.evaluate(() => [...document.querySelectorAll("[role=menu]")].some((el) => el.checkVisibility()));
    await page.click('[id="personaPick-den"]');
    await page.waitForSelector("[role=menu] >> visible=true");
    await page.waitForTimeout(300);
    const box = await page.evaluate(() => [...document.querySelectorAll("[role=menu]")].find((el) => el.checkVisibility()).parentElement.getBoundingClientRect().toJSON());
    // 画面の四隅のうち、面（上下左右とも 10px 広げた枠）にかからない所を押す
    const corner = [[10, 10], [width - 10, 10], [10, height - 10], [width - 10, height - 10]].find(([x, y]) => x < box.left - 10 || x > box.right + 10 || y < box.top - 10 || y > box.bottom + 10);
    if (!corner) wrong.push(`人格のメニューの外に押す所がない: ${JSON.stringify(box)}`);
    else await press(...corner);
    await page.waitForTimeout(400);
    if (await menuOpen()) {
      wrong.push("人格のメニューの外を押しても閉じない");
      await page.keyboard.press("Escape");
      await page.waitForTimeout(200);
    }
    await page.locator("#memberAdd").filter({ visible: true }).first().click();
    const sheet = page.getByRole("dialog", { name: /に担当を増やす$/ });
    await sheet.waitFor();
    await page.waitForTimeout(500);
    await page.click("#splitFrom");
    await page.waitForSelector("[role=menu] >> visible=true");
    await page.waitForTimeout(300);
    const head = await sheet.getByRole("heading", { name: /に担当を増やす$/ }).boundingBox();
    await press(head.x + 10, head.y + head.height / 2);
    await page.waitForTimeout(400);
    const after = { menu: await menuOpen(), sheet: await sheet.isVisible() };
    if (after.menu || !after.sheet) wrong.push(`シートの中の引き継ぎ元のメニューの外（シートの見出し）を押すと、メニューだけが閉じない: ${JSON.stringify(after)}`);
    if (after.menu) {
      await page.keyboard.press("Escape");
      await page.waitForTimeout(300);
    }
    await page.keyboard.press("Escape");
    await sheet.waitFor({ state: "hidden", timeout: 3000 }).catch(() => wrong.push("Esc でシートが閉じない"));
    await page.waitForTimeout(300);

    // 素早く 2 度押しても、set_merge は 1 回
    await page.evaluate(() => { window.__calls.length = 0; });
    const target = one ? "den" : "den--デザイン";
    await page.click(`[id="mergePick-${target}"]`);
    await page.waitForSelector("[role=menu] >> visible=true");
    await page.evaluate(() => {
      const item = [...document.querySelectorAll("[role^=menuitem]")].find((el) => el.textContent.trim() === "すべて");
      item.click();
      item.click();
    });
    await page.waitForTimeout(500);
    const sent = await page.evaluate(() => window.__calls.filter((c) => c.tool === "set_merge").map((c) => c.input));
    if (sent.length !== 1 || sent[0].mode !== "all") wrong.push(`マージ権を 2 度押すと set_merge を ${sent.length} 回送る: ${JSON.stringify(sent)}`);
    const label = await page.$eval(`[id="mergePick-${target}"]`, (el) => el.getAttribute("aria-label"));
    if (label !== "マージ権（すべて）") wrong.push(`押したマージ権を出さない: ${label}`);

    // 読み直しは新しい端だけ
    await page.evaluate(() => { window.__calls.length = 0; window.__sendRaw("repo", { repo: "den", events: [], after: 0, updated: [], edits: [] }); });
    await page.waitForFunction(() => window.__calls.some((c) => c.tool === "list_repo_timeline"), null, { timeout: 5000 }).catch(() => {});
    await page.waitForTimeout(300);
    const reread = await page.evaluate(() => window.__calls.filter((c) => c.tool === "list_repo_timeline").map((c) => c.input));
    if (!reread.length || reread.some((i) => i.before !== undefined)) wrong.push(`読み直しで新しい端のほかも読む: ${JSON.stringify(reread)}`);

    // さかのぼる。上の端まで何度送っても、前に進まなかった所からは読み直さない
    await page.evaluate(() => { window.__calls.length = 0; });
    for (let i = 0; i < 4; i++) {
      await page.$eval(flow, (el) => { el.scrollTop = 0; el.dispatchEvent(new WheelEvent("wheel", { deltaY: -120, bubbles: true })); });
      await page.waitForTimeout(400);
    }
    const befores = await page.evaluate(() => window.__calls.filter((c) => c.tool === "list_repo_timeline" && c.input.before !== undefined).map((c) => c.input.before));
    if (new Set(befores).size !== befores.length) wrong.push(`同じ所から読み足し直す: ${befores.join()}`);
    await page.$eval("#mcols", (el) => { el.scrollLeft = 0; });
    await page.$eval(flow, (el) => { el.scrollTop = Math.max(0, el.scrollHeight - el.clientHeight - 700); });
    await page.waitForTimeout(600);
    await shoot("back");

    if (one) {
      // 指を置いた要素が外れてから指を離しても、触れている印は外れ、下のタブで押した列にそろう（メインの列から 3 列離れた調査担当）
      if (!(await liftDetached(page, "#mcols", { tab: '[id="memberTabs-den--調査担当"]', pane: ':scope > [data-member="den--調査担当"]' }))) wrong.push("指を置いた要素が外れてから指を離して下のタブを押すと、その列にそろわない");
      await page.waitForTimeout(1000);
      await shoot("tab");
    }

    // 担当の列の記録の行を押すと記録の詳細を開き（アドレスに at・of）、押した行に色を付け、Esc で閉じる（Record.tsx）
    const row = page.locator("#mcols [data-kind=ev] [data-open]").filter({ visible: true }).first();
    await row.click();
    await page.waitForSelector("#record", { timeout: 5000 }).catch(() => {});
    const opened = await page.evaluate(() => ({ at: new URLSearchParams(location.search).has("at"), record: !!document.getElementById("record"), picked: !!document.querySelector("#mcols [data-picked]") }));
    if (!opened.at || !opened.record || !opened.picked) wrong.push(`担当の列の記録の行から詳細を開かない: ${JSON.stringify(opened)}`);
    await page.keyboard.press("Escape");
    await page.waitForTimeout(400);
    if (await page.evaluate(() => !!document.getElementById("record") || new URLSearchParams(location.search).has("at"))) wrong.push("Esc で記録の詳細を閉じない");
  } catch (error) {
    wrong.push(error.message.split("\n")[0]);
  }
  await context.close();
  const fine = errors.length === 0 && wrong.length === 0;
  console.log(`${fine ? "ok  " : "FAIL"} members-${width}-${colorScheme}${wrong.length ? ` ${wrong.join("; ")}` : ""}${errors.length ? ` エラー: ${errors.join("; ")}` : ""}`);
  return fine;
}
