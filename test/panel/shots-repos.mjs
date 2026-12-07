// リポジトリの画面（設定のメニューの「リポジトリと担当」。panel/view-repos.js）を撮って確かめる。shots.mjs から呼ぶ。
// 一覧・編集・メンバー・追加（クローンしている間も）・スキャンの結果・クローンを、幅 360px（スマホ。シート）、444px（折りたたみ端末を閉じた形。シート）、
// 883px（Fold を開いた。2 列で、編集は右のペイン、追加とスキャンは真ん中のダイアログ）、1440px（大きな画面。ドロワーを並べたまま右に開く）で撮る。
// 画像は repos-<幅>-<場面>.png。883px と 1440px の edit と members は暗い画面でも撮る（repos-<幅>-edit-dark.png）。
// den のコンソールのツール（list_repos・add_repo・preview_scan・edit_repo・clone_repo）は、ページの中の代用品の den（fake-den.mjs）の前に、ここの代用品が答える。

/** 代用品の den の repos.json。見本（デザインキャンバスの「リポジトリの画面」）と同じ顔ぶれ。 */
const SEED = {
  repos: [
    { name: "den", repo: "cognitom/den", path: "~/projects/den", emoji: "🦊", display_name: "", group: null, present: true },
    { name: "dotfiles", repo: "cognitom/dotfiles", path: "~/projects/dotfiles", emoji: "🔧", display_name: "", group: "dotfiles", present: true },
    { name: "api", repo: "cognitom/api", path: "~/projects/api", emoji: "🔌", display_name: "", group: null, present: true },
    { name: "recipes", repo: "example/recipes", path: "~/projects/recipes", emoji: "🍳", display_name: "レシピ集", group: null, present: true },
    { name: "running", repo: "example/running", path: "~/projects/running", emoji: "🏃", display_name: "ランニング記録", group: null, present: false },
    // 追加したばかり（絵文字・表示名が空）。表示は 💻 と保存先の名前
    { name: "momy", repo: "cognitom/momy", path: "~/projects/momy", emoji: "", display_name: "", group: null, present: true },
    { name: "library", repo: "example-lib/library", path: "~/projects/library", emoji: "📚", display_name: "", group: "library", present: true },
  ],
  groups: [null, "dotfiles", "library"],
  scan: {
    candidates: [
      { name: "toy-pochi", repo: "cognitom/toy-pochi", path: "~/projects/toy-pochi" },
      { name: "sandbox", repo: "cognitom/sandbox", path: "~/projects/sandbox" },
      { name: "old-blog", repo: "cognitom/old-blog", path: "~/archive/old-blog" },
    ],
    conflicts: [{ name: "den", repo: "example-fork/den", path: "~/work/den", existing: { name: "den", repo: "cognitom/den", path: "~/projects/den" } }],
    skipped: [{ path: "~/projects/scratch", reason: "origin がありません" }],
  },
};

/**
 * ブラウザの中で動く、コンソールのツールの代用品。fake-den.mjs の __installDen を包み、リポジトリのツールだけをここで答える（ほかは場面の代用品へ）。
 * window.__repoHold[ツール] を立てている間はそのツールのレスポンスを止め、window.__repoRelease(ツール) で返す。呼んだものは window.__repoCalls に残す。
 */
export function fakeRepos(seed) {
  const repos = structuredClone(seed.repos);
  const TOOLS = ["list_repos", "add_repo", "preview_scan", "edit_repo", "clone_repo"];
  window.__repoCalls = [];
  window.__repoHold = {};
  const held = {};
  // 止めたレスポンスを返し、その後の呼び出しは止めない
  window.__repoRelease = (tool) => {
    window.__repoHold[tool] = false;
    const go = held[tool];
    delete held[tool];
    if (go) go();
  };
  const hold = async (tool) => {
    if (window.__repoHold[tool]) await new Promise((resolve) => { held[tool] = resolve; });
  };
  const base = (path) => path.replace(/\/+$/, "").split("/").pop();
  async function answer(tool, input) {
    if (tool === "list_repos") return { repos: structuredClone(repos), groups: [...seed.groups] };
    if (tool === "preview_scan") {
      await hold(tool);
      return structuredClone(seed.scan);
    }
    if (tool === "edit_repo") {
      const r = repos.find((x) => x.name === input.name);
      if (!r) throw { code: "tool_error", message: `リポジトリが見つかりません: ${input.name}` };
      for (const key of ["emoji", "display_name", "group", "merge_branches"]) if (input[key] !== undefined) r[key] = input[key];
      return structuredClone(r);
    }
    if (tool === "add_repo") {
      await hold(tool);
      const fail = window.__repoFail?.[input.dir];
      if (fail) throw { code: "tool_error", message: fail };
      const name = base(input.dir);
      if (repos.some((x) => x.name === name)) throw { code: "tool_error", message: `短縮名 ${name} はすでにあります` };
      repos.push({ name, repo: input.repo, path: input.dir, emoji: "", display_name: "", group: null, present: true });
      return { name, repo: input.repo, path: input.dir, cloned: true };
    }
    // clone_repo
    await hold(tool);
    const r = repos.find((x) => x.name === input.name);
    r.present = true;
    return structuredClone(r);
  }
  const install = window.__installDen;
  window.__installDen = (den) => install({
    ...den,
    call(tool, input, signal) {
      if (!TOOLS.includes(tool)) return den.call(tool, input, signal);
      window.__repoCalls.push({ tool, input });
      return answer(tool, input);
    },
  });
}

/** 撮る幅。444 は見本（キャンバスの「リポジトリと担当」）と同じ折りたたみ端末の閉じた形。883 は Pixel 10 Fold を開いた大きさ（1 倍、2 列）。1440 は大きな画面（0.875 倍、ドロワーを並べる）。 */
const SIZES = [
  { width: 360, height: 800, options: { deviceScaleFactor: 2 }, wide: false, dock: false },
  { width: 444, height: 970, options: { deviceScaleFactor: 2 }, wide: false, dock: false },
  { width: 883, height: 852, options: { screen: { width: 883, height: 852 }, deviceScaleFactor: 2.438 }, wide: true, dock: false },
  { width: 1440, height: 960, options: { screen: { width: 1440, height: 960 }, deviceScaleFactor: 2, hasTouch: false }, wide: true, dock: true },
];
/** 撮る幅の一覧（shots.mjs が幅ごとに分けて同時に撮る）。 */
export const REPO_WIDTHS = SIZES.map((s) => s.width);

/** 「ひと眠り（全員）」（#1074）を撮る幅。見本（キャンバスの「ひと眠り（全員）」の Na1〜Na6）と同じ 444px と 1440px。 */
const NAP_ALL_SIZES = SIZES.filter((s) => s.width === 444 || s.width === 1440);
export const NAP_ALL_WIDTHS = NAP_ALL_SIZES.map((s) => s.width);

/**
 * リポジトリの画面のヘッダーの「⋯」のメニューの「ひと眠り（全員）」（#1074）を撮って確かめる。画像は nap-all-<幅>-<場面>.png。
 * menu（見本の Na1・Na4）、confirm（Na5・Na6。狭い幅はシート、広い幅はダイアログ）、members（Na2。取っておいたオフの人格の時刻の左に月）、drawer（Na3。ドロワーの行にも月）。
 * scene はサポートのいる場面（shots.mjs の liaison-support）。width を渡せば、その幅だけを撮る。
 */
