// コンソール（console/）の設定の「アカウント」の画面（#1425。console/AccountView.tsx）を撮る。jobs.mjs から呼ぶ。
// 動き（行を押した先のアドレス・戻る・ログアウト）は、仮の DOM で確かめる（test/console-account.test.tsx）。ここでは見た目と、横にスクロールしないかと、
// 段の見出しの「Team」と行の期限が右端にそろうかだけ。
// 場面は scenes.mjs の accountScene。/r/den を開き、レールの「⚙ 設定」のメニューの「アカウント」から開いて撮る。画像は account-<幅>-<明暗>.png（444・883・1440 を明暗で）。

/** 1 つの大きさを撮って確かめる。違う点を出し、1 つでもあれば false を返す。 */
export async function panel2AccountShots({ browser, scene, origin, addStub, out, shot, size }) {
  const { width, height, colorScheme, options } = size;
  const wrong = [];
  const errors = [];
  const name = `account-${width}-${colorScheme}.png`;
  const context = await browser.newContext({ viewport: { width, height }, colorScheme, ...options });
  const page = await context.newPage();
  page.on("pageerror", (error) => errors.push(error.message));
  await addStub(page, { scope: scene.scope, payloads: structuredClone(scene.payloads) });
  try {
    await page.goto(`${origin}/r/${scene.scope}?view=inbox`, { waitUntil: "load" });
    await page.waitForSelector("#acctbtn", { state: "attached" });
    if (!(await page.evaluate(() => document.documentElement.classList.contains("den-dock")))) {
      await page.click("#drawerBtn");
      await page.waitForTimeout(400);
    }
    await page.click("#acctbtn");
    await page.waitForSelector("#acctmenu:not([hidden])");
    await page.click("#openAccount");
    await page.waitForFunction(() => document.querySelectorAll("#account [data-profile]").length === 3);
    await page.evaluate(() => document.fonts.ready);
    // 開いたときに「‹」に移るフォーカスの輪を出さずに撮る
    await page.evaluate(() => document.activeElement?.blur());
    await page.mouse.move(width - 5, height - 5);
    await page.waitForTimeout(300);
    const m = await page.evaluate(() => {
      const body = document.getElementById("accountBody");
      const over = [document.documentElement, body].filter((el) => el && el.scrollWidth - el.clientWidth > 1).map((el) => el.id || el.tagName).join();
      const z = document.documentElement.currentCSSZoom || 1;
      const right = (el) => Math.round(el.getBoundingClientRect().right / z);
      const team = document.querySelector("#account section[data-account^=team] h3 span:last-child");
      const card = document.querySelector("#account section [data-testid=card]");
      return { over, team: team ? right(team) : null, card: card ? right(card) : null };
    });
    if (m.over) wrong.push(`横スクロール ${m.over}`);
    // 「Team」は、カードの中の行の字と同じく、カードの右端から 16px 内にそろえる
    if (m.team === null || m.card === null || Math.abs(m.card - 16 - m.team) > 1) wrong.push(`「Team」の右端がカードの字にそろわない: ${JSON.stringify(m)}`);
    await shot(page, name);
  } catch (error) {
    await page.screenshot({ path: `${out}/account-${width}-${colorScheme}-stuck.png` }).catch(() => {});
    wrong.push(error.message.split("\n").slice(0, 3).join(" "));
  }
  await context.close();
  const fine = errors.length === 0 && wrong.length === 0;
  console.log(`${fine ? "ok  " : "FAIL"} account-${width}-${colorScheme}${wrong.length ? ` ${wrong.join("; ")}` : ""}${errors.length ? ` エラー: ${errors.join("; ")}` : ""}`);
  return fine;
}
