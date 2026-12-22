// コンソール（console/。#1343）のリポジトリの画面（#1354。console/ReposView.tsx）と「ひと眠り（全員）」を撮って確かめる。jobs.mjs から呼ぶ。
// 場面は scenes.mjs の reposScene・supportScene と、shots-repos.mjs の代用品のリポジトリ（fakeRepos・SEED）。/r/den?view=repos を開いて操作し、形ごとに撮る。
// 要素は、クラスの名前でなく id・data-testid・role で探す。画像は repos-<幅>-<明暗>-<形>.png・nap-all-<幅>-<明暗>-<形>.png。
//   repos（360・444・883・1440）: list（開いた形）・end（列を並べる幅で横に送り切った形）・edit（momy の設定）・add（追加）・cloning（追加でクローンしている間）・scan（探した結果）
//   nap-all（444・1440）: menu（「⋯」のメニュー）・confirm（確かめ）
// 確かめること: スイッチ・保存・追加・ひと眠りを素早く 2 度押しても 1 回だけ送る、送ったもの、閉じた後の失敗は知らせに出す、開いたときのフォーカス、閉じて戻ったフォーカスに枠を出さない
import { toastsGone } from "./clock.mjs";
import { ringOn } from "./focus.mjs";
import { NAP_ALL_SIZES, REPO_SIZES, SEED, fakeRepos } from "./shots-repos.mjs";

/** 撮る大きさ（明暗とも）。 */
export const PANEL2_REPO_SIZES = ["light", "dark"].flatMap((colorScheme) => REPO_SIZES.map((s) => ({ ...s, colorScheme })));
export const PANEL2_NAP_ALL_SIZES = ["light", "dark"].flatMap((colorScheme) => NAP_ALL_SIZES.map((s) => ({ ...s, colorScheme })));

/** リポジトリのカードの並び、カード、シート（ダイアログ）、「⋯」のメニュー。 */
/** 押せなくてもよい操作（素早く 2 度押す 2 度目など）を待つ上限。押す物が外れたら、それ以上待たない。 */
const TRY_MS = 1000;
const LIST = "[data-testid=repo-list]", CARD = "[data-testid=repo-card]", DIALOG = "[data-testid=dialog], [data-testid=sheet]", MENU = "[role=menu][aria-label=そのほかの操作]";

/** リポジトリの画面の 1 つの大きさを撮って確かめる。steps(page, shoot, wrong) が操作して撮る。違う点を出し、1 つでもあれば false を返す。 */
async function run({ browser, scene, origin, addStub, out, shot, size, kind, steps }) {
  const { width, height, colorScheme, options } = size;
  const wrong = [];
  const errors = [];
  const name = (what) => `${kind}-${width}-${colorScheme}-${what}.png`;
  const context = await browser.newContext({ viewport: { width, height }, colorScheme, ...options });
  const page = await context.newPage();
  page.on("pageerror", (error) => errors.push(error.message));
  await addStub(page, { scope: scene.scope, payloads: scene.payloads, storage: scene.storage, client: scene.client }, () => page.addInitScript(fakeRepos, SEED));
  let last = null;
  const shoot = async (what) => {
    await page.mouse.move(width - 5, height - 5);
    await page.evaluate(() => document.fonts.ready);
    await shot(page, name(what));
    last = what;
  };
  try {
    await page.goto(`${origin}/r/${scene.scope}?view=repos`, { waitUntil: "load" });
    await page.waitForFunction(({ card, list }) => document.querySelectorAll(card).length > 0 && /分前/.test(document.querySelector(list)?.textContent ?? ""), { card: CARD, list: LIST });
    await page.waitForTimeout(300);
    await steps(page, shoot, wrong);
  } catch (error) {
    // どこで止まったかを、最後に撮った形で添え、止まった形も撮っておく
    await page.screenshot({ path: `${out}/${name("stuck")}` }).catch(() => {});
    wrong.push(`${last ?? "開く"} の後: ${error.message.split("\n")[0]}`);
  }
  await context.close();
  const fine = errors.length === 0 && wrong.length === 0;
  console.log(`${fine ? "ok  " : "FAIL"} ${kind}-${width}-${colorScheme}${wrong.length ? ` ${wrong.join("; ")}` : ""}${errors.length ? ` エラー: ${errors.join("; ")}` : ""}`);
  return fine;
}

/** シートかダイアログを開くまで待つ。 */
const opened = (page) => page.waitForSelector(DIALOG).then(() => page.waitForTimeout(400));
const closed = (page) => page.waitForSelector(DIALOG, { state: "detached" }).then(() => page.waitForTimeout(200));
const calls = (page, tool) => page.evaluate((t) => window.__repoCalls.filter((c) => c.tool === t).map((c) => c.input), tool);
/** トースト（React Aria の「操作の結果」の領域）に、want を含むものが出るまで待ち、出ている文を返す。出なければ、出ている文（なければ null）。 */
const toastText = async (page, want) => {
  const now = () => page.evaluate(() => [...document.querySelectorAll("[role=region][aria-label=操作の結果] [role=alertdialog]")].map((el) => el.textContent.trim()).join(" / ") || null);
  await page.waitForFunction((w) => [...document.querySelectorAll("[role=region][aria-label=操作の結果] [role=alertdialog]")].some((el) => el.textContent.includes(w)), want, { timeout: 5000 }).catch(() => {});
  return now();
};

