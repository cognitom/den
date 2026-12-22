// コンソール（console/。#1343）の保存とバックアップの画面と会議と共有のメモリの画面（#1357。console/StoreView.tsx・MeetingView.tsx）を撮って確かめる。jobs.mjs から呼ぶ。
// 開け閉めと履歴は、ヘッドレス DOM（happy-dom）で確かめる（test/console-settings-history.test.tsx）。
// 場面は normalScene と、設定のツールの代用品（shots-store.mjs の fakeCanon、shots-meeting.mjs の fakeMeeting）。/r/<短縮名> を開き、
// レールの「⚙ 設定」のメニューから開いて操作し、形ごとに撮る。要素は、クラスの名前でなく id・data-testid・role で探す。
// 画像は store-<幅>-<明暗>-<形>.png・meeting-<幅>-<明暗>-<形>.png。
//   store（360・1440）: on・paused・off・pending・public・refused・connecting（1440 は on・off・refused）
//   meeting（444・1440）: weekly・open（項目を開いた）・manual・running・core（コアルールにした後）・rule-open（den のルールを開いた。444 だけ）
// 確かめること:
//   - 撮った形で横にスクロールしない
//   - スイッチ・頻度・「今すぐ開く」・星を素早く 2 度押しても 1 回だけ送る
//   - 読み直す間は「読み込んでいます…」を出し、読めなければ den の答えの文と「読み直す」を出す
//   - 人格の一覧のリビジョンが変わったら（会議の始まりと終わり）会議の様子だけを読み直し、会議が終わったら一覧も読み直す。リビジョンの変わらない一覧とほかの知らせでは読まない
//   - 閉じて開き直しても、送っている容量を捨てない
//   - 幅を替えても、開いた項目と読み位置を保つ。「‹」・戻る・レールの今の表示で閉じ、ほかの設定の画面から開くと置き換える（「‹」の 1 回で前の画面に戻る）
import { toastsGone } from "./clock.mjs";
import { CANONS, STORE_SIZES, fakeCanon } from "./shots-store.mjs";
import { ITEMS, MEETINGS, MEETING_SIZES, RULES, TEXTS, USAGE, fakeMeeting } from "./shots-meeting.mjs";

const scheme = (sizes) => ["light", "dark"].flatMap((colorScheme) => sizes.map((s) => ({ ...s, colorScheme })));
/** 撮る大きさと明暗。 */
export const PANEL2_STORE_SIZES = scheme(STORE_SIZES);
export const PANEL2_MEETING_SIZES = scheme(MEETING_SIZES);

/** 押せなくてもよい操作（素早く 2 度押すなど）を待つ上限。押す物が外れたら、それ以上待たない。 */
const TRY_MS = 1000;
/** 保存とバックアップの画面のスイッチと、押す所。 */
const SW = "#store [role=switch]", SW_HIT = "#store label:has([role=switch])";

/** 横にスクロールする所（ページと、画面の盤）。なければ空。 */
const over = (page, kind) => page.evaluate((kind) => {
  const body = document.getElementById(kind)?.lastElementChild;
  return [document.documentElement, body].filter((el) => el && el.scrollWidth - el.clientWidth > 1).map((el) => el.id || el.tagName).join();
}, kind);

/** 設定のメニューを開いて、項目 id を押す。並べられない幅では、先に「☰」でドロワーを開く。 */
async function fromMenu(page, id) {
  if (!(await page.evaluate(() => document.documentElement.classList.contains("den-dock")))) {
    await page.click("#drawerBtn");
    await page.waitForTimeout(400);
  }
  await page.click("#acctbtn");
  await page.waitForSelector("#acctmenu:not([hidden])");
  await page.click(`#${id}`);
}

