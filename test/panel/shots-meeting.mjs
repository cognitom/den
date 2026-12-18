// 会議と共有のメモリの画面（設定のメニューの「会議と共有のメモリ」。panel/view-meeting.js）を撮って確かめる。shots.mjs から呼ぶ。
// 見本（デザインキャンバスの「会議と共有の記憶（#645）」の Mt1〜Mt5）の様子を、幅 444px で撮る。画像は meeting-444-<場面>.png。
//   menu（Mt1。設定のメニュー）・weekly（Mt2。頻度が毎週。メモリの容量いっぱいの見本 Cap1 も）・open（Mt3。項目を開いた）・running（Mt4。会議の間）・manual（Mt5 の頻度。手動で「今すぐ開く」）・core（項目の星を押してコアルールにした後。#1101）
//   capacity-under（Cap2。容量を下回っている）・rule-open（den のルールの行を開いた。#1304）
// 画面はカードの盤（地は --ground、段ごとの束は枠のない --card のカード）で、共有のメモリの下に den のルール（同梱ルール）を鍵のアイコンで並べる。
// 1440px（大きな画面。ドロワーを並べたまま右に開く）は weekly（Cap3）だけを、明るい画面と暗い画面（meeting-1440-weekly-dark.png）で撮る。
// den のコンソールのツール（get_meeting・set_meeting_frequency・step_memory_capacity・open_meeting・list_shared_memory・get_shared_memory・set_shared_memory_core）は、
// ページの中の代用品の den（fake-den.mjs）の前に、ここの代用品が答える。

/**
 * ブラウザの中で動く、会議と共有のメモリのツールの代用品。fake-den.mjs の __installDen を包み、ここのツールだけを答える（ほかは場面の代用品へ）。
 * 会議の様子は window.__mt（get_meeting の形。時刻は撮るときに今の時刻に直してある）、共有のメモリは window.__sm（items）と window.__smText（name ごとの本文）。
 * 呼んだものは window.__mtCalls に残す。window.__mtFail[tool] があれば、そのツールをその失敗で断る。
 */
export function fakeMeeting() {
  const TOOLS = ["get_meeting", "set_meeting_frequency", "step_memory_capacity", "open_meeting", "list_shared_memory", "get_shared_memory", "set_shared_memory_core", "delete_shared_memory"];
  window.__mtCalls = [];
  window.__mtFail = {};
  const DAY = 24 * 60 * 60_000;
  const nextOf = (m) => (m.frequency === "manual" || m.last_at === null ? null : m.last_at + { daily: 1, weekly: 7, monthly: 30 }[m.frequency] * DAY);
  async function answer(tool, input) {
    const fail = window.__mtFail[tool];
    if (fail) throw structuredClone(fail);
    const m = window.__mt;
    if (tool === "get_meeting") {
      // window.__mtSlow（ミリ秒）があれば、読んだときの様子を遅れて返す（古い読み込みが後から届く）
      const snap = structuredClone(m);
      if (window.__mtSlow) await new Promise((resolve) => setTimeout(resolve, window.__mtSlow));
      return snap;
    }
    if (tool === "set_meeting_frequency") {
      // window.__mtHold を立てている間はレスポンスを止め、window.__mtRelease() で返す
      if (window.__mtHold) await new Promise((resolve) => { window.__mtRelease = resolve; });
      m.frequency = input.frequency;
      m.next_at = nextOf(m);
      return structuredClone(m);
    }
    if (tool === "step_memory_capacity") {
      // window.__capHold を立てている間はレスポンスを止め、window.__capRelease() で返す。window.__capNoValue なら容量のない返事
      if (window.__capHold) await new Promise((resolve) => { window.__capRelease = resolve; });
      m.memory_capacity = Math.min(999, Math.max(0, m.memory_capacity + input.delta));
      if (window.__capNoValue) return { frequency: m.frequency };
      return structuredClone(m);
    }
    if (tool === "open_meeting") {
      if (m.running) throw { code: "tool_error", message: "会議中です" };
      m.running = { started_at: Date.now() };
      m.last_at = m.running.started_at;
      return structuredClone(m);
    }
    if (tool === "list_shared_memory") {
      // 字数を持たない項目（モックアップとガイドの場面）は、den と同じく MEMORY.md の行から数える
      const chars = (i) => [...`- [${i.title}](../_shared/${i.name}.md)${i.description ? ` — ${i.description}` : ""}`].length;
      // 同梱ルール（den のルール）は items に混ぜず bundled で返す（window.__smRules。なければ返さない、前のバージョンの den）
      const bundled = window.__smRules ? { bundled: structuredClone(window.__smRules).map((r) => ({ ...r, index_chars: chars(r) })) } : {};
      return { items: structuredClone(window.__sm).map((i) => ({ ...i, index_chars: i.index_chars ?? chars(i) })), ...bundled };
    }
    if (tool === "get_shared_memory") {
      const item = window.__sm.find((i) => i.name === input.name);
      const rule = (window.__smRules ?? []).find((r) => r.name === input.name);
      if (item) return { name: item.name, title: item.title, description: item.description, type: item.type, text: window.__smText[item.name] ?? "", bundled: false };
      if (rule) return { name: rule.name, title: rule.title, description: rule.description, type: null, text: window.__smText[rule.name] ?? "", bundled: true };
      throw { code: "tool_error", message: "ありません" };
    }
    if (tool === "set_shared_memory_core") {
      const item = window.__sm.find((i) => i.name === input.name);
      item.core = input.core;
      return { name: item.name, core: item.core };
    }
    throw { code: "tool_error", message: `${tool} は使わない` };
  }
  // ホームのリビジョン。会議の始まりと終わりで den は人格の一覧のリビジョンを上げる。window.__bumpHome() で上げて送る
  window.__homeRev = 1;
  window.__bumpHome = () => {
    window.__homeRev += 1;
    window.__push();
  };
  const install = window.__installDen;
  window.__installDen = (den) => install({
    ...den,
    home: () => ({ started: 1, events: 0, event_edits: 0, work: 0, personas: window.__homeRev, working: 0 }),
    call(tool, input, signal) {
      if (!TOOLS.includes(tool)) return den.call(tool, input, signal);
      window.__mtCalls.push({ tool, input });
      return answer(tool, input);
    },
  });
}

