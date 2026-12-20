// コンソールのリポジトリの画面のイシューの一覧（#1350）を撮って確かめる。jobs.mjs から呼ぶ。
// 場面は scenes.mjs の repoIssuesScene。/r/shop を開いて操作して撮り、一覧の行の並び、マージ権のスイッチ、「外から」のシート、「完了」の読み足し、1 列での列の動きを確かめる。
// 要素は、クラスの名前でなく id・data-testid・role で探す。
// 画像は issues-<幅>-<明暗>-<形>.png。
//   list（列を並べる幅では #55 を選んだ形）・merge（マージ権を設定している形）・end（一番下までスクロールした形）・ext（「外から」のシート）・done（「完了」）・find（「完了」の探す欄を開いた形）・found（件名で絞った形）
//   444 では issue（下のスイッチでイシューの列へ動かした形）も

/** 一覧の行の並びと、キューの行のスイッチを測る。 */
const measure = (page) => page.evaluate(() => {
  const text = (el) => el.textContent.replace(/\s+/g, "");
  const list = document.getElementById("repoIssues");
  const lis = list ? [...list.querySelectorAll("li")] : [];
  const key = (li) => {
    const b = li.querySelector("button, [data-static]");
    return b ? (/#\d+/.exec(b.textContent)?.[0] ?? "?") : text(li);
  };
  return {
    rows: lis.map(key).join("|"),
    switches: [...(list?.querySelectorAll("[role=switch]") ?? [])].map((s) => `${/#\d+/.exec(s.getAttribute("aria-label") ?? s.closest("li")?.textContent ?? "")?.[0]}:${s.getAttribute("aria-checked") ?? String(s.checked)}`).join(),
  };
});

/** イシューの一覧を撮る。違う点を出し、1 つでもあれば false を返す。 */
export async function panel2IssuesShots({ browser, scene, origin, addStub, shot, size }) {
  const { width, height, colorScheme, options } = size;
  const one = width === 444;
  const picked = one ? "" : "&issue=55";
  const wrong = [];
  const errors = [];
  const name = (what) => `issues-${width}-${colorScheme}-${what}.png`;
  const base = `/r/${scene.scope}`;
  const context = await browser.newContext({ viewport: { width, height }, colorScheme, ...options });
  const page = await context.newPage();
  page.on("pageerror", (error) => errors.push(error.message));
  await addStub(page, { scope: scene.scope, payloads: scene.payloads });
  const got = {};
  const shoot = async (what) => {
    await page.mouse.move(width - 5, 5);
    await page.evaluate(() => document.fonts.ready);
    got[what] = await measure(page);
    await shot(page, name(what));
  };
  const has = (t) => page.waitForFunction((t) => document.getElementById("repoIssues")?.textContent.includes(t), t);
  try {
    await page.goto(`${origin}${base}?view=issues${picked}`, { waitUntil: "load" });
    await has("bun test が失敗");
    await page.waitForTimeout(300);
    await shoot("list");

    // マージ権の設定。キューの行の右端にスイッチ、ほかの行は薄くして押せない。スイッチを押すと、受け持ちの人格のマージ権に足す
    await page.click("#mergeEdit");
    await page.waitForSelector("#mergeEditDone");
    await page.waitForTimeout(200);
    await shoot("merge");
    // React Aria のスイッチは、role="switch" の入力を隠して置き、外側の label を押させる
    await page.locator("label", { has: page.getByRole("switch", { name: /^#54 のマージ権/ }) }).click();
    await page.waitForTimeout(200);
    const sent = await page.evaluate(() => JSON.stringify(window.__calls.filter((c) => c.tool === "set_merge").map((c) => c.input)));
    if (sent !== `[{"id":"${scene.scope}","add_issue":54}]`) wrong.push(`スイッチで送った set_merge が違う: ${sent}`);
    const on = await page.getByRole("switch", { name: /^#54 のマージ権/ }).isChecked();
    if (!on) wrong.push("押したスイッチがオンにならない");
    if (got.merge.switches !== scene.mergeSwitches.join()) wrong.push(`キューの行のスイッチが違う: ${got.merge.switches}`);
    await page.waitForTimeout(200);
    await page.click("#mergeEditDone");
    await page.waitForSelector("#mergeEdit");

    // 一番下まで。1 列では、「外から」の行を出したら下のスイッチを隠す
    await page.$eval("#repoIssues", (el) => { el.scrollTop = el.scrollHeight; });
    await page.waitForTimeout(400);
    await shoot("end");

    // 「外から」のシート
    await page.click("#extOpen");
    await page.waitForSelector("#extSheet");
    await page.waitForTimeout(400);
    await shoot("ext");
    // シートを開いたまま鍵を押すと、シートを閉じてマージ権の設定に入り、そのまま続く
    await page.click("#mergeEdit");
    await page.waitForFunction(() => !document.getElementById("extSheet"));
    await page.waitForTimeout(500);
    if (!(await page.$("#mergeEditDone"))) wrong.push("シートを開いたまま鍵を押すと、マージ権の設定がすぐ切れる");
    else await page.click("#mergeEditDone");
    await page.waitForSelector("#mergeEdit");

    // 「完了」。選んだものはそのままで、アドレスに一覧を載せる
    await page.getByRole("radio", { name: "完了" }).click();
    await has("#51");
    await page.waitForTimeout(300);
    await shoot("done");
    // 🔍 で探す欄を開き、欄にフォーカスを置く。件名の一部で絞ると、日付の小見出しを外して合う行だけ。まだ読んでいない古い issue も番号で見つかる。✕ で閉じると字も消える
    const rowsNow = () => page.$$eval("#repoIssues li", (lis) => lis.map((li) => /#\d+/.exec(li.querySelector("button")?.textContent ?? "")?.[0] ?? li.textContent.trim()).join("|"));
    await page.click("#doneFindOpen");
    await page.waitForSelector("#doneFind");
    if (!(await page.$eval("#doneFind", (el) => el === document.activeElement))) wrong.push("🔍 を押しても、探す欄にフォーカスがない");
    await page.waitForTimeout(200);
    await shoot("find");
    await page.fill("#doneFind", "送料");
    await page.waitForFunction(() => document.querySelectorAll("#repoIssues li").length === 2, null, { timeout: 3000 }).catch(() => {});
    if ((await rowsNow()) !== "#48|#47") wrong.push(`件名で絞った並びが違う: ${await rowsNow()}`);
    await page.waitForTimeout(200);
    await shoot("found");
    await page.fill("#doneFind", `#${scene.oldNumber}`);
    const old = await page.waitForFunction((n) => [...document.querySelectorAll("#repoIssues li button")].map((b) => /#\d+/.exec(b.textContent)?.[0]).join() === `#${n}`, scene.oldNumber, { timeout: 5000 }).then(() => true, () => false);
    if (!old) wrong.push(`まだ読んでいない古い #${scene.oldNumber} だけが残らない: ${await rowsNow()}`);
    // 探している間に issue と PR のリビジョンが変わったら、探すための分は 1 ページ目から読み直し、続きを読み足して同じ行を見つける
    const sentBefore = await page.evaluate(() => window.__calls.filter((c) => c.tool === "list_closed_issues").length);
    await page.evaluate(() => window.__reopen(48));
    await page.waitForFunction((n) => window.__calls.filter((c) => c.tool === "list_closed_issues").length > n, sentBefore, { timeout: 5000 }).catch(() => {});
    const again = await page.waitForFunction((n) => [...document.querySelectorAll("#repoIssues li button")].map((b) => /#\d+/.exec(b.textContent)?.[0]).join() === `#${n}` && !document.querySelector("#repoIssues [role=status]"), scene.oldNumber, { timeout: 5000 }).then(() => true, () => false);
    if (!again) wrong.push(`リビジョンが変わった後、探していた #${scene.oldNumber} が残らない: ${await rowsNow()}`);
    // 読み直しは、探すための分の 1 ページ目からで、読んだ全ページを読み直さない（1 ページ目から読んだのは、ふだんの一覧と合わせて 2 回だけ）
    const firsts = await page.evaluate((n) => window.__calls.filter((c) => c.tool === "list_closed_issues").slice(n).filter((c) => c.input.before === undefined).map((c) => c.input.limit).sort().join(), sentBefore);
    if (firsts !== "30,50") wrong.push(`リビジョンが変わった後の、1 ページ目からの読み直しが違う: ${firsts}`);
    await page.click("#doneFindClose");
    await page.waitForFunction(() => !document.getElementById("doneFind"));
    await page.click("#doneFindOpen");
    if ((await page.inputValue("#doneFind")) !== "") wrong.push("閉じて開き直しても、入れた字が残る");
    if (!(await page.$eval("#doneFind", (el) => el === document.activeElement))) wrong.push("開き直しても、探す欄にフォーカスがない");
    // Esc でも閉じる
    await page.keyboard.press("Escape");
    const shut = await page.waitForFunction(() => !document.getElementById("doneFind"), null, { timeout: 3000 }).then(() => true, () => false);
    if (!shut) wrong.push("Esc で探す欄が閉じない");
    // 探すのをやめたら、ふだんの一覧は 1 ページ目のちょうど 30 件（探すために読んだ分を入れない）
    const rowCount = () => page.$$eval("#repoIssues li button", (els) => els.length);
    const pageOne = () => page.waitForFunction(() => document.querySelectorAll("#repoIssues li button").length === 30, null, { timeout: 3000 }).then(() => true, () => false);
    if (!(await pageOne())) wrong.push(`探すのをやめた後の「完了」が 1 ページ目の 30 件でない: ${await rowCount()}`);
    // 探して全部を読んだまま別のリポジトリに替え、戻っても 30 件で、探す欄は閉じている
    await page.click("#doneFindOpen");
    await page.fill("#doneFind", `#${scene.oldNumber}`);
    await page.waitForFunction((n) => [...document.querySelectorAll("#repoIssues li button")].map((b) => /#\d+/.exec(b.textContent)?.[0]).join() === `#${n}`, scene.oldNumber, { timeout: 5000 }).catch(() => {});
    await page.evaluate(() => {
      history.pushState(null, "", "/r/blog?view=issues&list=done");
      dispatchEvent(new PopStateEvent("popstate"));
    });
    await page.waitForFunction(() => location.pathname === "/r/blog");
    await page.waitForTimeout(300);
    await page.goBack();
    await page.waitForFunction((p) => location.pathname === p, base);
    if (await page.$("#doneFind")) wrong.push("リポジトリを替えて戻っても、探す欄が開いたまま");
    if (!(await pageOne())) wrong.push(`リポジトリを替えて戻った「完了」が 1 ページ目の 30 件でない: ${await rowCount()}`);
    // 探して全部読んだので、読み込み直して、読み足しを 1 ページ目から確かめる
    await page.reload({ waitUntil: "load" });
    await has("#51");
    await page.waitForTimeout(300);
    // 下端に近づくたびに読み足し、全部読んだら止まる
    const count = () => page.$$eval("#repoIssues li button", (els) => els.length);
    for (let i = 0; i < 5 && (await count()) < scene.doneCount; i++) {
      const was = await count();
      await page.$eval("#repoIssues", (el) => { el.scrollTop = el.scrollHeight; });
      await page.waitForFunction((n) => document.querySelectorAll("#repoIssues li button").length > n, was, { timeout: 5000 }).catch(() => {});
    }
    if ((await count()) !== scene.doneCount) wrong.push(`「完了」を最後まで読み足せない: ${await count()}`);
    // 開き直された issue は、読み足した分を残したまま外れる
    await page.evaluate(() => window.__reopen(47));
    await page.waitForFunction((n) => document.querySelectorAll("#repoIssues li button").length < n, scene.doneCount, { timeout: 5000 }).catch(() => {});
    if ((await count()) !== scene.doneCount - 1) wrong.push(`開き直された後の「完了」の件数が違う: ${await count()}`);
    await page.getByRole("radio", { name: "プラン" }).click();
    await has("bun test が失敗");

    if (one) {
      // 下のスイッチで、一覧の右に並べた #53 の列へ動かす。戻ると一覧に戻る
      await page.click("#issueTab-issue");
      await page.waitForFunction(() => new URLSearchParams(location.search).get("issue") === "53");
      await page.waitForTimeout(800);
      await shoot("issue");
      const strip = () => page.$eval("[data-testid=issue-strip]", (el) => Math.round(el.scrollLeft / (el.children[1].offsetLeft - el.children[0].offsetLeft)));
      if ((await strip()) !== 1) wrong.push(`イシューの列へ動かない: ${await strip()}`);
      await page.goBack();
      await page.waitForFunction(() => !new URLSearchParams(location.search).has("issue"));
      await page.waitForTimeout(800);
      if ((await strip()) !== 0) wrong.push(`戻っても一覧へ動かない: ${await strip()}`);
      // 一覧から左へ払って止まったら、右に並べた番号を開く。右へ払って一覧に止まったら、一覧に戻る
      await page.$eval("[data-testid=issue-strip]", (el) => el.scrollTo({ left: el.children[1].offsetLeft - el.children[0].offsetLeft, behavior: "instant" }));
      const opened = await page.waitForFunction(() => new URLSearchParams(location.search).get("issue") === "53", null, { timeout: 3000 }).then(() => true, () => false);
      if (!opened) wrong.push("左へ払っても、右に並べた番号を開かない");
      await page.waitForTimeout(300);
      await page.$eval("[data-testid=issue-strip]", (el) => el.scrollTo({ left: 0, behavior: "instant" }));
      const closed = await page.waitForFunction(() => !new URLSearchParams(location.search).has("issue"), null, { timeout: 3000 }).then(() => true, () => false);
      if (!closed) wrong.push("右へ払って一覧に止まっても、一覧に戻らない");
      const tab = await page.$eval("#issueTab-list", (el) => el.getAttribute("aria-selected"));
      if (tab !== "true") wrong.push("一覧に戻っても「一覧」のタブを選ばない");
    }
  } catch (error) {
    wrong.push(error.message.split("\n")[0]);
  }
  await context.close();
  if (got.list && got.list.rows !== scene.rows.map((r) => r.replace(/\s+/g, "")).join("|")) wrong.push(`並びが違う: ${got.list.rows}`);
  const fine = errors.length === 0 && wrong.length === 0;
  console.log(`${fine ? "ok  " : "FAIL"} issues-${width}-${colorScheme}${wrong.length ? ` ${wrong.join("; ")}` : ""}${errors.length ? ` エラー: ${errors.join("; ")}` : ""}`);
  return fine;
}
