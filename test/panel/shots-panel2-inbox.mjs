// コンソール（console/。#1343）の通知の画面と「通知の設定」（#1356。console/InboxView.tsx・notify.ts）を撮って確かめる。jobs.mjs から呼ぶ。
// 場面は scenes.mjs の inboxScenes と、shots-notify.mjs のブラウザの通知の代用品（fakePush）。/r/den?view=inbox を開いて操作し、形ごとに撮る。
// 要素は、クラスの名前でなく id・data-testid・role で探す。画像は notify-<幅>-<明暗>-<形>.png。
//   444: list（通知の画面）・off（シート。「ブラウザ通知を有効にする」がオフ）・on（オンにした後）
//   883・1440: list・dialog（真ん中のダイアログ。右下に「閉じる」）
//   どの幅も: failed（質問のリビジョンが替わった後の読み直しが失敗した形。最後に読めた並びとバッジの数のまま）
// 開き方は、444・883 は service worker の知らせ、1440 は通知を押して開いたアドレス /?inbox。
// 確かめること: 承認と選択肢を素早く 2 度押しても 1 回だけ送り、答えたカードは消えて通知の数が減る、種類のスイッチを素早く 2 度押しても 1 回だけ登録する、
// Esc と「閉じる」で閉じて歯車にフォーカスを戻す、ほかの画面へ移って戻っても読み位置を保つ、読み直しが失敗しても並びとバッジの数を保つ。
// 444 の明るい画面では、開いたときに覚えておいた種類で登録し直すか（resubscribeCheck）と、答え済み・取り下げの質問の通知を閉じるか（sweepCheck）と、
// オフ・オンで選んでいた種類を保つか（offOnCheck）も確かめる（撮らない）
import { fakePush } from "./shots-notify.mjs";

/** 撮る大きさ（明暗とも）。 */
const SIZES = [
  { width: 444, height: 858, options: { deviceScaleFactor: 2 } },
  { width: 883, height: 727, options: { screen: { width: 883, height: 852 }, deviceScaleFactor: 2, hasTouch: true } },
  { width: 1440, height: 960, options: { screen: { width: 1440, height: 960 }, deviceScaleFactor: 2, hasTouch: false } },
];
export const PANEL2_INBOX_SIZES = ["light", "dark"].flatMap((colorScheme) => SIZES.map((s) => ({ ...s, colorScheme })));

/** 質問のカード、並びのスクロールする箱、シート（ダイアログ）。 */
const Q = "[data-testid=inbox-list] ol > li[data-kind=q]", SCROLL = "[data-testid=inbox-list]", SHEET = "[data-testid=dialog], [data-testid=sheet]";

const calls = (page, tool) => page.evaluate((t) => window.__pushCalls.filter((c) => c.tool === t).map((c) => c.input), tool);

/**
 * ブラウザの中で動く、質問の答えと取り下げの代用品。答えた質問を返し、呼んだものは window.__qCalls に残す。window.__qHold を true にすると、__qRelease() まで返さない。
 */
function fakeAnswers() {
  window.__qCalls = [];
  window.__qHold = false;
  let waiting = [];
  window.__qRelease = () => { for (const f of waiting) f(); waiting = []; };
  // __qBump は den の質問のリビジョンに足す数、__qFail は list_questions を失敗させるか、__qReads は list_questions を読んだ回数
  window.__qBump = 0;
  window.__qFail = false;
  window.__qReads = 0;
  const bump = (r) => {
    if (window.__qBump && r?.daemon?.questions_rev) r.daemon.questions_rev = { ...r.daemon.questions_rev, den: r.daemon.questions_rev.den + window.__qBump };
    return r;
  };
  const install = window.__installDen;
  window.__installDen = (den) => install({
    ...den,
    read: (tool, input) => bump(den.read(tool, input)),
    async call(tool, input, signal) {
      if (tool === "list_questions") {
        window.__qReads++;
        if (window.__qFail) throw { code: "tool_error", message: "読めません" };
      }
      if (tool === "list_personas") return bump(await den.call(tool, input, signal));
      if (tool !== "answer_question" && tool !== "dismiss_question") return den.call(tool, input, signal);
      window.__qCalls.push({ tool, input: structuredClone(input) });
      if (window.__qHold) await new Promise((r) => waiting.push(r));
      const q = (await den.call("list_questions", {}, signal)).personas.flatMap((p) => p.questions).find((x) => x.id === input.id);
      return { question: { ...q, state: tool === "answer_question" ? "answered" : "withdrawn", answer: tool === "answer_question" ? { choice: q.choices[input.choice - 1] ?? null, text: null } : null, answered_at: Date.now() } };
    },
  });
}

