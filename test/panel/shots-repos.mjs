// リポジトリの画面の撮影（shots-panel2-repos.mjs）と見本の書き出し（shots-mock.mjs）と live.mjs が使う、リポジトリのツールの代用品（fakeRepos）と場面のデータ。
// den のコンソールのツール（list_repos・list_activity・add_repo・preview_scan・edit_repo・clone_repo）は、ページの中の代用品の den（fake-den.mjs）の前に、ここの代用品が答える。
// データは、代用品の den の repos.json と人格ごとの直近の記録（SEED）と、撮る大きさ（REPO_SIZES・NAP_ALL_SIZES）。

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

/** 撮る大きさ。444 は折りたたみ端末の閉じた形。883 は Pixel 10 Fold を開いた大きさ（1 倍）。1440 は大きな画面（0.875 倍）。wide はカードの列を横に並べる幅か。 */
export const REPO_SIZES = [
  { width: 360, height: 800, options: { deviceScaleFactor: 2 }, wide: false },
  { width: 444, height: 858, options: { deviceScaleFactor: 2 }, wide: false },
  { width: 883, height: 727, options: { screen: { width: 883, height: 852 }, deviceScaleFactor: 2.438 }, wide: true },
  { width: 1440, height: 960, options: { screen: { width: 1440, height: 960 }, deviceScaleFactor: 2, hasTouch: false }, wide: true },
];

/** 「ひと眠り（全員）」（#1074）を撮る大きさ。 */
export const NAP_ALL_SIZES = REPO_SIZES.filter((s) => s.width === 444 || s.width === 1440);
