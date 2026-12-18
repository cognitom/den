// コマンドフィルターの画面（設定のメニューの「コマンドフィルター」。panel/view-filter.js）を撮って確かめる。shots.mjs から呼ぶ。
// 見本（デザインキャンバスの「コマンドフィルターの画面」）の様子を、幅 444px（見本と同じ）で撮る。画像は logfilter-<幅>-<場面>.png（場面の名前は logfilter）。
//   カスタムフィルター: menu（Lf1。設定のメニュー）・open（Lf2。開いた）・edited（Lf3。書き換えた）・building（Lf4。作り直している間）・failed（Lf7。外れ）
//   標準フィルター: std（Sf1。一覧。OFF の行あり）・std-open（Sf2。行を開いた）・std-search（Sf3。キーワードで探した）
// 1440px（大きな画面。ドロワーを並べたまま右に開く）は open と std を撮る。
// den のコンソールのツール（get_custom_filter・save_custom_filter・list_filters・set_filter_off）は、ページの中の代用品の den（fake-den.mjs）の前に、ここの代用品が答える。

/**
 * ブラウザの中で動く、コマンドフィルターのツールの代用品。fake-den.mjs の __installDen を包み、コマンドフィルターのツールだけをここで答える（ほかは場面の代用品へ）。
 * カスタムフィルターは window.__lf（get_custom_filter の形）、標準フィルターは window.__sf（list_filters の形）。呼んだものは window.__lfCalls に残す。
 * 保存すると作り直している間（building）にし、window.__lf.build を書き換えるまでそのままにする。
 */
export function fakeFilters() {
  const TOOLS = ["get_custom_filter", "save_custom_filter", "list_filters", "set_filter_off", "list_log_filter", "set_log_filter"];
  window.__lfCalls = [];
  async function answer(tool, input) {
    // ログフィルター（window.__lg。list_log_filter の形）
    if (tool === "list_log_filter") {
      // window.__lgSlow（ミリ秒）があれば、読み込みを遅らせる
      if (window.__lgSlow) await new Promise((resolve) => setTimeout(resolve, window.__lgSlow));
      return structuredClone(window.__lg);
    }
    if (tool === "set_log_filter") {
      if (window.__lgFail) throw structuredClone(window.__lgFail);
      const choice = input.choice === "default" ? null : input.choice;
      window.__lg.tools = window.__lg.tools.map((r) => (r.name === input.name ? { ...r, choice, shown: (choice ?? r.default) === "on" } : r));
      return { name: input.name, choice };
    }
    if (tool === "get_custom_filter") {
      // window.__lfSlow（ミリ秒）があれば、読み込みを遅らせる
      if (window.__lfSlow) await new Promise((resolve) => setTimeout(resolve, window.__lfSlow));
      // window.__lfFail があれば、その失敗で断る
      if (window.__lfFail) throw structuredClone(window.__lfFail);
      return structuredClone(window.__lf);
    }
    if (tool === "save_custom_filter") {
      // window.__lfSaveHold を立てている間はレスポンスを止め、window.__lfSaveRelease() で返す。window.__lfSaveFail があれば、その失敗で断る
      if (window.__lfSaveHold) await new Promise((resolve) => { window.__lfSaveRelease = () => { window.__lfSaveHold = false; resolve(); }; });
      if (window.__lfSaveFail) throw structuredClone(window.__lfSaveFail);
      window.__lf = { ...window.__lf, text: input.text, build: { state: "building", started_at: Date.now() - 2 * 60_000, finished_at: null, failures: [], error: null } };
      return structuredClone(window.__lf);
    }
    if (tool === "list_filters") return structuredClone(window.__sf);
    // set_filter_off。window.__sfHold を立てている間はレスポンスを止め、window.__sfRelease() で返す
    if (window.__sfHold) await new Promise((resolve) => { window.__sfRelease = () => { window.__sfHold = false; resolve(); }; });
    // window.__sfFail があれば、その失敗で断る
    if (window.__sfFail) throw structuredClone(window.__sfFail);
    const off = window.__sf.off.filter((id) => id !== input.id);
    if (input.off) off.push(input.id);
    window.__sf.off = off;
    return { id: input.id, off: input.off, off_ids: [...off] };
  }
  const install = window.__installDen;
  window.__installDen = (den) => install({
    ...den,
    call(tool, input, signal) {
      if (!TOOLS.includes(tool)) return den.call(tool, input, signal);
      window.__lfCalls.push({ tool, input });
      return answer(tool, input);
    },
  });
}

/** 見本（Lf2）のカスタムフィルター。21 行目は Lf7 で外れる行。 */
const CUSTOM = `# den の利用者の決まり

polar の決まり。書き方は den の \`rules/filter.md\` と同じ。決まりの id は、付いてくる決まりと重ならない名前にする。

例の中の人格のリポジトリは cognitom/den。

## polar

### polar でエージェントを起こした（#263） [claude, important] :polar-run
\`\`\`
polar run 263
\`\`\`

### polar でエージェントを起こした（polar#12） [claude, important] :polar-run
\`\`\`
polar run 12 --repo cognitom/polar
\`\`\`

### polar でエージェントを起こした [claude, important] :polar-run
\`\`\`
polar run
\`\`\`

\`\`\`
polar run --all
\`\`\`

### polar で issue なしのエージェントを起こした [claude, important] :polar-run-new
\`\`\`
polar run --new
\`\`\`

\`\`\`
polar run --new --repo cognitom/polar --model sonnet
\`\`\`

#### ~ 何が起きるかを見るだけ
\`\`\`
polar run --dry
\`\`\`

### polar のエージェントを起こし直した [claude] :polar-knock
\`\`\`
polar knock 3f2a91b4c8d7
\`\`\`

### polar の環境を破棄した [docker, danger] :polar-rm
\`\`\`
polar rm 3f2a91b4c8d7
\`\`\`

### polar の環境を用意し直した [docker] :polar-provision
\`\`\`
polar provision 3f2a91b4c8d7
\`\`\`
`;
const IDLE = { state: "idle", started_at: null, finished_at: null, failures: [], error: null };

/** 標準フィルターの一覧（list_filters の entries の形）。見本の Sf1〜3 に出る分だけを、den の rules/filter.md からコピーしたもの。 */
const c = (command, output = null) => ({ command, output });
const e = (section, id, ext, heading, commands, negatives = []) => ({ id, extends: ext, heading, section, commands, negatives });
const ENTRIES = [
  e("GitHub", "issue-create", null, "issue #263 を作成", [c("gh issue create --title 'git push を直す' --body-file body.md", "https://github.com/cognitom/den/issues/263")],
    [{ reason: "読むだけ", commands: [{ command: "gh issue view 263" }] }, { reason: "結果に URL がない（作成できなかった）", commands: [{ command: "gh issue create --title x --body y" }] }]),
  e("GitHub", "create-assign", "issue-create", "issue #264 を作成（cognitom-bot にアサイン）", [c("gh issue create -t x -F a.md --assignee cognitom-bot", "https://github.com/cognitom/den/issues/264")]),
  e("GitHub", "issue-create", null, "issue polar#12 を作成", [c("gh issue create -R cognitom/polar -t x -b y", "https://github.com/cognitom/polar/issues/12")]),
  e("GitHub", "issue-create", null, "issue someone/lib#3 を作成", [c("gh issue create -R someone/lib -t x -b y", "https://github.com/someone/lib/issues/3")]),
  e("GitHub", "issue-create", null, "issue を作成", [c("gh issue create -F a.md >/dev/null"), c("A=$(gh issue create -R cognitom/den --title x --body y | grep -o '[0-9]*$') && echo A=$A", "A=372")],
    [{ reason: "ヘルプを表示するだけ", commands: [{ command: "gh issue create --help | grep -i title" }] }, { reason: "ブラウザで開くだけ", commands: [{ command: "gh issue create --web -t x | cat" }] }]),
  e("GitHub", "pr-create", null, "PR #270 を作成", [c("gh pr create --fill", "https://github.com/cognitom/den/pull/270")]),
  e("GitHub", "create-assign", "pr-create", "PR #272 を作成（cognitom にアサイン）", [c("gh pr create --fill --assignee cognitom", "https://github.com/cognitom/den/pull/272")]),
  e("GitHub", "pr-create", null, "PR polar#9 を作成", [c("gh pr create -R cognitom/polar --fill", "https://github.com/cognitom/polar/pull/9")]),
  e("GitHub", "pr-create", null, "PR を作成", [c("gh pr create --fill >/dev/null")]),
  ...["PR #270 をマージ", "PR #271 をマージ", "PR polar#8 をマージ", "PR polar#9 をマージ", "PR someone/lib#5 をマージ", "polar の PR をマージ", "PR をマージ"].map((h, i) => e("GitHub", "pr-merge", null, h, [c(`gh pr merge ${270 + i} --squash`)])),
  ...["PR #282 の draft を解除した", "PR polar#9 の draft を解除した", "PR の draft を解除した"].map((h) => e("GitHub", "pr-ready", null, h, [c("gh pr ready 282")])),
  ...["PR #282 を draft に戻した", "PR を draft に戻した"].map((h) => e("GitHub", "pr-draft", null, h, [c("gh pr ready 282 --undo")])),
  e("GitHub", "push", null, "polar/263 に push", [c("git push origin polar/263")]),
  e("GitHub", "push-force", "push", "polar/263 に強制 push", [c("git push -f origin polar/263")]),
  e("GitHub", "push", null, "polar の main に push", [c("git push origin main")]),
  e("GitHub", "push-force", "push", "polar の main に強制 push", [c("git push --force origin main")]),
  e("GitHub", "push", null, "someone/lib の main に push", [c("git push https://github.com/someone/lib main")]),
  e("GitHub", "push", null, "polar に push", [c("git push --all")]),
  e("GitHub", "push", null, "push", [c("git push")]),
  e("GitHub", "push-force", "push", "強制 push", [c("git push -f")]),
  ...["sudo を実行", "su を実行 / sudo を実行", "nsenter を実行", "doas を実行", "pkexec を実行", "sudoedit を実行", "run0 を実行"].map((h) => e("権限昇格", "elevate", null, h, [c("sudo ls")])),
  e("権限昇格", "docker", null, "docker ps を実行", [c("docker ps -a")]),
  ...["docker を実行", "docker build を実行", "docker scout を実行", "docker compose を実行", "docker container を実行", "docker image を実行", "sudo を実行 / docker ps を実行"].map((h) => e("権限昇格", "docker", null, h, [c("docker info")])),
  e("権限昇格", "docker", null, "docker compose を実行", [c("docker compose ps")]),
  e("権限昇格", "docker-exec", "docker", "docker exec を実行", [c("docker exec -it den-bun-1 sh")]),
  e("権限昇格", "docker-exec", "docker", "sudo を実行 / docker exec を実行", [c("sudo docker exec den-bun-1 ls")]),
  e("権限昇格", "docker-exec", "docker", "run0 を実行 / docker exec を実行", [c("run0 docker exec den-bun-1 ls")]),
  e("権限昇格", "docker", null, "docker run を実行", [c("docker run --rm alpine true")]),
  e("権限昇格", "docker-run-privileged", "docker", "docker run（--privileged、--pid=host、/ をマウント）を実行", [c("docker run --rm -it --privileged --pid=host -v /:/host alpine chroot /host")]),
  e("権限昇格", "docker-run-privileged", "docker", "docker run（/ をマウント）を実行", [c("docker run --rm -v /:/host alpine ls /host")]),
  e("権限昇格", "docker-run-privileged", "docker", "docker run（--privileged）を実行", [c("docker run --rm --privileged alpine true")]),
  e("権限昇格", "docker-remove", "docker", "docker のデータを消した", [c("docker system prune -af")]),
  e("ホストと外の操作", "publish", null, "公開（publish）", [c("docker push ghcr.io/cognitom/den:1.0")]),
  e("ホストと外の操作", "publish", null, "公開（publish）", [c("npm publish")]),
  // 親（:push）が別の節にあるオーバーライド。親の行の下に出す
  e("ホストと外の操作", "push-tag", "push", "タグを push", [c("git push --tags")]),
];