/** トーストに出ている文。 */
const toasts = (page) => page.evaluate(() => [...document.querySelectorAll("[role=region][aria-label=操作の結果] [role=alertdialog]")].map((el) => el.textContent.trim()).join(" / "));

/** 1 つの大きさを撮って確かめる。違う点を出し、1 つでもあれば false を返す。 */
export async function panel2InboxShots({ browser, scene, origin, addStub, out, shot, size }) {
  const { width, height, colorScheme, options } = size;
  const dialog = width !== 444;
  const wrong = [];
  const errors = [];
  const name = (what) => `notify-${width}-${colorScheme}-${what}.png`;
  const context = await browser.newContext({ viewport: { width, height }, colorScheme, ...options });
  const page = await context.newPage();
  page.on("pageerror", (error) => errors.push(error.message));
  await addStub(page, { scope: scene.scope, payloads: structuredClone(scene.payloads) }, async () => {
    await page.addInitScript(fakePush);
    await page.addInitScript(fakeAnswers);
  });
  let last = null;
  const shoot = async (what) => {
    await page.mouse.move(width - 5, height - 5);
    await page.evaluate(() => document.fonts.ready);
    await shot(page, name(what));
    last = what;
  };
  try {
    const at = `${origin}/r/${scene.scope}`;
    // 1440 は、通知を押して開いたアドレス（?inbox の印）で開く。ほかは開いてから service worker の知らせで通知の画面を開く
    await page.goto(width === 1440 ? `${at}?inbox` : at, { waitUntil: "load" });
    await page.waitForFunction(() => !!document.getElementById("drawer"));
    await page.waitForTimeout(300);
    if (width !== 1440) await page.evaluate(() => window.__swMessage({ den: "inbox" }));
    await page.waitForSelector(Q, { timeout: 5000 });
    if (width === 1440) {
      const url = await page.evaluate(() => location.search);
      if (url !== "?view=inbox") wrong.push(`アドレスの印を通知の画面のアドレスに替えない: ${url}`);
    }
    await page.waitForTimeout(300);
    await shoot("list");

    await page.click("#notifyBtn");
    await page.waitForSelector(SHEET, { timeout: 3000 });
    await page.waitForFunction((sel) => { const sh = document.querySelector(sel); return sh && !sh.querySelector("[aria-busy], [data-busy]"); }, SHEET, { timeout: 3000 }).catch(() => wrong.push("通知の様子を読み終えない"));
    await page.waitForTimeout(400);
    const focused = await page.evaluate(() => !!document.activeElement?.closest("[role=dialog]"));
    if (!focused) wrong.push("シートを開いたときのフォーカスがシートにない");
    if ((await page.evaluate(() => window.__pushCalls.length))) wrong.push("購読がないのに den を呼んだ");
    await shoot(dialog ? "dialog" : "off");

    if (dialog) {
      await page.click("#notifyClose");
      await page.waitForSelector(SHEET, { state: "detached", timeout: 3000 });
      await page.waitForTimeout(100);
      const f = await page.evaluate(() => document.activeElement?.id);
      if (f !== "notifyBtn") wrong.push(`「閉じる」の後のフォーカスが歯車にない: ${f}`);
    } else {
      await page.click("label:has(#nfMain)");
      await page.waitForFunction(() => {
        const input = document.querySelector("[data-testid=notify-row] input");
        return input && input.checked === true && !input.disabled && !document.querySelector("[data-testid=notify-row] [data-readonly]");
      }, null, { timeout: 3000 });
      await page.waitForTimeout(400);
      await shoot("on");
      const set1 = await calls(page, "set_push");
      if (set1.length !== 1 || JSON.stringify(set1[0].kinds) !== JSON.stringify(["question", "approval", "account"])) wrong.push(`登録の呼び方が違う: ${JSON.stringify(set1)}`);
      // 連絡を素早く 2 度押しても、登録は 1 回だけ
      await page.evaluate(() => { const l = document.querySelectorAll("[data-testid=notify-row] input")[3]; l.click(); l.click(); });
      await page.waitForFunction(() => { const i = document.querySelectorAll("[data-testid=notify-row] input")[3]; return i.checked && !i.disabled && !document.querySelector("[data-testid=notify-row] [data-readonly]"); }, null, { timeout: 3000 }).catch(() => wrong.push("連絡がオンにならない"));
      const set2 = await calls(page, "set_push");
      if (set2.length !== 2 || JSON.stringify(set2[1].kinds) !== JSON.stringify(["question", "approval", "notice", "account"])) wrong.push(`連絡のスイッチの送り方が違う: ${JSON.stringify(set2.slice(1))}`);
      // Esc で閉じ、歯車にフォーカスを戻す。開き直すと den に残した種類で出す
      await page.keyboard.press("Escape");
      await page.waitForSelector(SHEET, { state: "detached", timeout: 3000 });
      await page.waitForTimeout(100);
      const f = await page.evaluate(() => document.activeElement?.id);
      if (f !== "notifyBtn") wrong.push(`Esc の後のフォーカスが歯車にない: ${f}`);
      await page.click("#notifyBtn");
      await page.waitForFunction(() => { const i = document.querySelectorAll("[data-testid=notify-row] input")[3]; return i?.checked && !i.disabled; }, null, { timeout: 3000 }).catch(() => wrong.push("開き直しで種類を読まない"));
      // オフにすると購読を外し、種類の行は薄く押せない
      await page.click("label:has(#nfMain)");
      await page.waitForFunction(() => { const i = document.querySelectorAll("[data-testid=notify-row] input"); return !i[0].checked && !i[0].disabled && !document.querySelector("[data-testid=notify-row] [data-readonly]") && [...i].slice(1).every((x) => x.disabled && !x.checked); }, null, { timeout: 3000 }).catch(() => wrong.push("オフにならない"));
      if (!(await calls(page, "remove_push")).some((i) => i.endpoint === "https://push.example.test/sub/1")) wrong.push("オフにしても購読を外さない");
      await page.keyboard.press("Escape");
      await page.waitForSelector(SHEET, { state: "detached", timeout: 3000 });
    }

    // 質問のリビジョンが替わった後の list_questions が読めなくても、最後に読めた並びとバッジの数を出し続ける（failed）
    const label = () => page.evaluate(() => document.getElementById("nav-inbox")?.getAttribute("aria-label") ?? document.getElementById("drawerBtn")?.getAttribute("aria-label"));
    const before = { label: await label(), cards: await page.$$eval(Q, (els) => els.length) };
    const reads = await page.evaluate(() => window.__qReads);
    await page.evaluate(() => { window.__qFail = true; window.__qBump = 1; window.__poll(); });
    await page.waitForFunction((n) => window.__qReads > n, reads, { timeout: 5000 }).catch(() => wrong.push("リビジョンが替わっても読み直さない"));
    // 読み直し（1 回）も終えるまで待つ
    await page.waitForTimeout(1500);
    await shoot("failed");
    const after = { label: await label(), cards: await page.$$eval(Q, (els) => els.length) };
    if (JSON.stringify(after) !== JSON.stringify(before)) wrong.push(`読み直せなかったら並びかバッジが替わる: ${JSON.stringify(before)} → ${JSON.stringify(after)}`);
    if (await page.evaluate((sel) => !!document.querySelector(`${sel} [role=alert]`), SCROLL)) wrong.push("一度読めていたのに「読み込めませんでした」を出す");
    await page.evaluate(() => { window.__qFail = false; });

    await answerChecks(page, wrong);
  } catch (error) {
    await page.screenshot({ path: `${out}/${name("stuck")}` }).catch(() => {});
    wrong.push(`${last ?? "開く"} の後: ${error.message.split("\n")[0]}`);
  }
  const bad = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth).catch(() => 0);
  if (bad > 0) wrong.push(`横スクロール ${bad}px`);
  await context.close();
  const fine = errors.length === 0 && wrong.length === 0;
  console.log(`${fine ? "ok  " : "FAIL"} notify-${width}-${colorScheme}${wrong.length ? ` ${wrong.join("; ")}` : ""}${errors.length ? ` エラー: ${errors.join("; ")}` : ""}`);
  // 見た目によらない確かめ（開いたときの登録し直しと、答え済み・取り下げの通知を閉じる）は、444 の明るい画面でだけする
  if (width !== 444 || colorScheme !== "light") return fine;
  const at = `${origin}/r/${scene.scope}`;
  const resub = await resubscribeCheck({ browser, scene, at, addStub });
  const swept = await sweepCheck({ browser, scene, at, addStub });
  const kept = await offOnCheck({ browser, scene, at, addStub });
  return fine && resub && swept && kept;
}

