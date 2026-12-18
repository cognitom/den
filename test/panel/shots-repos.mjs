// 「リポジトリ」の画面（レールの「リポジトリ」。panel/view-repos.js。#1204）を撮って確かめる。shots.mjs から呼ぶ。
// カードの一覧・スイッチ・設定・追加（クローンしている間も）・スキャンの結果・クローンを、幅 360px（スマホ）、444px（折りたたみ端末を閉じた形）、
// 883px（Fold を開いた。カードは 2 列）、1440px（大きな画面。左のリポジトリの一覧を固定した初めの形で、カードは 3 列）で撮る。設定・追加・スキャンは、1 列の幅では下からのシート、ほかは真ん中のダイアログ。
// 画像は repos-<幅>-<場面>.png。883px と 1440px の list と edit は暗い画面でも撮る（repos-<幅>-edit-dark.png）。
// den のコンソールのツール（list_repos・list_activity・add_repo・preview_scan・edit_repo・clone_repo）は、ページの中の代用品の den（fake-den.mjs）の前に、ここの代用品が答える。

/** 代用品の den の repos.json と、人格ごとの直近の記録と対応中（activity。ago は何分前）。人格は scenes.mjs の reposScene。 */
export const SEED = {
  repos: [
    { name: "den", repo: "cognitom/den", path: "~/projects/den", emoji: "🦊", display_name: "", group: null, present: true },
    { name: "dotfiles", repo: "cognitom/dotfiles", path: "~/projects/dotfiles", emoji: "🔧", display_name: "", group: "dotfiles", present: true },
    { name: "api", repo: "cognitom/api", path: "~/projects/api", emoji: "🔌", display_name: "", group: null, present: true },
    { name: "recipes", repo: "example/recipes", path: "~/projects/recipes", emoji: "🍳", display_name: "レシピ集", group: null, present: true },
    { name: "running", repo: "example/running", path: "~/projects/running", emoji: "🏃", display_name: "ランニング記録", group: null, present: false },
    // 追加したばかり（絵文字・表示名が空）。表示は 💻 と保存先の名前
    { name: "momy", repo: "cognitom/momy", path: "~/projects/momy", emoji: "", display_name: "", group: null, present: true },
    { name: "library", repo: "example-lib/library", path: "~/projects/library", emoji: "📚", display_name: "", group: "library", present: true },
    { name: "shop", repo: "example/shop", path: "~/projects/shop", emoji: "🛒", display_name: "", group: null, present: true },
    { name: "blog", repo: "example/blog", path: "~/projects/blog", emoji: "📝", display_name: "", group: null, present: true },
    { name: "web", repo: "example/web", path: "~/projects/web", emoji: "🌐", display_name: "", group: null, present: true },
    { name: "notes", repo: "example/notes", path: "~/projects/notes", emoji: "📓", display_name: "", group: null, present: true },
    { name: "infra", repo: "example/infra", path: "~/projects/infra", emoji: "🧱", display_name: "", group: null, present: true },
    { name: "cli", repo: "example/cli", path: "~/projects/cli", emoji: "⌨️", display_name: "", group: null, present: true },
    { name: "docs", repo: "example/docs", path: "~/projects/docs", emoji: "📖", display_name: "", group: null, present: true },
  ],
  groups: [null, "dotfiles", "library"],
  activity: {
    den: { ago: 3, text: "PR #58 を作成", working: [57] },
    "den--調査担当": { ago: 20, text: "「lit-html repeat directive」を検索", working: [61, 64] },
    "den--デザイン": { ago: 200, text: "panel/panel.css を編集した" },
    "den--レビュー": { ago: 800, text: "PR #52 の指摘を 3 件記録した" },
    api: { ago: 12, text: "fix/12 に push", working: [12] },
    "api--移行": { ago: 40, text: "分類器でブロック（レビューなしのマージ）" },
    "library--検索": { ago: 300, text: "search/index.ts を編集した" },
    "library--画像と音声の取り込みとキャッシュの見直し": { ago: 1, text: "サブエージェントが返した: 画像の取り込みで、同じファイルを 2 回読んでいる所が 3 つあります。重いのはサムネイルです。", working: [103, 104, 105, 106] },
    shop: { ago: 30, text: "issue #97 を作成" },
    "shop--決済": { ago: 500, text: "fix/90 に push" },
    "shop--在庫": { ago: 600, text: "在庫の数を読み直した" },
    "shop--レビュー": { ago: 700, text: "PR #96 をマージ" },
    dotfiles: { ago: 900, text: "main に push" },
    recipes: { ago: 2000, text: "PR #8 をマージ" },
    blog: { ago: 3000, text: "PR #31 を作成" },
    "blog--校正": { ago: 3100, text: "issue #30 を読んだ" },
    web: { ago: 4000, text: "PR #14 をマージ" },
    "web--画面": { ago: 4100, text: "fix/13 に push" },
    "web--計測": { ago: 4200, text: "「web vitals 2026」を検索" },
    notes: { ago: 5000, text: "main に push" },
    infra: { ago: 6000, text: "docker compose を実行" },
    "infra--監視": { ago: 6100, text: "alert/rules.yml を編集した" },
    cli: { ago: 7000, text: "v1.4.0 を公開（publish）" },
    "cli--配布": { ago: 7100, text: "タグを push" },
    docs: { ago: 8000, text: "PR #5 をマージ" },
  },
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
 * ブラウザの中で動く、コンソールのツールの代用品。fake-den.mjs の __installDen を包み、リポジトリのツールと、turn_on・turn_off による状態の変化だけをここで答える（ほかは場面の代用品へ）。
 * window.__repoHold[ツール] を立てている間はそのツールのレスポンスを止め、window.__repoRelease(ツール) で返す。呼んだものは window.__repoCalls に残す。
 * window.__repoRefuse[ツール] に { code, message } を置くと、そのツールを断る。
 */
export function fakeRepos(seed) {
  const repos = structuredClone(seed.repos);
  const TOOLS = ["list_repos", "list_activity", "add_repo", "preview_scan", "edit_repo", "clone_repo"];
  const opened = Date.now();
  const activity = Object.entries(seed.activity ?? {}).map(([id, a], i) => ({ id, working: (a.working ?? []).map((number) => ({ number, kind: "issue" })), last: { seq: i + 1, at: opened - a.ago * 60_000, text: a.text } }));
  window.__repoCalls = [];
  window.__repoHold = {};
  window.__repoRefuse = {};
  const held = {};
  // 止めたレスポンスを返し、その後の呼び出しは止めない
  window.__repoRelease = (tool) => {
    window.__repoHold[tool] = false;
    const go = held[tool];
    delete held[tool];
    if (go) go();
  };
  // 人格が repos.json の項目を変えたことにする（コンソールの一覧には届かない）
  window.__repoPut = (name, fields) => Object.assign(repos.find((x) => x.name === name), fields);
  const hold = async (tool) => {
    if (window.__repoHold[tool]) await new Promise((resolve) => { held[tool] = resolve; });
  };
  const base = (path) => path.replace(/\/+$/, "").split("/").pop();
  async function answer(tool, input) {
    if (tool === "list_repos") return { repos: structuredClone(repos), groups: [...seed.groups] };
    if (tool === "list_activity") return { personas: structuredClone(activity) };
    if (tool === "preview_scan") {
      await hold(tool);
      return structuredClone(seed.scan);
    }
    if (tool === "edit_repo") {
      const r = repos.find((x) => x.name === input.name);
      if (!r) throw { code: "tool_error", message: `リポジトリが見つかりません: ${input.name}` };
      for (const key of ["emoji", "display_name", "group", "merge_branches", "excluded_dirs"]) if (input[key] !== undefined) r[key] = input[key];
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
  // turn_on・turn_off で変わった人格の状態（id → state）
  const states = {};
  // ほかのコンソールかターミナルで、リポジトリとそのメインを足したことにする（変化は window.__poll で知らせる）
  const outside = [];
  window.__repoOutside = (name) => {
    repos.push({ name, repo: `example/${name}`, path: `~/projects/${name}`, emoji: "🎨", display_name: "", group: null, present: true });
    outside.push(name);
    window.__poll();
  };
  const install = window.__installDen;
  window.__installDen = (den) => install({
    ...den,
    read(tool, input) {
      const r = den.read(tool, input);
      if (tool !== "list_personas") return r;
      const base = r.personas.find((p) => p.id === "momy");
      const personas = [...r.personas, ...outside.map((name) => ({ ...base, id: name, repo: name, repo_full: `example/${name}`, display_name: name }))];
      return { ...r, personas: personas.map((p) => (states[p.id] ? { ...p, state: states[p.id] } : p)) };
    },
    async call(tool, input, signal) {
      if (tool === "turn_on" || tool === "turn_off") {
        window.__repoCalls.push({ tool, input });
        await hold(tool);
        if (window.__repoRefuse[tool]) throw window.__repoRefuse[tool];
        states[input.id] = tool === "turn_on" ? "online" : "offline";
      }
      if (!TOOLS.includes(tool)) return den.call(tool, input, signal);
      window.__repoCalls.push({ tool, input });
      return answer(tool, input);
    },
  });
}

/** 撮る幅。444 は折りたたみ端末の閉じた形。883 は Pixel 10 Fold を開いた大きさ（1 倍）。1440 は大きな画面（0.875 倍）。columns はカードの列の数。 */
const SIZES = [
  { width: 360, height: 800, options: { deviceScaleFactor: 2 }, wide: false, dock: false, columns: 1 },
  { width: 444, height: 858, options: { deviceScaleFactor: 2 }, wide: false, dock: false, columns: 1 },
  { width: 883, height: 727, options: { screen: { width: 883, height: 852 }, deviceScaleFactor: 2.438 }, wide: true, dock: true, columns: 2 },
  { width: 1440, height: 960, options: { screen: { width: 1440, height: 960 }, deviceScaleFactor: 2, hasTouch: false }, wide: true, dock: true, beside: true, columns: 3 },
];
/** 撮る幅の一覧（shots.mjs が幅ごとに分けて同時に撮る）。 */
export const REPO_WIDTHS = SIZES.map((s) => s.width);

/** 「ひと眠り（全員）」（#1074）を撮る幅。 */
const NAP_ALL_SIZES = SIZES.filter((s) => s.width === 444 || s.width === 1440);
export const NAP_ALL_WIDTHS = NAP_ALL_SIZES.map((s) => s.width);

/** レールの「リポジトリ」で、リポジトリの画面を開く。レールを並べない幅では、先に ☰ でドロワーを開く。 */
async function openReposView(page) {
  if (!(await page.evaluate(() => document.documentElement.classList.contains("den-dock")))) {
    await page.click("#drawerBtn");
    await page.waitForSelector(".drawer.open");
    await page.waitForTimeout(300);
  }
  await page.click("#nav-repos");
  await page.waitForSelector("#repoList .rpcard");
  await page.waitForTimeout(300);
}

/**
 * リポジトリの画面のヘッダーの「⋯」のメニューの「ひと眠り（全員）」（#1074）を撮って確かめる。画像は nap-all-<幅>-<場面>.png。
 * menu と confirm（狭い幅はシート、広い幅はダイアログ）。
 * scene はサポートのいる場面（scenes.mjs の supportScene）。width を渡せば、その幅だけを撮る。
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
    await page.waitForSelector("#drawer .nvitem", { state: "attached" });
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
    /** セッションのあるオンライン・接続中とオフラインの人格の数（den の ask_nap_all と同じ数え方）。 */
    const counts = scene.payloads.personas.filter((p) => p.session_id);
    const now = counts.filter((p) => p.state === "online" || p.state === "starting").length;
    const later = counts.filter((p) => p.state === "offline");

    await check("開く", () => openReposView(page));

    // ヘッダーの右端に「⋯」。押すとメニューの項目「ひと眠り（全員）」（アイコンなし）。1 列の幅では、その上に「スキャン」
    await check("メニュー", async () => {
      await page.click("#reposMore");
      await page.waitForSelector("#reposMenu:not([hidden])");
      const m = await page.evaluate(() => {
        const more = document.getElementById("reposMore").getBoundingClientRect();
        const head = document.getElementById("reposHead").getBoundingClientRect();
        const menu = document.getElementById("reposMenu").getBoundingClientRect();
        return {
          items: [...document.querySelectorAll("#reposMenu [role=menuitem]")].map((b) => `${b.textContent.trim()}:${!!b.querySelector("svg")}`),
          edge: Math.round(head.right - more.right),
          expanded: document.getElementById("reposMore").getAttribute("aria-expanded"),
          inside: menu.right <= innerWidth + 0.5 && menu.top >= more.bottom,
        };
      });
      if (m.items.join() !== `${size.wide ? "" : "スキャン:false,"}ひと眠り（全員）:false`) wrong.push(`メニューの項目が違う: ${m.items.join()}`);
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

    // 頼む: ask_nap_all を呼び、頼んだ数を知らせる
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
    });

    const good = errors.length === 0 && wrong.length === 0;
    if (!good) ok = false;
    console.log(`${good ? "ok  " : "FAIL"} nap-all ${width}px${wrong.length ? ` ${wrong.join("; ")}` : ""}${errors.length ? ` エラー: ${errors.join("; ")}` : ""}`);
    await context.close();
  }
  return ok;
}

/** 横にはみ出している要素（ページと、画面の中のスクロールする箱）。列を並べる幅のカードの並びは、横に送るので見ない。 */
const overflow = (page) => page.evaluate(() => {
  const els = [document.documentElement, ...document.querySelectorAll("#repoList:not(.cols), #repoSheet, .rptop, .rprow")];
  return els.filter((el) => el.scrollWidth - el.clientWidth > 0).map((el) => el.id || el.className || el.tagName);
});

/** カードの並び。短縮名と、CSS の px に直した位置と大きさ（スクロールの枠の左上から）。 */
const cardsOf = (page) => page.evaluate(() => {
  const list = document.getElementById("repoList");
  const box = list.getBoundingClientRect();
  const z = box.width / list.offsetWidth;
  const px = (v) => Math.round((v / z) * 10) / 10;
  return {
    width: list.clientWidth, height: list.clientHeight, scrollWidth: list.scrollWidth, scrollHeight: list.scrollHeight,
    cards: [...list.querySelectorAll(".rpcard")].map((el) => {
      const r = el.getBoundingClientRect();
      return { name: el.dataset.repoCard, x: px(r.left - box.left) + list.scrollLeft, y: px(r.top - box.top) + list.scrollTop, w: px(r.width), h: px(r.height) };
    }),
  };
});

/**
 * リポジトリの画面を撮って確かめる。scene は人格を出す場面（scenes.mjs の reposScene）、addStub は場面の代用品の den を入れる関数。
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
    await addStub(page, { scope: scene.scope, payloads: scene.payloads, storage: scene.storage, client: scene.client }, () => page.addInitScript(fakeRepos, SEED));
    await page.goto(pageOf(scene), { waitUntil: "load" });
    await page.waitForSelector("#drawer .nvitem", { state: "attached" });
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
    const toastGone = () => page.waitForFunction(() => !document.querySelector("#toasts .toast"), null, { timeout: 8000 });

    // レールの「リポジトリ」で開く。左のリポジトリの一覧は出さず、見出しにオンラインの人数と「追加」「スキャン」「⋯」（1 列の幅では「スキャン」は「⋯」の中）
    await check("開く", async () => {
      const docked = await page.evaluate(() => document.documentElement.classList.contains("den-dock"));
      if (docked !== size.dock) wrong.push(`ドロワーを${size.dock ? "並べていない" : "並べている"}`);
      await openReposView(page);
      await page.waitForSelector("#repoList .rptime");
      const v = await page.evaluate(() => {
        const color = (name) => window.__color(name);
        return {
          title: document.querySelector("#repos .rtitle")?.textContent,
          live: document.querySelector("#reposHead .hlive")?.textContent.trim(),
          dot: getComputedStyle(document.querySelector("#reposHead .hlive i")).backgroundColor === color("--ok"),
          drawerOpen: document.getElementById("drawer").classList.contains("open"),
          // レールだけを並べている幅で、その右に一覧を並べているか
          list: document.documentElement.matches(".den-dock:not(.den-thin)"),
          status: !!document.querySelector("#statusbar *"),
          left: document.getElementById("repos").getBoundingClientRect().left,
          drawerRight: document.getElementById("drawer").getBoundingClientRect().right,
          cur: document.querySelector('#drawer .nvitem[aria-current="page"]')?.id,
          tools: [...document.querySelectorAll("#reposHead > .rtool")].map((b) => b.getAttribute("aria-label") ?? b.textContent.trim()),
          url: location.pathname + location.search,
        };
      });
      if (v.title !== "リポジトリ" || v.live !== "オンライン 5" || !v.dot) wrong.push(`見出しが違う: ${v.title} ${v.live} ${v.dot}`);
      // 左のリポジトリの一覧は、並べられる幅（1440）では初めは固定していて、この画面でも並べたまま（#1292）
      if (v.drawerOpen || v.list !== !!size.beside) wrong.push(`リポジトリの画面で、左のリポジトリの一覧を${size.beside ? "並べていない" : "出している"}か、ドロワーを重ねている`);
      if (v.status) wrong.push("リポジトリの画面でフッターを出している");
      if (size.dock && Math.abs(v.left - v.drawerRight) > 1) wrong.push(`レールの右に開いていない: ${v.left} ${v.drawerRight}`);
      if (v.cur !== "nav-repos" || v.url !== "/r/den?view=repos") wrong.push(`レールかアドレスが違う: ${v.cur} ${v.url}`);
      if (v.tools.join() !== (size.wide ? "追加,スキャン" : "追加")) wrong.push(`上のボタンが違う: ${v.tools.join()}`);
    });

    // 並び: オンラインの人格がいるリポジトリが上（左の一覧と同じ順）、人格のいない（ローカルにない）ものは最後。列を下まで埋めてから次の列へ
    const ORDER = ["library", "den", "api", "shop", "dotfiles", "recipes", "blog", "web", "notes", "infra", "cli", "docs", "momy", "running"];
    let first = null;
    await check("カードの並び", async () => {
      const c = first = await cardsOf(page);
      const names = c.cards.map((x) => x.name);
      const on = ["den", "api", "library", "shop"];
      if ([...names.slice(0, 4)].sort().join() !== [...on].sort().join() || names.slice(4).join() !== ORDER.slice(4).join()) wrong.push(`カードの順が違う: ${names.join()}`);
      const xs = [...new Set(c.cards.map((x) => x.x))];
      const step = xs[1] - xs[0];
      // 画面の端とカードの間。1 列の幅（den-one）は 16px。列を並べる幅は、ほかの画面のカードと同じく上端をヘッダーの帯のすぐ下にし、右と下は 12px。
      // 左は 12px で、レールを並べているとき（den-dock。883 のレールだけの den-thin も、1440 の一覧を固定した形も）は、担当の画面の最初のカードと同じ 6px
      const root = await page.evaluate(() => {
        const cl = document.documentElement.classList;
        return { one: cl.contains("den-one"), dock: cl.contains("den-dock"), thin: cl.contains("den-thin") };
      });
      if (size.width === 883 && !(root.dock && root.thin)) wrong.push(`883 でレールだけを並べていない: ${JSON.stringify(root)}`);
      const edge = root.one ? { l: 16, t: 16, r: 16, b: 16 } : { l: root.dock ? 6 : 12, t: 0, r: 12, b: 12 };
      if (Math.abs(c.cards[0].x - edge.l) > 0.5 || Math.abs(c.cards[0].y - edge.t) > 0.5) wrong.push(`画面の端とカードの間が ${edge.l}px・${edge.t}px でない: ${JSON.stringify(c.cards[0])}`);
      const fit = Math.round((c.width - edge.l - edge.r + 12) / (c.cards[0].w + 12));
      if (fit !== size.columns) wrong.push(`列の数が違う: ${fit}`);
      if (size.columns > 1 && Math.abs(step - c.cards[0].w - 12) > 0.6) wrong.push(`列の間が 12px でない: ${step - c.cards[0].w}`);
      if (size.columns === 1 && (xs.length !== 1 || c.scrollWidth > c.width)) wrong.push(`1 列の幅で縦に送っていない: ${JSON.stringify(xs)}`);
      if (size.columns > 1) {
        if (c.scrollHeight > c.height) wrong.push(`列を並べる幅で縦にあふれる: ${c.scrollHeight} ${c.height}`);
        const right = Math.max(...c.cards.map((x) => x.x + x.w));
        if (c.scrollWidth > c.width && Math.abs(c.scrollWidth - right - edge.r) > 1.5) wrong.push(`横に送った右端に ${edge.r}px ない: ${c.scrollWidth - right}`);
      }
      for (let i = 1; i < c.cards.length; i++) {
        const a = c.cards[i - 1], b = c.cards[i];
        if (a.x === b.x ? Math.abs(b.y - a.y - a.h - 12) > 0.6 : b.x < a.x || Math.abs(b.y - edge.t) > 0.5 || a.y + a.h + 12 + b.h + edge.b <= c.height) wrong.push(`${a.name} の次の ${b.name} の場所が違う: ${JSON.stringify([a, b, c.height])}`);
      }
      const bad = await overflow(page);
      if (bad.length) wrong.push(`横スクロール: ${bad.join(", ")}`);
    });

    // カードの中: 上の段に絵文字・名前・歯車・owner/repo・保存先と、「イシュー」「担当」のリンク。下の段に 1 人 1 行
    await check("カード", async () => {
      const look = (repo) => page.evaluate((repo) => {
        const el = document.querySelector(`[data-repo-card="${repo}"]`);
        return {
          top: `${el.querySelector(".rem").textContent.trim()} ${el.querySelector("h2").textContent}`,
          meta: [...el.querySelectorAll(".rpmeta span")].map((x) => x.textContent).join(),
          links: [...el.querySelectorAll(".rplink")].map((a) => `${a.textContent.trim()}:${a.getAttribute("href")}:${!!a.querySelector("svg")}`).join(),
          rows: [...el.querySelectorAll(".rprow")].map((li) => {
            const name = li.querySelector(".rpn"), cs = getComputedStyle(name), sw = li.querySelector(".sswitch");
            return {
              // 名前の後ろの、読み上げだけの状態（「（オンライン）」）は除く
              text: [name.textContent.replace(/（[^）]*）$/, "").trim(),li.querySelector(".rperr") && "エラー", li.querySelector(".rpkey") && "鍵", li.querySelector(".rpnums")?.textContent, li.querySelector(".rpwait")?.textContent.trim(), li.querySelector(".rpl2").textContent.trim(), li.querySelector(".rptime")?.textContent, sw ? sw.getAttribute("aria-checked") : li.querySelector(".rclone")?.textContent.trim()].filter(Boolean).join("|"),
              font: `${cs.fontSize} ${cs.fontWeight}`, muted: cs.color === window.__color("--muted"), height: li.offsetHeight,
              bg: sw && sw.getAttribute("aria-checked") === "true" ? getComputedStyle(sw).backgroundColor === window.__color("--ok") : null,
            };
          }),
        };
      }, repo);
      const den = await look("den");
      if (den.top !== "🦊 den" || den.meta !== "cognitom/den,~/projects/den") wrong.push(`上の段が違う: ${den.top} ${den.meta}`);
      if (den.links !== "イシュー:/r/den?view=issues:true,担当:/r/den?view=members:true") wrong.push(`リンクが違う: ${den.links}`);
      const want = [
        "メイン|鍵|#57|返事待ち|PR #58 を作成|3分前|true",
        "調査担当|#61 #64|「lit-html repeat directive」を検索|20分前|true",
        "デザイン|panel/panel.css を編集した|3時間前|false",
        "レビュー|鍵|PR #52 の指摘を 3 件記録した|13時間前|false",
      ];
      if (den.rows.map((r) => r.text).join() !== want.join()) wrong.push(`den の行が違う: ${den.rows.map((r) => r.text).join()}`);
      if (new Set(den.rows.map((r) => `${r.font} ${r.height}`)).size !== 1) wrong.push(`オンとオフで、高さか字の大きさが違う: ${JSON.stringify(den.rows)}`);
      if (den.rows[0].height !== 60) wrong.push(`担当の行が 60px でない: ${den.rows[0].height}`);
      // カードは線で囲まず、名前の段と担当の行の間にも線を引かない。角はほかの画面のカードと同じ --card-r
      const frame = await page.evaluate(() => {
        const card = document.querySelector('[data-repo-card="den"]'), cs = getComputedStyle(card), top = getComputedStyle(card.querySelector(".rptop"));
        const r = getComputedStyle(document.documentElement).getPropertyValue("--card-r").trim();
        return { border: cs.borderTopWidth, line: top.borderBottomWidth, radius: cs.borderTopLeftRadius, want: r, large: document.documentElement.classList.contains("den-large") };
      });
      if (frame.border !== "0px" || frame.line !== "0px") wrong.push(`カードか名前の段に線がある: ${JSON.stringify(frame)}`);
      if (frame.radius !== frame.want || frame.radius !== (frame.large ? "8px" : "28px")) wrong.push(`カードの角が違う: ${JSON.stringify(frame)}`);
      if (den.rows.map((r) => r.muted).join() !== "false,false,true,true") wrong.push("オフの名前だけを --muted にしていない");
      if (den.rows.some((r) => r.bg === false)) wrong.push("オンのスイッチが --ok でない");
      const momy = await look("momy"), running = await look("running"), api = await look("api"), library = await look("library");
      if (momy.top !== "💻 momy" || momy.rows[0].text !== "メイン|記録はまだありません|false") wrong.push(`記録のない人格が違う: ${momy.top} ${momy.rows[0].text}`);
      if (running.rows.map((r) => r.text).join() !== "メイン|ローカルにありません|クローン") wrong.push(`ローカルにないリポジトリが違う: ${running.rows.map((r) => r.text).join()}`);
      if (running.links !== "") wrong.push(`ローカルにないリポジトリにリンクがある: ${running.links}`);
      if (api.rows[1].text !== "移行|エラー|分類器でブロック（レビューなしのマージ）|40分前|false") wrong.push(`エラーの行が違う: ${api.rows[1].text}`);
      if (!library.rows[1].text.includes("|#103 +3|")) wrong.push(`対応中が多い行が違う: ${library.rows[1].text}`);
      // 1 行の高さは、長い名前・記録・番号の行でも、クローンの行でも同じ
      const heights = new Set([...den.rows, ...momy.rows, ...running.rows, ...api.rows, ...library.rows].map((r) => r.height));
      if (heights.size !== 1) wrong.push(`行の高さが違う: ${[...heights].join()}`);
    });
    await shoot("list");
    await check("一覧の暗い画面", () => shootDark("list"));
    if (size.wide) await check("横に送る", async () => {
      await page.evaluate(() => { document.getElementById("repoList").scrollLeft = 1e5; });
      await shoot("list-end");
      await page.evaluate(() => { document.getElementById("repoList").scrollLeft = 0; });
    });
    // 応答がないときの通知（#1309）。カードを折り返して並べる一覧では、下の padding に帯の分をあけ、カードを帯に重ねない
    if (width === 883) await check("応答がないときの通知", async () => {
      try {
        await page.evaluate(() => window.__sseSilent(true));
        await page.waitForSelector(".vbanner .banner", { timeout: 15000 });
        await page.waitForTimeout(300);
        const v = await page.evaluate(() => {
          const list = document.getElementById("repoList");
          const top = document.querySelector(".vbanner .banner").getBoundingClientRect().top;
          const low = Math.max(...[...list.querySelectorAll(".rpcard")].map((c) => c.getBoundingClientRect().bottom));
          return { gap: Math.round(top - low), after: getComputedStyle(list, "::after").content, over: list.scrollHeight - list.clientHeight };
        });
        if (v.gap < 0) wrong.push(`カードが通知に重なる: ${v.gap}px`);
        if (v.after !== "none") wrong.push(`折り返す一覧に ::after を足している: ${v.after}`);
        if (v.over > 0) wrong.push(`通知を出したら縦にあふれる: ${v.over}px`);
        await shoot("down");
      } finally {
        await page.evaluate(() => window.__sseSilent(false));
        await page.waitForSelector(".vbanner", { state: "detached", timeout: 15000 }).catch(() => wrong.push("応答を戻しても通知が消えない"));
      }
    });

    // スイッチ: 1 回で turn_on・turn_off を呼ぶ。呼んでいる間は押した先の形で薄く、カードも行も動かない。上限で断られたら元に戻り、理由を知らせる
    await check("スイッチ", async () => {
      const sw = (id) => page.evaluate((id) => {
        const b = document.querySelector(`[data-repo-switch="${id}"]`);
        return `${b.getAttribute("aria-checked")}:${b.getAttribute("aria-disabled") ?? ""}`;
      }, id);
      const places = async () => JSON.stringify([(await cardsOf(page)).cards, await page.$$eval("[data-repo-person]", (els) => els.map((el) => `${el.dataset.repoPerson}:${Math.round(el.getBoundingClientRect().top)}`))]);
      // 押すための送りで位置が変わらないよう、先に見える所へ送っておく
      await page.locator('[data-repo-switch="dotfiles"]').scrollIntoViewIfNeeded();
      const before = await places();
      const still = async (label) => { if ((await places()) !== before) wrong.push(`${label}と、カードか行が動いた`); };
      await page.evaluate(() => { window.__repoHold.turn_on = true; });
      await page.click('[data-repo-switch="dotfiles"]');
      await page.waitForFunction(() => window.__repoCalls.some((c) => c.tool === "turn_on"));
      if ((await sw("dotfiles")) !== "true:true") wrong.push(`オンにしている間の形が違う: ${await sw("dotfiles")}`);
      // 呼んでいる間に押しても、もう 1 度は呼ばない
      await page.click('[data-repo-switch="dotfiles"]', { force: true });
      await still("オンにしている間");
      await page.evaluate(() => window.__repoRelease("turn_on"));
      await page.waitForFunction(() => document.querySelector("#reposHead .hlive").textContent.trim() === "オンライン 6");
      await page.waitForTimeout(200);
      if ((await sw("dotfiles")) !== "true:") wrong.push(`オンにした後の形が違う: ${await sw("dotfiles")}`);
      if (JSON.stringify(await calls("turn_on")) !== JSON.stringify([{ id: "dotfiles" }])) wrong.push(`turn_on の呼び方が違う: ${JSON.stringify(await calls("turn_on"))}`);
      await still("オンにする");
      await page.click('[data-repo-switch="dotfiles"]');
      await page.waitForFunction(() => document.querySelector("#reposHead .hlive").textContent.trim() === "オンライン 5");
      if ((await sw("dotfiles")) !== "false:") wrong.push(`オフにした後の形が違う: ${await sw("dotfiles")}`);
      await still("オフにする");
      await toastGone();
      const full = "同時にオンにできるのは 10 人までです。";
      await page.evaluate((message) => { window.__repoRefuse.turn_on = { code: "slots_full", message }; }, full);
      await page.click('[data-repo-switch="dotfiles"]');
      const toast = await page.waitForSelector("#toasts .toast", { timeout: 5000 }).then((el) => el.textContent()).catch(() => null);
      if (!toast?.startsWith(full) || (await sw("dotfiles")) !== "false:") wrong.push(`上限で断られたときの形が違う: ${toast} ${await sw("dotfiles")}`);
      await still("上限で断られる");
      await page.evaluate(() => { window.__repoRefuse = {}; });
      // 接続中の人格は押せない
      if ((await sw("library")) !== "true:true") wrong.push(`接続中のスイッチが違う: ${await sw("library")}`);
      await toastGone();
    });

    // 設定: カードの歯車で、1 列の幅は下からのシート、広い幅は真ん中のダイアログに開く。絵文字・表示名（空なら保存先の名前）・グループ（既定と、いまあるグループ）
    await check("設定", async () => {
      await page.click('[data-repo-edit="momy"]');
      await page.waitForSelector("#repoSheet #repoEditForm");
      await page.waitForTimeout(300);
      const e = await page.evaluate(() => {
        const sheet = document.getElementById("repoSheet"), r = sheet.getBoundingClientRect();
        return {
          title: document.getElementById("repoEditTitle").textContent.trim().replace(/\s+/g, ""),
          named: sheet.getAttribute("aria-labelledby"),
          holder: sheet.querySelector("#repoDisplay").placeholder,
          chips: [...sheet.querySelectorAll(".rchip")].map((c) => `${c.textContent.trim()}${c.getAttribute("aria-checked") === "true" ? "*" : ""}`),
          buttons: [...sheet.querySelectorAll(".rbtns .btn")].map((b) => b.textContent.trim()),
          dlg: sheet.classList.contains("rdlg"),
          cx: Math.round(r.left + r.width / 2 - innerWidth / 2), cy: Math.round(r.top + r.height / 2 - innerHeight / 2), bottom: Math.round(innerHeight - r.bottom),
          inert: document.querySelector(".layout").inert,
          focused: document.activeElement?.id,
          // owner/repo と保存先、メンバーの一覧は出さない
          extra: sheet.textContent.includes("cognitom/momy") || sheet.textContent.includes("~/projects") || sheet.textContent.includes("メンバー"),
          // マージを許すブランチ（#1089）と対象外フォルダ（#1135・#1288）: 等幅の字の textarea で、空なら 1 行、つまみなし
          lines: ["repoBranches", "repoExcludedDirs"].map((id) => {
            const ta = sheet.querySelector(`#${id}`);
            const cs = getComputedStyle(ta);
            return `${ta.closest(".field").querySelector("span").textContent.trim()}:${ta.placeholder}:${ta.rows}:${/mono/i.test(cs.fontFamily)}:${cs.resize}:${ta.scrollHeight - ta.clientHeight > 0}`;
          }),
        };
      });
      if (e.title !== "💻momyの設定" || e.named !== "repoEditTitle") wrong.push(`設定の見出しが違う: ${e.title} ${e.named}`);
      if (e.lines.join("|") !== "マージを許すブランチ:空ならすべてのブランチ:1:true:none:false|PR の対象外フォルダ:空なら test と tests:1:true:none:false") wrong.push(`1 行に 1 つの欄が違う: ${e.lines.join("|")}`);
      if (e.holder !== "momy（空なら保存先の名前）") wrong.push(`表示名の placeholder が違う: ${e.holder}`);
      if (e.chips.join() !== "既定*,dotfiles,library") wrong.push(`グループの選択肢が違う: ${e.chips.join()}`);
      if (e.buttons.join() !== "キャンセル,保存") wrong.push(`ボタンが違う: ${e.buttons.join()}`);
      if (e.extra) wrong.push("設定に owner/repo か保存先かメンバーが出ている");
      if (e.focused !== "repoSheet" || !e.inert) wrong.push(`設定を開いた形が違う: ${JSON.stringify(e)}`);
      if (size.wide ? !e.dlg || Math.abs(e.cx) > 1 || Math.abs(e.cy) > 1 : e.dlg || e.bottom !== 0) wrong.push(`設定の出し方が違う（${size.wide ? "真ん中のダイアログ" : "下からのシート"}でない）: ${JSON.stringify(e)}`);
      await page.fill("#repoEmoji", "🌉");
    });
    await shoot("edit");
    await check("設定の暗い画面", () => shootDark("edit"));
    await check("マージを許すブランチと対象外フォルダ", async () => {
      for (const [id, text] of [["#repoBranches", "develop\nrelease/*"], ["#repoExcludedDirs", "spec\napps/web/e2e"]]) {
        const one = await page.$eval(id, (ta) => ta.getBoundingClientRect().height);
        await page.fill(id, text);
        await page.waitForTimeout(100);
        const t = await page.$eval(id, (ta) => ({ rows: ta.rows, height: ta.getBoundingClientRect().height, clipped: ta.scrollHeight - ta.clientHeight }));
        if (t.rows !== 2 || !(t.height > one) || t.clipped > 0) wrong.push(`${id} に 2 行を書いても伸びない: ${JSON.stringify({ one, ...t })}`);
      }
      const bad = await overflow(page);
      if (bad.length) wrong.push(`横スクロール: ${bad.join(", ")}`);
    });
    await shoot("edit-branches");
    await check("保存", async () => {
      await page.click('[data-repo-group="library"]');
      await page.click("#repoSave");
      await page.waitForSelector("#repoSheet", { state: "detached" });
      await page.waitForTimeout(200);
      const sent = (await calls("edit_repo")).at(-1);
      if (JSON.stringify(sent) !== JSON.stringify({ name: "momy", emoji: "🌉", display_name: "", group: "library", merge_branches: ["develop", "release/*"], excluded_dirs: ["spec", "apps/web/e2e"] })) wrong.push(`edit_repo に送ったものが違う: ${JSON.stringify(sent)}`);
      const s = await page.evaluate(() => ({
        emoji: document.querySelector('[data-repo-card="momy"] .rem').textContent.trim(),
        toast: document.querySelector("#toasts .toast")?.textContent ?? null,
        focused: document.activeElement?.dataset.repoEdit ?? null,
      }));
      if (s.emoji !== "🌉" || s.toast !== "momy を保存しました" || s.focused !== "momy") wrong.push(`保存した後の形が違う: ${JSON.stringify(s)}`);
    });
    // 開いている間に人格が対象外フォルダを変えても、ほかの欄だけを直した保存では送らず、変えた値を残して欄に出す（#1135）
    await check("人格が変えた対象外フォルダ", async () => {
      const openEdit = async () => {
        await page.click('[data-repo-edit="momy"]');
        await page.waitForSelector("#repoExcludedDirs");
      };
      await openEdit();
      await page.evaluate(() => window.__repoPut("momy", { excluded_dirs: ["e2e"] }));
      await page.fill("#repoBranches", "develop");
      await page.click("#repoSave");
      await page.waitForSelector("#repoSheet", { state: "detached" });
      const sent = (await calls("edit_repo")).at(-1);
      if ("excluded_dirs" in sent || sent.merge_branches.join() !== "develop") wrong.push(`変えていない対象外フォルダを送った: ${JSON.stringify(sent)}`);
      await openEdit();
      const shown = await page.$eval("#repoExcludedDirs", (ta) => ta.value);
      if (shown !== "e2e") wrong.push(`人格が変えた対象外フォルダが欄に出ない: ${JSON.stringify(shown)}`);
      // Esc と後ろの暗い所で閉じる
      await page.keyboard.press("Escape");
      await page.waitForSelector("#repoSheet", { state: "detached" });
      await openEdit();
      await page.mouse.click(Math.round(width / 2), 4);
      await page.waitForSelector("#repoSheet", { state: "detached" });
      if (!(await page.$("#repos"))) wrong.push("設定を閉じたら、リポジトリの画面まで閉じた");
      await toastGone();
    });

    // 追加: 保存先はリポジトリ名から ~/projects/<名前> を先に入れる
    await check("追加", async () => {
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
      // 後から増えたリポジトリは最後に足し、ほかのカードは動かさない
      const now = (await cardsOf(page)).cards;
      // 横に送れる幅（一覧を固定した 1440）では、横の位置に 1px 未満の端数が出るので、0.5px までの差は同じ位置とみなす
      const same = (a, b) => a.length === b.length && a.every((c, i) => c.name === b[i].name && c.w === b[i].w && c.h === b[i].h && Math.abs(c.x - b[i].x) <= 0.5 && Math.abs(c.y - b[i].y) <= 0.5);
      if (now.at(-1).name !== "hissue" || !same(now.slice(0, -1), first.cards)) wrong.push(`追加したら、カードの並びが変わった: ${now.map((x) => x.name).join()}`);
    });

    // スキャン: 探す場所（既定は ~/）で「探す」。追加できるものは最初からチェック、重なったものと origin がないものは押せない形で薄く、理由を添える。1 列の幅では「⋯」のメニューから開く
    const openScan = async () => {
      if (!size.wide) await page.click("#reposMore");
      await page.click("#repoScanOpen");
      await page.waitForSelector("#repoScanForm");
      await page.waitForTimeout(300);
    };
    await check("スキャン", async () => {
      await toastGone();
      await openScan();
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
        await toastGone();
      });
      await check("スキャンから追加した後", async () => {
        await openReposView(page);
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
      const focused = await page.evaluate(() => document.activeElement?.id);
      if (focused !== (size.wide ? "repoScanOpen" : "reposMore")) wrong.push(`スキャンを閉じた後のフォーカスが違う: ${focused}`);
      // 「閉じる」で結果を片付け、候補（チェックを外したもの、追加できなかったもの）は残す
      await openScan();
      const d = await scanNow();
      if (d.ok !== null || d.fails.length || d.close !== "キャンセル") wrong.push(`「閉じる」の後も結果が残る: ${JSON.stringify(d)}`);
      if (d.left.join() !== "sandbox:-,old-blog:x") wrong.push(`「閉じる」の後の候補が違う: ${d.left.join()}`);
      await page.click("#repoScanClose");
      await page.waitForSelector("#repoSheet", { state: "detached" });
    });

    // クローン: ローカルにないリポジトリの「クローン」。している間は回るアイコン
    await check("クローン", async () => {
      await page.evaluate(() => { window.__repoHold.clone_repo = true; });
      await page.click('[data-repo-clone="running"]');
      await page.waitForSelector('[data-repo-clone="running"][aria-busy="true"] .zspin');
      await page.evaluate(() => window.__repoRelease("clone_repo"));
      await page.waitForSelector('[data-repo-clone="running"]', { state: "detached" });
      if (JSON.stringify(await calls("clone_repo")) !== JSON.stringify([{ name: "running" }])) wrong.push("clone_repo に短縮名を送っていない");
      if ((await page.$$('[data-repo-card="running"] .rplink')).length !== 2) wrong.push("クローンした後に「イシュー」「担当」のリンクが出ない");
    });

    // 開いたままでも、ほかのコンソールかターミナルで足したリポジトリのカードを後ろに足す。ほかのカードは動かさない。人格の状態が変わっただけなら一覧を読み直さない
    await check("ほかで足したリポジトリ", async () => {
      const before = (await cardsOf(page)).cards;
      await page.evaluate(() => window.__repoOutside("atelier"));
      await page.waitForSelector('[data-repo-card="atelier"]', { state: "attached", timeout: 5000 });
      const now = (await cardsOf(page)).cards;
      if (now.at(-1).name !== "atelier" || JSON.stringify(now.slice(0, -1)) !== JSON.stringify(before)) wrong.push(`ほかで足したら、カードの並びが変わった: ${now.map((x) => x.name).join()}`);
      await page.waitForTimeout(300);
      const read = (await calls("list_repos")).length;
      await page.click('[data-repo-switch="atelier"]');
      await page.waitForFunction(() => document.querySelector('[data-repo-switch="atelier"]').getAttribute("aria-checked") === "true");
      await page.evaluate(() => window.__poll());
      await page.waitForTimeout(500);
      if ((await calls("list_repos")).length !== read) wrong.push("人格の状態が変わっただけで、リポジトリの一覧を読み直した");
      await page.click('[data-repo-switch="atelier"]');
      await page.waitForFunction(() => document.querySelector('[data-repo-switch="atelier"]').getAttribute("aria-checked") === "false");
    });

    // ダイアログを開いたまま「進む」で設定の画面に移ったら、ダイアログを閉じる
    await check("進むで設定の画面に移る", async () => {
      for (const [item, screen] of [["#openStore", "#store"], ["#openMeeting", "#meeting"], ["#openLogFilter", "#lgFilter"]]) {
        if (!size.dock) {
          await page.click("#drawerBtn");
          await page.waitForSelector(".drawer.open");
          await page.waitForTimeout(300);
        }
        await page.click("#acctbtn");
        await page.click(item);
        await page.waitForSelector(screen);
        await page.goBack();
        await page.waitForSelector("#repoList .rpcard");
        if (item === "#openStore") {
          await page.click("#reposMore");
          await page.click("#napAllOpen");
          await page.waitForSelector("#napAllSheet");
        } else {
          await page.click('[data-repo-edit="momy"]');
          await page.waitForSelector("#repoSheet");
        }
        await page.goForward();
        await page.waitForSelector(screen);
        await page.waitForTimeout(200);
        const v = await page.evaluate(() => ({ sheet: !!document.querySelector("#repoSheet, #napAllSheet, .sheetback"), inert: document.querySelector(".layout").inert }));
        if (v.sheet || v.inert) wrong.push(`${screen} の上にダイアログが残る: ${JSON.stringify(v)}`);
        await page.goBack();
        await page.waitForSelector("#repoList .rpcard");
        if (await page.$("#repoSheet, #napAllSheet")) wrong.push(`${screen} から戻ると、ダイアログがまた開く`);
      }
    });

    // カードのリンクは、そのリポジトリのイシューとメンバーの画面を開く。戻るでリポジトリの画面に戻り、並びは開き直したときの状態で決め直す
    await check("カードのリンク", async () => {
      const at = (want) => page.waitForFunction((want) => location.pathname + location.search === want, want, { timeout: 5000 });
      for (const [view, ready] of [["issues", "#repoIssues"], ["members", "#mcols"]]) {
        await page.click(`[data-repo-card="api"] [data-nav-view="${view}"]`);
        await at(`/r/api?view=${view}`);
        await page.waitForSelector(ready);
        if (await page.$("#repos")) wrong.push(`${view} を開いても、リポジトリの画面が残る`);
        await page.goBack();
        await page.waitForSelector("#repoList .rpcard");
        await at("/r/den?view=repos");
        await page.waitForTimeout(300);
      }
      await page.click('[data-repo-switch="docs"]');
      await page.waitForFunction(() => document.querySelector("#reposHead .hlive").textContent.trim() === "オンライン 6");
      const place = () => page.$$eval("#repoList .rpcard", (els) => els.findIndex((el) => el.dataset.repoCard === "docs"));
      if ((await place()) < 5) wrong.push("オンにしたら、その場で並べ直した");
      await page.click('[data-repo-card="api"] [data-nav-view="issues"]');
      await page.waitForSelector("#repos", { state: "detached" });
      await page.goBack();
      await page.waitForSelector("#repoList .rpcard");
      if ((await place()) !== 4) wrong.push(`開き直しても、オンラインのリポジトリを上に集めない: ${await place()}`);
    });

    const good = errors.length === 0 && wrong.length === 0;
    if (!good) ok = false;
    console.log(`${good ? "ok  " : "FAIL"} repos ${width}px${wrong.length ? ` ${wrong.join("; ")}` : ""}${errors.length ? ` エラー: ${errors.join("; ")}` : ""}`);
    await context.close();
  }
  return ok;
}
