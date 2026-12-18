// 保存とバックアップの画面（設定のメニューの「保存とバックアップ」。panel/view-store.js）を撮って確かめる。shots.mjs から呼ぶ。
// 見本（デザインキャンバスの「保存とバックアップの画面」の Store0〜7）の 8 つの様子を、幅 360px で撮る。画像は store-360-<場面>.png。
//   menu（Store0。設定のメニュー）・on（Store1。バックアップしている）・paused（Store2。止めていて送っていない分がある）・off（Store3。つないでいない）・
//   pending（Store4。送り直し待ち）・public（Store5。公開になっている）・refused（Store6。ON にして断られた）・connecting（Store7。つないでいる間）
// 1440px（大きな画面。ドロワーを並べたまま右に開く）は on だけを、明るい画面と暗い画面（store-1440-on-dark.png）で撮る。
// den のコンソールのツール（get_backup・connect_backup・set_backup_sync）は、ページの中の代用品の den（fake-den.mjs）の前に、ここの代用品が答える。

/**
 * ブラウザの中で動く、設定のツールの代用品。fake-den.mjs の __installDen を包み、設定のツールだけをここで答える（ほかは場面の代用品へ）。
 * 設定の様子は window.__canon（get_backup の形。時刻は window.__canonAt で今からのずれ）。window.__canonFail があれば connect_backup をその失敗で断る。
 * window.__canonHold を立てている間は connect_backup のレスポンスを止め、window.__canonRelease() で返す。呼んだものは window.__canonCalls に残す。
 */
export function fakeCanon() {
  const TOOLS = ["get_backup", "connect_backup", "set_backup_sync"];
  window.__canonCalls = [];
  window.__canonHold = false;
  let held = null;
  window.__canonRelease = () => {
    window.__canonHold = false;
    const go = held;
    held = null;
    if (go) go();
  };
  const pushed = () => ({ state: "pushed", pushed_at: Date.now(), error: null, retry_at: null });
  async function answer(tool, input) {
    const c = window.__canon;
    if (tool === "get_backup") {
      // window.__canonSlow（ミリ秒）があれば、読み直しを遅らせる（読み直すまでの間の形を確かめる）
      if (window.__canonSlow) await new Promise((resolve) => setTimeout(resolve, window.__canonSlow));
      // window.__canonReadFail があれば、読めない（den に届かない）
      if (window.__canonReadFail) throw { code: "unreachable", message: "den に届きません" };
      return structuredClone(c);
    }
    if (tool === "connect_backup") {
      if (window.__canonHold) await new Promise((resolve) => { held = resolve; });
      if (window.__canonFail) throw structuredClone(window.__canonFail);
      c.remote = { name: "origin", url: `https://github.com/${input.repo}.git`, repo: input.repo };
      c.visibility = "private";
      c.push = c.sync ? pushed() : { state: "no_commits", pushed_at: null, error: null, retry_at: null };
      return { remote: c.remote, created: true, visibility: "private", replaced: false, sync: c.sync, pushed: c.sync, push_error: null };
    }
    // set_backup_sync
    const changed = c.sync !== input.sync;
    c.sync = input.sync;
    if (c.remote && input.sync) c.push = pushed();
    else if (c.remote && c.push && c.push.state !== "pushed") c.push = { ...c.push, state: "paused", error: null, retry_at: null };
    return { sync: c.sync, changed, connected: !!c.remote, pushed: !!c.remote && input.sync, push_error: null };
  }
  const install = window.__installDen;
  window.__installDen = (den) => install({
    ...den,
    call(tool, input, signal) {
      if (!TOOLS.includes(tool)) return den.call(tool, input, signal);
      window.__canonCalls.push({ tool, input });
      return answer(tool, input);
    },
  });
}

const MIN = 60_000, H = 60 * MIN, D = 24 * H;
const REMOTE = { name: "origin", url: "https://github.com/cognitom/den-config.git", repo: "cognitom/den-config" };
const BASE = { dir: "~/.config/den", account: "cognitom" };
/** 見本の様子ごとの設定。時刻（pushed_at・retry_at）は撮るときの今からのずれ。 */
const CANONS = {
  on: { ...BASE, remote: REMOTE, sync: true, visibility: "private", push: { state: "pushed", pushed_at: -3 * MIN, error: null, retry_at: null } },
  paused: { ...BASE, remote: REMOTE, sync: false, visibility: "private", push: { state: "paused", pushed_at: -3 * D, error: null, retry_at: null } },
  off: { ...BASE, remote: null, sync: true, visibility: null, push: null },
  // 送り直すのは 59 分 30 秒後（切り上げて「1 時間後」）
  pending: { ...BASE, remote: REMOTE, sync: true, visibility: "private", push: { state: "pending", pushed_at: -2 * H, error: "push: could not read from remote repository", retry_at: 60 * MIN - 30_000 } },
  // GitHub でないつなぎ先（repo が null）。止めている
  gitlab: { ...BASE, remote: { name: "origin", url: "git@gitlab.com:me/cfg.git", repo: null }, sync: false, visibility: null, push: { state: "paused", pushed_at: -5 * MIN, error: null, retry_at: null } },
  public: { ...BASE, remote: REMOTE, sync: true, visibility: "public", push: { state: "pushed", pushed_at: -3 * MIN, error: null, retry_at: null } },
};