/** リポジトリの画面を撮る（repos）。 */
export function panel2ReposShots(arg) {
  const wide = arg.size.wide;
  return run({
    ...arg,
    kind: "repos",
    async steps(page, shoot, wrong) {
      await shoot("list");
      if (wide) {
        await page.evaluate((sel) => { document.querySelector(sel).scrollLeft = 1e5; }, LIST);
        await page.waitForTimeout(200);
        await shoot("end");
        await page.evaluate((sel) => { document.querySelector(sel).scrollLeft = 0; }, LIST);
      }

      // スイッチ。素早く 2 度押しても turn_on は 1 回だけ送り、押した先の形にする
      const sw = page.locator("[data-testid=repo-person][data-id=dotfiles] label");
      await sw.scrollIntoViewIfNeeded();
      await page.evaluate(() => { window.__repoHold.turn_on = true; });
      await sw.click();
      await sw.click({ force: true });
      await page.waitForTimeout(200);
      const on = await page.getByRole("switch", { name: "dotfiles", exact: true }).isChecked();
      if (!on) wrong.push("オンにしている間に、押した先の形にならない");
      await page.evaluate(() => window.__repoRelease("turn_on"));
      await page.waitForFunction(() => document.querySelector("[data-testid=repos-live]")?.textContent.trim() === "オンライン 6");
      if (JSON.stringify(await calls(page, "turn_on")) !== JSON.stringify([{ id: "dotfiles" }])) wrong.push(`turn_on の送り方が違う: ${JSON.stringify(await calls(page, "turn_on"))}`);
      await sw.click();
      await page.waitForFunction(() => document.querySelector("[data-testid=repos-live]")?.textContent.trim() === "オンライン 5");
      // 上限で断られたら元に戻り、理由を知らせる
      await page.evaluate(() => { window.__repoRefuse.turn_on = { code: "tool_error", message: "同時にオンにできるのは 10 人までです。" }; });
      await sw.click();
      const t = await toastText(page, "同時に");
      if (!t?.includes("同時にオンにできるのは 10 人までです。")) wrong.push(`断られた知らせが違う: ${t}`);
      await page.evaluate(() => { window.__repoRefuse = {}; });
      await page.locator(CARD).first().scrollIntoViewIfNeeded();
      // 知らせが消えるまで待つ（次の形に重ねて撮らない）
      await toastsGone(page);

      // 設定
      const edit = "[data-testid=repo-card][data-repo=momy] [data-testid=repo-edit]";
      await page.locator(edit).scrollIntoViewIfNeeded();
      await page.click(edit);
      await opened(page);
      const focused = await page.evaluate(() => document.activeElement?.closest("[role=dialog]") === document.activeElement);
      if (!focused) wrong.push("設定を開いたときのフォーカスがシートにない");
      await shoot("edit");
      await page.getByLabel("絵文字").fill("🌉");
      await page.getByRole("radio", { name: "library" }).click();
      const save = page.getByTestId("repo-save");
      await save.click();
      // 2 度目は、閉じて外れていれば押さない（待たない）
      await save.click({ force: true, timeout: TRY_MS }).catch(() => {});
      await closed(page);
      const edited = await calls(page, "edit_repo");
      if (JSON.stringify(edited) !== JSON.stringify([{ name: "momy", emoji: "🌉", display_name: "", group: "library", merge_branches: [] }])) wrong.push(`edit_repo の送り方が違う: ${JSON.stringify(edited)}`);
      const em = await page.$eval("[data-testid=repo-card][data-repo=momy]", (el) => el.firstElementChild.firstElementChild.textContent);
      if (em !== "🌉") wrong.push(`保存した絵文字がカードに出ない: ${em}`);

      // 追加。保存先はリポジトリ名から入れる
      await page.click("#repoAddOpen");
      await opened(page);
      // 開いたときは、欄にフォーカスを置かない（枠をフォーカスの色にしない）
      const at = await page.evaluate(() => (document.activeElement?.matches("input, textarea") ? document.activeElement.outerHTML.slice(0, 80) : null));
      if (at) wrong.push(`追加を開いたら欄にフォーカスがある: ${at}`);
      await page.getByLabel("GitHub のリポジトリ").fill("cognitom/hissue");
      // 欄から離す。ダイアログは、フォーカスを外へ出すと欄に戻すので、ダイアログそのものにフォーカスを移す（開いたときと同じ）
      await page.evaluate(() => {
        const el = document.activeElement;
        const box = el.closest("[role=dialog]");
        el.blur();
        box?.focus();
      });
      await shoot("add");
      await page.evaluate(() => { window.__repoHold.add_repo = true; });
      const submit = page.getByTestId("repo-add-submit");
      await submit.click();
      await submit.click({ force: true, timeout: TRY_MS }).catch(() => {});
      await page.waitForTimeout(300);
      await shoot("cloning");
      await page.evaluate(() => window.__repoRelease("add_repo"));
      await closed(page);
      const added = await calls(page, "add_repo");
      if (JSON.stringify(added) !== JSON.stringify([{ repo: "cognitom/hissue", dir: "~/projects/hissue" }])) wrong.push(`add_repo の送り方が違う: ${JSON.stringify(added)}`);
      await page.waitForSelector("[data-testid=repo-card][data-repo=hissue]", { timeout: 5000 }).catch(() => wrong.push("追加したリポジトリのカードが出ない"));
      const tail = await page.$$eval(CARD, (els) => els.at(-1)?.dataset.repo);
      if (tail !== "hissue") wrong.push(`追加したカードが後ろにない: ${tail}`);
      // 閉じた後に失敗したら、知らせに出す
      await page.click("#repoAddOpen");
      await opened(page);
      await page.getByLabel("GitHub のリポジトリ").fill("cognitom/hissue");
      await page.evaluate(() => { window.__repoHold.add_repo = true; });
      await page.getByTestId("repo-add-submit").click();
      await page.waitForTimeout(200);
      await page.keyboard.press("Escape");
      await closed(page);
      await page.evaluate(() => window.__repoRelease("add_repo"));
      const t2 = await toastText(page, "短縮名");
      if (!t2?.includes("短縮名 hissue はすでにあります")) wrong.push(`閉じた後の追加の失敗が知らせに出ない: ${t2}`);

      // スキャン（1 列の幅では「⋯」のメニューから）。追加の知らせが消えてから開く
      await toastsGone(page);
      if (!wide) {
        await page.click("#reposMore");
        await page.getByRole("menuitem", { name: "スキャン" }).click();
      } else await page.click("#repoScanOpen");
      await opened(page);
      await page.getByTestId("repo-scan-go").click();
      await page.waitForFunction(() => /見つかった/.test(document.body.textContent));
      await page.waitForTimeout(300);
      await shoot("scan");
    },
  });
}

