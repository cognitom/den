// ガイド（docs/guide/）の画像を撮る（#677・#689）。jobs.mjs から呼ぶ。
// 明るい画面で撮り、前に撮ったものと比べずに毎回 .shots/guide-<ページ>.png に書く（save）。撮った画像は docs/guide/images/ に同じ名前でコピーして commit する。
// memory は、会議の画面（shots-meeting.mjs の代用品）を毎週の会議と場面の共有のメモリ（scenes.mjs の guideScene の memory）で開く。
// repos・issues・members・records・merge は、「リポジトリ」「イシュー」「担当」の画面を書き出しの場面（scenes.mjs の mockScenes）と同じ開き方で開く（GUIDE_REPO）。
// home は、コンソールのホームを開く（guide-home.png）。
// home・issues・members・records・merge の記録とログは、ガイドだけの見本のデータ（guide-story.mjs。例のチームの半日の流れ）。書き出しの場面のデータは変えない。
import { MEETINGS, RULES, fakeMeeting } from "./shots-meeting.mjs";
import { fakeTransport } from "./fake-den.mjs";
import { homeData, homeStub } from "./shots-home.mjs";
import { LARGE_SCREEN, mockScenes } from "./scenes.mjs";
import { guideHomeStory, guideStoryScenes } from "./guide-story.mjs";

// den 自身の話の文を、例のチーム（🛒 shop・📝 blog・🔌 api）の話に替える。issue と PR の番号は、ガイドとモックアップのイシューの一覧
// （scenes.mjs の guideWork）にそろえる: den#618 → shop#54（注文の確認メールに送料を載せる）、den#621 → shop#55（クーポンの割引）とその PR #622 → #98。
// api#88 と PR #90・#91 は api の #12 と PR #13・#14 にする（shop の #90・#91 と重ねない）。テストのコマンドは npm test
export const GUIDE_HOME_TEXT = [
  ["SSH の形の clone の URL からもリポジトリを owner/repo で取る", "注文の確認メールに送料を載せる"],
  // 人格どうしのメッセージは、ほかのガイドの画像と同じ普段の調子にする（#1018）
  ["#618 を polar に任せました。SSH の URL からも owner/repo を取ってください。", "#618 を polar に任せたよ。確認メールに送料の行を足してほしい。"],
  ["#618 の bun test が 2 件落ちています。見てもらえますか。", "#618 の npm test が 2 件落ちてる。見てもらえる？"],
  ["ありがとう。PR を出したら知らせてください。", "ありがとう。PR を出したら教えて。"],
  ["#88 の祝日の表を 2027 年分まで足しました。other/lib#7 の形にそろえています。PR #91 と #5 は閉じました。", "#88 の祝日の表を 2027 年分まで足したよ。other/lib#7 の形にそろえてある。PR #91 と #5 は閉じた。"],
  ["質問の選択肢に人格のおすすめを 1 つ付けられるようにし、盤で枠と「おすすめ」で示す", "クーポンの割引を合計に反映する"],
  ["聞き直しで recommend を外すと、前の番号が残る", "割引の後の額が、カートと確認の画面で違う"],
  ["選択肢が 1 つのとき recommend を付けられる", "割引の計算を部品に分ける"],
  ["選択肢が 1 つなら質問にしない", "今回の範囲で十分"],
  ["おすすめの枠がダークで細く見える", "スマホで割引の行が折り返す"],
  ["#618 の fixture の URL は SSH の形にもそろえますか", "#618 の送料は、税込みで出しますか"],
  ["\"そろえる\"", "\"税込みで出す\""],
  ["\"HTTPS のまま\"", "\"税抜きで出す\""],
  ["fixture の URL が古いままでした。直して push しました。", "送料の表が古いままだった。直して push したよ。"],
  ["PR #622 の見た目を撮って見ました。直す点はありません。", "PR #622 の割引の計算を読んだよ。直す所はなさそう。"],
  ["#621 の PR #622 の見た目のレビューをお願いします。", "#621 の PR #622 のレビューをお願い。"],
  ["panel/questions.js", "src/coupon.ts"],
  ["test/questions.test.ts", "test/coupon.test.ts"],
  ["src/questions.ts", "src/cart.ts"],
  ["src/repos.ts", "src/shipping.ts"],
  ["test/queue.test.ts", "test/shipping.test.ts"],
  ["bun test", "npm test"],
  // サポートが書いたメモリのファイル名（den の実在のメモリの名前を、例のメモリの名前にする）
  ["no-delivery-caveat.md", "test-first.md"],
];
/** issue と PR の番号の置き換え（[元, 先]）。 */
const GUIDE_HOME_NUMBERS = [[618, 54], [621, 55], [622, 98], [88, 12], [90, 13], [91, 14]];