export async function napAllShots({ browser, scene, pageOf, addStub, out, width: only }) {
  let ok = true;
  for (const size of NAP_ALL_SIZES.filter((s) => only === undefined || s.width === only)) {
    const { width, height } = size;
    const context = await browser.newContext({ viewport: { width, height }, colorScheme: "light", ...size.options });
    const page = await context.newPage();
    const errors = [];
    const wrong = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await addStub(page, { scope: scene.scope, payloads: scene.payloads, storage: scene.storage, client: scene.client }, () => page.addInitScript(fakeRepos, SEED));
    await page.goto(pageOf(scene), { waitUntil: "load" });
    await page.waitForSelector("#dlist .row", { state: "attached" });
    await page.evaluate(() => document.fonts.ready);
    const shoot = async (what) => {
      await page.mouse.move(0, 0);
      await page.screenshot({ path: `${out}/nap-all-${width}-${what}.png`, animations: "disabled" });
    };
    const check = async (label, fn) => {
      try {
        await fn();
      } catch (error) {
        wrong.push(`${label}: ${error.message.split("\n")[0]}`);
      }
    };
    const openDrawer = async () => {
      if (await page.evaluate(() => document.documentElement.classList.contains("den-dock"))) return;
      await page.click("#drawerBtn");
      await page.waitForSelector(".drawer.open");
      await page.waitForTimeout(300);
    };
    /** セッションのあるオンライン・接続中とオフラインの人格の数（den の ask_nap_all と同じ数え方）と、オフの人格の id。 */
    const counts = scene.payloads.personas.filter((p) => p.session_id);
    const now = counts.filter((p) => p.state === "online" || p.state === "starting").length;
    const later = counts.filter((p) => p.state === "offline");

    await check("開く", async () => {
      await openDrawer();
      await page.click("#acctbtn");
      await page.click("#openRepos");
      await page.waitForSelector("#repoList .rrow");
      await page.waitForTimeout(250);
    });

    // ヘッダーの右端、「🛟 サポート」の右に「⋯」。押すとメニューの項目「ひと眠り（全員）」（アイコンなし）
    await check("メニュー", async () => {
      await page.click("#reposMore");
      await page.waitForSelector("#reposMenu:not([hidden])");
      const m = await page.evaluate(() => {
        const more = document.getElementById("reposMore").getBoundingClientRect();
        const sup = document.getElementById("supportOpen")?.getBoundingClientRect() ?? null;
        const head = document.getElementById("reposHead").getBoundingClientRect();
        const menu = document.getElementById("reposMenu").getBoundingClientRect();
        return {
          items: [...document.querySelectorAll("#reposMenu [role=menuitem]")].map((b) => `${b.textContent.trim()}:${!!b.querySelector("svg")}`),
          right: sup ? more.left >= sup.right : null,
          edge: Math.round(head.right - more.right),
          expanded: document.getElementById("reposMore").getAttribute("aria-expanded"),
          inside: menu.right <= innerWidth + 0.5 && menu.top >= more.bottom,
        };
      });
      if (m.items.join() !== "ひと眠り（全員）:false") wrong.push(`メニューの項目が違う: ${m.items.join()}`);
      if (m.right !== true) wrong.push("「⋯」が「サポート」の右にない");
      if (m.edge > 16) wrong.push(`「⋯」がヘッダーの右端にない: ${m.edge}`);
      if (m.expanded !== "true" || !m.inside) wrong.push(`メニューの開き方が違う: ${JSON.stringify(m)}`);
    });
    await shoot("menu");

    // 確認: 見出し、今すぐ頼む数と次にオンになったときに頼む数、「キャンセル」「ひと眠りを頼む」。Esc で閉じ、「⋯」にフォーカスを戻す（何も呼ばない）
    await check("確認", async () => {
      await page.click("#napAllOpen");
      await page.waitForSelector("#napAllSheet");
      await page.waitForTimeout(300);
      const c = await page.evaluate(() => {
        const s = document.getElementById("napAllSheet");
        const r = s.getBoundingClientRect();
        return {
          title: document.getElementById("napAllTitle").textContent,
          lines: [...s.querySelectorAll(".tlist li")].map((li) => li.textContent),
          buttons: [...s.querySelectorAll(".rbtns .btn")].map((b) => b.textContent.trim()).join(),
          dlg: s.classList.contains("rdlg"),
          bottom: Math.round(innerHeight - r.bottom),
          menu: !!document.querySelector("#reposMenu:not([hidden])"),
          focused: document.activeElement?.id,
          inert: document.querySelector(".layout").inert,
        };
      });
      if (c.title !== "全員にひと眠りを頼みますか") wrong.push(`確認の見出しが違う: ${c.title}`);
      const want = [`オンラインの ${now} 人には、今すぐ声をかけます`, `オフの ${later.length} 人には、次にオンになったときに声をかけます`];
      if (c.lines.join("|") !== want.join("|")) wrong.push(`確認の数が違う: ${c.lines.join("|")}`);
      if (c.buttons !== "キャンセル,ひと眠りを頼む") wrong.push(`確認のボタンが違う: ${c.buttons}`);
      if (size.wide ? !c.dlg : c.dlg || c.bottom !== 0) wrong.push(`確認の出し方が違う（${size.wide ? "ダイアログ" : "シート"}でない）: ${JSON.stringify(c)}`);
      if (c.menu || c.focused !== "napAllSheet" || !c.inert) wrong.push(`確認を開いた形が違う: ${JSON.stringify(c)}`);
    });
    await shoot("confirm");
    await check("確認を閉じる", async () => {
      await page.keyboard.press("Escape");
      await page.waitForSelector("#napAllSheet", { state: "detached" });
      const r = await page.evaluate(() => ({ focused: document.activeElement?.id, called: window.__calls.some((c) => c.tool === "ask_nap_all") }));
      if (r.focused !== "reposMore" || r.called) wrong.push(`確認を閉じた後の形が違う: ${JSON.stringify(r)}`);
    });

    // 頼む: ask_nap_all を呼び、頼んだ数を知らせる。取っておいたオフの人格には、メンバーの行とドロワーの行の時刻の左に月（字は出さない）
    await check("頼む", async () => {
      await page.click("#reposMore");
      await page.click("#napAllOpen");
      await page.waitForSelector("#napAllSheet");
      await page.click("#napAllGo");
      await page.waitForSelector("#napAllSheet", { state: "detached" });
      const toast = await page.waitForSelector("#toasts .toast", { timeout: 5000 }).then((el) => el.textContent()).catch(() => null);
      if (toast !== `${now} 人にひと眠りの声をかけました。オフの ${later.length} 人には、次にオンになったときに声をかけます`) wrong.push(`頼んだ知らせが違う: ${toast}`);
      const sent = await page.evaluate(() => window.__calls.filter((c) => c.tool === "ask_nap_all").map((c) => c.input));
      if (JSON.stringify(sent) !== JSON.stringify([{}])) wrong.push(`ask_nap_all の呼び方が違う: ${JSON.stringify(sent)}`);
      await page.waitForFunction(() => !document.querySelector("#toasts .toast"), null, { timeout: 8000 });
      await page.click('[data-repo-edit="den"]');
      await page.waitForSelector("#repoMembers .rmrow");
      await page.waitForTimeout(300);
      const rows = await page.$$eval("#repoMembers .rmrow", (els) => els.map((li) => `${li.querySelector(".rmname").textContent.replace(/（[^）]*）$/, "")}:${!!li.querySelector(".rmtime .nmoon svg")}:${li.querySelector(".rmtime").textContent.trim()}`));
      const moons = rows.filter((r) => r.split(":")[1] === "true").map((r) => r.split(":")[0]);
      if (moons.join() !== "デザイン,レビュー") wrong.push(`メンバーの月が違う: ${rows.join(" | ")}`);
    });
    await shoot("members");

    await check("ドロワー", async () => {
      if (!size.dock) {
        if (!size.wide) {
          await page.keyboard.press("Escape");
          await page.waitForSelector("#repoSheet", { state: "detached" });
        }
        await page.click("#reposBack");
        await page.waitForSelector("#bhead .bpn");
        await page.waitForTimeout(300);
        await openDrawer();
      }
      const ids = await page.$$eval("#dlist [data-go]", (els) => els.filter((el) => el.querySelector(".sub .nmoon svg")).map((el) => el.dataset.go));
      const want = later.filter((p) => !p.role || p.repo === "den").map((p) => p.id);
      // ドロワーで行を出すのは、メインと、担当のいるリポジトリの担当（全員オフラインのリポジトリはメインだけの畳んだ行で、時刻を出さない）
      if (!ids.length || ids.some((id) => !later.some((p) => p.id === id))) wrong.push(`ドロワーの月が違う: ${ids.join()}（取っておいた人格: ${want.join()}）`);
      if (!ids.includes("den--デザイン") || !ids.includes("den--レビュー")) wrong.push(`ドロワーの担当の行に月がない: ${ids.join()}`);
    });
    await shoot("drawer");

    const good = errors.length === 0 && wrong.length === 0;
    if (!good) ok = false;
    console.log(`${good ? "ok  " : "FAIL"} nap-all ${width}px${wrong.length ? ` ${wrong.join("; ")}` : ""}${errors.length ? ` エラー: ${errors.join("; ")}` : ""}`);
    await context.close();
  }
  return ok;
}