/** 1 つの大きさを撮って確かめる。steps(page, shoot, wrong) が操作して撮る。違う点を出し、1 つでもあれば false を返す。 */
async function run({ browser, scene, origin, addStub, out, shot, size, kind, fake, steps }) {
  const { width, height, colorScheme, options } = size;
  const wrong = [];
  const errors = [];
  const name = (what) => `${kind}-${width}-${colorScheme}-${what}.png`;
  const context = await browser.newContext({ viewport: { width, height }, colorScheme, ...options });
  const page = await context.newPage();
  page.on("pageerror", (error) => errors.push(error.message));
  await addStub(page, { scope: scene.scope, payloads: scene.payloads, storage: scene.storage, client: scene.client }, () => page.addInitScript(fake));
  let last = null;
  const shoot = async (what) => {
    await page.mouse.move(width - 5, height - 5);
    await page.evaluate(() => document.fonts.ready);
    await page.waitForTimeout(200);
    const o = await over(page, kind);
    if (o) wrong.push(`${what}: 横スクロール ${o}`);
    await shot(page, name(what));
    last = what;
  };
  try {
    await page.goto(`${origin}/r/${scene.scope}`, { waitUntil: "load" });
    await page.waitForSelector("#acctbtn", { state: "attached" });
    await page.evaluate(() => document.fonts.ready);
    await steps(page, shoot, wrong);
  } catch (error) {
    await page.screenshot({ path: `${out}/${name("stuck")}` }).catch(() => {});
    wrong.push(`${last ?? "開く"} の後: ${error.message.split("\n").slice(0, 3).join(" ")}`);
  }
  await context.close();
  const fine = errors.length === 0 && wrong.length === 0;
  console.log(`${fine ? "ok  " : "FAIL"} ${kind}-${width}-${colorScheme}${wrong.length ? ` ${wrong.join("; ")}` : ""}${errors.length ? ` エラー: ${errors.join("; ")}` : ""}`);
  return fine;
}

/** 設定の様子を key のものにする（時刻は今からのずれを今の時刻に直す。shots-store.mjs の setCanon と同じ）。 */
const setCanon = (page, key) => page.evaluate((c) => {
  const now = Date.now();
  const at = (v) => (v === null ? null : now + v);
  window.__canon = { ...c, push: c.push && { ...c.push, pushed_at: at(c.push.pushed_at), retry_at: at(c.push.retry_at) } };
  window.__canonCalls = [];
  window.__canonFail = null;
}, CANONS[key]);