/**
 * ホームの場面のデータ（shots-home.mjs の homeData）を、ガイドとモックアップのチームにする。den → 🛒 shop（担当のサブ → 調査担当、バグ → レビュー）、
 * polar → 📝 blog（🔌 api はそのまま）。枝の名前は fix/<番号>。アプリの den（「den を再起動した」など）、記録のタグ（"den"）、
 * den の設定の置き場（~/.config/den/）は替えない。dotfiles は外す。モックアップ（shots-mock.mjs）のホームが使う（ガイドの画像は guide-story.mjs の guideHomeStory）。
 */
export function guideHomeData(now) {
  let text = JSON.stringify(homeData(now));
  for (const [from, to] of GUIDE_HOME_TEXT) text = text.replaceAll(from, to);
  for (const [from, to] of GUIDE_HOME_NUMBERS) text = text.replace(new RegExp(`(?<![\\w.])${from}(?![\\w.])`, "g"), String(to));
  const KEEP = "\u0000config";
  text = text
    .replaceAll(".config/den/", `.${KEEP}/`)
    .replaceAll("polar/", "fix/")
    .replaceAll("polar", "blog")
    .replaceAll("cognitom", "example-user")
    .replaceAll("🐧", "📝")
    .replaceAll("🦊", "🛒")
    .replaceAll("den--サブ", "shop--調査担当")
    .replaceAll("den--バグ", "shop--レビュー")
    .replaceAll('"role":"サブ"', '"role":"調査担当"')
    .replaceAll('"role":"バグ"', '"role":"レビュー"')
    .replaceAll("den/サブ", "shop/調査担当")
    .replaceAll("den/バグ", "shop/レビュー")
    .replaceAll('"den--', '"shop--')
    .replace(/"(id|repo|display_name|from|to|peer|persona|from_persona|to_persona|owner)":"den"/g, '"$1":"shop"')
    .replaceAll("example/den", "example/shop")
    .replaceAll("~/projects/den", "~/projects/shop")
    .replace(/(^|[^a-z])den\//g, "$1shop/")
    .replaceAll(`.${KEEP}/`, ".config/den/");
  const data = JSON.parse(text);
  data.personas = data.personas.filter((p) => p.id !== "dotfiles");
  return data;
}

/** 明るい画面で name.png を 1 枚撮る。open(page) は、ページを開いて撮る形にするまでの操作。例の名前でない名前（strangers）が残っていれば NG にする。 */
async function guideImage({ browser, save, name, context: options, strangers, open }) {
  const context = await browser.newContext({ deviceScaleFactor: 2, colorScheme: "light", hasTouch: false, ...options });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const wrong = [];
  try {
    await open(page);
    await page.evaluate(() => document.fonts.ready);
    await page.waitForTimeout(250);
    const names = await page.evaluate(() => document.body.innerText);
    for (const n of strangers) if (names.includes(n)) wrong.push(`例の名前でない名前が残っている: ${n}`);
    await page.mouse.move(0, 0);
    await save(page, `${name}.png`);
  } catch (error) {
    wrong.push(error.message.split("\n")[0]);
  }
  await context.close();
  const bad = [...wrong, ...errors.map((e) => `ページのエラー: ${e}`)];
  console.log(`${bad.length ? "NG" : "ok"}   ${name}${bad.map((w) => `\n     ${w}`).join("")}`);
  return bad.length === 0;
}

/** ガイドのホーム（guide-home.png）を、PC の幅（1440×960）で撮る。origin はコンソールのページのサーバー。 */
export const guideHome = ({ browser, origin, save }) => guideImage({
  browser, save, name: "guide-home", context: { viewport: LARGE_SCREEN, screen: LARGE_SCREEN }, strangers: ["polar", "cognitom", "🦊"],
  async open(page) {
    await page.addInitScript(fakeTransport);
    await page.addInitScript(homeStub, guideHomeStory());
    await page.goto(`${origin}/`, { waitUntil: "load" });
    await page.waitForSelector("[data-testid=timeline] > li", { timeout: 8000 });
    // 4 件ずつ読むので、下へ送って読み終えさせ、一番上へ戻す
    await page.waitForFunction(() => {
      const el = document.querySelector("[data-testid=home-tl]");
      if (el) el.scrollTop = el.scrollHeight;
      return !!el && !document.querySelector("[data-testid=home-more]");
    }, null, { timeout: 15000, polling: 200 });
    await page.evaluate(() => { for (const el of document.querySelectorAll("[data-testid=home-tl]")) el.scrollTop = 0; });
    // イシューの列を多く見せるよう、リポジトリの一覧の固定をレールの「☰」で外し、レールだけにする
    await page.click("#drawerMenu");
    await page.waitForFunction(() => getComputedStyle(document.getElementById("navRepos")).visibility === "hidden");
    await page.waitForTimeout(500);
  },
});

/** 書き出しの場面（scenes.mjs の mockScenes）を名前で引く。 */
const mock = (name) => mockScenes.find((s) => s.name === name);
/**
 * 「リポジトリ」「イシュー」「担当」の画面の画像。書き出しの場面と同じ開き方で撮る（name は画像の名前、scene は場面、after は開いた後に足す操作）。
 * repos は書き出しの場面そのまま、ほかはデータをガイドの見本（guideStoryScenes）に替えた場面。
 * repos は「リポジトリ」のカード、issues は「イシュー」の一覧・イシュー・PR・ログの 4 列、members は「担当」の列（質問のカードも）、records は記録の詳細、merge は「担当」の見出しのマージ権のメニュー。
 */
export const GUIDE_REPO = [
  // カードの幅は決まっていて PC の幅では右が余るので、レールを並べる一番狭い幅（883px）で撮る
  { name: "guide-repos", scene: mock("repos"), size: { width: 883, height: 727 } },
  {
    // 一覧・イシュー・PR・ログの 4 列が右端まで収まるよう、リポジトリの一覧の固定をレールの「☰」で外し、幅を広げて撮る
    name: "guide-issues", scene: guideStoryScenes.issue, size: { width: 1600, height: 960 },
    async after(page) {
      await page.click("#drawerMenu");
      await page.waitForFunction(() => getComputedStyle(document.getElementById("navRepos")).visibility === "hidden");
      await page.waitForTimeout(500);
    },
  },
  { name: "guide-members", scene: guideStoryScenes.members },
  { name: "guide-records", scene: guideStoryScenes.record },
  {
    name: "guide-merge", scene: guideStoryScenes.members,
    async after(page, scene) {
      await page.click(`[id="mergePick-${scene.scope}"]`);
      await page.waitForFunction(() => [...document.querySelectorAll("[role=menu]")].some((el) => el.checkVisibility()), null, { timeout: 5000 });
      await page.waitForTimeout(300);
    },
  },
];

/**
 * GUIDE_REPO の画像を 1 枚、PC の幅（1440×960。size があればその大きさ）で撮る。entry は GUIDE_REPO の 1 つ。
 * open は場面を開く関数（shots-mock.mjs の openMock）、clock はそのタイムゾーン（MOCK_CLOCK）。時計を固定して開くので、画面が変わらなければ同じ画像になる。
 */
export const guideRepo = ({ browser, entry, origin, addStub, open, clock, save }) => guideImage({
  browser, save, name: entry.name, context: { viewport: entry.size ?? LARGE_SCREEN, screen: entry.size ?? LARGE_SCREEN, ...clock }, strangers: ["polar", "lunch", "tatami", "windmill", "cognitom", "🦊"],
  async open(page) {
    await open(page, entry.scene, { origin, addStub });
    await entry.after?.(page, entry.scene);
  },
});

/** 設定の画面は本文の幅（680px）が決まっていて右が余るので、その幅に合う狭い画面（720×900）で撮る。 */
const NARROW = { width: 720, height: 900 };
/** ガイドの会議と共有のメモリ（guide-memory.png）を撮る。scene は scenes.mjs の guideScene、addStub は場面の代用品の den を入れる関数。 */
export const guideMemory = ({ browser, scene, pageOf, addStub, save }) => guideImage({
  browser, save, name: scene.name, context: { viewport: NARROW, screen: NARROW }, strangers: ["polar", "lunch", "tatami", "windmill", "cognitom", "🦊"],
  async open(page) {
    await addStub(page, { scope: scene.scope, payloads: scene.payloads }, () => page.addInitScript(fakeMeeting));
    // 時刻は今からのずれなので、ページの今の時刻に直す
    await page.addInitScript(({ m, items, rules }) => {
      const now = Date.now();
      const t = (v) => (v === null ? null : now + v);
      window.__mt = { ...m, last_at: t(m.last_at), next_at: t(m.next_at), running: null, last_result: m.last_result && { ...m.last_result, finished_at: t(m.last_result.finished_at) } };
      window.__sm = items.map((i) => ({ ...i, created_at: t(i.created_at), updated_at: t(i.updated_at) }));
      window.__smText = {};
      // den のルール（同梱ルール）の段も出す
      window.__smRules = rules;
    }, { m: MEETINGS.weekly, items: scene.memory, rules: RULES });
    await page.goto(pageOf(scene), { waitUntil: "load" });
    await page.waitForSelector("#navRepos [data-nav-repo]", { state: "attached" });
    // 狭い画面ではレールを並べないので、「☰」で開いてから設定を押す
    if (!(await page.isVisible("#acctbtn"))) {
      await page.click("#drawerBtn");
      await page.waitForFunction(() => getComputedStyle(document.getElementById("navRepos")).visibility === "visible");
      await page.waitForTimeout(350);
    }
    await page.click("#acctbtn");
    await page.waitForSelector("#acctmenu:not([hidden])");
    await page.click("#openMeeting");
    await page.waitForSelector("#meetingFreq");
    await page.waitForSelector("#smList [data-sm-row]");
    await page.waitForTimeout(300);
  },
});