/** 横にはみ出している要素（ページと、画面の中のスクロールする箱）。 */
const overflow = (page) => page.evaluate(() => {
  const els = [document.documentElement, ...document.querySelectorAll("#repoList, #repoPane, #repoSheet")];
  return els.filter((el) => el.scrollWidth - el.clientWidth > 0).map((el) => el.id || el.tagName);
});

/**
 * リポジトリの画面を撮って確かめる。scene は人格を出す場面（shots.mjs の scenes の 1 つ）、addStub は場面の代用品の den を入れる関数。
 * width を渡せば、その幅だけを撮る。違う点を出し、1 つでもあれば false を返す。
 */
export async function repoShots({ browser, scene, pageOf, addStub, out, width: only }) {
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
    await addStub(page, { scope: scene.scope, payloads: scene.payloads, storage: scene.storage, client: scene.client }, () => page.addInitScript(fakeRepos, SEED));
    await page.goto(pageOf(scene), { waitUntil: "load" });
    await page.waitForSelector("#dlist .row", { state: "attached" });
    await page.evaluate(() => document.fonts.ready);
    const shoot = async (what) => {
      await page.mouse.move(0, 0);
      await page.screenshot({ path: `${out}/repos-${width}-${what}.png`, animations: "disabled" });
    };
    /** 広い幅（883px・1440px）では、暗い画面でも撮る（<what>-dark）。撮れなくても明るい画面に戻す。 */
    const shootDark = async (what) => {
      if (!size.wide) return;
      await page.emulateMedia({ colorScheme: "dark" });
      try {
        await shoot(`${what}-dark`);
      } finally {
        await page.emulateMedia({ colorScheme: "light" });
      }
    };
    const calls = (tool) => page.evaluate((t) => window.__repoCalls.filter((c) => c.tool === t).map((c) => c.input), tool);
    const check = async (label, fn) => {
      try {
        await fn();
      } catch (error) {
        wrong.push(`${label}: ${error.message.split("\n")[0]}`);
      }
    };

    // 設定のメニューの「リポジトリ」で開く。並べられない幅では、先に「☰」でドロワーを開く
    await check("開く", async () => {
      const docked = await page.evaluate(() => document.documentElement.classList.contains("den-dock"));
      if (docked !== size.dock) wrong.push(`ドロワーを${size.dock ? "並べていない" : "並べている"}`);
      if (!docked) {
        await page.click("#drawerBtn");
        await page.waitForSelector(".drawer.open");
        await page.waitForTimeout(300);
      }
      await page.click("#acctbtn");
      await page.waitForSelector("#acctmenu:not([hidden])");
      await page.click("#openRepos");
      await page.waitForSelector("#repoList .rrow");
      await page.waitForTimeout(250);
      const v = await page.evaluate(() => ({
        title: document.querySelector("#repos .rtitle")?.textContent,
        drawerOpen: document.getElementById("drawer").classList.contains("open"),
        menu: !document.getElementById("acctmenu")?.hidden,
        status: !!document.querySelector("#statusbar *"),
        pane: !!document.getElementById("repoPane"),
        left: document.getElementById("repos").getBoundingClientRect().left,
        drawerRight: document.getElementById("drawer").getBoundingClientRect().right,
        focused: document.activeElement?.id,
        tools: [...document.querySelectorAll(".rtools .btn")].map((b) => b.textContent.trim()),
      }));
      if (v.title !== "リポジトリと担当") wrong.push(`見出しが「リポジトリと担当」でない: ${v.title}`);
      if (v.drawerOpen || v.menu) wrong.push("開いてもドロワーかメニューが開いたまま");
      if (v.status) wrong.push("リポジトリの画面でフッター（タブの帯かステータスバー）を出している");
      if (v.pane !== size.wide) wrong.push(`編集の欄が${size.wide ? "ない" : "ある"}`);
      if (size.dock && Math.abs(v.left - v.drawerRight) > 1) wrong.push(`ドロワーの右に開いていない: ${v.left} ${v.drawerRight}`);
      if (v.focused !== "reposBack") wrong.push(`開いたら「‹」にフォーカスしない: ${v.focused}`);
      if (v.tools.join() !== "追加,スキャン") wrong.push(`上のボタンが「追加」「スキャン」でない: ${v.tools.join()}`);
    });

    // 一覧: 絵文字・名前・グループのバッジ・owner/repo・保存先。空の絵文字は 💻、空の表示名は保存先の名前。手元にないものは薄く、「手元にありません」と「クローン」
    await check("一覧", async () => {
      const rows = await page.$$eval("#repoList .rrow", (els) => els.map((el) => ({
        emoji: el.querySelector(".rem").textContent.trim(),
        name: el.querySelector(".rnm").textContent.trim(),
        tag: el.querySelector(".rtag")?.textContent.trim() ?? null,
        meta: el.querySelector(".rmeta").textContent.trim(),
        gone: el.classList.contains("gone"),
        miss: el.querySelector(".rmiss")?.textContent.trim() ?? null,
        clone: el.querySelector(".rclone")?.textContent.trim() ?? null,
        chev: !!el.querySelector(".rchev"),
        fade: getComputedStyle(el.querySelector(".rname")).opacity,
      })));
      const want = ["🦊 den", "🔧 dotfiles", "🔌 api", "🍳 レシピ集", "🏃 ランニング記録", "💻 momy", "📚 library"];
      if (rows.map((r) => `${r.emoji} ${r.name}`).join() !== want.join()) wrong.push(`並び・絵文字・名前が違う: ${rows.map((r) => `${r.emoji} ${r.name}`).join()}`);
      if (rows[1]?.tag !== "dotfiles" || rows[0]?.tag !== null) wrong.push("グループの札が違う");
      if (rows[5]?.meta !== "cognitom/momy · ~/projects/momy") wrong.push(`owner/repo と保存先が違う: ${rows[5]?.meta}`);
      const lunch = rows[4] ?? {};
      if (!lunch.gone || lunch.miss !== "ローカルにありません" || lunch.clone !== "クローン" || lunch.chev || !(Number(lunch.fade) < 1)) wrong.push(`手元にない行の形が違う: ${JSON.stringify(lunch)}`);
      if (rows.filter((r) => r.clone).length !== 1) wrong.push("手元にある行に「クローン」がある");
      const bad = await overflow(page);
      if (bad.length) wrong.push(`横スクロール: ${bad.join(", ")}`);
    });
    await shoot("list");

    // 一覧が縦にあふれる高さ（1440px）: スクロールの枠（#repoList）は一覧の列の幅いっぱいで、スクロールバーは編集のペインとの境のきわに出る。
    // カード（.rrows）の外寸は、ほかの設定の画面のカードと同じく最大 720px（#710）
    if (width === 1440) {
      await page.setViewportSize({ width, height: 480 });
      try {
        await page.waitForTimeout(250);
        await check("あふれる一覧", async () => {
          const s = await page.evaluate(() => {
            const list = document.getElementById("repoList");
            const col = list.closest(".rlistcol").getBoundingClientRect();
            const box = list.getBoundingClientRect();
            const card = list.querySelector(".rrows").getBoundingClientRect();
            const zoom = card.width / list.querySelector(".rrows").offsetWidth;
            return {
              over: list.scrollHeight - list.clientHeight,
              listRight: box.right, colRight: col.right, listLeft: box.left, colLeft: col.left,
              // 倍率をかける前の大きさ（CSS の 720px と比べる）
              card: Math.round(card.width / zoom),
              cardRight: card.right,
            };
          });
          if (!(s.over > 0)) wrong.push(`一覧が縦にあふれていない: ${s.over}`);
          if (Math.abs(s.listRight - s.colRight) > 1 || Math.abs(s.listLeft - s.colLeft) > 1) wrong.push(`スクロールの枠が一覧の列の幅いっぱいでない: ${JSON.stringify(s)}`);
          if (s.card !== 720) wrong.push(`カードの外寸が 720px でない: ${s.card}`);
          if (!(s.cardRight < s.listRight)) wrong.push(`カードがスクロールの枠の右端まで届いている: ${JSON.stringify(s)}`);
        });
        await shoot("list-scroll");
      } finally {
        await page.setViewportSize({ width, height });
        await page.waitForTimeout(250);
      }
    }

    // 編集: 行を押すと、狭い幅は下からのシート、広い幅は右のペインに開く。絵文字・表示名（空なら保存先の名前）・グループ（既定と、いまあるグループ）
    await check("編集", async () => {
      await page.click('[data-repo-edit="momy"]');
      const root = size.wide ? "#repoPane" : "#repoSheet";
      await page.waitForSelector(`${root} #repoEditForm`);
      await page.waitForTimeout(300);
      const e = await page.evaluate((root) => {
        const box = document.querySelector(root);
        const sheet = document.getElementById("repoSheet");
        return {
          heading: !!box.querySelector("#repoEditForm h2, #repoEditForm .rem"),
          first: box.querySelector("#repoEditForm > *").classList.contains("rfields"),
          info: [...box.querySelectorAll(".rinfo > li")].map((li) => `${li.querySelector(".ricon").getAttribute("aria-label")}:${li.querySelector(".rval").textContent.trim()}:${!!li.querySelector("svg")}:${/mono/i.test(getComputedStyle(li.querySelector(".rval")).fontFamily)}`),
          line: getComputedStyle(box.querySelector(".rinfo")).borderTopStyle,
          // アイコンの真ん中と、値の 1 行目の真ん中の差（値が折り返しても、アイコンは 1 行目の横）
          iconGap: [...box.querySelectorAll(".rinfo > li")].map((li) => {
            const icon = li.querySelector(".ricon svg").getBoundingClientRect();
            // 1 行目の箱（大きな画面の倍率がかかった後の大きさ）
            const range = document.createRange();
            range.selectNodeContents(li.querySelector(".rval"));
            const first = range.getClientRects()[0];
            return Math.abs(icon.top + icon.height / 2 - (first.top + first.height / 2));
          }),
          align: getComputedStyle(box.querySelector(".rinfo > li")).alignItems,
          label: sheet?.getAttribute("aria-label") ?? null,
          holder: box.querySelector("#repoDisplay").placeholder,
          chips: [...box.querySelectorAll(".rchip")].map((c) => `${c.textContent.trim()}${c.getAttribute("aria-checked") === "true" ? "*" : ""}`),
          buttons: [...box.querySelectorAll(".rbtns .btn")].map((b) => b.textContent.trim()),
          sheet: !!sheet,
          bottom: sheet ? Math.round(innerHeight - sheet.getBoundingClientRect().bottom) : null,
          cur: !!document.querySelector('.rrow.cur [data-repo-edit="momy"]'),
          inert: document.querySelector(".layout").inert,
          input: document.activeElement?.tagName === "INPUT",
          // マージを許すブランチ（#1089）: グループの段の下、owner/repo と保存先の上。等幅の字の textarea で、空なら 1 行、つまみなし
          branches: (() => {
            const ta = box.querySelector("#repoBranches");
            if (!ta) return null;
            const field = ta.closest(".field");
            const cs = getComputedStyle(ta);
            return {
              label: field.querySelector("span").textContent.trim(),
              holder: ta.placeholder,
              rows: ta.rows,
              mono: /mono/i.test(cs.fontFamily),
              resize: cs.resize,
              before: field.previousElementSibling?.querySelector(".rchips") ? "group" : field.previousElementSibling?.className,
              after: field.nextElementSibling?.id ?? null,
              hint: field.querySelectorAll("p, small").length,
              clipped: ta.scrollHeight - ta.clientHeight,
            };
          })(),
        };
      }, root);
      const b = e.branches;
      if (!b) wrong.push("マージを許すブランチの欄がない");
      else {
        if (b.label !== "マージを許すブランチ" || b.holder !== "空ならすべてのブランチ" || b.hint) wrong.push(`マージを許すブランチの欄の文が違う: ${JSON.stringify(b)}`);
        if (b.rows !== 1 || !b.mono || b.resize !== "none" || b.clipped > 0) wrong.push(`マージを許すブランチの欄の形が違う: ${JSON.stringify(b)}`);
        if (b.before !== "group" || b.after !== "repoInfo") wrong.push(`マージを許すブランチの欄が、グループの下・owner/repo の上にない: ${JSON.stringify(b)}`);
      }
      if (e.input) wrong.push("編集を開いたら入力欄にフォーカスした（キーボードが出る）");
      if (e.heading || !e.first) wrong.push("編集に見出しがあるか、絵文字・表示名の欄から始まらない");
      if (e.info.join() !== "GitHub のリポジトリ:cognitom/momy:true:true,保存先:~/projects/momy:true:true" || e.line !== "solid") wrong.push(`owner/repo と保存先の行が違う: ${e.info.join()} ${e.line}`);
      if (e.align !== "flex-start" || e.iconGap.some((d) => d > 1)) wrong.push(`アイコンが値の 1 行目の横にない: ${e.align} ${e.iconGap.join()}`);
      if (!size.wide && e.label !== "momy を編集") wrong.push(`編集のシートの名前が違う: ${e.label}`);
      if (e.holder !== "momy（空なら保存先の名前）") wrong.push(`表示名の placeholder が違う: ${e.holder}`);
      if (e.chips.join() !== "既定*,dotfiles,library") wrong.push(`グループの選択肢が違う: ${e.chips.join()}`);
      if (e.buttons.join() !== (size.wide ? "元に戻す,保存" : "キャンセル,保存")) wrong.push(`ボタンが違う: ${e.buttons.join()}`);
      if (size.wide && (e.sheet || !e.cur || e.inert)) wrong.push(`広い幅で、右の欄に開いていないか、行に印がない: ${JSON.stringify(e)}`);
      if (!size.wide && (!e.sheet || e.bottom !== 0 || !e.inert)) wrong.push(`狭い幅で、下からのシートに開いていない: ${JSON.stringify(e)}`);
      await page.fill("#repoEmoji", "🌉");
    });
    await shoot("edit");
    await check("暗い画面", () => shootDark("edit"));
    // マージを許すブランチ（#1089。見本はキャンバスの「マージを許すブランチ」の Mb2）: 1 行に 1 つ書くと、書いた行の数だけ伸びる
    await check("マージを許すブランチ", async () => {
      const one = await page.$eval("#repoBranches", (ta) => ta.getBoundingClientRect().height);
      await page.fill("#repoBranches", "develop\nrelease/*");
      await page.waitForTimeout(100);
      const t = await page.$eval("#repoBranches", (ta) => ({ rows: ta.rows, height: ta.getBoundingClientRect().height, clipped: ta.scrollHeight - ta.clientHeight }));
      if (t.rows !== 2 || !(t.height > one) || t.clipped > 0) wrong.push(`2 行を書いても伸びない: ${JSON.stringify({ one, ...t })}`);
      const bad = await overflow(page);
      if (bad.length) wrong.push(`横スクロール: ${bad.join(", ")}`);
    });
    await shoot("edit-branches");
    await check("保存", async () => {
      await page.click('[data-repo-group="library"]');
      await page.click("#repoSave");
      await page.waitForFunction(() => window.__repoCalls.some((c) => c.tool === "edit_repo"));
      await page.waitForTimeout(200);
      const sent = (await calls("edit_repo")).at(-1);
      if (JSON.stringify(sent) !== JSON.stringify({ name: "momy", emoji: "🌉", display_name: "", group: "library", merge_branches: ["develop", "release/*"] })) wrong.push(`edit_repo に送ったものが違う: ${JSON.stringify(sent)}`);
      const s = await page.evaluate(() => ({
        sheet: !!document.getElementById("repoSheet"),
        row: document.querySelector('[data-repo-edit="momy"] .rem').textContent.trim() + (document.querySelector('[data-repo-edit="momy"] .rtag')?.textContent ?? ""),
        revert: document.getElementById("repoRevert")?.disabled ?? null,
        toast: document.querySelector("#toasts .toast")?.textContent ?? null,
      }));
      if (s.row !== "🌉library") wrong.push(`保存した値が一覧に出ない: ${s.row}`);
      if (s.toast !== "momy を保存しました") wrong.push(`保存の知らせが違う: ${s.toast}`);
      if (size.wide ? s.revert !== true : s.sheet) wrong.push(`保存した後の形が違う: ${JSON.stringify(s)}`);
      if (!size.wide) {
        // シートは「キャンセル」と後ろの暗い所と Esc で閉じる
        await page.click('[data-repo-edit="momy"]');
        await page.waitForSelector("#repoSheet");
        await page.keyboard.press("Escape");
        await page.waitForSelector("#repoSheet", { state: "detached" });
      }
    });

    // メンバー（#1073。見本はキャンバスの「リポジトリと担当」の Rm1・Rm4）: 編集の「保存」の下に、幅いっぱいの線で区切って「メンバー」と「＋」。
    // 行はメインが先、担当が後で、状態の点・名前・最終活動・「⋯」。「⋯」で人格の操作だけのメニュー、「＋」で担当を増やすシート。行を押しても人格の画面に移らない
    await check("メンバー", async () => {
      // 見本と同じく、保存の通知が消えてから撮る
      await page.waitForFunction(() => !document.querySelector("#toasts .toast"), null, { timeout: 8000 });
      await page.click('[data-repo-edit="den"]');
      const root = size.wide ? "#repoPane" : "#repoSheet";
      await page.waitForSelector(`${root} #repoMembers .rmrow`);
      await page.waitForTimeout(300);
      const m = await page.evaluate((root) => {
        const box = document.querySelector(root);
        const sec = box.querySelector("#repoMembers");
        const s = sec.getBoundingClientRect(), b = box.getBoundingClientRect();
        const save = box.querySelector("#repoSave").getBoundingClientRect();
        // 大きな画面の倍率（画面の座標と CSS の px の比）
        const z = b.width / box.offsetWidth;
        return {
          after: sec.previousElementSibling?.id ?? null,
          line: getComputedStyle(sec).borderTopStyle,
          // 線は編集のペイン（シート）の左右の縁まで（ペインの左の縁の線と、縦のスクロールバーは除く）
          full: [Math.round(s.left - b.left - box.clientLeft * z), Math.round(b.right - s.right - (box.offsetWidth - box.clientLeft - box.clientWidth) * z)],
          below: s.top >= save.bottom,
          title: sec.querySelector("h2").textContent.trim(),
          add: sec.querySelector("#repoMemberAdd")?.getAttribute("aria-label") ?? null,
          rows: [...sec.querySelectorAll(".rmrow")].map((li) => `${li.querySelector(".dot").className.replace("dot ", "")}:${li.querySelector(".rmname").textContent.replace(/（[^）]*）$/, "")}:${li.querySelector(".rmtime").textContent}:${!!li.querySelector(".rmmore svg")}`),
          links: sec.querySelectorAll("a, [data-go]").length,
        };
      }, root);
      if (m.after !== "repoEditForm" || !m.below) wrong.push(`メンバーが編集の下にない: ${JSON.stringify(m)}`);
      if (m.line !== "solid" || m.full.some((d) => Math.abs(d) > 1)) wrong.push(`メンバーの上の線が幅いっぱいでない: ${m.line} ${m.full.join()}`);
      if (m.title !== "メンバー" || m.add !== "担当を増やす") wrong.push(`メンバーの見出しか「＋」が違う: ${m.title} ${m.add}`);
      const want = ["online:メイン:3分前:true", "online:調査担当:20分前:true", "offline:デザイン:3時間前:true", "offline:レビュー:13時間前:true"];
      if (m.rows.join() !== want.join()) wrong.push(`メンバーの行が違う: ${m.rows.join()}`);
      if (m.links) wrong.push("メンバーの行に人格の画面へのリンクがある");
      const bad = await overflow(page);
      if (bad.length) wrong.push(`横スクロール: ${bad.join(", ")}`);
    });
    await shoot("members");
    await check("メンバーの暗い画面", () => shootDark("members"));
    /** 行の「⋯」を押して、メニューの項目を返す。 */
    const memberMenu = async (id) => {
      await page.click(`[id="member-${id}"]`);
      await page.waitForSelector("#memberMenu");
      return page.$$eval("#memberMenu [role=menuitem]", (els) => els.map((el) => el.textContent.trim()).join());
    };
    await check("メンバーのメニュー", async () => {
      const main = await memberMenu("den");
      if (main !== "ひと眠り,オフにする") wrong.push(`メインの「⋯」のメニューが違う: ${main}`);
      // ほかの行の「⋯」を押すと、そちらを開き直す
      const off = await memberMenu("den--デザイン");
      if (off !== "オンにする,おいとま") wrong.push(`オフラインの担当の「⋯」のメニューが違う: ${off}`);
      const v = await page.evaluate(() => ({
        menus: document.querySelectorAll("#memberMenu").length,
        expanded: document.getElementById("member-den--デザイン").getAttribute("aria-expanded"),
        // メニューは「⋯」の真上に開き、ペイン（シート）の中に収まる
        up: document.getElementById("memberMenu").getBoundingClientRect().bottom <= document.getElementById("member-den--デザイン").getBoundingClientRect().top,
      }));
      if (v.menus !== 1 || v.expanded !== "true" || !v.up) wrong.push(`「⋯」のメニューの開き方が違う: ${JSON.stringify(v)}`);
    });
    await shoot("members-menu");
    await check("メンバーの操作", async () => {
      // 「オンにする」は turn_on を呼び、メニューを閉じて「⋯」にフォーカスを戻す。人格の画面には移らない
      const before = await page.evaluate(() => window.__calls.length);
      await page.click('#memberMenu [data-act="turn_on"]');
      await page.waitForFunction((n) => window.__calls.slice(n).some((c) => c.tool === "turn_on"), before);
      const sent = await page.evaluate((n) => window.__calls.slice(n).filter((c) => c.tool === "turn_on").map((c) => c.input), before);
      if (JSON.stringify(sent) !== JSON.stringify([{ id: "den--デザイン" }])) wrong.push(`「オンにする」で送ったものが違う: ${JSON.stringify(sent)}`);
      const a = await page.evaluate(() => ({ menu: !!document.getElementById("memberMenu"), focused: document.activeElement?.id, repos: !!document.getElementById("repos") }));
      if (a.menu || a.focused !== "member-den--デザイン" || !a.repos) wrong.push(`「オンにする」の後の形が違う: ${JSON.stringify(a)}`);
      await page.waitForFunction(() => !document.querySelector("#toasts .toast"), null, { timeout: 8000 });
      // 「おいとま」は確認を重ねて出し、Esc で確認だけを閉じて「⋯」にフォーカスを戻す（retire は呼ばない）
      await memberMenu("den--レビュー");
      await page.click("#memberMenu [data-retire-ask]");
      await page.waitForSelector("#retireSheet");
      const title = await page.textContent("#retireTitle");
      if (title !== "den/レビュー をおいとましますか") wrong.push(`おいとまの確認の見出しが違う: ${title}`);
      await page.keyboard.press("Escape");
      await page.waitForSelector("#retireSheet", { state: "detached" });
      const r = await page.evaluate(() => ({ focused: document.activeElement?.id, edit: !!document.querySelector("#repoEditForm"), retire: window.__calls.some((c) => c.tool === "retire") }));
      if (r.focused !== "member-den--レビュー" || !r.edit || r.retire) wrong.push(`おいとまの確認を閉じた後の形が違う: ${JSON.stringify(r)}`);
      // 「＋」は den のメインに担当を増やすシートを重ねて開き、Esc でそのシートだけを閉じて「＋」にフォーカスを戻す
      await page.click("#repoMemberAdd");
      await page.waitForSelector("#splitSheet #splitForm");
      const s = await page.evaluate(() => ({ title: document.getElementById("sheetTitle").textContent, focused: document.activeElement?.id }));
      if (s.title !== "den に担当を増やす" || s.focused !== "splitName") wrong.push(`「＋」で開いたシートが違う: ${JSON.stringify(s)}`);
      await page.keyboard.press("Escape");
      await page.waitForSelector("#splitSheet", { state: "detached" });
      const c = await page.evaluate(() => ({ focused: document.activeElement?.id, edit: !!document.querySelector("#repoEditForm") }));
      if (c.focused !== "repoMemberAdd" || !c.edit) wrong.push(`担当を増やすシートを閉じた後の形が違う: ${JSON.stringify(c)}`);
      if (!size.wide) {
        await page.keyboard.press("Escape");
        await page.waitForSelector("#repoSheet", { state: "detached" });
      }
    });
    // 「＋」から開いたシートは、戻るでリポジトリの画面が閉じたら一緒に閉じる（#1076-a）。同じメインのシートなら、書きかけの名前は残す（#1076-c）
    await check("メンバーの「＋」と戻る", async () => {
      if (!size.wide) await page.click('[data-repo-edit="den"]');
      await page.click("#repoMemberAdd");
      await page.waitForSelector("#splitSheet #splitForm");
      await page.fill("#splitName", "テスト担当");
      await page.goBack();
      await page.waitForSelector("#repos", { state: "detached", timeout: 3000 });
      await page.waitForTimeout(200);
      const g = await page.evaluate(() => ({ sheet: !!document.getElementById("splitSheet"), inert: document.querySelector(".layout").inert }));
      if (g.sheet || g.inert) wrong.push(`戻るでリポジトリの画面を閉じても、担当を増やすシートが残る: ${JSON.stringify(g)}`);
      // 人格の画面（den のメイン）から開くシートは同じメインなので、書きかけが残る
      await page.click("#personaPick");
      await page.click("#pact-split");
      await page.waitForSelector("#splitSheet #splitForm");
      const name = await page.inputValue("#splitName");
      if (name !== "テスト担当") wrong.push(`同じメインのシートで書きかけが消えた: ${name}`);
      await page.fill("#splitName", "");
      await page.keyboard.press("Escape");
      await page.waitForSelector("#splitSheet", { state: "detached" });
      // 画面を開き直す（後の場面のため）
      if (!(await page.evaluate(() => document.documentElement.classList.contains("den-dock")))) {
        await page.click("#drawerBtn");
        await page.waitForSelector(".drawer.open");
        await page.waitForTimeout(300);
      }
      await page.click("#acctbtn");
      await page.click("#openRepos");
      await page.waitForSelector("#repoList .rrow");
      await page.waitForTimeout(250);
    });

    // 追加: 保存先はリポジトリ名から ~/projects/<名前> を先に入れる。狭い幅は下からのシート、広い幅は真ん中のダイアログ
    await check("追加", async () => {
      await page.waitForFunction(() => !document.querySelector("#toasts .toast"), null, { timeout: 8000 });
      await page.click("#repoAddOpen");
      await page.waitForSelector("#repoSheet #repoAddForm");
      await page.waitForTimeout(300);
      const focused = await page.evaluate(() => document.activeElement?.id);
      await page.fill("#repoAddRepo", "cognitom/hissue");
      const a = await page.evaluate(() => {
        const s = document.getElementById("repoSheet");
        const r = s.getBoundingClientRect();
        return {
          dir: document.getElementById("repoAddDir").value,
          dlg: s.classList.contains("rdlg"),
          cx: Math.round(r.left + r.width / 2 - innerWidth / 2),
          cy: Math.round(r.top + r.height / 2 - innerHeight / 2),
          bottom: Math.round(innerHeight - r.bottom),
          title: s.querySelector("h2").textContent,
          note: s.querySelector(".rnote").textContent.trim(),
          buttons: [...s.querySelectorAll(".rbtns .btn")].map((b) => b.textContent.trim()).join(),
        };
      });
      if (a.buttons !== "キャンセル,追加") wrong.push(`追加のボタンが違う: ${a.buttons}`);
      if (a.dir !== "~/projects/hissue") wrong.push(`保存先を先に入れていない: ${a.dir}`);
      if (a.title !== "リポジトリを追加" || a.note !== "なければクローンします") wrong.push(`追加の字が違う: ${a.title} ${a.note}`);
      if (size.wide && (!a.dlg || Math.abs(a.cx) > 1 || Math.abs(a.cy) > 1)) wrong.push(`広い幅で、真ん中のダイアログでない: ${JSON.stringify(a)}`);
      if (!size.wide && (a.dlg || a.bottom !== 0)) wrong.push(`狭い幅で、下からのシートでない: ${JSON.stringify(a)}`);
      // 開いた途端にキーボードを出さないよう、フォーカスは入力フィールドでなくシート（ダイアログ）に置く
      if (focused !== "repoSheet") wrong.push(`開いたときのフォーカスがシートにない: ${focused}`);
      // SSH の形や /tree/… の付いた URL も owner/repo に直して、保存先を入れる
      for (const [typed, dir] of [["git@github.com:cognitom/hissue.git", "~/projects/hissue"], ["https://github.com/cognitom/hissue/tree/main/src", "~/projects/hissue"]]) {
        await page.fill("#repoAddRepo", typed);
        const got = await page.inputValue("#repoAddDir");
        if (got !== dir) wrong.push(`${typed} から保存先を入れていない: ${got}`);
      }
      await page.fill("#repoAddRepo", "cognitom/hissue");
      await page.evaluate(() => document.activeElement.blur());
    });
    await shoot("add");
    await check("クローンしている間", async () => {
      await page.evaluate(() => { window.__repoHold.add_repo = true; });
      await page.click("#repoAddSubmit");
      await page.waitForSelector("#repoSheet .rbusy");
      const b = await page.evaluate(() => ({
        busy: document.querySelector("#repoSheet .rbusy").textContent.trim(),
        spin: !!document.querySelector("#repoSheet .rbusy .zspin"),
        submit: document.getElementById("repoAddSubmit").textContent.trim(),
        disabled: document.getElementById("repoAddSubmit").disabled,
        cancel: !!document.querySelector("#repoSheet [data-repo-close]"),
      }));
      if (b.busy !== "クローンしています（10 分まで待ちます）" || !b.spin) wrong.push(`クローンしている間の印が違う: ${b.busy}`);
      if (b.submit !== "追加しています…" || !b.disabled || b.cancel) wrong.push(`クローンしている間のボタンが違う: ${JSON.stringify(b)}`);
    });
    await shoot("add-cloning");
    await check("追加の後", async () => {
      await page.evaluate(() => window.__repoRelease("add_repo"));
      await page.waitForSelector("#repoSheet", { state: "detached" });
      await page.waitForSelector('[data-repo-edit="hissue"]');
      const sent = (await calls("add_repo")).at(-1);
      if (JSON.stringify(sent) !== JSON.stringify({ repo: "cognitom/hissue", dir: "~/projects/hissue" })) wrong.push(`add_repo に送ったものが違う: ${JSON.stringify(sent)}`);
      const focused = await page.evaluate(() => document.activeElement?.id);
      if (focused !== "repoAddOpen") wrong.push(`閉じたら「追加」にフォーカスが戻らない: ${focused}`);
    });

    // スキャン: 探す場所（既定は ~/）で「探す」。追加できるものは最初からチェック、重なったものと origin がないものは押せない形で薄く、理由を添える
    await check("スキャン", async () => {
      await page.waitForFunction(() => !document.querySelector("#toasts .toast"), null, { timeout: 8000 });
      await page.click("#repoScanOpen");
      await page.waitForSelector("#repoScanForm");
      if ((await page.inputValue("#repoScanDir")) !== "~/") wrong.push("探す場所の既定が ~/ でない");
      if ((await page.textContent("#repoScanAdd")).trim() !== "追加（0）") wrong.push("探す前の「追加」が 0 件でない");
      await page.click("#repoScanGo");
      await page.waitForSelector("#repoScanList");
      await page.waitForTimeout(200);
      const s = await page.evaluate(() => ({
        count: document.querySelector("#repoSheet .rcount").textContent.trim(),
        items: [...document.querySelectorAll("#repoScanList .rsi")].map((li) => {
          const box = li.querySelector("input");
          return `${li.querySelector(".rnm").textContent}:${box.checked ? "x" : "-"}${box.disabled ? "!" : ""}:${li.querySelector(".rwhy")?.textContent ?? ""}`;
        }),
        add: document.getElementById("repoScanAdd").textContent.trim(),
        cancel: document.querySelector("#repoSheet [data-repo-close]")?.textContent.trim() ?? null,
      }));
      if (s.cancel !== "キャンセル") wrong.push(`スキャンの閉じるボタンが違う: ${s.cancel}`);
      const want = [
        "toy-pochi:x:", "sandbox:x:", "old-blog:x:",
        "den:-!:保存先の名前「den」が cognitom/den と重なります",
        "scratch:-!:origin がありません",
      ];
      if (s.count !== "見つかった（5）") wrong.push(`見つかった数が違う: ${s.count}`);
      if (s.items.join("|") !== want.join("|")) wrong.push(`見つかったものの形が違う: ${s.items.join("|")}`);
      if (s.add !== "追加（3）") wrong.push(`「追加」の数が違う: ${s.add}`);
      const bad = await overflow(page);
      if (bad.length) wrong.push(`横スクロール: ${bad.join(", ")}`);
    });
    await shoot("scan");
    // 「追加（n）」の間は、スキャンを開いたままにする（「キャンセル」を出さず、外を押す・Esc で閉じない形）。
    // 戻るでは画面ごと閉じ、追加は裏で続ける。次にスキャンを開くと結果を出し、「閉じる」で結果を片付ける
    /** 人格の画面から、設定のメニューの「リポジトリ」でリポジトリの画面を開く。 */
    const openRepos = async () => {
      if (!(await page.evaluate(() => document.documentElement.classList.contains("den-dock")))) {
        await page.click("#drawerBtn");
        await page.waitForSelector(".drawer.open");
        await page.waitForTimeout(300);
      }
      await page.click("#acctbtn");
      await page.click("#openRepos");
      await page.waitForSelector("#repoList .rrow");
    };
    const openScan = async () => {
      await page.click("#repoScanOpen");
      await page.waitForSelector("#repoScanForm");
      await page.waitForTimeout(300);
    };
    const scanNow = () => page.evaluate(() => ({
      ok: document.querySelector("#repoScanDone .rok")?.textContent.trim() ?? null,
      fails: [...document.querySelectorAll("#repoScanDone .rfails li")].map((li) => li.textContent.trim()),
      close: document.getElementById("repoScanClose")?.textContent.trim() ?? null,
      focused: document.activeElement?.id,
      left: [...document.querySelectorAll("#repoScanList .rsi")].filter((li) => !li.classList.contains("off")).map((li) => `${li.querySelector(".rnm").textContent}:${li.querySelector("input").checked ? "x" : "-"}`),
    }));
    await page.evaluate(() => { window.__repoFail = { "~/archive/old-blog": "保存先に書けません" }; });
    try {
      await check("スキャンから追加している間", async () => {
        await page.click('[data-scan-pick="~/projects/sandbox"]');
        if ((await page.textContent("#repoScanAdd")).trim() !== "追加（2）") wrong.push("チェックを外しても数が減らない");
        await page.evaluate(() => { window.__repoHold.add_repo = true; });
        await page.click("#repoScanAdd");
        await page.waitForFunction(() => document.getElementById("repoScanAdd")?.textContent.trim() === "追加しています…");
        const b = await page.evaluate(() => ({
          cancel: !!document.querySelector("#repoSheet [data-repo-close]"),
          disabled: document.getElementById("repoScanAdd").disabled,
        }));
        if (b.cancel || !b.disabled) wrong.push(`追加している間に「キャンセル」が押せる: ${JSON.stringify(b)}`);
        // 後ろの暗い所（シートの上の端）と Esc では閉じない
        await page.mouse.click(Math.round(width / 2), 4);
        await page.keyboard.press("Escape");
        await page.waitForTimeout(300);
        if (!(await page.$("#repoScanForm"))) wrong.push("追加している間に、外を押すか Esc で閉じた");
      });
      await shoot("scan-adding");
      await check("戻るで閉じても追加を続ける", async () => {
        await page.goBack();
        await page.waitForSelector("#repos", { state: "detached", timeout: 3000 });
        await page.evaluate(() => window.__repoRelease("add_repo"));
        // 終わったら、スキャンを開いていないので通知を出す（追加のフィールドと同じ）
        const toast = await page.waitForSelector("#toasts .toast", { timeout: 5000 }).then((el) => el.textContent()).catch(() => null);
        if (toast !== "スキャンから 1 件追加しました、1 件追加できませんでした") wrong.push(`離れた後の知らせが違う: ${toast}`);
        const sent = (await calls("add_repo")).slice(-2);
        if (JSON.stringify(sent) !== JSON.stringify([{ repo: "cognitom/toy-pochi", dir: "~/projects/toy-pochi" }, { repo: "cognitom/old-blog", dir: "~/archive/old-blog" }])) wrong.push(`選んだものを追加していない: ${JSON.stringify(sent)}`);
        await page.waitForFunction(() => !document.querySelector("#toasts .toast"), null, { timeout: 8000 });
      });
      await check("スキャンから追加した後", async () => {
        await openRepos();
        await page.waitForSelector('[data-repo-edit="toy-pochi"]');
        await openScan();
        await page.waitForSelector("#repoScanDone");
        const d = await scanNow();
        if (d.ok !== "1 件追加しました: toy-pochi") wrong.push(`追加できたものが出ない: ${d.ok}`);
        if (d.fails.join() !== "old-blog: 保存先に書けません") wrong.push(`追加できなかったものが出ない: ${d.fails.join()}`);
        if (d.close !== "閉じる") wrong.push(`終わった後に「閉じる」がない: ${d.close}`);
        if (d.focused === "repoScanClose") wrong.push("終わった後に「閉じる」へフォーカスを移した");
        if (d.left.join() !== "sandbox:-,old-blog:x") wrong.push(`候補の残り方が違う: ${d.left.join()}`);
        const bad = await overflow(page);
        if (bad.length) wrong.push(`横スクロール: ${bad.join(", ")}`);
      });
      await shoot("scan-done");
    } finally {
      await page.evaluate(() => { window.__repoFail = {}; });
    }
    await check("スキャンを閉じる", async () => {
      await page.click("#repoScanClose");
      await page.waitForSelector("#repoSheet", { state: "detached" });
      if (!(await page.$("#repos"))) wrong.push("「閉じる」でリポジトリの画面まで閉じた");
      // 「閉じる」で結果を片付け、候補（チェックを外したもの、追加できなかったもの）は残す
      await openScan();
      const d = await scanNow();
      if (d.ok !== null || d.fails.length || d.close !== "キャンセル") wrong.push(`「閉じる」の後も結果が残る: ${JSON.stringify(d)}`);
      if (d.left.join() !== "sandbox:-,old-blog:x") wrong.push(`「閉じる」の後の候補が違う: ${d.left.join()}`);
      await page.click("#repoScanClose");
      await page.waitForSelector("#repoSheet", { state: "detached" });
    });

    // クローン: 手元にない行の「クローン」。している間は回るアイコン、終わったら行を戻す
    await check("クローン", async () => {
      await page.evaluate(() => { window.__repoHold.clone_repo = true; });
      await page.click('[data-repo-clone="running"]');
      await page.waitForSelector('[data-repo-clone="running"][aria-busy="true"] .zspin');
      await page.evaluate(() => window.__repoRelease("clone_repo"));
      await page.waitForSelector('[data-repo-clone="running"]', { state: "detached" });
      if (await page.evaluate(() => document.querySelector('[data-repo-edit="running"]').closest(".rrow").classList.contains("gone"))) wrong.push("クローンした後も行が薄い");
      if (JSON.stringify(await calls("clone_repo")) !== JSON.stringify([{ name: "running" }])) wrong.push("clone_repo に短縮名を送っていない");
    });

    // 閉じる: 「‹」で人格の画面に戻る。戻る（履歴）でも閉じる
    await check("閉じる", async () => {
      await page.click("#reposBack");
      await page.waitForSelector("#bhead .bpn");
      if (await page.$("#repos")) wrong.push("「‹」で閉じない");
      await page.waitForTimeout(300);
      if (!(await page.evaluate(() => document.documentElement.classList.contains("den-dock")))) {
        await page.click("#drawerBtn");
        await page.waitForSelector(".drawer.open");
        await page.waitForTimeout(300);
      }
      await page.click("#acctbtn");
      await page.click("#openRepos");
      await page.waitForSelector("#repos");
      await page.goBack();
      await page.waitForSelector("#repos", { state: "detached", timeout: 3000 });
      if (await page.evaluate(() => document.getElementById("drawer").classList.contains("open"))) wrong.push("戻るで閉じたらドロワーが開いた");
    });

    // 開いたまま、ドロワー（並べられない幅は重ねて出す）の設定のメニューの「リポジトリ」を押すと、メニューもドロワーも閉じる。
    // 重ねたドロワーで今の人格の行を押すと、ドロワーも画面も閉じ、後から来る戻るで画面が開き直らない
    await check("開いたまま", async () => {
      const docked = await page.evaluate(() => document.documentElement.classList.contains("den-dock"));
      // バーに「☰」がない画面から、ドロワーを開く（並べた幅は並べたまま）
      const openDrawer = async () => {
        if (docked) return;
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
      if (!docked) {
        await page.click("#drawerBtn");
        await page.waitForSelector(".drawer.open");
        await page.waitForTimeout(300);
      }
      await page.click("#acctbtn");
      await page.click("#openRepos");
      await page.waitForSelector("#repos");
      await openDrawer();
      await page.click("#acctbtn");
      await page.click("#openRepos");
      await page.waitForTimeout(400);
      const m = await page.evaluate(() => ({ menu: !document.getElementById("acctmenu").hidden, drawer: document.getElementById("drawer").classList.contains("open"), repos: !!document.getElementById("repos") }));
      if (m.menu || m.drawer || !m.repos) wrong.push(`開いたまま「リポジトリ」を押しても、メニューかドロワーが閉じない: ${JSON.stringify(m)}`);
      await openDrawer();
      await page.click('#dlist .row[aria-current="true"]');
      await page.waitForTimeout(600);
      const c = await page.evaluate(() => ({ repos: !!document.getElementById("repos"), drawer: document.getElementById("drawer").classList.contains("open"), layer: history.state?.den?.layer ?? null }));
      if (c.repos || c.drawer || c.layer) wrong.push(`今の人格の行を押しても、画面かドロワーが閉じたままにならない: ${JSON.stringify(c)}`);
    });

    const good = errors.length === 0 && wrong.length === 0;
    if (!good) ok = false;
    console.log(`${good ? "ok  " : "FAIL"} repos ${width}px${wrong.length ? ` ${wrong.join("; ")}` : ""}${errors.length ? ` エラー: ${errors.join("; ")}` : ""}`);
    await context.close();
  }
  return ok;
}