const MIN = 60_000, D = 24 * 60 * MIN;
/** 会議の様子。時刻は撮るときの今からのずれ。 */
export const MEETINGS = {
  // メモリの容量は、見本の 6 件でいっぱい
  weekly: { frequency: "weekly", last_at: -3 * D, next_at: 4 * D, running: null, last_result: { finished_at: -3 * D + 40 * MIN, added: 3, restored: 1, removed: 0 }, memory_capacity: 6 },
  manual: { frequency: "manual", last_at: -3 * D, next_at: null, running: null, last_result: { finished_at: -3 * D + 40 * MIN, added: 3, restored: 1, removed: 0 }, memory_capacity: 6 },
  fresh: { frequency: "manual", last_at: null, next_at: null, running: null, last_result: null, memory_capacity: 80 },
};
/** MEMORY.md の行（den の indexLine）の字数。 */
const indexChars = (i) => [...`- [${i.title}](../_shared/${i.name}.md)${i.description ? ` — ${i.description}` : ""}`].length;
/** 共有のメモリ（見本の 6 件）。作った時刻の新しい順。core はコアルール。 */
const ITEMS = [
  { name: "result-first", title: "結果を先に、短く言い切る", description: "返事は結論から書き、決めてほしいことは 1 つにする", type: "feedback", created_at: -3 * D, updated_at: -3 * D, from: { repo: "den", persona: "den--デザイン" }, core: true },
  { name: "numbered-options", title: "選択肢に番号を付ける", description: "案を並べて聞くときは 1. 2. 3. で", type: "feedback", created_at: -3 * D, updated_at: -3 * D, from: { repo: "den", persona: "den--調査担当" }, core: false },
  { name: "expand-acronyms", title: "アルファベットの略語は開く", description: "初めて出すときに PAT (personal access token) のように", type: "feedback", created_at: -10 * D, updated_at: -10 * D, from: { repo: "gone-repo", persona: "gone-repo--いない" }, core: false },
  { name: "phone-first", title: "スマホで読む前提", description: "Android の Claude アプリで読むことが多い。返事は短めに", type: "user", created_at: -10 * D, updated_at: -10 * D, from: null, core: true },
  { name: "no-disclaimers", title: "確かめていない、を毎回書かない", description: "送信の様子や見張りの断りを返事に書かない", type: "feedback", created_at: -17 * D, updated_at: -17 * D, from: { repo: "den", persona: "den" }, core: false },
  { name: "markdown-links", title: "URL は Markdown のリンクで", description: "全角の括弧に URL を直付けするとリンクが壊れる", type: null, created_at: -17 * D, updated_at: -17 * D, from: null, core: false },
].map((i) => ({ ...i, index_chars: indexChars(i) }));
/** den の同梱ルール（list_shared_memory の bundled。見本の 3 件）。見出しの右端の数には入れない。 */
export const RULES = [
  { name: "den-review", title: "レビューとマージ", description: "PR や変更をレビューする前と、PR をマージする前に読む" },
  { name: "den-questions", title: "質問・承認・連絡の細部", description: "勧める案のある質問を登録するとき、承認を断られたときに読む" },
  { name: "den-queue", title: "issue の段階とキュー", description: "「要検討」を付け外しするとき、PR だけで進めるときに読む" },
];
/** 見出しの右端（全部の項目の字数の合計と数）。 */
const USAGE = `${ITEMS.reduce((sum, i) => sum + i.index_chars, 0).toLocaleString("ja-JP")} 字 / ${ITEMS.length} 個`;
/** 「重要」の印（icons.js の TAG_PATHS.important）の形。 */
const STAR_D = "M8 2l1.8 3.9 4.2.5-3.1 2.9.8 4.2L8 11.4l-3.7 2.1.8-4.2L2 6.4l4.2-.5z";
const TEXTS = {
  "result-first": "**返事は結果を先に書き、決めてほしいことは 1 つだけにする。**\n\n**Why:** スマホで読むことが多く、長い前置きは読み飛ばされる。\n\n**How to apply:** 結論 → 理由 1 行 → 選択肢（1. 2. で番号）。",
  "den-queue": "「要検討」は、利用者に言われたときに付ける。\n\nissue を立てずに PR だけで進めるときは、ドラフトの PR を作成する。",
};

/** 撮る幅。444 は見本と同じ（折りたたみ端末の閉じた形）、1440 は大きな画面（0.875 倍、ドロワーを並べる）。 */
const SIZES = [
  { width: 444, height: 858, options: { deviceScaleFactor: 2 }, all: true },
  { width: 1440, height: 960, options: { screen: { width: 1440, height: 960 }, deviceScaleFactor: 2, hasTouch: false }, all: false },
];
/** 撮る幅の一覧（shots.mjs が幅ごとに分けて同時に撮る）。 */
export const MEETING_WIDTHS = SIZES.map((s) => s.width);

/**
 * 会議と共有のメモリの画面を撮って確かめる。scene は人格を出す場面（scenes.mjs の normalScene）、addStub は場面の代用品の den を入れる関数。
 * width を渡せば、その幅だけを撮る。違う点を出し、1 つでもあれば false を返す。
 */
