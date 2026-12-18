// サポートの開き方（#554。panel/support.js）を撮って確かめる。shots.mjs から呼ぶ。
// 見本（デザインキャンバスの「サポートの開き方」の SupOpen1〜7）の様子を撮る。画像は support-<幅>-<場面>.png。
//   store（SupOpen2。保存とバックアップの画面の右上の「🛟 サポート」）・store-busy（SupOpen3。オフで押して turn_on している間）・
//   dialog（SupOpen4。レールの「サポート」で出すダイアログ、動いているとき）・dialog-off（SupOpen5。オフ）・
//   dialog-wait（SupOpen6。session_url がまだなく、オンにして待つ間）・dialog-fail（SupOpen7。開けなかった）
// 幅は 360px（1 列。重ねたドロワーの上にダイアログ）と 1440px（大きな画面。ドロワーを並べたまま）。暗い画面はダイアログ（動いているときとオフ）を 360px で撮る。
// サポートの状態と turn_on は、ページの中の代用品の den（fake-den.mjs）の前に、ここの代用品が決める。新しいタブで開くリンクは開かずに数える。

/**
 * ブラウザの中で動く、サポートの代用品。fake-den.mjs の __installDen を包む。
 * window.__sup（サポートに当てる値）を一覧に当て、turn_on は window.__turnOn が "hold" なら返さず（オンにしている間）、"fail" なら断る。
 * target="_blank" のリンクは開かずに window.__links に残す。
 */
function fakeSupport() {
  // session_url を待つ長さを短くする（時間切れの「1 分待っても…」を撮る）
  window.DEN_SUPPORT_WAIT = 1500;
  window.__sup = null;
  window.__turnOn = "hold";
  window.__links = [];
  window.addEventListener("click", (e) => {
    const a = e.target.closest?.('a[target="_blank"]');
    if (!a) return;
    e.preventDefault();
    window.__links.push(a.href);
  }, true);
  // 止めている turn_on。window.__turnOnFlush() で断って片付ける（コンソールは呼んでいる間は呼び直さないので、次の場面の前に終わらせる）
  const held = [];
  window.__turnOnFlush = () => { for (const reject of held.splice(0)) reject({ code: "tool_error", message: "片付け（試し）" }); };
  const patch = (list) => (window.__sup && list && Array.isArray(list.personas) ? { ...list, personas: list.personas.map((p) => (p.id === "_support" ? { ...p, ...window.__sup } : p)) } : list);
  const install = window.__installDen;
  window.__installDen = (den) => install({
    ...den,
    read: (tool, input) => (tool === "list_personas" ? patch(den.read(tool, input)) : den.read(tool, input)),
    call(tool, input, signal) {
      if (tool === "turn_on" && input.id === "_support") {
        if (window.__turnOn === "fail") return Promise.reject({ code: "tool_error", message: "オンにできません（試し）" });
        return new Promise((resolve, reject) => { held.push(reject); });
      }
      return den.call(tool, input, signal);
    },
  });
}

/** 場面のサポートの session_url（scenes.mjs の persona の既定）。 */
const URL = "https://claude.ai/code/example";
/** オフ（session_url は残っている）と、まだ一度も動いていない（session_url がない）。 */
const OFF = { state: "offline" };
const NEW = { state: "offline", session_url: null };
const OFF_NOTE = "今はオフです。「開く」を押すと、オンにしながら開きます。";

/** 撮る幅。1440 は大きな画面（0.875 倍、ドロワーを並べる）。 */
const SIZES = [
  { width: 360, height: 800, options: { deviceScaleFactor: 2 } },
  { width: 1440, height: 960, options: { screen: { width: 1440, height: 960 }, deviceScaleFactor: 2, hasTouch: false } },
];

/** 撮る組（大きさと明暗）。shots.mjs は 1 組を 1 つの仕事にする。暗い画面は動いているときとオフのダイアログだけを 360px で撮る。 */
export const SUPPORT_RUNS = [...SIZES.map((s) => ({ ...s, colorScheme: "light" })), { ...SIZES[0], colorScheme: "dark" }];

/**
 * サポートの開き方を撮って確かめる。scene はサポートのいる場面（scenes.mjs の liaison-support）、addStub は場面の代用品の den を入れる関数。
 * run は SUPPORT_RUNS の 1 組（省けば全部）。違う点を出し、1 つでもあれば false を返す。
 */
