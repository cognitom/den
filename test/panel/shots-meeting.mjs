// 会議と共有のメモリの画面の撮影（shots-panel2-settings.mjs）と見本の書き出し・ガイド（shots-mock.mjs・shots-guide.mjs）が使う、
// 会議と共有のメモリのツールの代用品（fakeMeeting）と場面のデータ。
// den のコンソールのツール（get_meeting・set_meeting_frequency・step_memory_capacity・open_meeting・list_shared_memory・get_shared_memory・set_shared_memory_core）は、
// ページの中の代用品の den（fake-den.mjs）の前に、ここの代用品が答える。
// データは、見本（デザインキャンバスの「会議と共有の記憶（#645）」の Mt1〜Mt5）の会議の様子（MEETINGS）、共有のメモリの 6 件（ITEMS）と本文（TEXTS）、den の同梱ルール（RULES）。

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
export const ITEMS = [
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
export const USAGE = `${ITEMS.reduce((sum, i) => sum + i.index_chars, 0).toLocaleString("ja-JP")} 字 / ${ITEMS.length} 個`;
/** 項目の本文（get_shared_memory の text）。 */
export const TEXTS = {
  "result-first": "**返事は結果を先に書き、決めてほしいことは 1 つだけにする。**\n\n**Why:** スマホで読むことが多く、長い前置きは読み飛ばされる。\n\n**How to apply:** 結論 → 理由 1 行 → 選択肢（1. 2. で番号）。",
  "den-queue": "「要検討」は、利用者に言われたときに付ける。\n\nissue を立てずに PR だけで進めるときは、ドラフトの PR を作成する。",
};

/** 撮る大きさ。444 は見本と同じ（折りたたみ端末の閉じた形）、1440 は大きな画面（0.875 倍、ドロワーを並べる）。 */
export const MEETING_SIZES = [
  { width: 444, height: 858, options: { deviceScaleFactor: 2 } },
  { width: 1440, height: 960, options: { screen: { width: 1440, height: 960 }, deviceScaleFactor: 2, hasTouch: false } },
];
