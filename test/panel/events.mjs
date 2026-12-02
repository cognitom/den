// コンソールの記録の持ち方を確かめる。手元（localStorage）に貯め、den とは seq で差分だけやりとりする。
// HTTP サーバーのページ（手元の serveWeb）で開き、コンソールの本物のインターフェース（panel/web-port.js）が呼ぶ /api と /api/events に、ページの中の代用品の den が答える（fake-den.mjs）。
// 代用品の den は after・before・events_range に答え、変化の通知（SSE）で変わった内容を送る。
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { chromium } from "playwright";
import { fakeTransport } from "./fake-den.mjs";
import { LARGE_SCREEN, scenes, touchFirst, wideScenes } from "./scenes.mjs";
import { sceneAnswer, serveWeb } from "./web-page.mjs";
import { homeData, homeStub } from "./shots-home.mjs";

/** ページに代用品の den を入れる。先に本物のインターフェースが呼ぶ入口（fakeTransport）を置き、代用品（stub）がそこに den を入れる。 */
async function addStub(p) {
  await p.addInitScript(fakeTransport);
  await p.addInitScript(stub, { payloads: NORMAL.payloads });
}

const PANEL = { css: await readFile(resolve("panel/panel.css"), "utf8"), js: await readFile(resolve("dist/panel.js"), "utf8") };
const NORMAL = scenes.find((s) => s.name === "normal");
// 代用品のインターフェースで開くコンソールのページ。/api には答えるが、代用品のインターフェースは呼ばない
const SITE = await serveWeb({ css: PANEL.css, js: PANEL.js, answer: sceneAnswer(NORMAL.payloads) });
const PAGE = `${SITE.origin}/p/den`;

/**
 * ブラウザの中で動く代用品の den。コンソールの本物のインターフェースが呼ぶ /api と /api/events に、ページの中で答える（fake-den.mjs の __installDen）。den の記録は sessionStorage に持ち、ページを読み直しても続く。
 * __add(n) で記録を足し、__lower(n) と __drop(n) で den が手元の記録をもう持っていない場面にし、__poll() で den が変わったことを知らせる（変わった内容を送る）。
 * __hold(true) の間は詳細と記録を送らない（読み直した直後に手元の分だけで描くかを見る）。
 */
function stub({ payloads }) {
  const load = (key, init) => JSON.parse(sessionStorage.getItem(key) ?? JSON.stringify(init));
  const save = (key, value) => sessionStorage.setItem(key, JSON.stringify(value));
  // __fresh を立てて読み直したら、前のページの呼び出しの記録を消す
  if (load("__fresh", false)) {
    save("__fresh", false);
    save("__calls", []);
  }
  // イシューのタブのたためる見出し（「要検討」「外から」「イシューなし PR」）は全部開いておく（コンソールが覚えた値は消さない）
  for (const repo of ["den", "dotfiles"]) if (localStorage.getItem(`den-work-folds:${repo}`) === null) localStorage.setItem(`den-work-folds:${repo}`, JSON.stringify({ later: false, ext: false, loose: false }));
  const make = (seq) => ({ seq, at: Date.now() - 60_000, kind: "den", text: `出来事 ${seq}`, tags: ["den"] });
  // seq は den 全体の通し番号。間にほかの人格の記録が 2 件ずつ入るので、この人格の seq は 3 ずつ飛ぶ。件数の上限はない
  const add = (n) => {
    const den = load("__den", { events: [], seq: 0 });
    for (let i = 0; i < n; i++) den.events.unshift(make((den.seq += 3)));
    save("__den", den);
  };
  window.__add = add;
  // __lower(n) で、den の記録を全部消し、小さい seq から n 件足す（den の一番新しい seq が手元より小さい）
  window.__lower = (n) => {
    save("__den", { events: [], seq: 0 });
    add(n);
  };
  // __drop(n) で、den の記録を全部消し、seq の続きで n 件足す（den の一番古い seq が手元の一番新しい seq より大きい）
  window.__drop = (n) => {
    save("__den", { ...load("__den", { events: [], seq: 0 }), events: [] });
    add(n);
  };
  // __hold(true) の間は、den は詳細と記録を送らない（読み直した直後に手元の分だけで描くかを見る）。外すと、止めていた分の差分を送る
  window.__hold = (on) => {
    save("__hold", on);
    if (!on) save("__holdAfter", null);
    if (!on) window.__poll();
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
  // __freezeWork(true) の間は、list_work が止める前の最後の結果を返す（den の変化が list_work にまだ届いていない）
  window.__freezeWork = (on) => save("__freezeWork", on);
  // __workingSet({ issue: [人格の id, …] }) で den の作業中の宣言を決める
  window.__workingSet = (map) => save("__working", map);
  // __queueSet({ 人格の id: [issue, …] }) で人格ごとの作業中の並び（受け持ち）を決める。advance_issue で末尾に足す
  window.__queueSet = (map) => save("__queues", map);
  window.__ownPulls = (map) => save("__ownPulls", map);
  window.__liaison = (v) => save("__liaison", v);
  // 行（el）の人格のバッジを「<名前> <アイコン>」（作業中の手は ✋、マージ権の鍵は 🔑）の並びで返す。バッジがなければ null
  window.__who = (el) => {
    const all = [...el.querySelectorAll(".wwho")].map((b) => `${b.querySelector(".wwn").textContent.trim()} ${[...b.querySelectorAll(":scope > svg")].map((s) => ({ hand: "✋", key: "🔑" })[s.dataset.icon] ?? "?").join("")}`);
    return all.length ? all.join(", ") : null;
  };
  // __closed(n) で、閉じた PR を n 件にする（番号 5000 から小さくなるほど古く、10 分おきに閉じた。番号が 3 で割って 1 余るものはマージせずに閉じた）
  window.__closed = (n) => { save("__closed", n); save("__closedBase", Date.now()); };
  // __closedHold(true) の間は、閉じた PR の読み足し（closed_limit を付けた list_work）に答えない
  window.__closedHold = (on) => save("__closedHold", on);
  window.__held = () => load("__held", []);
  const closedAll = () => Array.from({ length: load("__closed", 0) }, (_, i) => ({
    number: 5000 - i, title: `閉じた PR ${5000 - i}`, state: (5000 - i) % 3 === 1 ? "closed" : "merged", url: `https://github.com/example/den/pull/${5000 - i}`,
    branch: `fix/${5000 - i}`, closes: [], cross_repository: false, created_at: 0, updated_at: 0, merged_at: null,
    closed_at: load("__closedBase", 0) - (i + 1) * 600_000,
  }));
  // __patchPersona(id, patch) で、その人格の get_persona の答えを変える（見出しのカードの内容を変える）
  window.__patchPersona = (id, patch) => Object.assign(payloads.personas.find((x) => x.id === id), patch);
  /*
   * 会話は、den の記録の並びに入れたメッセージの記録（全体の talk）。m は { id, at, direction（den から見た向き）, peer_name, digest?, flagged_at?, flaggable? }。
   * 記録には試しの中の番号 msg を持たせ、seq は den の記録の通し番号の続きにする（吹き出しの data-msg は seq。__msgSeq(id) で引く）。
   */
  const PEER = "den--調査担当";
  const talkOf = (m, seq) => {
    const sent = m.direction === "sent";
    return {
      seq, at: m.at, kind: "talk", text: "メッセージ", tags: ["talk"], scope: "den", msg: m.id,
      from_persona: sent ? "den" : PEER, to_persona: sent ? PEER : "den", ...(sent ? { to_name: m.peer_name ?? "den/調査担当" } : { from_name: m.peer_name ?? "den/調査担当" }),
      body: m.body ?? `本文 ${m.id}`, ...(m.digest == null ? {} : { digest: m.digest }), ...(m.flagged_at == null ? {} : { flagged_at: m.flagged_at }), flaggable: m.flaggable ?? true,
    };
  };
  /** 会話を den の記録に足す。replace なら前の会話を外してから足す。seq は m.seq があればそれ（記録の並びの間に置く）、なければ通し番号の続き。 */
  const putTalks = (list, replace = true) => {
    const den = load("__den", { events: [], seq: 0 });
    const events = replace ? den.events.filter((e) => e.msg === undefined) : den.events;
    for (const m of list) events.unshift(talkOf(m, m.seq ?? (den.seq += 3)));
    save("__den", { ...den, events: events.sort((a, b) => b.seq - a.seq) });
  };
  window.__msgSeq = (id) => load("__den", { events: [] }).events.find((e) => e.msg === id)?.seq ?? null;
  // __undelivered(seq) で、メッセージ seq を指す「届かず」の事実の記録を足す（後から届く通知）
  window.__undelivered = (seq) => {
    const den = load("__den", { events: [], seq: 0 });
    den.events.unshift({ seq: (den.seq += 3), at: Date.now(), kind: "talk", text: "💻 den/調査担当 にメッセージ（届かず）", tags: ["talk", "alert"], direction: "sent", peer: PEER, message: seq });
    save("__den", den);
  };
  const talk = (id, at, extra = {}) => ({ id, at, direction: id % 2 ? "received" : "sent", peer_name: "den/調査担当", digest: `会話 ${id}`, ...extra });
  // __messages(n) で、会話を n 件にする（記録より古い時刻に並べる）
  window.__messages = (n) => putTalks(Array.from({ length: n }, (_, i) => talk(i + 1, Date.now() - (n - i) * 60_000 - 3_600_000)));
  // __lateMessage(id) で、会話を 1 件足す（時刻は今）
  window.__lateMessage = (id) => putTalks([talk(id, Date.now(), { direction: "received", digest: `遅れた会話 ${id}` })], false);
  // __spread(now, n, step, m, span) で、den の記録を n 件（step おき、一番新しいものは now - step）と、会話を m 件（now - span から span / m おき）にする
  window.__spread = (now, n, step, m, span, digest = "会話") => {
    const den = { events: [], seq: 0 };
    for (let i = 0; i < n; i++) den.events.unshift({ ...make((den.seq += 3)), at: now - (n - i) * step });
    save("__den", den);
    putTalks(Array.from({ length: m }, (_, i) => talk(i + 1, now - span + i * (span / m), { digest: `${digest} ${i + 1}` })));
  };
  // __editMessage(seq, patch) で、メッセージの記録の要約とフラグを書き換え、書き換えのリビジョン（event_edits）を 1 上げて書き換えを残す（den が要約を作った）。リビジョンを返す
  window.__editMessage = (seq, patch) => {
    const den = load("__den", { events: [], seq: 0 });
    save("__den", {
      ...den,
      events: den.events.map((e) => {
        if (e.seq !== seq) return e;
        const next = { ...e };
        for (const [k, v] of Object.entries(patch)) {
          if (v === null) delete next[k];
          else next[k] = v;
        }
        return next;
      }),
    });
    const rev = load("__edits", 0) + 1;
    save("__edits", rev);
    save("__editLog", [...load("__editLog", []), { rev, seq, ...patch }]);
    return rev;
  };
  // __holdAfter(n) で、詳細をあと n 回送ったら止める（__hold(false) で戻す）
  window.__holdAfter = (n) => save("__holdAfter", n);
  window.__callDelay = (ms) => save("__callDelay", ms);
  window.__afterFail = (n) => save("__afterFail", n);
  // __dropPersona(id) で、人格を一覧から外す（おいとました）
  window.__dropPersona = (id) => {
    const i = payloads.personas.findIndex((x) => x.id === id);
    if (i >= 0) payloads.personas.splice(i, 1);
  };
  // __zoomData(n) で、den の記録を n 件（1 分おき。一部にリンク先）と、それを指す会話の行を 2 件にする
  window.__zoomData = (n) => {
    const now = Date.now();
    const den = { events: [], seq: 0 };
    for (let i = 0; i < n; i++) {
      const e = { ...make((den.seq += 3)), at: now - (n - i) * 60_000 };
      if (i % 50 === 49) e.url = `https://github.com/example/den/pull/${i}`;
      den.events.unshift(e);
    }
    save("__den", den);
    const at = (seq) => den.events.find((e) => e.seq === seq).at;
    // 会話は、その時刻の記録の seq の次に置く
    putTalks([
      talk(1, at(n * 3 - 30), { direction: "received", seq: n * 3 - 30 + 1 }),
      // 2 は作り直せない要約（本文の頭で代えたものなど）。長押ししてもフラグのメニューを出さない
      talk(2, at(n * 3 - 60), { direction: "sent", flaggable: false, seq: n * 3 - 60 + 1 }),
    ]);
  };
  // __repeat(list) で、den の記録を list（古い順。{ text, rule?, tags?, who?, msg? }）にする。1 分おきで、一番新しいものは 1 分前。
  // tags は省くと ["shell"]。who はその記録を持つ人格の id（省くと den。ほかの人格の流れには出さない）。msg が真の項目は記録でなく、その時刻の会話の行にする
  const repeatEvent = (it, seq, at) => ({ seq, at, kind: it.rule ? "command" : "den", text: it.text, tags: it.tags ?? ["shell"], ...(it.rule ? { rule: it.rule } : {}), who: it.who ?? "den" });
  window.__repeat = (list) => {
    const now = Date.now();
    const den = { events: [], seq: 0 };
    let msgs = 0;
    list.forEach((it, i) => {
      const at = now - (list.length - i) * 60_000;
      // 会話の seq は、直前の記録の seq の次（記録の seq の 3 ずつの並びを変えない）
      if (it.msg) den.events.unshift(talkOf(talk(++msgs, at, { direction: "received", digest: it.text }), den.seq + 1));
      else den.events.unshift(repeatEvent(it, (den.seq += 3), at));
    });
    save("__den", den);
  };
  // __repeatAdd(it) で、den に記録を 1 件足す（時刻は今）
  window.__repeatAdd = (it) => {
    const den = load("__den", { events: [], seq: 0 });
    den.events.unshift(repeatEvent(it, (den.seq += 3), Date.now()));
    save("__den", den);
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
  const detail = (input) => {
    const den = load("__den", { events: [], seq: 0 });
    const p = withMerge(payloads.personas.find((x) => x.id === input.id));
    // who の付いた記録は、その人格のものだけを返す（__repeat）。範囲もその人格の記録で決める。試しの中の会話の番号（msg）は外す
    const own = den.events.filter((e) => (e.who ?? input.id) === input.id).map(({ who, msg, ...e }) => e);
    const filtered = own.filter((e) => (input.after === undefined || e.seq > input.after) && (input.before === undefined || e.seq < input.before) && (input.until_at === undefined || e.at <= input.until_at));
    // oldest_first なら古い順（after の直後から）
    // at_order なら at の新しい順（同じ at なら seq の大きい順）
    const matched = input.oldest_first ? filtered.slice().reverse() : input.at_order ? filtered.slice().sort((a, b) => b.at - a.at || b.seq - a.seq) : filtered;
    const range = { oldest: own.at(-1)?.seq ?? null, newest: own[0]?.seq ?? null };
    // limit は返す件数（既定 100）
    const limit = input.limit ?? 100;
    const page = { events: matched.slice(0, limit), events_more: matched.length > limit, events_range: range, versions: { events: range.newest ?? 0, event_edits: load("__edits", 0) } };
    // events_only なら、id と記録のフィールドだけ
    return input.events_only ? { id: p.id, ...page } : { ...p, ...page };
  };
  // den のリビジョン。events は記録の一番新しい seq、work は __rev。personas は __bump(key) で増やす
  const versions = () => {
    const den = load("__den", { events: [], seq: 0 });
    const v = load("__versions", { started: 1000, personas: 1 });
    return { started: v.started, personas: v.personas, events: den.events[0]?.seq ?? 0, work: load("__rev", 1), event_edits: load("__edits", 0) };
  };
  // __editEvents(seqs, patch, bump) で、den の記録（seqs が null なら全部）を書き換える。bump なら記録の書き換えのリビジョン（event_edits）を 1 上げる（den がタイトルを書き足した）
  window.__editEvents = (seqs, patch, bump = true) => {
    const den = load("__den", { events: [], seq: 0 });
    save("__den", { ...den, events: den.events.map((e) => (seqs === null || seqs.includes(e.seq) ? { ...e, ...patch } : e)) });
    if (!bump) return;
    const rev = load("__edits", 0) + 1;
    save("__edits", rev);
    // 書き足したタイトルを残す（den は書き換えのリビジョンの後の分を送る）
    if (patch.title) save("__editLog", [...load("__editLog", []), ...den.events.filter((e) => seqs === null || seqs.includes(e.seq)).map((e) => ({ rev, seq: e.seq, title: patch.title }))]);
  };
  window.__bump = (key) => {
    const v = load("__versions", { started: 1000, personas: 1 });
    save("__versions", { ...v, [key]: v[key] + 1 });
  };
  // quiet なら呼び出しに残さない（den が変化の通知で送る内容を読むとき）
  const payloadOf = (tool, input, quiet = false) => {
    if (!quiet) save("__calls", [...calls(), { tool, input }]);
    if (tool === "get_persona") return detail(input);
    // イシューのタブもスクロールできる長さにする
    if (tool === "list_work") {
      const marked = load("__later", []);
      const outside = load("__external", []);
      // __working({ issue の番号: [人格の id, ...] }) で、作業中を宣言している人格（宣言した順）を変える
      const working = load("__working", {});
      const queues = load("__queues", {});
      const ownerOf = (n) => {
        for (const [id, list] of Object.entries(queues)) if (list.includes(n)) return { owner: { id, name: id.replace("--", "/") }, position: list.indexOf(n) + 1 };
        return { owner: null, position: null };
      };
      const issues = Array.from({ length: load("__issues", 60) },(_, i) => ({ number: i + 1, title: `issue ${i + 1}`, url: null, labels: [], assignees: [], updated_at: Date.now() - i * 60_000, later: marked.includes(i + 1), external: outside.includes(i + 1), author: outside.includes(i + 1) ? `visitor-${i + 1}` : null, working: (working[i + 1] ?? []).map((id) => ({ id, name: id, at: 0 })), ...ownerOf(i + 1) }));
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
          working: (working[n] ?? []).map((id) => ({ id, name: id, at: 0 })), trusted, ...ownerOf(n),
        });
      }
      const work_rev = load("__rev", 1);
      // 閉じた PR は、closed_limit も closed_before もなければ直近の 3 件、あれば closed_before の手前から closed_limit 件
      const all = closedAll();
      const paged = input.closed_limit !== undefined || input.closed_before !== undefined;
      const rest = all.filter((p) => input.closed_before === undefined || p.closed_at < input.closed_before || (p.closed_at === input.closed_before && p.number < (input.closed_before_number ?? Infinity)));
      const limit = paged ? input.closed_limit ?? 10 : 3;
      const result = { repo: "den", repo_full: "example/den", work_rev, issues_at: Date.now(), pulls_at: Date.now(), issues, queues, pulls, closed_pulls: rest.slice(0, limit), closed_more: rest.length > limit };
      if (load("__freezeWork", false) && load("__lastWork", null)) return load("__lastWork", null);
      save("__lastWork", result);
      return result;
    }
    // __rev(n) で list_personas の daemon.work_rev（このリポジトリの issue と PR のリビジョン）を変える
    if (tool === "list_personas") {
      const v = versions();
      const work_rev = { den: v.work, other: 7 };
      // __liaison(state) で daemon.liaison を決める（null は連絡係を持たない den）。決めなければ載せない
      const liaison = sessionStorage.getItem("__liaison") === null ? {} : { liaison: load("__liaison", null) };
      return { ...payloads, personas: payloads.personas.map(withMerge), daemon: { ...payloads.daemon, ...liaison, started_at: v.started, work_rev, versions: { personas: v.personas } } };
    }
    return payloads;
  };
  window.__rev = (n) => save("__rev", n);
  window.__workHold = (on) => save("__workHold", on);
  // __poll() で、den が変わったことを知らせる（つないでいる変化の通知に、変わった内容だけを送る）
  window.__poll = () => setTimeout(() => window.__push(), 0);
  // 書き換え（{ rev, seq, title }、{ rev, seq, digest, flagged_at, … }）。__editEvents でタイトルを書き足す・__editMessage で要約とフラグを書き換えると残る
  window.__refuse = (on) => save("__refuse", on);
  // __forgetEdits() で、書き換えを den が覚えていない形にする（送るときに出せない）
  window.__forgetEdits = () => save("__editsLost", true);
  const editsSince = (rev) => {
    const log = load("__editLog", []);
    const now = load("__edits", 0);
    if (rev < 0 || rev > now || load("__editsLost", false)) return null;
    return log.filter((e) => e.rev > rev);
  };
  /** 送り出しが送るか。__hold(true) の間と、__holdAfter(n) で n 回送った後は詳細を送らない。__workHold(true) の間は issue と PR を送らない。 */
  const allow = (type) => {
    if (type === "work") return !load("__workHold", false);
    if (load("__hold", false)) return false;
    const n = load("__holdAfter", null);
    if (n === null) return true;
    if (n <= 0) return false;
    save("__holdAfter", n - 1);
    return true;
  };
  window.__installDen({
    beat: Number(window.DEN_TEST_BEAT) || 300,
    log: (entry) => save("__calls", [...calls(), entry]),
    read: (tool, input) => payloadOf(tool, input, true),
    versions,
    editsSince,
    allow,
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
      // __callDelay(ms) の間、get_persona の call（さかのぼり、詳細のタイムライン）を遅らせる
      if (tool === "get_persona" && load("__callDelay", 0)) await new Promise((r) => setTimeout(r, load("__callDelay", 0)));
      // __afterFail(n) で、oldest_first を付けた get_persona（詳細の後ろ側）を n 回失敗させる
      if (tool === "get_persona" && input.oldest_first && load("__afterFail", 0) > 0) {
        save("__afterFail", load("__afterFail", 0) - 1);
        throw { code: "upstream_error", message: "届きません" };
      }
      // 止めている間に来た list_work は __held() に積む（__calls には返すときに積む）
      if (tool === "list_work" && load("__closedHold", false)) save("__held", [...load("__held", []), input]);
      if (tool === "list_work") while (load("__closedHold", false)) await new Promise((r) => setTimeout(r, 30));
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
      // flag_digest はメッセージの記録のフラグを書き換えて書き換えのリビジョンを進め（コンソールには den が変化の通知で送る）、フラグとリビジョンを返す。返るまでの時間と失敗は __laterDelay・__laterFail で決める
      if (tool === "flag_digest") {
        save("__calls", [...calls(), { tool, input }]);
        if (load("__laterDelay", 0)) await new Promise((r) => setTimeout(r, load("__laterDelay", 0)));
        if (load("__laterFail", false)) throw { code: "tool_error", message: "印を変えられません（試し）" };
        const flaggedAt = input.flagged ? Date.now() : null;
        const rev = window.__editMessage(input.message, { flagged_at: flaggedAt });
        return { message: input.message, flagged: input.flagged, flagged_at: flaggedAt, rev };
      }
      return payloadOf(tool, input);
    }
  }
}

const browser = touchFirst(await chromium.launch());
const context = await browser.newContext({ viewport: { width: 700, height: 800 } });
const page = await context.newPage();
const errors = [];
page.on("pageerror", (error) => errors.push(error.message));
await addStub(page);
let failed = false;

function report(name, wrong) {
  const ok = !wrong.length && !errors.length;
  if (!ok) failed = true;
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${wrong.length ? ` ${wrong.join("; ")}` : ""}${errors.length ? ` エラー: ${errors.splice(0).join("; ")}` : ""}`);
}

/** 並んでいる記録の seq（文の「出来事 n」から読む）。流れは古い順に上から並ぶので、新しい順に直して返す。 */
const shown = () => page.$$eval("#flow .stream > .ev .evt", (els) => els.map((el) => Number(el.textContent.replace("出来事 ", ""))).reverse());
/** den が詳細を送るときに絞った記録（push:persona）と、コンソールが呼んだ get_persona（さかのぼり、詳細のタイムライン）の引数を、呼んだ順に。 */
const getCalls = async () => (await page.evaluate(() => window.__calls())).filter((c) => c.tool === "get_persona" || c.tool === "push:persona").map((c) => c.input);
/** コンソールが変化の通知をつないだときのクエリ（持っているリビジョン）。 */
const opens = async (p = page) => (await p.evaluate(() => window.__calls())).filter((c) => c.tool === "events").map((c) => c.input);
const settle = () => page.waitForTimeout(150);
/** 流れを一番上まで戻す（古い分を読み足す位置）。 */
const toTop = () => page.evaluate(() => { document.getElementById("flow").scrollTop = 0; });
/** 流れの一番下からの距離。 */
const dist = () => page.evaluate(() => {
  const el = document.getElementById("flow");
  return el.scrollHeight - el.scrollTop - el.clientHeight;
});
/** from から to まで、step ずつ（新しい順）。den の seq は通し番号なので、この人格では 3 ずつ飛ぶ。 */
const range = (from, to, step = 3) => Array.from({ length: Math.floor((from - to) / step) + 1 }, (_, i) => from - i * step);
const same = (a, b) => a.join() === b.join();
const stored = () => page.evaluate(() => JSON.parse(localStorage.getItem("den-events2:den") ?? "[]").map((e) => e.seq));

// den は 600 件を作り、全部（seq 3〜1800）を持つ。seq が人格ごとの連番だったころのコンソールが残した、前のキーの記録を置いておく
await page.goto(PAGE, { waitUntil: "load" });
await page.evaluate(() => window.__add(600));
await page.evaluate(() => localStorage.setItem("den-events:den", JSON.stringify([{ seq: 7, at: Date.now(), text: "出来事 7", tags: ["den"], url: null }])));
await page.reload({ waitUntil: "load" });
await page.waitForSelector("#flow .stream");
await settle();

{
  const wrong = [];
  const seqs = await shown();
  if (!same(seqs, range(1800, 1503))) wrong.push(`初めに新しい 100 件を出していない: ${seqs[0]}〜${seqs.at(-1)}（${seqs.length} 件）`);
  if ((await dist()) >= 2) wrong.push(`開いたときに一番下（最新）を見せていない: ${await dist()}`);
  const last = await page.$eval("#flow .stream > li:last-child .evt", (el) => el.textContent).catch(() => null);
  if (last !== "出来事 1800") wrong.push(`一番下が最新の出来事でない: ${last}`);
  const calls = await getCalls();
  if (calls[0]?.after !== undefined || calls[0]?.before !== undefined) wrong.push(`手元が空（前のキーは読まない）なのに after か before で絞って送った: ${JSON.stringify(calls[0])}`);
  const open = (await opens()).at(-1);
  if (!open || open.events !== undefined || open.id !== "den") wrong.push(`手元が空なのに、つなぐときに出来事の版を伝えた: ${JSON.stringify(open)}`);
  report("開く: 手元が空なら（前のキー den-events: は読まない）出来事の版を伝えずにつなぎ、den は絞らずに一番新しい出来事を送る", wrong);
}

{
  const wrong = [];
  // 少し上へ戻してから、一番上まで戻し、見えている一番上の項目にマークを付ける。古い分を上に足しても、その項目は画面の同じ高さに残る
  await page.evaluate(() => { document.getElementById("flow").scrollTop -= 200; });
  await settle();
  const before = await page.evaluate(() => {
    document.getElementById("flow").scrollTop = 0;
    const li = document.querySelector("#flow .stream > li.ev");
    li.dataset.mark = "1";
    return li.getBoundingClientRect().top;
  });
  await settle();
  const after = await page.$eval('#flow [data-mark="1"]', (li) => li.getBoundingClientRect().top).catch(() => null);
  if ((await shown()).length <= 100) wrong.push("一番上まで戻しても古い分を足さない");
  if (after === null || Math.abs(after - before) > 1) wrong.push(`古い分を足すと見ている位置がずれる: ${before} → ${after}`);
  if ((await dist()) < 2) wrong.push("古い分を足したら一番下へ移った");
  for (let i = 0; i < 10; i++) {
    await toTop();
    await settle();
  }
  const seqs = await shown();
  if (!same(seqs, range(1800, 3))) wrong.push(`一番上まで戻しても den の一番古い出来事までさかのぼらない: ${seqs[0]}〜${seqs.at(-1)}（${seqs.length} 件）`);
  const befores = (await getCalls()).filter((c) => c.before !== undefined).map((c) => c.before);
  if (!same(befores, [1503, 1203, 903, 603, 303])) wrong.push(`before の付け方が違う: ${befores.join()}`);
  const kept = await stored();
  if (!same(kept, range(1800, 303))) wrong.push(`localStorage に新しい 500 件だけを残していない: ${kept[0]}〜${kept.at(-1)}（${kept.length} 件）`);
  report("流れの一番上まで戻したら before を付けて古い分を上に足し、見ている位置を保つ。500 件を超えても den の一番古い seq（3）まで読む。localStorage には新しい 500 件だけ", wrong);
}

{
  const wrong = [];
  // 一番上の近くで一番下を離れても、流れは動かない。ヘッダーのバーも動かない（畳む形はない）
  await page.evaluate(() => { const el = document.getElementById("flow"); el.scrollTop = el.scrollHeight; });
  await settle();
  const band0 = await page.$eval("#bhead", (el) => el.getBoundingClientRect().bottom);
  const mark = await page.evaluate(() => {
    const el = document.getElementById("flow");
    el.scrollTop = 5;
    const li = [...el.querySelectorAll(".stream > li.ev")].find((x) => x.getBoundingClientRect().top > el.getBoundingClientRect().top + 400);
    li.dataset.mark = "2";
    return li.getBoundingClientRect().top;
  });
  await settle();
  const after = await page.$eval('#flow [data-mark="2"]', (li) => li.getBoundingClientRect().top);
  if (Math.abs(after - mark) > 1) wrong.push(`一番下を離れると中身が動いた: ${mark} → ${after}`);
  if ((await page.$eval("#flow", (el) => el.scrollTop)) !== 5) wrong.push("一番下を離れると流れの scrollTop が変わった");
  if ((await page.$eval("#bhead", (el) => el.getBoundingClientRect().bottom)) !== band0) wrong.push("一番下を離れると見出しの帯が動いた");
  if (await page.evaluate(() => !!document.querySelector("#loghead, .mini, .phead"))) wrong.push("見出しのカードか畳んだ行が残っている");
  // 一番下から滑らかにスクロールして上へ戻す。scrollTop を書かず、スクロールは行き先まで続く
  await page.evaluate(() => { const el = document.getElementById("flow"); el.scrollTop = el.scrollHeight; });
  await settle();
  const moving = await page.evaluate(async () => {
    const el = document.getElementById("flow");
    const target = el.scrollHeight - el.clientHeight * 4;
    el.scrollTo({ top: target, behavior: "smooth" });
    const seen = [];
    for (let i = 0; i < 60 && Math.abs(el.scrollTop - target) > 1; i++) {
      await new Promise((r) => requestAnimationFrame(r));
      seen.push({ top: el.scrollTop });
    }
    return { seen, target, end: el.scrollTop };
  });
  const tops = moving.seen.map((s) => s.top);
  if (tops.length < 3) wrong.push("滑らかなスクロールの場面になっていない");
  if (tops.some((t, i) => i > 0 && t > tops[i - 1])) wrong.push(`スクロールの途中で位置が書き戻された: ${tops.join()}`);
  if (Math.abs(moving.end - moving.target) > 1) wrong.push(`スクロールが行き先まで続かない: ${moving.end} / ${moving.target}`);
  await page.evaluate(() => { const el = document.getElementById("flow"); el.scrollTo({ top: el.scrollHeight, behavior: "smooth" }); });
  await page.waitForTimeout(1200);
  report("一番下を離れても、流れと見出しの帯は動かず、スクロールの途中で位置を書き戻さない", wrong);
}

{
  const wrong = [];
  await page.evaluate(() => window.__add(3));
  await page.evaluate(() => window.__poll());
  await settle();
  const seqs = await shown();
  if (!same(seqs.slice(0, 4), [1809, 1806, 1803, 1800]) || seqs.length !== 603) wrong.push(`差分を足していない: ${seqs.slice(0, 4).join()}（${seqs.length} 件）`);
  const afters = (await getCalls()).filter((c) => c.after !== undefined).map((c) => c.after);
  if (afters.at(-1) !== 1800) wrong.push(`den が送ったのが差分でない: ${afters.join()}`);
  const kept = await stored();
  if (kept.length !== 500 || kept[0] !== 1809) wrong.push(`localStorage が新しい 500 件でない: ${kept[0]}（${kept.length} 件）`);
  report("den は送った一番新しい seq より後の差分だけを送り、seq が飛んでいても続き（events_more）がなければ手元に足す", wrong);
}

{
  const wrong = [];
  await page.evaluate(() => window.__hold(true));
  await page.reload({ waitUntil: "load" });
  await page.waitForSelector("#flow .stream");
  const seqs = await shown();
  if (seqs[0] !== 1809 || seqs.length !== 500) wrong.push(`読み直した後に手元の分（500 件）を出していない: ${seqs[0]}（${seqs.length} 件）`);
  if ((await dist()) >= 2) wrong.push(`読み直した後に一番下（最新）を見せていない: ${await dist()}`);
  const open = (await opens()).at(-1);
  if (open?.events !== "1809") wrong.push(`読み直した後につなぐときに、手元の一番新しい seq（1809）を伝えていない: ${JSON.stringify(open)}`);
  await page.evaluate(() => window.__hold(false));
  await page.evaluate(() => window.__poll());
  await settle();
  const last = (await getCalls()).at(-1);
  if (last?.after !== 1809) wrong.push(`読み直した後に den が送った出来事が、手元の続き（after: 1809）でない: ${JSON.stringify(last)}`);
  report("リロードしても前に読んだ出来事（新しい 500 件）が残り、den の返事を待たずに出す。つなぐときは手元の一番新しい seq を伝え、den はその続きを送る", wrong);
}

// 担当を増やすシート。シートの中の操作は追いかけ（6 秒ごとの読み直し）を動かすので、ほかの確かめと分けて別のページで開く
{
  const wrong = [];
  const ctx = await browser.newContext({ viewport: { width: 700, height: 800 } });
  const page = await ctx.newPage();
  page.on("pageerror", (error) => errors.push(error.message));
  await addStub(page);
  await page.goto(PAGE, { waitUntil: "load" });
  await page.waitForSelector("#dlist .row", { state: "attached" });
  // 流れをスクロールできる長さにする（後ろでスクロールしないことを確かめる）
  await page.evaluate(() => { window.__add(100); window.__poll(); });
  await page.waitForFunction(() => document.querySelectorAll("#flow .stream > .ev").length >= 50);
  await settle();
  const look = () => page.evaluate(() => ({
    open: !!document.getElementById("splitSheet"),
    menu: !document.getElementById("personaMenu").hidden,
    focused: document.activeElement?.id ?? null,
    inert: document.querySelector(".layout").inert,
  }));
  // ヘッダーのバーの「⌄」で人格のメニューを開き、「担当を増やす」でシートを開く
  const openSheet = async () => {
    await page.click("#personaPick");
    await page.click("#pact-split");
    await page.waitForSelector("#splitSheet");
  };
  const closed = async (how) => {
    await page.waitForTimeout(50);
    const s = await look();
    if (s.open || s.inert) wrong.push(`${how}で閉じない: ${JSON.stringify(s)}`);
    else if (s.focused !== "personaPick") wrong.push(`${how}で閉じた後、見出しの帯の「⌄」にフォーカスが戻らない: ${s.focused}`);
  };
  const calls = async (n) => (await page.evaluate(() => window.__calls())).slice(n).filter((c) => ["turn_off", "turn_on", "split", "retire", "ask_nap"].includes(c.tool));
  // 人格のメニューの「担当を増やす」で開く。フォームの名前のフィールドにフォーカスし、メニューは閉じ、後ろは押せない
  await openSheet();
  let s = await look();
  if (s.menu || s.focused !== "splitName" || !s.inert) wrong.push(`開いた形が違う: ${JSON.stringify(s)}`);
  // 開いている間は、暗い所の上でホイールを回しても、後ろの流れはスクロールしない
  const top0 = await page.$eval("#flow", (el) => el.scrollTop);
  await page.mouse.move(20, 120);
  await page.mouse.wheel(0, -600);
  await settle();
  if ((await page.$eval("#flow", (el) => el.scrollTop)) !== top0) wrong.push("シートを開いている間に後ろの流れがスクロールした");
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
  await page.click("#personaPick");
  const items = await page.$$eval("#personaMenu > [role='menuitem']", (els) => els.map((el) => el.textContent.trim()));
  // 「モデル」は右に今の指定（指定なしは「既定」）を並べる
  if (items.join() !== "チャットを開く,近日の記録,モデル既定,ひと眠り,オフにする,担当を増やす") wrong.push(`オンラインのメインの人格のメニューが違う: ${items.join()}`);
  // 「ひと眠り」は確かめずに ask_nap を呼び、メニューを閉じて知らせる
  await page.click("#pact-ask_nap");
  await page.waitForFunction(() => [...document.querySelectorAll("#toasts .toast")].some((el) => el.textContent.includes("den に、ひと眠りの声をかけました")), null, { timeout: 5000 }).catch(() => wrong.push("「ひと眠り」を押しても「den に、ひと眠りの声をかけました」と知らせない"));
  const nap = (await calls(n)).map((c) => `${c.tool} ${JSON.stringify(c.input)}`);
  if (nap.join() !== 'ask_nap {"id":"den"}') wrong.push(`人格のメニューの「ひと眠り」の呼び方が違う: ${nap.join(" / ")}`);
  if ((await look()).menu) wrong.push("「ひと眠り」を押しても、メニューが閉じない");
  await settle();
  n = (await page.evaluate(() => window.__calls())).length;
  await page.click("#personaPick");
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
    await page.click("#personaPick");
    const off = await page.$$eval("#personaMenu > [role='menuitem']", (els) => els.map((el) => el.textContent.trim()));
    if (off.join() !== "チャットを開く,近日の記録,モデル既定,オンにする,担当を増やす") wrong.push(`${st} のメインの人格のメニューが違う: ${off.join()}`);
    await page.click("#pact-turn_on");
    await page.waitForFunction((k) => window.__calls().length > k, n);
    await settle();
    const on = (await calls(n)).map((c) => `${c.tool} ${JSON.stringify(c.input)}`);
    if (on.join() !== 'turn_on {"id":"den"}') wrong.push(`${st} の人格のメニューの「オンにする」の呼び方が違う: ${on.join(" / ")}`);
    if ((await look()).menu) wrong.push(`${st} の人格の「オンにする」を押しても、メニューが閉じない`);
  }
  // 開いたまま表示中の人格が一覧から外れたら（シートを描けない）、閉じた形に戻す。一覧に戻ったら、また「⌄」から開ける
  await openSheet();
  await page.evaluate(() => { window.__patchPersona("den", { id: "den-gone" }); window.__poll(); });
  await settle();
  s = await page.evaluate(() => ({ open: !!document.getElementById("splitSheet"), inert: document.querySelector(".layout").inert }));
  if (s.open || s.inert) wrong.push(`表示中の人格が一覧から外れても、シートを閉じた形に戻さない: ${JSON.stringify(s)}`);
  await page.evaluate(() => { window.__patchPersona("den-gone", { id: "den" }); window.__poll(); });
  await page.waitForSelector("#personaPick");
  await settle();
  await openSheet();
  if (!(await look()).open) wrong.push("一覧に戻った後に、「⌄」からシートを開けない");
  await page.keyboard.press("Escape");
  await closed("一覧に戻った後の Esc");
  await ctx.close();
  report("見出しの帯の「⌄」の人格のメニューの「担当を増やす」で担当を増やすシートが開き、×・暗い所・「キャンセル」・Esc・増やせたときに閉じる。開いている間は後ろがスクロールしない。シートの担当を増やすと、人格のメニューのオフにする・オンにする（エラーの人格も）は、今までと同じに呼ぶ。オンラインの人格の「ひと眠り」は確かめずに ask_nap を呼ぶ", wrong);
}

/** 「ログ」のタブのアイコンが下向きの矢印か。 */
const logArrow = () => page.$eval("#tab-log svg", (el) => el.innerHTML.includes("M8 3v9.5"));
const pillCount = () => page.$eval(".freshpill .tn", (el) => el.textContent).catch(() => null);
const scrollY = () => page.evaluate(() => window.scrollY);
/** 滑らかなスクロールが流れの一番下に着くのを待つ。3 秒で着かなければ wrong に足す。 */
async function waitBottom(wrong, what) {
  try {
    await page.waitForFunction(() => {
      const el = document.getElementById("flow");
      return el.scrollHeight - el.scrollTop - el.clientHeight < 2;
    }, null, { timeout: 3000 });
  } catch {
    wrong.push(`${what}: 3 秒たっても一番下に着かない（${await dist()}）`);
  }
  await settle();
}
/** 流れを一番下から画面 2 つ分だけ上へ戻す。 */
const scrollUp = async () => {
  await page.evaluate(() => {
    const el = document.getElementById("flow");
    el.scrollTop = el.scrollHeight - el.clientHeight * 3;
  });
  await settle();
};

{
  const wrong = [];
  await page.evaluate(() => { const el = document.getElementById("flow"); el.scrollTop = el.scrollHeight; });
  await settle();
  if (await logArrow()) wrong.push("一番下なのにログのタブが矢印");
  await scrollUp();
  if (!(await logArrow())) wrong.push("画面 1 つ分より上まで戻してもログのタブが矢印にならない");
  if (await pillCount() !== null) wrong.push("新しい出来事がないのに札を出した");
  if ((await scrollY()) !== 0) wrong.push(`流れでなくページがスクロールした: ${await scrollY()}`);
  await page.click("#tab-log");
  await waitBottom(wrong, "選んでいるログのタブを押した");
  if (await logArrow()) wrong.push("一番下へ戻ってもログのタブが家の形に戻らない");
  report("流れを上へ戻すとログのタブが下向きの矢印になり、押すと一番下へ移って家の形に戻る", wrong);
}

{
  const wrong = [];
  const wpane = (fn) => page.$eval("#wpane", fn);
  // イシューのタブも、ヘッダーのバーの下で一覧だけをスクロールさせる。一覧は上に余白を取らない
  await scrollUp();
  await page.click("#tab-issues");
  await settle();
  const pane0 = await page.evaluate(() => {
    const el = document.getElementById("wpane");
    return { pad: parseFloat(getComputedStyle(el).paddingTop), gap: Math.round(el.getBoundingClientRect().top - document.getElementById("bhead").getBoundingClientRect().bottom) };
  });
  if (pane0.pad !== 0 || pane0.gap !== 0) wrong.push(`一覧が見出しの帯のすぐ下から始まらないか、上に余白がある: ${JSON.stringify(pane0)}`);
  await page.evaluate(() => { document.getElementById("wpane").scrollTop = window.innerHeight * 2; });
  await settle();
  if ((await wpane((el) => el.scrollTop)) < 100 || (await scrollY()) !== 0) wrong.push(`イシューのタブで一覧だけがスクロールしない: ${await wpane((el) => el.scrollTop)} / ${await scrollY()}`);
  // 選んでいるイシューのタブを押し直しても、一覧は動かない
  const at0 = await wpane((el) => el.scrollTop);
  await page.click("#tab-issues");
  await settle();
  if ((await wpane((el) => el.scrollTop)) !== at0) wrong.push("選んでいるイシューのタブを押し直すと、一覧が動いた");
  // 一覧を一番上から離した位置でログのタブに替える
  await page.evaluate(() => window.__add(1));
  await page.evaluate(() => window.__poll());
  await settle();
  await page.click("#tab-log");
  await settle();
  if ((await dist()) >= 2) wrong.push(`ログに替えたら一番下（最新）を見せていない: ${await dist()}`);
  if (await logArrow()) wrong.push("タブを替えて戻ったら、ログをスクロールする前から矢印");
  if (await pillCount() !== null) wrong.push("ほかのタブにいる間に届いた分で札を出した");
  // 人のスクロールの操作でない位置の変化と、その後の描き直し（書き換えが届く）では矢印にしない
  await scrollUp();
  await page.evaluate(() => window.__editEvents([], {}, true));
  await page.evaluate(() => window.__poll());
  await settle();
  if (await logArrow()) wrong.push("人がスクロールする前の描き直しで矢印になった");
  await page.mouse.move(200, 600);
  await page.mouse.wheel(0, -20);
  await settle();
  if (!(await logArrow())) wrong.push("流れをホイールでスクロールしても矢印にならない");
  await page.evaluate(() => window.__add(1));
  await page.evaluate(() => window.__poll());
  await settle();
  // 上へ戻した後に届いた記録 1 件
  if (await pillCount() !== "1") wrong.push(`ログに替えた後に届いた 1 件で札の数が 1 でない: ${await pillCount()}`);
  await page.click("#tab-log");
  await waitBottom(wrong, "選んでいるログのタブを押した");
  // 人が上へ少し動かした位置は、画面の大きさや内容が変わっても動かない
  await page.evaluate(() => { window.__issues(30); window.__poll(); });
  await settle();
  await page.click("#tab-issues");
  await settle();
  await page.evaluate(() => { document.getElementById("wpane").scrollTop = 30; });
  await settle();
  for (const [what, change] of [
    ["画面が高くなった", () => page.setViewportSize({ width: 700, height: 900 })],
    ["画面を戻した", () => page.setViewportSize({ width: 700, height: 800 })],
    ["中身が増えた", () => page.evaluate(() => { window.__issues(40); window.__poll(); })],
  ]) {
    await change();
    await settle();
    const top = await wpane((el) => el.scrollTop);
    if (top !== 30) wrong.push(`人が動かした位置が、${what}ときに動いた: 30 → ${top}`);
  }
  // 一覧の途中を見ているときに、上にマージ権の注意のバーが出入りしても、見ている行は画面の同じ高さのまま
  await page.evaluate(() => { document.getElementById("wpane").scrollTop = 300; });
  await settle();
  const markRow = () => page.evaluate(() => {
    const el = document.getElementById("wpane");
    const li = [...el.querySelectorAll(".work > li[data-k]")].find((x) => x.getBoundingClientRect().top > el.getBoundingClientRect().top + 100);
    li.dataset.mark = "m";
    return li.getBoundingClientRect().top;
  });
  const rowAt = () => page.$eval('#wpane [data-mark="m"]', (li) => li.getBoundingClientRect().top);
  const y0 = await markRow();
  for (const [what, mode] of [["出た", "all"], ["消えた", "none"]]) {
    await page.evaluate((mode) => { window.__merge("den", { mode, issues: [] }); window.__poll(); }, mode);
    await settle();
    const strip = await page.evaluate(() => !!document.getElementById("mergeNote"));
    if (strip !== (mode === "all")) wrong.push(`（確かめの用意）マージ権の注意の帯が${what}場面になっていない`);
    const y = await rowAt();
    if (Math.abs(y - y0) > 1) wrong.push(`マージ権の注意の帯が${what}ら、見ている行がずれた: ${y0} → ${y}`);
  }
  await page.evaluate(() => { window.__issues(60); window.__poll(); });
  await settle();
  await page.click("#tab-log");
  await settle();
  // バッジや矢印で一番下へ移っている間に記録が届いて流れが伸びても、一番下まで移る
  await scrollUp();
  await page.click("#tab-log");
  await page.evaluate(() => { window.__add(5); window.__poll(); });
  await page.waitForTimeout(2000);
  if ((await dist()) >= 2) wrong.push(`一番下へ移る間に流れが伸びたら、一番下に着かない: ${await dist()}`);
  report("イシューのタブは見出しの帯の下で一覧だけをスクロールさせる。タブを替えたら一番下を見せ、矢印と札を判定し直す。人が動かした一覧の位置は動かさない", wrong);
}

{
  const wrong = [];
  await scrollUp();
  const before = await dist();
  await page.evaluate(() => window.__add(2));
  await page.evaluate(() => window.__poll());
  await settle();
  const n = await pillCount();
  if (n !== "2") wrong.push(`上へ戻したまま 2 件届いても札の数が 2 でない: ${n}`);
  // バッジはフッターのすぐ上の中央
  const at = await page.evaluate(() => {
    const pill = document.querySelector(".freshpill").getBoundingClientRect();
    const bar = document.querySelector("#statusbar .sb").getBoundingClientRect();
    return { gap: Math.round(bar.top - pill.bottom), center: Math.round(pill.left + pill.width / 2 - (bar.left + bar.width / 2)) };
  }).catch(() => null);
  if (!at || at.gap < 0 || at.gap > 16 || Math.abs(at.center) > 1) wrong.push(`札がフッターのすぐ上の中央にない: ${JSON.stringify(at)}`);
  // 届いた分は下に足すので、見ている位置は動かない（一番下からの距離が届いた分だけ増える）
  if ((await dist()) <= before) wrong.push(`届いた分で見ている位置が動いた: ${before} → ${await dist()}`);
  // ドロワーの一番下の段の「設定」からアカウントのメニューを開くと、メニューのどこを押してもメニューに届く（バッジはドロワーの下で、重ならない）。閉じてもバッジは同じ数のまま
  await page.click("#drawerBtn");
  await page.waitForSelector(".drawer.open");
  await page.waitForTimeout(300);
  await page.click("#acctbtn");
  await page.waitForSelector("#acctmenu:not([hidden])");
  const over = await page.evaluate(() => {
    const menu = document.getElementById("acctmenu");
    const r = menu.getBoundingClientRect();
    const points = [[r.left + 4, r.top + r.height / 2], [r.left + r.width / 2, r.top + r.height / 2], [r.right - 4, r.top + r.height / 2]];
    return { pill: !!document.querySelector(".freshpill"), hits: points.map(([x, y]) => menu.contains(document.elementFromPoint(x, y))) };
  });
  if (over.hits.some((h) => !h)) wrong.push(`アカウントのメニューの上に重なるものがある（左・中・右）: ${over.hits.join(",")}`);
  await page.keyboard.press("Escape");
  if ((await pillCount()) !== "2") wrong.push(`メニューを閉じても札が同じ数で戻らない: ${await pillCount()}`);
  await page.keyboard.press("Escape");
  await page.waitForSelector(".drawer:not(.open)", { state: "attached" });
  await page.waitForTimeout(300);
  await page.click(".freshpill");
  await waitBottom(wrong, "札を押した");
  if (await pillCount() !== null) wrong.push("一番下へ戻っても札が消えない");
  await page.evaluate(() => window.__add(1));
  await page.evaluate(() => window.__poll());
  await settle();
  if (await pillCount() !== null) wrong.push("一番下にいるのに札を出した");
  if ((await dist()) >= 2) wrong.push(`一番下にいるときに届いた分で一番下から離れた: ${await dist()}`);
  report("上へ戻したまま新しい出来事が届くと、フッターの上に札が出て、押すと一番下へ移り札が消える。一番下にいれば届いた分も見せ続ける。アカウントのメニューを開いている間は札を隠す", wrong);
}

{
  const wrong = [];
  await page.evaluate(() => window.__hold(true));
  await page.reload({ waitUntil: "load" });
  await page.waitForSelector("#flow .stream");
  await settle();
  if ((await dist()) >= 2) wrong.push(`読み直したら一番下を見せていない: ${await dist()}`);
  if (await logArrow()) wrong.push("読み直した直後から矢印");
  // 人が上へ戻す
  await page.mouse.move(200, 600);
  await page.mouse.wheel(0, -20);
  await scrollUp();
  // 変化の通知が切れ、つなぎ直しの 1 回目は断られ、次につながったところで閉じている間の差分が届く
  await page.evaluate(() => window.__add(2));
  await page.evaluate(() => { window.__fail(1); window.__sseDrop(); window.__hold(false); });
  await page.waitForFunction(() => window.__streams() === 1 && document.querySelectorAll("#flow .stream > .ev").length >= 502, null, { timeout: 6000 }).catch(() => wrong.push("つなぎ直した後に、閉じている間の差分が届かない"));
  await settle();
  if (await pillCount() !== null) wrong.push(`読み直した後に、閉じている間の差分を新しい出来事に数えた: ${await pillCount()}`);
  await page.evaluate(() => window.__add(1));
  await page.evaluate(() => window.__poll());
  await settle();
  if (await pillCount() !== "1") wrong.push(`読み直した後に届いた 1 件で札の数が 1 でない: ${await pillCount()}`);
  report("読み直したら一番下を見せ、閉じている間の差分を札に数えない（変化の知らせが切れて、つなぎ直しの 1 回目が断られても）", wrong);
}

{
  const wrong = [];
  // 差分が 100 件より多いと、手元を届いた分で置き換える。数えられないので数を出さない
  // 置き換えて流れが縮み、一番上の近くに入っても、人がスクロールするまでは古い分を読み足さない（バッジは数を出さないまま）
  // 位置が詰まった scroll（scrollend が来ない）からも、1 秒たてば止まったとみなす
  await page.waitForTimeout(1100);
  const befores = async () => (await getCalls()).filter((c) => c.before !== undefined).length;
  // 置き換えた流れ（100 件）で、見ている会話の行が一番上の近くに来るよう、少し上へ戻しておく
  await page.$eval("#flow", (el) => { el.scrollTop -= 250; });
  await page.waitForTimeout(1100);
  const before0 = await befores();
  await page.evaluate(() => window.__add(150));
  await page.evaluate(() => window.__poll());
  await settle();
  const label = await page.$eval(".freshpill", (el) => el.textContent.trim()).catch(() => null);
  if (label !== "新しい記録") wrong.push(`差分に抜けがあって置き換えたときの札が違う: ${label}`);
  const top = await page.$eval("#flow", (el) => el.scrollTop);
  if (top >= 300) wrong.push(`置き換えた後に流れが一番上の近くに入る場面になっていない: ${top}`);
  if ((await befores()) !== before0) wrong.push("置き換えた直後に、人がスクロールする前から古い分を読み足した");
  // 人が上へ戻したら読み足す（一番上に詰まっていれば、上へ戻せるよう、先に少し下へ送る）
  await page.mouse.move(200, 600);
  if ((await page.$eval("#flow", (el) => el.scrollTop)) < 20) {
    await page.mouse.wheel(0, 40);
    await page.waitForTimeout(100);
  }
  await page.mouse.wheel(0, -20);
  await settle();
  if ((await befores()) === before0) wrong.push("置き換えた後に人が上へ戻しても、古い分を読み足さない");
  await page.click(".freshpill");
  await waitBottom(wrong, "札を押した");
  report("差分に抜けがあって置き換えたときは、札に数を出さない", wrong);
}

{
  const wrong = [];
  await page.evaluate(() => {
    const el = document.getElementById("flow");
    el.scrollTop = el.scrollHeight - el.clientHeight - 3;
  });
  await settle();
  await page.evaluate(() => window.__add(1));
  await page.evaluate(() => window.__poll());
  await settle();
  if (await pillCount() !== "1") wrong.push(`一番下から 3px 上で届いた 1 件で札の数が 1 でない: ${await pillCount()}（${await dist()}）`);
  await page.click(".freshpill").catch(() => {});
  await waitBottom(wrong, "札を押した");
  report("一番下は流れの下端に着いているときだけ。少しでも上なら届いた分を札に数える", wrong);
}

{
  const wrong = [];
  // den の一番古い seq が手元の一番新しい seq より大きい。届く 5 件は手元に続くように見えるが、足さない
  await page.evaluate(() => window.__drop(5));
  const fresh = await page.evaluate(() => JSON.parse(sessionStorage.getItem("__den")).events.map((e) => e.seq));
  await page.evaluate(() => window.__poll());
  await settle();
  const seqs = await shown();
  if (!same(seqs, fresh)) wrong.push(`den にない手元の出来事を残した: ${seqs.slice(0, 7).join()}（${seqs.length} 件。den は ${fresh.join()}）`);
  const kept = await stored();
  if (!same(kept, fresh)) wrong.push(`localStorage の古い分を捨てていない: ${kept.slice(0, 7).join()}（${kept.length} 件）`);
  report("den の一番古い seq が手元の一番新しい seq より大きければ（den が手元の出来事をもう持っていない）、手元を捨てて den が送った出来事で置き換える", wrong);
}

{
  const wrong = [];
  await page.evaluate(() => window.__lower(5));
  await page.evaluate(() => window.__poll());
  await settle();
  const seqs = await shown();
  if (!same(seqs, [15, 12, 9, 6, 3])) wrong.push(`取り直した後の出来事が違う: ${seqs.slice(0, 6).join()}（${seqs.length} 件）`);
  const last = (await getCalls()).at(-1);
  if (!last || last.after !== undefined || last.before !== undefined) wrong.push(`den の出来事が送った seq より前で終わっているのに、絞らずに送り直していない: ${JSON.stringify(last)}`);
  const kept = await stored();
  if (!same(kept, [15, 12, 9, 6, 3])) wrong.push(`localStorage の古い分を捨てていない: ${kept.slice(0, 6).join()}（${kept.length} 件）`);
  report("den の一番新しい seq が手元より小さければ（den が手元の出来事をもう持っていない）、den は絞らずに送り直し、盤は手元を捨てて置き換える", wrong);
}

{
  const wrong = [];
  // 記録がまだない人格。会話を並べて、記録がなくても流れを上へ戻せるようにする（seq は前の続き。den は手元の記録をもう持っていない）
  await page.evaluate(() => window.__drop(0));
  await page.evaluate(() => window.__messages(40));
  await page.evaluate(() => window.__poll());
  await settle();
  await page.evaluate(() => window.__poll());
  await settle();
  if ((await shown()).length) wrong.push(`出来事のない人格にできていない: ${(await shown()).join()}`);
  await page.mouse.move(200, 600);
  await page.mouse.wheel(0, -20);
  await scrollUp();
  if ((await dist()) < 2) wrong.push("出来事がなくても上へ戻せる場面になっていない");
  await page.evaluate(() => window.__add(1));
  await page.evaluate(() => window.__poll());
  await settle();
  if (await pillCount() !== "1") wrong.push(`出来事のない人格に初めて届いた 1 件で札の数が 1 でない: ${await pillCount()}`);
  // 上へ戻している間に届いた会話（メッセージの記録）もバッジに数える
  await page.evaluate(() => window.__lateMessage(41));
  await page.evaluate(() => window.__poll());
  await settle();
  if (await pillCount() !== "2") wrong.push(`上へ戻している間に会話が届いても札に数えない: ${await pillCount()}`);
  await page.click(".freshpill").catch(() => {});
  await waitBottom(wrong, "札を押した");
  // 一番下にいる間に届いた会話は数えない
  await page.evaluate(() => window.__lateMessage(42));
  await page.evaluate(() => window.__poll());
  await settle();
  if (await pillCount() !== null) wrong.push(`一番下にいる間に届いた会話で札を出した: ${await pillCount()}`);
  if (!(await page.evaluate(() => [...document.querySelectorAll("#flow .stream > .msg .bub")].some((b) => b.textContent === "遅れた会話 42")))) wrong.push("一番下にいる間に届いた会話が流れに出ていない");
  if ((await dist()) >= 2) wrong.push("一番下にいる間に届いた会話で一番下から離れた");
  // 会話と記録を時刻の順に混ぜる。下から、後で届いた 2 つの会話、その上に届いた記録
  const tail = await page.$$eval("#flow .stream > li.ev, #flow .stream > li.msg", (lis) => lis.slice(-3).map((li) => li.querySelector(".evt, .bub")?.textContent ?? ""));
  if (!tail[0]?.startsWith("出来事") || tail[1] !== "遅れた会話 41" || tail[2] !== "遅れた会話 42") wrong.push(`流れの下端が時刻の順でない: ${tail.join(" | ")}`);
  if (!(await page.evaluate(() => document.querySelectorAll("#flow .stream > .msg").length === 42))) wrong.push("会話がいつも出ていない");
  report("出来事がまだない人格では、初めて届いた出来事から札に数える。上へ戻している間に届いた会話も数える", wrong);
}

{
  const wrong = [];
  // den が要約を作った・フラグを付けた。書き換え（edits）で吹き出しに出し、会話を読み直さない
  const seq = await page.evaluate(() => window.__msgSeq(42));
  const from = (await page.evaluate(() => window.__calls())).length;
  await page.evaluate((s) => window.__editMessage(s, { digest: "作り直した要約", flagged_at: 5 }), seq);
  await page.evaluate(() => window.__poll());
  await settle();
  const bubs = await page.$$eval("#flow .stream > .msg .bub", (els) => els.map((el) => el.textContent));
  if (!bubs.includes("作り直した要約")) wrong.push(`書き換えた要約を吹き出しに出していない: ${bubs.slice(-3).join()}`);
  if (!(await page.$(`#flow .msg:has(.bub[data-msg="${seq}"]) .bmark`))) wrong.push("書き換えた印を出していない");
  // 要約を作り直し始めた（digest を外した）ら、点を明滅させる
  await page.evaluate((s) => window.__editMessage(s, { digest: null }), seq);
  await page.evaluate(() => window.__poll());
  await settle();
  if (!(await page.$(`#flow .bub.pending[data-msg="${seq}"]`))) wrong.push("要約を外したのに、作っている印を出していない");
  const reads = (await page.evaluate(() => window.__calls())).slice(from).filter((c) => c.tool === "get_persona");
  if (reads.length) wrong.push(`書き換えのために出来事を読み直した: ${reads.length}`);
  // 送ったメッセージを指す「届かず」の事実の記録が届いたら、その吹き出しに「届かず」を添える。事実の記録は行にしない
  const sent = await page.evaluate(() => window.__msgSeq(40));
  const rowsBefore = await page.$$eval("#flow .stream > li.ev", (els) => els.length);
  await page.evaluate((s) => { window.__undelivered(s); window.__poll(); }, sent);
  await settle();
  const miss = await page.$eval(`#flow .msg:has(.bub[data-msg="${sent}"]) .bmiss`, (el) => el.textContent).catch(() => null);
  if (miss !== "届かず") wrong.push(`届かなかったメッセージに「届かず」を添えていない: ${miss}`);
  if ((await page.$$eval("#flow .stream > li.ev", (els) => els.length)) !== rowsBefore) wrong.push("事実の出来事を流れの行にした");
  report("要約と印の書き換えは変化の知らせ（edits）で届き、吹き出しに当てる。会話を読み直さない。届かなかったメッセージには「届かず」を添える", wrong);
}

{
  const wrong = [];
  const all = () => page.evaluate(() => window.__calls());
  /** den が変わったことを 1 回知らせ、その間に den が issue と PR を送った回数と、コンソールが list_work を読んだ回数。 */
  const pollDelta = async () => {
    const from = (await all()).length;
    await page.evaluate(() => window.__poll());
    await settle();
    const got = (await all()).slice(from);
    return { pushed: got.filter((c) => c.tool === "push:work").length, read: got.filter((c) => c.tool === "list_work").length };
  };
  await pollDelta();
  // 変わらなければ、den は送らず、コンソールも読まない
  const same = await pollDelta();
  if (same.pushed || same.read) wrong.push(`issue と PR が変わらないのに送ったか読んだ: ${JSON.stringify(same)}`);
  await page.evaluate(() => window.__rev(2));
  // リビジョンが変わったら、den が今の issue と PR を 1 回だけ送る。コンソールは読み直さない
  const changed = await pollDelta();
  if (changed.pushed !== 1 || changed.read) wrong.push(`issue と PR の版が変わったときの届き方が違う: ${JSON.stringify(changed)}`);
  const quiet = await pollDelta();
  if (quiet.pushed || quiet.read) wrong.push(`同じ版で、もう一度送ったか読んだ: ${JSON.stringify(quiet)}`);
  report("issue と PR が変わったら、den が今の issue と PR を 1 回だけ送り、盤は list_work を読み直さない", wrong);
}

/*
 * 会話の場面を、別のページで開く。den の記録は 200 件（1 分おき）、会話（メッセージの記録）は 30 分前から 40 件。
 * 会話は記録の並びの新しい側に入るので、開くと会話 40 件と記録 60 件が届く。
 */
const MSG_IN = 40, EV_IN = 60;
/** 場面を開く。events は den の記録の数。local が true なら、den の記録を全部、手元（localStorage）に置いてから開く。 */
async function openMessages({ hold = false, init = {}, events = 200, local = false } = {}) {
  const ctx = await browser.newContext({ viewport: { width: 700, height: 800 } });
  const p = await ctx.newPage();
  p.on("pageerror", (error) => errors.push(error.message));
  await p.addInitScript((v) => { for (const [k, x] of Object.entries(v)) window[k] = x; }, init);
  await addStub(p);
  await p.goto(PAGE, { waitUntil: "load" });
  if (hold) await p.evaluate(() => window.__hold(true));
  const low = await p.evaluate(({ events, local }) => {
    const now = Date.now();
    window.__spread(now, events, 60_000, 40, 30 * 60_000);
    const den = JSON.parse(sessionStorage.getItem("__den"));
    if (local) localStorage.setItem("den-events2:den", JSON.stringify(den.events));
    else localStorage.removeItem("den-events2:den");
    return local ? den.events.at(-1).at : now - 100 * 60_000;
  }, { events, local });
  // 場面を作る前に開いたときの呼び出しは数えない（読み直したページで消す）
  await p.evaluate(() => sessionStorage.setItem("__fresh", "true"));
  await p.reload({ waitUntil: "load" });
  await p.waitForSelector("#flow");
  await p.waitForTimeout(300);
  const bubbles =() => p.$$eval("#flow .stream > .msg .bub", (els) => els.map((el) => el.textContent));
  const top = async () => {
    await p.evaluate(() => { document.getElementById("flow").scrollTop = 0; });
    await p.waitForTimeout(400);
  };
  const pill = () => p.$eval(".freshpill .tn", (el) => el.textContent).catch(() => null);
  return { ctx, p, low, bubbles, top, pill };
}

{
  const wrong = [];
  const m = await openMessages();
  const peers = () => m.p.$$eval("#flow .stream > .sep.who", (els) => els.length);
  const evs = () => m.p.$$eval("#flow .stream > .ev", (els) => els.length);
  const pressed = () => m.p.$$eval("#feedMenu .seg [aria-checked=true]", (els) => els.map((el) => el.textContent).join());
  if ((await m.bubbles()).length !== MSG_IN || !(await peers())) wrong.push(`初めの「すべて」で吹き出しと相手の段を出していない: ${(await m.bubbles()).length} ${await peers()}`);
  await m.p.click("#feedPick");
  await m.p.click("#feedTag-talk");
  if ((await m.bubbles()).length || await peers()) wrong.push(`talk を外しても吹き出しか相手の段が残る: ${(await m.bubbles()).length} ${await peers()}`);
  if ((await evs()) !== EV_IN) wrong.push(`talk を外したら出来事が変わった: ${await evs()}`);
  await m.p.click("#feedTag-talk");
  if ((await m.bubbles()).length !== MSG_IN || !(await peers())) wrong.push(`talk を選び直しても吹き出しと相手の段が戻らない: ${(await m.bubbles()).length} ${await peers()}`);
  if ((await pressed()) !== "すべて") wrong.push(`talk を選び直しても「すべて」に戻らない: ${await pressed()}`);
  await m.p.click("#feedMain");
  if ((await pressed()) !== "重要" || (await m.bubbles()).length || await peers()) wrong.push(`「重要」で吹き出しか相手の段が出る: ${await pressed()} ${(await m.bubbles()).length} ${await peers()}`);
  if ((await evs()) !== EV_IN) wrong.push(`「重要」で den の出来事が出ない: ${await evs()}`);
  await m.p.keyboard.press("Escape");
  // 一番下を離れている間に会話が届いても、吹き出しを出していなければバッジに数えない。talk を選ぶと数える
  await m.p.evaluate(() => { const el = document.getElementById("flow"); el.scrollTop = el.scrollHeight / 2; });
  await m.p.waitForTimeout(400);
  await m.p.evaluate(() => { window.__lateMessage(5000); window.__poll(); });
  await m.p.waitForTimeout(400);
  if (await m.pill() !== null) wrong.push(`吹き出しを出していないのに会話を札に数えた: ${await m.pill()}`);
  await m.p.click("#feedPick");
  await m.p.click("#feedTag-talk");
  await m.p.keyboard.press("Escape");
  if (await m.pill() !== "1") wrong.push(`talk を選んだ後に、届いた会話を札に数えていない: ${await m.pill()}`);
  // talk だけを選ぶと吹き出しだけが出る。talk も外すと、隠したものがあるので「選んだタグの記録はありません」
  const none = () => m.p.$eval("#flow > .none", (el) => el.textContent).catch(() => null);
  await m.p.click("#feedPick");
  await m.p.click("#feedAll");
  for (const t of ["important", "alert", "danger", "den", "github", "web", "tool", "claude", "docker", "shell"]) await m.p.click(`#feedTag-${t}`);
  if ((await evs()) || !(await m.bubbles()).length) wrong.push(`talk だけを選んだときに吹き出しだけを出していない: ${await evs()} ${(await m.bubbles()).length}`);
  await m.p.click("#feedTag-talk");
  if ((await none()) !== "選んだタグの記録はありません") wrong.push(`何も選ばないときの文が違う: ${await none()}`);
  report("talk で会話の吹き出しと相手の段を出し入れし、「重要」では出さない。札は、吹き出しを出しているときだけ会話を数える。隠したものがあれば「選んだタグの記録はありません」", wrong);
  await m.ctx.close();
}

// イシューのタブの閉じた PR。直近の 3 件を一覧の上に出し、人が上へスクロールして端に近づいたら 10 件ずつ読み足す
{
  const wrong = [];
  const cctx = await browser.newContext({ viewport: { width: 700, height: 800 } });
  const cp = await cctx.newPage();
  cp.on("pageerror", (error) => errors.push(error.message));
  await addStub(cp);
  await cp.goto(PAGE, { waitUntil: "load" });
  await cp.evaluate(() => { window.__add(5); window.__closed(25); localStorage.setItem("den-tab", "issues"); });
  // ペインのないアドレスで開き直す（アドレスのペインは保存したタブより優先する）
  await cp.goto(PAGE, { waitUntil: "load" });
  await cp.waitForSelector("#wpane .work > li[data-k^='c']");
  await cp.waitForTimeout(300);
  const look = () => cp.evaluate(() => {
    const el = document.getElementById("wpane");
    // 一覧の上端（ヘッダーのバーの下端）
    const tier = el.getBoundingClientRect().top;
    const mark = el.querySelector(".wolder");
    const rows = [...el.querySelectorAll(".work > li")];
    return {
      top: el.scrollTop,
      closed: rows.filter((li) => li.dataset.k.startsWith("c")).map((li) => Number(li.dataset.k.slice(1))),
      firstOpen: rows.findIndex((li) => !li.dataset.k.startsWith("c")),
      // マークの下端の、一覧の上端からの高さ（0 以下なら一覧の上に隠れている）
      mark: mark ? Math.round(mark.getBoundingClientRect().bottom - tier) : null,
      tier: Math.round(tier),
    };
  });
  const closedCalls = async () => (await cp.evaluate(() => window.__calls())).filter((c) => c.tool === "list_work" && c.input.closed_limit !== undefined).map((c) => c.input);
  /** 行 k の画面上の高さ。 */
  const yOf = (k) => cp.evaluate((k) => document.querySelector(`#wpane li[data-k="${k}"]`).getBoundingClientRect().top, k);
  const range = (from, to) => Array.from({ length: from - to + 1 }, (_, i) => to + i);

  // 開いたときは一番上から。閉じた PR の 3 件（古いものが上）、そのすぐ下に今の一覧。
  // 一番上は、一番古い閉じた PR の行が一覧の上端（ヘッダーのバーの下端）に来る位置。マークはその上に隠れる
  let s = await look();
  /** 行 k の、一覧の上端からの高さ。 */
  const belowHead = (k) => cp.evaluate((k) => {
    const tier = document.getElementById("wpane").getBoundingClientRect().top;
    return Math.round(document.querySelector(`#wpane li[data-k="${k}"]`).getBoundingClientRect().top - tier);
  }, k);
  // 初めの位置で、直近の閉じた PR の一番古い行（#4998）が見える高さ（タブを替えて戻ったときも、この高さから見せる）
  const yStart = await belowHead("c4998");
  // 一番上の位置（読み足す前）
  const rest0 = s.top;
  if (s.closed.join() !== "4998,4999,5000") wrong.push(`閉じた PR の 3 件を古い順に並べていない: ${s.closed.join()}`);
  if (s.firstOpen !== 3) wrong.push(`閉じた PR のすぐ下に今の一覧が続かない: ${s.firstOpen}`);
  if (s.mark === null || s.mark > 0) wrong.push(`「前を読み込んでいます」の印が一覧の上に隠れていない: ${s.mark}`);
  if (Math.abs(yStart) > 1 || rest0 <= 0) wrong.push(`開いたときに、一番古い閉じた PR の行が見出しの帯のすぐ下にない: ${yStart}（位置 ${rest0}）`);
  const kinds = await cp.evaluate(() => [...document.querySelectorAll("#wpane li[data-k^='c'] .wrow")].map((a) => `${a.querySelector(".wic").classList[1]}:${[...a.querySelectorAll(".wm > span")].map((x) => x.textContent).join(" ")}:${a.querySelector(":scope > a.ext")?.getAttribute("href")}`));
  if (!/^merged:fix\/4998 · マージ · \d+分:https:\/\/github.com\/example\/den\/pull\/4998$/.test(kinds[0]) || !/^closed:fix\/4999 · 閉じた · \d+分:/.test(kinds[1])) wrong.push(`閉じた PR の行の形が違う: ${kinds.join(" | ")}`);
  if (await cp.$("#wpane li[data-k^='c'] .wsw")) wrong.push("閉じた PR の行をずらせる");
  // 開いた位置のままでは読み足さない
  await cp.waitForTimeout(300);
  if ((await closedCalls()).length) wrong.push(`上へスクロールする前に読み足した: ${JSON.stringify(await closedCalls())}`);

  /** 人が上の端の近くまでスクロールしたら 10 件読み足し、見ていた行は画面の同じ高さのまま。 */
  const scrollUpTo = async (to, want, what) => {
    const k = await cp.evaluate((to) => {
      const el = document.getElementById("wpane");
      el.scrollTop = to;
      const head = el.getBoundingClientRect().top;
      return [...el.querySelectorAll(".work > li")].find((li) => li.getBoundingClientRect().top > head).dataset.k;
    }, to);
    const y = await yOf(k);
    await cp.waitForFunction((n) => document.querySelectorAll("#wpane li[data-k^='c']").length === n, want, { timeout: 3000 }).catch(() => {});
    await cp.waitForTimeout(200);
    const got = await look();
    if (got.closed.join() !== range(5000, 5000 - want + 1).join()) wrong.push(`${what}: 読み足した閉じた PR が違う: ${got.closed.join()}`);
    const y2 = await yOf(k);
    if (Math.abs(y2 - y) > 1) wrong.push(`${what}: 読み足したら見ていた行（${k}）が動いた: ${y} → ${y2}`);
    return got;
  };
  // 1 回目は、上へスクロールして読み始めた後、一覧をちょうど一番上の位置に戻したところへ結果が届く。
  // 一番上へ戻さず、見ていた行の位置を保つ。端から離れるので、続けて読まない
  await cp.evaluate(() => window.__closedHold(true));
  await cp.evaluate(() => { document.getElementById("wpane").scrollTop = 0; });
  await cp.waitForTimeout(200);
  // 上へスクロールすると、隠れていたマークが一覧の上から出てくる
  const up = await cp.evaluate(() => {
    const m = document.querySelector("#wpane .wolder").getBoundingClientRect();
    return Math.round(m.top - document.getElementById("wpane").getBoundingClientRect().top);
  });
  if (up < 0) wrong.push(`上へスクロールしても印が一覧の上から出てこない: ${up}`);
  await cp.evaluate((to) => { document.getElementById("wpane").scrollTop = to; }, rest0);
  await cp.waitForTimeout(200);
  if ((await look()).top !== rest0) wrong.push(`一番上の位置に戻せていない（確かめる場面になっていない）: ${(await look()).top}`);
  const yRest = await yOf("c4998");
  await cp.evaluate(() => window.__closedHold(false));
  await cp.waitForFunction(() => document.querySelectorAll("#wpane li[data-k^='c']").length === 13, null, { timeout: 3000 }).catch(() => {});
  await cp.waitForTimeout(1500);
  s = await look();
  if (s.closed.join() !== range(5000, 4988).join()) wrong.push(`一番上で届いた読み足しが違う: ${s.closed.join()}`);
  if (Math.abs((await yOf("c4998")) - yRest) > 1) wrong.push(`一番上で読み足しが届いたら、見ていた行が動いた: ${yRest} → ${await yOf("c4998")}`);
  let calls = await closedCalls();
  const base = await cp.evaluate(() => JSON.parse(sessionStorage.getItem("__closedBase")));
  if (calls.length !== 1 || calls[0].closed_limit !== 10 || calls[0].closed_before !== base - 3 * 600_000 || calls[0].closed_before_number !== 4998) wrong.push(`読み足しの引数が違う: ${JSON.stringify(calls)}`);
  // 端から離れたら、それ以上は読まない
  await cp.waitForTimeout(300);
  if ((await closedCalls()).length !== 1) wrong.push(`端から離れたのに続けて読み足した: ${(await closedCalls()).length}`);
  if (s.mark === null) wrong.push("続きがあるのに印を消した");
  // 読み足している途中もマークを出し続ける
  await cp.evaluate(() => window.__closedHold(true));
  await cp.evaluate(() => { document.getElementById("wpane").scrollTop = 100; });
  await cp.waitForTimeout(300);
  if ((await look()).mark === null) wrong.push("読み足している途中に印がない");
  await cp.evaluate(() => window.__closedHold(false));
  await cp.waitForFunction(() => document.querySelectorAll("#wpane li[data-k^='c']").length === 23, null, { timeout: 3000 }).catch(() => {});
  await cp.waitForTimeout(200);
  if ((await look()).closed.length !== 23) wrong.push(`2 回目の読み足しが届いていない: ${(await look()).closed.length}`);
  // 最後の 2 件を読んだら、続きがないのでマークを消す。位置は動かない
  s = await scrollUpTo(100, 25, "最後");
  if (s.mark !== null) wrong.push("続きがなくなっても印を消さない");
  calls = await closedCalls();
  await cp.evaluate(() => { document.getElementById("wpane").scrollTop = 0; });
  await cp.waitForTimeout(400);
  if ((await closedCalls()).length !== calls.length) wrong.push("続きがないのに読み足した");
  if ((await look()).top !== 0) wrong.push(`印を消した後の一番上が 0 でない: ${JSON.stringify(await look())}`);
  report("イシューのタブ: 閉じた PR の 3 件を一覧の上に古い順に並べ、開いたときは一番上（一番古い閉じた PR が見出しの帯のすぐ下に来て、印が隠れる位置）から見せる。上へスクロールすると印が見える。人が上の端に近づくと 10 件ずつ読み足して位置を動かさず、続きがなくなると印を消す", wrong);

  // 読み足した後にログのタブへ移ってイシューのタブへ戻ると、読み足した分を残したまま、直近の 3 件が見える初めの位置から見せる
  wrong.length = 0;
  {
    /** ログのタブへ移り、イシューのタブへ戻る。 */
    const backToIssues = async () => {
      await cp.click("#tab-log");
      await cp.waitForTimeout(200);
      await cp.click("#tab-issues");
      await cp.waitForSelector("#wpane .work > li[data-k^='c']");
      await cp.waitForTimeout(300);
    };
    /** 初めの位置か。読み足した閉じた PR（新しいほうから n 件）を残し、直近の閉じた PR の一番古い行（#4998）を、開いたときと同じ高さに見せる。 */
    const atStart = async (n, what) => {
      const s = await look();
      if (s.closed.join() !== range(5000, 5000 - n + 1).join()) wrong.push(`${what}: 読み足した閉じた PR を残していない: ${s.closed.join()}`);
      const y = await belowHead("c4998");
      if (Math.abs(y - yStart) > 1) wrong.push(`${what}: 直近の 3 件が見える初めの位置から見せない（#4998 の高さ ${y}、初めは ${yStart}）`);
      return s;
    };
    /** 上へスクロールすると、残した読み足し分（#4997）を読み直さずにすぐ見せる（スクロールしたその場で見える）。 */
    const keptAbove = async (what) => {
      const seen = await cp.evaluate(() => {
        const el = document.getElementById("wpane");
        el.scrollTop -= 150;
        const r = document.querySelector('#wpane li[data-k="c4997"]')?.getBoundingClientRect();
        return !!r && r.bottom > el.getBoundingClientRect().top && r.top < el.getBoundingClientRect().bottom;
      });
      if (!seen) wrong.push(`${what}: 上へスクロールしても、残した読み足し分（#4997）がすぐ見えない`);
      await cp.waitForTimeout(300);
    };
    /** 止めている間に来た、閉じた PR の読み足し（closed_limit 付きの list_work）。 */
    const heldCalls = async () => (await cp.evaluate(() => window.__held())).filter((c) => c.closed_limit !== undefined);

    // 25 件（続きなし）まで読み足して戻る
    await backToIssues();
    await atStart(25, "25 件まで読み足して戻った後");
    calls = await closedCalls();
    await keptAbove("25 件まで読み足して戻った後");
    if ((await closedCalls()).length !== calls.length) wrong.push("続きがないのに読み足した（戻った後）");

    // 読み直して直近の 3 件から始め、13 件まで読み足して戻る
    await cp.reload({ waitUntil: "load" });
    await cp.waitForSelector("#wpane .work > li[data-k^='c']");
    await cp.waitForTimeout(300);
    if ((await look()).closed.length !== 3 || (await look()).top !== rest0) wrong.push(`読み直した後に直近の 3 件の一番上から始まらない（確かめる場面になっていない）: ${JSON.stringify(await look())}`);
    let had = (await closedCalls()).length;
    await cp.evaluate(() => window.__closedHold(true));
    await cp.evaluate(() => { document.getElementById("wpane").scrollTop = 0; });
    await cp.waitForTimeout(200);
    await cp.evaluate((to) => { document.getElementById("wpane").scrollTop = to; }, rest0);
    await cp.waitForTimeout(200);
    await cp.evaluate(() => window.__closedHold(false));
    await cp.waitForFunction(() => document.querySelectorAll("#wpane li[data-k^='c']").length === 13, null, { timeout: 3000 }).catch(() => {});
    await cp.waitForTimeout(500);
    if ((await look()).closed.length !== 13 || (await closedCalls()).length !== had + 1) wrong.push(`13 件まで読み足せない（確かめる場面になっていない）: ${(await look()).closed.length}`);
    await backToIssues();
    await atStart(13, "13 件まで読み足して戻った後");
    // 戻った位置のままでは読み足さない
    calls = await closedCalls();
    await cp.waitForTimeout(300);
    if ((await closedCalls()).length !== calls.length) wrong.push("戻った位置のまま読み足した");
    await keptAbove("13 件まで読み足して戻った後");
    if ((await closedCalls()).length !== calls.length) wrong.push("上へスクロールして残した分を見せるときに、上の端から遠いのに読み足した");
    // その先は、上の端に近づいたら残した分の続き（#4988 の手前）から読み足す
    had = (await closedCalls()).length;
    await cp.evaluate(() => { document.getElementById("wpane").scrollTop = 0; });
    await cp.waitForFunction(() => document.querySelectorAll("#wpane li[data-k^='c']").length === 23, null, { timeout: 3000 }).catch(() => {});
    await cp.waitForTimeout(500);
    if ((await look()).closed.join() !== range(5000, 4978).join()) wrong.push(`上の端に近づいても、残した分の続きを読み足さない: ${(await look()).closed.join()}`);
    let more = (await closedCalls()).slice(had);
    if (!more.length || more[0].closed_before_number !== 4988 || more[0].closed_before !== base - 13 * 600_000) wrong.push(`残した分の続きから読み足さない: ${JSON.stringify(more)}`);

    // 読み足している途中にタブを替えて戻ったら、読み足した分は戻った一覧に足す（位置は動かさない）。前の読み足しが返るまでは次を読まない
    await backToIssues();
    const s23 = await atStart(23, "23 件まで読み足して戻った後");
    await cp.evaluate(() => { sessionStorage.setItem("__held", "[]"); window.__closedHold(true); });
    await cp.evaluate(() => { document.getElementById("wpane").scrollTop = 0; });
    const started = await cp.waitForFunction(() => window.__held().some((c) => c.closed_limit !== undefined), null, { timeout: 3000 }).then(() => true, () => false);
    if (!started || (await heldCalls()).length !== 1) wrong.push(`タブを替える前に読み足しが始まらない（確かめる場面になっていない）: ${(await heldCalls()).length}`);
    await backToIssues();
    await atStart(23, "読み足している途中に替えて戻った後");
    await cp.evaluate(() => { document.getElementById("wpane").scrollTop = 0; });
    await cp.waitForTimeout(300);
    if ((await heldCalls()).length !== 1) wrong.push(`前の読み足しが返る前に次を読んだ: ${(await heldCalls()).length}`);
    await cp.evaluate((top) => { document.getElementById("wpane").scrollTop = top; }, s23.top);
    await cp.waitForTimeout(300);
    const y = await yOf("c4998");
    await cp.evaluate(() => window.__closedHold(false));
    await cp.waitForFunction(() => document.querySelectorAll("#wpane li[data-k^='c']").length === 25, null, { timeout: 3000 }).catch(() => {});
    await cp.waitForTimeout(500);
    if ((await look()).closed.join() !== range(5000, 4976).join()) wrong.push(`替える前に始めた読み足しの結果を足さない: ${(await look()).closed.join()}`);
    if (Math.abs((await yOf("c4998")) - y) > 1) wrong.push(`替える前に始めた読み足しが届いたら、見ていた行が動いた: ${y} → ${await yOf("c4998")}`);
    more = (await heldCalls());
    if (more.length !== 1 || more[0].closed_before_number !== 4978) wrong.push(`替える前に始めた読み足しの引数が違う: ${JSON.stringify(more)}`);
  }
  report("イシューのタブ: 閉じた PR を読み足した後にタブを替えて戻ると、読み足した分を残して直近の 3 件が見える初めの位置から見せ、上へスクロールすると残した分をすぐ見せ、その先を読み足す", wrong);
  await cctx.close();
}
// イシューのタブのマージ権。作業中の行を左へずらすと右にボタンが出て、押すと受け持ちの人格に set_merge を呼ぶ
{
  const wrong = [];
  // #1〜#8 は den の作業中（一番上に固定した枠）。8 行が枠に収まる高さにする
  const sctx = await browser.newContext({ viewport: { width: 360, height: 1100 } });
  const sp = await sctx.newPage();
  sp.on("pageerror", (error) => errors.push(error.message));
  await addStub(sp);
  await sp.goto(PAGE, { waitUntil: "load" });
  // 調査担当が #3 を持つ
  await sp.evaluate(() => { window.__issues(8); window.__queueSet({ den: [1, 2, 3, 4, 5, 6, 7, 8] }); window.__merge("den--調査担当", { mode: "issues", issues: [3] }); localStorage.setItem("den-tab", "issues"); });
  await sp.goto(PAGE, { waitUntil: "load" });
  await sp.waitForSelector("#wmine .wsw[data-swipe='8']");
  await sp.waitForTimeout(200);
  const SW = (n) => `#wmine .wsw[data-swipe="${n}"]`;
  /** ボタン 1 つ（104px）を超える量。 */
  const PAST_HALF = 150;
  /** 行 n を左へ dx だけずらして離す（マウス）。 */
  const drag = async (n, dx) => {
    const box = await sp.locator(`${SW(n)} > .wslide`).boundingBox();
    const y = box.y + box.height / 2, x = box.x + box.width - 20;
    await sp.mouse.move(x, y);
    await sp.mouse.down();
    const steps = 6;
    for (let i = 1; i <= steps; i++) await sp.mouse.move(x - (dx * i) / steps, y);
    await sp.mouse.up();
    await sp.waitForTimeout(260);
  };
  const row = (n) => sp.evaluate((sel) => {
    const w = document.querySelector(sel);
    const b = w.querySelector(".wswb[data-swipe-act]");
    const badge = window.__who(w);
    return {
      open: w.classList.contains("open"),
      shift: Math.round(w.querySelector(".wslide").getBoundingClientRect().left - w.getBoundingClientRect().left),
      style: w.querySelector(".wslide").getAttribute("style") ?? "",
      kind: ["add", "remove", "take"].find((k) => b.classList.contains(k)),
      label: b.textContent.trim(),
      disabled: b.getAttribute("aria-disabled") === "true",
      badge,
    };
  }, SW(n));
  // 1 列のイシューのタブでは、マージ権はヘッダーのバーの「⚿ なし ⌄」のメニュー（閉じていても項目は描いてある）
  const mode = () => sp.evaluate(() => document.querySelector("#mergeMenu [aria-checked='true']")?.dataset.mergeMode);
  const merges = async () => (await sp.evaluate(() => window.__calls())).filter((c) => c.tool === "set_merge").map((c) => c.input);
  const settleSwipe = () => sp.waitForFunction(() => !document.querySelector(".wswb[aria-busy='true']") && !document.querySelector("#mergePick[aria-busy], .mseg[aria-busy]"));

  // バッジ: ほかの担当（調査担当）が持つ #3 は「🦊 / 調査担当 🔑」
  let s = await row(3);
  if (s.badge !== "🦊 / 調査担当 🔑") wrong.push(`ほかの担当の札が違う: ${s.badge}`);
  // 半分に届かずに離すと戻る（ずらしている間の style も消える）
  await drag(1, 40);
  s = await row(1);
  if (s.open || s.shift !== 0 || s.style) wrong.push(`半分に届かずに離しても戻らない: ${JSON.stringify(s)}`);
  // 半分を超えて離すと開いたまま止まり、右に「マージ権」のボタンだけが出る
  await drag(1, PAST_HALF);
  s = await row(1);
  if (!s.open || s.shift !== -104) wrong.push(`ずらしても開かない: ${JSON.stringify(s)}`);
  if (s.kind !== "add" || s.label !== "マージ権") wrong.push(`誰も持っていない issue のボタンが違う: ${s.kind} ${s.label}`);
  // 縦に動かしたときは、ずらさない（離すのは行の外。行の中で離すと、行を押したことになってイシューの詳細に替わる）
  {
    const box = await sp.locator(`${SW(4)} > .wslide`).boundingBox();
    await sp.mouse.move(box.x + box.width - 20, box.y + 5);
    await sp.mouse.down();
    await sp.mouse.move(box.x + box.width - 26, box.y + box.height + 30, { steps: 4 });
    await sp.mouse.up();
    await sp.waitForTimeout(100);
    if ((await row(4)).open || (await row(4)).style) wrong.push("縦に動かしても行をずらした");
  }
  // ほかの行を開くと、開いていた行は戻る
  await drag(2, PAST_HALF);
  if ((await row(1)).open || !(await row(2)).open) wrong.push(`ほかの行を開いても前の行が戻らない: ${(await row(1)).open} ${(await row(2)).open}`);

  // 「なし」から付ける: その issue だけの「イシュー」にする。押している間はボタンを押せず、終わったら行を戻す
  await sp.evaluate(() => window.__mergeDelay(300));
  await sp.click(`${SW(2)} .wswb[data-swipe-act]`);
  s = await row(2);
  if (!s.disabled) wrong.push("押している間にボタンを押せる");
  // 押している間は、ほかの行のボタンと、マージ権のメニューの項目も押せない
  const lockedNow = await sp.evaluate(() => ({
    rows: [...document.querySelectorAll("#wmine .wswb[data-swipe-act]")].every((b) => b.getAttribute("aria-disabled") === "true"),
    modes: [...document.querySelectorAll("#mergeMenu [data-merge-mode]")].every((b) => b.getAttribute("aria-disabled") === "true"),
  }));
  if (!lockedNow.rows || !lockedNow.modes) wrong.push(`押している間に、ほかの行のボタンか切り替えを押せる: ${JSON.stringify(lockedNow)}`);
  await settleSwipe();
  s = await row(2);
  if (JSON.stringify(await merges()) !== JSON.stringify([{ id: "den", add_issue: 2 }])) wrong.push(`「なし」から付けたときの送り方が違う: ${JSON.stringify(await merges())}`);
  if (s.open || s.disabled || s.badge !== "🦊 den 🔑") wrong.push(`付けた後の行が違う: ${JSON.stringify(s)}`);
  if ((await mode()) !== "issues") wrong.push(`付けた後の切り替えが「イシュー」でない: ${await mode()}`);
  await sp.evaluate(() => window.__mergeDelay(0));
  // 持っている issue は「外す」。0 件になったら「なし」に戻る
  await drag(2, PAST_HALF);
  s = await row(2);
  if (s.kind !== "remove" || s.label !== "外す") wrong.push(`この人格の issue のボタンが違う: ${s.kind} ${s.label}`);
  await sp.click(`${SW(2)} .wswb[data-swipe-act]`);
  await settleSwipe();
  if (JSON.stringify((await merges()).at(-1)) !== JSON.stringify({ id: "den", remove_issue: 2 })) wrong.push(`外すときの送り方が違う: ${JSON.stringify((await merges()).at(-1))}`);
  if ((await row(2)).badge !== null || (await mode()) !== "none") wrong.push(`外した後に札が残るか「なし」に戻らない: ${(await row(2)).badge} ${await mode()}`);
  // ほかの担当の issue は「引き継ぐ」。自分に足してから、相手から外す
  await drag(3, PAST_HALF);
  s = await row(3);
  if (s.kind !== "take" || s.label !== "引き継ぐ") wrong.push(`ほかの担当の issue のボタンが違う: ${s.kind} ${s.label}`);
  const before = (await merges()).length;
  await sp.click(`${SW(3)} .wswb[data-swipe-act]`);
  await settleSwipe();
  const took = (await merges()).slice(before);
  if (JSON.stringify(took) !== JSON.stringify([{ id: "den", add_issue: 3 }, { id: "den--調査担当", remove_issue: 3 }])) wrong.push(`引き継ぐときの送り方が違う: ${JSON.stringify(took)}`);
  if ((await row(3)).badge !== "🦊 den 🔑" || (await row(3)).open) wrong.push(`引き継いだ後の行が違う: ${JSON.stringify(await row(3))}`);
  if (JSON.stringify(await sp.evaluate(() => JSON.parse(sessionStorage.getItem("__merges"))["den--調査担当"].mode)) !== '"none"') wrong.push("引き継いだ後も相手に残っている");
  // 持っている issue がほかにもあれば、外しても「イシュー」のまま。足し外しは den の今の値に対して行う（コンソールの知らない #9 を消さない）
  await sp.evaluate(() => window.__merge("den", { mode: "issues", issues: [3, 9] }));
  await drag(5, PAST_HALF);
  await sp.click(`${SW(5)} .wswb[data-swipe-act]`);
  await settleSwipe();
  if (JSON.stringify((await merges()).at(-1)) !== JSON.stringify({ id: "den", add_issue: 5 })) wrong.push(`「イシュー」に足すときの送り方が違う: ${JSON.stringify((await merges()).at(-1))}`);
  await drag(5, PAST_HALF);
  await sp.click(`${SW(5)} .wswb[data-swipe-act]`);
  await settleSwipe();
  const kept = await sp.evaluate(() => JSON.parse(sessionStorage.getItem("__merges")).den);
  if (JSON.stringify((await merges()).at(-1)) !== JSON.stringify({ id: "den", remove_issue: 5 }) || kept.mode !== "issues" || kept.issues.join() !== "3,9") wrong.push(`ほかに残るときの外し方が違う: ${JSON.stringify((await merges()).at(-1))} ${JSON.stringify(kept)}`);
  if ((await mode()) !== "issues") wrong.push(`ほかに残るのに「イシュー」でなくなった: ${await mode()}`);
  // 「すべて」から付けると、その 1 件だけの「イシュー」に変わる。「すべて」の人格の issue にはバッジを付けない
  await sp.evaluate(() => { window.__merge("den", { mode: "all", issues: [] }); window.__poll(); });
  await sp.waitForFunction(() => document.querySelector("#mergeMenu [aria-checked='true']")?.dataset.mergeMode === "all");
  if (await sp.$(".wwho")) wrong.push("「すべて」の人格の issue に札を付けた");
  await drag(6, PAST_HALF);
  if ((await row(6)).kind !== "add") wrong.push(`「すべて」のときのボタンが「マージ権」でない: ${(await row(6)).kind}`);
  await sp.click(`${SW(6)} .wswb[data-swipe-act]`);
  await settleSwipe();
  const fromAll = await sp.evaluate(() => JSON.parse(sessionStorage.getItem("__merges")).den);
  if (JSON.stringify((await merges()).at(-1)) !== JSON.stringify({ id: "den", add_issue: 6 }) || fromAll.mode !== "issues" || fromAll.issues.join() !== "6") wrong.push(`「すべて」から付けたときが違う: ${JSON.stringify((await merges()).at(-1))} ${JSON.stringify(fromAll)}`);
  if ((await mode()) !== "issues") wrong.push(`「すべて」から付けた後の切り替えが「イシュー」でない: ${await mode()}`);
  // 失敗したら通知だけを出し（イシューのペインの見出しの下には出さない）、バッジは今の値のまま。行は戻す
  await sp.evaluate(() => window.__mergeFail(true));
  await drag(7, PAST_HALF);
  await sp.click(`${SW(7)} .wswb[data-swipe-act]`);
  await settleSwipe();
  await sp.waitForSelector("#toasts .toast", { timeout: 2000 }).catch(() => wrong.push("失敗しても知らせを出さない"));
  s = await row(7);
  if (s.badge !== null || s.open) wrong.push(`失敗した後の行が違う: ${JSON.stringify(s)}`);
  if ((await mode()) !== "issues" || (await row(6)).badge !== "🦊 den 🔑") wrong.push("失敗した後にマージ権が今の値のままでない");
  if (await sp.$(".merr")) wrong.push("ずらしたボタンの失敗を、イシューの面の見出しの下にも出した");
  // 引き継ぐで相手から外すのに失敗したら、自分には足したまま、「#8 は 🦊 調査担当 にも残っています」と知らせる
  await sp.evaluate(() => { window.__mergeFail("den--調査担当"); window.__merge("den--調査担当", { mode: "issues", issues: [8] }); window.__poll(); });
  await sp.waitForFunction(() => document.querySelector('#wmine .wsw[data-swipe="8"] .wswb.take'));
  const toastsBefore = await sp.evaluate(() => [...document.querySelectorAll("#toasts .toast")].map((t) => t.textContent));
  await drag(8, PAST_HALF);
  const tb = (await merges()).length;
  await sp.click(`${SW(8)} .wswb[data-swipe-act]`);
  await settleSwipe();
  const tried = (await merges()).slice(tb);
  if (JSON.stringify(tried) !== JSON.stringify([{ id: "den", add_issue: 8 }, { id: "den--調査担当", remove_issue: 8 }])) wrong.push(`引き継ぎに失敗したときの送り方が違う: ${JSON.stringify(tried)}`);
  await sp.waitForFunction((was) => [...document.querySelectorAll("#toasts .toast")].some((t) => !was.includes(t.textContent) && t.textContent === "#8 は 🦊 調査担当 にも残っています"), toastsBefore, { timeout: 2000 })
    .catch(async () => wrong.push(`相手から外せなかった知らせが違う: ${JSON.stringify(await sp.evaluate(() => [...document.querySelectorAll("#toasts .toast")].map((t) => t.textContent)))}`));
  // 両方に残るので、バッジも両方に出す（表示中の人格が先）
  if ((await row(8)).badge !== "🦊 den 🔑, 🦊 / 調査担当 🔑") wrong.push(`相手から外せなくても、自分には足したままにする: ${(await row(8)).badge}`);
  await sp.evaluate(() => window.__mergeFail(false));
  // ずらした直後でも、その行を押せば（次の pointerdown で捨てるフラグを消す）開いた行が戻る
  await drag(1, PAST_HALF);
  await sp.click(`${SW(1)} > .wslide`);
  await sp.waitForTimeout(260);
  if ((await row(1)).open) wrong.push("ずらした直後に開いた行を押しても戻らない");
  // キー（Tab）でボタンにフォーカスが来たら開き、フォーカスが行から外れたら閉じる。
  // 手前の行（イシューの詳細に出すボタン）にはスクリプトでフォーカスを置き、Tab で移る（この一覧の行には ↗ のリンクがないので、次はこの行のマージ権のボタン）。
  // 初めはマウスで触った後なので、置いたフォーカスは :focus-visible にならず、行は開かない
  const tabToMerge = async (n, check) => {
    await sp.focus(`${SW(n - 1)} [data-issue]`);
    await sp.waitForTimeout(50);
    if (check && (await row(n - 1)).open) wrong.push("マウスで触った後にスクリプトで置いた（:focus-visible でない）フォーカスで行が開いた");
    await sp.keyboard.press("Tab");
    await sp.waitForTimeout(50);
    if ((await sp.evaluate(() => document.activeElement?.id)) !== `msw-${n}`) wrong.push(`Tab でマージ権のボタンに移らない: ${await sp.evaluate(() => document.activeElement?.id)}`);
  };
  await tabToMerge(4, true);
  if (!(await row(4)).open) wrong.push("キーでボタンにフォーカスしても行が開かない");
  await sp.evaluate(() => document.activeElement.blur());
  await sp.waitForTimeout(50);
  if ((await row(4)).open) wrong.push("フォーカスが行から外れても閉じない");
  // キーで押したときは、終わった後も行を開いたままにし、フォーカスは新しい内容のボタンに残る
  await tabToMerge(4);
  await sp.keyboard.press("Enter");
  await settleSwipe();
  await sp.waitForTimeout(50);
  s = await row(4);
  const kf = await sp.evaluate(() => document.activeElement?.id);
  if (!s.open || s.kind !== "remove" || kf !== "msw-4") wrong.push(`キーで押した後の行かフォーカスが違う: ${JSON.stringify(s)} ${kf}`);
  if (JSON.stringify((await merges()).at(-1)) !== JSON.stringify({ id: "den", add_issue: 4 })) wrong.push(`キーで押したときの送り方が違う: ${JSON.stringify((await merges()).at(-1))}`);
  report("イシューのタブ: 作業中の行を左へずらすとマージ権のボタンが出る（半分に届かないと戻る、ほかの行を開くと戻る、フォーカスで開いて外れると閉じる）。「マージ権」「外す」「引き継ぐ」が set_merge の add_issue・remove_issue を正しく呼び（引き継ぐは自分に足してから相手から外す）、「なし」「すべて」から付けると「イシュー」に変わり、0 件で「なし」に戻る。失敗は知らせだけに出し、相手から外せなければ両方に残ると知らせる", wrong);

  // タッチ（pointerType: touch）でずらす。横に動かすとずらし、縦に動かすと一覧をスクロールする
  const twrong = [];
  const tctx = await browser.newContext({ viewport: { width: 360, height: 800 }, hasTouch: true, isMobile: true });
  const tp = await tctx.newPage();
  tp.on("pageerror", (error) => errors.push(error.message));
  await addStub(tp);
  await tp.goto(PAGE, { waitUntil: "load" });
  // #2 は調査担当の作業中（一覧の中の、ほかの人格のまとまり）。ずらすとマージ権のボタンが出る
  await tp.evaluate(() => { window.__issues(20); window.__queueSet({ "den--調査担当": [2] }); localStorage.setItem("den-tab", "issues"); });
  await tp.goto(PAGE, { waitUntil: "load" });
  await tp.waitForSelector("#wpane .wsw[data-swipe='20']");
  await tp.waitForTimeout(200);
  await tp.evaluate(() => {
    window.__ptypes = [];
    document.addEventListener("pointermove", (e) => window.__ptypes.push(e.pointerType), true);
  });
  const cdp = await tctx.newCDPSession(tp);
  const touch = async (n, dx, dy) => {
    const box = await tp.locator(`#wpane .wsw[data-swipe="${n}"] > .wslide`).boundingBox();
    const x = box.x + box.width - 30, y = box.y + box.height / 2;
    await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] });
    for (let i = 1; i <= 8; i++) await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: x - (dx * i) / 8, y: y - (dy * i) / 8 }] });
    await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    await tp.waitForTimeout(300);
  };
  const topen = (n) => tp.evaluate((n) => document.querySelector(`#wpane .wsw[data-swipe="${n}"]`).classList.contains("open"), n);
  await touch(2, PAST_HALF, 0);
  if (!(await topen(2))) twrong.push("指で横にずらしても開かない");
  if (!(await tp.evaluate(() => window.__ptypes.includes("touch")))) twrong.push("pointerType が touch でない");
  await touch(3, 30, 0);
  if (await topen(3)) twrong.push("指で半分に届かずに離しても戻らない");
  await touch(3, PAST_HALF, 0);
  if (!(await topen(3)) || (await topen(2))) twrong.push("指でほかの行を開いても前の行が戻らない");
  // 縦に動かすとブラウザがスクロールを引き取り（pointercancel）、行はずらさない。行の touch-action は縦のスクロールを許す（pan-y）。
  // ヘッドレスの Chromium は合成した指の動きで実際にはスクロールしないので、スクロールの量は見ない
  await tp.evaluate(() => {
    window.__cancels = 0;
    document.addEventListener("pointercancel", () => window.__cancels++, true);
  });
  await touch(5, 4, -160);
  if (await topen(5)) twrong.push("指で縦に動かしても行をずらした");
  if (!(await tp.evaluate(() => window.__cancels))) twrong.push("指で縦に動かしても、ブラウザがスクロールを引き取らない（pointercancel が来ない）");
  if ((await tp.evaluate(() => getComputedStyle(document.querySelector("#wpane .wslide")).touchAction)) !== "pan-y") twrong.push("行の touch-action が pan-y でない");
  if (await tp.evaluate(() => [...document.querySelectorAll("#wpane .wslide")].some((s) => s.getAttribute("style")))) twrong.push("ずらし終えても行の style が残る");
  // 指でずらしてマージ権を付けると、行は閉じ、押したボタンのフォーカスも外れる。ウィンドウを離れて戻っても（blur と focus）、行は開かない
  await touch(2, PAST_HALF, 0);
  await tp.evaluate(() => {
    window.__btnfocus = 0;
    document.addEventListener("focusin", (e) => { if (e.target.id === "msw-2") window.__btnfocus++; }, true);
  });
  await tp.tap(`#wpane .wsw[data-swipe="2"] .wswb[data-swipe-act]`);
  await tp.waitForFunction(() => !document.querySelector("#wpane .wswb[aria-busy='true']"));
  await tp.waitForTimeout(300);
  const tapped = await tp.evaluate(() => ({ btnfocus: window.__btnfocus, focused: document.activeElement?.id ?? null, inRow: !!document.activeElement?.closest(".wsw"), open: document.querySelector('#wpane .wsw[data-swipe="2"]').classList.contains("open") }));
  if (!tapped.btnfocus) twrong.push(`（確かめの用意）指で押してもボタンにフォーカスが来ない: ${JSON.stringify(tapped)}`);
  if (tapped.open) twrong.push(`指で押してマージ権を付けた後に行が閉じない: ${JSON.stringify(tapped)}`);
  if (tapped.inRow) twrong.push(`指で押してマージ権を付けた後も、行のボタンにフォーカスが残る: ${JSON.stringify(tapped)}`);
  // ヘッドレスの Chromium ではウィンドウのフォーカスが本当には動かないので、ウィンドウを離れて戻ったときにブラウザが出すイベントを同じ順に出す。
  // 戻ったときは、フォーカスのある要素に focus と focusin が来る
  await tp.evaluate(() => {
    const b = document.activeElement;
    b.dispatchEvent(new FocusEvent("blur", { relatedTarget: null }));
    b.dispatchEvent(new FocusEvent("focusout", { bubbles: true, relatedTarget: null }));
    window.dispatchEvent(new FocusEvent("blur"));
  });
  await tp.waitForTimeout(100);
  await tp.evaluate(() => {
    const b = document.activeElement;
    window.dispatchEvent(new FocusEvent("focus"));
    b.dispatchEvent(new FocusEvent("focus", { relatedTarget: null }));
    b.dispatchEvent(new FocusEvent("focusin", { bubbles: true, relatedTarget: null }));
  });
  await tp.waitForTimeout(300);
  const back = await tp.evaluate(() => ({ open: document.querySelector('#wpane .wsw[data-swipe="2"]').classList.contains("open") }));
  if (back.open) twrong.push("指で押してマージ権を付けた後、窓を離れて戻ると行が開いた");
  report("イシューのタブ: 指（pointerType: touch）で横に動かすと行をずらし、半分に届かなければ戻し、ほかの行を開くと前の行を戻す。縦に動かすと一覧をスクロールする。指で押してマージ権を付けた後、窓を離れて戻っても行は開かない", twrong);
  await tctx.close();
  await sctx.close();
}

// イシューのタブの「要検討」。行をずらして「要検討」を押すと一覧の下のまとまりへ移る。入れ子の PR も一緒に動く。要検討の行の「検討」は request_review を呼び、行はそのまま
{
  const wrong = [];
  const lctx = await browser.newContext({ viewport: { width: 360, height: 800 } });
  const lp = await lctx.newPage();
  lp.on("pageerror", (error) => errors.push(error.message));
  await addStub(lp);
  await lp.goto(PAGE, { waitUntil: "load" });
  // #4 にフラグがあり、PR #90 が #2 を閉じる
  await lp.evaluate(() => { window.__issues(5); window.__laterSet([4]); window.__closing({ 90: 2 }); localStorage.setItem("den-tab", "issues"); });
  await lp.goto(PAGE, { waitUntil: "load" });
  await lp.waitForSelector("#wpane .wsw[data-swipe='5']");
  await lp.waitForTimeout(200);
  const SW = (n) => `#wpane .wsw[data-swipe="${n}"]`;
  const drag = async (n) => {
    const box = await lp.locator(`${SW(n)} > .wslide`).boundingBox();
    const y = box.y + box.height / 2, x = box.x + box.width - 20;
    await lp.mouse.move(x, y);
    await lp.mouse.down();
    for (let i = 1; i <= 6; i++) await lp.mouse.move(x - (150 * i) / 6, y);
    await lp.mouse.up();
    await lp.waitForTimeout(260);
  };
  /** 一覧の行の並び。フラグのある行には * を付ける。見出しは「later:<文>」。 */
  const look = () => lp.evaluate(() => [...document.querySelectorAll("#wpane .work > li")].map((li) => li.dataset.k === "later" ? `later:${li.textContent.trim()}` : `${li.dataset.k}${li.classList.contains("later") ? "*" : ""}`).join(" "));
  const row = (n) => lp.evaluate((sel) => {
    const w = document.querySelector(sel);
    const b = w.querySelector("[data-later-act], [data-review-act]");
    const cs = getComputedStyle(b);
    return {
      open: w.classList.contains("open"),
      shift: Math.round(w.querySelector(".wslide").getBoundingClientRect().left - w.getBoundingClientRect().left),
      kind: ["later", "review"].find((k) => b.classList.contains(k)),
      label: b.textContent.trim(),
      said: b.getAttribute("aria-label"),
      colors: { bg: cs.backgroundColor, fg: cs.color },
      disabled: b.getAttribute("aria-disabled") === "true",
      badges: [...w.querySelectorAll(".wkey, .wwho")].map((x) => (x.classList.contains("wlater") ? "要検討" : "who")),
      // 行の内容（イシューの詳細に出すボタン）を薄くする
      dim: getComputedStyle(w.querySelector(".wopen")).opacity,
      slide: getComputedStyle(w.querySelector(".wslide")).opacity,
      nested: [...w.closest("li").querySelectorAll(".wprs > li")].map((li) => li.dataset.k),
    };
  }, SW(n));
  const callsOf = async (tool) => (await lp.evaluate(() => window.__calls())).filter((c) => c.tool === tool).map((c) => c.input);
  const laters = () => callsOf("set_later");
  const settle = () => lp.waitForFunction(() => !document.querySelector("#wpane [data-later-act][aria-busy='true'], #wpane [data-review-act][aria-busy='true']"));
  /** 通知に text が出るのを待つ。出なければ wrong に積む。 */
  const toastSays = (text, what) => lp.waitForFunction((t) => [...document.querySelectorAll("#toasts .toast")].some((x) => x.textContent === t), text, { timeout: 2000 })
    .catch(async () => wrong.push(`${what}: ${JSON.stringify(await lp.evaluate(() => [...document.querySelectorAll("#toasts .toast")].map((t) => t.textContent)))}`));
  /** den のフラグを list にして、コンソールに送る（Ready に戻すのは人格の set_later(false)）。 */
  const denLater = async (list, rev) => {
    await lp.evaluate(([l, r]) => { window.__laterSet(l); window.__rev(r); window.__poll(); }, [list, rev]);
    await lp.waitForTimeout(300);
  };
  const rgb = (name) => lp.evaluate((v) => { const d = document.createElement("div"); d.style.color = getComputedStyle(document.documentElement).getPropertyValue(v).trim(); document.body.append(d); const c = getComputedStyle(d).color; d.remove(); return c; }, name);

  // フラグのある #4 は、見出し「要検討（1）」の下にまとめ、バッジを出す（内容は薄くしない）
  let order = await look();
  if (order !== "now i1 i2 i3 i5 later:要検討（1） i4*") wrong.push(`初めの並びが違う: ${order}`);
  let s = await row(4);
  if (s.badges.join() !== "要検討" || s.dim !== "1" || s.slide !== "1") wrong.push(`印のある行の見た目が違う: ${JSON.stringify(s)}`);
  if ((await row(1)).badges.length || (await row(1)).dim !== "1") wrong.push(`印のない行に札が出るか薄い: ${JSON.stringify(await row(1))}`);
  if ((await row(2)).nested.join() !== "p90") wrong.push(`#2 の下に PR #90 がない: ${(await row(2)).nested.join()}`);
  // ずらすと 2 つのボタン（合わせて 208px）が出る。フラグがなければ「要検討」（--warn-soft の地に --warn の字）
  await drag(2);
  s = await row(2);
  if (!s.open || s.shift !== -208 || s.kind !== "later" || s.label !== "要検討" || s.said !== "#2 を要検討にする") wrong.push(`ずらした行のボタンが違う: ${JSON.stringify(s)}`);
  if (s.colors.bg !== (await rgb("--warn-soft")) || s.colors.fg !== (await rgb("--warn"))) wrong.push(`「要検討」の色が違う: ${JSON.stringify(s.colors)}`);
  // 「要検討」を押すと、レスポンスを待たずに下のまとまりへ移り（入れ子の PR も一緒に）、押している間はボタンを押せない
  await lp.evaluate(() => window.__laterDelay(300));
  await lp.click(`${SW(2)} [data-later-act]`);
  order = await look();
  if (order !== "now i1 i3 i5 later:要検討（2） i2* i4*") wrong.push(`「要検討」を押した直後の並びが違う: ${order}`);
  if (!(await row(2)).disabled) wrong.push("押している間に「要検討」の行のボタンを押せる");
  await settle();
  await lp.waitForTimeout(100);
  if (JSON.stringify(await laters()) !== JSON.stringify([{ repo: "den", issue: 2, later: true }])) wrong.push(`set_later の送り方が違う: ${JSON.stringify(await laters())}`);
  s = await row(2);
  order = await look();
  if (order !== "now i1 i3 i5 later:要検討（2） i2* i4*" || s.open || s.badges.join() !== "要検討" || s.nested.join() !== "p90") wrong.push(`「要検討」の後が違う: ${order} ${JSON.stringify(s)}`);
  if (await lp.evaluate(() => !!document.activeElement?.closest(".wsw"))) wrong.push(`マウスで「要検討」を押した後も、行のボタンにフォーカスが残る: ${await lp.evaluate(() => document.activeElement?.id)}`);
  // フラグがあれば「検討」（--warn の地に --on-accent の字）だけ。押すと request_review を呼び、行はそのまま。頼んだ人格を知らせる
  await drag(2);
  s = await row(2);
  if (!s.open || s.shift !== -104 || s.kind !== "review" || s.label !== "検討" || s.said !== "#2 の検討を頼む") wrong.push(`印のある行のボタンが違う: ${JSON.stringify(s)}`);
  if (s.colors.bg !== (await rgb("--warn")) || s.colors.fg !== (await rgb("--on-accent"))) wrong.push(`「検討」の色が違う: ${JSON.stringify(s.colors)}`);
  await lp.click(`${SW(2)} [data-review-act]`);
  if (!(await row(4)).disabled) wrong.push("「検討」を押している間に、ほかの行のボタンを押せる");
  await settle();
  await lp.waitForTimeout(100);
  if (JSON.stringify(await callsOf("request_review")) !== JSON.stringify([{ repo: "den", issue: 2 }])) wrong.push(`request_review の送り方が違う: ${JSON.stringify(await callsOf("request_review"))}`);
  await toastSays("#2 の検討を den/デザイン に頼みました", "頼んだ知らせが違う");
  s = await row(2);
  if ((order = await look()) !== "now i1 i3 i5 later:要検討（2） i2* i4*" || s.open || (await laters()).length !== 1) wrong.push(`「検討」の後が違う: ${order} ${JSON.stringify(s)}`);
  if (await lp.evaluate(() => !!document.activeElement?.closest(".wsw"))) wrong.push("マウスで「検討」を押した後も、行のボタンにフォーカスが残る");
  // 頼めなければ理由を知らせる
  await lp.evaluate(() => window.__laterFail(true));
  await drag(4);
  await lp.click(`${SW(4)} [data-review-act]`);
  await settle();
  await toastSays("検討を頼めません（試し）", "頼めなかった知らせが違う");
  if ((order = await look()) !== "now i1 i3 i5 later:要検討（2） i2* i4*" || (await row(4)).open) wrong.push(`頼めなかった後が違う: ${order} ${JSON.stringify(await row(4))}`);
  await lp.evaluate(() => window.__laterFail(false));
  await lp.evaluate(() => window.__laterDelay(0));
  // 人格が Ready にしたら（den が送る）元の位置へ戻り、まとまりが空になれば見出しもなくなる
  await denLater([4], 10);
  if ((order = await look()) !== "now i1 i2 i3 i5 later:要検討（1） i4*") wrong.push(`Ready に戻った後の並びが違う: ${order}`);
  await denLater([], 11);
  if ((order = await look()) !== "now i1 i2 i3 i4 i5") wrong.push(`まとまりが空になっても見出しが残る: ${order}`);
  // 呼んでいる間に別の行を開いたら、終わってもその行は開いたまま
  await lp.evaluate(() => window.__laterDelay(400));
  await drag(1);
  await lp.click(`${SW(1)} [data-later-act]`);
  await drag(5);
  await settle();
  await lp.waitForTimeout(100);
  if (!(await row(5)).open || (await row(1)).open) wrong.push(`呼んでいる間に開いた別の行が、終わったら閉じた: ${(await row(5)).open} ${(await row(1)).open}`);
  await lp.evaluate(() => window.__laterDelay(0));
  await denLater([], 20);
  if ((order = await look()) !== "now i1 i2 i3 i4 i5") wrong.push(`Ready に戻した後の並びが違う: ${order}`);
  // 失敗したら元に戻し、通知を出す
  await lp.evaluate(() => window.__laterFail(true));
  await drag(1);
  await lp.click(`${SW(1)} [data-later-act]`);
  await settle();
  await toastSays("「要検討」を変えられません（試し）", "失敗しても知らせを出さない");
  if ((order = await look()) !== "now i1 i2 i3 i4 i5" || (await row(1)).open) wrong.push(`失敗した後が違う: ${order} ${JSON.stringify(await row(1))}`);
  await lp.evaluate(() => window.__laterFail(false));
  // キーで押したときは、フォーカスを同じ位置の「検討」に置かない（行のリンクに置き、リンクのない行では行の外へ出す）。続けて Enter を押しても頼まない。終わったら行を閉じる
  const reviews = (await callsOf("request_review")).length;
  /** フォーカスが #n の行のボタンにあるか。 */
  const onButton = (n) => lp.evaluate((sel) => !!document.activeElement?.closest(`${sel} > .wswb`), SW(n));
  await lp.evaluate(() => window.__laterDelay(300));
  await lp.focus(`${SW(3)} [data-later-act]`);
  await lp.keyboard.press("Enter");
  await lp.waitForTimeout(100);
  const mid = { button: await onButton(3), order: await look() };
  if (mid.button || mid.order !== "now i1 i2 i4 i5 later:要検討（1） i3*") wrong.push(`キーで押して移る間が違う: ${JSON.stringify(mid)}`);
  await lp.keyboard.press("Enter");
  // 呼んでいる間は「検討」を押しても頼まない
  await lp.evaluate(() => document.getElementById("rsw-3").click());
  await settle();
  await lp.evaluate(() => window.__laterDelay(0));
  await lp.waitForTimeout(100);
  await lp.keyboard.press("Enter");
  await lp.waitForTimeout(100);
  s = await row(3);
  if ((order = await look()) !== "now i1 i2 i4 i5 later:要検討（1） i3*" || s.open || s.kind !== "review" || (await onButton(3))) wrong.push(`キーで押した後が違う: ${order} ${JSON.stringify(s)} ${await lp.evaluate(() => document.activeElement?.id)}`);
  if ((await callsOf("request_review")).length !== reviews) wrong.push("キーで「要検討」を押す間か後に、検討を頼んだ");
  // キーで「検討」を押したときは、行を開いたままにし、フォーカスを残す
  await lp.focus(`${SW(3)} [data-review-act]`);
  await lp.keyboard.press("Enter");
  await settle();
  await lp.waitForTimeout(100);
  const focused = await lp.evaluate(() => document.activeElement?.id);
  if (!(await row(3)).open || focused !== "rsw-3" || JSON.stringify((await callsOf("request_review")).at(-1)) !== JSON.stringify({ repo: "den", issue: 3 })) wrong.push(`キーで「検討」を押した後が違う: ${(await row(3)).open} ${focused}`);
  // Tab で行の外へ出たら閉じる
  for (let i = 0; i < 6 && (await lp.evaluate((sel) => document.querySelector(sel).contains(document.activeElement), SW(3))); i++) await lp.keyboard.press("Tab");
  await lp.waitForTimeout(50);
  if ((await row(3)).open) wrong.push("キーで押した後に Tab で行の外へ出ても閉じない");
  report("イシューのタブ: 「要検討」の印のある issue を見出し「要検討（n）」の下にまとめ、札を出す（薄くしない）。ずらして「要検討」を押すと一覧の下へ移る（入れ子の PR も一緒に）。要検討の行の「検討」で request_review を呼び、行はそのまま、頼んだ人格を知らせる。失敗したら戻して知らせる", wrong);
  await lctx.close();
}

// イシューのタブの「外から」。「要検討」の下に見出し「外から（n）」でまとめ、ずらすと「受け入れ」だけが出る。押すと accept_issue を呼び、Ready へ移る
{
  const wrong = [];
  const xctx = await browser.newContext({ viewport: { width: 360, height: 800 } });
  const xp = await xctx.newPage();
  xp.on("pageerror", (error) => errors.push(error.message));
  await addStub(xp);
  await xp.goto(PAGE, { waitUntil: "load" });
  // #3 と #6 が「外から」、#4 に「要検討」のフラグ。den が #1・#4・#6 のマージ権を持ち、#4 で作業中。PR #90 が #6 を閉じる
  await xp.evaluate(() => {
    window.__issues(6);
    window.__laterSet([4]);
    window.__externalSet([3, 6]);
    window.__merge("den", { mode: "issues", issues: [1, 4, 6] });
    window.__workingSet({ 4: ["den"] });
    window.__closing({ 90: 6 });
    localStorage.setItem("den-tab", "issues");
  });
  await xp.goto(PAGE, { waitUntil: "load" });
  await xp.waitForSelector("#wpane .wsw[data-swipe='6']");
  await xp.waitForTimeout(200);
  const SW = (n) => `#wpane .wsw[data-swipe="${n}"]`;
  const drag = async (n) => {
    const box = await xp.locator(`${SW(n)} > .wslide`).boundingBox();
    const y = box.y + box.height / 2, x = box.x + box.width - 20;
    await xp.mouse.move(x, y);
    await xp.mouse.down();
    for (let i = 1; i <= 6; i++) await xp.mouse.move(x - (150 * i) / 6, y);
    await xp.mouse.up();
    await xp.waitForTimeout(260);
  };
  /** 一覧の行の並び。見出しは「head:<文>」、まとまりの行には「*」（要検討）か「+」（外から）を付ける。 */
  const look = () => xp.evaluate(() => [...document.querySelectorAll("#wpane .work > li")].map((li) => li.classList.contains("whead") ? `head:${li.textContent.trim()}` : `${li.dataset.k}${li.classList.contains("later") ? "*" : li.classList.contains("ext") ? "+" : ""}`).join(" "));
  const row = (n) => xp.evaluate((sel) => {
    const w = document.querySelector(sel);
    const btns = [...w.querySelectorAll(":scope > .wswb")];
    return {
      open: w.classList.contains("open"),
      shift: Math.round(w.querySelector(".wslide").getBoundingClientRect().left - w.getBoundingClientRect().left),
      buttons: btns.map((b) => b.textContent.trim()),
      // 見えているボタン（行の右端から、ずらした幅の内側にあるもの）
      shown: btns.filter((b) => b.getBoundingClientRect().left >= w.querySelector(".wslide").getBoundingClientRect().right - 1).map((b) => b.textContent.trim()),
      accept: (() => { const b = w.querySelector("[data-accept-act]"); if (!b) return null; const cs = getComputedStyle(b); return { bg: cs.backgroundColor, fg: cs.color, icon: !!b.querySelector("svg") }; })(),
      badges: [...w.querySelectorAll(".wkey, .wwho")].map((x) => x.classList.contains("wlater") ? "要検討" : x.classList.contains("wext") ? "外から" : `who${x.querySelector("[data-icon='hand']") ? "✋" : ""}${x.querySelector("[data-icon='key']") ? "🔑" : ""}`),
      meta: w.querySelector(".wm").textContent.replace(/\s+/g, " ").trim(),
      // 行の内容（イシューの詳細に出すボタン）を薄くする
      dim: getComputedStyle(w.querySelector(".wopen")).opacity,
      nested: [...w.closest("li").querySelectorAll(".wprs > li")].map((li) => li.dataset.k),
    };
  }, SW(n));
  const ok = await xp.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue("--ok").trim());
  const accepts = async () => (await xp.evaluate(() => window.__calls())).filter((c) => c.tool === "accept_issue").map((c) => c.input);
  const settle = () => xp.waitForFunction(() => !document.querySelector("#wpane [data-accept-act][aria-busy='true'], #wpane [data-later-act][aria-busy='true']"));

  // 並びは Ready・「要検討（1）」「外から（2）」。「外から」の行はバッジと立てた人と時間を並べ、薄くし、マージ権のマークを出さない（入れ子の PR も一緒）
  let order = await look();
  if (order !== "head:イシュー（3） i1 i2 i5 head:要検討（1） i4* head:外から（2） i3+ i6+") wrong.push(`初めの並びが違う: ${order}`);
  let s = await row(6);
  if (s.badges.join() !== "外から" || !/^外からvisitor-6 · \S+$/.test(s.meta) || s.dim !== "0.55" || s.nested.join() !== "p90") wrong.push(`「外から」の行の見た目が違う: ${JSON.stringify(s)}`);
  s = await row(4);
  if (s.badges.join() !== "要検討,who✋") wrong.push(`「要検討」の行にマージ権の印が出る: ${JSON.stringify(s.badges)}`);
  if ((await row(1)).badges.join() !== "who🔑") wrong.push(`Ready の行のマージ権の印が違う: ${JSON.stringify((await row(1)).badges)}`);
  // ずらすと、イシュー: 「要検討」と「進める」（208px）。要検討: 「検討」だけ（104px）。外から: 「受け入れ」だけ（104px、--ok の地にチェック）
  await drag(1);
  s = await row(1);
  if (!s.open || s.shift !== -208 || s.shown.join() !== "要検討,進める") wrong.push(`「イシュー」の行のボタンが違う: ${JSON.stringify(s)}`);
  await drag(4);
  s = await row(4);
  if (!s.open || s.shift !== -104 || s.buttons.join() !== "検討" || s.shown.join() !== "検討") wrong.push(`「要検討」の行のボタンが違う: ${JSON.stringify(s)}`);
  await drag(3);
  s = await row(3);
  if (!s.open || s.shift !== -104 || s.buttons.join() !== "受け入れ" || s.shown.join() !== "受け入れ") wrong.push(`「外から」の行のボタンが違う: ${JSON.stringify(s)}`);
  const okRgb = await xp.evaluate((c) => { const d = document.createElement("div"); d.style.color = c; document.body.append(d); const v = getComputedStyle(d).color; d.remove(); return v; }, ok);
  if (!s.accept || s.accept.bg !== okRgb || s.accept.fg !== "rgb(255, 255, 255)" || !s.accept.icon) wrong.push(`「受け入れ」の色が違う: ${JSON.stringify(s.accept)} ${okRgb}`);
  // 「受け入れ」を押すと、レスポンスを待たずに Ready へ移り、accept_issue を呼ぶ
  await xp.evaluate(() => window.__laterDelay(300));
  await xp.click(`${SW(3)} [data-accept-act]`);
  order = await look();
  if (order !== "head:イシュー（4） i1 i2 i3 i5 head:要検討（1） i4* head:外から（1） i6+") wrong.push(`「受け入れ」を押した直後の並びが違う: ${order}`);
  await settle();
  await xp.evaluate(() => window.__laterDelay(0));
  await xp.waitForTimeout(150);
  if (JSON.stringify(await accepts()) !== JSON.stringify([{ repo: "den", issue: 3 }])) wrong.push(`accept_issue の送り方が違う: ${JSON.stringify(await accepts())}`);
  order = await look();
  s = await row(3);
  if (order !== "head:イシュー（4） i1 i2 i3 i5 head:要検討（1） i4* head:外から（1） i6+" || s.open || s.badges.length || s.dim !== "1") wrong.push(`「受け入れ」の後が違う: ${order} ${JSON.stringify(s)}`);
  await drag(3);
  if ((await row(3)).shown.join() !== "要検討,進める") wrong.push(`受け入れた行のボタンが違う: ${JSON.stringify(await row(3))}`);
  // 入れ子の PR ごと移り、まとまりが空になれば見出しもなくなる
  await drag(6);
  await xp.click(`${SW(6)} [data-accept-act]`);
  await settle();
  await xp.waitForTimeout(150);
  if ((order = await look()) !== "head:イシュー（5） i1 i2 i3 i5 i6 head:要検討（1） i4*" || (await row(6)).nested.join() !== "p90") wrong.push(`入れ子の PR ごと移らないか、見出しが残る: ${order} ${JSON.stringify(await row(6))}`);
  // 失敗したら「外から」に戻し、通知を出す
  await xp.evaluate(() => { window.__externalSet([2]); window.__laterFail(true); window.__rev(99); window.__poll(); });
  await xp.waitForFunction(() => document.querySelector('#wpane li[data-k="i2"]')?.classList.contains("ext"), null, { timeout: 5000 }).catch(() => wrong.push("「外から」にした #2 が出ない"));
  await drag(2);
  await xp.click(`${SW(2)} [data-accept-act]`);
  await settle();
  await xp.waitForSelector("#toasts .toast", { timeout: 2000 }).catch(() => wrong.push("失敗しても知らせを出さない"));
  if ((order = await look()) !== "head:イシュー（4） i1 i3 i5 i6 head:要検討（1） i4* head:外から（1） i2+") wrong.push(`失敗した後の並びが違う: ${order}`);
  await xp.evaluate(() => window.__laterFail(false));
  // キーで押したときは、Ready へ移った行を開いたままにし、フォーカスは「要検討」のボタンに置く
  await xp.focus(`${SW(2)} [data-accept-act]`);
  await xp.keyboard.press("Enter");
  await settle();
  await xp.waitForTimeout(150);
  const focused = await xp.evaluate(() => document.activeElement?.id);
  if ((order = await look()) !== "head:イシュー（5） i1 i2 i3 i5 i6 head:要検討（1） i4*" || !(await row(2)).open || focused !== "lsw-2") wrong.push(`キーで受け入れた後が違う: ${order} ${(await row(2)).open} ${focused}`);
  await xp.evaluate(() => document.activeElement?.blur());
  // 受け入れが list_work に届く前（list_work ではまだ「外から」）に「要検討」を押すと、「外から」へ跳ね戻らずに「要検討」へ移る
  await xp.evaluate(() => { window.__externalSet([5]); window.__rev(120); window.__poll(); });
  await xp.waitForFunction(() => document.querySelector('#wpane li[data-k="i5"]')?.classList.contains("ext"), null, { timeout: 5000 }).catch(() => wrong.push("「外から」にした #5 が出ない"));
  await xp.waitForTimeout(200);
  await xp.evaluate(() => window.__freezeWork(true));
  await drag(5);
  await xp.click(`${SW(5)} [data-accept-act]`);
  await settle();
  await xp.waitForTimeout(300);
  if ((order = await look()) !== "head:イシュー（5） i1 i2 i3 i5 i6 head:要検討（1） i4*") wrong.push(`list_work が止まっている間に受け入れた後の並びが違う: ${order}`);
  await drag(5);
  await xp.click(`${SW(5)} [data-later-act]`);
  await settle();
  await xp.waitForTimeout(300);
  if ((order = await look()) !== "head:イシュー（4） i1 i2 i3 i6 head:要検討（2） i4* i5*") wrong.push(`受け入れが list_work に届く前に「要検討」を押した後の並びが違う: ${order}`);
  // list_work が追いついても「要検討」のまま
  await xp.evaluate(() => { window.__freezeWork(false); window.__poll(); });
  await xp.waitForTimeout(500);
  if ((order = await look()) !== "head:イシュー（4） i1 i2 i3 i6 head:要検討（2） i4* i5*") wrong.push(`list_work が追いついた後の並びが違う: ${order}`);
  report("イシューのタブ: 「外から」の issue を「要検討」の下の見出し「外から（n）」にまとめ、札と立てた人を出して薄くする。ずらすとイシュー・要検討・外からでボタンが分かれ、「受け入れ」で accept_issue を呼んで「イシュー」へ移る。「要検討」「外から」の行にはマージ権の印とボタンを出さない", wrong);
  await xctx.close();
}

// イシューのタブの作業中。イシューの行をずらして「進める」を押すと advance_issue を呼び、一番上の固定の枠（表示中の人格の作業中）の末尾に入る。
// 枠は一覧をスクロールしても動かず、見出しの段で折りたたみ、折りたたんだかを覚える。ほかの人格の作業中は一覧の中に人格ごとにまとめ、マージ権は受け持ちの人格に付ける
{
  const wrong = [];
  const actx = await browser.newContext({ viewport: { width: 360, height: 800 } });
  const ap = await actx.newPage();
  ap.on("pageerror", (error) => errors.push(error.message));
  await addStub(ap);
  await ap.goto(PAGE, { waitUntil: "load" });
  // #30 は調査担当の作業中
  await ap.evaluate(() => { window.__issues(30); window.__queueSet({ "den--調査担当": [30] }); localStorage.setItem("den-tab", "issues"); });
  await ap.goto(PAGE, { waitUntil: "load" });
  await ap.waitForSelector("#wpane .wsw[data-swipe='29']");
  await ap.waitForTimeout(200);
  const SW = (n) => `.wsw[data-swipe="${n}"]`;
  const drag = async (n, dx = 150) => {
    await ap.evaluate((s) => document.querySelector(s).scrollIntoView({ block: "center" }), `${SW(n)} > .wslide`);
    await ap.waitForTimeout(100);
    const box = await ap.locator(`${SW(n)} > .wslide`).boundingBox();
    const y = box.y + box.height / 2, x = box.x + box.width - 20;
    await ap.mouse.move(x, y);
    await ap.mouse.down();
    for (let i = 1; i <= 6; i++) await ap.mouse.move(x - (dx * i) / 6, y);
    await ap.mouse.up();
    await ap.waitForTimeout(260);
  };
  /** 固定の枠。見出しの段の文、行（番号と順番）、折りたたんだときの番号のバッジ。枠がなければ null。 */
  const mine = () => ap.evaluate(() => {
    const el = document.getElementById("wmine");
    if (!el) return null;
    return {
      head: el.querySelector(".wmht").textContent,
      expanded: document.getElementById("wmineFold").getAttribute("aria-expanded"),
      rows: [...el.querySelectorAll(".work > li[data-k^='i']")].map((li) => `${li.querySelector(".wpos").textContent}:${li.dataset.k}`).join(" "),
      chips: [...el.querySelectorAll(".wmchip")].map((c) => c.textContent).join(" "),
      top: Math.round(el.getBoundingClientRect().top),
      paneTop: Math.round(document.getElementById("wpane").getBoundingClientRect().top - el.getBoundingClientRect().bottom),
    };
  });
  const inPane = (n) => ap.evaluate((n) => !!document.querySelector(`#wpane .work > li[data-k="i${n}"]`), n);
  const busy = () => ap.waitForFunction(() => !document.querySelector("[data-advance-act][aria-busy='true'], [data-swipe-act][aria-busy='true']"));
  const callsOf = async (tool) => (await ap.evaluate(() => window.__calls())).filter((c) => c.tool === tool).map((c) => c.input);
  const rgb = (name) => ap.evaluate((v) => { const d = document.createElement("div"); d.style.color = getComputedStyle(document.documentElement).getPropertyValue(v).trim(); document.body.append(d); const c = getComputedStyle(d).color; d.remove(); return c; }, name);

  // 表示中の人格の作業中がなければ、枠を出さない。ほかの人格の作業中は、一覧の中に見出し「<絵文字> <名前> <件数>」でまとめ、その下に見出し「イシュー（n）」
  if (await mine()) wrong.push("作業中がないのに枠がある");
  const heads = await ap.evaluate(() => [...document.querySelectorAll("#wpane .work > li.whead")].map((li) => `${li.dataset.k}=${[...li.children].map((c) => c.textContent).join(" ") || li.textContent.trim()}`).join(" | "));
  if (heads !== "q:den--調査担当=🦊 / 調査担当 1 | now=イシュー（29）") wrong.push(`一覧の見出しが違う: ${heads}`);
  // イシューの行をずらすと「要検討」と「進める」（--ok の地、▶）
  await drag(1);
  const b = await ap.evaluate(() => {
    const btn = document.getElementById("vsw-1"), cs = getComputedStyle(btn);
    return { open: document.querySelector('.wsw[data-swipe="1"]').classList.contains("open"), label: btn.textContent.trim(), said: btn.getAttribute("aria-label"), icon: btn.querySelector("svg").dataset.icon, bg: cs.backgroundColor, fg: cs.color };
  });
  if (!b.open || b.label !== "進める" || b.said !== "#1 を作業中に入れる" || b.icon !== "play" || b.bg !== (await rgb("--ok")) || b.fg !== (await rgb("--on-accent"))) wrong.push(`「進める」のボタンが違う: ${JSON.stringify(b)}`);
  // 押すと、レスポンスを待たずに固定の枠の末尾に入る。呼んでいる間は「要検討」「進める」を押せない
  await ap.evaluate(() => window.__laterDelay(300));
  await ap.click(`${SW(1)} [data-advance-act]`);
  let m = await mine();
  if (!m || m.rows !== "1:i1" || m.head !== "作業中（1）" || (await inPane(1))) wrong.push(`押した直後に枠に入らない: ${JSON.stringify(m)}`);
  if (!(await ap.evaluate(() => document.getElementById("vsw-2").getAttribute("aria-disabled") === "true"))) wrong.push("呼んでいる間にほかの行の「進める」を押せる");
  await busy();
  await ap.evaluate(() => window.__laterDelay(0));
  await ap.waitForTimeout(300);
  if (JSON.stringify(await callsOf("advance_issue")) !== JSON.stringify([{ repo: "den", issue: 1, persona: "den" }])) wrong.push(`advance_issue の送り方が違う: ${JSON.stringify(await callsOf("advance_issue"))}`);
  m = await mine();
  if (!m || m.rows !== "1:i1" || m.paneTop !== 0) wrong.push(`list_work が届いた後の枠が違う: ${JSON.stringify(m)}`);
  if (await ap.evaluate(() => document.querySelector('.wsw[data-swipe="1"]').classList.contains("open"))) wrong.push("押した後も行が開いている");
  // 続けて進めると、末尾に入る
  await drag(2);
  await ap.click(`${SW(2)} [data-advance-act]`);
  await busy();
  await ap.waitForTimeout(300);
  if ((m = await mine())?.rows !== "1:i1 2:i2") wrong.push(`2 件目が末尾に入らない: ${JSON.stringify(m)}`);
  // 失敗したら一覧に戻し、通知を出す
  await ap.evaluate(() => window.__laterFail(true));
  await drag(3);
  await ap.click(`${SW(3)} [data-advance-act]`);
  await busy();
  await ap.waitForSelector("#toasts .toast", { timeout: 2000 }).catch(() => wrong.push("失敗しても知らせを出さない"));
  if ((m = await mine())?.rows !== "1:i1 2:i2" || !(await inPane(3))) wrong.push(`失敗した後に一覧に戻らない: ${JSON.stringify(m)}`);
  await ap.evaluate(() => window.__laterFail(false));
  // キーで押したときは、移った先の行を開いたままにし、フォーカスをマージ権のボタンに置く
  await ap.focus("#vsw-3");
  await ap.keyboard.press("Enter");
  await busy();
  await ap.waitForTimeout(300);
  const kf = await ap.evaluate(() => ({ focused: document.activeElement?.id, open: document.querySelector('#wmine .wsw[data-swipe="3"]')?.classList.contains("open") }));
  if ((m = await mine())?.rows !== "1:i1 2:i2 3:i3" || kf.focused !== "msw-3" || !kf.open) wrong.push(`キーで進めた後が違う: ${JSON.stringify(m)} ${JSON.stringify(kf)}`);
  await ap.evaluate(() => document.activeElement?.blur());
  await ap.waitForTimeout(100);
  // 一覧をスクロールしても、枠は動かない
  const before = (await mine()).top;
  await ap.evaluate(() => { document.getElementById("wpane").scrollTop = 400; });
  await ap.waitForTimeout(200);
  if ((await mine()).top !== before || (await ap.evaluate(() => document.getElementById("wpane").scrollTop)) < 300) wrong.push(`一覧をスクロールすると枠が動く（か一覧がスクロールしない）: ${before} → ${(await mine()).top}`);
  // ほかの人格の作業中の行は、ずらすとマージ権のボタンだけ。付ける相手は受け持ちの人格（調査担当）
  await drag(30);
  const q = await ap.evaluate(() => { const w = document.querySelector('#wpane .wsw[data-swipe="30"]'); return { one: w.classList.contains("one"), shift: Math.round(w.querySelector(".wslide").getBoundingClientRect().left - w.getBoundingClientRect().left), buttons: [...w.querySelectorAll(":scope > .wswb")].map((x) => x.textContent.trim()).join() }; });
  if (!q.one || q.shift !== -104 || q.buttons !== "マージ権") wrong.push(`ほかの人格の作業中の行のボタンが違う: ${JSON.stringify(q)}`);
  await ap.click(`#wpane ${SW(30)} [data-swipe-act]`);
  await busy();
  if (JSON.stringify((await callsOf("set_merge")).at(-1)) !== JSON.stringify({ id: "den--調査担当", add_issue: 30 })) wrong.push(`マージ権を受け持ちの人格に付けない: ${JSON.stringify(await callsOf("set_merge"))}`);
  // 見出しの段を押すと折りたたみ、番号を横に並べる。折りたたんだかは端末に覚え、読み直しても折りたたんだまま
  await ap.click("#wmineFold");
  await ap.waitForTimeout(100);
  m = await mine();
  const saved = () => ap.evaluate(() => localStorage.getItem("den-working-folded"));
  if (m.expanded !== "false" || m.rows !== "" || m.chips !== "#1 #2 #3" || (await saved()) !== "true") wrong.push(`折りたたんだ形が違う: ${JSON.stringify(m)} ${await saved()}`);
  await ap.reload({ waitUntil: "load" });
  await ap.waitForSelector("#wmine");
  await ap.waitForTimeout(200);
  m = await mine();
  if (m.expanded !== "false" || m.chips !== "#1 #2 #3") wrong.push(`読み直すと折りたたんだ形が開く: ${JSON.stringify(m)}`);
  await ap.click("#wmineFold");
  await ap.waitForTimeout(100);
  m = await mine();
  if (m.expanded !== "true" || m.rows !== "1:i1 2:i2 3:i3" || (await saved()) !== "false") wrong.push(`開き直せない: ${JSON.stringify(m)} ${await saved()}`);
  // 受け入れた値が list_work に届く前（list_work ではまだ「外から」）に「進める」を押しても、「外から」へ跳ね戻らずに枠に入る
  await ap.evaluate(() => { window.__externalSet([4]); window.__rev(50); window.__poll(); });
  await ap.waitForFunction(() => document.querySelector('#wpane li[data-k="i4"]')?.classList.contains("ext"), null, { timeout: 5000 }).catch(() => wrong.push("「外から」にした #4 が出ない"));
  await ap.waitForTimeout(200);
  await ap.evaluate(() => window.__freezeWork(true));
  await drag(4);
  await ap.click(`${SW(4)} [data-accept-act]`);
  await busy();
  await ap.waitForFunction(() => !document.querySelector("[data-accept-act][aria-busy='true']"));
  await ap.waitForTimeout(300);
  await drag(4);
  await ap.click(`${SW(4)} [data-advance-act]`);
  await busy();
  await ap.waitForTimeout(300);
  const ext4 = () => ap.evaluate(() => !!document.querySelector('li.ext[data-k="i4"]'));
  if ((m = await mine())?.rows !== "1:i1 2:i2 3:i3 4:i4" || (await ext4())) wrong.push(`受け入れが届く前に進めると「外から」へ跳ね戻る: ${JSON.stringify(m)}`);
  await ap.evaluate(() => { window.__freezeWork(false); window.__poll(); });
  await ap.waitForTimeout(500);
  if ((m = await mine())?.rows !== "1:i1 2:i2 3:i3 4:i4" || (await ext4())) wrong.push(`list_work が追いついた後の枠が違う: ${JSON.stringify(m)}`);
  // 連絡係を持たない den（daemon.liaison が null）では「進める」を出さず、イシューの行は「要検討」だけ
  await ap.evaluate(() => { window.__liaison(null); window.__bump("personas"); window.__poll(); });
  await ap.waitForFunction(() => !document.querySelector("[data-advance-act]"), null, { timeout: 3000 }).catch(() => wrong.push("連絡係を持たない den でも「進める」が出る"));
  await drag(5);
  const only = await ap.evaluate(() => { const w = document.querySelector('.wsw[data-swipe="5"]'); return { one: w.classList.contains("one"), shift: Math.round(w.querySelector(".wslide").getBoundingClientRect().left - w.getBoundingClientRect().left), buttons: [...w.querySelectorAll(":scope > .wswb")].map((x) => x.textContent.trim()).join(), right: Math.round(w.getBoundingClientRect().right - w.querySelector(".wswb").getBoundingClientRect().right) }; });
  if (!only.one || only.shift !== -104 || only.buttons !== "要検討" || only.right !== 0) wrong.push(`連絡係を持たない den のイシューの行のボタンが違う: ${JSON.stringify(only)}`);
  await ap.evaluate(() => { window.__liaison("running"); window.__bump("personas"); window.__poll(); });
  await ap.waitForSelector("[data-advance-act]", { state: "attached", timeout: 3000 }).catch(() => wrong.push("連絡係が戻っても「進める」が出ない"));
  // 受け持ちのない issue がなければ見出し「イシュー」は出さず、どの issue も閉じない PR は見出し「イシューなし PR」の下に置く（ほかの人格の作業中の続きに見せない）
  await ap.evaluate(() => { window.__issues(2); window.__queueSet({ den: [1], "den--調査担当": [2] }); window.__closing({ 90: 99 }); window.__rev(60); window.__poll(); });
  const order = () => ap.evaluate(() => [...document.querySelectorAll("#wpane .work > li")].map((li) => li.classList.contains("whead") ? `${li.dataset.k}=${[...li.children].map((c) => c.textContent).join(" ") || li.textContent.trim()}` : li.dataset.k).join(" "));
  await ap.waitForFunction(() => !document.querySelector('#wpane li[data-k="i3"]'), null, { timeout: 3000 }).catch(() => {});
  await ap.waitForTimeout(200);
  if ((await order()) !== "q:den--調査担当=🦊 / 調査担当 1 i2 loose=イシューなし PR（1） p90") wrong.push(`issue がなく、どの issue も閉じない PR だけがあるときの見出しが違う: ${await order()}`);
  report("イシューのタブ: イシューの行の「進める」で advance_issue を呼び、返事を待たずに一番上の固定の枠の末尾に入る（失敗したら戻して知らせる）。枠は一覧をスクロールしても動かず、折りたたみを覚える。ほかの人格の作業中は人格ごとにまとめ、マージ権は受け持ちの人格に付ける", wrong);
  await actx.close();
}

// イシューのタブの人格のバッジ。work_rev が上がって list_work の working が変わると、バッジが変わる
{
  const wrong = [];
  const wctx = await browser.newContext({ viewport: { width: 360, height: 800 } });
  const wp = await wctx.newPage();
  wp.on("pageerror", (error) => errors.push(error.message));
  await addStub(wp);
  await wp.goto(PAGE, { waitUntil: "load" });
  // den が #2 のマージ権を持ち、#2 で作業中。#3 は調査担当が作業中。#1 は den の作業中（一番上の固定の枠）
  await wp.evaluate(() => { window.__issues(4); window.__queueSet({ den: [1] }); window.__merge("den", { mode: "issues", issues: [2] }); window.__workingSet({ 2: ["den"], 3: ["den--調査担当"] }); localStorage.setItem("den-tab", "issues"); });
  await wp.goto(PAGE, { waitUntil: "load" });
  await wp.waitForSelector("#wpane .wsw[data-swipe='4']");
  await wp.waitForTimeout(200);
  // 固定の枠と一覧の issue の行のバッジ
  const who = () => wp.evaluate(() => Object.fromEntries([...document.querySelectorAll(".work > li[data-k^='i']")].map((li) => [li.dataset.k, window.__who(li)])));
  const want1 = { i1: null, i2: "🦊 den ✋🔑", i3: "🦊 / 調査担当 ✋", i4: null };
  let got = await who();
  if (JSON.stringify(got) !== JSON.stringify(want1)) wrong.push(`初めの札が違う: ${JSON.stringify(got)}`);
  const said = await wp.evaluate(() => [...document.querySelectorAll(".wwho")].map((b) => b.getAttribute("aria-label")));
  if (said.join("|") !== "🦊 den: 作業中、マージ権|🦊 調査担当: 作業中") wrong.push(`読み上げが違う: ${said.join("|")}`);
  // den が #2 の作業を終え、#3 で調査担当の後に宣言し、#4 で作業中を宣言する。リビジョンを上げるとバッジが変わる
  await wp.evaluate(() => { window.__workingSet({ 3: ["den--調査担当", "den"], 4: ["den"] }); window.__rev(5); window.__poll(); });
  const want2 = { i1: null, i2: "🦊 den 🔑", i3: "🦊 / 調査担当 ✋, 🦊 den ✋", i4: "🦊 den ✋" };
  await wp.waitForFunction((w) => JSON.stringify(Object.fromEntries([...document.querySelectorAll(".work > li[data-k^='i']")].map((li) => [li.dataset.k, window.__who(li)]))) === w, JSON.stringify(want2), { timeout: 3000 })
    .catch(async () => wrong.push(`版が上がった後の札が違う: ${JSON.stringify(await who())}`));
  // マージ権のある人格は、作業中だけの人格より先に並ぶ（宣言の順によらない）
  await wp.evaluate(() => { window.__workingSet({ 2: ["den--調査担当", "den"] }); window.__rev(6); window.__poll(); });
  const want3 = { i1: null, i2: "🦊 den ✋🔑, 🦊 / 調査担当 ✋", i3: null, i4: null };
  await wp.waitForFunction((w) => JSON.stringify(Object.fromEntries([...document.querySelectorAll(".work > li[data-k^='i']")].map((li) => [li.dataset.k, window.__who(li)]))) === w, JSON.stringify(want3), { timeout: 3000 })
    .catch(async () => wrong.push(`マージ権のある人格が先に並ばない: ${JSON.stringify(await who())}`));
  // 人格の一覧にまだいない人格の宣言（担当を増やした直後）は、working の名前でバッジを出す
  await wp.evaluate(() => { window.__workingSet({ 2: ["den--調査担当", "den"], 4: ["den--新入り"] }); window.__rev(7); window.__poll(); });
  await wp.waitForFunction(() => window.__who(document.querySelector("#wpane .work > li[data-k='i4']")) === "den--新入り ✋", null, { timeout: 3000 })
    .catch(async () => wrong.push(`一覧にいない人格の札が違う: ${JSON.stringify(await who())}`));
  // ほかの 3 人が #1 のマージ権を持つ。バッジはメインを先に担当の id の順（動いた順によらない）。引き継ぐボタンの読み上げは全員を指す（3 人目からは「ほか n 人」）
  await wp.evaluate(() => {
    for (const id of ["den--調査担当", "den--デザイン", "den--レビュー"]) window.__merge(id, { mode: "issues", issues: [1] });
    window.__poll();
  });
  const want4 = "🦊 / デザイン 🔑, 🦊 / レビュー 🔑, 🦊 / 調査担当 🔑";
  await wp.waitForFunction((w) => window.__who(document.querySelector("#wmine .work > li[data-k='i1']")) === w, want4, { timeout: 3000 })
    .catch(async () => wrong.push(`ほかの人格のマージ権の札の並びが違う: ${JSON.stringify(await who())}`));
  const take = await wp.evaluate(() => document.querySelector("#msw-1").getAttribute("aria-label"));
  if (take !== "#1 のマージ権を 🦊 デザイン、🦊 レビュー ほか 1 人 から引き継ぐ") wrong.push(`引き継ぐボタンの読み上げが違う: ${take}`);
  // バッジの高さは「要検討」のバッジと同じ 20px（縁の太さによらない）
  const tall = await wp.evaluate(() => [...document.querySelectorAll(".wwho")].map((b) => b.getBoundingClientRect().height));
  if (!tall.length || !tall.every((h) => Math.abs(h - 20) < 0.01)) wrong.push(`札の高さが 20px でない: ${tall.join()}`);
  report("イシューのタブ: 作業中とマージ権を人格ごとの札で見せ、work_rev が上がって working が変わると札が変わる。一覧にいない人格は working の名前で出し、ほかの人格の並びは動いた順によらず、引き継ぐの読み上げは全員を指す", wrong);
  await wctx.close();
}

// イシューのタブの作業中に入った PR の行（#721）。信頼するアカウントの PR の行だけ、ずらすとマージ権のボタンが出て、付けると PR の番号が「イシュー」に入り、バッジが出る
{
  const wrong = [];
  const pctx = await browser.newContext({ viewport: { width: 360, height: 900 } });
  const pp = await pctx.newPage();
  pp.on("pageerror", (error) => errors.push(error.message));
  await addStub(pp);
  await pp.goto(PAGE, { waitUntil: "load" });
  // den の作業中は #1、PR #900（信頼するアカウントの PR）、PR #901（ほかのアカウントの PR）。PR #902 は作業中に入れていない（イシューなし PR）
  await pp.evaluate(() => { window.__issues(2); window.__queueSet({ den: [1, 900, 901] }); window.__ownPulls({ 900: true, 901: false, 902: true }); localStorage.setItem("den-tab", "issues"); });
  await pp.goto(PAGE, { waitUntil: "load" });
  await pp.waitForSelector("#wmine .wsw[data-swipe='900']");
  await pp.waitForTimeout(200);
  const shape = await pp.evaluate(() => {
    const li = (k) => document.querySelector(`.work > li[data-k='${k}']`);
    return {
      mine: [...document.querySelectorAll("#wmine .work > li")].map((x) => `${x.querySelector(".wpos")?.textContent ?? "?"}:${x.dataset.k}`).join(" "),
      pr900: !!li("p900")?.querySelector(".wsw[data-swipe='900'] .wswb[data-swipe-act]") && !!li("p900")?.querySelector(".wrow.pr"),
      pr901: !!li("p901") && !li("p901").querySelector(".wsw"),
      pr902: !!document.querySelector("#wpane .work > li[data-k='p902']") && !document.querySelector("#wpane .work > li[data-k='p902'] .wsw"),
    };
  });
  if (shape.mine !== "1:i1 2:p900 3:p901") wrong.push(`作業中の並びが違う: ${shape.mine}`);
  if (!shape.pr900) wrong.push("信頼するアカウントの PR の行に、マージ権のボタンがない");
  if (!shape.pr901) wrong.push("ほかのアカウントの PR の行をずらせる");
  if (!shape.pr902) wrong.push("イシューなし PR の行がないか、ずらせる");
  const SW = '#wmine .wsw[data-swipe="900"]';
  const box = await pp.locator(`${SW} > .wslide`).boundingBox();
  const y = box.y + box.height / 2, x = box.x + box.width - 20;
  await pp.mouse.move(x, y);
  await pp.mouse.down();
  for (let i = 1; i <= 6; i++) await pp.mouse.move(x - (150 * i) / 6, y);
  await pp.mouse.up();
  await pp.waitForTimeout(260);
  const label = await pp.evaluate((sel) => document.querySelector(`${sel} .wswb[data-swipe-act]`).getAttribute("aria-label"), SW);
  if (label !== "#900 をマージ権に入れる") wrong.push(`ボタンの読み上げが違う: ${label}`);
  await pp.click(`${SW} .wswb[data-swipe-act]`);
  await pp.waitForFunction(() => !document.querySelector(".wswb[aria-busy='true']"));
  const sent = (await pp.evaluate(() => window.__calls())).filter((c) => c.tool === "set_merge").map((c) => c.input);
  if (JSON.stringify(sent) !== JSON.stringify([{ id: "den", add_issue: 900 }])) wrong.push(`送り方が違う: ${JSON.stringify(sent)}`);
  const held = await pp.evaluate(() => JSON.parse(sessionStorage.getItem("__merges")).den);
  if (held.mode !== "issues" || held.issues.join() !== "900") wrong.push(`「イシュー」のマージ権に入らない: ${JSON.stringify(held)}`);
  // 2 行目の頭に、マージ権を持つ人格のバッジ（塗り・🔑）
  await pp.waitForFunction(() => {
    const b = document.querySelector("#wmine .work > li[data-k='p900'] .wm > .wwho:first-child");
    return b && b.classList.contains("merge") && window.__who(b.closest("li")) === "🦊 den 🔑";
  }, null, { timeout: 3000 }).catch(async () => wrong.push(`PR の行の札が違う: ${await pp.evaluate(() => window.__who(document.querySelector("#wmine .work > li[data-k='p900']")))}`));
  report("イシューのタブ: 作業中に入った PR の行を並びの順に出し、信頼するアカウントの PR の行だけずらすとマージ権のボタンが出る。押すと PR の番号を「イシュー」に足し、行の 2 行目の頭に 🔑 の札を出す。イシューなし PR の行はずらさない", wrong);
  await pctx.close();
}

/*
 * den からの変化の通知（SSE）のつながり。別のページ（幅 1000px。ステータスバーにつながりの状態を出す）で、代用品の den が SSE で答える。
 * 代用品の den の合図は 300ms ごとで、コンソールは 3 回分（900ms）なにも届かなければ切れたとみなす。つなぎ直しは 1 秒から倍にしていき、3 回続けてつなげなければ「切れた」。
 */
const liveCtx = await browser.newContext({ viewport: { width: 1000, height: 800 } });
const live = await liveCtx.newPage();
live.on("pageerror", (error) => errors.push(error.message));
await addStub(live);
const liveOpens = () => opens(live);
/** ステータスバーのつながりの状態（data-link）と、その文。 */
const linkState = () => live.evaluate(() => {
  const el = document.getElementById("slink");
  return el ? { link: el.dataset.link, text: el.textContent.trim() } : null;
});
/** つながりの状態が link になるのを待つ。ms で着かなければ wrong に足す。 */
async function linkTo(wrong, link, what, ms = 5000) {
  try {
    await live.waitForFunction((link) => document.getElementById("slink")?.dataset.link === link, link, { timeout: ms });
  } catch {
    wrong.push(`${what}: ${ms}ms たってもつながりの状態が ${link} にならない（${JSON.stringify(await linkState())}）`);
  }
}
const liveSeqs = () => live.$$eval("#flow .stream > .ev .evt", (els) => els.map((el) => Number(el.textContent.replace("出来事 ", ""))));

{
  const wrong = [];
  await live.goto(PAGE, { waitUntil: "load" });
  await live.evaluate(() => { localStorage.clear(); window.__lower(5); sessionStorage.setItem("__fresh", "true"); });
  await live.reload({ waitUntil: "load" });
  await live.waitForSelector("#flow .stream");
  await linkTo(wrong, "live", "開いたとき");
  if ((await live.evaluate(() => window.__streams())) !== 1) wrong.push(`変化の知らせを 1 本だけつないでいない: ${await live.evaluate(() => window.__streams())}`);
  const s = await linkState();
  if (s?.text !== "オンライン") wrong.push(`つながっている間に、人格の状態（オンライン）を出していない: ${JSON.stringify(s)}`);
  // つないだ直後に、一覧・詳細と記録・issue と PR が届く。コンソールはツールで読み直さない
  const calls = await live.evaluate(() => window.__calls());
  const pushed = calls.filter((c) => c.tool.startsWith("push:")).map((c) => c.tool);
  for (const t of ["push:personas", "push:persona", "push:work"]) if (!pushed.includes(t)) wrong.push(`つないだ直後に ${t} が届いていない: ${pushed.join()}`);
  // 詳細のペイン（events_only）は自分で記録を読む。一覧・詳細・issue と PR は読まない
  const read = calls.filter((c) => c.tool === "list_personas" || c.tool === "list_work" || (c.tool === "get_persona" && !c.input.events_only));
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
  report("変化の知らせ: 開いたら 1 本だけつなぎ、一覧・詳細と出来事・issue と PR が届く。つながっている間は人格の状態を出す。den が変わったら変わった中身だけが届き、定期の読み直しはしない", wrong);
}

{
  const wrong = [];
  // 回線が切れた。切れている間に記録が 2 件増える
  const from = (await liveOpens()).length;
  await live.evaluate(() => { window.__sseDrop(); window.__add(2); });
  await linkTo(wrong, "retrying", "切れた直後", 500);
  const s = await linkState();
  if (s?.text !== "つなぎ直しています") wrong.push(`つなぎ直している間の文が違う: ${JSON.stringify(s)}`);
  await linkTo(wrong, "live", "切れた後");
  await live.waitForTimeout(200);
  const again = (await liveOpens()).slice(from);
  if (again.length !== 1 || again[0].events !== "18") wrong.push(`つなぎ直すときに、持っている出来事の版（18）を伝えていない: ${JSON.stringify(again)}`);
  if (again[0] && again[0].started !== "1000") wrong.push(`つなぎ直すときに、den の起動時刻を伝えていない: ${JSON.stringify(again[0])}`);
  if ((await liveSeqs()).slice(-2).join() !== "21,24") wrong.push(`切れている間の出来事が差分で届かない: ${(await liveSeqs()).join()}`);
  const pushed = (await live.evaluate(() => window.__calls())).filter((c) => c.tool === "push:persona").at(-1);
  if (pushed?.input.after !== 18) wrong.push(`つなぎ直した後に den が送ったのが、持っている版からの差分でない: ${JSON.stringify(pushed)}`);
  report("変化の知らせ: 切れたら「つなぎ直しています」を出して 1 秒おいてつなぎ直し、持っている版を伝える。切れている間の変化は差分で届く", wrong);
}

{
  const wrong = [];
  // 合図が途切れた（den も中継も何も送らない。スリープ明けの切れた回線と同じ）。3 回分の間なにも届かなければ切れたとみなしてつなぎ直す
  const from = (await liveOpens()).length;
  await live.evaluate(() => window.__sseSilent(true));
  await live.waitForTimeout(500);
  if ((await linkState())?.link !== "live") wrong.push(`合図が 3 回分途切れる前に、切れたとみなした: ${JSON.stringify(await linkState())}`);
  await linkTo(wrong, "retrying", "合図が途切れた後", 1500);
  // つなぎ直しても何も届かないまま 3 回続くと「切れた」。通知のバーも出す
  await linkTo(wrong, "down", "合図の途切れが続いた後", 8000);
  const s = await linkState();
  if (s?.text !== "den と切れました") wrong.push(`切れた後の文が違う: ${JSON.stringify(s)}`);
  if (!(await live.$(".vbanner .banner"))) wrong.push("切れた後に知らせの帯を出していない");
  if ((await liveOpens()).length - from < 2) wrong.push(`合図が途切れた後に、つなぎ直していない: ${(await liveOpens()).length - from} 回`);
  // 切れた後も、間をおいてつなぎ直し続ける。den が答えるようになったら戻る
  await live.evaluate(() => window.__sseSilent(false));
  await linkTo(wrong, "live", "答えるようになった後", 10000);
  await live.waitForTimeout(200);
  if (await live.$(".vbanner .banner")) wrong.push("つながった後も知らせの帯が残る");
  report("変化の知らせ: 合図が 3 回分途切れたらつなぎ直し、つなげないまま続くと「den と切れました」と知らせの帯を出す。切れた後もつなぎ直し続け、つながったら戻す", wrong);
}

{
  const wrong = [];
  // 「読み直す」を押すと、待たずにつなぎ直す
  await live.evaluate(() => window.__fail(10));
  await live.evaluate(() => window.__sseDrop());
  await linkTo(wrong, "down", "つなぐのを断られ続けた後", 10000);
  await live.evaluate(() => window.__fail(0));
  const from = (await liveOpens()).length;
  await live.click(".vbanner [data-reload]");
  await linkTo(wrong, "live", "「読み直す」を押した後", 1000);
  if ((await liveOpens()).length - from !== 1) wrong.push(`「読み直す」で待たずにつなぎ直していない: ${(await liveOpens()).length - from} 回`);
  report("変化の知らせ: つなぐのを断られ続けると「切れた」になり、知らせの帯の「読み直す」で待たずにつなぎ直す", wrong);
}

{
  const wrong = [];
  // den が 4xx で断った（つなぎ直しても通らない）。つなぎ直さずに「切れた」と理由を出し、「読み直す」でつなぎ直す
  await live.evaluate(() => window.__refuse(true));
  const from = (await liveOpens()).length;
  await live.evaluate(() => window.__sseDrop());
  await linkTo(wrong, "down", "den が断った後", 3000);
  await live.waitForTimeout(3000);
  const n = (await liveOpens()).length - from;
  if (n !== 1) wrong.push(`den が断った後もつなぎ直した: ${n} 回`);
  if (!(await live.$(".vbanner .banner"))) wrong.push("断られた後に知らせの帯を出していない");
  await live.evaluate(() => window.__refuse(false));
  await live.click(".vbanner [data-reload]");
  await linkTo(wrong, "live", "断られた後に「読み直す」を押した後", 1500);
  report("変化の知らせ: den が 4xx で断ったら、つなぎ直さずに「den と切れました」と知らせの帯を出し、「読み直す」でつなぎ直す", wrong);
}

{
  const wrong = [];
  // 表示中の人格が一覧から外れた。den は一覧を送り続け、いないこと（gone）を伝える。コンソールは「見つかりません」に移り、つなぎ直さない
  const from = (await liveOpens()).length;
  await live.evaluate(() => { window.__patchPersona("den", { id: "den-gone" }); window.__poll(); });
  await live.waitForFunction(() => document.querySelector("#view")?.textContent.includes("den が見つかりません"), null, { timeout: 2000 }).catch(() => wrong.push("表示中の人格が一覧から外れても「見つかりません」に移らない"));
  const pushed = (await live.evaluate(() => window.__calls())).filter((c) => c.tool === "push:gone");
  if (pushed.length !== 1) wrong.push(`いないことを 1 回だけ伝えていない: ${pushed.length}`);
  await live.waitForTimeout(500);
  if ((await liveOpens()).length !== from) wrong.push("表示中の人格がいなくなったら、つなぎ直した");
  // 一覧に戻ったら、詳細が届いて戻る
  await live.evaluate(() => { window.__patchPersona("den-gone", { id: "den" }); window.__poll(); });
  await live.waitForSelector("#flow .stream", { timeout: 2000 }).catch(() => wrong.push("一覧に戻っても本文に戻らない"));
  report("変化の知らせ: 表示中の人格が一覧から外れたら、den は一覧を送り続けていないことを伝え、盤は「見つかりません」に移る。戻ったら本文に戻る", wrong);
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
  await linkTo(wrong, "live", "見えた後", 1000);
  await live.waitForTimeout(200);
  const again = (await liveOpens()).slice(from);
  if (again.length !== 1 || again[0].events !== String(newest)) wrong.push(`見えたときに、持っている版を伝えてつなぎ直していない: ${JSON.stringify(again)}`);
  if ((await liveSeqs()).at(-1) !== newest + 3) wrong.push(`隠れている間の出来事が届かない: ${(await liveSeqs()).slice(-3).join()}`);
  report("変化の知らせ: 盤が隠れている間は閉じ、見えたらすぐつなぎ直して、隠れている間の変化を差分で受け取る", wrong);
}

await liveCtx.close();

/*
 * 記録の書き換え（event_edits）。den が記録にタイトルを書き足したら、書き足したタイトルを変化の通知で送る。コンソールは開いている詳細にタイトルを差し込み、見ている位置は動かさない。
 */
{
  const wrong = [];
  const ctx = await browser.newContext({ viewport: { width: 700, height: 800 } });
  const p = await ctx.newPage();
  p.on("pageerror", (error) => errors.push(error.message));
  await addStub(p);
  await p.goto(PAGE, { waitUntil: "load" });
  await p.evaluate(() => {
    localStorage.clear();
    window.__zoomData(600);
    // PR を作った記録にする。タイトルはまだない
    window.__editEvents(null, { kind: "github", url: "https://github.com/example/den/pull/1" }, false);
    sessionStorage.setItem("__fresh", "true");
  });
  await p.reload({ waitUntil: "load" });
  await p.waitForSelector("#flow .stream");
  await p.waitForTimeout(500);
  const target = await p.$$eval("#flow .stream > .ev .evt", (els) => Number(els.at(-30).textContent.replace("出来事 ", "")));
  const openFrom = (await p.evaluate(() => window.__calls())).length;
  await p.$eval(`#flow [data-zoom="${target}"]`, (el) => el.click());
  await p.waitForSelector("#zoomScroll .ztl");
  await p.waitForTimeout(1000);
  // 開いてタイトルのない github の記録を足したら、その範囲を読み直す
  const opened = (await p.evaluate(() => window.__calls())).slice(openFrom).filter((c) => c.tool === "get_persona" && c.input.events_only && c.input.oldest_first && c.input.limit === 100);
  if (!opened.length) wrong.push("題のない出来事を足しても読み直していない");
  // 人がスクロールした（画面を埋めるのを終える）後に、押した項目より上の、見えていない項目と押した項目にタイトルを書き足す
  await p.mouse.move(350, 400);
  await p.mouse.wheel(0, 40);
  await p.waitForTimeout(400);
  const before = await p.evaluate((target) => {
    const el = document.getElementById("zoomScroll");
    const items = [...el.querySelectorAll(".ztl > li.zi")];
    const hidden = items.filter((li) => li.offsetTop + li.offsetHeight <= el.scrollTop).map((li) => Number(li.dataset.seq));
    const sel = el.querySelector(`.ztl > li.zi[data-seq="${target}"]`);
    return { hidden, top: sel.getBoundingClientRect().top, subs: el.querySelectorAll(".zsub").length };
  }, target);
  if (before.subs) wrong.push(`題のない出来事に題を出している: ${before.subs}`);
  if (before.hidden.length < 2) wrong.push(`上に隠れた項目が足りない（確かめられない）: ${before.hidden.length}`);
  const edited = [...before.hidden.slice(-3), target];
  const calls = async () => (await p.evaluate(() => window.__calls())).filter((c) => c.tool === "get_persona");
  const rereads = async (from) => (await calls()).slice(from).map((c) => c.input).filter((c) => c.events_only && c.oldest_first && c.limit === 100);
  const from = (await calls()).length;
  // den がタイトルを書き足すと、書き足したタイトルが変化の通知で届く
  await p.evaluate((seqs) => { window.__editEvents(seqs, { title: "詳細で、ツールの主な入力と、PR・issue の題を見せる" }); window.__poll(); }, edited);
  await p.waitForTimeout(600);
  const after = await p.evaluate((target) => {
    const el = document.getElementById("zoomScroll");
    const sel = el.querySelector(`.ztl > li.zi[data-seq="${target}"]`);
    return { top: sel.getBoundingClientRect().top, titled: [...el.querySelectorAll(".ztl > li.zi")].filter((li) => li.querySelector(".zsub")).map((li) => Number(li.dataset.seq)) };
  }, target);
  if (after.titled.join() !== edited.slice().sort((a, b) => a - b).join()) wrong.push(`書き足した題を詳細に差し込んでいない: ${after.titled.join()}（${edited.join()}）`);
  if (Math.abs(after.top - before.top) > 1) wrong.push(`題を差し込むと見ている位置がずれる: ${before.top} → ${after.top}`);
  const reread = await rereads(from);
  if (reread.length) wrong.push(`書き足した題が届いたのに、詳細の出来事を読み直した: ${JSON.stringify(reread)}`);
  // つなぎ直すときは、持っている書き換えのリビジョンを伝える
  const opened2 = (await p.evaluate(() => window.__calls())).filter((c) => c.tool === "events").length;
  await p.evaluate(() => window.__sseDrop());
  await p.waitForFunction((n) => window.__calls().filter((c) => c.tool === "events").length > n && window.__streams() === 1, opened2, { timeout: 4000 }).catch(() => wrong.push("切れた後につなぎ直さない"));
  const reopen = (await p.evaluate(() => window.__calls())).filter((c) => c.tool === "events").at(-1);
  if (reopen?.input.event_edits !== "1") wrong.push(`つなぎ直すときに、書き換えの版を伝えていない: ${JSON.stringify(reopen?.input)}`);
  // 書き換えがなく、タイトルのない記録も足されなければ読み直さない
  const quietFrom = (await calls()).length;
  await p.waitForTimeout(1500);
  if ((await rereads(quietFrom)).length) wrong.push("書き換えがないのに詳細を読み直した");
  // den が覚えている分で書き足したタイトルを出せない（起動し直した den など）ときは、タイトルのない記録の範囲だけを読み直す
  const untitledLeft = await p.evaluate(() => [...document.querySelectorAll("#zoomScroll .ztl > li.zi")].filter((li) => !li.querySelector(".zsub")).map((li) => Number(li.dataset.seq)));
  const edited2From = (await calls()).length;
  await p.evaluate(() => { window.__forgetEdits(); window.__editEvents([], {}); window.__poll(); });
  await p.waitForTimeout(1500);
  const again = await rereads(edited2From);
  if (!again.length || again[0].after !== Math.min(...untitledLeft) - 1) wrong.push(`書き足した題を den が出せないときに、題のない出来事の範囲から読み直していない: ${JSON.stringify(again[0])}（${Math.min(...untitledLeft)}）`);
  report("詳細: 題のない github・pr の出来事を足すと読み直す。den が書き足した題は変化の知らせで届いて差し込み、見ている位置を動かさない。den が出せないときは題のない出来事の範囲を読み直す", wrong);
  await ctx.close();
}

/*
 * 詳細のタイムライン。den の記録は 600 件（seq 3〜1800）。行か吹き出しを押すと、押した記録の seq の前後を 5 件ずつ読み、押した項目をシートの真ん中に置く。
 * 上下の端に近づいたら続きを 10 件ずつ読み足し（画面が埋まらなければ続けて）、見ている項目を同じ高さに保つ。手元に持つのは 300 件まで。×・暗い所・Esc で閉じる。↗ はリンクを開く。
 */
{
  const ctx = await browser.newContext({ viewport: { width: 700, height: 800 } });
  const p = await ctx.newPage();
  p.on("pageerror", (error) => errors.push(error.message));
  await addStub(p);
  await p.goto(PAGE, { waitUntil: "load" });
  await p.evaluate(() => {
    localStorage.clear();
    window.__zoomData(600);
    sessionStorage.setItem("__fresh", "true");
  });
  await p.reload({ waitUntil: "load" });
  await p.waitForSelector("#flow .stream");
  await p.waitForTimeout(300);
  const zoomCalls = async () => (await p.evaluate(() => window.__calls())).filter((c) => c.tool === "get_persona" && (c.input.oldest_first || c.input.before !== undefined || c.input.until_at !== undefined)).map((c) => c.input);
  const state = () => p.evaluate(() => {
    const el = document.getElementById("zoomScroll");
    if (!el) return null;
    const items = [...el.querySelectorAll(".ztl > li.zi")];
    const sel = el.querySelector(".ztl > li.zi.sel");
    const box = el.getBoundingClientRect();
    return {
      seqs: items.map((li) => Number(li.dataset.seq)),
      sel: sel ? Number(sel.dataset.seq) : null,
      off: sel ? Math.abs(sel.getBoundingClientRect().top + sel.offsetHeight / 2 - (box.top + el.clientHeight / 2)) : null,
      loading: [...el.querySelectorAll(".zload")].map((n) => n.textContent.trim()),
    };
  });
  const press = (sel) => p.$eval(sel, (el) => el.click());
  /** 詳細のタブから「ログ」のタブに戻る（1 列では、行を押すと詳細のタブに替わる）。戻れたか。 */
  const closed = async () => {
    await p.click("#tab-log");
    await p.waitForTimeout(350);
    return p.evaluate(() => !!document.getElementById("flow") && !document.getElementById("zoomScroll"));
  };
  const seqOf = (text) => Number(text.replace("出来事 ", ""));
  /** step を繰り返し、cond が真になるまで待つ（timeout ミリ秒まで）。cond が真になったか。 */
  const until = async (step, cond, timeout = 10_000) => {
    const end = Date.now() + timeout;
    while (Date.now() < end) {
      if (await cond()) return true;
      await step();
      await p.waitForTimeout(100);
    }
    return cond();
  };
  /** 見ている位置から上の端・下の端までの距離。 */
  const edges = () => p.evaluate(() => {
    const el = document.getElementById("zoomScroll");
    return { top: el.scrollTop, bottom: el.scrollHeight - el.scrollTop - el.clientHeight };
  });
  // 流れの下から 30 番目の記録の行を押す（後ろにシートの半分より多くの記録がある）
  const target = await p.$$eval("#flow .stream > .ev .evt", (els) => els.at(-30).textContent).then(seqOf);
  {
    const wrong = [];
    const before = (await zoomCalls()).length;
    await press(`#flow [data-zoom="${target}"]`);
    await p.waitForSelector("#zoomScroll .ztl");
    await p.waitForTimeout(800);
    const s = await state();
    if (s.sel !== target) wrong.push(`押した項目を印にしていない: ${s.sel}（${target}）`);
    if (s.off > 2) wrong.push(`押した項目がシートの真ん中にない（続けて読み足すと位置が動く）: ${s.off}px`);
    const calls = (await zoomCalls()).slice(before);
    // 開いたときは、押した項目を含めて前 5 件と後ろ 5 件だけを読む
    const [first, second, ...rest] = calls;
    const opened = [first, second];
    if (!opened.some((c) => c?.before === target + 1 && !c.oldest_first && c.limit === 5) || !opened.some((c) => c?.after === target && c.oldest_first === true && c.limit === 5)) {
      wrong.push(`開いたときに押した出来事の前後を 5 件ずつ読んでいない: ${JSON.stringify(opened)}`);
    }
    // 詳細は記録のフィールドだけを読む（要約やコンテキストの使用量を作らせない）
    if (!calls.length || calls.some((c) => c.events_only !== true)) wrong.push(`events_only を付けずに読んだ: ${JSON.stringify(calls)}`);
    if (!s.seqs.includes(target - 3) || !s.seqs.includes(target + 3)) wrong.push("押した出来事の前後が並んでいない");
    // 前後 5 件では画面が埋まらないので、足りない高さを 1 件の平均の高さで割った件数（10〜100）で、埋まるまで続けて読み足す
    if (!rest.length || rest.some((c) => !(c.limit >= 10 && c.limit <= 100))) wrong.push(`画面を埋める読みが 10〜100 件でない: ${JSON.stringify(rest)}`);
    if (!rest.some((c) => c.before !== undefined) || !rest.some((c) => c.oldest_first)) wrong.push(`上下の両方を読み足していない: ${JSON.stringify(rest)}`);
    if (rest.length > 4) wrong.push(`画面を埋めるのに何往復もした: ${rest.length} 回`);
    const e = await edges();
    if (e.top < 600 || e.bottom < 600) wrong.push(`読み足した後も端が近い（画面が埋まっていない）: 上 ${e.top}px、下 ${e.bottom}px`);
    report("詳細: 出来事の行を押すと、押した出来事の前（before）と後（after・oldest_first）を 5 件ずつ読み、押した項目をシートの真ん中に置く。画面が埋まるまで足りない高さに見合う件数で続けて読み足し、押した項目は真ん中のまま", wrong);
  }
  {
    const wrong = [];
    // 上の端へ戻すと、前を読み足す。読んでいる間は「前を読み込んでいます」を出し、読み足しても見ている項目は動かない
    await p.evaluate(() => window.__callDelay(400));
    const mark = await p.evaluate(() => {
      const el = document.getElementById("zoomScroll");
      el.scrollTop = 0;
      const li = el.querySelector(".ztl > li.zi");
      li.dataset.mark = "1";
      return li.getBoundingClientRect().top;
    });
    const callsBefore = (await zoomCalls()).length;
    await p.waitForTimeout(150);
    const mid = await state();
    if (!mid.loading.includes("前を読み込んでいます")) wrong.push(`読んでいる間に上の端に印を出していない: ${mid.loading.join()}`);
    // 端から離れるまで続けて読み足すので、読み終えるのを待つ
    await until(() => undefined, async () => !(await state()).loading.length, 5000);
    const at = await p.$eval('#zoomScroll [data-mark="1"]', (li) => li.getBoundingClientRect().top).catch(() => null);
    if (at === null || Math.abs(at - mark) > 1) wrong.push(`前を読み足すと見ている位置がずれる: ${mark} → ${at}`);
    const s = await state();
    if (s.seqs[0] >= mid.seqs[0]) wrong.push("前を読み足していない");
    if (s.loading.length) wrong.push(`読み終えても印が残る: ${s.loading.join()}`);
    const more = (await zoomCalls()).slice(callsBefore);
    if (!more.length || more.some((c) => c.before === undefined || c.limit !== 10)) wrong.push(`上の端で前を 10 件ずつ読んでいない: ${JSON.stringify(more)}`);
    // 読み続けても手元は 300 件まで。遠い側（下）を外す
    await p.evaluate(() => window.__callDelay(0));
    await until(() => p.evaluate(() => { document.getElementById("zoomScroll").scrollTop = 0; }), async () => (await state()).seqs[0] === 3, 30_000);
    const far = await state();
    if (far.seqs.length > 300) wrong.push(`手元に 300 件より多く持つ: ${far.seqs.length}`);
    if (far.seqs[0] !== 3) wrong.push(`den の一番古い出来事まで読まない: ${far.seqs[0]}`);
    if (far.seqs.includes(target)) wrong.push("遠く離れた側（押した項目のあたり）を外していない");
    report("詳細: 上の端に近づくと前を 10 件ずつ読み足し（読んでいる間は印を出す）、見ている位置を動かさない。手元は 300 件までにし、遠い側を外す", wrong);
  }
  {
    const wrong = [];
    // 下の端へ移ると、外した側を読み直す。見ている位置は動かない
    await p.evaluate(() => window.__callDelay(400));
    const mark = await p.evaluate(() => {
      const el = document.getElementById("zoomScroll");
      el.scrollTop = el.scrollHeight;
      const lis = el.querySelectorAll(".ztl > li.zi");
      const li = lis[lis.length - 1];
      li.dataset.mark = "2";
      return li.getBoundingClientRect().top;
    });
    const callsBefore = (await zoomCalls()).length;
    await p.waitForTimeout(150);
    const mid = await state();
    if (!mid.loading.includes("続きを読み込んでいます")) wrong.push(`読んでいる間に下の端に印を出していない: ${mid.loading.join()}`);
    await until(() => undefined, async () => !(await state()).loading.length, 5000);
    const more = (await zoomCalls()).slice(callsBefore);
    if (!more.length || more.some((c) => !c.oldest_first || c.limit !== 10)) wrong.push(`下の端で続きを 10 件ずつ読んでいない: ${JSON.stringify(more)}`);
    const at = await p.$eval('#zoomScroll [data-mark="2"]', (li) => li.getBoundingClientRect().top).catch(() => null);
    if (at === null || Math.abs(at - mark) > 1) wrong.push(`続きを読み足すと見ている位置がずれる: ${mark} → ${at}`);
    const s = await state();
    if (s.seqs.at(-1) <= mid.seqs.at(-1)) wrong.push("続きを読み足していない");
    if (s.seqs.length > 300) wrong.push(`手元に 300 件より多く持つ: ${s.seqs.length}`);
    await p.evaluate(() => window.__callDelay(0));
    report("詳細: 下の端に近づくと続きを 10 件ずつ読み足し（読んでいる間は印を出す）、見ている位置を動かさない", wrong);
  }
  {
    const wrong = [];
    if (!(await closed())) wrong.push("ログのタブに戻れない");
    // 吹き出しを押すと、そのメッセージの記録を中心に開く
    for (const id of [1, 2]) {
      const seq = await p.evaluate((i) => window.__msgSeq(i), id);
      await press(`#flow .bub[data-msg="${seq}"]`);
      await p.waitForSelector("#zoomScroll .ztl");
      await p.waitForTimeout(300);
      const s = await state();
      if (s.sel !== seq || s.off > 2) wrong.push(`吹き出し ${id} を押して、その出来事（${seq}）を真ん中にして開いていない: ${s.sel} ${s.off}px`);
      // Esc では詳細のタブのまま
      await p.keyboard.press("Escape");
      await p.waitForTimeout(200);
      if (!(await p.$("#zoomScroll .zi.sel"))) wrong.push("Esc で詳細を捨てた");
      if (!(await closed())) wrong.push("ログのタブに戻れない");
    }
    report("詳細: 吹き出しを押すと、詳細のタブに替えて、そのメッセージの出来事を真ん中にして開く。Esc では閉じず、ログのタブで戻る", wrong);
  }
  {
    const wrong = [];
    // 吹き出しを長押しすると、詳細を開かずに、その下にフラグのメニューを出す。「要約がおかしい」を選ぶと flag_digest を呼び、レスポンスを待たずに旗を出す。
    // フラグの付いた吹き出しを長押しすると「フラグを外す」を出し、選ぶと外す。失敗したら戻して知らせる。外を押すか Esc で、フラグを変えずに閉じる
    // 吹き出しの data-msg はメッセージの記録の seq
    const s1 = await p.evaluate(() => window.__msgSeq(1));
    const s2 = await p.evaluate(() => window.__msgSeq(2));
    const bub = (id) => `#flow .bub[data-msg="${id === 1 ? s1 : s2}"]`;
    const marked = () => p.$(`#flow .msg:has(.bub[data-msg="${s1}"]) .bmark`).then(Boolean);
    const menuItem = () => p.evaluate(() => {
      const menu = document.getElementById("flagMenu");
      const b = menu?.querySelector("[data-flag-set]");
      return b ? { id: Number(b.dataset.flag), set: b.dataset.flagSet, text: b.textContent.trim(), under: menu.closest(".msg")?.querySelector(".bub").getBoundingClientRect().bottom <= menu.getBoundingClientRect().top } : null;
    });
    const longPress = async (sel, ms = 650) => {
      await p.$eval(sel, (el) => el.scrollIntoView({ block: "center" }));
      await p.waitForTimeout(100);
      const r = await p.$eval(sel, (el) => { const b = el.getBoundingClientRect(); return { x: b.left + b.width / 2, y: b.top + b.height / 2 }; });
      await p.mouse.move(r.x, r.y);
      await p.mouse.down();
      await p.waitForTimeout(ms);
      await p.mouse.up();
      await p.waitForTimeout(150);
    };
    const choose = () => p.click("#flagMenu [data-flag-set]");
    const flagCalls = async () => (await p.evaluate(() => window.__calls())).filter((c) => c.tool === "flag_digest").map((c) => c.input);
    const callsBefore = (await flagCalls()).length;
    if (await p.$("#flow .bflag")) wrong.push("吹き出しの横に印のボタンが残っている");
    if (await marked()) wrong.push("印のない吹き出しに旗がある");
    // 短く押して離しても、メニューは出さない
    await longPress(bub(1), 150);
    if (await menuItem()) wrong.push("短く押してもメニューを出す");
    if (await p.$("#zoomScroll .ztl")) await closed();
    await longPress(bub(1));
    let item = await menuItem();
    if (!item || item.id !== s1 || item.set !== "on" || item.text !== "要約がおかしい" || !item.under) wrong.push(`長押しで吹き出しの下に「要約がおかしい」を出さない: ${JSON.stringify(item)}`);
    if (await p.$("#zoomScroll .ztl")) { wrong.push("長押しで詳細を開く"); await closed(); }
    // 外を押すと、フラグを変えずに閉じる（詳細も開かない）
    await p.click(bub(1));
    await p.waitForTimeout(150);
    if (await menuItem()) wrong.push("外を押してもメニューが閉じない");
    if (await p.$("#zoomScroll .ztl")) { wrong.push("メニューを閉じる押下で詳細を開く"); await closed(); }
    // Esc で閉じる
    await longPress(bub(1));
    await p.keyboard.press("Escape");
    await p.waitForTimeout(100);
    if (await menuItem()) wrong.push("Esc でメニューが閉じない");
    if ((await flagCalls()).length !== callsBefore) wrong.push("閉じただけで flag_digest を呼んだ");
    await p.evaluate(() => window.__laterDelay(300));
    await longPress(bub(1));
    await choose();
    await p.waitForTimeout(50);
    if (await menuItem()) wrong.push("選んでもメニューが閉じない");
    if (!(await marked())) wrong.push("返事を待たずに旗を出さない");
    await p.waitForTimeout(400);
    if (!(await marked())) wrong.push("返事の後に旗が消えた");
    if (await p.$("#zoomScroll .ztl")) { wrong.push("メニューを選ぶと詳細を開く"); await closed(); }
    // 右クリック（contextmenu）でも開く。フラグの付いた吹き出しは「フラグを外す」
    await p.click(bub(1), { button: "right" });
    await p.waitForTimeout(150);
    item = await menuItem();
    if (!item || item.set !== "off" || item.text !== "フラグを外す") wrong.push(`印の付いた吹き出しの右クリックで「フラグを外す」を出さない: ${JSON.stringify(item)}`);
    if (item) await choose();
    await p.waitForTimeout(400);
    if (await marked()) wrong.push("「フラグを外す」を選んでも旗が消えない");
    await p.evaluate(() => window.__laterFail(true));
    await longPress(bub(1));
    await choose();
    await p.waitForSelector("#toasts .toast", { timeout: 2000 }).catch(() => wrong.push("失敗しても知らせを出さない"));
    await p.waitForTimeout(400);
    if (await marked()) wrong.push("失敗しても旗が残る");
    await p.evaluate(() => { window.__laterFail(false); window.__laterDelay(0); });
    const got = (await flagCalls()).slice(callsBefore);
    if (JSON.stringify(got) !== JSON.stringify([{ message: s1, flagged: true }, { message: s1, flagged: false }, { message: s1, flagged: true }])) wrong.push(`flag_digest の引数が違う: ${JSON.stringify(got)}`);
    // 作り直せない要約（flaggable が false）の吹き出しは、長押ししてもメニューを出さない
    if (await p.$(bub(2))) {
      await longPress(bub(2));
      if (await menuItem()) wrong.push("作り直せない要約の吹き出しの長押しでメニューを出す");
      if (await p.$("#zoomScroll .ztl")) await closed();
    }
    // 返ったリビジョンの書き換えが届いた後は記録の値を使う（ほかのコンソールで外されたら外れる）
    await longPress(bub(1));
    await choose();
    await p.waitForTimeout(300);
    await p.evaluate(() => window.__poll());
    await p.waitForTimeout(500);
    if (!(await marked())) wrong.push("返った版の書き換えが届いた後に旗が消えた");
    await p.evaluate((s) => { window.__editMessage(s, { flagged_at: null }); window.__poll(); }, s1);
    await p.waitForTimeout(500);
    if (await marked()) wrong.push("返った版より新しい書き換えが届いても、選んだ値を当て続ける");
    // メニューの外の操作は、閉じたうえで通す（絞り込みのメニューが開く）
    await longPress(bub(1));
    await p.click("[data-feed-toggle]");
    await p.waitForTimeout(150);
    if (await menuItem()) wrong.push("外の操作でメニューが閉じない");
    if (!(await p.$("#feedMenu:not([hidden])"))) wrong.push("メニューを開いている間の外の操作が通らない");
    await p.keyboard.press("Escape");
    // 長押しでメニューを開いたら、ほかに開いているメニュー（絞り込み）を閉じる
    await p.click("[data-feed-toggle]");
    await p.waitForSelector("#feedMenu:not([hidden])", { timeout: 2000 }).catch(() => wrong.push("絞り込みのメニューが開かない"));
    await longPress(bub(1));
    if (!(await menuItem())) wrong.push("絞り込みのメニューを開いたまま長押ししても、印のメニューを出さない");
    if (await p.$("#feedMenu:not([hidden])")) wrong.push("長押しで印のメニューを開いても、絞り込みのメニューが開いたまま");
    await p.keyboard.press("Escape");
    // 開いている間にその行が作り直しに入ったら、メニューを閉じる。次の押下は食わず、新しい要約が届いてもメニューを出し直さない
    await longPress(bub(1));
    const digest = await p.$eval(bub(1), (el) => el.textContent);
    await p.evaluate((s) => { window.__editMessage(s, { digest: null }); window.__poll(); }, s1);
    await p.waitForSelector(`${bub(1)}.pending`, { timeout: 3000 }).catch(() => wrong.push("作り直しに入った行が点にならない"));
    if (await menuItem()) wrong.push("作り直しに入ってもメニューが残る");
    await p.evaluate(([s, d]) => { window.__editMessage(s, { digest: d }); window.__poll(); }, [s1, digest]);
    await p.waitForSelector(`${bub(1)}:not(.pending)`, { timeout: 3000 }).catch(() => undefined);
    await p.waitForTimeout(200);
    if (await menuItem()) wrong.push("新しい要約が届いたらメニューが出直した");
    await p.click("[data-feed-toggle]");
    await p.waitForTimeout(150);
    if (!(await p.$("#feedMenu:not([hidden])"))) wrong.push("作り直しで消えたメニューの後の押下が食われた");
    await p.keyboard.press("Escape");
    report("ログ: 作り直せる要約の吹き出しを長押しすると、詳細を開かずに下へ印のメニューを出し、選ぶと flag_digest で印を付け外しして、返事を待たずに旗を出す。外を押す・Esc で閉じ、外の操作は通す。失敗したら戻して知らせる。返った版の書き換えが届いたら出来事の値を使う。開いているメッセージが作り直しに入ったら閉じる", wrong);
  }
  {
    const wrong = [];
    // ↗ はリンクを開き、詳細は開かない
    const link = await p.$$eval("#flow .stream > .ev.link a.ext", (as) => as.at(-1)?.getAttribute("href") ?? null);
    if (!link) wrong.push("リンクのある行がない");
    else {
      // 開いた先には外へ出ずに空のページで答える
      await ctx.route("https://github.com/**", (route) => route.fulfill({ status: 200, contentType: "text/html", body: "" }));
      const popup = ctx.waitForEvent("page", { timeout: 3000 }).catch(() => null);
      await p.$$eval("#flow .stream > .ev.link a.ext", (as) => as.at(-1).click());
      const opened = await popup;
      if (opened) await opened.waitForLoadState().catch(() => undefined);
      if (!opened || opened.url() !== link) wrong.push(`↗ でリンクを開かない: ${opened?.url()}`);
      await p.waitForTimeout(300);
      if (await p.evaluate(() => !document.getElementById("flow") || !!document.getElementById("zoomScroll"))) wrong.push("↗ を押すと詳細も開く");
      if (opened) await opened.close();
    }
    report("詳細: リンクのある行は、右端の ↗ だけがリンクを開く", wrong);
  }
  {
    const wrong = [];
    // 後ろ側だけ読めなかったら、理由と「読み直す」を出し、押すと読み直す
    await p.evaluate(() => window.__afterFail(1));
    await press(`#flow [data-zoom="${target}"]`);
    await p.waitForSelector("#zoomScroll [data-zoom-retry]", { timeout: 3000 }).catch(() => wrong.push("片方が読めなくても「読み直す」を出さない"));
    if (await p.evaluate(() => !!document.querySelector("#zoomScroll .ztl"))) wrong.push("片方が読めないのに出来事を並べた");
    await press("#zoomScroll [data-zoom-retry]").catch(() => undefined);
    await p.waitForSelector("#zoomScroll .ztl", { timeout: 3000 }).catch(() => wrong.push("「読み直す」で読み直さない"));
    await p.waitForTimeout(300);
    const s = await state();
    if (s && s.sel !== target) wrong.push(`読み直した後に押した項目の印がない: ${s.sel}`);
    report("詳細: 前か後のどちらかが読めなければ、理由と「読み直す」を出し、押すと読み直す", wrong);
  }
  {
    const wrong = [];
    const toBottom = () => p.evaluate(() => { const el = document.getElementById("zoomScroll"); el.scrollTop = el.scrollHeight; });
    const newestDen = () => p.evaluate(() => JSON.parse(sessionStorage.getItem("__den")).events[0].seq);
    // 開いた後に起きた記録は、下端の近くを見ていれば、見張りで手元に届いたら下端に足す。詳細のために get_persona を読み直さない
    // 下端まで読み終えて、下端の近くにいるまで下へ移る
    await until(toBottom, async () => (await state()).seqs.at(-1) === (await newestDen()) && !(await state()).loading.length && (await edges()).bottom < 600);
    const before = (await state()).seqs.at(-1);
    let calls = (await zoomCalls()).length;
    await p.evaluate(() => window.__add(2));
    await p.evaluate(() => window.__poll());
    await p.waitForTimeout(500);
    const after = (await state()).seqs.at(-1);
    if (after !== before + 6) wrong.push(`下端の近くで、開いた後に起きた出来事を足さない: ${before} → ${after}`);
    const extra = (await zoomCalls()).slice(calls).filter((c) => c.oldest_first);
    if (extra.length) wrong.push(`開いた後の出来事を拾うために get_persona を読んだ: ${JSON.stringify(extra)}`);
    // 下端から離れた所を読んでいる間は、足さず（項目を外して表示を飛ばさない）、下端に来たら読む
    await p.evaluate(() => { const el = document.getElementById("zoomScroll"); el.scrollTop = (el.scrollHeight - el.clientHeight) / 2; });
    await p.waitForTimeout(300);
    const far = await state();
    await p.evaluate(() => window.__add(2));
    await p.evaluate(() => window.__poll());
    await p.waitForTimeout(500);
    const still = await state();
    if (still.seqs.at(-1) !== far.seqs.at(-1) || still.seqs[0] !== far.seqs[0]) wrong.push(`下端から離れた所を読んでいる間に、項目を足すか外した: ${far.seqs[0]}〜${far.seqs.at(-1)} → ${still.seqs[0]}〜${still.seqs.at(-1)}`);
    await toBottom();
    await p.waitForTimeout(500);
    if ((await state()).seqs.at(-1) !== (await newestDen())) wrong.push("下端に来ても、開いた後に起きた出来事を読まない");
    // 見張りで 100 件より多く届いて手元の記録に間が抜けたら、下端から続きを読み、間を抜かさない
    calls = (await zoomCalls()).length;
    await p.evaluate(() => window.__add(150));
    await p.evaluate(() => window.__poll());
    await until(toBottom, async () => (await state()).seqs.at(-1) === (await newestDen()), 30_000);
    const gap = (await state()).seqs;
    if (gap.at(-1) !== (await newestDen())) wrong.push(`間が抜けたときに、下端から続きを読まない: ${gap.at(-1)}`);
    const tail = gap.slice(-160);
    if (tail.some((s, i) => i && s !== tail[i - 1] + 3)) wrong.push("下端から読み足した出来事に間が抜けている");
    if (!(await zoomCalls()).slice(calls).some((c) => c.oldest_first && c.events_only)) wrong.push("間が抜けたときに、下端から get_persona（events_only）で読んでいない");
    report("詳細: 開いた後に起きた出来事を、下端の近くでは見張りから足し、離れていれば下端に来たときに読む。手元に間が抜けたら下端から読む", wrong);
    await closed();
  }
  {
    const wrong = [];
    // 表示中の人格がおいとまして一覧から外れたら、詳細も捨てる
    const last = await p.$$eval("#flow [data-zoom]", (els) => els.at(-1)?.dataset.zoom ?? null);
    if (last) await press(`#flow [data-zoom="${last}"]`);
    await p.waitForSelector("#zoomScroll .ztl", { timeout: 3000 }).catch(() => undefined);
    if (!(await p.evaluate(() => !!document.querySelector("#zoomScroll .ztl")))) wrong.push("詳細を開けない");
    await p.evaluate(() => window.__dropPersona("den"));
    await p.evaluate(() => window.__poll());
    await p.waitForTimeout(500);
    if (await p.evaluate(() => !!document.getElementById("zoomScroll"))) wrong.push("一覧から外れても詳細が残る");
    report("詳細: 表示中の人格が一覧から外れたら、詳細を捨てる", wrong);
  }
  await ctx.close();
}

/*
 * 詳細のタイムラインを、短い項目（1 行）が続く縦に長い画面で開く。押した項目の前の 5 件ではシートの半分に届かないので、
 * 画面を埋める読み足しの間も押した項目を真ん中に置き直し、埋め終えたら真ん中にある。
 */
{
  const ctx = await browser.newContext({ viewport: { width: 700, height: 1400 } });
  const p = await ctx.newPage();
  p.on("pageerror", (error) => errors.push(error.message));  await addStub(p);
  await p.goto(PAGE, { waitUntil: "load" });
  await p.evaluate(() => {
    localStorage.clear();
    window.__zoomData(600);
    sessionStorage.setItem("__fresh", "true");
  });
  await p.reload({ waitUntil: "load" });
  await p.waitForSelector("#flow .stream");
  await p.waitForTimeout(300);
  const wrong = [];
  // 流れの下から 80 番目の記録の行を押す（後ろに、縦に長い画面を埋めるより多くの記録がある）
  const target = await p.$$eval("#flow .stream > .ev .evt", (els) => els.at(-80).textContent).then((t) => Number(t.replace("出来事 ", "")));
  // 項目を 1 行（40px ほど）に詰める（時刻を隠し、上下の余白を減らす）
  await p.addStyleTag({ content: "#zoomScroll .ztl > li.zi { padding-top: 6px !important; padding-bottom: 6px !important; } #zoomScroll .ztime { display: none !important; }" });
  // 最初に読んだ 5 件と 5 件を描いたときの、押した項目より上の高さを測る
  await p.evaluate(() => {
    window.__firstZoom = null;
    const ob = new MutationObserver(() => {
      const el = document.getElementById("zoomScroll");
      const sel = el && el.querySelector(".ztl > li.zi.sel");
      if (!sel || window.__firstZoom) return;
      const lis = [...el.querySelectorAll(".ztl > li.zi")];
      window.__firstZoom = { count: lis.length, height: Math.max(...lis.map((li) => li.offsetHeight)), above: sel.offsetTop, half: el.clientHeight / 2 };
      ob.disconnect();
    });
    ob.observe(document.body, { childList: true, subtree: true });
  });
  await p.$eval(`#flow [data-zoom="${target}"]`, (el) => el.click());
  await p.waitForSelector("#zoomScroll .ztl", { timeout: 3000 });
  // 読み込み中が消え、上下とも端から 600px 離れる（画面が埋まる）まで待つ。埋まらなければ下の確かめで落とす
  const until = async (cond, timeout = 10_000) => {
    const end = Date.now() + timeout;
    while (Date.now() < end && !(await cond())) await p.waitForTimeout(100);
  };
  await until(() => p.evaluate(() => {
    const el = document.getElementById("zoomScroll");
    return !el.querySelector(".zload") && el.scrollTop >= 600 && el.scrollHeight - el.scrollTop - el.clientHeight >= 600;
  }));
  const first = await p.evaluate(() => window.__firstZoom);
  // 前提: 最初は押した項目を含めた前 5 件と後ろ 5 件で、項目は 1 行ほどの高さ。押した項目より上の分はシートの半分に届かない
  if (!first || first.count !== 10) wrong.push(`最初に前後 5 件ずつを描いていない: ${JSON.stringify(first)}`);
  else {
    if (first.height > 50) wrong.push(`項目が短くない: ${first.height}px`);
    if (first.above >= first.half) wrong.push(`押した項目より上がシートの半分に届いている（確かめにならない）: ${first.above}px / ${first.half}px`);
  }
  const s = await p.evaluate(() => {
    const el = document.getElementById("zoomScroll");
    const sel = el.querySelector(".ztl > li.zi.sel");
    const box = el.getBoundingClientRect();
    return {
      sel: sel ? Number(sel.dataset.seq) : null,
      off: sel ? Math.abs(sel.getBoundingClientRect().top + sel.offsetHeight / 2 - (box.top + el.clientHeight / 2)) : null,
      top: el.scrollTop,
      bottom: el.scrollHeight - el.scrollTop - el.clientHeight,
    };
  });
  if (s.sel !== target) wrong.push(`押した項目を印にしていない: ${s.sel}（${target}）`);
  if (s.off === null || s.off > 2) wrong.push(`画面を埋めた後に押した項目が真ん中にない: ${s.off}px`);
  if (s.top < 600 || s.bottom < 600) wrong.push(`画面が埋まっていない: 上 ${s.top}px、下 ${s.bottom}px`);
  const fills = (await p.evaluate(() => window.__calls())).filter((c) => c.tool === "get_persona" && c.input.limit !== undefined && c.input.limit !== 5).map((c) => c.input);
  // 埋める読みは 10〜100 件。両側とも最初の読みで足りない高さの分をまとめて読み、残りの小さな分だけを 10 件で読む（片側 2 回まで）
  const olds = fills.filter((c) => c.before !== undefined), news = fills.filter((c) => c.oldest_first);
  if (fills.some((c) => !(c.limit >= 10 && c.limit <= 100))) wrong.push(`埋める読みが 10〜100 件でない: ${JSON.stringify(fills)}`);
  if (!(olds[0]?.limit > 10) || !(news[0]?.limit > 10)) wrong.push(`縦に長い画面を埋める読みを、足りない高さに見合う件数で読んでいない: ${JSON.stringify(fills)}`);
  if (olds.length > 2 || news.length > 2) wrong.push(`画面を埋めるのに何往復もした: ${JSON.stringify(fills)}`);
  // 埋め終えた後に上の端へ近づけたら、10 件ずつ読み足す
  const before = fills.length;
  await p.evaluate(() => { document.getElementById("zoomScroll").scrollTop = 0; });
  const laterCalls = async () => (await p.evaluate(() => window.__calls())).filter((c) => c.tool === "get_persona" && c.input.limit !== undefined && c.input.limit !== 5).map((c) => c.input).slice(before);
  await until(async () => (await laterCalls()).length > 0 && !(await p.evaluate(() => !!document.querySelector("#zoomScroll .zload"))), 5000);
  const later = await laterCalls();
  if (!later.length || later.some((c) => c.limit !== 10)) wrong.push(`埋め終えた後の端の読み足しが 10 件ずつでない: ${JSON.stringify(later)}`);
  report("詳細: 短い項目が続く縦に長い画面でも、画面を埋める読み足しの間は押した項目を真ん中に置き直し、足りない高さに見合う件数で読む。埋め終えたら端では 10 件ずつ", wrong);
  await ctx.close();
}

/*
 * 3 列（幅 1600px）の詳細の列。何も押していなければ一番新しい記録を一番下に見せ、マークは付けない。新しい記録が届いたら一番下についていく。
 * ログの行や吹き出しを押すと、シートを開かずに詳細の列の内容を押した項目を真ん中にした前後に差し替える。Esc では消さない。
 */
{
  const wrong = [];
  const ctx = await browser.newContext({ viewport: { width: 1600, height: 820 } });
  const p = await ctx.newPage();
  p.on("pageerror", (error) => errors.push(error.message));
  await addStub(p);
  await p.goto(PAGE, { waitUntil: "load" });
  await p.evaluate(() => {
    localStorage.clear();
    window.__zoomData(600);
    sessionStorage.setItem("__fresh", "true");
  });
  await p.reload({ waitUntil: "load" });
  await p.waitForSelector("#flow .stream");
  await p.waitForSelector("#zoomScroll .ztl");
  const until = async (cond, timeout = 5000) => {
    const end = Date.now() + timeout;
    while (Date.now() < end && !(await cond())) await p.waitForTimeout(100);
    return cond();
  };
  const col = () => p.evaluate(() => {
    const el = document.getElementById("zoomScroll");
    const items = [...el.querySelectorAll(".ztl > li.zi")];
    const sel = el.querySelector(".ztl > li.zi.sel");
    const box = el.getBoundingClientRect();
    return {
      inCol: !!el.closest(".zcol"),
      sheet: !!document.getElementById("zoomSheet"),
      last: items.length ? Number(items.at(-1).dataset.seq) : null,
      rest: el.scrollHeight - el.clientHeight - el.scrollTop,
      sel: sel ? Number(sel.dataset.seq) : null,
      off: sel ? Math.abs(sel.getBoundingClientRect().top + sel.offsetHeight / 2 - (box.top + el.clientHeight / 2)) : null,
      loading: !!el.querySelector(".zload"),
    };
  });
  // 何も押していなければ、一番新しい記録（seq 1800）を一番下に見せる
  await until(async () => { const c = await col(); return c.last === 1800 && c.rest < 2 && !c.loading; });
  let c = await col();
  if (!c.inCol || c.sheet) wrong.push(`詳細を列の中に出していない: ${JSON.stringify(c)}`);
  if (c.last !== 1800 || c.rest >= 2) wrong.push(`一番新しい出来事を一番下に見せていない: ${JSON.stringify(c)}`);
  if (c.sel !== null) wrong.push(`何も押していないのに印がある: ${c.sel}`);
  // 新しい記録が届いたら、一番下についていく
  await p.evaluate(() => { window.__add(3); window.__poll(); });
  if (!(await until(async () => { const x = await col(); return x.last === 1809 && x.rest < 2; }))) wrong.push(`届いた出来事についていかない: ${JSON.stringify(await col())}`);
  // ログの行を押すと、シートを開かずに詳細の列を差し替え、押した項目を真ん中に置く
  const target = await p.$$eval("#flow .stream > .ev .evt", (els) => Number(els.at(-40).textContent.replace("出来事 ", "")));
  await p.$eval(`#flow [data-zoom="${target}"]`, (el) => el.click());
  await until(async () => { const x = await col(); return x.sel === target && !x.loading && x.off !== null && x.off <= 2; });
  await p.waitForTimeout(300);
  c = await col();
  if (c.sheet) wrong.push("ログの行を押すとシートを開く");
  if (c.sel !== target) wrong.push(`押した項目に差し替えていない: ${c.sel}（${target}）`);
  if (c.off === null || c.off > 2) wrong.push(`押した項目が詳細の列の真ん中にない: ${c.off}px`);
  // 列は画面の高さに収まり、中でスクロールする
  const box = await p.evaluate(() => ({ col: document.getElementById("zoomScroll").getBoundingClientRect().bottom, h: innerHeight }));
  if (box.col > box.h + 0.5) wrong.push(`詳細の列が画面の高さに収まらない: ${box.col} / ${box.h}`);
  // 吹き出しを押しても、シートを開かずに差し替える
  const msg1 = await p.evaluate(() => window.__msgSeq(1));
  await p.$eval(`#flow [data-msg="${msg1}"]`, (el) => el.click());
  await until(async () => (await col()).sel === msg1);
  c = await col();
  if (c.sheet || c.sel !== msg1) wrong.push(`吹き出しを押して詳細の列を差し替えていない: ${JSON.stringify(c)}`);
  // Esc では消さない
  await p.keyboard.press("Escape");
  await p.waitForTimeout(300);
  c = await col();
  if (c.sel !== msg1) wrong.push(`Esc で詳細の列の中身が変わった: ${JSON.stringify(c)}`);
  // ログの列をホイールでスクロールしても、詳細の列は今の内容のまま
  const flowBox = await p.$eval("#flow", (el) => { const r = el.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; });
  await p.mouse.move(flowBox.x, flowBox.y);
  await p.mouse.wheel(0, -300);
  await p.waitForTimeout(300);
  if ((await col()).sel !== msg1) wrong.push("ログの列のスクロールで詳細の列の中身が変わった");
  // 詳細の列を人が一番下までスクロールしたら、線を外して新しい記録について行く
  const zBox = await p.$eval("#zoomScroll", (el) => { const r = el.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; });
  await p.mouse.move(zBox.x, zBox.y);
  const followed = await until(async () => {
    await p.mouse.wheel(0, 3000);
    await p.waitForTimeout(250);
    const x = await col();
    return x.sel === null && x.rest < 2;
  }, 10_000);
  if (!followed) wrong.push(`詳細の列を一番下までスクロールしても線が外れない: ${JSON.stringify(await col())}`);
  await p.mouse.move(flowBox.x, flowBox.y);
  await p.evaluate(() => { window.__add(1); window.__poll(); });
  if (!(await until(async () => { const x = await col(); return x.last === 1812 && x.rest < 2; }))) wrong.push(`一番下までスクロールした後に、届いた出来事について行かない: ${JSON.stringify(await col())}`);
  // 上へスクロールしたら、ついて行くのをやめて見ている位置を保つ
  await p.mouse.move(zBox.x, zBox.y);
  await p.mouse.wheel(0, -400);
  await p.waitForTimeout(400);
  const upTop = await p.evaluate(() => document.getElementById("zoomScroll").scrollTop);
  await p.mouse.move(flowBox.x, flowBox.y);
  await p.evaluate(() => { window.__add(1); window.__poll(); });
  await p.waitForTimeout(800);
  const upNow = await p.evaluate(() => document.getElementById("zoomScroll").scrollTop);
  if (Math.abs(upNow - upTop) > 1) wrong.push(`上へスクロールした後に、届いた出来事で位置が動いた: ${upTop} → ${upNow}`);
  // 2 列（ログと詳細）に狭めても、詳細の列を出したまま、見ている位置を保つ。3 列に戻しても同じ
  const seenTop = () => p.evaluate(() => {
    const el = document.getElementById("zoomScroll");
    if (!el) return null;
    const box = el.getBoundingClientRect();
    const li = [...el.querySelectorAll(".ztl > li.zi")].find((x) => x.getBoundingClientRect().bottom > box.top + 40);
    return li ? Number(li.dataset.seq) : null;
  });
  const seen0 = await seenTop();
  for (const w of [1200, 1600]) {
    await p.setViewportSize({ width: w, height: 820 });
    await p.waitForTimeout(400);
    const x = await col().catch(() => null);
    if (!x || !x.inCol || x.sheet) wrong.push(`幅 ${w}px で詳細を列に出していない: ${JSON.stringify(x)}`);
    const seen = await seenTop();
    if (seen === null || Math.abs(seen - seen0) > 6) wrong.push(`幅 ${w}px に変えると詳細の見ている位置がずれる: ${seen0} → ${seen}`);
  }
  report("詳細（3 列）: 何も押していなければ一番新しい出来事を一番下に見せ、届いた出来事についていく。ログの行や吹き出しを押すと、シートを開かずに詳細の列を押した項目の前後に差し替える。Esc では消さず、ほかの列のスクロールも効かせない。上へスクロールするとついて行くのをやめ、一番下までスクロールすると線を外してまたついて行く。2 列に狭めても詳細の列は見ている位置のまま", wrong);
  await ctx.close();
}

/*
 * 大きな画面（画面 1440×960、コンソールを 0.875 倍で描く）の、マウスで操作する 3 列（幅 1440px）で、スクロールバーを押したかの判定。
 * 押した位置の判定は、詳細の列の右端のスクロールバーの幅だけ。スクロールバーのすぐ左の内容を押してから位置が変わっても、人の操作とみなさず、届いた記録について一番下へ戻る。
 * スクロールバーを押してから位置が変わったら、人の操作とみなし、ついて行くのをやめて位置を保つ。
 * 要素の clientWidth はコンソールの px で返るので、画面の座標と比べるときは倍率を掛ける。html の clientWidth は画面の幅（innerWidth）のまま。スクロールバーが出るよう、--hide-scrollbars を外したブラウザで開く
 */
{
  const wrong = [];
  const bars = await chromium.launch({ ignoreDefaultArgs: ["--hide-scrollbars"] });
  const ctx = await bars.newContext({ viewport: { width: 1440, height: 820 }, screen: LARGE_SCREEN, hasTouch: false });
  const p = await ctx.newPage();
  p.on("pageerror", (error) => errors.push(error.message));
  await addStub(p);
  await p.goto(PAGE, { waitUntil: "load" });
  await p.evaluate(() => {
    localStorage.clear();
    window.__zoomData(600);
    sessionStorage.setItem("__fresh", "true");
  });
  await p.reload({ waitUntil: "load" });
  await p.waitForSelector("#flow .stream");
  await p.waitForSelector("#zoomScroll .ztl");
  const until = async (cond, timeout = 5000) => {
    const end = Date.now() + timeout;
    while (Date.now() < end && !(await cond())) await p.waitForTimeout(100);
    return cond();
  };
  const rest = () => p.evaluate(() => { const el = document.getElementById("zoomScroll"); return el.scrollHeight - el.clientHeight - el.scrollTop; });
  const last = () => p.evaluate(() => Number([...document.querySelectorAll("#zoomScroll .ztl > li.zi")].at(-1)?.dataset.seq));
  await until(async () => (await last()) === 1800 && (await rest()) < 2);
  const m = await p.evaluate(() => {
    const el = document.getElementById("zoomScroll");
    const r = el.getBoundingClientRect();
    const z = document.documentElement.currentCSSZoom;
    // スクロールバーの幅（画面の px）。内容の右端（バーの左端）は left + (clientLeft + clientWidth) × 倍率
    const inner = r.left + (el.clientLeft + el.clientWidth) * z;
    return { z, cols: document.querySelectorAll("#view .wcols > .wc").length, inner, right: r.right, bar: r.right - inner, y: r.top + r.height / 2, root: document.documentElement.clientWidth, iw: innerWidth };
  });
  if (m.z !== 0.875 || m.cols !== 3) wrong.push(`大きな画面の 3 列でない: ${JSON.stringify(m)}`);
  if (Math.abs(m.root - m.iw) > 0.5) wrong.push(`html の clientWidth が画面の幅と合わない: ${JSON.stringify(m)}`);
  if (m.bar < 8) wrong.push(`詳細の列にスクロールバーが出ていない: ${JSON.stringify(m)}`);
  // 押して、位置を上へ動かして、詳細の列の外（ドロワーの見出しの空いた所）で離す。
  // 押した所と離した所の共通の祖先に click が行くので、詳細の列の項目（.zi）を押したことにならない。届いた click の行き先も記録して確かめる
  const away = await p.evaluate(() => {
    const r = document.querySelector(".dhead").getBoundingClientRect();
    window.__clicks = [];
    document.addEventListener("click", (e) => window.__clicks.push(!!(e.target.closest && e.target.closest("#zoomScroll"))), true);
    return { x: r.left + 4, y: r.top + r.height / 2 };
  });
  const pressAndScroll = async (x) => {
    await p.mouse.move(x, m.y);
    await p.mouse.down();
    await p.evaluate(() => { document.getElementById("zoomScroll").scrollTop -= 400; });
    await p.waitForTimeout(400);
    await p.mouse.move(away.x, away.y);
    await p.mouse.up();
  };
  // スクロールバーのすぐ左（内容）を押した: 人の操作とみなさず、届いた記録で一番下へ戻る
  await pressAndScroll(m.inner - 3);
  await p.evaluate(() => { window.__add(1); window.__poll(); });
  if (!(await until(async () => (await last()) === 1803 && (await rest()) < 2))) wrong.push(`スクロールバーの左の中身を押しただけで、ついて行くのをやめた: ${JSON.stringify({ last: await last(), rest: await rest() })}`);
  // スクロールバーを押した: 人の操作とみなし、届いた記録でも位置を保つ
  await pressAndScroll(m.inner + m.bar / 2);
  const top = await p.evaluate(() => document.getElementById("zoomScroll").scrollTop);
  await p.evaluate(() => { window.__add(1); window.__poll(); });
  await p.waitForTimeout(800);
  const now = await p.evaluate(() => document.getElementById("zoomScroll").scrollTop);
  if (Math.abs(now - top) > 1) wrong.push(`スクロールバーを押して動かした後に、届いた出来事で位置が動いた: ${top} → ${now}`);
  const clicks = await p.evaluate(() => window.__clicks);
  if (clicks.some(Boolean)) wrong.push(`押した操作で詳細の列の中に click が届いた: ${JSON.stringify(clicks)}`);
  report("大きな画面（0.875 倍）の 3 列: スクロールバーを押したかは、詳細の列の右端のスクロールバーの幅だけで判定する（すぐ左の中身は人の操作とみなさない）", wrong);
  await ctx.close();
  await bars.close();
}

/*
 * ペインの並べ方が変わったときの引き継ぎ。2 列（幅 1200px。ドロワーを並べてログと詳細）で押した詳細は、3 列に広げても 2 列に戻しても詳細の列のまま（押した項目と線、見ている位置のまま）。
 * 1 列（幅 700px）に狭めるとログのタブのまま詳細を隠し、押した行をもう一度押すと押した項目を見せる。
 * 1 列と 2 列を行き来しても、ログの読んでいた位置を保つ（一番下にいたときは一番下）。
 */
{
  const wrong = [];
  const ctx = await browser.newContext({ viewport: { width: 1200, height: 820 } });
  const p = await ctx.newPage();
  p.on("pageerror", (error) => errors.push(error.message));
  await addStub(p);
  await p.goto(PAGE, { waitUntil: "load" });
  await p.evaluate(() => {
    localStorage.clear();
    window.__zoomData(600);
    sessionStorage.setItem("__fresh", "true");
  });
  await p.reload({ waitUntil: "load" });
  await p.waitForSelector("#flow .stream");
  await p.waitForTimeout(300);
  const until = async (cond, timeout = 5000) => {
    const end = Date.now() + timeout;
    while (Date.now() < end && !(await cond())) await p.waitForTimeout(100);
    return cond();
  };
  const zoomAt = () => p.evaluate(() => {
    const el = document.getElementById("zoomScroll");
    if (!el) return null;
    const sel = el.querySelector(".ztl > li.zi.sel");
    const box = el.getBoundingClientRect();
    const r = sel && sel.getBoundingClientRect();
    return { sheet: !!document.getElementById("zoomSheet"), col: !!el.closest(".zcol"), sel: sel ? Number(sel.dataset.seq) : null, at: r ? Math.round(r.top - box.top) : null, seen: !!r && r.top >= box.top && r.bottom <= box.bottom };
  });
  // 2 列で行を押すと、詳細の列を差し替える
  const target = await p.$$eval("#flow .stream > .ev .evt", (els) => Number(els.at(-40).textContent.replace("出来事 ", "")));
  await p.$eval(`#flow [data-zoom="${target}"]`, (el) => el.click());
  await until(async () => { const z = await zoomAt(); return !!z && z.sel === target; });
  await p.waitForTimeout(600);
  const inTwo = await zoomAt();
  if (!inTwo || inTwo.sheet || !inTwo.col) wrong.push(`2 列で押した行を詳細の列で開いていない: ${JSON.stringify(inTwo)}`);
  // 3 列に広げても、2 列に戻しても、詳細の列のまま（押した項目と線、見ている位置のまま）
  for (const w of [1600, 1200]) {
    await p.setViewportSize({ width: w, height: 820 });
    await p.waitForTimeout(400);
    const z = await zoomAt();
    if (!z || z.sheet || !z.col || z.sel !== target || !z.seen) wrong.push(`幅 ${w}px に変えると、押した詳細を詳細の列に引き継いでいない: ${JSON.stringify(z)}`);
    else if (Math.abs(z.at - inTwo.at) > 70) wrong.push(`幅 ${w}px に変えると詳細の見ている位置が大きくずれる: ${inTwo.at} → ${z.at}`);
  }
  // 1 列に狭めると、ログのタブのまま詳細を隠す。押した行をもう一度押すと、読み直さずに押した項目を見せる
  await p.setViewportSize({ width: 700, height: 820 });
  await p.waitForTimeout(400);
  if (await zoomAt()) wrong.push("1 列に狭めると、ログのタブの上に詳細を出す");
  await p.$eval(`#flow [data-zoom="${target}"]`, (el) => el.click());
  await p.waitForTimeout(600);
  const inTab = await zoomAt();
  if (!inTab || inTab.sheet || inTab.sel !== target || !inTab.seen) wrong.push(`1 列で押した行をもう一度押しても、押した詳細を見せない: ${JSON.stringify(inTab)}`);
  await p.click("#tab-log");
  await p.waitForTimeout(400);
  await p.setViewportSize({ width: 1200, height: 820 });
  await p.waitForTimeout(400);
  // 1 列と 2 列を行き来しても、ログの読んでいた位置を保つ
  const flowAt = (k) => p.evaluate((k) => {
    const el = document.getElementById("flow");
    const box = el.getBoundingClientRect();
    if (k === undefined) {
      const li = [...el.querySelectorAll(".stream > li.ev")].find((x) => x.getBoundingClientRect().top >= box.top + 200);
      return { k: li.dataset.k, at: li.getBoundingClientRect().top - box.top };
    }
    const li = el.querySelector(`.stream > li[data-k="${k}"]`);
    return { k, at: li ? li.getBoundingClientRect().top - box.top : null, rest: el.scrollHeight - el.clientHeight - el.scrollTop };
  }, k);
  await p.evaluate(() => { const el = document.getElementById("flow"); el.scrollTop = el.scrollTop - 1500; });
  await p.waitForTimeout(400);
  const read = await flowAt();
  for (const w of [700, 1200, 700]) {
    await p.setViewportSize({ width: w, height: 820 });
    await p.waitForTimeout(400);
    const now = await flowAt(read.k);
    if (now.at === null || Math.abs(now.at - read.at) > 2) wrong.push(`幅 ${w}px に変えるとログの読んでいた位置がずれる: ${read.at} → ${now.at}`);
  }
  // 1 列の詳細のタブにいる間に広げても、ログを離れたときの位置で見せる（ログが画面にないときは、覚えた位置を残す）
  {
    const at700 = await flowAt(read.k);
    await p.$eval(`#flow [data-zoom="${target}"]`, (el) => el.click());
    await p.waitForTimeout(400);
    await p.setViewportSize({ width: 1200, height: 820 });
    await p.waitForTimeout(400);
    const now = await flowAt(read.k);
    if (now.at === null || Math.abs(now.at - at700.at) > 2) wrong.push(`詳細のタブにいる間に広げると、ログの読んでいた位置がずれる: ${at700.at} → ${now.at}`);
    await p.setViewportSize({ width: 700, height: 820 });
    await p.waitForTimeout(400);
    await p.click("#tab-log");
    await p.waitForTimeout(400);
  }
  // 一番下にいたときは、一番下のまま
  await p.evaluate(() => { const el = document.getElementById("flow"); el.scrollTop = el.scrollHeight; });
  await p.waitForTimeout(400);
  for (const w of [1200, 700]) {
    await p.setViewportSize({ width: w, height: 820 });
    await p.waitForTimeout(400);
    const rest = await p.evaluate(() => { const el = document.getElementById("flow"); return el.scrollHeight - el.clientHeight - el.scrollTop; });
    if (rest >= 2) wrong.push(`幅 ${w}px に変えると一番下から離れる: ${rest}px`);
  }
  report("面の並べ方が変わったとき: 押した詳細は 2 列と 3 列の行き来で詳細の列のまま、1 列では詳細のタブで見せる。1 列と 2 列を行き来してもログの読んでいた位置を保つ", wrong);
  await ctx.close();
}

/*
 * イシューの列の初めの位置。一覧が後から届いても、人がイシューの列をスクロールするまでは初めの位置に合わせる。
 * ログの列とドロワーのスクロールでは、合わせ直すのをやめない。3 列のまま幅が変わっても、イシューの列は今の位置のまま。
 */
{
  const wrong = [];
  const ctx = await browser.newContext({ viewport: { width: 700, height: 820 } });
  const p = await ctx.newPage();
  p.on("pageerror", (error) => errors.push(error.message));
  await addStub(p);
  await p.goto(PAGE, { waitUntil: "load" });
  await p.evaluate(() => {
    localStorage.clear();
    window.__add(200);
    window.__closed(30);
    window.__workHold(true);
    sessionStorage.setItem("__fresh", "true");
  });
  await p.reload({ waitUntil: "load" });
  await p.waitForSelector("#flow .stream");
  await p.waitForTimeout(300);
  const colAt = () => p.evaluate(() => {
    const el = document.getElementById("wcol");
    if (!el) return null;
    return { top: Math.round(el.scrollTop), start: Math.round(parseFloat(el.style.getPropertyValue("--start")) || 0), mark: !!el.querySelector(".wolder"), rows: el.querySelectorAll(".work > li").length };
  });
  // 1 列から 3 列に広げる（イシューの列が新しくできる）。一覧はまだ届かない
  await p.setViewportSize({ width: 1600, height: 820 });
  await p.waitForSelector("#wcol");
  await p.waitForTimeout(200);
  // ログの列とドロワーの上でホイールを回しても、イシューの列の合わせ直しはやめない
  for (const sel of ["#flow", "#dlist"]) {
    const b = await p.$eval(sel, (el) => { const r = el.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; });
    await p.mouse.move(b.x, b.y);
    await p.mouse.wheel(0, -200);
    await p.waitForTimeout(200);
  }
  // 一覧が後から届く
  await p.evaluate(() => { window.__workHold(false); window.__poll(); });
  await p.waitForFunction(() => document.querySelectorAll("#wcol .work > li").length > 0);
  await p.waitForTimeout(400);
  const late = await colAt();
  if (!late.mark || late.start <= 0 || Math.abs(late.top - late.start) > 1) wrong.push(`一覧が後から届いたときに、イシューの列を初めの位置に合わせていない: ${JSON.stringify(late)}`);
  // 人がイシューの列をスクロールしたら、もう合わせ直さない。3 列のまま幅を変えても位置はそのまま
  const cb = await p.$eval("#wcol", (el) => { const r = el.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; });
  await p.mouse.move(cb.x, cb.y);
  await p.mouse.wheel(0, 300);
  await p.waitForTimeout(400);
  const moved = await colAt();
  for (const w of [1800, 1600]) {
    await p.setViewportSize({ width: w, height: 820 });
    await p.waitForTimeout(400);
    const now = await colAt();
    if (!now || Math.abs(now.top - moved.top) > 1) wrong.push(`幅 ${w}px に変えるとイシューの列の位置が変わる: ${moved.top} → ${now && now.top}`);
  }
  report("イシューの列: 1 列から広げて一覧が後から届いても初めの位置に合わせ、ログの列とドロワーのスクロールでは合わせ直しをやめない。3 列のまま幅が変わっても位置を保つ", wrong);
  await ctx.close();
}

/* ---------- アカウントのメニュー ---------- */
const menuOpen = (p) => p.evaluate(() => !document.getElementById("acctmenu").hidden);
const drawerOpen = (p) => p.evaluate(() => document.getElementById("drawer").classList.contains("open"));

// HTTP サーバーのコンソール（幅 360px、ドロワーを開いて使う）。アイコンで開き、外と Esc で閉じ、「ログアウト」で /logout に POST してログインの画面へ移る
{
  const wrong = [];
  const ctx = await browser.newContext({ viewport: { width: 360, height: 800 } });
  const web = await serveWeb({ scope: "den", css: PANEL.css, js: PANEL.js, answer: sceneAnswer(NORMAL.payloads) });
  const p = await ctx.newPage();
  p.on("pageerror", (error) => errors.push(error.message));
  await p.goto(`${web.origin}/p/den`, { waitUntil: "load" });
  await p.waitForSelector("#dlist .row", { state: "attached" });
  await p.click("#drawerBtn");
  await p.waitForSelector(".drawer.open");
  await p.click("#acctbtn");
  if (!(await menuOpen(p))) wrong.push("アイコンを押してもメニューが開かない");
  if ((await p.getAttribute("#acctbtn", "aria-expanded")) !== "true") wrong.push("開いてもアイコンが aria-expanded でない");
  await p.click("#acctbtn");
  if (await menuOpen(p)) wrong.push("アイコンをもう一度押しても閉じない");
  await p.click("#acctbtn");
  // ドロワーの見出しの空いた所
  await p.click(".dhead", { position: { x: 140, y: 20 } });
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
  if (new URL(p.url()).pathname !== "/p/den") wrong.push(`送れなかったのにページを移った: ${p.url()}`);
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
    await p.waitForSelector("#dlist .row", { state: "attached" });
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

// HTTP サーバーのコンソール（ペインを並べる幅 900px と、ドロワーを本文の横に並べる 1200px）。どの幅でも、ドロワーの一番下の段の「⚙ 設定」で開き、外と Esc で閉じる。
// フッターにはアイコンを置かず、ステータスバーを置く。開いたまま 1 列に狭めたら、メニューを閉じる
for (const width of [900, 1200]) {
  const wrong = [];
  const ctx = await browser.newContext({ viewport: { width, height: 800 } });
  const web = await serveWeb({ scope: "den", css: PANEL.css, js: PANEL.js, answer: sceneAnswer(NORMAL.payloads) });
  const p = await ctx.newPage();
  p.on("pageerror", (error) => errors.push(error.message));
  await p.goto(`${web.origin}/p/den`, { waitUntil: "load" });
  await p.waitForSelector("#dlist .row", { state: "attached" });
  const where = () => p.evaluate(() => {
    const btn = document.getElementById("acctbtn");
    return btn?.closest("#statusbar") ? "footer" : btn?.closest("#drawer .dfoot") ? "drawer" : null;
  });
  if ((await where()) !== "drawer") wrong.push(`「設定」がドロワーの一番下の段にない: ${await where()}`);
  if (!(await p.$("#statusbar .sline"))) wrong.push("面を並べる幅にステータスバーがない");
  // 並べられない幅では、ドロワーを重ねて出してから押す
  const docked = width >= 1140;
  if (!docked) {
    await p.click("#drawerBtn");
    await p.waitForSelector(".drawer.open");
    await p.waitForTimeout(300);
  }
  await p.click("#acctbtn");
  if (!(await menuOpen(p))) wrong.push("「設定」を押してもメニューが開かない");
  if ((await p.getAttribute("#acctbtn", "aria-expanded")) !== "true") wrong.push("開いても「設定」が aria-expanded でない");
  await p.click("#acctbtn");
  if (await menuOpen(p)) wrong.push("「設定」をもう一度押しても閉じない");
  // 外: ドロワーの見出しの空いた所と、（並べていれば）本文のヘッダーのバーの名前
  const outside = [["ドロワー", () => p.click(".dhead", { position: { x: 140, y: 20 } })]];
  if (docked) outside.push(["本文", () => p.click("#bhead .bpn")]);
  for (const [name, at] of outside) {
    await p.click("#acctbtn");
    await at();
    if (await menuOpen(p)) wrong.push(`${name}を押しても閉じない`);
  }
  if (await p.$("#zoomSheet, #splitSheet")) wrong.push("本文の空いた所を押したらシートが開いた");
  await p.click("#acctbtn");
  await p.keyboard.press("Escape");
  if (await menuOpen(p)) wrong.push("Esc で閉じない");
  if ((await p.getAttribute("#acctbtn", "aria-expanded")) !== "false") wrong.push("閉じても「設定」が aria-expanded のまま");
  // 開いたまま 1 列に狭めると、メニューを閉じる。「設定」はドロワーの一番下の段のまま
  await p.click("#acctbtn");
  await p.setViewportSize({ width: 360, height: 800 });
  await p.waitForFunction(() => !document.querySelector("#statusbar .sline"));
  await p.waitForTimeout(200);
  if ((await where()) !== "drawer") wrong.push(`幅を狭めると「設定」がドロワーの一番下の段にない: ${await where()}`);
  if (await menuOpen(p)) wrong.push("幅を狭めてもメニューが開いたまま");
  await p.setViewportSize({ width, height: 800 });
  await p.waitForFunction(() => !!document.querySelector("#statusbar .sline"));
  if ((await where()) !== "drawer" || (await p.$("#statusbar #acctbtn"))) wrong.push("幅を戻すと「設定」がフッターに移った");
  report(`アカウント: 幅 ${width}px のウェブの口でも、ドロワーの一番下の段の「設定」でメニューを開き、外・Esc で閉じる。1 列に狭めたら閉じる`, wrong);
  await ctx.close();
  await web.close();
}

// /logout が den に届いたが答えが返らなかったら（den はもうログインを消したかもしれない）、通知を出さずにログインの画面へ移る
{
  const wrong = [];
  const ctx = await browser.newContext({ viewport: { width: 700, height: 800 } });
  const web = await serveWeb({ scope: "den", css: PANEL.css, js: PANEL.js, answer: sceneAnswer(NORMAL.payloads) });
  const p = await ctx.newPage();
  p.on("pageerror", (error) => errors.push(error.message));
  await p.goto(`${web.origin}/p/den`, { waitUntil: "load" });
  await p.waitForSelector("#dlist .row", { state: "attached" });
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

// ステータスバー（ペインを並べる幅）のセッション名。session_url があれば押すとそのセッションを新しいタブで開き、なければリンクにならない
{
  for (const name of ["session-link", "session-nourl"]) {
    const wrong = [];
    const scene = scenes.find((s) => s.name === name);
    const me = scene.payloads.personas.find((x) => x.id === scene.scope);
    const ctx = await browser.newContext({ viewport: { width: 1000, height: 800 } });
    // 開いた先には外へ出ずに空のページで答える
    await ctx.route("https://claude.ai/**", (route) => route.fulfill({ status: 200, contentType: "text/html", body: "" }));
    const web = await serveWeb({ scope: scene.scope, css: PANEL.css, js: PANEL.js, answer: sceneAnswer(scene.payloads) });
    const p = await ctx.newPage();
    p.on("pageerror", (error) => errors.push(error.message));
    await p.goto(`${web.origin}/p/${encodeURIComponent(scene.scope)}`, { waitUntil: "load" });
    await p.waitForSelector("#statusbar .sess");
    const sess = await p.$eval("#statusbar .sess", (el) => ({ tag: el.tagName, href: el.getAttribute("href") }));
    if (me.session_url) {
      if (sess.tag !== "A" || sess.href !== me.session_url) wrong.push(`セッション名が session_url へのリンクでない: ${JSON.stringify(sess)}`);
      const url = p.url();
      const popup = ctx.waitForEvent("page", { timeout: 3000 }).catch(() => null);
      // アイコンの左上を押す
      const box = await p.$eval("#statusbar .sess", (el) => {
        const r = el.getBoundingClientRect();
        return { x: r.left + 1, y: r.top + 1 };
      });
      await p.mouse.click(box.x, box.y);
      const opened = await popup;
      if (opened) await opened.waitForLoadState().catch(() => undefined);
      if (!opened || opened.url() !== me.session_url) wrong.push(`押しても session_url を新しいタブで開かない: ${opened?.url()}`);
      if (p.url() !== url) wrong.push(`押したら盤のページを移った: ${p.url()}`);
      if (opened) await opened.close();
    } else if (sess.tag === "A" || sess.href !== null) wrong.push(`session_url がないのにリンクになっている: ${JSON.stringify(sess)}`);
    report(`セッション名（ウェブの口）: ${me.session_url ? "押すと session_url を新しいタブで開く" : "session_url がなければリンクにならない"}`, wrong);
    await ctx.close();
    await web.close();
  }
}

/* ---------- 人格の差し替え（HTTP サーバー） ----------
   オンラインの人格を 3 人にする（lunch もオンラインにする）。ドロワーの並びのオンラインの人格は den、den--調査担当、lunch の順。
   サポートもオンラインで置く（ドロワーでは lunch の後ろ）。払う操作と Alt+↑↓ の移る先には入らない。
   記録は人格ごとに違う文にし、どの人格の内容を出しているかを流れで見分ける。 */
{
  const support = { ...NORMAL.payloads.personas[0], id: "_support", repo: "_support", repo_full: "", display_name: "サポート", emoji: "🛟", role: null, caffeinate: false, session_url: "https://claude.ai/code/session_support", state: "online" };
  const personas = [...NORMAL.payloads.personas, support].map((p) => ({
    ...p,
    ...(p.id === "lunch" ? { state: "online", connection_known: true } : {}),
    events: [{ seq: 1, at: Date.now() - 60_000, kind: "den", text: `${p.id} の出来事`, tags: ["den"] }],
  }));
  const payloads = { ...NORMAL.payloads, personas };
  const base = sceneAnswer(payloads);
  const calls = [];
  const slow = { get_persona: 0, list_work: 0 }; // ツールの答えを遅らせる ms
  // 閉じた PR の数（番号 5000 から小さくなるほど古く、10 分おきに閉じた）。0 なら返さない
  let closedN = 0;
  // 後から閉じた PR の数（番号 5001 から大きくなるほど新しく、closedBase の後に 1 分おきに閉じた）
  let closedNew = 0;
  const closedBase = Date.now();
  // ホームの内容（list_timeline・list_working_issues）を返すか。ログを左右に払う確かめの間だけ立てる
  let homeAnswers = false;
  const closedPulls = (input) => {
    const pull = (number, at) => ({
      number, title: `閉じた PR ${number}`, state: "merged", url: `https://github.com/example/den/pull/${number}`, branch: `fix/${number}`,
      closes: [], cross_repository: false, created_at: 0, updated_at: 0, merged_at: at, closed_at: at,
    });
    const all = [
      ...Array.from({ length: closedNew }, (_, i) => pull(5000 + closedNew - i, closedBase + (closedNew - i) * 60_000)),
      ...Array.from({ length: closedN }, (_, i) => pull(5000 - i, closedBase - (i + 1) * 600_000)),
    ];
    const paged = input.closed_limit !== undefined || input.closed_before !== undefined;
    const rest = all.filter((p) => input.closed_before === undefined || p.closed_at < input.closed_before || (p.closed_at === input.closed_before && p.number < (input.closed_before_number ?? Infinity)));
    const limit = paged ? input.closed_limit ?? 10 : 3;
    return { closed_pulls: rest.slice(0, limit), closed_more: rest.length > limit };
  };
  const answer = async (tool, input) => {
    calls.push({ tool, input });
    if (slow[tool]) await new Promise((r) => setTimeout(r, slow[tool]));
    // issue と PR は問い合わせ済み（イシューのタブに数を出す）
    if (tool === "list_work") return { repo: input.repo, repo_full: `example/${input.repo}`, work_rev: 1, issues_at: Date.now(), pulls_at: Date.now(), issues: [], pulls: [], ...(closedN ? closedPulls(input) : {}) };
    // ホーム（払ってホームと行き来する確かめの間だけ）。タイムラインは空、着手中の issue は 1 つ（1 列のスイッチに issue の列が出る）
    if (homeAnswers && tool === "list_timeline") return { events: [], more: false, latest: 0 };
    if (homeAnswers && tool === "list_working_issues") {
      const owner = { id: "den", name: "den" };
      return { issues: [{ repo: "den", repo_full: "example/den", issue: 618, title: "着手中の issue", url: "https://github.com/example/den/issues/618", owner, working: [{ ...owner, at: Date.now() }], closed_at: null, pulls: [], events: [], events_more: false, questions: [], findings: [] }] };
    }
    return base(tool, input);
  };
  const web = await serveWeb({ css: PANEL.css, js: PANEL.js, answer });
  const ctx = await browser.newContext({ viewport: { width: 360, height: 800 }, hasTouch: true, isMobile: true });
  const p = await ctx.newPage();
  p.on("pageerror", (error) => errors.push(error.message));
  const cdp = await ctx.newCDPSession(p);
  const at = () => p.evaluate(() => decodeURIComponent(location.pathname));
  const shows = (id) => p.evaluate((id) => [...document.querySelectorAll("#flow .stream > .ev")].some((li) => li.textContent.includes(`${id} の出来事`)), id);
  const waitShows = (id) => p.waitForFunction((id) => [...document.querySelectorAll("#flow .stream > .ev")].some((li) => li.textContent.includes(`${id} の出来事`)), id, { timeout: 3000 }).then(() => true, () => false);
  const settle = () => p.waitForTimeout(350);
  /** 指で (x, y) から dx・dy だけ動かして離す（x の既定は、動かした先が画面に収まる位置）。hold なら離さない。 */
  const swipe = async (dx, dy = 0, { x = dx > 0 ? 80 : 280, y = 520, hold = false } = {}) => {
    await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] });
    for (let i = 1; i <= 10; i++) await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: x + (dx * i) / 10, y: y + (dy * i) / 10 }] });
    if (hold) return p.waitForTimeout(100);
    await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    await settle();
  };
  const offset = () => p.evaluate(() => document.getElementById("tabpanel")?.style.transform || "");

  await p.goto(`${web.origin}/p/${encodeURIComponent("den--調査担当")}`, { waitUntil: "load" });
  await p.waitForSelector("#flow .stream");
  await p.evaluate(() => { window.__same = true; });
  const pages = web.control.pages;

  // ドロワーの行。空いた所（名前と時刻の間）を押すと移り、ドロワーを閉じる
  {
    const wrong = [];
    await p.click("#drawerBtn");
    await p.waitForSelector(".drawer.open");
    // ドロワーを開き、滑り込み終えるのを待つ（指の位置を行の位置から決めるので）
    const openDrawer = async () => {
      if (!(await p.evaluate(() => document.getElementById("drawer").classList.contains("open")))) await p.click("#drawerBtn");
      // 左から出すので、左端が画面の左端に着いたら滑り込み終えた
      await p.waitForFunction(() => Math.abs(document.getElementById("drawer").getBoundingClientRect().left) <= 0.5);
    };
    await openDrawer();
    // 押している間は行の地を --surface-2 にする
    const row = (id) => `#dlist .row[data-go="${id}"]`;
    // 名前と時刻の間（時刻のない行は、名前と行の右端の内側の余白の間）
    const gap = async (id) => p.$eval(row(id), (li) => {
      const a = li.querySelector(".plink").getBoundingClientRect(), s = li.querySelector(".sub")?.getBoundingClientRect().left ?? li.getBoundingClientRect().right - 16;
      return { x: (a.right + s) / 2, y: a.top + a.height / 2 };
    });
    let g = await gap("lunch");
    await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: g.x, y: g.y }] });
    await p.waitForTimeout(200);
    const pressed = await p.$eval(row("lunch"), (li) => [getComputedStyle(li).backgroundColor, getComputedStyle(document.documentElement).getPropertyValue("--surface-2").trim()]);
    // 指を動かしたら（ドロワーのスクロール）マークを外し、押したことにしない
    await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: g.x, y: g.y + 300 }] });
    await cdp.send("Input.dispatchTouchEvent", { type: "touchCancel", touchPoints: [] });
    await settle();
    const probe = await p.evaluate((c) => { const d = document.createElement("div"); d.style.color = c; document.body.append(d); const v = getComputedStyle(d).color; d.remove(); return v; }, pressed[1]);
    if (pressed[0] !== probe) wrong.push(`押している間の行の地が --surface-2 でない: ${pressed[0]} / ${probe}`);
    if (await p.$eval(row("lunch"), (li) => getComputedStyle(li).backgroundColor !== "rgba(0, 0, 0, 0)")) wrong.push("指を動かしても行の地が戻らない");
    // 表示中の行を押したときは地を変えない
    {
      const sel = `${row("den--調査担当")} .sub`;
      const box = await p.locator(sel).boundingBox();
      await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: box.x + box.width / 2, y: box.y + box.height / 2 }] });
      await p.waitForTimeout(100);
      if (await p.$eval(sel, (el) => el.closest(".row").classList.contains("press"))) wrong.push("表示中の行を押したら行の地を変えた");
      await cdp.send("Input.dispatchTouchEvent", { type: "touchCancel", touchPoints: [] });
    }
    if ((await at()) !== "/p/den--調査担当") wrong.push(`行の外で離したのに移った: ${await at()}`);
    report("人格の差し替え: ドロワーの行を押している間は地を --surface-2 にし、指を動かしたら戻す。表示中の行は地を変えない", wrong);
  }

  // ドロワーの行を左へずらすと、右に電源のボタンが出る。押すとオンにする・オフにする（表示する人格はそのまま）。ずらしていない行は、どこを押しても移るだけ
  {
    const wrong = [];
    const row = (id) => `#dlist .row[data-go="${id}"]`;
    const openDrawer = async () => {
      if (!(await p.evaluate(() => document.getElementById("drawer").classList.contains("open")))) await p.click("#drawerBtn");
      await p.waitForFunction(() => Math.abs(document.getElementById("drawer").getBoundingClientRect().left) <= 0.5);
    };
    const pressed = (id) => p.$eval(row(id), (el) => el.classList.contains("press"));
    /** 行を指で左へ 90px ずらして離す。ずらしている間に行に押したマーク（.press）が付いたら、その数を返す。 */
    const slide = async (id) => {
      const b = await p.locator(row(id)).boundingBox();
      const x = b.x + b.width - 40, y = b.y + b.height / 2;
      let marked = 0;
      await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] });
      for (let i = 1; i <= 9; i++) {
        await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: x - 10 * i, y }] });
        if (await pressed(id)) marked++;
      }
      await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
      await settle();
      return marked;
    };
    const opened = (id) => p.evaluate((id) => document.querySelector(`#dlist .dsw[data-swipe="${id}"]`)?.classList.contains("open") ?? false, id);
    /** 行の右端（ずらすとボタンが出る所）を指で押す。 */
    const tapEnd = async (id) => {
      const b = await p.locator(`#dlist .dsw[data-swipe="${id}"]`).boundingBox();
      await p.touchscreen.tap(b.x + b.width - 32, b.y + b.height / 2);
      await settle();
    };
    for (const [id, tool, said] of [["windmill", "turn_on", "オンにする"], ["den", "turn_off", "オフにする"]]) {
      await openDrawer();
      if (await slide(id)) wrong.push(`${id} の行をずらしている間に、押した印（地）が付いた`);
      if (!(await opened(id))) { wrong.push(`${id} の行をずらしても開かない`); continue; }
      if ((await at()) !== "/p/den--調査担当") wrong.push(`${id} の行をずらしたら移った: ${await at()}`);
      const label = await p.getAttribute(`#pw-${id}`, "aria-label");
      if (label !== said) wrong.push(`${id} の電源のボタンの読み上げ名が「${said}」でない: ${label}`);
      const sent = calls.length;
      await tapEnd(id);
      await p.waitForTimeout(300);
      const acts = calls.slice(sent).filter((c) => ["turn_on", "turn_off"].includes(c.tool));
      if (acts.length !== 1 || acts[0].tool !== tool || acts[0].input.id !== id) wrong.push(`${id} の電源のボタンを押しても ${tool} だけを呼ばない: ${JSON.stringify(acts)}`);
      if ((await at()) !== "/p/den--調査担当") wrong.push(`${id} の電源のボタンを押したら移った: ${await at()}`);
      if (await opened(id)) wrong.push(`${id} の電源のボタンを押し終えても行が戻らない`);
      if (!(await p.evaluate(() => document.getElementById("drawer").classList.contains("open")))) wrong.push(`${id} の電源のボタンを押したらドロワーが閉じた`);
    }
    // 開いた行の名前を押すと、移らずに行を戻す。押している間も、押したマーク（地）は付けない
    await openDrawer();
    await slide("windmill");
    {
      const sent = calls.length;
      const b = await p.locator(`${row("windmill")} .plink`).boundingBox();
      await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: b.x + b.width / 2, y: b.y + b.height / 2 }] });
      await p.waitForTimeout(100);
      if (await pressed("windmill")) wrong.push("開いた行を押している間に、押した印（地）が付いた");
      await cdp.send("Input.dispatchTouchEvent", { type: "touchCancel", touchPoints: [] });
      await settle();
      if (!(await opened("windmill"))) wrong.push("開いた行に触れて離さずに取り消したら、行が戻った");
      await p.locator(`${row("windmill")} .plink`).tap();
      await settle();
      if (await opened("windmill")) wrong.push("開いた行を押しても戻らない");
      if ((await at()) !== "/p/den--調査担当") wrong.push(`開いた行を押したら移った: ${await at()}`);
      if (calls.length !== sent && calls.slice(sent).some((c) => ["turn_on", "turn_off"].includes(c.tool))) wrong.push("開いた行を押したら操作を呼んだ");
    }
    // キーで電源のボタンへ移ると行を開き、キーで押すと操作を呼んで行を戻す（開いたフラグを残さない）。フォーカスは行の名前へ移す
    await openDrawer();
    {
      await p.focus(`${row("windmill")} .plink`);
      await p.keyboard.press("Shift+Tab");
      await settle();
      const focused = await p.evaluate(() => document.activeElement?.id ?? null);
      if (focused !== "pw-windmill") wrong.push(`キーで電源のボタンへ移れない: ${focused}`);
      else {
        if (!(await opened("windmill"))) wrong.push("キーで電源のボタンへ移っても行を開かない");
        const sent = calls.length;
        await p.keyboard.press("Enter");
        await p.waitForTimeout(300);
        const acts = calls.slice(sent).filter((c) => ["turn_on", "turn_off"].includes(c.tool));
        if (acts.length !== 1 || acts[0].tool !== "turn_on" || acts[0].input.id !== "windmill") wrong.push(`キーで押しても turn_on だけを呼ばない: ${JSON.stringify(acts)}`);
        if (await opened("windmill")) wrong.push("キーで押した後も行が開いたまま");
        if (!(await p.evaluate(() => document.activeElement?.closest(".row")?.dataset.go === "windmill"))) wrong.push("キーで押した後、フォーカスが行の名前に移らない");
        if ((await at()) !== "/p/den--調査担当") wrong.push(`キーで押したら移った: ${await at()}`);
      }
    }
    // ずらしていない行の右端（ボタンが隠れている所）を押すと、操作を呼ばずに移るだけ
    await openDrawer();
    const sent = calls.length;
    await tapEnd("lunch");
    if ((await at()) !== "/p/lunch") wrong.push(`ずらしていない行の右端を押しても移らない: ${await at()}`);
    const acts = calls.slice(sent).filter((c) => ["turn_on", "turn_off"].includes(c.tool));
    if (acts.length) wrong.push(`ずらしていない行を押したら操作を呼んだ: ${JSON.stringify(acts)}`);
    report("ドロワーの行: 左へずらすと電源のボタンが出て、押すとオンにする（turn_on）・オフにする（turn_off）を呼び、行を戻す（移らない。キーで押したときも）。ずらしている行と開いた行には押した印を付けない。開いた行を押すと戻す。ずらしていない行は右端を押しても移るだけ", wrong);
  }

  // ドロワーの行の空いた所を押すと移り、ドロワーを閉じる。ページは読み直さない
  {
    const wrong = [];
    const row = (id) => `#dlist .row[data-go="${id}"]`;
    // 前の確かめで lunch へ移ったので、den--調査担当 に戻してから押す
    await p.click("#drawerBtn");
    await p.waitForFunction(() => Math.abs(document.getElementById("drawer").getBoundingClientRect().left) <= 0.5);
    await p.click(`${row("den--調査担当")} .sub`);
    await settle();
    await p.click("#drawerBtn");
    await p.waitForFunction(() => Math.abs(document.getElementById("drawer").getBoundingClientRect().left) <= 0.5);
    const g = await p.$eval(row("lunch"), (li) => {
      const a = li.querySelector(".plink").getBoundingClientRect(), s = li.querySelector(".sub")?.getBoundingClientRect().left ?? li.getBoundingClientRect().right - 16;
      return { x: (a.right + s) / 2, y: a.top + a.height / 2 };
    });
    await p.mouse.click(g.x, g.y);
    await settle();
    if ((await at()) !== "/p/lunch") wrong.push(`行の空いた所を押しても移らない: ${await at()}`);
    if (!(await waitShows("lunch"))) wrong.push("移った先の人格の出来事を出さない");
    if (await p.evaluate(() => document.getElementById("drawer").classList.contains("open"))) wrong.push("移ってもドロワーが閉じない");
    if ((await p.getAttribute(row("lunch"), "aria-current")) !== "true") wrong.push("移った先の行が表示中にならない");
    if (!(await p.evaluate(() => window.__same)) || web.control.pages !== pages) wrong.push("ページを読み直した");
    report("人格の差し替え: ドロワーの行の空いた所を押すと、ページを読み直さずにその人格へ移る", wrong);
  }

  // ログを左右に払う。並びのオンラインの人格は den、den--調査担当、lunch（ホームは den の前）
  {
    const wrong = [];
    homeAnswers = true;
    // 右へ払うと前（den--調査担当）へ。払っている間は本文がずれ、前の人格の名前がのぞく
    await swipe(200, 0, { hold: true });
    const mid = await p.evaluate(() => ({ t: document.getElementById("tabpanel").style.transform, peek: document.getElementById("swipePeek")?.hidden === false ? document.getElementById("swipePeek").textContent : null }));
    if (mid.t !== "translateX(200px)") wrong.push(`払っている間に本文が指についてずれない: ${mid.t}`);
    if (mid.peek !== "🦊 調査担当") wrong.push(`払っている間に前の人格の名前がのぞかない: ${mid.peek}`);
    await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    await settle();
    if ((await at()) !== "/p/den--調査担当") wrong.push(`右へ払っても前のオンラインの人格へ移らない: ${await at()}`);
    if (!(await waitShows("den--調査担当"))) wrong.push("右へ払った先の出来事を出さない");
    // 右へもう一度払うと den。オフラインの担当（デザイン、レビュー）は飛ばす。同じリポジトリなので issue と PR は読み直さない
    const works = calls.filter((c) => c.tool === "list_work").length;
    await swipe(200);
    if ((await at()) !== "/p/den") wrong.push(`右へ払っても den へ移らない: ${await at()}`);
    if (calls.filter((c) => c.tool === "list_work").length !== works) wrong.push("同じリポジトリの人格へ移ったのに list_work を読み直した");
    // 払い終えた後に触れた押下は、ふだんの押下として受ける（流れの行を押すと詳細を開く）
    // （ヘッドレスの Chromium は、払った直後の最初の指のタップに click を作らないことがあるので、押し直した click で確かめる）
    await p.click("#flow .stream > .ev .evopen");
    if (!(await p.waitForSelector("#zoomScroll", { timeout: 2000 }).then(() => true, () => false))) wrong.push("払った後に流れの行を押しても詳細を開かない");
    else {
      await p.click("#tab-log");
      await p.waitForSelector("#flow");
    }
    // 並びの最初のオンラインの人格（den）で右へ払うとホームへ。払っている間は「⌂ ホーム」（家のアイコン）がのぞく（#663）
    const peekNow = () => p.evaluate(() => {
      const el = document.getElementById("swipePeek");
      return el?.hidden === false ? { text: el.textContent, icon: !!el.querySelector(".swic:not([hidden]) svg") } : null;
    });
    const homeOffset = () => p.evaluate(() => document.getElementById("hpanel")?.style.transform || "");
    const homeTimeline = () => p.waitForSelector("#hpanel #htl", { timeout: 3000 }).then(() => true, () => false);
    await swipe(200, 0, { hold: true });
    const toHome = { t: await offset(), peek: await peekNow() };
    await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    await settle();
    if (toHome.t !== "translateX(200px)") wrong.push(`den で右へ払っている間に本文が指についてずれない: ${toHome.t}`);
    if (toHome.peek?.text !== "ホーム" || !toHome.peek.icon) wrong.push(`den で右へ払っている間に「⌂ ホーム」がのぞかない: ${JSON.stringify(toHome.peek)}`);
    if ((await at()) !== "/") wrong.push(`den で右へ払ってもホームへ移らない: ${await at()}`);
    if (!(await homeTimeline())) wrong.push("右へ払った先でホームのタイムラインを出さない");
    // 戻るで前の画面（den）に戻る。もう一度払ってホームへ
    await p.goBack();
    await settle();
    if ((await at()) !== "/p/den") wrong.push(`ホームから戻るで den に戻らない: ${await at()}`);
    await p.waitForSelector("#flow");
    await swipe(200);
    if ((await at()) !== "/") wrong.push(`den でもう一度右へ払ってもホームへ移らない: ${await at()}`);
    await homeTimeline();
    // ホームで右へ払っても移らず、ゴムのように戻る（名前はのぞかない）
    await swipe(200, 0, { hold: true });
    const rubber = { t: await homeOffset(), peek: await peekNow() };
    await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    await settle();
    if (rubber.t !== "translateX(60px)") wrong.push(`ホームで右へ払うと本文がゴムのように縮んでずれない: ${rubber.t}`);
    if (rubber.peek) wrong.push(`ホームで右へ払うと名前がのぞく: ${JSON.stringify(rubber.peek)}`);
    if ((await at()) !== "/") wrong.push(`ホームで右へ払ったら移った: ${await at()}`);
    if (await homeOffset()) wrong.push(`ホームで離しても本文が戻らない: ${await homeOffset()}`);
    // ホームで 1/3 に届かずに離すと戻る
    await swipe(-100);
    if ((await at()) !== "/") wrong.push(`ホームで 1/3 に届かないのに移った: ${await at()}`);
    if (await homeOffset()) wrong.push(`ホームで 1/3 に届かずに離しても本文が戻らない: ${await homeOffset()}`);
    // ホームで縦に動かしても移らない
    await swipe(-30, -300);
    if ((await at()) !== "/") wrong.push(`ホームで縦に動かしたら移った: ${await at()}`);
    // ホームで issue の列を出しているときは、左へ払っても移らない
    await p.click('#hswitch [data-home-tab="example/den#618"]');
    if (!(await p.waitForSelector("#hpanel #hissue", { timeout: 3000 }).then(() => true, () => false))) wrong.push("ホームのスイッチで issue の列を出せない");
    await swipe(-200);
    if ((await at()) !== "/") wrong.push(`ホームで issue の列を出しているときに左へ払ったら移った: ${await at()}`);
    // issue の列を選んだまま den へ移り（Alt+↓）、右へ払ってホームへ戻ると、タイムラインで着く（払って人格へ戻れる形）
    const key = async (k) => { await p.keyboard.press(k); await settle(); };
    await key("Alt+ArrowDown");
    if ((await at()) !== "/p/den") wrong.push(`ホームで Alt+↓ を押しても den へ移らない: ${await at()}`);
    await p.waitForSelector("#flow");
    await swipe(200);
    if ((await at()) !== "/") wrong.push(`issue の列を選んだまま den から右へ払ってもホームへ移らない: ${await at()}`);
    if (!(await homeTimeline())) wrong.push("issue の列を選んでいても、払ってホームへ移るとタイムラインで着かない");
    // イシューのタブを選んだままホームへ移り（Alt+↑）、左へ払って人格へ移ると、ログのタブで着く（払ってホームへ戻れる形）
    await key("Alt+ArrowDown");
    await p.click("#tab-issues");
    await settle();
    await key("Alt+ArrowUp");
    if ((await at()) !== "/") wrong.push(`イシューのタブで Alt+↑ を押してもホームへ移らない: ${await at()}`);
    await homeTimeline();
    // ホームのタイムラインで左へ払うと、並びの最初のオンラインの人格（den）へ。払っている間は den の名前がのぞく
    await swipe(-200, 0, { hold: true });
    const fromHome = { t: await homeOffset(), peek: await peekNow() };
    await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    await settle();
    if (fromHome.t !== "translateX(-200px)") wrong.push(`ホームで左へ払っている間に本文が指についてずれない: ${fromHome.t}`);
    if (fromHome.peek?.text !== "🦊 den" || fromHome.peek.icon) wrong.push(`ホームで左へ払っている間に den の名前がのぞかない: ${JSON.stringify(fromHome.peek)}`);
    if ((await at()) !== "/p/den") wrong.push(`ホームで左へ払っても最初の人格（den）へ移らない: ${await at()}`);
    if (!(await waitShows("den"))) wrong.push("ホームから左へ払った先の出来事を出さない");
    if ((await p.getAttribute("#tab-log", "aria-selected")) !== "true") wrong.push(`イシューのタブを選んでいても、ホームから払って移った先がログのタブで着かない: ${await p.getAttribute("#tab-log", "aria-selected")}`);
    homeAnswers = false;
    // 1/3（120px）に届かずに離すと戻る
    await swipe(-100);
    if ((await at()) !== "/p/den") wrong.push(`1/3 に届かないのに移った: ${await at()}`);
    if (await offset()) wrong.push(`1/3 に届かずに離しても本文が戻らない: ${await offset()}`);
    // 左へ払うと次（den--調査担当、その次は lunch）。端（lunch）より先へは移らない
    await swipe(-200);
    if ((await at()) !== "/p/den--調査担当") wrong.push(`左へ払っても次のオンラインの人格へ移らない: ${await at()}`);
    await swipe(-200);
    if ((await at()) !== "/p/lunch") wrong.push(`左へ払っても lunch へ移らない: ${await at()}`);
    // lunch の後ろのサポートはオンラインでも移る先にしない（左へ払っても名前がのぞかない）
    await swipe(-200, 0, { hold: true });
    const peekSupport = await p.evaluate(() => document.getElementById("swipePeek")?.hidden === false ? document.getElementById("swipePeek").textContent : null);
    await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    await settle();
    if (peekSupport) wrong.push(`lunch から左へ払うとサポートの名前がのぞく: ${peekSupport}`);
    if ((await at()) !== "/p/lunch") wrong.push(`端（lunch、サポートの手前）より先へ移った: ${await at()}`);
    // 縦のスクロールでは移らない
    await swipe(-30, -300);
    if ((await at()) !== "/p/lunch") wrong.push(`縦に動かしたら移った: ${await at()}`);
    // 画面のふちから始めた払いは受けない（ブラウザの戻る操作）
    await swipe(250, 0, { x: 8 });
    if ((await at()) !== "/p/lunch") wrong.push(`ふちから払ったら移った: ${await at()}`);
    if (!(await p.evaluate(() => window.__same)) || web.control.pages !== pages) wrong.push("ページを読み直した");
    report("人格の差し替え: ログを左へ払うと次、右へ払うと前のオンラインの人格へ移る（払う間は本文がずれて名前がのぞく）。最初の人格で右へ払うとホームへ（「⌂ ホーム」がのぞく）、ホームのタイムラインで左へ払うと最初の人格へ移り（着く先はタイムラインとログのタブ）、戻るで前の画面に戻る。1/3 に届かないと戻り、端（ホームと最後の人格）より先へは移らずに戻る。縦のスクロール、ふちからの払い、ホームの issue の列では移らない", wrong);
  }

  // 戻る・進むで前の人格に戻る。見たことのある人格は、den の答えを待たずに前の内容を出す
  {
    const wrong = [];
    slow.get_persona = 2000;
    await p.goBack();
    await p.waitForTimeout(100);
    if ((await at()) !== "/p/den--調査担当") wrong.push(`戻るで前の人格に戻らない: ${await at()}`);
    if (!(await shows("den--調査担当"))) wrong.push("見たことのある人格へ戻っても、前の中身をすぐに出さない");
    await p.goBack();
    await p.waitForTimeout(100);
    if ((await at()) !== "/p/den") wrong.push(`戻るをもう一度押しても den に戻らない: ${await at()}`);
    await p.goForward();
    await p.waitForTimeout(100);
    if ((await at()) !== "/p/den--調査担当") wrong.push(`進むで次の人格へ進まない: ${await at()}`);
    if (!(await shows("den--調査担当"))) wrong.push("進んだ先の中身をすぐに出さない");
    slow.get_persona = 0;
    if (!(await p.evaluate(() => window.__same)) || web.control.pages !== pages) wrong.push("ページを読み直した");
    // ハッシュだけが変わった戻る・進む（popstate）では、表示をそのままにする（ドロワーも閉じない）
    await p.click("#drawerBtn");
    await p.waitForSelector(".drawer.open");
    await p.evaluate(() => { location.hash = "x"; });
    await p.goBack();
    await p.waitForTimeout(200);
    if (!(await p.evaluate(() => document.getElementById("drawer").classList.contains("open")))) wrong.push("ハッシュだけが変わった戻るでドロワーが閉じた");
    if ((await at()) !== "/p/den--調査担当") wrong.push(`ハッシュだけが変わった戻るで人格が替わった: ${await at()}`);
    // 同じリポジトリの人格へ移って離れた den に、別のリポジトリ（lunch）から戻っても、issue と PR をすぐに出す
    await p.click('#dlist .row[data-go="lunch"] .sub');
    await settle();
    slow.list_work = 2000;
    await p.click("#drawerBtn");
    await p.waitForSelector(".drawer.open");
    await p.click('#dlist .row[data-go="den"] .sub');
    await p.waitForTimeout(150);
    if ((await at()) !== "/p/den") wrong.push(`ドロワーの行から den へ移らない: ${await at()}`);
    if (!(await p.$("#tab-issues .tn"))) wrong.push("別のリポジトリから戻ったら、issue と PR が読み込み中から始まる");
    slow.list_work = 0;
    await p.waitForTimeout(2000);
    // den--調査担当 に戻しておく（lunch、den--調査担当 の順に戻る）
    await p.goBack();
    await p.goBack();
    await settle();
    if ((await at()) !== "/p/den--調査担当") wrong.push(`戻るを 2 回押しても den--調査担当 に戻らない: ${await at()}`);
    // 移った後は、移った先の人格だけを読む（前の人格の見張りを止める）
    await p.waitForTimeout(2500);
    const sent = calls.length;
    await p.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
    await p.waitForTimeout(600);
    const others = calls.slice(sent).filter((c) => c.input.id && c.input.id !== "den--調査担当");
    if (others.length) wrong.push(`移る前の人格を読み続ける: ${others.map((c) => `${c.tool} ${c.input.id}`).join(", ")}`);
    report("人格の差し替え: 戻る・進むで前の人格へ戻り、見たことのある人格は前の中身（issue と PR も）をすぐに出す。ハッシュだけの戻るでは表示をそのままにする。移る前の人格は読まない", wrong);
  }

  // 払っても移らないところ: イシューのタブ、詳細のタブ、ペインを並べる幅（800px 以上）
  {
    const wrong = [];
    await p.click("#tab-issues");
    await settle();
    await swipe(-200, 0, { y: 600 });
    if ((await at()) !== "/p/den--調査担当") wrong.push(`イシューのタブで払ったら移った: ${await at()}`);
    await p.click("#tab-log");
    await settle();
    await p.click("#flow .stream > .ev [data-zoom], #flow .stream > .ev[data-zoom]").catch(() => p.click("#flow .stream > .ev"));
    await p.waitForSelector("#zoomScroll");
    await swipe(-200);
    if ((await at()) !== "/p/den--調査担当") wrong.push(`詳細のタブで払ったら移った: ${await at()}`);
    await p.click("#tab-log");
    await p.waitForSelector("#flow");
    await p.setViewportSize({ width: 900, height: 800 });
    await settle();
    await swipe(-300, 0, { x: 300 });
    if ((await at()) !== "/p/den--調査担当") wrong.push(`幅 900px で払ったら移った: ${await at()}`);
    report("人格の差し替え: イシューのタブ、詳細のタブ、面を並べる幅（800px 以上）では、払っても移らない", wrong);
  }

  // キーボードで人格を切り替える。Alt+↓ で次、Alt+↑ で前のオンラインの人格（den、den--調査担当、lunch）。端より先へは移らない。ペインを並べる幅でも 1 列でも効く
  {
    const wrong = [];
    const key = async (k) => { await p.keyboard.press(k); await settle(); };
    await p.evaluate(() => document.activeElement?.blur());
    await key("Alt+ArrowDown");
    if ((await at()) !== "/p/lunch") wrong.push(`幅 900px で Alt+↓ を押しても次の人格へ移らない: ${await at()}`);
    await key("Alt+ArrowDown");
    if ((await at()) !== "/p/lunch") wrong.push(`端（lunch、サポートの手前）で Alt+↓ を押したら移った: ${await at()}`);
    await key("Alt+ArrowUp");
    if ((await at()) !== "/p/den--調査担当") wrong.push(`Alt+↑ を押しても前の人格へ移らない: ${await at()}`);
    if (!(await waitShows("den--調査担当"))) wrong.push("Alt+↑ で移った先の出来事を出さない");
    await p.setViewportSize({ width: 360, height: 800 });
    await settle();
    await key("Alt+ArrowUp");
    if ((await at()) !== "/p/den") wrong.push(`幅 360px で Alt+↑ を押しても den へ移らない（オフラインの担当は飛ばす）: ${await at()}`);
    // 並びの最初のオンラインの人格（den）で Alt+↑ を押すとホームへ、ホームで Alt+↓ を押すと den へ戻る。ホームでの Alt+↑ は何もしない（#637）
    await key("Alt+ArrowUp");
    if ((await at()) !== "/") wrong.push(`先頭（den）で Alt+↑ を押してもホームへ移らない: ${await at()}`);
    await key("Alt+ArrowUp");
    if ((await at()) !== "/") wrong.push(`ホームで Alt+↑ を押したら移った: ${await at()}`);
    await key("Alt+ArrowDown");
    if ((await at()) !== "/p/den") wrong.push(`ホームで Alt+↓ を押しても最初の人格（den）へ移らない: ${await at()}`);
    if (!(await waitShows("den"))) wrong.push("ホームから Alt+↓ で移った先の出来事を出さない");
    // 修飾キーを足したときと、入力フィールドで打っているときは受けない
    await key("Alt+Shift+ArrowDown");
    if ((await at()) !== "/p/den") wrong.push(`Alt+Shift+↓ で移った: ${await at()}`);
    await p.evaluate(() => { const i = document.createElement("input"); i.id = "__keyProbe"; document.body.append(i); i.focus(); });
    await key("Alt+ArrowDown");
    if ((await at()) !== "/p/den") wrong.push(`入力欄で Alt+↓ を押したら移った: ${await at()}`);
    await p.evaluate(() => document.getElementById("__keyProbe").remove());
    // 担当を増やすシートを開いているときは受けない（フォーカスを入力フィールドから外しても）
    await p.click("#personaPick");
    await p.click("#pact-split");
    await p.waitForSelector("#splitSheet");
    await p.evaluate(() => document.activeElement?.blur());
    await key("Alt+ArrowDown");
    if ((await at()) !== "/p/den") wrong.push(`担当を増やすシートで Alt+↓ を押したら移った: ${await at()}`);
    if (!(await p.$("#splitSheet"))) wrong.push("担当を増やすシートで Alt+↓ を押したらシートが閉じた");
    await key("Escape");
    // リポジトリの画面の「追加」のダイアログを開いているときも受けない（移ると打った内容が消える）
    await p.click("#drawerBtn");
    await p.waitForSelector(".drawer.open");
    await p.click("#acctbtn");
    await p.waitForSelector("#acctmenu:not([hidden])");
    await p.click("#openRepos");
    await p.waitForSelector("#repoAddOpen");
    await p.click("#repoAddOpen");
    await p.waitForSelector("#repoSheet");
    await p.evaluate(() => document.activeElement?.blur());
    await key("Alt+ArrowDown");
    if ((await at()) !== "/p/den") wrong.push(`リポジトリの「追加」のダイアログで Alt+↓ を押したら移った: ${await at()}`);
    if (!(await p.$("#repoSheet"))) wrong.push("リポジトリの「追加」のダイアログで Alt+↓ を押したらダイアログが閉じた");
    await key("Escape");
    // 押し続けて繰り返したキーは受けない
    await p.goBack();
    await settle();
    await p.evaluate(() => document.activeElement?.blur());
    await p.evaluate(() => document.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", altKey: true, repeat: true, bubbles: true })));
    await settle();
    if ((await at()) !== "/p/den") wrong.push(`押し続けて繰り返した Alt+↓ で移った: ${await at()}`);
    await key("Alt+ArrowDown");
    if ((await at()) !== "/p/den--調査担当") wrong.push(`Alt+↓ を押しても次の人格へ移らない: ${await at()}`);
    report("人格の差し替え: Alt+↓ で次、Alt+↑ で前のオンラインの人格へ移る。先頭とホームの間も行き来し、端より先へは移らない。面を並べる幅でも 1 列でも効き、ほかの修飾キー、入力欄、押し続けて繰り返したキー、担当を増やすシートとリポジトリのダイアログでは移らない", wrong);
  }

  // サポートの画面（直のリンクで開く）からは、並びの末尾の後ろにいるとみなす。右へ払う・Alt+↑ で最後のオンラインの人格（lunch）へ移り、左へ払う・Alt+↓ では移らない
  // （ほかの場面の履歴を崩さないよう、別のページで開く）
  {
    const wrong = [];
    const q = await ctx.newPage();
    q.on("pageerror", (error) => errors.push(error.message));
    const qcdp = await ctx.newCDPSession(q);
    const qat = () => q.evaluate(() => decodeURIComponent(location.pathname));
    const qswipe = async (dx) => {
      const x = dx > 0 ? 80 : 280, y = 520;
      await qcdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] });
      for (let i = 1; i <= 10; i++) await qcdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: x + (dx * i) / 10, y }] });
      await qcdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
      await q.waitForTimeout(350);
    };
    const qkey = async (k) => { await q.keyboard.press(k); await q.waitForTimeout(350); };
    const open = async () => {
      await q.goto(`${web.origin}/p/_support`, { waitUntil: "load" });
      await q.waitForSelector("#flow .stream");
      await q.evaluate(() => document.activeElement?.blur());
    };
    await open();
    await qswipe(-200);
    if ((await qat()) !== "/p/_support") wrong.push(`サポートの画面で左へ払ったら移った: ${await qat()}`);
    await qkey("Alt+ArrowDown");
    if ((await qat()) !== "/p/_support") wrong.push(`サポートの画面で Alt+↓ を押したら移った: ${await qat()}`);
    await qswipe(200);
    if ((await qat()) !== "/p/lunch") wrong.push(`サポートの画面で右へ払っても最後のオンラインの人格（lunch）へ移らない: ${await qat()}`);
    await open();
    await qkey("Alt+ArrowUp");
    if ((await qat()) !== "/p/lunch") wrong.push(`サポートの画面で Alt+↑ を押しても最後のオンラインの人格（lunch）へ移らない: ${await qat()}`);
    await q.close();
    report("人格の差し替え: サポートの画面からは、右へ払う・Alt+↑ で最後のオンラインの人格へ移り、左へ払う・Alt+↓ では移らない", wrong);
  }

  // イシューのタブで閉じた PR を読み足した後に人格を移ると（別のリポジトリへ、戻るで覚えた人格へ、同じリポジトリへ）、
  // その人格で読み足した分を残して、直近の閉じた PR が 3 件見える初めの位置から見せる。上へスクロールすると残した分をすぐ見せ、その先を読み足す
  {
    const wrong = [];
    await p.setViewportSize({ width: 360, height: 800 });
    closedN = 25;
    const look = () => p.evaluate(() => {
      const el = document.getElementById("wpane");
      const mark = el && el.querySelector(".wolder");
      return {
        tab: document.querySelector("#tab-issues")?.getAttribute("aria-selected"),
        top: el ? el.scrollTop : null,
        closed: el ? [...el.querySelectorAll(".work > li[data-k^='c']")].map((li) => Number(li.dataset.k.slice(1))) : [],
        // マークの下端の、一覧の上端からの高さ（0 以下なら一覧の上に隠れている）
        mark: mark ? Math.round(mark.getBoundingClientRect().bottom - el.getBoundingClientRect().top) : null,
      };
    });
    const go = async (id) => {
      await p.click("#drawerBtn");
      await p.waitForSelector(".drawer.open");
      await p.click(`#dlist .row[data-go="${id}"] .sub`);
      await settle();
    };
    const shown = (n) => p.waitForFunction((n) => document.querySelectorAll("#wpane .work > li[data-k^='c']").length === n, n, { timeout: 3000 }).then(() => true, () => false);
    const count = () => p.evaluate(() => document.querySelectorAll("#wpane .work > li[data-k^='c']").length);
    /** 行 k の、一覧の上端からの高さ。 */
    const belowHead = (k) => p.evaluate((k) => {
      const el = document.getElementById("wpane");
      const li = document.querySelector(`#wpane li[data-k="${k}"]`);
      return li && el ? Math.round(li.getBoundingClientRect().top - el.getBoundingClientRect().top) : null;
    }, k);
    /** 上の端までスクロールすると、並びの一番古い閉じた PR（before）の続きから 10 件読み足す。読み足した後の件数を返す。 */
    const loadMore = async (what, before) => {
      const had = calls.length, n = await count();
      await p.evaluate(() => { document.getElementById("wpane").scrollTop = 0; });
      const grew = await p.waitForFunction((n) => document.querySelectorAll("#wpane .work > li[data-k^='c']").length > n, n, { timeout: 3000 }).then(() => true, () => false);
      if (!grew) wrong.push(`${what}: 上へスクロールしても読み足さない: ${await count()}`);
      const first = calls.slice(had).find((c) => c.tool === "list_work" && c.input.closed_limit !== undefined);
      if (!first || first.input.closed_before_number !== before) wrong.push(`${what}: #${before} の続きから読まない: ${JSON.stringify(first && first.input)}`);
      await settle();
      return count();
    };
    let yStart = null;
    /**
     * 初めの位置か。読み足した閉じた PR（新しいほうから n 件。読み足していなければ 3 件）を出し、
     * 直近の閉じた PR の一番古い行（#4998）を、初めて開いたときと同じ高さに見せる。見出しは開いたまま。
     */
    const atStart = async (n, what) => {
      await shown(n);
      await settle();
      const s = await look();
      if (s.tab !== "true") wrong.push(`${what}: イシューのタブを出していない`);
      if (s.closed.join() !== Array.from({ length: n }, (_, i) => 5000 - n + 1 + i).join()) wrong.push(`${what}: その人格で読み足した閉じた PR（${n} 件）を出さない: ${s.closed.join()}`);
      if ((n === 3 && s.mark === null) || s.mark > 0) wrong.push(`${what}: 印が一覧の上に隠れていない: ${s.mark}`);
      const y = await belowHead("c4998");
      if (yStart !== null && (y === null || Math.abs(y - yStart) > 1)) wrong.push(`${what}: 直近の 3 件が見える初めの位置から見せない（#4998 の高さ ${y}、初めは ${yStart}）`);
      return s;
    };
    /** 上へスクロールすると、残した読み足し分（#4997）を読み直さずにすぐ見せる（スクロールしたその場で見える）。 */
    const keptAbove = async (what) => {
      const seen = await p.evaluate(() => {
        const el = document.getElementById("wpane");
        el.scrollTop -= 150;
        const r = document.querySelector('#wpane li[data-k="c4997"]')?.getBoundingClientRect();
        return !!r && r.bottom > el.getBoundingClientRect().top && r.top < el.getBoundingClientRect().bottom;
      });
      if (!seen) wrong.push(`${what}: 上へスクロールしても、残した読み足し分（#4997）がすぐ見えない`);
      await settle();
    };
    // 閉じた PR を読むように、別のリポジトリ（lunch）へ移って list_work を読み直す
    await go("lunch");
    await p.click("#tab-issues");
    const start = await atStart(3, "lunch でイシューのタブを開いたとき");
    if (!start.top) wrong.push(`開いたときの位置が印のある一番上でない: ${start.top}`);
    yStart = await belowHead("c4998");
    if (yStart === null || Math.abs(yStart) > 1) wrong.push(`lunch でイシューのタブを開いたとき: 一番古い閉じた PR（#4998）が見出しのすぐ下にない: ${yStart}`);
    const lunch = await loadMore("lunch", 4998);
    // 別のリポジトリ（den）へ。den ではまだ読み足していないので直近の 3 件から
    await go("den");
    await atStart(3, "別のリポジトリの人格へ移った後");
    const den = await loadMore("別のリポジトリの人格へ移った後", 4998);
    // 同じリポジトリ（den--調査担当）へ。読み足した分は人格ごとなので、直近の 3 件から
    await go("den--調査担当");
    await atStart(3, "同じリポジトリの人格へ移った後");
    await loadMore("同じリポジトリの人格へ移った後", 4998);
    // 戻るで、読み足したまま離れた den へ（覚えた内容から出す）。読み足した分を残し、上へスクロールするとすぐ見え、その先を読み足す
    await p.goBack();
    await settle();
    await atStart(den, "戻るで同じリポジトリの覚えた人格へ戻った後");
    await keptAbove("戻るで同じリポジトリの覚えた人格へ戻った後");
    await loadMore("戻るで同じリポジトリの覚えた人格へ戻った後", 5000 - den + 1);
    // さらに戻って、読み足したまま離れた lunch へ
    await p.goBack();
    await settle();
    await atStart(lunch, "戻るで別のリポジトリの覚えた人格へ戻った後");
    await keptAbove("戻るで別のリポジトリの覚えた人格へ戻った後");
    await loadMore("戻るで別のリポジトリの覚えた人格へ戻った後", 5000 - lunch + 1);
    // 覚えた人格（den）へ移った後に issue と PR が届き、直近の閉じた PR が替わったら（#5001 が閉じた）、
    // 人がスクロールするまでは、決まり直した初めの位置（直近の 3 件の一番古い #4999 が初めの高さ）へ合わせ直す
    closedNew = 1;
    slow.list_work = 1500;
    await go("den");
    let y = await belowHead("c4998");
    if (y === null || Math.abs(y - yStart) > 1) wrong.push(`issue と PR が届く前に、覚えた直近の 3 件が見える初めの位置から見せない（#4998 の高さ ${y}、初めは ${yStart}）`);
    const arrived = await p.waitForSelector('#wpane li[data-k="c5001"]', { timeout: 4000 }).then(() => true, () => false);
    await settle();
    y = await belowHead("c4999");
    if (!arrived || y === null || Math.abs(y - yStart) > 1) wrong.push(`issue と PR が後から届いて直近の閉じた PR が替わったのに、初めの位置へ合わせ直さない（#4999 の高さ ${y}、初めは ${yStart}）`);
    slow.list_work = 0;
    closedNew = 0;
    closedN = 0;
    report("人格の差し替え: イシューのタブで閉じた PR を読み足した後に人格を移ると（別のリポジトリ、同じリポジトリ、戻るで覚えた人格）、その人格で読み足した分を出して直近の 3 件が見える初めの位置から見せ、上へスクロールすると残した分をすぐ見せ、その先を読み足す", wrong);
  }
  await ctx.close();
  await web.close();
}

/* ---------- アドレスと戻る（HTTP サーバー） ----------
   コンソールの表示の状態（ペインと詳細の中心）を /p/<id>?view=<ペイン>&at=<seq> に載せる。詳細を開く、ドロワーを重ねて開く、人格を切り替えるは履歴に積み、
   戻るで前の表示に戻す。タブの切り替えは今のアドレスを置き換える。アドレスを開き直すと、同じペインと同じ詳細の中心で開く。
   オンラインの人格は den、den--調査担当、lunch。記録は人格ごとに 40 件（seq 3〜120）。 */
{
  const personas = NORMAL.payloads.personas.map((p) => ({
    ...p,
    ...(p.id === "lunch" ? { state: "online", connection_known: true } : {}),
    events: Array.from({ length: 40 }, (_, i) => ({ seq: (i + 1) * 3, at: Date.now() - (40 - i) * 60_000, kind: "den", text: `${p.id} の出来事 ${(i + 1) * 3}`, tags: ["den"] })),
  }));
  // issue と PR はペインを並べる形の場面のもの（閉じた PR は読み足さない）。「イシュー」の先頭は #90
  const work = { ...wideScenes[0].payloads.work, closed_pulls: [], closed_more: false };
  // #7 は一覧にない閉じた issue（ホームのタイムラインの番号から開く。get_issue では引ける）
  const outside = [{ number: 7, title: "閉じた古い issue", state: "closed", url: "https://github.com/example/den/issues/7", updated_at: Date.now() - 86_400_000 }];
  const payloads = { ...NORMAL.payloads, personas, work, outside };
  const web = await serveWeb({ css: PANEL.css, js: PANEL.js, answer: sceneAnswer(payloads) });
  const ctx = await browser.newContext({ viewport: { width: 360, height: 800 } });
  const p = await ctx.newPage();
  p.on("pageerror", (error) => errors.push(error.message));
  const settle = () => p.waitForTimeout(350);
  /** アドレスの人格・ペイン・詳細の中心と、履歴の項目の数、今の項目の層。 */
  const where = () => p.evaluate(() => {
    const q = new URLSearchParams(location.search);
    return { id: decodeURIComponent(location.pathname.replace(/^\/p\//, "")), view: q.get("view"), at: q.get("at"), issue: q.get("issue"), length: history.length, layer: history.state?.den?.layer ?? null };
  });
  // 1 列では、詳細は詳細のタブ（#zoomScroll があればそのタブを出している）
  const sheet = () => p.$("#zoomScroll .zi.sel");
  const selSeq = () => p.$eval("#zoomScroll .ztl > li.zi.sel", (li) => li.dataset.seq).catch(() => null);
  const drawer = () => p.evaluate(() => document.getElementById("drawer").classList.contains("open"));
  const flowTop = () => p.evaluate(() => document.getElementById("flow")?.scrollTop ?? null);
  // 見せているペイン。1 列では、詳細とイシューの詳細は、選んだタブ（「ログ」「イシュー」）のままその場で替わる
  const tab = () => p.evaluate(() => document.querySelector("#tabpanel.ztab") ? "detail" : document.querySelector("#tabpanel.itab") ? "issue" : document.querySelector('[role="tab"][aria-selected="true"]')?.dataset.tab ?? null);
  const waitSheet = (on) => p.waitForSelector(on ? "#zoomScroll .zi.sel" : "#flow", { state: "visible", timeout: 3000 }).then(() => true, () => false);
  const check = (wrong, what, got, want) => {
    for (const [k, v] of Object.entries(want)) if (got[k] !== v) wrong.push(`${what}: ${k} が ${JSON.stringify(got[k])}（${JSON.stringify(v)} のはず）`);
  };

  await p.goto(`${web.origin}/p/den`, { waitUntil: "load" });
  await p.waitForSelector("#flow .stream > .ev [data-zoom]");
  await settle();

  // 詳細を開いて戻る。ログの行を押すと詳細のタブに替えて開いて積み、戻るとログのタブの同じ位置に戻る。進むでまた開く。ログのタブを押して戻ると積んだ項目を外す
  {
    const wrong = [];
    let w = await where();
    check(wrong, "開いたとき", w, { id: "den", view: "log", at: null });
    const before = w.length;
    await p.evaluate(() => { document.getElementById("flow").scrollTop -= 300; });
    await settle();
    const top = await flowTop();
    // 見えている行のうち、真ん中に近い行を押す
    const seq = await p.evaluate(() => {
      const flow = document.getElementById("flow").getBoundingClientRect();
      const mid = (flow.top + flow.bottom) / 2;
      const btn = [...document.querySelectorAll("#flow .stream > .ev [data-zoom]")].sort((a, b) => Math.abs(a.getBoundingClientRect().top - mid) - Math.abs(b.getBoundingClientRect().top - mid))[0];
      btn.click();
      return btn.dataset.zoom;
    });
    if (!(await waitSheet(true))) wrong.push("ログの行を押しても詳細を開かない");
    await settle();
    w = await where();
    check(wrong, "詳細を開いた後", w, { view: "detail", at: seq, length: before + 1, layer: "zoom" });
    if ((await selSeq()) !== seq) wrong.push(`押した出来事に印がない: ${await selSeq()}`);
    if ((await tab()) !== "detail") wrong.push(`ログの行を押しても詳細のタブにならない: ${await tab()}`);
    await p.goBack();
    if (!(await waitSheet(false))) wrong.push("戻ってもログのタブに戻らない");
    await settle();
    check(wrong, "戻った後", await where(), { id: "den", view: "log", at: null });
    if (Math.abs((await flowTop()) - top) > 1) wrong.push(`戻った後のログの位置が開く前と違う: ${await flowTop()}（${top}）`);
    await p.goForward();
    if (!(await waitSheet(true))) wrong.push("進んでも詳細を開かない");
    await settle();
    check(wrong, "進んだ後", await where(), { view: "detail", at: seq });
    if ((await selSeq()) !== seq) wrong.push(`進んだ後に押した出来事に印がない: ${await selSeq()}`);
    // ログのタブを押して戻ると、戻るで積んだ項目を外す（離れた詳細を履歴に残さない）。ログは開く前の位置のまま
    await p.click("#tab-log");
    if (!(await waitSheet(false))) wrong.push("ログのタブを押してもログに戻らない");
    await settle();
    check(wrong, "ログのタブで戻った後", await where(), { view: "log", at: null, layer: null, length: before + 1 });
    if (Math.abs((await flowTop()) - top) > 1) wrong.push(`ログのタブで戻った後のログの位置が開く前と違う: ${await flowTop()}（${top}）`);
    // 戻っても選んだ記録は捨てない。その行をまた押すと、同じ記録を離れたときの位置で見せる
    {
      const zoomTop = () => p.evaluate(() => document.getElementById("zoomScroll")?.scrollTop ?? null);
      const again = () => p.$eval(`#flow [data-zoom="${seq}"]`, (el) => el.click());
      await again();
      await waitSheet(true);
      await settle();
      if ((await selSeq()) !== seq) wrong.push(`戻った後に同じ行を押すと、選んだ出来事を捨てていた: ${await selSeq()}`);
      check(wrong, "戻った後に同じ行を押した", await where(), { view: "detail", at: seq });
      await p.evaluate(() => { const el = document.getElementById("zoomScroll"); el.scrollTop = Math.max(0, el.scrollTop - 60); });
      await settle();
      const zt = await zoomTop();
      await p.click("#tab-issues");
      await settle();
      await p.click("#tab-log");
      await waitSheet(false);
      await settle();
      await again();
      await waitSheet(true);
      await settle();
      if (Math.abs((await zoomTop()) - zt) > 1) wrong.push(`詳細を離れて戻ると、詳細の位置が変わる: ${zt} → ${await zoomTop()}`);
      await p.click("#tab-log");
      await waitSheet(false);
      await settle();
      // 今選んでいる記録の行をもう一度押すと、読み直さずに詳細のタブに替えるだけ（詳細の位置のまま）
      await p.$eval(`#flow [data-zoom="${seq}"]`, (el) => el.click());
      await waitSheet(true);
      await settle();
      if ((await tab()) !== "detail" || (await selSeq()) !== seq) wrong.push(`選んでいる出来事の行を押しても、詳細に替えない: ${await tab()} ${await selSeq()}`);
      if (Math.abs((await zoomTop()) - zt) > 1) wrong.push(`選んでいる出来事の行を押すと、詳細を読み直して位置が変わる: ${zt} → ${await zoomTop()}`);
      check(wrong, "選んでいる出来事の行を押した後", await where(), { view: "detail", at: seq, layer: "zoom" });
      // 1 列の詳細のタブでは、一番下まで見ても選んだ記録を持ち続ける
      const zb = await p.$eval("#zoomScroll", (el) => { const r = el.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; });
      await p.mouse.move(zb.x, zb.y);
      for (let i = 0; i < 8; i++) await p.mouse.wheel(0, 1500);
      await p.waitForTimeout(1500);
      if ((await selSeq()) !== seq) wrong.push(`1 列の詳細のタブで一番下まで見ると、選んだ出来事を外す: ${await selSeq()}`);
      check(wrong, "一番下まで見た後", await where(), { view: "detail", at: seq, layer: "zoom" });
      await p.click("#tab-log");
      await waitSheet(false);
      await settle();
    }
    // Esc では詳細のタブを離れない
    await p.click("#flow .stream > .ev:last-child [data-zoom]");
    await waitSheet(true);
    await settle();
    await p.keyboard.press("Escape");
    await settle();
    if ((await tab()) !== "detail") wrong.push(`Esc で詳細のタブを離れた: ${await tab()}`);
    await p.click("#tab-log");
    await waitSheet(false);
    await settle();
    // ログのタブで戻って、戻るで積んだ項目を外し終える前に行を押すと、開いた詳細を閉じずに、外し終えた後に積む
    await p.click("#flow .stream > .ev:last-child [data-zoom]");
    await waitSheet(true);
    await settle();
    // ログのタブを描き直してから、戻るが着く前に行を押す
    const back = await p.evaluate(async () => {
      document.getElementById("tab-log").click();
      await Promise.resolve();
      await Promise.resolve();
      const flow = !!document.getElementById("flow");
      document.querySelector('#flow .stream > .ev [data-zoom="45"]')?.click();
      return flow;
    });
    await settle();
    if (!back) wrong.push("ログのタブを押してもすぐにログを出さない");
    if (!(await sheet())) wrong.push("ログに戻った直後に開いた詳細が、戻るの後に閉じた");
    check(wrong, "ログに戻った直後に開いた後", await where(), { view: "detail", at: "45", layer: "zoom" });
    await p.goBack();
    if (!(await waitSheet(false))) wrong.push("ログに戻った直後に開いた詳細が、戻るで閉じない");
    await settle();
    check(wrong, "ログに戻った直後に開いた詳細から戻った後", await where(), { view: "log", at: null });
    // 画面 1 つ分より上まで戻してから詳細を開き、ログのタブに戻ると、下向きの矢印のまま
    // 記録が 40 件なので、画面を低くして画面 1 つ分より上まで戻せるようにする
    await p.setViewportSize({ width: 360, height: 480 });
    await settle();
    await p.mouse.move(180, 250);
    for (let i = 0; i < 6; i++) await p.mouse.wheel(0, -400);
    await settle();
    const away = () => p.evaluate(() => document.getElementById("tab-log").getAttribute("title"));
    if ((await away()) !== "一番下へ移る") wrong.push(`（確かめの用意）上へ戻してもログのタブが矢印にならない: ${await away()}`);
    else {
      await p.evaluate(() => {
        const flow = document.getElementById("flow").getBoundingClientRect();
        const btn = [...document.querySelectorAll("#flow .stream > .ev [data-zoom]")].find((b) => b.getBoundingClientRect().top > flow.top + 200);
        btn.click();
      });
      await waitSheet(true);
      await settle();
      await p.click("#tab-log");
      await waitSheet(false);
      await settle();
      if ((await away()) !== "一番下へ移る") wrong.push(`上へ戻したログに詳細から戻ると、ログのタブが矢印でない: ${await away()}`);
      await p.click("#tab-log");
      await settle();
    }
    await p.setViewportSize({ width: 360, height: 800 });
    await settle();
    report("アドレス: ログの行を押すと詳細のタブに替えて view=detail&at=<seq> を積み、戻るとログのタブの同じ位置（矢印もそのまま）に戻り、進むでまた開く。ログのタブを押して戻ると積んだ項目を外し、外し終える前に開いた詳細は外し終えた後に積む。戻っても選んだ出来事と詳細の位置は持ったまま。Esc では詳細のタブを離れない", wrong);
  }

  // タブの切り替えは積まずに置き換える
  {
    const wrong = [];
    const before = (await where()).length;
    await p.click("#tab-issues");
    await settle();
    check(wrong, "イシューのタブ", await where(), { view: "issues", length: before });
    await p.click("#tab-log");
    await settle();
    check(wrong, "ログのタブ", await where(), { view: "log", length: before });
    report("アドレス: 下のタブを押すと、積まずに view を置き換える", wrong);
  }

  // ドロワーを重ねて開いて戻る。戻ると閉じる。× や暗い所で閉じると積んだ項目を外す
  {
    const wrong = [];
    // （× で閉じた詳細の項目が進む先に残っているので、積んでも履歴の数は変わらない。積んだことは戻るで閉じることで確かめる）
    await p.click("#drawerBtn");
    await p.waitForSelector(".drawer.open");
    check(wrong, "ドロワーを開いた後", await where(), { id: "den", view: "log", layer: "drawer" });
    await p.goBack();
    await settle();
    if (await drawer()) wrong.push("戻ってもドロワーが閉じない");
    check(wrong, "戻った後", await where(), { id: "den", view: "log", layer: null });
    await p.goForward();
    await settle();
    if (!(await drawer())) wrong.push("進んでもドロワーが開かない");
    await p.keyboard.press("Escape");
    await settle();
    if (await drawer()) wrong.push("Esc でドロワーが閉じない");
    check(wrong, "Esc で閉じた後", await where(), { layer: null });
    await p.click("#drawerBtn");
    await p.waitForSelector(".drawer.open");
    await p.click("#scrim");
    await settle();
    if (await drawer()) wrong.push("暗い所を押してもドロワーが閉じない");
    check(wrong, "暗い所で閉じた後", await where(), { layer: null });
    // ドロワーを開いたまま読み直すと、ドロワーは閉じて開くので、前のページから引き継いだ項目のドロワーのマークを外す（アドレスは同じ）
    await p.click("#drawerBtn");
    await p.waitForSelector(".drawer.open");
    await p.reload({ waitUntil: "load" });
    await p.waitForSelector("#flow .stream > .ev [data-zoom]");
    await settle();
    if (await drawer()) wrong.push("読み直したらドロワーが開いた");
    check(wrong, "ドロワーを開いたまま読み直した後", await where(), { id: "den", view: "log", layer: null });
    report("アドレス: ドロワーを重ねて開くと積み、戻ると閉じ、進むでまた開く。Esc と暗い所で閉じると積んだ項目を外す。読み直して閉じた形で開いたら、引き継いだ項目の印を外す", wrong);
  }

  // 人格を切り替えて戻る。ドロワーの行で移ると、戻るで前の人格に（ドロワーは閉じて）戻る。タブはそのまま載せる
  {
    const wrong = [];
    await p.click("#tab-issues");
    await settle();
    await p.click("#drawerBtn");
    await p.waitForSelector(".drawer.open");
    await p.click('#dlist .row[data-go="lunch"] .sub');
    await settle();
    check(wrong, "lunch へ移った後", await where(), { id: "lunch", view: "issues", at: null, layer: null });
    if (await drawer()) wrong.push("移ってもドロワーが閉じない");
    await p.goBack();
    await settle();
    check(wrong, "戻った後", await where(), { id: "den", view: "issues", layer: null });
    if (await drawer()) wrong.push("戻ったらドロワーが開いた");
    await p.goForward();
    await settle();
    check(wrong, "進んだ後", await where(), { id: "lunch", view: "issues" });
    // 戻る先の項目で選んでいたタブに合わせる
    await p.click("#tab-log");
    await settle();
    await p.goBack();
    await settle();
    check(wrong, "ログのタブにしてから戻った後", await where(), { id: "den", view: "issues" });
    if ((await tab()) !== "issues") wrong.push(`戻った項目のタブ（イシュー）にならない: ${await tab()}`);
    report("アドレス: 人格を切り替えると /p/<id>?view=<タブ> を積み（ドロワーを重ねて開いた項目は置き換え）、戻るでドロワーを閉じたまま前の人格と面に戻る", wrong);
  }

  // アドレスを開き直す。同じペインと同じ詳細の中心で開く
  {
    const wrong = [];
    await p.reload({ waitUntil: "load" });
    await p.waitForSelector("#wpane, #flow");
    await settle();
    if ((await tab()) !== "issues") wrong.push(`view=issues で開き直してもイシューのタブにならない: ${await tab()}`);
    // 保存したタブ（den-tab）より、アドレスのペインを使う
    await p.evaluate(() => localStorage.setItem("den-tab", "log"));
    await p.reload({ waitUntil: "load" });
    await p.waitForSelector("#wpane, #flow");
    await settle();
    if ((await tab()) !== "issues") wrong.push(`保存したタブがログでも、view=issues で開き直すとイシューのタブ: ${await tab()}`);
    // アドレスから入れたペインは保存しない
    const savedTab = () => p.evaluate(() => localStorage.getItem("den-tab"));
    if ((await savedTab()) !== "log") wrong.push(`アドレスの面で保存したタブを書き換えた: ${await savedTab()}`);
    // view=detail で開くと詳細のタブ。保存したタブ（イシュー）は書き換えない
    await p.evaluate(() => localStorage.setItem("den-tab", "issues"));
    await p.goto(`${web.origin}/p/den?view=detail&at=60`, { waitUntil: "load" });
    if (!(await waitSheet(true))) wrong.push("view=detail&at=60 で開いても詳細を開かない");
    else {
      await settle();
      if ((await selSeq()) !== "60") wrong.push(`at の出来事に印がない: ${await selSeq()}`);
      if ((await tab()) !== "detail") wrong.push(`view=detail で開いても詳細のタブにならない: ${await tab()}`);
      check(wrong, "詳細で開いた後", await where(), { id: "den", view: "detail", at: "60" });
      // 詳細を開いたまま読み直しても、同じ中心で開く
      await p.reload({ waitUntil: "load" });
      if (!(await waitSheet(true)) || (await selSeq()) !== "60") wrong.push(`詳細を開いたまま読み直すと同じ中心で開かない: ${await selSeq()}`);
      if ((await savedTab()) !== "issues") wrong.push(`view=detail で開いて保存したタブを書き換えた: ${await savedTab()}`);
      // 開き直したページでログのタブを押すと、積んでいない項目なのでアドレスを置き換える（ページを離れない）
      await settle();
      await p.click("#tab-log");
      await waitSheet(false);
      await settle();
      check(wrong, "開き直した詳細からログのタブにした後", await where(), { id: "den", view: "log", at: null });
      if ((await tab()) !== "log") wrong.push(`ログのタブを押してもログのタブにならない: ${await tab()}`);
    }
    // 一覧にいない人格の詳細は開けない。待っている間も開けないと分かった後も、アドレスには出ているペインを書く
    await p.goto(`${web.origin}/p/ghost?view=detail&at=60`, { waitUntil: "load" });
    await p.waitForTimeout(1500);
    if (await sheet()) wrong.push("一覧にいない人格で詳細を開いた");
    if ((await where()).view === "detail" || (await where()).at !== null) wrong.push(`開けない詳細をアドレスに残した: ${JSON.stringify(await where())}`);
    // 読めない値は使わない
    await p.goto(`${web.origin}/p/den?view=bogus&at=x`, { waitUntil: "load" });
    await p.waitForSelector("#flow, #wpane");
    await settle();
    if (await sheet()) wrong.push("読めない at で詳細を開いた");
    const w = await where();
    if (!["log", "detail", "issues"].includes(w.view) || w.at !== null) wrong.push(`読めない値を書き直さない: view=${w.view} at=${w.at}`);
    report("アドレス: 開き直すと、同じ面（保存したタブより優先し、保存は書き換えない）と同じ詳細の中心で開く。view=detail は詳細のタブで、ログのタブを押すとアドレスを置き換えてログに戻る。開けない詳細と読めない値はアドレスに残さない", wrong);
  }

  // 3 列の幅で開き直す。詳細の中心だけを使い、詳細の列をその記録の前後にしてマークを付ける。戻ると一番新しい記録の辺りに戻る
  {
    const wrong = [];
    await p.setViewportSize({ width: 1600, height: 900 });
    await p.goto(`${web.origin}/p/den?view=log&at=30`, { waitUntil: "load" });
    const col = await p.waitForSelector(".zcol #zoomScroll .ztl > li.zi.sel", { timeout: 4000 }).then(() => true, () => false);
    if (!col || (await selSeq()) !== "30") wrong.push(`3 列で at=30 を開いても、詳細の列のその出来事に印がない: ${await selSeq()}`);
    await settle();
    check(wrong, "3 列で開いた後", await where(), { view: "detail", at: "30" });
    // 詳細の列の内容は、ログの行を押して差し替えても、一番下までスクロールして一番新しい記録について行くのに戻っても、積まずに置き換える
    await p.evaluate(() => localStorage.setItem("den-tab", "log"));
    await p.goto(`${web.origin}/p/den`, { waitUntil: "load" });
    await p.waitForSelector(".zcol #zoomScroll .ztl > li.zi");
    await settle();
    let w = await where();
    check(wrong, "3 列で何も押していないとき", w, { view: "log", at: null });
    const before = w.length;
    const sel = (seq) => p.waitForFunction((seq) => document.querySelector(".zcol #zoomScroll .ztl > li.zi.sel")?.dataset.seq === seq, seq, { timeout: 3000 }).then(() => true, () => false);
    await p.click('#flow .stream > .ev [data-zoom="90"]');
    if (!(await sel("90"))) wrong.push("ログの行を押しても詳細の列を差し替えない");
    await settle();
    check(wrong, "押した後", await where(), { view: "detail", at: "90", length: before, layer: null });
    await p.click('#flow .stream > .ev [data-zoom="105"]');
    if (!(await sel("105"))) wrong.push("選んだまま別の行を押しても詳細の列を差し替えない");
    await settle();
    check(wrong, "別の行を押した後", await where(), { view: "detail", at: "105", length: before, layer: null });
    // 詳細の列を一番下までスクロールすると、マークを外して at を消す（置き換える）
    const zBox = await p.$eval("#zoomScroll", (el) => { const r = el.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; });
    await p.mouse.move(zBox.x, zBox.y);
    // 押した 105 は新しい側の端に近く、開いた時点で一番下に着いているので、一度上へ戻してから下ろす
    await p.mouse.wheel(0, -400);
    await p.waitForTimeout(250);
    let bottom = false;
    for (let i = 0; i < 20 && !bottom; i++) {
      await p.mouse.wheel(0, 3000);
      await p.waitForTimeout(250);
      bottom = (await where()).at === null;
    }
    if (!bottom) wrong.push(`詳細の列を一番下までスクロールしても at を消さない: ${JSON.stringify(await p.$eval("#zoomScroll", (el) => ({ top: el.scrollTop, h: el.scrollHeight, c: el.clientHeight, sel: el.querySelector(".zi.sel")?.dataset.seq })))}`);
    check(wrong, "一番下までスクロールした後", await where(), { view: "log", at: null, length: before, layer: null });
    report("アドレス: 3 列の幅では詳細の中心だけを使い、詳細の列をその出来事の前後にして印を付ける。詳細の列の中身は、行を押して差し替えても一番下まで戻っても、積まずに置き換える", wrong);
  }

  /** 並べているペイン（左から）。log・detail・issues・issue。 */
  const facesNow = () => p.evaluate(() => [...document.querySelectorAll("#view .wcols > .wc")].map((c) => (c.classList.contains("wlog") ? "log" : c.classList.contains("zcol") ? "detail" : c.classList.contains("wcolsec") ? "issues" : c.classList.contains("icol") ? "issue" : "?")).join());
  /** イシューの詳細に出している issue の番号（タイトルの頭の「#n」）。出していなければ null。 */
  const issueNow = (scope = "") => p.evaluate((scope) => document.querySelector(`${scope} #issueScroll .ittl .wn`)?.textContent ?? null, scope);
  const side = () => p.evaluate(() => document.getElementById("sideDrawer")?.className.match(/s-(\w+)/)?.[1] ?? null);

  // 1 列（幅 360px）のイシューの詳細。イシューの行を押すとその場でイシューの詳細に替えて view=issue&issue=<n> を積み、戻るとイシューの同じ位置に戻り、進むでまた開く。
  // バーの「‹」で戻ると積んだ項目を外す。行の右端の ↗ は GitHub へのリンクで、押してもイシューの詳細を開かない
  {
    const wrong = [];
    await p.setViewportSize({ width: 360, height: 480 });
    await p.evaluate(() => localStorage.setItem("den-tab", "issues"));
    await p.goto(`${web.origin}/p/den`, { waitUntil: "load" });
    await p.waitForSelector("#wpane .wrow [data-issue]");
    await settle();
    const before = (await where()).length;
    const paneTop = () => p.evaluate(() => document.getElementById("wpane")?.scrollTop ?? null);
    await p.evaluate(() => { const el = document.getElementById("wpane"); el.scrollTop = el.scrollTop + 120; });
    await settle();
    const top = await paneTop();
    const ext = await p.evaluate(() => { const a = document.querySelector('#wpane .wrow:has([data-issue="53"]) > a.ext'); return a ? { href: a.getAttribute("href"), target: a.target } : null; });
    if (ext?.href !== "https://github.com/example/den/issues/53" || ext.target !== "_blank") wrong.push(`行の右端に GitHub を開く ↗ がない: ${JSON.stringify(ext)}`);
    await p.$eval('#wpane [data-issue="53"]', (el) => el.click());
    await p.waitForSelector("#issueScroll .ittl", { timeout: 3000 }).catch(() => wrong.push("イシューの行を押しても、その場でイシューの詳細に替わらない"));
    await settle();
    if ((await issueNow()) !== "#53" || (await tab()) !== "issue") wrong.push(`押した issue をイシューの詳細に出していない: ${await issueNow()} ${await tab()}`);
    const link = await p.evaluate(() => document.querySelector("#issueScroll .ilink")?.getAttribute("href") ?? null);
    if (link !== "https://github.com/example/den/issues/53") wrong.push(`イシューの詳細に「GitHub で開く ↗」がない: ${link}`);
    if (!(await p.$("#backBtn")) || (await p.$("#drawerBtn"))) wrong.push("イシューの詳細で、帯の左端の「☰」が「‹」に替わらない");
    check(wrong, "イシューの詳細を開いた後", await where(), { view: "issue", issue: "53", length: before + 1, layer: "issue" });
    await p.goBack();
    await p.waitForSelector("#wpane .worksec");
    await settle();
    check(wrong, "戻った後", await where(), { view: "issues", issue: null, length: before + 1 });
    if (Math.abs((await paneTop()) - top) > 1) wrong.push(`戻った後のイシューの位置が開く前と違う: ${await paneTop()}（${top}）`);
    await p.goForward();
    await p.waitForSelector("#issueScroll .ittl", { timeout: 3000 }).catch(() => wrong.push("進んでもイシューの詳細を開かない"));
    await settle();
    if ((await issueNow()) !== "#53") wrong.push(`進んだ後のイシューの詳細が違う: ${await issueNow()}`);
    await p.click("#backBtn");
    await p.waitForSelector("#wpane .worksec");
    await settle();
    check(wrong, "「‹」で戻った後", await where(), { view: "issues", issue: null, layer: null, length: before + 1 });
    if (Math.abs((await paneTop()) - top) > 1) wrong.push(`「‹」で戻った後のイシューの位置が開く前と違う: ${await paneTop()}（${top}）`);
    // ↗ を押すと GitHub を別のタブで開き、イシューの詳細には替えない
    const popup = ctx.waitForEvent("page", { timeout: 3000 }).catch(() => null);
    await p.click('#wpane .wrow:has([data-issue="53"]) > a.ext');
    const opened = await popup;
    if (!opened) wrong.push("↗ を押しても GitHub を開かない");
    else await opened.close();
    await settle();
    if ((await tab()) !== "issues") wrong.push(`↗ を押すとイシューの詳細に替わる: ${await tab()}`);
    // イシューの詳細から下の「ログ」に替えても、積んだ項目を外す（戻るが 1 回余計に要らない）。替えた「ログ」のまま
    {
      await p.$eval('#wpane [data-issue="53"]', (el) => el.click());
      await p.waitForSelector("#issueScroll .ittl");
      await settle();
      await p.click("#tab-log");
      await p.waitForSelector("#flow .stream > li");
      await settle();
      if ((await tab()) !== "log") wrong.push(`イシューの詳細から「ログ」を押しても、ログのままでない: ${await tab()}`);
      // 積んだ項目を外したので、今の項目は行を押す前の項目（その項目を「ログ」で置き換えた）。もう一度戻ると、前のページの項目に着く
      check(wrong, "イシューの詳細から「ログ」に替えた後", await where(), { view: "log", issue: null, layer: null });
      const at = await p.evaluate(() => history.state?.den?.layer ?? "none");
      if (at !== null && at !== "none") wrong.push(`「ログ」に替えた後の項目に層が残る: ${at}`);
      await p.click("#tab-issues");
      await p.waitForSelector("#wpane .worksec");
      await settle();
    }
    report("アドレス: 1 列でイシューの行を押すと、その場でイシューの詳細に替えて view=issue&issue=<n> を積み、戻るとイシューの同じ位置に戻り、進むでまた開く。帯の「‹」で戻ると積んだ項目を外す。行の右端の ↗ は GitHub を開く", wrong);
  }

  // 一覧にない issue（#7）のアドレスで開くと、ほかの issue に替えず、その番号をイシューの詳細に出す（タイトルは get_issue で読んだもの）。アドレスの issue も残す（#662）
  {
    const wrong = [];
    for (const width of [360, 900]) {
      await p.setViewportSize({ width, height: 800 });
      await p.goto(`${web.origin}/p/den?view=issue&issue=7`, { waitUntil: "load" });
      await p.waitForFunction(() => document.querySelector("#issueScroll .ittl")?.textContent.includes("閉じた古い issue"), null, { timeout: 5000 })
        .catch(async () => wrong.push(`${width}px: 一覧にない #7 の題を出さない: ${await p.evaluate(() => document.querySelector("#issueScroll .ittl")?.textContent ?? null)}`));
      await settle();
      if ((await issueNow()) !== "#7") wrong.push(`${width}px: 一覧にない #7 の代わりに別の issue を出した: ${await issueNow()}`);
      const link = await p.evaluate(() => document.querySelector("#issueScroll .ilink")?.getAttribute("href") ?? null);
      if (link !== "https://github.com/example/den/issues/7") wrong.push(`${width}px: #7 の「GitHub で開く ↗」が違う: ${link}`);
      const w = await where();
      if (w.view !== "issue" || w.issue !== "7") wrong.push(`${width}px: アドレスの issue が落ちた: ${JSON.stringify(w)}`);
    }
    await p.setViewportSize({ width: 360, height: 800 });
    report("アドレス: 一覧にない issue の番号で開くと、ほかの issue に替えずにその番号をイシューの詳細に出し（題は get_issue）、アドレスの issue も残す", wrong);
  }

  // 2 列（幅 900px）。バーの右端の「ログ | イシュー」で、ログと詳細か、イシューとイシューの詳細かを選ぶ（積まずに置き換える）。
  // イシューの詳細は、何も選んでいなければ「イシュー」の先頭の issue。行を押すと差し替え、積まずに置き換える
  {
    const wrong = [];
    await p.setViewportSize({ width: 900, height: 900 });
    await p.evaluate(() => localStorage.setItem("den-tab", "log"));
    await p.goto(`${web.origin}/p/den`, { waitUntil: "load" });
    await p.waitForSelector("#flow .stream > li");
    await settle();
    if ((await facesNow()) !== "log,detail") wrong.push(`2 列の「ログ」がログと詳細でない: ${await facesNow()}`);
    if (!(await p.$("#bhead .bswitch #tab-issues")) || (await p.$("#statusbar .tablist"))) wrong.push("2 列で、帯の右端に「ログ | イシュー」の切り替えがないか、下にタブがある");
    const before = (await where()).length;
    await p.click("#tab-issues");
    await p.waitForSelector("#wcol .wrow [data-issue]");
    await settle();
    if ((await facesNow()) !== "issues,issue") wrong.push(`2 列の「イシュー」がイシューとイシューの詳細でない: ${await facesNow()}`);
    if (!(await p.$("#bhead #cmerge-none"))) wrong.push("2 列の「イシュー」で、帯にマージ権の切り替えがない");
    if ((await issueNow()) !== "#90") wrong.push(`何も選んでいないとき、イシューの詳細が「イシュー」の先頭（#90）でない: ${await issueNow()}`);
    if (!(await p.$('#wcol .wrow.sel:has([data-issue="90"])'))) wrong.push("イシューの詳細に出している行に印がない");
    check(wrong, "「イシュー」に替えた後", await where(), { view: "issues", issue: null, length: before });
    await p.$eval('#wcol [data-issue="53"]', (el) => el.click());
    await settle();
    if ((await issueNow()) !== "#53") wrong.push(`行を押してもイシューの詳細を差し替えない: ${await issueNow()}`);
    check(wrong, "行を押した後", await where(), { view: "issue", issue: "53", length: before, layer: null });
    await p.click("#tab-log");
    await p.waitForSelector("#flow .stream > li");
    await settle();
    if ((await facesNow()) !== "log,detail") wrong.push(`「ログ」に戻してもログと詳細でない: ${await facesNow()}`);
    check(wrong, "「ログ」に戻した後", await where(), { view: "log", issue: null, length: before });
    report("アドレス: 2 列は帯の「ログ | イシュー」で、ログと詳細か、イシューとイシューの詳細かを選び、積まずに置き換える。イシューの詳細は何も選んでいなければ「イシュー」の先頭で、行を押すと差し替える", wrong);
  }

  // 3 列（幅 1600px。ドロワーを並べる）と 4 列（ドロワーをたたむ）。列にないほうの詳細は、行を押すと右からのドロワーで出して積む。
  // 戻ると閉じ、進むでまた開き、Esc と閉じるボタンで閉じると積んだ項目を外す。ドロワーをたたむと 4 列になってドロワーを閉じ、ログの読んでいた位置を保つ
  {
    const wrong = [];
    await p.setViewportSize({ width: 1600, height: 900 });
    await p.evaluate(() => { localStorage.setItem("den-tab", "log"); localStorage.setItem("den-dock", "true"); });
    await p.goto(`${web.origin}/p/den`, { waitUntil: "load" });
    await p.waitForSelector("#wcol .wrow [data-issue]");
    await settle();
    if ((await facesNow()) !== "log,detail,issues") wrong.push(`3 列の「ログ」がログ・詳細・イシューでない: ${await facesNow()}`);
    const before = (await where()).length;
    await p.$eval('#wcol [data-issue="53"]', (el) => el.click());
    await settle();
    if ((await side()) !== "issue" || (await issueNow("#sideDrawer")) !== "#53") wrong.push(`3 列の「ログ」でイシューの行を押しても、右からイシューの詳細を出さない: ${await side()} ${await issueNow("#sideDrawer")}`);
    const dr = await p.evaluate(() => {
      const d = document.getElementById("sideDrawer").getBoundingClientRect();
      const c = document.getElementById("sideClose").getBoundingClientRect();
      const col = document.querySelector(".wcols > .wcolsec").getBoundingClientRect();
      // 閉じるボタンの大きさはコンソールの px（大きな画面ではコンソールを縮めて描く）
      const z = document.documentElement.currentCSSZoom || 1;
      return { top: d.top, bottom: d.bottom, h: innerHeight, right: d.right, w: innerWidth, width: d.width, col: col.width, close: [c.width / z, c.height / z].map(Math.round).join("x"), scrim: !!document.querySelector(".iscrim, .scrim:not([hidden])") };
    });
    if (Math.abs(dr.top) > 0.5 || Math.abs(dr.bottom - dr.h) > 0.5 || Math.abs(dr.right - dr.w) > 0.5 || Math.abs(dr.width - dr.col) > 1.5) wrong.push(`右からのドロワーが、右端に縦いっぱい、1 列分の幅でない: ${JSON.stringify(dr)}`);
    if (dr.close !== "44x44") wrong.push(`右からのドロワーの閉じるボタンが 44px でない: ${dr.close}`);
    if (dr.scrim) wrong.push("右からのドロワーの後ろを暗くしている");
    check(wrong, "右からのドロワーを開いた後", await where(), { view: "issue", issue: "53", length: before + 1, layer: "side" });
    await p.goBack();
    await settle();
    if (await side()) wrong.push("戻っても右からのドロワーが閉じない");
    check(wrong, "戻った後", await where(), { layer: null, issue: null });
    await p.goForward();
    await settle();
    if ((await side()) !== "issue" || (await issueNow("#sideDrawer")) !== "#53") wrong.push(`進んでも右からのドロワーが開かない: ${await side()} ${await issueNow("#sideDrawer")}`);
    await p.keyboard.press("Escape");
    await settle();
    if (await side()) wrong.push("Esc で右からのドロワーが閉じない");
    check(wrong, "Esc で閉じた後", await where(), { layer: null, length: before + 1 });
    await p.$eval('#wcol [data-issue="90"]', (el) => el.click());
    await settle();
    await p.click("#sideClose");
    await settle();
    if (await side()) wrong.push("閉じるボタンで右からのドロワーが閉じない");
    check(wrong, "閉じるボタンで閉じた後", await where(), { layer: null, length: before + 1 });
    // 右からのドロワーを開いたまま組を替えると、ドロワーを閉じて替えた組のまま（戻るで外しても、前の組に戻らない）
    await p.$eval('#wcol [data-issue="90"]', (el) => el.click());
    await settle();
    await p.click("#tab-issues");
    await settle();
    await p.waitForTimeout(500);
    if ((await facesNow()) !== "log,issues,issue" || (await side())) wrong.push(`右からのドロワーを開いたまま「イシュー」に替えると、替えた組のままでないか、ドロワーが残る: ${await facesNow()} ${await side()}`);
    check(wrong, "ドロワーを開いたまま組を替えた後", await where(), { layer: null, view: "issue" });
    await p.click("#tab-log");
    await settle();
    // 「イシュー」では、ログ・イシュー・イシューの詳細。ログの行を押すと、右から詳細を出す
    await p.click("#tab-issues");
    await settle();
    if ((await facesNow()) !== "log,issues,issue") wrong.push(`3 列の「イシュー」がログ・イシュー・イシューの詳細でない: ${await facesNow()}`);
    await p.click('#flow .stream > .ev [data-zoom="90"]');
    await p.waitForSelector('#sideDrawer #zoomScroll .zi.sel[data-seq="90"]', { timeout: 3000 }).catch(() => wrong.push("3 列の「イシュー」でログの行を押しても、右から詳細を出さない"));
    await settle();
    check(wrong, "右から詳細を出した後", await where(), { view: "detail", at: "90", layer: "side" });
    await p.keyboard.press("Escape");
    await settle();
    if (await side()) wrong.push("Esc で右からの詳細が閉じない");
    // バーは選んだ組の 2 列分と残りの 1 列分に分け、分け目は列の境目
    const band = await p.evaluate(() => {
      const r = (el) => el.getBoundingClientRect();
      const a = r(document.getElementById("bhead")), b = r(document.getElementById("bhead2"));
      const cs = [...document.querySelectorAll("#view .wcols > .wc")].map(r);
      return { split: Math.round(a.right), col: Math.round(cs[0].right), switchIn: !!document.querySelector("#bhead2 .bswitch"), mergeIn: !!document.querySelector("#bhead2 #cmerge-none") };
    });
    if (Math.abs(band.split - band.col) > 1 || !band.switchIn || !band.mergeIn) wrong.push(`3 列の「イシュー」で、帯が列の境目で分かれず、右の側に切り替えとマージ権がない: ${JSON.stringify(band)}`);
    // ドロワーをたたむと 4 列（切り替えは出さない）。ログの読んでいた位置を保つ
    await p.click("#tab-log");
    await settle();
    await p.$eval('#wcol [data-issue="53"]', (el) => el.click());
    await settle();
    const flowAt = (k) => p.evaluate((k) => {
      const el = document.getElementById("flow");
      const box = el.getBoundingClientRect();
      const li = k ? el.querySelector(`.stream > li[data-k="${k}"]`) : [...el.querySelectorAll(".stream > li.ev")].find((x) => x.getBoundingClientRect().top >= box.top + 120);
      return li ? { k: li.dataset.k, at: Math.round(li.getBoundingClientRect().top - box.top) } : null;
    }, k);
    await p.evaluate(() => { const el = document.getElementById("flow"); el.scrollTop = el.scrollTop - 400; });
    await settle();
    const read = await flowAt();
    const flowWas = await p.evaluateHandle(() => document.getElementById("flow"));
    await p.click("#drawerMenu");
    await settle();
    if ((await facesNow()) !== "log,detail,issues,issue") wrong.push(`ドロワーをたたんでも 4 列にならない: ${await facesNow()}`);
    if (await p.$("#bhead .bswitch, #bhead2 .bswitch")) wrong.push("4 列で、帯に切り替えを出している");
    if (await side()) wrong.push("4 列にしても右からのドロワーを閉じない");
    check(wrong, "4 列にした後", await where(), { layer: null, issue: "53" });
    if ((await issueNow()) !== "#53") wrong.push(`右からのドロワーに出していた issue を、4 列のイシューの詳細の列に出さない: ${await issueNow()}`);
    const at4 = await flowAt(read?.k);
    if (!read || !at4 || Math.abs(at4.at - read.at) > 2) wrong.push(`4 列にするとログの読んでいた位置がずれる: ${JSON.stringify(read)} → ${JSON.stringify(at4)}`);
    if (!(await p.evaluate((el) => el.isConnected, flowWas))) wrong.push("4 列にするとログの流れを作り直す");
    await p.click("#drawerBtn");
    await settle();
    if ((await facesNow()) !== "log,detail,issues") wrong.push(`ドロワーを出し直しても 3 列に戻らない: ${await facesNow()}`);
    const at3 = await flowAt(read?.k);
    if (!read || !at3 || Math.abs(at3.at - read.at) > 2) wrong.push(`3 列に戻すとログの読んでいた位置がずれる: ${JSON.stringify(read)} → ${JSON.stringify(at3)}`);
    report("アドレス: 3 列では列にないほうの詳細を、行を押すと右からのドロワー（縦いっぱい、閉じるボタン 44px、後ろは暗くしない）で出して積み、戻ると閉じ、進むでまた開き、Esc と閉じるボタンで閉じると積んだ項目を外す。帯は列の境目で分ける。ドロワーをたたむと 4 列になり、右からのドロワーを閉じ、ログの読んでいた位置を保つ", wrong);
  }
  await ctx.close();
  await web.close();
}

/* ---------- 人格のログと詳細のタイムラインの、den の中のページへのリンク（#667） ----------
   ホームのタイムライン（#662）と同じ形。文の中の番号は茶色の字のリンクで、受け持ちの人格（ここではいないので表示中の den）のイシューの詳細をその場で開き、
   repos.json にないリポジトリの番号は GitHub を新しいタブで開く。issue・PR の記録の ↗ も den の中、push の ↗ は今までどおり。
   会話の相手の人格の名前はその人格のログへのリンク。押すと移り、戻るで元の画面に戻る。 */
{
  const at = (min) => Date.now() - min * 60_000;
  const denEvents = [
    { seq: 1, at: at(40), kind: "github", text: "PR #91 を作成", url: "https://github.com/example/den/pull/91", tags: ["github"] },
    { seq: 2, at: at(30), kind: "command", text: "#53 と other/lib#3 と PR #92 を見比べた", command: "gh issue view 53", tags: ["shell"] },
    { seq: 3, at: at(20), kind: "command", text: "fix/90 に push", command: "git push", url: "https://github.com/example/den/tree/fix/90", tags: ["github"] },
    { seq: 4, at: at(10), kind: "talk", text: "メッセージ", tags: ["talk"], scope: "den", from_persona: "den", to_persona: "den--調査担当", to_name: "den/調査担当", body: "#90 を見てください。", digest: "#90 を見てください。", flaggable: true },
    { seq: 5, at: at(10), kind: "talk", text: "💻 den/調査担当 にメッセージ", tags: ["talk"], direction: "sent", peer: "den--調査担当", peer_name: "den/調査担当", message: 4 },
  ];
  const personas = NORMAL.payloads.personas.map((p) => ({ ...p, events: p.id === "den" ? denEvents : [] }));
  // PR #92 は調査担当の作業中に入った PR（#723）。番号は受け持ちの調査担当のイシューの詳細を開く（#730）
  const wideWork = wideScenes[0].payloads.work;
  const pull92 = { number: 92, title: "調査担当の PR", state: "open", url: "https://github.com/example/den/pull/92", branch: "fix/92", closes: [], updated_at: at(30), merged_at: null, owner: { id: "den--調査担当", name: "den/調査担当" }, position: 1, working: [], trusted: true };
  const work = { ...wideWork, pulls: [...wideWork.pulls, pull92], closed_pulls: [], closed_more: false };
  const base = sceneAnswer({ ...NORMAL.payloads, personas, work });
  // ホーム: #90 の受け持ちは den/調査担当（人格のページでは読み直さないので古いことがある。人格のページの番号はこれを使わず list_work から引く。#672-a）
  const homeIssue = { repo: "den", repo_full: "example/den", issue: 90, title: "古い受け持ち", url: "https://github.com/example/den/issues/90", owner: { id: "den--調査担当", name: "den/調査担当" }, working: [], closed_at: null, pulls: [], events: [], events_more: false, questions: [], findings: [] };
  const homeEvent = { seq: 900, at: at(5), kind: "den", text: "オンにした", tags: ["den"], persona: "den", persona_name: "den" };
  const answer = (tool, input) => {
    if (tool === "list_timeline") return { events: input.before === undefined ? [homeEvent] : [], more: false, latest: 900 };
    if (tool === "list_working_issues") return { issues: [homeIssue] };
    if (tool === "list_questions") return { personas: [], questions_rev: {} };
    return base(tool, input);
  };
  const web = await serveWeb({ css: PANEL.css, js: PANEL.js, answer });
  const ctx = await browser.newContext({ viewport: { width: 360, height: 800 } });
  const p = await ctx.newPage();
  p.on("pageerror", (error) => errors.push(error.message));
  const here = () => p.evaluate(() => decodeURIComponent(location.pathname) + location.search);
  const q = (id, query) => `/p/${encodeURIComponent(id)}?${query}`;
  /** scope の中の、番号のリンク・↗・人格の名前のリンクと、番号の見た目。 */
  const linksIn = (scope) => p.evaluate((scope) => {
    const s = document.querySelector(scope);
    if (!s) return null;
    const probe = document.createElement("span");
    probe.style.color = "var(--accent)";
    s.append(probe);
    const accent = getComputedStyle(probe).color;
    probe.remove();
    const at = (a) => `${a.textContent.trim()} ${a.getAttribute("href")}${a.target ? ` ${a.target}` : ""}`;
    const refs = [...s.querySelectorAll(".tlref")];
    return {
      refs: [...new Set(refs.map(at))],
      look: refs.length > 0 && refs.every((a) => getComputedStyle(a).color === accent && getComputedStyle(a).textDecorationLine === "none" && getComputedStyle(a).fontSize === getComputedStyle(a.parentElement).fontSize),
      exts: [...s.querySelectorAll("a.ext, a.zext")].map((a) => `${a.closest("li").querySelector(".evt, .zttl").textContent.trim()} ${a.getAttribute("href")}${a.target ? ` ${a.target}` : ""}`),
      names: [...new Set([...s.querySelectorAll("a.tlp")].map((a) => a.getAttribute("href")))],
    };
  }, scope);
  const want = (wrong, what, got, key, list) => { for (const w of list) if (!got?.[key].includes(w)) wrong.push(`${what}: ${w} がない / ${JSON.stringify(got?.[key])}`); };
  /** sel を押して to（アドレスの頭）へ移り、戻るで back に戻るか。 */
  const goBack = async (wrong, what, sel, href, back) => {
    const to = decodeURIComponent(href);
    await p.click(sel).catch(() => wrong.push(`${what}: ${sel} がない`));
    await p.waitForFunction((to) => (decodeURIComponent(location.pathname) + location.search).startsWith(to), to, { timeout: 5000 })
      .catch(async () => wrong.push(`${what}を押しても ${to} へ移らない: ${await here()}`));
    await p.goBack();
    await p.waitForFunction((back) => decodeURIComponent(location.pathname) + location.search === back, back, { timeout: 5000 })
      .catch(async () => wrong.push(`${what}から戻るで ${back} に戻らない: ${await here()}`));
    await p.waitForTimeout(300);
  };

  await p.goto(`${web.origin}/p/den`, { waitUntil: "load" });
  await p.waitForSelector('#flow .stream > .msg .bub [data-go-issue], #flow .stream > .msg .bub .tlref', { timeout: 5000 }).catch(() => undefined);
  await p.waitForTimeout(300);
  {
    const wrong = [];
    const log = await here();
    const got = await linksIn("#flow");
    if (!got) wrong.push("ログがない");
    want(wrong, "ログの文の中の番号", got, "refs", [`#90 ${q("den", "view=issue&issue=90")}`, `#53 ${q("den", "view=issue&issue=53")}`, `PR #92 ${q("den--調査担当", "view=issue&issue=92")}`, "other/lib#3 https://github.com/other/lib/issues/3 _blank"]);
    if (got && !got.look) wrong.push("ログの文の中の番号が茶色の字（下線なし、字の大きさは周りの文のまま）でない");
    want(wrong, "ログの ↗", got, "exts", [`PR #91 を作成 ${q("den", "view=issue&issue=91")}`, "fix/90 に push https://github.com/example/den/tree/fix/90 _blank"]);
    want(wrong, "ログの会話の相手の名前", got, "names", [q("den--調査担当", "view=log")]);
    if (got?.names.some((h) => h.startsWith("/p/den?"))) wrong.push(`表示中の人格の名前をリンクにした: ${JSON.stringify(got.names)}`);
    // 番号と ↗ は表示中の人格のイシューの詳細をその場で開き（行の詳細は開かない）、戻るでログに戻る。名前はその人格のログへ
    await goBack(wrong, "吹き出しの #90 ", `#flow .bub .tlref[href="${q("den", "view=issue&issue=90")}"]`, q("den", "view=issue&issue=90"), log);
    await goBack(wrong, "出来事の行の #53 ", `#flow .evt .tlref[href="${q("den", "view=issue&issue=53")}"]`, q("den", "view=issue&issue=53"), log);
    await goBack(wrong, "出来事の行の、調査担当の作業中の PR #92 ", `#flow .evt .tlref[href="${q("den--調査担当", "view=issue&issue=92")}"]`, q("den--調査担当", "view=issue&issue=92"), log);
    await goBack(wrong, "PR の出来事の ↗ ", `#flow a.ext[href="${q("den", "view=issue&issue=91")}"]`, q("den", "view=issue&issue=91"), log);
    await goBack(wrong, "会話の相手の名前 ", `#flow .sep a.bwho[href="${q("den--調査担当", "view=log")}"]`, q("den--調査担当", "view=log"), log);
    report("リンク: 人格のログの文の中の番号は茶色の字で、表示中の人格のイシューの詳細をその場で開き（ほかの人格の作業中の PR はその人格、repos.json にないリポジトリは GitHub）、issue・PR の出来事の ↗ も同じ、push の ↗ は今までどおり。会話の相手の名前はそのログへ。戻るでログに戻る", wrong);
  }
  {
    const wrong = [];
    // 詳細を開く（PR #91 の行を押す）
    await p.click('#flow .evopen[data-zoom="1"] .evt');
    await p.waitForSelector("#zoomScroll .zi.sel", { timeout: 5000 }).catch(() => wrong.push("詳細が開かない"));
    await p.waitForTimeout(300);
    const detail = await here();
    const got = await linksIn("#zoomScroll");
    if (!got) wrong.push("詳細がない");
    want(wrong, "詳細の文の中の番号", got, "refs", [`#90 ${q("den", "view=issue&issue=90")}`, `#53 ${q("den", "view=issue&issue=53")}`, `PR #91 ${q("den", "view=issue&issue=91")}`, "other/lib#3 https://github.com/other/lib/issues/3 _blank"]);
    if (got && !got.look) wrong.push("詳細の文の中の番号が茶色の字（下線なし、字の大きさは周りの文のまま）でない");
    want(wrong, "詳細の ↗", got, "exts", [`PR #91 を作成 ${q("den", "view=issue&issue=91")}`, "fix/90 に push https://github.com/example/den/tree/fix/90 _blank"]);
    want(wrong, "詳細の会話の相手の名前", got, "names", [q("den--調査担当", "view=log")]);
    await goBack(wrong, "詳細の会話の本文の #90 ", `#zoomScroll .zin .tlref[href="${q("den", "view=issue&issue=90")}"]`, q("den", "view=issue&issue=90"), detail);
    await goBack(wrong, "詳細の PR の出来事の ↗ ", `#zoomScroll a.zext[href="${q("den", "view=issue&issue=91")}"]`, q("den", "view=issue&issue=91"), detail);
    await goBack(wrong, "詳細の会話の相手の名前 ", `#zoomScroll a.zwho[href="${q("den--調査担当", "view=log")}"]`, q("den--調査担当", "view=log"), detail);
    report("リンク: 詳細のタイムラインの文の中の番号（会話の本文も）と issue・PR の出来事の ↗ は den の中のページを開き、会話の相手の名前はそのログへ。戻るで詳細に戻る", wrong);
  }
  {
    const wrong = [];
    // 吹き出しのフラグのメニューを開いたまま吹き出しの番号を押しても、ページを読み直さずにコンソールの中で移る（#672-b）
    await p.goto(`${web.origin}/p/den`, { waitUntil: "load" });
    await p.waitForSelector("#flow .bub .tlref", { timeout: 5000 }).catch(() => wrong.push("吹き出しの番号がない"));
    await p.waitForTimeout(300);
    await p.evaluate(() => { window.__same = true; });
    await p.click("#flow .bub[data-msg]", { button: "right" });
    await p.waitForSelector("#flagMenu", { timeout: 3000 }).catch(() => wrong.push("印のメニューが開かない"));
    await p.click(`#flow .bub .tlref[href="${q("den", "view=issue&issue=90")}"]`).catch(() => wrong.push("吹き出しの #90 がない"));
    await p.waitForFunction(() => location.search.includes("issue=90"), null, { timeout: 5000 }).catch(async () => wrong.push(`印のメニューを開いたまま #90 を押しても移らない: ${await here()}`));
    if (!(await p.evaluate(() => window.__same === true))) wrong.push("印のメニューを開いたまま番号を押すと、ページごと読み直す");
    if (await p.$("#flagMenu")) wrong.push("番号を押しても印のメニューが閉じない");
    report("リンク: 吹き出しの印のメニューを開いたまま番号を押すと、メニューを閉じ、ページを読み直さずにイシューの詳細へ移る", wrong);
  }
  {
    const wrong = [];
    // ホームを読んだ後に人格のページへ移っても、番号は古いホームの列（#90 の受け持ちは den/調査担当）ではなく list_work から引く（#672-a）
    await p.goto(`${web.origin}/`, { waitUntil: "load" });
    await p.waitForSelector(`#tlStream a.bwho[href="${q("den", "view=log")}"]`, { timeout: 5000 }).catch(() => wrong.push("ホームのタイムラインに den の段がない"));
    await p.waitForFunction(() => document.querySelector("#dhome li")?.getAttribute("aria-label")?.includes("着手中"), null, { timeout: 5000 }).catch(() => wrong.push("ホームの issue の列を読まない"));
    await p.click(`#tlStream a.bwho[href="${q("den", "view=log")}"]`);
    await p.waitForSelector("#flow .bub .tlref", { timeout: 5000 }).catch(() => wrong.push("den のログに吹き出しの番号がない"));
    await p.waitForTimeout(300);
    const href = await p.evaluate(() => document.querySelector("#flow .bub .tlref")?.getAttribute("href") ?? null);
    if (href !== q("den", "view=issue&issue=90")) wrong.push(`人格のページの番号が古いホームの列の受け持ちを開く: ${href}`);
    report("リンク: 人格のページの番号は、ホームで読んだ列ではなく表示中の人格の一覧（list_work）から受け持ちを引く", wrong);
  }
  await ctx.close();
  await web.close();
}

/* ---------- 続けて起きた同じ記録をまとめる ----------
   ログの流れで、隣り合う同じ人格の記録が、同じルール（なければ種類）で文も同じなら 1 行にまとめ、数を添える。
   まとめた行を押すと一番新しい記録を詳細で開き、詳細のタイムラインでは 1 件ずつ並べる。 */
{
  const ctx = await browser.newContext({ viewport: { width: 700, height: 800 } });
  const p = await ctx.newPage();
  p.on("pageerror", (error) => errors.push(error.message));
  await addStub(p);
  const DC = "docker compose を実行";
  // seq は記録ごとに 3 ずつ（会話の行は数えない）: 3, 6, 9, 12, 15, (会話), 18, 21, 24, 27, 30, 33
  const list = [
    { text: DC, rule: "docker-compose" },
    { text: DC, rule: "docker-compose" },
    { text: DC, rule: "docker-compose" },
    { text: "fix/99 に push", tags: ["github"] },
    { text: DC, rule: "docker-compose" },
    { text: "見たよ。", msg: true },
    { text: DC, rule: "docker-compose" },
    { text: DC, rule: "docker-compose", who: "den--調査担当" },
    { text: DC, rule: "docker-compose" },
    { text: DC, rule: "docker-run" },
    { text: "docker compose up", rule: "docker-compose" },
    { text: "docker compose up", rule: "docker-compose" },
  ];
  await p.goto(PAGE, { waitUntil: "load" });
  await p.evaluate((list) => {
    localStorage.clear();
    window.__repeat(list);
    sessionStorage.setItem("__fresh", "true");
  }, list);
  await p.reload({ waitUntil: "load" });
  await p.waitForSelector("#flow .stream > .ev");
  await p.waitForTimeout(300);
  /** 流れの記録の行を「文 (数)@押すと開く seq」で、会話を「←」で、上から順に読む。 */
  const rows = () => p.$$eval("#flow .stream > li.ev, #flow .stream > li.msg", (lis) => lis.map((li) => {
    if (li.classList.contains("msg")) return "←";
    const n = li.querySelector(".evn");
    return `${li.querySelector(".evt").textContent}${n ? ` ${n.textContent}` : ""}@${li.querySelector(".evopen").dataset.zoom}`;
  }));
  {
    const wrong = [];
    const want = [`${DC} (3)@9`, "fix/99 に push@12", `${DC}@15`, "←", `${DC} (2)@24`, `${DC}@27`, "docker compose up (2)@33"];
    const got = await rows();
    if (got.join(" | ") !== want.join(" | ")) wrong.push(`まとめ方が違う: ${got.join(" | ")}`);
    report("まとめる: 隣り合う同じ決まりで同じ文の出来事は 1 行にまとめて数を添え、一番新しい出来事を開く。文か決まりが違うとき、間に別の出来事か会話があるときはまとめない。ほかの人格の出来事は流れに入らず、前後をまとめる", wrong);
  }
  {
    const wrong = [];
    await p.evaluate(() => {
      window.__repeatAdd({ text: "docker compose up", rule: "docker-compose" });
      window.__poll();
    });
    await p.waitForTimeout(400);
    let got = await rows();
    if (got.at(-1) !== "docker compose up (3)@36" || got.length !== 7) wrong.push(`届いた同じ出来事で一番下の行の数が増えない: ${got.join(" | ")}`);
    await p.evaluate(() => {
      window.__repeatAdd({ text: "bun test を実行", rule: "bun-test" });
      window.__poll();
    });
    await p.waitForTimeout(400);
    got = await rows();
    if (got.at(-2) !== "docker compose up (3)@36" || got.at(-1) !== "bun test を実行@39") wrong.push(`届いた別の出来事を新しい行にしない: ${got.join(" | ")}`);
    report("まとめる: 届いた出来事が一番新しい行と同じなら、その行の数を増やす。違えば新しい行にする", wrong);
  }
  {
    const wrong = [];
    await p.$eval('#flow [data-zoom="36"]', (el) => el.click());
    await p.waitForSelector("#zoomScroll .ztl > li.zi");
    await p.waitForTimeout(800);
    const z = await p.evaluate(() => {
      const el = document.getElementById("zoomScroll");
      return { sel: Number(el.querySelector(".ztl > li.zi.sel")?.dataset.seq), seqs: [...el.querySelectorAll(".ztl > li.zi")].map((li) => Number(li.dataset.seq)) };
    });
    if (z.sel !== 36) wrong.push(`まとめた行を押して、一番新しい出来事を開いていない: ${z.sel}`);
    if (![30, 33, 36].every((s) => z.seqs.includes(s))) wrong.push(`詳細のタイムラインで、まとめた出来事を 1 件ずつ並べていない: ${z.seqs.join()}`);
    report("まとめる: まとめた行を押すと一番新しい出来事を詳細で開き、詳細のタイムラインではまとめずに 1 件ずつ並べる", wrong);
  }
  {
    const wrong = [];
    // shell だけに絞り、吹き出しも外す。隠した記録（push）と会話をはさんだ記録は、絞り込みの前と同じく別の行のまま
    await p.evaluate(() => localStorage.setItem("den-feed-tags5:den", JSON.stringify(["shell"])));
    // 前の確かめで詳細のタブを開いたので、ログのアドレスで開き直す
    await p.goto(PAGE, { waitUntil: "load" });
    await p.waitForSelector("#flow .stream > .ev");
    await p.waitForTimeout(300);
    const got = await rows();
    const want = [`${DC} (3)@9`, `${DC}@15`, `${DC} (2)@24`, `${DC}@27`, "docker compose up (3)@36", "bun test を実行@39"];
    if (got.join(" | ") !== want.join(" | ")) wrong.push(`絞り込みで行が組み変わった: ${got.join(" | ")}`);
    await p.evaluate(() => localStorage.removeItem("den-feed-tags5:den"));
    report("まとめる: 続きは絞り込みの前の並び（会話も含む）で決める。絞り込みで隠した出来事や会話をはさんだ出来事は別の行のまま", wrong);
  }
  {
    const wrong = [];
    // 担当の流れには、担当の記録だけが並ぶ（den の前後の同じ記録とはまとめない）
    await p.goto(`${SITE.origin}/p/${encodeURIComponent("den--調査担当")}`, { waitUntil: "load" });
    await p.waitForSelector("#flow .stream > .ev");
    await p.waitForTimeout(300);
    const got = (await rows()).filter((r) => r !== "←");
    if (got.join(" | ") !== `${DC}@21`) wrong.push(`人格が違う出来事をまとめた: ${got.join(" | ")}`);
    report("まとめる: 人格が違う出来事はまとめない", wrong);
  }
  // 古い 10 件（seq 3〜30）、同じ記録 30 件（33〜120）、別々の記録 80 件（123〜360）。初めに届く新しい 100 件では、同じ記録は 20 件（63〜120）の 1 行
  await p.goto(PAGE, { waitUntil: "load" });
  await p.evaluate((DC) => {
    localStorage.clear();
    window.__repeat([
      ...Array.from({ length: 10 }, (_, i) => ({ text: `古い ${i + 1}` })),
      ...Array.from({ length: 30 }, () => ({ text: DC, rule: "docker-compose" })),
      ...Array.from({ length: 80 }, (_, i) => ({ text: `出来事 ${i + 1}` })),
    ]);
    sessionStorage.setItem("__fresh", "true");
  }, DC);
  await p.reload({ waitUntil: "load" });
  await p.waitForSelector("#flow .stream > .ev");
  await p.waitForTimeout(300);
  const flowTop = (k) => p.evaluate((k) => {
    const el = document.getElementById("flow");
    const li = [...el.querySelectorAll(".stream > li.ev")].find((x) => x.querySelector(".evopen").dataset.zoom === k);
    return li ? { off: Math.round(li.getBoundingClientRect().top - el.getBoundingClientRect().top), key: li.dataset.k, text: li.textContent.trim(), dist: el.scrollHeight - el.scrollTop - el.clientHeight } : null;
  }, k);
  {
    const wrong = [];
    // 読み足しを遅らせ、同じ記録の行（key e63）を見える一番上にしてから、その行を押して詳細のタブへ移る。詳細を開いている間に読み足しが届き、行は古い 10 件とまとまって key が e33 になる
    await p.evaluate(() => window.__callDelay(1500));
    await p.evaluate(() => { const el = document.getElementById("flow"); el.scrollTop = 0; el.dispatchEvent(new Event("scroll")); });
    await p.waitForTimeout(200);
    const before = await flowTop("120");
    if (before?.key !== "e63") wrong.push(`初めの同じ出来事の行の key が e63 でない: ${JSON.stringify(before)}`);
    await p.$eval('#flow [data-zoom="120"]', (el) => el.click());
    await p.waitForSelector("#zoomScroll");
    await p.waitForTimeout(2500);
    await p.evaluate(() => window.__callDelay(0));
    await p.click("#tab-log");
    await p.waitForTimeout(400);
    const after = await flowTop("120");
    if (after?.key !== "e33") wrong.push(`読み足しで同じ出来事の行が古い分とまとまっていない: ${JSON.stringify(after)}`);
    if (!after || !before || Math.abs(after.off - before.off) > 2) wrong.push(`詳細から戻ったときに、key の変わったまとめた行を同じ高さに戻していない: ${before?.off} → ${after?.off}（一番下から ${after?.dist}）`);
    report("まとめる: 上に読み足した出来事がまとめた行に加わって key が変わっても、まとめた出来事の seq で同じ行を探し、詳細から戻ったときに同じ高さに戻す", wrong);
  }
  {
    const wrong = [];
    // 上へ戻し、一番下の行と同じ記録が届いてもバッジは出さない（まとめた行の数が増えただけ）。別の記録が届いたら 1、続けて同じものが届いても 1
    await p.evaluate(() => { const el = document.getElementById("flow"); el.scrollTop = el.scrollHeight - el.clientHeight * 3; });
    await p.waitForTimeout(300);
    const count = () => p.$eval(".freshpill .tn", (el) => el.textContent).catch(() => null);
    const add = async (text) => {
      await p.evaluate((text) => { window.__repeatAdd({ text }); window.__poll(); }, text);
      await p.waitForTimeout(400);
    };
    await add("出来事 80");
    const merged = await count();
    if (merged !== null) wrong.push(`一番下の行の数が増えただけなのに札を出した: ${merged}`);
    await add("別の出来事");
    const one = await count();
    await add("別の出来事");
    const still = await count();
    if (one !== "1" || still !== "1") wrong.push(`札の数が新しく加わった行の数でない: ${one}, ${still}`);
    report("まとめる: 「↓ 新しい記録 n」の n は、一番下を離れてから流れに加わった行の数（まとめた行の数が増えた分は数えない）", wrong);
  }
  await ctx.close();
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
      if (tool === "get_persona") return payloads.personas.find((p) => p.id === input.id);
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
const panelReady = (p) => p.waitForSelector("#personaPick");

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

/** ヘッダーのバーの人格のメニューの「担当を増やす」で、担当を増やすシートを出し、担当の名前を打つ。 */
async function typeSplitName(p) {
  await p.click("#personaPick");
  await p.click("#pact-split");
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
  await p.click("#personaPick");
  await p.click("#pact-split");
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
  await p.click("#personaPick");
  await p.click("#pact-split");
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
 * サポートの開き方（#554。panel/support.js）。ドロワーのサポートの行で紹介のダイアログを出す。「開く ↗」とバーの「🛟 サポート」は session_url への本物のリンクで、
 * 押したらすぐ開き、オフなら同時に turn_on を呼ぶ（失敗は通知）。session_url がないときだけ、ダイアログの中で turn_on して待ち、URL が出たら「開く ↗」をリンクに替える。
 * 時間切れ（window.DEN_SUPPORT_WAIT で短くする）、turn_on の失敗、オンになった後に offline かエラーに戻ったときは「1 分待っても…」と「もう一度」。
 * target="_blank" のリンクを押すと、ページの中で開くのを止めて、押した URL を __links に残す。
 */
await (async () => {
  const name = "サポート: ドロワーの行で紹介のダイアログを出し、「開く ↗」と帯のボタンは session_url へのリンクで、オフなら同時に turn_on（失敗は知らせ）。URL がないときだけダイアログで turn_on して待ち、URL が出たらリンクに替える。時間切れ・turn_on の失敗・offline かエラーに戻ったら「もう一度」。turn_on は呼んでいる間は呼び直さない";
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
    };
  });
  /** den の側のサポートの状態を変え、変わったことを知らせる。 */
  const setSupport = async (patch) => {
    await p.evaluate((patch) => { window.__patchPersona("_support", patch); window.__bump("personas"); window.__poll(); }, patch);
    await p.waitForTimeout(400);
  };
  /** ドロワーを開き、サポートの行を押す。 */
  const openDialog = async () => {
    if (!(await p.evaluate(() => document.getElementById("drawer").classList.contains("open")))) {
      await p.click("#drawerBtn");
      await p.waitForSelector(".drawer.open");
      await p.waitForTimeout(300);
    }
    await p.click('#dlist .row[data-go="_support"]');
    await p.waitForSelector("#supportDlg");
  };
  const FAIL = "1 分待ってもサポートが開けませんでした。もう一度試すか、時間をおいてください。";
  // den が turn_on を断ったときの理由（actions.js の actionFailed。tool_error はその文のまま）
  const REFUSED = "オンにできません（試し）";
  const ITEMS = ["den の環境の診断", "既存のリポジトリの取り込み", "リポジトリの追加と編集", "設定のバックアップ", "コマンドフィルターの調整"];
  try {
    await p.goto(PAGE, { waitUntil: "load" });
    await p.waitForSelector('#dlist .row[data-go="_support"]', { state: "attached" });

    // 動いているとき: 行を押すと、人格の画面に移らずにダイアログを出す。「開く ↗」は session_url へのリンクで、押すとそのまま開き、ダイアログを閉じる（turn_on は呼ばない）
    await openDialog();
    let v = await look();
    if (v.path !== "/p/den") wrong.push(`サポートの行を押したら移った: ${v.path}`);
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

    // ダイアログを出している間は、Alt+↓ で人格を移らない
    await openDialog();
    await p.keyboard.press("Alt+ArrowDown");
    await p.waitForTimeout(300);
    v = await look();
    if (v.path !== "/p/den" || !v.dialog) wrong.push(`ダイアログを出している間に Alt+↓ で移った: ${v.path} ダイアログ ${v.dialog}`);
    await p.click("#supportCancel");
    await p.waitForTimeout(150);

    // オフで URL があるとき: 添え書きを出し、「開く ↗」はリンクのまま。押すとすぐ開き、同時に turn_on を呼んでダイアログを閉じる
    await setSupport({ state: "offline" });
    await openDialog();
    v = await look();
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
    // 呼んでいる間は、ドロワーの電源のボタンも押せない（busy）
    const pw = await p.evaluate(() => document.getElementById("pw-_support")?.getAttribute("aria-disabled") ?? null);
    if (pw !== "true") wrong.push(`ダイアログの turn_on の間に、ドロワーの電源のボタンを押せる: ${pw}`);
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

    // ドロワーの電源のボタンで呼んでいる turn_on を、ダイアログの待ちも待つ（呼び直さない）。それが失敗したら、1 分待たずにその理由を出す
    await setSupport({ state: "offline", session_url: null });
    await p.evaluate(() => { window.__turnOnHold = true; document.getElementById("pw-_support").click(); });
    await p.waitForTimeout(100);
    const t8 = (await look()).turnOn;
    await openDialog();
    await p.click("#supportGo");
    await p.waitForTimeout(100);
    v = await look();
    if (v.turnOn !== t8 || v.go !== "オンにしています…") wrong.push(`電源のボタンで呼んでいる間に「開く」を押したら、turn_on を呼び直したか、待たない: ${v.turnOn - t8} 回 ${v.go}`);
    await p.evaluate(() => { window.__turnOnFail = true; window.__turnOnHold = false; window.__turnOnRelease(); });
    await p.waitForTimeout(300);
    v = await look();
    if (v.fail !== REFUSED) wrong.push(`電源のボタンの turn_on が失敗しても、すぐ理由を出さない: ${v.fail}`);
    await p.evaluate(() => { window.__turnOnFail = false; });
    await p.click("#supportCancel");
    await p.waitForTimeout(150);
    await setSupport({ state: "offline", session_url: URL_ON });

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

    // リポジトリの画面のヘッダーのバーのボタン: 動いていれば、ダイアログを出さずにすぐ開く（ドロワーはサポートの行を押したときから開いたまま）
    if (!(await p.evaluate(() => document.getElementById("drawer").classList.contains("open")))) {
      await p.click("#drawerBtn");
      await p.waitForSelector(".drawer.open");
      await p.waitForTimeout(300);
    }
    await p.click("#acctbtn");
    await p.click("#openRepos");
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
    // 閉じたら、開いたバーのボタンにフォーカスを戻す（隠れたドロワーの行には行かない）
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
    await p.click('#dlist .row[data-go="_support"]');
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
  const openHome = async (options = {}, data = homeData(Date.now())) => {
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
    p.waitForFunction(({ sel, n }) => document.querySelector(sel)?.querySelector(".hfeed > li")?.textContent.includes(`届いた出来事 ${n}`), { sel: ISSUE, n }, { timeout: 8000 }).then(() => true, () => false),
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
  /** 前からある行が、動き始めに見えていた位置（before）のままか。 */
  const checkStill = (wrong, what, f, before) => {
    const off = f.start.rows.filter(([i, top]) => before[i] && Math.abs(top - before[i].top) > 1).map(([i, top]) => `${before[i].k ?? i}: ${r(before[i].top)} → ${top}`);
    if (off.length) wrong.push(`${what}: 動き始めに、前からある行が一度に動く: ${off.join(", ")}`);
  };
  const r = (v) => Math.round(v * 10) / 10;
  const checkGrow = (wrong, what, f, before) => {
    if (!f || !f.anims) return wrong.push(`${what}: 一番上にいるのに、届いた項目を広げない: ${JSON.stringify(f)}`);
    if (f.duration !== 250) wrong.push(`${what}: 広げる時間が 0.25 秒でない: ${f.duration}`);
    if (f.start.h > 0.5 || f.start.o > 0.05) wrong.push(`${what}: 高さ 0・薄い色から出さない: ${JSON.stringify([f.start.h, f.start.o])}`);
    if (!(f.mid.h > f.start.h && f.mid.h < f.end.h) || !(f.mid.o > 0 && f.mid.o < 1)) wrong.push(`${what}: 途中で高さと濃さが広がっていない: ${JSON.stringify([f.start.h, f.mid.h, f.end.h, f.mid.o])}`);
    checkStill(wrong, what, f, before);
    // 一番上の前からある行は、なめらかに押し下がる
    const top = (s) => s.rows.find(([i]) => i === f.start.rows[0]?.[0])?.[1];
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
    checkGrow(wrong, "#618 の列", await framesOf(p, ISSUE, ":scope > .hfeed > li:first-child", 0), isWas);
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
    const T = Math.min(...data.timeline.map((e) => e.at)) - 30 * 60_000;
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
      checkStill(wrong, "読み足しで行が抜けたとき", f, was);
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
}

await SITE.close();
await browser.close();
process.exit(failed ? 1 : 0);