/**
 * 種類を選んでからオフにしてオンに戻すと、選んでいた種類で登録し、その種類のスイッチがオンになるか（撮らない。console/notify.ts の chosenKinds。#1392）。
 * 選んだ: 承認を外して連絡を足してからオフ・オンする。オフのまま読み直してからオンにしても同じ。オフの間に読み直しても（許可済みのまま）、登録し直さない。
 * 空: 種類をすべて外してからオフ・オンすると、初めての種類（質問・承認・アカウント）に戻る。
 * 前の覚え: 選んだ種類を覚える前にオンにしたブラウザ（den-push-kinds だけがあり、den もその購読を知っている）でシートを開いてオフ・オンすると、覚えていた種類に戻る。
 */
async function offOnCheck({ browser, scene, at, addStub }) {
  const CASES = [
    { label: "選んだ", preset: { granted: true }, clicks: [2, 3], want: ["question", "notice", "account"], reload: true },
    { label: "空", preset: { granted: true }, clicks: [1, 2, 4], picked: [], want: ["question", "approval", "account"] },
    { label: "前の覚え", preset: { granted: true, known: true, remembered: ["approval", "notice"] }, want: ["approval", "notice"] },
  ];
  let pass = true;
  for (const c of CASES) pass = (await offOnCase({ browser, scene, at, addStub, ...c })) && pass;
  return pass;
}