/** 「ひと眠り（全員）」を撮る（nap-all）。 */
export function panel2NapAllShots(arg) {
  return run({
    ...arg,
    kind: "nap-all",
    async steps(page, shoot, wrong) {
      await page.click("#reposMore");
      await page.waitForSelector(MENU);
      await page.waitForTimeout(200);
      await shoot("menu");
      // 開いたときに項目を塗らない
      const lit = await page.$$eval("[role=menuitem][data-focused]", (els) => els.length);
      if (lit) wrong.push("メニューを開いたときに項目を塗っている");
      await page.getByRole("menuitem", { name: "ひと眠り（全員）" }).click();
      await opened(page);
      await shoot("confirm");
      // Esc で閉じ、「⋯」にフォーカスを戻す（何も呼ばない）
      await page.keyboard.press("Escape");
      await closed(page);
      const r = await page.evaluate(() => ({ focused: document.activeElement?.id, called: window.__calls.some((c) => c.tool === "ask_nap_all") }));
      if (r.focused !== "reposMore" || r.called) wrong.push(`確かめを閉じた後の形が違う: ${JSON.stringify(r)}`);
      // フォーカスが戻っても、押す所に枠を出さない（#1435）。キーで開いたメニューを Esc で閉じて戻ったときも
      const ring1 = await ringOn(page);
      if (ring1) wrong.push(`確かめを閉じて戻った「⋯」に枠が出ている: ${ring1}`);
      await page.keyboard.press("Enter");
      await page.waitForSelector(MENU);
      await page.keyboard.press("ArrowDown");
      await page.keyboard.press("Escape");
      await page.waitForSelector(MENU, { state: "detached" });
      const ring2 = await ringOn(page);
      if (ring2) wrong.push(`メニューを閉じて戻った「⋯」に枠が出ている: ${ring2}`);
      // 素早く 2 度押しても 1 回だけ頼む
      await page.click("#reposMore");
      await page.getByRole("menuitem", { name: "ひと眠り（全員）" }).click();
      await opened(page);
      const go = page.getByTestId("nap-all-go");
      await go.dblclick({ timeout: TRY_MS }).catch(() => {});
      await closed(page);
      const t = await toastText(page, "ひと眠りの声");
      const sent = await page.evaluate(() => window.__calls.filter((c) => c.tool === "ask_nap_all").length);
      if (sent !== 1) wrong.push(`ask_nap_all を ${sent} 回送った`);
      if (!t?.includes("人にひと眠りの声をかけました")) wrong.push(`頼んだ知らせが違う: ${t}`);
    },
  });
}