/** 保存とバックアップの画面を撮る。 */
export function panel2StoreShots(arg) {
  const phone = arg.size.width < 800;
  return run({
    ...arg,
    kind: "store",
    fake: fakeCanon,
    async steps(page, shoot, wrong) {
      const ready = () => page.waitForFunction((sel) => { const el = document.querySelector(sel); return el && !el.disabled; }, SW);
      /** 開く（開いていれば「‹」で閉じてから開き直す）。 */
      const open = async () => {
        if (await page.$("#storeBack")) {
          await page.click("#storeBack");
          await page.waitForFunction(() => !document.getElementById("store"));
          await page.waitForTimeout(200);
        }
        await fromMenu(page, "openStore");
        await page.waitForSelector(SW);
        await ready();
        await page.waitForTimeout(250);
      };
      const calls = () => page.evaluate(() => window.__canonCalls.filter((c) => c.tool !== "get_backup"));
      const clickSwitch = () => page.click(SW_HIT);
      const shots = phone ? ["on", "paused", "off", "pending", "public"] : ["on", "off"];
      for (const key of shots) {
        await setCanon(page, key);
        await open();
        await shoot(key);
        if (key === "on") {
          const focused = await page.evaluate(() => document.activeElement?.id);
          if (focused !== "storeBack") wrong.push(`開いたら「‹」にフォーカスしない: ${focused}`);
        }
        if (key === "paused") {
          // 素早く 2 度押しても、再開を 1 回だけ頼む
          await page.evaluate(() => { window.__canonSlow = 300; });
          await page.dblclick(SW_HIT, { timeout: TRY_MS }).catch(() => {});
          await page.waitForFunction(() => !document.getElementById("storeBusy") && document.querySelector("#store [role=switch]")?.checked && !document.querySelector("#store [role=switch]").disabled);
          await page.evaluate(() => { window.__canonSlow = 0; });
          const c = await calls();
          if (JSON.stringify(c) !== JSON.stringify([{ tool: "set_backup_sync", input: { sync: true } }])) wrong.push(`2 度押すと送り方が違う: ${JSON.stringify(c)}`);
        }
      }
      // 断られた（履歴が別）。スイッチを OFF に戻し、欄を --crit の枠にして下に理由
      await setCanon(page, "off");
      await open();
      await page.fill("#storeRepo", "cognitom/old-config");
      await page.evaluate(() => {
        window.__canonFail = { code: "tool_error", message: "cognitom/old-config には手元の設定と別の履歴があります。空のリポジトリか、まだないリポジトリか、前にこの設定をバックアップしていたリポジトリを選んでください" };
      });
      await clickSwitch();
      await page.waitForSelector("#storeFail");
      await ready();
      await page.evaluate(() => document.activeElement?.blur());
      await shoot("refused");
      const c = await calls();
      if (JSON.stringify(c) !== JSON.stringify([{ tool: "connect_backup", input: { repo: "cognitom/old-config", visibility: "private" } }])) wrong.push(`断られた: 呼び出しが違う ${JSON.stringify(c)}`);
      await page.fill("#storeRepo", "me");
      if (await page.$("#storeFail")) wrong.push("打ち直しても理由が残る");
      await clickSwitch();
      const t = await page.textContent("#storeFail").catch(() => null);
      if (t !== "バックアップ先を owner/repo の形で書いてください") wrong.push(`崩れた値を手元で断らない: ${t}`);
      if (phone) {
        // つないでいる間
        await page.evaluate(() => { window.__canonFail = null; });
        await setCanon(page, "off");
        await open();
        await page.evaluate(() => { window.__canonHold = true; });
        await clickSwitch();
        await page.waitForSelector("#storeBusy");
        await page.waitForTimeout(200);
        await shoot("connecting");
        await page.evaluate(() => window.__canonRelease());
        await page.waitForFunction(() => !document.getElementById("storeBusy") && !!document.getElementById("storeLast"));
      }

      // 読めなければ、den の答えの文と「読み直す」。読み直している間は「読み込んでいます…」
      await page.click("#storeBack");
      await page.waitForFunction(() => !document.getElementById("store"));
      await page.waitForTimeout(200);
      // 前に開いたときの様子を残さないよう、ページを読み直して初めから開く
      await page.reload({ waitUntil: "load" });
      await page.waitForSelector("#acctbtn", { state: "attached" });
      await setCanon(page, "on");
      await page.evaluate(() => { window.__canonReadFail = true; });
      await fromMenu(page, "openStore");
      await page.waitForSelector("#store [role=alert]");
      const err = await page.textContent("#store [role=alert]");
      if (err !== "読み込みの結果を確かめられませんでした。den に届くかを確かめてください読み直す") wrong.push(`読めないときの知らせが違う: ${err}`);
      await page.evaluate(() => { window.__canonReadFail = false; window.__canonSlow = 600; });
      await page.locator("#store [role=alert] button").click();
      await page.waitForTimeout(150);
      const loading = await page.textContent("#storeBody");
      if (!/読み込んでいます…/.test(loading)) wrong.push(`読み直している間に「読み込んでいます…」を出さない: ${loading}`);
      await ready();
      await page.evaluate(() => { window.__canonSlow = 0; });

      // 戻るで閉じ、進むで開き直す。レールで今の表示を押しても閉じる
      await page.goBack();
      await page.waitForFunction(() => !document.getElementById("store"), null, { timeout: 3000 }).catch(() => wrong.push("戻るで閉じない"));
      await page.goForward();
      await page.waitForSelector("#store", { timeout: 3000 }).catch(() => wrong.push("進むで開き直さない"));
      // レールを並べる幅では、設定の画面の上からほかの設定の画面を開ける。開くと置き換え、「‹」の 1 回で前の画面に戻る
      if (phone) {
        await page.click("#storeBack");
        await page.waitForFunction(() => !document.getElementById("store"));
        return;
      }
      await fromMenu(page, "openMeeting");
      await page.waitForSelector("#meeting");
      if (await page.$("#store")) wrong.push("会議の画面に替わらない");
      await page.click("#meetingBack");
      await page.waitForFunction(() => !document.getElementById("meeting") && !document.getElementById("store"), null, { timeout: 3000 }).catch(() => wrong.push("「‹」の 1 回で前の画面に戻らない"));
      const st = await page.evaluate(() => history.state);
      if (st?.settings) wrong.push(`閉じた後も履歴の項目に設定の画面が残る: ${JSON.stringify(st)}`);
    },
  });
}