async function offOnCase({ browser, scene, at, addStub, label, preset, clicks, picked, want, reload }) {
  const wrong = [];
  const errors = [];
  const context = await browser.newContext({ viewport: { width: 444, height: 858 }, colorScheme: "light" });
  const page = await context.newPage();
  page.on("pageerror", (error) => errors.push(error.message));
  await addStub(page, { scope: scene.scope, payloads: structuredClone(scene.payloads) }, () => page.addInitScript(fakePush, preset));
  const ROW = "[data-testid=notify-row] input";
  const CHOSEN = want;
  // スイッチが落ち着くまで待ち、種類のスイッチのオン・オフを返す
  const settled = () => page.waitForFunction((sel) => { const i = document.querySelectorAll(sel); return i.length === 5 && !i[0].disabled && !document.querySelector("[data-testid=notify-row] [data-readonly]"); }, ROW, { timeout: 3000 });
  const checked = () => page.$$eval(ROW, (els) => ["question", "approval", "notice", "account"].filter((_, n) => els[n + 1].checked));
  const lastSet = async () => (await calls(page, "set_push")).at(-1)?.kinds;
  const openSheet = async () => {
    await page.evaluate(() => window.__swMessage({ den: "inbox" }));
    await page.waitForSelector(Q, { timeout: 5000 });
    await page.click("#notifyBtn");
    await page.waitForSelector(SHEET, { timeout: 3000 });
    await settled();
  };
  const turn = async (on) => {
    await page.click("label:has(#nfMain)");
    await page.waitForFunction(([sel, on]) => document.querySelector(sel)?.checked === on, [ROW, on], { timeout: 3000 });
    await settled();
  };
  try {
    await openConsole(page, at);
    await page.waitForTimeout(500);
    if (preset.known && (await calls(page, "set_push")).length) wrong.push("den が知っている購読を登録し直した");
    await openSheet();
    if (clicks) {
      await turn(true);
      for (const n of clicks) {
        await page.evaluate(([sel, n]) => document.querySelectorAll(sel)[n].click(), [ROW, n]);
        await page.waitForTimeout(100);
        await settled();
      }
      if (JSON.stringify(await lastSet()) !== JSON.stringify(picked ?? CHOSEN)) wrong.push(`種類を選べない: ${JSON.stringify(await lastSet())}`);
    } else if (JSON.stringify(await checked()) !== JSON.stringify(CHOSEN)) wrong.push(`開いたときのスイッチが違う: ${JSON.stringify(await checked())}`);
    await turn(false);
    await turn(true);
    if (JSON.stringify(await lastSet()) !== JSON.stringify(CHOSEN)) wrong.push(`オフ・オンで登録する種類が戻らない: ${JSON.stringify(await lastSet())}`);
    if (JSON.stringify(await checked()) !== JSON.stringify(CHOSEN)) wrong.push(`オフ・オンでスイッチが戻らない: ${JSON.stringify(await checked())}`);
    if (reload) {
      // オフのまま読み直してからオンにする。読み直した後も許可済みで、ブラウザには den の知らない購読がある（登録し直す形）
      await turn(false);
      await page.reload({ waitUntil: "load" });
      await page.waitForFunction(() => document.querySelectorAll("#navRepos [data-nav-repo]").length > 0, null, { timeout: 8000 });
      await page.waitForTimeout(500);
      if (await page.evaluate(() => Notification.permission) !== "granted") wrong.push("読み直した後に許可済みでない");
      if ((await calls(page, "set_push")).length) wrong.push("オフのまま読み直したのに登録し直した");
      await openSheet();
      await turn(true);
      if (JSON.stringify(await lastSet()) !== JSON.stringify(CHOSEN)) wrong.push(`読み直した後のオンで登録する種類が戻らない: ${JSON.stringify(await lastSet())}`);
      if (JSON.stringify(await checked()) !== JSON.stringify(CHOSEN)) wrong.push(`読み直した後のオンでスイッチが戻らない: ${JSON.stringify(await checked())}`);
    }
  } catch (error) {
    wrong.push(error.message.split("\n")[0]);
  }
  await context.close();
  const pass = errors.length === 0 && wrong.length === 0;
  console.log(`${pass ? "ok  " : "FAIL"} notify オフ・オンで選んでいた種類を保つ（${label}）${wrong.length ? ` ${wrong.join("; ")}` : ""}${errors.length ? ` エラー: ${errors.join("; ")}` : ""}`);
  return pass;
}