/** 撮る幅。1440 は大きな画面（0.875 倍、ドロワーを並べる）。 */
const SIZES = [
  { width: 360, height: 800, options: { deviceScaleFactor: 2 }, dock: false, all: true },
  { width: 1440, height: 960, options: { screen: { width: 1440, height: 960 }, deviceScaleFactor: 2, hasTouch: false }, dock: true, all: false },
];
/** 撮る幅の一覧（shots.mjs が幅ごとに分けて同時に撮る）。 */
export const STORE_WIDTHS = SIZES.map((s) => s.width);

/**
 * 保存とバックアップの画面を撮って確かめる。scene は人格を出す場面（scenes.mjs の normalScene）、addStub は場面の代用品の den を入れる関数。
 * width を渡せば、その幅だけを撮る。違う点を出し、1 つでもあれば false を返す。
 */
export async function storeShots({ browser, scene, pageOf, addStub, out, width: only }) {
  let ok = true;
  for (const size of SIZES.filter((s) => only === undefined || s.width === only)) {
    const { width, height } = size;
    const context = await browser.newContext({ viewport: { width, height }, colorScheme: "light", ...size.options });
    const page = await context.newPage();
    const errors = [];
    const wrong = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.addInitScript(() => {
      window.__color = (v) => {
        const probe = document.createElement("span");
        probe.style.color = `var(${v})`;
        document.body.appendChild(probe);
        const c = getComputedStyle(probe).color;
        probe.remove();
        return c;
      };
    });
    await addStub(page, { scope: scene.scope, payloads: scene.payloads, storage: scene.storage, client: scene.client }, () => page.addInitScript(fakeCanon));
    await page.goto(pageOf(scene), { waitUntil: "load" });
    await page.waitForSelector("#drawer .nvitem", { state: "attached" });
    await page.evaluate(() => document.fonts.ready);
    const shoot = async (what) => {
      await page.mouse.move(0, 0);
      await page.screenshot({ path: `${out}/store-${width}-${what}.png`, animations: "disabled" });
    };
    /** 大きな画面では、暗い画面でも撮る（<what>-dark）。撮れなくても明るい画面に戻す。 */
    const shootDark = async (what) => {
      if (size.all) return;
      await page.emulateMedia({ colorScheme: "dark" });
      try {
        await shoot(`${what}-dark`);
      } finally {
        await page.emulateMedia({ colorScheme: "light" });
      }
    };
    const check = async (label, fn) => {
      try {
        await fn();
      } catch (error) {
        wrong.push(`${label}: ${error.message.split("\n")[0]}`);
      }
    };
    const calls = () => page.evaluate(() => window.__canonCalls.filter((c) => c.tool !== "get_backup"));
    /** 設定の様子を key のものにする（時刻は今からのずれを今の時刻に直す）。 */
    const setCanon = (key) => page.evaluate((c) => {
      const now = Date.now();
      const at = (v) => (v === null ? null : now + v);
      window.__canon = { ...c, push: c.push && { ...c.push, pushed_at: at(c.push.pushed_at), retry_at: at(c.push.retry_at) } };
      window.__canonCalls = [];
      window.__canonFail = null;
    }, CANONS[key]);
    /** 設定のメニューを開く。並べられない幅では、先に「☰」でドロワーを開く。 */
    const openMenu = async () => {
      if (!(await page.evaluate(() => document.documentElement.classList.contains("den-dock")))) {
        await page.click("#drawerBtn");
        await page.waitForSelector(".drawer.open");
        await page.waitForTimeout(300);
      }
      await page.click("#acctbtn");
      await page.waitForSelector("#acctmenu:not([hidden])");
    };
    /** 設定のメニューの「保存とバックアップ」で開く。開いていれば「‹」で閉じてから開き直す（読み直す）。 */
    const openStore = async () => {
      if (await page.$("#storeBack")) {
        await page.click("#storeBack");
        // 戻るで層を外し終わるまで待つ（着く前に開き直すと、着いたときに閉じる）
        await page.waitForFunction(() => !document.getElementById("store") && !history.state?.den?.layer);
        await page.waitForTimeout(150);
      }
      await openMenu();
      await page.click("#openStore");
      await page.waitForSelector("#storeSync");
      await page.waitForTimeout(250);
    };
    /** 画面を開いたまま、ドロワーを重ねて開く（画面には「☰」がないので、shots-repos.mjs と同じく開くアイコンのボタンを置いて押す）。 */
    const drawerOver = async () => {
      await page.evaluate(() => {
        const b = document.createElement("button");
        b.dataset.openDrawer = "";
        document.body.append(b);
        b.click();
        b.remove();
      });
      await page.waitForSelector(".drawer.open");
      await page.waitForTimeout(300);
    };
    /** 画面の今の様子。 */
    const look = () => page.evaluate(() => {
      const text = (sel) => document.querySelector(sel)?.textContent.replace(/\s+/g, " ").trim() ?? null;
      const sw = document.getElementById("storeSync");
      const input = document.getElementById("storeRepo");
      return {
        title: text("#store .rtitle"),
        secs: [...document.querySelectorAll("#store .ssec")].map((h) => h.textContent.trim()),
        rows: [...document.querySelectorAll("#store .srow")].map((r) => r.querySelector(".sname").textContent.trim()),
        dir: text("#storeDir .sval"),
        on: sw?.getAttribute("aria-checked") ?? null,
        swDisabled: !!sw?.disabled,
        swBg: sw ? getComputedStyle(sw).backgroundColor : null,
        accent: window.__color("--accent"),
        input: input ? input.value : null,
        invalid: input?.getAttribute("aria-invalid") ?? null,
        inputBorder: input ? getComputedStyle(input).borderTopColor : null,
        crit: window.__color("--crit"),
        warn: window.__color("--warn"),
        repoText: text("#storeRepoText"),
        vis: text("#storeVis .sval"),
        visColor: document.querySelector("#storeVis .sval") ? getComputedStyle(document.querySelector("#storeVis .sval")).color : null,
        last: text("#storeLast .slast"),
        lastOk: !!document.querySelector("#storeLast .sok svg"),
        sub: text("#storeLast .ssub"),
        hint: text("#storeHint"),
        fail: text("#storeFail"),
        failColor: document.getElementById("storeFail") ? getComputedStyle(document.getElementById("storeFail")).color : null,
        pushErr: text("#storePushErr"),
        pushErrColor: document.getElementById("storePushErr") ? getComputedStyle(document.getElementById("storePushErr")).color : null,
        pub: text("#storePublic"),
        busy: text("#storeBusy"),
        spin: !!document.querySelector("#storeBusy .zspin"),
        // カードの盤（会議と共有のメモリの画面と同じ）。地は --ground、ヘッダーの下に線はなく、束は枠のない --card のカード（角 --card-r、左右 12px）。カードの中の行に線はない
        board: (() => {
          const vr = document.getElementById("store").getBoundingClientRect();
          const head = getComputedStyle(document.getElementById("storeHead"));
          const sec = document.querySelector("#store .ssec");
          const rootStyle = getComputedStyle(document.documentElement);
          const line = (el) => ["Top", "Bottom"].some((k) => getComputedStyle(el)[`border${k}Style`] !== "none" && parseFloat(getComputedStyle(el)[`border${k}Width`]) > 0);
          return {
            ground: getComputedStyle(document.body).backgroundColor === window.__color("--ground"),
            headLine: head.borderBottomStyle !== "none" && parseFloat(head.borderBottomWidth) > 0,
            sec: sec && { size: getComputedStyle(sec).fontSize, color: getComputedStyle(sec).color === window.__color("--muted"), left: Math.round(sec.getBoundingClientRect().left - vr.left) },
            cards: [...document.querySelectorAll("#store .scard")].map((c) => {
              const s = getComputedStyle(c);
              const r = c.getBoundingClientRect();
              return {
                bg: s.backgroundColor === window.__color("--card"), border: line(c),
                radius: s.borderTopLeftRadius === rootStyle.getPropertyValue("--card-r").trim(), left: Math.round(r.left - vr.left),
              };
            }),
            lines: [...document.querySelectorAll("#store .scard > *")].filter(line).map((el) => el.id || el.className),
          };
        })(),
        status: !!document.querySelector("#statusbar *"),
        over: [document.documentElement, document.getElementById("storeBody")].filter((el) => el && el.scrollWidth - el.clientWidth > 0).map((el) => el.id || el.tagName),
      };
    });
    const expect = (label, v, want) => {
      for (const [k, w] of Object.entries(want)) {
        const got = v[k];
        if (JSON.stringify(got) !== JSON.stringify(w)) wrong.push(`${label}: ${k} が ${JSON.stringify(got)}（${JSON.stringify(w)} のはず）`);
      }
      if (v.over.length) wrong.push(`${label}: 横スクロール ${v.over.join(", ")}`);
    };
    const GITHUB_ROWS = ["保存先", "GitHub にバックアップ", "バックアップ先", "公開範囲", "最後のバックアップ"];

    // Store0: 設定のメニューは上から「ログアウト」、区切りの線、「保存とバックアップ」「ログフィルター」「コマンドフィルター」「会議と共有のメモリ」
    if (size.all) {
      await check("メニュー", async () => {
        await openMenu();
        const items = await page.$$eval("#acctmenu > *", (els) => els.map((el) => (el.getAttribute("role") === "separator" ? "--" : el.textContent.trim())));
        if (items.join() !== "ログアウト,--,保存とバックアップ,ログフィルター,コマンドフィルター,会議と共有のメモリ") wrong.push(`メニューの項目が違う: ${items.join()}`);
        await shoot("menu");
        await page.keyboard.press("Escape");
        if (await page.$(".drawer.open")) {
          await page.keyboard.press("Escape");
          await page.waitForTimeout(300);
        }
      });
    }

    // Store1: バックアップしている。スイッチは ON（--accent）、バックアップ先は字だけ、非公開、✓ 3 分前
    await check("バックアップしている", async () => {
      await setCanon("on");
      await openStore();
      const v = await look();
      expect("バックアップしている", v, {
        title: "保存とバックアップ", secs: ["ローカル", "GitHub"], rows: GITHUB_ROWS, dir: "~/.config/den", on: "true", input: null, repoText: "cognitom/den-config",
        vis: "非公開", last: "3分前", lastOk: true, sub: null, hint: null, pub: null, status: false,
      });
      if (v.swBg !== v.accent) wrong.push(`バックアップしている: スイッチが --accent でない ${v.swBg}`);
      // カードの盤。地は --ground、ヘッダーの下に線はない。2 つの束は枠のない --card のカードで、中の行に線はない。
      // 段の見出しは 15px の --muted で、カードと同じ左に置く。大きな画面は 0.875 倍に縮めるので、大きさと左のあきは小さな画面でだけ見る
      const b = v.board;
      if (!b.ground || b.headLine) wrong.push(`バックアップしている: カードの盤でない ${JSON.stringify({ ground: b.ground, headLine: b.headLine })}`);
      const wantCard = { bg: true, border: false, radius: true, ...(size.all ? { left: 12 } : {}) };
      if (b.cards.length !== 2) wrong.push(`バックアップしている: カードが ${b.cards.length} 枚`);
      b.cards.forEach((c, n) => {
        const got = Object.fromEntries(Object.keys(wantCard).map((k) => [k, c[k]]));
        if (JSON.stringify(got) !== JSON.stringify(wantCard)) wrong.push(`バックアップしている: ${n + 1} 枚目のカードが違う ${JSON.stringify(got)}`);
      });
      if (b.lines.length) wrong.push(`バックアップしている: カードの中の行に線 ${b.lines.join(", ")}`);
      const wantSec = { color: true, ...(size.all ? { size: "15px", left: 12 } : {}) };
      const gotSec = b.sec && Object.fromEntries(Object.keys(wantSec).map((k) => [k, b.sec[k]]));
      if (JSON.stringify(gotSec) !== JSON.stringify(wantSec)) wrong.push(`バックアップしている: 段の見出しが違う ${JSON.stringify(gotSec)}`);
      const focused = await page.evaluate(() => document.activeElement?.id);
      if (focused !== "storeBack") wrong.push(`開いたら「‹」にフォーカスしない: ${focused}`);
      if (size.dock) {
        const d = await page.evaluate(() => ({ left: document.getElementById("store").getBoundingClientRect().left, right: document.getElementById("drawer").getBoundingClientRect().right }));
        if (Math.abs(d.left - d.right) > 1) wrong.push(`ドロワーの右に開いていない: ${d.left} ${d.right}`);
      }
      await shoot("on");
      await shootDark("on");
      // 1 列の幅で設定の画面の上に重ねたドロワー。ホームから開いたときと同じカードの盤のドロワーで、「☰」は丸い形。444px に広げて撮り、幅を戻して閉じる
      if (!size.dock) {
        await page.setViewportSize({ width: 444, height: 858 });
        await drawerOver();
        const m = await page.$eval("#drawerMenu", (el) => ({ radius: getComputedStyle(el).borderRadius }));
        if (m.radius !== "50%") wrong.push(`ドロワーの「☰」が丸い形でない: ${JSON.stringify(m)}`);
        await page.mouse.move(0, 0);
        await page.screenshot({ path: `${out}/store-444-drawer.png`, animations: "disabled" });
        await page.keyboard.press("Escape");
        await page.waitForFunction(() => !document.querySelector(".drawer.open"));
        // 2 列で、レールも重ねて出す幅（830px。列を並べる 800px から、レールを並べる 840px より狭い）では、ドロワーの見出しは画面のヘッダー（--dh-h）と同じ高さ、幅は 352px のまま
        await page.setViewportSize({ width: 830, height: 858 });
        await page.waitForTimeout(200);
        await drawerOver();
        const two = await page.evaluate(() => ({ head: document.querySelector(".nvh").getBoundingClientRect().height, view: document.getElementById("storeHead").getBoundingClientRect().height, drawer: document.getElementById("drawer").getBoundingClientRect().width }));
        if (two.head !== two.view || two.drawer !== 352) wrong.push(`2 列で重ねたドロワーの見出しか幅が違う: ${JSON.stringify(two)}`);
        await page.keyboard.press("Escape");
        await page.waitForFunction(() => !document.querySelector(".drawer.open"));
        await page.setViewportSize({ width, height });
        await page.waitForTimeout(200);
      }
    });

    // レールの「リポジトリ」の画面（#1204）の上に、設定の画面を開く。ほかの設定の画面から替えても、「‹」で 1 回でリポジトリの画面に戻る
    if (size.dock) {
      await check("リポジトリの画面と行き来", async () => {
        await page.click("#storeBack");
        await page.waitForFunction(() => !document.getElementById("store") && !history.state?.den?.layer);
        await page.click("#nav-repos");
        await page.waitForSelector("#repos");
        await openMenu();
        await page.click("#openMeeting");
        await page.waitForSelector("#meeting");
        await openMenu();
        await page.click("#openStore");
        await page.waitForSelector("#storeSync");
        const v = await page.evaluate(() => ({ under: !!document.getElementById("repos") || !!document.getElementById("meeting"), layer: history.state?.den?.layer ?? null }));
        if (v.under || v.layer !== "store") wrong.push(`保存とバックアップの画面に替わらない: ${JSON.stringify(v)}`);
        await page.click("#storeBack");
        await page.waitForTimeout(600);
        const w = await page.evaluate(() => ({ repos: !!document.getElementById("repos"), store: !!document.getElementById("store"), layer: history.state?.den?.layer ?? null }));
        if (!w.repos || w.store || w.layer) wrong.push(`「‹」でリポジトリの画面に戻らない: ${JSON.stringify(w)}`);
        await page.goBack();
        await page.waitForSelector("#repos", { state: "detached" });
      });
    }

    if (size.all) {
      // Store2: 止めていて、送っていない分がある。バックアップ先はフィールドで替えられ、最後に送れた日時と、まとめて送る添え書き
      await check("止めている", async () => {
        await setCanon("paused");
        await openStore();
        const v = await look();
        expect("止めている", v, {
          rows: GITHUB_ROWS, on: "false", input: "cognitom/den-config", repoText: null, vis: "非公開", lastOk: false,
          hint: "ON にすると、このバックアップ先へ送ります。止めていた間の分もまとめて送ります。",
        });
        if (!/^\d{1,2}\/\d{1,2} \d{1,2}:\d{2}$/.test(v.last ?? "")) wrong.push(`止めている: 最後のバックアップが日時でない ${v.last}`);
        await shoot("paused");
        // スイッチの位置を見張る（読み直しを遅らせ、読み直すまでに前の位置へ跳ね戻らないか）
        await page.evaluate(() => {
          window.__canonSlow = 800;
          window.__switchSeen = [];
          const seen = () => {
            const sw = document.getElementById("storeSync");
            window.__switchSeen.push(`${sw?.getAttribute("aria-checked")}${document.getElementById("storeRepo") ? "+欄" : ""}`);
          };
          window.__switchObs = new MutationObserver(seen);
          window.__switchObs.observe(document.getElementById("storeBody"), { subtree: true, childList: true, attributes: true, attributeFilter: ["aria-checked"] });
        });
        const seenAfter = async () => {
          const s = await page.evaluate(() => window.__switchSeen.splice(0));
          // 押した後は替えた先の位置だけ（前の位置とフィールドが出ない）
          return [...new Set(s)];
        };
        // ON にすると、同じつなぎ先なのでつなぎ直さず、再開だけを頼む
        await page.click("#storeSync");
        await page.waitForFunction(() => document.getElementById("storeSync")?.getAttribute("aria-checked") === "true" && !document.getElementById("storeSync").disabled && !!document.getElementById("storeLast"));
        const onSeen = await seenAfter();
        if (onSeen.join() !== "true") wrong.push(`止めている: ON にした後、読み直すまでにスイッチか欄が跳ね戻る ${onSeen.join()}`);
        const c = await calls();
        if (JSON.stringify(c) !== JSON.stringify([{ tool: "set_backup_sync", input: { sync: true } }])) wrong.push(`止めている: ON にしたときの呼び出しが違う ${JSON.stringify(c)}`);
        // OFF にすると、止めるだけを頼み、バックアップ先を替えられる形に戻る
        await page.evaluate(() => { window.__canonCalls = []; });
        await page.click("#storeSync");
        await page.waitForSelector("#storeRepo");
        const offSeen = await seenAfter();
        if (offSeen.join() !== "false,false+欄") wrong.push(`止めている: OFF にした後、読み直すまでにスイッチが跳ね戻る ${offSeen.join()}`);
        await page.evaluate(() => { window.__switchObs.disconnect(); window.__canonSlow = 0; });
        const c2 = await calls();
        if (JSON.stringify(c2) !== JSON.stringify([{ tool: "set_backup_sync", input: { sync: false } }])) wrong.push(`止めている: OFF にしたときの呼び出しが違う ${JSON.stringify(c2)}`);
      });

      // Store3: つないでいない。バックアップ先の初めの値は <gh のアカウント>/den-config。公開範囲と最後のバックアップは出さない
      await check("つないでいない", async () => {
        await setCanon("off");
        await openStore();
        const v = await look();
        expect("つないでいない", v, {
          rows: ["保存先", "GitHub にバックアップ", "バックアップ先"], on: "false", input: "cognitom/den-config", vis: null, last: null,
          hint: "ON にすると、このリポジトリへ送ります。なければ非公開で作ります。",
        });
        await shoot("off");
      });

      // Store4: 送り直し待ち。最後に送れた時刻の下に理由と送り直す旨、下に git の理由を --warn で
      await check("送り直し待ち", async () => {
        await setCanon("pending");
        await openStore();
        const v = await look();
        expect("送り直し待ち", v, {
          on: "true", last: "2時間前", lastOk: false, sub: "送れませんでした。1 時間後に送り直します", pushErr: "push: could not read from remote repository",
        });
        if (v.pushErrColor !== v.warn) wrong.push(`送り直し待ち: 理由が --warn でない ${v.pushErrColor}`);
        await shoot("pending");
      });

      // Store5: 公開になっている。公開範囲を --warn で「公開」、下に注意
      await check("公開", async () => {
        await setCanon("public");
        await openStore();
        const v = await look();
        expect("公開", v, { on: "true", vis: "公開", last: "3分前", pub: "このリポジトリは公開になっています。コマンドフィルターやメモリが誰でも読めます。GitHub で非公開に戻してください。" });
        if (v.visColor !== v.warn) wrong.push(`公開: 公開範囲が --warn でない ${v.visColor}`);
        await shoot("public");
      });

      // Store6: ON にして断られた（履歴が別）。スイッチを OFF に戻し、バックアップ先のフィールドを --crit の枠にして、下に理由を出す
      await check("断られた", async () => {
        await setCanon("off");
        await openStore();
        await page.fill("#storeRepo", "cognitom/old-config");
        await page.evaluate(() => {
          // den の conflict（409）は、HTTP サーバーでは tool_error で届く（代用品の den は tool_error を 400 で返す）
          window.__canonFail = { code: "tool_error", message: "cognitom/old-config には手元の設定と別の履歴があります。空のリポジトリか、まだないリポジトリか、前にこの設定をバックアップしていたリポジトリを選んでください" };
        });
        await page.click("#storeSync");
        await page.waitForSelector("#storeFail");
        // 断られたら、読み直すまでスイッチを押せない
        await page.waitForFunction(() => !document.getElementById("storeSync").disabled);
        const v = await look();
        expect("断られた", v, { on: "false", input: "cognitom/old-config", invalid: "true", hint: null, swDisabled: false });
        if (!/^cognitom\/old-config には手元の設定と別の履歴があります/.test(v.fail ?? "")) wrong.push(`断られた: 理由が違う ${v.fail}`);
        if (v.failColor !== v.crit || v.inputBorder !== v.crit) wrong.push(`断られた: 理由か欄の枠が --crit でない ${v.failColor} ${v.inputBorder}`);
        const c = await calls();
        if (JSON.stringify(c) !== JSON.stringify([{ tool: "connect_backup", input: { repo: "cognitom/old-config", visibility: "private" } }])) wrong.push(`断られた: 呼び出しが違う ${JSON.stringify(c)}`);
        await shoot("refused");
        // 打ち直したら理由を消す
        await page.fill("#storeRepo", "cognitom/den-config");
        if (await page.$("#storeFail")) wrong.push("断られた: 打ち直しても理由が残る");
        // GitHub の URL で打っても owner/repo にそろえてつなぎ、断られたらフィールドは打った字のまま
        await page.fill("#storeRepo", "https://github.com/Cognitom/Old-Config.git");
        await page.evaluate(() => { window.__canonCalls = []; });
        await page.click("#storeSync");
        await page.waitForSelector("#storeFail");
        await page.waitForFunction(() => !document.getElementById("storeSync").disabled);
        const u = await look();
        expect("URL で打って断られた", u, { input: "https://github.com/Cognitom/Old-Config.git" });
        const cu = await calls();
        if (JSON.stringify(cu) !== JSON.stringify([{ tool: "connect_backup", input: { repo: "Cognitom/Old-Config", visibility: "private" } }])) wrong.push(`URL で打って断られた: 呼び出しが違う ${JSON.stringify(cu)}`);
        // GitHub でない URL や崩れた値は、den を呼ばずに手元で断る
        for (const typed of ["https://gitlab.com/me/cfg", "git@gitlab.com:me/cfg.git", "gitlab.com/me/cfg", "me"]) {
          await page.fill("#storeRepo", typed);
          await page.evaluate(() => { window.__canonCalls = []; });
          await page.click("#storeSync");
          await page.waitForSelector("#storeFail");
          const w = await look();
          if (w.fail !== "バックアップ先を owner/repo の形で書いてください" || w.input !== typed) wrong.push(`${typed}: 手元で断らない ${w.fail} ${w.input}`);
          if ((await calls()).length) wrong.push(`${typed}: den を呼んだ`);
        }
        await page.evaluate(() => { window.__canonFail = null; });
      });

      // 開き直したら、読み直すまでスイッチを押せない（前に開いたときの様子で替えない）
      await check("読み直すまで", async () => {
        await setCanon("paused");
        await page.evaluate(() => { window.__canonSlow = 800; });
        await page.click("#storeBack");
        await page.waitForFunction(() => !document.getElementById("store") && !history.state?.den?.layer);
        await openMenu();
        await page.click("#openStore");
        await page.waitForSelector("#storeSync");
        const before = await look();
        if (!before.swDisabled) wrong.push("読み直すまで: 前の様子のままスイッチを押せる");
        await page.waitForFunction(() => !document.getElementById("storeSync").disabled);
        const after = await look();
        expect("読み直した後", after, { on: "false", input: "cognitom/den-config", vis: "非公開" });
        // 替えた後に読み直せなければ、替えた分を当て、送った様子は「読めません」
        await page.evaluate(() => { window.__canonSlow = 0; window.__canonReadFail = true; window.__canonCalls = []; });
        await page.click("#storeSync");
        await page.waitForFunction(() => !document.getElementById("storeBusy"));
        const failed = await look();
        expect("替えた後に読み直せない", failed, { on: "true", swDisabled: false, last: "読めません", vis: "非公開" });
        await page.evaluate(() => { window.__canonReadFail = false; });
      });

      // Store7: つないでいる間。スイッチは ON のまま薄くして押せず、バックアップ先は字だけ、回るアイコンと「<バックアップ先> をつないでいます」
      await check("つないでいる", async () => {
        await setCanon("off");
        await openStore();
        await page.evaluate(() => { window.__canonHold = true; });
        await page.click("#storeSync");
        await page.waitForSelector("#storeBusy");
        await page.waitForTimeout(200);
        const v = await look();
        expect("つないでいる", v, { on: "true", swDisabled: true, input: null, repoText: "cognitom/den-config", busy: "cognitom/den-config をつないでいます", spin: true, vis: null, last: null, hint: null });
        await shoot("connecting");
        await page.evaluate(() => window.__canonRelease());
        await page.waitForFunction(() => !document.getElementById("storeBusy") && !!document.getElementById("storeLast"));
        const after = await look();
        expect("つないだ後", after, { on: "true", swDisabled: false, vis: "非公開", last: "たった今", lastOk: true });
      });

      // GitHub でないつなぎ先（repo が null）。バックアップ先は URL のまま出し、ON は再開だけを頼む（つなぎ直さない）
      await check("GitHub でないつなぎ先", async () => {
        await setCanon("gitlab");
        await openStore();
        const v = await look();
        expect("GitHub でないつなぎ先", v, { on: "false", input: "git@gitlab.com:me/cfg.git", hint: "ON にすると、このバックアップ先へ送ります。止めていた間の分もまとめて送ります。" });
        await page.click("#storeSync");
        await page.waitForFunction(() => document.getElementById("storeSync")?.getAttribute("aria-checked") === "true" && !document.getElementById("storeSync").disabled);
        const c = await calls();
        if (JSON.stringify(c) !== JSON.stringify([{ tool: "set_backup_sync", input: { sync: true } }])) wrong.push(`GitHub でないつなぎ先: ON にしたときの呼び出しが違う ${JSON.stringify(c)}`);
      });

      // つないでいる間にほかのリポジトリへ移り、断られたら、次に開いたときに打ったバックアップ先と理由を出す
      await check("つないでいる間に移る", async () => {
        await setCanon("off");
        await openStore();
        await page.fill("#storeRepo", "cognitom/old-config");
        await page.evaluate(() => {
          window.__canonHold = true;
          window.__canonFail = { code: "tool_error", message: "cognitom/old-config には手元の設定と別の履歴があります" };
        });
        await page.click("#storeSync");
        await page.waitForSelector("#storeBusy");
        await drawerOver();
        await page.click('#dlist .nvrow:not([aria-current="page"])');
        await page.waitForFunction(() => !document.getElementById("store"));
        await page.evaluate(() => window.__canonRelease());
        await page.waitForTimeout(400);
        await openMenu();
        await page.click("#openStore");
        await page.waitForSelector("#storeSync");
        await page.waitForTimeout(250);
        const v = await look();
        expect("つないでいる間に移る", v, { on: "false", input: "cognitom/old-config", invalid: "true", fail: "cognitom/old-config には手元の設定と別の履歴があります" });
        // 「‹」で閉じたら、打ちかけと理由を捨てる
        await page.click("#storeBack");
        await page.waitForFunction(() => !document.getElementById("store") && !history.state?.den?.layer);
        await openMenu();
        await page.click("#openStore");
        await page.waitForSelector("#storeSync");
        const w = await look();
        expect("閉じて開き直す", w, { input: "cognitom/den-config", fail: null });
        await page.click("#storeBack");
        await page.waitForFunction(() => !document.getElementById("store") && !history.state?.den?.layer);
      });

      // 会議と共有のメモリの画面 → ドロワー → 保存とバックアップの画面 → ドロワーで、表示中のリポジトリの行を押すと、積んだ層をまとめて戻り、どちらの画面も開き直さない
      await check("重ねた層からリポジトリの画面へ", async () => {
        await openMenu();
        await page.click("#openMeeting");
        await page.waitForSelector("#meeting");
        await page.waitForTimeout(250);
        await drawerOver();
        await page.click("#acctbtn");
        await page.click("#openStore");
        await page.waitForSelector("#storeSync");
        await page.waitForTimeout(250);
        await drawerOver();
        await page.click('#dlist .nvrow[aria-current="page"]');
        await page.waitForTimeout(800);
        const v = await page.evaluate(() => ({ meeting: !!document.getElementById("meeting"), store: !!document.getElementById("store"), drawer: document.getElementById("drawer").classList.contains("open"), layer: history.state?.den?.layer ?? null }));
        if (v.meeting || v.store || v.drawer || v.layer) wrong.push(`重ねた層からリポジトリの画面に戻らない: ${JSON.stringify(v)}`);
      });

      // 「‹」で前の画面に戻り、積んだ層を外す
      await openStore();
      await check("戻る", async () => {
        await page.click("#storeBack");
        await page.waitForFunction(() => !document.getElementById("store"));
        await page.waitForTimeout(300);
        const layer = await page.evaluate(() => history.state?.den?.layer ?? null);
        if (layer) wrong.push(`戻っても履歴に層が残る: ${layer}`);
      });
    }

    const good = errors.length === 0 && wrong.length === 0;
    if (!good) ok = false;
    console.log(`${good ? "ok  " : "FAIL"} store ${width}px${wrong.length ? ` ${wrong.join("; ")}` : ""}${errors.length ? ` エラー: ${errors.join("; ")}` : ""}`);
    await context.close();
  }
  return ok;
}
