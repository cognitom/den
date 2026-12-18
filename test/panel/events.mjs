// コンソールの動きを確かめる（操作、den とのやりとり、変化の通知）。見た目は shots.mjs で撮る。
// HTTP サーバーのページ（手元の serveWeb）で開き、コンソールの本物のインターフェース（panel/web-port.js）が呼ぶ /api と /api/events に、ページの中の代用品の den（fake-den.mjs と下の stub）か、serveWeb の answer が答える。
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { chromium } from "playwright";
import { fakeTransport } from "./fake-den.mjs";
import { LARGE_SCREEN, eventsOfTeam, membersScene, normalScene, railScene, recordScene, touchFirst } from "./scenes.mjs";
import { sceneAnswer, serveWeb } from "./web-page.mjs";
import { homeData, homeStub } from "./shots-home.mjs";
import { lineLook, oneLook, tailLook } from "./shots-members.mjs";

/** ページに代用品の den を入れる。先に本物のインターフェースが呼ぶ入口（fakeTransport）を置き、代用品（stub）がそこに den を入れる。 */
async function addStub(p) {
  await p.addInitScript(fakeTransport);
  await p.addInitScript(stub, { payloads: NORMAL.payloads });
}

const PANEL = { css: await readFile(resolve("panel/panel.css"), "utf8"), js: await readFile(resolve("dist/panel.js"), "utf8") };
const NORMAL = normalScene;
// 代用品のインターフェースで開くコンソールのページ。/api には答えるが、代用品のインターフェースは呼ばない
const SITE = await serveWeb({ css: PANEL.css, js: PANEL.js, answer: sceneAnswer(NORMAL.payloads) });
// リポジトリの画面のメンバーとイシュー
const PAGE = `${SITE.origin}/r/den?view=members`;
const ISSUES = `${SITE.origin}/r/den?view=issues`;
// メンバーの列の、メインの人格のメニューのボタン（「⌄」）
const PICK = '[id="personaPick-den"]';

/**
 * ブラウザの中で動く代用品の den。コンソールの本物のインターフェースが呼ぶ /api と /api/events に、ページの中で答える（fake-den.mjs の __installDen）。den の記録は sessionStorage に持ち、ページを読み直しても続く。
 * __add(n) で記録を足し、__lower(n) で n 件に置き換え、__poll() で den が変わったことを知らせる（変わった内容を送る）。
 */
function stub({ payloads }) {
  const load = (key, init) => JSON.parse(sessionStorage.getItem(key) ?? JSON.stringify(init));
  const save = (key, value) => sessionStorage.setItem(key, JSON.stringify(value));
  // __fresh を立てて読み直したら、前のページの呼び出しの記録を消す
  if (load("__fresh", false)) {
    save("__fresh", false);
    save("__calls", []);
  }
  const make = (seq) => ({ seq, at: Date.now() - 60_000, kind: "den", text: `出来事 ${seq}`, tags: ["den"], scope: "persona", persona: "den" });
  // den の記録。seq は den 全体の通し番号で、間にほかのリポジトリの記録が 2 件ずつ入る形に、3 ずつ飛ばす
  const add = (n) => {
    const den = load("__den", { events: [], seq: 0 });
    for (let i = 0; i < n; i++) den.events.unshift(make((den.seq += 3)));
    save("__den", den);
  };
  window.__add = add;
  // __lower(n) で、den の記録を全部消し、小さい seq から n 件足す
  window.__lower = (n) => {
    save("__den", { events: [], seq: 0 });
    add(n);
  };
  // __fail(n) で、次の n 回は変化の通知をつなぐのを断る（den に届かない）
  window.__fail = (n) => save("__fail", n);
  // __issues(n) で list_work の issue の数を変える
  window.__issues = (n) => save("__issues", n);
  // __laterSet([n, …]) で den の「要検討」のフラグを決める。__closing({ PR: issue }) で issue を閉じる PR を足す
  window.__laterSet = (list) => save("__later", list);
  window.__closing = (map) => save("__closing", map);
  window.__laterDelay = (ms) => save("__laterDelay", ms);
  window.__laterFail = (on) => save("__laterFail", on);
  // __externalSet([n, …]) で「外から」の issue を決める。accept_issue で外れる
  window.__externalSet = (list) => save("__external", list);
  // __queueSet({ 人格の id: [issue, …] }) で人格ごとの作業中の並び（受け持ち）を決める。advance_issue で末尾に足す
  window.__queueSet = (map) => save("__queues", map);
  window.__doneHang = (on) => save("__doneHang", on);
  window.__doneTitle = (title) => save("__doneTitle", title);
  window.__doneFree = () => { for (const free of (window.__doneStuck ?? []).splice(0)) free(); };
  window.__ownPulls = (map) => save("__ownPulls", map);
  window.__liaison = (v) => save("__liaison", v);
  // __patchPersona(id, patch) で、一覧のその人格を変える
  window.__patchPersona = (id, patch) => Object.assign(payloads.personas.find((x) => x.id === id), patch);
  // __dropPersona(id) で、人格を一覧から外す（おいとました）
  window.__dropPersona = (id) => {
    const i = payloads.personas.findIndex((x) => x.id === id);
    if (i >= 0) payloads.personas.splice(i, 1);
  };
  // __hide(true) でコンソールを隠し、__hide(false) で見せる（document.hidden と visibilitychange）
  Object.defineProperty(document, "hidden", { get: () => load("__hidden", false), configurable: true });
  window.__hide = (on) => {
    save("__hidden", on);
    document.dispatchEvent(new Event("visibilitychange"));
  };
  const calls = () => load("__calls", []);
  window.__calls = calls;
  // den の側のマージ権。__merge(id, merge) と set_merge で変わり、変わるたびにリビジョン rev を増やす。一覧と詳細はそのときの値を返す
  const setDenMerge = (id, m) => {
    const rev = load("__mergeRev", 100) + 1;
    save("__mergeRev", rev);
    const merge = { mode: m.mode, issues: m.mode === "issues" ? [...new Set(m.issues)].sort((a, b) => a - b) : [], rev };
    save("__merges", { ...load("__merges", {}), [id]: merge });
    return merge;
  };
  window.__merge = setDenMerge;
  // __mergeDelay(ms) で set_merge が返るまでの時間を、__mergeFail(true) で set_merge の失敗を決める（人格の id を渡すと、その人格の set_merge だけ失敗する）
  window.__mergeDelay = (ms) => save("__mergeDelay", ms);
  window.__mergeFail = (on) => save("__mergeFail", on);
  // add_issue・remove_issue は、den の今の値に 1 件足す・外す（src/manager.ts の mergeStep と同じルール）
  const stepped = (input) => {
    const now = load("__merges", {})[input.id] ?? payloads.personas.find((x) => x.id === input.id)?.merge ?? { mode: "none", issues: [] };
    const issues = now.mode === "issues" ? now.issues : [];
    if (input.add_issue !== undefined) return { mode: "issues", issues: [...issues, input.add_issue] };
    if (now.mode !== "issues" || !issues.includes(input.remove_issue)) return now;
    const rest = issues.filter((n) => n !== input.remove_issue);
    return rest.length ? { mode: "issues", issues: rest } : { mode: "none", issues: [] };
  };
  const withMerge = (p) => p && { ...p, merge: load("__merges", {})[p.id] ?? p.merge };
  // den のリビジョン。events は記録の一番新しい seq、work は __rev。personas は __bump(key) で増やす
  const versions = () => {
    const den = load("__den", { events: [], seq: 0 });
    const v = load("__versions", { started: 1000, personas: 1 });
    return { started: v.started, personas: v.personas, events: den.events[0]?.seq ?? 0, work: load("__rev", 1), event_edits: 0 };
  };
  window.__bump = (key) => {
    const v = load("__versions", { started: 1000, personas: 1 });
    save("__versions", { ...v, [key]: v[key] + 1 });
  };
  // quiet なら呼び出しに残さない（den が変化の通知で送る内容を読むとき）
  const payloadOf = (tool, input, quiet = false) => {
    if (!quiet) save("__calls", [...calls(), { tool, input }]);
    // 人格のメニューの「近日の記録」が読む。前のセッションはない
    if (tool === "get_persona") return { ...withMerge(payloads.personas.find((x) => x.id === input.id)), sessions: [] };
    if (tool === "list_work") {
      const marked = load("__later", []);
      const outside = load("__external", []);
      const queues = load("__queues", {});
      const ownerOf = (n) => {
        for (const [id, list] of Object.entries(queues)) if (list.includes(n)) return { owner: { id, name: id.replace("--", "/") }, position: list.indexOf(n) + 1 };
        return { owner: null, position: null };
      };
      const issues = Array.from({ length: load("__issues", 60) },(_, i) => ({ number: i + 1, title: `issue ${i + 1}`, url: null, labels: [], assignees: [], updated_at: Date.now() - i * 60_000, later: marked.includes(i + 1), external: outside.includes(i + 1), author: outside.includes(i + 1) ? `visitor-${i + 1}` : null, working: [], ...ownerOf(i + 1) }));
      // __closing({ PR の番号: issue の番号 }) で、その issue を閉じる open な PR を足す
      const pulls = Object.entries(load("__closing", {})).map(([pr, n]) => ({
        number: Number(pr), title: `PR ${pr}`, state: "open", url: null, branch: `fix/${pr}`, closes: [{ repo: "example/den", number: n, url: "" }], cross_repository: false, created_at: 0, updated_at: Date.now(), merged_at: null, closed_at: null,
        owner: null, position: null, working: [], trusted: true,
      }));
      // __ownPulls({ PR の番号: 信頼するアカウントが立てたか }) で、どの issue も閉じない open な PR を足す。__queueSet の並びに入れれば作業中に入る（#723）
      for (const [pr, trusted] of Object.entries(load("__ownPulls", {}))) {
        const n = Number(pr);
        pulls.push({
          number: n, title: `PR ${pr}`, state: "open", url: null, branch: `feat/${pr}`, closes: [], cross_repository: false, created_at: 0, updated_at: Date.now(), merged_at: null, closed_at: null,
          working: [], trusted, ...ownerOf(n),
        });
      }
      return { repo: "den", repo_full: "example/den", work_rev: load("__rev", 1), issues_at: Date.now(), pulls_at: Date.now(), issues, queues, pulls };
    }
    // リポジトリ 1 つ分の記録。__add・__lower で足した den の記録を返す
    if (tool === "list_repo_timeline") {
      const { started, events, event_edits } = versions();
      const matched = input.repo === "den" ? load("__den", { events: [] }).events.filter((e) => input.before === undefined || e.seq < input.before) : [];
      const limit = input.limit ?? 100;
      return { repo: input.repo, events: matched.slice(0, limit), more: matched.length > limit, versions: { started, events, event_edits } };
    }
    // __rev(n) で list_personas の daemon.work_rev（このリポジトリの issue と PR のリビジョン）を変える
    if (tool === "list_personas") {
      const v = versions();
      const work_rev = { den: v.work, other: 7 };
      // __liaison(state) で daemon.liaison を決める（null は連絡係を持たない den）。決めなければ載せない
      const liaison = sessionStorage.getItem("__liaison") === null ? {} : { liaison: load("__liaison", null) };
      // __rounds（{ issue の番号: 回 }）を決めた試しだけ、レビューの指摘を持つ den にする
      const findings = window.__rounds ? { findings_rev: { den: 1 } } : {};
      return { ...payloads, personas: payloads.personas.map(withMerge), daemon: { ...payloads.daemon, ...liaison, ...findings, started_at: v.started, work_rev, versions: { personas: v.personas } } };
    }
    if (tool === "list_findings") return { repo: input.repo, repo_full: `example/${input.repo}`, issue: input.issue, rounds: window.__rounds?.[input.issue] ?? [], findings_rev: 1 };
    // 番号で引いたイシュー 1 件。__logs[番号] を決めた試しだけ答え、ほかは not_found
    if (tool === "get_issue_log") {
      const item = window.__logs?.[input.issue];
      if (!item) throw { code: "not_found", message: `#${input.issue} が見つかりません` };
      const matched = item.events.filter((e) => input.before === undefined || e.seq < input.before);
      const limit = input.limit ?? 20;
      return { repo: input.repo, repo_full: `example/${input.repo}`, issue: input.issue, kind: "issue", url: null, owner: null, working: [], closed_at: null, state_reason: null, pull_state: null, draft: false, pulls: [], questions: [], findings: [], ...item, events: matched.slice(0, limit), events_more: matched.length > limit };
    }
    // __issueBody(n) を決めた試しでは、get_issue にその答えを返す
    if (tool === "get_issue" && window.__issueBody) return window.__issueBody(input.issue);
    return payloads;
  };
  window.__rev =(n) => save("__rev", n);
  window.__homeRev = (v) => save("__homeRev", v);
  // __poll() で、den が変わったことを知らせる（つないでいる変化の通知に、変わった内容だけを送る）
  window.__poll = () => setTimeout(() => window.__push(), 0);
  window.__refuse = (on) => save("__refuse", on);
  window.__installDen({
    beat: Number(window.DEN_TEST_BEAT) || 300,
    log: (entry) => save("__calls", [...calls(), entry]),
    read: (tool, input) => payloadOf(tool, input, true),
    versions,
    // ホームのリビジョン。__homeRev(v) で変える（決めなければ null のまま）
    home: () => load("__homeRev", null),
    // __fail(n) で、次の n 回はつなぐのを断る（den に届かない）
    open: () => {
      // __refuse(true) の間は、つなぐのを 4xx で断る（つなぎ直しても通らない失敗）
      if (load("__refuse", false)) return { status: 400, body: { error: "invalid", message: "つなげません（試し）" } };
      const fail = load("__fail", 0);
      if (fail <= 0) return null;
      save("__fail", fail - 1);
      return { status: 503, body: { error: "server_unavailable", message: "届きません" } };
    },
    call: async (tool, input) => {
      const payload = await call(tool, input);
      // 書き換えるツールの後は、den が変わった内容を送る
      if (["set_merge", "set_later", "accept_issue", "advance_issue", "turn_on", "turn_off", "retire", "split"].includes(tool)) window.__poll();
      return payload;
    },
  });
  async function call(tool, input) {
    {
      // 閉じた issue は __doneTitle の 1 件だけ（__doneItems を決めた試しでは、その並び）。__doneHang(true) の間に来た読み込みは固まり、__doneFree() で来たときの答えを返す（遅れて届く）
      if (tool === "list_closed_issues") {
        save("__calls", [...calls(), { tool, input }]);
        const issue = { number: 70, kind: "issue", title: load("__doneTitle", "初め"), closed_at: Date.now() - 60_000, state_reason: "completed", pull_state: null, owner: null, pulls: [] };
        const answer = { repo: input.repo, repo_full: `example/${input.repo}`, work_rev: load("__rev", 1), issues: window.__doneItems ?? [issue], more: false };
        if (load("__doneHang", false)) await new Promise((r) => { (window.__doneStuck ??= []).push(r); });
        return answer;
      }
      // __logHang に番号を入れている間に来た get_issue_log は固まり、__logFree() で来たときの答えを返す（遅れて届く）
      if (tool === "get_issue_log" && window.__logHang === input.issue) {
        const answer = structuredClone(payloadOf(tool, input));
        await new Promise((r) => { window.__logFree = r; });
        return answer;
      }
      if (tool === "set_merge") {
        save("__calls", [...calls(), { tool, input }]);
        if (load("__mergeDelay", 0)) await new Promise((r) => setTimeout(r, load("__mergeDelay", 0)));
        const fail = load("__mergeFail", false);
        if (fail === true || fail === input.id) throw { code: "tool_error", message: "マージ権を変えられません（試し）" };
        const step = input.add_issue !== undefined || input.remove_issue !== undefined;
        return setDenMerge(input.id, step ? stepped(input) : input);
      }
      // set_later は「要検討」のフラグ（__later）を付け外しし、変わったら list_work のリビジョン（__rev）を上げる。__laterDelay(ms) で返るまでの時間を、__laterFail(true) で失敗を決める
      if (tool === "set_later") {
        save("__calls", [...calls(), { tool, input }]);
        if (load("__laterDelay", 0)) await new Promise((r) => setTimeout(r, load("__laterDelay", 0)));
        if (load("__laterFail", false)) throw { code: "tool_error", message: "「要検討」を変えられません（試し）" };
        const was = load("__later", []);
        const next = input.later ? [...new Set([...was, input.issue])] : was.filter((n) => n !== input.issue);
        if (next.length !== was.length) {
          save("__later", next);
          save("__rev", load("__rev", 1) + 1);
        }
        return { repo: "den", repo_full: "example/den", issue: input.issue, later: input.later, work_rev: load("__rev", 1) };
      }
      // accept_issue は「外から」（__external）と「要検討」のフラグを外し、list_work のリビジョンを上げる。返るまでの時間と失敗は set_later と同じく __laterDelay・__laterFail で決める
      if (tool === "accept_issue") {
        save("__calls", [...calls(), { tool, input }]);
        if (load("__laterDelay", 0)) await new Promise((r) => setTimeout(r, load("__laterDelay", 0)));
        if (load("__laterFail", false)) throw { code: "tool_error", message: "受け入れられません（試し）" };
        save("__external", load("__external", []).filter((n) => n !== input.issue));
        save("__later", load("__later", []).filter((n) => n !== input.issue));
        save("__rev", load("__rev", 1) + 1);
        return { repo: "den", repo_full: "example/den", issue: input.issue, later: false, work_rev: load("__rev", 1) };
      }
      // advance_issue は persona の人格の作業中の末尾に入れ、list_work のリビジョンを上げる。返るまでの時間と失敗は set_later と同じく __laterDelay・__laterFail で決める
      if (tool === "advance_issue") {
        save("__calls", [...calls(), { tool, input }]);
        if (load("__laterDelay", 0)) await new Promise((r) => setTimeout(r, load("__laterDelay", 0)));
        if (load("__laterFail", false)) throw { code: "tool_error", message: "作業中に入れられません（試し）" };
        const queues = load("__queues", {});
        const list = [...(queues[input.persona] ?? []), input.issue];
        save("__queues", { ...queues, [input.persona]: list });
        save("__rev", load("__rev", 1) + 1);
        return { repo: "den", repo_full: "example/den", issue: input.issue, persona: { id: input.persona, name: input.persona.replace("--", "/") }, position: list.length, work_rev: load("__rev", 1) };
      }
      // request_review はフラグもリビジョンも変えず、頼んだ人格を返す。返るまでの時間と失敗は set_later と同じく __laterDelay・__laterFail で決める
      if (tool === "request_review") {
        save("__calls", [...calls(), { tool, input }]);
        if (load("__laterDelay", 0)) await new Promise((r) => setTimeout(r, load("__laterDelay", 0)));
        if (load("__laterFail", false)) throw { code: "tool_error", message: "検討を頼めません（試し）" };
        return { repo: "den", repo_full: "example/den", issue: input.issue, persona: { id: "den--w1", name: "den/デザイン" } };
      }
      return payloadOf(tool, input);
    }
  }
}

const browser = touchFirst(await chromium.launch());
const errors = [];
let failed = false;

function report(name, wrong) {
  const ok = !wrong.length && !errors.length;
  if (!ok) failed = true;
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${wrong.length ? ` ${wrong.join("; ")}` : ""}${errors.length ? ` エラー: ${errors.splice(0).join("; ")}` : ""}`);
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 150));

// 担当を増やすシートと、メインの人格のメニュー。1 人ずつ出す幅の、下のタブの右端の「＋」と、メンバーの列の見出しから開く
{
  const wrong = [];
  const ctx = await browser.newContext({ viewport: { width: 700, height: 800 } });
  const page = await ctx.newPage();
  page.on("pageerror", (error) => errors.push(error.message));
  await addStub(page);
  await page.goto(PAGE, { waitUntil: "load" });
  await page.waitForSelector(PICK);
  // 列をスクロールできる長さにする（後ろでスクロールしないことを確かめる）
  const FLOW = '[data-col="den"] .mflow';
  await page.evaluate(() => { window.__add(100); window.__poll(); });
  await page.waitForFunction((sel) => document.querySelectorAll(`${sel} .ev`).length >= 50, FLOW);
  await settle();
  const look = () => page.evaluate(() => ({
    open: !!document.getElementById("splitSheet"),
    menu: !!document.getElementById("personaMenu"),
    focused: document.activeElement?.id ?? null,
    inert: document.querySelector(".layout").inert,
  }));
  // 下のタブの右端の「＋」でシートを開く
  const openSheet = async () => {
    await page.click("#memberAdd");
    await page.waitForSelector("#splitSheet");
  };
  const closed = async (how) => {
    await page.waitForTimeout(50);
    const s = await look();
    if (s.open || s.inert) wrong.push(`${how}で閉じない: ${JSON.stringify(s)}`);
    else if (s.focused !== "memberAdd") wrong.push(`${how}で閉じた後、「＋」にフォーカスが戻らない: ${s.focused}`);
  };
  const calls = async (n) => (await page.evaluate(() => window.__calls())).slice(n).filter((c) => ["turn_off", "turn_on", "split", "retire", "ask_nap"].includes(c.tool));
  // 「＋」で開く。フォームの名前のフィールドにフォーカスし、後ろは押せない
  await openSheet();
  let s = await look();
  if (s.menu || s.focused !== "splitName" || !s.inert) wrong.push(`開いた形が違う: ${JSON.stringify(s)}`);
  // 開いている間は、暗い所の上でホイールを回しても、後ろの流れはスクロールしない
  const top0 = await page.$eval(FLOW, (el) => el.scrollTop);
  await page.mouse.move(20, 120);
  await page.mouse.wheel(0, -600);
  await settle();
  if ((await page.$eval(FLOW, (el) => el.scrollTop)) !== top0) wrong.push("シートを開いている間に後ろの流れがスクロールした");
  // ×・暗い所・「キャンセル」・Esc で閉じる
  await page.click("#sheetClose");
  await closed("×");
  await openSheet();
  await page.mouse.click(20, 20);
  await closed("暗い所を押すの");
  await openSheet();
  await page.click("[data-split-cancel]");
  await closed("「キャンセル」");
  await openSheet();
  await page.keyboard.press("Escape");
  await closed("Esc");
  // 書きかけの名前は、閉じても残る
  await openSheet();
  await page.keyboard.type("テスト");
  await page.click("#sheetClose");
  await openSheet();
  if ((await page.$eval("#splitName", (el) => el.value)) !== "テスト") wrong.push("閉じて開き直すと、書きかけの名前が消える");
  // シートで担当を増やす。引き継ぎ元は最初「なし」で、from を送らない。増やせたらシートを閉じ、書きかけを消す
  let n = (await page.evaluate(() => window.__calls())).length;
  if ((await page.$eval("#splitFrom .fv", (el) => el.textContent)) !== "なし") wrong.push("引き継ぎ元が最初から「なし」でない");
  await page.keyboard.type("担当");
  await page.click('#splitForm button[type="submit"]');
  await page.waitForSelector("#toasts .toast");
  const got = (await calls(n)).map((c) => `${c.tool} ${JSON.stringify(c.input)}`);
  if (got.join() !== `split {"repo":"den","name":"テスト担当"}`) wrong.push(`引き継ぎ元が「なし」のシートの「担当を増やす」の呼び方が違う（from を付けない）: ${got.join(" / ")}`);
  await closed("増やした後");
  await openSheet();
  if ((await page.$eval("#splitName", (el) => el.value)) !== "") wrong.push("増やした後も、書きかけの名前が残る");
  // 引き継ぎ元を選んで増やす。split に from（引き継ぎ元の id）を付け、レスポンスを待たずにシートを閉じ、「「<名前>」を増やします。<引き継ぎ元> に日記を頼みました」と知らせる
  await page.keyboard.type("日記担当");
  await page.click("#splitFrom");
  await page.click('#splitFromMenu [data-from="den--調査担当"]');
  const note = await page.$eval("#splitNote", (el) => el.textContent);
  if (note !== "🦊 調査担当 に日記を頼み、その日記を読んで始めます。担当への指示は、起動後にアプリから送ります。") wrong.push(`引き継ぎ元を選んだ添え書きが違う: ${note}`);
  n = (await page.evaluate(() => window.__calls())).length;
  await page.click('#splitForm button[type="submit"]');
  await closed("引き継ぎ元から増やすとき、すぐ");
  await page.waitForFunction(() => [...document.querySelectorAll("#toasts .toast")].some((el) => el.textContent === "「日記担当」を増やします。調査担当 に日記を頼みました"), null, { timeout: 5000 }).catch(() => wrong.push("引き継ぎ元から増やしても「「日記担当」を増やします。調査担当 に日記を頼みました」と知らせない"));
  const fromGot = (await calls(n)).map((c) => `${c.tool} ${JSON.stringify(c.input)}`);
  if (fromGot.join() !== `split {"repo":"den","name":"日記担当","from":"den--調査担当"}`) wrong.push(`引き継ぎ元を選んだシートの「担当を増やす」の呼び方が違う（from を付ける）: ${fromGot.join(" / ")}`);
  await openSheet();
  const after = await page.evaluate(() => ({ name: document.getElementById("splitName").value, from: document.querySelector("#splitFrom .fv").textContent }));
  if (after.name !== "" || after.from !== "なし") wrong.push(`引き継ぎ元から増やした後も、書きかけの名前か引き継ぎ元が残る: ${JSON.stringify(after)}`);
  await page.keyboard.press("Escape");
  await closed("増やした後の Esc");
  // 人格のメニューの「オンにする」「オフにする」は、自分を操作する。押したらメニューを閉じる
  await page.evaluate(() => { window.__patchPersona("den", { state: "online" }); window.__poll(); });
  await settle();
  n = (await page.evaluate(() => window.__calls())).length;
  await page.click(PICK);
  const items = await page.$$eval("#personaMenu > [role='menuitem']", (els) => els.map((el) => el.textContent.trim()));
  // 「モデル」は右に今の指定（指定なしは「既定」）、「絞り込み」は右に今の絞り込みを並べる
  if (items.join() !== "チャットを開く,近日の記録,モデル既定,絞り込みすべて,ひと眠り,オフにする") wrong.push(`オンラインのメインの人格のメニューが違う: ${items.join()}`);
  // 「ひと眠り」は確かめずに ask_nap を呼び、メニューを閉じて知らせる
  await page.click("#pact-ask_nap");
  await page.waitForFunction(() => [...document.querySelectorAll("#toasts .toast")].some((el) => el.textContent.includes("den に、ひと眠りの声をかけました")), null, { timeout: 5000 }).catch(() => wrong.push("「ひと眠り」を押しても「den に、ひと眠りの声をかけました」と知らせない"));
  const nap = (await calls(n)).map((c) => `${c.tool} ${JSON.stringify(c.input)}`);
  if (nap.join() !== 'ask_nap {"id":"den"}') wrong.push(`人格のメニューの「ひと眠り」の呼び方が違う: ${nap.join(" / ")}`);
  if ((await look()).menu) wrong.push("「ひと眠り」を押しても、メニューが閉じない");
  await settle();
  n = (await page.evaluate(() => window.__calls())).length;
  await page.click(PICK);
  await page.click("#pact-turn_off");
  await page.waitForFunction(() => [...document.querySelectorAll("#toasts .toast")].some((el) => el.textContent.includes("をオフにしました")));
  const own = (await calls(n)).map((c) => `${c.tool} ${JSON.stringify(c.input)}`);
  if (own.join() !== 'turn_off {"id":"den"}') wrong.push(`人格のメニューの「オフにする」の呼び方が違う: ${own.join(" / ")}`);
  if ((await look()).menu) wrong.push("人格のメニューの項目を押しても、メニューが閉じない");
  // オフラインとエラーの人格のメニューは「オンにする」で、押すと自分をオンにする（turn_on）
  for (const st of ["offline", "error"]) {
    await page.evaluate((st) => { window.__patchPersona("den", { state: st }); window.__poll(); }, st);
    await settle();
    n = (await page.evaluate(() => window.__calls())).length;
    await page.click(PICK);
    const off = await page.$$eval("#personaMenu > [role='menuitem']", (els) => els.map((el) => el.textContent.trim()));
    if (off.join() !== "チャットを開く,近日の記録,モデル既定,絞り込みすべて,オンにする") wrong.push(`${st} のメインの人格のメニューが違う: ${off.join()}`);
    await page.click("#pact-turn_on");
    await page.waitForFunction((k) => window.__calls().length > k, n);
    await settle();
    const on = (await calls(n)).map((c) => `${c.tool} ${JSON.stringify(c.input)}`);
    if (on.join() !== 'turn_on {"id":"den"}') wrong.push(`${st} の人格のメニューの「オンにする」の呼び方が違う: ${on.join(" / ")}`);
    if ((await look()).menu) wrong.push(`${st} の人格の「オンにする」を押しても、メニューが閉じない`);
  }
  // 開いたままリポジトリのメインが一覧から外れたら（シートを描けない）、閉じた形に戻す。一覧に戻ったら、また「＋」から開ける
  await openSheet();
  await page.evaluate(() => { window.__patchPersona("den", { id: "den-gone" }); window.__poll(); });
  await settle();
  s = await page.evaluate(() => ({ open: !!document.getElementById("splitSheet"), inert: document.querySelector(".layout").inert }));
  if (s.open || s.inert) wrong.push(`表示中の人格が一覧から外れても、シートを閉じた形に戻さない: ${JSON.stringify(s)}`);
  await page.evaluate(() => { window.__patchPersona("den-gone", { id: "den" }); window.__poll(); });
  await page.waitForSelector(PICK);
  await settle();
  await openSheet();
  if (!(await look()).open) wrong.push("一覧に戻った後に、「＋」からシートを開けない");
  await page.keyboard.press("Escape");
  await closed("一覧に戻った後の Esc");
  await ctx.close();
  report("メンバーの列: 下のタブの右端の「＋」で担当を増やすシートが開き、×・暗い所・「キャンセル」・Esc・増やせたときに閉じる。開いている間は後ろがスクロールしない。シートの担当を増やすと、人格のメニューのオフにする・オンにする（エラーの人格も）は、今までと同じに呼ぶ。オンラインの人格の「ひと眠り」は確かめずに ask_nap を呼ぶ", wrong);
}
// イシューの一覧のマージ権（#1252）。ヘッダーの鍵で設定に入り、キューの行のスイッチで、受け持ちの人格のマージ権に set_merge で付け外しする
{
  const wrong = [];
  // #1〜#8 は den のキュー、#9 は調査担当のキュー、#10 はイシュー。全部が画面に収まる高さにする
  const sctx = await browser.newContext({ viewport: { width: 360, height: 1500 } });
  const sp = await sctx.newPage();
  sp.on("pageerror", (error) => errors.push(error.message));
  await addStub(sp);
  await sp.goto(ISSUES, { waitUntil: "load" });
  // 調査担当が #3 を持つ
  await sp.evaluate(() => { window.__issues(10); window.__queueSet({ den: [1, 2, 3, 4, 5, 6, 7, 8], "den--調査担当": [9] }); window.__merge("den--調査担当", { mode: "issues", issues: [3] }); });
  await sp.goto(ISSUES, { waitUntil: "load" });
  await sp.waitForSelector("#repoIssues [data-issue='10']");
  await sp.waitForTimeout(200);
  const LI = (n) => `#repoIssues li:has([data-issue="${n}"])`;
  const SWT = (n) => `${LI(n)} [role="switch"]`;
  const row = (n) => sp.evaluate((sel) => {
    const li = document.querySelector(sel);
    const b = li.querySelector('[role="switch"]');
    return { on: b?.getAttribute("aria-checked") ?? null, disabled: b?.getAttribute("aria-disabled") === "true", key: li.querySelectorAll(".wwho.merge").length, inert: li.inert, link: !!li.querySelector("a.ext") };
  }, LI(n));
  // den の側の、メインのマージ権の今の値
  const mode = () => sp.evaluate(() => JSON.parse(sessionStorage.getItem("__merges")).den?.mode ?? "none");
  const merges = async () => (await sp.evaluate(() => window.__calls())).filter((c) => c.tool === "set_merge").map((c) => c.input);
  const settle = () => sp.waitForFunction(() => !document.querySelector("#repoIssues [role='switch'][aria-busy='true']"));
  const press = async (n) => { await sp.click(SWT(n)); await settle(); await sp.waitForTimeout(100); };

  // ふだんは、誰かが持つ行に鍵のバッジ。行のスイッチはない
  let s = await row(3);
  if (s.key !== 1 || s.on !== null || (await row(1)).key) wrong.push(`ふだんの行の鍵かスイッチが違う: ${JSON.stringify(s)}`);
  // 鍵で設定に入る。キューの行（ほかの人格のキューも）にスイッチ、ほかの行は押せない。鍵のバッジと ↗ は出さない
  await sp.click("#mergeEdit");
  await sp.waitForSelector("#mergeEditDone");
  if ((await sp.evaluate(() => document.activeElement?.id)) !== "mergeEditDone") wrong.push("設定に入った後のフォーカスが「完了」にない");
  s = await row(3);
  if (s.on !== "false" || s.key || s.link) wrong.push(`設定中の、ほかの担当が持つ行が違う: ${JSON.stringify(s)}`);
  if ((await row(9)).on !== "false" || !(await row(10)).inert || (await row(10)).on !== null) wrong.push(`設定中のほかのキューかイシューの行が違う: ${JSON.stringify([await row(9), await row(10)])}`);
  // 「なし」から付ける: その issue だけの「イシュー」にする。押している間は押せない
  await sp.evaluate(() => window.__mergeDelay(300));
  await sp.click(SWT(2));
  if (!(await row(2)).disabled) wrong.push("押している間にスイッチを押せる");
  await settle();
  await sp.waitForTimeout(100);
  if (JSON.stringify(await merges()) !== JSON.stringify([{ id: "den", add_issue: 2 }])) wrong.push(`「なし」から付けたときの送り方が違う: ${JSON.stringify(await merges())}`);
  if ((await row(2)).on !== "true" || (await mode()) !== "issues") wrong.push(`付けた後のスイッチか切り替えが違う: ${JSON.stringify(await row(2))} ${await mode()}`);
  await sp.evaluate(() => window.__mergeDelay(0));
  // もう一度押すと外す。0 件になったら「なし」に戻る
  await press(2);
  if (JSON.stringify((await merges()).at(-1)) !== JSON.stringify({ id: "den", remove_issue: 2 })) wrong.push(`外すときの送り方が違う: ${JSON.stringify((await merges()).at(-1))}`);
  if ((await row(2)).on !== "false" || (await mode()) !== "none") wrong.push(`外した後にスイッチが残るか「なし」に戻らない: ${(await row(2)).on} ${await mode()}`);
  // ほかの担当が持つ issue も、受け持ちの人格に足すだけ（相手からは外さない）
  const before = (await merges()).length;
  await press(3);
  if (JSON.stringify((await merges()).slice(before)) !== JSON.stringify([{ id: "den", add_issue: 3 }])) wrong.push(`ほかの担当が持つ issue の送り方が違う: ${JSON.stringify((await merges()).slice(before))}`);
  // ほかの人格のキューの行は、その人格のマージ権
  await press(9);
  if (JSON.stringify((await merges()).at(-1)) !== JSON.stringify({ id: "den--調査担当", add_issue: 9 })) wrong.push(`ほかの人格のキューの送り方が違う: ${JSON.stringify((await merges()).at(-1))}`);
  // 「すべて」の人格の行は、オンで押せない
  await sp.evaluate(() => { window.__merge("den", { mode: "all", issues: [] }); window.__poll(); });
  await sp.waitForFunction((sel) => document.querySelector(sel)?.getAttribute("aria-checked") === "true", SWT(6), { timeout: 2000 }).catch(() => {});
  s = await row(6);
  if (s.on !== "true" || !s.disabled) wrong.push(`「すべて」の行のスイッチが違う: ${JSON.stringify(s)}`);
  // 失敗したら通知を出し、スイッチは今の値のまま
  await sp.evaluate(() => { window.__merge("den", { mode: "issues", issues: [] }); window.__mergeFail(true); window.__poll(); });
  await sp.waitForFunction((sel) => document.querySelector(sel)?.getAttribute("aria-disabled") !== "true", SWT(7), { timeout: 2000 }).catch(() => {});
  await press(7);
  await sp.waitForSelector("#toasts .toast", { timeout: 2000 }).catch(() => wrong.push("失敗しても知らせを出さない"));
  if ((await row(7)).on !== "false") wrong.push(`失敗した後のスイッチが違う: ${JSON.stringify(await row(7))}`);
  await sp.evaluate(() => window.__mergeFail(false));
  // 「完了」で戻る。鍵のバッジと ↗ が戻り、行を押せる
  await sp.click("#mergeEditDone");
  await sp.waitForSelector("#mergeEdit");
  s = await row(10);
  if (s.inert || s.on !== null || (await row(3)).key !== 1) wrong.push(`「完了」の後の行が違う: ${JSON.stringify([s, await row(3)])}`);
  // 「外から」のシートの項目に進むで着いたら、設定を終える（シートを重ねない）
  await sp.evaluate(() => { window.__externalSet([10]); window.__poll(); });
  await sp.waitForSelector("#extOpen");
  await sp.click("#extOpen");
  await sp.waitForSelector("#extSheet");
  await sp.goBack();
  await sp.waitForSelector("#extSheet", { state: "detached" });
  await sp.click("#mergeEdit");
  await sp.waitForSelector("#mergeEditDone");
  await sp.goForward();
  await sp.waitForSelector("#extSheet");
  await sp.waitForTimeout(100);
  if (await sp.$("#mergeEditDone")) wrong.push("進むで「外から」のシートに着いても、マージ権の設定が続く");
  report("イシューの一覧: ヘッダーの鍵でマージ権の設定に入り、キューの行のスイッチが受け持ちの人格の set_merge の add_issue・remove_issue を呼ぶ（「なし」から付けると「イシュー」、0 件で「なし」、ほかの担当からは外さない）。ほかの行は押せず、「すべて」はオンで押せず、失敗は知らせに出す。「完了」で戻り、進むで「外から」のシートに着いたときも終える", wrong);
  await sctx.close();
}

/*
 * den からの変化の通知（SSE）のつながり。メンバーの画面（幅 1000px）で、代用品の den が SSE で答える。
 * 代用品の den の合図は 300ms ごとで、コンソールは 3 回分（900ms）なにも届かなければ切れたとみなす。つなぎ直しは 1 秒から倍にしていき、3 回続けてつなげなければ通知のバーを出す。
 */
const liveCtx = await browser.newContext({ viewport: { width: 1000, height: 800 } });
const live = await liveCtx.newPage();
live.on("pageerror", (error) => errors.push(error.message));
await addStub(live);
/** つないだときのクエリ（コンソールが持っているリビジョン）を、つないだ順に。 */
const liveOpens = async () => (await live.evaluate(() => window.__calls())).filter((c) => c.tool === "events").map((c) => c.input);
/** つなぎ直した回数が n になるのを待つ。ms で着かなければ wrong に足す。 */
async function openedTo(wrong, n, what, ms = 5000) {
  await live.waitForFunction((n) => window.__calls().filter((c) => c.tool === "events").length >= n && window.__streams() === 1, n, { timeout: ms }).catch(() => wrong.push(`${what}: ${ms}ms たってもつなぎ直さない`));
}
/** den から応答がないときの通知のバーが、出る（on）か消えるのを待つ。ms で着かなければ wrong に足す。 */
async function bannerTo(wrong, on, what, ms = 5000) {
  await live.waitForFunction((on) => !!document.querySelector(".vbanner .banner") === on, on, { timeout: ms }).catch(() => wrong.push(`${what}: ${ms}ms たっても知らせの帯が${on ? "出ない" : "消えない"}`));
}
const liveSeqs = () => live.$$eval('[data-col="den"] .ev .evt', (els) => els.map((el) => Number(el.textContent.replace("出来事 ", ""))));

{
  const wrong = [];
  await live.goto(PAGE, { waitUntil: "load" });
  await live.evaluate(() => { localStorage.clear(); window.__lower(5); sessionStorage.setItem("__fresh", "true"); });
  await live.reload({ waitUntil: "load" });
  await live.waitForSelector('[data-col="den"] .ev');
  await live.waitForTimeout(300);
  if ((await live.evaluate(() => window.__streams())) !== 1 || (await liveOpens()).length !== 1) wrong.push(`変化の知らせを 1 本だけつないでいない: ${await live.evaluate(() => window.__streams())}`);
  // つないだ直後に、一覧・リポジトリの記録・issue と PR が届く。コンソールはツールで読み直さない
  const calls = await live.evaluate(() => window.__calls());
  const pushed = calls.filter((c) => c.tool.startsWith("push:")).map((c) => c.tool);
  for (const t of ["push:personas", "push:repo", "push:work"]) if (!pushed.includes(t)) wrong.push(`つないだ直後に ${t} が届いていない: ${pushed.join()}`);
  const read = calls.filter((c) => ["list_personas", "list_work", "list_repo_timeline", "get_persona"].includes(c.tool));
  if (read.length) wrong.push(`ツールで読み直した: ${JSON.stringify(read)}`);
  if ((await liveSeqs()).join() !== "3,6,9,12,15") wrong.push(`届いた出来事を出していない: ${(await liveSeqs()).join()}`);
  // den が変わったら、変わった内容だけが届く
  await live.evaluate(() => { window.__add(1); window.__poll(); });
  await live.waitForTimeout(300);
  if ((await liveSeqs()).at(-1) !== 18) wrong.push(`新しい出来事が届かない: ${(await liveSeqs()).join()}`);
  // 定期の読み直しはしない
  const before = (await live.evaluate(() => window.__calls())).filter((c) => !c.tool.startsWith("push:")).length;
  await live.waitForTimeout(2000);
  const after = (await live.evaluate(() => window.__calls())).filter((c) => !c.tool.startsWith("push:")).length;
  if (after !== before) wrong.push(`変化がないのにツールを呼んだかつなぎ直した: ${before} → ${after}`);
  report("変化の知らせ: 開いたら 1 本だけつなぎ、一覧・出来事・issue と PR が届く。den が変わったら変わった中身だけが届き、定期の読み直しはしない", wrong);
}

{
  const wrong = [];
  // 回線が切れた。切れている間に記録が 2 件増える
  const from = (await liveOpens()).length;
  await live.evaluate(() => { window.__sseDrop(); window.__add(2); });
  await live.waitForTimeout(500);
  if ((await liveOpens()).length !== from) wrong.push("切れてすぐ、間をおかずにつなぎ直した");
  await openedTo(wrong, from + 1, "切れた後");
  await live.waitForTimeout(200);
  if (await live.$(".vbanner .banner")) wrong.push("1 回切れただけで知らせの帯を出した");
  const again = (await liveOpens()).slice(from);
  if (again.length !== 1 || again[0].events !== "18") wrong.push(`つなぎ直すときに、持っている出来事の版（18）を伝えていない: ${JSON.stringify(again)}`);
  if (again[0] && again[0].started !== "1000") wrong.push(`つなぎ直すときに、den の起動時刻を伝えていない: ${JSON.stringify(again[0])}`);
  if ((await liveSeqs()).slice(-2).join() !== "21,24") wrong.push(`切れている間の出来事が差分で届かない: ${(await liveSeqs()).join()}`);
  const pushed = (await live.evaluate(() => window.__calls())).filter((c) => c.tool === "push:repo").at(-1);
  if (pushed?.input.after !== 18) wrong.push(`つなぎ直した後に den が送ったのが、持っている版からの差分でない: ${JSON.stringify(pushed)}`);
  report("変化の知らせ: 切れたら 1 秒おいてつなぎ直し、持っている版を伝える。切れている間の変化は差分で届く", wrong);
}

{
  const wrong = [];
  // 合図が途切れた（den も中継も何も送らない。スリープ明けの切れた回線と同じ）。3 回分の間なにも届かなければ切れたとみなしてつなぎ直す
  const from = (await liveOpens()).length;
  await live.evaluate(() => window.__sseSilent(true));
  await live.waitForTimeout(500);
  if ((await live.evaluate(() => window.__streams())) !== 1) wrong.push("合図が 3 回分途切れる前に、切れたとみなした");
  // つなぎ直しても何も届かないまま 3 回続くと、通知のバーを出す
  await bannerTo(wrong, true, "合図の途切れが続いた後", 10000);
  if ((await liveOpens()).length - from < 2) wrong.push(`合図が途切れた後に、つなぎ直していない: ${(await liveOpens()).length - from} 回`);
  // その後も、間をおいてつなぎ直し続ける。den が答えるようになったら戻る
  await live.evaluate(() => window.__sseSilent(false));
  await bannerTo(wrong, false, "答えるようになった後", 10000);
  report("変化の知らせ: 合図が 3 回分途切れたらつなぎ直し、つなげないまま続くと知らせの帯を出す。その後もつなぎ直し続け、つながったら消す", wrong);
}

{
  const wrong = [];
  // 「読み直す」を押すと、待たずにつなぎ直す
  await live.evaluate(() => window.__fail(10));
  await live.evaluate(() => window.__sseDrop());
  await bannerTo(wrong, true, "つなぐのを断られ続けた後", 10000);
  await live.evaluate(() => window.__fail(0));
  const from = (await liveOpens()).length;
  await live.click(".vbanner [data-reload]");
  await bannerTo(wrong, false, "「読み直す」を押した後", 1000);
  if ((await liveOpens()).length - from !== 1) wrong.push(`「読み直す」で待たずにつなぎ直していない: ${(await liveOpens()).length - from} 回`);
  report("変化の知らせ: つなぐのを断られ続けると知らせの帯を出し、「読み直す」で待たずにつなぎ直す", wrong);
}

{
  const wrong = [];
  // den が 4xx で断った（つなぎ直しても通らない）。つなぎ直さずに通知のバーを出し、「読み直す」でつなぎ直す
  await live.evaluate(() => window.__refuse(true));
  const from = (await liveOpens()).length;
  await live.evaluate(() => window.__sseDrop());
  await bannerTo(wrong, true, "den が断った後", 3000);
  await live.waitForTimeout(3000);
  const n = (await liveOpens()).length - from;
  if (n !== 1) wrong.push(`den が断った後もつなぎ直した: ${n} 回`);
  await live.evaluate(() => window.__refuse(false));
  await live.click(".vbanner [data-reload]");
  await bannerTo(wrong, false, "断られた後に「読み直す」を押した後", 1500);
  report("変化の知らせ: den が 4xx で断ったら、つなぎ直さずに知らせの帯を出し、「読み直す」でつなぎ直す", wrong);
}

{
  const wrong = [];
  // リポジトリの人格が全員、一覧から外れた。den は一覧を送り続け、なくなったこと（gone）を伝える。コンソールは「見つかりません」に移り、つなぎ直さない
  const from = (await liveOpens()).length;
  const ids = NORMAL.payloads.personas.filter((x) => x.repo === "den").map((x) => x.id);
  const move = (from, to, repo) => live.evaluate(([from, to, repo]) => { from.forEach((id, i) => window.__patchPersona(id, { id: to[i], repo })); window.__poll(); }, [from, to, repo]);
  const away = ids.map((id) => `gone-${id}`);
  await move(ids, away, "gone");
  await live.waitForFunction(() => document.querySelector("#view")?.textContent.includes("den が見つかりません"), null, { timeout: 2000 }).catch(() => wrong.push("リポジトリが一覧から外れても「見つかりません」に移らない"));
  await live.waitForTimeout(500);
  if ((await liveOpens()).length !== from) wrong.push("リポジトリがなくなったら、つなぎ直した");
  // 一覧に戻ったら、記録が届いて戻る
  await move(away, ids, "den");
  await live.waitForSelector('[data-col="den"] .ev', { timeout: 2000 }).catch(() => wrong.push("一覧に戻っても本文に戻らない"));
  report("変化の知らせ: 表示中のリポジトリが一覧から外れたら「見つかりません」に移り、つなぎ直さない。戻ったら本文に戻る", wrong);
}

{
  const wrong = [];
  // 隠れている間は閉じる。見えたらすぐつなぎ直し、隠れている間の変化は差分で届く
  await live.evaluate(() => window.__hide(true));
  await live.waitForTimeout(200);
  if ((await live.evaluate(() => window.__streams())) !== 0) wrong.push("隠れても変化の知らせを閉じない");
  const from = (await liveOpens()).length;
  const newest = (await liveSeqs()).at(-1);
  await live.evaluate(() => window.__add(1));
  await live.waitForTimeout(2500);
  if ((await liveOpens()).length !== from) wrong.push("隠れている間につなぎ直した");
  await live.evaluate(() => window.__hide(false));
  await openedTo(wrong, from + 1, "見えた後", 1000);
  await live.waitForTimeout(200);
  const again = (await liveOpens()).slice(from);
  if (again.length !== 1 || again[0].events !== String(newest)) wrong.push(`見えたときに、持っている版を伝えてつなぎ直していない: ${JSON.stringify(again)}`);
  if ((await liveSeqs()).at(-1) !== newest + 3) wrong.push(`隠れている間の出来事が届かない: ${(await liveSeqs()).slice(-3).join()}`);
  report("変化の知らせ: 盤が隠れている間は閉じ、見えたらすぐつなぎ直して、隠れている間の変化を差分で受け取る", wrong);
}

await liveCtx.close();

/* ---------- アカウントのメニュー ---------- */
const menuOpen = (p) => p.evaluate(() => !document.getElementById("acctmenu").hidden);
const drawerOpen = (p) => p.evaluate(() => document.getElementById("drawer").classList.contains("open"));

// HTTP サーバーのコンソール（幅 360px、ドロワーを開いて使う）。アイコンで開き、外と Esc で閉じ、「ログアウト」で /logout に POST してログインの画面へ移る
{
  const wrong = [];
  const ctx = await browser.newContext({ viewport: { width: 360, height: 800 } });
  const web = await serveWeb({ css: PANEL.css, js: PANEL.js, answer: sceneAnswer(NORMAL.payloads) });
  const p = await ctx.newPage();
  p.on("pageerror", (error) => errors.push(error.message));
  await p.goto(`${web.origin}/r/den?view=issues`, { waitUntil: "load" });
  await p.waitForSelector("#navRepos .nvrow", { state: "attached" });
  await p.click("#drawerBtn");
  await p.waitForSelector(".drawer.open");
  await p.click("#acctbtn");
  if (!(await menuOpen(p))) wrong.push("アイコンを押してもメニューが開かない");
  if ((await p.getAttribute("#acctbtn", "aria-expanded")) !== "true") wrong.push("開いてもアイコンが aria-expanded でない");
  await p.click("#acctbtn");
  if (await menuOpen(p)) wrong.push("アイコンをもう一度押しても閉じない");
  await p.click("#acctbtn");
  // リポジトリの一覧の見出し
  await p.click("#navRepos .nvh");
  if (await menuOpen(p)) wrong.push("外を押しても閉じない");
  if (!(await drawerOpen(p))) wrong.push("メニューの外を押したらドロワーまで閉じた");
  await p.click("#acctbtn");
  await p.keyboard.press("Escape");
  if (await menuOpen(p)) wrong.push("Esc で閉じない");
  if (!(await drawerOpen(p))) wrong.push("メニューを閉じる Esc でドロワーまで閉じた");
  // 2 回目の Esc でドロワーを閉じる
  await p.keyboard.press("Escape");
  if (await drawerOpen(p)) wrong.push("メニューを閉じた後の Esc でドロワーが閉じない");
  await p.click("#drawerBtn");
  await p.waitForSelector(".drawer.open");
  if (await menuOpen(p)) wrong.push("ドロワーを開き直すとメニューが開いている");
  // 送れなかったら、通知を出して項目を押せる形に戻す
  web.control.status = 403;
  await p.click("#acctbtn");
  await p.click("#logout");
  await p.waitForSelector("#toasts .toast");
  const toast = await p.textContent("#toasts .toast");
  if (toast !== "ログアウトできませんでした") wrong.push(`送れなかったときの知らせが違う: ${toast}`);
  if ((await p.getAttribute("#logout", "aria-disabled")) !== null) wrong.push("送れなかった後も「ログアウト」が押せない");
  if (new URL(p.url()).pathname !== "/r/den") wrong.push(`送れなかったのにページを移った: ${p.url()}`);
  // bfcache から戻った（pageshow の persisted）とき、送っている途中でなければ読み直さない。送っている途中（ログアウトして移った後に戻った）なら読み直す。
  // playwright の Chromium は bfcache を使わない（BackForwardCacheDisabledForDelegate）ので、pageshow を送って確かめる
  const restored = () => p.evaluate(() => dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true })));
  await p.evaluate(() => { window.__same = true; });
  await restored();
  await p.waitForTimeout(300);
  if (!(await p.evaluate(() => window.__same))) wrong.push("送っている途中でないのに、bfcache から戻ったら読み直した");
  web.control.delay = 3000; // 403 のまま、答えを遅らせる（den のログインは消えない）
  await p.click("#logout");
  await p.waitForTimeout(100);
  if ((await p.getAttribute("#logout", "aria-disabled")) !== "true") wrong.push("送っている間に「ログアウト」が aria-disabled でない");
  const reloaded = p.waitForEvent("load", { timeout: 2000 }).then(() => true, () => false);
  await restored();
  if (!(await reloaded)) wrong.push("ログアウトの途中で bfcache から戻っても読み直さない");
  else {
    await p.waitForSelector("#navRepos .nvrow", { state: "attached" });
    if (await p.evaluate(() => window.__same)) wrong.push("読み直していない");
    if ((await p.getAttribute("#logout", "aria-disabled")) !== null) wrong.push("読み直した後に「ログアウト」が押せない");
  }
  // 送っている間は aria-disabled。送れたらログインの画面へ移る
  web.control.status = 303;
  web.control.delay = 500;
  await new Promise((r) => setTimeout(r, 3000)); // 遅らせた 403 の答えを済ませる
  const sent = web.logouts.length;
  if (!(await drawerOpen(p))) {
    await p.click("#drawerBtn");
    await p.waitForSelector(".drawer.open");
  }
  if (!(await menuOpen(p))) await p.click("#acctbtn");
  await p.click("#logout");
  await p.waitForTimeout(100);
  if ((await p.getAttribute("#logout", "aria-disabled")) !== "true") wrong.push("送っている間に「ログアウト」が aria-disabled でない");
  await p.waitForURL(`${web.origin}/login`, { timeout: 5000 }).catch(() => wrong.push(`ログインの画面へ移らない: ${p.url()}`));
  const posts = web.logouts.slice(sent);
  if (posts.length !== 1) wrong.push(`/logout への POST が 1 回でない: ${posts.length}`);
  else if (posts[0].origin !== web.origin) wrong.push(`/logout の POST の Origin が自分のサイトでない: ${posts[0].origin}`);
  // 戻っても（ログインがないので）ログインの画面へ移る
  await p.goBack();
  await p.waitForURL(`${web.origin}/login`, { timeout: 5000 }).catch(() => wrong.push(`戻った後にログインの画面へ移らない: ${p.url()}`));
  report("アカウント: ウェブの口では、アイコンでメニューを開き、外・Esc で閉じ、「ログアウト」で /logout に POST してログインの画面へ移る。送っている間は押せず、断られたら知らせる。ログアウトの途中で bfcache から戻ったら読み直す", wrong);
  await ctx.close();
  await web.close();
}

// レールを並べる幅 900px と、リポジトリの一覧も並べる 1200px。どの幅でも、レールの一番下の「⚙ 設定」で開き、外と Esc で閉じる。開いたまま 1 列に狭めたら、メニューを閉じる
for (const width of [900, 1200]) {
  const wrong = [];
  const ctx = await browser.newContext({ viewport: { width, height: 800 } });
  const web = await serveWeb({ css: PANEL.css, js: PANEL.js, answer: sceneAnswer(NORMAL.payloads) });
  const p = await ctx.newPage();
  p.on("pageerror", (error) => errors.push(error.message));
  await p.goto(`${web.origin}/r/den?view=issues`, { waitUntil: "load" });
  await p.waitForSelector("#navRepos .nvrow", { state: "attached" });
  await p.click(".nvrail #acctbtn");
  if (!(await menuOpen(p))) wrong.push("「設定」を押してもメニューが開かない");
  if ((await p.getAttribute("#acctbtn", "aria-expanded")) !== "true") wrong.push("開いても「設定」が aria-expanded でない");
  await p.click("#acctbtn");
  if (await menuOpen(p)) wrong.push("「設定」をもう一度押しても閉じない");
  // 外: 本文の見出しと、（並べていれば）リポジトリの一覧の見出し
  for (const [name, sel] of [["本文", "#repoBody .rtitle"], ...(width >= 1140 ? [["一覧", "#navRepos .nvh"]] : [])]) {
    await p.click("#acctbtn");
    await p.click(sel);
    if (await menuOpen(p)) wrong.push(`${name}を押しても閉じない`);
  }
  await p.click("#acctbtn");
  await p.keyboard.press("Escape");
  if (await menuOpen(p)) wrong.push("Esc で閉じない");
  if ((await p.getAttribute("#acctbtn", "aria-expanded")) !== "false") wrong.push("閉じても「設定」が aria-expanded のまま");
  // 開いたまま 1 列に狭めると、メニューを閉じる
  await p.click("#acctbtn");
  await p.setViewportSize({ width: 360, height: 800 });
  await p.waitForSelector("#drawerBtn");
  await p.waitForTimeout(200);
  if (await menuOpen(p)) wrong.push("幅を狭めてもメニューが開いたまま");
  report(`アカウント: 幅 ${width}px でも、レールの一番下の「設定」でメニューを開き、外・Esc で閉じる。1 列に狭めたら閉じる`, wrong);
  await ctx.close();
  await web.close();
}

// /logout が den に届いたが答えが返らなかったら（den はもうログインを消したかもしれない）、通知を出さずにログインの画面へ移る
{
  const wrong = [];
  const ctx = await browser.newContext({ viewport: { width: 700, height: 800 } });
  const web = await serveWeb({ css: PANEL.css, js: PANEL.js, answer: sceneAnswer(NORMAL.payloads) });
  const p = await ctx.newPage();
  p.on("pageerror", (error) => errors.push(error.message));
  await p.goto(`${web.origin}/r/den?view=issues`, { waitUntil: "load" });
  await p.waitForSelector("#navRepos .nvrow", { state: "attached" });
  web.control.status = "drop";
  await p.click("#drawerBtn");
  await p.waitForSelector(".drawer.open");
  await p.waitForTimeout(300);
  await p.click("#acctbtn");
  await p.click("#logout");
  await p.waitForURL(`${web.origin}/login`, { timeout: 5000 }).catch(() => wrong.push(`ログインの画面へ移らない: ${p.url()}`));
  if (web.logouts.length !== 1) wrong.push(`/logout への POST が 1 回でない: ${web.logouts.length}`);
  report("アカウント: /logout の答えが返らなければ、ログインの画面へ移る", wrong);
  await ctx.close();
  await web.close();
}

/* ---------- リポジトリの画面（/r/<短縮名>。#1152） ----------
   レールと一覧で選んだ表示をアドレスに載せて履歴に積み、戻るで前の表示に戻す。☰ は、並べる幅では一覧だけをたたみ、狭い幅ではレールと一覧を重ねて出す。 */
{
  const scene = sceneAnswer(railScene.payloads);
  const { personas, questions, daemon } = railScene.payloads;
  const asked = personas.flatMap((x) => {
    const own = questions.filter((q) => q.persona === x.id);
    return own.length ? [{ id: x.id, repo: x.repo, questions: own }] : [];
  });
  let supportAsked = []; // サポートの質問を通知に足す確かめの間だけ入れる
  let listed = {}; // リポジトリの短縮名ごとの、イシューの番号。リポジトリを替える確かめの間だけ入れる（場面にはイシューがない）
  let external = false; // listed のイシューを「外から」にする
  const workOf = (repo) => ({
    repo, repo_full: `example/${repo}`, work_rev: 1, issues_at: Date.now(), pulls_at: Date.now(), queues: {}, pulls: [], closed_pulls: [], closed_more: false,
    issues: listed[repo].map((number) => ({ number, title: `issue ${number}`, url: null, labels: [], assignees: [], updated_at: Date.now(), later: false, external, author: null, working: [], owner: null, position: null })),
  });
  const answer = (tool, input) => tool === "list_work" && listed[input.repo] ? workOf(input.repo)
    : tool === "list_questions" ? { personas: [...asked, ...supportAsked], questions_rev: daemon.questions_rev }
    : tool === "list_reports" ? { today: "2026-12-14", months: [], days: [], more: false }
    : tool === "get_custom_filter" ? { text: "# 決まり\n", toml: null, build: { state: "idle", started_at: null, finished_at: null, failures: [], error: null } }
    : scene(tool, input);
  const web = await serveWeb({ css: PANEL.css, js: PANEL.js, answer });
  const open = async (path, options) => {
    const ctx = await browser.newContext(options);
    const p = await ctx.newPage();
    p.on("pageerror", (error) => errors.push(error.message));
    await p.goto(`${web.origin}${path}`, { waitUntil: "load" });
    await p.waitForSelector(".nvitem", { state: "attached" });
    await p.waitForTimeout(350);
    return { ctx, p };
  };
  /** アドレス、レールで選んだ項目、一覧で選んだリポジトリ、一覧を見せているか、本文に出しているもの（1 人ずつ出すメンバーは、見出しに状態も入るので、初めの人格の id）。 */
  const look = (p) => p.evaluate(() => ({
    url: location.pathname + location.search,
    nav: document.querySelector(".nvitem[aria-current]")?.dataset.navView ?? null,
    repo: document.querySelector(".nvrow[aria-current]")?.dataset.navRepo ?? null,
    list: !!document.getElementById("navRepos") && getComputedStyle(document.getElementById("navRepos")).visibility === "visible",
    body: document.querySelector("#mcols.one > [data-col]")?.dataset.col ?? document.querySelector("#repoBody .rtitle")?.textContent.trim() ?? ["store", "inbox", "report", "repos", "hband"].find((id) => document.getElementById(id)) ?? null,
  }));
  const expectLook = async (p, wrong, what, want) => {
    await p.waitForTimeout(350);
    const got = await look(p);
    for (const [k, v] of Object.entries(want)) if (got[k] !== v) wrong.push(`${what}: ${k} が ${JSON.stringify(got[k])}（${JSON.stringify(v)} のはず）`);
  };
  const guarded = async (wrong, fn) => {
    try { await fn(); } catch (error) { wrong.push(`途中で止まった: ${error.message.split("\n")[0]}`); }
  };
  const LARGE = { viewport: LARGE_SCREEN, screen: LARGE_SCREEN };
  const PHONE = { viewport: { width: 444, height: 970 }, screen: { width: 444, height: 970 } };

  {
    const wrong = [];
    const { ctx, p } = await open("/r/den", LARGE);
    await guarded(wrong, async () => {
      await expectLook(p, wrong, "初めて開いた", { url: "/r/den?view=issues", nav: "issues", repo: "den", list: true, body: "🦊den" });
      await p.click("#nav-members");
      await expectLook(p, wrong, "メンバー", { url: "/r/den?view=members", nav: "members", repo: "den", list: true });
      await p.click('[data-nav-repo="polar"]');
      await expectLook(p, wrong, "リポジトリの行", { url: "/r/polar?view=members", nav: "members", repo: "polar", body: "🐧polar" });
      await p.click("#nav-home");
      await expectLook(p, wrong, "ホーム", { url: "/r/polar?view=home", nav: "home", list: true, body: "hband" });
      await p.click("#nav-inbox");
      await expectLook(p, wrong, "通知", { url: "/r/polar?view=inbox", nav: "inbox", list: true, body: "inbox" });
      await p.click("#nav-repos");
      await expectLook(p, wrong, "リポジトリ", { url: "/r/polar?view=repos", nav: "repos", list: true, body: "repos" });
      await p.click("#nav-report");
      await expectLook(p, wrong, "レポート", { url: "/r/polar?view=report", nav: "report", list: true, body: "report" });
      await p.goBack();
      await expectLook(p, wrong, "戻ってリポジトリ", { url: "/r/polar?view=repos", nav: "repos", body: "repos" });
      await p.goBack();
      await expectLook(p, wrong, "戻って通知", { url: "/r/polar?view=inbox", nav: "inbox", body: "inbox" });
      await p.goBack();
      await expectLook(p, wrong, "戻ってホーム", { url: "/r/polar?view=home", nav: "home", body: "hband" });
      await p.goBack();
      await expectLook(p, wrong, "戻ってメンバー", { url: "/r/polar?view=members", repo: "polar", list: true, body: "🐧polar" });
      await p.goBack();
      await expectLook(p, wrong, "戻って前のリポジトリ", { url: "/r/den?view=members", repo: "den", body: "🦊den" });
      await p.goForward();
      await expectLook(p, wrong, "進む", { url: "/r/polar?view=members", repo: "polar", body: "🐧polar" });
      // 通知・リポジトリ・レポートのアドレスを開き直しても、同じ画面を出す。軸を省いたら、最後に見た軸
      for (const view of ["inbox", "repos", "report"]) {
        await p.goto(`${web.origin}/r/den?view=${view}`, { waitUntil: "load" });
        await expectLook(p, wrong, `${view} のアドレス`, { url: `/r/den?view=${view}`, nav: view, body: view });
      }
      await p.goto(`${web.origin}/r/web`, { waitUntil: "load" });
      await expectLook(p, wrong, "軸を省いたアドレス", { url: "/r/web?view=members", nav: "members", repo: "web" });
      // 選んだ issue と記録は、その軸のアドレスに残し、戻るで戻す
      await p.goto(`${web.origin}/r/den?view=issues&issue=90`, { waitUntil: "load" });
      await expectLook(p, wrong, "issue を選んだアドレス", { url: "/r/den?view=issues&issue=90" });
      await p.click("#nav-members");
      await expectLook(p, wrong, "軸を替える", { url: "/r/den?view=members" });
      await p.goBack();
      await expectLook(p, wrong, "戻って issue", { url: "/r/den?view=issues&issue=90", nav: "issues" });
      await p.goto(`${web.origin}/r/den?view=members&at=12`, { waitUntil: "load" });
      await expectLook(p, wrong, "記録を選んだアドレス", { url: "/r/den?view=members&at=12" });
    });
    report("リポジトリの画面: レールと一覧で選んだ表示をアドレスに載せ、戻る・進むで前の表示に戻す。軸を省いたら最後に見た軸で開く", wrong);
    await ctx.close();
  }
  {
    const wrong = [];
    const { ctx, p } = await open("/r/den?view=issues", LARGE);
    /** 一覧を見せているか、重ねて出しているか、ピンを押した形か、中身の左端（コンソールの CSS の px）。 */
    const placed = async (what, list, over, pin, left) => {
      await expectLook(p, wrong, what, { list });
      const got = JSON.stringify(await p.evaluate(() => [document.getElementById("scrim").classList.contains("open"), document.getElementById("reposPin").getAttribute("aria-pressed"), Math.round(document.getElementById("repoBody").getBoundingClientRect().left / document.documentElement.currentCSSZoom)]));
      if (got !== JSON.stringify([over, String(pin), left])) wrong.push(`${what}: ${got}（${JSON.stringify([over, String(pin), left])} のはず）`);
    };
    await guarded(wrong, async () => {
      await placed("初め", true, false, true, 340);
      await p.click("#drawerMenu");
      await placed("固定しているときの ☰", false, false, false, 72);
      await p.click("#nav-members");
      await placed("軸を替えた", false, false, false, 72);
      await p.reload({ waitUntil: "load" });
      await placed("読み直した", false, false, false, 72);
      await p.click("#drawerMenu");
      await placed("固定していないときの ☰", true, true, false, 72);
      await p.click("#drawerMenu");
      await placed("☰ をもう一度", false, false, false, 72);
      await p.click("#drawerMenu");
      await p.click('[data-nav-repo="polar"]');
      await placed("リポジトリを選んだ", false, false, false, 72);
      await expectLook(p, wrong, "リポジトリを選んだ", { url: "/r/polar?view=members", repo: "polar" });
      await p.goBack();
      await expectLook(p, wrong, "選んだ後に戻る", { url: "/r/den?view=members", repo: "den", list: false });
      await p.click("#drawerMenu");
      await p.mouse.click(1000, 500);
      await placed("外を押した", false, false, false, 72);
      await p.click("#drawerMenu");
      await p.goBack();
      await placed("戻るで閉じた", false, false, false, 72);
      await expectLook(p, wrong, "戻るで閉じた", { url: "/r/den?view=members" });
      await p.click("#drawerMenu");
      await p.click("#reposPin");
      await placed("ピンで固定した", true, false, true, 340);
      const pinLeft = () => p.$eval("#reposPin", (el) => el.getBoundingClientRect().left);
      const before = await pinLeft();
      await p.click("#reposPin");
      await placed("ピンで固定を外した", true, true, false, 72);
      await p.waitForTimeout(300);
      const moved = (await pinLeft()) - before;
      if (Math.abs(moved) > 0.5) wrong.push(`固定を外すとピンが横に動く: ${moved}px`);
      await p.click("#reposPin");
      await placed("もう一度固定した", true, false, true, 340);
      await p.reload({ waitUntil: "load" });
      await placed("固定して読み直した", true, false, true, 340);
      // 開いている軸をレールでもう一度押すと、☰ と同じ（固定を外して閉じ、その後は重ねて開閉する）
      for (const nav of ["#nav-issues", "#nav-members"]) {
        await p.click(nav);
        await placed(`固定したまま ${nav} へ移った`, true, false, true, 340);
        await p.click(nav);
        await placed(`固定しているときに ${nav} をもう一度`, false, false, false, 72);
        await p.click(nav);
        await placed(`${nav} を 3 回目`, true, true, false, 72);
        await p.click(nav);
        await placed(`${nav} を 4 回目`, false, false, false, 72);
        await p.click("#drawerMenu");
        await p.click("#reposPin");
        await placed("固定し直した", true, false, true, 340);
      }
      // ホーム・通知・リポジトリ・レポートでも、固定したまま画面を移れ、固定を外すと ☰ で重ねて開閉する。行を押すと、最後に見た軸でそのリポジトリへ移る（#1292）
      /** 一覧を見せているか、重ねて出しているか、ピンを押した形か、ドロワーの幅（コンソールの CSS の px。中身の場所は画面ごとに違うので、ドロワーで見る）。 */
      const pageList = async (what, list, over, pin) => {
        await expectLook(p, wrong, what, { list });
        const got = JSON.stringify(await p.evaluate(() => [document.getElementById("scrim").classList.contains("open"), document.getElementById("reposPin").getAttribute("aria-pressed"), Math.round(document.getElementById("drawer").getBoundingClientRect().width / document.documentElement.currentCSSZoom)]));
        const to = JSON.stringify([over, String(pin), pin ? 340 : 72]);
        if (got !== to) wrong.push(`${what}: ${got}（${to} のはず）`);
      };
      for (const view of ["home", "inbox", "repos", "report"]) {
        await p.click(`#nav-${view}`);
        await pageList(`固定したまま ${view} へ移った`, true, false, true);
      }
      // 固定しているときに開いている項目をもう一度押すと、☰ と同じく固定を外して閉じる
      await p.click("#nav-report");
      await pageList("固定しているときにレポートをもう一度", false, false, false);
      await p.click("#drawerMenu");
      await p.click("#reposPin");
      await pageList("レポートで固定し直した", true, false, true);
      await p.click("#nav-home");
      await p.reload({ waitUntil: "load" });
      await pageList("固定したままホームで読み直した", true, false, true);
      await p.click("#drawerMenu");
      await pageList("ホームで固定しているときの ☰", false, false, false);
      // 今いるホームは最後に回す（開いている項目を押すと、☰ と同じく一覧を開く）
      for (const view of ["inbox", "repos", "report", "home"]) {
        await p.click(`#nav-${view}`);
        await pageList(`固定を外して ${view} へ移った`, false, false, false);
        await p.click("#drawerMenu");
        await pageList(`${view} の ☰`, true, true, false);
        await p.click("#drawerMenu");
        await pageList(`${view} の ☰ をもう一度`, false, false, false);
        await p.click("#drawerMenu");
        await p.mouse.click(1000, 500);
        await pageList(`${view} の外を押した`, false, false, false);
        // 開いている項目をレールでもう一度押すと、☰ と同じ
        await p.click(`#nav-${view}`);
        await pageList(`${view} をもう一度`, true, true, false);
        await p.click(`#nav-${view}`);
        await pageList(`${view} を 3 回目`, false, false, false);
      }
      await p.click("#drawerMenu");
      await p.click('[data-nav-repo="den"]');
      await expectLook(p, wrong, "ホームの一覧で行を押した", { url: "/r/den?view=members", nav: "members", repo: "den" });
      await placed("ホームの一覧で行を押した", false, false, false, 72);
      await p.click("#nav-report");
      await p.click("#drawerMenu");
      await p.click("#reposPin");
      await pageList("レポートでピンで固定した", true, false, true);
      await p.click("#nav-members");
      await placed("固定してメンバーへ移った", true, false, true, 340);
      await p.click("#nav-issues");
      await expectLook(p, wrong, "軸に戻った", { nav: "issues", list: true });
      // 設定の画面は表示の上に重ね、戻るで閉じる。今の軸を押しても閉じる
      for (const close of [() => p.goBack(), () => p.click("#nav-issues")]) {
        await p.click("#acctbtn");
        await p.click("#openStore");
        await expectLook(p, wrong, "設定の画面", { nav: "issues", body: "store" });
        await close();
        await expectLook(p, wrong, "設定の画面を閉じた", { url: "/r/den?view=issues", nav: "issues", body: "🦊den" });
      }
    });
    report("リポジトリの画面: 並べられる幅では、ピンで一覧を横に固定し、読み直しても保つ。固定していなければ ☰ で重ねて出し、リポジトリか外を押すと閉じる", wrong);
    await ctx.close();
  }
  {
    const wrong = [];
    const { ctx, p } = await open("/r/den?view=issues", LARGE);
    await guarded(wrong, async () => {
      for (const [what, to] of [["レールの項目", "#nav-members"], ["リポジトリの行", '[data-nav-repo="polar"]']]) {
        const draft = `# 書きかけ（${what}）`;
        await p.click("#acctbtn");
        await p.click("#openFilter");
        await p.fill("#lfText", draft);
        await p.click(to);
        await p.waitForSelector("#lfText", { state: "detached" });
        await p.goBack();
        await p.waitForSelector("#lfText");
        const value = await p.inputValue("#lfText");
        if (value !== draft) wrong.push(`${what}を押して戻ると、書きかけが ${JSON.stringify(value)}`);
        await p.click("#lfBack");
        await expectLook(p, wrong, `${what}の後に「‹」で閉じた`, { url: "/r/den?view=issues", repo: "den", body: "🦊den" });
      }
    });
    report("リポジトリの画面: コマンドフィルターを書きかけたままレールの項目かリポジトリの行を押しても、戻ると書きかけが残る", wrong);
    await ctx.close();
  }
  {
    const wrong = [];
    const { ctx, p } = await open("/r/den?view=issues", PHONE);
    const menu = async () => { await p.click("#drawerBtn"); await p.waitForSelector(".drawer.open"); await p.waitForTimeout(300); };
    await guarded(wrong, async () => {
      await expectLook(p, wrong, "開いた", { list: false, body: "🦊den" });
      await menu();
      await p.click("#nav-members");
      await expectLook(p, wrong, "軸を替えた", { url: "/r/den?view=members", nav: "members", list: false });
      await menu();
      await p.click("#nav-members");
      await expectLook(p, wrong, "今の軸を押した", { url: "/r/den?view=members", nav: "members", list: false });
      await menu();
      await p.click('[data-nav-repo="polar"]');
      await expectLook(p, wrong, "行を押した", { url: "/r/polar?view=members", list: false, body: "polar" });
      await p.goBack();
      await expectLook(p, wrong, "戻る 1 回目", { url: "/r/den?view=members", list: false, body: "den" });
      await p.goBack();
      await expectLook(p, wrong, "戻る 2 回目", { url: "/r/den?view=issues", list: false });
      await menu();
      await p.click('[data-nav-repo="den"]');
      await expectLook(p, wrong, "今のリポジトリの行", { url: "/r/den?view=issues", list: false });
      await menu();
      await p.click("#nav-inbox");
      await expectLook(p, wrong, "通知", { url: "/r/den?view=inbox", list: false, body: "inbox" });
      await menu();
      await p.goBack();
      await expectLook(p, wrong, "通知の上のドロワーを戻るで閉じた", { url: "/r/den?view=inbox", list: false, body: "inbox" });
      await menu();
      await p.mouse.click(430, 500);
      await expectLook(p, wrong, "外を押した", { list: false, body: "inbox" });
      // 人格の名前を押すと、その人格の列を見せたメンバーへ移る
      const id = await p.getAttribute("#inbox [data-go-persona]", "data-go-persona");
      await p.click("#inbox [data-go-persona]");
      await expectLook(p, wrong, "通知の人格の名前", { url: `/r/${id.split("--")[0]}?view=members`, nav: "members", list: false, body: id });
      await p.goBack();
      await expectLook(p, wrong, "メンバーから戻った", { url: "/r/den?view=inbox", body: "inbox" });
    });
    report("リポジトリの画面: 狭い幅では ☰ でレールと一覧を重ねて出し、レールの項目（今の画面の項目も）かリポジトリの行を押すと閉じる", wrong);
    await ctx.close();
  }
  {
    const wrong = [];
    const size = { width: 883, height: 852 };
    const { ctx, p } = await open("/r/den?view=issues", { viewport: size, screen: size });
    const shown = () => p.evaluate(() => ({ list: getComputedStyle(document.getElementById("navRepos")).visibility === "visible", rail: document.querySelector(document.getElementById("drawer").classList.contains("open") ? ".nvsheet .nvrail" : ".nvrail").getBoundingClientRect().left, left: document.querySelector("#repoBody, .hcols").getBoundingClientRect().left, head: !!document.getElementById("drawerBtn") }));
    const check = async (what, list, want) => {
      await expectLook(p, wrong, what, want);
      const got = JSON.stringify(await shown()), to = JSON.stringify({ list, rail: 0, left: 80, head: false });
      if (got !== to) wrong.push(`${what}: ${got}（${to} のはず）`);
    };
    const menu = async () => { await p.click("#drawerMenu"); await check("☰", true, {}); };
    await guarded(wrong, async () => {
      await check("開いた", false, { url: "/r/den?view=issues" });
      await menu();
      await p.click("#drawerMenu");
      await check("☰ をもう一度", false, {});
      await menu();
      await p.click("#nav-issues");
      await check("今の軸", false, { url: "/r/den?view=issues" });
      // 開いている軸をレールでもう一度押すと、☰ と同じく一覧を開閉する
      await p.click("#nav-issues");
      await check("今の軸をもう一度", true, { url: "/r/den?view=issues" });
      await p.click("#nav-issues");
      await check("今の軸を 3 回目", false, { url: "/r/den?view=issues" });
      await menu();
      await p.click("#nav-members");
      await check("別の軸", false, { url: "/r/den?view=members" });
      await menu();
      await p.click('[data-nav-repo="polar"]');
      await check("行", false, { url: "/r/polar?view=members", repo: "polar" });
      await menu();
      await p.mouse.click(800, 500);
      await check("外", false, { url: "/r/polar?view=members" });
      await menu();
      await p.goBack();
      await check("戻る", false, { url: "/r/polar?view=members" });
      await p.click("#nav-home");
      await check("ホーム", false, { url: "/r/polar?view=home" });
    });
    report("リポジトリの画面: 開いた Fold ではレールをいつも左に出し、☰ で一覧だけを重ねて出す。項目か行か外を押すと閉じる", wrong);
    await ctx.close();
  }
  {
    const wrong = [];
    // 列を並べる幅（800px から）で、レールを並べない幅（レールの 80px + 760px より狭い）
    const size = { width: 830, height: 852 };
    const { ctx, p } = await open("/r/den?view=members", { viewport: size, screen: size });
    /** 一番右まで送ったときの、固定しているか、☰ が画面の中にあるか、左端の列が画面の中にあるか。 */
    const look = () => p.evaluate(async () => {
      const bar = document.getElementById("mcols");
      bar.scrollTo({ left: bar.scrollWidth, behavior: "instant" });
      await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
      const menu = document.getElementById("drawerBtn")?.getBoundingClientRect();
      return [bar.scrollLeft > 100, bar.classList.contains("pin"), menu ? menu.left >= 0 && menu.right <= innerWidth : null, document.querySelector(".mlog").getBoundingClientRect().right > bar.getBoundingClientRect().left];
    });
    await guarded(wrong, async () => {
      const narrow = JSON.stringify(await look());
      if (narrow !== JSON.stringify([true, true, true, true])) wrong.push(`レールを並べない幅: ${narrow}`);
      await p.click("#drawerBtn");
      await p.waitForSelector(".drawer.open");
      await p.keyboard.press("Escape");
      await p.setViewportSize({ width: 883, height: 852 });
      await p.waitForTimeout(350);
      const fold = JSON.stringify(await look());
      if (fold !== JSON.stringify([true, false, null, false])) wrong.push(`開いた Fold: ${fold}`);
    });
    report("リポジトリの画面のメンバー: レールを並べない幅では、横に送っても左端の列と ☰ を残す。開いた Fold では残さない", wrong);
    await ctx.close();
  }
  {
    const wrong = [];
    listed = { den: [11, 12], polar: [21, 22] };
    const { ctx, p } = await open("/r/den?view=issues", LARGE);
    await guarded(wrong, async () => {
      for (const repo of ["den", "polar", "den"]) {
        const n = await p.evaluate(() => history.length);
        await p.click(`[data-nav-repo="${repo}"]`);
        await p.waitForSelector(".ricol .hno");
        await p.waitForTimeout(350);
        const got = await p.evaluate(() => [document.querySelector(".ricol .hno").textContent, document.querySelector("#repoIssues .wrow .wn").textContent, location.pathname + location.search, history.length]);
        if (got[0] !== `#${listed[repo][0]}` || got[0] !== got[1] || got[2] !== `/r/${repo}?view=issues` || got[3] > n + 1) wrong.push(`${repo}: ${got.join()}（前の履歴の数 ${n}）`);
      }
    });
    report("リポジトリの画面: リポジトリを替えると、その一覧の 1 件目の詳細を出し、アドレスには載せず、履歴をほかに増やさない", wrong);
    listed = {};
    await ctx.close();
  }
  // Alt+↑↓ で一覧の隣のリポジトリへ、Alt+H・N・R・I・M でその画面へ移る（#1256）。幅によらず効く
  for (const [what, size] of [["パソコン", LARGE], ["スマホ", PHONE]]) {
    const wrong = [];
    const { ctx, p } = await open("/r/den?view=issues", size);
    const press = async (key) => { await p.keyboard.press(key); await p.waitForTimeout(100); };
    await guarded(wrong, async () => {
      /** 押す直前の一覧の並び（一覧の並びは状態で変わるので、そのときの一覧から隣を読む）。 */
      const order = () => p.$$eval("#navRepos [data-nav-repo]", (els) => els.map((el) => el.dataset.navRepo));
      /** 今のリポジトリの、一覧での step 隣。 */
      const beside = async (repo, step) => { const repos = await order(); return repos[repos.indexOf(repo) + step]; };
      /** Alt+↑↓ を押し、押す直前の一覧の隣へ移ったかを見る。 */
      const step = async (key, view, what) => {
        const here = new URL(p.url()).pathname.split("/").pop(), to = await beside(here, key === "Alt+ArrowUp" ? -1 : 1);
        if (!to) throw new Error(`${what}: ${here} の隣がない: ${(await order()).join()}`);
        await press(key);
        await expectLook(p, wrong, what, { url: `/r/${to}?view=${view}`, nav: view });
        return to;
      };
      const repos = await order();
      if (repos.length < 3) throw new Error(`リポジトリが 3 つ未満: ${repos.join()}`);
      const first = repos[0];
      await p.goto(`${web.origin}/r/${first}?view=issues`, { waitUntil: "load" });
      await p.waitForTimeout(350);
      const top = (await order())[0];
      if (top !== first) { await p.goto(`${web.origin}/r/${top}?view=issues`, { waitUntil: "load" }); await p.waitForTimeout(350); }
      await press("Alt+ArrowUp");
      await expectLook(p, wrong, "一覧の先頭で Alt+↑", { url: `/r/${top}?view=issues` });
      const second = await step("Alt+ArrowDown", "issues", "Alt+↓");
      await press("Alt+KeyM");
      await expectLook(p, wrong, "イシューで Alt+M", { url: `/r/${second}?view=members`, nav: "members" });
      await step("Alt+ArrowDown", "members", "担当で Alt+↓");
      await step("Alt+ArrowUp", "members", "担当で Alt+↑");
      // Alt+H・N・R・I・M で、どの画面からでもその画面へ移る。Shift と一緒では移らない
      for (const [key, view] of [["KeyH", "home"], ["KeyR", "repos"], ["KeyN", "inbox"], ["KeyI", "issues"], ["KeyH", "home"], ["KeyM", "members"]]) {
        await press(`Alt+${key}`);
        await expectLook(p, wrong, `Alt+${key.slice(3)}`, { nav: view });
      }
      await press("Alt+Shift+KeyH");
      await expectLook(p, wrong, "Alt+Shift+H", { nav: "members" });
      await press("Alt+KeyH");
      // ホームでは Alt+↑↓ でリポジトリを替えない
      const home = (await look(p)).url;
      await press("Alt+ArrowDown");
      await expectLook(p, wrong, "ホームで Alt+↓", { url: home, nav: "home" });
      await p.goto(`${web.origin}/r/${repos.at(-1)}?view=members`, { waitUntil: "load" });
      await p.waitForTimeout(350);
      const last = (await order()).at(-1);
      if (new URL(p.url()).pathname !== `/r/${last}`) { await p.goto(`${web.origin}/r/${last}?view=members`, { waitUntil: "load" }); await p.waitForTimeout(350); }
      await press("Alt+ArrowDown");
      await expectLook(p, wrong, "一覧の終わりで Alt+↓", { url: `/r/${last}?view=members` });
      const KEYS = ["Alt+ArrowDown", "Alt+KeyH"];
      // 入力欄とシートでは移らない
      await p.goto(`${web.origin}/r/den?view=members`, { waitUntil: "load" });
      await p.waitForTimeout(350);
      await p.evaluate(() => { const el = document.createElement("input"); el.id = "__keyProbe"; document.body.append(el); el.focus(); });
      for (const key of KEYS) {
        await press(key);
        await expectLook(p, wrong, `入力欄で ${key}`, { url: "/r/den?view=members" });
      }
      await p.evaluate(() => document.getElementById("__keyProbe").remove());
      await p.click("#memberAdd");
      await p.waitForSelector("#splitSheet", { timeout: 5000 }).catch(() => wrong.push("担当を増やすシートが開かない"));
      await p.focus("#splitSheet");
      for (const key of KEYS) {
        await press(key);
        await expectLook(p, wrong, `シートで ${key}`, { url: "/r/den?view=members" });
      }
      if (!(await p.$("#splitSheet"))) wrong.push("シートで押したら、シートが閉じた");
      // 移るときは、開いていたメニューを閉じる（戻っても開いていない）
      await p.goto(`${web.origin}/r/den?view=members`, { waitUntil: "load" });
      await p.waitForSelector(PICK, { timeout: 5000 });
      await p.click(PICK);
      await p.waitForSelector("#personaMenu", { timeout: 5000 });
      await press("Alt+KeyI");
      await press("Alt+KeyM");
      await expectLook(p, wrong, "メニューを開いて画面を行き来した", { url: "/r/den?view=members" });
      if (await p.$("#personaMenu")) wrong.push("画面を行き来したら、人格のメニューが開いたまま");
      // 設定の画面でも移らない
      await p.goto(`${web.origin}/r/den?view=issues`, { waitUntil: "load" });
      await p.waitForTimeout(350);
      if (size === PHONE) { await p.click("#drawerBtn"); await p.waitForSelector(".drawer.open"); await p.waitForTimeout(300); }
      await p.click("#acctbtn");
      await p.click("#openStore");
      await p.waitForSelector("#store", { timeout: 5000 }).catch(() => wrong.push("設定の画面が開かない"));
      const store = (await look(p)).url;
      for (const key of KEYS) {
        await press(key);
        await expectLook(p, wrong, `設定の画面で ${key}`, { url: store, body: "store" });
      }
      // 「外から」のシートでも移らない（この場面にはイシューがないので、「外から」のイシューを足して開く）
      listed = { den: [31] };
      external = true;
      await p.goto(`${web.origin}/r/den?view=issues&ext=1`, { waitUntil: "load" });
      await p.waitForSelector("#extSheet", { timeout: 5000 }).catch(() => wrong.push("「外から」のシートが開かない"));
      for (const key of KEYS) {
        await press(key);
        await expectLook(p, wrong, `「外から」のシートで ${key}`, { url: "/r/den?view=issues&ext=1" });
      }
    });
    listed = {};
    external = false;
    report(`リポジトリの画面（${what}）: Alt+↑↓ で一覧の隣のリポジトリへ移って端で止まり、Alt+H・N・R・I・M でその画面へ移る。移るとメニューを閉じる。入力欄・シート・「外から」・設定の画面では移らない`, wrong);
    await ctx.close();
  }
  // / で開いたとき（ホーム画面のアプリの初めの画面）と、前の人格の画面のアドレスから den が移したアドレス、ブラウザの通知から開いたとき
  for (const [what, size, one] of [["パソコン", LARGE, false], ["スマホ", PHONE, true]]) {
    const wrong = [];
    const { ctx, p } = await open("/", size);
    const item = async (id) => {
      if (one) { await p.click("#drawerBtn"); await p.waitForSelector(".drawer.open"); await p.waitForTimeout(300); }
      await p.click(id);
    };
    await guarded(wrong, async () => {
      await expectLook(p, wrong, "/", { url: "/", nav: "home", list: !one, body: "hband" });
      await item("#nav-report");
      await expectLook(p, wrong, "/ からレポート", { url: "/?view=report", nav: "report", body: "report" });
      await p.goBack();
      await expectLook(p, wrong, "レポートから戻った", { url: "/", nav: "home", body: "hband" });
      await item("#nav-members");
      await expectLook(p, wrong, "/ からメンバー", { url: "/r/den?view=members", nav: "members", repo: "den", list: !one, body: one ? "den" : "🦊den" });
      await p.goBack();
      await expectLook(p, wrong, "メンバーから戻った", { url: "/", nav: "home", list: !one, body: "hband" });
      await p.goForward();
      await expectLook(p, wrong, "メンバーへ進んだ", { url: "/r/den?view=members", nav: "members", repo: "den" });
      await p.goto(`${web.origin}/?view=issues`, { waitUntil: "load" });
      await expectLook(p, wrong, "リポジトリのないイシューのアドレス", { url: "/r/den?view=issues", nav: "issues", repo: "den", body: "🦊den" });
      await p.goto(`${web.origin}/?inbox`, { waitUntil: "load" });
      await expectLook(p, wrong, "通知から開いた", { url: "/?view=inbox", nav: "inbox", body: "inbox" });
      // 1 人ずつ出す幅ではその人格に替え、列を並べる幅では見える所に出す
      await p.goto(`${web.origin}/r/monorepo?view=members&of=${encodeURIComponent("monorepo--担当12")}`, { waitUntil: "load" });
      await expectLook(p, wrong, "人格を指すアドレス", { url: "/r/monorepo?view=members", nav: "members" });
      const seen = await p.evaluate(() => {
        const r = document.querySelector('#mcols [data-col="monorepo--担当12"]')?.getBoundingClientRect(), box = document.getElementById("mcols").getBoundingClientRect();
        return !!r && r.left >= box.left - 1 && r.right <= box.right + 1;
      });
      if (!seen) wrong.push("アドレスの人格の列が見える所にない");
    });
    report(`リポジトリの画面: / のホームから軸を選ぶと一覧の先頭のリポジトリを出し、通知から開くと通知、人格を指すアドレスはその人格の列を見せる（${what}）`, wrong);
    await ctx.close();
  }
  // サポートは一覧のリポジトリでないので、名前から移った後に軸を選ぶと、一覧の先頭のリポジトリを出す
  {
    const wrong = [];
    supportAsked = [{ id: "_support", repo: "_support", questions: [{ ...asked[0].questions[0], id: "#q99", persona: "_support" }] }];
    const { ctx, p } = await open("/?view=inbox", LARGE);
    await guarded(wrong, async () => {
      for (const [what, before] of [["イシュー", []], ["ホームを経てイシュー", ["#nav-home"]]]) {
        await p.goto(`${web.origin}/?view=inbox`, { waitUntil: "load" });
        await p.click('#inbox [data-go-persona="_support"]');
        await expectLook(p, wrong, "通知のサポートの名前", { url: "/r/_support?view=members", nav: "members" });
        for (const id of before) await p.click(id);
        await p.click("#nav-issues");
        await expectLook(p, wrong, `サポートの名前から${what}`, { url: "/r/den?view=issues", nav: "issues", repo: "den", body: "🦊den" });
      }
      // サポートからは、Alt+↑ では移らず、Alt+↓ で一覧の 1 件目へ移る（#1256）
      await p.goto(`${web.origin}/?view=inbox`, { waitUntil: "load" });
      await p.click('#inbox [data-go-persona="_support"]');
      await expectLook(p, wrong, "通知のサポートの名前", { url: "/r/_support?view=members" });
      const first = await p.$eval("#navRepos [data-nav-repo]", (el) => el.dataset.navRepo);
      await p.keyboard.press("Alt+ArrowUp");
      await expectLook(p, wrong, "サポートで Alt+↑", { url: "/r/_support?view=members" });
      await p.keyboard.press("Alt+ArrowDown");
      await expectLook(p, wrong, "サポートで Alt+↓", { url: `/r/${first}?view=members`, repo: first });
    });
    supportAsked = [];
    report("リポジトリの画面: サポートの名前から移った後にイシューを選ぶか Alt+↓ を押すと、一覧の先頭のリポジトリを出す。Alt+↑ では移らない", wrong);
    await ctx.close();
  }
  await web.close();
}

/** リポジトリ 1 つ分の記録 team から、詳細が読む get_persona（events_only）の答えを作る。 */
function personaEvents(team, input) {
  const own = eventsOfTeam(team, input.id).filter((e) => (input.after === undefined || e.seq > input.after) && (input.before === undefined || e.seq < input.before)).sort((a, b) => (input.oldest_first ? a.seq - b.seq : b.seq - a.seq));
  const limit = input.limit ?? 100;
  return { id: input.id, events: own.slice(0, limit), events_more: own.length > limit, events_range: { oldest: team.at(-1)?.seq ?? null, newest: team[0]?.seq ?? null }, versions: { started: 1_000, events: team[0]?.seq ?? 0, event_edits: 0 } };
}

/* ---------- リポジトリの画面の、押した記録の詳細（view-record.js。#1163） ----------
   イシューのログとメンバーの列で共通の部品。軸とリポジトリを替えたとき、読み直したとき、戻るの動きを見る。 */
{
  const { payloads } = recordScene;
  const team = payloads.team.shop;
  const scene = sceneAnswer(payloads);
  const answer = (tool, input) => {
    if (tool === "get_persona" && input.events_only) return personaEvents(team, input);
    if (tool === "get_issue_log") {
      const item = payloads.logs[input.issue] ?? payloads.issues.find((x) => x.issue === input.issue);
      if (!item) throw { code: "not_found", message: "見つかりません" };
      const events = item.events.filter((e) => input.before === undefined || e.seq < input.before);
      return { ...item, events: events.slice(0, input.limit ?? 20), events_more: events.length > (input.limit ?? 20) };
    }
    if (tool === "list_findings") return { repo: input.repo, issue: input.issue, rounds: [], findings_rev: 0 };
    if (tool === "list_questions") return { personas: [], questions_rev: {} };
    if (tool === "list_closed_issues") return { repo: input.repo, issues: [], more: false };
    if (tool === "list_reports") return { today: "2026-12-14", months: [], days: [], more: false };
    return scene(tool, input);
  };
  const web = await serveWeb({ css: PANEL.css, js: PANEL.js, answer });
  const PHONE = { width: 444, height: 970 }, FOLD = { width: 883, height: 852 };
  const ROW = '[data-record-seq="909"]', COMMAND = '[data-col="shop--調査担当"] [data-zoom="909"]';
  const OF = `of=${encodeURIComponent("shop--調査担当")}`;
  const look = (p) => p.evaluate(() => {
    const el = document.getElementById("record");
    return {
      url: location.pathname + location.search, open: !!el, kind: el ? (el.classList.contains("pin") ? "pin" : el.classList.contains("full") ? "full" : "over") : null,
      name: el?.querySelector(".rcname").textContent ?? null, sel: el?.querySelector(".zi.sel")?.dataset.seq ?? null, button: !!document.getElementById("recordPin"),
      picked: document.querySelectorAll("#repoBody .picked").length,
    };
  });
  const run = async (name, size, path, fn) => {
    const wrong = [];
    const ctx = await browser.newContext({ viewport: size, screen: size });
    const p = await ctx.newPage();
    p.on("pageerror", (error) => errors.push(error.message));
    const expect = async (what, want) => {
      await p.waitForTimeout(350);
      const got = await look(p);
      for (const [k, v] of Object.entries(want)) if (got[k] !== v) wrong.push(`${what}: ${k} が ${JSON.stringify(got[k])}（${JSON.stringify(v)} のはず）`);
    };
    try {
      await p.goto(`${web.origin}${path}`, { waitUntil: "load" });
      await p.waitForTimeout(400);
      await fn(p, expect, wrong);
    } catch (error) {
      wrong.push(`途中で止まった: ${error.message.split("\n")[0]}`);
    }
    report(`記録の詳細: ${name}`, wrong);
    await ctx.close();
  };
  const press = (p, sel) => p.locator(sel).evaluate((el) => (el.querySelector(".hlt, .hpt") ?? el).click());

  await run("開いたまま軸を替えても残り、リポジトリを替えると閉じる。固定したかは、軸とリポジトリを替えても、読み直しても保つ", LARGE_SCREEN, "/r/shop?view=issues&issue=55", async (p, expect, wrong) => {
    await press(p, ROW);
    await expect("押した", { url: `/r/shop?view=issues&issue=55&at=909&${OF}`, kind: "over", name: "🛒 shop/調査担当", sel: "909", button: true, picked: 1 });
    await p.evaluate(() => { document.getElementById("record").dataset.mark = "1"; });
    await p.click("#nav-members");
    await expect("重ねたままメンバーへ", { url: `/r/shop?view=members&at=909&${OF}`, kind: "over", sel: "909", picked: 1 });
    if (!(await p.evaluate(() => document.getElementById("record").dataset.mark))) wrong.push("軸を替えると、詳細の要素を作り直す");
    await p.click("#recordPin");
    await expect("固定した", { kind: "pin", sel: "909" });
    await p.click("#nav-issues");
    await expect("固定したままイシューへ", { url: `/r/shop?view=issues&at=909&${OF}`, kind: "pin", sel: "909", picked: 0 });
    await p.locator('#repoIssues [data-issue="55"]').click();
    await expect("イシューを選んだ", { url: `/r/shop?view=issues&issue=55&at=909&${OF}`, kind: "pin", sel: "909", picked: 1 });
    await p.click('[data-nav-repo="blog"]');
    await expect("リポジトリを替えた", { url: "/r/blog?view=issues", open: false });
    await p.goBack();
    await expect("戻った", { url: `/r/shop?view=issues&issue=55&at=909&${OF}`, kind: "pin", sel: "909", picked: 1 });
    await p.click("#nav-home");
    await expect("ホーム", { url: "/r/shop?view=home", open: false });
    await p.click("#nav-members");
    await expect("ホームからメンバーへ", { url: "/r/shop?view=members", open: false });
    await press(p, COMMAND);
    await expect("固定の値が残っている", { kind: "pin", sel: "909" });
    await p.reload({ waitUntil: "load" });
    await expect("読み直した", { url: `/r/shop?view=members&at=909&${OF}`, kind: "pin", name: "🛒 shop/調査担当", sel: "909", picked: 1 });
    await p.keyboard.press("Escape");
    await expect("Esc", { url: "/r/shop?view=members", open: false, picked: 0 });
    await press(p, COMMAND);
    await expect("閉じても固定の値が残っている", { kind: "pin" });
    await p.click("#recordPin");
    await expect("固定を外した", { kind: "over", sel: "909" });
  });

  await run("重ねて開いたら、戻るで閉じ、進むでまた開く。キーでも開ける", LARGE_SCREEN, "/r/shop?view=issues&issue=55", async (p, expect) => {
    await p.locator(`${ROW} [role="button"]`).focus();
    await p.keyboard.press("Enter");
    await expect("Enter", { kind: "over", sel: "909" });
    await press(p, '[data-record-seq="913"]');
    await expect("別の行", { kind: "over", sel: "913", picked: 1 });
    await p.goBack();
    await expect("戻る", { url: "/r/shop?view=issues&issue=55", open: false, picked: 0 });
    await p.goForward();
    await expect("進む", { kind: "over", sel: "913" });
    await p.click("#recordClose");
    await expect("✕", { url: "/r/shop?view=issues&issue=55", open: false });
  });

  await run("Fold では固定の値があっても重ね、ピンを出さない", FOLD, "/r/shop?view=members", async (p, expect) => {
    await p.evaluate(() => localStorage.setItem("den-record-pinned", "true"));
    await p.reload({ waitUntil: "load" });
    await p.waitForSelector(COMMAND);
    await press(p, COMMAND);
    await expect("押した", { kind: "over", sel: "909", button: false });
  });

  await run("スマホでは全面に出し、戻るで詳細、ログ、イシュー、一覧の順に閉じる", PHONE, "/r/shop?view=issues", async (p, expect, wrong) => {
    await p.locator('#repoIssues [data-issue="55"]').click();
    // ログは下のスイッチの「ログ」で出す
    await p.click("#issueTab-log");
    await p.waitForSelector(ROW);
    await press(p, ROW);
    await expect("押した", { kind: "full", sel: "909", button: false });
    const box = await p.locator("#record").boundingBox();
    if (box.x !== 0 || box.y !== 0 || box.width !== PHONE.width || box.height !== PHONE.height) wrong.push(`全面でない: ${JSON.stringify(box)}`);
    await p.goBack();
    await expect("戻る 1 回目", { url: "/r/shop?view=issues&issue=55", open: false });
    // ログの列が、横に並べた列（#repoBody）の左端にあるか。並びが動き終えてから測る
    const logShown = async () => { await p.waitForTimeout(800); return p.evaluate(() => { const b = document.getElementById("repoBody"), el = b?.querySelector(":scope > .rilog.one"); return !!el && Math.abs(el.getBoundingClientRect().left - b.getBoundingClientRect().left) < 1; }); };
    if (!(await logShown())) wrong.push("詳細を閉じると、イシューの画面まで閉じる");
    await press(p, ROW);
    await p.waitForSelector("#record");
    await p.click("#recordClose");
    await expect("✕", { url: "/r/shop?view=issues&issue=55", open: false });
    // ログの列に移って積んだ項目を外し、イシューの列に戻る（#1247）
    await p.goBack();
    await expect("戻る 2 回目", { url: "/r/shop?view=issues&issue=55", open: false });
    if (await logShown()) wrong.push("戻る 2 回目で、ログの列が残る");
    await p.goBack();
    await expect("戻る 3 回目", { url: "/r/shop?view=issues", open: false });
  });
  await web.close();
}

/* ---------- リポジトリの画面のメンバーの列（view-members.js。#1159、#1160） ----------
   den のメイン・デザイン・調査担当の記録を 900 件置く（3 人で交互。12 件に 1 件はリポジトリの記録。1 回に届くのは新しい 200 件）。通知は web.streams の event で送る。 */
{
  const base = membersScene.payloads;
  const ids = ["den", "den--デザイン", "den--調査担当"];
  const t0 = Date.now() - 1000 * 60_000;
  const ev = (seq, persona, text = `src/file-${seq}.ts`) => ({ seq, at: t0 + seq * 60_000, kind: "tool", text, tags: ["tool"], scope: "persona", persona });
  const talk = (seq, from, to, extra = {}) => ({ seq, at: t0 + seq * 60_000, kind: "talk", text: "メッセージ", tags: ["talk"], scope: "den", persona: null, from_persona: from, to_persona: to, status: "sent", body: "本文", digest: `要約 ${seq}`, flaggable: true, ...extra });
  const shared = (seq, text = `PR #${seq} が開かれた`) => ({ ...ev(seq, null, text), kind: "pr", tags: ["github"], scope: "repo", repo: "den" });
  const all = Array.from({ length: 900 }, (_, i) => (i % 12 === 5 ? shared(i + 1) : ev(i + 1, ids[i % 3]))).reverse();
  all[2] = talk(898, "den", "den--デザイン");
  const payloads = {
    ...base, daemon: { ...base.daemon, splits: [] }, team: { den: all },
    personas: base.personas.filter((p) => p.repo !== "den" || ids.includes(p.id)),
  };
  const scene = sceneAnswer(payloads);
  const calls = [];
  let hold = null; // list_repo_timeline の答えを止めておく間の Promise
  let slow = 0, broken = false; // flag_digest と詳細の読み込みを遅らせる ms と、失敗させるか（詳細は後ろ側だけ）
  let olderPage = null; // 古い記録の読み足しの答え。"fail" なら失敗する。null なら場面のまま
  const answer = async (tool, input) => {
    calls.push({ tool, input });
    if (tool === "list_questions") return { personas: [{ id: "den--デザイン", repo: "den", questions: structuredClone(base.questions) }], questions_rev: base.daemon.questions_rev };
    if (tool === "answer_question") return { repo: "den", question: { ...base.questions[0], state: "answered", answer: { choice: "今のままにする", text: null }, answered_at: Date.now() }, questions_rev: 1 };
    if (tool === "set_merge") return { mode: input.mode, issues: [], rev: 999 };
    if (tool === "turn_off") return { id: input.id };
    if (tool === "flag_digest") {
      await new Promise((resolve) => setTimeout(resolve, slow));
      if (broken) throw { code: "tool_error", message: "印を変えられません（試し）" };
      return { message: input.message, flagged: input.flagged, flagged_at: input.flagged ? Date.now() : null, rev: 5 };
    }
    if (tool === "get_persona" && input.events_only) {
      await new Promise((resolve) => setTimeout(resolve, slow));
      if (broken && input.oldest_first) throw { code: "tool_error", message: "読めません（試し）" };
      return personaEvents(payloads.team.den, input);
    }
    if (tool === "get_persona" && input.sessions_limit) return { ...scene(tool, input), sessions: base.personas.find((x) => x.id === "den").sessions ?? [{ session_id: "s2", url: "https://claude.ai/code/example-s2", started_at: t0, ended_at: t0 + 60 * 60_000 }] };
    if (tool === "list_repo_timeline" && input.before !== undefined) {
      if (hold) await hold;
      if (olderPage === "fail") throw { code: "tool_error", message: "読めません（試し）" };
      if (olderPage) return { ...scene(tool, input), events: olderPage, more: false };
    }
    return scene(tool, input);
  };
  const web = await serveWeb({ css: PANEL.css, js: PANEL.js, answer });
  const ctx = await browser.newContext({ viewport: LARGE_SCREEN, screen: LARGE_SCREEN });
  const p = await ctx.newPage();
  p.on("pageerror", (error) => errors.push(error.message));
  const url = `${web.origin}/r/den?view=members`;
  const open = async () => { await p.goto(url, { waitUntil: "load" }); await p.waitForSelector('[data-col="den--デザイン"] .q'); await p.waitForTimeout(300); };
  const versions = (events, event_edits = 0) => ({ started: 1_000, events, event_edits });
  const send = async (data) => {
    const events = data.events ?? [];
    web.streams.at(-1).event("repo", { repo: "den", more: false, updated: [], edits: [], events, versions: versions(events[0]?.seq ?? 900), ...data });
    await p.waitForTimeout(200);
  };
  /** 列ごとの、一番新しい項目が見えているか（end）、上から見えている 1 つ目の項目とその高さ、並んでいる行の数（点線は数えない）。 */
  const cols = () => p.evaluate(() => Object.fromEntries([...document.querySelectorAll("[data-col]")].map((c) => {
    const el = c.querySelector(".mflow");
    const rows = [...el.querySelectorAll(".stream > li:not(.gline)")];
    const { top, bottom } = el.getBoundingClientRect();
    const first = rows.find((li) => li.getBoundingClientRect().top >= top);
    const low = rows.at(-1)?.getBoundingClientRect().bottom;
    return [c.dataset.col, { end: low > top && low <= bottom + 1, k: first?.dataset.k, y: first && Math.round(first.getBoundingClientRect().top - top), rows: rows.length, last: rows.at(-1)?.textContent.trim() }];
  })));
  const scrollTo = async (id, top) => { await p.evaluate(([id, top]) => { document.querySelector(`[data-col="${id}"] .mflow`).scrollTop = top; }, [id, top]); await p.waitForTimeout(200); };
  const older = () => calls.filter((c) => c.tool === "list_repo_timeline" && c.input.before !== undefined).map((c) => c.input.before);
  const kept = (a, b) => a.k === b.k && Math.abs(a.y - b.y) <= 1;
  const run = async (name, fn) => {
    const wrong = [];
    try { await open(); await fn(wrong); } catch (error) { wrong.push(`途中で止まった: ${error.message.split("\n")[0]}`); }
    report(`メンバーの列: ${name}`, wrong);
  };

  /** 列 lead の一番上に見えている点線が、全部の列でそろっているか（shots-members.mjs の lineLook）。 */
  const aligned = async (page, wrong, what, lead = null) => {
    const l = await page.evaluate(lineLook, lead);
    if (!l.same || !l.n || !(l.gap <= 1)) wrong.push(`${what}: 点線がそろわない: ${JSON.stringify(l)}`);
    return l;
  };

  await run("新しい記録が届いたとき、一番新しい記録を見ていれば全部の列で追従し、さかのぼっていれば動かない。どちらでも点線はそろう", async (wrong) => {
    const fresh = (first) => [shared(first + 12, "新しい出来事"), ...[...ids].reverse().flatMap((id, i) => [ev(first + 11 - i * 2, id, `新しい ${id}`), ev(first + 10 - i * 2, id)])].sort((a, b) => b.seq - a.seq);
    if (Object.values(await cols()).some((c) => !c.end)) wrong.push("開いたとき、一番新しい記録が見えない列がある");
    const start = await aligned(p, wrong, "開いたとき");
    await send({ after: 900, events: fresh(900) });
    const now = await cols();
    // デザインの列の最後は、後から聞いた質問のカード
    for (const id of ids) if (!now[id].end || !now[id].last.startsWith(id === "den--デザイン" ? "質問" : `新しい ${id}`)) wrong.push(`${id} が追従しない: ${JSON.stringify(now[id])}`);
    const next = await aligned(p, wrong, "追従した後");
    if (next.n !== start.n + 1) wrong.push(`点線が 1 本増えない: ${start.n} → ${next.n}`);
    await scrollTo("den--デザイン", 900);
    await p.waitForTimeout(600);
    const was = await cols();
    await send({ after: 912, events: fresh(912) });
    const later = await cols();
    for (const id of ids) {
      if (later[id].rows !== was[id].rows + 2) wrong.push(`${id} の行が増えていない: ${was[id].rows} → ${later[id].rows}`);
      if (!kept(was[id], later[id])) wrong.push(`さかのぼっていた ${id} が動いた: ${JSON.stringify([was[id], later[id]])}`);
    }
    await aligned(p, wrong, "さかのぼっているとき", '[data-col="den--デザイン"]');
  });

  await run("どの列をホイールで送っても、その列の一番上に見えている点線が、全部の列で 1px 以内にそろう", async (wrong) => {
    for (const lead of [".mlog", ...ids.map((id) => `[data-col="${id}"]`)]) {
      const box = await p.locator(`${lead} .mflow`).boundingBox();
      await p.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      for (const dy of [-350, -420, 260]) {
        const was = await p.$eval(`${lead} .mflow`, (el) => el.scrollTop);
        await p.mouse.wheel(0, dy);
        await p.waitForTimeout(900);
        if ((await p.$eval(`${lead} .mflow`, (el) => el.scrollTop)) === was) wrong.push(`${lead} が動かない`);
        await aligned(p, wrong, `${lead} を ${dy} 送った`, lead);
      }
    }
    // 出来事の列の行は、メインの記録として詳細を開く
    const row = p.locator(".mlog .ev [data-zoom]").last();
    const seq = await row.getAttribute("data-zoom");
    await row.evaluate((el) => el.click());
    await p.waitForSelector("#record");
    await p.waitForTimeout(200);
    const to = new URL(p.url());
    if (`${to.pathname}${to.search}` !== `/r/den?view=members&at=${seq}`) wrong.push(`出来事の列の行を押した後のアドレスが違う: ${to.pathname}${to.search}`);
    if ((await p.textContent("#record .rcname")) !== "🦊 den") wrong.push("出来事の列の行で開いた詳細の名前がメインのものでない");
  });

  await run("詳細を開いたまま届いた記録と届き方を足し、出来事の列の全体の記録も詳細に出す。固定しても点線はそろい、押した列が隠れない", async (wrong) => {
    const detail = () => p.evaluate(() => ({ seqs: [...document.querySelectorAll("#record .ztl li[data-seq]")].map((li) => Number(li.dataset.seq)), sel: Number(document.querySelector("#record .zi.sel")?.dataset.seq ?? 0), name: document.querySelector("#record .rcname")?.textContent }));
    const survey = '[data-col="den--調査担当"]';
    await p.locator(`${survey} [data-zoom]`).last().evaluate((el) => el.click());
    await p.waitForSelector("#record .zi.sel");
    await p.waitForTimeout(300);
    const was = await detail();
    if (was.name !== "🦊 den/調査担当" || was.seqs.some((n) => n !== 898 && all.find((e) => e.seq === n).persona !== "den--調査担当" && all.find((e) => e.seq === n).scope !== "repo")) wrong.push(`調査担当のものでない記録が詳細にある: ${JSON.stringify(was)}`);
    await send({ after: 900, events: [ev(903, "den--調査担当", "届いた記録"), ev(902, "den"), shared(901)] });
    const now = await detail();
    if (!now.seqs.includes(903) || !now.seqs.includes(901) || now.seqs.includes(902)) wrong.push(`届いた記録の足し方が違う: ${now.seqs.filter((n) => n > 890).join()}`);
    if (now.sel !== was.sel) wrong.push(`選んだ記録が変わった: ${was.sel} → ${now.sel}`);
    await p.click("#recordPin");
    await p.waitForTimeout(400);
    await aligned(p, wrong, "固定した後");
    const seen = await p.evaluate((sel) => { const [col, log, el] = [sel, ".mlog", "#record"].map((s) => document.querySelector(s).getBoundingClientRect()); return col.left >= log.right - 1 && col.right <= el.left + 1; }, survey);
    if (!seen) wrong.push("固定した詳細か出来事の列に、押した列が隠れる");
    await send({ after: 903, events: [{ ...shared(904, "den を更新した"), kind: "den", tags: ["den"], scope: "den", repo: null }] });
    await p.locator('.mlog [data-zoom="904"]').evaluate((el) => el.click());
    await p.waitForTimeout(400);
    const den = await detail();
    if (den.sel !== 904 || den.name !== "🦊 den") wrong.push(`全体の記録が詳細に出ない: ${den.sel} ${den.name}`);
    // 届き方が変わったら、開いている詳細のメッセージにも当てる
    await p.locator('[data-col="den"] [data-msg="898"]').evaluate((el) => el.click());
    await p.waitForSelector('#record .zi.sel[data-seq="898"]');
    await send({ after: 904, updated: [talk(898, "den", "den--デザイン", { status: "refused" })] });
    if (!(await p.textContent('#record .zi[data-seq="898"]')).includes("断られた")) wrong.push("変わった届き方が詳細に出ない");
    // 固定した詳細のすぐ左の列でも、人格のサブメニューは列の並びの中に収まる
    await p.locator(`${survey} [data-persona-toggle]`).click();
    for (const [item, menu] of [["pact-model", "modelMenu"], ["pact-recent", "recentMenu"]]) {
      await p.click(`#${item}`);
      await p.waitForSelector(`#${menu}:not([hidden])`);
      const [sub, strip] = await p.evaluate((id) => [`#${id}`, "#mcols"].map((s) => document.querySelector(s).getBoundingClientRect().right), menu);
      if (sub > strip - 7) wrong.push(`${menu} が列の並びの右端で切れる: ${sub} ${strip}`);
    }
    await p.keyboard.press("Escape");
    await p.keyboard.press("Escape");
    await p.click("#recordPin");
    await p.click("#recordClose");
  });

  await run("開いている詳細に、手元の記録の今の形を当てる（読み直し、後から分かった相手の名前、den の起動し直し）。詳細だけが持つフィールドは残す", async (wrong) => {
    const text = (seq) => p.evaluate((seq) => document.querySelector(`#record .zi[data-seq="${seq}"]`)?.textContent ?? "", seq);
    const picked = () => p.evaluate(() => document.querySelector("#record .zi.sel")?.dataset.seq ?? null);
    const is = (what, ok, got) => { if (!ok) wrong.push(`${what}: ${JSON.stringify(got)}`); };
    const held = payloads.team.den;
    const den = { ...shared(899, "den を更新した"), kind: "den", tags: ["den"], scope: "den", repo: null };
    const unnamed = talk(898, "den", "den--デザイン", { from_persona: null, to_persona: "den", from_name: undefined });
    const agent = { ...ev(896, "den", "サブエージェント"), kind: "tool", command: "詳細だけが持つコマンド" };
    // 895 は送ったメッセージ。897 はそれが届かなかったという事実の記録で、届いた status のほうが新しい
    const sent = talk(895, "den", "den--デザイン");
    const miss = { ...ev(897, "den", "デザイン に送った（届かず）"), kind: "talk", tags: ["talk"], direction: "sent", message: 895, peer: "den--デザイン" };
    payloads.team.den = held.map((e) => ({ 899: den, 898: unnamed, 897: miss, 896: agent, 895: { ...sent, status: undefined } })[e.seq] ?? e);
    try {
      // 全体の記録は、team が詳細より後に届いても出る
      await p.goto(`${url}&at=899`, { waitUntil: "load" });
      await p.waitForSelector("#record .ztl");
      await p.waitForTimeout(300);
      await send({ after: null, more: true, events: payloads.team.den.slice(0, 200).filter((e) => e.seq !== 899) });
      await send({ after: null, more: true, events: payloads.team.den.slice(0, 200) });
      is("後から届いた全体の記録が詳細に出ない", (await picked()) === "899", await picked());
      await p.reload({ waitUntil: "load" });
      await p.waitForSelector("#record .ztl");
      await p.waitForTimeout(400);
      is("読み直すと全体の記録が消える", (await picked()) === "899", await picked());
      await p.goto(`${url}&at=898`, { waitUntil: "load" });
      await p.waitForSelector('#record .zi.sel[data-seq="898"]');
      const was = await text(898);
      await send({ after: 900, updated: [{ ...unnamed, from_name: "🦊 後から分かった相手", summary: "後から分かった見出し" }] });
      const named = await text(898);
      is("後から分かった送り主の名前が出ない", !was.includes("後から分かった相手") && named.includes("後から分かった相手"), [was, named]);
      is("届かなかったメッセージの届き方が出ない", (await text(895)).includes("届かず"), await text(895));
      // 起動し直しの後の置き換え。command は team の記録にないが、詳細には残す
      const { command, ...bare } = agent;
      const swap = (status) => send({ after: null, more: true, events: payloads.team.den.slice(0, 200).map((e) => (e.seq === 895 ? { ...sent, status } : e.seq === 896 ? { ...bare, text: "書き換わった文" } : e)) });
      await swap("refused");
      is("置き換えた後の届き方が詳細に出ない", (await text(895)).includes("断られた"), await text(895));
      await swap("delivered");
      is("後から届いたメッセージが、届かなかったまま出る", !/届かず|断られた/.test(await text(895)), await text(895));
      is("置き換えた後の記録が詳細に当たらない", (await text(896)).includes("書き換わった文"), await text(896));
      is("詳細だけが持つフィールドが消えた", (await text(896)).includes(command), await text(896));
    } finally {
      payloads.team.den = held;
    }
  });

  await run("絞り込みは全部の列に効き、開き直しても残る（リポジトリごと）。絞り込んでも点線は減らず、さかのぼっているときもそろう。何も選ばなければ、上へ送っても古い記録を読み足さない", async (wrong) => {
    /** 全部の列に出ている行の種類ごとの数（点線と質問のカードは除く）。 */
    const shown = () => p.evaluate(() => Object.fromEntries(["tool", "github"].map((t) => [t, document.querySelectorAll(`#mcols .ev .ic.${t}`).length]).concat([["msg", document.querySelectorAll("#mcols .msg").length], ["q", document.querySelectorAll("#mcols .q").length]])));
    const name = () => p.$eval("#feedPick .bpl", (el) => el.textContent);
    const start = await shown();
    const was = await aligned(p, wrong, "絞り込む前");
    if (!start.tool || !start.github || !start.msg) wrong.push(`初めに全部の種類が出ていない: ${JSON.stringify(start)}`);
    await p.click("#feedPick");
    await p.click("#feedNone");
    await p.waitForTimeout(300);
    calls.length = 0;
    await p.waitForTimeout(600);
    const none = await shown();
    if ((await name()) !== "なし" || none.tool || none.github || none.msg || none.q !== start.q) wrong.push(`「選択解除」で質問のカードのほかが残る: ${await name()} ${JSON.stringify(none)}`);
    if (older().length) wrong.push(`何も選んでいないのに古い記録を読む: ${older().join()}`);
    const words = await p.$$eval("#mcols .none", (els) => [...new Set(els.map((el) => el.textContent))].join());
    if (words !== "選んだタグの記録はありません") wrong.push(`何も選んでいない列の文が違う: ${words}`);
    // 上へ送っても（スクロールでも、上の端でさらにホイールを回しても）読まない
    const box = await p.locator('[data-col="den"] .mflow').boundingBox();
    await p.mouse.move(box.x + box.width / 2, box.y + box.height - 40);
    for (let i = 0; i < 4; i++) {
      await p.mouse.wheel(0, -20000);
      await p.waitForTimeout(250);
    }
    const top = await p.$eval('[data-col="den"] .mflow', (el) => el.scrollTop);
    if (top > 0) wrong.push(`上の端まで送れていない: ${top}`);
    if (older().length) wrong.push(`何も選んでいないのに、上へ送ると古い記録を読む: ${older().join()}`);
    await open();
    if ((await name()) !== "なし") wrong.push(`「選択解除」を覚えていない: ${await name()}`);
    await p.click("#feedPick");
    await p.click("#feedTag-tool");
    await p.waitForTimeout(800);
    const tool = await shown();
    if ((await name()) !== "タグ 1" || !tool.tool || tool.github || tool.msg) wrong.push(`tool だけの絞り込みが全部の列に効かない: ${await name()} ${JSON.stringify(tool)}`);
    const l = await aligned(p, wrong, "絞り込んだ後");
    if (l.n < was.n) wrong.push(`絞り込むと点線が減る: ${was.n} → ${l.n}`);
    await p.mouse.click(700, 890);
    if (await p.isVisible("#feedMenu")) wrong.push("外を押しても絞り込みのメニューが閉じない");
    await scrollTo("den", 900);
    await p.waitForTimeout(700);
    await aligned(p, wrong, "絞り込んでさかのぼったとき", '[data-col="den"]');
    await p.click("#feedPick");
    await p.click("#feedTag-talk");
    await p.waitForTimeout(700);
    await aligned(p, wrong, "さかのぼっている間に絞り込みを替えたとき");
    await open();
    if ((await name()) !== "タグ 2") wrong.push(`絞り込みを覚えていない: ${await name()}`);
    // 絞り込みはリポジトリごとに覚える
    const nameAt = async (path) => { await p.goto(`${web.origin}${path}`, { waitUntil: "load" }); await p.waitForSelector("#feedPick"); return name(); };
    const other = await nameAt("/r/polar?view=members");
    if (other !== "すべて") wrong.push(`ほかのリポジトリのメンバーの画面も絞られる: ${other}`);
    await open();
    await p.click("#feedPick");
    await p.click("#feedAll");
    await p.keyboard.press("Escape");
    await p.waitForTimeout(500);
    if ((await name()) !== "すべて" || (await p.isVisible("#feedMenu"))) wrong.push(`「全選択」で「すべて」に戻らないか、Esc で閉じない: ${await name()}`);
  });

  await run("上の端の近くまで戻すと古い記録を足し、見ていた行を動かさない。after が null なら足した分も捨てて置き換え、続きは一番古い seq から読み直す", async (wrong) => {
    calls.length = 0;
    const was = await cols();
    // スクロールと追加読み込みの間を見るため、答えを止めておく
    let release;
    hold = new Promise((resolve) => { release = resolve; });
    await scrollTo("den", 100);
    const at = await cols();
    release();
    hold = null;
    await p.waitForTimeout(400);
    const now = await cols();
    if (older().join() !== "701") wrong.push(`追加読み込みの before が違う: ${older().join()}`);
    if (now.den.rows <= was.den.rows) wrong.push("古い記録が足されない");
    if (!kept(at.den, now.den)) wrong.push(`足した後に見ていた行が動いた: ${JSON.stringify([at.den, now.den])}`);
    await p.waitForTimeout(600);
    await aligned(p, wrong, "古い記録を足した後", '[data-col="den"]');
    // 読んでいる途中に置き換えが届いたら、読んだ分は当てない
    hold = new Promise((resolve) => { release = resolve; });
    await scrollTo("den", 50);
    const fresh = Array.from({ length: 200 }, (_, i) => ev(1200 - i, ids[i % 3]));
    await send({ after: null, events: fresh, more: true });
    release();
    hold = null;
    await p.waitForTimeout(300);
    const swapped = await cols();
    const total = Object.values(swapped).reduce((n, c) => n + c.rows, 0);
    if (total !== 201) wrong.push(`置き換えた後の行の数が違う（200 行と質問のカード）: ${total}`);
    calls.length = 0;
    await scrollTo("den", 400);
    await scrollTo("den", 20);
    if (older()[0] !== 1001) wrong.push(`置き換えた後の続きの before が違う: ${older().join()}`);
  });

  const wheelOn = async (sel, dy) => {
    const box = await p.locator(`${sel} .mflow`).boundingBox();
    await p.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await p.mouse.wheel(0, dy);
  };

  await run("古い記録を足して基準の点線が替わり、動かしている列に見える行がなくても、見ていた所を保つ", async (wrong) => {
    const survey = '[data-col="den--調査担当"]';
    // 点線は 1 本（l1000）。調査担当には記録がない
    olderPage = [shared(995), ...Array.from({ length: 30 }, (_, i) => ev(994 - i, "den"))];
    let release;
    hold = new Promise((resolve) => { release = resolve; });
    await send({ after: null, more: true, events: [...Array.from({ length: 150 }, (_, i) => ev(1150 - i, i % 2 ? "den" : "den--デザイン")), shared(1000)] });
    const spot = () => p.evaluate(() => {
      const li = document.querySelector('.mlog li[data-k="e1000"]').getBoundingClientRect();
      return { y: li.top, seen: li.top > 0 && li.bottom < innerHeight, lines: [...document.querySelectorAll(".mlog .gline")].map((el) => el.dataset.k).join() };
    });
    await wheelOn(survey, -20000);
    await p.waitForTimeout(700);
    const was = await spot();
    release();
    hold = null;
    await p.waitForTimeout(700);
    const now = await spot();
    olderPage = null;
    if (was.lines !== "l1000" || now.lines !== "l995" || !was.seen) wrong.push(`点線が替わる形になっていない: ${JSON.stringify([was, now])}`);
    if (Math.abs(now.y - was.y) > 1) wrong.push(`見ていた記録が動いた: ${was.y} → ${now.y}`);
    if (Object.values(await cols()).some((c) => c.rows && c.end)) wrong.push("一番新しい記録へ飛んだ");
  });

  await run("最後の点線の後に 1 人だけ画面より長く記録していれば、どの列も一番新しい記録を下に見せて追従し、さかのぼって点線が見えたらそろえる", async (wrong) => {
    const survey = '[data-col="den--調査担当"]';
    const low = async (what) => {
      const v = await p.evaluate(tailLook);
      // 大きな画面（0.875 倍）では、スクロールの位置が端末の 1px（コンソールの 1.14px）ずつ丸まるので、1.5px までのずれは許す。ほかは 1px
      const slack = (await p.evaluate(() => document.documentElement.currentCSSZoom ?? 1)) < 1 ? 1.5 : 1;
      if (v.some((n) => Math.abs(n - v[0]) > slack || n < 0 || n > 40)) wrong.push(`${what}、一番新しい記録が下に見えない列がある: ${v.join()}`);
    };
    const solo = [...Array.from({ length: 100 }, (_, i) => ev(1100 - i, "den--調査担当")), shared(1000), ev(999, "den"), ev(998, "den--デザイン"), ev(997, "den")];
    await send({ after: null, events: solo });
    await low("開いたとき");
    await send({ after: 1100, events: [ev(1102, "den--調査担当"), ev(1101, "den")] });
    await low("新しい記録が届いた後");
    await wheelOn(survey, -300);
    await p.waitForTimeout(700);
    const held = await p.evaluate(tailLook);
    if (held[1] > 40 || held[1] < 0) wrong.push(`点線が見えないうちに、ほかの列が動いた: ${held.join()}`);
    await wheelOn(survey, -20000);
    await p.waitForTimeout(900);
    await aligned(p, wrong, "点線が見えた後", survey);
    await wheelOn(survey, 20000);
    await p.waitForTimeout(900);
    await low("下まで戻した後");
  });

  await run("記録のない列があれば、点線だけで画面が埋まっても古い記録を読み足す。読めなかったときは、次のホイールで読み直す", async (wrong) => {
    payloads.team.den = all.filter((e) => e.persona !== "den--調査担当");
    calls.length = 0;
    await open();
    await p.waitForTimeout(600);
    payloads.team.den = all;
    if (older().length !== 3) wrong.push(`読み切るまで読み足さない: ${older().join()}`);
    await open();
    calls.length = 0;
    olderPage = "fail";
    await wheelOn('[data-col="den"]', -800);
    await p.waitForTimeout(400);
    const failed = older().length;
    olderPage = null;
    await wheelOn('[data-col="den"]', -60);
    await p.waitForTimeout(400);
    if (!failed || older().length <= failed) wrong.push(`失敗した後に読み直さない: ${failed} → ${older().length}`);
  });

  await run("つなぐときは repo を送り、離れて戻ったら最後に届いたリビジョンからの差分を受ける。書き換えと届き方の変化を当てる", async (wrong) => {
    const first = web.streams.at(-1).query;
    if (first.repo !== "den" || "id" in first || "events" in first) wrong.push(`初めのクエリが違う: ${JSON.stringify(first)}`);
    await send({ after: 900, versions: versions(905, 3), updated: [talk(898, "den", "den--デザイン", { status: "refused" })], edits: [{ seq: 898, rev: 3, digest: "直した要約", act: null, flagged_at: null, flaggable: true }] });
    const bubbles = () => p.$$eval('.bub[data-msg="898"]', (els) => els.map((el) => [el.closest("[data-col]").dataset.col, el.textContent, el.parentElement.querySelector(".bmiss")?.textContent ?? null]));
    const want = JSON.stringify([["den", "直した要約", "断られた"], ["den--デザイン", "直した要約", null]]);
    if (JSON.stringify(await bubbles()) !== want) wrong.push(`書き換えが当たらない: ${JSON.stringify(await bubbles())}`);
    await p.click("#nav-home");
    await p.waitForTimeout(300);
    await p.click("#nav-members");
    await p.waitForSelector('[data-col="den"] .ev');
    await p.waitForTimeout(300);
    const again = web.streams.at(-1).query;
    if (again.repo !== "den" || again.events !== "905" || again.event_edits !== "3" || again.started !== "1000") wrong.push(`戻ったときのクエリが違う: ${JSON.stringify(again)}`);
    if (JSON.stringify(await bubbles()) !== want) wrong.push("戻ったら手元の記録が消えた");
  });

  await run("人格のメニュー・マージ権・質問のカード・フラグは、押した列の人格に効く", async (wrong) => {
    calls.length = 0;
    const called = (tool) => calls.filter((c) => c.tool === tool).map((c) => c.input);
    await p.click('[id="mergePick-den--調査担当"]');
    await p.click("#mmenu-all");
    await p.click('[id="personaPick-den--デザイン"]');
    if (await p.$("#mergeMenu")) wrong.push("ほかの列のメニューを開いても、マージ権のメニューが閉じない");
    await p.click("#pact-turn_off");
    await p.click('[data-col="den--デザイン"] .q [data-choice], [data-col="den--デザイン"] .q .qch button, [data-col="den--デザイン"] .q ol button');
    await p.waitForTimeout(300);
    if (called("set_merge")[0]?.id !== "den--調査担当" || called("set_merge")[0]?.mode !== "all") wrong.push(`set_merge が違う: ${JSON.stringify(called("set_merge"))}`);
    if (called("turn_off")[0]?.id !== "den--デザイン") wrong.push(`turn_off が違う: ${JSON.stringify(called("turn_off"))}`);
    if (called("answer_question")[0]?.id !== "#q61") wrong.push(`answer_question が違う: ${JSON.stringify(called("answer_question"))}`);
    await p.click('[data-col="den--デザイン"] .bub[data-msg="898"]', { button: "right" });
    await p.waitForSelector("#flagMenu");
    const owners = await p.$$eval("#flagMenu", (els) => els.map((el) => el.closest("[data-col]").dataset.col));
    if (owners.join() !== "den--デザイン") wrong.push(`フラグのメニューの列が違う: ${owners.join()}`);
    await p.click("#flagMenu [data-flag-set]");
    await p.waitForTimeout(200);
    if (called("flag_digest")[0]?.message !== 898) wrong.push("flag_digest を呼ばない");
    if ((await p.$$(".mflow .bmark")).length !== 2) wrong.push("フラグの印が送り主と宛先の両方の列に付かない");
    await p.click('[data-col="den--デザイン"] .bub[data-msg="898"]');
    await p.waitForSelector('#record .zi.sel[data-seq="898"]');
    const to = new URL(p.url());
    if (to.pathname !== "/r/den" || to.searchParams.get("of") !== "den--デザイン" || to.searchParams.get("at") !== "898") wrong.push(`吹き出しを押した後のアドレスが違う: ${to.pathname}${to.search}`);
    // 同じメッセージの吹き出しは 2 つの列にあるが、色を付けるのは押した列だけ
    const picked = await p.$$eval("#mcols .picked", (els) => els.map((el) => el.closest("[data-col]").dataset.col));
    if (picked.join() !== "den--デザイン") wrong.push(`色の付いた列が違う: ${picked.join()}`);
  });

  await run("要約の吹き出しを長押しすると、詳細を開かずにフラグのメニューを出す。選ぶと返事を待たずに旗を付け外しし、失敗したら戻して知らせる。外を押す・Esc では変えずに閉じ、作り直しに入ったら閉じる", async (wrong) => {
    const BUB = '[data-col="den"] .bub[data-msg="898"]';
    const look = () => p.evaluate(() => ({ item: document.querySelector("#flagMenu [data-flag-set]")?.textContent.trim() ?? null, marks: document.querySelectorAll(".mflow .bmark").length, record: !!document.getElementById("record") }));
    const is = async (what, want) => {
      const got = await look();
      for (const [k, v] of Object.entries({ record: false, ...want })) if (got[k] !== v) wrong.push(`${what}: ${k} が ${JSON.stringify(got[k])}（${JSON.stringify(v)} のはず）`);
    };
    const hold = async (ms = 650) => {
      const box = await p.locator(BUB).boundingBox();
      await p.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await p.mouse.down();
      await p.waitForTimeout(ms);
      await p.mouse.up();
      await p.waitForTimeout(150);
    };
    const choose = () => p.click("#flagMenu [data-flag-set]");
    calls.length = 0;
    try {
      await hold();
      await is("長押し", { item: "要約がおかしい", marks: 0 });
      await p.click(BUB);
      await is("外を押した", { item: null, marks: 0 });
      await hold();
      await p.keyboard.press("Escape");
      await is("Esc", { item: null, marks: 0 });
      // ほかに開いているメニューは、長押しで閉じる。フラグのメニューの外の操作は、閉じたうえで通す
      await p.click("#feedPick");
      await hold();
      await is("絞り込みを開いたまま長押し", { item: "要約がおかしい" });
      if (await p.isVisible("#feedMenu")) wrong.push("長押しでフラグのメニューを開いても、絞り込みのメニューが残る");
      await p.click("#feedPick");
      await is("外の操作", { item: null });
      if (!(await p.isVisible("#feedMenu"))) wrong.push("フラグのメニューを開いている間の外の操作が通らない");
      await p.keyboard.press("Escape");
      if (calls.some((c) => c.tool === "flag_digest")) wrong.push("閉じただけで flag_digest を呼んだ");
      slow = 400;
      await hold();
      await choose();
      await p.waitForTimeout(100);
      await is("選んだ直後", { item: null, marks: 2 });
      await p.waitForTimeout(600);
      await is("返事の後", { marks: 2 });
      await p.click(BUB, { button: "right" });
      await is("旗の付いた吹き出しの右クリック", { item: "フラグを外す" });
      await choose();
      await p.waitForTimeout(600);
      await is("外した", { item: null, marks: 0 });
      broken = true;
      await hold();
      await choose();
      await p.waitForSelector("#toasts .toast", { timeout: 2000 }).catch(() => wrong.push("失敗しても知らせを出さない"));
      await is("失敗した", { marks: 0 });
      broken = false;
      const sent = calls.filter((c) => c.tool === "flag_digest").map((c) => c.input);
      if (JSON.stringify(sent) !== JSON.stringify([true, false, true].map((flagged) => ({ message: 898, flagged })))) wrong.push(`flag_digest の引数が違う: ${JSON.stringify(sent)}`);
      // 開いている間に要約の作り直しに入ったら閉じ、新しい要約が届いても出し直さない
      await hold();
      const edit = (rev, digest) => send({ after: 900, versions: versions(900, rev), edits: [{ seq: 898, rev, digest, act: null, flagged_at: null, flaggable: true }] });
      await edit(6, null);
      await is("作り直しに入った", { item: null });
      await edit(7, "新しい要約");
      await is("新しい要約が届いた", { item: null });
      // 作り直せない要約では出さない。短く押したときは詳細を開く
      await send({ after: 900, versions: versions(900, 8), edits: [{ seq: 898, rev: 8, digest: "本文の頭", act: null, flagged_at: null, flaggable: false }] });
      await p.click(BUB, { button: "right" });
      await is("作り直せない要約", { item: null });
      await hold(150);
      await is("短く押した", { item: null, record: true });
    } finally {
      slow = 0;
      broken = false;
    }
  });

  /** 開いている詳細の、項目の seq、押した項目とその真ん中からのずれ、両端までの距離、読み込み中の文、タイトルのある項目。 */
  const zoom = () => p.evaluate(() => {
    const el = document.getElementById("zoomScroll");
    const items = [...el.querySelectorAll(".ztl > li.zi")], sel = el.querySelector(".ztl > li.zi.sel");
    const middle = (x) => { const { top, bottom } = x.getBoundingClientRect(); return (top + bottom) / 2; };
    return {
      seqs: items.map((li) => Number(li.dataset.seq)), sel: sel ? Number(sel.dataset.seq) : null,
      off: sel && Math.abs(middle(sel) - middle(el)),
      top: el.scrollTop, bottom: el.scrollHeight - el.scrollTop - el.clientHeight,
      loading: [...el.querySelectorAll(".zload")].map((n) => n.textContent.trim()).join(),
      titled: items.filter((li) => li.querySelector(".zsub")).map((li) => Number(li.dataset.seq)),
    };
  });
  const zoomCalls = () => calls.filter((c) => c.tool === "get_persona" && c.input.events_only).map((c) => c.input);
  /** メインの列の下から n 番目の記録の行を押し、その seq を返す。 */
  const pressRow = async (n) => {
    const row = p.locator('[data-col="den"] .ev [data-zoom]');
    const el = row.nth((await row.count()) - n);
    const seq = Number(await el.getAttribute("data-zoom"));
    await el.evaluate((x) => x.click());
    return seq;
  };
  /** 詳細の読み足しが終わるのを待つ。 */
  const zoomDone = () => p.waitForFunction(() => !document.querySelector("#zoomScroll .zload"), null, { timeout: 8000 });

  await run("行を押すと前後を 5 件ずつ読んで真ん中に出し、端に近づくと 10 件ずつ読み足して、見ている位置を動かさない。持つのは 300 件までで、外した側は戻ると読み直す。片方を読めなければ「読み直す」を出す", async (wrong) => {
    const own = eventsOfTeam(all, "den").map((e) => e.seq);
    // タイトルのない PR の記録の読み直し（次の run で見る）を混ぜないよう、タイトルを付けておく
    payloads.team.den = all.map((e) => (e.kind === "pr" ? { ...e, title: "タイトル" } : e));
    try {
      await open();
      calls.length = 0;
      const target = await pressRow(30);
      await p.waitForSelector("#zoomScroll .ztl");
      await p.waitForTimeout(800);
      const s = await zoom();
      if (s.sel !== target || s.off > 2) wrong.push(`押した項目が真ん中にない: ${s.sel}（${target}） ${s.off}px`);
      if (s.top < 600 || s.bottom < 600) wrong.push(`画面を埋めるまで読み足していない: 上 ${s.top}px、下 ${s.bottom}px`);
      const [first, second, ...rest] = zoomCalls();
      if (![first, second].some((c) => c?.before === target + 1 && c.limit === 5) || ![first, second].some((c) => c?.after === target && c.oldest_first && c.limit === 5)) wrong.push(`前後を 5 件ずつ読んでいない: ${JSON.stringify([first, second])}`);
      if (!rest.length || rest.length > 4 || rest.some((c) => c.limit < 10 || c.limit > 100)) wrong.push(`画面を埋める読みが違う: ${JSON.stringify(rest)}`);

      /** 端へ送り、その端の項目が、読み足した後も同じ高さにあるか。 */
      const edge = async (side, sign, right) => {
        slow = 400;
        calls.length = 0;
        const was = await zoom();
        const mark = await p.evaluate((side) => {
          const el = document.getElementById("zoomScroll");
          el.scrollTop = side === "old" ? 0 : el.scrollHeight;
          const lis = [...el.querySelectorAll(".ztl > li.zi")], li = lis.at(side === "old" ? 0 : -1);
          return { seq: li.dataset.seq, y: li.getBoundingClientRect().top };
        }, side);
        await p.waitForTimeout(200);
        if ((await zoom()).loading !== sign) wrong.push(`読んでいる間の印が違う: ${(await zoom()).loading}（${sign}）`);
        await zoomDone();
        const now = await zoom();
        const y = await p.$eval(`#zoomScroll [data-seq="${mark.seq}"]`, (li) => li.getBoundingClientRect().top).catch(() => null);
        if (y === null || Math.abs(y - mark.y) > 1) wrong.push(`${sign}の後に見ている位置がずれた: ${mark.y} → ${y}`);
        if (!(side === "old" ? now.seqs[0] < was.seqs[0] : now.seqs.at(-1) > was.seqs.at(-1))) wrong.push(`${sign}の後に項目が増えない`);
        if (!zoomCalls().length || !zoomCalls().every((c) => c.limit === 10 && right(c))) wrong.push(`端の読み方が違う: ${JSON.stringify(zoomCalls())}`);
        slow = 0;
      };
      await edge("old", "前を読み込んでいます", (c) => c.before !== undefined);
      // 一番古い記録まで戻す
      for (let i = 0; i < 80 && (await zoom()).seqs[0] !== own.at(-1); i++) {
        await p.evaluate(() => { document.getElementById("zoomScroll").scrollTop = 0; });
        await p.waitForTimeout(80);
      }
      const far = await zoom();
      if (far.seqs[0] !== own.at(-1)) wrong.push(`一番古い記録まで読まない: ${far.seqs[0]}`);
      if (far.seqs.length > 300 || far.seqs.includes(own[0])) wrong.push(`300 件を超えても、遠い側を外さない: ${far.seqs.length} 件`);
      await edge("new", "続きを読み込んでいます", (c) => c.after !== undefined && c.oldest_first);

      broken = true;
      await p.click("#recordClose");
      const again = await pressRow(20);
      await p.waitForSelector("#zoomScroll [data-zoom-retry]", { timeout: 3000 }).catch(() => wrong.push("片方が読めなくても「読み直す」を出さない"));
      if (await p.$("#zoomScroll .ztl")) wrong.push("片方が読めないのに記録を並べた");
      broken = false;
      await p.click("#zoomScroll [data-zoom-retry]");
      await p.waitForSelector("#zoomScroll .ztl", { timeout: 3000 });
      if ((await zoom()).sel !== again) wrong.push(`読み直した後に、押した項目の印がない: ${(await zoom()).sel}`);
    } finally {
      payloads.team.den = all;
      slow = 0;
      broken = false;
    }
  });

  await run("タイトルのない PR の記録を詳細に出すと読み直し、den が書き足したタイトルは通知から当てて、見ている位置を動かさない。記録が置き換わったら、タイトルのない範囲を読み直す", async (wrong) => {
    payloads.team.den = all.map((e) => (e.persona === "den" ? { ...e, kind: "github", tags: ["github"], url: "https://github.com/example/den/pull/1" } : e));
    try {
      await open();
      calls.length = 0;
      const target = await pressRow(30);
      await p.waitForSelector("#zoomScroll .ztl");
      await p.waitForTimeout(1000);
      const rereads = () => zoomCalls().filter((c) => c.oldest_first && c.limit === 100);
      if (!rereads().length) wrong.push("タイトルのない記録を足しても読み直していない");
      // 人がスクロールした後に、上に隠れた項目と押した項目へタイトルを書き足す
      const box = await p.locator("#zoomScroll").boundingBox();
      await p.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await p.mouse.wheel(0, 40);
      await p.waitForTimeout(400);
      const y = () => p.$eval(`#zoomScroll [data-seq="${target}"]`, (li) => li.getBoundingClientRect().top);
      const before = await y();
      const hidden = await p.evaluate(() => { const el = document.getElementById("zoomScroll"); return [...el.querySelectorAll(".ztl > li.zi")].filter((li) => li.offsetTop + li.offsetHeight <= el.scrollTop && li.textContent.includes("src/file-")).map((li) => Number(li.dataset.seq)); });
      const edited = [...hidden.slice(-3), target];
      if (edited.length !== 4 || (await zoom()).titled.length) wrong.push(`確かめる形になっていない: ${edited.join()}`);
      calls.length = 0;
      await send({ after: 900, versions: versions(900, 1), edits: edited.map((seq) => ({ seq, rev: 1, title: "書き足したタイトル" })) });
      await p.waitForTimeout(300);
      if ((await zoom()).titled.join() !== edited.join()) wrong.push(`書き足したタイトルが詳細に出ない: ${(await zoom()).titled.join()}（${edited.join()}）`);
      if (Math.abs((await y()) - before) > 1) wrong.push(`タイトルを足すと見ている位置がずれる: ${before} → ${await y()}`);
      if (rereads().length) wrong.push("タイトルが届いたのに読み直した");
      const oldest = (await zoom()).seqs[0];
      await send({ after: null, more: true, events: payloads.team.den.slice(0, 200) });
      await p.waitForTimeout(500);
      if (rereads()[0]?.after !== oldest - 1) wrong.push(`置き換わった後に、タイトルのない範囲から読み直していない: ${JSON.stringify(rereads()[0])}（${oldest}）`);
    } finally {
      payloads.team.den = all;
    }
  });

  await run("開いている間は列の並びを保つ。増えた担当は、日記を待っていた列の場所に、なければ最後に足す。開き直すと並べ直す", async (wrong) => {
    const order = () => p.$$eval("#mcols .mcol:not(.mlog)", (els) => els.map((el) => `${el.id.startsWith("wait-") ? "待ち:" : ""}${el.getAttribute("aria-label")}`).join());
    const same = async (what, want) => { const got = await order(); if (got !== want) wrong.push(`${what}: ${got}（${want} のはず）`); };
    const other = payloads.personas.filter((x) => x.repo !== "den");
    const [den, design, survey] = ids.map((id) => payloads.personas.find((x) => x.id === id));
    const worker = (role) => ({ ...survey, id: `den--${role}`, role, display_name: `den/${role}`, last_active: Date.now() });
    const push = async (personas, splits = []) => {
      web.streams.at(-1).event("personas", { ...scene("list_personas", {}), personas: [...personas, ...other], daemon: { ...payloads.daemon, splits } });
      await p.waitForTimeout(200);
    };
    const wait = { id: "den--文書", repo: "den", name: "文書", group: null, from: "den--デザイン", from_name: "den/デザイン", asked_at: Date.now() };
    await same("開いたとき", "メイン,デザイン,調査担当");
    await push([den, { ...survey, last_active: Date.now() }, { ...design, state: "offline" }]);
    await same("最後に動いた時刻と状態が変わった", "メイン,デザイン,調査担当");
    await push([den, survey, design], [wait]);
    await same("日記を待つ増やしが出た", "メイン,デザイン,調査担当,待ち:文書");
    await push([den, worker("新入り"), survey, design], [wait]);
    await same("待っていない担当が増えた", "メイン,デザイン,調査担当,待ち:文書,新入り");
    await push([worker("文書"), worker("新入り"), den, survey, design]);
    await same("待っていた担当が一覧に出た", "メイン,デザイン,調査担当,文書,新入り");
    await push([den, { ...survey, last_active: Date.now() }, { ...design, state: "offline" }]);
    await p.click("#nav-issues");
    await p.waitForSelector("#mcols", { state: "detached" });
    await p.click("#nav-members");
    await p.waitForSelector("#mcols .mcol");
    await p.waitForTimeout(100);
    const again = await order();
    if (!again.startsWith("メイン,調査担当,デザイン")) wrong.push(`開き直しても並べ直さない: ${again}`);
  });
  await ctx.close();

  // 指で勢いよく送る（Fold の幅とスマホの幅。CPU を 4 倍遅くする）。送っている間に、動かしている列が逆へ戻らないかも見る
  for (const [width, height, lead] of [[883, 852, '[data-col="den"]'], [883, 852, ".mlog"], [444, 970, '[data-col="den"]']]) {
    const wrong = [];
    const tctx = await browser.newContext({ viewport: { width, height }, screen: { width, height }, hasTouch: true, isMobile: true });
    const t = await tctx.newPage();
    t.on("pageerror", (error) => errors.push(error.message));
    try {
      await t.goto(url, { waitUntil: "load" });
      await t.waitForSelector('[data-col="den--デザイン"] .q');
      await t.locator(`${lead} .mflow`).evaluate((el) => el.closest(".mcol").scrollIntoView({ inline: "end" }));
      await t.waitForTimeout(500);
      const cdp = await tctx.newCDPSession(t);
      await cdp.send("Emulation.setCPUThrottlingRate", { rate: 4 });
      const box = await t.locator(`${lead} .mflow`).boundingBox();
      for (const [name, dy] of [["上へさかのぼる", 500], ["もう一度さかのぼる", 500], ["下へ戻す", -400]]) {
        await t.evaluate((lead) => {
          const el = document.querySelector(`${lead} .mflow`);
          const log = (window.__fling = { frames: [], on: true });
          const tick = () => { log.frames.push({ top: el.scrollTop, rows: el.querySelectorAll("li").length }); if (log.on) requestAnimationFrame(tick); };
          requestAnimationFrame(tick);
        }, lead);
        // 約 130ms で払って離す。時刻を付け、答えを待たずに続けて送ると、離した後もブラウザの慣性で動き続ける
        const x = box.x + Math.min(box.width, width - box.x) / 2, y = box.y + box.height / 2 - dy / 2;
        const t0 = Date.now() / 1000;
        const touch = (type, i) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints: type === "touchEnd" ? [] : [{ x, y: y + (dy * i) / 8 }], timestamp: t0 + i * 0.016 });
        const sent = [touch("touchStart", 0)];
        for (let i = 1; i <= 8; i++) {
          await new Promise((resolve) => setTimeout(resolve, 16));
          sent.push(touch("touchMove", i));
        }
        sent.push(touch("touchEnd", 9));
        await Promise.all(sent);
        await t.waitForTimeout(3500);
        const frames = await t.evaluate(() => { window.__fling.on = false; return window.__fling.frames; });
        const sign = Math.sign(dy);
        // 記録を足したフレームは、足した高さだけ scrollTop が変わるので除く
        const steps = frames.slice(1).map((f, i) => (f.rows === frames[i].rows ? (f.top - frames[i].top) * sign : 0));
        const moved = -steps.reduce((sum, d) => sum + d, 0);
        const back = Math.max(...steps);
        if (dy > 0 && moved < dy * 1.5) wrong.push(`${name}: 離した後に慣性で動かない（${moved}px）`);
        if (back > 1) wrong.push(`${name}: 送っている列が逆へ ${back}px 戻った`);
        // 1 人ずつ出す幅では、点線の高さを列でそろえない（移った先の時刻は、下の「1 人ずつ」で見る）
        if (width !== 444) await aligned(t, wrong, name, lead);
      }
      if (width === 883 && lead !== ".mlog") {
        // 出来事の列に指を置いて止めておき、その間も払った列を毎フレーム動かす（送った指ではブラウザが慣性を止めるので、慣性の続きは代わりに作る）
        const other = await t.locator(".mlog .mflow").boundingBox();
        /** 払った列を 400ms 動かし、その間に出来事の列が動いた一番大きい幅を返す。 */
        const drift = () => t.evaluate(() => new Promise((resolve) => {
          const [log, main] = [".mlog", '[data-col="den"]'].map((sel) => document.querySelector(`${sel} .mflow`));
          const from = log.scrollTop, start = performance.now();
          let far = 0;
          const tick = () => {
            far = Math.max(far, Math.abs(log.scrollTop - from));
            if (performance.now() - start > 400) return resolve(far);
            main.scrollTop -= 12;
            requestAnimationFrame(tick);
          };
          tick();
        }));
        await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: other.x + 100, y: other.y + 300 }] });
        await t.waitForTimeout(200);
        const held = await drift();
        // touchEnd だと、行を押したことになって詳細へ移る
        await cdp.send("Input.dispatchTouchEvent", { type: "touchCancel", touchPoints: [] });
        await t.waitForTimeout(200);
        const free = await drift();
        if (held > 1) wrong.push(`指を置いて止めている列が ${held}px 動いた`);
        if (free < 20) wrong.push(`指を離した後も、ほかの列に合わせて動かない（${free}px）`);
      }
    } catch (error) {
      wrong.push(`途中で止まった: ${error.message.split("\n")[0]}`);
    }
    report(`メンバーの列: 幅 ${width} で ${lead} を指で勢いよく送っても、その列は逆へ戻らない${width === 444 ? "" : "。止まると点線が 1px 以内にそろう"}${width === 883 && lead !== ".mlog" ? "。払った後に別の列に指を置いて止めている間、その列は動かない" : ""}`, wrong);
    await tctx.close();
  }

  // 1 人ずつ出す幅（#1162）
  {
    const wrong = [];
    const tctx = await browser.newContext({ viewport: { width: 444, height: 970 }, screen: { width: 444, height: 970 }, hasTouch: true, isMobile: true });
    const t = await tctx.newPage();
    t.on("pageerror", (error) => errors.push(error.message));
    const same = (what, got, want) => { if (JSON.stringify(got) !== JSON.stringify(want)) wrong.push(`${what}: ${JSON.stringify(got)}（${JSON.stringify(want)} のはず）`); };
    const look = () => t.evaluate(oneLook);
    const at = (l) => [l.on, l.tab, l.shown];
    const near = (what, a, b) => { if (!a.stamp || !(Math.abs(a.stamp.y - b.lines[a.stamp.k]) <= 1)) wrong.push(`${what}: ${JSON.stringify([a.stamp, b.lines[a.stamp?.k]])}`); };
    const tap = async (id) => { await t.tap(`[data-member-tab="${id}"]`); await t.waitForTimeout(900); return look(); };
    try {
      await t.goto(url, { waitUntil: "load" });
      await t.waitForSelector('[data-col="den--デザイン"] .q');
      await t.waitForTimeout(500);
      const cdp = await tctx.newCDPSession(t);
      const swipe = async (dx) => {
        const x = 222 - dx / 2, y = 300;
        await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] });
        for (let i = 1; i <= 8; i++) {
          await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: x + (dx * i) / 8, y }] });
          await t.waitForTimeout(16);
        }
        await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
        await t.waitForTimeout(1200);
        return look();
      };
      same("開いたとき", at(await look()), ["メイン", "メイン", true]);
      same("左へ払った", at(await swipe(-260)), ["デザイン", "デザイン", true]);
      same("もう一度左へ払った", at(await swipe(-260)), ["調査担当", "調査担当", true]);
      same("最後の人格で左へ払った", at(await swipe(-260)), ["調査担当", "調査担当", true]);
      same("右へ払った", at(await swipe(260)), ["デザイン", "デザイン", true]);
      same("タブを押した", at(await tap("den")), ["メイン", "メイン", true]);
      // 指を離した直後の click で列を替える（el.click() では、指を離した後の待ちを通らない）
      await t.tap('[data-col="den"] a[data-go-persona="den--デザイン"]');
      await t.waitForTimeout(900);
      same("会話の相手の名前を指で押した", at(await look()), ["デザイン", "デザイン", true]);
      same("タブで戻した", at(await tap("den")), ["メイン", "メイン", true]);

      await t.$eval('[data-col="den"] .mflow', (el) => { el.scrollTop -= 1500; });
      await t.waitForTimeout(500);
      const was = await look();
      near("払って移ると、見ていた時刻のあたりにない", was, await swipe(-260));
      near("払って戻ると、見ていた時刻のあたりにない", was, await swipe(260));
      near("タブで移ると、見ていた時刻のあたりにない", was, await tap("den--調査担当"));
      // さかのぼっている間に新しい記録が届いても、どの人格でも見ていた所を保つ
      web.streams.at(-1).event("repo", { repo: "den", more: false, updated: [], edits: [], after: 900, events: [shared(903, "新しい出来事"), ev(902, "den"), ev(901, "den--調査担当")], versions: versions(903) });
      await t.waitForTimeout(300);
      near("新しい記録が届くと動いた", was, await look());
      near("届いた後に戻ると、見ていた時刻のあたりにない", was, await tap("den"));

      // 幅を変えて戻しても、選んだ人格のまま
      await tap("den--デザイン");
      await t.setViewportSize({ width: 400, height: 900 });
      await t.waitForTimeout(400);
      same("幅を変えた", at(await look()), ["デザイン", "デザイン", true]);
      await t.setViewportSize({ width: 883, height: 852 });
      await t.waitForSelector("#mcols:not(.one)");
      same("列を並べる幅のタブの数", await t.$$eval("#memberTabs", (els) => els.length), 0);
      await t.setViewportSize({ width: 444, height: 970 });
      await t.waitForSelector("#memberTabs");
      await t.waitForTimeout(400);
      same("幅を戻した", at(await look()), ["デザイン", "デザイン", true]);
      // 左端の列を残す幅（レールを並べない幅と、一覧を並べる幅）から戻しても、その列の右に見えていた人格のまま
      for (const width of [830, 1280]) {
        await t.setViewportSize({ width, height: 852 });
        await t.waitForSelector("#mcols.pin");
        await t.waitForTimeout(400);
        await t.setViewportSize({ width: 444, height: 970 });
        await t.waitForSelector("#memberTabs");
        await t.waitForTimeout(400);
        same(`${width}px から幅を戻した`, at(await look()), ["デザイン", "デザイン", true]);
      }

      // Fold を開いても閉じても、見ていた点線を同じ高さに保つ。一番新しい記録を見ていたら、一番新しい記録のまま
      /** 左端に見えているメンバーの列の id と、その列の点線ごとの高さ。 */
      const wide = () => t.evaluate(() => {
        const edge = document.getElementById("mcols").getBoundingClientRect().left;
        const col = [...document.querySelectorAll("#mcols > [data-member]")].find((c) => { const r = c.getBoundingClientRect(); return r.right - edge >= r.width / 2; });
        const flow = col.querySelector(".mflow"), top = flow.getBoundingClientRect().top;
        return { id: col.dataset.member, high: flow.clientHeight, lines: Object.fromEntries([...flow.querySelectorAll(".gline")].map((li) => { const r = li.getBoundingClientRect(); return [li.dataset.k, (r.top + r.bottom) / 2 - top]; })) };
      });
      const unfold = async () => { await t.setViewportSize({ width: 883, height: 852 }); await t.waitForSelector("#mcols:not(.one)"); await t.waitForTimeout(500); return wide(); };
      const fold = async () => { await t.setViewportSize({ width: 444, height: 970 }); await t.waitForSelector("#memberTabs"); await t.waitForTimeout(500); return look(); };
      await t.$eval('[data-col="den--デザイン"] .mflow', (el) => { el.scrollTop = el.scrollHeight; });
      await t.waitForTimeout(500);
      same("一番下まで戻した後の残り", (await look()).lows.map(Math.round), [0, 0, 0]);
      await unfold();
      const low = await t.evaluate(lineLook);
      if (low.hidden) wrong.push(`一番新しい記録を見ていて開くと、一番新しい記録が見えない列がある: ${low.hidden}`);
      same("一番新しい記録を見ていて閉じた", (await fold()).lows.map(Math.round), [0, 0, 0]);
      for (const up of [300, 900]) {
        await t.$eval('[data-col="den--デザイン"] .mflow', (el, up) => { el.scrollTop -= up; }, up);
        await t.waitForTimeout(500);
        const one = await look();
        const opened = await unfold();
        same(`${up} さかのぼって開いたときの左端`, opened.id, "den--デザイン");
        near(`${up} さかのぼって開くと、見ていた時刻のあたりにない`, one, opened);
        await aligned(t, wrong, `${up} さかのぼって開いた`);
        near(`${up} さかのぼって開いて閉じると、見ていた時刻のあたりにない`, one, await fold());
      }
      // 開いた幅でさかのぼり、横に送ってから閉じると、左端に見えていた人格を同じ時刻で出す
      await unfold();
      await t.$eval('[data-col="den--デザイン"] .mflow', (el) => { el.scrollTop -= 400; });
      await t.$eval("#mcols", (el) => { el.scrollLeft = 0; });
      await t.waitForTimeout(900);
      const before = await wide();
      same("横に送った後の左端", before.id, "den");
      const closed = await fold();
      same("横に送って閉じた", at(closed), ["メイン", "メイン", true]);
      // 点線の間の高さは形によって違うので、目印にした 1 本だけが同じ高さに来る
      const moved = Object.entries(before.lines).filter(([, y]) => y >= 0 && y <= before.high).map(([k, y]) => [k, Math.round(y), Math.round(closed.lines[k] - y)]);
      if (!moved.some(([, , by]) => Math.abs(by) <= 1)) wrong.push(`開いた幅でさかのぼって閉じると、見えていた点線がどれも同じ高さにない: ${JSON.stringify(moved)}`);
      await tap("den--デザイン");

      // 点線の下の出来事は、どの人格の列でも、その場の全面に、メインの記録として詳細を開く。閉じると、同じ人格の同じ位置に戻る
      await t.$eval('[data-col="den--デザイン"] .mflow', (el) => { el.scrollTop -= 700; });
      await t.waitForTimeout(500);
      const here = await look();
      /** 見えている出来事の行。 */
      const seq = await t.$$eval('[data-col="den--デザイン"] .gev [data-zoom]', (els) => els.find((el) => { const r = el.getBoundingClientRect(); return r.top > 120 && r.bottom < 850; })?.dataset.zoom);
      const row = `[data-col="den--デザイン"] .gev [data-zoom="${seq}"]`;
      for (const how of ["✕", "戻る"]) {
        await t.tap(row);
        await t.waitForSelector(`#record.full .zi.sel[data-seq="${seq}"]`);
        await t.waitForTimeout(300);
        const to = new URL(t.url());
        same("点線の下の出来事を押した後のアドレス", `${to.pathname}${to.search}`, `/r/den?view=members&at=${seq}`);
        same("点線の下の出来事で開いた詳細の名前と、色の付いた行", [await t.textContent("#record .rcname"), await t.$$eval('[data-col="den--デザイン"] .picked', (els) => els.map((el) => el.dataset.zoom))], ["🦊 den", [seq]]);
        const cover = await t.evaluate(() => {
          const el = document.getElementById("record"), r = el.getBoundingClientRect();
          return { box: [r.left, r.top, r.width, r.height], tabs: document.querySelectorAll("#memberTabs").length, low: [40, 222, 400].every((x) => el.contains(document.elementFromPoint(x, window.innerHeight - 20))) };
        });
        same("詳細の大きさ、タブの数、下の端が詳細か", cover, { box: [0, 0, 444, 970], tabs: 0, low: true });
        if (how === "✕") await t.tap("#recordClose");
        else await t.goBack();
        await t.waitForSelector("#record", { state: "detached" });
        await t.waitForTimeout(500);
        const back = await look();
        same(`${how}で閉じた後の人格とタブ`, at(back), ["デザイン", "デザイン", true]);
        near(`${how}で閉じると、見ていた位置に戻らない`, here, back);
        same(`${how}で閉じた後の、色の付いた行の数`, await t.$$eval("#mcols .picked", (els) => els.length), 0);
      }
      // 詳細を開いている間に新しい記録が届いても、閉じれば見ていた位置のまま
      await t.tap(row);
      await t.waitForSelector("#record.full");
      web.streams.at(-1).event("repo", { repo: "den", more: false, updated: [], edits: [], after: 903, events: [ev(904, "den--デザイン")], versions: versions(904) });
      await t.waitForTimeout(300);
      await t.tap("#recordClose");
      await t.waitForTimeout(500);
      near("詳細を開いている間に記録が届くと、閉じたときに見ていた位置に戻らない", here, await look());
    } catch (error) {
      wrong.push(`途中で止まった: ${error.message.split("\n")[0]}`);
    }
    report("メンバーの列: スマホの幅では 1 人ずつ出し、払うかタブを押すと隣の人格とタブが替わる。見ていた時刻のあたりを保つ", wrong);
    await tctx.close();
  }

  // 指の操作。調査担当の列には記録を 1 件も置かず、上の端にいるままにする
  {
    const wrong = [];
    const few = { ...payloads, team: { den: all.filter((e) => e.persona !== "den--調査担当") } };
    const reads = [];
    const fewScene = sceneAnswer(few);
    const site = await serveWeb({ css: PANEL.css, js: PANEL.js, answer: async (tool, input) => {
      if (tool === "list_repo_timeline" && input.before !== undefined) {
        reads.push(input.before);
        // 読み足しは空で返し、まだ続きがあることにする（いくらでも読める形）
        return { ...fewScene(tool, input), events: [], more: true };
      }
      return fewScene(tool, input);
    } });
    const tctx = await browser.newContext({ viewport: { width: 883, height: 852 }, hasTouch: true, isMobile: true });
    const t = await tctx.newPage();
    t.on("pageerror", (error) => errors.push(error.message));
    try {
      await t.goto(`${site.origin}/r/den?view=members`, { waitUntil: "load" });
      await t.waitForSelector('[data-col="den--調査担当"] .none');
      await t.waitForTimeout(800);
      // 列を埋める読み足しが終わってから数える
      if (!reads.length) wrong.push("列を埋める読み足しがない（続きがある形になっていない）");
      const cdp = await tctx.newCDPSession(t);
      const swipe = async (dx, dy) => {
        // 前の横の操作で列の並びがずれるので、毎回もとに戻して、調査担当の列の上で動かす
        await t.waitForTimeout(400);
        await t.$eval("#mcols", (el) => { el.scrollLeft = el.scrollWidth; });
        await t.waitForTimeout(100);
        const box = await t.locator('[data-col="den--調査担当"] .mflow').boundingBox();
        reads.length = 0;
        const x = box.x + box.width / 2, y = box.y + box.height / 2;
        await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] });
        for (let i = 1; i <= 10; i++) {
          await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: x + (dx * i) / 10, y: y + (dy * i) / 10 }] });
          await t.waitForTimeout(30);
        }
        await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
        await t.waitForTimeout(200);
        return reads.length;
      };
      for (const [name, dx, dy, want] of [["左へ", -120, 0, 0], ["右へ", 120, 0, 0], ["少し下がりながら右へ", 120, 40, 0], ["上へ", 0, -120, 0], ["下へ", 0, 120, 1]]) {
        const n = await swipe(dx, dy);
        if (n !== want) wrong.push(`${name}払った: ${n} 回読んだ（${want} 回のはず）`);
      }
    } catch (error) {
      wrong.push(`途中で止まった: ${error.message.split("\n")[0]}`);
    }
    report("メンバーの列: 上の端で指を下へ引いたときだけ、1 回の操作で 1 回、古い記録を読む。横に払っても読まない", wrong);
    await tctx.close();
    await site.close();
  }
  await web.close();
}

/* ---------- リポジトリの画面のイシューの一覧（#1153） ----------
   行を押すと選んで履歴に積み、イシューの列のヘッダーのボタン（#1252）は、まとまりごとに決まったツールを呼ぶ。 */
{
  const wrong = [];
  const ctx = await browser.newContext({ viewport: { width: 883, height: 970 } });
  const p = await ctx.newPage();
  p.on("pageerror", (error) => errors.push(error.message));
  await addStub(p);
  const URL_ = `${SITE.origin}/r/den?view=issues`;
  await p.goto(URL_, { waitUntil: "load" });
  await p.evaluate(() => {
    window.__issues(8);
    window.__liaison("running");
    window.__queueSet({ den: [1, 900, 901], "den--調査担当": [2], "den--いない": [3] });
    window.__ownPulls({ 900: true, 901: false, 902: true });
    window.__closing({ 800: 5 });
    window.__laterSet([6]);
    window.__externalSet([7]);
  });
  await p.goto(URL_, { waitUntil: "load" });
  const keys = () => p.$$eval("#repoIssues .work > li", (els) => els.map((li) => li.dataset.k).join(" "));
  /** 行 n（一覧か「外から」のシート）を押して、イシューの列のヘッダーの右端を読む。ボタンの字を + でつなぎ、マージ権のスイッチは「鍵」。 */
  const pick = async (n) => {
    const row = p.locator(`:is(#extSheet, #repoIssues:not([inert])) [data-issue="${n}"]`);
    await row.scrollIntoViewIfNeeded();
    await row.click();
    await p.waitForFunction((n) => document.querySelector(".ricol .hno")?.textContent === `#${n}`, n);
    await p.waitForTimeout(100);
  };
  const acts = () => p.evaluate(() => {
    const bar = document.querySelector(".ricol > .rittl");
    return [...bar.querySelectorAll(".ipill")].map((b) => b.textContent.trim()).concat(bar.querySelector("[data-home-merge]") ? ["鍵"] : []).join("+") || "-";
  });
  const act = async (n, a) => {
    await pick(n);
    await p.click(`#issueAct-${a}[data-n="${n}"]`);
  };
  const busy = async () => {
    await p.waitForFunction(() => !document.querySelector(".ricol [aria-busy='true']"));
    await p.waitForTimeout(200);
  };
  const last = async (tool) => JSON.stringify((await p.evaluate(() => window.__calls())).filter((c) => c.tool === tool).map((c) => c.input).at(-1) ?? null);
  const here = () => p.evaluate(() => ({ url: location.pathname + location.search, sel: [...document.querySelectorAll("#repoIssues .wrow.sel .wn")].map((el) => el.textContent).join() }));
  const expect = (what, got, want) => { if (got !== want) wrong.push(`${what}: ${got}（${want} のはず）`); };
  try {
    await p.waitForSelector('#repoIssues [data-issue="8"]');
    expect("並び", await keys(), "queue q:den i1 p900 p901 q:den--調査担当 i2 q:den--いない i3 now i4 i5 i8 later i6 loose p902");
    // ヘッダーの右端。キューはマージ権のスイッチ（キューの PR は信頼するアカウントのものだけ。受け持ちの人格を引けなければ出さない）、イシューは「要検討」「キュー」、要検討は「検討する」
    const heads = [];
    for (const n of [1, 900, 901, 2, 3, 4, 5, 8, 6, 902]) { await pick(n); heads.push(`#${n}:${await acts()}`); }
    expect("ヘッダーのボタン", heads.join(" "), "#1:鍵 #900:鍵 #901:- #2:鍵 #3:- #4:要検討+キュー #5:要検討+キュー #8:要検討+キュー #6:検討する #902:-");
    // 行を横にずらしても、ボタンは出ない
    expect("行のボタン", String(await p.$$eval("#repoIssues .work > li button:not(.wopen)", (els) => els.length)), "0");

    // 行を押すと選ぶ。戻ると前に選んだものに戻る
    await p.click('#repoIssues [data-issue="4"]');
    await p.waitForTimeout(100);
    expect("行を押した", JSON.stringify(await here()), JSON.stringify({ url: "/r/den?view=issues&issue=4", sel: "#4" }));
    await p.click('#repoIssues [data-issue="902"]');
    await p.waitForTimeout(100);
    expect("PR の行を押した", JSON.stringify(await here()), JSON.stringify({ url: "/r/den?view=issues&issue=902", sel: "#902" }));
    await p.goBack();
    await p.waitForTimeout(200);
    expect("戻った", JSON.stringify(await here()), JSON.stringify({ url: "/r/den?view=issues&issue=4", sel: "#4" }));

    // 返事を待たずに押した値のまとまりへ移し、失敗したら元のまとまりに戻して知らせる。待つ間は、ヘッダーのボタンを押せない
    const start = await keys();
    await p.evaluate(() => { window.__laterFail(true); window.__laterDelay(300); });
    for (const [a, moved, toast] of [
      ["advance", "queue q:den i1 p900 p901 i4 q:den--調査担当 i2 q:den--いない i3 now i5 i8 later i6 loose p902", "作業中に入れられません（試し）"],
      ["later", "queue q:den i1 p900 p901 q:den--調査担当 i2 q:den--いない i3 now i5 i8 later i4 i6 loose p902", "「要検討」を変えられません（試し）"],
    ]) {
      await act(4, a);
      await p.waitForTimeout(100);
      expect(`${a} の返事を待つ間の並び`, await keys(), moved);
      await busy();
      expect(`${a} に失敗した後の並び`, await keys(), start);
      expect(`${a} の失敗の知らせ`, String(await p.$$eval("#toasts .toast", (els) => els.at(-1)?.textContent)), toast);
    }
    await p.evaluate(() => { window.__laterFail(false); window.__laterDelay(0); });

    // 押すとまとまりが替わり、ヘッダーのボタンも替わる
    await act(4, "advance");
    await busy();
    expect("キュー", await last("advance_issue"), JSON.stringify({ repo: "den", issue: 4, persona: "den" }));
    expect("キューに入れた後のヘッダー", await acts(), "鍵");
    await act(5, "later");
    await busy();
    expect("要検討", await last("set_later"), JSON.stringify({ repo: "den", issue: 5, later: true }));
    expect("要検討にした後のヘッダー", await acts(), "検討する");
    expect("押した後の並び", await keys(), "queue q:den i1 p900 p901 i4 q:den--調査担当 i2 q:den--いない i3 now i8 later i5 i6 loose p902");
    await act(6, "review");
    await busy();
    expect("検討する", await last("request_review"), JSON.stringify({ repo: "den", issue: 6 }));
    await pick(2);
    await p.click(".ricol > .rittl [data-home-merge]");
    await busy();
    expect("マージ権（受け持ちの人格に付ける）", await last("set_merge"), JSON.stringify({ id: "den--調査担当", add_issue: 2 }));

    // 「外から」のシート（#1155）。最後の行から開き、戻ると閉じる。1 件選んで戻ると、開いたシートに戻る
    const sheet = () => p.evaluate(() => ({ url: location.pathname + location.search, rows: [...document.querySelectorAll("#extSheet .wrow .wn")].map((el) => el.textContent).join() }));
    const ext = async (what, url, rows) => {
      await p.waitForTimeout(350);
      expect(what, JSON.stringify(await sheet()), JSON.stringify({ url: `/r/den?view=issues${url}`, rows }));
    };
    await p.evaluate(() => { window.__externalSet([7, 8]); window.__queueSet({}); window.__laterSet([]); });
    await p.goto(URL_, { waitUntil: "load" });
    await p.waitForSelector("#extOpen");
    await p.click("#extOpen");
    await ext("シートを開いた", "&ext=1", "#7,#8");
    expect("開いた後のフォーカス", String(await p.evaluate(() => document.activeElement?.id)), "extClose");
    // 1 件目（#7）は開いたときに自動で選ばれていて、押しても履歴に積まない（下の #1189 の確かめ）ので、2 件目を押す
    await p.click('#extSheet [data-issue="8"]');
    await ext("シートの行を押した", "&ext=1&issue=8", "#7,#8");
    await p.goBack();
    await ext("選んでから戻った", "&ext=1", "#7,#8");
    await p.goBack();
    await ext("もう一度戻った", "", "");
    await p.click("#extOpen");
    await ext("開き直した", "&ext=1", "#7,#8");
    await p.click("#extClose");
    await ext("✕ で閉じた", "", "");
    expect("閉じた後のフォーカス", String(await p.evaluate(() => document.activeElement?.id)), "extOpen");
    await p.click("#extOpen");
    await p.waitForTimeout(350);
    await p.keyboard.press("Escape");
    await ext("Esc で閉じた", "", "");
    await p.goto(`${URL_}&ext=1&issue=7`, { waitUntil: "load" });
    await p.waitForSelector("#extSheet");
    await ext("アドレスで開いた", "&ext=1&issue=7", "#7,#8");
    // den の起動直後は、GitHub から取得する前の空の一覧（issues_at が null）が届く。0 件とみなして閉じず、取得した一覧が届いたら出し直す
    await p.evaluate(() => window.__sendRaw("work", { repo: "den", repo_full: "example/den", work_rev: 0, issues_at: null, pulls_at: null, issues: [], queues: {}, queue_pulls: [], pulls: [], closed_pulls: [], closed_more: false }));
    await ext("取得前の空の一覧が届いた", "&ext=1&issue=7", "");
    await p.evaluate(() => { window.__rev(60); window.__issues(9); window.__poll(); });
    await ext("取得した一覧が届いた", "&ext=1&issue=7", "#7,#8");
    await p.evaluate(() => { window.__rev(61); window.__issues(8); window.__poll(); });
    await p.waitForTimeout(200);
    // 受け入れに失敗したら、最後の 1 件でもシートに残る。受け入れたら「イシュー」へ移り、0 件になったら閉じる
    // 「受け入れる」はイシューの列のヘッダー。シートの行を押して選んでから押す
    const accept = async (n) => { await act(n, "accept"); await busy(); };
    await accept(7);
    expect("受け入れる", await last("accept_issue"), JSON.stringify({ repo: "den", issue: 7 }));
    await ext("1 件受け入れた", "&ext=1&issue=7", "#8");
    expect("受け入れた後のヘッダー", await acts(), "要検討+キュー");
    await p.evaluate(() => window.__laterFail(true));
    await accept(8);
    await ext("受け入れに失敗した", "&ext=1&issue=8", "#8");
    await p.evaluate(() => window.__laterFail(false));
    await accept(8);
    await ext("0 件になった", "&issue=8", "");
    expect("受け入れた後の並び", await keys(), "now i1 i2 i3 i4 i5 i6 i7 i8 loose p900 p901 p902");
    expect("最後の行", String(await p.$$eval("#extOpen", (els) => els.length)), "0");
  } catch (error) {
    wrong.push(`途中で止まった: ${error.message.split("\n")[0]}`);
  }
  report("リポジトリの画面のイシューの一覧: まとまりの順に並べ、行を押すと選んで履歴に積み、イシューの列のヘッダーのボタンはまとまりごとに決まったツールを呼ぶ。失敗したら元のまとまりに戻して知らせる", wrong);
  await ctx.close();
}

/* ---------- 何も選んでいないイシューの画面（#1189） ----------
   列を並べる幅では、見えている一覧の 1 件目の詳細とログを出す。アドレスにも履歴にも残さず、1 列では一覧を見せる。 */
{
  const wrong = [];
  const FOLD = { width: 883, height: 852 }, PHONE = { width: 444, height: 970 };
  const ctx = await browser.newContext({ viewport: FOLD });
  const p = await ctx.newPage();
  p.on("pageerror", (error) => errors.push(error.message));
  await addStub(p);
  const URL_ = `${SITE.origin}/r/den?view=issues`;
  await p.goto(URL_, { waitUntil: "load" });
  await p.evaluate(() => { window.__issues(8); window.__externalSet([6, 7]); });
  /** 詳細の番号、ログの列があるか、色の付いた行、重ねた画面か、アドレス、履歴の数。 */
  const look = () => p.evaluate(() => [document.querySelector("#repoBody .ricol .hno")?.textContent ?? null, !!document.getElementById("issueLogScroll"), [...document.querySelectorAll("#repoBody .wrow.sel .wn")].map((el) => el.textContent).join(), !!document.querySelector(".ricol.one"), location.search, history.length]);
  const expect = async (what, want) => {
    await p.waitForTimeout(450);
    const got = JSON.stringify(await look());
    if (got !== JSON.stringify(want)) wrong.push(`${what}: ${got}（${JSON.stringify(want)} のはず）`);
  };
  const size = async (to) => { await p.setViewportSize(to); await p.waitForTimeout(200); };
  try {
    await p.goto(URL_, { waitUntil: "load" });
    await p.waitForSelector(".ricol .hno");
    const n = await p.evaluate(() => history.length);
    const FIRST = ["#1", true, "#1", false, "?view=issues", n];
    // 1 列の一覧では、どの行も選ばず、右に一覧の先頭の押せる行の列を並べる（#1260）
    const LIST = ["#1", true, "", true, "?view=issues", n];
    await expect("開いた", FIRST);
    await size(PHONE);
    await expect("Fold を閉じた", LIST);
    await size(FOLD);
    await expect("また開いた", FIRST);
    await p.click("#list-done");
    await p.waitForSelector("#repoIssues .wrow");
    await p.waitForTimeout(400);
    const done = await p.$eval("#repoIssues .wrow .wn", (el) => el.textContent);
    await expect("「完了」に替えた", [done, true, done, false, "?view=issues&list=done", n]);
    await p.click("#list-plan");
    await expect("「プラン」に戻した", FIRST);
    await p.click("#extOpen");
    await expect("「外から」を開いた", ["#6", true, "#6", false, "?view=issues&ext=1", n + 1]);
    await p.click("#extClose");
    await expect("「外から」を閉じた", [...FIRST.slice(0, 5), n + 1]);
    await p.click('#repoIssues [data-issue="3"]');
    await expect("人が選んだ", ["#3", true, "#3", false, "?view=issues&issue=3", n + 1]);
    await size(PHONE);
    // 1 列でも、ログの列はイシューの列の右に並べておく（#1254）
    await expect("人が選んで閉じた", ["#3", true, "#3", true, "?view=issues&issue=3", n + 1]);
    await size(FOLD);
    await p.goBack();
    await expect("戻った", [...FIRST.slice(0, 5), n + 1]);
    // 自動で出している行を人が押したら、人が選んだものになる。見えるものが変わらないので、履歴は増やさない
    await p.click('#repoIssues [data-issue="1"]');
    await expect("出している行を押した", ["#1", true, "#1", false, "?view=issues&issue=1", n + 1]);
    await size(PHONE);
    await expect("出している行を押して閉じた", ["#1", true, "#1", true, "?view=issues&issue=1", n + 1]);
    await p.goto(URL_, { waitUntil: "load" });
    await p.waitForSelector("#repoIssues .wrow");
    await p.waitForTimeout(450);
    const one = await look();
    if (JSON.stringify(one.slice(0, 5)) !== JSON.stringify(LIST.slice(0, 5))) wrong.push(`1 列で開いた: ${JSON.stringify(one)}`);
    await size(FOLD);
    await p.evaluate(() => { window.__issues(0); window.__externalSet([]); });
    await p.goto(URL_, { waitUntil: "load" });
    await p.waitForTimeout(500);
    const none = await p.evaluate(() => [document.querySelectorAll("#repoIssues .wrow").length, document.querySelector(".ricol .hno")?.textContent ?? null]);
    const rows = none[0] ? await p.$eval("#repoIssues .wrow .wn", (el) => el.textContent) : null;
    if (none[1] !== rows) wrong.push(`一覧の 1 件目と詳細が違う: ${JSON.stringify([none, rows])}`);
  } catch (error) {
    wrong.push(`途中で止まった: ${error.message.split("\n")[0]}`);
  }
  report("リポジトリの画面のイシュー: 何も選んでいなければ、列を並べる幅では一覧の 1 件目の詳細とログを出し、履歴を増やさない。1 列では一覧を見せる", wrong);

  // 一覧が変わったとき。自動で選んだものは、一覧からなくなったときだけ選び直す。人が選んだものは替えない
  const moved = [];
  let rev = 70;
  /** 「外から」の issue と、キューに入れた issue を替える。push なら変化の通知で届け、なければ次に開いたときに届く。 */
  const change = (external, queue, push = true) => p.evaluate(([external, queue, rev, push]) => {
    window.__externalSet(external);
    window.__queueSet(queue.length ? { den: queue } : {});
    window.__rev(rev);
    if (push) window.__poll();
  }, [external, queue, ++rev, push]);
  const openList = async () => {
    await p.goto(URL_, { waitUntil: "load" });
    await p.waitForSelector(".ricol .hno");
    await p.waitForTimeout(450);
  };
  const same = async (what, no, sel, search) => {
    await p.waitForTimeout(450);
    const got = JSON.stringify((await look()).slice(0, 5)), want = JSON.stringify([no, true, sel, false, search]);
    if (got !== want) moved.push(`${what}: ${got}（${want} のはず）`);
  };
  const sheet = async (what, want) => {
    const got = await p.$$eval("#extSheet .wrow .wn", (els) => els.map((el) => el.textContent).join());
    if (got !== want) moved.push(`${what}: シートの行が ${got}（${want} のはず）`);
  };
  try {
    await p.evaluate(() => window.__issues(8));
    await change([6, 7], [], false);
    await openList();
    const n = await p.evaluate(() => history.length);
    await same("開いた", "#1", "#1", "?view=issues");
    await change([6, 7], [5]);
    await same("1 件目でなくなった", "#1", "#1", "?view=issues");
    await change([1, 6, 7], [5]);
    await same("一覧からなくなった", "#5", "#5", "?view=issues");
    if ((await p.evaluate(() => history.length)) !== n) moved.push("選び直したら履歴が増えた");
    await change([1, 5, 6, 7], [], false);
    await openList();
    await same("覚えていた一覧の 1 件目がなくなっていた", "#2", "#2", "?view=issues");
    await p.click('#repoIssues [data-issue="3"]');
    await change([1, 3, 5, 6, 7], []);
    await same("人が選んだものがなくなった", "#3", "", "?view=issues&issue=3");

    // 「外から」で自動で選ばれたものを受け入れたら、シートからなくなっても閉じても、詳細はそのまま
    await change([6], [], false);
    await openList();
    await p.click("#extOpen");
    await same("1 件だけのシートを開いた", "#6", "#6", "?view=issues&ext=1");
    await p.click('#issueAct-accept[data-n="6"]');
    await p.waitForSelector("#extSheet", { state: "detached" });
    await same("「受け入れる」でシートが閉じた", "#6", "#6", "?view=issues&issue=6");
    // シートに残りがあれば、シートは開いたままで、受け入れたものを人が選んだものとして詳細に残す
    await change([6, 7], [], false);
    await openList();
    await p.click("#extOpen");
    await p.waitForSelector('#issueAct-accept[data-n="6"]');
    await p.click('#issueAct-accept[data-n="6"]');
    await same("出している行を受け入れた", "#6", "#6", "?view=issues&ext=1&issue=6");
    await sheet("出している行を受け入れた", "#7");
  } catch (error) {
    moved.push(`途中で止まった: ${error.message.split("\n")[0]}`);
  }
  report("リポジトリの画面のイシュー: 自動で選んだものが一覧からなくなったら 1 件目を選び直し、並びが変わっただけならそのまま。「外から」で受け入れたものは、人が選んだものとして詳細に残す", moved);
  await ctx.close();
}

/* ---------- リポジトリの画面のイシューの列と PR の列（#1156・#1239） ----------
   選んだ行の内容を出し、「続きを表示」で PR の本文を開け閉めし、スイッチはオーナーのマージ権に足し外しする。 */
{
  const wrong = [];
  const ctx = await browser.newContext({ viewport: { width: 883, height: 852 } });
  const p = await ctx.newPage();
  p.on("pageerror", (error) => errors.push(error.message));
  // 本文は PR #801 が長く（終わりにリンク）、ほかは短い。#7 は一覧にない閉じた issue
  await p.addInitScript(() => {
    const body = (n) => (n === 801 ? `<p><a href="#終わり">終わりへ</a></p>${"<p>長い本文</p>".repeat(30)}<h2 id="user-content-終わり">終わり</h2><p><a href="https://example.com/">終わりのリンク</a></p>` : "<p>短い本文</p>");
    // #8 は読めない
    // #9 は一覧にないマージした PR
    window.__issueBody = (n) => n === 8 ? Promise.reject({ code: "invalid", message: "#8 は issue ではありません" }) : ({ number: n, kind: n === 9 ? "pull" : "issue", title: `${n === 9 ? "PR" : "issue"} ${n}`, body: "", body_html: body(n), state: n === 9 ? "merged" : n === 7 ? "closed" : "open", labels: [], author: null, created_at: 0, updated_at: 0, url: null });
    // 「完了」の一覧だけにある、見送りの issue とマージした PR
    const shut = { closed_at: Date.now() - 60_000, owner: { id: "den--調査担当", name: "den/調査担当" } };
    window.__doneItems = [
      { ...shut, number: 60, kind: "issue", title: "見送った issue", state_reason: "not_planned", pull_state: null, pulls: [{ number: 61, state: "closed", url: "https://github.com/example/den/pull/61" }] },
      { ...shut, number: 62, kind: "pull", title: "マージした PR", state_reason: null, pull_state: "merged", pulls: [] },
      { ...shut, number: 63, kind: "pull", title: "状態の分からない PR", state_reason: null, pull_state: null, pulls: [] },
    ];
  });
  await addStub(p);
  const URL_ = `${SITE.origin}/r/den?view=issues&issue=1`;
  await p.goto(URL_, { waitUntil: "load" });
  await p.evaluate(() => {
    window.__issues(4);
    window.__queueSet({ den: [900, 901], "den--調査担当": [1] });
    window.__ownPulls({ 900: true, 901: false });
    window.__closing({ 800: 1, 801: 1 });
  });
  await p.goto(URL_, { waitUntil: "load" });
  const expect = (what, got, want) => { if (JSON.stringify(got) !== JSON.stringify(want)) wrong.push(`${what}: ${JSON.stringify(got)}（${JSON.stringify(want)} のはず）`); };
  const pick = async (n) => {
    await p.click(`#repoIssues [data-issue="${n}"]`);
    await p.waitForFunction((n) => document.querySelector(".ricol .hno")?.textContent === `#${n}`, n);
    await p.waitForTimeout(150);
  };
  const look = () => p.evaluate(() => {
    // 1 つ目の列（イシューの列。PR を選んだときは PR の列）の PR のリストと、全部の列の番号
    const pane = document.querySelector(".ricol");
    const more = document.querySelector("#pullScroll .rimore");
    return {
      no: [...document.querySelectorAll(".ricol .hno")].map((el) => el.textContent).join(),
      pulls: [...pane.querySelectorAll(".ripick .rpno, .hpr.none")].map((el) => el.textContent.trim()).join(),
      sw: document.querySelector(".ricol > .rittl .hmsw")?.getAttribute("aria-checked") ?? null,
      more: more?.offsetHeight ? more.getAttribute("aria-expanded") : null,
    };
  });
  const merges = () => p.evaluate(() => window.__calls().filter((c) => c.tool === "set_merge").map((c) => c.input));
  try {
    await p.waitForSelector("#pullScroll .ibody.md");
    await p.waitForTimeout(150);
    // PR の列には最後に更新した #801
    expect("開いた", await look(), { no: "#1,#801", pulls: "PR #801,PR #800", sw: "false", more: "false" });
    await p.click("#pullScroll .rimore");
    await p.waitForTimeout(150);
    expect("続きを表示", (await look()).more, "true");
    await p.click("#pullScroll .rimore");
    await p.waitForTimeout(150);
    expect("折りたたむ", (await look()).more, "false");
    const inView = (sel) => p.evaluate((sel) => {
      const el = document.querySelector(sel).getBoundingClientRect(), pane = document.getElementById("pullScroll").getBoundingClientRect();
      return [el.top >= pane.top && el.bottom <= pane.bottom, document.getElementById("repoPullBody").scrollTop];
    }, sel);
    await p.focus('#pullScroll .ibody a[href^="https"]');
    await p.waitForTimeout(150);
    expect("隠れたリンクへのフォーカスで開く", (await look()).more, "true");
    expect("フォーカスしたリンクが見える", await inView('#pullScroll .ibody a[href^="https"]'), [true, 0]);
    // 開いたまま 1 列に狭めて（一覧の右に列を並べた画面になる。下のスイッチで PR の列へ）戻す（列を作り直す）
    await p.setViewportSize({ width: 444, height: 852 });
    await p.waitForSelector(".ricol.one #issueScroll .ibody.md");
    await p.click("#issueTab-pull");
    await p.waitForSelector(".ricol.one #pullScroll .ibody.md");
    await p.waitForTimeout(150);
    expect("開いたまま狭めた画面のボタン", (await p.getAttribute("#pullScroll .rimore", "aria-expanded")), "true");
    await p.setViewportSize({ width: 883, height: 852 });
    await p.waitForSelector(".ricol.fixed #pullScroll .ibody.md");
    await p.waitForTimeout(150);
    expect("開いたまま作り直した列のボタン", (await look()).more, "true");
    await p.click("#pullScroll .rimore");
    await p.waitForTimeout(150);
    await p.click('#pullScroll .ibody a[href^="#"]');
    await p.waitForTimeout(300);
    expect("見出しへのリンクで開く", (await look()).more, "true");
    expect("行き先の見出しが見える", await inView("#pullScroll .ibody h2"), [true, 0]);

    const SW = ".ricol > .rittl .hmsw";
    await p.click(SW);
    await p.waitForFunction((q) => document.querySelector(q)?.getAttribute("aria-checked") === "true" && !document.querySelector(`${q}[aria-busy]`), SW);
    await p.click(SW);
    await p.waitForFunction((q) => document.querySelector(q)?.getAttribute("aria-checked") === "false", SW);
    expect("スイッチ", await merges(), [{ id: "den--調査担当", add_issue: 1 }, { id: "den--調査担当", remove_issue: 1 }]);

    await pick(2);
    expect("オーナーも PR もない短い issue", await look(), { no: "#2", pulls: "PR はまだ", sw: null, more: null });
    await pick(1);
    expect("戻った issue の PR の本文は閉じている", (await look()).more, "false");
    await pick(900);
    // PR を選んだときは PR の列だけ
    expect("信頼するアカウントの PR", await look(), { no: "#900", pulls: "", sw: "false", more: null });
    await pick(901);
    expect("ほかのアカウントの PR", await look(), { no: "#901", pulls: "", sw: null, more: null });
    await p.goto(`${SITE.origin}/r/den?view=issues&issue=7`, { waitUntil: "load" });
    await p.waitForSelector("#issueScroll .ibody.md");
    expect("一覧にない閉じた issue", await p.evaluate(() => [document.querySelector("#issueScroll .htitle").textContent, !!document.querySelector(".ricol .hic.merged")]), ["issue 7", true]);
    expect("PR の分からない閉じた issue に PR の枠を出さない", await p.$$eval("#issueScroll .hprs", (els) => els.length), 0);
    // 一覧にない PR は、読んだ本文の種類で PR の列に出す
    await p.goto(`${SITE.origin}/r/den?view=issues&issue=9`, { waitUntil: "load" });
    await p.waitForSelector("#pullScroll .ibody.md");
    expect("一覧にないマージした PR", await p.evaluate(() => [[...document.querySelectorAll("#repoBody .ricol")].map((el) => el.getAttribute("aria-label")).join(), document.querySelector("#pullScroll .htitle")?.textContent, !!document.querySelector(".ricol > .rittl .hic.merged")]), ["PR", "PR 9", true]);
    await p.goto(`${SITE.origin}/r/den?view=issues&issue=8`, { waitUntil: "load" });
    await p.waitForSelector("#issueScroll .ifail");
    expect("読めない番号", await p.evaluate(() => {
      const pane = document.querySelector(".ricol");
      return [pane.innerText.replace(/\s+/g, ""), pane.querySelectorAll(".hic, .hprs").length, pane.querySelectorAll(".rititle .ext").length];
    }), ["#8本文を読めませんでした。", 0, 1]);

    await p.click("#list-done");
    await p.waitForSelector('#repoIssues [data-issue="60"]');
    const done = () => p.evaluate(() => {
      const pane = document.querySelector(".ricol");
      return [pane.querySelector(".htitle").textContent, !!pane.querySelector(".howner"), !!pane.querySelector(".hic.shut"), !!pane.querySelector("#repoIssueBody")];
    });
    await pick(60);
    expect("「完了」の見送りの issue", [await look(), await done()], [{ no: "#60,#61", pulls: "PR #61（閉じた）", sw: null, more: null }, ["見送った issue", true, true, true]]);
    await pick(62);
    expect("「完了」のマージした PR", [await look(), await done()], [{ no: "#62", pulls: "", sw: null, more: null }, ["マージした PR", true, false, false]]);
    await pick(63);
    expect("「完了」の状態の分からない PR は閉じたアイコン", (await done())[2], true);

    // 「外から」のシートで選んだ issue の、イシューの列のヘッダーに「受け入れる」を出す（#1155・#1252）。失敗したら戻し、受け入れたらボタンを外す。0 件になったらシートを閉じ、選んだ issue は残す
    await p.evaluate(() => window.__externalSet([3, 4]));
    await p.goto(`${SITE.origin}/r/den?view=issues`, { waitUntil: "load" });
    await p.click("#extOpen");
    const take = async (n) => {
      await p.click(`#extSheet [data-issue="${n}"]`);
      await p.waitForSelector(`#issueAct-accept[data-n="${n}"]`);
      await p.click("#issueAct-accept");
      await p.waitForTimeout(400);
    };
    const ext = () => p.evaluate(() => ({
      url: location.search, no: document.querySelector(".ricol .hno")?.textContent, button: !!document.getElementById("issueAct-accept"),
      sheet: [...document.querySelectorAll("#extSheet .wrow .wn")].map((el) => el.textContent).join(), open: !!document.getElementById("extOpen"),
      pulls: document.querySelector("#issueScroll .hprs")?.textContent.replace(/\s+/g, " ").trim() ?? null,
    }));
    // PR がなければ PR の枠を出さない。PR があれば出し、受け入れた後は「PR はまだ」を出す
    await p.evaluate(() => window.__externalSet([1, 3, 4]));
    await p.goto(`${SITE.origin}/r/den?view=issues&ext=1&issue=1`, { waitUntil: "load" });
    await p.waitForSelector('#issueAct-accept[data-n="1"]');
    expect("PR のある「外から」の issue", (await look()).pulls, "PR #801,PR #800");
    await p.evaluate(() => window.__externalSet([3, 4]));
    await p.goto(`${SITE.origin}/r/den?view=issues&ext=1`, { waitUntil: "load" });
    await p.waitForSelector("#extSheet");
    await p.evaluate(() => window.__laterFail(true));
    await take(3);
    expect("受け入れに失敗した", await ext(), { url: "?view=issues&ext=1&issue=3", no: "#3", button: true, sheet: "#3,#4", open: true, pulls: null });
    await p.evaluate(() => window.__laterFail(false));
    await p.click("#issueAct-accept");
    await p.waitForTimeout(400);
    expect("受け入れた", await ext(), { url: "?view=issues&ext=1&issue=3", no: "#3", button: false, sheet: "#4", open: true, pulls: "PR はまだ" });
    expect("受け入れの呼び方", await p.evaluate(() => window.__calls().filter((c) => c.tool === "accept_issue").map((c) => c.input).at(-1)), { repo: "den", issue: 3 });
    // 「完了」へ替えるとシートを閉じ、最後の行も出さない。「プラン」に戻すと一覧を出す
    await p.click("#list-done");
    await p.waitForTimeout(200);
    expect("「完了」へ替えた", await ext(), { url: "?view=issues&list=done&issue=3", no: "#3", button: false, sheet: "", open: false, pulls: "PR はまだ" });
    await p.click("#list-plan");
    await p.waitForTimeout(200);
    expect("「プラン」へ戻した", await ext(), { url: "?view=issues&issue=3", no: "#3", button: false, sheet: "", open: true, pulls: "PR はまだ" });
    await p.click("#extOpen");
    await take(4);
    expect("最後の 1 件を受け入れた", await ext(), { url: "?view=issues&issue=4", no: "#4", button: false, sheet: "", open: false, pulls: "PR はまだ" });
    expect("受け入れた issue が一覧にある", await p.$$eval('#repoIssues [data-issue="4"]', (els) => els.length), 1);
  } catch (error) {
    wrong.push(`途中で止まった: ${error.message.split("\n")[0]}`);
  }
  report("リポジトリの画面のイシューの詳細: 選んだ行の内容を出し、「続きを表示」で本文を開け閉めし、スイッチはオーナーのマージ権に足し外しする", wrong);
  await ctx.close();
}

/* ---------- リポジトリの画面のイシューのログの列（#1157） ----------
   イシューのある PR ではイシューの番号で引き、新しい記録をその場で足し、下の端で続きを読み足す。どの一覧にもない番号の内容を詳細の列にも使い、番号を替えたら前の読み込みの結果は当てない。 */
{
  const wrong = [];
  // 低い画面にして、初めの 30 件だけでは下の端に近づかないようにする
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 400 } });
  const p = await ctx.newPage();
  p.on("pageerror", (error) => errors.push(error.message));
  await p.addInitScript(() => {
    const make = (seq) => ({ seq, at: Date.now() - (1000 - seq) * 60_000, kind: "command", text: `記録 ${seq}`, tags: ["shell"], persona: "den", persona_name: "den", repo: "den" });
    window.__logs = {
      1: { title: "issue 1", events: Array.from({ length: 75 }, (_, i) => make(75 - i)), findings: [{ round: 1, pr: 800, at: Date.now(), findings: [] }] },
      2: { title: "issue 2", events: [make(500)] },
      7: { title: "古い issue", closed_at: Date.now() - 86_400_000, state_reason: "completed", owner: { id: "den--調査担当", name: "den/調査担当" }, pulls: [{ number: 70, state: "merged", url: "https://github.com/example/den/pull/70", branch: "fix/7" }, { number: 71, state: "closed", url: "https://github.com/example/den/pull/71" }], events: [make(9)] },
      9: { kind: "pull", title: "古い PR", closed_at: Date.now() - 86_400_000, pull_state: "merged", url: "https://github.com/example/den/pull/9", branch: "fix/9", events: [] },
      10: { kind: "pull", title: "状態の分からない PR", closed_at: Date.now() - 86_400_000, pull_state: null, url: "https://github.com/example/den/pull/10", events: [] },
    };
    // 記録が届いた。ホームのリビジョンを上げて知らせる
    window.__logAdd = (seq) => {
      window.__logs[1].events.unshift(make(seq));
      window.__homeRev({ events: seq });
      window.__poll();
    };
    window.__issueBody = (n) => Promise.reject({ code: "invalid", message: `#${n} は読めません` });
  });
  await addStub(p);
  const expect = (what, got, want) => { if (JSON.stringify(got) !== JSON.stringify(want)) wrong.push(`${what}: ${JSON.stringify(got)}（${JSON.stringify(want)} のはず）`); };
  const open = (n) => p.goto(`${SITE.origin}/r/den?view=issues&issue=${n}`, { waitUntil: "load" });
  const seqs = () => p.$$eval("#issueLogScroll .hlt", (els) => els.map((el) => Number(el.textContent.replace("記録 ", ""))));
  const run = (from, to) => Array.from({ length: from - to + 1 }, (_, i) => from - i);
  const reads = () => p.evaluate(() => window.__calls().filter((c) => c.tool === "get_issue_log").map((c) => c.input));
  const top = (seq) => p.waitForFunction((s) => document.querySelector("#issueLogScroll .hlt")?.textContent === `記録 ${s}`, seq, { timeout: 8000 });
  try {
    await open(1);
    await p.evaluate(() => { window.__issues(4); window.__closing({ 800: 1 }); sessionStorage.setItem("__fresh", "true"); });
    await open(800);
    await top(75);
    await p.waitForTimeout(300);
    expect("PR から引いた番号", await reads(), [{ repo: "den", issue: 1, limit: 30 }]);
    expect("初めの記録", await seqs(), run(75, 46));
    expect("ログに指摘を出さない", await p.$$eval("#issueLogScroll .hrv", (els) => els.length), 0);

    await p.evaluate(() => window.__logAdd(76));
    await top(76);
    expect("届いた記録を足す", await seqs(), run(76, 46));

    const end = () => p.evaluate(() => { const el = document.getElementById("issueLogScroll"); el.scrollTop = el.scrollHeight; });
    await end();
    await p.waitForFunction(() => document.querySelectorAll("#issueLogScroll .hlt").length > 31);
    expect("読み足しの呼び方", (await reads()).at(-1), { repo: "den", issue: 1, limit: 30, before: 46 });
    await end();
    await p.waitForFunction(() => !document.querySelector("#issueLogScroll .wolder"));
    expect("終わりまで読み足す", await seqs(), run(76, 1));
    const had = (await reads()).length;
    await end();
    await p.waitForTimeout(300);
    expect("終わりまで読んだら読まない", (await reads()).length, had);
    // 読み足した分を残して、新しい記録を足す。読んでいる位置は動かさない
    const seen = () => p.evaluate(() => { const box = document.getElementById("issueLogScroll"); const li = [...box.querySelectorAll(".hl")].find((x) => x.textContent.includes("記録 10")); return Math.round(li.getBoundingClientRect().top); });
    const was = await seen();
    await p.evaluate(() => window.__logAdd(77));
    await top(77);
    expect("読み足した後に届いた記録", await seqs(), run(77, 1));
    if (Math.abs((await seen()) - was) > 1) wrong.push(`読んでいる位置が動いた: ${was} → ${await seen()}`);

    // #1 の読み直しが固まったまま #2 に替える。遅れて届いた #1 の結果は当てない
    await p.evaluate(() => { window.__logHang = 1; window.__logAdd(78); });
    await p.waitForFunction(() => !!window.__logFree, null, { timeout: 8000 });
    await p.click('#repoIssues [data-issue="2"]');
    await top(500);
    await p.evaluate(() => { window.__logHang = null; window.__logFree(); });
    await p.waitForTimeout(300);
    expect("替えた番号のログ", await seqs(), [500]);

    // 詳細の列。本文は読めないので（PR も読めないと出す）、ログと一緒に読んだ内容だけで出す
    const pane = () => p.evaluate(() => {
      const el = document.querySelector(".ricol");
      return [".htitle", ".howner:not(.ripmeta)", ".hprl"].map((q) => el.querySelector(q)?.textContent.replace(/\s+/g, " ").trim() ?? null).concat(!!el.querySelector(".hic.merged"), !!el.querySelector(".ifail"));
    });
    await open(7);
    await top(9);
    await p.waitForSelector("#issueScroll .ifail");
    expect("一覧にない issue", await pane(), ["古い issue", "オーナー 🦊 den/調査担当", "PR #71（閉じた）PR #70（マージ）", true, true]);
    // 記録を集めた条件。den がブランチの記録を集めない PR（fork など）は、ブランチ名を持たない
    const pills = () => p.$$eval(".rilog .rlpill", (els) => els.map((el) => el.textContent));
    expect("ログのヘッダー", await pills(), ["#7", "#70", "#71", "fix/7"]);
    await open(9);
    await p.waitForSelector("#issueLogScroll .hnone");
    // PR は PR の列だけ（PR のリストはない）
    await p.waitForFunction(() => document.querySelector("#pullScroll .htitle")?.textContent === "古い PR");
    expect("一覧にない PR", await pane(), ["古い PR", null, null, true, true]);
    expect("PR のログのヘッダー", await pills(), ["#9", "fix/9"]);
    await open(10);
    await p.waitForFunction(() => document.querySelector("#pullScroll .htitle")?.textContent === "状態の分からない PR");
    expect("状態の分からない閉じた PR", await pane(), ["状態の分からない PR", null, null, false, true]);
    expect("状態の分からない閉じた PR のアイコン", await p.$$eval(".ricol > .rittl .hic.shut", (els) => els.length), 1);
    // den が知らない番号。記録がないものとして出し、読み直さない（読めなかったときは 10 秒おいて読み直す）
    await open(99);
    await p.waitForFunction(() => { const el = document.querySelector("#issueLogScroll .hnone"); return el && el.textContent !== "読み込み中…"; });
    expect("den が知らない番号", await p.textContent("#issueLogScroll .hnone"), "結んだ動きはまだありません。");
    await p.waitForTimeout(10_500);
    expect("den が知らない番号を読んだ回数", (await reads()).filter((r) => r.issue === 99).length, 1);
  } catch (error) {
    wrong.push(`途中で止まった: ${error.message.split("\n")[0]}`);
  }
  report("リポジトリの画面のイシューのログ: PR ではイシューの番号で引き、届いた記録を足し、下の端で続きを読み足し、番号を替えたら前の読み込みの結果を当てない", wrong);
  await ctx.close();
}

/* ---------- リポジトリの画面の、スマホのイシューの画面（#1158） ----------
   1 列では、行を押すと一覧の右に並べたイシューの列へ動き、下のスイッチの「一覧」でも戻るでも、一覧（シートから開いたならシート）の同じ位置に戻る。
   スイッチでイシュー・PR・ログの列を替える（#1239）。指摘はイシューの列か PR の列に出し、ログには混ぜない。
   横にスクロールしても列を替える（#1254）。指について動き、離すと隣の列に止まり、止まった列を選ぶ。スイッチと履歴は、スイッチで替えたときと同じ。コードの枠の中は、中だけが動く。 */
{
  const wrong = [];
  const ctx = await browser.newContext({ viewport: { width: 444, height: 600 }, screen: { width: 444, height: 600 }, hasTouch: true, isMobile: true });
  const p = await ctx.newPage();
  p.on("pageerror", (error) => errors.push(error.message));
  await p.addInitScript(() => {
    const now = Date.now();
    const make = (seq) => ({ seq, at: now - (100 - seq) * 60_000, kind: "command", text: `記録 ${seq}`, tags: ["shell"], persona: "den", persona_name: "den", repo: "den" });
    // #13 のログは読めない
    window.__logs = { 12: { title: "issue 12", events: Array.from({ length: 50 }, (_, i) => make(50 - i)) }, 13: { get events() { throw { code: "server_unavailable", message: "den に届きません" }; } } };
    // 2 回目は記録 45 と 44 の間、1 回目は初めの 30 件より古い、記録 10 と 9 の間
    const at = (seq) => now - (100 - seq) * 60_000 - 30_000;
    const one = (ref, t) => [{ ref, label: ref.slice(-1), source: "skill", source_name: null, summary: `指摘 ${ref}`, scene: null, state: "open", reason: null, split_to: null, at: t, updated_at: t }];
    window.__rounds = { 12: [{ round: 1, pr: 800, at: at(10), findings: one("#800-a", at(10)) }, { round: 2, pr: 800, at: at(45), findings: one("#800-b", at(45)) }], 13: [{ round: 1, pr: 801, at: at(30), findings: one("#801-a", at(30)) }] };
  });
  await addStub(p);
  const URL_ = `${SITE.origin}/r/den?view=issues`;
  const expect = (what, got, want) => { if (JSON.stringify(got) !== JSON.stringify(want)) wrong.push(`${what}: ${JSON.stringify(got)}（${JSON.stringify(want)} のはず）`); };
  const top = (sel, to) => p.$eval(sel, (el, to) => { if (to !== undefined) el.scrollTop = to; return Math.round(el.scrollTop); }, to);
  // 見えている列は、並び（#repoBody）の左端に置いた列。一覧が見えていなければ、list は hidden
  await p.addInitScript(() => {
    window.__shownPane = () => {
      const b = document.getElementById("repoBody"), left = b?.getBoundingClientRect().left;
      return [...(b?.children ?? [])].find((el) => el.dataset.pane && Math.abs(el.getBoundingClientRect().left - left) < 1) ?? null;
    };
  });
  const look = () => p.evaluate(() => {
    const el = window.__shownPane();
    return {
      url: location.search, no: el?.querySelector(".rittl .hno")?.textContent ?? null, sheet: !!document.getElementById("extSheet"),
      list: el?.dataset.pane === "list" ? "visible" : "hidden", focus: document.activeElement?.id || document.activeElement?.dataset.issue || null,
    };
  });
  /** 並びが動き終えて列に止まり、止まった列を選び終えるまで待つ。 */
  const settle = async () => {
    await p.waitForTimeout(150);
    await p.waitForFunction(() => { const b = document.querySelector("#repoBody.rione"), w = b && b.clientWidth + (parseFloat(getComputedStyle(b).columnGap) || 0); return !b || Math.abs(b.scrollLeft - Math.round(b.scrollLeft / w) * w) < 1; });
    await p.waitForTimeout(300);
  };
  const LIST = { url: "?view=issues", no: null, sheet: false, list: "visible" };
  const back = { 一覧: () => p.click("#issueTab-list"), 戻る: () => p.goBack() };
  try {
    await p.goto(URL_, { waitUntil: "load" });
    await p.evaluate(() => { window.__issues(30); window.__externalSet([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]); window.__closing({ 800: 12 }); });
    await p.goto(URL_, { waitUntil: "load" });
    await p.waitForSelector("#extOpen");
    // 開いたばかりの一覧でも、下のスイッチを「一覧」を選んで出し、「#番号」は一覧の先頭の押せる行。押すとそのイシューへ移る（#1260）
    {
      await settle();
      const first = await p.$eval("#repoIssues [data-issue]", (el) => Number(el.dataset.issue));
      const tabs0 = () => p.$$eval("#issueTabs [role=tab]", (els) => els.map((el) => [el.textContent.trim(), el.getAttribute("aria-selected")]));
      expect("開いたばかりの一覧のスイッチ", (await tabs0())[0], ["一覧", "true"]);
      expect("開いたばかりの一覧の「#番号」", (await tabs0())[1], [`#${first}`, "false"]);
      await p.click("#issueTab-issue");
      await settle();
      expect("先頭のイシューへ移った", (await look()).url, `?view=issues&issue=${first}`);
      await p.click("#issueTab-list");
      await settle();
      // 「外から」がある一覧を一番下まで出すと、スイッチを下へ隠して「外から」を押せる。上へ戻すと戻す
      const hidden = () => p.evaluate(() => {
        const r = document.getElementById("extOpen").getBoundingClientRect();
        const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
        return [!!document.querySelector("#statusbar .sb.away"), !!hit?.closest("#extOpen")];
      });
      await top("#repoIssues", 99999);
      await p.waitForTimeout(500);
      expect("一番下まで出した", await hidden(), [true, true]);
      await top("#repoIssues", 0);
      await p.waitForTimeout(500);
      expect("上へ戻した", (await hidden())[0], false);
    }
    for (const [what, go] of Object.entries(back)) {
      const was = await top("#repoIssues", 240);
      await p.click('#repoIssues [data-issue="20"]');
      await settle();
      expect(`${what}: 行を押した`, await look(), { url: "?view=issues&issue=20", no: "#20", sheet: false, list: "hidden", focus: "issueTab-issue" });
      const length = await p.evaluate(() => history.length);
      await go();
      await settle();
      const { focus, ...at } = await look();
      expect(`${what}: 戻った`, at, LIST);
      if (what === "一覧") expect("「一覧」の後のフォーカス", focus, "20");
      expect(`${what}: 一覧の位置`, await top("#repoIssues"), was);
      expect(`${what}: 履歴を積まない`, await p.evaluate(() => history.length), length);
    }
    await p.goForward();
    await settle();
    expect("進む", (await look()).no, "#20");
    // 読み直した後は、積んだ項目ではないので、アドレスだけを置き換える
    await p.reload({ waitUntil: "load" });
    await p.waitForSelector("#issueTab-list");
    await settle();
    await p.click("#issueTab-list");
    await settle();
    { const { focus, ...at } = await look(); expect("読み直してから「一覧」", at, LIST); }

    // 「外から」のシートから
    await p.click("#extOpen");
    await settle();
    for (const [what, go] of Object.entries(back)) {
      const was = await top("#extSheet .riscroll", 120);
      await p.click('#extSheet [data-issue="8"]');
      await settle();
      expect(`シート ${what}: 行を押した`, await look(), { url: "?view=issues&ext=1&issue=8", no: "#8", sheet: true, list: "hidden", focus: "issueTab-issue" });
      expect(`シート ${what}: 受け入れる`, await p.$$eval(".ricol.one #issueAct-accept", (els) => els.map((el) => el.dataset.n)), ["8"]);
      // Esc で、下に隠れているシートを閉じない
      await p.keyboard.press("Escape");
      await settle();
      expect(`シート ${what}: Esc`, (await look()).sheet, true);
      await go();
      await settle();
      const { focus, ...at } = await look();
      expect(`シート ${what}: 戻った`, at, { ...LIST, url: "?view=issues&ext=1", sheet: true });
      expect(`シート ${what}: シートの位置`, await top("#extSheet .riscroll"), was);
    }
    await p.click("#extClose");
    await settle();
    // 最後の 1 件を受け入れたら、戻る先はシートではなく一覧
    for (const [what, go] of Object.entries(back)) {
      await p.evaluate(() => { window.__externalSet([8]); window.__poll(); });
      await p.waitForFunction(() => document.querySelector("#extOpen .wqc")?.textContent === "1");
      await p.click("#extOpen");
      await settle();
      await p.click('#extSheet [data-issue="8"]');
      await settle();
      await p.click(".ricol.one #issueAct-accept");
      await p.waitForFunction(() => !document.getElementById("issueAct-accept"));
      await settle();
      expect(`受け入れ ${what}: 画面は残る`, (await look()).no, "#8");
      await go();
      await p.waitForTimeout(600);
      const { focus, ...at } = await look();
      expect(`受け入れ ${what}: 戻った`, at, LIST);
    }

    // Fold: シートから開いた後、広げている間に一覧を替えて狭める。「一覧」で最後に見ていた一覧に戻る
    const wide = async (act) => {
      await p.setViewportSize({ width: 883, height: 600 });
      await settle();
      await act();
      await settle();
      await p.setViewportSize({ width: 444, height: 600 });
      await settle();
    };
    const DONE = { ...LIST, url: "?view=issues&list=done" };
    const SHEET = { ...LIST, url: "?view=issues&ext=1", sheet: true };
    await p.evaluate(() => { window.__externalSet([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]); window.__poll(); });
    await p.waitForFunction(() => document.querySelector("#extOpen .wqc")?.textContent === "11");
    for (const [what, act, want] of [
      ["替えない", async () => {}, SHEET],
      ["シートを閉じた", () => p.click("#extClose"), LIST],
      ["「完了」に替えた", () => p.click("#list-done"), DONE],
      ["シートを閉じて開き直した", async () => { await p.click("#extClose"); await settle(); await p.click("#extOpen"); }, SHEET],
    ]) {
      await p.click("#extOpen");
      await settle();
      await p.click('#extSheet [data-issue="8"]');
      await settle();
      await wide(act);
      expect(`Fold ${what}: 狭めた`, (await look()).no, "#8");
      await p.click("#issueTab-list");
      await settle();
      { const { focus, ...at } = await look(); expect(`Fold ${what}: 「一覧」`, at, want); }
      // シートに戻ったら、閉じても、閉じたイシューの画面を開き直さない
      if (want.sheet) {
        await p.click("#extClose");
        await settle();
        const { focus, ...at } = await look();
        expect(`Fold ${what}: 「一覧」の後にシートを閉じた`, at, LIST);
      }
      if (want === DONE) {
        await p.click("#list-plan");
        await settle();
      }
    }

    // 指摘は、PR の列の PR（#12 を閉じる #800）の回なら PR の列に、ほか（#13 の回が指す #801 は #13 を閉じない）ならイシューの列に出す。ログを読めなくても出す
    const refs = (sel) => p.$$eval(`${sel} .hfr`, (els) => els.map((x) => x.dataset.ref));
    const tab = async (key) => { await p.click(`#issueTab-${key}`); await settle(); };
    const tabs = () => p.$$eval("#issueTabs [role=tab]", (els) => els.map((el) => el.textContent.trim()));
    await p.click('#repoIssues [data-issue="13"]');
    await p.waitForSelector("#issueScroll .hfr");
    await settle();
    expect("PR のない issue のスイッチ", await tabs(), ["一覧", "#13", "ログ"]);
    expect("PR を指さない回の指摘はイシューの列", await refs("#issueScroll"), ["#801-a"]);
    await tab("log");
    await p.waitForFunction(() => document.querySelector("#issueLogScroll .hnone")?.textContent === "読み込めませんでした。");
    expect("ログに指摘を混ぜない", await p.$$eval(".rilog.one .hrv", (els) => els.length), 0);
    await tab("list");
    await p.click('#repoIssues [data-issue="12"]');
    await p.waitForSelector("#issueScroll .ripick");
    await settle();
    expect("PR のある issue のスイッチ", await tabs(), ["一覧", "#12", "#800", "ログ"]);
    expect("PR の回はイシューの列に出さない", await refs("#issueScroll"), []);
    await tab("pull");
    expect("PR の列の指摘", await refs("#pullScroll"), ["#800-b", "#800-a"]);

    // ログの列。下の端まで読み足し（低い画面では初めの 30 件ですぐ読み足す）、スクロールしてもヘッダーは上に残る
    await tab("log");
    await p.waitForSelector("#issueLogScroll .hlt");
    const feed = () => p.$$eval("#issueLogScroll .hfeed > li:not(.gline)", (els) => els.map((el) => el.querySelector(".hlt")?.textContent ?? `回 ${el.dataset.round}`));
    const run = (from, to) => Array.from({ length: from - to + 1 }, (_, i) => `記録 ${from - i}`);
    const bar = await p.$eval(".rilog.one > .rlhead", (el) => el.getBoundingClientRect().top);
    await top("#issueLogScroll", 99999);
    await p.waitForFunction(() => !document.querySelector("#issueLogScroll .wolder"));
    await settle();
    expect("読み足した並び", await feed(), run(50, 1));
    expect("スクロールしてもヘッダーは上に残る", await p.$eval(".rilog.one > .rlhead", (el) => el.getBoundingClientRect().top), bar);
    // 「一覧」で戻ってから、進むで同じ番号に戻っても、イシューの列から
    await tab("list");
    await p.goForward();
    await settle();
    // PR かログの列から戻るとイシューの列に、もう一度戻ると一覧に着く。PR とログの列の間は積まない（#1247）
    const pane = () => p.evaluate(() => window.__shownPane()?.getAttribute("aria-label").replace("イシューの一覧", "一覧") ?? null);
    expect("進むで戻した番号はイシューの列", await pane(), "イシュー");
    // 「一覧」で戻って別の行を開くと、イシューの列から
    await tab("list");
    await p.click('#repoIssues [data-issue="13"]');
    await settle();
    expect("開き直すとイシューの列", await pane(), "イシュー");

    const goBack = async () => { await p.goBack(); await settle(); };
    const goForward = async () => { await p.goForward(); await settle(); };
    const open = async (n) => {
      if (await p.$('#issueTab-list[aria-selected="false"]')) await tab("list");
      await p.click(`#repoIssues [data-issue="${n}"]`);
      await settle();
    };
    const visit = async (what, moves, first = "イシュー") => {
      await open(12);
      const length = await p.evaluate(() => history.length);
      for (const move of moves) await move();
      expect(`${what}: 1 つだけ積む`, await p.evaluate(() => history.length), length + 1);
      await goBack();
      expect(`${what}: 戻る 1 回目`, await pane(), first);
      await goBack();
      expect(`${what}: 戻る 2 回目`, await pane(), "一覧");
    };
    await visit("PR の列", [() => tab("pull")]);
    await visit("ログの列", [() => tab("log")]);
    await visit("PR のリスト", [async () => { await p.click('#issueScroll [data-pull-pick="800"]'); await settle(); }]);
    await visit("PR とログを行き来", [() => tab("pull"), () => tab("log"), () => tab("pull"), () => tab("log")]);
    // 進むで、最後に出していた列に戻る
    await goForward();
    await goForward();
    expect("進むで PR かログの列に戻る", await pane(), "イシューのログ");
    await goBack();
    expect("進んでから戻る", await pane(), "イシュー");
    // 「#12」で、積んだ項目を戻るで外す。戻る 1 回で一覧に着く
    await open(12);
    await tab("pull");
    await tab("log");
    await tab("issue");
    expect("「#12」でイシューの列", await pane(), "イシュー");
    expect("「#12」でアドレスは変えない", (await look()).url, "?view=issues&issue=12");
    await goBack();
    expect("「#12」の後の戻る", await pane(), "一覧");
    // 「一覧」は、積んだ項目もまとめて外す
    await open(12);
    const length = await p.evaluate(() => history.length);
    await tab("log");
    await tab("list");
    expect("ログの列から「一覧」", await pane(), "一覧");
    await goForward();
    expect("「一覧」の後の進むはイシューの列", await pane(), "イシュー");
    expect("「一覧」の後の履歴", await p.evaluate(() => history.length), length + 1);
    // PR を選んだときは PR の列が最初の列。ログから戻ると PR の列に、もう一度戻ると一覧に着く
    await tab("list");
    await p.evaluate(() => { window.__closing({ 800: 12, 900: 999 }); window.__poll(); });
    await p.waitForSelector('#repoIssues [data-issue="900"]');
    await open(900);
    expect("PR を選んだ", await pane(), "PR");
    await tab("log");
    await goBack();
    expect("PR を選んで、ログから戻る", await pane(), "PR");
    await goBack();
    expect("PR を選んで、もう一度戻る", await pane(), "一覧");

    // 横にスクロールして替える（#1254）。指について動き、離すと隣の列に止まり、止まった列を選ぶ。スイッチと履歴は、スイッチで替えたときと同じ
    const cdp = await ctx.newCDPSession(p);
    /** 画面の y の高さで、横に dx（縦に dy）払う。離す前の並びのスクロールの位置を返す。 */
    const swipe = async (dx, { y = 300, dy = 0 } = {}) => {
      const x = 222 - dx / 2;
      await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] });
      for (let i = 1; i <= 8; i++) {
        await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: x + (dx * i) / 8, y: y + (dy * i) / 8 }] });
        await p.waitForTimeout(16);
      }
      const held = await p.$eval("#repoBody", (el) => el.scrollLeft);
      await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
      await p.waitForTimeout(600);
      await settle();
      return held;
    };
    const tabOn = () => p.$eval("#issueTabs [aria-selected=true]", (el) => el.textContent.trim()).catch(() => null);
    const where = async () => [await pane(), await tabOn(), (await look()).url];
    await open(12);
    const start = await p.$eval("#repoBody", (el) => el.scrollLeft);
    const stacked = await p.evaluate(() => history.length);
    const held = await swipe(-200);
    expect("指について動く", held > start + 50, true);
    expect("左へ払った", await where(), ["PR", "#800", "?view=issues&issue=12"]);
    expect("PR の列に移って 1 つ積む", await p.evaluate(() => history.length), stacked + 1);
    await swipe(-200);
    expect("もう一度左へ払った", await where(), ["イシューのログ", "ログ", "?view=issues&issue=12"]);
    await swipe(-200);
    expect("ログの先へは動かない", await where(), ["イシューのログ", "ログ", "?view=issues&issue=12"]);
    expect("PR とログの間は積まない", await p.evaluate(() => history.length), stacked + 1);
    await swipe(200);
    expect("右へ払った", await where(), ["PR", "#800", "?view=issues&issue=12"]);
    await swipe(0, { dy: -300 });
    expect("縦に動かした", await where(), ["PR", "#800", "?view=issues&issue=12"]);
    await swipe(200);
    expect("イシューの列に戻った", await where(), ["イシュー", "#12", "?view=issues&issue=12"]);
    await goBack();
    expect("イシューの列に戻った後の戻る", await where(), ["一覧", "一覧", "?view=issues"]);
    await goForward();
    expect("進む", await where(), ["イシュー", "#12", "?view=issues&issue=12"]);
    // 横にスクロールするコードの枠の中は、中だけが動く
    await p.evaluate(() => {
      const md = Object.assign(document.createElement("div"), { className: "ibody md", id: "wideCode" });
      md.innerHTML = `<pre>${"とても長い行 ".repeat(40)}</pre>`;
      document.getElementById("issueScroll").prepend(md);
    });
    const codeY = await p.$eval("#wideCode pre", (el) => { const r = el.getBoundingClientRect(); return Math.round(r.top + r.height / 2); });
    await swipe(-200, { y: codeY });
    await swipe(-200, { y: codeY });
    expect("コードの枠の中を払った", [await where(), await p.$eval("#wideCode pre", (el) => el.scrollLeft > 0)], [["イシュー", "#12", "?view=issues&issue=12"], true]);
    await p.$eval("#wideCode", (el) => el.remove());
    // イシューの列から右へ払うと一覧（「一覧」のタブと同じ）。見ていた番号の列は右に残し、左へ払うと戻る（行を押したときと同じに積む）
    const columns = () => p.$$eval("#repoBody > [data-pane]", (els) => els.map((el) => el.dataset.pane).join());
    await swipe(200);
    expect("イシューの列から右へ払った", [await where(), await columns()], [["一覧", "一覧", "?view=issues"], "list,issue,pull,log"]);
    await swipe(-200);
    expect("一覧から左へ払った", await where(), ["イシュー", "#12", "?view=issues&issue=12"]);
    await goBack();
    expect("一覧から払って開いた後の戻る", await where(), ["一覧", "一覧", "?view=issues"]);
    await goForward();
    expect("その後の進む", await where(), ["イシュー", "#12", "?view=issues&issue=12"]);
    // 「一覧」のタブでも残す。押せない行（マージ権の設定中の、キューでない行）になったら残さない
    await tab("list");
    expect("「一覧」で戻った", [await where(), await columns()], [["一覧", "一覧", "?view=issues"], "list,issue,pull,log"]);
    // 一覧に戻っても、下のスイッチは最後に見ていた番号の並びで「一覧」を選んで出し、タブを押すと、その番号のその列へ移る（#1260）
    expect("一覧のスイッチ", await tabs(), ["一覧", "#12", "#800", "ログ"]);
    {
      await tab("issue");
      expect("一覧から「#12」", [await where(), await p.evaluate(() => document.activeElement?.id)], [["イシュー", "#12", "?view=issues&issue=12"], "issueTab-issue"]);
      await goBack();
      expect("一覧から「#12」の後の戻る", await where(), ["一覧", "一覧", "?view=issues"]);
      await tab("log");
      expect("一覧から「ログ」", [await where(), await p.evaluate(() => document.activeElement?.id)], [["イシューのログ", "ログ", "?view=issues&issue=12"], "issueTab-log"]);
      await goBack();
      expect("一覧から「ログ」の後の戻る 1 回目", await where(), ["イシュー", "#12", "?view=issues&issue=12"]);
      await goBack();
      expect("一覧から「ログ」の後の戻る 2 回目", await where(), ["一覧", "一覧", "?view=issues"]);
    }
    // ☰ は、どの列のヘッダーにも置き、見えている列のものだけに id を付ける。押すとリポジトリの一覧が開く（#1260）
    const menuIn = () => p.evaluate(() => [document.querySelectorAll("#repoBody > [data-pane] .bmenu").length, document.getElementById("drawerBtn")?.closest("[data-pane]")?.dataset.pane ?? null]);
    expect("一覧の ☰", await menuIn(), [4, "list"]);
    for (const key of ["issue", "pull", "log"]) {
      await tab(key);
      expect(`${key} の列の ☰`, await menuIn(), [4, key]);
      await p.click("#drawerBtn");
      await p.waitForSelector(".drawer.open");
      await p.waitForTimeout(300);
      expect(`${key} の列の ☰ でリポジトリの一覧`, await p.evaluate(() => getComputedStyle(document.getElementById("navRepos")).visibility), "visible");
      await goBack();
      expect(`${key} の列の ☰ の後の戻る`, [await p.evaluate(() => document.querySelector(".drawer.open") === null), await pane()], [true, key === "issue" ? "イシュー" : key === "pull" ? "PR" : "イシューのログ"]);
    }
    await tab("list");
    await p.click("#mergeEdit");
    await settle();
    // 押せる行（キュー）がなければ、スイッチは消さずに「#番号」と「ログ」を押せないタブにする（#1260）
    expect("マージ権の設定中", [await p.$eval('#repoIssues [data-issue="12"]', (el) => !!el.closest("[inert]")), await columns()], [true, "list"]);
    expect("押せる行がないときのスイッチ", await p.$$eval("#issueTabs [role=tab]", (els) => els.map((el) => [el.textContent.trim(), el.getAttribute("aria-disabled")])), [["一覧", null], ["#", "true"], ["ログ", "true"]]);
    // マージ権の設定中は「外から」を押せないので、一番下まで出してもスイッチを隠さない
    await top("#repoIssues", 99999);
    await p.waitForTimeout(500);
    expect("マージ権の設定中の一番下", !!(await p.$("#statusbar .sb.away")), false);
    await p.click("#mergeEditDone");
    await settle();

    // 一覧の中身が、スイッチに隠れない高さに収まるか、スイッチを隠しているか、「外から」を押せるか、「外から」がスイッチの上にあるか
    const shortList = () => p.evaluate(() => {
      const list = document.getElementById("repoIssues"), r = document.getElementById("extOpen").getBoundingClientRect();
      const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
      const content = [...list.children].reduce((h, c) => h + c.offsetHeight, 0);
      const room = list.clientHeight - document.getElementById("statusbar").offsetHeight;
      return [content <= room, !!document.querySelector("#statusbar .sb.away"), !!hit?.closest("#extOpen"), r.bottom <= document.getElementById("issueTabs").getBoundingClientRect().top];
    });
    // スクロールしない短い一覧では、スイッチを隠さず、「外から」はスイッチの上に出て押せる
    await p.evaluate(() => { window.__issues(2); window.__externalSet([2]); });
    await p.goto(URL_, { waitUntil: "load" });
    await p.waitForSelector("#extOpen");
    await settle();
    expect("短い一覧", await shortList(), [true, false, true, true]);
    await top("#repoIssues", 99999);
    await p.waitForTimeout(500);
    expect("短い一覧を下へ送った", await shortList(), [true, false, true, true]);
    // 一覧には収まるが、スイッチに隠れない高さには収まらない、少しだけ短い一覧では、「外から」をスイッチの下に潜らせず、スイッチを隠して見せる
    const tight = await p.evaluate(() => { const list = document.getElementById("repoIssues"); return innerHeight + [...list.children].reduce((h, c) => h + c.offsetHeight, 0) + 20 - list.clientHeight; });
    await p.setViewportSize({ width: 444, height: Math.round(tight) });
    await settle();
    expect("少しだけ短い一覧", (await shortList()).slice(0, 3), [false, true, true]);
    // 画面を低くしてスクロールするようになったら、一番下ではスイッチを隠す
    await p.setViewportSize({ width: 444, height: 220 });
    await settle();
    await top("#repoIssues", 99999);
    await p.waitForTimeout(500);
    expect("低くした画面の一番下", (await shortList()).slice(0, 3), [false, true, true]);
    await p.setViewportSize({ width: 444, height: 600 });
    await settle();
    expect("高さを戻した", (await shortList()).slice(0, 2), [true, false]);
    await p.click("#extOpen");
    await p.waitForSelector("#extSheet");
  } catch (error) {
    wrong.push(`途中で止まった: ${error.message.split("\n")[0]}`);
  }
  report("リポジトリの画面のスマホのイシュー: 列を一覧の右に並べ、下のスイッチか横のスクロールで列を替え、「一覧」でも戻るでも一覧かシートの同じ位置に戻り、指摘をログに混ぜない。PR かログの列から戻るとイシューの列に戻る", wrong);
  await ctx.close();
}

/* ---------- リポジトリの画面の「完了」の読み直し（#1154） ----------
   読み込みが固まっても、つなぎ直すかリポジトリを替えると読み直す。捨てた読み込みの結果は当てない。den が起動し直したら、リビジョンの数が同じでも読み直す。 */
{
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 960 } });
  const p = await ctx.newPage();
  p.on("pageerror", (error) => errors.push(error.message));
  await addStub(p);
  const text = () => p.$eval("#repoIssues", (el) => el.textContent.replace(/\s+/g, " ").trim());
  const shows = (title) => p.waitForFunction((t) => document.querySelector('#repoIssues [data-issue="70"]')?.textContent.includes(t), title, { timeout: 5000 });
  const reads = async () => (await p.evaluate(() => window.__calls())).filter((c) => c.tool === "list_closed_issues").length;
  const step = async (wrong, what, fn) => {
    try { await fn(); } catch (error) { wrong.push(`${what}: ${error.message.split("\n")[0]}（${await text().catch(() => "一覧なし")}）`); }
  };
  await p.goto(`${SITE.origin}/r/den?view=issues`, { waitUntil: "load" });
  await p.waitForSelector("#repoIssues .wrow");
  await p.waitForTimeout(500);
  {
    const wrong = [];
    await step(wrong, "つなぎ直し", async () => {
      await p.evaluate(() => { window.__doneHang(true); window.__doneTitle("固まった読み"); });
      await p.click("#list-done");
      await p.waitForTimeout(300);
      if (!(await text()).includes("読み込み中")) wrong.push(`固まっている間に「読み込み中…」を出さない: ${await text()}`);
      const stuck = await reads();
      if (stuck !== 1) wrong.push(`固まっている間に ${stuck} 回読んだ（1 回のはず）`);
      await p.evaluate(() => { window.__doneHang(false); window.__doneTitle("つなぎ直した後"); window.__sseDrop(); });
      await shows("つなぎ直した後");
      await p.evaluate(() => window.__doneFree());
      await p.waitForTimeout(300);
      if (!(await text()).includes("つなぎ直した後")) wrong.push(`捨てた読み込みの結果を当てた: ${await text()}`);
    });
    report("リポジトリの画面の「完了」: 読み込みが固まっても、つなぎ直すと読み直し、捨てた読み込みの結果が後から届いても当てない", wrong);
  }
  {
    const wrong = [];
    await step(wrong, "起動し直し", async () => {
      // リビジョンの数は変えずに、起動時刻だけを変える
      await p.evaluate(() => { window.__doneTitle("起動し直した後"); window.__bump("started"); window.__sseDrop(); });
      await shows("起動し直した後");
      const had = await reads();
      await p.waitForTimeout(500);
      if ((await reads()) !== had) wrong.push("起動し直した後、変わっていないのに読み続ける");
      // つなぎ直しただけ（同じ起動、同じリビジョン）なら読み直さない
      await p.evaluate(() => window.__sseDrop());
      await p.waitForTimeout(1800);
      if ((await reads()) !== had) wrong.push("変わっていないのに、つなぎ直しただけで読み直した");
    });
    report("リポジトリの画面の「完了」: den が起動し直したら、リビジョンの数が同じでも読み直す。つなぎ直しただけなら読み直さない", wrong);
  }
  {
    const wrong = [];
    await step(wrong, "リポジトリの行き来", async () => {
      const others = await p.$$eval("[data-nav-repo]", (els) => els.map((el) => el.dataset.navRepo).filter((r) => r !== "den"));
      await p.evaluate(() => { window.__doneHang(true); window.__doneTitle("前のリポジトリの読み"); window.__rev(2); window.__poll(); });
      await p.waitForFunction(() => (window.__doneStuck ?? []).length === 1, null, { timeout: 5000 });
      await p.evaluate(() => { window.__doneHang(false); window.__doneTitle("替えた後"); });
      await p.click(`[data-nav-repo="${others[0]}"]`);
      await p.click("#list-done");
      await shows("替えた後");
      await p.evaluate(() => { window.__doneTitle("戻った後"); window.__doneFree(); });
      await p.waitForTimeout(300);
      if (!(await text()).includes("替えた後")) wrong.push(`前のリポジトリの結果を当てた: ${await text()}`);
      await p.click('[data-nav-repo="den"]');
      await p.click("#list-done");
      await shows("戻った後");
    });
    report("リポジトリの画面の「完了」: 読み込みが固まっても、リポジトリを替えると替えた先を読み、戻ると読み直す", wrong);
  }
  await ctx.close();
}

/* ---------- ホーム、メンバーの列、記録の詳細の、den の中のページへのリンク（#667、#1165） ----------
   文の中の番号はイシューの画面へのリンクで、repos.json にないリポジトリの番号は GitHub を新しいタブで開く。人格の名前はその人格の列へのリンク。押すと移り、戻るで元の画面に戻る。 */
{
  const at = (min) => Date.now() - min * 60_000;
  const denEvents = [
    { seq: 1, at: at(40), kind: "github", text: "PR #91 を作成", url: "https://github.com/example/den/pull/91", tags: ["github"] },
    { seq: 2, at: at(30), kind: "command", text: "#53 と other/lib#3 と PR #92 を見比べた", command: "gh issue view 53", tags: ["shell"] },
    { seq: 3, at: at(20), kind: "command", text: "fix/90 に push", command: "git push", url: "https://github.com/example/den/tree/fix/90", tags: ["github"] },
    { seq: 4, at: at(10), kind: "talk", text: "メッセージ", tags: ["talk"], scope: "den", from_persona: "den", to_persona: "den--調査担当", to_name: "den/調査担当", body: "#90 と other/lib#3 を見てください。", digest: "#90 と other/lib#3 を見てください。", flaggable: true },
    { seq: 5, at: at(10), kind: "talk", text: "💻 den/調査担当 にメッセージ", tags: ["talk"], direction: "sent", peer: "den--調査担当", peer_name: "den/調査担当", message: 4 },
  ];
  const personas = NORMAL.payloads.personas.map((p) => ({ ...p, events: p.id === "den" ? denEvents : [] }));
  // PR #92 は調査担当の作業中に入った PR（#723）
  const issueOf = (number) => ({ number, title: `issue ${number}`, state: "open", url: `https://github.com/example/den/issues/${number}`, assignees: [], labels: [], updated_at: at(30), owner: null, position: null, working: [] });
  const pullOf = (number, extra = {}) => ({ number, title: `PR ${number}`, state: "open", url: `https://github.com/example/den/pull/${number}`, branch: `fix/${number}`, closes: [], updated_at: at(30), merged_at: null, owner: null, position: null, working: [], trusted: true, ...extra });
  const work = { repo: "den", repo_full: "example/den", work_rev: 1, issues_at: at(1), pulls_at: at(1), issues: [issueOf(53), issueOf(90)], queues: {}, pulls: [pullOf(91), pullOf(92, { owner: { id: "den--調査担当", name: "den/調査担当" }, position: 1 })] };
  const base = sceneAnswer({ ...NORMAL.payloads, personas, work });
  // ホームの issue の列
  const homeIssue = { repo: "den", repo_full: "example/den", issue: 90, title: "ホームの列", url: "https://github.com/example/den/issues/90", owner: { id: "den--調査担当", name: "den/調査担当" }, working: [], closed_at: null, pulls: [], events: [], events_more: false, questions: [], findings: [] };
  const homeEvents = [
    { seq: 900, at: at(5), kind: "den", text: "オンにした", tags: ["den"], persona: "den", persona_name: "den" },
    { seq: 2, at: at(30), kind: "command", text: "#53 と other/lib#3 と PR #92 と PR #777 を見比べた", command: "gh issue view 53", tags: ["shell"], persona: "den--調査担当", persona_name: "den/調査担当", repo: "den" },
  ];
  // リポジトリの画面の、den のリポジトリの記録（メンバーの列）
  const teamEvents = denEvents.filter((e) => e.seq !== 5).map((e) => (e.kind === "talk" ? { ...e, persona: null, status: "delivered" } : { ...e, scope: "persona", persona: "den" })).sort((a, b) => b.seq - a.seq);
  const answer = (tool, input) => {
    if (tool === "list_timeline") return { events: input.before === undefined ? homeEvents : [], more: false, latest: 900 };
    if (tool === "list_repo_timeline") return { repo: input.repo, events: input.repo === "den" && input.before === undefined ? teamEvents : [], more: false, versions: { started: 1_000, events: 4, event_edits: 0 } };
    if (tool === "get_issue_log") throw { code: "not_found", message: `#${input.issue} が見つかりません` };
    if (tool === "get_persona" && input.id === "den--調査担当" && input.events_only) return personaEvents([{ ...homeEvents[1], scope: "persona" }], input);
    if (tool === "list_working_issues") return { issues: [homeIssue] };
    if (tool === "list_questions") return { personas: [], questions_rev: {} };
    return base(tool, input);
  };
  const web = await serveWeb({ css: PANEL.css, js: PANEL.js, answer });
  // リポジトリの画面（#1165）。ホーム・メンバー・記録の詳細のどこからでも、人格の名前はメンバー、issue と PR の番号はイシュー、記録はその画面のまま詳細を、ページを読み直さずに開く
  for (const [what, size] of [["パソコン", LARGE_SCREEN], ["スマホ", { width: 444, height: 970 }]]) {
    const wrong = [];
    const one = size.width < 800;
    const ctx = await browser.newContext({ viewport: size, screen: size });
    const p = await ctx.newPage();
    p.on("pageerror", (error) => errors.push(error.message));
    const at = async (label, want) => {
      await p.waitForFunction((want) => decodeURIComponent(location.pathname + location.search) === want, want, { timeout: 5000 })
        .catch(async () => wrong.push(`${label}: ${want} でない: ${await p.evaluate(() => decodeURIComponent(location.pathname + location.search))}`));
      if (!(await p.evaluate(() => window.__same === true))) wrong.push(`${label}: ページごと読み直した`);
      await p.waitForTimeout(350);
    };
    const press = async (label, sel, want) => {
      const el = p.locator(sel).first();
      if (!(await el.count())) return wrong.push(`${label}: ${sel} がない`);
      await el.evaluate((x) => x.click());
      await at(label, want);
    };
    const back = async (label, want) => { await p.goBack(); await at(`${label}から戻る`, want); };
    const issue = (n) => `/r/den?view=issues&issue=${n}`;
    const SUB = "den--調査担当", sub = `/r/den?view=members&of=${encodeURIComponent(SUB)}`;
    /** 1 列ではその人格だけを出し、列を並べる幅ではその列が見える所にある。 */
    const shows = async (label, id) => {
      const got = await p.evaluate((id) => {
        const r = document.querySelector(`#mcols [data-col="${id}"]`)?.getBoundingClientRect(), box = document.getElementById("mcols")?.getBoundingClientRect();
        return !!r && r.left >= box.left - 1 && r.right <= box.right + 1;
      }, id);
      if (!got) wrong.push(`${label}: ${id} の列が見えない`);
    };
    try {
      await p.goto(`${web.origin}/`, { waitUntil: "load" });
      await p.waitForSelector("#tlStream a.bwho", { timeout: 5000 });
      await p.evaluate(() => { window.__same = true; });
      await press("ホームの人格の名前", '#tlStream a.bwho[href="/r/den?view=members"]', "/r/den?view=members");
      await shows("ホームの人格の名前", "den");
      await back("人格の名前", "/");
      await press("ホームの担当の名前", `#tlStream a.bwho[href="${sub}"]`, "/r/den?view=members");
      await shows("ホームの担当の名前", SUB);
      await back("担当の名前", "/");
      await press("ホームの番号", `#tlStream .tlref[href="${issue(53)}"]`, issue(53));
      await p.waitForSelector("#issueScroll", { timeout: 5000 });
      await back("番号", "/");
      await press("ホームの PR の番号", `#tlStream .tlref[href="${issue(92)}"]`, issue(92));
      await back("PR の番号", "/");
      await press("ホームの記録の行", '#tlStream [data-tl-seq="2"]', "/?at=2&of=den--調査担当");
      await p.waitForSelector('#record .zi.sel[data-seq="2"]', { timeout: 5000 });
      // ホームで開いた詳細は、番号や名前で移った先には残さない
      await press("ホームの詳細の番号", `#record a[href="${issue(53)}"]`, issue(53));
      if (await p.$("#record")) wrong.push("ホームで開いた詳細が、番号で移った先に残る");
      await back("ホームの詳細の番号", "/?at=2&of=den--調査担当");
      await p.waitForSelector('#record .zi.sel[data-seq="2"]', { timeout: 5000 });
      await back("記録の行", "/");
      // den のリポジトリの番号は、どの一覧にもない PR も den の中。repos.json にないリポジトリは GitHub
      const hrefs = await p.$$eval("#tlStream .tlref", (as) => as.map((a) => `${a.textContent.trim()} ${a.getAttribute("href")}`));
      for (const want of [`PR #777 ${issue(777)}`, "other/lib#3 https://github.com/other/lib/issues/3"]) if (!hrefs.includes(want)) wrong.push(`ホームの番号の行き先が違う: ${want} がない / ${hrefs.join(", ")}`);
      // どの一覧にもない PR は、番号と GitHub へのリンクだけの詳細を出す
      await press("どの一覧にもない PR", `#tlStream .tlref[href="${issue(777)}"]`, issue(777));
      const lost = await p.evaluate(() => ({ text: document.getElementById("issueScroll")?.closest(".ricol, section")?.textContent ?? "", hrefs: [...document.querySelectorAll("#repoBody a[href*='777']")].map((a) => a.href) }));
      if (!lost.text.includes("777") || !lost.hrefs.some((h) => h.startsWith("https://github.com/example/den/"))) wrong.push(`どの一覧にもない PR の詳細に、番号と GitHub へのリンクがない: ${JSON.stringify(lost)}`);
      await back("どの一覧にもない PR", "/");

      // メンバーの列の中のリンク。記録の詳細を開いたまま番号を押すと、1 列では詳細を閉じて移り、列を並べる幅では開いたまま移る
      await press("ホームの人格の名前（2 回目）", '#tlStream a.bwho[href="/r/den?view=members"]', "/r/den?view=members");
      const bubble = await p.$$eval('#mcols [data-col="den"] .bub .tlref', (as) => as.map((a) => `${a.textContent.trim()} ${a.getAttribute("href")} ${a.target}`).join(", "));
      if (bubble !== `#90 ${issue(90)} , other/lib#3 https://github.com/other/lib/issues/3 _blank`) wrong.push(`吹き出しの番号の行き先が違う: ${bubble}`);
      await press("吹き出しの番号", `#mcols [data-col="den"] .bub .tlref[href="${issue(90)}"]`, issue(90));
      await back("吹き出しの番号", "/r/den?view=members");
      await press("メンバーの記録", '#mcols [data-col="den"] [data-zoom="1"]', "/r/den?view=members&at=1");
      await p.waitForSelector("#record .zi.sel");
      await press("詳細の番号", `#record a[href="${issue(91)}"]`, one ? issue(91) : `${issue(91)}&at=1`);
      if (!!(await p.$("#record")) === one) wrong.push(`番号で移った後の詳細の残し方が違う（1 列では閉じる）: ${!one}`);
      await back("詳細の番号", "/r/den?view=members&at=1");
      if (!(await p.$('#record .zi.sel[data-seq="1"]'))) wrong.push("戻っても、開いていた記録の詳細を出さない");
      await back("メンバーの記録", "/r/den?view=members");
    } catch (error) {
      wrong.push(`途中で止まった: ${error.message.split("\n")[0]}`);
    }
    report(`リンク: リポジトリの画面では、人格の名前はメンバー、issue と PR の番号はイシュー、記録はその画面のまま詳細を、ページを読み直さずに開き、戻るで元の画面に戻る（${what}）`, wrong);
    await ctx.close();
  }
  await web.close();
}

/* ---------- バージョンが変わったときの読み直し ----------
   den に埋め込んだコンソールの内容のバージョン（list_personas の daemon.build.panel）と、このコンソールのバージョン（window.DEN_BUILD.panel）を比べる。
   代用品は、ページを読み直しても入れ直し、何回目に開いたかを sessionStorage に数える。 */

/**
 * 読み直しを確かめる代用品。cfg.client はコンソールのバージョン（window.DEN_BUILD）、cfg.server は人格の一覧の daemon.build。
 * __poll() で今の一覧を送り直し、__setServer(build) で den のバージョンを変える（den をビルドし直して起動し直した）。
 */
function reloadStub({ cfg, payloads }) {
  sessionStorage.setItem("__loads", String(Number(sessionStorage.getItem("__loads") || 0) + 1));
  if (cfg.client) window.DEN_BUILD = cfg.client;
  const repo = "den";
  const list = () => ({ ...payloads, daemon: { ...payloads.daemon, ...(cfg.server ? { build: cfg.server } : {}) } });
  window.__setServer = (build) => { cfg.server = build; };
  // __poll() で、人格の一覧を送り直す（den のバージョンが変わっていれば、コンソールは読み直す）
  window.__poll = () => setTimeout(() => window.__sendRaw("personas", list()), 0);
  window.__installDen({
    read(tool, input) {
      if (tool === "list_personas") return list();
      if (tool === "list_repo_timeline") return { repo, events: [], more: false, versions: { started: 1000, events: 0, event_edits: 0 } };
      if (tool === "list_work") return { repo, repo_full: `example/${repo}`, issues_at: null, pulls_at: null, issues: [], pulls: [] };
      return {};
    },
    versions: () => ({ started: 1000, personas: 1, events: 0, event_edits: 0, work: 0 }),
    call: () => ({}),
  });
}

/** 読み直しの途中でも読めるよう、失敗したら少し待って読み直す。 */
async function readPage(p, fn) {
  for (let i = 0; ; i++) {
    try {
      await p.waitForLoadState("load");
      return await p.evaluate(fn);
    } catch (error) {
      if (i > 50) throw error;
      await p.waitForTimeout(100);
    }
  }
}
/** 何回開いたか。 */
const loadsOf = (p) => readPage(p, () => Number(sessionStorage.getItem("__loads")));
/** コンソールが描けるのを待つ。 */
const panelReady = (p) => p.waitForSelector(PICK);

/** 1 つの場合を開いて確かめる。check は違う点の配列を返す。 */
async function reloadRun(name, cfg, check) {
  const ctx = await browser.newContext({ viewport: { width: 700, height: 800 } });
  const p = await ctx.newPage();
  p.on("pageerror", (error) => errors.push(error.message));
  await p.addInitScript(fakeTransport);
  await p.addInitScript(reloadStub, { cfg, payloads: NORMAL.payloads });
  let wrong;
  try {
    await p.goto(PAGE, { waitUntil: "load" });
    wrong = await check(p);
  } catch (error) {
    wrong = [`例外: ${error.message}`];
  }
  report(name, wrong);
  await ctx.close();
}

// panel はコンソールの内容のバージョン
const BUILD_A = { commit: "41c65f0", built_at: 1_794_020_505_017, panel: "p1" };
const BUILD_B = { commit: "9c067a9", built_at: 1_794_030_505_017, panel: "p2" };

/** メンバーの画面の「＋」で、担当を増やすシートを出し、担当の名前を打つ。 */
async function typeSplitName(p) {
  await p.click("#memberAdd");
  await p.waitForSelector("#splitName");
  await p.keyboard.type("テスト");
}

/**
 * 打っている途中は待つことを確かめる。名前を打った後に update でバージョンを変え、
 * 入力フィールドから離れても、シートを閉じても、下書きが残る間は読み直さない。下書きを消して離れたら読み直す。
 */
async function typingReloadChecks(p, update) {
  const wrong = [];
  await panelReady(p);
  await typeSplitName(p);
  await update();
  const still = async (what) => {
    await p.waitForTimeout(1600);
    if ((await loadsOf(p)) !== 1) wrong.push(`${what}読み直した`);
  };
  await still("打っている間に");
  await p.click("#sheetTitle"); // 入力フィールドから離れる（focusout）。下書きは残る
  await still("下書きが残るのに、入力欄から離れただけで");
  await p.click("[data-split-cancel]"); // シートを閉じる。下書きは残る
  await still("下書きが残るのに、シートを閉じただけで");
  await p.click("#memberAdd");
  await p.waitForSelector("#splitName");
  await p.fill("#splitName", "");
  await p.click("#sheetTitle");
  await p.waitForTimeout(1600);
  const loads = await loadsOf(p);
  if (loads !== 2) wrong.push(`下書きを消して入力欄から離れても読み直さない: ${loads} 回開いた`);
  return wrong;
}

await reloadRun("読み直し: 盤の中身の版が違えば、1 回だけ読み直す", { client: BUILD_A, server: BUILD_B }, async (p) => {
  const wrong = [];
  await p.waitForTimeout(1500);
  if ((await loadsOf(p)) !== 2) wrong.push(`読み直していない: ${await loadsOf(p)} 回開いた`);
  await panelReady(p);
  await readPage(p, () => window.__poll());
  await p.waitForTimeout(1000);
  if ((await loadsOf(p)) !== 2) wrong.push(`同じ版のために 2 回読み直した: ${await loadsOf(p)} 回開いた`);
  return wrong;
});

await reloadRun("読み直し: 版が同じなら読み直さない。den が変わったら読み直す", { client: BUILD_A, server: BUILD_A }, async (p) => {
  const wrong = [];
  await panelReady(p);
  await p.evaluate(() => window.__poll());
  await p.waitForTimeout(500);
  if ((await loadsOf(p)) !== 1) wrong.push("同じ版で読み直した");
  await p.evaluate((b) => { window.__setServer(b); window.__poll(); }, BUILD_B);
  await p.waitForTimeout(1000);
  if ((await loadsOf(p)) !== 2) wrong.push("den の版が変わっても読み直さない");
  return wrong;
});

await reloadRun("読み直し: 盤に関係のない den の更新（commit が違い、盤の中身が同じ）では読み直さない", { client: BUILD_A, server: { ...BUILD_B, panel: BUILD_A.panel } }, async (p) => {
  await panelReady(p);
  await p.evaluate(() => window.__poll());
  await p.waitForTimeout(800);
  return (await loadsOf(p)) === 1 ? [] : ["盤の中身が同じなのに読み直した"];
});

await reloadRun("読み直し: dirty のまま作り直して盤の中身が変われば（commit が同じでも）読み直す", { client: { ...BUILD_A, commit: "41c65f0-dirty" }, server: { ...BUILD_A, commit: "41c65f0-dirty", panel: "p3" } }, async (p) => {
  await p.waitForTimeout(1500);
  return (await loadsOf(p)) === 2 ? [] : ["読み直さない"];
});

await reloadRun("読み直し: 版を読めなければ比べない", { client: { commit: "41c65f0" }, server: BUILD_B }, async (p) => {
  const wrong = [];
  await panelReady(p);
  await p.evaluate(() => window.__poll());
  await p.waitForTimeout(800);
  if ((await loadsOf(p)) !== 1) wrong.push("盤の版がないのに読み直した");
  await p.evaluate(() => { window.DEN_BUILD = { commit: "41c65f0", panel: "p1" }; window.__setServer({ commit: "9c067a9" }); window.__poll(); });
  await p.waitForTimeout(800);
  if ((await loadsOf(p)) !== 1) wrong.push("den の版がないのに読み直した");
  return wrong;
});

await reloadRun("読み直し: 打っている途中は読み直しを待つ", { client: BUILD_A, server: BUILD_A }, (p) =>
  typingReloadChecks(p, () => p.evaluate((b) => { window.__setServer(b); window.__poll(); }, BUILD_B)),
);

await reloadRun("読み直し: 盤に触っていても読み直す", { client: BUILD_A, server: BUILD_A }, async (p) => {
  await panelReady(p);
  await p.click("#memberAdd");
  await p.click("[data-split-cancel]");
  await p.evaluate((b) => { window.__setServer(b); window.__poll(); }, BUILD_B);
  await p.waitForTimeout(1000);
  return (await loadsOf(p)) === 2 ? [] : ["読み直さない"];
});

await reloadRun("読み直し: リロードのアイコンを押すと、打っている途中でも同じ版でもすぐ読み直す", { client: BUILD_A, server: BUILD_A }, async (p) => {
  const wrong = [];
  await panelReady(p);
  await typeSplitName(p);
  // シートを開いたまま、担当の名前のフィールドにフォーカスと打ちかけの文字がある間に押す。
  // ドロワーのアイコンはシートの後ろ（押せない）にあるので、DOM から押す。押してもフォーカスは名前のフィールドに残る
  const typing = await p.evaluate(() => {
    const input = document.getElementById("splitName");
    const ok = document.activeElement === input && input.value !== "";
    document.getElementById("reloadPanel").click();
    return ok;
  });
  if (!typing) wrong.push("押したときに、担当の名前の欄にフォーカスと打ちかけの文字がない");
  await p.waitForTimeout(1200);
  if ((await loadsOf(p)) !== 2) wrong.push(`読み直さない: ${await loadsOf(p)} 回開いた`);
  await panelReady(p);
  // 1 列ではドロワーを重ねて出してから押す
  await p.click("#drawerBtn");
  await p.waitForSelector(".drawer.open");
  await p.waitForTimeout(300);
  await p.click("#reloadPanel");
  await p.waitForTimeout(1500);
  if ((await loadsOf(p)) !== 3) wrong.push("2 回目に押しても読み直さない");
  return wrong;
});

/**
 * サポートの開き方（#554。panel/support.js）。レールの「サポート」で紹介のダイアログを出す。「開く ↗」とバーの「🛟 サポート」は session_url への本物のリンクで、
 * 押したらすぐ開き、オフなら同時に turn_on を呼ぶ（失敗は通知）。session_url がないときだけ、ダイアログの中で turn_on して待ち、URL が出たら「開く ↗」をリンクに替える。
 * 時間切れ（window.DEN_SUPPORT_WAIT で短くする）、turn_on の失敗、オンになった後に offline かエラーに戻ったときは「1 分待っても…」と「もう一度」。
 * target="_blank" のリンクを押すと、ページの中で開くのを止めて、押した URL を __links に残す。
 */
await (async () => {
  const name = "サポート: レールの「サポート」で紹介のダイアログを出し、「開く ↗」と帯のボタンは session_url へのリンクで、オフなら同時に turn_on（失敗は知らせ）。URL がないときだけダイアログで turn_on して待ち、URL が出たらリンクに替える。時間切れ・turn_on の失敗・offline かエラーに戻ったら「もう一度」。turn_on は呼んでいる間は呼び直さない。オンのときだけ「オフにする」を出し、押すと閉じて turn_off を呼ぶ";
  const wrong = [];
  const ctx = await browser.newContext({ viewport: { width: 700, height: 800 } });
  const p = await ctx.newPage();
  p.on("pageerror", (error) => errors.push(error.message));
  const URL_ON = "https://claude.ai/code/session_support";
  const support = { ...NORMAL.payloads.personas[0], id: "_support", repo: "_support", repo_full: "", display_name: "サポート", emoji: "🛟", role: null, caffeinate: false, session_url: URL_ON, state: "online" };
  await p.addInitScript(() => {
    window.DEN_SUPPORT_WAIT = 1500;
    // 新しいタブで開くリンクは、開かずに押した URL を残す（コンソールの受け手より先に、捕捉で止める）
    window.__links = [];
    window.addEventListener("click", (e) => {
      const a = e.target.closest?.('a[target="_blank"]');
      if (!a) return;
      e.preventDefault();
      window.__links.push(a.href);
    }, true);
    // 中ボタンで押したリンクも開かない（コンソールの受け手には届く）
    window.addEventListener("auxclick", (e) => { if (e.target.closest?.('a[target="_blank"]')) e.preventDefault(); }, true);
  });
  await p.addInitScript(fakeTransport);
  // fakeTransport が置いた入口を包み、turn_on を数え、window.__turnOnFail を立てている間は断る。ほかは場面の代用品へ
  await p.addInitScript(() => {
    const install = window.__installDen;
    window.__installDen = (den) => install({
      ...den,
      call(tool, input, signal) {
        if (tool === "turn_on" && window.__turnOnFail) {
          window.__turnOnCalls = (window.__turnOnCalls ?? 0) + 1;
          return Promise.reject({ code: "tool_error", message: "オンにできません（試し）" });
        }
        if (tool === "turn_on") window.__turnOnCalls = (window.__turnOnCalls ?? 0) + 1;
        if (tool === "turn_off") {
          (window.__turnOffCalls ??= []).push(input);
          if (window.__turnOffFail) return Promise.reject({ code: "tool_error", message: "オフにできません（試し）" });
        }
        // window.__turnOnHold を立てている間は、turn_on のレスポンスを止める（window.__turnOnRelease() で返す）
        if (tool === "turn_on" && window.__turnOnHold) {
          // 返すときに window.__turnOnFail が立っていれば断る
          return new Promise((resolve) => { window.__turnOnRelease = resolve; })
            .then(() => (window.__turnOnFail ? Promise.reject({ code: "tool_error", message: "オンにできません（試し）" }) : den.call(tool, input, signal)));
        }
        return den.call(tool, input, signal);
      },
    });
  });
  await p.addInitScript(stub, { payloads: { ...NORMAL.payloads, personas: [...NORMAL.payloads.personas, support] } });
  const look = () => p.evaluate(() => {
    const text = (id) => document.getElementById(id)?.textContent.replace(/\s+/g, " ").trim() ?? null;
    const go = document.getElementById("supportGo");
    const head = document.getElementById("supportOpen");
    return {
      dialog: !!document.getElementById("supportDlg"),
      title: text("supportTitle"),
      items: [...document.querySelectorAll("#supportDlg .suplist > li")].map((li) => li.textContent.trim()),
      off: text("supportOff"),
      fail: text("supportFail"),
      go: go ? go.textContent.trim() : null,
      goHref: go?.getAttribute("href") ?? null,
      goTarget: go?.getAttribute("target") ?? null,
      busy: go?.getAttribute("aria-busy") ?? null,
      spin: !!go?.querySelector(".zspin"),
      head: head ? head.textContent.trim() : null,
      headHref: head?.getAttribute("href") ?? null,
      headTarget: head?.getAttribute("target") ?? null,
      headBusy: head?.getAttribute("aria-busy") ?? null,
      headSpin: !!head?.querySelector(".zspin"),
      toasts: [...document.querySelectorAll("#toasts .toast")].map((t) => t.textContent.trim()),
      path: location.pathname,
      inert: !!document.querySelector(".layout")?.inert,
      links: window.__links,
      turnOn: window.__turnOnCalls ?? 0,
      canOff: !!document.getElementById("supportTurnOff"),
      turnOff: window.__turnOffCalls ?? [],
    };
  });
  /** den の側のサポートの状態を変え、変わったことを知らせる。 */
  const setSupport = async (patch) => {
    await p.evaluate((patch) => { window.__patchPersona("_support", patch); window.__bump("personas"); window.__poll(); }, patch);
    await p.waitForTimeout(400);
  };
  const SUPPORT = "#navSupport";
  /** ドロワーを開き、レールの「サポート」を押す。 */
  const openDialog = async () => {
    if (!(await p.evaluate(() => document.getElementById("drawer").classList.contains("open")))) {
      await p.click("#drawerBtn");
      await p.waitForSelector(".drawer.open");
      await p.waitForTimeout(300);
    }
    await p.click(SUPPORT);
    await p.waitForSelector("#supportDlg");
  };
  const FAIL = "1 分待ってもサポートが開けませんでした。もう一度試すか、時間をおいてください。";
  // den が turn_on を断ったときの理由（actions.js の actionFailed。tool_error はその文のまま）
  const REFUSED = "オンにできません（試し）";
  const ITEMS = ["den の環境の診断", "既存のリポジトリの取り込み", "リポジトリの追加と編集", "設定のバックアップ", "コマンドフィルターの調整"];
  try {
    await p.goto(PAGE, { waitUntil: "load" });
    await p.waitForSelector(SUPPORT, { state: "attached" });

    // 動いているとき: 「サポート」を押すと、人格の画面に移らずにダイアログを出す。「開く ↗」は session_url へのリンクで、押すとそのまま開き、ダイアログを閉じる（turn_on は呼ばない）
    await openDialog();
    let v = await look();
    if (v.path !== "/r/den") wrong.push(`「サポート」を押したら移った: ${v.path}`);
    if (v.title !== "🛟サポート" || JSON.stringify(v.items) !== JSON.stringify(ITEMS)) wrong.push(`ダイアログの中身が違う: ${v.title} ${JSON.stringify(v.items)}`);
    if (v.off !== null || v.go !== "開く" || v.goHref !== URL_ON || v.goTarget !== "_blank") wrong.push(`動いているときのダイアログが違う: ${v.off} ${v.go} ${v.goHref} ${v.goTarget}`);
    if (!v.inert) wrong.push("ダイアログの後ろを押せる");
    await p.keyboard.press("Escape");
    await p.waitForTimeout(200);
    if ((await look()).dialog) wrong.push("Esc でダイアログを閉じない");
    await openDialog();
    await p.click("#supportGo");
    await p.waitForTimeout(200);
    v = await look();
    if (JSON.stringify(v.links) !== JSON.stringify([URL_ON]) || v.dialog || v.turnOn) wrong.push(`動いているときの「開く」が違う: リンク ${JSON.stringify(v.links)} ダイアログ ${v.dialog} turn_on ${v.turnOn}`);

    // 「オフにする」は、確かめずにダイアログを閉じて turn_off を呼ぶ。失敗も、人格のメニューの「オフにする」と同じく通知に出す
    for (const [fail, toast] of [[true, "オフにできません（試し）"], [false, "をオフにしました"]]) {
      await p.evaluate((on) => { window.__turnOffFail = on; window.__turnOffCalls = []; }, fail);
      await openDialog();
      await p.click("#supportTurnOff");
      await p.waitForTimeout(200);
      v = await look();
      if (v.dialog || JSON.stringify(v.turnOff) !== '[{"id":"_support"}]' || !v.toasts.some((t) => t.includes(toast))) wrong.push(`「オフにする」が違う: ダイアログ ${v.dialog} turn_off ${JSON.stringify(v.turnOff)} ${JSON.stringify(v.toasts)}`);
    }
    // 接続中とエラーのときは「オフにする」を出さない
    for (const state of ["starting", "error"]) {
      await setSupport({ state });
      await openDialog();
      if ((await look()).canOff) wrong.push(`${state} のときに「オフにする」を出す`);
      await p.click("#supportCancel");
      await p.waitForTimeout(150);
    }

    // オフで URL があるとき: 添え書きを出し、「開く ↗」はリンクのまま。押すとすぐ開き、同時に turn_on を呼んでダイアログを閉じる
    await setSupport({ state: "offline" });
    await openDialog();
    v = await look();
    if (v.canOff) wrong.push("オフのときに「オフにする」を出す");
    if (v.off !== "今はオフです。「開く」を押すと、オンにしながら開きます。" || v.goHref !== URL_ON) wrong.push(`オフのダイアログが違う: ${v.off} ${v.goHref}`);
    await p.evaluate(() => { window.__turnOnHold = true; });
    await p.click("#supportGo");
    await p.waitForTimeout(150);
    v = await look();
    if (v.links.length !== 2 || v.links[1] !== URL_ON || v.turnOn !== 1 || v.dialog) wrong.push(`オフで「開く」を押したときが違う: リンク ${JSON.stringify(v.links)} turn_on ${v.turnOn} ダイアログ ${v.dialog}`);
    // turn_on が返る前にもう一度押しても、turn_on を呼び直さない
    await openDialog();
    await p.click("#supportGo");
    await p.waitForTimeout(150);
    v = await look();
    if (v.turnOn !== 1) wrong.push(`turn_on が返る前に押し直したら、turn_on を呼び直した: ${v.turnOn} 回`);
    await p.evaluate(() => { window.__turnOnHold = false; window.__turnOnRelease(); });
    await p.waitForTimeout(300);
    // turn_on が失敗したら知らせる
    await p.evaluate(() => { window.__turnOnFail = true; });
    await openDialog();
    await p.click("#supportGo");
    await p.waitForTimeout(300);
    v = await look();
    if (!v.toasts.includes(REFUSED)) wrong.push(`turn_on の失敗を知らせない: ${JSON.stringify(v.toasts)}`);
    await p.evaluate(() => { window.__turnOnFail = false; });
    // 中ボタンで押した（新しいタブで開いた）ときも turn_on を呼ぶ。ダイアログは閉じない
    await openDialog();
    const t9 = (await look()).turnOn;
    await p.click("#supportGo", { button: "middle" });
    await p.waitForTimeout(300);
    v = await look();
    if (v.turnOn !== t9 + 1 || !v.dialog) wrong.push(`中ボタンで押したときが違う: turn_on ${v.turnOn - t9} 回 ダイアログ ${v.dialog}`);
    // 右クリック（長押し）のメニューでは turn_on しない（メニューを閉じただけでオンにしない）
    await p.waitForTimeout(300);
    await p.click("#supportGo", { button: "right" });
    await p.waitForTimeout(300);
    v = await look();
    if (v.turnOn !== t9 + 1) wrong.push(`右クリックのメニューで turn_on した: ${v.turnOn - t9 - 1} 回`);
    await p.click("#supportCancel");
    await p.waitForTimeout(300);

    // URL がない（まだ一度も動いていない）とき: 「開く」はボタン。押すと turn_on してダイアログの中で待ち、URL が出たら「開く ↗」をリンクに替える（自分では開かない）
    await setSupport({ state: "offline", session_url: null });
    await openDialog();
    v = await look();
    const t0 = v.turnOn, l0 = v.links.length;
    if (v.go !== "開く" || v.goHref !== null) wrong.push(`URL がないときの「開く」がボタンでない: ${v.go} ${v.goHref}`);
    await p.click("#supportGo");
    await p.waitForTimeout(100);
    v = await look();
    if (v.go !== "オンにしています…" || v.busy !== "true" || !v.spin || v.turnOn !== t0 + 1 || v.off !== null) wrong.push(`待つ間の形か turn_on が違う: ${v.go} ${v.busy} ${v.spin} ${v.turnOn - t0} ${v.off}`);
    // 一覧がまだオフのままでも（turn_on の後の一覧が届く前）、あきらめない
    await p.waitForTimeout(300);
    if ((await look()).fail) wrong.push("一覧が届く前に、オフのままなのであきらめた");
    await setSupport({ state: "starting", session_url: null });
    if ((await look()).go !== "オンにしています…") wrong.push("URL が出る前に待つのをやめた");
    await setSupport({ state: "online", session_url: URL_ON });
    v = await look();
    if (!v.dialog || v.go !== "開く" || v.goHref !== URL_ON || v.fail !== null || v.links.length !== l0) wrong.push(`URL が出たときの形が違う: ダイアログ ${v.dialog} ${v.go} ${v.goHref} ${v.fail} リンク ${JSON.stringify(v.links.slice(l0))}`);
    await p.click("#supportCancel");
    await p.waitForTimeout(150);

    // 時間切れ: 「1 分待っても…」と「もう一度」。「もう一度」でまた試す
    await setSupport({ state: "offline", session_url: null });
    await openDialog();
    await p.click("#supportGo");
    await p.waitForTimeout(1900);
    v = await look();
    if (v.fail !== FAIL || v.go !== "もう一度" || v.off !== null) wrong.push(`時間切れの形が違う: ${v.fail} ${v.go} ${v.off}`);
    const before = v.turnOn;
    await p.click("#supportGo");
    await p.waitForTimeout(100);
    v = await look();
    if (v.turnOn !== before + 1 || v.go !== "オンにしています…" || v.fail !== null) wrong.push(`「もう一度」でまた試さない: ${v.turnOn - before} ${v.go} ${v.fail}`);
    // オンになった後に offline に戻ったら、待たずにあきらめる
    await setSupport({ state: "starting", session_url: null });
    await setSupport({ state: "offline", session_url: null });
    if ((await look()).fail !== FAIL) wrong.push("offline に戻ってもあきらめない");
    // オンになった後にエラーに戻ったときも
    await p.click("#supportGo");
    await p.waitForTimeout(100);
    await setSupport({ state: "starting", session_url: null });
    await setSupport({ state: "error", session_url: null });
    if ((await look()).fail !== FAIL) wrong.push("エラーに戻ってもあきらめない");
    // turn_on が失敗したら、待たずにあきらめる
    await setSupport({ state: "offline", session_url: null });
    await p.evaluate(() => { window.__turnOnFail = true; });
    await p.click("#supportGo");
    await p.waitForTimeout(300);
    // すぐの失敗は「1 分待っても…」でなく、den の理由を出す
    v = await look();
    if (v.fail !== REFUSED || v.go !== "もう一度") wrong.push(`turn_on の失敗であきらめないか、理由を出さない: ${v.fail} ${v.go}`);
    await p.evaluate(() => { window.__turnOnFail = false; });
    // turn_on が返る前に閉じて開き直し、「開く」を押しても、turn_on を呼び直さない（レスポンスを待つ）
    await p.evaluate(() => { window.__turnOnHold = true; });
    const t1 = (await look()).turnOn;
    await p.click("#supportGo");
    await p.waitForTimeout(100);
    await p.click("#supportCancel");
    await p.waitForTimeout(150);
    await openDialog();
    v = await look();
    if (v.go !== "開く") wrong.push(`待つ間に閉じて開き直したら、待つ形が残る: ${v.go}`);
    await p.click("#supportGo");
    await p.waitForTimeout(100);
    v = await look();
    if (v.turnOn !== t1 + 1 || v.go !== "オンにしています…") wrong.push(`turn_on が返る前に開き直して押したら、turn_on を呼び直した: ${v.turnOn - t1} 回 ${v.go}`);
    await p.evaluate(() => { window.__turnOnHold = false; window.__turnOnRelease(); });
    await p.click("#supportCancel");
    await p.waitForTimeout(300);
    await setSupport({ state: "online", session_url: URL_ON });

    // 保存とバックアップの画面のヘッダーのバーのボタン:動いていれば、ダイアログを出さずにすぐ開く（ドロワーは「サポート」を押したときから開いたまま）
    if (!(await p.evaluate(() => document.getElementById("drawer").classList.contains("open")))) {
      await p.click("#drawerBtn");
      await p.waitForSelector(".drawer.open");
      await p.waitForTimeout(300);
    }
    await p.click("#acctbtn");
    await p.click("#openStore");
    await p.waitForSelector("#supportOpen");
    v = await look();
    const l1 = v.links.length, t2 = v.turnOn;
    if (v.head !== "🛟サポート" || v.headHref !== URL_ON || v.headTarget !== "_blank") wrong.push(`帯のボタンが session_url へのリンクでない: ${v.head} ${v.headHref} ${v.headTarget}`);
    await p.click("#supportOpen");
    await p.waitForTimeout(200);
    v = await look();
    if (v.dialog || v.links.length !== l1 + 1 || v.links.at(-1) !== URL_ON || v.turnOn !== t2) wrong.push(`帯のボタンですぐ開かない: ダイアログ ${v.dialog} ${JSON.stringify(v.links.slice(l1))} turn_on ${v.turnOn - t2}`);
    // オフなら、押すとすぐ開き、同時に turn_on を呼ぶ。呼んでいる間は「オンにしています…」
    await setSupport({ state: "offline" });
    await p.evaluate(() => { window.__turnOnHold = true; });
    await p.click("#supportOpen");
    await p.waitForTimeout(150);
    v = await look();
    if (v.links.at(-1) !== URL_ON || v.links.length !== l1 + 2 || v.turnOn !== t2 + 1 || v.dialog) wrong.push(`オフで帯のボタンを押したときが違う: ${JSON.stringify(v.links.slice(l1))} turn_on ${v.turnOn - t2} ダイアログ ${v.dialog}`);
    if (v.head !== "オンにしています…" || v.headBusy !== "true" || !v.headSpin) wrong.push(`帯のボタンの turn_on の間の形が違う: ${v.head} ${v.headBusy} ${v.headSpin}`);
    await p.evaluate(() => { window.__turnOnHold = false; window.__turnOnRelease(); });
    await p.waitForTimeout(300);
    if ((await look()).head !== "🛟サポート") wrong.push("turn_on が返っても「オンにしています…」のまま");
    // URL がなければ、ボタンを押すとダイアログを開いて待つ形にする
    await setSupport({ state: "offline", session_url: null });
    v = await look();
    if (v.headHref !== null) wrong.push(`URL がないのに帯のボタンがリンク: ${v.headHref}`);
    await p.click("#supportOpen");
    await p.waitForSelector("#supportDlg");
    await p.waitForTimeout(100);
    v = await look();
    if (v.go !== "オンにしています…" || v.turnOn !== t2 + 2) wrong.push(`URL がないときの帯のボタンでダイアログが待つ形にならない: ${v.go} turn_on ${v.turnOn - t2}`);
    // 閉じたら、開いたバーのボタンにフォーカスを戻す（隠れたレールの「サポート」には行かない）
    await p.click("#supportCancel");
    await p.waitForTimeout(150);
    const focused = await p.evaluate(() => document.activeElement?.id ?? null);
    if (focused !== "supportOpen") wrong.push(`帯のボタンで開いたダイアログを閉じても、ボタンにフォーカスが戻らない: ${focused}`);

    const overDrawer = async () => {
      await p.evaluate(() => {
        const b = document.createElement("button");
        b.dataset.openDrawer = "";
        document.body.append(b);
        b.click();
        b.remove();
      });
      await p.waitForSelector(".drawer.open");
      await p.waitForTimeout(300);
    };
    // ダイアログで待つ間にサポートが一覧から外れたら、ダイアログを閉じて待つのをやめる。「1 分待っても…」は出さない
    await overDrawer();
    await p.click(SUPPORT);
    await p.waitForSelector("#supportDlg");
    // 前に出た通知は消えるのを待つ（4.2 秒）
    await p.waitForFunction(() => !document.querySelector("#toasts .toast"), null, { timeout: 6000 });
    await p.click("#supportGo");
    await p.waitForTimeout(100);
    await p.evaluate(() => { window.__dropPersona("_support"); window.__bump("personas"); window.__poll(); });
    await p.waitForTimeout(2000);
    v = await look();
    if (v.dialog || v.toasts.includes(FAIL)) wrong.push(`待つ間にサポートが外れたときの形が違う: ダイアログ ${v.dialog} ${JSON.stringify(v.toasts)}`);
  } catch (error) {
    wrong.push(`例外: ${error.message.split("\n").slice(0, 6).join(" / ")}`);
  }
  report(name, wrong);
  await ctx.close();
})();

// issue の本文を整える処理（panel/issue-body.js の bodyHtml・bodyClick）。ブラウザの中で、モジュールを直に読んで確かめる
await (async () => {
  const name = "issue の本文: GitHub の部品と図の埋め込みの印を外し、画像だけのリンクを外し、http・https と相対のリンクを新しいタブで開き、ほかのリンクは開かない。# のリンク（見出しへのものも）は本文の中で動く";
  const wrong = [];
  const ctx = await browser.newContext();
  const p = await ctx.newPage();
  try {
    const source = await readFile(resolve("panel/issue-body.js"), "utf8");
    const got = await p.evaluate(async (source) => {
      const m = await import(`data:text/javascript;charset=utf-8,${encodeURIComponent(source)}`);
      const out = (html) => m.bodyHtml(html);
      const links = (html) => {
        const t = document.createElement("template");
        t.innerHTML = m.bodyHtml(html);
        return [...t.content.querySelectorAll("a")].map((a) => [a.getAttribute("href"), a.getAttribute("target"), a.getAttribute("rel")]);
      };
      // # のリンクを押したとき。崩れた % の並びでも止まらず、本文の中の行き先を見せる
      // 見出しへのリンク（#やること）は、見出しへ移した id（user-content-やること）の見出しを見せる
      const body = document.createElement("div");
      body.innerHTML = `<p><a href="#user-content-fn-1">1</a> <a href="#%E0%A4%A">崩れた</a> <a href="#やること">見出し</a></p><div style="height: 3000px"></div><p id="user-content-fn-1">脚注</p><p id="%E0%A4%A">崩れた先</p><div style="height: 3000px"></div>${m.bodyHtml('<div class="markdown-heading"><h2>やること</h2><a id="user-content-やること" class="anchor" href="#やること"></a></div>')}`;
      document.body.append(body);
      body.addEventListener("click", m.bodyClick);
      const errors = [];
      window.addEventListener("error", (e) => errors.push(e.message));
      const clicks = [];
      for (const a of body.querySelectorAll("a")) {
        window.scrollTo(0, 0);
        const before = location.href;
        a.click();
        await new Promise((r) => setTimeout(r, 50));
        clicks.push({ moved: window.scrollY > 0, same: location.href === before });
      }
      const heading = body.querySelector("h2").getBoundingClientRect();
      const headingShown = heading.top >= 0 && heading.bottom <= innerHeight;
      const ISSUE = "https://github.com/example/den/issues/53";
      const resolved = (html) => {
        const t = document.createElement("template");
        t.innerHTML = m.bodyHtml(html, ISSUE);
        return [...t.content.querySelectorAll("a")].map((a) => [a.getAttribute("href"), a.getAttribute("target"), a.getAttribute("rel")]);
      };
      // 絵文字の画像が読み込めなければ、説明（:shipit:）の字
      const emoji = document.createElement("p");
      emoji.innerHTML = '<img class="emoji" title=":shipit:" alt=":shipit:" src="https://github.githubassets.com/x.png"><img alt="図" src="x">';
      document.body.append(emoji);
      for (const img of [...emoji.querySelectorAll("img")]) m.mediaFailed(img);
      return {
        empty: [out(""), out("  "), out(null)],
        http: links('<a href="https://example.com/a">a</a><a href="HTTP://example.com/b" target="_self">b</a>'),
        other: links('<a href="javascript:alert(1)">j</a><a href=" javascript:alert(1)">j2</a><a href="mailto:a@example.com">m</a><a href="/cognitom/den/issues/1">相対</a><a href="docs/spec/README.md">相対 2</a><a>なし</a>'),
        hash: links('<a href="#user-content-fn-1" target="_blank">1</a>'),
        badge: out('<p>CI: <a href="https://github.com/example/den/actions"><img src="https://github.com/b.svg" alt="build"></a></p>'),
        attached: out('<p><a target="_blank" rel="noopener noreferrer" href="https://github.com/x"><img src="https://github.com/x" alt="x"></a></p>'),
        mixed: links('<p><a href="https://github.com/example/den"><img src="https://github.com/e.png" alt=""> den のリポジトリ</a></p>'),
        chrome: out('<div class="markdown-heading"><h2>題</h2><a id="user-content-題" class="anchor" href="#題"><svg></svg></a></div><div class="highlight"><pre>a</pre><div class="zeroclipboard-container"><clipboard-copy value="a"><svg class="d-none"></svg></clipboard-copy></div></div><span class="d-none">隠す</span>'),
        // 見出しの中にアンカーがある古い形と、見出しに id がすでにある形
        // 1 つの親に見出しが 2 つあっても、アンカーのすぐ前の見出しに移す
        twoHeadings: out('<div><h2>一</h2><a id="user-content-一" class="anchor" href="#一"></a><h2>二</h2><a id="user-content-二" class="anchor" href="#二"></a></div>'),
        oldHeading: out('<h3><a id="user-content-old" class="anchor" href="#old"></a>古い形</h3><h3 id="keep"><a id="user-content-x" class="anchor" href="#x"></a>x</h3>'),
        relative: resolved('<a href="/cognitom/den/issues/1">相対</a><a href="docs/spec/README.md">相対 2</a><a href="?q=1">問い</a><a href="https://example.com/a">外</a><a href="javascript:alert(1)">j</a><a href="mailto:a@example.com">m</a><a href="#x">印</a>'),
        enrich: out('<section class="js-render-needs-enrichment render-needs-enrichment position-relative" data-type="mermaid"><div class="js-render-enrichment-target" data-plain="graph TD\n  A --> B\n"><div class="render-plaintext-hidden"><pre lang="mermaid" aria-label="Raw mermaid code">graph TD\n  A --&gt; B\n</pre></div></div><span class="js-render-enrichment-loader d-flex" style="min-height:100px" role="presentation"><svg class="octospinner"></svg></span></section>'),
        plain: out('<section class="js-render-needs-enrichment" data-type="geojson"><div class="js-render-enrichment-target" data-plain="{&quot;type&quot;: 1}"></div><span class="js-render-enrichment-loader"></span></section>'),
        emoji: emoji.innerHTML,
        // 期限のある添付（private-user-images・user-attachments の画像と動画）だけを数える。絵文字や camo の画像、リンクの URL は数えない
        expiring: [
          m.expiringMedia(""),
          m.expiringMedia('<p><img class="emoji" alt=":shipit:" src="https://github.githubassets.com/images/icons/emoji/shipit.png"> <img src="https://camo.githubusercontent.com/ab/cd"></p>'),
          m.expiringMedia('<p><a href="https://github.com/user-attachments/files/1/a.zip">a.zip</a></p>'),
          m.expiringMedia('<p><img src="https://private-user-images.githubusercontent.com/1/2-a.png?jwt=x"></p>'),
          m.expiringMedia('<p><img src="https://github.com/user-attachments/assets/1"></p>'),
          m.expiringMedia('<video src="https://github.com/user-attachments/assets/2"></video>'),
        ],
        clicks,
        headingShown,
        errors,
      };
    }, source);
    if (got.empty.some((v) => v !== "")) wrong.push(`空の本文が空にならない: ${JSON.stringify(got.empty)}`);
    if (JSON.stringify(got.http) !== JSON.stringify([["https://example.com/a", "_blank", "noopener"], ["HTTP://example.com/b", "_blank", "noopener"]])) wrong.push(`http・https のリンクが新しいタブで開く形でない: ${JSON.stringify(got.http)}`);
    if (got.other.some(([href, target]) => href !== null || target !== null) || got.other.length !== 6) wrong.push(`javascript:・mailto:・相対のリンクの href を外していない: ${JSON.stringify(got.other)}`);
    if (JSON.stringify(got.hash) !== JSON.stringify([["#user-content-fn-1", "_blank", null]])) wrong.push(`# のリンクの href を残していない: ${JSON.stringify(got.hash)}`);
    if (got.badge !== '<p>CI: <span><img src="https://github.com/b.svg" alt="build"></span></p>') wrong.push(`バッジのリンクを外していない: ${got.badge}`);
    if (got.attached !== '<p><span><img src="https://github.com/x" alt="x"></span></p>') wrong.push(`添付の画像を開くリンクを外していない: ${got.attached}`);
    if (JSON.stringify(got.mixed) !== JSON.stringify([["https://github.com/example/den", "_blank", "noopener"]])) wrong.push(`字もある画像のリンクをリンクのまま残していない: ${JSON.stringify(got.mixed)}`);
    if (got.chrome !== '<div class="markdown-heading"><h2 id="user-content-題">題</h2></div><div class="highlight"><pre>a</pre></div>') wrong.push(`見出しのリンクの印・コピーのボタン・隠した要素を外していない（印の id を見出しへ移していない）: ${got.chrome}`);
    if (got.twoHeadings !== '<div><h2 id="user-content-一">一</h2><h2 id="user-content-二">二</h2></div>') wrong.push(`見出しの id を、印のすぐ前の見出しに移していない: ${got.twoHeadings}`);
    if (got.oldHeading !=='<h3 id="user-content-old">古い形</h3><h3 id="keep">x</h3>') wrong.push(`見出しの中の印の id を見出しへ移していない（見出しの id を上書きする）: ${got.oldHeading}`);
    if (!got.clicks.every((c) => c.moved && c.same) || got.errors.length) wrong.push(`# のリンクで本文の中の行き先を見せない（アドレスを変える、崩れた % で止まる）: ${JSON.stringify(got)}`);
    if (!got.headingShown) wrong.push("見出しへのリンク（#やること）で、user-content- の付いた見出しを見せない");
    const relWant = [
      ["https://github.com/cognitom/den/issues/1", "_blank", "noopener"],
      ["https://github.com/example/den/issues/docs/spec/README.md", "_blank", "noopener"],
      ["https://github.com/example/den/issues/53?q=1", "_blank", "noopener"],
      ["https://example.com/a", "_blank", "noopener"],
      [null, null, null],
      [null, null, null],
      ["#x", null, null],
    ];
    if (JSON.stringify(got.relative) !== JSON.stringify(relWant)) wrong.push(`相対のリンクを issue の URL を起点に解いて開く形でない（javascript:・mailto: を開く）: ${JSON.stringify(got.relative)}`);
    if (got.enrich !== '<pre lang="mermaid" aria-label="Raw mermaid code">graph TD\n  A --&gt; B\n</pre>') wrong.push(`図の埋め込みを、元のコードの pre だけにしていない: ${got.enrich}`);
    if (got.plain !== "<pre>{\"type\": 1}</pre>") wrong.push(`pre のない図の埋め込みを、data-plain の pre にしていない: ${got.plain}`);
    if (JSON.stringify(got.expiring) !== JSON.stringify([false, false, false, true, true, true])) wrong.push(`期限のある添付だけを数えていない: ${JSON.stringify(got.expiring)}`);
    if (got.emoji !=='<span class="mdalt">:shipit:</span><span class="mdalt">画像: 図</span>') wrong.push(`読み込めない絵文字の画像を、説明の字にしていない: ${got.emoji}`);
  } catch (error) {
    wrong.push(`例外: ${error.message.split("\n").slice(0, 6).join(" / ")}`);
  }
  report(name, wrong);
  await ctx.close();
})();

/* ---------- コンソールのホームで、届いた項目をなめらかに出す（#679） ----------
   列の一番上にいるときに届いて上に足した項目は、高さ 0 から広げつつ薄い色から出し（0.25 秒）、下の項目はその分なめらかに押し下がる。
   開いた直後の読み込みと、さかのぼって読み足した分は動かさない。下の方を読んでいる列は、読んでいる位置を保って動かさない。reduced motion でも動かさない。
   同じ送り主の項目が続けて届いても段の見出しを作り直さず、0.25 秒以内に続けて届いても、前からある行は見えていた位置から動かす（途中の値で跳ばない）。
   下の方の会話に返事がぶら下がって会話が一番上へ移ったら、移った行は一番上で広げ、元の場所はコピーを縮めて消す。
   列の動きは Element.animate を見張って残す（window.__made）。広げた行は __grown、縮めたコピーは __shrunk（列の data-hk と行の data-k）。
   __holdGrow の間は、動きを初めの形で止めておく（時を進めて測る）。 */
{
  const openHome = async (options = {}, given = null) => {
    // 確かめの途中で時計の 10 分刻みが替わると、届いた項目の下に点線が増えるので、替わる間際なら替わるまで待つ
    const left = 600_000 - (Date.now() % 600_000);
    if (!given && left < 30_000) await new Promise((ok) => setTimeout(ok, left + 100));
    const data = given ?? homeData(Date.now());
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 800 }, ...options });
    const p = await ctx.newPage();
    p.on("pageerror", (error) => errors.push(error.message));
    await p.addInitScript(() => {
      window.__grown = [];
      window.__shrunk = [];
      window.__made = [];
      const animate = Element.prototype.animate;
      Element.prototype.animate = function (...args) {
        const box = this.closest?.(".hscroll");
        const a = animate.apply(this, args);
        if (box) {
          const ks = Array.isArray(args[0]) ? args[0] : [];
          const o = [ks[0]?.opacity, ks[ks.length - 1]?.opacity];
          const what = `${box.dataset.hk}|${this.dataset.k ?? ""}`;
          if (o[0] === 0 && o[1] === 1) window.__grown.push(what);
          else if (o[0] === 1 && o[1] === 0) window.__shrunk.push(what);
          window.__made.push(a);
          if (window.__holdGrow) a.pause();
        }
        return a;
      };
    });
    await p.addInitScript(fakeTransport);
    await p.addInitScript(homeStub, data);
    await p.goto(`${SITE.origin}/`, { waitUntil: "load" });
    await p.waitForSelector("#tlStream > li", { timeout: 8000 }).catch(() => undefined);
    await p.waitForSelector('.hscroll[data-hk="example/den#618"] .hfeed > li', { timeout: 8000 }).catch(() => undefined);
    // 読み足し（初めの 1 回は失敗させ、間をおいて読み直す）が落ち着くまで
    await p.waitForTimeout(1500);
    return { ctx, p };
  };
  const ISSUE = '.hscroll[data-hk="example/den#618"]';
  /** 記録を 1 件届ける（タイムラインの一番上と、#618 の列の一番上）。seq を返す。 */
  const bump = (p, n) => p.evaluate((n) => {
    let seq = 0;
    window.__homeBump((d) => {
      seq = Math.max(...d.timeline.map((e) => e.seq)) + 1;
      const e = { seq, at: Date.now(), kind: "command", text: `届いた出来事 ${n}`, command: `echo ${n}`, tags: ["shell"], persona: "api", persona_name: "api" };
      d.timeline.unshift(e);
      d.issues[0].events.unshift(e);
    });
    return seq;
  }, n);
  const arrived = (p, seq, n) => Promise.all([
    p.waitForSelector(`#tlStream > li[data-k="e${seq}"]`, { state: "attached", timeout: 8000 }).then(() => true, () => false),
    p.waitForFunction(({ sel, n }) => document.querySelector(sel)?.querySelector(".hfeed > li:not(.gline)")?.textContent.includes(`届いた出来事 ${n}`), { sel: ISSUE, n }, { timeout: 8000 }).then(() => true, () => false),
  ]);
  /** 列（box）の見えている行にマーク（data-was。並びの番号）を付け、番号ごとの見た目の位置と高さ、鍵を返す。 */
  const mark = (p, box) => p.evaluate((box) => {
    const el = document.querySelector(box);
    if (!el) return null;
    for (const x of el.querySelectorAll("[data-was]")) x.removeAttribute("data-was");
    const bottom = el.getBoundingClientRect().bottom + 100;
    const out = {};
    [...el.querySelectorAll(":scope > .stream > li:not([data-ghost]), :scope > .hfeed > li:not([data-ghost])")].forEach((li, i) => {
      const r = li.getBoundingClientRect();
      if (r.top > bottom) return;
      li.setAttribute("data-was", String(i));
      out[i] = { top: r.top, h: r.height, k: li.dataset.k ?? null };
    });
    return out;
  }, box);
  /**
   * 列（box）の止めておいた動きのうち、since 番目より後にできたものの時を進めて測る。新しい行（fresh）の高さと濃さ、前からある行（マークのある行のうち広げないもの）の位置、
   * 縮めるコピーの位置と高さ、列のスクロールアンカーを、0・125 ms で測る。keepAt があればその時で止めたまま、なければ動きを終える。
   */
  const framesOf = (p, box, fresh, since, keepAt = null) => p.evaluate(({ box, fresh, since, keepAt }) => {
    const el = document.querySelector(box);
    const li = el?.querySelector(fresh);
    if (!li) return null;
    const anims = window.__made.slice(since).filter((a) => a.playState !== "idle" && el.contains(a.effect?.target));
    const opa = (a, i) => Number(a.effect.getKeyframes().at(i)?.opacity);
    const grown = new Set(anims.filter((a) => opa(a, 0) === 0 && opa(a, -1) === 1).map((a) => a.effect.target));
    const r1 = (v) => Math.round(v * 10) / 10;
    const look = () => ({
      h: r1(li.getBoundingClientRect().height),
      o: Math.round(Number(getComputedStyle(li).opacity) * 100) / 100,
      rows: [...el.querySelectorAll("[data-was]:not([data-ghost])")].filter((x) => !grown.has(x)).map((x) => [x.dataset.was, r1(x.getBoundingClientRect().top)]),
      ghosts: [...el.querySelectorAll("[data-ghost]")].map((g) => [r1(g.getBoundingClientRect().top), r1(g.getBoundingClientRect().height)]),
      anchor: el.style.overflowAnchor,
    });
    const seek = (t) => { for (const a of anims) a.currentTime = t; return look(); };
    const lead = anims.find((a) => grown.has(a.effect.target));
    const out = { ghostText: [...el.querySelectorAll("[data-ghost]")].map((g) => g.textContent).join(" "), anims: anims.length, duration: lead ? lead.effect.getTiming().duration : null, moved: [...grown].map((x) => x.dataset.was).filter(Boolean), start: seek(0), mid: seek(125), end: seek(250) };
    if (keepAt === null) for (const a of anims) a.finish();
    else seek(keepAt);
    return out;
  }, { box, fresh, since, keepAt });
  const made = (p) => p.evaluate(() => window.__made.length);
  const finishAll = (p) => p.evaluate(() => { for (const a of window.__made) if (a.playState !== "idle") a.finish(); });
  /**
   * 前からある行が、動き始めに見えていた位置（before）のままか。
   * taken（{ k, at }）があれば、鍵 k の段の見出しが、なくなった段の見出し（before の at 番目）の場所へ移ったのは、動いていないとみなす
   * （上下の段がまとまり、まとまった段が下の段の見出しの鍵 k を引き継いで、要素が上の段の見出しの場所へ移った）。
   */
  const checkStill = (wrong, what, f, before, taken = null) => {
    const left = new Set(f.start.rows.map(([i]) => i));
    const tookPlace = (i, top) => !!taken && before[i].k === taken.k && before[taken.at] && !left.has(taken.at) && Math.abs(top - before[taken.at].top) <= 1;
    const off = f.start.rows.filter(([i, top]) => before[i] && Math.abs(top - before[i].top) > 1 && !tookPlace(i, top)).map(([i, top]) => `${before[i].k ?? i}: ${r(before[i].top)} → ${top}`);
    if (off.length) wrong.push(`${what}: 動き始めに、前からある行が一度に動く: ${off.join(", ")}`);
  };
  const r = (v) => Math.round(v * 10) / 10;
  const checkGrow = (wrong, what, f, before) => {
    if (!f || !f.anims) return wrong.push(`${what}: 一番上にいるのに、届いた項目を広げない: ${JSON.stringify(f)}`);
    if (f.duration !== 250) wrong.push(`${what}: 広げる時間が 0.25 秒でない: ${f.duration}`);
    if (f.start.h > 0.5 || f.start.o > 0.05) wrong.push(`${what}: 高さ 0・薄い色から出さない: ${JSON.stringify([f.start.h, f.start.o])}`);
    if (!(f.mid.h > f.start.h && f.mid.h < f.end.h) || !(f.mid.o > 0 && f.mid.o < 1)) wrong.push(`${what}: 途中で高さと濃さが広がっていない: ${JSON.stringify([f.start.h, f.mid.h, f.end.h, f.mid.o])}`);
    checkStill(wrong, what, f, before);
    // 前からある行は、なめらかに押し下がる（issue の列の一番上の点線は、届いた項目の上に残るので、一番下の行で見る）
    const top = (s) => s.rows.find(([i]) => i === f.start.rows.at(-1)?.[0])?.[1];
    if (!(top(f.mid) > top(f.start) && top(f.end) > top(f.mid))) wrong.push(`${what}: 下の項目がなめらかに押し下がらない: ${JSON.stringify([top(f.start), top(f.mid), top(f.end)])}`);
    if (f.start.anchor !== "none") wrong.push(`${what}: 動かしている間に、列のスクロールアンカーを止めない: ${f.start.anchor}`);
  };
  const sameSet = (a, b) => JSON.stringify([...new Set(a)].sort()) === JSON.stringify([...new Set(b)].sort());

  {
    const wrong = [];
    const { ctx, p } = await openHome();
    const first = await p.evaluate(() => window.__grown.slice());
    if (first.length) wrong.push(`開いた直後の読み込み・読み足しで動かした: ${JSON.stringify(first)}`);
    await p.evaluate(() => { window.__holdGrow = true; });
    const tlWas = await mark(p, "#htl");
    const isWas = await mark(p, ISSUE);
    const seq = await bump(p, 1);
    const [tl, is] = await arrived(p, seq, 1);
    if (!tl || !is) wrong.push(`届いた出来事を出さない: タイムライン ${tl}、#618 の列 ${is}`);
    // タイムラインの動きは途中（125 ms）で止めたままにし、次の場面で続けて届ける
    checkGrow(wrong, "タイムライン", await framesOf(p, "#htl", `:scope > .stream > li[data-k="e${seq}"]`, 0, 125), tlWas);
    checkGrow(wrong, "#618 の列", await framesOf(p, ISSUE, ":scope > .hfeed > li:not(.gline)", 0), isWas);
    const grown = (await p.evaluate(() => window.__grown.slice())).filter((g) => g.startsWith("timeline|"));
    if (!sameSet(grown, [`timeline|s${seq}`, `timeline|e${seq}`])) wrong.push(`タイムラインで広げたのが、届いた段と出来事の行でない: ${JSON.stringify(grown)}`);
    report("ホーム: 列の一番上にいるとき、届いて上に足した項目を高さ 0 から広げつつ薄い色から出し（0.25 秒）、下の項目は見えていた位置からなめらかに押し下がる（動かす間はスクロールアンカーを止める）。開いた直後の読み込みと読み足しでは動かさない", wrong);

    // 同じ送り主の項目が、前の動きの途中（125 ms）で続けて届く。段の見出しは作り直さず、前からある行（前に届いた行も）は、見えていた位置から動かす
    const wrongA = [];
    const since = await made(p);
    const was2 = await mark(p, "#htl");
    const sepAt = Object.entries(was2).find(([, v]) => v.k === `s${seq}`)?.[0];
    if (sepAt === undefined) wrongA.push(`前に届いた段の見出し（s${seq}）がない: ${JSON.stringify(Object.values(was2).map((v) => v.k))}`);
    await p.evaluate(() => { window.__grown = []; });
    const seq2 = await bump(p, 2);
    const [tlA, isA] = await arrived(p, seq2, 2);
    if (!tlA || !isA) wrongA.push(`届いた出来事を出さない: タイムライン ${tlA}、#618 の列 ${isA}`);
    const f2 = await framesOf(p, "#htl", `:scope > .stream > li[data-k="e${seq2}"]`, since);
    if (!f2 || !f2.anims) wrongA.push(`続けて届いた項目を広げない: ${JSON.stringify(f2)}`);
    else checkStill(wrongA, "続けて届いたとき", f2, was2);
    await finishAll(p);
    const grownA = (await p.evaluate(() => window.__grown.slice())).filter((g) => g.startsWith("timeline|"));
    if (!sameSet(grownA, [`timeline|e${seq2}`])) wrongA.push(`同じ送り主が続いたのに、出来事の行のほかも広げた（段の見出しを作り直した？）: ${JSON.stringify(grownA)}`);
    if (sepAt !== undefined && !(await p.evaluate((i) => document.querySelector(`#tlStream > li[data-was="${i}"]`)?.classList.contains("sep") ?? false, sepAt))) wrongA.push("同じ送り主が続いたのに、段の見出しの行を作り直した");
    report("ホーム: 同じ送り主の項目が続けて届いても段の見出しを作り直さず、前の動きの途中で届いても前からある行は見えていた位置から動かす", wrongA);

    // 下の方の会話に返事がぶら下がり、会話が一番上へ移る。移った行は一番上で広げ、元の場所はコピーを縮めて消す
    const wrongE = [];
    await p.waitForTimeout(300);
    const sinceE = await made(p);
    const wasE = await mark(p, "#htl");
    const root = Object.values(wasE).find((v) => v.k?.startsWith("t"))?.k.slice(1);
    if (!root) wrongE.push(`返事をぶら下げた会話が見えていない: ${JSON.stringify(Object.values(wasE).map((v) => v.k))}`);
    await p.evaluate(() => {
      window.__grown = [];
      window.__shrunk = [];
      window.__homeBump((d) => {
        const seq = Math.max(...d.timeline.map((e) => e.seq)) + 1;
        d.timeline.unshift({ seq, at: Date.now(), kind: "talk", text: "💻 den にメッセージ", tags: ["talk"], direction: "sent", persona: "polar", persona_name: "polar", peer: "den", peer_name: "den", msg_hash: `h${seq}`, body: "PR を出しました。", digest: "PR を出しました。", act: "reply" });
      });
    });
    const moved = await p.waitForFunction((root) => {
      const items = [...document.querySelectorAll("#tlStream > li:not([data-ghost])")];
      const at = items.findIndex((li) => li.dataset.k === `m${root}`);
      return at >= 0 && at <= 1 && items[at + 1]?.textContent.includes("PR を出しました。");
    }, root, { timeout: 8000 }).then(() => true, () => false);
    if (!moved) wrongE.push("返事が届いても、会話が一番上へ移らない");
    const f3 = await framesOf(p, "#htl", `:scope > .stream > li[data-k="m${root}"]`, sinceE);
    if (!f3 || !f3.anims) wrongE.push(`一番上へ移った会話を広げない: ${JSON.stringify(f3)}`);
    else {
      const movedRows = f3.moved.map((i) => wasE[i]).filter(Boolean);
      if (!movedRows.some((v) => v.k === `m${root}`) || !movedRows.some((v) => v.k === `t${root}`)) wrongE.push(`移った会話の吹き出しとぶら下げた返事を広げない: ${JSON.stringify(movedRows.map((v) => v.k))}`);
      if (f3.start.h > 0.5) wrongE.push(`移った会話を高さ 0 から出さない: ${f3.start.h}`);
      const left = movedRows.filter((v) => !f3.start.ghosts.some(([top, h]) => Math.abs(top - v.top) <= 1 && Math.abs(h - v.h) <= 1));
      if (left.length) wrongE.push(`移った行の元の場所に、縮める写しを置かない: ${JSON.stringify(left.map((v) => [v.k, r(v.top), r(v.h)]))} / 写し ${JSON.stringify(f3.start.ghosts)}`);
      if (f3.end.ghosts.some(([, h]) => h > 0.5)) wrongE.push(`写しが縮みきらない: ${JSON.stringify(f3.end.ghosts)}`);
      if (f3.ghostText.includes("PR を出しました。")) wrongE.push("移った行の写しが描き直した後の中身（届いた返事入り）で、返事が 2 つ見える");
      checkStill(wrongE, "会話が移ったとき", f3, wasE);
    }
    await p.waitForTimeout(100);
    if (await p.evaluate(() => document.querySelectorAll("[data-ghost]").length)) wrongE.push("縮め終えた写しを消さない");
    // コピーを消した後も、前からある行は動き終えた位置のまま（コピーが隣の行の選び方を崩していない）
    if (f3?.end) {
      const after = await p.evaluate(() => Object.fromEntries([...document.querySelectorAll("#htl [data-was]:not([data-ghost])")].map((x) => [x.dataset.was, Math.round(x.getBoundingClientRect().top * 10) / 10])));
      const jumped = f3.end.rows.filter(([i, top]) => after[i] !== undefined && Math.abs(after[i] - top) > 0.5).map(([i, top]) => `${wasE[i]?.k ?? i}: ${top} → ${after[i]}`);
      if (jumped.length) wrongE.push(`写しを消した瞬間に、前からある行が跳ぶ: ${jumped.join(", ")}`);
    }
    report("ホーム: 下の方の会話に返事がぶら下がって一番上へ移ったら、移った行は一番上で高さ 0 から広げ、元の場所は描く前の写しを縮めて消し（消しても跳ばない）、ほかの行は見えていた位置から動かす", wrongE);

    // 動いている途中で下へ読み進めたら、その列の動きを終え、スクロールアンカーを戻す
    const wrongG = [];
    await finishAll(p);
    const sinceG = await made(p);
    const seqG = await bump(p, 3);
    const [tlG] = await arrived(p, seqG, 3);
    if (!tlG) wrongG.push("届いた出来事を出さない");
    const held = await p.evaluate((since) => {
      const el = document.getElementById("htl");
      const running = () => window.__made.slice(since).filter((a) => el.contains(a.effect?.target) && (a.playState === "paused" || a.playState === "running")).length;
      return { running: running(), anchor: el.style.overflowAnchor };
    }, sinceG);
    if (!held.running || held.anchor !== "none") wrongG.push(`一番上で届いた項目を動かしていない: ${JSON.stringify(held)}`);
    await p.evaluate(() => { document.getElementById("htl").scrollTop = 200; });
    await p.waitForTimeout(150);
    const left = await p.evaluate((since) => {
      const el = document.getElementById("htl");
      return { running: window.__made.slice(since).filter((a) => el.contains(a.effect?.target) && (a.playState === "paused" || a.playState === "running")).length, anchor: el.style.overflowAnchor, ghosts: el.querySelectorAll("[data-ghost]").length };
    }, sinceG);
    if (left.running || left.anchor !== "" || left.ghosts) wrongG.push(`一番上を離れても、動きを終えずスクロールアンカーを戻さない: ${JSON.stringify(left)}`);
    report("ホーム: 動いている途中で下へ読み進めたら、その列の動きを終え、スクロールアンカーを戻す", wrongG);

    // 下の方を読んでいるタイムラインは、読んでいる位置を保って動かさない（一番上にいる #618 の列は広げる）
    const wrong2 = [];
    await finishAll(p);
    await p.evaluate(() => { window.__holdGrow = false; window.__grown = []; });
    const read = await p.evaluate(() => {
      const el = document.getElementById("htl");
      if (el.scrollHeight - el.clientHeight < 200) return null;
      el.scrollTop = 200;
      const box = el.getBoundingClientRect().top;
      const li = [...el.querySelectorAll(":scope > .stream > li")].find((x) => x.getBoundingClientRect().top >= box);
      li.setAttribute("data-read", "");
      return { top: Math.round(li.getBoundingClientRect().top) };
    });
    if (!read) wrong2.push("タイムラインが短くてスクロールできない");
    await p.waitForTimeout(200);
    const seq3 = await bump(p, 4);
    const [tl2, is2] = await arrived(p, seq3, 4);
    if (!tl2 || !is2) wrong2.push(`届いた出来事を出さない: タイムライン ${tl2}、#618 の列 ${is2}`);
    await p.waitForTimeout(100);
    const after = await p.evaluate(() => ({ top: Math.round(document.querySelector("#htl [data-read]")?.getBoundingClientRect().top ?? -1), scrollTop: document.getElementById("htl").scrollTop }));
    const grown2 = await p.evaluate(() => window.__grown.slice());
    if (grown2.some((g) => g.startsWith("timeline|"))) wrong2.push(`下の方を読んでいるタイムラインで、届いた項目を広げた: ${JSON.stringify(grown2)}`);
    if (read && Math.abs(after.top - read.top) > 1) wrong2.push(`下の方を読んでいるタイムラインの位置が動いた: ${read.top} → ${after.top}`);
    if (!grown2.includes(`example/den#618|`)) wrong2.push(`一番上にいる #618 の列では広げない: ${JSON.stringify(grown2)}`);
    report("ホーム: 下の方を読んでいる列は、届いた項目を足しても読んでいる位置を保ち、動かさない（一番上にいるほかの列は広げる）", wrong2);
    await ctx.close();
  }
  {
    // 見回りの記録（「PR #79 が閉じられた」）が先に届き、後から人格の操作（「PR #79 を閉じた」）が届いて組になる（#1010）。
    // タイムラインと #618 の列には人格の操作の 1 行だけを出し、消える見回りの行は元の場所でコピーを縮めて消して、ほかの行を跳ばさない
    const wrong = [];
    const { ctx, p } = await openHome();
    const url = "https://github.com/example/den/pull/79";
    /** 記録を 1 件届ける（タイムラインの一番上と、#618 の列の一番上）。seq を返す。 */
    const put = (fields) => p.evaluate((fields) => {
      let seq = 0;
      window.__homeBump((d) => {
        seq = Math.max(...d.timeline.map((e) => e.seq)) + 1;
        const e = { seq, at: Date.now(), tags: ["github"], persona: "polar", persona_name: "polar", ...fields };
        d.timeline.unshift(e);
        d.issues[0].events.unshift(e);
      });
      return seq;
    }, fields);
    const issueRows = () => p.evaluate((box) => [...document.querySelectorAll(`${box} > .hfeed > li:not([data-ghost])`)].map((li) => li.textContent).filter((t) => t.includes("PR #79")), ISSUE);
    // 見回りの記録は実物と同じく、人格を持たないリポジトリの記録（リポジトリの段に出る）
    const seen = await put({ kind: "pr", text: "PR #79 が閉じられた", url, scope: "repo", repo: "den", persona: null, persona_name: null });
    const shown = await p.waitForSelector(`#tlStream > li[data-k="e${seen}"]`, { timeout: 8000 }).then(() => true, () => false);
    if (!shown) wrong.push("人格の操作が届く前に、見回りの記録を出さない");
    await p.waitForFunction((box) => document.querySelector(box)?.textContent.includes("PR #79 が閉じられた"), ISSUE, { timeout: 8000 }).catch(() => undefined);
    await finishAll(p);
    await p.waitForTimeout(300);
    await p.evaluate(() => { window.__holdGrow = true; window.__shrunk = []; });
    const since = await made(p);
    const was = await mark(p, "#htl");
    const seenRow = Object.values(was).find((v) => v.k === `e${seen}`);
    const seenSep = Object.values(was).find((v) => v.k === `s${seen}`);
    if (!seenRow || !seenSep) wrong.push(`見回りの行とリポジトリの段の見出しが見えていない: ${JSON.stringify(Object.values(was).map((v) => v.k))}`);
    const own = await put({ kind: "github", text: "PR #79 を閉じた", url });
    const paired = await p.waitForFunction(({ seen, own }) => !!document.querySelector(`#tlStream > li[data-k="e${own}"]`) && !document.querySelector(`#tlStream > li[data-k="e${seen}"]:not([data-ghost])`), { seen, own }, { timeout: 8000 }).then(() => true, () => false);
    if (!paired) wrong.push("人格の操作が届いても、タイムラインで見回りの行を除かない");
    const f = await framesOf(p, "#htl", `:scope > .stream > li[data-k="e${own}"]`, since);
    if (!f || !f.anims) wrong.push(`人格の操作の行を広げない: ${JSON.stringify(f)}`);
    else {
      for (const [what, row] of [["見回りの行", seenRow], ["消える段の見出し", seenSep]]) {
        if (row && !f.start.ghosts.some(([top, h]) => Math.abs(top - row.top) <= 1 && Math.abs(h - row.h) <= 1)) wrong.push(`${what}の元の場所に、縮める写しを置かない: ${JSON.stringify([r(row.top), r(row.h)])} / 写し ${JSON.stringify(f.start.ghosts)}`);
      }
      if (!f.ghostText.includes("PR #79 が閉じられた")) wrong.push(`縮める写しが見回りの行でない: ${f.ghostText}`);
      if (f.end.ghosts.some(([, h]) => h > 0.5)) wrong.push(`写しが縮みきらない: ${JSON.stringify(f.end.ghosts)}`);
      checkStill(wrong, "見回りの行が消えたとき", f, was);
    }
    await finishAll(p);
    await p.waitForTimeout(100);
    if (await p.evaluate(() => document.querySelectorAll("[data-ghost]").length)) wrong.push("縮め終えた写しを消さない");
    const tlRows = await p.evaluate(() => [...document.querySelectorAll("#tlStream > li:not([data-ghost])")].map((li) => li.textContent).filter((t) => t.includes("PR #79")));
    if (tlRows.length !== 1 || !tlRows[0].includes("PR #79 を閉じた")) wrong.push(`タイムラインに人格の操作の 1 行だけを出さない: ${JSON.stringify(tlRows)}`);
    const isRows = await p.waitForFunction((box) => {
      const rows = [...document.querySelectorAll(`${box} > .hfeed > li:not([data-ghost])`)].map((li) => li.textContent).filter((t) => t.includes("PR #79"));
      return rows.length === 1 && rows[0].includes("PR #79 を閉じた");
    }, ISSUE, { timeout: 8000 }).then(() => true, () => false);
    if (!isRows) wrong.push(`#618 の列に人格の操作の 1 行だけを出さない: ${JSON.stringify(await issueRows())}`);
    report("ホーム: 見回りの記録が先に届いた後で人格の操作が届いて組になったら、タイムラインと issue の列には人格の操作の 1 行だけを出し、見回りの行とリポジトリの段の見出しは元の場所で写しを縮めて消し、ほかの行は見えていた位置から動かす", wrong);
    await ctx.close();
  }
  {
    // 下の方を読んでいるときに、読み足した古い分に人格の操作（「PR #79 を閉じた」）があり、見えていた見回りの記録（「PR #79 が閉じられた」。リポジトリの記録）と組になる（#1010）。
    // 抜けた見回りの行と段の見出しは元の場所で写しを縮めて消し、下の行はなめらかに上げて、読んでいる辺りを跳ばさない
    const wrong = [];
    const now = Date.now();
    const data = homeData(now);
    const url = "https://github.com/example/den/pull/79";
    const base = data.timeline.length;
    let seq = Math.min(...data.timeline.map((e) => e.seq), ...data.issues.flatMap((i) => i.events.map((e) => e.seq)));
    // 見回りの記録は、時計の 10 分刻みの始まりから 1.5 分の所に置く。上下の人格の記録との間に点線が入らないので、見回りの行が抜けると上下の段が 1 つにまとまり、
    // まとまった段は下の段の見出しの鍵を引き継ぐ（時刻で点線の場所が替わり、確かめる形が替わらないようにする）
    const slot = new Date(Math.min(...data.timeline.map((e) => e.at)) - 30 * 60_000);
    slot.setMinutes(slot.getMinutes() - (slot.getMinutes() % 10), 0, 0);
    const T = slot.getTime() - 10 * 60_000 + 1.5 * 60_000;
    const row = (min, fields = {}) => ({ seq: --seq, at: T - min * 60_000, kind: "command", text: `古い記録 ${seq}`, command: "ls", tags: ["shell"], persona: "polar", persona_name: "polar", repo: "den", issues: [], ...fields });
    // 4 件ずつ読むので、人格の操作が見回りの記録の 4 件後（次のページの頭）に来るよう、見回りの前に足す
    const padN = 12 + ((4 - (base % 4)) % 4);
    const fix = Array.from({ length: padN }, (_, i) => row(-(padN - i) * 0.1));
    const seenE = row(0, { kind: "pr", text: "PR #79 が閉じられた", url, tags: ["github"], scope: "repo", persona: null, persona_name: null });
    const below = [row(0.5), row(1), row(1.5)];
    const ownE = row(2, { kind: "github", text: "PR #79 を閉じた", url, tags: ["github"] });
    const older = Array.from({ length: 8 }, (_, i) => row(3 + i));
    data.timeline = [...data.timeline, ...fix, seenE, ...below, ownE, ...older];
    const { ctx, p } = await openHome({}, data);
    const count = () => p.evaluate(() => document.querySelectorAll("#tlStream > li:not([data-ghost])").length);
    const has = (s) => p.evaluate((s) => !!document.querySelector(`#tlStream > li[data-k="e${s}"]:not([data-ghost])`), s);
    for (let i = 0; i < 20 && !(await has(seenE.seq)); i++) {
      const n = await count();
      await p.evaluate(() => { const el = document.getElementById("htl"); el.scrollTop = el.scrollHeight; });
      await p.waitForFunction((n) => document.querySelectorAll("#tlStream > li:not([data-ghost])").length !== n, n, { timeout: 3000 }).catch(() => undefined);
      await p.waitForTimeout(100);
    }
    if (!(await has(seenE.seq))) wrong.push("読み足しても見回りの記録が出ない");
    if (await has(ownE.seq)) wrong.push("人格の操作を、見回りの記録と同じ読み足しで読んでしまった（場面を作れない）");
    // 次の読み足しを止めておき、一番下へ読み進める
    await p.evaluate(() => { window.__olderGate = new Promise((ok) => { window.__releaseOlder = ok; }); });
    await p.evaluate(() => { const el = document.getElementById("htl"); el.scrollTop = el.scrollHeight; });
    const asked = await p.waitForFunction((before) => window.__calls.some((c) => c.tool === "list_timeline" && c.input?.before === before), below[2].seq, { timeout: 5000 }).then(() => true, () => false);
    if (!asked) wrong.push("一番下へ読み進めても、続きを読まない");
    // 一番下の端からは少し上を読んでいる形にする（確かめでは 4 件ずつ読むので、端にいると抜けた分のほうが高く、スクロールの位置が端に詰められる）
    await p.evaluate(() => { const el = document.getElementById("htl"); el.scrollTop = el.scrollHeight - el.clientHeight - 80; });
    await p.waitForTimeout(300);
    const view = await p.evaluate((seq) => {
      const el = document.getElementById("htl");
      const li = document.querySelector(`#tlStream > li[data-k="e${seq}"]`);
      const b = el.getBoundingClientRect(), r = li?.getBoundingClientRect();
      return { scrolled: el.scrollTop > 0.5, inView: !!r && r.top >= b.top && r.bottom <= b.bottom };
    }, seenE.seq);
    if (!view.scrolled || !view.inView) wrong.push(`下の方を読んでいて、見回りの行が見えている形にならない: ${JSON.stringify(view)}`);
    await p.evaluate(() => { window.__holdGrow = true; });
    const since = await made(p);
    const was = await mark(p, "#htl");
    const seenRow = Object.values(was).find((v) => v.k === `e${seenE.seq}`);
    const seenSep = Object.values(was).find((v) => v.k === `s${seenE.seq}`);
    const next = Object.entries(was).find(([, v]) => v.k === `e${below[0].seq}`)?.[0];
    const top0 = await p.evaluate(() => document.getElementById("htl").scrollTop);
    await p.evaluate(() => { window.__olderGate = null; window.__releaseOlder(); });
    const paired = await p.waitForFunction(({ seen, own }) => !!document.querySelector(`#tlStream > li[data-k="e${own}"]`) && !document.querySelector(`#tlStream > li[data-k="e${seen}"]:not([data-ghost])`), { seen: seenE.seq, own: ownE.seq }, { timeout: 8000 }).then(() => true, () => false);
    if (!paired) wrong.push("読み足した人格の操作と組になっても、見回りの行を除かない");
    const f = await framesOf(p, "#htl", `:scope > .stream > li[data-k="e${ownE.seq}"]`, since);
    if (!f || !f.anims) wrong.push(`読み足しで抜けた行を縮めて消さない: ${JSON.stringify(f)}`);
    else {
      for (const [what, v] of [["見回りの行", seenRow], ["消える段の見出し", seenSep]]) {
        if (!v) wrong.push(`${what}が見えていない`);
        else if (!f.start.ghosts.some(([top, h]) => Math.abs(top - v.top) <= 1 && Math.abs(h - v.h) <= 1)) wrong.push(`${what}の元の場所に、縮める写しを置かない: ${JSON.stringify([r(v.top), r(v.h)])} / 写し ${JSON.stringify(f.start.ghosts)}`);
      }
      if (f.end.ghosts.some(([, h]) => h > 0.5)) wrong.push(`写しが縮みきらない: ${JSON.stringify(f.end.ghosts)}`);
      // 見回りの行の上下の段がまとまり、下の段の見出しの鍵を引き継いだ見出しが、まとまった段の真上の（消えた）上の段の見出しの場所へ移る（見た目は動かない）
      const order = Object.entries(was).sort(([a], [b]) => a - b);
      // 見回りの段の見出しが見えていなければ（上で知らせた）、移った見出しを認めない
      const sepAt = order.findIndex(([, v]) => v.k === `s${seenE.seq}`);
      const upper = sepAt >= 0 ? order.slice(0, sepAt).findLast(([, v]) => /^s\d/.test(v.k ?? "")) : null;
      const lower = sepAt >= 0 ? order.slice(sepAt + 2).find(([, v]) => /^s\d/.test(v.k ?? "")) : null;
      if (sepAt >= 0 && (!upper || !lower)) wrong.push(`見回りの行の上下の段の見出しが見えていない: ${JSON.stringify(order.map(([, v]) => v.k))}`);
      checkStill(wrong, "読み足しで行が抜けたとき", f, was, upper && lower ? { k: lower[1].k, at: upper[0] } : null);
      // 抜けた行の下の行は、なめらかに上がる
      const at = (s) => s.rows.find(([i]) => i === next)?.[1];
      if (!(at(f.mid) < at(f.start) && at(f.end) < at(f.mid))) wrong.push(`抜けた行の下の行がなめらかに上がらない: ${JSON.stringify([at(f.start), at(f.mid), at(f.end)])}`);
    }
    await finishAll(p);
    await p.waitForTimeout(100);
    if (await p.evaluate(() => document.querySelectorAll("[data-ghost]").length)) wrong.push("縮め終えた写しを消さない");
    const top1 = await p.evaluate(() => document.getElementById("htl").scrollTop);
    if (Math.abs(top1 - top0) > 1) wrong.push(`読んでいる位置が動いた: ${top0} → ${top1}`);
    const rows79 = await p.evaluate(() => [...document.querySelectorAll("#tlStream > li:not([data-ghost])")].map((li) => li.textContent).filter((t) => t.includes("PR #79")));
    if (rows79.length !== 1 || !rows79[0].includes("PR #79 を閉じた")) wrong.push(`タイムラインに人格の操作の 1 行だけを出さない: ${JSON.stringify(rows79)}`);
    report("ホーム: 下の方を読んでいるときに読み足した人格の操作が見えていた見回りの記録と組になったら、見回りの行と段の見出しは元の場所で写しを縮めて消し、下の行はなめらかに上げて、読んでいる位置を動かさない", wrong);
    await ctx.close();
  }
  {
    const wrong = [];
    const { ctx, p } = await openHome({ reducedMotion: "reduce" });
    await p.evaluate(() => { window.__grown = []; });
    const seq = await bump(p, 1);
    const [tl, is] = await arrived(p, seq, 1);
    if (!tl || !is) wrong.push(`届いた出来事を出さない: タイムライン ${tl}、#618 の列 ${is}`);
    await p.waitForTimeout(100);
    const grown = await p.evaluate(() => window.__grown.slice());
    if (grown.length) wrong.push(`reduced motion でも広げた: ${JSON.stringify(grown)}`);
    report("ホーム: reduced motion では、一番上にいても届いた項目を広げない", wrong);
    await ctx.close();
  }
  {
    // ホームで開いた記録の詳細（#1190）。届いた記録は、その人格のものだけを den から読んで足す
    const wrong = [];
    const { ctx, p } = await openHome({}, { ...homeData(Date.now()), pages: true });
    const reads = () => p.evaluate(() => window.__calls.filter((c) => c.tool === "get_persona").length);
    const has = (seq) => p.evaluate((seq) => !!document.querySelector(`#record .zi[data-seq="${seq}"]`), seq);
    for (const [id, want] of [["api", true], ["polar", false]]) {
      await p.locator(`#tlStream .evopen[data-tl-open="${id}"]`).first().evaluate((el) => el.click());
      await p.waitForSelector("#record .zi.sel", { timeout: 5000 }).catch(() => wrong.push(`${id} の詳細が開かない`));
      await p.waitForTimeout(400);
      const sel = await p.evaluate(() => document.querySelector("#record .zi.sel")?.dataset.seq);
      const was = await reads();
      const seq = await bump(p, 1);
      await p.waitForSelector(`#tlStream > li[data-k="e${seq}"]`, { state: "attached", timeout: 8000 }).catch(() => wrong.push("届いた記録をタイムラインに出さない"));
      await p.waitForTimeout(800);
      if ((await has(seq)) !== want) wrong.push(`${id} の詳細に、届いた api の記録を${want ? "足さない" : "足した"}`);
      const more = (await reads()) - was;
      if (want ? more < 1 || more > 2 : more) wrong.push(`${id} の詳細で、届いた後に読む回数が違う: ${more}`);
      if ((await p.evaluate(() => document.querySelector("#record .zi.sel")?.dataset.seq)) !== sel) wrong.push(`${id} の詳細で、選んだ記録が変わった`);
    }
    report("ホーム: 開いている記録の詳細に、その人格の届いた記録を足す", wrong);
    await ctx.close();
  }
  {
    // 開いた後の書き換え（サブエージェントの要約、タイトル、届き方）は、読み直したタイムラインから当てる
    const wrong = [];
    const data = { ...homeData(Date.now()), pages: true };
    const top = Math.max(...data.timeline.map((e) => e.seq)), at = Date.now();
    const [sent, pr, sub] = [top + 1, top + 2, top + 3];
    data.timeline.unshift(
      { seq: sub, at, scope: "persona", kind: "tool", text: "サブエージェントが返した", tags: ["claude"], agent: "a1190", agent_name: "code-review", body: "見終えました。", persona: "api", persona_name: "api" },
      { seq: pr, at, scope: "persona", kind: "github", text: "PR #92 を作成", tags: ["github"], url: "https://github.com/example/api/pull/92", persona: "api", persona_name: "api" },
      { seq: sent, at, scope: "den", kind: "talk", text: "メッセージ", tags: ["talk"], persona: "api", persona_name: "api", from_persona: "api", to_persona: "den", status: "sent", body: "届いていますか。", digest: "届いていますか。" },
    );
    const { ctx, p } = await openHome({}, data);
    await p.locator(`#tlStream [data-tl-seq="${sub}"]`).first().evaluate((el) => el.click());
    const look = () => p.evaluate((seqs) => seqs.map((seq) => { const li = document.querySelector(`#record .zi[data-seq="${seq}"]`); return li && { text: li.textContent.replace(/\s+/g, " "), dots: !!li.querySelector(".dots"), miss: li.querySelector(".zmiss")?.textContent ?? null, reply: !!li.querySelector(".zrep") }; }), [sub, pr, sent]);
    await p.waitForSelector(`#record .zi.sel[data-seq="${sub}"]`, { timeout: 5000 }).catch(() => wrong.push("詳細が開かない"));
    await p.waitForTimeout(400);
    const was = await look();
    if (!was[0]?.dots || !was[1] || was[2]?.miss !== null || !was[2].reply) wrong.push(`書き換える前の詳細が違う: ${JSON.stringify(was)}`);
    await p.evaluate(([sub, pr, sent]) => window.__homeBump((d) => {
      const of = (seq) => d.timeline.find((e) => e.seq === seq);
      of(sub).summary = "指摘は 2 件。";
      of(pr).title = "祝日の表を足す";
      of(sent).status = "undelivered";
    }), [sub, pr, sent]);
    await p.waitForFunction((seq) => document.querySelector(`#record .zi[data-seq="${seq}"]`)?.textContent.includes("指摘は 2 件。"), sub, { timeout: 8000 }).catch(() => wrong.push("要約を詳細に当てない"));
    const now = await look();
    if (now[0]?.dots || !now[1]?.text.includes("祝日の表を足す") || now[2]?.miss !== "届かず" || !now[2].reply) wrong.push(`書き換えを詳細に当てない: ${JSON.stringify(now)}`);
    report("ホーム: 開いている記録の詳細に、開いた後に書き換わった要約・タイトル・届き方を当てる", wrong);
    await ctx.close();
  }
  {
    // 一覧を一度も読めないままつなげなくても、アドレスの記録を捨てず、つながったら開く
    const wrong = [];
    const data = { ...homeData(Date.now()), pages: true };
    const e = data.timeline.find((x) => x.persona === "api" && x.kind !== "talk");
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 800 } });
    const p = await ctx.newPage();
    p.on("pageerror", (error) => errors.push(error.message));
    await p.addInitScript(fakeTransport);
    await p.addInitScript(() => {
      window.__cut = true;
      const install = window.__installDen;
      window.__installDen = (den) => install({ ...den, open: () => (window.__cut ? { status: 400, body: { error: "invalid", message: "つなげません（試し）" } } : null) });
    });
    await p.addInitScript(homeStub, data);
    const url = `/?at=${e.seq}&of=api`;
    await p.goto(`${SITE.origin}${url}`, { waitUntil: "load" });
    await p.waitForSelector("#view [data-retry]", { timeout: 8000 }).catch(() => wrong.push("つなげないときの「もう一度試す」を出さない"));
    await p.waitForTimeout(200);
    const path = () => p.evaluate(() => location.pathname + location.search);
    if ((await path()) !== url) wrong.push(`つなげない間に、アドレスの記録を捨てた: ${await path()}`);
    await p.evaluate(() => { window.__cut = false; });
    await p.click("#view [data-retry]", { timeout: 5000 }).catch(() => wrong.push("「もう一度試す」を押せない"));
    await p.waitForSelector(`#record .zi.sel[data-seq="${e.seq}"]`, { timeout: 8000 }).catch(() => wrong.push("つながり直しても、アドレスの記録の詳細を開かない"));
    if ((await path()) !== url) wrong.push(`つながり直した後のアドレスが違う: ${await path()}`);
    report("ホーム: 一覧を読めないまま接続に失敗しても、つながり直したらアドレスの記録の詳細を開く", wrong);
    await ctx.close();
  }
}

/* ---------- 1 列のホームの横の移動（#1255） ----------
   タイムラインと issue の列を横に並べ、横にスクロールして替える。指について動き、離すと隣の列に止まり、止まった列を選んで下のスイッチを合わせる。
   スイッチを押すと、その列へ横に動く。縦に動かしても列は替わらない。 */
{
  const wrong = [];
  const ctx = await browser.newContext({ viewport: { width: 444, height: 970 }, screen: { width: 444, height: 970 }, hasTouch: true, isMobile: true });
  const p = await ctx.newPage();
  p.on("pageerror", (error) => errors.push(error.message));
  await p.addInitScript(fakeTransport);
  await p.addInitScript(homeStub, homeData(Date.now()));
  const expect = (what, got, want) => { if (JSON.stringify(got) !== JSON.stringify(want)) wrong.push(`${what}: ${JSON.stringify(got)}（${JSON.stringify(want)} のはず）`); };
  /** 並びが動き終えて列に止まり、止まった列を選び終えるまで待つ。 */
  const settle = async () => {
    await p.waitForTimeout(150);
    await p.waitForFunction(() => { const b = document.getElementById("hone"), w = b && b.clientWidth + (parseFloat(getComputedStyle(b).columnGap) || 0); return !b || Math.abs(b.scrollLeft - Math.round(b.scrollLeft / w) * w) < 1; });
    await p.waitForTimeout(300);
  };
  /** 見えている列（並びの左端に置いた列）、下のスイッチで選んでいる列、選んだ列のバーの字。 */
  const where = () => p.evaluate(() => {
    const b = document.getElementById("hone"), left = b?.getBoundingClientRect().left;
    const el = [...(b?.children ?? [])].find((c) => c.dataset.homePane && Math.abs(c.getBoundingClientRect().left - left) < 1);
    return [el?.dataset.homePane ?? null, document.querySelector("#hswitch [aria-selected=true]")?.dataset.homeTab ?? null, document.getElementById("hband")?.closest("[data-home-pane]")?.dataset.homePane ?? null];
  });
  const at = (key) => [key, key, key];
  try {
    await p.goto(`${SITE.origin}/`, { waitUntil: "load" });
    await p.waitForSelector('#hswitch [data-home-tab="example/api#88"]', { timeout: 8000 });
    await p.waitForSelector("#tlStream > li", { timeout: 8000 });
    await settle();
    expect("初め", await where(), at("timeline"));
    const cdp = await ctx.newCDPSession(p);
    /** 横に dx（縦に dy）払う。離す前の並びのスクロールの位置を返す。 */
    const swipe = async (dx, { y = 500, dy = 0 } = {}) => {
      const x = 222 - dx / 2;
      await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] });
      for (let i = 1; i <= 8; i++) {
        await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: x + (dx * i) / 8, y: y + (dy * i) / 8 }] });
        await p.waitForTimeout(16);
      }
      const held = await p.$eval("#hone", (el) => el.scrollLeft);
      await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
      await p.waitForTimeout(600);
      await settle();
      return held;
    };
    const held = await swipe(-200);
    expect("指について動く", held > 50, true);
    expect("左へ払った", await where(), at("example/den#618"));
    await swipe(-200);
    expect("もう一度左へ払った", await where(), at("example/den#621"));
    await swipe(0, { dy: -300 });
    expect("縦に動かした", await where(), at("example/den#621"));
    await swipe(-200);
    expect("最後の列へ払った", await where(), at("example/api#88"));
    await swipe(-200);
    expect("最後の列の先へは動かない", await where(), at("example/api#88"));
    await swipe(200);
    expect("右へ払った", await where(), at("example/den#621"));
    // 下のスイッチを押すと、その列へ横に動く
    await p.click('#hswitch [data-home-tab="timeline"]');
    await settle();
    expect("スイッチでタイムライン", await where(), at("timeline"));
    await p.click('#hswitch [data-home-tab="example/api#88"]');
    await settle();
    expect("スイッチで api #88", await where(), at("example/api#88"));
    await swipe(200);
    expect("スイッチの後に右へ払った", await where(), at("example/den#621"));
    // 見ている issue が対応中から外れて並びからなくなったら、滑らずにタイムラインに合わせる（何列も滑って戻らない）
    await p.evaluate(() => window.__homeBump((d) => { d.issues = d.issues.filter((i) => i.issue !== 621); }));
    await p.waitForFunction(() => !document.querySelector('#hswitch [data-home-tab="example/den#621"]'), null, { timeout: 8000 });
    expect("見ている issue が外れた直後", await p.$eval("#hone", (el) => el.scrollLeft), 0);
    await settle();
    expect("見ている issue が外れた", await where(), at("timeline"));
  } catch (error) {
    wrong.push(`途中で止まった: ${error.message.split("\n")[0]}`);
  }
  report("1 列のホーム: タイムラインと issue の列を横に並べ、横に払うと隣の列に止まって選んだ列と下のスイッチが合い、スイッチを押すとその列へ動く。見ている issue が外れたら、滑らずにタイムラインに合わせる", wrong);
  await ctx.close();
}

await SITE.close();
await browser.close();
process.exit(failed ? 1 : 0);