/** コンソールを開き、レールのリポジトリの一覧が出るまで待つ。 */
async function openConsole(page, at) {
  await page.goto(at, { waitUntil: "load" });
  await page.waitForFunction(() => document.querySelectorAll("#navRepos [data-nav-repo]").length > 0, null, { timeout: 8000 });
}

/**
 * コンソールを開いたら、答え済み・取り下げの質問の通知を閉じるか（撮らない。console/notify.ts の useNotifySweep）。通知の画面の場面は #q33〜#q35 が答えを待ち、#q31 は答え済み、#q32 は取り下げ。
 * 答えを待つ質問の通知と、質問でない通知と、通知の画面を読み始めた後に出た通知（まだ並びにない新しい質問かもしれない #q36）は残す。
 */
async function sweepCheck({ browser, scene, at, addStub }) {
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
  try {
    await openConsole(page, at);
    await page.waitForFunction(() => window.__closed.length >= 2, null, { timeout: 3000 }).catch(() => {});
    await page.waitForTimeout(300);
    const closed = (await page.evaluate(() => window.__closed)).sort();
    if (JSON.stringify(closed) !== JSON.stringify(["#q31", "#q32"])) wrong.push(`閉じた通知が違う（#q31・#q32 だけを閉じる）: ${JSON.stringify(closed)}`);
  } catch (error) {
    wrong.push(error.message.split("\n")[0]);
  }
  await context.close();
  const pass = errors.length === 0 && wrong.length === 0;
  console.log(`${pass ? "ok  " : "FAIL"} notify 開いたときに答え済み・取り下げの通知を閉じる${wrong.length ? ` ${wrong.join("; ")}` : ""}${errors.length ? ` エラー: ${errors.join("; ")}` : ""}`);
  return pass;
}

/**
 * 通知を許可していて種類を覚えているのに、ブラウザに購読がないか、den がその購読を知らないまま開いたとき（撮らない。console/notify.ts の resubscribe）。
 * 今の購読があれば外して購読し直し、新しい購読を覚えておいた種類で登録する。覚えがないか、許可がなければ何もしない。
 */
async function resubscribeCheck({ browser, scene, at, addStub }) {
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
    try {
      await openConsole(page, at);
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
    } catch (error) {
      wrong.push(`${label}: ${error.message.split("\n")[0]}`);
    }
    await context.close();
  }
  const pass = errors.length === 0 && wrong.length === 0;
  console.log(`${pass ? "ok  " : "FAIL"} notify 開いたときの登録し直し${wrong.length ? ` ${wrong.join("; ")}` : ""}${errors.length ? ` エラー: ${errors.join("; ")}` : ""}`);
  return pass;
}

/**
 * 撮った後の確かめ。カードのその場の答え: 承認を素早く 2 度押しても answer_question は 1 回だけ送り、送っている間はほかのカードも押せず、
 * 答えたカードは消えて通知の数が減る。連絡の「片付ける」は dismiss_question。ほかの画面へ移って戻っても、読み位置を保つ。
 */