export async function meetingShots({ browser, scene, pageOf, addStub, out, width: only }) {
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
    await addStub(page, { scope: scene.scope, payloads: scene.payloads, storage: scene.storage, client: scene.client }, () => page.addInitScript(fakeMeeting));
    await page.goto(pageOf(scene), { waitUntil: "load" });
    await page.waitForSelector("#drawer .nvitem", { state: "attached" });
    await page.evaluate(() => document.fonts.ready);
    const shoot = async (what) => {
      await page.mouse.move(0, 0);
      await page.screenshot({ path: `${out}/meeting-${width}-${what}.png`, animations: "disabled" });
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
    const calls = () => page.evaluate(() => window.__mtCalls.filter((c) => !["get_meeting", "list_shared_memory", "get_shared_memory"].includes(c.tool)));
    /** 会議の様子を key のものに、共有のメモリを見本の 6 件にする（時刻は今からのずれを今の時刻に直す）。 */
    const setData = (key) => page.evaluate(({ m, items, texts, rules }) => {
      const now = Date.now();
      const t = (v) => (v === null ? null : now + v);
      window.__mt = { ...m, last_at: t(m.last_at), next_at: t(m.next_at), running: m.running && { started_at: t(m.running.started_at) }, last_result: m.last_result && { ...m.last_result, finished_at: t(m.last_result.finished_at) } };
      window.__sm = items.map((i) => ({ ...i, created_at: t(i.created_at), updated_at: t(i.updated_at) }));
      window.__smText = texts;
      window.__smRules = rules;
      window.__mtCalls = [];
      window.__mtFail = {};
    }, { m: MEETINGS[key], items: ITEMS, texts: TEXTS, rules: RULES });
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
    /** 設定のメニューの「会議と共有のメモリ」で開く。開いていれば「‹」で閉じてから開き直す（読み直す）。 */
    const openMeeting = async () => {
      if (await page.$("#meetingBack")) {
        await page.click("#meetingBack");
        await page.waitForFunction(() => !document.getElementById("meeting") && !history.state?.den?.layer);
        await page.waitForTimeout(150);
      }
      await openMenu();
      await page.click("#openMeeting");
      await page.waitForSelector("#meetingFreq");
      await page.waitForSelector("#smList .smrow");
      await page.waitForTimeout(250);
    };
    /** 画面の今の様子。 */
    const look = () => page.evaluate(() => {
      const text = (sel) => document.querySelector(sel)?.textContent.replace(/\s+/g, " ").trim() ?? null;
      const segs = [...document.querySelectorAll("#meetingFreq .mtseg")];
      const on = segs.find((s) => s.getAttribute("aria-checked") === "true");
      const rows = [...document.querySelectorAll("#smList .smrow")];
      const opened = document.querySelector("#smList .smopen");
      return {
        title: text("#meeting .rtitle"),
        secs: [...document.querySelectorAll("#meeting .ssec")].map((h) => [...h.childNodes].filter((n) => n.nodeType !== Node.COMMENT_NODE).map((n) => n.textContent.trim()).filter(Boolean).join(" ")),
        segs: segs.map((s) => s.textContent.trim()),
        freq: on ? on.textContent.trim() : null,
        segDisabled: segs.every((s) => s.disabled),
        segBg: on ? getComputedStyle(on).backgroundColor : null,
        freqOpacity: getComputedStyle(document.getElementById("meetingFreq")).opacity,
        accent: window.__color("--accent"),
        pick: window.__color("--pick"),
        last: text("#meetingLast > .sval"),
        lastSub: text("#meetingLast .ssub"),
        next: text("#meetingNextRow > .sval"),
        openNow: !!document.getElementById("meetingOpenNow"),
        openNowRight: (() => {
          const b = document.getElementById("meetingOpenNow");
          const row = document.getElementById("meetingNextRow");
          return b && row ? Math.round(row.getBoundingClientRect().right - b.getBoundingClientRect().right) : null;
        })(),
        running: document.getElementById("meetingRunning") ? [...document.querySelectorAll("#meetingRunning > span:not(.zspin)")].map((s) => s.textContent.trim()).join(" ") : null,
        spin: !!document.querySelector("#meetingRunning .zspin"),
        capName: text("#meetingCapRow .sname"),
        cap: text("#meetingCapValue"),
        capLast: document.getElementById("meetingCapRow")?.parentElement?.lastElementChild?.id ?? null,
        capBox: (() => {
          const box = document.getElementById("meetingCap");
          if (!box) return null;
          const steps = [...box.querySelectorAll(".mtstep")].map((b) => Math.round(b.getBoundingClientRect().width));
          return { height: Math.round(box.getBoundingClientRect().height), steps, labels: [...box.querySelectorAll(".mtstep")].map((b) => b.getAttribute("aria-label")) };
        })(),
        usage: text("#smUsage"),
        items: rows.map((r) => r.querySelector(".sft").textContent.trim()),
        descs: rows.map((r) => r.querySelector(".smd")?.textContent.trim() ?? null),
        cores: rows.map((r) => r.querySelector(".smstar")?.getAttribute("aria-pressed") === "true"),
        // 星の形（★ は塗り、☆ は線）・色・大きさ。iconbtn か
        stars: rows.map((r) => {
          const b = r.querySelector(".smstar");
          const s = b?.querySelector("svg");
          const p = s?.querySelector("path");
          return b && s && p ? { iconbtn: b.classList.contains("iconbtn"), d: p.getAttribute("d"), fill: p.getAttribute("fill"), color: getComputedStyle(b).color, size: `${Math.round(s.getBoundingClientRect().width)}x${Math.round(s.getBoundingClientRect().height)}` } : null;
        }),
        muted: window.__color("--muted"),
        faded: rows.map((r) => getComputedStyle(r.querySelector(".sftx")).opacity !== "1"),
        oneLine: rows.every((r) => { const d = r.querySelector(".smd"); return !d || d.getBoundingClientRect().height < 24; }),
        expanded: rows.map((r) => r.querySelector(".sfhit").getAttribute("aria-expanded") === "true"),
        openAfter: opened ? opened.previousElementSibling?.dataset.smName ?? null : null,
        meta: text("#smList .smmeta"),
        body: opened ? [...opened.querySelectorAll(".smmd p")].map((p) => p.textContent.trim()) : null,
        bold: opened ? opened.querySelectorAll(".smmd b").length : 0,
        foot: text("#meeting .snote"),
        // den のルール。タイトルと要点、右端は鍵のアイコン（星はない）
        rules: [...document.querySelectorAll("#smRules .smrow")].map((r) => ({
          title: r.querySelector(".sft").textContent.trim(), desc: r.querySelector(".smd")?.textContent.trim() ?? null,
          lock: !!r.querySelector(".smlock svg rect"), star: !!r.querySelector(".smstar"), lockColor: getComputedStyle(r.querySelector(".smlock") ?? r).color,
          expanded: r.querySelector(".sfhit").getAttribute("aria-expanded") === "true",
        })),
        ruleBody: [...document.querySelectorAll("#smRules .smopen .smmd p")].map((p) => p.textContent.trim()),
        // カードの盤。地は --ground、ヘッダーの下に線はなく、束は枠のない --card のカード（角 --card-r、左右 12px）。カードの中の行に線はない
        board: (() => {
          const view = document.getElementById("meeting");
          const vr = view.getBoundingClientRect();
          const head = getComputedStyle(document.getElementById("meetingHead"));
          const cards = ["#meeting .scard", "#smList", "#smRules"].map((s) => document.querySelector(s)).filter(Boolean);
          const rootStyle = getComputedStyle(document.documentElement);
          return {
            ground: getComputedStyle(document.body).backgroundColor === window.__color("--ground"),
            headLine: head.borderBottomStyle !== "none" && parseFloat(head.borderBottomWidth) > 0,
            cards: cards.map((c) => {
              const s = getComputedStyle(c);
              const r = c.getBoundingClientRect();
              return {
                bg: s.backgroundColor === window.__color("--card"), border: s.borderTopStyle !== "none" && parseFloat(s.borderTopWidth) > 0,
                radius: s.borderTopLeftRadius === rootStyle.getPropertyValue("--card-r").trim(), left: Math.round(r.left - vr.left),
              };
            }),
            lines: [...document.querySelectorAll("#meeting :is(.scard, #smList, #smRules) > *")].filter((el) => ["Top", "Bottom"].some((k) => getComputedStyle(el)[`border${k}Style`] !== "none" && parseFloat(getComputedStyle(el)[`border${k}Width`]) > 0)).map((el) => el.id || el.className),
          };
        })(),
        toast: text("#toasts"),
        status: !!document.querySelector("#statusbar *"),
        over: [document.documentElement, document.getElementById("meetingBody")].filter((el) => el && el.scrollWidth - el.clientWidth > 0).map((el) => el.id || el.tagName),
      };
    });
    const expect = (label, v, want) => {
      for (const [k, w] of Object.entries(want)) {
        if (JSON.stringify(v[k]) !== JSON.stringify(w)) wrong.push(`${label}: ${k} が ${JSON.stringify(v[k])}（${JSON.stringify(w)} のはず）`);
      }
      if (v.over.length) wrong.push(`${label}: 横スクロール ${v.over.join(", ")}`);
    };
    const TITLES = ITEMS.map((i) => i.title);
    /** den のルールの行（鍵のアイコン、星はない、閉じている）。色は撮るときに --muted と比べる。 */
    const RULE_ROWS = RULES.map((r) => ({ title: r.title, desc: r.description, lock: true, star: false }));
    /** den のルールの行を見る。鍵は --muted。 */
    const checkRules = (label, v, open = null) => {
      const got = v.rules.map(({ title, desc, lock, star }) => ({ title, desc, lock, star }));
      if (JSON.stringify(got) !== JSON.stringify(RULE_ROWS)) wrong.push(`${label}: den のルールが違う ${JSON.stringify(got)}`);
      if (v.rules.some((r) => r.lockColor !== v.muted)) wrong.push(`${label}: 鍵が --muted でない ${v.rules.map((r) => r.lockColor).join()}`);
      const expanded = RULES.map((r) => r.name === open);
      if (JSON.stringify(v.rules.map((r) => r.expanded)) !== JSON.stringify(expanded)) wrong.push(`${label}: den のルールの開き方が違う ${JSON.stringify(v.rules.map((r) => r.expanded))}`);
    };
    /** カードの盤。地は --ground、ヘッダーの下に線はない。3 つの束は枠のない --card のカード（角 --card-r、左に 12px）で、中の行に線はない。 */
    const checkBoard = (label, v) => {
      const b = v.board;
      if (!b.ground || b.headLine) wrong.push(`${label}: カードの盤でない ${JSON.stringify({ ground: b.ground, headLine: b.headLine })}`);
      // 大きな画面は 0.875 倍に縮めるので、左のあきは小さな画面でだけ見る
      const want = { bg: true, border: false, radius: true, ...(size.all ? { left: 12 } : {}) };
      b.cards.forEach((c, n) => {
        const got = Object.fromEntries(Object.keys(want).map((k) => [k, c[k]]));
        if (JSON.stringify(got) !== JSON.stringify(want)) wrong.push(`${label}: ${n + 1} 枚目のカードが違う ${JSON.stringify(got)}`);
      });
      if (b.cards.length !== 3) wrong.push(`${label}: カードが ${b.cards.length} 枚`);
      if (b.lines.length) wrong.push(`${label}: カードの中の行に線 ${b.lines.join(", ")}`);
    };
    /** 星が、コアルールなら --accent の塗り、ほかは --muted の線で、「重要」の印と同じ形か。大きさ（22px）は小さな画面でだけ見る（大きな画面は 0.875 倍に縮める）。 */
    const checkStars = (label, v) => {
      v.stars.forEach((s, n) => {
        const core = v.cores[n];
        const want = { iconbtn: true, d: STAR_D, fill: core ? "currentColor" : "none", color: core ? v.accent : v.muted, ...(size.all ? { size: "22x22" } : {}) };
        const got = s && Object.fromEntries(Object.keys(want).map((k) => [k, s[k]]));
        if (JSON.stringify(got) !== JSON.stringify(want)) wrong.push(`${label}: ${n + 1} 行目の星が違う ${JSON.stringify(got)}（${JSON.stringify(want)} のはず）`);
      });
    };
    const DATE_TIME = /^\d{1,2}\/\d{1,2} \d{1,2}:\d{2}$/;

    // Mt1: 設定のメニューの「コマンドフィルター」の下に「会議と共有のメモリ」（吹き出しのアイコン）
    if (size.all) {
      await check("メニュー", async () => {
        await openMenu();
        const items = await page.$$eval("#acctmenu > *", (els) => els.map((el) => (el.getAttribute("role") === "separator" ? "--" : el.textContent.trim())));
        if (items.join() !== "ログアウト,--,保存とバックアップ,ログフィルター,コマンドフィルター,会議と共有のメモリ") wrong.push(`メニューの項目が違う: ${items.join()}`);
        const icon = await page.$eval("#openMeeting svg", (s) => ({ size: `${Math.round(s.getBoundingClientRect().width)}x${Math.round(s.getBoundingClientRect().height)}`, path: s.querySelector("path")?.getAttribute("d") ?? null }));
        if (icon.size !== "16x16" || !icon.path?.startsWith("M2.5 4a1 1 0 0 1 1-1h9")) wrong.push(`「会議と共有のメモリ」のアイコンが 16px の吹き出しでない: ${JSON.stringify(icon)}`);
        await shoot("menu");
        await page.keyboard.press("Escape");
        if (await page.$(".drawer.open")) {
          await page.keyboard.press("Escape");
          await page.waitForTimeout(300);
        }
      });
    }

    // Mt2: 頻度が毎週。前回の日時と結果、次回の目安。共有のメモリはタイトルと要点の 1 行、右端に星（★ がコアルール）。薄く出す行はない
    await check("毎週", async () => {
      await setData("weekly");
      await openMeeting();
      const v = await look();
      expect("毎週", v, {
        // 共有のメモリの見出しの数は共有のメモリだけを数え、den のルールの見出しには数を出さない。囲みの下の但し書きはない
        title: "会議と共有のメモリ", secs: ["会議", `共有のメモリ ${USAGE}`, "den のルール"], segs: ["手動", "毎日", "毎週", "毎月"], freq: "毎週", segDisabled: false, freqOpacity: "1",
        lastSub: "足した 3・戻した 1・消した 0", openNow: false, running: null, items: TITLES, descs: ITEMS.map((i) => i.description),
        cores: ITEMS.map((i) => i.core), faded: ITEMS.map(() => false), oneLine: true, expanded: ITEMS.map(() => false), foot: null, status: false,
        // 「会議」の段の最後に「メモリの容量」（− と ＋ は幅 44px、枠は高さ 40px）
        capName: "メモリの容量", cap: "6", capLast: "meetingCapRow", usage: USAGE,
      });
      checkStars("毎週", v);
      checkRules("毎週", v);
      checkBoard("毎週", v);
      // 大きな画面は 0.875 倍に縮めるので、小さな画面でだけ大きさを見る
      if (size.all) expect("毎週", v, { capBox: { height: 40, steps: [44, 44], labels: ["減らす", "増やす"] } });
      if (!DATE_TIME.test(v.last ?? "")) wrong.push(`毎週: 前回が日時でない ${v.last}`);
      if (!/^\d{1,2}\/\d{1,2} ごろ$/.test(v.next ?? "")) wrong.push(`毎週: 次回が「M/D ごろ」でない ${v.next}`);
      if (v.segBg !== v.pick) wrong.push(`毎週: 選んだ頻度が --pick の地でない ${v.segBg}`);
      const focused = await page.evaluate(() => document.activeElement?.id);
      if (focused !== "meetingBack") wrong.push(`開いたら「‹」にフォーカスしない: ${focused}`);
      if (!size.all) {
        const d = await page.evaluate(() => ({ left: document.getElementById("meeting").getBoundingClientRect().left, right: document.getElementById("drawer").getBoundingClientRect().right }));
        if (Math.abs(d.left - d.right) > 1) wrong.push(`ドロワーの右に開いていない: ${d.left} ${d.right}`);
      }
      // 開くたびに get_meeting と list_shared_memory を読む。delete_shared_memory は使わない
      const read = await page.evaluate(() => window.__mtCalls.map((c) => c.tool));
      if (!read.includes("get_meeting") || !read.includes("list_shared_memory")) wrong.push(`毎週: 開いても読まない ${read.join()}`);
      await shoot("weekly");
      await shootDark("weekly");
    });

    if (size.all) {
      // Cap2: ＋ と − で容量を 1 ずつ替える（容量を下回っている形を撮る）
      await check("メモリの容量", async () => {
        await page.evaluate(() => { window.__mtCalls = []; });
        await page.click('[data-meeting-cap="1"]');
        await page.waitForFunction(() => document.getElementById("meetingCapValue")?.textContent.trim() === "7");
        await page.waitForTimeout(150);
        const c = await calls();
        if (JSON.stringify(c) !== JSON.stringify([{ tool: "step_memory_capacity", input: { delta: 1 } }])) wrong.push(`容量を上げる: 呼び出しが違う ${JSON.stringify(c)}`);
        const v = await look();
        // 状態の文や色、警告は出さない（見出しの右端の数は替わらない）
        expect("容量を上げる", v, { cap: "7", usage: USAGE });
        if (v.toast) wrong.push(`容量を上げる: 知らせを出した ${v.toast}`);
        await shoot("capacity-under");
        // 開き直しても、den の容量のまま
        await openMeeting();
        expect("容量を開き直す", await look(), { cap: "7" });
        await page.click('[data-meeting-cap="-1"]');
        await page.waitForFunction(() => document.getElementById("meetingCapValue")?.textContent.trim() === "6" && window.__mt.memory_capacity === 6);
      });

      // 星を押しても、容量は替わらない（コアルールの項目も容量に数える）
      await check("星を押しても容量は替わらない", async () => {
        await page.click('[data-sm-core="no-disclaimers"]');
        await page.waitForFunction(() => document.querySelector('[data-sm-core="no-disclaimers"]')?.getAttribute("aria-pressed") === "true");
        await page.waitForTimeout(150);
        expect("星を押しても容量は替わらない", await look(), { cap: "6", usage: USAGE });
        await page.click('[data-sm-core="no-disclaimers"]');
        await page.waitForFunction(() => document.querySelector('[data-sm-core="no-disclaimers"]')?.getAttribute("aria-pressed") === "false");
      });

      // 返事に容量がなければ、送り続けずにやめて知らせ、読み直す
      await check("容量のない返事", async () => {
        await page.evaluate(() => { window.__capNoValue = true; window.__mtCalls = []; });
        await page.click('[data-meeting-cap="1"]');
        await page.waitForTimeout(600);
        const steps = (await calls()).filter((c) => c.tool === "step_memory_capacity").length;
        if (steps !== 1) wrong.push(`容量のない返事: step_memory_capacity を ${steps} 回送った`);
        const v = await look();
        if (!v.toast) wrong.push("容量のない返事: 知らせを出さない");
        // 読み直した den の容量を出す
        expect("容量のない返事", v, { cap: "7" });
        await page.evaluate(() => { window.__capNoValue = false; });
      });

      // Mt3: 項目を押すと、その場で下に開き、種類・元の人格・上げた日と内容を出す。もう一度押すと閉じる
      await check("項目を開く", async () => {
        await page.click('[data-sm-row="result-first"]');
        await page.waitForSelector("#smList .smmd b");
        const v = await look();
        expect("項目を開く", v, {
          expanded: ITEMS.map((i) => i.name === "result-first"), openAfter: "result-first", bold: 3,
          body: ["返事は結果を先に書き、決めてほしいことは 1 つだけにする。", "Why: スマホで読むことが多く、長い前置きは読み飛ばされる。", "How to apply: 結論 → 理由 1 行 → 選択肢（1. 2. で番号）。"],
        });
        if (!/^指摘 · 🦊 den\/デザイン から · \d{1,2}\/\d{1,2} に上げた$/.test(v.meta ?? "")) wrong.push(`項目を開く: 種類・元の人格・上げた日が違う ${v.meta}`);
        await shoot("open");
        // 一覧にいない人格から上げた項目は、リポジトリの短縮名を出す。元の分からない項目は、種類と上げた日だけ
        await page.click('[data-sm-row="expand-acronyms"]');
        await page.waitForFunction(() => document.querySelector("#smList .smopen")?.previousElementSibling?.dataset.smName === "expand-acronyms");
        const w = await look();
        if (!/^指摘 · gone-repo から · /.test(w.meta ?? "")) wrong.push(`一覧にいない人格: ${w.meta}`);
        await page.click('[data-sm-row="phone-first"]');
        await page.waitForFunction(() => document.querySelector("#smList .smopen")?.previousElementSibling?.dataset.smName === "phone-first");
        const x = await look();
        if (!/^利用者 · \d{1,2}\/\d{1,2} に上げた$/.test(x.meta ?? "")) wrong.push(`元の分からない項目: ${x.meta}`);
        await page.click('[data-sm-row="phone-first"]');
        const y = await look();
        if (y.expanded.some(Boolean) || y.openAfter) wrong.push("もう一度押しても閉じない");
      });

      // den のルールの行も、押すとその場で下に本文を開く（種類・元の人格・上げた日はない）。もう一度押すと閉じる
      await check("den のルールを開く", async () => {
        await page.click('[data-sm-row="rule:den-queue"]');
        await page.waitForSelector("#smRules .smopen .smmd p");
        const v = await look();
        checkRules("den のルールを開く", v, "den-queue");
        expect("den のルールを開く", v, { expanded: ITEMS.map(() => false), ruleBody: ["「要検討」は、利用者に言われたときに付ける。", "issue を立てずに PR だけで進めるときは、ドラフトの PR を作成する。"] });
        if (await page.$("#smRules .smmeta")) wrong.push("den のルールを開く: 種類・元の人格・上げた日の行を出した");
        // 前の確かめの知らせを消し、開いた本文が見える所まで送ってから撮る
        await page.evaluate(() => {
          document.querySelectorAll("#toasts > *").forEach((t) => t.remove());
          document.querySelector("#smRules .smopen").scrollIntoView({ block: "end" });
        });
        await page.waitForTimeout(150);
        await shoot("rule-open");
        await page.click('[data-sm-row="rule:den-queue"]');
        checkRules("den のルールを閉じる", await look());
      });

      // 共有のメモリと同じ名前の den のルールがあっても、開くのは押した側の行だけ
      await check("同じ名前の den のルール", async () => {
        await page.evaluate((rules) => { window.__smRules = [...rules, { name: "result-first", title: "同じ名前のルール", description: "共有のメモリの項目と同じ名前" }]; }, RULES);
        try {
          await openMeeting();
          await page.click('[data-sm-row="result-first"]');
          await page.waitForSelector("#smList .smopen .smmd b");
          const v = await look();
          expect("同じ名前の den のルール", v, { expanded: ITEMS.map((i) => i.name === "result-first"), ruleBody: [] });
          if (v.rules.some((r) => r.expanded)) wrong.push("同じ名前の den のルール: 共有のメモリの項目を押すと den のルールも開いた");
          await page.click('[data-sm-row="rule:result-first"]');
          await page.waitForSelector("#smRules .smopen");
          const w = await look();
          if (w.expanded.some(Boolean) || !w.rules.at(-1).expanded) wrong.push("同じ名前の den のルール: den のルールを押すと共有のメモリの項目が開いたまま");
        } finally {
          await page.evaluate((rules) => { window.__smRules = rules; }, RULES);
        }
        await openMeeting();
      });

      // 同梱ルールを返さない den（前のバージョン）では、den のルールの段を出さない
      await check("den のルールがない", async () => {
        await page.evaluate(() => { window.__smRules = undefined; });
        try {
          await openMeeting();
          const v = await look();
          expect("den のルールがない", v, { secs: ["会議", `共有のメモリ ${USAGE}`], rules: [], usage: USAGE });
        } finally {
          await page.evaluate((rules) => { window.__smRules = rules; }, RULES);
        }
        await openMeeting();
      });

      // Mt5 の頻度: 手動にすると、次回の右に「今すぐ開く」
      await check("手動", async () => {
        await page.evaluate(() => { window.__mtCalls = []; });
        await page.click('[data-meeting-freq="manual"]');
        await page.waitForSelector("#meetingOpenNow");
        const v = await look();
        expect("手動", v, { freq: "手動", openNow: true, running: null });
        if (v.openNowRight === null || v.openNowRight > 17) wrong.push(`手動: 「今すぐ開く」が次回の行の右にない ${v.openNowRight}`);
        const c = await calls();
        if (JSON.stringify(c) !== JSON.stringify([{ tool: "set_meeting_frequency", input: { frequency: "manual" } }])) wrong.push(`手動: 呼び出しが違う ${JSON.stringify(c)}`);
        await shoot("manual");
        // 開き直しても、den の頻度（手動）で出す
        await openMeeting();
        const w = await look();
        expect("手動を開き直す", w, { freq: "手動", openNow: true });
      });

      // Mt4: 「今すぐ開く」で会議を開くと、次回の右に回るアイコンと「開いています」（始まってからの時間）。頻度は薄くして押せない
      await check("会議の間", async () => {
        await page.evaluate(() => { window.__mtCalls = []; });
        await page.click("#meetingOpenNow");
        await page.waitForSelector("#meetingRunning");
        const v = await look();
        expect("会議の間", v, { freq: "手動", segDisabled: true, freqOpacity: "0.5", openNow: false, running: "開いています 始まったところ", spin: true, lastSub: "足した 3・戻した 1・消した 0" });
        if (!DATE_TIME.test(v.last ?? "")) wrong.push(`会議の間: 前回が前の会議の日時でない ${v.last}`);
        const c = await calls();
        if (JSON.stringify(c) !== JSON.stringify([{ tool: "open_meeting", input: {} }])) wrong.push(`会議の間: 呼び出しが違う ${JSON.stringify(c)}`);
        // 始まってから 3 分たった形を撮る（den から読み直す）
        await page.evaluate(() => { window.__mt.running.started_at = Date.now() - 3 * 60_000; window.__mt.last_at = window.__mt.running.started_at; });
        await openMeeting();
        const w = await look();
        expect("会議の間を開き直す", w, { running: "開いています 3 分前から", segDisabled: true });
        await shoot("running");
        // 頻度を押しても呼ばない
        await page.evaluate(() => { window.__mtCalls = []; });
        await page.click('[data-meeting-freq="weekly"]', { force: true });
        await page.waitForTimeout(200);
        if ((await calls()).length) wrong.push("会議の間に頻度を替えた");
        // 会議が終わったら、ホームのリビジョンの通知で読み直す（前回は今の会議の日時と結果に替わる）
        await page.evaluate(() => {
          const m = window.__mt;
          m.running = null;
          m.last_result = { finished_at: Date.now(), added: 2, restored: 0, removed: 1 };
        });
        await bumpHome();
        await page.waitForFunction(() => !document.getElementById("meetingRunning"));
        const x = await look();
        expect("会議の後", x, { segDisabled: false, openNow: true, lastSub: "足した 2・戻した 0・消した 1" });
      });

      // 項目の ☆ を押すと ★ になってコアルールに入り、通知を出す。★ を押すと ☆ に戻って外れる
      await check("コアルールにする", async () => {
        await page.evaluate(() => { window.__mtCalls = []; });
        await page.click('[data-sm-core="numbered-options"]');
        await page.waitForFunction(() => document.querySelector('[data-sm-core="numbered-options"]')?.getAttribute("aria-pressed") === "true");
        await page.waitForTimeout(150);
        const v = await look();
        const cores = ITEMS.map((i) => i.core || i.name === "numbered-options");
        expect("コアルールにする", v, { cores, faded: ITEMS.map(() => false), expanded: ITEMS.map(() => false), usage: USAGE });
        checkStars("コアルールにする", v);
        if (!/「選択肢に番号を付ける」をコアルールにしました/.test(v.toast ?? "")) wrong.push(`コアルールにする: 知らせが違う ${v.toast}`);
        const c = await calls();
        if (JSON.stringify(c) !== JSON.stringify([{ tool: "set_shared_memory_core", input: { name: "numbered-options", core: true } }])) wrong.push(`コアルールにする: 呼び出しが違う ${JSON.stringify(c)}`);
        await shoot("core");
        // 開き直しても、den のコアルールのまま
        await openMeeting();
        const w = await look();
        expect("コアルールを開き直す", w, { cores });
        // コアルールから外す
        await page.evaluate(() => { window.__mtCalls = []; });
        await page.click('[data-sm-core="numbered-options"]');
        await page.waitForFunction(() => document.querySelector('[data-sm-core="numbered-options"]')?.getAttribute("aria-pressed") === "false");
        await page.waitForTimeout(150);
        const x = await look();
        expect("コアルールから外す", x, { cores: ITEMS.map((i) => i.core) });
        checkStars("コアルールから外す", x);
        if (!/「選択肢に番号を付ける」をコアルールから外しました/.test(x.toast ?? "")) wrong.push(`コアルールから外す: 知らせが違う ${x.toast}`);
        const c2 = await calls();
        if (JSON.stringify(c2) !== JSON.stringify([{ tool: "set_shared_memory_core", input: { name: "numbered-options", core: false } }])) wrong.push(`コアルールから外す: 呼び出しが違う ${JSON.stringify(c2)}`);
      });

      // 断られたら知らせて読み直す（星は den の様子に戻る）
      await check("断られた", async () => {
        await page.evaluate(() => { window.__mtFail = { set_shared_memory_core: { code: "tool_error", message: "書けません" } }; });
        await page.click('[data-sm-core="result-first"]');
        await page.waitForTimeout(400);
        const v = await look();
        if (v.cores[0] !== true) wrong.push("断られた: 星が ★ に戻らない");
        if (!/書けません/.test(v.toast ?? "")) wrong.push(`断られた: 知らせが違う ${v.toast}`);
        await page.evaluate(() => { window.__mtFail = {}; });
      });

      // まだ開いていない den。前回は「まだ開いていません」。会議を持たない den は理由と「読み直す」
      await check("まだ開いていない", async () => {
        await setData("fresh");
        await openMeeting();
        const v = await look();
        expect("まだ開いていない", v, { freq: "手動", last: "まだ開いていません", lastSub: null, openNow: true });
        await page.evaluate(() => { window.__mtFail = { get_meeting: { code: "tool_error", message: "会議を持たない den" } }; });
        await page.click("#meetingBack");
        await page.waitForFunction(() => !document.getElementById("meeting") && !history.state?.den?.layer);
        await openMenu();
        await page.click("#openMeeting");
        await page.waitForSelector("#meeting .rerr");
        const err = await page.$eval("#meeting .rerr", (el) => el.textContent.replace(/\s+/g, " ").trim());
        if (!/会議を持たない den/.test(err) || !/読み直す/.test(err)) wrong.push(`読めない: ${err}`);
        await page.evaluate(() => { window.__mtFail = {}; });
        await page.click("[data-meeting-retry]");
        await page.waitForSelector("#meetingFreq");
      });

      // 会議の間で前の結果がなければ「前の結果はありません」
      await check("前の結果がない会議の間", async () => {
        await page.evaluate(() => { window.__mt.running = { started_at: Date.now() }; window.__mt.last_at = window.__mt.running.started_at; });
        await openMeeting();
        const v = await look();
        expect("前の結果がない会議の間", v, { last: "前の結果はありません", lastSub: null, running: "開いています 始まったところ" });
        await page.evaluate(() => { window.__mt.running = null; });
        await openMeeting();
      });

      // 頻度を替える前に走っていた get_meeting が後から届いても、替えた頻度を古い頻度で上書きしない
      await check("古い読み込み", async () => {
        await page.evaluate(() => { window.__mtSlow = 600; });
        await bumpHome();
        await page.waitForTimeout(100);
        await page.click('[data-meeting-freq="weekly"]');
        await page.waitForFunction(() => document.querySelector('#meetingFreq [aria-checked="true"]')?.textContent.trim() === "毎週" && !document.querySelector("#meetingFreq[aria-busy]"));
        await page.waitForTimeout(900);
        const v = await look();
        expect("古い読み込み", v, { freq: "毎週" });
        await page.evaluate(() => { window.__mtSlow = 0; });
      });

      // 頻度を替えている間にホームのリビジョンが変わったら、替え終えた後に 1 回読み直す
      await check("替えている間の版", async () => {
        await page.evaluate(() => { window.__mtHold = true; });
        await page.click('[data-meeting-freq="daily"]');
        await page.waitForSelector("#meetingFreq[aria-busy]");
        await page.evaluate(() => { window.__sm[0].core = false; });
        await bumpHome();
        await page.waitForTimeout(200);
        await page.evaluate(() => { window.__mtHold = false; window.__mtRelease(); });
        await page.waitForFunction(() => document.querySelector('[data-sm-core="result-first"]')?.getAttribute("aria-pressed") === "false", null, { timeout: 3000 });
        const v = await look();
        expect("替えている間の版", v, { freq: "毎日" });
        await page.evaluate(() => { window.__sm[0].core = true; });
        await openMeeting();
      });

      // ほかの設定の画面と行き来する。開くともう一方を閉じ、「‹」で 1 回で前の画面に戻る
      await check("保存とバックアップと行き来", async () => {
        await drawerOver();
        await page.click("#acctbtn");
        await page.click("#openStore");
        await page.waitForSelector("#store");
        const v = await page.evaluate(() => ({ meeting: !!document.getElementById("meeting"), layer: history.state?.den?.layer ?? null }));
        if (v.meeting || v.layer !== "store") wrong.push(`保存とバックアップの画面に替わらない: ${JSON.stringify(v)}`);
        await page.click("#storeBack");
        await page.waitForTimeout(600);
        const w = await page.evaluate(() => ({ store: !!document.getElementById("store"), meeting: !!document.getElementById("meeting"), layer: history.state?.den?.layer ?? null }));
        if (w.store || w.meeting || w.layer) wrong.push(`「‹」で前の画面に戻らない: ${JSON.stringify(w)}`);
        // 保存とバックアップの画面から開いても同じ
        await openMenu();
        await page.click("#openStore");
        await page.waitForSelector("#store");
        await drawerOver();
        await page.click("#acctbtn");
        await page.click("#openMeeting");
        await page.waitForSelector("#meetingFreq");
        const x = await page.evaluate(() => ({ store: !!document.getElementById("store"), layer: history.state?.den?.layer ?? null }));
        if (x.store || x.layer !== "meeting") wrong.push(`会議と共有のメモリの画面に替わらない: ${JSON.stringify(x)}`);
        await page.click("#meetingBack");
        await page.waitForTimeout(600);
        const y = await page.evaluate(() => ({ store: !!document.getElementById("store"), meeting: !!document.getElementById("meeting"), layer: history.state?.den?.layer ?? null }));
        if (y.store || y.meeting || y.layer) wrong.push(`「‹」で前の画面に戻らない（保存とバックアップから）: ${JSON.stringify(y)}`);
      });

      // 戻るで閉じ、進むで開き直す
      await check("戻る・進む", async () => {
        await openMeeting();
        await page.goBack();
        await page.waitForFunction(() => !document.getElementById("meeting"));
        await page.goForward();
        await page.waitForSelector("#meetingFreq");
        await page.click("#meetingBack");
        await page.waitForFunction(() => !document.getElementById("meeting") && !history.state?.den?.layer);
      });
    }

    const good = errors.length === 0 && wrong.length === 0;
    if (!good) ok = false;
    console.log(`${good ? "ok  " : "FAIL"} meeting ${width}px${wrong.length ? ` ${wrong.join("; ")}` : ""}${errors.length ? ` エラー: ${errors.join("; ")}` : ""}`);
    await context.close();

    /** ホームのリビジョン（人格の一覧のリビジョン）を上げて送る。会議の始まりと終わりで den がするのと同じ。 */
    async function bumpHome() {
      await page.evaluate(() => window.__bumpHome());
    }
    /** 画面を開いたまま、ドロワーを重ねて開く（画面には「☰」がないので、開くアイコンのボタンを置いて押す）。 */
    async function drawerOver() {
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
  }
  return ok;
}