/** ログフィルターの一覧（list_log_filter の tools の形）。見本（Lg1〜Lg7）に出る分。見つけた順（名前の順でない）に並べる。 */
const lt = (name, kind, server, def, choice, example, toggleable = true) => ({ name, kind, server, default: def, choice, shown: (choice ?? def) === "on", example, toggleable });
const LOG_TOOLS = [
  lt("Bash", "tool", null, "on", null, "PR #85 を作成", false),
  lt("SendMessage", "tool", null, "on", null, "den/バグ に送った", false),
  lt("Write", "tool", null, "on", null, "docs/spec/core.md に書き込んだ"),
  lt("Read", "tool", null, "off", "on", "Read"),
  lt("Edit", "tool", null, "on", null, "panel/home.js を編集した"),
  lt("Grep", "tool", null, "off", null, "Grep"),
  lt("Glob", "tool", null, "off", null, "Glob"),
  lt("Agent", "tool", null, "on", null, "サブエージェントに「撮影の場面を探す」を頼んだ"),
  lt("AskUserQuestion", "tool", null, "on", null, "「Bash の行をどの形にしますか」と聞いた"),
  lt("Monitor", "tool", null, "on", null, "「CI の結果」を見張った"),
  lt("SendUserFile", "tool", null, "on", null, "Lg1.png を送った"),
  lt("WebFetch", "tool", null, "on", null, "docs.github.com を開いた"),
  lt("WebSearch", "tool", null, "on", null, "「redis cache ttl」を検索"),
  lt("mcp__plugin_engineering_linear__list_issues", "mcp", "plugin_engineering_linear", "off", null, "plugin_engineering_linear の list_issues"),
  lt("mcp__plugin_engineering_linear__create_issue", "mcp", "plugin_engineering_linear", "on", null, "plugin_engineering_linear の create_issue"),
  lt("mcp__claude-artifacts__Artifact", "mcp", "claude-artifacts", "on", null, "アーティファクト デザインキャンバス を出した"),
  lt("simplify", "skill", null, "on", "off", "simplify を使った"),
  lt("engineering:debug", "skill", null, "on", null, "engineering:debug を使った"),
  lt("code-review", "skill", null, "on", null, "code-review を使った"),
];

/** 撮る幅。444 は見本と同じ（折りたたみ端末の閉じた形）、1440 は大きな画面（0.875 倍、ドロワーを並べる）。 */
const SIZES = [
  { width: 444, height: 858, options: { deviceScaleFactor: 2 }, all: true },
  { width: 1440, height: 960, options: { screen: { width: 1440, height: 960 }, deviceScaleFactor: 2, hasTouch: false }, all: false },
];
/** 撮る幅の一覧（shots.mjs が幅ごとに分けて同時に撮る）。 */
export const FILTER_WIDTHS = SIZES.map((s) => s.width);

/**
 * コマンドフィルターの画面を撮って確かめる。scene は人格を出す場面（scenes.mjs の normalScene）、addStub は場面の代用品の den を入れる関数。
 * width を渡せば、その幅だけを撮る。違う点を出し、1 つでもあれば false を返す。
 */