export async function supportShots({ browser, scene, pageOf, addStub, out, run }) {
  let ok = true;
  for (const size of run ? [run] : SUPPORT_RUNS) {
    const { width, height, colorScheme } = size;
    const dark = colorScheme === "dark";
    const context = await browser.newContext({ viewport: { width, height }, colorScheme, ...size.options });
    const page = await context.newPage();
    const errors = [];
    const wrong = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await addStub(page, { scope: scene.scope, payloads: scene.payloads, storage: scene.storage, client: scene.client }, () => page.addInitScript(fakeSupport));
    await page.goto(pageOf(scene), { waitUntil: "load" });
    await page.waitForSelector("#navSupport", { state: "attached" });
    await page.evaluate(() => document.fonts.ready);
    const tag = `${width}${dark ? "-dark" : ""}`;
    const shoot = async (what) => {
      await page.mouse.move(0, 0);
      await page.screenshot({ path: `${out}/support-${tag}-${what}.png`, animations: "disabled" });
    };
    const check = async (label, fn) => {
      try {
        await fn();
      } catch (error) {
        wrong.push(`${label}: ${error.message.split("\n")[0]}`);
      }
    };
    /** サポートの状態を変える（一覧に当て、den が変わったことを知らせる）。 */
    const setSup = async (sup, turnOn = "hold") => {
      await page.evaluate(([sup, turnOn]) => { window.__turnOnFlush(); window.__sup = sup; window.__turnOn = turnOn; window.__poll(); }, [sup, turnOn]);
      await page.waitForTimeout(400);
    };
    const docked = () => page.evaluate(() => document.documentElement.classList.contains("den-dock"));
    const openDrawer = async () => {
      if (await docked()) return;
      if (await page.evaluate(() => document.getElementById("drawer").classList.contains("open"))) return;
      await page.evaluate(() => {
        // 画面を開いている間はバーに「☰」がないので、開くアイコンのボタンを置いて押す（shots-store.mjs と同じ）
        const b = document.createElement("button");
        b.dataset.openDrawer = "";
        document.body.append(b);
        b.click();
        b.remove();
      });
      await page.waitForSelector(".drawer.open");
      await page.waitForTimeout(300);
    };
    /** ダイアログとバーのボタンの今の様子。 */
    const look = () => page.evaluate(() => {
      const text = (sel) => document.querySelector(sel)?.textContent.replace(/\s+/g, " ").trim() ?? null;
      const dlg = document.getElementById("supportDlg");
      const btn = document.getElementById("supportOpen");
      const box = (el) => (el ? (({ left, right, top, bottom, width, height }) => ({ left, right, top, bottom, width, height }))(el.getBoundingClientRect()) : null);
      const head = btn?.closest(".rhead");
      const turnOff = document.getElementById("supportTurnOff");
      return {
        turnOff: turnOff ? { box: box(turnOff), can: box(document.getElementById("supportCan")), cancel: box(document.getElementById("supportCancel")), color: getComputedStyle(turnOff).color, muted: window.__color("--muted") } : null,
        dlg: box(dlg),
        vw: document.documentElement.clientWidth,
        vh: document.documentElement.clientHeight,
        title: text("#supportTitle"),
        lead: text("#supportLead"),
        items: [...document.querySelectorAll("#supportDlg .suplist > li")].map((li) => li.textContent.trim()),
        icons: [...document.querySelectorAll("#supportDlg .suplist .supi svg")].length,
        off: text("#supportOff"),
        fail: text("#supportFail"),
        failColor: document.getElementById("supportFail") ? getComputedStyle(document.getElementById("supportFail")).color : null,
        crit: window.__color("--crit"),
        buttons: [...document.querySelectorAll("#supportDlg .rbtns > *")].map((b) => b.textContent.trim()),
        link: document.getElementById("supportGo")?.getAttribute("href") ?? null,
        btnHref: btn?.getAttribute("href") ?? null,
        links: window.__links,
        spin: !!document.querySelector("#supportGo .zspin"),
        back: !!document.querySelector("#sheetroot .sheetback"),
        btn: btn ? btn.textContent.trim() : null,
        btnBox: box(btn),
        headBox: box(head),
        btnBusy: btn?.getAttribute("aria-busy") ?? null,
        btnSpin: !!btn?.querySelector(".zspin"),
        // 大きな画面はコンソールを縮めて描く（html の zoom）。座標は画面の px なので、寸法はこれで割って比べる
        z: parseFloat(getComputedStyle(document.documentElement).zoom) || 1,
        over: [document.documentElement, dlg].filter((el) => el && el.scrollWidth - el.clientWidth > 0).map((el) => el.id || el.tagName),
      };
    });
    const ITEMS = ["den の環境の診断", "既存のリポジトリの取り込み", "リポジトリの追加と編集", "設定のバックアップ", "コマンドフィルターの調整"];
    /** ダイアログの形（真ん中、幅 400px まで、左右 16px 以上あける、横スクロールなし）と内容を確かめる。 */
    const dialogLooks = (label, v, want) => {
      if (!v.dlg) return wrong.push(`${label}: ダイアログが出ない`);
      const mid = (v.dlg.left + v.dlg.right) / 2;
      if (Math.abs(mid - v.vw / 2) > 1 || Math.abs((v.dlg.top + v.dlg.bottom) / 2 - v.vh / 2) > 1) wrong.push(`${label}: 真ん中にない ${JSON.stringify(v.dlg)}`);
      if (v.dlg.width / v.z > 400.5 || v.dlg.left / v.z < 15.5) wrong.push(`${label}: 幅が違う ${v.dlg.width / v.z}`);
      if (!v.back) wrong.push(`${label}: 後ろを暗くしない`);
      if (v.title !== "🛟サポート" || v.lead !== "den の困りごとを手伝う人格です。Claude のアプリで話します。") wrong.push(`${label}: 見出しか一言が違う ${v.title} ${v.lead}`);
      if (JSON.stringify(v.items) !== JSON.stringify(ITEMS) || v.icons !== 5) wrong.push(`${label}: 頼めることが違う ${JSON.stringify(v.items)} アイコン ${v.icons}`);
      for (const [k, w] of Object.entries(want)) if (JSON.stringify(v[k]) !== JSON.stringify(w)) wrong.push(`${label}: ${k} が ${JSON.stringify(v[k])}（${JSON.stringify(w)} のはず）`);
      if (v.over.length) wrong.push(`${label}: 横スクロール ${v.over.join(", ")}`);
    };
    /** 「オフにする」が、高さ 44px の --muted の字で、左端が「頼めること」にそろい、ボタンの段が 1 行に収まるか。 */
    const turnOffLooks = (label, v) => {
      if (!v.turnOff) return wrong.push(`${label}: 「オフにする」がない`);
      const { box, can, cancel, color, muted } = v.turnOff;
      if (Math.abs(box.height / v.z - 44) > 0.5) wrong.push(`${label}: 「オフにする」の高さが 44px でない ${box.height / v.z}`);
      if (Math.abs(box.left - can.left) > 0.5) wrong.push(`${label}: 「オフにする」の左端が「頼めること」とそろわない ${box.left} ${can.left}`);
      if (color !== muted) wrong.push(`${label}: 「オフにする」が --muted でない ${color}`);
      if (box.right > cancel.left || Math.abs(box.top - cancel.top) > 1) wrong.push(`${label}: 「オフにする」と「キャンセル」が重なるか、段がずれる`);
    };
    const openDialog = async () => {
      await openDrawer();
      await page.click("#navSupport");
      await page.waitForSelector("#supportDlg");
      await page.waitForTimeout(250);
    };
    const closeDialog = async () => {
      if (await page.$("#supportCancel")) await page.click("#supportCancel");
      await page.waitForFunction(() => !document.getElementById("supportDlg"));
      if (!(await docked()) && (await page.evaluate(() => document.getElementById("drawer").classList.contains("open")))) {
        await page.keyboard.press("Escape");
        await page.waitForTimeout(300);
      }
    };
    const FAIL = "1 分待ってもサポートが開けませんでした。もう一度試すか、時間をおいてください。";

    if (dark) {
      // 暗い画面は、動いているときとオフのダイアログだけ
      await check("ダイアログ（動いている、暗い画面）", async () => {
        await openDialog();
        const v = await look();
        dialogLooks("ダイアログ（動いている、暗い画面）", v, { off: null, buttons: ["オフにする", "キャンセル", "開く"], link: URL });
        turnOffLooks("ダイアログ（動いている、暗い画面）", v);
        await shoot("dialog");
        await closeDialog();
      });
      await check("ダイアログ（オフ、暗い画面）", async () => {
        await setSup(OFF);
        await openDialog();
        dialogLooks("ダイアログ（オフ、暗い画面）", await look(), { off: OFF_NOTE, buttons: ["キャンセル", "開く"], link: URL });
        await shoot("dialog-off");
      });
    } else {
      // SupOpen4: 動いているとき。添え書きなしで「オフにする」「キャンセル」「開く ↗」（session_url へのリンク）
      await check("ダイアログ（動いている）", async () => {
        await openDialog();
        const v = await look();
        dialogLooks("ダイアログ（動いている）", v, { off: null, fail: null, buttons: ["オフにする", "キャンセル", "開く"], spin: false, link: URL });
        turnOffLooks("ダイアログ（動いている）", v);
        await shoot("dialog");
        await closeDialog();
      });
      // SupOpen5: オフのとき。ボタンの上に「今はオフです。…」。「開く ↗」はリンクのまま
      await check("ダイアログ（オフ）", async () => {
        await setSup(OFF);
        await openDialog();
        dialogLooks("ダイアログ（オフ）", await look(), { off: OFF_NOTE, fail: null, buttons: ["キャンセル", "開く"], link: URL });
        await shoot("dialog-off");
        await closeDialog();
      });
      // SupOpen6: session_url がまだないとき。「開く」を押してオンにしている間は、回るアイコンと「オンにしています…」にし、添え書きは外す
      await check("ダイアログ（オンにしている）", async () => {
        await setSup(NEW);
        await openDialog();
        dialogLooks("ダイアログ（URL がない）", await look(), { off: OFF_NOTE, buttons: ["キャンセル", "開く"], link: null });
        await page.click("#supportGo");
        await page.waitForTimeout(200);
        dialogLooks("ダイアログ（オンにしている）", await look(), { off: null, fail: null, buttons: ["キャンセル", "オンにしています…"], spin: true });
        await shoot("dialog-wait");
        await closeDialog();
      });
      // SupOpen7: 開けなかった（待っても session_url が出ない）。--crit の理由と「もう一度」
      await check("ダイアログ（開けなかった）", async () => {
        await setSup(NEW);
        await openDialog();
        await page.click("#supportGo");
        await page.waitForSelector("#supportFail");
        const v = await look();
        dialogLooks("ダイアログ（開けなかった）", v, { off: null, fail: FAIL, buttons: ["キャンセル", "もう一度"], spin: false });
        if (v.failColor !== v.crit) wrong.push(`ダイアログ（開けなかった）: 理由が --crit でない ${v.failColor}`);
        await shoot("dialog-fail");
        await closeDialog();
      });

      /** バーのボタンが右端にあり、高さ 40px で、絞り込みのボタンと同じ形（.bpick）か。 */
      const buttonLooks = (label, v, text) => {
        if (v.btn !== text) wrong.push(`${label}: ボタンの字が違う ${v.btn}`);
        if (!v.btnBox) return;
        const h = v.btnBox.height / v.z;
        if (Math.abs(h - 40) > 0.5) wrong.push(`${label}: ボタンの高さが 40px でない ${h}`);
        const gap = (v.headBox.right - v.btnBox.right) / v.z;
        if (gap < 7.5 || gap > 8.5) wrong.push(`${label}: ボタンが帯の右端（8px 内側）にない ${gap}`);
        if (Math.abs((v.btnBox.top + v.btnBox.bottom) / 2 - (v.headBox.top + v.headBox.bottom) / 2) > 1) wrong.push(`${label}: ボタンが帯の真ん中の高さにない`);
        if (v.over.length) wrong.push(`${label}: 横スクロール ${v.over.join(", ")}`);
      };
      // SupOpen2: 保存とバックアップの画面の右上
      await check("保存とバックアップの画面", async () => {
        await setSup(null);
        await openDrawer();
        await page.click("#acctbtn");
        await page.waitForSelector("#acctmenu:not([hidden])");
        await page.click("#openStore");
        await page.waitForSelector("#store");
        await page.waitForTimeout(300);
        const u = await look();
        buttonLooks("保存とバックアップの画面", u, "🛟サポート");
        if (u.btnHref !== URL) wrong.push(`保存とバックアップの画面: ボタンが session_url へのリンクでない ${u.btnHref}`);
        await shoot("store");
        // SupOpen3: オフで押すと、すぐ開き（リンク）、turn_on を呼んでいる間は回るアイコンと「オンにしています…」にする（ダイアログは出さない）
        await setSup(OFF);
        await page.click("#supportOpen");
        await page.waitForTimeout(200);
        const v = await look();
        buttonLooks("保存とバックアップの画面（オンにしている）", v, "オンにしています…");
        if (v.dlg || v.btnBusy !== "true" || !v.btnSpin || JSON.stringify(v.links) !== JSON.stringify([URL])) wrong.push(`保存とバックアップの画面（オンにしている）: 形が違う ダイアログ ${!!v.dlg} ${v.btnBusy} ${v.btnSpin} リンク ${JSON.stringify(v.links)}`);
        await shoot("store-busy");
      });
    }

    const good = errors.length === 0 && wrong.length === 0;
    if (!good) ok = false;
    console.log(`${good ? "ok  " : "FAIL"} support ${tag}${wrong.length ? ` ${wrong.join("; ")}` : ""}${errors.length ? ` エラー: ${errors.join("; ")}` : ""}`);
    await context.close();
  }
  return ok;
}