async function answerChecks(page, wrong) {
  const badge = () => page.evaluate(() => document.getElementById("nav-inbox")?.getAttribute("aria-label") ?? document.getElementById("drawerBtn")?.getAttribute("aria-label"));
  const was = await badge();
  // 読み位置。並びの下を伸ばして少し送ってから、人格の名前（担当の画面へのリンク）を押して移り、戻る
  const tall = await page.addStyleTag({ content: "[data-testid=inbox-list] > ol { padding-bottom: 2000px !important; }" });
  await page.evaluate(() => { document.querySelector("[data-testid=inbox-list]").scrollTop = 40; });
  await page.waitForTimeout(100);
  const top0 = await page.evaluate(() => document.querySelector("[data-testid=inbox-list]").scrollTop);
  await page.locator("[data-testid=inbox-list] ol > li[data-kind=sep] a").last().click();
  await page.waitForSelector("[data-testid=inbox]", { state: "detached", timeout: 3000 }).catch(() => wrong.push("人格の名前を押しても移らない"));
  await page.goBack();
  await page.waitForSelector("[data-testid=inbox-list] ol", { timeout: 3000 });
  await page.waitForTimeout(200);
  const top1 = await page.evaluate(() => document.querySelector("[data-testid=inbox-list]").scrollTop);
  if (top0 !== 40 || Math.abs(top1 - top0) > 1) wrong.push(`ほかの画面から戻ると読み位置が替わる: ${top0} → ${top1}`);
  await tall.evaluate((el) => el.remove());
  await page.evaluate(() => { document.querySelector("[data-testid=inbox-list]").scrollTop = 0; });

  await page.evaluate(() => { window.__qHold = true; });
  const ok = page.getByRole("button", { name: "承認 #q34 を承認する", exact: true });
  await ok.dblclick({ timeout: 3000 }).catch((e) => wrong.push(`承認を押せない: ${e.message.split("\n")[0]}`));
  await page.waitForTimeout(200);
  // 送っている間は、ほかのカードの選択肢も押せない
  await page.getByRole("button", { name: /重複を止めてから調べる/ }).click({ force: true, timeout: 1000 }).catch(() => {});
  await page.waitForTimeout(200);
  const sent = await page.evaluate(() => window.__qCalls.map((c) => [c.tool, c.input]));
  if (JSON.stringify(sent) !== JSON.stringify([["answer_question", { id: "#q34", choice: 1 }]])) wrong.push(`承認の送り方が違う: ${JSON.stringify(sent)}`);
  await page.evaluate(() => { window.__qHold = false; window.__qRelease(); });
  await page.waitForFunction(() => ![...document.querySelectorAll("[data-testid=inbox-list] ol > li[data-kind=q]")].some((li) => li.textContent.includes("PR #88")), null, { timeout: 3000 }).catch(() => wrong.push("承認したカードが消えない"));
  const now = await badge();
  if (was === now) wrong.push(`答えても通知の数が替わらない: ${now}`);
  const t = await toasts(page);
  if (t) wrong.push(`承認で知らせが出た: ${t}`);

  // 連絡のカード（#q35）は、見出しの ✕ を押すとすぐ片付け、並びから消える（#1391）
  // 承認を送った錠（questionLocks）が外れる前に押すと何も送らないので、dismiss_question が出るまで押し直す（出た後は押さない）
  const n = await page.evaluate(() => window.__qCalls.length);
  const x = page.locator('[data-testid=inbox-list] [data-qid="#q35"]').getByRole("button", { name: "連絡を片付ける", exact: true });
  for (let i = 0; i < 10; i++) {
    const err = await x.click({ timeout: 3000 }).then(() => null, (e) => e);
    if (err) { wrong.push(`連絡の ✕ を押せない: ${err.message.split("\n")[0]}`); break; }
    const went = await page.waitForFunction((n) => window.__qCalls.slice(n).some((c) => c.tool === "dismiss_question"), n, { timeout: 300 }).then(() => true, () => false);
    if (went) break;
  }
  await page.waitForFunction(() => ![...document.querySelectorAll("[data-testid=inbox-list] ol > li[data-kind=q]")].some((li) => li.textContent.includes("本番のデプロイ")), null, { timeout: 3000 }).catch(() => wrong.push("片付けた連絡のカードが消えない"));
  const cleared = await page.evaluate((n) => window.__qCalls.slice(n).map((c) => [c.tool, c.input]), n);
  if (JSON.stringify(cleared) !== JSON.stringify([["dismiss_question", { id: "#q35" }]])) wrong.push(`連絡の片付けの送り方が違う: ${JSON.stringify(cleared)}`);
  if (await badge() === now) wrong.push(`連絡を片付けても通知の数が替わらない: ${now}`);
}