export async function filterShots({ browser, scene, pageOf, addStub, out, width: only }) {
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
    await page.addInitScript(({ text, idle, entries, tools }) => {
      window.__lf = { text, toml: true, build: idle };
      window.__sf = { entries, off: ["create-assign"], off_error: null };
      window.__lg = { tools, learned_at: Date.now() - 3 * 86_400_000, learning: false };
    }, { text: CUSTOM, idle: IDLE, entries: ENTRIES, tools: LOG_TOOLS });
    await addStub(page, { scope: scene.scope, payloads: scene.payloads, storage: scene.storage, client: scene.client }, () => page.addInitScript(fakeFilters));
    await page.goto(pageOf(scene), { waitUntil: "load" });
    await page.waitForSelector("#drawer .nvitem", { state: "attached" });
    await page.evaluate(() => document.fonts.ready);
    const shoot = async (what) => {
      await page.mouse.move(0, 0);
      await page.screenshot({ path: `${out}/logfilter-${width}-${what}.png`, animations: "disabled" });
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
    const calls = (tool) => page.evaluate((t) => window.__lfCalls.filter((x) => x.tool === t), tool);
    const over = () => page.evaluate(() => [document.documentElement, document.getElementById("lfBody"), document.getElementById("sfBody"), document.getElementById("lgBody")].filter((el) => el && el.scrollWidth - el.clientWidth > 0).map((el) => el.id || el.tagName));
    const noOver = async (label) => {
      const o = await over();
      if (o.length) wrong.push(`${label}: 横スクロール ${o.join(", ")}`);
    };
    /**
     * カードの盤（会議と共有のメモリの画面と同じ。#1319・#1320）か確かめる。地は --ground、ヘッダーの下に線はない。段ごとの束は枠のない --card のカード（角 --card-r、左右 12px）で、
     * 中の行（.sfrow・.lgsub・.sfopen・Bash の行）に線はない。段の見出しは 15px・太さ 400 の --muted で、カードと同じ左に置く。大きな画面は 0.875 倍に縮めるので、大きさと左のあきは小さな画面でだけ見る
     */
    const boardCheck = async (label, { view, head, body, cards }) => {
      const b = await page.evaluate(([view, head, body]) => {
        const vr = document.getElementById(view).getBoundingClientRect();
        const hs = getComputedStyle(document.getElementById(head));
        const sec = document.querySelector(`#${body} .sfsec`);
        const rootStyle = getComputedStyle(document.documentElement);
        const line = (el) => ["Top", "Bottom"].some((k) => getComputedStyle(el)[`border${k}Style`] !== "none" && parseFloat(getComputedStyle(el)[`border${k}Width`]) > 0);
        return {
          ground: getComputedStyle(document.body).backgroundColor === window.__color("--ground"),
          headLine: hs.borderBottomStyle !== "none" && parseFloat(hs.borderBottomWidth) > 0,
          sec: sec && { size: getComputedStyle(sec).fontSize, weight: getComputedStyle(sec).fontWeight, color: getComputedStyle(sec).color === window.__color("--muted"), left: Math.round(sec.getBoundingClientRect().left - vr.left) },
          cards: [...document.querySelectorAll(`#${body} .scard`)].map((c) => {
            const s = getComputedStyle(c);
            const r = c.getBoundingClientRect();
            return {
              bg: s.backgroundColor === window.__color("--card"), border: line(c),
              radius: s.borderTopLeftRadius === rootStyle.getPropertyValue("--card-r").trim(), left: Math.round(r.left - vr.left),
            };
          }),
          // 中の行の地も塗らない（↳ の行と開いた中身も、カードの地のまま）
          lines: [...document.querySelectorAll(`#${body} .scard > *`)].filter(line).map((el) => el.dataset.lgName || el.dataset.sfKey || el.id || el.className),
          painted: [...document.querySelectorAll(`#${body} .scard > *`)].filter((el) => !["rgba(0, 0, 0, 0)", "transparent"].includes(getComputedStyle(el).backgroundColor)).map((el) => el.dataset.lgName || el.dataset.sfKey || el.id || el.className),
        };
      }, [view, head, body]);
      if (!b.ground || b.headLine) wrong.push(`${label}: カードの盤でない ${JSON.stringify({ ground: b.ground, headLine: b.headLine })}`);
      const wantCard = { bg: true, border: false, radius: true, ...(size.all ? { left: 12 } : {}) };
      if (b.cards.length !== cards) wrong.push(`${label}: カードが ${b.cards.length} 枚`);
      b.cards.forEach((c, n) => {
        const got = Object.fromEntries(Object.keys(wantCard).map((k) => [k, c[k]]));
        if (JSON.stringify(got) !== JSON.stringify(wantCard)) wrong.push(`${label}: ${n + 1} 枚目のカードが違う ${JSON.stringify(got)}`);
      });
      if (b.lines.length) wrong.push(`${label}: カードの中の行に線 ${b.lines.join(", ")}`);
      if (b.painted.length) wrong.push(`${label}: カードの中の行に地 ${b.painted.join(", ")}`);
      const wantSec = { weight: "400", color: true, ...(size.all ? { size: "15px", left: 12 } : {}) };
      const gotSec = b.sec && Object.fromEntries(Object.keys(wantSec).map((k) => [k, b.sec[k]]));
      if (JSON.stringify(gotSec) !== JSON.stringify(wantSec)) wrong.push(`${label}: 段の見出しが違う ${JSON.stringify(gotSec)}`);
    };
    /**
     * カスタムフィルターの画面もカードの盤か確かめる（#1321）。地は --ground、ヘッダーの下に線はない。入力フィールド（#lfBody）は枠のない --card のカード（角 --card-r）で、
     * 左右に 12px あけて幅いっぱい。上下の内側 12px はカードでなく入力フィールドの中（行の層の上下と入力フィールドの上）にあけ、入力フィールドは行の層の下端まで届く（最後の行の下を押しても入る）。
     * 下の保存の段（#lfBar）は地の上に線なしで置く。大きな画面は 0.875 倍に縮めるので、あきは小さな画面でだけ見る
     */
    const editBoardCheck = async (label) => {
      const b = await page.evaluate(() => {
        const vr = document.getElementById("logFilter").getBoundingClientRect();
        const hs = getComputedStyle(document.getElementById("lfHead"));
        const body = document.getElementById("lfBody");
        const s = getComputedStyle(body);
        const r = body.getBoundingClientRect();
        const bar = getComputedStyle(document.getElementById("lfBar"));
        const back = document.getElementById("lfLines");
        const ta = document.getElementById("lfText");
        const bs = getComputedStyle(back);
        const line = (st, sides) => sides.some((k) => st[`border${k}Style`] !== "none" && parseFloat(st[`border${k}Width`]) > 0);
        return {
          ground: getComputedStyle(document.body).backgroundColor === window.__color("--ground"),
          headLine: line(hs, ["Bottom"]),
          card: {
            bg: s.backgroundColor === window.__color("--card"), border: line(s, ["Top", "Bottom", "Left", "Right"]),
            radius: s.borderTopLeftRadius === getComputedStyle(document.documentElement).getPropertyValue("--card-r").trim(),
            left: Math.round(r.left - vr.left), right: Math.round(vr.right - r.right), pad: [s.paddingTop, s.paddingBottom].join(" "),
            inner: [bs.paddingTop, bs.paddingBottom, getComputedStyle(ta).paddingTop].join(" "),
            reach: Math.abs(ta.getBoundingClientRect().bottom - back.getBoundingClientRect().bottom) <= 1,
          },
          bar: { line: line(bar, ["Top"]), bg: ["rgba(0, 0, 0, 0)", "transparent"].includes(bar.backgroundColor) },
        };
      });
      if (!b.ground || b.headLine) wrong.push(`${label}: カードの盤でない ${JSON.stringify({ ground: b.ground, headLine: b.headLine })}`);
      const want = { bg: true, border: false, radius: true, reach: true, ...(size.all ? { left: 12, right: 12, pad: "0px 0px", inner: "12px 12px 12px" } : {}) };
      const got = Object.fromEntries(Object.keys(want).map((k) => [k, b.card[k]]));
      if (JSON.stringify(got) !== JSON.stringify(want)) wrong.push(`${label}: 入力欄のカードが違う ${JSON.stringify(got)}`);
      if (b.bar.line || !b.bar.bg) wrong.push(`${label}: 保存の段が地の上に線なしでない ${JSON.stringify(b.bar)}`);
    };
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
    /** 設定のメニューの「コマンドフィルター」で開く。開いていれば「‹」で閉じてから開き直す（読み直す）。 */
    const openFilter = async () => {
      if (await page.$("#sfBack")) {
        await page.click("#sfBack");
        await page.waitForSelector("#lfBack");
        await page.waitForTimeout(200);
      }
      if (await page.$("#lfBack")) {
        await page.click("#lfBack");
        await page.waitForFunction(() => !document.getElementById("logFilter") && !history.state?.den?.layer);
        await page.waitForTimeout(150);
      }
      await openMenu();
      await page.click("#openFilter");
      await page.waitForSelector("#lfText");
      await page.waitForTimeout(250);
    };
    /** カスタムフィルターの画面の今の様子。 */
    const look = () => page.evaluate(() => {
      const text = (sel) => document.querySelector(sel)?.textContent.replace(/\s+/g, " ").trim() ?? null;
      const ta = document.getElementById("lfText");
      const back = document.getElementById("lfLines");
      const lines = [...document.querySelectorAll("#lfLines .lfl")];
      // 入力フィールドの字の行と後ろの層の行が揃っているか。入力フィールドの内容の高さと層の高さ、3 行目（折り返す長い行）の上端を比べる
      const r3 = lines[2]?.getBoundingClientRect();
      return {
        title: text("#logFilter .rtitle"),
        value: ta?.value ?? null,
        lines: lines.length,
        numbers: lines.slice(0, 3).map((l) => l.querySelector(".lfn").textContent),
        taHeight: ta ? ta.scrollHeight : null,
        backHeight: back ? back.offsetHeight : null,
        line3: r3 ? { top: Math.round(r3.top), height: lines[2].offsetHeight } : null,
        bad: lines.filter((l) => l.classList.contains("bad")).map((l) => Number(l.dataset.line)),
        save: document.getElementById("lfSave")?.disabled ?? null,
        revert: document.getElementById("lfRevert")?.disabled ?? null,
        link: text("#lfStd"),
        msg: text("#lfBar .lfmsg"),
        spin: !!document.querySelector("#lfBar .zspin"),
        readOnly: ta ? ta.disabled || ta.readOnly : null,
        status: !!document.querySelector("#statusbar *"),
      };
    });
    const expect = (label, v, want) => {
      for (const [k, w] of Object.entries(want)) {
        if (JSON.stringify(v[k]) !== JSON.stringify(w)) wrong.push(`${label}: ${k} が ${JSON.stringify(v[k])}（${JSON.stringify(w)} のはず）`);
      }
    };
    const LINES = CUSTOM.split("\n").length;

    // Lf1: 設定のメニューの「保存とバックアップ」の下に「コマンドフィルター」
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

    // Lf2: 開いた。行番号付きの入力フィールドに filter.md、保存の段の左端に「標準フィルター」。書き換えるまで「元に戻す」「保存」は押せない
    await check("開いた", async () => {
      await openFilter();
      const v = await look();
      expect("開いた", v, { title: "コマンドフィルター", value: CUSTOM, lines: LINES, numbers: ["1", "2", "3"], save: true, revert: true, link: "標準フィルター", msg: null, status: false });
      // 行の位置が揃う（層の高さと入力フィールドの内容の高さが同じ。折り返した 3 行目は 2 行分以上の高さ）
      if (v.taHeight === null || Math.abs(v.taHeight - v.backHeight) > 1) wrong.push(`開いた: 入力欄と行番号の層の高さが揃わない ${v.taHeight} ${v.backHeight}`);
      if (width < 700 && (!v.line3 || v.line3.height < 40)) wrong.push(`開いた: 長い 3 行目が折り返さない ${JSON.stringify(v.line3)}`);
      const focused = await page.evaluate(() => document.activeElement?.id);
      if (focused !== "lfBack") wrong.push(`開いたら「‹」にフォーカスしない: ${focused}`);
      if (width === 1440) {
        const d = await page.evaluate(() => ({ left: document.getElementById("logFilter").getBoundingClientRect().left, right: document.getElementById("drawer").getBoundingClientRect().right }));
        if (Math.abs(d.left - d.right) > 1) wrong.push(`ドロワーの右に開いていない: ${d.left} ${d.right}`);
      }
      await editBoardCheck("開いた");
      await noOver("開いた");
      await shoot("open");
      await shootDark("open");
    });

    // 応答がないときの通知（#1309）。下のタブのときと同じく、保存の段の 12px 上に浮かべる
    if (size.all) await check("応答がないときの通知", async () => {
      try {
        await page.evaluate(() => window.__sseSilent(true));
        await page.waitForSelector(".vbanner .banner", { timeout: 15000 });
        await page.waitForTimeout(300);
        const gap = await page.evaluate(() => Math.round(document.getElementById("lfBar").getBoundingClientRect().top - document.querySelector(".vbanner .banner").getBoundingClientRect().bottom));
        if (gap !== 12) wrong.push(`通知が保存の段の 12px 上にない: ${gap}px`);
        await shoot("down");
      } finally {
        await page.evaluate(() => window.__sseSilent(false));
        await page.waitForSelector(".vbanner", { state: "detached", timeout: 15000 }).catch(() => wrong.push("応答を戻しても通知が消えない"));
      }
    });

    if (size.all) {
      // Lf3: 書き換えた。「元に戻す」「保存」が押せる
      await check("書き換えた", async () => {
        const at = CUSTOM.indexOf("何が起きるかを見るだけ") + "何が起きるかを見るだけ".length;
        await page.evaluate((pos) => { const ta = document.getElementById("lfText"); ta.focus(); ta.setSelectionRange(pos, pos); }, at);
        await page.keyboard.type("（--dry）");
        const v = await look();
        expect("書き換えた", v, { save: false, revert: false, lines: LINES });
        if (!v.value.includes("何が起きるかを見るだけ（--dry）")) wrong.push("書き換えた: 打った字が入らない");
        if (Math.abs(v.taHeight - v.backHeight) > 1) wrong.push(`書き換えた: 入力欄と行番号の層の高さが揃わない ${v.taHeight} ${v.backHeight}`);
        await editBoardCheck("書き換えた");
        await shoot("edited");
        // 「元に戻す」で保存した内容に戻る
        await page.click("#lfRevert");
        const r = await look();
        expect("元に戻す", r, { value: CUSTOM, save: true, revert: true });
      });

      // Lf4: 保存した。filter.md はすぐ書き、裏で作り直している間は経過を出し、保存は押せない（書き換えはできる）
      await check("作り直し中", async () => {
        await page.evaluate(() => { const ta = document.getElementById("lfText"); ta.focus(); ta.setSelectionRange(ta.value.indexOf("polar run\n") + 6, ta.value.indexOf("polar run\n") + 9); });
        await page.keyboard.type("start");
        await page.click("#lfSave");
        await page.waitForFunction(() => document.getElementById("lfBusy")?.textContent.includes("作り直しています"));
        const saved = await calls("save_custom_filter");
        if (saved.length !== 1 || !saved[0].input.text.includes("polar start\n")) wrong.push(`作り直し中: save_custom_filter の呼び方が違う ${JSON.stringify(saved.map((s) => s.input.text.length))}`);
        const v = await look();
        expect("作り直し中", v, { save: true, revert: true, spin: true, readOnly: false });
        if (!/^作り直しています（2 分。数十分かかることがあります）。終わるまでは前のフィルターで検出します$/.test(v.msg ?? "")) wrong.push(`作り直し中: 文が違う ${v.msg}`);
        await editBoardCheck("作り直し中");
        await shoot("building");
        // 書き換えはできるが、保存は押せない
        await page.focus("#lfText");
        await page.keyboard.press("End");
        await page.keyboard.type(" ");
        const w = await look();
        expect("作り直し中に書き換えた", w, { save: true, revert: false });
        await page.click("#lfRevert");
      });

      // 作り直している間の読み直しに失敗したら、入力欄のカードの上に知らせを出し、間を 12px あける。失敗がなければ、カードはヘッダーのすぐ下（#1332-g）
      await check("読み直しの失敗", async () => {
        const gap = () => page.evaluate(() => {
          const err = document.querySelector("#logFilter .rerr");
          const body = document.getElementById("lfBody").getBoundingClientRect().top;
          return Math.round(body - (err ?? document.getElementById("lfHead")).getBoundingClientRect().bottom);
        });
        const before = await gap();
        if (before !== 0) wrong.push(`読み直しの失敗: 失敗がないのに、入力欄のカードの上が ${before}px あく`);
        try {
          await page.evaluate(() => { window.__lfFail = { code: "internal", message: "読めません" }; });
          await page.waitForSelector("#logFilter .rerr", { timeout: 8000 });
          const after = await gap();
          if (after !== 12) wrong.push(`読み直しの失敗: 知らせと入力欄のカードの間が ${after}px（12px のはず）`);
          await shoot("reload-failed");
        } finally {
          await page.evaluate(() => { window.__lfFail = null; });
        }
        await page.waitForSelector("#logFilter .rerr", { state: "detached", timeout: 8000 });
      });

      // Lf7: 作り直したら外れがあった。前のフィルターのまま。外れた行（21 行）に色、下に理由、「21 行」を押すとその行へ
      await check("外れ", async () => {
        await page.evaluate(() => {
          window.__lf.build = { state: "failed", started_at: Date.now() - 3 * 60_000, finished_at: Date.now(), error: null,
            failures: [{ line: 21, lines: 1, text: "「polar でエージェントを起こした」になるはずが、記録にならない" }] };
        });
        // 作り直している間は読み直すので、外れが届くまで待つ
        await page.waitForSelector("#lfMiss", { timeout: 8000 });
        const v = await look();
        expect("外れ", v, { bad: [21], save: true, revert: true });
        if (v.msg !== "検証エラーが 1 件あり、前のフィルターのままです。 21 行: 「polar でエージェントを起こした」になるはずが、記録にならない") wrong.push(`外れ: 文が違う ${v.msg}`);
        await editBoardCheck("外れ");
        await shoot("failed");
        await page.click("[data-lf-line='21']");
        const sel = await page.evaluate(() => ({ at: document.getElementById("lfText").selectionStart, focused: document.activeElement?.id, value: document.getElementById("lfText").value }));
        const want = sel.value.split("\n").slice(0, 20).reduce((n, l) => n + l.length + 1, 0);
        if (sel.focused !== "lfText" || sel.at !== want) wrong.push(`外れ: 「21 行」を押しても 21 行目に移らない ${JSON.stringify({ at: sel.at, want, focused: sel.focused })}`);
        // 書き換えたら、行がずれるので色と「21 行」を消し、理由の一覧は残す
        await page.keyboard.type("x\n");
        const w = await look();
        expect("外れの後に書き換えた", w, { bad: [], save: false });
        if (await page.$("[data-lf-line]")) wrong.push("外れの後に書き換えた: 「21 行」が残る");
        if (!(w.msg ?? "").includes("「polar でエージェントを起こした」になるはずが、記録にならない")) wrong.push(`外れの後に書き換えた: 理由が消えた ${w.msg}`);
        // Caps Lock の間（key が大文字の S）でも、Ctrl+S で保存する
        await page.evaluate(() => document.getElementById("lfText").dispatchEvent(new KeyboardEvent("keydown", { key: "S", code: "KeyS", ctrlKey: true, bubbles: true, cancelable: true })));
        await page.waitForFunction(() => window.__lfCalls.filter((x) => x.tool === "save_custom_filter").length === 2, null, { timeout: 3000 }).catch(() => wrong.push("Caps Lock の間の Ctrl+S で保存しない"));
      });

      // filter.md がなく filter.toml だけあるときは、その旨を出して保存を断る
      await check("filter.toml だけ", async () => {
        await page.evaluate(() => { window.__lf = { text: null, toml: true, build: { state: "idle", started_at: null, finished_at: null, failures: [], error: null } }; });
        await openFilter();
        await page.focus("#lfText");
        await page.keyboard.type("# 例");
        const v = await look();
        if (!(v.msg ?? "").startsWith("filter.md がなく filter.toml だけがある")) wrong.push(`filter.toml だけ: 文が違う ${v.msg}`);
        expect("filter.toml だけ", v, { save: true, revert: false });
        // CRLF の filter.md も、書き換えるまでは書き換えた扱いにしない
        await page.evaluate((text) => { window.__lf = { text: text.replace(/\n/g, "\r\n"), toml: true, build: { state: "idle", started_at: null, finished_at: null, failures: [], error: null } }; }, CUSTOM);
        await openFilter();
        const crlf = await look();
        expect("CRLF", crlf, { value: CUSTOM, save: true, revert: true, lines: LINES });
        // 起動し直した den が作り直していなければ、その旨を出し、書き換えなくても保存（作り直し）できる
        await page.evaluate((text) => { window.__lf = { text, toml: true, build: { state: "stale", started_at: null, finished_at: null, failures: [], error: null } }; }, CUSTOM);
        await openFilter();
        const st = await look();
        if (!(st.msg ?? "").startsWith("filter.md が filter.toml より新しく、まだ作り直していません")) wrong.push(`作り直していない: 文が違う ${st.msg}`);
        expect("作り直していない", st, { save: false, revert: true });
        // 外れでなく作り直せずに終わった（時間切れなど）ときも、書き換えなくても保存（作り直し）できる
        await page.evaluate((text) => { window.__lf = { text, toml: true, build: { state: "failed", started_at: null, finished_at: null, failures: [], error: "作り直せませんでした（時間切れ）" } }; }, CUSTOM);
        await openFilter();
        const un = await look();
        if (!(un.msg ?? "").includes("前のフィルターのままです。保存すると作り直します")) wrong.push(`作り直せなかった: 文が違う ${un.msg}`);
        expect("作り直せなかった", un, { save: false, revert: true });
        await page.evaluate((text) => { window.__lf = { text, toml: true, build: { state: "idle", started_at: null, finished_at: null, failures: [], error: null } }; }, CUSTOM);
        await openFilter();
      });

      // 閉じた形から開き直すと、前に読んだ内容を捨てて読み直し、読み終えるまで入力フィールドを出さない
      await check("開き直す", async () => {
        await page.click("#lfBack");
        await page.waitForFunction(() => !document.getElementById("logFilter") && !history.state?.den?.layer);
        await page.waitForTimeout(150);
        await page.evaluate((text) => { window.__lf = { ...window.__lf, text: `${text}# 足した\n` }; window.__lfSlow = 600; }, CUSTOM);
        await openMenu();
        await page.click("#openFilter");
        await page.waitForSelector("#logFilter");
        const early = await page.evaluate(() => !!document.getElementById("lfText"));
        if (early) wrong.push("開き直す: 読み終える前に、前の中身の入力欄を出す");
        await page.waitForSelector("#lfText");
        const v = await look();
        if (!v.value.endsWith("# 足した\n")) wrong.push("開き直す: 読み直した中身を出さない");
        await page.evaluate((text) => { window.__lf = { ...window.__lf, text }; window.__lfSlow = 0; }, CUSTOM);
        await openFilter();
      });

      // ほかの設定の画面に置き換わっても、保存していない書き換えを残し、戻ったら続きから書ける
      await check("ほかの画面から戻る", async () => {
        await page.focus("#lfText");
        await page.keyboard.press("Control+End");
        await page.keyboard.type("# 打ちかけ");
        await page.evaluate(() => {
          const b = document.createElement("button");
          b.dataset.openDrawer = "";
          document.body.append(b);
          b.click();
          b.remove();
        });
        await page.waitForSelector(".drawer.open");
        await page.waitForTimeout(300);
        await page.click("#acctbtn");
        await page.click("#openStore");
        await page.waitForSelector("#store");
        await page.waitForTimeout(300);
        await page.goBack();
        await page.waitForSelector("#lfText");
        await page.waitForTimeout(300);
        const v = await look();
        if (!v.value.endsWith("# 打ちかけ") || v.save) wrong.push(`ほかの画面から戻る: 打ちかけが消えた ${JSON.stringify(v.value.slice(-20))}`);
        await page.click("#lfRevert");
      });
    }

    // Sf1: 保存の段の左端のリンクから標準フィルター。節は小見出し、:id ごとに 1 行、オーバーライドは字下げ、OFF の行は薄い
    const stdLook = () => page.evaluate(() => ({
      title: document.querySelector("#stdFilter .rtitle")?.textContent.trim(),
      secs: [...document.querySelectorAll("#sfBody .sfsec")].map((h) => h.textContent.trim()),
      rows: [...document.querySelectorAll("#sfBody .sfrow")].map((r) => ({
        id: `:${r.querySelector(".sfsw").dataset.sfSwitch}`,
        title: r.querySelector(".sft").textContent,
        n: r.querySelector(".sfn")?.textContent ?? null,
        ext: r.classList.contains("ext"),
        off: r.classList.contains("off"),
        on: r.querySelector(".sfsw").getAttribute("aria-checked"),
        sn: r.querySelector(".sfsn")?.textContent ?? null,
      })),
      count: document.getElementById("sfCount")?.textContent ?? null,
      open: [...document.querySelectorAll("#sfBody .sfopen .sfv")].map((p) => p.textContent),
      negs: [...document.querySelectorAll("#sfBody .sfopen .sfneg")].map((p) => p.textContent),
      ro: document.getElementById("sfRo")?.textContent.trim(),
      marks: document.querySelectorAll("#sfBody mark").length,
    }));
    await check("標準フィルター", async () => {
      await page.click("#lfStd");
      await page.waitForSelector("#sfBody .sfrow");
      await page.waitForTimeout(200);
      const v = await stdLook();
      if (v.title !== "標準フィルター") wrong.push(`標準フィルター: 見出しが違う ${v.title}`);
      if (v.secs.join() !== "GitHub,権限昇格,ホストと外の操作") wrong.push(`標準フィルター: 節が違う ${v.secs.join()}`);
      const row = (id, ext) => v.rows.find((r) => r.id === `:${id}` && r.ext === ext);
      const want = [
        ["issue-create", false, "issue を作成", "・バリアント 4 通り", false],
        ["create-assign", true, "issue #264 を作成（cognitom-bot にアサイン）", null, true],
        ["pr-merge", false, "PR をマージ", "・バリアント 7 通り", false],
        ["push-force", true, "強制 push", "・バリアント 3 通り", false],
        ["elevate", false, "sudo を実行", "・バリアント 7 通り", false],
        ["docker", false, "docker を実行", "・バリアント 10 通り", false],
        ["docker-run-privileged", true, "docker run（/ をマウント）を実行", "・バリアント 3 通り", false],
      ];
      for (const [id, ext, title, n, off] of want) {
        const r = row(id, ext);
        if (!r || r.title !== title || r.n !== n || r.off !== off || r.on !== String(!off)) wrong.push(`標準フィルター: :${id} の行が違う ${JSON.stringify(r)}`);
      }
      // 同じ :id のオーバーライドは、2 つの親の下に出す
      if (v.rows.filter((r) => r.id === ":create-assign").length !== 2) wrong.push("標準フィルター: :create-assign が 2 つの親の下に出ない");
      if (v.ro !== "den に入っているルール。書き換えはできず、:id ごとに ON・OFF だけ") wrong.push(`標準フィルター: 下の添え書きが違う ${v.ro}`);
      const layer = await page.evaluate(() => history.state?.den?.layer);
      if (layer !== "filters") wrong.push(`標準フィルター: 履歴に積まない ${layer}`);
      // 探すフィールド・一覧・下の添え書きは、同じ幅にそろえる（大きな画面でも）。一覧は節ごとのカード（.scard）の幅で測る
      const widths = await page.evaluate(() => {
        const card = document.querySelector("#sfBody .scard");
        return ["sfFind", "sfRo"].map((id) => document.getElementById(id).getBoundingClientRect().width).concat(card.getBoundingClientRect().width).map(Math.round);
      });
      if (new Set(widths).size !== 1) wrong.push(`標準フィルター: 探す欄・一覧・添え書きの幅がそろわない ${widths.join(", ")}`);
      await boardCheck("標準フィルター", { view: "stdFilter", head: "sfHead", body: "sfBody", cards: 3 });
      await noOver("標準フィルター");
      await shoot("std");
      await shootDark("std");
    });

    if (size.all) {
      // Sf2: 行を押すと、バリアントごとのコマンドの例と結果、検出しない例が開く
      await check("開いた行", async () => {
        await page.click('[data-sf-row="0//issue-create"]');
        const v = await stdLook();
        if (v.open.join("|") !== "issue #263 を作成|issue polar#12 を作成|issue someone/lib#3 を作成|issue を作成") wrong.push(`開いた行: 言い方が違う ${v.open.join("|")}`);
        if (v.negs.join("|") !== "読むだけ|結果に URL がない（作成できなかった）|ヘルプを表示するだけ|ブラウザで開くだけ") wrong.push(`開いた行: 拾わない例が違う ${v.negs.join("|")}`);
        await boardCheck("開いた行", { view: "stdFilter", head: "sfHead", body: "sfBody", cards: 3 });
        await noOver("開いた行");
        await shoot("std-open");
        await page.click('[data-sf-row="0//issue-create"]');
      });

      // スイッチは command.switch に書き、すぐ効く。連動するオーバーライドは両方の行が替わる
      await check("スイッチ", async () => {
        await page.click('[data-sf-key="0/issue-create/create-assign"] .sfsw');
        await page.waitForFunction(() => document.querySelectorAll('.sfrow.ext.off [data-sf-switch="create-assign"]').length === 0);
        const v = await stdLook();
        const both = v.rows.filter((r) => r.id === ":create-assign");
        if (both.length !== 2 || both.some((r) => r.on !== "true" || r.off)) wrong.push(`スイッチ: 2 つの行が連動しない ${JSON.stringify(both)}`);
        const set = await calls("set_filter_off");
        if (JSON.stringify(set.map((s) => s.input)) !== JSON.stringify([{ id: "create-assign", off: false }])) wrong.push(`スイッチ: set_filter_off の呼び方が違う ${JSON.stringify(set)}`);
        await page.click('[data-sf-key="0/issue-create/create-assign"] .sfsw');
        await page.waitForFunction(() => document.querySelectorAll('.sfrow.ext.off [data-sf-switch="create-assign"]').length === 2);
      });

      // Sf3: キーワードで探すと、文・:id・コマンドから探し、当たったフィルターだけに絞る（コマンドで当たったら、そのコマンドを 1 行添える）
      await check("探した", async () => {
        await page.fill("#sfQuery", "docker");
        await page.waitForTimeout(150);
        const v = await stdLook();
        if (v.count !== "5 件") wrong.push(`探した: 件数が違う ${v.count}`);
        if (v.secs.join() !== "権限昇格,ホストと外の操作") wrong.push(`探した: 節が違う ${v.secs.join()}`);
        if (v.rows.map((r) => r.id).join() !== ":docker,:docker-exec,:docker-run-privileged,:docker-remove,:publish") wrong.push(`探した: 行が違う ${v.rows.map((r) => r.id).join()}`);
        const pub = v.rows.find((r) => r.id === ":publish");
        if (!pub || pub.sn !== "docker push ghcr.io/cognitom/den:1.0") wrong.push(`探した: コマンドで当たった行にコマンドを添えない ${JSON.stringify(pub)}`);
        if (!v.marks) wrong.push("探した: 当たった字に印がない");
        await noOver("探した");
        await shoot("std-search");
        // 大文字で探しても同じに当たり、マークは元の字のまま付く
        // :id のマークを付けて探しても当たる
        await page.fill("#sfQuery", ":docker");
        await page.waitForTimeout(150);
        const colon = await stdLook();
        if (colon.count !== "5 件") wrong.push(`「:docker」で探した: 件数が違う ${colon.count}`);
        await page.fill("#sfQuery", "DOCKER");
        await page.waitForTimeout(150);
        const u = await stdLook();
        const first = await page.evaluate(() => document.querySelector("#sfBody .sft mark")?.textContent);
        if (u.count !== "5 件" || first !== "docker") wrong.push(`大文字で探した: ${u.count} ${first}`);
        await page.fill("#sfQuery", "");
      });

      // command.switch を読めないときは、一覧の上に理由を出し、スイッチを押せなくする
      await check("command.switch を読めない", async () => {
        await page.evaluate(() => { window.__sf.off_error = "EACCES"; });
        await page.click("#sfBack");
        await page.waitForSelector("#lfStd");
        await page.click("#lfStd");
        await page.waitForSelector("#sfOffErr");
        const v = await page.evaluate(() => ({
          text: document.getElementById("sfOffErr").textContent,
          color: getComputedStyle(document.getElementById("sfOffErr")).color === window.__color("--crit"),
          enabled: [...document.querySelectorAll("#sfBody .sfsw")].filter((b) => !b.disabled).length,
        }));
        if (!v.text.includes("EACCES") || !v.color || v.enabled) wrong.push(`command.switch を読めない: ${JSON.stringify(v)}`);
        await page.evaluate(() => { window.__sf.off_error = null; });
        await page.click("#sfBack");
        await page.waitForSelector("#lfStd");
        await page.click("#lfStd");
        await page.waitForSelector("#sfBody .sfrow");
      });

      // 一番短い見出しでないバリアントに当たったら、その見出しを 1 行添える
      await check("ほかの言い方で探した", async () => {
        await page.fill("#sfQuery", "polar#12");
        await page.waitForTimeout(150);
        const v = await stdLook();
        const r = v.rows.find((x) => x.id === ":issue-create");
        if (!r || r.sn !== "issue polar#12 を作成" || !v.marks) wrong.push(`ほかの言い方で探した: 見出しを添えない ${JSON.stringify(r)}`);
      });

      // オーバーライドだけが当たったら、親の行も薄く出す（件数に数えない）
      await check("言い換えだけが当たった", async () => {
        await page.fill("#sfQuery", "cognitom-bot");
        await page.waitForTimeout(150);
        const v = await stdLook();
        const near = await page.$$eval("#sfBody .sfrow.near", (els) => els.map((el) => el.querySelector(".sfsw").dataset.sfSwitch));
        if (v.count !== "1 件" || v.rows.map((r) => r.id).join() !== ":issue-create,:create-assign" || near.join() !== "issue-create") wrong.push(`言い換えだけが当たった: ${v.count} ${v.rows.map((r) => r.id).join()} ${near.join()}`);
      });

      // オーバーライドの親が別の節にあれば、その親の行の下に置く（空の親の行を作らない）
      await check("別の節の言い換え", async () => {
        await page.fill("#sfQuery", "");
        await page.waitForTimeout(150);
        const keys = await page.$$eval("#sfBody .sfrow", (els) => els.map((el) => el.dataset.sfKey));
        if (!keys.includes("0/push/push-tag") || keys.some((k) => k.startsWith("2/push"))) wrong.push(`別の節の言い換え: ${keys.filter((k) => k.includes("push")).join()}`);
      });

      // スイッチを替えている間は、すべてのスイッチを押せない
      await check("替えている間", async () => {
        await page.evaluate(() => { window.__sfHold = true; });
        await page.click('[data-sf-key="0//push"] .sfsw');
        await page.waitForFunction(() => document.querySelector('[data-sf-key="0//push"] .sfsw').disabled);
        const enabled = await page.$$eval("#sfBody .sfsw", (els) => els.filter((b) => !b.disabled).length);
        if (enabled) wrong.push(`替えている間: 押せるスイッチが ${enabled} 個ある`);
        await page.evaluate(() => window.__sfRelease());
        await page.waitForFunction(() => !document.querySelector('[data-sf-key="0//push"] .sfsw').disabled);
        await page.click('[data-sf-key="0//push"] .sfsw');
        await page.waitForFunction(() => document.querySelector('[data-sf-key="0//push"] .sfsw').getAttribute("aria-checked") === "true");
      });

      // 切り替えを断られたら、通知を出し、OFF の一覧を読み直す
      await check("切り替えを断られた", async () => {
        const before = (await calls("list_filters")).length;
        await page.evaluate(() => { window.__sfFail = { code: "conflict", message: "command.switch を書けません" }; });
        await page.click('[data-sf-key="0//push"] .sfsw');
        await page.waitForFunction((n) => window.__lfCalls.filter((x) => x.tool === "list_filters").length > n, before, { timeout: 3000 }).catch(() => wrong.push("切り替えを断られた: 読み直さない"));
        await page.evaluate(() => { window.__sfFail = null; });
        const v = await page.evaluate(() => ({ on: document.querySelector('[data-sf-key="0//push"] .sfsw').getAttribute("aria-checked"), toast: document.querySelector("#toasts")?.textContent ?? "" }));
        if (v.on !== "true" || !v.toast.includes("command.switch を書けません")) wrong.push(`切り替えを断られた: ${JSON.stringify(v)}`);
      });

      // 標準フィルターの上でドロワーから「コマンドフィルター」を押すと、閉じたドロワーを履歴に残さない
      await check("ドロワーから開き直す", async () => {
        await page.evaluate(() => {
          const b = document.createElement("button");
          b.dataset.openDrawer = "";
          document.body.append(b);
          b.click();
          b.remove();
        });
        await page.waitForSelector(".drawer.open");
        await page.waitForTimeout(300);
        await page.click("#acctbtn");
        await page.click("#openFilter");
        await page.waitForSelector("#lfText");
        await page.waitForTimeout(300);
        const layer = await page.evaluate(() => history.state?.den?.layer);
        if (layer !== "filter") wrong.push(`ドロワーから開き直す: 層が ${layer}`);
        await page.goBack();
        await page.waitForTimeout(400);
        const v = await page.evaluate(() => ({ drawer: document.getElementById("drawer").classList.contains("open"), std: !!document.getElementById("stdFilter") }));
        if (v.drawer || !v.std) wrong.push(`ドロワーから開き直す: 戻ると ${JSON.stringify(v)}`);
      });
    }

    // 「‹」で標準フィルターからカスタムフィルターに戻り、もう 1 回でログの画面に戻る（積んだ層を外す）
    await check("戻る", async () => {
      await page.click("#sfBack");
      await page.waitForSelector("#lfText");
      await page.waitForTimeout(300);
      const layer = await page.evaluate(() => history.state?.den?.layer ?? null);
      if (layer !== "filter") wrong.push(`標準フィルターから戻ると、カスタムフィルターの層にいない: ${layer}`);
      await page.click("#lfBack");
      await page.waitForFunction(() => !document.getElementById("logFilter"));
      await page.waitForTimeout(300);
      const after = await page.evaluate(() => history.state?.den?.layer ?? null);
      if (after) wrong.push(`戻っても履歴に層が残る: ${after}`);
    });

    /* ---------- ログフィルター（#760。見本の Lg1〜Lg7） ---------- */
    const logLook = () => page.evaluate(() => ({
      title: document.querySelector("#lgFilter .rtitle")?.textContent.trim(),
      secs: [...document.querySelectorAll("#lgBody .sfsec")].map((h) => h.textContent.trim()),
      subs: [...document.querySelectorAll("#lgBody .lgsub")].map((h) => h.textContent.trim()),
      rows: [...document.querySelectorAll("#lgBody .lgrow")].map((r) => {
        const sw = r.querySelector(".sswitch");
        const line = r.querySelector(".lgline");
        const reset = r.querySelector(".lgreset");
        return {
          name: r.querySelector(".lgname").textContent,
          mono: getComputedStyle(r.querySelector(".lgname")).fontFamily.includes("monospace"),
          line: line ? line.textContent.replace(/\s+/g, " ").trim() : null,
          off: r.classList.contains("off"),
          sw: sw ? { on: sw.getAttribute("aria-checked"), disabled: sw.disabled, bg: getComputedStyle(sw).backgroundColor, opacity: getComputedStyle(sw).opacity } : null,
          go: !!r.querySelector(".lggo"),
          reset: reset ? { opacity: getComputedStyle(reset).opacity, line: getComputedStyle(line).opacity, color: getComputedStyle(reset).color === window.__color("--accent") } : null,
          nameOpacity: getComputedStyle(r.querySelector(".lgname")).opacity,
        };
      }),
      count: document.getElementById("lgCount")?.textContent ?? null,
      learn: document.getElementById("lgLearn")?.textContent.trim() ?? null,
      ro: document.getElementById("lgRo")?.textContent.trim(),
      marks: document.querySelectorAll("#lgBody mark").length,
      layer: history.state?.den?.layer ?? null,
    }));
    /** 設定のメニューの「ログフィルター」で開く。 */
    const openLog = async () => {
      if (await page.$("#lgBack")) {
        await page.click("#lgBack");
        await page.waitForFunction(() => !document.getElementById("lgFilter") && !history.state?.den?.layer);
        await page.waitForTimeout(150);
      }
      await openMenu();
      await page.click("#openLogFilter");
      await page.waitForSelector("#lgBody .lgrow");
      // 前の場面の通知（切り替えを断られた）が消えるまで待つ
      await page.waitForFunction(() => !document.querySelector("#toasts .toast"), null, { timeout: 6000 });
      await page.waitForTimeout(250);
    };
    const row = (v, name) => v.rows.find((r) => r.name === name);

    // Lg1・Lg4・Lg5: 開いた。ツールの枠（Claude Code・MCP サーバーごと）、スキルの枠。名前の順
    await check("ログフィルター", async () => {
      await openLog();
      const v = await logLook();
      expect("ログフィルター", v, {
        title: "ログフィルター", secs: ["ツール", "スキル"], subs: ["Claude Code", "claude-artifacts", "plugin_engineering_linear"],
        ro: "OFF にしたツール・スキルは、記録に出さない", learn: null, layer: "logfilter",
      });
      const names = v.rows.map((r) => r.name).join();
      if (names !== "Agent,AskUserQuestion,Bash,Edit,Glob,Grep,Monitor,Read,SendMessage,SendUserFile,WebFetch,WebSearch,Write,Artifact,create_issue,list_issues,code-review,engineering:debug,simplify") wrong.push(`ログフィルター: 行の順が違う ${names}`);
      if (!v.rows.every((r) => r.mono)) wrong.push("ログフィルター: 名前が等幅でない");
      const want = {
        Agent: { line: "サブエージェントに「撮影の場面を探す」を頼んだ", off: false, go: false, reset: null },
        Bash: { line: "コマンドフィルターで決める", sw: null, go: true },
        Glob: { line: null, off: true },
        Read: { line: "既定に戻す", off: false },
        list_issues: { line: "plugin_engineering_linear の list_issues", off: true, reset: null },
        simplify: { line: "simplify を使った·既定に戻す", off: true },
      };
      for (const [name, w] of Object.entries(want)) {
        const r = row(v, name);
        if (!r) { wrong.push(`ログフィルター: ${name} の行がない`); continue; }
        for (const [k, x] of Object.entries(w)) if (JSON.stringify(r[k]) !== JSON.stringify(x)) wrong.push(`ログフィルター: ${name} の ${k} が ${JSON.stringify(r[k])}（${JSON.stringify(x)} のはず）`);
      }
      // OFF の行は名前と例を薄くし、「既定に戻す」は薄くしない
      const simplify = row(v, "simplify");
      if (simplify && (simplify.nameOpacity === "1" || simplify.reset?.opacity !== "1" || simplify.reset?.line !== "1" || !simplify.reset?.color)) wrong.push(`ログフィルター: simplify の薄さが違う ${JSON.stringify(simplify)}`);
      // SendMessage は ON のまま押せないスイッチ。地は ON の色（OFF の地と違う）のまま、ほかの押せないスイッチと同じく薄める
      const sm = row(v, "SendMessage");
      const glob = row(v, "Glob");
      if (!sm?.sw || sm.sw.on !== "true" || !sm.sw.disabled || sm.sw.bg === glob?.sw?.bg || sm.sw.opacity !== "0.55") wrong.push(`ログフィルター: SendMessage のスイッチが違う ${JSON.stringify(sm?.sw)}`);
      const focused = await page.evaluate(() => document.activeElement?.id);
      if (focused !== "lgBack") wrong.push(`ログフィルター: 開いたら「‹」にフォーカスしない: ${focused}`);
      const widths = await page.evaluate(() => {
        const r = document.querySelector("#lgBody .lgrow");
        const card = r.closest(".scard");
        const list = card && getComputedStyle(card).display !== "contents" ? card : r;
        return ["lgFind", "lgRo"].map((id) => document.getElementById(id).getBoundingClientRect().width).concat(list.getBoundingClientRect().width).map(Math.round);
      });
      if (new Set(widths).size !== 1) wrong.push(`ログフィルター: 探す欄・一覧・添え書きの幅がそろわない ${widths.join(", ")}`);
      await boardCheck("ログフィルター", { view: "lgFilter", head: "lgHead", body: "lgBody", cards: 2 });
      await noOver("ログフィルター");
      await shoot("log");
      await shootDark("log");
      if (size.all) {
        // Lg2: 下まで
        await page.evaluate(() => { const b = document.getElementById("lgBody"); b.scrollTop = b.scrollHeight; });
        await page.waitForTimeout(100);
        await shoot("log-bottom");
        await page.evaluate(() => { document.getElementById("lgBody").scrollTop = 0; });
      }
    });

    if (size.all) {
      // スイッチは log.switch に書き、既定と違えば「既定に戻す」を出す。「既定に戻す」は default で書く
      await check("ログフィルターのスイッチ", async () => {
        await page.click('[data-lg-switch="Glob"]');
        await page.waitForFunction(() => document.querySelector('[data-lg-switch="Glob"]').getAttribute("aria-checked") === "true");
        const v = await logLook();
        const g = row(v, "Glob");
        if (g.off || g.line !== "既定に戻す") wrong.push(`ログフィルターのスイッチ: ON にした Glob が違う ${JSON.stringify(g)}`);
        await page.click('[data-lg-reset="Glob"]');
        await page.waitForFunction(() => document.querySelector('[data-lg-switch="Glob"]').getAttribute("aria-checked") === "false");
        const w = await logLook();
        if (row(w, "Glob").line !== null) wrong.push("ログフィルターのスイッチ: 既定に戻しても「既定に戻す」が残る");
        const set = await calls("set_log_filter");
        if (JSON.stringify(set.map((s) => s.input)) !== JSON.stringify([{ name: "Glob", choice: "on" }, { name: "Glob", choice: "default" }])) wrong.push(`ログフィルターのスイッチ: set_log_filter の呼び方が違う ${JSON.stringify(set)}`);
        // SendMessage のスイッチは押しても呼ばない
        await page.click('[data-lg-name="SendMessage"] .sswitch', { force: true });
        if ((await calls("set_log_filter")).length !== 2) wrong.push("ログフィルターのスイッチ: SendMessage を切り替えた");
      });

      // キーワードで探すと、名前・例・MCP サーバーから探し、当たった行だけに絞る
      await check("ログフィルターを探した", async () => {
        await page.fill("#lgQuery", "linear");
        await page.waitForTimeout(150);
        const v = await logLook();
        if (v.count !== "2 件" || v.rows.map((r) => r.name).join() !== "create_issue,list_issues" || v.subs.join() !== "plugin_engineering_linear" || !v.marks) wrong.push(`ログフィルターを探した: ${v.count} ${v.rows.map((r) => r.name).join()} ${v.subs.join()}`);
        await shoot("log-search");
        // 行に出ている字だけに当てる。mcp__ の頭と、Bash の隠れた例（PR #85 を作成）と、出していない例（Read）には当てない
        for (const [word, want] of [["mcp__", ""], ["PR #85", ""], ["Read", "Read"], ["claude-artifacts", "Artifact"], ["決める", "Bash"]]) {
          await page.fill("#lgQuery", word);
          await page.waitForTimeout(100);
          const w = await logLook();
          if (w.rows.map((r) => r.name).join() !== want) wrong.push(`ログフィルターを「${word}」で探した: ${w.rows.map((r) => r.name).join()}（${want} のはず）`);
        }
        // 小見出しに当たったら、その下の行をすべて出す
        await page.fill("#lgQuery", "Claude Code");
        await page.waitForTimeout(100);
        const cc = await logLook();
        if (cc.count !== "13 件" || cc.subs.join() !== "Claude Code") wrong.push(`ログフィルターを小見出しで探した: ${cc.count} ${cc.subs.join()}`);
        await page.fill("#lgQuery", "");
      });

      // Bash の行からカスタムフィルターへ行って「‹」で戻ると、探すフィールドの語と一覧とスクロールを残し、読み直しは裏でする
      await check("ログフィルターに戻る", async () => {
        await page.fill("#lgQuery", "a");
        await page.waitForTimeout(100);
        const top = await page.evaluate(() => { const b = document.getElementById("lgBody"); b.scrollTop = 200; return b.scrollTop; });
        const before = (await calls("list_log_filter")).length;
        await page.evaluate(() => { window.__lgSlow = 800; document.querySelector("[data-lg-cmd]").click(); });
        await page.waitForSelector("#lfText");
        await page.waitForTimeout(200);
        await page.click("#lfBack");
        await page.waitForSelector("#lgBody .lgrow");
        await page.waitForTimeout(150);
        const v = await page.evaluate(() => ({ q: document.getElementById("lgQuery").value, top: document.getElementById("lgBody").scrollTop, loading: !!document.querySelector("#lgBody .rempty") }));
        if (v.q !== "a" || Math.abs(v.top - top) > 1 || v.loading) wrong.push(`ログフィルターに戻る: ${JSON.stringify(v)}（語 a・スクロール ${top} のはず）`);
        await page.waitForFunction((n) => window.__lfCalls.filter((x) => x.tool === "list_log_filter").length > n, before, { timeout: 3000 }).catch(() => wrong.push("ログフィルターに戻る: 裏で読み直さない"));
        await page.evaluate(() => { window.__lgSlow = 0; });
        await page.fill("#lgQuery", "");
      });

      // ログフィルターからカスタムフィルターへ移るたびに読み直し、前の打ちかけを捨てる
      await check("打ちかけを捨てる", async () => {
        await page.click("[data-lg-cmd]");
        await page.waitForSelector("#lfText");
        await page.focus("#lfText");
        await page.keyboard.press("Control+End");
        await page.keyboard.type("# 打ちかけ");
        await page.click("#lfBack");
        await page.waitForSelector("#lgBody .lgrow");
        await page.evaluate((text) => { window.__lf = { ...window.__lf, text: `${text}# 新しい\n` }; }, CUSTOM);
        await page.click("[data-lg-cmd]");
        await page.waitForSelector("#lfText");
        await page.waitForFunction(() => document.getElementById("lfText").value.endsWith("# 新しい\n"), null, { timeout: 3000 }).catch(() => {});
        const v = await look();
        if (v.value !== `${CUSTOM}# 新しい\n` || !v.save) wrong.push(`打ちかけを捨てる: 入力欄が ${JSON.stringify(v.value.slice(-24))}・保存 ${v.save ? "押せない" : "押せる"}`);
        await page.evaluate((text) => { window.__lf = { ...window.__lf, text }; }, CUSTOM);
        await page.click("#lfBack");
        await page.waitForSelector("#lgBody .lgrow");
      });

      // カスタムフィルターの保存が、ログフィルターに戻った後で断られたら、通知を出す
      await check("戻った後の保存の失敗", async () => {
        await page.click("[data-lg-cmd]");
        await page.waitForSelector("#lfText");
        await page.waitForTimeout(200);
        await page.focus("#lfText");
        await page.keyboard.press("Control+End");
        await page.keyboard.type("# 保存");
        await page.evaluate(() => { window.__lfSaveHold = true; window.__lfSaveFail = { code: "conflict", message: "filter.md を書けません" }; });
        await page.click("#lfSave");
        await page.click("#lfBack");
        await page.waitForSelector("#lgBody .lgrow");
        await page.evaluate(() => window.__lfSaveRelease());
        await page.waitForFunction(() => document.querySelector("#toasts")?.textContent.includes("filter.md を書けません"), null, { timeout: 3000 }).catch(() => wrong.push("戻った後の保存の失敗:知らせが出ない"));
        await page.evaluate(() => { window.__lfSaveFail = null; });
        await page.waitForFunction(() => !document.querySelector("#toasts .toast"), null, { timeout: 6000 });
      });

      // Bash の行を押すとコマンドフィルターの画面へ移り、「‹」でログフィルターに戻る
      await check("Bash の行", async () => {
        await page.click('[data-lg-cmd]');
        await page.waitForSelector("#lfText");
        await page.waitForTimeout(250);
        const layer = await page.evaluate(() => history.state?.den?.layer);
        if (layer !== "filter") wrong.push(`Bash の行: 層が ${layer}`);
        await page.click("#lfBack");
        await page.waitForSelector("#lgBody .lgrow");
        await page.waitForTimeout(300);
        const v = await logLook();
        if (v.layer !== "logfilter") wrong.push(`Bash の行: 「‹」で戻ると層が ${v.layer}`);
        // ブラウザの戻るでも、ログフィルターに戻る
        await page.click('[data-lg-cmd]');
        await page.waitForSelector("#lfText");
        await page.waitForTimeout(250);
        await page.goBack();
        await page.waitForSelector("#lgBody .lgrow");
        await page.waitForTimeout(300);
      });
    }

    // Lg6・Lg7: 覚えている間は、探すフィールドの下に時計と「ツールとスキルの学習中…（あと n 時間）」
    await check("覚えている間", async () => {
      await page.evaluate(() => { window.__lg = { ...window.__lg, learned_at: Date.now() + 17.5 * 3_600_000, learning: true }; });
      await openLog();
      const v = await logLook();
      if (v.learn !== "ツールとスキルの学習中…（あと 18 時間）") wrong.push(`覚えている間: 文が違う ${v.learn}`);
      await noOver("覚えている間");
      await shoot("log-learning");
      await page.evaluate(() => { window.__lg = { ...window.__lg, learned_at: Date.now() - 3_600_000, learning: false }; });
      await page.click("#lgBack");
      await page.waitForFunction(() => !document.getElementById("lgFilter") && !history.state?.den?.layer);
    });

    /** 設定のメニューの項目 id を押す。並べられない幅では、開いている画面の上にドロワーを重ねて開く。 */
    const pickMenu = async (id) => {
      if (!(await page.evaluate(() => document.documentElement.classList.contains("den-dock")))) {
        await page.evaluate(() => {
          const b = document.createElement("button");
          b.dataset.openDrawer = "";
          document.body.append(b);
          b.click();
          b.remove();
        });
        await page.waitForSelector(".drawer.open");
        await page.waitForTimeout(300);
      }
      await page.click("#acctbtn");
      await page.waitForSelector("#acctmenu:not([hidden])");
      await page.click(`#${id}`);
      await page.waitForTimeout(400);
    };
    /** 「‹」で閉じると、層の残らない前の画面に戻るか。 */
    const closesClean = async (label) => {
      await page.click("#lgBack");
      await page.waitForTimeout(400);
      const v = await page.evaluate(() => ({ log: !!document.getElementById("lgFilter"), custom: !!document.getElementById("logFilter"), std: !!document.getElementById("stdFilter"), layer: history.state?.den?.layer ?? null }));
      if (v.log || v.custom || v.std || v.layer) wrong.push(`${label}: 「‹」で閉じると ${JSON.stringify(v)}`);
    };

    // メニューから開いたコマンドフィルターの上で、メニューのログフィルターを選ぶと、ログフィルターに置き換わる（すぐ閉じない、古い画面を積まない）
    await check("カスタムフィルターからログフィルター", async () => {
      await pickMenu("openFilter");
      await page.waitForSelector("#lfText");
      await pickMenu("openLogFilter");
      const v = await logLook();
      if (!v.rows.length || v.layer !== "logfilter") wrong.push(`カスタムフィルターからログフィルター: 開いていない ${JSON.stringify({ rows: v.rows.length, layer: v.layer })}`);
      await closesClean("カスタムフィルターからログフィルター");
    });

    // 標準フィルターの上でメニューのログフィルターを選んでも、置き換わる
    await check("標準フィルターからログフィルター", async () => {
      await pickMenu("openFilter");
      await page.waitForSelector("#lfText");
      await page.click("#lfStd");
      await page.waitForSelector("#sfBody .sfrow");
      await page.waitForTimeout(200);
      await pickMenu("openLogFilter");
      const v = await logLook();
      if (!v.rows.length || v.layer !== "logfilter") wrong.push(`標準フィルターからログフィルター: 開いていない ${JSON.stringify({ rows: v.rows.length, layer: v.layer })}`);
      await closesClean("標準フィルターからログフィルター");
    });

    const good = errors.length === 0 && wrong.length === 0;
    if (!good) ok = false;
    console.log(`${good ? "ok  " : "FAIL"} logfilter ${width}px${wrong.length ? ` ${wrong.join("; ")}` : ""}${errors.length ? ` エラー: ${errors.join("; ")}` : ""}`);
    await context.close();
  }
  return ok;
}
