// コンソール（console/）の「サインイン」の画面（#1409。console/SigninView.tsx）とアカウントの通知のカードを撮る。jobs.mjs から呼ぶ。
// 動き（押した先のアドレス・送ったもの・形の移り変わり）は、仮の DOM で確かめる（test/console-signin.test.tsx）。ここでは見た目と、横にスクロールしないかだけ。
// 場面は scenes.mjs の signinScene。/r/den?view=inbox を開き、カードの「サインインの画面を開く」から画面を開いて操作し、形ごとに撮る。
// 押したその場で開くタブは代用品にし（本物のタブを開かない）、承認の画面から戻ってきたのは blur と focus で知らせる。
// 画像は signin-<幅>-<明暗>-<形>.png。形は card（通知の画面のカード）・start（始め）・wait（承認を待つ）・paste（貼り付け）・invalid（形の違うコード）・done（済んだ）・failed（失敗）。
//   444: card・start・wait・paste・invalid・done・failed、1440: card・start・paste・done（どちらも明暗）
const SIZES = [
  { width: 444, height: 858, options: { deviceScaleFactor: 2 } },
  { width: 1440, height: 960, options: { screen: { width: 1440, height: 960 }, deviceScaleFactor: 2, hasTouch: false } },
];
export const PANEL2_SIGNIN_SIZES = ["light", "dark"].flatMap((colorScheme) => SIZES.map((s) => ({ ...s, colorScheme })));

const CODE = "a1b2C3d4e5F6g7h8#9i0J1k2L3m4";

/** 押したその場で開くタブの代用品。 */
function fakeOpen() {
  window.open = () => ({ opener: window, location: { href: "about:blank" }, close() {} });
}

/** 画面の中の、字が text を含むボタン。 */
const button = (page, text) => page.locator("#signin button", { hasText: text }).first();

export async function panel2SigninShots({ browser, scene, origin, addStub, out, shot, size }) {
  const { width, height, colorScheme, options } = size;
  const phone = width < 800;
  const wrong = [];
  const errors = [];
  const name = (what) => `signin-${width}-${colorScheme}-${what}.png`;
  const context = await browser.newContext({ viewport: { width, height }, colorScheme, ...options });
  let page = await context.newPage();
  page.on("pageerror", (error) => errors.push(error.message));
  await addStub(page, { scope: scene.scope, payloads: structuredClone(scene.payloads) }, () => page.addInitScript(fakeOpen));
  let last = null;
  const shoot = async (what) => {
    await page.mouse.move(width - 5, height - 5);
    await page.evaluate(() => document.fonts.ready);
    await page.waitForTimeout(250);
    const o = await page.evaluate(() => [document.documentElement, document.getElementById("signinBody")].filter((el) => el && el.scrollWidth - el.clientWidth > 1).map((el) => el.id || el.tagName).join());
    if (o) wrong.push(`${what}: 横スクロール ${o}`);
    await shot(page, name(what));
    last = what;
  };
  const at = (state) => page.waitForFunction((s) => document.getElementById("signin")?.dataset.state === s, state, { timeout: 5000 });
  try {
    await page.goto(`${origin}/r/${scene.scope}?view=inbox`, { waitUntil: "load" });
    const card = page.locator('[data-kind="account"][data-qid="#q51"]');
    await card.waitFor({ timeout: 8000 });
    await page.evaluate(() => document.fonts.ready);
    await shoot("card");
    await card.locator("button", { hasText: "サインインの画面を開く" }).click();
    await at("idle");
    await shoot("start");
    await button(page, "承認の画面を開く").click();
    await at("waiting");
    // 回る印は止めて撮る
    await page.addStyleTag({ content: "#signin [aria-hidden=true]:empty { animation: none !important; }" });
    if (phone) await shoot("wait");
    await page.evaluate(() => {
      window.dispatchEvent(new Event("blur"));
      window.dispatchEvent(new Event("focus"));
    });
    const box = page.locator('#signin input[aria-label="コード"]');
    await box.waitFor({ timeout: 3000 });
    await box.fill(CODE);
    // 欄と「‹」のフォーカスの輪を出さずに撮る
    await page.evaluate(() => document.activeElement?.blur());
    await shoot("paste");
    if (phone) {
      await box.fill("ちょっと待って");
      await button(page, "サインインする").click();
      await page.getByText("承認の画面に出たコードをそのまま貼り付けてください").waitFor({ timeout: 3000 });
      await page.evaluate(() => document.activeElement?.blur());
      await shoot("invalid");
      await box.fill(CODE);
    }
    await button(page, "サインインする").click();
    await at("done");
    await shoot("done");
    if (phone) {
      // 失敗: 失敗した回の画面を、別のページで ?signin= から開く
      await page.close();
      page = await context.newPage();
      page.on("pageerror", (error) => errors.push(error.message));
      const payloads = structuredClone(scene.payloads);
      payloads.signin = { ...payloads.signin, state: "failed", error: "コードが合いませんでした。" };
      await addStub(page, { scope: scene.scope, payloads }, () => page.addInitScript(fakeOpen));
      await page.goto(`${origin}/r/${scene.scope}?view=inbox&signin=${encodeURIComponent(payloads.signin.profile)}`, { waitUntil: "load" });
      await at("failed");
      // 開いたときに「‹」に移るフォーカスの輪を出さずに撮る
      await page.evaluate(() => document.activeElement?.blur());
      await shoot("failed");
    }
  } catch (error) {
    await page.screenshot({ path: `${out}/${name("stuck")}` }).catch(() => {});
    wrong.push(`${last ?? "開く"} の後: ${error.message.split("\n").slice(0, 3).join(" ")}`);
  }
  await context.close();
  const fine = errors.length === 0 && wrong.length === 0;
  console.log(`${fine ? "ok  " : "FAIL"} signin-${width}-${colorScheme}${wrong.length ? ` ${wrong.join("; ")}` : ""}${errors.length ? ` エラー: ${errors.join("; ")}` : ""}`);
  return fine;
}