/** 会議の様子を key のものに、共有のメモリを見本の 6 件にする（shots-meeting.mjs の setData と同じ）。 */
const setData = (page, key) => page.evaluate(({ m, items, texts, rules }) => {
  const now = Date.now();
  const t = (v) => (v === null ? null : now + v);
  window.__mt = { ...m, last_at: t(m.last_at), next_at: t(m.next_at), running: m.running && { started_at: t(m.running.started_at) }, last_result: m.last_result && { ...m.last_result, finished_at: t(m.last_result.finished_at) } };
  window.__sm = items.map((i) => ({ ...i, created_at: t(i.created_at), updated_at: t(i.updated_at) }));
  window.__smText = texts;
  window.__smRules = rules;
  window.__mtCalls = [];
  window.__mtFail = {};
}, { m: MEETINGS[key], items: ITEMS, texts: TEXTS, rules: RULES });

/** 会議と共有のメモリの画面を撮る。 */
export function panel2MeetingShots(arg) {
  const phone = arg.size.width < 800;
  return run({
    ...arg,
    kind: "meeting",
    fake: fakeMeeting,
    async steps(page, shoot, wrong) {
      /** 開く。読めない場面（ready が false）では、中身を待たない（待つと上限の 30 秒まで止まる）。 */
      const open = async ({ ready = true } = {}) => {
        if (await page.$("#meetingBack")) {
          await page.click("#meetingBack");
          await page.waitForFunction(() => !document.getElementById("meeting"));
          await page.waitForTimeout(200);
        }
        await fromMenu(page, "openMeeting");
        if (!ready) return;
        await page.waitForSelector("#meetingFreq");
        await page.waitForSelector("#smList [data-sm-row]");
        await page.waitForTimeout(250);
      };
      const calls = () => page.evaluate(() => window.__mtCalls.filter((c) => !["get_meeting", "list_shared_memory", "get_shared_memory"].includes(c.tool)));
      const reads = () => page.evaluate(() => window.__mtCalls.filter((c) => ["get_meeting", "list_shared_memory"].includes(c.tool)).map((c) => c.tool));
      await setData(page, "weekly");
      await open();
      await shoot("weekly");
      const usage = await page.textContent("#smUsage");
      if (usage !== USAGE) wrong.push(`見出しの数が違う: ${usage}`);
      // 項目を開く
      await page.click('[data-sm-row="result-first"]');
      await page.waitForSelector("#smList b");
      await page.waitForTimeout(150);
      await shoot("open");
      // 幅を替えても、開いた項目と読み位置を保つ
      await page.evaluate(() => { document.getElementById("meetingBody").scrollTop = 120; });
      const was = await page.evaluate(() => document.getElementById("meetingBody").scrollTop);
      await page.setViewportSize({ width: phone ? 883 : 444, height: arg.size.height });
      await page.waitForTimeout(300);
      await page.setViewportSize({ width: arg.size.width, height: arg.size.height });
      await page.waitForTimeout(300);
      const v = await page.evaluate(() => ({ open: !!document.querySelector("[data-testid=memory-open]"), top: document.getElementById("meetingBody")?.scrollTop }));
      if (!v.open || Math.abs(v.top - was) > 2) wrong.push(`幅を替えると、開いた項目か読み位置が戻る: ${JSON.stringify(v)} ${was}`);
      await page.evaluate(() => { document.getElementById("meetingBody").scrollTop = 0; });
      await page.click('[data-sm-row="result-first"]');
      if (phone) {
        await page.click('[data-sm-row="rule:den-queue"]');
        await page.waitForFunction(() => document.getElementById("smRules")?.textContent.includes("ドラフトの PR を作成する"));
        // 開いた本文が見える所まで送る（一番下まで）
        await page.evaluate(() => { const b = document.getElementById("meetingBody"); b.scrollTop = b.scrollHeight; });
        await page.waitForTimeout(150);
        await shoot("rule-open");
        await page.click('[data-sm-row="rule:den-queue"]');
        await page.evaluate(() => { document.getElementById("meetingBody").scrollTop = 0; });
      }
      // 手動にする（素早く 2 度押しても 1 回だけ送る）
      await page.evaluate(() => { window.__mtCalls = []; });
      await page.dblclick('[data-meeting-freq="manual"]', { timeout: TRY_MS }).catch(() => {});
      await page.waitForSelector("#meetingOpenNow");
      await page.waitForTimeout(200);
      await shoot("manual");
      const freq = await calls();
      if (JSON.stringify(freq) !== JSON.stringify([{ tool: "set_meeting_frequency", input: { frequency: "manual" } }])) wrong.push(`頻度の送り方が違う: ${JSON.stringify(freq)}`);
      // 会議を開く
      await page.evaluate(() => { window.__mtCalls = []; });
      await page.dblclick("#meetingOpenNow", { timeout: TRY_MS }).catch(() => {});
      await page.waitForSelector("#meetingRunning");
      const opened = await calls();
      if (JSON.stringify(opened) !== JSON.stringify([{ tool: "open_meeting", input: {} }])) wrong.push(`会議の開き方が違う: ${JSON.stringify(opened)}`);
      // 始まってから 3 分たった形を撮る（開き直して読み直す）
      await page.evaluate(() => { window.__mt.running.started_at = Date.now() - 3 * 60_000; window.__mt.last_at = window.__mt.running.started_at; });
      await open();
      await shoot("running");
      // 人格の一覧のリビジョンが変わらなければ（人格の状態が替わっただけ）、読み直さない
      await page.evaluate(() => { window.__mtCalls = []; });
      await page.evaluate(() => window.__push({ force: true }));
      await page.waitForTimeout(400);
      const r0 = await reads();
      if (r0.length) wrong.push(`リビジョンの変わらない人格の一覧で読み直す: ${JSON.stringify(r0)}`);
      // 人格の一覧のリビジョンが変わったら（会議の始まりと終わり）、会議の様子だけを読み直す。終わったと分かったら、一覧も読み直す
      const bump = () => page.evaluate(async () => {
        const list = await (await fetch("/api/list_personas", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" })).json();
        window.__rev = (window.__rev ?? 10_000) + 1;
        window.__sendRaw("personas", { ...list, daemon: { ...list.daemon, versions: { ...(list.daemon?.versions ?? {}), personas: window.__rev } } });
      });
      await bump();
      await page.waitForTimeout(400);
      const r1 = await reads();
      if (JSON.stringify(r1) !== JSON.stringify(["get_meeting"])) wrong.push(`人格の一覧のリビジョンが変わったときの読み直しが違う: ${JSON.stringify(r1)}`);
      await page.evaluate(() => {
        window.__mtCalls = [];
        window.__mt.running = null;
        window.__mt.last_result = { finished_at: Date.now(), added: 2, restored: 0, removed: 1 };
      });
      await bump();
      await page.waitForFunction(() => !document.getElementById("meetingRunning"));
      await page.waitForTimeout(400);
      const r2 = await reads();
      if (JSON.stringify(r2) !== JSON.stringify(["get_meeting", "list_shared_memory"])) wrong.push(`会議が終わったときの読み直しが違う: ${JSON.stringify(r2)}`);
      // 会議の間に容量を替え、その答えで会議が終わったと分かっても、一覧を読み直す
      await page.evaluate(() => { window.__mt.running = { started_at: Date.now() - 3 * 60_000 }; });
      await open();
      await page.evaluate(() => { window.__mtCalls = []; window.__mt.running = null; });
      await page.click('[data-meeting-cap="1"]');
      await page.waitForFunction(() => !document.getElementById("meetingRunning"));
      await page.waitForTimeout(400);
      const r3 = await page.evaluate(() => window.__mtCalls.map((c) => c.tool).filter((t) => t !== "get_shared_memory"));
      if (!r3.includes("list_shared_memory")) wrong.push(`容量の答えで会議が終わったと分かっても、一覧を読み直さない: ${JSON.stringify(r3)}`);
      await page.click('[data-meeting-cap="-1"]');
      await page.waitForTimeout(300);
      // 容量を 2 回押し（1 回目の返事を止め、2 回目は積んだまま）、閉じて開き直しても、積んだ分を den に送る
      const base = await page.evaluate(() => window.__mt.memory_capacity);
      await page.evaluate(() => { window.__capHold = true; });
      await page.click('[data-meeting-cap="1"]');
      await page.click('[data-meeting-cap="1"]');
      await page.waitForTimeout(200);
      await page.click("#meetingBack");
      await page.waitForFunction(() => !document.getElementById("meeting"));
      await fromMenu(page, "openMeeting");
      await page.waitForSelector("#meetingCapValue");
      await page.evaluate(() => { window.__capHold = false; window.__capRelease(); });
      const sent = await page.waitForFunction((b) => window.__mt.memory_capacity === b + 2 && document.getElementById("meetingCapValue")?.textContent === String(b + 2), base, { timeout: 3000 }).then(() => true, () => false);
      if (!sent) wrong.push(`閉じて開き直すと、積んだ容量の送りを捨てる: ${JSON.stringify(await page.evaluate(() => ({ den: window.__mt.memory_capacity, shown: document.getElementById("meetingCapValue")?.textContent })))} ${base}`);
      await page.evaluate(() => { window.__mt.memory_capacity = 6; });
      await page.evaluate(() => { window.__mt.running = { started_at: Date.now() - 3 * 60_000 }; window.__mt.last_result = { finished_at: Date.now() - 3 * 86400000 + 40 * 60000, added: 3, restored: 1, removed: 0 }; });
      // コアルールにする（素早く 2 度押しても 1 回だけ送る）
      await page.evaluate(() => { window.__mt.running = null; window.__mtCalls = []; });
      await open();
      await page.dblclick('[data-sm-core="numbered-options"]', { timeout: TRY_MS }).catch(() => {});
      await page.waitForFunction(() => document.querySelector('[data-sm-core="numbered-options"]')?.getAttribute("aria-pressed") === "true");
      // 知らせが消えてから撮る
      await page.waitForTimeout(300);
      await toastsGone(page);
      await page.mouse.move(1, 1);
      await shoot("core");
      const core = await calls();
      if (JSON.stringify(core) !== JSON.stringify([{ tool: "set_shared_memory_core", input: { name: "numbered-options", core: true } }])) wrong.push(`星の送り方が違う: ${JSON.stringify(core)}`);
      // 読めなければ den の答えの文と「読み直す」、読み直している間は「読み込んでいます…」
      await page.evaluate(() => { window.__mtFail = { get_meeting: { code: "tool_error", message: "会議を持たない den" } }; });
      await open({ ready: false });
      await page.waitForSelector("#meeting [role=alert]");
      const err = await page.textContent("#meeting [role=alert]");
      if (!/会議を持たない den/.test(err) || !/読み直す/.test(err)) wrong.push(`読めないときの知らせが違う: ${err}`);
      await page.evaluate(() => { window.__mtFail = {}; window.__mtSlow = 600; });
      await page.locator("#meeting [role=alert] button").click();
      await page.waitForTimeout(150);
      const loading = await page.textContent("#meetingBody");
      if (!/読み込んでいます…/.test(loading)) wrong.push(`読み直している間に「読み込んでいます…」を出さない`);
      await page.waitForSelector("#meetingFreq");
      await page.evaluate(() => { window.__mtSlow = 0; });
      // レールを並べる幅では、レールで今の表示を押すと閉じる
      const cur = phone ? null : await page.$("#drawer [data-nav-view][aria-current=page]");
      if (!phone && !cur) wrong.push("レールに今の表示がない");
      if (cur) {
        await cur.click();
        await page.waitForFunction(() => !document.getElementById("meeting"), null, { timeout: 3000 }).catch(() => wrong.push("レールで今の表示を押しても閉じない"));
      }
    },
  });
}

/**
 * 設定の画面に一覧を重ねて読み直しても、「‹」の 1 回で設定の画面を開く前の表示に戻るかを確かめる（1440px の明るい画面。撮らない）。
 * 読み直しは、console/history.ts などのモジュールの値を持ち越さないよう、本物の page.reload() で確かめる（ほかの開け閉めと履歴は、ヘッドレス DOM の test/console-settings-history.test.tsx）。
 */
export async function panel2SettingsReload({ browser, scene, origin, addStub, size }) {
  const { width, height, options } = size;
  const wrong = [];
  const errors = [];
  const context = await browser.newContext({ viewport: { width, height }, ...options });
  const page = await context.newPage();
  page.on("pageerror", (error) => errors.push(error.message));
  await addStub(page, { scope: scene.scope, payloads: scene.payloads }, () => page.addInitScript(fakeCanon));
  const state = () => page.evaluate(() => ({ store: !!document.getElementById("store"), view: new URLSearchParams(location.search).get("view"), st: history.state }));
  const until = (fn, what) => page.waitForFunction(fn, null, { timeout: 3000 }).then(() => true, async () => (wrong.push(`${what}: ${JSON.stringify(await state())}`), false));
  try {
    await page.goto(`${origin}/r/${scene.scope}?view=issues`, { waitUntil: "load" });
    await page.waitForSelector("#acctbtn", { state: "attached" });
    await setCanon(page, "on");
    const before = await page.evaluate(() => history.length);
    await fromMenu(page, "openStore");
    await page.waitForSelector("#store");
    // 固定した一覧を外して閉じ、もう 1 度押して重ねる
    await page.click("#drawerMenu");
    await page.waitForTimeout(400);
    await page.click("#drawerMenu");
    if (await until(() => history.state?.layer === "drawer", "設定の画面に一覧を重ねられない")) {
      await page.reload({ waitUntil: "load" });
      await page.waitForSelector("#store");
      await page.click("#storeBack");
      await until(() => !document.getElementById("store") && !history.state?.settings && !history.state?.layer, "重ねて読み直した設定の画面を「‹」の 1 回で閉じない");
      const at = await page.evaluate(() => history.length);
      if (at !== before + 2) wrong.push(`履歴の数が違う: ${before} → ${at}`);
    }
  } catch (error) {
    wrong.push(error.message.split("\n").slice(0, 3).join(" "));
  }
  await context.close();
  const fine = errors.length === 0 && wrong.length === 0;
  console.log(`${fine ? "ok  " : "FAIL"} store-reload-${width}${wrong.length ? ` ${wrong.join("; ")}` : ""}${errors.length ? ` エラー: ${errors.join("; ")}` : ""}`);
  return fine;
}
